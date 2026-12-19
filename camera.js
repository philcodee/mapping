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
  // The lowest camera number no tab has open, other than `not`.
  const freeCamera = (not) => {
    let n = 1;
    while (String(n) === not || aliveElsewhere(String(n))) n++;
    return String(n);
  };
  if (!new URLSearchParams(location.search).get('view') && aliveElsewhere('1')) {
    location.replace(`${location.pathname}?view=${freeCamera()}`);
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
  const findEl = document.getElementById('find-cameras');
  const gridEl = document.getElementById('grid');
  const rotateEl = document.getElementById('rotate');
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

  const NOT_FOUND = ['OverconstrainedError', 'NotFoundError'];
  const errorText = (err) => [err.name, err.message, err.constraint && `(constraint: ${err.constraint})`].filter(Boolean).join(' — ');
  const NEEDS_SECURE = 'Webcam access needs a secure page — serve this folder from http://localhost.';

  async function start() {
    if (!navigator.mediaDevices) { statusEl.textContent = NEEDS_SECURE; return; }
    let opened = null;
    try {
      await listDevices(); // picks up a remembered webcam whose id has changed
      const wanted = view.data().device;
      try {
        opened = await openCamera(wanted);
      } catch (err) {
        if (!wanted || !NOT_FOUND.includes(err.name)) throw err;
        // Its id may only be matchable by name once the browser shows names.
        await findCameras();
        if (view.data().device === wanted) {
          statusEl.textContent = `${view.data().deviceLabel || 'The webcam chosen for this view'} is not connected. Plug it in, or choose another webcam above.`;
          return;
        }
        opened = await openCamera(view.data().device);
      }
      video.srcObject = opened;
      await video.play();
      stream = opened;
      const track = stream.getVideoTracks()[0];
      track.onended = () => { // unplugged, or taken away by the system
        if (stream !== opened) return;
        stop();
        statusEl.textContent = `${track.label || 'The webcam'} was disconnected.`;
      };
      startBtn.textContent = 'Stop webcam';
      statusEl.textContent = '';
    } catch (err) {
      if (opened) opened.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      statusEl.textContent = `Could not start the webcam: ${errorText(err)}`;
    }
    await listDevices(); // even after a failure, so another webcam can be picked
  }

  function stop() {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    prevLuma = null;
    laserBg = null;
    startBtn.textContent = 'Start webcam';
  }

  // Fill the webcam menu; returns the webcams whose names are known. Until
  // camera access is allowed, browsers hide names, ids and even how many
  // webcams there are, so those blank entries are left out.
  async function listDevices() {
    if (!navigator.mediaDevices) return [];
    let cams;
    try {
      cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId);
    } catch (err) { return []; }

    // Each camera view remembers which webcam it uses, by id and by name: ids
    // differ between web addresses and change when site data is cleared.
    const data = view.data();
    const same = cams.find((d) => d.deviceId === data.device);
    if (same && same.label && same.label !== data.deviceLabel) {
      data.deviceLabel = same.label;
      view.save();
    } else if (data.device && !same && data.deviceLabel) {
      const named = cams.filter((d) => d.label === data.deviceLabel);
      if (named.length === 1) { // two of the same model can't be told apart
        data.device = named[0].deviceId;
        view.save();
      }
    }

    deviceEl.innerHTML = '';
    deviceEl.add(new Option('Default webcam', ''));
    cams.forEach((d, i) => {
      const name = d.label || `Webcam ${i + 1}`;
      const twins = d.label ? cams.filter((c) => c.label === d.label) : [];
      deviceEl.add(new Option(twins.length > 1 ? `${name} #${twins.indexOf(d) + 1}` : name, d.deviceId));
    });
    if (data.device && !cams.some((d) => d.deviceId === data.device)) {
      deviceEl.add(new Option(`${data.deviceLabel || 'Chosen webcam'} (not found)`, data.device));
    }
    deviceEl.value = data.device || '';
    return cams.filter((d) => d.label);
  }

  // List every webcam, asking for camera access first if names are hidden:
  // any webcam is opened for a moment, which is what makes browsers show them.
  async function findCameras() {
    let cams = await listDevices();
    if (cams.length || !navigator.mediaDevices) return cams;
    let temp = null;
    try {
      temp = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } catch (err) {
      cams = await listDevices(); // access may be allowed even if that webcam is busy
      if (!cams.length) throw err;
      return cams;
    }
    cams = await listDevices(); // while it is open: some browsers hide names again after
    temp.getTracks().forEach((t) => t.stop());
    return cams;
  }

  findEl.onclick = async () => {
    if (!navigator.mediaDevices) { statusEl.textContent = NEEDS_SECURE; return; }
    findEl.disabled = true;
    statusEl.textContent = 'Looking for webcams…';
    try {
      const n = (await findCameras()).length;
      statusEl.textContent = `Found ${n} webcam${n === 1 ? '' : 's'}.`;
    } catch (err) {
      statusEl.textContent = err.name === 'NotAllowedError'
        ? 'Camera access is blocked. Allow it for this page in the browser, and for the browser in System Settings → Privacy & Security → Camera.'
        : `Could not look for webcams: ${errorText(err)}`;
    }
    findEl.disabled = false;
  };

  deviceEl.onchange = async () => {
    const option = deviceEl.selectedOptions[0];
    const data = view.data();
    if (deviceEl.value !== data.device) data.deviceLabel = deviceEl.value ? option.text.replace(/ #\d+$/, '') : '';
    data.device = deviceEl.value;
    view.save();
    if (stream) { stop(); await start(); }
  };

  // Plugging a webcam in or out updates the menu by itself.
  if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', listDevices);
  listDevices();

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

  startBtn.onclick = () => (stream ? stop() : start());
  document.getElementById('reset').onclick = () => view.resetQuad(PM.activeSet());
  PM.bindViewControls(view, 'Camera', document.getElementById('view'), document.getElementById('new-view'),
    () => freeCamera(view.id)); // ＋ reopens a closed camera's number before making a new one
  // Each camera view remembers its detection mode.
  if (view.data().mode && [...modeEl.options].some((o) => o.value === view.data().mode)) modeEl.value = view.data().mode;
  // How bright (of 255) a spot must be to count as the laser, remembered by
  // each camera view. Typed in, and used as soon as the number makes sense.
  const LASER_FIELDS = [
    { el: document.getElementById('laser-brightness'), key: 'laserBrightness', normal: 250, max: 255 },
  ];
  const laserSetting = ({ key, normal }) => view.data()[key] ?? normal;
  // Settings from sliders that no longer exist.
  for (const k of ['laserSize', 'laserHold', 'laserSizeOn', 'laserHoldOn', 'laserRedness', 'exposure']) delete view.data()[k];
  view.save();
  function showLaserLimits() {
    for (const f of LASER_FIELDS) if (document.activeElement !== f.el) f.el.value = laserSetting(f);
    document.getElementById('laser-limits').hidden = modeEl.value !== 'bright';
    document.getElementById('sensitivity-row').style.display = modeEl.value === 'motion' ? '' : 'none';
  }
  for (const f of LASER_FIELDS) {
    f.el.oninput = () => {
      const v = Math.round(Number(f.el.value));
      if (!f.el.value.trim() || !(v >= 0 && v <= f.max)) return; // half typed
      view.data()[f.key] = v;
      view.save();
    };
    f.el.onblur = () => { f.el.value = laserSetting(f); };
  }
  showLaserLimits();
  modeEl.onchange = () => {
    prevLuma = null;
    laserBg = null;
    handPoints = [];
    handLandmarks = [];
    view.data().mode = modeEl.value;
    view.save();
    showLaserLimits();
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

  // Every separate bright patch holding some new light (in `mask`, at least
  // `floor` bright): { size, peak, patch: its pixels }.
  function brightPatches(laser, mask, fresh, floor, pw, ph) {
    const seen = new Uint8Array(pw * ph), out = [];
    for (let s = 0; s < laser.length; s++) {
      if (seen[s] || !mask[s] || laser[s] < floor || !fresh(s)) continue;
      const patch = [s];
      let peak = 0;
      seen[s] = 1;
      for (let q = 0; q < patch.length; q++) {
        const i = patch[q], x = i % pw;
        if (mask[i] && fresh(i) && laser[i] > peak) peak = laser[i];
        for (const j of [x > 0 ? i - 1 : -1, x < pw - 1 ? i + 1 : -1, i - pw, i + pw]) {
          if (j < 0 || j >= laser.length || seen[j] || laser[j] < floor) continue;
          seen[j] = 1;
          patch.push(j);
        }
      }
      out.push({ size: patch.length, peak, patch });
    }
    return out;
  }

  // A moving laser. Its streak is long, but not thick
  // (a fly is), and starts near where the laser last was. Returns the
  // nearest such patch and its far end, where the laser has got to.
  const STREAK_DIM = 0.6;     // a streak may be this much of the Brightness setting
  const STREAK_GAP_MS = 400;  // follow only if the laser was seen this recently
  const STREAK_MS = 3000;     // and a proper dot within this long
  const STREAK_REACH = 0.12;  // how near it must start, as a share of the image width
  let track = null; // { x, y, step, at, dotAt }: the laser's last place, in search-image pixels
  const STREAK_THICK = 9;     // pixels of the search image
  function findStreak(patches, pw) {
    let best = null;
    for (const p of patches) {
      if (p.size < 3) continue;
      let mx = 0, my = 0, near = Infinity;
      for (const i of p.patch) {
        const x = i % pw, y = (i - x) / pw;
        mx += x; my += y;
        near = Math.min(near, Math.hypot(x - track.x, y - track.y));
      }
      if (near > STREAK_REACH * pw + track.step || (best && near >= best.near)) continue;
      mx /= p.size; my /= p.size;
      let xx = 0, yy = 0, xy = 0;
      for (const i of p.patch) {
        const x = i % pw - mx, y = (i - (i % pw)) / pw - my;
        xx += x * x; yy += y * y; xy += x * y;
      }
      const a = Math.atan2(2 * xy, xx - yy) / 2, c = Math.cos(a), s = Math.sin(a); // its long direction
      const along = p.patch.map((i) => (i % pw - mx) * c + ((i - (i % pw)) / pw - my) * s);
      let lo = Infinity, hi = -Infinity;
      for (const v of along) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      if (p.size / (hi - lo + 1) > STREAK_THICK) continue;
      const back = (track.x - mx) * c + (track.y - my) * s; // where it came from
      const end = back > (lo + hi) / 2 ? lo : hi, tip = Math.max(1, (hi - lo) * 0.1);
      let x = 0, y = 0, k = 0;
      p.patch.forEach((i, q) => {
        if (Math.abs(along[q] - end) > tip) return;
        x += i % pw; y += (i - (i % pw)) / pw; k++;
      });
      best = { patch: p, near, x: x / k, y: y / k };
    }
    return best;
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
      // bright in luma. The Brightness slider sets the threshold, and only one
      // patch of light counts, so a separate reflection can't drag the point
      // off the dot.
      const laser = luma;
      const mask = laserMask(pw, ph);
      const now = performance.now();
      if (!laserBg || laserBg.length !== laser.length) { laserBg = Float32Array.from(laser); laserBgAt = now; }
      const k = 1 - Math.exp(-Math.min(1000, now - laserBgAt) / 1000 / LASER_BG_SEC);
      laserBgAt = now;
      const fresh = (i) => laser[i] - laserBg[i] >= LASER_MIN_EXCESS;
      const floor = laserSetting(LASER_FIELDS[0]);
      let max = 0, steady = 0, inside = 0;
      for (let i = 0; i < laser.length; i++) {
        if (!mask[i]) continue;
        inside++;
        if (!fresh(i)) { if (laser[i] > steady) steady = laser[i]; continue; }
        if (laser[i] > max) max = laser[i];
      }
      // The brightest patch of new light is the laser (the biggest, if
      // several are as bright).
      let dot = null, streak = null;
      for (const p of max >= floor ? brightPatches(laser, mask, fresh, floor, pw, ph) : []) {
        if (!dot || p.peak > dot.peak || (p.peak === dot.peak && p.size > dot.size)) dot = p;
      }
      if (dot) {
        for (const i of dot.patch) if (mask[i] && fresh(i) && laser[i] >= dot.peak - 8) add(i);
        track = { x: sx / n, y: sy / n, step: 0, at: now, dotAt: now };
      } else if (track && now - track.at < STREAK_GAP_MS && now - track.dotAt < STREAK_MS) {
        // Nothing bright enough, but the laser was there a moment ago: it may
        // be moving, which smears it into a streak, dimmer than the dot.
        streak = findStreak(brightPatches(laser, mask, fresh, Math.max(50, Math.round(floor * STREAK_DIM)), pw, ph), pw);
        if (streak) {
          [sx, sy, n] = [streak.x, streak.y, 1];
          track = { ...track, x: sx, y: sy, step: Math.hypot(sx - track.x, sy - track.y), at: now };
        }
      }
      for (let i = 0; i < laser.length; i++) laserBg[i] += (laser[i] - laserBg[i]) * k;
      laserInfo = !inside ? 'Laser: no wall ticked for this camera, so nothing is searched'
        : dot ? `Laser: found (brightness ${dot.peak})`
        : streak ? `Laser: following it as it moves (brightness ${streak.patch.peak})`
        : steady >= floor ? 'Laser: none (ignoring steady light from the projector; a laser dot will stand out)'
        : `Laser: none (brightest new light is ${max}, under ${floor})`;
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

    // Nobody sees a hidden tab: it only detects, and draws nothing.
    const hidden = document.hidden;
    if (!hidden) ctx.clearRect(0, 0, w, h);
    if (hidden) { /* nothing to draw */ } else if (live()) {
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
    const json = JSON.stringify(detections);
    if (json !== lastSent) {
      lastSent = json;
      mine = detections;
      PM.publishDetections(mine);
      updateReadout();
    }

    if (hidden) { nextFrame(); return; }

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
  // small worker (whose timers browsers don't pause) keeps it going at up to
  // 30 frames a second. Visible, it runs on animation frames as before.
  // The worker waits to be asked for each frame: on a fixed timer, frames that
  // take longer than the interval pile up without end and block the page (and
  // any other page sharing its thread).
  let framePending = false;
  function nextFrame() {
    if (framePending) return; // one already queued (it fires once the tab is shown again)
    framePending = true;
    requestAnimationFrame(() => { framePending = false; tick(); });
  }
  try {
    const src = 'onmessage = () => setTimeout(() => postMessage(0), 33);';
    const ticker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    ticker.onmessage = () => {
      try { if (document.hidden) tick(); } finally { ticker.postMessage(0); }
    };
    ticker.postMessage(0);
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

  // Don't leave a stale marker on the other pages when this one closes.
  window.addEventListener('pagehide', () => PM.publishDetections([]));

  PM.init((topic, key) => {
    editor.sync(topic);
    if (topic === 'camera' && key === view.id) { // a mirroring tab changed this view
      rotateEl.checked = rotated();
      showLaserLimits();
      editor.refresh();
    }
    if (topic === 'geometry' || topic === 'detections') updateReadout();
  }, () => {
    view.save();
    PM.publishDetections(mine);
  });
  nextFrame();
})();
