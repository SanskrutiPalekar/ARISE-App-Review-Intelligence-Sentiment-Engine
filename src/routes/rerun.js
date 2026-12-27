const express = require('express');
const config = require('../config');
const { getDatabase } = require('../db/database');
const { assertAppAccess } = require('../middleware/workspace');
const { runFullAnalysis } = require('../services/analysisRunService');
const { generateReportsForRun } = require('../services/reportService');

const router = express.Router();

/**
 * POST /api/apps/:id/rerun
 * One-click "Re-run Analysis" endpoint called by the Web UI.
 * Triggers the active local n8n workflow (Ingest -> Gemini -> Excel & PDF -> Gmail Draft)
 * without requiring the user to re-enter any app URL.
 * If local n8n is unreachable, falls back gracefully to the direct backend pipeline
 * so Excel + PDF reports are still generated.
 */
router.post('/apps/:id/rerun', async (req, res, next) => {
  try {
    const appId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app id.' });
    }

    const db = getDatabase();
    const app = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);
    if (!assertAppAccess(app, req)) {
      return res.status(404).json({ error: 'App not found.' });
    }

    const {
      weeksLookback,
      maxReviewsPerStore = 250,
      recipientEmail,
      webhookUrlOverride,
      allowFallback = true,
    } = req.body || {};

    const targetWebhook = webhookUrlOverride || config.n8nWebhookUrl;
    const effectiveRecipient =
      recipientEmail !== undefined ? String(recipientEmail).trim() : app.recipient_email || config.reportRecipientEmail || '';

    // 1. Primary path: trigger local n8n workflow (includes Gmail Draft creation)
    if (targetWebhook) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 180000);

        const n8nRes = await fetch(targetWebhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appId: app.id,
            weeksLookback: weeksLookback || app.weeks_lookback,
            maxReviewsPerStore: Number.parseInt(maxReviewsPerStore, 10) || 250,
            recipientEmail: effectiveRecipient || undefined,
          }),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (n8nRes.ok) {
          const data = await n8nRes.json();
          return res.status(200).json({
            pipeline: 'n8n',
            ...data,
          });
        }

        const errText = await n8nRes.text();
        if (!allowFallback) {
          return res.status(502).json({
            error: `n8n webhook returned HTTP ${n8nRes.status}: ${errText.slice(0, 250)}`,
          });
        }
        console.warn(`[Rerun] n8n returned HTTP ${n8nRes.status}; falling back to direct pipeline.`);
      } catch (n8nErr) {
        if (!allowFallback) {
          return res.status(502).json({ error: `Could not reach n8n webhook: ${n8nErr.message}` });
        }
        console.warn(`[Rerun] n8n unreachable (${n8nErr.message}); falling back to direct pipeline.`);
      }
    }

    // 2. Graceful fallback: direct Node.js Ingest -> Gemini -> Excel & PDF (no Gmail draft)
    const effectiveMaxReviews = config.isVercel
      ? Math.min(120, Number.parseInt(maxReviewsPerStore, 10) || 120)
      : Number.parseInt(maxReviewsPerStore, 10) || 250;

    const analysis = await runFullAnalysis(app.id, {
      weeksLookback: weeksLookback || app.weeks_lookback,
      maxReviewsPerStore: effectiveMaxReviews,
    });
    const reports = await generateReportsForRun(analysis.run.id);

    return res.status(200).json({
      pipeline: config.isVercel && !targetWebhook ? 'cloud_direct' : 'direct_fallback',
      status: 'completed',
      runId: analysis.run.id,
      appName: app.name,
      runLabel: analysis.run.run_label,
      gmailDraftId: null,
      notice: config.isVercel
        ? null
        : 'Analysis, Excel, and PDF succeeded! Start local n8n (start-n8n.cmd) to also auto-create Gmail drafts.',
      excel: reports.excel,
      pdf: reports.pdf,
      pulseText: analysis.run.pulse_text,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

module.exports = router;
