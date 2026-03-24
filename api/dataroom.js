import { createClient } from 'redis';
import { del } from '@vercel/blob';

let _redis = null;

async function getRedis() {
  if (_redis) return _redis;
  _redis = createClient({ url: process.env.REDIS_URL });
  _redis.on('error', (e) => console.error('Redis error:', e));
  await _redis.connect();
  return _redis;
}

const DATAROOM_KEY = 'dataroom:data';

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
  } catch { return null; }
}

function getDefaultData() {
  return {
    categories: [
      { id: 'dc1', name: 'Sales',               color: '#34d399', order: 0 },
      { id: 'dc2', name: 'Finance',              color: '#6c63ff', order: 1 },
      { id: 'dc3', name: 'Legal',                color: '#f87171', order: 2 },
      { id: 'dc4', name: 'Investor Materials',   color: '#fbbf24', order: 3 },
      { id: 'dc5', name: 'Google Sheets',        color: '#60a5fa', order: 4 },
    ],
    items: []
  };
}

export default async function handler(req, res) {
  const user = getSessionUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const redis = await getRedis();
  const url = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

  // ── GET — load all data ──
  if (req.method === 'GET' && !action) {
    const raw = await redis.get(DATAROOM_KEY);
    const data = raw ? JSON.parse(raw) : getDefaultData();
    return res.status(200).json(data);
  }

  // ── POST save-item — add or update an item ──
  if (req.method === 'POST' && action === 'save-item') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { item } = body;
    if (!item || !item.id) return res.status(400).json({ error: 'Invalid item' });

    const raw = await redis.get(DATAROOM_KEY);
    const data = raw ? JSON.parse(raw) : getDefaultData();

    const idx = data.items.findIndex(i => i.id === item.id);
    if (idx >= 0) {
      data.items[idx] = { ...data.items[idx], ...item, updatedAt: new Date().toISOString() };
    } else {
      data.items.unshift({ ...item, addedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    }

    await redis.set(DATAROOM_KEY, JSON.stringify(data));
    return res.status(200).json({ ok: true });
  }

  // ── POST delete-item — remove item and optionally delete blob ──
  if (req.method === 'POST' && action === 'delete-item') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { itemId } = body;
    if (!itemId) return res.status(400).json({ error: 'itemId required' });

    const raw = await redis.get(DATAROOM_KEY);
    const data = raw ? JSON.parse(raw) : getDefaultData();

    const item = data.items.find(i => i.id === itemId);
    if (!item) return res.status(404).json({ error: 'Item not found' });

    // Delete from Vercel Blob if it was an upload
    if (item.type === 'upload' && item.blobUrl) {
      try {
        await del(item.blobUrl);
      } catch (e) {
        console.error('Blob delete error:', e);
        // Continue anyway — remove from index regardless
      }
    }

    data.items = data.items.filter(i => i.id !== itemId);
    await redis.set(DATAROOM_KEY, JSON.stringify(data));
    return res.status(200).json({ ok: true });
  }

  // ── POST save-categories — update category list ──
  if (req.method === 'POST' && action === 'save-categories') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { categories } = body;
    if (!Array.isArray(categories)) return res.status(400).json({ error: 'Invalid categories' });

    const raw = await redis.get(DATAROOM_KEY);
    const data = raw ? JSON.parse(raw) : getDefaultData();
    data.categories = categories;

    await redis.set(DATAROOM_KEY, JSON.stringify(data));
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
