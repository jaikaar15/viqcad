import * as THREE from 'three';

export const PITCH = 12.7;      // VEX IQ hole pitch, mm
export const HALF = PITCH / 2;  // beam thickness slot, mm
export const QUARTER = PITCH / 4;

let uidCounter = 0;
export function uid(prefix = 'p') {
  uidCounter++;
  return prefix + Date.now().toString(36).slice(-5) + uidCounter.toString(36) + Math.random().toString(36).slice(2, 5);
}

// VEX IQ plastic colours (sRGB hex)
export const COLORS = {
  white: '#eef0f2', lightgrey: '#b9bec5', darkgrey: '#4a4f57', black: '#1c1e22',
  red: '#d6262b', orange: '#f26a1b', yellow: '#f5c518', lime: '#9ccc2e', green: '#27a844',
  teal: '#14b4b8', blue: '#1d6fd8', purple: '#7547c4', pink: '#ef6fa6',
  steel: '#c9ccd1', rubber: '#26282b', clear: '#d8e6f0',
};
export const COLOR_NAMES = {
  white: 'White', lightgrey: 'Light grey', darkgrey: 'Dark grey', black: 'Black', red: 'Red', orange: 'Orange',
  yellow: 'Yellow', lime: 'Lime', green: 'Green', teal: 'Teal', blue: 'Blue', purple: 'Purple', pink: 'Pink',
  steel: 'Steel', rubber: 'Rubber', clear: 'Clear',
};
export function colorHex(c) {
  if (!c) return COLORS.lightgrey;
  if (c[0] === '#') return c;
  return COLORS[c] || COLORS.lightgrey;
}

export function fmtLen(mm, unit) {
  if (unit === 'in') return (mm / 25.4).toFixed(2) + ' in';
  if (unit === 'pitch') return (mm / PITCH).toFixed(2) + ' p';
  return mm.toFixed(1) + ' mm';
}

export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}

export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

export function b64ToBytes(b64) {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function bytesToB64(bytes) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}

export async function deflateRaw(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const buf = await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
  return new Uint8Array(buf);
}
export async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(buf);
}

// 24 axis-aligned rotations (as matrices) used for grid-aligned snapping
export const CUBE_ROTS = (() => {
  const out = []; const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)];
  for (const x of axes) for (const y of axes) {
    if (Math.abs(x.dot(y)) > 0.5) continue;
    const z = new THREE.Vector3().crossVectors(x, y);
    out.push(new THREE.Matrix4().makeBasis(x, y, z));
  }
  return out;
})();

export function quatAngle(a, b) { return 2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))); }

export function download(name, data, mime = 'application/octet-stream') {
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '') || 'robot';
  // Native app bridge (VIQCAD.app) or a normal browser download
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const nat = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native;
  if (nat) { nat.postMessage({ cmd: 'save', name, mime, base64: bytesToB64(bytes) }); return; }
  const blob = new Blob([bytes], { type: mime });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export function pickFile(accept) {
  return new Promise((resolve) => {
    const nat = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native;
    if (nat) {
      window.__nativeReply = (r) => { if (r.cmd === 'open') resolve(r.ok ? { name: r.name, bytes: b64ToBytes(r.base64) } : null); };
      nat.postMessage({ cmd: 'open', accept: accept.split(',').map((s) => s.replace('.', '').trim()) });
      return;
    }
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept;
    inp.onchange = async () => { const f = inp.files[0]; if (!f) return resolve(null); resolve({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }); };
    inp.click();
  });
}

/** "1 part", "12 parts" */
export const count = (n, what = 'part') => `${n} ${what}${n === 1 ? '' : 's'}`;

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const modKey = (e) => (isMac ? e.metaKey : e.ctrlKey);
export const optKey = isMac ? '⌥ Option' : 'Alt';
/** True on the website (tools/build-site.mjs marks its page); false in the Mac app and in the project folder. */
export const onSite = !window.__isNativeApp && !!document.querySelector('meta[name="viqcad-site"]');
