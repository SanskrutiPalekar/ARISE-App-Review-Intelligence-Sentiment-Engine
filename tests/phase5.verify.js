const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const tmpBase = path.join(os.tmpdir(), `phase5-test-${Date.now()}`);
fs.mkdirSync(tmpBase, { recursive: true });
process.env.DB_PATH = path.join(tmpBase, 'test.db');
process.env.REPORTS_DIR = path.join(tmpBase, 'reports');

const { createApp } = require('../src/server');
const { closeDatabase } = require('../src/db/database');
const { ingestAppReviews } = require('../src/services/reviewIngestionService');
const { containsPotentialPii } = require('../src/utils/piiScrubber');

async function runTests() {
  // 1. Validate Phase 5 n8n workflow JSON (Gmail Draft + dual binary attachments)
  const wfPath = path.join(__dirname, '..', 'n8n', 'phase5-full-gmail-draft.workflow.json');
  const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
  assert.equal(wf.nodes.length, 16, 'Phase 5 workflow should have 16 nodes');

  const gmailNode = wf.nodes.find((n) => n.name === 'Gmail: Create Draft');
  assert.ok(gmailNode, 'Gmail: Create Draft node must exist');
  assert.equal(gmailNode.parameters.resource, 'draft');
  assert.equal(gmailNode.parameters.operation, 'create');
  const attachedProps = gmailNode.parameters.options.attachmentsUi.attachmentsBinary.map((a) => a.property);
  assert.deepEqual(attachedProps, ['excelFile', 'pdfFile'], 'Gmail draft must attach BOTH excelFile and pdfFile');
  assert.ok(wf.connections['Combine Excel & PDF Attachments'], 'Combine attachments node must be wired');
  assert.ok(wf.connections['Gmail: Create Draft'], 'Gmail Draft node must be wired to Save Gmail Draft ID');
  console.log('PASS 1: Phase 5 n8n workflow JSON validated (16 nodes, Gmail Create Draft, Excel + PDF binary attachments)');

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 2. Register app with default recipient email, seed reviews, save run & build reports
    const createRes = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'CloudNotes App',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.example.cloudnotes',
        recipientEmail: 'pm-team@example.org',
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
        { store: 'google_play', external_review_id: 'cn1', rating: 1, title_raw: 'Lost notes', body_raw: 'Sync wiped my checklist after update. My email is secret@private.com', app_version: '2.0.1', review_date: daysAgo(2) },
        { store: 'google_play', external_review_id: 'cn2', rating: 5, title_raw: 'Fast search', body_raw: 'Instant full-text search across all notebooks.', app_version: '2.0.1', review_date: daysAgo(4) },
      ],
    });

    const payloadRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-payload`);
    const payload = await payloadRes.json();

    const runRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runLabel: '2026-W49',
        newReviewsAdded: 2,
        aiOutput: {
          themes: [
            { theme_name: 'Sync & Data Loss', description: 'Notes missing after sync.' },
            { theme_name: 'Search Experience', description: 'Fast full-text search praised.' },
          ],
          classifications: payload.reviews.map((r) => ({
            review_id: r.id,
            theme_name: r.rating <= 2 ? 'Sync & Data Loss' : 'Search Experience',
            sentiment: r.rating >= 4 ? 'Positive' : 'Negative',
          })),
          issues: [
            {
              theme_name: 'Sync & Data Loss',
              issue_title: 'Checklist overwritten during sync',
              summary: 'Users lose checklist items after v2.0.1 sync.',
              priority: 'P0',
              severity_score: 5,
              frequency_count: 2,
              user_impact_score: 5,
              business_impact_score: 5,
              sample_quote_clean: 'Sync wiped my checklist after update.',
              recommended_action: 'Add conflict-resolution backup before sync overwrite.',
            },
          ],
          weekly_pulse: {
            headline: 'Sync data-loss bug requires immediate P0 hotfix',
            top_themes: [
              { theme_name: 'Sync & Data Loss', insight: 'Critical data-loss reports on v2.0.1.' },
              { theme_name: 'Search Experience', insight: 'Search speed remains a top delighter.' },
            ],
            user_quotes: [
              { quote: 'Sync wiped my checklist after update.', theme_name: 'Sync & Data Loss', rating: 1 },
              { quote: 'Instant full-text search across all notebooks.', theme_name: 'Search Experience', rating: 5 },
            ],
            recommendations: [
              { priority: 'P0', action: 'Pause v2.0.1 rollout and add pre-sync local snapshot.' },
              { priority: 'P1', action: 'Add sync status indicator and retry banner.' },
              { priority: 'P2', action: 'Promote instant search shortcut in onboarding.' },
            ],
            pulse_markdown: 'A critical v2.0.1 sync regression is wiping checklists and needs an immediate P0 hotfix, while users continue loving instant full-text search.',
          },
        },
      }),
    });
    const runData = await runRes.json();

    // Generate reports
    const repRes = await fetch(`${baseUrl}/api/analysis-runs/${runData.run.id}/reports`, { method: 'POST' });
    assert.equal(repRes.status, 201);

    // 3. Verify GET /api/analysis-runs/:runId/email-payload
    const emailRes = await fetch(`${baseUrl}/api/analysis-runs/${runData.run.id}/email-payload`);
    assert.equal(emailRes.status, 200);
    const emailPayload = await emailRes.json();
    assert.equal(emailPayload.to, 'pm-team@example.org');
    assert.ok(emailPayload.subject.includes('CloudNotes App'));
    assert.ok(emailPayload.subject.includes('1 P0'));
    assert.ok(emailPayload.htmlBody.includes('Weekly Product Pulse'));
    assert.equal(containsPotentialPii(emailPayload.textBody), false, 'Email text body must contain 0 PII');
    assert.equal(containsPotentialPii(emailPayload.htmlBody), false, 'Email HTML body must contain 0 PII');
    assert.equal(emailPayload.attachments.excelDownloadUrl, `/api/analysis-runs/${runData.run.id}/download/excel`);
    assert.equal(emailPayload.attachments.pdfDownloadUrl, `/api/analysis-runs/${runData.run.id}/download/pdf`);
    console.log('PASS 2: GET /api/analysis-runs/:runId/email-payload returns clean HTML/text draft & attachment URLs with 0 PII');

    // 4. Verify recipient override via query param
    const overrideRes = await fetch(`${baseUrl}/api/analysis-runs/${runData.run.id}/email-payload?to=exec@company.com`);
    const overrideBody = await overrideRes.json();
    assert.equal(overrideBody.to, 'exec@company.com');
    console.log('PASS 3: Recipient email override (?to=...) works cleanly');

    // 5. Verify PATCH /api/analysis-runs/:runId/gmail-draft persists Draft ID
    const patchRes = await fetch(`${baseUrl}/api/analysis-runs/${runData.run.id}/gmail-draft`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gmailDraftId: 'r-9876543210abcdef' }),
    });
    assert.equal(patchRes.status, 200);

    const historyRes = await fetch(`${baseUrl}/api/apps/${savedApp.id}/analysis-runs`);
    const history = await historyRes.json();
    assert.equal(history.runs[0].gmail_draft_id, 'r-9876543210abcdef');
    console.log('PASS 4: PATCH /api/analysis-runs/:runId/gmail-draft saved & persisted Gmail Draft ID in SQLite');

    console.log('\nALL PHASE 5 VERIFICATION CHECKS PASSED!');
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('PHASE 5 VERIFICATION FAILED:', err);
  process.exit(1);
});
