/**
 * Dynamic URL parser and validator for Google Play Store (required)
 * and Apple App Store (optional). Supports any user-provided app URL
 * without hardcoding any single app.
 */

const PACKAGE_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const COUNTRY_CODE_REGEX = /^[a-zA-Z]{2}$/;
const LANG_CODE_REGEX = /^[a-zA-Z]{2}([_-][a-zA-Z]{2})?$/;

function parseGooglePlayUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, error: 'Google Play Store URL is required.' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, error: 'Google Play Store URL is not a valid URL.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'play.google.com') {
    return {
      valid: false,
      error: 'Google Play URL must use the play.google.com domain.',
    };
  }

  if (!parsed.pathname.startsWith('/store/apps/details')) {
    return {
      valid: false,
      error: 'Google Play URL must point to /store/apps/details?id=<package_name>.',
    };
  }

  const packageName = (parsed.searchParams.get('id') || '').trim();
  if (!PACKAGE_NAME_REGEX.test(packageName)) {
    return {
      valid: false,
      error: 'Missing or invalid Android package name in Play Store URL (?id=com.example.app).',
    };
  }

  const rawLang = (parsed.searchParams.get('hl') || 'en').trim();
  const rawCountry = (parsed.searchParams.get('gl') || 'us').trim();

  const lang = LANG_CODE_REGEX.test(rawLang) ? rawLang.toLowerCase().slice(0, 2) : 'en';
  const country = COUNTRY_CODE_REGEX.test(rawCountry) ? rawCountry.toLowerCase() : 'us';

  const canonicalUrl = `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageName)}`;

  return {
    valid: true,
    packageName,
    lang,
    country,
    canonicalUrl,
  };
}

function parseAppleAppStoreUrl(rawUrl) {
  if (!rawUrl || (typeof rawUrl === 'string' && rawUrl.trim() === '')) {
    return { valid: true, provided: false, appId: null, country: 'us', canonicalUrl: null };
  }

  if (typeof rawUrl !== 'string') {
    return { valid: false, error: 'Apple App Store URL must be a string.' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, error: 'Apple App Store URL is not a valid URL.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'apps.apple.com' && host !== 'itunes.apple.com') {
    return {
      valid: false,
      error: 'Apple App Store URL must use apps.apple.com or itunes.apple.com.',
    };
  }

  const idMatch = parsed.pathname.match(/\/id(\d+)/i);
  if (!idMatch) {
    return {
      valid: false,
      error: 'Could not find numeric App Store ID (e.g. /id123456789) in Apple URL.',
    };
  }

  const appId = idMatch[1];
  const segments = parsed.pathname.split('/').filter(Boolean);
  const country = segments[0] && COUNTRY_CODE_REGEX.test(segments[0])
    ? segments[0].toLowerCase()
    : 'us';

  const slugIndex = segments.indexOf('app');
  let slugName = null;
  if (slugIndex !== -1 && segments[slugIndex + 1] && !/^id\d+$/i.test(segments[slugIndex + 1])) {
    slugName = segments[slugIndex + 1]
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  const canonicalUrl = `https://apps.apple.com/${country}/app/id${appId}`;

  return {
    valid: true,
    provided: true,
    appId,
    country,
    slugName,
    canonicalUrl,
  };
}

function deriveAppName(explicitName, playInfo, appleInfo) {
  if (explicitName && typeof explicitName === 'string' && explicitName.trim().length > 0) {
    return explicitName.trim();
  }
  if (appleInfo && appleInfo.slugName) {
    return appleInfo.slugName;
  }
  const lastSegment = playInfo.packageName.split('.').pop() || playInfo.packageName;
  return lastSegment
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

module.exports = {
  parseGooglePlayUrl,
  parseAppleAppStoreUrl,
  deriveAppName,
};
