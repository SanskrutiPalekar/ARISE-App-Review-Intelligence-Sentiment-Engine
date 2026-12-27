const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config');
const { initDatabase, getDatabase } = require('./db/database');
const { workspaceMiddleware } = require('./middleware/workspace');
const appsRouter = require('./routes/apps');
const reviewsRouter = require('./routes/reviews');
const analysisRouter = require('./routes/analysis');
const reportsRouter = require('./routes/reports');
const rerunRouter = require('./routes/rerun');

function createApp() {
  initDatabase();

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(workspaceMiddleware);
  const publicDir = path.join(__dirname, '..', 'public');
  app.use(
    express.static(publicDir, {
      etag: false,
      maxAge: 0,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store');
      },
    })
  );

  app.get('/', (req, res) => {
    const publicIndex = path.join(publicDir, 'index.html');
    const bundledIndex = path.join(__dirname, 'views', 'index.html');
    const target = fs.existsSync(publicIndex) ? publicIndex : bundledIndex;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(fs.readFileSync(target, 'utf8'));
  });

  app.get('/health', (req, res) => {
    const db = getDatabase();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => row.name);

    res.json({
      status: 'ok',
      service: 'ai-app-review-insights-analyser',
      phase: 6,
      database: 'connected',
      tables,
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/apps', appsRouter);
  app.use('/api/apps', reviewsRouter);
  app.use('/api', analysisRouter);
  app.use('/api', reportsRouter);
  app.use('/api', rerunRouter);

  app.use((req, res) => {
    res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
  });

  app.use((err, req, res, _next) => {
    console.error('[Server Error]', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

if (require.main === module) {
  const app = createApp();
  app.listen(config.port, () => {
    console.log(`AI App Review Insights Analyser running at http://localhost:${config.port}`);
    console.log(`Health check: http://localhost:${config.port}/health`);
  });
}

let cachedApp = null;
function handler(req, res) {
  if (!cachedApp) {
    cachedApp = createApp();
  }
  return cachedApp(req, res);
}
handler.createApp = createApp;

module.exports = handler;
