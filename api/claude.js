// api/claude.js — secure Anthropic API proxy
// The browser never sees ANTHROPIC_API_KEY. All AI calls go through here.
// Every request is checked for a valid session cookie first.

import { verifySession } from './auth.js';

const { ANTHROPIC_API_KEY } = process.env;

export default async function handler(req, res) {
  // ── Auth gate: reject unauthenticated requests ────────────────────────────
  const session = await verifySession(req);
  if (!session) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── Parse body ────────────────────────────────────────────────────────────
  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }

  // ── Safety: enforce model and cap max_tokens ──────────────────────────────
  const payload = {
    ...body,
    model: 'claude-sonnet-4-20250514',        // always use this model
    max_tokens: Math.min(body.max_tokens || 1000, 2000), // cap at 2000
  };

  // ── Proxy to Anthropic ────────────────────────────────────────────────────
  try {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'mcp-client-2025-04-04',
      },
      body: JSON.stringify(payload),
    });

    const data = await upstream.json();

    if (!upstream.ok) {
      console.error('Anthropic error:', data);
      return res.status(upstream.status).json({ error: data.error?.message || 'Upstream error' });
    }

    return res.status(200).json(data);
  } catch (err) {
    console.error('Proxy fetch error:', err);
    return res.status(502).json({ error: 'Failed to reach Anthropic API' });
  }
}
