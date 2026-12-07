# GLM 5.4 3D Printer

A desktop FDM 3D printer simulated in the browser with Three.js. The model is really sliced
in the browser, the machine really follows the toolpath, and the result is meant to look
cinematic to a general audience.

The bed never moves. The carriage slides along a crossbar, the crossbar runs front to back on
two side rails, and those rails rise on two posts at the back, so the print stays still while
the head does the travelling (`src/scene/printer.ts`, `setPose`).

## Commands

```bash
pnpm install     # three, vite, typescript and @types/three are the only dependencies
pnpm dev         # http://127.0.0.1:5173/printer/
pnpm build       # production build in dist/printer/
pnpm preview     # serves dist/ at http://127.0.0.1:4173/printer/
pnpm typecheck   # tsc --noEmit
pnpm test        # node --test on src/**/*.test.ts (Node strips the types itself)
pnpm check       # typecheck + test + build: must be green before any hand-off
```

Localhost only. Never bind a server to `0.0.0.0`.

## Rules of the code

- **Units.** Print space is millimetres, Z up, origin at the front-left corner of the bed.
  Scene space is three.js units with 1 unit = 1 cm, Y up. Convert with `sceneX`, `sceneY`
  and `sceneZ` from `src/core/constants.ts`.
- **Contracts** live in `src/core/types.ts` and `src/core/constants.ts`. Treat them as fixed.
  If one is wrong, say so in your report instead of editing it.
- **Imports** inside `src/` use explicit `.ts` extensions and `import type` for types.
  Node runs the tests by stripping types, so there are no enums, namespaces or parameter
  properties.
- **The installed packages are the API reference**: three 0.187.0 and @types/three 0.187.0
  under `node_modules/`. Check a signature there before you use it. Releases change.
- **No per-frame allocations** in the render loop, and dispose every GPU resource that a
  function replaces.
- **No new dependency** without the owner's approval.
- **The repository** is `0xtrou/glm5.4-3d-printer` on GitHub, and it is public. Nothing
  private goes into it: no credentials, no personal paths, no logins or e-mail addresses.
- **Commits carry the owner's GitHub identity only.** Before the first commit of a session,
  `gh auth status` must show that account as active and `git config user.email` inside the
  repository must match it; set the identity locally, never `--global`.
- **Work on a `wt/<slug>` branch in a linked worktree**, never on `main` in the root checkout,
  and push from that worktree. The root checkout only fetches and pulls.
- **UI copy is English.** No emoji, no external fonts, no image files: visuals are code.
- **No assets from third parties.** Every model, texture and icon is generated in code. The
  one exception is the GitHub mark beside the name, which links to the repository.
- **The privacy page describes the code.** Apart from the PostHog snippet in each page's
  `<head>` (product analytics and session replay with inputs masked, through
  `https://solo.engineer/ingest`), the simulator makes no requests after loading and stores nothing. Code that changes that must change `public/privacy/` in
  the same commit.

## Map

| Path | What lives there |
| --- | --- |
| `index.html` | `#stage` (canvas mount) and `#hud` (interface), script tag |
| `src/main.ts` | Boot: reads the URL parameters (see `README.md`), wires the interface to the app, exposes `window.__printer` for checks |
| `src/app.ts` | `PrinterApp`: owns the machine, the rig, the views and the render loop |
| `src/core/` | Contracts (`types.ts`), shared values (`constants.ts`), `readMove` |
| `src/print/models.ts` | `createModelGeometry(id)`, `toSliceMesh(geometry)` |
| `src/print/slicer.ts` | `sliceMesh(mesh, settings, modelId): Toolpath` |
| `src/print/gcode.ts` | `GcodeFormatter`, `gcodePhaseLines(phase)` |
| `src/print/machine.ts` | `Machine`: the simulated printer's state over time |
| `src/scene/materials.ts` | `createMaterials()`, `createFilamentMaterial(color)` |
| `src/scene/printer.ts` | `createPrinterRig()`: geometry and kinematics |
| `src/scene/quality.ts` | `QualityController` and the quality tiers, as pure logic |
| `src/scene/stage.ts` | `createStage(container)`: renderer, lights, post-processing |
| `src/scene/camera.ts` | `createCameraRig(camera, domElement, target)`: orbit, the shots `hero`, `front` (the Action shot), `top`, `nozzle`, and the director |
| `src/scene/extrusion.ts` | `createExtrusionView()`: deposited material |
| `src/scene/effects.ts` | `createEffects(parts)`: fans, spool, filament, lights, LCD |
| `src/ui/` | `hud.ts`, `audio.ts`, `style.css` |
| `public/` | `privacy/`, `terms/`, `licences/`: static pages, no scripts, linked from the footer |
| `wrangler.jsonc` | Production: the Worker's name, its static assets and its routes |

## Visual direction

- **Set:** a dark studio. Charcoal gradient backdrop, a dark floor with a soft pool of light
  under the printer, a faint grid. Warm key light from the front right, a cool rim light from
  the back left, a low cool light from the back right that draws the frame's edges, light
  environment reflections.
- **Printer:** black anodised aluminium with visible V-slot grooves, satin lead screws and
  pulleys, matte black moulded parts, orange knobs and power switch, dark speckled PEI build
  plate, a status LED strip on the crossbar that changes colour with the phase.
- **The print is the subject.** The Action shot and the director spend most of their time
  close enough to read the layers; the Hero shot shows the whole machine while it homes and
  heats.
- **A ghost of the model** stands on the bed until the first layers go down
  (`GHOST_FADE_END`), unless the viewer keeps it on.
- **Plastic:** the filament colour the viewer chose, a soft gloss, clearly visible layer
  lines.
- **Post:** ACES tone mapping, light bloom, anti-aliasing. Quality steps down by itself on
  slow machines.
- **Interface:** dark glass panels, system fonts, tabular numerals, the filament colour as
  the accent, one plain-English status line. Restrained.

## Deploying

Only on the owner's instruction, and only after `pnpm check` is green.

```bash
wrangler whoami      # from this folder: must show the account that owns the zone
wrangler deploy --dry-run
wrangler deploy
```

`wrangler` is the wrapper on `PATH` for that one account. Never `pnpm exec wrangler` or
`npx wrangler`: they skip the wrapper and run without its login. Then compare every file of
`dist/` with the live site (a SHA-256 of each is enough) and load the live page with
`?debug=1&report=1` to read an empty `errors` list.

Rollback: `wrangler deployments status` lists the versions, `wrangler rollback <version-id>`
restores an earlier one, and `wrangler delete` removes the Worker and its domain, which is the
way back to having no site. A new Worker name should first be rehearsed on a throwaway name
with no domain: deploy it, then delete it.

## Checking the picture

A picture cannot be judged from code. The Chromium that Playwright already installed can load
the page and save a screenshot, with no extra package:

```bash
"$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell" \
  --headless --use-angle=metal --hide-scrollbars --run-all-compositor-stages-before-draw \
  --window-size=1440,900 --virtual-time-budget=3500 --screenshot=/tmp/shot.png \
  "http://127.0.0.1:5173/printer/?debug=1&report=1&t=0.45&still=1&auto=0&cam=hero"
```

Load the page with `report=1` and read `<html data-report>`: phase, layer, camera, tier, errors.
The page starts printing by itself, so an idle picture needs `play=0`. Virtual time renders only
a handful of frames, so a camera that follows the nozzle may not have settled in a capture:
judge that shot in a live browser.

Judge brightness with numbers, not with eyes. Decode the PNG with Node's `zlib` (the filters are
plain; about sixty lines), average a rectangle over the part in question and count the pixels
that are blown out, then compare two captures taken the same way. Write such a script under
`.tmp/` and delete it afterwards: four visual guesses at a glare were wrong before one
measurement found the part.
When something looks wrong, do not guess at the cause: switch one thing at a time and measure.
`hide=<names>` removes named parts of the scene, and `bloom=0` takes the glow away, so the
source of a bright patch can be isolated by comparing screenshots. Every part that matters has
a `name` (`bed-plate`, `status-led`, `roads`, `rig-static-<colour>`, ...).

## Traps found the hard way

- **A canvas keeps its pixel size as its CSS size.** After `renderer.setPixelRatio(2)` a canvas
  fills twice the window unless its CSS says `width: 100%; height: 100%`. On a pixel ratio of 1
  the bug is invisible, so always check on a 2× screen or with the device ratio forced.
- **Anything brighter than the glow threshold gets amplified.** One mirror-finish metal strip
  reflecting the environment is enough to wash out half the frame. Metals here are satin, and
  the emissive parts (status strip, nozzle glow) stay under the threshold. A polished heatsink
  read as a white blob, and steel idlers flared at some angles whatever their roughness, which
  is why the idlers are black plastic.
- **`camera.setViewOffset` writes `camera.aspect`** from its first two arguments. Passing
  `1, 1` to work in fractions squared the picture on every phone. Pass the real aspect, or call
  `camera.clearViewOffset()` when no offset is wanted.
- **A white page from the headless browser is usually no server**, not a bug in the page:
  check `lsof -nP -iTCP:5173 -sTCP:LISTEN` first. An interrupted request stops the dev server
  and every sub-agent that was running.
- **The first deploy of a new Worker name can fail after the upload** with "This Worker does
  not exist on your account [code: 10007]". wrangler 4.157.0 asks for the Worker's settings
  before they are readable, gives up, and never reaches the step that attaches the domain. The
  Worker then exists without an address. Run `wrangler deploy` again and confirm with
  `wrangler deployments status`.
- **`wrangler delete` does not wait for an answer** when it is run from an agent: the
  confirmation falls back to "yes". Run it only when the Worker is meant to go.
- **A new custom domain has no certificate for about two minutes.** The TLS handshake fails
  until Cloudflare has issued it; that is not a broken deploy.
- **`shadow.camera` needs `updateProjectionMatrix()`** after its bounds change, or the old
  frustum stays in force.
- **`HTMLElement.hidden` is `boolean | "until-found"`**, so `!element.hidden` is not a boolean
  toggle. Write `element.hidden !== false`, and test the toggle from a key press.
- **A throttled tab is not a slow machine.** Give the quality controller the real frame time,
  not the clamped step the simulation takes.

## Working as a subagent

- You own only the files listed in your task. Never edit another file.
- **Work in small steps.** The model provider rejects long requests: one that runs for many
  minutes fails, and the work it was producing is lost. Never put more than about 120 lines
  of code in one tool call. Create a file as a short skeleton that compiles, then fill it in
  with several small edits, one function or one section at a time. A convenient way to append:
  keep a marker line such as `// __append_here__` at the end of the file and replace it with
  the new section followed by a new marker.
- Never start a dev server, never install packages, never touch git.
- Gate every heavy command (type check, tests, build) through `heavy-gate`, one command per
  call, and read the exit line it appends:

  ```bash
  HEAVY_LABEL=<slug> heavy-gate <command> <args…> > .tmp/<slug>.log 2>&1; echo "exit=$?" >> .tmp/<slug>.log
  ```

  Pass the command as separate words. Three heavy runs fit on this host; a fourth waits.
  A shell command always starts in another folder, so begin each one by changing into the
  project folder (`cd <project> &&`).
- `tsc` reports the whole project. While the other agents are still writing their files,
  errors in files you do not own are expected: fix only yours.
- Scratch files go under `.tmp/` and are deleted before you report.
- Report what you built, what you verified (the command and its output), what you could not
  verify, and every choice you made that the task left open.
