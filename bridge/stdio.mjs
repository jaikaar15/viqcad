// Codex starts this adapter over stdio. Discovery works even if VIQCAD opens later.
// Use the app's existing local key without putting it in config.toml or argv.
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TOOLS, SYSTEM_PROMPT } from './tools.mjs';

const calls = new Map();
const port = Number(process.env.VIQCAD_BRIDGE_PORT || 5290);
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle({ id, method, params }) {
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  const error = (code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'notifications/cancelled') calls.get(params?.requestId)?.abort();
  if (id == null) return;
  switch (method) {
    case 'initialize':
      return reply({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'viqcad', version: '1.0.0' }, instructions: SYSTEM_PROMPT });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS });
    case 'resources/list': return reply({ resources: [] });
    case 'resources/templates/list': return reply({ resourceTemplates: [] });
    case 'tools/call': break;
    default: return error(-32601, 'Method not found');
  }
  if (!TOOLS.some(t => t.name === params?.name)) return error(-32602, 'Unknown CAD tool');
  const controller = new AbortController();
  calls.set(id, controller);
  const timer = setTimeout(() => controller.abort(), params.name === 'ask_user' ? 1860000 : 125000);
  try {
    const { token } = JSON.parse(await readFile(join(homedir(), '.viqcad', 'bridge.json'), 'utf8'));
    if (!/^[a-f0-9]{32,}$/.test(token)) throw new Error();
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    if (!response.ok) throw new Error();
    const msg = await response.json();
    if (msg.error) return error(msg.error.code, msg.error.message);
    if (!msg.result) throw new Error();
    reply(msg.result);
  } catch {
    reply({ isError: true, content: [{ type: 'text', text: controller.signal.aborted
      ? 'VIQCAD request cancelled or timed out. Check the model before retrying.'
      : 'Could not reach VIQCAD. Open VIQCAD on this Mac and check the Codex panel. Inspect the model before retrying edits.' }] });
  } finally {
    clearTimeout(timer);
    calls.delete(id);
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  try { handle(JSON.parse(line)).catch(() => send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } })); }
  catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
});
input.on('close', () => { for (const c of calls.values()) c.abort(); });
