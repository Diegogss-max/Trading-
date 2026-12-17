const express = require('express');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const http = require('http');
const { BinanceClient } = require('./binance');
const { analyzeStructure } = require('./smc/structure');
const { detectOrderBlocks } = require('./smc/orderBlocks');
const { detectFVG } = require('./smc/fvg');
const { detectLiquidity } = require('./smc/liquidity');
const { calculatePremiumDiscount } = require('./smc/premiumDiscount');
const { generateSignals } = require('./smc/signals');
const { getCurrentSession, getSessionForTime } = require('./smc/sessions');
const { analyzeDisplacement, analyzeRangeDisplacement } = require('./smc/displacement');
const { analyzeVolume, getVolumeAtIndex } = require('./smc/volume');
const { detectPatterns } = require('./smc/patterns');
const { analyzeORB } = require('./orb/orbEngine');
const { SignalHistory } = require('./signalHistory');
const { TradeSimulator } = require('./simulator');
const { getMacroNews } = require('./news');
const { getNewsSentinelReport, applyNewsConfluenceToSignal } = require('./newsSentinel');
const { BacktestLab, loadServerLearnedRules, saveServerLearnedRules, runServerBacktest } = require('./backtester');
const { sendWelcomeEmail } = require('./welcomeEmail');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Signal history instance
const signalHistory = new SignalHistory();

// Trade simulator instance
const simulator = new TradeSimulator();

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.json());

// API endpoint to capture and save early access leads + send Welcome Email (MVP Validation)
app.post('/api/register-lead', async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Email inválido o no suministrado' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const leadsPath = path.join(__dirname, '..', 'leads.json');
    let leads = [];
    if (fs.existsSync(leadsPath)) {
      try {
        const fileData = fs.readFileSync(leadsPath, 'utf8');
        leads = JSON.parse(fileData);
      } catch (err) {
        console.error('Error reading leads file, resetting:', err.message);
      }
    }

    // Check if duplicate
    const exists = leads.some(lead => lead.email.toLowerCase() === normalizedEmail);
    if (!exists) {
      leads.push({
        email: normalizedEmail,
        timestamp: new Date().toISOString()
      });
      fs.writeFileSync(leadsPath, JSON.stringify(leads, null, 2), 'utf8');
    }

    let emailResult = { sent: false, reason: 'already_registered' };
    if (!exists || process.env.WELCOME_EMAIL_ALWAYS_SEND === 'true') {
      emailResult = await sendWelcomeEmail(normalizedEmail, { req });
    }

    res.status(200).json({
      success: true,
      message: 'Lead registrado exitosamente',
      welcomeEmailSent: Boolean(emailResult && emailResult.sent),
      welcomeEmailProvider: (emailResult && emailResult.provider) || null
    });
  } catch (err) {
    console.error('Error en /api/register-lead:', err.message);
    res.status(500).json({ error: 'Error interno al registrar el correo' });
  }
});

// API endpoint for macroeconomic news
app.get('/api/news', async (req, res) => {
  try {
    const news = await getMacroNews();
    res.json(news);
  } catch (err) {
    console.error('Error serving /api/news:', err.message);
    res.status(500).json({ error: 'Failed to retrieve macroeconomic news' });
  }
});

// API endpoint for BTCUSDT Intraday News & Volatility Sentinel (Direct + Indirect P1/P2/P3)
app.get('/api/news-sentinel', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1';
    const report = await getNewsSentinelReport({ forceRefresh });
    latestNewsSentinel = report;
    res.json(report);
  } catch (err) {
    console.error('Error serving /api/news-sentinel:', err.message);
    res.status(500).json({ error: 'Failed to retrieve BTCUSDT news sentinel report' });
  }
});

// API endpoints for Historical Backtesting, Hypothesis Comparison & P1/P2/P3 Learning
app.get('/api/backtest', async (req, res) => {
  try {
    const tf = req.query.timeframe || '15m';
    const candles = candleData[tf] && candleData[tf].length >= 120 ? candleData[tf] : null;
    const report = await runServerBacktest({ candles, timeframe: tf });
    res.json({ report, learnedProfile: loadServerLearnedRules() });
  } catch (err) {
    console.error('Error in GET /api/backtest:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/backtest', async (req, res) => {
  try {
    const body = req.body || {};
    if (body.action === 'apply_rule' && body.hypothesis) {
      const updated = BacktestLab.incorporateHypothesis(body.hypothesis, body.tier);
      const persisted = saveServerLearnedRules(updated);
      return res.json({ success: true, learnedProfile: persisted });
    }
    if (body.action === 'clear_rules') {
      const cleared = BacktestLab.clearLearnedTier(body.tier || 'ALL');
      const persisted = saveServerLearnedRules(cleared);
      return res.json({ success: true, learnedProfile: persisted });
    }
    const tf = body.timeframe || '15m';
    const candles = Array.isArray(body.candles) && body.candles.length >= 120
      ? body.candles
      : (candleData[tf] && candleData[tf].length >= 120 ? candleData[tf] : null);
    const report = await runServerBacktest({
      candles,
      timeframe: tf,
      customHypotheses: Array.isArray(body.customHypotheses) ? body.customHypotheses : []
    });
    res.json({ report, learnedProfile: loadServerLearnedRules() });
  } catch (err) {
    console.error('Error in POST /api/backtest:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// API endpoint for signal history
app.get('/api/signals/history', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const history = signalHistory.getHistory(limit);
  const stats = signalHistory.getStats();
  res.json({ history, stats });
});

// API endpoint for signal stats
app.get('/api/signals/stats', (req, res) => {
  const stats = signalHistory.getStats();
  res.json(stats);
});

// API endpoint for simulator data
app.get('/api/simulator', (req, res) => {
  const stats = simulator.getStats();
  const openPositions = simulator.getOpenPositions();
  const closedTrades = simulator.getClosedTrades(30);
  res.json({ stats, openPositions, closedTrades });
});

const PORT = process.env.PORT || 3000;

// Store candle data per timeframe
const candleData = {};
const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];
const MAX_CANDLES = 1000;

// Store higher timeframe analysis for context
let htfAnalysis = { '4h': null, '1d': null };
let latestNewsSentinel = null;

async function refreshNewsSentinelBackground() {
  try {
    latestNewsSentinel = await getNewsSentinelReport();
  } catch (err) {
    console.warn('Background News Sentinel refresh warning:', err.message);
  }
}

const binance = new BinanceClient();

// Initialize historical data for all timeframes
async function initializeData() {
  console.log('Initializing historical data...');
  for (const tf of TIMEFRAMES) {
    try {
      const candles = await binance.getKlines('BTCUSDT', tf, MAX_CANDLES);
      candleData[tf] = candles;
      console.log(`Loaded ${candles.length} candles for ${tf}`);
    } catch (err) {
      console.error(`Error loading ${tf}:`, err.message);
      candleData[tf] = [];
    }
  }

  // Perform initial HTF analysis
  updateHTFAnalysis();
  console.log('Data initialization complete.');
}

function updateHTFAnalysis() {
  for (const tf of ['4h', '1d']) {
    if (candleData[tf] && candleData[tf].length > 50) {
      const structure = analyzeStructure(candleData[tf], tf);
      const obs = detectOrderBlocks(candleData[tf], structure);
      const fvgs = detectFVG(candleData[tf]);
      const liquidity = detectLiquidity(candleData[tf], structure);
      const pd = calculatePremiumDiscount(candleData[tf], structure);
      const volume = analyzeVolume(candleData[tf]);

      htfAnalysis[tf] = { structure, obs, fvgs, liquidity, pd, volume };
    }
  }
}

function performAnalysis(timeframe) {
  const candles = candleData[timeframe];
  if (!candles || candles.length < 50) return null;

  const structure = analyzeStructure(candles, timeframe);
  const obs = detectOrderBlocks(candles, structure);
  const fvgs = detectFVG(candles);
  const liquidity = detectLiquidity(candles, structure);
  const pd = calculatePremiumDiscount(candles, structure);
  const session = getCurrentSession();
  const volume = analyzeVolume(candles);
  const patterns = detectPatterns(candles, structure);

  const smcSignals = generateSignals(candles, {
    structure,
    obs,
    fvgs,
    liquidity,
    pd,
    htfAnalysis,
    timeframe,
    session,
    volume,
    patterns
  });

  // Independent ORB Multi-Timeframe Analysis (15m -> 5m -> 1m)
  const candles15m = candleData['15m'] || [];
  const candles5m = candleData['5m'] || [];
  const candles1m = candleData['1m'] || [];
  const smc15mContext = timeframe === '15m'
    ? { structure, obs, fvgs, liquidity, pd, volume, patterns }
    : (candles15m.length >= 50
        ? (() => {
            const st15m = analyzeStructure(candles15m, '15m');
            return {
              structure: st15m,
              obs: detectOrderBlocks(candles15m, st15m),
              fvgs: detectFVG(candles15m),
              liquidity: detectLiquidity(candles15m, st15m),
              pd: calculatePremiumDiscount(candles15m, st15m),
              volume: analyzeVolume(candles15m),
              patterns: detectPatterns(candles15m, st15m)
            };
          })()
        : null);

  const orb = analyzeORB({
    candles15m,
    candles5m,
    candles1m,
    htfAnalysis,
    smcContext: smc15mContext
  });

  // Cross-enrich SMC signals with Priority 3 ORB synergy + Post-ORB Candle Size metrics when aligned on active day
  if (orb && orb.activeSession) {
    const os = orb.activeSession;
    const curClose = candles && candles.length > 0 ? candles[candles.length - 1].close : null;
    const activeBrk = os.breakouts5m.find(
      b => !b.invalidated && (
        curClose === null ||
        (b.direction === 'long' ? curClose >= os.orbMid : curClose <= os.orbMid)
      )
    );
    if (activeBrk) {
      const postStats = activeBrk.postBreakoutStats;
      for (const sig of smcSignals) {
        if (sig.type === activeBrk.direction) {
          let orbSynergyLine = 'Sinergia ORB: Ruptura 5m confirmada a favor';
          let bonusPts = 1;
          if (postStats) {
            orbSynergyLine = `Sinergia ORB 5m a favor · Velas post-ORB $${postStats.avgRange} (${postStats.expansionRatio}x · ${postStats.label})`;
            if (postStats.regime === 'strong_expansion') bonusPts = 2;
            else if (postStats.regime === 'weak_compression') bonusPts = 0;
          }
          sig.confluences = [...(sig.confluences || []), `[P3] ${orbSynergyLine}`];
          sig.rankScore = (sig.rankScore || 100) + bonusPts;
          if (sig.priorityBreakdown && sig.priorityBreakdown.p3) {
            sig.priorityBreakdown.p3.items.push(orbSynergyLine);
            sig.priorityBreakdown.p3.score = Math.min(4, sig.priorityBreakdown.p3.score + bonusPts);
          }
        }
      }
    }
  }

  // Merge, apply Learned Backtest Rules (P1/P2/P3) + BTCUSDT News Sentinel Confluences (P1/P2/P3), and rank
  const rawMerged = [...smcSignals, ...(timeframe === '1m' || timeframe === '5m' || timeframe === '15m' ? orb.signals : [])];
  const afterLearned = BacktestLab.applyLearnedRulesBatch(rawMerged, {
    candles,
    structure,
    volume,
    pd,
    patterns
  });
  const signals = afterLearned
    .map(sig => latestNewsSentinel ? applyNewsConfluenceToSignal(sig, latestNewsSentinel) : sig)
    .filter(Boolean)
    .sort((a, b) => (b.rankScore || 0) - (a.rankScore || 0));

  // Multi-timeframe summary
  const mtfSummary = getMTFSummary();

  return {
    structure,
    obs,
    fvgs,
    liquidity,
    pd,
    signals,
    smcSignals,
    orb,
    session,
    volume,
    patterns,
    mtfSummary,
    newsSentinel: latestNewsSentinel,
    learnedProfile: BacktestLab.getLearnedProfile()
  };
}

function getMTFSummary() {
  const summary = {};
  for (const tf of TIMEFRAMES) {
    const candles = candleData[tf];
    if (candles && candles.length > 50) {
      const structure = analyzeStructure(candles, tf);
      summary[tf] = {
        trend: structure.trend,
        lastBos: structure.bos.length > 0 ? structure.bos[structure.bos.length - 1].type : null,
        lastChoch: structure.choch.length > 0 ? structure.choch[structure.choch.length - 1].type : null
      };
    } else {
      summary[tf] = { trend: 'neutral', lastBos: null, lastChoch: null };
    }
  }
  return summary;
}

// WebSocket connection handling
wss.on('connection', (ws) => {
  console.log('Client connected');

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);

      if (data.type === 'subscribe') {
        const tf = data.timeframe || '15m';
        ws.timeframe = tf;

        // Send historical data
        const candles = candleData[tf] || [];
        const analysis = performAnalysis(tf);

        ws.send(JSON.stringify({
          type: 'init',
          timeframe: tf,
          candles,
          analysis
        }));

        // Send signal history
        const history = signalHistory.getHistory(50);
        const stats = signalHistory.getStats();
        ws.send(JSON.stringify({
          type: 'history_update',
          history,
          stats
        }));

        // Send simulator data
        const simStats = simulator.getStats();
        const openPositions = simulator.getOpenPositions();
        const closedTrades = simulator.getClosedTrades(30);
        ws.send(JSON.stringify({
          type: 'simulator_update',
          stats: simStats,
          openPositions,
          closedTrades
        }));
      }
    } catch (err) {
      console.error('WS message error:', err.message);
    }
  });

  ws.on('close', () => {
    console.log('Client disconnected');
  });
});

// Broadcast updates to subscribed clients
function broadcastUpdate(timeframe, candle, analysis) {
  // Update simulator positions with current price
  if (candle) {
    const simUpdated = simulator.updatePositions(candle.close);
    const histUpdated = signalHistory.updateSignalStatuses(candle.close);

    if (simUpdated || histUpdated) {
      broadcastSimulator();
      broadcastHistory();
    }
  }

  // Store new signals in history and open simulated positions
  if (analysis && analysis.signals && analysis.signals.length > 0) {
    let newSignalAdded = false;
    for (const signal of analysis.signals) {
      const entry = signalHistory.addSignal({ ...signal, timestamp: Date.now() });
      if (entry) {
        newSignalAdded = true;
        // Open simulated trade for each new signal
        simulator.openPosition(signal);
      }
    }
    if (newSignalAdded) {
      broadcastHistory();
      broadcastSimulator();
    }
  }

  wss.clients.forEach((client) => {
    if (client.readyState === 1 && client.timeframe === timeframe) {
      client.send(JSON.stringify({
        type: 'update',
        timeframe,
        candle,
        analysis
      }));
    }
  });
}

function broadcastHistory() {
  const history = signalHistory.getHistory(50);
  const stats = signalHistory.getStats();

  wss.clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send(JSON.stringify({
        type: 'history_update',
        history,
        stats
      }));
    }
  });
}

function broadcastSimulator() {
  const simStats = simulator.getStats();
  const openPositions = simulator.getOpenPositions();
  const closedTrades = simulator.getClosedTrades(30);

  wss.clients.forEach((client) => {
    if (client.readyState === 1) {
      client.send(JSON.stringify({
        type: 'simulator_update',
        stats: simStats,
        openPositions,
        closedTrades
      }));
    }
  });
}

// Start real-time data streaming
async function startStreaming() {
  for (const tf of TIMEFRAMES) {
    binance.subscribeKline('btcusdt', tf, (candle) => {
      const candles = candleData[tf];

      if (candles.length > 0 && candles[candles.length - 1].time === candle.time) {
        candles[candles.length - 1] = candle;
      } else {
        if (candles.length > 0) {
          candles[candles.length - 1].closed = true;
        }
        candles.push(candle);
        if (candles.length > MAX_CANDLES) {
          candles.shift();
        }
      }

      // Update HTF analysis periodically
      if (tf === '4h' || tf === '1d') {
        updateHTFAnalysis();
      }

      const analysis = performAnalysis(tf);
      broadcastUpdate(tf, candle, analysis);
    });
  }
}

// Start the server
initializeData().then(() => {
  refreshNewsSentinelBackground();
  setInterval(refreshNewsSentinelBackground, 5 * 60 * 1000);
  startStreaming();
  server.listen(PORT, () => {
    console.log(`SMC Trading App running on http://localhost:${PORT}`);
  });
});
