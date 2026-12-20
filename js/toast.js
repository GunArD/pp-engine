'use strict';

/* ============================================================
 * Toasts — status messages and undoable removals
 *
 *  Toast.info(msg)                 one info toast at a time (a new
 *                                  message replaces it), gone after 4 s.
 *                                  setStatus() in js/ui.js routes here.
 *  Toast.undo(msg, { undo, commit })
 *                                  "msg — Undo" for 8 s. Undo calls
 *                                  undo(); otherwise commit() runs when
 *                                  the toast expires (deferred cleanup,
 *                                  e.g. deleting a stored file handle).
 *                                  At most 3 at once: a 4th commits the
 *                                  oldest early.
 *
 * Loaded first; pure DOM, no dependencies.
 * ============================================================ */

const Toast = (() => {
  const INFO_MS = 4000;
  const UNDO_MS = 8000;
  const MAX_UNDO = 3;

  const host = document.createElement('div');
  host.className = 'toast-host';
  host.setAttribute('role', 'status');
  host.setAttribute('aria-live', 'polite');
  document.body.appendChild(host);

  let infoEl = null;
  let infoTimer = null;
  const undoToasts = []; // [{ el, timer, finish }]

  function dismiss(el) {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 200);
  }

  function info(msg) {
    const text = String(msg == null ? '' : msg);
    clearTimeout(infoTimer);
    if (!text) {
      if (infoEl) { dismiss(infoEl); infoEl = null; }
      return;
    }
    if (!infoEl || !infoEl.isConnected) {
      infoEl = document.createElement('div');
      infoEl.className = 'toast toast-info';
      host.appendChild(infoEl);
    }
    infoEl.textContent = text;
    infoEl.classList.remove('leaving');
    const el = infoEl;
    infoTimer = setTimeout(() => { if (infoEl === el) { dismiss(el); infoEl = null; } }, INFO_MS);
  }

  function undo(msg, { undo: onUndo, commit } = {}) {
    if (undoToasts.length >= MAX_UNDO) undoToasts[0].finish(false);

    const el = document.createElement('div');
    el.className = 'toast toast-undo';
    const text = document.createElement('span');
    text.textContent = String(msg);
    const btn = document.createElement('button');
    btn.className = 'toast-undo-btn';
    btn.textContent = '↶ Undo';
    el.append(text, btn);
    host.appendChild(el);

    const entry = { el, timer: null, finish: null };
    let done = false;
    entry.finish = undone => {
      if (done) return;
      done = true;
      clearTimeout(entry.timer);
      const i = undoToasts.indexOf(entry);
      if (i >= 0) undoToasts.splice(i, 1);
      dismiss(el);
      try {
        if (undone) { if (onUndo) onUndo(); }
        else if (commit) commit();
      } catch (e) { console.error('toast action failed:', e); }
    };
    btn.addEventListener('click', () => entry.finish(true));
    entry.timer = setTimeout(() => entry.finish(false), UNDO_MS);
    undoToasts.push(entry);
    return entry;
  }

  /* Commit every pending removal now (e.g. before a folder load replaces
   * all state, so an Undo can't resurrect an item into the wrong adventure). */
  function flush() {
    for (const t of undoToasts.slice()) t.finish(false);
  }

  return { info, undo, flush };
})();
