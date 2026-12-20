/* Player window — shows images/PDFs and player tokens sent from the
 * control surface. All state lives in the control surface; this window
 * renders whatever it receives via postMessage and echoes token drags
 * back to the opener (the control surface stays the source of truth). */

'use strict';

const contentEl = document.getElementById('content');
const blackoutEl = document.getElementById('blackout');
const nameTagEl = document.getElementById('nameTag');
const fsBtn = document.getElementById('fsBtn');
const tokensEl = document.getElementById('tokens');
const grimoireOverlayEl = document.getElementById('grimoireOverlay');

const TOKEN_SHAPES = ['circle', 'square', 'triangle', 'diamond', 'star', 'hexagon'];

/* ---------- helpers ---------- */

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
    name: String(t.name != null ? t.name : ''),
    color,
    shape,
    hidden: !!t.hidden,
    x: clamp(Number(t.x) || 0, 0, 100),
    y: clamp(Number(t.y) || 0, 0, 100),
  };
}

/* ---------- tokens ---------- */

let tokens = []; // [{ id, name, color, shape, x, y }]
let tokenSizePx = 48;
let tokensVisible = true;
const tokenEls = new Map(); // id -> element

function applyTokensSync(d) {
  tokens = Array.isArray(d.tokens) ? d.tokens.map(normalizeToken).filter(Boolean) : [];
  if (typeof d.size === 'number') tokenSizePx = clamp(d.size, 8, 256);
  if (typeof d.visible === 'boolean') tokensVisible = d.visible;
  renderTokens();
}

function renderTokens() {
  tokensEl.innerHTML = '';
  tokenEls.clear();
  tokensEl.classList.toggle('hidden', !tokensVisible);

  for (const t of tokens) {
    if (t.hidden) continue; // hidden per-token; only the layer toggle shows them all
    const el = document.createElement('div');
    el.className = 'token';
    el.dataset.shape = t.shape;
    el.dataset.id = t.id;
    el.title = t.name;
    el.style.width = tokenSizePx + 'px';
    el.style.height = tokenSizePx + 'px';
    positionTokenEl(el, t.x, t.y);

    const box = document.createElement('div');
    box.className = 'shape-box';
    box.style.background = t.color;
    el.appendChild(box);

    if (t.name) {
      const label = document.createElement('div');
      label.className = 'tname';
      label.textContent = t.name;
      el.appendChild(label);
    }

    attachTokenDrag(el, t.id);
    tokensEl.appendChild(el);
    tokenEls.set(t.id, el);
  }
}

function positionTokenEl(el, x, y) {
  el.style.left = x + '%';
  el.style.top = y + '%';
  el.style.transform = 'translate(-50%, -50%)';
}

/* Live position update (from the control surface's mini-stage drags). */
function moveToken(id, x, y) {
  const t = tokens.find(v => v.id === id);
  if (!t) return;
  t.x = clamp(x, 0, 100);
  t.y = clamp(y, 0, 100);
  const el = tokenEls.get(id);
  if (el) positionTokenEl(el, t.x, t.y);
}

/* Dragging a token on the player screen echoes back to the control
 * surface, which owns the state and mirrors it on the mini-stage. */
function attachTokenDrag(el, id) {
  let lastEvent = null;

  el.addEventListener('pointerdown', e => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  });

  const send = rafThrottle(() => {
    if (!lastEvent || !el.classList.contains('dragging')) return;
    const x = clamp((lastEvent.clientX / window.innerWidth) * 100, 0, 100);
    const y = clamp((lastEvent.clientY / window.innerHeight) * 100, 0, 100);
    moveToken(id, x, y); // optimistic local update
    if (window.opener) {
      window.opener.postMessage({ type: 'token-drag', id, x, y }, '*');
    }
  });

  el.addEventListener('pointermove', e => {
    if (!el.classList.contains('dragging')) return;
    lastEvent = e;
    send();
  });

  const endDrag = () => {
    if (!el.classList.contains('dragging')) return;
    el.classList.remove('dragging');
    if (lastEvent && window.opener) {
      // final position, sent synchronously (not throttled)
      const x = clamp((lastEvent.clientX / window.innerWidth) * 100, 0, 100);
      const y = clamp((lastEvent.clientY / window.innerHeight) * 100, 0, 100);
      moveToken(id, x, y);
      window.opener.postMessage({ type: 'token-drag', id, x, y }, '*');
    }
    lastEvent = null;
  };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
}

/* ---------- incoming commands from the control surface ---------- */

window.addEventListener('message', e => {
  if (window.opener && e.source !== window.opener) return;
  const d = e.data;
  if (!d || typeof d !== 'object') return;

  switch (d.type) {
    case 'show':        showContent(d); break;
    case 'blackout':    blackoutEl.classList.toggle('hidden', !d.active); break;
    case 'clear':       clearContent(); break;
    case 'tokens-sync': applyTokensSync(d); break;
    case 'theme':
      if (d.theme) document.documentElement.dataset.theme = String(d.theme);
      refitGrimoire();
      break;
    case 'token-move':  moveToken(d.id, d.x, d.y); break;
    case 'token-size':
      tokenSizePx = clamp(Number(d.size) || tokenSizePx, 8, 256);
      for (const el of tokenEls.values()) {
        el.style.width = tokenSizePx + 'px';
        el.style.height = tokenSizePx + 'px';
      }
      break;
    case 'tokens-layer':
      tokensVisible = !!d.visible;
      tokensEl.classList.toggle('hidden', !tokensVisible);
      break;
    case 'grimoire-overlay':     showGrimoireOverlay(d); break;
    case 'grimoire-reveal':      revealGrimoireCards(); break;
    case 'grimoire-overlay-close': closeGrimoireOverlay(); break;
    case 'shop-overlay':         showShopOverlay(d); break;
    case 'shop-sold':            setShopCardSold(d.index, d.sold); break;
  }
});

function showContent(d) {
  contentEl.innerHTML = '';

  if (d.kind === 'pdf') {
    const frame = document.createElement('iframe');
    frame.src = d.url;
    frame.className = 'pdf-frame';
    contentEl.appendChild(frame);
  } else {
    const img = document.createElement('img');
    img.src = d.url;
    img.className = 'player-img';
    img.alt = d.name || '';
    contentEl.appendChild(img);
  }

  nameTagEl.textContent = d.name || '';
  nameTagEl.classList.remove('hidden');
  document.title = (d.name ? d.name + ' — ' : '') + 'PP Player';
}

function clearContent() {
  contentEl.innerHTML = '';
  nameTagEl.classList.add('hidden');
  document.title = 'PP Player';
}

/* ---------- Unholy Grimoire reveal overlay ---------- */

let grimoireCloseTimer = null;
let overlayIsShop = false; // shop cards carry a price row under each card

/* Only these entry types show a level badge on their trading card; every
 * other type hides it. Matched case-insensitively / trimmed. */
const LEVEL_TYPES = new Set(['magisches zauberbuch', 'göttliches zauberbuch']);

/* Campaign logo on the card backs: a hand-inked eye with a vertical line
 * through its middle. Strokes use currentColor (the theme accent via
 * .tc-sigil); the displacement filter gives the lines a slight ink wobble. */
const EYE_LOGO_SVG = `
<svg viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"
     fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <filter id="tcInk" x="-10%" y="-10%" width="120%" height="120%">
      <feTurbulence type="fractalNoise" baseFrequency="0.045" numOctaves="2" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="3.2"/>
    </filter>
  </defs>
  <g filter="url(#tcInk)">
    <!-- upper lid: main stroke + a lighter second pass, overshooting at the corners -->
    <path d="M6 77 C 40 30, 88 22, 120 28 C 152 34, 176 52, 195 74" stroke-width="5.5"/>
    <path d="M14 72 C 48 36, 96 27, 128 33 C 158 40, 178 56, 190 70" stroke-width="2" opacity="0.65"/>
    <!-- lower lid -->
    <path d="M9 74 C 38 106, 80 122, 116 118 C 150 114, 176 96, 193 76" stroke-width="5"/>
    <path d="M18 79 C 46 108, 86 117, 120 113 C 150 109, 172 94, 186 80" stroke-width="1.8" opacity="0.6"/>
    <!-- iris: an open, slightly uneven loop -->
    <path d="M126 58 C 120 44, 104 40, 92 45 C 78 51, 72 68, 77 82 C 82 96, 100 102, 114 96 C 126 90, 131 76, 128 64" stroke-width="4"/>
    <path d="M118 52 C 128 60, 129 76, 122 87" stroke-width="1.6" opacity="0.6"/>
    <!-- the vertical line through the middle, reaching past both lids -->
    <path d="M101 4 C 99 36, 102 62, 100 84 C 98 106, 101 126, 100 146" stroke-width="6"/>
    <path d="M104 14 C 103 44, 105 92, 103 136" stroke-width="1.6" opacity="0.55"/>
    <!-- lashes / hatching -->
    <path d="M40 46 L 31 33 M62 34 L 57 19 M86 27 L 84 12 M140 30 L 145 15 M163 40 L 172 27" stroke-width="2.6"/>
    <path d="M52 106 L 47 116 M150 109 L 156 118" stroke-width="2.2" opacity="0.8"/>
  </g>
</svg>`;

/* Trading card: face-down at first (patterned back), flips toward the
 * players once the control surface sends 'grimoire-reveal'. */
function makeTradingCard(c, index) {
  const wrap = document.createElement('div');
  wrap.className = 'tc-wrap';

  const card = document.createElement('div');
  card.className = 'tc-card';
  // stagger the flip across the cards
  card.style.transitionDelay = (index * 0.12) + 's';

  const back = document.createElement('div');
  back.className = 'tc-face tc-back';
  const sigil = document.createElement('span');
  sigil.className = 'tc-sigil';
  sigil.innerHTML = EYE_LOGO_SVG;
  back.appendChild(sigil);
  // shop: a sold ware flips back face-down with this stamp across the back
  if (c.priceText != null) {
    const stamp = document.createElement('span');
    stamp.className = 'tc-stamp';
    stamp.textContent = 'VERKAUFT';
    back.appendChild(stamp);
  }

  const front = document.createElement('div');
  front.className = 'tc-face tc-front';

  const head = document.createElement('div');
  head.className = 'tc-head';
  const title = document.createElement('span');
  title.className = 'tc-title';
  title.textContent = c.title || '';
  const level = document.createElement('span');
  level.className = 'tc-level';
  const lvl = Number(c.level);
  const showLevel = Number.isFinite(lvl) &&
    LEVEL_TYPES.has(String(c.type || '').trim().toLowerCase());
  level.textContent = showLevel ? `lvl ${lvl}` : '';
  level.classList.toggle('hidden', !showLevel);
  head.append(title, level);

  const type = document.createElement('div');
  type.className = 'tc-type';
  type.textContent = [c.type, c.subtype].filter(Boolean).join(' · ');
  type.classList.toggle('hidden', !type.textContent);

  front.append(head, type);

  if (c.description) {
    const desc = document.createElement('div');
    desc.className = 'tc-text';
    desc.textContent = c.description;
    front.appendChild(desc);
  }
  if (c.lore) {
    const lore = document.createElement('div');
    lore.className = 'tc-lore';
    lore.textContent = c.lore;
    front.appendChild(lore);
  }

  card.append(back, front);
  wrap.appendChild(card);

  // shop: price under the card (Münzen, formatted by the control surface)
  if (c.priceText != null) {
    wrap.classList.add('tc-priced');
    wrap.classList.toggle('sold', !!c.sold);
    const price = document.createElement('div');
    price.className = 'tc-price';
    price.textContent = String(c.priceText);
    wrap.appendChild(price);
  }
  return wrap;
}

/* Height of the price row under a shop card, as a fraction of the card
 * width (font-size is 5 % of the card width; the row is ~2.4em tall). */
const PRICE_ROW_RATIO = 0.12;

/* Size the trading cards to fill the player window: pick the column count
 * that yields the largest cards while everything still fits (width- and
 * height-constrained), then let the grid stretch into the available space. */
function fitGrimoireGrid(grid, count, extraRatio = 0) {
  if (!grid || count <= 0) return;
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  const gap = Math.max(8, Math.min(28, Math.round(vw * 0.015)));
  const pad = Math.max(10, Math.round(Math.min(vw, vh) * 0.04));
  const availW = Math.max(1, vw - pad * 2);
  const availH = Math.max(1, vh - pad * 2);

  let bestW = 0;
  let bestCols = 1;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const wByWidth = (availW - (cols - 1) * gap) / cols;
    // card height is w * 7/5 (aspect-ratio 5/7), plus the price row for
    // shop cards — constrain by available height
    const wByHeight = ((availH - (rows - 1) * gap) / rows) / (7 / 5 + extraRatio);
    const w = Math.min(wByWidth, wByHeight);
    if (w > bestW) { bestW = w; bestCols = cols; }
  }

  grid.style.gap = gap + 'px';
  grid.style.padding = pad + 'px';
  grid.style.gridTemplateColumns = `repeat(${bestCols}, ${Math.floor(bestW)}px)`;
  // Base text size scales with the card width; every card text size is an
  // em multiple of this, so the whole card scales as one unit. The floor
  // keeps many-card layouts readable when cards get small.
  // fitCardText() then grows or shrinks the card text from this base.
  // --tc-base keeps the parts outside the text (price row, VERKAUFT stamp)
  // at the base size whatever the text size becomes.
  const base = Math.max(6, bestW * 0.05);
  grid.dataset.baseFont = String(base);
  grid.style.setProperty('--tc-base', base + 'px');
  grid.style.fontSize = base + 'px';
}

/* One shared text size for every card on screen: the largest size at
 * which the fullest card's content uses TARGET_FILL of its height and no
 * word has to break mid-word. Grows up to MAX_GROW × the base, shrinks
 * down to MIN_CARD_FONT. Everything on the card front (title, type line,
 * level, description, lore, padding) is em-based, so it all scales together.
 *
 * Measured with .tc-measuring on the grid (css/player.css): the lore loses
 * its bottom-pinning auto margin, so the content's natural height shows,
 * and words may not wrap mid-word, so a too-wide word shows up as
 * horizontal overflow. The 3D flip transforms don't affect layout sizes,
 * so face-down cards measure fine. Binary search on the grid font-size. */
const TARGET_FILL = 0.8;  // the fullest card's content / card height
const MAX_GROW = 2;       // never more than 2 × the base size
const MIN_CARD_FONT = 6;  // px, last resort for very many tiny cards

function fitCardText(grid) {
  if (!grid) return;
  const fronts = [...grid.querySelectorAll('.tc-front')];
  if (!fronts.length) return;
  const base = Number(grid.dataset.baseFont) || parseFloat(grid.style.fontSize) || 12;

  const tooBig = size => {
    grid.style.fontSize = size + 'px';
    for (const f of fronts) {
      if (f.scrollWidth > f.clientWidth + 1) return true; // a word doesn't fit
      const last = f.lastElementChild;
      if (!last) continue;
      const padBottom = parseFloat(getComputedStyle(f).paddingBottom) || 0;
      const content = last.offsetTop + last.offsetHeight + padBottom;
      if (content > f.clientHeight * TARGET_FILL) return true;
    }
    return false;
  };

  grid.classList.add('tc-measuring');
  let lo = Math.max(MIN_CARD_FONT, base * 0.35);
  let hi = Math.max(lo, base * MAX_GROW);
  let size;
  if (!tooBig(hi)) {
    size = hi;
  } else if (tooBig(lo)) {
    size = lo; // even the smallest size is too big: keep it
  } else {
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (tooBig(mid)) hi = mid; else lo = mid;
    }
    size = lo;
  }
  grid.classList.remove('tc-measuring');
  grid.style.fontSize = size + 'px';
}

/* Lay out the open overlay again: card sizes, then the shared text size. */
function refitGrimoire() {
  if (grimoireOverlayEl.classList.contains('hidden')) return;
  const grid = grimoireOverlayEl.querySelector('.tc-grid');
  if (!grid) return;
  fitGrimoireGrid(grid, grid.children.length, overlayIsShop ? PRICE_ROW_RATIO : 0);
  fitCardText(grid);
}

function showGrimoireOverlay(d) {
  clearTimeout(grimoireCloseTimer);
  overlayIsShop = false;
  const cards = Array.isArray(d.cards) ? d.cards : [];

  grimoireOverlayEl.classList.remove('hidden', 'closing', 'revealed', 'instant', 'shop');
  grimoireOverlayEl.innerHTML = '';

  const grid = document.createElement('div');
  grid.className = 'tc-grid';
  cards.forEach((c, i) => grid.appendChild(makeTradingCard(c, i)));
  grimoireOverlayEl.appendChild(grid);
  fitGrimoireGrid(grid, cards.length);
  fitCardText(grid);

  // Window (re)opened after the flip moment: show the fronts immediately.
  if (d.revealed) {
    grimoireOverlayEl.classList.add('revealed', 'instant');
  }
}

/* Shop: the wares are shown face up right away, each with its price.
 * `instant` (an update while the shop is already open) skips the fade-in. */
function showShopOverlay(d) {
  clearTimeout(grimoireCloseTimer);
  const wasVisible = !grimoireOverlayEl.classList.contains('hidden') &&
    !grimoireOverlayEl.classList.contains('closing');
  overlayIsShop = true;
  const cards = (Array.isArray(d.cards) ? d.cards : [])
    .map(c => ({ ...c, priceText: c && c.priceText != null ? c.priceText : '' }));

  grimoireOverlayEl.classList.remove('hidden', 'closing');
  grimoireOverlayEl.classList.add('shop', 'revealed', 'instant');
  if (!wasVisible && !d.instant) {
    // fade the overlay in from transparent
    grimoireOverlayEl.classList.add('closing');
    requestAnimationFrame(() => requestAnimationFrame(() =>
      grimoireOverlayEl.classList.remove('closing')));
  }
  grimoireOverlayEl.innerHTML = '';

  const grid = document.createElement('div');
  grid.className = 'tc-grid';
  cards.forEach((c, i) => grid.appendChild(makeTradingCard(c, i)));
  grimoireOverlayEl.appendChild(grid);
  fitGrimoireGrid(grid, cards.length, PRICE_ROW_RATIO);
  fitCardText(grid);

  // re-enable transitions after the instant layout, so later sold flips animate
  requestAnimationFrame(() => requestAnimationFrame(() =>
    grimoireOverlayEl.classList.remove('instant')));
}

/* Shop: a sold ware turns face-down (VERKAUFT stamp on its back). */
function setShopCardSold(index, sold) {
  if (!overlayIsShop) return;
  const grid = grimoireOverlayEl.querySelector('.tc-grid');
  const wrap = grid && grid.children[Number(index)];
  if (!wrap) return;
  const card = wrap.querySelector('.tc-card');
  if (card) card.style.transitionDelay = '0s'; // no stagger for a single flip
  wrap.classList.toggle('sold', !!sold);
}

function revealGrimoireCards() {
  if (grimoireOverlayEl.classList.contains('hidden')) return;
  grimoireOverlayEl.classList.remove('instant');
  grimoireOverlayEl.classList.add('revealed');
}

function closeGrimoireOverlay() {
  if (grimoireOverlayEl.classList.contains('hidden')) return;
  grimoireOverlayEl.classList.add('closing');
  clearTimeout(grimoireCloseTimer);
  grimoireCloseTimer = setTimeout(() => {
    grimoireCloseTimer = null;
    grimoireOverlayEl.classList.remove('closing', 'revealed', 'instant', 'shop');
    grimoireOverlayEl.innerHTML = '';
    grimoireOverlayEl.classList.add('hidden');
    overlayIsShop = false;
  }, 400);
}

/* ---------- fullscreen ---------- */

function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen();
  } else {
    document.documentElement.requestFullscreen().catch(() => { /* denied */ });
  }
}

fsBtn.addEventListener('click', toggleFullscreen);

window.addEventListener('keydown', e => {
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
});

/* Keep the reveal cards filling the window when it is resized or moved
 * to a display of a different size. */
window.addEventListener('resize', refitGrimoire);

/* Theme fonts load lazily and change the text metrics: fit again once
 * they arrive. */
if (document.fonts) {
  document.fonts.addEventListener('loadingdone', refitGrimoire);
  document.fonts.ready.then(refitGrimoire);
}

/* ---------- announce ourselves to the control surface ---------- */

/* Theme: the control surface pushes it via postMessage; also read the stored
 * choice directly (same origin) so a reload of this window keeps its theme
 * immediately, before the handshake fires. */
try {
  let t = localStorage.getItem('pp_engine_theme');
  if (t === 'alchemy') t = 'steampunk'; // renamed theme (older saves)
  if (t) document.documentElement.dataset.theme = t;
} catch (e) { /* storage unavailable */ }

/* Tell the control surface our size, so its token mini-stage can take the
 * same shape (token positions are % of this window). */
function reportViewport() {
  if (window.opener) {
    window.opener.postMessage({ type: 'player-viewport', w: window.innerWidth, h: window.innerHeight }, '*');
  }
}

let viewportFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(viewportFrame);
  viewportFrame = requestAnimationFrame(reportViewport);
});

window.addEventListener('load', () => {
  if (window.opener) {
    window.opener.postMessage({ type: 'player-ready' }, '*');
    reportViewport();
  }
});