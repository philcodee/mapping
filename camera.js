// Page 3: webcam. Each mapping set has a homography relating the camera image
// to the true geometry, defined by where that set's reference points A–D are
// seen in the camera image (its four draggable handles).
//
//   true geometry -> camera : draws each set's polygons over the video
//   camera -> true geometry : maps detected points back, and broadcasts them
//
// A detected camera point is tried against every set. It is attributed to the
// sets where it lands inside one of that set's polygons; failing that, to the
// sets whose A–D outline contains it; failing that, to the active set.
//
// Drawing here uses the same inverse: a corner clicked on the video is mapped
// through the active set's camera -> true geometry homography before it is
// stored, so polygons can be traced over what the camera sees.
//
// This tab is one camera "view" (?view=N). Each view keeps its own handles,
// its own choice of visible mapping sets and its own webcam, and publishes
// its detections separately, so several cameras can run in separate tabs.
// Hidden sets are neither drawn nor used for detection.
//
// Pointer tags (ArUco DICT_4X4_50, ids in POINTER_TAGS, as printed by
// prototype/tools/make_pointer_tags.py) are found by aruco.worker.js. Each
// tag's centre and the middle of its printed top edge are mapped into the
// true geometry; the line between them is its heading, and PM.castBeam finds
// the polygon it is aimed at. These run alongside whichever detection mode
// is picked.
//
// Hand mode tracks index fingertips with MediaPipe's hand landmarker, loaded
// on demand from a CDN. A fingertip that stays inside a polygon for DWELL_MS
// flips that polygon's `on` state (saved with the geometry, so every page
// shows it); it has to leave the polygon before it can flip it again.
//
// Camera coordinates are normalised (0..1) to the video frame so they do not
// depend on how large the video is drawn. If the view is set to rotate 180°
// (an upside-down camera), they refer to the frame as displayed, the right way
// up; only drawing the video and reading its pixels see the raw orientation.

(() => {
  const { state } = PM;

  // Camera tabs on the same view number mirror each other (same webcam,
  // calibration and mode), so a second camera opened from a link, without a
  // ?view= of its own, moves itself to the next free number instead of
  // silently sharing (and overwriting) Camera 1. Each camera tab says it's
  // alive in localStorage a couple of times a second (see beat() in tick).
  const ALIVE = 'pm:camera-alive:';
  const me = PM.uid();
  const aliveElsewhere = (id) => {
    try {
      const a = JSON.parse(localStorage.getItem(ALIVE + id));
      return !!a && a.tab !== me && Date.now() - a.t < 2500;
    } catch (err) { return false; }
  };
  if (!new URLSearchParams(location.search).get('view') && aliveElsewhere('1')) {
    let n = 2;
    while (aliveElsewhere(String(n))) n++;
    location.replace(`${location.pathname}?view=${n}`);
    return;
  }
  const canvas = document.getElementById('canvas');
  const video = document.getElementById('video');
  const startBtn = document.getElementById('start');
  const statusEl = document.getElementById('status');
  const modeEl = document.getElementById('mode');
  const sensitivityEl = document.getElementById('sensitivity');
  const readoutEl = document.getElementById('readout');
  const setsEl = document.getElementById('sets');
  const deviceEl = document.getElementById('device');
  const gridEl = document.getElementById('grid');
  const rotateEl = document.getElementById('rotate');
  const tagsEl = document.getElementById('tags');
  const zoomEl = document.getElementById('hand-zoom');
  const laserInfoEl = document.getElementById('laser-info');
  const view = PM.openView('camera');
  let beatAt = 0, otherAt = 0; // last heartbeat; last time another tab had this view
  function beat() {
    const now = Date.now();
    if (now - beatAt < 400) return;
    beatAt = now;
    if (aliveElsewhere(view.id)) otherAt = now;
    try { localStorage.setItem(ALIVE + view.id, JSON.stringify({ tab: me, t: now })); } catch (err) { /* storage unavailable */ }
  }
  window.addEventListener('pagehide', () => {
    try {
      const a = JSON.parse(localStorage.getItem(ALIVE + view.id));
      if (a && a.tab === me) localStorage.removeItem(ALIVE + view.id);
    } catch (err) { /* nothing saved */ }
  });

  // Small offscreen copy of each frame for the pixel-based detectors.
  const probe = document.createElement('canvas');
  const probeCtx = probe.getContext('2d', { willReadFrequently: true });
  const PROBE_W = 160;
  // Laser search uses a sharper copy: shrunk to 160 wide, a laser dot is
  // under a pixel and averages away into the wall around it.
  const LASER_PROBE_W = 480;

  let stream = null;
  let frame = { x: 0, y: 0, w: 1, h: 1 }; // where the video is drawn on the canvas
  let pointer = null;      // hovered point, normalised to the video frame
  let prevLuma = null;     // earlier frame, for motion detection
  let prevTime = 0;
  let lastSent = '[]';
  let mine = [];           // this tab's current detections

  const toPx = ([x, y]) => [frame.x + x * frame.w, frame.y + y * frame.h];
  const toNorm = (x, y) => [(x - frame.x) / frame.w, (y - frame.y) / frame.h];
  const handlesPx = (set) => (view.visible(set) ? view.quad(set).map(toPx) : []); // hidden sets can't be grabbed
  const homography = (set) => PM.solveHomography(set.refs, view.quad(set)); // true geometry -> video frame

  const editor = PM.createEditor({
    canvas,
    toScreen(set, p) {
      const c = PM.applyHomography(homography(set), p);
      return c && toPx(c);
    },
    toWorld: (set, x, y) => PM.applyHomography(PM.invertHomography(homography(set)), toNorm(x, y)),
    handlesOf: handlesPx,
    moveHandle(set, index, x, y) {
      view.quad(set)[index] = toNorm(x, y).map((v) => Math.max(0, Math.min(1, v)));
      view.save();
    },
    visible: view.visible,
    onRefresh: refreshSets,
  });

  function refreshSets() {
    PM.renderSetToggles(setsEl, view, {
      onToggle: () => editor.refresh(),
      onActivate: (set) => editor.activate(set.id),
    });
  }
  const live = () => stream && video.videoWidth > 0;
  const rotated = () => !!view.data().rotate;

  // ---- Webcam -----------------------------------------------------------

  const openCamera = (device) => navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: 1920 }, // more pixels help hand tracking at a distance
      height: { ideal: 1080 },
      ...(device ? { deviceId: { exact: device } } : { facingMode: 'environment' }),
    },
    audio: false,
  });

  async function start() {
    try {
      try {
        stream = await openCamera(view.data().device);
      } catch (err) {
        // The remembered webcam is gone (unplugged, or its id changed): use the default.
        if (!view.data().device || !['OverconstrainedError', 'NotFoundError'].includes(err.name)) throw err;
        view.data().device = '';
        view.save();
        stream = await openCamera('');
      }
      video.srcObject = stream;
      await video.play();
      await listDevices(); // labels are only available once permission is granted
      startBtn.textContent = 'Stop webcam';
      statusEl.textContent = '';
    } catch (err) {
      stream = null;
      statusEl.textContent = navigator.mediaDevices
        ? `Could not start the webcam: ${[err.name, err.message, err.constraint && `(constraint: ${err.constraint})`].filter(Boolean).join(' — ')}`
        : 'Webcam access needs a secure page — serve this folder from http://localhost.';
    }
  }

  function stop() {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    prevLuma = null;
    laserBg = null;
    startBtn.textContent = 'Start webcam';
  }

  // Each camera view remembers which webcam it uses.
  async function listDevices() {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    deviceEl.innerHTML = '';
    deviceEl.add(new Option('Default webcam', ''));
    cams.forEach((d, i) => deviceEl.add(new Option(d.label || `Webcam ${i + 1}`, d.deviceId)));
    deviceEl.value = view.data().device || '';
  }

  deviceEl.onchange = async () => {
    view.data().device = deviceEl.value;
    view.save();
    if (stream) { stop(); await start(); }
  };

  gridEl.checked = view.data().grid !== false;
  gridEl.onchange = () => {
    view.data().grid = gridEl.checked;
    view.save();
  };

  // Turning the image also turns every set's handles, so they stay on the
  // same physical points and the existing calibration keeps working.
  rotateEl.checked = rotated();
  rotateEl.onchange = () => {
    const data = view.data();
    data.rotate = rotateEl.checked;
    for (const quad of Object.values(data.quads)) {
      quad.forEach((p, i) => { quad[i] = [1 - p[0], 1 - p[1]]; });
    }
    view.save();
    editor.refresh();
  };

  startBtn.onclick =() => (stream ? stop() : start());
  document.getElementById('reset').onclick = () => view.resetQuad(PM.activeSet());
  PM.bindViewControls(view, 'Camera', document.getElementById('view'), document.getElementById('new-view'));
  // Each camera view remembers its detection mode.
  if (view.data().mode && [...modeEl.options].some((o) => o.value === view.data().mode)) modeEl.value = view.data().mode;
  // Each pixel mode starts at its own sensitivity: a laser dot needs a low
  // one, or bright patches of the projection count as the dot.
  const SENSITIVITY = { bright: 10, motion: 60 }; // bright 10: threshold 253 of 255
  const defaultSensitivity = () => {
    if (SENSITIVITY[modeEl.value] != null) sensitivityEl.value = SENSITIVITY[modeEl.value];
  };
  defaultSensitivity();
  modeEl.onchange = () => {
    prevLuma = null;
    laserBg = null;
    handPoints = [];
    handLandmarks = [];
    view.data().mode = modeEl.value;
    view.save();
    defaultSensitivity();
    if (modeEl.value === 'hand') loadHands();
  };

  if (modeEl.value === 'hand') setTimeout(loadHands); // carry on in Hand mode after a reload
  zoomEl.value = String(view.data().handZoom || 2);
  zoomEl.onchange = () => { view.data().handZoom = Number(zoomEl.value); view.save(); };

  // ---- Detection --------------------------------------------------------

  // Returns the detected points normalised to the displayed video frame.
  function detect() {
    const mode = modeEl.value;
    if (mode === 'none' || !live()) return [];
    const raw = mode === 'hand' ? detectHands() : [detectPixels(mode)].filter(Boolean);
    return raw.map(([x, y]) => (rotated() ? [1 - x, 1 - y] : [x, y]));
  }

  // The current frame, shrunk to `width` wide, as luma values (raw frame).
  function readLuma(width = PROBE_W) {
    const pw = width, ph = Math.max(1, Math.round((width * video.videoHeight) / video.videoWidth));
    if (probe.width !== pw || probe.height !== ph) { probe.width = pw; probe.height = ph; prevLuma = null; }
    probeCtx.drawImage(video, 0, 0, pw, ph);
    const rgba = probeCtx.getImageData(0, 0, pw, ph).data;
    const luma = new Uint8Array(pw * ph);
    for (let i = 0; i < luma.length; i++) {
      luma[i] = (rgba[i * 4] * 3 + rgba[i * 4 + 1] * 6 + rgba[i * 4 + 2]) / 10;
    }
    return { luma, pw, ph };
  }

  // ---- Pointer tags -------------------------------------------------------

  const POINTER_TAGS = { 40: 'Pointer 1', 41: 'Pointer 2' };
  const TAG_GRACE_MS = 400; // keep a beam through a briefly missed detection
  const TAG_SMOOTHING = 0.35;
  const tagGrab = document.createElement('canvas');
  const tagGrabCtx = tagGrab.getContext('2d', { willReadFrequently: true });
  let tagWorker = null;
  let tagBusy = false;
  const tags = new Map(); // id -> { c, top, at }: centre and top-edge midpoint, displayed frame

  tagsEl.checked = !!view.data().tags;
  tagsEl.onchange = () => {
    view.data().tags = tagsEl.checked;
    view.save();
    if (!tagsEl.checked) tags.clear();
  };

  // Send the current frame to the detector, unless it is still busy.
  function sendTagFrame() {
    if (!tagsEl.checked || !live() || tagBusy) return;
    if (!tagWorker) {
      tagWorker = new Worker('aruco.worker.js');
      tagWorker.onmessage = ({ data }) => onTags(data);
      tagWorker.onerror = (e) => { statusEl.textContent = `Tag detector failed: ${e.message}`; tagBusy = false; };
    }
    const w = video.videoWidth, h = video.videoHeight;
    if (tagGrab.width !== w || tagGrab.height !== h) { tagGrab.width = w; tagGrab.height = h; }
    tagGrabCtx.drawImage(video, 0, 0, w, h);
    const img = tagGrabCtx.getImageData(0, 0, w, h);
    tagBusy = true;
    tagWorker.postMessage({ w, h, buffer: img.data.buffer }, [img.data.buffer]);
  }

  function onTags({ markers }) {
    tagBusy = false;
    if (!tagsEl.checked) return;
    const w = tagGrab.width, h = tagGrab.height, now = Date.now();
    const norm = ([x, y]) => (rotated() ? [1 - x / w, 1 - y / h] : [x / w, y / h]);
    for (const m of markers) {
      if (!POINTER_TAGS[m.id]) continue;
      const k = m.corners.map(norm);
      const c = [(k[0][0] + k[1][0] + k[2][0] + k[3][0]) / 4, (k[0][1] + k[1][1] + k[2][1] + k[3][1]) / 4];
      const top = [(k[0][0] + k[1][0]) / 2, (k[0][1] + k[1][1]) / 2]; // corners 0 -> 1 are the printed top edge
      const old = tags.get(m.id);
      const ease = (a, b) => [a[0] + (b[0] - a[0]) * TAG_SMOOTHING, a[1] + (b[1] - a[1]) * TAG_SMOOTHING];
      tags.set(m.id, old && now - old.at < 1000 ? { c: ease(old.c, c), top: ease(old.top, top), at: now } : { c, top, at: now });
    }
  }

  // Holding a beam on one polygon for PM.EXPLODE.dwellMs blows it up. The
  // beam must leave that polygon before it can blow it up again.
  const aimHold = new Map(); // tag id -> { polyId, since, done }

  function holdAim(id, hit, now) {
    let hold = aimHold.get(id);
    // While its target is blown up, the beam passes through; don't let that
    // count as leaving, or it would blow up again the moment it returns.
    const target = hold && state.geometry.polygons.find((p) => p.id === hold.polyId);
    if (hold && hold.done && target && PM.isGone(target)) return 0;
    // Game targets are blown up by the projector running the game, which
    // can count every player's pointer at once.
    const aimed = hit && state.geometry.polygons.find((p) => p.id === hit.polyId);
    if (!hit || (aimed && aimed.game)) { aimHold.delete(id); return 0; }
    if (!hold || hold.polyId !== hit.polyId) aimHold.set(id, (hold = { polyId: hit.polyId, since: now, done: false }));
    if (hold.done) return 0;
    const charge = Math.min(1, (now - hold.since) / PM.EXPLODE.dwellMs);
    if (charge < 1) return charge;
    hold.done = true;
    const poly = state.geometry.polygons.find((p) => p.id === hit.polyId);
    if (poly && !PM.isGone(poly)) {
      poly.explodedAt = now;
      PM.publish('geometry');
    }
    return 0;
  }

  // One detection per tag seen recently, with the beam it casts.
  function tagDetections(maps) {
    const now = Date.now(), out = [];
    const round = (v, step) => Math.round(v / step) * step; // fewer broadcasts for sub-pixel jitter
    for (const id of aimHold.keys()) if (!tags.has(id)) aimHold.delete(id);
    for (const [id, t] of tags) {
      if (now - t.at > TAG_GRACE_MS) { tags.delete(id); continue; }
      // The set whose camera outline holds the tag, else the active set.
      const m = maps.find((s) => s.camToWorld && PM.pointInPolygon(t.c, s.quad))
        || maps.find((s) => s.camToWorld && s.set === PM.activeSet());
      if (!m) continue;
      const c = PM.applyHomography(m.camToWorld, t.c), top = PM.applyHomography(m.camToWorld, t.top);
      if (!c || !top) continue;
      const heading = Math.atan2(top[1] - c[1], top[0] - c[0]);
      const polygons = state.geometry.polygons.filter((p) => p.setId === m.set.id && !p.widget && !PM.isGone(p) && !p.flyTo);
      const hit = PM.castBeam(c, heading, polygons, Math.hypot(top[0] - c[0], top[1] - c[1]));
      const charge = holdAim(id, hit, now);
      out.push({
        x: round(c[0], 0.5), y: round(c[1], 0.5), source: 'tag', name: POINTER_TAGS[id], setId: m.set.id, view: view.id,
        aim: {
          heading: round(heading, 0.005),
          charge: round(charge, 0.05),
          hit: hit && { polyId: hit.polyId, name: hit.name, dist: round(hit.dist, 0.5), pt: hit.pt.map((v) => round(v, 0.5)) },
        },
      });
    }
    return out;
  }

  // ---- Hand tracking ------------------------------------------------------

  const MP_BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
  const FINGERTIPS = [4, 8, 12, 16, 20]; // landmark numbers: thumb, index, middle, ring, little
  // Bones between landmarks, for drawing the tracked hand.
  const HAND_BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
  let hands = null;    // the HandLandmarker (video mode, follows hands), once loaded
  let handTiles = null; // a second one in image mode, for searching zoomed-in tiles
  let handsLoading = null;
  let handPoints = []; // every fingertip in the latest processed frame (raw frame)
  let handLandmarks = []; // all 21 points of each hand, raw frame
  let lastVideoTime = -1;

  function loadHands() {
    if (hands || handsLoading) return;
    statusEl.textContent = 'Loading hand tracking…';
    handsLoading = (async () => {
      const { FilesetResolver, HandLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
      const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
      const create = (delegate, runningMode = 'VIDEO') => HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate },
        runningMode,
        numHands: 4,
        // Lower than the defaults (0.5), so small, distant hands still count.
        minHandDetectionConfidence: 0.3,
        minHandPresenceConfidence: 0.3,
        minTrackingConfidence: 0.3,
      });
      hands = await create('GPU').catch(() => create('CPU'));
      handTiles = await create('GPU', 'IMAGE').catch(() => create('CPU', 'IMAGE'));
      statusEl.textContent = '';
    })().catch((err) => {
      statusEl.textContent = `Could not load hand tracking: ${err.message}`;
      handsLoading = null; // picking Hand again retries
    });
  }

  // The tracker shrinks its input to about 192 px to find palms, so a far-off
  // hand in the full frame is only a few pixels wide. It is given just the
  // part of the frame the visible mapping sets cover (plus a margin, for
  // wrists and arms), zoomed in. `handCrop` is that area, normalised to the
  // raw frame.
  const HAND_MARGIN = 0.25; // of the crop's size, on each side
  const handCanvas = document.createElement('canvas');
  const handCtx = handCanvas.getContext('2d');
  let handCrop = { x: 0, y: 0, w: 1, h: 1 };

  function cropForHands() {
    const pts = view.visibleSets().flatMap((set) => view.quad(set))
      .map(([x, y]) => (rotated() ? [1 - x, 1 - y] : [x, y])); // quads are in the displayed frame
    if (!pts.length) return { x: 0, y: 0, w: 1, h: 1 };
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const mx = (x1 - x0) * HAND_MARGIN, my = (y1 - y0) * HAND_MARGIN;
    x0 = Math.max(0, x0 - mx); x1 = Math.min(1, x1 + mx);
    y0 = Math.max(0, y0 - my); y1 = Math.min(1, y1 + my);
    if (x1 - x0 < 0.05 || y1 - y0 < 0.05) return { x: 0, y: 0, w: 1, h: 1 };
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  // Hand zoom > 1 cuts the crop into overlapping, roughly square tiles,
  // about 1/zoom of its shorter side each, and searches every tile on its
  // own: a hand looks `zoom` times bigger to the tracker, at the cost of one
  // search per tile. Hands found twice where tiles overlap are merged.
  const TILE_OVERLAP = 0.2; // of a tile's size, added on each side
  const MAX_TILES = 12;
  const handZoom = () => Number(zoomEl.value) || 1;

  function tilesFor(c, vw, vh, zoom) {
    const cw = c.w * vw, ch = c.h * vh, side = Math.min(cw, ch) / zoom;
    let cols = Math.max(1, Math.round(cw / side)), rows = Math.max(1, Math.round(ch / side));
    while (cols * rows > MAX_TILES) { if (cols >= rows) cols--; else rows--; }
    const tw = c.w / cols, th = c.h / rows, ox = tw * TILE_OVERLAP, oy = th * TILE_OVERLAP;
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < cols; k++) {
        const x0 = Math.max(0, c.x + k * tw - ox), y0 = Math.max(0, c.y + r * th - oy);
        const x1 = Math.min(1, c.x + (k + 1) * tw + ox), y1 = Math.min(1, c.y + (r + 1) * th + oy);
        tiles.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
    }
    return tiles;
  }

  // Run one tracker call on an area of the frame (normalised to the raw
  // frame); returns each hand's 21 points in the raw frame, plus how far the
  // hand sits from the area's edge (a hand cut off by the edge scores low).
  function handsIn(area, detectFn) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const sw = Math.max(1, Math.round(area.w * vw)), sh = Math.max(1, Math.round(area.h * vh));
    if (handCanvas.width !== sw || handCanvas.height !== sh) { handCanvas.width = sw; handCanvas.height = sh; }
    handCtx.drawImage(video, area.x * vw, area.y * vh, sw, sh, 0, 0, sw, sh);
    return detectFn(handCanvas).landmarks.map((lm) => ({
      points: lm.map((p) => [area.x + p.x * area.w, area.y + p.y * area.h]),
      margin: Math.min(...lm.map((p) => Math.min(p.x, 1 - p.x, p.y, 1 - p.y))),
    }));
  }

  // Keep one copy of each hand: two hands whose wrists are closer than half
  // a hand's length are the same one, seen in two tiles.
  function mergeHands(found) {
    const out = [];
    for (const h of found.sort((a, b) => b.margin - a.margin)) {
      const [w, m] = [h.points[0], h.points[9]];
      const size = Math.hypot(m[0] - w[0], m[1] - w[1]);
      if (!out.some((o) => Math.hypot(o.points[0][0] - w[0], o.points[0][1] - w[1]) < size * 0.5)) out.push(h);
    }
    return out;
  }

  function detectHands() {
    if (!hands) return [];
    if (video.currentTime !== lastVideoTime) { // only new frames
      lastVideoTime = video.currentTime;
      const c = (handCrop = cropForHands());
      const zoom = handZoom();
      let found, tiles = 1;
      if (zoom > 1 && handTiles) {
        const list = tilesFor(c, video.videoWidth, video.videoHeight, zoom);
        tiles = list.length;
        found = mergeHands(list.flatMap((t) => handsIn(t, (img) => handTiles.detect(img))));
      } else {
        found = handsIn(c, (img) => hands.detectForVideo(img, performance.now()));
      }
      handLandmarks = found.map((h) => h.points);
      handPoints = handLandmarks.flatMap((lm) => FINGERTIPS.map((i) => lm[i]));
      const n = handLandmarks.length;
      statusEl.textContent = `Tracking ${n} hand${n === 1 ? '' : 's'}` + (tiles > 1 ? ` · ${tiles} tiles` : '');
    }
    return handPoints;
  }

  // The tracked hands over the video: bones, joints and big fingertips.
  function drawHands(ctx) {
    if (modeEl.value !== 'hand' || !live()) return;
    const at = ([x, y]) => toPx(rotated() ? [1 - x, 1 - y] : [x, y]);
    ctx.save();
    // The area the tracker looks at.
    const c = handCrop, a = at([c.x, c.y]), b = at([c.x + c.w, c.y + c.h]);
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = 'rgba(0, 230, 118, 0.6)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    ctx.setLineDash([]);
    for (const lm of handLandmarks) {
      const px = lm.map(at);
      ctx.strokeStyle = '#00e676';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (const [a, b] of HAND_BONES) { ctx.moveTo(...px[a]); ctx.lineTo(...px[b]); }
      ctx.stroke();
      ctx.fillStyle = '#00e676';
      for (const p of px) { ctx.beginPath(); ctx.arc(p[0], p[1], 3, 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = '#fff';
      for (const i of FINGERTIPS) { ctx.beginPath(); ctx.arc(px[i][0], px[i][1], 7, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.restore();
  }

  // ---- Touch to toggle ----------------------------------------------------

  const DWELL_MS = 600;     // how long a fingertip must rest on a polygon
  const GRACE_MS = 250;     // tolerate the tracker losing the finger briefly
  const COOLDOWN_MS = 1000; // don't flip back a polygon another camera just flipped
  const dwell = new Map();  // polygon id -> { since, seen, done }

  // `found` entries carry the detections made from them in `ds`. Flips the
  // polygons fingertips have rested on and records each one's progress.
  function touchToggle(found) {
    const now = Date.now();
    const touching = new Map();
    for (const f of found) {
      if (f.source !== 'hand') continue;
      for (const d of f.ds) for (const poly of PM.polygonsAt(d)) if (!poly.game) touching.set(poly.id, poly); // flies are the game's
    }

    let changed = false;
    for (const [id, poly] of touching) {
      let t = dwell.get(id);
      if (!t) dwell.set(id, (t = { since: now, done: false }));
      t.seen = now;
      if (!t.done && now - t.since >= DWELL_MS) {
        t.done = true;
        if (!(now - (poly.toggledAt || 0) < COOLDOWN_MS)) {
          poly.on = !poly.on;
          poly.toggledAt = now;
          changed = true;
        }
      }
    }
    for (const [id, t] of dwell) if (now - t.seen > GRACE_MS) dwell.delete(id);
    if (changed) PM.publish('geometry');

    // 0..1 towards the next flip, shown as a ring around the fingertip.
    for (const f of found) {
      if (f.source !== 'hand') continue;
      for (const d of f.ds) {
        const p = Math.max(0, ...PM.polygonsAt(d).filter((poly) => !poly.game).map((poly) => {
          const t = dwell.get(poly.id);
          return t && !t.done ? Math.min(1, (now - t.since) / DWELL_MS) : 0;
        }));
        if (p > 0) d.progress = Math.round(p * 20) / 20;
        f.progress = Math.max(f.progress || 0, d.progress || 0);
      }
    }
  }

  // ---- Squishing flies ---------------------------------------------------
  // A fingertip (Hand mode) or the mouse (Edit tool) on a fly squishes it.

  function squishTouch(found) {
    const now = Date.now();
    let changed = false;
    for (const f of found) {
      if (f.source !== 'hand' && f.source !== 'pointer') continue;
      for (const d of f.ds) {
        for (const fly of PM.polygonsAt(d)) {
          if (!fly.game) continue;
          fly.explodedAt = now;
          fly.squished = true;
          changed = true;
        }
      }
    }
    if (changed) PM.publish('geometry');
  }

  // ---- Pixel detectors ----------------------------------------------------

  // Returns one point normalised to the raw video frame, or null.
  // Brightness a laser pixel needs, from the Sensitivity slider (0..1):
  // 255 at 0, 55 at 1, changing slowly near the top so the strict end can be
  // set finely.
  const laserFloor = (s) => 255 - 200 * s * s;

  // Largest share of the probe image a laser dot may cover.
  const LASER_MAX_SHARE = 0.015;
  let laserInfo = ''; // what the laser search last saw, shown under Sensitivity
  const LASER_BG_SEC = 4;      // how quickly steady light is learned and ignored
  const LASER_MIN_EXCESS = 25; // how much brighter than usual a laser pixel must be
  let laserBg = null, laserBgAt = 0;

  // Start buttons in a set, in this camera's normalised coordinates (they
  // can sit outside the set's A–D, and the laser must still find them).
  function startButtonsInCam(set) {
    const H = PM.solveHomography(set.refs, view.quad(set));
    if (!H) return [];
    return state.geometry.polygons
      .filter((p) => p.widget === 'start' && p.setId === set.id)
      .map((p) => p.points.map((q) => PM.applyHomography(H, q)))
      .filter((pts) => pts.every(Boolean));
  }

  // Which probe pixels lie inside one of this camera's visible sets' A–D
  // outlines or on one of their Start buttons (1) or not (0), in the raw
  // (unrotated) frame. Rebuilt only when any of those, the rotation or the
  // probe size change.
  let maskKey = '', maskBits = null;
  function laserMask(pw, ph) {
    const quads = view.visibleSets().flatMap((s) => [view.quad(s), ...startButtonsInCam(s)]);
    const key = JSON.stringify([quads, rotated(), pw, ph]);
    if (key === maskKey) return maskBits;
    maskKey = key;
    maskBits = new Uint8Array(pw * ph);
    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        let u = (x + 0.5) / pw, v = (y + 0.5) / ph;
        if (rotated()) { u = 1 - u; v = 1 - v; } // quads are in the frame as displayed
        if (quads.some((q) => PM.pointInPolygon([u, v], q))) maskBits[y * pw + x] = 1;
      }
    }
    return maskBits;
  }

  function detectPixels(mode) {
    const { luma, pw, ph } = readLuma(mode === 'bright' ? LASER_PROBE_W : PROBE_W);
    const sensitivity = sensitivityEl.value / 100; // 0..1
    let sx = 0, sy = 0, n = 0;
    const add = (i) => { sx += i % pw; sy += Math.floor(i / pw); n++; };

    if (mode === 'bright') {
      // The laser: the brightest spot inside the walls this camera is
      // calibrated for (its ticked sets' A–D), if it is bright enough and
      // small. A large bright area is projector light, not a laser dot, and
      // gives nothing rather than a false point that hides the real one.
      //
      // Steady light doesn't count either: the projector's own handles,
      // outlines, grid and panels light the walls too, and the camera would
      // lock onto one of them. A slowly updated picture of how bright each
      // pixel usually is (`laserBg`, about LASER_BG_SEC to catch up) is kept,
      // and only pixels at least LASER_MIN_EXCESS brighter than usual count.
      //
      // Only extreme brightness counts: a laser dot burns out to white in the
      // camera, while its reflections (off the pointer, a hand, the wall
      // around it) are dimmer, and red light reflected is only about 30% as
      // bright in luma. The Sensitivity slider sets the threshold from 255
      // (0) down to 55 (100), with most of its travel near the top, and only
      // the brightest spot and the bright pixels touching it count, so a
      // separate reflection can't drag the point off the dot.
      const laser = luma;
      const mask = laserMask(pw, ph);
      const now = performance.now();
      if (!laserBg || laserBg.length !== laser.length) { laserBg = Float32Array.from(laser); laserBgAt = now; }
      const k = 1 - Math.exp(-Math.min(1000, now - laserBgAt) / 1000 / LASER_BG_SEC);
      laserBgAt = now;
      const fresh = (i) => laser[i] - laserBg[i] >= LASER_MIN_EXCESS;
      const floor = laserFloor(sensitivity);
      let max = 0, best = -1, steady = 0, inside = 0;
      for (let i = 0; i < laser.length; i++) {
        if (!mask[i]) continue;
        inside++;
        if (!fresh(i)) { if (laser[i] > steady) steady = laser[i]; continue; }
        if (laser[i] > max) { max = laser[i]; best = i; }
      }
      if (max >= floor) { // the brightest pixel and the bright pixels joined to it
        const limit = LASER_MAX_SHARE * pw * ph + 1;
        const seen = new Uint8Array(pw * ph);
        const todo = [best];
        seen[best] = 1;
        while (todo.length && n <= limit) {
          const i = todo.pop();
          add(i);
          const x = i % pw;
          for (const j of [x > 0 ? i - 1 : -1, x < pw - 1 ? i + 1 : -1, i - pw, i + pw]) {
            if (j < 0 || j >= laser.length || seen[j]) continue;
            seen[j] = 1;
            if (mask[j] && fresh(j) && laser[j] >= max - 8) todo.push(j);
          }
        }
      }
      for (let i = 0; i < laser.length; i++) laserBg[i] += (laser[i] - laserBg[i]) * k;
      const share = n / (pw * ph);
      laserInfo = !inside ? 'Laser: no wall ticked for this camera, so nothing is searched'
        : max < floor && steady >= floor ? 'Laser: none (ignoring steady light from the projector; a laser dot will stand out)'
        : max < floor ? `Laser: none (brightest new light ${max} is under ${Math.round(floor)}; raise Sensitivity if the dot is there)`
        : share > LASER_MAX_SHARE ? `Laser: ignored a large bright patch (${(share * 100).toFixed(1)}% of the image: projector light, not a dot)`
        : `Laser: found (brightness ${max})`;
      if (share > LASER_MAX_SHARE) n = 0;
    } else {
      // Centroid of the pixels that changed since a frame ~100 ms ago.
      const threshold = 90 - sensitivity * 75;
      if (prevLuma) for (let i = 0; i < luma.length; i++) if (Math.abs(luma[i] - prevLuma[i]) > threshold) add(i);
      if (!prevLuma || performance.now() - prevTime > 100) { prevLuma = luma; prevTime = performance.now(); }
      if (n < 12) n = 0; // ignore sensor noise
    }
    return n ? [(sx / n + 0.5) / pw, (sy / n + 0.5) / ph] : null;
  }

  // ---- Frame loop -------------------------------------------------------

  function tick() {
    beat();
    const { ctx, w, h } = PM.fitCanvas(canvas);

    // Letterbox the video (or a 16:9 placeholder) into the canvas.
    const aspect = live() ? video.videoWidth / video.videoHeight : 16 / 9;
    const fw = Math.min(w, h * aspect), fh = fw / aspect;
    frame = { x: (w - fw) / 2, y: (h - fh) / 2, w: fw, h: fh };

    ctx.clearRect(0, 0, w, h);
    if (live()) {
      if (rotated()) {
        ctx.save();
        ctx.translate(frame.x + frame.w / 2, frame.y + frame.h / 2);
        ctx.rotate(Math.PI);
        ctx.drawImage(video, -frame.w / 2, -frame.h / 2, frame.w, frame.h);
        ctx.restore();
      } else {
        ctx.drawImage(video, frame.x, frame.y, frame.w, frame.h);
      }
    } else {
      ctx.fillStyle = '#0e1013';
      ctx.fillRect(frame.x, frame.y, frame.w, frame.h);
      PM.drawLabel(ctx, 'Webcam not started', w / 2, h / 2, '#6f7785');
    }

    // Both directions of every visible set's camera homography.
    const active = PM.activeSet();
    const maps = view.visibleSets().map((set) => {
      const quad = view.quad(set);
      const worldToCam = PM.solveHomography(set.refs, quad);
      return { set, quad, worldToCam, camToWorld: PM.invertHomography(worldToCam) };
    });

    // Detect in camera space, convert to true geometry, broadcast on change.
    const found = [];
    if (pointer) found.push({ source: 'pointer', cam: pointer });
    for (const cam of detect()) found.push({ source: modeEl.value, cam });
    const info = modeEl.value === 'bright' && live() ? laserInfo : '';
    if (laserInfoEl.textContent !== info) laserInfoEl.textContent = info;

    const detections = [];
    for (const f of found) {
      f.ds = [];
      const candidates = [];
      for (const m of maps) {
        const world = PM.applyHomography(m.camToWorld, f.cam);
        if (!world) continue;
        const d = { x: world[0], y: world[1], source: f.source, setId: m.set.id, view: view.id };
        const onStart = state.geometry.polygons.some((p) => p.widget === 'start' && p.setId === m.set.id && PM.pointInPolygon(world, p.points));
        const rank = PM.polygonsAt(d).length || onStart ? 2 : PM.pointInPolygon(f.cam, m.quad) ? 1 : m.set === active ? 0 : -1;
        candidates.push({ d, rank });
      }
      const best = Math.max(-1, ...candidates.map((c) => c.rank));
      if (best >= 0) f.ds = candidates.filter((c) => c.rank === best).map((c) => c.d);
      detections.push(...f.ds);
    }
    touchToggle(found);
    squishTouch(found);
    sendTagFrame();
    detections.push(...tagDetections(maps));
    const json = JSON.stringify(detections);
    if (json !== lastSent) {
      lastSent = json;
      mine = detections;
      PM.publishDetections(mine);
      updateReadout();
    }

    // Overlay
    ctx.save();
    ctx.beginPath();
    ctx.rect(frame.x, frame.y, frame.w, frame.h);
    ctx.clip();
    const activeMap = maps.find((m) => m.set === active);
    if (gridEl.checked && activeMap && activeMap.worldToCam) {
      // Straight to canvas pixels, so the grid can be clipped at the horizon.
      const toPixels = PM.solveHomography(active.refs, activeMap.quad.map(toPx));
      if (toPixels) PM.drawGrid(ctx, toPixels, frame, active.refs);
    }
    for (const m of maps) {
      PM.drawPolygons(ctx, (p) => {
        const c = PM.applyHomography(m.worldToCam, p);
        return c && toPx(c);
      }, { setId: m.set.id, selectedId: editor.selectedId });
      PM.drawBeams(ctx, (p) => {
        const c = PM.applyHomography(m.worldToCam, p);
        return c && toPx(c);
      }, { setId: m.set.id, showHidden: true });
    }
    ctx.restore();
    editor.drawOverlay(ctx);

    drawHands(ctx);
    for (const f of found) if (f.source !== 'hand' || f.progress) PM.drawDetection(ctx, ...toPx(f.cam), f.progress);

    // Active set last so its handles sit on top.
    for (const m of [...maps.filter((m) => m.set !== active), ...maps.filter((m) => m.set === active)]) {
      PM.drawQuad(ctx, m.quad.map(toPx), m.set);
    }

    if (Date.now() - otherAt < 2500) {
      PM.drawLabel(ctx, `Camera ${view.id} is also open in another tab: the two mirror each other (same webcam, A–D and mode). Pick another camera number at the top.`, w / 2, frame.y + 44, '#ff6b6b');
    }
    if (maps.some((m) => m.set === active && !m.worldToCam)) {
      PM.drawLabel(ctx, `${active.name}: reference points are degenerate — move a corner.`, w / 2, frame.y + 20, '#ff6b6b');
    }

    nextFrame();
  }

  // The detection loop runs on requestAnimationFrame, which browsers stop
  // completely in a tab nobody is looking at: with two cameras open as two
  // tabs, the one behind would see nothing. So while this tab is hidden, a
  // small worker (whose timers browsers don't pause) keeps it going at about
  // 30 frames a second. Visible, it runs on animation frames as before.
  let framePending = false;
  function nextFrame() {
    if (framePending) return; // one already queued (it fires once the tab is shown again)
    framePending = true;
    requestAnimationFrame(() => { framePending = false; tick(); });
  }
  try {
    const src = 'setInterval(() => postMessage(0), 33);';
    const ticker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    ticker.onmessage = () => { if (document.hidden) tick(); };
  } catch (err) { /* no workers: a hidden camera tab pauses */ }

  function updateReadout() {
    readoutEl.textContent = PM.describeDetections();
  }

  // ---- Pointer probe ------------------------------------------------------
  // With the Edit tool, the hovered point stands in for a detection.

  canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    const [nx, ny] = toNorm(e.clientX - r.left, e.clientY - r.top);
    const inside = nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1;
    pointer = inside && editor.tool === 'edit' && !editor.busy ? [nx, ny] : null;
  });

  canvas.addEventListener('pointerleave', () => { pointer = null; });

  // ---- Squash sound and trap swarm ----------------------------------------
  // Panels of sliders for settings kept in game.js: the puff a fly makes
  // when it bursts, and how flies move round a trap. Each input is marked
  // data-setting="key"; changes save straight away and reach every tab.
  // `api` is PM.game.sound or PM.game.swarm; `onPick` runs after a preset is
  // picked or a slider let go (to play the sound).
  function settingsPanel(sectionId, api, storageKey, onPick = () => {}) {
    const section = document.getElementById(sectionId);
    const inputs = [...section.querySelectorAll('[data-setting]')];
    const presetEl = section.querySelector('select.preset'); // optional
    if (presetEl) {
      presetEl.add(new Option('Custom', ''));
      presetEl.options[0].disabled = true;
      for (const name of Object.keys(api.presets)) presetEl.add(new Option(name, name));
    }
    // The preset the current settings match, or '' (Custom) once tweaked.
    const matchingPreset = () => Object.keys(api.presets).find((name) => {
      const p = { ...api.defaults, ...api.presets[name] };
      return Object.keys(api.defaults).every((k) => typeof p[k] === 'boolean' || (api.keep || []).includes(k) || Math.abs(p[k] - api.settings[k]) < 1e-6);
    }) || '';
    const show = () => {
      const s = api.settings;
      if (presetEl) presetEl.value = matchingPreset();
      for (const el of inputs) {
        const key = el.dataset.setting;
        if (el.type === 'checkbox') { el.checked = !!s[key]; continue; }
        el.value = s[key];
        const out = el.parentElement.querySelector('output');
        // data-scale shows the value multiplied (e.g. 100 for %), with as
        // many decimals as the slider's step needs there.
        const scale = +el.dataset.scale || 1;
        const decimals = Math.min(3, Math.max(0, -Math.floor(Math.log10(el.step * scale) + 1e-9)));
        if (out) out.textContent = (s[key] * scale).toFixed(decimals) + (el.dataset.unit || '');
      }
    };
    if (presetEl) presetEl.onchange = () => {
      if (!presetEl.value) return;
      api.usePreset(presetEl.value);
      show();
      onPick();
    };
    let pickedAt = 0;
    for (const el of inputs) {
      el.addEventListener('input', () => {
        api.set({ [el.dataset.setting]: el.type === 'checkbox' ? el.checked : +el.value });
        show();
      });
      el.addEventListener('change', () => { // let go: at most a few times a second
        if (el.type === 'checkbox' || Date.now() - pickedAt < 250) return;
        pickedAt = Date.now();
        onPick();
      });
    }
    section.querySelector('.reset').onclick = () => { api.reset(); show(); };
    window.addEventListener('storage', (e) => { if (e.key === storageKey) setTimeout(show); }); // another camera tab
    show();
  }
  settingsPanel('sound', PM.game.sound, 'pm:sound', () => PM.game.sound.test());
  document.getElementById('sound-test').onclick = () => PM.game.sound.test();
  // While flies are buzzing on this page the changes are heard live; if
  // not, letting go of a slider plays a short test buzz.
  settingsPanel('buzz', PM.game.buzz, 'pm:buzz', () => { if (!PM.game.buzz.live) PM.game.buzz.test(); });
  document.getElementById('buzz-test').onclick = () => PM.game.buzz.test();
  // − / ＋ change the number of buzzes (a hidden input, so the panel
  // saves and shows it like any other setting).
  for (const b of document.querySelectorAll('#buzz [data-step]')) {
    b.onclick = () => {
      const el = document.querySelector('#buzz [data-setting="count"]');
      el.value = Math.max(+el.min, Math.min(+el.max, +el.value + +b.dataset.step));
      el.dispatchEvent(new Event('input'));
    };
  }
  settingsPanel('swarm', PM.game.swarm, 'pm:swarm');
  // Round tones: letting go of the volume slider plays the start tone.
  settingsPanel('tones', PM.game.tones, 'pm:tones', () => PM.game.tones.test('start'));
  document.getElementById('tone-start-test').onclick = () => PM.game.tones.test('start');
  document.getElementById('tone-end-test').onclick = () => PM.game.tones.test('end');

  // Say where the game's sound comes from: only the page running the game
  // plays it, and a browser keeps a page silent until it's been clicked.
  const showAudioStatus = () => {
    const st = PM.game.audioStatus();
    const text = !st ? 'No page is running the game, so nothing plays yet.'
      : st.here && st.running ? '♪ Sound plays from this page.'
      : st.here ? 'Sound plays from this page, but the browser is blocking it: click anywhere on this page once.'
      : st.running ? `♪ Sound plays from the ${st.page} page (it's running the game).`
      : `Sound plays from the ${st.page} page, which is running the game, but the browser is blocking it there: click that page once.`;
    for (const el of document.querySelectorAll('.audio-status')) {
      el.textContent = text;
      el.classList.toggle('warn', !st || !st.running);
    }
  };
  setInterval(showAudioStatus, 1000);
  showAudioStatus();

  // The settings dialog: ⚙ opens it, ✕, Esc or a click outside closes it,
  // and the tabs switch panels. The last tab used is remembered.
  const dialog = document.getElementById('settings');
  const tabs = [...dialog.querySelectorAll('[data-tab]')];
  const showTab = (id) => {
    if (!tabs.some((t) => t.dataset.tab === id)) id = tabs[0].dataset.tab;
    for (const t of tabs) {
      const on = t.dataset.tab === id;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
      document.getElementById(t.dataset.tab).hidden = !on;
    }
    try { localStorage.setItem('pm:settings-tab', id); } catch (err) { /* storage unavailable */ }
  };
  tabs.forEach((t) => { t.onclick = () => showTab(t.dataset.tab); });
  showTab(localStorage.getItem('pm:settings-tab'));
  document.getElementById('settings-open').onclick = () => dialog.showModal();
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // the backdrop

  // Don't leave a stale marker on the other pages when this one closes.
  window.addEventListener('pagehide', () => PM.publishDetections([]));

  PM.init((topic, key) => {
    editor.sync(topic);
    if (topic === 'camera' && key === view.id) { // a mirroring tab changed this view
      rotateEl.checked = rotated();
      tagsEl.checked = !!view.data().tags;
      editor.refresh();
    }
    if (topic === 'geometry' || topic === 'detections') updateReadout();
  }, () => {
    view.save();
    PM.publishDetections(mine);
  });
  nextFrame();
})();
