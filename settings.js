// The game settings dialog on the geometry page: squash sound, fly buzz, trap
// swarm, round tones and music. The settings themselves live in game.js and
// music.js, which save them in localStorage for every page; this is only the
// controls.

(() => {
  const dialog = document.getElementById('settings');

  // One tab's inputs. Each is marked data-setting="key"; changes save
  // straight away and reach every tab. `api` is PM.game.sound, PM.game.swarm
  // and so on; `onPick` runs after a preset is picked or a slider let go (to
  // play the sound).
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
    window.addEventListener('storage', (e) => { if (e.key === storageKey) setTimeout(show); }); // another geometry tab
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

  // Music (music.js). The shared panel code handles on/off and the volume;
  // the mode and the start and stop times are wired here.
  settingsPanel('music', PM.music, 'pm:music');
  const musicModeEl = document.getElementById('music-mode');
  const musicPlayEl = document.getElementById('music-play');
  const soundBlockedEl = document.getElementById('sound-blocked'); // in the sidebar
  const musicTimes = [...document.querySelectorAll('#music .music-time')].map((row) => ({
    row, key: row.dataset.time, range: row.querySelector('[type="range"]'), text: row.querySelector('[type="text"]'),
  }));
  document.getElementById('music-name').textContent = PM.music.song.name;
  function showMusic() {
    const { settings: s, duration } = PM.music;
    musicModeEl.value = s.mode;
    for (const { row, key, range, text } of musicTimes) {
      row.hidden = s.mode === 'song' || (key === 'stop' && s.mode !== 'section');
      range.disabled = !duration;
      range.max = duration || 600;
      range.value = s[key];
      if (document.activeElement !== text) text.value = PM.music.clock(s[key]);
    }
    document.getElementById('music-crush').hidden = !s.crush;
    // Whole-song mode really plays; the round modes only have a preview.
    const song = s.mode === 'song';
    musicPlayEl.textContent = song ? (PM.music.songOn ? '■ Stop' : '▶ Play') : PM.music.previewing ? '■ Stop preview' : '▶ Preview';
    musicPlayEl.title = song ? 'Play the whole song, over and over' : 'Hear what a round will sound like';
    musicPlayEl.disabled = song && !s.on;
    showMusicStatus();
  }
  function showMusicStatus() {
    document.getElementById('music-summary').textContent = PM.music.describe();
    const st = PM.music.status();
    const el = document.getElementById('music-status');
    el.textContent = st.text;
    el.classList.toggle('warn', !!st.warn);
  }
  musicModeEl.onchange = () => PM.music.set({ mode: musicModeEl.value });
  musicPlayEl.onclick = () => (PM.music.settings.mode === 'song' ? PM.music.toggleSong() : PM.music.togglePreview());
  for (const { key, range, text } of musicTimes) {
    range.oninput = () => PM.music.setTime(key, +range.value);
    // "1:23.5", or just seconds. Anything else goes back to what it was.
    text.onchange = () => {
      const m = text.value.trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
      if (m) PM.music.setTime(key, (+m[1] || 0) * 60 + +m[2]);
      text.value = PM.music.clock(PM.music.settings[key]);
    };
    text.onblur = showMusic;
  }
  PM.music.onChange(showMusic);
  setInterval(() => {
    if (dialog.open) showMusicStatus();
    soundBlockedEl.hidden = !PM.music.blocked();
  }, 500);
  showMusic();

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
  document.getElementById('settings-open').onclick = () => {
    dialog.showModal();
    showMusicStatus();
    PM.music.load(); // even when off: the time sliders need the song's length
  };
  // Closing it ends a preview (but not the whole song).
  dialog.addEventListener('close', () => { if (PM.music.previewing) PM.music.togglePreview(); });
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // the backdrop
})();
