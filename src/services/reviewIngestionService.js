const { getDatabase } = require('../db/database');
const config = require('../config');
const { scrubPii } = require('../utils/piiScrubber');
const { fetchPlayStoreReviews } = require('./playStoreFetcher');
const { fetchAppStoreReviews } = require('./appStoreFetcher');

function computeDateWindow(weeksLookback, nowDate = new Date()) {
  const clampedWeeks = Math.min(12, Math.max(8, Number.parseInt(weeksLookback, 10) || config.defaultWeeksLookback));
  const windowEnd = new Date(nowDate.getTime());
  const windowStart = new Date(nowDate.getTime() - clampedWeeks * 7 * 24 * 60 * 60 * 1000);
  return { clampedWeeks, windowStart, windowEnd };
}

/**
 * Fetches publicly available reviews for a saved app (Google Play + optional Apple App Store),
 * enforces the 8-12 week window, scrubs PII, and inserts into SQLite without duplicates.
 */
async function ingestAppReviews(appId, options = {}) {
  const db = getDatabase();
  const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);
  if (!app) {
    const err = new Error('App not found.');
    err.statusCode = 404;
    throw err;
  }

  const weeksToUse = options.weeksLookback ?? app.weeks_lookback ?? config.defaultWeeksLookback;
  const maxPerStore = Math.min(
    1000,
    Math.max(10, Number.parseInt(options.maxReviewsPerStore, 10) || config.maxReviewsPerStore)
  );
  const delayMs = options.delayMs ?? config.requestDelayMs;
  const { clampedWeeks, windowStart, windowEnd } = computeDateWindow(weeksToUse, options.nowDate);

  const playFetcher = options.playFetcher || fetchPlayStoreReviews;
  const appleFetcher = options.appleFetcher || fetchAppStoreReviews;

  const warnings = [];
  const rawReviews = [];

  // 1. Fetch Google Play Store reviews (required store)
  let playFetched = 0;
  try {
    const playReviews = await playFetcher({
      packageName: app.play_package_name,
      lang: app.play_lang || 'en',
      country: app.play_country || 'us',
      cutoffDate: windowStart,
      maxReviews: maxPerStore,
      delayMs,
    });
    playFetched = playReviews.length;
    rawReviews.push(...playReviews);
  } catch (err) {
    warnings.push(`Google Play fetch failed: ${err.message}`);
  }

  // 2. Fetch Apple App Store reviews (optional store)
  let appleFetched = 0;
  if (app.app_store_id) {
    try {
      const appleReviews = await appleFetcher({
        appId: app.app_store_id,
        country: app.app_store_country || 'us',
        cutoffDate: windowStart,
        maxReviews: maxPerStore,
        delayMs,
      });
      appleFetched = appleReviews.length;
      rawReviews.push(...appleReviews);
    } catch (err) {
      warnings.push(`Apple App Store fetch failed: ${err.message}`);
    }
  }

  // 3. Scrub PII, enforce date window, and insert with duplicate prevention
  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO reviews (
      app_id,
      store,
      external_review_id,
      rating,
      title_clean,
      body_clean,
      app_version,
      review_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let insertedCount = 0;
  let duplicateSkippedCount = 0;
  let outOfWindowSkipped = 0;
  let emptySkipped = 0;
  const insertedByStore = { google_play: 0, apple_app_store: 0 };

  db.exec('BEGIN');
  try {
    for (const r of rawReviews) {
      const reviewDateObj = new Date(r.review_date);
      if (Number.isNaN(reviewDateObj.getTime()) || reviewDateObj < windowStart || reviewDateObj > windowEnd) {
        outOfWindowSkipped++;
        continue;
      }

      const titleClean = scrubPii(r.title_raw);
      const bodyClean = scrubPii(r.body_raw);
      if (!bodyClean && !titleClean) {
        emptySkipped++;
        continue;
      }

      const effectiveBody = bodyClean || titleClean;
      const result = insertStmt.run(
        app.id,
        r.store,
        String(r.external_review_id),
        Number(r.rating),
        titleClean || null,
        effectiveBody,
        r.app_version ? String(r.app_version).slice(0, 64) : null,
        reviewDateObj.toISOString()
      );

      if (result.changes > 0) {
        insertedCount++;
        if (insertedByStore[r.store] !== undefined) {
          insertedByStore[r.store]++;
        }
      } else {
        duplicateSkippedCount++;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const totalInWindow = db
    .prepare('SELECT COUNT(*) AS cnt FROM reviews WHERE app_id = ? AND review_date >= ?')
    .get(app.id, windowStart.toISOString()).cnt;

  return {
    appId: app.id,
    appName: app.name,
    weeksLookback: clampedWeeks,
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    fetchedTotal: rawReviews.length,
    insertedCount,
    duplicateSkippedCount,
    outOfWindowSkipped,
    emptySkipped,
    totalReviewsInWindow: totalInWindow,
    byStore: {
      google_play: { fetched: playFetched, inserted: insertedByStore.google_play },
      apple_app_store: {
        configured: Boolean(app.app_store_id),
        fetched: appleFetched,
        inserted: insertedByStore.apple_app_store,
      },
    },
    warnings,
  };
}

function listAppReviews(appId, { weeksLookback, store, limit = 100, offset = 0 } = {}) {
  const db = getDatabase();
  const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);
  if (!app) {
    const err = new Error('App not found.');
    err.statusCode = 404;
    throw err;
  }

  const { clampedWeeks, windowStart, windowEnd } = computeDateWindow(
    weeksLookback ?? app.weeks_lookback
  );

  const safeLimit = Math.min(500, Math.max(1, Number.parseInt(limit, 10) || 100));
  const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);

  const params = [app.id, windowStart.toISOString()];
  let whereSql = 'WHERE app_id = ? AND review_date >= ?';

  if (store === 'google_play' || store === 'apple_app_store') {
    whereSql += ' AND store = ?';
    params.push(store);
  }

  const total = db
    .prepare(`SELECT COUNT(*) AS cnt FROM reviews ${whereSql}`)
    .get(...params).cnt;

  const reviews = db
    .prepare(`
      SELECT id, app_id, store, external_review_id, rating, title_clean, body_clean, app_version, review_date, ingested_at
      FROM reviews
      ${whereSql}
      ORDER BY review_date DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, safeLimit, safeOffset);

  return {
    appId: app.id,
    appName: app.name,
    weeksLookback: clampedWeeks,
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    total,
    limit: safeLimit,
    offset: safeOffset,
    reviews,
  };
}

module.exports = {
  ingestAppReviews,
  listAppReviews,
  computeDateWindow,
};
