# -*- coding: utf-8 -*-
"""TenderPilot — закрытая CRM-платформа автопастера тендеров с ИИ-анализом."""
import asyncio
import io
import html
import json
import os
import re
import zipfile
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import ai, autosearch, billing, cleanup, intel, db, dopusk as dopusk_mod, ingest, leads as leads_mod, notify, scheduler, scoring, sources as src_mod
from .catalog import CATEGORIES, CATEGORY_BY_ID, PLATFORM_BY_ID, PLATFORMS, REGIONS, STAGES

WEB_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web")

app = FastAPI(title="TenderPilot", docs_url="/api/docs", openapi_url="/api/openapi.json")


@app.on_event("startup")
def _startup():
    db.init_db()
    _c = db.connect()
    try:
        autosearch.ensure_tables(_c)
        cleanup.ensure_tables(_c)
        intel.ensure_tables(_c)
    finally:
        _c.close()
    ingest.ensure_dirs()
    scheduler.start()


@app.on_event("shutdown")
def _shutdown():
    scheduler.stop()


# ---------------- авторизация ----------------
class LoginIn(BaseModel):
    email: str
    password: str


def current_user(request: Request):
    conn = db.connect()
    try:
        token = request.cookies.get("tp_session") or request.headers.get("x-session")
        user = db.user_by_session(conn, token)
    finally:
        conn.close()
    if not user:
        raise HTTPException(status_code=401, detail="Требуется вход")
    if user.get("status") == "blocked":
        raise HTTPException(status_code=403, detail="Доступ закрыт администратором")
    if user.get("status") == "pending":
        raise HTTPException(status_code=403, detail="Регистрация ожидает подтверждения администратора")
    return user


def editor_user(user=Depends(current_user)):
    """Право изменять данные: наблюдателю запрещено."""
    if user.get("role") == "viewer":
        raise HTTPException(status_code=403, detail="Роль «Наблюдатель»: доступен только просмотр")
    return user


def admin_user(user=Depends(current_user)):
    if user.get("role") != "owner":
        raise HTTPException(status_code=403, detail="Раздел доступен только администратору")
    return user


class RegisterIn(BaseModel):
    email: str
    password: str
    name: str = ""
    company_name: str = ""


@app.get("/api/registration")
def registration_info():
    """Публично: открыта ли регистрация и нужно ли подтверждение."""
    conn = db.connect()
    try:
        cfg = db.registration_settings(conn)
    finally:
        conn.close()
    return {"open": bool(cfg.get("open")), "require_approval": bool(cfg.get("require_approval"))}


@app.post("/api/register")
def register(data: RegisterIn):
    email = (data.email or "").strip().lower()
    if "@" not in email or len(email) < 5:
        raise HTTPException(400, "Укажите корректный e-mail")
    if len(data.password or "") < 6:
        raise HTTPException(400, "Пароль должен быть не короче 6 символов")
    conn = db.connect()
    try:
        cfg = db.registration_settings(conn)
        if not cfg.get("open"):
            raise HTTPException(403, "Регистрация закрыта. Запросите доступ у администратора.")
        if db.user_by_email(conn, email):
            raise HTTPException(409, "Пользователь с таким e-mail уже зарегистрирован")
        status = "pending" if cfg.get("require_approval") else "active"
        user = db.create_user(conn, email, data.password, data.name or email.split("@")[0],
                              role=cfg.get("default_role") or "manager", status=status,
                              company_name=data.company_name or "")
        # каждому пользователю — свой профиль завода и настройки
        # новый клиент начинает с пустого профиля: мастер настройки откроется при первом входе
        seed_company = json.loads(json.dumps(db.DEFAULT_COMPANY, ensure_ascii=False))
        if data.company_name:
            seed_company["name"] = data.company_name
        conn.execute("INSERT OR REPLACE INTO company (user_id, data) VALUES (?,?)",
                     (user["id"], json.dumps(seed_company, ensure_ascii=False)))
        conn.execute("INSERT OR REPLACE INTO settings (user_id, key, value) VALUES (?, 'ai', ?)",
                     (user["id"], json.dumps(db.DEFAULT_AI_SETTINGS, ensure_ascii=False)))
        conn.commit()
    finally:
        conn.close()
    if status == "pending":
        return {"ok": True, "status": "pending",
                "message": "Заявка принята. Доступ откроется после подтверждения администратором."}
    return {"ok": True, "status": "active", "message": "Регистрация завершена — можно входить."}


@app.post("/api/login")
def login(data: LoginIn, response: Response):
    conn = db.connect()
    try:
        row = db.user_by_email(conn, data.email)
        if not row or row["pass_hash"] != db.hash_pass(data.password):
            raise HTTPException(status_code=401, detail="Неверный email или пароль")
        if row["status"] == "blocked":
            raise HTTPException(status_code=403, detail="Доступ закрыт администратором")
        if row["status"] == "pending":
            raise HTTPException(status_code=403,
                                detail="Заявка на регистрацию ещё не подтверждена администратором")
        conn.execute("UPDATE users SET last_login_at=? WHERE id=?", (db.now_iso(), row["id"]))
        conn.commit()
        token = db.create_session(conn, row["id"])
        user = {"id": row["id"], "email": row["email"], "name": row["name"],
                "role": row["role"], "status": row["status"]}
    finally:
        conn.close()
    response.set_cookie("tp_session", token, httponly=True, samesite="lax", max_age=60 * 60 * 24 * 14)
    return {"ok": True, "user": user, "token": token}


@app.post("/api/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get("tp_session")
    conn = db.connect()
    try:
        if token:
            conn.execute("DELETE FROM sessions WHERE token=?", (token,))
            conn.commit()
    finally:
        conn.close()
    response.delete_cookie("tp_session")
    return {"ok": True}


@app.get("/api/me")
def me(user=Depends(current_user)):
    return {"user": {k: user.get(k) for k in ("id", "email", "name", "role", "status", "company_name")},
            "roles": db.ROLES}


# ---------------- справочники и профиль ----------------
@app.get("/api/catalog")
def catalog(user=Depends(current_user)):
    return {"platforms": PLATFORMS, "regions": REGIONS, "categories": CATEGORIES, "stages": STAGES}


@app.get("/api/company")
def get_company(user=Depends(current_user)):
    conn = db.connect()
    try:
        return {"company": db.get_company(conn, user["id"])}
    finally:
        conn.close()


@app.put("/api/company")
async def put_company(payload: dict, user=Depends(editor_user)):
    conn = db.connect()
    try:
        cur = db.get_company(conn, user["id"])
        for k, v in (payload or {}).items():
            if k in ("economics", "scoring") and isinstance(v, dict):
                cur.setdefault(k, {})
                cur[k].update(v)
            else:
                cur[k] = v
        db.set_company(conn, cur, user["id"])
        queries = autosearch.effective_queries(cur, autosearch.user_cfg(conn, user["id"]))
    finally:
        conn.close()
    # сразу ищем закупки под новый профиль, не дожидаясь планировщика
    started = False
    if cur.get("onboarding_done") and queries:
        asyncio.create_task(_autosearch_bg(user["id"]))
        started = True
    return {"ok": True, "company": cur, "autosearch_started": started, "queries": queries}


async def _autosearch_bg(uid):
    try:
        await autosearch.run_for_user(uid, force=False)
    except Exception as e:
        conn = db.connect()
        try:
            ingest.log(conn, "autosearch", "error", str(e), uid=uid)
        finally:
            conn.close()


# ---------------------------------------------------------------- автопоиск по профилю
@app.get("/api/autosearch")
def autosearch_status(user=Depends(current_user)):
    conn = db.connect()
    try:
        return autosearch.status(conn, user["id"])
    finally:
        conn.close()


@app.post("/api/autosearch/preview")
def autosearch_preview(payload: dict, user=Depends(current_user)):
    """Какие фразы будут искаться для черновика профиля (до сохранения)."""
    conn = db.connect()
    try:
        company = db.get_company(conn, user["id"])
        company.update({k: v for k, v in (payload or {}).items() if k in ("products", "categories", "okpd")})
        cfg = autosearch.user_cfg(conn, user["id"])
        return {"suggested": autosearch.suggest_queries(company),
                "queries": autosearch.effective_queries(company, cfg),
                "custom_queries": cfg.get("queries") or [], "excluded": cfg.get("excluded") or []}
    finally:
        conn.close()


@app.put("/api/autosearch")
def autosearch_put(payload: dict, user=Depends(editor_user)):
    conn = db.connect()
    try:
        patch = {k: payload[k] for k in ("enabled", "queries", "excluded") if k in (payload or {})}
        autosearch.set_user_cfg(conn, user["id"], patch)
        return autosearch.status(conn, user["id"])
    finally:
        conn.close()


@app.post("/api/autosearch/run")
async def autosearch_run(user=Depends(editor_user)):
    res = await autosearch.run_for_user(user["id"], force=True)
    conn = db.connect()
    try:
        res["status"] = autosearch.status(conn, user["id"])
    finally:
        conn.close()
    return res


@app.get("/api/admin/autosearch")
def admin_autosearch(user=Depends(admin_user)):
    conn = db.connect()
    try:
        return autosearch.admin_status(conn)
    finally:
        conn.close()


@app.put("/api/admin/autosearch")
def admin_autosearch_put(payload: dict, user=Depends(admin_user)):
    conn = db.connect()
    try:
        autosearch.set_global_cfg(conn, payload or {})
        return autosearch.admin_status(conn)
    finally:
        conn.close()


@app.post("/api/admin/autosearch/run")
async def admin_autosearch_run(user=Depends(admin_user)):
    return await autosearch.run_cycle(force=True)


# ---------------- настройки ИИ ----------------
@app.get("/api/ai/settings")
def ai_settings(user=Depends(current_user)):
    conn = db.connect()
    try:
        return {"settings": db.get_ai_settings(conn, uid=user["id"]), "presets": db.PROVIDER_PRESETS}
    finally:
        conn.close()


@app.put("/api/ai/settings")
def ai_settings_put(payload: dict, user=Depends(editor_user)):
    conn = db.connect()
    try:
        db.set_ai_settings(conn, payload or {}, user["id"])
        return {"ok": True, "settings": db.get_ai_settings(conn, uid=user["id"])}
    finally:
        conn.close()


@app.post("/api/ai/test")
async def ai_test(user=Depends(editor_user)):
    conn = db.connect()
    try:
        cfg = db.get_ai_settings(conn, mask=False, uid=user["id"])
    finally:
        conn.close()
    preset = db.PROVIDER_PRESETS.get(cfg.get("provider", ""), {})
    cfg["kind"] = preset.get("kind", "openai")
    try:
        text = await ai.call_llm(cfg, "Ты — тестовый ассистент. Ответь одним словом.", "Ответь: работает", max_tokens=20)
        return {"ok": True, "model": cfg.get("model"), "answer": (text or "").strip()[:120]}
    except Exception as e:
        return JSONResponse(status_code=200, content={"ok": False, "error": str(e)})


# ---------------- сериализация тендеров ----------------
def row_to_tender(conn, row, company=None):
    t = dict(row)
    company = company or db.get_company(conn, db._uid(conn))
    try:
        t["requirements"] = json.loads(t.get("requirements") or "[]")
    except Exception:
        t["requirements"] = []
    try:
        t["files"] = json.loads(t.get("files") or "[]")
    except Exception:
        t["files"] = []
    try:
        t["analysis"] = json.loads(t["analysis"]) if t.get("analysis") else None
    except Exception:
        t["analysis"] = None
    p = PLATFORM_BY_ID.get(t["platform"], {"name": t["platform"], "short": t["platform"]})
    t["platform_name"] = p["name"]
    t["platform_short"] = p.get("short", p["name"])
    cat = CATEGORY_BY_ID.get(t["category"] or "")
    t["category_name"] = cat["name"] if cat else "—"
    t["days_left"] = scoring._days_left(t)
    t["match"] = scoring.compute_match(company, t)
    t["margin"] = scoring.compute_margin(company, t)
    st = next((s for s in STAGES if s["id"] == t.get("stage")), None)
    t["stage_name"] = st["name"] if st else t.get("stage")
    return t


@app.get("/api/tenders/cleanup")
def tenders_cleanup_info(user=Depends(current_user)):
    conn = db.connect()
    try:
        c = cleanup.cfg(conn, user["id"])
        return {"settings": c, "counts": cleanup.count(conn, user["id"], c.get("grace_hours") or 0)}
    finally:
        conn.close()


@app.put("/api/tenders/cleanup")
def tenders_cleanup_put(payload: dict, user=Depends(editor_user)):
    conn = db.connect()
    try:
        c = cleanup.set_cfg(conn, user["id"], payload or {})
        removed = cleanup.clear(conn, user["id"], "expired") if c.get("enabled") else 0
        return {"settings": c, "removed": removed, "counts": cleanup.count(conn, user["id"])}
    finally:
        conn.close()


@app.post("/api/tenders/clear")
def tenders_clear(payload: dict, user=Depends(editor_user)):
    mode = (payload or {}).get("mode") or "expired"
    if mode not in ("expired", "new", "all"):
        raise HTTPException(status_code=400, detail="Неизвестный режим очистки")
    conn = db.connect()
    try:
        removed = cleanup.clear(conn, user["id"], mode, keep_work=True)
        return {"ok": True, "removed": removed, "counts": cleanup.count(conn, user["id"])}
    finally:
        conn.close()


@app.post("/api/autosearch/diagnose")
async def autosearch_diagnose(user=Depends(current_user)):
    return await autosearch.diagnose(user["id"])


@app.get("/api/tenders")
def list_tenders(user=Depends(current_user), q: str = "", stage: str = "", platform: str = "",
                law: str = "", category: str = "", verdict: str = "", sort: str = "match",
                limit: int = 200, ingested: str = "", region: str = "", min_sum: Optional[float] = None,
                max_sum: Optional[float] = None, deadline_from: str = "", deadline_to: str = "",
                active: bool = False, offset: int = 0):
    conn = db.connect()
    try:
        company = db.get_company(conn, user["id"])
        rows = conn.execute("SELECT * FROM tenders WHERE user_id=? ORDER BY id", (user["id"],)).fetchall()
        items = [row_to_tender(conn, r, company) for r in rows]
    finally:
        conn.close()

    if q.strip():
        terms = q.casefold().split()
        fields = ("title", "customer", "customer_inn", "ext_id", "tz_text", "description", "okpd")
        items = [t for t in items if all(term in " ".join(str(t.get(f) or "") for f in fields).casefold()
                                          for term in terms)]
    if region.strip():
        items = [t for t in items if region.strip().casefold() in (t.get("region") or "").casefold()]
    if min_sum is not None:
        items = [t for t in items if t.get("sum") is not None and t["sum"] >= min_sum]
    if max_sum is not None:
        items = [t for t in items if t.get("sum") is not None and t["sum"] <= max_sum]
    if deadline_from:
        items = [t for t in items if t.get("deadline") and t["deadline"][:10] >= deadline_from]
    if deadline_to:
        items = [t for t in items if t.get("deadline") and t["deadline"][:10] <= deadline_to]
    if active:
        from datetime import date
        items = [t for t in items if t.get("deadline") and t["deadline"][:10] >= date.today().isoformat()]
    if stage:
        items = [t for t in items if t["stage"] == stage]
    if platform:
        items = [t for t in items if t["platform"] == platform]
    if law:
        items = [t for t in items if t["law"] == law]
    if category:
        items = [t for t in items if t["category"] == category]
    if ingested == "1":
        items = [t for t in items if t["ingested"]]
    if verdict == "go":
        items = [t for t in items if (t["analysis"] or {}).get("verdict") == "go"]
    elif verdict == "consider":
        items = [t for t in items if (t["analysis"] or {}).get("verdict") == "consider"]
    elif verdict == "no_go":
        items = [t for t in items if (t["analysis"] or {}).get("verdict") == "no_go"]
    elif verdict == "unanalyzed":
        items = [t for t in items if not t["analysis"]]

    if sort == "match":
        items.sort(key=lambda t: -t["match"]["score"])
    elif sort == "deadline":
        items.sort(key=lambda t: (not bool(t["deadline"]), t["deadline"] or ""))
    elif sort == "sum":
        items.sort(key=lambda t: -(t["sum"] or 0))
    elif sort == "margin":
        items.sort(key=lambda t: -(t["margin"]["margin_pct"] or 0))
    offset = max(0, offset)
    limit = max(1, min(limit, 200))
    return {"items": items[offset:offset + limit], "total": len(items)}


@app.get("/api/tenders/{tid}")
def get_tender(tid: int, user=Depends(current_user)):
    conn = db.connect()
    try:
        row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?", (tid, user["id"])).fetchone()
        if not row:
            raise HTTPException(404, "Закупка не найдена")
        company = db.get_company(conn, user["id"])
        t = row_to_tender(conn, row, company)
        events = [dict(e) for e in conn.execute(
            "SELECT * FROM events WHERE tender_id=? ORDER BY id DESC", (tid,)).fetchall()]
    finally:
        conn.close()
    t["events"] = events
    return {"tender": t}


def _tender_for(conn, tid, uid):
    row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?", (tid, uid)).fetchone()
    if not row:
        raise HTTPException(404, "Закупка не найдена")
    return dict(row)


@app.get("/api/tenders/{tid}/intel")
def tender_intel(tid: int, user=Depends(current_user)):
    """Разведка: конкуренты, заказчик, рекомендация цены."""
    conn = db.connect()
    try:
        t = _tender_for(conn, tid, user["id"])
        res = intel.analyze(conn, user["id"], t)
        r = conn.execute("SELECT MAX(last_run_at) m FROM intel_refresh").fetchone()
        res["last_refresh"] = r["m"] if r else ""
        res["proxy_set"] = bool(autosearch.global_cfg(conn).get("proxy"))
        return res
    finally:
        conn.close()


@app.post("/api/tenders/{tid}/intel/refresh")
async def tender_intel_refresh(tid: int, user=Depends(editor_user)):
    conn = db.connect()
    try:
        t = _tender_for(conn, tid, user["id"])
        proxy = autosearch.global_cfg(conn).get("proxy") or ""
        res = await intel.refresh_for_tender(conn, t, proxy=proxy, force=True)
        res["intel"] = intel.analyze(conn, user["id"], t)
        return res
    finally:
        conn.close()


@app.post("/api/tenders/{tid}/result")
def tender_result(tid: int, payload: dict, user=Depends(editor_user)):
    """Итог закупки: победитель и цена — пополняет собственную статистику клиента."""
    conn = db.connect()
    try:
        t = _tender_for(conn, tid, user["id"])
        intel.record_result(conn, user["id"], t, payload or {})
        our = (payload or {}).get("our_result")
        if our in ("won", "lost"):
            conn.execute("UPDATE tenders SET stage=? WHERE id=?", (our, tid))
            conn.commit()
        return {"ok": True, "intel": intel.analyze(conn, user["id"], t)}
    finally:
        conn.close()


@app.post("/api/history/upload")
async def history_upload(file: UploadFile = File(...), user=Depends(editor_user)):
    """CSV-выгрузка контрактов: заказчик, поставщик, НМЦК, цена контракта, участники, дата, предмет."""
    blob = await file.read()
    if len(blob) > 30 * 1024 * 1024:
        raise HTTPException(400, "Файл больше 30 МБ")
    try:
        text = blob.decode("utf-8")
    except UnicodeDecodeError:
        text = blob.decode("cp1251", "ignore")
    rows = intel.parse_history_csv(text)
    if not rows:
        raise HTTPException(400, "Не нашёл строк. Нужен CSV с колонками: заказчик, поставщик, НМЦК, цена контракта")
    conn = db.connect()
    try:
        added = intel.add_rows(conn, rows, user["id"], "upload")
    finally:
        conn.close()
    return {"ok": True, "rows": len(rows), "added": added}


class PatchIn(BaseModel):
    stage: Optional[str] = None
    note: Optional[str] = None


@app.patch("/api/tenders/{tid}")
def patch_tender(tid: int, data: PatchIn, user=Depends(editor_user)):
    conn = db.connect()
    try:
        row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?", (tid, user["id"])).fetchone()
        if not row:
            raise HTTPException(404, "Не найдено")
        if data.stage:
            names = {s["id"]: s["name"] for s in STAGES}
            if data.stage not in names:
                raise HTTPException(400, "Неизвестный этап")
            conn.execute("UPDATE tenders SET stage=? WHERE id=? AND user_id=?", (data.stage, tid, user["id"]))
            db.add_event(conn, tid, "stage", f"Этап изменён: {names[data.stage]}")
        if data.note is not None:
            conn.execute("UPDATE tenders SET note=? WHERE id=? AND user_id=?", (data.note, tid, user["id"]))
            db.add_event(conn, tid, "note", "Заметка обновлена")
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


class MarginIn(BaseModel):
    overrides: dict = {}


@app.post("/api/tenders/{tid}/margin")
def recalc_margin(tid: int, data: MarginIn, user=Depends(editor_user)):
    conn = db.connect()
    try:
        row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?", (tid, user["id"])).fetchone()
        if not row:
            raise HTTPException(404, "Не найдено")
        company = db.get_company(conn, user["id"])
        t = dict(row)
        return {"margin": scoring.compute_margin(company, t, data.overrides or {})}
    finally:
        conn.close()


# ---------------- ИИ-анализ ----------------
class AnalyzeIn(BaseModel):
    question: Optional[str] = None
    force_llm: bool = True


@app.post("/api/tenders/{tid}/analyze")
async def analyze_tender(tid: int, data: AnalyzeIn = AnalyzeIn(), user=Depends(editor_user)):
    _conn = db.connect()
    try:
        _ok, _msg = billing.consume_analysis(_conn, user["id"])
    finally:
        _conn.close()
    if not _ok:
        raise HTTPException(402, _msg)
    conn = db.connect()
    try:
        row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?", (tid, user["id"])).fetchone()
        if not row:
            raise HTTPException(404, "Не найдено")
        company = db.get_company(conn, user["id"])
        cfg_masked = db.get_ai_settings(conn, uid=user["id"])
        cfg = db.get_ai_settings(conn, mask=False, uid=user["id"])
    finally:
        conn.close()

    t = dict(row)
    match = scoring.compute_match(company, t)
    margin = scoring.compute_margin(company, t)

    analysis = None
    warning = None
    if data.force_llm and cfg_masked.get("api_key_set"):
        preset = db.PROVIDER_PRESETS.get(cfg.get("provider", ""), {})
        cfg["kind"] = preset.get("kind", "openai")
        try:
            user_prompt = ai.build_prompt(company, t, match, margin, data.question)
            raw = await ai.call_llm(cfg, ai.SYSTEM_PROMPT, user_prompt)
            parsed = ai._extract_json(raw)
            if parsed:
                analysis = ai.normalize_analysis(parsed, company, t, match, margin)
            else:
                analysis = ai.heuristic_analysis(company, t, match, margin)
                warning = "LLM вернул не-JSON, применён встроенный расчёт"
        except Exception as e:
            analysis = ai.heuristic_analysis(company, t, match, margin)
            warning = f"Ошибка LLM: {e}"
    else:
        analysis = ai.heuristic_analysis(company, t, match, margin)
        if data.force_llm:
            warning = "API-ключ ИИ не задан — использован встроенный расчёт. Добавьте ключ в «Настройки ИИ»."

    analysis["computed_margin"] = margin
    analysis["computed_match"] = match["score"]
    analysis["analyzed_at"] = db.now_iso()
    if data.question:
        analysis["question"] = data.question

    conn = db.connect()
    try:
        conn.execute(
            "UPDATE tenders SET analysis=?, analysis_source=?, analyzed_at=? WHERE id=? AND user_id=?",
            (json.dumps(analysis, ensure_ascii=False), analysis.get("source", "heuristic"), db.now_iso(), tid,
             user["id"]),
        )
        conn.commit()
        db.add_event(conn, tid, "ai",
                     f"ИИ-анализ: { {'go':'идём','consider':'спорно','no_go':'не идём'}.get(analysis['verdict'], analysis['verdict']) } "
                     f"({analysis.get('source')})")
    finally:
        conn.close()

    return {"analysis": analysis, "match": match, "margin": margin, "warning": warning}


# ---------------- парсер закупок (вставка текста / ссылка / файл) ----------------
def _extract_text_from_docx(blob: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        xml = z.read("word/document.xml").decode("utf-8", "ignore")
    xml = xml.replace("</w:p>", "\n")
    return re.sub(r"<[^>]+>", "", xml)


def _extract_text_from_pdf(blob: bytes) -> str:
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(blob))
    return "\n".join((p.extract_text() or "") for p in reader.pages[:40])


def guess_fields(text: str, company: dict):
    t = text or ""
    low = t.lower()
    out = {}

    money = re.findall(r"(\d[\d\s.,]{4,})\s*(?:руб|₽|российских рублей)", low)
    if money:
        raw = re.sub(r"[^\d.,]", "", money[0]).replace(",", ".")
        try:
            out["sum"] = float(raw)
        except Exception:
            pass
    if "sum" not in out:
        nmck = re.search(r"(?:нмцк|начальная \(максимальная\) цена|цена контракта)[^\d]{0,40}([\d\s]{6,})", low)
        if nmck:
            try:
                out["sum"] = float(re.sub(r"\s", "", nmck.group(1)))
            except Exception:
                pass

    num = re.search(r"\b(\d{19})\b", t)
    if num:
        out["ext_id"] = num.group(1)

    okpd = re.search(r"(?:окпд2?|окпд)\D{0,10}(\d{2}\.\d{2}(?:\.\d{1,3})?)", low)
    if okpd:
        out["okpd"] = okpd.group(1)

    region = next((r for r in REGIONS if r.lower() in low), "")
    if region:
        out["region"] = region
    else:
        out["region"] = company.get("region") or "Москва"

    law = "44-ФЗ" if "44-фз" in low else ("223-ФЗ" if "223-фз" in low else "коммерч.")
    out["law"] = law

    platform = ""
    for pid, p in PLATFORM_BY_ID.items():
        if p["name"].split(" (")[0].lower() in low or (p.get("short") or "").lower() in low:
            platform = pid
            break
    out["platform"] = platform or "eis"

    days = re.search(r"(?:срок поставки|поставка)[^\d]{0,40}(\d{1,3})\s*(?:календарн\w* |рабоч\w* )?дн", low)
    out["delivery_days"] = int(days.group(1)) if days else 45

    deadline = re.search(r"(\d{2})[.\-/](\d{2})[.\-/](\d{4})", t)
    if deadline:
        d, m, y = deadline.groups()
        out["deadline"] = f"{y}-{m}-{d}T10:00"

    # категория — по ключевым словам
    best, best_hits = None, 0
    for cat in CATEGORIES:
        hits = sum(1 for k in cat["keywords"] if k in low)
        if hits > best_hits:
            best, best_hits = cat["id"], hits
    out["category"] = best or (company.get("categories") or ["valves"])[0]

    # требования — строки с маркерами
    reqs = []
    chunks = re.split(r"[\n;•]|\.\s+(?=[А-ЯЁA-Z«])", t)
    for line in chunks:
        s = line.strip(" \t•-—")
        if len(s) < 12 or len(s) > 300:
            continue
        sl = s.lower()
        typ = None
        if any(k in sl for k in ("сертификат", "декларац", "допуск", "сро", "исо", "гост", "тр тс", "лиценз")):
            typ = "certificate"
        elif any(k in sl for k in ("опыт", "реестр", "аналогичн")):
            typ = "experience"
        elif any(k in sl for k in ("срок", "дней", "дн.")):
            typ = "timing"
        elif any(k in sl for k in ("обеспечен", "аванс", "оплат", "отсрочк")):
            typ = "finance"
        elif any(k in sl for k in ("постав", "изготов", "товар", "издели")):
            typ = "product"
        if typ:
            reqs.append({"type": typ, "text": s[:240]})
        if len(reqs) >= 14:
            break
    out["requirements"] = reqs

    # наименование
    lines = [l.strip() for l in t.splitlines() if len(l.strip()) > 18]
    title = ""
    m = re.search(r"((?:Поставка|Закупка|Изготовление|Оказание услуг|Выполнение работ|Приобретение)[^.;\n]{12,180})", t, re.I)
    if m:
        title = m.group(1)
    if not title:
        m = re.search(r"(?:наименование|предмет(?: договора| контракта)?|объект закупки)[:\s\-]+([^\n.;]{15,190})", t, re.I)
        if m:
            title = m.group(1)
    if not title:
        title = re.split(r"(?<=[.!?])\s", lines[0])[0] if lines else t.strip()[:120]
    out["title"] = re.sub(r"\s{2,}", " ", title).strip()[:180] or "Закупка, добавленная вручную"
    out["description"] = t[:400]
    out["customer"] = ""
    cust = re.search(r"(?:заказчик|организатор)[:\s]+([А-ЯA-Z«\"][^\n]{3,90})", t)
    if cust:
        out["customer"] = cust.group(1).strip()
    out["tz_text"] = t[:20000]
    return out


class ParseIn(BaseModel):
    text: str = ""
    url: str = ""


@app.post("/api/tenders/parse")
async def parse_tender(data: ParseIn, user=Depends(editor_user)):
    _conn = db.connect()
    try:
        _ok, _msg = billing.consume_analysis(_conn, user["id"])
    finally:
        _conn.close()
    if not _ok:
        raise HTTPException(402, _msg)
    text = data.text or ""
    note = None
    if data.url:
        try:
            async with httpx.AsyncClient(timeout=20, follow_redirects=True,
                                         headers={"User-Agent": "Mozilla/5.0 (compatible; TenderPilot/1.0)"}) as cl:
                r = await cl.get(data.url)
            html = r.text
            cleaned = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", html, flags=re.I)
            cleaned = re.sub(r"<[^>]+>", "\n", cleaned)
            cleaned = re.sub(r"\n{2,}", "\n", cleaned)
            cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
            text = (text + "\n" + cleaned)[:40000]
            note = "Текст загружен по ссылке" if len(cleaned) > 200 else "По ссылке получено мало текста — добавьте ТЗ вручную"
        except Exception as e:
            note = f"Не удалось открыть ссылку ({e}). Вставьте текст закупки вручную."

    if len(text.strip()) < 40:
        raise HTTPException(400, "Слишком мало текста для распознавания (минимум ~40 символов)")

    conn = db.connect()
    try:
        company = db.get_company(conn, user["id"])
        f = guess_fields(text, company)
        cur = conn.execute(
            """INSERT INTO tenders (user_id, ext_id, platform, law, category, title, customer, customer_inn,
               region, okpd, qty, unit, sum, published, deadline, delivery_days, payment_terms,
               bid_security_pct, contract_security_pct, penalty, description, tz_text, requirements, files,
               source_url, ingested, stage, manual, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                user["id"], f.get("ext_id") or f"MANUAL-{int(datetime.now().timestamp())}",
                f["platform"], f["law"], f["category"], f["title"], f.get("customer") or "Не определён",
                "", f["region"], f.get("okpd") or "", 1, "компл", f.get("sum") or 0,
                datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                f.get("deadline") or (datetime.now(timezone.utc).strftime("%Y-%m-%dT10:00")),
                f["delivery_days"], "", 0, 0, "", f.get("description") or "",
                f["tz_text"], json.dumps(f["requirements"], ensure_ascii=False), "[]", data.url or "",
                0, "new", 1, db.now_iso(),
            ),
        )
        tid = cur.lastrowid
        conn.commit()
        db.add_event(conn, tid, "parse", "Закупка добавлена вручную и распознана парсером")
        row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?", (tid, user["id"])).fetchone()
        tender = row_to_tender(conn, row, company)
    finally:
        conn.close()
    return {"tender": tender, "note": note, "recognized": {k: f.get(k) for k in ("title", "sum", "law", "platform", "region", "okpd", "deadline", "delivery_days", "category")}}


@app.post("/api/tenders/parse-file")
async def parse_file(file: UploadFile = File(...), user=Depends(editor_user)):
    blob = await file.read()
    name = (file.filename or "").lower()
    try:
        if name.endswith(".docx"):
            text = _extract_text_from_docx(blob)
        elif name.endswith(".pdf"):
            text = _extract_text_from_pdf(blob)
        else:
            text = blob.decode("utf-8", "ignore")
    except Exception as e:
        raise HTTPException(400, f"Не удалось прочитать файл: {e}")
    if len(text.strip()) < 40:
        raise HTTPException(400, "В файле не найдено текста (возможно, скан без OCR)")
    return await parse_tender(ParseIn(text=text[:40000], url=""), user)


# ---------------- мониторинг площадок ----------------
@app.post("/api/sync")
def sync_platforms(user=Depends(editor_user), payload: dict = None):
    platforms = (payload or {}).get("platforms") or []
    conn = db.connect()
    try:
        rows = conn.execute("SELECT * FROM tenders WHERE user_id=? AND ingested=0", (user["id"],)).fetchall()
        found = []
        for r in rows:
            if platforms and r["platform"] not in platforms:
                continue
            conn.execute("UPDATE tenders SET ingested=1 WHERE id=? AND user_id=?", (r["id"], user["id"]))
            db.add_event(conn, r["id"], "found",
                         f"Закупка найдена на площадке {PLATFORM_BY_ID.get(r['platform'], {}).get('name', r['platform'])}")
            found.append({"id": r["id"], "title": r["title"], "platform": r["platform"], "sum": r["sum"]})
        conn.commit()
        conn.execute("INSERT INTO sync_log (created_at, text) VALUES (?,?)",
                     (db.now_iso(), f"Сканирование площадок: найдено {len(found)} новых закупок"))
        conn.commit()
    finally:
        conn.close()
    return {"found": found, "count": len(found)}


@app.get("/api/activity")
def activity(user=Depends(current_user), limit: int = 30):
    conn = db.connect()
    try:
        rows = conn.execute(
            """SELECT e.*, t.title FROM events e JOIN tenders t ON t.id=e.tender_id
               WHERE t.user_id=? ORDER BY e.id DESC LIMIT ?""", (user["id"], limit)).fetchall()
        sync = conn.execute("SELECT * FROM sync_log ORDER BY id DESC LIMIT 5").fetchall()
    finally:
        conn.close()
    return {"events": [dict(r) for r in rows], "sync": [dict(r) for r in sync]}


@app.get("/api/stats")
def stats(user=Depends(current_user)):
    conn = db.connect()
    try:
        company = db.get_company(conn, user["id"])
        rows = conn.execute("SELECT * FROM tenders WHERE user_id=?", (user["id"],)).fetchall()
        items = [row_to_tender(conn, r, company) for r in rows]
    finally:
        conn.close()

    def sm(lst, f):
        return sum(f(x) or 0 for x in lst)

    analyzed = [t for t in items if t["analysis"]]
    go = [t for t in items if (t["analysis"] or {}).get("verdict") == "go"]
    consider = [t for t in items if (t["analysis"] or {}).get("verdict") == "consider"]
    no_go = [t for t in items if (t["analysis"] or {}).get("verdict") == "no_go"]
    pipeline = [t for t in items if t["stage"] in ("go", "bid", "review")]
    won = [t for t in items if t["stage"] == "won"]
    bid = [t for t in items if t["stage"] in ("won", "lost", "bid")]

    by_platform = {}
    for t in items:
        by_platform.setdefault(t["platform_short"], {"count": 0, "sum": 0, "go": 0})
        by_platform[t["platform_short"]]["count"] += 1
        by_platform[t["platform_short"]]["sum"] += t["sum"] or 0
        if (t["analysis"] or {}).get("verdict") == "go":
            by_platform[t["platform_short"]]["go"] += 1

    return {
        "totals": {
            "tenders": len(items),
            "analyzed": len(analyzed),
            "go": len(go),
            "consider": len(consider),
            "no_go": len(no_go),
            "sum_total": sm(items, lambda t: t["sum"]),
            "sum_go": sm(go, lambda t: t["sum"]),
            "avg_margin_go": round(sm(go, lambda t: t["margin"]["margin_pct"]) / len(go), 1) if go else 0,
            "pipeline_sum": sm(pipeline, lambda t: t["sum"]),
            "won_sum": sm(won, lambda t: t["sum"]),
            "win_rate": round(len(won) / len(bid) * 100) if bid else 0,
        },
        "by_platform": by_platform,
        "top": sorted(go, key=lambda t: -(t["match"]["score"] + t["margin"]["margin_pct"]))[:5],
        "deadline_soon": sorted([t for t in items if 0 <= t["days_left"] <= 7], key=lambda t: t["days_left"])[:6],
    }



# ---------------- панель администратора ----------------
class UserPatch(BaseModel):
    name: Optional[str] = None
    role: Optional[str] = None
    status: Optional[str] = None
    company_name: Optional[str] = None
    email: Optional[str] = None
    password: Optional[str] = None


class AdminUserIn(BaseModel):
    email: str
    password: str
    name: str = ""
    role: str = "manager"
    status: str = "active"
    company_name: str = ""


@app.get("/api/admin/overview")
def admin_overview(user=Depends(admin_user)):
    conn = db.connect()
    try:
        users = db.users_overview(conn)
        tenders = conn.execute("SELECT COUNT(*) c FROM tenders").fetchone()["c"]
        analyzed = conn.execute("SELECT COUNT(*) c FROM tenders WHERE analysis IS NOT NULL").fetchone()["c"]
        events = conn.execute("SELECT COUNT(*) c FROM events").fetchone()["c"]
        logs = conn.execute("SELECT COUNT(*) c FROM ingest_log").fetchone()["c"]
        reg = db.registration_settings(conn)
        recent = [dict(r) for r in conn.execute(
            "SELECT * FROM ingest_log ORDER BY id DESC LIMIT 12").fetchall()]
    finally:
        conn.close()
    plans_by_user = {}
    try:
        conn2 = db.connect()
        try:
            for r in conn2.execute("SELECT id, plan FROM users").fetchall():
                plans_by_user[r["id"]] = {"plan": r["plan"] or "trial"}
        finally:
            conn2.close()
    except Exception:
        plans_by_user = {}
    try:
        conn3 = db.connect()
        try:
            reqs = db.get_setting(conn3, "billing", 0, default={}) or {}
        finally:
            conn3.close()
    except Exception:
        reqs = {}
    return {
        "users": users,
        "billing": reqs,
        "plans_by_user": plans_by_user,
        "registration": reg,
        "roles": db.ROLES,
        "statuses": db.STATUSES,
        "totals": {
            "users": len(users),
            "pending": sum(1 for u in users if u["status"] == "pending"),
            "active": sum(1 for u in users if u["status"] == "active"),
            "blocked": sum(1 for u in users if u["status"] == "blocked"),
            "tenders": tenders,
            "analyzed": analyzed,
            "events": events,
            "logs": logs,
        },
        "leads": _leads_counts(),
        "recent_logs": recent,
    }


@app.post("/api/admin/users")
def admin_create_user(data: AdminUserIn, user=Depends(admin_user)):
    if data.role not in db.ROLES:
        raise HTTPException(400, "Неизвестная роль")
    if len(data.password or "") < 6:
        raise HTTPException(400, "Пароль должен быть не короче 6 символов")
    conn = db.connect()
    try:
        if db.user_by_email(conn, data.email):
            raise HTTPException(409, "Пользователь с таким e-mail уже есть")
        u = db.create_user(conn, data.email, data.password, data.name or data.email,
                           role=data.role, status=data.status, company_name=data.company_name)
        # новый клиент начинает с пустого профиля: мастер настройки откроется при первом входе
        seed_company = json.loads(json.dumps(db.DEFAULT_COMPANY, ensure_ascii=False))
        if data.company_name:
            seed_company["name"] = data.company_name
        conn.execute("INSERT OR REPLACE INTO company (user_id, data) VALUES (?,?)",
                     (u["id"], json.dumps(seed_company, ensure_ascii=False)))
        conn.commit()
        return {"ok": True, "user": {k: u[k] for k in ("id", "email", "name", "role", "status")}}
    finally:
        conn.close()


@app.patch("/api/admin/users/{uid}")
def admin_patch_user(uid: int, data: UserPatch, user=Depends(admin_user)):
    if uid == user["id"] and data.status and data.status != "active":
        raise HTTPException(400, "Нельзя заблокировать самого себя")
    conn = db.connect()
    try:
        target = db.user_by_id(conn, uid)
        if not target:
            raise HTTPException(404, "Пользователь не найден")
        patch = {k: v for k, v in data.model_dump().items() if v is not None}
        if patch.get("role") and patch["role"] not in db.ROLES:
            raise HTTPException(400, "Неизвестная роль")
        if patch.get("status") and patch["status"] not in db.STATUSES:
            raise HTTPException(400, "Неизвестный статус")
        if patch.get("email"):
            patch["email"] = patch["email"].strip().lower()
            other = db.user_by_email(conn, patch["email"])
            if other and other["id"] != uid:
                raise HTTPException(409, "Этот e-mail занят другим пользователем")
        updated = db.update_user(conn, uid, patch)
        if patch.get("status") == "blocked":
            conn.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
            conn.commit()
        return {"ok": True, "user": {k: updated[k] for k in
                                     ("id", "email", "name", "role", "status", "company_name")}}
    finally:
        conn.close()


@app.delete("/api/admin/users/{uid}")
def admin_delete_user(uid: int, user=Depends(admin_user)):
    if uid == user["id"]:
        raise HTTPException(400, "Нельзя удалить свою учётную запись")
    conn = db.connect()
    try:
        if not db.user_by_id(conn, uid):
            raise HTTPException(404, "Пользователь не найден")
        db.delete_user(conn, uid)
        return {"ok": True}
    finally:
        conn.close()


class AdminRegistration(BaseModel):
    open: Optional[bool] = None
    require_approval: Optional[bool] = None
    default_role: Optional[str] = None


@app.put("/api/admin/registration")
def admin_registration(data: AdminRegistration, user=Depends(admin_user)):
    conn = db.connect()
    try:
        cfg = db.set_registration_settings(conn, {k: v for k, v in data.model_dump().items() if v is not None})
        return {"ok": True, "registration": cfg}
    finally:
        conn.close()


class PasswordIn(BaseModel):
    old_password: str
    new_password: str


@app.post("/api/me/password")
def change_password(data: PasswordIn, user=Depends(current_user)):
    if len(data.new_password or "") < 6:
        raise HTTPException(400, "Новый пароль должен быть не короче 6 символов")
    conn = db.connect()
    try:
        row = db.user_by_id(conn, user["id"])
        if row["pass_hash"] != db.hash_pass(data.old_password):
            raise HTTPException(400, "Старый пароль неверен")
        db.update_user(conn, user["id"], {"password": data.new_password})
        return {"ok": True}
    finally:
        conn.close()




# ---------------- тарифы и оплата ----------------
@app.get("/api/plans")
def plans_public():
    """Публично: тарифы для страницы продаж и экрана оплаты."""
    conn = db.connect()
    try:
        pay_cfg = billing.provider_config(conn)
    finally:
        conn.close()
    conn2 = db.connect()
    try:
        reqs = db.get_setting(conn2, "billing", 0, default={}) or {}
    except Exception:
        reqs = {}
    finally:
        conn2.close()
    contact = {
        "email": reqs.get("contact_email") or "",
        "phone": reqs.get("contact_phone") or "",
        "telegram": reqs.get("contact_telegram") or "",
        "company": reqs.get("company_name") or "",
    }
    return {
        "plans": list(billing.PLANS.values()),
        "payment": {"invoice": True, "card": pay_cfg["enabled"] and not pay_cfg["test_mode"], "provider": pay_cfg["provider"]},
        "contact": contact,
    }


@app.get("/api/billing")
def billing_get(user=Depends(current_user)):
    conn = db.connect()
    try:
        info = billing.get_billing(conn, user["id"])
        cfg = billing.provider_config(conn)
        info["test_mode"] = cfg["test_mode"] and user.get("role") == "owner"
        info["online_enabled"] = cfg["enabled"] and (not cfg["test_mode"] or user.get("role") == "owner")
        return info
    finally:
        conn.close()


class InvoiceIn(BaseModel):
    plan: str
    period: str = "month"
    note: str = ""


@app.post("/api/billing/invoice")
def billing_invoice(data: InvoiceIn, user=Depends(current_user)):
    """Выставляет счёт на оплату и возвращает готовый текст для печати/отправки."""
    conn = db.connect()
    try:
        try:
            payment = billing.create_payment(conn, user["id"], data.plan, data.period, "invoice", data.note)
        except ValueError as e:
            raise HTTPException(400, str(e))
        company = db.get_company(conn, user["id"])
        invoice = billing.invoice_text(conn, payment, user, company)
        return {"ok": True, "payment": payment, "invoice": invoice}
    finally:
        conn.close()


@app.post("/api/billing/pay")
def billing_pay(data: InvoiceIn, user=Depends(current_user)):
    conn = db.connect()
    try:
        cfg = billing.provider_config(conn)
        if not cfg["enabled"]:
            return {"ok": False, "mode": "invoice", "message": "ЮKassa ещё не подключена. Выставьте счёт."}
        if cfg["test_mode"] and user.get("role") != "owner":
            raise HTTPException(403, "Тестирование доступно только администратору")
        try:
            result = billing.create_online_payment(conn, user["id"], data.plan, data.period)
        except ValueError as e:
            raise HTTPException(400, str(e))
        except (httpx.HTTPError, KeyError) as e:
            raise HTTPException(502, "Не удалось создать платёж в ЮKassa. Проверьте состояние платежа перед повторной оплатой.") from e
        return {"ok": True, **result}
    finally:
        conn.close()


@app.post("/api/billing/payments/{payment_id}/check")
def billing_check(payment_id: int, user=Depends(current_user)):
    conn = db.connect()
    try:
        row = conn.execute("SELECT provider_id FROM payments WHERE id=? AND user_id=? AND method='card'", (payment_id, user["id"])).fetchone()
        if not row or not row["provider_id"]:
            raise HTTPException(404, "Платёж не найден или ещё не подтверждён провайдером")
        try:
            payment = billing.reconcile_payment(conn, row["provider_id"], user["id"])
            return {"status": payment["status"], "test_mode": bool(payment["test_mode"])}
        except (httpx.HTTPError, ValueError) as e:
            raise HTTPException(502, "Не удалось проверить платёж в ЮKassa") from e
    finally:
        conn.close()


@app.post("/api/billing/yookassa/webhook")
async def yookassa_webhook(request: Request):
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise ValueError("Некорректное уведомление")
        if payload.get("event") not in ("payment.succeeded", "payment.canceled"):
            return {"ok": True}
        provider_id = payload["object"]["id"]
        conn = db.connect()
        try:
            billing.reconcile_payment(conn, provider_id)
        finally:
            conn.close()
    except (KeyError, TypeError, ValueError):
        raise HTTPException(400, "Некорректное уведомление")
    except httpx.HTTPError:
        raise HTTPException(502, "Не удалось проверить платёж")
    return {"ok": True}


class BillingSettings(BaseModel):
    provider: Optional[str] = None
    shop_id: Optional[str] = None
    secret_key: Optional[str] = None
    company_name: Optional[str] = None
    inn: Optional[str] = None
    public_name: Optional[str] = None
    public_inn: Optional[str] = None
    kpp: Optional[str] = None
    address: Optional[str] = None
    account: Optional[str] = None
    bank: Optional[str] = None
    bik: Optional[str] = None
    corr_account: Optional[str] = None
    contact_email: Optional[str] = None
    contact_phone: Optional[str] = None
    contact_telegram: Optional[str] = None


@app.get("/api/admin/billing")
def admin_billing_get(user=Depends(admin_user)):
    conn = db.connect()
    try:
        rows = conn.execute(
            """SELECT p.*, u.email, u.name FROM payments p JOIN users u ON u.id=p.user_id
               ORDER BY p.id DESC LIMIT 100""").fetchall()
        cfg = db.get_setting(conn, "billing", 0, default={}) or {}
        pays = billing.provider_config(conn)
        return {"payments": [dict(r) for r in rows], "billing": cfg,
                "payments_cfg": {k: pays[k] for k in ("provider", "enabled", "shop_id")}}
    finally:
        conn.close()


@app.put("/api/admin/billing")
def admin_billing_put(data: BillingSettings, user=Depends(admin_user)):
    conn = db.connect()
    try:
        cur = db.get_setting(conn, "billing", 0, default={}) or {}
        if data.public_inn is not None:
            data.public_inn = data.public_inn.strip()
            if data.public_inn and not re.fullmatch(r"[0-9]{10}|[0-9]{12}", data.public_inn):
                raise HTTPException(400, "ИНН должен содержать 10 или 12 цифр")
        if data.public_name is not None:
            data.public_name = data.public_name.strip()
            if len(data.public_name) > 200:
                raise HTTPException(400, "Имя слишком длинное")
        for k, v in data.model_dump().items():
            if v is not None:
                cur[k] = v
        db.set_setting(conn, "billing", cur, 0)
        return {"ok": True, "billing": cur}
    finally:
        conn.close()


@app.post("/api/admin/payments/{pid}/paid")
def admin_mark_paid(pid: int, user=Depends(admin_user)):
    conn = db.connect()
    try:
        try:
            p = billing.mark_paid(conn, pid)
        except ValueError as e:
            raise HTTPException(404, str(e))
        return {"ok": True, "payment": p}
    finally:
        conn.close()


class PlanIn(BaseModel):
    plan: str
    period: str = "month"
    days: Optional[int] = None


@app.patch("/api/admin/users/{uid}/plan")
def admin_set_plan(uid: int, data: PlanIn, user=Depends(admin_user)):
    conn = db.connect()
    try:
        if not db.user_by_id(conn, uid):
            raise HTTPException(404, "Пользователь не найден")
        try:
            info = billing.set_plan(conn, uid, data.plan, data.period, data.days)
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"ok": True, "billing": info}
    finally:
        conn.close()


# ---------------- проверка допуска (чек-лист перед подачей) ----------------
class DopuskIn(BaseModel):
    tender_id: Optional[int] = None
    text: Optional[str] = None
    discount_pct: Optional[float] = None
    sum: Optional[float] = None
    delivery_days: Optional[int] = None


@app.post("/api/dopusk")
def dopusk_check(data: DopuskIn, user=Depends(current_user)):
    conn = db.connect()
    try:
        company = db.get_company(conn, user["id"])
        tender = {}
        if data.tender_id:
            row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?",
                               (data.tender_id, user["id"])).fetchone()
            if not row:
                raise HTTPException(404, "Закупка не найдена")
            tender = dict(row)
    finally:
        conn.close()
    if data.text:
        tender["tz_text"] = data.text
    if data.sum:
        tender["sum"] = data.sum
    if data.delivery_days:
        tender["delivery_days"] = data.delivery_days
    if not tender:
        raise HTTPException(400, "Нужен текст ТЗ или закупка из ленты")
    result = dopusk_mod.check(tender, company, data.discount_pct, text=data.text or None)
    result["title"] = tender.get("title") or "Проверка по тексту ТЗ"
    return result


@app.get("/api/tenders/{tid}/dopusk")
def dopusk_for_tender(tid: int, discount: Optional[float] = None, user=Depends(current_user)):
    conn = db.connect()
    try:
        row = conn.execute("SELECT * FROM tenders WHERE id=? AND user_id=?", (tid, user["id"])).fetchone()
        if not row:
            raise HTTPException(404, "Закупка не найдена")
        company = db.get_company(conn, user["id"])
    finally:
        conn.close()
    result = dopusk_mod.check(dict(row), company, discount)
    result["title"] = row["title"]
    return result


# ---------------- заявки с публичной страницы ----------------
class LeadIn(BaseModel):
    name: str = ""
    company: str = ""
    contact: str = ""
    comment: str = ""
    plan: str = ""
    source: str = "landing"


_LEAD_HITS = {}


def _leads_counts():
    conn = db.connect()
    try:
        return leads_mod.counts(conn)
    except Exception:
        return {"new": 0, "total": 0}
    finally:
        conn.close()


def _lead_rate_ok(ip):
    now = datetime.now(timezone.utc).timestamp()
    hits = [t for t in _LEAD_HITS.get(ip, []) if now - t < 3600]
    if len(hits) >= 5:
        _LEAD_HITS[ip] = hits
        return False
    hits.append(now)
    _LEAD_HITS[ip] = hits
    if len(_LEAD_HITS) > 5000:
        _LEAD_HITS.clear()
    return True


@app.post("/api/lead")
def lead_create(data: LeadIn, request: Request):
    contact = leads_mod.clean(data.contact, 160)
    name = leads_mod.clean(data.name, 120)
    if len(contact) < 5:
        raise HTTPException(400, "Укажите телефон, почту или Telegram — иначе не сможем ответить")
    if len(name) < 2:
        raise HTTPException(400, "Укажите, как к вам обращаться")
    ip = (request.client.host if request.client else "") or ""
    if not _lead_rate_ok(ip):
        raise HTTPException(429, "Слишком много заявок с одного адреса. Напишите нам напрямую.")
    if leads_mod.looks_like_spam(name, contact, data.comment):
        raise HTTPException(400, "Проверьте контакт: похоже, он указан с ошибкой")
    conn = db.connect()
    try:
        lid = leads_mod.create(conn, name, data.company, contact, data.comment,
                               data.plan, data.source, ip)
    finally:
        conn.close()
    return {"ok": True, "id": lid, "message": "Заявка принята. Ответим в рабочее время."}


class ExpressIn(BaseModel):
    text: str = ""
    sum: Optional[float] = None
    discount_pct: Optional[float] = 0


_DOP_HITS = {}


@app.post("/api/dopusk/express")
def dopusk_express(data: ExpressIn, request: Request):
    """Публичная экспресс-проверка: гость вставляет ТЗ и видит формальные риски.

    Отдаём сокращённый результат: счётчики и главные пункты без персональных
    рекомендаций — чтобы ценность была видна, но полный разбор оставался в кабинете.
    """
    text = (data.text or "").strip()
    if len(text) < 120:
        raise HTTPException(400, "Вставьте хотя бы абзац из ТЗ — 120 знаков и больше")
    ip = (request.client.host if request.client else "") or ""
    now = datetime.now(timezone.utc).timestamp()
    hits = [t for t in _DOP_HITS.get(ip, []) if now - t < 3600]
    if len(hits) >= 10:
        raise HTTPException(429, "Проверок с одного адреса слишком много. Зарегистрируйтесь — там лимит выше.")
    hits.append(now)
    _DOP_HITS[ip] = hits
    if len(_DOP_HITS) > 5000:
        _DOP_HITS.clear()
    tender = {"tz_text": text[:20000], "sum": data.sum or 0,
              "delivery_days": None, "title": "Проверка по вашему ТЗ"}
    result = dopusk_mod.check(tender, {}, data.discount_pct, text=text[:20000])
    top = [i for i in result["items"] if i["status"] in ("fail", "warn")][:3]
    return {
        "verdict": result["verdict"], "score": result["score"], "counts": result["counts"],
        "summary": result["summary"],
        "top": [{k: i[k] for k in ("title", "what", "why", "norm", "fix", "status")} for i in top],
        "antidumping": result.get("antidumping"),
        "hidden": max(0, result["counts"]["total"] - len(top)),
        "disclaimer": result["disclaimer"],
    }


@app.get("/api/admin/leads")
def admin_leads(user=Depends(admin_user)):
    conn = db.connect()
    try:
        return {"leads": leads_mod.listing(conn), "counts": leads_mod.counts(conn),
                "statuses": leads_mod.STATUSES}
    finally:
        conn.close()


class LeadPatch(BaseModel):
    status: Optional[str] = None
    note: Optional[str] = None


@app.patch("/api/admin/leads/{lid}")
def admin_lead_patch(lid: int, data: LeadPatch, user=Depends(admin_user)):
    conn = db.connect()
    try:
        try:
            leads_mod.set_status(conn, lid, data.status or "new", data.note)
        except ValueError:
            raise HTTPException(400, "Неизвестный статус заявки")
        return {"ok": True, "counts": leads_mod.counts(conn)}
    finally:
        conn.close()


@app.get("/api/admin/leads.csv")
def admin_leads_csv(user=Depends(admin_user)):
    conn = db.connect()
    try:
        body = leads_mod.to_csv(conn)
    finally:
        conn.close()
    return Response(content=body, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="leads.csv"'})


# ---------------- источники данных (реальный сбор) ----------------
@app.get("/api/sources")
def sources_list(user=Depends(current_user)):
    conn = db.connect()
    try:
        return {"sources": ingest.get_sources(conn, user["id"]), "schedule": scheduler.get_schedule(conn, user["id"])}
    finally:
        conn.close()


@app.put("/api/sources")
def sources_put(payload: dict, user=Depends(editor_user)):
    conn = db.connect()
    try:
        items = payload.get("sources")
        if isinstance(items, list):
            ingest.save_sources(conn, items, user["id"])
        if isinstance(payload.get("schedule"), dict):
            scheduler.set_schedule(conn, payload["schedule"], user["id"])
        return {"ok": True, "sources": ingest.get_sources(conn, user["id"]),
                "schedule": scheduler.get_schedule(conn, user["id"])}
    finally:
        conn.close()


class RunSourceIn(BaseModel):
    ids: Optional[list] = None
    analyze: bool = True


@app.post("/api/sources/run")
async def sources_run(data: RunSourceIn = RunSourceIn(), user=Depends(editor_user)):
    conn = db.connect()
    try:
        before = conn.execute("SELECT COUNT(*) c FROM tenders WHERE user_id=?", (user["id"],)).fetchone()["c"]
        results = await ingest.run_all(conn, data.ids, uid=user["id"])
        after = conn.execute("SELECT COUNT(*) c FROM tenders WHERE user_id=?", (user["id"],)).fetchone()["c"]
        analyzed = 0
        if data.analyze and after > before:
            company = db.get_company(conn, user["id"])
            cfg = db.get_ai_settings(conn, uid=user["id"])
            analyzed = ingest.auto_analyze_new(conn, company, cfg, user["id"])
        return {"results": results, "new": after - before, "analyzed": analyzed}
    finally:
        conn.close()


@app.get("/api/logs")
def logs(user=Depends(current_user), limit: int = 60):
    conn = db.connect()
    try:
        rows = conn.execute("SELECT * FROM ingest_log WHERE user_id=? ORDER BY id DESC LIMIT ?",
                            (user["id"], limit)).fetchall()
        inbox_files = []
        if os.path.isdir(ingest.INBOX):
            for f in sorted(os.listdir(ingest.INBOX)):
                fp = os.path.join(ingest.INBOX, f)
                if os.path.isfile(fp):
                    inbox_files.append({"name": f, "size": os.path.getsize(fp)})
    finally:
        conn.close()
    return {"logs": [dict(r) for r in rows], "inbox": inbox_files, "inbox_path": ingest.INBOX}


@app.post("/api/ingest/upload")
async def ingest_upload(file: UploadFile = File(...), user=Depends(editor_user)):
    """Загрузка файла выгрузки: XML ЕИС, CSV/Excel-выгрузка ЭТП, ZIP-архив."""
    ingest.ensure_dirs()
    name = (file.filename or "upload.bin").replace("/", "_").replace("\\", "_")
    blob = await file.read()
    if len(blob) > 60 * 1024 * 1024:
        raise HTTPException(400, "Файл больше 60 МБ — загружайте частями")
    path = os.path.join(ingest.INBOX, name)
    with open(path, "wb") as f:
        f.write(blob)

    low = name.lower()
    items = []
    try:
        if low.endswith(".zip"):
            import zipfile as _zf
            with _zf.ZipFile(path) as z:
                for inner in z.namelist():
                    if inner.lower().endswith((".xml", ".csv")):
                        text = z.read(inner).decode("utf-8", "ignore")
                        items += src_mod.parse_eis_xml(text) if inner.lower().endswith(".xml") else src_mod.parse_csv_rows(text)
        elif low.endswith(".xml"):
            items = src_mod.parse_eis_xml(blob.decode("utf-8", "ignore"))
        elif low.endswith((".csv", ".txt")):
            items = src_mod.parse_csv_rows(blob.decode("utf-8", "ignore"))
        else:
            raise HTTPException(400, "Поддерживаются XML, CSV, TXT и ZIP")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(400, f"Не удалось разобрать файл: {e}")

    conn = db.connect()
    try:
        added = 0
        for t in items:
            if ingest.save_tender(conn, t, user["id"]):
                added += 1
        conn.commit()
        ingest.log(conn, "upload", "ok", f"{name}: распознано {len(items)}, новых {added}", len(items), added,
                   user["id"])
        company = db.get_company(conn, user["id"])
        cfg = db.get_ai_settings(conn, uid=user["id"])
        analyzed = ingest.auto_analyze_new(conn, company, cfg, user["id"]) if added else 0
    finally:
        conn.close()
    return {"file": name, "recognized": len(items), "added": added, "analyzed": analyzed}


@app.post("/api/ingest/scan-inbox")
def scan_inbox(user=Depends(editor_user)):
    conn = db.connect()
    try:
        ingest.ensure_dirs()
        res = src_mod.parse_files_in_inbox(ingest.INBOX, ingest.PROCESSED)
        added = 0
        for t in res["items"]:
            if ingest.save_tender(conn, t, user["id"]):
                added += 1
        conn.commit()
        ingest.log(conn, "inbox", "ok" if not res["errors"] else "warn",
                   f"файлов {len(res['files'])}, распознано {len(res['items'])}, новых {added}"
                   + ("; ошибки: " + "; ".join(res["errors"][:3]) if res["errors"] else ""),
                   len(res["items"]), added, user["id"])
        company = db.get_company(conn, user["id"])
        cfg = db.get_ai_settings(conn, uid=user["id"])
        analyzed = ingest.auto_analyze_new(conn, company, cfg, user["id"]) if added else 0
        return {"files": res["files"], "recognized": len(res["items"]), "added": added,
                "analyzed": analyzed, "errors": res["errors"]}
    finally:
        conn.close()


@app.get("/api/sources/check")
async def sources_check(user=Depends(current_user)):
    """Проверка доступности площадок из текущей сети (важно для российских IP)."""
    import httpx as _httpx
    targets = {
        "ЕИС (zakupki.gov.ru)": "https://zakupki.gov.ru/epz/order/extendedsearch/results.html",
        "Росэлторг": "https://www.roseltorg.ru",
        "B2B-Center": "https://www.b2b-center.ru",
        "ЭТП ГПБ": "https://etpgpb.ru",
        "ТЭК-Торг": "https://tektorg.ru",
        "Росатом": "https://zakupki.rosatom.ru",
        "Сбер А": "https://www.sberbank-ast.ru",
    }
    import asyncio as _asyncio

    async with _httpx.AsyncClient(timeout=_httpx.Timeout(6.0, connect=4.0), follow_redirects=True,
                                  headers={"User-Agent": src_mod.UA}) as client:
        async def probe(name, url):
            try:
                r = await client.get(url)
                return {"name": name, "url": url, "status": r.status_code, "ok": r.status_code < 400}
            except Exception as e:
                return {"name": name, "url": url, "status": None, "ok": False, "error": str(e)[:120]}

        out = list(await _asyncio.gather(*[probe(n, u) for n, u in targets.items()]))
    return {"results": out}


# ---------------- уведомления ----------------
@app.get("/api/notify")
def notify_get(user=Depends(current_user)):
    conn = db.connect()
    try:
        return {"notify": notify.get_notify(conn, uid=user["id"])}
    finally:
        conn.close()


@app.put("/api/notify")
def notify_put(payload: dict, user=Depends(editor_user)):
    conn = db.connect()
    try:
        notify.set_notify(conn, payload or {}, user["id"])
        return {"ok": True, "notify": notify.get_notify(conn, uid=user["id"])}
    finally:
        conn.close()


@app.post("/api/notify/test")
async def notify_test(user=Depends(editor_user)):
    conn = db.connect()
    try:
        cfg = notify.get_notify(conn, mask=False, uid=user["id"])
    finally:
        conn.close()
    text = "🔔 TenderPilot: уведомления настроены. Сюда будут приходить закупки с вердиктом «идём»."
    res = await notify.telegram_send(cfg, text)
    if not res.get("ok") and cfg.get("email", {}).get("enabled"):
        res = notify.email_send(cfg, "TenderPilot: проверка", text)
    return res


# ---------------- статика ----------------
@app.get("/")
def index(request: Request):
    """Гостям — страница продаж, авторизованным — рабочее приложение."""
    token = request.cookies.get("tp_session") or request.headers.get("x-session")
    conn = db.connect()
    try:
        user = db.user_by_session(conn, token) if token else None
    finally:
        conn.close()
    if user and user.get("status") == "active":
        return FileResponse(os.path.join(WEB_DIR, "index.html"))
    return FileResponse(os.path.join(WEB_DIR, "landing.html"))


@app.get("/app")
def app_page():
    return FileResponse(os.path.join(WEB_DIR, "index.html"))


@app.get("/pricing")
def pricing_page():
    return FileResponse(os.path.join(WEB_DIR, "landing.html"))


@app.get("/legal")
@app.get("/offer")
@app.get("/privacy")
@app.get("/terms")
def legal_page():
    conn = db.connect()
    try:
        cfg = db.get_setting(conn, "billing", 0, default={}) or {}
    finally:
        conn.close()
    name = str(cfg.get("public_name") or "").strip()
    inn = str(cfg.get("public_inn") or "").strip()
    fields = []
    if name:
        fields.append("<p>Исполнитель: " + html.escape(name) + "</p>")
    if inn:
        fields.append("<p>ИНН: " + html.escape(inn) + "</p>")
    with open(os.path.join(WEB_DIR, "legal.html"), encoding="utf-8") as f:
        page = f.read()
    return HTMLResponse(page.replace("<!-- PUBLIC_REQUISITES -->", "\n".join(fields)),
                        headers={"Cache-Control": "no-store"})


@app.get("/robots.txt")
def robots_txt():
    body = "User-agent: *\nDisallow: /app\nDisallow: /api/\nAllow: /\nAllow: /legal\n"
    return Response(content=body, media_type="text/plain")


@app.get("/sitemap.xml")
def sitemap_xml():
    body = ('<?xml version="1.0" encoding="UTF-8"?>'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            "<url><loc>/</loc><priority>1.0</priority></url>"
            "<url><loc>/pricing</loc><priority>0.9</priority></url>"
            "<url><loc>/legal</loc><priority>0.3</priority></url>"
            "</urlset>")
    return Response(content=body, media_type="application/xml")


app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")


# ---------------- скачивание проекта (обходит ограничение превью на загрузку файлов) ----------------
PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_DIRS = {"__pycache__", ".git", "node_modules", ".venv", "dist"}


def _project_files():
    out = []
    for root, dirs, files in os.walk(PROJECT_DIR):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for f in files:
            if f.endswith(".pyc") or "-wal" in f or "-shm" in f:
                continue
            if f in ("tenderpilot_single.py", "build_single.py"):
                continue  # не включаем установщик в архив самого проекта
            full = os.path.join(root, f)
            out.append((full, os.path.relpath(full, PROJECT_DIR)))
    return sorted(out, key=lambda x: x[1])


def _build_zip() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for full, rel in _project_files():
            z.write(full, os.path.join("TenderPilot", rel))
    return buf.getvalue()


@app.get("/download/TenderPilot.zip")
def download_zip():
    data = _build_zip()
    return Response(
        content=data,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="TenderPilot.zip"'},
    )


@app.get("/download/tenderpilot.py")
def download_single_file():
    path = os.path.join(PROJECT_DIR, "tenderpilot_single.py")
    if not os.path.isfile(path):
        raise HTTPException(404, "Одностраничный установщик не собран")
    return FileResponse(path, media_type="text/x-python", filename="tenderpilot.py")


PAGE_CSS = """
*{box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif;background:#f4f6f9;
color:#0f172a;margin:0;padding:26px 16px;line-height:1.5}
.wrap{max-width:820px;margin:0 auto}
.card{background:#fff;border:1px solid #e2e8ef;border-radius:16px;padding:24px 26px;margin-bottom:14px;
box-shadow:0 8px 24px -14px rgba(15,23,42,.25)}
h1{margin:0 0 6px;font-size:24px;letter-spacing:-.4px}h2{margin:0 0 8px;font-size:16px}
p{color:#475569;font-size:14px;margin:6px 0}
.badge{display:inline-block;background:#1d4ed8;color:#fff;font-size:11px;font-weight:700;padding:3px 9px;
border-radius:20px;letter-spacing:.03em;vertical-align:middle;margin-left:8px}
.badge.gray{background:#e2e8f5;color:#334155}
.btn{display:inline-block;background:#1d4ed8;color:#fff;text-decoration:none;font-weight:650;padding:13px 22px;
border-radius:11px;margin:10px 8px 4px 0;font-size:15px;border:none;cursor:pointer;font-family:inherit}
.btn.alt{background:#fff;color:#1d4ed8;border:1px solid #c7d6ef}
.btn.sm{padding:8px 14px;font-size:13px;border-radius:9px}
.warn{background:#fff8e8;border:1px solid #f3e2c0;border-radius:12px;padding:14px 16px;font-size:13.5px;color:#7a4b06;margin:10px 0}
.warn b{color:#5b3704}
code{background:#f1f5f9;padding:2px 6px;border-radius:5px;font-size:12.8px;font-family:ui-monospace,Menlo,monospace}
pre{background:#0f172a;color:#e2e8f5;padding:14px;border-radius:11px;overflow:auto;font-size:12.5px;line-height:1.55}
ol,ul{margin:8px 0;padding-left:22px;color:#475569;font-size:13.5px}li{margin:6px 0}
table{width:100%;border-collapse:collapse;font-size:13px;margin-top:8px}
td{padding:7px 4px;border-bottom:1px solid #eef2f6}a{color:#1d4ed8;text-decoration:none}
a:hover{text-decoration:underline}
small{color:#94a3b8;font-size:12px}
textarea{width:100%;height:220px;font-family:ui-monospace,Menlo,monospace;font-size:11px;line-height:1.4;
border:1px solid #e2e8ef;border-radius:11px;padding:10px;background:#fbfcfe;resize:vertical}
.step{display:flex;gap:12px}.num{width:26px;height:26px;flex:0 0 26px;border-radius:50%;background:#eef4ff;
color:#1d4ed8;font-weight:700;display:grid;place-items:center;font-size:13px}
"""


@app.get("/download")
def download_page():
    rows = []
    for full, rel in _project_files():
        if rel.startswith("tenderpilot_single.py") or rel.startswith("build_single.py"):
            continue
        size = os.path.getsize(full)
        rows.append(
            f'<tr><td><a href="/download/raw/{rel}">{rel}</a></td>'
            f'<td style="text-align:right;color:#94a3b8;white-space:nowrap">{size/1024:.1f} КБ</td></tr>'
        )
    has_single = os.path.isfile(os.path.join(PROJECT_DIR, "tenderpilot_single.py"))
    html = f"""<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Скачать TenderPilot</title><style>{PAGE_CSS}</style></head><body><div class="wrap">

<div class="card">
  <h1>Скачать TenderPilot</h1>
  <p>Проект целиком: сервер, интерфейс, база и инструкция.</p>
  <div id="frameWarn"></div>
  <a class="btn" href="/download/TenderPilot.zip" download>⬇ Скачать архив TenderPilot.zip</a>
  {f'<a class="btn alt" href="/single">Способ без скачивания →</a>' if has_single else ''}
</div>

<div class="card">
  <h2>Если кнопка ничего не делает <span class="badge gray">частая ситуация</span></h2>
  <p>Вы сейчас смотрите приложение внутри предпросмотра. Предпросмотр — это песочница (iframe),
  в которой браузер <b>запрещает любые загрузки файлов</b>. Это ограничение платформы, а не архива.</p>
  <div class="step" style="margin-top:12px"><div class="num">1</div><div>
    <p><b>Откройте сайт в отдельной вкладке.</b> В панели предпросмотра нажмите значок <b>↗</b>
    («открыть в новой вкладке») и добавьте в конец адреса <code>/download</code>.</p>
  </div></div>
  <div class="step" style="margin-top:10px"><div class="num">2</div><div>
    <p><b>Либо вообще без скачивания:</b> откройте страницу
    <a href="/single">/single</a> — там весь проект одним файлом, который можно скопировать
    и сохранить у себя.</p>
  </div></div>
</div>

<div class="card">
  <h2>Файлы по отдельности</h2>
  <p><small>Ссылки открывают текст файла в браузере — его можно скопировать
  (Ctrl+A, затем Ctrl+C). Так работает и внутри предпросмотра.</small></p>
  <table><tr><td><b>Файл</b></td><td style="text-align:right"><b>Размер</b></td></tr>
  {''.join(rows)}
  </table>
</div>

<div class="card">
  <h2>Что делать с архивом</h2>
  <pre>cd TenderPilot
./bootstrap.sh</pre>
  <p>Откройте <code>http://localhost:8000</code>, вход: <code>owner@zavod.ru</code> / <code>Tender2026</code>.</p>
  <p><small>Windows без bash: <code>pip install -r requirements.txt</code>, затем
  <code>python -m uvicorn app.main:app --port 8000</code></small></p>
</div>

<script>
if (window.self !== window.top) {{
  var box = document.getElementById('frameWarn');
  box.innerHTML = '<div class="warn"><b>Вы в предпросмотре.</b> Скачивание здесь заблокировано браузером — ' +
    'кнопка ниже не сработает. Используйте <a href="/single">способ без скачивания</a> ' +
    'или откройте приложение в новой вкладке (значок ↗) и добавьте в адрес <code>/download</code>.</div>';
}}
</script>
</div></body></html>"""
    return Response(content=html, media_type="text/html; charset=utf-8")


@app.get("/single")
def single_page():
    path = os.path.join(PROJECT_DIR, "tenderpilot_single.py")
    if not os.path.isfile(path):
        raise HTTPException(404, "Файл не собран")
    with open(path, encoding="utf-8") as f:
        content = f.read()
    html = f"""<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TenderPilot — один файл</title><style>{PAGE_CSS}</style></head><body><div class="wrap">
<div class="card">
  <h1>Способ без скачивания</h1>
  <p>Один файл со всем проектом внутри. Работает, даже если браузер блокирует загрузку файлов.</p>
  <ol>
    <li>Нажмите <b>«Выделить весь код»</b> и скопируйте (Ctrl+C).</li>
    <li>Откройте <b>Блокнот</b> (или любой текстовый редактор) и вставьте (Ctrl+V).</li>
    <li>Сохраните как <code>tenderpilot.py</code> — <b>тип файла «Все файлы»</b>, кодировка <b>UTF-8</b>.</li>
    <li>В терминале в папке с файлом: <code>python tenderpilot.py</code></li>
    <li>Откройте <code>http://localhost:8000</code>, вход <code>owner@zavod.ru</code> / <code>Tender2026</code>.</li>
  </ol>
  <button class="btn" id="sel">Выделить весь код</button>
  <a class="btn alt" href="/download/tenderpilot.py" download>⬇ Скачать tenderpilot.py</a>
  <p style="margin-top:14px"><small>Размер: {len(content)/1024:.0f} КБ. Внутри — весь код проекта;
  при запуске файл сам распакует его в папку <code>TenderPilot</code>, поставит зависимости
  и поднимет сервер.</small></p>
</div>
<div class="card">
  <h2>Код файла</h2>
  <p><small>Первые строки — инструкция. Дальше зашитый архив проекта (base64) и код запуска.</small></p>
  <textarea id="code" readonly spellcheck="false">{content.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')}</textarea>
</div>
<script>
document.getElementById('sel').addEventListener('click', function () {{
  var t = document.getElementById('code');
  t.focus(); t.select(); t.setSelectionRange(0, t.value.length);
  var ok = false;
  try {{ ok = document.execCommand('copy'); }} catch (e) {{}}
  this.textContent = ok ? '✓ Скопировано — вставьте в Блокнот' : 'Текст выделен — нажмите Ctrl+C';
}});
</script>
</div></body></html>"""
    return Response(content=html, media_type="text/html; charset=utf-8")


@app.get("/download/raw/{path:path}")
def download_raw(path: str):
    target = os.path.normpath(os.path.join(PROJECT_DIR, path))
    if not target.startswith(PROJECT_DIR + os.sep) or not os.path.isfile(target):
        raise HTTPException(404, "Файл не найден")
    if target.endswith((".py", ".md", ".sh", ".txt", ".html", ".css", ".js", ".json", ".db")):
        if target.endswith(".db"):
            return FileResponse(target, media_type="application/octet-stream", filename=os.path.basename(target))
        return FileResponse(target, media_type="text/plain; charset=utf-8")
    return FileResponse(target)
