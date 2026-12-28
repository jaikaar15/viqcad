// The homepage: the film follows the scroll, everything else is plain HTML.
import { createScene } from './scene.js';
import { loadRobot } from './robot.js';
import { loadShelf } from './shelf.js';

const $ = (s) => document.querySelector(s);
// old links to a robot pointed at this address, before the builder moved to /build
if (/^#(code|share|lib)=/.test(location.hash)) location.replace('build' + location.hash);

const top = $('#top'), film = $('#film'), acts = [...document.querySelectorAll('.act')], says = acts.map((a) => a.querySelector('.say'));
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const step = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

/** The place in the film (0–5) for the current scroll. */
function where() {
  const all = film.offsetHeight, H = all * 170 / 950, y = -film.getBoundingClientRect().top;   // 1.7 screens for each part, 2.7 for the last
  return y < 4 * H ? Math.max(0, y / H) : Math.min(5, 4 + (y - 4 * H) / (all - 4 * H - innerHeight));
}
function words(t) {
  says.forEach((s, i) => { const o = (i ? step(i - 0.3, i - 0.08, t) : 1) * (i < says.length - 1 ? 1 - step(i + 0.3, i + 0.48, t) : 1); s.style.opacity = o.toFixed(3); s.style.visibility = o < 0.01 ? 'hidden' : 'visible'; if (!still) s.style.transform = `translateY(${((i - t) * 34).toFixed(1)}px)`; });
  const paper = $('#inside').getBoundingClientRect().top < 60; top.classList.toggle('on-paper', paper); top.classList.toggle('on-day', !paper && t > 3.25);
}

const robot = loadRobot();
function start() {
  const canvas = $('#sea'); let scene;
  try { scene = createScene(canvas, { still }); } catch (e) { console.warn('no 3D here', e); document.documentElement.classList.add('no-film'); return; }
  const phone = Math.min(innerWidth, innerHeight) < 600; const cap = Math.min(devicePixelRatio || 1, phone ? 1.5 : 1.75); let ratio = Math.min(cap, phone ? 1.1 : 1.25);
  const size = () => { scene.resize(canvas.clientWidth, canvas.clientHeight, ratio); need = true; };
  let need = true, t = where(), shown = -1, clock = 0, last = 0, slow = 0, quick = 0, begun = 0;
  new ResizeObserver(size).observe(canvas); size(); robot.then(scene.give).then(() => { need = true; }); scene.sky.then(() => { need = true; });
  addEventListener('scroll', () => { need = true; }, { passive: true });
  if (matchMedia('(hover: hover)').matches) {
    let down = false; const at = (e) => { const r = canvas.getBoundingClientRect(); if (t < 0.5) scene.touch(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2, down, clock); else scene.look(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2); };
    addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') at(e); }, { passive: true });
    film.addEventListener('pointerdown', () => { down = true; }); addEventListener('pointerup', () => { down = false; scene.lift(); });
  }
  const loop = (now) => {
    requestAnimationFrame(loop); const dt = Math.min(0.1, (now - last) / 1000); last = now;
    const to = where(); words(still ? to : t); if (film.getBoundingClientRect().bottom < 0) { t = to; return; }
    if (still) { if (!need && shown >= 0) return; need = false; t = shown = to; scene.frame(t, 4 + t * 3, 1); return; }
    clock += dt; if (!begun) begun = now; t += (to - t) * (1 - Math.exp(-dt * 7)); if (Math.abs(to - t) < 0.0004) t = to;
    scene.wash(clock); scene.frame(t, clock, t > 0.12 ? 1 : step(0, 1, (now - begun - 500) / 3600));
    // a slower computer gets fewer pixels, not fewer frames
    if (dt > 0.024) { if (++slow > 24 && ratio > 0.5) { ratio = Math.max(0.5, ratio * 0.82); slow = 0; quick = -400; size(); } } else { slow = Math.max(0, slow - 0.5); if (dt < 0.0175 && ++quick > 240 && ratio < cap) { ratio = Math.min(cap, ratio * 1.15); quick = 0; size(); } }
  };
  requestAnimationFrame((n) => { last = n; loop(n); });
  window.film = { at: () => t, ratio: () => ratio, info: scene.info };
}
// someone who has built here before goes back to their robot
try { if ((JSON.parse(localStorage.getItem('viqcad.autosave.v1') || 'null')?.parts || []).length) for (const a of document.querySelectorAll('.go.big')) a.textContent = 'Continue your robot'; } catch { /* no robot, or a private window */ }
words(where());
// let the words appear first, then build the scene
requestAnimationFrame(() => setTimeout(start, 0));
addEventListener('scroll', () => { if (document.documentElement.classList.contains('no-film')) words(where()); }, { passive: true });
loadShelf($('#cards'));
