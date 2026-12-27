const os = require('os');
const path = require('path');

const IS_VERCEL = Boolean(process.env.VERCEL);
if (!IS_VERCEL) {
  require('dotenv').config();
}

const ROOT_DIR = path.resolve(__dirname, '..');

function resolvePath(relOrAbsPath, fallbackRel) {
  const target = relOrAbsPath || fallbackRel;
  return path.isAbsolute(target) ? target : path.resolve(ROOT_DIR, target);
}

const weeksRaw = Number.parseInt(process.env.DEFAULT_WEEKS_LOOKBACK || '10', 10);
const clampedWeeks = Number.isNaN(weeksRaw) ? 10 : Math.min(12, Math.max(8, weeksRaw));

// On Vercel, project files are read-only at runtime — always store SQLite & temp reports in os.tmpdir() (/tmp)
const dbPath = IS_VERCEL
  ? path.join(os.tmpdir(), 'reviews_analyser.db')
  : resolvePath(process.env.DB_PATH, './data/reviews_analyser.db');
const reportsDir = IS_VERCEL
  ? path.join(os.tmpdir(), 'reports')
  : resolvePath(process.env.REPORTS_DIR, './reports');

// Ignore localhost n8n URLs when deployed on Vercel cloud
const rawWebhook = (process.env.N8N_WEBHOOK_URL || '').trim();
const isLocalWebhook = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(rawWebhook);
const effectiveWebhookUrl = IS_VERCEL && isLocalWebhook ? '' : rawWebhook;

module.exports = {
  rootDir: ROOT_DIR,
  isVercel: IS_VERCEL,
  port: Number.parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  dbPath,
  reportsDir,
  defaultWeeksLookback: clampedWeeks,
  maxReviewsPerStore: Number.parseInt(
    process.env.MAX_REVIEWS_PER_STORE || (IS_VERCEL ? '120' : '300'),
    10
  ),
  requestDelayMs: Number.parseInt(
    process.env.REQUEST_DELAY_MS || (IS_VERCEL ? '300' : '1200'),
    10
  ),
  n8nWebhookUrl: effectiveWebhookUrl,
  reportRecipientEmail: process.env.REPORT_RECIPIENT_EMAIL || '',
};
