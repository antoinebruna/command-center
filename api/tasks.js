import { createClient } from 'redis';
import { createClient as createAuthClient } from 'redis';

let _redis = null;

async function getRedis() {
  if (_redis) return _redis;
  _redis = createClient({ url: process.env.REDIS_URL });
  _redis.on('error', (e) => console.error('Redis error:', e));
  await _redis.connect();
  return _redis;
}

const TEAM_TASKS_KEY = 'tasks:team';
const TEAM_CATEGORIES_KEY = 'todos:team:categories';

function parseCookie(req) {
  const cookieHeader = req.headers.cookie || '';
  return Object.fromEntries(
    cookieHeader.split(';').map(c => {
      const [k, ...v] = c.trim().split('=');
      return [k.trim(), decodeURIComponent(v.join('='))];
    })
  );
}

function getSessionEmail(req) {
  const cookies = parseCookie(req);
  const token = cookies['dashboard_session'];
  if (!token) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return payload?.email?.toLowerCase() || null;
  } catch { return null; }
}

function isAdmin(email) {
  return email === 'antoine@capquest.io';
}

export default async function handler(req, res) {
  const userEmail = getSessionEmail(req);
  if (!userEmail) return res.status(401).json({ error: 'Unauthorized' });

  const redis = await getRedis();
  const url = new URL(req.url, `https://${req.headers.host}`);
  const action = url.searchParams.get('action');

  // ── GET team tasks for this user ──
  if (req.method === 'GET' && !action) {
    const raw = await redis.get(TEAM_TASKS_KEY);
    const allTasks = raw ? JSON.parse(raw) : [];
    // Return tasks where user is assignee or assigner
    const myTasks = allTasks.filter(t =>
      t.assignedTo?.toLowerCase() === userEmail ||
      t.assignedBy?.toLowerCase() === userEmail
    );
    return res.status(200).json({ tasks: myTasks });
  }

  // ── GET team categories ──
  if (req.method === 'GET' && action === 'categories') {
    const raw = await redis.get(TEAM_CATEGORIES_KEY);
    const data = raw ? JSON.parse(raw) : getDefaultTeamData();
    return res.status(200).json(data);
  }

  // ── POST save a team task ──
  if (req.method === 'POST' && action === 'save') {
    const { task } = req.body;
    if (!task || !task.id) return res.status(400).json({ error: 'Invalid task' });

    const raw = await redis.get(TEAM_TASKS_KEY);
    const allTasks = raw ? JSON.parse(raw) : [];

    const idx = allTasks.findIndex(t => t.id === task.id);
    if (idx >= 0) {
      allTasks[idx] = task;
    } else {
      allTasks.push(task);
    }

    await redis.set(TEAM_TASKS_KEY, JSON.stringify(allTasks));
    return res.status(200).json({ ok: true });
  }

  // ── POST toggle complete ──
  if (req.method === 'POST' && action === 'complete') {
    const { taskId, done } = req.body;
    const raw = await redis.get(TEAM_TASKS_KEY);
    const allTasks = raw ? JSON.parse(raw) : [];

    const task = allTasks.find(t => t.id === taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    // Only assignee can complete, assigner can also mark complete
    if (task.assignedTo !== userEmail && task.assignedBy !== userEmail) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    task.done = done;
    task.completedAt = done ? new Date().toISOString() : null;
    task.completedBy = done ? userEmail : null;

    await redis.set(TEAM_TASKS_KEY, JSON.stringify(allTasks));
    return res.status(200).json({ ok: true, task });
  }

  // ── POST delete a team task ──
  if (req.method === 'POST' && action === 'delete') {
    const { taskId } = req.body;
    const raw = await redis.get(TEAM_TASKS_KEY);
    let allTasks = raw ? JSON.parse(raw) : [];

    const task = allTasks.find(t => t.id === taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.assignedBy !== userEmail && !isAdmin(userEmail)) {
      return res.status(403).json({ error: 'Only the assigner can delete' });
    }

    allTasks = allTasks.filter(t => t.id !== taskId);
    await redis.set(TEAM_TASKS_KEY, JSON.stringify(allTasks));
    return res.status(200).json({ ok: true });
  }

  // ── POST save team categories (admin only) ──
  if (req.method === 'POST' && action === 'save-categories') {
    if (!isAdmin(userEmail)) return res.status(403).json({ error: 'Admin only' });
    const { categories, priorities } = req.body;
    await redis.set(TEAM_CATEGORIES_KEY, JSON.stringify({ categories, priorities }));
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

function getDefaultTeamData() {
  return {
    categories: [
      { id: 'tc1', name: 'Product',   color: '#6c63ff' },
      { id: 'tc2', name: 'Sales',      color: '#34d399' },
      { id: 'tc3', name: 'Marketing',  color: '#fbbf24' },
      { id: 'tc4', name: 'Onboarding', color: '#60a5fa' },
      { id: 'tc5', name: 'Development & QA',    color: '#f87171' },
    ],
    priorities: [
      { value: 'high', label: 'High', color: '#f87171', bg: 'rgba(248,113,113,0.15)' },
      { value: 'med',  label: 'Med',  color: '#fbbf24', bg: 'rgba(251,191,36,0.15)'  },
      { value: 'low',  label: 'Low',  color: '#34d399', bg: 'rgba(52,211,153,0.12)'  },
    ]
  };
}
