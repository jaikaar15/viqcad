# VIQCAD: a VEX IQ CAD

**Try it in your browser: [viqcad.com](https://viqcad.com)**

Build VEX IQ robots in your browser or on your Mac with the real VEX IQ parts. Pins click into holes, beams stack, shafts slide through gears, tires go on hubs, and you can run the motors. Then write a program and watch your robot drive it on the field, or ask Codex to build with you (Mac app only).

## Open it

- **In your browser:** go to [viqcad.com](https://viqcad.com) on a computer and click **Open the builder**. There's nothing to install and no account. Your robots stay in that browser and aren't uploaded unless you share one, so clearing its data deletes them.
- **On a Mac:** [download the app](#download-and-updates) and double-click `VIQCAD.app`. Building with Codex works only here.

Your work saves itself while you build. Use **File → Save robot file** to keep a `.iqcad` file. It opens in both.

## The VEX parts

VEX shares the CAD model of every VEX IQ part as a free download, but those models are VEX's to share, so the Mac app doesn't include them. The first time you open it, it asks for them:

1. Click **Open VEX's CAD page** and download the VEX IQ STEP files: the all-parts zip, plus the electronics and pneumatics if you use them. ([VEX's CAD page](https://kb.vex.com/hc/en-us/articles/360044338912-CAD-Resources-for-VEX-IQ))
2. Drop the downloads into VIQCAD as they are (the .zip, a folder, or STEP files).

VIQCAD turns them into parts on your Mac. That takes about 4 minutes for all of them, once. Nothing is uploaded. The parts are kept in `~/Library/Application Support/VIQCAD/parts`, so updates don't touch them. Add more any time from **File → Get VEX parts…**.

## Download and updates

Get the newest **VIQCAD-x.y.z.zip** from this project's GitHub **Releases** page, unzip it, and drag **VIQCAD.app** into your Applications folder.

- **First open:** VIQCAD isn't signed with an Apple Developer ID, so macOS stops the first open. Open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to VIQCAD. You only do this once.
- **Updates:** VIQCAD checks GitHub once a day when it starts, and any time from **VIQCAD → Check for Updates…**. Nothing changes until you click **Update Now**. It then downloads the new version, checks it's really VIQCAD and the version promised, swaps it in and reopens. Your robots, modules and settings are kept.
- **Codex is optional.** Only the **Build with Codex** panel needs it: see [Building with Codex](#building-with-codex). Everything else works without it.

### Making a release (maintainers)

1. `bash tools/release.sh 1.1.0` builds and checks everything and writes `dist/VIQCAD-1.1.0.zip`.
2. Commit, tag `v1.1.0` and push.
3. Create the GitHub release `v1.1.0` and attach that zip under exactly that name. Release notes appear in the update prompt.

## Building

| Do this | How |
|---|---|
| Pick up a part | Click it in the Parts panel (or drag it into the scene) |
| Put it down | Click. Rings show the holes it can go into; the yellow ring is where it will go |
| Put down another | Shift + click |
| Turn the part in your hand | R (around the hole it's plugged into), X / Y / Z |
| Slide a pin or shaft through the hole | , and . |
| Use a different hole of the part you're holding | Tab |
| Move or place freely, even inside other parts | Hold ⌥ Option (turning the magnet off with M only stops snapping) |
| Move a part that's already placed | Drag it. It snaps again where you let go |
| Put a beam on two or more pins | Point at one of the pins. The beam turns itself to reach the others, and the hint says how many it's on |
| Swing a loose arm so a beam reaches both pins | S while placing |
| Pin parts together | Pick a part that lies against another and press J |
| Make a beam, plate, shaft or standoff longer or shorter | Click it and drag one of the round handles at its ends |
| Move or turn exactly | W shows move arrows, E shows turn rings; step sizes are in the top bar |
| Nudge | Arrow keys, Page Up/Down (half a pitch) |
| Select everything that's connected | Double-click |
| Duplicate / copy / paste | ⌘D, ⌘C, ⌘V |
| Mirror | Mirror button. Left and right parts swap automatically |
| Hide, show only, show all, lock | H, I, Shift+H, L |
| Undo / redo | ⌘Z, ⇧⌘Z |
| Fit to screen, flat view | F, 5 |
| All shortcuts | ? |

Parts can't pass through each other: a part you move stops against whatever is in the way, even on a quick drag, and a spot that's taken shows red. Keep moving the pointer and it slides along what stopped it, so you can steer it around; a note names the part in the way. Hold ⌥ Option to move or place a part freely, even inside another.

Gears, sprockets, pulleys, wheels, hubs, collars, spacers and washers go onto a shaft through their centre hole: near a shaft, that's where they snap.

**Folders (modules):** select parts and press ⌘G, or use **+ Module** in the Model panel. Drag parts and folders around the tree; hide or lock whole folders.

## What's in it

- **Parts:** every VEX IQ part from VEX's own CAD download (485, counting the electronics, the 7 pneumatic parts and the 200 mm travel omni wheel), with their real shapes and colours. Snap points (pin holes, axle holes, pins, shafts, hub rims, tire bores, air ports) are found automatically from the CAD geometry.
- **Snapping:** pins into beams, face-to-face beam stacking, shafts through gears and hubs, collars and washers on shafts, tires onto hubs, standoffs, and pneumatic parts onto beams by their mounting pegs and holes.
- **Graphics:** lighting with soft shadows, ambient occlusion (worked out once per part, so it costs almost nothing while you look around), floor reflections (View menu), a yellow selection outline and a view cube.
- **Run motors** (Space): each Smart Motor gets a speed slider. Gears mesh at the right ratio and direction, chains drive sprockets, and linkages swing. Jams and stalls are explained in plain words.
- **Code** (⌘E, or the Build / Code switch): write a VEX IQ Python program and watch the robot you built run it.
  - **Blocks, Python and a flowchart** are three views of one program. Change the blocks or the Python and the rest follow; show any two side by side.
  - **The robot is read from the CAD:** ports, motor names, which wheels are left and right, the gear ratio, how far one motor turn drives and which way sensors point. Change any of it under **Robot**.
  - **Run** it on the Level Up field with the real gears, chains and arms moving. Pause, step line by line, click a line number to stop there, see variables, sensor values and the Brain screen, and run from ¼× to 4×.
  - **Drive** it with the keyboard, the on-screen controller or a gamepad.
  - **To the real robot:** Program → Copy the program for VEXcode, then paste it into a Python project in VEXcode IQ. Python projects saved by VEXcode (`.iqpython`) and `.py` files open too.
  - **What it doesn't simulate:** bean bags slide when pushed but can't be picked up or scored, pneumatics and the Vision Sensor don't work in the simulator, and it can't send programs to the Brain itself. Check motor directions once on the real robot.
- **Checks** (Run menu):
  - "Can it be built?": loose parts, parts only resting, parts held by one pin, shafts that can slide out.
  - Overlaps.
  - A drop test.
  - Mass, size and centre of mass, including the 11 × 20 × 15 in fit.
  - Air check.
- **Pictures** (P): any angle, up to 4K or transparent background, realistic, blueprint, cut in half, or four views on one sheet.
- **Build instructions:** a step-by-step viewer with the parts needed for each step, read aloud, and print to PDF. Steps follow what holds each part on, so nothing is built in mid-air; folders that hold together are built as modules first, and each chain or tank tread is a single step once its sprockets are on. Also a printable parts list.
- **Versions:** saved snapshots you can restore and compare, and a text share code you can paste.
- **Recent robots:** File › Recent robots brings back the last 12 robots you replaced with New or Open.
- **Notes** (C): pinned to parts, with resolve and reopen.
- **Modules:** a library of saved sub-assemblies, with three starter ones.
- **Community library:** lifts, claws, gearboxes and whole robots that you can open, take apart and change. **File → Share to the library…** sends one of yours; it goes up after someone has looked at it.
- **Chains and tank treads:** built from real links around chosen sprockets, with slack reported.
- **Rubber bands:** #32, #64 or #117B, with stretch shown.
- **Pneumatics:**
  - Run tubing between air ports.
  - The air check follows the air from the pump, through the tank and the control unit's P/A/B ports, to each cylinder.
- **Cut-away view:** slice the model along X, Y or Z.
- **Competition field:** the Level Up field, built by your sim's own field code (copied into `src/sim/`) with simple walls (or the real VEX CAD perimeter, in a copy where `tools/build-field.mjs` has been run). Parts placed on it rest on whatever is underneath. The game elements are also library parts under Other › Game.

## Rebuilding (for developers)

```bash
export PATH=~/.local/node-v24.22.3-darwin-arm64/bin:$PATH
node tools/build-parts.mjs <folder-of-VEX-STEP-files> [...]   # your own VEX download → parts/*.js (never committed)
node tools/build.mjs            # src/ → app.js (add --dev for unminified)
node tools/thumb-bake.mjs       # then open http://127.0.0.1:5199 and run cad.bakeThumbs()
bash tools/make-app.sh          # → VIQCAD.app
node tools/build-site.mjs       # → dist/viqcad-site/ and dist/viqcad-site.zip, the website version (no VEX models in it)
```

`tools/build-parts.mjs` and the app's **Get VEX parts** screen share one converter (`src/partconv.js`), so both make identical parts. When `parts/` holds built parts (with `parts/bundled.js`), the app in this folder uses them directly; `VIQCAD_BUNDLE_PARTS=1 bash tools/make-app.sh` puts them inside the app, for your own copy only. Releases never include VEX's models: `tools/release.sh` refuses to package them. The STEP reader in `lib/occt/` is occt-import-js (LGPL-2.1, unmodified).

The website version is the same app with a few changes in `src/feat-site.js`: the Codex button points to the Mac app, and it reminds people to save a file, because a website can only keep robots in the browser. [viqcad.com](https://viqcad.com) runs on Cloudflare Workers. To update it, open the `viqcad` project under **Workers & Pages** in Cloudflare, click **New deployment** and drop in the zip. For a new project, choose **Upload your static files**. `_headers` holds its security rules and `404.html` stops missing files from returning the home page.

**The website** (`site/`) has the homepage at `/`, the builder at `/build`, the library at `/library` and the owner's review page at `/review`. The homepage's film is drawn live in the browser (`site/scene.js`). Its clouds are baked: `node tools/bake-clouds.mjs`, then open the address it prints. With `--vex-parts` its robot is `library/s-beach-robot.json`, packed by `tools/film-robot.mjs`; without VEX's parts it's a stand-in made from numbers (`site/kit.js`). The homepage's screenshots and the starter models' pictures are drawn from VEX's models, so they aren't in this repository; the build lists the ones that are missing. To try it all on your computer, library included:

```bash
node tools/serve-site.mjs --port=5240   # then open http://127.0.0.1:5240
```

**The library** is one small Cloudflare Worker with a database: see [cloud/README.md](cloud/README.md). Its starter models come from `tools/make-starters.mjs`, and `node tools/test-library.mjs` tests the Worker.

Self-test the built app (writes results and a window snapshot, then quits). `VIQCAD_PARTS_DIR` keeps test parts out of your real folder, and `VIQCAD_SELFTEST_IMPORT` imports a zip served from localhost first:
`VIQCAD_SELFTEST=/tmp/selftest.json VIQCAD_PARTS_DIR=/tmp/parts ./VIQCAD.app/Contents/MacOS/VIQCAD`

`src/` layout: `feat-codex.js` (Codex panel and tools), `feat-code.js` and `code/` (Code mode: the Python reader and runner, blocks, flowchart, editor, robot setup and simulator), `viewport.js` (rendering), `snap.js` (connectors, snapping, collisions, connection graph), `interact.js` (mouse and keyboard), `ui.js` (panels and menus), `doc.js` (document, undo, autosave), `feat-*.js` (feature modules), `sim/` (the Level Up field code from the sim project). `window.cad` is a scripting API over all of it.

## Building with Codex

Click **Codex** in the top bar and say what you want, like "build a drivetrain with four omni wheels". Codex can build with you:

- It adds parts and plugs them together like you would: pins into holes, beams onto pins, gears onto shafts, tires onto hubs.
- It moves, turns, recolours, groups and deletes parts, and can point at parts by selecting them.
- It runs the checks (can it be built, overlaps, mass, air, what the motors drive) and looks at the model from any angle.
- It asks *you* when a choice is yours: a question card with buttons appears in the panel.
- Every change it makes is one undo step (⌘Z).

Codex works on the robot itself. It can't see or change your program in **Code** yet.

### Setting it up

You need:

- **Codex:** the [Codex CLI](https://developers.openai.com/codex/cli/). If you have the ChatGPT or Codex app in Applications, VIQCAD uses the Codex inside it when there is one.
- **Node.js** 18 or newer, from [nodejs.org](https://nodejs.org). The one inside the ChatGPT app works too, when it has one.

If you're already signed in to Codex, the panel is ready. If not, press **Sign in…**: a Terminal window opens and your browser asks you to sign in with ChatGPT. VIQCAD never sees your password. Then press **I've signed in**.

### Using the panel

- **Share my view** sends a picture of what you're looking at with your message.
- **The model menu** lists the models your Codex offers.
- **Stop** ends a reply early. **＋** starts a new conversation.
- The panel keeps your messages on this Mac. After you quit VIQCAD, Codex starts fresh and doesn't remember the earlier chat.

**Dictation:** click the mic (or press ⌥Space), talk, then click again. The words appear in the message box so you can check them before sending. Esc cancels. Whisper does this on your Mac, so your voice never leaves the computer. To set it up, run `brew install whisper-cpp` and put a Whisper model file (`ggml-*.bin`, such as large-v3-turbo) in `~/.viqcad/models/`. The first time, macOS asks to allow the microphone.

### From a separate Codex chat

You can also use VIQCAD's tools from Codex outside the app. Keep your robot open in VIQCAD, then run the setup command shown in the panel's **⋯** menu, once. From a source checkout, this does the same:

```bash
codex mcp add viqcad -- "$(command -v node)" "$PWD/bridge/stdio.mjs"
```

Start a new Codex chat and try "Use VIQCAD to inspect the open robot and report any loose parts. Leave the design unchanged." To disconnect it again, run `codex mcp remove viqcad`.

### What it can reach

- **On your Mac:** the panel runs Codex read-only, with its shell and web search switched off and your own Codex settings ignored. VIQCAD's CAD tools (`bridge/tools.mjs`) are what it works with.
- **Sent to OpenAI:** your messages, the pictures you share and what the tools report about your robot go to OpenAI through your Codex sign-in. Codex may keep its own history of the chat.

### How it works (for developers)

The Mac app starts `bridge/codex-bridge.mjs`; in a browser, run `node bridge/codex-bridge.mjs` before opening the page. It listens on 127.0.0.1:5290 only, behind a private key in `~/.viqcad/bridge.json`. Never share that file or the generated `bridge-config.js`. For each message it runs `codex exec --json` (`bridge/codex.mjs`) and resumes the same thread.

Each tool call goes to the open VIQCAD window, which does the work in `src/feat-codex.js`. `bridge/stdio.mjs` passes on calls from separate Codex chats, and lists the tools even when VIQCAD is closed. The log is `~/.viqcad/bridge.log`.
