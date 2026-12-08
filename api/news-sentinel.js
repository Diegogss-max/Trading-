const { getNewsSentinelReport } = require('../server/newsSentinel');

module.exports = async (req, res) => {
  try {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    const forceRefresh = req.query && req.query.refresh === '1';
    const report = await getNewsSentinelReport({ forceRefresh });

    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=1800');
    res.status(200).json(report);
  } catch (err) {
    console.error('Error in /api/news-sentinel:', err.message);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({
      error: 'Failed to run BTCUSDT News Sentinel',
      details: err.message
    });
  }
};
