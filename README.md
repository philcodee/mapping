# Projection mapping demo

Three plain HTML pages (vanilla JavaScript, no build step, no dependencies) that
talk to each other over the
[BroadcastChannel API](https://developer.mozilla.org/en-US/docs/Web/API/BroadcastChannel)
to demonstrate projection mapping with homographies.

A **mapping set** is one surface in the real space: four reference points A–D
with three representations (in the true geometry, on the projector and in the
camera image) and the two homographies that relate them. You can create any
number of mapping sets, and every polygon belongs to one, so objects drawn in
the same true geometry can be projected onto different surfaces and still be
found from the camera.

| Page | Script | What it does |
| --- | --- | --- |
| `index.html` | `geometry.js` | **True geometry.** Draw named, coloured polygons on a 2D plan or elevation, create mapping sets, and place each set's reference points A–D. |
| `projector.html` | `projector.js` | **Projector.** Warps each set's polygons with that set's homography. Drag a set's A–D to where those points should land in the projected image. |
| `camera.html` | `camera.js` | **Camera.** Starts a webcam. Drag a set's A–D to where those points appear in the camera image; the set's second homography overlays its polygons on the video and maps detected points back into the true geometry. |

`shared.js` holds what all three need: the channel, saved state, and the
homography maths. `editor.js` is the polygon drawing and editing tool used by
all three pages. `game.js` runs the fruit fly game. `music.js` plays the music
(from the geometry page) and `settings.js` is the geometry page's game settings
dialog. `style.css` is the shared styling.

Polygons can be drawn and edited in **every** view. They are always stored in
true-geometry coordinates: a corner clicked on the projector or on the camera
image is first sent through the inverse of the active mapping set's
homography for that view, so it stays exactly where you clicked it there and
appears in the right place in the other two views.

Any number of projector and camera tabs can be open at once. Each is a
numbered **view** (`projector.html?view=2`, `camera.html?view=3`, …) with its
own A–D handles and its own checkboxes for which mapping sets it shows, so
each tab can drive a different projector or watch a different webcam. Tabs
opened on the same view number mirror each other.

## Running it

The webcam and BroadcastChannel both need the pages to share an `http://`
origin, so serve the folder rather than opening the files directly:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000/> and use the links at the top to open the
projector and camera pages in their own windows. Put the projector window on
the projector and press <kbd>F</kbd> for fullscreen.

## Using it

1. **Geometry** — with *Draw*, click to add corners; click the first corner,
   double-click or press Enter to close the polygon, then type its name. With
   *Edit*, select, move, reshape, recolour, rename or delete polygons, and drag
   a set's reference points A–D onto four features you can identify on the
   real surface (for example the corners of a table or wall).
2. **Mapping sets** — under *Mapping sets*, *Add set* creates another surface
   with its own A–D (each set has its own handle colour). New polygons join
   the active set; the dropdown under a selected polygon's name moves it to
   another set. *Delete set* removes the active set (its polygons move to
   another set; there must always be one). The active set is shared by all three pages, and grabbing any
   set's handle on any page makes that set active.
   On this page only, you can also drag a set's dashed outline (Edit tool) to
   move the whole set — its A–D and its polygons together. This only
   rearranges the true geometry; the projector and camera output stay the
   same.
3. **Navigating the true geometry** — scroll (or pinch) to zoom about the
   pointer; drag empty space with the Edit tool, or hold Space or the middle
   mouse button and drag, to pan. <kbd>+</kbd> / <kbd>−</kbd> zoom,
   <kbd>0</kbd> or *Fit* returns to the whole sheet. The sheet outline is only
   a guide: geometry can be placed anywhere.
4. **Projector** — for each set, drag A–D (Edit tool) until each projected
   marker sits on its real reference point. *Draw* lets you trace polygons
   directly on the projected surface, into the active set. <kbd>G</kbd>
   toggles the active set's alignment grid (the true-geometry grid, drawn as
   an unbounded plane, so it appears wherever the set sits), <kbd>H</kbd> hides the handles
   and controls, <kbd>R</kbd> resets the active set's corners.
5. **Camera** — start the webcam and, for each set, drag A–D onto the same
   four features as the camera sees them (Edit tool). The polygons are drawn
   over the video, along with the active set's grid (a checkbox turns it
   off), and *Draw* lets you trace new ones over what the camera
   sees, into the active set. With the Edit tool, hover the image, or pick a
   detection mode (brightest spot or motion), and the detected point is
   converted to true-geometry coordinates and sent to the other pages, which
   mark it and highlight any polygon it falls inside.
   *Hand* mode tracks index fingertips with
   [MediaPipe's hand landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker),
   which is loaded from a CDN the first time it is picked (the only part of
   the demo that needs the internet). Rest a fingertip on a polygon for about
   half a second to switch it on or off: a ring around the fingertip marker
   fills up, and a polygon that is on is drawn solid on every page. Lift the
   finger off and put it back to switch it again. If the camera is mounted
   upside down, tick *Rotate 180°* under *Webcam*.
   **Game:** press <kbd>T</kbd> (or *Game*) on a projector, or *Start / stop
   game* on the geometry page, to put eight pixel-art fruit flies inside
   the A–D area of every set that isn't a trap set (trap sets never get
   flies of their own: flies only fly to them). *Add fly* (<kbd>A</kbd> on a projector, or the
   button on the geometry page) puts one more fly on the active set. Each
   set keeps its number of flies (shown next to it in the geometry page's
   set list): a blown-up fly is replaced in the same set. Run a camera
   page in *Brightest spot* mode and hold a laser dot on a fly to zap it;
   some flies are bigger than others. A zapped fly bursts into
   its pixels and is gone for good, and a new one appears somewhere else.
   The sprite is `FLY` in `shared.js`, two frames of text where each
   character is a colour from `FLY_COLORS`. Each sprite pixel is drawn
   through the mapping, so the flies lie flat on the surface. Pressing
   *Game* again while a game is running removes every fly.
   **Squishing:** with the camera in *Hand* mode (remembered per camera
   view), touch a fly with any fingertip to squish it. The camera page draws
   each tracked hand (green bones, white fingertips) and shows "Tracking N
   hands", so you can see what the tracker sees. To find hands far from the camera,
   the tracker only looks at the area the camera's ticked mapping sets cover,
   plus a margin (the dashed green box), zoomed in; place the sets' A–D
   handles on the camera image to make that area small. Untick sets the
   camera doesn't need. *Hand zoom* (2× by default) goes further: it
   cuts that area into overlapping tiles and searches each one, so a hand
   looks 2 or 3 times bigger to the tracker; the status line shows how many
   tiles. Higher zoom finds hands farther away but runs slower: it flattens over a splat and fades. Hovering the
   mouse over a fly on the camera page (Edit tool) does the same, for
   testing.
   **Traps:** on the geometry page, make a set active and tick *Trap set*.
   Every shape drawn in that set (on any page) is then a trap. *Add trap*
   (geometry page, or <kbd>P</kbd> on a projector) drops a new square trap
   at a random clear spot in the trap set; press it again for more. While
   there is a trap, every fly on a wall stays there for a random 4–25
   seconds (`lingerMs`), then flies to whichever trap has the fewest flies
   and hovers around it, just outside its edge. If its trap is deleted, it
   moves to another. *Hide traps* (geometry page, or <kbd>V</kbd> on a
   projector) stops projectors drawing the traps; they still work, and
   the geometry and camera pages show them as a faint dashed outline. While a fly is still on its surface it is an ordinary
   fly; once it is at the trap it can't be squished:
   only the laser zaps it, and its set then spawns a new fly. On top of that, while the trap exists an extra fly appears on a
   random wall (a set with flies that isn't a trap set) every 1.5 seconds,
   up to 40 alive in all (`streamMs` and `swarmMax`). A fly
   is drawn on its own surface until it enters the trap set's A–D, then on
   the trap's surface, so lay the sets out in the true geometry the way the
   surfaces sit in the room. Delete every trap and the flies fly back to
   where they were. Speed and timing are `trapSpeed`, `trapDelayMs`,
   `hoverRadius`, `hoverSpeed` and `zapReach` in `GAME` in `game.js`.
   Settings are in `GAME` in `game.js`. The game runs on whichever page you
   are looking at (geometry, projector or camera): browsers pause background
   tabs, so a hidden page hands the game over to a visible one.
   **Game settings:** *⚙ Game settings* on the geometry page has tabs for the
   squash sound, fly buzz, trap swarm, round tones and music. Changes reach
   every open page straight away.
   **Music:** the *Music* tab there turns the music on and off and sets when
   it plays: the whole song, looping from *Play* until *Stop*; during rounds,
   from a start time for as long as the timer; or during rounds, between a
   start and a stop time (repeated if the round is longer, cut off if it is
   shorter). In the round modes it fades out over the last second. The
   geometry page plays it, so keep that open, and click on it once if you
   start rounds from another page. To change the song, edit `SONG` at the top
   of `music.js`. *Bitcrusher* gives the song an 8-bit sound, closer to the
   round tones: lower *Bits* for grit, lower *Sample rate* for a duller, more
   metallic sound. You can adjust it while the music plays
   (`crusher.worklet.js` does the crushing).
6. **Several projectors or cameras** — the **＋** button next to the view
   selector opens another projector or camera in a new tab; the selector
   switches a tab to a different view. In each view, tick the mapping sets it
   should show: unticked sets are not drawn, cannot be edited there and (on a
   camera) are ignored for detection. Each camera view also remembers which
   webcam it uses: press **Find** under *Webcam* to list every connected
   webcam (the browser asks for camera access the first time) and pick one.
   The list updates when a webcam is plugged in or out. Keep each camera in its own window — browsers pause video
   processing in background tabs.

### Moving settings to another address

Settings (geometry, calibration, sounds, music, round) are saved by the
browser separately for each web address, so a deployed site doesn't have the
ones made on `localhost`. On the geometry page, *Settings file* → *Save to
file*, then *Load file…* on the other site. Loading replaces everything there.

## How it works

A homography is a 3×3 matrix that maps one plane onto another as seen in
perspective. Four point pairs determine it exactly (`PM.solveHomography` in
`shared.js` solves the resulting 8×8 linear system).

Each mapping set has its own pair:

- Projector: `H_p` maps true geometry → projector pixels, from the set's A–D ↔
  its four projector handles.
- Camera: `H_c` maps true geometry → camera image, from the set's A–D ↔ its
  four camera handles. Its inverse maps camera detections → true geometry.

A point detected in the camera is tried against every set's inverse `H_c`. It
is attributed to the sets where it lands inside one of that set's polygons;
failing that, to the sets whose A–D outline contains it in the camera image;
failing that, to the active set.

Drawing in the projector or camera view applies the inverse of that view's
homography for the active set to each clicked corner (`toWorld` in
`projector.js` and `camera.js`), which is how the shared editor stays unaware
of which view it is in.

Straight lines stay straight under a homography, so warping a polygon only
requires transforming its vertices.

Messages on the channel are `{ topic, key, data }`: `geometry` (polygons and
mapping sets with their reference points), `active` (the set being edited),
`projector` and `camera` (one view's handles and hidden sets, keyed by view
number) and `detections` (keyed by camera tab, so several cameras can report
at once). Views are sent and saved one at a time, so tabs never overwrite each
other's handles. State is also kept in `localStorage`, and a newly opened page
sends `hello` so the others re-broadcast what they hold.
