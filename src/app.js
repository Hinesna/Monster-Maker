import express from 'express';
import { connectDb } from './db.js';
import api from './routes/api.js';

const app = express();

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// Connect (or reuse the cached connection) before any route runs.
app.use(async (req, res, next) => {
  try {
    await connectDb();
    next();
  } catch (err) {
    console.error('Database connection failed:', err.message);
    res.status(503).json({ error: 'Database unavailable. Check MONGODB_URI and Atlas network access.' });
  }
});

// Netlify may hand the function either the public path or the function path.
app.use('/api', api);
app.use('/.netlify/functions/api', api);

export default app;
