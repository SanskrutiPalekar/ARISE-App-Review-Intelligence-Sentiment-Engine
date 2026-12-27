const express = require('express');
const { getDatabase } = require('../db/database');
const { assertAppAccess } = require('../middleware/workspace');
const { ingestAppReviews, listAppReviews } = require('../services/reviewIngestionService');

const router = express.Router();

// POST /api/apps/:id/ingest — Fetch, scrub PII, and store deduplicated reviews (8-12 weeks)
router.post('/:id/ingest', async (req, res, next) => {
  try {
    const appId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app id.' });
    }
    const appRow = getDatabase().prepare('SELECT * FROM apps WHERE id = ?').get(appId);
    if (!assertAppAccess(appRow, req)) {
      return res.status(404).json({ error: 'App not found.' });
    }

    const { weeksLookback, maxReviewsPerStore } = req.body || {};
    if (weeksLookback !== undefined) {
      const w = Number(weeksLookback);
      if (!Number.isInteger(w) || w < 8 || w > 12) {
        return res.status(400).json({ error: 'weeksLookback must be an integer between 8 and 12.' });
      }
    }

    const summary = await ingestAppReviews(appId, {
      weeksLookback,
      maxReviewsPerStore,
    });

    return res.json(summary);
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

// GET /api/apps/:id/reviews — Retrieve stored anonymized reviews for an app (8-12 weeks)
router.get('/:id/reviews', (req, res, next) => {
  try {
    const appId = Number.parseInt(req.params.id, 10);
    if (Number.isNaN(appId)) {
      return res.status(400).json({ error: 'Invalid app id.' });
    }
    const appRow = getDatabase().prepare('SELECT * FROM apps WHERE id = ?').get(appId);
    if (!assertAppAccess(appRow, req)) {
      return res.status(404).json({ error: 'App not found.' });
    }

    const { weeksLookback, store, limit, offset } = req.query;
    const data = listAppReviews(appId, {
      weeksLookback,
      store,
      limit,
      offset,
    });

    return res.json(data);
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

module.exports = router;
