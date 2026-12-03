let appData = null;
let baseServerStocks = [];
const LOCAL_STORAGE_KEY = "aktier_portfolio_overrides_v1";
const WATCHLIST_STORAGE_KEY = "aktier_watchlist_v1";
const GH_TOKEN_KEY = "aktier_github_pat_v1";

const DEFAULT_FX = {
  SEK: 1.0,
  NOK: 0.992,
  DKK: 1.542,
  EUR: 11.51,
  USD: 10.85,
};

function formatNumber(num, decimals = 2) {
  if (num === null || num === undefined || isNaN(num)) return "–";
  return Number(num).toLocaleString("sv-SE", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatInt(num) {
  if (num === null || num === undefined || isNaN(num)) return "–";
  return Math.round(Number(num)).toLocaleString("sv-SE");
}

function normalizeRating(rating) {
  const r = String(rating || "").toUpperCase().trim();
  if (r === "KÖP" || r === "KJØP" || r === "BUY") return "KÖP";
  if (r === "SÄLJ" || r === "SELG" || r === "SELL") return "SÄLJ";
  return "BEHÅLL";
}

function ratingBadgeClass(rating) {
  const r = normalizeRating(rating);
  if (r === "KÖP") return "badge badge-buy";
  if (r === "SÄLJ") return "badge badge-sell";
  return "badge badge-hold";
}

function calcAvgUpside(stock, brokerFilter = "ALL") {
  const recs = (stock.recommendations || []).filter(
    (r) =>
      (brokerFilter === "ALL" || r.broker === brokerFilter) &&
      typeof r.upside_pct === "number"
  );
  if (!recs.length) return -999;
  return recs.reduce((acc, r) => acc + r.upside_pct, 0) / recs.length;
}

function calcMaxUpside(stock, brokerFilter = "ALL") {
  const recs = (stock.recommendations || []).filter(
    (r) =>
      (brokerFilter === "ALL" || r.broker === brokerFilter) &&
      typeof r.upside_pct === "number"
  );
  if (!recs.length) return -999;
  return Math.max(...recs.map((r) => r.upside_pct));
}

function countBuys(stock) {
  return (stock.recommendations || []).filter((r) => normalizeRating(r.rating) === "KÖP").length;
}

function countSells(stock) {
  return (stock.recommendations || []).filter((r) => normalizeRating(r.rating) === "SÄLJ").length;
}

function getWatchlistSet() {
  return new Set((appData?.watchlist || []).map((t) => String(t).toUpperCase()));
}

function isWatched(ticker) {
  return getWatchlistSet().has(String(ticker || "").toUpperCase());
}

function saveWatchlistToLocal() {
  localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(appData.watchlist || []));
  if (!window._isApplyingCloudState && typeof window.scheduleCloudPortfolioUpload === "function") {
    window.scheduleCloudPortfolioUpload();
  }
}

function applyLocalWatchlistIfPresent() {
  const raw = localStorage.getItem(WATCHLIST_STORAGE_KEY);
  if (!raw) return;
  try {
    const saved = JSON.parse(raw);
    if (Array.isArray(saved)) {
      appData.watchlist = saved.map((t) => String(t).toUpperCase());
    }
  } catch (e) {
    console.warn("Kunde inte läsa sparad bevakningslista:", e);
  }
}

function ensureStockExists(ticker, customName) {
  if (!appData) return null;
  if (!Array.isArray(appData.stocks)) appData.stocks = [];
  const clean = String(ticker || "").trim().toUpperCase();
  if (!clean) return null;
  const cat = (window.nordicCatalogMap && window.nordicCatalogMap.get(clean)) || null;
  let existing = appData.stocks.find((s) => String(s.ticker || "").toUpperCase() === clean);
  if (existing) {
    if (customName && existing.name === existing.ticker) {
      existing.name = customName;
    } else if (cat && existing.name === existing.ticker && cat.name) {
      existing.name = cat.name;
    }
    if (cat) {
      if (!existing.price || existing.price <= 0) existing.price = Number(cat.price || 0);
      if (!existing.prev_close) existing.prev_close = Number(cat.prev_close || existing.price || 0);
      if (!existing.day_change_pct) existing.day_change_pct = Number(cat.day_change_pct || 0);
      if (!existing.seasonality && cat.seasonality) existing.seasonality = cat.seasonality;
      if ((!existing.sector || existing.sector === "Bevakad") && cat.sector) existing.sector = cat.sector;
    }
    return existing;
  }
  const newStock = {
    ticker: clean,
    name: customName || (cat && cat.name) || clean,
    exchange: (cat && cat.exchange) || (clean.endsWith(".ST") ? "SSE" : clean.endsWith(".OL") ? "OSE" : clean.endsWith(".CO") ? "CSE" : "HEX"),
    currency: (cat && cat.currency) || (clean.endsWith(".ST") ? "SEK" : clean.endsWith(".OL") ? "NOK" : clean.endsWith(".CO") ? "DKK" : "EUR"),
    sector: (cat && cat.sector) || "Bevakad",
    in_portfolio: false,
    shares: 0,
    gav: 0,
    price: Number((cat && cat.price) || 0),
    prev_close: Number((cat && cat.prev_close) || (cat && cat.price) || 0),
    day_change_pct: Number((cat && cat.day_change_pct) || 0),
    seasonality: (cat && cat.seasonality) || null,
    value_sek: 0,
    weight_pct: 0,
    rule_status: "Bevakad",
    portfolio_action: "BEVAKA",
    portfolio_rationale: "Tillagd i Bevakningslistan.",
    recommendations: [],
  };
  appData.stocks.push(newStock);
  return newStock;
}
window.ensureStockExists = ensureStockExists;

window.toggleWatchlist = function (ticker, customName) {
  const t = String(ticker || "").trim().toUpperCase();
  if (!t) return;
  if (!Array.isArray(appData.watchlist)) appData.watchlist = [];
  const idx = appData.watchlist.findIndex((item) => String(item).toUpperCase() === t);
  if (idx >= 0) {
    appData.watchlist.splice(idx, 1);
  } else {
    appData.watchlist.push(t);
    ensureStockExists(t, customName);
  }
  saveWatchlistToLocal();
  saveLocalOverrides();
  refreshAllViews();
};

function recomputePortfolioMetrics() {
  if (!appData || !appData.stocks) return;
  const fxRates = { ...DEFAULT_FX, ...(appData.metadata?.fx_rates || {}) };

  let totalPortSek = 0;
  let totalPrevSek = 0;
  let totalCostSek = 0;

  appData.stocks.forEach((s) => {
    const shares = Number(s.shares || 0);
    const price = Number(s.price || 0);
    const prev = Number(s.prev_close || price);
    const gav = Number(s.gav || 0);
    const fx = Number(fxRates[s.currency] || 1.0);

    (s.recommendations || []).forEach((r) => {
      if (price > 0 && r.target > 0) {
        r.upside_pct = Number((((r.target / price) - 1) * 100).toFixed(1));
      }
    });

    if (s.in_portfolio && shares > 0) {
      const valSek = Number((shares * price * fx).toFixed(2));
      const prevSek = Number((shares * prev * fx).toFixed(2));
      const costSek = gav > 0 ? Number((shares * gav * fx).toFixed(2)) : valSek;
      s.value_sek = valSek;
      s.day_change_sek = Number((valSek - prevSek).toFixed(2));
      s.cost_sek = costSek;
      s.unrealized_sek = Number((valSek - costSek).toFixed(2));
      s.unrealized_pct = costSek > 0 ? Number((((valSek / costSek) - 1) * 100).toFixed(2)) : 0;
      totalPortSek += valSek;
      totalPrevSek += prevSek;
      totalCostSek += costSek;
    } else {
      s.in_portfolio = false;
      s.value_sek = 0;
      s.day_change_sek = 0;
      s.weight_pct = 0;
      s.unrealized_sek = 0;
      s.unrealized_pct = 0;
    }
  });

  // Beräkna vikter och 15%-regelstatus
  appData.stocks.forEach((s) => {
    if (s.in_portfolio && totalPortSek > 0) {
      const w = Number(((s.value_sek / totalPortSek) * 100).toFixed(2));
      s.weight_pct = w;
      const buys = countBuys(s);
      const sells = countSells(s);
      const avgUp = calcAvgUpside(s);

      if (w > 15.0) {
        s.rule_status = `ÖVER 15 %-GRÄNS (${formatNumber(w, 1)} %)`;
        s.portfolio_action = "TRIMMA NED TILL <15 %";
        s.portfolio_rationale = `Positionen utgör ${formatNumber(w, 1)} % av portföljen och bryter mot 15 %-regeln. Trimma ned till ca 13,5 % för att frigöra likviditet och sänka bolagsrisken.`;
      } else if (sells > buys && sells >= 2) {
        s.rule_status = "Flertal SÄLJ-råd";
        s.portfolio_action = "ÖVERVÄG VINSTHEMTAGNING / MINSKA";
        s.portfolio_rationale = `Flera analyshus har SÄLJ/BEHÅLL och snittuppsidan är ${avgUp > -900 ? formatNumber(avgUp, 1) + " %" : "begränsad"}.`;
      } else if (w >= 13.5) {
        s.rule_status = "Nära 15 %-gräns (OK)";
        s.portfolio_action = "BEHÅLL (NÄRA TAKET)";
        s.portfolio_rationale = `Ligger precis under 15 %-taket (${formatNumber(w, 1)} %). Behåll men undvik nya köp i aktien tills vikten sjunker.`;
      } else if (w < 9.0 && buys >= 2 && avgUp > 8) {
        s.rule_status = "Under 15 % (Kan ökas)";
        s.portfolio_action = "ÖKA / FYLL PÅ";
        s.portfolio_rationale = `Stark köpkonsensus (${buys} KÖP, snittuppsida +${formatNumber(avgUp, 1)} %) och låg portföljvikt (${formatNumber(w, 1)} %). Utrymme upp till 12–14 %.`;
      } else {
        s.rule_status = "Under 15 % (OK)";
        s.portfolio_action = "BEHÅLL KÄRNINNEHAV";
        s.portfolio_rationale = `Välbalanserad position (${formatNumber(w, 1)} %) inom 15 %-regeln med god analyshus-täckning.`;
      }
    } else {
      s.weight_pct = 0;
      const buys = countBuys(s);
      const avgUp = calcAvgUpside(s);
      s.rule_status = "Kandidat (0 %)";
      s.portfolio_action = buys >= 3 && avgUp > 10 ? "STARK KÖPKANDIDAT" : "BEVAKA / KANDIDAT";
      s.portfolio_rationale =
        buys > 0
          ? `${buys} KÖP-rekommendationer och ${avgUp > -900 ? (avgUp >= 0 ? "+" : "") + formatNumber(avgUp, 1) + " % snittuppsida" : "aktuella riktkurser"}.`
          : "Kandidataktie i databasen.";
    }
  });

  // Beräkna sektorer mot 30%-regeln
  const sectorMap = {};
  appData.stocks
    .filter((s) => s.in_portfolio && s.value_sek > 0)
    .forEach((s) => {
      const sec = s.sector || "Övrigt";
      sectorMap[sec] = (sectorMap[sec] || 0) + s.value_sek;
    });

  appData.sectors = Object.entries(sectorMap)
    .map(([sector, val]) => {
      const w = totalPortSek > 0 ? Number(((val / totalPortSek) * 100).toFixed(2)) : 0;
      return {
        sector,
        value_sek: Number(val.toFixed(2)),
        weight_pct: w,
        target_weight_pct: w > 30 ? "Max 30,0 % (Trimma)" : "Max 30,0 %",
        status: w > 30 ? `ÖVER 30 %-GRÄNS (${formatNumber(w, 1)} %)` : w >= 25 ? "Nära 30 %-taket (OK)" : "Under 30 % (OK)",
      };
    })
    .sort((a, b) => b.value_sek - a.value_sek);

  // Dynamisk ombalanseringsplan (Steg 1–3)
  const plan = [];
  const portfolioStocks = appData.stocks.filter((s) => s.in_portfolio && s.value_sek > 0);

  if (portfolioStocks.length > 0 && totalPortSek > 0) {
    let stepNum = 1;

    // Steg 1: Trimma eventuella övervikter (>15% per aktie)
    portfolioStocks
      .filter((s) => s.weight_pct > 15.0)
      .sort((a, b) => b.weight_pct - a.weight_pct)
      .forEach((s) => {
        const fx = Number(fxRates[s.currency] || 1.0);
        const targetWeight = 13.5;
        const targetValSek = totalPortSek * (targetWeight / 100);
        const trimSek = Math.max(0, s.value_sek - targetValSek);
        const sharePriceSek = (s.price || 1) * fx;
        const sharesToSell = Math.max(1, Math.round(trimSek / sharePriceSek));
        const actualTrimSek = Math.round(sharesToSell * sharePriceSek);
        plan.push({
          step: stepNum++,
          action: "SÄLJ / TRIMMA",
          ticker: s.ticker,
          name: s.name,
          shares: -sharesToSell,
          price: `${formatNumber(s.price)} ${s.currency}`,
          amount_sek: -actualTrimSek,
          weight_change: `${formatNumber(s.weight_pct, 1)} % → ~${formatNumber(targetWeight, 1)} %`,
          reason: `Bryter mot 15 %-regeln (${formatNumber(s.weight_pct, 1)} %). Sälj ca ${sharesToSell} aktier för att ta ned positionen under 15 %-gränsen.`,
        });
      });

    // Om en sektor bryter 30%-regeln och ingen enskild aktie i sektorn var >15%
    appData.sectors
      .filter((sec) => sec.weight_pct > 30.0)
      .forEach((sec) => {
        const inSec = portfolioStocks
          .filter((s) => (s.sector || "Övrigt") === sec.sector && s.weight_pct <= 15.0)
          .sort((a, b) => calcAvgUpside(a) - calcAvgUpside(b));
        if (inSec.length > 0) {
          const s = inSec[0];
          const fx = Number(fxRates[s.currency] || 1.0);
          const excessSek = (sec.weight_pct - 28.0) * 0.01 * totalPortSek;
          const sharePriceSek = (s.price || 1) * fx;
          const sharesToSell = Math.max(1, Math.round(excessSek / sharePriceSek));
          const actualTrimSek = Math.round(sharesToSell * sharePriceSek);
          plan.push({
            step: stepNum++,
            action: "TRIMMA SEKTOR",
            ticker: s.ticker,
            name: s.name,
            shares: -sharesToSell,
            price: `${formatNumber(s.price)} ${s.currency}`,
            amount_sek: -actualTrimSek,
            weight_change: `Sektor ${sec.sector}: ${formatNumber(sec.weight_pct, 1)} % → ~28,0 %`,
            reason: `Sektorn ${sec.sector} överstiger 30 %-gränsen (${formatNumber(sec.weight_pct, 1)} %). Trimma innehavet med lägst riktkurs-uppsida i sektorn.`,
          });
        }
      });

    // Steg 2: Öka i befintligt kärninnehav med lägre vikt (<11%) och stark KÖP-konsensus
    portfolioStocks
      .filter((s) => s.weight_pct < 11.0 && countBuys(s) >= 2 && calcAvgUpside(s) > 6)
      .sort((a, b) => calcAvgUpside(b) - calcAvgUpside(a))
      .slice(0, 2)
      .forEach((s) => {
        const fx = Number(fxRates[s.currency] || 1.0);
        const targetWeight = Math.min(12.5, s.weight_pct + 4.0);
        const addSek = totalPortSek * ((targetWeight - s.weight_pct) / 100);
        const sharePriceSek = (s.price || 1) * fx;
        const sharesToBuy = Math.max(1, Math.round(addSek / sharePriceSek));
        const actualAddSek = Math.round(sharesToBuy * sharePriceSek);
        plan.push({
          step: stepNum++,
          action: "ÖKA INNEHAV",
          ticker: s.ticker,
          name: s.name,
          shares: sharesToBuy,
          price: `${formatNumber(s.price)} ${s.currency}`,
          amount_sek: actualAddSek,
          weight_change: `${formatNumber(s.weight_pct, 1)} % → ~${formatNumber(targetWeight, 1)} %`,
          reason: `${countBuys(s)} KÖP-rekommendationer (snittuppsida +${formatNumber(calcAvgUpside(s), 1)} %) och god marginal upp till 15 %-taket.`,
        });
      });

    // Steg 3: Föreslå bästa nya kandidat utanför portföljen för sektordiversifiering
    const existingSectors = new Set(
      appData.sectors.filter((sec) => sec.weight_pct >= 22).map((sec) => sec.sector)
    );
    const bestCandidates = appData.stocks
      .filter((s) => !s.in_portfolio && s.price > 0 && countBuys(s) >= 2 && !existingSectors.has(s.sector))
      .sort((a, b) => calcAvgUpside(b) - calcAvgUpside(a))
      .slice(0, 2);

    bestCandidates.forEach((s) => {
      const fx = Number(fxRates[s.currency] || 1.0);
      const targetWeight = 8.0;
      const allocSek = totalPortSek * (targetWeight / 100);
      const sharePriceSek = (s.price || 1) * fx;
      const sharesToBuy = Math.max(1, Math.round(allocSek / sharePriceSek));
      const actualAllocSek = Math.round(sharesToBuy * sharePriceSek);
      plan.push({
        step: stepNum++,
        action: "NY POSITION (KANDIDAT)",
        ticker: s.ticker,
        name: s.name,
        shares: sharesToBuy,
        price: `${formatNumber(s.price)} ${s.currency}`,
        amount_sek: actualAllocSek,
        weight_change: `0,0 % → ~${formatNumber(targetWeight, 1)} %`,
        reason: `Breddar portföljen till ${s.sector} med ${countBuys(s)} KÖP-råd och +${formatNumber(calcAvgUpside(s), 1)} % snittuppsida till riktkurs.`,
      });
    });
  }

  appData.rebalancing_plan = plan;

  const cashSek = Number(appData.metadata?.cash_sek || 0);
  appData.metadata.portfolio_value_sek = Number(totalPortSek.toFixed(2));
  appData.metadata.total_value_sek = Number((totalPortSek + cashSek).toFixed(2));
  appData.metadata.cost_basis_sek = Number(totalCostSek.toFixed(2));
  appData.metadata.day_change_sek = Number((totalPortSek - totalPrevSek).toFixed(2));
  appData.metadata.day_change_pct =
    totalPrevSek > 0 ? Number((((totalPortSek / totalPrevSek) - 1) * 100).toFixed(2)) : 0;
  appData.metadata.unrealized_pnl_sek = Number((totalPortSek - totalCostSek).toFixed(2));
  appData.metadata.unrealized_pnl_pct =
    totalCostSek > 0 ? Number((((totalPortSek - totalCostSek) / totalCostSek) * 100).toFixed(2)) : 0;

  // Uppdatera börsmeddelanden med portföljstatus
  const portTickers = new Set(
    appData.stocks.filter((s) => s.in_portfolio && s.shares > 0).map((s) => s.ticker.split(".")[0].toUpperCase())
  );
  (appData.borsmeldinger || []).forEach((m) => {
    const tBase = String(m.ticker || "").split(".")[0].toUpperCase();
    m.in_portfolio = portTickers.has(tBase);
  });
}

function saveLocalOverrides() {
  const payload = {
    saved_at: new Date().toISOString(),
    cash_sek: Number(appData.metadata?.cash_sek || 0),
    stocks: appData.stocks,
  };
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
  showLocalOverrideBanner();
  if (!window._isApplyingCloudState && typeof window.scheduleCloudPortfolioUpload === "function") {
    window.scheduleCloudPortfolioUpload();
  }
}

function applyLocalOverridesIfPresent() {
  const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.stocks)) return false;
    const liveMap = new Map(appData.stocks.map((s) => [s.ticker.toUpperCase(), s]));
    appData.stocks = parsed.stocks.map((savedStock) => {
      const live = liveMap.get(String(savedStock.ticker || "").toUpperCase());
      if (live) {
        return {
          ...live,
          in_portfolio: Boolean(savedStock.in_portfolio && Number(savedStock.shares) > 0),
          shares: Number(savedStock.shares || 0),
          gav: Number(savedStock.gav || 0),
          sector: savedStock.sector || live.sector,
          name: savedStock.name || live.name,
        };
      }
      return savedStock;
    });
    liveMap.forEach((liveStock, key) => {
      if (!appData.stocks.some((s) => String(s.ticker || "").toUpperCase() === key)) {
        appData.stocks.push(liveStock);
      }
    });
    if (typeof parsed.cash_sek === "number") {
      appData.metadata.cash_sek = parsed.cash_sek;
    }
    recomputePortfolioMetrics();
    showLocalOverrideBanner();
    return true;
  } catch (e) {
    console.warn("Kunde inte läsa lokala portföljändringar:", e);
    return false;
  }
}

function showLocalOverrideBanner() {
  const banner = document.getElementById("local-override-banner");
  if (!banner) return;
  const hasLocal = Boolean(localStorage.getItem(LOCAL_STORAGE_KEY));
  const portCount = (appData?.stocks || []).filter((s) => s.in_portfolio && s.shares > 0).length;
  if (hasLocal && portCount > 0) {
    banner.style.display = "block";
    banner.innerHTML =
      `Visar din inlagda/importerade portfölj (<strong>${portCount} innehav</strong>, sparat lokalt i webbläsaren) kombinerat med senaste marknadskurser från servern. ` +
      `Du kan redigera innehaven eller ladda upp en ny CSV under <strong>Redigera aktielista &amp; CSV-import</strong>.`;
  } else {
    banner.style.display = "none";
  }
}

function renderHeaderAndKpis() {
  const meta = appData.metadata || {};
  const badge = document.getElementById("last-updated-badge");
  if (meta.updated_at && badge) {
    const dt = new Date(meta.updated_at);
    const formatted = isNaN(dt.getTime())
      ? meta.updated_at
      : dt.toLocaleString("sv-SE", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
    badge.innerHTML = `Uppdaterad: <strong>${formatted}</strong>`;
  }

  const portStocks = (appData.stocks || []).filter((s) => s.in_portfolio && s.shares > 0);
  const portValEl = document.getElementById("kpi-portfolio-val");
  const totalValEl = document.getElementById("kpi-total-val");

  if (portValEl) {
    portValEl.textContent = `${formatInt(meta.portfolio_value_sek || 0)} SEK`;
  }
  if (totalValEl) {
    if (portStocks.length === 0) {
      totalValEl.textContent = "Portföljen är tom — lägg till aktier eller ladda upp CSV";
    } else if ((meta.cash_sek || 0) > 0) {
      totalValEl.textContent = `${portStocks.length} innehav + Kassa (${formatInt(meta.cash_sek)} SEK) = ${formatInt(meta.total_value_sek)} SEK`;
    } else {
      totalValEl.textContent = `${portStocks.length} aktieinnehav i portföljen`;
    }
  }

  const dayChangeEl = document.getElementById("kpi-day-change");
  if (dayChangeEl) {
    const dcSek = meta.day_change_sek || 0;
    const dcPct = meta.day_change_pct || 0;
    const sign = dcSek >= 0 ? "+" : "";
    dayChangeEl.textContent = `${sign}${formatInt(dcSek)} SEK (${sign}${formatNumber(dcPct)} %)`;
    dayChangeEl.style.color = portStocks.length === 0 ? "#94a3b8" : dcSek >= 0 ? "#34d399" : "#f87171";
  }

  const unrealEl = document.getElementById("kpi-unrealized");
  if (unrealEl) {
    const uSek = meta.unrealized_pnl_sek || 0;
    const uPct = meta.unrealized_pnl_pct || 0;
    const sign = uSek >= 0 ? "+" : "";
    unrealEl.textContent = `Orealiserat: ${sign}${formatInt(uSek)} SEK (${sign}${formatNumber(uPct)} %)`;
  }

  const rule15El = document.getElementById("kpi-rule-15");
  const rule15SubEl = document.getElementById("kpi-rule-15-sub");
  const breaches = portStocks.filter((s) => (s.weight_pct || 0) > 15.0);
  const nearLimit = portStocks.filter((s) => (s.weight_pct || 0) >= 13.5 && (s.weight_pct || 0) <= 15.0);
  const sectorBreaches = (appData.sectors || []).filter((sec) => (sec.weight_pct || 0) > 30.0);

  if (rule15El) {
    if (portStocks.length === 0) {
      rule15El.textContent = "Inga innehav ännu";
      rule15El.style.color = "#94a3b8";
    } else if (breaches.length > 0) {
      rule15El.textContent = `${breaches.length} övervikt (${breaches.map((b) => b.ticker.split(".")[0]).join(", ")})`;
      rule15El.style.color = "#f87171";
    } else {
      rule15El.textContent = "Alla ≤ 15 % (OK)";
      rule15El.style.color = "#34d399";
    }
  }
  if (rule15SubEl) {
    if (portStocks.length === 0) {
      rule15SubEl.textContent = "Max 15 % per aktie / 30 % per sektor";
    } else if (sectorBreaches.length > 0) {
      rule15SubEl.textContent = `Sektor >30 %: ${sectorBreaches.map((s) => s.sector).join(", ")}`;
    } else {
      rule15SubEl.textContent = nearLimit.length
        ? `${nearLimit.length} nära 15 %-taket (${nearLimit.map((n) => n.ticker.split(".")[0]).join(", ")})`
        : "Ingen sektor över 30 %-gränsen";
    }
  }

  const nwCountEl = document.getElementById("kpi-newsweb-count");
  const nwSubEl = document.getElementById("kpi-newsweb-sub");
  const wlCount = (appData.watchlist || []).length;
  const tabCountEl = document.getElementById("watchlist-tab-count");
  if (tabCountEl) tabCountEl.textContent = String(wlCount);
  if (nwCountEl) {
    nwCountEl.textContent = `${wlCount} bevakade aktier`;
  }
  if (nwSubEl && appData.borsmeldinger) {
    nwSubEl.textContent = `${appData.borsmeldinger.length} börsmeddelanden (SE/Norden)`;
  }
}

function populateBrokerDropdown() {
  const select = document.getElementById("broker-filter");
  if (!select || select.options.length > 1) return;
  (appData.brokers || []).forEach((b) => {
    const opt = document.createElement("option");
    opt.value = b;
    opt.textContent = b;
    select.appendChild(opt);
  });
}

function buildSeasonalityStripHtml(stock) {
  const seas = stock.seasonality;
  if (!seas || !Array.isArray(seas.months) || !seas.months.length) return "";
  const bestList = (seas.best_months || [])
    .map((m) => `${m.name} (${m.avg_pct >= 0 ? "+" : ""}${formatNumber(m.avg_pct, 1)} %)`)
    .join(", ");
  const weakList = (seas.weakest_months || [])
    .map((m) => `${m.name} (${m.avg_pct >= 0 ? "+" : ""}${formatNumber(m.avg_pct, 1)} %)`)
    .join(", ");

  return `
    <div class="season-box">
      <div style="display: flex; justify-content: space-between; flex-wrap: wrap; gap: 0.4rem;">
        <span><strong>Historiskt säsongsmönster (${seas.years_analyzed || 10} år):</strong> Starkast: <strong class="upside-pos">${bestList}</strong></span>
        <span>Svagast: <strong class="upside-neg">${weakList}</strong></span>
      </div>
      <div class="season-grid">
        ${seas.months
          .map((m) => {
            const cls = m.avg_pct > 0.25 ? "season-cell pos" : m.avg_pct < -0.25 ? "season-cell neg" : "season-cell";
            const sign = m.avg_pct > 0 ? "+" : "";
            return `
              <div class="${cls}" title="${m.name}: Snitt ${sign}${formatNumber(m.avg_pct, 2)} % | Positiva år: ${m.win_rate_pct} % (${m.count} år)">
                <span>${m.name}</span>
                <strong>${sign}${formatNumber(m.avg_pct, 1)}%</strong>
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function buildStockCardHtml(stock, brokerVal = "ALL", ratingVal = "ALL", showFullSeasonality = false) {
  const avgUpside = calcAvgUpside(stock, brokerVal);
  const upsideClass = avgUpside >= 0 ? "upside-pos" : "upside-neg";
  const upsideSign = avgUpside >= 0 ? "+" : "";
  const isBreach = (stock.weight_pct || 0) > 15.0;
  const dayPct = stock.day_change_pct || 0;
  const daySign = dayPct >= 0 ? "+" : "";
  const dayClass = dayPct >= 0 ? "upside-pos" : "upside-neg";
  const watched = isWatched(stock.ticker);

  const visibleRecs = (stock.recommendations || []).filter((r) => {
    if (brokerVal !== "ALL" && r.broker !== brokerVal) return false;
    if (ratingVal !== "ALL" && normalizeRating(r.rating) !== ratingVal) return false;
    return true;
  });

  const safeTicker = stock.ticker.replace(/'/g, "\\'");

  return `
    <article class="stock-card">
      <div class="stock-header">
        <div>
          <div class="stock-title">${stock.name}</div>
          <div class="stock-meta">${stock.ticker}${stock.isin ? ` · ${stock.isin}` : ""} · ${stock.exchange || ""} · ${stock.sector || "Övrigt"}</div>
        </div>
        <div style="display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; justify-content: flex-end;">
          <button class="btn-watch ${watched ? "active" : ""}" onclick="window.toggleWatchlist('${safeTicker}')" title="Lägg till eller ta bort från Bevakningslistan">
            ${watched ? "★ Bevakas" : "☆ Bevaka"}
          </button>
          ${
            stock.in_portfolio
              ? `<span class="badge badge-portfolio">I portfölj (${formatNumber(stock.weight_pct, 1)} %)</span>`
              : `<span class="badge" style="background:#1e293b;color:#94a3b8;">Kandidat</span>`
          }
        </div>
      </div>

      <div class="stock-metrics">
        <div class="metric-item">
          <span>Senaste kurs (${daySign}${formatNumber(dayPct)} %)</span>
          <strong class="${dayClass}">${formatNumber(stock.price)} ${stock.currency}</strong>
        </div>
        <div class="metric-item">
          <span>GAV / Antal</span>
          <strong>${stock.in_portfolio ? `${formatNumber(stock.gav)} (${stock.shares} st)` : "–"}</strong>
        </div>
        <div class="metric-item">
          <span>Marknadsvärde</span>
          <strong>${stock.in_portfolio ? `${formatInt(stock.value_sek)} SEK` : "0 SEK"}</strong>
        </div>
        <div class="metric-item">
          <span>Snittuppsida</span>
          <strong class="${avgUpside > -900 ? upsideClass : ""}">
            ${avgUpside > -900 ? `${upsideSign}${formatNumber(avgUpside, 1)} %` : "–"}
          </strong>
        </div>
      </div>

      <div class="portfolio-rule-box ${isBreach ? "breach" : ""}">
        <strong>${stock.portfolio_action || "BEVAKA"}:</strong> ${stock.portfolio_rationale || ""}
      </div>

      ${
        showFullSeasonality && stock.seasonality
          ? `<div class="portfolio-rule-box" style="border-left-color: #a78bfa; background: rgba(167, 139, 250, 0.08);">
               <strong>Säsongsanalys (${stock.seasonality.years_analyzed || 10} år):</strong> ${stock.seasonality.summary_sv || ""}<br/>
               <span style="color: var(--text-muted); font-size: 0.78rem;">
                 Bästa 3-månadersperiod: <strong class="upside-pos">${stock.seasonality.best_3m_window || "–"}</strong> ·
                 Svagaste 3-månadersperiod: <strong class="upside-neg">${stock.seasonality.weakest_3m_window || "–"}</strong>
               </span>
             </div>`
          : ""
      }

      ${buildSeasonalityStripHtml(stock)}

      <div class="rec-list">
        ${
          visibleRecs.length
            ? visibleRecs
                .map((r) => {
                  const uClass = r.upside_pct >= 0 ? "upside-pos" : "upside-neg";
                  const uSign = r.upside_pct >= 0 ? "+" : "";
                  const normR = normalizeRating(r.rating);
                  return `
              <div class="rec-row">
                <strong>${r.broker}</strong>
                <span class="${ratingBadgeClass(normR)}">${normR}</span>
                <span>Riktkurs: <strong>${formatNumber(r.target)} ${r.currency}</strong></span>
                <span class="${uClass}">${uSign}${formatNumber(r.upside_pct, 1)} %</span>
                <div class="rec-source">
                  Datum: ${r.date} · Källa: ${
                    r.source_url
                      ? `<a href="${r.source_url}" target="_blank" rel="noopener" style="color:#38bdf8;">${r.note || "Länk"}</a>`
                      : r.note || ""
                  }
                </div>
              </div>
            `;
                })
                .join("")
            : `<div class="subtitle">Inga registrerade analyshus-rekommendationer matchar filtret för denna aktie ännu.</div>`
        }
      </div>
    </article>
  `;
}

function renderStocks() {
  const searchVal = (document.getElementById("search-input")?.value || "").trim().toLowerCase();
  const brokerVal = document.getElementById("broker-filter")?.value || "ALL";
  const ratingVal = document.getElementById("rating-filter")?.value || "ALL";
  const ownershipVal = document.getElementById("ownership-filter")?.value || "ALL";
  const sortVal = document.getElementById("sort-select")?.value || "upside_desc";

  let filtered = (appData.stocks || []).filter((s) => {
    if (ownershipVal === "PORTFOLIO" && !s.in_portfolio) return false;
    if (ownershipVal === "WATCHLIST" && !isWatched(s.ticker)) return false;
    if (ownershipVal === "CANDIDATES" && s.in_portfolio) return false;

    if (searchVal) {
      const hay = `${s.ticker} ${s.isin || ""} ${s.name} ${s.sector || ""}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }

    if (brokerVal !== "ALL" || ratingVal !== "ALL") {
      const matchingRecs = (s.recommendations || []).filter((r) => {
        const bMatch = brokerVal === "ALL" || r.broker === brokerVal;
        const rMatch = ratingVal === "ALL" || normalizeRating(r.rating) === ratingVal;
        return bMatch && rMatch;
      });
      if (!matchingRecs.length) return false;
    }

    return true;
  });

  filtered.sort((a, b) => {
    if (sortVal === "weight_desc") {
      if ((b.weight_pct || 0) !== (a.weight_pct || 0)) return (b.weight_pct || 0) - (a.weight_pct || 0);
      return calcAvgUpside(b, brokerVal) - calcAvgUpside(a, brokerVal);
    }
    if (sortVal === "upside_desc") return calcAvgUpside(b, brokerVal) - calcAvgUpside(a, brokerVal);
    if (sortVal === "max_upside_desc") return calcMaxUpside(b, brokerVal) - calcMaxUpside(a, brokerVal);
    if (sortVal === "buy_count_desc") return countBuys(b) - countBuys(a);
    if (sortVal === "name_asc") return a.name.localeCompare(b.name, "sv");
    return 0;
  });

  const summaryEl = document.getElementById("results-summary");
  const totalRecsCount = filtered.reduce((acc, s) => acc + (s.recommendations || []).length, 0);
  if (summaryEl) {
    summaryEl.textContent = `Visar ${filtered.length} aktier med totalt ${totalRecsCount} riktkurser/rekommendationer. Klicka på «☆ Bevaka» på ett kort för att lägga aktien i din Bevakningslista.`;
  }

  const grid = document.getElementById("stocks-grid");
  if (!grid) return;

  if (!filtered.length) {
    grid.innerHTML = `<div class="editor-card">Inga aktier matchar dina filter. Prova att återställa filtren ovan eller lägg till aktier i din portfölj.</div>`;
    return;
  }

  grid.innerHTML = filtered.map((s) => buildStockCardHtml(s, brokerVal, ratingVal, false)).join("");
}

function populateWatchlistSelect() {
  const sel = document.getElementById("wl-select-existing");
  if (!sel) return;
  const currentVal = sel.value;
  const watchedSet = getWatchlistSet();
  const options = [`<option value="">-- Välj aktie att bevaka --</option>`];
  (appData.stocks || [])
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, "sv"))
    .forEach((s) => {
      const mark = watchedSet.has(s.ticker.toUpperCase()) ? " (Redan i listan)" : "";
      options.push(`<option value="${s.ticker}">${s.name} (${s.ticker})${mark}</option>`);
    });
  sel.innerHTML = options.join("");
  sel.value = currentVal;
}

function renderWatchlist() {
  (appData.watchlist || []).forEach((wt) => ensureStockExists(wt));
  populateWatchlistSelect();
  if (typeof window.enrichWatchlistDropdown === "function") {
    window.enrichWatchlistDropdown();
  }
  const searchVal = (document.getElementById("wl-search")?.value || "").trim().toLowerCase();
  const watchedSet = getWatchlistSet();

  const list = (appData.stocks || []).filter((s) => {
    if (!watchedSet.has(s.ticker.toUpperCase())) return false;
    if (searchVal) {
      const hay = `${s.ticker} ${s.isin || ""} ${s.name} ${s.sector || ""}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }
    return true;
  });

  list.sort((a, b) => calcAvgUpside(b) - calcAvgUpside(a));

  const summaryEl = document.getElementById("wl-summary");
  if (summaryEl) {
    summaryEl.textContent = `Du har ${list.length} aktier i «Bevakningslista». Klicka på «★ Bevakas» på ett kort för att ta bort aktien från listan.`;
  }

  const grid = document.getElementById("watchlist-grid");
  if (!grid) return;
  if (!list.length) {
    grid.innerHTML = `<div class="editor-card">Din Bevakningslista är tom. Välj en aktie i rullgardinsmenyn ovan eller klicka på «☆ Bevaka» på valfritt aktiekort!</div>`;
    return;
  }
  grid.innerHTML = list.map((s) => buildStockCardHtml(s, "ALL", "ALL", true)).join("");
}

function getMonthAvg(stock, monthNum) {
  const m = (stock.seasonality?.months || []).find((x) => Number(x.month) === Number(monthNum));
  return m ? Number(m.avg_pct || 0) : -999;
}

function renderSeasonality() {
  const searchVal = (document.getElementById("seas-search")?.value || "").trim().toLowerCase();
  const scopeVal = document.getElementById("seas-scope")?.value || "ALL";
  const monthFilter = document.getElementById("seas-month-filter")?.value || "ALL";
  const sortVal = document.getElementById("seas-sort")?.value || "focus_month_desc";

  let list = (appData.stocks || []).filter((s) => {
    if (!s.seasonality) return false;
    if (scopeVal === "PORTFOLIO" && !s.in_portfolio) return false;
    if (scopeVal === "WATCHLIST" && !isWatched(s.ticker)) return false;
    if (scopeVal === "CANDIDATES" && s.in_portfolio) return false;

    if (searchVal) {
      const hay = `${s.ticker} ${s.name} ${s.sector || ""} ${s.seasonality.summary_sv || ""}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }

    if (monthFilter !== "ALL") {
      const avgM = getMonthAvg(s, Number(monthFilter));
      if (avgM <= 0) return false;
    }
    return true;
  });

  const focusMonthNum = monthFilter !== "ALL" ? Number(monthFilter) : 12;

  list.sort((a, b) => {
    if (sortVal === "focus_month_desc") return getMonthAvg(b, focusMonthNum) - getMonthAvg(a, focusMonthNum);
    if (sortVal === "nov_desc") return getMonthAvg(b, 11) - getMonthAvg(a, 11);
    if (sortVal === "dec_desc") return getMonthAvg(b, 12) - getMonthAvg(a, 12);
    if (sortVal === "jan_desc") return getMonthAvg(b, 1) - getMonthAvg(a, 1);
    if (sortVal === "weight_desc") return (b.weight_pct || 0) - (a.weight_pct || 0);
    if (sortVal === "name_asc") return a.name.localeCompare(b.name, "sv");
    return 0;
  });

  const summaryEl = document.getElementById("seas-summary");
  if (summaryEl) {
    summaryEl.textContent = `Visar 10-års månatligt säsongsmönster för ${list.length} aktier. Håll muspekaren över en månad (Jan–Dec) för att se träffsäkerhet (% positiva år).`;
  }

  const grid = document.getElementById("seasonality-grid");
  if (!grid) return;
  if (!list.length) {
    grid.innerHTML = `<div class="editor-card">Inga aktier matchar säsongsfiltret.</div>`;
    return;
  }
  grid.innerHTML = list.map((s) => buildStockCardHtml(s, "ALL", "ALL", true)).join("");
}

function renderBorsmeldinger() {
  const tbody = document.getElementById("bm-tbody");
  if (!tbody) return;

  const searchVal = (document.getElementById("bm-search")?.value || "").trim().toLowerCase();
  const exchVal = document.getElementById("bm-exchange")?.value || "ALL";
  const relVal = document.getElementById("bm-relevance")?.value || "ALL";
  const catVal = document.getElementById("bm-category")?.value || "ALL";

  const allMsgs = appData.borsmeldinger || [];
  const filtered = allMsgs.filter((m) => {
    const isStockholm =
      m.market === "STOCKHOLM" ||
      String(m.exchange || "").toLowerCase().includes("stockholm") ||
      String(m.full_ticker || "").endsWith(".ST");
    const isOslo =
      m.market === "OSLO" ||
      String(m.exchange || "").toLowerCase().includes("oslo") ||
      String(m.full_ticker || "").endsWith(".OL");

    if (exchVal === "STOCKHOLM" && !isStockholm) return false;
    if (exchVal === "OSLO" && !isOslo) return false;

    const isWatchedTicker = isWatched(m.full_ticker || `${m.ticker}.ST`) || isWatched(`${m.ticker}.OL`);
    if (relVal === "STOCKHOLM_LISTED" && !(isStockholm && m.is_candidate)) return false;
    if (relVal === "MINE_AKSJER" && !m.in_portfolio) return false;
    if (relVal === "WATCHLIST" && !isWatchedTicker) return false;
    if (relVal === "MINE_OG_KANDIDATER" && !(m.in_portfolio || m.is_candidate || isWatchedTicker)) return false;
    if (relVal === "OVRIGA_BOLAG" && (m.in_portfolio || m.is_candidate)) return false;

    const catUpper = (m.category || "").toUpperCase();
    const titleUpper = (m.title || "").toUpperCase();
    if (catVal === "INNSIDE" && !catUpper.includes("INSYN") && !catUpper.includes("INNSIDE") && !catUpper.includes("FLAGG")) {
      return false;
    }
    if (
      catVal === "RAPPORT" &&
      !catUpper.includes("RAPPORT") &&
      !catUpper.includes("DELÅR") &&
      !catUpper.includes("FINANSIELL")
    ) {
      return false;
    }
    if (
      catVal === "ORDER" &&
      !catUpper.includes("ORDER") &&
      !catUpper.includes("FÖRVÄRV") &&
      !titleUpper.includes("ORDER") &&
      !titleUpper.includes("FÖRVÄRV") &&
      !titleUpper.includes("ACQUIRE") &&
      !titleUpper.includes("AWARD")
    ) {
      return false;
    }
    if (
      catVal === "FLAGGING" &&
      !catUpper.includes("FLAGG") &&
      !catUpper.includes("KAPITAL") &&
      !catUpper.includes("ÅTERKÖP") &&
      !titleUpper.includes("ÅTERKÖP") &&
      !titleUpper.includes("BUYBACK")
    ) {
      return false;
    }
    if (
      catVal === "ANNEN" &&
      (catUpper.includes("INSYN") ||
        catUpper.includes("INNSIDE") ||
        catUpper.includes("RAPPORT") ||
        catUpper.includes("ORDER") ||
        catUpper.includes("ÅTERKÖP"))
    ) {
      return false;
    }

    if (searchVal) {
      const hay = `${m.ticker} ${m.full_ticker || ""} ${m.issuer_name} ${m.title} ${m.category} ${m.exchange || ""}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }
    return true;
  });

  const stCount = allMsgs.filter(
    (m) => m.market === "STOCKHOLM" || String(m.exchange || "").toLowerCase().includes("stockholm")
  ).length;
  const osloCount = allMsgs.length - stCount;

  const summaryEl = document.getElementById("bm-summary");
  if (summaryEl) {
    summaryEl.textContent = `Visar ${filtered.length} av ${allMsgs.length} börsmeddelanden (${stCount} från Stockholmsbörsen via MFN/Cision och ${osloCount} från Oslo Börs NewsWeb).`;
  }

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="5">Inga börsmeddelanden matchar valt filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((m) => {
      const isStockholm =
        m.market === "STOCKHOLM" ||
        String(m.exchange || "").toLowerCase().includes("stockholm") ||
        String(m.full_ticker || "").endsWith(".ST");
      const watched = isWatched(m.full_ticker || `${m.ticker}.ST`) || isWatched(`${m.ticker}.OL`);

      const exchBadge = isStockholm
        ? `<span class="badge" style="background:rgba(56,189,248,0.14);color:#38bdf8;border:1px solid rgba(56,189,248,0.35);">Stockholmsbörsen</span>`
        : `<span class="badge" style="background:#1e293b;color:#94a3b8;">Oslo Börs</span>`;

      let statusBadge = "";
      if (m.in_portfolio) {
        statusBadge = ` <span class="badge badge-portfolio">Min aktie</span>`;
      } else if (watched) {
        statusBadge = ` <span class="badge badge-buy">★ Bevakas</span>`;
      } else if (m.is_candidate) {
        statusBadge = ` <span class="badge badge-hold">Analyserat bolag</span>`;
      }

      return `
        <tr>
          <td style="white-space: nowrap;">${m.published}</td>
          <td>${exchBadge}${statusBadge}</td>
          <td><strong>${m.full_ticker || m.ticker}</strong><br/><span style="font-size:0.76rem;color:#94a3b8;">${m.issuer_name || ""}</span></td>
          <td><span style="font-size:0.78rem;color:#cbd5e1;">${m.category}</span></td>
          <td><a href="${m.url}" target="_blank" rel="noopener" style="color:#38bdf8;font-weight:600;">${m.title}</a></td>
        </tr>
      `;
    })
    .join("");
}

function renderEditorTable() {
  const tbody = document.getElementById("editor-tbody");
  const cashInput = document.getElementById("edit-cash-input");
  if (cashInput && appData.metadata) {
    cashInput.value = Number(appData.metadata.cash_sek || 0);
  }
  if (!tbody) return;

  const sorted = [...(appData.stocks || [])].sort((a, b) => {
    if (a.in_portfolio !== b.in_portfolio) return a.in_portfolio ? -1 : 1;
    if ((b.value_sek || 0) !== (a.value_sek || 0)) return (b.value_sek || 0) - (a.value_sek || 0);
    return a.name.localeCompare(b.name, "sv");
  });

  tbody.innerHTML = sorted
    .map((s) => {
      const uSek = s.unrealized_sek || 0;
      const uPct = s.unrealized_pct || 0;
      const uClass = uSek >= 0 ? "upside-pos" : "upside-neg";
      const uSign = uSek >= 0 ? "+" : "";
      const safeTicker = s.ticker.replace(/'/g, "\\'");
      const watched = isWatched(s.ticker);

      return `
        <tr>
          <td>
            <input type="checkbox" ${s.in_portfolio ? "checked" : ""} onchange="window.toggleInPortfolio('${safeTicker}', this.checked)" />
          </td>
          <td>
            <button class="btn-watch ${watched ? "active" : ""}" onclick="window.toggleWatchlist('${safeTicker}')">
              ${watched ? "★ Bevakas" : "☆ Bevaka"}
            </button>
          </td>
          <td>
            <strong>${s.name}</strong><br/>
            <span style="font-size:0.76rem;color:#94a3b8;">${s.ticker}${s.isin ? ` · ${s.isin}` : ""} (${s.currency})</span>
          </td>
          <td>
            <input type="text" class="inline-input" style="width:125px;" value="${s.sector || ""}" onchange="window.updateStockField('${safeTicker}', 'sector', this.value)" />
          </td>
          <td>
            <input type="number" step="1" class="inline-input" value="${s.shares || 0}" onchange="window.updateStockField('${safeTicker}', 'shares', this.value)" />
          </td>
          <td>
            <input type="number" step="0.01" class="inline-input" value="${s.gav || 0}" onchange="window.updateStockField('${safeTicker}', 'gav', this.value)" />
          </td>
          <td>
            <input type="number" step="0.01" class="inline-input" value="${s.price || 0}" onchange="window.updateStockField('${safeTicker}', 'price', this.value)" />
          </td>
          <td><strong>${s.in_portfolio ? `${formatInt(s.value_sek)} SEK` : "0 SEK"}</strong></td>
          <td class="${s.in_portfolio ? uClass : ""}">
            ${s.in_portfolio ? `${uSign}${formatInt(uSek)} SEK (${uSign}${formatNumber(uPct)} %)` : "–"}
          </td>
          <td>${s.in_portfolio ? `${formatNumber(s.weight_pct, 1)} %` : "0,0 %"}</td>
          <td>
            <button class="btn btn-danger" style="padding:0.25rem 0.55rem;font-size:0.75rem;" onclick="window.removeStock('${safeTicker}')">Ta bort</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

window.toggleInPortfolio = function (ticker, checked) {
  const s = appData.stocks.find((item) => item.ticker === ticker);
  if (!s) return;
  s.in_portfolio = Boolean(checked);
  if (checked && (!s.shares || s.shares <= 0)) {
    s.shares = 10;
  }
  if (!checked) {
    s.shares = 0;
  }
  recomputePortfolioMetrics();
  saveLocalOverrides();
  refreshAllViews();
};

window.updateStockField = function (ticker, field, rawVal) {
  const s = appData.stocks.find((item) => item.ticker === ticker);
  if (!s) return;
  if (field === "sector") {
    s.sector = String(rawVal || "").trim() || "Övrigt";
  } else {
    const num = Number(rawVal);
    s[field] = isNaN(num) ? 0 : num;
    if (field === "shares") {
      s.in_portfolio = s.shares > 0;
    }
  }
  recomputePortfolioMetrics();
  saveLocalOverrides();
  refreshAllViews();
};

window.removeStock = function (ticker) {
  appData.stocks = appData.stocks.filter((item) => item.ticker !== ticker);
  recomputePortfolioMetrics();
  saveLocalOverrides();
  refreshAllViews();
};

function renderRebalanceAndDaily() {
  const meta = appData.metadata || {};
  const portStocks = (appData.stocks || []).filter((s) => s.in_portfolio && s.shares > 0);
  const dailyTbody = document.getElementById("daily-values-tbody");

  if (dailyTbody) {
    if (portStocks.length === 0) {
      dailyTbody.innerHTML = `
        <tr>
          <td colspan="6">
            Portföljen är för närvarande tom (0 SEK). Gå till fliken <strong>Redigera aktielista &amp; CSV-import</strong> för att ladda upp en CSV-fil eller lägga till dina aktier manuellt.
          </td>
        </tr>
      `;
    } else {
      const nowStr = new Date().toLocaleString("sv-SE", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      const sign = (meta.day_change_sek || 0) >= 0 ? "+" : "";
      const cls = (meta.day_change_sek || 0) >= 0 ? "upside-pos" : "upside-neg";
      const uSign = (meta.unrealized_pnl_sek || 0) >= 0 ? "+" : "";
      const uCls = (meta.unrealized_pnl_sek || 0) >= 0 ? "upside-pos" : "upside-neg";

      dailyTbody.innerHTML = `
        <tr>
          <td><strong>${nowStr.slice(0, 10)}</strong></td>
          <td>${nowStr}</td>
          <td><strong>${formatInt(meta.portfolio_value_sek)} SEK</strong></td>
          <td>${formatInt(meta.total_value_sek)} SEK</td>
          <td class="${cls}">${sign}${formatInt(meta.day_change_sek)} SEK (${sign}${formatNumber(meta.day_change_pct)} %)</td>
          <td class="${uCls}">${uSign}${formatInt(meta.unrealized_pnl_sek)} SEK (${uSign}${formatNumber(meta.unrealized_pnl_pct)} %)</td>
        </tr>
      `;
    }
  }

  const rebTbody = document.getElementById("rebalance-tbody");
  if (rebTbody) {
    const plan = appData.rebalancing_plan || [];
    if (portStocks.length === 0) {
      // Visa toppkandidater när portföljen är tom
      const topCandidates = [...(appData.stocks || [])]
        .filter((s) => countBuys(s) >= 2 && s.price > 0)
        .sort((a, b) => calcAvgUpside(b) - calcAvgUpside(a))
        .slice(0, 6);

      rebTbody.innerHTML = topCandidates
        .map(
          (s, idx) => `
          <tr>
            <td><strong>Förslag ${idx + 1}</strong></td>
            <td><span class="badge badge-buy">KÖPKANDIDAT</span></td>
            <td><strong>${s.name}</strong> (${s.ticker})</td>
            <td>Valfritt</td>
            <td>${formatNumber(s.price)} ${s.currency}</td>
            <td>Max 15 % av portföljen</td>
            <td>0,0 % &rarr; 8–12 %</td>
            <td>${countBuys(s)} KÖP-rekommendationer (${s.sector}), snittuppsida <strong>+${formatNumber(calcAvgUpside(s), 1)} %</strong>.</td>
          </tr>
        `
        )
        .join("");
    } else if (plan.length === 0) {
      rebTbody.innerHTML = `
        <tr>
          <td colspan="8">Alla positioner ligger inom 15 %-regeln och alla sektorer ligger under 30 %-taket. Ingen akut ombalansering krävs!</td>
        </tr>
      `;
    } else {
      rebTbody.innerHTML = plan
        .map((row) => {
          const isSell = row.action.includes("SÄLJ") || row.action.includes("TRIMMA");
          return `
            <tr>
              <td><strong>Steg ${row.step}</strong></td>
              <td><span class="${isSell ? "badge badge-sell" : "badge badge-buy"}">${row.action}</span></td>
              <td><strong>${row.name}</strong> (${row.ticker})</td>
              <td>${row.shares > 0 ? `+${row.shares}` : row.shares} st</td>
              <td>${row.price}</td>
              <td class="${row.amount_sek >= 0 ? "upside-pos" : "upside-neg"}">
                ${row.amount_sek >= 0 ? "+" : ""}${formatInt(row.amount_sek)} SEK
              </td>
              <td>${row.weight_change}</td>
              <td>${row.reason}</td>
            </tr>
          `;
        })
        .join("");
    }
  }

  const secTbody = document.getElementById("sector-tbody");
  if (secTbody) {
    const sectors = appData.sectors || [];
    if (!sectors.length) {
      secTbody.innerHTML = `<tr><td colspan="5">Inga sektorer att visa ännu (portföljen är tom).</td></tr>`;
    } else {
      secTbody.innerHTML = sectors
        .map((sec) => {
          const isOver = sec.weight_pct > 30.0;
          return `
            <tr>
              <td><strong>${sec.sector}</strong></td>
              <td>${formatInt(sec.value_sek)} SEK</td>
              <td>${formatNumber(sec.weight_pct, 1)} %</td>
              <td><strong>${sec.target_weight_pct}</strong></td>
              <td><span class="badge ${isOver ? "badge-sell" : "badge-buy"}">${sec.status}</span></td>
            </tr>
          `;
        })
        .join("");
    }
  }
}

function renderModelsAndNews() {
  const modelGrid = document.getElementById("model-grid");
  if (modelGrid) {
    modelGrid.innerHTML = (appData.model_portfolios || [])
      .map((m) => {
        const picks = m.picks || m.tickers || [];
        const inn = (m.changes_in || []).join(", ");
        const ut = (m.changes_out || []).join(", ");
        const changeLine =
          inn || ut
            ? `<div class="stock-meta">In: ${inn || "–"} · Ut: ${ut || "–"}</div>`
            : "";
        const source = m.source_url
          ? `<a href="${m.source_url}" target="_blank" rel="noopener" style="color:#38bdf8;font-size:0.8rem;">Källa &rarr;</a>`
          : "";
        return `
      <div class="stock-card">
        <div class="stock-header">
          <div>
            <div class="stock-title">${m.broker}</div>
            <div class="stock-meta">${m.name} · Uppdaterad ${m.updated || m.published || "–"}</div>
          </div>
          ${source}
        </div>
        <p style="font-size:0.84rem;color:#cbd5e1;">${m.highlights || m.notes || ""}</p>
        ${changeLine}
        <div class="pill-list">
          ${picks.map((p) => `<span class="pill">${p}</span>`).join("")}
        </div>
      </div>
    `;
      })
      .join("");
  }

  const newsTbody = document.getElementById("news-tbody");
  if (newsTbody) {
    const news = appData.news_feed || [];
    if (!news.length) {
      newsTbody.innerHTML = `<tr><td colspan="4">Inga RSS-nyheter hämtade ännu.</td></tr>`;
      return;
    }
    newsTbody.innerHTML = news
      .map(
        (n) => `
      <tr>
        <td style="white-space: nowrap;">${n.published || ""}</td>
        <td><strong>${n.broker || n.source || "Finansnyheter"}</strong></td>
        <td><a href="${n.link}" target="_blank" rel="noopener" style="color:#38bdf8;">${n.title}</a></td>
        <td>
          ${n.detected_ticker ? `<span class="pill">${n.detected_ticker}</span>` : ""}
          ${n.detected_rating ? `<span class="${ratingBadgeClass(n.detected_rating)}">${normalizeRating(n.detected_rating)}</span>` : ""}
          ${n.detected_target ? `<span style="font-size:0.8rem;">Riktkurs: ${n.detected_target}</span>` : ""}
        </td>
      </tr>
    `
      )
      .join("");
  }
}

// --- CSV-TOLK FÖR AVANZA, NORDNET OCH GENERISK CSV ---

function parseNordicNumber(raw) {
  if (raw === null || raw === undefined) return NaN;
  let s = String(raw)
    .replace(/\u00a0/g, " ")
    .replace(/\b(?:SEK|NOK|DKK|EUR|USD|kr|st|aktier)\b/gi, "")
    .trim();
  if (!s) return NaN;
  // Ta bort mellanslag som tusentalsavgränsare
  s = s.replace(/\s+/g, "");
  // Om både punkt och komma finns (t.ex. 1.234,56 eller 1,234.56)
  if (s.includes(",") && s.includes(".")) {
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      s = s.replace(/,/g, "");
    }
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  }
  const n = Number(s);
  return isNaN(n) ? NaN : n;
}

function splitCsvLine(line, delimiter) {
  const result = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function normalizeTickerLookupKey(str) {
  return String(str || "")
    .toUpperCase()
    .replace(/\.(ST|OL|CO|HE)$/i, "")
    .replace(/[\s_-]+/g, "")
    .trim();
}

function findMatchingStockInDb(tickerOrName, isinCode) {
  const stocks = appData.stocks || [];
  const cleanIsin = String(isinCode || "").toUpperCase().trim();
  if (cleanIsin && cleanIsin.length === 12) {
    const byIsin = stocks.find((s) => String(s.isin || "").toUpperCase() === cleanIsin);
    if (byIsin) return byIsin;
  }

  const raw = String(tickerOrName || "").trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();

  // 1. Exakt ticker-match
  let match = stocks.find((s) => s.ticker.toUpperCase() === upper);
  if (match) return match;

  // 2. Normaliserad ticker-bas (t.ex. "INVE B" == "INVE-B.ST", "VOLV B" == "VOLV-B.ST")
  const normKey = normalizeTickerLookupKey(upper);
  if (normKey.length >= 2) {
    match = stocks.find((s) => normalizeTickerLookupKey(s.ticker) === normKey);
    if (match) return match;
  }

  // 3. Namnmatchning (t.ex. "Investor", "Volvo", "Atlas Copco", "Saab")
  const lower = raw.toLowerCase();
  match = stocks.find((s) => {
    const sName = s.name.toLowerCase();
    const sBase = sName
      .replace(/\(ser\.\s*[ab]\)/gi, "")
      .replace(/\b(ab|asa|a\/s|oyj|plc|ltd)\b/gi, "")
      .trim();
    return sName === lower || (sBase.length >= 4 && (lower.includes(sBase) || sBase.includes(lower)));
  });
  return match || null;
}

function buildStandardizedTicker(rawTicker, currency) {
  let t = String(rawTicker || "")
    .toUpperCase()
    .trim()
    .replace(/\s+/g, "-");
  if (!t) return "";
  if (/\.(ST|OL|CO|HE|US|DE)$/i.test(t)) return t;
  const cur = String(currency || "SEK").toUpperCase();
  if (cur === "NOK") return `${t}.OL`;
  if (cur === "DKK") return `${t}.CO`;
  if (cur === "EUR") return `${t}.HE`;
  return `${t}.ST`;
}

function parseAndImportCsv(csvText, mode = "replace") {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  if (!lines.length) {
    return { imported: 0, message: "Filen eller texten är tom." };
  }

  // Identifiera avgränsare (; , eller \t) på första raden
  const firstLine = lines[0];
  let delimiter = ";";
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;

  if (tabCount > semiCount && tabCount >= commaCount && tabCount > 0) {
    delimiter = "\t";
  } else if (semiCount > 0) {
    delimiter = ";";
  } else if (commaCount > 0) {
    delimiter = ",";
  } else {
    delimiter = " ";
  }

  const firstCells = delimiter === " " ? firstLine.split(/\s+/) : splitCsvLine(firstLine, delimiter);
  const headerKeywords = [
    "ticker", "kortnamn", "symbol", "aktie", "värdepapper", "vardepapper", "namn", "bolag", "instrument",
    "isin", "antal", "volym", "innehav", "shares", "qty", "gav", "inköpskurs", "inkopskurs", "snittkurs",
    "anskaffningskurs", "kurs", "senast", "valuta", "currency", "sektor"
  ];

  const hasHeader = firstCells.some((c) =>
    headerKeywords.includes(
      c
        .toLowerCase()
        .replace(/[^a-zåäö0-9]/gi, "")
        .trim()
    )
  );

  let colMap = {
    ticker: 0,
    name: -1,
    isin: -1,
    shares: 1,
    gav: 2,
    price: 3,
    currency: 4,
    sector: 5,
  };

  let startRow = 0;
  if (hasHeader) {
    startRow = 1;
    colMap = { ticker: -1, name: -1, isin: -1, shares: -1, gav: -1, price: -1, currency: -1, sector: -1 };
    firstCells.forEach((rawCol, idx) => {
      const col = rawCol.toLowerCase().trim();
      if (["ticker", "kortnamn", "symbol"].includes(col) && colMap.ticker === -1) {
        colMap.ticker = idx;
      } else if (["värdepapper", "vardepapper", "namn", "bolag", "aktie", "instrument", "name"].includes(col)) {
        if (colMap.name === -1) colMap.name = idx;
        if (colMap.ticker === -1) colMap.ticker = idx;
      } else if (col.includes("isin") && colMap.isin === -1) {
        colMap.isin = idx;
      } else if (
        (["antal", "antal aktier", "volym", "innehav", "shares", "quantity", "qty", "st"].includes(col) ||
          col.startsWith("antal")) &&
        colMap.shares === -1
      ) {
        colMap.shares = idx;
      } else if (
        (["gav", "inköpskurs", "inkopskurs", "snittkurs", "anskaffningskurs", "genomsnittlig anskaffningskurs", "kostpris", "avg_price", "cost", "gav (kr)"].includes(col) ||
          col.includes("gav") ||
          col.includes("inköpskurs") ||
          col.includes("snittkurs") ||
          col.includes("anskaffningskurs")) &&
        colMap.gav === -1
      ) {
        colMap.gav = idx;
      } else if (
        ["kurs", "senast", "senaste kurs", "aktuell kurs", "marknadskurs", "price", "last", "slutkurs"].includes(col) &&
        colMap.price === -1
      ) {
        colMap.price = idx;
      } else if (
        (["valuta", "currency", "handelsvaluta", "instrumentvaluta"].includes(col) || col.includes("valuta")) &&
        colMap.currency === -1
      ) {
        colMap.currency = idx;
      } else if (["sektor", "bransch", "sector"].includes(col) && colMap.sector === -1) {
        colMap.sector = idx;
      }
    });
  }

  if (mode === "replace") {
    appData.stocks.forEach((s) => {
      s.in_portfolio = false;
      s.shares = 0;
    });
  }

  let importedCount = 0;
  const importedNames = [];

  for (let r = startRow; r < lines.length; r++) {
    const rowStr = lines[r];
    const cells = delimiter === " " ? rowStr.split(/\s+/) : splitCsvLine(rowStr, delimiter);
    if (cells.length < 2) continue;

    const rawTicker = colMap.ticker >= 0 ? cells[colMap.ticker] || "" : cells[0] || "";
    const rawName = colMap.name >= 0 ? cells[colMap.name] || "" : rawTicker;
    const rawIsin = colMap.isin >= 0 ? cells[colMap.isin] || "" : "";
    const sharesVal = colMap.shares >= 0 ? parseNordicNumber(cells[colMap.shares]) : parseNordicNumber(cells[1]);
    const gavVal = colMap.gav >= 0 ? parseNordicNumber(cells[colMap.gav]) : parseNordicNumber(cells[2]);
    const priceVal = colMap.price >= 0 ? parseNordicNumber(cells[colMap.price]) : NaN;
    const rawCurrency =
      colMap.currency >= 0 && cells[colMap.currency]
        ? cells[colMap.currency].toUpperCase().trim()
        : "";
    const rawSector = colMap.sector >= 0 && cells[colMap.sector] ? cells[colMap.sector].trim() : "";

    if (isNaN(sharesVal) || sharesVal <= 0) continue;

    let existing = findMatchingStockInDb(rawTicker, rawIsin) || findMatchingStockInDb(rawName, rawIsin);

    if (existing) {
      existing.in_portfolio = true;
      existing.shares = sharesVal;
      if (!isNaN(gavVal) && gavVal > 0) existing.gav = gavVal;
      if (!isNaN(priceVal) && priceVal > 0 && (!existing.price || existing.price <= 0)) {
        existing.price = priceVal;
      }
      if (rawSector) existing.sector = rawSector;
      importedCount++;
      importedNames.push(`${existing.ticker} (${sharesVal} st)`);
    } else {
      const inferredCur =
        rawCurrency ||
        (rawIsin.startsWith("NO")
          ? "NOK"
          : rawIsin.startsWith("DK")
          ? "DKK"
          : rawIsin.startsWith("FI")
          ? "EUR"
          : "SEK");
      const newTicker = buildStandardizedTicker(rawTicker || rawName, inferredCur);
      if (!newTicker) continue;

      const fallbackPrice = !isNaN(priceVal) && priceVal > 0 ? priceVal : !isNaN(gavVal) && gavVal > 0 ? gavVal : 100;
      const newStock = {
        ticker: newTicker,
        isin: rawIsin || "",
        name: rawName || newTicker,
        exchange: newTicker.endsWith(".ST")
          ? "SSE"
          : newTicker.endsWith(".OL")
          ? "OSE"
          : newTicker.endsWith(".CO")
          ? "CSE"
          : "NORDIC",
        currency: inferredCur,
        sector: rawSector || "Övrigt",
        in_portfolio: true,
        shares: sharesVal,
        gav: !isNaN(gavVal) && gavVal > 0 ? gavVal : fallbackPrice,
        price: fallbackPrice,
        prev_close: fallbackPrice,
        day_change_pct: 0,
        recommendations: [],
      };
      appData.stocks.push(newStock);
      importedCount++;
      importedNames.push(`${newStock.ticker} (${sharesVal} st)`);
    }
  }

  if (importedCount > 0) {
    recomputePortfolioMetrics();
    saveLocalOverrides();
    refreshAllViews();
  }

  return {
    imported: importedCount,
    message:
      importedCount > 0
        ? `Importerade ${importedCount} aktieinnehav: ${importedNames.slice(0, 6).join(", ")}${
            importedNames.length > 6 ? " m.fl." : ""
          }. Portföljvärde och 15 %/30 %-regler har uppdaterats!`
        : "Kunde inte hitta några giltiga rader med aktie och antal (>0). Kontrollera kolumnnamnen eller prova exempel-CSV.",
  };
}

function downloadSampleCsv() {
  const sample = [
    "Kortnamn;Värdepapper;ISIN;Antal;GAV;Valuta;Sektor",
    "INVE-B.ST;Investor AB (ser. B);SE0015811963;140;288,50;SEK;Investmentbolag",
    "VOLV-B.ST;AB Volvo (ser. B);SE0000115446;130;274,00;SEK;Industri",
    "ATCO-A.ST;Atlas Copco AB (ser. A);SE0017486889;190;166,50;SEK;Industri",
    "AZN.ST;AstraZeneca PLC;GB0009895292;22;1690,00;SEK;Hälsovård / Läkemedel",
    "SAAB-B.ST;Saab AB (ser. B);SE0021921269;145;226,00;SEK;Försvar & Säkerhet",
    "SYNSAM.ST;Synsam AB;SE0016829667;520;51,50;SEK;Detaljhandel / Optik",
    "NDA-SE.ST;Nordea Bank Abp;FI4000297767;240;128,00;SEK;Bank & Finans",
  ].join("\n");

  const blob = new Blob(["\uFEFF" + sample], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "exempel-portfolj-aktier.csv";
  a.click();
  URL.revokeObjectURL(url);
}

async function pushToGitHub() {
  const tokenInput = document.getElementById("gh-token-input");
  const statusEl = document.getElementById("gh-sync-status");
  const token = (tokenInput?.value || "").trim();
  if (!token) {
    if (statusEl) statusEl.textContent = "Ange en giltig GitHub Personal Access Token först.";
    return;
  }
  localStorage.setItem(GH_TOKEN_KEY, token);
  if (statusEl) statusEl.textContent = "Laddar upp uppdaterad data/recommendations.json till rolldan/aktier...";

  try {
    const apiUrl = "https://api.github.com/repos/rolldan/aktier/contents/data/recommendations.json";
    const getResp = await fetch(apiUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
      },
    });
    if (!getResp.ok) {
      throw new Error(`Kunde inte läsa filens SHA från GitHub (${getResp.status})`);
    }
    const fileMeta = await getResp.json();
    const jsonStr = JSON.stringify(appData, null, 2) + "\n";
    const encoded = btoa(unescape(encodeURIComponent(jsonStr)));

    const putResp = await fetch(apiUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: `Manuell portföljuppdatering (${new Date().toISOString().slice(0, 16)})`,
        content: encoded,
        sha: fileMeta.sha,
        branch: "main",
      }),
    });

    if (!putResp.ok) {
      const errTxt = await putResp.text();
      throw new Error(`GitHub PUT misslyckades (${putResp.status}): ${errTxt}`);
    }
    if (statusEl) {
      statusEl.style.color = "#34d399";
      statusEl.textContent = "Sparat till GitHub (rolldan/aktier)! GitHub Pages uppdateras inom ca 30–60 sekunder.";
    }
  } catch (err) {
    if (statusEl) {
      statusEl.style.color = "#f87171";
      statusEl.textContent = `Fel vid GitHub-synk: ${err.message}`;
    }
  }
}

function switchToTab(tabId) {
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-tab") === tabId);
  });
  document.querySelectorAll(".panel").forEach((p) => {
    p.classList.toggle("active", p.id === tabId);
  });
}

function setupTabsAndListeners() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchToTab(btn.getAttribute("data-tab"));
    });
  });

  document.getElementById("goto-import-btn")?.addEventListener("click", () => {
    switchToTab("panel-editor");
  });

  ["search-input", "broker-filter", "rating-filter", "ownership-filter", "sort-select"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", renderStocks);
      el.addEventListener("change", renderStocks);
    }
  });

  ["bm-search", "bm-exchange", "bm-relevance", "bm-category"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", renderBorsmeldinger);
      el.addEventListener("change", renderBorsmeldinger);
    }
  });

  ["seas-search", "seas-scope", "seas-month-filter", "seas-sort"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener("input", renderSeasonality);
      el.addEventListener("change", renderSeasonality);
    }
  });

  document.getElementById("wl-search")?.addEventListener("input", renderWatchlist);

  document.getElementById("wl-add-btn")?.addEventListener("click", () => {
    const selEl = document.getElementById("wl-select-existing");
    const customTickerEl = document.getElementById("wl-custom-ticker");
    const customNameEl = document.getElementById("wl-custom-name");

    const chosenTicker = (selEl?.value || "").trim().toUpperCase();
    const typedTickerRaw = (customTickerEl?.value || "").trim().toUpperCase();
    const typedName = (customNameEl?.value || "").trim();

    let tickerToAdd = chosenTicker || typedTickerRaw;
    if (!tickerToAdd) return;
    if (!tickerToAdd.includes(".")) {
      tickerToAdd = `${tickerToAdd}.ST`;
    }

    ensureStockExists(tickerToAdd, typedName);

    if (!isWatched(tickerToAdd)) {
      appData.watchlist.push(tickerToAdd);
      saveWatchlistToLocal();
    }
    saveLocalOverrides();

    if (selEl) selEl.value = "";
    if (customTickerEl) customTickerEl.value = "";
    if (customNameEl) customNameEl.value = "";
    refreshAllViews();
  });

  document.getElementById("reset-watchlist-btn")?.addEventListener("click", async () => {
    localStorage.removeItem(WATCHLIST_STORAGE_KEY);
    await fetchFreshServerData();
  });

  // CSV-uppladdning
  const csvFileInput = document.getElementById("csv-file-input");
  const csvUploadBtn = document.getElementById("csv-upload-btn");
  const csvFeedback = document.getElementById("csv-import-feedback");

  const handleCsvFileUpload = () => {
    const file = csvFileInput?.files?.[0];
    if (!file) {
      if (csvFeedback) {
        csvFeedback.style.color = "#fbbf24";
        csvFeedback.textContent = "Välj en CSV-fil från din dator först.";
      }
      return;
    }
    const mode = document.getElementById("csv-import-mode")?.value || "replace";
    const reader = new FileReader();
    reader.onload = (evt) => {
      const content = String(evt.target?.result || "");
      const res = parseAndImportCsv(content, mode);
      if (csvFeedback) {
        csvFeedback.style.color = res.imported > 0 ? "#34d399" : "#f87171";
        csvFeedback.textContent = res.message;
      }
    };
    reader.readAsText(file, "UTF-8");
  };

  csvUploadBtn?.addEventListener("click", handleCsvFileUpload);
  csvFileInput?.addEventListener("change", handleCsvFileUpload);

  document.getElementById("download-sample-csv-btn")?.addEventListener("click", downloadSampleCsv);

  document.getElementById("clear-portfolio-btn")?.addEventListener("click", () => {
    (appData.stocks || []).forEach((s) => {
      s.in_portfolio = false;
      s.shares = 0;
    });
    if (appData.metadata) appData.metadata.cash_sek = 0;
    localStorage.removeItem(LOCAL_STORAGE_KEY);
    recomputePortfolioMetrics();
    showLocalOverrideBanner();
    refreshAllViews();
    if (csvFeedback) {
      csvFeedback.style.color = "#38bdf8";
      csvFeedback.textContent = "Portföljen har nollställts (0 innehav).";
    }
  });

  document.getElementById("edit-cash-input")?.addEventListener("change", (e) => {
    const val = Number(e.target.value);
    appData.metadata.cash_sek = isNaN(val) ? 0 : val;
    recomputePortfolioMetrics();
    saveLocalOverrides();
    refreshAllViews();
  });

  document.getElementById("add-stock-btn")?.addEventListener("click", () => {
    const rawTicker = (document.getElementById("new-ticker")?.value || "").trim().toUpperCase();
    if (!rawTicker) return;
    const currency = document.getElementById("new-currency")?.value || "SEK";
    const ticker = buildStandardizedTicker(rawTicker, currency);
    const name = (document.getElementById("new-name")?.value || ticker).trim();
    const sector = (document.getElementById("new-sector")?.value || "Övrigt").trim();
    const shares = Number(document.getElementById("new-shares")?.value || 0);
    const gav = Number(document.getElementById("new-gav")?.value || 0);
    const price = Number(document.getElementById("new-price")?.value || gav || 0);

    let existing = appData.stocks.find((s) => s.ticker.toUpperCase() === ticker);
    if (existing) {
      existing.name = name || existing.name;
      existing.sector = sector || existing.sector;
      existing.currency = currency;
      existing.shares = shares;
      existing.in_portfolio = shares > 0;
      if (gav > 0) existing.gav = gav;
      if (price > 0) existing.price = price;
    } else {
      appData.stocks.push({
        ticker,
        name,
        exchange: currency === "SEK" ? "SSE" : currency === "NOK" ? "OSE" : currency === "DKK" ? "CSE" : "HEX",
        currency,
        sector,
        in_portfolio: shares > 0,
        shares,
        gav,
        price,
        prev_close: price,
        day_change_pct: 0,
        recommendations: [],
      });
    }

    recomputePortfolioMetrics();
    saveLocalOverrides();
    refreshAllViews();
  });

  document.getElementById("bulk-import-btn")?.addEventListener("click", () => {
    const raw = document.getElementById("bulk-paste-input")?.value || "";
    const mode = document.getElementById("csv-import-mode")?.value || "merge";
    const res = parseAndImportCsv(raw, mode);
    if (csvFeedback) {
      csvFeedback.style.color = res.imported > 0 ? "#34d399" : "#f87171";
      csvFeedback.textContent = res.message;
    }
  });

  document.getElementById("export-json-btn")?.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(appData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "recommendations.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("reset-local-btn")?.addEventListener("click", async () => {
    localStorage.removeItem(LOCAL_STORAGE_KEY);
    showLocalOverrideBanner();
    await fetchFreshServerData();
  });

  document.getElementById("save-to-github-btn")?.addEventListener("click", pushToGitHub);
  document.getElementById("refresh-now-btn")?.addEventListener("click", fetchFreshServerData);

  const savedToken = localStorage.getItem(GH_TOKEN_KEY);
  const tokenInput = document.getElementById("gh-token-input");
  if (savedToken && tokenInput) {
    tokenInput.value = savedToken;
  }
}

function refreshAllViews() {
  renderHeaderAndKpis();
  renderStocks();
  renderWatchlist();
  renderSeasonality();
  renderBorsmeldinger();
  renderEditorTable();
  renderRebalanceAndDaily();
  renderModelsAndNews();
}

async function fetchFreshServerData() {
  const resp = await fetch(`data/recommendations.json?t=${Date.now()}`, { cache: "no-store" });
  appData = await resp.json();
  baseServerStocks = JSON.parse(JSON.stringify(appData.stocks || []));
  window.appData = appData;
  applyLocalWatchlistIfPresent();
  applyLocalOverridesIfPresent();
  (appData.watchlist || []).forEach((wt) => ensureStockExists(wt));
  if (typeof window.syncNordicCatalogIntoAppData === "function") {
    window.syncNordicCatalogIntoAppData();
  }
  recomputePortfolioMetrics();
  populateBrokerDropdown();
  refreshAllViews();
  if (typeof window.onAppDataReadyForCloudSync === "function") {
    window.onAppDataReadyForCloudSync();
  }
}

window.getCloudPortfolioState = function () {
  if (!appData) return null;
  return {
    site: "aktier",
    cash: Number(appData.metadata?.cash_sek || 0),
    watchlist: (appData.watchlist || []).map((t) => String(t).toUpperCase()),
    positions: (appData.stocks || []).map((s) => ({
      ticker: s.ticker,
      name: s.name,
      exchange: s.exchange,
      currency: s.currency,
      sector: s.sector,
      in_portfolio: Boolean(s.in_portfolio && Number(s.shares) > 0),
      shares: Number(s.shares || 0),
      gav: Number(s.gav || 0),
      price: Number(s.price || 0),
      prev_close: Number(s.prev_close || s.price || 0),
      day_change_pct: Number(s.day_change_pct || 0),
      seasonality: s.seasonality || null,
      portfolio_action: s.portfolio_action,
      portfolio_rationale: s.portfolio_rationale,
    })),
  };
};

window.applyCloudPortfolioState = function (cloudRow) {
  if (!appData || !cloudRow) return;
  window._isApplyingCloudState = true;
  try {
    if (Array.isArray(cloudRow.watchlist)) {
      appData.watchlist = cloudRow.watchlist.map((t) => String(t).toUpperCase());
      localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(appData.watchlist));
    }
    const ovPayload = {
      saved_at: cloudRow.updated_at || new Date().toISOString(),
      cash_sek: typeof cloudRow.cash === "number" ? cloudRow.cash : Number(cloudRow.cash || 0),
      stocks: Array.isArray(cloudRow.positions) ? cloudRow.positions : [],
    };
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(ovPayload));

    appData.stocks = JSON.parse(JSON.stringify(baseServerStocks.length ? baseServerStocks : appData.stocks));
    if (appData.metadata) appData.metadata.cash_sek = ovPayload.cash_sek;
    applyLocalOverridesIfPresent();
    (appData.watchlist || []).forEach((wt) => ensureStockExists(wt));
    if (typeof window.syncNordicCatalogIntoAppData === "function") {
      window.syncNordicCatalogIntoAppData();
    }
    recomputePortfolioMetrics();
    showLocalOverrideBanner();
    refreshAllViews();
  } finally {
    window._isApplyingCloudState = false;
  }
};

async function init() {
  try {
    await fetchFreshServerData();
    setupTabsAndListeners();
    setInterval(fetchFreshServerData, 5 * 60 * 1000);
  } catch (err) {
    console.error("Kunde inte ladda rekommendationsdata:", err);
  }
}

document.addEventListener("DOMContentLoaded", init);
