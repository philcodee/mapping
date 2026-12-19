# Session log — 18 Nov 2026

The changes made in this session, on top of `78c8ee2` (Merge pull request #1). Nothing has been
committed yet. Use this log to bring the work into a fork or branch.

## At a glance

| Area | What changed |
| --- | --- |
| Camera | **Rotate 180°** option for an upside-down webcam |
| Camera | **Hand** detection mode: MediaPipe fingertip tracking. Resting a fingertip on a polygon switches it on or off |
| Camera | **Pointer tags**: ArUco tags 40 and 41 cast a beam at polygons. Ported from `prototype/` |
| All pages | Projected pulsing beams in place of the prototype's sonar clicks |
| All pages | Polygons **explode** when a pointer is held on them |
| Projector | **Game mode**: pixel-art fruit flies to blow up; big ones need 2 players |
| Removed | **Cover** mode was built and then removed at the user's request (none of it remains) |

Diff against `78c8ee2`: 7 tracked files changed, about 950 lines added and 26 removed. There are also new untracked files (see [Files](#files)).

## Files

### Modified

| File | Changes |
| --- | --- |
| `camera.js` | Rotate 180°, Hand mode, touch-to-toggle, pointer-tag detection and beams, the hold that blows polygons up, and a shared `readLuma()` helper |
| `camera.html` | Rotate checkbox, Hand mode option, Track pointer tags checkbox, help text |
| `shared.js` | Polygon on/off drawing, detection progress ring, `castBeam` (beam casting), pulsing beams, explosions, fruit-fly sprites, `animate()` redraw loop |
| `projector.js` | Draws beams; redraws continuously while things animate; game mode |
| `projector.html` | **Game** button (key T) |
| `geometry.js` | Draws beams and progress rings; redraws continuously while things animate |
| `README.md` | Docs for Rotate, Hand mode, pointer tags, explosions and the game |

### New (untracked)

| Path | What |
| --- | --- |
| `aruco.worker.js` | ArUco detector Web Worker, copied from `prototype/detector.worker.js` (unchanged) |
| `vendor/` | js-aruco2 (`cv.js`, `aruco.js`, `aruco_4x4_1000.js`) and its `LICENSE.txt` (MIT), copied from `prototype/vendor/` |
| `session-log.md` | This file |
| `aruco/`, `prototype/` | Were already in the folder before this session and are untracked. Not changed. `prototype/` is the source of the pointer feature |

When forking, commit `aruco.worker.js` and `vendor/` together with the code. The camera page loads both.
Whether `aruco/` and `prototype/` belong in the repo is up to you.

## Changes in detail

### 1. Camera Rotate 180°

**Problem:** the camera feed looked upside down. The code wasn't flipping anything (`ctx.drawImage` drew frames as they came). The webcam was physically mounted 180° round from the projector's view. The camera's A–D handles were also misplaced, so overlays didn't line up.

**Change:** a per-camera-view **Rotate 180° (camera mounted upside down)** checkbox.
- Camera coordinates are now stored for the frame as displayed, the right way up. Only drawing the video and reading its pixels see the raw orientation.
- Ticking or unticking it turns every set's A–D handles with the image, so existing calibration stays on the same physical points.
- Saved per view as `view.data().rotate`. Tabs mirroring the same view stay in step.

### 2. Hand mode and touch-to-toggle

- New detection mode **Hand (fingertip touches toggle polygons)**. It uses MediaPipe Tasks Vision `HandLandmarker` 0.10.14, loaded from jsDelivr when first picked, with its model from Google Storage. It tries the GPU first and falls back to the CPU. It tracks the index fingertip (landmark 8) of up to 4 hands.
- **Touch-to-toggle:** a fingertip that stays on a polygon for 600 ms flips that polygon's new `on` field.
  - **Grace:** a 250 ms grace period covers brief tracking losses.
  - **Leave first:** the finger must leave before it can flip the same polygon again.
  - **Two cameras:** a 1 s cooldown (`toggledAt`) stops two cameras both flipping the same polygon.
- **Display:**
  - Polygons that are on are drawn solid on every page.
  - A ring around the detection marker fills during the hold (`drawDetection(…, progress)`).
  - A detection merely passing over a polygon now gives a lighter highlight (+0.25 alpha, down from +0.45), so it doesn't look like "on".
- **Limitation:** this needs internet access the first time. The user found it unreliable in dim light, which led to the cover-mode experiment below.

### 3. Cover mode (removed)

An experiment that watched each projected polygon for a hand blocking its light, with a calibration step. The user asked for it to be removed, and all of its code, UI and docs are gone. The only leftover is the `readLuma()` helper in `camera.js`, which the brightest-spot and motion detectors now use too.

### 4. Pointer tags (ported from `prototype/`)

Source: `prototype/pointer.js` (`castBeam`), `prototype/sheetcam.js` (heading from the tag's top edge), `prototype/detector.worker.js`.

- **Turning it on:** a **Track pointer tags (ArUco 40, 41)** checkbox on the camera page, saved per view (`view.data().tags`). It runs alongside any detection mode.
- **Detection:**
  - Full video frames go to `aruco.worker.js`, which uses `DICT_4X4_50`, the first 50 codes of `ARUCO_4X4_1000`.
  - Each tag's centre and the middle of its top edge (corners 0 → 1) are smoothed (factor 0.35) and kept through 400 ms of missed frames.
  - Both points are then mapped into true geometry through the camera homography of the set whose outline contains the tag, or the active set otherwise.
- **Beam:** `PM.castBeam(origin, heading, polygons, selfR)` in `shared.js` follows the prototype's rules:
  - It's a ±2° cone of 9 rays.
  - From outside a polygon, the beam stops where it enters it.
  - From inside, it stops at that polygon's own edge ("the edge of X").
  - On a shared edge, the neighbour wins.
  - Distance is measured from the tag's front edge.
  - Tested in Node against the prototype's cases.
- **Detections** gain `name` and `aim: { heading, charge, hit: { polyId, name, dist, pt } | null }`. `hitIds()` highlights the polygon a tag is aimed at rather than the one it sits in. The sidebars read "aimed at X, N away".
- **Display, in place of sound:** `PM.drawBeams()` draws a yellow beam on the projector, geometry and camera pages.
  - On a target, it flashes and fades with a ring spreading from the hit point.
  - Flash rate: every 125 ms (8 a second) at a distance of 10 units or less, slowing to every 1000 ms at 500 or more (`BEAM` in `shared.js`).
  - With no target, the beam is dashed and steady.
- **Not ported:** the prototype's `zones.json` zones, walls and easter egg (draw them as polygons instead), the per-tag `offsetDeg`, and all audio.

### 5. Explosions

- **Trigger:** holding one tag's beam on a polygon for 1 s blows it up. A white charge ring fills at the hit point (`aim.charge`).
  - The camera sets `explodedAt = Date.now()` on the polygon and publishes the geometry.
  - The beam must leave the polygon before it can blow it up again. Time spent aimed at the gap while the polygon is gone doesn't count as leaving.
- **Display only:** the polygon's points never change. `EXPLODE` in `shared.js`:

  | Phase | Duration |
  | --- | --- |
  | Hold to trigger | 1000 ms |
  | Burst: white flash, a shockwave lying flat on the surface, 32 seeded pieces flying, spinning, shrinking and fading | 1200 ms |
  | Gone | 3000 ms |
  | Fading back in | 800 ms |

- **Same on every page:** the pieces come from a random generator seeded with `id:explodedAt`.
- **While gone,** a polygon is skipped by `polygonsAt()` (so touches miss it) and by beam casting (so beams pass through it).
- **Redrawing:** `PM.animate(render)` keeps the event-driven projector and geometry pages redrawing every frame while beams pulse, polygons explode or flies buzz.

### 6. Game mode (projector)

- **T** or the **Game** button keeps `GAME.targets` (4) targets inside the active set's A–D area. It's saved per view and resumes when the page is reopened. Turning it off removes all the targets.
- **Targets:** polygons with `game`, `need` (1 or 2), `holdMs` (1, 2 or 3 s). They're placed clear of other polygons, and 35% need two players.
- **Who decides:** the projector tab running the game, because it sees every camera's pointers.
  - It counts the different pointers aimed at each target.
  - The charge fills while there are enough of them and drains over 400 ms otherwise.
  - A 2-player target with one pointer shows a flashing "Needs 2 players".
  - Once a target's burst has played, it's removed, and a new one spawns after 800 ms.
  - The camera ignores game targets for its own 1 s rule.
- **Run the game on one projector tab only.** Charge rings show only on that tab.
- **Tested** with a Node simulation using fake pointers: spawning, 1-player, 2-player with one pointer (no explosion), 2-player with two (explosion), and respawning.

### 7. Fruit-fly sprites

- **Targets are pixel-art fruit flies:** `sprite: 'fly'`, `center`, `size`, `heading`. Each fly's polygon is an invisible eight-sided hit area 0.6 × its size across. Small flies need one pointer; big flies (`GAME.bigFly` 0.2 vs `GAME.fly` 0.12 of the area's shorter side) need two.
- **Sprite:** `FLY` in `shared.js` holds two 17×17 frames written as text, with colours in `FLY_COLORS`.
  - Big red eyes with a shine, a slim muted tan-brown body with a darker tail tip, and no stripes or yellow.
  - Translucent wings folded back past the tail, and swung out mid-beat.
  - Redesigned twice after "looks like a bumblebee" feedback.
- **Mapping:** each sprite pixel is mapped through the homography as its own quad (grouped by colour), so the flies lie flat in perspective.
- **Motion:** hovering, wobbling and wing beats (about 11 a second) depend only on the clock and the fly's id, so they look the same on every page.
- **Projector colours:** dark colours are lifted to mid-tones, because a projector can't show black.
- **Blowing up:** a fly bursts into its own sprite pixels.
- **Hold time is no longer shown.** The thicker outline went with the polygons.

## Data model additions

Polygons in `geometry` may now carry:

```
on?, toggledAt?          touch-to-toggle state
explodedAt?              Date.now() when blown up
game?, need?, holdMs?    game target
sprite?, center?, size?, heading?   drawn as a fruit fly (points = hit area)
```

Camera view data (`pm:camera:<view>`): `rotate`, `tags`. Projector view data (`pm:projector:<view>`): `game`, `gameSet`.
Detections: `progress`, `name`, `aim`.

## Tuning knobs

| Constant | File | Controls |
| --- | --- | --- |
| `DWELL_MS`, `GRACE_MS`, `COOLDOWN_MS` | `camera.js` | Touch-to-toggle timing |
| `POINTER_TAGS`, `TAG_GRACE_MS`, `TAG_SMOOTHING` | `camera.js` | Which tags are pointers, and their tracking |
| `BEAM` | `shared.js` | Beam width and pulse rate against distance |
| `EXPLODE` | `shared.js` | Hold, burst, gone and fade timings |
| `GAME` | `projector.js` | Target count, 2-player share, hold times, drain, respawn, fly sizes |
| `FLY`, `FLY_COLORS`, `WING_ALPHA` | `shared.js` | Fly sprite |

## Testing status

- `node --check` passes for every script.
- **Node tests** (scratch scripts, not in the repo):
  - `castBeam` cases
  - every phase of the explosion drawing
  - the game simulation
  - both sprite frames, which have consistent dimensions and were rendered to an image for review
- **Not tested in a browser** with the real webcam, projector or tags: Hand mode, tag detection, beams, explosions, the game and the flies.

## Known limitations

- Hand mode needs internet the first time and struggles in dim light.
- 0.75″ pointer tags may be marginal at the C270's 1280×720 maximum. The prototype filmed at 1920×1080.
- Beam distances are in true-geometry units, not inches.
- A geometry edit published by another page at the same moment can overwrite a toggle or explosion. The whole geometry is sent each time.
- The game's charge rings show only on the projector tab running the game.

---

# Session log — 21 Nov 2026

The changes made in this session, on top of `ee3d710` (Create netlify.toml). Nothing has been
committed yet, so the Netlify site does not have any of this. Test on the local server (VS Code
Live Server).

## At a glance

| Area | What changed |
| --- | --- |
| Game | Flies on **any number of sets**. **Add fly** (key A) adds one to the active set. Each set keeps its own count |
| Game | Game controls (**Start / stop game**, **Add fly**) on the **geometry page** too |
| Game | **Traps**: tick *Trap set* on a set. Any shape drawn in it is a trap, and every fly flies into the newest trap and is caught. Its wall spawns a replacement, which heads for the trap too |
| Game | Game logic moved to **`game.js`** and runs on **whichever page is visible**. Background tabs are paused by the browser, which is why it used to stall when the projector was a hidden tab |
| Game | **Squish**: a fingertip (Hand mode) or the mouse (camera page, Edit tool) on a fly squishes it, with a splat effect |
| Sets | **Delete set** button on the geometry page. A deleted set's flies are removed; its other polygons move to another set |
| Camera | Falls back to the default webcam when the saved one is gone. Errors now show their name, so the message is never blank |
| Camera | **Hand mode is remembered** per camera view. It used to reset to "Pointer only" on every reload |
| Camera | Hand tracking is drawn on the video (green bones, white fingertips), with "Tracking N hands" in the status line. Every fingertip counts |
| Camera | For distant hands: 1920×1080 capture, lower detection thresholds, tracking cropped to the area the visible sets cover (dashed green box), and **Hand zoom** tiling (1×/2×/3×, default 2×) |

## Files

| File | Changes |
| --- | --- |
| `game.js` (new) | The whole game: spawning, beam charges, explosions, traps and flights, respawning. Hosted by one visible page at a time (`navigator.locks`); a page gives it up when hidden. Exposes `PM.game` |
| `shared.js` | Game controls (`gameOn`, `toggleGame`, `addFly`, `refreshGameButtons`); fly flights (`flyCenter`, `flySet`, `flyPose` follows `flyTo`); `drawSquish`; flies of deleted sets dropped in `normalise`; flying flies can't be hit |
| `projector.js` | Game logic removed (now in `game.js`); keeps the charge rings and the T / A keys |
| `projector.html` | **Add fly** button; loads `game.js` |
| `geometry.js`, `index.html` | **Game** section (start/stop, Add fly, Trap set); **Delete set**; fly count and "trap" in the set list; loads `game.js` |
| `camera.js`, `camera.html` | Webcam fallback and error names; squishing; remembered Hand mode; hand skeleton overlay; every fingertip; crop and Hand zoom tiling; loads `game.js` |
| `README.md` | Docs for all of the above |

## Data

Sets may now carry `flies` (how many flies the set keeps) and `trap` (shapes in it are traps).

Fly polygons may now carry:

```
squished?                         squished by a fingertip (drawn as a splat, not a burst)
flyTo?: { to, setId, start, end }  flying to a trap: from center to `to` between two Date.now() times
```

Camera view data: `mode` (detection mode) and `handZoom` are new. Projector view data no longer holds
the game: `game`, `gameSet` and `gameCounts` are deleted when a projector page loads.

## Tuning knobs

| Constant | File | Controls |
| --- | --- | --- |
| `GAME` | `game.js` (was `projector.js`) | 2-player share, hold times, drain, respawn, fly sizes, `trapSpeed`, `trapDelayMs` |
| `GAME_START_FLIES` | `shared.js` | Flies on the active set when the game starts (4) |
| `SQUISH_COLOR` | `shared.js` | Splat colour |
| `FINGERTIPS`, `HAND_MARGIN`, `TILE_OVERLAP`, `MAX_TILES` | `camera.js` | Hand tracking |

## Testing status

- `node --check` passes for every script.
- **Headless Chrome** (DevTools protocol, fake webcam, throwaway profile):
  - mouse squish on small and big flies
  - Hand mode survives a reload, and the tracker loads and runs, with and without tiling
  - traps with flies on two wall sets and the trap in a third: flies fly into the trap, are caught and replaced
  - the same with the geometry tab in front and the projector tab hidden
  - hosting moves to the projector when it is brought to the front
- **Not tested with a real hand or projector.**

## Known issues

- **Distant hands are still not tracked reliably.** The user reported that the Hand zoom tiling
  made tracking worse. It is still in, defaulting to 2×. Set Hand zoom to 1×, or remove the tiling
  (`tilesFor`, `mergeHands`, `handTiles` in `camera.js`).
- A fly is drawn on its own surface until it enters the trap set's A–D area, so sets must be laid out
  in the true geometry the way the surfaces sit in the room.
- Charge rings and "Needs 2 players" show only on a projector page that is hosting the game.
- Run a show projector in its own window, not a background tab, so the browser never pauses it.

---

# Session log — 10 Dec 2026

The changes made in this session, on top of the uncommitted work already in the tree (base commit
`ee3d710`). Nothing has been committed yet, so the Netlify site does not have any of this.

## At a glance

| Area | What changed |
| --- | --- |
| Sound | **Fly buzz**: synthesized housefly buzz (from *Designing Sound*, Fig. 50.13, ported from a p5.js sketch). A set number of buzzes (0–8), each following a live fly and panned by its position; extras wander. Plays **only while a round's timer runs** |
| Camera | Squash sound, Fly buzz and Trap swarm settings moved out of the sidebar into a **⚙ settings modal with tabs** |
| Camera | Sound tabs show **where the sound is playing from** and whether the browser is blocking it |
| Rounds | **Timed rounds** with score and best score. Start triggers the flies; the **clock waits until the first fly reaches a trap** |
| Rounds | Projected **Timer**, **Scoreboard** and **Start button** panels in a pixel font, placed and dragged like polygons |
| Rounds | **Laser start**: hold the laser on the projected Start button (~1.2 s) to start a round |
| Visuals | Explosion shockwave is now a **stepped ring of pixel blocks** instead of a smooth circle |
| Visuals | Detection marker is a **pixel-art fly swatter** instead of the crosshair |
| Game | Flies leave the walls for a trap sooner (`lingerMs` 4–25 s → 0.5–6 s) |
| UI | Helper paragraphs on the Geometry and Camera pages are **commented out** in the HTML (not deleted) |
| Game | **The laser kills flies anywhere**: on the walls, flying in and at the trap, once held on a fly for 80 ms (`GAME.laserHoldMs`; gaps under 250 ms, `laserGapMs`, don't restart the hold). Previously it only worked at the trap |
| Camera | **Stricter laser detection** (Brightest spot mode): only inside the camera's ticked walls' A–D; a bright area over 1.5% of the image is ignored as projector light; score is brightness or, for a red dot, redness (luma counted red at 30%). A line under Sensitivity says what the search sees |
| Camera | Laser search reworked again: **brightness only** (the redness score picked up red reflections off the pointer); **Sensitivity** threshold now 255 → 55 on a curve (`laserFloor`), fine at the strict end, default 10 (253); only the **brightest spot and the bright pixels touching it** count; searched on a **480-wide** copy of the frame (`LASER_PROBE_W`), as at 160 wide a dot averaged away |
| Rounds | The clock and the buzz now **start the moment a round starts** (the wait for the first fly to reach a trap is gone, now that walls can be played) |
| Sound | **Start and end tones**: short square-wave arpeggios, rising (C5 E5 G5 C6) at the start of a round and falling (G5 E5 C5 G4) at time's up (`TONES` in `game.js`); played by the page running the game |
| Camera | **Tones** tab in the ⚙ settings: on/off, volume (0–0.5, default 0.02), ▶ Start tone / ▶ End tone tests; saved as `pm:tones`. `settingsPanel` no longer needs a preset menu |
| UI | **Dropdowns** get more padding and a custom arrow set in from the edge (`style.css`) |
| Game | Laser **kill radius** doubled: 1.5 fly lengths (`GAME.zapReach`) |
| Camera | Laser search **ignores steady light**: each camera keeps a slowly learned picture of the wall (`LASER_BG_SEC` 4 s) and only counts pixels `LASER_MIN_EXCESS` (25) brighter than usual. Stops projected handles, outlines and panels being taken for the laser (the "frozen swatter") |
| Camera | An **exposure slider** was tried and removed (it did nothing on the user's Mac webcam and seemed to cost autofocus). Cameras briefly switched exposure, white balance and focus back to automatic when started; removed, as it undid the user's manual exposure |
| Projector | The swatter for a **laser point is drawn in blues** on projectors (`SWATTER_COOL`): cameras were seeing the bright white/red projected swatter, taking it for the laser and holding it in place. A faint version was tried first and was too hard to see |
| Camera | A camera tab opened **without `?view=`** while Camera 1 is open elsewhere moves to the next free number; a deliberate duplicate shows a warning on the video |
| Camera | A camera tab **keeps detecting while hidden** (worker-driven loop, about 6 frames a second in a background tab instead of none), so two cameras can run as two tabs |

## Files

| File | Changes |
| --- | --- |
| `game.js` | Fly buzz engine (waveform, voices, random-walk behaviour, limiter), `PM.game.buzz` settings API, audio status publishing, scoring, round clock start/end, laser start button, shorter `lingerMs`, widgets excluded from traps |
| `shared.js` | `round` topic and `startRound` / `stopRound` / `finishRound` / `startClock`; `addWidget`; pixel `FONT` and `drawWidget`; `startCharge` / `startUsed` for the laser button; pixel shockwave in `drawBurst`; swatter `drawDetection`; widgets ignored by `polygonsAt` |
| `camera.html` | ⚙ button; `<dialog>` with Squash sound / Fly buzz / Trap swarm tabs; Buzzing flies − / ＋ stepper; audio status lines; helper text commented out |
| `camera.js` | Dialog and tab wiring; Fly buzz panel; − / ＋ stepper; audio status; `settingsPanel` formatting (`data-scale`, decimals from step) and `api.keep`; widgets excluded from pointer-tag beams |
| `index.html` | **Round** section: length, Start / Stop, status, ＋ Timer, ＋ Scoreboard, ＋ Start button (laser), Reset best; helper text commented out |
| `geometry.js` | Round controls and status; redraws on `round` messages; re-broadcasts `round` on hello |
| `camera.js` (later) | Hidden-tab fallback for the detection loop: `nextFrame()` plus a worker ticker |
| `editor.js` | Keys pressed inside an open dialog are ignored (Backspace on a slider can't delete a polygon) |
| `style.css` | Modal, tabs, column grid, stepper and status styles |
| `sketch.js` | The p5.js "Insect Synthesis Lab" the buzz came from. Only the housefly engine was ported; the file was moved to the macOS Trash |

## Data

New shared, persisted topic `round` (BroadcastChannel and `localStorage` `pm:round`):

```
{ secs, running, waiting, endsAt, score, best, newBest }
waiting   round started, clock not yet running (no fly at a trap yet)
endsAt    Date.now() time the clock runs out (0 while waiting)
```

Polygons may carry `widget: 'timer' | 'score' | 'start'`: a 4-point rectangle drawn as a panel.
Widgets can't be hit, squished, toggled, beamed at or used as traps.

New `localStorage` keys: `pm:buzz` (buzz settings), `pm:audio` (which page plays sound and whether
it is allowed), `pm:settings-tab` (last modal tab).

## Behaviour

- **Scoring**: +1 per fly that explodes while the clock runs, big or small, any way it is destroyed.
  The page running the game counts it.
- **Round flow**: Start (sidebar or laser) → flies start, Timer shows READY → first fly hovers at a
  trap → clock starts, buzz starts → time up: flies stop, buzz stops, best score kept (TIME UP /
  NEW BEST!). With no trap, the clock starts straight away. Stop ends a round without counting
  it for the best score.
- **Laser start button**: active only between rounds. After starting a round the laser must leave
  and come back before it can count again. Flickers under 300 ms don't reset the charge.
- **Buzz**: plays on the page running the game only, and only after that page has been clicked once
  (browser autoplay rules). ▶ Test in the Fly buzz tab plays on the current page at any time.

## Tuning knobs

| Constant | File | Controls |
| --- | --- | --- |
| `GAME.buzzVoices` | `game.js` | Most buzzes the count allows (8) |
| `GAME.lingerMs` | `game.js` | How long wall flies wait before flying to a trap (0.5–6 s) |
| `BUZZ_DEFAULTS`, `BUZZ_PRESETS` | `game.js` | Buzz sound; presets other than *Big sluggish* are untested starting points |
| `BUZZ_MAKEUP` | `game.js` | Buzz level boost before the limiter (3.2, about +10 dB) |
| `START` | `shared.js` | Laser dwell (1200 ms) and flicker grace (300 ms) for the Start button |
| `WIDGETS` | `shared.js` | Default size, colour and position of the Timer, Scoreboard and Start button |
| `SWATTER`, `SWATTER_COLORS`, `SWATTER_PX` | `shared.js` | Swatter marker sprite |
| `FONT` | `shared.js` | 3×5 pixel font (digits, `: ! - #` and the letters used) |

## Testing status

- `node --check` passes for every changed script.
- **Headless Chrome** (DevTools protocol, throwaway profile):
  - buzz voices start, follow the count, and stay silent before and after the round clock
  - buzz output metered before and after the level fix (about −34 → −19 dBFS RMS)
  - widgets added, round started, a burst scored, round ended with a new best
  - clock waits at READY until a fly hovers at a trap (2.4 s in the test)
  - laser start with a faked bright-spot detection, including the must-leave-first rule
  - screenshots of the widgets, Start button and swatter marker
- **Not tested with a real laser, camera, projector or speakers.** The buzz presets have not been
  listened to.

## Known issues

- Sound plays only from the page running the game. If that's a projector window nobody has clicked,
  the browser keeps it silent. The status line in the sound tabs says so.
- The user reported **two** white explosion rings; only one is drawn per burst in the code. If two
  still show, the same burst may be drawn from two mapping sets.
- The projector's keyboard-shortcut strip was left as is (it hides in the clean view).

---

# Session log — 10 Dec 2026 (cleanup)

Clean-up on top of commit `7a17c2f`. The fly game now uses only a laser pointer (and fingertips), so
everything left over from the zones prototype and the ArUco pointer tags was removed. Nothing has
been committed yet.

## At a glance

| Area | What changed |
| --- | --- |
| Repo | **Zones prototype removed**: the whole `prototype/` folder (zones app, sheet calibration, sonar audio, pointer-tag print tools, its own copy of the vendor libraries) |
| Repo | **ArUco removed**: `aruco/` marker images, `aruco.worker.js` and `vendor/` (js-aruco2 / cv.js), used only by the tag detector |
| Camera | **Track pointer tags** checkbox and its (commented-out) help text removed; tag detection, smoothing, beam casting and the hold-to-explode in `camera.js` removed |
| All pages | **Pointer beams removed**: `BEAM`, `castBeam`, `beamPeriodMs`, `drawBeams` in `shared.js`; `hitIds`, the redraw loop (`moving`) and the detections readout no longer handle `d.aim` |
| Game | **Beam charge mechanic removed**: per-fly `holdMs`, `GAME.holds`, `GAME.drainMs`, `charges`, `waiting` and the `aimedBy` count. Only tag beams could fill a charge, so it did nothing with a laser. Laser zap, fingertip squish, traps, swarm, rounds and scoring are unchanged |
| Projector | Charge rings and the "Needs 2 players" label removed (`drawCharges`) |
| Game | **Big flies kept** as visual variety: bigger, slower wing beat, zapped like any fly. `need` 2 now just means "big"; `twoPlayerChance` sets how many (0 for none) |
| Repo | `.gitignore` added (`.DS_Store`); the committed root `.DS_Store` removed |

## Files

| File | Changes |
| --- | --- |
| `camera.js` | Pointer-tag section, header comment, `tagsEl`, `sendTagFrame` / `tagDetections` calls and beam drawing removed |
| `camera.html` | Track pointer tags checkbox and its help comment removed |
| `shared.js` | Beam code and exports removed; `EXPLODE.dwellMs` (tag hold time) removed; comments no longer mention pointers or tags |
| `game.js` | Charge mechanic removed; header and `GAME` comments describe laser and fingertip play; `charges` / `waiting` no longer exported on `PM.game` |
| `projector.js` | `drawCharges`, beam drawing and the tag crosshair exception removed |
| `geometry.js` | Beam drawing and the tag crosshair exception removed |
| `index.html` | Game help comment says laser instead of pointer tags |
| `netlify.toml` | Cache headers for `/vendor/*` and `/aruco/*` removed |
| `README.md` | Pointer-tag section, charge-ring text and the js-aruco2 credit removed; game text describes the laser zap |
| `.gitignore` | New: `.DS_Store` |

Deleted: `prototype/` (all), `aruco/` (all), `vendor/` (all), `aruco.worker.js`, `.DS_Store`.

## Testing status

- `node --check` passes for every script.
- No references left to the removed code (`drawBeams`, `castBeam`, `d.aim`, `charges`, `holdMs`,
  `aruco`, `vendor/`, `prototype`).
- **Headless Chrome**: `index.html`, `projector.html` and `camera.html` load with no console errors.
- **Not tested with a real laser, camera or projector.** A play-through is worth doing before
  committing.

---

# Session log — 15 Dec 2026 (music, settings file)

| Area | What changed |
| --- | --- |
| Camera | **Music tab** in the settings dialog: on/off, volume, when it plays (whole song while the webcam runs, or during rounds for the timer's length or between two times), start/stop times, preview |
| `music.js` | New: plays `music/02 Speed Display.mp3` from the camera page; a lock keeps it to one tab |
| Geometry | **Settings file**: save every setting to a file and load it elsewhere. Settings are in `localStorage`, which is separate for each web address, so a deployed site starts without the ones made on localhost |

Tested in headless Chrome with a fake webcam; **not listened to**, and not tested with a real camera
or projector.


---

# Session log — 16 Dec 2026 (game settings moved to the geometry page)

| Area | What changed |
| --- | --- |
| Geometry | **⚙ Game settings** (Game section) opens the dialog that was on the camera page: squash sound, fly buzz, trap swarm, tones, music. Keys pressed in the dialog no longer reach the sheet |
| `settings.js` | New: the dialog's code, moved out of `camera.js` |
| Geometry | **Plays the music** instead of the camera page, which no longer has anything to do with it. Shows a note while the browser keeps it silent |
| Camera | Dialog and ⚙ button removed; `music.js` no longer loaded |
| `music.js` | Whole-song mode (`song`, was `camera`) runs from a **Play / Stop** button instead of with the webcam; the old saved value is read as the new one |
| Music | **Bitcrusher** option (bits, sample rate, mix; off by default), applied live by the new `crusher.worklet.js` |

Saved settings and settings files work as before. Tested in headless Chrome with a fake webcam;
**not listened to**, and not tested with a real camera or projector.

---

# Session log — 16 Dec 2026 (second camera, laser detection)

Started from "the second webcam is frozen". Nothing has been committed yet.

## At a glance

| Area | What changed |
| --- | --- |
| Camera | **Second camera freeze fixed.** A camera tab in the background queued a frame every 33 ms whether or not the last one was done, so frames piled up without end. ＋ also opened the new camera on the same thread, so its buttons and refresh waited behind that queue. The background worker now waits to be asked for each frame, and ＋ opens the tab with `noopener` |
| Camera | A hidden camera tab only detects; it draws nothing |
| Camera | **＋ reuses the lowest camera number that isn't open**, instead of always adding one (it had got to Camera 6). Old numbers in the menu are saved settings, not open cameras |
| Camera | **Brightness** is a box to type in (0–255, default 250, saved per camera) and replaces the Sensitivity slider for Brightest spot. Sensitivity now shows only for Motion. The line below it shows what the camera reads |
| Camera | **At 255 only pure white counts**: a spot is made only of pixels at or above Brightness, so a fly at 253–254 next to the laser no longer pulls the swatter off it. If several spots are equally bright, the biggest wins |
| Camera | **The swatter follows a moving laser's smear**: if the dot is lost, a thin streak near its last place, down to 60% of Brightness, is followed by its front end |
| Game | **The laser kills a fly the moment it touches it** (`laserHoldMs` 80 → 0), so quick passes count |
| Panels | **Timer, scoreboard and Start button are all one deep blue** (text, charging bar, outlines), so the cameras don't take them for the laser. The colour picker no longer affects them. Flies are unchanged |

## Tried and removed

| Feature | Why it went |
| --- | --- |
| **Largest dot** and **Hold** sliders | The laser's size on camera changes as it moves, so no one setting worked |
| **Redness** (look for the laser's red glow) | Didn't separate the flies on the real webcams |
| **Darken until flies vanish** button and **Exposure** box | The browser can't control this webcam's exposure. It is set on the webcam by hand instead |

Their saved values are deleted when a camera page loads.

## Files

| File | Changes |
| --- | --- |
| `camera.js` | Background worker, camera numbering, laser detection (`brightPatches`, `findStreak`), typed Brightness |
| `camera.html` | Brightness box; Sensitivity in its own row |
| `shared.js` | `noopener` and optional `nextId` in `bindViewControls`; blue panels (`WIDGET_TEXT`, `WIDGET_DARK`) |
| `game.js` | `laserHoldMs` is 0 |

## Testing status

- Tested in headless Chromium with simulated video. Before the freeze fix the second camera took over 5 s to
  answer, and longer each time; after it, 1–2 ms.
- With Brightness 255 and flies at 253–254: flies never detected, laser always detected.
- The real webcams and laser were only tried by hand by the user along the way; the final version
  (255 fix) has **not been confirmed on them**.

## Open points

- **Thin margin at 255**: a fly that flickers up to 255 counts as the laser. A darker webcam or projector
  gives more room.
- The smear-following accepts light dimmer than Brightness for a moment, so it could jump to a thin part of
  a fly during a fast move.
- **Drawing load, not changed**: each camera window redraws everything 60 times a second. With no game
  running, opening a second camera window took Chrome's GPU process from 41% to about 90% of a core, about
  half of it the grid. With 44 flies every page dropped to about 9 frames a second. Turning the grid off
  helps.
- Hand mode is no longer needed (laser only) but is still in the code.
- A background camera tab checks for the laser only about 12 times a second: keep both camera windows visible.
