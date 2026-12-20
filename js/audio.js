'use strict';

/* ============================================================
 * CrossfadeLayer — used for both Ambient and Music layers.
 *
 * Two slots ping-pong between each other. Each slot is an
 * independent looping AudioBufferSourceNode with its own gain.
 *
 * mode 'crossfade' (ambient): new sound fades IN over fadeSeconds
 *                             while the old fades OUT.
 * mode 'instant'   (music):   new sound starts at full volume,
 *                             old fades out over fadeSeconds.
 * ============================================================ */
class CrossfadeLayer {
  constructor(engine, mode) {
    this.engine = engine;
    this.mode = mode;
    this.fadeSeconds = 4;
    this.slots = [null, null]; // { source, gain }
    this.activeIdx = 0;
    this.currentName = null;
    this.gainNode = engine.ctx.createGain();
    this.gainNode.connect(engine.master);
    this.onStateChange = null;
  }

  setVolume(v) {
    const t = this.engine.ctx.currentTime;
    const g = this.gainNode.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(v, t + 0.05);
  }

  play(buffer, name, loop = true) {
    const ctx = this.engine.ctx;
    const t = ctx.currentTime;
    const D = Math.max(0.05, this.fadeSeconds);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    const gain = ctx.createGain();
    source.connect(gain);
    gain.connect(this.gainNode);

    const oldIdx = this.activeIdx;
    const newIdx = 1 - oldIdx;

    if (this.mode === 'crossfade') {
      // ambient: ramp the new sound in as the old one fades out
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(1, t + D);
    } else {
      // music: new sound starts instantly at full volume
      gain.gain.setValueAtTime(1, t);
    }

    source.start(t);
    if (!loop) {
      // One-shot: when it ends naturally, free the slot so the layer's
      // state reflects reality (currentName back to null, next play clean).
      source.onended = () => {
        if (this.slots[this.activeIdx] && this.slots[this.activeIdx].source === source) {
          this.slots[this.activeIdx] = null;
          this.currentName = null;
          if (this.onStateChange) this.onStateChange();
        }
      };
    }
    this.slots[newIdx] = { source, gain };
    this.activeIdx = newIdx;
    this.currentName = name;

    const old = this.slots[oldIdx];
    if (old) {
      const og = old.gain.gain;
      og.cancelScheduledValues(t);
      og.setValueAtTime(og.value, t);
      og.linearRampToValueAtTime(0.0001, t + D);
      try { old.source.stop(t + D + 0.05); } catch (e) { /* already stopped */ }
      this.slots[oldIdx] = null;
    }

    if (this.onStateChange) this.onStateChange();
  }

  stop(fade = 0.3) {
    const t = this.engine.ctx.currentTime;
    const slot = this.slots[this.activeIdx];
    if (!slot) return;
    const og = slot.gain.gain;
    og.cancelScheduledValues(t);
    og.setValueAtTime(og.value, t);
    og.linearRampToValueAtTime(0.0001, t + fade);
    try { slot.source.stop(t + fade + 0.05); } catch (e) { /* already stopped */ }
    this.slots[this.activeIdx] = null;
    this.currentName = null;
    if (this.onStateChange) this.onStateChange();
  }
}

/* ============================================================
 * SFXLayer — fire-and-forget one-shot voices.
 * Every trigger spawns a fresh source node, so triggering the
 * same sound repeatedly plays them on top of each other.
 * A soft voice cap fast-fades the oldest voices if exceeded.
 * ============================================================ */
class SFXLayer {
  constructor(engine, cap) {
    this.engine = engine;
    this.cap = cap || 16;
    this.voices = []; // { source, gain }
    this.gainNode = engine.ctx.createGain();
    this.gainNode.connect(engine.master);
    this.onStateChange = null;
  }

  setVolume(v) {
    const t = this.engine.ctx.currentTime;
    const g = this.gainNode.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(v, t + 0.05);
  }

  trigger(buffer, id) {
    const ctx = this.engine.ctx;
    const t = ctx.currentTime;

    // Enforce the voice cap by fast-fading the oldest voices out.
    while (this.voices.length >= this.cap) {
      const v = this.voices.shift();
      const g = v.gain.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(0.0001, t + 0.05);
      try { v.source.stop(t + 0.1); } catch (e) { /* already stopped */ }
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(1, t);
    source.connect(gain);
    gain.connect(this.gainNode);
    source.start(t);

    const voice = { source, gain, id };
    this.voices.push(voice);
    source.onended = () => {
      const i = this.voices.indexOf(voice);
      if (i >= 0) this.voices.splice(i, 1);
      if (this.onStateChange) this.onStateChange();
    };
    if (this.onStateChange) this.onStateChange();
  }

  /* Fade out every active instance of the sound with this id. */
  stopSound(id) {
    const t = this.engine.ctx.currentTime;
    const remaining = [];
    let stopped = 0;
    for (const v of this.voices) {
      if (v.id === id) {
        const g = v.gain.gain;
        g.cancelScheduledValues(t);
        g.setValueAtTime(g.value, t);
        g.linearRampToValueAtTime(0.0001, t + 0.08);
        try { v.source.stop(t + 0.12); } catch (e) { /* already stopped */ }
        stopped++;
      } else {
        remaining.push(v);
      }
    }
    this.voices = remaining;
    if (stopped > 0 && this.onStateChange) this.onStateChange();
    return stopped;
  }

  stopAll() {
    const t = this.engine.ctx.currentTime;
    for (const v of this.voices) {
      const g = v.gain.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(0.0001, t + 0.1);
      try { v.source.stop(t + 0.15); } catch (e) { /* already stopped */ }
    }
    this.voices = [];
    if (this.onStateChange) this.onStateChange();
  }
}

/* ============================================================
 * AudioEngine — owns the AudioContext and the three layers.
 * ============================================================ */
class AudioEngine {
  constructor() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 1;
    this.master.connect(this.ctx.destination);

    this.ambient = new CrossfadeLayer(this, 'crossfade');
    this.music = new CrossfadeLayer(this, 'instant');
    this.sfx = new SFXLayer(this, 16);
  }

  resume() {
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  decode(arrayBuffer) {
    return this.ctx.decodeAudioData(arrayBuffer);
  }
}