// api/auth.js — Google OAuth handler
// Self-contained: user-store functions are inlined here since users.js no longer exists.

import * as cookie from 'cookie';
import { SignJWT, jwtVerify } from 'jose';
import { createClient } from 'redis';

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  JWT_SECRET,
  ALLOWED_EMAIL,
} = process.env;

const ADMIN_EMAIL    = 'antoine@capquest.io';
const BASE_URL       = process.env.BASE_URL || 'https://command-center-topaz-xi.vercel.app';
const REDIRECT_URI   = `${BASE_URL}/api/auth?action=callback`;
const JWT_SECRET_KEY = new TextEncoder().encode(JWT_SECRET || 'change-me');
const COOKIE_NAME    = 'dashboard_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
const KV_KEY         = 'users_store';

const SCOPES = [
  'openid', 'email', 'profile',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ');

// ── JWT helpers ───────────────────────────────────────────────────────────────
export async function makeJWT(payload) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(JWT_SECRET_KEY);
}

export async function verifySession(req) {
  const cookies = cookie.parse(req.headers.cookie || '');
  const token = cookies['dashboard_session'];
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET_KEY);
    return payload;
  } catch { return null; }
}

function setCookieHeader(token) {
  return cookie.serialize(COOKIE_NAME, token, {
    httpOnly: true, secure: true, sameSite: 'lax',
    maxAge: COOKIE_MAX_AGE, path: '/',
  });
}

async function refreshAccessToken(refreshToken) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'refresh failed');
  return data.access_token;
}

// ── User store (inlined from deleted users.js) ────────────────────────────────
let _cache = null;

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

async function _getRedis() {
  const client = createClient({ url: process.env.REDIS_URL || process.env.KV_URL });
  client.on('error', () => {});
  await client.connect();
  return client;
}

async function _getStore() {
  try {
    const redis = await _getRedis();
    const raw = await redis.get(KV_KEY);
    await redis.disconnect();
    if (raw) {
      const store = JSON.parse(raw);
      if (!store[ADMIN_EMAIL.toLowerCase()]) store[ADMIN_EMAIL.toLowerCase()] = _adminEntry();
      return store;
    }
  } catch (e) {
    console.error('auth.js: getStore error:', e);
  }
  return { [ADMIN_EMAIL.toLowerCase()]: _adminEntry() };
}

async function _saveStore(store) {
  try {
    const redis = await _getRedis();
    await redis.set(KV_KEY, JSON.stringify(store));
    await redis.disconnect();
  } catch (e) {
    console.error('auth.js: saveStore error:', e);
  }
}

export function _setCache(store) { _cache = store; }

export function isAllowed(email) {
  if (!_cache) return email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
  const rec = _cache[email?.toLowerCase()];
  return rec && rec.status === 'active';
}

export function getUser(email) {
  return _cache?.[email?.toLowerCase()] || null;
}

export function grantAccess({ email, name, role = 'member', grantedBy }) {
  if (!_cache) _cache = {};
  const key = email.toLowerCase();
  _cache[key] = {
    email: key,
    name: name || key.split('@')[0],
    role: key === ADMIN_EMAIL.toLowerCase() ? 'admin' : role,
    status: 'active',
    grantedAt: new Date().toISOString(),
    grantedBy,
    lastSeen: null,
  };
  _saveStore(_cache).catch(e => console.error('grantAccess write failed:', e));
  return _cache[key];
}

export function updateLastSeen(email) {
  if (!_cache) return;
  const key = email?.toLowerCase();
  if (_cache[key]) {
    _cache[key].lastSeen = new Date().toISOString();
    _saveStore(_cache).catch(() => {});
  }
}

async function warmUsersCache() {
  try {
    const redis = await _getRedis();
    const raw = await redis.get(KV_KEY);
    await redis.disconnect();
    if (raw) _setCache(JSON.parse(raw));
  } catch (e) {
    console.error('auth.js: could not warm users cache:', e);
  }
}

// ── Main handler ──────────────────────────────────────────────────────────────
export default async function handler(req, res) {
  const url    = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

  if (action === 'login') {
    const params = new URLSearchParams({
      client_id:     GOOGLE_CLIENT_ID,
      redirect_uri:  REDIRECT_URI,
      response_type: 'code',
      scope:         SCOPES,
      access_type:   'offline',
      include_granted_scopes: 'true',
    });
    return res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  }

  if (action === 'callback') {
    const code = url.searchParams.get('code');
    if (!code) return res.redirect(302, '/?error=no_code');
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id:     GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri:  REDIRECT_URI,
          grant_type:    'authorization_code',
        }),
      });
      const tokens = await tokenRes.json();
      if (!tokenRes.ok) throw new Error(tokens.error || 'token exchange failed');

      const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const user  = await userRes.json();
      const email = user.email.toLowerCase();

      await warmUsersCache();

      const adminEmail      = ADMIN_EMAIL.toLowerCase();
      const isLegacyAllowed = ALLOWED_EMAIL && email === ALLOWED_EMAIL.toLowerCase();

      if (email !== adminEmail && !isLegacyAllowed && !isAllowed(email)) {
        return res.redirect(302, '/?error=unauthorized&email=' + encodeURIComponent(email));
      }

      if (email === adminEmail) {
        grantAccess({ email, name: user.name, role: 'admin', grantedBy: 'system' });
      }

      updateLastSeen(email);

      const existingSession = await verifySession(req);

      const sessionToken = await makeJWT({
        email,
        name:          user.name,
        picture:       user.picture,
        access_token:  tokens.access_token,
        refresh_token: tokens.refresh_token || existingSession?.refresh_token || null,
        token_expiry:  Date.now() + (tokens.expires_in * 1000),
        role:          email === adminEmail ? 'admin' : (getUser(email)?.role || 'member'),
      });

      res.setHeader('Set-Cookie', setCookieHeader(sessionToken));
      return res.redirect(302, '/dashboard.html');
    } catch (err) {
      console.error('OAuth callback error:', err);
      return res.redirect(302, '/?error=oauth_failed');
    }
  }

  if (action === 'logout') {
    res.setHeader('Set-Cookie', cookie.serialize(COOKIE_NAME, '', {
      httpOnly: true, secure: true, sameSite: 'lax', maxAge: 0, path: '/',
    }));
    return res.redirect(302, '/');
  }

  if (action === 'me') {
    const session = await verifySession(req);
    if (!session) return res.status(401).json({ error: 'not authenticated' });
    await warmUsersCache();
    if (session.email.toLowerCase() !== ADMIN_EMAIL.toLowerCase() && !isAllowed(session.email)) {
      return res.status(403).json({ error: 'access_revoked' });
    }
    updateLastSeen(session.email);
    return res.status(200).json({
      email:           session.email,
      name:            session.name,
      picture:         session.picture,
      role:            session.role || 'member',
      hasGoogleTokens: !!session.access_token,
    });
  }

  if (action === 'token') {
    const session = await verifySession(req);
    if (!session) return res.status(401).json({ error: 'not authenticated' });
    try {
      let token = session.access_token;
      if (Date.now() > (session.token_expiry - 60000)) {
        token = await refreshAccessToken(session.refresh_token);
      }
      return res.status(200).json({ access_token: token });
    } catch (err) {
      return res.status(401).json({ error: 'token refresh failed' });
    }
  }

  return res.status(400).json({ error: 'unknown action' });
}
