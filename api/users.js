// api/users.js — Multi-user access control
// Admin: antoine@capquest.io can grant/revoke access for other users
// Each user gets their own Google OAuth tokens stored in their session JWT

import { verifySession } from './auth.js';

const ADMIN_EMAIL = 'antoine@capquest.io';

// In production, swap this KV store for a real DB (Vercel KV, PlanetScale, Supabase, etc.)
// For now we use a module-level Map — persists across warm Lambda invocations but resets on cold starts.
// To make it truly persistent, set USERS_JSON in Vercel env vars as your seed, or wire up Vercel KV.

let _store = null;

function getStore() {
  if (_store) return _store;
  // Try to seed from env var (optional persistence trick)
  try {
    if (process.env.USERS_JSON) {
      _store = JSON.parse(process.env.USERS_JSON);
    }
  } catch { /* ignore */ }
  if (!_store) {
    _store = {
      // Pre-seeded admin entry so antoine@capquest.io is always allowed
      'antoine@capquest.io': {
        email: 'antoine@capquest.io',
        name: 'Antoine',
        role: 'admin',
        status: 'active',
        grantedAt: new Date().toISOString(),
        grantedBy: 'system',
        lastSeen: null,
      }
    };
  }
  return _store;
}

// ── helpers ──────────────────────────────────────────────────────────────────
export function isAdmin(email) {
  return email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
}

export function isAllowed(email) {
  const store = getStore();
  const rec = store[email?.toLowerCase()];
  return rec && rec.status === 'active';
}

export function getUser(email) {
  return getStore()[email?.toLowerCase()] || null;
}

export function listUsers() {
  return Object.values(getStore());
}

export function grantAccess({ email, name, role = 'member', grantedBy }) {
  const store = getStore();
  const key = email.toLowerCase();
  store[key] = {
    email: key,
    name: name || key.split('@')[0],
    role: isAdmin(email) ? 'admin' : role,
    status: 'active',
    grantedAt: new Date().toISOString(),
    grantedBy,
    lastSeen: null,
  };
  return store[key];
}

export function revokeAccess(email) {
  const store = getStore();
  const key = email.toLowerCase();
  if (isAdmin(key)) throw new Error('Cannot revoke admin access');
  if (store[key]) store[key].status = 'revoked';
  return store[key];
}

export function updateLastSeen(email) {
  const store = getStore();
  const key = email?.toLowerCase();
  if (store[key]) store[key].lastSeen = new Date().toISOString();
}

// ── API handler ───────────────────────────────────────────────────────────────
export default async function handler(req, res) {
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
    try {
      const user = revokeAccess(email);
      return res.status(200).json({ success: true, user });
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  }

  // ── GET /api/users?action=me ── (any logged-in user can call this)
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

  // ── GET /api/users?action=directory — public user list (any logged-in user) ──
  if (method === 'GET' && action === 'directory') {
    return res.status(200).json({
      users: listUsers()
        .filter(u => u.status === 'active')
        .map(u => ({ name: u.name, email: u.email }))
    });
  }

  return res.status(400).json({ error: 'unknown action' });
}
