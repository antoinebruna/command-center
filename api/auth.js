// api/auth.js — Google OAuth handler (multi-user edition)
// Supports per-user Google tokens, admin-controlled access list
import * as cookie from 'cookie';
import { SignJWT, jwtVerify } from 'jose';
import { isAllowed, getUser, updateLastSeen, grantAccess, _setCache } from './users.js';
import { kv } from '@vercel/kv';

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  JWT_SECRET,
  ALLOWED_EMAIL,   // legacy single-user override — still respected as an extra allowed email
} = process.env;

const ADMIN_EMAIL = 'antoine@capquest.io';
const BASE_URL = process.env.BASE_URL || 'https://command-center-topaz-xi.vercel.app';
const REDIRECT_URI = `${BASE_URL}/api/auth?action=callback`;
const JWT_SECRET_KEY = new TextEncoder().encode(JWT_SECRET || 'change-me');
const COOKIE_NAME = 'dashboard_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
const KV_KEY = 'users_store';

const SCOPES = [
  'openid', 'email', 'profile',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ');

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

// Load KV user store into the users.js cache before access checks
async function warmUsersCache() {
  try {
    const store = await kv.get(KV_KEY);
    if (store && typeof store === 'object') {
      _setCache(store);
    }
  } catch (e) {
    console.error('auth.js: could not warm users cache:', e);
  }
}

export default async function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

  // ── Login: kick off Google OAuth ──────────────────────────────────────────
  if (action === 'login') {
    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: SCOPES,
      access_type: 'offline',
      prompt: 'consent',
    });
    return res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  }

  // ── OAuth callback ────────────────────────────────────────────────────────
  if (action === 'callback') {
    const code = url.searchParams.get('code');
    if (!code) return res.redirect(302, '/?error=no_code');
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: REDIRECT_URI,
          grant_type: 'authorization_code',
        }),
      });
      const tokens = await tokenRes.json();
      if (!tokenRes.ok) throw new Error(tokens.error || 'token exchange failed');

      const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const user = await userRes.json();
      const email = user.email.toLowerCase();

      // Warm the users cache from KV before doing access checks
      await warmUsersCache();

      // ── Access control ──
      // Admin is always allowed.
      // ALLOWED_EMAIL (legacy env var) is treated as an additional always-allowed email.
      // All other users must be on the KV-backed access list.
      const adminEmail = ADMIN_EMAIL.toLowerCase();
      const isLegacyAllowed = ALLOWED_EMAIL && email === ALLOWED_EMAIL.toLowerCase();

      if (email !== adminEmail && !isLegacyAllowed && !isAllowed(email)) {
        return res.redirect(302, '/?error=unauthorized&email=' + encodeURIComponent(email));
      }

      // Auto-register admin on first login
      if (email === adminEmail) {
        grantAccess({ email, name: user.name, role: 'admin', grantedBy: 'system' });
      }

      updateLastSeen(email);

      const sessionToken = await makeJWT({
        email,
        name: user.name,
        picture: user.picture,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expiry: Date.now() + (tokens.expires_in * 1000),
        role: email === adminEmail ? 'admin' : (getUser(email)?.role || 'member'),
      });

      res.setHeader('Set-Cookie', setCookieHeader(sessionToken));
      return res.redirect(302, '/dashboard.html');
    } catch (err) {
      console.error('OAuth callback error:', err);
      return res.redirect(302, '/?error=oauth_failed');
    }
  }

  // ── Logout ────────────────────────────────────────────────────────────────
  if (action === 'logout') {
    res.setHeader('Set-Cookie', cookie.serialize(COOKIE_NAME, '', {
      httpOnly: true, secure: true, sameSite: 'lax', maxAge: 0, path: '/',
    }));
    return res.redirect(302, '/');
  }

  // ── /api/auth?action=me ───────────────────────────────────────────────────
  if (action === 'me') {
    const session = await verifySession(req);
    if (!session) return res.status(401).json({ error: 'not authenticated' });

    // Warm cache before access check
    await warmUsersCache();

    // Check if access was revoked after login
    if (session.email.toLowerCase() !== ADMIN_EMAIL.toLowerCase() && !isAllowed(session.email)) {
      return res.status(403).json({ error: 'access_revoked' });
    }

    updateLastSeen(session.email);
    return res.status(200).json({
      email: session.email,
      name: session.name,
      picture: session.picture,
      role: session.role || 'member',
      hasGoogleTokens: !!session.access_token,
    });
  }

  // ── /api/auth?action=token — refresh & return Google access token ─────────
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
