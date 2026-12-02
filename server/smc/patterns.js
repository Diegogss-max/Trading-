/**
 * Candlestick & Chartist Pattern Detection (Secondary Confluences ONLY)
 * - Detects candlestick confirmations (Engulfing, Pin Bars, Morning/Evening Star, Tweezers, Rejections)
 * - Detects classical chartist structures (Double Top/Bottom, Head & Shoulders / Inverse H&S, Wedges)
 * - Strictly used to add confidence/score to signals already aligned with Primary Trend & Predominant Volume
 *   and triggered by an institutional SMC/ICT POI — NEVER used as a standalone trigger.
 */

function getClosedCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const last = candles[candles.length - 1];
  if (last && last.closed === false && candles.length > 1) {
    return candles.slice(0, -1);
  }
  return candles;
}

function getAvgRange(candles, period = 20) {
  if (!candles || candles.length === 0) return 1;
  const slice = candles.slice(-period);
  let sum = 0;
  for (const c of slice) sum += (c.high - c.low);
  return slice.length > 0 ? sum / slice.length : 1;
}

function detectCandlePatterns(closedCandles, avgRange) {
  const patterns = [];
  if (closedCandles.length < 3) return patterns;

  const c0 = closedCandles[closedCandles.length - 1];
  const c1 = closedCandles[closedCandles.length - 2];
  const c2 = closedCandles[closedCandles.length - 3];
  const idx = closedCandles.length - 1;

  const body0 = Math.abs(c0.close - c0.open);
  const range0 = c0.high - c0.low;
  const upperWick0 = c0.high - Math.max(c0.open, c0.close);
  const lowerWick0 = Math.min(c0.open, c0.close) - c0.low;
  const isBull0 = c0.close > c0.open;
  const isBear0 = c0.close < c0.open;

  const body1 = Math.abs(c1.close - c1.open);
  const isBull1 = c1.close > c1.open;
  const isBear1 = c1.close < c1.open;

  const body2 = Math.abs(c2.close - c2.open);
  const isBull2 = c2.close > c2.open;
  const isBear2 = c2.close < c2.open;

  // 1. Bullish / Bearish Engulfing (Envolvente)
  if (isBull0 && isBear1 && c0.close >= c1.open && c0.open <= c1.close && body0 > body1 * 1.05 && body0 > avgRange * 0.25) {
    patterns.push({ name: 'bullish_engulfing', label: 'Envolvente Alcista', direction: 'bullish', points: 2, time: c0.time, index: idx });
  }
  if (isBear0 && isBull1 && c0.close <= c1.open && c0.open >= c1.close && body0 > body1 * 1.05 && body0 > avgRange * 0.25) {
    patterns.push({ name: 'bearish_engulfing', label: 'Envolvente Bajista', direction: 'bearish', points: 2, time: c0.time, index: idx });
  }

  // 2. Pin Bars (Hammer / Shooting Star)
  let hasBullPin = false;
  let hasBearPin = false;
  if (range0 > avgRange * 0.45 && lowerWick0 >= Math.max(body0 * 1.8, range0 * 0.55) && upperWick0 <= range0 * 0.25) {
    hasBullPin = true;
    patterns.push({ name: 'bullish_pin_bar', label: 'Pin Bar Alcista', direction: 'bullish', points: 2, time: c0.time, index: idx });
  }
  if (range0 > avgRange * 0.45 && upperWick0 >= Math.max(body0 * 1.8, range0 * 0.55) && lowerWick0 <= range0 * 0.25) {
    hasBearPin = true;
    patterns.push({ name: 'bearish_pin_bar', label: 'Pin Bar Bajista', direction: 'bearish', points: 2, time: c0.time, index: idx });
  }

  // 3. Morning Star / Evening Star (3-candle reversal)
  if (isBear2 && body2 > avgRange * 0.45 && body1 < body2 * 0.4 && isBull0 && c0.close > (c2.open + c2.close) / 2) {
    patterns.push({ name: 'morning_star', label: 'Estrella de la Mañana', direction: 'bullish', points: 2, time: c0.time, index: idx });
  }
  if (isBull2 && body2 > avgRange * 0.45 && body1 < body2 * 0.4 && isBear0 && c0.close < (c2.open + c2.close) / 2) {
    patterns.push({ name: 'evening_star', label: 'Estrella de la Tarde', direction: 'bearish', points: 2, time: c0.time, index: idx });
  }

  // 4. Tweezer Bottom / Tweezer Top
  if (isBear1 && isBull0 && Math.abs(c0.low - c1.low) <= avgRange * 0.1 && lowerWick0 > range0 * 0.25) {
    patterns.push({ name: 'tweezer_bottom', label: 'Pinzas de Piso', direction: 'bullish', points: 1, time: c0.time, index: idx });
  }
  if (isBull1 && isBear0 && Math.abs(c0.high - c1.high) <= avgRange * 0.1 && upperWick0 > range0 * 0.25) {
    patterns.push({ name: 'tweezer_top', label: 'Pinzas de Techo', direction: 'bearish', points: 1, time: c0.time, index: idx });
  }

  // 5. Rejection Wicks (if not already classified as full Pin Bar)
  if (!hasBullPin && range0 > avgRange * 0.4 && lowerWick0 >= range0 * 0.48 && isBull0) {
    patterns.push({ name: 'bullish_rejection', label: 'Rechazo Alcista', direction: 'bullish', points: 1, time: c0.time, index: idx });
  }
  if (!hasBearPin && range0 > avgRange * 0.4 && upperWick0 >= range0 * 0.48 && isBear0) {
    patterns.push({ name: 'bearish_rejection', label: 'Rechazo Bajista', direction: 'bearish', points: 1, time: c0.time, index: idx });
  }

  return patterns;
}

function detectChartPatterns(closedCandles, structure, avgRange) {
  const chartPatterns = [];
  if (!structure || closedCandles.length < 40) return chartPatterns;

  const { swingHighs = [], swingLows = [] } = structure;
  const lastIdx = closedCandles.length - 1;
  const currentClose = closedCandles[lastIdx].close;
  const tolerance = avgRange * 0.8;

  // 1. Double Bottom (Doble Piso)
  if (swingLows.length >= 2) {
    const sl1 = swingLows[swingLows.length - 2];
    const sl2 = swingLows[swingLows.length - 1];
    if (sl2.index >= lastIdx - 80 && sl2.index - sl1.index >= 5 && Math.abs(sl1.price - sl2.price) <= tolerance) {
      const midHighs = swingHighs.filter(h => h.index > sl1.index && h.index < sl2.index);
      const neckline = midHighs.length > 0 ? Math.max(...midHighs.map(h => h.price)) : null;
      const minFloor = Math.min(sl1.price, sl2.price);
      if (neckline && neckline > Math.max(sl1.price, sl2.price) + avgRange * 1.2 && currentClose >= minFloor - avgRange * 0.15) {
        chartPatterns.push({
          name: 'double_bottom',
          label: 'Doble Piso',
          direction: 'bullish',
          points: 2,
          level: (sl1.price + sl2.price) / 2,
          neckline
        });
      }
    }
  }

  // 2. Double Top (Doble Techo)
  if (swingHighs.length >= 2) {
    const sh1 = swingHighs[swingHighs.length - 2];
    const sh2 = swingHighs[swingHighs.length - 1];
    if (sh2.index >= lastIdx - 80 && sh2.index - sh1.index >= 5 && Math.abs(sh1.price - sh2.price) <= tolerance) {
      const midLows = swingLows.filter(l => l.index > sh1.index && l.index < sh2.index);
      const neckline = midLows.length > 0 ? Math.min(...midLows.map(l => l.price)) : null;
      const maxCeiling = Math.max(sh1.price, sh2.price);
      if (neckline && neckline < Math.min(sh1.price, sh2.price) - avgRange * 1.2 && currentClose <= maxCeiling + avgRange * 0.15) {
        chartPatterns.push({
          name: 'double_top',
          label: 'Doble Techo',
          direction: 'bearish',
          points: 2,
          level: (sh1.price + sh2.price) / 2,
          neckline
        });
      }
    }
  }

  // 3. Inverse Head & Shoulders (HCH Invertido)
  if (swingLows.length >= 3) {
    const ls = swingLows[swingLows.length - 3];
    const head = swingLows[swingLows.length - 2];
    const rs = swingLows[swingLows.length - 1];
    if (
      rs.index >= lastIdx - 90 &&
      head.price < ls.price - avgRange * 0.5 &&
      head.price < rs.price - avgRange * 0.5 &&
      Math.abs(ls.price - rs.price) <= avgRange * 1.2 &&
      currentClose > rs.price
    ) {
      chartPatterns.push({
        name: 'inverse_head_and_shoulders',
        label: 'HCH Invertido',
        direction: 'bullish',
        points: 2,
        level: head.price
      });
    }
  }

  // 4. Head & Shoulders (Hombro-Cabeza-Hombro)
  if (swingHighs.length >= 3) {
    const ls = swingHighs[swingHighs.length - 3];
    const head = swingHighs[swingHighs.length - 2];
    const rs = swingHighs[swingHighs.length - 1];
    if (
      rs.index >= lastIdx - 90 &&
      head.price > ls.price + avgRange * 0.5 &&
      head.price > rs.price + avgRange * 0.5 &&
      Math.abs(ls.price - rs.price) <= avgRange * 1.2 &&
      currentClose < rs.price
    ) {
      chartPatterns.push({
        name: 'head_and_shoulders',
        label: 'Hombro-Cabeza-Hombro',
        direction: 'bearish',
        points: 2,
        level: head.price
      });
    }
  }

  // 5. Contracting Wedges (Cuña Alcista / Cuña Bajista)
  if (swingHighs.length >= 2 && swingLows.length >= 2) {
    const sh1 = swingHighs[swingHighs.length - 2];
    const sh2 = swingHighs[swingHighs.length - 1];
    const sl1 = swingLows[swingLows.length - 2];
    const sl2 = swingLows[swingLows.length - 1];

    if (sh2.index >= lastIdx - 60 && sl2.index >= lastIdx - 60) {
      // Falling Wedge (Bullish compression)
      if (sh2.price < sh1.price && sl2.price < sl1.price && (sh1.price - sh2.price) > (sl1.price - sl2.price) * 1.25) {
        chartPatterns.push({ name: 'falling_wedge', label: 'Cuña Alcista', direction: 'bullish', points: 1, level: sl2.price });
      }
      // Rising Wedge (Bearish compression)
      if (sh2.price > sh1.price && sl2.price > sl1.price && (sl2.price - sl1.price) > (sh2.price - sh1.price) * 1.25) {
        chartPatterns.push({ name: 'rising_wedge', label: 'Cuña Bajista', direction: 'bearish', points: 1, level: sh2.price });
      }
    }
  }

  return chartPatterns;
}

function detectPatterns(candles, structure) {
  const closedCandles = getClosedCandles(candles);
  if (closedCandles.length < 5) {
    return { candlePatterns: [], chartPatterns: [] };
  }
  const avgRange = getAvgRange(closedCandles, 20);
  const candlePatterns = detectCandlePatterns(closedCandles, avgRange);
  const chartPatterns = detectChartPatterns(closedCandles, structure, avgRange);
  return { candlePatterns, chartPatterns };
}

function getSecondaryPatternConfluence(patterns, tradeDirection) {
  if (!patterns) {
    return { bonusScore: 0, labels: [], hasCandleConfirmation: false };
  }
  const targetDir = tradeDirection === 'long' ? 'bullish' : 'bearish';
  const matchedCandles = (patterns.candlePatterns || []).filter(p => p.direction === targetDir);
  const matchedCharts = (patterns.chartPatterns || []).filter(p => p.direction === targetDir);

  let rawPoints = 0;
  const labels = [];

  if (matchedCandles.length > 0) {
    // Pick strongest candle pattern to avoid double-counting overlapping candle definitions
    const bestCandle = [...matchedCandles].sort((a, b) => b.points - a.points)[0];
    rawPoints += bestCandle.points;
    labels.push(`Vela: ${bestCandle.label}`);
  }

  if (matchedCharts.length > 0) {
    const bestChart = [...matchedCharts].sort((a, b) => b.points - a.points)[0];
    rawPoints += bestChart.points;
    labels.push(`Chartismo: ${bestChart.label}`);
  }

  return {
    bonusScore: Math.min(3, rawPoints),
    labels,
    hasCandleConfirmation: matchedCandles.length > 0
  };
}

module.exports = { detectPatterns, getSecondaryPatternConfluence };

