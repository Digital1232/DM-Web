import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import videoQc from './api/video-qc.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env.local') });

const app = express();
const PORT = process.env.PORT || 3000;

// Enable CORS for local development
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  
  // Disable caching for service worker, version & config to prevent stale cache during local dev
  if (req.path === '/sw.js' || req.path === '/version.txt' || req.path === '/config.js') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
  
  next();
});

app.options('/api/video-qc', videoQc);
app.post('/api/video-qc', express.json({ limit: '64kb' }), videoQc);
app.use('/api', (_req, res) => res.status(404).json({ error: 'API unavailable on this local server.' }));

// Serve static assets from project root
app.use(express.static(__dirname, {
  index: 'index.html',
  extensions: ['html', 'htm']
}));

// Fallback to index.html for SPA routing if needed
app.get('*', (req, res, next) => {
  if (req.accepts('html')) {
    res.sendFile(path.join(__dirname, 'index.html'));
  } else {
    next();
  }
});

const server = app.listen(PORT, '127.0.0.1', () => {
  const localUrl = `http://localhost:${PORT}`;

  console.log(`\n🚀 Local server running!`);
  console.log(`➜ Local:   ${localUrl}`);
  console.log(`Serving files from: ${__dirname}\n`);
});

process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
