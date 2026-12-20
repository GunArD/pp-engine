'use strict';

/* ============================================================
 * Player Overview — the GM-side character roster
 *
 * One tab per player; only the active player's sheet is shown.
 * Every field is a plain text input / textarea, so the GM can
 * write whatever fits their system ("12/18" for HP, annotated
 * levels, free-form notes, …) — nothing is parsed or validated.
 *
 * Persistence (handled by js/ui.js):
 *  - the roster travels in the adventure's settings.json ("players")
 *  - it also lives in localStorage (sessionMeta.players) for the
 *    no-folder mode
 * Both paths go through persistMeta(); every edit here calls it.
 * ============================================================ */

const Players = (() => {

  /* ---------- state ---------- */

  let players = [];   // [{ id, name, level, xp, hp, attributes, ruestung, angriff,
                      //    modifikatoren, inventar, faehigkeiten, magie }]
  let activeId = null; // id of the player whose sheet is shown

  const ATTRIBUTES = [
    ['staerke', 'Stärke'],
    ['geschick', 'Geschick'],
    ['intelligenz', 'Intelligenz'],
    ['weisheit', 'Weisheit'],
    ['charisma', 'Charisma'],
    ['konstitution', 'Konstitution'],
  ];

  /* ---------- DOM ---------- */

  const el = {
    tabs: document.getElementById('playerTabs'),
    addBtn: document.getElementById('addPlayerBtn'),
    sheet: document.getElementById('playerSheet'),
    emptyHint: document.getElementById('playerEmptyHint'),
  };

  function newId() {
    return (crypto.randomUUID && crypto.randomUUID()) ||
      `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function active() {
    return players.find(p => p.id === activeId) || null;
  }

  function persist() {
    // Keep settings.json + localStorage in sync (defined in js/ui.js).
    if (typeof persistMeta === 'function') persistMeta();
  }

  /* ---------- model ---------- */

  const str = v => (v == null ? '' : String(v));

  function normalizePlayer(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const attrs = (raw.attributes && typeof raw.attributes === 'object') ? raw.attributes : {};
    const attributes = {};
    for (const [key] of ATTRIBUTES) attributes[key] = str(attrs[key]);
    return {
      id: str(raw.id) || newId(),
      name: str(raw.name),
      level: str(raw.level),
      xp: str(raw.xp),
      hp: str(raw.hp),
      attributes,
      ruestung: str(raw.ruestung),
      angriff: str(raw.angriff),
      modifikatoren: str(raw.modifikatoren),
      inventar: str(raw.inventar),
      faehigkeiten: str(raw.faehigkeiten),
      magie: str(raw.magie),
    };
  }

  function getField(p, path) {
    if (path.startsWith('attributes.')) return str(p.attributes[path.slice('attributes.'.length)]);
    return str(p[path]);
  }

  function setField(p, path, value) {
    if (path.startsWith('attributes.')) {
      p.attributes[path.slice('attributes.'.length)] = value;
    } else if (Object.prototype.hasOwnProperty.call(p, path)) {
      p[path] = value;
    }
  }

  /* ---------- tabs ---------- */

  function renderTabs() {
    el.tabs.innerHTML = '';
    for (const p of players) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'player-tab' + (p.id === activeId ? ' active' : '');
      tab.dataset.id = p.id;
      tab.title = p.name.trim() ? `Show ${p.name.trim()}` : 'Show this player';

      const name = document.createElement('span');
      name.className = 'player-tab-name';
      name.textContent = p.name.trim() || 'Unnamed';
      tab.appendChild(name);

      const remove = document.createElement('span');
      remove.className = 'player-tab-remove';
      remove.textContent = '✕';
      remove.title = 'Remove this player';
      // stopPropagation so removing never also switches to the tab
      remove.addEventListener('click', ev => {
        ev.stopPropagation();
        removePlayer(p.id);
      });
      tab.appendChild(remove);

      tab.addEventListener('click', () => selectPlayer(p.id));
      el.tabs.appendChild(tab);
    }
    el.tabs.classList.toggle('hidden', players.length === 0);
  }

  /* ---------- sheet ---------- */

  function makeTextField(p, path, label, spanClass) {
    const wrap = document.createElement('label');
    wrap.className = 'player-field ' + spanClass;

    const lab = document.createElement('span');
    lab.className = 'player-field-label';
    lab.textContent = label;

    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.field = path;
    input.value = getField(p, path);

    wrap.append(lab, input);
    return wrap;
  }

  function makeTextArea(p, path, label) {
    const wrap = document.createElement('label');
    wrap.className = 'player-field player-field-area pf-half';

    const lab = document.createElement('span');
    lab.className = 'player-field-label';
    lab.textContent = label;

    const area = document.createElement('textarea');
    area.dataset.field = path;
    area.value = getField(p, path);
    area.rows = 5;

    wrap.append(lab, area);
    return wrap;
  }

  /* Rebuild the sheet for the active player. Only called on add / remove /
   * switch — never while typing, so focus is never lost. Field edits go
   * through the delegated 'input' listener below. */
  function renderSheet() {
    const p = active();
    el.sheet.innerHTML = '';
    el.sheet.classList.toggle('hidden', !p);
    el.emptyHint.classList.toggle('hidden', !!p);
    if (!p) return;

    const grid = document.createElement('div');
    grid.className = 'player-sheet-grid';

    const textFields = [
      ['name', 'Name', 'pf-wide'],
      ['level', 'Level', 'pf-third'],
      ['xp', 'XP', 'pf-third'],
      ['hp', 'HP', 'pf-third'],
      ...ATTRIBUTES.map(([key, label]) => [`attributes.${key}`, label, 'pf-third']),
      ['ruestung', 'Rüstung', 'pf-half'],
      ['angriff', 'Angriff', 'pf-half'],
    ];
    for (const [path, label, span] of textFields) {
      grid.appendChild(makeTextField(p, path, label, span));
    }

    const areas = [
      ['modifikatoren', 'Modifikatoren'],
      ['inventar', 'Inventar'],
      ['faehigkeiten', 'Fähigkeiten'],
      ['magie', 'Magie'],
    ];
    for (const [path, label] of areas) {
      grid.appendChild(makeTextArea(p, path, label));
    }

    el.sheet.appendChild(grid);
  }

  /* One delegated listener for every field of the active sheet. */
  el.sheet.addEventListener('input', ev => {
    const path = ev.target && ev.target.dataset ? ev.target.dataset.field : null;
    if (!path) return;
    const p = active();
    if (!p) return;
    setField(p, path, ev.target.value);
    if (path === 'name') {
      renderTabs(); // tab label follows the name live
      if (typeof playerRenamed === 'function') playerRenamed(p.id, ev.target.value);
    }
    persist();
  });

  /* ---------- add / remove / switch ---------- */

  function addPlayer() {
    const p = normalizePlayer({ id: newId(), name: `Player ${players.length + 1}` });
    players.push(p);
    activeId = p.id;
    renderTabs();
    renderSheet();
    persist();
    // every player owns a linked token on the player screen (js/ui.js)
    if (typeof playerAdded === 'function') playerAdded(p.id, p.name);
    // jump straight into the fresh sheet's name field
    const nameInput = el.sheet.querySelector('input[data-field="name"]');
    if (nameInput) { nameInput.focus(); nameInput.select(); }
  }

  /* Undoable for a few seconds (js/toast.js): the sheet and the player's
   * linked tokens come back exactly as they were. */
  function removePlayer(id) {
    const idx = players.findIndex(p => p.id === id);
    if (idx < 0) return;
    const [player] = players.splice(idx, 1);
    if (activeId === id) {
      // keep the viewer on a neighbouring player when possible
      activeId = players.length ? players[Math.min(idx, players.length - 1)].id : null;
    }
    renderTabs();
    renderSheet();
    persist();
    // the player's linked token goes with them (js/ui.js)
    const removedTokens = typeof playerRemoved === 'function' ? playerRemoved(id) : [];
    if (typeof Toast === 'object' && Toast) {
      Toast.undo(`Removed player «${player.name || 'unnamed'}»`, {
        undo: () => restorePlayer(player, idx, removedTokens),
      });
    }
  }

  function restorePlayer(player, idx, removedTokens) {
    if (players.some(p => p.id === player.id)) return;
    players.splice(Math.min(idx, players.length), 0, player);
    activeId = player.id;
    renderTabs();
    renderSheet();
    persist();
    if (typeof playerRestored === 'function') playerRestored(removedTokens);
  }

  function selectPlayer(id) {
    if (activeId === id) return;
    activeId = id;
    renderTabs();
    renderSheet();
  }

  el.addBtn.addEventListener('click', addPlayer);

  /* ---------- public API (used by js/ui.js) ---------- */

  return {
    /** A copy of the roster, shaped for settings.json / localStorage. */
    getArray() {
      return players.map(p => ({
        id: p.id,
        name: p.name,
        level: p.level,
        xp: p.xp,
        hp: p.hp,
        attributes: { ...p.attributes },
        ruestung: p.ruestung,
        angriff: p.angriff,
        modifikatoren: p.modifikatoren,
        inventar: p.inventar,
        faehigkeiten: p.faehigkeiten,
        magie: p.magie,
      }));
    },
    /** Replace the roster (folder load / session restore). */
    setPlayers(list) {
      players = (Array.isArray(list) ? list : []).map(normalizePlayer).filter(Boolean);
      activeId = players.length ? players[0].id : null;
      renderTabs();
      renderSheet();
      // an older save may carry a roster without linked tokens — top them up
      if (typeof ensurePlayerTokens === 'function') ensurePlayerTokens();
    },
    count() { return players.length; },
  };
})();
