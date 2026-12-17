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

  function addSignal(signal) {
    const sigStrategy = signal.strategy || 'SMC';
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
    const isDup = activeSignals.some(
      s =>
        (s.strategy || 'SMC') === sigStrategy &&
        s.type === signal.type &&
        Math.abs(s.entry - signal.entry) < signal.entry * 0.001 &&
        Date.now() - s.createdAt < 180000
    );
    if (isDup) return null;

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
      status: 'active', // active, hit_tp, hit_sl, expired
      feasible: true,
      feasibleReason: ''
    };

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
    const slDist = Math.abs(currentPrice - signal.sl);
    const tpDist = Math.abs(signal.tp - currentPrice);
    const totalRange = Math.abs(signal.tp - signal.sl);
    const progressToTP = signal.type === 'long'
      ? (currentPrice - signal.entry) / (signal.tp - signal.entry)
      : (signal.entry - currentPrice) / (signal.entry - signal.tp);
    const progressToSL = signal.type === 'long'
      ? (signal.entry - currentPrice) / (signal.entry - signal.sl)
      : (currentPrice - signal.entry) / (signal.sl - signal.entry);

    // Determine if still feasible to enter
    if (progressToTP >= 0.7) {
      signal.feasible = false;
      signal.feasibleReason = 'Precio muy cerca del TP, poco recorrido restante';
    } else if (progressToSL >= 0.8) {
      signal.feasible = false;
      signal.feasibleReason = 'Precio muy cerca del SL, riesgo alto';
    } else if (entryDist > 0.005 && progressToTP > 0.4) {
      signal.feasible = false;
      signal.feasibleReason = 'Precio se alejó del entry, R:R desfavorable';
    } else {
      // Calculate current R:R if entering now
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
