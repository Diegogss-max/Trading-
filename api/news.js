const { getMacroNews } = require('../server/news');

module.exports = async (req, res) => {
  try {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    const news = await getMacroNews();
    if (Array.isArray(news) && news.length > 0) {
      // Cache on Vercel Edge CDN for 30 min, serve stale up to 24h while revalidating
      res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=86400');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }

    res.status(200).json(news);
  } catch (err) {
    console.error('Error in Vercel news serverless function:', err.message);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({
      error: 'Failed to retrieve macroeconomic news',
      details: err.message
    });
  }
};
