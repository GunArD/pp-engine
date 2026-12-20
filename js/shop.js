'use strict';

/* ============================================================
 * The Shop (Laden) — a priced roll of the Unholy Grimoire
 *
 * A shop is a list of wares drawn from the grimoire database with the
 * Grimoire's own type counts / target level / falloff / eligibility
 * (Grimoire.samplePicks()), each carrying a price:
 *
 *     price curve (⚙ Settings → Shop):
 *       linear       base + step × level     (step = base → base × (level + 1))
 *       exponential  base × growth ^ level
 *       flat         base
 *     then spread ± variance % and rounded to whole coins of the chosen
 *     kind (1 / 5 / 25 / 100 Münzen), never below one such coin
 *
 * Currency: everything is computed and stored in Münzen
 * (1 Münze = 1 Bronze). The coins are only a handling aid for the
 * players and are shown as a split in the GM panel:
 *     5 Bronze = 1 Silber, 5 Silber = 1 Gold, 4 Gold = 1 Platin
 *     → Silber = 5, Gold = 25, Platin = 100 Münzen
 *
 * Every shop is a snapshot (full card text, prices, sold flags), so it
 * reopens exactly as it was even if the database changes. Shops live in
 * the adventure's settings.json (grimoire.shop) and localStorage; every
 * edit autosaves via persistMeta() (js/ui.js).
 *
 * Clicking a ware toggles VERKAUFT (sold). Selling never touches the
 * Grimoire's Owned list.
 *
 * Player-screen orchestration (overlay messages only — audio is left
 * untouched) lives in js/ui.js: startShop / endShop / shopChanged /
 * shopSoldChanged.
 * ============================================================ */

const Shop = (() => {

  /* ---------- currency ---------- */

  const COINS = [
    { short: 'P', name: 'Platin', value: 100 },
    { short: 'G', name: 'Gold', value: 25 },
    { short: 'S', name: 'Silber', value: 5 },
    { short: 'B', name: 'Bronze', value: 1 },
  ];

  function toMuenzen(v) {
    return Math.max(0, Math.round(Number(v) || 0));
  }

  function formatMuenzen(m) {
    return `${toMuenzen(m).toLocaleString('de-DE')} Münzen`;
  }

  /* 137 → [{coin: P, n: 1}, {coin: G, n: 1}, {coin: S, n: 2}, {coin: B, n: 2}] */
  function coinSplit(m) {
    let rest = toMuenzen(m);
    const out = [];
    for (const coin of COINS) {
      const n = Math.floor(rest / coin.value);
      rest -= n * coin.value;
      out.push({ coin, n });
    }
    return out;
  }

  function formatCoins(m, long) {
    const parts = coinSplit(m).filter(p => p.n > 0)
      .map(p => `${p.n} ${long ? p.coin.name : p.coin.short}`);
    return parts.length ? parts.join(' · ') : '—';
  }

  /* ---------- state ---------- */

  let shops = [];            // [{ id, name, created, cards: [card…] }]
  let activeShopId = null;
  let basePrice = 10;        // Münzen at level 0
  let variance = 20;         // ± percent
  let priceModel = 'linear'; // 'linear' | 'exponential' | 'flat'
  let priceStep = 10;        // linear: Münzen added per level
  let priceGrowth = 1.5;     // exponential: factor per level
  let priceRound = 1;        // round to multiples of this many Münzen
  let typeOffsets = {};      // type -> Münzen added to the base price (may be negative)
  let subtypeOffsets = {};   // type -> { subtype -> Münzen }, added on top of the type's offset
  const expandedOffsetTypes = new Set(); // types whose subtype offsets are unfolded
  const PRICE_MODELS = ['linear', 'exponential', 'flat'];
  const ROUND_UNITS = [1, 5, 25, 100];
  let isOpen = false;        // mirrored from js/ui.js (shop on the player screen)
  let soldSound = '';        // SFX file name played when a ware is sold ('' = none)

  /* ---------- DOM ---------- */

  const el = {
    basePrice: document.getElementById('shopBasePrice'),
    variance: document.getElementById('shopVariance'),
    priceModel: document.getElementById('shopPriceModel'),
    priceStep: document.getElementById('shopPriceStep'),
    priceStepLabel: document.getElementById('shopPriceStepLabel'),
    priceGrowth: document.getElementById('shopPriceGrowth'),
    priceGrowthLabel: document.getElementById('shopPriceGrowthLabel'),
    priceRound: document.getElementById('shopPriceRound'),
    pricePreview: document.getElementById('shopPricePreview'),
    typeOffsets: document.getElementById('shopTypeOffsets'),
    rollBtn: document.getElementById('shopRollBtn'),
    repriceBtn: document.getElementById('shopRepriceBtn'),
    openBtn: document.getElementById('shopOpenBtn'),
    select: document.getElementById('shopSelect'),
    name: document.getElementById('shopName'),
    newBtn: document.getElementById('shopNewBtn'),
    deleteBtn: document.getElementById('shopDeleteBtn'),
    cards: document.getElementById('shopCards'),
    total: document.getElementById('shopTotal'),
    soldSound: document.getElementById('shopSoldSound'),
  };

  function setStatusMsg(msg) {
    if (typeof setStatus === 'function') setStatus(msg);
  }

  function persist() {
    if (typeof persistMeta === 'function') persistMeta();
  }

  function newId() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'shop-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function activeShop() {
    return shops.find(s => s.id === activeShopId) || null;
  }

  /* ---------- pricing ---------- */

  /* Base price for a type: the global base plus the type's offset
   * (⚙ Settings → Shop · type price offsets), never below 0. */
  function subOffset(type, subtype) {
    const subs = subtypeOffsets[type];
    return (subs && subs[subtype]) || 0;
  }

  /* subtype == null (type preview / Settings preview): no subtype offset */
  function baseFor(type, subtype) {
    return Math.max(0, basePrice + (typeOffsets[type] || 0) +
      (subtype == null ? 0 : subOffset(type, subtype)));
  }

  /* Price before the random spread, by the chosen curve. */
  function curvePrice(level, type, subtype) {
    const lvl = Math.max(0, Number(level) || 0);
    const base = baseFor(type, subtype);
    if (priceModel === 'flat') return base;
    if (priceModel === 'exponential') return base * Math.pow(priceGrowth, lvl);
    return base + priceStep * lvl;
  }

  /* Round to whole coins of the chosen kind, never below one such coin. */
  function roundPrice(m) {
    return Math.max(priceRound, Math.round(m / priceRound) * priceRound);
  }

  function rollPrice(level, type, subtype) {
    const v = Math.min(100, Math.max(0, variance)) / 100;
    const spread = 1 + v * (Math.random() * 2 - 1);
    return roundPrice(curvePrice(level, type, subtype) * spread);
  }

  /* ---------- per-type base price offsets (Shop tab) ---------- */

  const offsetHints = []; // [{ hint, type, subtype|null }]

  /* database types → their subtypes, in first-seen order */
  function databaseTypes() {
    const out = new Map();
    const entries = typeof Grimoire === 'object' && Grimoire ? Grimoire.getEntries() : [];
    for (const e of entries) {
      if (!out.has(e.type)) out.set(e.type, []);
      const subs = out.get(e.type);
      if (!subs.includes(e.subtype)) subs.push(e.subtype);
    }
    return out;
  }

  function updateOffsetHints() {
    for (const { hint, type, subtype } of offsetHints) {
      hint.textContent = [0, 5, 10]
        .map(l => `lvl ${l}: ${roundPrice(curvePrice(l, type, subtype)).toLocaleString('de-DE')}`)
        .join(' · ') + ' Münzen';
    }
  }

  function offsetInput(value, title, onSet) {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = '1';
    input.value = String(value || 0);
    input.title = title;
    input.addEventListener('change', () => {
      const v = Math.round(Number(input.value)) || 0;
      input.value = String(v);
      onSet(v);
      updateOffsetHints();
      persist();
    });
    return input;
  }

  /* One foldable block per database type: ▸ · name · type offset · price
   * preview, and one row per subtype (offset added on top of the type's).
   * Offsets of types / subtypes missing from the current database stay in state. */
  function renderOffsets() {
    if (!el.typeOffsets) return;
    offsetHints.length = 0;
    el.typeOffsets.innerHTML = '';
    const types = databaseTypes();
    if (!types.size) {
      const empty = document.createElement('div');
      empty.className = 'hint';
      empty.textContent = 'No database loaded.';
      el.typeOffsets.appendChild(empty);
      return;
    }
    for (const [type, subtypes] of types) {
      const block = document.createElement('div');
      block.className = 'grimoire-type-block';

      const row = document.createElement('div');
      row.className = 'grimoire-type-row';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'grimoire-type-toggle';
      const name = document.createElement('span');
      name.className = 'grimoire-type-name';
      name.textContent = type;
      name.title = `${type} — click to set offsets per subtype`;
      const input = offsetInput(typeOffsets[type],
        `Münzen added to the base price for "${type}" (negative = cheaper)`,
        v => { if (v) typeOffsets[type] = v; else delete typeOffsets[type]; });
      const hint = document.createElement('span');
      hint.className = 'grimoire-type-hint';
      row.append(toggle, name, input, hint);
      offsetHints.push({ hint, type, subtype: null });

      const subList = document.createElement('div');
      subList.className = 'grimoire-subtypes';
      for (const sub of subtypes) {
        const srow = document.createElement('label');
        srow.className = 'grimoire-subtype-row shop-offset-row';
        const sname = document.createElement('span');
        sname.className = 'grimoire-type-name';
        sname.textContent = sub || '(no subtype)';
        sname.title = sname.textContent;
        const sinput = offsetInput(subOffset(type, sub),
          `Münzen added on top of the "${type}" offset for subtype "${sub || '(no subtype)'}"`,
          v => {
            const subs = subtypeOffsets[type] || (subtypeOffsets[type] = {});
            if (v) subs[sub] = v; else delete subs[sub];
            if (!Object.keys(subs).length) delete subtypeOffsets[type];
          });
        const shint = document.createElement('span');
        shint.className = 'grimoire-type-hint';
        srow.append(sname, sinput, shint);
        subList.appendChild(srow);
        offsetHints.push({ hint: shint, type, subtype: sub });
      }

      const setOpen = open => {
        if (open) expandedOffsetTypes.add(type); else expandedOffsetTypes.delete(type);
        block.classList.toggle('expanded', open);
        toggle.textContent = open ? '▾' : '▸';
        toggle.title = open ? 'Hide the subtype offsets' : 'Set offsets per subtype';
        toggle.setAttribute('aria-expanded', String(open));
      };
      const flip = () => setOpen(!block.classList.contains('expanded'));
      toggle.addEventListener('click', flip);
      name.addEventListener('click', flip);
      setOpen(expandedOffsetTypes.has(type));

      block.append(row, subList);
      el.typeOffsets.appendChild(block);
    }
    updateOffsetHints();
  }

  function normalizeOffsets(o) {
    const out = {};
    if (!o || typeof o !== 'object') return out;
    for (const [type, v] of Object.entries(o)) {
      const n = Math.round(Number(v));
      if (Number.isFinite(n) && n) out[String(type)] = n;
    }
    return out;
  }

  /* ⚙ Settings: show only the parameter the curve uses, plus a preview of
   * the (unspread) price at a few levels. */
  function updatePricingUI() {
    el.basePrice.value = String(basePrice);
    el.variance.value = String(variance);
    el.priceModel.value = priceModel;
    el.priceStep.value = String(priceStep);
    el.priceGrowth.value = String(priceGrowth);
    el.priceRound.value = String(priceRound);
    el.priceStepLabel.classList.toggle('hidden', priceModel !== 'linear');
    el.priceGrowthLabel.classList.toggle('hidden', priceModel !== 'exponential');
    const levels = [0, 1, 2, 3, 5, 7, 10];
    el.pricePreview.textContent = 'Preview: ' +
      levels.map(l => `lvl ${l}: ${roundPrice(curvePrice(l, null)).toLocaleString('de-DE')}`).join(' · ') +
      ` Münzen` + (variance ? ` (± ${variance} %)` : '') +
      ' — applies to new wares; ↻ Reprice updates the active shop. Per-type offsets: below.';
    updateOffsetHints();
  }

  function setPricing(p) {
    if (typeof p.basePrice === 'number') basePrice = toMuenzen(p.basePrice);
    if (typeof p.variance === 'number') variance = Math.min(100, toMuenzen(p.variance));
    if (PRICE_MODELS.includes(p.priceModel)) priceModel = p.priceModel;
    if (typeof p.priceStep === 'number') priceStep = toMuenzen(p.priceStep);
    if (typeof p.priceGrowth === 'number' && Number.isFinite(p.priceGrowth)) {
      priceGrowth = Math.min(10, Math.max(1, Math.round(p.priceGrowth * 100) / 100));
    }
    if (ROUND_UNITS.includes(+p.priceRound)) priceRound = +p.priceRound;
    updatePricingUI();
  }

  /* ---------- normalization (saved data is untrusted input) ---------- */

  function normalizeCard(c) {
    if (!c || typeof c !== 'object') return null;
    const title = c.title != null ? String(c.title).trim() : '';
    if (!title) return null;
    return {
      key: String(c.key != null ? c.key : title).trim().toLowerCase(),
      title,
      type: c.type != null ? String(c.type) : '',
      subtype: c.subtype != null ? String(c.subtype) : '',
      level: Number.isFinite(+c.level) ? +c.level : 0,
      description: c.description != null ? String(c.description) : '',
      lore: c.lore != null ? String(c.lore) : '',
      price: toMuenzen(c.price),
      sold: !!c.sold,
      from: c.from != null ? String(c.from) : null, // subtype it was drawn for (↻ reroll)
    };
  }

  function normalizeShop(s) {
    if (!s || typeof s !== 'object') return null;
    return {
      id: s.id != null && String(s.id) ? String(s.id) : newId(),
      name: s.name != null && String(s.name).trim() ? String(s.name) : 'Laden',
      created: Number(s.created) || Date.now(),
      cards: Array.isArray(s.cards) ? s.cards.map(normalizeCard).filter(Boolean) : [],
    };
  }

  function cardFromEntry(e) {
    return {
      key: e.key,
      title: e.title,
      type: e.type || '',
      subtype: e.subtype || '',
      level: Number.isFinite(+e.level) ? +e.level : 0,
      description: e.description || '',
      lore: e.lore || '',
      price: rollPrice(e.level, e.type, e.subtype),
      sold: false,
      from: null,
    };
  }

  /* ---------- shop list management ---------- */

  function nextShopName() {
    const names = new Set(shops.map(s => s.name));
    let n = shops.length + 1;
    while (names.has(`Laden ${n}`)) n++;
    return `Laden ${n}`;
  }

  function createShop(cards) {
    const shop = { id: newId(), name: nextShopName(), created: Date.now(), cards: cards || [] };
    shops.push(shop);
    activeShopId = shop.id;
    return shop;
  }

  /* After any change to the active shop: re-render, save, and let js/ui.js
   * refresh the player screen if the shop is open there. */
  function changed() {
    render();
    persist();
    if (typeof shopChanged === 'function') shopChanged();
  }

  function rollShop() {
    if (!Grimoire.entryCount()) {
      setStatusMsg('No database loaded — load an adventure folder with a database/ subfolder.');
      return;
    }
    const groups = Grimoire.samplePicks();
    const cards = [];
    for (const g of groups) {
      for (const e of g.picks) {
        const card = cardFromEntry(e);
        card.from = g.from ? (g.from.get(e.key) ?? null) : null;
        cards.push(card);
      }
    }
    if (!groups.length) {
      setStatusMsg('Set at least one type count (above) to roll a shop.');
      return;
    }
    const shop = createShop(cards);
    changed();
    const summary = groups.map(g => `${g.picks.length}/${g.requested} ${g.type}`).join(', ');
    setStatusMsg(`«${shop.name}» rolled: ${summary}.`);
  }

  function reprice() {
    const shop = activeShop();
    if (!shop || !shop.cards.length) {
      setStatusMsg('No wares to reprice — roll a shop first.');
      return;
    }
    let n = 0;
    for (const c of shop.cards) {
      if (c.sold) continue;
      c.price = rollPrice(c.level, c.type, c.subtype);
      n++;
    }
    changed();
    setStatusMsg(`Repriced ${n} ware(s) in «${shop.name}» (sold wares keep their price).`);
  }

  function addEntry(e) {
    if (!e) return;
    let shop = activeShop();
    if (!shop) shop = createShop([]);
    if (shop.cards.some(c => c.key === e.key)) {
      setStatusMsg(`«${e.title}» is already in «${shop.name}».`);
      return;
    }
    const card = cardFromEntry(e);
    shop.cards.push(card);
    changed();
    setStatusMsg(`Added «${e.title}» to «${shop.name}» for ${formatMuenzen(card.price)}.`);
  }

  /* Undoable for a few seconds (js/toast.js). */
  function removeCard(index) {
    const shop = activeShop();
    if (!shop || !shop.cards[index]) return;
    const [card] = shop.cards.splice(index, 1);
    changed();
    Toast.undo(`Removed «${card.title}» from «${shop.name}»`, {
      undo() {
        if (!shops.includes(shop) || shop.cards.includes(card)) return;
        shop.cards.splice(Math.min(index, shop.cards.length), 0, card);
        activeShopId = shop.id;
        changed();
      },
    });
  }

  /* ↻ Replace one ware with a new draw (same type, and the same subtype if it
   * was drawn by a subtype count), freshly priced. Sold wares stay. */
  function rerollCard(index) {
    const shop = activeShop();
    const card = shop && shop.cards[index];
    if (!card) return;
    if (card.sold) {
      setStatusMsg(`«${card.title}» is sold — put it back on sale to reroll it.`);
      return;
    }
    const live = Grimoire.findEntry(card.key);
    const next = Grimoire.drawReplacement(card.type, card.from,
      shop.cards.map(c => c.key), !!(live && live.gate.length));
    if (!next) {
      setStatusMsg(`No other eligible ${card.type}${card.from != null ? ` (${card.from || 'no subtype'})` : ''} to replace «${card.title}».`);
      return;
    }
    const fresh = cardFromEntry(next);
    fresh.from = card.from;
    shop.cards[index] = fresh;
    changed();
    setStatusMsg(`Rerolled «${card.title}» → «${fresh.title}» for ${formatMuenzen(fresh.price)}.`);
  }

  function toggleSold(index) {
    const shop = activeShop();
    const card = shop && shop.cards[index];
    if (!card) return;
    card.sold = !card.sold;
    if (card.sold) playSoldSound();
    render();
    persist();
    if (typeof shopSoldChanged === 'function') shopSoldChanged(index, card.sold);
    setStatusMsg(card.sold
      ? `«${card.title}» — VERKAUFT für ${formatMuenzen(card.price)} (${formatCoins(card.price, true)}).`
      : `«${card.title}» is for sale again.`);
  }

  function setCardPrice(index, value) {
    const shop = activeShop();
    const card = shop && shop.cards[index];
    if (!card) return;
    card.price = toMuenzen(value);
    persist();
    updateTotal();
    if (typeof shopChanged === 'function') shopChanged();
  }

  function selectShop(id) {
    if (!shops.some(s => s.id === id)) return;
    activeShopId = id;
    changed();
    const shop = activeShop();
    setStatusMsg(`Opened «${shop.name}» (${shop.cards.length} ware(s)).`);
  }

  function newEmptyShop() {
    const shop = createShop([]);
    changed();
    setStatusMsg(`«${shop.name}» created — add wares with 🛒 in the Owned list.`);
  }

  function deleteActiveShop() {
    const shop = activeShop();
    if (!shop) return;
    if (isOpen && typeof endShop === 'function') endShop();
    const idx = shops.indexOf(shop);
    shops.splice(idx, 1);
    const next = shops[Math.min(idx, shops.length - 1)];
    activeShopId = next ? next.id : null;
    changed();
    // no confirm dialog — the deletion can be undone for a few seconds
    Toast.undo(`Deleted shop «${shop.name}»`, {
      undo() {
        if (shops.includes(shop)) return;
        shops.splice(Math.min(idx, shops.length), 0, shop);
        activeShopId = shop.id;
        changed();
      },
    });
  }

  /* ---------- rendering ---------- */

  function renderSelect() {
    el.select.innerHTML = '';
    if (!shops.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'no saved shops';
      el.select.appendChild(opt);
      el.select.disabled = true;
      return;
    }
    el.select.disabled = false;
    for (const s of shops) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.name} (${s.cards.length})`;
      el.select.appendChild(opt);
    }
    el.select.value = activeShopId || '';
  }

  function updateTotal() {
    const shop = activeShop();
    if (!shop || !shop.cards.length) { el.total.textContent = ''; return; }
    const forSale = shop.cards.filter(c => !c.sold);
    const sum = forSale.reduce((a, c) => a + c.price, 0);
    const sold = shop.cards.length - forSale.length;
    el.total.textContent = `${forSale.length} for sale · ${formatMuenzen(sum)}` +
      (sold ? ` · ${sold} verkauft` : '');
  }

  function makeShopCard(c, index) {
    const card = document.createElement('div');
    card.className = 'grimoire-card shop-card' + (c.sold ? ' sold' : '');
    card.title = c.sold
      ? 'VERKAUFT — click to put it back on sale'
      : 'Click to mark VERKAUFT (turns the card face-down on the player screen)';

    const head = document.createElement('div');
    head.className = 'grimoire-card-head';
    const title = document.createElement('span');
    title.className = 'grimoire-card-title';
    title.textContent = c.title;
    title.addEventListener('click', ev => {
      ev.stopPropagation();
      // prefer the live database entry (has requires / source); fall back
      // to the shop's own snapshot
      const live = Grimoire.findEntry(c.key);
      Grimoire.showEntryDetail(live || { ...c, requires: [], source: '' });
    });
    const badge = document.createElement('span');
    badge.className = 'grimoire-badge';
    badge.textContent = `lvl ${c.level}`;
    const removeBtn = document.createElement('button');
    removeBtn.className = 'grimoire-remove-btn';
    removeBtn.textContent = '✕';
    removeBtn.title = 'Remove from the shop';
    removeBtn.addEventListener('click', ev => { ev.stopPropagation(); removeCard(index); });
    const rerollBtn = document.createElement('button');
    rerollBtn.className = 'grimoire-reroll-btn';
    rerollBtn.textContent = '↻';
    rerollBtn.title = c.sold
      ? 'Sold — put it back on sale to reroll it'
      : 'Reroll this ware (same type / subtype, not already in the shop, new price)';
    rerollBtn.addEventListener('click', ev => { ev.stopPropagation(); rerollCard(index); });
    head.append(title, badge, rerollBtn, removeBtn);

    const meta = document.createElement('div');
    meta.className = 'grimoire-card-meta';
    meta.textContent = [c.type, c.subtype].filter(Boolean).join(' · ');

    const priceRow = document.createElement('div');
    priceRow.className = 'shop-price-row';
    // clicks inside the price row edit the price — never toggle sold
    priceRow.addEventListener('click', ev => ev.stopPropagation());
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.step = '1';
    input.className = 'shop-price-input';
    input.value = String(c.price);
    input.title = 'Price in Münzen (1 Münze = 1 Bronze)';
    const unit = document.createElement('span');
    unit.className = 'shop-price-unit';
    unit.textContent = 'Münzen';
    const coins = document.createElement('span');
    coins.className = 'shop-coins hint';
    coins.textContent = formatCoins(c.price);
    coins.title = formatCoins(c.price, true);
    input.addEventListener('input', () => {
      const m = toMuenzen(input.value);
      coins.textContent = formatCoins(m);
      coins.title = formatCoins(m, true);
    });
    input.addEventListener('change', () => {
      input.value = String(toMuenzen(input.value));
      setCardPrice(index, input.value);
    });
    priceRow.append(input, unit, coins);

    const stamp = document.createElement('span');
    stamp.className = 'shop-stamp';
    stamp.textContent = 'VERKAUFT';

    card.append(head, meta, priceRow, stamp);
    card.addEventListener('click', () => toggleSold(index));
    return card;
  }

  function render() {
    renderSelect();
    const shop = activeShop();
    el.name.value = shop ? shop.name : '';
    el.name.disabled = !shop;
    el.deleteBtn.disabled = !shop;
    el.repriceBtn.disabled = !shop || !shop.cards.length;

    el.cards.innerHTML = '';
    if (!shop) {
      const hint = document.createElement('div');
      hint.className = 'hint';
      hint.textContent = 'No shop yet — set the type counts above and roll one, or add wares with 🛒 in the Owned list.';
      el.cards.appendChild(hint);
    } else if (!shop.cards.length) {
      const hint = document.createElement('div');
      hint.className = 'hint';
      hint.textContent = 'This shop is empty — add wares with 🛒 in the Owned list.';
      el.cards.appendChild(hint);
    } else {
      const frag = document.createDocumentFragment();
      shop.cards.forEach((c, i) => frag.appendChild(makeShopCard(c, i)));
      el.cards.appendChild(frag);
    }
    updateTotal();
    updateOpenBtn();
  }

  function updateOpenBtn() {
    const shop = activeShop();
    const hasCards = !!shop && shop.cards.length > 0;
    el.openBtn.disabled = !hasCards && !isOpen;
    el.openBtn.textContent = isOpen ? '■ Close shop' : '☠ Open shop on player screen';
    el.openBtn.classList.toggle('active', isOpen);
  }

  /* ---------- Verkauft sound (a loaded SFX, fired by js/ui.js) ---------- */

  function playSoldSound() {
    if (soldSound && typeof triggerSfxByName === 'function') triggerSfxByName(soldSound);
  }

  /* ⚙ Settings → Shop: one option per loaded sound effect. A chosen sound
   * that isn't loaded (yet) stays selected, marked "(not loaded)". */
  function renderSoldSoundOptions() {
    if (!el.soldSound) return;
    const names = typeof sfxSoundNames === 'function' ? sfxSoundNames() : [];
    const label = n => (typeof displayName === 'function' ? displayName(n) : n);
    el.soldSound.innerHTML = '';
    const add = (value, text) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = text;
      el.soldSound.appendChild(opt);
    };
    add('', '— none —');
    for (const n of names) add(n, label(n));
    if (soldSound && !names.includes(soldSound)) add(soldSound, `${label(soldSound)} (not loaded)`);
    el.soldSound.value = soldSound;
  }

  /* ---------- wiring ---------- */

  const pricingInputs = [
    ['basePrice', v => ({ basePrice: +v })],
    ['variance', v => ({ variance: +v })],
    ['priceModel', v => ({ priceModel: v })],
    ['priceStep', v => ({ priceStep: +v })],
    ['priceGrowth', v => ({ priceGrowth: parseFloat(v) || 1 })],
    ['priceRound', v => ({ priceRound: +v })],
  ];
  for (const [name, toPatch] of pricingInputs) {
    el[name].addEventListener('change', () => {
      setPricing(toPatch(el[name].value));
      persist();
    });
  }
  el.rollBtn.addEventListener('click', rollShop);
  el.repriceBtn.addEventListener('click', reprice);
  el.openBtn.addEventListener('click', () => {
    if (isOpen) {
      if (typeof endShop === 'function') endShop();
    } else if (typeof startShop === 'function') {
      startShop();
    }
  });
  el.select.addEventListener('change', () => selectShop(el.select.value));
  el.name.addEventListener('input', () => {
    const shop = activeShop();
    if (!shop) return;
    shop.name = el.name.value;
    const opt = el.select.querySelector(`option[value="${CSS.escape(shop.id)}"]`);
    if (opt) opt.textContent = `${shop.name} (${shop.cards.length})`;
    persist();
  });
  el.name.addEventListener('change', () => {
    const shop = activeShop();
    if (shop && !shop.name.trim()) { shop.name = nextShopName(); render(); persist(); }
  });
  el.newBtn.addEventListener('click', newEmptyShop);
  el.soldSound.addEventListener('change', () => {
    soldSound = el.soldSound.value;
    renderSoldSoundOptions(); // drops a stale "(not loaded)" option
    persist();
    playSoldSound(); // preview
  });
  el.deleteBtn.addEventListener('click', deleteActiveShop);

  render();
  updatePricingUI();
  renderOffsets();
  renderSoldSoundOptions();

  /* ---------- public API (used by js/ui.js and js/grimoire.js) ---------- */

  return {
    addEntry,

    /** The active shop's wares as player-screen trading cards. */
    getOverlayCards() {
      const shop = activeShop();
      if (!shop) return [];
      return shop.cards.map(c => ({
        title: c.title,
        type: c.type,
        subtype: c.subtype,
        level: c.level,
        description: c.description,
        lore: c.lore,
        priceText: formatMuenzen(c.price),
        sold: c.sold,
      }));
    },
    getActiveShopName() { const s = activeShop(); return s ? s.name : ''; },

    /** Mirror of the player-screen state, set by js/ui.js. */
    setOpen(open) {
      isOpen = !!open;
      updateOpenBtn();
    },

    /* ----- persistence ----- */
    getState() {
      return {
        shops: shops.map(s => ({ ...s, cards: s.cards.map(c => ({ ...c })) })),
        activeShopId,
        basePrice,
        variance,
        priceModel,
        priceStep,
        priceGrowth,
        priceRound,
        typeOffsets: { ...typeOffsets },
        subtypeOffsets: JSON.parse(JSON.stringify(subtypeOffsets)),
        soldSound,
      };
    },
    setState(s) {
      s = s && typeof s === 'object' ? s : {};
      shops = Array.isArray(s.shops) ? s.shops.map(normalizeShop).filter(Boolean) : [];
      activeShopId = shops.some(x => x.id === s.activeShopId)
        ? s.activeShopId
        : (shops.length ? shops[shops.length - 1].id : null);
      // older saves have only basePrice / variance: linear with step = base
      // reproduces their base × (level + 1) prices
      const legacy = typeof s.priceModel !== 'string' && typeof s.basePrice === 'number';
      typeOffsets = normalizeOffsets(s.typeOffsets);
      subtypeOffsets = {};
      if (s.subtypeOffsets && typeof s.subtypeOffsets === 'object') {
        for (const [type, subs] of Object.entries(s.subtypeOffsets)) {
          const n = normalizeOffsets(subs);
          if (Object.keys(n).length) subtypeOffsets[String(type)] = n;
        }
      }
      setPricing(legacy ? { ...s, priceModel: 'linear', priceStep: s.basePrice } : s);
      soldSound = typeof s.soldSound === 'string' ? s.soldSound : '';
      renderSoldSoundOptions();
      renderOffsets();
      render();
    },
    /** Re-render the type offset rows (database loaded / reset). */
    refreshTypes: renderOffsets,
    /** Re-list the Verkauft-sound choices (the SFX list changed). */
    refreshSoldSoundOptions: renderSoldSoundOptions,
    /** Clean state for a newly loaded adventure folder. */
    reset() {
      shops = [];
      activeShopId = null;
      render();
    },

    /* ----- currency helpers ----- */
    formatMuenzen,
    formatCoins,
  };
})();
