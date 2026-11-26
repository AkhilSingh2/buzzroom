/* Buzzroom — Web Audio FX synthesizer (no sample files) */
(function (global) {
  'use strict';

  let ctx = null;
  let unlocked = false;
  let sfxEnabled = true;
  let musicEnabled = false;
  let musicNodes = null;
  let musicMood = 'lobby';
  let musicTimer = null;
  let musicNextNote = 0;
  let musicStep = 0;
  let musicGainNode = null;
  const LOOKAHEAD = 0.12;
  const STEP_SEC = 0.22;

  function getCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
    }
    return ctx;
  }

  function unlock() {
    const c = getCtx();
    if (c.state === 'suspended') c.resume();
    unlocked = true;
    if (musicEnabled) startMusic();
  }

  function scheduleTone(freq, when, dur, type, peak, dest) {
    const c = getCtx();
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type || 'square';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(peak, when + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, when + Math.max(0.05, dur));
    osc.connect(g);
    g.connect(dest || c.destination);
    osc.start(when);
    osc.stop(when + dur + 0.05);
  }

  function scheduleHat(when, peak, dest) {
    const c = getCtx();
    const len = Math.floor(c.sampleRate * 0.05);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 6000;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(peak, when + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.04);
    src.connect(filter);
    filter.connect(g);
    g.connect(dest || c.destination);
    src.start(when);
    src.stop(when + 0.05);
  }

  function moodPattern(step) {
    // Bright C major game-show groove
    const bassLobby = [130.81, 0, 164.81, 0, 174.61, 0, 196.0, 0];
    const bassQuestion = [98.0, 98.0, 0, 110.0, 98.0, 0, 130.81, 0];
    const bassChance = [146.83, 0, 164.81, 146.83, 174.61, 0, 196.0, 220.0];
    const chordsLobby = [
      [523.25, 659.25, 783.99],
      null,
      [587.33, 739.99, 880.0],
      null,
      [659.25, 783.99, 987.77],
      null,
      [523.25, 659.25, 783.99],
      null
    ];
    const chordsQuestion = [
      [392.0, 493.88, 587.33],
      null,
      [349.23, 440.0, 523.25],
      null,
      [329.63, 415.3, 493.88],
      null,
      [392.0, 493.88, 587.33],
      [0]
    ];
    const hookLobby = [783.99, 0, 880.0, 987.77, 880.0, 0, 783.99, 659.25];
    const hookChance = [1046.5, 987.77, 880.0, 783.99, 880.0, 987.77, 1174.7, 0];
    if (musicMood === 'question') {
      return { bass: bassQuestion[step % 8], chord: chordsQuestion[step % 8], hook: step % 4 === 0 ? 784 : 0, hat: 0.04 };
    }
    if (musicMood === 'chance') {
      return { bass: bassChance[step % 8], chord: chordsLobby[step % 8], hook: hookChance[step % 8], hat: 0.07 };
    }
    if (musicMood === 'reveal') {
      return { bass: step % 8 === 0 ? 196 : 0, chord: step % 8 === 0 ? [523.25, 659.25, 783.99] : null, hook: 0, hat: 0.02 };
    }
    return { bass: bassLobby[step % 8], chord: chordsLobby[step % 8], hook: hookLobby[step % 8], hat: 0.05 };
  }

  function schedulerTick() {
    if (!musicEnabled || !unlocked || !musicGainNode) return;
    const c = getCtx();
    const horizon = c.currentTime + LOOKAHEAD;
    while (musicNextNote < horizon) {
      const pattern = moodPattern(musicStep);
      const when = musicNextNote;
      if (pattern.bass) scheduleTone(pattern.bass, when, 0.18, 'triangle', 0.07, musicGainNode);
      if (pattern.chord) {
        pattern.chord.forEach((freq, i) => {
          if (freq) scheduleTone(freq, when + i * 0.01, 0.16, 'square', 0.025, musicGainNode);
        });
      }
      if (pattern.hook) scheduleTone(pattern.hook, when, 0.12, 'sine', 0.04, musicGainNode);
      if (pattern.hat) scheduleHat(when, pattern.hat, musicGainNode);
      musicStep += 1;
      musicNextNote += STEP_SEC;
    }
  }

  function startMusic() {
    if (!musicEnabled || !unlocked) return;
    if (musicGainNode && musicTimer) return;
    const c = getCtx();
    stopMusic(true);
    musicGainNode = c.createGain();
    musicGainNode.gain.setValueAtTime(0.0001, c.currentTime);
    musicGainNode.gain.exponentialRampToValueAtTime(0.55, c.currentTime + 0.8);
    musicGainNode.connect(c.destination);
    musicNodes = { bus: musicGainNode };
    musicNextNote = c.currentTime + 0.05;
    musicStep = 0;
    musicTimer = setInterval(schedulerTick, 40);
    schedulerTick();
  }

  function stopMusic(immediate) {
    if (musicTimer) {
      clearInterval(musicTimer);
      musicTimer = null;
    }
    if (!musicGainNode) {
      musicNodes = null;
      return;
    }
    const c = getCtx();
    const node = musicGainNode;
    musicGainNode = null;
    musicNodes = null;
    try {
      node.gain.cancelScheduledValues(c.currentTime);
      node.gain.setValueAtTime(Math.max(0.0001, node.gain.value), c.currentTime);
      node.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + (immediate ? 0.05 : 0.35));
      setTimeout(() => {
        try { node.disconnect(); } catch (_) {}
      }, immediate ? 80 : 420);
    } catch (_) {}
  }

  function setMusicMood(mood) {
    if (!mood || mood === musicMood) return;
    musicMood = mood;
  }

  function duckMusic(durationSec) {
    if (!musicGainNode) return;
    const c = getCtx();
    const g = musicGainNode.gain;
    const now = c.currentTime;
    const dur = durationSec || 0.35;
    try {
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value), now);
      g.linearRampToValueAtTime(0.18, now + 0.04);
      g.linearRampToValueAtTime(0.55, now + dur);
    } catch (_) {}
  }

  function setSfxEnabled(enabled) {
    sfxEnabled = !!enabled;
  }

  function setMusicEnabled(enabled) {
    musicEnabled = !!enabled;
    if (musicEnabled) startMusic();
    else stopMusic();
  }

  function envGain(c, start, attack, sustain, release, peak) {
    const g = c.createGain();
    const now = c.currentTime + (start || 0);
    const p = peak == null ? 0.35 : peak;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(p, now + attack);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0001, p * 0.7), now + attack + sustain);
    g.gain.exponentialRampToValueAtTime(0.0001, now + attack + sustain + release);
    return g;
  }

  function tone(freq, dur, type, peak, when) {
    const c = getCtx();
    const osc = c.createOscillator();
    const g = envGain(c, when || 0, 0.01, Math.max(0.02, dur - 0.08), 0.07, peak);
    osc.type = type || 'square';
    osc.frequency.value = freq;
    osc.connect(g);
    g.connect(c.destination);
    const t0 = c.currentTime + (when || 0);
    osc.start(t0);
    osc.stop(t0 + dur + 0.1);
  }

  function noiseBurst(dur, peak, when) {
    const c = getCtx();
    const len = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const g = envGain(c, when || 0, 0.005, dur * 0.4, dur * 0.5, peak || 0.2);
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800;
    filter.Q.value = 0.7;
    src.connect(filter);
    filter.connect(g);
    g.connect(c.destination);
    const t0 = c.currentTime + (when || 0);
    src.start(t0);
    src.stop(t0 + dur + 0.05);
  }

  const SFX = {
    chime() {
      unlock();
      tone(523.25, 0.12, 'sine', 0.3, 0);
      tone(659.25, 0.12, 'sine', 0.3, 0.1);
      tone(783.99, 0.28, 'sine', 0.35, 0.2);
    },
    wrong() {
      unlock();
      tone(300, 0.18, 'sawtooth', 0.25, 0);
      tone(200, 0.3, 'sawtooth', 0.28, 0.15);
    },
    tick() {
      unlock();
      tone(880, 0.05, 'square', 0.12, 0);
    },
    airhorn() {
      unlock();
      const c = getCtx();
      const osc = c.createOscillator();
      const osc2 = c.createOscillator();
      const g = c.createGain();
      osc.type = 'sawtooth';
      osc2.type = 'square';
      osc.frequency.setValueAtTime(220, c.currentTime);
      osc.frequency.linearRampToValueAtTime(380, c.currentTime + 0.6);
      osc2.frequency.setValueAtTime(110, c.currentTime);
      osc2.frequency.linearRampToValueAtTime(190, c.currentTime + 0.6);
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.35, c.currentTime + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.9);
      osc.connect(g);
      osc2.connect(g);
      g.connect(c.destination);
      osc.start();
      osc2.start();
      osc.stop(c.currentTime + 1);
      osc2.stop(c.currentTime + 1);
    },
    wheelSpin() {
      unlock();
      for (let i = 0; i < 18; i++) {
        tone(200 + i * 40, 0.06, 'square', 0.08, i * 0.08);
      }
      tone(660, 0.25, 'triangle', 0.25, 1.5);
    },
    buzzer() {
      unlock();
      const c = getCtx();
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(150, c.currentTime);
      osc.frequency.linearRampToValueAtTime(90, c.currentTime + 0.35);
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.4, c.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.4);
      osc.connect(g);
      g.connect(c.destination);
      osc.start();
      osc.stop(c.currentTime + 0.45);
      noiseBurst(0.15, 0.15, 0);
    },
    applause() {
      unlock();
      for (let i = 0; i < 12; i++) {
        noiseBurst(0.08 + Math.random() * 0.06, 0.08 + Math.random() * 0.08, i * 0.05);
      }
    },
    drumroll() {
      unlock();
      for (let i = 0; i < 20; i++) {
        noiseBurst(0.04, 0.1, i * 0.05);
      }
      tone(120, 0.35, 'triangle', 0.3, 1.05);
    },
    hype() {
      unlock();
      tone(440, 0.08, 'square', 0.15, 0);
      tone(660, 0.12, 'square', 0.18, 0.08);
    },
    fire() {
      unlock();
      tone(220, 0.1, 'sawtooth', 0.2, 0);
      tone(330, 0.1, 'sawtooth', 0.2, 0.08);
      tone(440, 0.15, 'sawtooth', 0.22, 0.16);
    }
  };

  function playClip(url, opts) {
    if ((!sfxEnabled && !(opts && opts.force)) || !url) return;
    unlock();
    try {
      if (playClip.current) {
        playClip.current.pause();
        playClip.current = null;
      }
      const audio = new Audio(url);
      audio.volume = 0.9;
      playClip.current = audio;
      audio.play().catch(() => {});
    } catch (_) {}
  }

  function playMelody(notes) {
    if (!sfxEnabled) return;
    unlock();
    if (!notes || !notes.length) return;
    let t = 0;
    for (const n of notes) {
      if (n.freq > 0) {
        tone(n.freq, n.dur || 0.2, 'square', 0.22, t);
      }
      t += n.dur || 0.2;
    }
  }

  function play(name) {
    if (!sfxEnabled) return;
    if (SFX[name]) {
      duckMusic(0.45);
      SFX[name]();
    }
  }

  // Unlock audio on first user gesture
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => {
    window.addEventListener(
      ev,
      () => {
        try {
          unlock();
        } catch (_) {}
      },
      { once: true, passive: true }
    );
  });

  global.BuzzAudio = {
    play,
    playMelody,
    playClip,
    unlock,
    startMusic,
    stopMusic,
    setSfxEnabled,
    setMusicEnabled,
    setMusicMood,
    duckMusic,
    SFX
  };
})(window);
