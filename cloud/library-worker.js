// The VIQCAD community library: a Cloudflare Worker on viqcad.com/api/* with one D1 database (binding: DB) and one
// secret (ADMIN_KEY, 24 characters or more). Self-contained on purpose: it can be pasted into Cloudflare's own editor.
//
// What it keeps: the model, a picture, a title, a category, an optional note and a made-up nickname. No names, emails,
// accounts or cookies. To stop floods it counts requests per visitor for the rest of the day, under a one-way code that
// changes daily and is deleted the next day; addresses themselves are never stored.
// Nothing anyone sends is public until the owner approves it at viqcad.com/review.

export const CATS = ['drivetrain', 'lift', 'arm', 'claw', 'intake', 'gears', 'sensor', 'other'];
export const MAX = { title: 60, about: 280, nick: 32, code: 400_000, json: 4_000_000, thumb: 140_000, parts: 600, waiting: 400 };
const PER_DAY = { share: 6, like: 60, report: 10, admin: 20 };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS models (id TEXT PRIMARY KEY, state TEXT NOT NULL, title TEXT NOT NULL, cat TEXT NOT NULL, about TEXT NOT NULL, nick TEXT NOT NULL,
    parts INTEGER NOT NULL, at INTEGER NOT NULL, likes INTEGER NOT NULL DEFAULT 0, opens INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0, remix TEXT, code TEXT NOT NULL, thumb TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS models_new ON models (state, at)',
  'CREATE TABLE IF NOT EXISTS tally (who TEXT NOT NULL, what TEXT NOT NULL, day INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (who, what, day))',
];
const HEAD = { 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEAD, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
class Refuse extends Error { constructor(status, message) { super(message); this.status = status; } }
const refuse = (status, message) => { throw new Refuse(status, message); };

let ready = null;
const prepare = (db) => (ready ||= db.batch(SCHEMA.map((s) => db.prepare(s))).catch((e) => { ready = null; throw e; }));

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha = (s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
const today = () => Math.floor(Date.now() / 86400000);
/** Count one more `what` for this visitor today; refuse past the limit. */
async function count(request, env, what, about = '') {
  const day = today(), who = hex(await sha(`${env.ADMIN_KEY}|${day}|${request.headers.get('cf-connecting-ip') || 'local'}|${about}`)).slice(0, 32);
  const row = await env.DB.prepare('INSERT INTO tally (who, what, day, n) VALUES (?, ?, ?, 1) ON CONFLICT (who, what, day) DO UPDATE SET n = n + 1 RETURNING n').bind(who, what, day).first();
  if (row.n === 1) await env.DB.prepare('DELETE FROM tally WHERE day < ?').bind(day).run();
  return row.n;
}
const limit = async (request, env, what) => { if (await count(request, env, what) > PER_DAY[what]) refuse(429, 'That’s enough for today. Try again tomorrow.'); };

// ---------------------------------------------------------------- checking what people send
const line = (s, max, what, need = true) => {
  const t = String(s ?? '').normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim();
  if (need && !t) refuse(400, `It needs ${what}.`);
  if ([...t].length > max) refuse(400, `Keep ${what} under ${max} letters.`);
  if (/https?:|www\.|\S@\S|\d{3}[\s.-]?\d{3}[\s.-]?\d{4}/i.test(t)) refuse(400, 'Leave out links, email addresses and phone numbers.');
  return t;
};
async function unpack(code) {
  if (typeof code !== 'string' || code.length > MAX.code || !/^IQCAD1:[A-Za-z0-9_-]+$/.test(code)) refuse(400, 'That model didn’t arrive in one piece.');
  let raw; try { raw = Uint8Array.from(atob(code.slice(7).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)); } catch { refuse(400, 'That model didn’t arrive in one piece.'); }
  const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), bits = []; let size = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > MAX.json) { await reader.cancel(); refuse(413, 'That model is too big for the library.'); } bits.push(value); } } catch (e) { if (e instanceof Refuse) throw e; refuse(400, 'That model didn’t arrive in one piece.'); }
  try { return JSON.parse(await new Blob(bits).text()); } catch { return refuse(400, 'That model didn’t arrive in one piece.'); }
}
/** Only parts, modules, rubber bands and (if the sender chose it) the program may be in a shared model. */
export function checkModel(d) {
  const bad = (why) => refuse(400, 'The library can’t take that model: ' + why);
  if (!d || typeof d !== 'object' || !Array.isArray(d.parts)) bad('there are no parts in it.');
  const known = new Set(['format', 'version', 'name', 'meta', 'parts', 'folders', 'bands', 'comments', 'code']);
  for (const k of Object.keys(d)) if (!known.has(k)) bad('it holds something other than a robot.');
  if ((d.comments || []).length || d.versions) bad('take the notes and old versions out first.');
  if (d.parts.length < 2) bad('it needs at least two parts.');
  if (d.parts.length > MAX.parts) bad(`it has ${d.parts.length} parts, and ${MAX.parts} is the most. Share one mechanism at a time.`);
  const id = /^[\w.:-]{1,64}$/, seen = new Set();
  for (const p of d.parts) {
    if (!p || !id.test(p.uid) || seen.has(p.uid) || !id.test(p.type)) bad('a part in it is damaged.');
    seen.add(p.uid);
    if (!Array.isArray(p.m) || p.m.length !== 16 || !p.m.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e5)) bad('a part in it is damaged.');
  }
  if (!Array.isArray(d.folders ?? []) || !Array.isArray(d.bands ?? []) || (d.folders || []).length > 200 || (d.bands || []).length > 60) bad('it is damaged.');
  return d.parts.length;
}
function checkThumb(t) {
  if (typeof t !== 'string' || t.length > MAX.thumb) refuse(400, 'The picture is missing or too big.');
  const m = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(t); if (!m) refuse(400, 'The picture is missing or damaged.');
  const b = atob(m[2].slice(0, 24)), kind = b.startsWith('RIFF') && b.slice(8, 12) === 'WEBP' ? 'webp' : b.startsWith('\xff\xd8\xff') ? 'jpeg' : b.startsWith('\x89PNG') ? 'png' : '';
  if (kind !== m[1]) refuse(400, 'The picture is missing or damaged.');
  return t;
}

// ---------------------------------------------------------------- what the library shows
const CARD = 'id, title, cat, about, nick, parts, at, likes, opens, remix';
async function list(url, env) {
  const cat = url.searchParams.get('cat'), sort = { liked: 'likes DESC, at DESC', opened: 'opens DESC, at DESC' }[url.searchParams.get('sort')] || 'at DESC';
  const q = (url.searchParams.get('q') || '').trim().slice(0, 40), page = Math.min(200, Math.max(0, parseInt(url.searchParams.get('page'), 10) || 0)), size = 24;
  const where = ["state = 'on'"], bind = [];
  if (CATS.includes(cat)) { where.push('cat = ?'); bind.push(cat); }
  if (q) { where.push("(title LIKE ? ESCAPE '\\' OR about LIKE ? ESCAPE '\\')"); const s = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'; bind.push(s, s); }
  const { results } = await env.DB.prepare(`SELECT ${CARD} FROM models WHERE ${where.join(' AND ')} ORDER BY ${sort} LIMIT ${size + 1} OFFSET ${page * size}`).bind(...bind).all();
  return json({ models: results.slice(0, size), more: results.length > size }, 200, { 'cache-control': 'public, max-age=30' });
}
async function picture(id, env, any) {
  const m = await env.DB.prepare(`SELECT thumb FROM models WHERE id = ?${any ? '' : " AND state = 'on'"}`).bind(id).first(); if (!m) refuse(404, 'That model isn’t in the library.');
  const [, kind, b64] = /^data:(image\/\w+);base64,(.*)$/.exec(m.thumb);
  return new Response(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { headers: { ...HEAD, 'content-type': kind, 'cache-control': any ? 'no-store' : 'public, max-age=86400', 'content-security-policy': "default-src 'none'" } });
}
async function body(request) {
  if (+(request.headers.get('content-length') || 0) > MAX.code + MAX.thumb + 4000) refuse(413, 'That model is too big for the library.');
  const t = await request.text(); if (t.length > MAX.code + MAX.thumb + 4000) refuse(413, 'That model is too big for the library.');
  try { const b = JSON.parse(t); if (b && typeof b === 'object') return b; } catch { /* below */ } return refuse(400, 'That didn’t arrive in one piece.');
}
async function share(request, env) {
  const b = await body(request); await limit(request, env, 'share');
  const title = line(b.title, MAX.title, 'a title'), about = line(b.about, MAX.about, 'the note', false), nick = /^[A-Z][a-z]{2,12} [A-Z][a-z]{2,12}$/.test(b.nick) ? b.nick : 'A Builder';
  if (!CATS.includes(b.cat)) refuse(400, 'Pick a kind of mechanism.');
  const parts = checkModel(await unpack(b.code)), thumb = checkThumb(b.thumb);
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM models WHERE state = 'waiting'").first(); if (n >= MAX.waiting) refuse(503, 'The library has a lot to look through right now. Try again in a few days.');
  const remix = typeof b.remix === 'string' && /^[a-z0-9]{10}$/.test(b.remix) && await env.DB.prepare("SELECT id FROM models WHERE id = ? AND state = 'on'").bind(b.remix).first() ? b.remix : null;
  const id = [...crypto.getRandomValues(new Uint8Array(10))].map((x) => 'abcdefghijkmnpqrstuvwxyz23456789'[x % 32]).join('');
  await env.DB.prepare("INSERT INTO models (id, state, title, cat, about, nick, parts, at, remix, code, thumb) VALUES (?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, title, b.cat, about, nick, parts, Date.now(), remix, b.code, thumb).run();
  return json({ id, waiting: true }, 201);
}

// ---------------------------------------------------------------- the owner
async function owner(request, env) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 24) refuse(503, 'Set the ADMIN_KEY secret (24 characters or more) first.');
  const given = new Uint8Array(await sha((request.headers.get('authorization') || '').replace(/^Bearer /, ''))), real = new Uint8Array(await sha(env.ADMIN_KEY));
  let off = 0; for (let i = 0; i < real.length; i++) off |= given[i] ^ real[i];
  if (off) { await limit(request, env, 'admin'); refuse(401, 'That isn’t the key.'); }
}
async function admin(request, env, path) {
  await owner(request, env);
  if (request.method === 'GET' && !path[0]) {
    const { results } = await env.DB.prepare(`SELECT ${CARD}, state, reports, thumb FROM models WHERE state = 'waiting' OR reports > 0 ORDER BY state = 'waiting' DESC, at LIMIT 60`).all();
    const on = await env.DB.prepare("SELECT COUNT(*) AS n FROM models WHERE state = 'on'").first(); return json({ models: results, on: on.n });
  }
  const [id, what] = path;
  if (request.method === 'GET' && !what) { const m = await env.DB.prepare(`SELECT ${CARD}, state, code FROM models WHERE id = ?`).bind(id).first(); return m ? json(m) : refuse(404, 'That model isn’t there.'); }
  if (request.method === 'POST') {
    const run = { approve: "UPDATE models SET state = 'on', reports = 0, at = CASE WHEN state = 'on' THEN at ELSE ?2 END WHERE id = ?1", keep: 'UPDATE models SET reports = 0 WHERE id = ?1 AND ?2 > 0', remove: 'DELETE FROM models WHERE id = ?1 AND ?2 > 0' }[what]; if (!run) refuse(404, 'No such thing.');
    const r = await env.DB.prepare(run).bind(id, Date.now()).run(); return r.meta.changes ? json({ ok: true }) : refuse(404, 'That model isn’t there.');
  }
  return refuse(405, 'No.');
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url), path = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...HEAD, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
      if (!env.DB) refuse(503, 'The library isn’t set up yet.');
      if (!['GET', 'POST'].includes(request.method)) refuse(405, 'No.');
      await prepare(env.DB);
      if (path[0] === 'review') return await admin(request, env, path.slice(1));
      if (path[0] !== 'library') refuse(404, 'No such thing.');
      if (!env.ADMIN_KEY && request.method === 'POST') refuse(503, 'The library isn’t set up yet.');
      const [, id, what] = path;
      if (!id) return request.method === 'POST' ? await share(request, env) : await list(url, env);
      if (!/^[a-z0-9]{10}$/.test(id)) refuse(404, 'That model isn’t in the library.');
      if (request.method === 'GET') {
        if (what === 'picture') return await picture(id, env, false);
        const m = await env.DB.prepare(`SELECT ${CARD}, code FROM models WHERE id = ? AND state = 'on'`).bind(id).first(); if (!m) refuse(404, 'That model isn’t in the library.');
        if (url.searchParams.has('open')) { const p = env.DB.prepare('UPDATE models SET opens = opens + 1 WHERE id = ?').bind(id).run(); ctx && ctx.waitUntil ? ctx.waitUntil(p) : await p; }
        return json(m);
      }
      if (what === 'like' || what === 'report') {
        await limit(request, env, what); if (await count(request, env, what + 'ed', id) > 1) return json({ ok: true, again: true });
        const r = await env.DB.prepare(`UPDATE models SET ${what}s = ${what}s + 1 WHERE id = ? AND state = 'on'`).bind(id).run(); return r.meta.changes ? json({ ok: true }) : refuse(404, 'That model isn’t in the library.');
      }
      return refuse(404, 'No such thing.');
    } catch (e) {
      if (e instanceof Refuse) return json({ error: e.message }, e.status);
      console.error(e); return json({ error: 'The library had a problem. Try again in a minute.' }, 500);
    }
  },
};
