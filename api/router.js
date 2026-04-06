import * as cookie from 'cookie';
import { jwtVerify } from 'jose';
import { createClient } from 'redis';
import { del } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';

// ═══════════════════════════════════════════════════════════════════════════════
// SHARED UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

const JWT_SECRET_KEY = new TextEncoder().encode(process.env.JWT_SECRET || 'change-me');
const ADMIN_EMAIL    = 'antoine@capquest.io';

// ── Session verification ──────────────────────────────────────────────────────
async function verifySession(req) {
  const cookies = cookie.parse(req.headers.cookie || '');
  const token = cookies['dashboard_session'];
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET_KEY);
    return payload;
  } catch { return null; }
}

// Light version used by endpoints that don't need full jose verify
function getSessionEmail(req) {
  const cookies = cookie.parse(req.headers.cookie || '');
  const token = cookies['dashboard_session'];
  if (!token) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return payload?.email?.toLowerCase() || null;
  } catch { return null; }
}

function isAdmin(email) {
  return email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();
}

// ── Redis singleton ───────────────────────────────────────────────────────────
let _redis = null;
async function getRedis() {
  if (_redis && _redis.isOpen) return _redis;
  _redis = createClient({ url: process.env.REDIS_URL || process.env.KV_URL });
  _redis.on('error', e => console.error('Redis error:', e));
  await _redis.connect();
  return _redis;
}

// ── Parse body helper ─────────────────────────────────────────────────────────
function parseBody(req) {
  return typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
}

// ═══════════════════════════════════════════════════════════════════════════════
// ROUTE HANDLERS
// ═══════════════════════════════════════════════════════════════════════════════

// ── /api/gmail ────────────────────────────────────────────────────────────────
async function handleGmail(req, res, session) {
  if (!session.access_token)
    return res.status(400).json({ error: 'no_google_token', message: 'Please sign out and sign in again to grant Gmail access.' });

  const listRes = await fetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=20&q=in:inbox',
    { headers: { Authorization: `Bearer ${session.access_token}` } }
  );
  if (!listRes.ok) {
    const err = await listRes.json();
    return res.status(listRes.status).json({ error: err.error?.message || 'Gmail API error' });
  }
  const list = await listRes.json();
  const messageIds = (list.messages || []).slice(0, 15);

  const messages = await Promise.all(messageIds.map(async ({ id }) => {
    const msgRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
      { headers: { Authorization: `Bearer ${session.access_token}` } }
    );
    return msgRes.json();
  }));

  const emails = messages.map(msg => {
    const headers = msg.payload?.headers || [];
    const get = name => headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';
    const fromRaw = get('From');
    const fromMatch = fromRaw.match(/^"?([^"<]+)"?\s*<?([^>]*)>?$/);
    const fromName  = fromMatch ? fromMatch[1].trim() : fromRaw;
    const fromEmail = fromMatch ? fromMatch[2].trim() : fromRaw;
    const isUnread = (msg.labelIds || []).includes('UNREAD');
    const subjectLower = (get('Subject') || '').toLowerCase();
    let tag = 'none';
    if (subjectLower.includes('urgent') || subjectLower.includes('asap') || subjectLower.includes('action required')) tag = 'urgent';
    else if (subjectLower.includes('invest') || subjectLower.includes('board') || subjectLower.includes('fund') || subjectLower.includes('round')) tag = 'investor';
    else if (subjectLower.includes('proposal') || subjectLower.includes('contract') || subjectLower.includes('deal') || subjectLower.includes('client')) tag = 'client';
    const dateRaw = get('Date');
    const date = dateRaw ? new Date(dateRaw) : new Date(parseInt(msg.internalDate));
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    const isYesterday = new Date(now - 86400000).toDateString() === date.toDateString();
    const timeStr = isToday
      ? date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
      : isYesterday ? 'Yesterday'
      : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    return {
      id: msg.id,
      from: fromName || fromEmail,
      email: fromEmail,
      subject: get('Subject') || '(no subject)',
      preview: (msg.snippet || '').substring(0, 100),
      time: timeStr,
      unread: isUnread,
      tag,
    };
  });

  const unreadCount = emails.filter(e => e.unread).length;
  return res.status(200).json({ emails, unreadCount, total: emails.length });
}

// ── /api/calendar ─────────────────────────────────────────────────────────────
async function handleCalendar(req, res, session) {
  if (!session.access_token)
    return res.status(400).json({ error: 'no_google_token', message: 'Please sign out and sign in again to grant Calendar access.' });

  const now = new Date();
  const startDate = new Date(now); startDate.setDate(startDate.getDate() - 14); startDate.setHours(0,0,0,0);
  const endDate = new Date(now); endDate.setDate(endDate.getDate() + 31);
  const params = new URLSearchParams({ timeMin: startDate.toISOString(), timeMax: endDate.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '100' });

  const calRes = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
  if (!calRes.ok) {
    const err = await calRes.json();
    return res.status(calRes.status).json({ error: err.error?.message || 'Calendar API error' });
  }

  const data = await calRes.json();
  const todayStr = now.toDateString();

  const events = (data.items || []).map(event => {
    const start = event.start?.dateTime || event.start?.date;
    const end = event.end?.dateTime || event.end?.date;
    const startDt = new Date(start);
    const endDt = new Date(end);
    const isAllDay = !event.start?.dateTime;
    const durationMins = Math.round((endDt - startDt) / 60000);
    const durationStr = durationMins >= 60
      ? `${Math.floor(durationMins/60)}h${durationMins%60 ? ' '+durationMins%60+'m' : ''}`
      : `${durationMins} min`;
    const eventTz = event.start?.timeZone || event.end?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const timeStr = isAllDay ? 'All day' : startDt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: eventTz });
    const endTimeStr = isAllDay ? '' : endDt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: eventTz });
    const dateKey = `${startDt.getFullYear()}-${String(startDt.getMonth()+1).padStart(2,'0')}-${String(startDt.getDate()).padStart(2,'0')}`;
    const dayLabel = startDt.toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short' });
    const attendees = (event.attendees || []).filter(a => !a.self);
    const attendeeStr = attendees.length === 0 ? 'Just you' : attendees.length === 1 ? attendees[0].displayName || attendees[0].email : `${attendees.length + 1} people`;
    const meetLink = event.conferenceData?.entryPoints?.find(e => e.entryPointType === 'video')?.uri || '';
    let tag = 'meeting';
    const titleLower = (event.summary || '').toLowerCase();
    if (titleLower.includes('call') || titleLower.includes('phone')) tag = 'call';
    else if (titleLower.includes('birthday') || titleLower.includes('personal')) tag = 'personal';
    else if (titleLower.includes('deadline') || titleLower.includes('due')) tag = 'deadline';
    return { id: event.id, title: event.summary || 'Untitled', time: timeStr, endTime: endTimeStr, duration: durationStr, attendees: attendeeStr, location: event.location || '', meetLink, tag, dateKey, dayLabel, isToday: startDt.toDateString() === todayStr };
  });

  const todayEvents    = events.filter(e => e.isToday);
  const upcomingEvents = events.filter(e => new Date(e.dateKey) > now && !e.isToday);
  const pastEvents     = events.filter(e => new Date(e.dateKey) < now && !e.isToday);

  return res.status(200).json({ todayEvents, upcomingEvents, pastEvents, total: events.length });
}

// ── /api/todos ────────────────────────────────────────────────────────────────
async function handleTodos(req, res, userEmail) {
  const redis = await getRedis();
  const key = `todos:${userEmail}`;

  if (req.method === 'GET') {
    const raw = await redis.get(key);
    return res.status(200).json(raw ? JSON.parse(raw) : { tasks: [], categories: [], priorities: [] });
  }
  if (req.method === 'POST') {
    const { tasks, categories, priorities } = parseBody(req);
    if (!Array.isArray(tasks) || !Array.isArray(categories) || !Array.isArray(priorities))
      return res.status(400).json({ error: 'Invalid payload' });
    await redis.set(key, JSON.stringify({ tasks, categories, priorities }));
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}

// ── /api/lincal ───────────────────────────────────────────────────────────────
async function handleLincal(req, res) {
  const redis = await getRedis();
  const key = 'lincal:posts';

  if (req.method === 'GET') {
    const raw = await redis.get(key);
    return res.status(200).json(raw ? JSON.parse(raw) : { posts: [] });
  }
  if (req.method === 'POST') {
    const { posts } = parseBody(req);
    if (!Array.isArray(posts)) return res.status(400).json({ error: 'posts must be array' });
    await redis.set(key, JSON.stringify({ posts }));
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}

// ── /api/li-drafts ────────────────────────────────────────────────────────────
async function handleLiDrafts(req, res, userEmail) {
  const redis = await getRedis();
  const key = `li-drafts:${userEmail}`;

  if (req.method === 'GET') {
    const raw = await redis.get(key);
    return res.status(200).json(raw ? JSON.parse(raw) : { drafts: [], published: [] });
  }
  if (req.method === 'POST') {
    const { drafts, published } = parseBody(req);
    await redis.set(key, JSON.stringify({ drafts: drafts || [], published: published || [] }));
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}

// ── /api/tasks ────────────────────────────────────────────────────────────────
const TEAM_TASKS_KEY      = 'tasks:team';
const TEAM_CATEGORIES_KEY = 'todos:team:categories';

function getDefaultTeamData() {
  return {
    categories: [
      { id: 'tc1', name: 'Product',        color: '#6c63ff' },
      { id: 'tc2', name: 'Sales',          color: '#34d399' },
      { id: 'tc3', name: 'Marketing',      color: '#fbbf24' },
      { id: 'tc4', name: 'Onboarding',     color: '#60a5fa' },
      { id: 'tc5', name: 'Development & QA', color: '#f87171' },
    ],
    priorities: [
      { value: 'high', label: 'High', color: '#f87171', bg: 'rgba(248,113,113,0.15)' },
      { value: 'med',  label: 'Med',  color: '#fbbf24', bg: 'rgba(251,191,36,0.15)'  },
      { value: 'low',  label: 'Low',  color: '#34d399', bg: 'rgba(52,211,153,0.12)'  },
    ],
  };
}

async function handleTasks(req, res, userEmail, url) {
  const redis = await getRedis();
  const action = url.searchParams.get('action');

  if (req.method === 'GET' && !action) {
    const raw = await redis.get(TEAM_TASKS_KEY);
    const all = raw ? JSON.parse(raw) : [];
    const mine = all.filter(t => t.assignedTo?.toLowerCase() === userEmail || t.assignedBy?.toLowerCase() === userEmail);
    return res.status(200).json({ tasks: mine });
  }
  if (req.method === 'GET' && action === 'categories') {
    const raw = await redis.get(TEAM_CATEGORIES_KEY);
    return res.status(200).json(raw ? JSON.parse(raw) : getDefaultTeamData());
  }
  if (req.method === 'POST' && action === 'save') {
    const { task } = parseBody(req);
    if (!task?.id) return res.status(400).json({ error: 'Invalid task' });
    const raw = await redis.get(TEAM_TASKS_KEY);
    const all = raw ? JSON.parse(raw) : [];
    const idx = all.findIndex(t => t.id === task.id);
    if (idx >= 0) all[idx] = task; else all.push(task);
    await redis.set(TEAM_TASKS_KEY, JSON.stringify(all));
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'POST' && action === 'complete') {
    const { taskId, done } = parseBody(req);
    const raw = await redis.get(TEAM_TASKS_KEY);
    const all = raw ? JSON.parse(raw) : [];
    const task = all.find(t => t.id === taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.assignedTo !== userEmail && task.assignedBy !== userEmail) return res.status(403).json({ error: 'Forbidden' });
    task.done = done;
    task.completedAt = done ? new Date().toISOString() : null;
    task.completedBy = done ? userEmail : null;
    await redis.set(TEAM_TASKS_KEY, JSON.stringify(all));
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'POST' && action === 'delete') {
    const { taskId } = parseBody(req);
    const raw = await redis.get(TEAM_TASKS_KEY);
    let all = raw ? JSON.parse(raw) : [];
    const task = all.find(t => t.id === taskId);
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.assignedBy !== userEmail && !isAdmin(userEmail)) return res.status(403).json({ error: 'Only assigner can delete' });
    all = all.filter(t => t.id !== taskId);
    await redis.set(TEAM_TASKS_KEY, JSON.stringify(all));
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'POST' && action === 'save-categories') {
    if (!isAdmin(userEmail)) return res.status(403).json({ error: 'Admin only' });
    const { categories, priorities } = parseBody(req);
    await redis.set(TEAM_CATEGORIES_KEY, JSON.stringify({ categories, priorities }));
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}

// ── /api/users ────────────────────────────────────────────────────────────────
const USERS_KV_KEY = 'users_store';

function adminEntry() {
  return { email: ADMIN_EMAIL.toLowerCase(), name: 'Antoine', role: 'admin', status: 'active', grantedAt: new Date().toISOString(), grantedBy: 'system', lastSeen: null };
}

async function getUsersStore(redis) {
  try {
    const raw = await redis.get(USERS_KV_KEY);
    if (raw) {
      const store = JSON.parse(raw);
      if (!store[ADMIN_EMAIL.toLowerCase()]) {
        store[ADMIN_EMAIL.toLowerCase()] = adminEntry();
        await redis.set(USERS_KV_KEY, JSON.stringify(store));
      }
      return store;
    }
  } catch {}
  const seed = { [ADMIN_EMAIL.toLowerCase()]: adminEntry() };
  await redis.set(USERS_KV_KEY, JSON.stringify(seed)).catch(() => {});
  return seed;
}

async function handleUsers(req, res, session, url) {
  const redis = await getRedis();
  const action = url.searchParams.get('action');
  const userEmail = session.email.toLowerCase();

  // Update last seen
  try {
    const store = await getUsersStore(redis);
    if (store[userEmail]) {
      store[userEmail].lastSeen = new Date().toISOString();
      await redis.set(USERS_KV_KEY, JSON.stringify(store));
    }
  } catch {}

  if (req.method === 'GET' && action === 'me') {
    const store = await getUsersStore(redis);
    const user = store[userEmail];
    return res.status(200).json({
      email: session.email,
      name: session.name,
      picture: session.picture,
      role: isAdmin(session.email) ? 'admin' : (user?.role || 'member'),
      status: user?.status || 'active',
    });
  }

  // Directory — any logged-in user can fetch the list of names/emails for dropdowns
  if (req.method === 'GET' && action === 'directory') {
    const store = await getUsersStore(redis);
    const users = Object.values(store).filter(u => u.status === 'active').map(u => ({ email: u.email, name: u.name }));
    return res.status(200).json({ users });
  }

  if (req.method === 'GET' && !action) {
    if (!isAdmin(userEmail)) return res.status(403).json({ error: 'forbidden' });
    const store = await getUsersStore(redis);
    return res.status(200).json({ users: Object.values(store) });
  }

  if (req.method === 'POST' && action === 'grant') {
    if (!isAdmin(userEmail)) return res.status(403).json({ error: 'forbidden' });
    const { email, name, role } = parseBody(req);
    if (!email?.includes('@')) return res.status(400).json({ error: 'invalid email' });
    const store = await getUsersStore(redis);
    const key = email.toLowerCase();
    store[key] = { email: key, name: name || key.split('@')[0], role: isAdmin(key) ? 'admin' : (role || 'member'), status: 'active', grantedAt: new Date().toISOString(), grantedBy: userEmail, lastSeen: store[key]?.lastSeen || null };
    await redis.set(USERS_KV_KEY, JSON.stringify(store));
    return res.status(200).json({ success: true, user: store[key] });
  }

  if (req.method === 'POST' && action === 'revoke') {
    if (!isAdmin(userEmail)) return res.status(403).json({ error: 'forbidden' });
    const { email } = parseBody(req);
    const store = await getUsersStore(redis);
    const key = email?.toLowerCase();
    if (!store[key]) return res.status(404).json({ error: 'user not found' });
    if (isAdmin(key)) return res.status(400).json({ error: 'cannot revoke admin' });
    store[key].status = 'revoked';
    await redis.set(USERS_KV_KEY, JSON.stringify(store));
    return res.status(200).json({ success: true });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

// ── /api/hubspot ──────────────────────────────────────────────────────────────
async function handleHubspot(req, res) {
  const { HUBSPOT_API_KEY } = process.env;
  if (!HUBSPOT_API_KEY) return res.status(200).json({ connected: false, message: 'Add HUBSPOT_API_KEY to your Vercel environment variables to connect HubSpot.' });

  const hsHeaders = { Authorization: `Bearer ${HUBSPOT_API_KEY}`, 'Content-Type': 'application/json' };
  try {
    const dealsRes = await fetch('https://api.hubapi.com/crm/v3/objects/deals?limit=100&properties=dealname,amount,dealstage,closedate,pipeline,hs_probability', { headers: hsHeaders });
    const dealsData = await dealsRes.json();
    if (!dealsRes.ok) return res.status(dealsRes.status).json({ error: dealsData.message || 'HubSpot API error' });

    const deals = (dealsData.results || []).map(d => ({
      id: d.id, name: d.properties.dealname || 'Unnamed deal',
      amount: parseFloat(d.properties.amount || 0),
      stage: d.properties.dealstage || 'unknown',
      probability: parseFloat(d.properties.hs_probability || 0),
      closeDate: d.properties.closedate,
    }));
    const wonDeals  = deals.filter(d => d.stage === 'closedwon');
    const openDeals = deals.filter(d => !['closedwon','closedlost'].includes(d.stage));
    const totalRevenue  = wonDeals.reduce((s, d) => s + d.amount, 0);
    const pipelineValue = openDeals.reduce((s, d) => s + d.amount, 0);
    const avgDealSize   = openDeals.length > 0 ? pipelineValue / openDeals.length : 0;
    const topDeals = openDeals.sort((a,b) => b.amount - a.amount).slice(0, 5);
    return res.status(200).json({ connected: true, metrics: { totalRevenue, pipelineValue, avgDealSize, wonDealsCount: wonDeals.length, openDealsCount: openDeals.length }, topDeals });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

// ── /api/dataroom ─────────────────────────────────────────────────────────────
const DATAROOM_KEY = 'dataroom:data';

function dataroomDefaults() {
  return {
    categories: [
      { id: 'dc1', name: 'Sales',             color: '#34d399', order: 0 },
      { id: 'dc2', name: 'Finance',            color: '#6c63ff', order: 1 },
      { id: 'dc3', name: 'Legal',              color: '#f87171', order: 2 },
      { id: 'dc4', name: 'Investor Materials', color: '#fbbf24', order: 3 },
      { id: 'dc5', name: 'Google Sheets',      color: '#60a5fa', order: 4 },
    ],
    items: [],
  };
}

async function handleDataroom(req, res, userEmail, url) {
  const redis  = await getRedis();
  const action = url.searchParams.get('action');

  if (req.method === 'GET' && !action) {
    const raw = await redis.get(DATAROOM_KEY);
    return res.status(200).json(raw ? JSON.parse(raw) : dataroomDefaults());
  }
  if (req.method === 'POST' && action === 'save-item') {
    const { item } = parseBody(req);
    if (!item?.id) return res.status(400).json({ error: 'Invalid item' });
    const raw = await redis.get(DATAROOM_KEY);
    const data = raw ? JSON.parse(raw) : dataroomDefaults();
    const idx = data.items.findIndex(i => i.id === item.id);
    if (idx >= 0) data.items[idx] = { ...data.items[idx], ...item, updatedAt: new Date().toISOString() };
    else data.items.unshift({ ...item, addedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    await redis.set(DATAROOM_KEY, JSON.stringify(data));
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'POST' && action === 'delete-item') {
    const { itemId } = parseBody(req);
    const raw = await redis.get(DATAROOM_KEY);
    const data = raw ? JSON.parse(raw) : dataroomDefaults();
    const item = data.items.find(i => i.id === itemId);
    if (!item) return res.status(404).json({ error: 'Item not found' });
    if (item.type === 'upload' && item.blobUrl) {
      try { const { del: _del } = await import('@vercel/blob'); await _del(item.blobUrl); } catch {}
    }
    data.items = data.items.filter(i => i.id !== itemId);
    await redis.set(DATAROOM_KEY, JSON.stringify(data));
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'POST' && action === 'save-categories') {
    const { categories } = parseBody(req);
    if (!Array.isArray(categories)) return res.status(400).json({ error: 'Invalid categories' });
    const raw = await redis.get(DATAROOM_KEY);
    const data = raw ? JSON.parse(raw) : dataroomDefaults();
    data.categories = categories;
    await redis.set(DATAROOM_KEY, JSON.stringify(data));
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}

// ── /api/dataroom-upload ──────────────────────────────────────────────────────
async function handleDataroomUpload(req, res, userEmail) {
  try {
    const { handleUpload } = await import('@vercel/blob/client');
    const body = parseBody(req);
    const jsonResponse = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: ['application/pdf','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/csv','image/png','image/jpeg'],
        maximumSizeInBytes: 25 * 1024 * 1024,
        tokenPayload: JSON.stringify({ userEmail }),
      }),
      onUploadCompleted: async ({ blob }) => { console.log('Upload completed:', blob.url); },
    });
    return res.status(200).json(jsonResponse);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
}

// ── /api/excel ────────────────────────────────────────────────────────────────
async function handleExcel(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });
  const { data, filename } = parseBody(req);
  if (!data) return res.status(400).json({ error: 'no file data provided' });
  // SheetJS is not reliably available server-side in Vercel edge runtime.
  // Tell the client to parse locally using the XLSX library already loaded in the browser.
  return res.status(200).json({ success: true, clientSideParse: true, data, filename });
}

// ── /api/investor-reports ─────────────────────────────────────────────────────
const IR_KEY = 'investor-reports:data';
async function handleInvestorReports(req, res, userEmail) {
  const redis = await getRedis();

  // ── Short link load — public, no auth required ──
  // GET /api/investor-reports?action=load&r=SHORTID
  if (req.method === 'GET' && req.query?.action === 'load' && req.query?.r) {
    const raw = await redis.get('ir-share:' + req.query.r);
    if (!raw) return res.status(404).json({ error: 'Report not found' });
    return res.status(200).json({ payload: JSON.parse(raw) });
  }

  // All other operations require admin
  if (userEmail !== ADMIN_EMAIL.toLowerCase())
    return res.status(403).json({ error: 'Access restricted' });

  if (req.method === 'GET') {
    const raw = await redis.get(IR_KEY);
    return res.status(200).json(raw ? JSON.parse(raw) : { draft: null, archive: [] });
  }

  if (req.method === 'POST') {
    const body = parseBody(req);

    // ── Short link save ──
    // POST /api/investor-reports?action=share
    if (req.query?.action === 'share') {
      const id = body.id || Math.random().toString(36).slice(2, 8);
      await redis.set('ir-share:' + id, JSON.stringify(body.payload));
      return res.status(200).json({ id });
    }
    
    // ── Standard draft/archive save ──
    const raw  = await redis.get(IR_KEY);
    const existing = raw ? JSON.parse(raw) : { draft: null, archive: [] };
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

// ── /api/claude ───────────────────────────────────────────────────────────────
async function handleClaude(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const body = parseBody(req);
  const payload = { ...body, model: 'claude-sonnet-4-20250514', max_tokens: Math.min(body.max_tokens || 1000, 2000) };
  try {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'mcp-client-2025-04-04' },
      body: JSON.stringify(payload),
    });
    const data = await upstream.json();
    if (!upstream.ok) return res.status(upstream.status).json({ error: data.error?.message || 'Upstream error' });
    return res.status(200).json(data);
  } catch (err) {
    return res.status(502).json({ error: 'Failed to reach Anthropic API' });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN ROUTER
// ═══════════════════════════════════════════════════════════════════════════════

export default async function handler(req, res) {
  // Parse URL to determine which sub-route we're handling
  const url    = new URL(req.url, `https://${req.headers.host}`);
  const path   = url.pathname;
  const route  = path.replace(/^\/api\//, '').split('/')[0];

  // ── Public route: short link load — no session required ──
  if (route === 'investor-reports' && req.method === 'GET' && url.searchParams.get('action') === 'load' && url.searchParams.get('r')) {
    try {
      const redis = await getRedis();
      const raw = await redis.get('ir-share:' + url.searchParams.get('r'));
      if (!raw) return res.status(404).json({ error: 'Report not found' });
      return res.status(200).json({ payload: JSON.parse(raw) });
    } catch(e) {
      return res.status(500).json({ error: 'Failed to load report' });
    }
  }

  // Verify session for all other routes
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });

  const userEmail = session.email?.toLowerCase();

  try {
    switch (route) {
      case 'excel':             return await handleExcel(req, res);
      case 'gmail':             return await handleGmail(req, res, session);
      case 'calendar':          return await handleCalendar(req, res, session);
      case 'todos':             return await handleTodos(req, res, userEmail);
      case 'lincal':            return await handleLincal(req, res);
      case 'li-drafts':         return await handleLiDrafts(req, res, userEmail);
      case 'tasks':             return await handleTasks(req, res, userEmail, url);
      case 'users':             return await handleUsers(req, res, session, url);
      case 'hubspot':           return await handleHubspot(req, res);
      case 'dataroom':          return await handleDataroom(req, res, userEmail, url);
      case 'dataroom-upload':   return await handleDataroomUpload(req, res, userEmail);
      case 'investor-reports':  return await handleInvestorReports(req, res, userEmail);
      case 'claude':            return await handleClaude(req, res);
      default:
        return res.status(404).json({ error: `Unknown route: ${route}` });
    }
  } catch (err) {
    console.error(`Router error on ${route}:`, err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
