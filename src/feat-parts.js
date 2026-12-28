// Feature: Get VEX parts. VEX shares the CAD model of every VEX IQ part as a free download, but the models are VEX's
// to share, so VIQCAD doesn't include them. This screen sends you to VEX's CAD page, takes the zip or STEP files you
// download, and turns them into VIQCAD parts on this computer (the same conversion as tools/build-parts.mjs, so the
// parts match exactly). Nothing is uploaded anywhere: the files are read, converted and stored right here.
import { el, b64ToBytes, bytesToB64, deflateRaw } from './util.js';
import { modal, toast } from './ui-core.js';
import { catalog, addParts, forgetParts, partCount, partsBundled, isAvailable } from './library.js';
import { store } from './partstore.js';
import { STEP_OPTIONS, partInfo, category, processPart, encodePart, catalogEntry } from './partconv.js';
import { readZip } from './unzip.js';

export const VEX_CAD_PAGE = 'https://kb.vex.com/hc/en-us/articles/360044338912-CAD-Resources-for-VEX-IQ';

// ---------------------------------------------------------------- the STEP reader (loaded only when needed)
let occtP = null;
function script(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = () => resolve(); s.onerror = () => reject(new Error("couldn't load " + src));
    document.head.append(s);
  });
}
function occt() {
  if (!occtP) {
    occtP = (async () => {
      if (!window.occtimportjs) await script('lib/occt/occt-import-js.js');
      if (!window.OCCT_WASM_B64) await script('lib/occt/occt-wasm.js');
      const wasmBinary = b64ToBytes(window.OCCT_WASM_B64);
      delete window.OCCT_WASM_B64;
      return window.occtimportjs({ wasmBinary });
    })();
    occtP.catch(() => { occtP = null; });
  }
  return occtP;
}

// ---------------------------------------------------------------- collecting STEP files from what was given
const isStep = (n) => /\.(step|stp)$/i.test(n);
const isZip = (n) => /\.zip$/i.test(n);
const junk = (path) => /(^|\/)__MACOSX\//.test(path) || /(^|\/)\._/.test(path) || /Simulated Cable/i.test(path);
const split = (path) => { const parts = path.split('/').filter(Boolean); return { base: parts[parts.length - 1] || '', dir: parts[parts.length - 2] || '' }; };

/** Files (from a picker or a drop, with folder paths) -> [{ base, dir, bytes() }] for every STEP inside, zips opened. */
async function collect(fileList, note) {
  const out = [];
  const addZip = async (bytes, label, depth) => {
    let entries;
    try { entries = await readZip(bytes); } catch (e) { note(`Skipped ${label}: ${e.message}.`); return; }
    for (const z of entries) {
      if (junk(z.name)) continue;
      if (isStep(z.name)) out.push({ ...split(z.name), bytes: () => z.bytes() });
      else if (isZip(z.name) && depth < 2) {
        let inner; try { inner = await z.bytes(); } catch (e) { note(`Skipped ${z.name}: ${e.message}.`); continue; }   // the rest of the download is still good
        await addZip(inner, z.name, depth + 1);
      }
    }
  };
  for (const { file, path } of fileList) {
    if (junk(path)) continue;
    if (isStep(path)) out.push({ ...split(path), bytes: async () => new Uint8Array(await file.arrayBuffer()) });
    else if (isZip(path)) await addZip(new Uint8Array(await file.arrayBuffer()), file.name, 0);
  }
  return out;
}

async function fromDrop(dt) {
  // read everything now: a drop's data is gone once the event is over
  const plain = [...dt.files].map((file) => ({ file, path: file.name }));
  const items = [...(dt.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!items.length || !items.some((e) => e.isDirectory)) return plain;
  try { const out = await walkEntries(items); return out.length ? out : plain; } catch (e) { return plain; }
}
async function walkEntries(items) {
  const out = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) { const file = await new Promise((res, rej) => entry.file(res, rej)); out.push({ file, path: prefix + file.name }); return; }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e, prefix + entry.name + '/');
    }
  };
  for (const e of items) await walk(e, '');
  return out;
}

/** Which VIQCAD part each STEP file is, by VEX part number. */
function match(steps) {
  const byNo = new Map(catalog.filter((p) => p.partNo).map((p) => [p.partNo, p]));
  const seen = new Set(), jobs = [], unknown = [];
  for (const s of steps) {
    const info = partInfo(s.base, s.dir);
    let entry = byNo.get(info.partNo);
    if (!entry) { const m = /228-\d{4}(?:-\d{3,4}){0,2}/.exec(s.base) || /228-\d{4}(?:-\d{3,4}){0,2}/.exec(s.dir); if (m) entry = byNo.get(m[0]); }
    const id = entry ? entry.id : (/^228-[\d-]+$/.test(info.partNo || '') ? info.partNo : null);
    if (!id) { unknown.push(s.base); continue; }
    if (seen.has(id)) continue;
    seen.add(id);
    const name = entry ? entry.name : info.name || info.partNo;
    const cat = entry ? entry.cat : category(info.name);
    jobs.push({ step: s, meta: { id, name, partNo: entry ? entry.partNo : info.partNo, cat, file: (s.dir ? s.dir + '/' : '') + s.base }, known: !!entry });
  }
  return { jobs, unknown };
}

// ---------------------------------------------------------------- converting
// A pause that lets the page draw and take clicks. Not setTimeout: browsers slow timers to once a second or less while
// the window is hidden, which would stretch a 5-minute import to many times that.
const chan = new MessageChannel(); const queue = [];
chan.port1.onmessage = () => { const r = queue.shift(); r && r(); };
const breathe = () => new Promise((r) => { queue.push(r); chan.port2.postMessage(0); });
async function convert(jobs, ui) {
  const o = await occt();
  const made = [], extra = [], failed = [];
  let batch = [];
  for (let i = 0; i < jobs.length; i++) {
    if (ui.cancelled) break;
    const { step, meta, known } = jobs[i];
    ui.progress(i, jobs.length, meta.name);
    await breathe();                                         // let the screen update between parts
    try {
      const res = o.ReadStepFile(await step.bytes(), STEP_OPTIONS);
      if (!res.success || !res.meshes.length) throw new Error('no shape in the file');
      const out = processPart(res.meshes, meta.name, meta.cat);
      const z = await deflateRaw(encodePart(meta, out));
      await store.put(meta.id, bytesToB64(z));
      const entry = known ? catalog.find((p) => p.id === meta.id) : catalogEntry(meta, out, Math.round(z.length * 4 / 3 / 1024));
      if (!known) extra.push(entry);
      made.push(entry); batch.push(entry);
      if (batch.length >= 25) { addParts(batch); batch = []; }
    } catch (e) {
      failed.push(`${meta.name}: ${e.message}`);
    }
  }
  if (batch.length) addParts(batch);
  if (extra.length) {
    const { catalog: had } = await store.list();
    const merged = new Map((had || []).map((e) => [e.id, e]));
    for (const e of extra) merged.set(e.id, e);
    await store.putCatalog([...merged.values()]);
  }
  return { made, failed };
}

// ---------------------------------------------------------------- the screen
const nParts = (n, what = 'part') => `${n} ${what}${n === 1 ? '' : 's'}`;
let open_ = null;
function open() {
  if (open_) return;
  const status = el('div', { class: 'gp-status' });
  const bar = el('div', { class: 'gp-bar' }, el('div', { class: 'gp-fill' }));
  const prog = el('div', { class: 'gp-prog', style: { display: 'none' } }, bar, status);
  const notes = el('div', { class: 'gp-notes small muted' });
  const ui = { cancelled: false, busy: false };
  const fileIn = el('input', { type: 'file', multiple: true, accept: '.zip,.step,.stp', style: { display: 'none' } });
  const dirIn = el('input', { type: 'file', webkitdirectory: true, multiple: true, style: { display: 'none' } });
  const have = () => partsBundled()
    ? 'This copy of VIQCAD already has every part built in.'
    : partCount() ? `You have ${nParts(partCount(), 'VEX part')} ${store.kind === 'app' ? 'on this Mac' : 'in this browser'}. Add more any time.` : 'No parts yet.';
  const haveEl = el('div', { class: 'gp-have' }, have());

  const run = async (fileList) => {
    if (ui.busy || !fileList.length) return;
    ui.busy = true; ui.cancelled = false; notes.textContent = '';
    drop.classList.add('busy'); prog.style.display = '';
    const note = (t) => { notes.append(el('div', {}, t)); };
    try {
      status.textContent = 'Reading what you gave me…';
      const steps = await collect(fileList, note);
      const { jobs, unknown } = match(steps);
      if (!jobs.length) {
        status.textContent = steps.length ? "None of those STEP files are VEX IQ parts VIQCAD knows." : 'No STEP files found. Drop the .zip you downloaded from VEX, or the STEP files inside it.';
        return;
      }
      status.textContent = 'Starting the STEP reader…';
      ui.progress = (i, n, name) => { bar.firstChild.style.width = (100 * i / n).toFixed(1) + '%'; status.textContent = `Making part ${i + 1} of ${n}: ${name}`; };
      const t0 = performance.now();
      const { made, failed } = await convert(jobs, ui);
      bar.firstChild.style.width = '100%';
      const mins = (performance.now() - t0) / 60000;
      status.textContent = ui.cancelled ? `Stopped. Kept the ${nParts(made.length)} made so far.` : `Done: ${nParts(made.length)} made${mins >= 1 ? ` in ${mins.toFixed(0)} min` : ''}.`;
      if (failed.length) note(`${failed.length} couldn't be read: ${failed.slice(0, 6).join('; ')}${failed.length > 6 ? '…' : ''}`);
      if (unknown.length) note(unknown.length === 1 ? "1 STEP file wasn't a VEX IQ part and was left out." : `${unknown.length} STEP files weren't VEX IQ parts and were left out.`);
      if (!ui.cancelled) {
        const missing = catalog.filter((p) => !p.hidden && /^228-/.test(p.partNo || '') && !isAvailable(p.id));
        const elec = missing.filter((p) => p.cat === 'Electronics' || p.cat === 'Pneumatics').length;
        if (elec) note(`Still missing ${nParts(elec, 'electronics and pneumatics part')} (Brain, motors, sensors…). On VEX's page they're separate downloads; drop them here too.`);
        if (missing.length > elec) note(`Still missing ${nParts(missing.length - elec, 'other part')}: ${missing.filter((p) => p.cat !== 'Electronics' && p.cat !== 'Pneumatics').slice(0, 5).map((p) => p.name).join(', ')}${missing.length - elec > 5 ? '…' : ''}`);
      }
      if (!store.keeps) note("This browser won't keep the parts after you close the page. The Mac app keeps them.");
      haveEl.textContent = have();
      if (made.length) toast(`${nParts(made.length, 'VEX part')} ready`, 'info', 4000);
    } catch (e) {
      status.textContent = 'Something went wrong: ' + e.message;
    } finally {
      ui.busy = false; drop.classList.remove('busy');
    }
  };
  fileIn.addEventListener('change', () => { const f = [...fileIn.files].map((file) => ({ file, path: file.name })); fileIn.value = ''; run(f); });
  dirIn.addEventListener('change', () => { const f = [...dirIn.files].map((file) => ({ file, path: file.webkitRelativePath || file.name })); dirIn.value = ''; run(f); });

  const drop = el('div', { class: 'gp-drop' },
    el('div', { class: 'gp-drop-big' }, 'Drop the VEX download here'),
    el('div', { class: 'small muted' }, 'The .zip as it is, a folder, or STEP files'),
    el('div', { class: 'gp-pick' },
      el('button', { class: 'btn', onclick: () => fileIn.click() }, 'Choose files…'),
      el('button', { class: 'btn', onclick: () => dirIn.click() }, 'Choose a folder…')),
    fileIn, dirIn);
  for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => { e.preventDefault(); drop.classList.remove('over'); run(await fromDrop(e.dataTransfer)); });

  const body = el('div', { class: 'gp' },
    el('p', {}, "VEX shares the CAD model of every VEX IQ part as a free download. The models are VEX's to share, so VIQCAD doesn't include them: you download them from VEX, and VIQCAD turns them into parts on this computer. Nothing is uploaded."),
    el('ol', { class: 'gp-steps' },
      el('li', {}, el('b', {}, "Download from VEX. "), "Open VEX's CAD page and download the VEX IQ STEP files: the all-parts zip, plus the electronics and pneumatics if you use them.",
        el('div', {}, el('a', { class: 'btn primary gp-link', href: VEX_CAD_PAGE, target: '_blank', rel: 'noopener' }, "Open VEX's CAD page ↗"))),
      el('li', {}, el('b', {}, 'Give VIQCAD the files. '), 'It takes about 5 minutes for all of them, once.')),
    drop, prog, notes, haveEl);
  const m = modal('Get the VEX IQ parts', body, {
    width: 600,
    actions: [
      { label: 'Remove all parts', keep: true, run: async () => {
        if (ui.busy) return false;
        if (partsBundled() || !partCount()) { toast(partsBundled() ? 'These parts are built into this copy of VIQCAD' : 'There are no parts to remove'); return false; }
        if (!window.confirm('Remove every VEX part from this ' + (store.kind === 'app' ? 'Mac' : 'browser') + '? You can make them again from the VEX download.')) return false;
        await store.clear(); forgetParts(); haveEl.textContent = have(); toast('Parts removed'); return false;
      } },
      { label: 'Close', primary: true, run: () => { if (ui.busy) ui.cancelled = true; } },
    ],
    onClose: () => { ui.cancelled = true; open_ = null; },
  });
  open_ = m;
}

export function init() {
  window.cadParts = { open, VEX_CAD_PAGE };
  if (!partsBundled() && partCount() === 0 && !window.VIQCAD_SELFTEST) setTimeout(open, 600);
}
