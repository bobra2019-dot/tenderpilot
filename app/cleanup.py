# -*- coding: utf-8 -*-
"""Очистка ленты: вручную (кнопкой) и автоматически (просроченные закупки).

Что удаляется:
  * expired — срок подачи заявок прошёл. Закупки «в работе» (готовим заявку, подана,
    выигран, проигран) не трогаем: это история и аналитика клиента.
  * new     — все закупки на этапах «Новый», «На проверке» и «Отклонён»; удобно, чтобы
    начать ленту с чистого листа.
  * all     — вообще всё, кроме выигранных/поданных (их удаляем только при keep_work=False).

Удалённые вручную закупки запоминаются в tender_hidden, чтобы автопоиск не вернул
их обратно из общего пула при следующем сборе.
"""
from datetime import datetime, timedelta, timezone

from . import db

WORK_STAGES = ("go", "bid", "won", "lost")
LIGHT_STAGES = ("new", "review", "skip")
DEFAULT_CFG = {"enabled": True, "grace_hours": 0}

SCHEMA = """
CREATE TABLE IF NOT EXISTS tender_hidden (
    user_id INTEGER NOT NULL,
    platform TEXT NOT NULL,
    ext_id TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (user_id, platform, ext_id)
);
"""


def ensure_tables(conn):
    conn.executescript(SCHEMA)
    conn.commit()


def cfg(conn, uid):
    c = dict(DEFAULT_CFG)
    c.update(db.get_setting(conn, "autoclean", uid, default=None) or {})
    return c


def set_cfg(conn, uid, patch):
    c = cfg(conn, uid)
    if "enabled" in (patch or {}):
        c["enabled"] = bool(patch["enabled"])
    if "grace_hours" in (patch or {}):
        try:
            c["grace_hours"] = max(0, min(24 * 30, int(patch["grace_hours"])))
        except Exception:
            pass
    db.set_setting(conn, "autoclean", c, uid)
    return c


def _parse(s):
    try:
        d = datetime.fromisoformat(str(s).replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _expired_ids(conn, uid, grace_hours=0):
    border = datetime.now(timezone.utc) - timedelta(hours=grace_hours or 0)
    ph = ",".join("?" * len(WORK_STAGES))
    out = []
    for r in conn.execute(f"SELECT id, deadline FROM tenders WHERE user_id=? AND stage NOT IN ({ph})",
                          (uid, *WORK_STAGES)):
        d = _parse(r["deadline"])
        if d and d < border:
            out.append(r["id"])
    return out


def _delete(conn, uid, ids, remember=False):
    if not ids:
        return 0
    ensure_tables(conn)
    now = db.now_iso()
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        ph = ",".join("?" * len(chunk))
        if remember:
            for r in conn.execute(f"SELECT platform, ext_id FROM tenders WHERE user_id=? AND id IN ({ph})",
                                  (uid, *chunk)).fetchall():
                conn.execute("INSERT OR IGNORE INTO tender_hidden (user_id, platform, ext_id, hidden_at) "
                             "VALUES (?,?,?,?)", (uid, r["platform"] or "", r["ext_id"] or "", now))
        conn.execute(f"DELETE FROM events WHERE tender_id IN ({ph})", chunk)
        conn.execute(f"DELETE FROM tenders WHERE user_id=? AND id IN ({ph})", (uid, *chunk))
    conn.commit()
    return len(ids)


def count(conn, uid, grace_hours=0):
    ph = ",".join("?" * len(LIGHT_STAGES))
    return {
        "expired": len(_expired_ids(conn, uid, grace_hours)),
        "new": conn.execute(f"SELECT COUNT(*) c FROM tenders WHERE user_id=? AND stage IN ({ph})",
                            (uid, *LIGHT_STAGES)).fetchone()["c"],
        "all": conn.execute("SELECT COUNT(*) c FROM tenders WHERE user_id=?", (uid,)).fetchone()["c"],
    }


def clear(conn, uid, mode="expired", keep_work=True):
    """Ручная очистка. Возвращает число удалённых закупок."""
    if mode == "expired":
        return _delete(conn, uid, _expired_ids(conn, uid))
    if mode == "new":
        ph = ",".join("?" * len(LIGHT_STAGES))
        ids = [r["id"] for r in conn.execute(f"SELECT id FROM tenders WHERE user_id=? AND stage IN ({ph})",
                                             (uid, *LIGHT_STAGES))]
        return _delete(conn, uid, ids, remember=True)
    if mode == "all":
        if keep_work:
            ph = ",".join("?" * len(WORK_STAGES))
            ids = [r["id"] for r in conn.execute(f"SELECT id FROM tenders WHERE user_id=? AND stage NOT IN ({ph})",
                                                 (uid, *WORK_STAGES))]
        else:
            ids = [r["id"] for r in conn.execute("SELECT id FROM tenders WHERE user_id=?", (uid,))]
        return _delete(conn, uid, ids, remember=True)
    raise ValueError("неизвестный режим очистки")


def is_hidden(conn, uid, platform, ext_id):
    ensure_tables(conn)
    return conn.execute("SELECT 1 FROM tender_hidden WHERE user_id=? AND platform=? AND ext_id=?",
                        (uid, platform or "", str(ext_id or ""))).fetchone() is not None


def auto_clean_all(conn):
    """Вызывается планировщиком: убирает просроченные закупки у всех, у кого включена автоочистка."""
    ensure_tables(conn)
    total = 0
    for u in conn.execute("SELECT DISTINCT user_id FROM tenders").fetchall():
        uid = u["user_id"]
        c = cfg(conn, uid)
        if c.get("enabled"):
            total += _delete(conn, uid, _expired_ids(conn, uid, c.get("grace_hours") or 0))
    # скрытые записи старше 60 дней больше не нужны: закупка давно ушла из пула
    old = (datetime.now(timezone.utc) - timedelta(days=60)).isoformat(timespec="seconds")
    conn.execute("DELETE FROM tender_hidden WHERE hidden_at < ?", (old,))
    conn.commit()
    return total
