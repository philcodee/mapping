// Shared state, messaging and math for the three projection-mapping pages.
// Loaded as a classic script; everything hangs off the global `PM`.
//
// A "mapping set" is one surface: four reference points A–D with three
// representations (true geometry, projector, camera) and therefore two
// homographies (true geometry -> projector, true geometry <-> camera).
// Every polygon belongs to one mapping set.
//
// The projector and camera pages are "views". Any number of each can be
// open: a view is named by the `?view=` number in its URL (default 1) and has
// its own handles and its own choice of visible sets, so two projector tabs
// with different numbers are two independent projectors. Tabs opened on the
// same view number mirror each other.
//
// Messages on the BroadcastChannel are { topic, key?, data }:
//   geometry            { polygons, sets }; editable from every page. A set's
//                       `refs` are its A–D in true-geometry units
//   active              id of the set being edited, shared by all pages
//   projector, key=view { quads: { setId: [[x,y] x4] }, hidden: { setId: true } }
//                       one projector view; quads normalised to the window
//   camera,    key=view the same for one camera view; quads normalised to the
//                       video frame
//   detections, key=tab [{ x, y, source, setId, view }] in true-geometry
//                       coordinates, from one camera tab. Pointer tags add
//                       name and aim: { heading, hit: { polyId, name, dist, pt } | null }
//   round               { secs, running, waiting, endsAt, score, best, newBest }: the timed
//                       round and its score (see "Round" below)
//   hello               a page just opened; the others re-broadcast their own state

const PM = (() => {
  const WORLD = { w: 1200, h: 800 }; // extent of the "true geometry" drawing space
  const REF_LABELS = ['A', 'B', 'C', 'D'];
  const SET_COLORS = ['#ffe14d', '#4dd8ff', '#ff8cf0', '#9dff6b', '#ffa04d', '#b8a6ff'];
  const PALETTE = ['#ff5a5f', '#ffb400', '#00c2a8', '#3d9bff', '#b56bff', '#ff7ac6', '#8bd450'];

  // Staggered starting positions so a new set's handles don't hide another's.
  const defaultRefs = (i) => {
    const o = 40 * (i % 5);
    return [[150 + o, 100 + o], [1050 - o, 100 + o], [1050 - o, 700 - o], [150 + o, 700 - o]];
  };
  const defaultQuad = (i) => {
    const a = 0.15 + 0.05 * (i % 4);
    return [[a, a], [1 - a, a], [1 - a, 1 - a], [a, 1 - a]];
  };

  const PERSISTED = ['geometry', 'active', 'round'];
  const VIEW_TOPICS = ['projector', 'camera'];
  const state = {
    geometry: {
      polygons: [], // { id, name, color, setId, points: [[x,y], ...], on?, toggledAt?, explodedAt?,
                    //   game?, need?, holdMs?, squished?, flyTo? (targets spawned by a projector's game mode),
                    //   sprite?: 'fly', center?, size?, heading? (drawn as a fruit fly; points = hit area),
                    //   widget?: 'timer' | 'score' | 'start' (a rectangle showing the round's clock
                    //   or score, or a button the laser starts a round with) }
      sets: [],     // { id, name, color, refs: [[x,y] x4], flies? (how many game flies it keeps),
                    //   trap? (every shape drawn in it is a fly trap) }
      // hideTraps?: true hides trap shapes on projectors (they still work)
    },
    active: null,
    round: null,    // filled in by normalise()
    projector: {},  // view id -> { quads, hidden }
    camera: {},     // view id -> { quads, hidden }
    detections: [], // every camera tab's detections, flattened (read-only)
  };
  const detectionsByTab = {};
  const listeners = [];
  let onHello = () => {};

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const tabId = uid();

  const read = (key) => {
    try { return JSON.parse(localStorage.getItem(key)); } catch (err) { return null; }
  };
  const write = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* storage unavailable */ }
  };

  for (const topic of PERSISTED) {
    const saved = read('pm:' + topic);
    if (saved) state[topic] = saved;
  }

  // Keep the state self-consistent (and upgrade data saved before mapping
  // sets existed, when there was a single set of reference points).
  function normalise() {
    const g = state.geometry;
    if (!g.sets || !g.sets.length) {
      g.sets = [{ id: 'set1', name: 'Set 1', color: SET_COLORS[0], refs: g.refs || defaultRefs(0) }];
      delete g.refs;
    }
    const first = g.sets[0].id;
    g.polygons = g.polygons.filter((p) => !p.game || g.sets.some((s) => s.id === p.setId)); // a deleted set's flies
    for (const poly of g.polygons) if (!g.sets.some((s) => s.id === poly.setId)) poly.setId = first;
    if (!g.sets.some((s) => s.id === state.active)) state.active = first;
    state.round = { ...ROUND_DEFAULTS, ...(state.round || {}) };
  }
  const ROUND_DEFAULTS = { secs: 60, running: false, waiting: false, endsAt: 0, score: 0, best: 0, newBest: false };
  normalise();

  // Each view is saved under its own key so tabs never overwrite each other.
  for (const topic of VIEW_TOPICS) {
    const prefix = `pm:${topic}:`;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key.startsWith(prefix)) state[topic][key.slice(prefix.length)] = read(key) || {};
      }
      // Upgrade data saved when there was only one projector and one camera.
      const legacy = read('pm:' + topic);
      if (legacy) {
        const quads = Array.isArray(legacy) ? { [state.geometry.sets[0].id]: legacy } : legacy;
        if (!state[topic]['1']) {
          state[topic]['1'] = { quads, hidden: {} };
          write(prefix + '1', state[topic]['1']);
        }
        localStorage.removeItem('pm:' + topic);
      }
    } catch (err) { /* storage unavailable */ }
  }

  const sets = () => state.geometry.sets;
  const activeSet = () => sets().find((s) => s.id === state.active) || sets()[0];

  function setActive(id) {
    if (state.active === id) return;
    state.active = id;
    publish('active');
  }

  function addSet() {
    const n = sets().length;
    let k = n + 1;
    while (sets().some((s) => s.name === `Set ${k}`)) k++;
    const set = { id: uid(), name: `Set ${k}`, color: SET_COLORS[n % SET_COLORS.length], refs: defaultRefs(n) };
    sets().push(set);
    return set;
  }

  const channel = new BroadcastChannel('projection-mapping');

  channel.onmessage = (e) => {
    const { topic, key, data } = e.data || {};
    if (topic === 'hello') { onHello(); return; }
    if (topic === 'detections') {
      setTabDetections(key, data);
    } else if (VIEW_TOPICS.includes(topic)) {
      state[topic][key] = data;
    } else if (PERSISTED.includes(topic)) {
      state[topic] = data;
      normalise();
    } else {
      return;
    }
    listeners.forEach((fn) => fn(topic, key));
  };

  // Call once per page. `onChange(topic, key)` runs when another tab changes
  // something; `rebroadcast` should re-publish what this page is showing, for
  // the benefit of a tab that has just opened.
  function init(onChange, rebroadcast) {
    if (onChange) listeners.push(onChange);
    if (rebroadcast) onHello = rebroadcast;
    channel.postMessage({ topic: 'hello' });
  }

  // Save and broadcast 'geometry' or 'active' after mutating PM.state.
  function publish(topic) {
    write('pm:' + topic, state[topic]);
    channel.postMessage({ topic, data: state[topic] });
  }

  // ---- Views (one projector or one camera) ---------------------------------

  // The view this page shows, from `?view=` in the URL. Its data is looked up
  // on every call because a mirroring tab may replace it at any time.
  function openView(topic) {
    const id = new URLSearchParams(location.search).get('view') || '1';
    const data = () => {
      const v = state[topic][id] || (state[topic][id] = {});
      if (!v.quads) v.quads = {};
      if (!v.hidden) v.hidden = {};
      return v;
    };
    const save = () => {
      write(`pm:${topic}:${id}`, data());
      channel.postMessage({ topic, key: id, data: data() });
    };
    const ids = () => [...new Set([...Object.keys(state[topic]), id])].sort((a, b) => a - b || a.localeCompare(b));
    const view = {
      id, topic, data, save, ids,
      // A set's four handles in this view, normalised 0..1.
      quad(set) {
        const quads = data().quads;
        return quads[set.id] || (quads[set.id] = defaultQuad(sets().indexOf(set)));
      },
      resetQuad(set) {
        data().quads[set.id] = defaultQuad(sets().indexOf(set));
        save();
      },
      visible: (set) => !data().hidden[set.id],
      setVisible(set, on) {
        if (on) delete data().hidden[set.id];
        else data().hidden[set.id] = true;
        save();
      },
      visibleSets: () => sets().filter(view.visible),
      nextId: () => String(Math.max(0, ...ids().map(Number).filter(Number.isFinite)) + 1),
    };
    save(); // so other tabs list this view
    return view;
  }

  // Checkbox list of mapping sets for a view: the checkbox shows or hides the
  // set in that view, clicking the name makes it the active set.
  function renderSetToggles(listEl, view, { onToggle, onActivate }) {
    listEl.innerHTML = '';
    for (const set of sets()) {
      const li = document.createElement('li');
      li.classList.toggle('selected', set === activeSet());
      li.title = 'Click to make this the active set';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = view.visible(set);
      box.title = 'Show in this view';
      box.onclick = (e) => e.stopPropagation();
      box.onchange = () => { view.setVisible(set, box.checked); onToggle(set); };
      const dot = document.createElement('span');
      dot.className = 'swatch';
      dot.style.cssText = `background:${set.color};border-radius:50%`;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = set.name;
      li.onclick = () => onActivate(set);
      li.append(box, dot, name);
      listEl.append(li);
    }
  }

  // ---- Game controls --------------------------------------------------------
  // A set's `flies` is how many fruit flies it keeps. Any page can change it;
  // one projector tab spawns and removes flies to match (see projector.js).
  // These only change PM.state: publish 'geometry' afterwards.

  const GAME_START_FLIES = 8;
  const gameOn = () => sets().some((s) => s.flies > 0);

  // Start: every set except trap sets gets GAME_START_FLIES (flies come to
  // a trap, they don't start there). Stop: every fly goes.
  function toggleGame() {
    if (gameOn()) {
      for (const s of sets()) delete s.flies;
      state.geometry.polygons = state.geometry.polygons.filter((p) => !p.game);
    } else {
      const walls = sets().filter((s) => !s.trap);
      for (const s of walls.length ? walls : sets()) s.flies = GAME_START_FLIES;
    }
  }

  function addFly(set = activeSet()) { set.flies = (set.flies || 0) + 1; }

  // ---- Round (timer and score) ----------------------------------------------
  // A round is a countdown of `secs` seconds: every fly that explodes while it
  // runs scores a point. Starting one zeroes the score, starts the flies and
  // the clock at once. The page running the game (game.js) counts the points
  // and ends the round when time is up, keeping the best score. (`waiting`,
  // a clock held until the first fly reached a trap, is no longer used.) Publish 'round' (and 'geometry',
  // since the flies start and stop) after these.
  const roundMsLeft = () => {
    const r = state.round;
    return r.running && !r.waiting ? Math.max(0, r.endsAt - Date.now()) : r.secs * 1000;
  };
  function startRound() {
    const r = state.round;
    Object.assign(r, { running: true, waiting: false, endsAt: Date.now() + r.secs * 1000, score: 0, newBest: false });
    if (!gameOn()) toggleGame();
  }
  // Stopped early: no best score from it.
  function stopRound() {
    Object.assign(state.round, { running: false, waiting: false, endsAt: 0 });
    if (gameOn()) toggleGame();
  }
  // Time's up.
  function finishRound() {
    const r = state.round;
    r.running = false;
    r.waiting = false;
    if (r.score > r.best) { r.best = r.score; r.newBest = true; }
    if (gameOn()) toggleGame();
  }

  const WIDGETS = {
    timer: { name: 'Timer', color: '#7cf5ff', w: 0.32, aspect: 0.55, dx: -0.22, dy: 0 },
    score: { name: 'Scoreboard', color: '#ffd23f', w: 0.32, aspect: 0.72, dx: 0.22, dy: 0 },
    start: { name: 'Start button', color: '#ff5a5f', w: 0.28, aspect: 0.5, dx: 0, dy: 0.28 },
  };

  // The start button: a laser (brightest-spot detection) held on it for
  // dwellMs starts a round, if none is running. A flicker shorter than
  // graceMs doesn't reset it, and after starting a round the laser must
  // leave before it can count again. Every page works the charge out from
  // the shared detections (to draw it); the page running the game acts on it.
  const START = { dwellMs: 1200, graceMs: 300 };
  const startDwell = new Map(); // widget id -> { since, seen, done }
  function startCharge(poly, now = Date.now()) {
    const lit = state.detections.some((d) => d.source === 'bright' && d.setId === poly.setId && pointInPolygon([d.x, d.y], poly.points));
    let t = startDwell.get(poly.id);
    if (t && now - t.seen > START.graceMs) { startDwell.delete(poly.id); t = null; }
    if (lit) {
      if (!t) startDwell.set(poly.id, (t = { since: now, seen: now, done: false }));
      t.seen = now;
    }
    if (!t || t.done || state.round.running) return 0;
    return Math.min(1, (t.seen - t.since) / START.dwellMs);
  }
  // The first fly has reached a trap (or there is no trap): start the clock.
  function startClock() {
    Object.assign(state.round, { waiting: false, endsAt: Date.now() + state.round.secs * 1000 });
  }

  // Called once a full charge has started a round.
  const startUsed = (poly) => { const t = startDwell.get(poly.id); if (t) t.done = true; };

  // A timer, scoreboard or start button: a rectangle in the active set, off
  // its centre so they don't land on top of each other. Drag it, or its
  // corners, with the Edit tool like any polygon.
  function addWidget(kind, set = activeSet()) {
    const xs = set.refs.map((p) => p[0]), ys = set.refs.map((p) => p[1]);
    const extent = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const k = WIDGETS[kind];
    const w = extent * k.w, h = w * k.aspect;
    const c = centroid(set.refs);
    const cx = c[0] + k.dx * extent, cy = c[1] + k.dy * extent;
    state.geometry.polygons.push({
      id: uid(), name: k.name, widget: kind, setId: set.id, color: k.color,
      points: [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]],
    });
  }

  // A new square trap at a random spot inside the trap set's A–D (the
  // active set if it is a trap set, else the first one), clear of the traps
  // already there if it can be. Returns false if there is no trap set.
  const TRAP_SIZE = 0.22; // side, as a share of the A–D area's shorter side
  function addTrap() {
    const set = activeSet().trap ? activeSet() : sets().find((s) => s.trap);
    if (!set) return false;
    const xs = set.refs.map((p) => p[0]), ys = set.refs.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const h = (Math.min(x1 - x0, y1 - y0) * TRAP_SIZE) / 2;
    const square = (c) => [[c[0] - h, c[1] - h], [c[0] + h, c[1] - h], [c[0] + h, c[1] + h], [c[0] - h, c[1] + h]];
    const others = state.geometry.polygons.filter((p) => p.setId === set.id && !p.game);
    let best = null;
    for (let attempt = 0; attempt < 60; attempt++) {
      const c = [x0 + h + Math.random() * (x1 - x0 - 2 * h), y0 + h + Math.random() * (y1 - y0 - 2 * h)];
      const pts = square(c);
      if (pts.some((p) => !pointInPolygon(p, set.refs))) continue;
      best = best || pts;
      const clear = others.every((o) => {
        const oc = centroid(o.points);
        return Math.abs(oc[0] - c[0]) > h * 2.6 || Math.abs(oc[1] - c[1]) > h * 2.6;
      });
      if (clear) { best = pts; break; }
    }
    if (!best) best = square(centroid(set.refs));
    const n = others.filter((p) => /^Trap \d+$/.test(p.name)).length + 1;
    state.geometry.polygons.push({ id: uid(), name: `Trap ${n}`, color: '#f5c542', setId: set.id, points: best });
    return true;
  }

  // Light up the Game button while a game runs; say where the flies are.
  function refreshGameButtons(gameBtn, addBtn) {
    const on = gameOn();
    gameBtn.classList.toggle('active', on);
    const where = sets().filter((s) => s.flies > 0).map((s) => `${s.name}: ${s.flies}`).join(', ');
    gameBtn.title = on ? `Stop the game and remove every fly (${where})` : `Start the game with ${GAME_START_FLIES} flies on every set that isn't a trap set`;
    addBtn.title = `Add one more fly to ${activeSet().name}` + (activeSet().flies ? ` (has ${activeSet().flies})` : '');
  }

  // "Projector 1 / Projector 2 / ..." switcher plus an "open another" button.
  function bindViewControls(view, label, select, newButton) {
    const fill = () => {
      select.innerHTML = '';
      for (const id of view.ids()) select.add(new Option(`${label} ${id}`, id));
      select.value = view.id;
    };
    fill();
    document.title = `${label} ${view.id} · Projection Mapping`;
    select.onfocus = fill;
    select.onchange = () => { location.search = '?view=' + encodeURIComponent(select.value); };
    newButton.onclick = () => window.open(`${location.pathname}?view=${view.nextId()}`, '_blank');
    return fill;
  }

  // ---- Detections ---------------------------------------------------------

  function setTabDetections(tab, list) {
    if (list && list.length) detectionsByTab[tab] = list;
    else delete detectionsByTab[tab];
    state.detections = Object.values(detectionsByTab).flat();
  }

  // Replace this tab's detections (other camera tabs keep theirs).
  function publishDetections(list) {
    setTabDetections(tabId, list);
    channel.postMessage({ topic: 'detections', key: tabId, data: list });
  }

  // ---- Homography -------------------------------------------------------

  // Solve for the 3x3 matrix H (row-major, 9 numbers) that maps each src[i]
  // to dst[i] for four point pairs. Returns null if the points are degenerate.
  function solveHomography(src, dst) {
    const A = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i];
      const [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    // Gaussian elimination with partial pivoting on the 8x9 augmented matrix.
    for (let col = 0; col < 8; col++) {
      let pivot = col;
      for (let row = col + 1; row < 8; row++) {
        if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
      }
      if (Math.abs(A[pivot][col]) < 1e-10) return null;
      [A[col], A[pivot]] = [A[pivot], A[col]];
      for (let row = 0; row < 8; row++) {
        if (row === col) continue;
        const f = A[row][col] / A[col][col];
        for (let k = col; k < 9; k++) A[row][k] -= f * A[col][k];
      }
    }
    const H = A.map((row, i) => row[8] / row[i]);
    H.push(1);
    // Keep w positive on the source points so "behind the plane" is w <= 0.
    const w = H[6] * src[0][0] + H[7] * src[0][1] + H[8];
    return w < 0 ? H.map((v) => -v) : H;
  }

  function invertHomography(H) {
    if (!H) return null;
    const [a, b, c, d, e, f, g, h, i] = H;
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-12) return null;
    return [
      A, c * h - b * i, b * f - c * e,
      B, a * i - c * g, c * d - a * f,
      C, b * g - a * h, a * e - b * d,
    ].map((v) => v / det);
  }

  // Apply H to a 2D point. Returns null if the point falls on or behind the
  // horizon of the mapping (cannot be drawn).
  function applyHomography(H, [x, y]) {
    if (!H) return null;
    const w = H[6] * x + H[7] * y + H[8];
    if (w <= 1e-9) return null;
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }

  // ---- Geometry helpers -------------------------------------------------

  function pointInPolygon([x, y], pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function centroid(pts) {
    let x = 0, y = 0;
    for (const p of pts) { x += p[0]; y += p[1]; }
    return [x / pts.length, y / pts.length];
  }

  // Polygons of the detection's own mapping set that contain it.
  // Polygons blown up by a pointer don't count until they have come back.
  // A fly flying to (or hovering around) a trap can't be touched: only a
  // laser (brightest-spot detection) zaps it, in game.js.
  const polygonsAt = (d) => state.geometry.polygons
    .filter((poly) => poly.setId === d.setId && !poly.widget && !isGone(poly) && !poly.flyTo && pointInPolygon([d.x, d.y], poly.points));

  // ---- Explosions -------------------------------------------------------
  // A pointer held on a polygon blows it up: `explodedAt` (a Date.now() time,
  // set by the camera page and shared with the geometry) starts a burst on
  // every page, then the polygon stays away and fades back in. Display only:
  // its points never change.

  const EXPLODE = {
    dwellMs: 1000, // how long a pointer must stay on a polygon
    burstMs: 1200, // flash, shockwave and flying pieces
    goneMs: 3000,  // then nothing
    fadeMs: 800,   // then it fades back in
  };
  const EXPLODE_TOTAL = EXPLODE.burstMs + EXPLODE.goneMs + EXPLODE.fadeMs;
  const explodeAge = (poly) => (poly.explodedAt ? Date.now() - poly.explodedAt : Infinity);
  function isGone(poly) {
    const age = explodeAge(poly);
    return age >= 0 && age < EXPLODE_TOTAL;
  }

  // Small seeded random generator, so every page breaks a polygon the same way.
  function seededRandom(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return () => {
      h = (h + 0x6d2b79f5) | 0;
      let t = Math.imul(h ^ (h >>> 15), 1 | h);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---- Fruit fly sprites --------------------------------------------------
  // Game targets are drawn as pixel-art fruit flies instead of polygons. A
  // fly's polygon is only its (invisible) hit area for pointer beams; the
  // sprite is drawn around `center` at `size` (true-geometry units across),
  // facing `heading`. Each sprite pixel is mapped as its own quad, so a fly
  // lies flat on the surface in the projector's perspective.

  // A projector can't show black, so the darkest parts are still mid-tones.
  const FLY_COLORS = {
    A: '#9a7048', // antennae
    R: '#e8262b', // eyes: big and red, the fruit fly's tell
    r: '#ff8a7a', // eye shine
    H: '#a8825c', // head
    T: '#9c7a58', // thorax: muted tan-brown, nothing yellow or striped
    t: '#7d5e42', // thorax marks
    Y: '#b39370', // abdomen
    D: '#7d5e42', // darker tip
    L: '#9a7048', // legs
    W: '#e8f6ff', // wing
    w: '#9fbccc', // wing vein
  };
  const WING_ALPHA = 0.45;
  // Two frames, head up: wings folded back over the body past the tail (at
  // rest), then swung out mid-beat.
  const FLY = [[
    '......A...A......',
    '.......A.A.......',
    '....RRRHHHRRR....',
    '....RrRHHHRrR....',
    '.....RRTTTRR.....',
    '...L..TTtTT..L...',
    '....L.TTTTT.L....',
    '...L.WWTTTWW.L...',
    '.....WWYYYWW.....',
    '....WWwYYYwWW....',
    '....WWWYYYWWW....',
    '...WWwWYYYWwWW...',
    '...WWWWYYYWWWW...',
    '...WWwWDDDWwWW...',
    '...WWWW.D.WWWW...',
    '....WWW...WWW....',
    '.....W.....W.....',
  ], [
    '......A...A......',
    '.......A.A.......',
    '....RRRHHHRRR....',
    '....RrRHHHRrR....',
    '.....RRTTTRR.....',
    'WW.L..TTtTT..L.WW',
    'WWWWL.TTTTT.LWWWW',
    '.WWwWWTTTTTWWwWW.',
    '..WWWWWYYYWWWWW..',
    '....WWwYYYwWW....',
    '.......YYY.......',
    '...L...YYY...L...',
    '.......YYY.......',
    '.......DDD.......',
    '........D........',
    '.................',
    '.................',
  ]];

  // Where a fly is right now: hovering, wobbling and flapping, the same on
  // every page because it depends only on the clock and the fly's id.
  // A fly heading for a trap has `flyTo: { to, setId, start, end }`: it flies
  // from its centre to `to` (true geometry) between the Date.now() times
  // `start` and `end`, into the trap's set `setId`. Worked out from the clock,
  // so every page shows the same flight.
  // `from` (default: the fly's centre) is where the flight starts. With
  // `orbit: { c, r, a0, w }` the fly then hovers around the trap's centre
  // `c` at about radius `r`, starting at angle `a0` (so `to` is on the
  // orbit) and turning `w` radians a second, with a wobble in both.
  //
  // An orbit with `cfg` (the swarm settings from the camera page, see game.js)
  // moves erratically instead: its time is cut into seeded random stretches,
  // each with its own speed, sometimes turning back, sometimes darting, while
  // the radius drifts in and out and a fast buzz shakes it. With `cfg.roam`
  // the point it circles also drifts about the trap set's surface. Extra
  // fields: `size` (the fly's), `seed`, `dir0` (±1), `rf0` (starting radius as
  // a share of the base), `maxR` (farthest it may get from `c` and stay on
  // the surface), `area` (the trap set's A–D: the fly never leaves it), `c0`
  // (where the circled point starts, default `c`) and `t0` (Date.now() time
  // the pattern starts, default `end`).
  const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const hash01 = (seed, k, j) => {
    let h = Math.imul(seed ^ Math.imul(k + 1, 0x9e3779b1) ^ Math.imul(j + 1, 0x85ebca6b), 0xc2b2ae35);
    h ^= h >>> 15; h = Math.imul(h, 0x27d4eb2f); h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
  };
  // Base radius once the wander and buzz are allowed for, so the whole swarm
  // pattern stays within `maxR`.
  // (With an `area` the fly is kept on the surface anyway, so the in-and-out
  // wander needn't shrink the circle.)
  const orbitRadius = (o) => {
    const c = o.cfg;
    const room = ((o.maxR == null ? Infinity : o.maxR) - c.jitter * o.size * 0.5) / (o.area ? 1 : 1 + c.radiusVar);
    return Math.max(o.size * 0.3, Math.min(o.r, room));
  };
  // The point a roaming fly circles, `s` seconds in: it eases from one seeded
  // spot to the next every `roamSec`, each spot `roam` of the way from the
  // trap towards a random place on the trap set's surface.
  function roamCenter(o, s) {
    const c = o.cfg, start = o.c0 || o.c;
    if (!c.roam || !o.area) return start;
    const spot = (i) => {
      if (i <= 0) return start;
      const u = 0.1 + 0.8 * hash01(o.seed, i, 7), v = 0.1 + 0.8 * hash01(o.seed, i, 8);
      const [A, B, C, D] = o.area;
      const top = [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u];
      const bottom = [D[0] + (C[0] - D[0]) * u, D[1] + (C[1] - D[1]) * u];
      const p = [top[0] + (bottom[0] - top[0]) * v, top[1] + (bottom[1] - top[1]) * v];
      return [o.c[0] + (p[0] - o.c[0]) * c.roam, o.c[1] + (p[1] - o.c[1]) * c.roam];
    };
    const T = Math.max(0.3, c.roamSec), x = Math.max(0, s) / T, i = Math.floor(x), f = x - i;
    const a = spot(i), b = spot(i + 1), e = f * f * (3 - 2 * f);
    return [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
  }
  // Shortest distance from `p` to the edges of polygon `pts`.
  function edgeDistance(p, pts) {
    let best = Infinity;
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
    });
    return best;
  }
  // Pull `p` in towards the middle of `area` until the whole fly is on it.
  function keepInside(p, area, margin) {
    const ok = (q) => pointInPolygon(q, area) && edgeDistance(q, area) >= margin;
    if (ok(p)) return p;
    const g = centroid(area);
    let lo = 0, hi = 1;
    for (let k = 0; k < 12; k++) {
      const m = (lo + hi) / 2;
      if (ok([g[0] + (p[0] - g[0]) * m, g[1] + (p[1] - g[1]) * m])) lo = m; else hi = m;
    }
    return [g[0] + (p[0] - g[0]) * lo, g[1] + (p[1] - g[1]) * lo];
  }
  const swarmCache = new WeakMap(); // orbit -> where the walk through its stretches got to
  function orbitAt(o, s) { // s: seconds since arriving; the wobbles are 0 at s = 0
    if (!o.cfg) {
      const a = o.a0 + o.w * s + 0.5 * Math.sin(0.9 * s);
      const r = o.r * (1 + 0.18 * Math.sin(1.7 * s));
      return [o.c[0] + Math.cos(a) * r, o.c[1] + Math.sin(a) * r];
    }
    const c = o.cfg;
    const rr = orbitRadius(o);
    const w = (c.speed * o.size) / rr; // radians a second at the base speed
    // Stretch k: how long it lasts, its angular speed (signed) and the radius
    // it drifts towards. Speeds ease from one stretch's to the next's, so a
    // turn-back slows through zero rather than snapping round.
    const stretch = (k, dir) => {
      const R = (j) => hash01(o.seed, k, j);
      if (k === 0) return { dur: c.changeSec * (0.5 + R(1)), v: dir * w, dir, rf: o.rf0 == null ? 1 : o.rf0 };
      const d = R(2) < c.reverse ? -dir : dir;
      const dart = R(0) < c.darts;
      const factor = dart ? c.dartBoost : Math.max(0.1, 1 + c.speedVar * (R(4) * 2 - 1));
      return {
        dur: Math.max(0.08, c.changeSec * (dart ? 0.3 + R(1) * 0.3 : 0.5 + R(1))),
        v: d * w * factor, dir: d,
        rf: Math.max(0.15, 1 + c.radiusVar * (R(3) * 2 - 1)),
      };
    };
    s = Math.max(0, s);
    let st = swarmCache.get(o);
    if (!st || s < st.t) {
      const first = stretch(0, o.dir0 || 1);
      st = { k: 0, t: 0, a: o.a0, cur: first, next: stretch(1, first.dir) };
      swarmCache.set(o, st);
    }
    for (let guard = 0; s > st.t + st.cur.dur && guard < 100000; guard++) {
      st.a += (st.cur.dur * (st.cur.v + st.next.v)) / 2;
      st.t += st.cur.dur;
      st.k++;
      st.cur = st.next;
      st.next = stretch(st.k + 1, st.cur.dir);
    }
    const u = Math.min(1, (s - st.t) / st.cur.dur);
    // Angle: the integral of a smoothstep blend from this speed to the next.
    const a = st.a + st.cur.dur * (st.cur.v * u + (st.next.v - st.cur.v) * (u * u * u - (u * u * u * u) / 2));
    const r = rr * (st.cur.rf + (st.next.rf - st.cur.rf) * u * u * (3 - 2 * u));
    // Buzz: two fast seeded wiggles, zero at the start.
    const J = c.jitter * o.size * 0.5;
    const f1 = 9 + hash01(o.seed, -1, 0) * 6, f2 = 17 + hash01(o.seed, -1, 1) * 9;
    const jx = J * (0.6 * Math.sin(f1 * s) + 0.4 * Math.sin(f2 * s * 1.1));
    const jy = J * (0.6 * Math.sin(f1 * s * 0.87) + 0.4 * Math.sin(f2 * s * 0.93));
    const m = roamCenter(o, s);
    const p = [m[0] + Math.cos(a) * r + jx, m[1] + Math.sin(a) * r + jy];
    return o.area ? keepInside(p, o.area, o.size * 0.6) : p;
  }
  const orbitTime = (f, now) => (now - Math.max(f.end, f.orbit.t0 || 0)) / 1000;
  function flyCenter(poly, now) {
    const f = poly.flyTo;
    if (!f) return poly.center;
    const from = f.from || poly.center;
    if (now <= f.start) return from;
    if (now >= f.end && f.orbit) return orbitAt(f.orbit, orbitTime(f, now));
    const t = easeInOut(Math.min(1, (now - f.start) / (f.end - f.start)));
    return [from[0] + (f.to[0] - from[0]) * t, from[1] + (f.to[1] - from[1]) * t];
  }
  const isHovering = (poly, now = Date.now()) => !!(poly.flyTo && poly.flyTo.orbit && now >= poly.flyTo.end);

  // The set whose mapping draws a fly right now: the trap's set once the fly
  // is inside that set's A–D (or has arrived and is hovering), else its own.
  function flySet(poly, now) {
    if (!poly.flyTo) return poly.setId;
    if (isHovering(poly, now)) return poly.flyTo.setId;
    const into = sets().find((s) => s.id === poly.flyTo.setId);
    return into && pointInPolygon(flyCenter(poly, now), into.refs) ? into.id : poly.setId;
  }

  function flyPose(poly, now) {
    const phase = seededRandom(poly.id)() * Math.PI * 2;
    const s = poly.size;
    const [cx, cy] = flyCenter(poly, now);
    const f = poly.flyTo;
    const flying = f && now > f.start && now < f.end;
    let heading = poly.heading;
    if (flying) {
      const from = f.from || poly.center;
      heading = Math.atan2(f.to[1] - from[1], f.to[0] - from[0]);
    } else if (isHovering(poly, now)) { // face along the orbit
      const [nx, ny] = flyCenter(poly, now + 80);
      heading = Math.atan2(ny - cy, nx - cx);
    }
    return {
      c: [
        cx + Math.sin(now / 170 + phase) * s * 0.05 + Math.sin(now / 53 + phase * 2) * s * 0.015,
        cy + Math.cos(now / 190 + phase * 1.3) * s * 0.05 + Math.cos(now / 61 + phase) * s * 0.015,
      ],
      heading: heading + Math.sin(now / 400 + phase) * 0.2,
      frame: Math.floor(now / 45 + phase * 3) % 2, // about 11 wing beats a second
    };
  }

  // The sprite's pixels as quads in true geometry: { pts, c, color, alpha }.
  function spritePixels(poly, pose) {
    const grid = FLY[pose.frame];
    const cols = grid[0].length, rows = grid.length;
    const px = poly.size / cols, e = px * 0.04; // a hair of overlap hides seams
    // Head is up (-y) in the grid; heading 0 means facing +x.
    const a = pose.heading + Math.PI / 2, cos = Math.cos(a), sin = Math.sin(a);
    const at = (x, y) => [pose.c[0] + x * cos - y * sin, pose.c[1] + x * sin + y * cos];
    const out = [];
    grid.forEach((line, row) => {
      for (let col = 0; col < cols; col++) {
        const ch = line[col];
        if (ch === '.') continue;
        const x0 = (col - cols / 2) * px - e, x1 = x0 + px + 2 * e;
        const y0 = (row - rows / 2) * px - e, y1 = y0 + px + 2 * e;
        out.push({
          pts: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)],
          c: at((x0 + x1) / 2, (y0 + y1) / 2),
          color: FLY_COLORS[ch],
          alpha: ch === 'W' || ch === 'w' ? WING_ALPHA : 1,
        });
      }
    });
    return out;
  }

  function drawFly(ctx, map, poly, fade, hit) {
    const pose = flyPose(poly, Date.now());
    // One path per colour, so a fly is a dozen fills rather than hundreds.
    const groups = new Map();
    for (const p of spritePixels(poly, pose)) {
      const key = p.color + p.alpha;
      if (!groups.has(key)) groups.set(key, { color: p.color, alpha: p.alpha, quads: [] });
      groups.get(key).quads.push(p.pts);
    }
    ctx.save();
    for (const g of groups.values()) {
      ctx.beginPath();
      for (const quad of g.quads) {
        const q = quad.map(map);
        if (q.some((p) => !p)) continue;
        q.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
      }
      ctx.globalAlpha = fade * g.alpha;
      ctx.fillStyle = g.color;
      ctx.fill();
    }
    if (hit) { // aimed at: a ring around it, flat on the surface
      const r = poly.size * 0.65;
      const ring = Array.from({ length: 32 }, (_, i) => {
        const a = (i / 32) * Math.PI * 2;
        return map([pose.c[0] + Math.cos(a) * r, pose.c[1] + Math.sin(a) * r]);
      });
      if (ring.every(Boolean)) {
        ctx.beginPath();
        ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.globalAlpha = fade * 0.8;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // Pieces of one explosion, in true geometry. A fly bursts into its own
  // sprite pixels. A polygon has each edge cut into short segments, and each
  // slice from the centre to a segment cut again into an inner triangle and
  // an outer quad.
  const bursts = new Map();
  function burstPieces(poly) {
    const key = `${poly.id}:${poly.explodedAt}`;
    if (bursts.has(key)) return bursts.get(key);
    const rnd = seededRandom(key);
    if (poly.sprite === 'fly') {
      const pose = flyPose(poly, poly.explodedAt);
      const pieces = spritePixels(poly, pose).map((p) => {
        let angle = Math.atan2(p.c[1] - pose.c[1], p.c[0] - pose.c[0]) + (rnd() - 0.5) * 0.8;
        return {
          pts: p.pts, c: p.c, color: p.color, alpha: p.alpha,
          dir: [Math.cos(angle), Math.sin(angle)],
          speed: poly.size * (0.6 + 1.8 * rnd()),
          spin: (rnd() - 0.5) * 10,
        };
      });
      const burst = { c0: pose.c, size: poly.size * 0.6, cell: poly.size / FLY[0][0].length, pieces };
      bursts.set(key, burst);
      return burst;
    }
    const c0 = centroid(poly.points);
    const xs = poly.points.map((p) => p[0]), ys = poly.points.map((p) => p[1]);
    const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 || 1;
    const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

    const rim = [];
    const K = 4;
    poly.points.forEach((a, i) => {
      const b = poly.points[(i + 1) % poly.points.length];
      for (let k = 0; k < K; k++) rim.push(lerp(a, b, (k + (k ? rnd() * 0.6 - 0.3 : 0)) / K));
    });

    const pieces = [];
    rim.forEach((a, i) => {
      const b = rim[(i + 1) % rim.length];
      const cut = 0.35 + 0.3 * rnd();
      const ia = lerp(c0, a, cut), ib = lerp(c0, b, cut);
      for (const pts of [[c0, ia, ib], [ia, a, b, ib]]) {
        const c = centroid(pts);
        let angle = Math.atan2(c[1] - c0[1], c[0] - c0[0]);
        if (Math.hypot(c[0] - c0[0], c[1] - c0[1]) < 1e-6) angle = rnd() * Math.PI * 2;
        angle += (rnd() - 0.5) * 0.6;
        pieces.push({
          pts, c,
          dir: [Math.cos(angle), Math.sin(angle)],
          speed: size * (0.8 + 1.4 * rnd()), // how far it flies
          spin: (rnd() - 0.5) * 8,           // radians over the burst
        });
      }
    });

    const burst = { c0, size, cell: size / 10, pieces };
    bursts.set(key, burst);
    if (bursts.size > 50) bursts.delete(bursts.keys().next().value);
    return burst;
  }

  // One frame of a squished fly; `t` runs 0..1. It is flattened where it was,
  // spread wide across its body, over a splat with a few drops, then fades.
  function drawSquish(ctx, map, poly, t) {
    const pose = flyPose(poly, poly.explodedAt);
    const rnd = seededRandom(`${poly.id}:${poly.explodedAt}`);
    const s = poly.size, [cx, cy] = pose.c;
    const grow = Math.min(1, t / 0.1);                 // the squash is quick
    const fade = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;    // then it lingers and fades
    const fill = (pts, color, alpha) => {
      const px = pts.map(map);
      if (px.some((p) => !p)) return;
      ctx.beginPath();
      px.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.fill();
    };
    const blob = (x, y, r, n) => Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2, k = r * (0.75 + 0.5 * rnd());
      return [x + Math.cos(a) * k, y + Math.sin(a) * k];
    });
    ctx.save();
    fill(blob(cx, cy, s * 0.42 * grow, 20), SQUISH_COLOR, 0.85 * fade);
    for (let i = 0; i < 7; i++) {
      const a = rnd() * Math.PI * 2, d = s * (0.45 + 0.3 * rnd()) * grow;
      fill(blob(cx + Math.cos(a) * d, cy + Math.sin(a) * d, s * (0.03 + 0.04 * rnd()), 8), SQUISH_COLOR, 0.85 * fade);
    }
    // The fly, flattened: spread across its body more than along it.
    const along = [Math.cos(pose.heading), Math.sin(pose.heading)];
    const across = [-along[1], along[0]];
    const ka = 1 + 0.15 * grow, kw = 1 + 0.6 * grow;
    const flat = ([x, y]) => {
      const dx = x - cx, dy = y - cy;
      const u = (dx * along[0] + dy * along[1]) * ka, w = (dx * across[0] + dy * across[1]) * kw;
      return [cx + u * along[0] + w * across[0], cy + u * along[1] + w * across[1]];
    };
    for (const p of spritePixels(poly, pose)) fill(p.pts.map(flat), p.color, p.alpha * fade * 0.9);
    ctx.restore();
  }
  const SQUISH_COLOR = '#b9c94a';

  // One frame of a polygon's burst; `t` runs 0..1.
  function drawBurst(ctx, map, poly, t) {
    const { c0, size, cell, pieces } = burstPieces(poly);
    const path = (pts) => {
      const px = pts.map(map);
      if (px.some((p) => !p)) return false;
      ctx.beginPath();
      px.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      return true;
    };
    ctx.save();

    // Flash of the whole shape. Not for a fly: its hit area stays where it
    // spawned, so a fly zapped at a trap would flash back at its old spot.
    if (poly.sprite !== 'fly' && t < 0.25 && path(poly.points)) {
      ctx.globalAlpha = 0.9 * (1 - t / 0.25);
      ctx.fillStyle = '#fff';
      ctx.fill();
    }

    // Shockwave: a ring of square pixels (the size of the fly's sprite
    // pixels) on a grid in true geometry, so it lies flat on the surface. It
    // grows and fades in a few steps rather than smoothly, for a pixel-art,
    // low-frame-rate look.
    const steps = 7, ts = Math.floor(t * steps) / steps;
    const r = size * (0.3 + 1.7 * ts);
    const half = cell / 2 + cell * 0.04; // a hair of overlap hides seams
    const n = Math.ceil(r / cell) + 1;
    ctx.beginPath();
    for (let i = -n; i <= n; i++) {
      for (let j = -n; j <= n; j++) {
        if (Math.abs(Math.hypot(i, j) * cell - r) > cell * 0.6) continue; // about one pixel thick
        const x = c0[0] + i * cell, y = c0[1] + j * cell;
        const q = [[x - half, y - half], [x + half, y - half], [x + half, y + half], [x - half, y + half]].map(map);
        if (q.some((p) => !p)) continue;
        q.forEach(([qx, qy], k) => (k ? ctx.lineTo(qx, qy) : ctx.moveTo(qx, qy)));
        ctx.closePath();
      }
    }
    ctx.globalAlpha = 0.8 * (1 - ts);
    ctx.fillStyle = '#fff';
    ctx.fill();

    // Pieces flying out, turning and shrinking as they fade.
    const ease = 1 - Math.pow(1 - t, 3);
    const scale = 1 - 0.6 * t;
    for (const piece of pieces) {
      const a = piece.spin * ease, cos = Math.cos(a), sin = Math.sin(a);
      const ox = piece.c[0] + piece.dir[0] * piece.speed * ease;
      const oy = piece.c[1] + piece.dir[1] * piece.speed * ease;
      const moved = piece.pts.map(([x, y]) => {
        const dx = (x - piece.c[0]) * scale, dy = (y - piece.c[1]) * scale;
        return [ox + dx * cos - dy * sin, oy + dx * sin + dy * cos];
      });
      if (!path(moved)) continue;
      ctx.globalAlpha = (piece.alpha ?? 1) * (1 - t * t);
      ctx.fillStyle = piece.color || poly.color;
      ctx.fill();
      if (piece.color) continue; // sprite pixels stay crisp, without outlines
      ctx.globalAlpha = 0.6 * (1 - t);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Ids of polygons containing at least one current detection. A pointer tag
  // highlights the polygon it is aimed at rather than the one it sits in.
  function hitIds() {
    const ids = new Set();
    for (const d of state.detections) {
      if (d.aim) { if (d.aim.hit) ids.add(d.aim.hit.polyId); } else polygonsAt(d).forEach((poly) => ids.add(poly.id));
    }
    return ids;
  }

  // ---- Pointer tags -----------------------------------------------------
  // A pointer tag casts a narrow beam from its top edge; the beam stops at the
  // first polygon edge it meets. Ported from prototype/pointer.js, with this
  // app's polygons as the targets. Distances are in true-geometry units.

  const BEAM = {
    beamDeg: 2,      // half-angle of the beam
    rays: 9,
    nearDist: 10,    // pulse fastest at this distance or closer
    farDist: 500,    // pulse slowest at this distance or further
    fastMs: 125,     // 8 pulses a second
    slowMs: 1000,    // 1 pulse a second
  };

  // Distance along the ray (o + t·d, |d| = 1) to the first edge of `poly`, or Infinity.
  function rayToEdge(o, d, poly) {
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, ay] = poly[j], [bx, by] = poly[i];
      const ex = bx - ax, ey = by - ay;
      const den = d[0] * ey - d[1] * ex;
      if (Math.abs(den) < 1e-9) continue; // parallel
      const qx = ax - o[0], qy = ay - o[1];
      const t = (qx * ey - qy * ex) / den, u = (qx * d[1] - qy * d[0]) / den;
      if (t > 1e-6 && u >= 0 && u <= 1 && t < best) best = t;
    }
    return best;
  }

  // The nearest polygon edge in the beam from `origin` along `heading`
  // (radians, true-geometry axes). From outside a polygon the beam enters it;
  // from inside it hits that polygon's own edge. Where two polygons share an
  // edge, entering the neighbour wins. `selfR` is the tag's half-size, so the
  // distance is measured from its front edge.
  // Returns { polyId, name, inside, dist, pt } or null.
  function castBeam(origin, heading, polygons, selfR = 0) {
    const half = (BEAM.beamDeg * Math.PI) / 180;
    const inside = polygons.map((p) => pointInPolygon(origin, p.points));
    let best = null;
    for (let i = 0; i < BEAM.rays; i++) {
      const a = heading - half + (2 * half * i) / (BEAM.rays - 1);
      const d = [Math.cos(a), Math.sin(a)];
      const off = Math.abs(a - heading);
      polygons.forEach((poly, k) => {
        const t = rayToEdge(origin, d, poly.points);
        if (t === Infinity) return;
        const rank = inside[k] ? 1 : 0;
        const better = !best || t < best.t - 0.5 ||
          (Math.abs(t - best.t) <= 0.5 && (rank < best.rank || (rank === best.rank && off < best.off)));
        if (better) best = { poly, inside: inside[k], t, a, rank, off };
      });
    }
    if (!best) return null;
    const name = best.poly.name || '(unnamed)';
    return {
      polyId: best.poly.id,
      name: best.inside ? `the edge of ${name}` : name,
      inside: best.inside,
      dist: Math.max(0, best.t - selfR),
      pt: [origin[0] + Math.cos(best.a) * best.t, origin[1] + Math.sin(best.a) * best.t],
    };
  }

  // Pulse period for a target `dist` away: faster the closer it is.
  function beamPeriodMs(dist) {
    const f = Math.min(1, Math.max(0, (dist - BEAM.nearDist) / (BEAM.farDist - BEAM.nearDist)));
    return BEAM.fastMs + (BEAM.slowMs - BEAM.fastMs) * f;
  }

  // Draw every pointer tag's beam through `map` (true geometry -> canvas
  // pixels). A beam that hits something pulses, faster the closer the target;
  // one that hits nothing is drawn dashed and steady.
  function drawBeams(ctx, map, { setId = null } = {}) {
    const now = performance.now();
    for (const d of state.detections) {
      if (!d.aim || (setId && d.setId !== setId)) continue;
      const { heading, hit } = d.aim;
      const from = map([d.x, d.y]);
      const to = map(hit ? hit.pt : [d.x + Math.cos(heading) * 300, d.y + Math.sin(heading) * 300]);
      if (!from || !to) continue;
      const phase = hit ? (now % beamPeriodMs(hit.dist)) / beamPeriodMs(hit.dist) : 0;
      const pulse = hit ? Math.exp(-phase * 5) : 0; // sharp flash, then fade
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = '#ffd23f';
      ctx.lineCap = 'round';
      ctx.globalAlpha = hit ? 0.4 + 0.6 * pulse : 0.5;
      ctx.lineWidth = hit ? 3 + 3 * pulse : 2;
      ctx.setLineDash(hit ? [] : [8, 8]);
      ctx.beginPath();
      ctx.moveTo(...from);
      ctx.lineTo(...to);
      ctx.stroke();
      ctx.setLineDash([]);
      if (hit) {
        ctx.beginPath();
        ctx.arc(...to, 6, 0, Math.PI * 2);
        ctx.fill();
        if (d.aim.charge > 0) { // filling up towards blowing the target up
          ctx.globalAlpha = 1;
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(...to, 18, -Math.PI / 2, -Math.PI / 2 + d.aim.charge * Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = '#ffd23f';
        }
        ctx.globalAlpha = 1 - phase; // a ring spreading out from the hit point
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(...to, 6 + 22 * phase, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // Pages that only redraw when something changes need redrawing every frame
  // while a beam is pulsing, a polygon is exploding or a fly is buzzing.
  // Call after each update.
  let animating = false;
  const moving = () => state.detections.some((d) => d.aim)
    || state.geometry.polygons.some((p) => isGone(p) || p.sprite)
    || (state.round.running && !state.round.waiting && state.geometry.polygons.some((p) => p.widget)) // the clock ticks
    || (state.detections.some((d) => d.source === 'bright') && state.geometry.polygons.some((p) => p.widget === 'start'));
  function animate(render) {
    if (animating || !moving()) return;
    animating = true;
    const step = () => {
      render();
      if (moving()) requestAnimationFrame(step);
      else { animating = false; render(); } // one last frame with everything settled
    };
    requestAnimationFrame(step);
  }

  // One line of text per detection, for the sidebars.
  function describeDetections() {
    if (!state.detections.length) return '—';
    return state.detections.map((d) => {
      const set = sets().find((s) => s.id === d.setId);
      if (d.aim) {
        const { hit } = d.aim;
        return `cam ${d.view} ${d.name} · ${set ? set.name : '?'}: `
          + (hit ? `aimed at ${hit.name}, ${Math.round(hit.dist)} away` : 'aimed at nothing');
      }
      const inside = polygonsAt(d).map((p) => p.name || '(unnamed)');
      return `cam ${d.view} ${d.source} · ${set ? set.name : '?'}: (${Math.round(d.x)}, ${Math.round(d.y)})`
        + (inside.length ? `\n  in ${inside.join(', ')}` : '');
    }).join('\n');
  }

  // Find a handle under (x, y) across all sets, preferring the active set.
  // `pointsOf(set)` returns that set's four handles in canvas pixels.
  function pickHandle(pointsOf, x, y, radius = 14) {
    const order = [activeSet(), ...sets().filter((s) => s !== activeSet())];
    for (const set of order) {
      const index = pick(pointsOf(set), x, y, radius);
      if (index >= 0) return { set, index };
    }
    return null;
  }

  // Index of the first point within `radius` of (x, y), or -1.
  function pick(points, x, y, radius = 12) {
    for (let i = 0; i < points.length; i++) {
      if (points[i] && Math.hypot(points[i][0] - x, points[i][1] - y) <= radius) return i;
    }
    return -1;
  }

  // ---- Canvas helpers ---------------------------------------------------

  // Match the canvas backing store to its CSS size; returns CSS-pixel size.
  function fitCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  // ---- Timer and scoreboard ---------------------------------------------
  // Drawn in a 3×5 pixel font, each pixel a quad in true geometry, so the
  // text warps onto the surface like the flies do and matches their look.
  const FONT = {
    0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111',
    4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001001001001',
    8: '111101111101111', 9: '111101111001111', ':': '000010000010000', '!': '010010010000010',
    '-': '000000111000000', A: '010101111101101', B: '110101110101110', C: '011100100100011',
    E: '111100110100111', I: '111010010010111', M: '101111111101101', N: '110101101101101',
    O: '010101101101010', P: '110101110100100', R: '110101110101101', S: '011100010001110',
    T: '111010010010010', U: '101101101101111', W: '101101111111101',
    D: '110101101101110', G: '011100101101011', H: '101101111101101', L: '100100100100111',
    Y: '101101010010010', '#': '111111111111111',
  };

  const clock = (ms) => {
    const t = Math.ceil(ms / 1000);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };

  // The lines a widget shows: { text, scale (in font pixels), color }.
  function widgetLines(poly) {
    const r = state.round, dim = poly.color;
    if (poly.widget === 'timer') {
      const left = roundMsLeft();
      const ended = !r.running && r.endsAt; // finished, not yet restarted
      return [
        { text: ended ? 'TIME UP' : r.waiting ? 'READY' : 'TIME', scale: 1, color: dim },
        // The last ten seconds flash.
        { text: clock(ended ? 0 : left), scale: 2, color: r.running && left < 10000 && Math.floor(left / 500) % 2 ? dim : '#fff' },
      ];
    }
    if (poly.widget === 'start') {
      if (r.running) return [{ text: 'GO!', scale: 2, color: dim }];
      const n = Math.round(startCharge(poly) * 8); // fills while the laser is on it
      return [
        { text: 'START', scale: 2, color: '#fff' },
        { text: '#'.repeat(n) + '-'.repeat(8 - n), scale: 1, color: dim },
      ];
    }
    return [
      { text: r.newBest && !r.running ? 'NEW BEST!' : 'SCORE', scale: 1, color: dim },
      { text: String(r.score), scale: 2, color: '#fff' },
      { text: `BEST ${r.best}`, scale: 1, color: dim },
    ];
  }

  function drawWidget(ctx, map, poly, selected) {
    const pts = poly.points.map(map);
    if (pts.length !== 4 || pts.some((p) => !p)) return;
    ctx.save();
    // A dark panel (black is no light on a projector) with an outline.
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.globalAlpha = selected ? 1 : 0.5;
    ctx.lineWidth = selected ? 3 : 1.5;
    ctx.strokeStyle = poly.color;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Lay the lines out on one grid of font pixels, centred, as big as fits.
    const lines = widgetLines(poly);
    const gap = 2; // font pixels between lines
    const cols = Math.max(...lines.map((l) => (l.text.length * 4 - 1) * l.scale));
    const rows = lines.reduce((n, l) => n + 5 * l.scale, 0) + gap * (lines.length - 1);
    const [a, b, c, d] = poly.points; // top-left, top-right, bottom-right, bottom-left
    const W = Math.hypot(b[0] - a[0], b[1] - a[1]), H = Math.hypot(d[0] - a[0], d[1] - a[1]);
    const cell = Math.min((W * 0.86) / cols, (H * 0.8) / rows);
    const du = cell / W, dv = cell / H;
    const u0 = (1 - cols * du) / 2;
    // Any point of the rectangle by its 0..1 coordinates (bilinear, so a
    // rectangle whose corners were dragged out of square still works).
    const at = (u, v) => [
      (1 - v) * ((1 - u) * a[0] + u * b[0]) + v * ((1 - u) * d[0] + u * c[0]),
      (1 - v) * ((1 - u) * a[1] + u * b[1]) + v * ((1 - u) * d[1] + u * c[1]),
    ];
    const e = 0.04; // a hair of overlap hides seams
    let row = (1 - rows * dv) / 2 / dv; // top of the text, in font pixels
    for (const line of lines) {
      const k = line.scale;
      const width = (line.text.length * 4 - 1) * k;
      const col0 = u0 / du + (cols - width) / 2;
      ctx.beginPath();
      [...line.text].forEach((ch, i) => {
        const glyph = FONT[ch.toUpperCase()];
        if (!glyph) return;
        for (let gy = 0; gy < 5; gy++) {
          for (let gx = 0; gx < 3; gx++) {
            if (glyph[gy * 3 + gx] !== '1') continue;
            const x0 = (col0 + (i * 4 + gx) * k - e) * du, x1 = x0 + (k + 2 * e) * du;
            const y0 = (row + gy * k - e) * dv, y1 = y0 + (k + 2 * e) * dv;
            const q = [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)].map(map);
            if (q.some((p) => !p)) continue;
            q.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
            ctx.closePath();
          }
        }
      });
      ctx.fillStyle = line.color;
      ctx.fill();
      row += 5 * k + gap;
    }
    ctx.restore();
  }

  // Draw polygons through `map` (true geometry -> canvas pixels). Pass
  // `setId` to draw only one mapping set's polygons.
  // Straight lines stay straight under a homography, so mapping the vertices
  // is an exact warp of the shape.
  // With `geometry.hideTraps`, traps still work but aren't drawn; pass
  // `showHidden` (editing pages) to draw them as a faint dashed outline.
  function drawPolygons(ctx, map, opts = {}) {
    const { fillAlpha = 0.35, selectedId = null, labels = true, setId = null, showHidden = false } = opts;
    const hits = hitIds();
    const hiddenSets = new Set(state.geometry.hideTraps ? sets().filter((s) => s.trap).map((s) => s.id) : []);
    for (const poly of state.geometry.polygons) {
      if (setId && (poly.sprite === 'fly' ? flySet(poly, Date.now()) : poly.setId) !== setId) continue;
      if (poly.widget) { drawWidget(ctx, map, poly, poly.id === selectedId); continue; }

      if (!poly.game && hiddenSets.has(poly.setId)) {
        if (!showHidden && poly.id !== selectedId) continue;
        const pts = poly.points.map(map);
        if (pts.some((p) => !p)) continue;
        ctx.save();
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.setLineDash([6, 6]);
        ctx.globalAlpha = poly.id === selectedId ? 0.9 : 0.4;
        ctx.lineWidth = poly.id === selectedId ? 3 : 1.5;
        ctx.strokeStyle = poly.color;
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Blown up by a pointer: burst, then away, then fading back in.
      const age = explodeAge(poly);
      if (age >= 0 && age < EXPLODE.burstMs) {
        (poly.squished ? drawSquish : drawBurst)(ctx, map, poly, age / EXPLODE.burstMs);
        continue;
      }
      if (age >= 0 && age < EXPLODE.burstMs + EXPLODE.goneMs) continue;
      const fade = age >= 0 ? Math.min(1, (age - EXPLODE.burstMs - EXPLODE.goneMs) / EXPLODE.fadeMs) : 1;
      if (poly.sprite === 'fly') { drawFly(ctx, map, poly, fade, hits.has(poly.id)); continue; }

      const pts = poly.points.map(map);
      if (pts.some((p) => !p)) continue;
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      // A polygon switched on (by a fingertip) is drawn solid; one with a
      // detection inside it is brightened and outlined in white.
      const hit = hits.has(poly.id);
      ctx.globalAlpha = fade * (poly.on ? 1 : hit ? Math.min(1, fillAlpha + 0.25) : fillAlpha);
      ctx.fillStyle = poly.color;
      ctx.fill();
      ctx.globalAlpha = fade;
      ctx.lineWidth = poly.id === selectedId || hit ? 4 : 2;
      ctx.strokeStyle = hit ? '#fff' : poly.color;
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (labels && poly.name && fade === 1) {
        const c = map(centroid(poly.points));
        if (c) drawLabel(ctx, poly.name, c[0], c[1]);
      }
    }
  }

  // Draw the true-geometry grid through homography H (true geometry -> canvas
  // pixels) as an unbounded plane: lines are generated for whatever part of
  // the plane is visible inside `rect` {x, y, w, h}, wherever the mapping set
  // sits in the true geometry. `refs` are the set's reference points.
  function drawGrid(ctx, H, rect, refs, spacing = 100) {
    const inverse = invertHomography(H);
    if (!inverse) return;

    // Never generate lines further than this from the reference points, so
    // a view that looks towards the plane's horizon stays cheap to draw.
    const xs = refs.map((p) => p[0]), ys = refs.map((p) => p[1]);
    const reach = 10 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), spacing);
    let x0 = Math.min(...xs) - reach, x1 = Math.max(...xs) + reach;
    let y0 = Math.min(...ys) - reach, y1 = Math.max(...ys) + reach;

    // The part of the plane seen through `rect`. If a corner looks past the
    // horizon the visible part is unbounded, and the limit above applies.
    const corners = [[rect.x, rect.y], [rect.x + rect.w, rect.y], [rect.x + rect.w, rect.y + rect.h], [rect.x, rect.y + rect.h]]
      .map((p) => applyHomography(inverse, p));
    if (corners.every(Boolean)) {
      x0 = Math.max(x0, Math.min(...corners.map((p) => p[0])));
      x1 = Math.min(x1, Math.max(...corners.map((p) => p[0])));
      y0 = Math.max(y0, Math.min(...corners.map((p) => p[1])));
      y1 = Math.min(y1, Math.max(...corners.map((p) => p[1])));
    }
    if (x0 >= x1 || y0 >= y1) return;

    let step = spacing;
    while ((x1 - x0) / step > 300 || (y1 - y0) / step > 300) step *= 2;

    // Clip each line to the visible side of the horizon (w > 0) before
    // projecting it; the canvas clips the rest.
    const w = ([x, y]) => H[6] * x + H[7] * y + H[8];
    const near = 0.02 * Math.abs(w(refs[0]));
    const project = ([x, y]) => {
      const k = w([x, y]);
      return [(H[0] * x + H[1] * y + H[2]) / k, (H[3] * x + H[4] * y + H[5]) / k];
    };
    const line = (a, b) => {
      const wa = w(a), wb = w(b);
      if (wa < near && wb < near) return;
      const cut = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (wa < near) a = cut((near - wa) / (wb - wa));
      else if (wb < near) b = cut((near - wa) / (wb - wa));
      ctx.moveTo(...project(a));
      ctx.lineTo(...project(b));
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    ctx.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) line([x, y0], [x, y1]);
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) line([x0, y], [x1, y]);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  function drawLabel(ctx, text, x, y, color = '#fff', align = 'center') {
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  // A draggable/reference marker: ring with a centre dot and a letter.
  function drawHandle(ctx, x, y, label, color = '#ffe14d') {
    ctx.beginPath();
    ctx.arc(x, y, 10, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 2, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    drawLabel(ctx, label, x + 12, y - 15, color, 'left');
  }

  // A mapping set's four handles joined by a dashed outline. Inactive sets
  // are dimmed; handle A also carries the set's name.
  function drawQuad(ctx, pts, set) {
    ctx.save();
    ctx.globalAlpha = set === activeSet() ? 1 : 0.4;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = set.color;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    pts.forEach(([x, y], i) => drawHandle(ctx, x, y, i ? REF_LABELS[i] : `A · ${set.name}`, set.color));
    ctx.restore();
  }

  // Fill a <select> with the mapping sets and keep it on `value`.
  function fillSetSelect(select, value) {
    select.innerHTML = '';
    for (const set of sets()) select.add(new Option(set.name, set.id));
    select.value = value;
  }

  // Crosshair for a detected point.
  // `progress` (0..1, optional) draws a ring filling up towards a touch toggle.
  // A detected point (laser, fingertip, mouse...) is marked with a pixel-art
  // fly swatter, its mesh head centred on the point. Drawn in screen pixels,
  // like a cursor. F frame, M mesh, H handle, G grip.
  const SWATTER = [
    '.FFFFFFFFF.',
    'FMMMMMMMMMF',
    'FM.M.M.M.MF',
    'FMMMMMMMMMF',
    'FM.M.M.M.MF',
    'FMMMMMMMMMF',
    'FM.M.M.M.MF',
    'FMMMMMMMMMF',
    'FM.M.M.M.MF',
    'FMMMMMMMMMF',
    '.FFFFFFFFF.',
    '....FFF....',
    '.....H.....',
    '.....H.....',
    '.....H.....',
    '.....H.....',
    '.....H.....',
    '.....H.....',
    '....GGG....',
    '....GGG....',
    '....GGG....',
  ];
  const SWATTER_COLORS = { F: '#ffffff', M: '#ff5a5f', H: '#d6dae2', G: '#ffd23f' };
  // On a projector, a laser point's swatter is drawn in blues instead: just
  // as visible on the wall, but neither very bright nor red, so the cameras
  // (which look for the brightest or reddest spot) never take the projected
  // swatter for the laser and hold it in place.
  const SWATTER_COOL = { F: '#3d7bff', M: '#1f4fbf', H: '#5a78b0', G: '#2f8fd0' };
  const SWATTER_PX = 3; // screen pixels per sprite pixel

  // `cool` draws it in blues (projectors, laser points: see SWATTER_COOL).
  function drawDetection(ctx, x, y, progress = 0, cool = false) {
    const colors = cool ? SWATTER_COOL : SWATTER_COLORS;
    const px = SWATTER_PX;
    const x0 = Math.round(x - (SWATTER[0].length / 2) * px), y0 = Math.round(y - 5.5 * px); // head centre on the point
    ctx.save();
    // A dark edge first, so it shows on bright video too.
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = '#000';
    SWATTER.forEach((line, r) => [...line].forEach((ch, c) => {
      if (ch !== '.') ctx.fillRect(x0 + c * px - 1, y0 + r * px - 1, px + 2, px + 2);
    }));
    ctx.globalAlpha = 1;
    SWATTER.forEach((line, r) => [...line].forEach((ch, c) => {
      if (ch === '.') return;
      ctx.fillStyle = colors[ch];
      ctx.fillRect(x0 + c * px, y0 + r * px, px, px);
    }));
    if (progress > 0) { // a fingertip working towards a toggle
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(x, y, 26, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  return {
    WORLD, REF_LABELS, PALETTE, state,
    init, publish, uid, defaultRefs,
    sets, activeSet, setActive, addSet, gameOn, toggleGame, addFly, addTrap, refreshGameButtons,
    roundMsLeft, startRound, stopRound, finishRound, startClock, addWidget, startCharge, startUsed,
    openView, renderSetToggles, bindViewControls, publishDetections,
    polygonsAt, describeDetections, pickHandle, drawQuad, drawGrid, fillSetSelect,
    solveHomography, invertHomography, applyHomography,
    pointInPolygon, centroid, hitIds, pick, castBeam, EXPLODE, isGone, flyCenter, isHovering, orbitAt, orbitRadius, orbitTime, roamCenter,
    fitCanvas, drawPolygons, drawLabel, drawHandle, drawDetection, drawBeams, animate,
  };
})();
