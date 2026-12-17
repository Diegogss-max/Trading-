const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, 'public', 'js', 'app.js');
let src = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');

// ── 1. Play sound per-signal with the highest confidence in the batch ─────────
const OLD_SOUND_CALL =
`      // 💰 Money sound alert on new entry signal\n      playMoneySound();`;

const NEW_SOUND_CALL =
`      // 💰 Sound alert — tone depends on best confluence level in batch\n      const bestConf = refinedSignals.reduce((best, s) => {\n        const rank = { high: 2, medium: 1, low: 0 };\n        const c = (s.confidence || '').toLowerCase();\n        return (rank[c] ?? -1) > (rank[best] ?? -1) ? c : best;\n      }, 'low');\n      playSignalSound(bestConf);`;

if (!src.includes(OLD_SOUND_CALL)) {
  console.log('NOT_FOUND: OLD_SOUND_CALL'); process.exit(1);
}
src = src.replace(OLD_SOUND_CALL, NEW_SOUND_CALL);
console.log('OK: replaced sound call with per-confidence version');

// ── 2. Also update the trade-entry confirm sound (keep generic "high") ────────
const OLD_ENTRY_SOUND = `        playMoneySound();\n      });`;
const NEW_ENTRY_SOUND = `        playSignalSound('high');\n      });`;

if (!src.includes(OLD_ENTRY_SOUND)) {
  console.log('WARN: trade entry sound pattern not found (skipping)');
} else {
  src = src.replace(OLD_ENTRY_SOUND, NEW_ENTRY_SOUND);
  console.log('OK: updated trade-entry confirm sound');
}

// ── 3. Sound toggle preview — keep the full cha-ching ────────────────────────
const OLD_TOGGLE_SOUND = `          soundBtn.classList.remove('muted');\n          playMoneySound();`;
const NEW_TOGGLE_SOUND = `          soundBtn.classList.remove('muted');\n          playSignalSound('high');`;

if (!src.includes(OLD_TOGGLE_SOUND)) {
  console.log('WARN: sound toggle preview pattern not found (skipping)');
} else {
  src = src.replace(OLD_TOGGLE_SOUND, NEW_TOGGLE_SOUND);
  console.log('OK: updated sound toggle preview');
}

// ── 4. Replace the entire playMoneySound function with 3 new sound functions ──
const OLD_SOUND_FN =
`  // ===== 💰 MONEY SOUND — Web Audio API (no external files needed) =====\n  function playMoneySound() {\n    if (localStorage.getItem('sound_muted') === 'true') return;\n    try {\n      const AudioCtx = window.AudioContext || window.webkitAudioContext;\n      if (!AudioCtx) return;\n      const ctx = new AudioCtx();\n\n      // Resume context if it was suspended (browser autoplay policy)\n      if (ctx.state === 'suspended') ctx.resume();\n\n      // Helper: play a single metallic \"ding\" tone\n      function playDing(startTime, freq, duration, gainVal) {\n        const osc      = ctx.createOscillator();\n        const gainNode = ctx.createGain();\n        const dist     = ctx.createWaveShaper();\n\n        // Slight overdrive for metallic warmth\n        const curve = new Float32Array(256);\n        for (let i = 0; i < 256; i++) {\n          const x = (i * 2) / 256 - 1;\n          curve[i] = (Math.PI + 80) * x / (Math.PI + 80 * Math.abs(x));\n        }\n        dist.curve = curve;\n\n        osc.connect(dist);\n        dist.connect(gainNode);\n        gainNode.connect(ctx.destination);\n\n        osc.type = 'sine';\n        osc.frequency.setValueAtTime(freq, startTime);\n        // Quick attack, slow exponential decay — like a coin hitting metal\n        gainNode.gain.setValueAtTime(0, startTime);\n        gainNode.gain.linearRampToValueAtTime(gainVal, startTime + 0.008);\n        gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);\n        osc.start(startTime);\n        osc.stop(startTime + duration);\n      }\n\n      // Helper: short noise burst (coin rattle)\n      function playRattle(startTime, duration, gainVal) {\n        const bufSize = Math.floor(ctx.sampleRate * duration);\n        const buf     = ctx.createBuffer(1, bufSize, ctx.sampleRate);\n        const data    = buf.getChannelData(0);\n        for (let i = 0; i < bufSize; i++) {\n          data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.015));\n        }\n        const src       = ctx.createBufferSource();\n        const gainNode  = ctx.createGain();\n        const filter    = ctx.createBiquadFilter();\n        filter.type     = 'bandpass';\n        filter.frequency.value = 4000;\n        filter.Q.value  = 0.8;\n        src.buffer      = buf;\n        src.connect(filter);\n        filter.connect(gainNode);\n        gainNode.connect(ctx.destination);\n        gainNode.gain.setValueAtTime(gainVal, startTime);\n        gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);\n        src.start(startTime);\n      }\n\n      const t = ctx.currentTime + 0.05; // slight offset to avoid click\n\n      // Sequence: 3 ascending coin dings + rattle — classic \"cha-ching\" 💰\n      playDing(t,        1047, 0.55, 0.35); // Do5\n      playRattle(t,      0.08, 0.12);\n      playDing(t + 0.13, 1319, 0.55, 0.30); // Mi5\n      playRattle(t+0.13, 0.08, 0.10);\n      playDing(t + 0.26, 1568, 0.80, 0.55); // Sol5 — the big one 💰\n      playRattle(t+0.26, 0.12, 0.18);\n      // Final sparkle: high harmonic\n      playDing(t + 0.38, 2093, 0.50, 0.20); // Do6\n\n    } catch (e) {\n      console.warn('Signal audio unavailable:', e);\n    }\n  }`;

const NEW_SOUND_FN =
`  // ===== 🔊 SIGNAL SOUNDS — distinct tones per confluence level =====
  // playSignalSound(confidence) — 'high' | 'medium' | 'low'
  function playSignalSound(confidence) {
    if (localStorage.getItem('sound_muted') === 'true') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume();

      // ── Shared helpers ───────────────────────────────────────────────
      function playDing(startTime, freq, duration, gainVal, oscType = 'sine') {
        const osc      = ctx.createOscillator();
        const gainNode = ctx.createGain();
        const dist     = ctx.createWaveShaper();
        const curve    = new Float32Array(256);
        for (let i = 0; i < 256; i++) {
          const x = (i * 2) / 256 - 1;
          curve[i] = (Math.PI + 80) * x / (Math.PI + 80 * Math.abs(x));
        }
        dist.curve    = curve;
        osc.connect(dist);
        dist.connect(gainNode);
        gainNode.connect(ctx.destination);
        osc.type = oscType;
        osc.frequency.setValueAtTime(freq, startTime);
        gainNode.gain.setValueAtTime(0, startTime);
        gainNode.gain.linearRampToValueAtTime(gainVal, startTime + 0.008);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
        osc.start(startTime);
        osc.stop(startTime + duration);
      }

      function playRattle(startTime, duration, gainVal) {
        const bufSize = Math.floor(ctx.sampleRate * duration);
        const buf     = ctx.createBuffer(1, bufSize, ctx.sampleRate);
        const data    = buf.getChannelData(0);
        for (let i = 0; i < bufSize; i++) {
          data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.015));
        }
        const src       = ctx.createBufferSource();
        const gainNode  = ctx.createGain();
        const filter    = ctx.createBiquadFilter();
        filter.type     = 'bandpass';
        filter.frequency.value = 4000;
        filter.Q.value  = 0.8;
        src.buffer      = buf;
        src.connect(filter);
        filter.connect(gainNode);
        gainNode.connect(ctx.destination);
        gainNode.gain.setValueAtTime(gainVal, startTime);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
        src.start(startTime);
      }

      const t = ctx.currentTime + 0.05;
      const lvl = (confidence || 'low').toLowerCase();

      if (lvl === 'high') {
        // 🟢 ALTA — classic full cha-ching: 4 ascending dings + rattles (loud & celebratory)
        playDing(t,        1047, 0.55, 0.35); // Do5
        playRattle(t,      0.08, 0.12);
        playDing(t + 0.13, 1319, 0.55, 0.30); // Mi5
        playRattle(t+0.13, 0.08, 0.10);
        playDing(t + 0.26, 1568, 0.80, 0.55); // Sol5 — the big one 💰
        playRattle(t+0.26, 0.12, 0.18);
        playDing(t + 0.38, 2093, 0.50, 0.20); // Do6 sparkle
        playRattle(t+0.38, 0.06, 0.08);

      } else if (lvl === 'medium') {
        // 🟡 MEDIA — 2 smooth bell dings, mid-range, moderate volume
        playDing(t,        880,  0.60, 0.28); // La4 — warm bell
        playDing(t + 0.18, 1109, 0.70, 0.22); // Re5 — softer second bell
        playRattle(t+0.18, 0.06, 0.06);

      } else {
        // 🔵 BAJA — 1 single soft low-pitched blip, barely intrusive
        playDing(t,  660, 0.45, 0.14, 'triangle'); // Mi4 — quiet & round
      }

    } catch (e) {
      console.warn('Signal audio unavailable:', e);
    }
  }

  // Legacy alias kept for any external callers
  function playMoneySound() { playSignalSound('high'); }`;

if (!src.includes(OLD_SOUND_FN)) {
  console.log('NOT_FOUND: OLD_SOUND_FN'); process.exit(1);
}
src = src.replace(OLD_SOUND_FN, NEW_SOUND_FN);
console.log('OK: replaced sound function block');

// ── Write output ──────────────────────────────────────────────────────────────
fs.writeFileSync(filePath, src, 'utf8');
console.log('DONE: app.js updated successfully');

