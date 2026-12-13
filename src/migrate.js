// The app used to be called ClaudeCAD. On the first real start under the new name, copy its saved data (autosave,
// modules library, chat history, settings) from the old 'claudecad.*' keys to 'viqcad.*', before any other module
// reads them. Imported first by main.js.
// - The old keys are the user's data until then, so they replace anything already under the new names (a test run
//   may have written some).
// - The old keys are left alone, so a copy of the old app still open keeps working on its own data.
// - A marker makes this happen once; self-test windows never migrate.
const MARK = 'viqcad.migrated.v2';
if (!globalThis.VIQCAD_SELFTEST) {
  // localStorage only: sessionStorage holds the window's Claude link id, which must stay unique per window
  for (const store of [globalThis.localStorage]) {
    try {
      if (store.getItem(MARK)) continue;
      const old = [];
      for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k && k.startsWith('claudecad.')) old.push(k); }
      let ok = true;
      for (const k of old) {
        try { store.setItem('viqcad.' + k.slice('claudecad.'.length), store.getItem(k)); } catch (e) { ok = false; /* full: try again next start */ }
      }
      if (ok) store.setItem(MARK, '1');
    } catch (e) { /* storage unavailable (private mode) */ }
  }
}
