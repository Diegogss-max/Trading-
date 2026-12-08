const { runServerBacktest, loadServerLearnedRules, saveServerLearnedRules, BacktestLab } = require('../server/backtester');

module.exports = async (req, res) => {
  try {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    if (req.method === 'GET') {
      const timeframe = (req.query && req.query.timeframe) || '15m';
      const report = await runServerBacktest({ timeframe, limit: 1000 });
      const learnedProfile = loadServerLearnedRules();
      res.status(200).json({ report, learnedProfile });
      return;
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      if (body.action === 'apply_rule' && body.hypothesis) {
        const updated = BacktestLab.incorporateHypothesis(body.hypothesis, body.tier);
        const persisted = saveServerLearnedRules(updated);
        res.status(200).json({ success: true, learnedProfile: persisted });
        return;
      }
      if (body.action === 'clear_rules') {
        const cleared = BacktestLab.clearLearnedTier(body.tier || 'ALL');
        const persisted = saveServerLearnedRules(cleared);
        res.status(200).json({ success: true, learnedProfile: persisted });
        return;
      }

      const timeframe = body.timeframe || '15m';
      const customHypotheses = Array.isArray(body.customHypotheses) ? body.customHypotheses : [];
      const report = await runServerBacktest({
        candles: body.candles,
        timeframe,
        customHypotheses,
        limit: 1000
      });
      res.status(200).json({ report, learnedProfile: loadServerLearnedRules() });
      return;
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('Error in /api/backtest:', err.message);
    res.status(500).json({ error: 'Backtest execution failed', details: err.message });
  }
};
