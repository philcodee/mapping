// Page 2: projector output. Each mapping set has one homography from the
// true geometry onto the projector's pixels, defined by where that set's
// reference points A–D should appear on screen (its four draggable handles).
// A polygon is warped by the homography of the set it belongs to, so
// different sets can land on different surfaces.
//
// Drawing here goes the other way: a corner clicked on the projector is sent
// through the inverse of the active set's homography and stored in true
// geometry, so it reappears exactly where it was clicked.
//
// This tab is one projector "view" (?view=N). Each view keeps its own handles
// and its own choice of which mapping sets it shows, so several projectors
// can run side by side in separate tabs.
//
// The fruit fly game (Game T, Add fly A) runs in game.js; this page draws
// the charge rings when it is the page hosting the game.

(() => {
  const { state } = PM;
  const canvas = document.getElementById('canvas');
  const setsEl = document.getElementById('sets');
  const view = PM.openView('projector');

  let showGrid = true;
  let clean = false;   // true = output only: no handles, no controls
  let size = { w: 1, h: 1 };

  const quadPx = (set) => view.quad(set).map(([x, y]) => [x * size.w, y * size.h]);
  const handlesPx = (set) => (view.visible(set) ? quadPx(set) : []); // hidden sets can't be grabbed
  const homography = (set) => PM.solveHomography(set.refs, quadPx(set)); // true geometry -> pixels

  const editor = PM.createEditor({
    canvas,
    toScreen: (set, p) => PM.applyHomography(homography(set), p),
    toWorld: (set, x, y) => PM.applyHomography(PM.invertHomography(homography(set)), [x, y]),
    handlesOf: handlesPx,
    moveHandle(set, index, x, y) {
      view.quad(set)[index] = [x / size.w, y / size.h];
      view.save();
    },
    render,
    enabled: () => !clean,
    visible: view.visible,
    onRefresh() { refreshSets(); refreshGameButtons(); },
  });

  function refreshSets() {
    PM.renderSetToggles(setsEl, view, {
      onToggle() { editor.refresh(); render(); },
      onActivate: (set) => editor.activate(set.id),
    });
  }

  function render() {
    const { ctx, w, h } = PM.fitCanvas(canvas);
    size = { w, h };
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    const shown = view.visibleSets();
    for (const set of shown) renderSet(ctx, set, w, h);
    if (!clean) {
      editor.drawOverlay(ctx);
      // Active set last so its handles sit on top.
      const active = PM.activeSet();
      for (const set of [...shown.filter((s) => s !== active), ...shown.filter((s) => s === active)]) PM.drawQuad(ctx, quadPx(set), set);
    }
  }

  function renderSet(ctx, set, w, h) {
    // True geometry -> projector pixels, for this set
    const H = homography(set);
    const map = (p) => PM.applyHomography(H, p);

    if (H && showGrid && set === PM.activeSet()) PM.drawGrid(ctx, H, { x: 0, y: 0, w, h }, set.refs);

    if (H) {
      PM.drawPolygons(ctx, map, { fillAlpha: 0.55, setId: set.id, selectedId: clean ? null : editor.selectedId });
      if (PM.game.hosting) drawCharges(ctx, map, set);
      PM.drawBeams(ctx, map, { setId: set.id });
      for (const d of state.detections) {
        const p = !d.aim && d.setId === set.id && map([d.x, d.y]); // a tag needs no crosshair on itself
        if (p) PM.drawDetection(ctx, ...p, d.progress, d.source === 'bright'); // blue for the laser: see SWATTER_COOL
      }
    } else if (set === PM.activeSet()) {
      PM.drawLabel(ctx, `${set.name}: reference points are degenerate — move a corner.`, w / 2, h / 2, '#ff6b6b');
    }
  }

  // ---- Game ---------------------------------------------------------------
  // The game itself runs in game.js, on whichever page is visible.

  PM.game.onStep(render);
  const { charges, waiting, targets } = PM.game;

  function refreshGameButtons() {
    PM.refreshGameButtons(document.getElementById('game'), document.getElementById('addFly'));
  }

  // Charge rings, and a hint on two-pointer targets with only one pointer.
  function drawCharges(ctx, map, set) {
    for (const t of targets(set.id)) {
      if (t.explodedAt || t.flyTo) continue;
      const c = map(PM.centroid(t.points));
      if (!c) continue;
      const charge = charges.get(t.id) || 0;
      if (charge > 0) {
        ctx.save();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(c[0], c[1], 26, -Math.PI / 2, -Math.PI / 2 + charge * Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (waiting.has(t.id)) {
        ctx.save();
        ctx.globalAlpha = 0.55 + 0.45 * Math.sin(performance.now() / 150);
        PM.drawLabel(ctx, 'Needs 2 players', c[0], c[1] + 40);
        ctx.restore();
      }
    }
  }

  // ---- Controls ---------------------------------------------------------

  const actions = {
    game() { PM.toggleGame(); charges.clear(); editor.changed(); },
    addFly() { PM.addFly(); editor.changed(); },
    addTrap() { if (PM.addTrap()) editor.changed(); }, // no trap set: nothing to do
    hideTraps() {
      const g = PM.state.geometry;
      if (g.hideTraps) delete g.hideTraps; else g.hideTraps = true;
      editor.changed();
    },
    fullscreen() {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen();
    },
    grid() { showGrid = !showGrid; render(); },
    reset() { view.resetQuad(PM.activeSet()); render(); },
    hide() {
      clean = !clean;
      document.body.classList.toggle('clean', clean);
      render();
    },
  };

  for (const id of Object.keys(actions)) document.getElementById(id).onclick = actions[id];

  PM.bindViewControls(view, 'Projector', document.getElementById('view'), document.getElementById('new-view'));

  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input[type="text"], select')) return;
    const action = { f: 'fullscreen', g: 'grid', r: 'reset', h: 'hide', t: 'game', a: 'addFly', p: 'addTrap', v: 'hideTraps' }[e.key.toLowerCase()];
    if (action) actions[action]();
  });

  PM.init((topic, key) => {
    editor.sync(topic);
    if (topic === 'projector' && key === view.id) editor.refresh(); // a mirroring tab changed this view
    render();
    PM.animate(render); // pulsing pointer beams and explosions
  }, view.save);
  // Older versions kept the game in the view.
  for (const k of ['game', 'gameSet', 'gameCounts']) delete view.data()[k];
  window.addEventListener('resize', render);
  render();
})();
