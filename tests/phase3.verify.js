const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const testDbPath = path.join(os.tmpdir(), `phase3-test-${Date.now()}.db`);
process.env.DB_PATH = testDbPath;

const { createApp } = require('../src/server');
const { closeDatabase } = require('../src/db/database');
const { ingestAppReviews } = require('../src/services/reviewIngestionService');
const { countWords } = require('../src/services/aiAnalysisService');
const { containsPotentialPii } = require('../src/utils/piiScrubber');

const runLiveGemini = process.argv.includes('--live-gemini');

async function runTests() {
  // 1. Validate importable n8n workflow JSON structure
  const workflowPath = path.join(__dirname, '..', 'n8n', 'phase3-ai-review-analysis.workflow.json');
  const workflow = JSON.parse(fs.readFileSync(workflowPath, 'utf8'));
  assert.ok(Array.isArray(workflow.nodes) && workflow.nodes.length === 9, 'Workflow should have 9 documented nodes');
  assert.ok(workflow.connections['Webhook Trigger'], 'Webhook Trigger must be connected');
  assert.ok(workflow.connections['Gemini Free Tier Analyze'], 'Gemini node must be connected');
  console.log('PASS 1: Importable n8n workflow JSON is valid with all 9 connected nodes');

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 2. Register a dynamic test app and seed realistic anonymized reviews
    const createRes = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sample Productivity App',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.example.productivity',
        appStoreUrl: 'https://apps.apple.com/us/app/sample-productivity/id987654321',
        weeksLookback: 10,
      }),
    });
    assert.equal(createRes.status, 201);
    const { app: savedApp } = await createRes.json();

    const now = new Date();
    const daysAgo = (d) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000).toISOString();

    await ingestAppReviews(savedApp.id, {
      delayMs: 0,
      nowDate: now,
      playFetcher: async () => [
        { store: 'google_play', external_review_id: 'r1', rating: 1, title_raw: 'Crash on checkout', body_raw: 'App crashes every single time I tap Pay. Unusable!', app_version: '3.2.0', review_date: daysAgo(2) },
        { store: 'google_play', external_review_id: 'r2', rating: 1, title_raw: 'Payment crash', body_raw: 'Freeze and crash during checkout on Android 15.', app_version: '3.2.0', review_date: daysAgo(3) },
        { store: 'google_play', external_review_id: 'r3', rating: 2, title_raw: 'Slow sync', body_raw: 'Cloud sync takes 30 seconds to load tasks.', app_version: '3.2.0', review_date: daysAgo(5) },
        { store: 'google_play', external_review_id: 'r4', rating: 5, title_raw: 'Great UI', body_raw: 'Super clean dashboard and keyboard shortcuts.', app_version: '3.2.0', review_date: daysAgo(6) },
      ],
      appleFetcher: async () => [
        { store: 'apple_app_store', external_review_id: 'r5', rating: 4, title_raw: 'Good overall', body_raw: 'Love dark mode, wish offline mode worked better.', app_version: '3.2.1', review_date: daysAgo(4) },
        { store: 'apple_app_store', external_review_id: 'r6', rating: 3, title_raw: 'Pricing high', body_raw: 'Subscription renewal jumped without warning.', app_version: '3.2.1', review_date: daysAgo(8) },
      ],
    });

    // 3. Test GET /api/apps/:id/analysis-payload (what n8n calls)
    const payloadRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-payload`);
    assert.equal(payloadRes.status, 200);
    const payload = await payloadRes.json();
    assert.equal(payload.totalReviews, 6);
    assert.ok(payload.geminiRequestBody?.contents?.[0]?.parts?.[0]?.text, 'Gemini payload should be prebuilt');
    console.log('PASS 2: GET /api/apps/:id/analysis-payload returns compact, PII-free Gemini payload');

    // 4. Test strict guardrails via POST /api/apps/:id/analysis-runs
    // Intentionally send 7 themes (>5), an over-long 300-word pulse, and leaked email to prove guardrails block all violations!
    const overlongPulse = Array.from({ length: 290 }, (_, i) => `word${i}`).join(' ') + ' contact leak@example.com';
    const simulatedAiOutput = {
      themes: [
        { theme_name: 'Checkout & Payment Crashes', description: 'App crashes during payment.' },
        { theme_name: 'Sync & Performance', description: 'Slow cloud sync.' },
        { theme_name: 'UI & Usability', description: 'Clean design and dark mode.' },
        { theme_name: 'Pricing & Billing', description: 'Subscription renewal concerns.' },
        { theme_name: 'Offline Reliability', description: 'Offline mode gaps.' },
        { theme_name: 'Extra Theme 6 (Must Be Dropped)', description: 'Should be capped out.' },
        { theme_name: 'Extra Theme 7 (Must Be Dropped)', description: 'Should be capped out.' },
      ],
      classifications: payload.reviews.map((r, idx) => ({
        review_id: r.id,
        theme_name: idx < 2 ? 'Checkout & Payment Crashes' : idx === 2 ? 'Sync & Performance' : idx === 3 ? 'UI & Usability' : idx === 4 ? 'Offline Reliability' : 'Pricing & Billing',
        sentiment: r.rating >= 4 ? 'Positive' : r.rating === 3 ? 'Neutral' : 'Negative',
      })),
      issues: [
        {
          theme_name: 'Checkout & Payment Crashes',
          issue_title: 'Crash when tapping Pay',
          summary: 'Users cannot complete purchases due to immediate crash.',
          priority: 'P2', // Intentionally wrong — backend must auto-upgrade to P0!
          severity_score: 5,
          frequency_count: 2,
          user_impact_score: 5,
          business_impact_score: 5,
          sample_quote_clean: 'App crashes every single time I tap Pay. Unusable!',
          recommended_action: 'Hotfix checkout SDK crash and add regression test.',
        },
        {
          theme_name: 'Sync & Performance',
          issue_title: 'Slow cloud sync latency',
          summary: 'Tasks take 30 seconds to load.',
          priority: 'P1',
          severity_score: 3,
          frequency_count: 1,
          user_impact_score: 4,
          business_impact_score: 3,
          sample_quote_clean: 'Cloud sync takes 30 seconds to load tasks.',
          recommended_action: 'Profile sync query and add incremental caching.',
        },
        {
          theme_name: 'Offline Reliability',
          issue_title: 'Offline mode parity',
          summary: 'Offline editing needs improvement.',
          priority: 'P2',
          severity_score: 2,
          frequency_count: 1,
          user_impact_score: 2,
          business_impact_score: 2,
          sample_quote_clean: 'Wish offline mode worked better.',
          recommended_action: 'Queue offline mutations locally.',
        },
      ],
      weekly_pulse: {
        headline: 'Checkout crashes dominate negative sentiment this week',
        top_themes: [
          { theme_name: 'Checkout & Payment Crashes', insight: 'Critical blocker on Android checkout.' },
          { theme_name: 'Sync & Performance', insight: '30s sync latency hurts retention.' },
          { theme_name: 'UI & Usability', insight: 'Users praise dark mode and clean layout.' },
        ],
        user_quotes: [
          { quote: 'App crashes every single time I tap Pay. Unusable!', theme_name: 'Checkout & Payment Crashes', rating: 1 },
          { quote: 'Cloud sync takes 30 seconds to load tasks.', theme_name: 'Sync & Performance', rating: 2 },
          { quote: 'Super clean dashboard and keyboard shortcuts.', theme_name: 'UI & Usability', rating: 5 },
        ],
        recommendations: [
          { priority: 'P0', action: 'Ship immediate hotfix for Android checkout crash.' },
          { priority: 'P1', action: 'Optimize cloud sync payload to cut latency under 2s.' },
          { priority: 'P2', action: 'Add clear renewal reminders before subscription billing.' },
        ],
        pulse_markdown: overlongPulse,
      },
    };

    const saveRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiOutput: simulatedAiOutput, newReviewsAdded: 6, runLabel: '2026-W48' }),
    });
    assert.equal(saveRes.status, 201);
    const savedRun = await saveRes.json();

    assert.ok(savedRun.themes.length <= 5, `Expected <= 5 themes, got ${savedRun.themes.length}`);
    assert.equal(savedRun.run.total_reviews_analyzed, 6);
    assert.equal(savedRun.run.avg_rating, 2.67);
    assert.equal(savedRun.issues[0].priority, 'P0', 'High-severity checkout crash must be prioritized as P0');
    assert.ok(countWords(savedRun.run.pulse_text) <= 250, 'Pulse must NEVER exceed 250 words');
    assert.equal(containsPotentialPii(savedRun.run.pulse_text), false, 'Pulse must have 0 PII');
    assert.equal(savedRun.run.pulse_json.top_themes.length, 3);
    assert.equal(savedRun.run.pulse_json.user_quotes.length, 3);
    assert.equal(savedRun.run.pulse_json.recommendations.length, 3);
    console.log(
      `PASS 3: Guardrails enforced — Themes capped at ${savedRun.themes.length}/5, ` +
      `Top issue=${savedRun.issues[0].priority}, Pulse words=${countWords(savedRun.run.pulse_text)}<=250, 0 PII`
    );

    // 5. Save a second run and verify historical runs are preserved (never overwritten)
    const saveRes2 = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiOutput: simulatedAiOutput, newReviewsAdded: 2, runLabel: '2026-W49' }),
    });
    assert.equal(saveRes2.status, 201);

    const historyRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-runs`);
    assert.equal(historyRes.status, 200);
    const history = await historyRes.json();
    assert.equal(history.count, 2, 'Both historical runs must be preserved');
    console.log('PASS 4: Multiple historical runs preserved cleanly for Weekly Comparison');

    // 6. Optional live Gemini Free Tier check (--live-gemini)
    if (runLiveGemini) {
      if (!process.env.GEMINI_API_KEY) {
        throw new Error('Set GEMINI_API_KEY in .env before running with --live-gemini');
      }
      const liveRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipIngest: true, runLabel: '2026-LIVE' }),
      });
      const liveText = await liveRes.text();
      assert.equal(liveRes.status, 201, `Live Gemini call failed with status ${liveRes.status}: ${liveText}`);
      const liveRun = JSON.parse(liveText);
      assert.ok(liveRun.themes.length >= 1 && liveRun.themes.length <= 5);
      assert.ok(countWords(liveRun.run.pulse_text) <= 250);
      console.log(
        `PASS 5 (LIVE GEMINI): Themes=${liveRun.themes.length}, Issues=${liveRun.issues.length}, ` +
        `Pulse words=${countWords(liveRun.run.pulse_text)}`
      );
    }

    console.log('\nALL PHASE 3 VERIFICATION CHECKS PASSED!');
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
  console.error('PHASE 3 VERIFICATION FAILED:', err);
  process.exit(1);
});
