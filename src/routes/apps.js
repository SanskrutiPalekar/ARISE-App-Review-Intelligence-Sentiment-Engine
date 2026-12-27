const express = require('express');
const { getDatabase } = require('../db/database');
const config = require('../config');
const { assertAppAccess } = require('../middleware/workspace');
const {
  parseGooglePlayUrl,
  parseAppleAppStoreUrl,
  deriveAppName,
} = require('../utils/urlParser');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseWeeksLookback(value) {
  if (value === undefined || value === null || value === '') {
    return { valid: true, value: config.defaultWeeksLookback };
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < 8 || num > 12) {
    return { valid: false, error: 'weeksLookback must be an integer between 8 and 12.' };
  }
  return { valid: true, value: num };
}

// POST /api/apps/validate-urls — dry-run URL parser without saving
router.post('/validate-urls', (req, res) => {
  const { playStoreUrl, appStoreUrl } = req.body || {};
  const playInfo = parseGooglePlayUrl(playStoreUrl);
  const appleInfo = parseAppleAppStoreUrl(appStoreUrl);

  const valid = playInfo.valid && appleInfo.valid;
  return res.status(valid ? 200 : 400).json({
    valid,
    googlePlay: playInfo,
    appleAppStore: appleInfo,
  });
});

// GET /api/apps — list only apps belonging to the caller's private workspace
router.get('/', (req, res) => {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT
      a.*,
      (SELECT COUNT(*) FROM reviews r WHERE r.app_id = a.id) AS total_reviews,
      (SELECT COUNT(*) FROM analysis_runs ar WHERE ar.app_id = a.id) AS total_runs
    FROM apps a
    WHERE a.workspace_id = ?
    ORDER BY a.created_at DESC
  `).all(req.workspaceId);

  res.json({ count: rows.length, workspaceId: req.workspaceId, apps: rows });
});

// GET /api/apps/:id — get one saved app (scoped to workspace)
router.get('/:id', (req, res) => {
  const db = getDatabase();
  const id = Number.parseInt(req.params.id, 10);
  if (Number.isNaN(id)) {
    return res.status(400).json({ error: 'Invalid app id.' });
  }

  const app = db.prepare(`
    SELECT
      a.*,
      (SELECT COUNT(*) FROM reviews r WHERE r.app_id = a.id) AS total_reviews,
      (SELECT COUNT(*) FROM analysis_runs ar WHERE ar.app_id = a.id) AS total_runs
    FROM apps a
    WHERE a.id = ?
  `).get(id);

  if (!assertAppAccess(app, req)) {
    return res.status(404).json({ error: 'App not found.' });
  }

  return res.json({ app });
});

// POST /api/apps — register a new app using user-provided URLs
router.post('/', (req, res) => {
  const { name, playStoreUrl, appStoreUrl, recipientEmail, weeksLookback } = req.body || {};

  const playInfo = parseGooglePlayUrl(playStoreUrl);
  if (!playInfo.valid) {
    return res.status(400).json({ error: playInfo.error });
  }

  const appleInfo = parseAppleAppStoreUrl(appStoreUrl);
  if (!appleInfo.valid) {
    return res.status(400).json({ error: appleInfo.error });
  }

  const weeksCheck = parseWeeksLookback(weeksLookback);
  if (!weeksCheck.valid) {
    return res.status(400).json({ error: weeksCheck.error });
  }

  const cleanEmail = recipientEmail ? String(recipientEmail).trim() : null;
  if (cleanEmail && !EMAIL_REGEX.test(cleanEmail)) {
    return res.status(400).json({ error: 'recipientEmail is not a valid email address.' });
  }

  const resolvedName = deriveAppName(name, playInfo, appleInfo);
  const db = getDatabase();

  const existing = db
    .prepare('SELECT * FROM apps WHERE workspace_id = ? AND play_store_url = ?')
    .get(req.workspaceId, playInfo.canonicalUrl);
  if (existing) {
    return res.status(409).json({
      error: 'An app with this Google Play Store URL is already saved in your workspace.',
      app: existing,
    });
  }

  const result = db.prepare(`
    INSERT INTO apps (
      workspace_id,
      name,
      play_store_url,
      play_package_name,
      play_lang,
      play_country,
      app_store_url,
      app_store_id,
      app_store_country,
      recipient_email,
      weeks_lookback
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    req.workspaceId,
    resolvedName,
    playInfo.canonicalUrl,
    playInfo.packageName,
    playInfo.lang,
    playInfo.country,
    appleInfo.canonicalUrl,
    appleInfo.appId,
    appleInfo.country,
    cleanEmail,
    weeksCheck.value
  );

  const created = db
    .prepare('SELECT * FROM apps WHERE id = ?')
    .get(result.lastInsertRowid);

  return res.status(201).json({ app: created });
});

// PATCH /api/apps/:id — update app name, optional Apple URL, email, or lookback window
router.patch('/:id', (req, res) => {
  const db = getDatabase();
  const id = Number.parseInt(req.params.id, 10);
  if (Number.isNaN(id)) {
    return res.status(400).json({ error: 'Invalid app id.' });
  }

  const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
  if (!assertAppAccess(existing, req)) {
    return res.status(404).json({ error: 'App not found.' });
  }

  const { name, appStoreUrl, recipientEmail, weeksLookback } = req.body || {};

  let nextAppStoreUrl = existing.app_store_url;
  let nextAppStoreId = existing.app_store_id;
  let nextAppStoreCountry = existing.app_store_country;

  if (appStoreUrl !== undefined) {
    const appleInfo = parseAppleAppStoreUrl(appStoreUrl);
    if (!appleInfo.valid) {
      return res.status(400).json({ error: appleInfo.error });
    }
    nextAppStoreUrl = appleInfo.canonicalUrl;
    nextAppStoreId = appleInfo.appId;
    nextAppStoreCountry = appleInfo.country;
  }

  let nextWeeks = existing.weeks_lookback;
  if (weeksLookback !== undefined) {
    const weeksCheck = parseWeeksLookback(weeksLookback);
    if (!weeksCheck.valid) {
      return res.status(400).json({ error: weeksCheck.error });
    }
    nextWeeks = weeksCheck.value;
  }

  let nextEmail = existing.recipient_email;
  if (recipientEmail !== undefined) {
    const cleanEmail = recipientEmail ? String(recipientEmail).trim() : null;
    if (cleanEmail && !EMAIL_REGEX.test(cleanEmail)) {
      return res.status(400).json({ error: 'recipientEmail is not a valid email address.' });
    }
    nextEmail = cleanEmail;
  }

  const nextName =
    name !== undefined && String(name).trim().length > 0
      ? String(name).trim()
      : existing.name;

  db.prepare(`
    UPDATE apps
    SET name = ?,
        app_store_url = ?,
        app_store_id = ?,
        app_store_country = ?,
        recipient_email = ?,
        weeks_lookback = ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(
    nextName,
    nextAppStoreUrl,
    nextAppStoreId,
    nextAppStoreCountry,
    nextEmail,
    nextWeeks,
    id
  );

  const updated = db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
  return res.json({ app: updated });
});

// DELETE /api/apps/:id — delete a saved app and its associated data
router.delete('/:id', (req, res) => {
  const db = getDatabase();
  const id = Number.parseInt(req.params.id, 10);
  if (Number.isNaN(id)) {
    return res.status(400).json({ error: 'Invalid app id.' });
  }

  const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
  if (!assertAppAccess(existing, req)) {
    return res.status(404).json({ error: 'App not found.' });
  }
  const result = db.prepare('DELETE FROM apps WHERE id = ?').run(id);
  if (result.changes === 0) {
    return res.status(404).json({ error: 'App not found.' });
  }

  return res.json({ deleted: true, id });
});

module.exports = router;
