const fs = require('fs');

function truncate(text, maxLen) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1).trim()}…`;
}

const PRIORITY_COLORS = {
  P0: { bg: '#FEE2E2', text: '#991B1B' },
  P1: { bg: '#FEF3C7', text: '#92400E' },
  P2: { bg: '#E0F2FE', text: '#075985' },
};

/**
 * Generates a strictly ONE-PAGE Weekly Product Pulse PDF (A4) containing:
 * - Header & KPI summary strip
 * - Top 3 Themes
 * - 3 Genuine Anonymized User Quotes
 * - 3 Actionable Product Recommendations
 * - Executive Pulse Summary (<= 250 words)
 */
function generateWeeklyPulsePdf({ run, app, themes, issues, outputPath }) {
  return new Promise((resolve, reject) => {
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 28, bottom: 14, left: 40, right: 40 },
      autoFirstPage: true,
    });

    let pageCount = 1;
    doc.on('pageAdded', () => {
      pageCount += 1;
    });

    const stream = fs.createWriteStream(outputPath);
    doc.pipe(stream);

    const pageWidth = doc.page.width;
    const contentWidth = pageWidth - 80;
    const leftX = 40;

    // 1. Top Navy Banner
    doc.rect(0, 0, pageWidth, 74).fill('#1B365D');
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(17)
      .text(`Weekly Product Pulse — ${truncate(app.name, 42)}`, leftX, 18, { width: contentWidth });

    const storesText = app.app_store_id ? 'Google Play + Apple App Store' : 'Google Play Store';
    const windowText = `${String(run.window_start).slice(0, 10)} to ${String(run.window_end).slice(0, 10)}`;
    doc
      .fillColor('#CBD5E1')
      .font('Helvetica')
      .fontSize(9.5)
      .text(`Run: ${run.run_label}  |  Window: ${windowText}  |  Sources: ${storesText}`, leftX, 44, {
        width: contentWidth,
      });

    // 2. KPI Strip (4 compact cards)
    const p0Count = issues.filter((i) => i.priority === 'P0').length;
    const kpis = [
      { label: 'REVIEWS ANALYZED', value: `${run.total_reviews_analyzed} (+${run.new_reviews_added} new)` },
      { label: 'AVG RATING', value: `${run.avg_rating} / 5.0` },
      { label: 'SENTIMENT', value: `${run.positive_pct}% Pos | ${run.negative_pct}% Neg` },
      { label: 'CRITICAL (P0)', value: `${p0Count} Issue${p0Count === 1 ? '' : 's'}` },
    ];

    const cardGap = 10;
    const cardWidth = (contentWidth - cardGap * 3) / 4;
    const cardY = 88;

    kpis.forEach((kpi, idx) => {
      const x = leftX + idx * (cardWidth + cardGap);
      doc.roundedRect(x, cardY, cardWidth, 44, 5).fillAndStroke('#F8FAFC', '#CBD5E1');
      doc
        .fillColor('#64748B')
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .text(kpi.label, x + 8, cardY + 8, { width: cardWidth - 16 });
      doc
        .fillColor(idx === 3 && p0Count > 0 ? '#B91C1C' : '#0F172A')
        .font('Helvetica-Bold')
        .fontSize(11)
        .text(kpi.value, x + 8, cardY + 22, { width: cardWidth - 16 });
    });

    let y = 148;

    // 3. Headline & Pulse Overview
    const pulseJson = run.pulse_json || {};
    const headline = truncate(pulseJson.headline || 'Weekly Product Insights Summary', 110);
    doc.fillColor('#1B365D').font('Helvetica-Bold').fontSize(12).text(headline, leftX, y, { width: contentWidth });
    y += 18;

    const overviewText = truncate(run.pulse_text || '', 1100);
    doc.fillColor('#334155').font('Helvetica').fontSize(9.3).text(overviewText, leftX, y, {
      width: contentWidth,
      lineGap: 2,
      height: 112,
      ellipsis: true,
    });
    y += 120;

    // Divider helper
    function drawSectionTitle(title) {
      doc.rect(leftX, y, 4, 14).fill('#2563EB');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(title, leftX + 10, y + 1);
      y += 20;
    }

    // 4. Top 3 Themes
    drawSectionTitle('Top 3 Customer Themes');
    const topThemes = (pulseJson.top_themes && pulseJson.top_themes.length > 0
      ? pulseJson.top_themes
      : themes.map((t) => ({ theme_name: t.theme_name, insight: t.description }))
    ).slice(0, 3);

    topThemes.forEach((t, idx) => {
      const stat = themes.find((st) => st.theme_name.toLowerCase() === String(t.theme_name || '').toLowerCase());
      const badge = stat ? ` (${stat.share_pct}% share, ${stat.avg_rating}★)` : '';
      doc
        .fillColor('#1E293B')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(`${idx + 1}. ${truncate(t.theme_name, 48)}${badge}`, leftX + 6, y, { width: contentWidth - 6 });
      y += 13;
      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(9)
        .text(truncate(t.insight || stat?.description || 'Key recurring customer topic.', 155), leftX + 18, y, {
          width: contentWidth - 18,
          height: 24,
          ellipsis: true,
        });
      y += 26;
    });

    y += 6;

    // 5. Three Genuine Anonymized User Quotes
    drawSectionTitle('3 Genuine User Voices (Anonymized — Zero PII)');
    const quotes = (pulseJson.user_quotes || []).slice(0, 3);
    quotes.forEach((q) => {
      doc.roundedRect(leftX, y, contentWidth, 38, 4).fillAndStroke('#F1F5F9', '#E2E8F0');
      doc
        .fillColor('#1E293B')
        .font('Helvetica-Oblique')
        .fontSize(9)
        .text(`"${truncate(q.quote, 155)}"`, leftX + 10, y + 6, { width: contentWidth - 20, height: 22, ellipsis: true });
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(8)
        .text(`Theme: ${truncate(q.theme_name || 'General', 40)}  •  Rating: ${q.rating || '-'}/5  •  Anonymous User`, leftX + 10, y + 25);
      y += 44;
    });

    y += 6;

    // 6. Three Actionable Product Recommendations
    drawSectionTitle('3 Actionable Product Recommendations');
    const recs = (pulseJson.recommendations || []).slice(0, 3);
    recs.forEach((rec) => {
      const prio = ['P0', 'P1', 'P2'].includes(rec.priority) ? rec.priority : 'P1';
      const pColors = PRIORITY_COLORS[prio];

      doc.roundedRect(leftX, y + 1, 28, 16, 3).fill(pColors.bg);
      doc
        .fillColor(pColors.text)
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(prio, leftX, y + 5, { width: 28, align: 'center' });

      doc
        .fillColor('#0F172A')
        .font('Helvetica')
        .fontSize(9.2)
        .text(truncate(rec.action, 165), leftX + 36, y + 2, {
          width: contentWidth - 36,
          height: 28,
          ellipsis: true,
        });
      y += 30;
    });

    // 7. Fixed Single-Page Footer (stays well above bottom margin so PDF is strictly 1 page)
    const footerY = doc.page.height - 34;
    doc.moveTo(leftX, footerY - 6).lineTo(pageWidth - leftX, footerY - 6).strokeColor('#CBD5E1').lineWidth(0.7).stroke();
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8)
      .text(
        `AI App Review Insights Analyser  •  Public Reviews Only (Zero PII)  •  Pulse Words: ${pulseJson.word_count || 0}/250  •  Page 1 of 1`,
        leftX,
        footerY,
        { width: contentWidth, align: 'center', lineBreak: false }
      );

    doc.end();

    stream.on('finish', () => resolve({ outputPath, pageCount }));
    stream.on('error', reject);
  });
}

module.exports = {
  generateWeeklyPulsePdf,
};
