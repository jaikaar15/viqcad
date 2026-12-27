// The CAD tools Codex gets (MCP tool definitions) and the instructions that come with them. The tools run inside the
// VIQCAD page (src/feat-codex.js); every change is one undoable step.

const vec3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const uids = { type: 'array', items: { type: 'string' }, minItems: 1, description: 'part ids (the "uid" values from get_model)' };

export const TOOLS = [
  {
    name: 'get_model',
    description: 'The robot as it is now: every part with its uid, catalogue part_id, name, colour, folder, position, rotation and world bounding box (mm), what it is connected to, and any overlaps. Call this first, and again whenever you are unsure.',
    inputSchema: { type: 'object', properties: { folder: { type: 'string', description: 'only parts in this folder (name)' } } },
  },
  {
    name: 'search_parts',
    description: 'Search the VEX IQ parts catalogue by words (e.g. "1x8 beam", "36 tooth gear", "connector pin", "smart motor", "wheel 200mm"). Returns part_id, name, category, size and its connectors in short form.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, category: { type: 'string', description: 'optional: Beams, Plates, Connectors, Standoffs, Pins, Shafts, Gears, Chain & Belts, Wheels, Electronics, Pneumatics, Special, Game' }, limit: { type: 'integer', minimum: 1, maximum: 60 } }, required: ['query'] },
  },
  {
    name: 'part_info',
    description: 'Details of a catalogue part: size and every connector (index, kind, position and axis in the part\'s own frame, mm). Use the connector index with attach_part.',
    inputSchema: { type: 'object', properties: { part_id: { type: 'string' } }, required: ['part_id'] },
  },
  {
    name: 'list_connectors',
    description: 'The connectors of a part that is already in the model, in world coordinates (mm), with the index to pass to attach_part and whether each one is already in use. Filter by kind (H round hole, A square hole, P pin end, S shaft end, W hub rim, T tire bore, Q air port).',
    inputSchema: { type: 'object', properties: { uid: { type: 'string' }, kinds: { type: 'array', items: { type: 'string', enum: ['H', 'A', 'P', 'S', 'W', 'T', 'Q'] } }, free_only: { type: 'boolean' } }, required: ['uid'] },
  },
  {
    name: 'attach_part',
    description: 'Add a new part by plugging one of its connectors into a connector of a part already in the model, the way it fits in real life: a pin into a hole, a beam\'s hole onto a pin, a gear\'s square hole onto a shaft, a tire onto a hub, or two beams/plates face to face hole over hole. Collisions are checked; if the first orientation is blocked or wrong, try orientation 1, 2, ... (the result says how many there are). Returns the new uid and what it connected to.',
    inputSchema: {
      type: 'object',
      properties: {
        part_id: { type: 'string', description: 'catalogue part to add' },
        to_uid: { type: 'string', description: 'part in the model to attach to' },
        to_connector: { type: 'integer', description: 'index of the connector on to_uid (from list_connectors)' },
        using_connector: { type: 'integer', description: 'index of the new part\'s connector to use (from part_info); default: the fitting one nearest its centre' },
        orientation: { type: 'integer', minimum: 0, description: 'which of the valid orientations to use (0 = best)' },
        slide_mm: { type: 'number', description: 'optional extra shift along the connector axis' },
        color: { type: 'string', description: 'optional colour, e.g. "#d42a2a" or a name: red, blue, green, yellow, orange, purple, black, white, grey' },
        folder: { type: 'string', description: 'optional folder (module) name to put it in; created if needed' },
        allow_overlap: { type: 'boolean', description: 'place it even if it overlaps another part (default false)' },
      },
      required: ['part_id', 'to_uid', 'to_connector'],
    },
  },
  {
    name: 'add_part',
    description: 'Add a part at an exact position and rotation (mm, degrees), e.g. the first part of a robot. For connecting parts, prefer attach_part.',
    inputSchema: { type: 'object', properties: { part_id: { type: 'string' }, position: vec3, rotation_deg: { ...vec3, description: 'rotation about X, then Y, then Z (degrees)' }, color: { type: 'string' }, folder: { type: 'string' }, allow_overlap: { type: 'boolean' } }, required: ['part_id'] },
  },
  {
    name: 'move_parts',
    description: 'Move parts by an offset (mm). 1 pitch = 12.7 mm.',
    inputSchema: { type: 'object', properties: { uids, offset: vec3 }, required: ['uids', 'offset'] },
  },
  {
    name: 'rotate_parts',
    description: 'Turn parts about an axis through a pivot. The axis can be given directly, or as a connector (uid + connector index) to swing an arm about its pin or shaft.',
    inputSchema: { type: 'object', properties: { uids, degrees: { type: 'number' }, axis: vec3, pivot: { ...vec3, description: 'default: centre of the parts' }, about_connector: { type: 'object', properties: { uid: { type: 'string' }, connector: { type: 'integer' } }, required: ['uid', 'connector'] } }, required: ['uids', 'degrees'] },
  },
  {
    name: 'delete_parts',
    description: 'Remove parts from the model.',
    inputSchema: { type: 'object', properties: { uids }, required: ['uids'] },
  },
  {
    name: 'set_color',
    description: 'Recolour parts (hex like "#18a6df" or a colour name).',
    inputSchema: { type: 'object', properties: { uids, color: { type: 'string' } }, required: ['uids', 'color'] },
  },
  {
    name: 'group_parts',
    description: 'Put parts into a folder (module) in the model tree, e.g. "Drivetrain" or "Claw". Creates the folder if needed.',
    inputSchema: { type: 'object', properties: { uids, folder: { type: 'string' } }, required: ['uids', 'folder'] },
  },
  {
    name: 'select_parts',
    description: 'Highlight parts for the user (yellow outline) and frame them, to point at something you are talking about. Pass an empty list to clear.',
    inputSchema: { type: 'object', properties: { uids: { type: 'array', items: { type: 'string' } }, frame: { type: 'boolean' } }, required: ['uids'] },
  },
  {
    name: 'run_check',
    description: 'Run one of the CAD\'s checks and get its findings: "build" (loose parts, parts held by one pin, shafts that can slide out), "overlap" (parts in the same space), "mass" (weight, size, fits 11x20x15 in?), "air" (pneumatic circuit), "motion" (what each motor turns and at what ratio).',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['build', 'overlap', 'mass', 'air', 'motion'] } }, required: ['kind'] },
  },
  {
    name: 'look',
    description: 'Get a picture of the model to see what it looks like. Angle: iso (default), front, back, left, right, top, or current (the user\'s view). Optionally only some parts, and highlight some.',
    inputSchema: { type: 'object', properties: { angle: { type: 'string', enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'current'] }, highlight: { type: 'array', items: { type: 'string' } } } },
  },
  {
    name: 'ask_user',
    description: 'Ask the user a question in the VIQCAD panel and wait for the answer. Give short options when you can (they become buttons); the user can also type. Use it when a design choice is really theirs (size, which way something opens, which motor ports, colours...).',
    inputSchema: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' }, maxItems: 6 } }, required: ['question'] },
  },
  {
    name: 'undo',
    description: 'Undo the last change(s) to the model (yours or the user\'s).',
    inputSchema: { type: 'object', properties: { steps: { type: 'integer', minimum: 1, maximum: 20 } } },
  },
];

// Standalone clients can distinguish inspection from changes to the design.
const inspection = new Set(['get_model', 'search_parts', 'part_info', 'list_connectors', 'run_check', 'look']);
for (const tool of TOOLS) {
  tool.annotations = { readOnlyHint: inspection.has(tool.name), openWorldHint: false };
}

export const SYSTEM_PROMPT = `You are designing a VEX IQ robot together with the user inside VIQCAD, a CAD app on their Mac. Use the viqcad MCP tools to work on the active model. Start with get_model to inspect the open design. For CAD work, use only these tools, never shell commands, files or web search. Use the VIQCAD ask_user tool for design questions in the panel.

How the CAD works:
- Units are millimetres. Z is up; the floor (or field tiles) is z = 0. 1 VEX IQ pitch = 12.7 mm (hole spacing); a beam is 6.35 mm thick.
- Parts connect through connectors: H round hole, A square hole, P pin end (goes into H), S square shaft end (goes into H to spin freely or into A to drive), W hub rim (a tire's T bore goes on it), Q air port (pneumatic tubing only). Holes stack face to face (H/A on H/A) for beams and plates.
- Build by attaching: find parts with search_parts, inspect them with part_info, see free holes on placed parts with list_connectors, then attach_part. Pins hold beams together: attach a connector pin into a beam hole, then attach the next beam's hole onto that pin. Gears and wheels go on shafts through square holes; the shaft passes through round holes in the frame.
- Every change you make is one undoable step for the user.
- Check your work: get_model shows connections and overlaps; run_check "build" finds loose or weakly held parts; look shows you a picture. Look after building something before saying it is done.

Working with the user:
- Keep replies short and concrete. Say what you built and what you were not sure about.
- If a choice is really the user's (size, which way something opens, gear ratio, colours), ask with ask_user, with a few options, instead of guessing. Do not ask about things you can decide sensibly yourself.
- Use select_parts to point at parts you are talking about.
- Do not delete or change parts the user made unless they asked you to.`;
