// api/users.js — Multi-user access control with Redis persistence
// Users are stored in Redis so they survive deployments and cold starts.

import { createClient } from 'redis';
import { verifySession } from './auth.js';

const ADMIN_EMAIL = 'antoine@capquest.io';
const KV_KEY = 'users_store';

// ── Redis client ──────────────────────────────────────────────────────────────

let _redisClient = null;

async function getRedis() {
  if (_redisClient && _redisClient.isOpen) return _redisClient;
  _redisClient = createClient({ url: process.env.REDIS_URL || process.env.KV_URL });
  _redisClient.on('error', e => console.error('Redis error:', e));
  await _redisClient.connect();
  return _redisClient;
}

async function getStore() {
  try {
    const redis = await getRedis();
    const raw = await redis.get(KV_KEY);
    if (raw) {
      const store = JSON.parse(raw);
      if (!store[ADMIN_EMAIL.toLowerCase()]) {
        store[ADMIN_EMAIL.toLowerCase()] = _adminEntry();
        await redis.set(KV_KEY, JSON.stringify(store));
      }
      return store;
    }
  } catch (e) {
    console.error('Redis getStore error:', e);
  }
  const seed = { [ADMIN_EMAIL.toLowerCase()]: _adminEntry() };
  try {
    const redis = await getRedis();
    await redis.set(KV_KEY, JSON.stringify(seed));
  } catch { /* ignore */ }
  return seed;
}

async function saveStore(store) {
  try {
    const redis = await getRedis();
    await redis.set(KV_KEY, JSON.stringify(store));
  } catch (e) {
    console.error('Redis saveStore error:', e);
  }
}

function _adminEntry() {
  return {
    email: ADMIN_EMAIL.toLowerCase(),
    name: 'Antoine',
    role: 'admin',
    status: 'active',
    grantedAt: new Date().toISOString(),
    grantedBy: 'system',
    lastSeen: null,
  };
}

// ── In-memory cache ───────────────────────────────────────────────────────────

let _cache = null;

export function _setCache(store) { _cache = store; }

export function isAdmin(email) {
  return email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
}

export function isAllowed(email) {
  if (!_cache) return isAdmin(email);
  const rec = _cache[email?.toLowerCase()];
  return rec && rec.status === 'active';
}

export function getUser(email) {
  return _cache?.[email?.toLowerCase()] || null;
}

export function listUsers() {
  return Object.values(_cache || {});
}

export function grantAccess({ email, name, role = 'member', grantedBy }) {
  if (!_cache) _cache = {};
  const key = email.toLowerCase();
  _cache[key] = {
    email: key,
    name: name || key.split('@')[0],
    role: isAdmin(email) ? 'admin' : role,
    status: 'active',
    grantedAt: new Date().toISOString(),
    grantedBy,
    lastSeen: null,
  };
  saveStore(_cache).catch(e => console.error('Redis grantAccess write failed:', e));
  return _cache[key];
}

export function updateLastSeen(email) {
  if (!_cache) return;
  const key = email?.toLowerCase();
  if (_cache[key]) {
    _cache[key].lastSeen = new Date().toISOString();
    saveStore(_cache).catch(() => {});
  }
}

async function ensureCache() {
  if (!_cache) {
    _cache = await getStore();
  }
}

// ── API handler ───────────────────────────────────────────────────────────────
export default async function handler(req, res) {
  await ensureCache();

  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });

  updateLastSeen(session.email);

  const method = req.method;
  const url = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

  if (method === 'GET' && !action) {
    if (!isAdmin(session.email)) return res.status(403).json({ error: 'forbidden' });
    return res.status(200).json({ users: listUsers() });
  }

  if (method === 'POST' && action === 'grant') {
    if (!isAdmin(session.email)) return res.status(403).json({ error: 'forbidden' });
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).json({ error: 'invalid body' }); }
    const { email, name, role } = body;
    if (!email || !email.includes('@')) return res.status(400).json({ error: 'invalid email' });
    const user = grantAccess({ email, name, role, grantedBy: session.email });
    await saveStore(_cache);
    return res.status(200).json({ success: true, user });
  }

  if (method === 'POST' && action === 'revoke') {
    if (!isAdmin(session.email)) return res.status(403).json({ error: 'forbidden' });
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).json({ error: 'invalid body' }); }
    const { email } = body;
    if (!email) return res.status(400).json({ error: 'email required' });
    const key = email.toLowerCase();
    if (isAdmin(key)) return res.status(400).json({ error: 'Cannot revoke admin access' });
    if (_cache && _cache[key]) {
      _cache[key].status = 'revoked';
      await saveStore(_cache);
      return res.status(200).json({ success: true, user: _cache[key] });
    }
    return res.status(404).json({ error: 'user not found' });
  }

  if (method === 'GET' && action === 'me') {
    const user = getUser(session.email);
    return res.status(200).json({
      email: session.email,
      name: session.name,
      picture: session.picture,
      role: isAdmin(session.email) ? 'admin' : (user?.role || 'member'),
      status: user?.status || 'active',
    });
  }

  if (method === 'GET' && action === 'directory') {
    return res.status(200).json({
      users: listUsers()
        .filter(u => u.status === 'active')
        .map(u => ({ name: u.name, email: u.email }))
    });
  }

  return res.status(400).json({ error: 'unknown action' });
}
