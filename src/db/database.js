const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

let dbInstance = null;

function migrateAppsWorkspaceColumn(db) {
  const cols = db.prepare('PRAGMA table_info(apps)').all().map((c) => c.name);
  if (cols.includes('workspace_id')) {
    return;
  }

  // Safely rebuild apps table with workspace_id + UNIQUE(workspace_id, play_store_url)
  // while preserving all existing apps and foreign-key children.
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN;');
  try {
    db.exec(`
      CREATE TABLE apps_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        play_store_url TEXT NOT NULL,
        play_package_name TEXT NOT NULL,
        play_lang TEXT NOT NULL DEFAULT 'en',
        play_country TEXT NOT NULL DEFAULT 'us',
        app_store_url TEXT,
        app_store_id TEXT,
        app_store_country TEXT DEFAULT 'us',
        recipient_email TEXT,
        weeks_lookback INTEGER NOT NULL DEFAULT 10 CHECK (weeks_lookback BETWEEN 8 AND 12),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_analyzed_at TEXT,
        UNIQUE (workspace_id, play_store_url)
      );

      INSERT INTO apps_new (
        id, workspace_id, name, play_store_url, play_package_name, play_lang, play_country,
        app_store_url, app_store_id, app_store_country, recipient_email, weeks_lookback,
        created_at, updated_at, last_analyzed_at
      )
      SELECT
        id, 'default', name, play_store_url, play_package_name, play_lang, play_country,
        app_store_url, app_store_id, app_store_country, recipient_email, weeks_lookback,
        created_at, updated_at, last_analyzed_at
      FROM apps;

      DROP TABLE apps;
      ALTER TABLE apps_new RENAME TO apps;
    `);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function initDatabase(customDbPath) {
  if (dbInstance && !customDbPath) {
    return dbInstance;
  }

  const dbPath = customDbPath || config.dbPath;
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS apps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id TEXT NOT NULL DEFAULT 'default',
      name TEXT NOT NULL,
      play_store_url TEXT NOT NULL,
      play_package_name TEXT NOT NULL,
      play_lang TEXT NOT NULL DEFAULT 'en',
      play_country TEXT NOT NULL DEFAULT 'us',
      app_store_url TEXT,
      app_store_id TEXT,
      app_store_country TEXT DEFAULT 'us',
      recipient_email TEXT,
      weeks_lookback INTEGER NOT NULL DEFAULT 10 CHECK (weeks_lookback BETWEEN 8 AND 12),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_analyzed_at TEXT,
      UNIQUE (workspace_id, play_store_url)
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      app_id INTEGER NOT NULL,
      store TEXT NOT NULL CHECK (store IN ('google_play', 'apple_app_store')),
      external_review_id TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      title_clean TEXT,
      body_clean TEXT NOT NULL,
      app_version TEXT,
      review_date TEXT NOT NULL,
      ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (app_id) REFERENCES apps(id) ON DELETE CASCADE,
      UNIQUE (app_id, store, external_review_id)
    );

    CREATE TABLE IF NOT EXISTS analysis_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      app_id INTEGER NOT NULL,
      run_label TEXT NOT NULL,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      total_reviews_analyzed INTEGER NOT NULL DEFAULT 0,
      new_reviews_added INTEGER NOT NULL DEFAULT 0,
      avg_rating REAL,
      positive_pct REAL,
      neutral_pct REAL,
      negative_pct REAL,
      pulse_text TEXT,
      pulse_json TEXT,
      excel_path TEXT,
      pdf_path TEXT,
      gmail_draft_id TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (app_id) REFERENCES apps(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS themes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      theme_name TEXT NOT NULL,
      description TEXT,
      review_count INTEGER NOT NULL DEFAULT 0,
      share_pct REAL NOT NULL DEFAULT 0,
      avg_rating REAL,
      positive_count INTEGER NOT NULL DEFAULT 0,
      neutral_count INTEGER NOT NULL DEFAULT 0,
      negative_count INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (run_id) REFERENCES analysis_runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      theme_name TEXT NOT NULL,
      issue_title TEXT NOT NULL,
      summary TEXT NOT NULL,
      priority TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2')),
      severity_score INTEGER CHECK (severity_score BETWEEN 1 AND 5),
      frequency_count INTEGER NOT NULL DEFAULT 1,
      user_impact_score INTEGER CHECK (user_impact_score BETWEEN 1 AND 5),
      business_impact_score INTEGER CHECK (business_impact_score BETWEEN 1 AND 5),
      composite_score REAL,
      sample_quote_clean TEXT,
      recommended_action TEXT,
      FOREIGN KEY (run_id) REFERENCES analysis_runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS review_classifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL,
      review_id INTEGER NOT NULL,
      theme_name TEXT NOT NULL,
      sentiment TEXT NOT NULL CHECK (sentiment IN ('Positive', 'Neutral', 'Negative')),
      FOREIGN KEY (run_id) REFERENCES analysis_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      UNIQUE (run_id, review_id)
    );
  `);

  migrateAppsWorkspaceColumn(db);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_apps_workspace ON apps(workspace_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_reviews_app_date ON reviews(app_id, review_date DESC);
    CREATE INDEX IF NOT EXISTS idx_runs_app_created ON analysis_runs(app_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_issues_run_priority ON issues(run_id, priority);
  `);

  if (!customDbPath) {
    dbInstance = db;
  }
  return db;
}

function getDatabase() {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

function closeDatabase() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

module.exports = {
  initDatabase,
  getDatabase,
  closeDatabase,
};
