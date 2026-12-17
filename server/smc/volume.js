/**
 * Volume & Institutional Flow Analysis (Expanded 1,000-candle Context)
 * - Calculates Predominant Volume direction (bullish / bearish / neutral) as a Hard Filter
 * - Weights volume by close-location value (CLV), body displacement, and institutional volume spikes
 * - Uses closed candles so newly opened bars do not distort relative volume or pressure
 */

function getClosedCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const last = candles[candles.length - 1];
  if (last && last.closed === false && candles.length > 1) {
    return candles.slice(0, -1);
  }
  return candles;
}

function analyzeVolume(candles) {
  if (!candles || candles.length < 20) return null;

  const closedCandles = getClosedCandles(candles);
  const baselineSlice = closedCandles.slice(-100);
  const avgVolume = getAverageVolume(baselineSlice);

  const lastCandle = candles[candles.length - 1];
  const lastClosed = closedCandles[closedCandles.length - 1] || lastCandle;
  // Avoid 0.01x false low-volume reading in the first seconds of an unclosed bar
  const currentVolume =
    lastCandle.closed === false && lastCandle.volume < lastClosed.volume
      ? lastClosed.volume
      : lastCandle.volume;

  const relativeVolume = avgVolume > 0 ? currentVolume / avgVolume : 1;

  // Volume trend over last 20 closed candles
  const volumeTrend = getVolumeTrend(closedCandles.slice(-20));

  // Predominant institutional buying vs selling volume over 60 closed candles
  const pressure = estimatePredominantPressure(closedCandles.slice(-60));

  return {
    currentVolume,
    avgVolume: avgVolume.toFixed(2),
    relativeVolume: relativeVolume.toFixed(2),
    isHighVolume: relativeVolume > 1.5,
    isVeryHighVolume: relativeVolume > 2.5,
    volumeTrend,
    pressure,
    predominantBias: pressure.bias,
    barDynamics: evaluateVolumeBarDynamics(closedCandles, null),
    label: getVolumeLabel(relativeVolume)
  };
}

function getVolumeAtIndex(candles, index, lookback = 5) {
  const start = Math.max(0, index - lookback);
  const end = Math.min(candles.length, index + lookback);
  const slice = candles.slice(start, end);
  const avgVol = getAverageVolume(candles.slice(Math.max(0, index - 100), index));

  let zoneVolume = 0;
  for (const c of slice) {
    zoneVolume += c.volume;
  }

  const relVol = avgVol > 0 && slice.length > 0 ? (zoneVolume / slice.length) / avgVol : 1;

  return {
    zoneVolume,
    relativeVolume: relVol.toFixed(2),
    isSignificant: relVol > 1.5
  };
}

function getAverageVolume(candles) {
  if (!candles || candles.length === 0) return 0;
  let sum = 0;
  for (const c of candles) {
    sum += c.volume;
  }
  return sum / candles.length;
}

function getVolumeTrend(candles) {
  if (!candles || candles.length < 10) return 'neutral';

  const half = Math.floor(candles.length / 2);
  const firstHalf = candles.slice(0, half);
  const secondHalf = candles.slice(half);

  const avgFirst = getAverageVolume(firstHalf);
  const avgSecond = getAverageVolume(secondHalf);

  const ratio = avgFirst > 0 ? avgSecond / avgFirst : 1;

  if (ratio > 1.25) return 'increasing';
  if (ratio < 0.75) return 'decreasing';
  return 'stable';
}

function estimatePredominantPressure(candles) {
  let buyVolume = 0;
  let sellVolume = 0;
  const len = candles.length;

  for (let i = 0; i < len; i++) {
    const c = candles[i];
    const range = c.high - c.low;
    if (range <= 0 || c.volume <= 0) continue;

    const clvBuy = (c.close - c.low) / range;
    const bodyRatio = Math.abs(c.close - c.open) / range;
    const dirBuy = c.close >= c.open ? 0.5 + 0.5 * bodyRatio : 0.5 - 0.5 * bodyRatio;

    const buyShare = 0.5 * clvBuy + 0.5 * dirBuy;
    const sellShare = 1 - buyShare;

    // Gentle recency weight (0.7x oldest -> 1.3x newest) while letting high-volume impulses dominate low-volume pullbacks
    const recencyWeight = 0.7 + 0.6 * (i / Math.max(1, len - 1));

    buyVolume += c.volume * buyShare * recencyWeight;
    sellVolume += c.volume * sellShare * recencyWeight;
  }

  const total = buyVolume + sellVolume;
  const buyPctNum = total > 0 ? (buyVolume / total) * 100 : 50;
  const sellPctNum = total > 0 ? (sellVolume / total) * 100 : 50;

  let dominance = 'neutral';
  let bias = 'neutral';
  if (buyPctNum >= 51.5) {
    dominance = 'buyers';
    bias = 'bullish';
  } else if (sellPctNum >= 51.5) {
    dominance = 'sellers';
    bias = 'bearish';
  }

  return {
    buyPercent: buyPctNum.toFixed(1),
    sellPercent: sellPctNum.toFixed(1),
    dominance,
    bias
  };
}

function getVolumeLabel(relVol) {
  if (relVol >= 3) return 'Extremo';
  if (relVol >= 2) return 'Muy Alto';
  if (relVol >= 1.5) return 'Alto';
  if (relVol >= 0.8) return 'Normal';
  return 'Bajo';
}

function evaluateVolumeBarDynamics(candles, direction = null, context = {}) {
  const empty = {
    scoreDelta: 0,
    p3Bonus: 0,
    p3Labels: [],
    warnings: [],
    blockEntry: false,
    blockReason: null,
    liveStatus: 'normal',
    liveTone: 'neutral',
    liveSummary: '📊 Barras en flujo normal (sin anomalía ni clímax)'
  };
  const closed = getClosedCandles(candles);
  if (!closed || closed.length < 22) return empty;

  const endIdx = typeof context.atIndex === 'number'
    ? Math.min(context.atIndex, closed.length - 1)
    : closed.length - 1;
  if (endIdx < 15) return empty;

  const baseStart = Math.max(0, endIdx - 20);
  let volSum = 0;
  let rngSum = 0;
  let baseCount = 0;
  for (let i = baseStart; i < endIdx; i++) {
    volSum += Number(closed[i].volume) || 0;
    rngSum += Math.max(closed[i].high - closed[i].low, 0);
    baseCount++;
  }
  const avgVol20 = baseCount > 0 ? volSum / baseCount : 0;
  const avgRng20 = baseCount > 0 ? rngSum / baseCount : 0;
  if (avgVol20 <= 0 || avgRng20 <= 0) return empty;

  const last = closed[endIdx];
  const prev = closed[endIdx - 1];
  const lastRng = Math.max(last.high - last.low, 1e-8);
  const lastBody = Math.abs(last.close - last.open);
  const lastBodyRatio = lastBody / lastRng;
  const lastUpperWick = (last.high - Math.max(last.open, last.close)) / lastRng;
  const lastLowerWick = (Math.min(last.open, last.close) - last.low) / lastRng;
  const lastRelVol = (Number(last.volume) || 0) / avgVol20;

  const prevRng = Math.max(prev.high - prev.low, 1e-8);
  const prevUpperWick = (prev.high - Math.max(prev.open, prev.close)) / prevRng;
  const prevLowerWick = (Math.min(prev.open, prev.close) - prev.low) / prevRng;
  const prevRelVol = (Number(prev.volume) || 0) / avgVol20;

  const bullAbsorbLast = lastRelVol >= 1.45 && (lastLowerWick >= 0.45 || (lastBodyRatio <= 0.30 && last.close >= last.low + lastRng * 0.55));
  const bullAbsorbPrev = prevRelVol >= 1.55 && prevLowerWick >= 0.48 && last.close >= prev.close;
  const hasBullAbsorption = bullAbsorbLast || bullAbsorbPrev;
  const bullAbsVol = bullAbsorbLast ? lastRelVol : prevRelVol;

  const bearAbsorbLast = lastRelVol >= 1.45 && (lastUpperWick >= 0.45 || (lastBodyRatio <= 0.30 && last.close <= last.high - lastRng * 0.55));
  const bearAbsorbPrev = prevRelVol >= 1.55 && prevUpperWick >= 0.48 && last.close <= prev.close;
  const hasBearAbsorption = bearAbsorbLast || bearAbsorbPrev;
  const bearAbsVol = bearAbsorbLast ? lastRelVol : prevRelVol;

  const climaxStart = Math.max(0, endIdx - 35);
  let maxPriorVol = 0;
  for (let i = climaxStart; i < endIdx; i++) {
    if ((closed[i].volume || 0) > maxPriorVol) maxPriorVol = closed[i].volume || 0;
  }
  const isClimaxBar = lastRelVol >= 2.7 && (last.volume >= maxPriorVol * 0.95);

  const recent16 = closed.slice(Math.max(0, endIdx - 15), endIdx + 1);
  let bullVolSum = 0, bullCnt = 0, bearVolSum = 0, bearCnt = 0;
  for (const c of recent16) {
    if (c.close >= c.open) { bullVolSum += c.volume || 0; bullCnt++; }
    else { bearVolSum += c.volume || 0; bearCnt++; }
  }
  const avgBullVol = bullCnt > 0 ? bullVolSum / bullCnt : avgVol20;
  const avgBearVol = bearCnt > 0 ? bearVolSum / bearCnt : avgVol20;

  let liveStatus = 'normal';
  let liveTone = 'neutral';
  let liveSummary = `📊 Barras en flujo normal (${lastRelVol.toFixed(2)}x prom. 20v)`;
  if (hasBullAbsorption && !hasBearAbsorption) {
    liveStatus = 'bull_absorption';
    liveTone = 'bull';
    liveSummary = `🧲 Absorción Compradora en mecha (${bullAbsVol.toFixed(2)}x vol frenando caída)`;
  } else if (hasBearAbsorption && !hasBullAbsorption) {
    liveStatus = 'bear_absorption';
    liveTone = 'bear';
    liveSummary = `🧲 Absorción Vendedora en mecha (${bearAbsVol.toFixed(2)}x vol frenando subida)`;
  } else if (isClimaxBar) {
    liveStatus = 'climax';
    liveTone = 'warn';
    liveSummary = `⚠️ Barra Climática detectada (${lastRelVol.toFixed(2)}x · Posible agotamiento o barrido)`;
  } else if (lastRelVol >= 1.45 && lastBodyRatio >= 0.55) {
    const isBullImp = last.close >= last.open;
    liveStatus = isBullImp ? 'bull_displacement' : 'bear_displacement';
    liveTone = isBullImp ? 'bull' : 'bear';
    liveSummary = `⚡ Desplazamiento ${isBullImp ? 'Alcista' : 'Bajista'} con gasolina (${lastRelVol.toFixed(2)}x vol)`;
  } else if (lastRelVol <= 0.72) {
    const pullbackIsRed = last.close < last.open && avgBullVol > avgBearVol * 1.25;
    const pullbackIsGreen = last.close > last.open && avgBearVol > avgBullVol * 1.25;
    if (pullbackIsRed || pullbackIsGreen) {
      liveStatus = 'dryup_pullback';
      liveTone = pullbackIsRed ? 'bull' : 'bear';
      liveSummary = `🟢 Secado de Volumen (${lastRelVol.toFixed(2)}x) en retroceso · Pullback sano`;
    } else {
      liveStatus = 'low_vol';
      liveTone = 'neutral';
      liveSummary = `📉 Compresión / Bajo volumen en barra (${lastRelVol.toFixed(2)}x · Cuidado con fakeouts)`;
    }
  }

  if (!direction) {
    return { ...empty, liveStatus, liveTone, liveSummary };
  }

  const isLong = direction === 'long';
  let scoreDelta = 0;
  let p3Bonus = 0;
  const p3Labels = [];
  const warnings = [];
  let blockEntry = false;
  let blockReason = null;

  const isCounterBar = isLong ? last.close < last.open : last.close > last.open;
  const favWick = isLong ? lastLowerWick : lastUpperWick;
  if (
    !context.isBreakout &&
    isCounterBar &&
    lastRelVol >= 2.1 &&
    lastBodyRatio >= 0.62 &&
    lastRng >= avgRng20 * 1.25 &&
    favWick < 0.25
  ) {
    blockEntry = true;
    blockReason = `Freno de Volumen: Vela institucional agresiva en contra (${lastRelVol.toFixed(2)}x vol sin absorción) — esperando vela de rechazo.`;
  }

  if (isLong && hasBullAbsorption) {
    scoreDelta += 1;
    p3Bonus += 1;
    p3Labels.push(`📊 Absorción Institucional Compradora (${bullAbsVol.toFixed(2)}x vol + rechazo)`);
  } else if (!isLong && hasBearAbsorption) {
    scoreDelta += 1;
    p3Bonus += 1;
    p3Labels.push(`📊 Absorción Institucional Vendedora (${bearAbsVol.toFixed(2)}x vol + rechazo)`);
  } else if (isLong && bearAbsorbLast && lastRelVol >= 1.8) {
    scoreDelta -= 1;
    warnings.push(`⚠️ Absorción vendedora en techo (${lastRelVol.toFixed(2)}x vol en mecha superior)`);
  } else if (!isLong && bullAbsorbLast && lastRelVol >= 1.8) {
    scoreDelta -= 1;
    warnings.push(`⚠️ Absorción compradora en piso (${lastRelVol.toFixed(2)}x vol en mecha inferior)`);
  }

  const recent4 = closed.slice(Math.max(0, endIdx - 3), endIdx + 1);
  const counterBars4 = recent4.filter(c => isLong ? c.close < c.open : c.close > c.open);
  const impulseRefVol = isLong ? avgBullVol : avgBearVol;
  if (counterBars4.length >= 1 && impulseRefVol > 0) {
    const counterVolAvg = counterBars4.reduce((s, c) => s + (c.volume || 0), 0) / counterBars4.length;
    const dryRatio = counterVolAvg / impulseRefVol;
    if (dryRatio <= 0.76 && counterVolAvg <= avgVol20 * 0.92 && !blockEntry) {
      scoreDelta += 1;
      p3Bonus += 1;
      p3Labels.push(`📊 Secado de Volumen en Pullback (${Math.round(dryRatio * 100)}% del impulso · Retest sano)`);
    }
  }

  if (typeof context.breakoutIndex === 'number' && closed[context.breakoutIndex]) {
    const bIdx = context.breakoutIndex;
    const bStart = Math.max(0, bIdx - 20);
    let bSum = 0, bCnt = 0;
    for (let k = bStart; k < bIdx; k++) { bSum += closed[k].volume || 0; bCnt++; }
    const bBase = bCnt > 0 ? bSum / bCnt : avgVol20;
    const bRel = bBase > 0 ? (closed[bIdx].volume || 0) / bBase : 1;
    if (bRel >= 1.35) {
      scoreDelta += 1;
      p3Bonus += 1;
      p3Labels.push(`📊 Ruptura respaldada por Volumen Institucional (${bRel.toFixed(2)}x)`);
    } else if (bRel > 0 && bRel < 0.65) {
      scoreDelta -= 1;
      warnings.push(`⚠️ Ruptura con bajo volumen (${bRel.toFixed(2)}x · Riesgo Fakeout)`);
    }
  }

  if (isClimaxBar) {
    if (context.isSweep) {
      scoreDelta += 1;
      p3Bonus += 1;
      p3Labels.push(`📊 Volumen Climático de Parada en Sweep (${lastRelVol.toFixed(2)}x)`);
    } else {
      const last3SameDir = closed.slice(Math.max(0, endIdx - 2), endIdx + 1)
        .every(c => isLong ? c.close > c.open : c.close < c.open);
      if (last3SameDir) {
        scoreDelta -= 1;
        warnings.push(`⚠️ Alerta Volumen Climático (${lastRelVol.toFixed(2)}x tras racha · Posible agotamiento)`);
      }
    }
  }

  return {
    scoreDelta,
    p3Bonus: Math.min(2, p3Bonus),
    p3Labels,
    warnings,
    blockEntry,
    blockReason,
    liveStatus,
    liveTone,
    liveSummary
  };
}

module.exports = { analyzeVolume, getVolumeAtIndex, evaluateVolumeBarDynamics };
