// api/excel.js — parses uploaded Excel files and extracts KPI data
// Uses SheetJS (xlsx) which is available as a CDN in the browser
// This endpoint receives base64-encoded file data and returns parsed metrics
import { verifySession } from './auth.js';

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });

  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });

  try {
    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body);

    const { data, filename } = body;
    if (!data) return res.status(400).json({ error: 'no file data provided' });

    // Dynamically import xlsx (SheetJS) — available as a CommonJS module
    const XLSX = await import('https://cdn.sheetjs.com/xlsx-0.20.1/package/xlsx.mjs').catch(() => null);

    if (!XLSX) {
      // Fallback: return the raw data for client-side parsing
      return res.status(200).json({
        success: true,
        clientSideParse: true,
        message: 'Parse this file client-side using SheetJS',
        data,
        filename,
      });
    }

    const workbook = XLSX.read(data, { type: 'base64' });
    const sheets = {};

    workbook.SheetNames.forEach(name => {
      const sheet = workbook.Sheets[name];
      sheets[name] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    });

    return res.status(200).json({ success: true, sheets, sheetNames: workbook.SheetNames });
  } catch (err) {
    console.error('Excel parse error:', err);
    // Tell the client to parse locally
    return res.status(200).json({ success: true, clientSideParse: true });
  }
}
