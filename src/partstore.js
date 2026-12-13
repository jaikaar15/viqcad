// Where the VEX IQ part files live. VEX's models aren't ours to share, so VIQCAD ships without them and each person
// makes their own from VEX's free CAD download (feat-parts.js). Three places, tried in this order:
// - Bundled: part files beside index.html (a developer's copy, made by tools/build-parts.mjs; parts/bundled.js says so).
// - The Mac app: ~/Library/Application Support/VIQCAD/parts, written and listed through the native "parts" handler and
//   read back through the viqcad-parts: URL scheme (PartStore.swift).
// - A browser: IndexedDB in that browser (or memory only, where the browser won't keep anything).
// A part file is the deflate-raw compressed part blob in base64 (see src/partconv.js).

const waiters = new Map();   // id -> resolve(b64)
window.CAD_PART = (id, b64) => { const w = waiters.get(id); if (w) { waiters.delete(id); w(b64); } };

/** Load a part file (a script that calls CAD_PART); script tags work from file:// where fetch doesn't. */
export function loadPartScript(url, id) {
  return new Promise((resolve, reject) => {
    waiters.set(id, resolve);
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => { s.remove(); setTimeout(() => { if (waiters.has(id)) { waiters.delete(id); reject(new Error('part file did not register ' + id)); } }, 0); };
    s.onerror = () => { s.remove(); waiters.delete(id); reject(new Error('missing part file ' + id)); };
    document.head.append(s);
  });
}

const SAFE_ID = /^[A-Za-z0-9._-]+$/;

function nativeStore(handler) {
  const call = async (msg) => {
    const r = await handler.postMessage(msg);
    if (r !== true) throw new Error(typeof r === 'string' ? r : 'the app could not save the part');
  };
  return {
    kind: 'app',
    keeps: true,
    async list() { const r = await handler.postMessage({ cmd: 'list' }); return { ids: (r && r.ids) || [], catalog: (r && r.catalog) || [] }; },
    get(id) {
      if (!SAFE_ID.test(id)) return Promise.reject(new Error('bad part id ' + id));
      return loadPartScript('viqcad-parts://local/' + encodeURIComponent(id) + '.js', id);
    },
    put(id, b64) { return call({ cmd: 'save', id, b64 }); },
    putCatalog(entries) { return call({ cmd: 'catalog', json: JSON.stringify(entries) }); },
    clear() { return call({ cmd: 'clear' }); },
  };
}

function idbStore() {
  const mem = { parts: new Map(), catalog: [] };
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((resolve) => {
    let req;
    try { req = indexedDB.open('viqcad-parts', 1); } catch (e) { resolve(null); return; }
    req.onupgradeneeded = () => { const db = req.result; db.createObjectStore('parts'); db.createObjectStore('meta'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  }));
  const tx = async (store, mode, fn) => {
    const db = await open();
    if (!db) return fn(null);
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode); const s = t.objectStore(store);
      const r = fn(s);
      t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
      t.onerror = () => reject(t.error);
    });
  };
  const self = {
    kind: 'browser',
    keeps: true,
    async list() {
      const db = await open();
      if (!db) { self.keeps = false; return { ids: [...mem.parts.keys()], catalog: mem.catalog }; }
      const ids = (await tx('parts', 'readonly', (s) => s.getAllKeys())) || [];
      const catalog = (await tx('meta', 'readonly', (s) => s.get('catalog'))) || [];
      return { ids: ids.map(String), catalog };
    },
    async get(id) {
      const db = await open();
      const b64 = db ? await tx('parts', 'readonly', (s) => s.get(id)) : mem.parts.get(id);
      if (!b64) throw new Error('missing part file ' + id);
      return b64;
    },
    async put(id, b64) {
      const db = await open();
      if (!db) { self.keeps = false; mem.parts.set(id, b64); return; }
      await tx('parts', 'readwrite', (s) => s.put(b64, id));
    },
    async putCatalog(entries) {
      const db = await open();
      if (!db) { mem.catalog = entries; return; }
      await tx('meta', 'readwrite', (s) => s.put(entries, 'catalog'));
    },
    async clear() {
      mem.parts.clear(); mem.catalog = [];
      const db = await open();
      if (db) { await tx('parts', 'readwrite', (s) => s.clear()); await tx('meta', 'readwrite', (s) => s.clear()); }
    },
  };
  return self;
}

const nativeHandler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.parts;
export const store = nativeHandler ? nativeStore(nativeHandler) : idbStore();
