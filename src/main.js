import './migrate.js';   // must stay first: renames saved data before anything reads it
import { initViewport, syncScene, fitView, vp, isolateSet, setIsolate } from './viewport.js';
import { initInteraction, select } from './interact.js';
import { initUI } from './ui.js';
import { doc, restoreAutosave, autosave, onChange, emit } from './doc.js';
import { preload } from './files.js';
import { debounce } from './util.js';
import { installAPI } from './api.js';
import { init as init_run } from './feat-run.js';
import { init as init_check } from './feat-check.js';
import { init as init_picture } from './feat-picture.js';
import { init as init_steps } from './feat-steps.js';
import { init as init_versions } from './feat-versions.js';
import { init as init_recent } from './feat-recent.js';
import { init as init_notes } from './feat-notes.js';
import { init as init_modules } from './feat-modules.js';
import { init as init_chain } from './feat-chain.js';
import { init as init_band } from './feat-band.js';
import { init as init_pneumatics } from './feat-pneumatics.js';
import { init as init_cutaway } from './feat-cutaway.js';
import { init as init_pin } from './feat-pin.js';
import { init as init_stretch } from './feat-stretch.js';
import { init as init_field } from './feat-field.js';
import { init as init_codex } from './feat-codex.js';
import { init as init_code } from './feat-code.js';
import { init as init_parts } from './feat-parts.js';
import { init as init_site } from './feat-site.js';
import { init as init_library } from './feat-library.js';
import { initParts } from './library.js';
import { features } from './features.js';

async function boot() {
  await initParts();   // which VEX parts this computer has, before anything lists or loads them
  initViewport(document.querySelector('#viewport'));
  initInteraction();
  initUI();
  for (const f of [init_run, init_check, init_picture, init_steps, init_versions, init_recent, init_notes, init_modules, init_chain, init_band, init_pneumatics, init_cutaway, init_pin, init_stretch, init_field, init_codex, init_code, init_parts, init_site, init_library]) { try { f(); } catch (e) { console.error('feature init failed', e); } }
  const restored = restoreAutosave();
  if (restored) { await preload(); syncScene(); emit('load'); setTimeout(() => fitView(null), 50); }
  onChange(debounce(autosave, 800));
  onChange((why) => { if (why === 'load' && isolateSet) setIsolate(null); });   // another robot opens whole, not see-through
  window.addEventListener('beforeunload', autosave);
  installAPI();
  document.body.classList.add('ready');
  if (features.__openAddress) features.__openAddress();   // viqcad.com/build#lib=<id>
}
boot().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<div class="fatal">Start-up failed: ${e.message}</div>`); });
