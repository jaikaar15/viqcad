// Registry for feature modules (run, checks, picture, chain, bands, tubing, field, versions, steps, notes, AI).
// Each src/feat-*.js module fills in its entries from init(); unfilled ones say so instead of failing silently.
import { toast } from './ui-core.js';
const pending = (name) => () => toast(name + ' is not available yet', 'warn');
// Checks are registered by id: checks.build / overlap / drop / mass (feat-check.js), checks.air (feat-pneumatics.js).
export const checks = {};
export const features = {
  run: pending('Run'), check: (k) => (checks[k] ? checks[k]() : toast('This check is not available yet', 'warn')),
  picture: pending('Pictures'), steps: pending('Build instructions'), printList: pending('Printing'),
  versions: pending('Versions'), recent: pending('Recent robots'), chain: pending('Chains'), band: pending('Rubber bands'), tubing: pending('Air tubing'), cutaway: pending('Cut-away'), pin: pending('Pin it for me'), lengths: () => null,
  code: pending('Code mode'), codeOpen: () => false,
  toggleField: pending('Field'), moduleLibrary: pending('Module library'), saveModule: pending('Modules'), comment: pending('Notes'), renderNotes: null,
  ai: () => toast('Codex co-design is the next step — see README', 'info', 4000),
};
