const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ExcelJS = require('exceljs');

const tmpBase = path.join(os.tmpdir(), `phase4-test-${Date.now()}`);
fs.mkdirSync(tmpBase, { recursive: true });
const testDbPath = path.join(tmpBase, 'test.db');
const testReportsDir = path.join(tmpBase, 'reports');
process.env.DB_PATH = testDbPath;
process.env.REPORTS_DIR = testReportsDir;

const { createApp } = require('../src/server');
const { closeDatabase } = require('../src/db/database');
const { ingestAppReviews } = require('../src/services/reviewIngestionService');
const { containsPotentialPii } = require('../src/utils/piiScrubber');

async function runTests() {
  // 1. Validate Phase 4 n8n workflow JSON
  const wfPath = path.join(__dirname, '..', 'n8n', 'phase4-ai-review-reports.workflow.json');
  const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
  assert.equal(wf.nodes.length, 10, 'Phase 4 workflow should have 10 nodes');
  assert.ok(wf.connections['Generate Excel & PDF Reports'], 'Report generation node must be connected');
  console.log('PASS 1: Phase 4 n8n workflow JSON is valid with 10 connected nodes');

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 2. Register app & seed anonymized reviews
    const createRes = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'PulseTrack Fitness',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.example.pulsetrack',
        appStoreUrl: 'https://apps.apple.com/us/app/pulsetrack-fitness/id1122334455',
        weeksLookback: 10,
      }),
    });
    const { app: savedApp } = await createRes.json();

    const now = new Date();
    const daysAgo = (d) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000).toISOString();

    await ingestAppReviews(savedApp.id, {
      delayMs: 0,
      nowDate: now,
      playFetcher: async () => [
        { store: 'google_play', external_review_id: 'gp1', rating: 1, title_raw: 'Sync crash', body_raw: 'App crashes whenever syncing wearable data after v4.1.', app_version: '4.1.0', review_date: daysAgo(2) },
        { store: 'google_play', external_review_id: 'gp2', rating: 2, title_raw: 'Battery drain', body_raw: 'Background GPS drains 40% battery in one walk.', app_version: '4.1.0', review_date: daysAgo(4) },
        { store: 'google_play', external_review_id: 'gp3', rating: 5, title_raw: 'Love workouts', body_raw: 'Guided audio workouts are super motivating and easy to follow.', app_version: '4.1.0', review_date: daysAgo(6) },
      ],
      appleFetcher: async () => [
        { store: 'apple_app_store', external_review_id: 'ios1', rating: 1, title_raw: 'Crash on start', body_raw: 'Freezes on splash screen since the latest update.', app_version: '4.1.2', review_date: daysAgo(1) },
        { store: 'apple_app_store', external_review_id: 'ios2', rating: 4, title_raw: 'Clean stats', body_raw: 'Weekly charts look great, just fix wearable sync.', app_version: '4.1.2', review_date: daysAgo(5) },
      ],
    });

    const payloadRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-payload`);
    const payload = await payloadRes.json();

    const buildAiOutput = (headline) => ({
      themes: [
        { theme_name: 'App Stability & Crashes', description: 'Startup and wearable sync crashes.' },
        { theme_name: 'Battery & Performance', description: 'Background GPS power consumption.' },
        { theme_name: 'Workout Content & UX', description: 'Positive sentiment for guided workouts and charts.' },
      ],
      classifications: payload.reviews.map((r) => ({
        review_id: r.id,
        theme_name: r.rating <= 1 ? 'App Stability & Crashes' : r.rating === 2 ? 'Battery & Performance' : 'Workout Content & UX',
        sentiment: r.rating >= 4 ? 'Positive' : r.rating === 3 ? 'Neutral' : 'Negative',
      })),
      issues: [
        {
          theme_name: 'App Stability & Crashes',
          issue_title: 'Crash during wearable sync & startup',
          summary: 'Users on v4.1 experience crashes on launch and during watch sync.',
          priority: 'P0',
          severity_score: 5,
          frequency_count: 2,
          user_impact_score: 5,
          business_impact_score: 5,
          sample_quote_clean: 'App crashes whenever syncing wearable data after v4.1.',
          recommended_action: 'Release emergency v4.1.3 crash hotfix and add startup crash guard.',
        },
        {
          theme_name: 'Battery & Performance',
          issue_title: 'High GPS background battery drain',
          summary: 'GPS polling drains battery rapidly during walks.',
          priority: 'P1',
          severity_score: 4,
          frequency_count: 1,
          user_impact_score: 4,
          business_impact_score: 3,
          sample_quote_clean: 'Background GPS drains 40% battery in one walk.',
          recommended_action: 'Switch background location updates to adaptive intervals.',
        },
        {
          theme_name: 'Workout Content & UX',
          issue_title: 'Expand weekly chart filters',
          summary: 'Users like charts and want richer views.',
          priority: 'P2',
          severity_score: 2,
          frequency_count: 1,
          user_impact_score: 2,
          business_impact_score: 2,
          sample_quote_clean: 'Weekly charts look great, just fix wearable sync.',
          recommended_action: 'Add custom date range selector in Q2.',
        },
      ],
      weekly_pulse: {
        headline,
        top_themes: [
          { theme_name: 'App Stability & Crashes', insight: '40% of sampled reviews cite v4.1 launch or wearable sync crashes.' },
          { theme_name: 'Workout Content & UX', insight: 'Guided audio workouts and weekly charts remain strong retention drivers.' },
          { theme_name: 'Battery & Performance', insight: 'GPS battery drain impacts daily outdoor walkers.' },
        ],
        user_quotes: [
          { quote: 'App crashes whenever syncing wearable data after v4.1.', theme_name: 'App Stability & Crashes', rating: 1 },
          { quote: 'Background GPS drains 40% battery in one walk.', theme_name: 'Battery & Performance', rating: 2 },
          { quote: 'Guided audio workouts are super motivating and easy to follow.', theme_name: 'Workout Content & UX', rating: 5 },
        ],
        recommendations: [
          { priority: 'P0', action: 'Ship v4.1.3 hotfix for wearable sync and splash-screen crashes.' },
          { priority: 'P1', action: 'Optimize background GPS polling interval to cut battery use by 50%.' },
          { priority: 'P2', action: 'Highlight guided audio workouts in onboarding to lift conversion.' },
        ],
        pulse_markdown:
          'Stability regressions in v4.1 drove negative sentiment this week, led by startup freezes and wearable sync crashes. Despite stability issues, users continue praising guided audio workouts and clean weekly charts. Immediate engineering focus should prioritize a v4.1.3 crash hotfix followed by GPS battery optimization.',
      },
    });

    // Save Week 1 (Baseline) + Week 2 (Current) to test Weekly Comparison WoW deltas
    const run1Res = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiOutput: buildAiOutput('Week 1 Baseline Pulse'), newReviewsAdded: 5, runLabel: '2026-W48' }),
    });
    assert.equal(run1Res.status, 201);

    const run2Res = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiOutput: buildAiOutput('Week 2 Stability Alert'), newReviewsAdded: 2, runLabel: '2026-W49' }),
    });
    assert.equal(run2Res.status, 201);
    const run2 = await run2Res.json();

    // 3. Generate Excel & PDF reports via API
    const reportRes = await fetch(`${baseUrl}/api/analysis-runs/${run2.run.id}/reports`, {
      method: 'POST',
    });
    assert.equal(reportRes.status, 201);
    const reportMeta = await reportRes.json();
    assert.deepEqual(reportMeta.excel.sheets, [
      'Executive Dashboard',
      'Review Database',
      'Priority Tracker',
      'Theme Analysis',
      'Weekly Comparison',
    ]);
    assert.equal(reportMeta.pdf.pageCount, 1, 'PDF must strictly be a single page');
    console.log('PASS 2: Generated 5-sheet Excel Dashboard and strictly 1-page PDF');

    // 4. Inspect generated Excel workbook with ExcelJS to verify structure, formulas & 0 PII
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(reportMeta.excel.filePath);
    assert.equal(wb.worksheets.length, 5);
    assert.equal(wb.getWorksheet('Review Database').rowCount, 6); // 1 header + 5 reviews
    assert.equal(wb.getWorksheet('Priority Tracker').rowCount, 4); // 1 header + 3 issues
    assert.equal(wb.getWorksheet('Theme Analysis').rowCount, 5); // 1 header + 3 themes + TOTAL
    assert.equal(wb.getWorksheet('Weekly Comparison').rowCount, 3); // 1 header + 2 runs (Baseline + Current)

    wb.eachSheet((ws) => {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          const val = typeof cell.value === 'object' && cell.value?.result !== undefined ? cell.value.result : cell.value;
          assert.equal(containsPotentialPii(String(val || '')), false, `Potential PII in sheet ${ws.name}: ${val}`);
        });
      });
    });
    console.log('PASS 3: Verified all 5 Excel sheets, row counts, WoW comparison, and 0 PII across every cell');

    // 5. Verify binary HTTP download endpoints for Excel & PDF (used by UI and Phase 5 Gmail attachments)
    const excelDl = await fetch(`${baseUrl}${reportMeta.excel.downloadUrl}`);
    assert.equal(excelDl.status, 200);
    const excelBuf = Buffer.from(await excelDl.arrayBuffer());
    assert.equal(excelBuf.slice(0, 2).toString('utf8'), 'PK', 'Excel file must be a valid .xlsx zip archive');

    const pdfDl = await fetch(`${baseUrl}${reportMeta.pdf.downloadUrl}`);
    assert.equal(pdfDl.status, 200);
    const pdfBuf = Buffer.from(await pdfDl.arrayBuffer());
    assert.equal(pdfBuf.slice(0, 5).toString('utf8'), '%PDF-', 'PDF file must start with %PDF- signature');
    console.log(`PASS 4: HTTP download endpoints streamed valid Excel (${excelBuf.length} bytes) & 1-page PDF (${pdfBuf.length} bytes)`);

    // 6. Verify Weekly Comparison API endpoint
    const trendRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/weekly-comparison`);
    assert.equal(trendRes.status, 200);
    const trend = await trendRes.json();
    assert.equal(trend.count, 2);
    assert.equal(trend.history[0].rating_delta, null);
    assert.equal(trend.history[1].rating_delta, 0);
    console.log('PASS 5: Weekly Comparison API returned chronological history with WoW deltas');

    console.log('\nALL PHASE 4 VERIFICATION CHECKS PASSED!');
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('PHASE 4 VERIFICATION FAILED:', err);
  process.exit(1);
});
