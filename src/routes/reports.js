const fs = require('fs');
const path = require('path');
const express = require('express');
const { getDatabase } = require('../db/database');
const { assertAppAccess } = require('../middleware/workspace');
const { generateReportsForRun, getWeeklyHistoryForApp } = require('../services/reportService');
const { buildEmailDraftPayload } = require('../services/emailDraftService');

const router = express.Router();

function loadAuthorizedRun(runId, req) {
  const db = getDatabase();
  const row = db
    .prepare(`
      SELECT ar.id, ar.app_id, ar.excel_path, ar.pdf_path, a.workspace_id
      FROM analysis_runs ar
      JOIN apps a ON a.id = ar.app_id
      WHERE ar.id = ?
    `)
    .get(runId);
  if (!row || !assertAppAccess(row, req)) return null;
  return row;
}

// POST /api/analysis-runs/:runId/reports — Generate 5-sheet Excel & 1-page PDF
router.post('/analysis-runs/:runId/reports', async (req, res, next) => {
  try {
    const runId = Number.parseInt(req.params.runId, 10);
    if (Number.isNaN(runId)) {
      return res.status(400).json({ error: 'Invalid runId.' });
    }
    if (!loadAuthorizedRun(runId, req)) {
      return res.status(404).json({ error: 'Analysis run not found.' });
    }
    const result = await generateReportsForRun(runId);
    return res.status(201).json(result);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    return next(err);
  }
});

// GET /api/analysis-runs/:runId/download/excel — Download/stream .xlsx binary
router.get('/analysis-runs/:runId/download/excel', async (req, res, next) => {
  try {
    const runId = Number.parseInt(req.params.runId, 10);
    if (Number.isNaN(runId)) {
      return res.status(400).json({ error: 'Invalid runId.' });
    }
    let run = loadAuthorizedRun(runId, req);
    if (!run) {
      return res.status(404).json({ error: 'Analysis run not found.' });
    }
    if (!run.excel_path || !fs.existsSync(run.excel_path)) {
      const generated = await generateReportsForRun(runId);
      run = { id: runId, excel_path: generated.excel.filePath };
    }
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(run.excel_path)}"`);
    return fs.createReadStream(run.excel_path).pipe(res);
  } catch (err) {
    return next(err);
  }
});

// GET /api/analysis-runs/:runId/download/pdf — Download/stream 1-page .pdf binary
router.get('/analysis-runs/:runId/download/pdf', async (req, res, next) => {
  try {
    const runId = Number.parseInt(req.params.runId, 10);
    if (Number.isNaN(runId)) {
      return res.status(400).json({ error: 'Invalid runId.' });
    }
    let run = loadAuthorizedRun(runId, req);
    if (!run) {
      return res.status(404).json({ error: 'Analysis run not found.' });
    }
    if (!run.pdf_path || !fs.existsSync(run.pdf_path)) {
      const generated = await generateReportsForRun(runId);
      run = { id: runId, pdf_path: generated.pdf.filePath };
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(run.pdf_path)}"`);
    return fs.createReadStream(run.pdf_path).pipe(res);
  } catch (err) {
    return next(err);
  }
});

// GET /api/analysis-runs/:runId/email-payload — Formatted zero-PII Gmail draft payload for n8n
router.get('/analysis-runs/:runId/email-payload', (req, res, next) => {
  try {
    const runId = Number.parseInt(req.params.runId, 10);
    if (Number.isNaN(runId)) {
      return res.status(400).json({ error: 'Invalid runId.' });
    }
    if (!loadAuthorizedRun(runId, req)) {
      return res.status(404).json({ error: 'Analysis run not found.' });
    }
    const payload = buildEmailDraftPayload(runId, {
      recipientEmailOverride: req.query.to,
    });
    return res.json(payload);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    return next(err);
  }
});

// PATCH /api/analysis-runs/:runId/gmail-draft — Save Gmail Draft ID created by n8n
router.patch('/analysis-runs/:runId/gmail-draft', (req, res) => {
  const runId = Number.parseInt(req.params.runId, 10);
  if (Number.isNaN(runId)) {
    return res.status(400).json({ error: 'Invalid runId.' });
  }
  if (!loadAuthorizedRun(runId, req)) {
    return res.status(404).json({ error: 'Analysis run not found.' });
  }
  const { gmailDraftId } = req.body || {};
  if (!gmailDraftId || typeof gmailDraftId !== 'string') {
    return res.status(400).json({ error: 'gmailDraftId string is required.' });
  }
  const db = getDatabase();
  const result = db
    .prepare('UPDATE analysis_runs SET gmail_draft_id = ? WHERE id = ?')
    .run(gmailDraftId.trim(), runId);
  if (result.changes === 0) {
    return res.status(404).json({ error: 'Analysis run not found.' });
  }
  return res.json({ updated: true, runId, gmailDraftId: gmailDraftId.trim() });
});

// GET /api/apps/:id/weekly-comparison — Chronological weekly trend history for an app
router.get('/apps/:id/weekly-comparison', (req, res) => {
  const appId = Number.parseInt(req.params.id, 10);
  if (Number.isNaN(appId)) {
    return res.status(400).json({ error: 'Invalid app id.' });
  }
  const db = getDatabase();
  const app = db.prepare('SELECT id, name, workspace_id FROM apps WHERE id = ?').get(appId);
  if (!assertAppAccess(app, req)) {
    return res.status(404).json({ error: 'App not found.' });
  }
  const history = getWeeklyHistoryForApp(app.id);
  const enriched = history.map((h, idx) => {
    const prev = idx > 0 ? history[idx - 1] : null;
    return {
      ...h,
      rating_delta: prev ? Number((h.avg_rating - prev.avg_rating).toFixed(2)) : null,
      positive_delta: prev ? Number((h.positive_pct - prev.positive_pct).toFixed(1)) : null,
      negative_delta: prev ? Number((h.negative_pct - prev.negative_pct).toFixed(1)) : null,
    };
  });
  return res.json({ app, count: enriched.length, history: enriched });
});

module.exports = router;
