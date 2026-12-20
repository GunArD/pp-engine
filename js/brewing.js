'use strict';

/* ============================================================
 * The Brewing Station — a sub-tab of the Unholy Grimoire
 *
 * Ingredients: every database entry whose subtype is "Zutat".
 * Recipes:     every entry whose `requires` is non-empty and lists
 *              ingredients only (in the shipped data: the Tränke).
 *
 * The GM toggles ingredients. The recipe list shows every recipe that
 * contains ALL selected ingredients (complete ones first, then the
 * fewest missing). Ingredients that appear in at least one of those
 * recipes are highlighted as partners; the others are dimmed, because
 * adding them would leave no recipe at all.
 *
 * Read-only on the database: nothing here changes ownership. A recipe
 * can be sent to the roll results (+) or the active shop (🛒).
 * Grimoire calls Brewing.refresh() whenever the database or the owned
 * set changes (js/grimoire.js → notifyBrewing).
 * ============================================================ */

const Brewing = (() => {

  const INGREDIENT_SUBTYPE = 'zutat';

  let ingredients = [];          // entries (subtype Zutat), sorted by title
  let ingredientByKey = new Map();
  let recipes = [];              // entries whose requires are all ingredients
  const selected = new Set();    // selected ingredient keys

  const el = {
    search: document.getElementById('brewSearch'),
    clear: document.getElementById('brewClearBtn'),
    ingredients: document.getElementById('brewIngredients'),
    hint: document.getElementById('brewHint'),
    recipes: document.getElementById('brewRecipes'),
    count: document.getElementById('brewRecipeCount'),
  };

  const key = t => String(t == null ? '' : t).trim().toLowerCase();
  const titleOf = k => (ingredientByKey.get(k) || { title: k }).title;
  const owned = k => typeof Grimoire === 'object' && Grimoire.isOwned(k);

  /* ---------- data ---------- */

  function collect() {
    const all = typeof Grimoire === 'object' ? Grimoire.getEntries() : [];
    ingredientByKey = new Map();
    for (const e of all) {
      if (key(e.subtype) === INGREDIENT_SUBTYPE && !ingredientByKey.has(e.key)) ingredientByKey.set(e.key, e);
    }
    ingredients = [...ingredientByKey.values()].sort((a, b) => a.title.localeCompare(b.title, 'de'));
    recipes = all.filter(e => e.requires.length && e.requires.every(r => ingredientByKey.has(r)));
    // drop selections that no longer exist (another database was loaded)
    for (const k of [...selected]) if (!ingredientByKey.has(k)) selected.delete(k);
  }

  /* Recipes containing every selected ingredient (all recipes when
   * nothing is selected), complete ones first. */
  function matchingRecipes() {
    const sel = [...selected];
    const list = recipes.filter(r => sel.every(k => r.requires.includes(k)));
    const missing = r => r.requires.length - sel.length;
    return list.sort((a, b) => missing(a) - missing(b) || a.level - b.level ||
      a.title.localeCompare(b.title, 'de'));
  }

  /* ---------- rendering ---------- */

  function render() {
    const matches = matchingRecipes();

    // how many matching recipes use each ingredient
    const uses = new Map();
    for (const r of matches) for (const k of r.requires) uses.set(k, (uses.get(k) || 0) + 1);

    el.ingredients.innerHTML = '';
    for (const ing of ingredients) {
      const n = uses.get(ing.key) || 0;
      const isSel = selected.has(ing.key);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'brew-chip';
      chip.dataset.search = ing.title.toLowerCase();
      if (isSel) chip.classList.add('selected');
      else if (selected.size && n) chip.classList.add('partner');
      else if (selected.size) chip.classList.add('dim');
      if (owned(ing.key)) chip.classList.add('owned');
      chip.setAttribute('aria-pressed', String(isSel));

      const name = document.createElement('span');
      name.textContent = ing.title;
      const badge = document.createElement('span');
      badge.className = 'brew-chip-count';
      badge.textContent = String(n);
      chip.append(name, badge);
      chip.title = (isSel ? 'Selected — click to remove' :
        selected.size
          ? (n ? `Forms ${n} potion(s) with the selected ingredients` : 'No potion uses this together with the selection')
          : `Used in ${n} potion(s)`) +
        (owned(ing.key) ? ' · owned' : '') +
        (ing.description ? `\n\n${ing.description}` : '');
      chip.addEventListener('click', () => toggle(ing.key));
      el.ingredients.appendChild(chip);
    }
    applySearch();

    el.clear.disabled = !selected.size;
    if (!ingredients.length) {
      el.hint.textContent = 'No ingredients in the database (entries with subtype «Zutat»).';
    } else if (!selected.size) {
      el.hint.textContent = `${ingredients.length} ingredients · ${recipes.length} potions — pick an ingredient.`;
    } else {
      const complete = matches.filter(r => r.requires.length === selected.size).length;
      el.hint.textContent = matches.length
        ? `${matches.length} potion(s) contain ${[...selected].map(titleOf).join(' + ')}` +
          (complete ? ` · ${complete} complete` : '') + ' · highlighted ingredients can still be added'
        : `No potion contains ${[...selected].map(titleOf).join(' + ')}.`;
    }

    el.count.textContent = recipes.length ? `${matches.length}/${recipes.length}` : '';
    el.recipes.innerHTML = '';
    for (const r of matches) el.recipes.appendChild(makeRecipeCard(r));
  }

  function makeRecipeCard(r) {
    const missing = r.requires.filter(k => !selected.has(k));
    const card = document.createElement('div');
    card.className = 'grimoire-card brew-card' + (missing.length ? '' : ' complete');

    const head = document.createElement('div');
    head.className = 'grimoire-card-head';
    const title = document.createElement('span');
    title.className = 'grimoire-card-title';
    title.textContent = r.title;
    title.title = 'Show the full entry';
    title.addEventListener('click', () => Grimoire.showEntryDetail(r));
    const badge = document.createElement('span');
    badge.className = 'grimoire-badge';
    badge.textContent = `lvl ${r.level}`;
    const state = document.createElement('span');
    state.className = 'brew-state';
    state.textContent = missing.length ? `${missing.length} missing` : '✓ complete';

    const addBtn = document.createElement('button');
    addBtn.className = 'grimoire-add-btn';
    addBtn.textContent = '+';
    addBtn.title = 'Add this potion to the roll results';
    addBtn.addEventListener('click', () => Grimoire.addEntryToResults(r));
    const shopBtn = document.createElement('button');
    shopBtn.className = 'grimoire-add-btn';
    shopBtn.textContent = '🛒';
    shopBtn.title = 'Add this potion to the active shop';
    shopBtn.addEventListener('click', () => { if (typeof Shop === 'object' && Shop) Shop.addEntry(r); });
    head.append(title, badge, state, addBtn, shopBtn);

    const meta = document.createElement('div');
    meta.className = 'grimoire-card-meta';
    meta.textContent = [r.type, r.subtype].filter(Boolean).join(' · ');

    // the recipe's ingredients: selected ones lit, missing ones clickable
    const parts = document.createElement('div');
    parts.className = 'brew-parts';
    for (const k of r.requires) {
      const p = document.createElement('button');
      p.type = 'button';
      p.className = 'brew-part' + (selected.has(k) ? ' have' : '') + (owned(k) ? ' owned' : '');
      p.textContent = titleOf(k);
      p.title = selected.has(k) ? 'Selected — click to remove' : 'Missing — click to select';
      p.addEventListener('click', () => toggle(k));
      parts.appendChild(p);
    }

    card.append(head, meta, parts);
    if (r.description) {
      const desc = document.createElement('div');
      desc.className = 'grimoire-card-desc';
      desc.textContent = r.description;
      card.appendChild(desc);
    }
    return card;
  }

  function applySearch() {
    const q = (el.search.value || '').trim().toLowerCase();
    for (const chip of el.ingredients.children) {
      chip.style.display = !q || chip.dataset.search.includes(q) || chip.classList.contains('selected') ? '' : 'none';
    }
  }

  function toggle(k) {
    if (selected.has(k)) selected.delete(k); else selected.add(k);
    render();
  }

  /* ---------- wiring ---------- */

  el.search.addEventListener('input', applySearch);
  el.clear.addEventListener('click', () => { selected.clear(); render(); });

  function refresh() {
    collect();
    render();
  }

  refresh();

  return { refresh };
})();
