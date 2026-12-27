// Feature module: Code mode. Write a VEX IQ program as blocks, Python or a flowchart (one program, three views), with
// ports and drivetrain read from the CAD, and watch the CAD robot itself run it on the Level Up field.
import { features } from './features.js';
import { doc, onChange, autosave } from './doc.js';
import { vp } from './viewport.js';
import { app, clearSelection, cancelPlacement } from './interact.js';
import { el, debounce, download, pickFile, modKey } from './util.js';
import { toast, openMenu, closeMenu, modal } from './ui-core.js';
import { claimMotion, releaseMotion } from './feat-motion-kin.js';
import { setField } from './feat-field.js';
import * as files from './files.js';
import { PyError, parse, toSource, renameIn, isName, walkStmts, exprsOf, exprSrc } from './code/python.js';
import { Interp, repr, undefinedNames, suggest, Func, Native, Host, Const } from './code/interp.js';
import { readRobot, ensureCode, devicesOf, symbolsOf, setupSource, pinDevices, KIND_LABEL, CONTROLLER_MODES, BUTTON_PAIRS, PORTS } from './code/robot.js';
import { Sim, STARTS, DT } from './code/sim.js';
import { World, API, CHILDREN, params } from './code/vexapi.js';
import { programNames, kindOf, exprText } from './code/say.js';
import { Blocks } from './code/blocks.js';
import { Flow } from './code/flow.js';
import { Editor } from './code/editor.js';
import { Stage } from './code/stage.js';

const LS = 'viqcad.code.ui.v1'; const VIEWS = [['blocks', 'Blocks'], ['python', 'Python'], ['flow', 'Flowchart'], ['robot', 'Robot']];
const ui = Object.assign({ w: 0.5, views: ['blocks'], con: 150, live: true, cam: 'follow', speed: 1 }, (() => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } })());
const saveUI = debounce(() => { try { localStorage.setItem(LS, JSON.stringify(ui)); } catch { /* private mode */ } }, 200); const saveSoon = debounce(() => autosave(), 500);
const S = { on: false, built: false, breaks: new Set(), hist: [], hi: -1, held: new Set(), axes: { A: 0, B: 0, C: 0, D: 0 }, keys: new Set(), out: [], state: 'idle', acc: 0 };
const ico = (p, fill) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
const I = { play: ico('<path d="M7 4v16l13-8z"/>', 1), pause: ico('<path d="M7 5h3v14H7zM14 5h3v14h-3z"/>', 1), stop: ico('<rect x="6" y="6" width="12" height="12" rx="1.5"/>', 1), step: ico('<path d="M5 5v14l9-7z"/><path d="M18 5v14"/>'), reset: ico('<path d="M4 12a8 8 0 1 0 2.5-5.8"/><path d="M4 4v5h5"/>'), pad: ico('<path d="M7 8h10a4 4 0 0 1 4 4.5l-.6 4a2.3 2.3 0 0 1-4.2 1L15 15H9l-1.200 2.500a2.300 2.300 0 0 1-4.200-1l-.6-4A4 4 0 0 1 7 8z"/><path d="M8 10.500v3M6.500 12h3"/><path d="M15.500 11h.01M17.500 13h.01"/>'), undo: ico('<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'), redo: ico('<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>'), split: ico('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/>') };
const below = (e, items) => { const r = e.currentTarget.getBoundingClientRect(); openMenu(items, r.left, r.bottom + 4); };
let P = {}; // the page's elements

export function init() {
  features.code = toggle; features.codeOpen = () => S.on;
  onChange((why) => { if (!S.on || why === 'rename') return; clearTimeout(S.rt); S.rt = setTimeout(() => { if (S.on) refreshRobot(); }, 150); });
  vp.onFrame.add(frame); window.addEventListener('keydown', onKeyDown, true); window.addEventListener('keyup', onKeyUp, true); window.addEventListener('blur', () => { S.keys.clear(); S.held.clear(); });
  const c = vp.renderer.domElement; c.addEventListener('pointerdown', onDown, true); window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp); c.addEventListener('contextmenu', onMenu);
  features.__code = { S, run, stop, pause, step, setSource, enter, leave, importText, ui, press: (b, on) => (on ? S.held.add(b) : S.held.delete(b)), axis: (a, v) => { S.axes[a] = v; } };
}
export function toggle() { S.on ? leave() : enter(); }

// ---------------- in and out ----------------
export function enter() {
  if (S.on) return; if (app.mode === 'place') cancelPlacement(); if (app.mode !== 'idle') return; clearSelection(); closeMenu(); S.on = true; app.mode = 'code'; document.activeElement?.blur?.();
  claimMotion('code', () => { if (S.on) stop(); }); build(); document.body.classList.add('code-mode'); sizePane(); S.stage ||= new Stage(); S.stage.cam = ui.cam; S.stage.enter();
  S.fieldWas = !!vp.fieldGroup?.visible; refreshRobot(); showField().then(() => { if (S.on) { S.stage.draw(S.world, true); S.stage.frame(); } });
  window.dispatchEvent(new Event('cad-mode'));
}
export function leave() {
  if (!S.on) return; stop(true); padOff(); S.on = false; app.mode = 'idle'; document.body.classList.remove('code-mode'); S.stage.leave(); releaseMotion('code'); fieldBack(); autosave(); window.dispatchEvent(new Event('cad-mode'));
}
// Build's own field setting stays as it was; the first time, the field can still be building when Code mode is left again
const fieldBack = () => setField(S.fieldWas, { frame: false, save: false });
const showField = () => setField(S.code.field !== false, { frame: false, save: false }).then(() => { if (!S.on) return fieldBack(); });

/** Read the robot again (after opening a file, or an edit from outside) and rebuild everything that depends on it. */
function refreshRobot() {
  stop(true); const other = !S.code || doc.code !== S.code; if (other) { S.code = ensureCode(); S.mod = S.ctx = null; S.hist = []; S.hi = -1; S.breaks.clear(); S.out = []; P.out && (P.out.textContent = ''); } S.R = readRobot(); S.stage.snapshot(); devices(); if (S.code.src == null) S.src = starter(); else S.src = S.code.src; compile(); if (other) push(true); else { S.hist[S.hi] = snapshot(); undoButtons(); } setupStage(); paint(); showField();
}
/** Work out ports and names. Until there is a program they follow the robot; after that they stay with their part. */
function devices() {
  const c = S.code; if (c.src == null) { const D0 = devicesOf(S.R, c); c.controller.buttons = {}; const mech = [...D0.groups.map((g) => g.name), ...D0.order.filter((d) => !d.role && !d.group).map((d) => d.name)]; mech.slice(0, 4).forEach((n, i) => { c.controller.buttons[BUTTON_PAIRS[i]] = n; }); }
  S.D = devicesOf(S.R, c); S.sym = symbolsOf(S.D, c); if (c.src != null) pinDevices(S.D, c);
}
function setupStage() { S.sim = new Sim(S.R, S.D, { field: S.code.field !== false, bags: S.code.bags !== false }); place(); S.stage.use(S.sim); }
function place() { const s = S.code.start || { k: 'red' }; const q = s.k === 'custom' ? s : S.code.field === false ? { x: 0, y: 0, yaw: 90 } : STARTS[s.k] || STARTS.red; S.sim.place(q.x, q.y, q.yaw); }

// ---------------- the program ----------------
function starter() {
  const { drive, order, groups } = S.D; if (drive) return `# Drive out, turn around and come back.\ndrivetrain.set_drive_velocity(50, PERCENT)\ndrivetrain.drive_for(FORWARD, 300, MM)\ndrivetrain.turn_for(RIGHT, 180, DEGREES)\ndrivetrain.drive_for(FORWARD, 300, MM)\nprint("done")\n`;
  const m = groups[0]?.name || order[0]?.name; return m ? `# Turn a motor forward and back.\n${m}.spin_for(FORWARD, 180, DEGREES)\nwait(1, SECONDS)\n${m}.spin_for(REVERSE, 180, DEGREES)\n` : '# Your robot has no motors yet, but the program still runs.\nprint("Hello!")\n';
}
let KNOWN = null; const known = () => (KNOWN ||= [...Object.keys(new Interp({ print() {}, modules: {}, names: {} }).builtins), ...Object.keys(World.prototype.names.call({ sim: null, D: {} })), 'math', 'random', 'urandom', 'rc_loop', 'left_drive', 'right_drive']);
function compile() {
  try { S.mod = parse(S.src); S.problem = null; } catch (e) { if (!(e instanceof PyError)) throw e; S.problem = e; S.mod ||= parse(''); } if (!S.problem) { const n = programNames(S.mod, S.sym); n.driveMotors = new Set([...S.D.motors.filter((d) => d.role).map((d) => d.name), 'left_drive', 'right_drive']); S.ctx = n; } S.ctx ||= { sym: S.sym, vars: new Set(), funcs: new Map() }; S.warns = S.problem ? [] : lint();
}
/** Mistakes that can be seen without running: unknown names, unknown commands, missing values. */
function lint() {
  const out = []; for (const u of undefinedNames(S.mod, [...known(), ...S.ctx.sym.keys()])) out.push({ line: u.line, message: `"${u.name}" isn't defined.` + (u.hint ? ` Did you mean ${u.hint}?` : '') });
  for (const s of walkStmts(S.mod.body)) for (const e of exprsOf(s)) {
    if (e.k === 'attr') { const k = kindOf(e.a, S.ctx.sym); if (k && API[k] && !(e.name in API[k]) && !(CHILDREN[k] && e.name in CHILDREN[k])) { const h = suggest(e.name, [...Object.keys(API[k]), ...Object.keys(CHILDREN[k] || {})]); out.push({ line: e.line ?? s.line, message: `${exprSrc(e.a)} doesn't have "${e.name}".` + (h ? ` Did you mean ${h}?` : '') }); } }
    if (e.k === 'call' && e.fn.k === 'attr') { const k = kindOf(e.fn.a, S.ctx.sym); const sp = k && API[k]?.[e.fn.name]; if (sp) { const ps = params(sp.sig); if (!ps.some((p) => p.star)) { const miss = ps.find((p, i) => p.def === undefined && i >= e.args.length && !e.kw.some(([n]) => n === p.name)); if (miss) out.push({ line: e.line ?? s.line, message: `${e.fn.name}() still needs "${miss.name}".` });
      const v = ps.findIndex((p) => p.name === 'velocity'); const has = (i) => i < e.args.length || e.kw.some(([n]) => n === ps[i].name); if (v >= 0 && /^units/.test(ps[v + 1]?.name) && has(v) && !has(v + 1)) out.push({ line: e.line ?? s.line, message: 'Say PERCENT or RPM after the speed, so the real robot goes as fast as this one.' }); } } }
  } return out.sort((a, b) => a.line - b.line);
}
const snapshot = () => ({ src: S.src, cfg: JSON.stringify({ devices: S.code.devices, controller: S.code.controller, front: S.code.front, gyro: S.code.gyro }) });
function push(first, coalesce) { const n = snapshot(); const top = S.hist[S.hi]; if (top && top.src === n.src && top.cfg === n.cfg) return; const now = performance.now(); if (coalesce && !first && top && S.hi > 0 && S.lastType && now - S.lastType < 900 && S.hi === S.hist.length - 1) S.hist[S.hi] = n; else { S.hist.length = S.hi + 1; S.hist.push(n); if (S.hist.length > 300) S.hist.shift(); S.hi = S.hist.length - 1; } S.lastType = coalesce ? now : 0; undoButtons(); }
function travel(d) { const n = S.hist[S.hi + d]; if (!n) return; S.hi += d; S.lastType = 0; const cfg = n.cfg !== snapshot().cfg; if (S.breaks.size) moveBreaks(S.src, n.src); S.src = n.src; S.code.src = n.src; if (cfg) { Object.assign(S.code, JSON.parse(n.cfg)); devices(); } compile(); if (cfg) { stop(true); setupStage(); } paint(); saveSoon(); undoButtons(); }
function undoButtons() { if (P.undo) { P.undo.disabled = S.hi <= 0; P.redo.disabled = S.hi >= S.hist.length - 1; } }
/** Change the program. from: which view did it ('python' keeps its own text and caret). */
function setSource(src, { from, coalesce = false, force = false } = {}) {
  if (src === S.src && !force) return; if (S.breaks.size) moveBreaks(S.src, src); S.src = src; if (S.code.src == null) { pinDevices(S.D, S.code); if (S.hist[S.hi]) S.hist[S.hi].cfg = snapshot().cfg; } S.code.src = src; compile(); push(false, coalesce); if (S.world && !S.driverOnly) S.changed = true; paint(from); saveSoon();
}
/** Keep pause points on the same lines of code when lines are added or removed above them. */
function moveBreaks(a, b) { const A = a.split('\n'), B = b.split('\n'); let p = 0; while (p < A.length && p < B.length && A[p] === B[p]) p++; let q = 0; while (q < A.length - p && q < B.length - p && A[A.length - 1 - q] === B[B.length - 1 - q]) q++; const d = B.length - A.length; if (!d) return; const n = new Set(); for (const l of S.breaks) { if (l <= p) n.add(l); else if (l > A.length - q) n.add(l + d); else if (l + 0 <= B.length - q) n.add(l); } S.breaks.clear(); for (const l of n) S.breaks.add(l); if (S.world) S.world.runner.breaks = S.breaks; }
/** A whole other program: pause points in the old one mean nothing in it. */
function replaceAll(src) { S.breaks.clear(); setSource(src, { force: true }); }
function fromBlocks() { if (S.problem) return paint(); const s = toSource(S.mod); setSource(s, { from: 'blocks' }); if (s === S.src) paint(); }

// ---------------- running ----------------
function note(n) { say(n.level === 'info' ? 'info' : 'warn', n.text); }
function start({ paused = false, driverOnly = false } = {}) {
  if (S.problem && !driverOnly) { S.out = []; P.out.textContent = ''; say('error', S.problem.message, S.problem.line); goto(S.problem.line, 'python'); toast(`Line ${S.problem.line}: ${S.problem.message}`, 'error', 4500); return false; }
  if (!S.sim.fits && S.code.field !== false) toast("The robot doesn't fit where it starts. Drag it to a free spot.", 'warn'); S.out = []; P.out.textContent = ''; setupStage(); S.changed = false; S.driverOnly = driverOnly;
  let setup, user; try { setup = parse(setupSource(S.D, S.code)); user = parse(driverOnly ? '' : S.src); } catch (e) { say('error', 'VIQCAD could not set this robot up: ' + e.message); return false; }
  S.sim.onNote = note; const g = P.screen.getContext('2d'); g.setTransform(P.screen.width / 160, 0, 0, P.screen.height / 108, 0, 0); S.world = new World(S.sim, S.D, { print: (t) => say('out', t), clear: () => { S.out = []; P.out.textContent = ''; }, screenCtx: g, held: (b) => S.held.has(b) || S.padHeld?.has(b), axis: (a) => axisNow(a), sound: beep, note: playNote });
  S.world.runner.breaks = driverOnly ? new Set() : S.breaks; S.world.start(setup, user); S.base = new Set(S.world.interp.globals.keys()); S.acc = 0; S.quietFor = 0; S.endT = 0; if (S.world.runner.error) { fail(); return true; } if (paused) S.world.runner.step(); S.state = 'run'; state(); return true;
}
function run() { if (S.state === 'run') return pause(); if (S.state === 'pause') { S.world.runner.resume(); S.state = 'run'; state(); return; } start(); }
function pause() { if (S.state !== 'run') return; S.world.runner.paused = true; S.world.runner.at = S.world.runner.threads.find((t) => !t.done && !t.quiet) || null; S.state = 'pause'; state(); }
function step() { if (S.state === 'idle' || S.state === 'done' || S.state === 'error') { start({ paused: true }); return; } S.world.runner.step(); S.state = 'run'; state(); }
/** Stop the program. The robot stays where it got to, so you can look; back = put it at its start again. */
function stop(back = false) { const was = S.world; if (S.driverOnly) padOff(); S.world = null; S.state = 'idle'; S.driverOnly = false; beep(null); if (was) { mark(null); if (S.sim) for (let m = 0; m < S.sim.nm; m++) S.sim.halt(m, 'BRAKE'); } if (back && S.sim && S.on && (was || S.moved)) { setupStage(); S.moved = false; } if (P.bar) state(); }
function fail() { padOff(); const e = S.world.runner.error; S.state = 'error'; if (e.cause) console.error(e.cause); const quiet = e.thread?.quiet; say('error', e.message, quiet ? null : e.line); if (!quiet && e.line) { mark(new Set([e.line])); goto(e.line, null); S.errLine = e.line; } state(); }

function frame(dt) {
  if (!S.on || !S.sim) return; padPoll(); const w = S.world;
  if (w && S.state === 'run') {
    S.acc = Math.min(0.25, S.acc + dt * ui.speed); const t0 = performance.now(); let n = 0; while (S.acc >= DT) { S.acc -= DT; n++; const ok = w.tick(); if (!ok) { S.acc = 0; if (w.runner.error) fail(); else { S.state = 'pause'; state(); const l = w.runner.at?.line; if (l) goto(l, null); } break; } if (w.idle && !S.padOn && !w.live) { S.quietFor += DT; if (S.quietFor > 0.25) { finish(); break; } } else S.quietFor = 0; if (performance.now() - t0 > 12) { S.acc = 0; break; } } S.moved = true; S.stage.draw(w);
    if (S.state === 'run' || S.state === 'pause') { const ls = new Set(w.runner.threads.filter((t) => !t.done && !t.quiet && t.line).map((t) => t.line)); const k = [...ls].join(); if (k !== S.lk) { S.lk = k; mark(ls); } }
  } else S.stage.draw(w);
  const now = performance.now(); if (now - (S.hud || 0) > 90) { S.hud = now; live(); }
}
function finish() { S.state = 'done'; S.endT = S.sim.t; mark(null); S.lk = ''; say('ok', `Finished in ${Math.max(0, S.sim.t - 0.25).toFixed(1)} s.`); state(); }
function mark(ls) { S.lk = ls ? [...ls].join() : ''; for (const v of [S.blocks, S.editor, S.flow]) v?.markRun(ls); }
/** Show a line in whichever program views are open; view: open that one if none is. */
function goto(line, view) { if (view && !ui.views.includes(view)) setView(0, view); for (const [k, v] of [['blocks', S.blocks], ['python', S.editor], ['flow', S.flow]]) if (ui.views.includes(k)) { if (view === null) v.reveal(line); else if (k === 'python') v.goto(line, view === 'python'); else v.goto(line); } }

// ---------------- sound ----------------
let AC = null; function tone(f, t, d, type = 'square', vol = 0.04) { try { AC ||= new AudioContext(); const o = AC.createOscillator(), g = AC.createGain(); o.type = type; o.frequency.value = f; g.gain.value = vol; o.connect(g).connect(AC.destination); const a = AC.currentTime + t; g.gain.setValueAtTime(vol, a + d * 0.8); g.gain.linearRampToValueAtTime(0, a + d); o.start(a); o.stop(a + d); (S.osc ||= []).push(o); o.onended = () => { S.osc = S.osc.filter((x) => x !== o); }; } catch { /* no sound */ } }
const TUNES = { TADA: [[523, 0.1], [659, 0.1], [784, 0.1], [1047, 0.3]], POWER_DOWN: [[600, 0.12], [450, 0.12], [300, 0.25]], FILLUP: [[300, 0.08], [400, 0.08], [500, 0.08], [650, 0.12]], WRONG_WAY: [[220, 0.2], [180, 0.35]], SIREN: [[700, 0.25], [500, 0.25], [700, 0.25], [500, 0.25]], ALARM: [[900, 0.12], [0, 0.06], [900, 0.12], [0, 0.06], [900, 0.12]] };
function beep(name) { if (name == null) { for (const o of S.osc || []) try { o.stop(); } catch { /* already over */ } return; } const k = name.replace(/\d$|_SLOW$/, ''); let t = 0; for (const [f, d] of TUNES[k] || [[660, 0.1], [880, 0.14]]) { if (f) tone(f, t, d); t += d; } }
function playNote(oct, n, ms) { const semi = [0, 2, 4, 5, 7, 9, 11][Math.max(0, Math.min(6, Math.trunc(n)))]; tone(261.63 * 2 ** (Math.max(1, Math.min(7, oct)) - 4 + semi / 12), 0, Math.max(0.03, ms / 1000)); }

// ---------------- the page ----------------
function build() {
  if (S.built) return; S.built = true; const pane = el('section', { id: 'codepane', class: 'panel' }); document.querySelector('#app').insertBefore(pane, document.querySelector('#viewport'));
  P.undo = el('button', { class: 'icon-btn', title: 'Undo', onclick: () => travel(-1), html: I.undo }); P.redo = el('button', { class: 'icon-btn', title: 'Redo', onclick: () => travel(1), html: I.redo }); P.split = el('button', { class: 'icon-btn toggle', title: 'Two views side by side', onclick: () => { if (ui.views.length > 1) ui.views.length = 1; else ui.views.push(ui.views[0] === 'python' ? 'blocks' : 'python'); if (ui.views.length > 1 && ui.w < 0.6) { ui.w = 0.62; sizePane(); } else if (ui.views.length === 1 && ui.w > 0.6) { ui.w = 0.5; sizePane(); } layout(); saveUI(); }, html: I.split });
  P.head = el('div', { class: 'cp-head' }, P.undo, P.redo, el('span', { class: 'grow' }), P.split, el('button', { class: 'btn small', onclick: (e) => below(e, exampleItems()) }, 'Examples'), el('button', { class: 'btn small', onclick: (e) => below(e, programItems()) }, 'Program ▾')); P.slots = el('div', { class: 'cp-slots' });
  P.out = el('div', { class: 'cp-out', onclick: (e) => { const l = e.target.closest('[data-line]'); if (l) goto(+l.dataset.line, 'python'); } }); P.vars = el('div', { class: 'cp-vars' }); P.conTabs = el('div', { class: 'cp-ctabs' }, ...[['out', 'Console'], ['vars', 'Variables']].map(([k, l]) => el('button', { 'data-k': k, onclick: () => { ui.bottom = k; layout(); saveUI(); } }, l)), el('span', { class: 'grow' }), el('button', { title: 'Clear the console', onclick: () => { S.out = []; P.out.textContent = ''; } }, 'Clear'));
  P.con = el('div', { class: 'cp-con' }, el('div', { class: 'cp-hsz' }), P.conTabs, P.out, P.vars); const vs = el('div', { class: 'cp-vsz' }); pane.append(P.head, P.slots, P.con, vs); dragBar(vs, (e) => { ui.w = Math.max(0.25, Math.min(0.75, e.clientX / innerWidth)); sizePane(); }); dragBar(P.con.firstChild, (e) => { ui.con = Math.max(60, Math.min(pane.clientHeight - 220, pane.getBoundingClientRect().bottom - e.clientY)); P.con.style.height = ui.con + 'px'; });
  const api = { mod: () => S.mod, ctx: () => S.ctx, commit: fromBlocks, breaks: S.breaks, toggleBreak, show: (l, v) => goto(l, v), change: (t, typed) => setSource(t, { from: 'python', coalesce: typed }), undo: () => travel(-1), redo: () => travel(1) }; const h = document.createElement('div');
  S.blocks = new Blocks(h, api); S.flow = new Flow(h, api); S.editor = new Editor(h, api); P.robot = el('div', { class: 'rb-root' }); P.view = { blocks: S.blocks.root, python: S.editor.root, flow: S.flow.root, robot: P.robot };
  // over the 3D view
  const b = (html, title, run, cls = '') => el('button', { class: 'cv-b ' + cls, title, onclick: (e) => { e.currentTarget.blur(); run(e); }, html }); P.runB = b('', 'Run (Space or ⌘Enter)', run, 'go'); P.stepB = b(I.step, 'Run one line', step); P.stopB = b(I.stop, 'Stop', () => stop()); P.backB = b(I.reset, 'Put the robot back at its start', () => { const again = S.padOn && S.driverOnly; S.moved = true; stop(true); if (again) padToggle(true); }); P.time = el('span', { class: 'cv-t' }, '0.0 s'); P.speed = el('select', { class: 'sel small', title: 'How fast the simulation runs', onchange: (e) => { ui.speed = +e.target.value; saveUI(); e.target.blur(); } }, [[0.25, '¼×'], [0.5, '½×'], [1, 'Real speed'], [2, '2×'], [4, '4×']].map(([v, l]) => el('option', { value: v, selected: v === ui.speed }, l)));
  P.bar = el('div', { class: 'cv-bar' }, P.runB, P.stepB, P.stopB, P.backB, el('span', { class: 'vsep' }), P.speed, P.time); P.padB = b(I.pad + '<span>Drive</span>', 'Drive with the keyboard or a gamepad', () => padToggle(), 'txt');
  P.opts = el('div', { class: 'cv-bar' }, P.padB, el('button', { class: 'cv-b txt', onclick: (e) => below(e, startItems()) }, 'Start ▾'), el('button', { class: 'cv-b txt', onclick: (e) => below(e, camItems()) }, 'Camera ▾')); P.msg = el('div', { class: 'cv-msg' }); P.screen = el('canvas', { width: 480, height: 324, class: 'lv-scr' }); P.live = el('div', { class: 'cv-live' }); P.pad = el('div', { class: 'cv-pad' }); buildPad();
  P.over = el('div', { class: 'cv' }, el('div', { class: 'cv-top' }, P.bar, P.opts, P.msg), P.live, P.pad); document.querySelector('#viewport').append(P.over); layout();
}
function dragBar(h, f) { h.addEventListener('pointerdown', (e) => { e.preventDefault(); h.setPointerCapture(e.pointerId); const m = (x) => f(x); const u = () => { h.removeEventListener('pointermove', m); h.removeEventListener('pointerup', u); h.removeEventListener('pointercancel', u); saveUI(); }; h.addEventListener('pointermove', m); h.addEventListener('pointerup', u); h.addEventListener('pointercancel', u); }); }
function sizePane() { document.querySelector('#app').style.setProperty('--code-w', Math.round(ui.w * 1000) / 10 + 'vw'); }
function setView(i, k) { const o = ui.views.indexOf(k); if (o >= 0 && o !== i) ui.views[o] = ui.views[i]; ui.views[i] = k; layout(); saveUI(); }
function layout() {
  ui.views = ui.views.filter((v) => P.view[v]); if (!ui.views.length) ui.views = ['blocks']; P.split.classList.toggle('on', ui.views.length > 1); P.slots.replaceChildren(...ui.views.map((v, i) => el('div', { class: 'cp-slot' }, el('div', { class: 'tabs' }, VIEWS.map(([k, l]) => el('button', { class: 'tab' + (k === v ? ' on' : ''), 'data-v': k, onclick: () => setView(i, k) }, l))), P.view[v]))); P.con.style.height = ui.con + 'px'; const bt = ui.bottom === 'vars' ? 'vars' : 'out'; for (const b of P.conTabs.querySelectorAll('[data-k]')) b.classList.toggle('on', b.dataset.k === bt); P.out.hidden = bt !== 'out'; P.vars.hidden = bt !== 'vars'; if (S.mod) paint();
}
/** Redraw the views that are open (the one being typed in keeps its own text). */
function paint(from) {
  if (!S.on || !S.ctx) return; const on = new Set(ui.views); if (on.has('python')) { if (from !== 'python') S.editor.set(S.src); S.editor.problem(S.problem, S.warns); S.editor.markRun(S.blocks.running); } if (on.has('blocks')) S.blocks.render(S.problem); if (on.has('flow')) S.flow.render(S.problem); if (on.has('robot')) paintRobot(); undoButtons(); state();
}
function toggleBreak(l) { S.breaks.has(l) ? S.breaks.delete(l) : S.breaks.add(l); if (S.world) S.world.runner.breaks = S.breaks; paint(); }

/** Add to the console. Printed text is drawn once per frame, so a program that prints in a tight loop can't freeze the page. */
function say(kind, text, line) {
  if (kind === 'out') { const parts = text.split('\n'); parts.forEach((t, i) => { const end = i === parts.length - 1; let row = S.out[S.out.length - 1]; if (!(i === 0 && row?.open)) { if (end && !t) return; row = { kind, text: '' }; S.out.push(row); } if (row.text.length < 5000) row.text += t; row.open = end; row.dirty = true; }); } else { const last = S.out[S.out.length - 1]; if (last) last.open = false; S.out.push({ kind, text, line, dirty: true }); }
  while (S.out.length > 500) S.out.shift().el?.remove(); if (kind === 'error' && ui.bottom === 'vars') { ui.bottom = 'out'; layout(); } if (kind === 'out') S.flush ||= requestAnimationFrame(drawOut); else drawOut();
}
function drawOut() {
  if (S.flush) cancelAnimationFrame(S.flush); S.flush = 0; for (const r of S.out) { if (!r.dirty) continue; r.dirty = false; if (!r.el) { r.el = el('div', { class: 'o ' + (r.kind === 'out' ? '' : r.kind), ...(r.line ? { 'data-line': r.line } : {}) }); P.out.append(r.el); } r.el.textContent = r.text || '\u200b'; if (r.line) r.el.prepend(el('b', {}, `Line ${r.line}: `)); } P.out.scrollTop = P.out.scrollHeight;
}
function state() {
  if (!P.bar || !S.R || !S.D) return; const s = S.state; P.runB.innerHTML = s === 'run' ? I.pause + '<span>Pause</span>' : I.play + `<span>${s === 'pause' ? 'Go on' : 'Run'}</span>`; P.runB.classList.toggle('on', s === 'run'); P.stopB.disabled = !S.world || s === 'done' || s === 'error'; P.padB.classList.toggle('on', !!S.padOn); const at = S.world?.runner.at; const m = S.problem && s === 'idle' ? ['bad', `Line ${S.problem.line}: ${S.problem.message}`] : s === 'pause' ? ['hold', at?.line ? `Paused before line ${at.line}` : 'Paused'] : s === 'error' ? ['bad', S.world.runner.error.line && !S.world.runner.error.thread?.quiet ? `Stopped at line ${S.world.runner.error.line}: ${S.world.runner.error.message}` : S.world.runner.error.message] : S.changed && s === 'run' ? ['hold', 'You changed the program. Stop and run again to use it.'] : !S.R.parts ? ['hold', 'Build a robot first: this program has nothing to move.'] : s === 'idle' && !S.D.drive && S.R.nm ? ['hold', 'No drivetrain found: VIQCAD needs a motor turning the wheels on each side.'] : null; P.msg.className = 'cv-msg ' + (m ? 'on ' + m[0] : ''); P.msg.textContent = m ? m[1] : '';
}

// ---------------- live values ----------------
function reading(d) {
  const s = S.sim; if (d.kind === 'Motor') { const o = s.motors[d.m]; const sg = d.rev ? -1 : 1; return `${Math.round((o.ang * sg * 180) / Math.PI)}°` + (Math.abs(o.w) > 0.05 ? ` · ${Math.round((o.w * sg * 60) / (2 * Math.PI))} rpm` : ''); }
  if (d.kind === 'Distance' || d.kind === 'Sonar') { const h = s.distance(d, d.kind === 'Sonar' ? 1000 : 2000); return h ? `${Math.round(h.t)} mm` : 'nothing'; } if (d.kind === 'Optical' || d.kind === 'ColorSensor') { const { p, d: dir } = s.eye(d); const h = s.cast(p, dir, 57); return h ? (h.color && h.color !== 'FLOOR' ? h.color.toLowerCase() : h.name) : 'nothing'; } if (d.kind === 'Bumper') return s.bumped(d) || S.world?.pressed.has(d.uid) ? 'pressed' : 'not pressed'; if (d.kind === 'Touchled') return S.world?.pressed.has(d.uid) ? 'touched' : 'not touched'; if (d.kind === 'Gyro') return `${Math.round((((s.rotation || 0) % 360) + 360) % 360)}°`; return '';
}
function live() {
  if (!S.D) return; P.time.textContent = (S.world ? S.sim.t : 0).toFixed(1) + ' s'; const scr = S.world?.screen.used; const rows = [...S.D.order, ...S.D.sensors]; const key = rows.map((d) => d.name + d.port).join() + ui.live + !!scr + S.D.groups.length; if (key !== S.liveKey) { S.liveKey = key; P.lv = new Map(); P.live.replaceChildren(el('button', { class: 'lv-h', onclick: () => { ui.live = !ui.live; saveUI(); live(); } }, (ui.live ? '▾ ' : '▸ ') + 'Live'), ...(ui.live ? [scr ? P.screen : null, el('div', { class: 'lv-r' }, el('span', {}, 'heading'), P.lvh = el('b', {}))].filter(Boolean) : []), ...(ui.live ? rows.map((d) => { const v = el('b'); P.lv.set(d, v); return el('div', { class: 'lv-r' }, el('i', {}, d.port || '–'), el('span', {}, d.name), v); }) : [])); if (!ui.live) P.lvh = null; }
  if (ui.live) { const set = (n, t) => { if (n.textContent !== t) n.textContent = t; }; if (P.lvh) set(P.lvh, Math.round((((S.sim.rotation || 0) % 360) + 360) % 360) % 360 + '°'); for (const [d, v] of P.lv) set(v, reading(d)); } if (ui.bottom === 'vars') vars(); if (ui.views.includes('robot')) for (const [d, v] of P.rv || []) { const t = reading(d); if (v.textContent !== t) v.textContent = t; }
}
function vars() {
  const w = S.world; if (!w) { if (P.vars.dataset.k !== 'none') { P.vars.dataset.k = 'none'; P.vars.replaceChildren(el('div', { class: 'muted' }, 'Run the program to see its variables here.')); } return; } const rows = []; const ok = (v) => !(v instanceof Func || v instanceof Native || v instanceof Host || (v instanceof Const && /^Ports/.test(v.name))); for (const [k, v] of w.interp.globals) if (!S.base.has(k) && ok(v)) rows.push([k, v, '']); const th = w.runner.at || w.runner.threads.find((t) => !t.done && !t.quiet && t.frames.length); const f = th?.frames[th.frames.length - 1]; if (f) for (const [k, v] of f.env.vars) if (ok(v)) rows.push([k, v, 'in ' + f.name]); const k = rows.map(([a, v, c]) => a + c + repr(v)).join('|'); if (k === P.vars.dataset.k) return; P.vars.dataset.k = k; P.vars.replaceChildren(...(rows.length ? rows.map(([a, v, c]) => el('div', { class: 'vr' }, el('span', {}, a), c ? el('i', {}, c) : null, el('b', {}, repr(v).slice(0, 200)))) : [el('div', { class: 'muted' }, "This program doesn't have any variables yet.")]));
}

// ---------------- Robot view: ports, names, drivetrain, controller ----------------
function reconf(f) { f(); S.code.src = S.src; devices(); compile(); push(); stop(true); setupStage(); paint(); saveSoon(); }
const dev = (u) => (S.code.devices[u] ||= {});
function rename(u, old, v) {
  const n = v.trim().replace(/\s+/g, '_'); if (n === old) return true; const taken = S.sym.has(n) || S.ctx.vars.has(n) || S.ctx.funcs.has(n) || known().includes(n); if (!isName(n) || taken) { toast(taken ? `"${n}" is already used for something else.` : 'Use letters, numbers and _ only, and start with a letter.', 'warn'); return false; } reconf(() => { pinDevices(S.D, S.code); dev(u).name = n; for (const b of BUTTON_PAIRS) if (S.code.controller.buttons[b] === old) S.code.controller.buttons[b] = n; S.src = renameIn(S.src, old, n); }); return true;
}
function setPort(d, p) { reconf(() => { const all = [...S.D.order, ...S.D.sensors]; for (const x of all) dev(x.uid).port = x.port; const o = all.find((x) => x.port === p); if (o) dev(o.uid).port = d.port; dev(d.uid).port = p; }); }
function paintRobot() {
  const { D, R, code } = S; P.rv = new Map(); const at = P.robot.scrollTop; const nameBox = (u, name) => { const i = el('input', { class: 'inp rb-name', value: name, spellcheck: 'false', onkeydown: (e) => { if (e.key === 'Enter') i.blur(); if (e.key === 'Escape') { i.value = name; i.blur(); } }, onchange: () => { if (!rename(u, name, i.value)) i.value = name; } }); return i; };
  const show = (uids) => ({ onpointerenter: () => { glow(uids); }, onpointerleave: () => glow([]) });
  const row = (d) => { const v = el('span', { class: 'rb-v' }, reading(d)); P.rv.set(d, v); return el('div', { class: 'rb-row', ...show([d.uid]) }, el('select', { class: 'sel small', title: 'Smart Port', onchange: (e) => setPort(d, +e.target.value) }, d.port ? null : el('option', { value: 0, selected: true }, '–'), Array.from({ length: PORTS }, (_, i) => el('option', { value: i + 1, selected: d.port === i + 1 }, 'Port ' + (i + 1)))), nameBox(d.uid, d.name), d.kinds?.length > 1 ? el('select', { class: 'sel small', title: 'Which sensor it is on the real robot', onchange: (e) => reconf(() => { dev(d.uid).kind = e.target.value; }) }, d.kinds.map((k) => el('option', { value: k, selected: k === d.kind }, KIND_LABEL[k]))) : d.kind === 'Motor' ? el('label', { class: 'rb-ck', title: 'Swap which way FORWARD turns' }, el('input', { type: 'checkbox', checked: d.rev, onchange: (e) => reconf(() => { dev(d.uid).rev = e.target.checked; }) }), 'reversed') : el('span', { class: 'muted' }, KIND_LABEL[d.kind]), v, d.problem === 'locked' ? el('div', { class: 'rb-warn' }, "Its shaft is locked to the frame, so it can't turn.") : d.problem === 'nothing' ? el('div', { class: 'rb-warn' }, 'No shaft in this motor yet.') : null); };
  const sec = (t, ...k) => el('div', { class: 'rb-sec' }, el('div', { class: 'section-title' }, t), ...k); const kids = []; const names = (l) => l.map((m) => D.motors[m].name).join(', ');
  if (D.drive) { const d = D.drive; const g = d.gear; const gt = Math.abs(g - 1) < 0.02 ? 'straight drive' : g > 1 ? `geared up ${+g.toFixed(2)} : 1` : `geared down 1 : ${+(1 / g).toFixed(2)}`; kids.push(sec('Drivetrain', el('p', { class: 'muted' }, 'Measured from your CAD, so "drive for 200 mm" is right for this robot.'), el('div', { class: 'kv' }, el('div', {}, 'Left side'), el('div', {}, names(d.left)), el('div', {}, 'Right side'), el('div', {}, names(d.right)), el('div', {}, 'One motor turn'), el('div', {}, `${d.travel.toFixed(0)} mm (${gt})`), el('div', {}, 'Left to right wheels'), el('div', {}, `${d.track.toFixed(0)} mm`), el('div', {}, 'Front to back wheels'), el('div', {}, `${d.base.toFixed(0)} mm`)), d.uneven ? el('div', { class: 'rb-warn' }, 'The left and right wheels are geared differently, so it will not drive straight.') : null, el('div', { class: 'rowflex wrap', style: { marginTop: '10px' } }, el('button', { class: 'btn small', title: 'The yellow arrow in the 3D view points to the front', onclick: () => reconf(() => { S.code.front = -S.code.front; }) }, 'Swap front and back'), el('label', { class: 'rb-ck', title: 'Uses the gyro inside the 2nd gen Brain for turns' }, el('input', { type: 'checkbox', checked: code.gyro, onchange: (e) => reconf(() => { S.code.gyro = e.target.checked; }) }), 'Turn using the Brain gyro')))); }
  else kids.push(sec('Drivetrain', el('p', { class: 'muted' }, R.nm ? 'VIQCAD found no motors that turn wheels on a left and a right side, so there is no drivetrain. Motor commands still work.' : 'This robot has no Smart Motors yet. Add them in Build.')));
  const drv = D.order.filter((d) => d.role), mech = D.order.filter((d) => !d.role); if (drv.length) kids.push(sec('Drive motors', ...drv.map(row))); if (mech.length) kids.push(sec('Other motors', ...D.groups.map((g) => el('div', { class: 'rb-row grp', ...show(g.members.map((m) => D.motors[m].uid)) }, el('span', { class: 'rb-g' }, 'Group'), nameBox(g.key, g.name), el('span', { class: 'muted' }, `${names(g.members)} are geared together`))), ...mech.map(row))); if (D.sensors.length) kids.push(sec('Sensors', ...D.sensors.map(row)));
  const opts = [...D.groups.map((g) => g.name), ...mech.filter((d) => !d.group).map((d) => d.name)]; const cc = code.controller; kids.push(sec('Controller', D.drive ? el('div', { class: 'rb-row' }, el('span', { class: 'rb-l' }, 'Sticks'), el('select', { class: 'sel small', onchange: (e) => reconf(() => { cc.mode = e.target.value; }) }, Object.entries(CONTROLLER_MODES).map(([k, l]) => el('option', { value: k, selected: cc.mode === k }, l)))) : null, ...(opts.length ? BUTTON_PAIRS.map((b) => el('div', { class: 'rb-row' }, el('span', { class: 'rb-l' }, `${b} up / down`), el('select', { class: 'sel small', onchange: (e) => reconf(() => { if (e.target.value) cc.buttons[b] = e.target.value; else delete cc.buttons[b]; }) }, el('option', { value: '' }, 'nothing'), opts.map((n) => el('option', { value: n, selected: cc.buttons[b] === n }, 'spins ' + n))))) : []), el('p', { class: 'muted' }, 'Works any time the program runs, unless it sets remote_control_code_enabled = False.')));
  kids.push(sec('On the real robot', el('p', { class: 'muted' }, 'Plug each cable into the port shown here. The first time, check that every motor turns the right way: if one goes backwards, tick "reversed".'), el('button', { class: 'btn small', onclick: copyAll }, 'Copy the program for VEXcode'))); P.robot.replaceChildren(...kids); P.robot.scrollTop = at;
}
function glow(uids) { vp.outline.selectedObjects = uids.map((u) => vp.meshes.get(u)).filter(Boolean); vp.needsRender = true; }

// ---------------- menus ----------------
function startItems() { const at = S.code.start?.k || 'red'; const go = (k) => () => { S.code.start = { k }; if (S.code.field === false) { S.code.field = true; showField(); } S.moved = true; stop(true); S.stage.frame(); saveSoon(); }; const on = S.code.field !== false; return [{ header: 'Where the robot starts' }, ...Object.entries(STARTS).map(([k, v]) => ({ label: (on && at === k ? '✓ ' : '') + v.label, run: go(k) })), { label: (at === 'custom' ? '✓ ' : '') + 'Drag the robot to move it', disabled: true }, { label: 'Turn it 90° right', run: () => turnStart(-90) }, { label: 'Turn it 90° left', run: () => turnStart(90) }, '-', { header: 'Floor' }, { label: (on ? '✓ ' : '') + 'Level Up field', run: () => { S.code.field = true; S.moved = true; stop(true); showField(); saveSoon(); } }, { label: (on ? '' : '✓ ') + 'Empty floor', run: () => { S.code.field = false; S.code.start = null; S.moved = true; stop(true); showField(); S.stage.frame(); saveSoon(); } }, { label: (S.code.bags !== false && on ? '✓ ' : '') + 'Bean bags', disabled: !on, run: () => { S.code.bags = S.code.bags === false; S.moved = true; stop(true); saveSoon(); } }]; }
function turnStart(d) { S.moved = true; stop(true); const c = S.sim.centre(); S.sim.place(c.x, c.y, Math.round((c.yaw + d) / 5) * 5); keepStart(); }
function keepStart() { const c = S.sim.centre(); S.code.start = { k: 'custom', x: Math.round(c.x * 10) / 10, y: Math.round(c.y * 10) / 10, yaw: Math.round(c.yaw * 100) / 100 }; S.stage.draw(null, true); saveSoon(); }
const camItems = () => [['follow', 'Follow the robot'], ['field', 'Whole field'], ['top', 'From above'], ['free', 'Leave it to me']].map(([k, l]) => ({ label: (ui.cam === k ? '✓ ' : '') + l, run: () => { ui.cam = k; k === 'free' ? (S.stage.cam = k) : S.stage.setCam(k); saveUI(); } }));
function exampleItems() {
  const { drive, sensors, groups, order } = S.D; const mech = groups[0]?.name || order.find((d) => !d.role)?.name; const by = (...k) => sensors.find((s) => k.includes(s.kind)); const dist = by('Distance', 'Sonar'), bump = by('Bumper'), led = by('Touchled'), eye = by('Optical'); const L = []; const add = (label, src) => L.push({ label, run: () => { replaceAll(src); toast(`Loaded "${label}". Undo brings your program back.`); } }); const dm = dist && `${dist.name}.${dist.kind === 'Sonar' ? 'distance' : 'object_distance'}(MM)`;
  if (drive) { add('Drive a square', '# Drive a square.\nfor side in range(4):\n    drivetrain.drive_for(FORWARD, 300, MM)\n    drivetrain.turn_for(RIGHT, 90, DEGREES)\n'); if (dist) add('Stop before the wall', `# Drive until something is closer than 150 mm.\ndrivetrain.drive(FORWARD)\nwhile ${dm} > 150:\n    wait(20, MSEC)\ndrivetrain.stop()\nprint("stopped at", ${dm}, "mm")\n`); if (bump) add('Back up when it bumps', `# Drive, and back away from anything the bumper hits.\nwhile True:\n    drivetrain.drive(FORWARD)\n    if ${bump.name}.pressing():\n        drivetrain.drive_for(REVERSE, 150, MM)\n        drivetrain.turn_for(RIGHT, 90, DEGREES)\n    wait(20, MSEC)\n`); add('Give up when stuck', '# Push on, but never for more than 2 seconds.\ndrivetrain.set_timeout(2, SECONDS)\ndrivetrain.drive_for(FORWARD, 2000, MM)\nprint("heading", drivetrain.heading(DEGREES))\n'); }
  if (mech) add(`Move ${mech}`, `# Move ${mech} there and back.\n${mech}.set_velocity(40, PERCENT)\n${mech}.set_stopping(HOLD)\n${mech}.spin_for(FORWARD, 180, DEGREES)\nwait(1, SECONDS)\n${mech}.spin_for(REVERSE, 180, DEGREES)\n`); if (mech && drive) add('Two things at once', `# Drive and move ${mech} at the same time.\ndef lift():\n    ${mech}.spin_for(FORWARD, 180, DEGREES)\n\nThread(lift)\ndrivetrain.drive_for(FORWARD, 400, MM)\n`); if (drive) add('A move on a button', '# Click Drive, then press L up (R on the keyboard) for a quick turn around.\ndef spin_around():\n    global remote_control_code_enabled\n    remote_control_code_enabled = False\n    drivetrain.turn_for(RIGHT, 180, DEGREES)\n    remote_control_code_enabled = True\n\ncontroller.buttonLUp.pressed(spin_around)\n'); if (eye) add('Say what colour it sees', `while True:\n    if ${eye.name}.is_near_object():\n        print(${eye.name}.color())\n    wait(0.5, SECONDS)\n`); if (led) add('Traffic light', `for color in [Color.GREEN, Color.YELLOW, Color.RED]:\n    ${led.name}.set_color(color)\n    wait(1, SECONDS)\n${led.name}.off()\n`); add('Count down', 'for i in range(3):\n    brain.screen.clear_screen()\n    brain.screen.print(3 - i)\n    wait(1, SECONDS)\nbrain.screen.clear_screen()\nbrain.screen.print("Go!")\nbrain.play_sound(SoundType.TADA)\n'); return L;
}
const programItems = () => [{ label: 'New program', run: () => { replaceAll('# My program\n'); } }, { label: 'Open Python…', run: importPy }, '-', { label: 'Copy the program for VEXcode', run: copyAll }, { label: 'Save as Python (.py)', run: () => { download(fileName() + '.py', full(), 'text/x-python'); } }, { label: 'See all of it, with the robot setup', run: seeAll }];
const fileName = () => (doc.name || 'robot').replace(/[\\/:*?"<>|]/g, '_'); const TOP = '# ---- robot setup, written by VIQCAD from the CAD ----', MID = '# ---- the program ----'; const full = () => `${TOP}\n${setupSource(S.D, S.code)}\n${MID}\n${S.src}`;
async function copyAll() { if (S.problem) toast(`Copied, but line ${S.problem.line} still has a mistake.`, 'warn', 4000); const t = full(); let ok = false; try { await navigator.clipboard.writeText(t); ok = true; } catch { const a = el('textarea', { style: { position: 'fixed', opacity: 0 } }); a.value = t; document.body.append(a); a.select(); try { ok = document.execCommand('copy'); } catch { /* shown below */ } a.remove(); } if (!ok) { seeAll(); return; } modal('Copied', el('div', { class: 'cp-help' }, el('p', {}, 'The whole program is on the clipboard, robot setup included.'), el('ol', {}, el('li', {}, 'In VEXcode IQ, make a new Python project for the 2nd gen Brain.'), el('li', {}, 'Select everything in it and paste.'), el('li', {}, 'Check the ports match your robot (they are listed under Robot), then download it to the Brain.'))), { width: 440, actions: [{ label: 'OK', primary: true }] }); }
function seeAll() { const t = el('textarea', { class: 'cp-all', readonly: true, spellcheck: 'false' }); t.value = full(); modal('The whole program', t, { width: 760, actions: [{ label: 'Copy', run: () => { copyAll(); } }, { label: 'Close', primary: true }] }); }
async function importPy() { const f = await pickFile('.py,.iqpython,.txt'); if (!f) return; try { importText(new TextDecoder().decode(f.bytes), f.name); } catch (e) { toast('Could not read that file: ' + e.message, 'error', 5000); } }
/** Takes our own .py files, VEXcode's .iqpython projects and plain Python. Ports and names set up in VEXcode carry over. */
function importText(text, name = 'program') {
  text = text.replace(/\r\n?/g, '\n').replace(/^\ufeff/, ''); if (/\.iqpython$/i.test(name) || /^\s*\{[\s\S]*"textContent"/.test(text)) { const j = JSON.parse(text); if (typeof j.textContent !== 'string') throw new Error('this VEXcode project has no Python in it. (Block projects can\'t be opened yet.)'); text = j.textContent.replace(/\r\n?/g, '\n'); }
  let setup = '', body = text; const i = text.indexOf(MID); if (i >= 0) { setup = text.slice(0, i); body = text.slice(i + MID.length).replace(/^\n/, ''); } else { const m = /^#region VEXcode Generated Robot Configuration[^\n]*\n([\s\S]*?)^#endregion VEXcode Generated Robot Configuration[^\n]*\n?/m.exec(text); if (m) { setup = m[1]; body = text.slice(0, m.index) + text.slice(m.index + m[0].length); } }
  body = body.replace(/^from vex import \*\s*\n/m, '').replace(/^#\s*Library imports\s*\n/im, '').replace(/^\n+/, ''); if (!body.trim()) body = '# This file had no program in it.\n'; let moved = 0; if (setup) moved = adopt(setup); S.changed = false; replaceAll(body.endsWith('\n') ? body : body + '\n'); stop(true); setupStage(); paint(); toast(`Opened ${name}` + (moved ? `. ${moved} port${moved === 1 ? '' : 's'} and names came with it.` : '.'), 'info', 4000); if (S.problem) say('error', S.problem.message, S.problem.line);
}
/** Match devices from a program's setup to the ones in the CAD: drive motors to their side, the rest in order. */
function adopt(setup) {
  const got = []; const grp = {}; for (const m of setup.matchAll(/^(\w+)\s*=\s*(\w+)\(([^\n]*)\)\s*$/gm)) { const [, name, kind, args] = m; const p = /Ports\.PORT(\d+)/.exec(args); if (p) got.push({ name, kind, port: +p[1], rev: /,\s*True\s*$/.test(args) }); else if (kind === 'MotorGroup') grp[name] = args.split(',').map((x) => x.trim()); else if (/^(SmartDrive|DriveTrain)$/.test(kind)) grp.$drive = args.split(',').map((x) => x.trim()).slice(0, 2); }
  const ex = (n) => (grp[n] ? grp[n].flatMap(ex) : [n]); const [L, R] = (grp.$drive || []).map(ex); const D = S.D; let n = 0; const pairs = []; const take = (d, g) => { if (d && g) { pairs.push([d, g]); g.used = true; } }; const motors = got.filter((g) => g.kind === 'Motor'); D.drive?.left.forEach((m, i) => take(D.motors[m], motors.find((g) => g.name === L?.[i]))); D.drive?.right.forEach((m, i) => take(D.motors[m], motors.find((g) => g.name === R?.[i]))); const rest = motors.filter((g) => !g.used && !L?.includes(g.name) && !R?.includes(g.name)); D.order.filter((d) => !d.role).forEach((d, i) => take(d, rest[i])); for (const d of D.sensors) take(d, got.find((g) => !g.used && d.kinds.includes(g.kind)));
  const all = () => new Map([...S.D.order, ...S.D.sensors].map((d) => [d.uid, d.name]).concat(S.D.groups.map((g) => [g.key, g.name]))); const was = all();
  // the file's names and ports win over ones other devices had
  const theirs = new Set(pairs.map(([d]) => d.uid)); for (const [u, o] of Object.entries(S.code.devices)) if (!theirs.has(u)) { if (pairs.some(([, g]) => g.name === o.name) || grp[o.name]) delete o.name; if (pairs.some(([, g]) => g.port === o.port)) delete o.port; }
  const names = new Set(), ports = new Set(); for (const [d, g] of pairs) { if (g.port < 1 || g.port > PORTS || ports.has(g.port)) continue; const o = dev(d.uid); o.port = g.port; ports.add(g.port); if (isName(g.name) && !names.has(g.name)) { o.name = g.name; names.add(g.name); } if (d.kinds) o.kind = g.kind; else if (!d.role) o.rev = g.rev; n++; } for (const G of D.groups) { const k = Object.keys(grp).find((q) => q !== '$drive' && ex(q).some((x) => pairs.some(([d, g]) => g.name === x && G.members.includes(d.m)))); if (k) dev(G.key).name = k; } S.D = devicesOf(S.R, S.code); S.sym = symbolsOf(S.D, S.code); pinDevices(S.D, S.code); const is = all(); const b = S.code.controller.buttons; const now = new Map([...was].map(([u, o]) => [o, is.get(u)])); for (const k of Object.keys(b)) b[k] = now.get(b[k]) ?? b[k]; return n;
}

// ---------------- mouse on the 3D view ----------------
let grab = null;
function onDown(e) {
  if (!S.on || e.button !== 0) return; closeMenu(); vp.controls.enabled = true; const h = S.stage.hit(e); if (!h) return; const d = S.D.sensors.find((x) => x.uid === h.uid && ['Bumper', 'Touchled'].includes(x.kind)); if (S.world && d && S.state !== 'done') { S.world.pressed.add(d.uid); grab = { d }; vp.controls.enabled = false; return; }
  if (S.world && (S.state === 'run' || S.state === 'pause')) return; const g = S.stage.ground(e); if (!g) return; const c = S.sim.centre(); grab = { x: g.x - c.x, y: g.y - c.y, yaw: c.yaw, px: e.clientX, py: e.clientY }; vp.controls.enabled = false;
}
function onMove(e) { if (!S.on || !grab || grab.d) return; if (!grab.go) { if (Math.hypot(e.clientX - grab.px, e.clientY - grab.py) < 5) return; grab.go = true; if (S.world || S.moved) { const c = S.sim.centre(); S.world = null; S.state = 'idle'; S.moved = false; setupStage(); S.sim.place(c.x, c.y, c.yaw); state(); } S.stage.cam = 'free'; } const g = S.stage.ground(e); if (!g) return; const lim = S.code.field === false ? 5000 : 1230; S.sim.place(Math.max(-lim, Math.min(lim, g.x - grab.x)), Math.max(-lim, Math.min(lim, g.y - grab.y)), grab.yaw); S.stage.draw(null); }
function onUp() { if (!grab) return; const g = grab; grab = null; vp.controls.enabled = true; if (!S.on) return; if (g.d) { S.world?.pressed.delete(g.d.uid); return; } S.stage.cam = ui.cam; S.stage.fc = null; if (g.go) keepStart(); }
function onMenu(e) { if (!S.on) return; e.preventDefault(); if (S.world && S.state !== 'done' && S.state !== 'error') return; if (S.stage.hit(e)) openMenu(startItems(), e.clientX, e.clientY); }

// ---------------- controller ----------------
const BTN = [['LUp', 'L ▲', 'R'], ['LDown', 'L ▼', 'F'], ['EUp', 'E ▲', 'T'], ['EDown', 'E ▼', 'G'], ['FUp', 'F ▲', 'Y'], ['FDown', 'F ▼', 'H'], ['RUp', 'R ▲', 'U'], ['RDown', 'R ▼', 'J']]; const KEYB = Object.fromEntries(BTN.map(([b, , k]) => ['Key' + k, b])); const STICK = { KeyW: ['A', 1], KeyS: ['A', -1], KeyA: ['B', -1], KeyD: ['B', 1], ArrowUp: ['D', 1], ArrowDown: ['D', -1], ArrowLeft: ['C', -1], ArrowRight: ['C', 1] };
function axisNow(a) { let v = 0; for (const k of S.keys) if (STICK[k]?.[0] === a) v += STICK[k][1] * (S.slow ? 45 : 100); v += S.axes[a] + (S.padAxes?.[a] || 0); return Math.max(-100, Math.min(100, v)); }
function buildPad() {
  const stick = (x, y, lab) => { const dot = el('i'); const s = el('div', { class: 'pd-s', title: lab }, dot); const set = (dx, dy) => { S.axes[x] = Math.round(dx * 100); S.axes[y] = Math.round(-dy * 100); }; s.addEventListener('pointerdown', (e) => { e.preventDefault(); wake(); s.setPointerCapture(e.pointerId); const mv = (q) => { const r = s.getBoundingClientRect(); let dx = (q.clientX - r.left - r.width / 2) / (r.width / 2 - 12), dy = (q.clientY - r.top - r.height / 2) / (r.height / 2 - 12); const l = Math.max(1, Math.hypot(dx, dy)); set(dx / l, dy / l); }; mv(e); const up = () => { set(0, 0); s.removeEventListener('pointermove', mv); s.removeEventListener('pointerup', up); s.removeEventListener('pointercancel', up); }; s.addEventListener('pointermove', mv); s.addEventListener('pointerup', up); s.addEventListener('pointercancel', up); }); return [s, dot]; };
  const [a, da] = stick('B', 'A', 'Left stick'), [b, db] = stick('C', 'D', 'Right stick'); P.dots = [[da, 'B', 'A'], [db, 'C', 'D']]; P.btns = new Map(); const btn = ([k, l, key]) => { const x = el('button', { class: 'pd-b', title: `${l}  (${key} key)`, onpointerdown: (e) => { e.preventDefault(); wake(); x.setPointerCapture(e.pointerId); S.held.add(k); }, onpointerup: () => S.held.delete(k), onpointercancel: () => S.held.delete(k) }, l, el('kbd', {}, key)); P.btns.set(k, x); return x; };
  P.pad.append(el('div', { class: 'pd-c' }, a, el('div', { class: 'muted' }, 'W A S D')), el('div', { class: 'pd-g' }, ...[0, 2, 4, 6, 1, 3, 5, 7].map((i) => btn(BTN[i]))), el('div', { class: 'pd-c' }, b, el('div', { class: 'muted' }, 'arrow keys')));
}
function padOff() { S.padOn = false; P.pad?.classList.remove('on'); S.keys.clear(); S.held.clear(); for (const a of 'ABCD') S.axes[a] = 0; }
/** The pad is open but the program has been stopped: driving starts the robot again. */
function wake() { if (S.padOn && (!S.world || S.state === 'done')) start({ driverOnly: true }); }
function padToggle(on = !S.padOn) { S.padOn = on; P.pad.classList.toggle('on', on); if (on && (!S.world || ['done', 'error'].includes(S.state))) { start({ driverOnly: true }); } else if (!on && S.driverOnly) stop(); state(); }
function padPoll() {
  const g = [...(navigator.getGamepads?.() || [])].find((x) => x?.connected); if (g) { const z = (v) => (Math.abs(v || 0) < 0.08 ? 0 : v * 100); S.padAxes = { B: z(g.axes[0]), A: -z(g.axes[1]), C: z(g.axes[2]), D: -z(g.axes[3]) }; S.padHeld = new Set([[4, 'LUp'], [6, 'LDown'], [5, 'RUp'], [7, 'RDown'], [12, 'EUp'], [13, 'EDown'], [3, 'FUp'], [0, 'FDown'], [10, 'L3'], [11, 'R3']].filter(([i]) => g.buttons[i]?.pressed).map(([, b]) => b)); } else { S.padAxes = null; S.padHeld = null; }
  if (!S.padOn) return; for (const [d, x, y] of P.dots) { const t = `translate(${axisNow(x) * 0.22}px, ${-axisNow(y) * 0.22}px)`; if (d.style.transform !== t) d.style.transform = t; } for (const [k, b] of P.btns) b.classList.toggle('on', S.held.has(k) || !!S.padHeld?.has(k));
}

// ---------------- keys ----------------
const typing = (t) => !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
function onKeyDown(e) {
  if (!S.on || document.querySelector('.modal-back')) return; const mod = modKey(e), k = e.key; const done = () => { e.preventDefault(); e.stopPropagation(); };
  if (mod && k === 'Enter') { document.activeElement?.blur?.(); S.world && S.state !== 'done' && S.state !== 'error' ? stop() : run(); return done(); } if (mod && k.toLowerCase() === 's') { if (typing(e.target)) e.target.blur?.(); files.saveFile(); return done(); } if (mod && k.toLowerCase() === 'z' && e.target !== S.editor.ta && !(typing(e.target) && e.target.tagName === 'INPUT')) { travel(e.shiftKey ? 1 : -1); return done(); }
  if (typing(e.target)) return; if (S.padOn && !mod && !e.altKey) { S.slow = e.shiftKey; if (STICK[e.code]) { if (!e.repeat) wake(); S.keys.add(e.code); return done(); } if (KEYB[e.code]) { if (!e.repeat) wake(); S.held.add(KEYB[e.code]); return done(); } }
  if (!mod && k === ' ') { run(); return done(); } if (mod || document.activeElement === S.blocks.canvas) return; if (k === 'Escape' && S.padOn) { padToggle(false); return done(); } if (['p', 'P', 'c', 'C', '/'].includes(k)) return done();
}
function onKeyUp(e) { S.slow = e.shiftKey; S.keys.delete(e.code); if (KEYB[e.code]) S.held.delete(KEYB[e.code]); }
export { importText, exprText };
