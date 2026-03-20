// api/hubspot.js — fetches real HubSpot CRM data
// Requires HUBSPOT_API_KEY environment variable
import { verifySession } from './auth.js';

const { HUBSPOT_API_KEY } = process.env;

const HS = (path) => `https://api.hubapi.com${path}`;
const hsHeaders = {
  'Authorization': `Bearer ${HUBSPOT_API_KEY}`,
  'Content-Type': 'application/json',
};

export default async function handler(req, res) {
  const session = await verifySession(req);
  if (!session) return res.status(401).json({ error: 'not authenticated' });

  if (!HUBSPOT_API_KEY) {
    return res.status(200).json({
      connected: false,
      message: 'Add HUBSPOT_API_KEY to your Vercel environment variables to connect HubSpot.',
    });
  }

  const url = new URL(req.url, `https://${req.headers.host}`);
  const resource = url.searchParams.get('resource') || 'overview';

  try {
    if (resource === 'overview') {
      // Fetch deals, contacts count, and recent activity in parallel
      const [dealsRes, contactsRes, ownersRes] = await Promise.all([
        fetch(HS('/crm/v3/objects/deals?limit=100&properties=dealname,amount,dealstage,closedate,pipeline,hs_probability&associations=contacts'), { headers: hsHeaders }),
        fetch(HS('/crm/v3/objects/contacts?limit=1&properties=email'), { headers: hsHeaders }),
        fetch(HS('/crm/v3/owners?limit=10'), { headers: hsHeaders }),
      ]);

      const [dealsData, contactsData] = await Promise.all([
        dealsRes.json(),
        contactsRes.json(),
      ]);

      if (!dealsRes.ok) {
        return res.status(dealsRes.status).json({ error: dealsData.message || 'HubSpot API error' });
      }

      const deals = (dealsData.results || []).map(d => ({
        id: d.id,
        name: d.properties.dealname || 'Unnamed deal',
        amount: parseFloat(d.properties.amount || 0),
        stage: d.properties.dealstage || 'unknown',
        probability: parseFloat(d.properties.hs_probability || 0),
        closeDate: d.properties.closedate,
      }));

      // Calculate pipeline metrics
      const wonDeals = deals.filter(d => d.stage === 'closedwon');
      const lostDeals = deals.filter(d => d.stage === 'closedlost');
      const openDeals = deals.filter(d => !['closedwon','closedlost'].includes(d.stage));

      const totalRevenue = wonDeals.reduce((s, d) => s + d.amount, 0);
      const pipelineValue = openDeals.reduce((s, d) => s + d.amount, 0);
      const avgDealSize = openDeals.length > 0
        ? openDeals.reduce((s, d) => s + d.amount, 0) / openDeals.length
        : 0;

      // Stage breakdown
      const stageMap = {};
      openDeals.forEach(d => {
        stageMap[d.stage] = stageMap[d.stage] || { count: 0, value: 0 };
        stageMap[d.stage].count++;
        stageMap[d.stage].value += d.amount;
      });

      // Top open deals by amount
      const topDeals = openDeals
        .sort((a, b) => b.amount - a.amount)
        .slice(0, 8)
        .map(d => ({
          ...d,
          amount: Math.round(d.amount),
        }));

      return res.status(200).json({
        connected: true,
        metrics: {
          totalRevenue: Math.round(totalRevenue),
          pipelineValue: Math.round(pipelineValue),
          openDealsCount: openDeals.length,
          wonDealsCount: wonDeals.length,
          lostDealsCount: lostDeals.length,
          avgDealSize: Math.round(avgDealSize),
          totalContacts: contactsData.total || 0,
        },
        stageBreakdown: stageMap,
        topDeals,
      });
    }

    if (resource === 'contacts') {
      const contactsRes = await fetch(
        HS('/crm/v3/objects/contacts?limit=20&properties=firstname,lastname,email,company,lifecyclestage,hs_lead_status&sorts=-createdate'),
        { headers: hsHeaders }
      );
      const data = await contactsRes.json();
      if (!contactsRes.ok) return res.status(contactsRes.status).json({ error: data.message });

      const contacts = (data.results || []).map(c => ({
        id: c.id,
        name: [c.properties.firstname, c.properties.lastname].filter(Boolean).join(' ') || 'Unknown',
        email: c.properties.email,
        company: c.properties.company,
        stage: c.properties.lifecyclestage,
      }));

      return res.status(200).json({ connected: true, contacts });
    }

    return res.status(400).json({ error: 'unknown resource' });
  } catch (err) {
    console.error('HubSpot error:', err);
    return res.status(500).json({ error: err.message });
  }
}
