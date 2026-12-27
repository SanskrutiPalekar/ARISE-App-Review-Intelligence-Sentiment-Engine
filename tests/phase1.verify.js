const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Use a temporary isolated SQLite DB so verification doesn't pollute user data
const testDbPath = path.join(os.tmpdir(), `phase1-test-${Date.now()}.db`);
process.env.DB_PATH = testDbPath;

const { createApp } = require('../src/server');
const { closeDatabase } = require('../src/db/database');

async function runTests() {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check & schema verification
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.deepEqual(health.tables, [
      'analysis_runs',
      'apps',
      'issues',
      'review_classifications',
      'reviews',
      'themes',
    ]);
    console.log('PASS 1: Health endpoint & all 6 SQLite tables initialized');

    // 2. Register App #1 (Google Play + optional Apple App Store)
    const create1 = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.spotify.music&hl=en&gl=US',
        appStoreUrl: 'https://apps.apple.com/us/app/spotify-music-and-podcasts/id324684580',
        weeksLookback: 10,
      }),
    });
    assert.equal(create1.status, 201);
    const body1 = await create1.json();
    assert.equal(body1.app.play_package_name, 'com.spotify.music');
    assert.equal(body1.app.app_store_id, '324684580');
    assert.equal(body1.app.app_store_country, 'us');
    console.log('PASS 2: Registered App #1 (Play Store + Apple App Store)');

    // 3. Register App #2 (Google Play ONLY — Apple optional)
    const create2 = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duolingo',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.duolingo',
        weeksLookback: 12,
      }),
    });
    assert.equal(create2.status, 201);
    const body2 = await create2.json();
    assert.equal(body2.app.play_package_name, 'com.duolingo');
    assert.equal(body2.app.app_store_id, null);
    console.log('PASS 3: Registered App #2 (Play Store only — Apple optional)');

    // 4. Reject invalid Play Store URL
    const badPlay = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playStoreUrl: 'https://example.com/not-play-store' }),
    });
    assert.equal(badPlay.status, 400);
    console.log('PASS 4: Rejected invalid Google Play Store URL');

    // 5. Reject out-of-range weeksLookback (must be 8-12)
    const badWeeks = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.whatsapp',
        weeksLookback: 4,
      }),
    });
    assert.equal(badWeeks.status, 400);
    console.log('PASS 5: Enforced 8-12 weeks lookback range');

    // 6. Duplicate prevention for same Play Store URL
    const dupRes = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.duolingo',
      }),
    });
    assert.equal(dupRes.status, 409);
    console.log('PASS 6: Prevented duplicate app registration');

    // 7. List multiple saved apps
    const listRes = await fetch(`${baseUrl}/api/apps`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.count, 2);
    console.log('PASS 7: Listed multiple saved apps cleanly');

    console.log('\nALL PHASE 1 VERIFICATION CHECKS PASSED!');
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
  console.error('PHASE 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
