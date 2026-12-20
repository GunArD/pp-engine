'use strict';

/* ============================================================
 * The Unholy Grimoire — database randomizer panel
 *
 * Input: every .json file from the adventure's database/
 * subfolder (folder alias: db / databases). Each file is an
 * array of entries:
 *
 *   { title, type, subtype, level, description, lore, requires[] }
 *
 * `requires` lists the titles of other entries an entry needs.
 *
 * Rules implemented here:
 *  - Per-type counts + level-weighted sampling:
 *        weight = falloff ^ |level − targetLevel|
 *    so the further an entry sits from the picked level, the
 *    less likely it is to be rolled.
 *  - The only gate before a roll: an entry appears in the pool
 *    exactly when its `requires` are all covered by the owned
 *    titles (and the entry itself is not owned yet). The requires
 *    check (and the follow-up rule below) only applies to entries of
 *    the types in REQUIRES_GATED_TYPES (Fähigkeit); every other
 *    type ignores `requires` for rolling (still shown as info).
 *  - Follow-ups: when the player owns titles that eligible entries of
 *    a type require, exactly one pick of that type is such a follow-up
 *    (more only if the other entries can't fill the count). Applies to
 *    rolls and the shop (both use samplePicks()).
 *  - Ownership changes ONLY via the Owned-list checkboxes —
 *    clicking a rolled result card never marks anything owned; it
 *    just shows a status reminder (player possessions are tracked
 *    by other means).
 *  - Owned titles persist into the adventure's settings.json
 *    (and localStorage for the no-folder mode) — see js/ui.js.
 *
 * Player-screen reveal: the ☠ button turns the current roll into trading
 * cards on the player window — face-down at first, flipping toward the
 * players after a configurable delay. Starting the reveal fires the chosen
 * reveal sound — one of the loaded sound effects, played like its SFX button
 * (no ducking). The GM ends the reveal by clicking a choice card here (or the
 * button again); the orchestration (postMessage to the player window, timer)
 * lives in js/ui.js.
 * ============================================================ */

const Grimoire = (() => {

  /* ---------- state ---------- */

  let entries = [];             // normalized entries, in load order
  let typeOrder = [];           // type names, first-seen order
  let typeTotals = new Map();  // type -> total entry count in the database
  const owned = new Set();      // lowercased title keys owned by the player
  let unresolvableEntries = 0;  // entries whose requires point at unknown titles
  let targetLevel = 1;
  let falloff = 0.5;
  let results = [];             // current roll: [{ type, picks: [entry…], from: Map(key -> subtype|null) }]

  /* ---------- player-screen reveal state ---------- */

  let revealSound = '';           // SFX file name fired when a reveal starts ('' = none)
  let revealDelaySec = 8;         // face-down time before the cards flip
  let choiceModeActive = false;   // true while a player-screen reveal runs

  const typeControls = new Map(); // type -> { input, hint, subs: Map(subtype -> { input, hint }) }
  const expandedTypes = new Set(); // types whose subtype counts are unfolded

  /* ---------- DOM ---------- */

  const el = {
    typeCounts: document.getElementById('grimoireTypeCounts'),
    poolHint: document.getElementById('grimoirePoolHint'),
    ownedSearch: document.getElementById('grimoireOwnedSearch'),
    ownedList: document.getElementById('grimoireOwned'),
    ownedCount: document.getElementById('grimoireOwnedCount'),
    results: document.getElementById('grimoireResults'),
    revealBlock: document.getElementById('grimoireRevealBlock'),
    reveal: document.getElementById('grimoireReveal'),
    targetLevel: document.getElementById('grimoireTargetLevel'),
    falloff: document.getElementById('grimoireFalloff'),
    falloffVal: document.getElementById('grimoireFalloffVal'),
    rollBtn: document.getElementById('grimoireRollBtn'),
    clearBtn: document.getElementById('grimoireClearBtn'),
    revealBtn: document.getElementById('grimoireRevealBtn'),
    revealSound: document.getElementById('grimoireRevealSound'),
    revealDelayInput: document.getElementById('grimoireRevealDelay'),
  };

  const key = t => String(t == null ? '' : t).trim().toLowerCase();

  /* Types whose `requires` are checked before a roll (lowercased keys).
   * Entries of any other type ignore `requires` for eligibility and
   * the follow-up rule. */
  const REQUIRES_GATED_TYPES = new Set(['fähigkeit']);
  const isGatedType = type => REQUIRES_GATED_TYPES.has(key(type));

  /* `Requires: …` label for cards and the detail view; flags requires
   * that are not checked for this entry's type. */
  function requiresLabel(e) {
    if (!e.requires || !e.requires.length) return '';
    return `Requires: ${e.requires.join(', ')}` + (isGatedType(e.type) ? '' : ' (not checked)');
  }

  /* ---------- entry normalization ---------- */

  function normalizeEntry(raw, source) {
    if (!raw || typeof raw !== 'object') return null;
    const title = raw.title != null ? String(raw.title).trim() : '';
    if (!title) return null;
    const type = raw.type != null && String(raw.type).trim() ? String(raw.type).trim() : 'Unknown';
    const requires = Array.isArray(raw.requires)
      ? [...new Set(raw.requires.map(key).filter(Boolean))]
      : [];
    return {
      title,
      key: key(title),
      type,
      subtype: raw.subtype != null ? String(raw.subtype).trim() : '',
      level: Number.isFinite(+raw.level) ? +raw.level : 0,
      description: raw.description != null ? String(raw.description) : '',
      lore: raw.lore != null ? String(raw.lore) : '',
      requires,                                  // all requires (display)
      gate: isGatedType(type) ? requires : [],   // requires checked before a roll
      source: source || '',
    };
  }

  /* Entries whose `requires` point at a title that has no entry at all can
   * never be satisfied — count them so the pool hint can warn about it. */
  function countUnresolvable() {
    const titleKeys = new Set(entries.map(e => e.key));
    let bad = 0;
    for (const e of entries) {
      if (e.gate.some(r => !titleKeys.has(r))) bad++;
    }
    unresolvableEntries = bad;
  }

  /* ---------- pool logic ---------- */

  /* The only gate before a roll: an entry is eligible when it is not
   * owned yet and every title it requires is owned (requires only
   * count for gated types, see REQUIRES_GATED_TYPES). */
  function isEligible(e) {
    if (owned.has(e.key)) return false;
    return e.gate.every(r => owned.has(r));
  }

  function eligibleForType(type) {
    return entries.filter(e => e.type === type && isEligible(e));
  }

  /* ---------- level-weighted sampling ---------- */

  function weightFor(e) {
    return Math.pow(falloff, Math.abs(e.level - targetLevel));
  }

  function shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  /* Weighted sample without replacement (Efraimidis–Spirakis):
   * order by ln(U)/weight, take the top n. */
  function weightedSample(list, n) {
    if (n <= 0) return [];
    if (list.length <= n) return shuffle(list.slice());
    const keyed = list.map(e => {
      const w = Math.max(weightFor(e), 1e-12);
      const u = Math.random() || 1e-12;
      return { e, k: Math.log(u) / w };
    });
    keyed.sort((a, b) => b.k - a.k);
    return keyed.slice(0, n).map(x => x.e);
  }

  /* Follow-up rule: when the pool holds follow-ups (eligible entries with a
   * non-empty checked `requires` (gated types only) — eligibility means every
   * required title is owned),
   * exactly one pick is a follow-up. The other slots come from the
   * non-follow-ups; only if those run out are the remaining slots filled
   * with further follow-ups. Level weighting applies within each sub-pool. */
  function sampleWithFollowUp(pool, n, wantFollowUp = true) {
    const followUps = pool.filter(e => e.gate.length);
    if (n <= 0 || !followUps.length) return weightedSample(pool, n);
    const first = wantFollowUp ? weightedSample(followUps, 1) : [];
    const others = weightedSample(pool.filter(e => !e.gate.length), n - first.length);
    const fill = weightedSample(followUps.filter(e => e !== first[0]),
      n - first.length - others.length);
    return shuffle([...first, ...others, ...fill]);
  }

  /* One type's draw: first the per-subtype counts (only that subtype),
   * then the type's own count from every subtype. Nothing is drawn twice.
   * The follow-up rule holds per type: only the first draw that can
   * place a follow-up gets the guaranteed one. */
  function sampleType(type, anyCount, subCounts) {
    const pool = eligibleForType(type);
    const picks = [];
    const from = new Map(); // key -> subtype the pick was drawn for (null = any)
    const draw = (list, n, sub) => {
      if (n <= 0) return;
      const avail = list.filter(e => !picks.includes(e));
      const want = !picks.some(e => e.gate.length);
      for (const e of sampleWithFollowUp(avail, n, want)) { picks.push(e); from.set(e.key, sub); }
    };
    for (const [sub, n] of subCounts) draw(pool.filter(e => e.subtype === sub), n, sub);
    draw(pool, anyCount, null);
    return { picks, from };
  }

  /* ↻ Reroll one entry (roll results and shop): a single new draw from the
   * same type — and the same subtype if the entry was drawn by a subtype
   * count (`from`) — with the usual eligibility and level weighting,
   * skipping every key in `excludeKeys`. A follow-up is replaced by a
   * follow-up when one is available. Returns the entry or null. */
  function drawReplacement(type, from, excludeKeys, wasFollowUp) {
    const exclude = new Set(excludeKeys);
    const pool = eligibleForType(type).filter(e =>
      !exclude.has(e.key) && (from == null || e.subtype === from));
    return sampleWithFollowUp(pool, 1, !!wasFollowUp)[0] || null;
  }

  function rerollResult(e) {
    if (choiceModeActive) {
      setStatusMsg('End the reveal before rerolling an entry.');
      return;
    }
    const group = results.find(g => g.picks.includes(e));
    if (!group) return;
    const from = group.from ? group.from.get(e.key) : null;
    const taken = results.flatMap(g => g.picks.map(p => p.key));
    const next = drawReplacement(group.type, from ?? null, taken, e.gate.length > 0);
    if (!next) {
      setStatusMsg(`No other eligible ${group.type}${from != null ? ` (${from || 'no subtype'})` : ''} to replace «${e.title}».`);
      return;
    }
    group.picks[group.picks.indexOf(e)] = next;
    if (!group.from) group.from = new Map();
    group.from.delete(e.key);
    group.from.set(next.key, from ?? null);
    renderResults();
    setStatusMsg(`Rerolled «${e.title}» → «${next.title}».`);
  }

  /* ---------- owned titles ---------- */

  function addOwnedTitle(k) {
    if (owned.has(k)) return [];
    owned.add(k);
    return [k];
  }

  function removeOwnedTitle(k) {
    owned.delete(k);
  }

  function persist() {
    // Keep settings.json + localStorage in sync (defined in js/ui.js).
    if (typeof persistMeta === 'function') persistMeta();
  }

  /* ---------- rendering ---------- */

  const countOf = input => Math.max(0, parseInt(input.value, 10) || 0);

  function makeCountInput(value, title) {
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.step = '1';
    input.value = String(value || 0);
    input.title = title;
    input.addEventListener('change', () => {
      input.value = String(countOf(input));
      refreshPoolHint();
    });
    return input;
  }

  const subLabel = sub => sub || '(no subtype)';

  /* One block per type: ▸ toggle · name · count ("any subtype") · hint,
   * and a foldable list with one count per subtype. */
  function renderTypeControls() {
    // remember already-entered counts across rebuilds
    const prev = new Map();
    const prevSub = new Map();
    for (const [type, refs] of typeControls) {
      prev.set(type, countOf(refs.input));
      for (const [sub, s] of refs.subs) prevSub.set(`${type}\u0000${sub}`, countOf(s.input));
    }
    typeControls.clear();
    el.typeCounts.innerHTML = '';
    for (const type of typeOrder) {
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
      name.title = `${type} — click to choose counts per subtype`;

      const input = makeCountInput(prev.get(type),
        `How many "${type}" entries to roll from any subtype (on top of the per-subtype counts)`);

      const hint = document.createElement('span');
      hint.className = 'grimoire-type-hint';

      row.append(toggle, name, input, hint);

      // subtypes, in first-seen order
      const subList = document.createElement('div');
      subList.className = 'grimoire-subtypes';
      const subs = new Map();
      for (const e of entries) {
        if (e.type !== type || subs.has(e.subtype)) continue;
        const srow = document.createElement('label');
        srow.className = 'grimoire-subtype-row';
        const sname = document.createElement('span');
        sname.className = 'grimoire-type-name';
        sname.textContent = subLabel(e.subtype);
        sname.title = subLabel(e.subtype);
        const sinput = makeCountInput(prevSub.get(`${type}\u0000${e.subtype}`),
          `How many "${type}" entries of subtype "${subLabel(e.subtype)}" to roll`);
        const shint = document.createElement('span');
        shint.className = 'grimoire-type-hint';
        srow.append(sname, sinput, shint);
        subList.appendChild(srow);
        subs.set(e.subtype, { input: sinput, hint: shint });
      }

      const setOpen = open => {
        if (open) expandedTypes.add(type); else expandedTypes.delete(type);
        block.classList.toggle('expanded', open);
        toggle.textContent = open ? '▾' : '▸';
        toggle.title = open ? 'Hide the subtype counts' : 'Choose counts per subtype';
        toggle.setAttribute('aria-expanded', String(open));
      };
      const flip = () => setOpen(!block.classList.contains('expanded'));
      toggle.addEventListener('click', flip);
      name.addEventListener('click', flip);
      setOpen(expandedTypes.has(type));

      block.append(row, subList);
      el.typeCounts.appendChild(block);
      typeControls.set(type, { input, hint, subs });
    }
  }

  function renderOwned() {
    el.ownedList.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const e of entries) {
      const row = document.createElement('label');
      row.className = 'grimoire-owned-row';
      row.dataset.key = e.key;
      row.dataset.search = `${e.title} ${e.type} ${e.subtype}`.toLowerCase();

      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = owned.has(e.key);
      box.addEventListener('change', () => {
        if (box.checked) {
          const added = addOwnedTitle(e.key);
          syncOwnedUI();
          if (added.length) showReveal(added);
          persist();
        } else {
          removeOwnedTitle(e.key);
          syncOwnedUI();
          persist();
        }
      });

      const title = document.createElement('button');
      title.className = 'grimoire-owned-title';
      title.type = 'button';
      title.textContent = e.title;
      title.title = e.description || e.title;
      // Clicking the title opens the full-entry overlay. The title is a
      // <button> on purpose: per HTML spec a <label>'s activation behavior
      // does nothing for interactive-content descendants, so opening the
      // detail view never toggles the row's owned checkbox.
      title.addEventListener('click', ev => { ev.stopPropagation(); showEntryDetail(e); });

      const meta = document.createElement('span');
      meta.className = 'grimoire-owned-meta';
      meta.textContent = [e.type, e.subtype, `lvl ${e.level}`].filter(Boolean).join(' · ');

      const addBtn = document.createElement('button');
      addBtn.className = 'grimoire-add-btn';
      addBtn.textContent = '+';
      addBtn.title = 'Add this entry to the roll results';
      addBtn.addEventListener('click', ev => { ev.stopPropagation(); addEntryToResults(e); });

      // 🛒 adds the entry to the active shop (js/shop.js), priced with the
      // shop's current base price / variance
      const shopBtn = document.createElement('button');
      shopBtn.className = 'grimoire-add-btn';
      shopBtn.textContent = '🛒';
      shopBtn.title = 'Add this entry to the active shop';
      shopBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof Shop === 'object' && Shop) Shop.addEntry(e);
      });

      row.append(box, title, meta, addBtn, shopBtn);
      frag.appendChild(row);
    }
    el.ownedList.appendChild(frag);
    applyOwnedSearch();
  }

  function applyOwnedSearch() {
    const q = (el.ownedSearch.value || '').trim().toLowerCase();
    for (const row of el.ownedList.children) {
      row.style.display = !q || row.dataset.search.includes(q) ? '' : 'none';
    }
  }

  /* ---------- manual results editing (search → roll results) ---------- */

  /* Add a specific entry to the roll results, in its type's group.
   * Manual adds are a GM override: eligibility (owned / requires) is
   * not enforced here. Duplicates are rejected. */
  function addEntryToResults(e) {
    let group = results.find(g => g.type === e.type);
    if (!group) {
      group = { type: e.type, picks: [], from: new Map() };
      results.push(group);
    }
    if (group.picks.some(p => p.key === e.key)) {
      setStatusMsg(`«${e.title}» is already in the roll results.`);
      return;
    }
    group.picks.push(e);
    renderResults();
    setStatusMsg(`Added «${e.title}» to the roll results (${e.type}).`);
  }

  function removeEntryFromResults(e) {
    let removed = false;
    for (const g of results) {
      const before = g.picks.length;
      g.picks = g.picks.filter(p => p.key !== e.key);
      if (g.picks.length !== before) removed = true;
    }
    results = results.filter(g => g.picks.length > 0);
    renderResults();
    setStatusMsg(removed
      ? `Removed «${e.title}» from the roll results.`
      : `«${e.title}» is not in the roll results.`);
  }

  /* ---------- full-entry detail overlay ---------- */

  let detailDlg = null;

  function showEntryDetail(e) {
    if (!detailDlg) {
      detailDlg = document.createElement('dialog');
      detailDlg.className = 'grimoire-detail';
      // clicking the backdrop (the dialog element itself) closes it;
      // Esc closes it natively
      detailDlg.addEventListener('click', ev => {
        if (ev.target === detailDlg) detailDlg.close();
      });
      document.body.appendChild(detailDlg);
    }

    detailDlg.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'grimoire-detail-head';
    const title = document.createElement('span');
    title.className = 'grimoire-detail-title';
    title.textContent = e.title;
    const badge = document.createElement('span');
    badge.className = 'grimoire-badge';
    badge.textContent = `lvl ${e.level}`;
    const closeBtn = document.createElement('button');
    closeBtn.className = 'grimoire-detail-close';
    closeBtn.textContent = '✕';
    closeBtn.title = 'Close';
    closeBtn.addEventListener('click', () => detailDlg.close());
    head.append(title, badge, closeBtn);

    const meta = document.createElement('div');
    meta.className = 'grimoire-detail-meta';
    meta.textContent = [e.type, e.subtype].filter(Boolean).join(' · ');

    detailDlg.append(head, meta);

    if (e.description) {
      const desc = document.createElement('div');
      desc.className = 'grimoire-detail-desc';
      desc.textContent = e.description;
      detailDlg.appendChild(desc);
    }
    if (e.lore) {
      const lore = document.createElement('div');
      lore.className = 'grimoire-detail-lore';
      lore.textContent = e.lore;
      detailDlg.appendChild(lore);
    }
    if (e.requires.length) {
      const reqs = document.createElement('div');
      reqs.className = 'grimoire-detail-reqs';
      reqs.textContent = requiresLabel(e);
      detailDlg.appendChild(reqs);
    }
    if (e.source) {
      const src = document.createElement('div');
      src.className = 'grimoire-detail-source hint';
      src.textContent = `Source: ${e.source}`;
      detailDlg.appendChild(src);
    }

    detailDlg.showModal();
  }

  function syncOwnedUI() {
    // checkboxes reflect the owned set
    for (const row of el.ownedList.children) {
      const box = row.querySelector('input[type=checkbox]');
      box.checked = owned.has(row.dataset.key);
    }
    // claimed cards stay visibly claimed
    for (const card of el.results.querySelectorAll('.grimoire-card')) {
      card.classList.toggle('claimed', owned.has(card.dataset.key));
    }
    el.ownedCount.textContent = owned.size ? `${owned.size} owned` : '';
    refreshPoolHint();
    notifyBrewing();
  }

  /* The brewing station (js/brewing.js) mirrors the database + owned set;
   * the shop's type price offsets (js/shop.js) list the database types. */
  function notifyBrewing() {
    if (typeof Brewing === 'object' && Brewing) Brewing.refresh();
    if (typeof Abilities === 'object' && Abilities) Abilities.refresh();
    if (typeof Shop === 'object' && Shop) Shop.refreshTypes();
  }

  function refreshPoolHint() {
    // per-type total + live eligible count, on the type rows themselves
    for (const [type, refs] of typeControls) {
      const eligible = eligibleForType(type);
      let subTotal = 0;
      for (const [sub, s] of refs.subs) {
        const total = entries.filter(e => e.type === type && e.subtype === sub).length;
        const elig = eligible.filter(e => e.subtype === sub).length;
        s.hint.textContent = `${total} · ${elig} eligible`;
        subTotal += countOf(s.input);
      }
      refs.hint.textContent = `${typeTotals.get(type) || 0} entries · ${eligible.length} eligible` +
        (subTotal ? ` · +${subTotal} by subtype` : '');
    }
    if (!entries.length) {
      el.poolHint.textContent = 'No database loaded — load an adventure folder with a database/ subfolder.';
      return;
    }
    const parts = [`${entries.length} entries`, `${typeOrder.length} types`];
    if (unresolvableEntries) {
      parts.push(`⚠ ${unresolvableEntries} entries require unknown titles (never eligible)`);
    }
    el.poolHint.textContent = parts.join('  ·  ');
  }

  /* ---------- rolling ---------- */

  function roll() {
    // a new roll replaces whatever is on the player screen
    if (choiceModeActive && typeof endGrimoireReveal === 'function') endGrimoireReveal(null);
    if (!entries.length) {
      setStatusMsg('No database loaded — load an adventure folder with a database/ subfolder.');
      return;
    }
    results = samplePicks();
    const summary = results.map(g => `${g.picks.length}/${g.requested} ${g.type}`);
    renderResults();
    if (summary.length) setStatusMsg(`Rolled ${summary.join(', ')}.`);
    else setStatusMsg('Set at least one type count to roll.');
  }

  /* One level-weighted draw per type, using the per-type and per-subtype counts, target
   * level, falloff and eligibility rules. Shared by the roll and the shop
   * (js/shop.js). Returns [{ type, requested, picks: [entry…] }]. */
  function samplePicks() {
    const out = [];
    for (const [type, refs] of typeControls) {
      const any = countOf(refs.input);
      const subCounts = [];
      for (const [sub, s] of refs.subs) {
        const n = countOf(s.input);
        if (n) subCounts.push([sub, n]);
      }
      const requested = any + subCounts.reduce((sum, [, n]) => sum + n, 0);
      if (!requested) continue;
      const { picks, from } = sampleType(type, any, subCounts);
      out.push({ type, requested, picks, from });
    }
    return out;
  }

  function renderResults() {
    el.results.innerHTML = '';
    if (!results.length) { updateRevealBtn(); return; }
    for (const group of results) {
      const wrap = document.createElement('div');
      wrap.className = 'grimoire-result-group';

      const h = document.createElement('h3');
      h.textContent = `${group.type} — ${group.picks.length}`;
      wrap.appendChild(h);

      if (!group.picks.length) {
        const empty = document.createElement('div');
        empty.className = 'hint';
        empty.textContent = 'No eligible entries (owned / requires / level).';
        wrap.appendChild(empty);
        continue;
      }

      const cards = document.createElement('div');
      cards.className = 'grimoire-cards';
      for (const e of group.picks) cards.appendChild(makeCard(e));
      wrap.appendChild(cards);
      el.results.appendChild(wrap);
    }
    updateRevealBtn();
  }

  function makeCard(e) {
    const card = document.createElement('div');
    card.className = 'grimoire-card' + (owned.has(e.key) ? ' claimed' : '');
    card.dataset.key = e.key;
    const reqs = requiresLabel(e);
    card.title = [e.source, reqs].filter(Boolean).join('\n');

    const head = document.createElement('div');
    head.className = 'grimoire-card-head';
    const title = document.createElement('span');
    title.className = 'grimoire-card-title';
    title.textContent = e.title;
    // title click shows the full entry (stopped so it doesn't also
    // trigger the card's reminder / reveal-end click)
    title.addEventListener('click', ev => { ev.stopPropagation(); showEntryDetail(e); });
    const badge = document.createElement('span');
    badge.className = 'grimoire-badge';
    badge.textContent = `lvl ${e.level}`;

    const removeBtn = document.createElement('button');
    removeBtn.className = 'grimoire-remove-btn';
    removeBtn.textContent = '✕';
    removeBtn.title = 'Remove from roll results';
    removeBtn.addEventListener('click', ev => { ev.stopPropagation(); removeEntryFromResults(e); });

    // cards stay compact (one-line description, no lore); the title opens
    // the full entry (showEntryDetail)
    const rerollBtn = document.createElement('button');
    rerollBtn.className = 'grimoire-reroll-btn';
    rerollBtn.textContent = '↻';
    rerollBtn.title = 'Reroll this entry (same type / subtype, nothing already in the results)';
    rerollBtn.addEventListener('click', ev => { ev.stopPropagation(); rerollResult(e); });

    head.append(title, badge, rerollBtn, removeBtn);

    const meta = document.createElement('div');
    meta.className = 'grimoire-card-meta';
    meta.textContent = [e.type, e.subtype].filter(Boolean).join(' · ');

    card.append(head, meta);
    if (e.description) {
      const desc = document.createElement('div');
      desc.className = 'grimoire-card-desc';
      desc.textContent = e.description;
      card.appendChild(desc);
    }
    if (e.lore) {
      const lore = document.createElement('div');
      lore.className = 'grimoire-card-lore';
      lore.textContent = e.lore;
      card.appendChild(lore);
    }

    // During a player-screen reveal the clicked card IS the GM's choice:
    // it ends the reveal (see endGrimoireReveal in js/ui.js). Otherwise a
    // click never changes ownership — the GM tracks what the player has by
    // other means; this is just a reminder.
    card.addEventListener('click', () => {
      if (choiceModeActive) {
        if (typeof endGrimoireReveal === 'function') endGrimoireReveal(e.title);
        return;
      }
      setStatusMsg(owned.has(e.key)
        ? `«${e.title}» is already marked owned.`
        : `«${e.title}» is a roll suggestion — mark it owned in the Owned list when the player gets it.`);
    });
    return card;
  }

  function showReveal(addedKeys) {
    const set = new Set(addedKeys);
    el.reveal.innerHTML = '';
    let rows = 0;
    for (const e of entries) {
      if (!set.has(e.key)) continue;
      rows++;
      const row = document.createElement('div');
      row.className = 'grimoire-reveal-row';
      const name = document.createElement('span');
      name.textContent = e.title;
      name.title = e.description || '';
      const meta = document.createElement('span');
      meta.className = 'grimoire-owned-meta';
      meta.textContent = [e.type, e.subtype, `lvl ${e.level}`].filter(Boolean).join(' · ');
      row.append(name, meta);
      el.reveal.appendChild(row);
    }
    el.revealBlock.classList.toggle('hidden', rows === 0);
  }

  function clearResults() {
    if (choiceModeActive && typeof endGrimoireReveal === 'function') endGrimoireReveal(null);
    results = [];
    renderResults();
    el.revealBlock.classList.add('hidden');
    el.reveal.innerHTML = '';
  }

  /* ---------- loading ---------- */

  function rebuild() {
    countUnresolvable();
    typeOrder = [];
    typeTotals = new Map();
    const seen = new Set();
    for (const e of entries) {
      if (!seen.has(e.type)) { seen.add(e.type); typeOrder.push(e.type); }
      typeTotals.set(e.type, (typeTotals.get(e.type) || 0) + 1);
    }
    renderTypeControls();
    renderOwned();
    syncOwnedUI();
  }

  async function ingestSources(sources) {
    let okFiles = 0, failedFiles = 0, added = 0;
    for (const src of sources) {
      try {
        const text = await src.read();
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed)) { failedFiles++; continue; }
        okFiles++;
        for (const raw of parsed) {
          const e = normalizeEntry(raw, src.name);
          if (e) { entries.push(e); added++; }
        }
      } catch (err) {
        failedFiles++;
      }
    }
    if (added) rebuild();
    else syncOwnedUI();
    return { added, okFiles, failedFiles };
  }

  function setStatusMsg(msg) {
    if (typeof setStatus === 'function') setStatus(msg);
  }

  function reset() {
    if (detailDlg && detailDlg.open) detailDlg.close();
    entries = [];
    typeOrder = [];
    owned.clear();
    unresolvableEntries = 0;
    results = [];
    choiceModeActive = false;
    renderTypeControls();
    el.ownedList.innerHTML = '';
    el.results.innerHTML = '';
    el.revealBlock.classList.add('hidden');
    el.reveal.innerHTML = '';
    updateRevealBtn();
    refreshPoolHint();
    notifyBrewing();
  }

  /* ---------- player-screen reveal ---------- */

  /* Flattened list of the current roll's entries — the choices shown on
   * the player screen as trading cards. */
  function getRollPicks() {
    const out = [];
    for (const group of results) for (const e of group.picks) out.push(e);
    return out;
  }

  function updateRevealBtn() {
    if (!el.revealBtn) return;
    const hasPicks = getRollPicks().length > 0;
    el.revealBtn.disabled = !hasPicks && !choiceModeActive;
    el.revealBtn.textContent = choiceModeActive ? '■ End reveal' : '☠ Reveal on player screen';
    el.revealBtn.classList.toggle('active', choiceModeActive);
  }

  /* While a reveal runs, the result cards in this panel double as the
   * GM's choice buttons (pulsing border). Clicking one ends the reveal. */
  function setChoiceMode(active) {
    choiceModeActive = !!active;
    for (const card of el.results.querySelectorAll('.grimoire-card')) {
      card.classList.toggle('choice', choiceModeActive);
    }
    updateRevealBtn();
  }

  /* ---------- Reveal sound (a loaded SFX, fired by js/ui.js) ---------- */

  function playRevealSound() {
    if (revealSound && typeof triggerSfxByName === 'function') triggerSfxByName(revealSound);
  }

  /* ⚙ Settings → Grimoire reveal: one option per loaded sound effect. A
   * chosen sound that isn't loaded (yet) stays selected, marked "(not loaded)". */
  function renderRevealSoundOptions() {
    if (!el.revealSound) return;
    const names = typeof sfxSoundNames === 'function' ? sfxSoundNames() : [];
    const label = n => (typeof displayName === 'function' ? displayName(n) : n);
    el.revealSound.innerHTML = '';
    const add = (value, text) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = text;
      el.revealSound.appendChild(opt);
    };
    add('', '— none —');
    for (const n of names) add(n, label(n));
    if (revealSound && !names.includes(revealSound)) add(revealSound, `${label(revealSound)} (not loaded)`);
    el.revealSound.value = revealSound;
  }

  /* ---------- wiring ---------- */

  el.rollBtn.addEventListener('click', roll);
  el.clearBtn.addEventListener('click', clearResults);
  el.ownedSearch.addEventListener('input', applyOwnedSearch);
  el.targetLevel.addEventListener('change', () => {
    targetLevel = Math.max(0, Math.round(+el.targetLevel.value) || 0);
    el.targetLevel.value = String(targetLevel);
    persist();
  });
  el.falloff.addEventListener('input', () => {
    falloff = Math.min(0.99, Math.max(0.01, parseFloat(el.falloff.value) || 0.5));
    el.falloffVal.textContent = falloff.toFixed(2);
    persist();
  });

  /* reveal button: starts the player-screen overlay, or ends it while running */
  el.revealBtn.addEventListener('click', () => {
    if (choiceModeActive) {
      if (typeof endGrimoireReveal === 'function') endGrimoireReveal(null);
      return;
    }
    const picks = getRollPicks();
    if (!picks.length) {
      setStatusMsg('Nothing to reveal — roll the grimoire first.');
      return;
    }
    if (typeof startGrimoireReveal === 'function') {
      startGrimoireReveal(picks, revealDelaySec);
    } else {
      setStatusMsg('The reveal controller (js/ui.js) is not available.');
    }
  });

  el.revealSound.addEventListener('change', () => {
    revealSound = el.revealSound.value;
    renderRevealSoundOptions(); // drops a stale "(not loaded)" option
    persist();
    playRevealSound(); // preview
  });

  /* face-down delay before the cards flip toward the players */
  el.revealDelayInput.addEventListener('change', () => {
    revealDelaySec = Math.max(1, Math.round(+el.revealDelayInput.value) || 8);
    el.revealDelayInput.value = String(revealDelaySec);
    persist();
  });

  refreshPoolHint();
  updateRevealBtn();
  renderRevealSoundOptions();

  /* ---------- public API (used by js/ui.js) ---------- */

  return {
    /** Ingest a list of File objects (fallback folder mode). */
    async ingestFiles(fileList) {
      const files = Array.from(fileList || []).filter(f => /\.json$/i.test(f.name));
      if (!files.length) return { added: 0, okFiles: 0, failedFiles: 0 };
      const res = await ingestSources(files.map(f => ({ name: f.name, read: () => f.text() })));
      return res;
    },
    /** Ingest a list of FileSystemFileHandle objects (folder mode). */
    async ingestHandles(handles) {
      const list = Array.from(handles || []);
      if (!list.length) return { added: 0, okFiles: 0, failedFiles: 0 };
      return ingestSources(list.map(fh => ({
        name: fh.name,
        read: async () => (await fh.getFile()).text(),
      })));
    },
    reset,
    setOwnedTitles(titles) {
      owned.clear();
      for (const t of titles || []) owned.add(key(t));
      syncOwnedUI();
    },
    getOwnedArray() { return [...owned]; },
    getTargetLevel() { return targetLevel; },
    setTargetLevel(v) {
      targetLevel = Math.max(0, Math.round(+v) || 0);
      if (el.targetLevel) el.targetLevel.value = String(targetLevel);
    },
    getFalloff() { return falloff; },
    setFalloff(v) {
      falloff = Math.min(0.99, Math.max(0.01, +v || 0.5));
      if (el.falloff) el.falloff.value = String(falloff);
      if (el.falloffVal) el.falloffVal.textContent = falloff.toFixed(2);
    },
    entryCount() { return entries.length; },
    getEntries() { return entries; },
    isOwned(k) { return owned.has(key(k)); },
    addEntryToResults,
    samplePicks,
    drawReplacement,
    showEntryDetail,
    findEntry(k) { return entries.find(e => e.key === key(k)) || null; },

    /* ----- player-screen reveal ----- */
    setChoiceMode,
    getRevealDelay() { return revealDelaySec; },
    setRevealDelay(v) {
      revealDelaySec = Math.max(1, Math.round(+v) || 8);
      if (el.revealDelayInput) el.revealDelayInput.value = String(revealDelaySec);
    },
    getRevealSound() { return revealSound; },
    setRevealSound(name) {
      revealSound = typeof name === 'string' ? name : '';
      renderRevealSoundOptions();
    },
    playRevealSound,
    refreshRevealSoundOptions: renderRevealSoundOptions,
  };
})();