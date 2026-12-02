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

module.exports = { analyzeVolume, getVolumeAtIndex };
