const fs = require('fs');
const path = require('path');
const config = require('../config');
const { getDatabase } = require('../db/database');
const { getAnalysisRunDetails } = require('./analysisRunService');
const { generateExcelDashboard } = require('./excelReportService');
const { generateWeeklyPulsePdf } = require('./pdfReportService');

function sanitizeSlug(text) {
  return String(text || 'app')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'app';
}

function getWeeklyHistoryForApp(appId) {
  const db = getDatabase();
  return db
    .prepare(`
      SELECT
        ar.id,
        ar.run_label,
        ar.created_at,
        ar.total_reviews_analyzed,
        ar.new_reviews_added,
        ar.avg_rating,
        ar.positive_pct,
        ar.neutral_pct,
        ar.negative_pct,
        (SELECT COUNT(*) FROM issues i WHERE i.run_id = ar.id AND i.priority = 'P0') AS p0_count,
        (SELECT t.theme_name FROM themes t WHERE t.run_id = ar.id ORDER BY t.review_count DESC LIMIT 1) AS top_theme
      FROM analysis_runs ar
      WHERE ar.app_id = ?
      ORDER BY ar.created_at ASC, ar.id ASC
    `)
    .all(appId);
}

/**
 * Generates BOTH the 5-sheet Excel dashboard (.xlsx) and 1-page Weekly Product Pulse PDF (.pdf)
 * for a saved analysis run, and persists their file paths in SQLite.
 */
async function generateReportsForRun(runId, customReportsDir) {
  const details = getAnalysisRunDetails(runId);
  const { run, app, themes, issues, classifiedReviews } = details;

  const outDir = customReportsDir || config.reportsDir;
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const slug = sanitizeSlug(app.name);
  const labelSlug = sanitizeSlug(run.run_label);
  const baseName = `${slug}-run${run.id}-${labelSlug}`;

  const excelPath = path.join(outDir, `${baseName}-dashboard.xlsx`);
  const pdfPath = path.join(outDir, `${baseName}-weekly-pulse.pdf`);

  const weeklyHistory = getWeeklyHistoryForApp(app.id);

  const excelResult = await generateExcelDashboard({
    run,
    app,
    themes,
    issues,
    classifiedReviews,
    weeklyHistory,
    outputPath: excelPath,
  });

  const pdfResult = await generateWeeklyPulsePdf({
    run,
    app,
    themes,
    issues,
    outputPath: pdfPath,
  });

  const db = getDatabase();
  db.prepare('UPDATE analysis_runs SET excel_path = ?, pdf_path = ? WHERE id = ?').run(
    excelPath,
    pdfPath,
    run.id
  );

  return {
    runId: run.id,
    appId: app.id,
    appName: app.name,
    runLabel: run.run_label,
    excel: {
      fileName: path.basename(excelPath),
      filePath: excelPath,
      sheets: excelResult.sheetNames,
      downloadUrl: `/api/analysis-runs/${run.id}/download/excel`,
    },
    pdf: {
      fileName: path.basename(pdfPath),
      filePath: pdfPath,
      pageCount: pdfResult.pageCount,
      downloadUrl: `/api/analysis-runs/${run.id}/download/pdf`,
    },
  };
}

module.exports = {
  generateReportsForRun,
  getWeeklyHistoryForApp,
};
