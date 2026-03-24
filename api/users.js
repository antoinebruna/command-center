// api/users.js — Multi-user access control with Vercel KV persistence
// Users are stored in KV so they survive deployments and cold starts.

import { kv } from '@vercel/kv';
import { verifySession } from './auth.js';

const ADMIN_EMAIL = 'antoine@capquest.io';
const KV_KEY = 'users_store';

// ── KV helpers ────────────────────────────────────────────────────────────────

async function getStore() {
  try {
    const store = await kv.get(KV_KEY);
    if (store && typeof store === 'object') {
      // Always ensure admin is present
      const adminKey = ADMIN_EMAIL.toLowerCase();
      if (!store[adminKey]) {
        store[adminKey] = _adminEntry();
        await kv.set(KV_KEY, store);
      }
      return store;
    }
  } catch (e) {
    console.error('KV getStore error:', e);
  }
  // First-ever load — seed with admin
  const seed = { [ADMIN_EMAIL.toLowerCase()]: _adminEntry() };
  try { await kv.set(KV_KEY, seed); } catch { /* ignore */ }
  return seed;
}

async function saveStore(store) {
  await kv.set(KV_KEY, store);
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

// ── Sync helpers (used by auth.js which needs sync access) ───────────────────
// These maintain a module-level cache so auth.js can call them synchronously
// between requests. The cache is refreshed on every API call.

let _cache = null;

export function _setCache(store) { _cache = store; }

export function isAdmin(email) {
  return email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
}

export function isAllowed(email) {
  if (!_cache) return isAdmin(email); // fallback: only allow admin if cache not loaded
  const rec = _cache[email?.toLowerCase()];
  return rec && rec.status === 'active';
}

export function getUser(email) {
  return _cache?.[email?.toLowerCase()] || null;
}

export function listUsers() {
  return Object.values(_cache || {});
}

// Synchronous grant — updates cache immediately, KV write happens async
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
  // Fire-and-forget KV write
  kv.set(KV_KEY, _cache).catch(e => console.error('KV grantAccess write failed:', e));
  return _cache[key];
}

export function updateLastSeen(email) {
  if (!_cache) return;
  const key = email?.toLowerCase();
  if (_cache[key]) {
    _cache[key].lastSeen = new Date().toISOString();
    // Fire-and-forget KV write (debounced-ish — we don't need to await this)
    kv.set(KV_KEY, _cache).catch(() => {});
  }
}

// ── Load cache from KV on cold start ─────────────────────────────────────────
// Called at the top of every API handler to ensure cache is warm

async function ensureCache() {
  if (!_cache) {
    _cache = await getStore();
  }
}

// ── API handler ───────────────────────────────────────────────────────────────
export default async function handler(req, res) {
  // Warm the cache from KV on every request
  await ensureCache();

  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });

  updateLastSeen(session.email);

  const method = req.method;
  const url = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

  // ── GET /api/users — list all users (admin only) ──
  if (method === 'GET' && !action) {
    if (!isAdmin(session.email)) return res.status(403).json({ error: 'forbidden' });
    return res.status(200).json({ users: listUsers() });
  }

  // ── POST /api/users?action=grant ──
  if (method === 'POST' && action === 'grant') {
    if (!isAdmin(session.email)) return res.status(403).json({ error: 'forbidden' });
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).json({ error: 'invalid body' }); }

    const { email, name, role } = body;
    if (!email || !email.includes('@')) return res.status(400).json({ error: 'invalid email' });

    const user = grantAccess({ email, name, role, grantedBy: session.email });
    // Ensure KV is updated before responding
    await saveStore(_cache);
    return res.status(200).json({ success: true, user });
  }

  // ── POST /api/users?action=revoke ──
  if (method === 'POST' && action === 'revoke') {
    if (!isAdmin(session.email)) return res.status(403).json({ error: 'forbidden' });
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).json({ error: 'invalid body' }); }

    const { email } = body;
    if (!email) return res.status(400).json({ error: 'email required' });

    const key = email.toLowerCase();
    if (isAdmin(key)) return res.status(400).json({ error: 'Cannot revoke admin access' });

    if (_cache[key]) {
      _cache[key].status = 'revoked';
      await saveStore(_cache);
      return res.status(200).json({ success: true, user: _cache[key] });
    }
    return res.status(404).json({ error: 'user not found' });
  }

  // ── GET /api/users?action=me ── (any logged-in user)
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

  // ── GET /api/users?action=directory — active users list (any logged-in user) ──
  if (method === 'GET' && action === 'directory') {
    return res.status(200).json({
      users: listUsers()
        .filter(u => u.status === 'active')
        .map(u => ({ name: u.name, email: u.email }))
    });
  }

  return res.status(400).json({ error: 'unknown action' });
}
