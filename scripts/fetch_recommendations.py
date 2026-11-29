#!/usr/bin/env python3
"""
Uppdaterar data/recommendations.json varje timme för den svenska sajten (rolldan/aktier):
1. Hämtar senaste aktiekurser och dagens kursförändring från Yahoo Finance (SSE, OSE, CSE, HEX) + valutakurser till SEK.
2. Beräknar historiskt säsongsmönster (upp till 10 års månadshistorik Jan–Dec) från Yahoo Finance med sammanfattning på svenska.
3. Beräknar eventuellt portföljvärde i SEK (om innehav finns i JSON; startar med tom portfölj = 0 SEK).
4. Hämtar senaste börsmeddelanden för svenska/nordiska bolag (MFN/Cision/Nasdaq Stockholm via RSS + Oslo Börs NewsWeb API).
5. Hämtar senaste finansnyheter om riktkurser och rekommendationer från svenska och nordiska RSS-flöden.
"""

import datetime
import json
import os
import re
import statistics
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_PATH = os.path.join(BASE_DIR, "data", "recommendations.json")

STOCKHOLM_TZ = datetime.timezone(datetime.timedelta(hours=1))

MONTH_NAMES_SV = [
    "", "Jan", "Feb", "Mar", "Apr", "Maj", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dec"
]

FX_SYMBOLS = {
    "SEK": None,
    "NOK": "NOKSEK=X",
    "DKK": "DKKSEK=X",
    "EUR": "EURSEK=X",
    "USD": "USDSEK=X",
}

DEFAULT_FX = {
    "SEK": 1.0,
    "NOK": 0.9920,
    "DKK": 1.5420,
    "EUR": 11.5100,
    "USD": 10.8500,
}

RSS_FEEDS = [
    {
        "name": "Google News – Riktkurser & Analyshus (SE)",
        "url": "https://news.google.com/rss/search?q="
        + urllib.parse.quote(
            '("riktkurs" OR "rekommendation" OR "höjer" OR "sänker" OR "upprepar köp") '
            '("DNB Carnegie" OR "Carnegie" OR "SEB" OR "Nordea" OR "Handelsbanken" OR "Pareto" OR "ABG" OR "Danske Bank" OR "Kepler")'
        )
        + "&hl=sv&gl=SE&ceid=SE:sv",
    },
    {
        "name": "Google News – Stockholmsbörsen & Aktieanalys (SE)",
        "url": "https://news.google.com/rss/search?q="
        + urllib.parse.quote(
            '("riktkurs" OR "köpråd" OR "köp" OR "behåll" OR "sälj") '
            '("Investor" OR "Volvo" OR "Atlas Copco" OR "AstraZeneca" OR "Saab" OR "Evolution" OR "Synsam" OR "Invisio" OR "Novo Nordisk")'
        )
        + "&hl=sv&gl=SE&ceid=SE:sv",
    },
    {
        "name": "Google News – Nordiska Kursmål (NO/DK)",
        "url": "https://news.google.com/rss/search?q="
        + urllib.parse.quote(
            '("kursmål" OR "anbefaling") ("Pareto" OR "DNB Carnegie" OR "ABG" OR "SEB" OR "Nordea" OR "SB1 Markets")'
        )
        + "&hl=no&gl=NO&ceid=NO:no",
    },
]

SWEDISH_RELEASES_RSS = (
    "https://news.google.com/rss/search?q="
    + urllib.parse.quote(
        '(site:mfn.se OR site:news.cision.com OR "delårsrapport" OR "insynshandel" OR "flaggningsmeddelande" OR "order" OR "återköp") '
        '("Investor" OR "Volvo" OR "Atlas Copco" OR "AstraZeneca" OR "Saab" OR "Synsam" OR "Invisio" OR "Evolution" OR "Hexagon" OR "Sandvik" OR "Assa Abloy" OR "Nordea" OR "SEB" OR "Swedbank" OR "Boliden")'
    )
    + "&hl=sv&gl=SE&ceid=SE:sv"
)

BROKER_PATTERNS = {
    "DNB Carnegie": r"\b(?:dnb\s*carnegie|dnb\s*markets|carnegie)\b",
    "SEB": r"\bseb\b",
    "Nordea": r"\bnordea\b",
    "Handelsbanken": r"\b(?:handelsbanken|shb)\b",
    "Pareto Securities": r"\bpareto\b",
    "ABG Sundal Collier": r"\babg\b",
    "Danske Bank": r"\bdanske\s*bank\b",
    "SB1 Markets": r"\b(?:sb1|sparebank\s*1\s*markets)\b",
    "Arctic Securities": r"\barctic\b",
    "Fearnley Securities": r"\bfearnley\b",
}

RATING_PATTERNS = [
    ("KÖP", r"\b(?:köp|köpråd|upprepar\s+köp|höjer\s+till\s+köp|kjøp|buy)\b"),
    ("SÄLJ", r"\b(?:sälj|säljråd|sänker\s+till\s+sälj|selg|sell)\b"),
    ("BEHÅLL", r"\b(?:behåll|avvakta|neutral|sänker\s+till\s+behåll|hold)\b"),
]

TARGET_REGEX = re.compile(
    r"(?:riktkurs(?:en)?|kursmål(?:et)?|till)\s*(?:på|till)?\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:kronor|kr|sek|nok|dkk|eur)?",
    re.IGNORECASE,
)

BORSMELDING_NOISE_PATTERNS = re.compile(
    r"(?:renteregulering|fixation of interest rate|offentliggjøring av rente|new interest rate|"
    r"mottatt søknad om notering av obligasjonslån|received application for listing of bonds|"
    r"result of issuing auction ngb|treasury bills|statskasseveksler)",
    re.IGNORECASE,
)


def fetch_yahoo_quote(symbol: str, timeout: int = 8):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?interval=1d&range=5d"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read())
    results = payload.get("chart", {}).get("result") or []
    if not results:
        return None
    meta = results[0].get("meta", {})
    price = meta.get("regularMarketPrice")
    closes = [
        c
        for c in (results[0].get("indicators", {}).get("quote", [{}])[0].get("close") or [])
        if c is not None
    ]
    prev_close = closes[-2] if len(closes) >= 2 else (meta.get("chartPreviousClose") or meta.get("previousClose"))
    if price is None:
        return None
    day_change_pct = 0.0
    if prev_close and prev_close > 0:
        day_change_pct = round(((price / prev_close) - 1.0) * 100.0, 2)
    return {
        "price": round(float(price), 4 if price < 5 else 2),
        "prev_close": round(float(prev_close), 4 if prev_close and prev_close < 5 else 2) if prev_close else None,
        "day_change_pct": day_change_pct,
        "short_name": meta.get("longName") or meta.get("shortName"),
        "currency": meta.get("currency"),
    }


def fetch_yahoo_seasonality(symbol: str, timeout: int = 8):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?interval=1mo&range=10y"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read())
    results = payload.get("chart", {}).get("result") or []
    if not results:
        return None
    res = results[0]
    timestamps = res.get("timestamp") or []
    closes = (res.get("indicators", {}).get("quote", [{}])[0].get("close")) or []
    if len(timestamps) < 4 or len(closes) < 4:
        return None

    points = []
    for ts, cl in zip(timestamps, closes):
        if cl is not None and cl > 0:
            dt = datetime.datetime.fromtimestamp(ts, tz=datetime.timezone.utc)
            points.append((dt.year, dt.month, float(cl)))

    if len(points) < 4:
        return None

    by_month = {m: [] for m in range(1, 13)}
    years_seen = set()
    for i in range(1, len(points)):
        y_prev, m_prev, c_prev = points[i - 1]
        y_cur, m_cur, c_cur = points[i]
        diff_months = (y_cur - y_prev) * 12 + (m_cur - m_prev)
        if diff_months != 1 or c_prev <= 0:
            continue
        ret_pct = ((c_cur / c_prev) - 1.0) * 100.0
        if -75.0 <= ret_pct <= 150.0:
            by_month[m_cur].append(ret_pct)
            years_seen.add(y_cur)

    months_stats = []
    for m in range(1, 13):
        vals = by_month[m]
        if vals:
            avg_val = round(sum(vals) / len(vals), 2)
            med_val = round(statistics.median(vals), 2)
            win_rate = round((sum(1 for v in vals if v > 0) / len(vals)) * 100.0, 0)
            months_stats.append({
                "month": m,
                "name": MONTH_NAMES_SV[m],
                "avg_pct": avg_val,
                "median_pct": med_val,
                "win_rate_pct": int(win_rate),
                "count": len(vals),
            })
        else:
            months_stats.append({
                "month": m,
                "name": MONTH_NAMES_SV[m],
                "avg_pct": 0.0,
                "median_pct": 0.0,
                "win_rate_pct": 0,
                "count": 0,
            })

    valid_months = [ms for ms in months_stats if ms["count"] >= 2] or [ms for ms in months_stats if ms["count"] >= 1]
    if not valid_months:
        return None

    sorted_by_avg = sorted(valid_months, key=lambda x: x["avg_pct"], reverse=True)
    best_months = sorted_by_avg[:2]
    weakest_months = list(reversed(sorted_by_avg[-2:]))

    month_map = {ms["month"]: ms["avg_pct"] for ms in months_stats}
    windows_3m = []
    for start_m in range(1, 13):
        m1 = start_m
        m2 = (start_m % 12) + 1
        m3 = ((start_m + 1) % 12) + 1
        sum_3m = round(month_map.get(m1, 0.0) + month_map.get(m2, 0.0) + month_map.get(m3, 0.0), 1)
        label = f"{MONTH_NAMES_SV[m1]}–{MONTH_NAMES_SV[m3]}"
        windows_3m.append((label, sum_3m))

    windows_3m.sort(key=lambda x: x[1], reverse=True)
    best_3m = windows_3m[0]
    weak_3m = windows_3m[-1]

    n_years = len(years_seen)
    b1, b2 = best_months[0], best_months[1] if len(best_months) > 1 else best_months[0]
    w1, w2 = weakest_months[0], weakest_months[1] if len(weakest_months) > 1 else weakest_months[0]

    summary_sv = (
        f"Baserat på {n_years} års kurshistorik har {b1['name']} ({b1['avg_pct']:+.1f} %, positiv i {b1['win_rate_pct']} % av åren) "
        f"och {b2['name']} ({b2['avg_pct']:+.1f} %) varit de historiskt starkaste månaderna, "
        f"medan {w1['name']} ({w1['avg_pct']:+.1f} %) och {w2['name']} ({w2['avg_pct']:+.1f} %) har varit svagast. "
        f"Bästa sammanhängande 3-månadersperiod historiskt är {best_3m[0]} ({best_3m[1]:+.1f} % i snitt). "
        f"(Historiskt säsongsmönster är endast statistik och ingen garanti för framtida avkastning.)"
    )

    return {
        "years_analyzed": n_years,
        "best_months": [
            {"name": bm["name"], "avg_pct": bm["avg_pct"], "win_rate_pct": bm["win_rate_pct"], "count": bm["count"]}
            for bm in best_months
        ],
        "weakest_months": [
            {"name": wm["name"], "avg_pct": wm["avg_pct"], "win_rate_pct": wm["win_rate_pct"], "count": wm["count"]}
            for wm in weakest_months
        ],
        "best_3m_window": f"{best_3m[0]} ({best_3m[1]:+.1f} %)",
        "weakest_3m_window": f"{weak_3m[0]} ({weak_3m[1]:+.1f} %)",
        "months": months_stats,
        "summary_sv": summary_sv,
    }


def update_prices_and_seasonality(data: dict, now_sthlm: datetime.datetime):
    fx_rates = dict(DEFAULT_FX)
    for cur, sym in FX_SYMBOLS.items():
        if not sym:
            continue
        try:
            q = fetch_yahoo_quote(sym)
            if q and q.get("price"):
                fx_rates[cur] = round(float(q["price"]), 4)
        except Exception as e:
            print(f"[WARN] Kunde inte hämta valutakurs {sym}: {e}")

    data.setdefault("metadata", {})["fx_rates"] = fx_rates

    stocks = data.setdefault("stocks", [])
    existing_tickers = {s.get("ticker", "").upper() for s in stocks}
    for wt in data.get("watchlist", []):
        wt_up = (wt or "").strip().upper()
        if wt_up and wt_up not in existing_tickers:
            stocks.append({
                "ticker": wt_up,
                "name": wt_up,
                "exchange": "SSE" if wt_up.endswith(".ST") else "OSE" if wt_up.endswith(".OL") else "NORDIC",
                "currency": "SEK" if wt_up.endswith(".ST") else "NOK" if wt_up.endswith(".OL") else "EUR",
                "sector": "Bevakad",
                "in_portfolio": False,
                "shares": 0,
                "gav": 0,
                "price": 0.0,
                "value_sek": 0.0,
                "weight_pct": 0.0,
                "rule_status": "Bevakad",
                "portfolio_action": "BEVAKA",
                "portfolio_rationale": "Tillagd i bevakningslistan.",
                "recommendations": [],
            })
            existing_tickers.add(wt_up)

    updated_count = 0
    seasonality_count = 0

    for s in stocks:
        ticker = s.get("ticker", "")
        if not ticker:
            continue
        try:
            seas = fetch_yahoo_seasonality(ticker)
            if seas:
                s["seasonality"] = seas
                seasonality_count += 1
        except Exception as e:
            print(f"[WARN] Kunde inte beräkna säsongsmönster för {ticker}: {e}")

        try:
            q = fetch_yahoo_quote(ticker)
            if q and q.get("price"):
                s["price"] = q["price"]
                s["prev_close"] = q["prev_close"]
                s["day_change_pct"] = q["day_change_pct"]
                s["price_updated_at"] = now_sthlm.strftime("%Y-%m-%d %H:%M CET")
                if s.get("name") == ticker and q.get("short_name"):
                    s["name"] = q["short_name"]
                updated_count += 1
        except Exception as e:
            print(f"[WARN] Kunde inte hämta kurs för {ticker}: {e}")

        price = float(s.get("price") or 0.0)
        for rec in s.get("recommendations", []):
            target = float(rec.get("target") or 0.0)
            if price > 0 and target > 0:
                rec["upside_pct"] = round(((target / price) - 1.0) * 100.0, 1)

    total_port_sek = 0.0
    total_prev_sek = 0.0
    total_cost_sek = 0.0

    for s in stocks:
        shares = float(s.get("shares") or 0.0)
        price = float(s.get("price") or 0.0)
        prev_close = float(s.get("prev_close") or price)
        gav = float(s.get("gav") or 0.0)
        cur = s.get("currency", "SEK")
        fx = float(fx_rates.get(cur, 1.0))

        if s.get("in_portfolio") and shares > 0:
            val_sek = round(shares * price * fx, 2)
            prev_sek = round(shares * prev_close * fx, 2)
            cost_sek = round(shares * gav * fx, 2) if gav > 0 else val_sek
            s["value_sek"] = val_sek
            s["day_change_sek"] = round(val_sek - prev_sek, 2)
            s["cost_sek"] = cost_sek
            s["unrealized_sek"] = round(val_sek - cost_sek, 2)
            s["unrealized_pct"] = round(((val_sek / cost_sek) - 1.0) * 100.0, 2) if cost_sek > 0 else 0.0
            total_port_sek += val_sek
            total_prev_sek += prev_sek
            total_cost_sek += cost_sek
        else:
            s["value_sek"] = 0.0
            s["day_change_sek"] = 0.0
            s["weight_pct"] = 0.0

    for s in stocks:
        if s.get("in_portfolio") and total_port_sek > 0:
            w = round((float(s.get("value_sek") or 0.0) / total_port_sek) * 100.0, 2)
            s["weight_pct"] = w

    meta = data.setdefault("metadata", {})
    cash_sek = float(meta.get("cash_sek") or 0.0)
    day_change_sek = round(total_port_sek - total_prev_sek, 2)
    day_change_pct = round(((total_port_sek / total_prev_sek) - 1.0) * 100.0, 2) if total_prev_sek > 0 else 0.0

    meta["updated_at"] = now_sthlm.isoformat(timespec="seconds")
    meta["portfolio_value_sek"] = round(total_port_sek, 2)
    meta["total_value_sek"] = round(total_port_sek + cash_sek, 2)
    meta["cost_basis_sek"] = round(total_cost_sek, 2)
    meta["day_change_sek"] = day_change_sek
    meta["day_change_pct"] = day_change_pct
    meta["unrealized_pnl_sek"] = round(total_port_sek - total_cost_sek, 2)
    meta["unrealized_pnl_pct"] = (
        round(((total_port_sek - total_cost_sek) / total_cost_sek) * 100.0, 2) if total_cost_sek > 0 else 0.0
    )

    print(f"[OK] Uppdaterade kurser för {updated_count} aktier och säsongsmönster för {seasonality_count} aktier.")


def parse_pub_date(raw_date: str) -> str:
    if not raw_date:
        return datetime.date.today().isoformat()
    try:
        dt = parsedate_to_datetime(raw_date)
        return dt.astimezone(STOCKHOLM_TZ).strftime("%Y-%m-%d %H:%M")
    except Exception:
        return datetime.date.today().isoformat()


def fetch_rss_items(feed_url: str, timeout: int = 12):
    req = urllib.request.Request(
        feed_url,
        headers={
            "User-Agent": "Mozilla/5.0 (compatible; NordiskPortfoljBot/1.0; +https://github.com/rolldan/aktier)"
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        xml_bytes = resp.read()
    root = ET.fromstring(xml_bytes)
    items = []
    for item in root.findall(".//item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub_date = parse_pub_date(item.findtext("pubDate") or "")
        source_el = item.find("source")
        source = (source_el.text.strip() if source_el is not None and source_el.text else "")
        if title:
            items.append({"title": title, "link": link, "published": pub_date, "source": source})
    return items


def detect_stock(text: str, stocks: list):
    text_lower = text.lower()
    for s in stocks:
        ticker_base = s["ticker"].split(".")[0].split("-")[0].lower()
        name_clean = (
            s["name"]
            .replace("AB", "")
            .replace("ASA", "")
            .replace("A/S", "")
            .replace("Oyj", "")
            .replace("PLC", "")
            .replace("Ltd", "")
            .replace("ser. B", "")
            .replace("ser. A", "")
            .strip()
            .lower()
        )
        if name_clean and len(name_clean) >= 3 and name_clean in text_lower:
            return s
        if len(ticker_base) >= 3 and re.search(rf"\b{re.escape(ticker_base)}\b", text, re.IGNORECASE):
            return s
    return None


def update_borsmeddelanden(data: dict):
    stocks = data.get("stocks", [])
    collected = []

    # 1. Hämta svenska/nordiska bolagsmeddelanden (Stockholmsbörsen m.fl.)
    try:
        se_items = fetch_rss_items(SWEDISH_RELEASES_RSS)
        for item in se_items:
            matched_stock = detect_stock(item["title"], stocks)
            ticker_str = matched_stock["ticker"].split(".")[0] if matched_stock else "SSE"
            issuer_name = matched_stock["name"] if matched_stock else (item["source"] or "Stockholmsbörsen")
            title_l = item["title"].lower()
            if "insyn" in title_l or "insider" in title_l:
                cat = "INSYNSHANDEL"
            elif "rapport" in title_l or "bokslut" in title_l or "q3" in title_l or "q4" in title_l:
                cat = "DELÅRSRAPPORT"
            elif "flaggning" in title_l or "återköp" in title_l or "emission" in title_l:
                cat = "FLAGGNING / KAPITAL"
            else:
                cat = "BÖRSMEDDELANDE"
            collected.append({
                "published": item["published"],
                "ticker": ticker_str,
                "full_ticker": matched_stock["ticker"] if matched_stock else "",
                "issuer_name": issuer_name,
                "exchange": "Nasdaq Stockholm",
                "category": cat,
                "title": item["title"],
                "url": item["link"],
                "in_portfolio": bool(matched_stock and matched_stock.get("in_portfolio")),
                "is_candidate": bool(matched_stock),
            })
        print(f"[OK] Hämtade {len(se_items)} svenska bolagsmeddelanden")
    except Exception as e:
        print(f"[WARN] Kunde inte hämta svenska bolagsmeddelanden: {e}")

    # 2. Hämta norska/nordiska börsmeddelanden från Oslo Börs NewsWeb API
    try:
        api_base = "https://api3.oslo.oslobors.no"
        oslo_map = {s["ticker"].split(".")[0].upper(): s for s in stocks if s.get("ticker", "").endswith(".OL")}
        nw_all = []

        req = urllib.request.Request(
            f"{api_base}/v1/newsreader/list",
            data=b"{}",
            headers={"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "Mozilla/5.0"},
            method="POST",
        )
        payload = json.loads(urllib.request.urlopen(req, timeout=10).read())
        nw_all.extend(payload.get("data", {}).get("messages", [])[:35])

        for issuer in list(oslo_map.keys()):
            try:
                ireq = urllib.request.Request(
                    f"{api_base}/v1/newsreader/list?issuer={urllib.parse.quote(issuer)}",
                    data=b"{}",
                    headers={"Content-Type": "application/json", "Accept": "application/json", "User-Agent": "Mozilla/5.0"},
                    method="POST",
                )
                ipayload = json.loads(urllib.request.urlopen(ireq, timeout=8).read())
                nw_all.extend(ipayload.get("data", {}).get("messages", [])[:6])
            except Exception:
                pass

        for m in nw_all:
            msg_id = m.get("messageId") or m.get("id")
            title = (m.get("title") or "").strip()
            if not msg_id or not title or BORSMELDING_NOISE_PATTERNS.search(title):
                continue
            issuer = (m.get("issuerSign") or "").strip().upper()
            pub_raw = m.get("publishedTime") or ""
            try:
                dt = datetime.datetime.fromisoformat(pub_raw.replace("Z", "+00:00")).astimezone(STOCKHOLM_TZ)
                pub_str = dt.strftime("%Y-%m-%d %H:%M")
            except Exception:
                pub_str = pub_raw[:16].replace("T", " ")

            cats = m.get("category") or []
            cat_raw = cats[0].get("category_no", "BÖRSMEDDELANDE") if cats and isinstance(cats, list) else "BÖRSMEDDELANDE"
            matched = oslo_map.get(issuer)

            collected.append({
                "published": pub_str,
                "ticker": issuer,
                "full_ticker": matched["ticker"] if matched else f"{issuer}.OL",
                "issuer_name": (m.get("issuerName") or "").strip(),
                "exchange": "Oslo Börs",
                "category": cat_raw,
                "title": title,
                "url": f"https://newsweb.oslobors.no/message/{msg_id}",
                "in_portfolio": bool(matched and matched.get("in_portfolio")),
                "is_candidate": bool(matched),
            })
        print(f"[OK] Hämtade {len(nw_all)} meddelanden från Oslo Börs NewsWeb")
    except Exception as e:
        print(f"[WARN] Kunde inte hämta Oslo Börs NewsWeb: {e}")

    # Deduplicera på titel och sortera nyast först
    by_title = {}
    for item in collected:
        by_title[item["title"]] = item

    data["borsmeldinger"] = sorted(
        by_title.values(),
        key=lambda x: x.get("published", ""),
        reverse=True,
    )[:80]


def detect_broker(text: str):
    for broker, pattern in BROKER_PATTERNS.items():
        if re.search(pattern, text, re.IGNORECASE):
            return broker
    return None


def detect_rating(text: str):
    for rating, pattern in RATING_PATTERNS:
        if re.search(pattern, text, re.IGNORECASE):
            return rating
    return None


def detect_target(text: str):
    m = TARGET_REGEX.search(text)
    if not m:
        return None
    try:
        val = float(m.group(1).replace(",", "."))
        if 1.0 <= val <= 5000.0:
            return val
    except ValueError:
        pass
    return None


def update_rss_news(data: dict, now_sthlm: datetime.datetime):
    stocks = data.get("stocks", [])
    existing_news = {n.get("title"): n for n in data.get("news_feed", []) if n.get("title")}
    collected = []

    for feed in RSS_FEEDS:
        try:
            items = fetch_rss_items(feed["url"])
            print(f"[OK] Hämtade {len(items)} nyheter från {feed['name']}")
        except Exception as e:
            print(f"[WARN] Kunde inte hämta {feed['name']}: {e}")
            continue

        for item in items:
            title = item["title"]
            broker = detect_broker(title)
            matched_stock = detect_stock(title, stocks)
            ticker = matched_stock["ticker"] if matched_stock else None
            rating = detect_rating(title)
            target = detect_target(title)

            if not (broker or ticker or "riktkurs" in title.lower() or "kursmål" in title.lower()):
                continue

            collected.append({
                "published": item["published"][:10],
                "source": item["source"] or feed["name"],
                "broker": broker,
                "title": title,
                "link": item["link"],
                "detected_ticker": ticker,
                "detected_rating": rating,
                "detected_target": target,
            })

    for entry in collected:
        existing_news[entry["title"]] = entry

    data["news_feed"] = sorted(
        existing_news.values(),
        key=lambda x: x.get("published", ""),
        reverse=True,
    )[:45]
    data.setdefault("metadata", {})["last_rss_check"] = now_sthlm.isoformat(timespec="seconds")


def main():
    with open(DATA_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)

    now_sthlm = datetime.datetime.now(STOCKHOLM_TZ)
    update_prices_and_seasonality(data, now_sthlm)
    update_borsmeddelanden(data)
    update_rss_news(data, now_sthlm)

    with open(DATA_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"[KLART] Sparade uppdaterad data i {DATA_PATH}")


if __name__ == "__main__":
    main()
