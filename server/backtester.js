/**
 * Server-Side Backtesting & Learned Rules Persistence Bridge
 * Reuses the universal BacktestLab engine (`public/js/backtestLab.js`) and persists
 * server-side learned P1/P2/P3 profiles in `data/learned_rules.json` (with safe /tmp fallback for Vercel).
 */
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const BacktestLab = require('../public/js/backtestLab');

function fetchBinanceKlinesRest(symbol = 'BTCUSDT', interval = '15m', limit = 1000) {
  const safeLimit = Math.min(Math.max(1, limit), 1000);
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${safeLimit}`;
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const klines = JSON.parse(data);
          if (!Array.isArray(klines)) {
            reject(new Error(klines.msg || 'Invalid Binance response'));
            return;
          }
          const nowMs = Date.now();
          resolve(klines.map(k => ({
            time: Math.floor(k[0] / 1000),
            open: parseFloat(k[1]),
            high: parseFloat(k[2]),
            low: parseFloat(k[3]),
            close: parseFloat(k[4]),
            volume: parseFloat(k[5]),
            closed: Number(k[6]) <= nowMs
          })));
        } catch (err) {
          reject(err);
        }
      });
      res.on('error', reject);
    }).on('error', reject);
  });
}

const LOCAL_DATA_FILE = path.join(__dirname, '..', 'data', 'learned_rules.json');
const TMP_DATA_FILE = path.join(os.tmpdir(), 'forbes_learned_rules_v1.json');

function loadServerLearnedRules() {
  for (const filePath of [LOCAL_DATA_FILE, TMP_DATA_FILE]) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          BacktestLab.saveLearnedProfile(parsed);
          return parsed;
        }
      }
    } catch (e) { /* try next */ }
  }
  return BacktestLab.getLearnedProfile();
}

function saveServerLearnedRules(profile) {
  const saved = BacktestLab.saveLearnedProfile(profile);
  try {
    const dir = path.dirname(LOCAL_DATA_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(LOCAL_DATA_FILE, JSON.stringify(saved, null, 2), 'utf8');
  } catch (e) {
    try {
      fs.writeFileSync(TMP_DATA_FILE, JSON.stringify(saved, null, 2), 'utf8');
    } catch (e2) { /* ignore read-only */ }
  }
  return saved;
}

async function runServerBacktest({ candles, timeframe = '15m', customHypotheses = [], limit = 1000 }) {
  let klines = candles;
  if (!Array.isArray(klines) || klines.length < 120) {
    klines = await fetchBinanceKlinesRest('BTCUSDT', timeframe, limit);
  }
  return BacktestLab.runSuite(klines, { timeframe, customHypotheses });
}

// Hydrate on load
loadServerLearnedRules();

module.exports = {
  BacktestLab,
  loadServerLearnedRules,
  saveServerLearnedRules,
  runServerBacktest
};
