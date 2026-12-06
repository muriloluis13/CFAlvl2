// Progress sync for the CFA L2 dashboard, stored in Upstash Redis (Vercel KV).
// GET  /api/progress  -> the stored document (or an empty one)
// POST /api/progress  -> merges the client's document into the stored one and returns the result
// The merge keeps, per item, the most recent change (timestamp "t"), so several devices
// can write without overwriting each other.

const KEY = 'cfa:progress';
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || `Upstash HTTP ${r.status}`);
  return j.result;
}

const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : 0);

function empty() {
  return { v: 1, ex: { a: {}, d: {}, last: null }, qt: {}, fc: {} };
}

function norm(doc) {
  const d = obj(doc), ex = obj(d.ex);
  return {
    v: 1,
    ex: { a: obj(ex.a), d: obj(ex.d), last: ex.last && typeof ex.last === 'object' ? ex.last : null },
    qt: obj(d.qt),
    fc: obj(d.fc),
  };
}

// Same rules as the client (syncMerge in index.html).
function merge(A, B) {
  A = norm(A); B = norm(B);
  const out = empty();
  for (const src of [A, B]) {
    for (const [id, t] of Object.entries(src.ex.d)) out.ex.d[id] = Math.max(num(out.ex.d[id]), num(t));
    for (const [id, r] of Object.entries(src.ex.a)) {
      if (!r || typeof r !== 'object') continue;
      const cur = out.ex.a[id];
      if (!cur || num(r.t) > num(cur.t)) out.ex.a[id] = r;
    }
    for (const [k, r] of Object.entries(src.qt)) {
      if (!r || typeof r !== 'object') continue;
      const cur = out.qt[k];
      if (!cur || num(r.t) > num(cur.t)) out.qt[k] = r;
    }
    for (const [k, r] of Object.entries(src.fc)) {
      if (!r || typeof r !== 'object') continue;
      const cur = out.fc[k];
      if (!cur || num(r.lastReview) > num(cur.lastReview)) out.fc[k] = r;
    }
    if (src.ex.last && (!out.ex.last || num(src.ex.last.t) > num(out.ex.last.t))) out.ex.last = src.ex.last;
  }
  for (const [id, t] of Object.entries(out.ex.d)) {
    if (out.ex.a[id] && num(out.ex.a[id].t) <= num(t)) delete out.ex.a[id];
  }
  return out;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(500).json({ error: 'Upstash env vars missing' });
  try {
    if (req.method === 'GET') {
      const raw = await redis(['GET', KEY]);
      return res.status(200).json(raw ? norm(JSON.parse(raw)) : empty());
    }
    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') body = JSON.parse(body || '{}');
      const raw = await redis(['GET', KEY]);
      const merged = merge(raw ? JSON.parse(raw) : empty(), body);
      merged.u = Date.now();
      await redis(['SET', KEY, JSON.stringify(merged)]);
      return res.status(200).json(merged);
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
};
