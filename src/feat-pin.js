// "Pin it for me" (J): puts the right pins through the holes that line up between the selected parts.
import { doc, checkpoint, addPart, emit } from './doc.js';
import { loadDef, byId } from './library.js';
import { syncScene } from './viewport.js';
import { app, onApp, selectedParts } from './interact.js';
import { planPins, pinTypes } from './pinning.js';
import { features } from './features.js';
import { toast } from './ui-core.js';
import { count } from './util.js';

let busy = false;
/** What was left alone because it turns there, by name when it is just one part. */
function free(r) {
  const own = new Set(selectedParts().map((p) => p.uid)), others = [...new Set(r.left.map(([a, b]) => (own.has(a) ? b : a)))], one = others.length === 1 && byId.get(doc.parts.get(others[0])?.type)?.name;
  return one ? `The ${one} was left free, because it turns there. To pin it too, select just those two parts and press J.` : 'Joints that turn were left free. To pin one, select just its two parts and press J.';
}
export async function pinSelection() {
  const parts = selectedParts(); if (busy) return; if (!parts.length) { toast('Click a part first, then press J. It gets pinned to what it lies against.', 'info', 4000); return; }
  busy = true;
  try {
    await Promise.all(pinTypes().map(([, id]) => id && loadDef(id)));
    const r = planPins(parts.map((p) => p.uid).filter((u) => doc.parts.has(u))), n = r.pins.length;
    if (!n) {
      toast(!r.aligned ? (parts.length > 1 ? 'No holes line up between these parts. Lay them flat against each other so their holes match, then press J.' : 'No holes line up with it here. Lay it flat against another part so their holes match, then press J.')
        : r.turns ? free(r)
        : r.had ? 'Already pinned.' : 'The holes line up, but something is in the way of every pin.', r.aligned && (r.had || r.turns) ? 'info' : 'warn', 5000); return;
    }
    checkpoint('Pin together');
    const folder = new Set(parts.map((p) => p.folder ?? null)), into = folder.size === 1 ? [...folder][0] : null;
    for (const p of r.pins) addPart(p.type, p.m, { folder: into });
    syncScene(); emit('edit'); try { localStorage.setItem('viqcad.pinned', '9'); } catch { /* private window */ }
    toast(`Added ${count(n, 'pin')}.` + (r.single ? (n === 1 ? ' With just one pin it can still turn.' : ' Parts on just one pin can still turn.') : '') + (r.turns ? ' ' + free(r) : ''), 'info', r.turns ? 6000 : 3500);
  } catch (e) { console.warn(e); toast('The pins didn’t load. Try again.', 'warn', 4000); } finally { busy = false; }
}
/** After a part is put flat against another one with no pin in it: say that J pins it. The first few times only. */
function offer() {
  let n = 0; try { n = +localStorage.getItem('viqcad.pinned') || 0; } catch { return; }
  if (n >= 4) return; try { localStorage.setItem('viqcad.pinned', String(n + 1)); } catch { /* private window */ }
  toast('Holes lined up. Press J to pin it.', 'info', 4000);
}
export function init() {
  features.pin = pinSelection;
  onApp((r) => { if (r === 'laid') offer(); });
  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'j' && ev.key !== 'J' || ev.metaKey || ev.ctrlKey || ev.altKey || app.mode !== 'idle' || document.querySelector('.modal-back')) return;
    const t = ev.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    ev.preventDefault(); pinSelection();
  });
}
