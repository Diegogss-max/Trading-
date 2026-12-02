const fs = require('fs').promises;
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const os = require('os');

const CACHE_FILE = path.join(os.tmpdir(), 'trading_calendar_cache_v2.json');
const CACHE_DURATION_MS = 30 * 60 * 1000; // 30 minutes
const FF_FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const TV_CALENDAR_URL = 'https://economic-calendar.tradingview.com/events';

let memoryCache = null;
let memoryCacheTime = 0;

/**
 * Native HTTPS JSON fetcher with custom headers, timeout, redirect & gzip handling.
 */
function fetchJson(url, customHeaders = {}, timeoutMs = 6000, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/plain, */*',
          'Accept-Encoding': 'gzip, deflate',
          ...customHeaders
        }
      },
      (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(fetchJson(nextUrl, customHeaders, timeoutMs, redirectsLeft - 1));
          return;
        }

        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} from ${url}`));
          return;
        }

        const encoding = (res.headers['content-encoding'] || '').toLowerCase();
        let stream = res;
        if (encoding === 'gzip') {
          stream = res.pipe(zlib.createGunzip());
        } else if (encoding === 'deflate') {
          stream = res.pipe(zlib.createInflate());
        }

        const chunks = [];
        stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        stream.on('end', () => {
          try {
            const rawText = Buffer.concat(chunks).toString('utf8');
            resolve(JSON.parse(rawText));
          } catch (e) {
            reject(new Error(`Invalid JSON from ${url}: ${e.message}`));
          }
        });
        stream.on('error', reject);
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout after ${timeoutMs}ms fetching ${url}`));
    });

    req.on('error', reject);
  });
}

function getStarRating(impact) {
  switch (String(impact).toLowerCase()) {
    case 'high':
      return 3;
    case 'medium':
      return 2;
    case 'low':
      return 1;
    default:
      return 0;
  }
}

function formatTVMetric(val, scale, unit) {
  if (val === null || val === undefined || val === '') return '--';
  const s = scale ? String(scale) : '';
  const u = unit ? String(unit) : '';
  return `${val}${s}${u}`;
}

/**
 * Provider 1: Forex Factory weekly feed (FairEconomy CDN)
 */
async function fetchFromForexFactory() {
  const rawData = await fetchJson(FF_FEED_URL, {}, 4500);
  if (!Array.isArray(rawData)) {
    throw new Error('ForexFactory payload is not an array');
  }

  return rawData
    .filter((event) => event && event.country === 'USD')
    .map((event) => ({
      title: event.title,
      country: 'USD',
      date: event.date,
      impact: event.impact || 'Low',
      stars: getStarRating(event.impact),
      actual: event.actual || null,
      forecast: event.forecast || '--',
      previous: event.previous || '--',
      source: 'ForexFactory'
    }));
}

/**
 * Provider 2: TradingView Economic Calendar API (Cloud/Vercel-friendly reliable failover)
 */
async function fetchFromTradingView() {
  const now = Date.now();
  // Cover current week: from 3 days ago to 7 days ahead
  const fromIso = new Date(now - 3 * 24 * 3600 * 1000).toISOString();
  const toIso = new Date(now + 7 * 24 * 3600 * 1000).toISOString();
  const url = `${TV_CALENDAR_URL}?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=US`;

  const payload = await fetchJson(
    url,
    {
      Origin: 'https://www.tradingview.com',
      Referer: 'https://www.tradingview.com/'
    },
    6500
  );

  const list = payload && Array.isArray(payload.result) ? payload.result : null;
  if (!list) {
    throw new Error('TradingView calendar payload missing result array');
  }

  return list
    .filter((ev) => {
      if (!ev || !ev.title || !ev.date) return false;
      // Keep all High (1) and Medium (0) impact events, plus Low (-1) events that carry a consensus forecast
      if (ev.importance >= 0) return true;
      return ev.forecast !== null && ev.forecast !== undefined;
    })
    .map((ev) => {
      let impact = 'Low';
      let stars = 1;
      if (ev.importance >= 1) {
        impact = 'High';
        stars = 3;
      } else if (ev.importance === 0) {
        impact = 'Medium';
        stars = 2;
      }

      return {
        title: ev.title,
        country: 'USD',
        date: ev.date,
        impact,
        stars,
        actual: ev.actual !== null && ev.actual !== undefined ? formatTVMetric(ev.actual, ev.scale, ev.unit) : null,
        forecast: formatTVMetric(ev.forecast, ev.scale, ev.unit),
        previous: formatTVMetric(ev.previous, ev.scale, ev.unit),
        source: 'TradingView'
      };
    })
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

/**
 * Retrieves USD macroeconomic news with multi-provider failover and 2-layer caching.
 */
async function getMacroNews(opts = {}) {
  const now = Date.now();

  // 1. Fast in-memory cache (ideal for warm Vercel Lambdas & Express)
  if (!opts.forceRefresh && memoryCache && memoryCache.length > 0 && now - memoryCacheTime < CACHE_DURATION_MS) {
    return memoryCache;
  }

  // 2. Disk /tmp cache check
  let diskCacheData = null;
  if (!opts.forceRefresh) {
    try {
      const stats = await fs.stat(CACHE_FILE);
      const raw = await fs.readFile(CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        diskCacheData = parsed;
        if (now - stats.mtimeMs < CACHE_DURATION_MS) {
          memoryCache = parsed;
          memoryCacheTime = stats.mtimeMs;
          return parsed;
        }
      }
    } catch (e) {
      // Cache miss or unreadable, continue to live fetch
    }
  }

  // 3. Live fetch: try ForexFactory first, automatically fail over to TradingView Economic Calendar
  let freshEvents = null;

  if (!opts.skipPrimary) {
    try {
      const ffEvents = await fetchFromForexFactory();
      if (ffEvents && ffEvents.length > 0) {
        freshEvents = ffEvents;
      }
    } catch (ffErr) {
      console.warn('Primary macro feed (ForexFactory) unavailable, switching to TradingView failover:', ffErr.message);
    }
  }

  if (!freshEvents || freshEvents.length === 0) {
    try {
      const tvEvents = await fetchFromTradingView();
      if (tvEvents && tvEvents.length > 0) {
        freshEvents = tvEvents;
      }
    } catch (tvErr) {
      console.error('Secondary macro feed (TradingView) also failed:', tvErr.message);
    }
  }

  if (freshEvents && freshEvents.length > 0) {
    memoryCache = freshEvents;
    memoryCacheTime = now;
    try {
      await fs.writeFile(CACHE_FILE, JSON.stringify(freshEvents, null, 2), 'utf8');
    } catch (writeErr) {
      // Safe to ignore in read-only environments
    }
    return freshEvents;
  }

  // 4. Stale cache fallback if both upstream feeds had a transient outage
  if (memoryCache && memoryCache.length > 0) return memoryCache;
  if (diskCacheData && diskCacheData.length > 0) return diskCacheData;

  throw new Error('All macroeconomic calendar providers are currently unreachable');
}

module.exports = {
  getMacroNews,
  fetchFromForexFactory,
  fetchFromTradingView
};
