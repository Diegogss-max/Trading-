/**
 * Market Structure Analysis (1,000-candle Macro + Swing Engine)
 * - Evaluates ONLY closed candles (closed !== false) to prevent live intrabar wick/tick fakeouts
 * - Requires closed candle body close beyond structural swing barrier to confirm BOS / CHoCH
 * - Invalidates and removes CHoCH fakeouts that fail to consolidate and revert immediately
 * - Computes both Macro Trend (expanded 1,000-candle context) and Swing Trend
 */

function getClosedCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const last = candles[candles.length - 1];
  if (last && last.closed === false) {
    return candles.slice(0, -1);
  }
  return candles;
}

function findSwingPoints(candles, lookback = 10) {
  const closedCandles = getClosedCandles(candles);
  const swingHighs = [];
  const swingLows = [];

  if (closedCandles.length < lookback * 2 + 1) {
    return { swingHighs, swingLows };
  }

  for (let i = lookback; i < closedCandles.length - lookback; i++) {
    let isSwingHigh = true;
    let isSwingLow = true;

    for (let j = 1; j <= lookback; j++) {
      if (closedCandles[i].high < closedCandles[i - j].high || closedCandles[i].high <= closedCandles[i + j].high) {
        isSwingHigh = false;
      }
      if (closedCandles[i].low > closedCandles[i - j].low || closedCandles[i].low >= closedCandles[i + j].low) {
        isSwingLow = false;
      }
      if (!isSwingHigh && !isSwingLow) break;
    }

    if (isSwingHigh) {
      swingHighs.push({ index: i, price: closedCandles[i].high, time: closedCandles[i].time });
    }
    if (isSwingLow) {
      swingLows.push({ index: i, price: closedCandles[i].low, time: closedCandles[i].time });
    }
  }

  return { swingHighs, swingLows };
}

function getRollingAvgRange(candles, endIdx, period = 20) {
  const start = Math.max(0, endIdx - period);
  let sum = 0;
  let count = 0;
  for (let i = start; i <= endIdx && i < candles.length; i++) {
    sum += candles[i].high - candles[i].low;
    count++;
  }
  return count > 0 ? sum / count : 0;
}

function findExtremeCandle(candles, fromIdx, toIdx, mode) {
  const start = Math.max(0, fromIdx);
  const end = Math.min(candles.length - 1, toIdx);
  let bestIdx = start;
  for (let i = start + 1; i <= end; i++) {
    if (mode === 'low' && candles[i].low <= candles[bestIdx].low) bestIdx = i;
    if (mode === 'high' && candles[i].high >= candles[bestIdx].high) bestIdx = i;
  }
  return {
    index: bestIdx,
    price: mode === 'low' ? candles[bestIdx].low : candles[bestIdx].high,
    time: candles[bestIdx].time
  };
}

function calculateEMA(candles, period) {
  if (!candles || candles.length < period) return null;
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i++) {
    ema += candles[i].close;
  }
  ema /= period;
  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
  }
  return ema;
}

function runStructurePass(closedCandles, lookback) {
  const { swingHighs, swingLows } = findSwingPoints(closedCandles, lookback);
  const bos = [];
  const choch = [];
  const invalidatedChoch = [];

  let currentTrend = 'neutral';
  let activeHigh = null;
  let activeLow = null;
  let pendingChoch = null;

  // Map swing indices for O(1) lookup across 1,000 candles
  const highAtConfirmIdx = new Map();
  const lowAtConfirmIdx = new Map();
  for (const sh of swingHighs) highAtConfirmIdx.set(sh.index + lookback, sh);
  for (const sl of swingLows) lowAtConfirmIdx.set(sl.index + lookback, sl);

  for (let i = 0; i < closedCandles.length; i++) {
    const c = closedCandles[i];
    const body = Math.abs(c.close - c.open);
    const avgRange = getRollingAvgRange(closedCandles, i, 20);
    const minBody = avgRange * 0.12;

    const maturedHigh = highAtConfirmIdx.get(i);
    if (maturedHigh && (!activeHigh || maturedHigh.index > activeHigh.index)) {
      activeHigh = { ...maturedHigh, barrierPrice: maturedHigh.price };
    }

    const maturedLow = lowAtConfirmIdx.get(i);
    if (maturedLow && (!activeLow || maturedLow.index > activeLow.index)) {
      activeLow = { ...maturedLow, barrierPrice: maturedLow.price };
    }

    // Check if an unconfirmed-continuation CHoCH failed to consolidate (bull/bear trap fakeout)
    if (pendingChoch) {
      if (pendingChoch.type === 'choch_bullish') {
        const quickFailure =
          i <= pendingChoch.index + 3 &&
          c.close < c.open &&
          c.close < Math.min(pendingChoch.price, pendingChoch.breakOpen);
        const originBroken =
          pendingChoch.originLow &&
          c.close < pendingChoch.originLow.price &&
          c.close < c.open;

        if (quickFailure || originBroken) {
          const idxInChoch = choch.indexOf(pendingChoch);
          if (idxInChoch !== -1) choch.splice(idxInChoch, 1);
          invalidatedChoch.push({ ...pendingChoch, invalidatedAt: i, invalidatedTime: c.time });

          currentTrend = 'bearish';
          const trapHigh = findExtremeCandle(closedCandles, pendingChoch.index, i, 'high');
          activeHigh = { ...trapHigh, barrierPrice: trapHigh.price };
          if (pendingChoch.prevActiveLow && !originBroken) {
            activeLow = pendingChoch.prevActiveLow;
          } else if (originBroken) {
            bos.push({
              type: 'bos_bearish',
              time: c.time,
              price: pendingChoch.originLow.price,
              index: i,
              swingTime: pendingChoch.originLow.time,
              swingIndex: pendingChoch.originLow.index,
              confirmed: true
            });
            activeLow = null;
          }
          pendingChoch = null;
        }
      } else if (pendingChoch.type === 'choch_bearish') {
        const quickFailure =
          i <= pendingChoch.index + 3 &&
          c.close > c.open &&
          c.close > Math.max(pendingChoch.price, pendingChoch.breakOpen);
        const originBroken =
          pendingChoch.originHigh &&
          c.close > pendingChoch.originHigh.price &&
          c.close > c.open;

        if (quickFailure || originBroken) {
          const idxInChoch = choch.indexOf(pendingChoch);
          if (idxInChoch !== -1) choch.splice(idxInChoch, 1);
          invalidatedChoch.push({ ...pendingChoch, invalidatedAt: i, invalidatedTime: c.time });

          currentTrend = 'bullish';
          const trapLow = findExtremeCandle(closedCandles, pendingChoch.index, i, 'low');
          activeLow = { ...trapLow, barrierPrice: trapLow.price };
          if (pendingChoch.prevActiveHigh && !originBroken) {
            activeHigh = pendingChoch.prevActiveHigh;
          } else if (originBroken) {
            bos.push({
              type: 'bos_bullish',
              time: c.time,
              price: pendingChoch.originHigh.price,
              index: i,
              swingTime: pendingChoch.originHigh.time,
              swingIndex: pendingChoch.originHigh.index,
              confirmed: true
            });
            activeHigh = null;
          }
          pendingChoch = null;
        }
      }
    }

    // Check Bullish Structural Break (strictly closed candle + bullish body close above barrier)
    if (activeHigh) {
      const isBullishBodyClose =
        c.close > activeHigh.barrierPrice &&
        c.close > c.open &&
        body >= minBody;

      if (isBullishBodyClose) {
        const originLow = findExtremeCandle(closedCandles, activeHigh.index, i, 'low');
        const prevActiveLow = activeLow;

        if (currentTrend === 'bearish') {
          const chEntry = {
            type: 'choch_bullish',
            time: c.time,
            price: activeHigh.price,
            barrierPrice: activeHigh.barrierPrice,
            closePrice: c.close,
            breakOpen: c.open,
            index: i,
            swingTime: activeHigh.time,
            swingIndex: activeHigh.index,
            confirmed: true,
            originLow,
            prevActiveLow
          };
          choch.push(chEntry);
          pendingChoch = chEntry;
          currentTrend = 'bullish';
        } else {
          bos.push({
            type: 'bos_bullish',
            time: c.time,
            price: activeHigh.price,
            index: i,
            swingTime: activeHigh.time,
            swingIndex: activeHigh.index,
            confirmed: true
          });
          if (pendingChoch && pendingChoch.type === 'choch_bullish') {
            pendingChoch = null;
          }
          currentTrend = 'bullish';
        }

        if (!activeLow || originLow.index > activeLow.index) {
          activeLow = { ...originLow, barrierPrice: originLow.price };
        }
        activeHigh = null;
      } else if (c.high > activeHigh.barrierPrice) {
        // Wick / non-consolidated poke: absorb liquidity sweep into barrier without confirming CHoCH/BOS
        activeHigh.barrierPrice = Math.max(activeHigh.barrierPrice, c.high);
      }
    }

    // Check Bearish Structural Break (strictly closed candle + bearish body close below barrier)
    if (activeLow) {
      const isBearishBodyClose =
        c.close < activeLow.barrierPrice &&
        c.close < c.open &&
        body >= minBody;

      if (isBearishBodyClose) {
        const originHigh = findExtremeCandle(closedCandles, activeLow.index, i, 'high');
        const prevActiveHigh = activeHigh;

        if (currentTrend === 'bullish') {
          const chEntry = {
            type: 'choch_bearish',
            time: c.time,
            price: activeLow.price,
            barrierPrice: activeLow.barrierPrice,
            closePrice: c.close,
            breakOpen: c.open,
            index: i,
            swingTime: activeLow.time,
            swingIndex: activeLow.index,
            confirmed: true,
            originHigh,
            prevActiveHigh
          };
          choch.push(chEntry);
          pendingChoch = chEntry;
          currentTrend = 'bearish';
        } else {
          bos.push({
            type: 'bos_bearish',
            time: c.time,
            price: activeLow.price,
            index: i,
            swingTime: activeLow.time,
            swingIndex: activeLow.index,
            confirmed: true
          });
          if (pendingChoch && pendingChoch.type === 'choch_bearish') {
            pendingChoch = null;
          }
          currentTrend = 'bearish';
        }

        if (!activeHigh || originHigh.index > activeHigh.index) {
          activeHigh = { ...originHigh, barrierPrice: originHigh.price };
        }
        activeLow = null;
      } else if (c.low < activeLow.barrierPrice) {
        // Wick / non-consolidated poke: absorb liquidity sweep into barrier without confirming CHoCH/BOS
        activeLow.barrierPrice = Math.min(activeLow.barrierPrice, c.low);
      }
    }
  }

  // Strip internal tracking references from exported choch entries
  const cleanChoch = choch.map(({ originLow, originHigh, prevActiveLow, prevActiveHigh, ...rest }) => rest);

  return {
    swingHighs,
    swingLows,
    bos,
    choch: cleanChoch,
    invalidatedChoch: invalidatedChoch.map(({ originLow, originHigh, prevActiveLow, prevActiveHigh, ...rest }) => rest),
    currentTrend,
    hasPendingChoch: pendingChoch !== null
  };
}

function analyzeStructure(candles) {
  const closedCandles = getClosedCandles(candles);
  if (closedCandles.length < 25) {
    return {
      swingHighs: [],
      swingLows: [],
      bos: [],
      choch: [],
      invalidatedChoch: [],
      trend: 'neutral',
      currentTrend: 'neutral',
      macroTrend: 'neutral',
      ema200: null
    };
  }

  // 1. Intermediate Swing Structure (lookback = 10 on closed candles)
  const swingPass = runStructurePass(closedCandles, 10);

  // 2. Macro Structure over expanded 1,000-candle history (lookback = 20 + EMA200)
  const emaPeriod = Math.min(200, Math.max(20, Math.floor(closedCandles.length * 0.35)));
  const ema200 = calculateEMA(closedCandles, emaPeriod);
  const lastClose = closedCandles[closedCandles.length - 1].close;

  let macroTrend = 'neutral';
  if (closedCandles.length >= 60) {
    const macroPass = runStructurePass(closedCandles, 20);
    if (macroPass.currentTrend !== 'neutral') {
      macroTrend = macroPass.currentTrend;
    }
  }
  if (macroTrend === 'neutral' && ema200 !== null) {
    macroTrend = lastClose > ema200 ? 'bullish' : lastClose < ema200 ? 'bearish' : 'neutral';
  }

  // 3. Resolve Primary Trend of this timeframe
  let trend = swingPass.currentTrend;
  if (macroTrend !== 'neutral') {
    if (swingPass.currentTrend === macroTrend || swingPass.currentTrend === 'neutral') {
      trend = macroTrend;
    } else {
      // Swing trend opposes macro trend: only flip primary trend if reversal achieved follow-through BOS + EMA200 cross
      const emaAligned =
        ema200 === null ||
        (swingPass.currentTrend === 'bullish' && lastClose > ema200) ||
        (swingPass.currentTrend === 'bearish' && lastClose < ema200);

      if (!swingPass.hasPendingChoch && emaAligned) {
        trend = swingPass.currentTrend;
      } else {
        trend = macroTrend;
      }
    }
  }

  return {
    swingHighs: swingPass.swingHighs,
    swingLows: swingPass.swingLows,
    bos: swingPass.bos,
    choch: swingPass.choch,
    invalidatedChoch: swingPass.invalidatedChoch,
    trend,
    currentTrend: swingPass.currentTrend,
    macroTrend,
    ema200
  };
}

module.exports = { analyzeStructure, findSwingPoints };
