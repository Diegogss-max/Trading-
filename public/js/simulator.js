// Signal Tracker - Tracks active signals and their outcomes
const SignalTracker = (function () {
  'use strict';

  let activeSignals = [];
  let historySignals = [];
  let dismissedFingerprints = [];

  function makeFingerprint(signal) {
    const strat = (signal.strategy || 'SMC').toUpperCase();
    const type = signal.type || 'long';
    const tf = signal.timeframe || '15m';
    const roundedEntry = Math.round(Number(signal.entry || 0) / 15) * 15;
    return `${strat}:${type}:${tf}:${roundedEntry}`;
  }

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem('smc_signals') || '{}');
      activeSignals = data.active || [];
      historySignals = data.history || [];
      const now = Date.now();
      dismissedFingerprints = (data.dismissed || []).filter(d => now - d.ts < 4 * 3600 * 1000);
    } catch (e) { /* ignore */ }
  }

  function save() {
    const now = Date.now();
    dismissedFingerprints = dismissedFingerprints.filter(d => now - d.ts < 4 * 3600 * 1000).slice(0, 80);
    localStorage.setItem('smc_signals', JSON.stringify({
      active: activeSignals,
      history: historySignals.slice(0, 100),
      dismissed: dismissedFingerprints
    }));
  }

  function addSignal(signal) {
    const sigStrategy = signal.strategy || 'SMC';
    if (!signal.isDemo) {
      const fpKey = makeFingerprint(signal);
      const isDismissed = dismissedFingerprints.some(
        d => d.fp === fpKey && Date.now() - d.ts < 90 * 60 * 1000
      );
      if (isDismissed) return null;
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
        dismissedFingerprints.unshift({ fp: makeFingerprint(removed), ts: Date.now() });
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
