// api/lincal.js — Shared LinkedIn post calendar (all users see the same posts)
import { createClient } from 'redis';
import { verifySession } from './auth.js';

const REDIS_KEY = 'lincal_posts';

let _redis = null;
async function getRedis() {
  if (_redis && _redis.isOpen) return _redis;
  _redis = createClient({ url: process.env.REDIS_URL || process.env.KV_URL });
  _redis.on('error', e => console.error('Redis lincal error:', e));
  await _redis.connect();
  return _redis;
}

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });

  const redis = await getRedis();

  // GET — return all posts
  if (req.method === 'GET') {
    try {
      const raw = await redis.get(REDIS_KEY);
      if (!raw) return res.status(200).json({ posts: [] });
      const posts = JSON.parse(raw);
      return res.status(200).json({ posts: Array.isArray(posts) ? posts : [] });
    } catch (e) {
      console.error('lincal GET error:', e);
      return res.status(200).json({ posts: [] }); // return empty, not error, so seed can run
    }
  }

  // POST — save all posts
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const posts = body.posts;
      if (!Array.isArray(posts)) return res.status(400).json({ error: 'posts must be an array' });
      await redis.set(REDIS_KEY, JSON.stringify(posts));
      return res.status(200).json({ success: true, count: posts.length });
    } catch (e) {
      console.error('lincal POST error:', e);
      return res.status(500).json({ error: 'Failed to save' });
    }
  }

  return res.status(405).json({ error: 'method not allowed' });
}
