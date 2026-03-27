import { createClient } from 'redis';

// ── Redis singleton ──────────────────────────────────────────────
let _redis = null;

async function getRedis() {
  if (_redis) return _redis;
  _redis = createClient({ url: process.env.REDIS_URL });
  _redis.on('error', (e) => console.error('Redis error (investor-reports):', e));
  await _redis.connect();
  return _redis;
}

// ── KV key ───────────────────────────────────────────────────────
const IR_KEY = 'investor-reports:data';

// ── Auth helpers (identical pattern to your other endpoints) ─────
function parseCookies(req) {
  const cookieHeader = req.headers.cookie || '';
  return Object.fromEntries(
    cookieHeader.split(';').map(c => {
      const [k, ...v] = c.trim().split('=');
      return [k.trim(), decodeURIComponent(v.join('='))];
    })
  );
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies['dashboard_session'];
  if (!token) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString()
    );
    return payload?.email
      ? { email: payload.email.toLowerCase(), name: payload.name || payload.email }
      : null;
  } catch {
    return null;
  }
}

// ── The single allowed email ─────────────────────────────────────
const ALLOWED_EMAIL = 'antoine@capquest.io';

// ── Default empty state ──────────────────────────────────────────
function getDefaultData() {
  return {
    draft:   null,   // the current work-in-progress report object
    archive: [],     // array of saved report snapshots
  };
}

// ── Handler ──────────────────────────────────────────────────────
export default async function handler(req, res) {
  // 1. Must be authenticated
  const user = getSessionUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // 2. Must be antoine@capquest.io
  if (user.email !== ALLOWED_EMAIL) {
    return res.status(403).json({ error: 'Access restricted' });
  }

  const redis = await getRedis();

  // ── GET — load draft + archive ───────────────────────────────
  if (req.method === 'GET') {
    const raw = await redis.get(IR_KEY);
    const data = raw ? JSON.parse(raw) : getDefaultData();
    return res.status(200).json(data);
  }

  // ── POST — save draft + archive ──────────────────────────────
  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;

    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Invalid request body' });
    }

    // Load existing data so we only overwrite what's sent
    const raw  = await redis.get(IR_KEY);
    const existing = raw ? JSON.parse(raw) : getDefaultData();

    const updated = {
      draft:   body.draft   !== undefined ? body.draft   : existing.draft,
      archive: body.archive !== undefined ? body.archive : existing.archive,
      savedAt: new Date().toISOString(),
    };

    await redis.set(IR_KEY, JSON.stringify(updated));
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
