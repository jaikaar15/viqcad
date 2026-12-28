// Tests for the community library's Worker (cloud/library-worker.js), on a throwaway database.   node tools/test-library.mjs
import zlib from 'node:zlib'; import worker, { CATS, MAX } from '../cloud/library-worker.js'; import { d1 } from './serve-site.mjs';
const KEY = 'a-test-key-that-is-long-enough', env = { DB: d1(), ADMIN_KEY: KEY }; let ip = 1, ok = 0, bad = 0;
const is = (name, got, want) => { const y = JSON.stringify(got) === JSON.stringify(want); y ? ok++ : (bad++, console.log('BAD', name, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want))); };
const call = async (method, p, body, { key, from = ip, e = env } = {}) => { const r = await worker.fetch(new Request('https://viqcad.com/api/' + p, { method, headers: { 'cf-connecting-ip': '10.0.0.' + from, ...(key ? { authorization: 'Bearer ' + key } : {}) }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }), e, {}); const t = await r.arrayBuffer(); let j = null; try { j = JSON.parse(new TextDecoder().decode(t)); } catch { /* a picture */ } return { s: r.status, j, t: Buffer.from(t), h: r.headers }; };
const pack = (d) => 'IQCAD1:' + zlib.deflateRawSync(typeof d === 'string' ? d : JSON.stringify(d)).toString('base64url');
const part = (i, x = {}) => ({ uid: 'p' + i, type: '228-2500-014', m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 12.7, 0, 0, 1], color: null, folder: null, hidden: false, locked: false, ...x });
const robot = (n = 3, x = {}) => ({ format: 'viqcad', version: 1, name: 'A', meta: {}, parts: Array.from({ length: n }, (_, i) => part(i)), folders: [], bands: [], comments: [], ...x });
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const good = (x = {}) => ({ title: 'Two-speed gearbox', cat: 'gears', about: 'Shifts with a slide.', nick: 'Quick Otter', code: pack(robot()), thumb: png, ...x });
const send = (x, o) => call('POST', 'library', good(x), { from: ++ip, ...o });

let r = await send(); is('share', [r.s, r.j.waiting, /^[a-z0-9]{10}$/.test(r.j.id)], [201, true, true]); const id = r.j.id;
is('waiting models are private', [(await call('GET', 'library')).j.models.length, (await call('GET', 'library/' + id)).s, (await call('GET', `library/${id}/picture`)).s, (await call('POST', `library/${id}/like`)).s], [0, 404, 404, 404]);
is('no key', (await call('GET', 'review')).s, 401); is('wrong key', (await call('GET', 'review', undefined, { key: KEY + 'x' })).s, 401); is('no key, approve', (await call('POST', `review/${id}/approve`)).s, 401);
r = await call('GET', 'review', undefined, { key: KEY }); is('queue', [r.s, r.j.models.map((m) => [m.id, m.state, m.parts, m.thumb === png]), r.j.on], [200, [[id, 'waiting', 3, true]], 0]);
is('owner can open it', (await call('GET', 'review/' + id, undefined, { key: KEY })).j.code, good().code);
is('approve', (await call('POST', `review/${id}/approve`, undefined, { key: KEY })).s, 200);
r = await call('GET', 'library'); is('listed', [r.j.models.map((m) => [m.title, m.cat, m.nick, m.parts, m.likes, 'code' in m, 'thumb' in m, 'state' in m]), r.j.more], [[['Two-speed gearbox', 'gears', 'Quick Otter', 3, 0, false, false, false]], false]);
r = await call('GET', `library/${id}/picture`); is('picture', [r.s, r.h.get('content-type'), r.t.equals(Buffer.from(png.split(',')[1], 'base64'))], [200, 'image/png', true]);
is('open', (await call('GET', `library/${id}?open=1`)).j.code, good().code); is('opens counted', (await call('GET', 'library/' + id)).j.opens, 1);
for (let i = 0; i < 3; i++) await call('POST', `library/${id}/like`, undefined, { from: 200 }); await call('POST', `library/${id}/like`, undefined, { from: 201 }); is('one like each', (await call('GET', 'library/' + id)).j.likes, 2);
await call('POST', `library/${id}/report`, undefined, { from: 9 }); is('reported shows to the owner', (await call('GET', 'review', undefined, { key: KEY })).j.models.map((m) => [m.state, m.reports]), [['on', 1]]);
await call('POST', `review/${id}/keep`, undefined, { key: KEY }); is('kept', (await call('GET', 'review', undefined, { key: KEY })).j.models.length, 0);
r = await send({ remix: id }); const id2 = r.j.id; await call('POST', `review/${id2}/approve`, undefined, { key: KEY }); is('remix', (await call('GET', 'library/' + id2)).j.remix, id);
r = await send({ remix: 'zzzzzzzzzz', nick: 'Bob <b>Smith' }); r = await call('GET', 'review/' + r.j.id, undefined, { key: KEY }); is('unknown remix and typed names dropped', [r.j.remix, r.j.nick], [null, 'A Builder']);

for (const [why, x] of Object.entries({
  'no title': { title: '  ' }, 'long title': { title: 'x'.repeat(61) }, 'link': { about: 'see https://a.b' }, 'email': { title: 'mail me a@b.co' }, 'phone': { about: 'call 555-123-4567' }, 'bad category': { cat: 'x' }, 'sql category': { cat: "gears' OR 1=1" },
  'no code': { code: undefined }, 'not a code': { code: 'IQCAD1:!!!' }, 'garbage': { code: 'IQCAD1:AAAA' }, 'not json': { code: pack('hello') }, 'no parts': { code: pack({ parts: 'x' }) }, 'one part': { code: pack(robot(1)) }, 'too many parts': { code: pack(robot(MAX.parts + 1)) },
  'notes': { code: pack(robot(3, { comments: [{ text: 'my name is' }] })) }, 'versions': { code: pack(robot(3, { versions: [1] })) }, 'extra field': { code: pack(robot(3, { evil: 1 })) },
  'bad matrix': { code: pack(robot(2, { parts: [part(0), part(1, { m: [1] })] })) }, 'null in matrix': { code: pack(robot(2, { parts: [part(0), part(1, { m: Array(16).fill(null) })] })) }, 'same id twice': { code: pack(robot(2, { parts: [part(0), part(0)] })) }, 'script type': { code: pack(robot(2, { parts: [part(0), part(1, { type: '../x<script>' })] })) },
  'no picture': { thumb: '' }, 'svg picture': { thumb: 'data:image/svg+xml;base64,PHN2Zz4=' }, 'fake png': { thumb: 'data:image/png;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmciPg==' }, 'huge picture': { thumb: 'data:image/png;base64,' + 'A'.repeat(MAX.thumb) },
})) { r = await send(x); is('refuses ' + why, [r.s, typeof r.j.error], [400, 'string']); }
is('zip bomb', (await send({ code: pack('[' + ' '.repeat(60e6) + ']') })).s, 413);
is('huge body', (await call('POST', 'library', 'x'.repeat(MAX.code + MAX.thumb + 9000), { from: 77 })).s, 413); is('broken body', (await call('POST', 'library', '{', { from: 78 })).s, 400); is('null body', (await call('POST', 'library', 'null', { from: 78 })).s, 400);
const flood = []; for (let i = 0; i < 8; i++) flood.push((await call('POST', 'library', good(), { from: 240 })).s); is('six a day', flood, [201, 201, 201, 201, 201, 201, 429, 429]);
const guess = []; for (let i = 0; i < 22; i++) guess.push((await call('GET', 'review', undefined, { key: 'x' + i, from: 241 })).s); is('guessing the key', [guess.filter((s) => s === 401).length, guess.at(-1)], [20, 429]);
is('search', [(await call('GET', 'library?q=two-speed')).j.models.length, (await call('GET', 'library?q=%25')).j.models.length, (await call('GET', "library?q=' OR 1=1 --")).j.models.length, (await call('GET', 'library?cat=claw')).j.models.length, (await call('GET', 'library?cat=gears&sort=liked')).j.models[0].id], [2, 0, 0, 0, id]);
for (let i = 0; i < 24; i++) { r = await send({ title: 'M' + i, cat: CATS[i % 8] }); await call('POST', `review/${r.j.id}/approve`, undefined, { key: KEY }); }
r = await call('GET', 'library'); const p2 = await call('GET', 'library?page=1'); is('pages', [r.j.models.length, r.j.more, p2.j.models.length, p2.j.more, (await call('GET', 'library?page=-4x')).s], [24, true, 2, false, 200]);
is('remove', [(await call('POST', `review/${id}/remove`, undefined, { key: KEY })).s, (await call('GET', 'library/' + id)).s, (await call('POST', `review/${id}/remove`, undefined, { key: KEY })).s], [200, 404, 404]);
is('odd addresses', [(await call('GET', 'library/..%2f..%2fx')).s, (await call('GET', 'nothing')).s, (await call('DELETE', 'library')).s, (await call('OPTIONS', 'library')).s], [404, 404, 405, 204]);
is('not set up', [(await call('GET', 'library', undefined, { e: {} })).s, (await call('POST', 'library', good(), { e: { DB: d1() } })).s, (await call('GET', 'review', undefined, { key: '', e: { DB: d1(), ADMIN_KEY: '' } })).s], [503, 503, 503]);
const t = await env.DB.prepare('SELECT who FROM tally').all(); is('no addresses kept', t.results.some((x) => /10\.0\.0/.test(x.who)), false);
console.log(`${ok} ok, ${bad} bad`); process.exit(bad ? 1 : 0);
