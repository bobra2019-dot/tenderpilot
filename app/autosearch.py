# -*- coding: utf-8 -*-
"""Автопоиск закупок по профилю завода.

Как устроено:
  1. Из профиля каждого клиента (продукция, направления, свои фразы) строится список
     поисковых запросов — клиенту не нужно ничего настраивать вручную.
  2. Общий сборщик объединяет запросы всех клиентов и ходит в ЕИС ОДИН раз на каждый
     уникальный запрос (с паузами и кэшем по времени). Так ЕИС не блокирует сервер,
     а 50 клиентов с колодками дают один запрос, а не пятьдесят.
  3. Найденное складывается в общий пул, а затем раскладывается по лентам клиентов,
     которым закупка подходит по запросу, ключевым словам или ОКПД2.
"""
import asyncio
import json
import os
import re
from datetime import datetime, timedelta, timezone

from . import cleanup, db, ingest, platforms, scoring, sources
from .catalog import CATEGORY_BY_ID

MAX_QUERIES_PER_USER = 12
MAX_QUERIES_PER_CYCLE = 60          # потолок запросов на один источник за проход
POOL_DAYS = 30                      # сколько дней держим закупки в пуле
DEFAULT_CFG = {"enabled": True, "interval_minutes": 60, "pause_seconds": 2.5, "pages": 1,
               "fz44": True, "fz223": True, "proxy": "",
               "platforms": {}}            # {"b2b": False} — площадка выключена; по умолчанию все включены

_LOCK = asyncio.Lock()

POOL_SCHEMA = """
CREATE TABLE IF NOT EXISTS pool_tenders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL,
    ext_id TEXT NOT NULL,
    query TEXT DEFAULT '',
    data TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    UNIQUE(platform, ext_id)
);
CREATE TABLE IF NOT EXISTS pool_queries (
    query TEXT NOT NULL,
    law TEXT NOT NULL,
    last_run_at TEXT DEFAULT '',
    status TEXT DEFAULT '',
    message TEXT DEFAULT '',
    found INTEGER DEFAULT 0,
    PRIMARY KEY (query, law)
);
"""


def ensure_tables(conn):
    conn.executescript(POOL_SCHEMA)
    conn.commit()


def _now():
    return datetime.now(timezone.utc)


def _parse_dt(s):
    try:
        d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except Exception:
        return None


# ------------------------------------------------------------------ настройки
def _gget(conn):
    """Общие настройки сервиса хранятся под user_id=0 (как настройки регистрации)."""
    row = conn.execute("SELECT value FROM settings WHERE user_id=0 AND key='autosearch_global'").fetchone()
    try:
        return json.loads(row["value"]) if row else {}
    except Exception:
        return {}


def _gset(conn, value):
    conn.execute("INSERT INTO settings (user_id, key, value) VALUES (0,'autosearch_global',?) "
                 "ON CONFLICT(user_id, key) DO UPDATE SET value=excluded.value",
                 (json.dumps(value, ensure_ascii=False),))
    conn.commit()


def global_cfg(conn):
    cfg = dict(DEFAULT_CFG)
    cfg.update(_gget(conn) or {})
    if not cfg.get("proxy"):
        cfg["proxy"] = os.environ.get("EIS_PROXY", "")
    return cfg


def set_global_cfg(conn, patch):
    cur = dict(DEFAULT_CFG)
    cur.update(_gget(conn) or {})
    for k, v in (patch or {}).items():
        if k in DEFAULT_CFG:
            if k == "proxy" and "•••" in str(v):
                continue                    # пришла маска — пароль не меняем
            cur[k] = v
    _gset(conn, cur)
    return global_cfg(conn)


def user_cfg(conn, uid):
    cfg = {"enabled": True, "queries": [], "excluded": [], "last_run_at": "", "last_added": 0}
    cfg.update(db.get_setting(conn, "autosearch", uid, default=None) or {})
    return cfg


def set_user_cfg(conn, uid, patch):
    cfg = user_cfg(conn, uid)
    for k in ("enabled", "queries", "excluded", "last_run_at", "last_added"):
        if k in (patch or {}):
            cfg[k] = patch[k]
    cfg["queries"] = _clean_list(cfg.get("queries"))
    cfg["excluded"] = _clean_list(cfg.get("excluded"))
    db.set_setting(conn, "autosearch", cfg, uid)
    return cfg


def _clean_list(items):
    out, seen = [], set()
    for x in items or []:
        x = re.sub(r"\s+", " ", str(x or "")).strip()
        key = x.lower().replace("ё", "е")
        if len(x) >= 3 and key not in seen:
            seen.add(key)
            out.append(x[:80])
    return out


# ------------------------------------------------------------------ запросы из профиля
def _product_phrases(products):
    """«задвижки чугунные Ду 50–300, затворы дисковые» → ['задвижки чугунные', 'затворы дисковые']."""
    out = []
    for part in re.split(r"[,;\n]+", products or ""):
        part = re.sub(r"\(.*?\)", " ", part)
        words = []
        for w in part.split():
            lw = w.lower().strip(".:«»\"'")
            if re.search(r"\d", lw) or lw in ("ду", "dn", "pn", "ру", "гост", "ту", "мм", "и", "до", "от"):
                break                      # дальше обычно идут размеры и стандарты
            words.append(w.strip(".:«»\"'"))
        phrase = " ".join(words[:3]).strip(" -–—")
        if len(phrase) >= 4:
            out.append(phrase.lower())
    return out


def suggest_queries(company):
    """Автоматический набор поисковых фраз по профилю (без ручных правок клиента)."""
    out = list(_product_phrases(company.get("products")))
    for cid in company.get("categories") or []:
        cat = CATEGORY_BY_ID.get(cid)
        if cat:
            out.extend(cat.get("queries") or [])
    return _clean_list(out)[:MAX_QUERIES_PER_USER]


def effective_queries(company, cfg):
    """Что реально ищем: свои фразы клиента (если заданы) + автоподбор, минус исключённые."""
    excluded = {x.lower().replace("ё", "е") for x in cfg.get("excluded") or []}
    merged = _clean_list(list(cfg.get("queries") or []) + suggest_queries(company))
    return [q for q in merged if q.lower().replace("ё", "е") not in excluded][:MAX_QUERIES_PER_USER]


# ------------------------------------------------------------------ релевантность
def is_relevant(company, queries, tender, from_query=""):
    """Подходит ли закупка клиенту: его запрос, ключевые слова профиля или ОКПД2."""
    # ЕИС ищет с морфологией по нашей фразе — ей доверяем. Поиск коммерческих площадок
    # шире (находит слово в любой позиции), поэтому там фраза должна быть в тексте закупки.
    if from_query and (tender.get("platform") or "eis") == "eis" and \
            from_query.lower() in {q.lower() for q in queries}:
        return True
    text = " ".join([tender.get("title") or "", tender.get("description") or ""])
    words = scoring.hay_words(text)
    for q in queries:
        if scoring.phrase_in(q, words):
            return True
    for kw in scoring._company_keywords(company):
        if (" " in kw or len(kw) >= 6) and scoring.kw_hit(kw, words):
            return True
    okpd = str(tender.get("okpd") or "")
    if okpd:
        for code in scoring._company_okpd_set(company):
            if len(code) >= 5 and okpd.startswith(code):
                return True
    return False


def _dup_key(t):
    def norm(x):
        return re.sub(r"[^0-9a-zа-я]+", "", str(x or "").lower().replace("ё", "е"))
    return norm(t["title"])[:90] + "|" + norm(t["customer"])[:30]


def _deadline_ok(t):
    d = _parse_dt(t.get("deadline") or "")
    return d is None or d >= _now() - timedelta(days=1)


# ------------------------------------------------------------------ участники
def _participants(conn):
    """Активные клиенты с заполненным профилем и включённым автопоиском."""
    out = []
    for u in db.active_users(conn):
        uid = u["id"]
        company = db.get_company(conn, uid)
        cfg = user_cfg(conn, uid)
        if not cfg.get("enabled") or not company.get("onboarding_done"):
            continue
        queries = effective_queries(company, cfg)
        if not queries:
            continue
        out.append({"uid": uid, "email": u["email"], "company": company, "cfg": cfg, "queries": queries})
    return out


# ------------------------------------------------------------------ сбор в общий пул
def channel_label(key):
    if key in ("44-ФЗ", "223-ФЗ"):
        return f"ЕИС {key}"
    p = platforms.PLATFORM_BY_ID.get(key)
    return p["name"] if p else key


def enabled_platforms(g):
    flags = g.get("platforms") or {}
    return [p for p in platforms.PLATFORMS if flags.get(p["id"], True)]


def _store(conn, key, q, items, status, message, default_law):
    new = 0
    for t in items:
        t.setdefault("law", default_law)
        cur = conn.execute("INSERT OR IGNORE INTO pool_tenders (platform, ext_id, query, data, fetched_at) "
                           "VALUES (?,?,?,?,?)",
                           (t.get("platform") or "eis", str(t.get("ext_id")), q.lower(),
                            json.dumps(t, ensure_ascii=False), db.now_iso()))
        new += cur.rowcount or 0
    conn.execute("INSERT INTO pool_queries (query, law, last_run_at, status, message, found) VALUES (?,?,?,?,?,?) "
                 "ON CONFLICT(query, law) DO UPDATE SET last_run_at=excluded.last_run_at, "
                 "status=excluded.status, message=excluded.message, found=excluded.found",
                 (q.lower(), key, db.now_iso(), status, message, len(items)))
    conn.commit()
    return new


def _is_fresh(conn, q, key, interval):
    row = conn.execute("SELECT last_run_at, status FROM pool_queries WHERE query=? AND law=?",
                       (q.lower(), key)).fetchone()
    last = _parse_dt(row["last_run_at"]) if row else None
    return bool(last and row["status"] == "ok" and _now() - last < interval)


async def _run_eis(conn, uniq, g, laws, force, interval, fetcher, summary):
    budget = MAX_QUERIES_PER_CYCLE
    for law in laws:
        for q in uniq:
            if not force and _is_fresh(conn, q, law, interval):
                summary["skipped_fresh"] += 1
                continue
            if budget <= 0:
                return
            budget -= 1
            params = {"keywords": [q], "fz44": law == "44-ФЗ", "fz223": law == "223-ФЗ",
                      "pages": int(g.get("pages") or 1), "per_page": 50, "proxy": g.get("proxy") or ""}
            status, message, items = "ok", "", []
            try:
                items = await fetcher(params)
            except Exception as e:
                status, message = "error", str(e)[:400]
            new = _store(conn, law, q, items, status, message, law)
            _count(summary, law, len(items), new, message)
            if status == "error" and ("недоступен" in message or "HTTP 403" in message or "HTTP 429" in message):
                return                      # сеть/блокировка: дальше долбить ЕИС смысла нет
            await asyncio.sleep(float(g.get("pause_seconds") or 0))


async def _run_platform(conn, uniq, g, pid, fetch, force, interval, summary):
    budget, fails = MAX_QUERIES_PER_CYCLE, 0
    for q in uniq:
        if not force and _is_fresh(conn, q, pid, interval):
            summary["skipped_fresh"] += 1
            continue
        if budget <= 0:
            return
        budget -= 1
        status, message, items = "ok", "", []
        blocked = False
        try:
            items = await fetch(q, g.get("proxy") or "")
        except platforms.Blocked as e:
            status, message, blocked = "error", str(e)[:400], True
        except Exception as e:
            status, message = "error", (str(e) or type(e).__name__)[:400]
        new = _store(conn, pid, q, items, status, message, "коммерч.")
        _count(summary, pid, len(items), new, message)
        fails = fails + 1 if status == "error" else 0
        if blocked or fails >= 3:
            return                          # площадка не пускает — остальным не мешаем
        await asyncio.sleep(float(g.get("pause_seconds") or 0))


def _count(summary, key, found, new, message):
    summary["queries"] += 1
    summary["found"] += found
    summary["new"] += new
    bp = summary["by_source"].setdefault(channel_label(key), {"queries": 0, "found": 0, "new": 0, "error": ""})
    bp["queries"] += 1
    bp["found"] += found
    bp["new"] += new
    if message:
        bp["error"] = message
        summary["errors"].append(f"{channel_label(key)}: {message}")


async def collect(conn, queries, force=False, fetcher=None, platform_fetchers=None):
    """Ходит в ЕИС и на коммерческие площадки по уникальным запросам. Источники опрашиваются
    параллельно (каждый со своими паузами), поэтому заблокированный источник не тормозит остальные.
    fetcher / platform_fetchers — подмена для тестов. Если подменён только fetcher (ЕИС),
    площадки в тесте не опрашиваются, чтобы не ходить в сеть."""
    ensure_tables(conn)
    g = global_cfg(conn)
    eis_fetcher = fetcher or sources.fetch_eis_search
    if platform_fetchers is None:
        platform_fetchers = {} if fetcher else {p["id"]: p["fetch"] for p in enabled_platforms(g)}
    laws = [law for law, on in (("44-ФЗ", g.get("fz44")), ("223-ФЗ", g.get("fz223"))) if on]
    interval = timedelta(minutes=max(10, int(g.get("interval_minutes") or 60)))
    summary = {"queries": 0, "skipped_fresh": 0, "found": 0, "new": 0, "errors": [], "by_source": {}}
    uniq = _clean_list(queries)
    jobs = []
    if laws:
        jobs.append(_run_eis(conn, uniq, g, laws, force, interval, eis_fetcher, summary))
    for pid, fn in platform_fetchers.items():
        jobs.append(_run_platform(conn, uniq, g, pid, fn, force, interval, summary))
    results = await asyncio.gather(*jobs, return_exceptions=True)
    for r in results:
        if isinstance(r, Exception):
            summary["errors"].append(f"сбор: {r}")
    # чистим старое
    cutoff = (_now() - timedelta(days=POOL_DAYS)).isoformat(timespec="seconds")
    conn.execute("DELETE FROM pool_tenders WHERE fetched_at < ?", (cutoff,))
    conn.commit()
    return summary


# ------------------------------------------------------------------ раскладка по клиентам
def distribute(conn, uid, company=None, queries=None):
    """Кладёт подходящие закупки из пула в ленту клиента. Возвращает число новых."""
    ensure_tables(conn)
    company = company or db.get_company(conn, uid)
    if queries is None:
        queries = effective_queries(company, user_cfg(conn, uid))
    if not queries:
        return 0
    added = 0
    # одна и та же закупка бывает и в ЕИС, и на площадке — склеиваем по названию и заказчику
    seen = {_dup_key(r) for r in conn.execute("SELECT title, customer FROM tenders WHERE user_id=?", (uid,))}
    for row in conn.execute("SELECT data, query FROM pool_tenders ORDER BY id DESC LIMIT 5000").fetchall():
        t = json.loads(row["data"])
        if not _deadline_ok(t):
            continue
        if not is_relevant(company, queries, t, row["query"]):
            continue
        key = _dup_key(t)
        if key in seen:
            continue
        if cleanup.is_hidden(conn, uid, t.get("platform"), t.get("ext_id")):
            continue                        # клиент удалил её вручную — не возвращаем
        if ingest.save_tender(conn, t, uid):
            seen.add(key)
            added += 1
    conn.commit()
    if added:
        ingest.log(conn, "autosearch", "ok", f"автопоиск: добавлено {added}", added, added, uid)
    return added


# ------------------------------------------------------------------ проходы
async def run_cycle(force=False, fetcher=None, platform_fetchers=None):
    """Полный проход для всех клиентов: общий сбор → раскладка → автоотсев."""
    async with _LOCK:
        conn = db.connect()
        try:
            ensure_tables(conn)
            g = global_cfg(conn)
            if not g.get("enabled"):
                return {"skipped": "автопоиск выключен администратором"}
            people = _participants(conn)
            all_q = [q for p in people for q in p["queries"]]
            summary = await collect(conn, all_q, force=force, fetcher=fetcher, platform_fetchers=platform_fetchers)
            per_user = []
            for p in people:
                n = distribute(conn, p["uid"], p["company"], p["queries"])
                if n:
                    ai_cfg = db.get_ai_settings(conn, uid=p["uid"])
                    ingest.auto_analyze_new(conn, p["company"], ai_cfg, p["uid"])
                set_user_cfg(conn, p["uid"], {"last_run_at": db.now_iso(), "last_added": n})
                per_user.append({"user": p["email"], "added": n})
            summary["users"] = per_user
            return summary
        finally:
            conn.close()


async def run_for_user(uid, force=True, fetcher=None):
    """Запуск по кнопке или после сохранения профиля: только запросы этого клиента."""
    async with _LOCK:
        conn = db.connect()
        try:
            ensure_tables(conn)
            company = db.get_company(conn, uid)
            cfg = user_cfg(conn, uid)
            queries = effective_queries(company, cfg)
            if not queries:
                return {"queries": 0, "added": 0, "errors": ["Заполните продукцию или направления в профиле"]}
            summary = await collect(conn, queries, force=force, fetcher=fetcher)
            added = distribute(conn, uid, company, queries)
            if added:
                ingest.auto_analyze_new(conn, company, db.get_ai_settings(conn, uid=uid), uid)
            set_user_cfg(conn, uid, {"last_run_at": db.now_iso(), "last_added": added})
            summary["added"] = added
            return summary
        finally:
            conn.close()


async def diagnose(uid):
    """Кнопка «Проверить поиск»: по одной фразе клиента опрашивает каждый источник и
    объясняет, почему лента пустая (выключено, нет фраз, площадка не пускает, всё отсеяно)."""
    conn = db.connect()
    try:
        ensure_tables(conn)
        g = global_cfg(conn)
        company = db.get_company(conn, uid)
        cfg = user_cfg(conn, uid)
        queries = effective_queries(company, cfg)
        problems = []
        if not g.get("enabled"):
            problems.append("Автопоиск выключен администратором (Админка → Автопоиск).")
        if not cfg.get("enabled", True):
            problems.append("Автопоиск выключен в вашем кабинете (переключатель на карточке «Автопоиск»).")
        if not queries:
            problems.append("Нет поисковых фраз: заполните продукцию или отметьте направления в профиле.")
        q = queries[0] if queries else "поставка"
        sources_list = []
        if g.get("fz44") or g.get("fz223"):
            law = "44-ФЗ" if g.get("fz44") else "223-ФЗ"
            async def eis(_q, proxy, law=law):
                return await sources.fetch_eis_search({"keywords": [_q], "fz44": law == "44-ФЗ",
                                                       "fz223": law == "223-ФЗ", "pages": 1,
                                                       "per_page": 50, "proxy": proxy})
            sources_list.append((f"ЕИС {law}", eis))
        for p in enabled_platforms(g):
            sources_list.append((p["name"], p["fetch"]))
        proxy = g.get("proxy") or ""
    finally:
        conn.close()

    async def one(name, fn):
        try:
            items = await asyncio.wait_for(fn(q, proxy), 60)
        except asyncio.TimeoutError:
            return {"source": name, "ok": False, "found": 0, "relevant": 0, "error": "нет ответа за 60 секунд"}
        except Exception as e:
            return {"source": name, "ok": False, "found": 0, "relevant": 0, "error": (str(e) or type(e).__name__)[:300]}
        rel = [t for t in items if is_relevant(company, queries or [q], t, q) and _deadline_ok(t)]
        return {"source": name, "ok": True, "found": len(items), "relevant": len(rel), "error": "",
                "sample": [(t.get("title") or "")[:120] for t in rel[:3]]}

    res = await asyncio.gather(*[one(n, f) for n, f in sources_list]) if sources_list else []
    if sources_list and not any(r["ok"] for r in res):
        problems.append("Ни один источник не ответил. Для ЕИС нужен рабочий российский прокси; "
                        "площадки проверьте в админке.")
    elif res and not any(r["relevant"] for r in res):
        problems.append(f"Источники отвечают, но по фразе «{q}» подходящих открытых закупок сейчас нет. "
                        "Добавьте другие формулировки продукции.")
    return {"query": q, "queries": len(queries), "proxy_set": bool(proxy), "results": list(res),
            "problems": problems}


def status(conn, uid):
    ensure_tables(conn)
    company = db.get_company(conn, uid)
    cfg = user_cfg(conn, uid)
    queries = effective_queries(company, cfg)
    rows = {}
    g = global_cfg(conn)
    active = set(k for k, on in (("44-ФЗ", g.get("fz44")), ("223-ФЗ", g.get("fz223"))) if on)
    active |= {p["id"] for p in enabled_platforms(g)}
    for q in queries:
        for r in conn.execute("SELECT * FROM pool_queries WHERE query=?", (q.lower(),)).fetchall():
            if r["law"] not in active:
                continue
            cur = rows.setdefault(q, {"query": q, "found": 0, "last_run_at": "", "status": "", "message": "",
                                      "sources_ok": 0, "sources_err": []})
            cur["found"] += r["found"] or 0
            if (r["last_run_at"] or "") > cur["last_run_at"]:
                cur["last_run_at"] = r["last_run_at"]
            if r["status"] == "ok":
                cur["sources_ok"] += 1
            else:
                cur["sources_err"].append(f"{channel_label(r['law'])}: {r['message']}")
    for cur in rows.values():               # partial — часть площадок ответила, часть нет
        cur["partial"] = bool(cur["sources_ok"] and cur["sources_err"])
        cur["status"] = "error" if cur["sources_err"] else "ok"
        cur["message"] = "; ".join(cur.pop("sources_err"))[:600]
        cur.pop("sources_ok")
    in_feed = conn.execute("SELECT COUNT(*) c FROM tenders WHERE user_id=?", (uid,)).fetchone()["c"]
    return {
        "enabled": cfg.get("enabled", True),
        "custom_queries": cfg.get("queries") or [],
        "excluded": cfg.get("excluded") or [],
        "suggested": suggest_queries(company),
        "queries": queries,
        "per_query": [rows.get(q, {"query": q, "found": 0, "last_run_at": "", "status": "", "message": ""}) for q in queries],
        "last_run_at": cfg.get("last_run_at") or "",
        "last_added": cfg.get("last_added") or 0,
        "in_feed": in_feed,
        "interval_minutes": g.get("interval_minutes"),
        "proxy_set": bool(g.get("proxy")),
        "global_enabled": bool(g.get("enabled")),
        "sources": ([f"ЕИС {k}" for k in ("44-ФЗ", "223-ФЗ") if k in active] +
                    [p["name"] for p in enabled_platforms(g)]),
    }


def admin_status(conn):
    ensure_tables(conn)
    g = global_cfg(conn)
    pool = conn.execute("SELECT COUNT(*) c FROM pool_tenders").fetchone()["c"]
    q = conn.execute("SELECT COUNT(*) c, SUM(status='error') e, MAX(last_run_at) last FROM pool_queries").fetchone()
    errs = [dict(r) for r in conn.execute(
        "SELECT query, law, message, last_run_at FROM pool_queries WHERE status='error' ORDER BY last_run_at DESC LIMIT 5")]
    people = _participants(conn)
    masked = dict(g)
    if masked.get("proxy"):
        masked["proxy"] = re.sub(r"//([^:@/]+):([^@/]+)@", r"//\1:•••@", masked["proxy"])
    plat = []
    flags = g.get("platforms") or {}
    for p in [{"id": "44-ФЗ", "name": "ЕИС 44-ФЗ", "note": "zakupki.gov.ru, нужен российский IP"},
              {"id": "223-ФЗ", "name": "ЕИС 223-ФЗ", "note": "zakupki.gov.ru, нужен российский IP"}] + platforms.public_list():
        r = conn.execute("SELECT COUNT(*) c, SUM(status='error') e, SUM(found) f, MAX(last_run_at) last "
                         "FROM pool_queries WHERE law=?", (p["id"],)).fetchone()
        err = conn.execute("SELECT message FROM pool_queries WHERE law=? AND status='error' "
                           "ORDER BY last_run_at DESC LIMIT 1", (p["id"],)).fetchone()
        okr = conn.execute("SELECT MAX(last_run_at) m FROM pool_queries WHERE law=? AND status='ok'",
                           (p["id"],)).fetchone()
        last_ok = okr["m"] if okr else ""
        last_err = (err["message"] if err else "") if (r["e"] or 0) else ""
        if p["id"] == "44-ФЗ":
            on = bool(g.get("fz44"))
        elif p["id"] == "223-ФЗ":
            on = bool(g.get("fz223"))
        else:
            on = bool(flags.get(p["id"], True))
        plat.append({**p, "enabled": on, "requests": r["c"] or 0, "errors": r["e"] or 0, "found": r["f"] or 0,
                     "last_run_at": r["last"] or "", "last_ok_at": last_ok or "", "last_error": last_err,
                     "in_pool": conn.execute("SELECT COUNT(*) c FROM pool_tenders WHERE platform=?",
                                             ("eis" if p["id"] in ("44-ФЗ", "223-ФЗ") else p["id"],)).fetchone()["c"]})
    return {"settings": masked, "pool": pool, "platforms": plat, "queries_total": q["c"] or 0, "queries_errors": q["e"] or 0,
            "last_run_at": q["last"] or "", "recent_errors": errs, "participants": len(people),
            "unique_queries": len(_clean_list([x for p in people for x in p["queries"]]))}
