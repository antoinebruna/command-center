// api/auth.js — Google OAuth handler
// Now requests Gmail + Calendar scopes and stores tokens in session
import * as cookie from 'cookie';
import { SignJWT, jwtVerify } from 'jose';

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  JWT_SECRET,
  ALLOWED_EMAIL,
} = process.env;

const BASE_URL = 'https://command-center-topaz-xi.vercel.app';
const REDIRECT_URI = `${BASE_URL}/api/auth?action=callback`;
const JWT_SECRET_KEY = new TextEncoder().encode(JWT_SECRET || 'change-me');
const COOKIE_NAME = 'dashboard_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7;

const SCOPES = [
  'openid', 'email', 'profile',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ');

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

export default async function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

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

      if (ALLOWED_EMAIL && user.email.toLowerCase() !== ALLOWED_EMAIL.toLowerCase()) {
        return res.redirect(302, '/?error=unauthorized');
      }

      const sessionToken = await makeJWT({
        email: user.email,
        name: user.name,
        picture: user.picture,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        token_expiry: Date.now() + (tokens.expires_in * 1000),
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
    return res.status(200).json({
      email: session.email,
      name: session.name,
      picture: session.picture,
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
