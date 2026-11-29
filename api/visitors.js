// api/visitors.js
// Visitor counter for the portfolio - Vercel serverless function.
// No npm packages: talks to Upstash Redis over its REST API with plain fetch.
//
//   POST /api/visitors  -> counts one page view, returns { views, visitors }
//   GET  /api/visitors  -> returns the current { views, visitors } without counting
//
// Storage keys live in one Redis database:
//   portfolio:views     counter of all page loads (INCR)
//   portfolio:visitors  approximate unique people (HyperLogLog, PFADD / PFCOUNT)

const crypto = require('node:crypto');

// Works with either naming: the Vercel Upstash integration and the Upstash console
// label the same two values differently.
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';

const VIEWS_KEY = 'portfolio:views';
const VISITORS_KEY = 'portfolio:visitors';

async function redisPipeline(commands) {
  const res = await fetch(`${REDIS_URL.replace(/\/+$/, '')}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Upstash returned HTTP ${res.status}`);
  const rows = await res.json();
  const failed = rows.find((row) => row && row.error);
  if (failed) throw new Error(String(failed.error));
  return rows.map((row) => (row ? row.result : null));
}

// One stable id per browser+network, so refreshes do not inflate the unique count.
function visitorId(req) {
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const ua = String(req.headers['user-agent'] || '');
  return crypto.createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 32);
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(body));
}

module.exports = async function handler(req, res) {
  if (!REDIS_URL || !REDIS_TOKEN) {
    return send(res, 500, { error: 'Counter storage is not configured' });
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'Method not allowed' });
  }

  const counting = req.method === 'POST';
  const commands = counting
    ? [['INCR', VIEWS_KEY], ['PFADD', VISITORS_KEY, visitorId(req)], ['PFCOUNT', VISITORS_KEY]]
    : [['GET', VIEWS_KEY], ['PFCOUNT', VISITORS_KEY]];

  try {
    const result = await redisPipeline(commands);
    const views = Number(result[0]) || 0;
    const visitors = Number(result[result.length - 1]) || 0;
    return send(res, 200, { views, visitors });
  } catch (err) {
    console.error('visitor counter failed:', err && err.message);
    return send(res, 502, { error: 'Counter storage unavailable' });
  }
};
