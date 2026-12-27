#!/usr/bin/env node
// VIQCAD ↔ Codex. Listen only on loopback. The same MCP tools serve the
// embedded chat and standalone Codex clients via the stdio adapter.
import { status, models, startTurn, findCodex } from './codex.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TOOLS, SYSTEM_PROMPT } from './tools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const CONF_DIR = path.join(HOME, '.viqcad');
// the app used to be called ClaudeCAD: copy its key and Whisper models over once (APFS clones, so no extra disk);
// the old folder stays, so an old copy of the app still open keeps working
try {
  const old = path.join(HOME, '.claudecad');
  if (!fs.existsSync(CONF_DIR) && fs.existsSync(old)) {
    const tmp = CONF_DIR + '.partial-' + process.pid;
    fs.cpSync(old, tmp, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, filter: (src) => path.basename(src) !== 'bridge.log' });
    fs.renameSync(tmp, CONF_DIR);
  }
} catch { /* keep going with a fresh folder */ }
const CONF = path.join(CONF_DIR, 'bridge.json');
const WORK = path.join(CONF_DIR, 'work');
const PORT = Number(process.env.VIQCAD_BRIDGE_PORT || 5290);
const MODELS = models();
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const setup = [findCodex() || 'codex', 'mcp', 'add', 'viqcad', '--', process.execPath, path.join(HERE, 'stdio.mjs')]
  .map(word => /^[a-z-]+$/.test(word) ? word : quote(word)).join(' ');

// ---------------------------------------------------------------------------------------------------------------------
// config + token
// ---------------------------------------------------------------------------------------------------------------------
fs.mkdirSync(WORK, { recursive: true, mode: 0o700 });
let conf = {};
try { conf = JSON.parse(fs.readFileSync(CONF, 'utf8')); } catch { /* first run */ }
if (!conf.token || !/^[a-f0-9]{32,}$/.test(conf.token)) {
  conf.token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(CONF, JSON.stringify(conf, null, 2), { mode: 0o600 });
}
const TOKEN = conf.token;
const BASE = `http://127.0.0.1:${PORT}`;
// a browser page opened from the project folder learns where the bridge is from this file (the app injects it instead)
const PAGE_CONF = path.resolve(HERE, '..', 'bridge-config.js');
try { if (fs.existsSync(path.resolve(HERE, '..', 'index.html'))) fs.writeFileSync(PAGE_CONF, `window.CODEX_BRIDGE = ${JSON.stringify({ url: BASE, token: TOKEN })};\n`, { mode: 0o600 }); } catch { /* read-only (inside the app) */ }

// ---------------------------------------------------------------------------------------------------------------------
let cliInfo;
async function refreshStatus() { return cliInfo = await status(WORK); }

// ---------------------------------------------------------------------------------------------------------------------
// dictation: Whisper (whisper.cpp) on this Mac. Audio never leaves the machine.
// ---------------------------------------------------------------------------------------------------------------------
const MODEL_DIR = path.join(CONF_DIR, 'models');
const WHISPER_PROMPT = 'VEX IQ robot CAD. 1x8 beam, 2x2 plate, connector pin, standoff, shaft, 36-tooth gear, sprocket, ' +
  'Smart Motor, Brain, wheel, tire, hub, claw, drivetrain, pitch, rubber band, pneumatic cylinder.';
function findWhisper() {
  const bins = [process.env.WHISPER_BIN, ...(process.env.PATH || '').split(':').filter(Boolean).map((d) => path.join(d, 'whisper-cli')),
    '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'].filter(Boolean);
  const bin = bins.find((c) => { try { fs.accessSync(c, fs.constants.X_OK); return fs.statSync(c).isFile(); } catch { return false; } }) || null;
  let model = process.env.WHISPER_MODEL || null;
  if (!model) {
    let files = []; try { files = fs.readdirSync(MODEL_DIR).filter((f) => /^ggml-.*\.bin$/.test(f)); } catch { /* none */ }
    // best first: large-v3-turbo, then large, medium, small, base, tiny
    const rank = (f) => ['large-v3-turbo', 'large', 'medium', 'small', 'base', 'tiny'].findIndex((k) => f.includes(k)) >>> 0;
    files.sort((a, b) => rank(a) - rank(b));
    if (files[0]) model = path.join(MODEL_DIR, files[0]);
  }
  const ready = !!(bin && model && fs.existsSync(model));
  return { ready, bin, model, reason: ready ? null : !bin ? 'whisper.cpp is not installed (brew install whisper-cpp).' : `No Whisper model in ${MODEL_DIR}.` };
}
let dictation = findWhisper();
// any 30 ms stretch louder than about -40 dBFS RMS counts as sound (16-bit PCM; the page sends 16 kHz mono)
function hasSound(wav) {
  let off = 12, data = null;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4), len = wav.readUInt32LE(off + 4);
    if (id === 'data') { data = wav.subarray(off + 8, Math.min(wav.length, off + 8 + len)); break; }
    off += 8 + len + (len & 1);
  }
  if (!data) return true; // not a layout we know: let Whisper decide
  const frame = 480 * 2;
  for (let f = 0; f + frame <= data.length; f += frame) {
    let sum = 0; for (let i = f; i < f + frame; i += 2) { const v = data.readInt16LE(i) / 32768; sum += v * v; }
    if (Math.sqrt(sum / 480) > 0.01) return true;
  }
  return false;
}
let whisperQueue = Promise.resolve();
function transcribe(wav) {
  const job = whisperQueue.then(() => new Promise((resolve, reject) => {
    dictation = findWhisper();
    if (!dictation.ready) return reject(new Error(dictation.reason));
    if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return reject(new Error('That recording is not a WAV file.'));
    // Whisper invents words ("you", "Thank you.") for silence: skip recordings with no speech-level sound at all
    if (!hasSound(wav)) return resolve('');
    const file = path.join(WORK, `dictation-${crypto.randomUUID()}.wav`);
    fs.writeFileSync(file, wav, { mode: 0o600 });
    const args = ['-m', dictation.model, '-f', file, '-l', process.env.VIQCAD_WHISPER_LANG || 'en', '-nt', '-np', '--prompt', WHISPER_PROMPT];
    execFile(dictation.bin, args, { timeout: 120e3, maxBuffer: 4e6 }, (err, stdout, stderr) => {
      fs.rm(file, { force: true }, () => {});
      if (err) return reject(new Error('Whisper failed: ' + (String(stderr).trim().split('\n').pop() || err.message)));
      // whisper marks silence and noise as [BLANK_AUDIO], (music), [ Silence ] ...
      const text = String(stdout).replace(/\[[^\]]*\]|\((?:music|silence|noise|inaudible)[^)]*\)/gi, ' ').replace(/\s+/g, ' ').trim();
      resolve(text);
    });
  }));
  whisperQueue = job.catch(() => {});
  return job;
}

// ---------------------------------------------------------------------------------------------------------------------
// pages (SSE) and tool calls
// ---------------------------------------------------------------------------------------------------------------------
const pages = new Map(); // id -> {res, since}
let activePage = null;
function broadcast(obj) {
  const line = `data: ${JSON.stringify(obj)}\n\n`;
  for (const p of pages.values()) if (!p.passive) p.res.write(line);
}
const pending = new Map(); // call id -> {resolve, page, timer}
function callPage(name, args, target = activePage) {
  return new Promise((resolve) => {
    const page = target && pages.get(target);
    if (!page || page.passive) return resolve({ content: [{ type: 'text', text: 'VIQCAD is not open. Ask the user to open VIQCAD (the app or index.html), then try again.' }], isError: true });
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(id); resolve({ content: [{ type: 'text', text: `The CAD did not answer the ${name} call in time.` }], isError: true }); }, name === 'ask_user' ? 30 * 60e3 : 120e3);
    pending.set(id, { resolve, page: target, timer });
    page.res.write(`data: ${JSON.stringify({ type: 'tool_call', id, name, args })}\n\n`);
  });
}
function dropPage(id) {
  pages.delete(id);
  for (const [cid, p] of pending) if (p.page === id) { clearTimeout(p.timer); pending.delete(cid); p.resolve({ content: [{ type: 'text', text: 'VIQCAD was closed while working on this.' }], isError: true }); }
  if (activePage === id) activePage = [...pages].filter(([, p]) => !p.passive).map(([k]) => k).pop() || null;
}

// ---------------------------------------------------------------------------------------------------------------------
// One CLI process per turn. Only the matching turn can update the current thread.
const S = { turn: null, session: null, get busy() { return !!this.turn; } };
function interrupt() {
  if (!S.turn) return;
  const turn = S.turn;
  S.turn = null;
  turn.stop?.();
  broadcast({ type: 'done', stopped: true });
}
function sendUser({ text, images = [], model = 'default', page }) {
  // Give the CLI a disposable key scoped to MCP and the originating window.
  // Stop revokes it immediately, even if a process takes time to exit.
  const turn = { token: crypto.randomBytes(24).toString('hex'), page };
  S.turn = turn;
  activePage = page;
  try {
    turn.stop = startTurn({
      bin: cliInfo.path, cwd: WORK, url: BASE + '/mcp', token: turn.token, thread: S.session, model, text, images,
      emit(event) {
        if (S.turn !== turn) return;
        if (event.type === 'thread') S.session = event.id;
        else broadcast(event);
      },
      done(result) {
        if (S.turn !== turn) return;
        S.turn = null;
        broadcast({ type: 'done', ...result });
      },
    });
  } catch (err) { S.turn = null; throw err; }
}

// ---------------------------------------------------------------------------------------------------------------------
// MCP (streamable HTTP, JSON responses)
// ---------------------------------------------------------------------------------------------------------------------
async function mcpHandle(msg, turn) {
  const { id, method, params } = msg;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  if (id === undefined || id === null) return null; // notification
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'viqcad', version: '1.0.0' }, instructions: SYSTEM_PROMPT });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'tools/call': {
      const name = params?.name; const args = params?.arguments || {};
      if (!TOOLS.some((t) => t.name === name)) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool ' + name } };
      if (turn && turn !== S.turn) return ok({ isError: true, content: [{ type: 'text', text: 'Turn ended.' }] });
      const r = await callPage(name, args, turn?.page);
      return ok({ content: Array.isArray(r?.content) ? r.content : [{ type: 'text', text: String(r?.text ?? '') }], isError: !!r?.isError });
    }
    default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------------
const okOrigin = (o) => !o || o === 'null' || o.startsWith('file://') || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(o);
function tokenOf(req, url) {
  const h = req.headers.authorization || ''; if (h.startsWith('Bearer ')) return h.slice(7);
  return req.headers['x-bridge-token'] || url.searchParams.get('token') || '';
}
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function body(req, limit = 25e6) {
  return new Promise((res, rej) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { rej(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { res(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { rej(e); } });
    req.on('error', rej);
  });
}
function rawBody(req, limit) {
  return new Promise((res, rej) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { rej(new Error('That recording is too long.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => res(Buffer.concat(chunks)));
    req.on('error', rej);
  });
}
function send(res, code, obj, extra = {}) {
  res.writeHead(code, { 'content-type': 'application/json', ...extra }); res.end(obj === undefined ? '' : JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  const origin = req.headers.origin;
  if (!okOrigin(origin)) return send(res, 403, { error: 'origin not allowed' });
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, x-bridge-token, authorization, mcp-protocol-version, mcp-session-id');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const key = tokenOf(req, url);
  const turn = url.pathname === '/mcp' && S.turn && eq(key, S.turn.token) ? S.turn : null;
  if (!turn && !eq(key, TOKEN)) return send(res, 401, { error: 'bad token' });
  try {
    // ---- MCP ----
    if (url.pathname === '/mcp') {
      if (req.method === 'GET') return send(res, 405, { error: 'no server-initiated stream' }, { allow: 'POST' });
      if (req.method === 'DELETE') return send(res, 200, {});
      const msg = await body(req);
      if (Array.isArray(msg)) {
        const out = (await Promise.all(msg.map(item => mcpHandle(item, turn)))).filter(Boolean);
        return out.length ? send(res, 200, out) : send(res, 202);
      }
      const out = await mcpHandle(msg, turn);
      return out ? send(res, 200, out) : send(res, 202);
    }
    // ---- page link ----
    if (url.pathname === '/events' && req.method === 'GET') {
      const id = url.searchParams.get('page') || crypto.randomUUID();
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`retry: 2000\n\n`);
      const old = pages.get(id); if (old) { try { old.res.end(); } catch { /* */ } }
      // passive (self-test) pages listen only: they never receive tool calls or another window's chat
      const passive = url.searchParams.get('passive') === '1';
      pages.set(id, { res, since: Date.now(), passive }); if (!passive) activePage = id;
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      res.on('close', () => { clearInterval(ping); if (pages.get(id)?.res === res) dropPage(id); });
      const st = cliInfo || await refreshStatus();
      if (res.destroyed) return;
      dictation = findWhisper();
      res.write(`data: ${JSON.stringify({ type: 'hello', cli: { found: !!st.path, version: st.version, loggedIn: st.loggedIn }, dictation: { ready: dictation.ready, reason: dictation.reason }, busy: S.busy, models: MODELS, session: !!S.session, setup })}\n\n`);
      return;
    }
    if (url.pathname === '/status') { dictation = findWhisper(); return send(res, 200, { ...(await refreshStatus()), path: undefined, busy: S.busy, models: MODELS, dictation: { ready: dictation.ready, reason: dictation.reason } }); }
    if (url.pathname === '/transcribe' && req.method === 'POST') {
      // 16 kHz 16-bit mono WAV from the page: 25 MB is about 13 minutes
      const wav = await rawBody(req, 25e6);
      try { return send(res, 200, { text: await transcribe(wav) }); } catch (e) { return send(res, 422, { error: e.message }); }
    }
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' });
    const b = await body(req);
    switch (url.pathname) {
      case '/send': {
        if (typeof b.text !== 'string' || !b.text.trim()) return send(res, 400, { error: 'empty message' });
        const st = cliInfo?.loggedIn ? cliInfo : await refreshStatus();
        if (!st.path) return send(res, 503, { error: 'Codex CLI was not found on this Mac.' });
        if (!st.loggedIn) return send(res, 503, { error: 'Codex CLI is not signed in yet.' });
        if (S.busy) return send(res, 409, { error: 'Codex is still working.' });
        if (!pages.has(b.page) || pages.get(b.page).passive) return send(res, 409, { error: 'Reconnect the CAD window first.' });
        if (!MODELS.some(m => m.id === (b.model === undefined ? 'default' : b.model)) || (b.images !== undefined && !Array.isArray(b.images)))
          return send(res, 400, { error: 'Invalid model or images.' });
        sendUser(b);
        return send(res, 200, { ok: true });
      }
      case '/tool_result': {
        const p = pending.get(b.id); if (!p) return send(res, 404, { error: 'no such call' });
        clearTimeout(p.timer); pending.delete(b.id); p.resolve(b.result || {});
        return send(res, 200, { ok: true });
      }
      case '/interrupt': interrupt(); return send(res, 200, { ok: true });
      case '/new': interrupt(); S.session = null; return send(res, 200, { ok: true });
      case '/login': {
        const st = await refreshStatus();
        if (!st.path) return send(res, 503, { error: 'Codex CLI was not found on this Mac.' });
        // sign-in happens in Terminal, with the user's own browser; nothing here sees their credentials
        const cmd = quote(st.path) + ' login';
        const as = cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        execFile('osascript', ['-e', 'tell application "Terminal" to activate', '-e', `tell application "Terminal" to do script "${as}"`], () => {});
        return send(res, 200, { ok: true });
      }
      case '/recheck': return send(res, 200, { ...(await refreshStatus()), path: undefined });
      default: return send(res, 404, { error: 'not found' });
    }
  } catch (e) {
    return send(res, 500, { error: String(e?.message || e) });
  }
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(`viqcad bridge: port ${PORT} is already in use (another bridge is running) — exiting`); process.exit(0); }
  throw e;
});
server.listen(PORT, '127.0.0.1', async () => {
  const st = await refreshStatus();
  console.log(`viqcad bridge on ${BASE}  ·  Codex CLI: ${st.path ? `${st.version}, ${st.loggedIn ? 'signed in' : 'NOT signed in (run: codex login)'}` : 'not found'}  ·  dictation: ${dictation.ready ? path.basename(dictation.model) : dictation.reason}`);
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { interrupt(); setTimeout(() => process.exit(0), 400); });
// when started by the app, quit with it
if (process.env.VIQCAD_PARENT_PID) setInterval(() => { try { process.kill(Number(process.env.VIQCAD_PARENT_PID), 0); } catch { interrupt(); setTimeout(() => process.exit(0), 400); } }, 2000);
