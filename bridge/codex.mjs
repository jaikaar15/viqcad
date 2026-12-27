// Launch a single Codex turn. Keep the thread ID only for this bridge's lifetime.
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOOLS, SYSTEM_PROMPT } from './tools.mjs';

export function findCodex() {
  const home = os.homedir();
  const bins = [process.env.CODEX_BIN,
    ...(process.env.PATH || '').split(':').filter(Boolean).map(d => path.join(d, 'codex')),
    path.join(home, '.local/bin/codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex'];
  for (const base of ['/Applications', path.join(home, 'Applications')]) {
    for (const app of ['ChatGPT', 'Codex']) {
      const root = path.join(base, app + '.app/Contents/Resources');
      bins.push(path.join(root, 'codex-cli/CodexCLI.app/Contents/MacOS/codex'), path.join(root, 'codex'));
    }
  }
  return bins.filter(Boolean).find(bin => {
    try { fs.accessSync(bin, fs.constants.X_OK); return fs.statSync(bin).isFile(); } catch { return false; }
  });
}

export async function status(cwd) {
  const bin = findCodex();
  if (!bin) return { path: null, loggedIn: false };
  const run = args => new Promise(resolve => execFile(bin, args, { cwd, timeout: 15000 },
    (err, stdout) => resolve(err ? null : stdout.trim())));
  const [version, auth] = await Promise.all([run(['--version']), run(['login', 'status'])]);
  return { path: bin, version, loggedIn: auth !== null };
}

export function models() {
  const list = [{ id: 'default', label: 'Codex default' }];
  try {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
    for (const m of JSON.parse(fs.readFileSync(file, 'utf8')).models) {
      if (m.visibility === 'list' && m.supported_in_api !== false && /^[a-zA-Z0-9._-]+$/.test(m.slug))
        list.push({ id: m.slug, label: m.display_name || m.slug });
    }
  } catch { /* Codex will select its default model on first launch. */ }
  return list;
}

export function startTurn({ bin, cwd, url, token, model, thread, text, images, emit, done }) {
  const args = ['exec', '--json', '--skip-git-repo-check', '--ignore-user-config',
    '--sandbox', 'read-only', '-c', 'approval_policy="never"',
    '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0',
    '-c', 'developer_instructions=' + JSON.stringify(SYSTEM_PROMPT),
    '-c', 'mcp_servers.viqcad.url=' + JSON.stringify(url),
    '-c', 'mcp_servers.viqcad.bearer_token_env_var="VIQCAD_MCP_TOKEN"',
    '-c', 'mcp_servers.viqcad.tool_timeout_sec=1860',
    '-c', 'mcp_servers.viqcad.required=true'];
  for (const feature of ['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'computer_use', 'browser_use', 'image_generation'])
    args.push('--disable', feature);
  // The embedded panel can operate only the named CAD tools without a terminal prompt.
  // This turn-local config leaves approvals in the user's regular Codex chats alone.
  for (const { name } of TOOLS)
    args.push('-c', `mcp_servers.viqcad.tools.${name}.approval_mode="approve"`);
  if (model !== 'default') args.push('--model', model);
  if (thread) args.push('resume', thread);
  else args.push('--no-subagents'); // The CLI rejects this flag on resume.
  const files = [];
  const cleanup = () => { for (const file of files) fs.rm(file, { force: true }, () => {}); };
  let proc;
  try {
    for (const image of images.slice(0, 4)) {
      const match = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(image);
      if (!match) throw new Error('Invalid view image.');
      const file = path.join(cwd, 'view-' + crypto.randomUUID() + '.' + match[1]);
      fs.writeFileSync(file, Buffer.from(match[2], 'base64'), { flag: 'wx', mode: 0o600 });
      files.push(file);
      args.push('--image', file);
    }
    args.push('-');
    proc = spawn(bin, args, { cwd, env: { ...process.env, VIQCAD_MCP_TOKEN: token }, stdio: 'pipe' });
  } catch (err) { cleanup(); throw err; }
  let stderr = '', failure = '', complete = false, stopped = false;
  const safe = s => String(s).replaceAll(token, '[private]').slice(-1200);
  createInterface({ input: proc.stdout }).on('line', line => {
    if (stopped) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'thread.started') emit({ type: 'thread', id: msg.thread_id });
    if (msg.type === 'item.completed' && msg.item?.type === 'agent_message' && msg.item.text)
      emit({ type: 'message', text: msg.item.text });
    if (msg.type === 'turn.completed') { complete = true; failure = ''; }
    if (msg.type === 'turn.failed' || msg.type === 'error') failure = msg.error?.message || msg.message || 'Codex could not finish the turn.';
  });
  proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  proc.stdin.on('error', () => {}); // early process exit is reported on close
  proc.on('error', err => { failure = err.message; });
  proc.once('close', code => {
    cleanup();
    const error = !stopped && (!complete || code !== 0) ? safe(failure || stderr.trim() || 'Codex exited without a reply.') : null;
    done({ stopped, error });
  });
  proc.stdin.end(text + '\n');
  return () => {
    stopped = true;
    proc.kill('SIGTERM');
    const force = setTimeout(() => { if (proc.exitCode == null && !proc.signalCode) proc.kill('SIGKILL'); }, 3000);
    force.unref();
  };
}
