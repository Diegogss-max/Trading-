/**
 * Signal Generator (SMC / ICT Institutional Engine)
 * Hierarchy:
 * 1. HARD FILTERS (Mandatory Priority Gates):
 *    - Primary Trend (1,000-candle expanded structure + HTF 4H/1D alignment)
 *    - Predominant Volume (institutional buying vs selling volume flow)
 *    -> Bearish trend/volume strictly prohibits LONG signals; Bullish trend/volume strictly prohibits SHORT signals.
 * 2. PRIMARY TRIGGERS (SMC / ICT POIs):
 *    - Unmitigated Order Blocks, Fair Value Gaps, Liquidity Sweeps, Confirmed Closed-Body BOS/CHoCH in P/D
 *    -> Symmetric support for both LONG and SHORT setups.
 * 3. SECONDARY CONFLUENCES (Confidence Boosters ONLY, never standalone triggers):
 *    - Candlestick patterns (Engulfing, Pin Bars, Morning/Evening Star, Tweezers, Rejections)
 *    - Chartist figures (Double Top/Bottom, Head & Shoulders / Inverse H&S, Contracting Wedges)
 */

const { analyzeVolume, evaluateVolumeBarDynamics } = require('./volume');
const { detectPatterns, getSecondaryPatternConfluence } = require('./patterns');

function getClosedCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const last = candles[candles.length - 1];
  if (last && last.closed === false && candles.length > 1) {
    return candles.slice(0, -1);
  }
  return candles;
}

function resolvePrimaryTrend(structure, htfAnalysis) {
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
  }

  if (htfBias === 'neutral') return tfTrend;
  if (tfTrend === 'neutral' || tfTrend === htfBias) return htfBias;
  if (t4h === t1d && t4h !== 'neutral') return htfBias;

  // Conflicting HTF vs expanded TF structure -> neutral (blocks forced trades)
  return 'neutral';
}

function getDirectionalGate(candles, structure, htfAnalysis, volume) {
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

  const primaryTrend = resolvePrimaryTrend(structure, htfAnalysis);

  return {
    primaryTrend,
    volumeBias,
    allowLong: primaryTrend === 'bullish' && volumeBias === 'bullish',
    allowShort: primaryTrend === 'bearish' && volumeBias === 'bearish'
  };
}

function generateSignals(candles, context) {
  const {
    structure,
    obs = [],
    fvgs = [],
    liquidity = [],
    pd,
    htfAnalysis,
    timeframe,
    session,
    volume,
    patterns: providedPatterns
  } = context;

  if (!candles || candles.length < 30 || !structure) return [];

  const gate = getDirectionalGate(candles, structure, htfAnalysis, volume);
  if (!gate.allowLong && !gate.allowShort) {
    return [];
  }

  const signals = [];
  const currentCandle = candles[candles.length - 1];
  const currentPrice = currentCandle.close;
  const closedCandles = getClosedCandles(candles);
  const closedLen = closedCandles.length;

  const patterns = providedPatterns || detectPatterns(candles, structure);
  const inKillzone = session ? session.isKillzoneActive : false;
  const proximityThreshold = currentPrice * 0.003;

  // ==========================================
  // LONG SIGNALS (Requires Bullish Trend + Bullish Predominant Volume)
  // ==========================================
  if (gate.allowLong) {
    const secPatterns = getSecondaryPatternConfluence(patterns, 'long');
    const longKnifeCheck = evaluateVolumeBarDynamics(closedCandles, 'long');

    // 1. Bullish Order Block
    for (const ob of obs.filter(o => o.type === 'ob_bullish')) {
      if (longKnifeCheck.blockEntry) break;
      const isInside = currentPrice >= ob.bottom && currentPrice <= ob.top;
      const isAboveNear = currentPrice - ob.top > 0 && currentPrice - ob.top <= proximityThreshold;
      const isBelowNear = ob.bottom - currentPrice > 0 && ob.bottom - currentPrice <= proximityThreshold;

      if (isInside || isAboveNear || isBelowNear) {
        const sl = ob.bottom - (ob.top - ob.bottom) * 0.3;
        const tp = findNextTarget(currentPrice, 'long', fvgs, liquidity, pd);
        const rr = calculateRR(currentPrice, sl, tp);

        if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
          const conf = evaluateConfluence('long', { ob, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
          signals.push(attachSMCPriority({
            strategy: 'SMC',
            type: 'long',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: conf.level,
            confluences: conf.details,
            reason: buildReason('long', 'order_block', ob, pd, gate, structure, inKillzone, conf),
            time: currentCandle.time,
            timeframe
          }, 'Order Block Alcista', conf, secPatterns));
        }
      }
    }

    // 2. Bullish FVG
    for (const fvg of fvgs.filter(f => f.type === 'fvg_bullish')) {
      if (longKnifeCheck.blockEntry) break;
      const isInside = currentPrice >= fvg.bottom && currentPrice <= fvg.top;
      const isAboveNear = currentPrice - fvg.top >= 0 && currentPrice - fvg.top <= proximityThreshold;
      const isBelowNear = fvg.bottom - currentPrice >= 0 && fvg.bottom - currentPrice <= proximityThreshold;

      if (isInside || isAboveNear || isBelowNear) {
        const sl = fvg.bottom - (fvg.top - fvg.bottom) * 0.5;
        const tp = findNextTarget(currentPrice, 'long', fvgs, liquidity, pd);
        const rr = calculateRR(currentPrice, sl, tp);

        if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
          const conf = evaluateConfluence('long', { fvg, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
          signals.push(attachSMCPriority({
            strategy: 'SMC',
            type: 'long',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: conf.level,
            confluences: conf.details,
            reason: buildReason('long', 'fvg', fvg, pd, gate, structure, inKillzone, conf),
            time: currentCandle.time,
            timeframe
          }, 'FVG Alcista', conf, secPatterns));
        }
      }
    }

    // 3. Bullish Liquidity Sweep (sell-side liquidity swept + closed back above)
    const recentLowSweep = detectLiquiditySweep(closedCandles, liquidity, 'low');
    if (recentLowSweep) {
      const sl = recentLowSweep.sweepLow - Math.max(currentPrice - recentLowSweep.sweepLow, currentPrice * 0.001) * 0.15;
      const tp = findNextTarget(currentPrice, 'long', fvgs, liquidity, pd);
      const rr = calculateRR(currentPrice, sl, tp);

      if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
        const conf = evaluateConfluence('long', { sweep: true, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
        signals.push(attachSMCPriority({
          strategy: 'SMC',
          type: 'long',
          entry: currentPrice,
          sl,
          tp,
          rr: rr.toFixed(2),
          confidence: conf.level,
          confluences: conf.details,
          reason: buildReason('long', 'sweep', recentLowSweep, pd, gate, structure, inKillzone, conf),
          time: currentCandle.time,
          timeframe
        }, 'Liquidity Sweep Alcista', conf, secPatterns));
      }
    }

    // 4. Confirmed Closed-Body Bullish BOS/CHoCH + Discount Zone
    const lastBullishBreak = [...(structure.bos || []), ...(structure.choch || [])]
      .filter(b => b.type.includes('bullish') && b.confirmed !== false)
      .sort((a, b) => b.index - a.index)[0];

    if (lastBullishBreak && pd && pd.position === 'discount' && lastBullishBreak.index >= closedLen - 15) {
      const swingLow = findRecentSwingLow(closedCandles, 12);
      const sl = swingLow - Math.max(currentPrice - swingLow, currentPrice * 0.001) * 0.1;
      const tp = findNextTarget(currentPrice, 'long', fvgs, liquidity, pd);
      const rr = calculateRR(currentPrice, sl, tp);

      if (sl < currentPrice && tp > currentPrice && rr >= 1.0) {
        const conf = evaluateConfluence('long', { bosBreak: lastBullishBreak, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
        signals.push(attachSMCPriority({
          strategy: 'SMC',
          type: 'long',
          entry: currentPrice,
          sl,
          tp,
          rr: rr.toFixed(2),
          confidence: conf.level,
          confluences: conf.details,
          reason: buildReason('long', 'structure_break', lastBullishBreak, pd, gate, structure, inKillzone, conf),
          time: currentCandle.time,
          timeframe
        }, 'BOS/CHoCH Alcista Confirmado', conf, secPatterns));
      }
    }
  }

  // ==========================================
  // SHORT SIGNALS (Requires Bearish Trend + Bearish Predominant Volume)
  // ==========================================
  if (gate.allowShort) {
    const secPatterns = getSecondaryPatternConfluence(patterns, 'short');
    const shortKnifeCheck = evaluateVolumeBarDynamics(closedCandles, 'short');

    // 1. Bearish Order Block
    for (const ob of obs.filter(o => o.type === 'ob_bearish')) {
      if (shortKnifeCheck.blockEntry) break;
      const isInside = currentPrice >= ob.bottom && currentPrice <= ob.top;
      const isAboveNear = currentPrice - ob.top > 0 && currentPrice - ob.top <= proximityThreshold;
      const isBelowNear = ob.bottom - currentPrice > 0 && ob.bottom - currentPrice <= proximityThreshold;

      if (isInside || isAboveNear || isBelowNear) {
        const sl = ob.top + (ob.top - ob.bottom) * 0.3;
        const tp = findNextTarget(currentPrice, 'short', fvgs, liquidity, pd);
        const rr = calculateRR(currentPrice, sl, tp);

        if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
          const conf = evaluateConfluence('short', { ob, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
          signals.push(attachSMCPriority({
            strategy: 'SMC',
            type: 'short',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: conf.level,
            confluences: conf.details,
            reason: buildReason('short', 'order_block', ob, pd, gate, structure, inKillzone, conf),
            time: currentCandle.time,
            timeframe
          }, 'Order Block Bajista', conf, secPatterns));
        }
      }
    }

    // 2. Bearish FVG
    for (const fvg of fvgs.filter(f => f.type === 'fvg_bearish')) {
      if (shortKnifeCheck.blockEntry) break;
      const isInside = currentPrice >= fvg.bottom && currentPrice <= fvg.top;
      const isAboveNear = currentPrice - fvg.top >= 0 && currentPrice - fvg.top <= proximityThreshold;
      const isBelowNear = fvg.bottom - currentPrice >= 0 && fvg.bottom - currentPrice <= proximityThreshold;

      if (isInside || isAboveNear || isBelowNear) {
        const sl = fvg.top + (fvg.top - fvg.bottom) * 0.5;
        const tp = findNextTarget(currentPrice, 'short', fvgs, liquidity, pd);
        const rr = calculateRR(currentPrice, sl, tp);

        if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
          const conf = evaluateConfluence('short', { fvg, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
          signals.push(attachSMCPriority({
            strategy: 'SMC',
            type: 'short',
            entry: currentPrice,
            sl,
            tp,
            rr: rr.toFixed(2),
            confidence: conf.level,
            confluences: conf.details,
            reason: buildReason('short', 'fvg', fvg, pd, gate, structure, inKillzone, conf),
            time: currentCandle.time,
            timeframe
          }, 'FVG Bajista', conf, secPatterns));
        }
      }
    }

    // 3. Bearish Liquidity Sweep (buy-side liquidity swept + closed back below)
    const recentHighSweep = detectLiquiditySweep(closedCandles, liquidity, 'high');
    if (recentHighSweep) {
      const sl = recentHighSweep.sweepHigh + Math.max(recentHighSweep.sweepHigh - currentPrice, currentPrice * 0.001) * 0.15;
      const tp = findNextTarget(currentPrice, 'short', fvgs, liquidity, pd);
      const rr = calculateRR(currentPrice, sl, tp);

      if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
        const conf = evaluateConfluence('short', { sweep: true, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
        signals.push(attachSMCPriority({
          strategy: 'SMC',
          type: 'short',
          entry: currentPrice,
          sl,
          tp,
          rr: rr.toFixed(2),
          confidence: conf.level,
          confluences: conf.details,
          reason: buildReason('short', 'sweep', recentHighSweep, pd, gate, structure, inKillzone, conf),
          time: currentCandle.time,
          timeframe
        }, 'Liquidity Sweep Bajista', conf, secPatterns));
      }
    }

    // 4. Confirmed Closed-Body Bearish BOS/CHoCH + Premium Zone
    const lastBearishBreak = [...(structure.bos || []), ...(structure.choch || [])]
      .filter(b => b.type.includes('bearish') && b.confirmed !== false)
      .sort((a, b) => b.index - a.index)[0];

    if (lastBearishBreak && pd && pd.position === 'premium' && lastBearishBreak.index >= closedLen - 15) {
      const swingHigh = findRecentSwingHigh(closedCandles, 12);
      const sl = swingHigh + Math.max(swingHigh - currentPrice, currentPrice * 0.001) * 0.1;
      const tp = findNextTarget(currentPrice, 'short', fvgs, liquidity, pd);
      const rr = calculateRR(currentPrice, sl, tp);

      if (sl > currentPrice && tp < currentPrice && rr >= 1.0) {
        const conf = evaluateConfluence('short', { bosBreak: lastBearishBreak, pd, inKillzone, volume, liquidity, candles: closedCandles, secPatterns });
        signals.push(attachSMCPriority({
          strategy: 'SMC',
          type: 'short',
          entry: currentPrice,
          sl,
          tp,
          rr: rr.toFixed(2),
          confidence: conf.level,
          confluences: conf.details,
          reason: buildReason('short', 'structure_break', lastBearishBreak, pd, gate, structure, inKillzone, conf),
          time: currentCandle.time,
          timeframe
        }, 'BOS/CHoCH Bajista Confirmado', conf, secPatterns));
      }
    }
  }

  return deduplicateSignals(signals);
}

function evaluateConfluence(direction, opts) {
  const { ob, fvg, sweep, bosBreak, pd, inKillzone, volume, liquidity, candles, secPatterns } = opts;
  let score = 0;
  const details = [
    `Tendencia ${direction === 'long' ? 'Alcista' : 'Bajista'} (Filtro OK)`,
    `Volumen ${direction === 'long' ? 'Comprador' : 'Vendedor'} (Filtro OK)`
  ];

  // Primary POI quality
  if (ob) {
    score += ob.strength === 'strong' ? 2 : 1;
    details.push(`OB ${ob.strength}`);
  }
  if (fvg) {
    score += 1;
    details.push('FVG activo');
  }
  if (sweep) {
    score += 2;
    details.push('Barrido de liquidez');
  }
  if (bosBreak) {
    score += 1;
    details.push(bosBreak.type.includes('choch') ? 'CHoCH confirmado (cierre)' : 'BOS confirmado');
  }

  // Dealing range alignment
  if (pd) {
    if (direction === 'long' && pd.position === 'discount') {
      score += 2;
      details.push('Zona Descuento');
    } else if (direction === 'short' && pd.position === 'premium') {
      score += 2;
      details.push('Zona Premium');
    }
  }

  // Killzone active
  if (inKillzone) {
    score += 1;
    details.push('⚡ En Killzone');
  }

  // Relative volume expansion & Institutional Volume-Bar Micro-Dynamics
  if (volume && volume.isHighVolume) {
    score += 1;
    details.push('Expansión Vol. Relativo');
  }

  const volDyn = evaluateVolumeBarDynamics(candles, direction, {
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

  // Nearby liquidity sweep confirmation (when primary trigger was OB/FVG)
  if (!sweep && detectLiquiditySweep(candles, liquidity, direction === 'long' ? 'low' : 'high')) {
    score += 1;
    details.push('Liquidez previa barrida');
  }

  // Secondary Confluence ONLY: Candlestick patterns & Chartist figures
  if (secPatterns && secPatterns.bonusScore > 0) {
    score += secPatterns.bonusScore;
    details.push(...secPatterns.labels);
  }

  let level = 'low';
  if (score >= 5) level = 'high';
  else if (score >= 3) level = 'medium';

  return { score, level, details, volDynamics: volDyn };
}

function findRecentSwingLow(candles, lookback) {
  const recent = candles.slice(-lookback);
  let lowest = recent[0].low;
  for (const c of recent) {
    if (c.low < lowest) lowest = c.low;
  }
  return lowest;
}

function findRecentSwingHigh(candles, lookback) {
  const recent = candles.slice(-lookback);
  let highest = recent[0].high;
  for (const c of recent) {
    if (c.high > highest) highest = c.high;
  }
  return highest;
}

function findNextTarget(price, direction, fvgs, liquidity, pd) {
  const targets = [];

  if (direction === 'long') {
    for (const fvg of fvgs.filter(f => f.type === 'fvg_bearish' && f.bottom > price)) {
      targets.push(fvg.bottom);
    }
    for (const liq of liquidity.filter(l => l.type.includes('high') && l.price > price)) {
      targets.push(liq.price);
    }
    if (pd && pd.rangeHigh > price) targets.push(pd.rangeHigh);
    targets.push(price * 1.01);
  } else {
    for (const fvg of fvgs.filter(f => f.type === 'fvg_bullish' && f.top < price)) {
      targets.push(fvg.top);
    }
    for (const liq of liquidity.filter(l => l.type.includes('low') && l.price < price)) {
      targets.push(liq.price);
    }
    if (pd && pd.rangeLow < price) targets.push(pd.rangeLow);
    targets.push(price * 0.99);
  }

  targets.sort((a, b) => (direction === 'long' ? a - b : b - a));

  const minDistance = price * 0.003;
  const validTargets = targets.filter(t => Math.abs(t - price) >= minDistance);

  return validTargets.length > 0 ? validTargets[0] : targets[targets.length - 1];
}

function calculateRR(entry, sl, tp) {
  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp - entry);
  return risk > 0 ? reward / risk : 0;
}

function buildReason(direction, trigger, zone, pd, gate, structure, inKillzone, conf) {
  const dir = direction === 'long' ? 'Long' : 'Short';
  const dirAdj = direction === 'long' ? 'alcista' : 'bajista';
  const pdText = pd ? (pd.position === 'premium' ? 'Premium' : pd.position === 'discount' ? 'Descuento' : 'Equilibrio') : 'N/A';

  let reason = `${dir}: `;
  if (trigger === 'order_block') {
    reason += `Order Block ${dirAdj} (${formatPrice(zone.bottom)} - ${formatPrice(zone.top)}). `;
  } else if (trigger === 'fvg') {
    reason += `FVG ${dirAdj} (${formatPrice(zone.bottom)} - ${formatPrice(zone.top)}). `;
  } else if (trigger === 'sweep') {
    const lvl = direction === 'long' ? zone.sweepLow : zone.sweepHigh;
    reason += `Liquidity Sweep en ${formatPrice(lvl)} con cierre de rechazo. `;
  } else if (trigger === 'structure_break') {
    reason += `${zone.type.includes('choch') ? 'CHoCH' : 'BOS'} ${dirAdj} confirmado al cierre en ${formatPrice(zone.price)}. `;
  }

  reason += `Zona: ${pdText}. Confluencias (${conf.score}): ${conf.details.join(' • ')}.`;
  return reason;
}

function detectLiquiditySweep(closedCandles, liquidity, type) {
  if (!closedCandles || closedCandles.length < 3 || !liquidity) return null;
  const recent = closedCandles.slice(-8);

  if (type === 'low') {
    for (const liq of liquidity.filter(l => l.type.includes('low'))) {
      for (let i = 0; i < recent.length; i++) {
        if (recent[i].low < liq.price && recent[i].close > liq.price) {
          return { sweepLow: recent[i].low, liquidityPrice: liq.price };
        }
      }
    }
  } else {
    for (const liq of liquidity.filter(l => l.type.includes('high'))) {
      for (let i = 0; i < recent.length; i++) {
        if (recent[i].high > liq.price && recent[i].close < liq.price) {
          return { sweepHigh: recent[i].high, liquidityPrice: liq.price };
        }
      }
    }
  }

  return null;
}

function formatPrice(price) {
  return Number(price).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function attachSMCPriority(signal, p2Label, conf, secPatterns) {
  const volLabels = (conf && conf.volDynamics && Array.isArray(conf.volDynamics.p3Labels)) ? conf.volDynamics.p3Labels : [];
  const volBonus = (conf && conf.volDynamics && conf.volDynamics.p3Bonus) ? conf.volDynamics.p3Bonus : 0;
  const p3Items = [...(secPatterns && secPatterns.labels ? secPatterns.labels : []), ...volLabels];
  const p3Score = Math.min(4, (secPatterns ? secPatterns.bonusScore : 0) + volBonus);
  const p2Score = Math.max(1, conf.score - p3Score);
  const isLong = signal.type === 'long';
  const p1Items = [
    `Tendencia Macro 1.000v: ${isLong ? 'Alcista' : 'Bajista'} (Filtro P1 OK)`,
    `Volumen Predominante: ${isLong ? 'Comprador' : 'Vendedor'} (Filtro P1 OK)`
  ];
  const p1 = {
    status: 'aligned',
    weight: 100,
    badge: 'A FAVOR P1',
    summary: `A FAVOR de Tendencia 1.000v (${isLong ? 'Alcista' : 'Bajista'}) + Volumen ${isLong ? 'Comprador' : 'Vendedor'}`,
    items: p1Items
  };

  // Extract P2 specific items (exclude P1 trend/volume lines and P3 secondary pattern labels)
  const p3Set = new Set(p3Items);
  const extraP2 = (conf.details || []).filter(d =>
    !p3Set.has(d) &&
    !/^Tendencia\s/i.test(d) &&
    !/^Vol(\.|umen)\s/i.test(d)
  );
  const p2Items = [p2Label, ...extraP2.filter(x => x.toLowerCase() !== p2Label.toLowerCase())];

  const rankScore = p1.weight + Math.min(4, p2Score) * 10 + Math.min(4, p3Score);
  return {
    ...signal,
    rankScore,
    priorityBreakdown: {
      p1,
      p2: { strategy: 'SMC', score: Math.min(4, p2Score), label: p2Label, items: p2Items },
      p3: { score: Math.min(4, p3Score), items: p3Items }
    }
  };
}

function deduplicateSignals(signals) {
  const unique = [];
  const confidenceOrder = { high: 3, medium: 2, low: 1 };

  for (const signal of signals) {
    const existing = unique.find(s =>
      s.type === signal.type &&
      Math.abs(s.entry - signal.entry) < signal.entry * 0.001
    );
    if (!existing) {
      unique.push(signal);
    } else if (confidenceOrder[signal.confidence] > confidenceOrder[existing.confidence]) {
      const idx = unique.indexOf(existing);
      unique[idx] = signal;
    }
  }

  return unique.sort((a, b) => {
    const confA = confidenceOrder[a.confidence] || 0;
    const confB = confidenceOrder[b.confidence] || 0;
    return confB - confA;
  });
}

module.exports = { generateSignals, getDirectionalGate, resolvePrimaryTrend };
