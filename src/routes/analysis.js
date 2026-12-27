const express = require('express');
const { getDatabase } = require('../db/database');
const { assertAppAccess } = require('../middleware/workspace');
const {
  getAnalysisPayload,
  saveAnalysisRun,
  listAnalysisRuns,
  getAnalysisRunDetails,
  runFullAnalysis,
} = require('../services/analysisRunService');

const router = express.Router();

function checkAppOwner(appId, req) {
  const app = getDatabase().prepare('SELECT * FROM apps WHERE id = ?').get(appId);
  return assertAppAccess(app, req);
}

// GET /api/apps/:id/analysis-payload — Compact anonymized batch + Gemini request body for n8n
router.get('/apps/:id/analysis-payload', (req, res, next) => {
  try {
    const appId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app id.' });
    }
    if (!checkAppOwner(appId, req)) {
      return res.status(404).json({ error: 'App not found.' });
    }
    const payload = getAnalysisPayload(appId, {
      weeksLookback: req.query.weeksLookback,
      limit: req.query.limit,
    });
    return res.json(payload);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    return next(err);
  }
});

// POST /api/apps/:id/analysis-runs — Validate AI JSON, enforce guardrails, and persist run (called by n8n)
router.post('/apps/:id/analysis-runs', (req, res, next) => {
  try {
    const appId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app id.' });
    }
    if (!checkAppOwner(appId, req)) {
      return res.status(404).json({ error: 'App not found.' });
    }
    const { aiOutput, newReviewsAdded, weeksLookback, runLabel } = req.body || {};
    if (!aiOutput || typeof aiOutput !== 'object') {
      return res.status(400).json({ error: 'aiOutput JSON object is required.' });
    }
    const saved = saveAnalysisRun(appId, {
      aiOutput,
      newReviewsAdded,
      weeksLookback,
      runLabel,
    });
    return res.status(201).json(saved);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    return next(err);
  }
});

// POST /api/apps/:id/analyze — Direct end-to-end Ingest + Gemini + Save run
router.post('/apps/:id/analyze', async (req, res, next) => {
  try {
    const appId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app id.' });
    }
    if (!checkAppOwner(appId, req)) {
      return res.status(404).json({ error: 'App not found.' });
    }
    const { weeksLookback, maxReviewsPerStore, skipIngest, runLabel } = req.body || {};
    const result = await runFullAnalysis(appId, {
      weeksLookback,
      maxReviewsPerStore,
      skipIngest: Boolean(skipIngest),
      runLabel,
    });
    return res.status(201).json(result);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    return next(err);
  }
});

// GET /api/apps/:id/analysis-runs — List all preserved historical runs for an app
router.get('/apps/:id/analysis-runs', (req, res, next) => {
  try {
    const appId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app id.' });
    }
    if (!checkAppOwner(appId, req)) {
      return res.status(404).json({ error: 'App not found.' });
    }
    const result = listAnalysisRuns(appId);
    return res.json(result);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    return next(err);
  }
});

// GET /api/analysis-runs/:runId — Full detail of a single historical analysis run
router.get('/analysis-runs/:runId', (req, res, next) => {
  try {
    const runId = Number.parseInt(req.params.runId, 10);
    if (Number.isNaN(runId)) {
      return res.status(400).json({ error: 'Invalid runId.' });
    }
    const details = getAnalysisRunDetails(runId);
    if (!assertAppAccess(details.app, req)) {
      return res.status(404).json({ error: 'Analysis run not found.' });
    }
    return res.json(details);
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
    return next(err);
  }
});

module.exports = router;
