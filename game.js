// The fruit fly game, shared by every page. Exactly one open page "hosts"
// it: spawns flies, decides when they blow up, sends them to traps, removes
// them and spawns new ones, publishing the geometry as it goes. Any page can
// host, but only while it is visible: browsers pause background tabs, so a
// page gives up hosting when it is hidden and the next visible page takes
// over (a browser lock picks one).
//
// Each set keeps `set.flies` flies in its A–D area (see the game controls
// in shared.js). A fly needs a pointer beam held on it for `holdMs` by
// `need` pointers at once: 1, or 2 for a big fly; with too few its charge
// drains. A fingertip squishes a fly straight away (camera.js). Shapes in a
// trap set are traps: every fly flies to one of them and hovers round it,
// where only a laser pointer (brightest-spot detection) can zap it.

(() => {
  const { state } = PM;

  const GAME = {
    twoPlayerChance: 0.35,  // share of targets that need two pointers
    holds: [1000, 2000, 3000], // possible hold times, ms
    drainMs: 400,           // a full charge drains in this long without enough pointers
    respawnMs: 800,         // pause after a target goes before the next appears
    trapSpeed: 300,         // how fast flies fly to a trap, true-geometry units a second
    trapDelayMs: [300, 1100], // a fly sets off for a trap after a random wait in this range
    lingerMs: [500, 6000],  // but first stays on its own surface for a random while in this range
    hoverRadius: [0.9, 1.3], // flies circle a trap at this many times its radius (plus half a fly)
    zapReach: 1.5,          // a laser spot this many fly lengths from a fly zaps it
    laserHoldMs: 80,        // once it has stayed on the fly this long (a stray flash doesn't count)
    laserGapMs: 250,        // a gap in the laser this short (a missed camera frame) doesn't restart the hold
    streamMs: 1500,         // while there is a trap, an extra fly appears on a wall this often
    swarmMax: 40,           // until this many flies are alive in all
    fly: 0.12,              // fly size, as a share of the A–D area's shorter side
    bigFly: 0.2,            // the big flies that need two players
    buzzVoices: 8,          // most buzzes the Fly buzz count allows (each is a few audio nodes)
  };
  const charges = new Map(); // target id -> 0..1
  const waiting = new Set(); // two-pointer targets with only one pointer on them
  const nextSpawnAt = new Map(); // set id -> earliest time for its next fly
  let lastStep = 0, hosting = false, onStep = () => {};
  let nextStreamAt = 0; // when the next extra fly joins a trap's swarm
  const leaveAt = new Map(); // fly id -> Date.now() time it leaves its surface for the trap

  // How flies move while hovering at a trap, adjusted on the camera page
  // (Trap swarm). Saved in localStorage like the sound settings below. Each
  // new orbit gets a copy (`orbit.cfg`), so every page draws the same motion
  // from the published geometry; when the settings change, the hosting page
  // restarts the flies already hovering from where they are (see rebase).
  const SWARM_DEFAULTS = {
    speed: 1.5,      // base speed round the trap, fly lengths a second
    speedVar: 0.6,   // how much the speed changes from stretch to stretch, 0..1
    changeSec: 1.2,  // a fly changes speed/direction about this often, seconds
    reverse: 0.3,    // chance of turning back at each change, 0..1
    darts: 0.15,     // chance of a sudden dash at each change, 0..1
    dartBoost: 3.5,  // how much faster a dash is
    radiusVar: 0.35, // how far in and out from the trap it wanders, share of the radius
    jitter: 0.3,     // fast buzzing shake, in half fly lengths
    roam: 0.35,      // how far the circled point drifts over the trap's surface, 0 (stays on the trap) .. 1 (anywhere)
    roamSec: 4,      // it heads somewhere new about this often, seconds
  };
  const SWARM_PRESETS = {
    'Lazy circles': { speed: 1.2, speedVar: 0.1, changeSec: 3, reverse: 0, darts: 0, radiusVar: 0.15, jitter: 0.05, roam: 0 },
    'Buzzing':      {},
    'Erratic':      { speed: 1.8, speedVar: 0.9, changeSec: 0.6, reverse: 0.45, darts: 0.25, dartBoost: 4, radiusVar: 0.5, jitter: 0.45, roam: 0.5, roamSec: 3 },
    'Frantic':      { speed: 3, speedVar: 1, changeSec: 0.35, reverse: 0.5, darts: 0.35, dartBoost: 5, radiusVar: 0.6, jitter: 0.7, roam: 0.6, roamSec: 1.5 },
    'Dart & pause': { speed: 0.6, speedVar: 0.8, changeSec: 0.9, reverse: 0.4, darts: 0.4, dartBoost: 8, radiusVar: 0.4, jitter: 0.15, roam: 0.6, roamSec: 2.5 },
    'Drunk':        { speed: 1, speedVar: 0.7, changeSec: 2, reverse: 0.35, darts: 0.05, dartBoost: 2.5, radiusVar: 0.7, jitter: 0.6, roam: 0.7, roamSec: 5 },
    'Roaming':      { speed: 1.4, speedVar: 0.6, changeSec: 1.2, reverse: 0.3, darts: 0.2, radiusVar: 0.8, jitter: 0.3, roam: 1, roamSec: 3.5 },
  };
  const SWARM_KEY = 'pm:swarm';
  const swarm = { ...SWARM_DEFAULTS };
  const loadSwarm = () => {
    try { Object.assign(swarm, SWARM_DEFAULTS, JSON.parse(localStorage.getItem(SWARM_KEY)) || {}); } catch (err) { /* keep */ }
  };
  loadSwarm();
  window.addEventListener('storage', (e) => { if (e.key === SWARM_KEY) { loadSwarm(); scheduleRebase(); } });

  // Give every fly at (or on its way to) a trap the current swarm settings.
  // A hovering fly starts a fresh pattern from exactly where it is, heading
  // the way it was going, so nothing jumps. Only the hosting page does this.
  // Dragging a slider changes the settings many times a second: rebase once
  // it settles.
  let rebaseTimer = 0;
  const scheduleRebase = () => { clearTimeout(rebaseTimer); rebaseTimer = setTimeout(rebase, 150); };
  function rebase() {
    if (!hosting) return;
    const now = Date.now();
    let changed = false;
    for (const t of targets()) {
      const o = t.flyTo && t.flyTo.orbit;
      if (!o || t.explodedAt) continue;
      const fresh = {
        ...o, cfg: { ...swarm }, size: o.size || t.size, seed: (Math.random() * 2 ** 31) | 0,
        area: o.area || trapArea(t.flyTo.setId),
      };
      if (PM.isHovering(t, now)) {
        const p = PM.flyCenter(t, now), q = PM.flyCenter(t, now + 30);
        // Carry on circling the point it was circling, wherever that had roamed to.
        const m = o.cfg ? PM.roamCenter(o, PM.orbitTime(t.flyTo, now)) : o.c;
        fresh.c0 = m;
        const ang = (pt) => Math.atan2(pt[1] - m[1], pt[0] - m[0]);
        let turn = ang(q) - ang(p);
        if (turn > Math.PI) turn -= 2 * Math.PI;
        if (turn < -Math.PI) turn += 2 * Math.PI;
        fresh.a0 = ang(p);
        fresh.dir0 = turn < 0 ? -1 : 1;
        fresh.t0 = now;
        fresh.rf0 = Math.max(0.2, Math.min(2, Math.hypot(p[0] - m[0], p[1] - m[1]) / PM.orbitRadius(fresh)));
      }
      t.flyTo.orbit = fresh;
      changed = true;
    }
    if (changed) PM.publish('geometry');
  }

  // A soft "pfft" when a fly bursts: a short puff of filtered noise, made on
  // the spot with Web Audio (no sound file). Only the hosting page plays it,
  // so it is heard once however many pages are open. Browsers keep audio
  // muted until the page has been clicked or a key pressed, so the context
  // is resumed on the first such gesture.
  //
  // Its settings are adjusted on the camera page and saved in localStorage;
  // other tabs (whichever is hosting) pick changes up from the storage event.
  const SOUND_DEFAULTS = {
    on: true,
    volume: 0.5,     // peak loudness, 0..1
    lengthMs: 300,   // how long the puff lasts
    attackMs: 8,     // how soft the "p" onset is (longer = softer)
    bright: 1800,    // filter cutoff at the start, Hz: higher is hissier
    muffle: 250,     // filter cutoff at the end, Hz: lower is duller
    pitch: 1,        // noise playback rate: lower is deeper
    vary: 0.2,       // random pitch variation between puffs, 0..1
    q: 0.7,          // filter resonance: high makes the sweep wet and vowel-like ("squish")
    thump: 0,        // a low dropping thud under the noise, 0..1 of the volume ("splat")
  };
  // Starting points for the camera page's preset picker.
  const SOUND_PRESETS = {
    'Soft puff': {},
    'Squish':    { lengthMs: 260, attackMs: 14, bright: 1400, muffle: 280, q: 7, pitch: 0.9, vary: 0.3 },
    'Squelch':   { lengthMs: 380, attackMs: 20, bright: 350, muffle: 1600, q: 12, pitch: 0.7, vary: 0.35, thump: 0.25 },
    'Splat':     { lengthMs: 220, attackMs: 2, bright: 3200, muffle: 180, q: 2.5, pitch: 0.85, thump: 0.7 },
    'Grape pop': { lengthMs: 90, attackMs: 1, bright: 5000, muffle: 700, q: 5, pitch: 1.3, vary: 0.25, thump: 0.35 },
    'Jelly':     { lengthMs: 650, attackMs: 45, bright: 900, muffle: 140, q: 16, pitch: 0.5, vary: 0.2, thump: 0.15 },
    'Slime':     { lengthMs: 500, attackMs: 30, bright: 250, muffle: 900, q: 18, pitch: 0.4, vary: 0.4, volume: 0.6 },
    'Mushy':     { lengthMs: 320, attackMs: 25, bright: 700, muffle: 120, q: 4, pitch: 0.6, vary: 0.3, thump: 0.45 },
  };
  const SOUND_KEY = 'pm:sound';
  const sound = { ...SOUND_DEFAULTS };
  const loadSound = () => {
    try { Object.assign(sound, SOUND_DEFAULTS, JSON.parse(localStorage.getItem(SOUND_KEY)) || {}); } catch (err) { /* keep */ }
  };
  loadSound();
  window.addEventListener('storage', (e) => { if (e.key === SOUND_KEY) loadSound(); });

  // One audio context for the puff and the buzz, made on first use.
  let audio = null, noise = null;
  function ensureAudio() {
    if (audio) return audio;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audio = new AC();
    noise = audio.createBuffer(1, Math.floor(audio.sampleRate * 2), audio.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    setInterval(buzzStep, 50); // the buzz's behaviour runs about 20 times a second
    return audio;
  }
  function puff(force) {
    if (!ensureAudio()) return;
    if (!force && !sound.on) return;
    if (audio.state !== 'running') {
      // A test click is itself the gesture that unlocks audio: play once it has.
      if (force) audio.resume().then(() => puff(true));
      return;
    }
    const s = sound;
    const t = audio.currentTime;
    const len = Math.max(0.03, s.lengthMs / 1000);
    const attack = Math.min(len * 0.5, Math.max(0.001, s.attackMs / 1000));
    const src = audio.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    src.playbackRate.value = Math.max(0.1, s.pitch * (1 + (Math.random() * 2 - 1) * s.vary * 0.5)); // no two quite alike
    const filter = audio.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = Math.max(0.1, s.q);
    filter.frequency.setValueAtTime(Math.max(20, s.bright), t); // breathy at first, then muffled
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, s.muffle), t + len * 0.85);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, s.volume), t + attack); // soft "p" onset
    gain.gain.exponentialRampToValueAtTime(0.0001, t + len); // trailing "fft"
    // A resonant filter rings louder at its peak: ease the noise down to match.
    const qTrim = 1 / Math.sqrt(Math.max(1, s.q / 2));
    const level = audio.createGain();
    level.gain.value = qTrim;
    src.connect(filter).connect(level).connect(gain).connect(audio.destination);
    src.start(t, Math.random() * 1.5);
    src.stop(t + len + 0.02);
    if (s.thump > 0) { // the wet body of a splat: a sine dropping in pitch
      const osc = audio.createOscillator();
      const tg = audio.createGain();
      const tLen = Math.min(len, 0.25);
      osc.frequency.setValueAtTime(170 * s.pitch, t);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, 45 * s.pitch), t + tLen);
      tg.gain.setValueAtTime(0.0001, t);
      tg.gain.exponentialRampToValueAtTime(Math.max(0.0002, s.volume * s.thump), t + Math.min(attack, 0.01));
      tg.gain.exponentialRampToValueAtTime(0.0001, t + tLen);
      osc.connect(tg).connect(audio.destination);
      osc.start(t);
      osc.stop(t + tLen + 0.02);
    }
  }
  const unlockAudio = () => {
    if (ensureAudio() && audio.state !== 'running') audio.resume();
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach((e) => window.addEventListener(e, unlockAudio, { passive: true }));
  const puffed = new Set(); // `${id}:${explodedAt}` of bursts already heard

  // Which page plays the game's sound, and whether the browser lets it yet
  // (a page stays silent until it has been clicked). The hosting page
  // writes this once a second so the camera page can say so.
  const AUDIO_KEY = 'pm:audio';
  let audioNote = '';
  setInterval(() => {
    if (!hosting) return;
    const note = JSON.stringify({
      page: document.title.split('·')[0].trim(), running: !!audio && audio.state === 'running', t: Math.floor(Date.now() / 2000),
    });
    if (note === audioNote) return;
    audioNote = note;
    try { localStorage.setItem(AUDIO_KEY, note); } catch (err) { /* storage unavailable */ }
  }, 1000);
  // Where the sound is coming from: { here, page, running }, or null if no
  // page has said lately.
  function audioStatus() {
    if (hosting) return { here: true, page: document.title, running: !!audio && audio.state === 'running' };
    try {
      const n = JSON.parse(localStorage.getItem(AUDIO_KEY));
      if (n && Math.floor(Date.now() / 2000) - n.t <= 2) return { here: false, page: n.page, running: n.running };
    } catch (err) { /* nothing saved */ }
    return null;
  }

  // ---- Fly buzz ------------------------------------------------------------
  // Exactly `count` buzzes play (0..GAME.buzzVoices), set by hand on the
  // camera page, while a round's clock runs. Each goes with a live fly while
  // there are enough, panned left/right by where that fly is across all the
  // sets' A–D; the rest wander freely. The
  // sound is the housefly model from Designing Sound (Fig. 50.13): one cycle
  // of a shaped wingbeat waveform, looped, through a high-pass and a moving
  // low-pass. Its behaviour is correlated random walks (pitch, loudness,
  // timbre, near/far, sudden bursts), so no two voices move alike. Like the
  // puff, only the hosting page plays it, and its settings (camera page) are
  // saved in localStorage for every tab.
  const BUZZ_DEFAULTS = {
    on: true,
    count: 0,             // how many buzzes play, whatever the game is doing
    // Physiology: changing the first five reshapes the waveform.
    wingFrequency: 150,   // wingbeats a second, Hz
    wingResonance: 0.57,  // how the downstroke rings
    asymmetry: 0.2,       // slow side of the wingbeat
    upstrokeGain: 2,      // strength of the upstroke click
    overshootAmount: 0.5, // downstroke overshoot
    highpass: 1210,       // Hz: cuts the low body of the sound
    brightness: 4700,     // Hz: low-pass the timbre moves round
    volume: 0.09,         // each voice's level
    bigFly: 0.8,          // big (two-player) flies beat their wings this much slower
    // Behaviour
    restlessness: 1,      // master amount of irregularity, 0..1
    behaviorSpeed: 3,     // how quickly behaviour changes
    pitchDrift: 0.096,    // largest wingbeat drift, a share (0.096 = ±9.6%)
    intensityFlutter: 0.58, // loudness instability
    timbreDrift: 3250,    // Hz the brightness wanders by
    burstiness: 0.66,     // occasional abrupt changes
    // Position
    distanceAmount: 0.87, // how much near/far movement (louder and brighter when near)
    distanceBrightness: 1550, // Hz of brightness change from near/far
    panWidth: 1,          // left/right spread from fly positions, 0..1
  };
  // Starting points; 'Big sluggish' is the sketch's tuning.
  const BUZZ_PRESETS = {
    'Big sluggish':     {},
    'Classic housefly': { wingFrequency: 340, wingResonance: 1, highpass: 600, brightness: 6000, restlessness: 0.7, behaviorSpeed: 1.5, pitchDrift: 0.05, burstiness: 0.4 },
    'Bluebottle':       { wingFrequency: 110, wingResonance: 0.8, upstrokeGain: 3, overshootAmount: 0.9, highpass: 300, brightness: 3500, volume: 0.12, restlessness: 0.8, behaviorSpeed: 1.2, burstiness: 0.5 },
    'Mosquito whine':   { wingFrequency: 600, asymmetry: 0.35, upstrokeGain: 1, overshootAmount: 0.2, highpass: 1500, brightness: 9000, volume: 0.05, restlessness: 0.6, behaviorSpeed: 1, pitchDrift: 0.03, intensityFlutter: 0.3, burstiness: 0.2 },
    'Lazy drone':       { restlessness: 0.35, behaviorSpeed: 0.6, pitchDrift: 0.03, intensityFlutter: 0.3, burstiness: 0.1, distanceAmount: 0.5 },
    'Angry':            { wingFrequency: 220, pitchDrift: 0.12, intensityFlutter: 0.9, burstiness: 1, volume: 0.11 },
  };
  const BUZZ_KEY = 'pm:buzz';
  const buzz = { ...BUZZ_DEFAULTS };
  let buzzChangedAt = 0; // reshaping waits until the sliders settle
  const loadBuzz = () => {
    try { Object.assign(buzz, BUZZ_DEFAULTS, JSON.parse(localStorage.getItem(BUZZ_KEY)) || {}); } catch (err) { /* keep */ }
    buzzChangedAt = Date.now();
  };
  loadBuzz();
  window.addEventListener('storage', (e) => { if (e.key === BUZZ_KEY) loadBuzz(); });

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Glide an audio parameter towards `target` (time constant `tc`, seconds).
  function glide(param, target, tc) {
    const now = audio.currentTime;
    try {
      param.cancelScheduledValues(now);
      param.setTargetAtTime(target, now, tc);
    } catch (err) {
      param.value = target;
    }
  }

  // A random walk between -1 and 1 that remembers where it was, pulled
  // gently back to the middle.
  const wander = (value, amount, speed, dt) => clamp(
    value - value * 0.75 * speed * dt + (Math.random() * 2 - 1) * amount * 0.75 * Math.sqrt(dt * speed), -1, 1);

  // One wingbeat cycle, shared by every voice and rebuilt when its shape
  // changes. The sketch left its level to the shape (from 1 to over 300
  // at the slider extremes); here every shape is scaled to the same peak the
  // default shape has, so no setting can blow the level up.
  const WAVE_KEYS = ['wingFrequency', 'wingResonance', 'asymmetry', 'upstrokeGain', 'overshootAmount'];
  const waveKey = () => WAVE_KEYS.map((k) => buzz[k]).join();
  let flyWave = null; // { key, buffer, actualFrequency }
  function flyWaveform() {
    const key = waveKey();
    if (flyWave && flyWave.key === key) return flyWave;
    const p = buzz;
    const sr = audio.sampleRate;
    const length = Math.max(8, Math.floor(sr / Math.max(20, p.wingFrequency)));
    const buffer = audio.createBuffer(1, length, sr);
    const data = buffer.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < length; i++) {
      const phase = i / length;
      // Asymmetric triangle, split into down- and upstroke.
      const tri = (Math.min(phase * p.asymmetry, 1 - phase, phase) * 6 - 0.5) * 2;
      const down = Math.min(tri, 0), up = Math.max(tri, 0);
      // Upstroke: x^4. Downstroke: with a resonant overshoot.
      const upstroke = up * up * up * up * p.upstrokeGain;
      const rp = down * p.wingResonance;
      const overshoot = Math.cos(2 * Math.PI * (rp - Math.floor(rp))) * down * p.overshootAmount;
      data[i] = down + overshoot + upstroke;
      peak = Math.max(peak, Math.abs(data[i]));
    }
    const scale = peak > 0 ? 2 / peak : 1;
    for (let i = 0; i < length; i++) data[i] *= scale;
    flyWave = { key, buffer, actualFrequency: sr / length };
    return flyWave;
  }

  // Every voice goes through a makeup gain and a limiter. The sketch's
  // levels come out around -34 dBFS, too quiet on laptop speakers; the
  // limiter keeps many near flies from clipping.
  const BUZZ_MAKEUP = 3.2; // about +10 dB
  let buzzBus = null;
  function bus() {
    if (buzzBus) return buzzBus;
    const makeup = audio.createGain();
    makeup.gain.value = BUZZ_MAKEUP;
    const limiter = audio.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    makeup.connect(limiter).connect(audio.destination);
    buzzBus = makeup;
    return buzzBus;
  }

  const wingRate = (v) => buzz.wingFrequency * v.detune * (v.big ? buzz.bigFly : 1);

  // (Re)start a voice's looping waveform, e.g. after the shape changed.
  function plugSource(v) {
    const w = flyWaveform();
    const src = audio.createBufferSource();
    src.buffer = w.buffer;
    src.loop = true;
    src.playbackRate.value = wingRate(v) / w.actualFrequency;
    src.connect(v.hp);
    src.start(audio.currentTime, Math.random() * w.buffer.duration);
    if (v.src) {
      const old = v.src;
      try { old.stop(audio.currentTime + 0.02); } catch (err) { /* already stopped */ }
      setTimeout(() => old.disconnect(), 200);
    }
    v.src = src;
    v.wave = w;
  }

  function startVoice(big) {
    const hp = audio.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = buzz.highpass;
    const lp = audio.createBiquadFilter(); // distance / timbre
    lp.type = 'lowpass';
    lp.frequency.value = buzz.brightness;
    lp.Q.value = 0.5;
    const gain = audio.createGain();
    gain.gain.value = 0; // fades in on the first update
    const pan = audio.createStereoPanner ? audio.createStereoPanner() : null;
    hp.connect(lp).connect(gain);
    if (pan) gain.connect(pan).connect(bus());
    else gain.connect(bus());
    const v = {
      hp, lp, gain, pan, src: null, wave: null, big,
      detune: 1 + (Math.random() * 2 - 1) * 0.04, // so voices don't lock into one tone
      pitch: 0, intensity: 0, timbre: 0, distance: Math.random() * 2 - 1, panWalk: 0, burst: 0,
      lastTime: performance.now(),
    };
    plugSource(v);
    return v;
  }

  function stopVoice(v) {
    glide(v.gain.gain, 0, 0.06);
    setTimeout(() => {
      try { v.src.stop(); } catch (err) { /* already stopped */ }
      [v.src, v.hp, v.lp, v.gain, v.pan].forEach((n) => n && n.disconnect());
    }, 400);
  }

  // One behaviour step for a voice (the sketch's updateFlyBehavior). `pan`
  // is where to put it, -1..1, or null to let it wander.
  function updateVoice(v, pan) {
    const p = buzz;
    const nowMs = performance.now();
    const dt = clamp((nowMs - v.lastTime) / 1000, 0.01, 0.2);
    v.lastTime = nowMs;
    const rest = p.restlessness, speed = p.behaviorSpeed;
    v.pitch = wander(v.pitch, rest, speed * 1.3, dt);
    v.intensity = wander(v.intensity, rest, speed * 1.1, dt);
    v.timbre = wander(v.timbre, rest, speed * 0.75, dt);
    v.distance = wander(v.distance, rest, speed * 0.28, dt); // near/far moves more slowly
    v.panWalk = wander(v.panWalk, rest, speed * 0.4, dt);
    // Occasional instability burst, decaying away.
    if (Math.random() < p.burstiness * rest * speed * dt * 0.55) v.burst = (Math.random() * 2 - 1) * (0.4 + rest * 0.6);
    v.burst *= Math.exp(-dt * 4);

    // Wingbeat
    const drift = v.pitch * p.pitchDrift * rest + v.burst * p.pitchDrift * rest * 1.8;
    glide(v.src.playbackRate, (wingRate(v) * (1 + drift)) / v.wave.actualFrequency, 0.035);
    // Near (positive) is louder, brighter and drier.
    const distance = v.distance * p.distanceAmount * rest;
    const flutter = v.intensity * p.intensityFlutter * rest;
    const burstGain = 1 + Math.max(0, v.burst) * rest * 0.15;
    glide(v.gain.gain, clamp(p.volume * (1 + flutter) * (1 + distance * 0.7) * burstGain, 0.001, 0.4), 0.075);
    glide(v.hp.frequency, p.highpass, 0.05);
    glide(v.lp.frequency, clamp(p.brightness + v.timbre * p.timbreDrift * rest + distance * p.distanceBrightness, 800, 12000), 0.09);
    if (v.pan) glide(v.pan.pan, clamp(pan == null ? v.panWalk * p.panWidth * rest : pan, -1, 1), 0.1);
  }

  const slots = []; // { v: voice, flyId: id of the fly it goes with, or null (free) }
  let testVoice = null, testUntil = 0;

  // A couple of seconds of one fly, centred and wandering, to hear the
  // settings without a game running. Plays on the page it was asked from.
  function testBuzz() {
    if (!ensureAudio()) return;
    if (audio.state !== 'running') { audio.resume().then(testBuzz); return; }
    if (!testVoice) testVoice = startVoice(false);
    testUntil = performance.now() + 2500;
  }

  function buzzStep() {
    if (!audio || audio.state !== 'running') return;
    // Reshape every voice's waveform once the shape sliders settle.
    if (flyWave && flyWave.key !== waveKey() && Date.now() - buzzChangedAt > 150) {
      flyWave = null;
      slots.forEach((sl) => plugSource(sl.v));
      if (testVoice) plugSource(testVoice);
    }

    // Exactly `count` buzzes, on the hosting page only, and only while a
    // round's clock is running: none before it starts (flies still flying
    // in) or after time's up.
    const now = Date.now();
    const r = state.round;
    const clockOn = r.running && !r.waiting && now < r.endsAt;
    const want = hosting && buzz.on && clockOn ? clamp(Math.round(buzz.count) || 0, 0, GAME.buzzVoices) : 0;
    const live = want ? targets().filter((t) => !t.explodedAt) : [];
    const byId = new Map(live.map((t) => [t.id, t]));
    // A buzz whose fly burst stops with it; a fresh one takes its place.
    for (const sl of slots) {
      if (sl.flyId && !byId.has(sl.flyId)) { stopVoice(sl.v); sl.v = null; sl.flyId = null; }
    }
    // Fewer wanted: drop free buzzes first, then the newest.
    while (slots.length > want) {
      const i = slots.findIndex((sl) => !sl.flyId);
      const [sl] = slots.splice(i >= 0 ? i : slots.length - 1, 1);
      if (sl.v) stopVoice(sl.v);
    }
    while (slots.length < want) slots.push({ v: null, flyId: null });
    // Free buzzes join flies that have none, flying ones first.
    const taken = new Set(slots.map((sl) => sl.flyId));
    const flies = live.filter((t) => !taken.has(t.id)).sort((a, b) => !!b.flyTo - !!a.flyTo);
    for (const sl of slots) {
      if (!sl.flyId && flies.length) sl.flyId = flies.shift().id;
      const fly = sl.flyId && byId.get(sl.flyId);
      if (!sl.v) sl.v = startVoice(!!fly && fly.need === 2);
      else sl.v.big = !!fly && fly.need === 2;
    }

    if (slots.length) {
      // Left/right across everything the sets cover.
      const xs = PM.sets().flatMap((s) => s.refs.map((p) => p[0]));
      const x0 = Math.min(...xs), x1 = Math.max(...xs);
      for (const sl of slots) {
        if (!sl.flyId || !(x1 > x0)) { updateVoice(sl.v, null); continue; } // free: wanders
        const x = PM.flyCenter(byId.get(sl.flyId), now)[0];
        updateVoice(sl.v, (((x - x0) / (x1 - x0)) * 2 - 1) * buzz.panWidth);
      }
    }
    if (testVoice) {
      if (performance.now() < testUntil) updateVoice(testVoice, null);
      else { stopVoice(testVoice); testVoice = null; }
    }
  }

  const targets = (setId) => state.geometry.polygons.filter((p) => p.game && (setId == null || p.setId === setId));
  const radiusOf = (pts) => { const c = PM.centroid(pts); return Math.max(...pts.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]))); };

  // A fruit fly somewhere inside the set's A–D, clear of other polygons.
  // Its polygon is a round hit area a little wider than the sprite.
  function spawnTarget(set) {
    const xs = set.refs.map((p) => p[0]), ys = set.refs.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const extent = Math.min(x1 - x0, y1 - y0);
    const need = Math.random() < GAME.twoPlayerChance ? 2 : 1;
    const size = extent * (need === 2 ? GAME.bigFly : GAME.fly); // big flies need two players
    const r = size * 0.6;
    for (let attempt = 0; attempt < 40; attempt++) {
      const c = [x0 + Math.random() * (x1 - x0), y0 + Math.random() * (y1 - y0)];
      const pts = Array.from({ length: 8 }, (_, k) => {
        const a = (k / 8) * Math.PI * 2;
        return [c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r];
      });
      if (pts.some((p) => !PM.pointInPolygon(p, set.refs))) continue;
      const clear = state.geometry.polygons.every((o) => {
        // Flies at a trap are elsewhere: their hit areas don't take up room.
        if (o.setId !== set.id || (o.game && (o.explodedAt || o.flyTo))) return true;
        const oc = PM.centroid(o.points);
        return Math.hypot(oc[0] - c[0], oc[1] - c[1]) > r * 1.3 + radiusOf(o.points) + 10;
      });
      if (!clear) continue;
      state.geometry.polygons.push({
        id: PM.uid(), name: '', setId: set.id, points: pts, game: true, need,
        holdMs: GAME.holds[Math.floor(Math.random() * GAME.holds.length)],
        color: '#c9a26b', sprite: 'fly', center: c, size, heading: Math.random() * Math.PI * 2,
      });
      return true;
    }
    return false; // no room
  }

  // The trap set's A–D, which a fly at the trap stays within.
  const trapArea = (setId) => {
    const set = PM.sets().find((s) => s.id === setId);
    return set ? set.refs.map((p) => [p[0], p[1]]) : null;
  };

  // A flight from wherever the fly is now to `to`, after a random wait.
  function flight(fly, to, extra) {
    const from = PM.flyCenter(fly, Date.now());
    const [d0, d1] = GAME.trapDelayMs;
    const start = Date.now() + d0 + Math.random() * (d1 - d0);
    const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
    return { from, to, start, end: start + Math.max(600, (dist / GAME.trapSpeed) * 1000), ...extra };
  }

  // Send a fly to the trap, to hover round it (just outside its edge) until
  // a laser zaps it, moving as the swarm settings say (orbitAt in shared.js).
  function flightTo(fly, trap) {
    const c = PM.centroid(trap.points);
    const [r0, r1] = GAME.hoverRadius;
    const r = radiusOf(trap.points) * (r0 + Math.random() * (r1 - r0)) + fly.size * 0.4;
    // The whole pattern must stay inside the trap set's A–D, or the fly
    // strays off the surface near an edge: orbitRadius shrinks it to fit.
    const set = PM.sets().find((s) => s.id === trap.setId);
    const maxR = set ? Math.max(fly.size * 0.5, edgeDistance(c, set.refs) - fly.size * 0.6) : null;
    const orbit = {
      c, r, maxR, a0: Math.random() * Math.PI * 2, dir0: Math.random() < 0.5 ? -1 : 1, rf0: 1,
      size: fly.size, seed: (Math.random() * 2 ** 31) | 0, cfg: { ...swarm }, area: trapArea(trap.setId),
    };
    return flight(fly, PM.orbitAt(orbit, 0), { setId: trap.setId, trapId: trap.id, orbit });
  }

  // Shortest distance from point `p` to the edges of polygon `pts`.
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

  // Bright-spot detections (a laser pointer or torch) within reach of a fly.
  function zapped(fly, now) {
    const c = PM.flyCenter(fly, now);
    const reach = fly.size * GAME.zapReach;
    return state.detections.some((d) => d.source === 'bright' && Math.hypot(d.x - c[0], d.y - c[1]) <= reach);
  }

  // The laser kills a fly wherever it is (on a wall, flying to a trap or
  // circling it) once it has stayed on the fly for laserHoldMs.
  const laserOn = new Map(); // fly id -> { since, seen }: when the laser reached it, last seen on it
  function laserHeld(fly, now) {
    if (!zapped(fly, now)) return false; // a short gap keeps the hold (see laserGapMs)
    let h = laserOn.get(fly.id);
    if (!h || now - h.seen > GAME.laserGapMs) laserOn.set(fly.id, (h = { since: now, seen: now }));
    h.seen = now;
    return now - h.since >= GAME.laserHoldMs;
  }

  function gameStep(now) {
    const dt = Math.min(100, now - lastStep);
    lastStep = now;
    let changed = false;

    // Which pointers are aimed at each target, across every camera.
    // (A fingertip on a fly squishes it straight away: see camera.js.)
    const aimedBy = new Map();
    for (const d of state.detections) {
      const id = d.aim && d.aim.hit && d.aim.hit.polyId;
      if (!id) continue;
      if (!aimedBy.has(id)) aimedBy.set(id, new Set());
      aimedBy.get(id).add(`${d.view}:${d.name}`);
    }

    // Traps: shapes drawn in a trap set. While there are any, every fly flies
    // to one (whichever has fewest flies) and hovers round it, out of reach
    // of pointer tags: the laser (brightest-spot detection) zaps it, as it
    // does flies anywhere. Its set then spawns a new fly, which heads for a trap too. If
    // a fly's trap goes, it moves to another; if they all go, flies fly home.
    const trapSets = new Set(PM.sets().filter((s) => s.trap).map((s) => s.id));
    const traps = state.geometry.polygons
      .filter((p) => trapSets.has(p.setId) && !p.game && !p.widget && p.points.length >= 3 && !PM.isGone(p));
    const trap = traps.length > 0; // is there any trap?
    const crowd = new Map(traps.map((tr) => [tr.id, 0])); // trap id -> flies headed for it
    for (const t of targets()) if (t.flyTo && crowd.has(t.flyTo.trapId) && !t.explodedAt) crowd.set(t.flyTo.trapId, crowd.get(t.flyTo.trapId) + 1);
    const pickTrap = () => {
      const least = Math.min(...crowd.values());
      const options = traps.filter((tr) => crowd.get(tr.id) === least);
      const tr = options[Math.floor(Math.random() * options.length)];
      crowd.set(tr.id, least + 1);
      return tr;
    };

    waiting.clear();
    const clock = Date.now();
    // Puff for each new burst, whichever page caused it (a fingertip squish
    // on a camera page arrives here as published geometry).
    // Each new burst during a round scores a point, big fly or small.
    const bursts = new Set();
    const round = state.round;
    let scored = false;
    for (const t of targets()) {
      if (!t.explodedAt) continue;
      const key = `${t.id}:${t.explodedAt}`;
      bursts.add(key);
      if (!puffed.has(key) && clock - t.explodedAt < 500) {
        puff();
        if (round.running && !round.waiting && t.explodedAt <= round.endsAt) { round.score++; scored = true; }
      }
    }
    puffed.clear();
    bursts.forEach((k) => puffed.add(k));
    if (scored) PM.publish('round');
    if (!trap) leaveAt.clear();
    for (const id of laserOn.keys()) if (!targets().some((t) => t.id === id && !t.explodedAt)) laserOn.delete(id);
    for (const t of targets()) {
      if (!t.explodedAt && laserHeld(t, clock)) {
        t.explodedAt = clock;
        charges.delete(t.id);
        leaveAt.delete(t.id);
        laserOn.delete(t.id);
        changed = true;
        continue;
      }
      if (trap && !t.explodedAt) {
        // A fly on a wall lingers there (where the laser can already get it)
        // for a random while before it leaves. One in a trap set is already
        // by the trap and goes straight to it.
        if (!t.flyTo && !leaveAt.has(t.id)) {
          const [l0, l1] = trapSets.has(t.setId) ? [0, 0] : GAME.lingerMs;
          leaveAt.set(t.id, clock + l0 + Math.random() * (l1 - l0));
        }
        const leaving = t.flyTo ? !crowd.has(t.flyTo.trapId) : clock >= leaveAt.get(t.id);
        if (leaving) {
          t.flyTo = flightTo(t, pickTrap());
          leaveAt.delete(t.id);
          charges.delete(t.id);
          changed = true;
          continue;
        }
        if (t.flyTo) continue; // on its way or circling: only the laser (above) gets it
      }
      if (t.flyTo && !t.explodedAt) { // no trap any more: back to where it was
        if (t.flyTo.trapId) {
          t.flyTo = flight(t, t.center, { setId: t.setId });
          changed = true;
        } else if (clock >= t.flyTo.end) { // home
          delete t.flyTo;
          changed = true;
        }
        continue;
      }
      if (t.explodedAt) { // gone for good once the burst has played
        if (Date.now() - t.explodedAt > PM.EXPLODE.burstMs) {
          state.geometry.polygons = state.geometry.polygons.filter((p) => p !== t);
          charges.delete(t.id);
          nextSpawnAt.set(t.setId, now + GAME.respawnMs);
          changed = true;
        }
        continue;
      }
      const n = aimedBy.has(t.id) ? aimedBy.get(t.id).size : 0;
      let c = charges.get(t.id) || 0;
      if (n >= t.need) c += dt / t.holdMs;
      else {
        c = Math.max(0, c - dt / GAME.drainMs);
        if (n > 0) waiting.add(t.id);
      }
      if (c >= 1) {
        t.explodedAt = Date.now();
        c = 0;
        changed = true;
      }
      charges.set(t.id, c);
    }

    // Keep each set at its number of flies, adding one at a time. While
    // there is a trap, sets may have more (the stream below); once it goes,
    // the extras are removed.
    // A trap set never gets flies of its own: they only come to it.
    for (const set of PM.sets()) {
      const want = set.trap ? 0 : set.flies || 0;
      const live = targets(set.id).filter((t) => !t.explodedAt);
      if (live.length > want && !trap) {
        const extra = new Set(live.slice(want));
        state.geometry.polygons = state.geometry.polygons.filter((p) => !extra.has(p));
        changed = true;
      } else if (targets(set.id).length < want && now >= (nextSpawnAt.get(set.id) || 0)) {
        if (spawnTarget(set)) changed = true;
        nextSpawnAt.set(set.id, now + 300);
      }
    }

    // A steady stream: while there is a trap, a new fly appears every
    // streamMs on a random wall (a set with flies that isn't a trap set),
    // up to swarmMax alive.
    if (!trap) nextStreamAt = now + GAME.streamMs;
    else if (now >= nextStreamAt) {
      const from = PM.sets().filter((s) => s.flies > 0 && !s.trap);
      if (from.length && targets().filter((t) => !t.explodedAt).length < GAME.swarmMax
        && spawnTarget(from[Math.floor(Math.random() * from.length)])) changed = true;
      nextStreamAt = now + GAME.streamMs;
    }
    if (changed) PM.publish('geometry');
  }

  function gameLoop(now) {
    if (!hosting) return;
    const r = state.round, clock = Date.now();
    // A new round (from any page, or the laser below): the start tone, once,
    // and only if it began just now (not a round already under way when
    // this page took over the game).
    if (r.running && r.endsAt !== toneFor) {
      toneFor = r.endsAt;
      if (clock - (r.endsAt - r.secs * 1000) < 1500) playTone('start');
    }
    // Time's up: keep the best score, stop the flies, sound the end tone.
    if (r.running && !r.waiting && clock >= r.endsAt) {
      playTone('end');
      PM.finishRound();
      PM.publish('round');
      PM.publish('geometry');
      onStep();
    }
    // A laser held on a start button starts a round.
    if (!state.round.running) {
      for (const w of state.geometry.polygons) {
        if (w.widget !== 'start' || PM.startCharge(w) < 1) continue;
        PM.startUsed(w);
        PM.startRound();
        PM.publish('round');
        PM.publish('geometry');
        onStep();
        break;
      }
    }
    if (PM.gameOn() || targets().length) {
      gameStep(now);
      onStep();
    } else {
      lastStep = now;
    }
    requestAnimationFrame(gameLoop);
  }

  // Round start and end tones: short square-wave arpeggios, arcade style,
  // rising to start and falling at time's up. Notes in Hz, seconds per note,
  // and how long the last note rings.
  const TONES = {
    start: { notes: [523.25, 659.25, 783.99, 1046.5], step: 0.09, last: 0.3 },  // C5 E5 G5 C6
    end:   { notes: [783.99, 659.25, 523.25, 392.0], step: 0.15, last: 0.7 },   // G5 E5 C5 G4
  };
  // On/off and volume, set in the camera page's Tones tab and saved in
  // localStorage for every tab, like the other sound settings.
  const TONE_DEFAULTS = { on: true, volume: 0.02 };
  const TONE_KEY = 'pm:tones';
  const tones = { ...TONE_DEFAULTS };
  const loadTones = () => {
    try { Object.assign(tones, TONE_DEFAULTS, JSON.parse(localStorage.getItem(TONE_KEY)) || {}); } catch (err) { /* keep */ }
  };
  loadTones();
  window.addEventListener('storage', (e) => { if (e.key === TONE_KEY) loadTones(); });

  let toneFor = 0; // endsAt of the round whose start tone has played
  // `force` (the test buttons) plays even when tones are off, and unlocks
  // the audio first if need be (the click is the gesture that allows it).
  function playTone(kind, force = false) {
    if (!ensureAudio()) return;
    if (!force && !tones.on) return;
    if (audio.state !== 'running') {
      if (force) audio.resume().then(() => playTone(kind, true));
      return;
    }
    const volume = Math.max(0.0002, tones.volume);
    const { notes, step, last } = TONES[kind];
    const t0 = audio.currentTime + 0.02;
    notes.forEach((f, i) => {
      const t = t0 + i * step, len = i === notes.length - 1 ? last : step * 0.9;
      const osc = audio.createOscillator();
      osc.type = 'square';
      osc.frequency.value = f;
      const g = audio.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(volume, t + 0.005);
      g.gain.setValueAtTime(volume, t + len * 0.7);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      osc.connect(g).connect(audio.destination);
      osc.start(t);
      osc.stop(t + len + 0.02);
    });
  }

  // Host while visible. Hiding releases the lock (and cancels a pending
  // request), so a visible page can take over.
  let release = null, pending = null;
  function compete() {
    if (document.hidden || hosting || pending) return;
    if (!navigator.locks) { host(); return; }
    pending = new AbortController();
    navigator.locks.request('pm-game-host', { signal: pending.signal }, () => {
      pending = null;
      if (document.hidden) return; // became hidden while waiting: pass it on
      host();
      return new Promise((r) => { release = r; });
    }).catch(() => { pending = null; }); // aborted
  }
  function host() {
    hosting = true;
    lastStep = performance.now();
    requestAnimationFrame(gameLoop);
  }
  function resign() {
    hosting = false;
    if (audio) buzzStep(); // silence the buzz now, not at the next (throttled) tick
    if (release) { release(); release = null; }
    if (pending) { pending.abort(); pending = null; }
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? resign() : compete()));
  compete();

  PM.game = {
    GAME, charges, waiting, targets,
    // How flies move at a trap: same shape as `sound` below, minus test().
    swarm: {
      settings: swarm,
      defaults: SWARM_DEFAULTS,
      presets: SWARM_PRESETS,
      set(patch) {
        Object.assign(swarm, patch);
        try { localStorage.setItem(SWARM_KEY, JSON.stringify(swarm)); } catch (err) { /* storage unavailable */ }
        scheduleRebase();
      },
      reset() { this.set({ ...SWARM_DEFAULTS }); },
      usePreset(name) { this.set({ ...SWARM_DEFAULTS, ...SWARM_PRESETS[name] }); },
    },
    // The burst sound: `settings` is live (read it, don't edit it directly);
    // setSound(patch) saves changes for every tab; testSound() plays one.
    sound: {
      settings: sound,
      defaults: SOUND_DEFAULTS,
      presets: SOUND_PRESETS,
      // A preset is the defaults plus its own values; on/off is kept.
      usePreset(name) { this.set({ ...SOUND_DEFAULTS, ...SOUND_PRESETS[name], on: sound.on }); },
      set(patch) {
        Object.assign(sound, patch);
        try { localStorage.setItem(SOUND_KEY, JSON.stringify(sound)); } catch (err) { /* storage unavailable */ }
      },
      reset() { this.set({ ...SOUND_DEFAULTS }); },
      test() { puff(true); },
    },
    // Round start and end tones: same shape as `sound`, no presets;
    // test('start' | 'end') plays one.
    tones: {
      settings: tones,
      defaults: TONE_DEFAULTS,
      presets: {},
      set(patch) {
        Object.assign(tones, patch);
        try { localStorage.setItem(TONE_KEY, JSON.stringify(tones)); } catch (err) { /* storage unavailable */ }
      },
      reset() { this.set({ ...TONE_DEFAULTS }); },
      test(kind) { playTone(kind, true); },
    },
    // The fly buzz: same shape as `sound`.
    buzz: {
      settings: buzz,
      defaults: BUZZ_DEFAULTS,
      presets: BUZZ_PRESETS,
      keep: ['count'], // not part of a preset (on/off isn't either)
      // A preset keeps on/off and the count.
      usePreset(name) { this.set({ ...BUZZ_DEFAULTS, ...BUZZ_PRESETS[name], on: buzz.on, count: buzz.count }); },
      set(patch) {
        Object.assign(buzz, patch);
        buzzChangedAt = Date.now();
        try { localStorage.setItem(BUZZ_KEY, JSON.stringify(buzz)); } catch (err) { /* storage unavailable */ }
      },
      reset() { this.set({ ...BUZZ_DEFAULTS }); },
      test() { testBuzz(); },
      // Whether this page has flies buzzing (then changes are heard live).
      get live() { return slots.length > 0; },
    },
    get hosting() { return hosting; },
    audioStatus,
    // `fn` runs after every step while this page hosts (to redraw).
    onStep(fn) { onStep = fn; },
  };
})();
