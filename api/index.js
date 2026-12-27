const { createApp } = require('../src/server');

// Reuse the Express app & SQLite connection across warm Vercel invocations
const app = createApp();

module.exports = app;
