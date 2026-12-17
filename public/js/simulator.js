// Signal Tracker - Tracks active signals and their outcomes
const SignalTracker = (function () {
  'use strict';

  let activeSignals = [];
  let historySignals = [];
  let dismissedRecords = [];

  function getEffectiveEntry(signal) {
    return Number(signal.refined && signal.refined.entry ? signal.refined.entry : signal.entry) || 0;
  }

  function getEffectiveRR(signal) {
    return parseFloat(signal.refined && signal.refined.rr ? signal.refined.rr : signal.rr) || 0;
  }

  function makeSignalIdentity(signal) {
    const strat = (signal.strategy || 'SMC').toUpperCase();
    const type = signal.type || 'long';
    const tf = signal.timeframe || '15m';
    const candleTime = signal.time || 0;
    return {
      key: `${strat}:${type}:${tf}`,
      strat,
      type,
      tf,
      candleTime,
      entry: getEffectiveEntry(signal),
      rawEntry: Number(signal.entry) || 0,
      rr: getEffectiveRR(signal),
      rankScore: Number(signal.rankScore) || 0,
      hasRefined: !!(signal.refined && signal.refined.entry)
    };
  }

  /**
   * Determines whether a new signal on the same setup offers a meaningfully BETTER entry
   * or upgraded context than a previously dismissed one (so we never silence improved entries!).
   */
  function hasBetterEntryOrContext(candidateSig, dismissedRec) {
    const cand = makeSignalIdentity(candidateSig);
    if (cand.key !== dismissedRec.key) return true;

    // 1. Better entry price in the trade's favor (e.g. cheaper LONG pullback or higher SHORT bounce by >= 0.08%)
    if (cand.entry > 0 && dismissedRec.entry > 0) {
      const minImprovementMove = dismissedRec.entry * 0.0008; // ~0.08% (e.g. ~$70 on $90k BTC)
      if (cand.type === 'long' && cand.entry <= dismissedRec.entry - minImprovementMove) {
        return true;
      }
      if (cand.type === 'short' && cand.entry >= dismissedRec.entry + minImprovementMove) {
        return true;
      }
    }

    // 2. Better Risk/Reward ratio (e.g. tighter SL or LTF refinement improved R:R by >= +0.15)
    if (cand.rr >= (dismissedRec.rr || 0) + 0.15) {
      return true;
    }

    // 3. Newly confirmed LTF refined entry that wasn't present when dismissed
    if (cand.hasRefined && !dismissedRec.hasRefined) {
      return true;
    }

    // 4. Upgraded context / confluence score (e.g. new candle rejection, sweep, or higher P1/P2/P3 rank)
    if (cand.rankScore >= (dismissedRec.rankScore || 0) + 2) {
      return true;
    }

    // 5. New candle closed and price moved meaningfully (new bar evaluation)
    if (cand.candleTime > 0 && dismissedRec.candleTime > 0 && cand.candleTime > dismissedRec.candleTime) {
      const priceShift = Math.abs(cand.entry - dismissedRec.entry);
      if (priceShift >= dismissedRec.entry * 0.0005) {
        return true;
      }
    }

    return false;
  }

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem('smc_signals') || '{}');
      activeSignals = data.active || [];
      historySignals = data.history || [];
      const now = Date.now();
      dismissedRecords = (data.dismissedRecords || []).filter(d => d && d.key && now - d.ts < 30 * 60 * 1000);
    } catch (e) { /* ignore */ }
  }

  function save() {
    const now = Date.now();
    dismissedRecords = dismissedRecords.filter(d => d && d.key && now - d.ts < 30 * 60 * 1000).slice(0, 50);
    localStorage.setItem('smc_signals', JSON.stringify({
      active: activeSignals,
      history: historySignals.slice(0, 100),
      dismissedRecords
    }));
  }

  function isOrbFakeoutAtPrice(signal, price) {
    if (!price || (signal.strategy || 'SMC').toUpperCase() !== 'ORB' || !signal.orbMeta) return false;
    const { orbHigh, orbLow } = signal.orbMeta;
    if (typeof orbHigh !== 'number' || typeof orbLow !== 'number' || orbHigh <= orbLow) return false;
    const orbSize = orbHigh - orbLow;
    if (signal.type === 'long' && price < orbHigh - orbSize * 0.20) return true;
    if (signal.type === 'short' && price > orbLow + orbSize * 0.20) return true;
    return false;
  }

  function addSignal(signal, currentPrice = 0) {
    const sigStrategy = signal.strategy || 'SMC';
    const refLivePrice = Number(currentPrice) > 0 ? Number(currentPrice) : Number(signal.entry);

    // 0. Live Sanity & Anti-Phantom Guard: NEVER add a signal that has ALREADY hit SL, TP, or ORB fakeout!
    // (Prevents firing Sound + Telegram on a stale/dead signal that updateWithPrice would delete 1ms later!)
    if (!signal.isDemo && refLivePrice > 0) {
      if (signal.type === 'long' && (refLivePrice <= signal.sl || refLivePrice >= signal.tp)) return null;
      if (signal.type === 'short' && (refLivePrice >= signal.sl || refLivePrice <= signal.tp)) return null;
      if (isOrbFakeoutAtPrice(signal, refLivePrice)) return null;
    }

    if (!signal.isDemo) {
      const candId = makeSignalIdentity(signal);
      // Only suppress if it is the exact same unimproved tick within 15 minutes;
      // IMMEDIATELY allow it through if price offers a better entry, better R:R, LTF refinement, or stronger context!
      const matchingDismissed = dismissedRecords.find(
        d => d.key === candId.key && Date.now() - d.ts < 15 * 60 * 1000
      );
      if (matchingDismissed && !hasBetterEntryOrContext(signal, matchingDismissed)) {
        return null;
      }
    }

    const matchesSameSetup = (s, windowMs) => {
      if ((s.strategy || 'SMC') !== sigStrategy || s.type !== signal.type) return false;
      const ageMs = Date.now() - (s.closedAt || s.createdAt || 0);
      if (ageMs >= windowMs) return false;
      if (signal.time && s.time && signal.time === s.time) return true;
      if (
        sigStrategy.toUpperCase() === 'ORB' &&
        signal.orbMeta && s.orbMeta &&
        signal.orbMeta.breakout5mTime &&
        signal.orbMeta.breakout5mTime === s.orbMeta.breakout5mTime
      ) {
        return true;
      }
      return Math.abs(s.entry - signal.entry) < signal.entry * 0.001;
    };

    // Check BOTH activeSignals AND recent historySignals (so an already-stopped-out/fakeout setup never loops!)
    const isDupActive = activeSignals.some(s => matchesSameSetup(s, 180000));
    if (isDupActive) return null;

    if (!signal.isDemo) {
      const isAlreadyResolvedRecently = historySignals.some(s => matchesSameSetup(s, 45 * 60 * 1000));
      if (isAlreadyResolvedRecently) return null;
    }

    const tracked = {
      id: `s_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      strategy: sigStrategy,
      type: signal.type,
      entry: signal.entry,
      sl: signal.sl,
      tp: signal.tp,
      rr: signal.rr,
      time: signal.time || 0,
      confidence: signal.confidence,
      rankScore: signal.rankScore || 0,
      priorityBreakdown: signal.priorityBreakdown || null,
      confluences: signal.confluences || [],
      refined: signal.refined || null,
      hasRefinedEntry: !!signal.hasRefinedEntry,
      orbMeta: signal.orbMeta || null,
      reason: signal.reason,
      timeframe: signal.timeframe || '15m',
      isDemo: !!signal.isDemo,
      createdAt: Date.now(),
      status: 'active', // active, hit_tp, hit_sl, fakeout, expired
      feasible: true,
      feasibleReason: ''
    };

    if (refLivePrice > 0) {
      updateFeasibility(tracked, refLivePrice);
    }

    activeSignals.push(tracked);
    save();
    return tracked;
  }

  function removeSignal(id, opts = {}) {
    const idx = activeSignals.findIndex(s => s.id === id);
    if (idx !== -1) {
      const removed = activeSignals[idx];
      if (opts.rememberDismiss && !removed.isDemo) {
        const rec = { ...makeSignalIdentity(removed), ts: Date.now() };
        // Replace any older record for this strategy/direction/timeframe with the latest dismissed baseline
        dismissedRecords = [rec, ...dismissedRecords.filter(d => d.key !== rec.key)];
      }
      activeSignals.splice(idx, 1);
      save();
      return true;
    }
    return false;
  }

  function updateWithPrice(currentPrice) {
    let changed = false;

    for (let i = activeSignals.length - 1; i >= 0; i--) {
      const s = activeSignals[i];

      // Update feasibility
      updateFeasibility(s, currentPrice);

      // Check TP hit
      if (s.type === 'long' && currentPrice >= s.tp) {
        moveToHistory(i, 'hit_tp', currentPrice);
        changed = true;
      } else if (s.type === 'short' && currentPrice <= s.tp) {
        moveToHistory(i, 'hit_tp', currentPrice);
        changed = true;
      }
      // Check SL hit
      else if (s.type === 'long' && currentPrice <= s.sl) {
        moveToHistory(i, 'hit_sl', currentPrice);
        changed = true;
      } else if (s.type === 'short' && currentPrice >= s.sl) {
        moveToHistory(i, 'hit_sl', currentPrice);
        changed = true;
      }
      // Check ORB Fakeout (if price re-enters deep inside the ORB range, invalidate failed breakout immediately!)
      else if (!s.isDemo && isOrbFakeoutAtPrice(s, currentPrice)) {
        moveToHistory(i, 'fakeout', currentPrice);
        changed = true;
      }
      // Expire after 4 hours
      else if (Date.now() - s.createdAt > 4 * 60 * 60 * 1000) {
        moveToHistory(i, 'expired', currentPrice);
        changed = true;
      }
    }

    if (changed) save();
    return changed;
  }

  function updateFeasibility(signal, currentPrice) {
    const entryDist = Math.abs(currentPrice - signal.entry) / signal.entry;
    const isOrb = (signal.strategy || 'SMC').toUpperCase() === 'ORB';
    const tpSpan = Math.max(Math.abs(signal.tp - signal.entry), 1e-8);
    const slSpan = Math.max(Math.abs(signal.entry - signal.sl), 1e-8);
    const progressToTP = signal.type === 'long'
      ? (currentPrice - signal.entry) / tpSpan
      : (signal.entry - currentPrice) / tpSpan;
    const progressToSL = signal.type === 'long'
      ? (signal.entry - currentPrice) / slSpan
      : (currentPrice - signal.entry) / slSpan;

    // 1. ORB Breakout Specific Guard: if price re-enters the ORB range, it's losing breakout validity (fakeout risk), NOT a "better R:R"!
    if (isOrb && signal.orbMeta && typeof signal.orbMeta.orbHigh === 'number' && typeof signal.orbMeta.orbLow === 'number') {
      const orbSize = Math.max(signal.orbMeta.orbHigh - signal.orbMeta.orbLow, 1e-8);
      const reenteredLong = signal.type === 'long' && currentPrice < signal.orbMeta.orbHigh - orbSize * 0.06;
      const reenteredShort = signal.type === 'short' && currentPrice > signal.orbMeta.orbLow + orbSize * 0.06;
      if (reenteredLong || reenteredShort || progressToSL >= 0.35) {
        signal.feasible = false;
        signal.feasibleReason = 'Precio reingresó al rango ORB — riesgo de falso rompimiento';
        return;
      }
    }

    // 2. General Feasibility Rules (prevent backwards R:R inflation when trade is moving toward Stop Loss!)
    if (progressToTP >= 0.7) {
      signal.feasible = false;
      signal.feasibleReason = 'Precio muy cerca del TP, poco recorrido restante';
    } else if (progressToSL >= 0.5) {
      signal.feasible = false;
      signal.feasibleReason = 'Precio en retroceso profundo hacia el SL, riesgo alto';
    } else if (entryDist > 0.005 && progressToTP > 0.4) {
      signal.feasible = false;
      signal.feasibleReason = 'Precio se alejó de la entrada, R:R desfavorable';
    } else if (progressToSL > 0.15) {
      // Price is slightly behind original entry inside POI zone: do NOT inflate R:R off shrinking stop distance
      const plannedRR = parseFloat(signal.refined ? signal.refined.rr : signal.rr) || 1.5;
      signal.feasible = true;
      signal.feasibleReason = `En zona POI (esperar rechazo de vela · R:R base 1:${plannedRR.toFixed(1)})`;
    } else {
      const currentRisk = signal.type === 'long' ? currentPrice - signal.sl : signal.sl - currentPrice;
      const currentReward = signal.type === 'long' ? signal.tp - currentPrice : currentPrice - signal.tp;
      const currentRR = currentRisk > 0 ? currentReward / currentRisk : 0;

      if (currentRR < 0.8) {
        signal.feasible = false;
        signal.feasibleReason = `R:R actual ${currentRR.toFixed(1)}:1, desfavorable`;
      } else if (currentRR >= 1.5) {
        signal.feasible = true;
        signal.feasibleReason = `Excelente entrada, R:R ${currentRR.toFixed(1)}:1`;
      } else if (currentRR >= 1.0) {
        signal.feasible = true;
        signal.feasibleReason = `Entrada aceptable, R:R ${currentRR.toFixed(1)}:1`;
      } else {
        signal.feasible = true;
        signal.feasibleReason = `Entrada ajustada, R:R ${currentRR.toFixed(1)}:1`;
      }
    }
  }

  function moveToHistory(index, status, closePrice) {
    const s = activeSignals[index];
    s.status = status;
    s.closedAt = Date.now();
    s.closePrice = closePrice;

    const priceDiff = s.type === 'long' ? closePrice - s.entry : s.entry - closePrice;
    s.result = status === 'hit_tp' ? 'win' : status === 'hit_sl' ? 'loss' : 'expired';
    s.pnlPercent = ((priceDiff / s.entry) * 100).toFixed(2);

    historySignals.unshift(s);
    activeSignals.splice(index, 1);
  }

  function getStats() {
    const wins = historySignals.filter(s => s.result === 'win').length;
    const losses = historySignals.filter(s => s.result === 'loss').length;
    const total = wins + losses;
    const winRate = total > 0 ? ((wins / total) * 100).toFixed(1) : '0.0';
    return { wins, losses, total, winRate: `${winRate}%`, expired: historySignals.filter(s => s.result === 'expired').length, active: activeSignals.length };
  }

  function reset() {
    activeSignals = [];
    historySignals = [];
    save();
  }

  load();

  return {
    addSignal,
    removeSignal,
    updateWithPrice,
    getActive: () => activeSignals,
    getHistory: (n) => historySignals.slice(0, n || 30),
    getStats,
    reset
  };
})();
