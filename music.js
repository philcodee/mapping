// Background music, played by the geometry page (the only page that loads
// this). Three modes, set in the game settings dialog's Music tab:
//
//   song    : the whole song, looping from Play until Stop
//   timer   : during a round, from `start` for as long as the round lasts
//   section : during a round, from `start` to `stop`, repeated if the round
//             is longer and cut off if it is shorter
//
// In the round modes the music fades out over the round's last second. If
// several geometry tabs are open, a lock lets only one of them play. The song
// is decoded into memory, so it can start and loop at exact times whatever
// server the files come from (python's http.server can't seek in a file).

(() => {
  const SONG = { name: 'Speed Display', url: 'music/02 Speed Display.mp3' };
  const FADE = 1;       // seconds to fade out
  const MIN_LENGTH = 1; // shortest section, seconds

  // ---- Settings ------------------------------------------------------------
  // Saved in localStorage for every tab, like the sound settings in game.js.
  const DEFAULTS = {
    on: true,
    volume: 0.3,
    mode: 'song',   // 'song' | 'timer' | 'section'
    start: 0,       // seconds into the song
    stop: 60,       // seconds into the song ('section' only)
    crush: false,    // bitcrusher, for an 8-bit sound like the round tones
    crushBits: 4,    // fewer is grittier
    crushRate: 8000, // samples a second: fewer is duller and more metallic
    crushMix: 1,     // 0 the song as it is .. 1 all crushed
  };
  const KEY = 'pm:music';
  const settings = { ...DEFAULTS };
  let onChange = () => {};
  let editedAt = 0; // last change to what plays (not the volume)
  const load = () => {
    try { Object.assign(settings, DEFAULTS, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (err) { /* keep */ }
    if (settings.mode === 'camera') settings.mode = 'song'; // saved when the camera page played the music
  };
  load();

  function changed(sectionChanged) {
    if (sectionChanged) {
      editedAt = Date.now();
      // A preview starts again, so the new start point is what you hear.
      // (Whole-song mode has no preview.)
      if (settings.mode === 'song') preview = null;
      else if (preview) startPreview();
    }
    if (master) master.gain.setTargetAtTime(settings.volume, ctx.currentTime, 0.02);
    if (playing) setCrush(playing.crusher);
    if (!settings.on || settings.mode !== 'song') songOn = false;
    if (settings.on) loadSong();
    onChange();
    sync();
  }
  const sectionKey = () => [settings.mode, settings.start, settings.stop].join();
  function set(patch) {
    const before = sectionKey();
    Object.assign(settings, patch);
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (err) { /* storage unavailable */ }
    changed(sectionKey() !== before);
  }
  // Move the start or stop point, keeping both in the song and in order: the
  // point being moved wins, and pushes the other along.
  function setTime(which, secs) {
    const end = buffer ? buffer.duration : Infinity;
    let { start, stop } = settings;
    if (which === 'start') {
      start = Math.max(0, Math.min(end - MIN_LENGTH, secs));
      stop = Math.max(stop, start + MIN_LENGTH);
    } else {
      stop = Math.max(MIN_LENGTH, Math.min(end, secs));
      start = Math.min(start, stop - MIN_LENGTH);
    }
    set({ start, stop });
  }
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    const before = sectionKey();
    load();
    changed(sectionKey() !== before);
  });

  // ---- Song ------------------------------------------------------------------

  let ctx = null, master = null;
  let buffer = null, loading = null, loadError = '';

  function loadSong() {
    if (loading) return loading;
    loadError = '';
    loading = (async () => {
      const res = await fetch(encodeURI(SONG.url));
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());
      // An offline context can decode before the page has been clicked.
      const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      buffer = await new Offline(2, 1, 44100).decodeAudioData(await res.arrayBuffer());
      onChange();
      sync();
    })().catch((err) => {
      loadError = err.message || String(err);
      loading = null; // the next change or preview tries again
    });
    return loading;
  }

  // Browsers keep a page silent until it has been clicked or a key pressed.
  const unlocked = () => (navigator.userActivation ? navigator.userActivation.hasBeenActive : true);
  function ensureContext() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = settings.volume;
      master.connect(ctx.destination);
      loadCrusher();
    }
    if (ctx.state !== 'running') ctx.resume();
  }

  // ---- Bitcrusher ------------------------------------------------------------
  // Each playback of the song goes through its own crusher, which lets the
  // song through untouched while the effect is off, so it can be switched
  // live. It comes before the fades and the volume: they stay smooth, and
  // turning the music down doesn't make it grittier.
  let crusherState = 'loading'; // 'loading' | 'ready' | 'failed'
  async function loadCrusher() {
    try { // (audioWorklet is missing unless the page is on https or localhost)
      await ctx.audioWorklet.addModule('crusher.worklet.js');
      crusherState = 'ready';
    } catch (err) { crusherState = 'failed'; } // play without it
    onChange();
    sync();
  }
  function setCrush(crusher) {
    if (!crusher) return;
    crusher.parameters.get('bits').value = settings.crushBits;
    crusher.parameters.get('rate').value = settings.crushRate;
    crusher.parameters.get('mix').value = settings.crush ? settings.crushMix : 0;
  }

  // ---- What should be playing ----------------------------------------------

  let songOn = false;                  // whole-song mode: Play has been pressed
  let preview = null;                  // { endsAt, secs }: a pretend round
  let round = { endsAt: 0, secs: 0 };  // the length a round started with

  function liveRound() {
    const r = PM.state.round;
    if (!r.running || r.waiting || r.endsAt <= Date.now()) return null;
    if (r.endsAt !== round.endsAt) round = { endsAt: r.endsAt, secs: r.secs };
    return round;
  }

  // The part of the song a round of `secs` plays, in seconds.
  function section(secs) {
    const end = buffer ? buffer.duration : Infinity;
    const from = Math.max(0, Math.min(settings.start, end - MIN_LENGTH));
    const to = Math.min(end, settings.mode === 'section' ? settings.stop : from + secs);
    return { from, to: Math.max(to, from + MIN_LENGTH) };
  }

  // { key, from, to, offset, endsIn? } or null for silence. Playback restarts
  // when the key changes.
  function wanted() {
    const real = settings.on && holding;
    if (settings.mode === 'song') {
      return real && songOn ? { key: 'song', from: 0, to: buffer.duration, offset: 0 } : null;
    }
    const r = (real && liveRound()) || preview;
    if (!r) return null;
    const { from, to } = section(r.secs);
    const endsIn = (r.endsAt - Date.now()) / 1000;
    const elapsed = r.secs - endsIn;
    // Begin at the start point, unless the round is well under way.
    const offset = elapsed > 1 ? elapsed % (to - from) : 0;
    return { key: [r.endsAt, from, to].join(), from, to, offset, endsIn };
  }

  // ---- Playback --------------------------------------------------------------

  let playing = null; // { key, src, crusher, gain, from, to, offset, at, ended }

  function play({ key, from, to, offset, endsIn }) {
    ensureContext();
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    const t = ctx.currentTime + 0.01;
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = from;
    src.loopEnd = to;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1, t + 0.02); // no click
    const crusher = crusherState === 'ready' ? new AudioWorkletNode(ctx, 'crusher', { outputChannelCount: [buffer.numberOfChannels] }) : null;
    setCrush(crusher);
    (crusher ? src.connect(crusher) : src).connect(gain).connect(master);
    src.start(t, from + offset);
    if (endsIn) { // silent exactly when the round ends
      gain.gain.setValueAtTime(1, t + Math.max(0.02, endsIn - FADE));
      gain.gain.linearRampToValueAtTime(0, t + Math.max(0.04, endsIn));
      src.stop(t + Math.max(0.04, endsIn));
    }
    const p = { key, src, crusher, gain, from, to, offset, at: t, ended: false };
    src.onended = () => { p.ended = true; };
    playing = p;
  }

  function fadeOut(secs) {
    const { src, gain, ended } = playing;
    playing = null;
    if (ended) return;
    const t = ctx.currentTime;
    const level = gain.gain.value;
    gain.gain.cancelScheduledValues(0);
    gain.gain.setValueAtTime(level, t);
    gain.gain.linearRampToValueAtTime(0, t + secs);
    src.stop(t + secs);
  }

  // Make what plays match what should. Runs on every change, and regularly.
  function sync() {
    if (preview && (preview.endsAt <= Date.now() || (settings.on && liveRound()))) {
      preview = null;
      onChange();
    }
    claim(settings.on && unlocked() && (settings.mode !== 'song' || songOn));
    if (!buffer) return;
    if (Date.now() - editedAt < 300) return; // a slider is still moving
    const want = wanted();
    if (playing && (!want || want.key !== playing.key)) fadeOut(want ? 0.15 : FADE);
    if (want && !playing) {
      ensureContext();
      if (crusherState !== 'loading') play(want); // a moment, the first time
    }
  }
  setInterval(sync, 50);

  // Only the tab holding this lock plays.
  let holding = false, release = null, pending = null;
  function claim(want) {
    if (!want) {
      holding = false;
      if (release) { release(); release = null; }
      if (pending) { pending.abort(); pending = null; }
      return;
    }
    if (holding || pending) return;
    if (!navigator.locks) { holding = true; return; }
    const mine = pending = new AbortController();
    navigator.locks.request('pm-music', { signal: mine.signal }, () => {
      if (pending !== mine) return; // no longer wanted
      pending = null;
      holding = true;
      return new Promise((r) => { release = r; });
    }).catch(() => { if (pending === mine) pending = null; }); // aborted
  }

  // ---- Preview -----------------------------------------------------------------
  // Plays what a round would sound like, in the round modes.
  function startPreview() {
    const secs = PM.state.round.secs;
    // The wait is for the 300 ms that sync() allows a moving slider.
    const wait = Math.max(0, editedAt + 300 - Date.now());
    preview = { secs, endsAt: Date.now() + wait + secs * 1000 };
  }
  function togglePreview() {
    if (preview) preview = null;
    else { ensureContext(); loadSong(); startPreview(); }
    onChange();
    sync();
  }

  // Play or stop the whole song, in whole-song mode.
  function toggleSong() {
    songOn = !songOn;
    if (songOn) { ensureContext(); loadSong(); }
    onChange();
    sync();
  }

  // ---- For the Music tab -------------------------------------------------------

  const clock = (s) => {
    const tenths = Math.round(s * 10);
    const secs = (tenths % 600) / 10;
    return `${Math.floor(tenths / 600)}:${secs < 10 ? '0' : ''}${secs}`;
  };

  // What the chosen times mean for a round of the current length.
  function describe() {
    const secs = PM.state.round.secs;
    if (settings.mode === 'song') return 'Plays the whole song, then starts again.';
    const { from, to } = section(secs);
    const length = Math.round((to - from) * 10) / 10;
    const base = `A round is ${clock(secs)} long: `;
    if (length > secs) return `${base}plays ${clock(from)} to ${clock(from + secs)}, then time is up (the section is ${clock(length)}).`;
    if (length < secs) {
      return `${base}plays ${clock(from)} to ${clock(to)} (${clock(length)}) and repeats it until time is up.`
        + (settings.mode === 'timer' ? ' Pick an earlier start to avoid the repeat.' : '');
    }
    return `${base}plays ${clock(from)} to ${clock(to)}.`;
  }

  const isPlaying = () => !!playing && !playing.ended;
  function position(label) {
    const { from, to, offset, at } = playing;
    const pos = from + (offset + Math.max(0, ctx.currentTime - at)) % (to - from);
    return `♪ ${label} · ${clock(Math.floor(pos))} of ${clock(Math.floor(buffer.duration))}`;
  }
  // Is the browser keeping this page silent until it is clicked? (Whole-song
  // mode starts with a click, so it never is before that.)
  const blocked = () => settings.on && ((settings.mode !== 'song' && !unlocked()) || (isPlaying() && ctx.state !== 'running'));

  // { text, warn }
  function status() {
    if (loadError) return { text: `Could not load the song (${loadError}).`, warn: true };
    if (blocked()) return { text: 'The browser is blocking sound: click anywhere on this page once.', warn: true };
    if (settings.crush && crusherState === 'failed') return { text: 'The bitcrusher could not load, so the music plays without it. It needs an https or localhost address.', warn: true };
    if (isPlaying()) return { text: position(preview ? 'Preview' : 'Playing') };
    if (!settings.on && !preview) return { text: 'Music is off.' };
    if (!buffer) return { text: 'Loading the song…' };
    if (pending) return { text: 'Another geometry tab is in charge of the music.' };
    if (settings.mode === 'song') return { text: songOn ? 'Starting…' : 'Press Play to start the song.' };
    return { text: 'The music starts with the next round. Keep this page open.' };
  }

  if (settings.on) loadSong();

  PM.music = {
    song: SONG,
    settings,
    defaults: DEFAULTS,
    presets: {},
    set,
    setTime,
    reset() { set({ ...DEFAULTS }); },
    load: loadSong,
    togglePreview,
    get previewing() { return !!preview; },
    get duration() { return buffer ? buffer.duration : 0; },
    toggleSong,
    get songOn() { return songOn; },
    blocked, sync, clock, describe, status,
    // `fn` runs when the settings, the song or the preview change.
    onChange(fn) { onChange = fn; },
  };
})();
