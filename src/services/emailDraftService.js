const config = require('../config');
const { getAnalysisRunDetails } = require('./analysisRunService');
const { scrubPii } = require('../utils/piiScrubber');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Builds a clean, executive, zero-PII Gmail draft payload (HTML + plain text)
 * for any saved analysis run, ready for n8n's Gmail Create Draft node.
 */
function buildEmailDraftPayload(runId, { recipientEmailOverride } = {}) {
  const details = getAnalysisRunDetails(runId);
  const { run, app, themes, issues } = details;

  const p0Count = issues.filter((i) => i.priority === 'P0').length;
  const p1Count = issues.filter((i) => i.priority === 'P1').length;
  const p2Count = issues.filter((i) => i.priority === 'P2').length;

  const to =
    (recipientEmailOverride && String(recipientEmailOverride).trim()) ||
    app.recipient_email ||
    config.reportRecipientEmail ||
    '';

  const subject = `[Weekly Product Pulse] ${app.name} — ${run.run_label} (${run.avg_rating}★ | ${p0Count} P0)`;

  const pulse = run.pulse_json || {};
  const topThemes = (pulse.top_themes && pulse.top_themes.length > 0
    ? pulse.top_themes
    : themes.map((t) => ({ theme_name: t.theme_name, insight: t.description }))
  ).slice(0, 3);
  const quotes = (pulse.user_quotes || []).slice(0, 3);
  const recs = (pulse.recommendations || []).slice(0, 3);

  const windowStr = `${String(run.window_start).slice(0, 10)} to ${String(run.window_end).slice(0, 10)}`;
  const storesStr = app.app_store_id ? 'Google Play Store + Apple App Store' : 'Google Play Store';

  const safePulseText = scrubPii(run.pulse_text || '');

  const htmlBody = `
<!DOCTYPE html>
<html>
<body style="font-family: Arial, Helvetica, sans-serif; color: #1e293b; line-height: 1.5; max-width: 680px; margin: 0 auto; padding: 16px;">
  <div style="background: #1b365d; color: #ffffff; padding: 18px 22px; border-radius: 8px 8px 0 0;">
    <h2 style="margin: 0; font-size: 20px;">Weekly Product Pulse — ${escapeHtml(app.name)}</h2>
    <p style="margin: 6px 0 0; font-size: 12px; color: #cbd5e1;">
      Run: ${escapeHtml(run.run_label)} &nbsp;|&nbsp; Window: ${escapeHtml(windowStr)} &nbsp;|&nbsp; Sources: ${escapeHtml(storesStr)}
    </p>
  </div>

  <div style="border: 1px solid #cbd5e1; border-top: none; padding: 18px 22px; border-radius: 0 0 8px 8px;">
    <table width="100%" cellpadding="8" cellspacing="0" style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; margin-bottom: 16px; text-align: center;">
      <tr>
        <td><div style="font-size: 11px; color: #64748b;">REVIEWS</div><strong style="font-size: 16px;">${run.total_reviews_analyzed}</strong> <span style="font-size:11px;color:#16a34a;">(+${run.new_reviews_added} new)</span></td>
        <td><div style="font-size: 11px; color: #64748b;">AVG RATING</div><strong style="font-size: 16px;">${run.avg_rating} / 5</strong></td>
        <td><div style="font-size: 11px; color: #64748b;">SENTIMENT</div><strong style="font-size: 14px;">${run.positive_pct}% Pos / ${run.negative_pct}% Neg</strong></td>
        <td><div style="font-size: 11px; color: #64748b;">ISSUES</div><strong style="font-size: 14px; color: ${p0Count > 0 ? '#b91c1c' : '#1e293b'};">${p0Count} P0 / ${p1Count} P1 / ${p2Count} P2</strong></td>
      </tr>
    </table>

    <h3 style="color: #1b365d; margin: 0 0 8px;">${escapeHtml(pulse.headline || 'Executive Pulse')}</h3>
    <p style="margin: 0 0 16px; white-space: pre-line;">${escapeHtml(safePulseText)}</p>

    <h4 style="color: #1b365d; margin: 14px 0 6px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px;">Top 3 Themes</h4>
    <ol style="margin: 0 0 14px; padding-left: 20px;">
      ${topThemes
        .map(
          (t) =>
            `<li style="margin-bottom: 6px;"><strong>${escapeHtml(t.theme_name)}:</strong> ${escapeHtml(scrubPii(t.insight || ''))}</li>`
        )
        .join('')}
    </ol>

    <h4 style="color: #1b365d; margin: 14px 0 6px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px;">3 Genuine User Voices (Anonymized)</h4>
    ${quotes
      .map(
        (q) =>
          `<blockquote style="margin: 0 0 8px; padding: 8px 12px; background: #f1f5f9; border-left: 3px solid #2563eb; font-style: italic;">"${escapeHtml(scrubPii(q.quote || ''))}" <span style="font-style: normal; font-size: 12px; color: #64748b;">— ${escapeHtml(q.theme_name || 'General')} (${q.rating || '-'}/5, Anonymous)</span></blockquote>`
      )
      .join('')}

    <h4 style="color: #1b365d; margin: 14px 0 6px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px;">3 Actionable Product Recommendations</h4>
    <ul style="margin: 0 0 16px; padding-left: 20px;">
      ${recs
        .map(
          (r) =>
            `<li style="margin-bottom: 6px;"><strong>[${escapeHtml(r.priority || 'P1')}]</strong> ${escapeHtml(scrubPii(r.action || ''))}</li>`
        )
        .join('')}
    </ul>

    <div style="background: #eff6ff; border: 1px solid #bfdbfe; padding: 10px 14px; border-radius: 6px; font-size: 13px;">
      <strong>Attachments included:</strong>
      <ul style="margin: 6px 0 0; padding-left: 18px;">
        <li>5-Sheet Excel Dashboard (<code>.xlsx</code>): Executive Dashboard, Review Database, Priority Tracker, Theme Analysis, Weekly Comparison</li>
        <li>One-Page Weekly Product Pulse (<code>.pdf</code>)</li>
      </ul>
    </div>

    <p style="margin: 14px 0 0; font-size: 11px; color: #64748b;">
      Generated automatically from publicly available app store reviews. 100% anonymized — zero PII included.
    </p>
  </div>
</body>
</html>`.trim();

  const textBody = [
    `Weekly Product Pulse — ${app.name} (${run.run_label})`,
    `Window: ${windowStr} | Sources: ${storesStr}`,
    `Reviews: ${run.total_reviews_analyzed} (+${run.new_reviews_added} new) | Avg Rating: ${run.avg_rating}/5 | Sentiment: ${run.positive_pct}% Pos / ${run.negative_pct}% Neg | Issues: ${p0Count} P0, ${p1Count} P1, ${p2Count} P2`,
    '',
    safePulseText,
    '',
    'Top 3 Themes:',
    ...topThemes.map((t, i) => `${i + 1}. ${t.theme_name}: ${scrubPii(t.insight || '')}`),
    '',
    '3 Anonymized User Quotes:',
    ...quotes.map((q) => `- "${scrubPii(q.quote || '')}" (${q.rating || '-'}/5)`),
    '',
    '3 Actionable Recommendations:',
    ...recs.map((r, i) => `${i + 1}. [${r.priority || 'P1'}] ${scrubPii(r.action || '')}`),
    '',
    'Attachments: 5-Sheet Excel Dashboard (.xlsx) & One-Page Weekly Product Pulse (.pdf).',
    'Public reviews only — zero PII included.',
  ].join('\n');

  return {
    runId: run.id,
    appId: app.id,
    appName: app.name,
    runLabel: run.run_label,
    to,
    subject,
    htmlBody,
    textBody,
    attachments: {
      excelDownloadUrl: `/api/analysis-runs/${run.id}/download/excel`,
      pdfDownloadUrl: `/api/analysis-runs/${run.id}/download/pdf`,
    },
  };
}

module.exports = {
  buildEmailDraftPayload,
};
