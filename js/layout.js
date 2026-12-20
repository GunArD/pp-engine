'use strict';

/* ============================================================
 * Layout — keeps the control surface usable on half a screen
 *
 *  - Panel tabs (Audio · Screen · Grimoire · Players): below 1200 px
 *    (css/style.css media query) only the active panel is shown, at full
 *    width; wider windows keep the side-by-side grid and hide the tabs.
 *    Alt+1…4 switch tabs. Status dots: Screen = player window open,
 *    Grimoire = reveal / shop running (set from js/ui.js).
 *  - Grimoire sub-tabs (Roll · Database · Shop) below the shared Draw
 *    section.
 *  - Collapsible sections: a click on a section heading (h3) folds it; on
 *    wide screens a panel heading (h2) folds the whole panel.
 *  - ⚙ Settings dialog for rarely changed options.
 *
 * Active tab, sub-tab and folded sections persist in localStorage.
 * Loaded after js/ui.js; pure DOM — no audio / data logic here.
 * ============================================================ */

const Layout = (() => {
  const LS_TAB = 'pp_engine_tab';
  const LS_SUBTAB = 'pp_engine_grimoire_tab';
  const LS_COLLAPSED = 'pp_engine_collapsed';
  const TABS = ['audio', 'visuals', 'grimoire', 'players'];
  const SUBTABS = ['roll', 'database', 'shop', 'brewing', 'abilities'];
  const NARROW = window.matchMedia('(max-width: 1199px)');

  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } };

  const main = document.querySelector('main');
  const tabBar = document.getElementById('panelTabs');
  const subBar = document.getElementById('grimoireTabs');

  /* ---------- panel tabs ---------- */

  function setTab(tab) {
    if (!TABS.includes(tab)) tab = 'audio';
    main.dataset.tab = tab;
    for (const b of tabBar.querySelectorAll('button[data-tab]')) {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    lsSet(LS_TAB, tab);
  }

  function setTabFlag(tab, on) {
    const b = tabBar.querySelector(`button[data-tab="${tab}"]`);
    if (b) b.classList.toggle('flag', !!on);
  }

  tabBar.addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (b) setTab(b.dataset.tab);
  });

  window.addEventListener('keydown', e => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    const i = ['1', '2', '3', '4'].indexOf(e.key);
    if (i < 0) return;
    e.preventDefault();
    setTab(TABS[i]);
    // on a wide screen the tab bar is hidden: bring the panel into view instead
    if (!NARROW.matches) {
      const panel = document.querySelector(`.panel[data-tab="${TABS[i]}"]`);
      if (panel) panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  });

  /* ---------- grimoire sub-tabs ---------- */

  function setSubTab(sub) {
    if (!SUBTABS.includes(sub)) sub = 'roll';
    for (const b of subBar.querySelectorAll('button[data-subtab]')) {
      const on = b.dataset.subtab === sub;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    for (const pane of document.querySelectorAll('.sub-pane[data-subpane]')) {
      pane.classList.toggle('active', pane.dataset.subpane === sub);
    }
    lsSet(LS_SUBTAB, sub);
  }

  subBar.addEventListener('click', e => {
    const b = e.target.closest('button[data-subtab]');
    if (b) setSubTab(b.dataset.subtab);
  });

  /* ---------- collapsible sections ---------- */

  let collapsed = new Set();
  try { collapsed = new Set(JSON.parse(lsGet(LS_COLLAPSED)) || []); } catch (e) { /* ignore */ }

  function saveCollapsed() { lsSet(LS_COLLAPSED, JSON.stringify([...collapsed])); }

  function setCollapsed(sec, on) {
    sec.classList.toggle('collapsed', on);
    const h = sec.querySelector(':scope > h2, :scope > h3');
    if (h) h.setAttribute('aria-expanded', String(!on));
    if (on) collapsed.add(sec.id); else collapsed.delete(sec.id);
  }

  /* sections inside main (not the settings dialog — it is short) */
  const foldable = [...document.querySelectorAll('main .audio-layer[id]')];
  for (const sec of foldable) {
    const h3 = sec.querySelector(':scope > h3');
    if (!h3) continue;
    h3.classList.add('foldable');
    h3.tabIndex = 0;
    setCollapsed(sec, collapsed.has(sec.id));
    const toggle = e => {
      // controls inside the heading (+ Add, counters) keep their own clicks
      if (e.target.closest('button, input, select, a')) return;
      setCollapsed(sec, !sec.classList.contains('collapsed'));
      saveCollapsed();
    };
    h3.addEventListener('click', toggle);
    h3.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); }
    });
  }

  /* whole panels fold from their h2 — wide layout only (in tab mode a
   * folded panel would leave an empty tab) */
  for (const panel of document.querySelectorAll('main .panel[id]')) {
    const h2 = panel.querySelector(':scope > h2');
    if (!h2) continue;
    h2.classList.add('foldable');
    setCollapsed(panel, collapsed.has(panel.id));
    h2.addEventListener('click', () => {
      if (NARROW.matches) return;
      setCollapsed(panel, !panel.classList.contains('collapsed'));
      saveCollapsed();
    });
  }

  /* ---------- ⚙ settings dialog ---------- */

  const dlg = document.getElementById('settingsDialog');
  document.getElementById('settingsBtn').addEventListener('click', () => {
    if (!dlg.open) dlg.showModal();
  });
  document.getElementById('settingsClose').addEventListener('click', () => dlg.close());
  // a click on the backdrop (the dialog element itself) closes it
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });

  /* ---------- init ---------- */

  setTab(lsGet(LS_TAB) || 'audio');
  setSubTab(lsGet(LS_SUBTAB) || 'roll');

  return {
    setTab,
    setSubTab,
    setTabFlag,
    openSettings() { if (!dlg.open) dlg.showModal(); },
  };
})();

// flags that were already true before this script loaded
if (typeof updatePlayerStateHint === 'function') updatePlayerStateHint();
