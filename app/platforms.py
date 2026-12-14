# -*- coding: utf-8 -*-
"""Поиск закупок на коммерческих и корпоративных площадках (кроме ЕИС).

Каждая площадка — функция fetch(query, proxy) -> список нормализованных закупок
(та же схема, что у ЕИС в sources.py). Общий сборщик (autosearch.py) вызывает их
по уникальным фразам клиентов так же, как ЕИС.

Сеть: сначала пробуем напрямую, при ошибке соединения/блокировке — через прокси
из админки (если задан). Какой способ сработал, запоминаем на время работы
процесса, чтобы не тратить лишние запросы.

Площадки:
  b2b        — B2B-Center (Сибур, Норникель, ЕВРАЗ, сотни заводов). Проверено на живой выдаче.
  fabrikant  — Фабрикант.
  roseltorg  — Росэлторг (коммерческие и 223-ФЗ).
  gpbrf      — ЭТП ГПБ (Газпром и др.).
  mos        — Портал поставщиков Москвы (котировочные сессии).
Разбор у всех, кроме B2B, сделан устойчивым к вёрстке: карточки ищутся по ссылкам
на процедуры, а цена/срок/заказчик — по тексту рядом.
"""
import html as html_mod
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import urljoin

import httpx

from .sources import UA, _date, _detect_category, _detect_region, _money, _strip_tags

TIMEOUT = httpx.Timeout(30.0, connect=12.0)
HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.5",
}

# какой способ доступа сработал у площадки в этом процессе: "direct" / "proxy"
_ROUTE: Dict[str, str] = {}


class Blocked(RuntimeError):
    """Площадка не пускает (сеть, 403, защита от ботов) — в этом проходе её больше не трогаем."""


def _now():
    return datetime.now(timezone.utc)


def _txt(s: str) -> str:
    return re.sub(r"\s+", " ", html_mod.unescape(_strip_tags(s or ""))).strip()


def _looks_like_bot_wall(text: str) -> bool:
    low = (text or "")[:6000].lower()
    return any(x in low for x in ("защиты от ботов", "ddos", "captcha", "капча", "<title>testing...",
                                   "checking your browser", "доступ ограничен", "access denied"))


def _proxy_url(proxy: str) -> Optional[str]:
    p = (proxy or "").strip()
    if not p:
        return None
    return p if "://" in p else "http://" + p


async def _request(pid: str, method: str, url: str, proxy: str = "", headers=None, **kw) -> httpx.Response:
    """Запрос с автоматическим выбором: напрямую или через прокси."""
    routes = ["direct", "proxy"] if _proxy_url(proxy) else ["direct"]
    if _ROUTE.get(pid) == "proxy" and len(routes) == 2:
        routes = ["proxy", "direct"]
    last = ""
    for route in routes:
        ckw = {"timeout": TIMEOUT, "follow_redirects": True, "headers": {**HEADERS, **(headers or {})}}
        if route == "proxy":
            ckw["proxy"] = _proxy_url(proxy)
        how = "через прокси" if route == "proxy" else "напрямую"
        try:
            async with httpx.AsyncClient(**ckw) as client:
                r = await client.request(method, url, **kw)
        except Exception as e:
            last = f"{how}: {str(e) or type(e).__name__}"
            continue
        if r.status_code in (401, 403, 429, 451) or (r.status_code == 200 and _looks_like_bot_wall(r.text)):
            last = f"{how}: HTTP {r.status_code}" + (" (защита от ботов)" if r.status_code == 200 else "")
            continue
        if r.status_code >= 400:
            last = f"{how}: HTTP {r.status_code}"
            continue
        _ROUTE[pid] = route
        return r
    raise Blocked(f"площадка не отвечает ({last})")


def _deadline_from_text(text: str) -> str:
    """Срок подачи: дата рядом со словами «окончание/до/приём заявок», иначе самая поздняя будущая дата."""
    m = re.search(
        r"(?:окончани[ея][^\d]{0,40}|при[её]м[а-я]* (?:заявок|предложений)[^\d]{0,25}|срок подачи[^\d]{0,30}|"
        r"подач[аи] (?:заявок|предложений)[^\d]{0,30}|\bдо\s)(\d{2}\.\d{2}\.\d{4}(?:\s+\d{2}:\d{2})?)",
        text, re.I)
    if m:
        return _date(m.group(1))
    best = ""
    now = _now().strftime("%Y-%m-%dT%H:%M")
    for m in re.finditer(r"\d{2}\.\d{2}\.\d{4}(?:\s+\d{2}:\d{2})?", text):
        d = _date(m.group(0))
        if d and d >= now and d > best:
            best = d
    return best


def _price_from_text(text: str) -> float:
    for p in (r"(?:начальн[а-я]* (?:\(максимальн[а-я]*\) )?цен[а-я]*|нмцк|нмц|цена (?:договора|контракта|лота)?|"
              r"стоимость|сумма)[^\d]{0,30}(\d[\d \u00a0]{2,15}(?:[.,]\d{1,2})?)",
              r"(\d[\d \u00a0]{2,15}(?:[.,]\d{1,2})?)\s*(?:₽|руб|RUB)"):
        m = re.search(p, text, re.I)
        if m:
            v = _money(m.group(1).replace("\u00a0", " "))
            if v >= 100:
                return v
    return 0.0


def _customer_from_text(text: str) -> str:
    m = re.search(r"(?:Заказчик|Организатор|Покупатель)\s*[:\-—]?\s*"
                  r"((?:[А-ЯЁA-Z\"«])[^|]{3,120}?)"
                  r"(?=\s(?:Регион|Цена|Начальн|Дата|Окончан|Прием|Приём|ИНН|Статус|Способ|Позици|Срок)|$)",
                  text)
    return re.sub(r"\s+", " ", m.group(1)).strip(" .,;:") if m else ""


def _make(pid: str, ext_id: str, title: str, text: str, url: str, law: str = "коммерч.",
          customer: str = "", price: float = 0.0, deadline: str = "", region: str = "",
          published: str = "") -> Dict[str, Any]:
    title = re.sub(r"\s+", " ", title or "").strip(" .;—-")
    return {
        "ext_id": f"{pid}-{ext_id}",
        "platform": pid,
        "law": law,
        "category": _detect_category(title + " " + text[:1500]),
        "title": title[:250],
        "customer": (customer or _customer_from_text(text) or "Не определён")[:200],
        "region": region or _detect_region(text),
        "okpd": "",
        "qty": 1, "unit": "компл",
        "sum": price or _price_from_text(text),
        "published": (published or _now().strftime("%Y-%m-%d"))[:10],
        # срок не нашли — как и в ЕИС, ставим +10 дней, чтобы закупка не пропала из ленты
        "deadline": deadline or _deadline_from_text(text) or
                    (_now() + timedelta(days=10)).strftime("%Y-%m-%dT10:00"),
        "delivery_days": 45,
        "description": text[:600],
        "tz_text": text[:8000],
        "requirements": "[]",
        "files": "[]",
        "source_url": url,
    }


# ------------------------------------------------------------------ универсальный разбор карточек
def parse_cards(html: str, base: str, pid: str, link_re: str, law: str = "коммерч.") -> List[Dict[str, Any]]:
    """Карточки по ссылкам на процедуры: блок от ссылки до следующей процедуры."""
    if not html:
        return []
    body = re.sub(r"<(script|style|svg|noscript)[\s\S]*?</\1>", " ", html, flags=re.I)
    body = re.sub(r"<!--[\s\S]*?-->", "", body)
    first: Dict[str, int] = {}
    hrefs: Dict[str, str] = {}
    titles: Dict[str, List[str]] = {}
    for m in re.finditer(r"<a\b[^>]*href=[\"']([^\"']+)[\"'][^>]*>([\s\S]{0,1500}?)</a>", body, re.I):
        href = html_mod.unescape(m.group(1))
        lm = re.search(link_re, href)
        if not lm:
            continue
        key = lm.group(1)
        first.setdefault(key, m.start())
        hrefs.setdefault(key, urljoin(base, href.split("#")[0]))
        t = _txt(m.group(2))
        if t:
            titles.setdefault(key, []).append(t)
    order = sorted(first.items(), key=lambda kv: kv[1])
    out = []
    for i, (ext, pos) in enumerate(order):
        start = max(order[i - 1][1] + 1 if i else 0, pos - 700)
        end = order[i + 1][1] if i + 1 < len(order) else min(len(body), pos + 6000)
        chunk = body[start:end]
        text = _txt(chunk)
        cand = [t for t in titles.get(ext, []) if len(t) >= 10 and not re.fullmatch(r"[№#\s\d/.-]+", t)]
        title = max(cand, key=len) if cand else ""
        if not title:
            for tag in ("h2", "h3", "h4", "p", "div"):
                for hm in re.finditer(rf"<{tag}\b[^>]*>([\s\S]{{10,600}}?)</{tag}>", chunk, re.I):
                    t = _txt(hm.group(1))
                    if 12 <= len(t) <= 400 and re.search(r"[А-Яа-яЁё]{4}", t) and \
                            not re.search(r"(?i)^(заказчик|организатор|цена|дата|статус|регион)", t):
                        title = t
                        break
                if title:
                    break
        if len(title) < 10:
            continue
        out.append(_make(pid, ext, title, text, hrefs[ext], law=law))
    return out


# ------------------------------------------------------------------ B2B-Center (проверено на живой выдаче)
B2B_BASE = "https://www.b2b-center.ru"
B2B_SEARCH = B2B_BASE + "/app/next/market-search/"


def parse_b2b(html: str) -> List[Dict[str, Any]]:
    if not html:
        return []
    body = re.sub(r"<!--[\s\S]*?-->", "", html)
    body = re.sub(r"<svg[\s\S]*?</svg>", "", body)
    out, seen = [], set()
    for part in re.split(r'(?=<div data-xid="panel-procedure-\d+")', body)[1:]:
        m = re.search(r'href="([^"]*?/tender-(\d+)/[^"]*)"', part)
        if not m:
            continue
        tid = m.group(2)
        if tid in seen:
            continue
        seen.add(tid)
        tm = re.search(r'panel-procedure__dscr-main"[^>]*>([\s\S]*?)</p>', part)
        title = _txt(tm.group(1)) if tm else ""
        title = re.split(r"\\n|\n", title)[0]
        if len(title) < 8:
            continue
        dm = re.search(r'panel-procedure__dscr-date[\s\S]{0,400}?до\s+(\d{2}\.\d{2}\.\d{4}(?:\s+\d{2}:\d{2})?)', part)
        if not dm:
            continue                       # без срока подачи — итоги или архив
        cm = re.search(r'panel-procedure__dscr-branch[\s\S]*?<a [^>]*>([\s\S]*?)</a>', part)
        pm = re.search(r'panel-procedure__details-item-sum[^>]*>([\s\S]*?)</div>', part)
        rm = re.search(r'panel-procedure__details-item-region[\s\S]*?<span[^>]*>([^<]+)</span>', part)
        pubm = re.search(r'panel-procedure__number-link[\s\S]*?</a>\s*<div[^>]*>\s*(\d{2}\.\d{2}\.\d{4})', part)
        price_txt = _txt(pm.group(1)) if pm else ""
        out.append(_make(
            "b2b", tid, title, _txt(part), urljoin(B2B_BASE, html_mod.unescape(m.group(1)).split("#")[0]),
            customer=_txt(cm.group(1)) if cm else "",
            price=_money(price_txt) if re.search(r"\d", price_txt) else 0.0,
            deadline=_date(dm.group(1)),
            region=_txt(rm.group(1)) if rm else "",
            published=_date(pubm.group(1)) if pubm else "",
        ))
    return out


async def fetch_b2b(query: str, proxy: str = "") -> List[Dict[str, Any]]:
    r = await _request("b2b", "GET", B2B_SEARCH, proxy, params={"f_keyword": query, "searching": "1"})
    return parse_b2b(r.text)


# ------------------------------------------------------------------ Фабрикант
FAB_BASE = "https://www.fabrikant.ru"


def parse_fabrikant(html: str) -> List[Dict[str, Any]]:
    return parse_cards(html, FAB_BASE, "fabrikant",
                       r"/(?:v2/)?trades?/(?:procedure/view|[a-z_]+/[a-z_]+/view)/(?:\?id=)?([A-Za-z0-9_-]{4,})")


async def fetch_fabrikant(query: str, proxy: str = "") -> List[Dict[str, Any]]:
    r = await _request("fabrikant", "GET", FAB_BASE + "/procedure/search/purchases", proxy,
                       params={"query": query})
    return parse_fabrikant(r.text)


# ------------------------------------------------------------------ Росэлторг
RT_BASE = "https://www.roseltorg.ru"


def parse_roseltorg(html: str) -> List[Dict[str, Any]]:
    items = parse_cards(html, RT_BASE, "roseltorg", r"/procedure/(?:notice/)?([0-9A-Za-z][0-9A-Za-z_-]{5,})")
    for t in items:                         # 44/223 видно по формату номера
        num = t["ext_id"].split("-", 1)[1]
        if re.fullmatch(r"\d{19}", num):
            t["law"] = "44-ФЗ"
        elif re.fullmatch(r"\d{11}", num):
            t["law"] = "223-ФЗ"
    return items


async def fetch_roseltorg(query: str, proxy: str = "") -> List[Dict[str, Any]]:
    r = await _request("roseltorg", "GET", RT_BASE + "/procedures/search", proxy,
                       params={"query_field": query})
    return parse_roseltorg(r.text)


# ------------------------------------------------------------------ ЭТП ГПБ
GPB_BASE = "https://etpgpb.ru"


def parse_gpb(html: str) -> List[Dict[str, Any]]:
    return parse_cards(html, GPB_BASE, "gpbrf", r"/procedures?/(?:view/)?([0-9A-Za-z][0-9A-Za-z_-]{3,})/?(?:$|\?)")


async def fetch_gpb(query: str, proxy: str = "") -> List[Dict[str, Any]]:
    r = await _request("gpbrf", "GET", GPB_BASE + "/procedures/", proxy, params={"search": query})
    return parse_gpb(r.text)


# ------------------------------------------------------------------ Портал поставщиков Москвы (JSON)
MOS_BASE = "https://zakupki.mos.ru"


def _pick(d: dict, *keys, default=None):
    for k in keys:
        cur, ok = d, True
        for part in k.split("."):
            if isinstance(cur, dict) and part in cur:
                cur = cur[part]
            elif isinstance(cur, list) and cur and isinstance(cur[0], dict) and part in cur[0]:
                cur = cur[0][part]
            else:
                ok = False
                break
        if ok and cur not in (None, "", []):
            return cur
    return default


def parse_mos_json(data: Any) -> List[Dict[str, Any]]:
    items = data
    if isinstance(data, dict):
        items = _pick(data, "items", "Items", "data.items", "result.items", "entities", default=[])
    out = []
    for it in items if isinstance(items, list) else []:
        if not isinstance(it, dict):
            continue
        ext = str(_pick(it, "auctionId", "id", "number", "Id", default="") or "")
        title = str(_pick(it, "name", "Name", "title", "subject", default="") or "")
        if not ext or len(title) < 8:
            continue
        is_auction = _pick(it, "auctionId", "startCost", "startPrice") is not None
        price = _money(_pick(it, "startCost", "startPrice", "price", "nmck", "sum", default=0))
        end = _date(str(_pick(it, "endDate", "endFillingDate", "auctionEndDate", "planEndDate", default="") or ""))
        cust = str(_pick(it, "customers.name", "customer.name", "customerName", "companyName", default="") or "")
        region = str(_pick(it, "regionName", "region.name", default="") or "")
        url = f"{MOS_BASE}/{'auction' if is_auction else 'need'}/{ext}"
        text = " ".join(str(x) for x in (title, cust, region, _pick(it, "description", default="")) if x)
        out.append(_make("mos", ext, title, text, url, customer=cust, price=price,
                         deadline=end, region=region or "Москва"))
    return out


async def fetch_mos(query: str, proxy: str = "") -> List[Dict[str, Any]]:
    body = {"filter": {"nameLike": query, "auctionSpecificFilter": {"stateIdList": [19000002]},
                       "needSpecificFilter": {}, "tenderSpecificFilter": {}},
            "order": [{"field": "relevance", "desc": True}], "withCount": True, "take": 50, "skip": 0}
    errors = []
    for path in ("/newapi/api/Search/Query", "/newapi/api/Auction/Search"):
        try:
            r = await _request("mos", "POST", MOS_BASE + path, proxy, json=body,
                               headers={"Content-Type": "application/json", "Accept": "application/json"})
            return parse_mos_json(r.json())
        except Blocked:
            raise
        except Exception as e:
            errors.append(f"{path}: {e}")
    raise RuntimeError("Портал поставщиков: неожиданный ответ API (" + "; ".join(errors)[:300] + ")")


# ------------------------------------------------------------------ реестр
PLATFORMS = [
    {"id": "b2b", "name": "B2B-Center", "fetch": fetch_b2b, "checked": True,
     "note": "Сибур, Норникель, ЕВРАЗ и сотни заводов. Обычно открывается и с зарубежного сервера."},
    {"id": "fabrikant", "name": "Фабрикант", "fetch": fetch_fabrikant, "checked": False,
     "note": "Коммерческие закупки промышленных компаний."},
    {"id": "roseltorg", "name": "Росэлторг", "fetch": fetch_roseltorg, "checked": False,
     "note": "Коммерческие и 223-ФЗ: Ростех, Россети и др."},
    {"id": "gpbrf", "name": "ЭТП ГПБ", "fetch": fetch_gpb, "checked": False,
     "note": "Газпром и дочки, ряд госкомпаний."},
    {"id": "mos", "name": "Портал поставщиков Москвы", "fetch": fetch_mos, "checked": False,
     "note": "Котировочные сессии: мелкие и средние закупки без аукционов."},
]
PLATFORM_BY_ID = {p["id"]: p for p in PLATFORMS}


def public_list():
    return [{k: v for k, v in p.items() if k != "fetch"} for p in PLATFORMS]
