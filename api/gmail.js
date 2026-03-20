// api/gmail.js — fetches real Gmail data using the stored OAuth token
import { verifySession } from './auth.js';

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });
  if (!session.access_token) return res.status(400).json({ error: 'no_google_token', message: 'Please sign out and sign in again to grant Gmail access.' });

  try {
    // Fetch message list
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

    // Fetch each message in parallel
    const messages = await Promise.all(messageIds.map(async ({ id }) => {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
        { headers: { Authorization: `Bearer ${session.access_token}` } }
      );
      return msgRes.json();
    }));

    // Parse each message into a clean object
    const emails = messages.map(msg => {
      const headers = msg.payload?.headers || [];
      const get = name => headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || '';

      const fromRaw = get('From');
      const fromMatch = fromRaw.match(/^"?([^"<]+)"?\s*<?([^>]*)>?$/);
      const fromName = fromMatch ? fromMatch[1].trim() : fromRaw;
      const fromEmail = fromMatch ? fromMatch[2].trim() : fromRaw;

      const isUnread = (msg.labelIds || []).includes('UNREAD');
      const snippet = msg.snippet || '';

      // Rough tag detection
      const subjectLower = (get('Subject') || '').toLowerCase();
      const fromLower = fromRaw.toLowerCase();
      let tag = 'none';
      if (subjectLower.includes('urgent') || subjectLower.includes('asap') || subjectLower.includes('action required')) tag = 'urgent';
      else if (subjectLower.includes('invest') || subjectLower.includes('board') || subjectLower.includes('fund') || subjectLower.includes('round')) tag = 'investor';
      else if (subjectLower.includes('proposal') || subjectLower.includes('contract') || subjectLower.includes('deal') || subjectLower.includes('client')) tag = 'client';

      // Format timestamp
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
        preview: snippet.substring(0, 100),
        time: timeStr,
        unread: isUnread,
        tag,
      };
    });

    const unreadCount = emails.filter(e => e.unread).length;
    return res.status(200).json({ emails, unreadCount });
  } catch (err) {
    console.error('Gmail fetch error:', err);
    return res.status(500).json({ error: err.message });
  }
}
