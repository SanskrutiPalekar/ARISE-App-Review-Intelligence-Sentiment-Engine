const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const testDbPath = path.join(os.tmpdir(), `phase2-test-${Date.now()}.db`);
process.env.DB_PATH = testDbPath;

const { createApp } = require('../src/server');
const { closeDatabase } = require('../src/db/database');
const { scrubPii, containsPotentialPii } = require('../src/utils/piiScrubber');
const { ingestAppReviews, listAppReviews } = require('../src/services/reviewIngestionService');

const runLiveCheck = process.argv.includes('--live');

async function runTests() {
  // 1. Unit test PII scrubber
  const dirtyText =
    'My name is John Carter. Email me at john.carter@example.com or call +1 (415) 555-9876! ' +
    'Check https://evil.example.org/me, @johncarter, IP 192.168.1.42, Order #ORD-998877. App v2.14.3 crashes!';
  const cleanText = scrubPii(dirtyText);
  assert.equal(containsPotentialPii(cleanText), false, `Residual PII found in: ${cleanText}`);
  assert.ok(!cleanText.includes('john.carter@example.com'));
  assert.ok(!cleanText.includes('555-9876'));
  assert.ok(!cleanText.includes('evil.example.org'));
  assert.ok(!cleanText.includes('@johncarter'));
  assert.ok(!cleanText.includes('192.168.1.42'));
  assert.ok(!cleanText.includes('ORD-998877'));
  assert.ok(!cleanText.includes('John Carter'));
  assert.ok(cleanText.includes('v2.14.3 crashes!'), 'Should preserve version numbers and issue text');
  console.log('PASS 1: PII scrubber removes emails, phones, handles, URLs, IPs, order IDs, and names while preserving review text');

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 2. Register an app via API (Play Store + Apple App Store)
    const createRes = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duolingo',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.duolingo&hl=en&gl=US',
        appStoreUrl: 'https://apps.apple.com/us/app/duolingo-language-lessons/id570060128',
        weeksLookback: 10,
      }),
    });
    assert.equal(createRes.status, 201);
    const { app: savedApp } = await createRes.json();

    // 3. Mocked ingestion: test 8-12 week window filtering, PII scrubbing, and zero duplicates on re-run
    const now = new Date();
    const daysAgo = (d) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000).toISOString();

    const mockPlayFetcher = async () => [
      {
        store: 'google_play',
        external_review_id: 'gp-1',
        rating: 1,
        title_raw: 'Crash on login',
        body_raw: 'App crashes constantly. Contact me at alice@test.com or 9876543210.',
        app_version: '5.10.0',
        review_date: daysAgo(5),
      },
      {
        store: 'google_play',
        external_review_id: 'gp-old',
        rating: 3,
        title_raw: 'Old review',
        body_raw: 'This review is 15 weeks old and must be skipped.',
        app_version: '4.0.0',
        review_date: daysAgo(105), // > 10 weeks
      },
    ];

    const mockAppleFetcher = async () => [
      {
        store: 'apple_app_store',
        external_review_id: 'ios-1',
        rating: 5,
        title_raw: 'Love it!',
        body_raw: 'Great UX! Follow @happyuser on socials.',
        app_version: '7.2.1',
        review_date: daysAgo(12),
      },
    ];

    const firstRun = await ingestAppReviews(savedApp.id, {
      playFetcher: mockPlayFetcher,
      appleFetcher: mockAppleFetcher,
      nowDate: now,
      delayMs: 0,
    });

    assert.equal(firstRun.insertedCount, 2, 'Should insert 1 Play + 1 Apple in-window review');
    assert.equal(firstRun.outOfWindowSkipped, 1, 'Should skip the 15-week-old review');
    assert.equal(firstRun.duplicateSkippedCount, 0);
    console.log('PASS 2: Ingested Play + Apple reviews and excluded reviews older than lookback window');

    // 4. Re-run ingestion with same reviews + 1 new review -> verify zero duplicates
    const secondRun = await ingestAppReviews(savedApp.id, {
      playFetcher: async () => [
        ...(await mockPlayFetcher()),
        {
          store: 'google_play',
          external_review_id: 'gp-2',
          rating: 2,
          title_raw: 'Slow checkout',
          body_raw: 'Payment screen hangs after update.',
          app_version: '5.11.0',
          review_date: daysAgo(1),
        },
      ],
      appleFetcher: mockAppleFetcher,
      nowDate: now,
      delayMs: 0,
    });

    assert.equal(secondRun.insertedCount, 1, 'Only the 1 brand-new review should be inserted');
    assert.equal(secondRun.duplicateSkippedCount, 2, '2 existing reviews must be skipped as duplicates');
    assert.equal(secondRun.totalReviewsInWindow, 3);
    console.log('PASS 3: Re-run ingestion avoided all duplicates and added only new reviews');

    // 5. Verify GET /api/apps/:id/reviews returns scrubbed, PII-free reviews
    const reviewsRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/reviews`);
    assert.equal(reviewsRes.status, 200);
    const reviewsBody = await reviewsRes.json();
    assert.equal(reviewsBody.total, 3);
    for (const r of reviewsBody.reviews) {
      assert.equal(containsPotentialPii(r.body_clean), false);
      assert.equal(containsPotentialPii(r.title_clean), false);
      assert.equal(r.author, undefined);
      assert.equal(r.userName, undefined);
    }
    console.log('PASS 4: GET /api/apps/:id/reviews returns strictly anonymized, PII-free records');

    // 6. Optional live public store fetch smoke test (--live)
    if (runLiveCheck) {
      const liveAppRes = await fetch(`${baseUrl}/api/apps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Spotify Live Check',
          playStoreUrl: 'https://play.google.com/store/apps/details?id=com.spotify.music&hl=en&gl=US',
          appStoreUrl: 'https://apps.apple.com/us/app/spotify-music-and-podcasts/id324684580',
          weeksLookback: 8,
        }),
      });
      const { app: liveApp } = await liveAppRes.json();

      const liveIngestRes = await fetch(`${baseUrl}/api/apps/${liveApp.id}/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxReviewsPerStore: 25 }),
      });
      assert.equal(liveIngestRes.status, 200);
      const liveSummary = await liveIngestRes.json();
      assert.ok(liveSummary.insertedCount > 0, `Expected >0 live reviews, got ${JSON.stringify(liveSummary)}`);

      // Re-ingest live immediately to confirm deduplication on real IDs
      const liveReRun = await fetch(`${baseUrl}/api/apps/${liveApp.id}/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxReviewsPerStore: 25 }),
      });
      const liveReSummary = await liveReRun.json();
      assert.ok(liveReSummary.duplicateSkippedCount > 0, 'Live re-run should skip already-stored reviews');

      const storedLive = listAppReviews(liveApp.id, { limit: 100 });
      for (const r of storedLive.reviews) {
        assert.equal(containsPotentialPii(r.body_clean), false, `PII detected in live review: ${r.body_clean}`);
      }

      console.log(
        `PASS 5 (LIVE): Fetched real public reviews — Play: ${liveSummary.byStore.google_play.inserted}, ` +
        `Apple: ${liveSummary.byStore.apple_app_store.inserted}, ` +
        `Duplicates skipped on re-run: ${liveReSummary.duplicateSkippedCount}, 0 PII leaked`
      );
    }

    console.log('\nALL PHASE 2 VERIFICATION CHECKS PASSED!');
  } finally {
    server.close();
    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(testDbPath + suffix)) {
        fs.unlinkSync(testDbPath + suffix);
      }
    }
  }
}

runTests().catch((err) => {
  console.error('PHASE 2 VERIFICATION FAILED:', err);
  process.exit(1);
});
