# -*- coding: utf-8 -*-
"""Разведка по закупке: конкуренты, заказчик и рекомендация цены.

Откуда берутся данные (таблица contract_history):
  * ЕИС, реестр контрактов — открытые данные: кто, у кого и за сколько выиграл (user_id=0, общие для всех);
  * загрузка CSV/Excel-выгрузки контрактов (своя история или купленная аналитика);
  * итоги своих закупок: «выиграли/проиграли, победитель такой-то, цена такая-то» (видны только клиенту).

Что считаем для конкретной закупки:
  * похожие контракты (по предмету и ОКПД2) и контракты этого заказчика;
  * типичное снижение цены (медиана и разброс), сколько участников обычно бывает;
  * кто чаще всего выигрывает, есть ли у заказчика «свой» поставщик;
  * три варианта цены (осторожно / рабочий / агрессивно) с маржой и шансом победы,
    с учётом точки безубыточности и минимальной маржи из профиля.
"""
import csv
import io
import json
import re
import statistics
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import httpx

from . import db, scoring, sources

EIS = sources.EIS_BASE
CONTRACT_SEARCH = EIS + "/epz/contract/search/results.html"
CONTRACT_CARD = EIS + "/epz/contract/contractCard/common-info.html"
HISTORY_YEARS = 3
REFRESH_DAYS = 7
MAX_CARDS = 15

SCHEMA = """
CREATE TABLE IF NOT EXISTS contract_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 0,
    reg_num TEXT NOT NULL,
    source TEXT DEFAULT '',
    title TEXT DEFAULT '',
    customer TEXT DEFAULT '',
    customer_inn TEXT DEFAULT '',
    supplier TEXT DEFAULT '',
    supplier_inn TEXT DEFAULT '',
    okpd TEXT DEFAULT '',
    region TEXT DEFAULT '',
    nmck REAL DEFAULT 0,
    price REAL DEFAULT 0,
    participants INTEGER DEFAULT 0,
    signed TEXT DEFAULT '',
    our_result TEXT DEFAULT '',
    created_at TEXT DEFAULT '',
    UNIQUE(user_id, reg_num)
);
CREATE INDEX IF NOT EXISTS idx_ch_customer ON contract_history(customer_inn);
CREATE TABLE IF NOT EXISTS intel_refresh (
    key TEXT PRIMARY KEY,
    last_run_at TEXT,
    status TEXT,
    message TEXT,
    found INTEGER DEFAULT 0
);
"""


def ensure_tables(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def _norm(s):
    return re.sub(r"\s+", " ", (s or "").lower().replace("ё", "е")).strip()


def _norm_org(s):
    s = _norm(s)
    s = re.sub(r"[«»\"'`]", "", s)
    s = re.sub(r"\b(ооо|ао|пао|зао|оао|ип|фгуп|муп|гуп|гбуз|гбу|мбу|мку|фгбу|общество с ограниченной ответственностью|"
               r"акционерное общество|публичное акционерное общество)\b", "", s)
    return re.sub(r"\s+", " ", s).strip(" ,.")


def discount(row) -> Optional[float]:
    n, p = float(row.get("nmck") or 0), float(row.get("price") or 0)
    if n <= 0 or p <= 0 or p > n * 1.05:
        return None
    return round(max(0.0, (n - p) / n * 100), 2)


# ------------------------------------------------------------------ запись истории
def add_rows(conn, rows: List[Dict[str, Any]], uid: int = 0, source: str = "") -> int:
    ensure_tables(conn)
    added = 0
    for r in rows:
        reg = str(r.get("reg_num") or "").strip()
        if not reg:
            reg = "h-" + str(abs(hash((r.get("customer"), r.get("supplier"), r.get("title"), r.get("price"), r.get("signed")))))
        cur = conn.execute(
            "INSERT INTO contract_history (user_id, reg_num, source, title, customer, customer_inn, supplier, supplier_inn, "
            "okpd, region, nmck, price, participants, signed, our_result, created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(user_id, reg_num) DO UPDATE SET supplier=CASE WHEN excluded.supplier!='' THEN excluded.supplier ELSE supplier END, "
            "supplier_inn=CASE WHEN excluded.supplier_inn!='' THEN excluded.supplier_inn ELSE supplier_inn END, "
            "price=CASE WHEN excluded.price>0 THEN excluded.price ELSE price END, "
            "nmck=CASE WHEN excluded.nmck>0 THEN excluded.nmck ELSE nmck END, "
            "participants=CASE WHEN excluded.participants>0 THEN excluded.participants ELSE participants END, "
            "our_result=CASE WHEN excluded.our_result!='' THEN excluded.our_result ELSE our_result END",
            (uid, reg, r.get("source") or source, (r.get("title") or "")[:300], (r.get("customer") or "")[:200],
             str(r.get("customer_inn") or "")[:12], (r.get("supplier") or "")[:200], str(r.get("supplier_inn") or "")[:12],
             (r.get("okpd") or "")[:32], (r.get("region") or "")[:80], float(r.get("nmck") or 0), float(r.get("price") or 0),
             int(r.get("participants") or 0), (r.get("signed") or "")[:10], r.get("our_result") or "", db.now_iso()))
        added += 1 if cur.rowcount else 0
    conn.commit()
    return added


_COLS = {
    "reg_num": ["реестровый номер", "номер контракта", "номер закупки", "reg"],
    "title": ["предмет", "наименование", "объект закупки", "title"],
    "customer": ["заказчик", "customer"],
    "customer_inn": ["инн заказчика"],
    "supplier": ["поставщик", "победитель", "исполнитель", "подрядчик", "supplier", "winner"],
    "supplier_inn": ["инн поставщика", "инн победителя", "инн исполнителя"],
    "okpd": ["окпд"],
    "region": ["регион"],
    "nmck": ["нмцк", "начальная", "максимальная цена"],
    "price": ["цена контракта", "цена победителя", "сумма контракта", "итоговая цена", "price"],
    "participants": ["участник", "заявок"],
    "signed": ["дата заключения", "дата подписания", "дата"],
}


def parse_history_csv(text: str) -> List[Dict[str, Any]]:
    text = text.lstrip("\ufeff")
    sample = text[:4000]
    delim = ";" if sample.count(";") > sample.count(",") else ("\t" if sample.count("\t") > sample.count(",") else ",")
    reader = list(csv.reader(io.StringIO(text), delimiter=delim))
    if not reader:
        return []
    header = [_norm(h) for h in reader[0]]
    idx = {}
    # сначала длинные (более точные) названия колонок: «инн заказчика» раньше «заказчик»
    pairs = sorted(((k, a) for k, al in _COLS.items() for a in al), key=lambda x: -len(x[1]))
    for key, alias in pairs:
        if key in idx:
            continue
        for i, h in enumerate(header):
            if alias in h and i not in idx.values():
                idx[key] = i
                break
    out = []
    for row in reader[1:]:
        if not any(c.strip() for c in row):
            continue
        g = lambda k: row[idx[k]].strip() if k in idx and idx[k] < len(row) else ""  # noqa: E731
        item = {k: g(k) for k in _COLS}
        item["nmck"] = sources._money(item["nmck"])
        item["price"] = sources._money(item["price"])
        try:
            item["participants"] = int(float(re.sub(r"[^\d.]", "", item["participants"]) or 0))
        except ValueError:
            item["participants"] = 0
        item["signed"] = (sources._date(item["signed"]) or "")[:10] if item["signed"] else ""
        if item["customer"] or item["supplier"] or item["title"]:
            out.append(item)
    return out


# ------------------------------------------------------------------ ЕИС: реестр контрактов
def _txt(html):
    return sources._strip_tags(html)


def parse_contract_list(html: str) -> List[Dict[str, Any]]:
    out = []
    for chunk in sources._eis_blocks(html):
        m = re.search(r"\b(\d{19})\b", chunk)
        if not m:
            continue
        text = _txt(chunk)
        item = {"reg_num": m.group(1), "source": "eis"}
        mm = re.search(r"(?:Заказчик)[^\w]{0,5}([^\n]{5,160}?)(?:\s{2,}|Цена|Заключение|$)", text)
        if mm:
            item["customer"] = mm.group(1).strip(" .,;")
        mm = re.search(r"Цена контракта[^\d]{0,30}([\d\s.,]{4,20})", text)
        if mm:
            item["price"] = sources._money(mm.group(1))
        mm = re.search(r"(?:Заключение контракта|Дата заключения)[^\d]{0,20}(\d{2}\.\d{2}\.\d{4})", text)
        if mm:
            item["signed"] = (sources._date(mm.group(1)) or "")[:10]
        mm = re.search(r"(?:Объекты закупки|Предмет контракта)[^\w]{0,5}([^\n]{5,250}?)(?:\s{2,}|$)", text)
        if mm:
            item["title"] = mm.group(1).strip(" .,;")
        out.append(item)
    return out


def parse_contract_card(html: str) -> Dict[str, Any]:
    text = _txt(html)
    res: Dict[str, Any] = {}
    m = re.search(r"Начальная \(максимальная\) цена[^\d]{0,60}([\d\s.,]{4,20})", text)
    if m:
        res["nmck"] = sources._money(m.group(1))
    m = re.search(r"Цена контракта[^\d]{0,40}([\d\s.,]{4,20})", text)
    if m:
        res["price"] = sources._money(m.group(1))
    m = re.search(r"Информация о поставщиках([\s\S]{0,1500})", text)
    block = m.group(1) if m else text
    m = re.search(r"((?:ООО|АО|ПАО|ЗАО|ИП|ОАО|ОБЩЕСТВО|АКЦИОНЕРНОЕ)[^\n]{3,160}?)(?:\s{2,}|ИНН|Россия|$)", block)
    if m:
        res["supplier"] = re.sub(r"\s+", " ", m.group(1)).strip(" .,;")
    m = re.search(r"ИНН[:\s]*(\d{10,12})", block)
    if m:
        res["supplier_inn"] = m.group(1)
    m = re.search(r"ИНН заказчика[:\s]*(\d{10})", text) or re.search(r"Заказчик[\s\S]{0,400}?ИНН[:\s]*(\d{10})", text)
    if m:
        res["customer_inn"] = m.group(1)
    m = re.search(r"ОКПД2?\D{0,12}(\d{2}\.\d{2}(?:\.\d{1,3})*)", text)
    if m:
        res["okpd"] = m.group(1)
    return res


async def fetch_eis_contracts(query: str, proxy: str = "", pages: int = 1) -> List[Dict[str, Any]]:
    """Последние контракты ЕИС по фразе или ИНН заказчика (44-ФЗ, исполнение и завершённые)."""
    headers = {"User-Agent": sources.UA, "Accept-Language": "ru-RU,ru;q=0.9", "Referer": EIS + "/"}
    kw = {"timeout": httpx.Timeout(40.0, connect=15.0), "follow_redirects": True, "headers": headers}
    p = sources.eis_proxy({"proxy": proxy})
    if p:
        kw["proxy"] = p
    out: List[Dict[str, Any]] = []
    async with httpx.AsyncClient(**kw) as client:
        for page in range(1, pages + 1):
            q = {"searchString": query, "morphology": "on", "fz44": "on", "contractStageList_0": "on",
                 "contractStageList_1": "on", "contractStageList_2": "on", "sortBy": "UPDATE_DATE",
                 "sortDirection": "false", "recordsPerPage": "_50", "pageNumber": page}
            try:
                r = await client.get(CONTRACT_SEARCH, params=q)
            except Exception as e:
                raise RuntimeError(f"ЕИС недоступен ({str(e) or type(e).__name__}). Нужен российский прокси в админке.")
            if r.status_code != 200:
                raise RuntimeError(f"ЕИС ответил HTTP {r.status_code}")
            found = parse_contract_list(r.text)
            out.extend(found)
            if not found:
                break
        for item in out[:MAX_CARDS]:
            try:
                r = await client.get(CONTRACT_CARD, params={"reestrNumber": item["reg_num"]})
                if r.status_code == 200:
                    for k, v in parse_contract_card(r.text).items():
                        if v and not item.get(k):
                            item[k] = v
            except Exception:
                continue
    return out


async def refresh_for_tender(conn, tender, proxy="", fetcher=None, force=False) -> Dict[str, Any]:
    """Подтягивает историю под закупку: по ИНН/имени заказчика и по предмету. С кэшем на неделю."""
    ensure_tables(conn)
    fetcher = fetcher or fetch_eis_contracts
    keys = []
    if tender.get("customer_inn"):
        keys.append(str(tender["customer_inn"]))
    elif tender.get("customer") and tender["customer"] != "Не определён":
        keys.append(tender["customer"][:80])
    subj = " ".join(scoring.phrase_stems(tender.get("title") or "")[:2])
    words = [w for w in re.findall(r"[а-яa-z]+", _norm(tender.get("title") or "")) if len(w) > 3
             and w not in ("поставка", "поставку", "выполнение", "оказание", "услуг", "работ", "нужд", "году")]
    if words:
        keys.append(" ".join(words[:3]))
    res = {"queries": 0, "added": 0, "errors": []}
    for key in keys:
        row = conn.execute("SELECT last_run_at, status FROM intel_refresh WHERE key=?", (key.lower(),)).fetchone()
        if row and not force and row["status"] == "ok":
            try:
                if datetime.fromisoformat(row["last_run_at"]) > datetime.now(timezone.utc) - timedelta(days=REFRESH_DAYS):
                    continue
            except Exception:
                pass
        status, msg, items = "ok", "", []
        try:
            items = await fetcher(key, proxy)
        except Exception as e:
            status, msg = "error", str(e)[:300]
            res["errors"].append(msg)
        res["queries"] += 1
        res["added"] += add_rows(conn, items, 0, "eis")
        conn.execute("INSERT INTO intel_refresh (key, last_run_at, status, message, found) VALUES (?,?,?,?,?) "
                     "ON CONFLICT(key) DO UPDATE SET last_run_at=excluded.last_run_at, status=excluded.status, "
                     "message=excluded.message, found=excluded.found",
                     (key.lower(), db.now_iso(), status, msg, len(items)))
        conn.commit()
        if status == "error":
            break
    del subj
    return res


# ------------------------------------------------------------------ аналитика
def _history(conn, uid):
    ensure_tables(conn)
    since = (datetime.now(timezone.utc) - timedelta(days=365 * HISTORY_YEARS)).strftime("%Y-%m-%d")
    rows = conn.execute("SELECT * FROM contract_history WHERE (user_id=0 OR user_id=?) AND (signed='' OR signed>=?)",
                        (uid, since)).fetchall()
    return [dict(r) for r in rows]


def _same_customer(t, h):
    if t.get("customer_inn") and h.get("customer_inn"):
        return str(t["customer_inn"]) == str(h["customer_inn"])
    a, b = _norm_org(t.get("customer")), _norm_org(h.get("customer"))
    return bool(a) and len(a) > 4 and a == b


def _similar(t, h):
    tokp, hokp = str(t.get("okpd") or ""), str(h.get("okpd") or "")
    if tokp and hokp and len(tokp) >= 8 and len(hokp) >= 8 and tokp[:8] == hokp[:8]:
        return True
    stems = scoring.phrase_stems(re.sub(r"(?i)\b(поставк\w*|выполнени\w*|оказани\w*|нужд\w*)\b", " ", t.get("title") or ""))[:2]
    if not stems:
        return False
    words = scoring.hay_words(h.get("title") or "")
    return all(any(w.startswith(s) for w in words) for s in stems)


def _pct(values, q):
    v = sorted(values)
    if not v:
        return None
    k = (len(v) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(v) - 1)
    return round(v[lo] + (v[hi] - v[lo]) * (k - lo), 1)


def _stats(rows):
    ds = [d for d in (discount(r) for r in rows) if d is not None]
    parts = [r["participants"] for r in rows if r.get("participants")]
    single = sum(1 for r in rows if r.get("participants") == 1)
    return {
        "count": len(rows),
        "with_price": len(ds),
        "discount_median": _pct(ds, 0.5),
        "discount_p25": _pct(ds, 0.25),
        "discount_p75": _pct(ds, 0.75),
        "discount_max": round(max(ds), 1) if ds else None,
        "participants_avg": round(statistics.mean(parts), 1) if parts else None,
        "single_share": round(single / len(parts) * 100) if parts else None,
        "_discounts": ds,
    }


def _top_suppliers(rows, limit=5):
    agg: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        name = (r.get("supplier") or "").strip()
        if not name:
            continue
        key = r.get("supplier_inn") or _norm_org(name)
        a = agg.setdefault(key, {"name": name, "inn": r.get("supplier_inn") or "", "wins": 0, "sum": 0.0, "ds": []})
        a["wins"] += 1
        a["sum"] += float(r.get("price") or 0)
        d = discount(r)
        if d is not None:
            a["ds"].append(d)
    total = sum(a["wins"] for a in agg.values()) or 1
    out = []
    for a in sorted(agg.values(), key=lambda x: (-x["wins"], -x["sum"]))[:limit]:
        out.append({"name": a["name"], "inn": a["inn"], "wins": a["wins"], "share": round(a["wins"] / total * 100),
                    "sum": round(a["sum"]), "discount_median": _pct(a["ds"], 0.5)})
    return out


def _win_chance(discounts, my_discount):
    """Доля прошлых побед, где победитель снизил не больше, чем мы. Грубая, но честная оценка."""
    if not discounts:
        return None
    return round(sum(1 for d in discounts if d <= my_discount + 0.01) / len(discounts) * 100)


def price_options(company, tender, discounts):
    nmck = float(tender.get("sum") or 0)
    if nmck <= 0:
        return {"options": [], "note": "В закупке не указана начальная цена — рассчитать снижение нельзя."}
    m0 = scoring.compute_margin(company, tender)
    breakeven = float(m0.get("breakeven_price") or 0)
    min_m = float(m0.get("min_margin_pct") or 0)
    # цена, при которой маржа = минимальной: маржа считается от выручки без НДС
    vat_k = 1.2 if m0.get("tax_mode") == "vat" else 1.0
    cost_at_nmck = float(m0.get("cost_total") or 0)
    # затраты почти пропорциональны цене (проценты от выручки), поэтому берём фиксированную себестоимость
    # из расчёта на НМЦК: это осторожная оценка — реальная себестоимость при снижении цены не падает.
    floor_price = cost_at_nmck * vat_k / max(0.01, 1 - min_m / 100)
    max_safe = max(0.0, round((nmck - floor_price) / nmck * 100, 1))
    zero_disc = max(0.0, round((nmck - breakeven) / nmck * 100, 1)) if breakeven else None

    def opt(key, name, d):
        d = max(0.0, round(d, 1))
        price = round(nmck * (1 - d / 100), 2)
        net = price / vat_k
        margin = net - cost_at_nmck
        mp = round(margin / net * 100, 1) if net else 0
        flags = []
        if d > max_safe:
            flags.append("ниже вашей минимальной маржи")
        if breakeven and price < breakeven:
            flags.append("убыток")
        if d >= 25:
            flags.append("антидемпинг: обеспечение ×1,5 или подтверждение добросовестности")
        return {"key": key, "name": name, "discount_pct": d, "price": price, "margin": round(margin),
                "margin_pct": mp, "win_chance": _win_chance(discounts, d), "flags": flags}

    if discounts:
        p25, med, p75 = _pct(discounts, 0.25), _pct(discounts, 0.5), _pct(discounts, 0.75)
        options = [opt("safe", "Осторожно", p25), opt("work", "Рабочий", med), opt("aggr", "Агрессивно", p75 + 0.5)]
    else:
        options = [opt("safe", "Осторожно", 3), opt("work", "Рабочий", min(10, max_safe)), opt("aggr", "Предел", max_safe)]
    ok = [o for o in options if not o["flags"] or o["flags"] == ["антидемпинг: обеспечение ×1,5 или подтверждение добросовестности"]]
    best = None
    if discounts and ok:
        best = max(ok, key=lambda o: ((o["win_chance"] or 0) * max(o["margin"], 0)))["key"]
    elif ok:
        best = "work" if any(o["key"] == "work" for o in ok) else ok[0]["key"]
    return {"options": options, "recommended": best, "max_safe_discount": max_safe, "breakeven_discount": zero_disc,
            "floor_price": round(floor_price, 2), "based_on_history": bool(discounts)}


def analyze(conn, uid, tender, company=None) -> Dict[str, Any]:
    company = company or db.get_company(conn, uid)
    hist = _history(conn, uid)
    by_cust = [h for h in hist if _same_customer(tender, h)]
    similar = [h for h in hist if _similar(tender, h)]
    cust_similar = [h for h in by_cust if _similar(tender, h)]
    s_sim, s_cust = _stats(similar), _stats(by_cust)
    base = cust_similar if len(cust_similar) >= 3 else similar if len(similar) >= 3 else by_cust
    disc = _stats(base)["_discounts"]

    top_cust = _top_suppliers(by_cust)
    top_sim = _top_suppliers(similar)
    insider = None
    if len(by_cust) >= 3 and top_cust and top_cust[0]["share"] >= 60:
        insider = {"name": top_cust[0]["name"], "share": top_cust[0]["share"], "wins": top_cust[0]["wins"],
                   "of": len([h for h in by_cust if h.get("supplier")])}

    level = None
    pa = s_sim["participants_avg"] or s_cust["participants_avg"]
    med = s_sim["discount_median"] if s_sim["discount_median"] is not None else s_cust["discount_median"]
    if pa is not None or med is not None:
        score = (pa or 0) + (med or 0) / 5
        level = "низкая" if score < 2.5 else ("средняя" if score < 5 else "высокая")

    own = [h for h in hist if h.get("user_id") == uid and h.get("our_result")]
    prices = price_options(company, tender, disc)

    signals = []
    if insider:
        signals.append({"kind": "bad", "text": f"У заказчика есть «свой» поставщик: {insider['name']} выиграл {insider['wins']} из "
                                               f"{insider['of']} контрактов ({insider['share']}%). Шансы низкие, нужна цена заметно ниже."})
    if s_sim["single_share"] is not None and s_sim["single_share"] >= 40:
        signals.append({"kind": "good", "text": f"В {s_sim['single_share']}% похожих закупок был один участник — часто выигрывают почти без снижения."})
    if med is not None and med >= 20:
        signals.append({"kind": "bad", "text": f"Здесь сильно демпингуют: обычное снижение {med}%."})
    if prices.get("max_safe_discount") is not None and med is not None and med > prices["max_safe_discount"]:
        signals.append({"kind": "bad", "text": f"Обычное снижение ({med}%) больше, чем вы можете себе позволить "
                                               f"({prices['max_safe_discount']}% при минимальной марже). Скорее всего, не по силам."})
    if not hist or (not similar and not by_cust):
        signals.append({"kind": "info", "text": "По этой закупке пока нет истории. Нажмите «Обновить из ЕИС» "
                                                "(нужен российский прокси), загрузите выгрузку контрактов или отмечайте итоги своих закупок."})

    if not similar and not by_cust:
        verdict = "нет данных"
    elif insider or (med is not None and prices.get("max_safe_discount") is not None and med > prices["max_safe_discount"]):
        verdict = "слабые шансы"
    elif level == "низкая":
        verdict = "хорошие шансы"
    else:
        verdict = "можно бороться"

    for s in (s_sim, s_cust):
        s.pop("_discounts", None)
    recent = sorted(cust_similar or by_cust or similar, key=lambda h: h.get("signed") or "", reverse=True)[:8]
    return {
        "verdict": verdict,
        "competition": level,
        "similar": s_sim,
        "customer": s_cust,
        "top_suppliers_customer": top_cust,
        "top_suppliers_similar": top_sim,
        "insider": insider,
        "signals": signals,
        "prices": prices,
        "recent": [{"title": h["title"], "customer": h["customer"], "supplier": h["supplier"], "nmck": h["nmck"],
                    "price": h["price"], "discount_pct": discount(h), "participants": h["participants"],
                    "signed": h["signed"], "reg_num": h["reg_num"] if not h["reg_num"].startswith("h-") else "",
                    "own": h.get("user_id") == uid} for h in recent],
        "history_total": len(hist),
        "own_results": len(own),
    }


def record_result(conn, uid, tender, payload) -> int:
    """Итог закупки клиента: кто победил и за сколько — копит собственную статистику."""
    winner = (payload.get("winner") or "").strip()
    price = sources._money(payload.get("price"))
    our = payload.get("our_result") or ""
    if our == "won" and not winner:
        winner = (db.get_company(conn, uid).get("name") or "Мы").strip()
    row = {"reg_num": f"own-{tender.get('platform')}-{tender.get('ext_id') or tender.get('id')}", "source": "own",
           "title": tender.get("title"), "customer": tender.get("customer"), "customer_inn": tender.get("customer_inn") or "",
           "supplier": winner, "supplier_inn": (payload.get("winner_inn") or "").strip(), "okpd": tender.get("okpd") or "",
           "region": tender.get("region") or "", "nmck": float(tender.get("sum") or 0), "price": price,
           "participants": int(payload.get("participants") or 0),
           "signed": datetime.now(timezone.utc).strftime("%Y-%m-%d"), "our_result": our}
    return add_rows(conn, [row], uid, "own")
