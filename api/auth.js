// api/auth.js — Google OAuth handler
// Routes: GET /api/auth?action=login  → redirect to Google
//         GET /api/auth?action=callback&code=... → exchange code, set cookie
//         GET /api/auth?action=logout → clear cookie
//         GET /api/auth?action=me → return session info

import * as cookie from 'cookie';
import { SignJWT, jwtVerify } from 'jose';

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  JWT_SECRET,
  ALLOWED_EMAIL,        // e.g. you@gmail.com  — only this email can log in
  VERCEL_URL,
} = process.env;

const REDIRECT_URI = `https://command-center-topaz-xi.vercel.app/api/auth?action=callback`;
const JWT_SECRET_KEY = new TextEncoder().encode(JWT_SECRET || 'change-me-in-env');
const COOKIE_NAME = 'dashboard_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

// ── helpers ──────────────────────────────────────────────────────────────────

async function makeJWT(payload) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(JWT_SECRET_KEY);
}

export async function verifySession(req) {
  const cookies = cookie.parse(req.headers.cookie || '');
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET_KEY);
    return payload;
  } catch {
    return null;
  }
}

function setCookieHeader(token) {
  return cookie.serialize(COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: COOKIE_MAX_AGE,
    path: '/',
  });
}

// ── main handler ─────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

  // ── LOGIN: redirect to Google ─────────────────────────────────────────────
  if (action === 'login') {
    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'offline',
      prompt: 'consent',
    });
    return res.redirect(302, `https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  }

  // ── CALLBACK: exchange code for tokens ────────────────────────────────────
  if (action === 'callback') {
    const code = url.searchParams.get('code');
    if (!code) return res.redirect(302, '/?error=no_code');

    try {
      // Exchange code for tokens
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

      // Get user info
      const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      const user = await userRes.json();

      // ── ALLOWLIST CHECK: only your email can log in ───────────────────────
      if (ALLOWED_EMAIL && user.email.toLowerCase() !== ALLOWED_EMAIL.toLowerCase()) {
        return res.redirect(302, '/?error=unauthorized');
      }

      // Issue session JWT
      const sessionToken = await makeJWT({
        email: user.email,
        name: user.name,
        picture: user.picture,
      });

      res.setHeader('Set-Cookie', setCookieHeader(sessionToken));
      return res.redirect(302, '/dashboard.html');
    } catch (err) {
      console.error('OAuth callback error:', err);
      return res.redirect(302, '/?error=oauth_failed');
    }
  }

  // ── LOGOUT ────────────────────────────────────────────────────────────────
  if (action === 'logout') {
    res.setHeader('Set-Cookie', cookie.serialize(COOKIE_NAME, '', {
      httpOnly: true, secure: true, sameSite: 'lax', maxAge: 0, path: '/',
    }));
    return res.redirect(302, '/');
  }

  // ── ME: return session info (used by dashboard to verify auth) ────────────
  if (action === 'me') {
    const session = await verifySession(req);
    if (!session) return res.status(401).json({ error: 'not authenticated' });
    return res.status(200).json({ email: session.email, name: session.name, picture: session.picture });
  }

  return res.status(400).json({ error: 'unknown action' });
}
