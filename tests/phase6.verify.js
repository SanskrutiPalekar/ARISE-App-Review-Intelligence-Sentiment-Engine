const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const tmpBase = path.join(os.tmpdir(), `phase6-test-${Date.now()}`);
fs.mkdirSync(tmpBase, { recursive: true });
process.env.DB_PATH = path.join(tmpBase, 'test.db');
process.env.REPORTS_DIR = path.join(tmpBase, 'reports');

const { createApp } = require('../src/server');
const { closeDatabase } = require('../src/db/database');

async function runTests() {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Spin up a local mock n8n webhook receiver to verify POST /api/apps/:id/rerun delegation
  let capturedWebhookBody = null;
  const mockN8n = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      capturedWebhookBody = JSON.parse(raw || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'completed',
          runId: 99,
          appName: 'Mocked App',
          runLabel: '2026-W49',
          gmailDraftId: 'r-mock-draft-12345',
          pulseText: 'Mock pulse under 250 words.',
        })
      );
    });
  });

  await new Promise((resolve) => mockN8n.listen(0, '127.0.0.1', resolve));
  const mockWebhookUrl = `http://127.0.0.1:${mockN8n.address().port}/webhook/analyze-app-reviews`;

  try {
    // 1. Health reports phase 6
    const healthRes = await fetch(`${baseUrl}/health`);
    const health = await healthRes.json();
    assert.equal(health.phase, 6);
    console.log('PASS 1: Health check reports Phase 6');

    // 2. Web UI assets served cleanly
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('ARISE') || html.includes('Review Insights'));
    assert.ok(html.includes('Re-run Analysis'));
    assert.ok(html.includes('Excel Dashboard (5 Sheets)'));
    assert.ok(html.includes('Weekly Pulse (1-Page PDF)'));

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);
    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);
    console.log('PASS 2: Static Web Dashboard (index.html, styles.css, app.js) served cleanly');

    // 3. Register two distinct apps (multi-app support)
    const app1Res = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'App One',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.example.appone',
        appStoreUrl: 'https://apps.apple.com/us/app/app-one/id1000001',
        recipientEmail: 'owner@example.com',
        weeksLookback: 10,
      }),
    });
    assert.equal(app1Res.status, 201);
    const { app: app1 } = await app1Res.json();

    const app2Res = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'App Two',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.example.apptwo',
        weeksLookback: 8,
      }),
    });
    assert.equal(app2Res.status, 201);

    // 4. Test one-click Re-run Analysis without passing any app URL again
    const rerunRes = await fetch(`${baseUrl}/api/apps/${app1.id}/rerun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxReviewsPerStore: 30,
        webhookUrlOverride: mockWebhookUrl,
        allowFallback: false,
      }),
    });
    assert.equal(rerunRes.status, 200);
    const rerunBody = await rerunRes.json();
    assert.equal(rerunBody.pipeline, 'n8n');
    assert.equal(rerunBody.gmailDraftId, 'r-mock-draft-12345');
    assert.equal(capturedWebhookBody.appId, app1.id);
    assert.equal(capturedWebhookBody.weeksLookback, 10);
    assert.equal(capturedWebhookBody.recipientEmail, 'owner@example.com');
    console.log('PASS 3: One-click POST /api/apps/:id/rerun triggers n8n cleanly without re-entering URLs');

    // 5. Verify strict per-user workspace isolation (User A vs User B)
    const wsA = { 'Content-Type': 'application/json', 'X-Workspace-Id': 'ws_user_alpha_001' };
    const wsB = { 'Content-Type': 'application/json', 'X-Workspace-Id': 'ws_user_beta_002' };

    const aCreate = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: wsA,
      body: JSON.stringify({
        name: 'User A Duolingo',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.duolingo',
      }),
    });
    assert.equal(aCreate.status, 201);
    const { app: appA } = await aCreate.json();

    // User B sidebar must be empty (cannot see User A's apps)
    const bListEmpty = await (await fetch(`${baseUrl}/api/apps`, { headers: wsB })).json();
    assert.equal(bListEmpty.count, 0, 'User B must not see User A apps in sidebar');

    // User B cannot view, delete, or re-run User A's app directly by ID
    assert.equal((await fetch(`${baseUrl}/api/apps/${appA.id}`, { headers: wsB })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/apps/${appA.id}`, { method: 'DELETE', headers: wsB })).status, 404);
    assert.equal(
      (await fetch(`${baseUrl}/api/apps/${appA.id}/rerun`, {
        method: 'POST',
        headers: wsB,
        body: JSON.stringify({ webhookUrlOverride: mockWebhookUrl, allowFallback: false }),
      })).status,
      404
    );

    // User B can independently add the exact same Play Store URL without collision
    const bCreate = await fetch(`${baseUrl}/api/apps`, {
      method: 'POST',
      headers: wsB,
      body: JSON.stringify({
        name: 'User B Duolingo',
        playStoreUrl: 'https://play.google.com/store/apps/details?id=com.duolingo',
      }),
    });
    assert.equal(bCreate.status, 201);
    const { app: appB } = await bCreate.json();
    assert.notEqual(appA.id, appB.id);

    const aList = await (await fetch(`${baseUrl}/api/apps`, { headers: wsA })).json();
    const bList = await (await fetch(`${baseUrl}/api/apps`, { headers: wsB })).json();
    assert.equal(aList.count, 1);
    assert.equal(aList.apps[0].name, 'User A Duolingo');
    assert.equal(bList.count, 1);
    assert.equal(bList.apps[0].name, 'User B Duolingo');
    console.log('PASS 4: Strict per-user workspace isolation verified (User A & User B only see their own apps)');

    console.log('\nALL PHASE 6 VERIFICATION CHECKS PASSED!');
  } finally {
    server.close();
    mockN8n.close();
    closeDatabase();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('PHASE 6 VERIFICATION FAILED:', err);
  process.exit(1);
});
