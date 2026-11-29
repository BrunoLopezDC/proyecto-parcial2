const path = require('path');
const express = require('express');
const Database = require('better-sqlite3');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { withDbSpan, httpMetricsMiddleware, logger } = require('./telemetry');

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');

const db = new Database(DB_PATH);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`;

function dbExec(statement) {
  return withDbSpan('exec', statement, () => db.exec(statement));
}

function dbGet(statement, ...params) {
  return withDbSpan('get', statement, () => db.prepare(statement).get(...params));
}

function dbAll(statement, ...params) {
  return withDbSpan('all', statement, () => db.prepare(statement).all(...params));
}

function dbRun(statement, ...params) {
  return withDbSpan('run', statement, () => db.prepare(statement).run(...params));
}

dbExec(SCHEMA);

const app = express();
app.use(httpMetricsMiddleware);
app.use(express.json());

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    created_at: user.created_at,
  };
}

function validateUserInput({ name, email, password }, { requirePassword }) {
  if (typeof name !== 'string' || name.trim() === '') {
    return 'name is required';
  }
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
    return 'a valid email is required';
  }
  if (requirePassword && (typeof password !== 'string' || password.length < 6)) {
    return 'password must be at least 6 characters';
  }
  return null;
}

function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Missing or invalid token' });
  }

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.post('/register', async (req, res) => {
  const { name, email, password } = req.body || {};
  const error = validateUserInput({ name, email, password }, { requirePassword: true });
  if (error) {
    return res.status(400).json({ error });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existing = dbGet('SELECT id FROM users WHERE email = ?', normalizedEmail);
  if (existing) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const hash = await bcrypt.hash(password, 10);
  const result = dbRun(
    'INSERT INTO users (name, email, password) VALUES (?, ?, ?)',
    name.trim(),
    normalizedEmail,
    hash
  );

  const user = dbGet('SELECT * FROM users WHERE id = ?', result.lastInsertRowid);
  return res.status(201).json(publicUser(user));
});

app.post('/login', async (req, res) => {
  throw new Error('Fallo intencional para la demo');
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const user = dbGet('SELECT * FROM users WHERE email = ?', email.trim().toLowerCase());

  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, {
    expiresIn: '1h',
  });
  return res.json({ token });
});

app.get('/users', authenticate, (req, res) => {
  const users = dbAll('SELECT * FROM users ORDER BY id');
  return res.json(users.map(publicUser));
});

app.get('/users/:id', authenticate, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid user id' });
  }

  const user = dbGet('SELECT * FROM users WHERE id = ?', id);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  return res.json(publicUser(user));
});

app.post('/users', authenticate, async (req, res) => {
  const { name, email, password } = req.body || {};
  const error = validateUserInput({ name, email, password }, { requirePassword: true });
  if (error) {
    return res.status(400).json({ error });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existing = dbGet('SELECT id FROM users WHERE email = ?', normalizedEmail);
  if (existing) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const hash = await bcrypt.hash(password, 10);
  const result = dbRun(
    'INSERT INTO users (name, email, password) VALUES (?, ?, ?)',
    name.trim(),
    normalizedEmail,
    hash
  );

  const user = dbGet('SELECT * FROM users WHERE id = ?', result.lastInsertRowid);
  return res.status(201).json(publicUser(user));
});

app.put('/users/:id', authenticate, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid user id' });
  }

  const user = dbGet('SELECT * FROM users WHERE id = ?', id);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const { name, email, password } = req.body || {};
  const fields = [];
  const values = [];

  if (name !== undefined) {
    if (typeof name !== 'string' || name.trim() === '') {
      return res.status(400).json({ error: 'name must be a non-empty string' });
    }
    fields.push('name = ?');
    values.push(name.trim());
  }

  if (email !== undefined) {
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
      return res.status(400).json({ error: 'a valid email is required' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    const existing = dbGet(
      'SELECT id FROM users WHERE email = ? AND id != ?',
      normalizedEmail,
      id
    );
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }
    fields.push('email = ?');
    values.push(normalizedEmail);
  }

  if (password !== undefined) {
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'password must be at least 6 characters' });
    }
    fields.push('password = ?');
    values.push(await bcrypt.hash(password, 10));
  }

  if (fields.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  values.push(id);
  dbRun(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, ...values);

  const updated = dbGet('SELECT * FROM users WHERE id = ?', id);
  return res.json(publicUser(updated));
});

app.delete('/users/:id', authenticate, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid user id' });
  }

  const result = dbRun('DELETE FROM users WHERE id = ?', id);
  if (result.changes === 0) {
    return res.status(404).json({ error: 'User not found' });
  }
  return res.json({ message: 'User deleted' });
});

app.use((err, req, res, next) => {
  const parseError = err.type === 'entity.parse.failed';
  const status = parseError ? 400 : 500;

  logger.error('Request failed', {
    operation: `${req.method} ${req.originalUrl}`,
    'http.request.method': req.method,
    'http.response.status_code': status,
  }, err);

  if (parseError) {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  return res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
