// api/li-drafts.js — Per-user LinkedIn drafts and published posts
import { createClient } from 'redis';
import { verifySession } from './auth.js';

let _redis = null;
async function getRedis() {
  if (_redis && _redis.isOpen) return _redis;
  _redis = createClient({ url: process.env.REDIS_URL || process.env.KV_URL });
  _redis.on('error', e => console.error('Redis li-drafts error:', e));
  await _redis.connect();
  return _redis;
}

function redisKey(email) {
  return `li_drafts:${email.toLowerCase().replace(/[^a-z0-9@._-]/g, '')}`;
}

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });

  const redis = await getRedis();
  const key = redisKey(session.email);

  if (req.method === 'GET') {
    try {
      const raw = await redis.get(key);
      if (!raw) return res.status(200).json({ drafts: [], published: [] });
      const data = JSON.parse(raw);
      return res.status(200).json({
        drafts:    Array.isArray(data.drafts)    ? data.drafts    : [],
        published: Array.isArray(data.published) ? data.published : [],
      });
    } catch (e) {
      console.error('li-drafts GET error:', e);
      return res.status(200).json({ drafts: [], published: [] });
    }
  }

  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const drafts    = Array.isArray(body.drafts)    ? body.drafts    : [];
      const published = Array.isArray(body.published) ? body.published : [];
      await redis.set(key, JSON.stringify({ drafts, published }));
      return res.status(200).json({ success: true });
    } catch (e) {
      console.error('li-drafts POST error:', e);
      return res.status(500).json({ error: 'Failed to save' });
    }
  }

  return res.status(405).json({ error: 'method not allowed' });
}
