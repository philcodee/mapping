// High-score list, for a laptop next to the game.
//
// This page only listens: it never sends on the game's BroadcastChannel and
// never writes any of the game's `pm:` keys, so it can't change the round,
// the geometry or anything on the projector and camera pages. It must be
// open in the same browser (and at the same web address) as the game.
//
// When a round runs to the end (game.js calls PM.finishRound: `running`
// goes false but `endsAt` is kept; a round stopped early has endsAt 0), its
// score is added here waiting for initials. Scores are saved under their
// own key, not `pm:...`, so saving or loading a settings file neither
// includes nor wipes them.

(() => {
  const SCORES_KEY = 'flyscores:list';     // [{ id, score, initials, at }]
  const LAST_KEY = 'flyscores:lastRound';   // endsAt of the last round taken

  // ---- Pixel font ---------------------------------------------------------
  // The game's 3×5 font (FONT in shared.js, copied so this page needn't load
  // shared.js), plus the letters and marks it doesn't use, so any initials
  // can be drawn.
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
    // Not in the game:
    F: '111100110100100', J: '001001001101010', K: '101101110101101', Q: '010101101110011',
    V: '101101101101010', X: '101101010101101', Z: '111001010100111',
    '.': '000000000000010', ',': '000000000010100', '+': '000010111010000',
    '_': '000000000000111', '?': '111001010000010', '/': '001001010100100',
  };

  // One colour, the projected scoreboard's blue, in a few shades.
  const COLOR = { blue: '#6474ff', light: '#aab4ff', dim: '#3a47b8' };

  // `text` drawn in the pixel font, `s` screen pixels per font pixel.
  function pix(text, s = 4, color = COLOR.blue) {
    const t = String(text).toUpperCase();
    const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
    const cols = Math.max(1, t.length * 4 - 1);
    const c = document.createElement('canvas');
    c.className = 'pix';
    c.width = cols * s * dpr;
    c.height = 5 * s * dpr;
    c.style.width = cols * s + 'px';
    c.style.height = 5 * s + 'px';
    c.setAttribute('role', 'img');
    c.setAttribute('aria-label', text);
    const ctx = c.getContext('2d');
    ctx.fillStyle = color;
    const k = s * dpr;
    [...t].forEach((ch, i) => {
      const g = FONT[ch];
      if (!g) return; // a space, or a mark the font hasn't got
      for (let gy = 0; gy < 5; gy++) {
        for (let gx = 0; gx < 3; gx++) if (g[gy * 3 + gx] === '1') ctx.fillRect((i * 4 + gx) * k, gy * k, k, k);
      }
    });
    return c;
  }

  // Elements marked data-pix="TEXT" data-s="N" in the page.
  document.querySelectorAll('[data-pix]').forEach((el) => {
    el.replaceChildren(pix(el.dataset.pix, +el.dataset.s || 4, COLOR.blue));
  });
  document.getElementById('title').replaceChildren(pix('HIGH SCORES', 10, COLOR.blue));
  document.getElementById('hint').replaceChildren(pix('TYPE YOUR INITIALS, PRESS ENTER', 3, COLOR.dim));
  document.getElementById('board-empty').replaceChildren(pix('NO SCORES YET', 4, COLOR.dim));

  // The title's flies flap their wings, like the ones on the wall.
  const flies = document.querySelectorAll('.title .fly');
  let flap = 0;
  setInterval(() => {
    flap ^= 1;
    flies.forEach((f) => { f.src = flap ? 'art/fly-flying.svg' : 'art/fly.svg'; });
  }, 140);

  // ---- Scores -------------------------------------------------------------
  const load = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (err) { return fallback; }
  };
  const save = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* storage unavailable */ }
  };

  let scores = load(SCORES_KEY, []);
  let freshId = null;   // the entry just named, highlighted on the board
  const drafts = {};    // initials being typed, by entry id, kept across redraws

  const persist = () => save(SCORES_KEY, scores);

  // A round that has just finished becomes a new entry waiting for initials.
  function takeRound(r) {
    if (!r || r.running || !r.endsAt) return;
    if (r.endsAt <= (load(LAST_KEY, 0) || 0)) return; // already taken (or older)
    save(LAST_KEY, r.endsAt);
    scores.push({ id: r.endsAt, score: r.score || 0, initials: '', at: Date.now() });
    persist();
    render();
  }

  // ---- Listening to the game ----------------------------------------------
  // The channel carries the round to open tabs at once; the storage event
  // is a backup (localStorage is written with every publish).
  const channel = new BroadcastChannel('projection-mapping');
  channel.onmessage = (e) => {
    const { topic, data } = e.data || {};
    if (topic === 'round') takeRound(data);
  };
  window.addEventListener('storage', (e) => {
    if (e.key === 'pm:round' && e.newValue) {
      try { takeRound(JSON.parse(e.newValue)); } catch (err) { /* ignore */ }
    }
    if (e.key === SCORES_KEY) { scores = load(SCORES_KEY, []); render(); } // another scores tab
  });

  // ---- Drawing ------------------------------------------------------------
  const pendingEl = document.getElementById('pending');
  const rowsEl = document.getElementById('rows');
  const emptyEl = document.getElementById('board-empty');

  const clean = (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
  const timeOf = (ms) => {
    const d = new Date(ms);
    return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  function button(text, cls, title, onClick, s = 3) {
    const b = document.createElement('button');
    b.className = 'pbtn ' + cls;
    b.title = title;
    b.append(pix(text, s, COLOR.blue));
    b.addEventListener('click', onClick);
    return b;
  }

  // Three arcade-style letter slots over a hidden text box.
  function nameEntry(s, commit) {
    const wrap = document.createElement('label');
    wrap.className = 'name';
    const slots = [0, 1, 2].map(() => {
      const span = document.createElement('span');
      span.className = 'slot';
      wrap.append(span);
      return span;
    });
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 3;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.dataset.id = s.id;
    input.setAttribute('aria-label', 'Your initials');
    input.value = drafts[s.id] || '';
    wrap.append(input);
    const draw = () => {
      const v = clean(input.value);
      if (input.value !== v) input.value = v;
      drafts[s.id] = v;
      slots.forEach((span, i) => {
        span.classList.toggle('cur', i === Math.min(v.length, 2) && v.length < 3);
        span.replaceChildren(pix(v[i] || ' ', 9, COLOR.light));
      });
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
    input.addEventListener('focus', () => wrap.classList.add('focus'));
    input.addEventListener('blur', () => wrap.classList.remove('focus'));
    draw();
    return { wrap, input };
  }

  function render() {
    // Waiting for initials: newest first, the newest one focused.
    const waiting = scores.filter((s) => !s.initials).sort((a, b) => b.id - a.id);
    const focused = document.activeElement && document.activeElement.dataset.id;
    pendingEl.replaceChildren(...waiting.map((s) => {
      const row = document.createElement('div');
      row.className = 'entry box';
      const commit = () => {
        const ini = clean(name.input.value);
        if (!ini) { name.input.focus(); return; }
        s.initials = ini;
        delete drafts[s.id];
        freshId = s.id;
        persist();
        render();
      };
      const name = nameEntry(s, commit);
      const left = document.createElement('div');
      left.className = 'left';
      left.append(pix('SCORE', 3, COLOR.dim), pix(s.score, 10, COLOR.light));
      const spacer = document.createElement('span');
      spacer.className = 'spacer';
      row.append(left, spacer, name.wrap,
        button('OK', 'go', 'Save (Enter)', commit, 4),
        button('X', 'quiet', 'Throw this score away', () => remove(s.id)));
      return row;
    }));
    const keep = focused && pendingEl.querySelector(`input[data-id="${focused}"]`);
    (keep || pendingEl.querySelector('input'))?.focus();

    // The board: highest first, the earlier score wins a tie.
    const named = scores.filter((s) => s.initials).sort((a, b) => b.score - a.score || a.id - b.id);
    emptyEl.hidden = named.length > 0;
    rowsEl.replaceChildren(...named.map((s, i) => {
      const color = i < 3 ? COLOR.light : COLOR.blue; // the top three brighter
      const row = document.createElement('div');
      row.className = 'row' + (s.id === freshId ? ' fresh' : '');
      const rank = document.createElement('span');
      rank.append(pix(String(i + 1), 5, color));
      const ini = document.createElement('span');
      ini.className = 'ini';
      ini.append(pix(s.initials, 7, color));
      if (i === 0) {
        const crown = document.createElement('img');
        crown.className = 'sprite';
        crown.src = 'art/fly.svg';
        crown.alt = '';
        ini.append(crown);
      }
      const score = document.createElement('span');
      score.className = 'score';
      score.append(pix(s.score, 7, color));
      const time = document.createElement('span');
      time.className = 'time';
      time.append(pix(timeOf(s.at), 3, COLOR.blue));
      row.append(rank, ini, score, time, button('X', 'quiet', 'Delete this score', () => remove(s.id), 3));
      return row;
    }));
  }

  function remove(id) {
    scores = scores.filter((s) => s.id !== id);
    delete drafts[id];
    persist();
    render();
  }

  document.getElementById('clear').addEventListener('click', () => {
    if (!scores.length || !confirm('Delete every score?')) return;
    scores = [];
    persist();
    render();
  });

  // Opening the page picks up the last finished round, if it's new.
  takeRound(load('pm:round', null));
  render();
})();
