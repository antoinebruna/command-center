// api/calendar.js — fetches real Google Calendar events
import { verifySession } from './auth.js';

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });
  if (!session.access_token) return res.status(400).json({ error: 'no_google_token', message: 'Please sign out and sign in again to grant Calendar access.' });

  try {
    const now = new Date();
    const startDate = new Date(now);
    startDate.setDate(startDate.getDate() - 14); // 2 weeks back
    startDate.setHours(0, 0, 0, 0);
    const endDate = new Date(now);
    endDate.setDate(endDate.getDate() + 31); // ~1 month ahead
    const params = new URLSearchParams({
      timeMin: startDate.toISOString(),
      timeMax: endDate.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '100',
    });

    const calRes = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`,
      { headers: { Authorization: `Bearer ${session.access_token}` } }
    );

    if (!calRes.ok) {
      const err = await calRes.json();
      return res.status(calRes.status).json({ error: err.error?.message || 'Calendar API error' });
    }

    const data = await calRes.json();
    const todayStr = now.toDateString();

    const events = (data.items || []).map(event => {
      const start = event.start?.dateTime || event.start?.date;
      const end = event.end?.dateTime || event.end?.date;
      const startDate = new Date(start);
      const endDate = new Date(end);
      const isToday = startDate.toDateString() === todayStr;
      const isAllDay = !event.start?.dateTime;

      const durationMs = endDate - startDate;
      const durationMins = Math.round(durationMs / 60000);
      const durationStr = durationMins >= 60
        ? `${Math.floor(durationMins / 60)}h${durationMins % 60 ? ' ' + (durationMins % 60) + 'm' : ''}`
        : `${durationMins} min`;

      const timeStr = isAllDay ? 'All day'
        : startDate.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      const dateKey = `${startDate.getFullYear()}-${String(startDate.getMonth()+1).padStart(2,'0')}-${String(startDate.getDate()).padStart(2,'0')}`;
      const dayLabel = startDate.toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short' });

      const attendees = (event.attendees || []).filter(a => !a.self);
      const attendeeStr = attendees.length === 0 ? 'Just you'
        : attendees.length === 1 ? attendees[0].displayName || attendees[0].email
        : `${attendees.length + 1} people`;

      const location = event.location || (event.conferenceData ? 'Video call' : '');

      // Tag detection
      const titleLower = (event.summary || '').toLowerCase();
      let tag = 'meeting';
      if (titleLower.includes('call') || titleLower.includes('phone')) tag = 'call';
      else if (titleLower.includes('lunch') || titleLower.includes('dinner') || titleLower.includes('coffee')) tag = 'personal';
      else if (titleLower.includes('deadline') || titleLower.includes('due') || titleLower.includes('submit')) tag = 'deadline';

      const endTimeStr = isAllDay ? 'All day'
        : endDate.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

      return {
        id: event.id,
        title: event.summary || '(no title)',
        time: timeStr,
        endTime: endTimeStr,
        dateKey:  dateKey,
        dayLabel: dayLabel,
        duration: durationStr,
        attendees: attendeeStr,
        location,
        isToday,
        isAllDay,
        tag,
        meetLink: event.conferenceData?.entryPoints?.[0]?.uri || null,
      };
    });

    const todayStr2 = now.toDateString();
    const todayEvents = events.filter(e => e.isToday);
    const upcomingEvents = events.filter(e => !e.isToday && new Date(e.dateKey) >= new Date(todayStr2));
    const pastEvents = events.filter(e => !e.isToday && new Date(e.dateKey) < new Date(todayStr2));
    return res.status(200).json({ todayEvents, upcomingEvents, pastEvents, total: events.length });

  } catch (err) {
    console.error('Calendar fetch error:', err);
    return res.status(500).json({ error: err.message });
  }
}
