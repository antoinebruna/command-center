import { createClient } from 'redis';

let _redis = null;

async function getRedis() {
  if (_redis) return _redis;
  _redis = createClient({ url: process.env.REDIS_URL });
  _redis.on('error', (e) => console.error('Redis client error:', e));
  await _redis.connect();
  return _redis;
}

export default async function handler(req, res) {
  // Auth check
  const cookieHeader = req.headers.cookie || '';
  const cookies = Object.fromEntries(
    cookieHeader.split(';').map(c => {
      const [k, ...v] = c.trim().split('=');
      return [k.trim(), decodeURIComponent(v.join('='))];
    })
  );
  const token = cookies['dashboard_session'];
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  let userEmail;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    if (!payload?.email) throw new Error('No email in token');
    userEmail = payload.email.toLowerCase();
  } catch {
    return res.status(401).json({ error: 'Invalid session' });
  }

  const key = `todos:${userEmail}`;

  try {
    const redis = await getRedis();

    if (req.method === 'GET') {
      const raw = await redis.get(key);
      const data = raw ? JSON.parse(raw) : { tasks: [], categories: [], priorities: [] };
      return res.status(200).json(data);
    }

    if (req.method === 'POST') {
      const { tasks, categories, priorities } = req.body;
      if (!Array.isArray(tasks) || !Array.isArray(categories) || !Array.isArray(priorities)) {
        return res.status(400).json({ error: 'Invalid payload' });
      }
      await redis.set(key, JSON.stringify({ tasks, categories, priorities }));
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });

  } catch (e) {
    console.error('Redis error:', e);
    return res.status(500).json({ error: 'Database error' });
  }
}
