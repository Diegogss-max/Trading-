/**
 * Live Analytical Evidence & Historical Setup Playbook Engine (`BacktestLab`)
 * (Universal UMD / CommonJS + Browser Module: works in Node/Express, Vercel API, and Browser Client)
 *
 * REDESIGNED FOR ACTIONABLE LIVE ANALYSIS:
 * Instead of abstract academic hypothesis tables, this engine inspects the real 1,000-candle
 * recent history of BTC/USDT to directly answer the trader's 3 real-time analytical questions:
 *
 * 1. ANALOGOUS CONTEXT ("¿Qué suele pasar cuando el mercado está exactamente como AHORA?"):
 *    Finds historical bars matching today's exact Trend + Volume Dominance + Premium/Discount Zone
 *    + Session/Killzone, and computes the real historical Win Rate, Long vs Short edge, and Verdict.
 *
 * 2. POI & SESSION PLAYBOOK ("¿Qué gatillo y horario está pagando de verdad y cuál es trampa?"):
 *    Breaks down actual performance by Trigger (Liquidity Sweep, Order Block, FVG, BOS) and by
 *    Session (NY Open, London Open, Asia, Off-hours) in Chile time, exposing real sample trades
 *    that can be inspected directly on the chart.
 *
 * 3. LIVE FILTER CALIBRATION ("¿Qué filtro concreto mejora mis señales de hoy?"):
 *    Compares practical rule adjustments vs standard configuration in plain Spanish and applies
 *    the chosen filter directly to live P1/P2/P3 signals.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory();
  } else {
    root.BacktestLab = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LEARNED_STORAGE_KEY = 'forbes_learned_rules_v1';
  const LAB_HISTORY_KEY = 'forbes_backtest_runs_v1';

  const SIM_DEFAULTS = {
    capitalPerTrade: 20, // $20 margin reference
    leverage: 20,        // x20 ($400 notional)
    takerFee: 0.0004,    // 0.04% per side
    maxHoldBars: 36,
    cooldownBars: 3
  };

  // DST-aware formatters for accurate NY, London & Chile session attribution
  const _nyFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  const _ldnFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/London',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  const _clFmt = new Intl.DateTimeFormat('es-CL', {
    timeZone: 'America/Santiago',
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  });

  function _getZonedMinutes(fmt, unixSec) {
    const parts = fmt.formatToParts(new Date(unixSec * 1000));
    let h = 0, m = 0;
    for (const p of parts) {
      if (p.type === 'hour') h = parseInt(p.value, 10) % 24;
      if (p.type === 'minute') m = parseInt(p.value, 10);
    }
    return h * 60 + m;
  }

  function formatChileDateTime(unixSec) {
    return _clFmt.format(new Date(unixSec * 1000));
  }

  function classifySessionBucket(unixSec) {
    const d = new Date(unixSec * 1000);
    const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes();
    const nyMin = _getZonedMinutes(_nyFmt, unixSec);
    const ldnMin = _getZonedMinutes(_ldnFmt, unixSec);

    // Priority session attribution
    if (nyMin >= 9 * 60 + 30 && nyMin < 12 * 60 + 30) {
      return { id: 'ny_open', label: 'NY Open (11:30-14:30 CL)', inKillzone: true, isPrime: true };
    }
    if (ldnMin >= 8 * 60 && ldnMin < 11 * 60 + 30) {
      return { id: 'london_open', label: 'London Open (04:00-07:30 CL)', inKillzone: true, isPrime: true };
    }
    if (nyMin >= 12 * 60 + 30 && nyMin < 16 * 60) {
      return { id: 'ny_pm', label: 'NY Tarde / Cierre (14:30-18:00 CL)', inKillzone: nyMin >= 15 * 60, isPrime: false };
    }
    if (utcMin >= 0 && utcMin < 4 * 60) {
      return { id: 'asia_open', label: 'Asia Open (21:00-01:00 CL)', inKillzone: true, isPrime: false };
    }
    return { id: 'off_hours', label: 'Fuera de Killzone (Baja Liquidez)', inKillzone: false, isPrime: false };
  }

  /**
   * Default Baseline Rule Set
   */
  const BASELINE_RULES = {
    id: 'baseline',
    name: 'Modo Actual (Sin Filtros Extra)',
    shortTitle: 'Configuración Estándar',
    category: 'BASELINE',
    description: 'Opera todos los gatillos SMC (OB, FVG, Sweep, BOS) en cualquier horario con R:R ≥ 1.2.',
    params: {
      trendMode: 'swing_macro',       // 'swing_macro' | 'strict_ema200_mtf' | 'relaxed_swing'
      minVolumeDominance: 51.5,
      scheduleMode: 'all_sessions',   // 'all_sessions' | 'killzones_only' | 'ny_london_prime' | 'silver_bullet_ny'
      allowedTriggers: ['ob', 'fvg', 'sweep', 'bos_pd'],
      requirePDZone: false,
      minRR: 1.2,
      rrTargetMultiplier: 1.0,
      requireCandlePattern: false,
      minConfluenceScore: 2,
      patternBonusWeight: 1.0
    }
  };

  /**
   * Practical, plain-Spanish analytical filters (replaces confusing academic hypothesis names)
   */
  function getHypothesisCatalog() {
    return [
      { ...BASELINE_RULES },
      {
        id: 'hyp_p1_strict_trend_vol',
        name: 'Filtro Tendencia Fuerte (EMA200 + Volumen >53.5%)',
        plainWhatItDoes: 'Evita operar en rangos laterales: exige que el precio respete la EMA200 y haya dominio claro de compradores o vendedores.',
        category: 'P1',
        targetPriority: 'P1',
        rationale: 'Filtra señales falsas cuando el mercado está indeciso o sin volumen institucional real.',
        params: {
          ...BASELINE_RULES.params,
          trendMode: 'strict_ema200_mtf',
          minVolumeDominance: 53.5
        }
      },
      {
        id: 'hyp_p2_killzones_london_ny',
        name: 'Solo Horario Fuerte (Aperturas Londres y Nueva York)',
        plainWhatItDoes: 'Bloquea entradas en horas muertas y opera únicamente cuando abren Londres o Wall Street (11:30 CL).',
        category: 'P2',
        targetPriority: 'P2',
        rationale: 'Concentra las operaciones donde entra el volumen real y evita barridos lentos fuera de sesión.',
        params: {
          ...BASELINE_RULES.params,
          scheduleMode: 'ny_london_prime'
        }
      },
      {
        id: 'hyp_p2_ict_killzones_pd',
        name: 'Comprar Barato / Vender Caro (Descuento/Premium + Killzone)',
        plainWhatItDoes: 'Prohíbe comprar arriba (Premium) o vender abajo (Descuento), exigiendo además R:R mínimo de 1:1.6 en Killzones.',
        category: 'P2',
        targetPriority: 'P2',
        rationale: 'Evita perseguir el precio cuando ya se escapó; espera el retroceso a zona institucional.',
        params: {
          ...BASELINE_RULES.params,
          scheduleMode: 'killzones_only',
          requirePDZone: true,
          minRR: 1.6
        }
      },
      {
        id: 'hyp_p2_high_rr_ob_sweep',
        name: 'Solo Order Blocks y Barridos de Liquidez (R:R ≥ 1.8)',
        plainWhatItDoes: 'Descarta entradas simples por FVG/BOS y solo entra tras un barrido de liquidez (Sweep) o en un Order Block fuerte.',
        category: 'P2',
        targetPriority: 'P2',
        rationale: 'Menos operaciones, pero entrando justo donde las instituciones toman liquidez.',
        params: {
          ...BASELINE_RULES.params,
          allowedTriggers: ['ob', 'sweep'],
          minRR: 1.8,
          rrTargetMultiplier: 1.25
        }
      },
      {
        id: 'hyp_p3_candle_confirmation',
        name: 'Exigir Vela de Rechazo antes de Entrar (Pin Bar / Envolvente)',
        plainWhatItDoes: 'No entra apenas toca la zona: espera a que cierre una vela con mecha de rechazo o envolvente a favor.',
        category: 'P3',
        targetPriority: 'P3',
        rationale: 'Confirma que la zona realmente defendió el precio antes de arriesgar capital.',
        params: {
          ...BASELINE_RULES.params,
          requireCandlePattern: true,
          minConfluenceScore: 4,
          patternBonusWeight: 1.5
        }
      },
      {
        id: 'hyp_hybrid_institutional_elite',
        name: 'Modo Francotirador (EMA200 + Killzones + Zona P/D + Confirmación)',
        plainWhatItDoes: 'Combina tendencia clara, horario institucional, precio en Descuento/Premium y alta confluencia.',
        category: 'HYBRID',
        targetPriority: 'P1',
        rationale: 'Máxima selectividad para operar solo los setups A+ de mayor probabilidad.',
        params: {
          ...BASELINE_RULES.params,
          trendMode: 'strict_ema200_mtf',
          minVolumeDominance: 52.5,
          scheduleMode: 'killzones_only',
          requirePDZone: true,
          minRR: 1.5,
          minConfluenceScore: 4,
          patternBonusWeight: 1.3
        }
      }
    ];
  }

  // =========================================================================
  // CAUSAL WALK-FORWARD HISTORICAL FEATURE & SIGNAL SIMULATOR (NO LOOKAHEAD)
  // =========================================================================

  function computeEMASeries(candles, period) {
    const out = new Array(candles.length).fill(null);
    if (candles.length < period) return out;
    const k = 2 / (period + 1);
    let sum = 0;
    for (let i = 0; i < period; i++) sum += candles[i].close;
    let ema = sum / period;
    out[period - 1] = ema;
    for (let i = period; i < candles.length; i++) {
      ema = candles[i].close * k + ema * (1 - k);
      out[i] = ema;
    }
    return out;
  }

  function computeATRSeries(candles, period = 20) {
    const out = new Array(candles.length).fill(1);
    let rolling = 0;
    for (let i = 0; i < candles.length; i++) {
      const r = Math.max(candles[i].high - candles[i].low, 1e-6);
      rolling += r;
      if (i >= period) rolling -= Math.max(candles[i - period].high - candles[i - period].low, 1e-6);
      out[i] = rolling / Math.min(i + 1, period);
    }
    return out;
  }

  function checkScheduleAllowed(unixSec, scheduleMode) {
    const bucket = classifySessionBucket(unixSec);
    if (!scheduleMode || scheduleMode === 'all_sessions') {
      return { allowed: true, inKillzone: bucket.inKillzone, bucket };
    }
    const nyMin = _getZonedMinutes(_nyFmt, unixSec);
    const ldnMin = _getZonedMinutes(_ldnFmt, unixSec);

    if (scheduleMode === 'ny_london_prime') {
      return { allowed: bucket.isPrime, inKillzone: bucket.isPrime, bucket };
    }
    if (scheduleMode === 'killzones_only') {
      return { allowed: bucket.inKillzone, inKillzone: bucket.inKillzone, bucket };
    }
    if (scheduleMode === 'silver_bullet_ny') {
      const inSB = (nyMin >= 10 * 60 && nyMin <= 11 * 60) || (ldnMin >= 8 * 60 && ldnMin <= 9 * 60);
      return { allowed: inSB, inKillzone: inSB, bucket };
    }
    return { allowed: true, inKillzone: bucket.inKillzone, bucket };
  }

  function evaluateBarState(candles, idx, ema50, ema200, atr, majorSwings = null) {
    const c = candles[idx];
    const prev = candles[idx - 1];
    const avgR = atr[idx] || 1;

    const lag = 4;
    const lookStart = Math.max(lag, idx - 90);
    const swingHighs = [];
    const swingLows = [];

    for (let k = lookStart; k <= idx - lag; k++) {
      let isH = true;
      let isL = true;
      for (let j = 1; j <= lag; j++) {
        if (candles[k].high < candles[k - j].high || candles[k].high <= candles[k + j].high) isH = false;
        if (candles[k].low > candles[k - j].low || candles[k].low >= candles[k + j].low) isL = false;
        if (!isH && !isL) break;
      }
      if (isH) swingHighs.push({ index: k, price: candles[k].high });
      if (isL) swingLows.push({ index: k, price: candles[k].low });
    }

    const lastSH = swingHighs.length > 0 ? swingHighs[swingHighs.length - 1] : null;
    const prevSH = swingHighs.length > 1 ? swingHighs[swingHighs.length - 2] : null;
    const lastSL = swingLows.length > 0 ? swingLows[swingLows.length - 1] : null;
    const prevSL = swingLows.length > 1 ? swingLows[swingLows.length - 2] : null;

    let swingTrend = 'neutral';
    if (lastSH && lastSL) {
      if (c.close > lastSH.price || (prevSH && prevSL && lastSH.price > prevSH.price && lastSL.price >= prevSL.price)) {
        swingTrend = 'bullish';
      } else if (c.close < lastSL.price || (prevSH && prevSL && lastSH.price <= prevSH.price && lastSL.price < prevSL.price)) {
        swingTrend = 'bearish';
      } else if (ema50[idx] !== null) {
        swingTrend = c.close >= ema50[idx] ? 'bullish' : 'bearish';
      }
    }

    const macroEma = ema200[idx] !== null ? ema200[idx] : ema50[idx];
    const emaTrend = macroEma !== null ? (c.close > macroEma ? 'bullish' : 'bearish') : swingTrend;

    // Causal Volume Pressure over last 40 bars
    const volStart = Math.max(0, idx - 39);
    let buyVol = 0;
    let sellVol = 0;
    let totalVolSum = 0;
    for (let v = volStart; v <= idx; v++) {
      const vc = candles[v];
      const rng = vc.high - vc.low;
      totalVolSum += vc.volume || 0;
      if (rng <= 0 || !vc.volume) continue;
      const clv = (vc.close - vc.low) / rng;
      const bRatio = Math.abs(vc.close - vc.open) / rng;
      const dirB = vc.close >= vc.open ? 0.5 + 0.5 * bRatio : 0.5 - 0.5 * bRatio;
      const bShare = 0.5 * clv + 0.5 * dirB;
      const w = 0.75 + 0.5 * ((v - volStart) / Math.max(1, idx - volStart));
      buyVol += vc.volume * bShare * w;
      sellVol += vc.volume * (1 - bShare) * w;
    }
    const totPressure = buyVol + sellVol;
    const buyPct = totPressure > 0 ? (buyVol / totPressure) * 100 : 50;
    const sellPct = totPressure > 0 ? (sellVol / totPressure) * 100 : 50;
    const avgVol = (totalVolSum / Math.max(1, idx - volStart + 1)) || 1;
    const relVol = (c.volume || 0) / avgVol;
    const volBias = buyPct >= 51.5 ? 'bullish' : sellPct >= 51.5 ? 'bearish' : 'neutral';

    // Dealing Range (Premium / Discount) — strictly aligned with SMC.calculatePremiumDiscount (lookback=10, last 6 structural swings)
    let rangeHigh;
    let rangeLow;
    const confirmedMajorHighs = majorSwings
      ? majorSwings.highs.filter(h => h.confirmIdx <= idx).slice(-6)
      : [];
    const confirmedMajorLows = majorSwings
      ? majorSwings.lows.filter(l => l.confirmIdx <= idx).slice(-6)
      : [];

    if (confirmedMajorHighs.length > 0 && confirmedMajorLows.length > 0) {
      rangeHigh = Math.max(...confirmedMajorHighs.map(h => h.price));
      rangeLow = Math.min(...confirmedMajorLows.map(l => l.price));
    } else {
      const recentHighs = swingHighs.slice(-6).map(h => h.price);
      const recentLows = swingLows.slice(-6).map(l => l.price);
      rangeHigh = recentHighs.length > 0 ? Math.max(...recentHighs) : c.high + avgR * 2;
      rangeLow = recentLows.length > 0 ? Math.min(...recentLows) : c.low - avgR * 2;
    }
    const eq = (rangeHigh + rangeLow) / 2;
    const pdPosition = c.close < eq ? 'discount' : c.close > eq ? 'premium' : 'equilibrium';

    // Unmitigated Order Blocks & FVGs within last 35 bars
    let bullOB = null;
    let bearOB = null;
    let bullFVG = null;
    let bearFVG = null;

    const poiStart = Math.max(3, idx - 35);
    for (let p = idx - 2; p >= poiStart; p--) {
      const cp = candles[p];
      const next1 = candles[p + 1];
      const next2 = candles[p + 2];

      if (!bullFVG && next2.low > cp.high && (next2.low - cp.high) >= avgR * 0.28) {
        let mitigated = false;
        for (let m = p + 3; m < idx; m++) {
          if (candles[m].low < cp.high) { mitigated = true; break; }
        }
        if (!mitigated && c.low <= next2.low * 1.002 && c.close >= cp.high) {
          bullFVG = { bottom: cp.high, top: next2.low };
        }
      }

      if (!bearFVG && next2.high < cp.low && (cp.low - next2.high) >= avgR * 0.28) {
        let mitigated = false;
        for (let m = p + 3; m < idx; m++) {
          if (candles[m].high > cp.low) { mitigated = true; break; }
        }
        if (!mitigated && c.high >= next2.high * 0.998 && c.close <= cp.low) {
          bearFVG = { bottom: next2.high, top: cp.low };
        }
      }

      if (!bullOB && cp.close < cp.open && next1.close > next1.open && (next2.close - cp.low) > avgR * 1.6) {
        let broken = false;
        for (let m = p + 2; m < idx; m++) {
          if (candles[m].close < cp.low) { broken = true; break; }
        }
        if (!broken && c.low <= cp.open * 1.0025 && c.close >= cp.low) {
          bullOB = { bottom: cp.low, top: cp.open, strong: (next2.close - cp.low) > avgR * 2.6 };
        }
      }

      if (!bearOB && cp.close > cp.open && next1.close < next1.open && (cp.high - next2.close) > avgR * 1.6) {
        let broken = false;
        for (let m = p + 2; m < idx; m++) {
          if (candles[m].close > cp.high) { broken = true; break; }
        }
        if (!broken && c.high >= cp.open * 0.9975 && c.close <= cp.high) {
          bearOB = { bottom: cp.open, top: cp.high, strong: (cp.high - next2.close) > avgR * 2.6 };
        }
      }
    }

    let bullSweep = null;
    let bearSweep = null;
    if (lastSL && c.low < lastSL.price && c.close > lastSL.price && c.close > c.open) {
      bullSweep = { level: lastSL.price, extreme: c.low };
    }
    if (lastSH && c.high > lastSH.price && c.close < lastSH.price && c.close < c.open) {
      bearSweep = { level: lastSH.price, extreme: c.high };
    }

    const bullBos = lastSH && c.close > lastSH.price && prev.close <= lastSH.price && c.close > c.open;
    const bearBos = lastSL && c.close < lastSL.price && prev.close >= lastSL.price && c.close < c.open;

    const body = Math.abs(c.close - c.open);
    const rng = Math.max(c.high - c.low, 1e-6);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const upperWick = c.high - Math.max(c.open, c.close);
    const prevBody = Math.abs(prev.close - prev.open);

    const bullPin = rng > avgR * 0.45 && lowerWick >= rng * 0.52 && upperWick <= rng * 0.28;
    const bearPin = rng > avgR * 0.45 && upperWick >= rng * 0.52 && lowerWick <= rng * 0.28;
    const bullEngulf = c.close > c.open && prev.close < prev.open && c.close >= prev.open && body > prevBody * 1.05;
    const bearEngulf = c.close < c.open && prev.close > prev.open && c.close <= prev.open && body > prevBody * 1.05;
    const doubleBottom = lastSL && prevSL && Math.abs(lastSL.price - prevSL.price) <= avgR * 0.65 && c.close > lastSL.price;
    const doubleTop = lastSH && prevSH && Math.abs(lastSH.price - prevSH.price) <= avgR * 0.65 && c.close < lastSH.price;

    const bullPatternPoints = (bullPin || bullEngulf ? 2 : (c.close > c.open && lowerWick > rng * 0.42 ? 1 : 0)) + (doubleBottom ? 1 : 0);
    const bearPatternPoints = (bearPin || bearEngulf ? 2 : (c.close < c.open && upperWick > rng * 0.42 ? 1 : 0)) + (doubleTop ? 1 : 0);

    return {
      swingTrend,
      emaTrend,
      volBias,
      buyPct,
      sellPct,
      relVol,
      rangeHigh,
      rangeLow,
      pdPosition,
      bullOB,
      bearOB,
      bullFVG,
      bearFVG,
      bullSweep,
      bearSweep,
      bullBos,
      bearBos,
      bullPatternPoints,
      bearPatternPoints,
      hasBullCandleConfirm: bullPin || bullEngulf,
      hasBearCandleConfirm: bearPin || bearEngulf,
      avgR,
      swingHighs,
      swingLows
    };
  }

  const TRIGGER_LABELS = {
    sweep: 'Barrido de Liquidez (Sweep)',
    ob: 'Order Block (OB)',
    fvg: 'Fair Value Gap (FVG)',
    bos_pd: 'Ruptura Estructural (BOS en Zona)',
    liq_low: 'LIQ Low (Barrido Liquidez Inf.)',
    liq_high: 'LIQ High (Barrido Liquidez Sup.)',
    ob_bull: 'OB Bull (Order Block Alcista)',
    ob_bear: 'OB Bear (Order Block Bajista)',
    fvg_bull: 'FVG Bull (Fair Value Gap Alcista)',
    fvg_bear: 'FVG Bear (Fair Value Gap Bajista)',
    bos_bull: 'BOS ↑ (Ruptura Alcista)',
    bos_bear: 'BOS ↓ (Ruptura Bajista)'
  };

  const CHART_TAG_META = {
    liq_low:  { key: 'liq_low',  tag: 'LIQ Low',  shortDesc: 'Barrido inf. → Long',  color: '#ffd600', direction: 'long',  baseTrigger: 'sweep' },
    liq_high: { key: 'liq_high', tag: 'LIQ High', shortDesc: 'Barrido sup. → Short', color: '#ffd600', direction: 'short', baseTrigger: 'sweep' },
    ob_bull:  { key: 'ob_bull',  tag: 'OB Bull',  shortDesc: 'Compra institucional', color: '#00e676', direction: 'long',  baseTrigger: 'ob' },
    ob_bear:  { key: 'ob_bear',  tag: 'OB Bear',  shortDesc: 'Venta institucional',  color: '#ff1744', direction: 'short', baseTrigger: 'ob' },
    fvg_bull: { key: 'fvg_bull', tag: 'FVG Bull', shortDesc: 'Imbalance alcista',    color: '#ce93d8', direction: 'long',  baseTrigger: 'fvg' },
    fvg_bear: { key: 'fvg_bear', tag: 'FVG Bear', shortDesc: 'Imbalance bajista',    color: '#ffb74d', direction: 'short', baseTrigger: 'fvg' },
    bos_bull: { key: 'bos_bull', tag: 'BOS ↑',    shortDesc: 'Continuación alcista', color: '#42a5f5', direction: 'long',  baseTrigger: 'bos_pd' },
    bos_bear: { key: 'bos_bear', tag: 'BOS ↓',    shortDesc: 'Continuación bajista', color: '#42a5f5', direction: 'short', baseTrigger: 'bos_pd' }
  };

  function resolveChartTriggerKey(trigger, direction) {
    const isLong = direction === 'long';
    if (trigger === 'sweep') return isLong ? 'liq_low' : 'liq_high';
    if (trigger === 'ob') return isLong ? 'ob_bull' : 'ob_bear';
    if (trigger === 'fvg') return isLong ? 'fvg_bull' : 'fvg_bear';
    if (trigger === 'bos_pd') return isLong ? 'bos_bull' : 'bos_bear';
    return trigger;
  }

  /**
   * Precomputes bar states once per 1,000-candle series so both Playbook Diagnostics
   * and Filter Comparisons execute in <15ms without redundant work.
   */
  function precomputeMajorStructuralSwings(closed, lookback = 10) {
    const highs = [];
    const lows = [];
    if (!closed || closed.length < lookback * 2 + 1) return { highs, lows };
    for (let i = lookback; i < closed.length - lookback; i++) {
      let isHigh = true;
      let isLow = true;
      for (let j = 1; j <= lookback; j++) {
        if (closed[i].high < closed[i - j].high || closed[i].high <= closed[i + j].high) {
          isHigh = false;
        }
        if (closed[i].low > closed[i - j].low || closed[i].low >= closed[i + j].low) {
          isLow = false;
        }
        if (!isHigh && !isLow) break;
      }
      if (isHigh) highs.push({ index: i, confirmIdx: i + lookback, price: closed[i].high });
      if (isLow) lows.push({ index: i, confirmIdx: i + lookback, price: closed[i].low });
    }
    return { highs, lows };
  }

  function precomputeBarStates(closed) {
    const ema50 = computeEMASeries(closed, 50);
    const ema200 = computeEMASeries(closed, Math.min(200, Math.floor(closed.length * 0.35)));
    const atr = computeATRSeries(closed, 20);
    const majorSwings = precomputeMajorStructuralSwings(closed, 10);
    const startIdx = Math.max(65, Math.min(120, Math.floor(closed.length * 0.15)));
    const states = new Array(closed.length).fill(null);
    for (let i = startIdx; i < closed.length; i++) {
      states[i] = evaluateBarState(closed, i, ema50, ema200, atr, majorSwings);
    }
    return { states, startIdx, ema50, ema200, atr, majorSwings };
  }

  function simulateHypothesis(candles, hypothesis, simOptions = {}, precomputed = null) {
    const cfg = { ...SIM_DEFAULTS, ...simOptions };
    const p = { ...BASELINE_RULES.params, ...(hypothesis.params || {}) };

    if (!Array.isArray(candles) || candles.length < 120) {
      return {
        hypothesisId: hypothesis.id,
        name: hypothesis.name,
        plainWhatItDoes: hypothesis.plainWhatItDoes || hypothesis.rationale || '',
        category: hypothesis.category || 'CUSTOM',
        targetPriority: hypothesis.targetPriority || 'P2',
        trades: [],
        metrics: computeMetrics([], cfg)
      };
    }

    const closed = candles[candles.length - 1].closed === false ? candles.slice(0, -1) : candles;
    const cache = precomputed || precomputeBarStates(closed);
    const { states, startIdx } = cache;

    const trades = [];
    let openTrade = null;
    let lastLongExitIdx = -999;
    let lastShortExitIdx = -999;

    for (let i = startIdx; i < closed.length; i++) {
      const bar = closed[i];

      if (openTrade) {
        let exitPrice = null;
        let exitReason = null;

        if (openTrade.type === 'long') {
          const hitSL = bar.low <= openTrade.sl;
          const hitTP = bar.high >= openTrade.tp;
          if (hitSL && hitTP) {
            exitPrice = bar.open <= openTrade.entry ? openTrade.sl : openTrade.tp;
            exitReason = exitPrice === openTrade.sl ? 'sl' : 'tp';
          } else if (hitSL) {
            exitPrice = openTrade.sl;
            exitReason = 'sl';
          } else if (hitTP) {
            exitPrice = openTrade.tp;
            exitReason = 'tp';
          } else if (i - openTrade.entryIdx >= cfg.maxHoldBars) {
            exitPrice = bar.close;
            exitReason = 'time_exit';
          }
        } else {
          const hitSL = bar.high >= openTrade.sl;
          const hitTP = bar.low <= openTrade.tp;
          if (hitSL && hitTP) {
            exitPrice = bar.open >= openTrade.entry ? openTrade.sl : openTrade.tp;
            exitReason = exitPrice === openTrade.sl ? 'sl' : 'tp';
          } else if (hitSL) {
            exitPrice = openTrade.sl;
            exitReason = 'sl';
          } else if (hitTP) {
            exitPrice = openTrade.tp;
            exitReason = 'tp';
          } else if (i - openTrade.entryIdx >= cfg.maxHoldBars) {
            exitPrice = bar.close;
            exitReason = 'time_exit';
          }
        }

        if (exitPrice !== null) {
          const notional = cfg.capitalPerTrade * cfg.leverage;
          const totalFees = notional * cfg.takerFee * 2;
          const rawMovePct = openTrade.type === 'long'
            ? (exitPrice - openTrade.entry) / openTrade.entry
            : (openTrade.entry - exitPrice) / openTrade.entry;
          const grossPnl = rawMovePct * notional;
          const netPnl = grossPnl - totalFees;
          const riskDist = Math.abs(openTrade.entry - openTrade.sl);
          const plannedRiskDollars = Math.max(0.5, (riskDist / openTrade.entry) * notional);
          const rMultiple = netPnl / plannedRiskDollars;

          trades.push({
            ...openTrade,
            exitIdx: i,
            exitTime: bar.time,
            exitTimeCL: formatChileDateTime(bar.time),
            exitPrice,
            exitReason,
            movePct: Number((rawMovePct * 100).toFixed(2)),
            netPnl: Number(netPnl.toFixed(2)),
            rMultiple: Number(rMultiple.toFixed(2)),
            result: netPnl > 0 ? 'win' : 'loss'
          });

          if (openTrade.type === 'long') lastLongExitIdx = i;
          else lastShortExitIdx = i;
          openTrade = null;
        }
        continue;
      }

      const sched = checkScheduleAllowed(bar.time, p.scheduleMode);
      if (!sched.allowed) continue;

      const st = states[i];
      if (!st) continue;

      let allowLong = false;
      let allowShort = false;

      if (p.trendMode === 'strict_ema200_mtf') {
        allowLong = st.swingTrend === 'bullish' && st.emaTrend === 'bullish' && st.buyPct >= p.minVolumeDominance;
        allowShort = st.swingTrend === 'bearish' && st.emaTrend === 'bearish' && st.sellPct >= p.minVolumeDominance;
      } else if (p.trendMode === 'relaxed_swing') {
        allowLong = st.swingTrend === 'bullish' && st.buyPct >= p.minVolumeDominance;
        allowShort = st.swingTrend === 'bearish' && st.sellPct >= p.minVolumeDominance;
      } else {
        const macroOkLong = st.swingTrend === 'bullish' && (st.emaTrend === 'bullish' || st.buyPct >= p.minVolumeDominance + 1.5);
        const macroOkShort = st.swingTrend === 'bearish' && (st.emaTrend === 'bearish' || st.sellPct >= p.minVolumeDominance + 1.5);
        allowLong = macroOkLong && st.buyPct >= p.minVolumeDominance;
        allowShort = macroOkShort && st.sellPct >= p.minVolumeDominance;
      }

      if (!allowLong && !allowShort) continue;

      // Evaluate LONG
      if (allowLong && i - lastLongExitIdx >= cfg.cooldownBars) {
        if (!p.requirePDZone || st.pdPosition === 'discount') {
          if (!p.requireCandlePattern || st.hasBullCandleConfirm) {
            let trigger = null;
            let sl = null;
            let baseScore = 0;

            if (p.allowedTriggers.includes('sweep') && st.bullSweep) {
              trigger = 'sweep';
              sl = st.bullSweep.extreme - st.avgR * 0.35;
              baseScore = 2;
            } else if (p.allowedTriggers.includes('ob') && st.bullOB) {
              trigger = 'ob';
              sl = st.bullOB.bottom - Math.max((st.bullOB.top - st.bullOB.bottom) * 0.3, st.avgR * 0.3);
              baseScore = st.bullOB.strong ? 2 : 1;
            } else if (p.allowedTriggers.includes('fvg') && st.bullFVG) {
              trigger = 'fvg';
              sl = st.bullFVG.bottom - Math.max((st.bullFVG.top - st.bullFVG.bottom) * 0.45, st.avgR * 0.3);
              baseScore = 1;
            } else if (p.allowedTriggers.includes('bos_pd') && st.bullBos && st.pdPosition === 'discount') {
              trigger = 'bos_pd';
              sl = bar.low - st.avgR * 0.6;
              baseScore = 1;
            }

            if (trigger && sl < bar.close) {
              const confScore =
                baseScore +
                (st.pdPosition === 'discount' ? 2 : 0) +
                (sched.inKillzone ? 1 : 0) +
                (st.relVol >= 1.4 ? 1 : 0) +
                Math.round(st.bullPatternPoints * p.patternBonusWeight);

              if (confScore >= p.minConfluenceScore) {
                const risk = bar.close - sl;
                const rawTarget = Math.max(st.rangeHigh, bar.close + st.avgR * 2.6);
                const scaledTarget = bar.close + (rawTarget - bar.close) * p.rrTargetMultiplier;
                const rr = risk > 0 ? (scaledTarget - bar.close) / risk : 0;

                if (rr >= p.minRR && risk / bar.close <= 0.035) {
                  const chartTrigger = resolveChartTriggerKey(trigger, 'long');
                  const tagInfo = CHART_TAG_META[chartTrigger];
                  openTrade = {
                    type: 'long',
                    trigger,
                    chartTrigger,
                    chartTag: tagInfo ? tagInfo.tag : trigger,
                    triggerLabel: TRIGGER_LABELS[chartTrigger] || TRIGGER_LABELS[trigger] || trigger,
                    sessionBucket: sched.bucket.id,
                    sessionLabel: sched.bucket.label,
                    inKillzone: sched.inKillzone,
                    pdPosition: st.pdPosition,
                    swingTrend: st.swingTrend,
                    emaTrend: st.emaTrend,
                    volBias: st.volBias,
                    hasCandleConfirm: st.hasBullCandleConfirm,
                    entryIdx: i,
                    entryTime: bar.time,
                    entryTimeCL: formatChileDateTime(bar.time),
                    entry: bar.close,
                    sl,
                    tp: scaledTarget,
                    rr: Number(rr.toFixed(2)),
                    confluenceScore: confScore
                  };
                  continue;
                }
              }
            }
          }
        }
      }

      // Evaluate SHORT
      if (allowShort && i - lastShortExitIdx >= cfg.cooldownBars) {
        if (!p.requirePDZone || st.pdPosition === 'premium') {
          if (!p.requireCandlePattern || st.hasBearCandleConfirm) {
            let trigger = null;
            let sl = null;
            let baseScore = 0;

            if (p.allowedTriggers.includes('sweep') && st.bearSweep) {
              trigger = 'sweep';
              sl = st.bearSweep.extreme + st.avgR * 0.35;
              baseScore = 2;
            } else if (p.allowedTriggers.includes('ob') && st.bearOB) {
              trigger = 'ob';
              sl = st.bearOB.top + Math.max((st.bearOB.top - st.bearOB.bottom) * 0.3, st.avgR * 0.3);
              baseScore = st.bearOB.strong ? 2 : 1;
            } else if (p.allowedTriggers.includes('fvg') && st.bearFVG) {
              trigger = 'fvg';
              sl = st.bearFVG.top + Math.max((st.bearFVG.top - st.bearFVG.bottom) * 0.45, st.avgR * 0.3);
              baseScore = 1;
            } else if (p.allowedTriggers.includes('bos_pd') && st.bearBos && st.pdPosition === 'premium') {
              trigger = 'bos_pd';
              sl = bar.high + st.avgR * 0.6;
              baseScore = 1;
            }

            if (trigger && sl > bar.close) {
              const confScore =
                baseScore +
                (st.pdPosition === 'premium' ? 2 : 0) +
                (sched.inKillzone ? 1 : 0) +
                (st.relVol >= 1.4 ? 1 : 0) +
                Math.round(st.bearPatternPoints * p.patternBonusWeight);

              if (confScore >= p.minConfluenceScore) {
                const risk = sl - bar.close;
                const rawTarget = Math.min(st.rangeLow, bar.close - st.avgR * 2.6);
                const scaledTarget = bar.close - (bar.close - rawTarget) * p.rrTargetMultiplier;
                const rr = risk > 0 ? (bar.close - scaledTarget) / risk : 0;

                if (rr >= p.minRR && risk / bar.close <= 0.035) {
                  const chartTrigger = resolveChartTriggerKey(trigger, 'short');
                  const tagInfo = CHART_TAG_META[chartTrigger];
                  openTrade = {
                    type: 'short',
                    trigger,
                    chartTrigger,
                    chartTag: tagInfo ? tagInfo.tag : trigger,
                    triggerLabel: TRIGGER_LABELS[chartTrigger] || TRIGGER_LABELS[trigger] || trigger,
                    sessionBucket: sched.bucket.id,
                    sessionLabel: sched.bucket.label,
                    inKillzone: sched.inKillzone,
                    pdPosition: st.pdPosition,
                    swingTrend: st.swingTrend,
                    emaTrend: st.emaTrend,
                    volBias: st.volBias,
                    hasCandleConfirm: st.hasBearCandleConfirm,
                    entryIdx: i,
                    entryTime: bar.time,
                    entryTimeCL: formatChileDateTime(bar.time),
                    entry: bar.close,
                    sl,
                    tp: scaledTarget,
                    rr: Number(rr.toFixed(2)),
                    confluenceScore: confScore
                  };
                }
              }
            }
          }
        }
      }
    }

    return {
      hypothesisId: hypothesis.id,
      name: hypothesis.name,
      plainWhatItDoes: hypothesis.plainWhatItDoes || hypothesis.rationale || hypothesis.description || '',
      category: hypothesis.category || 'CUSTOM',
      targetPriority: hypothesis.targetPriority || hypothesis.category || 'P2',
      rationale: hypothesis.rationale || hypothesis.description || '',
      params: p,
      trades,
      metrics: computeMetrics(trades, cfg)
    };
  }

  function computeMetrics(trades, cfg = SIM_DEFAULTS) {
    const total = trades.length;
    if (total === 0) {
      return {
        totalTrades: 0,
        wins: 0,
        losses: 0,
        winRate: 0,
        netPnl: 0,
        grossProfit: 0,
        grossLoss: 0,
        profitFactor: 0,
        expectancyUsd: 0,
        expectancyR: 0,
        maxDrawdownUsd: 0,
        maxDrawdownPct: 0,
        recoveryFactor: 0,
        avgRR: 0,
        edgeScore: 0
      };
    }

    const wins = trades.filter(t => t.netPnl > 0);
    const losses = trades.filter(t => t.netPnl <= 0);
    const winRate = (wins.length / total) * 100;

    const grossProfit = wins.reduce((s, t) => s + t.netPnl, 0);
    const grossLoss = losses.reduce((s, t) => s + Math.abs(t.netPnl), 0);
    const netPnl = grossProfit - grossLoss;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 9.99 : 0);

    const expectancyUsd = netPnl / total;
    const expectancyR = trades.reduce((s, t) => s + (t.rMultiple || 0), 0) / total;
    const avgRR = trades.reduce((s, t) => s + (t.rr || 0), 0) / total;

    const baseEquity = cfg.capitalPerTrade * 10;
    let equity = baseEquity;
    let peak = baseEquity;
    let maxDDUsd = 0;
    let maxDDPct = 0;

    for (const t of trades) {
      equity += t.netPnl;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
      if (dd > maxDDUsd) maxDDUsd = dd;
      if (ddPct > maxDDPct) maxDDPct = ddPct;
    }

    const recoveryFactor = maxDDUsd > 0 ? netPnl / maxDDUsd : (netPnl > 0 ? 5.0 : 0);
    const sampleConfidence = Math.min(1.0, total / 8);
    const rawEdge =
      (Math.min(4.0, profitFactor) * 22) +
      (expectancyR * 35) +
      (winRate * 0.35) -
      (maxDDPct * 0.9);
    const edgeScore = Number((rawEdge * sampleConfidence).toFixed(1));

    return {
      totalTrades: total,
      wins: wins.length,
      losses: losses.length,
      winRate: Number(winRate.toFixed(1)),
      netPnl: Number(netPnl.toFixed(2)),
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      profitFactor: Number(profitFactor.toFixed(2)),
      expectancyUsd: Number(expectancyUsd.toFixed(2)),
      expectancyR: Number(expectancyR.toFixed(2)),
      maxDrawdownUsd: Number(maxDDUsd.toFixed(2)),
      maxDrawdownPct: Number(maxDDPct.toFixed(1)),
      recoveryFactor: Number(recoveryFactor.toFixed(2)),
      avgRR: Number(avgRR.toFixed(2)),
      edgeScore
    };
  }

  // =========================================================================
  // REAL-TIME MARKET DIAGNOSTIC & HISTORICAL EVIDENCE ENGINE
  // =========================================================================

  /**
   * Builds live, human-readable analytical intelligence from the 1,000-candle history:
   * 1. Current Market Fingerprint & Historical Analogues ("¿Qué pasó las últimas veces que BTC estuvo igual que ahora?")
   * 2. POI Trigger Effectiveness Ranking (Sweep vs OB vs FVG vs BOS)
   * 3. Session / Killzone Edge Ranking (NY Open vs London vs Asia vs Off-hours)
   * 4. Direction Bias (LONG vs SHORT recent hit rate)
   * 5. Clear Actionable Checklist for the Trader right now
   */
  /**
   * Scans unmitigated active levels on the chart (from live SMC context or causal bar history)
   * relative to live currentPrice so we know in real-time which chart label (OB Bull, OB Bear,
   * FVG Bull, FVG Bear, LIQ High, LIQ Low, BOS) is directly ahead / active right now.
   */
  function evaluateAheadLevels(currentPrice, liveLevels, closed, cache) {
    if (!currentPrice || currentPrice <= 0) {
      return { nearest: null, nearestAbove: null, nearestBelow: null, activeZone: null, byKey: {}, all: [] };
    }

    const candidates = [];

    const pushCandidate = (key, top, bottom, refPrice, sourceTf = null) => {
      const meta = CHART_TAG_META[key];
      if (!meta) return;
      const hi = Math.max(top, bottom);
      const lo = Math.min(top, bottom);
      let dist = 0;
      let side = 'inside';
      if (currentPrice > hi) {
        dist = currentPrice - hi;
        side = 'below'; // level is below current price (ahead if price drops)
      } else if (currentPrice < lo) {
        dist = lo - currentPrice;
        side = 'above'; // level is above current price (ahead if price rises)
      } else {
        dist = 0;
        side = 'inside';
      }
      const distPct = Number(((dist / currentPrice) * 100).toFixed(2));
      candidates.push({
        key,
        tag: sourceTf ? `${meta.tag} (${sourceTf.toUpperCase()})` : meta.tag,
        baseTag: meta.tag,
        sourceTf,
        color: meta.color,
        direction: meta.direction,
        price: refPrice || (side === 'below' ? hi : side === 'above' ? lo : (hi + lo) / 2),
        top: hi,
        bottom: lo,
        dist,
        distPct,
        side
      });
    };

    if (liveLevels && (liveLevels.obs || liveLevels.fvgs || liveLevels.liquidity || liveLevels.structure || liveLevels.macroZones)) {
      const recentCandles = Array.isArray(liveLevels.recentCandles) ? liveLevels.recentCandles : [];
      const isZoneMitigatedOrBrokenAfter = (kind, key, top, bottom, sinceTime) => {
        const hi = Math.max(top, bottom);
        const lo = Math.min(top, bottom);
        const ce = (hi + lo) / 2;
        if (kind === 'fvg') {
          if (key === 'fvg_bear' && currentPrice >= ce) return true;
          if (key === 'fvg_bull' && currentPrice <= ce) return true;
        } else if (kind === 'liq') {
          if (key === 'liq_high' && currentPrice > hi) return true;
          if (key === 'liq_low' && currentPrice < lo) return true;
        } else if (kind === 'ob') {
          if (key === 'ob_bear' && currentPrice > hi) return true;
          if (key === 'ob_bull' && currentPrice < lo) return true;
        }
        if (recentCandles.length > 0 && sinceTime) {
          for (let i = recentCandles.length - 1; i >= 0; i--) {
            const rc = recentCandles[i];
            if (rc.time <= sinceTime) break;
            if (kind === 'fvg') {
              if (key === 'fvg_bear' && rc.high >= ce) return true;
              if (key === 'fvg_bull' && rc.low <= ce) return true;
            } else if (kind === 'liq') {
              if (key === 'liq_high' && rc.high > hi) return true;
              if (key === 'liq_low' && rc.low < lo) return true;
            } else if (kind === 'ob') {
              if (key === 'ob_bear' && rc.close > hi && rc.closed !== false) return true;
              if (key === 'ob_bull' && rc.close < lo && rc.closed !== false) return true;
            }
          }
        }
        return false;
      };

      for (const ob of (liveLevels.obs || []).slice(-8)) {
        const key = ob.type === 'ob_bullish' ? 'ob_bull' : 'ob_bear';
        if (isZoneMitigatedOrBrokenAfter('ob', key, ob.top, ob.bottom, ob.startTime)) continue;
        pushCandidate(key, ob.top, ob.bottom);
      }
      for (const fvg of (liveLevels.fvgs || []).slice(-8)) {
        const key = fvg.type === 'fvg_bullish' ? 'fvg_bull' : 'fvg_bear';
        if (isZoneMitigatedOrBrokenAfter('fvg', key, fvg.top, fvg.bottom, fvg.endTime || fvg.startTime)) continue;
        pushCandidate(key, fvg.top, fvg.bottom);
      }
      for (const liq of (liveLevels.liquidity || []).slice(-10)) {
        const isHigh = liq.type && liq.type.includes('high');
        const key = isHigh ? 'liq_high' : 'liq_low';
        if (isZoneMitigatedOrBrokenAfter('liq', key, liq.price, liq.price, liq.time)) continue;
        pushCandidate(key, liq.price, liq.price, liq.price);
      }
      // Inject deep Multi-Year Historical Macro Zones (1W / 1D / 4H) ONLY after filtering out any macro zones
      // already mitigated or swept by recent intraday candles before the 4H/1D bar closes!
      for (const mz of (liveLevels.macroZones || [])) {
        if (mz && mz.key) {
          if (isZoneMitigatedOrBrokenAfter(mz.kind || 'fvg', mz.key, mz.top, mz.bottom, mz.time)) continue;
          pushCandidate(mz.key, mz.top, mz.bottom, mz.price, mz.tf);
        }
      }
      const st = liveLevels.structure;
      if (st) {
        const shs = st.swingHighs || [];
        const sls = st.swingLows || [];
        if (shs.length > 0) {
          const lastSH = shs[shs.length - 1];
          if (lastSH.price >= currentPrice * 0.997) {
            pushCandidate('bos_bull', lastSH.price, lastSH.price, lastSH.price);
          }
        }
        if (sls.length > 0) {
          const lastSL = sls[sls.length - 1];
          if (lastSL.price <= currentPrice * 1.003) {
            pushCandidate('bos_bear', lastSL.price, lastSL.price, lastSL.price);
          }
        }
      }
    } else if (closed && closed.length > 40 && cache) {
      // Fallback causal scan on closed candles (e.g. server-side or before liveLevels passed)
      const idx = closed.length - 1;
      const st = cache.states[idx];
      const avgR = (cache.atr && cache.atr[idx]) || 1;
      const poiStart = Math.max(3, idx - 50);
      for (let p = idx - 2; p >= poiStart; p--) {
        const cp = closed[p];
        const next1 = closed[p + 1];
        const next2 = closed[p + 2];
        if (next2.low > cp.high && (next2.low - cp.high) >= avgR * 0.28) {
          let mit = false;
          for (let m = p + 3; m <= idx; m++) { if (closed[m].low < cp.high) { mit = true; break; } }
          if (!mit) pushCandidate('fvg_bull', next2.low, cp.high);
        }
        if (next2.high < cp.low && (cp.low - next2.high) >= avgR * 0.28) {
          let mit = false;
          for (let m = p + 3; m <= idx; m++) { if (closed[m].high > cp.low) { mit = true; break; } }
          if (!mit) pushCandidate('fvg_bear', cp.low, next2.high);
        }
        if (cp.close < cp.open && next1.close > next1.open && (next2.close - cp.low) > avgR * 1.5) {
          let brk = false;
          for (let m = p + 2; m <= idx; m++) { if (closed[m].close < cp.low) { brk = true; break; } }
          if (!brk) pushCandidate('ob_bull', cp.open, cp.low);
        }
        if (cp.close > cp.open && next1.close < next1.open && (cp.high - next2.close) > avgR * 1.5) {
          let brk = false;
          for (let m = p + 2; m <= idx; m++) { if (closed[m].close > cp.high) { brk = true; break; } }
          if (!brk) pushCandidate('ob_bear', cp.high, cp.open);
        }
      }
      if (st) {
        for (const sh of (st.swingHighs || []).slice(-4)) {
          if (sh.price > currentPrice) pushCandidate('liq_high', sh.price, sh.price, sh.price);
        }
        for (const sl of (st.swingLows || []).slice(-4)) {
          if (sl.price < currentPrice) pushCandidate('liq_low', sl.price, sl.price, sl.price);
        }
      }
    }

    candidates.sort((a, b) => a.dist - b.dist);

    const byKey = {};
    for (const c of candidates) {
      const existing = byKey[c.key];
      if (!existing) {
        byKey[c.key] = c;
      } else {
        // Prefer same-timeframe chart levels over distant Macro HTF fallback zones unless the Macro zone is actually closer
        const existingIsLocal = !existing.sourceTf;
        const candIsLocal = !c.sourceTf;
        if (candIsLocal && !existingIsLocal) {
          byKey[c.key] = c;
        } else if (candIsLocal === existingIsLocal && c.dist < existing.dist) {
          byKey[c.key] = c;
        }
      }
    }

    const activeZone = candidates.find(c => c.side === 'inside') || null;
    const nearestAbove = candidates.find(c => c.side === 'above') || null;
    const nearestBelow = candidates.find(c => c.side === 'below') || null;
    const nearest = activeZone || candidates[0] || null;

    return {
      currentPrice,
      activeZone,
      nearest,
      nearestAbove,
      nearestBelow,
      byKey,
      all: candidates.slice(0, 10)
    };
  }

  function getHorizonConfigForTf(timeframe) {
    switch (timeframe) {
      case '1m': return { bars: 30, label: '30m' };
      case '5m': return { bars: 18, label: '1.5h' };
      case '1h': return { bars: 12, label: '12h' };
      case '4h': return { bars: 12, label: '48h' };
      case '1d': return { bars: 7, label: '7d' };
      case '15m':
      default:   return { bars: 16, label: '4h' };
    }
  }

  /**
   * Builds an empirical forward-excursion distribution (upMovesPct / downMovesPct) from the last 1,000 candles
   * conditioned on bars matching the current market regime (Trend + P/D Zone + Volume Bias), with graceful fallback
   * to broader same-trend bars if exact matches are scarce, so reach probabilities are 100% data-driven.
   */
  function buildEmpiricalExcursionModel(closed, cache, nowState, timeframe) {
    const hCfg = getHorizonConfigForTf(timeframe);
    const horizon = hCfg.bars;
    const exactUp = [];
    const exactDn = [];
    const trendUp = [];
    const trendDn = [];
    const allUp = [];
    const allDn = [];

    if (closed && cache && cache.states && closed.length > horizon + 20) {
      const start = Math.max(20, cache.startIdx || 20);
      for (let i = start; i < closed.length - horizon; i++) {
        const st = cache.states[i];
        if (!st) continue;
        const entryP = closed[i].close;
        if (!entryP || entryP <= 0) continue;

        let maxUp = 0;
        let maxDn = 0;
        for (let f = 1; f <= horizon; f++) {
          const upPct = ((closed[i + f].high - entryP) / entryP) * 100;
          const dnPct = ((entryP - closed[i + f].low) / entryP) * 100;
          if (upPct > maxUp) maxUp = upPct;
          if (dnPct > maxDn) maxDn = dnPct;
        }

        allUp.push(maxUp);
        allDn.push(maxDn);

        if (nowState && st.swingTrend === nowState.swingTrend) {
          trendUp.push(maxUp);
          trendDn.push(maxDn);
          if (st.pdPosition === nowState.pdPosition && st.volBias === nowState.volBias) {
            exactUp.push(maxUp);
            exactDn.push(maxDn);
          }
        }
      }
    }

    // Prefer exact regime sample if >= 24 observations; otherwise blend/fallback to same-trend or full sample
    const useExact = exactUp.length >= 24;
    const useTrend = !useExact && trendUp.length >= 24;
    const upSamples = useExact ? exactUp : (useTrend ? trendUp : allUp);
    const dnSamples = useExact ? exactDn : (useTrend ? trendDn : allDn);

    return {
      timeframe: timeframe || '15m',
      horizonBars: horizon,
      horizonLabel: hCfg.label,
      sampleSize: upSamples.length,
      scope: useExact ? 'exact_regime' : (useTrend ? 'same_trend' : 'general'),
      upSamples,
      dnSamples
    };
  }

  function estimateReachProbability(item, excursionModel) {
    if (!item) return null;
    if (item.side === 'inside' || item.distPct <= 0.02) return 100;
    if (!excursionModel || !Array.isArray(excursionModel.upSamples) || excursionModel.upSamples.length === 0) {
      return null;
    }

    const samples = item.side === 'above' ? excursionModel.upSamples : excursionModel.dnSamples;
    const n = samples.length;
    if (n === 0) return null;

    let hits = 0;
    for (let i = 0; i < n; i++) {
      if (samples[i] >= item.distPct) hits++;
    }

    // Empirical frequency with Laplace smoothing (hits + 0.5) / (n + 1), bounded to [3%, 96%] outside active zone
    const rawPct = Math.round(((hits + 0.5) / (n + 1)) * 100);
    return Math.max(3, Math.min(96, rawPct));
  }

  function attachReachProbabilities(radar, excursionModel) {
    if (!radar || !excursionModel) return radar;
    const enrich = (item) => {
      if (!item) return;
      item.reachProbPct = estimateReachProbability(item, excursionModel);
      item.reachHorizonLabel = excursionModel.horizonLabel;
      item.reachSampleSize = excursionModel.sampleSize;
    };
    enrich(radar.activeZone);
    enrich(radar.nearest);
    enrich(radar.nearestAbove);
    enrich(radar.nearestBelow);
    if (Array.isArray(radar.all)) radar.all.forEach(enrich);
    if (radar.byKey) Object.values(radar.byKey).forEach(enrich);
    return radar;
  }
  function buildLiveMarketEvidence(closed, cache, allDiscoveryTrades, timeframe, liveOptions = {}) {
    if (!closed || closed.length < 120 || !cache || !cache.states) return null;

    const lastIdx = closed.length - 1;
    const lastBar = closed[lastIdx];
    const currentPrice = Number(liveOptions.currentPrice) > 0 ? Number(liveOptions.currentPrice) : lastBar.close;
    const rawNowState = cache.states[lastIdx] || evaluateBarState(closed, lastIdx, cache.ema50, cache.ema200, cache.atr, cache.majorSwings);
    const lvls = liveOptions.liveLevels || null;

    // Synchronize live fingerprint 100% with the exact SMC Dealing Range (Equilibrium / Premium / Discount),
    // Structure Trend, and Volume Pressure currently drawn on the chart so there is NEVER a contradiction!
    const nowState = { ...rawNowState };
    if (lvls) {
      if (lvls.pd && typeof lvls.pd.equilibrium === 'number') {
        nowState.rangeHigh = lvls.pd.rangeHigh;
        nowState.rangeLow = lvls.pd.rangeLow;
        nowState.equilibrium = lvls.pd.equilibrium;
        nowState.pdPosition = currentPrice > lvls.pd.equilibrium
          ? 'premium'
          : currentPrice < lvls.pd.equilibrium
          ? 'discount'
          : 'equilibrium';
      } else if (typeof nowState.rangeHigh === 'number' && typeof nowState.rangeLow === 'number') {
        const eq = (nowState.rangeHigh + nowState.rangeLow) / 2;
        nowState.equilibrium = eq;
        nowState.pdPosition = currentPrice > eq ? 'premium' : currentPrice < eq ? 'discount' : 'equilibrium';
      }

      if (lvls.structure) {
        if (lvls.structure.trend) {
          nowState.swingTrend = lvls.structure.trend;
        }
        if (typeof lvls.structure.ema200 === 'number') {
          nowState.emaTrend = currentPrice >= lvls.structure.ema200 ? 'bullish' : 'bearish';
        }
      }

      if (lvls.volume && lvls.volume.pressure) {
        const bp = parseFloat(lvls.volume.pressure.buyPercent);
        const sp = parseFloat(lvls.volume.pressure.sellPercent);
        if (!isNaN(bp)) nowState.buyPct = bp;
        if (!isNaN(sp)) nowState.sellPct = sp;
        nowState.volBias = lvls.volume.pressure.bias || (nowState.buyPct >= 51.5 ? 'bullish' : nowState.sellPct >= 51.5 ? 'bearish' : 'neutral');
      }
    }

    const nowSession = classifySessionBucket(lastBar.time);
    const excursionModel = buildEmpiricalExcursionModel(closed, cache, nowState, timeframe);
    const aheadRadar = attachReachProbabilities(
      evaluateAheadLevels(currentPrice, lvls, closed, cache),
      excursionModel
    );

    // 1. Current Market Fingerprint
    const trendTxt = nowState.swingTrend === 'bullish' ? 'Alcista' : nowState.swingTrend === 'bearish' ? 'Bajista' : 'Lateral';
    const emaTxt = nowState.emaTrend === 'bullish' ? 'Sobre EMA200' : 'Bajo EMA200';
    const volTxt = nowState.volBias === 'bullish'
      ? `Comprador (${nowState.buyPct.toFixed(1)}%)`
      : nowState.volBias === 'bearish'
      ? `Vendedor (${nowState.sellPct.toFixed(1)}%)`
      : `Equilibrado (${nowState.buyPct.toFixed(0)}% / ${nowState.sellPct.toFixed(0)}%)`;
    const pdTxt = nowState.pdPosition === 'discount'
      ? 'Descuento (Zona Barata)'
      : nowState.pdPosition === 'premium'
      ? 'Premium (Zona Cara)'
      : 'Equilibrio (50%)';

    // 2. Find Historical Analogous Trades matching Current Regime (Trend + P/D or Trend + Vol)
    const exactAnalogues = allDiscoveryTrades.filter(t =>
      t.swingTrend === nowState.swingTrend &&
      t.pdPosition === nowState.pdPosition &&
      t.volBias === nowState.volBias
    );
    const broadAnalogues = allDiscoveryTrades.filter(t =>
      t.swingTrend === nowState.swingTrend &&
      (t.pdPosition === nowState.pdPosition || t.volBias === nowState.volBias)
    );
    const analogues = exactAnalogues.length >= 4 ? exactAnalogues : (broadAnalogues.length >= 3 ? broadAnalogues : allDiscoveryTrades);
    const analogueScopeLabel = exactAnalogues.length >= 4
      ? `Condición idéntica (${trendTxt} + ${pdTxt.split(' ')[0]} + Vol. ${nowState.volBias === 'bullish' ? 'Comprador' : nowState.volBias === 'bearish' ? 'Vendedor' : 'Mixto'})`
      : broadAnalogues.length >= 3
      ? `Condición similar (Tendencia ${trendTxt} + Zona/Flujo actual)`
      : `Muestra general reciente en ${timeframe}`;

    const analogueMetrics = computeMetrics(analogues);
    const longTrades = allDiscoveryTrades.filter(t => t.type === 'long');
    const shortTrades = allDiscoveryTrades.filter(t => t.type === 'short');
    const longStats = computeMetrics(longTrades);
    const shortStats = computeMetrics(shortTrades);

    // 3. Forward 12-bar Directional Outcome on ALL historical bars with identical fingerprint
    const forwardHorizon = 12;
    let matchingBars = 0;
    let bullishFollowCount = 0;
    let bearishFollowCount = 0;
    let avgFavMovePct = 0;

    for (let i = cache.startIdx; i < closed.length - forwardHorizon; i += 2) {
      const st = cache.states[i];
      if (!st) continue;
      if (st.swingTrend === nowState.swingTrend && st.pdPosition === nowState.pdPosition && st.volBias === nowState.volBias) {
        matchingBars++;
        let maxUp = 0;
        let maxDn = 0;
        const entryP = closed[i].close;
        for (let f = 1; f <= forwardHorizon; f++) {
          maxUp = Math.max(maxUp, (closed[i + f].high - entryP) / entryP);
          maxDn = Math.max(maxDn, (entryP - closed[i + f].low) / entryP);
        }
        if (maxUp > maxDn * 1.15) bullishFollowCount++;
        else if (maxDn > maxUp * 1.15) bearishFollowCount++;
        avgFavMovePct += Math.max(maxUp, maxDn) * 100;
      }
    }
    const bullFollowPct = matchingBars > 0 ? Math.round((bullishFollowCount / matchingBars) * 100) : 50;
    const bearFollowPct = matchingBars > 0 ? Math.round((bearishFollowCount / matchingBars) * 100) : 50;
    const meanExcursionPct = matchingBars > 0 ? Number((avgFavMovePct / matchingBars).toFixed(2)) : 0;

    // 4. POI Trigger Playbook Breakdown using exact Chart Tag Labels:
    //    LIQ High, LIQ Low, OB Bull, OB Bear, FVG Bull, FVG Bear, BOS ↑, BOS ↓
    const chartTriggerKeys = ['liq_low', 'liq_high', 'ob_bull', 'ob_bear', 'fvg_bull', 'fvg_bear', 'bos_bull', 'bos_bear'];
    const nearestKey = aheadRadar.nearest ? aheadRadar.nearest.key : null;
    const nearestAboveKey = aheadRadar.nearestAbove ? aheadRadar.nearestAbove.key : null;
    const nearestBelowKey = aheadRadar.nearestBelow ? aheadRadar.nearestBelow.key : null;

    const triggerBreakdown = chartTriggerKeys.map(key => {
      const meta = CHART_TAG_META[key];
      const subset = allDiscoveryTrades.filter(t => (t.chartTrigger || resolveChartTriggerKey(t.trigger, t.type)) === key);
      const m = computeMetrics(subset);
      const liveLevel = aheadRadar.byKey[key] || null;
      const isPrimaryAhead = nearestKey === key || (liveLevel && liveLevel.side === 'inside');
      const isImmediateAhead = isPrimaryAhead || nearestAboveKey === key || nearestBelowKey === key;

      return {
        id: key,
        tag: meta.tag,
        shortDesc: meta.shortDesc,
        color: meta.color,
        direction: meta.direction,
        label: TRIGGER_LABELS[key] || meta.tag,
        trades: m.totalTrades,
        wins: m.wins,
        losses: m.losses,
        winRate: m.winRate,
        avgR: m.expectancyR,
        profitFactor: m.profitFactor,
        liveLevel,
        isPrimaryAhead: !!isPrimaryAhead,
        isImmediateAhead: !!isImmediateAhead,
        status: m.totalTrades < 2 ? 'low_sample' : (m.winRate >= 54 || m.expectancyR >= 0.25) ? 'strong' : m.expectancyR > 0 ? 'moderate' : 'weak'
      };
    }).sort((a, b) => {
      // Pin currently active / directly ahead levels at the top so the list updates dynamically in real-time!
      if (a.isPrimaryAhead !== b.isPrimaryAhead) return a.isPrimaryAhead ? -1 : 1;
      if (a.isImmediateAhead !== b.isImmediateAhead) return a.isImmediateAhead ? -1 : 1;
      const aDist = a.liveLevel ? a.liveLevel.distPct : 999;
      const bDist = b.liveLevel ? b.liveLevel.distPct : 999;
      if (a.liveLevel && !b.liveLevel) return -1;
      if (!a.liveLevel && b.liveLevel) return 1;
      if (Math.abs(aDist - bDist) < 0.25) {
        return (b.avgR - a.avgR) || (b.winRate - a.winRate);
      }
      return (b.avgR - a.avgR) || (b.winRate - a.winRate);
    });

    // 5. Session / Horario Breakdown
    const sessionDefs = [
      { id: 'ny_open', label: 'NY Open (11:30–14:30 CL)' },
      { id: 'london_open', label: 'London Open (04:00–07:30 CL)' },
      { id: 'ny_pm', label: 'NY Tarde / Close (14:30–18:00 CL)' },
      { id: 'asia_open', label: 'Asia Open (21:00–01:00 CL)' },
      { id: 'off_hours', label: 'Horas Muertas (Fuera de Killzone)' }
    ];
    const sessionBreakdown = sessionDefs.map(sd => {
      const subset = allDiscoveryTrades.filter(t => t.sessionBucket === sd.id);
      const m = computeMetrics(subset);
      return {
        id: sd.id,
        label: sd.label,
        isCurrent: nowSession.id === sd.id,
        trades: m.totalTrades,
        wins: m.wins,
        winRate: m.winRate,
        avgR: m.expectancyR,
        profitFactor: m.profitFactor,
        status: m.totalTrades < 2 ? 'low_sample' : (m.winRate >= 54 || m.expectancyR >= 0.25) ? 'strong' : m.expectancyR > 0 ? 'moderate' : 'weak'
      };
    });

    // 6. Plain-Language Analytical Verdict & Concrete Action Checklist for Right Now
    const bestTrigger = triggerBreakdown.find(t => t.trades >= 2 && t.avgR > 0) || triggerBreakdown[0];
    const worstTrigger = [...triggerBreakdown].reverse().find(t => t.trades >= 3 && t.avgR < 0);
    const currentSessStats = sessionBreakdown.find(s => s.isCurrent);

    let posture = 'WAIT'; // 'FAVORABLE_LONG' | 'FAVORABLE_SHORT' | 'CAUTION' | 'WAIT'
    let headline = '';
    let summary = '';
    const actionBullets = [];

    const alignedLongNow = nowState.swingTrend === 'bullish' && nowState.volBias === 'bullish';
    const alignedShortNow = nowState.swingTrend === 'bearish' && nowState.volBias === 'bearish';
    const counterZoneLong = alignedLongNow && nowState.pdPosition === 'premium';
    const counterZoneShort = alignedShortNow && nowState.pdPosition === 'discount';

    if (counterZoneLong) {
      posture = 'CAUTION';
      headline = '⚠️ Alcista pero en Zona Cara (Premium) — Esperar Retroceso';
      summary = `La tendencia y el volumen en ${timeframe} son alcistas, pero el precio actual está arriba del equilibrio (Premium). En las últimas 1.000 velas, perseguir compras arriba reduce la tasa de acierto.`;
      actionBullets.push('No entrar LONG a mercado en el techo actual; esperar retroceso hacia Equilibrio/Descuento o retest de OB/FVG.');
    } else if (counterZoneShort) {
      posture = 'CAUTION';
      headline = '⚠️ Bajista pero en Zona Barata (Descuento) — No Vender el Piso';
      summary = `El flujo en ${timeframe} es bajista, pero el precio ya cayó a zona de Descuento. Históricamente aquí ocurren rebotes de toma de liquidez antes de seguir cayendo.`;
      actionBullets.push('Evitar abrir SHORT en el mínimo; esperar rebote a zona Premium o FVG/OB superior.');
    } else if (alignedLongNow && analogueMetrics.expectancyR >= 0) {
      const fmtR = `${analogueMetrics.expectancyR >= 0 ? '+' : ''}${analogueMetrics.expectancyR}R`;
      posture = 'FAVORABLE_LONG';
      headline = `🟢 Escenario Favorable para LONG (${analogueMetrics.winRate}% acierto histórico)`;
      summary = `En situaciones similares de las últimas 1.000 velas (${analogueScopeLabel}), los setups tuvieron ${analogueMetrics.winRate}% de acierto (${analogueMetrics.wins}G / ${analogueMetrics.losses}P) y ${fmtR} promedio.`;
      actionBullets.push(`Priorizar compras (LONG) en retrocesos; en velas análogas el precio expandió al alza el ${bullFollowPct}% de las veces (~${meanExcursionPct}%).`);
    } else if (alignedShortNow && analogueMetrics.expectancyR >= 0) {
      const fmtR = `${analogueMetrics.expectancyR >= 0 ? '+' : ''}${analogueMetrics.expectancyR}R`;
      posture = 'FAVORABLE_SHORT';
      headline = `🔴 Escenario Favorable para SHORT (${analogueMetrics.winRate}% acierto histórico)`;
      summary = `En situaciones similares de las últimas 1.000 velas (${analogueScopeLabel}), los setups registraron ${analogueMetrics.winRate}% de acierto (${analogueMetrics.wins}G / ${analogueMetrics.losses}P) y ${fmtR} promedio.`;
      actionBullets.push(`Priorizar ventas (SHORT) en rebotes; en velas análogas el precio continuó cayendo el ${bearFollowPct}% de las veces (~${meanExcursionPct}%).`);
    } else if (nowState.swingTrend === 'neutral' || nowState.volBias === 'neutral' || nowState.swingTrend !== nowState.volBias) {
      posture = 'WAIT';
      headline = '⏸️ Flujo Mixto / Sin Dirección Clara — Modo Selectivo';
      summary = `Ahora mismo la estructura (${trendTxt}) y el volumen (${volTxt}) no empujan hacia el mismo lado. Las estadísticas muestran mayor ruido en este estado.`;
      actionBullets.push('Esperar a que Tendencia y Volumen se alineen o a una ruptura limpia de ORB en 5m antes de tomar posición.');
    } else {
      const fmtR = `${analogueMetrics.expectancyR >= 0 ? '+' : ''}${analogueMetrics.expectancyR}R`;
      posture = 'CAUTION';
      headline = `🟡 Contexto Exigente (${analogueMetrics.winRate}% acierto en condición actual)`;
      summary = `Aunque hay dirección ${trendTxt.toLowerCase()}, los setups recientes bajo esta misma condición tuvieron rendimiento ajustado (${fmtR} promedio). Conviene exigir confirmación extra.`;
      actionBullets.push('Entrar solo si hay barrido de liquidez previo o vela clara de rechazo (Pin Bar / Envolvente).');
    }

    if (bestTrigger && bestTrigger.trades >= 2) {
      actionBullets.push(`Mejor gatillo reciente en ${timeframe}: ${bestTrigger.label} (${bestTrigger.winRate}% acierto en ${bestTrigger.trades} casos).`);
    }
    if (worstTrigger) {
      actionBullets.push(`Gatillo más débil actualmente: ${worstTrigger.label} (${worstTrigger.winRate}% acierto) — sé más estricto con él.`);
    }
    if (currentSessStats) {
      if (currentSessStats.trades >= 2 && currentSessStats.avgR < 0) {
        actionBullets.push(`Atención al horario actual (${nowSession.label}): registra ${currentSessStats.winRate}% de acierto reciente.`);
      } else if (currentSessStats.trades >= 2 && currentSessStats.avgR > 0) {
        actionBullets.push(`Horario actual (${nowSession.label}) con estadística positiva (${currentSessStats.winRate}% acierto).`);
      }
    }

    // Recent concrete historical setups (most recent 10) so the user can click and verify them on the chart!
    const recentSampleTrades = [...analogues]
      .sort((a, b) => b.entryTime - a.entryTime)
      .slice(0, 8);

    const firstTimeCL = formatChileDateTime(closed[cache.startIdx].time);
    const lastTimeCL = formatChileDateTime(lastBar.time);
    const spanDays = Math.max(1, Math.round((lastBar.time - closed[0].time) / 86400));

    return {
      periodSummary: {
        timeframe,
        totalBars: closed.length,
        spanDays,
        fromCL: firstTimeCL,
        toCL: lastTimeCL
      },
      fingerprint: {
        swingTrend: nowState.swingTrend,
        emaTrend: nowState.emaTrend,
        volBias: nowState.volBias,
        buyPct: Number(nowState.buyPct.toFixed(1)),
        sellPct: Number(nowState.sellPct.toFixed(1)),
        pdPosition: nowState.pdPosition,
        equilibrium: typeof nowState.equilibrium === 'number' ? Number(nowState.equilibrium.toFixed(2)) : null,
        rangeHigh: typeof nowState.rangeHigh === 'number' ? Number(nowState.rangeHigh.toFixed(2)) : null,
        rangeLow: typeof nowState.rangeLow === 'number' ? Number(nowState.rangeLow.toFixed(2)) : null,
        sessionBucket: nowSession.id,
        sessionLabel: nowSession.label,
        trendTxt,
        emaTxt,
        volTxt,
        pdTxt
      },
      verdict: {
        posture,
        headline,
        summary,
        actionBullets
      },
      analogues: {
        scopeLabel: analogueScopeLabel,
        matchingBars,
        bullFollowPct,
        bearFollowPct,
        meanExcursionPct,
        metrics: analogueMetrics,
        recentTrades: recentSampleTrades
      },
      directionStats: {
        long: { trades: longStats.totalTrades, winRate: longStats.winRate, avgR: longStats.expectancyR },
        short: { trades: shortStats.totalTrades, winRate: shortStats.winRate, avgR: shortStats.expectancyR }
      },
      excursionModel,
      aheadRadar,
      triggerBreakdown,
      sessionBreakdown
    };
  }

  function analyzeAndLearn(results, timeframe) {
    const baseline = results.find(r => r.hypothesisId === 'baseline') || results[0];
    const bMet = baseline ? baseline.metrics : computeMetrics([]);

    const evaluated = results.map(res => {
      const m = res.metrics;
      const pfDelta = Number((m.profitFactor - bMet.profitFactor).toFixed(2));
      const expDelta = Number((m.expectancyR - bMet.expectancyR).toFixed(2));
      const wrDelta = Number((m.winRate - bMet.winRate).toFixed(1));
      const ddDelta = Number((m.maxDrawdownUsd - bMet.maxDrawdownUsd).toFixed(2));

      let recommendedTier = res.targetPriority || 'P2';
      if (res.category === 'P1') recommendedTier = 'P1';
      else if (res.category === 'P2') recommendedTier = 'P2';
      else if (res.category === 'P3') recommendedTier = 'P3';
      else if (res.category === 'HYBRID') {
        recommendedTier = ddDelta < -2 ? 'P1' : pfDelta > 0.3 ? 'P2' : 'P3';
      }

      const beatsBaseline =
        res.hypothesisId !== 'baseline' &&
        m.totalTrades >= 3 &&
        m.profitFactor >= 1.15 &&
        (m.expectancyUsd > 0 || m.expectancyR > 0) &&
        (
          m.edgeScore > bMet.edgeScore ||
          (m.winRate >= bMet.winRate + 2.0 && m.expectancyR >= bMet.expectancyR) ||
          (m.profitFactor > bMet.profitFactor && m.maxDrawdownUsd <= bMet.maxDrawdownUsd * 1.1) ||
          (m.maxDrawdownUsd < bMet.maxDrawdownUsd * 0.85 && m.profitFactor >= bMet.profitFactor * 0.88 && m.profitFactor >= 1.2)
        );

      const badTradesFiltered = Math.max(0, bMet.losses - m.losses);
      let learningDiagnosis = '';
      let plainImpact = '';
      let applicationRuleSummary = '';

      if (res.hypothesisId === 'baseline') {
        learningDiagnosis = `Comportamiento actual sin filtros adicionales: ${m.winRate}% de acierto (${m.wins} ganadas / ${m.losses} perdidas en ${m.totalTrades} señales).`;
        plainImpact = 'Referencia actual';
        applicationRuleSummary = 'Configuración estándar activa';
      } else if (m.totalTrades < 3) {
        learningDiagnosis = `Demasiado estricto para las últimas velas de ${timeframe} (solo dejó pasar ${m.totalTrades} señales).`;
        plainImpact = 'Pocas muestras recientes';
        applicationRuleSummary = 'No recomendado activar todavía';
      } else if (beatsBaseline) {
        const wrTxt = wrDelta >= 0 ? `subió el acierto a ${m.winRate}% (+${wrDelta}%)` : `mantuvo ${m.winRate}% de acierto con mejores ganancias`;
        const filterTxt = badTradesFiltered > 0 ? `evitó ${badTradesFiltered} entradas perdedoras` : `redujo las rachas negativas`;
        const fmtExpR = `${m.expectancyR >= 0 ? '+' : ''}${m.expectancyR}R`;
        learningDiagnosis = `✅ Aporta valor real: ${filterTxt} y ${wrTxt} (${m.wins}G / ${m.losses}P, ${fmtExpR} promedio por operación).`;
        plainImpact = badTradesFiltered > 0 ? `Evitó ${badTradesFiltered} pérdidas recientes` : `Mejoró relación ganancia/riesgo`;
        applicationRuleSummary = buildIncorporationDescription(res.params, recommendedTier);
      } else {
        learningDiagnosis = `No mejora tu análisis actual en este momento (${m.winRate}% acierto vs ${bMet.winRate}% del modo estándar). Mejor no activarlo.`;
        plainImpact = 'No supera al modo actual';
        applicationRuleSummary = 'Dejar desactivado';
      }

      return {
        ...res,
        comparison: {
          pfDelta,
          expDelta,
          wrDelta,
          ddDelta,
          badTradesFiltered,
          edgeDelta: Number((m.edgeScore - bMet.edgeScore).toFixed(1)),
          beatsBaseline
        },
        learning: {
          recommendedTier,
          verdict: res.hypothesisId === 'baseline' ? 'baseline' : beatsBaseline ? 'recommended' : 'rejected',
          diagnosis: learningDiagnosis,
          plainImpact,
          applicationSummary: applicationRuleSummary
        }
      };
    });

    const ranked = [...evaluated].sort((a, b) => b.metrics.edgeScore - a.metrics.edgeScore);
    const bestWinner = ranked.find(r => r.learning.verdict === 'recommended') || null;

    return {
      timeframe,
      testedCandles: 0,
      evaluatedAt: new Date().toISOString(),
      baselineMetrics: bMet,
      bestHypothesis: bestWinner,
      results: ranked
    };
  }

  function buildIncorporationDescription(params, tier) {
    if (tier === 'P1') {
      return `Exigir ${params.trendMode === 'strict_ema200_mtf' ? 'precio a favor de EMA200' : 'tendencia Swing'} y volumen ≥ ${params.minVolumeDominance}%`;
    }
    if (tier === 'P2') {
      const schedTxt = params.scheduleMode === 'ny_london_prime'
        ? 'Solo aperturas Londres/NY'
        : params.scheduleMode === 'killzones_only'
        ? 'Solo Killzones activas'
        : params.scheduleMode === 'silver_bullet_ny'
        ? 'Solo ventana Silver Bullet'
        : 'Cualquier horario';
      return `${schedTxt} · R:R mínimo 1:${params.minRR}${params.requirePDZone ? ' · Solo en Descuento/Premium' : ''}`;
    }
    return `Mínimo ${params.minConfluenceScore} confluencias${params.requireCandlePattern ? ' + Vela de rechazo obligatoria' : ''}`;
  }

  /**
   * Runs the full Analytical Evidence + Filter Calibration Suite on historical candles
   */
  function runSuite(candles, options = {}) {
    const timeframe = options.timeframe || '15m';
    const rawClosed = Array.isArray(candles) && candles.length > 0
      ? (candles[candles.length - 1].closed === false ? candles.slice(0, -1) : candles)
      : [];
    // Keep statistical backtest strictly focused on the most recent 1,000 closed bars (current market regime)
    // even when candleData holds 3,000+ historical candles for deep chart/macro context!
    const closed = rawClosed.length > 1000 ? rawClosed.slice(-1000) : rawClosed;

    const cache = closed.length >= 120 ? precomputeBarStates(closed) : null;

    const catalog = getHypothesisCatalog();
    const hypotheses = Array.isArray(options.customHypotheses) && options.customHypotheses.length > 0
      ? [...catalog, ...options.customHypotheses]
      : catalog;

    const simResults = hypotheses.map(hyp => simulateHypothesis(closed, hyp, options.simConfig, cache));
    const report = analyzeAndLearn(simResults, timeframe);
    report.testedCandles = closed.length;

    // Run broad discovery pass (R:R >= 1.1, score >= 1) to gather rich POI & Session evidence
    const discoverySim = closed.length >= 120
      ? simulateHypothesis(closed, {
          id: '_discovery',
          name: 'Discovery',
          params: {
            ...BASELINE_RULES.params,
            trendMode: 'relaxed_swing',
            minVolumeDominance: 50.0,
            minRR: 1.1,
            minConfluenceScore: 1
          }
        }, { ...options.simConfig, cooldownBars: 2 }, cache)
      : { trades: [] };

    const baselineSim = simResults.find(r => r.hypothesisId === 'baseline');
    const evidencePool = discoverySim.trades.length >= 6
      ? discoverySim.trades
      : (baselineSim ? baselineSim.trades : []);

    report.liveEvidence = buildLiveMarketEvidence(closed, cache, evidencePool, timeframe, {
      currentPrice: options.currentPrice,
      liveLevels: options.liveLevels
    });
    report._evidencePool = evidencePool;

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(LAB_HISTORY_KEY, JSON.stringify({
          timeframe: report.timeframe,
          testedCandles: report.testedCandles,
          evaluatedAt: report.evaluatedAt,
          baselineMetrics: report.baselineMetrics,
          bestHypothesisId: report.bestHypothesis ? report.bestHypothesis.hypothesisId : null
        }));
      } catch (e) { /* ignore quota */ }
    }

    return report;
  }

  // =========================================================================
  // LEARNED RULES PERSISTENCE & LIVE P1 / P2 / P3 SIGNAL APPLICATION
  // =========================================================================

  function getDefaultLearnedProfile() {
    return {
      updatedAt: null,
      p1: null,
      p2: null,
      p3: null
    };
  }

  let memoryLearnedProfile = getDefaultLearnedProfile();

  function getLearnedProfile() {
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = JSON.parse(localStorage.getItem(LEARNED_STORAGE_KEY) || 'null');
        if (raw && typeof raw === 'object') {
          memoryLearnedProfile = { ...getDefaultLearnedProfile(), ...raw };
        }
      } catch (e) { /* ignore */ }
    }
    return memoryLearnedProfile;
  }

  function saveLearnedProfile(profile) {
    memoryLearnedProfile = {
      ...getDefaultLearnedProfile(),
      ...profile,
      updatedAt: new Date().toISOString()
    };
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(LEARNED_STORAGE_KEY, JSON.stringify(memoryLearnedProfile));
      } catch (e) { /* ignore */ }
    }
    return memoryLearnedProfile;
  }

  function incorporateHypothesis(hypothesisResult, explicitTier) {
    const profile = getLearnedProfile();
    const tier = (explicitTier || (hypothesisResult.learning && hypothesisResult.learning.recommendedTier) || hypothesisResult.targetPriority || 'P2').toUpperCase();

    const entryPayload = {
      hypothesisId: hypothesisResult.hypothesisId,
      name: hypothesisResult.name,
      tier,
      params: hypothesisResult.params,
      metrics: hypothesisResult.metrics,
      summary: buildIncorporationDescription(hypothesisResult.params, tier),
      appliedAt: new Date().toISOString()
    };

    if (hypothesisResult.category === 'HYBRID' && !explicitTier) {
      profile.p1 = { ...entryPayload, tier: 'P1', summary: buildIncorporationDescription(hypothesisResult.params, 'P1') };
      profile.p2 = { ...entryPayload, tier: 'P2', summary: buildIncorporationDescription(hypothesisResult.params, 'P2') };
      profile.p3 = { ...entryPayload, tier: 'P3', summary: buildIncorporationDescription(hypothesisResult.params, 'P3') };
    } else if (tier === 'P1') {
      profile.p1 = entryPayload;
    } else if (tier === 'P2') {
      profile.p2 = entryPayload;
    } else {
      profile.p3 = entryPayload;
    }

    return saveLearnedProfile(profile);
  }

  function clearLearnedTier(tier) {
    const profile = getLearnedProfile();
    if (!tier || tier === 'ALL') {
      return saveLearnedProfile(getDefaultLearnedProfile());
    }
    const key = tier.toLowerCase();
    if (key in profile) profile[key] = null;
    return saveLearnedProfile(profile);
  }

  function applyLearnedRulesToSignal(signal, liveContext = {}) {
    if (!signal) return null;
    const profile = getLearnedProfile();
    if (!profile.p1 && !profile.p2 && !profile.p3) return signal;

    const { candles = [], structure = null, volume = null, pd = null, patterns = null } = liveContext;
    const dir = signal.type;

    const updated = {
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

    if (profile.p1 && profile.p1.params) {
      const p1Params = profile.p1.params;
      if (volume && volume.pressure) {
        const domPct = dir === 'long'
          ? parseFloat(volume.pressure.buyPercent || '50')
          : parseFloat(volume.pressure.sellPercent || '50');
        if (domPct < p1Params.minVolumeDominance) return null;
      }
      if (p1Params.trendMode === 'strict_ema200_mtf' && structure && structure.ema200 && candles.length > 0) {
        const price = candles[candles.length - 1].close;
        if ((dir === 'long' && price < structure.ema200) || (dir === 'short' && price > structure.ema200)) {
          return null;
        }
      }
      const cleanLine = `✓ Filtro Lab P1: Volumen ≥ ${p1Params.minVolumeDominance}%${p1Params.trendMode === 'strict_ema200_mtf' ? ' + EMA200' : ''}`;
      const tag = `[Filtro P1 Activo] Vol ≥${p1Params.minVolumeDominance}% OK`;
      if (!updated.confluences.includes(tag)) updated.confluences.push(tag);
      updated.rankScore = (updated.rankScore || 100) + 6;
      if (updated.priorityBreakdown) {
        updated.priorityBreakdown.p1.summary += ` · ✓ Filtro Lab (${p1Params.minVolumeDominance}%)`;
        if (!updated.priorityBreakdown.p1.items.includes(cleanLine)) {
          updated.priorityBreakdown.p1.items.push(cleanLine);
        }
      }
    }

    if (profile.p2 && profile.p2.params) {
      const p2Params = profile.p2.params;
      const sigRR = parseFloat(signal.refined ? signal.refined.rr : signal.rr) || 0;
      if (sigRR < p2Params.minRR) return null;

      const sigTime = signal.time || Math.floor(Date.now() / 1000);
      const sched = checkScheduleAllowed(sigTime, p2Params.scheduleMode);
      if (!sched.allowed) return null;

      if (p2Params.requirePDZone && pd) {
        if ((dir === 'long' && pd.position !== 'discount') || (dir === 'short' && pd.position !== 'premium')) {
          return null;
        }
      }
      const cleanP2 = `✓ Filtro Lab P2: ${p2Params.scheduleMode !== 'all_sessions' ? 'Killzone activa' : 'Zona validada'} · R:R ≥ 1:${p2Params.minRR}`;
      const tag = `[Filtro P2 Activo] ${p2Params.scheduleMode !== 'all_sessions' ? 'Killzone' : 'Zona'} R:R≥${p2Params.minRR}`;
      if (!updated.confluences.includes(tag)) updated.confluences.push(tag);
      updated.rankScore = (updated.rankScore || 100) + 5;
      if (updated.priorityBreakdown) {
        updated.priorityBreakdown.p2.score = Math.min(4, (updated.priorityBreakdown.p2.score || 2) + 1);
        updated.priorityBreakdown.p2.label += ' · ✓ Validado por Lab';
        if (!updated.priorityBreakdown.p2.items.includes(cleanP2)) {
          updated.priorityBreakdown.p2.items.push(cleanP2);
        }
      }
    }

    if (profile.p3 && profile.p3.params) {
      const p3Params = profile.p3.params;
      if (p3Params.requireCandlePattern && patterns) {
        const targetDir = dir === 'long' ? 'bullish' : 'bearish';
        const hasPat = (patterns.candlePatterns || []).some(cp => cp.direction === targetDir);
        if (!hasPat) return null;
      }
      if ((updated.confluences || []).length < p3Params.minConfluenceScore) {
        return null;
      }
      const p3Item = `✓ Confirmación Lab (${profile.p3.metrics ? profile.p3.metrics.winRate + '% WR' : 'OK'})`;
      if (!updated.confluences.includes(`[P3] ${p3Item}`)) {
        updated.confluences.push(`[P3] ${p3Item}`);
      }
      if (updated.priorityBreakdown && !updated.priorityBreakdown.p3.items.includes(p3Item)) {
        updated.priorityBreakdown.p3.items.push(p3Item);
        updated.priorityBreakdown.p3.score = Math.min(4, (updated.priorityBreakdown.p3.score || 0) + 1);
      }
      updated.rankScore = (updated.rankScore || 100) + 3;
    }

    return updated;
  }

  function applyLearnedRulesBatch(signals, liveContext) {
    if (!Array.isArray(signals)) return [];
    const out = [];
    for (const s of signals) {
      const kept = applyLearnedRulesToSignal(s, liveContext);
      if (kept) out.push(kept);
    }
    return out;
  }

  return {
    BASELINE_RULES,
    TRIGGER_LABELS,
    CHART_TAG_META,
    getHypothesisCatalog,
    simulateHypothesis,
    computeMetrics,
    analyzeAndLearn,
    evaluateAheadLevels,
    estimateReachProbability,
    attachReachProbabilities,
    buildLiveMarketEvidence,
    runSuite,
    getLearnedProfile,
    saveLearnedProfile,
    incorporateHypothesis,
    clearLearnedTier,
    applyLearnedRulesToSignal,
    applyLearnedRulesBatch
  };
});
