'use strict';

/* ============================================================
 * UI + session persistence
 *
 * Session storage:
 *  - localStorage: fade durations, volumes, mute flags, and sound
 *    metadata ({id, name, size, lastModified} per layer)
 *  - IndexedDB: FileSystemFileHandles (Chromium) so files can be
 *    re-opened silently after a permission grant
 * ============================================================ */

const engine = new AudioEngine();

const LS_KEY = 'pp_soundboard_session';
const DB_NAME = 'pp-soundboard';
const STORE_NAME = 'handles';
const LAYERS = ['ambient', 'music', 'sfx'];
// volume/mute are persisted for the three audio layers
const VOLUME_LAYERS = LAYERS;

/* ---------- in-memory sound libraries ---------- */
// layer -> array of { id, name, buffer }
const sounds = { ambient: [], music: [], sfx: [] };

/* ---------- in-memory visuals (lazy: File + object URL, no decode) ---------- */
// array of { id, name, file, url, kind: 'image'|'pdf' }
let visuals = [];
let shownVisualId = null; // id of the visual currently on the player screen
let blackoutActive = false; // blackout overlay state (independent toggle)
let playerWin = null;     // popup window reference (null / .closed when gone)

/* ---------- player tokens (source of truth lives here) ---------- */
// { id, name, color, shape, x, y } — x/y are 0–100 (% of the player window)
let tokens = [];
let tokenSize = 48; // px, slider-controlled
let tokensLayerVisible = true;

/* ---------- active adventure folder (portable setup) ---------- */
const ADVENTURE_KEY = '__adventure_dir';
let activeDirHandle = null;
let fallbackFolderLoaded = false; // true when a folder was loaded via the read-only <input webkitdirectory> path
let settingsWriteTimer = null;
const supportsFolders = typeof window.showDirectoryPicker === 'function';

/* ---------- IndexedDB helpers ---------- */
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idbPut(handle, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(handle, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- session metadata (localStorage) ---------- */
function loadSessionMeta() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY)) || { sounds: {} };
  } catch (e) {
    return { sounds: {} };
  }
}

function saveSessionMeta(meta) {
  localStorage.setItem(LS_KEY, JSON.stringify(meta));
}

let sessionMeta = loadSessionMeta();
if (!sessionMeta.sounds) sessionMeta.sounds = {};
for (const layer of LAYERS) {
  if (!sessionMeta.sounds[layer]) sessionMeta.sounds[layer] = [];
}

function persistMeta() {
  // rebuild metadata lists from memory
  for (const layer of LAYERS) {
    sessionMeta.sounds[layer] = sounds[layer].map(s => ({
      id: s.id,
      name: s.name,
    }));
  }
  sessionMeta.visuals = visuals.map(v => ({ id: v.id, name: v.name }));
  sessionMeta.tokens = tokens.map(t => ({ ...t }));
  sessionMeta.tokenSize = tokenSize;
  sessionMeta.players = Players.getArray();
  sessionMeta.grimoire = {
    owned: Grimoire.getOwnedArray(),
    targetLevel: Grimoire.getTargetLevel(),
    falloff: Grimoire.getFalloff(),
    revealDelay: Grimoire.getRevealDelay(),
    revealSound: Grimoire.getRevealSound(),
    shop: Shop.getState(),
  };
  sessionMeta.ambientFade = engine.ambient.fadeSeconds;
  sessionMeta.musicFade = engine.music.fadeSeconds;
  sessionMeta.volumes = currentVolumes;
  sessionMeta.muted = currentMuted;
  sessionMeta.masterVolume = currentMasterVolume;
  saveSessionMeta(sessionMeta);
  updateRestoreBtn();
  scheduleSettingsWrite();
}

/* ---------- volumes / mute ---------- */
const currentVolumes = { ambient: 0.8, music: 0.7, sfx: 1 };
const currentMuted = { ambient: false, music: false, sfx: false };
let currentMasterVolume = 1;

function applyMasterVolume(v) {
  const t = engine.ctx.currentTime;
  const g = engine.master.gain;
  g.cancelScheduledValues(t);
  g.setValueAtTime(g.value, t);
  g.linearRampToValueAtTime(v, t + 0.05);
}

function applyVolume(layer) {
  const v = currentMuted[layer] ? 0 : currentVolumes[layer];
  if (layer === 'sfx') engine.sfx.setVolume(v);
  else engine[layer].setVolume(v);
}

/* ---------- status line ---------- */
/* File name without its extension, for chips and labels ("Taverne.mp3" →
 * "Taverne"); the full name stays in the tooltip. */
function displayName(name) {
  const n = String(name == null ? '' : name);
  return n.replace(/\.[a-z0-9]{2,5}$/i, '') || n;
}

function setStatus(msg) {
  // status messages show as a toast (js/toast.js)
  Toast.info(msg);
}

/* ---------- restoring saved sessions ---------- */
const restoreBtn = document.getElementById('restoreBtn');

function hasSavedSession() {
  return LAYERS.some(layer => sessionMeta.sounds[layer].length > 0);
}

function updateRestoreBtn() {
  // when a folder is active, the folder *is* the session; hide the button
  restoreBtn.classList.toggle('hidden', !hasSavedSession() || !!activeDirHandle);
}

async function ensureReadPermission(handle) {
  if (!handle) return false;
  const opts = { mode: 'read' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  try {
    return (await handle.requestPermission(opts)) === 'granted';
  } catch (e) {
    return false;
  }
}

restoreBtn.addEventListener('click', async () => {
  restoreBtn.disabled = true;
  setStatus('Restoring session…');
  let restored = 0;
  let missing = 0;

  for (const layer of LAYERS) {
    for (const meta of sessionMeta.sounds[layer]) {
      try {
        const handle = await idbGet(meta.id);
        if (!handle || !(await ensureReadPermission(handle))) {
          missing++;
          continue;
        }
        const file = await handle.getFile();
        const buf = await engine.decode(await file.arrayBuffer());
        addSound(layer, { id: meta.id, name: meta.name, buffer: buf }, false);
        restored++;
      } catch (e) {
        missing++;
      }
    }
  }

  restoreBtn.disabled = false;
  if (restored > 0) {
    setStatus(`Restored ${restored} sound(s)` + (missing ? `, ${missing} unavailable` : ''));
  } else {
    setStatus('No saved sounds could be restored — add files manually.');
  }
  updateRestoreBtn();
});

/* ---------- adding sounds ---------- */
function addSound(layer, sound, persist = true) {
  sounds[layer].push(sound);
  renderList(layer);
  if (persist) persistMeta();
}

async function handleFiles(layer, fileList) {
  const files = Array.from(fileList).filter(f =>
    f.type.startsWith('audio/') || /\.(wav|mp3|ogg|oga|flac|m4a|aac|webm|opus)$/i.test(f.name)
  );
  if (files.length === 0) {
    setStatus('No audio files found in the drop.');
    return;
  }
  engine.resume();
  setStatus(`Decoding ${files.length} file(s)…`);

  let ok = 0;
  for (const file of files) {
    try {
      const buf = await engine.decode(await file.arrayBuffer());
      const id = (crypto.randomUUID && crypto.randomUUID()) ||
        `${Date.now()}-${Math.random().toString(36).slice(2)}`;

      // Persist the file handle when the browser supports it (Chromium),
      // so sessions can be restored without re-picking files.
      if (file.kind === 'file' && 'getAsFileSystemHandle' in file) {
        try {
          const handle = await file.getAsFileSystemHandle();
          if (handle && handle.kind === 'file') await idbPut(handle, id);
        } catch (e) { /* handle persistence unavailable; session meta still saved */ }
      }

      addSound(layer, { id, name: file.name, buffer: buf });
      ok++;
    } catch (e) {
      setStatus(`Could not decode "${file.name}" — unsupported format?`);
    }
  }
  if (ok > 0) setStatus(`Added ${ok} sound(s) to ${layer}.`);
}

/* ---------- rendering ---------- */
function renderList(layer) {
  if (layer === 'sfx') return renderSfxGrid();
  if (layer === 'visuals') return renderVisualGrid();
  renderLoopList(layer);
}

function renderLoopList(layer) {
  const ul = document.getElementById(`list-${layer}`);
  ul.innerHTML = '';
  const activeName = layer === 'ambient' ? engine.ambient.currentName : engine.music.currentName;

  sounds[layer].forEach(sound => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'sound-btn' + (sound.name === activeName ? ' playing' : '');
    btn.textContent = displayName(sound.name);
    btn.title = `${sound.name}\n` + (sound.name === activeName ? 'Click to stop' : 'Click to play');
    btn.addEventListener('click', () => {
      engine.resume();
      if (sound.name === activeName) {
        engine[layer].stop();
      } else {
        engine[layer].play(sound.buffer, sound.name);
      }
      renderLoopList(layer);
    });

    const del = document.createElement('button');
    del.className = 'remove-btn';
    del.textContent = '✕';
    del.title = 'Remove';
    del.addEventListener('click', async () => {
      removeSound(layer, sound);
    });

    li.append(btn, del);
    ul.appendChild(li);
  });
}

function renderSfxGrid() {
  const grid = document.getElementById('list-sfx');
  grid.innerHTML = '';
  sounds.sfx.forEach(sound => {
    const btn = document.createElement('button');
    btn.className = 'sfx-btn';
    btn.textContent = displayName(sound.name);
    btn.title = `${sound.name}\nClick to trigger (stacks with repeats) · right-click to stop all instances`;
    btn.addEventListener('click', () => {
      engine.resume();
      engine.sfx.trigger(sound.buffer, sound.id);
    });
    btn.addEventListener('contextmenu', e => {
      e.preventDefault();
      const stopped = engine.sfx.stopSound(sound.id);
      setStatus(stopped > 0
        ? `Stopped ${stopped} instance(s) of "${sound.name}"`
        : `"${sound.name}" is not playing`);
    });
    grid.appendChild(btn);
  });
  // the shop's Verkauft-sound and the grimoire's reveal-sound dropdowns
  // list the loaded sound effects
  if (typeof Shop === 'object' && Shop) Shop.refreshSoldSoundOptions();
  if (typeof Grimoire === 'object' && Grimoire) Grimoire.refreshRevealSoundOptions();
}

/* Names of the loaded sound effects (⚙ Settings → Shop · Verkauft sound,
 * Grimoire reveal · Reveal sound). */
function sfxSoundNames() {
  return sounds.sfx.map(s => s.name);
}

/* Fire a loaded sound effect by file name, exactly like its SFX button
 * (fire and forget, stacks, SFX volume / mute apply). */
function triggerSfxByName(name) {
  const sound = name ? sounds.sfx.find(s => s.name === name) : null;
  if (!sound) return false;
  engine.resume();
  engine.sfx.trigger(sound.buffer, sound.id);
  return true;
}

/* Removal is undoable for a few seconds (js/toast.js); the stored file
 * handle is only deleted once the undo window has passed. */
function removeSound(layer, sound) {
  const idx = sounds[layer].findIndex(s => s.id === sound.id);
  if (idx < 0) return;
  sounds[layer].splice(idx, 1);
  renderList(layer);
  persistMeta();
  Toast.undo(`Removed «${displayName(sound.name)}»`, {
    undo() {
      if (sounds[layer].some(s => s.id === sound.id)) return;
      sounds[layer].splice(Math.min(idx, sounds[layer].length), 0, sound);
      renderList(layer);
      persistMeta();
    },
    commit() { idbDelete(sound.id).catch(() => { /* ignore */ }); },
  });
}

/* ---------- visuals: library, player window, rendering ---------- */

/* Accepts either a File or a FileSystemFileHandle and produces the
 * in-memory visual entry ({ id, name, file, url, kind }). */
async function makeVisual(name, entry) {
  const file = (entry && typeof entry.getFile === 'function')
    ? await entry.getFile()
    : entry;
  const kind = /\.pdf$/i.test(name) ? 'pdf' : 'image';
  return {
    id: `visuals:${name}`,
    name,
    file,
    url: URL.createObjectURL(file),
    kind,
  };
}

/* Undoable; the object URL is only revoked once the undo window has passed.
 * A restored visual comes back as not shown. */
function removeVisual(visual) {
  const idx = visuals.indexOf(visual);
  if (idx < 0) return;
  visuals.splice(idx, 1);
  if (shownVisualId === visual.id) {
    shownVisualId = null;
    sendToPlayer({ type: 'clear' });
    updateTokenStageBackground();
  }
  renderVisualGrid();
  persistMeta();
  Toast.undo(`Removed «${displayName(visual.name)}»`, {
    undo() {
      if (visuals.includes(visual)) return;
      visuals.splice(Math.min(idx, visuals.length), 0, visual);
      renderVisualGrid();
      persistMeta();
    },
    commit() { try { URL.revokeObjectURL(visual.url); } catch (e) { /* ignore */ } },
  });
}

async function handleVisualFiles(fileList) {
  const files = Array.from(fileList).filter(isVisualFile);
  if (files.length === 0) {
    setStatus('No image/PDF files found in the drop.');
    return;
  }
  const results = await Promise.allSettled(files.map(f => makeVisual(f.name, f)));
  visuals.push(...results.filter(r => r.status === 'fulfilled').map(r => r.value));
  renderVisualGrid();
  persistMeta();
  setStatus(`Added ${files.length} visual(s).`);
}

function renderVisualGrid() {
  const grid = document.getElementById('list-visuals');
  grid.innerHTML = '';
  visuals.forEach(visual => {
    const item = document.createElement('div');
    item.className = 'visual-item' + (visual.id === shownVisualId ? ' showing' : '');

    const btn = document.createElement('button');
    btn.className = 'visual-btn' + (visual.id === shownVisualId ? ' active' : '');
    btn.title = visual.id === shownVisualId
      ? `"${visual.name}" is on the player screen — click to clear`
      : `Show "${visual.name}" on the player screen`;
    if (visual.kind === 'image') {
      const thumb = document.createElement('img');
      thumb.src = visual.url;
      thumb.alt = '';
      btn.appendChild(thumb);
    } else {
      const icon = document.createElement('span');
      icon.className = 'visual-icon';
      icon.textContent = '▤';
      btn.appendChild(icon);
    }
    const label = document.createElement('span');
    label.className = 'visual-label';
    label.textContent = displayName(visual.name);
    btn.appendChild(label);
    if (visual.id === shownVisualId) {
      const on = document.createElement('span');
      on.className = 'visual-on-screen';
      on.textContent = '● on screen';
      btn.appendChild(on);
    }
    btn.addEventListener('click', () => toggleVisualOnPlayer(visual));

    const del = document.createElement('button');
    del.className = 'remove-btn visual-remove';
    del.textContent = '✕';
    del.title = `Remove "${visual.name}"`;
    del.addEventListener('click', () => removeVisual(visual));

    item.append(btn, del);
    grid.appendChild(item);
  });
  updatePlayerStateHint();
}

function updateTokenStageBackground() {
  const stage = document.getElementById('tokenStage');
  if (!stage) return;
  
  if (shownVisualId) {
    const visual = visuals.find(v => v.id === shownVisualId);
    if (visual && visual.kind === 'image') {
      stage.style.backgroundImage = `url(${visual.url})`;
    } else {
      stage.style.backgroundImage = 'none';
    }
  } else {
    stage.style.backgroundImage = 'none';
  }
}

function toggleVisualOnPlayer(visual) {
  if (shownVisualId === visual.id) {
    // clicking the shown visual clears the player screen (like looping audio)
    shownVisualId = null;
    sendToPlayer({ type: 'clear' });
    updateTokenStageBackground();
  } else {
    shownVisualId = visual.id;
    if (!sendToPlayer({ type: 'show', url: visual.url, name: visual.name, kind: visual.kind })) {
      // player window isn't open — open it; the player-ready handler
      // re-sends whatever is shown once it announces itself
      openPlayerWindow();
    }
    updateTokenStageBackground();
  }
  renderVisualGrid();
}

/* ---------- player window management ---------- */

function playerIsOpen() {
  return !!playerWin && !playerWin.closed;
}

function sendToPlayer(msg) {
  if (!playerIsOpen()) return false;
  try {
    playerWin.postMessage(msg, '*');
    return true;
  } catch (e) {
    return false;
  }
}

function openPlayerWindow() {
  if (playerIsOpen()) {
    playerWin.focus();
    return;
  }
  playerWin = window.open('player.html', 'ppPlayer', 'width=1280,height=800');
  if (!playerWin) {
    setStatus('Could not open the player window — check popup blocker settings.');
  }
}

/* Screen toggle: open / raise the player window, or close it again. */
document.getElementById('playerBtn').addEventListener('click', () => {
  if (playerIsOpen()) {
    playerWin.close();
  } else {
    openPlayerWindow();
  }
  updatePlayerStateHint();
});

const blackoutBtn = document.getElementById('blackoutBtn');

/* Blackout is an independent toggle: it obscures everything on the player
 * screen until toggled off again. Content keeps changing underneath. */
blackoutBtn.addEventListener('click', () => {
  blackoutActive = !blackoutActive;
  if (!sendToPlayer({ type: 'blackout', active: blackoutActive })) {
    blackoutActive = !blackoutActive; // revert — nothing to talk to
    setStatus('Player window is not open.');
  }
  updateBlackoutBtn();
});

document.getElementById('clearScreenBtn').addEventListener('click', () => {
  if (!sendToPlayer({ type: 'clear' })) {
    setStatus('Player window is not open.');
    return;
  }
  shownVisualId = null;
  renderVisualGrid();
  updateTokenStageBackground();
  setTokensLayerVisible(false); // Clear also makes the players invisible
});

function updateBlackoutBtn() {
  blackoutBtn.classList.toggle('active', blackoutActive);
  blackoutBtn.textContent = blackoutActive ? '█ Un-blackout' : '█ Blackout';
}

/* The player window announces itself on load; reply with whatever is
 * currently shown so reopening restores the scene. */
window.addEventListener('message', e => {
  const d = e.data;
  if (!d || d.type !== 'player-ready') return;
  if (playerWin && e.source === playerWin) {
    const visual = visuals.find(v => v.id === shownVisualId);
    if (visual) {
      sendToPlayer({ type: 'show', url: visual.url, name: visual.name, kind: visual.kind });
    }
    if (blackoutActive) {
      sendToPlayer({ type: 'blackout', active: true });
    }
    syncTokensToPlayer();
    sendToPlayer({ type: 'theme', theme: document.documentElement.dataset.theme || 'dark-ages' });
    // Re-sync an in-flight grimoire reveal: face-down if the delay hasn't
    // elapsed yet, already-turned if it has.
    if (grimoireRevealActive) {
      const due = grimoireRevealRevealed ||
        (Date.now() - grimoireRevealStartedAt) >= grimoireRevealDelay * 1000;
      sendToPlayer({ type: 'grimoire-overlay', cards: grimoireRevealCards.map(toOverlayCard), revealed: due });
    }
    if (shopActive) sendShopOverlay(true);
    updatePlayerStateHint();
  }
});

/* Keep the player-button / hint state in sync when the window is closed. */
setInterval(updatePlayerStateHint, 2000);

function updatePlayerStateHint() {
  const hint = document.getElementById('playerState');
  const btn = document.getElementById('playerBtn');
  if (!hint || !btn) return;
  if (typeof Layout === 'object' && Layout) Layout.setTabFlag('visuals', playerIsOpen());
  if (playerIsOpen()) {
    btn.classList.add('active-player');
    btn.textContent = '▣ Screen: on';
    const visual = visuals.find(v => v.id === shownVisualId);
    hint.textContent = visual ? `Showing: ${visual.name}` : 'Player window open';
  } else {
    btn.classList.remove('active-player');
    btn.textContent = '▣ Screen: off';
    hint.textContent = '';
  }
}

/* ---------- Unholy Grimoire player-screen reveal ---------- */

/* Starting a reveal fires the chosen reveal sound (a loaded SFX, see
 * Grimoire.playRevealSound) — the other audio keeps playing untouched. */
let grimoireRevealActive = false;
let shopActive = false; // grimoire shop open on the player screen (see below)
let grimoireRevealTimer = null;
let grimoireRevealCards = [];
let grimoireRevealDelay = 8;
let grimoireRevealStartedAt = 0;
let grimoireRevealRevealed = false;

/* Status dot on the Grimoire tab: a reveal runs or a shop is open. */
function updateGrimoireTabFlag() {
  if (typeof Layout === 'object' && Layout) Layout.setTabFlag('grimoire', grimoireRevealActive || shopActive);
}

function toOverlayCard(e) {
  return {
    title: e.title || '',
    type: e.type || '',
    subtype: e.subtype || '',
    level: Number.isFinite(+e.level) ? +e.level : 0,
    description: e.description || '',
    lore: e.lore || '',
  };
}

function flipGrimoireRevealCards() {
  grimoireRevealTimer = null;
  if (!grimoireRevealActive) return;
  grimoireRevealRevealed = true;
  sendToPlayer({ type: 'grimoire-reveal' });
}

function startGrimoireReveal(picks, delaySec) {
  if (!picks || !picks.length) return;
  endGrimoireReveal(null); // tear down any previous reveal first
  endShop();               // only one overlay on the player screen at a time

  grimoireRevealActive = true;
  grimoireRevealRevealed = false;
  grimoireRevealCards = picks;
  grimoireRevealDelay = Math.max(1, Math.round(+delaySec) || 8);
  grimoireRevealStartedAt = Date.now();

  updateGrimoireTabFlag();
  Grimoire.playRevealSound(); // fire and forget, like the shop's Verkauft sound

  // The overlay never clears what is underneath — it just sits on top.
  if (!playerIsOpen()) openPlayerWindow();
  sendToPlayer({ type: 'grimoire-overlay', cards: picks.map(toOverlayCard) });

  clearTimeout(grimoireRevealTimer);
  grimoireRevealTimer = setTimeout(flipGrimoireRevealCards, grimoireRevealDelay * 1000);

  Grimoire.setChoiceMode(true);
  setStatus(`The Unholy Grimoire stirs… the choices turn over in ${grimoireRevealDelay} s — click one to end the reveal.`);
}

function endGrimoireReveal(chosenTitle) {
  if (!grimoireRevealActive) return;
  grimoireRevealActive = false;
  clearTimeout(grimoireRevealTimer);
  grimoireRevealTimer = null;
  grimoireRevealCards = [];
  grimoireRevealRevealed = false;

  sendToPlayer({ type: 'grimoire-overlay-close' });
  updateGrimoireTabFlag();
  Grimoire.setChoiceMode(false);
  if (chosenTitle) setStatus(`«${chosenTitle}» — the page turns.`);
}

/* ---------- Grimoire shop on the player screen (data: js/shop.js) ---------- */

/* The open shop shows its wares face up with prices. It is a pure
 * player-screen overlay: whatever audio is playing keeps playing
 * (state: shopActive, declared with the reveal state above). */

function sendShopOverlay(instant) {
  sendToPlayer({ type: 'shop-overlay', cards: Shop.getOverlayCards(), instant: !!instant });
}

function startShop() {
  const cards = Shop.getOverlayCards();
  if (!cards.length) {
    setStatus('Nothing to sell — roll a shop or add wares first.');
    return;
  }
  endGrimoireReveal(null); // only one overlay on the player screen at a time
  if (shopActive) { sendShopOverlay(true); return; }

  shopActive = true;
  updateGrimoireTabFlag();

  if (!playerIsOpen()) openPlayerWindow();
  sendShopOverlay(false);
  Shop.setOpen(true);
  setStatus(`«${Shop.getActiveShopName()}» is open — click a ware to mark it VERKAUFT.`);
}

function endShop() {
  if (!shopActive) return;
  shopActive = false;
  sendToPlayer({ type: 'grimoire-overlay-close' });
  updateGrimoireTabFlag();
  Shop.setOpen(false);
  setStatus('The shop is closed.');
}

/* Called by js/shop.js after wares / prices / the active shop changed. */
function shopChanged() {
  if (!shopActive) return;
  if (!Shop.getOverlayCards().length) { endShop(); return; }
  sendShopOverlay(true);
}

/* Called by js/shop.js when a ware is (un)sold: animated flip on the player screen. */
function shopSoldChanged(index, sold) {
  if (shopActive) sendToPlayer({ type: 'shop-sold', index, sold: !!sold });
}

/* ---------- player tokens ---------- */

const TOKEN_SHAPES = ['circle', 'square', 'triangle', 'diamond', 'star', 'hexagon'];
const TOKEN_SHAPE_GLYPHS = { circle: '●', square: '■', triangle: '▲', diamond: '◆', star: '★', hexagon: '⬢' };
const TOKEN_PALETTE = ['#e05c5c', '#a8853c', '#5ce08a', '#e0c95c', '#5cc8e0', '#e05cb8'];

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

/* Coalesce bursts of updates into one animation frame. */
function rafThrottle(fn) {
  let queued = false, lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fn(...lastArgs); });
  };
}

function normalizeToken(t) {
  if (!t || typeof t !== 'object') return null;
  const shape = TOKEN_SHAPES.includes(t.shape) ? t.shape : 'circle';
  const color = typeof t.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(t.color) ? t.color : '#a8853c';
  return {
    id: String(t.id != null ? t.id : ''),
    playerId: String(t.playerId != null ? t.playerId : ''),
    name: String(t.name != null ? t.name : ''),
    color,
    shape,
    hidden: !!t.hidden,
    x: clamp(Number(t.x) || 0, 0, 100),
    y: clamp(Number(t.y) || 0, 0, 100),
  };
}

function syncTokensToPlayer() {
  sendToPlayer({ type: 'tokens-sync', tokens: tokens.map(t => ({ ...t })), size: tokenSize, visible: tokensLayerVisible });
}

function newTokenId() {
  return (crypto.randomUUID && crypto.randomUUID()) ||
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function makeToken(opts) {
  return {
    id: newTokenId(),
    playerId: opts.playerId || '',
    name: opts.name || '',
    color: opts.color || TOKEN_PALETTE[0],
    shape: 'circle',
    hidden: true, // new tokens enter invisible; the GM reveals them with ◉
    x: 50,
    y: 50,
  };
}

/* Where a freshly created token lands: the first at the centre, later ones
 * on a slow spiral so they never sit exactly on top of each other. */
function spawnPos(i) {
  if (i === 0) return { x: 50, y: 50 };
  const r = Math.min(4 + i * 2.5, 34);
  const a = i * 2.4;
  return {
    x: clamp(50 + Math.cos(a) * r, 2, 98),
    y: clamp(50 + Math.sin(a) * r, 2, 98),
  };
}

function addToken() {
  tokens.push(makeToken({
    name: `Player ${tokens.length + 1}`,
    color: TOKEN_PALETTE[tokens.length % TOKEN_PALETTE.length],
  }));
  renderTokenList();
  renderStage();
  syncTokensToPlayer();
  persistMeta();
}

/* ---------- roster <-> token link (hooks called from js/players.js) ----------
 * Every player in the Player Overview owns exactly one linked token (its
 * playerId). The hooks keep that link in sync with the roster; tokens without
 * a playerId are free-floating manual tokens. */

function playerAdded(playerId, name) {
  const pos = spawnPos(tokens.length);
  const t = makeToken({
    playerId,
    name,
    color: TOKEN_PALETTE[tokens.length % TOKEN_PALETTE.length],
  });
  t.x = pos.x;
  t.y = pos.y;
  tokens.push(t);
  renderTokenList();
  renderStage();
  syncTokensToPlayer();
  persistMeta();
}

function playerRenamed(playerId, name) {
  const t = tokens.find(v => v.playerId === playerId);
  if (!t) return;
  t.name = name;
  const input = document.querySelector(`#list-tokens .token-row[data-id="${t.id}"] input[type="text"]`);
  if (input) input.value = name;
  const dot = document.querySelector(`#tokenStage .stage-token[data-id="${t.id}"]`);
  if (dot) setDotName(dot, name);
  syncTokensToPlayer();
  persistMeta();
}

/* Returns the removed linked tokens ({ token, index }) so an undo can put
 * them back (see playerRestored). */
function playerRemoved(playerId) {
  const removed = [];
  tokens.forEach((t, index) => { if (t.playerId === playerId) removed.push({ token: t, index }); });
  if (!removed.length) return removed;
  tokens = tokens.filter(t => t.playerId !== playerId);
  renderTokenList();
  renderStage();
  syncTokensToPlayer();
  persistMeta();
  return removed;
}

/* Make sure every roster player owns a linked token — fires when an older
 * settings.json / session restore loads a roster without tokens. Also prunes
 * stale linked tokens whose player no longer exists (free tokens are kept). */
function ensurePlayerTokens() {
  const roster = (typeof Players !== 'undefined' && typeof Players.getArray === 'function')
    ? Players.getArray() : [];
  const playerIds = new Set(roster.map(p => p.id));
  let added = 0;
  for (const p of roster) {
    if (!tokens.some(t => t.playerId === p.id)) {
      const pos = spawnPos(tokens.length);
      const t = makeToken({
        playerId: p.id,
        name: p.name.trim(),
        color: TOKEN_PALETTE[tokens.length % TOKEN_PALETTE.length],
      });
      t.x = pos.x;
      t.y = pos.y;
      tokens.push(t);
      added++;
    }
  }
  const before = tokens.length;
  tokens = tokens.filter(t => !t.playerId || playerIds.has(t.playerId));
  if (added || tokens.length !== before) {
    renderTokenList();
    renderStage();
    syncTokensToPlayer();
    persistMeta();
  }
}

/* ---------- token selection (GM only, not saved) ----------
 * Drag a rectangle on the mini-stage (or Shift/Ctrl-click dots) to select
 * several tokens. Shape, colour, visibility and ✕ on a selected token's row
 * then apply to the whole selection, and dragging a selected dot moves the
 * group with its formation intact. */

const selectedTokens = new Set();

function pruneSelection() {
  for (const id of [...selectedTokens]) {
    if (!tokens.some(t => t.id === id)) selectedTokens.delete(id);
  }
}

/* The tokens an edit on token `id` applies to. */
function selectionFor(id) {
  return selectedTokens.has(id) && selectedTokens.size > 1 ? [...selectedTokens] : [id];
}

function updateSelectionUI() {
  pruneSelection();
  for (const dot of document.querySelectorAll('#tokenStage .stage-token')) {
    dot.classList.toggle('selected', selectedTokens.has(dot.dataset.id));
  }
  for (const row of document.querySelectorAll('#list-tokens .token-row')) {
    row.classList.toggle('selected', selectedTokens.has(row.dataset.id));
  }
  const hint = document.getElementById('tokenSelCount');
  if (hint) hint.textContent = selectedTokens.size ? `${selectedTokens.size} selected` : '';
}

function setSelection(ids) {
  selectedTokens.clear();
  for (const id of ids) selectedTokens.add(id);
  updateSelectionUI();
}

/* Remove several tokens at once — one toast, one undo for all of them. */
function removeTokens(ids) {
  const set = new Set(ids);
  const removed = [];
  tokens.forEach((token, index) => { if (set.has(token.id)) removed.push({ token, index }); });
  if (!removed.length) return;
  tokens = tokens.filter(t => !set.has(t.id));
  for (const id of set) selectedTokens.delete(id);
  renderTokenList();
  renderStage();
  syncTokensToPlayer();
  persistMeta();
  const label = removed.length === 1
    ? `Removed token «${removed[0].token.name || 'unnamed'}»`
    : `Removed ${removed.length} tokens`;
  Toast.undo(label, { undo() { restoreTokens(removed); } });
}

/* Put removed tokens back at their old positions in the list. */
function restoreTokens(list) {
  for (const { token, index } of list.slice().sort((a, b) => a.index - b.index)) {
    if (tokens.some(t => t.id === token.id)) continue;
    tokens.splice(Math.min(index, tokens.length), 0, token);
  }
  renderTokenList();
  renderStage();
  syncTokensToPlayer();
  persistMeta();
}

/* Undo of a player removal (js/players.js): bring back the linked tokens
 * playerRemoved() took away. */
function playerRestored(removedTokens) {
  if (Array.isArray(removedTokens) && removedTokens.length) restoreTokens(removedTokens);
}

/* Position change originating from the mini-stage (or echoed back from
 * the player window — handled separately, see the message listener). */
/* Name label under a mini-stage dot — like the player screen's (only when
 * the token has a name), scaled with --stage-scale. */
function setDotName(dot, name) {
  dot.title = name || 'token';
  let label = dot.querySelector('.dot-name');
  if (!name) { if (label) label.remove(); return; }
  if (!label) {
    label = document.createElement('div');
    label.className = 'dot-name';
    dot.appendChild(label);
  }
  label.textContent = name;
}

/* Batched: every id passed in during a frame gets its token-move sent
 * (rafThrottle alone keeps only the last call's arguments). */
const pendingTokenMoves = new Set();
const flushTokenMoves = rafThrottle(() => {
  for (const id of pendingTokenMoves) {
    const t = tokens.find(v => v.id === id);
    if (t) sendToPlayer({ type: 'token-move', id: t.id, x: t.x, y: t.y });
  }
  pendingTokenMoves.clear();
});
function pushTokenMoves(ids) {
  for (const id of ids) pendingTokenMoves.add(id);
  flushTokenMoves();
}

function placeDot(t) {
  const dot = document.querySelector(`#tokenStage .stage-token[data-id="${t.id}"]`);
  if (dot) { dot.style.left = t.x + '%'; dot.style.top = t.y + '%'; }
}

/* Move a group by (dx, dy) % from its start positions ({ id → {x, y} }).
 * The offset is limited so the whole group stays on the stage: the
 * formation never gets squashed at an edge. */
function moveGroup(start, dx, dy) {
  const pts = [...start.values()];
  const minX = Math.min(...pts.map(p => p.x)), maxX = Math.max(...pts.map(p => p.x));
  const minY = Math.min(...pts.map(p => p.y)), maxY = Math.max(...pts.map(p => p.y));
  dx = clamp(dx, -minX, 100 - maxX);
  dy = clamp(dy, -minY, 100 - maxY);
  for (const [id, p] of start) {
    const t = tokens.find(v => v.id === id);
    if (!t) continue;
    t.x = clamp(p.x + dx, 0, 100);
    t.y = clamp(p.y + dy, 0, 100);
    placeDot(t);
  }
  pushTokenMoves(start.keys());
  scheduleSettingsWrite();
}

function renderTokenList() {
  const ul = document.getElementById('list-tokens');
  ul.innerHTML = '';
  tokens.forEach(t => {
    const li = document.createElement('li');
    li.className = 'token-row' + (t.hidden ? ' token-hidden' : '');
    li.dataset.id = t.id;

    const shape = document.createElement('select');
    shape.className = 'token-shape';
    shape.title = 'Symbol shape';
    for (const s of TOKEN_SHAPES) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = TOKEN_SHAPE_GLYPHS[s] || s;
      opt.title = s;
      if (s === t.shape) opt.selected = true;
      shape.appendChild(opt);
    }
    shape.addEventListener('change', () => {
      const value = TOKEN_SHAPES.includes(shape.value) ? shape.value : 'circle';
      editTokens(t.id, tok => { tok.shape = value; });
      persistMeta();
    });

    const color = document.createElement('input');
    color.type = 'color';
    color.value = t.color;
    color.title = 'Token colour';
    color.addEventListener('input', () => {
      const value = color.value;
      editTokens(t.id, tok => { tok.color = value; });
      persistMeta();
    });

    const name = document.createElement('input');
    name.type = 'text';
    name.value = t.name;
    name.placeholder = 'Name';
    name.title = 'Token name (shown under the symbol)';
    name.addEventListener('input', () => {
      t.name = name.value;
      const dot = document.querySelector(`#tokenStage .stage-token[data-id="${t.id}"]`);
      if (dot) setDotName(dot, t.name);
      syncTokensToPlayer();
      scheduleSettingsWrite();
    });

    const vis = document.createElement('button');
    vis.className = 'token-vis' + (t.hidden ? ' off' : '');
    vis.textContent = t.hidden ? '○' : '◉';
    vis.title = t.hidden ? 'Show this token on the player screen' : 'Hide this token on the player screen';
    vis.addEventListener('click', () => {
      const hidden = !t.hidden; // the whole selection follows the clicked token
      editTokens(t.id, tok => { tok.hidden = hidden; });
      persistMeta();
    });

    const del = document.createElement('button');
    del.className = 'remove-btn';
    del.textContent = '✕';
    del.title = 'Remove token';
    del.addEventListener('click', () => removeTokens(selectionFor(t.id)));

    li.append(shape, color, name, vis, del);
    ul.appendChild(li);
  });
  updateSelectionUI();
}

/* Apply an edit to token `id` — or to the whole selection when `id` is part
 * of a multi-selection — and refresh their rows and dots in place (no
 * re-render, so an open colour picker stays open). */
function editTokens(id, fn) {
  for (const tid of selectionFor(id)) {
    const t = tokens.find(v => v.id === tid);
    if (!t) continue;
    fn(t);
    const row = document.querySelector(`#list-tokens .token-row[data-id="${t.id}"]`);
    if (row) {
      row.classList.toggle('token-hidden', t.hidden);
      const sel = row.querySelector('select.token-shape');
      if (sel && sel.value !== t.shape) sel.value = t.shape;
      const col = row.querySelector('input[type="color"]');
      if (col && col.value !== t.color) col.value = t.color;
      const vis = row.querySelector('.token-vis');
      if (vis) {
        vis.textContent = t.hidden ? '○' : '◉';
        vis.classList.toggle('off', t.hidden);
        vis.title = t.hidden ? 'Show this token on the player screen' : 'Hide this token on the player screen';
      }
    }
    const dot = document.querySelector(`#tokenStage .stage-token[data-id="${t.id}"]`);
    if (dot) {
      dot.dataset.shape = t.shape;
      dot.style.setProperty('--dot-color', t.color);
      dot.classList.toggle('dim', t.hidden);
    }
  }
  syncTokensToPlayer();
}

function renderStage() {
  const stage = document.getElementById('tokenStage');
  stage.innerHTML = '';
  tokens.forEach(t => {
    const dot = document.createElement('div');
    dot.className = 'stage-token' + (t.hidden ? ' dim' : '');
    dot.dataset.id = t.id;
    dot.dataset.shape = t.shape;
    // outer box: position, selection glow · inner: clip-path shape + colour
    // (clip-path would cut away a glow on the same element)
    dot.style.setProperty('--dot-color', t.color);
    const shapeEl = document.createElement('div');
    shapeEl.className = 'dot-shape';
    dot.appendChild(shapeEl);
    setDotName(dot, t.name);
    dot.style.left = t.x + '%';
    dot.style.top = t.y + '%';
    dot.title = t.name || 'token';
    attachStageDrag(dot, t.id);
    stage.appendChild(dot);
  });
  updateSelectionUI();
}

/* Drag a stage dot: pointer capture keeps events on the dot itself.
 * Shift/Ctrl-click toggles the dot in the selection. A plain press selects
 * just this dot, unless it already belongs to the selection, so the whole
 * group can be dragged; the group keeps its formation (moveGroup). */
function attachStageDrag(dot, id) {
  dot.addEventListener('pointerdown', e => {
    e.preventDefault();
    e.stopPropagation(); // not a selection rectangle
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (selectedTokens.has(id)) selectedTokens.delete(id); else selectedTokens.add(id);
      updateSelectionUI();
      return;
    }
    if (!selectedTokens.has(id)) setSelection([id]);

    const stage = document.getElementById('tokenStage');
    const rect = stage.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    dot.setPointerCapture(e.pointerId);
    dot.classList.add('dragging');
    const start = new Map();
    for (const tid of selectedTokens) {
      const t = tokens.find(v => v.id === tid);
      if (t) start.set(tid, { x: t.x, y: t.y });
    }
    const x0 = e.clientX, y0 = e.clientY;

    const move = ev => {
      moveGroup(start,
        ((ev.clientX - x0) / rect.width) * 100,
        ((ev.clientY - y0) / rect.height) * 100);
    };
    const up = () => {
      dot.classList.remove('dragging');
      dot.removeEventListener('pointermove', move);
      dot.removeEventListener('pointerup', up);
      dot.removeEventListener('pointercancel', up);
      // persist + flush once at the end of the drag
      for (const tid of start.keys()) {
        const t = tokens.find(v => v.id === tid);
        if (t) sendToPlayer({ type: 'token-move', id: t.id, x: t.x, y: t.y });
      }
      persistMeta();
    };
    dot.addEventListener('pointermove', move);
    dot.addEventListener('pointerup', up);
    dot.addEventListener('pointercancel', up);
  });
}

/* Selection rectangle: press on empty stage space and drag. Every token
 * whose centre lies inside gets selected (Shift/Ctrl adds to the current
 * selection). A click without dragging clears the selection. */
{
  const stage = document.getElementById('tokenStage');
  stage.addEventListener('pointerdown', e => {
    if (e.target !== stage || e.button !== 0) return;
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    stage.setPointerCapture(e.pointerId);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const base = additive ? new Set(selectedTokens) : new Set();
    const x0 = e.clientX - rect.left, y0 = e.clientY - rect.top;
    let box = null;

    const bounds = ev => {
      const x1 = clamp(ev.clientX - rect.left, 0, rect.width);
      const y1 = clamp(ev.clientY - rect.top, 0, rect.height);
      return { l: Math.min(x0, x1), t: Math.min(y0, y1), r: Math.max(x0, x1), b: Math.max(y0, y1) };
    };
    const inside = b => tokens.filter(t => {
      const px = t.x / 100 * rect.width, py = t.y / 100 * rect.height;
      return px >= b.l && px <= b.r && py >= b.t && py <= b.b;
    }).map(t => t.id);

    const move = ev => {
      const b = bounds(ev);
      if (!box) {
        if (b.r - b.l < 4 && b.b - b.t < 4) return; // still a click
        box = document.createElement('div');
        box.className = 'stage-marquee';
        stage.appendChild(box);
      }
      Object.assign(box.style, {
        left: b.l + 'px', top: b.t + 'px', width: (b.r - b.l) + 'px', height: (b.b - b.t) + 'px',
      });
      setSelection([...base, ...inside(b)]); // live preview
    };
    const up = ev => {
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerup', up);
      stage.removeEventListener('pointercancel', up);
      if (box) {
        box.remove();
        setSelection([...base, ...inside(bounds(ev))]);
      } else if (!additive) {
        setSelection([]);
      }
    };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
  });

  /* Esc clears the selection; Delete / Backspace removes it (not while typing). */
  window.addEventListener('keydown', e => {
    if (!selectedTokens.size) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || document.activeElement.isContentEditable) return;
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      setSelection([]);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeTokens([...selectedTokens]);
    }
  });
}

/* ---------- mini-stage shape = player window shape ----------
 * Token positions are % of the player window, so the mini-stage must have
 * the same aspect ratio for dots, tokens and the map to line up. The player
 * window reports its size (player-viewport); the last one is remembered. */

const LS_PLAYER_VIEWPORT = 'pp_engine_player_viewport';
let playerViewport = { w: 16, h: 9 };
try {
  const v = JSON.parse(localStorage.getItem(LS_PLAYER_VIEWPORT));
  if (v && v.w > 0 && v.h > 0) playerViewport = { w: +v.w, h: +v.h };
} catch (e) { /* storage unavailable */ }

function sizeTokenStage() {
  const stage = document.getElementById('tokenStage');
  if (!stage || !stage.parentElement) return;
  const parent = stage.parentElement;
  const cs = getComputedStyle(parent);
  const avail = parent.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  if (avail <= 0) return; // hidden (other tab / folded): resized when shown
  const aspect = playerViewport.w / playerViewport.h;
  const maxH = Math.min(420, window.innerHeight * 0.6);
  const width = Math.min(avail, maxH * aspect);
  stage.style.width = Math.round(width) + 'px';
  stage.style.height = Math.round(width / aspect) + 'px';
  updateStageTokenSize();
  stage.title = playerViewport.w > 100
    ? `Player screen ${playerViewport.w} × ${playerViewport.h} — drag the dots to move tokens`
    : 'Drag the dots to move tokens (open the player window to match its shape)';
}

/* Dots are drawn to scale: a dot covers the same share of the mini-stage as
 * the token (Size slider, px) covers of the player window. Before a player
 * window has reported its size, assume one 1920 px wide. */
function updateStageTokenSize() {
  const stage = document.getElementById('tokenStage');
  if (!stage) return;
  const stageW = stage.getBoundingClientRect().width;
  if (!stageW) return;
  const playerW = playerViewport.w > 100 ? playerViewport.w : 1920;
  const px = Math.max(4, tokenSize * stageW / playerW);
  stage.style.setProperty('--stage-token-size', px.toFixed(1) + 'px');
  // mini-stage px per player-screen px (name labels scale with it)
  stage.style.setProperty('--stage-scale', (stageW / playerW).toFixed(4));
}

window.addEventListener('message', e => {
  const d = e.data;
  if (!d || d.type !== 'player-viewport') return;
  if (!playerIsOpen() || e.source !== playerWin) return;
  const w = Math.round(Number(d.w)), h = Math.round(Number(d.h));
  if (!(w > 0 && h > 0)) return;
  playerViewport = { w, h };
  try { localStorage.setItem(LS_PLAYER_VIEWPORT, JSON.stringify(playerViewport)); } catch (err) { /* ignore */ }
  sizeTokenStage();
});

{
  const stage = document.getElementById('tokenStage');
  if (stage && stage.parentElement && typeof ResizeObserver === 'function') {
    new ResizeObserver(sizeTokenStage).observe(stage.parentElement);
  }
  window.addEventListener('resize', sizeTokenStage);
  sizeTokenStage();
}

/* Tokens echoed back from dragging on the player window itself. */
window.addEventListener('message', e => {
  const d = e.data;
  if (!d || d.type !== 'token-drag') return;
  if (!playerIsOpen() || e.source !== playerWin) return;
  const t = tokens.find(v => v.id === d.id);
  if (!t) return;
  const nx = clamp(Number(d.x) || 0, 0, 100);
  const ny = clamp(Number(d.y) || 0, 0, 100);
  const dx = nx - t.x, dy = ny - t.y;
  t.x = nx;
  t.y = ny;
  placeDot(t);
  // a selected token dragged on the player screen takes the rest of the
  // selection along (same offset)
  if (selectedTokens.has(t.id) && selectedTokens.size > 1 && (dx || dy)) {
    const others = [...selectedTokens].filter(id => id !== t.id);
    for (const id of others) {
      const o = tokens.find(v => v.id === id);
      if (!o) continue;
      o.x = clamp(o.x + dx, 0, 100);
      o.y = clamp(o.y + dy, 0, 100);
      placeDot(o);
    }
    pushTokenMoves(others);
  }
  scheduleSettingsWrite();
});

document.getElementById('addTokenBtn').addEventListener('click', addToken);

const tokensLayerBtn = document.getElementById('tokensLayerBtn');

/* Single place that flips the token layer: state, button label/class and the
 * message to the player window stay in sync (used by the toggle and Clear). */
function setTokensLayerVisible(visible) {
  tokensLayerVisible = !!visible;
  tokensLayerBtn.textContent = tokensLayerVisible ? '◉ Hide all' : '○ Show all';
  tokensLayerBtn.classList.toggle('off', !tokensLayerVisible);
  sendToPlayer({ type: 'tokens-layer', visible: tokensLayerVisible });
}

tokensLayerBtn.addEventListener('click', () => setTokensLayerVisible(!tokensLayerVisible));

const tokenSizeRange = document.getElementById('tokenSizeRange');
const pushTokenSize = rafThrottle(() => {
  sendToPlayer({ type: 'token-size', size: tokenSize });
  scheduleSettingsWrite();
});
tokenSizeRange.addEventListener('input', () => {
  tokenSize = clamp(parseInt(tokenSizeRange.value, 10) || 48, 8, 256);
  updateStageTokenSize();
  pushTokenSize();
});

/* ---------- layer state changes -> re-render highlights ---------- */
engine.ambient.onStateChange = () => { renderLoopList('ambient'); updateNowPlaying(); };
engine.music.onStateChange = () => { renderLoopList('music'); updateNowPlaying(); };

/* ---------- now playing (header transport bar) ---------- */
const nowPlayingEl = document.getElementById('nowPlaying');

function updateNowPlaying() {
  if (!nowPlayingEl) return;
  const parts = [];
  if (engine.ambient.currentName) parts.push(`Ambient: ${displayName(engine.ambient.currentName)}`);
  if (engine.music.currentName) parts.push(`Music: ${displayName(engine.music.currentName)}`);
  const text = parts.length ? '♫ ' + parts.join(' · ') : '';
  nowPlayingEl.textContent = text;
  nowPlayingEl.title = parts.join('\n');
}

/* ---------- wire up drop sections, file inputs, volumes, mutes ---------- */

/* Every section with data-drop-layer accepts dropped files anywhere on it;
 * its "+ Add" button (or the music slot's ♪ button) opens the hidden file
 * input with the same data-layer. */
function ingestForLayer(layer, files) {
  if (layer === 'visuals') handleVisualFiles(files);
  else handleFiles(layer, files);
}

document.querySelectorAll('input[type=file][data-layer]').forEach(input => {
  input.addEventListener('change', () => {
    ingestForLayer(input.dataset.layer, input.files);
    input.value = '';
  });
});

document.querySelectorAll('.add-btn[data-layer]').forEach(btn => {
  const input = document.querySelector(`input[type=file][data-layer="${btn.dataset.layer}"]`);
  btn.addEventListener('click', e => {
    e.stopPropagation(); // the button sits in a collapsible heading
    if (input) input.click();
  });
});

const hasFiles = e => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');

document.querySelectorAll('[data-drop-layer]').forEach(sec => {
  const layer = sec.dataset.dropLayer;
  sec.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    sec.classList.add('dragover');
  });
  sec.addEventListener('dragleave', e => {
    // only when the pointer really leaves the section, not a child
    if (!sec.contains(e.relatedTarget)) sec.classList.remove('dragover');
  });
  sec.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    sec.classList.remove('dragover');
    ingestForLayer(layer, e.dataTransfer.files);
  });
});

/* A file dropped next to a section must not make the browser navigate away
 * from the control surface (and lose the session). */
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  setStatus('Drop files onto a section (Ambient, Music, Sound effects, Visuals, …) to load them.');
});

/* Volume rows: slider + "80 %" readout + 🔊/🔇 mute button. syncVolumeUI
 * redraws one layer's row from currentVolumes / currentMuted. */
const muteIcon = muted => (muted ? '🔇' : '🔊');

function syncVolumeUI(layer) {
  const slider = document.querySelector(`.volume[data-layer="${layer}"]`);
  if (slider) {
    slider.value = currentVolumes[layer];
    const out = slider.nextElementSibling;
    if (out && out.classList.contains('vol-value')) {
      out.textContent = `${Math.round(currentVolumes[layer] * 100)} %`;
      out.classList.toggle('muted', currentMuted[layer]);
    }
  }
  const btn = document.querySelector(`.mute-btn[data-layer="${layer}"]`);
  if (btn) {
    btn.textContent = muteIcon(currentMuted[layer]);
    btn.classList.toggle('muted', currentMuted[layer]);
    btn.title = currentMuted[layer] ? 'Unmute' : 'Mute';
  }
}

document.querySelectorAll('.volume').forEach(slider => {
  const layer = slider.dataset.layer;
  const out = document.createElement('span');
  out.className = 'vol-value';
  slider.after(out);
  slider.addEventListener('input', () => {
    currentVolumes[layer] = parseFloat(slider.value);
    applyVolume(layer);
    syncVolumeUI(layer);
    persistMeta();
  });
  syncVolumeUI(layer);
});

const masterSlider = document.getElementById('masterVolume');
masterSlider.addEventListener('input', () => {
  currentMasterVolume = parseFloat(masterSlider.value);
  applyMasterVolume(currentMasterVolume);
  persistMeta();
});

document.querySelectorAll('.mute-btn').forEach(btn => {
  const layer = btn.dataset.layer;
  btn.addEventListener('click', () => {
    currentMuted[layer] = !currentMuted[layer];
    syncVolumeUI(layer);
    applyVolume(layer);
    persistMeta();
  });
});

/* ---------- fade duration controls ---------- */
const ambientFadeInput = document.getElementById('ambientFade');
const musicFadeInput = document.getElementById('musicFade');

ambientFadeInput.addEventListener('change', () => {
  engine.ambient.fadeSeconds = Math.max(0.1, parseFloat(ambientFadeInput.value) || 4);
  persistMeta();
});
musicFadeInput.addEventListener('change', () => {
  engine.music.fadeSeconds = Math.max(0.1, parseFloat(musicFadeInput.value) || 6);
  persistMeta();
});

/* ---------- stop all ---------- */
document.getElementById('stopAllBtn').addEventListener('click', () => {
  engine.ambient.stop(0.5);
  engine.music.stop(0.5);
  engine.sfx.stopAll();
});

/* ---------- portable adventure folders ---------- */
const loadFolderBtn = document.getElementById('loadFolderBtn');
const folderInput = document.getElementById('folderInput');

loadFolderBtn.addEventListener('click', async () => {
  if (supportsFolders) {
    try {
      const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
      await activateAdventureDirectory(dir);
    } catch (e) {
      if (e && e.name === 'AbortError') return; // user cancelled the picker
      setStatus('Could not open folder: ' + (e && e.message ? e.message : e));
    }
  } else {
    // Fallback for browsers without showDirectoryPicker (e.g. Firefox):
    // use a webkitdirectory file input and reconstruct layers from paths.
    folderInput.value = '';
    folderInput.click();
  }
});

folderInput.addEventListener('change', () => {
  loadFromRelativePaths(folderInput.files);
  folderInput.value = '';
});

/* ---------- manual "Save settings" ---------- */

/* Write settings.json into the active folder right now (no debounce).
 * Without a directory handle (browser blocks the File System Access API,
 * e.g. Brave's default) there is no folder to write to — fall back to a
 * downloadable settings.json as a last resort. */
async function saveSettingsNow() {
  if (activeDirHandle) {
    try {
      let perm = await activeDirHandle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted') perm = await activeDirHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        setStatus('Write permission denied — cannot save settings.json.');
        updateFolderState();
        return;
      }
      await writeSettingsFile(activeDirHandle, buildSettingsPayload());
      lastSettingsWriteError = null;
      setStatus(`Saved settings → ${activeDirHandle.name}/settings.json`);
      updateFolderState();
    } catch (e) {
      const msg = (e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : e);
      console.error('manual settings save failed:', e);
      setStatus('Could not write settings.json — ' + msg);
      updateFolderState();
    }
    return;
  }

  // No folder handle: with the API available, pick a folder (settings are
  // written automatically once it loads); otherwise offer the download.
  if (supportsFolders) {
    try {
      const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
      await activateAdventureDirectory(dir);
    } catch (e) {
      if (e && e.name === 'AbortError') return; // user cancelled
      setStatus('Could not open folder: ' + (e && e.message ? e.message : e));
    }
  } else {
    downloadSettingsFile();
  }
}

/* Last-resort persistence when the browser blocks folder writing: download
 * settings.json so the user can move it into the adventure folder by hand. */
function downloadSettingsFile() {
  const blob = new Blob([JSON.stringify(buildSettingsPayload(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'settings.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus('settings.json downloaded — move it into your adventure folder. ' +
    'For automatic saving enable the File System Access API in your browser ' +
    '(Brave: brave://flags → search "File System Access" → enable → relaunch).');
}

document.getElementById('saveSettingsBtn').addEventListener('click', saveSettingsNow);

function isAudioFileLike(file) {
  if (file.type && file.type.startsWith('audio/')) return true;
  return AUDIO_EXT.test(file.name);
}

/* Fallback folder loading: group File objects by their webkitRelativePath.
 * No persistent handle, so settings stay in localStorage for this mode. */
async function loadFromRelativePaths(fileList) {
  const files = Array.from(fileList);
  if (files.length === 0) return;
  activeDirHandle = null;
  Toast.flush(); // pending removals belong to the previous adventure
  fallbackFolderLoaded = true;

  const grouped = { ambient: [], music: [], sfx: [], visuals: [], database: [] };
  let ignored = 0;
  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/');
    let layer = null;
    // scan all path segments except the filename; the first one that matches
    // a layer name wins (also covers picking a layer folder directly)
    for (let i = 0; i < parts.length - 1; i++) {
      const l = layerForFolderName(parts[i]);
      if (l) { layer = l; break; }
    }
    if (!layer) { ignored++; continue; }
    if (layer === 'visuals') {
      if (isVisualFile(file)) grouped.visuals.push(file);
      else ignored++;
    } else if (layer === 'database') {
      if (/\.json$/i.test(file.name)) grouped.database.push(file);
      else ignored++;
    } else if (isAudioFileLike(file)) {
      grouped[layer].push(file);
    } else {
      ignored++;
    }
  }

  // Replace panel contents (clean state per adventure).
  for (const layer of LAYERS) sounds[layer] = [];
  let decoded = 0, failed = 0;

  for (const layer of LAYERS) {
    const results = await Promise.allSettled(grouped[layer].map(async file => {
      const buffer = await engine.decode(await file.arrayBuffer());
      return { id: `${layer}:${file.name}`, name: file.name, buffer };
    }));
    for (const r of results) {
      if (r.status === 'fulfilled') {
        sounds[layer].push(r.value);
        decoded++;
      } else {
        failed++;
      }
    }
    renderList(layer);
  }

  const vResults = await Promise.allSettled(grouped.visuals.map(f => makeVisual(f.name, f)));
  visuals = vResults.filter(r => r.status === 'fulfilled').map(r => r.value);
  shownVisualId = null;
  renderVisualGrid();
  updateTokenStageBackground();

  // Replace the Unholy Grimoire database (clean state per adventure).
  endGrimoireReveal(null);
  endShop();
  Grimoire.reset();
  Shop.reset();
  let grimoireEntries = 0;
  if (grouped.database.length) {
    const res = await Grimoire.ingestFiles(grouped.database);
    grimoireEntries = res.added;
  }

  // The fallback file list also contains the folder's root settings.json
  // (it matches no layer subfolder) — apply it like activateAdventureDirectory does.
  let settingsApplied = false;
  const settingsFile = pickShallowestSettingsFile(files);
  if (settingsFile) {
    try {
      const parsed = JSON.parse(await settingsFile.text());
      if (parsed && typeof parsed === 'object') {
        applyFolderSettings(parsed);
        settingsApplied = true;
      }
    } catch (e) { /* malformed settings.json — ignore */ }
  }

  persistMeta();
  setStatus(`Loaded ${decoded} sound(s), ${visuals.length} visual(s) and ${grimoireEntries} grimoire entries from folder` +
    (failed ? `, ${failed} could not be decoded` : '') +
    (ignored ? `, ${ignored} file(s) ignored` : '') +
    (settingsApplied ? ', settings.json applied' : '') +
    ' (settings stay in this browser for this mode)');
  updateFolderState();
}

/* From a fallback file list, pick the shallowest-named settings.json
 * (the adventure root's own file wins over any nested decoy). */
function pickShallowestSettingsFile(files) {
  let best = null;
  let bestDepth = Infinity;
  for (const f of files) {
    if (!/^settings\.json$/i.test(f.name)) continue;
    const depth = (f.webkitRelativePath || f.name).split('/').length;
    if (depth < bestDepth) { best = f; bestDepth = depth; }
  }
  return best;
}

async function activateAdventureDirectory(dir) {
  Toast.flush(); // pending removals belong to the previous adventure
  activeDirHandle = dir;
  fallbackFolderLoaded = false;
  try { await idbPut(dir, ADVENTURE_KEY); } catch (e) { /* persistence unavailable */ }
  setStatus(`Loading "${dir.name}"…`);

  let found;
  try {
    found = await enumerateAdventureFiles(dir);
  } catch (e) {
    activeDirHandle = null;
    setStatus('Could not read folder: ' + (e && e.message ? e.message : e));
    return;
  }

  // Replace panel contents with the folder's sounds (clean state per adventure).
  for (const layer of LAYERS) sounds[layer] = [];
  visuals = [];
  shownVisualId = null;
  updateTokenStageBackground();
  let decoded = 0, failed = 0;

  // Replace the Unholy Grimoire database with the folder's database/ subfolder.
  endGrimoireReveal(null);
  endShop();
  Grimoire.reset();
  Shop.reset();
  let grimoireEntries = 0, grimoireFiles = 0;
  if (found.database && found.database.length) {
    const res = await Grimoire.ingestHandles(found.database);
    grimoireEntries = res.added;
    grimoireFiles = res.okFiles;
  }

  for (const layer of LAYERS) {
    const handles = found[layer];
    const results = await Promise.allSettled(handles.map(async fh => {
      const file = await fh.getFile();
      const buffer = await engine.decode(await file.arrayBuffer());
      return { id: `${layer}:${fh.name}`, name: fh.name, buffer };
    }));
    for (const r of results) {
      if (r.status === 'fulfilled') {
        sounds[layer].push(r.value);
        decoded++;
      } else {
        failed++;
      }
    }
    renderList(layer);
  }

  const vResults = await Promise.allSettled(found.visuals.map(fh => makeVisual(fh.name, fh)));
  visuals = vResults.filter(r => r.status === 'fulfilled').map(r => r.value);
  renderVisualGrid();

  // Apply per-adventure settings if the folder carries a settings.json.
  const settings = await readSettingsFile(dir);
  if (settings) applyFolderSettings(settings);

  persistMeta();
  setStatus(`Loaded "${dir.name}": ${decoded} sound(s), ${visuals.length} visual(s), ${grimoireEntries} grimoire entries` +
    (grimoireFiles ? ` from ${grimoireFiles} file(s)` : '') +
    (failed ? `, ${failed} could not be decoded` : '') +
    (settings ? ' (settings applied)' : ''));
  updateFolderState();
}

function applyFolderSettings(s) {
  if (typeof s.ambientFade === 'number') {
    engine.ambient.fadeSeconds = Math.max(0.1, s.ambientFade);
    ambientFadeInput.value = engine.ambient.fadeSeconds;
  }
  if (typeof s.musicFade === 'number') {
    engine.music.fadeSeconds = Math.max(0.1, s.musicFade);
    musicFadeInput.value = engine.music.fadeSeconds;
  }
  if (s.volumes) {
    for (const layer of VOLUME_LAYERS) {
      if (typeof s.volumes[layer] === 'number') currentVolumes[layer] = s.volumes[layer];
      if (typeof s.muted?.[layer] === 'boolean') currentMuted[layer] = s.muted[layer];
      syncVolumeUI(layer);
      applyVolume(layer);
    }
  }
  if (Array.isArray(s.tokens)) {
    tokens = s.tokens.map(normalizeToken).filter(Boolean);
    renderTokenList();
    renderStage();
    syncTokensToPlayer();
  }
  if (typeof s.tokenSize === 'number') {
    tokenSize = clamp(s.tokenSize, 8, 256);
    tokenSizeRange.value = tokenSize;
    updateStageTokenSize();
  }
  if (Array.isArray(s.players)) {
    Players.setPlayers(s.players);
  }
  if (s.grimoire) {
    if (Array.isArray(s.grimoire.owned)) {
      Grimoire.setOwnedTitles(s.grimoire.owned);
    }
    if (typeof s.grimoire.revealDelay === 'number') {
      Grimoire.setRevealDelay(s.grimoire.revealDelay);
    }
    if (typeof s.grimoire.revealSound === 'string') {
      Grimoire.setRevealSound(s.grimoire.revealSound);
    }
    if (s.grimoire.shop && typeof s.grimoire.shop === 'object') {
      Shop.setState(s.grimoire.shop);
    }
  }
}

/* ---------- folder state indicator (header) ---------- */
const folderStateEl = document.getElementById('folderState');

async function updateFolderState() {
  if (!folderStateEl) return;
  if (!activeDirHandle) {
    if (fallbackFolderLoaded) {
      setFolderBadge('📁 read-only', 'warn');
      folderStateEl.title = 'Folder loaded in read-only mode.\nThis browser blocks folder writing (no File System Access API), ' +
        'so settings stay in this browser (localStorage) and cannot be written into the folder.\n' +
        'Use "Save settings" to download settings.json, or enable the API ' +
        '(Brave: brave://flags → search "File System Access" → enable → relaunch).';
    } else {
      setFolderBadge('📁 no folder', 'none');
      folderStateEl.title = 'No adventure folder loaded.\nSettings stay in this browser (localStorage) only.\nClick “Load folder…” to save them into the adventure’s settings.json.';
    }
    return;
  }
  let perm = 'unknown';
  try { perm = await activeDirHandle.queryPermission({ mode: 'readwrite' }); } catch (e) { /* ignore */ }
  const ok = perm === 'granted';
  setFolderBadge(ok ? `📁 ${activeDirHandle.name}` : `📁 ${activeDirHandle.name} · no write access`, ok ? 'ok' : 'warn');
  folderStateEl.title = `Adventure folder: ${activeDirHandle.name} (permission: ${perm})\n` + (ok
    ? 'settings.json is written automatically (500 ms after changes)'
    : 'Folder is not writable — click to re-request permission.');
}

/* Header pill: short text, state colour (ok / warn / none); details in the tooltip. */
function setFolderBadge(text, state) {
  folderStateEl.textContent = text;
  folderStateEl.classList.add('folder-badge');
  folderStateEl.dataset.state = state;
}

folderStateEl.addEventListener('click', async () => {
  if (!activeDirHandle) return;
  try {
    await activeDirHandle.requestPermission({ mode: 'readwrite' });
  } catch (e) { /* denied or cancelled */ }
  updateFolderState();
});

/* When a folder is active, mirror settings into its settings.json (debounced). */
let lastSettingsWriteError = null;

/* The settings.json payload — shared by the debounced auto-write and the
 * manual "Save settings" button so both stay identical. */
function buildSettingsPayload() {
  return {
    ambientFade: engine.ambient.fadeSeconds,
    musicFade: engine.music.fadeSeconds,
    volumes: currentVolumes,
    muted: currentMuted,
    tokens: tokens.map(t => ({ ...t })),
    tokenSize,
    players: Players.getArray(),
    grimoire: {
      owned: Grimoire.getOwnedArray(),
      revealDelay: Grimoire.getRevealDelay(),
      revealSound: Grimoire.getRevealSound(),
      shop: Shop.getState(),
    },
  };
}

function scheduleSettingsWrite() {
  if (!activeDirHandle) return;
  clearTimeout(settingsWriteTimer);
  settingsWriteTimer = setTimeout(async () => {
    try {
      await writeSettingsFile(activeDirHandle, buildSettingsPayload());
      lastSettingsWriteError = null;
    } catch (e) {
      // surface the error instead of swallowing it — a 0-byte settings.json
      // usually means the directory handle lacks write permission
      const msg = (e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : e);
      console.error('settings.json write failed:', e);
      if (msg !== lastSettingsWriteError) {
        lastSettingsWriteError = msg;
        setStatus('Could not write settings.json — ' + msg +
          ' (re-load the folder and allow editing)');
      }
    }
  }, 500);
}

/* On startup: silently reopen the last adventure folder if permission allows.
 * Query readwrite (not read): a handle with read-only permission would create
 * a 0-byte settings.json and fail every write. */
async function tryAutoLoadSavedFolder() {
  if (!supportsFolders) return;
  try {
    const dir = await idbGet(ADVENTURE_KEY);
    if (!dir) return;
    const perm = await dir.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      await activateAdventureDirectory(dir);
    }
  } catch (e) { /* leave the button for manual loading */ }
}

/* ---------- restore saved settings on startup ---------- */
function restoreSettings() {
  if (typeof sessionMeta.ambientFade === 'number') {
    engine.ambient.fadeSeconds = sessionMeta.ambientFade;
    ambientFadeInput.value = sessionMeta.ambientFade;
  }
  if (typeof sessionMeta.musicFade === 'number') {
    engine.music.fadeSeconds = sessionMeta.musicFade;
    musicFadeInput.value = sessionMeta.musicFade;
  }
  if (typeof sessionMeta.masterVolume === 'number') {
    currentMasterVolume = sessionMeta.masterVolume;
    masterSlider.value = sessionMeta.masterVolume;
    applyMasterVolume(currentMasterVolume);
  }
  if (sessionMeta.volumes) {
    for (const layer of VOLUME_LAYERS) {
      if (typeof sessionMeta.volumes[layer] === 'number') currentVolumes[layer] = sessionMeta.volumes[layer];
      if (typeof sessionMeta.muted?.[layer] === 'boolean') currentMuted[layer] = sessionMeta.muted[layer];
      syncVolumeUI(layer);
      applyVolume(layer);
    }
  }
  if (Array.isArray(sessionMeta.tokens)) {
    tokens = sessionMeta.tokens.map(normalizeToken).filter(Boolean);
  }
  if (typeof sessionMeta.tokenSize === 'number') {
    tokenSize = clamp(sessionMeta.tokenSize, 8, 256);
    tokenSizeRange.value = tokenSize;
    updateStageTokenSize();
  }
  if (Array.isArray(sessionMeta.players)) {
    Players.setPlayers(sessionMeta.players);
  }
  if (sessionMeta.grimoire) {
    if (Array.isArray(sessionMeta.grimoire.owned)) {
      Grimoire.setOwnedTitles(sessionMeta.grimoire.owned);
    }
    if (typeof sessionMeta.grimoire.targetLevel === 'number') {
      Grimoire.setTargetLevel(sessionMeta.grimoire.targetLevel);
    }
    if (typeof sessionMeta.grimoire.falloff === 'number') {
      Grimoire.setFalloff(sessionMeta.grimoire.falloff);
    }
    if (typeof sessionMeta.grimoire.revealDelay === 'number') {
      Grimoire.setRevealDelay(sessionMeta.grimoire.revealDelay);
    }
    if (typeof sessionMeta.grimoire.revealSound === 'string') {
      Grimoire.setRevealSound(sessionMeta.grimoire.revealSound);
    }
    if (sessionMeta.grimoire.shop && typeof sessionMeta.grimoire.shop === 'object') {
      Shop.setState(sessionMeta.grimoire.shop);
    }
  }
  if (tokens.length) {
    renderTokenList();
    renderStage();
  }
}

/* ---------- theme ---------- */

const THEME_LS_KEY = 'pp_engine_theme';
const themeSelect = document.getElementById('themeSelect');

/* Single place that flips the theme: the <html> attribute (all palettes live
 * in css/themes.css), localStorage and the player window stay in sync. */
const THEMES = ['dark-ages', 'manuscript', 'eldritch', 'gothic', 'western',
  'pirates', 'weimar', 'steampunk', 'wasteland', 'neon'];
const THEME_ALIASES = { alchemy: 'steampunk' }; // renamed themes (older saves)

function normalizeTheme(name) {
  const t = THEME_ALIASES[name] || name;
  return THEMES.includes(t) ? t : 'dark-ages';
}

function applyTheme(name) {
  const t = normalizeTheme(name);
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_LS_KEY, t); } catch (e) { /* storage unavailable */ }
  if (themeSelect && themeSelect.value !== t) themeSelect.value = t;
  sendToPlayer({ type: 'theme', theme: t });
}

if (themeSelect) {
  themeSelect.addEventListener('change', () => applyTheme(themeSelect.value));
  let savedTheme = 'dark-ages';
  try { savedTheme = localStorage.getItem(THEME_LS_KEY) || 'dark-ages'; } catch (e) { /* ignore */ }
  applyTheme(savedTheme);
}

restoreSettings();
updateRestoreBtn();
updateFolderState();

tryAutoLoadSavedFolder();