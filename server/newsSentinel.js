/**
 * BTCUSDT Intraday News & Volatility Sentinel (Server + Vercel Serverless)
 *
 * Monitors daily news & macroeconomic events that generate DIRECT and INDIRECT
 * daily volatility on BTCUSDT, and categorizes them into the existing
 * Priority 1 / Priority 2 / Priority 3 (P1 / P2 / P3) confluence hierarchy:
 *
 * - DIRECT Catalysts: Crypto / Bitcoin / ETF inflows-outflows / SEC / Regulation /
 *   Stablecoin / Binance / Coinbase / Mining / Whale / Reserve headlines (Google News RSS + CoinDesk/Cointelegraph RSS).
 * - INDIRECT Catalysts: USD Macro & Liquidity (FOMC, Fed, Powell, CPI, Core PCE, NFP, PPI,
 *   Yields, DXY, Treasury, Tariffs, Geopolitics, S&P500 / Nasdaq risk-on/risk-off) from
 *   ForexFactory / TradingView Calendar + Financial RSS feeds.
 *
 * P1 / P2 / P3 Categorization Criteria:
 * - P1 (Macro Gate / Volatility Filter):
 *   * High-impact (3★) USD macro release within [-45m, +30m] -> 'volatility_lock' (protects against whipsaws)
 *   * High-impact post-release surprise (Actual vs Forecast) or Tier-1 Direct BTC shock (ETF/SEC/Fed) -> directional P1 bias ('bullish' | 'bearish')
 * - P2 (Primary Setup / Catalyst Timing):
 *   * Active intraday catalyst window or confirmed macro/crypto momentum driver that upgrades setup timing quality (+1 to P2 score)
 * - P3 (Secondary Confluence Boosters):
 *   * Supporting direct crypto sentiment & indirect macro risk-on / risk-off headlines aligned with trade direction (+1 to +2 in P3 items)
 */

const https = require('https');
const zlib = require('zlib');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const { getMacroNews } = require('./news');

const SENTINEL_CACHE_FILE = path.join(os.tmpdir(), 'btcusdt_news_sentinel_v1.json');
const SENTINEL_TTL_MS = 10 * 60 * 1000; // 10 minutes fresh window for intraday monitoring

let sentinelMemCache = null;
let sentinelMemTime = 0;

const RSS_SOURCES = [
  {
    name: 'CoinDesk',
    channel: 'direct',
    url: 'https://www.coindesk.com/arc/outboundfeeds/rss/'
  },
  {
    name: 'Cointelegraph',
    channel: 'direct',
    url: 'https://cointelegraph.com/rss'
  },
  {
    name: 'GoogleNewsBTC',
    channel: 'direct',
    url: 'https://news.google.com/rss/search?q=Bitcoin+OR+BTC+OR+%22Bitcoin+ETF%22+when:1d&hl=en-US&gl=US&ceid=US:en'
  },
  {
    name: 'GoogleNewsMacro',
    channel: 'indirect',
    url: 'https://news.google.com/rss/search?q=%22Federal+Reserve%22+OR+FOMC+OR+%22CPI+inflation%22+OR+%22interest+rates%22+OR+%22Dollar+Index%22+when:1d&hl=en-US&gl=US&ceid=US:en'
  }
];

// Exclude unrelated single-stock / corporate filing noise (e.g. "- Nasdaq" stock notices)
const IRRELEVANT_CORPORATE_NOISE_RE = /\b(share\s*acquisition|share\s*repurchase|dividend\s*declaration|quarterly\s*results|earnings\s*call|sociedad\s*an[oó]nima|form\s*10-[kq]|ipo\s*pricing|clinical\s*trial|fda\s*approval)\b/i;

// Keyword lexicons for BTCUSDT Direct vs Indirect impact & sentiment scoring
const DIRECT_TIER1_KEYWORDS = [
  { re: /\b(spot\s*etf|bitcoin\s*etf|ibit|blackrock|fidelity|etf\s*inflow|etf\s*outflow)\b/i, tag: 'ETF Institucional BTC', weight: 3 },
  { re: /\b(sec\b|gensler|cftc|crypto\s*regulation|strategic\s*bitcoin\s*reserve|btc\s*reserve)\b/i, tag: 'Regulación / Reserva BTC', weight: 3 },
  { re: /\b(binance|coinbase|tether|usdt|usdc|depeg|hack|exploit|exchange\s*halt)\b/i, tag: 'Liquidez / Exchanges / Stablecoins', weight: 3 },
  { re: /\b(microstrategy|saylor|sovereign\s*fund|nation[\s-]*state|halving|miner\s*capitulation)\b/i, tag: 'Flujo Tesorería / Minería BTC', weight: 2 },
  { re: /\b(liquidation|short\s*squeeze|long\s*squeeze|open\s*interest|funding\s*rate|whale)\b/i, tag: 'Derivados / Liquidaciones BTC', weight: 2 }
];

const INDIRECT_MACRO_KEYWORDS = [
  { re: /\b(fomc|federal\s*reserve|fed\s*rate|powell|rate\s*cut|rate\s*hike|quantitative|qt\b|qe\b)\b/i, tag: 'Política Monetaria Fed', weight: 3 },
  { re: /\b(cpi\b|inflation|core\s*pce|pce\b|ppi\b)\b/i, tag: 'Inflación EE.UU. (CPI/PCE)', weight: 3 },
  { re: /\b(non[\s-]*farm|nfp\b|unemployment|jobless\s*claims|payrolls)\b/i, tag: 'Empleo EE.UU. (NFP/Claims)', weight: 3 },
  { re: /\b(dxy\b|dollar\s*index|treasury\s*yield|10[\s-]*year\s*yield|bond\s*yield)\b/i, tag: 'Dólar (DXY) & Bonos 10Y', weight: 2 },
  { re: /\b(tariff|trade\s*war|geopolit|middle\s*east|sanction|oil\s*spike|s&p\s*500|nasdaq\s*100|nasdaq\s*composite|nasdaq\s*futures|risk[\s-]*off|risk[\s-]*on)\b/i, tag: 'Apetito de Riesgo Global / Índices', weight: 2 }
];

const BULLISH_TERMS = [
  /\b(inflow|inflows|record\s*inflow|approval|approved|accumulat|buys|bought|buying|adopt|adoption|reserve)\b/i,
  /\b(rate\s*cut|cuts\s*rates|dovish|cooling\s*inflation|lower[\s-]*than[\s-]*expected\s*cpi|liquidity\s*injection|weak\s*dollar)\b/i,
  /\b(surge|surges|rally|rallies|breakout|short\s*squeeze|bullish|rebound|soars|institutional\s*demand)\b/i
];

const BEARISH_TERMS = [
  /\b(outflow|outflows|record\s*outflow|reject|lawsuit|crackdown|ban|bans|hack|hacked|exploit|depeg|insolvenc|bankrupt|sell[\s-]*off|dumps|dumping)\b/i,
  /\b(rate\s*hike|hawkish|hot\s*inflation|higher[\s-]*than[\s-]*expected\s*cpi|sticky\s*inflation|strong\s*dollar|yields\s*surge|tariff\s*hike)\b/i,
  /\b(plunge|plunges|crash|long\s*liquidation|bearish|risk[\s-]*off|capitulation|slump|tumbles)\b/i
];

function fetchRawText(url, timeoutMs = 4500, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
          'Accept': 'application/rss+xml, application/xml, text/xml, */*',
          'Accept-Encoding': 'gzip, deflate'
        }
      },
      (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(fetchRawText(nextUrl, timeoutMs, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const encoding = (res.headers['content-encoding'] || '').toLowerCase();
        let stream = res;
        if (encoding === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());

        const chunks = [];
        stream.on('data', (c) => chunks.push(Buffer.from(c)));
        stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        stream.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('RSS timeout')));
    req.on('error', reject);
  });
}

function decodeEntities(str) {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, '')
    .trim();
}

function parseRssItems(xml, sourceMeta, maxItems = 12) {
  if (!xml) return [];
  const items = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pubMatch = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i);
    const linkMatch = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const title = decodeEntities(titleMatch ? titleMatch[1] : '');
    if (!title || title.length < 10) continue;

    const pubDate = pubMatch ? new Date(decodeEntities(pubMatch[1])) : new Date();
    const validDate = !isNaN(pubDate.getTime()) ? pubDate : new Date();

    items.push({
      title,
      date: validDate.toISOString(),
      timestamp: validDate.getTime(),
      link: decodeEntities(linkMatch ? linkMatch[1] : ''),
      source: sourceMeta.name,
      defaultChannel: sourceMeta.channel
    });
  }
  return items;
}

function parseNumericMetric(val) {
  if (val === null || val === undefined) return null;
  const cleaned = String(val).replace(/[^0-9.\-+]/g, '');
  if (!cleaned) return null;
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Evaluates a macro economic event surprise (Actual vs Forecast) and maps its indirect impact on BTCUSDT.
 * E.g. Higher CPI / NFP / Rates -> Stronger USD / Hawkish Fed -> Bearish BTCUSDT pressure.
 *      Jobless Claims higher -> Weaker labor / Dovish Fed -> Bullish BTCUSDT liquidity expectation.
 */
function evaluateMacroEventImpact(ev, nowMs) {
  const evTime = new Date(ev.date).getTime();
  if (!Number.isFinite(evTime)) return null;
  const diffMin = (evTime - nowMs) / 60000; // positive = upcoming, negative = already released

  // Only inspect events within today's operational window (-12h to +14h)
  if (diffMin < -720 || diffMin > 840) return null;

  const title = ev.title || '';
  const stars = ev.stars || (ev.impact === 'High' ? 3 : ev.impact === 'Medium' ? 2 : 1);

  const actualNum = parseNumericMetric(ev.actual);
  const forecastNum = parseNumericMetric(ev.forecast);
  const hasRelease = actualNum !== null && forecastNum !== null && diffMin <= 5;

  let bias = 'neutral';
  let surpriseNote = '';

  if (hasRelease && actualNum !== forecastNum) {
    const delta = actualNum - forecastNum;
    const isInverseIndicator = /\b(unemployment|jobless\s*claims)\b/i.test(title);
    const isHotterUSD = isInverseIndicator ? delta < 0 : delta > 0;
    // Hotter USD inflation/growth/rates = hawkish = bearish indirect pressure for BTCUSDT
    bias = isHotterUSD ? 'bearish' : 'bullish';
    surpriseNote = `Actual ${ev.actual} vs Previsto ${ev.forecast} (${bias === 'bullish' ? 'Dovish USD ▸ Alcista BTC' : 'Hawkish USD ▸ Bajista BTC'})`;
  }

  // Determine Priority Tier (P1, P2, P3)
  let priority = 'P3';
  let effect = 'confluence_booster';
  if (stars >= 3 && diffMin >= -30 && diffMin <= 45) {
    priority = 'P1';
    effect = hasRelease && bias !== 'neutral' ? 'macro_directional_shock' : 'volatility_lock';
  } else if (stars >= 3 && diffMin > 45 && diffMin <= 240) {
    priority = 'P2';
    effect = 'upcoming_high_volatility';
  } else if (stars >= 3 && hasRelease && diffMin >= -360) {
    priority = bias !== 'neutral' ? 'P1' : 'P2';
    effect = bias !== 'neutral' ? 'macro_post_release_bias' : 'high_vol_session';
  } else if (stars === 2 && Math.abs(diffMin) <= 180) {
    priority = 'P2';
    effect = 'moderate_macro_catalyst';
  }

  return {
    id: `macro_${evTime}_${title.slice(0, 18).replace(/\W+/g, '')}`,
    title,
    channel: 'indirect',
    channelLabel: 'INDIRECTO (Macro USD)',
    priority,
    effect,
    bias,
    volatilityScore: stars === 3 ? 90 : stars === 2 ? 60 : 30,
    stars,
    minutesFromNow: Math.round(diffMin),
    date: ev.date,
    source: ev.source || 'MacroCalendar',
    tag: stars >= 3 ? 'Macro USD Alto Impacto (3★)' : 'Macro USD Intradía',
    summary: surpriseNote || (diffMin > 0
      ? `Publicación en ${Math.round(diffMin)} min (Prev: ${ev.forecast || '--'})`
      : `Publicado hace ${Math.abs(Math.round(diffMin))} min`)
  };
}

/**
 * Classifies an RSS headline for BTCUSDT direct or indirect daily volatility and P1/P2/P3 tier.
 */
function classifyHeadline(item, nowMs) {
  const ageHours = (nowMs - item.timestamp) / 3600000;
  if (ageHours > 24 || ageHours < -1) return null; // Strictly daily news

  const text = item.title;
  if (IRRELEVANT_CORPORATE_NOISE_RE.test(text) && !/\b(bitcoin|btc|crypto|microstrategy|coinbase|blackrock)\b/i.test(text)) {
    return null;
  }
  // Strip trailing publisher suffix like " - Nasdaq" before matching macro keywords so publisher name "Nasdaq" doesn't trigger false macro hits
  const headlineBody = text.replace(/\s+[-–|]\s+[^-–|]{2,40}$/, '');
  let channel = item.defaultChannel;
  let matchedTag = null;
  let weight = 0;

  for (const kw of DIRECT_TIER1_KEYWORDS) {
    if (kw.re.test(headlineBody)) {
      channel = 'direct';
      matchedTag = kw.tag;
      weight = Math.max(weight, kw.weight);
    }
  }

  for (const kw of INDIRECT_MACRO_KEYWORDS) {
    if (kw.re.test(headlineBody)) {
      if (weight === 0) {
        channel = 'indirect';
        matchedTag = kw.tag;
      }
      weight = Math.max(weight, kw.weight);
    }
  }

  // Also keep general BTC headlines if explicitly mentioning Bitcoin/BTC
  if (weight === 0) {
    if (/\b(bitcoin|btc|crypto)\b/i.test(text)) {
      channel = 'direct';
      matchedTag = 'Flujo Diario BTC';
      weight = 1;
    } else {
      return null; // Irrelevant headline
    }
  }

  let bullHits = 0;
  let bearHits = 0;
  for (const r of BULLISH_TERMS) if (r.test(text)) bullHits++;
  for (const r of BEARISH_TERMS) if (r.test(text)) bearHits++;

  let bias = 'neutral';
  if (bullHits > bearHits) bias = 'bullish';
  else if (bearHits > bullHits) bias = 'bearish';

  // Recency decay: news in last 3 hours carries strongest intraday volatility punch
  const recencyBoost = ageHours <= 2 ? 1.35 : ageHours <= 6 ? 1.15 : 0.85;
  const rawVol = Math.min(100, Math.round((weight * 26 + (bullHits + bearHits) * 12) * recencyBoost));

  // Categorize into P1, P2, or P3 based on severity, recency, and directional clarity
  let priority = 'P3';
  let effect = 'sentiment_confluence';
  if (weight >= 3 && ageHours <= 4 && (bullHits + bearHits >= 1)) {
    priority = 'P1';
    effect = channel === 'direct' ? 'direct_shock_catalyst' : 'macro_regime_shift';
  } else if (weight >= 2 && ageHours <= 8) {
    priority = 'P2';
    effect = 'intraday_volatility_driver';
  }

  return {
    id: `rss_${item.timestamp}_${text.slice(0, 16).replace(/\W+/g, '')}`,
    title: text,
    channel,
    channelLabel: channel === 'direct' ? 'DIRECTO (BTC/Crypto)' : 'INDIRECTO (Macro/Liquidez)',
    priority,
    effect,
    bias,
    volatilityScore: rawVol,
    ageMinutes: Math.max(1, Math.round(ageHours * 60)),
    date: item.date,
    link: item.link,
    source: item.source,
    tag: matchedTag,
    summary: `${channel === 'direct' ? 'Impacto Directo BTC' : 'Impacto Indirecto Macro'} · ${matchedTag} (${bias === 'bullish' ? 'Sesgo Alcista' : bias === 'bearish' ? 'Sesgo Bajista' : 'Volatilidad Neutral'})`
  };
}

/**
 * Aggregates all classified daily events into an actionable P1 / P2 / P3 Confluence State
 * ready to be injected directly into SMC/ICT and ORB signal engines.
 */
function buildConfluenceState(events, nowMs) {
  const p1Events = events.filter(e => e.priority === 'P1');
  const p2Events = events.filter(e => e.priority === 'P2');
  const p3Events = events.filter(e => e.priority === 'P3');

  // Check if an imminent/active 3★ macro release locks trading (whipsaw protection)
  const activeLockEvent = p1Events.find(e => e.effect === 'volatility_lock');

  // Compute net directional score across weighted catalysts
  let bullScore = 0;
  let bearScore = 0;
  for (const ev of events) {
    const tierMult = ev.priority === 'P1' ? 3.0 : ev.priority === 'P2' ? 1.8 : 1.0;
    const chMult = ev.channel === 'direct' ? 1.2 : 1.0;
    if (ev.bias === 'bullish') bullScore += (ev.volatilityScore / 30) * tierMult * chMult;
    if (ev.bias === 'bearish') bearScore += (ev.volatilityScore / 30) * tierMult * chMult;
  }

  let netBias = 'neutral';
  if (bullScore >= bearScore + 2.2) netBias = 'bullish';
  else if (bearScore >= bullScore + 2.2) netBias = 'bearish';

  const maxVolScore = events.reduce((m, e) => Math.max(m, e.volatilityScore || 0), 0);
  const avgTopVol = events.slice(0, 5).reduce((s, e) => s + (e.volatilityScore || 0), 0) / Math.max(1, Math.min(5, events.length));
  const dailyVolatilityIndex = Math.min(100, Math.round(maxVolScore * 0.6 + avgTopVol * 0.4));

  let volatilityRegime = 'normal';
  if (activeLockEvent || dailyVolatilityIndex >= 78) volatilityRegime = 'extreme';
  else if (dailyVolatilityIndex >= 52) volatilityRegime = 'elevated';
  else if (dailyVolatilityIndex < 25) volatilityRegime = 'low';

  // Build exact P1, P2, P3 confluence payloads consumed by SMC & ORB engines
  const p1Confluence = {
    tier: 'P1',
    volatilityLock: !!activeLockEvent,
    lockReason: activeLockEvent
      ? `Bloqueo P1 Noticias: "${activeLockEvent.title}" (${activeLockEvent.minutesFromNow >= 0 ? `en ${activeLockEvent.minutesFromNow}m` : `hace ${Math.abs(activeLockEvent.minutesFromNow)}m`}) — Alta volatilidad bidireccional`
      : null,
    dominantBias: netBias,
    directCount: p1Events.filter(e => e.channel === 'direct').length,
    indirectCount: p1Events.filter(e => e.channel === 'indirect').length,
    headlines: p1Events.slice(0, 3).map(e => `[${e.channel === 'direct' ? 'BTC' : 'USD'}] ${e.title}`),
    badge: activeLockEvent
      ? 'BLOQUEO VOLATILIDAD P1'
      : netBias === 'bullish'
      ? 'NOTICIAS P1 ALCISTA'
      : netBias === 'bearish'
      ? 'NOTICIAS P1 BAJISTA'
      : 'NOTICIAS P1 NEUTRAL'
  };

  const p2Confluence = {
    tier: 'P2',
    activeDriversCount: p2Events.length,
    scoreBoost: p2Events.some(e => e.bias !== 'neutral') ? 1 : 0,
    catalysts: p2Events.slice(0, 4).map(e => ({
      tag: e.tag,
      channel: e.channel,
      bias: e.bias,
      title: e.title
    })),
    label: p2Events.length > 0
      ? `Catalizador Intradía (${p2Events[0].tag})`
      : 'Sin catalizador P2 activo'
  };

  const p3Confluence = {
    tier: 'P3',
    bullishItems: [...p2Events, ...p3Events]
      .filter(e => e.bias === 'bullish')
      .slice(0, 3)
      .map(e => `News ${e.channel === 'direct' ? 'Directa' : 'Macro'}: ${e.tag}`),
    bearishItems: [...p2Events, ...p3Events]
      .filter(e => e.bias === 'bearish')
      .slice(0, 3)
      .map(e => `News ${e.channel === 'direct' ? 'Directa' : 'Macro'}: ${e.tag}`),
    neutralItems: p3Events
      .filter(e => e.bias === 'neutral')
      .slice(0, 2)
      .map(e => `Vigilancia: ${e.tag}`)
  };

  // Deduplicate P3 labels
  p3Confluence.bullishItems = [...new Set(p3Confluence.bullishItems)];
  p3Confluence.bearishItems = [...new Set(p3Confluence.bearishItems)];

  return {
    updatedAt: new Date(nowMs).toISOString(),
    timestamp: nowMs,
    pair: 'BTCUSDT',
    dailyVolatilityIndex,
    volatilityRegime,
    netBias,
    scores: {
      bullish: Number(bullScore.toFixed(2)),
      bearish: Number(bearScore.toFixed(2))
    },
    counts: {
      total: events.length,
      direct: events.filter(e => e.channel === 'direct').length,
      indirect: events.filter(e => e.channel === 'indirect').length,
      p1: p1Events.length,
      p2: p2Events.length,
      p3: p3Events.length
    },
    confluences: {
      p1: p1Confluence,
      p2: p2Confluence,
      p3: p3Confluence
    },
    events: events.slice(0, 25)
  };
}

/**
 * Main Sentinel Runner — fetches Macro Calendar + Crypto/Macro RSS feeds in parallel,
 * normalizes direct & indirect BTCUSDT catalysts, and caches for fast polling.
 */
async function getNewsSentinelReport(opts = {}) {
  const nowMs = Date.now();

  if (!opts.forceRefresh && sentinelMemCache && nowMs - sentinelMemTime < SENTINEL_TTL_MS) {
    return sentinelMemCache;
  }

  if (!opts.forceRefresh) {
    try {
      const st = await fs.stat(SENTINEL_CACHE_FILE);
      if (nowMs - st.mtimeMs < SENTINEL_TTL_MS) {
        const raw = await fs.readFile(SENTINEL_CACHE_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.confluences) {
          sentinelMemCache = parsed;
          sentinelMemTime = st.mtimeMs;
          return parsed;
        }
      }
    } catch (e) { /* cache miss */ }
  }

  const collectedEvents = [];

  // 1. Indirect Macro Calendar Events (ForexFactory / TradingView failover)
  const macroPromise = getMacroNews()
    .then((macroList) => {
      if (!Array.isArray(macroList)) return [];
      return macroList
        .map(ev => evaluateMacroEventImpact(ev, nowMs))
        .filter(Boolean);
    })
    .catch(() => []);

  // 2. Direct & Indirect Intraday RSS Headlines
  const rssPromises = RSS_SOURCES.map(src =>
    fetchRawText(src.url, 4200)
      .then(xml => parseRssItems(xml, src, 12))
      .then(items => items.map(it => classifyHeadline(it, nowMs)).filter(Boolean))
      .catch(() => [])
  );

  const [macroClassified, ...rssGroups] = await Promise.all([macroPromise, ...rssPromises]);
  collectedEvents.push(...macroClassified);
  for (const group of rssGroups) {
    collectedEvents.push(...group);
  }

  // Deduplicate similar headlines by normalized prefix
  const seenKeys = new Set();
  const uniqueEvents = [];
  const priorityOrder = { P1: 3, P2: 2, P3: 1 };

  collectedEvents
    .sort((a, b) => {
      const pDiff = (priorityOrder[b.priority] || 0) - (priorityOrder[a.priority] || 0);
      if (pDiff !== 0) return pDiff;
      return (b.volatilityScore || 0) - (a.volatilityScore || 0);
    })
    .forEach(ev => {
      const normKey = ev.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 38);
      if (!seenKeys.has(normKey)) {
        seenKeys.add(normKey);
        uniqueEvents.push(ev);
      }
    });

  const report = buildConfluenceState(uniqueEvents, nowMs);
  sentinelMemCache = report;
  sentinelMemTime = nowMs;

  try {
    await fs.writeFile(SENTINEL_CACHE_FILE, JSON.stringify(report, null, 2), 'utf8');
  } catch (e) { /* ignore read-only fs */ }

  return report;
}

/**
 * Applies the Sentinel's P1 / P2 / P3 news confluence state onto any SMC or ORB signal.
 * Respects strict hierarchy: P1 > P2 > P3.
 */
function applyNewsConfluenceToSignal(signal, sentinelReport, options = {}) {
  if (!signal || !sentinelReport || !sentinelReport.confluences) return signal;
  const { strictNewsP1Lock = true } = options;
  const { p1, p2, p3 } = sentinelReport.confluences;
  const dirBias = signal.type === 'long' ? 'bullish' : 'bearish';
  const oppBias = signal.type === 'long' ? 'bearish' : 'bullish';

  const updated = {
    ...signal,
    confluences: [...(signal.confluences || [])],
    priorityBreakdown: signal.priorityBreakdown
      ? {
          p1: {
            ...signal.priorityBreakdown.p1,
            items: [...(signal.priorityBreakdown.p1?.items || [])]
          },
          p2: {
            ...signal.priorityBreakdown.p2,
            items: [...(signal.priorityBreakdown.p2?.items || [])]
          },
          p3: {
            ...signal.priorityBreakdown.p3,
            items: [...(signal.priorityBreakdown.p3?.items || [])]
          }
        }
      : null
  };

  // --- P1 APPLICATION (Macro Gate / Volatility Lock / Directional Regime) ---
  if (p1.volatilityLock) {
    if (strictNewsP1Lock) {
      return null; // Blocked by P1 volatility lock
    }
    updated.confluences.unshift('⚠️ [P1 News] Ventana de Alta Volatilidad Macro');
    updated.rankScore = Math.max(0, (updated.rankScore || 100) - 60);
    if (updated.priorityBreakdown) {
      updated.priorityBreakdown.p1.status = 'counter';
      updated.priorityBreakdown.p1.summary += ` · ⚠️ ${p1.lockReason}`;
      updated.priorityBreakdown.p1.items.push(`⚠️ ${p1.lockReason}`);
    }
  } else if (p1.dominantBias === dirBias) {
    const cleanP1 = `Noticias BTC/Macro a favor (${dirBias === 'bullish' ? 'Alcista' : 'Bajista'} · Volatilidad ${sentinelReport.dailyVolatilityIndex}/100)`;
    updated.confluences.push(`[P1 News] ${cleanP1}`);
    updated.rankScore = (updated.rankScore || 100) + 12;
    if (updated.priorityBreakdown) {
      updated.priorityBreakdown.p1.summary += ` + Noticias P1 a favor`;
      if (!updated.priorityBreakdown.p1.items.includes(cleanP1)) {
        updated.priorityBreakdown.p1.items.push(cleanP1);
      }
    }
  } else if (p1.dominantBias === oppBias && p1.headlines.length > 0) {
    const cleanWarn = `⚠️ Flujo noticioso en contra (${p1.badge})`;
    updated.confluences.push(`[P1 News] ${cleanWarn}`);
    updated.rankScore = Math.max(0, (updated.rankScore || 100) - 35);
    if (updated.priorityBreakdown) {
      updated.priorityBreakdown.p1.status = 'partial';
      updated.priorityBreakdown.p1.summary += ` · ⚠️ Noticias P1 en contra`;
      if (!updated.priorityBreakdown.p1.items.includes(cleanWarn)) {
        updated.priorityBreakdown.p1.items.push(cleanWarn);
      }
    }
  }

  // --- P2 APPLICATION (Intraday Catalyst Timing Boost) ---
  const alignedP2 = (p2.catalysts || []).find(c => c.bias === dirBias || c.bias === 'neutral');
  if (alignedP2) {
    const cleanP2 = `Catalizador ${alignedP2.channel === 'direct' ? 'BTC' : 'Macro'}: ${alignedP2.tag}`;
    const p2Note = `[P2 News] ${cleanP2}`;
    updated.confluences.push(p2Note);
    updated.rankScore = (updated.rankScore || 100) + (alignedP2.bias === dirBias ? 8 : 4);
    if (updated.priorityBreakdown) {
      updated.priorityBreakdown.p2.score = Math.min(4, (updated.priorityBreakdown.p2.score || 2) + 1);
      updated.priorityBreakdown.p2.label += ` + ${alignedP2.tag}`;
      if (!updated.priorityBreakdown.p2.items.includes(cleanP2)) {
        updated.priorityBreakdown.p2.items.push(cleanP2);
      }
    }
  }

  // --- P3 APPLICATION (Secondary News Sentiment Confluences) ---
  const p3List = signal.type === 'long' ? p3.bullishItems : p3.bearishItems;
  if (p3List && p3List.length > 0) {
    const addedP3 = p3List.slice(0, 2);
    for (const item of addedP3) {
      if (!updated.confluences.includes(`[P3] ${item}`)) {
        updated.confluences.push(`[P3] ${item}`);
      }
      if (updated.priorityBreakdown && !updated.priorityBreakdown.p3.items.includes(item)) {
        updated.priorityBreakdown.p3.items.push(item);
      }
    }
    const bonus = Math.min(2, addedP3.length);
    updated.rankScore = (updated.rankScore || 100) + bonus;
    if (updated.priorityBreakdown) {
      updated.priorityBreakdown.p3.score = Math.min(4, (updated.priorityBreakdown.p3.score || 0) + bonus);
    }
  }

  updated.newsContext = {
    volatilityIndex: sentinelReport.dailyVolatilityIndex,
    volatilityRegime: sentinelReport.volatilityRegime,
    netBias: sentinelReport.netBias
  };

  return updated;
}

module.exports = {
  getNewsSentinelReport,
  applyNewsConfluenceToSignal,
  evaluateMacroEventImpact,
  classifyHeadline
};
