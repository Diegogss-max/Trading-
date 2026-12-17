// SMC / ICT Analysis Engine - Client-side (1,000-Candle Macro & Structural Engine)
// Synchronized with server-side SMC modules:
// 1. 1,000-candle historical context (Macro + Swing structure + EMA200)
// 2. Closed-candle body close confirmation for CHoCH & fakeout invalidation
// 3. Hard Filters: Primary Trend + Predominant Volume (enables symmetric LONG & SHORT)
// 4. Candlestick & Chartist patterns strictly as Secondary Confluences (never standalone triggers)

const SMC = (function () {
  'use strict';

  function getClosedCandles(candles) {
    if (!Array.isArray(candles) || candles.length === 0) return [];
    const last = candles[candles.length - 1];
    if (last && last.closed === false && candles.length > 1) {
      return candles.slice(0, -1);
    }
    return last && last.closed === false ? [] : candles;
  }

  // ===== STRUCTURE (Closed-Candle Body Confirmation + Fakeout Invalidation) =====
  function findSwingPoints(candles, lookback = 10) {
    const closedCandles = getClosedCandles(candles);
    const swingHighs = [];
    const swingLows = [];

    if (closedCandles.length < lookback * 2 + 1) {
      return { swingHighs, swingLows };
    }

    for (let i = lookback; i < closedCandles.length - lookback; i++) {
      let isHigh = true;
      let isLow = true;
      for (let j = 1; j <= lookback; j++) {
        if (closedCandles[i].high < closedCandles[i - j].high || closedCandles[i].high <= closedCandles[i + j].high) {
          isHigh = false;
        }
        if (closedCandles[i].low > closedCandles[i - j].low || closedCandles[i].low >= closedCandles[i + j].low) {
          isLow = false;
        }
        if (!isHigh && !isLow) break;
      }
      if (isHigh) swingHighs.push({ index: i, price: closedCandles[i].high, time: closedCandles[i].time });
      if (isLow) swingLows.push({ index: i, price: closedCandles[i].low, time: closedCandles[i].time });
    }
    return { swingHighs, swingLows };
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
    for (let i = 0; i < period; i++) ema += candles[i].close;
    ema /= period;
    for (let i = period; i < candles.length; i++) {
      ema = candles[i].close * k + ema * (1 - k);
    }
    return ema;
  }

  function inferCandleStepSeconds(closedCandles) {
    if (!closedCandles || closedCandles.length < 3) return null;
    const diffs = [];
    const start = Math.max(1, closedCandles.length - 12);
    for (let i = start; i < closedCandles.length; i++) {
      const dt = closedCandles[i].time - closedCandles[i - 1].time;
      if (dt > 0) diffs.push(dt);
    }
    if (diffs.length === 0) return null;
    diffs.sort((a, b) => a - b);
    return diffs[Math.floor(diffs.length / 2)];
  }

  function resolveLookbacksForTimeframe(closedCandles, timeframe) {
    const tf = typeof timeframe === 'string' ? timeframe.toLowerCase() : null;
    const stepSec = tf ? null : inferCandleStepSeconds(closedCandles);

    if (tf === '1m' || (stepSec !== null && stepSec <= 90)) {
      return { swingLookback: 4, internalLookback: 2, macroLookback: 12, isLTF: true };
    }
    if (tf === '5m' || (stepSec !== null && stepSec <= 450)) {
      return { swingLookback: 5, internalLookback: 3, macroLookback: 15, isLTF: true };
    }
    if (tf === '15m' || (stepSec !== null && stepSec <= 1200)) {
      return { swingLookback: 7, internalLookback: 3, macroLookback: 18, isLTF: false };
    }
    return { swingLookback: 10, internalLookback: 4, macroLookback: 20, isLTF: false };
  }

  function runStructurePass(closedCandles, lookback, internalLookback = 0) {
    const { swingHighs, swingLows } = findSwingPoints(closedCandles, lookback);
    const internalSwings = (internalLookback > 0 && internalLookback < lookback)
      ? findSwingPoints(closedCandles, internalLookback)
      : { swingHighs: [], swingLows: [] };

    const bos = [];
    const choch = [];
    const invalidatedChoch = [];

    let currentTrend = 'neutral';
    let activeHigh = null;
    let activeLow = null;
    let pendingChoch = null;

    const highAtConfirmIdx = new Map();
    const lowAtConfirmIdx = new Map();
    for (const sh of swingHighs) highAtConfirmIdx.set(sh.index + lookback, sh);
    for (const sl of swingLows) lowAtConfirmIdx.set(sl.index + lookback, sl);

    const internalHighAtConfirmIdx = new Map();
    const internalLowAtConfirmIdx = new Map();
    if (internalLookback > 0 && internalLookback < lookback) {
      for (const ish of internalSwings.swingHighs) internalHighAtConfirmIdx.set(ish.index + internalLookback, ish);
      for (const isl of internalSwings.swingLows) internalLowAtConfirmIdx.set(isl.index + internalLookback, isl);
    }

    for (let i = 0; i < closedCandles.length; i++) {
      const c = closedCandles[i];
      const body = Math.abs(c.close - c.open);
      const avgRange = getAvgRange(closedCandles, i + 1, 20);
      const minBody = avgRange * 0.12;

      const maturedHigh = highAtConfirmIdx.get(i);
      if (maturedHigh && (!activeHigh || maturedHigh.index > activeHigh.index)) {
        activeHigh = { ...maturedHigh, barrierPrice: maturedHigh.price };
      }

      const maturedLow = lowAtConfirmIdx.get(i);
      if (maturedLow && (!activeLow || maturedLow.index > activeLow.index)) {
        activeLow = { ...maturedLow, barrierPrice: maturedLow.price };
      }

      // Trail structural barrier on meaningful internal Higher Lows / Lower Highs during fast V-reversals or cascades
      // so fast pump-and-dumps don't stay anchored to the stale base of a parabolic spike
      const internalLow = internalLowAtConfirmIdx.get(i);
      if (internalLow && currentTrend === 'bullish' && (!activeLow || internalLow.index > activeLow.index)) {
        const refLowPrice = activeLow ? activeLow.price : internalLow.price;
        const peakBeforePullback = findExtremeCandle(closedCandles, activeLow ? activeLow.index : Math.max(0, internalLow.index - 12), internalLow.index, 'high');
        const bounceAfterPullback = findExtremeCandle(closedCandles, internalLow.index, i, 'high');
        const pullbackDepth = peakBeforePullback.price - internalLow.price;
        const bounceSize = bounceAfterPullback.price - internalLow.price;
        if (
          internalLow.price > refLowPrice &&
          pullbackDepth >= avgRange * 0.6 &&
          bounceSize >= avgRange * 0.6
        ) {
          activeLow = { ...internalLow, barrierPrice: internalLow.price, isInternal: true };
        }
      }

      const internalHigh = internalHighAtConfirmIdx.get(i);
      if (internalHigh && currentTrend === 'bearish' && (!activeHigh || internalHigh.index > activeHigh.index)) {
        const refHighPrice = activeHigh ? activeHigh.price : internalHigh.price;
        const troughBeforePullback = findExtremeCandle(closedCandles, activeHigh ? activeHigh.index : Math.max(0, internalHigh.index - 12), internalHigh.index, 'low');
        const dropAfterPullback = findExtremeCandle(closedCandles, internalHigh.index, i, 'low');
        const pullbackHeight = internalHigh.price - troughBeforePullback.price;
        const dropSize = internalHigh.price - dropAfterPullback.price;
        if (
          internalHigh.price < refHighPrice &&
          pullbackHeight >= avgRange * 0.6 &&
          dropSize >= avgRange * 0.6
        ) {
          activeHigh = { ...internalHigh, barrierPrice: internalHigh.price, isInternal: true };
        }
      }

      // Invalidate fakeout CHoCH if price fails to consolidate and reverts immediately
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
            const idx = choch.indexOf(pendingChoch);
            if (idx !== -1) choch.splice(idx, 1);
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
            const idx = choch.indexOf(pendingChoch);
            if (idx !== -1) choch.splice(idx, 1);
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

      // Bullish break: requires closed candle + bullish body close above structural barrier
      if (activeHigh) {
        const isBullishBodyClose = c.close > activeHigh.barrierPrice && c.close > c.open && body >= minBody;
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
            if (pendingChoch && pendingChoch.type === 'choch_bullish') pendingChoch = null;
            currentTrend = 'bullish';
          }

          if (!activeLow || originLow.index > activeLow.index) {
            activeLow = { ...originLow, barrierPrice: originLow.price };
          }
          activeHigh = null;
        } else if (c.high > activeHigh.barrierPrice) {
          activeHigh.barrierPrice = Math.max(activeHigh.barrierPrice, c.high);
        }
      }

      // Bearish break: requires closed candle + bearish body close below structural barrier
      if (activeLow) {
        const isBearishBodyClose = c.close < activeLow.barrierPrice && c.close < c.open && body >= minBody;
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
            if (pendingChoch && pendingChoch.type === 'choch_bearish') pendingChoch = null;
            currentTrend = 'bearish';
          }

          if (!activeHigh || originHigh.index > activeHigh.index) {
            activeHigh = { ...originHigh, barrierPrice: originHigh.price };
          }
          activeLow = null;
        } else if (c.low < activeLow.barrierPrice) {
          activeLow.barrierPrice = Math.min(activeLow.barrierPrice, c.low);
        }
      }
    }

    const cleanChoch = choch.map(({ originLow, originHigh, prevActiveLow, prevActiveHigh, ...rest }) => rest);
    const cleanInvalidated = invalidatedChoch.map(({ originLow, originHigh, prevActiveLow, prevActiveHigh, ...rest }) => rest);

    return {
      swingHighs,
      swingLows,
      bos,
      choch: cleanChoch,
      invalidatedChoch: cleanInvalidated,
      currentTrend,
      hasPendingChoch: pendingChoch !== null
    };
  }

  function analyzeStructure(candles, timeframe = null) {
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

    const { swingLookback, internalLookback, macroLookback, isLTF } = resolveLookbacksForTimeframe(closedCandles, timeframe);
    const swingPass = runStructurePass(closedCandles, swingLookback, internalLookback);

    const emaPeriod = Math.min(200, Math.max(20, Math.floor(closedCandles.length * 0.35)));
    const ema200 = calculateEMA(closedCandles, emaPeriod);
    const ema50 = calculateEMA(closedCandles, Math.min(50, closedCandles.length));
    const ema20 = calculateEMA(closedCandles, Math.min(20, closedCandles.length));
    const lastClose = closedCandles[closedCandles.length - 1].close;

    let macroTrend = 'neutral';
    if (closedCandles.length >= macroLookback * 2 + 10) {
      const macroPass = runStructurePass(closedCandles, macroLookback, 0);
      if (macroPass.currentTrend !== 'neutral') {
        macroTrend = macroPass.currentTrend;
      }
    }
    if (macroTrend === 'neutral' && ema200 !== null) {
      macroTrend = lastClose > ema200 ? 'bullish' : lastClose < ema200 ? 'bearish' : 'neutral';
    }

    let trend = swingPass.currentTrend;
    if (macroTrend !== 'neutral') {
      if (swingPass.currentTrend === macroTrend || swingPass.currentTrend === 'neutral') {
        trend = macroTrend;
      } else {
        const ema200Aligned =
          ema200 === null ||
          (swingPass.currentTrend === 'bullish' && lastClose > ema200) ||
          (swingPass.currentTrend === 'bearish' && lastClose < ema200);

        const emaFastAligned =
          (ema20 !== null && ema50 !== null) && (
            (swingPass.currentTrend === 'bullish' && lastClose > ema20 && lastClose > ema50) ||
            (swingPass.currentTrend === 'bearish' && lastClose < ema20 && lastClose < ema50)
          );

        // Check if recent leg retraced >=50% of the visible local range in the new swing direction
        const recentWindow = closedCandles.slice(-Math.min(closedCandles.length, isLTF ? 60 : 80));
        let recHigh = -Infinity;
        let recLow = Infinity;
        for (const rc of recentWindow) {
          if (rc.high > recHigh) recHigh = rc.high;
          if (rc.low < recLow) recLow = rc.low;
        }
        const recMid = (recHigh + recLow) / 2;
        const pastEquilibrium =
          (swingPass.currentTrend === 'bullish' && lastClose > recMid) ||
          (swingPass.currentTrend === 'bearish' && lastClose < recMid);

        // Flip primary trend of this timeframe once swing structure confirms reversal:
        // - Follow-through BOS (!hasPendingChoch) accompanied by EMA200 or fast EMA20/50 alignment
        // - Or confirmed CHoCH that already crossed EMA200 (or on LTF/intraday crossed EMA20+EMA50 + 50% equilibrium)
        const confirmedReversal =
          (!swingPass.hasPendingChoch && (ema200Aligned || (isLTF && emaFastAligned))) ||
          (ema200Aligned && emaFastAligned) ||
          (isLTF && emaFastAligned && pastEquilibrium);

        trend = confirmedReversal ? swingPass.currentTrend : macroTrend;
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

  // ===== ORDER BLOCKS =====
  function detectOrderBlocks(candles, structure) {
    const orderBlocks = [];
    const breakPoints = [...(structure.bos || []), ...(structure.choch || [])].sort((a, b) => a.index - b.index);

    for (const bp of breakPoints) {
      const isBullish = bp.type.includes('bullish');
      if (isBullish) {
        for (let i = bp.index - 1; i >= Math.max(0, bp.index - 10); i--) {
          if (candles[i].close < candles[i].open) {
            const moveSize = Math.abs(candles[bp.index].close - candles[i].low);
            const avgRange = getAvgRange(candles, i, 20);
            if (moveSize > avgRange * 1.5) {
              if (!isMitigated(candles, i, 'bullish')) {
                orderBlocks.push({
                  type: 'ob_bullish',
                  startTime: candles[i].time,
                  top: candles[i].open,
                  bottom: candles[i].low,
                  index: i,
                  strength: moveSize > avgRange * 3 ? 'strong' : moveSize > avgRange * 2 ? 'moderate' : 'weak'
                });
              }
              break;
            }
          }
        }
      } else {
        for (let i = bp.index - 1; i >= Math.max(0, bp.index - 10); i--) {
          if (candles[i].close > candles[i].open) {
            const moveSize = Math.abs(candles[i].high - candles[bp.index].close);
            const avgRange = getAvgRange(candles, i, 20);
            if (moveSize > avgRange * 1.5) {
              if (!isMitigated(candles, i, 'bearish')) {
                orderBlocks.push({
                  type: 'ob_bearish',
                  startTime: candles[i].time,
                  top: candles[i].high,
                  bottom: candles[i].close,
                  index: i,
                  strength: moveSize > avgRange * 3 ? 'strong' : moveSize > avgRange * 2 ? 'moderate' : 'weak'
                });
              }
              break;
            }
          }
        }
      }
    }
    return orderBlocks;
  }

  function isMitigated(candles, idx, type) {
    for (let i = idx + 2; i < candles.length; i++) {
      if (candles[i].closed === false) continue;
      if (type === 'bullish' && candles[i].close < candles[idx].low) return true;
      if (type === 'bearish' && candles[i].close > candles[idx].high) return true;
    }
    return false;
  }

  // ===== FVG =====
  function detectAllFVGs(candles) {
    const fvgs = [];
    const confirmedLen = (candles.length > 0 && candles[candles.length - 1].closed === false)
      ? candles.length - 1
      : candles.length;

    for (let i = 2; i < confirmedLen; i++) {
      const c1 = candles[i - 2];
      const c3 = candles[i];
      const avgRange = getAvgRange(candles, i, 20);

      if (c3.low > c1.high && (c3.low - c1.high) > avgRange * 0.3) {
        const top = c3.low;
        const bottom = c1.high;
        fvgs.push({
          type: 'fvg_bullish',
          startTime: c1.time,
          endTime: c3.time,
          top,
          bottom,
          index: i - 1,
          ce: (top + bottom) / 2,
          filled: isFVGMitigated(candles, i, bottom, top, 'bullish')
        });
      }

      if (c3.high < c1.low && (c1.low - c3.high) > avgRange * 0.3) {
        const top = c1.low;
        const bottom = c3.high;
        fvgs.push({
          type: 'fvg_bearish',
          startTime: c1.time,
          endTime: c3.time,
          top,
          bottom,
          index: i - 1,
          ce: (top + bottom) / 2,
          filled: isFVGMitigated(candles, i, bottom, top, 'bearish')
        });
      }
    }
    return fvgs;
  }

  function detectFVG(candles) {
    return detectAllFVGs(candles).filter(f => !f.filled);
  }

  function isFVGMitigated(candles, fvgIndex, bottom, top, type, mode = 'ce_rejection') {
    const ce = (top + bottom) / 2;

    for (let i = fvgIndex + 1; i < candles.length; i++) {
      const candle = candles[i];
      const prevCandle = candles[i - 1];

      if (type === 'bullish') {
        if (mode === 'full' && candle.low <= bottom) return true;
        if (mode === 'ce' && candle.low <= ce) return true;
        if (mode === 'ce_rejection') {
          if (candle.low <= ce) return true;
          if (candle.closed !== false && candle.low <= top) {
            const body = Math.abs(candle.close - candle.open);
            const range = candle.high - candle.low;
            const lowerWick = Math.min(candle.open, candle.close) - candle.low;
            const isBullishClose = candle.close > candle.open;

            const isHammer = lowerWick > body * 1.5 && isBullishClose && (range > 0 ? body / range < 0.5 : false);
            const isEngulfing = isBullishClose && prevCandle && candle.close > prevCandle.high && candle.open <= prevCandle.low;
            const isStrongMomentum = isBullishClose && (range > 0 ? body / range > 0.65 : false) && candle.close > (candle.high + candle.low) / 2;

            if (isHammer || isEngulfing || isStrongMomentum) return true;
          }
        }
      } else {
        if (mode === 'full' && candle.high >= top) return true;
        if (mode === 'ce' && candle.high >= ce) return true;
        if (mode === 'ce_rejection') {
          if (candle.high >= ce) return true;
          if (candle.closed !== false && candle.high >= bottom) {
            const body = Math.abs(candle.close - candle.open);
            const range = candle.high - candle.low;
            const upperWick = candle.high - Math.max(candle.open, candle.close);
            const isBearishClose = candle.close < candle.open;

            const isShootingStar = upperWick > body * 1.5 && isBearishClose && (range > 0 ? body / range < 0.5 : false);
            const isEngulfing = isBearishClose && prevCandle && candle.close < prevCandle.low && candle.open >= prevCandle.high;
            const isStrongMomentum = isBearishClose && (range > 0 ? body / range > 0.65 : false) && candle.close < (candle.high + candle.low) / 2;

            if (isShootingStar || isEngulfing || isStrongMomentum) return true;
          }
        }
      }
    }
    return false;
  }

  // ===== LIQUIDITY =====
  function detectLiquidity(candles, structure) {
    const zones = [];
    const { swingHighs = [], swingLows = [] } = structure || {};
    const sample = candles.slice(-80);
    const tolerance = getAvgRange(sample, sample.length, sample.length) * 0.3;

    for (let i = 0; i < swingHighs.length - 1; i++) {
      for (let j = i + 1; j < swingHighs.length; j++) {
        if (Math.abs(swingHighs[i].price - swingHighs[j].price) < tolerance) {
          const avg = (swingHighs[i].price + swingHighs[j].price) / 2;
          let swept = false;
          for (let k = swingHighs[j].index + 1; k < candles.length; k++) {
            if (candles[k].high > avg) { swept = true; break; }
          }
          if (!swept) zones.push({ type: 'equal_highs', price: avg, time: candles[swingHighs[j].index].time });
        }
      }
    }

    for (let i = 0; i < swingLows.length - 1; i++) {
      for (let j = i + 1; j < swingLows.length; j++) {
        if (Math.abs(swingLows[i].price - swingLows[j].price) < tolerance) {
          const avg = (swingLows[i].price + swingLows[j].price) / 2;
          let swept = false;
          for (let k = swingLows[j].index + 1; k < candles.length; k++) {
            if (candles[k].low < avg) { swept = true; break; }
          }
          if (!swept) zones.push({ type: 'equal_lows', price: avg, time: candles[swingLows[j].index].time });
        }
      }
    }

    for (const sh of swingHighs.slice(-10)) {
      let swept = false;
      for (let k = sh.index + 1; k < candles.length; k++) {
        if (candles[k].high > sh.price) { swept = true; break; }
      }
      if (!swept) zones.push({ type: 'swing_high_liq', price: sh.price, time: candles[sh.index].time });
    }

    for (const sl of swingLows.slice(-10)) {
      let swept = false;
      for (let k = sl.index + 1; k < candles.length; k++) {
        if (candles[k].low < sl.price) { swept = true; break; }
      }
      if (!swept) zones.push({ type: 'swing_low_liq', price: sl.price, time: candles[sl.index].time });
    }

    const unique = [];
    for (const z of zones) {
      if (!unique.find(u => Math.abs(u.price - z.price) < tolerance && u.type === z.type)) {
        unique.push(z);
      }
    }
    return unique;
  }

  // ===== PREMIUM / DISCOUNT =====
  function calculatePremiumDiscount(candles, structure) {
    const { swingHighs = [], swingLows = [] } = structure || {};
    if (swingHighs.length === 0 || swingLows.length === 0) return null;

    const rangeHigh = Math.max(...swingHighs.slice(-6).map(h => h.price));
    const rangeLow = Math.min(...swingLows.slice(-6).map(l => l.price));
    const equilibrium = (rangeHigh + rangeLow) / 2;
    const currentPrice = candles[candles.length - 1].close;
    const position = currentPrice > equilibrium ? 'premium' : currentPrice < equilibrium ? 'discount' : 'equilibrium';

    return { rangeHigh, rangeLow, equilibrium, position, currentPrice };
  }

  // ===== VOLUME & PREDOMINANT INSTITUTIONAL PRESSURE =====
  function analyzeVolume(candles) {
    if (!candles || candles.length < 20) return null;

    const closedCandles = getClosedCandles(candles);
    const baseline = closedCandles.slice(-100);
    const avg = baseline.length > 0 ? baseline.reduce((s, c) => s + c.volume, 0) / baseline.length : 0;

    const lastCandle = candles[candles.length - 1];
    const lastClosed = closedCandles[closedCandles.length - 1] || lastCandle;
    const curr = (lastCandle.closed === false && lastCandle.volume < lastClosed.volume)
      ? lastClosed.volume
      : lastCandle.volume;

    const rel = avg > 0 ? curr / avg : 1;

    const pressureSlice = closedCandles.slice(-60);
    let buy = 0;
    let sell = 0;
    const len = pressureSlice.length;

    for (let i = 0; i < len; i++) {
      const c = pressureSlice[i];
      const r = c.high - c.low;
      if (r <= 0 || c.volume <= 0) continue;

      const clvBuy = (c.close - c.low) / r;
      const bodyRatio = Math.abs(c.close - c.open) / r;
      const dirBuy = c.close >= c.open ? 0.5 + 0.5 * bodyRatio : 0.5 - 0.5 * bodyRatio;

      const buyShare = 0.5 * clvBuy + 0.5 * dirBuy;
      const sellShare = 1 - buyShare;
      const recencyWeight = 0.7 + 0.6 * (i / Math.max(1, len - 1));

      buy += c.volume * buyShare * recencyWeight;
      sell += c.volume * sellShare * recencyWeight;
    }

    const total = buy + sell;
    const buyPct = total > 0 ? (buy / total) * 100 : 50;
    const sellPct = total > 0 ? (sell / total) * 100 : 50;

    let dominance = 'neutral';
    let bias = 'neutral';
    if (buyPct >= 51.5) {
      dominance = 'buyers';
      bias = 'bullish';
    } else if (sellPct >= 51.5) {
      dominance = 'sellers';
      bias = 'bearish';
    }

    return {
      currentVolume: curr,
      avgVolume: avg.toFixed(2),
      relativeVolume: rel.toFixed(2),
      isHighVolume: rel > 1.5,
      isVeryHighVolume: rel > 2.5,
      label: rel >= 3 ? 'Extremo' : rel >= 2 ? 'Muy Alto' : rel >= 1.5 ? 'Alto' : rel >= 0.8 ? 'Normal' : 'Bajo',
      volumeTrend: getVolTrend(closedCandles.slice(-20)),
      predominantBias: bias,
      barDynamics: evaluateVolumeBarDynamics(closedCandles, null),
      pressure: {
        buyPercent: buyPct.toFixed(1),
        sellPercent: sellPct.toFixed(1),
        dominance,
        bias
      }
    };
  }

  /**
   * Institutional Volume-Bar Microstructure Analyzer (4 Wyckoff / SMC Rules):
   * 1. Absorción (Esfuerzo vs Resultado): High volume bar (>=1.45x) with small body or long rejection wick.
   * 2. Secado en Pullback vs Cuchillo en Contra: Decreasing volume on counter-trend pullback (+1 P3)
   *    vs explosive unabsorbed counter-volume smash (>=2.1x full body against trade -> blocks premature entry).
   * 3. Gasolina en Ruptura: Breakout bar backed by >=1.35x volume vs <0.65x low-volume fakeout risk.
   * 4. Volumen Climático (Stopping Volume): >=2.7x 35-bar climax spike (+1 on Liquidity Sweep reversal, -1 if chasing late run).
   */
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

    // 1. Absorption Detection (last or previous closed bar)
    const bullAbsorbLast = lastRelVol >= 1.45 && (lastLowerWick >= 0.45 || (lastBodyRatio <= 0.30 && last.close >= last.low + lastRng * 0.55));
    const bullAbsorbPrev = prevRelVol >= 1.55 && prevLowerWick >= 0.48 && last.close >= prev.close;
    const hasBullAbsorption = bullAbsorbLast || bullAbsorbPrev;
    const bullAbsVol = bullAbsorbLast ? lastRelVol : prevRelVol;

    const bearAbsorbLast = lastRelVol >= 1.45 && (lastUpperWick >= 0.45 || (lastBodyRatio <= 0.30 && last.close <= last.high - lastRng * 0.55));
    const bearAbsorbPrev = prevRelVol >= 1.55 && prevUpperWick >= 0.48 && last.close <= prev.close;
    const hasBearAbsorption = bearAbsorbLast || bearAbsorbPrev;
    const bearAbsVol = bearAbsorbLast ? lastRelVol : prevRelVol;

    // 2. Climax Volume Detection (highest or >=2.7x across last 35 bars)
    const climaxStart = Math.max(0, endIdx - 35);
    let maxPriorVol = 0;
    for (let i = climaxStart; i < endIdx; i++) {
      if ((closed[i].volume || 0) > maxPriorVol) maxPriorVol = closed[i].volume || 0;
    }
    const isClimaxBar = lastRelVol >= 2.7 && (last.volume >= maxPriorVol * 0.95);

    // 3. Impulse vs Pullback Dry-Up over recent 16 bars
    const recent16 = closed.slice(Math.max(0, endIdx - 15), endIdx + 1);
    let bullVolSum = 0, bullCnt = 0, bearVolSum = 0, bearCnt = 0;
    for (const c of recent16) {
      if (c.close >= c.open) { bullVolSum += c.volume || 0; bullCnt++; }
      else { bearVolSum += c.volume || 0; bearCnt++; }
    }
    const avgBullVol = bullCnt > 0 ? bullVolSum / bullCnt : avgVol20;
    const avgBearVol = bearCnt > 0 ? bearVolSum / bearCnt : avgVol20;

    // Live UI neutral readout (when direction === null)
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

    // A. Knife-catch protection: explosive full-body counter-volume bar with NO rejection wick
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

    // B. Absorption in favor vs against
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

    // C. Pullback Volume Dry-Up (healthy low-volume retest into OB / FVG / ORB)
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

    // D. Breakout Volume Validation (when trigger is BOS / CHoCH / ORB breakout)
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

    // E. Climax / Stopping Volume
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

  function getVolTrend(candles) {
    if (!candles || candles.length < 10) return 'stable';
    const half = Math.floor(candles.length / 2);
    const h1 = candles.slice(0, half);
    const h2 = candles.slice(half);
    const a1 = h1.reduce((s, c) => s + c.volume, 0) / h1.length;
    const a2 = h2.reduce((s, c) => s + c.volume, 0) / h2.length;
    const r = a1 > 0 ? a2 / a1 : 1;
    return r > 1.25 ? 'increasing' : r < 0.75 ? 'decreasing' : 'stable';
  }

  // ===== SECONDARY CONFLUENCES: CANDLESTICK & CHARTIST PATTERNS =====
  // Strictly secondary boosters — NEVER standalone trade triggers.
  function detectPatterns(candles, structure) {
    const closedCandles = getClosedCandles(candles);
    if (closedCandles.length < 5) {
      return { candlePatterns: [], chartPatterns: [] };
    }

    const avgRange = getAvgRange(closedCandles, closedCandles.length, 20);
    const candlePatterns = [];
    const chartPatterns = [];

    if (closedCandles.length >= 3) {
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

      // Engulfing
      if (isBull0 && isBear1 && c0.close >= c1.open && c0.open <= c1.close && body0 > body1 * 1.05 && body0 > avgRange * 0.25) {
        candlePatterns.push({ name: 'bullish_engulfing', label: 'Envolvente Alcista', direction: 'bullish', points: 2, time: c0.time, index: idx });
      }
      if (isBear0 && isBull1 && c0.close <= c1.open && c0.open >= c1.close && body0 > body1 * 1.05 && body0 > avgRange * 0.25) {
        candlePatterns.push({ name: 'bearish_engulfing', label: 'Envolvente Bajista', direction: 'bearish', points: 2, time: c0.time, index: idx });
      }

      // Pin Bars
      let hasBullPin = false;
      let hasBearPin = false;
      if (range0 > avgRange * 0.45 && lowerWick0 >= Math.max(body0 * 1.8, range0 * 0.55) && upperWick0 <= range0 * 0.25) {
        hasBullPin = true;
        candlePatterns.push({ name: 'bullish_pin_bar', label: 'Pin Bar Alcista', direction: 'bullish', points: 2, time: c0.time, index: idx });
      }
      if (range0 > avgRange * 0.45 && upperWick0 >= Math.max(body0 * 1.8, range0 * 0.55) && lowerWick0 <= range0 * 0.25) {
        hasBearPin = true;
        candlePatterns.push({ name: 'bearish_pin_bar', label: 'Pin Bar Bajista', direction: 'bearish', points: 2, time: c0.time, index: idx });
      }

      // Morning / Evening Star
      if (isBear2 && body2 > avgRange * 0.45 && body1 < body2 * 0.4 && isBull0 && c0.close > (c2.open + c2.close) / 2) {
        candlePatterns.push({ name: 'morning_star', label: 'Estrella de la Mañana', direction: 'bullish', points: 2, time: c0.time, index: idx });
      }
      if (isBull2 && body2 > avgRange * 0.45 && body1 < body2 * 0.4 && isBear0 && c0.close < (c2.open + c2.close) / 2) {
        candlePatterns.push({ name: 'evening_star', label: 'Estrella de la Tarde', direction: 'bearish', points: 2, time: c0.time, index: idx });
      }

      // Tweezers
      if (isBear1 && isBull0 && Math.abs(c0.low - c1.low) <= avgRange * 0.1 && lowerWick0 > range0 * 0.25) {
        candlePatterns.push({ name: 'tweezer_bottom', label: 'Pinzas de Piso', direction: 'bullish', points: 1, time: c0.time, index: idx });
      }
      if (isBull1 && isBear0 && Math.abs(c0.high - c1.high) <= avgRange * 0.1 && upperWick0 > range0 * 0.25) {
        candlePatterns.push({ name: 'tweezer_top', label: 'Pinzas de Techo', direction: 'bearish', points: 1, time: c0.time, index: idx });
      }

      // Rejection Wicks
      if (!hasBullPin && range0 > avgRange * 0.4 && lowerWick0 >= range0 * 0.48 && isBull0) {
        candlePatterns.push({ name: 'bullish_rejection', label: 'Rechazo Alcista', direction: 'bullish', points: 1, time: c0.time, index: idx });
      }
      if (!hasBearPin && range0 > avgRange * 0.4 && upperWick0 >= range0 * 0.48 && isBear0) {
        candlePatterns.push({ name: 'bearish_rejection', label: 'Rechazo Bajista', direction: 'bearish', points: 1, time: c0.time, index: idx });
      }
    }

    // Chartist Figures
    if (structure && closedCandles.length >= 40) {
      const { swingHighs = [], swingLows = [] } = structure;
      const lastIdx = closedCandles.length - 1;
      const currentClose = closedCandles[lastIdx].close;
      const tolerance = avgRange * 0.8;

      // Double Bottom
      if (swingLows.length >= 2) {
        const sl1 = swingLows[swingLows.length - 2];
        const sl2 = swingLows[swingLows.length - 1];
        if (sl2.index >= lastIdx - 80 && sl2.index - sl1.index >= 5 && Math.abs(sl1.price - sl2.price) <= tolerance) {
          const midHighs = swingHighs.filter(h => h.index > sl1.index && h.index < sl2.index);
          const neckline = midHighs.length > 0 ? Math.max(...midHighs.map(h => h.price)) : null;
          const minFloor = Math.min(sl1.price, sl2.price);
          if (neckline && neckline > Math.max(sl1.price, sl2.price) + avgRange * 1.2 && currentClose >= minFloor - avgRange * 0.15) {
            chartPatterns.push({ name: 'double_bottom', label: 'Doble Piso', direction: 'bullish', points: 2, level: (sl1.price + sl2.price) / 2, neckline });
          }
        }
      }

      // Double Top
      if (swingHighs.length >= 2) {
        const sh1 = swingHighs[swingHighs.length - 2];
        const sh2 = swingHighs[swingHighs.length - 1];
        if (sh2.index >= lastIdx - 80 && sh2.index - sh1.index >= 5 && Math.abs(sh1.price - sh2.price) <= tolerance) {
          const midLows = swingLows.filter(l => l.index > sh1.index && l.index < sh2.index);
          const neckline = midLows.length > 0 ? Math.min(...midLows.map(l => l.price)) : null;
          const maxCeiling = Math.max(sh1.price, sh2.price);
          if (neckline && neckline < Math.min(sh1.price, sh2.price) - avgRange * 1.2 && currentClose <= maxCeiling + avgRange * 0.15) {
            chartPatterns.push({ name: 'double_top', label: 'Doble Techo', direction: 'bearish', points: 2, level: (sh1.price + sh2.price) / 2, neckline });
          }
        }
      }

      // Inverse Head & Shoulders
      if (swingLows.length >= 3) {
        const ls = swingLows[swingLows.length - 3];
        const head = swingLows[swingLows.length - 2];
        const rs = swingLows[swingLows.length - 1];
        if (rs.index >= lastIdx - 90 && head.price < ls.price - avgRange * 0.5 && head.price < rs.price - avgRange * 0.5 && Math.abs(ls.price - rs.price) <= avgRange * 1.2 && currentClose > rs.price) {
          chartPatterns.push({ name: 'inverse_head_and_shoulders', label: 'HCH Invertido', direction: 'bullish', points: 2, level: head.price });
        }
      }

      // Head & Shoulders
      if (swingHighs.length >= 3) {
        const ls = swingHighs[swingHighs.length - 3];
        const head = swingHighs[swingHighs.length - 2];
        const rs = swingHighs[swingHighs.length - 1];
        if (rs.index >= lastIdx - 90 && head.price > ls.price + avgRange * 0.5 && head.price > rs.price + avgRange * 0.5 && Math.abs(ls.price - rs.price) <= avgRange * 1.2 && currentClose < rs.price) {
          chartPatterns.push({ name: 'head_and_shoulders', label: 'Hombro-Cabeza-Hombro', direction: 'bearish', points: 2, level: head.price });
        }
      }

      // Wedges
      if (swingHighs.length >= 2 && swingLows.length >= 2) {
        const sh1 = swingHighs[swingHighs.length - 2];
        const sh2 = swingHighs[swingHighs.length - 1];
        const sl1 = swingLows[swingLows.length - 2];
        const sl2 = swingLows[swingLows.length - 1];
        if (sh2.index >= lastIdx - 60 && sl2.index >= lastIdx - 60) {
          if (sh2.price < sh1.price && sl2.price < sl1.price && (sh1.price - sh2.price) > (sl1.price - sl2.price) * 1.25) {
            chartPatterns.push({ name: 'falling_wedge', label: 'Cuña Alcista', direction: 'bullish', points: 1, level: sl2.price });
          }
          if (sh2.price > sh1.price && sl2.price > sl1.price && (sl2.price - sl1.price) > (sh2.price - sh1.price) * 1.25) {
            chartPatterns.push({ name: 'rising_wedge', label: 'Cuña Bajista', direction: 'bearish', points: 1, level: sh2.price });
          }
        }
      }
    }

    return { candlePatterns, chartPatterns };
  }

  function getSecondaryPatternConfluence(patterns, tradeDirection) {
    if (!patterns) return { bonusScore: 0, labels: [], hasCandleConfirmation: false };
    const targetDir = tradeDirection === 'long' ? 'bullish' : 'bearish';
    const matchedCandles = (patterns.candlePatterns || []).filter(p => p.direction === targetDir);
    const matchedCharts = (patterns.chartPatterns || []).filter(p => p.direction === targetDir);

    let rawPoints = 0;
    const labels = [];

    if (matchedCandles.length > 0) {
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

  // ===== PRIORITY HARD FILTERS: PRIMARY TREND + PREDOMINANT VOLUME =====
  function resolvePrimaryTrend(structure, htfTrend, htfAnalysis) {
    const tfTrend = (structure && structure.trend) || 'neutral';
    const macroTrend = (structure && structure.macroTrend) || tfTrend;

    const t4h = htfAnalysis && htfAnalysis['4h'] && htfAnalysis['4h'].structure
      ? htfAnalysis['4h'].structure.trend
      : 'neutral';
    const t1d = htfAnalysis && htfAnalysis['1d'] && htfAnalysis['1d'].structure
      ? htfAnalysis['1d'].structure.trend
      : 'neutral';

    let htfBias = 'neutral';
    if (t4h !== 'neutral' && t1d !== 'neutral') {
      if (t4h === t1d) {
        htfBias = t4h;
      } else if (macroTrend === t4h || macroTrend === t1d) {
        htfBias = macroTrend;
      } else {
        htfBias = 'neutral';
      }
    } else if (t4h !== 'neutral') {
      htfBias = t4h;
    } else if (t1d !== 'neutral') {
      htfBias = t1d;
    } else if (typeof htfTrend === 'string' && htfTrend !== 'neutral') {
      htfBias = htfTrend;
    }

    if (htfBias === 'neutral') return tfTrend;
    if (tfTrend === htfBias) return htfBias;
    if (tfTrend === 'neutral') return htfBias;

    // Crucial Multi-Timeframe Rule: if the current timeframe (e.g. 15m) is actively trending OPPOSITE
    // to Macro HTF (4H/1D), NEVER force counter-current-trend signals — wait until current TF aligns!
    return 'neutral';
  }

  /**
   * Evaluates whether Lower Timeframes (LTF: 5m / 1m) accompany the Macro + Current TF direction.
   * Prevents stepping in front of an opposing LTF impulse while rewarding full MTF+LTF alignment.
   */
  function evaluateLTFAlignment(ltfCandles, direction) {
    if (!Array.isArray(ltfCandles) || ltfCandles.length < 30) {
      return { status: 'neutral', trend: 'neutral', emaAligned: true, volBias: 'neutral', summary: 'LTF sin datos suficientes' };
    }
    const slice = ltfCandles.slice(-160);
    const closed = getClosedCandles(slice);
    if (closed.length < 25) {
      return { status: 'neutral', trend: 'neutral', emaAligned: true, volBias: 'neutral', summary: 'LTF en formación' };
    }

    const st = analyzeStructure(slice);
    const vol = analyzeVolume(slice);
    const ema20 = calculateEMA(closed, 20);
    const ema50 = calculateEMA(closed, Math.min(50, closed.length));
    const lastClose = closed[closed.length - 1].close;
    const targetBias = direction === 'long' ? 'bullish' : 'bearish';
    const oppBias = direction === 'long' ? 'bearish' : 'bullish';

    const ltfTrend = st.currentTrend !== 'neutral' ? st.currentTrend : st.trend;
    const volBias = (vol && vol.pressure && vol.pressure.bias) || 'neutral';
    const ema20Aligned = ema20 === null ? true : (direction === 'long' ? lastClose >= ema20 : lastClose <= ema20);
    const ema20Opposed = ema20 === null ? false : (direction === 'long' ? lastClose < ema20 * 0.999 : lastClose > ema20 * 1.001);
    const ema50Opposed = ema50 === null ? false : (direction === 'long' ? lastClose < ema50 * 0.9985 : lastClose > ema50 * 1.0015);

    // Recent 4-bar directional momentum check (detects sharp V-bounces or dumps against the setup)
    const recent4 = closed.slice(-4);
    const netMove4 = recent4.length >= 2 ? lastClose - recent4[0].open : 0;
    const avgR = getAvgRange(closed, closed.length, 20);
    const sharpOpposingImpulse = direction === 'long'
      ? netMove4 < -avgR * 1.8
      : netMove4 > avgR * 1.8;

    // Opposed if LTF structure is against us AND price is on the wrong side of EMA20/50, OR a sharp opposing LTF impulse is underway
    if (
      (ltfTrend === oppBias && (ema20Opposed || volBias === oppBias)) ||
      (ema20Opposed && ema50Opposed && volBias === oppBias) ||
      sharpOpposingImpulse
    ) {
      return {
        status: 'counter',
        trend: ltfTrend,
        emaAligned: false,
        volBias,
        summary: `Tendencia LTF en contra (${ltfTrend === 'bullish' ? 'Alcista' : ltfTrend === 'bearish' ? 'Bajista' : 'Impulso contrario'})`
      };
    }

    if (ltfTrend === targetBias && (ema20Aligned || volBias === targetBias)) {
      return {
        status: 'aligned',
        trend: ltfTrend,
        emaAligned: ema20Aligned,
        volBias,
        summary: `Tendencia LTF acompañando (${targetBias === 'bullish' ? 'Alcista' : 'Bajista'})`
      };
    }

    return {
      status: 'neutral',
      trend: ltfTrend,
      emaAligned: ema20Aligned,
      volBias,
      summary: 'LTF en transición / consolidación en zona'
    };
  }

    function getDirectionalGate(candles, structure, htfTrend, volume, htfAnalysis) {
    const volData = volume || analyzeVolume(candles);
    const volumeBias = volData
      ? (volData.predominantBias ||
         (volData.pressure && volData.pressure.bias) ||
         (volData.pressure && volData.pressure.dominance === 'buyers'
           ? 'bullish'
           : volData.pressure && volData.pressure.dominance === 'sellers'
           ? 'bearish'
           : 'neutral'))
      : 'neutral';

    const tfTrend = (structure && structure.trend) || 'neutral';
    const primaryTrend = resolvePrimaryTrend(structure, htfTrend, htfAnalysis);

    // Mandatory Hard Filters:
    // Bearish trend/volume strictly blocks LONG; Bullish trend/volume strictly blocks SHORT.
    const allowLong = primaryTrend === 'bullish' && volumeBias === 'bullish';
    const allowShort = primaryTrend === 'bearish' && volumeBias === 'bearish';

    let blockReason = null;
    if (!allowLong && !allowShort) {
      const t4h = htfAnalysis && htfAnalysis['4h'] && htfAnalysis['4h'].structure ? htfAnalysis['4h'].structure.trend : 'neutral';
      const t1d = htfAnalysis && htfAnalysis['1d'] && htfAnalysis['1d'].structure ? htfAnalysis['1d'].structure.trend : 'neutral';
      if (tfTrend !== 'neutral' && ((t4h !== 'neutral' && tfTrend !== t4h) || (t1d !== 'neutral' && tfTrend !== t1d))) {
        blockReason = `Filtro Multi-TF: Tendencia actual (${tfTrend === 'bullish' ? 'Alcista' : 'Bajista'}) aún no acompaña a Macro 4H/1D.`;
      } else if (primaryTrend === 'neutral' || volumeBias === 'neutral') {
        blockReason = `Filtro Prioritario: Esperando definición de Tendencia (${primaryTrend}) y Volumen Predominante (${volumeBias}).`;
      } else {
        blockReason = `Filtro Prioritario: Conflicto entre Tendencia Principal (${primaryTrend === 'bullish' ? 'Alcista' : 'Bajista'}) y Volumen Predominante (${volumeBias === 'bullish' ? 'Comprador' : 'Vendedor'}).`;
      }
    }

    return {
      primaryTrend,
      currentTrend: tfTrend,
      volumeBias,
      allowLong,
      allowShort,
      blockReason
    };
  }

  // ===== SIGNALS (Symmetric LONG & SHORT with Priority Hard Filters) =====
  function generateSignals(candles, structure, obs, fvgs, liquidity, pd, htfTrend, volume, htfAnalysis, providedPatterns) {
    if (!candles || candles.length < 30 || !structure) return [];

    const volData = volume || analyzeVolume(candles);
    const gate = getDirectionalGate(candles, structure, htfTrend, volData, htfAnalysis);
    if (!gate.allowLong && !gate.allowShort) {
      return [];
    }

    const signals = [];
    const currentCandle = candles[candles.length - 1];
    const currentPrice = currentCandle.close;
    const closedCandles = getClosedCandles(candles);
    const closedLen = closedCandles.length;
    const proximityThreshold = currentPrice * 0.003;
    const session = getCurrentSession();
    const patterns = providedPatterns || detectPatterns(candles, structure);

    // ---- LONG SIGNALS ----
    if (gate.allowLong) {
      const secPatterns = getSecondaryPatternConfluence(patterns, 'long');
      const longKnifeCheck = evaluateVolumeBarDynamics(closedCandles, 'long');

      // 1. Bullish Order Block
      for (const ob of (obs || []).filter(o => o.type === 'ob_bullish')) {
        if (longKnifeCheck.blockEntry) break;
        const isInside = currentPrice >= ob.bottom && currentPrice <= ob.top;
        const isNear = Math.abs(currentPrice - ob.top) <= proximityThreshold || Math.abs(ob.bottom - currentPrice) <= proximityThreshold;
        if (isInside || isNear) {
          const confluence = scoreConfluence('long', { ob, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
          const sl = ob.bottom - (ob.top - ob.bottom) * 0.3;
          const tp = findTarget(currentPrice, 'long', fvgs, liquidity, pd, htfAnalysis);
          const rr = calcRR(currentPrice, sl, tp);
          if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
            signals.push({
              type: 'long',
              entry: currentPrice,
              sl,
              tp,
              rr: rr.toFixed(2),
              confidence: confluence.level,
              reason: buildSignalReason('long', 'OB alcista', ob, confluence, secPatterns),
              time: currentCandle.time,
              confluences: confluence.details
            });
          }
        }
      }

      // 2. Bullish FVG
      for (const fvg of (fvgs || []).filter(f => f.type === 'fvg_bullish')) {
        if (longKnifeCheck.blockEntry) break;
        const isInside = currentPrice >= fvg.bottom && currentPrice <= fvg.top;
        const isNear = Math.abs(currentPrice - fvg.top) <= proximityThreshold || Math.abs(fvg.bottom - currentPrice) <= proximityThreshold;
        if (isInside || isNear) {
          const confluence = scoreConfluence('long', { fvg, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
          const sl = fvg.bottom - (fvg.top - fvg.bottom) * 0.5;
          const tp = findTarget(currentPrice, 'long', fvgs, liquidity, pd, htfAnalysis);
          const rr = calcRR(currentPrice, sl, tp);
          if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
            signals.push({
              type: 'long',
              entry: currentPrice,
              sl,
              tp,
              rr: rr.toFixed(2),
              confidence: confluence.level,
              reason: buildSignalReason('long', 'FVG alcista', fvg, confluence, secPatterns),
              time: currentCandle.time,
              confluences: confluence.details
            });
          }
        }
      }

      // 3. Bullish Liquidity Sweep
      const bullSweep = findRecentLiquiditySweep('long', liquidity, closedCandles);
      if (bullSweep) {
        const confluence = scoreConfluence('long', { sweep: true, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
        const sl = bullSweep.extreme - Math.max(currentPrice - bullSweep.extreme, currentPrice * 0.001) * 0.15;
        const tp = findTarget(currentPrice, 'long', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
          signals.push({
            type: 'long',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: confluence.level,
            reason: buildSignalReason('long', `Sweep de liquidez (${bullSweep.extreme.toFixed(0)})`, null, confluence, secPatterns),
            time: currentCandle.time,
            confluences: confluence.details
          });
        }
      }

      // 4. Confirmed Closed-Body Bullish BOS / CHoCH in Discount
      const lastBullBreak = [...(structure.bos || []), ...(structure.choch || [])]
        .filter(b => b.type.includes('bullish') && b.confirmed !== false)
        .sort((a, b) => b.index - a.index)[0];

      if (lastBullBreak && lastBullBreak.index >= closedLen - 15 && pd && pd.position === 'discount') {
        const confluence = scoreConfluence('long', { bosBreak: lastBullBreak, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
        const sl = findSwingLow(closedCandles, 12) - currentPrice * 0.001;
        const tp = findTarget(currentPrice, 'long', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
          const breakLabel = lastBullBreak.type.includes('choch') ? 'CHoCH alcista confirmado' : 'BOS alcista';
          signals.push({
            type: 'long',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: confluence.level,
            reason: buildSignalReason('long', breakLabel, null, confluence, secPatterns),
            time: currentCandle.time,
            confluences: confluence.details
          });
        }
      }

      // 5. Deep Historical Macro Bullish POI Reaction (1D / 1W unmitigated OB Bull or FVG Bull when local 15m/1h lacks history)
      const macroMapLong = getMacroMapContext(currentPrice, 'long', htfAnalysis);
      if (macroMapLong && macroMapLong.supportingZone && signals.length === 0) {
        const mz = macroMapLong.supportingZone;
        const confluence = scoreConfluence('long', { pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
        const zoneSpan = Math.max(mz.top - mz.bottom, currentPrice * 0.004);
        const sl = Math.min(mz.bottom - zoneSpan * 0.25, findSwingLow(closedCandles, 12) - currentPrice * 0.001);
        const tp = findTarget(currentPrice, 'long', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl < currentPrice && tp > currentPrice && rr >= 1.1) {
          signals.push({
            type: 'long',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: confluence.level,
            reason: buildSignalReason('long', `${mz.tag} Macro ${mz.tf.toUpperCase()}`, mz, confluence, secPatterns),
            time: currentCandle.time,
            confluences: confluence.details
          });
        }
      }
    }

    // ---- SHORT SIGNALS ----
    if (gate.allowShort) {
      const secPatterns = getSecondaryPatternConfluence(patterns, 'short');
      const shortKnifeCheck = evaluateVolumeBarDynamics(closedCandles, 'short');

      // 1. Bearish Order Block
      for (const ob of (obs || []).filter(o => o.type === 'ob_bearish')) {
        if (shortKnifeCheck.blockEntry) break;
        const isInside = currentPrice >= ob.bottom && currentPrice <= ob.top;
        const isNear = Math.abs(currentPrice - ob.top) <= proximityThreshold || Math.abs(ob.bottom - currentPrice) <= proximityThreshold;
        if (isInside || isNear) {
          const confluence = scoreConfluence('short', { ob, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
          const sl = ob.top + (ob.top - ob.bottom) * 0.3;
          const tp = findTarget(currentPrice, 'short', fvgs, liquidity, pd, htfAnalysis);
          const rr = calcRR(currentPrice, sl, tp);
          if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
            signals.push({
              type: 'short',
              entry: currentPrice,
              sl,
              tp,
              rr: rr.toFixed(2),
              confidence: confluence.level,
              reason: buildSignalReason('short', 'OB bajista', ob, confluence, secPatterns),
              time: currentCandle.time,
              confluences: confluence.details
            });
          }
        }
      }

      // 2. Bearish FVG
      for (const fvg of (fvgs || []).filter(f => f.type === 'fvg_bearish')) {
        if (shortKnifeCheck.blockEntry) break;
        const isInside = currentPrice >= fvg.bottom && currentPrice <= fvg.top;
        const isNear = Math.abs(currentPrice - fvg.top) <= proximityThreshold || Math.abs(fvg.bottom - currentPrice) <= proximityThreshold;
        if (isInside || isNear) {
          const confluence = scoreConfluence('short', { fvg, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
          const sl = fvg.top + (fvg.top - fvg.bottom) * 0.5;
          const tp = findTarget(currentPrice, 'short', fvgs, liquidity, pd, htfAnalysis);
          const rr = calcRR(currentPrice, sl, tp);
          if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
            signals.push({
              type: 'short',
              entry: currentPrice,
              sl,
              tp,
              rr: rr.toFixed(2),
              confidence: confluence.level,
              reason: buildSignalReason('short', 'FVG bajista', fvg, confluence, secPatterns),
              time: currentCandle.time,
              confluences: confluence.details
            });
          }
        }
      }

      // 3. Bearish Liquidity Sweep
      const bearSweep = findRecentLiquiditySweep('short', liquidity, closedCandles);
      if (bearSweep) {
        const confluence = scoreConfluence('short', { sweep: true, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
        const sl = bearSweep.extreme + Math.max(bearSweep.extreme - currentPrice, currentPrice * 0.001) * 0.15;
        const tp = findTarget(currentPrice, 'short', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
          signals.push({
            type: 'short',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: confluence.level,
            reason: buildSignalReason('short', `Sweep de liquidez (${bearSweep.extreme.toFixed(0)})`, null, confluence, secPatterns),
            time: currentCandle.time,
            confluences: confluence.details
          });
        }
      }

      // 4. Confirmed Closed-Body Bearish BOS / CHoCH in Premium
      const lastBearBreak = [...(structure.bos || []), ...(structure.choch || [])]
        .filter(b => b.type.includes('bearish') && b.confirmed !== false)
        .sort((a, b) => b.index - a.index)[0];

      if (lastBearBreak && lastBearBreak.index >= closedLen - 15 && pd && pd.position === 'premium') {
        const confluence = scoreConfluence('short', { bosBreak: lastBearBreak, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
        const sl = findSwingHigh(closedCandles, 12) + currentPrice * 0.001;
        const tp = findTarget(currentPrice, 'short', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
          const breakLabel = lastBearBreak.type.includes('choch') ? 'CHoCH bajista confirmado' : 'BOS bajista';
          signals.push({
            type: 'short',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: confluence.level,
            reason: buildSignalReason('short', breakLabel, null, confluence, secPatterns),
            time: currentCandle.time,
            confluences: confluence.details
          });
        }
      }

      // 5. Deep Historical Macro Bearish POI Reaction (1D / 1W unmitigated OB Bear or FVG Bear)
      const macroMapShort = getMacroMapContext(currentPrice, 'short', htfAnalysis);
      if (macroMapShort && macroMapShort.supportingZone && signals.length === 0) {
        const mz = macroMapShort.supportingZone;
        const confluence = scoreConfluence('short', { pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice });
        const zoneSpan = Math.max(mz.top - mz.bottom, currentPrice * 0.004);
        const sl = Math.max(mz.top + zoneSpan * 0.25, findSwingHigh(closedCandles, 12) + currentPrice * 0.001);
        const tp = findTarget(currentPrice, 'short', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl > currentPrice && tp < currentPrice && rr >= 1.1) {
          signals.push({
            type: 'short',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: confluence.level,
            reason: buildSignalReason('short', `${mz.tag} Macro ${mz.tf.toUpperCase()}`, mz, confluence, secPatterns),
            time: currentCandle.time,
            confluences: confluence.details
          });
        }
      }
    }

    return dedup(signals);
  }

  // ===== MULTI-YEAR HISTORICAL MACRO INSTITUTIONAL MAP (1W + 1D + 4H) =====
  /**
   * Extracts all unmitigated multi-year Order Blocks, FVGs, and Liquidity Pools across 1W, 1D, and 4H
   * so intraday signals (15m/5m/1m) never go blind when price breaks outside recent 1,000-bar ranges.
   */
  function buildMacroInstitutionalMap(candlesByTf) {
    const zones = [];
    const tfOrder = ['1w', '1d', '4h'];
    for (const tf of tfOrder) {
      const candles = candlesByTf && candlesByTf[tf];
      if (!Array.isArray(candles) || candles.length < 30) continue;
      const st = analyzeStructure(candles);
      const obs = detectOrderBlocks(candles, st);
      const fvgs = detectFVG(candles);
      const liqs = detectLiquidity(candles, st);
      const pd = calculatePremiumDiscount(candles, st);

      for (const ob of obs) {
        const isBull = ob.type === 'ob_bullish';
        zones.push({
          tf,
          kind: 'ob',
          key: isBull ? 'ob_bull' : 'ob_bear',
          tag: isBull ? 'OB Bull' : 'OB Bear',
          direction: isBull ? 'long' : 'short',
          top: ob.top,
          bottom: ob.bottom,
          price: (ob.top + ob.bottom) / 2,
          strength: ob.strength || 'moderate',
          time: ob.startTime
        });
      }

      for (const fvg of fvgs) {
        const isBull = fvg.type === 'fvg_bullish';
        zones.push({
          tf,
          kind: 'fvg',
          key: isBull ? 'fvg_bull' : 'fvg_bear',
          tag: isBull ? 'FVG Bull' : 'FVG Bear',
          direction: isBull ? 'long' : 'short',
          top: fvg.top,
          bottom: fvg.bottom,
          price: fvg.ce || (fvg.top + fvg.bottom) / 2,
          strength: 'moderate',
          time: fvg.endTime || fvg.startTime
        });
      }

      for (const liq of liqs) {
        const isHigh = liq.type && liq.type.includes('high');
        zones.push({
          tf,
          kind: 'liq',
          key: isHigh ? 'liq_high' : 'liq_low',
          tag: isHigh ? 'LIQ High' : 'LIQ Low',
          direction: isHigh ? 'short' : 'long',
          top: liq.price,
          bottom: liq.price,
          price: liq.price,
          strength: liq.type && liq.type.includes('equal') ? 'strong' : 'moderate',
          time: liq.time
        });
      }
    }

    const cycle1w = candlesByTf && candlesByTf['1w'] && candlesByTf['1w'].length >= 20 ? candlesByTf['1w'] : null;
    const cycle1d = candlesByTf && candlesByTf['1d'] && candlesByTf['1d'].length >= 50 ? candlesByTf['1d'] : null;
    const refSeries = cycle1d || cycle1w || [];
    let cycleHigh = null;
    let cycleLow = null;
    if (refSeries.length > 0) {
      const lookSlice = refSeries.slice(-730); // 2-year macro dealing range
      cycleHigh = Math.max(...lookSlice.map(c => c.high));
      cycleLow = Math.min(...lookSlice.map(c => c.low));
    }

    return {
      zones,
      cycleHigh,
      cycleLow,
      cycleEquilibrium: cycleHigh && cycleLow ? (cycleHigh + cycleLow) / 2 : null,
      counts: {
        w1: (candlesByTf && candlesByTf['1w'] ? candlesByTf['1w'].length : 0),
        d1: (candlesByTf && candlesByTf['1d'] ? candlesByTf['1d'].length : 0),
        h4: (candlesByTf && candlesByTf['4h'] ? candlesByTf['4h'].length : 0)
      }
    };
  }

  function getMacroMapContext(currentPrice, direction, htfAnalysis) {
    const macroMap = htfAnalysis && htfAnalysis.macroMap;
    if (!macroMap || !Array.isArray(macroMap.zones) || !currentPrice) return null;
    const tol = currentPrice * 0.0045; // 0.45% macro proximity tolerance

    let supportingZone = null;
    let opposingWall = null;

    for (const z of macroMap.zones) {
      if (z.kind === 'liq') continue;
      // Prioritize 1W and 1D deep historical zones
      const isMacroHTF = z.tf === '1w' || z.tf === '1d';
      const insideOrNear = currentPrice >= z.bottom - tol && currentPrice <= z.top + tol;
      if (!insideOrNear) continue;

      if (z.direction === direction) {
        if (!supportingZone || (isMacroHTF && supportingZone.tf === '4h')) {
          supportingZone = z;
        }
      } else if (isMacroHTF) {
        // Opposing 1D/1W institutional wall directly in front of entry (e.g. shorting right on top of a 1D/1W OB Bull)
        const strictlyInside = currentPrice >= z.bottom - currentPrice * 0.0015 && currentPrice <= z.top + currentPrice * 0.0015;
        if (strictlyInside && (!opposingWall || z.tf === '1w')) {
          opposingWall = z;
        }
      }
    }

    return { supportingZone, opposingWall };
  }

  // ===== CONFLUENCE SCORING =====
  function scoreConfluence(direction, opts) {
    const { ob, fvg, sweep, bosBreak, pd, session, liquidity, closedCandles, volData, secPatterns, htfAnalysis, currentPrice } = opts;
    let score = 0;
    const details = [
      `Tendencia ${direction === 'long' ? 'Alcista' : 'Bajista'}`,
      `Vol. ${direction === 'long' ? 'Comprador' : 'Vendedor'}`
    ];

    // Primary SMC POI quality
    if (ob) {
      score += 1;
      details.push(`OB ${ob.strength}`);
      if (ob.strength === 'strong') {
        score += 1;
        details.push('OB fuerte');
      }
    }
    if (fvg) {
      score += 1;
      details.push('FVG');
    }
    if (sweep) {
      score += 2;
      details.push('Liquidez barrida');
    }
    if (bosBreak) {
      score += 1;
      details.push(bosBreak.type.includes('choch') ? 'CHoCH confirmado' : 'BOS confirmado');
    }

    // Dealing range alignment
    if (pd) {
      if (direction === 'long' && pd.position === 'discount') {
        score += 1;
        details.push('Zona descuento');
      } else if (direction === 'short' && pd.position === 'premium') {
        score += 1;
        details.push('Zona premium');
      }
    }

    // Deep Multi-Year Macro Institutional Context (1W / 1D / 4H)
    const refP = currentPrice || (closedCandles && closedCandles.length > 0 ? closedCandles[closedCandles.length - 1].close : 0);
    const macroCtx = getMacroMapContext(refP, direction, htfAnalysis);
    if (macroCtx) {
      if (macroCtx.supportingZone) {
        const sz = macroCtx.supportingZone;
        const pts = sz.tf === '1w' || sz.tf === '1d' ? 2 : 1;
        score += pts;
        details.push(`Apoyo Macro ${sz.tf.toUpperCase()}: ${sz.tag} ($${sz.bottom.toFixed(0)}-$${sz.top.toFixed(0)})`);
      }
      if (macroCtx.opposingWall) {
        const ow = macroCtx.opposingWall;
        score = Math.max(1, score - 1);
        details.push(`⚠️ Cerca de muro ${ow.tf.toUpperCase()}: ${ow.tag} ($${ow.bottom.toFixed(0)}-$${ow.top.toFixed(0)})`);
      }
    }

    // Session Killzone
    if (session && session.isKillzoneActive) {
      score += 1;
      details.push(`⚡ ${session.killzoneLabel}`);
    }

    // Relative volume spike & Institutional Volume-Bar Micro-Dynamics (Absorption, Pullback Dry-Up, Breakout Fuel, Climax)
    if (volData && volData.isHighVolume) {
      score += 1;
      details.push(`Vol. Relativo ${volData.relativeVolume}x`);
    }

    const volDyn = evaluateVolumeBarDynamics(closedCandles, direction, {
      isSweep: !!sweep,
      isBreakout: !!bosBreak,
      breakoutIndex: bosBreak ? bosBreak.index : undefined
    });
    if (volDyn.scoreDelta !== 0) {
      score = Math.max(1, score + volDyn.scoreDelta);
    }
    if (volDyn.p3Labels.length > 0) {
      details.push(...volDyn.p3Labels);
    }
    if (volDyn.warnings.length > 0) {
      details.push(...volDyn.warnings);
    }

    // Nearby liquidity sweep (when primary trigger was OB/FVG)
    if (!sweep && findRecentLiquiditySweep(direction, liquidity, closedCandles)) {
      score += 1;
      details.push('Liquidez previa barrida');
    }

    // Secondary Confluences ONLY: Candlestick & Chartist Patterns
    if (secPatterns && secPatterns.bonusScore > 0) {
      score += secPatterns.bonusScore;
      details.push(...secPatterns.labels);
    }

      let level = 'low';
    if (score >= 5) level = 'high';
    else if (score >= 3) level = 'medium';

    return { score, level, details, volDynamics: volDyn };
  }

  function findRecentLiquiditySweep(direction, liquidity, closedCandles) {
    if (!closedCandles || closedCandles.length < 3 || !liquidity) return null;
    const recent = closedCandles.slice(-10);

    if (direction === 'long') {
      for (const liq of liquidity.filter(l => l.type.includes('low'))) {
        for (const c of recent) {
          if (c.low < liq.price && c.close > liq.price) {
            return { extreme: c.low, level: liq.price };
          }
        }
      }
    } else {
      for (const liq of liquidity.filter(l => l.type.includes('high'))) {
        for (const c of recent) {
          if (c.high > liq.price && c.close < liq.price) {
            return { extreme: c.high, level: liq.price };
          }
        }
      }
    }
    return null;
  }

  function buildSignalReason(direction, trigger, zone, confluence, secPatterns) {
    const dir = direction === 'long' ? 'Long' : 'Short';
    let reason = `${dir}: ${trigger}`;
    if (zone) reason += ` (${zone.bottom.toFixed(0)}-${zone.top.toFixed(0)})`;
    reason += `. Confluencias (${confluence.score}): ${confluence.details.join(' • ')}. `;

    if (secPatterns && secPatterns.hasCandleConfirmation) {
      reason += '✓ Confirmación secundaria de vela.';
    }
    return reason;
  }

  function findTarget(price, dir, fvgs, liquidity, pd, htfAnalysis) {
    const targets = [];
    const macroZones = (htfAnalysis && htfAnalysis.macroMap && htfAnalysis.macroMap.zones) || [];

    if (dir === 'long') {
      (fvgs || []).filter(f => f.type === 'fvg_bearish' && f.bottom > price).forEach(f => targets.push(f.bottom));
      (liquidity || []).filter(l => l.type.includes('high') && l.price > price).forEach(l => targets.push(l.price));
      if (pd && pd.rangeHigh > price) targets.push(pd.rangeHigh);

      // Multi-Year Macro Targets above current price (when local 1,000-candle range has no levels above)
      for (const mz of macroZones) {
        if ((mz.key === 'liq_high' || mz.key === 'fvg_bear' || mz.key === 'ob_bear') && mz.bottom > price) {
          targets.push(mz.bottom);
        }
      }
      targets.sort((a, b) => a - b);
      const min = price * 0.003;
      const maxReasonable = price * 1.045; // Cap intraday/swing TP within 4.5% so R:R stays realistic
      const valid = targets.filter(t => (t - price) >= min && t <= maxReasonable);
      if (valid.length > 0) return valid[0];
      const anyValid = targets.filter(t => (t - price) >= min);
      return anyValid.length > 0 ? Math.min(anyValid[0], price * 1.03) : price * 1.01;
    } else {
      (fvgs || []).filter(f => f.type === 'fvg_bullish' && f.top < price).forEach(f => targets.push(f.top));
      (liquidity || []).filter(l => l.type.includes('low') && l.price < price).forEach(l => targets.push(l.price));
      if (pd && pd.rangeLow < price) targets.push(pd.rangeLow);

      // Multi-Year Macro Targets below current price (crucial when BTC drops below recent 1,000-bar lows!)
      for (const mz of macroZones) {
        if ((mz.key === 'liq_low' || mz.key === 'fvg_bull' || mz.key === 'ob_bull') && mz.top < price) {
          targets.push(mz.top);
        }
      }
      targets.sort((a, b) => b - a);
      const min = price * 0.003;
      const minReasonable = price * 0.955; // Cap intraday/swing TP within 4.5%
      const valid = targets.filter(t => (price - t) >= min && t >= minReasonable);
      if (valid.length > 0) return valid[0];
      const anyValid = targets.filter(t => (price - t) >= min);
      return anyValid.length > 0 ? Math.max(anyValid[0], price * 0.97) : price * 0.99;
    }
  }

  function calcRR(entry, sl, tp) {
    const risk = Math.abs(entry - sl);
    const reward = Math.abs(tp - entry);
    return risk > 0 ? reward / risk : 0;
  }

  function findSwingLow(candles, n) {
    const start = Math.max(0, candles.length - n);
    let low = candles[candles.length - 1].low;
    for (let i = start; i < candles.length; i++) {
      if (candles[i].low < low) low = candles[i].low;
    }
    return low;
  }

  function findSwingHigh(candles, n) {
    const start = Math.max(0, candles.length - n);
    let high = candles[candles.length - 1].high;
    for (let i = start; i < candles.length; i++) {
      if (candles[i].high > high) high = candles[i].high;
    }
    return high;
  }

  function dedup(signals) {
    const unique = [];
    const order = { high: 3, medium: 2, low: 1 };
    for (const s of signals) {
      const ex = unique.find(u => u.type === s.type && Math.abs(u.entry - s.entry) < s.entry * 0.001);
      if (!ex) unique.push(s);
      else if (order[s.confidence] > order[ex.confidence]) unique[unique.indexOf(ex)] = s;
    }
    return unique.sort((a, b) => (order[b.confidence] || 0) - (order[a.confidence] || 0));
  }

  // ===== SESSIONS (DST-Aware for America/New_York & Europe/London) =====
  const _nySessionFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit', minute: '2-digit', hour12: false
  });
  const _ldnSessionFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/London',
    hour: '2-digit', minute: '2-digit', hour12: false
  });

  function _getZonedMinOfDay(fmt, dateObj) {
    const parts = fmt.formatToParts(dateObj);
    let h = 0, m = 0;
    for (const p of parts) {
      if (p.type === 'hour') h = parseInt(p.value, 10) % 24;
      if (p.type === 'minute') m = parseInt(p.value, 10);
    }
    return h * 60 + m;
  }

  function getCurrentSession() {
    const now = new Date();
    const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
    const ldnMin = _getZonedMinOfDay(_ldnSessionFmt, now);
    const nyMin  = _getZonedMinOfDay(_nySessionFmt, now);

    const sessions = [];
    if (utcMin >= 0 && utcMin < 8 * 60) sessions.push('Asia');
    if (ldnMin >= 8 * 60 && ldnMin < 17 * 60) sessions.push('Londres');
    if (nyMin >= 9 * 60 + 30 && nyMin < 16 * 60) sessions.push('New York');

    let kz = null;
    let isKZ = false;
    if (utcMin >= 0 && utcMin < 3 * 60) { kz = 'Asia Open'; isKZ = true; }
    else if (utcMin >= 6 * 60 && utcMin < 8 * 60) { kz = 'Asia Close'; isKZ = true; }
    else if (ldnMin >= 8 * 60 && ldnMin < 11 * 60) { kz = 'London Open'; isKZ = true; }
    else if (nyMin >= 9 * 60 + 30 && nyMin < 12 * 60) { kz = 'NY Open'; isKZ = true; }
    else if (ldnMin >= 15 * 60 && ldnMin < 17 * 60) { kz = 'London Close'; isKZ = true; }
    else if (nyMin >= 15 * 60 && nyMin < 16 * 60) { kz = 'NY Close'; isKZ = true; }

    return {
      sessionLabel: sessions.join(' / ') || 'Off-hours',
      killzoneLabel: kz || 'Ninguna',
      isKillzoneActive: isKZ
    };
  }

  function getAvgRange(candles, end, period) {
    const safeEnd = Math.min(end, candles.length);
    const start = Math.max(0, safeEnd - period);
    let sum = 0;
    let count = 0;
    for (let i = start; i < safeEnd; i++) {
      sum += candles[i].high - candles[i].low;
      count++;
    }
    return count > 0 ? sum / count : 1;
  }

  // ===== REFINED ENTRY (LTF Closed-Candle Confirmation) =====
  function refineEntry(signal, ltfCandles) {
    if (!ltfCandles || ltfCandles.length < 40) return null;

    const slice = ltfCandles.slice(-250);
    const structure = analyzeStructure(slice);

    const targetChoch = signal.type === 'long' ? 'choch_bullish' : 'choch_bearish';
    const targetBos = signal.type === 'long' ? 'bos_bullish' : 'bos_bearish';

    let entryConfirmation = null;

    for (let i = structure.choch.length - 1; i >= Math.max(0, structure.choch.length - 5); i--) {
      const ch = structure.choch[i];
      if (ch.type === targetChoch && ch.confirmed !== false) {
        const distToEntry = Math.abs(ch.price - signal.entry) / signal.entry;
        if (distToEntry < 0.005) {
          entryConfirmation = { type: 'choch', price: ch.price, time: ch.time, index: ch.index };
          break;
        }
      }
    }

    if (!entryConfirmation) {
      for (let i = structure.bos.length - 1; i >= Math.max(0, structure.bos.length - 5); i--) {
        const b = structure.bos[i];
        if (b.type === targetBos && b.confirmed !== false) {
          const distToEntry = Math.abs(b.price - signal.entry) / signal.entry;
          if (distToEntry < 0.005) {
            entryConfirmation = { type: 'bos', price: b.price, time: b.time, index: b.index };
            break;
          }
        }
      }
    }

    if (!entryConfirmation) return null;

    const refinedEntry = slice[slice.length - 1].close;
    let refinedSL;

    if (signal.type === 'long') {
      const lookStart = Math.max(0, entryConfirmation.index - 10);
      let swingLow = slice[lookStart].low;
      for (let i = lookStart; i <= entryConfirmation.index && i < slice.length; i++) {
        if (slice[i].low < swingLow) swingLow = slice[i].low;
      }
      refinedSL = swingLow - Math.max(signal.entry - swingLow, signal.entry * 0.0005) * 0.1;
      if (refinedSL >= refinedEntry || signal.tp <= refinedEntry) return null;
    } else {
      const lookStart = Math.max(0, entryConfirmation.index - 10);
      let swingHigh = slice[lookStart].high;
      for (let i = lookStart; i <= entryConfirmation.index && i < slice.length; i++) {
        if (slice[i].high > swingHigh) swingHigh = slice[i].high;
      }
      refinedSL = swingHigh + Math.max(swingHigh - signal.entry, signal.entry * 0.0005) * 0.1;
      if (refinedSL <= refinedEntry || signal.tp >= refinedEntry) return null;
    }

    const refinedRR = calcRR(refinedEntry, refinedSL, signal.tp);
    if (refinedRR <= parseFloat(signal.rr)) return null;

    const origRisk = Math.abs(signal.entry - signal.sl);
    const newRisk = Math.abs(refinedEntry - refinedSL);
    if (newRisk >= origRisk) return null;

    return {
      type: signal.type,
      entry: refinedEntry,
      sl: refinedSL,
      tp: signal.tp,
      rr: refinedRR.toFixed(2),
      originalEntry: signal.entry,
      originalSL: signal.sl,
      originalRR: signal.rr,
      confirmation: entryConfirmation,
      improvement: {
        slReduction: Math.abs(origRisk - newRisk).toFixed(2),
        slReductionPercent: ((1 - newRisk / origRisk) * 100).toFixed(1),
        rrImprovement: (refinedRR - parseFloat(signal.rr)).toFixed(2)
      },
      reason: `Entrada refinada: ${entryConfirmation.type.toUpperCase()} ${signal.type === 'long' ? 'alcista' : 'bajista'} confirmado en LTF. SL reducido ${((1 - newRisk / origRisk) * 100).toFixed(0)}%. R:R mejorado de 1:${signal.rr} → 1:${refinedRR.toFixed(2)}.`
    };
  }

  // ===== ICT ENGINE =====
  function getNYTime() {
    const now = new Date();
    const nyString = now.toLocaleString('en-US', { timeZone: 'America/New_York' });
    const ny = new Date(nyString);
    return { hours: ny.getHours(), minutes: ny.getMinutes(), full: ny };
  }

  const _clSessionFmt = new Intl.DateTimeFormat('es-CL', {
    timeZone: 'America/Santiago',
    hour: '2-digit', minute: '2-digit', hour12: false
  });

  function _nyHourMinToChileStr(nyH, nyM) {
    // Compute today's offset difference between America/New_York and America/Santiago
    const now = new Date();
    const nyMinNow = _getZonedMinOfDay(_nySessionFmt, now);
    const clParts = _clSessionFmt.formatToParts(now);
    let clH = 0, clM = 0;
    for (const p of clParts) {
      if (p.type === 'hour') clH = parseInt(p.value, 10) % 24;
      if (p.type === 'minute') clM = parseInt(p.value, 10);
    }
    const clMinNow = clH * 60 + clM;
    let diff = clMinNow - nyMinNow;
    if (diff < -720) diff += 1440;
    if (diff > 720) diff -= 1440;
    const targetCl = ((nyH * 60 + nyM + diff) % 1440 + 1440) % 1440;
    const outH = String(Math.floor(targetCl / 60)).padStart(2, '0');
    const outM = String(targetCl % 60).padStart(2, '0');
    return `${outH}:${outM}`;
  }

  function getICTKillzone() {
    const { hours, minutes } = getNYTime();
    const timeDecimal = hours + minutes / 60;

    let killzone = null;
    let isActive = false;

    if (timeDecimal >= 20 || timeDecimal < 2) {
      killzone = `Asian KZ (${_nyHourMinToChileStr(20, 0)}-${_nyHourMinToChileStr(2, 0)} CL)`;
      isActive = true;
    } else if (timeDecimal >= 2 && timeDecimal < 5) {
      killzone = `London Open KZ (${_nyHourMinToChileStr(2, 0)}-${_nyHourMinToChileStr(5, 0)} CL)`;
      isActive = true;
    } else if (timeDecimal >= 10 && timeDecimal < 11) {
      killzone = `Silver Bullet AM (${_nyHourMinToChileStr(10, 0)}-${_nyHourMinToChileStr(11, 0)} CL)`;
      isActive = true;
    } else if (timeDecimal >= 9.5 && timeDecimal < 12) {
      killzone = `NY Open KZ (${_nyHourMinToChileStr(9, 30)}-${_nyHourMinToChileStr(12, 0)} CL)`;
      isActive = true;
    }

    return { killzone, isActive, nyHours: hours, nyMinutes: minutes };
  }

  function getMidnightOpenPrice(candles) {
    if (!candles || candles.length === 0) return null;

    const { full: nyNow } = getNYTime();
    const midnightNY = new Date(nyNow);
    midnightNY.setHours(0, 0, 0, 0);
    const midnightTimestamp = Math.floor(midnightNY.getTime() / 1000);

    let closestCandle = null;
    let closestDiff = Infinity;

    for (const c of candles) {
      const diff = Math.abs(c.time - midnightTimestamp);
      if (diff < closestDiff) {
        closestDiff = diff;
        closestCandle = c;
      }
    }

    if (closestCandle && closestDiff < 900) {
      return closestCandle.open;
    }

    for (const c of candles) {
      if (c.time >= midnightTimestamp) return c.open;
    }

    return null;
  }

  // Detect Inversion Fair Value Gaps (IFVG) using ALL historical FVGs and closed-body inversions
  function detectIFVG(candles, fvgsInput) {
    const sourceFVGs = fvgsInput || detectAllFVGs(candles);
    const ifvgs = [];

    for (const fvg of sourceFVGs) {
      for (let i = fvg.index + 2; i < candles.length; i++) {
        const c = candles[i];
        if (c.closed === false) continue;

        if (fvg.type === 'fvg_bearish') {
          if (c.close > fvg.top && c.close > c.open) {
            const retested = isIFVGRetested(candles, i, fvg.top, fvg.bottom, 'bull');
            ifvgs.push({
              type: 'ifvg_bull',
              top: fvg.top,
              bottom: fvg.bottom,
              inversionIndex: i,
              inversionTime: c.time,
              retested,
              originalType: 'fvg_bearish'
            });
            break;
          }
        }

        if (fvg.type === 'fvg_bullish') {
          if (c.close < fvg.bottom && c.close < c.open) {
            const retested = isIFVGRetested(candles, i, fvg.top, fvg.bottom, 'bear');
            ifvgs.push({
              type: 'ifvg_bear',
              top: fvg.top,
              bottom: fvg.bottom,
              inversionIndex: i,
              inversionTime: c.time,
              retested,
              originalType: 'fvg_bullish'
            });
            break;
          }
        }
      }
    }

    return ifvgs;
  }

  function isIFVGRetested(candles, fromIndex, top, bottom, type) {
    for (let i = fromIndex + 1; i < candles.length; i++) {
      const c = candles[i];
      if (c.closed === false) continue;
      if (type === 'bull') {
        if (c.low <= top && c.close > bottom) {
          return { retested: true, index: i, time: c.time };
        }
      } else {
        if (c.high >= bottom && c.close < top) {
          return { retested: true, index: i, time: c.time };
        }
      }
    }
    return { retested: false };
  }

  function detectMSS(candles, direction) {
    if (!candles || candles.length < 35) return false;
    const slice = candles.slice(-200);
    const closedLen = (slice.length > 0 && slice[slice.length - 1].closed === false) ? slice.length - 1 : slice.length;
    const structure = analyzeStructure(slice);

    if (direction === 'long') {
      return [...structure.choch, ...structure.bos].some(
        b => b.type.includes('bullish') && b.confirmed !== false && b.index >= closedLen - 15
      );
    } else {
      return [...structure.choch, ...structure.bos].some(
        b => b.type.includes('bearish') && b.confirmed !== false && b.index >= closedLen - 15
      );
    }
  }

  function generateICTSignals(candles, structure, obs, fvgs, liquidity, pd, htfTrend, ltfCandles, volume, htfAnalysis, providedPatterns) {
    const ictKZ = getICTKillzone();
    const volData = volume || analyzeVolume(candles);
    const gate = getDirectionalGate(candles, structure, htfTrend, volData, htfAnalysis);
    const patterns = providedPatterns || detectPatterns(candles, structure);

    if (!ictKZ.isActive) {
      return {
        signals: [],
        outsideKZ: true,
        gate,
        patterns,
        killzoneStatus: 'Fuera de horario operativo (Esperando Killzone)',
        nextKZ: getNextKillzone()
      };
    }

    const midnightOpen = getMidnightOpenPrice(candles);
    const currentPrice = candles[candles.length - 1].close;

    let dailyBias = 'neutral';
    if (midnightOpen) {
      if (gate.primaryTrend === 'bullish' && currentPrice < midnightOpen) dailyBias = 'long_accumulation';
      else if (gate.primaryTrend === 'bearish' && currentPrice > midnightOpen) dailyBias = 'short_distribution';
      else if (currentPrice > midnightOpen) dailyBias = 'above_midnight';
      else dailyBias = 'below_midnight';
    }

    // Hard Filter Gate: block signals if Trend & Predominant Volume are not aligned
    if (!gate.allowLong && !gate.allowShort) {
      return {
        signals: [],
        outsideKZ: false,
        filterBlocked: true,
        filterReason: gate.blockReason,
        gate,
        patterns,
        killzoneStatus: ictKZ.killzone,
        midnightOpen,
        dailyBias
      };
    }

    // Lower Timeframe (LTF: 5m/1m) Accompaniment Gate:
    // Even when Macro P1 + Current TF are aligned, block entries if LTF is actively moving against the trade!
    const targetDir = gate.allowLong ? 'long' : 'short';
    const ltfCheck = evaluateLTFAlignment(ltfCandles, targetDir);
    if (ltfCheck.status === 'counter') {
      return {
        signals: [],
        outsideKZ: false,
        filterBlocked: true,
        filterReason: `Filtro Multi-TF: ${ltfCheck.summary} — esperando que baja temporalidad acompañe a P1 Macro.`,
        gate,
        ltfCheck,
        patterns,
        killzoneStatus: ictKZ.killzone,
        midnightOpen,
        dailyBias
      };
    }

    const baseSignals = generateSignals(candles, structure, obs, fvgs, liquidity, pd, htfTrend, volData, htfAnalysis, patterns);
    const allFVGs = detectAllFVGs(candles);
    const ifvgs = detectIFVG(candles, allFVGs);
    const closedLen = getClosedCandles(candles).length;

    const ictSignals = [];

    for (const signal of baseSignals) {
      let ictScore = 0;
      const ictDetails = [...(signal.confluences || [])];

      ictScore += 1;
      ictDetails.push(`⏰ ${ictKZ.killzone}`);

      if (signal.type === 'long' && (dailyBias === 'long_accumulation' || dailyBias === 'below_midnight')) {
        ictScore += 1;
        ictDetails.push('PO3: Bajo Midnight Open (Acumulación)');
      } else if (signal.type === 'short' && (dailyBias === 'short_distribution' || dailyBias === 'above_midnight')) {
        ictScore += 1;
        ictDetails.push('PO3: Sobre Midnight Open (Distribución)');
      }

      const relevantIFVG = ifvgs.find(ifvg => {
        if (signal.type === 'long' && ifvg.type === 'ifvg_bull') {
          return currentPrice >= ifvg.bottom && currentPrice <= ifvg.top * 1.002;
        }
        if (signal.type === 'short' && ifvg.type === 'ifvg_bear') {
          return currentPrice <= ifvg.top && currentPrice >= ifvg.bottom * 0.998;
        }
        return false;
      });

      if (relevantIFVG) {
        ictScore += 2;
        ictDetails.push('IFVG presente (Inversión confirmada)');
      }

      let hasLtfMSS = false;
      if (ltfCandles && ltfCandles.length > 35) {
        if (detectMSS(ltfCandles, signal.type)) {
          hasLtfMSS = true;
          ictScore += 1;
          ictDetails.push('MSS confirmado en LTF');
        }
      }
      const sigLtf = evaluateLTFAlignment(ltfCandles, signal.type);
      if (sigLtf.status === 'counter') continue;

      const baseRank = signal.confidence === 'high' ? 3 : signal.confidence === 'medium' ? 2 : 1;
      const totalScore = baseRank + ictScore;
      const sec = getSecondaryPatternConfluence(patterns, signal.type);
      const volDynIct = evaluateVolumeBarDynamics(candles, signal.type);
      if (volDynIct.blockEntry) continue;
      const p3ItemsList = [...sec.labels];
      for (const vl of volDynIct.p3Labels) {
        if (!p3ItemsList.includes(vl)) p3ItemsList.push(vl);
      }
      const p3Score = Math.min(4, sec.bonusScore + volDynIct.p3Bonus);
      const p2Score = Math.min(4, Math.max(2, totalScore - sec.bonusScore));
      const isLong = signal.type === 'long';
      const buyPctStr = volData && volData.pressure ? ` (${volData.pressure.buyPercent}%)` : '';
      const sellPctStr = volData && volData.pressure ? ` (${volData.pressure.sellPercent}%)` : '';
      const ltfAlignedFull = sigLtf.status === 'aligned' || hasLtfMSS;
      const p1Items = [
        `Tendencia Macro 1.000v: ${isLong ? 'Alcista' : 'Bajista'} (A FAVOR P1)`,
        ltfAlignedFull
          ? `Tendencia Actual + LTF: Acompañando movimiento ${isLong ? 'Alcista' : 'Bajista'}`
          : 'Tendencia Actual a favor · LTF consolidando en zona',
        `Flujo de Volumen: ${isLong ? `Comprador${buyPctStr}` : `Vendedor${sellPctStr}`}`
      ];
      const p1 = {
        status: ltfAlignedFull ? 'aligned' : 'partial',
        weight: ltfAlignedFull ? 100 : 80,
        badge: ltfAlignedFull ? 'A FAVOR P1 + LTF' : 'P1 + LTF EN ZONA',
        shortBadge: ltfAlignedFull ? '✓ A FAVOR' : '◐ ESPERAR LTF',
        summary: `A FAVOR de Tendencia Macro + Actual (${isLong ? 'Alcista' : 'Bajista'}) · ${sigLtf.summary}`,
        items: p1Items
      };

      const secSet = new Set(p3ItemsList);
      const p2Items = [];
      // Primary POI trigger from signal.reason prefix (e.g. "OB alcista (84200-84450)")
      const triggerPrefix = (signal.reason || '').split('.')[0].replace(/^(Long|Short):\s*/i, '').trim();
      if (triggerPrefix) p2Items.push(`Gatillo POI: ${triggerPrefix}`);
      for (const det of ictDetails) {
        if (secSet.has(det)) continue;
        if (/^Tendencia\s/i.test(det) || /^Vol(\.|umen)\s(Comprador|Vendedor)/i.test(det)) continue;
        if (!p2Items.includes(det)) p2Items.push(det);
      }

      // High confidence strictly requires LTF accompaniment too!
      let finalConf = totalScore >= 5 ? 'high' : totalScore >= 3 ? 'medium' : 'low';
      if (!ltfAlignedFull && finalConf === 'high') {
        finalConf = 'medium';
      }

      ictSignals.push({
        ...signal,
        strategy: 'SMC',
        ictScore,
        rankScore: p1.weight + p2Score * 10 + p3Score,
        priorityBreakdown: {
          p1,
          p2: {
            strategy: 'SMC',
            score: p2Score,
            label: triggerPrefix || `Estructura SMC/ICT (${ictKZ.killzone || 'Killzone'})`,
            items: p2Items
          },
          p3: { score: p3Score, items: p3ItemsList }
        },
        confluences: ictDetails,
        confidence: finalConf,
        midnightOpen,
        dailyBias,
        hasIFVG: !!relevantIFVG,
        reason: buildICTReason(signal, ictDetails, midnightOpen)
      });
    }

    // Symmetric IFVG Retest Signals (Strictly gated by Hard Filters)
    for (const ifvg of ifvgs) {
      if (!ifvg.retested || !ifvg.retested.retested) continue;
      if (ifvg.retested.index < closedLen - 5) continue;

      if (gate.allowLong && ifvg.type === 'ifvg_bull' && currentPrice >= ifvg.bottom && currentPrice <= ifvg.top * 1.003) {
        const sl = ifvg.bottom - (ifvg.top - ifvg.bottom) * 0.5;
        const tp = findTarget(currentPrice, 'long', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
          const volDynIfvg = evaluateVolumeBarDynamics(candles, 'long');
          if (!volDynIfvg.blockEntry) {
            const sec = getSecondaryPatternConfluence(patterns, 'long');
            const p3ItemsList = [...sec.labels, ...volDynIfvg.p3Labels];
            const details = ['Tendencia Alcista', 'Vol. Comprador', 'IFVG Bull Retest', `⏰ ${ictKZ.killzone}`, ...p3ItemsList];
            const p3Score = Math.min(4, sec.bonusScore + volDynIfvg.p3Bonus);
            const buyPctStr = volData && volData.pressure ? ` (${volData.pressure.buyPercent}%)` : '';
            const p1Items = [
              'Tendencia Macro 1.000v: Alcista (A FAVOR P1)',
              `Flujo de Volumen: Comprador${buyPctStr}`
            ];
            const p2Items = [
              `IFVG Bull Retest confirmado ($${ifvg.bottom.toFixed(0)} - $${ifvg.top.toFixed(0)})`,
              `⏰ ${ictKZ.killzone}`
            ];
            const p1 = {
              status: 'aligned',
              weight: 100,
              badge: 'A FAVOR P1',
              shortBadge: '✓ A FAVOR',
              summary: 'A FAVOR de Tendencia 1.000v (Alcista) + Volumen Comprador',
              items: p1Items
            };
            ictSignals.push({
              strategy: 'SMC',
              type: 'long',
              entry: currentPrice,
              sl,
              tp,
              rr: rr.toFixed(2),
              confidence: p3Score > 0 ? 'high' : 'medium',
              time: candles[candles.length - 1].time,
              ictScore: 4 + p3Score,
              rankScore: p1.weight + 40 + p3Score,
              priorityBreakdown: {
                p1,
                p2: { strategy: 'SMC', score: 4, label: 'IFVG Bull Retest confirmado', items: p2Items },
                p3: { score: p3Score, items: p3ItemsList }
              },
              hasIFVG: true,
              midnightOpen,
              dailyBias,
              confluences: details,
              reason: `Long: IFVG Bull en retest (${ifvg.bottom.toFixed(0)}-${ifvg.top.toFixed(0)}). FVG bajista invertido con cierre de cuerpo. ${details.join(' • ')}.`
            });
          }
        }
      }

      if (gate.allowShort && ifvg.type === 'ifvg_bear' && currentPrice <= ifvg.top && currentPrice >= ifvg.bottom * 0.997) {
        const sl = ifvg.top + (ifvg.top - ifvg.bottom) * 0.5;
        const tp = findTarget(currentPrice, 'short', fvgs, liquidity, pd, htfAnalysis);
        const rr = calcRR(currentPrice, sl, tp);
        if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
          const volDynIfvg = evaluateVolumeBarDynamics(candles, 'short');
          if (!volDynIfvg.blockEntry) {
            const sec = getSecondaryPatternConfluence(patterns, 'short');
            const p3ItemsList = [...sec.labels, ...volDynIfvg.p3Labels];
            const details = ['Tendencia Bajista', 'Vol. Vendedor', 'IFVG Bear Retest', `⏰ ${ictKZ.killzone}`, ...p3ItemsList];
            const p3Score = Math.min(4, sec.bonusScore + volDynIfvg.p3Bonus);
            const sellPctStr = volData && volData.pressure ? ` (${volData.pressure.sellPercent}%)` : '';
            const p1Items = [
              'Tendencia Macro 1.000v: Bajista (A FAVOR P1)',
              `Flujo de Volumen: Vendedor${sellPctStr}`
            ];
            const p2Items = [
              `IFVG Bear Retest confirmado ($${ifvg.bottom.toFixed(0)} - $${ifvg.top.toFixed(0)})`,
              `⏰ ${ictKZ.killzone}`
            ];
            const p1 = {
              status: 'aligned',
              weight: 100,
              badge: 'A FAVOR P1',
              shortBadge: '✓ A FAVOR',
              summary: 'A FAVOR de Tendencia 1.000v (Bajista) + Volumen Vendedor',
              items: p1Items
            };
            ictSignals.push({
              strategy: 'SMC',
              type: 'short',
              entry: currentPrice,
              sl,
              tp,
              rr: rr.toFixed(2),
              confidence: p3Score > 0 ? 'high' : 'medium',
              time: candles[candles.length - 1].time,
              ictScore: 4 + p3Score,
              rankScore: p1.weight + 40 + p3Score,
              priorityBreakdown: {
                p1,
                p2: { strategy: 'SMC', score: 4, label: 'IFVG Bear Retest confirmado', items: p2Items },
                p3: { score: p3Score, items: p3ItemsList }
              },
              hasIFVG: true,
              midnightOpen,
              dailyBias,
              confluences: details,
              reason: `Short: IFVG Bear en retest (${ifvg.bottom.toFixed(0)}-${ifvg.top.toFixed(0)}). FVG alcista invertido con cierre de cuerpo. ${details.join(' • ')}.`
            });
          }
        }
      }
    }

    return {
      signals: dedup(ictSignals),
      outsideKZ: false,
      gate,
      patterns,
      killzoneStatus: ictKZ.killzone,
      midnightOpen,
      dailyBias
    };
  }

  function buildICTReason(signal, details, midnightOpen) {
    let reason = signal.reason || '';
    reason += ` | ICT: ${details.join(' • ')}`;
    if (midnightOpen) reason += ` | MO: ${midnightOpen.toFixed(0)}`;
    return reason;
  }

  function getNextKillzone() {
    const { hours, minutes } = getNYTime();
    const t = hours + minutes / 60;
    if (t >= 20 || t < 2) return 'Asian KZ Activa';
    if (t >= 2 && t < 5) return 'London Open Activa';
    if (t >= 5 && t < 9.5) return 'NY Open en ' + Math.floor((9.5 - t) * 60) + 'min';
    if (t >= 9.5 && t < 12) return 'NY Open Activa';
    if (t >= 12 && t < 20) return 'Asian KZ en ' + Math.floor((20 - t) * 60) + 'min';
    return '';
  }

  // ===== PUBLIC API =====
  return {
    analyzeStructure,
    detectOrderBlocks,
    detectFVG,
    detectLiquidity,
    calculatePremiumDiscount,
    buildMacroInstitutionalMap,
    getMacroMapContext,
    detectPatterns,
    getSecondaryPatternConfluence,
    getDirectionalGate,
    evaluateLTFAlignment,
    generateSignals,
    generateICTSignals,
    detectIFVG,
    getICTKillzone,
    getMidnightOpenPrice,
    analyzeVolume,
    evaluateVolumeBarDynamics,
    getCurrentSession,
    refineEntry
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SMC };
}
