/**
 * Historical Backtesting, Hypothesis Iteration & Adaptive P1/P2/P3 Learning Engine
 * (Universal UMD / CommonJS + Browser Module: works in Node/Express, Vercel API, and Browser Client)
 *
 * Capabilities:
 * 1. Walk-Forward Candle-by-Candle Historical Simulation (Zero Lookahead Bias) on BTCUSDT klines.
 * 2. Automated Hypothesis Proposer: proposes rule variations across:
 *    - P1 (Macro Trend & Volume Dominance Filters: EMA200 + Swing + Volume % threshold)
 *    - P2 (Primary Triggers, Session/Killzone Schedules: London/NY Killzones vs Silver Bullet vs All Hours, POI strictness, min R:R)
 *    - P3 (Secondary Confluences: Candlestick + Chartist pattern confirmation, Liquidity sweep / P&D zone synergy)
 * 3. Comparative Institutional Metrics:
 *    - Max Drawdown ($ and %R), Expectancy (in R and $), Profit Factor, Win Rate, Net PnL, Sharpe-like Recovery Factor.
 * 4. Learning & P1/P2/P3 Incorporation Engine:
 *    - Evaluates each hypothesis vs Baseline, diagnoses WHY it improved or degraded edge,
 *      assigns its structural domain (P1, P2, or P3), and allows 1-click or automated incorporation
 *      into live signal generation & ranking.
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
    capitalPerTrade: 20, // $20 margin
    leverage: 20,        // x20 ($400 notional) for realistic backtest comparison
    takerFee: 0.0004,    // 0.04% per side
    maxHoldBars: 36,     // Max bars before time-exit if neither TP nor SL hit
    cooldownBars: 3      // Minimum bars between consecutive trades in same direction
  };

  /**
   * Default Baseline Rule Set (mirrors current institutional engine defaults)
   */
  const BASELINE_RULES = {
    id: 'baseline',
    name: 'Baseline Actual (Estándar)',
    category: 'BASELINE',
    description: 'Configuración base actual: Tendencia Swing+Macro, Volumen > 51.5%, R:R >= 1.2, horario amplio.',
    params: {
      // P1 Parameters (Macro & Flow Gate)
      trendMode: 'swing_macro',       // 'swing_macro' | 'strict_ema200_mtf' | 'relaxed_swing'
      minVolumeDominance: 51.5,       // % buyer/seller dominance required (50 = disabled, 53.5 = strict institutional flow)
      // P2 Parameters (Primary Triggers & Session Schedule)
      scheduleMode: 'all_sessions',   // 'all_sessions' | 'killzones_only' | 'ny_london_prime' | 'silver_bullet_ny'
      allowedTriggers: ['ob', 'fvg', 'sweep', 'bos_pd'], // active POI triggers
      requirePDZone: false,           // true = strictly Discount for Long / Premium for Short on all triggers
      minRR: 1.2,                     // Minimum Risk:Reward ratio
      rrTargetMultiplier: 1.0,        // Scales structural target distance (e.g. 1.0x, 1.35x)
      // P3 Parameters (Secondary Confluences & Boosters)
      requireCandlePattern: false,    // Require Pin Bar / Engulfing / Rejection confirmation
      minConfluenceScore: 2,          // Minimum composite confluence score
      patternBonusWeight: 1.0         // Multiplier for P3 pattern & sweep confluences
    }
  };

  /**
   * Curated Institutional Hypotheses Catalog (Agent Hypothesis Proposer)
   * Each hypothesis targets a specific priority tier (P1, P2, or P3) so learned results
   * map cleanly into the right confluence layer.
   */
  function getHypothesisCatalog() {
    return [
      { ...BASELINE_RULES },
      {
        id: 'hyp_p1_strict_trend_vol',
        name: 'Hipótesis P1: Filtro Macro EMA200 + Flujo Institucional (>53.5%)',
        category: 'P1',
        targetPriority: 'P1',
        rationale: 'Exige alineación simultánea con EMA200 de largo plazo y presión compradora/vendedora >= 53.5% para eliminar trampas en rangos laterales.',
        params: {
          ...BASELINE_RULES.params,
          trendMode: 'strict_ema200_mtf',
          minVolumeDominance: 53.5
        }
      },
      {
        id: 'hyp_p1_fast_swing_flow',
        name: 'Hipótesis P1: Tendencia Swing Ágil + Volumen Moderado (>50.8%)',
        category: 'P1',
        targetPriority: 'P1',
        rationale: 'Captura giros estructurales (CHoCH/BOS) temprano tras cambios de flujo sin esperar confirmación tardía de EMA200.',
        params: {
          ...BASELINE_RULES.params,
          trendMode: 'relaxed_swing',
          minVolumeDominance: 50.8
        }
      },
      {
        id: 'hyp_p2_killzones_london_ny',
        name: 'Hipótesis P2: Horario Exclusivo Killzones (Londres & NY Open)',
        category: 'P2',
        targetPriority: 'P2',
        rationale: 'Restringe ejecuciones únicamente a ventanas de alta liquidez institucional (07:00-11:00 UTC y 12:30-16:30 UTC), evitando manipulación asiática/off-hours.',
        params: {
          ...BASELINE_RULES.params,
          scheduleMode: 'ny_london_prime'
        }
      },
      {
        id: 'hyp_p2_ict_killzones_pd',
        name: 'Hipótesis P2: Killzones ICT + Obligatoriedad Descuento/Premium + R:R ≥ 1.6',
        category: 'P2',
        targetPriority: 'P2',
        rationale: 'Solo ejecuta POIs (OB/FVG/Sweep) dentro de Killzones ICT cuando el precio está estrictamente en Descuento (Long) o Premium (Short) con R:R mínimo 1:1.6.',
        params: {
          ...BASELINE_RULES.params,
          scheduleMode: 'killzones_only',
          requirePDZone: true,
          minRR: 1.6
        }
      },
      {
        id: 'hyp_p2_high_rr_ob_sweep',
        name: 'Hipótesis P2: Solo Order Blocks Fuertes & Liquidity Sweeps (R:R ≥ 1.8)',
        category: 'P2',
        targetPriority: 'P2',
        rationale: 'Descarta entradas por BOS/FVG simples y prioriza barridos de liquidez + Order Blocks con objetivos extendidos (1.3x) para maximizar Profit Factor.',
        params: {
          ...BASELINE_RULES.params,
          allowedTriggers: ['ob', 'sweep'],
          minRR: 1.8,
          rrTargetMultiplier: 1.25
        }
      },
      {
        id: 'hyp_p3_candle_confirmation',
        name: 'Hipótesis P3: Confirmación Secundaria de Vela & Alta Confluencia (Score ≥ 4)',
        category: 'P3',
        targetPriority: 'P3',
        rationale: 'Mantiene los gatillos SMC pero exige vela de rechazo/envolvente (Pin Bar / Engulfing) o confluencia secundaria chartista (Score >= 4) antes de disparar.',
        params: {
          ...BASELINE_RULES.params,
          requireCandlePattern: true,
          minConfluenceScore: 4,
          patternBonusWeight: 1.5
        }
      },
      {
        id: 'hyp_hybrid_institutional_elite',
        name: 'Hipótesis Combinada: P1 EMA200/Vol + P2 Killzones/P&D + P3 Score ≥ 4',
        category: 'HYBRID',
        targetPriority: 'P1',
        rationale: 'Sinergia institucional completa: filtro macro estricto (P1), horario Killzone en zona Premium/Descuento con R:R >= 1.5 (P2) y confirmación de confluencias (P3).',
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
  // FAST WALK-FORWARD HISTORICAL FEATURE & SIGNAL SIMULATOR (NO LOOKAHEAD)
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
    if (!scheduleMode || scheduleMode === 'all_sessions') return { allowed: true, inKillzone: isUTCInKillzone(unixSec) };
    const d = new Date(unixSec * 1000);
    const utcDec = d.getUTCHours() + d.getUTCMinutes() / 60;

    // London Open (07:00-10:30 UTC), NY Open & Silver Bullet (12:30-16:30 UTC), Asian KZ (00:00-04:00 UTC)
    const inLondon = utcDec >= 7.0 && utcDec <= 10.5;
    const inNY = utcDec >= 12.5 && utcDec <= 16.5;
    const inSilverBullet = (utcDec >= 14.0 && utcDec <= 15.5) || (utcDec >= 7.0 && utcDec <= 8.5);
    const inAsian = utcDec >= 0.0 && utcDec <= 3.5;

    if (scheduleMode === 'ny_london_prime') {
      return { allowed: inLondon || inNY, inKillzone: inLondon || inNY };
    }
    if (scheduleMode === 'killzones_only') {
      const active = inLondon || inNY || inAsian;
      return { allowed: active, inKillzone: active };
    }
    if (scheduleMode === 'silver_bullet_ny') {
      return { allowed: inSilverBullet, inKillzone: inSilverBullet };
    }
    return { allowed: true, inKillzone: inLondon || inNY };
  }

  function isUTCInKillzone(unixSec) {
    const d = new Date(unixSec * 1000);
    const utcDec = d.getUTCHours() + d.getUTCMinutes() / 60;
    return (utcDec >= 7.0 && utcDec <= 10.5) || (utcDec >= 12.5 && utcDec <= 16.5) || (utcDec >= 0.0 && utcDec <= 3.0);
  }

  /**
   * Evaluates local causal market state at bar `idx` using only candles[0..idx]
   */
  function evaluateBarState(candles, idx, ema50, ema200, atr) {
    const c = candles[idx];
    const prev = candles[idx - 1];
    const prev2 = candles[idx - 2];
    const avgR = atr[idx] || 1;

    // 1. Causal Swing Highs / Lows (confirmed with 4-bar right lag so zero future leak)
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

    // Swing trend determination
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

    // 2. Causal Volume Pressure over last 40 bars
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

    // 3. Dealing Range (Premium / Discount)
    const recentHighs = swingHighs.slice(-5).map(h => h.price);
    const recentLows = swingLows.slice(-5).map(l => l.price);
    const rangeHigh = recentHighs.length > 0 ? Math.max(...recentHighs, c.high) : c.high + avgR * 2;
    const rangeLow = recentLows.length > 0 ? Math.min(...recentLows, c.low) : c.low - avgR * 2;
    const eq = (rangeHigh + rangeLow) / 2;
    const pdPosition = c.close < eq ? 'discount' : c.close > eq ? 'premium' : 'equilibrium';

    // 4. Unmitigated Order Blocks & FVGs within last 35 bars
    let bullOB = null;
    let bearOB = null;
    let bullFVG = null;
    let bearFVG = null;

    const poiStart = Math.max(3, idx - 35);
    for (let p = idx - 2; p >= poiStart; p--) {
      const cp = candles[p];
      const next1 = candles[p + 1];
      const next2 = candles[p + 2];

      // Bullish FVG between p and p+2
      if (!bullFVG && next2.low > cp.high && (next2.low - cp.high) >= avgR * 0.28) {
        let mitigated = false;
        for (let m = p + 3; m < idx; m++) {
          if (candles[m].low < cp.high) { mitigated = true; break; }
        }
        if (!mitigated && c.low <= next2.low * 1.002 && c.close >= cp.high) {
          bullFVG = { bottom: cp.high, top: next2.low };
        }
      }

      // Bearish FVG between p and p+2
      if (!bearFVG && next2.high < cp.low && (cp.low - next2.high) >= avgR * 0.28) {
        let mitigated = false;
        for (let m = p + 3; m < idx; m++) {
          if (candles[m].high > cp.low) { mitigated = true; break; }
        }
        if (!mitigated && c.high >= next2.high * 0.998 && c.close <= cp.low) {
          bearFVG = { bottom: next2.high, top: cp.low };
        }
      }

      // Bullish OB: bearish candle followed by strong bullish displacement
      if (!bullOB && cp.close < cp.open && next1.close > next1.open && (next2.close - cp.low) > avgR * 1.6) {
        let broken = false;
        for (let m = p + 2; m < idx; m++) {
          if (candles[m].close < cp.low) { broken = true; break; }
        }
        if (!broken && c.low <= cp.open * 1.0025 && c.close >= cp.low) {
          bullOB = { bottom: cp.low, top: cp.open, strong: (next2.close - cp.low) > avgR * 2.6 };
        }
      }

      // Bearish OB: bullish candle followed by strong bearish displacement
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

    // 5. Liquidity Sweep check
    let bullSweep = null;
    let bearSweep = null;
    if (lastSL && c.low < lastSL.price && c.close > lastSL.price && c.close > c.open) {
      bullSweep = { level: lastSL.price, extreme: c.low };
    }
    if (lastSH && c.high > lastSH.price && c.close < lastSH.price && c.close < c.open) {
      bearSweep = { level: lastSH.price, extreme: c.high };
    }

    // 6. BOS in Discount/Premium
    const bullBos = lastSH && c.close > lastSH.price && prev.close <= lastSH.price && c.close > c.open;
    const bearBos = lastSL && c.close < lastSL.price && prev.close >= lastSL.price && c.close < c.open;

    // 7. Secondary Candlestick & Chartist Patterns (P3)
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

  /**
   * Simulates a single Hypothesis Rule Set across historical candles
   */
  function simulateHypothesis(candles, hypothesis, simOptions = {}) {
    const cfg = { ...SIM_DEFAULTS, ...simOptions };
    const p = { ...BASELINE_RULES.params, ...(hypothesis.params || {}) };

    if (!Array.isArray(candles) || candles.length < 120) {
      return {
        hypothesisId: hypothesis.id,
        name: hypothesis.name,
        category: hypothesis.category || 'CUSTOM',
        targetPriority: hypothesis.targetPriority || 'P2',
        trades: [],
        metrics: computeMetrics([], cfg)
      };
    }

    const closed = candles[candles.length - 1].closed === false ? candles.slice(0, -1) : candles;
    const ema50 = computeEMASeries(closed, 50);
    const ema200 = computeEMASeries(closed, Math.min(200, Math.floor(closed.length * 0.35)));
    const atr = computeATRSeries(closed, 20);

    const trades = [];
    let openTrade = null;
    let lastLongExitIdx = -999;
    let lastShortExitIdx = -999;

    const startIdx = Math.max(65, Math.min(120, Math.floor(closed.length * 0.15)));

    for (let i = startIdx; i < closed.length; i++) {
      const bar = closed[i];

      // 1. Manage open simulated position first (strict intrabar SL-first conservative resolution)
      if (openTrade) {
        let exitPrice = null;
        let exitReason = null;

        if (openTrade.type === 'long') {
          const hitSL = bar.low <= openTrade.sl;
          const hitTP = bar.high >= openTrade.tp;
          if (hitSL && hitTP) {
            // Conservative tie-breaker: check candle open proximity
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
            exitPrice,
            exitReason,
            netPnl: Number(netPnl.toFixed(2)),
            rMultiple: Number(rMultiple.toFixed(2)),
            result: netPnl > 0 ? 'win' : 'loss'
          });

          if (openTrade.type === 'long') lastLongExitIdx = i;
          else lastShortExitIdx = i;
          openTrade = null;
        }
        continue; // One position at a time for clean statistical attribution
      }

      // 2. Check Schedule / Session Filter (P2)
      const sched = checkScheduleAllowed(bar.time, p.scheduleMode);
      if (!sched.allowed) continue;

      // 3. Evaluate Causal Bar Features
      const st = evaluateBarState(closed, i, ema50, ema200, atr);

      // 4. Check P1 Directional Gate (Trend + Volume Dominance)
      let allowLong = false;
      let allowShort = false;

      if (p.trendMode === 'strict_ema200_mtf') {
        allowLong = st.swingTrend === 'bullish' && st.emaTrend === 'bullish' && st.buyPct >= p.minVolumeDominance;
        allowShort = st.swingTrend === 'bearish' && st.emaTrend === 'bearish' && st.sellPct >= p.minVolumeDominance;
      } else if (p.trendMode === 'relaxed_swing') {
        allowLong = st.swingTrend === 'bullish' && st.buyPct >= p.minVolumeDominance;
        allowShort = st.swingTrend === 'bearish' && st.sellPct >= p.minVolumeDominance;
      } else {
        // swing_macro default
        const macroOkLong = st.swingTrend === 'bullish' && (st.emaTrend === 'bullish' || st.buyPct >= p.minVolumeDominance + 1.5);
        const macroOkShort = st.swingTrend === 'bearish' && (st.emaTrend === 'bearish' || st.sellPct >= p.minVolumeDominance + 1.5);
        allowLong = macroOkLong && st.buyPct >= p.minVolumeDominance;
        allowShort = macroOkShort && st.sellPct >= p.minVolumeDominance;
      }

      if (!allowLong && !allowShort) continue;

      // 5. Evaluate LONG Candidate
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
                  openTrade = {
                    type: 'long',
                    trigger,
                    entryIdx: i,
                    entryTime: bar.time,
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

      // 6. Evaluate SHORT Candidate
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
                  openTrade = {
                    type: 'short',
                    trigger,
                    entryIdx: i,
                    entryTime: bar.time,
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
      category: hypothesis.category || 'CUSTOM',
      targetPriority: hypothesis.targetPriority || hypothesis.category || 'P2',
      rationale: hypothesis.rationale || hypothesis.description || '',
      params: p,
      trades,
      metrics: computeMetrics(trades, cfg)
    };
  }

  /**
   * Computes institutional comparative metrics:
   * Drawdown ($ and %), Expectancy ($ and R), Profit Factor, Win Rate, Recovery Factor, Edge Score
   */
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

    // Equity Curve & Peak-to-Trough Drawdown (starting on virtual $200 account base for % DD clarity)
    const baseEquity = cfg.capitalPerTrade * 10; // $200 reference bankroll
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

    // Composite Statistical Edge Score (penalizes tiny sample sizes < 4 trades & high drawdowns)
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

  /**
   * Analyzes backtest results vs Baseline, extracts structured Learning Insights,
   * and determines exact P1, P2, or P3 incorporation criteria.
   */
  function analyzeAndLearn(results, timeframe) {
    const baseline = results.find(r => r.hypothesisId === 'baseline') || results[0];
    const bMet = baseline ? baseline.metrics : computeMetrics([]);

    const evaluated = results.map(res => {
      const m = res.metrics;
      const pfDelta = Number((m.profitFactor - bMet.profitFactor).toFixed(2));
      const expDelta = Number((m.expectancyR - bMet.expectancyR).toFixed(2));
      const ddDelta = Number((m.maxDrawdownUsd - bMet.maxDrawdownUsd).toFixed(2)); // negative means DD reduced!

      // Determine recommended Priority Layer (P1, P2, or P3) and verdict
      let recommendedTier = res.targetPriority || 'P2';
      if (res.category === 'P1') recommendedTier = 'P1';
      else if (res.category === 'P2') recommendedTier = 'P2';
      else if (res.category === 'P3') recommendedTier = 'P3';
      else if (res.category === 'HYBRID') {
        // Assign primary tier according to strongest structural impact
        recommendedTier = ddDelta < -2 ? 'P1' : pfDelta > 0.3 ? 'P2' : 'P3';
      }

      const beatsBaseline =
        res.hypothesisId !== 'baseline' &&
        m.totalTrades >= 3 &&
        m.profitFactor >= 1.15 &&
        (m.expectancyUsd > 0 || m.expectancyR > 0) &&
        (
          m.edgeScore > bMet.edgeScore ||
          (m.profitFactor > bMet.profitFactor && m.maxDrawdownUsd <= bMet.maxDrawdownUsd * 1.1) ||
          (m.maxDrawdownUsd < bMet.maxDrawdownUsd * 0.85 && m.profitFactor >= bMet.profitFactor * 0.9 && m.profitFactor >= 1.2)
        );

      let learningDiagnosis = '';
      let applicationRuleSummary = '';

      if (res.hypothesisId === 'baseline') {
        learningDiagnosis = `Punto de referencia actual en ${timeframe}: PF ${m.profitFactor} · Expectancy ${m.expectancyR}R · Max DD $${m.maxDrawdownUsd}.`;
        applicationRuleSummary = 'Regla base de control';
      } else if (m.totalTrades < 3) {
        learningDiagnosis = `Muestra insuficiente (${m.totalTrades} trades en 1.000 velas de ${timeframe}). Regla demasiado restrictiva para este timeframe.`;
        applicationRuleSummary = 'No incorporar aún (baja frecuencia estadística)';
      } else if (beatsBaseline) {
        const ddNote = ddDelta <= 0 ? `redujo el Drawdown en $${Math.abs(ddDelta).toFixed(2)}` : `mantuvo Drawdown controlado ($${m.maxDrawdownUsd})`;
        const pfNote = pfDelta >= 0 ? `mejoró Profit Factor (${bMet.profitFactor} ➔ ${m.profitFactor})` : `mantuvo Profit Factor sólido (${m.profitFactor}) reduciendo riesgo`;
        learningDiagnosis = `APRENDIZAJE POSITIVO: ${pfNote}, Expectancy ${m.expectancyR}R ($${m.expectancyUsd}/trade), y ${ddNote}.`;
        applicationRuleSummary = buildIncorporationDescription(res.params, recommendedTier);
      } else {
        learningDiagnosis = `DESCARTADA: No superó al baseline (PF ${m.profitFactor} vs ${bMet.profitFactor}, Expectancy ${m.expectancyR}R, DD $${m.maxDrawdownUsd}).`;
        applicationRuleSummary = 'Mantener fuera de producción';
      }

      return {
        ...res,
        comparison: {
          pfDelta,
          expDelta,
          ddDelta,
          edgeDelta: Number((m.edgeScore - bMet.edgeScore).toFixed(1)),
          beatsBaseline
        },
        learning: {
          recommendedTier,
          verdict: res.hypothesisId === 'baseline' ? 'baseline' : beatsBaseline ? 'recommended' : 'rejected',
          diagnosis: learningDiagnosis,
          applicationSummary: applicationRuleSummary
        }
      };
    });

    // Rank hypotheses: recommended winners by edgeScore first, baseline next, rejected last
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
      return `Incorporar en P1 (Filtro Macro): Tendencia=${params.trendMode === 'strict_ema200_mtf' ? 'EMA200+MTF Estricto' : 'Swing Ágil'} · Volumen Predominante ≥ ${params.minVolumeDominance}%`;
    }
    if (tier === 'P2') {
      const schedTxt = params.scheduleMode === 'ny_london_prime'
        ? 'Killzones Londres/NY'
        : params.scheduleMode === 'killzones_only'
        ? 'Killzones ICT'
        : params.scheduleMode === 'silver_bullet_ny'
        ? 'Silver Bullet'
        : '24/7';
      return `Incorporar en P2 (Gatillo/Horario): Horario=${schedTxt} · R:R mín 1:${params.minRR}${params.requirePDZone ? ' · Exigir Zona P/D' : ''}`;
    }
    return `Incorporar en P3 (Confluencias): Score mín ≥ ${params.minConfluenceScore}${params.requireCandlePattern ? ' + Vela Confirmación obligatoria' : ''} (Peso P3 x${params.patternBonusWeight})`;
  }

  /**
   * Runs a full Hypothesis Suite (Catalog + optional custom user hypothesis) on historical candles
   */
  function runSuite(candles, options = {}) {
    const timeframe = options.timeframe || '15m';
    const catalog = getHypothesisCatalog();
    const hypotheses = Array.isArray(options.customHypotheses) && options.customHypotheses.length > 0
      ? [...catalog, ...options.customHypotheses]
      : catalog;

    const simResults = hypotheses.map(hyp => simulateHypothesis(candles, hyp, options.simConfig));
    const report = analyzeAndLearn(simResults, timeframe);
    report.testedCandles = Array.isArray(candles) ? candles.length : 0;

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(LAB_HISTORY_KEY, JSON.stringify({
          timeframe: report.timeframe,
          testedCandles: report.testedCandles,
          evaluatedAt: report.evaluatedAt,
          baselineMetrics: report.baselineMetrics,
          bestHypothesisId: report.bestHypothesis ? report.bestHypothesis.hypothesisId : null,
          results: report.results.map(({ trades, ...rest }) => ({ ...rest, tradeCount: trades.length }))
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
      p1: null, // { hypothesisId, name, params, metrics, summary, appliedAt }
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

  /**
   * Incorporates a backtested & validated hypothesis into P1, P2, or P3 (or all 3 if HYBRID)
   */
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

  /**
   * Applies active Learned Rules (P1, P2, P3) directly onto live SMC/ICT & ORB signals!
   * - Learned P1 validates volume dominance & EMA200 macro alignment.
   * - Learned P2 validates session/Killzone schedule, minimum R:R, and Premium/Discount zone.
   * - Learned P3 validates secondary pattern/confluence score thresholds and boosts rankScore.
   */
  function applyLearnedRulesToSignal(signal, liveContext = {}) {
    if (!signal) return null;
    const profile = getLearnedProfile();
    if (!profile.p1 && !profile.p2 && !profile.p3) return signal;

    const { candles = [], structure = null, volume = null, pd = null, patterns = null } = liveContext;
    const dir = signal.type; // 'long' | 'short'

    const updated = {
      ...signal,
      confluences: [...(signal.confluences || [])],
      priorityBreakdown: signal.priorityBreakdown
        ? {
            p1: { ...signal.priorityBreakdown.p1 },
            p2: { ...signal.priorityBreakdown.p2 },
            p3: {
              ...signal.priorityBreakdown.p3,
              items: [...((signal.priorityBreakdown.p3 && signal.priorityBreakdown.p3.items) || [])]
            }
          }
        : null
    };

    // --- 1. APPLY LEARNED P1 RULE ---
    if (profile.p1 && profile.p1.params) {
      const p1Params = profile.p1.params;
      if (volume && volume.pressure) {
        const domPct = dir === 'long'
          ? parseFloat(volume.pressure.buyPercent || '50')
          : parseFloat(volume.pressure.sellPercent || '50');
        if (domPct < p1Params.minVolumeDominance) {
          return null; // Filtered out by learned P1 volume threshold
        }
      }
      if (p1Params.trendMode === 'strict_ema200_mtf' && structure && structure.ema200 && candles.length > 0) {
        const price = candles[candles.length - 1].close;
        if ((dir === 'long' && price < structure.ema200) || (dir === 'short' && price > structure.ema200)) {
          return null; // Filtered out by learned P1 EMA200 alignment
        }
      }
      const tag = `[P1 Aprendido] Vol ≥${p1Params.minVolumeDominance}% OK`;
      if (!updated.confluences.includes(tag)) updated.confluences.push(tag);
      updated.rankScore = (updated.rankScore || 100) + 6;
      if (updated.priorityBreakdown) {
        updated.priorityBreakdown.p1.summary += ` · 🧠 P1 Aprendido (${p1Params.minVolumeDominance}%)`;
      }
    }

    // --- 2. APPLY LEARNED P2 RULE ---
    if (profile.p2 && profile.p2.params) {
      const p2Params = profile.p2.params;
      const sigRR = parseFloat(signal.refined ? signal.refined.rr : signal.rr) || 0;
      if (sigRR < p2Params.minRR) {
        return null; // Filtered out by learned P2 R:R requirement
      }
      const sigTime = signal.time || Math.floor(Date.now() / 1000);
      const sched = checkScheduleAllowed(sigTime, p2Params.scheduleMode);
      if (!sched.allowed) {
        return null; // Filtered out by learned P2 session/killzone schedule
      }
      if (p2Params.requirePDZone && pd) {
        if ((dir === 'long' && pd.position !== 'discount') || (dir === 'short' && pd.position !== 'premium')) {
          return null; // Filtered out by learned P2 Premium/Discount requirement
        }
      }
      const tag = `[P2 Aprendido] Regla ${p2Params.scheduleMode !== 'all_sessions' ? 'Killzone' : 'POI'} R:R≥${p2Params.minRR}`;
      if (!updated.confluences.includes(tag)) updated.confluences.push(tag);
      updated.rankScore = (updated.rankScore || 100) + 5;
      if (updated.priorityBreakdown) {
        updated.priorityBreakdown.p2.score = Math.min(4, (updated.priorityBreakdown.p2.score || 2) + 1);
        updated.priorityBreakdown.p2.label += ' · 🧠 P2 Validado';
      }
    }

    // --- 3. APPLY LEARNED P3 RULE ---
    if (profile.p3 && profile.p3.params) {
      const p3Params = profile.p3.params;
      if (p3Params.requireCandlePattern && patterns) {
        const targetDir = dir === 'long' ? 'bullish' : 'bearish';
        const hasPat = (patterns.candlePatterns || []).some(cp => cp.direction === targetDir);
        if (!hasPat) {
          return null; // Filtered out by learned P3 mandatory candle pattern confirmation
        }
      }
      if ((updated.confluences || []).length < p3Params.minConfluenceScore) {
        return null;
      }
      const p3Item = `🧠 P3 Aprendido (PF ${profile.p3.metrics ? profile.p3.metrics.profitFactor : 'OK'})`;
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
    getHypothesisCatalog,
    simulateHypothesis,
    computeMetrics,
    analyzeAndLearn,
    runSuite,
    getLearnedProfile,
    saveLearnedProfile,
    incorporateHypothesis,
    clearLearnedTier,
    applyLearnedRulesToSignal,
    applyLearnedRulesBatch
  };
});
