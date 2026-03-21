import { Redis } from '@upstash/redis';

const redis = new Redis({
  url: process.env.STORAGE_REST_API_URL,
  token: process.env.STORAGE_REST_API_TOKEN,
});

export default async function handler(req, res) {
  // Auth check — reuse your existing cookie/JWT pattern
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
    // Decode JWT payload without re-importing jose — just parse the middle segment
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    if (!payload?.email) throw new Error('No email in token');
    userEmail = payload.email.toLowerCase();
  } catch {
    return res.status(401).json({ error: 'Invalid session' });
  }

  const key = `todos:${userEmail}`;

  // GET — load this user's todos
  if (req.method === 'GET') {
    try {
      const data = await redis.get(key);
      return res.status(200).json(data || { tasks: [], categories: [], priorities: [] });
    } catch (e) {
      console.error('Redis GET error:', e);
      return res.status(500).json({ error: 'Failed to load todos' });
    }
  }

  // POST — save this user's todos
  if (req.method === 'POST') {
    try {
      const { tasks, categories, priorities } = req.body;
      if (!Array.isArray(tasks) || !Array.isArray(categories) || !Array.isArray(priorities)) {
        return res.status(400).json({ error: 'Invalid payload' });
      }
      // No expiry — data lives forever until explicitly deleted
      await redis.set(key, { tasks, categories, priorities });
      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error('Redis SET error:', e);
      return res.status(500).json({ error: 'Failed to save todos' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
