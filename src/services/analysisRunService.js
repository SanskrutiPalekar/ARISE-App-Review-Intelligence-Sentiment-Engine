const { getDatabase } = require('../db/database');
const { computeDateWindow, ingestAppReviews } = require('./reviewIngestionService');
const {
  buildGeminiRequestBody,
  callGeminiApi,
  validateAndNormalizeAnalysis,
  getIsoWeekLabel,
} = require('./aiAnalysisService');

/**
 * Selects up to `limit` reviews distributed evenly across every week in the
 * 8-12 week lookback window (stratified weekly sampling) so high-volume apps
 * don't bias the AI toward only the most recent 1-4 days.
 */
function selectStratifiedReviews(allReviews, limit = 150) {
  if (allReviews.length <= limit) {
    return allReviews;
  }

  // Group reviews into ISO-week buckets
  const buckets = new Map();
  for (const r of allReviews) {
    const dt = new Date(r.review_date);
    const weekKey = Number.isNaN(dt.getTime())
      ? 'unknown'
      : `${dt.getUTCFullYear()}-${String(Math.floor((dt.getTime()) / (7 * 24 * 60 * 60 * 1000)))}`;
    if (!buckets.has(weekKey)) {
      buckets.set(weekKey, []);
    }
    buckets.get(weekKey).push(r);
  }

  const bucketLists = Array.from(buckets.values());
  const selected = [];
  let idx = 0;

  // Round-robin across every week bucket until we reach `limit`
  while (selected.length < limit) {
    let addedInRound = false;
    for (const list of bucketLists) {
      if (selected.length >= limit) break;
      if (idx < list.length) {
        selected.push(list[idx]);
        addedInRound = true;
      }
    }
    if (!addedInRound) break;
    idx++;
  }

  return selected.sort((a, b) => String(b.review_date).localeCompare(String(a.review_date)));
}

function getAnalysisPayload(appId, { weeksLookback, limit = 150 } = {}) {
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

  const safeLimit = Math.min(300, Math.max(1, Number.parseInt(limit, 10) || 150));

  const allWindowReviews = db
    .prepare(`
      SELECT id, store, external_review_id, rating, title_clean, body_clean, app_version, review_date
      FROM reviews
      WHERE app_id = ? AND review_date >= ?
      ORDER BY review_date DESC
    `)
    .all(app.id, windowStart.toISOString());

  const reviews = selectStratifiedReviews(allWindowReviews, safeLimit);

  const previousRun = db
    .prepare(`
      SELECT id, run_label, total_reviews_analyzed, avg_rating, positive_pct, neutral_pct, negative_pct, created_at
      FROM analysis_runs
      WHERE app_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `)
    .get(app.id) || null;

  const geminiRequestBody = buildGeminiRequestBody({
    appName: app.name,
    reviews,
    previousRunSummary: previousRun,
  });

  return {
    app: {
      id: app.id,
      name: app.name,
      play_package_name: app.play_package_name,
      app_store_id: app.app_store_id,
      recipient_email: app.recipient_email,
      weeks_lookback: clampedWeeks,
    },
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    previousRun,
    totalReviews: reviews.length,
    reviews,
    geminiRequestBody,
  };
}

function saveAnalysisRun(appId, { aiOutput, newReviewsAdded = 0, weeksLookback, runLabel } = {}) {
  const db = getDatabase();
  const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);
  if (!app) {
    const err = new Error('App not found.');
    err.statusCode = 404;
    throw err;
  }

  const { windowStart, windowEnd } = computeDateWindow(weeksLookback ?? app.weeks_lookback);

  const allWindowReviews = db
    .prepare(`
      SELECT id, store, rating, title_clean, body_clean, app_version, review_date
      FROM reviews
      WHERE app_id = ? AND review_date >= ?
      ORDER BY review_date DESC
    `)
    .all(app.id, windowStart.toISOString());

  const reviews = selectStratifiedReviews(allWindowReviews, 150);

  if (reviews.length === 0) {
    const err = new Error('No reviews found in the configured lookback window to analyze.');
    err.statusCode = 400;
    throw err;
  }

  const normalized = validateAndNormalizeAnalysis(aiOutput, reviews);
  const label = runLabel || getIsoWeekLabel(new Date());

  let runId;
  db.exec('BEGIN');
  try {
    const runResult = db.prepare(`
      INSERT INTO analysis_runs (
        app_id,
        run_label,
        window_start,
        window_end,
        total_reviews_analyzed,
        new_reviews_added,
        avg_rating,
        positive_pct,
        neutral_pct,
        negative_pct,
        pulse_text,
        pulse_json,
        status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed')
    `).run(
      app.id,
      label,
      windowStart.toISOString(),
      windowEnd.toISOString(),
      normalized.metrics.total_reviews_analyzed,
      Number.parseInt(newReviewsAdded, 10) || 0,
      normalized.metrics.avg_rating,
      normalized.metrics.positive_pct,
      normalized.metrics.neutral_pct,
      normalized.metrics.negative_pct,
      normalized.pulse_text,
      JSON.stringify(normalized.pulse_json)
    );

    runId = Number(runResult.lastInsertRowid);

    const insertTheme = db.prepare(`
      INSERT INTO themes (
        run_id, theme_name, description, review_count, share_pct, avg_rating,
        positive_count, neutral_count, negative_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const t of normalized.themes) {
      insertTheme.run(
        runId,
        t.theme_name,
        t.description,
        t.review_count,
        t.share_pct,
        t.avg_rating,
        t.positive_count,
        t.neutral_count,
        t.negative_count
      );
    }

    const insertIssue = db.prepare(`
      INSERT INTO issues (
        run_id, theme_name, issue_title, summary, priority,
        severity_score, frequency_count, user_impact_score, business_impact_score,
        composite_score, sample_quote_clean, recommended_action
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const iss of normalized.issues) {
      insertIssue.run(
        runId,
        iss.theme_name,
        iss.issue_title,
        iss.summary,
        iss.priority,
        iss.severity_score,
        iss.frequency_count,
        iss.user_impact_score,
        iss.business_impact_score,
        iss.composite_score,
        iss.sample_quote_clean,
        iss.recommended_action
      );
    }

    const insertClass = db.prepare(`
      INSERT OR REPLACE INTO review_classifications (run_id, review_id, theme_name, sentiment)
      VALUES (?, ?, ?, ?)
    `);
    for (const cls of normalized.classifications) {
      insertClass.run(runId, cls.review_id, cls.theme_name, cls.sentiment);
    }

    db.prepare("UPDATE apps SET last_analyzed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(
      app.id
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getAnalysisRunDetails(runId);
}

function listAnalysisRuns(appId) {
  const db = getDatabase();
  const app = db.prepare('SELECT id, name FROM apps WHERE id = ?').get(appId);
  if (!app) {
    const err = new Error('App not found.');
    err.statusCode = 404;
    throw err;
  }

  const runs = db
    .prepare(`
      SELECT
        id, app_id, run_label, window_start, window_end,
        total_reviews_analyzed, new_reviews_added,
        avg_rating, positive_pct, neutral_pct, negative_pct,
        excel_path, pdf_path, gmail_draft_id, status, created_at
      FROM analysis_runs
      WHERE app_id = ?
      ORDER BY created_at DESC, id DESC
    `)
    .all(app.id);

  return { app, count: runs.length, runs };
}

function getAnalysisRunDetails(runId) {
  const db = getDatabase();
  const run = db.prepare('SELECT * FROM analysis_runs WHERE id = ?').get(runId);
  if (!run) {
    const err = new Error('Analysis run not found.');
    err.statusCode = 404;
    throw err;
  }

  const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(run.app_id);
  const themes = db
    .prepare('SELECT * FROM themes WHERE run_id = ? ORDER BY review_count DESC')
    .all(run.id);
  const issues = db
    .prepare(`
      SELECT * FROM issues
      WHERE run_id = ?
      ORDER BY CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, composite_score DESC
    `)
    .all(run.id);
  const classifiedReviews = db
    .prepare(`
      SELECT
        r.id, r.store, r.rating, r.title_clean, r.body_clean, r.app_version, r.review_date,
        rc.theme_name, rc.sentiment
      FROM review_classifications rc
      JOIN reviews r ON r.id = rc.review_id
      WHERE rc.run_id = ?
      ORDER BY r.review_date DESC
    `)
    .all(run.id);

  let pulseJson = null;
  try {
    pulseJson = run.pulse_json ? JSON.parse(run.pulse_json) : null;
  } catch {
    pulseJson = null;
  }

  return {
    run: {
      ...run,
      pulse_json: pulseJson,
    },
    app,
    themes,
    issues,
    classifiedReviews,
  };
}

/**
 * Full end-to-end backend analysis pipeline (optional direct runner or used for testing).
 * In production with n8n, n8n orchestrates the same steps visually and calls saveAnalysisRun.
 */
async function runFullAnalysis(appId, options = {}) {
  let ingestSummary = null;
  if (!options.skipIngest) {
    ingestSummary = await ingestAppReviews(appId, {
      weeksLookback: options.weeksLookback,
      maxReviewsPerStore: options.maxReviewsPerStore,
      playFetcher: options.playFetcher,
      appleFetcher: options.appleFetcher,
      delayMs: options.delayMs,
    });
  }

  const payload = getAnalysisPayload(appId, {
    weeksLookback: options.weeksLookback,
  });

  if (payload.totalReviews === 0) {
    const err = new Error('No reviews available in lookback window to analyze.');
    err.statusCode = 400;
    throw err;
  }

  const aiRunner = options.aiRunner || ((reqBody) => callGeminiApi(reqBody, options.apiKey));
  const aiOutput = await aiRunner(payload.geminiRequestBody);

  const saved = saveAnalysisRun(appId, {
    aiOutput,
    newReviewsAdded: ingestSummary ? ingestSummary.insertedCount : 0,
    weeksLookback: options.weeksLookback,
    runLabel: options.runLabel,
  });

  return {
    ingestSummary,
    ...saved,
  };
}

module.exports = {
  getAnalysisPayload,
  saveAnalysisRun,
  listAnalysisRuns,
  getAnalysisRunDetails,
  runFullAnalysis,
};
