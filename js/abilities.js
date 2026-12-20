'use strict';

/* ============================================================
 * ✦ Fähigkeiten — the ability tree, a sub-tab of the Unholy Grimoire
 *
 * Works like the brewing station (js/brewing.js), but on entries of
 * type "Fähigkeit", whose `requires` point at other abilities and form
 * chains. The GM marks abilities (what a character has or is
 * considering) and sees:
 *
 *   Unlocks   abilities that require a marked ability —
 *             ✓ available when all of their requires are marked
 *   Needs     prerequisites of the marked abilities not marked yet
 *
 * Chip highlights while something is marked:
 *   unlocks   requires a marked ability
 *   combines  required together WITH a marked ability by some ability
 *             (the co-requirement of a multi-requirement ability)
 *   needs     a prerequisite of a marked ability
 *   dim       none of the above
 *
 * Read-only: nothing here changes the Owned list. Grimoire calls
 * Abilities.refresh() when the database or the owned set changes.
 * ============================================================ */

const Abilities = (() => {

  const ABILITY_TYPE = 'fähigkeit';

  let abilities = [];             // ability entries (deduped by key), sorted by title
  let byKey = new Map();          // key -> ability entry
  let requiredBy = new Map();     // key -> [abilities that require it]
  let subtypes = [];              // subtype names, sorted
  const marked = new Set();       // marked ability keys

  const el = {
    search: document.getElementById('abilSearch'),
    subtype: document.getElementById('abilSubtype'),
    clear: document.getElementById('abilClearBtn'),
    owned: document.getElementById('abilOwnedBtn'),
    chips: document.getElementById('abilChips'),
    hint: document.getElementById('abilHint'),
    unlocks: document.getElementById('abilUnlocks'),
    unlocksCount: document.getElementById('abilUnlocksCount'),
    needs: document.getElementById('abilNeeds'),
    needsCount: document.getElementById('abilNeedsCount'),
  };

  const key = t => String(t == null ? '' : t).trim().toLowerCase();
  const grim = () => (typeof Grimoire === 'object' && Grimoire ? Grimoire : null);
  const owned = k => { const g = grim(); return !!g && g.isOwned(k); };

  /* Display title of a required key: the ability, else any entry with it. */
  function titleOf(k) {
    const a = byKey.get(k);
    if (a) return a.title;
    const g = grim();
    const any = g && g.findEntry(k);
    return any ? any.title : k;
  }

  /* ---------- data ---------- */

  function collect() {
    const g = grim();
    const all = g ? g.getEntries() : [];
    byKey = new Map();
    for (const e of all) {
      if (key(e.type) === ABILITY_TYPE && !byKey.has(e.key)) byKey.set(e.key, e);
    }
    abilities = [...byKey.values()].sort((a, b) => a.title.localeCompare(b.title, 'de'));
    requiredBy = new Map();
    for (const a of abilities) {
      for (const r of a.requires) {
        if (!requiredBy.has(r)) requiredBy.set(r, []);
        requiredBy.get(r).push(a);
      }
    }
    subtypes = [...new Set(abilities.map(a => a.subtype))].sort((a, b) => a.localeCompare(b, 'de'));
    for (const k of [...marked]) if (!byKey.has(k)) marked.delete(k);
  }

  /* Pure analysis of a marking (also used by the Node test):
   * unlocks: [{ e, missing: [key…] }] — requires at least one marked key
   * needs:   [entry…] — unmarked prerequisites of marked abilities
   * state:   Map key -> 'unlocks' | 'combines' | 'needs' */
  function analyze(list, reqBy, lookup, sel) {
    const unlocks = [];
    const seen = new Set();
    for (const k of sel) {
      for (const a of reqBy.get(k) || []) {
        if (sel.has(a.key) || seen.has(a.key)) continue;
        seen.add(a.key);
        unlocks.push({ e: a, missing: a.requires.filter(r => !sel.has(r)) });
      }
    }
    unlocks.sort((x, y) => x.missing.length - y.missing.length || x.e.level - y.e.level ||
      x.e.title.localeCompare(y.e.title, 'de'));

    const needKeys = new Set();
    for (const k of sel) {
      const a = lookup.get(k);
      if (a) for (const r of a.requires) if (!sel.has(r)) needKeys.add(r);
    }
    const needs = [...needKeys].map(k => lookup.get(k)).filter(Boolean)
      .sort((x, y) => x.level - y.level || x.title.localeCompare(y.title, 'de'));

    const state = new Map();
    for (const u of unlocks) state.set(u.e.key, 'unlocks');
    for (const u of unlocks) {
      for (const r of u.missing) if (!state.has(r)) state.set(r, 'combines');
    }
    for (const k of needKeys) if (!state.has(k) || state.get(k) === 'combines') state.set(k, 'needs');
    return { unlocks, needs, state };
  }

  /* ---------- rendering ---------- */

  function render() {
    const { unlocks, needs, state } = analyze(abilities, requiredBy, byKey, marked);

    el.chips.innerHTML = '';
    for (const a of abilities) {
      const isMarked = marked.has(a.key);
      const st = state.get(a.key);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'brew-chip abil-chip';
      chip.dataset.search = `${a.title} ${a.subtype}`.toLowerCase();
      chip.dataset.subtype = a.subtype;
      if (isMarked) chip.classList.add('selected');
      else if (marked.size && st === 'unlocks') chip.classList.add('partner');
      else if (marked.size && st === 'combines') chip.classList.add('combines');
      else if (marked.size && st === 'needs') chip.classList.add('needs');
      else if (marked.size) chip.classList.add('dim');
      if (owned(a.key)) chip.classList.add('owned');
      chip.setAttribute('aria-pressed', String(isMarked));

      const n = (requiredBy.get(a.key) || []).length;
      const name = document.createElement('span');
      name.textContent = a.title;
      const badge = document.createElement('span');
      badge.className = 'brew-chip-count';
      badge.textContent = String(n);
      chip.append(name, badge);

      const status = isMarked ? 'Marked — click to unmark'
        : st === 'unlocks' ? 'Unlocked by the marked abilities'
        : st === 'combines' ? 'Combines with a marked ability (both are required by the same ability)'
        : st === 'needs' ? 'Prerequisite of a marked ability'
        : 'Click to mark';
      chip.title = `${status}\n${a.subtype} · lvl ${a.level} · unlocks ${n}` +
        (a.requires.length ? `\nRequires: ${a.requires.map(titleOf).join(', ')}` : '') +
        (owned(a.key) ? '\n● owned' : '') +
        (a.description ? `\n\n${a.description}` : '');
      chip.addEventListener('click', () => toggle(a.key));
      el.chips.appendChild(chip);
    }
    applyFilter();

    el.clear.disabled = !marked.size;
    if (!abilities.length) {
      el.hint.textContent = 'No abilities in the database (entries of type «Fähigkeit»).';
    } else if (!marked.size) {
      el.hint.textContent = `${abilities.length} abilities · ${requiredBy.size} of them unlock others — mark an ability.`;
    } else {
      const avail = unlocks.filter(u => !u.missing.length).length;
      el.hint.textContent = `${marked.size} marked · unlocks ${unlocks.length}` +
        (unlocks.length ? ` (${avail} available)` : '') + ` · needs ${needs.length}`;
    }

    el.unlocksCount.textContent = marked.size ? String(unlocks.length) : '';
    el.unlocks.innerHTML = '';
    for (const u of unlocks) el.unlocks.appendChild(makeCard(u.e, u.missing));
    if (marked.size && !unlocks.length) el.unlocks.appendChild(emptyHint('Nothing requires the marked abilities.'));

    el.needsCount.textContent = marked.size ? String(needs.length) : '';
    el.needs.innerHTML = '';
    for (const a of needs) el.needs.appendChild(makeCard(a, a.requires.filter(r => !marked.has(r))));
    if (marked.size && !needs.length) el.needs.appendChild(emptyHint('All prerequisites of the marked abilities are marked.'));
  }

  function emptyHint(text) {
    const d = document.createElement('div');
    d.className = 'hint';
    d.textContent = text;
    return d;
  }

  function makeCard(a, missing) {
    const card = document.createElement('div');
    card.className = 'grimoire-card brew-card' + (missing.length ? '' : ' complete');

    const head = document.createElement('div');
    head.className = 'grimoire-card-head';
    const title = document.createElement('span');
    title.className = 'grimoire-card-title';
    title.textContent = (owned(a.key) ? '● ' : '') + a.title;
    title.title = 'Show the full entry';
    title.addEventListener('click', () => grim() && grim().showEntryDetail(a));
    const badge = document.createElement('span');
    badge.className = 'grimoire-badge';
    badge.textContent = `lvl ${a.level}`;
    const state = document.createElement('span');
    state.className = 'brew-state';
    state.textContent = missing.length ? `needs ${missing.length}` : '✓ available';

    const markBtn = document.createElement('button');
    markBtn.className = 'grimoire-add-btn';
    markBtn.textContent = '✦';
    markBtn.title = 'Mark this ability';
    markBtn.addEventListener('click', () => toggle(a.key));
    const addBtn = document.createElement('button');
    addBtn.className = 'grimoire-add-btn';
    addBtn.textContent = '+';
    addBtn.title = 'Add this ability to the roll results';
    addBtn.addEventListener('click', () => grim() && grim().addEntryToResults(a));
    const shopBtn = document.createElement('button');
    shopBtn.className = 'grimoire-add-btn';
    shopBtn.textContent = '🛒';
    shopBtn.title = 'Add this ability to the active shop';
    shopBtn.addEventListener('click', () => { if (typeof Shop === 'object' && Shop) Shop.addEntry(a); });
    head.append(title, badge, state, markBtn, addBtn, shopBtn);

    const meta = document.createElement('div');
    meta.className = 'grimoire-card-meta';
    const unlockN = (requiredBy.get(a.key) || []).length;
    meta.textContent = [a.type, a.subtype].filter(Boolean).join(' · ') +
      (unlockN ? ` · unlocks ${unlockN}` : '');

    card.append(head, meta);

    if (a.requires.length) {
      const parts = document.createElement('div');
      parts.className = 'brew-parts';
      for (const r of a.requires) {
        const p = document.createElement('button');
        p.type = 'button';
        p.className = 'brew-part' + (marked.has(r) ? ' have' : '') + (owned(r) ? ' owned' : '');
        p.textContent = titleOf(r);
        if (byKey.has(r)) {
          p.title = marked.has(r) ? 'Marked — click to unmark' : 'Missing — click to mark';
          p.addEventListener('click', () => toggle(r));
        } else {
          p.title = 'Not an ability in the database';
          p.disabled = true;
        }
        parts.appendChild(p);
      }
      card.appendChild(parts);
    }
    if (a.description) {
      const desc = document.createElement('div');
      desc.className = 'grimoire-card-desc';
      desc.textContent = a.description;
      card.appendChild(desc);
    }
    return card;
  }

  function renderSubtypes() {
    const prev = el.subtype.value;
    el.subtype.innerHTML = '';
    const all = document.createElement('option');
    all.value = '';
    all.textContent = 'All subtypes';
    el.subtype.appendChild(all);
    for (const s of subtypes) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s || '(no subtype)';
      el.subtype.appendChild(opt);
    }
    el.subtype.value = subtypes.includes(prev) ? prev : '';
  }

  /* search + subtype filter; marked chips always stay visible */
  function applyFilter() {
    const q = (el.search.value || '').trim().toLowerCase();
    const sub = el.subtype.value;
    for (const chip of el.chips.children) {
      const show = chip.classList.contains('selected') ||
        ((!q || chip.dataset.search.includes(q)) && (!sub || chip.dataset.subtype === sub));
      chip.style.display = show ? '' : 'none';
    }
  }

  function toggle(k) {
    if (marked.has(k)) marked.delete(k); else marked.add(k);
    render();
  }

  /* ---------- wiring ---------- */

  el.search.addEventListener('input', applyFilter);
  el.subtype.addEventListener('change', applyFilter);
  el.clear.addEventListener('click', () => { marked.clear(); render(); });
  el.owned.addEventListener('click', () => {
    const g = grim();
    let n = 0;
    for (const k of g ? g.getOwnedArray() : []) {
      if (byKey.has(k) && !marked.has(k)) { marked.add(k); n++; }
    }
    render();
    if (typeof setStatus === 'function') {
      setStatus(n ? `Marked ${n} owned abilit${n === 1 ? 'y' : 'ies'}.` : 'No (further) owned abilities to mark.');
    }
  });

  function refresh() {
    collect();
    renderSubtypes();
    render();
  }

  refresh();

  return { refresh, analyze };
})();
