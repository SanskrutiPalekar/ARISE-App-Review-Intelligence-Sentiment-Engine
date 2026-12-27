const crypto = require('node:crypto');

const COOKIE_NAME = 'review_workspace_id';
const WORKSPACE_ID_REGEX = /^[a-zA-Z0-9_-]{4,80}$/;

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

/**
 * Extracts per-user workspace isolation ID from X-Workspace-Id header or cookie.
 * - Browser clients always send a unique workspace ID so each user only sees their own apps & reports.
 * - Server-to-server calls (like local n8n) that omit the header/cookie have req.hasExplicitWorkspace = false,
 *   while req.workspaceId defaults to 'default' for direct CLI/API scripts.
 */
function workspaceMiddleware(req, res, next) {
  const headerVal = req.headers['x-workspace-id'];
  const cookies = parseCookies(req.headers.cookie);
  const cookieVal = cookies[COOKIE_NAME];

  const candidate =
    (typeof headerVal === 'string' && headerVal.trim()) ||
    (typeof cookieVal === 'string' && cookieVal.trim()) ||
    '';

  if (candidate && WORKSPACE_ID_REGEX.test(candidate)) {
    req.workspaceId = candidate;
    req.hasExplicitWorkspace = true;
  } else {
    req.workspaceId = 'default';
    req.hasExplicitWorkspace = false;
  }

  next();
}

function generateWorkspaceId() {
  return `ws_${crypto.randomUUID().replace(/-/g, '')}`;
}

/**
 * Helper to verify a saved app belongs to the caller's workspace when an explicit
 * browser workspace is active.
 */
function assertAppAccess(app, req) {
  if (!app) return false;
  if (req.hasExplicitWorkspace && app.workspace_id !== req.workspaceId) {
    return false;
  }
  return true;
}

module.exports = {
  COOKIE_NAME,
  workspaceMiddleware,
  generateWorkspaceId,
  assertAppAccess,
};
