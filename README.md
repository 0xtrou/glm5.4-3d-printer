# GLM 5.4 3D Printer

[![Live](https://img.shields.io/badge/live-opensource.solo.engineer%2Fprinter-ff6a45)](https://opensource.solo.engineer/printer)
[![Three.js](https://img.shields.io/badge/Three.js-r187-222222)](https://threejs.org)
[![Hosted on Vercel](https://img.shields.io/badge/Vercel-static-000)](https://vercel.com)

A desktop FDM 3D printer, simulated in the browser with Three.js. Nothing about the print is
faked: the model is really sliced in the page, a simulated machine plays the toolpath back with
acceleration, heating and cooling, and the deposited plastic is drawn road by road.

Built for a general audience: it starts printing by itself when the page opens. Pick a model
and a colour, and watch.

**Live: <https://opensource.solo.engineer/printer>**

On X: [@_solo_engineer](https://x.com/_solo_engineer), the official account for solo.engineer projects.

## Run it

```bash
pnpm install
pnpm dev        # http://127.0.0.1:5173/printer/
```

```bash
pnpm build      # production build in dist/printer/
pnpm preview    # serves dist/ at http://127.0.0.1:4173/printer/
pnpm check      # type check, tests and build: must be green
```

The only dependencies are `three`, `vite`, `typescript` and `@types/three`. There are no image,
font or model files: every mesh, texture and sound is generated in code. Node 22 or newer runs
the tests by stripping the TypeScript itself.

## What you can do

- **What to print**: Twist Vase, Chess Pawn, Rocket, Gear, Heart. Choosing one slices it and
  starts printing it.
- **Filament**: eight colours. The colour reaches the spool, the print, the status strip on the
  printer and the interface itself.
- **Speed**: Auto finishes a print in about three minutes and says what it would really take, or
  1×, 10×, 30×, 100×.
- **Playback**: Print, Pause, Resume, Restart, and a slider that scrubs through the print.
- **Camera**: Hero (the whole machine), Action (the bed and the print, up close), Top, Nozzle,
  or Auto, which moves between them for as long as you leave it alone. Drag to orbit, scroll
  to zoom.
- **View**: the live G-code, and the machine's sound, which is off until you turn it on. A
  translucent ghost of the finished model shows what is coming and steps aside as the first
  layers go down; Ghost preview keeps it on.

Keyboard: `Space` print, pause or resume, `R` restart, `1`–`4` camera, `C` auto camera, `G`
ghost preview, `?` help.

## URL parameters

All optional: `model`, `filament`, `speed`, `cam=hero|front|top|nozzle` (`front` is the Action
shot), `auto=0`, `ghost=1`, `t=0..1` (jump to that point of the print), `still=1` (freeze time
there), `play=0` (do not start by itself), `hud=0`, plus four for checks:
`debug=1` records console errors, `report=1` publishes the page's numbers in
`<html data-report>`, `bloom=0` turns the glow off, and `hide=a,b` keeps named scene parts out
of the picture.

## How it is built

| Path | What lives there |
| --- | --- |
| `src/core/` | Contracts and shared values: units, print profile, pacing, palette |
| `src/print/models.ts` | The five printable meshes, watertight, generated in code |
| `src/print/slicer.ts` | Plane cuts, contour chaining, perimeters, scanline infill, skirt |
| `src/print/machine.ts` | The simulated printer: each phase is a function of its own time |
| `src/print/gcode.ts` | The G-code the console shows |
| `src/scene/` | Materials, the printer rig, lighting, camera, deposited plastic, effects |
| `src/ui/` | The interface and the synthesised sound |
| `src/app.ts`, `src/main.ts` | Wiring, the render loop, start-up |
| `public/` | The legal pages, as plain HTML with no scripts |
| `vercel.json`, `deploy/production.json`, `scripts/deploy.mjs` | Where and how the built site is deployed |

Two facts explain most of the design. Print space is millimetres with Z up; scene space is
centimetres with Y up, and `sceneX`, `sceneY`, `sceneZ` convert between them. The machine's
state is computed from time rather than stepped, so seeking, pausing and running at any speed
are exact.

The bed never moves: the carriage slides along a crossbar, the crossbar runs on two side rails,
and those rails rise on two posts at the back, so the print stays still while the head does the
travelling. At the end of a job the head lifts, leaves the part and cools away from it.

The picture adapts to the machine it runs on: when frames are slow the pixel ratio drops, then
the glow, then the shadows. Frames slower than a quarter of a second are ignored, because they
come from a hidden tab and say nothing about the machine.

## Privacy and legal pages

Apart from PostHog product analytics and session replay (inputs masked, sent through the
first-party proxy at `https://solo.engineer/ingest`), the simulator makes no requests once the
page has loaded and stores nothing in the browser. The pages in `public/` say so in plain words and are linked from the footer of the
simulator:

- [/privacy/](https://opensource.solo.engineer/printer/privacy/) Privacy Policy
- [/terms/](https://opensource.solo.engineer/printer/terms/) Terms of Use
- [/licences/](https://opensource.solo.engineer/printer/licences/) Licences (Three.js under the MIT
  License, reproduced in full)

The Vite dev server answers `/privacy/` with the simulator. In development open
`/printer/privacy/index.html`, or use `pnpm preview`.

If code is added that fetches, stores or tracks anything, the privacy page has to change with it.

## Deploying

Production is the Vercel project `glm54-3d-printer` (team `team_8uJP6ydO0XIry6lzBuHU1VDg`), served at https://opensource.solo.engineer/printer/ through the
`solo-opensource` index project's rewrites (github.com/0xtrou/solo.engineer, `packages/opensource/vercel.json`). The base path is `/printer`.

Everything is declared in `deploy/production.json` (project settings, domains, env var names and where each value comes from,
the Cloudflare DNS the URL depends on, and what was retired). Deploys are by hand with the Vercel CLI; there is no CI and no Git
auto-deploy (the Git link is disconnected).

```bash
export VERCEL_API_KEY=...        # token for the owner's Vercel team
pnpm run deploy    # idempotent: ensures the project, settings, domains and env, then `vercel deploy --prod`
pnpm run deploy:check # read-only diff of live state against deploy/production.json (exit 1 on drift); run it after every deploy
```

Env var names: none (values are never committed; the manifest names the shell variable each one is set from).
Set `CLOUDFLARE_API_TOKEN` as well to include the DNS check. Retired on 2026-12-07: the Cloudflare Worker(s) and route(s) listed under
`retired` in the manifest. Do not recreate them.

## Verified, and not

- 37 tests cover the slicer, the machine, the meshes, the rig's kinematics, the deposited
  plastic, the quality controller, the interface's captions, readings and main button, and the
  sound levels.
- Frame time on an Apple M3 Max, in a 1280×720 browser view, at the highest quality, printing
  the Twist Vase. Mid-print, with 4.6 million triangles on the bed: 8.3 ms per frame at pixel
  ratio 1 and 10.3 ms at pixel ratio 2. Near the end, with 8.6 million: 12 ms in the Action shot
  and 18 ms in the Nozzle shot at pixel ratio 2. (Pixel ratio 2 was forced in that view; a
  Retina display also costs compositing, which was not measured.)
- Checked in screenshots at 1440×900 and at 390×844 for the phone layout, and in a real browser
  on the deployed site: every file of the build compared byte for byte, the page's own error
  report empty, no overflow at either size.
- Not measured: phones and slow machines. The adaptive quality is there for them, but it has not
  been profiled on real hardware.

## Licences

The simulator's own code is published here without a licence, so no permission is given to
reuse it beyond what the GitHub Terms of Service allow for public repositories. Three.js is
used under the MIT License; see the [Licences page](https://opensource.solo.engineer/printer/licences/).
