const ExcelJS = require('exceljs');

const COLORS = {
  navy: 'FF1B365D',
  slate: 'FF334155',
  accentBlue: 'FF2563EB',
  softBg: 'FFF1F5F9',
  white: 'FFFFFFFF',
  border: 'FFCBD5E1',
  p0Bg: 'FFFEE2E2',
  p0Text: 'FF991B1B',
  p1Bg: 'FFFEF3C7',
  p1Text: 'FF92400E',
  p2Bg: 'FFE0F2FE',
  p2Text: 'FF075985',
  posBg: 'FFDCFCE7',
  posText: 'FF166534',
  neuBg: 'FFFEF9C3',
  neuText: 'FF854D0E',
  negBg: 'FFFEE2E2',
  negText: 'FF991B1B',
};

function styleHeaderRow(row, bgColor = COLORS.navy) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgColor } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: COLORS.border } },
      bottom: { style: 'medium', color: { argb: COLORS.navy } },
      left: { style: 'thin', color: { argb: COLORS.border } },
      right: { style: 'thin', color: { argb: COLORS.border } },
    };
  });
}

function applyBorders(row) {
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.border = {
      top: { style: 'thin', color: { argb: COLORS.border } },
      bottom: { style: 'thin', color: { argb: COLORS.border } },
      left: { style: 'thin', color: { argb: COLORS.border } },
      right: { style: 'thin', color: { argb: COLORS.border } },
    };
    if (!cell.font) {
      cell.font = { name: 'Calibri', size: 10 };
    }
    if (!cell.alignment) {
      cell.alignment = { vertical: 'top', wrapText: true };
    }
  });
}

function badgeStyle(cell, kind) {
  const map = {
    P0: [COLORS.p0Bg, COLORS.p0Text],
    P1: [COLORS.p1Bg, COLORS.p1Text],
    P2: [COLORS.p2Bg, COLORS.p2Text],
    Positive: [COLORS.posBg, COLORS.posText],
    Neutral: [COLORS.neuBg, COLORS.neuText],
    Negative: [COLORS.negBg, COLORS.negText],
  };
  const pair = map[kind];
  if (!pair) return;
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: pair[0] } };
  cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: pair[1] } };
  cell.alignment = { vertical: 'middle', horizontal: 'center' };
}

/**
 * Generates a formatted 5-sheet Excel Dashboard (.xlsx):
 * 1. Executive Dashboard
 * 2. Review Database
 * 3. Priority Tracker
 * 4. Theme Analysis
 * 5. Weekly Comparison
 */
async function generateExcelDashboard({ run, app, themes, issues, classifiedReviews, weeklyHistory, outputPath }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'AI App Review Insights Analyser';
  workbook.created = new Date();

  const p0Count = issues.filter((i) => i.priority === 'P0').length;
  const p1Count = issues.filter((i) => i.priority === 'P1').length;
  const p2Count = issues.filter((i) => i.priority === 'P2').length;

  // =========================================================================
  // SHEET 1: Executive Dashboard
  // =========================================================================
  const execSheet = workbook.addWorksheet('Executive Dashboard', {
    views: [{ showGridLines: true }],
  });
  execSheet.columns = [
    { width: 28 },
    { width: 22 },
    { width: 22 },
    { width: 28 },
    { width: 34 },
  ];

  // Title Banner
  execSheet.mergeCells('A1:E1');
  const banner = execSheet.getCell('A1');
  banner.value = `AI App Review Insights — Executive Dashboard | ${app.name}`;
  banner.font = { name: 'Calibri', size: 16, bold: true, color: { argb: COLORS.white } };
  banner.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.navy } };
  banner.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  execSheet.getRow(1).height = 34;

  // Metadata strip
  const storesLabel = app.app_store_id ? 'Google Play Store + Apple App Store' : 'Google Play Store';
  const metaRows = [
    ['Run Label', run.run_label, 'Stores Covered', storesLabel, `Generated: ${new Date(run.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC`],
    ['Analysis Window', `${String(run.window_start).slice(0, 10)} to ${String(run.window_end).slice(0, 10)}`, 'Privacy Status', '100% Anonymized (Zero PII)', `Play Package: ${app.play_package_name}`],
  ];
  metaRows.forEach((vals) => {
    const r = execSheet.addRow(vals);
    r.height = 20;
    r.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.slate } };
    r.getCell(3).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.slate } };
    r.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.softBg } };
    });
    applyBorders(r);
  });

  execSheet.addRow([]);

  // KPI Section
  const kpiHeader = execSheet.addRow(['Key Performance Metric', 'Current Value', 'Benchmark / Notes', 'Issue Breakdown', 'Count']);
  styleHeaderRow(kpiHeader, COLORS.accentBlue);

  const reviewLastRow = Math.max(2, classifiedReviews.length + 1);
  const kpiData = [
    ['Total Reviews Analyzed', { formula: `COUNTA('Review Database'!A2:A${reviewLastRow})`, result: run.total_reviews_analyzed }, 'Deduplicated public reviews', 'P0 — Critical Issues', p0Count],
    ['New Reviews Added This Run', run.new_reviews_added, 'Incremental since previous run', 'P1 — High Issues', p1Count],
    ['Average Star Rating (1–5)', { formula: `IFERROR(ROUND(AVERAGE('Review Database'!D2:D${reviewLastRow}),2),0)`, result: run.avg_rating }, 'Across analyzed window', 'P2 — Medium / Low Issues', p2Count],
    ['Positive Sentiment (%)', run.positive_pct, '% of analyzed reviews', 'Total Themes Identified', themes.length],
    ['Neutral Sentiment (%)', run.neutral_pct, '% of analyzed reviews', 'Max Allowed Themes', 5],
    ['Negative Sentiment (%)', run.negative_pct, '% of analyzed reviews', 'Pulse Word Count (Max 250)', run.pulse_json?.word_count || 0],
  ];

  kpiData.forEach((rowVals, idx) => {
    const r = execSheet.addRow(rowVals);
    r.height = 21;
    r.getCell(1).font = { name: 'Calibri', size: 10, bold: true };
    r.getCell(2).font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLORS.navy } };
    r.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' };
    applyBorders(r);
    if (idx === 0) badgeStyle(r.getCell(5), 'P0');
    if (idx === 1) badgeStyle(r.getCell(5), 'P1');
    if (idx === 2) badgeStyle(r.getCell(5), 'P2');
  });

  execSheet.addRow([]);

  // Weekly Product Pulse Summary Section
  const pulseHdr = execSheet.addRow(['Weekly Product Pulse (<= 250 Words)', '', '', '', '']);
  execSheet.mergeCells(`A${pulseHdr.number}:E${pulseHdr.number}`);
  styleHeaderRow(pulseHdr, COLORS.navy);

  const pulseBodyRow = execSheet.addRow([run.pulse_text || 'No pulse generated.', '', '', '', '']);
  execSheet.mergeCells(`A${pulseBodyRow.number}:E${pulseBodyRow.number}`);
  pulseBodyRow.getCell(1).alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
  pulseBodyRow.getCell(1).font = { name: 'Calibri', size: 10 };
  pulseBodyRow.height = 115;
  applyBorders(pulseBodyRow);

  execSheet.addRow([]);

  // Top 3 Recommendations Snapshot
  const recHdr = execSheet.addRow(['Priority', 'Top 3 Actionable Product Recommendations', '', 'Top 3 Anonymized User Quotes', 'Theme']);
  execSheet.mergeCells(`B${recHdr.number}:C${recHdr.number}`);
  styleHeaderRow(recHdr, COLORS.slate);

  const recs = run.pulse_json?.recommendations || [];
  const quotes = run.pulse_json?.user_quotes || [];
  const maxRows = Math.max(recs.length, quotes.length, 3);
  for (let i = 0; i < maxRows; i++) {
    const rec = recs[i];
    const q = quotes[i];
    const r = execSheet.addRow([
      rec?.priority || '',
      rec?.action || '',
      '',
      q?.quote ? `"${q.quote}" (${q.rating || '-'}/5)` : '',
      q?.theme_name || '',
    ]);
    execSheet.mergeCells(`B${r.number}:C${r.number}`);
    r.height = 34;
    applyBorders(r);
    if (rec?.priority) badgeStyle(r.getCell(1), rec.priority);
  }

  // =========================================================================
  // SHEET 2: Review Database
  // =========================================================================
  const revSheet = workbook.addWorksheet('Review Database', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  revSheet.columns = [
    { header: 'Review ID', key: 'id', width: 12 },
    { header: 'Store', key: 'store', width: 18 },
    { header: 'Review Date', key: 'date', width: 14 },
    { header: 'Rating (1-5)', key: 'rating', width: 13 },
    { header: 'App Version', key: 'version', width: 14 },
    { header: 'Theme', key: 'theme', width: 26 },
    { header: 'Sentiment', key: 'sentiment', width: 14 },
    { header: 'Title (Clean)', key: 'title', width: 24 },
    { header: 'Review Text (Anonymized — Zero PII)', key: 'body', width: 62 },
  ];
  styleHeaderRow(revSheet.getRow(1));

  for (const rev of classifiedReviews) {
    const r = revSheet.addRow({
      id: rev.id,
      store: rev.store === 'apple_app_store' ? 'Apple App Store' : 'Google Play',
      date: String(rev.review_date || '').slice(0, 10),
      rating: rev.rating,
      version: rev.app_version || '-',
      theme: rev.theme_name,
      sentiment: rev.sentiment,
      title: rev.title_clean || '-',
      body: rev.body_clean,
    });
    r.getCell(4).alignment = { horizontal: 'center', vertical: 'top' };
    applyBorders(r);
    badgeStyle(r.getCell(7), rev.sentiment);
  }
  revSheet.autoFilter = 'A1:I1';

  // =========================================================================
  // SHEET 3: Priority Tracker
  // =========================================================================
  const prioSheet = workbook.addWorksheet('Priority Tracker', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  prioSheet.columns = [
    { header: 'Priority', key: 'priority', width: 11 },
    { header: 'Issue Title', key: 'title', width: 28 },
    { header: 'Theme', key: 'theme', width: 24 },
    { header: 'Summary', key: 'summary', width: 38 },
    { header: 'Severity (1-5)', key: 'severity', width: 14 },
    { header: 'Frequency', key: 'frequency', width: 12 },
    { header: 'User Impact (1-5)', key: 'userImpact', width: 17 },
    { header: 'Business Impact (1-5)', key: 'bizImpact', width: 20 },
    { header: 'Composite Score', key: 'composite', width: 16 },
    { header: 'Anonymized Sample Quote', key: 'quote', width: 38 },
    { header: 'Recommended Action', key: 'action', width: 38 },
  ];
  styleHeaderRow(prioSheet.getRow(1));

  for (const iss of issues) {
    const r = prioSheet.addRow({
      priority: iss.priority,
      title: iss.issue_title,
      theme: iss.theme_name,
      summary: iss.summary,
      severity: iss.severity_score,
      frequency: iss.frequency_count,
      userImpact: iss.user_impact_score,
      bizImpact: iss.business_impact_score,
      composite: iss.composite_score,
      quote: iss.sample_quote_clean ? `"${iss.sample_quote_clean}"` : '-',
      action: iss.recommended_action || '-',
    });
    for (const colIdx of [5, 6, 7, 8, 9]) {
      r.getCell(colIdx).alignment = { horizontal: 'center', vertical: 'top' };
    }
    applyBorders(r);
    badgeStyle(r.getCell(1), iss.priority);
  }
  prioSheet.autoFilter = 'A1:K1';

  // =========================================================================
  // SHEET 4: Theme Analysis
  // =========================================================================
  const themeSheet = workbook.addWorksheet('Theme Analysis', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  themeSheet.columns = [
    { header: 'Theme (Max 5)', key: 'name', width: 28 },
    { header: 'Description', key: 'desc', width: 42 },
    { header: 'Review Count', key: 'count', width: 15 },
    { header: 'Share (%)', key: 'share', width: 13 },
    { header: 'Avg Rating', key: 'avgRating', width: 13 },
    { header: 'Positive', key: 'pos', width: 12 },
    { header: 'Neutral', key: 'neu', width: 12 },
    { header: 'Negative', key: 'neg', width: 12 },
    { header: 'Negative Rate (%)', key: 'negRate', width: 18 },
  ];
  styleHeaderRow(themeSheet.getRow(1));

  themes.forEach((t) => {
    const rowIdx = themeSheet.rowCount + 1;
    const negRateVal = t.review_count > 0 ? Number(((t.negative_count / t.review_count) * 100).toFixed(1)) : 0;
    const r = themeSheet.addRow({
      name: t.theme_name,
      desc: t.description || '',
      count: t.review_count,
      share: t.share_pct,
      avgRating: t.avg_rating,
      pos: t.positive_count,
      neu: t.neutral_count,
      neg: t.negative_count,
      negRate: { formula: `IF(C${rowIdx}>0,ROUND((H${rowIdx}/C${rowIdx})*100,1),0)`, result: negRateVal },
    });
    for (const colIdx of [3, 4, 5, 6, 7, 8, 9]) {
      r.getCell(colIdx).alignment = { horizontal: 'center', vertical: 'top' };
    }
    applyBorders(r);
  });

  if (themes.length > 0) {
    const lastThemeRow = themeSheet.rowCount;
    const totalRow = themeSheet.addRow({
      name: 'TOTAL',
      desc: `${themes.length} active theme(s)`,
      count: { formula: `SUM(C2:C${lastThemeRow})`, result: run.total_reviews_analyzed },
      share: 100,
      avgRating: run.avg_rating,
      pos: { formula: `SUM(F2:F${lastThemeRow})`, result: themes.reduce((a, b) => a + b.positive_count, 0) },
      neu: { formula: `SUM(G2:G${lastThemeRow})`, result: themes.reduce((a, b) => a + b.neutral_count, 0) },
      neg: { formula: `SUM(H2:H${lastThemeRow})`, result: themes.reduce((a, b) => a + b.negative_count, 0) },
      negRate: run.negative_pct,
    });
    totalRow.eachCell((c) => {
      c.font = { name: 'Calibri', size: 10, bold: true };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.softBg } };
    });
    applyBorders(totalRow);
  }
  themeSheet.autoFilter = 'A1:I1';

  // =========================================================================
  // SHEET 5: Weekly Comparison
  // =========================================================================
  const weekSheet = workbook.addWorksheet('Weekly Comparison', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  weekSheet.columns = [
    { header: 'Run ID', key: 'runId', width: 10 },
    { header: 'Week / Run Label', key: 'label', width: 18 },
    { header: 'Run Date (UTC)', key: 'date', width: 16 },
    { header: 'Total Analyzed', key: 'total', width: 15 },
    { header: 'New Reviews', key: 'newRev', width: 14 },
    { header: 'Avg Rating', key: 'rating', width: 13 },
    { header: 'Rating WoW Δ', key: 'ratingDelta', width: 15 },
    { header: 'Positive (%)', key: 'posPct', width: 13 },
    { header: 'Positive WoW Δ', key: 'posDelta', width: 16 },
    { header: 'Negative (%)', key: 'negPct', width: 13 },
    { header: 'Negative WoW Δ', key: 'negDelta', width: 16 },
    { header: 'P0 Issues', key: 'p0', width: 12 },
    { header: 'Top Theme', key: 'topTheme', width: 26 },
  ];
  styleHeaderRow(weekSheet.getRow(1));

  const history = Array.isArray(weeklyHistory) ? weeklyHistory : [];
  history.forEach((h, idx) => {
    const prev = idx > 0 ? history[idx - 1] : null;
    const rowIdx = weekSheet.rowCount + 1;

    const ratingDeltaVal = prev ? Number((h.avg_rating - prev.avg_rating).toFixed(2)) : null;
    const posDeltaVal = prev ? Number((h.positive_pct - prev.positive_pct).toFixed(1)) : null;
    const negDeltaVal = prev ? Number((h.negative_pct - prev.negative_pct).toFixed(1)) : null;

    const r = weekSheet.addRow({
      runId: h.id,
      label: h.run_label,
      date: String(h.created_at || '').slice(0, 10),
      total: h.total_reviews_analyzed,
      newRev: h.new_reviews_added,
      rating: h.avg_rating,
      ratingDelta: prev ? { formula: `ROUND(F${rowIdx}-F${rowIdx - 1},2)`, result: ratingDeltaVal } : 'Baseline',
      posPct: h.positive_pct,
      posDelta: prev ? { formula: `ROUND(H${rowIdx}-H${rowIdx - 1},1)`, result: posDeltaVal } : 'Baseline',
      negPct: h.negative_pct,
      negDelta: prev ? { formula: `ROUND(J${rowIdx}-J${rowIdx - 1},1)`, result: negDeltaVal } : 'Baseline',
      p0: h.p0_count ?? 0,
      topTheme: h.top_theme || '-',
    });

    for (const colIdx of [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      r.getCell(colIdx).alignment = { horizontal: 'center', vertical: 'top' };
    }
    applyBorders(r);

    // Highlight current run row
    if (h.id === run.id) {
      r.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLORS.accentBlue } };
    }
  });
  weekSheet.autoFilter = 'A1:M1';

  await workbook.xlsx.writeFile(outputPath);
  return {
    outputPath,
    sheetNames: workbook.worksheets.map((ws) => ws.name),
  };
}

module.exports = {
  generateExcelDashboard,
};
