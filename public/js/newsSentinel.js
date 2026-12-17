/**
 * BTCUSDT News & Daily Volatility Sentinel (Client-Side Agent)
 *
 * Continuously polls `/api/news-sentinel` (every 5 min) + falls back to local macro news
 * analysis if offline. Evaluates both DIRECT (BTC ETFs, SEC, Whale/Derivados, Stablecoins)
 * and INDIRECT (Fed/FOMC, CPI/PCE, NFP, DXY, Yields, Risk-On/Risk-Off) catalysts,
 * categorizing them into P1, P2, and P3 confluences and automatically enriching
 * live SMC/ICT and ORB signals.
 */
const NewsSentinel = (function () {
  'use strict';

  const STORAGE_KEY = 'forbes_news_sentinel_v1';
  const CONFIG_KEY = 'forbes_news_sentinel_cfg_v1';
  const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

  let currentReport = loadCachedReport();
  let config = loadConfig();
  let pollTimer = null;
  const listeners = [];

  function loadConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
      return {
        enabled: raw.enabled !== false,
        strictP1Lock: raw.strictP1Lock !== false, // Block automated entries during 3★ release window
        applyP2Catalysts: raw.applyP2Catalysts !== false,
        applyP3Sentiment: raw.applyP3Sentiment !== false
      };
    } catch (e) {
      return { enabled: true, strictP1Lock: true, applyP2Catalysts: true, applyP3Sentiment: true };
    }
  }

  function updateConfig(partial) {
    config = { ...config, ...partial };
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    } catch (e) { /* ignore */ }
    notifyListeners();
    return { ...config };
  }

  function getConfig() {
    return { ...config };
  }

  function loadCachedReport() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && raw.confluences && Date.now() - (raw.timestamp || 0) < 12 * 3600 * 1000) {
        return raw;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function saveCachedReport(rep) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rep));
    } catch (e) { /* ignore */ }
  }

  /**
   * Local fallback builder from macro calendar items when serverless endpoint is unreachable
   */
  function buildFallbackFromMacro(macroItems) {
    const nowMs = Date.now();
    const list = Array.isArray(macroItems) ? macroItems : [];
    const events = [];

    for (const ev of list) {
      const t = new Date(ev.date).getTime();
      if (!Number.isFinite(t)) continue;
      const diffMin = (t - nowMs) / 60000;
      if (diffMin < -720 || diffMin > 840) continue;

      const stars = ev.stars || (ev.impact === 'High' ? 3 : ev.impact === 'Medium' ? 2 : 1);
      let priority = 'P3';
      let effect = 'confluence_booster';
      if (stars >= 3 && diffMin >= -30 && diffMin <= 45) {
        priority = 'P1';
        effect = 'volatility_lock';
      } else if (stars >= 3 && diffMin > 45 && diffMin <= 240) {
        priority = 'P2';
        effect = 'upcoming_high_volatility';
      } else if (stars === 2 && Math.abs(diffMin) <= 180) {
        priority = 'P2';
        effect = 'moderate_macro_catalyst';
      }

      events.push({
        id: `local_${t}_${(ev.title || '').slice(0, 12)}`,
        title: ev.title,
        channel: 'indirect',
        channelLabel: 'INDIRECTO (Macro USD)',
        priority,
        effect,
        bias: 'neutral',
        volatilityScore: stars === 3 ? 88 : stars === 2 ? 55 : 28,
        stars,
        minutesFromNow: Math.round(diffMin),
        date: ev.date,
        source: ev.source || 'MacroCalendar',
        tag: stars >= 3 ? 'Macro USD Alto Impacto (3★)' : 'Macro USD Intradía',
        summary: diffMin > 0 ? `En ${Math.round(diffMin)} min` : `Hace ${Math.abs(Math.round(diffMin))} min`
      });
    }

    const p1Events = events.filter(e => e.priority === 'P1');
    const p2Events = events.filter(e => e.priority === 'P2');
    const p3Events = events.filter(e => e.priority === 'P3');
    const lockEv = p1Events.find(e => e.effect === 'volatility_lock');
    const maxVol = events.reduce((m, e) => Math.max(m, e.volatilityScore || 0), 0);

    return {
      updatedAt: new Date(nowMs).toISOString(),
      timestamp: nowMs,
      pair: 'BTCUSDT',
      dailyVolatilityIndex: maxVol,
      volatilityRegime: lockEv || maxVol >= 78 ? 'extreme' : maxVol >= 50 ? 'elevated' : 'normal',
      netBias: 'neutral',
      scores: { bullish: 0, bearish: 0 },
      counts: {
        total: events.length,
        direct: 0,
        indirect: events.length,
        p1: p1Events.length,
        p2: p2Events.length,
        p3: p3Events.length
      },
      confluences: {
        p1: {
          tier: 'P1',
          volatilityLock: !!lockEv,
          lockReason: lockEv ? `Bloqueo P1: "${lockEv.title}" (${lockEv.summary})` : null,
          dominantBias: 'neutral',
          directCount: 0,
          indirectCount: p1Events.length,
          headlines: p1Events.slice(0, 3).map(e => `[USD] ${e.title}`),
          badge: lockEv ? 'BLOQUEO VOLATILIDAD P1' : 'NOTICIAS P1 NEUTRAL'
        },
        p2: {
          tier: 'P2',
          activeDriversCount: p2Events.length,
          scoreBoost: 0,
          catalysts: p2Events.slice(0, 3).map(e => ({ tag: e.tag, channel: 'indirect', bias: 'neutral', title: e.title })),
          label: p2Events.length > 0 ? `Catalizador Macro (${p2Events[0].title})` : 'Sin catalizador P2 activo'
        },
        p3: {
          tier: 'P3',
          bullishItems: [],
          bearishItems: [],
          neutralItems: p3Events.slice(0, 2).map(e => `Macro: ${e.title}`)
        }
      },
      events
    };
  }

  async function refresh(opts = {}) {
    try {
      const url = opts.force ? '/api/news-sentinel?refresh=1' : '/api/news-sentinel';
      const resp = await fetch(url);
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.confluences) {
          currentReport = data;
          saveCachedReport(data);
          notifyListeners();
          return currentReport;
        }
      }
    } catch (err) {
      console.warn('[NewsSentinel] Live endpoint unreachable, using fallback:', err.message);
    }

    if (!currentReport && opts.macroFallback) {
      currentReport = buildFallbackFromMacro(opts.macroFallback);
      notifyListeners();
    }
    return currentReport;
  }

  function startMonitoring(getMacroFallbackFn) {
    if (pollTimer) clearInterval(pollTimer);
    refresh({ macroFallback: getMacroFallbackFn ? getMacroFallbackFn() : null });
    pollTimer = setInterval(() => {
      refresh({ macroFallback: getMacroFallbackFn ? getMacroFallbackFn() : null });
    }, POLL_INTERVAL_MS);
  }

  function onUpdate(cb) {
    if (typeof cb === 'function') listeners.push(cb);
  }

  function notifyListeners() {
    for (const cb of listeners) {
      try { cb(currentReport, config); } catch (e) { /* ignore */ }
    }
  }

  /**
   * Enriches an SMC/ICT or ORB signal with the active P1 / P2 / P3 News Sentinel confluences.
   * Returns `null` if blocked by an active P1 Volatility Lock (when strictP1Lock is enabled).
   */
  function enrichSignal(signal) {
    if (!signal || !config.enabled || !currentReport || !currentReport.confluences) {
      return signal;
    }

    const { p1, p2, p3 } = currentReport.confluences;
    const dirBias = signal.type === 'long' ? 'bullish' : 'bearish';
    const oppBias = signal.type === 'long' ? 'bearish' : 'bullish';

    // Clone cleanly so we don't mutate cached references
    const enriched = {
      ...signal,
      confluences: [...(signal.confluences || [])],
      priorityBreakdown: signal.priorityBreakdown
        ? {
            p1: {
              ...signal.priorityBreakdown.p1,
              items: [...((signal.priorityBreakdown.p1 && signal.priorityBreakdown.p1.items) || [])]
            },
            p2: {
              ...signal.priorityBreakdown.p2,
              items: [...((signal.priorityBreakdown.p2 && signal.priorityBreakdown.p2.items) || [])]
            },
            p3: {
              ...signal.priorityBreakdown.p3,
              items: [...((signal.priorityBreakdown.p3 && signal.priorityBreakdown.p3.items) || [])]
            }
          }
        : null
    };

    // 1. P1 Evaluation (Hard Volatility Lock or Macro/BTC Regime Bias)
    if (p1.volatilityLock) {
      if (config.strictP1Lock) {
        return null; // Hard gate blocks whipsaw entries during 3★ release
      }
      enriched.confluences.unshift('⚠️ [P1 News] Ventana Volatilidad 3★');
      enriched.rankScore = Math.max(0, (enriched.rankScore || 100) - 55);
      if (enriched.priorityBreakdown) {
        enriched.priorityBreakdown.p1.status = 'counter';
        enriched.priorityBreakdown.p1.summary += ` · ⚠️ ${p1.lockReason}`;
        enriched.priorityBreakdown.p1.items.push(`⚠️ ${p1.lockReason}`);
      }
    } else if (p1.dominantBias === dirBias) {
      const cleanLine = `Noticias BTC/Macro a favor (${dirBias === 'bullish' ? 'Alcista' : 'Bajista'} · Volatilidad ${currentReport.dailyVolatilityIndex}/100)`;
      const label = `[P1 News] ${cleanLine}`;
      if (!enriched.confluences.includes(label)) enriched.confluences.push(label);
      enriched.rankScore = (enriched.rankScore || 100) + 12;
      if (enriched.priorityBreakdown) {
        enriched.priorityBreakdown.p1.summary += ' + Noticias P1 a favor';
        if (!enriched.priorityBreakdown.p1.items.includes(cleanLine)) {
          enriched.priorityBreakdown.p1.items.push(cleanLine);
        }
      }
    } else if (p1.dominantBias === oppBias && p1.headlines && p1.headlines.length > 0) {
      const cleanWarn = `⚠️ Catalizador noticioso diario en contra (${p1.badge})`;
      const warnLabel = `[P1 News] ${cleanWarn}`;
      if (!enriched.confluences.includes(warnLabel)) enriched.confluences.push(warnLabel);
      enriched.rankScore = Math.max(0, (enriched.rankScore || 100) - 35);
      if (enriched.priorityBreakdown) {
        enriched.priorityBreakdown.p1.status = 'partial';
        enriched.priorityBreakdown.p1.summary += ' · ⚠️ Noticias P1 en contra';
        if (!enriched.priorityBreakdown.p1.items.includes(cleanWarn)) {
          enriched.priorityBreakdown.p1.items.push(cleanWarn);
        }
      }
    }

    // 2. P2 Evaluation (Intraday Volatility Driver / Catalyst Timing)
    if (config.applyP2Catalysts && p2 && Array.isArray(p2.catalysts)) {
      const alignedDriver = p2.catalysts.find(c => c.bias === dirBias || c.bias === 'neutral');
      if (alignedDriver) {
        const cleanP2 = `Catalizador ${alignedDriver.channel === 'direct' ? 'BTC' : 'Macro'}: ${alignedDriver.tag}`;
        const p2Tag = `[P2 News] ${cleanP2}`;
        if (!enriched.confluences.includes(p2Tag)) enriched.confluences.push(p2Tag);
        enriched.rankScore = (enriched.rankScore || 100) + (alignedDriver.bias === dirBias ? 8 : 4);
        if (enriched.priorityBreakdown) {
          enriched.priorityBreakdown.p2.score = Math.min(4, (enriched.priorityBreakdown.p2.score || 2) + 1);
          if (!enriched.priorityBreakdown.p2.label.includes(alignedDriver.tag)) {
            enriched.priorityBreakdown.p2.label += ` · ${alignedDriver.tag}`;
          }
          if (!enriched.priorityBreakdown.p2.items.includes(cleanP2)) {
            enriched.priorityBreakdown.p2.items.push(cleanP2);
          }
        }
      }
    }

    // 3. P3 Evaluation (Secondary Direct/Indirect Sentiment Boosters)
    if (config.applyP3Sentiment && p3) {
      const list = signal.type === 'long' ? (p3.bullishItems || []) : (p3.bearishItems || []);
      const picked = list.slice(0, 2);
      for (const item of picked) {
        const formatted = `[P3] ${item}`;
        if (!enriched.confluences.includes(formatted)) {
          enriched.confluences.push(formatted);
        }
        if (enriched.priorityBreakdown && !enriched.priorityBreakdown.p3.items.includes(item)) {
          enriched.priorityBreakdown.p3.items.push(item);
        }
      }
      if (picked.length > 0) {
        const bonus = Math.min(2, picked.length);
        enriched.rankScore = (enriched.rankScore || 100) + bonus;
        if (enriched.priorityBreakdown) {
          enriched.priorityBreakdown.p3.score = Math.min(4, (enriched.priorityBreakdown.p3.score || 0) + bonus);
          if (enriched.confidence === 'medium' && enriched.priorityBreakdown.p1.status === 'aligned' &&
              (enriched.priorityBreakdown.p2.score + enriched.priorityBreakdown.p3.score >= 6)) {
            enriched.confidence = 'high';
          }
        }
      }
    }

    // Enforce strict coherence between P1 status and displayed Signal Confidence badge:
    // A signal with P1 = MIXTO ('partial') can NEVER display ALTA ('high'), and P1 = CONTRA ('counter') is capped at BAJA ('low').
    if (enriched.priorityBreakdown && enriched.priorityBreakdown.p1) {
      const finalP1Status = enriched.priorityBreakdown.p1.status;
      if (finalP1Status === 'counter') {
        enriched.confidence = 'low';
      } else if (finalP1Status === 'partial' && enriched.confidence === 'high') {
        enriched.confidence = 'medium';
      }
    }

    enriched.newsSentinel = {
      volatilityIndex: currentReport.dailyVolatilityIndex,
      regime: currentReport.volatilityRegime,
      netBias: currentReport.netBias
    };

    return enriched;
  }

  function enrichSignalBatch(signals) {
    if (!Array.isArray(signals)) return [];
    const out = [];
    for (const sig of signals) {
      const res = enrichSignal(sig);
      if (res) out.push(res);
    }
    return out;
  }

  return {
    refresh,
    startMonitoring,
    onUpdate,
    getReport: () => currentReport,
    getConfig,
    updateConfig,
    enrichSignal,
    enrichSignalBatch,
    buildFallbackFromMacro
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { NewsSentinel };
}
