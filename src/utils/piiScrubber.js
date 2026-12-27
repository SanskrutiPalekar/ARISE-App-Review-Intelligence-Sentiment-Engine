/**
 * Deterministic PII anonymizer for public app reviews.
 * Runs BEFORE reviews are persisted to SQLite or sent to any AI model.
 * Never accepts or stores reviewer names, usernames, or profile URLs.
 */

const PII_PATTERNS = [
  {
    name: 'email',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    name: 'url',
    regex: /\b(?:https?:\/\/|www\.)[^\s<>()]+/gi,
    replacement: '[REDACTED_URL]',
  },
  {
    name: 'ip',
    regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    replacement: '[REDACTED_IP]',
  },
  {
    name: 'handle',
    regex: /(^|[\s(])@[A-Za-z0-9_.-]{2,30}\b/g,
    replacement: '$1[REDACTED_HANDLE]',
  },
  {
    name: 'order_or_account_id',
    regex: /\b(?:order|ticket|case|ref|reference|account|acct|invoice|txn|transaction|user|customer|member)(?:\s+id)?[\s#:=-]+(?=[A-Z0-9-]*\d)[A-Z0-9-]{4,}\b/gi,
    replacement: '[REDACTED_ID]',
  },
  {
    name: 'phone',
    // Matches international & local phone formats while avoiding short version numbers like 2.14.3
    regex: /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{3,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}(?!\w)|\b\+?\d{10,15}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
  {
    name: 'self_intro_name',
    regex: /\b([Mm]y name is|[Ii] am|[Ii]'m|[Cc]all me|[Rr]egards,?|[Ss]incerely,?|[Tt]hanks,?)\s+([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)\b/g,
    replacement: '$1 [REDACTED_NAME]',
  },
];

function scrubPii(rawText) {
  if (rawText === null || rawText === undefined) {
    return '';
  }

  let text = String(rawText)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\r\n?/g, '\n');

  for (const rule of PII_PATTERNS) {
    text = text.replace(rule.regex, rule.replacement);
  }

  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function containsPotentialPii(text) {
  if (!text) return false;
  const checkStr = String(text);
  // Check high-confidence PII patterns (emails, phones, URLs, handles, IPs)
  const strictChecks = [
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
    /\b(?:https?:\/\/|www\.)[^\s<>()]+/i,
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
    /(^|[\s(])@[A-Za-z0-9_.-]{2,30}\b/,
    /\b\+?\d{10,15}\b/,
  ];
  return strictChecks.some((rx) => rx.test(checkStr));
}

module.exports = {
  scrubPii,
  containsPotentialPii,
};
