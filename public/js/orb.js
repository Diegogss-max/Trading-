/**
 * Opening Range Breakout (ORB) Engine — Client-Side Module
 * Independent from SMC/ICT engine (public/js/smc.js).
 *
 * Implements:
 * 1. Daily Opening Ranges (first 15m candle at 09:30 AM NY = 11:30 AM Chile in summer CLST/EST,
 *    with explicit & configurable timezone / DST modes).
 * 2. Multi-Timeframe ORB Pipeline:
 *    - Step 1 (15m): Extract ORB High, ORB Low, ORB Mid once 15m opening candle closes.
 *    - Step 2 (5m):  Confirm breakout above ORB High or below ORB Low via closed body + displacement
 *                    or 2-bar hold (filtering out wick-only touches).
 *    - Step 3 (1m):  Refine & trigger entry in 1m (retest rejection or micro-continuation)
 *                    with structural SL/TP and R:R validation.
 * 3. Strict Separation of Visual Detection vs Automated Signal Generation:
 *    - Visual detections (ranges, 5m breakouts, 1m entries, wick touches) are always computed
 *      and exposed for chart rendering so the trader can evaluate setups directly.
 *    - Automated signals follow the 3-Tier Priority Ranking:
 *      * Priority 1 (Macro Filter): 1,000-candle Trend + Predominant Volume (A FAVOR vs EN CONTRA).
 *      * Priority 2 (Primary Signal): Confirmed ORB 5m Breakout + 1m Execution.
 *      * Priority 3 (Secondary Confluences): Candlestick/Chartist patterns + SMC/ICT synergy
 *        (adds confidence weight without ever overriding Priority 1 or Priority 2).
 */

const ORB = (function () {
  'use strict';

  const STORAGE_KEY = 'forbes_orb_config_v2';

  const DEFAULT_CONFIG = {
    // 'auto_ny'    -> 09:30 AM America/New_York (Auto DST: 11:30 AM Chile en verano CLST/EST, 09:30 AM CL en invierno CLT/EDT, 10:30 AM CL en transición)
    // 'chile_1130' -> 11:30 AM America/Santiago fijo (Verano Chile / Invierno NY EST)
    // 'chile_0930' -> 09:30 AM America/Santiago fijo (Invierno Chile / Verano NY EDT)
    // 'chile_1030' -> 10:30 AM America/Santiago fijo (Semanas de transición DST)
    // 'utc_1430'   -> 14:30 UTC fijo (09:30 EST / 11:30 CLST)
    // 'utc_1330'   -> 13:30 UTC fijo (09:30 EDT / 10:30 CLST)
    timezoneMode: 'auto_ny',
    nyOpenHour: 9,
    nyOpenMinute: 30,
    chileOpenHour: 11,
    chileOpenMinute: 30,
    sessionWindowMinutes: 390, // 09:30 - 16:00 NY regular session (6.5h)
    executionWindowMinutes: 90, // up to 90m after 5m breakout close to execute 1m entry
    includeWeekends: true,
    strictMacroFilter: true, // Blocks counter-P1 ORB setups from firing contradictory automated alerts
    minRR: 1.2
  };

  let currentConfig = loadConfig();

  function loadConfig() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
        }
      }
    } catch (e) { /* ignore */ }
    return { ...DEFAULT_CONFIG };
  }

  function updateConfig(partial) {
    currentConfig = { ...currentConfig, ...partial };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(currentConfig));
      }
    } catch (e) { /* ignore */ }
    return { ...currentConfig };
  }

  function getConfig() {
    return { ...currentConfig };
  }

  // Pre-instantiated Intl formatters for sub-millisecond performance across 1,000 bars
  const nyFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short'
  });

  const clFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short'
  });

  function extractZonedParts(formatter, unixSec) {
    const parts = formatter.formatToParts(new Date(unixSec * 1000));
    const map = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const hour = parseInt(map.hour, 10) % 24;
    const minute = parseInt(map.minute, 10);
    return {
      year: map.year,
      month: map.month,
      day: map.day,
      dayKey: `${map.year}-${map.month}-${map.day}`,
      shortDate: `${map.day}/${map.month}`,
      weekday: map.weekday,
      hour,
      minute,
      tzName: map.timeZoneName || ''
    };
  }

  function getCandleTimeMeta(unixSec, config) {
    const ny = extractZonedParts(nyFormatter, unixSec);
    const cl = extractZonedParts(clFormatter, unixSec);
    const d = new Date(unixSec * 1000);
    const utcHour = d.getUTCHours();
    const utcMinute = d.getUTCMinutes();
    const utcDayKey = d.toISOString().slice(0, 10);

    const isWeekend = ny.weekday === 'Sat' || ny.weekday === 'Sun';

    let isOpeningCandle = false;
    let dayKey = ny.dayKey;

    switch (config.timezoneMode) {
      case 'chile_1130':
        isOpeningCandle = cl.hour === 11 && cl.minute === 30;
        dayKey = cl.dayKey;
        break;
      case 'chile_1030':
        isOpeningCandle = cl.hour === 10 && cl.minute === 30;
        dayKey = cl.dayKey;
        break;
      case 'chile_0930':
        isOpeningCandle = cl.hour === 9 && cl.minute === 30;
        dayKey = cl.dayKey;
        break;
      case 'utc_1430':
        isOpeningCandle = utcHour === 14 && utcMinute === 30;
        dayKey = utcDayKey;
        break;
      case 'utc_1330':
        isOpeningCandle = utcHour === 13 && utcMinute === 30;
        dayKey = utcDayKey;
        break;
      case 'auto_ny':
      default:
        isOpeningCandle = ny.hour === config.nyOpenHour && ny.minute === config.nyOpenMinute;
        dayKey = ny.dayKey;
        break;
    }

    return {
      ny,
      cl,
      utcHour,
      utcMinute,
      isWeekend,
      isOpeningCandle,
      dayKey,
      shortDate: ny.shortDate,
      nyLabel: `${String(ny.hour).padStart(2, '0')}:${String(ny.minute).padStart(2, '0')} NY (${ny.tzName || 'ET'})`,
      clLabel: `${String(cl.hour).padStart(2, '0')}:${String(cl.minute).padStart(2, '0')} CL`
    };
  }

  function getClosedCandles(candles) {
    if (!Array.isArray(candles) || candles.length === 0) return [];
    const last = candles[candles.length - 1];
    if (last && last.closed === false && candles.length > 1) {
      return candles.slice(0, -1);
    }
    return last && last.closed === false ? [] : candles;
  }

  function getAvgRange(candles, endIndex, period = 20) {
    if (!candles || candles.length === 0) return 1;
    const end = Math.min(endIndex, candles.length);
    const start = Math.max(0, end - period);
    let sum = 0;
    let count = 0;
    for (let i = start; i < end; i++) {
      sum += candles[i].high - candles[i].low;
      count++;
    }
    return count > 0 ? sum / count : 1;
  }

  /**
   * Measures average candle size (range & body) from an ORB breakout bar onwards,
   * comparing post-breakout displacement vs the pre-breakout 20-candle baseline
   * and distinguishing directional impulse candles vs healthy pullback candles.
   */
  function analyzePostBreakoutCandleMetrics(candles, breakout, session, upToTime = Infinity, tfLabel = '5m') {
    const closed = getClosedCandles(candles);
    if (!closed || closed.length < 5 || !breakout) return null;

    let brkIdx = -1;
    for (let i = 0; i < closed.length; i++) {
      if (closed[i].time >= breakout.time) {
        brkIdx = i;
        break;
      }
    }
    if (brkIdx === -1) return null;

    const preBaselineAvg = Math.max(getAvgRange(closed, brkIdx, 20), 1e-6);
    const volStart = Math.max(0, brkIdx - 20);
    let preVolSum = 0;
    let preVolCnt = 0;
    for (let k = volStart; k < brkIdx; k++) {
      preVolSum += Number(closed[k].volume) || 0;
      preVolCnt++;
    }
    const preVolAvg = preVolCnt > 0 ? preVolSum / preVolCnt : 0;
    const breakoutVolRatio = preVolAvg > 0 ? (Number(closed[brkIdx].volume) || 0) / preVolAvg : 1;
    const capTime = Math.min(upToTime, session.sessionEndTime || Infinity);

    let count = 0;
    let totalRange = 0;
    let totalBody = 0;
    let dirCount = 0;
    let dirRangeSum = 0;
    let dirBodySum = 0;
    let dirVolSum = 0;
    let counterCount = 0;
    let counterRangeSum = 0;
    let counterVolSum = 0;

    for (let i = brkIdx; i < closed.length; i++) {
      const c = closed[i];
      if (c.time > capTime) break;
      if (count >= 24) break;

      const rng = Math.max(c.high - c.low, 0);
      const body = Math.abs(c.close - c.open);
      const vol = Number(c.volume) || 0;
      totalRange += rng;
      totalBody += body;
      count++;

      const inDir = breakout.direction === 'long' ? c.close >= c.open : c.close <= c.open;
      if (inDir) {
        dirCount++;
        dirRangeSum += rng;
        dirBodySum += body;
        dirVolSum += vol;
      } else {
        counterCount++;
        counterRangeSum += rng;
        counterVolSum += vol;
      }
    }

    if (count === 0) return null;

    const avgRange = totalRange / count;
    const avgBody = totalBody / count;
    const expansionRatio = avgRange / preBaselineAvg;
    const bodyEfficiency = totalRange > 0 ? Math.round((totalBody / totalRange) * 100) : 0;

    const dirAvgRange = dirCount > 0 ? dirRangeSum / dirCount : avgRange;
    const dirExpansionRatio = dirAvgRange / preBaselineAvg;
    const dirBodyEfficiency = dirRangeSum > 0 ? Math.round((dirBodySum / dirRangeSum) * 100) : bodyEfficiency;
    const counterAvgRange = counterCount > 0 ? counterRangeSum / counterCount : 0;
    const impulseDominance = counterAvgRange > 0 ? dirAvgRange / counterAvgRange : (dirCount > 0 ? 2.0 : 1.0);

    let regime = 'normal';
    let label = 'Normal';
    let p2Delta = 0;
    let p3Bonus = 0;

    if (
      (expansionRatio >= 1.22 && bodyEfficiency >= 50) ||
      (dirExpansionRatio >= 1.28 && dirBodyEfficiency >= 55 && impulseDominance >= 1.15)
    ) {
      regime = 'strong_expansion';
      label = 'Expansión Fuerte';
      p2Delta = 1;
      p3Bonus = 1;
    } else if (counterCount > 0 && dirExpansionRatio >= 1.0 && impulseDominance >= 1.25 && dirBodyEfficiency >= 48) {
      regime = 'healthy_pullback';
      label = 'Impulso Sano + Pullback Controlado';
      p2Delta = 0;
      p3Bonus = 1;
    } else if (
      (expansionRatio < 0.72 && dirExpansionRatio < 0.85) ||
      (bodyEfficiency < 34 && impulseDominance < 0.95)
    ) {
      regime = 'weak_compression';
      label = 'Compresión / Falta de Desplazamiento';
      p2Delta = -1;
      p3Bonus = 0;
    }

    const ratioFixed = Number(expansionRatio.toFixed(2));
    const avgRangeFixed = Number(avgRange.toFixed(2));
    const brkVolFixed = Number(breakoutVolRatio.toFixed(2));
    const dirAvgVol = dirCount > 0 ? dirVolSum / dirCount : preVolAvg;
    const counterAvgVol = counterCount > 0 ? counterVolSum / counterCount : 0;
    const pullbackVolDryRatio = (counterCount > 0 && dirAvgVol > 0) ? counterAvgVol / dirAvgVol : null;
    const hasPullbackVolDryUp = pullbackVolDryRatio !== null && pullbackVolDryRatio <= 0.78;

    const volConfluences = [];
    if (breakoutVolRatio >= 1.35) {
      volConfluences.push(`📊 Ruptura ORB con Volumen Institucional (${brkVolFixed}x)`);
      p3Bonus = Math.min(2, p3Bonus + 1);
    } else if (breakoutVolRatio > 0 && breakoutVolRatio < 0.65) {
      volConfluences.push(`⚠️ Ruptura ORB con bajo volumen (${brkVolFixed}x · Riesgo Fakeout)`);
      if (p2Delta > 0) p2Delta = 0;
    }
    if (hasPullbackVolDryUp) {
      volConfluences.push(`📊 Secado de Volumen en Pullback ${tfLabel} (${Math.round(pullbackVolDryRatio * 100)}% del impulso)`);
      p3Bonus = Math.min(2, p3Bonus + 1);
    }

    return {
      timeframe: tfLabel,
      candleCount: count,
      avgRange: avgRangeFixed,
      avgBody: Number(avgBody.toFixed(2)),
      preBaselineAvg: Number(preBaselineAvg.toFixed(2)),
      expansionRatio: ratioFixed,
      bodyEfficiency,
      breakoutVolRatio: brkVolFixed,
      hasPullbackVolDryUp,
      volConfluences,
      dirCount,
      counterCount,
      dirAvgRange: Number(dirAvgRange.toFixed(2)),
      dirExpansionRatio: Number(dirExpansionRatio.toFixed(2)),
      impulseDominance: Number(impulseDominance.toFixed(2)),
      regime,
      label,
      p2Delta,
      p3Bonus,
      summaryText: `Velas post-ORB (${count}v ${tfLabel}): Prom. $${avgRangeFixed} (${ratioFixed}x ATR · Vol. ruptura ${brkVolFixed}x · Cuerpo ${bodyEfficiency}%) — ${label}`
    };
  }

  /**
   * Priority 1 Evaluator: 1,000-candle Macro Trend + Current 15m Trend + Lower Timeframe (5m/1m) Accompaniment + Predominant Volume
   */
  function evaluatePriority1Context(direction, macroContext) {
    const {
      primaryTrend = 'neutral',
      current15mTrend = 'neutral',
      ltf5m = null,
      ltf1m = null,
      volumeBias = 'neutral',
      buyPercent = '50.0',
      sellPercent = '50.0'
    } = macroContext || {};
    const targetBias = direction === 'long' ? 'bullish' : 'bearish';
    const oppBias = direction === 'long' ? 'bearish' : 'bullish';

    const trendAligned = primaryTrend === targetBias;
    const volAligned = volumeBias === targetBias;
    const trendOpposed = primaryTrend === oppBias;
    const volOpposed = volumeBias === oppBias;
    const current15mOpposed = current15mTrend === oppBias;
    const ltf5mOpposed = !!(ltf5m && ltf5m.status === 'counter');
    const ltf1mOpposed = !!(ltf1m && ltf1m.status === 'counter');
    const ltfAligned = (!ltf5m || ltf5m.status === 'aligned') && (!ltf1m || ltf1m.status !== 'counter');

    const trendText = primaryTrend === 'bullish' ? 'Alcista' : primaryTrend === 'bearish' ? 'Bajista' : 'Neutral';
    const cur15Text = current15mTrend === 'bullish' ? 'Alcista' : current15mTrend === 'bearish' ? 'Bajista' : 'Neutral';
    const volText = volumeBias === 'bullish'
      ? `Comprador (${buyPercent}%)`
      : volumeBias === 'bearish'
      ? `Vendedor (${sellPercent}%)`
      : 'Equilibrado';

    if (trendOpposed || volOpposed || current15mOpposed || ltf5mOpposed || ltf1mOpposed) {
      let opposeDetail = `Tendencia Macro ${trendText} · Actual 15m ${cur15Text} · Vol ${volText}`;
      if (ltf5mOpposed || ltf1mOpposed) {
        opposeDetail += ' · LTF (5m/1m) en contra';
      }
      return {
        status: 'counter',
        weight: 0,
        badge: 'EN CONTRA P1/LTF',
        shortBadge: '⚠ CONTRA P1/LTF',
        summary: `EN CONTRA del Flujo Multi-TF: ${opposeDetail}`,
        primaryTrend,
        current15mTrend,
        ltfAligned: false,
        volumeBias
      };
    }

    if (trendAligned && volAligned && ltfAligned) {
      return {
        status: 'aligned',
        weight: 100,
        badge: 'A FAVOR P1 + LTF',
        shortBadge: '✓ A FAVOR',
        summary: `A FAVOR de Tendencia Macro + Actual 15m + LTF (5m/1m) (${trendText}) y Volumen (${volText})`,
        primaryTrend,
        current15mTrend,
        ltfAligned: true,
        volumeBias
      };
    }

    return {
      status: 'partial',
      weight: 50,
      badge: 'P1 MIXTO',
      shortBadge: '◐ MIXTO P1',
      summary: `Contexto Multi-TF Parcial: Macro ${trendText} · Actual 15m ${cur15Text} · Volumen ${volText}`,
      primaryTrend,
      current15mTrend,
      ltfAligned,
      volumeBias
    };
  }

  /**
   * Priority 3 Evaluator: Secondary Synergy with SMC/ICT POIs
   */
  function evaluateSMCSynergy(direction, entryPrice, smcContext) {
    const items = [];
    let bonusScore = 0;
    if (!smcContext) return { items, bonusScore };

    const { obs = [], fvgs = [], pd = null, structure = null } = smcContext;
    const tolerance = entryPrice * 0.003;

    if (direction === 'long') {
      const nearBullOB = obs.some(
        ob => ob.type === 'ob_bullish' && entryPrice >= ob.bottom - tolerance && entryPrice <= ob.top + tolerance
      );
      const nearBullFVG = fvgs.some(
        f => f.type === 'fvg_bullish' && entryPrice >= f.bottom - tolerance && entryPrice <= f.top + tolerance
      );
      const hasBullBOS = structure && [...(structure.bos || []), ...(structure.choch || [])]
        .slice(-3)
        .some(b => b.type && b.type.includes('bullish'));

      if (nearBullOB) {
        bonusScore += 1;
        items.push('SMC: Apoyo OB Alcista');
      }
      if (nearBullFVG) {
        bonusScore += 1;
        items.push('SMC: Confluencia FVG Alcista');
      }
      if (pd && pd.position === 'discount') {
        bonusScore += 1;
        items.push('SMC: Zona Descuento');
      }
      if (hasBullBOS && !nearBullOB && !nearBullFVG) {
        bonusScore += 1;
        items.push('SMC: BOS/CHoCH Alcista');
      }
    } else {
      const nearBearOB = obs.some(
        ob => ob.type === 'ob_bearish' && entryPrice >= ob.bottom - tolerance && entryPrice <= ob.top + tolerance
      );
      const nearBearFVG = fvgs.some(
        f => f.type === 'fvg_bearish' && entryPrice >= f.bottom - tolerance && entryPrice <= f.top + tolerance
      );
      const hasBearBOS = structure && [...(structure.bos || []), ...(structure.choch || [])]
        .slice(-3)
        .some(b => b.type && b.type.includes('bearish'));

      if (nearBearOB) {
        bonusScore += 1;
        items.push('SMC: Apoyo OB Bajista');
      }
      if (nearBearFVG) {
        bonusScore += 1;
        items.push('SMC: Confluencia FVG Bajista');
      }
      if (pd && pd.position === 'premium') {
        bonusScore += 1;
        items.push('SMC: Zona Premium');
      }
      if (hasBearBOS && !nearBearOB && !nearBearFVG) {
        bonusScore += 1;
        items.push('SMC: BOS/CHoCH Bajista');
      }
    }

    return {
      items,
      bonusScore: Math.min(2, bonusScore)
    };
  }

  function findORBTarget(entryPrice, direction, orbSession, smcContext) {
    const orbSize = Math.max(orbSession.orbHigh - orbSession.orbLow, entryPrice * 0.002);
    const candidates = [];
    const maxCapDist = Math.max(orbSize * 3.5, entryPrice * 0.03);

    if (direction === 'long') {
      candidates.push(orbSession.orbHigh + orbSize * 1.5);
      candidates.push(orbSession.orbHigh + orbSize * 2.0);
      if (smcContext) {
        for (const liq of (smcContext.liquidity || [])) {
          if (liq.type && liq.type.includes('high') && liq.price > entryPrice + orbSize * 0.8 && liq.price <= entryPrice + maxCapDist) {
            candidates.push(liq.price);
          }
        }
        for (const mz of (smcContext.macroZones || [])) {
          if ((mz.key === 'liq_high' || mz.key === 'fvg_bear') && mz.bottom > entryPrice + orbSize * 0.8 && mz.bottom <= entryPrice + maxCapDist) {
            candidates.push(mz.bottom);
          }
        }
      }
      candidates.sort((a, b) => a - b);
    } else {
      candidates.push(orbSession.orbLow - orbSize * 1.5);
      candidates.push(orbSession.orbLow - orbSize * 2.0);
      if (smcContext) {
        for (const liq of (smcContext.liquidity || [])) {
          if (liq.type && liq.type.includes('low') && liq.price < entryPrice - orbSize * 0.8 && liq.price >= entryPrice - maxCapDist) {
            candidates.push(liq.price);
          }
        }
        for (const mz of (smcContext.macroZones || [])) {
          if ((mz.key === 'liq_low' || mz.key === 'fvg_bull') && mz.top < entryPrice - orbSize * 0.8 && mz.top >= entryPrice - maxCapDist) {
            candidates.push(mz.top);
          }
        }
      }
      candidates.sort((a, b) => b - a);
    }

    const minMove = Math.max(orbSize * 1.0, entryPrice * 0.0025);
    const valid = candidates.filter(t => Math.abs(t - entryPrice) >= minMove);
    return valid.length > 0 ? valid[0] : candidates[0];
  }

  /**
   * Step 1: Detect Daily Opening Ranges on 15m candles
   */
  function detectOpeningRanges15m(candles15m, config) {
    if (!Array.isArray(candles15m) || candles15m.length === 0) return [];

    const sessions = [];
    const seenDays = new Set();

    for (let i = 0; i < candles15m.length; i++) {
      const c = candles15m[i];
      const meta = getCandleTimeMeta(c.time, config);

      if (!config.includeWeekends && meta.isWeekend) continue;
      if (!meta.isOpeningCandle) continue;
      if (seenDays.has(meta.dayKey)) continue;
      seenDays.add(meta.dayKey);

      const orbHigh = c.high;
      const orbLow = c.low;
      const orbMid = (orbHigh + orbLow) / 2;
      const orbSize = orbHigh - orbLow;
      const rangeEndTime = c.time + 15 * 60; // 09:45 NY
      const sessionEndTime = c.time + config.sessionWindowMinutes * 60; // e.g., 16:00 NY
      const visualEndTime = c.time + 22 * 3600;

      sessions.push({
        dayKey: meta.dayKey,
        shortDate: meta.shortDate,
        openTime: c.time,
        rangeEndTime,
        sessionEndTime,
        visualEndTime,
        orbHigh,
        orbLow,
        orbMid,
        orbSize,
        orbSizePct: c.open > 0 ? Number(((orbSize / c.open) * 100).toFixed(2)) : 0,
        openPrice: c.open,
        closePrice: c.close,
        volume: c.volume,
        isRangeClosed: c.closed !== false,
        isWeekend: meta.isWeekend,
        nyLabel: meta.nyLabel,
        clLabel: meta.clLabel,
        tzName: meta.ny.tzName || 'ET',
        status: c.closed === false ? 'forming_range' : 'awaiting_breakout_5m',
        cycleCompleted: false,
        cycleCompletedDirection: null,
        cycleCompletedTime: null,
        choppyLocked: false,
        unconfirmedTouches: [],
        breakouts5m: [],
        entries1m: []
      });
    }

    for (let i = 0; i < sessions.length - 1; i++) {
      sessions[i].visualEndTime = Math.min(sessions[i].visualEndTime, sessions[i + 1].openTime - 900);
    }

    return sessions;
  }

  /**
   * Step 2: Detect 5m Confirmed Breakouts with Institutional Single-Cycle ("One Good Move") Lifecycle:
   *  - Once a breakout achieves real expansion (>= 1.0x ORB range beyond boundary), it is FULFILLED (`fulfilled = true`).
   *    Subsequent mean-reversion back into the ORB never retroactively overwrites it as a Fakeout, and the ORB cycle
   *    is locked for the rest of the session (`session.cycleCompleted = true`) so late opposite-side crossings are NOT traded as ORB.
   *  - If the 1st breakout fails BEFORE expanding (true Fakeout / Judas Swing), the range remains active for ONE opposite-side
   *    Reversal Breakout (`isReversalAfterFakeout = true`). If both sides fail without expanding, the day locks as choppy.
   */
  function detectBreakouts5m(session, candles5m) {
    if (!session.isRangeClosed || !Array.isArray(candles5m) || candles5m.length < 10) return;

    const closed5m = getClosedCandles(candles5m);
    let activeDirection = null;
    const minFulfillDist = Math.max(session.orbSize * 1.0, session.openPrice * 0.0022);

    for (let i = 1; i < closed5m.length; i++) {
      const c = closed5m[i];
      if (c.time < session.rangeEndTime) continue;
      if (c.time >= session.sessionEndTime) break;

      const prev = closed5m[i - 1];
      const avgRange5m = getAvgRange(closed5m, i, 20);
      const body = Math.abs(c.close - c.open);
      const fullRange = Math.max(c.high - c.low, 1e-8);
      const upperWick = c.high - Math.max(c.open, c.close);
      const lowerWick = Math.min(c.open, c.close) - c.low;
      const minBuffer = Math.max(session.orbSize * 0.04, avgRange5m * 0.08);
      // Strict fakeout threshold: if 5m closes >15% back inside the ORB range BEFORE fulfilling expansion, it failed (fakeout)
      const longFakeoutFloor5m = session.orbHigh - session.orbSize * 0.15;
      const shortFakeoutCeil5m = session.orbLow + session.orbSize * 0.15;

      // 1. Update excursion & check fulfillment / fakeout on existing 5m breakouts
      for (const brk of session.breakouts5m) {
        if (c.time < brk.time) continue;

        if (!brk.invalidated) {
          if (brk.direction === 'long') {
            brk.maxExcursionPrice = Math.max(brk.maxExcursionPrice || brk.high, c.high);
            if (!brk.fulfilled && (brk.maxExcursionPrice - session.orbHigh) >= minFulfillDist) {
              brk.fulfilled = true;
              brk.fulfilledTime = brk.fulfilledTime || c.time;
              session.cycleCompleted = true;
              session.cycleCompletedDirection = 'long';
              session.cycleCompletedTime = session.cycleCompletedTime || c.time;
            }
          } else {
            brk.maxExcursionPrice = Math.min(brk.maxExcursionPrice || brk.low, c.low);
            if (!brk.fulfilled && (session.orbLow - brk.maxExcursionPrice) >= minFulfillDist) {
              brk.fulfilled = true;
              brk.fulfilledTime = brk.fulfilledTime || c.time;
              session.cycleCompleted = true;
              session.cycleCompletedDirection = 'short';
              session.cycleCompletedTime = session.cycleCompletedTime || c.time;
            }
          }
        }

        // Only mark Fakeout if price re-enters the ORB BEFORE the breakout fulfilled its impulse!
        if (!brk.invalidated && !brk.fulfilled && c.time > brk.time) {
          if (brk.direction === 'long' && c.close < longFakeoutFloor5m) {
            brk.invalidated = true;
            brk.invalidatedTime = c.time;
            if (activeDirection === 'long') activeDirection = null;
          } else if (brk.direction === 'short' && c.close > shortFakeoutCeil5m) {
            brk.invalidated = true;
            brk.invalidatedTime = c.time;
            if (activeDirection === 'short') activeDirection = null;
          }
        }
      }

      // If both sides already fake-broke without expanding, lock session as choppy day (max 2 attempts: initial + 1 reversal)
      const failedLong = session.breakouts5m.some(b => b.direction === 'long' && b.invalidated);
      const failedShort = session.breakouts5m.some(b => b.direction === 'short' && b.invalidated);
      if (failedLong && failedShort && !session.cycleCompleted) {
        session.choppyLocked = true;
        break;
      }

      // Once the daily ORB impulse has already paid out ("One Good Move"), do NOT open new opposite-side ORB breakouts
      if (session.cycleCompleted) {
        continue;
      }

      if (activeDirection === 'long' && c.close < longFakeoutFloor5m) {
        activeDirection = null;
      } else if (activeDirection === 'short' && c.close > shortFakeoutCeil5m) {
        activeDirection = null;
      }

      // Bullish 5m Breakout above ORB High (only if Long hasn't already attempted and failed today)
      if (activeDirection !== 'long' && !session.breakouts5m.some(b => b.direction === 'long')) {
        const impulseBreak =
          c.close > session.orbHigh + minBuffer &&
          c.close > c.open &&
          body >= avgRange5m * 0.25 &&
          upperWick / fullRange <= 0.45;

        const twoBarHold =
          prev.time >= session.rangeEndTime &&
          prev.close > session.orbHigh &&
          c.close > session.orbHigh &&
          c.close >= prev.close &&
          c.close > c.open;

        if (impulseBreak || twoBarHold) {
          activeDirection = 'long';
          const priorOppositeFake = session.breakouts5m.some(b => b.direction === 'short' && b.invalidated && !b.fulfilled);
          const brkObj = {
            direction: 'long',
            time: c.time,
            confirmCloseTime: c.time + 5 * 60,
            closePrice: c.close,
            openPrice: c.open,
            high: c.high,
            low: c.low,
            maxExcursionPrice: c.high,
            confirmType: impulseBreak ? 'impulse_close_5m' : 'two_bar_hold_5m',
            isReversalAfterFakeout: priorOppositeFake,
            fulfilled: (c.high - session.orbHigh) >= minFulfillDist,
            fulfilledTime: (c.high - session.orbHigh) >= minFulfillDist ? c.time : null,
            invalidated: false
          };
          if (brkObj.fulfilled) {
            session.cycleCompleted = true;
            session.cycleCompletedDirection = 'long';
            session.cycleCompletedTime = c.time;
          }
          session.breakouts5m.push(brkObj);
          continue;
        } else if (c.high > session.orbHigh && c.close <= session.orbHigh + minBuffer) {
          session.unconfirmedTouches.push({
            direction: 'long',
            time: c.time,
            extremePrice: c.high,
            closePrice: c.close
          });
        }
      }

      // Bearish 5m Breakout below ORB Low (only if Short hasn't already attempted and failed today)
      if (activeDirection !== 'short' && !session.breakouts5m.some(b => b.direction === 'short')) {
        const impulseBreak =
          c.close < session.orbLow - minBuffer &&
          c.close < c.open &&
          body >= avgRange5m * 0.25 &&
          lowerWick / fullRange <= 0.45;

        const twoBarHold =
          prev.time >= session.rangeEndTime &&
          prev.close < session.orbLow &&
          c.close < session.orbLow &&
          c.close <= prev.close &&
          c.close < c.open;

        if (impulseBreak || twoBarHold) {
          activeDirection = 'short';
          const priorOppositeFake = session.breakouts5m.some(b => b.direction === 'long' && b.invalidated && !b.fulfilled);
          const brkObj = {
            direction: 'short',
            time: c.time,
            confirmCloseTime: c.time + 5 * 60,
            closePrice: c.close,
            openPrice: c.open,
            high: c.high,
            low: c.low,
            maxExcursionPrice: c.low,
            confirmType: impulseBreak ? 'impulse_close_5m' : 'two_bar_hold_5m',
            isReversalAfterFakeout: priorOppositeFake,
            fulfilled: (session.orbLow - c.low) >= minFulfillDist,
            fulfilledTime: (session.orbLow - c.low) >= minFulfillDist ? c.time : null,
            invalidated: false
          };
          if (brkObj.fulfilled) {
            session.cycleCompleted = true;
            session.cycleCompletedDirection = 'short';
            session.cycleCompletedTime = c.time;
          }
          session.breakouts5m.push(brkObj);
          continue;
        } else if (c.low < session.orbLow && c.close >= session.orbLow - minBuffer) {
          session.unconfirmedTouches.push({
            direction: 'short',
            time: c.time,
            extremePrice: c.low,
            closePrice: c.close
          });
        }
      }
    }

    if (session.cycleCompleted) {
      session.status = 'cycle_completed';
    } else if (session.choppyLocked) {
      session.status = 'choppy_locked';
    } else if (session.breakouts5m.some(b => !b.invalidated)) {
      session.status = 'breakout_confirmed_5m';
    } else if (session.unconfirmedTouches.length > 0) {
      session.status = 'wick_touch_unconfirmed';
    }
  }

  function computeCausalEMA(candles, endIdx, period = 20) {
    if (!candles || endIdx < 0) return null;
    const start = Math.max(0, endIdx - period * 3);
    const k = 2 / (period + 1);
    let ema = candles[start].close;
    for (let i = start + 1; i <= endIdx; i++) {
      ema = candles[i].close * k + ema * (1 - k);
    }
    return ema;
  }

  /**
   * Step 3: Refine & Trigger 1m Entry Execution (with strict Fakeout invalidation & LTF 1m accompaniment)
   */
  function detectEntries1m(session, candles1m, config, macroContext, smcContext) {
    if (!Array.isArray(candles1m) || candles1m.length < 20 || session.breakouts5m.length === 0) return;

    const closed1m = getClosedCandles(candles1m);
    if (closed1m.length === 0) return;
    const earliest1mTime = closed1m[0].time;

    // Strict ORB fakeout boundaries: if price closes >20% back inside the ORB range (or wicks >=38% toward ORB 50%),
    // it is a FAKEOUT (Falso Rompimiento) — never enter in the middle of the range, and invalidate immediately!
    const longCloseFakeout1m = session.orbHigh - session.orbSize * 0.20;
    const longWickFakeout1m = session.orbHigh - session.orbSize * 0.38;
    const shortCloseFakeout1m = session.orbLow + session.orbSize * 0.20;
    const shortWickFakeout1m = session.orbLow + session.orbSize * 0.38;

    for (const brk of session.breakouts5m) {
      if (brk.confirmCloseTime < earliest1mTime - 600) continue;

      const maxExecTime = brk.confirmCloseTime + config.executionWindowMinutes * 60;
      let pauseOrPullbackSeen = false;
      let pullbackExtreme = brk.direction === 'long' ? brk.low : brk.high;
      let microSwingHigh = brk.high;
      let microSwingLow = brk.low;
      let triggeredEntryObj = null;

      for (let i = 1; i < closed1m.length; i++) {
        const c = closed1m[i];
        if (c.time < brk.confirmCloseTime) continue;

        // If an entry already triggered on this breakout, keep monitoring subsequent 1m bars for fakeout / SL / TP / impulse fulfillment!
        if (triggeredEntryObj) {
          const riskDist = Math.max(Math.abs(triggeredEntryObj.entry - triggeredEntryObj.sl), 1e-6);
          const minImpulse1m = Math.max(session.orbSize * 0.85, riskDist * 1.15);
          if (brk.direction === 'long') {
            triggeredEntryObj.maxFavorablePrice = Math.max(triggeredEntryObj.maxFavorablePrice || triggeredEntryObj.entry, c.high);
            if (
              !triggeredEntryObj.impulseFulfilled &&
              ((triggeredEntryObj.maxFavorablePrice - session.orbHigh) >= session.orbSize * 1.0 ||
               (triggeredEntryObj.maxFavorablePrice - triggeredEntryObj.entry) >= minImpulse1m)
            ) {
              triggeredEntryObj.impulseFulfilled = true;
              brk.fulfilled = true;
              brk.fulfilledTime = brk.fulfilledTime || c.time;
              session.cycleCompleted = true;
              session.cycleCompletedDirection = 'long';
              session.cycleCompletedTime = session.cycleCompletedTime || c.time;
            }
            if (c.high >= triggeredEntryObj.tp) {
              triggeredEntryObj.resolved = true;
              triggeredEntryObj.resolvedReason = 'hit_tp';
              triggeredEntryObj.impulseFulfilled = true;
              brk.fulfilled = true;
              brk.fulfilledTime = brk.fulfilledTime || c.time;
              session.cycleCompleted = true;
              session.cycleCompletedDirection = 'long';
              session.cycleCompletedTime = session.cycleCompletedTime || c.time;
              break;
            }
            if (c.low <= triggeredEntryObj.sl) {
              triggeredEntryObj.resolved = true;
              triggeredEntryObj.resolvedReason = triggeredEntryObj.impulseFulfilled ? 'reversed_after_impulse' : 'hit_sl';
              if (!triggeredEntryObj.impulseFulfilled && !brk.fulfilled) {
                brk.invalidated = true;
                brk.invalidatedTime = c.time;
              }
              break;
            }
            if (!triggeredEntryObj.impulseFulfilled && !brk.fulfilled && (c.close < longCloseFakeout1m || c.low < longWickFakeout1m)) {
              triggeredEntryObj.invalidated = true;
              triggeredEntryObj.invalidatedReason = 'fakeout_reentered_range';
              brk.invalidated = true;
              brk.invalidatedTime = c.time;
              break;
            }
          } else {
            triggeredEntryObj.maxFavorablePrice = Math.min(triggeredEntryObj.maxFavorablePrice || triggeredEntryObj.entry, c.low);
            if (
              !triggeredEntryObj.impulseFulfilled &&
              ((session.orbLow - triggeredEntryObj.maxFavorablePrice) >= session.orbSize * 1.0 ||
               (triggeredEntryObj.entry - triggeredEntryObj.maxFavorablePrice) >= minImpulse1m)
            ) {
              triggeredEntryObj.impulseFulfilled = true;
              brk.fulfilled = true;
              brk.fulfilledTime = brk.fulfilledTime || c.time;
              session.cycleCompleted = true;
              session.cycleCompletedDirection = 'short';
              session.cycleCompletedTime = session.cycleCompletedTime || c.time;
            }
            if (c.low <= triggeredEntryObj.tp) {
              triggeredEntryObj.resolved = true;
              triggeredEntryObj.resolvedReason = 'hit_tp';
              triggeredEntryObj.impulseFulfilled = true;
              brk.fulfilled = true;
              brk.fulfilledTime = brk.fulfilledTime || c.time;
              session.cycleCompleted = true;
              session.cycleCompletedDirection = 'short';
              session.cycleCompletedTime = session.cycleCompletedTime || c.time;
              break;
            }
            if (c.high >= triggeredEntryObj.sl) {
              triggeredEntryObj.resolved = true;
              triggeredEntryObj.resolvedReason = triggeredEntryObj.impulseFulfilled ? 'reversed_after_impulse' : 'hit_sl';
              if (!triggeredEntryObj.impulseFulfilled && !brk.fulfilled) {
                brk.invalidated = true;
                brk.invalidatedTime = c.time;
              }
              break;
            }
            if (!triggeredEntryObj.impulseFulfilled && !brk.fulfilled && (c.close > shortCloseFakeout1m || c.high > shortWickFakeout1m)) {
              triggeredEntryObj.invalidated = true;
              triggeredEntryObj.invalidatedReason = 'fakeout_reentered_range';
              brk.invalidated = true;
              brk.invalidatedTime = c.time;
              break;
            }
          }
          continue;
        }

        if (c.time > maxExecTime) break;
        if (brk.invalidated && (!brk.invalidatedTime || c.time >= brk.invalidatedTime)) break;

        const prev = closed1m[i - 1];
        const avgRange1m = getAvgRange(closed1m, i, 20);
        const ema20_1m = computeCausalEMA(closed1m, i, 20);
        const body = Math.abs(c.close - c.open);

        if (brk.direction === 'long') {
          if (c.close < longCloseFakeout1m || c.low < longWickFakeout1m) {
            brk.invalidated = true;
            brk.invalidatedTime = c.time;
            break;
          }

          pullbackExtreme = Math.min(pullbackExtreme, c.low);
          const retestZoneTop = session.orbHigh + Math.max(session.orbSize * 0.18, avgRange1m * 0.8);
          const retestZoneFloor = session.orbHigh - session.orbSize * 0.15;

          if (c.close <= c.open || c.low <= retestZoneTop) {
            pauseOrPullbackSeen = true;
          }

          // LTF 1m accompaniment: trigger candle must close strictly ABOVE ORB High AND with 1m EMA20 support
          const ltf1mAccompanies = ema20_1m === null || c.close >= ema20_1m * 0.9995;

          const isRetestTrigger =
            ltf1mAccompanies &&
            (c.low <= retestZoneTop || prev.low <= retestZoneTop) &&
            c.low >= retestZoneFloor &&
            prev.low >= longWickFakeout1m &&
            c.close > session.orbHigh &&
            c.close > c.open &&
            body >= avgRange1m * 0.22 &&
            c.close >= prev.high;

          const maxExtension = session.orbHigh + Math.max(session.orbSize * 0.75, avgRange1m * 4.0);
          const isContinuationTrigger =
            ltf1mAccompanies &&
            pauseOrPullbackSeen &&
            c.close > microSwingHigh &&
            c.close > session.orbHigh &&
            c.close <= maxExtension &&
            c.close > c.open &&
            body >= avgRange1m * 0.35;

          microSwingHigh = Math.max(microSwingHigh, c.high);

          if (isRetestTrigger || isContinuationTrigger) {
            const volDyn1m = (typeof SMC !== 'undefined' && SMC.evaluateVolumeBarDynamics)
              ? SMC.evaluateVolumeBarDynamics(closed1m, 'long', { atIndex: i })
              : null;
            if (volDyn1m && volDyn1m.blockEntry) {
              continue;
            }
            const entryPrice = c.close;
            const structuralFloor = Math.min(pullbackExtreme, session.orbHigh - session.orbSize * 0.18);
            const cappedFloor = Math.max(longWickFakeout1m, Math.min(structuralFloor, session.orbHigh - session.orbSize * 0.08));
            const sl = cappedFloor - Math.max(avgRange1m * 0.25, entryPrice * 0.0003);
            const tp = findORBTarget(entryPrice, 'long', session, smcContext);
            const risk = Math.abs(entryPrice - sl);
            const reward = Math.abs(tp - entryPrice);
            const rr = risk > 0 ? reward / risk : 0;

            if (sl < entryPrice && tp > entryPrice && rr >= config.minRR) {
              const p1 = evaluatePriority1Context('long', macroContext);
              const triggerMode = isRetestTrigger ? 'retest_1m' : 'continuation_1m';

              brk.triggered1m = true;
              triggeredEntryObj = {
                direction: 'long',
                time: c.time,
                entry: entryPrice,
                sl,
                tp,
                rr: Number(rr.toFixed(2)),
                triggerMode,
                breakout5mTime: brk.time,
                isReversalAfterFakeout: !!brk.isReversalAfterFakeout,
                orbHigh: session.orbHigh,
                orbLow: session.orbLow,
                dayKey: session.dayKey,
                invalidated: false,
                resolved: false,
                impulseFulfilled: !!brk.fulfilled,
                maxFavorablePrice: c.high,
                volBarLabels: volDyn1m ? volDyn1m.p3Labels : [],
                volBarBonus: volDyn1m ? volDyn1m.p3Bonus : 0,
                p1
              };
              session.entries1m.push(triggeredEntryObj);
              session.status = session.cycleCompleted ? 'cycle_completed' : 'entry_triggered_1m';
            }
          }
        } else {
          if (c.close > shortCloseFakeout1m || c.high > shortWickFakeout1m) {
            brk.invalidated = true;
            brk.invalidatedTime = c.time;
            break;
          }

          pullbackExtreme = Math.max(pullbackExtreme, c.high);
          const retestZoneBottom = session.orbLow - Math.max(session.orbSize * 0.18, avgRange1m * 0.8);
          const retestZoneCeil = session.orbLow + session.orbSize * 0.15;

          if (c.close >= c.open || c.high >= retestZoneBottom) {
            pauseOrPullbackSeen = true;
          }

          // LTF 1m accompaniment: trigger candle must close strictly BELOW ORB Low AND with 1m EMA20 bearish alignment
          const ltf1mAccompanies = ema20_1m === null || c.close <= ema20_1m * 1.0005;

          const isRetestTrigger =
            ltf1mAccompanies &&
            (c.high >= retestZoneBottom || prev.high >= retestZoneBottom) &&
            c.high <= retestZoneCeil &&
            prev.high <= shortWickFakeout1m &&
            c.close < session.orbLow &&
            c.close < c.open &&
            body >= avgRange1m * 0.22 &&
            c.close <= prev.low;

          const maxExtension = session.orbLow - Math.max(session.orbSize * 0.75, avgRange1m * 4.0);
          const isContinuationTrigger =
            ltf1mAccompanies &&
            pauseOrPullbackSeen &&
            c.close < microSwingLow &&
            c.close < session.orbLow &&
            c.close >= maxExtension &&
            c.close < c.open &&
            body >= avgRange1m * 0.35;

          microSwingLow = Math.min(microSwingLow, c.low);

          if (isRetestTrigger || isContinuationTrigger) {
            const volDyn1m = (typeof SMC !== 'undefined' && SMC.evaluateVolumeBarDynamics)
              ? SMC.evaluateVolumeBarDynamics(closed1m, 'short', { atIndex: i })
              : null;
            if (volDyn1m && volDyn1m.blockEntry) {
              continue;
            }
            const entryPrice = c.close;
            const structuralCeiling = Math.max(pullbackExtreme, session.orbLow + session.orbSize * 0.18);
            const cappedCeiling = Math.min(shortWickFakeout1m, Math.max(structuralCeiling, session.orbLow + session.orbSize * 0.08));
            const sl = cappedCeiling + Math.max(avgRange1m * 0.25, entryPrice * 0.0003);
            const tp = findORBTarget(entryPrice, 'short', session, smcContext);
            const risk = Math.abs(sl - entryPrice);
            const reward = Math.abs(entryPrice - tp);
            const rr = risk > 0 ? reward / risk : 0;

            if (sl > entryPrice && tp < entryPrice && rr >= config.minRR) {
              const p1 = evaluatePriority1Context('short', macroContext);
              const triggerMode = isRetestTrigger ? 'retest_1m' : 'continuation_1m';

              brk.triggered1m = true;
              triggeredEntryObj = {
                direction: 'short',
                time: c.time,
                entry: entryPrice,
                sl,
                tp,
                rr: Number(rr.toFixed(2)),
                triggerMode,
                breakout5mTime: brk.time,
                isReversalAfterFakeout: !!brk.isReversalAfterFakeout,
                orbHigh: session.orbHigh,
                orbLow: session.orbLow,
                dayKey: session.dayKey,
                invalidated: false,
                resolved: false,
                impulseFulfilled: !!brk.fulfilled,
                maxFavorablePrice: c.low,
                volBarLabels: volDyn1m ? volDyn1m.p3Labels : [],
                volBarBonus: volDyn1m ? volDyn1m.p3Bonus : 0,
                p1
              };
              session.entries1m.push(triggeredEntryObj);
              session.status = session.cycleCompleted ? 'cycle_completed' : 'entry_triggered_1m';
            }
          }
        }
      }
    }

    if (session.cycleCompleted) {
      session.status = 'cycle_completed';
    } else if (session.choppyLocked) {
      session.status = 'choppy_locked';
    } else if (session.breakouts5m.every(b => b.invalidated) && session.breakouts5m.length > 0) {
      session.status = 'awaiting_breakout_5m';
    }
  }

  /**
   * Build full Priority-Ranked ORB Signals (P1 > P2 > P3)
   */
  function buildSignalFromEntry(entry, session, patterns15m, smcContext, macroContext) {
    const p1 = entry.p1;
    const macro = macroContext || {};
    const isRetest = entry.triggerMode === 'retest_1m';
    const baseP2Score = isRetest ? 4 : 3;
    const revPrefix = entry.isReversalAfterFakeout ? 'Reversión tras Fakeout (Judas Swing) · ' : '';
    const baseP2Label = revPrefix + (isRetest
      ? 'ORB 15m + Ruptura 5m + Retest 1m confirmado'
      : 'ORB 15m + Ruptura 5m + Continuación 1m');

    const postStats = entry.postBreakoutStats || null;
    const p2Delta = postStats ? postStats.p2Delta : 0;
    const p2Score = Math.max(1, Math.min(4, baseP2Score + p2Delta));
    const p2Items = [baseP2Label];
    if (postStats) {
      const icon = postStats.regime === 'strong_expansion' ? '⚡' : postStats.regime === 'weak_compression' ? '⚠️' : '📏';
      p2Items.push(`${icon} ${postStats.summaryText}`);
    }
    const p2Label = postStats
      ? `${baseP2Label} · Prom. velas $${postStats.avgRange} (${postStats.expansionRatio}x · ${postStats.label})`
      : baseP2Label;

    const secPatterns = (typeof SMC !== 'undefined' && SMC.getSecondaryPatternConfluence)
      ? SMC.getSecondaryPatternConfluence(patterns15m, entry.direction)
      : { bonusScore: 0, labels: [] };
    const smcSynergy = evaluateSMCSynergy(entry.direction, entry.entry, smcContext);

    const p3Items = [...smcSynergy.items, ...secPatterns.labels];
    if (entry.isReversalAfterFakeout) {
      p3Items.unshift('ORB Liquidez: Trampa previa al lado opuesto (Failed Breakout Reversal)');
    }
    if (postStats && postStats.regime === 'healthy_pullback') {
      p3Items.push(`ORB Micro: Impulso ${postStats.impulseDominance}x mayor que velas de retroceso`);
    }
    if (postStats && Array.isArray(postStats.volConfluences)) {
      for (const vc of postStats.volConfluences) {
        if (!p3Items.includes(vc)) p3Items.push(vc);
      }
    }
    if (Array.isArray(entry.volBarLabels)) {
      for (const vl of entry.volBarLabels) {
        if (!p3Items.includes(vl)) p3Items.push(vl);
      }
    }
    const reversalBonus = entry.isReversalAfterFakeout ? 1 : 0;
    const p3Score = Math.min(
      4,
      secPatterns.bonusScore + smcSynergy.bonusScore + (postStats ? postStats.p3Bonus : 0) + (entry.volBarBonus || 0) + reversalBonus
    );

    // Priority composite rank: P1 (100/50/0) + P2*10 (10-40) + P3 (0-4)
    const rankScore = p1.weight + p2Score * 10 + p3Score;

    let confidence = 'low';
    if (p1.status === 'aligned' && p1.ltfAligned !== false && (p2Score + p3Score >= 5) && (!postStats || postStats.regime !== 'weak_compression')) {
      confidence = 'high';
    } else if (p1.status === 'aligned' || (p1.status === 'partial' && p2Score + p3Score >= 5)) {
      confidence = 'medium';
    }

    const p1Items = [
      `Tendencia Macro 1.000v: ${p1.primaryTrend === 'bullish' ? 'Alcista' : p1.primaryTrend === 'bearish' ? 'Bajista' : 'Neutral'} (${p1.badge})`,
      p1.ltfAligned
        ? `Tendencia Actual (15m) + LTF (5m/1m): Acompañando movimiento`
        : `Tendencia Actual (15m) / LTF: ${p1.current15mTrend === 'bullish' ? 'Alcista' : p1.current15mTrend === 'bearish' ? 'Bajista' : 'Mixto'}`,
      `Flujo de Volumen: ${p1.volumeBias === 'bullish' ? `Comprador (${macro.buyPercent || '50.0'}%)` : p1.volumeBias === 'bearish' ? `Vendedor (${macro.sellPercent || '50.0'}%)` : 'Equilibrado'}`
    ];

    const confluences = [
      ...p1Items.map(item => `[P1] ${item}`),
      ...p2Items.map(item => `[P2] ${item}`),
      ...p3Items.map(item => `[P3] ${item}`)
    ];

    const dirLabel = entry.direction === 'long' ? 'Long' : 'Short';
    const levelBroken = entry.direction === 'long'
      ? `ORB High ($${entry.orbHigh.toFixed(2)})`
      : `ORB Low ($${entry.orbLow.toFixed(2)})`;

    const reason =
      `[ORB] ${dirLabel}: Ruptura confirmada en 5m de ${levelBroken} + Ejecución 1m (${isRetest ? 'Retest' : 'Continuación'}). ` +
      (postStats ? `${postStats.summaryText}. ` : '') +
      `Prioridad 1: ${p1.summary}. ` +
      (p3Items.length > 0 ? `Confluencias P3: ${p3Items.join(' • ')}.` : 'Sin confluencias P3 adicionales.');

    return {
      strategy: 'ORB',
      type: entry.direction,
      entry: entry.entry,
      sl: entry.sl,
      tp: entry.tp,
      rr: entry.rr.toFixed(2),
      confidence,
      rankScore,
      priorityBreakdown: {
        p1: { ...p1, items: p1Items },
        p2: { strategy: 'ORB', score: p2Score, label: p2Label, items: p2Items, postBreakoutStats: postStats },
        p3: { score: p3Score, items: p3Items }
      },
      confluences,
      reason,
      time: entry.time,
      timeframe: '1m (ORB)',
      orbMeta: {
        dayKey: session.dayKey,
        orbHigh: session.orbHigh,
        orbLow: session.orbLow,
        breakout5mTime: entry.breakout5mTime,
        triggerMode: entry.triggerMode,
        postBreakoutStats: postStats,
        postBreakoutStats1m: entry.postBreakoutStats1m || null
      }
    };
  }

  function analyze({ candles15m, candles5m, candles1m, htfAnalysis, smcContext, configOverride }) {
    const config = configOverride ? { ...currentConfig, ...configOverride } : { ...currentConfig };

    // Build Priority 1 Multi-Timeframe Context (Macro 4H/1D + Current 15m + LTF 5m/1m + Predominant Volume)
    let primaryTrend = 'neutral';
    let current15mTrend = 'neutral';
    let volumeBias = 'neutral';
    let buyPercent = '50.0';
    let sellPercent = '50.0';

    if (typeof SMC !== 'undefined') {
      const struct15m = (smcContext && smcContext.structure) ||
        (candles15m && candles15m.length >= 30 ? SMC.analyzeStructure(candles15m, '15m') : null);
      current15mTrend = struct15m ? (struct15m.currentTrend !== 'neutral' ? struct15m.currentTrend : struct15m.trend) : 'neutral';
      const vol15m = (smcContext && smcContext.volume) ||
        (candles15m && candles15m.length >= 20 ? SMC.analyzeVolume(candles15m) : null);
      const t4h = htfAnalysis && htfAnalysis['4h'] && htfAnalysis['4h'].structure ? htfAnalysis['4h'].structure.trend : 'neutral';
      const t1d = htfAnalysis && htfAnalysis['1d'] && htfAnalysis['1d'].structure ? htfAnalysis['1d'].structure.trend : 'neutral';
      const htfTrend = t4h === t1d ? t4h : t4h;
      const gate = SMC.getDirectionalGate(candles15m || [], struct15m, htfTrend, vol15m, htfAnalysis);
      primaryTrend = gate.primaryTrend;
      volumeBias = gate.volumeBias;
      if (vol15m && vol15m.pressure) {
        buyPercent = vol15m.pressure.buyPercent;
        sellPercent = vol15m.pressure.sellPercent;
      }
    }

    const ltf5mLong = (typeof SMC !== 'undefined' && SMC.evaluateLTFAlignment) ? SMC.evaluateLTFAlignment(candles5m, 'long') : null;
    const ltf5mShort = (typeof SMC !== 'undefined' && SMC.evaluateLTFAlignment) ? SMC.evaluateLTFAlignment(candles5m, 'short') : null;
    const ltf1mLong = (typeof SMC !== 'undefined' && SMC.evaluateLTFAlignment) ? SMC.evaluateLTFAlignment(candles1m, 'long') : null;
    const ltf1mShort = (typeof SMC !== 'undefined' && SMC.evaluateLTFAlignment) ? SMC.evaluateLTFAlignment(candles1m, 'short') : null;

    const buildDirContext = (dir) => ({
      primaryTrend,
      current15mTrend,
      ltf5m: dir === 'long' ? ltf5mLong : ltf5mShort,
      ltf1m: dir === 'long' ? ltf1mLong : ltf1mShort,
      volumeBias,
      buyPercent,
      sellPercent
    });

    const macroContext = { primaryTrend, current15mTrend, volumeBias, buyPercent, sellPercent };
    const patterns15m = (smcContext && smcContext.patterns) ||
      ((typeof SMC !== 'undefined' && candles15m && candles15m.length >= 10)
        ? SMC.detectPatterns(candles15m, smcContext && smcContext.structure)
        : null);

    const sessions = detectOpeningRanges15m(candles15m || [], config);

    for (const session of sessions) {
      detectBreakouts5m(session, candles5m || []);
      detectEntries1m(session, candles1m || [], config, macroContext, smcContext);

      for (const brk of session.breakouts5m) {
        brk.p1 = evaluatePriority1Context(brk.direction, buildDirContext(brk.direction));
        brk.postBreakoutStats = analyzePostBreakoutCandleMetrics(candles5m || [], brk, session, Infinity, '5m');
        brk.postBreakoutStats1m = analyzePostBreakoutCandleMetrics(candles1m || [], brk, session, Infinity, '1m');
      }
      for (const ent of session.entries1m) {
        const dirCtx = buildDirContext(ent.direction);
        ent.p1 = evaluatePriority1Context(ent.direction, dirCtx);
        const parentBrk = session.breakouts5m.find(b => b.time === ent.breakout5mTime) || session.breakouts5m[session.breakouts5m.length - 1];
        if (parentBrk) {
          if (parentBrk.fulfilled || ent.impulseFulfilled) {
            ent.impulseFulfilled = true;
            parentBrk.fulfilled = true;
            parentBrk.invalidated = false;
            ent.invalidated = false;
          } else if (parentBrk.invalidated) {
            ent.invalidated = true;
          }
          ent.postBreakoutStats = analyzePostBreakoutCandleMetrics(candles5m || [], parentBrk, session, ent.time + 300, '5m') || parentBrk.postBreakoutStats;
          ent.postBreakoutStats1m = analyzePostBreakoutCandleMetrics(candles1m || [], parentBrk, session, ent.time, '1m');
        }
        ent.fullSignal = buildSignalFromEntry(ent, session, patterns15m, smcContext, dirCtx);
      }
    }

    const activeSession = sessions.length > 0 ? sessions[sessions.length - 1] : null;

    // Live actionable signals: ONLY fresh, unresolved, non-fakeout 1m triggers (last 4m) where live price is STILL outside the ORB range!
    const signals = [];
    if (candles1m && candles1m.length > 0) {
      const latest1mBar = candles1m[candles1m.length - 1];
      const latest1mTime = latest1mBar.time;
      const livePrice = latest1mBar.close;
      const recentCutoff = latest1mTime - 4 * 60;

      for (const session of sessions) {
        for (const ent of session.entries1m) {
          if (ent.time < recentCutoff) continue;
          if (ent.invalidated || ent.resolved) continue;

          // Live tick check: if current forming 1m candle already re-entered the ORB range BEFORE impulse fulfillment or crossed SL/TP, block/invalidate!
          if (ent.direction === 'long') {
            if (livePrice <= ent.sl || livePrice >= ent.tp || livePrice < session.orbHigh - session.orbSize * 0.08) {
              if (!ent.impulseFulfilled && livePrice < session.orbHigh - session.orbSize * 0.18) {
                ent.invalidated = true;
                const pb = session.breakouts5m.find(b => b.time === ent.breakout5mTime);
                if (pb && !pb.fulfilled) pb.invalidated = true;
              }
              continue;
            }
          } else {
            if (livePrice >= ent.sl || livePrice <= ent.tp || livePrice > session.orbLow + session.orbSize * 0.08) {
              if (!ent.impulseFulfilled && livePrice > session.orbLow + session.orbSize * 0.18) {
                ent.invalidated = true;
                const pb = session.breakouts5m.find(b => b.time === ent.breakout5mTime);
                if (pb && !pb.fulfilled) pb.invalidated = true;
              }
              continue;
            }
          }

          if (config.strictMacroFilter && ent.p1 && ent.p1.status === 'counter') {
            continue;
          }
          if (ent.fullSignal) {
            signals.push(ent.fullSignal);
          }
        }
      }
    }

    signals.sort((a, b) => (b.rankScore || 0) - (a.rankScore || 0));

    return {
      config,
      macroContext,
      sessions,
      activeSession,
      signals
    };
  }

  /**
   * Maps any Unix timestamp (e.g. 15m open, 5m breakout, 1m entry) to the exact
   * containing candle timestamp on the currently displayed chart series so Lightweight Charts
   * renders bounded lines and markers cleanly across 1m, 5m, 15m, and 1h.
   */
  function snapTimeToCandles(targetTime, candles, maxGapSec = 3600) {
    if (!candles || candles.length === 0) return null;
    if (targetTime < candles[0].time - maxGapSec) return null;
    if (targetTime <= candles[0].time) return candles[0].time;
    const lastTime = candles[candles.length - 1].time;
    if (targetTime >= lastTime) return lastTime;

    // Binary search for largest candle.time <= targetTime
    let lo = 0;
    let hi = candles.length - 1;
    let best = candles[0].time;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = candles[mid].time;
      if (t === targetTime) return t;
      if (t < targetTime) {
        best = t;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  return {
    DEFAULT_CONFIG,
    getConfig,
    updateConfig,
    analyze,
    evaluatePriority1Context,
    analyzePostBreakoutCandleMetrics,
    snapTimeToCandles
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ORB };
}
