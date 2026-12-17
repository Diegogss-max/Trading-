// SMC Trading App - Client-side (Vercel compatible)
(function () {
  'use strict';

  let chart = null;
  let candleSeries = null;
  let volumeSeries = null;
  let _isHoveringCrosshair = false;
  let currentTimeframe = '15m';
  let candleData = {};
  let htfAnalysis = {};
  let binanceWs = null;
  let drawnObjects = { obs: [], fvgs: [], liquidity: [], pd: [], bos: [], choch: [], kz: [], orbRanges: [], orbSignals: [], smcSignals: [] };
  // Persistent PriceLine Map for active user trades (tradeId -> { entryLine, tpLine, slLine })
  // Kept completely separate from drawnObjects so SMC/ORB redraws NEVER wipe or flicker active trade lines!
  const activeTradePriceLines = new Map();
  let markers = [];
  let lastSignalTime = 0;
  let lastOrbSignalTime = 0;
  // All visual chart overlays start OFF by default so the chart opens clean (candles + user's active trades only).
  // Background signal engines (engineSmc, engineOrb) stay ON so alerts & recommended signals keep working!
  const SMC_VISUAL_LAYER_KEYS = ['bos', 'choch', 'ob', 'fvg', 'liq', 'kz', 'pd', 'smcMarkers'];
  const ORB_VISUAL_LAYER_KEYS = ['orbRange', 'orbEvents'];
  const ALL_VISUAL_LAYER_KEYS = [...SMC_VISUAL_LAYER_KEYS, ...ORB_VISUAL_LAYER_KEYS];

  let activeToggles = {
    bos: false,
    choch: false,
    ob: false,
    fvg: false,
    liq: false,
    kz: false,
    pd: false,
    smcMarkers: false,
    orbRange: false,
    orbEvents: false,
    volBars: localStorage.getItem('forbes_show_vol_bars') !== 'false',
    engineSmc: true,
    engineOrb: true
  };
  let activeSignalFilter = 'all';
  let activeStrategyFilter = 'all';
  let _latestOrbResult = null;
  let pendingEntrySignal = null;
  let pendingCloseTradeId = null;
  let tvWidget = null;
  // SMC Diagnostic Ticker — shared state (must be declared before use in loadMacroNews / updatePanel)
  let _tickerState = {
    trend: 'neutral', htf4h: 'neutral', htf1d: 'neutral',
    pdZone: 'equilibrium', killzoneActive: false, killzoneLabel: '',
    hasOB: false, obCount: 0, obType: '', hasFVG: false, fvgCount: 0, fvgType: '',
    hasBOS: false, bosType: '', hasCHoCH: false, chochType: '',
    volHigh: false, volTrend: 'stable', buyPressure: 50,
    signalCount: 0, signalType: '', signalConfidence: '', htfAligned: false,
    currentPrice: 0, liqCount: 0, macroRisk: false, session: '',
  };
  let _tickerMessages = [];
  let _tickerIndex    = 0;
  let _tickerTimer    = null;
  let _tickerInitialized = false;

  const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];
  const MAX_CANDLES = 1000;
  // Hybrid Historical Context Architecture:
  // - Initial fast-boot loads 1,000 bars immediately so the app opens in <1s.
  // - Background pagination immediately expands 1W (full since 2017), 1D (~3,500 bars / ~9.5 yrs),
  //   4H (~3,000 bars / ~1.4 yrs), 1H (~2,000 bars), and 15m (~2,000 bars / ~21 days).
  // - Scrolling left on the chart lazy-loads even more historical blocks on demand up to LAZY_MAX_CANDLES_BY_TF!
  const TARGET_CANDLES_BY_TF = {
    '1w': 1000,
    '1d': 3500,
    '4h': 3000,
    '1h': 2000,
    '15m': 2000,
    '5m': 1000,
    '1m': 1000
  };
  const LAZY_MAX_CANDLES_BY_TF = {
    '1d': 4500,
    '4h': 6000,
    '1h': 5000,
    '15m': 5000,
    '5m': 4000,
    '1m': 3000
  };
  const _historyExhaustedByTf = {};
  const _lazyFetchingByTf = {};
  const _lastIntrabarAnalysis = {};

  function parseKlinesBatch(data, nowMs) {
    if (!Array.isArray(data)) return [];
    return data.map(k => ({
      time: Math.floor(k[0] / 1000),
      open: +k[1],
      high: +k[2],
      low: +k[3],
      close: +k[4],
      volume: +k[5],
      closed: Number(k[6]) <= nowMs
    }));
  }

  async function fetchOlderHistoryBlocks(tf, targetTotal) {
    if (_lazyFetchingByTf[tf] || _historyExhaustedByTf[tf]) return false;
    const existing = candleData[tf] || [];
    if (existing.length === 0 || existing.length >= targetTotal) return false;

    _lazyFetchingByTf[tf] = true;
    let addedAny = false;
    try {
      let currentArr = candleData[tf] || [];
      let safetyPages = 0;
      while (currentArr.length < targetTotal && safetyPages < 4) {
        safetyPages++;
        const oldestSec = currentArr[0].time;
        const endTimeMs = oldestSec * 1000 - 1;
        const need = Math.min(1000, targetTotal - currentArr.length);
        if (need <= 0) break;

        const resp = await fetch(`https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=${tf}&limit=${need}&endTime=${endTimeMs}`);
        if (!resp.ok) break;
        const raw = await resp.json();
        const nowMs = Date.now();
        const olderBatch = parseKlinesBatch(raw, nowMs).filter(c => c.time < oldestSec);

        if (olderBatch.length === 0) {
          _historyExhaustedByTf[tf] = true;
          break;
        }

        currentArr = [...olderBatch, ...currentArr];
        candleData[tf] = currentArr;
        addedAny = true;

        if (olderBatch.length < need) {
          _historyExhaustedByTf[tf] = true;
          break;
        }
      }
    } catch (e) {
      /* network hiccup during history backfill */
    } finally {
      _lazyFetchingByTf[tf] = false;
    }
    return addedAny;
  }

  function refreshMacroHTFContext() {
    for (const tf of ['4h', '1d']) {
      if (candleData[tf] && candleData[tf].length > 50) {
        htfAnalysis[tf] = {
          structure: SMC.analyzeStructure(candleData[tf], tf),
          volume: SMC.analyzeVolume(candleData[tf])
        };
      }
    }
    if (typeof SMC !== 'undefined' && SMC.buildMacroInstitutionalMap) {
      htfAnalysis.macroMap = SMC.buildMacroInstitutionalMap({
        '1w': candleData['1w'] || [],
        '1d': candleData['1d'] || [],
        '4h': candleData['4h'] || []
      });
    }
  }

  function init() {
    // Diego Bypass Backdoor (MVP Skip)
    const urlParams = new URLSearchParams(window.location.search);
    const bypassParam = urlParams.get('bypass') || urlParams.get('email');
    if (bypassParam) {
      const emailValue = bypassParam === 'true' ? 'diego-admin@forbessecrets.com' : (bypassParam.includes('@') ? bypassParam : `${bypassParam}@gmail.com`);
      localStorage.setItem('earlyAccessEmail', emailValue);
      // Clean up the URL query in the address bar
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    // Gate validation for MVP
    const email = localStorage.getItem('earlyAccessEmail');
    if (!email) {
      window.location.href = '/';
      return;
    }

    const emailName = email.split('@')[0];
    const hasVisitedBefore = localStorage.getItem('forbes_visited_terminal') === 'true';
    localStorage.setItem('forbes_visited_terminal', 'true');

    // Loading screen greetings (first-time aware!)
    const greetings = hasVisitedBefore
      ? [
          `Bienvenido una vez más, ${emailName} 👑`,
          `¿Listo para operar con disciplina, ${emailName}? 💰`,
          `El mercado te espera, ${emailName} 🦁`,
          `Hoy es tu día, ${emailName} 🚀`,
          `A por setups de alta confluencia, ${emailName} 🔥`
        ]
      : [
          `Bienvenido a la Terminal, ${emailName} 👑`,
          `Preparando tu entorno institucional, ${emailName} ⚡`
        ];

    const greetEl = document.getElementById('loadingGreeting');
    if (greetEl) {
      greetEl.textContent = greetings[Math.floor(Math.random() * greetings.length)];
    }

    // Fast skip loading delay if returning inside the same browser tab session (e.g. coming back from Academia)
    const alreadyLoadedThisSession = sessionStorage.getItem('terminalLoadedOnce') === 'true';
    sessionStorage.setItem('terminalLoadedOnce', 'true');
    const loadDelayMs = alreadyLoadedThisSession ? 350 : 3600;

    const statuses = [
      'Conectando con el mercado...',
      'Analizando estructura...',
      'Cargando datos en vivo...',
      'Preparando señales...',
      'Todo listo. A operar.'
    ];

    let statusIdx = 0;
    const statusEl = document.getElementById('loadingStatus');
    const statusInterval = setInterval(() => {
      statusIdx++;
      if (statusIdx < statuses.length && statusEl) {
        statusEl.textContent = statuses[statusIdx];
      } else {
        clearInterval(statusInterval);
      }
    }, 700);

    // Show app after loading
    setTimeout(() => {
      const loading = document.getElementById('loadingScreen');
      const app = document.getElementById('appContainer');
      if (loading) loading.style.display = 'none';
      if (app) app.style.display = 'flex';
      const isFirstGuideVisit = !localStorage.getItem('guideShown');
      createChart();
      setupEventListeners();
      initAcademyStatus({ suppressOnFirstVisit: isFirstGuideVisit });
      loadAllData();
      renderTracker({ forceFull: true });
      renderMyTrades({ forceFull: true });

      // Subtle welcome toast when arriving right after Landing registration
      if (sessionStorage.getItem('justRegisteredWelcome') === 'true') {
        sessionStorage.removeItem('justRegisteredWelcome');
        showWelcomeToast('✅ Acceso Early activado · Tu Guía SMC en PDF se descargó automáticamente.');
      }

      // Auto onboarding: show guide on first visit
      if (isFirstGuideVisit) {
        setTimeout(() => {
          const guideOverlay = document.getElementById('guideOverlay');
          if (guideOverlay) {
            guideOverlay.classList.add('visible');
            localStorage.setItem('guideShown', 'true');
          }
        }, 900);
      }
    }, loadDelayMs);
  }

  function showWelcomeToast(message) {
    const toast = document.createElement('div');
    toast.className = 'welcome-pdf-toast';
    toast.innerHTML = `<span>${message}</span><button type="button" aria-label="Cerrar">✕</button>`;
    document.body.appendChild(toast);
    const removeToast = () => {
      toast.classList.add('hiding');
      setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 260);
    };
    toast.querySelector('button').addEventListener('click', removeToast);
    setTimeout(removeToast, 6000);
  }

  function initAcademyStatus(opts = {}) {
    const { suppressOnFirstVisit = false } = opts;
    try {
      const TOTAL_UNITS = 15; // 12 lessons + 3 interactive labs
      const raw = JSON.parse(localStorage.getItem('forbes_academy_v1') || '{}');
      const mods = raw.modules || {};
      const labs = raw.labs || {};
      const exam = raw.exam || null;

      const modDone = Object.values(mods).filter(m => m && m.done).length;
      const labDone = (labs.clickDone ? 1 : 0) + (Object.keys(labs.simDone || {}).length >= 2 ? 1 : 0) + (labs.uiDone ? 1 : 0);
      const pct = Math.min(100, Math.round(((modDone + labDone) / TOTAL_UNITS) * 100));
      const isCertified = !!(exam && exam.passed);

      const headerBtn = document.getElementById('academyHeaderBtn');
      const pill = document.getElementById('academyProgPill');
      if (headerBtn) {
        if (isCertified) {
          headerBtn.classList.add('certified');
          headerBtn.title = 'Trader Institucional Certificado — Academia Superada';
          headerBtn.innerHTML = `
            <span class="prestige-seal" aria-label="Certificado">
              <svg viewBox="0 0 28 28" width="22" height="22" fill="none" xmlns="http://www.w3.org/2000/svg">
                <defs>
                  <linearGradient id="certGoldGrad" x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#fff7ba"/>
                    <stop offset="45%" stop-color="#ffd700"/>
                    <stop offset="100%" stop-color="#b8860b"/>
                  </linearGradient>
                </defs>
                <path d="M14 1.8l3.1 2.1 3.7-.4 1.4 3.4 3.4 1.4-.4 3.7 2.1 3.1-2.1 3.1.4 3.7-3.4 1.4-1.4 3.4-3.7-.4L14 26.2l-3.1-2.1-3.7.4-1.4-3.4-3.4-1.4.4-3.7L.7 14l2.1-3.1-.4-3.7 3.4-1.4 1.4-3.4 3.7.4L14 1.8z" fill="rgba(255,215,0,0.16)" stroke="url(#certGoldGrad)" stroke-width="1.5"/>
                <circle cx="14" cy="14" r="7.5" stroke="url(#certGoldGrad)" stroke-width="1" opacity="0.65"/>
                <path d="M10.4 14.2l2.4 2.4 4.9-5.1" stroke="#fff4a3" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </span>
          `;
        } else if (pill) {
          pill.textContent = `${pct}%`;
        }
      }

      const banner = document.getElementById('academyOnboardBanner');
      const bannerTxt = document.getElementById('academyOnboardText');
      const closeBtn = document.getElementById('academyOnboardClose');
      const dismissed = sessionStorage.getItem('academyBannerDismissed') === 'true';

      // Hide banner on the very first visit because the Welcome Guide Modal already presents the Academy CTA
      if (banner && !suppressOnFirstVisit && !isCertified && pct < 80 && !dismissed) {
        if (pct > 0 && bannerTxt) {
          bannerTxt.innerHTML = `<b>Llevas ${pct}% de preparación en la Academia.</b> Completa los simuladores de SMC/ICT, ORB y Chartismo para certificarte antes de operar fuerte.`;
        }
        banner.style.display = 'flex';
        if (chart) {
          setTimeout(() => {
            const c = document.getElementById('chartContainer');
            if (c && chart && c.clientWidth > 0 && c.clientHeight > 0) {
              chart.applyOptions({ width: c.clientWidth, height: c.clientHeight });
            }
          }, 60);
        }
      }

      if (closeBtn && banner) {
        closeBtn.addEventListener('click', () => {
          banner.style.display = 'none';
          sessionStorage.setItem('academyBannerDismissed', 'true');
          const c = document.getElementById('chartContainer');
          if (c && chart && c.clientWidth > 0 && c.clientHeight > 0) {
            chart.applyOptions({ width: c.clientWidth, height: c.clientHeight });
          }
        });
      }
    } catch (e) {
      /* ignore localStorage parse issues */
    }
  }

  function formatVolumeNumber(val) {
    const n = Number(val) || 0;
    if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
    if (n >= 10000) return Math.round(n).toLocaleString('es-CL');
    if (n >= 100) return n.toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return n.toLocaleString('es-CL', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  }

  function formatCompactUsdt(usdtVal) {
    const n = Number(usdtVal) || 0;
    if (n <= 0) return '';
    if (n >= 1e9) return `($${(n / 1e9).toFixed(2)}B)`;
    if (n >= 1e6) return `($${(n / 1e6).toFixed(2)}M)`;
    if (n >= 1e3) return `($${(n / 1e3).toFixed(0)}K)`;
    return `($${Math.round(n)})`;
  }

  function mapCandleToVolumeBar(c) {
    const isBull = c.close >= c.open;
    return {
      time: c.time,
      value: Number(c.volume) || 0,
      color: isBull ? 'rgba(38, 166, 154, 0.48)' : 'rgba(239, 83, 80, 0.48)'
    };
  }

  function syncVolumeLegendVisibility() {
    const legendEl = document.getElementById('chartVolumeLegend');
    if (!legendEl) return;
    const hide = !activeToggles.volBars || (typeof _activeAssetMode !== 'undefined' && _activeAssetMode === 'VOO');
    legendEl.classList.toggle('is-hidden', hide);
  }

  function updateVolumeLegendReadout(c) {
    if (!c) return;
    const valEl = document.getElementById('chartVolumeValue');
    const usdtEl = document.getElementById('chartVolumeUsdt');
    if (!valEl) return;
    const isBull = c.close >= c.open;
    const vol = Number(c.volume) || 0;
    const px = Number(c.refPrice !== undefined ? c.refPrice : c.close) || 0;
    valEl.textContent = `${formatVolumeNumber(vol)} BTC`;
    valEl.className = `vol-legend-val ${isBull ? 'bull' : 'bear'}`;
    if (usdtEl) {
      usdtEl.textContent = px > 0 ? formatCompactUsdt(vol * px) : '';
    }
  }

  function setVolumeSeriesData(candles) {
    if (!volumeSeries || !Array.isArray(candles)) return;
    volumeSeries.setData(candles.map(mapCandleToVolumeBar));
    if (candles.length > 0 && !_isHoveringCrosshair) {
      updateVolumeLegendReadout(candles[candles.length - 1]);
    }
  }

  function updateVolumeSeriesBar(candle) {
    if (!volumeSeries || !candle) return;
    volumeSeries.update(mapCandleToVolumeBar(candle));
    if (!_isHoveringCrosshair) {
      updateVolumeLegendReadout(candle);
    }
  }

  function createChart() {
    const container = document.getElementById('chartContainer');
    chart = LightweightCharts.createChart(container, {
      width: container.clientWidth, height: container.clientHeight,
      layout: { background: { type: 'solid', color: '#131722' }, textColor: '#d1d4dc' },
      grid: { vertLines: { color: '#1e222d' }, horzLines: { color: '#1e222d' } },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal, vertLine: { color: '#4c525e', width: 1, style: 2 }, horzLine: { color: '#4c525e', width: 1, style: 2 } },
      rightPriceScale: { borderColor: '#2a2e39', scaleMargins: { top: 0.08, bottom: activeToggles.volBars ? 0.22 : 0.1 } },
      localization: {
        timeFormatter: (time) => {
          return new Intl.DateTimeFormat('es-CL', {
            timeZone: 'America/Santiago',
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit'
          }).format(new Date(time * 1000));
        }
      },
      timeScale: { 
        borderColor: '#2a2e39', 
        timeVisible: true, 
        secondsVisible: false,
        tickMarkFormatter: (time, tickMarkType, locale) => {
          const d = new Date(time * 1000);
          if (tickMarkType === LightweightCharts.TickMarkType.Year) {
             return new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', year: 'numeric' }).format(d);
          } else if (tickMarkType === LightweightCharts.TickMarkType.Month) {
             return new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', month: 'short' }).format(d);
          } else if (tickMarkType === LightweightCharts.TickMarkType.DayOfMonth) {
             return new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', day: 'numeric' }).format(d);
          } else {
             return new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', hour: '2-digit', minute: '2-digit' }).format(d);
          }
        }
      }
    });
    candleSeries = chart.addCandlestickSeries({ upColor: '#26a69a', downColor: '#ef5350', borderUpColor: '#26a69a', borderDownColor: '#ef5350', wickUpColor: '#26a69a', wickDownColor: '#ef5350' });
    volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume_scale',
      priceLineVisible: false,
      lastValueVisible: false,
      visible: activeToggles.volBars
    });
    chart.priceScale('volume_scale').applyOptions({
      scaleMargins: { top: 0.81, bottom: 0 }
    });
    syncVolumeLegendVisibility();

    chart.subscribeCrosshairMove((param) => {
      if (!activeToggles.volBars || (typeof _activeAssetMode !== 'undefined' && _activeAssetMode === 'VOO')) return;
      if (!param || !param.time || !param.point || param.point.x < 0 || param.point.y < 0) {
        _isHoveringCrosshair = false;
        const arr = candleData[currentTimeframe];
        if (arr && arr.length > 0) updateVolumeLegendReadout(arr[arr.length - 1]);
        return;
      }
      _isHoveringCrosshair = true;
      const cData = param.seriesData && candleSeries ? param.seriesData.get(candleSeries) : null;
      const vData = param.seriesData && volumeSeries ? param.seriesData.get(volumeSeries) : null;
      if (vData && typeof vData.value === 'number') {
        const isBull = cData ? cData.close >= cData.open : true;
        const refClose = cData ? cData.close : 0;
        updateVolumeLegendReadout({
          volume: vData.value,
          open: isBull ? 0 : 1,
          close: isBull ? 1 : 0,
          refPrice: refClose
        });
      }
    });

    new ResizeObserver(() => {
      if (container.clientWidth > 0 && container.clientHeight > 0) {
        chart.applyOptions({ width: container.clientWidth, height: container.clientHeight });
      }
    }).observe(container);

    // Lazy left-edge historical loader: when the user scrolls/zooms near the oldest loaded candle,
    // automatically fetch 1,000 older bars from Binance and preserve their current viewport!
    chart.timeScale().subscribeVisibleLogicalRangeChange(async (logicalRange) => {
      if (!logicalRange || _activeAssetMode === 'VOO') return;
      if (logicalRange.from < 35) {
        const tf = currentTimeframe;
        const currentArr = candleData[tf] || [];
        const maxAllowed = LAZY_MAX_CANDLES_BY_TF[tf] || 4000;
        if (currentArr.length === 0 || currentArr.length >= maxAllowed || _lazyFetchingByTf[tf] || _historyExhaustedByTf[tf]) {
          return;
        }
        const prevLen = currentArr.length;
        const prevRange = chart.timeScale().getVisibleLogicalRange();
        const added = await fetchOlderHistoryBlocks(tf, Math.min(maxAllowed, prevLen + 1000));
        if (added && tf === currentTimeframe) {
          const updatedArr = candleData[tf];
          const prependedCount = updatedArr.length - prevLen;
          candleSeries.setData(updatedArr);
          setVolumeSeriesData(updatedArr);
          if (prevRange && prependedCount > 0) {
            chart.timeScale().setVisibleLogicalRange({
              from: prevRange.from + prependedCount,
              to: prevRange.to + prependedCount
            });
          }
          if (tf === '1d' || tf === '4h') refreshMacroHTFContext();
          runAnalysis(tf);
        }
      }
    });
  }

  async function loadAllData() {
    // 1. Fast first paint: fetch 1,000 latest bars for all chart timeframes + 1W macro history
    await Promise.all([...TIMEFRAMES, '1w'].map(async (tf) => {
      try {
        const resp = await fetch(`https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=${tf}&limit=${MAX_CANDLES}`);
        const data = await resp.json();
        candleData[tf] = parseKlinesBatch(data, Date.now());
        if (candleData[tf].length < MAX_CANDLES) {
          _historyExhaustedByTf[tf] = true;
        }
      } catch (e) {
        candleData[tf] = [];
      }
    }));

    refreshMacroHTFContext();

    displayTimeframe(currentTimeframe);
    connectBinanceWS();

    // 2. Non-blocking Deep Multi-Year Backfill (1D full history since 2017 ~3,500 bars, 4H ~3,000 bars, 1H & 15m ~2,000 bars)
    (async () => {
      const deepTfs = ['1d', '4h', '15m', '1h'];
      let anyMacroUpdated = false;
      let activeTfUpdated = false;

      await Promise.all(deepTfs.map(async (tf) => {
        const target = TARGET_CANDLES_BY_TF[tf] || MAX_CANDLES;
        const prevLen = (candleData[tf] || []).length;
        const ok = await fetchOlderHistoryBlocks(tf, target);
        if (ok) {
          if (tf === '1d' || tf === '4h') anyMacroUpdated = true;
          if (tf === currentTimeframe && (candleData[tf] || []).length > prevLen) {
            activeTfUpdated = prevLen;
          }
        }
      }));

      if (anyMacroUpdated) {
        refreshMacroHTFContext();
      }

      if (activeTfUpdated && chart && candleSeries) {
        const updatedArr = candleData[currentTimeframe];
        const prependedCount = updatedArr.length - activeTfUpdated;
        const prevRange = chart.timeScale().getVisibleLogicalRange();
        candleSeries.setData(updatedArr);
        setVolumeSeriesData(updatedArr);
        if (prevRange && prependedCount > 0) {
          chart.timeScale().setVisibleLogicalRange({
            from: prevRange.from + prependedCount,
            to: prevRange.to + prependedCount
          });
        }
      }

      if (anyMacroUpdated || activeTfUpdated) {
        for (const tfKey of deepTfs) delete _liveLevelsByTf[tfKey];
        runAnalysis(currentTimeframe);
        const btTf = (_lastBacktestReport && _lastBacktestReport.timeframe) || (currentTimeframe === '1m' || currentTimeframe === '1d' ? '15m' : currentTimeframe);
        executeBacktestSuite(btTf);
      }
    })();

    await loadMacroNews(); // Cargar noticias macroeconómicas del servidor
    if (typeof NewsSentinel !== 'undefined') {
      NewsSentinel.onUpdate(() => {
        renderNewsSentinelUI();
      });
      NewsSentinel.startMonitoring(() => _macroNewsItems);
      renderNewsSentinelUI();
    }
    renderLearnedRulesUI();
    executeBacktestSuite(currentTimeframe === '1m' || currentTimeframe === '1d' ? '15m' : currentTimeframe);
  }

  let _macroNewsItems = [];
  let _macroViewMode = 'today'; // 'today' | 'week'
  const MACRO_CACHE_KEY = 'forbes_macro_news_cache_v2';

  function getChileDayKey(dateObj) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(dateObj);
  }

  function renderMacroNewsList() {
    const listEl = document.getElementById('macroNewsList');
    if (!listEl) return;

    if (!_macroNewsItems || _macroNewsItems.length === 0) {
      listEl.innerHTML = '<div class="no-signals">Sin noticias macro disponibles esta semana</div>';
      return;
    }

    const todayClKey = getChileDayKey(new Date());
    const todayEvents = _macroNewsItems.filter(e => getChileDayKey(new Date(e.date)) === todayClKey);

    // If viewing 'today' and there are 0 events today, show upcoming/weekly events with an informative header
    let itemsToRender = _macroViewMode === 'today' ? todayEvents : _macroNewsItems;
    let emptyTodayNote = '';

    if (_macroViewMode === 'today' && todayEvents.length === 0) {
      const nowMs = Date.now();
      const upcoming = _macroNewsItems.filter(e => new Date(e.date).getTime() >= nowMs - 6 * 3600 * 1000);
      itemsToRender = upcoming.length > 0 ? upcoming : _macroNewsItems;
      emptyTodayNote = '<div style="font-size:10.5px;color:var(--text-muted);text-align:center;padding:4px 6px 8px;">☕ Sin eventos USD hoy · Mostrando próximos de la semana</div>';
    }

    const cardsHtml = itemsToRender.map(e => {
      const eDate = new Date(e.date);
      const evDayKey = getChileDayKey(eDate);
      const isToday = evDayKey === todayClKey;

      const timeLabel = new Intl.DateTimeFormat('es-CL', {
        timeZone: 'America/Santiago',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(eDate);

      const dayShort = new Intl.DateTimeFormat('es-CL', {
        timeZone: 'America/Santiago',
        weekday: 'short',
        day: '2-digit',
        month: '2-digit'
      }).format(eDate);

      const displayTime = isToday ? `Hoy · ${timeLabel} CL` : `${dayShort} · ${timeLabel} CL`;

      let starsStr = '';
      let starsClass = '';
      if (e.stars === 3) {
        starsStr = '★★★';
        starsClass = 'high';
      } else if (e.stars === 2) {
        starsStr = '★★☆';
        starsClass = 'medium';
      } else if (e.stars === 1) {
        starsStr = '★☆☆';
        starsClass = 'low';
      } else {
        starsStr = 'Holiday';
        starsClass = 'holiday';
      }

      const impactClass = e.impact ? `impact-${String(e.impact).toLowerCase()}` : '';
      const hasActual = e.actual !== null && e.actual !== undefined && e.actual !== '' && e.actual !== '--';

      return `
        <div class="news-card ${impactClass}">
          <div class="news-card-header">
            <span class="news-time-badge">${displayTime}</span>
            <span class="news-stars ${starsClass}">${starsStr}</span>
          </div>
          <div class="news-title">${e.title}</div>
          <div class="news-details" style="${hasActual ? 'grid-template-columns: 1fr 1fr 1fr;' : ''}">
            ${hasActual ? `
            <div class="news-detail">
              <span class="news-detail-label">Actual</span>
              <span class="news-detail-value" style="color:var(--text-primary);">${e.actual}</span>
            </div>` : ''}
            <div class="news-detail">
              <span class="news-detail-label">Previsión</span>
              <span class="news-detail-value">${e.forecast || '--'}</span>
            </div>
            <div class="news-detail">
              <span class="news-detail-label">Previo</span>
              <span class="news-detail-value">${e.previous || '--'}</span>
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.innerHTML = emptyTodayNote + cardsHtml;
  }

  async function loadMacroNews() {
    const listEl = document.getElementById('macroNewsList');
    const warningEl = document.getElementById('macroWarningBanner');
    const warningTextEl = document.getElementById('macroWarningText');

    try {
      let news = null;

      // 1. Obtener desde el endpoint /api/news (Vercel Serverless con failover TradingView + ForexFactory o Express local)
      try {
        const resp = await fetch('/api/news');
        if (resp.ok) {
          const parsed = await resp.json();
          if (Array.isArray(parsed) && parsed.length > 0) {
            news = parsed;
            try {
              localStorage.setItem(MACRO_CACHE_KEY, JSON.stringify({ ts: Date.now(), items: news }));
            } catch (e) { /* ignore quota */ }
          }
        }
      } catch (apiErr) {
        console.warn('API /api/news connection issue, checking local cache fallback:', apiErr.message);
      }

      // 2. Respaldo en caché local del navegador si hubo corte temporal de red
      if (!news || news.length === 0) {
        try {
          const cached = JSON.parse(localStorage.getItem(MACRO_CACHE_KEY) || 'null');
          if (cached && Array.isArray(cached.items) && cached.items.length > 0 && Date.now() - cached.ts < 48 * 3600 * 1000) {
            news = cached.items;
          }
        } catch (cacheErr) { /* ignore */ }
      }

      if (!news || news.length === 0) {
        if (listEl) listEl.innerHTML = '<div class="no-signals">Sin noticias macro disponibles en este momento</div>';
        if (warningEl) warningEl.style.display = 'none';
        return;
      }

      _macroNewsItems = news;

      const todayClKey = getChileDayKey(new Date());
      const todayHighEvents = news.filter(e => getChileDayKey(new Date(e.date)) === todayClKey && e.stars === 3);

      if (todayHighEvents.length > 0) {
        if (typeof _tickerState !== 'undefined') {
          _tickerState.macroRisk = true;
        }
        if (warningEl && warningTextEl) {
          const eventDetails = todayHighEvents.map(e => {
            const time = new Intl.DateTimeFormat('es-CL', {
              timeZone: 'America/Santiago',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false
            }).format(new Date(e.date));
            return `<b>${e.title}</b> (${time} CL)`;
          }).join(', ');

          const warnMsg = `Hoy hay noticias USD de alto impacto (3★): ${todayHighEvents.map(e => e.title).join(', ')}.`;
          warningTextEl.innerHTML = `⚠️ <b>ALERTA DE VOLATILIDAD:</b> Hoy hay noticias de alto impacto (3★): ${eventDetails}. ¡Se recomienda NO OPERAR hoy!`;
          warningEl.style.display = 'flex';
          if (window.TelegramNotifier) window.TelegramNotifier.notifyMacro(warnMsg);
        }
      } else {
        if (warningEl) warningEl.style.display = 'none';
      }

      renderMacroNewsList();
    } catch (err) {
      console.warn('Error loading macroeconomic news:', err.message);
      if (listEl) {
        listEl.innerHTML = '<div class="no-signals" style="color:var(--accent-red)">⚠️ Error al cargar noticias macro.</div>';
      }
      if (warningEl) warningEl.style.display = 'none';
    }
  }

  function displayTimeframe(tf) {
    const candles = candleData[tf];
    if (!candles || candles.length === 0) return;
    candleSeries.setData(candles);
    setVolumeSeriesData(candles);
    if (candles.length > 200) {
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, candles.length - 180),
        to: candles.length + 6
      });
    } else {
      chart.timeScale().fitContent();
    }
    const lastCandle = candles[candles.length - 1];
    updatePriceDisplay(lastCandle);
    drawMyTrades(lastCandle.close);
    runAnalysis(tf);
  }

  let _lastWsMessageMs = 0;
  let _wsWatchdogTimer = null;

  function updateWsStatus(status) {
    const dot = document.getElementById('wsStatusDot');
    const text = document.getElementById('wsStatusText');
    const wrap = document.getElementById('wsConnectionStatus');
    if (!dot || !text) return;
    dot.className = `status-dot ${status}`;
    if (status === 'live') {
      text.textContent = 'En Vivo (WS)';
      if (wrap) wrap.title = 'Conectado en tiempo real a Binance WebSocket';
    } else if (status === 'polling') {
      text.textContent = 'Polling (3s)';
      if (wrap) wrap.title = 'Modo respaldo REST activo (cada 3s)';
    } else {
      text.textContent = 'Sin conexión — Reconectando…';
      if (wrap) wrap.title = 'Conexión perdida con Binance. Reintentando automáticamente (clic para forzar reconexión)';
    }
  }

  function connectBinanceWS() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      updateWsStatus('disconnected');
    }
    if (binanceWs) {
      try { binanceWs.onclose = null; binanceWs.close(); } catch (e) { /* ignore */ }
    }
    const streams = TIMEFRAMES.map(tf => `btcusdt@kline_${tf}`).join('/');
    try {
      binanceWs = new WebSocket(`wss://stream.binance.com:9443/stream?streams=${streams}`);
    } catch (e) {
      updateWsStatus('disconnected');
      startPolling();
      return;
    }

    let connected = false;

    if (!_wsWatchdogTimer) {
      window.addEventListener('offline', () => updateWsStatus('disconnected'));
      window.addEventListener('online', () => {
        updateWsStatus('disconnected');
        connectBinanceWS();
      });
      const wrap = document.getElementById('wsConnectionStatus');
      if (wrap) {
        wrap.style.cursor = 'pointer';
        wrap.addEventListener('click', () => {
          if (!navigator.onLine || !binanceWs || binanceWs.readyState !== WebSocket.OPEN) {
            updateWsStatus('disconnected');
            connectBinanceWS();
          }
        });
      }
      _wsWatchdogTimer = setInterval(() => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          updateWsStatus('disconnected');
          return;
        }
        if (_lastWsMessageMs > 0 && Date.now() - _lastWsMessageMs > 16000) {
          updateWsStatus('disconnected');
          connectBinanceWS();
        }
      }, 6000);
    }

    binanceWs.onopen = () => {
      connected = true;
      _lastWsMessageMs = Date.now();
      if (pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
      }
      updateWsStatus('live');
      console.log('Binance WS connected');
    };

    binanceWs.onmessage = (event) => {
      _lastWsMessageMs = Date.now();
      const dotEl = document.getElementById('wsStatusDot');
      if (dotEl && !dotEl.classList.contains('live')) updateWsStatus('live');
      const msg = JSON.parse(event.data);
      if (!msg.data || !msg.data.k) return;
      const k = msg.data.k;
      const tf = k.i;
      const candle = {
        time: Math.floor(k.t / 1000),
        open: +k.o,
        high: +k.h,
        low: +k.l,
        close: +k.c,
        volume: +k.v,
        closed: Boolean(k.x)
      };

      const candles = candleData[tf];
      if (!candles) return;

      let isNewBar = false;
      if (candles.length > 0 && candles[candles.length - 1].time === candle.time) {
        candles[candles.length - 1] = candle;
      } else {
        if (candles.length > 0) {
          candles[candles.length - 1].closed = true;
        }
        candles.push(candle);
        const capForTf = Math.max(LAZY_MAX_CANDLES_BY_TF[tf] || MAX_CANDLES, TARGET_CANDLES_BY_TF[tf] || MAX_CANDLES);
        if (candles.length > capForTf) candles.shift();
        isNewBar = true;
      }

      const nowMs = Date.now();
      const shouldRunAnalysis =
        candle.closed ||
        isNewBar ||
        !_lastIntrabarAnalysis[tf] ||
        nowMs - _lastIntrabarAnalysis[tf] >= 2000;

      if ((tf === '4h' || tf === '1d') && (candle.closed || isNewBar)) {
        refreshMacroHTFContext();
      }

        if (tf === currentTimeframe) {
        candleSeries.update(candle);
        updateVolumeSeriesBar(candle);
        updatePriceDisplay(candle);
        drawMyTrades(candle.close);
        if (shouldRunAnalysis) {
          _lastIntrabarAnalysis[tf] = nowMs;
          runAnalysis(tf);
        } else {
          refreshLiveAnalysisAheadRadar(candle.close);
        }
        if (candle.closed && ['5m', '15m', '1h', '4h'].includes(tf)) {
          const sbSel = document.getElementById('btSidebarTfSelect');
          if (!sbSel || sbSel.value === tf) {
            executeBacktestSuite(tf);
          }
        }
      } else if (_lastBacktestReport && tf === _lastBacktestReport.timeframe) {
        if (candle.closed) {
          executeBacktestSuite(tf);
        } else {
          refreshLiveAnalysisAheadRadar(candle.close);
        }
      }

      // Background signal checks without clobbering active chart visuals:
      // 15m SMC signals + 15m/5m/1m ORB multi-timeframe pipeline
      if (tf !== currentTimeframe && (tf === '15m' || tf === '5m' || tf === '1m') && (candle.closed || isNewBar)) {
        _lastIntrabarAnalysis[tf] = nowMs;
        if (tf === '15m') {
          runAnalysis('15m', { backgroundOnly: true });
        } else {
          // Refresh ORB multi-timeframe state and redraw ORB layer on active chart if visible
          runAnalysis(currentTimeframe);
        }
      }

      if (SignalTracker.updateWithPrice(candle.close) || candle.closed || isNewBar) {
        renderTracker();
      }
    };

    binanceWs.onerror = () => {
      console.log('Binance WS error, falling back to polling');
      updateWsStatus('disconnected');
      if (!connected) startPolling();
    };

    binanceWs.onclose = () => {
      console.log('Binance WS closed');
      updateWsStatus('disconnected');
      setTimeout(connectBinanceWS, 5000);
    };

    // If not connected after 5s, start polling as fallback
    setTimeout(() => { if (!connected) startPolling(); }, 5000);
  }

  let pollingInterval = null;
  function startPolling() {
    if (pollingInterval) return;
    updateWsStatus('polling');
    console.log('Starting polling fallback');
    let pollTick = 0;
    pollingInterval = setInterval(async () => {
      try {
        pollTick++;
        // Keep currentTimeframe + ORB MTF (15m, 5m, 1m) fresh during polling fallback
        const tfsToFetch = [currentTimeframe];
        if (pollTick % 2 === 0) {
          for (const orbTf of ['15m', '5m', '1m']) {
            if (!tfsToFetch.includes(orbTf)) tfsToFetch.push(orbTf);
          }
        }

        const nowMs = Date.now();
        let anyFetchOk = false;
        for (const fetchTf of tfsToFetch) {
          const resp = await fetch(`https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=${fetchTf}&limit=2`);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const data = await resp.json();
          if (!data || data.length === 0) continue;
          anyFetchOk = true;

          const candlesArr = candleData[fetchTf];
          if (!candlesArr) continue;

          if (data.length >= 2) {
            const prevRaw = data[data.length - 2];
            const prevCandle = {
              time: Math.floor(prevRaw[0] / 1000),
              open: +prevRaw[1],
              high: +prevRaw[2],
              low: +prevRaw[3],
              close: +prevRaw[4],
              volume: +prevRaw[5],
              closed: Number(prevRaw[6]) <= nowMs
            };
            const matchIdx = candlesArr.findIndex(c => c.time === prevCandle.time);
            if (matchIdx !== -1) candlesArr[matchIdx] = prevCandle;
          }

          const latest = data[data.length - 1];
          const c = {
            time: Math.floor(latest[0] / 1000),
            open: +latest[1],
            high: +latest[2],
            low: +latest[3],
            close: +latest[4],
            volume: +latest[5],
            closed: Number(latest[6]) <= nowMs
          };

          if (candlesArr.length > 0 && candlesArr[candlesArr.length - 1].time === c.time) {
            candlesArr[candlesArr.length - 1] = c;
          } else {
            if (candlesArr.length > 0) candlesArr[candlesArr.length - 1].closed = true;
            candlesArr.push(c);
            const capForTf = Math.max(LAZY_MAX_CANDLES_BY_TF[fetchTf] || MAX_CANDLES, TARGET_CANDLES_BY_TF[fetchTf] || MAX_CANDLES);
            if (candlesArr.length > capForTf) candlesArr.shift();
          }

          if (fetchTf === currentTimeframe) {
            candleSeries.update(c);
            updateVolumeSeriesBar(c);
            updatePriceDisplay(c);
            SignalTracker.updateWithPrice(c.close);
          }
        }

        if (anyFetchOk) {
          _lastWsMessageMs = Date.now();
          if (!binanceWs || binanceWs.readyState !== WebSocket.OPEN) {
            updateWsStatus('polling');
          }
        }
        runAnalysis(currentTimeframe);
        renderTracker();
        renderMyTrades();
      } catch (e) {
        updateWsStatus('disconnected');
      }
    }, 3000);
  }

  function build15mSMCContext(tf, currentCtx) {
    const macroZones = (htfAnalysis && htfAnalysis.macroMap && htfAnalysis.macroMap.zones) || [];
    if (tf === '15m') return { ...currentCtx, macroZones };
    const c15 = candleData['15m'];
    if (!c15 || c15.length < 50) return null;
    const st = SMC.analyzeStructure(c15, '15m');
    return {
      structure: st,
      obs: SMC.detectOrderBlocks(c15, st),
      fvgs: SMC.detectFVG(c15),
      liquidity: SMC.detectLiquidity(c15, st),
      pd: SMC.calculatePremiumDiscount(c15, st),
      volume: SMC.analyzeVolume(c15),
      patterns: SMC.detectPatterns(c15, st),
      macroZones
    };
  }

  function dispatchAlertBatch(batchSignals, currentBtcPrice) {
    if (!batchSignals || batchSignals.length === 0) return;
    renderTracker();
    const bestConf = batchSignals.reduce((best, s) => {
      const rank = { high: 2, medium: 1, low: 0 };
      const c = (s.confidence || '').toLowerCase();
      return (rank[c] ?? -1) > (rank[best] ?? -1) ? c : best;
    }, 'low');
    playSignalSound(bestConf);
    if (window.TelegramNotifier) window.TelegramNotifier.notifySignals(batchSignals, currentBtcPrice);
  }

  function runAnalysis(tf, opts = {}) {
    const { backgroundOnly = false } = opts;
    const candles = candleData[tf];
    if (!candles || candles.length < 50) return;

    const structure = SMC.analyzeStructure(candles, tf);
    const obs = SMC.detectOrderBlocks(candles, structure);
    const fvgs = SMC.detectFVG(candles);
    const liquidity = SMC.detectLiquidity(candles, structure);
    const pd = SMC.calculatePremiumDiscount(candles, structure);
    const volume = SMC.analyzeVolume(candles);
    const session = SMC.getCurrentSession();
    const patterns = SMC.detectPatterns(candles, structure);

    const t4h = htfAnalysis['4h'] ? htfAnalysis['4h'].structure.trend : 'neutral';
    const t1d = htfAnalysis['1d'] ? htfAnalysis['1d'].structure.trend : 'neutral';
    const htfTrend = t4h === t1d ? t4h : t4h;

    const signals = SMC.generateICTSignals(
      candles,
      structure,
      obs,
      fvgs,
      liquidity,
      pd,
      htfTrend,
      candleData['5m'] || candleData['1m'],
      volume,
      htfAnalysis,
      patterns
    );

    // Run independent ORB Multi-Timeframe Engine (15m -> 5m -> 1m)
    const smc15mCtx = build15mSMCContext(tf, { structure, obs, fvgs, liquidity, pd, volume, patterns });
    const orbResult = (typeof ORB !== 'undefined')
      ? ORB.analyze({
          candles15m: candleData['15m'] || [],
          candles5m: candleData['5m'] || [],
          candles1m: candleData['1m'] || [],
          htfAnalysis,
          smcContext: smc15mCtx
        })
      : null;
    _latestOrbResult = orbResult;

    const refinedSignals = [];
    for (const signal of (signals.signals || [])) {
      // Try to refine with 5m first, then 1m
      let refined = null;
      if (tf !== '1m' && candleData['5m'] && candleData['5m'].length > 50) {
        refined = SMC.refineEntry(signal, candleData['5m']);
      }
      if (!refined && tf !== '1m' && candleData['1m'] && candleData['1m'].length > 50) {
        refined = SMC.refineEntry(signal, candleData['1m']);
      }

      const enriched = refined
        ? { ...signal, refined, hasRefinedEntry: true }
        : { ...signal, hasRefinedEntry: false };

      // Cross-strategy Priority 3 synergy: if ORB 5m confirmed breakout agrees with SMC direction (only while live price has not reverted across the ORB)
      if (orbResult && orbResult.activeSession) {
        const os = orbResult.activeSession;
        const curClose = candles && candles.length > 0 ? candles[candles.length - 1].close : null;
        const alignedOrbBrk = os.breakouts5m.find(
          b => !b.invalidated && b.direction === enriched.type && (
            curClose === null ||
            (b.direction === 'long' ? curClose >= os.orbMid : curClose <= os.orbMid)
          )
        );
        if (alignedOrbBrk) {
          const postStats = alignedOrbBrk.postBreakoutStats;
          let orbSynergyLine = 'Sinergia ORB: Ruptura 5m confirmada a favor';
          let bonusPts = 1;
          if (postStats) {
            orbSynergyLine = `Sinergia ORB 5m a favor · Velas post-ORB $${postStats.avgRange} (${postStats.expansionRatio}x · ${postStats.label})`;
            if (postStats.regime === 'strong_expansion') bonusPts = 2;
            else if (postStats.regime === 'weak_compression') bonusPts = 0;
          }
          enriched.confluences = [...(enriched.confluences || []), `[P3] ${orbSynergyLine}`];
          enriched.rankScore = (enriched.rankScore || 120) + bonusPts;
          if (enriched.priorityBreakdown && enriched.priorityBreakdown.p3) {
            if (!enriched.priorityBreakdown.p3.items.includes(orbSynergyLine)) {
              enriched.priorityBreakdown.p3.items.push(orbSynergyLine);
            }
            enriched.priorityBreakdown.p3.score = Math.min(4, enriched.priorityBreakdown.p3.score + bonusPts);
          }
        }
      }

      refinedSignals.push(enriched);
    }

    // Apply Learned Backtest Rules (P1/P2/P3) + BTCUSDT News Sentinel Confluences (P1/P2/P3)
    const liveRuleCtx = { candles, structure, volume, pd, patterns };
    let finalSmcSignals = typeof BacktestLab !== 'undefined'
      ? BacktestLab.applyLearnedRulesBatch(refinedSignals, liveRuleCtx)
      : refinedSignals;
    if (typeof NewsSentinel !== 'undefined') {
      finalSmcSignals = NewsSentinel.enrichSignalBatch(finalSmcSignals);
    }

    let finalOrbSignals = (orbResult && orbResult.signals) ? [...orbResult.signals] : [];
    if (typeof BacktestLab !== 'undefined') {
      finalOrbSignals = BacktestLab.applyLearnedRulesBatch(finalOrbSignals, liveRuleCtx);
    }
    if (typeof NewsSentinel !== 'undefined') {
      finalOrbSignals = NewsSentinel.enrichSignalBatch(finalOrbSignals);
    }

    const now = Date.now();
    const currentBtcPrice = (candleData['1m'] && candleData['1m'].length > 0)
      ? candleData['1m'][candleData['1m'].length - 1].close
      : (candles.length > 0 ? candles[candles.length - 1].close : 0);

    // First synchronize existing tracked signals against live price BEFORE adding new ones
    // so stale/resolved setups never fire sound + Telegram and vanish on the next tick!
    if (currentBtcPrice > 0 && SignalTracker.updateWithPrice(currentBtcPrice) && !backgroundOnly) {
      renderTracker();
    }

    // 1. Track new SMC / ICT signals (only when SMC engine toggle is active)
    if (activeToggles.engineSmc && finalSmcSignals.length > 0 && now - lastSignalTime > 30000) {
      const newlyAddedSmc = [];
      for (const s of finalSmcSignals) {
        const added = SignalTracker.addSignal({ ...s, strategy: 'SMC', timeframe: tf }, currentBtcPrice);
        if (added) newlyAddedSmc.push(added);
      }
      if (newlyAddedSmc.length > 0) {
        lastSignalTime = now;
        dispatchAlertBatch(newlyAddedSmc, currentBtcPrice);
      }
    }

    // 2. Track new ORB signals independently (only when ORB engine toggle is active)
    if (activeToggles.engineOrb && finalOrbSignals.length > 0 && now - lastOrbSignalTime > 15000) {
      const newlyAddedOrb = [];
      for (const orbSig of finalOrbSignals) {
        const added = SignalTracker.addSignal({ ...orbSig, strategy: 'ORB' }, currentBtcPrice);
        if (added) newlyAddedOrb.push(added);
      }
      if (newlyAddedOrb.length > 0) {
        lastOrbSignalTime = now;
        dispatchAlertBatch(newlyAddedOrb, currentBtcPrice);
      }
    }

    if (backgroundOnly) return;

    // Ensure active tracked signals are always rendered cleanly on screen
    if (SignalTracker.getActive().length > 0) {
      renderTracker();
    }

    // Show status message when no tracked signals are active
    if (SignalTracker.getActive().length === 0) {
      const hubSignalsBadge = document.getElementById('hubSignalsBadge');
      const mobSignalsBadge = document.getElementById('mobSignalsBadge');
      if (hubSignalsBadge) hubSignalsBadge.style.display = 'none';
      if (mobSignalsBadge) mobSignalsBadge.style.display = 'none';
      const sc = document.getElementById('signalsList');
      const sentinelRep = typeof NewsSentinel !== 'undefined' ? NewsSentinel.getReport() : null;
      const p1Lock = sentinelRep && sentinelRep.confluences && sentinelRep.confluences.p1 && sentinelRep.confluences.p1.volatilityLock;
      if (sc) {
        if (p1Lock && NewsSentinel.getConfig().strictP1Lock) {
          sc.innerHTML = `<div class="no-signals" style="color:#ff7b72">📡 ${sentinelRep.confluences.p1.lockReason}</div>`;
        } else if (signals.outsideKZ && !activeToggles.engineOrb) {
          sc.innerHTML = `<div class="no-signals" style="color:#d29922">⏰ ${signals.killzoneStatus}<br><small style="color:#484f58">${signals.nextKZ || ''}</small></div>`;
        } else if (signals.filterBlocked && signals.filterReason) {
          sc.innerHTML = `<div class="no-signals" style="color:#8b949e">🛡️ ${signals.filterReason}</div>`;
        }
      }
    }

    drawAnalysis(structure, obs, fvgs, liquidity, pd, finalSmcSignals, orbResult);
    updatePanel(structure, obs, fvgs, liquidity, pd, finalSmcSignals, volume, session, htfTrend, signals, orbResult);

    // Keep live SMC levels cached per timeframe (enriched with deep Multi-Year Macro Zones from 1W/1D/4H)
    // and dynamically update the Analysis tab's "Ahead Radar" & trigger ranking in real time
    const macroZones = (htfAnalysis && htfAnalysis.macroMap && htfAnalysis.macroMap.zones) || [];
    const recentIntraday = (candleData['1m'] && candleData['1m'].length > 0 ? candleData['1m'].slice(-180) : candles.slice(-80));
    _liveLevelsByTf[tf] = { structure, obs, fvgs, liquidity, pd, volume, macroZones, recentCandles: recentIntraday };
    if (_lastBacktestReport && _lastBacktestReport.timeframe === tf && candles.length > 0) {
      refreshLiveAnalysisAheadRadar(candles[candles.length - 1].close);
    }
  }

  function drawBoundedLine(startTime, endTime, price, color, width, style, title = '', lastValueVisible = true) {
    if (!chart || !startTime || !endTime || endTime <= startTime) return null;
    const series = chart.addLineSeries({
      color: color,
      lineWidth: width,
      lineStyle: style,
      priceLineVisible: false,
      lastValueVisible: lastValueVisible,
      crosshairMarkerVisible: false,
      title: title,
      // Never let horizontal POI/structure overlay lines stretch or squash the candlestick vertical auto-scale!
      autoscaleInfoProvider: () => null
    });
    series.setData([
      { time: startTime, value: price },
      { time: endTime, value: price }
    ]);
    return series;
  }

  function drawAnalysis(structure, obs, fvgs, liquidity, pd, signals, orbResult) {
    const smcMarkers = [];
    const orbMarkers = [];
    clearDrawnObjects();

    const candles = candleData[currentTimeframe];
    if (!candles || candles.length === 0) return;
    const lastCandleTime = candles[candles.length - 1].time;

    // BOS markers & lines (drawn leftward from the broken Swing High/Low pivot up to the breakout candle)
    if (activeToggles.bos) {
      const bosList = (structure.bos || []).slice(-8);
      bosList.forEach((b, idx) => {
        let startTime = b.swingTime;
        if (!startTime || startTime >= b.time) {
          const startIdx = typeof b.index === 'number' ? Math.max(0, b.index - 8) : 0;
          startTime = candles[startIdx].time;
        }
        const isLatestBos = idx === bosList.length - 1;
        const line = drawBoundedLine(startTime, b.time, b.price, '#42a5f5', 2, 2, isLatestBos ? 'BOS' : '', isLatestBos);
        if (line) drawnObjects.bos.push(line);
        smcMarkers.push({ time: b.time, position: b.type.includes('bullish') ? 'belowBar' : 'aboveBar', color: '#42a5f5', shape: b.type.includes('bullish') ? 'arrowUp' : 'arrowDown', text: 'BOS' });
      });
    }

    // CHoCH markers & lines (Strictly confirmed closed-candle body breaks, drawn leftward from broken Swing pivot to breakout bar)
    if (activeToggles.choch) {
      const confirmedChochs = (structure.choch || []).filter(c => c.confirmed !== false).slice(-4);
      confirmedChochs.forEach((c, idx) => {
        let startTime = c.swingTime;
        if (!startTime || startTime >= c.time) {
          const startIdx = typeof c.index === 'number' ? Math.max(0, c.index - 8) : 0;
          startTime = candles[startIdx].time;
        }
        const isLatestChoch = idx === confirmedChochs.length - 1;
        const line = drawBoundedLine(startTime, c.time, c.price, '#ffa726', 2, 2, isLatestChoch ? 'CHoCH' : '', isLatestChoch);
        if (line) drawnObjects.choch.push(line);
        smcMarkers.push({ time: c.time, position: c.type.includes('bullish') ? 'belowBar' : 'aboveBar', color: '#ffa726', shape: c.type.includes('bullish') ? 'arrowUp' : 'arrowDown', text: 'CHoCH' });
      });
    }

    const liveRefPrice = candles[candles.length - 1].close;

    // ORDER BLOCKS - Solid thick lines, starting at ob.startTime (prioritize closest active OBs to current price)
    if (activeToggles.ob) {
      const sortedObs = [...obs]
        .sort((a, b) => Math.abs((a.top + a.bottom) / 2 - liveRefPrice) - Math.abs((b.top + b.bottom) / 2 - liveRefPrice))
        .slice(0, 6);
      for (const ob of sortedObs) {
        const isBull = ob.type === 'ob_bullish';
        const color = isBull ? '#00e676' : '#ff1744';
        const topLine = drawBoundedLine(ob.startTime, lastCandleTime, ob.top, color, 3, 0, isBull ? 'OB Bull' : 'OB Bear');
        const bottomLine = drawBoundedLine(ob.startTime, lastCandleTime, ob.bottom, color, 3, 0, '', false);
        if (topLine) drawnObjects.obs.push(topLine);
        if (bottomLine) drawnObjects.obs.push(bottomLine);
      }
    }

    // FVGs - Dashed lines, starting at fvg.endTime (prioritize closest active FVGs to current price)
    if (activeToggles.fvg) {
      const sortedFvgs = [...fvgs]
        .sort((a, b) => Math.abs((a.top + a.bottom) / 2 - liveRefPrice) - Math.abs((b.top + b.bottom) / 2 - liveRefPrice))
        .slice(0, 6);
      for (const fvg of sortedFvgs) {
        const isBull = fvg.type === 'fvg_bullish';
        const color = isBull ? '#ce93d8' : '#ffb74d';
        const start = fvg.endTime || fvg.startTime;
        const topLine = drawBoundedLine(start, lastCandleTime, fvg.top, color, 2, 2, isBull ? 'FVG Bull' : 'FVG Bear');
        const bottomLine = drawBoundedLine(start, lastCandleTime, fvg.bottom, color, 2, 2, '', false);
        if (topLine) drawnObjects.fvgs.push(topLine);
        if (bottomLine) drawnObjects.fvgs.push(bottomLine);
      }
    }

    // LIQUIDITY - Dotted yellow lines, starting at liq.time (prioritize closest unswept pools to current price)
    if (activeToggles.liq) {
      const sortedLiq = [...liquidity]
        .sort((a, b) => Math.abs(a.price - liveRefPrice) - Math.abs(b.price - liveRefPrice))
        .slice(0, 6);
      for (const liq of sortedLiq) {
        const isHigh = liq.type.includes('high');
        const line = drawBoundedLine(liq.time, lastCandleTime, liq.price, '#ffd600', 2, 3, isHigh ? 'LIQ High' : 'LIQ Low');
        if (line) drawnObjects.liquidity.push(line);
      }
    }

    // KILLZONES - Dynamic America/New_York DST-aware schedules (matches Wall Street 09:30 NY = 11:30 CL in CLST/EST)
    if (activeToggles.kz && currentTimeframe !== '4h' && currentTimeframe !== '1d') {
      const KZ_DEFS = [
        // Asia (Cyan #00bcd4) - UTC based (Tokyo/Asian FX window does not observe US DST)
        { tz: 'UTC', startMin: 0,      endMin: 3 * 60,        label: 'Asia Open',    color: 'rgba(0,188,212,0.06)',  borderColor: 'rgba(0,188,212,0.38)',  markerColor: '#00bcd4' },
        { tz: 'UTC', startMin: 6 * 60, endMin: 8 * 60,        label: 'Asia Close',   color: 'rgba(0,188,212,0.06)',  borderColor: 'rgba(0,188,212,0.38)',  markerColor: '#00bcd4' },
        // London (Blue #2196f3) - Europe/London DST-aware (08:00-11:00 London Open, 15:00-17:00 London Close)
        { tz: 'LDN', startMin: 8 * 60, endMin: 11 * 60,       label: 'London Open',  color: 'rgba(33,150,243,0.06)', borderColor: 'rgba(33,150,243,0.38)', markerColor: '#2196f3' },
        { tz: 'LDN', startMin: 15 * 60, endMin: 17 * 60,      label: 'London Close', color: 'rgba(33,150,243,0.06)', borderColor: 'rgba(33,150,243,0.38)', markerColor: '#2196f3' },
        // New York (Orange #ff9800) - America/New_York DST-aware (09:30-12:00 NY Open = 11:30-14:00 CL in summer CLST/EST; 15:00-16:00 NY Close)
        { tz: 'NY',  startMin: 9 * 60 + 30, endMin: 12 * 60,  label: 'NY Open',      color: 'rgba(255,152,0,0.06)',  borderColor: 'rgba(255,152,0,0.38)',  markerColor: '#ff9800' },
        { tz: 'NY',  startMin: 15 * 60,     endMin: 16 * 60,  label: 'NY Close',     color: 'rgba(255,152,0,0.06)',  borderColor: 'rgba(255,152,0,0.38)',  markerColor: '#ff9800' }
      ];

      const kzNyFmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      });
      const kzLdnFmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/London',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      });
      const kzClFmt = new Intl.DateTimeFormat('es-CL', {
        timeZone: 'America/Santiago',
        hour: '2-digit', minute: '2-digit', hour12: false
      });

      const extractKzMeta = (unixSec) => {
        const d = new Date(unixSec * 1000);
        const parseParts = (fmt) => {
          const map = {};
          for (const p of fmt.formatToParts(d)) {
            if (p.type !== 'literal') map[p.type] = p.value;
          }
          const h = parseInt(map.hour, 10) % 24;
          const m = parseInt(map.minute, 10);
          return { dayKey: `${map.year}-${map.month}-${map.day}`, minOfDay: h * 60 + m };
        };
        const ny = parseParts(kzNyFmt);
        const ldn = parseParts(kzLdnFmt);
        const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes();
        const utcDayKey = d.toISOString().slice(0, 10);
        return {
          NY: ny,
          LDN: ldn,
          UTC: { dayKey: utcDayKey, minOfDay: utcMin },
          clTime: kzClFmt.format(d)
        };
      };

      const kzScanStart = Math.max(0, candles.length - 240);
      const candleKzMeta = new Array(candles.length);
      for (let i = kzScanStart; i < candles.length; i++) {
        candleKzMeta[i] = extractKzMeta(candles[i].time);
      }

      const kzWindows = [];

      for (let i = kzScanStart; i < candles.length - 1; i++) {
        const c = candles[i];
        const meta = candleKzMeta[i];

        for (const kzDef of KZ_DEFS) {
          const z = meta[kzDef.tz];
          if (z.minOfDay >= kzDef.startMin && z.minOfDay < kzDef.endMin) {
            const existing = kzWindows.find(w => w.label === kzDef.label && w.dayKey === z.dayKey);
            if (!existing) {
              // Skip partial mid-window cutoffs at the very beginning of the scan buffer
              if (i === kzScanStart && i > 0) {
                const prevMeta = extractKzMeta(candles[i - 1].time);
                const prevZ = prevMeta[kzDef.tz];
                if (prevZ.dayKey === z.dayKey && prevZ.minOfDay >= kzDef.startMin && prevZ.minOfDay < kzDef.endMin) {
                  continue;
                }
              }
              let startTime = c.time;
              let endTime   = c.time;
              for (let j = i; j < candles.length; j++) {
                const z2 = candleKzMeta[j][kzDef.tz];
                if (z2.dayKey !== z.dayKey) break;
                if (z2.minOfDay < kzDef.startMin || z2.minOfDay >= kzDef.endMin) break;
                endTime = candles[j].time;
              }
              if (endTime >= startTime) {
                kzWindows.push({ ...kzDef, dayKey: z.dayKey, startTime, endTime, clStartLabel: meta.clTime });
              }
            }
          }
        }
      }

      const priceRange = candles.slice(-150);
      const pHigh = Math.max(...priceRange.map(c => c.high));
      const pLow  = Math.min(...priceRange.map(c => c.low));
      const pad   = (pHigh - pLow) * 0.05;

      for (const w of kzWindows.slice(-18)) {
        if (w.endTime > w.startTime) {
          const kzSeries = chart.addLineSeries({
            color: w.borderColor,
            lineWidth: 1,
            lineStyle: 2,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            autoscaleInfoProvider: () => null
          });
          kzSeries.setData([
            { time: w.startTime, value: pHigh + pad },
            { time: w.endTime,   value: pHigh + pad }
          ]);
          drawnObjects.kz.push(kzSeries);

          const kzSeriesBot = chart.addLineSeries({
            color: w.borderColor,
            lineWidth: 1,
            lineStyle: 2,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            autoscaleInfoProvider: () => null
          });
          kzSeriesBot.setData([
            { time: w.startTime, value: pLow - pad },
            { time: w.endTime,   value: pLow - pad }
          ]);
          drawnObjects.kz.push(kzSeriesBot);
        }

        smcMarkers.push({
          time: w.startTime,
          position: 'aboveBar',
          color: w.markerColor,
          shape: 'square',
          text: `⏰ ${w.label} (${w.clStartLabel} CL)`
        });
      }
    }

    // PREMIUM / DISCOUNT - Subtle zone markers (only drawn when Zonas P/D layer is enabled)
    if (activeToggles.pd && pd) {
      drawnObjects.pd.push(candleSeries.createPriceLine({ price: pd.equilibrium, color: '#90a4ae', lineWidth: 2, lineStyle: 4, axisLabelVisible: true, title: '═══ EQUILIBRIO ═══' }));
      drawnObjects.pd.push(candleSeries.createPriceLine({ price: pd.rangeHigh, color: '#ef5350', lineWidth: 1, lineStyle: 3, axisLabelVisible: true, title: '▲ PREMIUM' }));
      drawnObjects.pd.push(candleSeries.createPriceLine({ price: pd.rangeLow, color: '#26a69a', lineWidth: 1, lineStyle: 3, axisLabelVisible: true, title: '▼ DISCOUNT' }));
    }

    // CHART SIGNALS OVERLAY ("Señales Gráfico"):
    // Draws active tracked signals from SignalTracker (plus any live SMC setups & recent history on this timeframe)
    // with entry arrows + bounded Entry / SL / TP lines so toggling "Señales Gráfico" gives immediate visual feedback!
    if (activeToggles.smcMarkers) {
      const trackedActive = (typeof SignalTracker !== 'undefined' && SignalTracker.getActive)
        ? SignalTracker.getActive().filter(s => activeToggles.engineSmc || (s.strategy || 'SMC').toUpperCase() !== 'SMC')
        : [];
      const trackedRecent = (typeof SignalTracker !== 'undefined' && SignalTracker.getHistory)
        ? SignalTracker.getHistory(6).filter(s =>
            !s.isDemo &&
            (s.timeframe === currentTimeframe || (s.strategy || '').toUpperCase() === 'ORB') &&
            (s.closedAt && Date.now() - s.closedAt < 3 * 60 * 60 * 1000)
          )
        : [];

      const displaySigs = [];
      const seenSigKeys = new Set();
      const addCandidateSig = (sig, isHistorical = false) => {
        if (!sig || !sig.entry) return;
        const strat = (sig.strategy || 'SMC').toUpperCase();
        if (strat === 'SMC' && !activeToggles.engineSmc) return;
        if (strat === 'ORB' && !activeToggles.engineOrb) return;
        const effEntry = Number(sig.refined && sig.refined.entry ? sig.refined.entry : sig.entry);
        const key = `${strat}:${sig.type}:${Math.round(effEntry)}`;
        if (seenSigKeys.has(key)) return;
        seenSigKeys.add(key);
        displaySigs.push({ sig, effEntry, strat, isHistorical });
      };

      for (const s of trackedActive) addCandidateSig(s, false);
      if (activeToggles.engineSmc) {
        for (const s of (signals || []).slice(-3)) addCandidateSig(s, false);
      }
      if (displaySigs.length === 0) {
        for (const s of trackedRecent.slice(0, 2)) addCandidateSig(s, true);
      }

      for (const { sig: s, effEntry, strat, isHistorical } of displaySigs.slice(0, 4)) {
        const isLong = s.type === 'long';
        const rawTime = s.time || Math.floor((s.createdAt || Date.now()) / 1000);
        const snappedTime = (typeof ORB !== 'undefined' && ORB.snapTimeToCandles)
          ? (ORB.snapTimeToCandles(rawTime, candles, 86400 * 3) || lastCandleTime)
          : lastCandleTime;
        const statusSuffix = isHistorical
          ? (s.status === 'hit_tp' ? ' (TP ✓)' : s.status === 'hit_sl' ? ' (SL ✗)' : ' (Hist)')
          : '';

        smcMarkers.push({
          time: snappedTime,
          position: isLong ? 'belowBar' : 'aboveBar',
          color: isHistorical ? (s.status === 'hit_tp' ? '#00e676' : '#ffd740') : (isLong ? '#00e676' : '#ff1744'),
          shape: isLong ? 'arrowUp' : 'arrowDown',
          text: `${isLong ? '▲' : '▼'} ${strat} ${isLong ? 'LONG' : 'SHORT'}${statusSuffix}`
        });

        if (!isHistorical) {
          const lineStart = snappedTime < lastCandleTime
            ? snappedTime
            : candles[Math.max(0, candles.length - 12)].time;
          if (lineStart < lastCandleTime) {
            const eLine = drawBoundedLine(lineStart, lastCandleTime, effEntry, '#58a6ff', 2, 0, `🎯 ${strat} Entrada`, true);
            if (eLine) drawnObjects.smcSignals.push(eLine);
            if (s.sl) {
              const slLine = drawBoundedLine(lineStart, lastCandleTime, Number(s.sl), '#ff1744', 1, 2, `✗ ${strat} SL`, true);
              if (slLine) drawnObjects.smcSignals.push(slLine);
            }
            if (s.tp) {
              const tpLine = drawBoundedLine(lineStart, lastCandleTime, Number(s.tp), '#00e676', 1, 2, `✓ ${strat} TP`, true);
              if (tpLine) drawnObjects.smcSignals.push(tpLine);
            }
          } else {
            drawnObjects.smcSignals.push(candleSeries.createPriceLine({ price: effEntry, color: '#58a6ff', lineWidth: 2, lineStyle: 0, axisLabelVisible: true, title: `🎯 ${strat} Entrada` }));
            if (s.sl) drawnObjects.smcSignals.push(candleSeries.createPriceLine({ price: Number(s.sl), color: '#ff1744', lineWidth: 1, lineStyle: 3, axisLabelVisible: true, title: `✗ ${strat} SL` }));
            if (s.tp) drawnObjects.smcSignals.push(candleSeries.createPriceLine({ price: Number(s.tp), color: '#00e676', lineWidth: 1, lineStyle: 3, axisLabelVisible: true, title: `✓ ${strat} TP` }));
          }
        }
      }
    }

    // =========================================================================
    // ORB VISUAL DETECTION LAYER (Decoupled from SMC/ICT & Signal Filters)
    // Drawn on intraday/1h timeframes (1m, 5m, 15m, 1h) without clutter
    // =========================================================================
    if (orbResult && orbResult.sessions && orbResult.sessions.length > 0 && currentTimeframe !== '4h' && currentTimeframe !== '1d') {
      const maxDays = currentTimeframe === '1m' ? 2 : currentTimeframe === '5m' ? 4 : 7;
      const visibleSessions = orbResult.sessions.slice(-maxDays);

      visibleSessions.forEach((sess, idx) => {
        const isLatestDay = idx === visibleSessions.length - 1;
        const startSnap = ORB.snapTimeToCandles(sess.openTime, candles, 3600);
        const rawEnd = Math.min(sess.visualEndTime, lastCandleTime);
        const endSnap = ORB.snapTimeToCandles(rawEnd, candles, 3600);

        if (!startSnap) return;

        // 1. ORB High & ORB Low Range Lines
        if (activeToggles.orbRange) {
          if (endSnap && endSnap > startSnap) {
            const highTitle = isLatestDay ? `ORB High (${sess.shortDate})` : '';
            const lowTitle = isLatestDay ? `ORB Low (${sess.shortDate})` : '';
            const lineStyle = isLatestDay ? 0 : 2; // Solid for active day, dashed for historical days
            const lineWidth = isLatestDay ? 2 : 1;

            const hLine = drawBoundedLine(startSnap, endSnap, sess.orbHigh, '#00e5ff', lineWidth, lineStyle, highTitle, isLatestDay);
            const lLine = drawBoundedLine(startSnap, endSnap, sess.orbLow, '#ff4081', lineWidth, lineStyle, lowTitle, isLatestDay);
            if (hLine) drawnObjects.orbRanges.push(hLine);
            if (lLine) drawnObjects.orbRanges.push(lLine);

            if (isLatestDay) {
              const midLine = drawBoundedLine(startSnap, endSnap, sess.orbMid, 'rgba(0, 229, 255, 0.35)', 1, 3, 'ORB 50%', false);
              if (midLine) drawnObjects.orbRanges.push(midLine);
            }
          } else if (isLatestDay) {
            // Opening 15m bar just started and is currently the very last bar on the chart
            drawnObjects.orbRanges.push(candleSeries.createPriceLine({
              price: sess.orbHigh, color: '#00e5ff', lineWidth: 2, lineStyle: 2, axisLabelVisible: true, title: '⏳ ORB High (15m)'
            }));
            drawnObjects.orbRanges.push(candleSeries.createPriceLine({
              price: sess.orbLow, color: '#ff4081', lineWidth: 2, lineStyle: 2, axisLabelVisible: true, title: '⏳ ORB Low (15m)'
            }));
          }

          // Compact opening bell marker on the last 3 sessions (shows Chile time e.g. 11:30 CL)
          if (idx >= visibleSessions.length - 3) {
            orbMarkers.push({
              time: startSnap,
              position: 'aboveBar',
              color: '#00e5ff',
              shape: 'square',
              text: `🌅 ORB ${sess.clLabel || '11:30 CL'} (${sess.shortDate})`
            });
          }
        }

        // 2. ORB 5m Confirmed Breakouts & 1m Execution Entries (Always visible for manual trader evaluation!)
        if (activeToggles.orbEvents) {
          for (const brk of sess.breakouts5m) {
            const brkSnap = ORB.snapTimeToCandles(brk.time, candles, 3600);
            if (!brkSnap) continue;
            const isLong = brk.direction === 'long';
            const p1Badge = brk.p1 ? brk.p1.shortBadge : '';
            const revTag = brk.isReversalAfterFakeout ? '🔄 ' : '';
            let brkText = `${revTag}⚡ ORB 5m ${isLong ? '↑' : '↓'} ${p1Badge}`;
            let brkColor = isLong ? '#00e5ff' : '#ff4081';
            if (brk.invalidated) {
              brkText = `✖ ORB 5m Fake`;
              brkColor = '#ffd740';
            } else if (brk.fulfilled) {
              brkText = `✅ ${revTag}ORB 5m ${isLong ? '↑' : '↓'} Cumplido`;
              brkColor = isLong ? '#00e676' : '#ff4081';
            }
            orbMarkers.push({
              time: brkSnap,
              position: isLong ? 'belowBar' : 'aboveBar',
              color: brkColor,
              shape: 'circle',
              text: brkText
            });
          }

          for (const ent of sess.entries1m) {
            const entSnap = ORB.snapTimeToCandles(ent.time, candles, 3600);
            if (!entSnap) continue;
            const isLong = ent.direction === 'long';
            const p1Badge = ent.p1 ? ent.p1.shortBadge : '';
            const revTag = ent.isReversalAfterFakeout ? '🔄 ' : '';
            let entText = `🎯 ${revTag}ORB 1m ${isLong ? 'LONG' : 'SHORT'} [${p1Badge}]`;
            let entColor = isLong ? '#18ffff' : '#ff80ab';
            let entShape = isLong ? 'arrowUp' : 'arrowDown';
            if (ent.invalidated) {
              entText = `✖ ORB 1m Fake`;
              entColor = '#ffd740';
              entShape = 'circle';
            } else if (ent.resolvedReason === 'hit_tp') {
              entText = `✅ ${revTag}ORB 1m ${isLong ? 'LONG' : 'SHORT'} (TP)`;
              entColor = '#00e676';
            } else if (ent.impulseFulfilled) {
              entText = `✅ ${revTag}ORB 1m ${isLong ? 'LONG' : 'SHORT'} [${p1Badge}]`;
            }
            orbMarkers.push({
              time: entSnap,
              position: isLong ? 'belowBar' : 'aboveBar',
              color: entColor,
              shape: entShape,
              text: entText
            });
          }
        }
      });
    }

    // Optional: Highlighted historical trade from the Statistical Evidence Lab ("Ver en gráfico")
    const labInspectMarkers = [];
    if (_inspectedLabTrade && _inspectedLabTrade.timeframe === currentTimeframe) {
      const it = _inspectedLabTrade;
      const isWin = it.result === 'win';
      labInspectMarkers.push({
        time: it.entryTime,
        position: it.type === 'long' ? 'belowBar' : 'aboveBar',
        color: '#ffd700',
        shape: it.type === 'long' ? 'arrowUp' : 'arrowDown',
        text: `🔬 CASO ${it.type.toUpperCase()} (${it.triggerLabel.split(' ')[0]})`
      });
      if (it.exitTime && it.exitTime > it.entryTime) {
        labInspectMarkers.push({
          time: it.exitTime,
          position: it.type === 'long' ? 'aboveBar' : 'belowBar',
          color: isWin ? '#00e676' : '#ff5252',
          shape: 'circle',
          text: `${isWin ? '✅ TP' : '❌ SL'} (${it.rMultiple >= 0 ? '+' : ''}${it.rMultiple}R)`
        });
        const eLine = drawBoundedLine(it.entryTime, it.exitTime, it.entry, '#ffd700', 2, 0, '🔬 Entrada Caso', false);
        const tpLine = drawBoundedLine(it.entryTime, it.exitTime, it.tp, '#00e676', 2, 2, '🔬 TP Caso', false);
        const slLine = drawBoundedLine(it.entryTime, it.exitTime, it.sl, '#ff5252', 2, 2, '🔬 SL Caso', false);
        if (eLine) drawnObjects.obs.push(eLine);
        if (tpLine) drawnObjects.obs.push(tpLine);
        if (slLine) drawnObjects.obs.push(slLine);
      }
    }

    markers = [...smcMarkers, ...orbMarkers, ...labInspectMarkers].sort((a, b) => a.time - b.time);
    candleSeries.setMarkers(markers.length > 0 ? markers : []);

    // Ensure active user trade lines (Entry / SL / TP) remain synced without flicker
    drawMyTrades(candles[candles.length - 1].close);
  }

  function clearDrawnObjects() {
    for (const lines of Object.values(drawnObjects)) {
      for (const l of lines) {
        try {
          if (l && typeof l.setData === 'function') {
            chart.removeSeries(l);
          } else {
            candleSeries.removePriceLine(l);
          }
        } catch (e) {
          try {
            chart.removeSeries(l);
          } catch (err) {
            try {
              candleSeries.removePriceLine(l);
            } catch (err2) {}
          }
        }
      }
    }
    drawnObjects = { obs: [], fvgs: [], liquidity: [], pd: [], bos: [], choch: [], kz: [], orbRanges: [], orbSignals: [], smcSignals: [] };
  }

  function updateORBPanel(orbResult) {
    const card = document.getElementById('orbStatusCard');
    if (!card) return;

    if (!orbResult || !orbResult.activeSession) {
      card.innerHTML = '<div class="no-signals" style="padding:6px 0;">Esperando vela de apertura de 15m (11:30 AM CL / 09:30 NY)...</div>';
      return;
    }

    const sess = orbResult.activeSession;

    // Keep Auto-DST option label synced with today's exact Chile opening hour (e.g. 11:30 CL in Chile summer)
    const autoOpt = document.getElementById('orbAutoNyOption');
    if (autoOpt && sess.clLabel && orbResult.config && orbResult.config.timezoneMode === 'auto_ny') {
      autoOpt.textContent = `${sess.clLabel} (Auto DST · ${sess.nyLabel})`;
    }
    const macro = orbResult.macroContext || {};
    const activeBrk = [...sess.breakouts5m].reverse().find(b => !b.invalidated) || sess.breakouts5m[sess.breakouts5m.length - 1] || null;
    const activeEnt = sess.entries1m.length > 0 ? sess.entries1m[sess.entries1m.length - 1] : null;

    // Step 1 status (15m)
    const step1Html = sess.isRangeClosed
      ? `<span class="orb-step-status" style="color:#00e676;">✓ Cerrado (${sess.orbSizePct}%)</span>`
      : `<span class="orb-step-status" style="color:#ffd700;">⏳ En formación</span>`;

    // Step 2 status (5m)
    let step2Html = `<span class="orb-step-status" style="color:#8b949e;">⏳ Dentro del rango</span>`;
    if (sess.choppyLocked) {
      step2Html = `<span class="orb-step-status" style="color:#ff5252;">🔒 Rango lateral (2 Fakeouts · Cerrado hoy)</span>`;
    } else if (activeBrk && !activeBrk.invalidated) {
      const dirTxt = activeBrk.direction === 'long' ? '↑ Sobre ORB H' : '↓ Bajo ORB L';
      const revPrefix = activeBrk.isReversalAfterFakeout ? '🔄 Reversión ' : '';
      const col = activeBrk.fulfilled ? '#00e676' : (activeBrk.direction === 'long' ? '#00e5ff' : '#ff4081');
      const doneSuffix = activeBrk.fulfilled ? ' · Ciclo Cumplido' : '';
      step2Html = `<span class="orb-step-status" style="color:${col};">${activeBrk.fulfilled ? '✅' : '✓'} ${revPrefix}${dirTxt} (${fp(activeBrk.closePrice)})${doneSuffix}</span>`;
    } else if (activeBrk && activeBrk.invalidated) {
      const oppSide = activeBrk.direction === 'long' ? 'ORB Low ↓' : 'ORB High ↑';
      step2Html = `<span class="orb-step-status" style="color:#ffd740;">✖ Fakeout (Habilitada reversión en ${oppSide})</span>`;
    } else if (sess.unconfirmedTouches && sess.unconfirmedTouches.length > 0) {
      const lastTouch = sess.unconfirmedTouches[sess.unconfirmedTouches.length - 1];
      step2Html = `<span class="orb-step-status" style="color:#d29922;">⚠ Toque sin cierre (${lastTouch.direction === 'long' ? 'ORB H' : 'ORB L'})</span>`;
    }

    // Step 3 status (1m) — strictly sequential: only show active 1m trigger when Step 2 (5m) is currently valid!
    let step3Html = `<span class="orb-step-status" style="color:#8b949e;">⏳ Esperando confirmación 5m</span>`;
    if (sess.choppyLocked) {
      step3Html = `<span class="orb-step-status" style="color:#6e7681;opacity:0.85;">🔒 ORB bloqueado por chop (Usar SMC)</span>`;
    } else if (activeBrk && activeBrk.invalidated) {
      step3Html = `<span class="orb-step-status" style="color:#6e7681;opacity:0.8;">⏸ Esperando ruptura de reversión 5m</span>`;
    } else if (activeBrk && !activeBrk.invalidated) {
      const matchingEnt = [...sess.entries1m].reverse().find(e => e.breakout5mTime === activeBrk.time && e.direction === activeBrk.direction);
      if (matchingEnt) {
        const modeTxt = matchingEnt.triggerMode === 'retest_1m' ? 'Retest' : 'Cont.';
        const col = matchingEnt.resolvedReason === 'hit_tp' || matchingEnt.impulseFulfilled
          ? '#00e676'
          : (matchingEnt.direction === 'long' ? '#00e676' : '#ff7b72');
        const stateIcon = matchingEnt.resolvedReason === 'hit_tp' || matchingEnt.impulseFulfilled ? '✅' : '🎯';
        const doneNote = sess.cycleCompleted ? ' · 1er Impulso Pagado' : '';
        step3Html = `<span class="orb-step-status" style="color:${col};">${stateIcon} ${matchingEnt.direction.toUpperCase()} ${modeTxt} ($${fp(matchingEnt.entry)})${doneNote}</span>`;
      } else if (sess.cycleCompleted) {
        step3Html = `<span class="orb-step-status" style="color:#00e676;">✅ Impulso ORB cumplido (Sin 2das entradas)</span>`;
      } else {
        step3Html = `<span class="orb-step-status" style="color:#58a6ff;">🔎 Buscando gatillo 1m...</span>`;
      }
    }

    // Priority 1 Context Banner — synchronized with active valid breakout (or neutral guidance if invalidated/inside range)
    let p1Class = 'partial';
    let p1Text = '';
    if (activeBrk && !activeBrk.invalidated) {
      const p1 = activeBrk.p1 || ORB.evaluatePriority1Context(activeBrk.direction, macro);
      p1Class = p1.status;
      p1Text = `<b>Prioridad 1:</b> Ruptura ${activeBrk.direction === 'long' ? 'Alcista' : 'Bajista'} <b>${p1.summary}</b>`;
    } else {
      const longP1 = ORB.evaluatePriority1Context('long', macro);
      const shortP1 = ORB.evaluatePriority1Context('short', macro);
      if (longP1.status === 'aligned') {
        p1Class = 'aligned';
        p1Text = `<b>Prioridad 1 (1.000v + Vol):</b> Flujo Alcista — Ruptura sobre ORB High irá <b>A FAVOR</b>; bajo ORB Low irá <b>EN CONTRA</b>.`;
      } else if (shortP1.status === 'aligned') {
        p1Class = 'aligned';
        p1Text = `<b>Prioridad 1 (1.000v + Vol):</b> Flujo Bajista — Ruptura bajo ORB Low irá <b>A FAVOR</b>; sobre ORB High irá <b>EN CONTRA</b>.`;
      } else {
        p1Class = 'partial';
        p1Text = `<b>Prioridad 1 (1.000v + Vol):</b> Contexto mixto (${macro.primaryTrend || 'neutral'} / vol. ${macro.volumeBias || 'neutral'}).`;
      }
    }

    // Post-ORB Breakout Candle Size Meter (5m & 1m real-time expansion/compression readout)
    let candleMeterHtml = '';
    const postStats5m = activeBrk && activeBrk.postBreakoutStats ? activeBrk.postBreakoutStats : null;
    const postStats1m = activeBrk && activeBrk.postBreakoutStats1m ? activeBrk.postBreakoutStats1m : null;
    if (activeBrk && !activeBrk.invalidated && postStats5m) {
      const reg = postStats5m.regime || 'normal';
      const icon = reg === 'strong_expansion' ? '⚡' : reg === 'healthy_pullback' ? '✓' : reg === 'weak_compression' ? '⚠️' : '📏';
      const p2ImpactTxt = postStats5m.p2Delta > 0
        ? '+1 P2 (Fuerza)'
        : postStats5m.p2Delta < 0
        ? '-1 P2 (Riesgo Fakeout)'
        : postStats5m.p3Bonus > 0
        ? '+1 P3 (Pullback Sano)'
        : 'P2 Neutro';
      const micro1mNote = postStats1m
        ? `<div style="font-size:9.5px;color:var(--text-muted);margin-top:2px;">Micro 1m (${postStats1m.candleCount}v): Prom. <b>$${fp(postStats1m.avgRange)}</b> (${postStats1m.expansionRatio}x · Cuerpo ${postStats1m.bodyEfficiency}%)</div>`
        : '';

      candleMeterHtml = `
        <div class="orb-candle-meter ${reg}">
          <div class="orb-meter-top">
            <span class="orb-meter-title">${icon} Velas Post-Ruptura (${postStats5m.candleCount}v 5m)</span>
            <span class="orb-meter-badge ${reg}">${postStats5m.label} · ${p2ImpactTxt}</span>
          </div>
          <div class="orb-meter-stats">
            <div class="orb-meter-stat">
              <span>Prom. Rango</span>
              <b>$${fp(postStats5m.avgRange)}</b>
            </div>
            <div class="orb-meter-stat">
              <span>vs Previo (20v)</span>
              <b style="color:${postStats5m.expansionRatio >= 1.2 ? '#00e5ff' : postStats5m.expansionRatio < 0.75 ? '#ffd740' : 'var(--text-primary)'};">${postStats5m.expansionRatio}x ATR</b>
            </div>
            <div class="orb-meter-stat">
              <span>Cuerpo Real</span>
              <b>$${fp(postStats5m.avgBody)} (${postStats5m.bodyEfficiency}%)</b>
            </div>
          </div>
          ${micro1mNote}
        </div>
      `;
    }

    card.innerHTML = `
      <div class="orb-header-row">
        <span class="orb-date-badge">${sess.dayKey} ${sess.isWeekend ? '· 24/7' : '· NY'}</span>
        <span style="color:var(--text-primary);font-size:10.5px;font-weight:600;">${sess.clLabel} · <span style="color:var(--text-muted);font-weight:400;">${sess.nyLabel}</span></span>
      </div>
      <div class="orb-levels-grid">
        <div class="orb-level-box">
          <span class="orb-level-label">ORB High</span>
          <span class="orb-level-val" style="color:#00e5ff;">$${fp(sess.orbHigh)}</span>
        </div>
        <div class="orb-level-box">
          <span class="orb-level-label">ORB Low</span>
          <span class="orb-level-val" style="color:#ff4081;">$${fp(sess.orbLow)}</span>
        </div>
        <div class="orb-level-box">
          <span class="orb-level-label">Amplitud</span>
          <span class="orb-level-val" style="color:#e6edf3;">$${fp(sess.orbSize)}</span>
        </div>
      </div>
      <div class="orb-steps-list">
        <div class="orb-step-item"><span>1. Rango 15m (Apertura):</span>${step1Html}</div>
        <div class="orb-step-item"><span>2. Confirmación 5m:</span>${step2Html}</div>
        <div class="orb-step-item"><span>3. Ejecución 1m:</span>${step3Html}</div>
      </div>
      ${candleMeterHtml}
      <div class="orb-p1-banner ${p1Class}">${p1Text}</div>
    `;
  }

  function updatePanel(structure, obs, fvgs, liquidity, pd, signals, volume, session, htfTrend, ictData, orbResult) {
    // Update ORB live status panel
    updateORBPanel(orbResult || _latestOrbResult);

    // MTF
    for (const tf of TIMEFRAMES) {
      const el = document.getElementById(`mtf-${tf}`);
      if (el && candleData[tf] && candleData[tf].length > 50) {
        const s = (tf === currentTimeframe && structure) ? structure : SMC.analyzeStructure(candleData[tf], tf);
        el.textContent = s.trend === 'bullish' ? '↑' : s.trend === 'bearish' ? '↓' : '→';
        el.className = `mtf-trend ${s.trend}`;
        const item = el.closest('.mtf-item');
        if (item) {
          item.classList.toggle('current', tf === currentTimeframe);
          const swingLbl = s.currentTrend === 'bullish' ? 'Alcista' : s.currentTrend === 'bearish' ? 'Bajista' : 'Neutral';
          const macroLbl = s.macroTrend === 'bullish' ? 'Alcista' : s.macroTrend === 'bearish' ? 'Bajista' : 'Neutral';
          item.title = `${tf.toUpperCase()} — Estructura actual: ${swingLbl} · Contexto 1.000v: ${macroLbl}`;
        }
      }
    }

    // Volume
    if (volume) {
      const relEl = document.getElementById('volRelative');
      relEl.textContent = `${volume.relativeVolume}x (${volume.label})`;
      relEl.className = `vol-value ${volume.isHighVolume ? 'high' : 'low'}`;
      document.getElementById('volTrend').textContent = volume.volumeTrend === 'increasing' ? '↑ Creciente' : volume.volumeTrend === 'decreasing' ? '↓ Decreciente' : '→ Estable';
      document.getElementById('pressureBuy').style.width = `${volume.pressure.buyPercent}%`;
      document.getElementById('pressureSell').style.width = `${volume.pressure.sellPercent}%`;
      document.getElementById('buyPercent').textContent = `${volume.pressure.buyPercent}%`;
      document.getElementById('sellPercent').textContent = `${volume.pressure.sellPercent}%`;
      const barDiagEl = document.getElementById('volBarDiagnosis');
      if (barDiagEl && volume.barDynamics) {
        barDiagEl.textContent = volume.barDynamics.liveSummary;
        const tone = volume.barDynamics.liveTone || 'neutral';
        barDiagEl.className = `vol-bar-diagnosis-pill ${tone !== 'neutral' ? tone : ''}`.trim();
      }
    }

    // Session - use ICT killzone
    if (session) {
      const ictKZ = SMC.getICTKillzone();
      document.getElementById('sessionLabel').textContent = session.sessionLabel;
      document.getElementById('sessionDot').className = `session-dot ${ictKZ.isActive ? 'active' : ''}`;
      document.getElementById('killzoneLabel').textContent = ictKZ.isActive ? ictKZ.killzone : 'Sin Killzone';
      document.getElementById('killzoneBadge').className = `killzone-badge ${ictKZ.isActive ? 'active' : ''}`;
      document.getElementById('ctxSession').textContent = session.sessionLabel;
      document.getElementById('ctxKillzone').textContent = ictKZ.isActive ? ictKZ.killzone : (ictData && ictData.killzoneStatus ? ictData.killzoneStatus : 'Ninguna');
      document.getElementById('ctxKillzone').style.color = ictKZ.isActive ? '#d29922' : '#484f58';
    }

    // P/D
    if (pd) {
      const el = document.getElementById('pdZone');
      el.textContent = pd.position === 'premium' ? '⬆ Premium' : pd.position === 'discount' ? '⬇ Descuento' : '↔ Equilibrio';
      el.style.color = pd.position === 'premium' ? '#ef5350' : pd.position === 'discount' ? '#26a69a' : '#787b86';
    }

    // Counts
    document.getElementById('obCount').textContent = obs.length;
    document.getElementById('fvgCount').textContent = fvgs.length;
    document.getElementById('liqCount').textContent = liquidity.length;
    document.getElementById('bosCount').textContent = (structure.bos || []).length + (structure.choch || []).length;

    // Multi-Year Macro Memory Status
    const macroHistEl = document.getElementById('ctxMacroHistory');
    if (macroHistEl) {
      const tfBars = (candleData[currentTimeframe] || []).length;
      const mm = htfAnalysis && htfAnalysis.macroMap;
      if (mm && mm.counts) {
        const yrs = mm.counts.d1 > 0 ? (mm.counts.d1 / 365).toFixed(1) : '2.7';
        macroHistEl.textContent = `${tfBars}v (${currentTimeframe}) · 1W/1D ${yrs} años (${mm.zones.length} zonas)`;
      } else {
        macroHistEl.textContent = `${tfBars} velas en ${currentTimeframe}`;
      }
    }

    // Feed the SMC + ORB Diagnostic Ticker with fresh market data
    updateTickerState(structure, obs, fvgs, liquidity, pd, signals, volume, session, htfTrend, ictData, orbResult || _latestOrbResult);
    rotateTicker();
  }

  /**
   * Normalizes and extracts clean line-by-line P1, P2, P3 confluences from any signal
   * (supports both structured priorityBreakdown.items and legacy cached localStorage signals).
   */
  function extractOrderedSignalConfluences(s) {
    const pb = s.priorityBreakdown || {};
    const p1Status = pb.p1 && pb.p1.status ? pb.p1.status : 'aligned';
    const stripTag = (txt) => String(txt || '')
      .replace(/^(\s*⚠️\s*)?\[(P1|P2|P3)[^\]]*\]\s*/i, '$1')
      .replace(/^\[Filtro\s+P[123]\s+Activo\]\s*/i, '✓ Filtro Lab: ')
      .trim();

    let p1Lines = Array.isArray(pb.p1 && pb.p1.items) && pb.p1.items.length > 0
      ? pb.p1.items.map(stripTag).filter(Boolean)
      : [];
    let p2Lines = Array.isArray(pb.p2 && pb.p2.items) && pb.p2.items.length > 0
      ? pb.p2.items.map(stripTag).filter(Boolean)
      : [];
    let p3Lines = Array.isArray(pb.p3 && pb.p3.items) && pb.p3.items.length > 0
      ? pb.p3.items.map(stripTag).filter(Boolean)
      : [];

    // Fallback parsing if signal came from older cached storage without structured items
    const rawConf = Array.isArray(s.confluences) ? s.confluences : [];
    if (p1Lines.length === 0) {
      for (const c of rawConf) {
        if (/\[P1/i.test(c) || /^Tendencia\s/i.test(c) || /^Vol(\.|umen)\s(Comprador|Vendedor)/i.test(c)) {
          const cl = stripTag(c);
          if (cl && !p1Lines.includes(cl)) p1Lines.push(cl);
        }
      }
      if (p1Lines.length === 0 && pb.p1 && pb.p1.summary) {
        p1Lines = pb.p1.summary.split(/\s*\+\s*|\s*·\s*/).map(x => x.trim()).filter(Boolean);
      }
    }

    if (p2Lines.length === 0) {
      if (pb.p2 && pb.p2.label) {
        p2Lines.push(...pb.p2.label.split(/\s*·\s*/).map(x => x.trim()).filter(Boolean));
      }
      for (const c of rawConf) {
        if (/\[P2/i.test(c) || (!/\[P1|\[P3/i.test(c) && !/^Tendencia\s|^Vol(\.|umen)\s(Comprador|Vendedor)/i.test(c))) {
          const cl = stripTag(c);
          if (cl && !p2Lines.includes(cl) && !p3Lines.includes(cl) && !p1Lines.includes(cl)) {
            p2Lines.push(cl);
          }
        }
      }
      if (p2Lines.length === 0) {
        p2Lines.push(s.strategy === 'ORB' ? 'Ruptura ORB 5m + Gatillo 1m confirmado' : 'Gatillo Institucional SMC / ICT');
      }
    }

    if (p3Lines.length === 0) {
      for (const c of rawConf) {
        if (/\[P3/i.test(c)) {
          const cl = stripTag(c);
          if (cl && !p3Lines.includes(cl)) p3Lines.push(cl);
        }
      }
    }

    // Add LTF Refined Entry confirmation as a P2 line if present
    if (s.refined && s.refined.confirmation) {
      const refLine = `Refinamiento LTF: ${s.refined.confirmation.type.toUpperCase()} confirmado (SL -${s.refined.improvement.slReductionPercent}%)`;
      if (!p2Lines.includes(refLine)) p2Lines.push(refLine);
    }

    const dedupArr = (arr) => [...new Set(arr.filter(Boolean))];
    p1Lines = dedupArr(p1Lines);
    p2Lines = dedupArr(p2Lines);
    p3Lines = dedupArr(p3Lines);

    return {
      p1Status,
      p1Weight: pb.p1 && typeof pb.p1.weight === 'number' ? pb.p1.weight : (p1Status === 'aligned' ? 100 : p1Status === 'partial' ? 50 : 0),
      p2Score: pb.p2 && typeof pb.p2.score === 'number' ? pb.p2.score : 3,
      p3Score: pb.p3 && typeof pb.p3.score === 'number' ? pb.p3.score : p3Lines.length,
      p1Lines,
      p2Lines,
      p3Lines,
      totalLines: p1Lines.length + p2Lines.length + p3Lines.length
    };
  }

  function renderPriorityStackHtml(s) {
    const info = extractOrderedSignalConfluences(s);
    const p1StatusLabel = info.p1Status === 'aligned'
      ? 'A FAVOR'
      : info.p1Status === 'partial'
      ? 'MIXTO'
      : 'CONTRA';

    const renderLine = (tierClass, tierCode, text) => {
      const isWarn = text.includes('⚠️') || text.toLowerCase().includes('compresión') || text.toLowerCase().includes('contra');
      const bullet = isWarn ? '⚠' : '✓';
      return `
        <div class="conf-line-item ${isWarn ? 'is-warn' : ''}">
          <span class="conf-tier-pill ${tierClass}">${tierCode}</span>
          <span class="conf-line-bullet">${bullet}</span>
          <span class="conf-line-text">${text.replace(/^✓\s*|^⚠(️)?\s*/, '')}</span>
        </div>
      `;
    };

    const p1Html = info.p1Lines.map(line => renderLine(`p1-${info.p1Status}`, 'P1', line)).join('');
    const p2Html = info.p2Lines.map(line => renderLine('p2', 'P2', line)).join('');
    const p3Html = info.p3Lines.length > 0
      ? info.p3Lines.map(line => renderLine('p3', 'P3', line)).join('')
      : `
        <div class="conf-line-item is-empty">
          <span class="conf-tier-pill p3">P3</span>
          <span class="conf-line-bullet">·</span>
          <span class="conf-line-text">Sin confluencias secundarias adicionales</span>
        </div>
      `;

    return `
      <div class="ordered-confluences-box">
        <div class="ordered-conf-header">
          <span class="ordered-conf-title">📋 Confluencias por Prioridad (${info.totalLines})</span>
          <span class="ordered-conf-rank" title="Puntaje Jerárquico: P1 (${info.p1Weight}) + P2 (${info.p2Score}×10) + P3 (${info.p3Score})">Score ${s.rankScore || (info.p1Weight + info.p2Score * 10 + info.p3Score)}</span>
        </div>

        <div class="conf-tier-section tier-p1">
          <div class="conf-tier-heading">
            <span class="conf-tier-label">Prioridad 1 · Contexto Macro (Obligatoria)</span>
            <span class="conf-tier-meta p1-${info.p1Status}">${p1StatusLabel}</span>
          </div>
          <div class="conf-lines-list">${p1Html}</div>
        </div>

        <div class="conf-tier-section tier-p2">
          <div class="conf-tier-heading">
            <span class="conf-tier-label">Prioridad 2 · Gatillo &amp; Fuerza de Ruptura</span>
            <span class="conf-tier-meta p2">${info.p2Score}/4 pts</span>
          </div>
          <div class="conf-lines-list">${p2Html}</div>
        </div>

        <div class="conf-tier-section tier-p3">
          <div class="conf-tier-heading">
            <span class="conf-tier-label">Prioridad 3 · Confirmaciones Extra</span>
            <span class="conf-tier-meta p3">+${info.p3Score} pts</span>
          </div>
          <div class="conf-lines-list">${p3Html}</div>
        </div>
      </div>
    `;
  }

  let _lastSignalsRenderSignature = '';
  let _lastOpenTradesSignature = '';
  let _lastClosedTradesSignature = '';
  let _activeAssetMode = 'BTC'; // 'BTC' | 'VOO'

  function computeSignalProgress(s, currentBtcPrice) {
    let progressPct = 50;
    let isMovingToTP = true;
    if (currentBtcPrice > 0) {
      if (s.type === 'long') {
        if (currentBtcPrice >= s.entry) {
          const totalDist = s.tp - s.entry;
          progressPct = totalDist > 0 ? Math.min(100, Math.max(10, ((currentBtcPrice - s.entry) / totalDist) * 100)) : 50;
          isMovingToTP = true;
        } else {
          const totalDist = s.entry - s.sl;
          progressPct = totalDist > 0 ? Math.min(100, Math.max(10, ((s.entry - currentBtcPrice) / totalDist) * 100)) : 50;
          isMovingToTP = false;
        }
      } else {
        if (currentBtcPrice <= s.entry) {
          const totalDist = s.entry - s.tp;
          progressPct = totalDist > 0 ? Math.min(100, Math.max(10, ((s.entry - currentBtcPrice) / totalDist) * 100)) : 50;
          isMovingToTP = true;
        } else {
          const totalDist = s.sl - s.entry;
          progressPct = totalDist > 0 ? Math.min(100, Math.max(10, ((currentBtcPrice - s.entry) / totalDist) * 100)) : 50;
          isMovingToTP = false;
        }
      }
    }
    return { progressPct, isMovingToTP };
  }

  function renderTracker(opts = {}) {
    const forceFull = !!opts.forceFull;
    const myStats = MyTrades.getStats();
    document.getElementById('simWinRate').textContent = myStats.total > 0 ? myStats.winRate : 'Nuevo';
    document.getElementById('simWins').textContent = myStats.wins;
    document.getElementById('simLosses').textContent = myStats.losses;
    document.getElementById('simActive').textContent = MyTrades.getOpen().length;

    const sc = document.getElementById('signalsList');
    if (!sc) return;

    if (_activeAssetMode === 'VOO') {
      const vooSigKey = 'MODE_VOO_NOTICE';
      if (_lastSignalsRenderSignature !== vooSigKey) {
        _lastSignalsRenderSignature = vooSigKey;
        sc.innerHTML = `<div class="no-signals voo-mode-notice">📊 <b>Modo visualización S&amp;P 500 (VOO ETF)</b> vía TradingView.<br><span style="color:var(--text-muted);font-size:11px;">El motor algorítmico SMC/ICT y ORB opera exclusivamente sobre <b>BTC/USDT</b>. Cambia el selector superior a BTC/USDT para ver señales en vivo.</span></div>`;
      }
      return;
    }

    // Filter by strategy AND confluence quality
    const allActive = [...SignalTracker.getActive()];
    let active = allActive;
    if (activeStrategyFilter && activeStrategyFilter !== 'all') {
      active = active.filter(s => (s.strategy || 'SMC').toUpperCase() === activeStrategyFilter.toUpperCase());
    }
    if (activeSignalFilter && activeSignalFilter !== 'all') {
      active = active.filter(s => (s.confidence || '').toLowerCase() === activeSignalFilter.toLowerCase());
    }

    // Strict Priority Ranking Sort: P1 > P2 > P3 (rankScore descending), then newest first
    active.sort((a, b) => {
      const rA = typeof a.rankScore === 'number' ? a.rankScore : 0;
      const rB = typeof b.rankScore === 'number' ? b.rankScore : 0;
      if (rB !== rA) return rB - rA;
      return b.createdAt - a.createdAt;
    });

    // Update Hub & Mobile Signals badge counter cleanly
    const hubSignalsBadge = document.getElementById('hubSignalsBadge');
    const mobSignalsBadge = document.getElementById('mobSignalsBadge');
    [hubSignalsBadge, mobSignalsBadge].forEach(badge => {
      if (!badge) return;
      if (allActive.length > 0) {
        badge.textContent = allActive.length;
        badge.style.display = 'inline-flex';
      } else {
        badge.style.display = 'none';
      }
    });

    const currentBtcPrice = candleData[currentTimeframe] && candleData[currentTimeframe].length > 0
      ? candleData[currentTimeframe][candleData[currentTimeframe].length - 1].close : 0;

    if (active.length === 0) {
      const emptyKey = `EMPTY_${activeStrategyFilter}_${activeSignalFilter}`;
      if (forceFull || _lastSignalsRenderSignature !== emptyKey) {
        _lastSignalsRenderSignature = emptyKey;
        if (activeStrategyFilter !== 'all' || activeSignalFilter !== 'all') {
          const stratTxt = activeStrategyFilter !== 'all' ? ` [${activeStrategyFilter}]` : '';
          const filterEsMap = { high: 'ALTA', medium: 'MEDIA', low: 'BAJA' };
          const confTxt = activeSignalFilter !== 'all' ? ` con confianza <b>${filterEsMap[activeSignalFilter] || activeSignalFilter.toUpperCase()}</b>` : '';
          sc.innerHTML = `<div class="no-signals onboarding-state">🔍 No hay señales activas${stratTxt}${confTxt} en este momento.</div>`;
        } else {
          sc.innerHTML = '<div class="no-signals onboarding-state">☕ Esperando confluencia institucional (SMC/ICT u ORB 15m▸5m▸1m) en BTC/USDT.</div>';
        }
      }
      return;
    }

    // Build structural signature: only rebuild DOM when signal IDs, rank, or entered state changes!
    const structuralSig = active.map(s => {
      const entered = MyTrades.hasEnteredSignal ? MyTrades.hasEnteredSignal(s.id) : false;
      return `${s.id}:${s.rankScore}:${s.confidence}:${entered ? 1 : 0}`;
    }).join('|');

    if (!forceFull && _lastSignalsRenderSignature === structuralSig && sc.querySelectorAll('.structured-signal-card').length === active.length) {
      // IN-PLACE FAST TICK UPDATE: updates live price, progress bar, age & feasibility without destroying buttons!
      for (const s of active) {
        const cardEl = sc.querySelector(`.structured-signal-card[data-signal-id="${s.id}"]`);
        if (!cardEl) continue;

        const age = Math.floor((Date.now() - s.createdAt) / 60000);
        const ageStr = age < 1 ? 'Ahora' : age < 60 ? `Hace ${age}m` : `Hace ${Math.floor(age / 60)}h ${age % 60}m`;
        const ageEl = cardEl.querySelector('[data-role="sig-age"]');
        if (ageEl) ageEl.textContent = `${s.timeframe} · ${ageStr}`;

        const priceEl = cardEl.querySelector('[data-role="sig-live-price"]');
        if (priceEl) priceEl.textContent = `Actual: $${fp(currentBtcPrice)}`;

        const { progressPct, isMovingToTP } = computeSignalProgress(s, currentBtcPrice);
        const fillEl = cardEl.querySelector('[data-role="sig-progress-fill"]');
        if (fillEl) {
          fillEl.style.width = `${progressPct}%`;
          fillEl.className = `trade-progress-fill ${isMovingToTP ? 'positive' : 'negative'}`;
        }

        const feasBox = cardEl.querySelector('[data-role="sig-feas-box"]');
        const feasTitle = cardEl.querySelector('[data-role="sig-feas-title"]');
        const feasSub = cardEl.querySelector('[data-role="sig-feas-sub"]');
        if (feasBox) feasBox.className = `feasibility-badge ${s.feasible ? 'feasible-yes' : 'feasible-no'}`;
        if (feasTitle) feasTitle.textContent = `${s.feasible ? '✅ ENTRAR AHORA' : '⛔ NO ENTRAR'}`;
        if (feasSub) feasSub.textContent = s.feasibleReason || 'Evaluando precio actual';
      }
      return;
    }

    _lastSignalsRenderSignature = structuralSig;

    sc.innerHTML = active.map(s => {
      const age = Math.floor((Date.now() - s.createdAt) / 60000);
      const ageStr = age < 1 ? 'Ahora' : age < 60 ? `Hace ${age}m` : `Hace ${Math.floor(age / 60)}h ${age % 60}m`;
      const feasibleClass = s.feasible ? 'feasible-yes' : 'feasible-no';
      const feasibleIcon = s.feasible ? '✅' : '⛔';
      const strat = (s.strategy || 'SMC').toUpperCase();
      const stratBadge = strat === 'ORB'
        ? '<span class="signal-strategy-badge orb">ORB 15m▸5m▸1m</span>'
        : '<span class="signal-strategy-badge smc">SMC / ICT</span>';
      const confLevel = (s.confidence || 'medium').toLowerCase();
      const confLabelEs = confLevel === 'high' ? 'ALTA' : confLevel === 'medium' ? 'MEDIA' : 'BAJA';
      const alreadyEntered = MyTrades.hasEnteredSignal ? MyTrades.hasEnteredSignal(s.id) : false;
      const { progressPct, isMovingToTP } = computeSignalProgress(s, currentBtcPrice);

      return `
        <div class="signal-card structured-signal-card ${s.type}" data-signal-id="${s.id}">
          <!-- 1. Top Header: Direction + Strategy + Confidence & Age -->
          <div class="signal-header">
            <div class="signal-header-left">
              <span class="signal-type ${s.type}">${s.type === 'long' ? '↑ LONG' : '↓ SHORT'}</span>
              ${stratBadge}
              ${s.isDemo ? '<span class="signal-demo-pill">🧪 DEMO</span>' : ''}
            </div>
            <div class="signal-header-right">
              <span class="signal-age-pill" data-role="sig-age">${s.timeframe} · ${ageStr}</span>
              <span class="signal-confidence ${confLevel}">${confLabelEs}</span>
              <button type="button" class="btn-dismiss-signal" onclick="dismissSignal('${s.id}', event)" title="Descartar esta señal">✕</button>
            </div>
          </div>

          <!-- 2. Spacious 2x2 Trade Levels Grid (No truncated prices!) -->
          <div class="signal-levels-strip grid-2x2">
            <div class="sig-lvl-cell">
              <span class="sig-lvl-label">🎯 Entrada</span>
              <span class="sig-lvl-val">$${fp(s.entry)}</span>
            </div>
            <div class="sig-lvl-cell">
              <span class="sig-lvl-label">⚖️ Ratio R:R</span>
              <span class="sig-lvl-val rr">1:${s.rr}</span>
            </div>
            <div class="sig-lvl-cell">
              <span class="sig-lvl-label">🛑 Stop Loss</span>
              <span class="sig-lvl-val sl">$${fp(s.sl)}</span>
            </div>
            <div class="sig-lvl-cell">
              <span class="sig-lvl-label">✅ Take Profit</span>
              <span class="sig-lvl-val tp">$${fp(s.tp)}</span>
            </div>
          </div>

          ${s.refined ? `
          <div class="refined-entry-badge">
            <div class="refined-header">🎯 Entrada Refinada LTF (1:${s.refined.rr})</div>
            <div class="refined-details">
              <div class="refined-detail"><span>Entrada:</span><span>$${fp(s.refined.entry)}</span></div>
              <div class="refined-detail"><span>SL:</span><span style="color:#ef5350">$${fp(s.refined.sl)}</span></div>
              <div class="refined-detail"><span>Mejora:</span><span style="color:#00e676">SL -${s.refined.improvement.slReductionPercent}%</span></div>
            </div>
          </div>` : ''}

          <!-- 3. Line-by-Line Ordered Confluences (P1 -> P2 -> P3) -->
          ${renderPriorityStackHtml(s)}

          <!-- 4. Live Price Progress Track -->
          <div class="trade-progress-container">
            <div class="trade-progress-labels">
              <span style="color:#ef5350;">🛑 $${fp(s.sl)}</span>
              <span style="color:#fff;font-weight:700;" data-role="sig-live-price">Actual: $${fp(currentBtcPrice)}</span>
              <span style="color:#00e676;">🎯 $${fp(s.tp)}</span>
            </div>
            <div class="trade-progress-track">
              <div class="trade-progress-fill ${isMovingToTP ? 'positive' : 'negative'}" data-role="sig-progress-fill" style="width: ${progressPct}%;"></div>
            </div>
          </div>

          <!-- 5. Unified Action Footer: Live Feasibility + Enter Button -->
          <div class="signal-footer-bar">
            <div class="feasibility-badge ${feasibleClass}" data-role="sig-feas-box">
              <span class="feasibility-title" data-role="sig-feas-title">${feasibleIcon} ${s.feasible ? 'ENTRAR AHORA' : 'NO ENTRAR'}</span>
              <span class="feasibility-sub" data-role="sig-feas-sub">${s.feasibleReason || 'Evaluando precio actual'}</span>
            </div>
            ${alreadyEntered
              ? `<button type="button" class="btn-entered is-entered" onclick="handleEntry('${s.id}')" title="Ya registraste una operación en esta señal">✓ Ya operada</button>`
              : `<button type="button" class="btn-entered" onclick="handleEntry('${s.id}')" title="Registrar mi entrada en esta señal">📍 Entré</button>`
            }
          </div>
        </div>`;
    }).join('');
  }

  function updatePriceDisplay(candle) {
    document.getElementById('currentPrice').textContent = fp(candle.close);
    const change = ((candle.close - candle.open) / candle.open * 100).toFixed(2);
    const el = document.getElementById('priceChange');
    el.textContent = `${change >= 0 ? '+' : ''}${change}%`;
    el.className = `price-change ${change >= 0 ? 'positive' : 'negative'}`;
  }

  function initTradingViewWidget() {
    if (tvWidget) return;
    tvWidget = new TradingView.widget({
      width: "100%",
      height: "100%",
      symbol: "AMEX:VOO",
      interval: "D",
      timezone: "Etc/UTC",
      theme: "dark",
      style: "1",
      locale: "es",
      toolbar_bg: "#131722",
      enable_publishing: false,
      hide_side_toolbar: false,
      allow_symbol_change: true,
      container_id: "tradingview_voo"
    });
  }

  function setupEventListeners() {
    document.querySelectorAll('.timeframe-selector button').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.timeframe-selector button').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentTimeframe = btn.dataset.tf;
        _inspectedLabTrade = null;
        syncInspectedCaseBannerUI();
        clearDrawnObjects();
        candleSeries.setMarkers([]);
        displayTimeframe(currentTimeframe);
        if (['5m', '15m', '1h', '4h'].includes(currentTimeframe)) {
          const sbSel = document.getElementById('btSidebarTfSelect');
          const mdSel = document.getElementById('btModalTfSelect');
          if (sbSel) sbSel.value = currentTimeframe;
          if (mdSel) mdSel.value = currentTimeframe;
          executeBacktestSuite(currentTimeframe);
        }
      });
    });

    // Asset Dropdown & Market Tabs (BTC/USDT vs VOO ETF)
    const tabBtc = document.getElementById('tab-btc');
    const tabVoo = document.getElementById('tab-voo');
    const containerBtc = document.getElementById('chartContainer');
    const containerVoo = document.getElementById('vooChartContainer');
    const assetDropdown = document.getElementById('assetDropdown');
    const assetDropdownBtn = document.getElementById('assetDropdownBtn');
    const activeAssetLabel = document.getElementById('activeAssetLabel');
    const activeAssetTag = document.getElementById('activeAssetTag');
    const activeAssetDot = document.getElementById('activeAssetDot');

    if (assetDropdown && assetDropdownBtn) {
      assetDropdownBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        assetDropdown.classList.toggle('open');
      });
      document.addEventListener('click', (e) => {
        if (!assetDropdown.contains(e.target)) {
          assetDropdown.classList.remove('open');
        }
      });
    }

    const syncAssetTrigger = (label, tag, dotClass) => {
      if (activeAssetLabel) activeAssetLabel.textContent = label;
      if (activeAssetTag) activeAssetTag.textContent = tag;
      if (activeAssetDot) activeAssetDot.className = `asset-dot ${dotClass}`;
      if (assetDropdown) assetDropdown.classList.remove('open');
    };

    if (tabBtc && tabVoo) {
      const quickLayersBar = document.getElementById('chartLayersQuickbar');
      const priceCluster = document.querySelector('.price-cluster');
      const tfSelector = document.getElementById('timeframeSelector');
      const tickerBar = document.getElementById('smcTickerBar');
      const testSigBtn = document.getElementById('testSignalPreviewBtn');

      const applyAssetViewMode = (mode) => {
        _activeAssetMode = mode;
        const isVoo = mode === 'VOO';
        if (priceCluster) priceCluster.style.display = isVoo ? 'none' : 'inline-flex';
        if (tfSelector) tfSelector.style.display = isVoo ? 'none' : '';
        if (quickLayersBar) quickLayersBar.style.display = isVoo ? 'none' : 'flex';
        syncVolumeLegendVisibility();
        if (testSigBtn) testSigBtn.style.display = isVoo ? 'none' : '';
        if (tickerBar) {
          if (isVoo) {
            tickerBar.dataset.vooPaused = '1';
            const msgEl = document.getElementById('tickerMessage');
            const lblEl = document.getElementById('tickerLabel');
            if (lblEl) lblEl.textContent = 'MODO VOO ETF';
            if (msgEl) msgEl.textContent = '📊 Visualizando S&P 500 (AMEX:VOO) vía TradingView · El motor algorítmico SMC/ICT y ORB opera exclusivamente sobre BTC/USDT.';
          } else {
            delete tickerBar.dataset.vooPaused;
            const lblEl = document.getElementById('tickerLabel');
            if (lblEl) lblEl.textContent = 'DIAGNÓSTICO';
            rotateTicker();
          }
        }
        renderTracker({ forceFull: true });
      };

      tabBtc.addEventListener('click', (e) => {
        e.stopPropagation();
        tabBtc.classList.add('active');
        tabVoo.classList.remove('active');
        containerBtc.style.display = 'block';
        containerVoo.style.display = 'none';
        syncAssetTrigger('BTC/USDT', 'SMC', 'btc');
        applyAssetViewMode('BTC');
        if (chart && containerBtc) {
          setTimeout(() => chart.applyOptions({ width: containerBtc.clientWidth, height: containerBtc.clientHeight }), 40);
        }
      });

      tabVoo.addEventListener('click', (e) => {
        e.stopPropagation();
        tabVoo.classList.add('active');
        tabBtc.classList.remove('active');
        containerBtc.style.display = 'none';
        containerVoo.style.display = 'block';
        syncAssetTrigger('VOO ETF', 'TV', 'voo');
        applyAssetViewMode('VOO');
        initTradingViewWidget();
      });
    }

    // Right Hub Tabs (Señales | Mercado | Macro | Capas) & Mobile Bottom App Nav
    const hubTabsNav = document.getElementById('hubTabsNav');
    const mobileBottomNav = document.getElementById('mobileBottomNav');
    const appContainerEl = document.getElementById('appContainer');

    const activateHubTab = (tabKey) => {
      if (hubTabsNav) {
        hubTabsNav.querySelectorAll('.hub-tab-btn').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.hubTab === tabKey);
        });
      }
      document.querySelectorAll('.hub-tab-pane').forEach(pane => {
        pane.classList.toggle('active', pane.dataset.hubPane === tabKey);
      });
      localStorage.setItem('active_hub_tab', tabKey);
    };

    if (hubTabsNav) {
      const savedHubTab = localStorage.getItem('active_hub_tab');
      if (savedHubTab && document.querySelector(`.hub-tab-pane[data-hub-pane="${savedHubTab}"]`)) {
        activateHubTab(savedHubTab);
      }
      hubTabsNav.querySelectorAll('.hub-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          activateHubTab(btn.dataset.hubTab);
          if (mobileBottomNav && window.innerWidth <= 768) {
            mobileBottomNav.querySelectorAll('.mob-nav-btn').forEach(mb => {
              mb.classList.toggle('active', mb.dataset.mobView === btn.dataset.hubTab);
            });
          }
        });
      });
    }

    // Mobile Native App View Switcher (Gráfico full-screen vs Hub Tabs)
    if (mobileBottomNav && appContainerEl) {
      const setMobileView = (viewKey) => {
        mobileBottomNav.querySelectorAll('.mob-nav-btn').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.mobView === viewKey);
        });
        if (viewKey === 'chart') {
          appContainerEl.classList.remove('mobile-hub-open');
          setTimeout(() => {
            const c = document.getElementById('chartContainer');
            if (c && chart && c.clientWidth > 0 && c.clientHeight > 0) {
              chart.applyOptions({ width: c.clientWidth, height: c.clientHeight });
            }
          }, 50);
        } else {
          appContainerEl.classList.add('mobile-hub-open');
          activateHubTab(viewKey);
          const sb = document.getElementById('panelSidebar');
          if (sb) sb.scrollTop = 0;
        }
      };

      mobileBottomNav.querySelectorAll('.mob-nav-btn').forEach(btn => {
        btn.addEventListener('click', () => setMobileView(btn.dataset.mobView));
      });

      // Clean reset if user rotates / resizes back to desktop (>768px)
      window.addEventListener('resize', () => {
        if (window.innerWidth > 768 && appContainerEl.classList.contains('mobile-hub-open')) {
          appContainerEl.classList.remove('mobile-hub-open');
          const c = document.getElementById('chartContainer');
          if (c && chart && c.clientWidth > 0 && c.clientHeight > 0) {
            chart.applyOptions({ width: c.clientWidth, height: c.clientHeight });
          }
        }
      });
    }

    const sidebarToggleBtn = document.getElementById('sidebarToggleBtn');
    const panelSidebar = document.getElementById('panelSidebar');
    if (sidebarToggleBtn && panelSidebar) {
      sidebarToggleBtn.addEventListener('click', () => {
        panelSidebar.classList.toggle('collapsed');
        sidebarToggleBtn.classList.toggle('panel-hidden', panelSidebar.classList.contains('collapsed'));
        setTimeout(() => {
          const c = document.getElementById('chartContainer');
          if (c && chart) chart.applyOptions({ width: c.clientWidth, height: c.clientHeight });
        }, 280);
      });
    }

    // Toggle checkboxes & Master Layer Controls (Clean 0-layer chart on startup)
    const LAYER_CHECKBOX_MAP = {
      bos: document.getElementById('toggle-bos'),
      choch: document.getElementById('toggle-choch'),
      ob: document.getElementById('toggle-ob'),
      fvg: document.getElementById('toggle-fvg'),
      liq: document.getElementById('toggle-liq'),
      kz: document.getElementById('toggle-kz'),
      pd: document.getElementById('toggle-pd'),
      smcMarkers: document.getElementById('toggle-smc-markers'),
      orbRange: document.getElementById('toggle-orb-range'),
      orbEvents: document.getElementById('toggle-orb-events')
    };

    const btnToggleAllLayers = document.getElementById('btnToggleAllLayers');
    const btnToggleSmcGroup = document.getElementById('btnToggleSmcGroup');
    const btnToggleOrbGroup = document.getElementById('btnToggleOrbGroup');
    const btnClearAllLayers = document.getElementById('btnClearAllLayers');
    const chartToggleAllLayersBtn = document.getElementById('chartToggleAllLayersBtn');
    const chartLayersPillIcon = document.getElementById('chartLayersPillIcon');
    const chartLayersPillText = document.getElementById('chartLayersPillText');

    const syncMasterLayerUI = () => {
      for (const [key, inputEl] of Object.entries(LAYER_CHECKBOX_MAP)) {
        if (inputEl) inputEl.checked = !!activeToggles[key];
      }
      const activeCount = ALL_VISUAL_LAYER_KEYS.filter(k => activeToggles[k]).length;
      const totalCount = ALL_VISUAL_LAYER_KEYS.length;
      const allActive = activeCount === totalCount;
      const anyActive = activeCount > 0;
      const smcActiveCount = SMC_VISUAL_LAYER_KEYS.filter(k => activeToggles[k]).length;
      const orbActiveCount = ORB_VISUAL_LAYER_KEYS.filter(k => activeToggles[k]).length;

      if (btnToggleAllLayers) {
        btnToggleAllLayers.textContent = allActive
          ? '🙈 Desactivar Todas las Capas'
          : anyActive
          ? `👁️ Activar Todas (${activeCount}/${totalCount} activas)`
          : '👁️ Activar Todas las Capas';
        btnToggleAllLayers.classList.toggle('is-active', allActive);
      }

      if (btnToggleSmcGroup) {
        const allSmc = smcActiveCount === SMC_VISUAL_LAYER_KEYS.length;
        btnToggleSmcGroup.textContent = allSmc ? '✓ SMC ON' : smcActiveCount > 0 ? `SMC (${smcActiveCount})` : '+ SMC';
        btnToggleSmcGroup.classList.toggle('is-active', smcActiveCount > 0);
      }

      if (btnToggleOrbGroup) {
        const allOrb = orbActiveCount === ORB_VISUAL_LAYER_KEYS.length;
        btnToggleOrbGroup.textContent = allOrb ? '✓ ORB ON' : orbActiveCount > 0 ? `ORB (${orbActiveCount})` : '+ ORB';
        btnToggleOrbGroup.classList.toggle('is-active', orbActiveCount > 0);
      }

      if (chartToggleAllLayersBtn && chartLayersPillText && chartLayersPillIcon) {
        chartToggleAllLayersBtn.classList.toggle('has-active', anyActive);
        if (anyActive) {
          chartLayersPillIcon.textContent = '🙈';
          chartLayersPillText.textContent = `Ocultar Capas (${activeCount})`;
        } else {
          chartLayersPillIcon.textContent = '👁️';
          chartLayersPillText.textContent = 'Capas Esenciales';
        }
      }
    };

    const ESSENTIAL_PRESET_KEYS = ['ob', 'fvg', 'orbRange'];

    const setLayerGroupState = (keys, nextValue) => {
      for (const k of keys) {
        activeToggles[k] = nextValue;
      }
      syncMasterLayerUI();
      runAnalysis(currentTimeframe);
    };

    // Wire individual layer checkboxes
    for (const [key, inputEl] of Object.entries(LAYER_CHECKBOX_MAP)) {
      if (!inputEl) continue;
      inputEl.checked = !!activeToggles[key];
      inputEl.addEventListener('change', (e) => {
        activeToggles[key] = e.target.checked;
        syncMasterLayerUI();
        runAnalysis(currentTimeframe);
      });
    }

    // Master sidebar button (in Capas tab): Activates ALL 10 layers for power users, or turns all off
    if (btnToggleAllLayers) {
      btnToggleAllLayers.addEventListener('click', () => {
        const allOn = ALL_VISUAL_LAYER_KEYS.every(k => activeToggles[k]);
        setLayerGroupState(ALL_VISUAL_LAYER_KEYS, !allOn);
      });
    }

    // Floating quick pill on chart: Activates clean ESSENTIAL preset (OB + FVG + ORB High/Low) instead of cluttering with all 10!
    if (chartToggleAllLayersBtn) {
      chartToggleAllLayersBtn.addEventListener('click', () => {
        const anyOn = ALL_VISUAL_LAYER_KEYS.some(k => activeToggles[k]);
        if (anyOn) {
          setLayerGroupState(ALL_VISUAL_LAYER_KEYS, false);
        } else {
          for (const k of ALL_VISUAL_LAYER_KEYS) activeToggles[k] = ESSENTIAL_PRESET_KEYS.includes(k);
          syncMasterLayerUI();
          runAnalysis(currentTimeframe);
        }
      });
    }

    if (btnToggleSmcGroup) {
      btnToggleSmcGroup.addEventListener('click', () => {
        const allSmcOn = SMC_VISUAL_LAYER_KEYS.every(k => activeToggles[k]);
        setLayerGroupState(SMC_VISUAL_LAYER_KEYS, !allSmcOn);
      });
    }

    if (btnToggleOrbGroup) {
      btnToggleOrbGroup.addEventListener('click', () => {
        const allOrbOn = ORB_VISUAL_LAYER_KEYS.every(k => activeToggles[k]);
        setLayerGroupState(ORB_VISUAL_LAYER_KEYS, !allOrbOn);
      });
    }

    if (btnClearAllLayers) {
      btnClearAllLayers.addEventListener('click', () => {
        setLayerGroupState(ALL_VISUAL_LAYER_KEYS, false);
      });
    }

    syncMasterLayerUI();

    // Background Signal Engine Toggles (independent from visual clutter!)
    const toggleVolBars = document.getElementById('toggle-vol-bars');
    if (toggleVolBars) {
      toggleVolBars.checked = !!activeToggles.volBars;
      toggleVolBars.addEventListener('change', (e) => {
        activeToggles.volBars = e.target.checked;
        localStorage.setItem('forbes_show_vol_bars', activeToggles.volBars ? 'true' : 'false');
        if (volumeSeries) {
          volumeSeries.applyOptions({ visible: activeToggles.volBars });
        }
        if (chart) {
          chart.priceScale('right').applyOptions({
            scaleMargins: { top: 0.08, bottom: activeToggles.volBars ? 0.22 : 0.1 }
          });
        }
        syncVolumeLegendVisibility();
        const arr = candleData[currentTimeframe];
        if (activeToggles.volBars && arr && arr.length > 0) {
          updateVolumeLegendReadout(arr[arr.length - 1]);
        }
      });
    }

    const toggleEngineSmc = document.getElementById('toggle-engine-smc');
    const toggleEngineOrb = document.getElementById('toggle-engine-orb');
    const toggleOrbStrictP1 = document.getElementById('toggle-orb-strict-p1');
    const orbTzSelect = document.getElementById('orbTzSelect');

    if (typeof ORB !== 'undefined') {
      const savedOrbCfg = ORB.getConfig();
      if (orbTzSelect) orbTzSelect.value = savedOrbCfg.timezoneMode || 'auto_ny';
      if (toggleOrbStrictP1) toggleOrbStrictP1.checked = savedOrbCfg.strictMacroFilter !== false;
    }

    if (toggleEngineSmc) {
      toggleEngineSmc.addEventListener('change', (e) => {
        activeToggles.engineSmc = e.target.checked;
        runAnalysis(currentTimeframe);
      });
    }
    if (toggleEngineOrb) {
      toggleEngineOrb.addEventListener('change', (e) => {
        activeToggles.engineOrb = e.target.checked;
        runAnalysis(currentTimeframe);
      });
    }
    if (toggleOrbStrictP1) {
      toggleOrbStrictP1.addEventListener('change', (e) => {
        if (typeof ORB !== 'undefined') {
          ORB.updateConfig({ strictMacroFilter: e.target.checked });
        }
        runAnalysis(currentTimeframe);
      });
    }
    if (orbTzSelect) {
      orbTzSelect.addEventListener('change', (e) => {
        if (typeof ORB !== 'undefined') {
          ORB.updateConfig({ timezoneMode: e.target.value });
        }
        runAnalysis(currentTimeframe);
      });
    }

    // Guide modal
    document.getElementById('guideBtn').addEventListener('click', () => {
      document.getElementById('guideOverlay').classList.add('visible');
    });
    document.getElementById('guideClose').addEventListener('click', () => {
      document.getElementById('guideOverlay').classList.remove('visible');
    });
    document.getElementById('guideOverlay').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        document.getElementById('guideOverlay').classList.remove('visible');
      }
    });

    // Diagnostic modal
    const diagBtn = document.getElementById('diagOpenBtn');
    if (diagBtn) {
      diagBtn.addEventListener('click', () => {
        const diagBody = document.getElementById('diagBody');
        if (diagBody && typeof _tickerMessages !== 'undefined') {
          diagBody.innerHTML = _tickerMessages.map(msg => `
            <div style="padding: 12px; background: rgba(0,0,0,0.2); border-radius: 6px; border-left: 4px solid ${
              msg.type === 'valid' ? '#00e676' : msg.type === 'warning' ? '#ff9800' : msg.type === 'invalid' ? '#ef5350' : '#42a5f5'
            }">
              <div style="font-weight: bold; margin-bottom: 6px; font-size: 13px; color: rgba(255,255,255,0.7);">
                ${msg.icon} ${msg.category}
              </div>
              <div style="font-size: 14px; line-height: 1.4;">${msg.message}</div>
            </div>
          `).join('');
        }
        document.getElementById('diagOverlay').classList.add('visible');
      });
    }
    const diagClose = document.getElementById('diagClose');
    if (diagClose) {
      diagClose.addEventListener('click', () => {
        document.getElementById('diagOverlay').classList.remove('visible');
      });
    }
    const diagOverlay = document.getElementById('diagOverlay');
    if (diagOverlay) {
      diagOverlay.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) {
          diagOverlay.classList.remove('visible');
        }
      });
    }

    // Configurar paneles colapsables en la barra lateral
    document.querySelectorAll('.panel-section h3').forEach(header => {
      header.addEventListener('click', () => {
        header.parentElement.classList.toggle('collapsed');
      });
    });

    // Sound button toggle (compact icon)
    const soundBtn = document.getElementById('soundToggleBtn');
    if (soundBtn) {
      const isMuted = localStorage.getItem('sound_muted') === 'true';
      if (isMuted) {
        soundBtn.textContent = '🔇';
        soundBtn.classList.add('muted');
      } else {
        soundBtn.textContent = '🔊';
        soundBtn.classList.remove('muted');
      }
      soundBtn.addEventListener('click', () => {
        const currentlyMuted = localStorage.getItem('sound_muted') === 'true';
        if (currentlyMuted) {
          localStorage.setItem('sound_muted', 'false');
          soundBtn.textContent = '🔊';
          soundBtn.classList.remove('muted');
          playSignalSound('high');
        } else {
          localStorage.setItem('sound_muted', 'true');
          soundBtn.textContent = '🔇';
          soundBtn.classList.add('muted');
        }
      });
    }

    // Macro News Filter (Hoy / Semana)
    const macroFilterGroup = document.getElementById('macroFilterGroup');
    if (macroFilterGroup) {
      macroFilterGroup.querySelectorAll('.btn-filter-conf').forEach(btn => {
        btn.addEventListener('click', () => {
          macroFilterGroup.querySelectorAll('.btn-filter-conf').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          _macroViewMode = btn.dataset.macroView || 'today';
          renderMacroNewsList();
        });
      });
    }

    // Strategy Filter (Ambas / SMC / ORB)
    const strategyFilterGroup = document.getElementById('strategyFilterGroup');
    if (strategyFilterGroup) {
      strategyFilterGroup.querySelectorAll('.btn-filter-conf').forEach(btn => {
        btn.addEventListener('click', () => {
          strategyFilterGroup.querySelectorAll('.btn-filter-conf').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          activeStrategyFilter = btn.dataset.strategy || 'all';
          renderTracker();
        });
      });
    }

    // Signal Confluence Filter
    const filterGroup = document.getElementById('signalFilterGroup');
    if (filterGroup) {
      filterGroup.querySelectorAll('.btn-filter-conf').forEach(btn => {
        btn.addEventListener('click', () => {
          filterGroup.querySelectorAll('.btn-filter-conf').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          activeSignalFilter = btn.dataset.filter || 'all';
          renderTracker();
        });
      });
    }

    // Trade Entry Modal wiring
    const entryOverlay = document.getElementById('entryOverlay');
    const entryClose = document.getElementById('entryClose');
    const entryCancelBtn = document.getElementById('entryCancelBtn');
    const entryConfirmBtn = document.getElementById('entryConfirmBtn');
    const entryPriceInput = document.getElementById('entryPriceInput');

    const closeEntryModal = () => {
      if (entryOverlay) entryOverlay.classList.remove('visible');
      pendingEntrySignal = null;
    };
    if (entryClose) entryClose.addEventListener('click', closeEntryModal);
    if (entryCancelBtn) entryCancelBtn.addEventListener('click', closeEntryModal);
    if (entryOverlay) entryOverlay.addEventListener('click', (e) => { if (e.target === e.currentTarget) closeEntryModal(); });

    if (entryConfirmBtn) {
      entryConfirmBtn.addEventListener('click', () => {
        if (!pendingEntrySignal || !entryPriceInput) return;
        const price = parseFloat(entryPriceInput.value);
        if (isNaN(price) || price <= 0) {
          entryPriceInput.style.borderColor = '#ef5350';
          return;
        }
        MyTrades.addTrade(pendingEntrySignal, price);
        closeEntryModal();
        renderMyTrades({ forceFull: true });
        renderTracker({ forceFull: true });
        playSignalSound('high');
      });
    }

    // Trade Close Modal wiring
    const closeOverlay = document.getElementById('closeTradeOverlay');
    const closeTradeClose = document.getElementById('closeTradeClose');
    const closeCancelBtn = document.getElementById('closeCancelBtn');
    const closeConfirmBtn = document.getElementById('closeConfirmBtn');
    const closePriceInput = document.getElementById('closePriceInput');

    const closeCloseModal = () => {
      if (closeOverlay) closeOverlay.classList.remove('visible');
      pendingCloseTradeId = null;
    };
    if (closeTradeClose) closeTradeClose.addEventListener('click', closeCloseModal);
    if (closeCancelBtn) closeCancelBtn.addEventListener('click', closeCloseModal);
    if (closeOverlay) closeOverlay.addEventListener('click', (e) => { if (e.target === e.currentTarget) closeCloseModal(); });

    if (closeConfirmBtn) {
      closeConfirmBtn.addEventListener('click', () => {
        if (!pendingCloseTradeId || !closePriceInput) return;
        const price = parseFloat(closePriceInput.value);
        if (isNaN(price) || price <= 0) {
          closePriceInput.style.borderColor = '#ef5350';
          return;
        }
        MyTrades.closeTrade(pendingCloseTradeId, price, 'manual');
        closeCloseModal();
        renderMyTrades({ forceFull: true });
        renderTracker({ forceFull: true });
      });
    }

    // Global Escape key handler to close any open modal overlay + open dropdown cleanly
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.guide-overlay.visible').forEach(ov => ov.classList.remove('visible'));
        pendingEntrySignal = null;
        pendingCloseTradeId = null;
        if (assetDropdown) assetDropdown.classList.remove('open');
      }
    });

    // =========================================================================
    // CENTINELA DE NOTICIAS BTCUSDT & LABORATORIO BACKTESTING UI WIRING
    // =========================================================================
    setupSentinelAndBacktestLab();
  }

  function fp(price) { return price ? Number(price).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--'; }

  // Draw & update active trade lines smoothly in-place on Lightweight Chart (zero flicker!)
  function drawMyTrades(currentPrice) {
    if (!candleSeries) return;

    const openTrades = MyTrades.getOpen() || [];
    const openIds = new Set(openTrades.map(t => t.id));

    // 1. Remove lines ONLY for trades that were closed
    for (const [tradeId, lines] of activeTradePriceLines.entries()) {
      if (!openIds.has(tradeId)) {
        try { candleSeries.removePriceLine(lines.entryLine); } catch (e) { /* ignore */ }
        try { candleSeries.removePriceLine(lines.tpLine); } catch (e) { /* ignore */ }
        try { candleSeries.removePriceLine(lines.slLine); } catch (e) { /* ignore */ }
        activeTradePriceLines.delete(tradeId);
      }
    }

    // 2. Create or smoothly update in-place via applyOptions() for every open trade
    for (const t of openTrades) {
      let currentPnl = '0.00';
      if (currentPrice > 0 && t.entryPrice > 0) {
        currentPnl = t.type === 'long'
          ? (((currentPrice - t.entryPrice) / t.entryPrice) * 100).toFixed(2)
          : (((t.entryPrice - currentPrice) / t.entryPrice) * 100).toFixed(2);
      }
      const pnlToTP = t.entryPrice > 0
        ? (t.type === 'long'
            ? (((t.tp - t.entryPrice) / t.entryPrice) * 100).toFixed(2)
            : (((t.entryPrice - t.tp) / t.entryPrice) * 100).toFixed(2))
        : '0.00';
      const pnlToSL = t.entryPrice > 0
        ? (t.type === 'long'
            ? (((t.sl - t.entryPrice) / t.entryPrice) * 100).toFixed(2)
            : (((t.entryPrice - t.sl) / t.entryPrice) * 100).toFixed(2))
        : '0.00';

      const entryOpts = {
        price: t.entryPrice,
        color: '#2196f3',
        lineWidth: 2,
        lineStyle: 0,
        axisLabelVisible: true,
        title: `📍 ENTRADA (${parseFloat(currentPnl) >= 0 ? '+' : ''}${currentPnl}%)`
      };

      const tpOpts = {
        price: t.tp,
        color: '#00e676',
        lineWidth: 2,
        lineStyle: 2,
        axisLabelVisible: true,
        title: `🎯 TP (+${pnlToTP}%)`
      };

      const slOpts = {
        price: t.sl,
        color: t.isBreakeven ? '#ffd600' : '#ef5350',
        lineWidth: 2,
        lineStyle: 2,
        axisLabelVisible: true,
        title: t.isBreakeven ? `🛡️ BREAKEVEN (${fp(t.sl)})` : `🛑 SL (${pnlToSL}%)`
      };

      const existing = activeTradePriceLines.get(t.id);
      if (existing) {
        // In-place update: keeps lines 100% steady on screen while updating PnL / Breakeven
        existing.entryLine.applyOptions(entryOpts);
        existing.tpLine.applyOptions(tpOpts);
        existing.slLine.applyOptions(slOpts);
      } else {
        activeTradePriceLines.set(t.id, {
          entryLine: candleSeries.createPriceLine(entryOpts),
          tpLine: candleSeries.createPriceLine(tpOpts),
          slLine: candleSeries.createPriceLine(slOpts)
        });
      }
    }
  }

  // Handle dismissing any active signal (regular or demo) so user can discard setups they don't want
  window.dismissSignal = function (signalId, ev) {
    if (ev) ev.stopPropagation();
    if (typeof SignalTracker !== 'undefined' && SignalTracker.removeSignal) {
      SignalTracker.removeSignal(signalId, { rememberDismiss: true });
      renderTracker({ forceFull: true });
      if (activeToggles.smcMarkers) runAnalysis(currentTimeframe);
    }
  };
  window.dismissDemoSignal = window.dismissSignal;

  let _demoToggleIdx = 0;
  window.triggerDemoSignal = function (ev) {
    if (ev) ev.stopPropagation();
    const candles = candleData[currentTimeframe] || candleData['15m'] || [];
    const refPrice = candles.length > 0 ? candles[candles.length - 1].close : 94520.00;
    const isOrbDemo = (_demoToggleIdx++ % 2) === 0;

    // Remove previous demo signals so we don't clutter the list
    for (const old of [...SignalTracker.getActive()]) {
      if (old.isDemo && SignalTracker.removeSignal) {
        SignalTracker.removeSignal(old.id);
      }
    }

    const demoSignal = isOrbDemo
      ? {
          strategy: 'ORB',
          type: 'long',
          entry: Number((refPrice - 18).toFixed(2)),
          sl: Number((refPrice - 238).toFixed(2)),
          tp: Number((refPrice + 485).toFixed(2)),
          rr: '2.20',
          confidence: 'high',
          rankScore: 143,
          timeframe: '1m (ORB)',
          isDemo: true,
          priorityBreakdown: {
            p1: {
              status: 'aligned',
              weight: 100,
              badge: 'A FAVOR P1',
              summary: 'A FAVOR de Tendencia 1.000v (Alcista) y Volumen Comprador (58.4%)',
              items: [
                'Tendencia Macro 1.000v: Alcista · 4H y 1D alineados (A FAVOR P1)',
                'Flujo de Volumen: Comprador predominante (58.4%)',
                'Noticias BTC/Macro a favor (Alcista · Volatilidad 62/100)'
              ]
            },
            p2: {
              strategy: 'ORB',
              score: 4,
              label: 'ORB 15m + Ruptura 5m + Retest 1m confirmado',
              items: [
                `ORB 15m + Ruptura 5m sobre ORB High ($${fp(refPrice - 65)}) + Retest 1m confirmado`,
                '⚡ Velas post-ORB (5v 5m): Prom. $164.50 (1.42x ATR · Cuerpo 68%) — Expansión Fuerte',
                '⏰ NY Open KZ (11:30-14:00 CL)'
              ]
            },
            p3: {
              score: 3,
              items: [
                'SMC: Apoyo en Order Block Alcista 15m',
                'SMC: Zona Descuento (Dealing Range)',
                'Vela de Rechazo Alcista (Pin Bar en nivel roto)'
              ]
            }
          },
          confluences: [
            '[P1] Tendencia Macro 1.000v: Alcista (A FAVOR P1)',
            '[P1] Flujo de Volumen: Comprador (58.4%)',
            '[P2] ORB 15m + Ruptura 5m + Retest 1m confirmado',
            '[P2] ⚡ Velas post-ORB (5v 5m): Prom. $164.50 (1.42x ATR · Cuerpo 68%) — Expansión Fuerte',
            '[P3] SMC: Apoyo en Order Block Alcista 15m',
            '[P3] Vela de Rechazo Alcista (Pin Bar)'
          ],
          reason: '[SEÑAL DE PRUEBA ORB] Ejemplo visual de ruptura ORB con expansión fuerte de velas post-ruptura.'
        }
      : {
          strategy: 'SMC',
          type: 'short',
          entry: Number((refPrice + 15).toFixed(2)),
          sl: Number((refPrice + 255).toFixed(2)),
          tp: Number((refPrice - 510).toFixed(2)),
          rr: '2.13',
          confidence: 'high',
          rankScore: 143,
          timeframe: '15m',
          isDemo: true,
          priorityBreakdown: {
            p1: {
              status: 'aligned',
              weight: 100,
              badge: 'A FAVOR P1',
              summary: 'A FAVOR de Tendencia 1.000v (Bajista) + Volumen Vendedor (56.9%)',
              items: [
                'Tendencia Macro 1.000v: Bajista (A FAVOR P1)',
                'Flujo de Volumen: Vendedor predominante (56.9%)'
              ]
            },
            p2: {
              strategy: 'SMC',
              score: 4,
              label: 'Order Block Bajista + Liquidity Sweep',
              items: [
                `Gatillo POI: Order Block Bajista fuerte ($${fp(refPrice + 5)} - $${fp(refPrice + 140)})`,
                'Barrido previo de liquidez (Buy-Side Liquidity Sweep)',
                'Zona Premium institucional + MSS confirmado en LTF',
                '⏰ NY Open KZ (11:30-14:00 CL)'
              ]
            },
            p3: {
              score: 3,
              items: [
                'Sinergia ORB 5m a favor · Velas post-ORB $152.00 (1.36x · Expansión Fuerte)',
                'Envolvente Bajista (Bearish Engulfing) al cierre'
              ]
            }
          },
          confluences: [
            '[P1] Tendencia Macro 1.000v: Bajista (A FAVOR P1)',
            '[P1] Flujo de Volumen: Vendedor (56.9%)',
            '[P2] Order Block Bajista fuerte + Liquidity Sweep',
            '[P3] Sinergia ORB 5m a favor · Velas post-ORB $152.00 (1.36x · Expansión Fuerte)'
          ],
          reason: '[SEÑAL DE PRUEBA SMC] Ejemplo visual de señal SMC con sinergia P3 de velas post-ORB.'
        };

    const added = SignalTracker.addSignal(demoSignal);
    if (added) {
      added.isDemo = true;
      SignalTracker.updateWithPrice(refPrice);
      renderTracker();
      if (activeToggles.smcMarkers) runAnalysis(currentTimeframe);
      playSignalSound('high');
      if (window.TelegramNotifier) {
        window.TelegramNotifier.notifySignals([added], refPrice);
      }
    }
  };

  window.handleEntry = function (signalId) {
    const signal = SignalTracker.getActive().find(s => s.id === signalId);
    if (!signal) return;
    pendingEntrySignal = signal;

    const entryTypeEl = document.getElementById('entryModalType');
    const entrySugEl = document.getElementById('entryModalSuggested');
    const entryTPEl = document.getElementById('entryModalTP');
    const entrySLEl = document.getElementById('entryModalSL');
    const entryRREl = document.getElementById('entryModalRR');
    const entryInput = document.getElementById('entryPriceInput');
    const entryOverlay = document.getElementById('entryOverlay');

    const bestEntry = signal.refined ? signal.refined.entry : signal.entry;
    const bestSL = signal.refined ? signal.refined.sl : signal.sl;
    const bestRR = signal.refined ? signal.refined.rr : signal.rr;

    if (entryTypeEl) {
      entryTypeEl.textContent = signal.type === 'long' ? 'LONG (Alcista)' : 'SHORT (Bajista)';
      entryTypeEl.className = signal.type === 'long' ? 'badge-type-long' : 'badge-type-short';
    }
    if (entrySugEl) entrySugEl.textContent = `${fp(bestEntry)}`;
    if (entryTPEl) entryTPEl.textContent = `${fp(signal.tp)}`;
    if (entrySLEl) entrySLEl.textContent = `${fp(bestSL)}`;
    if (entryRREl) entryRREl.textContent = `1:${bestRR}`;
    if (entryInput) {
      entryInput.value = bestEntry.toFixed(2);
      entryInput.style.borderColor = '#30363d';
    }
    if (entryOverlay) entryOverlay.classList.add('visible');
  };

  window.closeTradeAtMarket = function (tradeId) {
    if (!tradeId) return;
    const trade = MyTrades.getTrade(tradeId);
    const livePrice = candleData[currentTimeframe] && candleData[currentTimeframe].length > 0
      ? candleData[currentTimeframe][candleData[currentTimeframe].length - 1].close
      : (trade ? trade.entryPrice : 0);
    if (!livePrice) return;
    MyTrades.closeTrade(tradeId, livePrice, 'manual');
    renderMyTrades({ forceFull: true });
    renderTracker({ forceFull: true });
  };

  window.closeTradeAtPrice = function (tradeId, closePrice, reason) {
    if (!tradeId || !closePrice) return;
    MyTrades.closeTrade(tradeId, closePrice, reason);
    renderMyTrades({ forceFull: true });
    renderTracker({ forceFull: true });
  };

  window.setTradeBreakeven = function (tradeId) {
    if (!tradeId) return;
    MyTrades.setBreakeven(tradeId);
    renderMyTrades({ forceFull: true });
  };

  window.openManualCloseModal = function (tradeId) {
    const trade = MyTrades.getTrade(tradeId);
    if (!trade) return;
    pendingCloseTradeId = tradeId;

    const currentPrice = candleData[currentTimeframe] && candleData[currentTimeframe].length > 0
      ? candleData[currentTimeframe][candleData[currentTimeframe].length - 1].close : trade.entryPrice;

    const priceDiff = trade.type === 'long'
      ? currentPrice - trade.entryPrice
      : trade.entryPrice - currentPrice;
    const pnlPercent = ((priceDiff / trade.entryPrice) * 100).toFixed(2);

    const closeEntryEl = document.getElementById('closeModalEntry');
    const closeCurrEl = document.getElementById('closeModalCurrent');
    const closePnlEl = document.getElementById('closeModalEstimatedPnL');
    const closeInput = document.getElementById('closePriceInput');
    const closeOverlay = document.getElementById('closeTradeOverlay');

    if (closeEntryEl) closeEntryEl.textContent = `${fp(trade.entryPrice)}`;
    if (closeCurrEl) closeCurrEl.textContent = `${fp(currentPrice)}`;
    if (closePnlEl) {
      closePnlEl.textContent = `${pnlPercent >= 0 ? '+' : ''}${pnlPercent}%`;
      closePnlEl.style.color = pnlPercent >= 0 ? '#00e676' : '#ef5350';
    }
    if (closeInput) {
      closeInput.value = currentPrice.toFixed(2);
      closeInput.style.borderColor = '#30363d';
    }
    if (closeOverlay) closeOverlay.classList.add('visible');
  };

  function renderMyTrades(opts = {}) {
    const forceFull = !!opts.forceFull;
    const trades = MyTrades.getOpen();
    const container = document.getElementById('myTradesList');
    const currentPrice = candleData[currentTimeframe] && candleData[currentTimeframe].length > 0
      ? candleData[currentTimeframe][candleData[currentTimeframe].length - 1].close : 0;

    // Draw active trades directly on the chart (already zero-flicker via activeTradePriceLines Map)
    drawMyTrades(currentPrice);

    // Sync stats counters immediately
    const myStats = MyTrades.getStats();
    const wrEl = document.getElementById('simWinRate');
    const wEl = document.getElementById('simWins');
    const lEl = document.getElementById('simLosses');
    const aEl = document.getElementById('simActive');
    if (wrEl) wrEl.textContent = myStats.total > 0 ? myStats.winRate : 'Nuevo';
    if (wEl) wEl.textContent = myStats.wins;
    if (lEl) lEl.textContent = myStats.losses;
    if (aEl) aEl.textContent = trades.length;

    if (container) {
      if (trades.length === 0) {
        if (forceFull || _lastOpenTradesSignature !== 'EMPTY') {
          _lastOpenTradesSignature = 'EMPTY';
          container.innerHTML = '<div class="no-signals onboarding-state">📈 ¿Ejecutaste un trade? Presiona "📍 Entré" en una de las Señales Recomendadas arriba.</div>';
        }
      } else {
        const openSig = trades.map(t => `${t.id}:${t.entryPrice}:${t.sl}:${t.tp}:${t.isBreakeven ? 1 : 0}`).join('|');

        if (!forceFull && _lastOpenTradesSignature === openSig && container.querySelectorAll('.open-trade-card').length === trades.length) {
          // IN-PLACE FAST TICK UPDATE: updates PnL, current price & market close button text without rebuilding DOM!
          for (const t of trades) {
            const cardEl = container.querySelector(`.open-trade-card[data-trade-id="${t.id}"]`);
            if (!cardEl) continue;
            let currentPnl = '0.00';
            if (currentPrice > 0) {
              currentPnl = t.type === 'long'
                ? ((currentPrice - t.entryPrice) / t.entryPrice * 100).toFixed(2)
                : ((t.entryPrice - currentPrice) / t.entryPrice * 100).toFixed(2);
            }
            const pnlPositive = parseFloat(currentPnl) >= 0;
            const pnlEl = cardEl.querySelector('[data-role="trade-pnl"]');
            if (pnlEl) {
              pnlEl.textContent = `${pnlPositive ? '+' : ''}${currentPnl}%`;
              pnlEl.className = `position-pnl ${pnlPositive ? 'positive' : 'negative'}`;
            }
            const currEl = cardEl.querySelector('[data-role="trade-curr-price"]');
            if (currEl) currEl.textContent = `$${fp(currentPrice)}`;
            const mktBtn = cardEl.querySelector('[data-role="trade-mkt-btn"]');
            if (mktBtn) mktBtn.textContent = `⚡ Mercado ($${fp(currentPrice)})`;
          }
        } else {
          _lastOpenTradesSignature = openSig;
          container.innerHTML = trades.map(t => {
            const pnlToTP = t.type === 'long'
              ? ((t.tp - t.entryPrice) / t.entryPrice * 100).toFixed(2)
              : ((t.entryPrice - t.tp) / t.entryPrice * 100).toFixed(2);
            const pnlToSL = t.type === 'long'
              ? ((t.sl - t.entryPrice) / t.entryPrice * 100).toFixed(2)
              : ((t.entryPrice - t.sl) / t.entryPrice * 100).toFixed(2);

            let currentPnl = '0.00';
            if (currentPrice > 0) {
              currentPnl = t.type === 'long'
                ? ((currentPrice - t.entryPrice) / t.entryPrice * 100).toFixed(2)
                : ((t.entryPrice - currentPrice) / t.entryPrice * 100).toFixed(2);
            }

            const pnlPositive = parseFloat(currentPnl) >= 0;
            const pnlClass = pnlPositive ? 'positive' : 'negative';
            const time = new Date(t.enteredAt).toLocaleString('es-ES', { hour: '2-digit', minute: '2-digit' });

            return `
              <div class="signal-card open-trade-card ${t.type}" data-trade-id="${t.id}">
                <div class="signal-header">
                  <span class="signal-type ${t.type}">${t.type === 'long' ? '↑ LONG' : '↓ SHORT'}</span>
                  ${t.isBreakeven ? '<span class="badge-be-active">🛡️ Breakeven</span>' : ''}
                  <span class="position-pnl ${pnlClass}" data-role="trade-pnl">${pnlPositive ? '+' : ''}${currentPnl}%</span>
                </div>
                <div class="signal-details">
                  <div class="signal-detail"><span class="signal-detail-label">Mi Entrada</span><span class="signal-detail-value">$${fp(t.entryPrice)}</span></div>
                  <div class="signal-detail"><span class="signal-detail-label">Precio Actual</span><span class="signal-detail-value" data-role="trade-curr-price">$${fp(currentPrice)}</span></div>
                  <div class="signal-detail"><span class="signal-detail-label">Hora</span><span class="signal-detail-value">${time}</span></div>
                </div>
                <div class="trade-targets">
                  <div class="trade-target tp">
                    <span class="target-label">TP: $${fp(t.tp)}</span>
                    <span class="target-pnl">+${pnlToTP}%</span>
                  </div>
                  <div class="trade-target sl">
                    <span class="target-label">SL: $${fp(t.sl)}</span>
                    <span class="target-pnl">${pnlToSL}%</span>
                  </div>
                </div>
                <div class="trade-actions">
                  <button type="button" class="btn-action-market" data-role="trade-mkt-btn" onclick="closeTradeAtMarket('${t.id}')" title="Cerrar al precio de mercado actual">⚡ Mercado ($${fp(currentPrice)})</button>
                  ${!t.isBreakeven ? `<button type="button" class="btn-action-be" onclick="setTradeBreakeven('${t.id}')" title="Mover Stop Loss al precio de entrada">🛡️ Breakeven</button>` : ''}
                  <button type="button" class="btn-close-tp" onclick="closeTradeAtPrice('${t.id}', ${t.tp}, 'tp')">✅ TP</button>
                  <button type="button" class="btn-close-sl" onclick="closeTradeAtPrice('${t.id}', ${t.sl}, 'sl')">❌ SL</button>
                  <button type="button" class="btn-close-manual" onclick="openManualCloseModal('${t.id}')">✏️ Editar Cierre</button>
                </div>
              </div>`;
          }).join('');
        }
      }
    }

    // Closed trades (Last 10 operations inside collapsible drawer)
    const closed = MyTrades.getClosed(10);
    const countBadge = document.getElementById('closedTradesCountBadge');
    if (countBadge) countBadge.textContent = closed.length;

    const hc = document.getElementById('myTradesHistory');
    if (!hc) return;

    const closedSig = closed.map(t => `${t.id}:${t.closedAt}`).join('|');
    if (!forceFull && _lastClosedTradesSignature === closedSig) return;
    _lastClosedTradesSignature = closedSig;

    if (closed.length === 0) {
      hc.innerHTML = '<div class="no-signals onboarding-state" style="padding:10px 4px;">📋 Tu historial aparecerá aquí una vez cierres tu primera operación.</div>';
    } else {
      hc.innerHTML = closed.map(t => {
        const time = new Date(t.closedAt).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
        const pnlNum = parseFloat(t.pnlPercent);
        const isWin = pnlNum >= 0;
        const emoji = isWin ? '✅' : '❌';
        const reasonTxt = t.closeReason === 'tp' ? 'TP' : t.closeReason === 'sl' ? 'SL' : 'Mercado';
        return `
          <div class="history-item ${t.type} ${isWin ? 'win' : 'loss'}">
            <div class="history-item-header">
              <span class="history-type ${t.type}">${emoji} ${t.type.toUpperCase()}</span>
              <span class="history-time">${time}</span>
              <span class="history-pnl ${isWin ? 'positive' : 'negative'}">${isWin ? '+' : ''}${t.pnlPercent}%</span>
            </div>
            <div class="history-risk">
              <div class="history-risk-item"><span class="history-risk-label">Entrada</span><span class="history-risk-value">$${fp(t.entryPrice)}</span></div>
              <div class="history-risk-item"><span class="history-risk-label">Salida</span><span class="history-risk-value">$${fp(t.closePrice)}</span></div>
              <div class="history-risk-item"><span class="history-risk-label">Cierre</span><span class="history-risk-value">${reasonTxt}</span></div>
              <div class="history-risk-item"><span class="history-risk-label">R:R</span><span class="history-risk-value">1:${t.rr}</span></div>
            </div>
          </div>`;
      }).join('');
    }
  }

  // Update my trades PnL periodically
  setInterval(renderMyTrades, 3000);


  // =====================================================
  // SMC DIAGNOSTIC TICKER — Terminal de Diagnóstico
  // Lógica condicional: cero emociones, puro análisis.
  // _tickerState is declared at top of IIFE (shared scope).
  // =====================================================

  /**
   * Called by updatePanel() each analysis cycle to feed fresh data into the ticker state.
   */
  function updateTickerState(structure, obs, fvgs, liquidity, pd, signals, volume, session, htfTrend, ictData, orbResult) {
    const htf4h = htfAnalysis['4h'] ? htfAnalysis['4h'].structure.trend : 'neutral';
    const htf1d = htfAnalysis['1d'] ? htfAnalysis['1d'].structure.trend : 'neutral';
    const ictKZ = SMC.getICTKillzone ? SMC.getICTKillzone() : { isActive: false, killzone: '' };
    const gate = ictData && ictData.gate ? ictData.gate : null;
    const patterns = ictData && ictData.patterns ? ictData.patterns : null;

    // Dominant OB type (look at most recent one)
    const recentOB  = obs && obs.length > 0 ? obs[obs.length - 1] : null;
    const recentFVG = fvgs && fvgs.length > 0 ? fvgs[fvgs.length - 1] : null;
    const recentBOS = structure && structure.bos && structure.bos.length > 0 ? structure.bos[structure.bos.length - 1] : null;
    const recentCHoCH = structure && structure.choch && structure.choch.length > 0 ? structure.choch[structure.choch.length - 1] : null;
    const activeSignals = SignalTracker ? SignalTracker.getActive() : [];
    const patternLabels = patterns
      ? [...(patterns.candlePatterns || []), ...(patterns.chartPatterns || [])].map(p => p.label)
      : [];
    const orbSession = orbResult && orbResult.activeSession ? orbResult.activeSession : null;

    _tickerState = {
      trend:           structure ? structure.trend : 'neutral',
      htf4h,
      htf1d,
      pdZone:          pd ? pd.position : 'equilibrium',
      killzoneActive:  ictKZ.isActive,
      killzoneLabel:   ictKZ.killzone || '',
      hasOB:           obs && obs.length > 0,
      obCount:         obs ? obs.length : 0,
      obType:          recentOB ? (recentOB.type === 'ob_bullish' ? 'bullish' : 'bearish') : '',
      hasFVG:          fvgs && fvgs.length > 0,
      fvgCount:        fvgs ? fvgs.length : 0,
      fvgType:         recentFVG ? (recentFVG.type === 'fvg_bullish' ? 'bullish' : 'bearish') : '',
      hasBOS:          recentBOS != null,
      bosType:         recentBOS ? (recentBOS.type && recentBOS.type.includes('bullish') ? 'bullish' : 'bearish') : '',
      hasCHoCH:        recentCHoCH != null,
      chochType:       recentCHoCH ? (recentCHoCH.type && recentCHoCH.type.includes('bullish') ? 'bullish' : 'bearish') : '',
      volHigh:         volume ? volume.isHighVolume : false,
      volTrend:        volume ? volume.volumeTrend : 'stable',
      volBias:         volume && volume.pressure ? volume.pressure.bias : 'neutral',
      buyPressure:     volume ? volume.pressure.buyPercent : 50,
      gateAllowLong:   gate ? gate.allowLong : false,
      gateAllowShort:  gate ? gate.allowShort : false,
      gateBlockReason: gate ? gate.blockReason : null,
      patternLabels,
      orbSession,
      signalCount:     activeSignals.length,
      signalType:      activeSignals.length > 0 ? activeSignals[0].type : '',
      signalConfidence: activeSignals.length > 0 ? (activeSignals[0].confidence || '').toUpperCase() : '',
      htfAligned:      activeSignals.length > 0 && (
                         (activeSignals[0].type === 'long'  && htf4h === 'bullish' && htf1d === 'bullish') ||
                         (activeSignals[0].type === 'short' && htf4h === 'bearish' && htf1d === 'bearish')
                       ),
      liqCount:        liquidity ? liquidity.length : 0,
      session:         session ? session.sessionLabel : '',
      macroRisk:       _tickerState.macroRisk, // preserved from loadMacroNews
    };
  }

  /**
   * Builds an ordered priority queue of diagnostic messages from current market state.
   * Returns array of { type, category, message, icon, score } objects.
   * type: 'valid' | 'warning' | 'invalid' | 'neutral'
   */
  function buildDiagnosticMessages() {
    const s = _tickerState;
    const messages = [];

    // Helper shorthand
    const bullDir = s.trend === 'bullish';
    const bearDir = s.trend === 'bearish';
    const htfBull = s.htf4h === 'bullish' && s.htf1d === 'bullish';
    const htfBear = s.htf4h === 'bearish' && s.htf1d === 'bearish';
    const htfConflict = s.htf4h !== 'neutral' && s.htf1d !== 'neutral' && s.htf4h !== s.htf1d;
    const inDiscount = s.pdZone === 'discount';
    const inPremium  = s.pdZone === 'premium';
    const inEq       = s.pdZone === 'equilibrium';
    const obAligned  = s.hasOB && s.obType === s.trend;
    const fvgAligned = s.hasFVG && s.fvgType === s.trend;
    const bosAligned = s.hasBOS && s.bosType === s.trend;
    const kz = s.killzoneActive;

    // Count total active confluences for the current direction
    let score = 0;
    if (bosAligned || (s.hasCHoCH && s.chochType === s.trend)) score++;
    if (obAligned) score++;
    if (fvgAligned) score++;
    if (kz) score++;
    if (s.volHigh && s.volTrend === 'increasing') score++;
    if ((bullDir && inDiscount) || (bearDir && inPremium)) score++;
    if (s.htfAligned) score += 2;
    if (s.liqCount > 0) score++;

    // ──────────────────────────────────────────
    // 🔴 MÁXIMA PRIORIDAD: Macro Risk
    // ──────────────────────────────────────────
    if (s.macroRisk) {
      messages.push({
        type: 'invalid', category: 'RIESGO MACRO',
        icon: '⚠',
        message: 'ALERTA MACRO ACTIVA: Noticias de alto impacto hoy. Sistema en modo observación — NO OPERAR hasta resolución de volatilidad.',
        score: 0
      });
    }

    // 📡 CENTINELA DE NOTICIAS BTCUSDT (Directo + Indirecto P1/P2/P3)
    if (typeof NewsSentinel !== 'undefined') {
      const rep = NewsSentinel.getReport();
      if (rep && rep.confluences) {
        const np1 = rep.confluences.p1;
        if (np1 && np1.volatilityLock) {
          messages.push({
            type: 'invalid',
            category: 'CENTINELA P1 LOCK',
            icon: '📡',
            message: `${np1.lockReason}. Protegiendo entradas frente a latigazos de volatilidad.`,
            score: 0
          });
        } else if (rep.dailyVolatilityIndex >= 45) {
          const biasTxt = rep.netBias === 'bullish' ? 'Sesgo ALCISTA' : rep.netBias === 'bearish' ? 'Sesgo BAJISTA' : 'Volatilidad Bidireccional';
          messages.push({
            type: rep.netBias !== 'neutral' ? 'valid' : 'warning',
            category: 'CENTINELA BTCUSDT',
            icon: '📡',
            message: `Centinela Diario BTCUSDT: Volatilidad ${rep.dailyVolatilityIndex}/100 (${biasTxt}) · ${rep.counts.direct} catalizadores directos BTC y ${rep.counts.indirect} macro USD aplicados en P1/P2/P3.`,
            score: Math.max(4, score)
          });
        }
      }
    }

    // ──────────────────────────────────────────
    // 🌅 ORB (OPENING RANGE BREAKOUT) DIAGNOSTICS (Ranked by P1 > P2 > P3)
    // ──────────────────────────────────────────
    if (s.orbSession) {
      const os = s.orbSession;
      const orbBrk = [...(os.breakouts5m || [])].reverse().find(b => !b.invalidated);
      const orbEnt = os.entries1m && os.entries1m.length > 0 ? os.entries1m[os.entries1m.length - 1] : null;

      if (orbEnt && orbEnt.p1 && orbEnt.p1.status === 'aligned') {
        const psTxt = orbEnt.postBreakoutStats
          ? ` · Velas post-ORB $${fp(orbEnt.postBreakoutStats.avgRange)} (${orbEnt.postBreakoutStats.expansionRatio}x · ${orbEnt.postBreakoutStats.label})`
          : '';
        messages.push({
          type: 'valid', category: 'ORB EJECUCIÓN 1M',
          icon: '🌅',
          message: `[ORB] Setup ${orbEnt.direction.toUpperCase()} completo (15m▸5m▸1m) en $${fp(orbEnt.entry)}${psTxt} ▸ ${orbEnt.p1.summary}. R:R 1:${orbEnt.rr}.`,
          score: Math.max(6, score)
        });
      } else if (orbBrk && orbBrk.p1 && orbBrk.p1.status === 'counter') {
        messages.push({
          type: 'warning', category: 'ORB CONTRA FLUJO',
          icon: '⚠',
          message: `[ORB] Ruptura 5m ${orbBrk.direction === 'long' ? 'sobre ORB High' : 'bajo ORB Low'} ($${fp(orbBrk.closePrice)}) detectada en gráfico, pero ${orbBrk.p1.summary}. Evaluar con cautela.`,
          score: 2
        });
      } else if (orbBrk && !orbEnt) {
        const ps = orbBrk.postBreakoutStats;
        const psTxt = ps ? ` · Prom. velas $${fp(ps.avgRange)} (${ps.expansionRatio}x · ${ps.label})` : '';
        const isWeak = ps && ps.regime === 'weak_compression';
        messages.push({
          type: isWeak ? 'warning' : (orbBrk.p1 && orbBrk.p1.status === 'aligned' ? 'valid' : 'neutral'),
          category: isWeak ? 'ORB COMPRESIÓN POST-RUPTURA' : 'ORB RUPTURA 5M',
          icon: isWeak ? '⚠️' : '⚡',
          message: `[ORB] Paso 2 confirmado en 5m (${orbBrk.direction === 'long' ? '↑ ORB High' : '↓ ORB Low'}: $${fp(orbBrk.closePrice)})${psTxt} · ${orbBrk.p1 ? orbBrk.p1.badge : ''}. Aguardando gatillo 1m.`,
          score: isWeak ? 2 : Math.max(4, score)
        });
      } else if (!orbBrk && os.unconfirmedTouches && os.unconfirmedTouches.length > 0) {
        messages.push({
          type: 'warning', category: 'ORB TOQUE SIN CIERRE',
          icon: '◈',
          message: `[ORB] Mecha sobre límite ORB ($${fp(os.orbLow)} – $${fp(os.orbHigh)}) sin cierre de confirmación en 5m. Evitando entrada prematura por toque.`,
          score: 1
        });
      }
    }

    // ──────────────────────────────────────────
    // ✅ SEÑALES VÁLIDAS (HIGH confidence)
    // ──────────────────────────────────────────

    // Best case: full ICT setup — signal + aligned HTF + killzone + OB + discount/premium
    if (s.signalCount > 0 && s.signalConfidence === 'HIGH' && s.htfAligned && kz && obAligned) {
      const dir = s.signalType === 'long' ? 'LONG' : 'SHORT';
      const kzN = s.killzoneLabel || 'Killzone';
      const pd  = inDiscount ? 'Zona Descuento' : inPremium ? 'Zona Premium' : 'Zona Equilibrio';
      messages.push({
        type: 'valid', category: 'CONFLUENCIA ÓPTIMA',
        icon: '✔',
        message: `Confluencia institucional óptima ▸ BOS ${dir.toLowerCase()}ish + OB alineado + ${pd} + ${kzN} activa + HTF 4H/1D confirmados. SETUP ${dir} VÁLIDO.`,
        score
      });
    }

    // CHoCH + OB + HTF aligned + KZ = high probability reversal
    if (s.hasCHoCH && s.chochType === s.trend && obAligned && s.htfAligned && kz) {
      const dir = bullDir ? 'alcista' : 'bajista';
      messages.push({
        type: 'valid', category: 'REVERSIÓN VALIDADA',
        icon: '✔',
        message: `CHoCH ${dir} confirmado + OB ${dir} respetado + HTF alineado. Estructura de reversión institucional válida — Killzone ${s.killzoneLabel || 'activa'}.`,
        score
      });
    }

    // Valid signal with MEDIUM confidence + HTF aligned
    if (s.signalCount > 0 && s.signalConfidence === 'MEDIUM' && s.htfAligned && kz) {
      const dir = s.signalType === 'long' ? 'alcista' : 'bajista';
      messages.push({
        type: 'valid', category: 'SEÑAL ACTIVA',
        icon: '▲',
        message: `Señal ${dir} activa con confluencia MEDIA ▸ HTF alineado, Killzone ${s.killzoneLabel || 'activa'}. Confirmar con engulfing o pin bar antes de entrar.`,
        score
      });
    }

    // HIGH signal but no KZ — wait
    if (s.signalCount > 0 && s.signalConfidence === 'HIGH' && s.htfAligned && !kz) {
      messages.push({
        type: 'warning', category: 'ESPERAR KILLZONE',
        icon: '⏱',
        message: `Setup ${s.signalType === 'long' ? 'LONG' : 'SHORT'} HIGH CONFIDENCE — falta activación de Killzone. Londres y NY Open: ventanas institucionales óptimas.`,
        score
      });
    }

    // ──────────────────────────────────────────
    // 🟡 ALERTAS DE CONFLUENCIA PARCIAL
    // ──────────────────────────────────────────

    // Good structure but price in wrong P/D zone
    if (bullDir && inPremium && bosAligned && kz) {
      messages.push({
        type: 'warning', category: 'ZONA PREMIUM',
        icon: '◈',
        message: `BOS alcista confirmado, pero precio en Zona Premium (exceso). Mercado institucional compra en Descuento — esperar retroceso hacia OB o FVG.`,
        score: Math.max(0, score - 2)
      });
    }
    if (bearDir && inDiscount && bosAligned && kz) {
      messages.push({
        type: 'warning', category: 'ZONA DESCUENTO',
        icon: '◈',
        message: `BOS bajista detectado, pero precio en Zona Descuento (oversold). Short institucional se activa desde Premium — aguardar rebalanceo.`,
        score: Math.max(0, score - 2)
      });
    }

    // FVG present but structure doesn't confirm
    if (s.hasFVG && fvgAligned && !bosAligned && !s.htfAligned) {
      messages.push({
        type: 'warning', category: 'FVG SIN ESTRUCTURA',
        icon: '◉',
        message: `FVG ${s.fvgType === 'bullish' ? 'alcista' : 'bajista'} activo, pero estructura ${s.trend} no respaldada por HTF. FVG puede llenarse sin continuación — NO OPERAR aún.`,
        score: Math.max(0, score - 3)
      });
    }

    // Volume spike but price in wrong zone
    if (s.volHigh && s.volTrend === 'increasing' && bullDir && inPremium) {
      messages.push({
        type: 'warning', category: 'VOLUMEN EN PREMIUM',
        icon: '◈',
        message: `Volumen alto detectado pero precio en Zona Premium — faltan confluencias para confirmar compra institucional. Posible distribución o bull trap.`,
        score: Math.max(0, score - 2)
      });
    }
    if (s.volHigh && s.volTrend === 'increasing' && bearDir && inDiscount) {
      messages.push({
        type: 'warning', category: 'VOLUMEN EN DESCUENTO',
        icon: '◈',
        message: `Volumen creciente con tendencia bajista pero precio en Descuento — posible acumulación institucional. Evitar shorts hasta rebotar desde zona de valor.`,
        score: Math.max(0, score - 2)
      });
    }

    // HTF conflict
    if (htfConflict) {
      messages.push({
        type: 'warning', category: 'CONFLICTO HTF',
        icon: '⊘',
        message: `Conflicto HTF: 4H ${s.htf4h === 'bullish' ? '↑ alcista' : '↓ bajista'} vs 1D ${s.htf1d === 'bullish' ? '↑ alcista' : '↓ bajista'}. Multi-Timeframe no alineado — sesgo ambiguo, operar con tamaño reducido.`,
        score: 1
      });
    }

    // OB present but no BOS / CHoCH — structure not broken yet
    if (s.hasOB && obAligned && !bosAligned && !s.hasCHoCH) {
      messages.push({
        type: 'warning', category: 'OB SIN ROTURA',
        icon: '□',
        message: `Order Block ${s.obType === 'bullish' ? 'alcista' : 'bajista'} identificado, pero sin BOS ni CHoCH confirmado. El precio debe romper estructura antes de validar entrada desde el OB.`,
        score: Math.max(0, score - 1)
      });
    }

    // Signal LOW confidence
    if (s.signalCount > 0 && s.signalConfidence === 'LOW') {
      messages.push({
        type: 'warning', category: 'SEÑAL DÉBIL',
        icon: '△',
        message: `Señal ${s.signalType === 'long' ? 'LONG' : 'SHORT'} con confluencia BAJA (< 4 factores). Mínimo requerido no alcanzado — mejor dejar pasar o esperar confirmación adicional.`,
        score: Math.max(0, score - 2)
      });
    }

    // Outside killzone and no signal
    if (!kz && s.signalCount === 0) {
      const sessionStr = s.session ? ` | Sesión: ${s.session}` : '';
      messages.push({
        type: 'neutral', category: 'FUERA DE KILLZONE',
        icon: '⏸',
        message: `Sin Killzone activa${sessionStr}. Probabilidad de manipulación elevada fuera de ventanas institucionales. Sistema en modo espera.`,
        score: 0
      });
    }

    // ──────────────────────────────────────────
    // 🔴 DESCARTE (condiciones en contra)
    // ──────────────────────────────────────────

    // Trend against HTF
    if (bullDir && htfBear) {
      messages.push({
        type: 'invalid', category: 'CONTRA HTF',
        icon: '✖',
        message: `Estructura LTF alcista CONTRA HTF bajista (4H/1D). Operar long aquí equivale a ir en contra del flujo institucional. DESCARTADO.`,
        score: 0
      });
    }
    if (bearDir && htfBull) {
      messages.push({
        type: 'invalid', category: 'CONTRA HTF',
        icon: '✖',
        message: `Estructura LTF bajista CONTRA HTF alcista (4H/1D). El mercado mayor sigue comprando — short de baja probabilidad. DESCARTADO.`,
        score: 0
      });
    }

    // ──────────────────────────────────────────
    // 🔵 CONTEXTO NEUTRAL (datos informativos)
    // ──────────────────────────────────────────

    // Balanced OB + FVG + BOS — waiting for entry trigger
    if (s.hasOB && s.hasFVG && s.hasBOS && s.signalCount === 0) {
      messages.push({
        type: 'neutral', category: 'PRE-SETUP',
        icon: '◎',
        message: `Estructura pre-setup detectada: OB + FVG + BOS presentes. Aguardando formación de señal de entrada con confirmación de vela. Modo observación.`,
        score
      });
    }

    // Liquidity hunt scenario
    if (s.liqCount >= 3 && s.volHigh) {
      messages.push({
        type: 'neutral', category: 'HUNT DE LIQUIDEZ',
        icon: '◎',
        message: `${s.liqCount} zonas de liquidez activas con volumen alto — posible barrido institucional en curso. No perseguir rupturas, esperar reacción confirmada.`,
        score
      });
    }

    // Hard Filter directional gate diagnostic
    if (s.gateAllowShort && !s.gateAllowLong) {
      const patInfo = s.patternLabels && s.patternLabels.length > 0 ? ` | Confluencia sec.: ${s.patternLabels.join(', ')}` : '';
      messages.push({
        type: 'neutral', category: 'FILTRO SHORT ACTIVO',
        icon: '🛡️',
        message: `Filtro Prioritario (1.000 velas): Tendencia Bajista + Volumen Vendedor (${(100 - parseFloat(s.buyPressure || 50)).toFixed(1)}%). Señales LONG prohibidas — buscando entradas SHORT.${patInfo}`,
        score
      });
    } else if (s.gateAllowLong && !s.gateAllowShort) {
      const patInfo = s.patternLabels && s.patternLabels.length > 0 ? ` | Confluencia sec.: ${s.patternLabels.join(', ')}` : '';
      messages.push({
        type: 'neutral', category: 'FILTRO LONG ACTIVO',
        icon: '🛡️',
        message: `Filtro Prioritario (1.000 velas): Tendencia Alcista + Volumen Comprador (${s.buyPressure}%). Señales SHORT prohibidas — buscando entradas LONG.${patInfo}`,
        score
      });
    } else if (s.gateBlockReason) {
      messages.push({
        type: 'warning', category: 'FILTRO BLOQUEADO',
        icon: '🛡️',
        message: s.gateBlockReason,
        score: 0
      });
    }

    // General structure context
    if (messages.length === 0) {
      const dir = bullDir ? 'alcista' : bearDir ? 'bajista' : 'neutral';
      messages.push({
        type: 'neutral', category: 'ANÁLISIS',
        icon: '◎',
        message: `Estructura ${dir} en ${currentTimeframe} | HTF 4H: ${s.htf4h} · 1D: ${s.htf1d} | Zona: ${s.pdZone === 'premium' ? 'Premium' : s.pdZone === 'discount' ? 'Descuento' : 'Equilibrio'} | OBs: ${s.obCount} · FVGs: ${s.fvgCount}.`,
        score
      });
    }

    return messages;
  }


  /** Applies a single diagnostic entry to the DOM with fade animation. */
  function applyTickerEntry(entry) {
    const msgEl    = document.getElementById('tickerMessage');
    const dotEl    = document.getElementById('tickerStatusDot');
    const labelEl  = document.getElementById('tickerLabel');
    const badgeEl  = document.getElementById('tickerScoreBadge');
    const iconEl   = document.getElementById('tickerScoreIcon');
    const valueEl  = document.getElementById('tickerScoreValue');

    if (!msgEl) return;

    // Fade out
    msgEl.style.opacity = '0';
    msgEl.style.transform = 'translateY(-5px)';

    setTimeout(() => {
      // Update content
      msgEl.textContent = entry.message;

      // Remove old type classes and apply new ones
      ['valid','warning','invalid','neutral'].forEach(c => {
        msgEl.classList.remove(c);
        dotEl.classList.remove(c);
        labelEl.classList.remove(c);
        badgeEl.classList.remove(c);
      });

      msgEl.classList.add(entry.type);
      dotEl.classList.add(entry.type);
      labelEl.classList.add(entry.type);
      badgeEl.classList.add(entry.type);

      // Label text by category
      const CATEGORY_LABELS = {
        valid:   'CONFLUENCIA',
        warning: 'ALERTA',
        invalid: 'DESCARTE',
        neutral: 'ANÁLISIS',
      };
      labelEl.textContent = entry.category || CATEGORY_LABELS[entry.type] || 'DIAGNÓSTICO';

      // Score badge
      const scoreMap = {
        valid:   { icon: '✔', text: entry.score >= 6 ? `ALTA ${entry.score}` : `MED ${entry.score}` },
        warning: { icon: '△', text: `CF ${entry.score}` },
        invalid: { icon: '✖', text: 'DESCARTAR' },
        neutral: { icon: '◎', text: 'ESPERAR' },
      };
      const badge = scoreMap[entry.type] || { icon: '—', text: '—' };
      iconEl.textContent  = badge.icon;
      valueEl.textContent = badge.text;

      // Fade in
      msgEl.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
      msgEl.style.opacity    = '1';
      msgEl.style.transform  = 'translateY(0)';
    }, 220);
  }

  /** Refreshes the message queue and advances to next message. Called on timer. */
  function rotateTicker() {
    if (_activeAssetMode === 'VOO') return;
    _tickerMessages = buildDiagnosticMessages();
    if (_tickerMessages.length === 0) return;

    // Prioritize: always start with valid > warning > invalid > neutral if present
    // Sort: valid first, then warning, then invalid, then neutral
    const order = { valid: 0, warning: 1, invalid: 2, neutral: 3 };
    _tickerMessages.sort((a, b) => order[a.type] - order[b.type]);

    // Cycle through messages: first call always index 0, then advance
    if (!_tickerInitialized) {
      _tickerIndex = 0;
      _tickerInitialized = true;
    } else {
      _tickerIndex = (_tickerIndex + 1) % _tickerMessages.length;
    }

    applyTickerEntry(_tickerMessages[_tickerIndex]);
  }

  /** Starts the ticker rotation engine. Called once on init. */
  function initDiagnosticTicker() {
    // Initial placeholder render
    applyTickerEntry({
      type: 'neutral', category: 'SISTEMA',
      icon: '◎',
      message: '⚙ Cargando datos de mercado — conectando con Binance en tiempo real...',
      score: 0
    });

    // Refresh every 9 seconds
    _tickerTimer = setInterval(rotateTicker, 10000);
  }

  // Bootstrap ticker on load
  initDiagnosticTicker();



  // ===== 🔊 SIGNAL SOUNDS — distinct tones per confluence level =====
  // playSignalSound(confidence) — 'high' | 'medium' | 'low'
  function playSignalSound(confidence) {
    if (localStorage.getItem('sound_muted') === 'true') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume();

      // ── Shared helpers ───────────────────────────────────────────────
      function playDing(startTime, freq, duration, gainVal, oscType = 'sine') {
        const osc      = ctx.createOscillator();
        const gainNode = ctx.createGain();
        const dist     = ctx.createWaveShaper();
        const curve    = new Float32Array(256);
        for (let i = 0; i < 256; i++) {
          const x = (i * 2) / 256 - 1;
          curve[i] = (Math.PI + 80) * x / (Math.PI + 80 * Math.abs(x));
        }
        dist.curve    = curve;
        osc.connect(dist);
        dist.connect(gainNode);
        gainNode.connect(ctx.destination);
        osc.type = oscType;
        osc.frequency.setValueAtTime(freq, startTime);
        gainNode.gain.setValueAtTime(0, startTime);
        gainNode.gain.linearRampToValueAtTime(gainVal, startTime + 0.008);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
        osc.start(startTime);
        osc.stop(startTime + duration);
      }

      function playRattle(startTime, duration, gainVal) {
        const bufSize = Math.floor(ctx.sampleRate * duration);
        const buf     = ctx.createBuffer(1, bufSize, ctx.sampleRate);
        const data    = buf.getChannelData(0);
        for (let i = 0; i < bufSize; i++) {
          data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.015));
        }
        const src       = ctx.createBufferSource();
        const gainNode  = ctx.createGain();
        const filter    = ctx.createBiquadFilter();
        filter.type     = 'bandpass';
        filter.frequency.value = 4000;
        filter.Q.value  = 0.8;
        src.buffer      = buf;
        src.connect(filter);
        filter.connect(gainNode);
        gainNode.connect(ctx.destination);
        gainNode.gain.setValueAtTime(gainVal, startTime);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
        src.start(startTime);
      }

      const t = ctx.currentTime + 0.05;
      const lvl = (confidence || 'low').toLowerCase();

      if (lvl === 'high') {
        // 🟢 ALTA — classic full cha-ching: 4 ascending dings + rattles (loud & celebratory)
        playDing(t,        1047, 0.55, 0.35); // Do5
        playRattle(t,      0.08, 0.12);
        playDing(t + 0.13, 1319, 0.55, 0.30); // Mi5
        playRattle(t+0.13, 0.08, 0.10);
        playDing(t + 0.26, 1568, 0.80, 0.55); // Sol5 — the big one 💰
        playRattle(t+0.26, 0.12, 0.18);
        playDing(t + 0.38, 2093, 0.50, 0.20); // Do6 sparkle
        playRattle(t+0.38, 0.06, 0.08);

      } else if (lvl === 'medium') {
        // 🟡 MEDIA — 2 smooth bell dings, mid-range, moderate volume
        playDing(t,        880,  0.60, 0.28); // La4 — warm bell
        playDing(t + 0.18, 1109, 0.70, 0.22); // Re5 — softer second bell
        playRattle(t+0.18, 0.06, 0.06);

      } else {
        // 🔵 BAJA — 1 single soft low-pitched blip, barely intrusive
        playDing(t,  660, 0.45, 0.14, 'triangle'); // Mi4 — quiet & round
      }

    } catch (e) {
      console.warn('Signal audio unavailable:', e);
    }
  }

  // Legacy alias kept for any external callers
  function playMoneySound() { playSignalSound('high'); }

  // =========================================================================
  // CENTINELA DE NOTICIAS BTCUSDT & LABORATORIO BACKTESTING (P1 / P2 / P3)
  // =========================================================================
  let _lastBacktestReport = null;
  let _customHypothesesList = [];
  let _inspectedLabTrade = null;
  const _liveLevelsByTf = {};
  let _lastLiveRadarUpdateMs = 0;

  function buildLiveLevelsForTf(targetTf) {
    const macroZones = (htfAnalysis && htfAnalysis.macroMap && htfAnalysis.macroMap.zones) || [];
    const cArr = candleData[targetTf] || [];
    const recentIntraday = (candleData['1m'] && candleData['1m'].length > 0)
      ? candleData['1m'].slice(-180)
      : cArr.slice(-80);
    if (_liveLevelsByTf[targetTf]) {
      _liveLevelsByTf[targetTf].macroZones = macroZones;
      _liveLevelsByTf[targetTf].recentCandles = recentIntraday;
      return _liveLevelsByTf[targetTf];
    }
    if (!cArr || cArr.length < 50 || typeof SMC === 'undefined') return { macroZones, recentCandles: recentIntraday };
    const st = SMC.analyzeStructure(cArr, targetTf);
    const lvls = {
      structure: st,
      obs: SMC.detectOrderBlocks(cArr, st),
      fvgs: SMC.detectFVG(cArr),
      liquidity: SMC.detectLiquidity(cArr, st),
      pd: SMC.calculatePremiumDiscount(cArr, st),
      volume: SMC.analyzeVolume(cArr),
      macroZones,
      recentCandles: recentIntraday
    };
    _liveLevelsByTf[targetTf] = lvls;
    return lvls;
  }

  function refreshLiveAnalysisAheadRadar(livePrice) {
    if (!_lastBacktestReport || !_lastBacktestReport.liveEvidence || typeof BacktestLab === 'undefined' || !BacktestLab.evaluateAheadLevels) {
      return;
    }
    const nowMs = Date.now();
    if (nowMs - _lastLiveRadarUpdateMs < 900) return;
    _lastLiveRadarUpdateMs = nowMs;

    const targetTf = _lastBacktestReport.timeframe || '15m';
    const tfCandles = candleData[targetTf] || [];
    const price = Number(livePrice) > 0
      ? Number(livePrice)
      : (tfCandles.length > 0 ? tfCandles[tfCandles.length - 1].close : 0);
    if (!price) return;

    const liveLevels = buildLiveLevelsForTf(targetTf);
    const ev = _lastBacktestReport.liveEvidence;

    // If live price crossed the chart's Equilibrium line (Discount <-> Premium) or Structure Trend changed,
    // immediately recompute the full Verdict Card so the diagnosis never lags behind the chart!
    if (liveLevels && ev && ev.fingerprint) {
      const livePdPos = (liveLevels.pd && typeof liveLevels.pd.equilibrium === 'number')
        ? (price > liveLevels.pd.equilibrium ? 'premium' : price < liveLevels.pd.equilibrium ? 'discount' : 'equilibrium')
        : ev.fingerprint.pdPosition;
      const liveTrend = (liveLevels.structure && liveLevels.structure.trend) || ev.fingerprint.swingTrend;
      if (livePdPos !== ev.fingerprint.pdPosition || liveTrend !== ev.fingerprint.swingTrend) {
        executeBacktestSuite(targetTf);
        return;
      }
    }

    const rawRadar = BacktestLab.evaluateAheadLevels(price, liveLevels, null, null);
    const radar = (BacktestLab.attachReachProbabilities && ev.excursionModel)
      ? BacktestLab.attachReachProbabilities(rawRadar, ev.excursionModel)
      : rawRadar;
    ev.aheadRadar = radar;

    const nearestKey = radar.nearest ? radar.nearest.key : null;
    const nearestAboveKey = radar.nearestAbove ? radar.nearestAbove.key : null;
    const nearestBelowKey = radar.nearestBelow ? radar.nearestBelow.key : null;

    if (Array.isArray(ev.triggerBreakdown)) {
      ev.triggerBreakdown.forEach(tr => {
        const lvl = radar.byKey[tr.id] || null;
        tr.liveLevel = lvl;
        tr.isPrimaryAhead = nearestKey === tr.id || !!(lvl && lvl.side === 'inside');
        tr.isImmediateAhead = tr.isPrimaryAhead || nearestAboveKey === tr.id || nearestBelowKey === tr.id;
      });

      ev.triggerBreakdown.sort((a, b) => {
        if (a.isPrimaryAhead !== b.isPrimaryAhead) return a.isPrimaryAhead ? -1 : 1;
        if (a.isImmediateAhead !== b.isImmediateAhead) return a.isImmediateAhead ? -1 : 1;
        if (a.liveLevel && !b.liveLevel) return -1;
        if (!a.liveLevel && b.liveLevel) return 1;
        return (b.avgR - a.avgR) || (b.winRate - a.winRate);
      });
    }

    // Fast DOM update of the Live Radar & Trigger Playbook inside Analysis tab (and modal if open)
    const radarWrap = document.getElementById('labLiveRadarMount');
    if (radarWrap) radarWrap.innerHTML = buildAheadRadarCardHtml(ev, targetTf);
    const trigWrap = document.getElementById('labLiveTriggersMount');
    if (trigWrap) trigWrap.innerHTML = buildSidebarTriggersRowsHtml(ev);

    const modalOverlay = document.getElementById('labModalOverlay');
    if (modalOverlay && modalOverlay.classList.contains('visible')) {
      const modalTrigBody = document.getElementById('labModalTriggersTbody');
      if (modalTrigBody) modalTrigBody.innerHTML = buildModalTriggersRowsHtml(ev);
    }
  }

  function renderNewsSentinelUI() {
    if (typeof NewsSentinel === 'undefined') return;
    const rep = NewsSentinel.getReport();
    const volBadge = document.getElementById('sentinelVolBadge');
    const confBox = document.getElementById('sentinelConfluencesBox');
    const eventsEl = document.getElementById('sentinelEventsList');

    if (!rep || !rep.confluences) {
      if (confBox) {
        confBox.innerHTML = '<div class="no-signals" style="padding:6px 0;">Sin datos del centinela aún. Presiona <b>↻ Escanear</b>.</div>';
      }
      return;
    }

    if (volBadge) {
      const regLabel = rep.volatilityRegime === 'extreme' ? 'EXTREMA' : rep.volatilityRegime === 'elevated' ? 'ALTA' : rep.volatilityRegime === 'low' ? 'BAJA' : 'NORMAL';
      volBadge.textContent = `${rep.dailyVolatilityIndex}/100 · ${regLabel}`;
      volBadge.className = `sentinel-vol-badge regime-${rep.volatilityRegime}`;
    }

    const { p1, p2, p3 } = rep.confluences;
    const biasColor = rep.netBias === 'bullish' ? '#00e676' : rep.netBias === 'bearish' ? '#ff7b72' : '#d29922';
    const biasTxt = rep.netBias === 'bullish' ? '↑ ALCISTA' : rep.netBias === 'bearish' ? '↓ BAJISTA' : '↔ NEUTRAL';

    if (confBox) {
      const p3Sample = [...(p3.bullishItems || []), ...(p3.bearishItems || []), ...(p3.neutralItems || [])].slice(0, 3);
      confBox.innerHTML = `
        <div class="sentinel-bias-row">
          <span>Sesgo Neto Noticias Hoy: <b style="color:${biasColor};">${biasTxt}</b></span>
          <span style="font-size:10px;color:var(--text-muted);">Directas: <b>${rep.counts.direct}</b> · Macro: <b>${rep.counts.indirect}</b></span>
        </div>
        <div class="priority-stack" style="margin-top:6px;">
          <div class="priority-row">
            <span class="priority-tag ${p1.volatilityLock ? 'p1-counter' : p1.dominantBias !== 'neutral' ? 'p1-aligned' : 'p1-partial'}">P1 NEWS</span>
            <span style="color:var(--text-primary);font-size:11px;">${p1.lockReason || p1.badge} ${p1.headlines && p1.headlines[0] ? `— ${p1.headlines[0].slice(0, 58)}...` : ''}</span>
          </div>
          <div class="priority-row">
            <span class="priority-tag p2">P2 NEWS</span>
            <span style="color:var(--text-secondary);font-size:11px;">${p2.label} (${p2.activeDriversCount} drivers activos)</span>
          </div>
          <div class="priority-row">
            <span class="priority-tag p3">P3 NEWS</span>
            <span style="color:var(--text-muted);font-size:11px;">${p3Sample.length > 0 ? p3Sample.join(' · ') : 'Sin confluencias P3 secundarias'}</span>
          </div>
        </div>
      `;
    }

    if (eventsEl) {
      const allEvents = rep.events || [];
      const showAll = eventsEl.dataset.expanded === '1';
      const visibleEvents = showAll ? allEvents.slice(0, 14) : allEvents.slice(0, 5);
      if (visibleEvents.length === 0) {
        eventsEl.innerHTML = '<div class="no-signals" style="padding:6px 0;">Sin titulares macro o BTC de alta volatilidad en las últimas 24h.</div>';
      } else {
        const itemsHtml = visibleEvents.map(ev => {
          const pClass = ev.priority === 'P1' ? 'p1-counter' : ev.priority === 'P2' ? 'p2' : 'p3';
          const chBadge = ev.channel === 'direct'
            ? '<span class="sentinel-ch-tag direct">BTC DIRECTO</span>'
            : '<span class="sentinel-ch-tag indirect">USD MACRO</span>';
          const bIcon = ev.bias === 'bullish' ? '🟢 ↑' : ev.bias === 'bearish' ? '🔴 ↓' : '🟡 ↔';
          return `
            <div class="sentinel-event-item">
              <div class="sentinel-ev-top">
                <span class="priority-tag ${pClass}">${ev.priority}</span>
                ${chBadge}
                <span style="margin-left:auto;font-size:10px;color:var(--text-secondary);">${bIcon} Vol ${ev.volatilityScore}</span>
              </div>
              <div class="sentinel-ev-title">${ev.title}</div>
              <div class="sentinel-ev-meta">${ev.source} · ${ev.summary || ev.tag}</div>
            </div>
          `;
        }).join('');
        const moreBtnHtml = allEvents.length > 5
          ? `<button type="button" class="btn-mini-action" style="width:100%;margin-top:4px;" onclick="const el=document.getElementById('sentinelEventsList');el.dataset.expanded=el.dataset.expanded==='1'?'0':'1';window._refreshSentinelList&&window._refreshSentinelList();">
              ${showAll ? '▲ Mostrar solo top 5 catalizadores' : `▼ Ver los ${Math.min(14, allEvents.length)} catalizadores detectados`}
            </button>`
          : '';
        eventsEl.innerHTML = itemsHtml + moreBtnHtml;
      }
    }
  }
  window._refreshSentinelList = renderNewsSentinelUI;

  function renderLearnedRulesUI() {
    if (typeof BacktestLab === 'undefined') return;
    const profile = BacktestLab.getLearnedProfile();
    const sidebarSlots = document.getElementById('learnedRulesSlotsHtml');
    const modalBanner = document.getElementById('labModalLearnedBanner');

    const tierNames = {
      p1: 'Tendencia / Volumen',
      p2: 'Horario / Zona / R:R',
      p3: 'Confirmación / Vela'
    };

    const activeKeys = ['p1', 'p2', 'p3'].filter(k => profile[k]);

    if (activeKeys.length === 0) {
      const emptyMsg = `<div class="learned-slot empty">Usando configuración estándar (ningún filtro extra bloqueando señales).</div>`;
      if (sidebarSlots) sidebarSlots.innerHTML = emptyMsg;
      if (modalBanner) modalBanner.innerHTML = '';
      return;
    }

    const html = activeKeys.map(tierKey => {
      const item = profile[tierKey];
      const tierUpper = tierKey.toUpperCase();
      const wrTxt = item.metrics ? `${item.metrics.winRate}% acierto histórico` : 'Activo';
      return `
        <div class="learned-slot active-${tierKey}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span><b>🛡️ ${tierNames[tierKey]}:</b> ${item.summary}</span>
            <button type="button" class="btn-slot-clear" onclick="window.clearLearnedRuleTier('${tierUpper}')" title="Desactivar este filtro">✕ Quitar</button>
          </div>
          <div style="font-size:10px;color:var(--text-muted);margin-top:2px;">Filtro activo: ${item.name} (${wrTxt})</div>
        </div>
      `;
    }).join('');

    if (sidebarSlots) sidebarSlots.innerHTML = html;
    if (modalBanner) {
      modalBanner.innerHTML = `
        <div class="lab-active-filters-box">
          <div style="font-size:11.5px;font-weight:700;color:#00e676;margin-bottom:6px;">🛡️ Filtros Estadísticos Aplicados Actualmente a tus Señales en Vivo:</div>
          <div class="learned-modal-grid">${html}</div>
        </div>
      `;
    }
  }

  async function executeBacktestSuite(tf) {
    if (typeof BacktestLab === 'undefined') return;
    const targetTf = tf || '15m';
    const sidebarContainer = document.getElementById('btSidebarResultsList');
    const modalContainer = document.getElementById('labModalResultsContainer');

    if (sidebarContainer && !_lastBacktestReport) {
      sidebarContainer.innerHTML = `<div class="no-signals">⏳ Analizando las últimas 1.000 velas reales de ${targetTf}...</div>`;
    }
    if (modalContainer && !_lastBacktestReport) {
      modalContainer.innerHTML = `<div class="no-signals">⏳ Extrayendo evidencia histórica en ${targetTf}...</div>`;
    }

    let candles = candleData[targetTf];
    if (!candles || candles.length < 150) {
      try {
        const resp = await fetch(`https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=${targetTf}&limit=${MAX_CANDLES}`);
        const data = await resp.json();
        const nowMs = Date.now();
        candles = Array.isArray(data)
          ? data.map(k => ({
              time: Math.floor(k[0] / 1000),
              open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
              closed: Number(k[6]) <= nowMs
            }))
          : [];
        candleData[targetTf] = candles;
      } catch (e) {
        candles = [];
      }
    }

    await new Promise(r => setTimeout(r, 20));

    const liveLevels = buildLiveLevelsForTf(targetTf);
    const currentPrice = candles && candles.length > 0 ? candles[candles.length - 1].close : 0;

    const report = BacktestLab.runSuite(candles, {
      timeframe: targetTf,
      customHypotheses: _customHypothesesList,
      currentPrice,
      liveLevels
    });
    _lastBacktestReport = report;

    renderBacktestResults(report);
  }

  function syncInspectedCaseBannerUI() {
    const banner = document.getElementById('inspectedCaseBanner');
    const infoEl = document.getElementById('inspectedCaseInfo');
    if (!banner || !infoEl) return;

    if (!_inspectedLabTrade || _inspectedLabTrade.timeframe !== currentTimeframe) {
      banner.style.display = 'none';
      return;
    }

    const it = _inspectedLabTrade;
    const recent = (_lastBacktestReport && _lastBacktestReport.liveEvidence && _lastBacktestReport.liveEvidence.analogues)
      ? (_lastBacktestReport.liveEvidence.analogues.recentTrades || [])
      : [];
    const total = recent.length;
    const posTxt = typeof it.caseIndex === 'number' && total > 0 ? ` (${it.caseIndex + 1}/${total})` : '';
    const isWin = it.result === 'win';
    const resTxt = `${isWin ? '✅' : '❌'} ${it.rMultiple >= 0 ? '+' : ''}${it.rMultiple}R`;
    const dirCol = it.type === 'long' ? '#00e676' : '#ff7b72';

    infoEl.innerHTML = `🔬 <b>Caso${posTxt}:</b> <span style="color:${dirCol};font-weight:800;">${it.type.toUpperCase()}</span> · ${it.triggerLabel.split(' (')[0]} · <span style="color:var(--text-muted);">${it.entryTimeCL} CL</span> · <b style="color:${isWin ? '#00e676' : '#ff7b72'};">${resTxt}</b>`;
    banner.style.display = 'inline-flex';
  }

  window.clearInspectedLabTrade = function (opts = {}) {
    if (!_inspectedLabTrade) return;
    _inspectedLabTrade = null;
    syncInspectedCaseBannerUI();
    runAnalysis(currentTimeframe);

    // Smoothly return chart viewport back to live right-edge candles unless suppressed
    if (!opts.keepViewport && chart) {
      const candles = candleData[currentTimeframe] || [];
      if (candles.length > 200) {
        chart.timeScale().setVisibleLogicalRange({
          from: Math.max(0, candles.length - 180),
          to: candles.length + 6
        });
      } else if (candles.length > 0) {
        chart.timeScale().fitContent();
      }
    }

    if (_lastBacktestReport) {
      renderBacktestResults(_lastBacktestReport);
    }
  };

  window.stepInspectedLabTrade = function (delta) {
    if (!_lastBacktestReport || !_lastBacktestReport.liveEvidence) return;
    const recent = _lastBacktestReport.liveEvidence.analogues.recentTrades || [];
    if (recent.length === 0) return;
    const curIdx = _inspectedLabTrade && typeof _inspectedLabTrade.caseIndex === 'number' ? _inspectedLabTrade.caseIndex : 0;
    const nextIdx = (curIdx + delta + recent.length) % recent.length;
    window.inspectLabTradeOnChart(nextIdx);
  };

  window.reopenLabCasesModal = function () {
    const labModalOverlay = document.getElementById('labModalOverlay');
    if (labModalOverlay) {
      labModalOverlay.classList.add('visible');
      if (_lastBacktestReport) renderBacktestResults(_lastBacktestReport);
    }
  };

  window.inspectLabTradeOnChart = function (tradeIdx) {
    if (!_lastBacktestReport || !_lastBacktestReport.liveEvidence) return;
    const recent = _lastBacktestReport.liveEvidence.analogues.recentTrades || [];
    const t = recent[tradeIdx];
    if (!t) return;

    const targetTf = _lastBacktestReport.timeframe || '15m';

    // Toggle OFF if user clicks the same active case button again!
    if (
      _inspectedLabTrade &&
      _inspectedLabTrade.entryTime === t.entryTime &&
      _inspectedLabTrade.type === t.type &&
      _inspectedLabTrade.timeframe === targetTf
    ) {
      window.clearInspectedLabTrade();
      return;
    }

    _inspectedLabTrade = { ...t, timeframe: targetTf, caseIndex: tradeIdx };

    // Close modal & mobile hub if open so user sees the chart immediately
    const labModalOverlay = document.getElementById('labModalOverlay');
    if (labModalOverlay) labModalOverlay.classList.remove('visible');
    const appContainerEl = document.getElementById('appContainer');
    if (appContainerEl && appContainerEl.classList.contains('mobile-hub-open')) {
      appContainerEl.classList.remove('mobile-hub-open');
    }

    // Switch timeframe if needed
    if (currentTimeframe !== targetTf) {
      currentTimeframe = targetTf;
      document.querySelectorAll('.timeframe-selector button').forEach(b => {
        b.classList.toggle('active', b.dataset.tf === targetTf);
      });
      displayTimeframe(targetTf);
    } else {
      runAnalysis(currentTimeframe);
    }

    syncInspectedCaseBannerUI();
    renderBacktestResults(_lastBacktestReport);

    // Scroll chart timeScale smoothly around the inspected historical setup
    const candles = candleData[targetTf] || [];
    const barIdx = candles.findIndex(c => c.time >= t.entryTime);
    if (barIdx !== -1 && chart) {
      const exitIdx = t.exitTime ? candles.findIndex(c => c.time >= t.exitTime) : barIdx + 12;
      const center = Math.round((barIdx + (exitIdx > barIdx ? exitIdx : barIdx + 10)) / 2);
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, center - 45),
        to: Math.min(candles.length + 5, center + 45)
      });
    }
  };

  function buildAheadRadarCardHtml(ev, tfLabel) {
    const radar = ev && ev.aheadRadar ? ev.aheadRadar : null;
    if (!radar || !radar.currentPrice) return '';

    const getTriggerWR = (key) => {
      const found = (ev.triggerBreakdown || []).find(t => t.id === key);
      if (!found || found.trades < 1) return 'Sin muestra';
      return `${found.winRate}% acierto (${found.wins}/${found.trades})`;
    };

    const fmtLevelLine = (item, roleLabel) => {
      if (!item) {
        return `
          <div class="lab-ahead-slot is-empty">
            <span class="lab-ahead-role">${roleLabel}</span>
            <span class="lab-ahead-none">Sin nivel cercano detectado</span>
          </div>
        `;
      }
      const priceSpan = Math.abs(item.top - item.bottom) > 0.5
        ? `$${fp(item.bottom)} – $${fp(item.top)}`
        : `$${fp(item.price)}`;
      const distBadge = item.side === 'inside'
        ? '<span class="lab-dist-pill inside">⚡ EN ZONA AHORA</span>'
        : `<span class="lab-dist-pill ${item.side}">${item.side === 'above' ? '↑' : '↓'} a ${item.distPct}% ($${fp(item.dist)})</span>`;
      const wrInfo = getTriggerWR(item.key);

      let reachHtml = '';
      if (typeof item.reachProbPct === 'number') {
        const p = item.reachProbPct;
        const hLbl = item.reachHorizonLabel || '4h';
        const reachCol = p >= 65 ? '#00e5ff' : p >= 40 ? '#ffd740' : '#8b949e';
        const reachTxt = item.side === 'inside' ? '100% (Tocando)' : `${p}%`;
        reachHtml = `
          <div class="lab-reach-row" title="Frecuencia empírica en las últimas 1.000 velas en que BTC recorrió esta distancia dentro de las próximas ${hLbl} bajo condiciones similares">
            <div class="lab-reach-top">
              <span>🎯 Prob. alcance (${hLbl}):</span>
              <span class="lab-reach-val" style="color:${reachCol};">${reachTxt}</span>
            </div>
            <div class="lab-reach-track">
              <div class="lab-reach-fill" style="width:${Math.max(4, Math.min(100, p))}%;background:${reachCol};"></div>
            </div>
          </div>
        `;
      }

      return `
        <div class="lab-ahead-slot ${item.side === 'inside' ? 'is-inside' : ''}">
          <div class="lab-ahead-slot-top">
            <span class="lab-ahead-role">${roleLabel}</span>
            ${distBadge}
          </div>
          <div class="lab-ahead-slot-main">
            <span class="chart-tag-pill" style="--tag-col:${item.color};">${item.tag}</span>
            <span class="lab-ahead-price">${priceSpan}</span>
          </div>
          ${reachHtml}
          <div class="lab-ahead-slot-sub">🛡️ Acierto al operar: <b>${wrInfo}</b></div>
        </div>
      `;
    };

    return `
      <div class="lab-live-radar-card">
        <div class="lab-radar-header">
          <span>📡 <b>EN VIVO:</b> Niveles por delante (${tfLabel})</span>
          <span class="lab-radar-live-price"><span class="live-pulse-dot"></span>$${fp(radar.currentPrice)}</span>
        </div>
        ${radar.activeZone ? fmtLevelLine(radar.activeZone, '🎯 Precio tocando ahora mismo') : ''}
        <div class="lab-ahead-grid">
          ${fmtLevelLine(radar.nearestAbove, '🔼 Por arriba (si sube)')}
          ${fmtLevelLine(radar.nearestBelow, '🔽 Por abajo (si cae)')}
        </div>
      </div>
    `;
  }

  function buildSidebarTriggersRowsHtml(ev) {
    return (ev.triggerBreakdown || []).map(tr => {
      const barColor = tr.trades < 2 ? '#484f58' : tr.winRate >= 55 ? '#00e676' : tr.winRate >= 45 ? '#ffd700' : '#ff7b72';
      const badgeTxt = tr.trades < 2
        ? (tr.trades === 1 ? `${tr.winRate}% acierto (1/1)` : 'Sin muestra (0)')
        : `${tr.winRate}% acierto (${tr.wins}/${tr.trades})`;
      const tagCol = tr.color || '#58a6ff';

      let liveAheadPill = '';
      if (tr.liveLevel) {
        const tfOrigin = tr.liveLevel.sourceTf ? ` · Macro ${tr.liveLevel.sourceTf.toUpperCase()}` : '';
        if (tr.liveLevel.side === 'inside') {
          liveAheadPill = `<span class="lab-trigger-live-pill inside" title="El precio actual está tocando este nivel ahora mismo">⚡ EN ZONA AHORA${tfOrigin}</span>`;
        } else if (tr.isPrimaryAhead) {
          liveAheadPill = `<span class="lab-trigger-live-pill primary" title="Distancia desde el precio actual hasta este nivel">${tr.liveLevel.side === 'above' ? '↑' : '↓'} MÁS CERCANO · a ${tr.liveLevel.distPct}%${tfOrigin}</span>`;
        } else if (tr.isImmediateAhead) {
          liveAheadPill = `<span class="lab-trigger-live-pill ahead" title="Distancia desde el precio actual hasta este nivel">${tr.liveLevel.side === 'above' ? '↑ Arriba' : '↓ Abajo'} · a ${tr.liveLevel.distPct}%${tfOrigin}</span>`;
        } else {
          liveAheadPill = `<span class="lab-trigger-live-pill subtle" title="Distancia desde el precio actual hasta este nivel">${tr.liveLevel.side === 'above' ? '↑' : '↓'} a ${tr.liveLevel.distPct}%${tfOrigin}</span>`;
        }
      } else {
        liveAheadPill = `<span class="lab-trigger-live-pill subtle" style="opacity:0.55;">Mitigado en vivo</span>`;
      }

      return `
        <div class="lab-stat-bar-row ${tr.isPrimaryAhead ? 'is-ahead-primary' : tr.isImmediateAhead ? 'is-ahead-near' : ''}">
          <div class="lab-stat-bar-top">
            <div class="lab-trigger-title-cluster">
              <span class="chart-tag-pill" style="--tag-col:${tagCol};">${tr.tag || tr.label}</span>
              ${liveAheadPill}
            </div>
            <b style="color:${barColor};font-size:10.5px;" title="Tasa de acierto histórica cuando el precio tocó este gatillo y dio entrada en las últimas 1.000 velas">${badgeTxt}</b>
          </div>
          <div class="lab-stat-bar-track">
            <div class="lab-stat-bar-fill" style="width:${Math.max(5, Math.min(100, tr.winRate))}%;background:${barColor};"></div>
          </div>
        </div>
      `;
    }).join('');
  }

  function buildModalTriggersRowsHtml(ev) {
    return (ev.triggerBreakdown || []).map(tr => {
      const col = tr.trades < 2 ? 'var(--text-muted)' : tr.winRate >= 55 ? '#00e676' : tr.winRate >= 45 ? '#ffd700' : '#ff7b72';
      const tagCol = tr.color || '#58a6ff';
      const advice = tr.trades < 2
        ? 'Pocas apariciones recientes'
        : tr.avgR >= 0.25
        ? '🟢 Confiable — Priorizar en tu análisis'
        : tr.avgR > 0
        ? '🟡 Rentable con confirmación'
        : '🔴 Falla frecuente — Exigir más confluencia';

      let liveAheadTxt = '<span style="color:var(--text-muted);font-size:11px;">Mitigado / Sin nivel activo</span>';
      let reachModalCell = '<span style="color:var(--text-muted);">--</span>';
      if (tr.liveLevel) {
        const tfOrigin = tr.liveLevel.sourceTf ? ` · Macro ${tr.liveLevel.sourceTf.toUpperCase()}` : '';
        if (tr.liveLevel.side === 'inside') {
          liveAheadTxt = `<span class="lab-trigger-live-pill inside">⚡ EN ZONA ($${fp(tr.liveLevel.price)}${tfOrigin})</span>`;
        } else {
          liveAheadTxt = `<span class="lab-trigger-live-pill ${tr.isImmediateAhead ? 'ahead' : 'subtle'}">${tr.liveLevel.side === 'above' ? '↑ Arriba' : '↓ Abajo'} a ${tr.liveLevel.distPct}% ($${fp(tr.liveLevel.price)}${tfOrigin})</span>`;
        }
        if (typeof tr.liveLevel.reachProbPct === 'number') {
          const rp = tr.liveLevel.reachProbPct;
          const rCol = rp >= 65 ? '#00e5ff' : rp >= 40 ? '#ffd740' : 'var(--text-secondary)';
          const hLbl = tr.liveLevel.reachHorizonLabel || '4h';
          reachModalCell = `<span style="color:${rCol};font-weight:700;">${rp}%</span> <span style="font-size:10px;color:var(--text-muted);">(${hLbl})</span>`;
        }
      }

      return `
        <tr style="${tr.isPrimaryAhead ? 'background:rgba(88, 166, 255, 0.08);' : ''}">
          <td>
            <span class="chart-tag-pill" style="--tag-col:${tagCol};">${tr.tag || tr.label}</span>
            <div style="font-size:10px;color:var(--text-muted);margin-top:2px;">${tr.shortDesc || tr.label}</div>
          </td>
          <td>${liveAheadTxt}</td>
          <td class="mono-cell">${reachModalCell}</td>
          <td class="mono-cell">${tr.trades} (${tr.wins}G / ${tr.losses}P)</td>
          <td class="mono-cell" style="color:${col};font-weight:700;">${tr.trades > 0 ? tr.winRate + '%' : '--'}</td>
          <td class="mono-cell" style="color:${tr.avgR > 0 ? '#00e676' : tr.trades > 0 ? '#ff7b72' : 'var(--text-muted)'};">${tr.trades > 0 ? (tr.avgR >= 0 ? '+' : '') + tr.avgR + 'R' : '--'}</td>
          <td style="font-size:11px;color:var(--text-secondary);">${advice}</td>
        </tr>
      `;
    }).join('');
  }

  function renderBacktestResults(report) {
    const sidebarContainer = document.getElementById('btSidebarResultsList');
    const modalContainer = document.getElementById('labModalResultsContainer');
    if (!report || !report.results) return;

    const ev = report.liveEvidence;
    const bestRecGlobal = report.bestHypothesis;
    const autoBestBtn = document.getElementById('btAutoLearnBestBtn');
    if (autoBestBtn) {
      if (bestRecGlobal) {
        autoBestBtn.disabled = false;
        autoBestBtn.style.opacity = '1';
        autoBestBtn.style.cursor = 'pointer';
        autoBestBtn.textContent = '🛡️ Activar Mejor Filtro Recomendado';
      } else {
        autoBestBtn.disabled = true;
        autoBestBtn.style.opacity = '0.48';
        autoBestBtn.style.cursor = 'not-allowed';
        autoBestBtn.textContent = '✓ Modo Estándar ya es Óptimo aquí';
      }
    }
    const profile = BacktestLab.getLearnedProfile();
    const isHypActive = (hypId) =>
      (profile.p1 && profile.p1.hypothesisId === hypId) ||
      (profile.p2 && profile.p2.hypothesisId === hypId) ||
      (profile.p3 && profile.p3.hypothesisId === hypId);

    if (!ev) {
      const noDataHtml = `<div class="no-signals">No hay suficientes velas cerradas en ${report.timeframe} para generar evidencia estadística.</div>`;
      if (sidebarContainer) sidebarContainer.innerHTML = noDataHtml;
      if (modalContainer) modalContainer.innerHTML = noDataHtml;
      return;
    }

    const postureClass =
      ev.verdict.posture === 'FAVORABLE_LONG' ? 'posture-long' :
      ev.verdict.posture === 'FAVORABLE_SHORT' ? 'posture-short' :
      ev.verdict.posture === 'CAUTION' ? 'posture-caution' : 'posture-wait';

    const anMet = ev.analogues.metrics;

    // =========================================================================
    // 1. SIDEBAR VIEW: Clear, Actionable Live Analytical Assistant
    // =========================================================================
    if (sidebarContainer) {
      const aheadRadarHtml = buildAheadRadarCardHtml(ev, report.timeframe);
      const triggersHtml = buildSidebarTriggersRowsHtml(ev);

      const recentCasesMini = (ev.analogues.recentTrades || []).slice(0, 4).map((t, idx) => {
        const isWin = t.result === 'win';
        const isCurrentlyInspected =
          _inspectedLabTrade &&
          _inspectedLabTrade.entryTime === t.entryTime &&
          _inspectedLabTrade.type === t.type &&
          _inspectedLabTrade.timeframe === report.timeframe;
        const caseTag = t.chartTag || t.triggerLabel.split(' (')[0];
        return `
          <div class="lab-case-mini-row ${isCurrentlyInspected ? 'is-inspected' : ''}">
            <div>
              <span class="lab-case-dir ${t.type}">${t.type === 'long' ? '↑ LONG' : '↓ SHORT'}</span>
              <span style="font-size:10.5px;font-weight:700;color:var(--text-primary);">${caseTag}</span>
              <div style="font-size:9.5px;color:var(--text-muted);">${t.entryTimeCL} CL · $${fp(t.entry)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span style="font-family:'JetBrains Mono',monospace;font-size:10.5px;font-weight:700;color:${isWin ? '#00e676' : '#ff7b72'};">
                ${isWin ? '✅' : '❌'} ${t.rMultiple >= 0 ? '+' : ''}${t.rMultiple}R
              </span>
              <button type="button" class="btn-jump-chart ${isCurrentlyInspected ? 'is-active' : ''}" onclick="window.inspectLabTradeOnChart(${idx})" title="${isCurrentlyInspected ? 'Desmarcar este caso del gráfico' : 'Saltar a esta vela en el gráfico'}">
                ${isCurrentlyInspected ? '✕ Salir' : '📍 Ver'}
              </button>
            </div>
          </div>
        `;
      }).join('');

      const bestRec = report.bestHypothesis;
      const bestRecCardHtml = bestRec ? `
        <div class="lab-recommended-filter-card">
          <div style="font-size:10.5px;font-weight:800;color:#ffd700;margin-bottom:3px;">💡 SUGERENCIA PARA FILTRAR TUS SEÑALES HOY</div>
          <div style="font-size:11.5px;font-weight:700;color:var(--text-primary);">${bestRec.name}</div>
          <div style="font-size:10.5px;color:var(--text-secondary);margin:3px 0 7px;line-height:1.35;">${bestRec.learning.diagnosis}</div>
          ${isHypActive(bestRec.hypothesisId)
            ? `<div style="font-size:10.5px;color:#00e676;font-weight:700;">✓ Este filtro ya está activo protegiendo tus señales</div>`
            : `<button type="button" class="btn-lab-gold" style="width:100%;" onclick="window.applyHypothesisToTier('${bestRec.hypothesisId}', '${bestRec.learning.recommendedTier}')">🛡️ Aplicar este Filtro a mis Señales</button>`
          }
        </div>
      ` : '';

      sidebarContainer.innerHTML = `
        <!-- 1. TOP PRIORITY: Verdict Card for RIGHT NOW -->
        <div class="lab-verdict-card ${postureClass}">
          <div class="lab-verdict-kicker">
            <span>ESTADO ACTUAL EN ${report.timeframe.toUpperCase()}</span>
            <span>Últimas ${ev.periodSummary.totalBars} velas (~${ev.periodSummary.spanDays}d)</span>
          </div>
          <div class="lab-verdict-headline">${ev.verdict.headline}</div>
          <div class="lab-fingerprint-chips">
            <span class="lab-fp-chip">Tendencia: <b>${ev.fingerprint.trendTxt}</b></span>
            <span class="lab-fp-chip" title="${ev.fingerprint.equilibrium ? `Equilibrio en gráfico: $${fp(ev.fingerprint.equilibrium)}` : ''}">Zona: <b style="color:${ev.fingerprint.pdPosition === 'discount' ? '#26a69a' : ev.fingerprint.pdPosition === 'premium' ? '#ef5350' : 'var(--text-primary)'};">${ev.fingerprint.pdTxt.split(' ')[0]}</b></span>
            <span class="lab-fp-chip">Vol: <b>${ev.fingerprint.volTxt}</b></span>
          </div>
          <p class="lab-verdict-summary">${ev.verdict.summary}</p>
          <ul class="lab-action-list">
            ${ev.verdict.actionBullets.map(b => `<li>${b}</li>`).join('')}
          </ul>
        </div>

        <!-- 2. Live Real-Time Ahead Levels Radar -->
        <div id="labLiveRadarMount">${aheadRadarHtml}</div>

        <!-- 3. Historical Win Rate by Trigger (Live-sorted by closest active level ahead) -->
        <div class="lab-playbook-card">
          <div class="lab-card-subtitle" style="margin-bottom:4px;">🎯 Acierto Histórico al Operar cada Gatillo (${report.timeframe})</div>
          <div style="font-size:10px;color:var(--text-muted);margin-bottom:8px;line-height:1.35;">
            Ordenados por cuál tienes más cerca ahora. A la derecha ves <b>cuántas veces ganó el trade</b> cuando el precio reaccionó en ese tipo de nivel (últimas 1.000 velas).
          </div>
          <div style="display:flex;justify-content:space-between;font-size:9px;font-weight:700;letter-spacing:0.04em;color:var(--text-muted);text-transform:uppercase;padding:0 2px 5px;border-bottom:1px solid rgba(255,255,255,0.06);margin-bottom:6px;">
            <span>Nivel · Distancia en Precio</span>
            <span>Win Rate Histórico (G/Total)</span>
          </div>
          <div id="labLiveTriggersMount">${triggersHtml}</div>
        </div>

        <!-- 4. Verifiable Past Setups on Chart -->
        ${recentCasesMini ? `
          <div class="lab-playbook-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;">
              <div class="lab-card-subtitle" style="margin-bottom:0;">🔎 Casos Reales Recientes</div>
              ${_inspectedLabTrade ? `<button type="button" class="btn-case-exit-mini" onclick="window.clearInspectedLabTrade()">✕ Salir del caso</button>` : ''}
            </div>
            <div class="lab-cases-mini-list">${recentCasesMini}</div>
          </div>
        ` : ''}

        ${bestRecCardHtml}
      `;
    }

    // =========================================================================
    // 2. FULL MODAL VIEW: Complete Statistical Playbook + Chart Jumps + Plain Filters
    // =========================================================================
    if (modalContainer) {
      const triggerRowsHtml = buildModalTriggersRowsHtml(ev);

      const sessionRowsHtml = ev.sessionBreakdown.map(sb => {
        const col = sb.trades < 2 ? 'var(--text-muted)' : sb.winRate >= 55 ? '#00e676' : sb.winRate >= 45 ? '#ffd700' : '#ff7b72';
        return `
          <tr style="${sb.isCurrent ? 'background:rgba(255,215,0,0.07);' : ''}">
            <td>
              <b>${sb.label}</b>
              ${sb.isCurrent ? '<span class="bt-verdict-badge win" style="margin-left:6px;">HORARIO ACTUAL</span>' : ''}
            </td>
            <td class="mono-cell">${sb.trades} casos</td>
            <td class="mono-cell" style="color:${col};font-weight:700;">${sb.trades > 0 ? sb.winRate + '%' : '--'}</td>
            <td class="mono-cell" style="color:${sb.avgR > 0 ? '#00e676' : sb.trades > 0 ? '#ff7b72' : 'var(--text-muted)'};">${sb.trades > 0 ? (sb.avgR >= 0 ? '+' : '') + sb.avgR + 'R' : '--'}</td>
          </tr>
        `;
      }).join('');

      const recentFullHtml = (ev.analogues.recentTrades || []).map((t, idx) => {
        const isWin = t.result === 'win';
        const isCurrentlyInspected =
          _inspectedLabTrade &&
          _inspectedLabTrade.entryTime === t.entryTime &&
          _inspectedLabTrade.type === t.type &&
          _inspectedLabTrade.timeframe === report.timeframe;
        return `
          <tr style="${isCurrentlyInspected ? 'background:rgba(255, 215, 0, 0.09);' : ''}">
            <td class="mono-cell" style="font-size:11px;">${t.entryTimeCL} CL</td>
            <td><span class="lab-case-dir ${t.type}">${t.type === 'long' ? '↑ LONG' : '↓ SHORT'}</span></td>
            <td>${t.triggerLabel}</td>
            <td style="font-size:11px;color:var(--text-secondary);">${t.sessionLabel.split(' (')[0]}</td>
            <td class="mono-cell">$${fp(t.entry)}</td>
            <td class="mono-cell" style="font-weight:700;color:${isWin ? '#00e676' : '#ff7b72'};">
              ${isWin ? '✅ Ganó' : '❌ Perdió'} (${t.rMultiple >= 0 ? '+' : ''}${t.rMultiple}R)
            </td>
            <td>
              <button type="button" class="btn-jump-chart ${isCurrentlyInspected ? 'is-active' : ''}" onclick="window.inspectLabTradeOnChart(${idx})">
                ${isCurrentlyInspected ? '✕ Dejar de ver' : '📍 Ver en gráfico'}
              </button>
            </td>
          </tr>
        `;
      }).join('');

      const filterCardsHtml = report.results.filter(r => r.hypothesisId !== 'baseline').map(r => {
        const m = r.metrics;
        const isRec = r.learning.verdict === 'recommended';
        const recTier = r.learning.recommendedTier || 'P2';
        const activeNow = isHypActive(r.hypothesisId);
        const baseWR = report.baselineMetrics ? report.baselineMetrics.winRate : 0;

        return `
          <div class="lab-filter-option-card ${isRec ? 'is-winner' : ''} ${activeNow ? 'is-active' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
              <div>
                <div style="font-weight:700;font-size:13px;color:var(--text-primary);">${r.name}</div>
                <div style="font-size:11.5px;color:var(--text-secondary);margin-top:3px;">${r.plainWhatItDoes || r.rationale}</div>
              </div>
              <span class="bt-verdict-badge ${activeNow ? 'win' : isRec ? 'win' : 'rej'}">
                ${activeNow ? '🛡️ ACTIVO EN TUS SEÑALES' : isRec ? '✓ MEJORA TU ANÁLISIS' : 'NO MEJORA AHORA'}
              </span>
            </div>

            <div class="lab-filter-metrics-strip">
              <div><span>Tasa de Acierto</span><b style="color:${m.winRate >= baseWR ? '#00e676' : '#ffd700'};">${m.winRate}%</b> <small>(antes ${baseWR}%)</small></div>
              <div><span>Ganadas / Perdidas</span><b>${m.wins}G / ${m.losses}P</b> <small>(${m.totalTrades} señales)</small></div>
              <div><span>Resultado Promedio</span><b style="color:${m.expectancyR > 0 ? '#00e676' : '#ff7b72'};">${m.expectancyR >= 0 ? '+' : ''}${m.expectancyR}R</b> <small>por trade</small></div>
              <div><span>Impacto Real</span><b style="color:${isRec ? '#00e676' : 'var(--text-muted)'};">${r.learning.plainImpact}</b></div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:8px;">
              <span style="font-size:11.5px;color:${isRec ? '#00e676' : 'var(--text-muted)'};">${r.learning.diagnosis}</span>
              ${activeNow
                ? `<button type="button" class="btn-mini-action" onclick="window.clearLearnedRuleTier('${recTier}')">Desactivar filtro</button>`
                : m.totalTrades >= 2
                ? `<button type="button" class="${isRec ? 'btn-lab-primary' : 'btn-mini-action'}" onclick="window.applyHypothesisToTier('${r.hypothesisId}', '${recTier}')">
                    ${isRec ? '🛡️ Activar este filtro en mis señales' : 'Probar filtro de todos modos'}
                  </button>`
                : ''
              }
            </div>
          </div>
        `;
      }).join('');

      modalContainer.innerHTML = `
        <!-- STEP 1: LIVE CONTEXT DIAGNOSIS -->
        <div class="lab-verdict-card ${postureClass}" style="margin-bottom:16px;">
          <div class="lab-verdict-kicker">
            <span>1. DIAGNÓSTICO DE TU ESCENARIO ACTUAL (${report.timeframe.toUpperCase()})</span>
            <span>Período analizado: ${ev.periodSummary.fromCL} CL ➔ ${ev.periodSummary.toCL} CL (${ev.periodSummary.totalBars} velas reales)</span>
          </div>
          <div class="lab-verdict-headline" style="font-size:16px;">${ev.verdict.headline}</div>
          <div class="lab-fingerprint-chips" style="margin:8px 0;">
            <span class="lab-fp-chip">Estructura: <b>${ev.fingerprint.trendTxt} (${ev.fingerprint.emaTxt})</b></span>
            <span class="lab-fp-chip">Zona Precio: <b>${ev.fingerprint.pdTxt}</b></span>
            <span class="lab-fp-chip">Flujo Volumen: <b>${ev.fingerprint.volTxt}</b></span>
            <span class="lab-fp-chip">Sesión Actual: <b>${ev.fingerprint.sessionLabel}</b></span>
          </div>
          <p class="lab-verdict-summary" style="font-size:12.5px;">${ev.verdict.summary}</p>

          <div class="lab-kpi-strip">
            <div class="lab-kpi-box">
              <span class="lab-kpi-label">Acierto en Escenarios Similares</span>
              <span class="lab-kpi-val" style="color:${anMet.winRate >= 52 ? '#00e676' : '#ffd700'};">${anMet.winRate}% (${anMet.wins}G / ${anMet.losses}P)</span>
            </div>
            <div class="lab-kpi-box">
              <span class="lab-kpi-label">Efectividad LONG Reciente</span>
              <span class="lab-kpi-val">${ev.directionStats.long.winRate}% (${ev.directionStats.long.trades} setups)</span>
            </div>
            <div class="lab-kpi-box">
              <span class="lab-kpi-label">Efectividad SHORT Reciente</span>
              <span class="lab-kpi-val">${ev.directionStats.short.winRate}% (${ev.directionStats.short.trades} setups)</span>
            </div>
            <div class="lab-kpi-box">
              <span class="lab-kpi-label">Expansión Típica (12 velas)</span>
              <span class="lab-kpi-val" style="color:#58a6ff;">±${ev.analogues.meanExcursionPct}% (↑${ev.analogues.bullFollowPct}% / ↓${ev.analogues.bearFollowPct}%)</span>
            </div>
          </div>

          <div style="background:rgba(0,0,0,0.25);padding:10px 12px;border-radius:6px;margin-top:10px;">
            <div style="font-size:11.5px;font-weight:700;color:#fff;margin-bottom:4px;">📋 Qué te recomienda hacer la estadística ahora mismo:</div>
            <ul class="lab-action-list" style="margin:0;">
              ${ev.verdict.actionBullets.map(b => `<li>${b}</li>`).join('')}
            </ul>
          </div>
        </div>

        <!-- STEP 2: PLAYBOOK BY TRIGGER & SESSION -->
        <div class="lab-two-col-grid">
          <div class="lab-section-panel">
            <h4 class="lab-panel-heading">2A. ¿Qué Gatillo del Gráfico está funcionando más en ${report.timeframe}? (En vivo)</h4>
            <div style="overflow-x:auto;">
              <table class="bt-comp-table">
                <thead>
                  <tr>
                    <th>Etiqueta Gráfico</th>
                    <th>Distancia en Vivo</th>
                    <th>Prob. Alcance</th>
                    <th>Casos</th>
                    <th>Acierto</th>
                    <th>Promedio</th>
                    <th>Lectura para tu Análisis</th>
                  </tr>
                </thead>
                <tbody id="labModalTriggersTbody">${triggerRowsHtml}</tbody>
              </table>
            </div>
          </div>

          <div class="lab-section-panel">
            <h4 class="lab-panel-heading">2B. ¿En qué Horario (Chile) se gana y en cuál se pierde?</h4>
            <div style="overflow-x:auto;">
              <table class="bt-comp-table">
                <thead>
                  <tr>
                    <th>Sesión (Hora Chile)</th>
                    <th>Muestras</th>
                    <th>Acierto</th>
                    <th>Promedio</th>
                  </tr>
                </thead>
                <tbody>${sessionRowsHtml}</tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- STEP 3: VERIFIABLE REAL PAST SETUPS ON THE CHART -->
        ${recentFullHtml ? `
          <div class="lab-section-panel" style="margin-top:14px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
              <h4 class="lab-panel-heading" style="margin-bottom:0;">3. Casos Reales Ocurridos en Condiciones Similares (Haz clic en "Ver en gráfico" para inspeccionar las velas)</h4>
              ${_inspectedLabTrade ? `<button type="button" class="btn-case-exit" onclick="window.clearInspectedLabTrade()">✕ Desmarcar caso activo del gráfico</button>` : ''}
            </div>
            <div style="overflow-x:auto;">
              <table class="bt-comp-table">
                <thead>
                  <tr>
                    <th>Fecha / Hora Chile</th>
                    <th>Dirección</th>
                    <th>Gatillo Detectado</th>
                    <th>Sesión</th>
                    <th>Precio BTC</th>
                    <th>Resultado Real</th>
                    <th>Comprobar</th>
                  </tr>
                </thead>
                <tbody>${recentFullHtml}</tbody>
              </table>
            </div>
          </div>
        ` : ''}

        <!-- STEP 4: PRACTICAL FILTERS TO CLEAN LIVE SIGNALS -->
        <div class="lab-section-panel" style="margin-top:14px;">
          <h4 class="lab-panel-heading">4. Filtros Inteligentes para Limpiar tus Señales en Vivo (Comparados contra el Modo Estándar)</h4>
          <p style="font-size:11.5px;color:var(--text-secondary);margin:0 0 10px;">
            Si ves que un filtro evitó pérdidas reales en las últimas 1.000 velas, actívalo con 1 clic para que la plataforma descarte automáticamente las señales débiles por ti.
          </p>
          <div class="lab-filters-stack">
            ${filterCardsHtml}
          </div>
        </div>
      `;
    }
  }

  window.applyHypothesisToTier = async function (hypothesisId, tier) {
    if (!_lastBacktestReport || typeof BacktestLab === 'undefined') return;
    const found = _lastBacktestReport.results.find(r => r.hypothesisId === hypothesisId);
    if (!found) return;

    BacktestLab.incorporateHypothesis(found, tier);
    renderLearnedRulesUI();
    if (_lastBacktestReport) renderBacktestResults(_lastBacktestReport);
    runAnalysis(currentTimeframe);
    playSignalSound('medium');

    // Persist asynchronously to server if available
    try {
      await fetch('/api/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply_rule', hypothesis: found, tier })
      });
    } catch (e) { /* client localStorage already persisted */ }
  };

  window.clearLearnedRuleTier = async function (tier) {
    if (typeof BacktestLab === 'undefined') return;
    BacktestLab.clearLearnedTier(tier);
    renderLearnedRulesUI();
    if (_lastBacktestReport) renderBacktestResults(_lastBacktestReport);
    runAnalysis(currentTimeframe);
    try {
      await fetch('/api/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear_rules', tier })
      });
    } catch (e) { /* ignore */ }
  };

  function setupSentinelAndBacktestLab() {
    // News Sentinel Controls
    const sentinelRefreshBtn = document.getElementById('sentinelRefreshBtn');
    const toggleSentinelActive = document.getElementById('toggle-sentinel-active');
    const toggleSentinelLock = document.getElementById('toggle-sentinel-lock');

    if (typeof NewsSentinel !== 'undefined') {
      const sCfg = NewsSentinel.getConfig();
      if (toggleSentinelActive) toggleSentinelActive.checked = sCfg.enabled !== false;
      if (toggleSentinelLock) toggleSentinelLock.checked = sCfg.strictP1Lock !== false;

      if (sentinelRefreshBtn) {
        sentinelRefreshBtn.addEventListener('click', async () => {
          sentinelRefreshBtn.textContent = '⌛...';
          await NewsSentinel.refresh({ force: true, macroFallback: _macroNewsItems });
          sentinelRefreshBtn.textContent = '↻ Escanear';
          renderNewsSentinelUI();
          runAnalysis(currentTimeframe);
        });
      }
      if (toggleSentinelActive) {
        toggleSentinelActive.addEventListener('change', (e) => {
          NewsSentinel.updateConfig({ enabled: e.target.checked });
          runAnalysis(currentTimeframe);
        });
      }
      if (toggleSentinelLock) {
        toggleSentinelLock.addEventListener('change', (e) => {
          NewsSentinel.updateConfig({ strictP1Lock: e.target.checked });
          runAnalysis(currentTimeframe);
        });
      }
    }

    // Backtest Lab Controls (Sidebar + Full Modal)
    const labModalOverlay = document.getElementById('labModalOverlay');
    const labModalOpenBtn = document.getElementById('labModalOpenBtn');
    const btOpenFullLabBtn = document.getElementById('btOpenFullLabBtn');
    const labModalClose = document.getElementById('labModalClose');
    const btRunSuiteSidebarBtn = document.getElementById('btRunSuiteSidebarBtn');
    const btSidebarTfSelect = document.getElementById('btSidebarTfSelect');
    const btModalTfSelect = document.getElementById('btModalTfSelect');
    const btModalRunBtn = document.getElementById('btModalRunBtn');
    const btAutoLearnBestBtn = document.getElementById('btAutoLearnBestBtn');
    const btResetLearnedSidebarBtn = document.getElementById('btResetLearnedSidebarBtn');
    const btModalResetAllBtn = document.getElementById('btModalResetAllBtn');
    const btRunCustomHypBtn = document.getElementById('btRunCustomHypBtn');

    const openLabModal = () => {
      if (labModalOverlay) {
        labModalOverlay.classList.add('visible');
        renderLearnedRulesUI();
        if (!_lastBacktestReport) {
          executeBacktestSuite(btModalTfSelect ? btModalTfSelect.value : '15m');
        }
      }
    };

    if (labModalOpenBtn) labModalOpenBtn.addEventListener('click', openLabModal);
    if (btOpenFullLabBtn) btOpenFullLabBtn.addEventListener('click', openLabModal);
    if (labModalClose && labModalOverlay) {
      labModalClose.addEventListener('click', () => labModalOverlay.classList.remove('visible'));
      labModalOverlay.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) labModalOverlay.classList.remove('visible');
      });
    }

    if (btSidebarTfSelect) {
      btSidebarTfSelect.addEventListener('change', () => {
        const tf = btSidebarTfSelect.value || '15m';
        if (btModalTfSelect) btModalTfSelect.value = tf;
        executeBacktestSuite(tf);
      });
    }

    if (btModalTfSelect) {
      btModalTfSelect.addEventListener('change', () => {
        const tf = btModalTfSelect.value || '15m';
        if (btSidebarTfSelect) btSidebarTfSelect.value = tf;
        executeBacktestSuite(tf);
      });
    }

    if (btRunSuiteSidebarBtn) {
      btRunSuiteSidebarBtn.addEventListener('click', () => {
        const tf = btSidebarTfSelect ? btSidebarTfSelect.value : '15m';
        if (btModalTfSelect) btModalTfSelect.value = tf;
        executeBacktestSuite(tf);
      });
    }

    if (btModalRunBtn) {
      btModalRunBtn.addEventListener('click', () => {
        const tf = btModalTfSelect ? btModalTfSelect.value : '15m';
        if (btSidebarTfSelect) btSidebarTfSelect.value = tf;
        executeBacktestSuite(tf);
      });
    }

    if (btAutoLearnBestBtn) {
      btAutoLearnBestBtn.addEventListener('click', async () => {
        if (!_lastBacktestReport) {
          await executeBacktestSuite(btModalTfSelect ? btModalTfSelect.value : '15m');
        }
        if (_lastBacktestReport && _lastBacktestReport.bestHypothesis) {
          const winner = _lastBacktestReport.bestHypothesis;
          await window.applyHypothesisToTier(winner.hypothesisId, winner.learning.recommendedTier);
        }
      });
    }

    if (btResetLearnedSidebarBtn) {
      btResetLearnedSidebarBtn.addEventListener('click', () => window.clearLearnedRuleTier('ALL'));
    }
    if (btModalResetAllBtn) {
      btModalResetAllBtn.addEventListener('click', () => window.clearLearnedRuleTier('ALL'));
    }

    if (btRunCustomHypBtn) {
      btRunCustomHypBtn.addEventListener('click', () => {
        const name = (document.getElementById('custHypName')?.value || 'Hipótesis Custom').trim();
        const tier = document.getElementById('custHypTier')?.value || 'P2';
        const trendMode = document.getElementById('custHypTrend')?.value || 'swing_macro';
        const minVolumeDominance = parseFloat(document.getElementById('custHypVol')?.value) || 52.0;
        const scheduleMode = document.getElementById('custHypSchedule')?.value || 'ny_london_prime';
        const minRR = parseFloat(document.getElementById('custHypRR')?.value) || 1.5;
        const minConfluenceScore = parseInt(document.getElementById('custHypScore')?.value, 10) || 3;
        const requirePDZone = !!document.getElementById('custHypPD')?.checked;
        const requireCandlePattern = !!document.getElementById('custHypCandle')?.checked;

        const customHyp = {
          id: `custom_${Date.now()}`,
          name: `★ ${name}`,
          category: tier,
          targetPriority: tier,
          rationale: `Hipótesis personalizada (${tier}): Tendencia=${trendMode}, Vol≥${minVolumeDominance}%, Horario=${scheduleMode}, R:R≥${minRR}.`,
          params: {
            ...BacktestLab.BASELINE_RULES.params,
            trendMode,
            minVolumeDominance,
            scheduleMode,
            minRR,
            minConfluenceScore,
            requirePDZone,
            requireCandlePattern
          }
        };

        _customHypothesesList = [customHyp, ..._customHypothesesList.slice(0, 3)];
        const tf = btModalTfSelect ? btModalTfSelect.value : '15m';
        executeBacktestSuite(tf);
      });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
