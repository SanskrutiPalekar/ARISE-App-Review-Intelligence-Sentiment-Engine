const config = require('../config');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetches publicly visible Google Play Store reviews strictly within the
 * 8-12 week lookback window (cutoffDate .. now).
 *
 * High-volume apps (e.g. Duolingo, Spotify) receive hundreds of reviews per day,
 * so fetching ONLY `NEWEST` fills the quota with the last 1-4 days.
 * To ensure genuine 8-12 week coverage while respecting rate limits:
 *   Pass 1: `NEWEST` reviews (captures fresh regressions & latest releases)
 *   Pass 2: If Pass 1 didn't reach `cutoffDate`, `HELPFULNESS` reviews filtered
 *           strictly to `date >= cutoffDate` (captures high-signal reviews
 *           distributed across the entire 8-12 week window).
 */
async function fetchPlayStoreReviews({
  packageName,
  lang = 'en',
  country = 'us',
  cutoffDate,
  maxReviews = config.maxReviewsPerStore,
  delayMs = config.requestDelayMs,
}) {
  const mod = await import('google-play-scraper');
  const gplay = mod.default || mod;

  const seenIds = new Set();
  const collected = [];
  const weekCounts = new Map();
  let oldestSeen = null;

  function weekBucketKey(d) {
    return String(Math.floor(d.getTime() / (7 * 24 * 60 * 60 * 1000)));
  }

  async function runPass(sortMode, passTarget, maxPagesForPass, maxPerWeek = Infinity) {
    let nextPaginationToken = undefined;
    const pageSize = 150;
    let addedInPass = 0;

    for (let page = 0; page < maxPagesForPass && addedInPass < passTarget && collected.length < maxReviews; page++) {
      if ((page > 0 || collected.length > 0) && delayMs > 0) {
        await sleep(Math.min(delayMs, 500));
      }

      const response = await gplay.reviews({
        appId: packageName,
        lang,
        country,
        sort: sortMode,
        num: pageSize,
        paginate: true,
        nextPaginationToken,
      });

      const batch = Array.isArray(response?.data) ? response.data : [];
      if (batch.length === 0) {
        break;
      }

      let hitOlderThanCutoff = false;

      for (const item of batch) {
        if (addedInPass >= passTarget || collected.length >= maxReviews) break;

        const parsedDate = item.date ? new Date(item.date) : null;
        if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
          continue;
        }

        if (parsedDate < cutoffDate) {
          if (sortMode === gplay.sort.NEWEST) {
            hitOlderThanCutoff = true;
          }
          continue;
        }

        const rating = Number(item.score);
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
          continue;
        }

        const externalId = String(
          item.id || `${parsedDate.toISOString()}_${rating}_${(item.text || '').slice(0, 24)}`
        );
        if (seenIds.has(externalId)) {
          continue;
        }

        const wk = weekBucketKey(parsedDate);
        const currentWkCount = weekCounts.get(wk) || 0;
        if (currentWkCount >= maxPerWeek) {
          continue;
        }

        seenIds.add(externalId);
        weekCounts.set(wk, currentWkCount + 1);

        if (!oldestSeen || parsedDate < oldestSeen) {
          oldestSeen = parsedDate;
        }

        // Deliberately omit userName, userImage, replyText to ensure zero PII enters the pipeline
        collected.push({
          store: 'google_play',
          external_review_id: externalId,
          rating,
          title_raw: item.title || '',
          body_raw: item.text || '',
          app_version: item.version ? String(item.version) : null,
          review_date: parsedDate.toISOString(),
        });
        addedInPass++;
      }

      nextPaginationToken = response?.nextPaginationToken;
      if (!nextPaginationToken || hitOlderThanCutoff) {
        break;
      }
    }
  }

  // Pass 1: Recent reviews (captures fresh regressions & latest release feedback)
  const recentBudget = Math.max(20, Math.floor(maxReviews * 0.35));
  await runPass(gplay.sort.NEWEST, recentBudget, 2);

  // Check if Pass 1 already spans at least 60% of the requested lookback window
  const nowMs = Date.now();
  const windowSpanMs = Math.max(1, nowMs - cutoffDate.getTime());
  const coveredMs = oldestSeen ? nowMs - oldestSeen.getTime() : 0;
  const needsHistoricalSpread = coveredMs < windowSpanMs * 0.7 && collected.length < maxReviews;

  // Pass 2: Helpful/Relevant reviews spread across every week in [cutoffDate, now]
  // Capping per-week count prevents the newest 1-2 weeks from consuming the full quota.
  if (needsHistoricalSpread) {
    const remainingBudget = maxReviews - collected.length;
    const totalWeeks = Math.max(8, Math.round(windowSpanMs / (7 * 24 * 60 * 60 * 1000)));
    const perWeekCap = Math.max(20, Math.ceil(maxReviews / totalWeeks));
    await runPass(gplay.sort.HELPFULNESS, remainingBudget, 8, perWeekCap);
  }

  return collected;
}

module.exports = {
  fetchPlayStoreReviews,
};
