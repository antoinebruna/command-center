// api/gmail.js — fetches real Gmail data, sectioned by your custom inbox categories
import { verifySession } from './auth.js';

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });
  if (!session.access_token) return res.status(400).json({ error: 'no_google_token', message: 'Please sign out and sign in again to grant Gmail access.' });

  try {
    const sections = [
      { key: 'unread',  query: 'is:unread',       label: 'Unread' },
      { key: 'urgent',  query: 'has:green-check',  label: 'Urgent' },
      { key: 'reply',   query: 'has:yellow-star',  label: 'Need to Reply' },
      { key: 'invest',  query: 'has:yellow-bang',  label: 'Investments' },
      { key: 'clients', query: 'has:red-bang',     label: 'Clients' },
    ];

    const sectionResults = await Promise.all(sections.map(async (sec) => {
      const listRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=15&q=${encodeURIComponent(sec.query)}`,
        { headers: { Authorization: `Bearer ${session.access_token}` } }
      );
      if (!listRes.ok) return { ...sec, emails: [], count: 0 };
      const list = await listRes.json();
      const messageIds = (list.messages || []).slice(0, 10);

      const emails = await Promise.all(messageIds.map(async ({ id }) => {
        const msgRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
          { headers: { Authorization: `Bearer ${session.access_token}` } }
        );
        return msgRes.json();
      }));

      const parsed = emails.map(msg => parseMessage(msg));
      return { ...sec, emails: parsed, count: list.resultSizeEstimate || parsed.length };
    }));

    const unreadSection = sectionResults.find(s => s.key === 'unread');
    const unreadCount = unreadSection?.emails.length || 0;
    const flatEmails = unreadSection?.emails || [];

    return res.status(200).json({ sections: sectionResults, unreadCount, emails: flatEmails });
  } catch (err) {
    console.error('Gmail fetch error:', err);
    return res.status(500).json({ error: err.message });
  }
}

function parseMessage(msg) {
  const headers = msg.payload?.headers || [];
  const get = name => headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';

  const fromRaw = get('From');
  const fromMatch = fromRaw.match(/^"?([^"<]+)"?\s*<?([^>]*)>?$/);
  const fromName  = fromMatch ? fromMatch[1].trim() : fromRaw;
  const fromEmail = fromMatch ? fromMatch[2].trim() : fromRaw;

  const isUnread = (msg.labelIds || []).includes('UNREAD');

  const dateRaw = get('Date');
  const date = dateRaw ? new Date(dateRaw) : new Date(parseInt(msg.internalDate));
  const now = new Date();
  const isToday     = date.toDateString() === now.toDateString();
  const isYesterday = new Date(now - 86400000).toDateString() === date.toDateString();
  const timeStr = isToday
    ? date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : isYesterday ? 'Yesterday'
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  return {
    id:      msg.id,
    from:    fromName || fromEmail,
    email:   fromEmail,
    subject: get('Subject') || '(no subject)',
    preview: (msg.snippet || '').substring(0, 100),
    time:    timeStr,
    unread:  isUnread,
    tag:     'none',
  };
}
