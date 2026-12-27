const config = require('../config');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetches publicly available Apple App Store reviews using Apple's official
 * public iTunes RSS Customer Reviews JSON feed.
 *
 * Pass 1: `sortby=mostrecent` (pages 1..10) for fresh reviews.
 * Pass 2: If Pass 1 didn't span the full 8-12 week lookback (high-volume apps),
 *         fetches `sortby=mosthelpful` (pages 1..5) filtered strictly to `date >= cutoffDate`.
 */
async function fetchAppStoreReviews({
  appId,
  country = 'us',
  cutoffDate,
  maxReviews = config.maxReviewsPerStore,
  delayMs = config.requestDelayMs,
}) {
  if (!appId) {
    return [];
  }

  const seenIds = new Set();
  const collected = [];
  let oldestSeen = null;

  async function runRssPass(sortBy, maxPages, passTarget) {
    let addedInPass = 0;

    for (let page = 1; page <= maxPages && addedInPass < passTarget && collected.length < maxReviews; page++) {
      if ((page > 1 || collected.length > 0) && delayMs > 0) {
        await sleep(Math.min(delayMs, 800));
      }

      const url = `https://itunes.apple.com/${encodeURIComponent(country)}/rss/customerreviews/page=${page}/id=${encodeURIComponent(appId)}/sortby=${sortBy}/json`;

      const res = await fetch(url, {
        headers: {
          'User-Agent': 'AI-App-Review-Insights-Analyser/1.0 (Public RSS Reader)',
          Accept: 'application/json',
        },
      });

      if (res.status === 404 || res.status === 400) {
        break;
      }
      if (!res.ok) {
        throw new Error(`Apple App Store RSS returned HTTP ${res.status} on page ${page}`);
      }

      const json = await res.json();
      const rawEntries = json?.feed?.entry;
      if (!rawEntries) {
        break;
      }

      const entries = Array.isArray(rawEntries) ? rawEntries : [rawEntries];
      let validReviewsOnPage = 0;
      let hitOlderThanCutoff = false;

      for (const entry of entries) {
        if (addedInPass >= passTarget || collected.length >= maxReviews) break;

        const ratingRaw = entry?.['im:rating']?.label;
        if (!ratingRaw) continue;

        const rating = Number.parseInt(ratingRaw, 10);
        if (Number.isNaN(rating) || rating < 1 || rating > 5) continue;

        validReviewsOnPage++;

        const updatedRaw = entry?.updated?.label;
        const parsedDate = updatedRaw ? new Date(updatedRaw) : null;
        if (!parsedDate || Number.isNaN(parsedDate.getTime())) continue;

        if (parsedDate < cutoffDate) {
          if (sortBy === 'mostrecent') {
            hitOlderThanCutoff = true;
          }
          continue;
        }

        const externalId = entry?.id?.label
          ? String(entry.id.label)
          : `${appId}_${parsedDate.toISOString()}_${rating}`;
        if (seenIds.has(externalId)) {
          continue;
        }
        seenIds.add(externalId);

        if (!oldestSeen || parsedDate < oldestSeen) {
          oldestSeen = parsedDate;
        }

        // Deliberately omit entry.author (name & uri) so zero PII enters the pipeline
        collected.push({
          store: 'apple_app_store',
          external_review_id: externalId,
          rating,
          title_raw: entry?.title?.label || '',
          body_raw: entry?.content?.label || '',
          app_version: entry?.['im:version']?.label ? String(entry['im:version'].label) : null,
          review_date: parsedDate.toISOString(),
        });
        addedInPass++;
      }

      if (validReviewsOnPage === 0 || hitOlderThanCutoff) {
        break;
      }
    }
  }

  // Pass 1: Most recent reviews (up to 55% of budget)
  const recentBudget = Math.max(25, Math.floor(maxReviews * 0.55));
  await runRssPass('mostrecent', 6, recentBudget);

  // Pass 2: Most helpful reviews across the full 8-12 week window if recent pass only covered recent days
  const nowMs = Date.now();
  const windowSpanMs = Math.max(1, nowMs - cutoffDate.getTime());
  const coveredMs = oldestSeen ? nowMs - oldestSeen.getTime() : 0;
  if (coveredMs < windowSpanMs * 0.6 && collected.length < maxReviews) {
    await runRssPass('mosthelpful', 6, maxReviews - collected.length);
  }

  return collected;
}

module.exports = {
  fetchAppStoreReviews,
};
