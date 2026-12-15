/* TenderPilot — SPA без зависимостей */
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const money = (v) => {
  const n = Number(v || 0);
  if (!n) return '—';
  if (n >= 1e9) return (n / 1e9).toFixed(2).replace('.', ',') + ' млрд ₽';
  if (n >= 1e6) return (n / 1e6).toFixed(2).replace('.', ',').replace(',00', '') + ' млн ₽';
  if (n >= 1e3) return Math.round(n / 1e3) + ' тыс ₽';
  return Math.round(n) + ' ₽';
};
const moneyFull = (v) => Math.round(Number(v || 0)).toLocaleString('ru-RU') + ' ₽';
const num = (v, d = 0) => Number(v || 0).toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
const dt = (s) => { if (!s) return '—'; const d = new Date(s); if (isNaN(d)) return s; return d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short', year: '2-digit' }); };
const dtTime = (s) => { if (!s) return ''; const d = new Date(s); const today = new Date(); const diff = (today - d) / 1000; if (diff < 60) return 'только что'; if (diff < 3600) return Math.floor(diff / 60) + ' мин назад'; if (diff < 86400) return Math.floor(diff / 3600) + ' ч назад'; return d.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' }); };
const VERDICT = { go: ['Идём', 'go'], consider: ['Спорно', 'consider'], no_go: ['Не идём', 'no_go'] };
const STAGE_COLOR = { new: 'plain', review: 'info', go: 'brand', bid: 'info', won: 'go', lost: 'no_go', skip: 'plain' };

function toast(msg, kind = '', ms = 4200) {
  const el = document.createElement('div');
  el.className = 'toast-item ' + kind;
  el.innerHTML = esc(msg);
  $('#toast').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = '.3s'; setTimeout(() => el.remove(), 320); }, ms);
}

const state = {
  user: null, catalog: null, company: null, draft: null, ai: null, presets: {},
  tenders: [], filters: { q: '', verdict: '', platform: '', category: '', law: '', stage: '', sort: 'match', region: '', min_sum: '', max_sum: '', deadline_from: '', deadline_to: '', active: false, offset: 0 },
  tender: null, tab: 'ai', stats: null, activity: null, busy: false, profileStep: 1,
};

async function api(path, opts = {}) {
  const headers = opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' };
  const r = await fetch('/api' + path, { credentials: 'same-origin', ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  if (r.status === 401) { state.user = null; renderLogin(); throw new Error('Требуется вход'); }
  if (r.status === 402) {
    const d402 = await r.json().catch(() => ({}));
    toast(d402.detail || 'Лимит тарифа исчерпан', 'err', 9000);
    if (state.user) setTimeout(() => { location.hash = '#billing'; }, 900);
    throw new Error(d402.detail || 'Лимит тарифа исчерпан');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || 'Ошибка ' + r.status);
  return data;
}

/* ================= LOGIN / РЕГИСТРАЦИЯ ================= */
function renderLogin(mode = 'login', pendingMsg = '') {
  const isReg = mode === 'register';
  document.getElementById('root').innerHTML = `
  <div class="login-wrap">
    <div class="login-art">
      <div>
        <div class="logo" style="margin-bottom:38px"><span class="logo-mark">TP</span> TenderPilot</div>
        <h1>Тендеры находит ИИ.<br>Завод решает<i style="color:#60a5fa">, что взять в работу</i>.</h1>
        <p>Закрытая платформа для завода: настраиваете номенклатуру один раз — дальше система сама мониторит ЕИС, Росэлторг, B2B-Center, ЭТП ГПБ и закупки корпораций.</p>
        <div class="login-feats">
          <div class="login-feat"><span class="lico">◎</span><div><b>Мониторинг всех площадок</b><br>44-ФЗ, 223-ФЗ и коммерческие закупки — в одной ленте</div></div>
          <div class="login-feat"><span class="lico">✳</span><div><b>ИИ читает ТЗ и файлы</b><br>Сверяет требования с вашим профилем и находит «заточки»</div></div>
          <div class="login-feat"><span class="lico">₽</span><div><b>Маржа и риски до подачи</b><br>Себестоимость, обеспечение, кассовый разрыв, вероятность победы</div></div>
        </div>
      </div>
      <div style="color:#63799c;font-size:12px;position:relative;z-index:2">Закрытый доступ · регистрация с подтверждением администратором</div>
    </div>
    <div class="login-form-side">
      <div class="login-card">
        <div class="logo" style="margin-bottom:20px"><span class="logo-mark">TP</span> TenderPilot</div>
        <div class="tabs" style="display:flex;gap:6px;margin-bottom:18px;background:var(--line-2);padding:4px;border-radius:10px">
          <button class="btn sm ${isReg ? '' : 'primary'}" data-mode="login" style="flex:1;justify-content:center">Вход</button>
          <button class="btn sm ${isReg ? 'primary' : ''}" data-mode="register" style="flex:1;justify-content:center">Регистрация</button>
        </div>
        ${pendingMsg ? `<div class="card" style="box-shadow:none;border-color:var(--warn);background:#fff8ec;margin-bottom:14px"><div class="card-body" style="padding:12px 14px;font-size:13px">${esc(pendingMsg)}</div></div>` : ''}
        ${isReg ? `
        <h2 style="margin:0 0 6px;font-size:21px;letter-spacing:-.4px">Создать доступ</h2>
        <p class="muted tiny" style="margin:0 0 18px">Заявка уйдёт администратору — он подтвердит доступ</p>
        <form id="registerForm">
          <div class="field"><label>Ваше имя</label><input name="name" placeholder="Иван Петров" required></div>
          <div class="field"><label>Название завода или компании</label><input name="company_name" placeholder="ООО «ПромАрматура»"></div>
          <div class="field"><label>Email</label><input type="email" name="email" placeholder="ivan@zavod.ru" required></div>
          <div class="field"><label>Пароль</label><input type="password" name="password" minlength="6" placeholder="минимум 6 символов" required></div>
          <button class="btn primary block" type="submit" style="margin-top:6px">Отправить заявку</button>
          <div class="hint" style="margin-top:12px">У каждого пользователя своя лента закупок и свой профиль завода.</div>
        </form>` : `
        <h2 style="margin:0 0 6px;font-size:22px;letter-spacing:-.4px">Вход в систему</h2>
        <p class="muted tiny" style="margin:0 0 22px">Личный кабинет завода</p>
        <form id="loginForm">
          <div class="field"><label>Email</label><input type="email" name="email" placeholder="you@zavod.ru" autocomplete="username" required></div>
          <div class="field"><label>Пароль</label><input type="password" name="password" placeholder="••••••••" autocomplete="current-password" required></div>
          <button class="btn primary block" type="submit" style="margin-top:6px">Войти</button>
          <div class="hint" style="text-align:center;margin-top:14px">Доступ выдаёт администратор системы</div>
        </form>`}
      </div>
    </div>
  </div>`;
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => renderLogin(b.dataset.mode)));
  $('#loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const res = await api('/login', { method: 'POST', body: JSON.stringify({ email: f.get('email'), password: f.get('password') }) });
      state.user = res.user;
      await boot(true);
    } catch (err) { toast(err.message, 'err', 8000); }
  });
  $('#registerForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = Object.fromEntries(f.entries());
    try {
      const res = await api('/register', { method: 'POST', body: JSON.stringify(body) });
      renderLogin('login', res.message || 'Заявка принята.');
    } catch (err) { toast(err.message, 'err', 8000); }
  });
}


async function changePassword() {
  const oldPwd = prompt('Текущий пароль:');
  if (!oldPwd) return;
  const newPwd = prompt('Новый пароль (минимум 6 символов):');
  if (!newPwd) return;
  try {
    await api('/me/password', { method: 'POST', body: JSON.stringify({ old_password: oldPwd, new_password: newPwd }) });
    toast('Пароль изменён', 'ok');
  } catch (e) { toast(e.message, 'err', 8000); }
}

/* ================= SHELL ================= */
const NAV = [
  { id: 'dashboard', name: 'Дашборд', ico: '◧' },
  { id: 'tenders', name: 'Лента тендеров', ico: '☰' },
  { id: 'analytics', name: 'Аналитика', ico: '◔' },
  { id: 'sources', name: 'Источники данных', ico: '⇄' },
  { sep: 'Настройка' },
  { id: 'profile', name: 'Профиль завода', ico: '⚙' },
  { id: 'ai', name: 'ИИ-аналитик', ico: '✳' },
  { id: 'dopusk', name: 'Проверка допуска', ico: '✓' },
  { id: 'billing', name: 'Тариф и оплата', ico: '₽' },
  { id: 'admin', name: 'Администрирование', ico: '▦', adminOnly: true },
];

function renderShell() {
  const c = state.company || {};
  const aiOn = state.ai && state.ai.api_key_set;
  document.getElementById('root').innerHTML = `
  <div class="shell">
    <aside class="side" id="side">
      <div class="side-head">
        <span class="logo-mark">TP</span>
        <div style="line-height:1.2"><div class="logo" style="font-size:15px">TenderPilot</div>
        <div style="font-size:11px;color:#7f92b3">${esc(c.name || 'Профиль не настроен')}</div></div>
      </div>
      <div class="side-nav">
        ${NAV.filter((n) => !n.adminOnly || state.user?.role === 'owner').map((n) => n.sep ? `<div class="side-label">${n.sep}</div>` :
          `<div class="nav-item" data-nav="${n.id}"><span style="width:18px;text-align:center;opacity:.85">${n.ico}</span>${n.name}<span class="badge" data-badge="${n.id}" style="display:none">0</span></div>`).join('')}
      </div>
      <div class="side-foot">
        <div class="ai-status">
          <span class="dot ${aiOn ? 'on' : 'off'}"></span>
          <div style="line-height:1.3">
            <div style="color:#e6edf9;font-weight:600">${aiOn ? 'ИИ подключён' : 'ИИ в базовом режиме'}</div>
            <div style="color:#7f92b3;font-size:11px">${aiOn ? (state.ai.shared ? 'входит в подписку' : esc(state.ai.model || '')) : (state.ai && state.ai.shared ? 'базовый режим' : 'ключ не задан')}</div>
            ${state.billing ? `<div style="color:${state.billing.left === 0 ? '#f2a4a4' : '#8fa3c4'};font-size:10.5px;margin-top:2px">${esc(state.billing.plan.name)} · разборов ${state.billing.used}/${state.billing.limit}</div>` : ''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;margin-top:12px;padding:0 4px">
          <div class="avatar" style="background:#24345a;color:#9db4da">${esc((state.user?.name || 'В').slice(0, 1))}</div>
          <div style="line-height:1.2;font-size:12px;min-width:0">
            <div style="color:#dbe5f5;overflow:hidden;text-overflow:ellipsis">${esc(state.user?.name || '')}</div>
            <div style="color:#7f92b3">${esc(state.user?.email || '')}</div>
            <div style="color:#5f7398;font-size:10.5px;margin-top:1px">${esc(ROLE_NAMES[state.user?.role] || 'Пользователь')}</div>
          </div>
          <button class="btn ghost sm" data-act="password" style="margin-left:auto;color:#8fa3c4" title="Сменить пароль">ключ</button>
          <button class="btn ghost sm" data-act="logout" style="color:#8fa3c4" title="Выйти">⎋</button>
        </div>
      </div>
    </aside>
    <div class="main">
      <div class="topbar">
        <button class="btn ghost sm" data-act="menu" style="display:none" id="menuBtn" aria-label="Меню">☰</button>
        <form class="search" id="sbForm" autocomplete="off" role="search"><svg viewBox="0 0 24 24" class="sb-ico" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="globalSearch" placeholder="Закупки, заказчики, номер или текст ТЗ" value="${esc(state.filters.q)}" autocomplete="off" spellcheck="false" enterkeyhint="search"><button type="button" class="sb-clear" id="sbClear" title="Очистить" ${state.filters.q ? '' : 'hidden'}>✕</button><kbd>/</kbd><div class="sug" id="sug" hidden></div></form>
        <div class="top-actions">
          <button class="btn sm" data-act="scan" title="Сканировать площадки">⟳<span class="lbl"> Сканировать площадки</span></button>
          <button class="btn primary sm" data-act="analyze-new" title="Проанализировать новые">✳<span class="lbl"> Проанализировать новые</span></button>
        </div>
      </div>
      <div class="content" id="content"></div>
    </div>
    <div class="side-bg" id="sideBg"></div>
  </div>`;
  bindShell();
}

function bindShell() {
  $$('.nav-item').forEach((el) => el.addEventListener('click', () => { closeSide(); location.hash = '#/' + el.dataset.nav; }));
  $('#sideBg')?.addEventListener('click', closeSide);
  bindSearch();
  $$('[data-act]').forEach((el) => el.addEventListener('click', handleAction));
}

function closeSide() { $('#side')?.classList.remove('open'); document.body.classList.remove('side-open'); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('side-open')) closeSide(); });

async function handleAction(e) {
  const act = e.currentTarget.dataset.act;
  if (act === 'logout') { await api('/logout', { method: 'POST' }); state.user = null; renderLogin(); }
  if (act === 'password') await changePassword();
  if (act === 'menu') { const open = !$('#side')?.classList.contains('open'); $('#side')?.classList.toggle('open', open); document.body.classList.toggle('side-open', open); }
  if (act === 'scan') await scanPlatforms();
  if (act === 'analyze-new') await analyzeNew();
}

/* ================= DASHBOARD ================= */
async function renderDashboard() {
  const content = $('#content');
  content.innerHTML = `<div class="grid kpis">${Array(4).fill('<div class="kpi"><div class="skel" style="height:52px"></div></div>').join('')}</div>
    <div style="height:14px"></div><div class="card"><div class="card-body"><div class="skel" style="height:180px"></div></div></div>`;
  const [stats, act] = await Promise.all([api('/stats'), api('/activity')]);
  state.stats = stats; state.activity = act;
  const t = stats.totals;
  const needSetup = !(state.company && state.company.onboarding_done);
  content.innerHTML = `
  ${needSetup ? `<div class="card" style="margin-bottom:14px;border-color:#cfe0fb;background:linear-gradient(120deg,#f2f7ff,#fff)">
    <div class="card-body" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">
      <div style="width:38px;height:38px;border-radius:11px;background:var(--brand-soft);display:grid;place-items:center;font-size:18px;color:var(--brand)">✳</div>
      <div style="flex:1;min-width:220px"><b>Завершите настройку профиля завода</b>
        <div class="muted tiny">Укажите номенклатуру, ОКПД2, регионы и экономику — ИИ начнёт точнее отбирать закупки и считать маржу.</div></div>
      <button class="btn primary" data-goto="profile">Настроить профиль</button>
    </div></div>` : ''}
  <div class="page-head">
    <div><h2>Дашборд</h2><p>Состояние тендерной воронки на ${new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</p></div>
    <div class="spacer"></div>
    <div class="chips-row">
      <button class="chip-btn" data-goto="tenders">Вся лента →</button>
    </div>
  </div>
  <div class="grid kpis">
    <div class="kpi accent"><div class="lbl">Найдено закупок</div><div class="val">${t.tenders}</div><div class="sub">проанализировано ИИ: ${t.analyzed}</div></div>
    <div class="kpi good"><div class="lbl">Рекомендовано «идём»</div><div class="val">${t.go}</div><div class="sub">сумма ${money(t.sum_go)}</div></div>
    <div class="kpi warn"><div class="lbl">Спорные</div><div class="val">${t.consider}</div><div class="sub">нужно решение владельца</div></div>
    <div class="kpi"><div class="lbl">Средняя маржа по «идём»</div><div class="val">${t.avg_margin_go}%</div><div class="sub">целевая ${state.company?.economics?.target_margin_pct || 26}%</div></div>
    <div class="kpi"><div class="lbl">В работе</div><div class="val">${money(t.pipeline_sum)}</div><div class="sub">сумма активных заявок и подготовки</div></div>
  </div>
  <div style="height:14px"></div>
  <div class="split">
    <div class="stack">
      <div class="card">
        <div class="card-head">✳ Топ рекомендаций ИИ <span class="chip go" style="margin-left:auto">приоритет</span></div>
        <div class="card-body" style="padding:0">
          ${stats.top.length ? `<div class="table-wrap"><table class="t"><tbody>
            ${stats.top.map((x) => tenderRow(x)).join('')}
          </tbody></table></div></div>` : `<div class="empty"><b>Пока нет рекомендаций</b>Запустите анализ ленты — ИИ отберёт подходящие закупки.</div>`}
        </div>
      </div>
      <div class="card">
        <div class="card-head">⏱ Ближайшие дедлайны</div>
        <div class="card-body" style="padding:0">
          ${stats.deadline_soon.length ? `<div class="table-wrap"><table class="t"><tbody>${stats.deadline_soon.map((x) => tenderRow(x)).join('')}</tbody></table></div>`
      : `<div class="empty"><b>Нет закупок с дедлайном в 7 дней</b>Спокойная неделя.</div>`}
        </div>
      </div>
    </div>
    <div class="stack">
      <div class="card">
        <div class="card-head">Активность</div>
        <div class="card-body">
          <div class="feed">
            ${(act.events || []).slice(0, 12).map((e) => `
              <div class="feed-item" data-goto="tender/${e.tender_id}" style="cursor:pointer">
                <div class="feed-ico ${e.type}">${e.type === 'ai' ? '✳' : e.type === 'found' ? '⌕' : e.type === 'stage' ? '⇄' : '•'}</div>
                <div class="feed-main"><b>${esc(e.title)}</b><small>${esc(e.text)} · ${dtTime(e.created_at)}</small></div>
              </div>`).join('') || '<div class="empty">Событий пока нет</div>'}
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head">Статус мониторинга</div>
        <div class="card-body stack">
          <div style="display:flex;justify-content:space-between;font-size:13px"><span class="muted">Площадок в мониторинге</span><b>${(state.catalog?.platforms || []).length}</b></div>
          <div style="display:flex;justify-content:space-between;font-size:13px"><span class="muted">Последнее сканирование</span><b>${act.sync?.[0] ? dtTime(act.sync[0].created_at) : 'ещё не было'}</b></div>
          ${Object.entries(stats.by_platform || {}).slice(0, 6).map(([k, v]) => `
            <div><div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px"><span>${esc(k)}</span><span class="muted">${v.count} закупок · ${money(v.sum)}</span></div>
            <div class="bar"><i style="width:${Math.min(100, (v.count / Math.max(1, t.tenders)) * 100)}%"></i></div></div>`).join('')}
        </div>
      </div>
    </div>
  </div>`;
  bindCommon(content);
}

function bindCommon(root) {
  $$('[data-goto]', root).forEach((el) => el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    location.hash = '#/' + el.dataset.goto;
  }));
  $$('tr[data-tid]', root).forEach((tr) => tr.addEventListener('click', () => { location.hash = '#/tender/' + tr.dataset.tid; }));
}

/* ================= TENDERS LIST ================= */
function verdictChip(a) {
  if (!a) return `<span class="chip plain">без анализа</span>`;
  const [label, cls] = VERDICT[a.verdict] || ['—', 'plain'];
  return `<span class="chip ${cls}"><span class="dot ${cls}"></span>${label}</span>`;
}
function ring(score, cls) {
  const color = score >= 75 ? '#047857' : score >= 50 ? '#b45309' : '#b91c1c';
  return `<div class="ring ${cls || ''}" style="--v:${score};--rc:${color}"><b>${score}</b></div>`;
}
function marginChip(m) {
  const cls = m.verdict === 'good' ? 'go' : m.verdict === 'ok' ? 'info' : m.verdict === 'thin' ? 'consider' : 'no_go';
  return `<span class="chip ${cls}">${m.margin_pct}%</span>`;
}
function tenderRow(t) {
  const dl = t.days_left;
  const dlCls = dl < 0 ? 'no_go' : dl <= 3 ? 'no_go' : dl <= 7 ? 'consider' : 'plain';
  return `<tr data-tid="${t.id}" class="trow">
    <td class="c-ring" style="width:48px">${ring(t.match.score, 'sm')}</td>
    <td class="c-main">
      <div class="t-title">${esc(t.title)}</div>
      <div class="t-sub">${esc(t.platform_short)} · ${esc(t.law)} · ${esc(t.customer)}${t.manual ? ' · <span class="chip brand" style="padding:1px 6px;font-size:10px">вручную</span>' : ''}</div>
    </td>
    <td class="nowrap num c-sum">${money(t.sum)}</td>
    <td class="nowrap c-mar">${marginChip(t.margin)}</td>
    <td class="nowrap c-ver">${verdictChip(t.analysis)}</td>
    <td class="nowrap c-dl"><span class="chip ${dlCls}">${dl < 0 ? 'истёк' : dl + ' дн'}</span></td>
  </tr>`;
}

let tenderRequest = 0;
async function renderTenders() {
  $('#content').innerHTML = '<div class="card"><div class="card-body">Загружаем закупки…</div></div>';
  await refreshTenders();
}

async function refreshTenders() {
  const request = ++tenderRequest;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(state.filters)) {
    if (value !== '' && value !== false && value != null) params.set(key, String(value));
  }
  params.set('limit', '50');
  try {
    const result = await api('/tenders?' + params);
    if (request !== tenderRequest || !location.hash.startsWith('#/tenders')) return;
    state.tenders = result.items;
    state.tendersTotal = result.total;
    renderTendersList();
  } catch (e) { if (request === tenderRequest) toast(e.message, 'err'); }
}

// Other screens use this to refresh the locally cached list.
async function loadTenders() {
  const res = await api('/tenders?limit=200&sort=' + encodeURIComponent(state.filters.sort));
  state.tenders = res.items;
  updateBadges();
}
function updateBadges() {
  const un = state.tenders.filter((t) => !t.analysis).length;
  const set = (id, v) => { const el = document.querySelector(`[data-badge="${id}"]`); if (el) { el.textContent = v; el.style.display = v ? '' : 'none'; } };
  set('tenders', state.tenders.length); set('dashboard', un || '');
}
function renderTendersList() {
  const f = state.filters, items = state.tenders, total = state.tendersTotal || 0;
  const content = $('#content');
  const cats = state.catalog?.categories || [], plats = state.catalog?.platforms || [], stages = state.catalog?.stages || [];
  const option = (value, label, current) => `<option value="${esc(value)}" ${current === value ? 'selected' : ''}>${esc(label)}</option>`;
  content.innerHTML = `
    <div class="page-head tender-heading"><div><div class="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО / ЗАКУПКИ</div><h2>Поиск закупок</h2><p>Ищите подходящие тендеры в вашей ленте и берите их в работу</p></div>
      <div class="spacer"></div><button class="btn" data-act="clean">Очистить ленту</button><button class="btn" data-act="parser">+ Добавить закупку</button></div>
    <form id="tenderFilters" class="search-panel">
      <div class="search-panel-top"><div><h3>Найдите свою закупку</h3><p>Поиск по названию, заказчику, номеру, ОКПД2 и тексту ТЗ</p></div><span class="search-mark">⌕</span></div>
      <div class="tender-query"><input name="q" value="${esc(f.q)}" placeholder="Например, поставка оборудования или номер закупки" aria-label="Поисковый запрос"><button class="btn primary" type="submit">Найти закупки</button></div>
      <div class="filter-grid">
        <label>Закон<select name="law">${option('', 'Все закупки', f.law)}${option('44-ФЗ','44-ФЗ',f.law)}${option('223-ФЗ','223-ФЗ',f.law)}${option('коммерч.','Коммерческие',f.law)}</select></label>
        <label>Регион<input name="region" value="${esc(f.region)}" placeholder="Название региона"></label>
        <label>Цена от, ₽<input name="min_sum" type="number" min="0" value="${esc(f.min_sum)}" placeholder="Любая"></label>
        <label>Цена до, ₽<input name="max_sum" type="number" min="0" value="${esc(f.max_sum)}" placeholder="Любая"></label>
        <label>Подача с<input name="deadline_from" type="date" value="${esc(f.deadline_from)}"></label>
        <label>Подача до<input name="deadline_to" type="date" value="${esc(f.deadline_to)}"></label>
      </div>
      <details class="more-filters"><summary>Дополнительные фильтры</summary><div class="filter-grid extra-filters">
        <label>Площадка<select name="platform">${option('','Все площадки',f.platform)}${plats.map(p => option(p.id,p.short,f.platform)).join('')}</select></label>
        <label>Категория<select name="category">${option('','Все категории',f.category)}${cats.map(c => option(c.id,c.name,f.category)).join('')}</select></label>
        <label>Этап работы<select name="stage">${option('','Все этапы',f.stage)}${stages.map(s => option(s.id,s.name,f.stage)).join('')}</select></label>
        <label>Вердикт<select name="verdict">${option('','Все',f.verdict)}${option('go','Идём',f.verdict)}${option('consider','Спорно',f.verdict)}${option('no_go','Не идём',f.verdict)}${option('unanalyzed','Без анализа',f.verdict)}</select></label>
      </div></details>
      <div class="filter-bottom"><label class="check-label"><input type="checkbox" name="active" ${f.active ? 'checked' : ''}> Только с открытым сроком подачи</label><button type="button" class="reset-filters" data-reset>Сбросить фильтры</button></div>
    </form>
    <div class="results-head"><div><h3>Найдено закупок: ${total.toLocaleString('ru-RU')}</h3><p>Поиск среди загруженных и добавленных вами закупок</p></div><label>Сортировать <select data-sort>${option('match','По соответствию',f.sort)}${option('deadline','По сроку подачи',f.sort)}${option('sum','По сумме',f.sort)}${option('margin','По марже',f.sort)}</select></label></div>
    <div class="tender-results">${items.length ? items.map(t => `<article class="tender-card" data-tid="${t.id}" tabindex="0" role="link" aria-label="Открыть закупку ${esc(t.title)}">
      <div class="tender-card-main"><div class="tender-meta"><span class="law-tag">${esc(t.law || 'Закупка')}</span><span>${esc(t.platform_short || '')}</span><span>№ ${esc(t.ext_id || '—')}</span></div><h3>${esc(t.title || 'Без названия')}</h3><div class="tender-customer">${esc(t.customer || 'Заказчик не указан')}</div><div class="tender-location">⌖ ${esc(t.region || 'Регион не указан')} · ${esc(t.stage_name || '')}</div><div style="display:flex;gap:8px;align-items:center;margin-top:10px">${verdictChip(t.analysis)} <span class="tiny muted">Маржа</span> ${marginChip(t.margin)}</div></div>
      <div class="tender-card-side"><div><small>Начальная цена</small><strong>${t.sum ? moneyFull(t.sum) : 'Не указана'}</strong></div><div><small>Окончание подачи</small><b>${esc(dt(t.deadline))}</b></div><div class="tender-match">${ring(t.match.score, 'sm')} <span>соответствие<br><b>${t.match.score}%</b></span></div></div></article>`).join('') : '<div class="card empty"><b>Ничего не найдено</b>Попробуйте изменить запрос или сбросить фильтры. Новые закупки можно добавить вручную или загрузить из настроенных источников.</div>'}</div>
    <div class="pagination"><button class="btn sm" data-page="prev" ${f.offset <= 0 ? 'disabled' : ''}>← Назад</button><span>${total ? f.offset + 1 : 0}–${Math.min(f.offset + items.length, total)} из ${total}</span><button class="btn sm" data-page="next" ${f.offset + items.length >= total ? 'disabled' : ''}>Далее →</button></div>`;
  const form = $('#tenderFilters', content);
  form.addEventListener('submit', e => {
    e.preventDefault(); const data = new FormData(form);
    for (const key of ['q','law','region','min_sum','max_sum','deadline_from','deadline_to','platform','category','stage','verdict']) f[key] = String(data.get(key) || '').trim();
    f.active = data.has('active'); f.offset = 0;
    $('#globalSearch').value = f.q; refreshTenders();
  });
  $('[data-reset]', content).addEventListener('click', () => {
    Object.assign(f, {q:'', verdict:'', platform:'', category:'', law:'', stage:'', region:'', min_sum:'', max_sum:'', deadline_from:'', deadline_to:'', active:false, offset:0, sort:'match'});
    $('#globalSearch').value = ''; refreshTenders();
  });
  $('[data-sort]', content).addEventListener('change', e => { f.sort = e.target.value; f.offset = 0; refreshTenders(); });
  $$('[data-page]', content).forEach(el => el.addEventListener('click', () => { f.offset = Math.max(0, f.offset + (el.dataset.page === 'next' ? 50 : -50)); refreshTenders(); }));
  content.querySelector('[data-act="parser"]')?.addEventListener('click', openParserModal);
  $$('[data-tid]', content).forEach(el => { el.addEventListener('click', () => { location.hash = '#/tender/' + el.dataset.tid; }); el.addEventListener('keydown', e => { if (e.key === 'Enter') el.click(); }); });
  content.querySelector('[data-act="clean"]')?.addEventListener('click', openCleanModal);
  bindCommon(content);
}

async function openCleanModal() {
  let info;
  try { info = await api('/tenders/cleanup'); } catch (e) { toast(e.message, 'err'); return; }
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px';
  const draw = (d) => {
    const c = d.counts || {}, s = d.settings || {};
    wrap.innerHTML = `<div class="card" style="max-width:520px;width:100%;margin:0"><div class="card-head">🧹 Очистка ленты<span style="margin-left:auto;cursor:pointer" data-x>✕</span></div><div class="card-body">
      <label style="display:flex;gap:10px;align-items:flex-start;margin-bottom:14px;cursor:pointer">
        <input type="checkbox" data-auto ${s.enabled ? 'checked' : ''} style="width:auto;margin-top:3px">
        <span><b>Автоочистка просроченных</b><br><span class="tiny muted">Закупки, у которых закончился срок подачи заявок, удаляются сами после каждого сбора. Закупки в работе (готовим заявку, подана, выигран, проигран) не трогаем.</span></span></label>
      <div style="display:grid;gap:8px">
        <button class="btn" data-mode="expired" ${c.expired ? '' : 'disabled'}>Удалить просроченные — ${c.expired || 0}</button>
        <button class="btn" data-mode="new" ${c.new ? '' : 'disabled'}>Удалить все не взятые в работу — ${c.new || 0}</button>
        <div class="tiny muted">«Новые», «На проверке» и «Отклонённые». Автопоиск не вернёт их обратно, а новые закупки продолжат приходить.</div>
      </div></div></div>`;
    wrap.querySelector('[data-x]').onclick = () => wrap.remove();
    wrap.querySelector('[data-auto]').onchange = async (e) => {
      try {
        const r = await api('/tenders/cleanup', { method: 'PUT', body: JSON.stringify({ enabled: e.target.checked }) });
        toast(e.target.checked ? `Автоочистка включена${r.removed ? ', удалено просроченных: ' + r.removed : ''}` : 'Автоочистка выключена', 'ok');
        draw(r); if (r.removed) { await refreshTenders(); document.body.appendChild(wrap); }
      } catch (err) { toast(err.message, 'err'); }
    };
    wrap.querySelectorAll('[data-mode]').forEach((b) => b.onclick = async () => {
      const mode = b.dataset.mode;
      if (mode === 'new' && !confirm('Удалить все закупки, которые не взяты в работу?')) return;
      b.disabled = true;
      try {
        const r = await api('/tenders/clear', { method: 'POST', body: JSON.stringify({ mode }) });
        toast(`Удалено закупок: ${r.removed}`, 'ok');
        await refreshTenders(); document.body.appendChild(wrap);
        draw({ settings: s, counts: r.counts });
      } catch (err) { toast(err.message, 'err'); b.disabled = false; }
    });
  };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
  document.body.appendChild(wrap);
  draw(info);
}

/* ================= TENDER DETAIL ================= */
async function renderTender(id) {
  const content = $('#content');
  content.innerHTML = `<div class="card"><div class="card-body"><div class="skel" style="height:260px"></div></div></div>`;
  try {
    const { tender } = await api('/tenders/' + id);
    state.tender = tender;
  } catch (e) { content.innerHTML = `<div class="empty"><b>Не удалось открыть закупку</b>${esc(e.message)}</div>`; return; }
  const t = state.tender;
  const a = t.analysis;
  const [vLabel, vCls] = a ? (VERDICT[a.verdict] || ['—', 'plain']) : ['анализ не запущен', 'plain'];
  content.innerHTML = `
  <div class="no-print" style="margin-bottom:12px;display:flex;gap:8px;align-items:center">
    <button class="btn ghost sm" onclick="history.back()">←</button>
    <span class="muted tiny">Лента / ${esc(t.platform_short)} / ${esc(t.ext_id || '')}</span>
    <div style="flex:1"></div>
    <a class="btn sm" href="#/dopusk/${t.id}" style="border:1px solid var(--line)">✓ Проверить допуск</a>
    <button class="btn sm" data-act="print">🖨 Заключение</button>
    <select class="btn sm" data-stage style="padding:8px 10px">${(state.catalog?.stages || []).map((s) => `<option value="${s.id}" ${t.stage === s.id ? 'selected' : ''}>Этап: ${esc(s.name)}</option>`).join('')}</select>
  </div>
  <div class="card" style="margin-bottom:14px">
    <div class="card-body">
      <div class="detail-head">
        <div style="flex:1;min-width:280px">
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <span class="chip brand">${esc(t.platform_name)}</span>
            <span class="chip">${esc(t.law)}</span>
            <span class="chip plain">${esc(t.category_name)}</span>
            <span class="chip ${STAGE_COLOR[t.stage] || 'plain'}">${esc(t.stage_name || '')}</span>
            ${a ? `<span class="chip ${vCls}">${vLabel}</span>` : ''}
          </div>
          <h1 class="detail-title">${esc(t.title)}</h1>
          <div class="meta-row">
            <span>🏭 ${esc(t.customer)}</span>
            <span>📍 ${esc(t.region)}</span>
            <span>📅 опубликовано ${dt(t.published)}</span>
            <span>⏱ дедлайн ${dt(t.deadline)} ${t.days_left >= 0 ? `(${t.days_left} дн.)` : '(истёк)'}</span>
            ${t.source_url ? `<a href="${esc(t.source_url)}" target="_blank" rel="noopener">Открыть на площадке ↗</a>` : ''}
          </div>
        </div>
        <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap">
          <div style="text-align:center"><div style="font-size:11px;color:var(--ink-3);font-weight:700;text-transform:uppercase">сумма</div><div style="font-size:19px;font-weight:750;letter-spacing:-.5px">${money(t.sum)}</div><div class="tiny muted">${esc(t.qty + ' ' + t.unit)}</div></div>
          <div style="text-align:center"><div style="font-size:11px;color:var(--ink-3);font-weight:700;text-transform:uppercase">соответствие</div>${ring(t.match.score, 'lg')}</div>
          <div style="text-align:center"><div style="font-size:11px;color:var(--ink-3);font-weight:700;text-transform:uppercase">маржа</div><div style="font-size:19px;font-weight:750;color:${t.margin.margin_pct >= t.margin.min_margin_pct ? 'var(--ok)' : 'var(--bad)'}">${t.margin.margin_pct}%</div><div class="tiny muted">${money(t.margin.margin)}</div></div>
        </div>
      </div>
    </div>
  </div>
  <div class="split">
    <div class="card">
      <div class="tabs" id="tabs">
        ${[['ai', 'ИИ-заключение'], ['tz', 'ТЗ и требования'], ['money', 'Экономика'], ['intel', '⚔ Конкуренты и цена'], ['docs', 'Документы'], ['log', 'История']]
      .map(([k, n]) => `<div class="tab ${state.tab === k ? 'active' : ''}" data-tab="${k}">${n}</div>`).join('')}
      </div>
      <div class="card-body" id="tabBody"></div>
    </div>
    <div class="stack">
      <div class="card">
        <div class="card-head">Соответствие профилю</div>
        <div class="card-body bars">
          ${t.match.parts.map((p) => `<div>
            <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px"><span>${esc(p.name)} <span class="muted">(${p.weight}%)</span></span><b>${p.score}</b></div>
            <div class="bar ${p.score >= 75 ? 'good' : p.score >= 45 ? 'warn' : 'bad'}"><i style="width:${p.score}%"></i></div>
            <div class="tiny muted" style="margin-top:3px">${esc(p.comment)}</div></div>`).join('')}
        </div>
      </div>
      <div class="card">
        <div class="card-head">Ключевые условия</div>
        <div class="card-body">
          <dl class="kv" style="grid-template-columns:130px 1fr">
            <dt>ОКПД2</dt><dd>${esc(t.okpd || '—')}</dd>
            <dt>Срок поставки</dt><dd>${t.delivery_days} дн.</dd>
            <dt>Оплата</dt><dd>${esc(t.payment_terms || '—')}</dd>
            <dt>Обеспечение заявки</dt><dd>${t.bid_security_pct}%</dd>
            <dt>Обеспечение контракта</dt><dd>${t.contract_security_pct}%</dd>
            <dt>Ответственность</dt><dd>${esc(t.penalty || '—')}</dd>
          </dl>
        </div>
      </div>
    </div>
  </div>`;

  $$('#tabs .tab').forEach((el) => el.addEventListener('click', () => { state.tab = el.dataset.tab; renderTender(id); }));
  $$('#tabs .tab').forEach((el) => { if (el.dataset.tab === state.tab) el.classList.add('active'); });
  $('[data-act="print"]')?.addEventListener('click', () => window.print());
  $('[data-stage]')?.addEventListener('change', async (e) => {
    await api('/tenders/' + t.id, { method: 'PATCH', body: JSON.stringify({ stage: e.target.value }) });
    toast('Этап обновлён', 'ok');
    renderTender(id);
  });
  renderTab(id);
  if (!t.analysis) runAnalyze(id, { silent: true });
}

function renderTab(id) {
  const t = state.tender;
  const a = t.analysis;
  const body = $('#tabBody');
  if (!body) return;

  if (state.tab === 'intel') { renderIntel(id, body); return; }

  if (state.tab === 'ai') {
    body.innerHTML = `
      <div class="no-print" style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap">
        <button class="btn primary sm" data-analyze>${a ? '✳ Обновить заключение ИИ' : '✳ Запустить анализ ИИ'}</button>
        <a class="btn sm" href="#/dopusk/${t.id}">✓ Проверить допуск</a>
        <input id="aiQuestion" placeholder="Свой вопрос к ИИ по этой закупке…" style="flex:1;min-width:200px;padding:7px 11px;border:1px solid var(--line);border-radius:9px;outline:none">
        <button class="btn sm" data-ask>Спросить</button>
      </div>
      ${!a ? `<div class="empty"><b>Заключения пока нет</b>ИИ читает ТЗ, сверяет с профилем и считает экономику.</div>` : `
      <div class="verdict-box ${a.verdict}">
        <h3>${a.verdict === 'go' ? '✓' : a.verdict === 'consider' ? '≈' : '✕'} ${a.verdict === 'go' ? 'Рекомендуется к участию' : a.verdict === 'consider' ? 'Требует решения владельца' : 'Участие не рекомендуется'}
          <span class="ai-badge" style="margin-left:auto">${a.source === 'llm' ? '✳ ' + esc(a.model || 'LLM') : '⚙ встроенный расчёт'} · уверенность ${a.confidence}%</span></h3>
        <p>${esc(a.summary)}</p>
      </div>
      <div class="divider"></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
        <div><b style="font-size:13px">Почему подходит</b><div class="stack" style="margin-top:7px">${(a.match_notes || []).slice(0, 6).map((n) => `<div class="tiny" style="display:flex;gap:7px"><span style="color:var(--ok)">✓</span><span>${esc(n)}</span></div>`).join('')}</div></div>
        <div><b style="font-size:13px">Конкуренция и цена</b>
          <div class="tiny" style="margin-top:7px;display:grid;gap:6px">
            <div style="display:flex;justify-content:space-between"><span class="muted">Вероятность победы</span><b>${a.competitive?.win_probability || 0}%</b></div>
            <div style="display:flex;justify-content:space-between"><span class="muted">Ожидаемых участников</span><b>${a.competitive?.expected_bidders || '—'}</b></div>
            <div style="display:flex;justify-content:space-between"><span class="muted">Рекомендуемая цена</span><b>${money(a.pricing?.recommended_price)}</b></div>
            <div style="display:flex;justify-content:space-between"><span class="muted">Запас на торг</span><b>${a.pricing?.max_discount_pct || 0}%</b></div>
            <div class="muted" style="margin-top:2px">${esc(a.competitive?.comment || '')}</div>
            <div class="muted">${esc(a.pricing?.comment || '')}</div>
          </div>
        </div>
      </div>
      <div class="divider"></div>
      <b style="font-size:13px">Проверка требований ТЗ</b>
      <div style="margin-top:6px">${(a.requirements || []).map((r) => `
        <div class="req"><div class="req-ico ${r.status}">${r.status === 'met' ? '✓' : r.status === 'partial' ? '≈' : r.status === 'missing' ? '✕' : '?'}</div>
        <div><b>${esc(r.text)}</b><span>${esc(r.comment)}</span>
          ${r.quote ? `<span class="tiny" style="display:block;margin-top:3px;padding:5px 8px;background:#f7f9fc;border-radius:6px;color:var(--ink-3);font-style:italic">«${esc(r.quote)}»</span>` : ''}</div></div>`).join('')}</div>
      ${(a.formal_check || []).length ? `<div class="divider"></div><b style="font-size:13px">Формальная проверка перед подачей</b>
        <div class="stack" style="margin-top:8px">${a.formal_check.map((f) => `<div class="risk medium"><span class="risk-lvl">док</span><span><b>${esc(f.title)}</b> — ${esc(f.detail)}</span></div>`).join('')}</div>` : ''}
      ${(a.risks || []).length ? `<div class="divider"></div><b style="font-size:13px">Риски</b><div style="margin-top:8px">${a.risks.map((r) => `<div class="risk ${r.level}"><span class="risk-lvl">${r.level === 'high' ? 'критично' : r.level === 'medium' ? 'средне' : 'низко'}</span><span>${esc(r.text)}</span></div>`).join('')}</div>` : ''}
      ${(a.red_flags || []).length ? `<div class="divider"></div><b style="font-size:13px">Признаки ограничения конкуренции</b><div style="margin-top:8px" class="stack">${a.red_flags.map((x) => `<div class="risk high"><span class="risk-lvl">flag</span><span>${esc(x)}</span></div>`).join('')}</div>` : ''}
      <div class="divider"></div>
      <div class="split" style="grid-template-columns:1fr 1fr;gap:14px">
        <div><b style="font-size:13px">Что делать дальше</b><ol style="margin:8px 0 0;padding-left:18px;font-size:12.8px;color:var(--ink-2);display:grid;gap:5px">${(a.next_steps || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>
        <div><b style="font-size:13px">Уточнить</b><ul style="margin:8px 0 0;padding-left:18px;font-size:12.8px;color:var(--ink-2);display:grid;gap:5px">${(a.questions || []).length ? (a.questions || []).map((s) => `<li>${esc(s)}</li>`).join('') : '<li>Вопросов нет</li>'}</ul>
        <div class="tiny muted" style="margin-top:8px">${esc(a.margin_comment || '')}</div></div>
      </div>`}`;
    body.querySelector('[data-analyze]')?.addEventListener('click', () => runAnalyze(id));
    body.querySelector('[data-ask]')?.addEventListener('click', () => runAnalyze(id, { question: $('#aiQuestion').value.trim() }));
  }

  if (state.tab === 'tz') {
    body.innerHTML = `
      <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap">
        <button class="btn sm" data-toggle-tz>Показать полный текст ТЗ</button>
        <span class="chip plain">${(t.files || []).length} файлов в пакете</span>
      </div>
      <b style="font-size:13px">Формализованные требования</b>
      <div style="margin-top:6px">${(t.requirements || []).length ? t.requirements.map((r) => {
      const found = (t.analysis?.requirements || []).find((x) => x.text === r.text);
      return `<div class="req"><div class="req-ico ${found?.status || 'unknown'}">${found?.status === 'met' ? '✓' : found?.status === 'partial' ? '≈' : found?.status === 'missing' ? '✕' : '?'}</div>
            <div><b>${esc(r.text)}</b><span>${esc(found?.comment || 'без оценки — запустите ИИ')}</span></div></div>`;
    }).join('') : '<div class="empty">Требования не выделены</div>'}</div>
      <div class="divider"></div>
      <b style="font-size:13px">Описание закупки</b>
      <p class="tiny muted">${esc(t.description || '—')}</p>
      <div id="tzFull" style="display:none;margin-top:10px">
        <b style="font-size:13px">Текст технического задания</b>
        <pre style="white-space:pre-wrap;font-family:inherit;font-size:12.8px;background:#fbfcfe;border:1px solid var(--line-2);border-radius:10px;padding:12px;line-height:1.55;max-height:420px;overflow:auto">${esc(t.tz_text || 'Текст ТЗ не распознан')}</pre>
      </div>`;
    body.querySelector('[data-toggle-tz]')?.addEventListener('click', (e) => {
      const el = $('#tzFull'); el.style.display = el.style.display === 'none' ? 'block' : 'none';
      e.currentTarget.textContent = el.style.display === 'none' ? 'Показать полный текст ТЗ' : 'Скрыть текст ТЗ';
    });
  }

  if (state.tab === 'money') {
    const m = t.margin;
    const e = state.company.economics;
    body.innerHTML = `
      <div class="split" style="grid-template-columns:1fr 1fr;gap:18px">
        <div>
          <div class="margin-big"><b style="color:${m.margin_pct >= m.min_margin_pct ? 'var(--ok)' : 'var(--bad)'}">${m.margin_pct}%</b><span>маржа · ${moneyFull(m.margin)}</span></div>
          <div class="tiny muted" style="margin:2px 0 12px">${esc(m.comment)}</div>
          ${m.lines.map((l) => `<div class="mline"><span>${esc(l.name)}${l.region_factor && l.region_factor !== 1 ? ` <span class="chip plain" style="font-size:10px">×${l.region_factor}</span>` : ''}</span><span class="v">${m.region_factor && l.pct ? '' : ''}${moneyFull(l.value)}</span></div>`).join('')}
          <div class="mline"><span>Итого себестоимость</span><span class="v">${moneyFull(m.cost_total)}</span></div>
          <div class="mline total"><span>Маржа</span><span class="v" style="color:${m.margin >= 0 ? 'var(--ok)' : 'var(--bad)'}">${moneyFull(m.margin)}</span></div>
          <div class="divider"></div>
          <dl class="kv" style="grid-template-columns:1fr auto;font-size:12.8px">
            <dt>Оборотный капитал</dt><dd>${moneyFull(m.working_capital)}</dd>
            <dt>Безубыточная цена (с НДС)</dt><dd>${moneyFull(m.breakeven_price)}</dd>
            <dt>Цена контракта</dt><dd>${moneyFull(m.price)}${m.vat ? ` <span class="muted tiny">(в т.ч. НДС ${money(m.vat)})</span>` : ''}</dd>
          </dl>
        </div>
        <div>
          <b style="font-size:13px">Калькулятор «а если»</b>
          <p class="tiny muted" style="margin:4px 0 12px">Меняйте параметры — маржа пересчитывается запросом к серверу.</p>
          <div class="stack">
            <div><div style="display:flex;justify-content:space-between;font-size:12.5px"><span>Цена контракта</span><b id="pPrice">${moneyFull(m.price)}</b></div>
              <input type="range" id="sPrice" min="${Math.round(m.cost_total * 0.9)}" max="${Math.round(m.price * 1.15)}" step="10000" value="${Math.round(m.price)}"></div>
            <div><div style="display:flex;justify-content:space-between;font-size:12.5px"><span>Материалы, %</span><b id="pMat">${e.material_pct}%</b></div>
              <input type="range" id="sMat" min="20" max="80" value="${e.material_pct}"></div>
            <div><div style="display:flex;justify-content:space-between;font-size:12.5px"><span>Оплата труда, %</span><b id="pLab">${e.labor_pct}%</b></div>
              <input type="range" id="sLab" min="3" max="40" value="${e.labor_pct}"></div>
            <div><div style="display:flex;justify-content:space-between;font-size:12.5px"><span>Накладные, %</span><b id="pOh">${e.overhead_pct}%</b></div>
              <input type="range" id="sOh" min="5" max="35" value="${e.overhead_pct}"></div>
            <div><div style="display:flex;justify-content:space-between;font-size:12.5px"><span>Логистика, %</span><b id="pLog">${e.logistics_pct}%</b></div>
              <input type="range" id="sLog" min="0" max="25" value="${e.logistics_pct}"></div>
          </div>
          <div class="divider"></div>
          <div id="calcOut" class="stack tiny"></div>
        </div>
      </div>`;
    const recalc = async () => {
      const ov = {
        price: +$('#sPrice').value, material_pct: +$('#sMat').value, labor_pct: +$('#sLab').value,
        overhead_pct: +$('#sOh').value, logistics_pct: +$('#sLog').value,
      };
      $('#pPrice').textContent = moneyFull(ov.price); $('#pMat').textContent = ov.material_pct + '%';
      $('#pLab').textContent = ov.labor_pct + '%'; $('#pOh').textContent = ov.overhead_pct + '%'; $('#pLog').textContent = ov.logistics_pct + '%';
      const { margin: nm } = await api('/tenders/' + id + '/margin', { method: 'POST', body: JSON.stringify({ overrides: ov }) });
      $('#calcOut').innerHTML = `
        <div style="display:flex;justify-content:space-between"><span class="muted">Маржа</span><b style="color:${nm.margin_pct >= nm.min_margin_pct ? 'var(--ok)' : 'var(--bad)'}">${nm.margin_pct}% · ${money(nm.margin)}</b></div>
        <div style="display:flex;justify-content:space-between"><span class="muted">Себестоимость</span><b>${money(nm.cost_total)}</b></div>
        <div style="display:flex;justify-content:space-between"><span class="muted">Оборотные средства</span><b>${money(nm.working_capital)}</b></div>
        <div class="muted">${esc(nm.comment)}</div>`;
    };
    ['sPrice', 'sMat', 'sLab', 'sOh', 'sLog'].forEach((sid) => $('#' + sid)?.addEventListener('input', recalc));
    recalc();
  }

  if (state.tab === 'docs') {
    body.innerHTML = `
      <b style="font-size:13px">Файлы закупки</b>
      <div class="stack" style="margin-top:8px">
        ${(t.files || []).length ? t.files.map((f) => `<div style="display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:10px">
          <div style="width:32px;height:32px;border-radius:8px;background:#eef2f7;display:grid;place-items:center;font-size:11px;font-weight:700;color:var(--ink-2)">${esc((f.name.split('.').pop() || '').toUpperCase())}</div>
          <div style="flex:1"><b style="font-size:12.8px">${esc(f.name)}</b><div class="tiny muted">${esc(f.kind || 'документ')} · ${Math.round((f.size || 0) / 1024)} КБ</div></div>
          <a class="chip plain" href="${esc(t.source_url || '#')}" target="_blank" rel="noopener">Открыть на площадке</a>
        </div>`).join('') : '<div class="empty">Файлы не приложены</div>'}
      </div>
      <div class="divider"></div>
      <b style="font-size:13px">Что готовить в заявку</b>
      <ul style="margin:8px 0 0;padding-left:18px;font-size:12.8px;color:var(--ink-2);display:grid;gap:5px">
        ${((t.analysis?.documents_needed) || ['Заявка по форме площадки', 'Сертификаты на продукцию', 'Справка об опыте', 'Выписка ЕГРЮЛ']).map((d) => `<li>${esc(d)}</li>`).join('')}
      </ul>`;
  }

  if (state.tab === 'log') {
    body.innerHTML = `
      <b style="font-size:13px">Заметка по закупке</b>
      <textarea id="note" rows="4" style="width:100%;margin-top:8px;padding:10px;border:1px solid var(--line);border-radius:10px;outline:none" placeholder="Комментарий для команды: что уточнить, кто отвечает, какие риски…">${esc(t.note || '')}</textarea>
      <div style="display:flex;gap:8px;margin-top:8px"><button class="btn primary sm" data-save-note>Сохранить заметку</button></div>
      <div class="divider"></div>
      <b style="font-size:13px">История событий</b>
      <div class="feed" style="margin-top:8px">
        ${(t.events || []).map((e) => `<div class="feed-item"><div class="feed-ico ${e.type}">${e.type === 'ai' ? '✳' : e.type === 'found' ? '⌕' : '•'}</div>
          <div class="feed-main"><b>${esc(e.text)}</b><small>${esc(e.created_at.replace('T', ' ').slice(0, 16))}</small></div></div>`).join('') || '<div class="empty">Событий нет</div>'}
      </div>`;
    body.querySelector('[data-save-note]')?.addEventListener('click', async () => {
      await api('/tenders/' + id, { method: 'PATCH', body: JSON.stringify({ note: $('#note').value }) });
      toast('Заметка сохранена', 'ok');
    });
  }
}

async function runAnalyze(id, opts = {}) {
  const btn = document.querySelector('[data-analyze]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> ИИ работает…'; }
  try {
    const res = await api('/tenders/' + id + '/analyze', { method: 'POST', body: JSON.stringify({ question: opts.question || null, force_llm: true }) });
    if (res.warning) toast(res.warning, res.analysis?.source === 'llm' ? '' : 'err', 7000);
    else if (!opts.silent) toast('Заключение готово', 'ok');
    await renderTender(id);
    state.tab = 'ai';
    renderTab(id);
  } catch (e) {
    toast('Ошибка анализа: ' + e.message, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '✳ Повторить анализ ИИ'; }
  }
}

/* ================= PARSE MODAL ================= */
function openParserModal() {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `
  <div class="modal">
    <div class="modal-head"><h3>Добавить закупку</h3><div style="flex:1"></div><button class="btn ghost sm" data-close>✕</button></div>
    <div class="modal-body">
      <p class="tiny muted" style="margin-top:0">Вставьте ссылку на закупку или текст извещения/ТЗ — парсер вытащит сумму, ОКПД2, сроки и требования, после чего ИИ сразу даст заключение.</p>
      <div class="field"><label>Ссылка на закупку (ЕИС, ЭТП, корпоративный портал)</label>
        <input id="pUrl" placeholder="https://zakupki.gov.ru/epz/order/notice/…"></div>
      <div class="field"><label>или текст извещения / технического задания</label>
        <textarea id="pText" rows="8" placeholder="Вставьте текст закупки: наименование, НМЦК, сроки, требования к сертификатам, условия поставки…"></textarea></div>
      <div class="field"><label>или файл ТЗ (.docx, .pdf, .txt)</label>
        <input type="file" id="pFile" accept=".docx,.pdf,.txt"></div>
      <div class="tiny muted">Демо-режим: ссылки на реальные ЭТП могут требовать авторизации, поэтому надёжнее вставлять текст.</div>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Отмена</button><button class="btn primary" data-run>Распознать и проанализировать</button></div>
  </div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  $$('[data-close]', bg).forEach((b) => b.addEventListener('click', close));
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  $('[data-run]', bg).addEventListener('click', async (e) => {
    const url = $('#pUrl').value.trim();
    const text = $('#pText').value.trim();
    const file = $('#pFile').files[0];
    const bt = e.currentTarget;
    bt.disabled = true; bt.innerHTML = '<span class="spinner"></span> Распознаём…';
    try {
      let res;
      if (file) {
        const fd = new FormData(); fd.append('file', file);
        res = await api('/tenders/parse-file', { method: 'POST', body: fd });
      } else {
        res = await api('/tenders/parse', { method: 'POST', body: JSON.stringify({ url, text }) });
      }
      toast('Закупка распознана: ' + res.tender.title.slice(0, 60), 'ok');
      if (res.note) toast(res.note, '', 6000);
      close();
      await loadTenders();
      location.hash = '#/tender/' + res.tender.id;
    } catch (err) {
      toast(err.message, 'err', 6000);
      bt.disabled = false; bt.textContent = 'Распознать и проанализировать';
    }
  });
}

/* ================= PROFILE ================= */
async function renderProfile() {
  state.draft = JSON.parse(JSON.stringify(state.company || {}));
  const content = $('#content');
  const steps = ['Производство', 'Номенклатура', 'География и опыт', 'Экономика', 'Скоринг ИИ'];
  content.innerHTML = `
  <div class="page-head"><div><h2>Профиль завода</h2><p>Чем точнее профиль, тем точнее ИИ отбирает закупки и считает маржу</p></div>
    <div class="spacer"></div>
    <button class="btn primary" data-save>Сохранить профиль</button></div>
  <div class="steps">${steps.map((s, i) => `<div class="step ${state.profileStep === i + 1 ? 'active' : ''} ${state.company?.onboarding_done ? 'done' : ''}" data-step="${i + 1}"><i>${i + 1}</i>${s}</div>`).join('')}</div>
  <div id="stepBody"></div>`;
  $$('.step').forEach((el) => el.addEventListener('click', () => { state.profileStep = +el.dataset.step; renderProfileStep(); $$('.step').forEach((s) => s.classList.toggle('active', +s.dataset.step === state.profileStep)); }));
  $('[data-save]').addEventListener('click', saveProfile);
  renderProfileStep();
}

function f(path, label, opts = {}) {
  const val = path.split('.').reduce((o, k) => (o || {})[k], state.draft) ?? '';
  const type = opts.type || 'text';
  if (type === 'select') {
    return `<div class="field ${opts.full ? 'full' : ''}"><label>${label}</label><select data-f="${path}">${opts.options.map((o) => `<option value="${esc(o.value ?? o)}" ${String(val) === String(o.value ?? o) ? 'selected' : ''}>${esc(o.label ?? o)}</option>`).join('')}</select>${opts.hint ? `<div class="hint">${opts.hint}</div>` : ''}</div>`;
  }
  if (type === 'textarea') {
    return `<div class="field full"><label>${label}</label><textarea data-f="${path}" rows="${opts.rows || 3}" placeholder="${esc(opts.placeholder || '')}">${esc(val)}</textarea>${opts.hint ? `<div class="hint">${opts.hint}</div>` : ''}</div>`;
  }
  return `<div class="field ${opts.full ? 'full' : ''}"><label>${label}</label><input type="${type}" data-f="${path}" value="${esc(val)}" placeholder="${esc(opts.placeholder || '')}" ${opts.step ? `step="${opts.step}"` : ''}>${opts.hint ? `<div class="hint">${opts.hint}</div>` : ''}</div>`;
}

function renderProfileStepBase() {
  const d = state.draft;
  const body = $('#stepBody');
  const step = state.profileStep;
  const regions = state.catalog?.regions || [];
  const cats = state.catalog?.categories || [];

  if (step === 1) {
    body.innerHTML = `<div class="card"><div class="card-body">
      <b>Основные данные</b><p class="tiny muted" style="margin:4px 0 14px">Эти данные попадают в оценку опыта и в заявки.</p>
      <div class="form-grid">
        ${f('name', 'Название завода', { placeholder: 'ООО «ПромАрматура»' })}
        ${f('inn', 'ИНН', { placeholder: '5260000000' })}
        ${f('region', 'Регион базы', { type: 'select', options: [{ value: '', label: '— выберите —' }, ...regions] })}
        ${f('site', 'Сайт', { placeholder: 'zavod.ru' })}
        ${f('contact', 'Контакт для закупок', { placeholder: 'Иванов И.И., +7…' })}
        ${f('experience_years', 'Опыт работы, лет', { type: 'number' })}
        ${f('lead_days', 'Производственный цикл, дней', { type: 'number', hint: 'Учитывается при оценке сроков поставки' })}
        ${f('max_order_sum', 'Максимальная сумма заказа, ₽', { type: 'number', hint: 'Выше этой суммы закупки помечаются как рискованные' })}
        ${f('min_order_sum', 'Минимальная сумма заказа, ₽', { type: 'number' })}
        ${f('capacity_note', 'Мощности и ограничения', { full: true, type: 'textarea', placeholder: '2 линии мехобработки, литьё ЧПУ, покраска…' })}
        ${f('references', 'Ключевые референсы', { full: true, type: 'textarea', placeholder: 'Газпром, Т Плюс, Водоканалы — 12 контрактов за 3 года' })}
      </div></div></div>`;
  }

  if (step === 2) {
    body.innerHTML = `<div class="card"><div class="card-body">
      <b>Направления производства</b><p class="tiny muted" style="margin:4px 0 12px">Отметьте, что производите. ИИ использует это для отбора по ОКПД2 и ключевым словам в ТЗ.</p>
      <input id="catSearch" placeholder="Поиск направления: мебель, клининг, кабель, продукты…" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:9px;outline:none;margin-bottom:10px">
      <div class="tiny muted" style="margin-bottom:8px">Выбрано: <b id="catCount">${(d.categories || []).length}</b> из ${cats.length}. Нет вашей ниши — просто опишите продукцию ниже, поиск построится по ней.</div>
      ${[...new Set(cats.map((c) => c.group || 'Прочее'))].map((g) => `<div class="cat-group" data-group="${esc(g)}">
        <b style="display:block;font-size:13px;margin:12px 0 6px">${esc(g)}</b>
        <div class="checks">
        ${cats.filter((c) => (c.group || 'Прочее') === g).map((c) => `<div class="check-card ${(d.categories || []).includes(c.id) ? 'on' : ''}" data-cat="${c.id}" data-search="${esc((c.name + ' ' + (c.queries || []).join(' ')).toLowerCase())}">
          <input type="checkbox" ${(d.categories || []).includes(c.id) ? 'checked' : ''} style="margin-top:2px">
          <div><b>${esc(c.name)}</b><small>ОКПД2: ${c.okpd.slice(0, 3).join(', ')}</small></div></div>`).join('')}
        </div></div>`).join('')}
      <div class="divider"></div>
      ${f('products', 'Конкретная продукция (через запятую)', { full: true, type: 'textarea', placeholder: 'задвижки чугунные Ду 50–300, затворы дисковые, краны шаровые, фланцы' })}
      <div id="autoQueries"></div>
      <div class="divider"></div>
      <b style="font-size:13px">Коды ОКПД2</b>
      <p class="tiny muted" style="margin:3px 0 6px">Добавляйте свои коды — совпадение ОКПД2 даёт максимальный вес в скоринге.</p>
      <div style="display:flex;gap:8px"><input id="okpdIn" placeholder="28.14.13" style="flex:1;padding:9px 11px;border:1px solid var(--line);border-radius:9px;outline:none"><button class="btn sm" data-add="okpd">Добавить</button></div>
      <div class="tags">${(d.okpd || []).map((x) => `<span class="tag"><b>${esc(x)}</b><span class="x" data-del="okpd" data-val="${esc(x)}">✕</span></span>`).join('') || '<span class="tiny muted">Пока пусто</span>'}</div>
      <div class="divider"></div>
      <b style="font-size:13px">Сертификаты и допуски</b>
      <div style="display:flex;gap:8px;margin-top:6px"><input id="certIn" placeholder="ТР ТС 010/2011" style="flex:1;padding:9px 11px;border:1px solid var(--line);border-radius:9px;outline:none"><button class="btn sm" data-add="certificates">Добавить</button></div>
      <div class="tags">${(d.certificates || []).map((x) => `<span class="tag"><b>${esc(x)}</b><span class="x" data-del="certificates" data-val="${esc(x)}">✕</span></span>`).join('') || '<span class="tiny muted">Пока пусто</span>'}</div>
      <div class="divider"></div>
      <b style="font-size:13px">Лицензии, СРО, аккредитации</b>
      <div style="display:flex;gap:8px;margin-top:6px"><input id="licIn" placeholder="СРО на монтаж" style="flex:1;padding:9px 11px;border:1px solid var(--line);border-radius:9px;outline:none"><button class="btn sm" data-add="licenses">Добавить</button></div>
      <div class="tags">${(d.licenses || []).map((x) => `<span class="tag"><b>${esc(x)}</b><span class="x" data-del="licenses" data-val="${esc(x)}">✕</span></span>`).join('') || '<span class="tiny muted">Пока пусто</span>'}</div>
    </div></div>`;
    $$('[data-cat]').forEach((el) => el.addEventListener('click', (ev) => {
      ev.preventDefault();
      const id = el.dataset.cat;
      const arr = state.draft.categories || (state.draft.categories = []);
      const i = arr.indexOf(id);
      if (i >= 0) arr.splice(i, 1); else arr.push(id);
      el.classList.toggle('on');
      const cb = el.querySelector('input'); if (cb) cb.checked = arr.includes(id);
    }));
    const cc = document.getElementById('catCount');
    $$('[data-cat]').forEach((el) => el.addEventListener('click', () => { if (cc) cc.textContent = (state.draft.categories || []).length; }));
    document.getElementById('catSearch')?.addEventListener('input', (ev) => {
      const q = ev.target.value.trim().toLowerCase();
      $$('[data-cat]').forEach((el) => { el.style.display = !q || el.dataset.search.includes(q) ? '' : 'none'; });
      $$('.cat-group').forEach((g) => { g.style.display = [...g.querySelectorAll('[data-cat]')].some((el) => el.style.display !== 'none') ? '' : 'none'; });
    });
    [['okpd', 'okpdIn'], ['certificates', 'certIn'], ['licenses', 'licIn']].forEach(([key, inputId]) => {
      const add = () => {
        const el = $('#' + inputId); const v = el.value.trim(); if (!v) return;
        state.draft[key] = state.draft[key] || [];
        if (!state.draft[key].includes(v)) state.draft[key].push(v);
        el.value = ''; renderProfileStep();
      };
      body.querySelector(`[data-add="${key}"]`)?.addEventListener('click', add);
      $('#' + inputId)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    });
    $$('[data-del]', body).forEach((el) => el.addEventListener('click', () => {
      const k = el.dataset.del; state.draft[k] = (state.draft[k] || []).filter((x) => x !== el.dataset.val); renderProfileStep();
    }));
  }

  if (step === 3) {
    body.innerHTML = `<div class="card"><div class="card-body">
      <b>География поставок</b><p class="tiny muted" style="margin:4px 0 12px">Отметьте регионы, куда реально возите. Остальные закупки получат меньший вес и удорожание логистики.</p>
      <div class="checks" style="max-height:340px;overflow:auto;padding-right:4px">
        ${regions.map((r) => `<div class="check-card ${(d.delivery_regions || []).includes(r) ? 'on' : ''}" data-reg="${esc(r)}">
          <input type="checkbox" ${(d.delivery_regions || []).includes(r) ? 'checked' : ''} style="margin-top:2px"><div><b>${esc(r)}</b></div></div>`).join('')}
      </div>
      <div style="display:flex;gap:8px;margin-top:10px"><button class="btn sm" data-selall>Выбрать все</button><button class="btn sm" data-clear>Снять все</button></div>
    </div></div>`;
    $$('[data-reg]').forEach((el) => el.addEventListener('click', (ev) => {
      ev.preventDefault();
      const r = el.dataset.reg;
      const arr = state.draft.delivery_regions || (state.draft.delivery_regions = []);
      const i = arr.indexOf(r); if (i >= 0) arr.splice(i, 1); else arr.push(r);
      el.classList.toggle('on'); const cb = el.querySelector('input'); if (cb) cb.checked = arr.includes(r);
    }));
    body.querySelector('[data-selall]')?.addEventListener('click', () => { state.draft.delivery_regions = [...regions]; renderProfileStep(); });
    body.querySelector('[data-clear]')?.addEventListener('click', () => { state.draft.delivery_regions = []; renderProfileStep(); });
  }

  if (step === 4) {
    const e = d.economics || {};
    body.innerHTML = `<div class="card"><div class="card-body">
      <b>Экономика сделки</b><p class="tiny muted" style="margin:4px 0 14px">Эти проценты ИИ применяет к цене каждой закупки, чтобы посчитать маржу и безубыточную цену.</p>
      <div class="form-grid">
        ${f('economics.tax_mode', 'Налоговый режим', { type: 'select', options: [{ value: 'vat', label: 'ОСНО (с НДС 20%)' }, { value: 'usn', label: 'УСН (без НДС, 6% с оборота)' }] })}
        ${f('economics.material_pct', 'Доля материалов, %', { type: 'number' })}
        ${f('economics.labor_pct', 'Оплата труда, %', { type: 'number' })}
        ${f('economics.overhead_pct', 'Накладные расходы, %', { type: 'number' })}
        ${f('economics.logistics_pct', 'Логистика (база), %', { type: 'number', hint: 'Умножается на коэффициент удалённости региона' })}
        ${f('economics.bg_rate_pct', 'Стоимость банковской гарантии, % годовых', { type: 'number', step: '0.1' })}
        ${f('economics.risk_reserve_pct', 'Резерв на риски и штрафы, %', { type: 'number' })}
        ${f('economics.min_margin_pct', 'Минимальная маржа, %', { type: 'number', hint: 'Ниже — ИИ рекомендует отказаться' })}
        ${f('economics.target_margin_pct', 'Целевая маржа, %', { type: 'number' })}
      </div>
      <div class="divider"></div>
      <div class="tiny muted">Проверка: при цене 10 млн ₽ и ваших настройках себестоимость ≈ <b id="simCost">—</b>, маржа ≈ <b id="simMargin">—</b>.</div>
    </div></div>`;
    const sim = () => {
      const price = 10_000_000;
      const net = (d.economics?.tax_mode === 'usn') ? price : price / 1.2;
      const sumPct = ['material_pct', 'labor_pct', 'overhead_pct', 'logistics_pct'].reduce((s, k) => s + Number(d.economics?.[k] || 0), 0);
      const cost = net * sumPct / 100 + net * Number(d.economics?.risk_reserve_pct || 0) / 100;
      const m = net - cost; const pct = net ? (m / net * 100) : 0;
      $('#simCost').textContent = money(cost); $('#simMargin').textContent = money(m) + ' (' + pct.toFixed(1) + '%)';
    };
    sim();
    $$('[data-f]', body).forEach((el) => el.addEventListener('input', sim));
  }

  if (step === 5) {
    const s = d.scoring || {};
    body.innerHTML = `<div class="card"><div class="card-body">
      <b>Веса скоринга</b><p class="tiny muted" style="margin:4px 0 14px">Как ИИ взвешивает факторы при оценке соответствия закупки вашему заводу.</p>
      <div class="stack" style="max-width:520px">
        ${[['w_okpd', 'Совпадение ОКПД2'], ['w_keywords', 'Совпадение по ТЗ'], ['w_sum', 'Объём к мощности'], ['w_region', 'География'], ['w_deadline', 'Сроки'], ['w_certificates', 'Сертификаты']].map(([k, n]) => `
          <div><div style="display:flex;justify-content:space-between;font-size:12.5px"><span>${n}</span><b id="w_${k}">${s[k] ?? 10}</b></div>
          <input type="range" min="0" max="50" value="${s[k] ?? 10}" data-w="${k}"></div>`).join('')}
      </div>
      <div class="divider"></div>
      <b style="font-size:13px">Порог автозапуска ИИ</b>
      <p class="tiny muted" style="margin:3px 0 6px">Закупки с соответствием ниже порога не отправляются в LLM (экономия токенов) — им даётся быстрый расчёт.</p>
      <div style="display:flex;gap:10px;align-items:center;max-width:420px">
        <input type="range" min="20" max="90" value="${state.ai?.match_threshold || 55}" id="thr" style="flex:1"><b id="thrV">${state.ai?.match_threshold || 55}</b>
      </div>
    </div></div>`;
    $$('[data-w]', body).forEach((el) => el.addEventListener('input', () => {
      const k = el.dataset.w; state.draft.scoring = state.draft.scoring || {}; state.draft.scoring[k] = +el.value;
      $('#w_' + k).textContent = el.value;
    }));
    $('#thr')?.addEventListener('input', (e) => { $('#thrV').textContent = e.target.value; state.pendingThreshold = +e.target.value; });
  }
}

function collectDraft() {
  $$('[data-f]').forEach((el) => {
    const path = el.dataset.f.split('.');
    let o = state.draft;
    for (let i = 0; i < path.length - 1; i++) { o[path[i]] = o[path[i]] || {}; o = o[path[i]]; }
    const key = path[path.length - 1];
    let v = el.value;
    if (el.type === 'number') v = v === '' ? 0 : Number(v);
    o[key] = v;
  });
  return state.draft;
}

async function saveProfile() {
  const draft = collectDraft();
  draft.onboarding_done = true;
  try {
    if (state.pendingThreshold) {
      await api('/ai/settings', { method: 'PUT', body: JSON.stringify({ match_threshold: state.pendingThreshold }) });
      state.ai = (await api('/ai/settings')).settings;
      state.pendingThreshold = null;
    }
    const res = await api('/company', { method: 'PUT', body: JSON.stringify(draft) });
    state.company = res.company;
    if (res.autosearch_started) {
      toast(`Профиль сохранён. Ищу закупки по ${res.queries.length} запросам — новые появятся в ленте через пару минут`, 'ok', 7000);
      setTimeout(async () => { try { await loadTenders(); if (location.hash.startsWith('#/tenders')) await refreshTenders(); } catch (e) { /* тихо */ } }, 45000);
    } else {
      toast('Профиль сохранён — пересчитываю оценки закупок', 'ok');
    }
    await loadTenders();
    renderShell();
    location.hash = '#/tenders';
  } catch (e) { toast('Ошибка сохранения: ' + e.message, 'err'); }
}

/* ================= AI SETTINGS ================= */
async function renderAiSettings() {
  const { settings } = await api('/ai/settings');
  state.ai = settings;
  const presets = state.presets;
  const content = $('#content');
  if (settings.shared) {
    content.innerHTML = `
  <div class="page-head"><div><h2>ИИ-аналитик</h2><p>ИИ уже подключён — ничего настраивать не нужно</p></div>
    <div class="spacer"></div><button class="btn primary" data-save>Сохранить</button></div>
  <div class="split">
    <div class="card"><div class="card-body stack">
      <div style="display:flex;gap:9px;align-items:center"><span class="dot ${settings.api_key_set ? 'on' : 'off'}"></span>
        <b>${settings.api_key_set ? 'ИИ-аналитик работает' : 'ИИ-аналитик временно недоступен'}</b></div>
      <div class="tiny muted">${settings.api_key_set
        ? 'Сервис сам читает ТЗ, ищет «заточки» под конкретного поставщика, оценивает конкуренцию и даёт рекомендацию «идти / не идти». Ключи и подключения не нужны — всё входит в подписку.'
        : 'Пока работает базовый режим: подбор, проверка требований и расчёт маржи. Полный ИИ-разбор включится автоматически — от вас ничего не требуется.'}</div>
      <div class="form-grid" style="margin-top:6px">
        <div class="field"><label>Порог автоанализа (%)</label><input id="aThr" type="number" min="0" max="100" value="${settings.match_threshold}">
          <div class="hint">ИИ разбирает закупки, которые подходят вашему заводу не меньше чем на этот процент.</div></div>
        <div class="field full"><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="aAuto" ${settings.auto_analyze ? 'checked' : ''} style="width:auto"> Автоматически разбирать новые подходящие закупки</label></div>
      </div>
    </div></div>
  </div>`;
    $('[data-save]').addEventListener('click', async () => {
      await api('/ai/settings', { method: 'PUT', body: JSON.stringify({ match_threshold: +$('#aThr').value, auto_analyze: $('#aAuto').checked }) });
      toast('Сохранено', 'ok');
      state.ai = (await api('/ai/settings')).settings;
    });
    return;
  }
  content.innerHTML = `
  <div class="page-head"><div><h2>Настройки ИИ</h2><p>Подключение общее для всего сервиса: ключ вводите только вы, клиенты пользуются им автоматически</p></div>
    <div class="spacer"></div><button class="btn" data-test>Проверить подключение</button><button class="btn primary" data-save>Сохранить</button></div>
  <div class="split">
    <div class="card"><div class="card-body">
      <b>Модель</b>
      <div class="form-grid" style="margin-top:12px">
        <div class="field"><label>Провайдер</label>
          <select id="aProvider">${Object.entries(presets).map(([k, v]) => `<option value="${k}" ${settings.provider === k ? 'selected' : ''}>${esc({ openai: 'OpenAI', deepseek: 'DeepSeek', openrouter: 'OpenRouter (агрегатор)', anthropic: 'Anthropic', gemini: 'Google Gemini', gigachat: 'GigaChat (Сбер)', custom: 'Свой / self-hosted' }[k] || k)}</option>`).join('')}</select>
          <div class="hint">OpenRouter удобен: один ключ даёт доступ к Claude, GPT, Gemini, Qwen.</div>
        </div>
        <div class="field"><label>Модель</label><input id="aModel" list="modelList" value="${esc(settings.model || '')}">
          <datalist id="modelList">${(presets[settings.provider]?.models || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist></div>
        <div class="field full"><label>Base URL</label><input id="aBase" value="${esc(settings.base_url || '')}" placeholder="https://api.openai.com/v1">
          <div class="hint">Для self-hosted (vLLM, Ollama, LM Studio) укажите свой адрес — используется OpenAI-совместимый протокол.</div></div>
        <div class="field full"><label>API-ключ</label><input id="aKey" type="password" placeholder="${settings.api_key_set ? 'ключ сохранён (' + esc(settings.api_key_hint) + ') — оставьте пустым, чтобы не менять' : 'вставьте ключ'}">
          <div class="hint">Ключ хранится в базе на сервере и никогда не отдаётся в браузер.</div></div>
        <div class="field"><label>Температура</label><input id="aTemp" type="number" step="0.1" min="0" max="1" value="${settings.temperature}"></div>
        <div class="field"><label>Порог автозапуска ИИ (%)</label><input id="aThr" type="number" min="0" max="100" value="${settings.match_threshold}"></div>
        <div class="field full"><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="aAuto" ${settings.auto_analyze ? 'checked' : ''} style="width:auto"> Автоматически анализировать новые закупки</label></div>
      </div>
    </div></div>
    <div class="stack">
      <div class="card"><div class="card-head">Статус</div><div class="card-body stack">
        <div style="display:flex;gap:9px;align-items:center"><span class="dot ${settings.api_key_set ? 'on' : 'off'}"></span>
          <b>${settings.api_key_set ? 'Ключ задан' : 'Ключ не задан'}</b></div>
        <div class="tiny muted">Без ключа система работает в базовом режиме: скоринг, проверка требований и расчёт маржи считаются встроенным движком. С ключом добавляется чтение ТЗ, поиск «заточек», оценка конкуренции и рекомендации.</div>
        <div id="testOut" class="tiny"></div>
      </div></div>
      <div class="card"><div class="card-head">Где взять ключ</div><div class="card-body tiny muted" style="display:grid;gap:7px">
        <div><b style="color:var(--ink)">OpenAI</b> — platform.openai.com → API keys</div>
        <div><b style="color:var(--ink)">DeepSeek</b> — platform.deepseek.com (самое дешёвое для объёмов)</div>
        <div><b style="color:var(--ink)">Google Gemini</b> — aistudio.google.com/apikey</div>
        <div><b style="color:var(--ink)">OpenRouter</b> — openrouter.ai/keys (Claude/GPT/Gemini одним ключом)</div>
        <div><b style="color:var(--ink)">Anthropic</b> — console.anthropic.com</div>
        <div><b style="color:var(--ink)">GigaChat</b> — требует OAuth-авторизацию, для РФ-контура</div>
        <div style="margin-top:4px">Если данные не должны уходить за границу — поднимите локальную модель (Ollama/vLLM) и укажите её Base URL.</div>
      </div></div>
    </div>
  </div>`;
  $('#aProvider').addEventListener('change', (e) => {
    const p = presets[e.target.value];
    if (p) { $('#aBase').value = p.base_url; $('#aModel').value = p.model; $('#modelList').innerHTML = (p.models || []).map((m) => `<option value="${esc(m)}">`).join(''); }
  });
  $('[data-save]').addEventListener('click', async () => {
    const payload = {
      provider: $('#aProvider').value, model: $('#aModel').value, base_url: $('#aBase').value,
      temperature: +$('#aTemp').value, match_threshold: +$('#aThr').value, auto_analyze: $('#aAuto').checked,
    };
    const key = $('#aKey').value.trim();
    if (key) payload.api_key = key;
    await api('/ai/settings', { method: 'PUT', body: JSON.stringify(payload) });
    toast('Настройки ИИ сохранены', 'ok');
    state.ai = (await api('/ai/settings')).settings;
    renderShell(); location.hash = '#/ai';
  });
  $('[data-test]').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner dark"></span> Проверяем…';
    const out = $('#testOut');
    try {
      const r = await api('/ai/test', { method: 'POST' });
      out.innerHTML = r.ok ? `<span style="color:var(--ok)">✓ Модель ответила: «${esc(r.answer)}» (${esc(r.model)})</span>`
        : `<span style="color:var(--bad)">✕ ${esc(r.error)}</span>`;
    } catch (err) { out.innerHTML = `<span style="color:var(--bad)">✕ ${esc(err.message)}</span>`; }
    b.disabled = false; b.textContent = 'Проверить подключение';
  });
}

/* ================= ANALYTICS ================= */
async function renderAnalytics() {
  const stats = await api('/stats');
  const content = $('#content');
  const t = stats.totals;
  const platforms = Object.entries(stats.by_platform).sort((a, b) => b[1].count - a[1].count);
  const maxSum = Math.max(1, ...platforms.map(([, v]) => v.sum));
  const stages = state.catalog?.stages || [];
  const stageCount = {};
  state.tenders.forEach((x) => { stageCount[x.stage] = (stageCount[x.stage] || 0) + 1; });
  content.innerHTML = `
  <div class="page-head"><div><h2>Аналитика</h2><p>Эффективность мониторинга и работы с воронкой</p></div></div>
  <div class="grid kpis">
    <div class="kpi accent"><div class="lbl">Всего закупок</div><div class="val">${t.tenders}</div><div class="sub">в мониторинге ${Object.keys(stats.by_platform).length} площадок</div></div>
    <div class="kpi good"><div class="lbl">Сумма по «идём»</div><div class="val">${money(t.sum_go)}</div><div class="sub">${t.go} закупок</div></div>
    <div class="kpi"><div class="lbl">В работе</div><div class="val">${money(t.pipeline_sum)}</div><div class="sub">подготовка и поданные заявки</div></div>
    <div class="kpi"><div class="lbl">Выиграно</div><div class="val">${money(t.won_sum)}</div><div class="sub">win rate ${t.win_rate}%</div></div>
  </div>
  <div style="height:14px"></div>
  <div class="split">
    <div class="card"><div class="card-head">Закупки по площадкам</div><div class="card-body bars">
      ${platforms.map(([k, v]) => `<div>
        <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px"><span>${esc(k)}</span><span class="muted">${v.count} · ${money(v.sum)} · «идём» ${v.go}</span></div>
        <div class="bar"><i style="width:${(v.sum / maxSum) * 100}%"></i></div></div>`).join('')}
    </div></div>
    <div class="stack">
      <div class="card"><div class="card-head">Воронка по этапам</div><div class="card-body">
        ${stages.map((s) => `<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
          <span style="width:110px;font-size:12.5px">${esc(s.name)}</span>
          <div class="progress" style="flex:1"><i style="width:${((stageCount[s.id] || 0) / Math.max(1, state.tenders.length)) * 100}%"></i></div>
          <b style="width:24px;text-align:right;font-size:12.5px">${stageCount[s.id] || 0}</b></div>`).join('')}
      </div></div>
      <div class="card"><div class="card-head">Распределение вердиктов</div><div class="card-body">
        <div style="display:flex;height:26px;border-radius:8px;overflow:hidden;margin-bottom:10px">
          ${[['go', t.go, '#047857'], ['consider', t.consider, '#b45309'], ['no_go', t.no_go, '#b91c1c'], ['none', t.tenders - t.analyzed, '#cbd5e1']].map(([k, v, c]) => `<div style="width:${(v / Math.max(1, t.tenders)) * 100}%;background:${c}" title="${k}: ${v}"></div>`).join('')}
        </div>
        <div class="tiny" style="display:grid;gap:5px">
          <div style="display:flex;justify-content:space-between"><span>✓ Идём</span><b>${t.go}</b></div>
          <div style="display:flex;justify-content:space-between"><span>≈ Спорно</span><b>${t.consider}</b></div>
          <div style="display:flex;justify-content:space-between"><span>✕ Не идём</span><b>${t.no_go}</b></div>
          <div style="display:flex;justify-content:space-between"><span>— Без анализа</span><b>${t.tenders - t.analyzed}</b></div>
        </div>
      </div></div>
    </div>
  </div>
  <div style="height:14px"></div>
  <div class="card"><div class="card-head">Топ возможностей</div><div class="card-body" style="padding:0">
    <div class="table-wrap"><table class="t"><thead><tr><th></th><th>Закупка</th><th>Сумма</th><th>Маржа</th><th>Вердикт</th><th>Дедлайн</th></tr></thead>
    <tbody>${stats.top.map(tenderRow).join('') || '<tr><td colspan="6"><div class="empty">Нет данных</div></td></tr>'}</tbody></table></div>
  </div></div>`;
  bindCommon(content);
}

/* ================= SYNC / MASS ANALYZE ================= */
async function scanPlatforms() {
  const btn = $('[data-act="scan"]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner dark"></span> Сканируем…'; }
  try {
    const r = await api('/sync', { method: 'POST', body: JSON.stringify({}) });
    toast(r.count ? `Мониторинг: найдено ${r.count} новых закупок` : 'Новых закупок не найдено — лента актуальна', r.count ? 'ok' : '', 5000);
    await loadTenders();
    route();
  } catch (e) { toast('Ошибка сканирования: ' + e.message, 'err'); }
  finally { if (btn) { btn.disabled = false; btn.innerHTML = '⟳ Сканировать площадки'; } }
}

async function analyzeNew() {
  const btn = $('[data-act="analyze-new"]');
  await loadTenders();
  const un = state.tenders.filter((t) => !t.analysis);
  if (!un.length) { toast('Все закупки уже проанализированы'); return; }
  const limit = Math.min(un.length, 6);
  if (btn) { btn.disabled = true; }
  let done = 0;
  for (const t of un.slice(0, limit)) {
    if (btn) btn.innerHTML = `<span class="spinner"></span> Анализ ${done + 1}/${limit}…`;
    try { await api('/tenders/' + t.id + '/analyze', { method: 'POST', body: JSON.stringify({ force_llm: true }) }); } catch (e) { }
    done++;
  }
  toast(`ИИ обработал ${done} закупок`, 'ok');
  if (btn) { btn.disabled = false; btn.innerHTML = '✳ Проанализировать новые'; }
  await loadTenders();
  route();
}


/* ================= SOURCES (реальный сбор данных) ================= */
async function renderSourcesBase() {
  const content = $('#content');
  content.innerHTML = `<div class="page-head"><div><h2>Источники данных</h2><p>Реальный сбор закупок: ЕИС, выгрузки ЭТП, API площадок</p></div></div>
    <div class="card"><div class="card-body"><div class="skel" style="height:220px"></div></div></div>`;
  const [{ sources, schedule }, logsRes, notifyRes] = await Promise.all([
    api('/sources'), api('/logs'), api('/notify'),
  ]);
  state.sources = sources; state.schedule = schedule; state.notify = notifyRes.notify;
  content.innerHTML = `
  <div class="page-head">
    <div><h2>Источники данных</h2><p>Сбор закупок из ЕИС и выгрузок площадок, автоотсев ИИ и уведомления</p></div>
    <div class="spacer"></div>
    <button class="btn" data-check>Проверить доступность площадок</button>
    <button class="btn primary" data-run>⟳ Собрать сейчас</button>
  </div>

  <div class="split">
    <div class="stack">
      <div class="card">
        <div class="card-head">Источники</div>
        <div class="card-body stack" id="srcList">
          ${(sources || []).map((src) => `
            <div class="card" style="box-shadow:none;border-color:${src.enabled ? 'var(--brand-2)' : 'var(--line)'};background:${src.enabled ? 'var(--brand-soft)' : '#fff'}">
              <div class="card-body" style="padding:13px 14px">
                <div style="display:flex;gap:10px;align-items:flex-start">
                  <input type="checkbox" data-src-toggle="${src.id}" ${src.enabled ? 'checked' : ''} style="margin-top:3px;width:auto">
                  <div style="flex:1;min-width:0">
                    <b style="font-size:13.5px">${esc(src.name)}</b>
                    <div class="tiny muted" style="margin-top:2px">${esc(src.note || '')}</div>
                    ${src.type === 'eis_search' ? `
                      <div style="margin-top:8px;display:grid;gap:6px">
                        <input data-src-field="${src.id}:keywords" value="${esc((src.params.keywords || []).join(', '))}" placeholder="Ключевые слова через запятую: задвижка, затвор, арматура" style="width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font-size:12.5px">
                        <div style="display:flex;gap:6px;align-items:center">
                          <span class="tiny muted" style="white-space:nowrap">Страниц</span>
                          <input type="number" data-src-field="${src.id}:pages" value="${src.params.pages || 2}" min="1" max="5" style="width:80px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font-size:12.5px" title="Страниц выдачи">
                          <span class="tiny muted" style="white-space:nowrap">Мин. сумма, ₽</span>
                          <input type="number" data-src-field="${src.id}:min_sum" value="${src.params.min_sum || 0}" style="flex:1;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font-size:12.5px" title="Мин. сумма закупки, ₽">
                        </div>
                        <input data-src-field="${src.id}:proxy" value="${esc(src.params.proxy || '')}" placeholder="Прокси для ЕИС (если сервер зарубежный): http://185.10.10.10:8888" style="width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font-size:12.5px">
                      </div>` : ''}
                    ${src.type === 'etp_api' ? `
                      <div style="margin-top:8px;display:grid;gap:6px">
                        <input data-src-field="${src.id}:url" value="${esc(src.params.url || '')}" placeholder="https://api.etp.ru/v1/purchases?status=active" style="width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font-size:12.5px">
                        <input data-src-field="${src.id}:token" value="${esc(src.params.token || '')}" placeholder="Bearer-токен площадки" style="width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font-size:12.5px">
                      </div>` : ''}
                    ${src.type === 'files_watch' ? `
                      <div class="tiny" style="margin-top:8px">Папка <code>${esc(state.logs?.inbox_path || 'inbox')}</code> — файлы обрабатываются автоматически. Можно загрузить прямо здесь:
                        <div style="margin-top:7px;display:flex;gap:7px;align-items:center;flex-wrap:wrap">
                          <input type="file" id="ingestFile" accept=".xml,.csv,.txt,.zip" style="font-size:12px">
                          <button class="btn sm" data-upload>Загрузить и разобрать</button>
                        </div>
                      </div>` : ''}
                  </div>
                </div>
              </div>
            </div>`).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-head">Расписание и уведомления</div>
        <div class="card-body">
          <div class="form-grid">
            <div class="field"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="schEnabled" ${schedule.enabled ? 'checked' : ''} style="width:auto"> Автоматический сбор по расписанию</label></div>
            <div class="field"><label>Интервал, минут</label><input type="number" id="schInterval" min="5" value="${schedule.interval_minutes || 60}"></div>
            <div class="field"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="schNotify" ${schedule.notify_new ? 'checked' : ''} style="width:auto"> Уведомлять о новых закупках</label></div>
            <div class="field"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="schAnalyze" ${schedule.auto_analyze ? 'checked' : ''} style="width:auto"> Автоматически отсеивать через ИИ</label></div>
            <div class="field"><label>Telegram: токен бота</label><input type="password" id="tgToken" placeholder="${state.notify.telegram_token_set ? 'токен сохранён — оставьте пустым' : '123456789:AAH...'}"></div>
            <div class="field"><label>Telegram: chat_id</label><input id="tgChat" value="${esc(state.notify.telegram_chat_hint || state.notify.telegram_chat || '')}" placeholder="например 123456789 или -1001234567890"></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
            <button class="btn primary" data-save-all>Сохранить настройки</button>
            <button class="btn" data-tg-test>Проверить уведомление</button>
          </div>
          <div class="tiny muted" style="margin-top:8px">Бот создаётся в @BotFather, chat_id узнаётся у @userinfobot. Уведомления приходят по закупкам с вердиктом «идём».</div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">Журнал сбора</div>
        <div class="card-body" style="padding:0">
          <div class="table-wrap" style="max-height:320px"><table class="t">
            <thead><tr><th>Время</th><th>Источник</th><th>Результат</th><th>Найдено</th><th>Новых</th></tr></thead>
            <tbody>${(logsRes.logs || []).length ? logsRes.logs.map((l) => `<tr>
              <td class="tiny nowrap">${esc((l.created_at || '').replace('T', ' ').slice(5, 16))}</td>
              <td class="tiny">${esc(l.source_id)}</td>
              <td class="tiny" style="color:${l.status === 'ok' ? 'var(--ok)' : l.status === 'error' ? 'var(--bad)' : 'var(--warn)'}">${esc(l.message)}</td>
              <td class="num">${l.found}</td><td class="num">${l.added}</td></tr>`).join('')
              : '<tr><td colspan="5"><div class="empty">Пока не было запусков</div></td></tr>'}</tbody>
          </table></div>
        </div>
      </div>
    </div>

    <div class="stack">
      <div class="card">
        <div class="card-head">Как это работает</div>
        <div class="card-body tiny muted" style="display:grid;gap:9px">
          <div><b style="color:var(--ink)">1. ЕИС (44-ФЗ и 223-ФЗ)</b> — официальный источник. Живой поиск работает с российского IP: zakupki.gov.ru блокирует зарубежные адреса.</div>
          <div><b style="color:var(--ink)">2. Выгрузки ЭТП</b> — экспорт Excel/CSV с Росэлторга, B2B-Center, ЭТП ГПБ, ТЭК-Торга загружается сюда же и разбирается автоматически.</div>
          <div><b style="color:var(--ink)">3. XML ЕИС</b> — на карточке закупки на zakupki.gov.ru есть кнопка «Скачать XML». Файл загружается или кладётся в папку inbox.</div>
          <div><b style="color:var(--ink)">4. API площадки</b> — если у вас есть договор и токен, укажите адрес и путь к списку закупок.</div>
          <div style="padding-top:6px;border-top:1px solid var(--line-2)">Дедупликация идёт по паре «площадка + номер закупки», повторы не создаются.</div>
        </div>
      </div>
      <div class="card">
        <div class="card-head">Файлы в inbox</div>
        <div class="card-body">
          ${(logsRes.inbox || []).length ? logsRes.inbox.map((f) => `<div class="tiny" style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px dashed var(--line-2)"><span>${esc(f.name)}</span><span class="muted">${Math.round(f.size / 1024)} КБ</span></div>`).join('')
            : '<div class="tiny muted">Папка пуста. Загрузите XML/CSV — или положите файлы в папку вручную.</div>'}
          <button class="btn sm" data-scan-inbox style="margin-top:10px">Обработать папку</button>
        </div>
      </div>
      <div class="card" id="checkOut" style="display:none">
        <div class="card-head">Доступность площадок</div>
        <div class="card-body" id="checkBody"></div>
      </div>
    </div>
  </div>`;
  bindSources();
}

function bindSources() {
  const readSrc = () => {
    const srcs = JSON.parse(JSON.stringify(state.sources || []));
    $$('[data-src-toggle]').forEach((el) => {
      const s = srcs.find((x) => x.id === el.dataset.srcToggle);
      if (s) s.enabled = el.checked;
    });
    $$('[data-src-field]').forEach((el) => {
      const [id, field] = el.dataset.srcField.split(':');
      const s = srcs.find((x) => x.id === id);
      if (!s) return;
      let v = el.value;
      if (field === 'keywords') v = v.split(',').map((x) => x.trim()).filter(Boolean);
      else if (field === 'pages' || field === 'min_sum') v = Number(v) || 0;
      s.params[field] = v;
    });
    return srcs;
  };
  const saveAll = async (silent) => {
    const payload = {
      sources: readSrc(),
      schedule: {
        enabled: $('#schEnabled').checked,
        interval_minutes: Number($('#schInterval').value) || 60,
        notify_new: $('#schNotify').checked,
        auto_analyze: $('#schAnalyze').checked,
      },
    };
    await api('/sources', { method: 'PUT', body: JSON.stringify(payload) });
    const nPayload = { telegram_chat: $('#tgChat').value.trim() };
    const tok = $('#tgToken').value.trim();
    if (tok) nPayload.telegram_token = tok;
    await api('/notify', { method: 'PUT', body: JSON.stringify(nPayload) });
    if (!silent) toast('Настройки источников сохранены', 'ok');
  };
  $('[data-save-all]')?.addEventListener('click', () => saveAll(false));
  $('[data-run]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner"></span> Собираем…';
    try {
      await saveAll(true);
      const r = await api('/sources/run', { method: 'POST', body: JSON.stringify({ analyze: true }) });
      const errs = (r.results || []).flatMap((x) => (x.errors || []).map((e) => x.source + ': ' + e));
      toast(r.new ? `Собрано новых закупок: ${r.new}, проанализировано: ${r.analyzed}` : 'Новых закупок не найдено',
        r.new ? 'ok' : '', 6000);
      if (errs.length) toast(errs.join(' | '), 'err', 12000);
      await loadTenders();
      await renderSources();
    } catch (err) { toast(err.message, 'err'); b.disabled = false; }
  });
  $('[data-upload]')?.addEventListener('click', async () => {
    const f = $('#ingestFile')?.files?.[0];
    if (!f) { toast('Выберите файл XML, CSV или ZIP', 'err'); return; }
    const fd = new FormData(); fd.append('file', f);
    try {
      const r = await api('/ingest/upload', { method: 'POST', body: fd });
      toast(`Разобрано ${r.recognized}, добавлено новых ${r.added}` + (r.analyzed ? `, отсеяно ИИ ${r.analyzed}` : ''), 'ok', 6000);
      await loadTenders(); await renderSources();
    } catch (e) { toast(e.message, 'err', 8000); }
  });
  $('[data-scan-inbox]')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      const r = await api('/ingest/scan-inbox', { method: 'POST' });
      toast(`Файлов ${(r.files || []).length}, добавлено ${r.added}`, 'ok');
      if ((r.errors || []).length) toast(r.errors.join(' | '), 'err', 8000);
      await loadTenders(); await renderSources();
    } catch (err) { toast(err.message, 'err'); }
  });
  $('[data-check]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.innerHTML = '<span class="spinner dark"></span> Проверяем…';
    try {
      const r = await api('/sources/check');
      $('#checkOut').style.display = '';
      $('#checkBody').innerHTML = r.results.map((x) => `<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px dashed var(--line-2);font-size:12.8px">
        <span>${esc(x.name)}</span>
        <b style="color:${x.ok ? 'var(--ok)' : 'var(--bad)'}">${x.ok ? 'доступен' : (x.status ? 'HTTP ' + x.status : 'нет связи')}</b></div>`).join('')
        + `<div class="tiny muted" style="margin-top:8px">Если ЕИС недоступен — запускайте приложение с российского IP (домашний компьютер или VPS в РФ).</div>`;
    } catch (err) { toast(err.message, 'err'); }
    b.disabled = false; b.textContent = 'Проверить доступность площадок';
  });
  $('[data-tg-test]')?.addEventListener('click', async () => {
    await saveAll(true);
    const r = await api('/notify/test', { method: 'POST' });
    toast(r.ok ? 'Уведомление отправлено — проверьте Telegram' : 'Ошибка: ' + (r.error || 'не настроено'), r.ok ? 'ok' : 'err', 8000);
  });
}



/* ================= BILLING (тариф и оплата) ================= */
/* ================= ПРОВЕРКА ДОПУСКА ================= */
const DOPUSK_STYLE = {
  fail: { bg: '#fdeaea', color: '#b91c1c', ico: '✕', label: 'блокирует' },
  warn: { bg: '#fff4e0', color: '#b26a00', ico: '!', label: 'проверить' },
  info: { bg: '#eef4ff', color: '#1e40af', ico: 'i', label: 'к сведению' },
  ok:   { bg: '#e7f7ee', color: '#0f9d58', ico: '✓', label: 'ок' },
};

function dopuskItem(it) {
  const st = DOPUSK_STYLE[it.status] || DOPUSK_STYLE.info;
  return `<div style="border:1px solid var(--line);border-radius:11px;padding:13px 15px;margin-bottom:9px;background:#fff">
    <div style="display:flex;gap:10px;align-items:flex-start">
      <span style="flex:0 0 auto;width:22px;height:22px;border-radius:50%;background:${st.bg};color:${st.color};
        display:grid;place-items:center;font-size:12px;font-weight:800">${st.ico}</span>
      <div style="min-width:0;flex:1">
        <div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap">
          <b style="font-size:13.5px">${esc(it.title)}</b>
          <span class="tiny" style="background:${st.bg};color:${st.color};padding:1px 7px;border-radius:6px;font-weight:700">${st.label}</span>
        </div>
        <div style="font-size:13px;color:var(--ink2);margin-top:5px;line-height:1.5">${esc(it.what)}</div>
        ${it.why ? `<div class="tiny" style="color:var(--ink3);margin-top:5px;line-height:1.5"><b>Почему важно:</b> ${esc(it.why)}</div>` : ''}
        <div class="tiny" style="display:flex;gap:14px;flex-wrap:wrap;margin-top:7px;color:var(--ink3)">
          ${it.norm ? `<span><b>Норма:</b> ${esc(it.norm)}</span>` : ''}
          ${it.where ? `<span><b>Где смотреть:</b> ${esc(it.where)}</span>` : ''}
        </div>
        ${it.fix ? `<div class="tiny" style="margin-top:6px;color:var(--brand);line-height:1.5"><b>Что сделать:</b> ${esc(it.fix)}</div>` : ''}
        ${it.found ? `<div class="tiny" style="margin-top:6px;padding:7px 9px;background:#f7f9fc;border-radius:7px;color:var(--ink2);font-style:italic">«${esc(it.found).slice(0, 240)}»</div>` : ''}
      </div>
    </div>
  </div>`;
}

function dopuskResult(d) {
  const c = d.counts || {};
  const color = d.verdict === 'blocked' ? 'var(--bad)' : d.verdict === 'attention' ? '#b26a00' : 'var(--ok)';
  const label = d.verdict === 'blocked' ? 'Есть блокирующие пункты' : d.verdict === 'attention' ? 'Нужна проверка' : 'Препятствий нет';
  const anti = d.antidumping ? `
    <div class="card" style="margin-bottom:14px;border-color:${d.antidumping.applies ? '#f6d7a8' : 'var(--line)'}">
      <div class="card-head">Антидемпинг при снижении ${d.antidumping.discount_pct}%</div>
      <div class="card-body">
        ${d.antidumping.applies ? `
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:10px">
          <div><div class="tiny muted">Обеспечение по документации</div><div style="font-size:18px;font-weight:700">${money(d.antidumping.security_now || 0)}</div></div>
          <div><div class="tiny muted">Потребуется при снижении</div><div style="font-size:18px;font-weight:700;color:#b26a00">${money(d.antidumping.security_x15 || 0)}</div></div>
          <div><div class="tiny muted">Дополнительно найти</div><div style="font-size:18px;font-weight:700;color:var(--bad)">${money(d.antidumping.extra_cost || 0)}</div></div>
        </div>` : ''}
        <ul style="margin:0;padding-left:18px;font-size:13px;color:var(--ink2);line-height:1.6">
          ${(d.antidumping.notes || []).map((n) => `<li>${esc(n)}</li>`).join('')}
        </ul>
      </div>
    </div>` : '';
  return `
    <div class="grid kpis" style="margin-bottom:14px;grid-template-columns:repeat(4,1fr)">
      <div class="kpi" style="border-left:3px solid ${color}">
        <div class="lbl">Итог проверки</div>
        <div class="val" style="color:${color};font-size:20px">${label}</div>
        <div class="sub">балл допуска ${d.score} из 100</div>
      </div>
      <div class="kpi"><div class="lbl">Блокирует</div><div class="val" style="color:var(--bad)">${c.fail || 0}</div><div class="sub">отклонят или не успеете</div></div>
      <div class="kpi"><div class="lbl">Проверить</div><div class="val" style="color:#b26a00">${c.warn || 0}</div><div class="sub">формальности и документы</div></div>
      <div class="kpi"><div class="lbl">Пройдено</div><div class="val" style="color:var(--ok)">${(c.ok || 0)}</div><div class="sub">из ${c.total || 0} пунктов</div></div>
    </div>
    ${anti}
    ${(d.items || []).map(dopuskItem).join('')}
    <div class="tiny muted" style="margin-top:12px">${esc(d.disclaimer || '')}</div>`;
}

async function renderDopusk(arg) {
  const content = $('#content');
  const tid = arg ? parseInt(arg, 10) : null;
  content.innerHTML = `<div class="page-head"><div><h2>Проверка допуска</h2>
    <p>Чек-лист перед подачей: почему заявку отклоняют и что проверить</p></div></div>
    <div class="card"><div class="card-body"><div class="skel" style="height:180px"></div></div></div>`;

  let tender = null;
  if (tid) {
    try { tender = await api('/tenders/' + tid); } catch (e) { toast(e.message, 'err'); }
  }
  content.innerHTML = `
  <div class="page-head">
    <div><h2>Проверка допуска</h2>
      <p>${tender ? 'Закупка: ' + esc(tender.tender?.title || '') : 'Вставьте текст ТЗ — проверка по формальным требованиям и рискам'}</p></div>
    <div class="spacer"></div>
    ${tid ? `<a class="btn sm ghost" href="#tender/${tid}">← К закупке</a>` : ''}
  </div>
  <div class="grid" style="grid-template-columns:minmax(0,1fr);gap:14px;margin-bottom:16px">
    <div class="card"><div class="card-body">
      <div class="field"><label>Текст ТЗ или требований</label>
        <textarea id="dpText" style="min-height:120px;font-size:13px" placeholder="Вставьте раздел требований из ТЗ: сроки поставки, обеспечение, сертификаты, нацрежим, оплата">${esc(tender?.tender?.tz_text || tender?.tender?.requirements || '')}</textarea></div>
      <div class="grid" style="grid-template-columns:repeat(4,1fr);gap:10px;margin-top:10px">
        <div class="field"><label>НМЦК, ₽</label><input id="dpSum" type="number" value="${tender?.tender?.sum || ''}" placeholder="4850000"></div>
        <div class="field"><label>Срок поставки, дней</label><input id="dpDays" type="number" value="${tender?.tender?.delivery_days || ''}" placeholder="30"></div>
        <div class="field"><label>Планируемое снижение, %</label><input id="dpDiscount" type="number" value="0" min="0" max="70"></div>
        <div class="field" style="display:flex;align-items:flex-end"><button class="btn primary" data-run-dopusk style="width:100%">Проверить</button></div>
      </div>
      <div class="tiny muted" style="margin-top:4px">Проверка учитывает профиль завода: цикл производства, сертификаты, лимит заказа.</div>
    </div></div>
  </div>
  <div id="dpOut">${tender ? '<div class="skel" style="height:240px"></div>' : ''}</div>`;

  const run = async () => {
    const out = $('#dpOut');
    out.innerHTML = '<div class="skel" style="height:240px"></div>';
    const body = {
      tender_id: tid || null,
      text: $('#dpText').value.trim() || null,
      discount_pct: Number($('#dpDiscount').value || 0),
      sum: Number($('#dpSum').value || 0) || null,
      delivery_days: Number($('#dpDays').value || 0) || null,
    };
    try {
      const d = await api('/dopusk', { method: 'POST', body: JSON.stringify(body) });
      out.innerHTML = dopuskResult(d);
    } catch (e) {
      out.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
  };
  $('[data-run-dopusk]')?.addEventListener('click', run);
  if (tid) run();
}

async function renderBilling() {
  const content = $('#content');
  content.innerHTML = `<div class="page-head"><div><h2>Тариф и оплата</h2></div></div>
    <div class="card"><div class="card-body"><div class="skel" style="height:240px"></div></div></div>`;
  let b;
  try { b = await api('/billing'); } catch (e) { content.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  state.billing = b;
  const paid = (b.plans || []).filter((p) => p.id !== 'trial' && p.id !== 'setup');
  const usedPct = b.limit ? Math.min(100, Math.round((b.used / b.limit) * 100)) : 0;
  const barColor = usedPct >= 100 ? 'var(--bad)' : usedPct >= 80 ? '#d97706' : 'var(--ok)';
  content.innerHTML = `
  <div class="page-head">
    <div><h2>Тариф и оплата</h2><p>Подписка, лимит разборов и счета на оплату</p>${b.test_mode ? '<p style="color:#b45309;font-weight:700">Тестовый режим ЮKassa: только для администратора, тариф не активируется.</p>' : ''}</div>
    <div class="spacer"></div>
    <span class="pill" style="background:${b.expired ? '#fdeaea' : 'var(--brand-soft)'};color:${b.expired ? 'var(--bad)' : 'var(--brand)'};font-size:12.5px;padding:6px 12px">
      ${b.expired ? 'Подписка не активна' : 'Тариф «' + esc(b.plan.name) + '» действует'}</span>
  </div>

  <div class="grid kpis" style="margin-bottom:16px">
    <div class="kpi accent"><div class="lbl">Текущий тариф</div><div class="val" style="font-size:22px">${esc(b.plan.name)}</div>
      <div class="sub">${b.plan.price_month ? money(b.plan.price_month) + ' в месяц' : 'пробный доступ'}</div></div>
    <div class="kpi"><div class="lbl">Разборов в этом месяце</div><div class="val">${b.used} / ${b.limit}</div>
      <div class="sub">осталось ${b.left}</div>
      <div style="margin-top:8px;height:6px;border-radius:4px;background:var(--line-2);overflow:hidden"><div style="height:100%;width:${usedPct}%;background:${barColor}"></div></div></div>
    <div class="kpi ${b.days_left !== null && b.days_left <= 3 ? 'warn' : ''}"><div class="lbl">${b.plan.id === 'trial' ? 'Пробный доступ до' : 'Оплачено до'}</div>
      <div class="val" style="font-size:20px">${(b.plan.id === 'trial' ? b.trial_until : b.plan_until || '').slice(0, 10) || '—'}</div>
      <div class="sub">${b.days_left === null ? '' : 'осталось дней: ' + b.days_left}</div></div>
    <div class="kpi"><div class="lbl">Оплата</div><div class="val" style="font-size:19px">${b.online_enabled ? 'ЮKassa' : 'по счёту'}</div>
      <div class="sub">${b.online_enabled ? 'Онлайн-оплата через ЮKassa' : 'Подтверждение администратором'}</div></div>
  </div>

  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin-bottom:18px">
    ${paid.map((p) => `
      <div class="card ${p.popular ? '' : ''}" style="${p.popular ? 'border-color:#bcd2fb;box-shadow:0 16px 40px -30px rgba(37,99,235,.6)' : ''}">
        <div class="card-body">
          ${p.popular ? '<div class="tiny" style="color:var(--brand);font-weight:700;margin-bottom:4px">Выбирают чаще</div>' : ''}
          <b style="font-size:16px">${esc(p.name)}</b>
          <div style="font-size:23px;font-weight:800;letter-spacing:-.8px;margin:6px 0 2px">${money(p.price_month)}<span class="tiny muted" style="font-weight:600"> /мес</span></div>
          <div class="tiny muted">или ${money(p.price_year)} в год — экономия 17%</div>
          <div class="stack tiny" style="margin:12px 0;display:grid;gap:5px">
            ${(p.features || []).map((f) => `<div style="display:flex;gap:6px"><span style="color:var(--ok);font-weight:800">✓</span><span>${esc(f)}</span></div>`).join('')}
          </div>
          <div style="display:flex;gap:6px;margin-top:10px">
            <button class="btn primary sm" data-pay="${p.id}:month" style="flex:1">${b.online_enabled ? 'Оплатить онлайн' : 'Выставить счёт'}</button>
            <button class="btn sm" data-pay="${p.id}:year" title="Год со скидкой">Год</button>
          </div>
        </div>
      </div>`).join('')}
  </div>

  <div class="split">
    <div class="card">
      <div class="card-head">Счета и платежи</div>
      <div class="card-body" style="padding:0">
        <div class="table-wrap"><table class="t">
          <thead><tr><th>Дата</th><th>Тариф</th><th>Сумма</th><th>Статус</th><th></th></tr></thead>
          <tbody>${(b.payments || []).length ? b.payments.map((p) => `<tr>
            <td class="tiny nowrap">${esc((p.created_at || '').slice(0, 10))}</td>
            <td class="tiny">${esc(p.plan)} · ${p.period === 'year' ? 'год' : 'месяц'}</td>
            <td class="num">${money(p.amount)}</td>
            <td><span class="pill" style="background:${p.status === 'paid' ? '#e7f7ee' : '#fff4e0'};color:${p.status === 'paid' ? 'var(--ok)' : '#b26a00'}">${p.status === 'paid' ? 'оплачен' : p.status === 'canceled' ? 'отменён' : 'ожидает оплаты'}</span></td>
            <td class="tiny muted">${p.status === 'paid' ? (p.test_mode ? 'тест: тариф не изменён' : 'доступ активен') : p.method === 'card' && p.status === 'pending' && p.provider_id ? `<button class="btn sm" data-check-payment="${p.id}">Проверить оплату</button>` : p.method === 'card' ? 'ЮKassa' : 'счёт выставлен'}</td></tr>`).join('')
            : '<tr><td colspan="5"><div class="empty">Счетов пока нет</div></td></tr>'}</tbody>
        </table></div>
      </div>
    </div>
    <div class="card">
      <div class="card-head">Что входит в тариф «${esc(b.plan.name)}»</div>
      <div class="card-body stack tiny" style="display:grid;gap:7px">
        ${(b.features || []).map((f) => `<div style="display:flex;gap:7px"><span style="color:var(--ok);font-weight:800">✓</span><span>${esc(f)}</span></div>`).join('')}
        <div style="margin-top:8px;padding-top:9px;border-top:1px solid var(--line-2)" class="muted">
          Нужен больший объём, несколько юрлиц или внедрение под завод — оставьте заявку, соберём индивидуальный тариф.</div>
      </div>
    </div>
  </div>`;

  $$('[data-check-payment]').forEach(btn => btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const result = await api('/billing/payments/' + btn.dataset.checkPayment + '/check', {method:'POST'});
      toast(result.status === 'paid' ? (result.test_mode ? 'Тестовый платёж подтверждён, тариф не изменён' : 'Оплата подтверждена, тариф активирован') : result.status === 'canceled' ? 'Платёж отменён' : 'Платёж ещё не подтверждён');
      await renderBilling();
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  }));

  $$('[data-pay]').forEach((btn) => btn.addEventListener('click', async () => {
    const [plan, period] = btn.dataset.pay.split(':');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
    try {
      if (b.online_enabled) {
        const r = await api('/billing/pay', { method: 'POST', body: JSON.stringify({ plan, period }) });
        if (!r.ok) throw new Error(r.message || 'Оплата недоступна');
        location.assign(r.confirmation_url);
      } else {
        const r = await api('/billing/invoice', { method: 'POST', body: JSON.stringify({ plan, period }) });
        showInvoice(r.invoice, r.payment);
        await renderBilling();
      }
    } catch (e) { toast(e.message, 'err', 8000); btn.disabled = false; }
  }));
}

function showInvoice(inv, payment) {
  const html = `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>Счёт №${inv.number}</title>
  <style>body{font-family:-apple-system,"Segoe UI",Arial,sans-serif;color:#111;padding:34px;font-size:13px;max-width:760px;margin:0 auto}
  h1{font-size:19px;margin:0 0 4px} table{width:100%;border-collapse:collapse;margin:16px 0}
  th,td{border:1px solid #ccc;padding:8px 10px;text-align:left;font-size:12.5px} th{background:#f4f6fa}
  .row{display:flex;justify-content:space-between;padding:3px 0} .muted{color:#666}
  .total{font-size:15px;font-weight:700;margin-top:10px;padding-top:8px;border-top:2px solid #111}
  .btn{display:inline-block;margin-top:16px;padding:10px 16px;background:#2563eb;color:#fff;border:0;border-radius:8px;cursor:pointer;font-size:13px}
  @media print{.btn{display:none}}</style></head><body>
  <h1>Счёт на оплату № ${inv.number} от ${inv.date}</h1>
  <div class="muted">Доступ к сервису TenderPilot</div>
  <div style="margin-top:14px">
    <div class="row"><span>Поставщик</span><b>${inv.supplier}</b></div>
    <div class="row"><span>ИНН поставщика</span><b>${inv.supplier_inn}</b></div>
    <div class="row"><span>Счёт поставщика</span><b>${inv.supplier_account}</b></div>
    <div class="row"><span>Банк</span><b>${inv.supplier_bank}</b></div>
    <div class="row" style="margin-top:8px"><span>Плательщик</span><b>${inv.payer}</b></div>
    <div class="row"><span>ИНН плательщика</span><b>${inv.payer_inn || '—'}</b></div>
    <div class="row"><span>E-mail</span><b>${inv.payer_email}</b></div>
  </div>
  <table><thead><tr><th>Наименование</th><th>Кол-во</th><th>Цена</th><th>Сумма</th></tr></thead><tbody>
  ${inv.items.map((i) => `<tr><td>${i.name}</td><td>${i.qty}</td><td>${money(i.price)}</td><td>${money(i.sum)}</td></tr>`).join('')}
  </tbody></table>
  <div class="total">Итого к оплате: ${money(inv.total)} · ${inv.vat}</div>
  <div class="muted" style="margin-top:10px">${inv.comment}</div>
  <button class="btn" onclick="window.print()">Печать / сохранить PDF</button>
  </body></html>`;
  const w = window.open('', '_blank');
  if (w) { w.document.write(html); w.document.close(); }
  else toast('Счёт №' + inv.number + ' сформирован на сумму ' + money(inv.total), 'ok', 8000);
}

/* ================= ADMIN ================= */
const ROLE_NAMES = { owner: 'Администратор', manager: 'Менеджер по тендерам', viewer: 'Наблюдатель' };
const STATUS_NAMES = { pending: 'Ожидает подтверждения', active: 'Активен', blocked: 'Заблокирован' };

const LEAD_STATUS = { new: 'Новая', taken: 'В работе', client: 'Клиент', refused: 'Отказ' };

function renderLeadsCard(data) {
  const items = data.leads || [];
  const c = data.counts || {};
  const rows = items.length ? items.map((l) => `
    <tr>
      <td class="tiny muted" style="white-space:nowrap">${esc((l.created_at || '').replace('T', ' ').slice(0, 16))}</td>
      <td>
        <div style="font-weight:600;font-size:13px">${esc(l.name || '—')}</div>
        <div class="tiny muted">${esc(l.contact || '')}</div>
      </td>
      <td class="tiny">${esc(l.company || '—')}</td>
      <td class="tiny">${esc(l.comment || '')}${l.plan ? `<div class="tiny muted">тариф: ${esc(l.plan)}</div>` : ''}</td>
      <td>
        <select data-lead-status="${l.id}" style="padding:5px 8px;border:1px solid var(--line);border-radius:8px;font-size:12.5px">
          ${Object.entries(LEAD_STATUS).map(([k, v]) => `<option value="${k}" ${l.status === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </td>
    </tr>`).join('') : `<tr><td colspan="5"><div class="empty" style="padding:22px">Заявок пока нет. Кнопка «Получить разбор» на сайте создаёт заявку здесь.</div></td></tr>`;
  return `
  <div class="card" style="margin-bottom:16px">
    <div class="card-head">Заявки с сайта
      <span class="muted tiny" style="font-weight:400">новых: ${c.new || 0} · всего: ${c.total || 0}</span>
      ${items.length ? '<a class="btn sm ghost" href="/api/admin/leads.csv" style="margin-left:auto">Выгрузить CSV</a>' : ''}
    </div>
    <div class="card-body" style="padding:0">
      <div class="table-wrap"><table class="t">
        <thead><tr><th>Дата</th><th>Контакт</th><th>Компания</th><th>Что нужно</th><th>Статус</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </div>
  </div>`;
}

async function renderAdminBase() {
  const content = $('#content');
  content.innerHTML = `<div class="page-head"><div><h2>Администрирование</h2><p>Пользователи, доступы и регистрация</p></div></div>
    <div class="card"><div class="card-body"><div class="skel" style="height:260px"></div></div></div>`;
  let d, leadsData = { leads: [], counts: {} };
  try { d = await api('/admin/overview'); }
  catch (e) { content.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  try { leadsData = await api('/admin/leads'); } catch (e) { /* заявки не критичны */ }
  state.admin = d;
  const t = d.totals;
  const badge = (s) => `<span class="pill" style="background:${s === 'active' ? 'var(--ok-soft, #e7f7ee)' : s === 'pending' ? '#fff4e0' : '#fdeaea'};color:${s === 'active' ? 'var(--ok)' : s === 'pending' ? '#b26a00' : 'var(--bad)'}">${STATUS_NAMES[s] || s}</span>`;
  content.innerHTML = `
  <div class="page-head">
    <div><h2>Администрирование</h2><p>Пользователи, доступы и регистрация</p></div>
    <div class="spacer"></div>
    <button class="btn primary" data-new-user>+ Создать пользователя</button>
  </div>

  <div class="grid kpis" style="margin-bottom:16px">
    <div class="kpi accent"><div class="lbl">Пользователей</div><div class="val">${t.users}</div><div class="sub">активных ${t.active} · ждут ${t.pending} · блокировано ${t.blocked}</div></div>
    <div class="kpi ${t.pending ? 'warn' : ''}"><div class="lbl">Заявок на доступ</div><div class="val">${t.pending}</div><div class="sub">${t.pending ? 'требуют вашего решения' : 'очередь пуста'}</div></div>
    <div class="kpi"><div class="lbl">Закупок в системе</div><div class="val">${t.tenders}</div><div class="sub">с заключением ИИ ${t.analyzed}</div></div>
    <div class="kpi"><div class="lbl">Событий и сборов</div><div class="val">${t.events + t.logs}</div><div class="sub">записей журнала площадок ${t.logs}</div></div>
  </div>

  <div class="card" style="margin-bottom:16px">
    <div class="card-head">Пользователи <span class="muted tiny" style="font-weight:400">каждый со своей лентой и профилем завода</span></div>
    <div class="card-body" style="padding:0">
      <div class="table-wrap"><table class="t">
        <thead><tr><th>Пользователь</th><th>Роль</th><th>Статус</th><th>Закупки</th><th>Тариф</th><th>Последний вход</th><th style="text-align:right">Действия</th></tr></thead>
        <tbody>${d.users.map((u) => `
          <tr>
            <td>
              <div style="display:flex;gap:9px;align-items:center">
                <div style="width:30px;height:30px;border-radius:9px;background:var(--brand-soft);color:var(--brand);display:grid;place-items:center;font-weight:700;font-size:12.5px">${esc((u.name || u.email).slice(0, 2).toUpperCase())}</div>
                <div style="min-width:0">
                  <div style="font-weight:600;font-size:13px">${esc(u.name || '—')}${u.id === state.user.id ? ' <span class="tiny muted">(вы)</span>' : ''}</div>
                  <div class="tiny muted">${esc(u.email)}${u.company_name ? ' · ' + esc(u.company_name) : ''}</div>
                </div>
              </div>
            </td>
            <td><select data-role="${u.id}" ${u.id === state.user.id ? 'disabled' : ''} style="padding:5px 8px;border:1px solid var(--line);border-radius:8px;font-size:12.5px">
              ${Object.entries(ROLE_NAMES).map(([k, v]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${v}</option>`).join('')}
            </select></td>
            <td>${badge(u.status)}</td>
            <td class="num">${u.tenders}<span class="tiny muted"> / ИИ ${u.analyzed}</span></td>
            <td class="tiny">${esc((d.plans_by_user || {})[u.id]?.plan || 'trial')}
              <button class="btn sm ghost" data-plan="${u.id}" title="Изменить тариф" style="padding:2px 6px;font-size:11px">✎</button></td>
            <td class="tiny muted">${u.last_login_at ? esc(u.last_login_at.replace('T', ' ').slice(0, 16)) : 'не входил'}</td>
            <td style="text-align:right;white-space:nowrap">
              ${u.status === 'pending' ? `<button class="btn sm primary" data-approve="${u.id}">Подтвердить</button> ` : ''}
              ${u.id !== state.user.id ? `
                ${u.status === 'blocked' ? `<button class="btn sm" data-unblock="${u.id}">Разблокировать</button>` : `<button class="btn sm" data-block="${u.id}">Заблокировать</button>`}
                <button class="btn sm ghost" data-reset="${u.id}" title="Сбросить пароль">пароль</button>
                <button class="btn sm ghost" data-del="${u.id}" title="Удалить со всеми данными" style="color:var(--bad)">✕</button>` : ''}
            </td>
          </tr>`).join('')}</tbody>
      </table></div>
    </div>
  </div>

  ${renderLeadsCard(leadsData)}

  <div class="grid" style="grid-template-columns:minmax(0,420px) minmax(0,1fr);gap:14px;align-items:start">
    <div class="card">
      <div class="card-head">Реквизиты для счетов</div>
      <div class="card-body">
        <div class="field"><label>Организация</label><input id="blCompany" value="${esc((d.billing.company_name || ''))}" placeholder="ООО «TenderPilot»"></div>
        <div class="grid" style="grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
          <div class="field"><label>ИНН</label><input id="blInn" value="${esc(d.billing.inn || '')}"></div>
          <div class="field"><label>КПП</label><input id="blKpp" value="${esc(d.billing.kpp || '')}"></div>
        </div>
        <div class="field" style="margin-top:8px"><label>Юридический адрес</label><input id="blAddress" value="${esc(d.billing.address || '')}" placeholder="г. Москва, ул. ..."></div>
        <div class="field" style="margin-top:8px"><label>Расчётный счёт</label><input id="blAccount" value="${esc(d.billing.account || '')}"></div>
        <div class="grid" style="grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
          <div class="field"><label>Банк</label><input id="blBank" value="${esc(d.billing.bank || '')}" placeholder="ПАО Сбербанк"></div>
          <div class="field"><label>БИК</label><input id="blBik" value="${esc(d.billing.bik || '')}"></div>
        </div>
        <div class="field" style="margin-top:8px"><label>Корр. счёт</label><input id="blCorr" value="${esc(d.billing.corr_account || '')}"></div>
        <button class="btn primary" data-save-billing style="margin-top:12px">Сохранить реквизиты</button>
        <div class="tiny muted" style="margin-top:9px">Попадут в счёт, который клиент получит на оплату. Пока не заполнены — в счёте стоит пометка «не заполнено».</div>
        <div class="card-head" style="margin:16px 0 0;padding:0 0 8px;border-bottom:1px solid var(--line);font-size:13px">Публичные реквизиты для ЮKassa</div>
        <p class="tiny muted">Эти данные увидят все посетители страницы документов. Указывайте только то, что готовы опубликовать. Секретные ключи сюда не вводите.</p>
        <div class="field"><label>ФИО или наименование исполнителя</label><input id="publicName" value="${esc(d.billing.public_name || '')}" placeholder="ФИО самозанятого"></div>
        <div class="field"><label>Публичный ИНН</label><input id="publicInn" inputmode="numeric" maxlength="12" value="${esc(d.billing.public_inn || '')}" placeholder="12 цифр"></div>
        <button class="btn primary" data-save-public>Опубликовать реквизиты</button>
        <div class="tiny muted" style="margin-top:9px">Проверить: <a href="/legal" target="_blank" rel="noopener">страница документов ↗</a>. Чтобы убрать данные, очистите поля и сохраните.</div>
        <div class="card-head" style="margin:16px 0 0;padding:0 0 8px;border-bottom:1px solid var(--line);font-size:13px">Контакты на сайте</div>
        <div class="grid" style="grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">
          <div class="field"><label>E-mail</label><input id="blEmail" value="${esc(d.billing.contact_email || '')}" placeholder="sales@example.ru"></div>
          <div class="field"><label>Телефон</label><input id="blPhone" value="${esc(d.billing.contact_phone || '')}" placeholder="+7 900 000-00-00"></div>
        </div>
        <div class="field" style="margin-top:8px"><label>Telegram</label><input id="blTg" value="${esc(d.billing.contact_telegram || '')}" placeholder="@username или ссылка"></div>
        <button class="btn primary" data-save-contacts style="margin-top:12px">Сохранить контакты</button>
        <div class="tiny muted" style="margin-top:9px">Показываются в шапке и подвале сайта, кнопка «Связаться» открывает этот контакт. Пусто — контактов на сайте нет.</div>
      </div>
    </div>
    <div class="card">
      <div class="card-head">Регистрация</div>
      <div class="card-body">
        <div class="field"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="regOpen" ${d.registration.open ? 'checked' : ''} style="width:auto"> Регистрация открыта</label></div>
        <div class="field" style="margin-top:10px"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="regApprove" ${d.registration.require_approval ? 'checked' : ''} style="width:auto"> Требовать моё подтверждение</label></div>
        <div class="field" style="margin-top:10px"><label>Роль новым пользователям</label>
          <select id="regRole">${Object.entries(ROLE_NAMES).map(([k, v]) => `<option value="${k}" ${d.registration.default_role === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <button class="btn primary" data-save-reg style="margin-top:12px">Сохранить</button>
        <div class="tiny muted" style="margin-top:9px">Закрытая регистрация: новые заявки не принимаются, учётки создаёте вы вручную.</div>
      </div>
    </div>
    <div class="card">
      <div class="card-head">Последние события сбора</div>
      <div class="card-body" style="padding:0;max-height:320px;overflow:auto">
        ${d.recent_logs.length ? d.recent_logs.map((l) => `<div style="display:flex;gap:8px;padding:8px 14px;border-bottom:1px dashed var(--line-2);font-size:12.3px">
          <span class="muted tiny nowrap">${esc((l.created_at || '').replace('T', ' ').slice(5, 16))}</span>
          <span style="color:${l.status === 'ok' ? 'var(--ok)' : l.status === 'error' ? 'var(--bad)' : '#b26a00'}">${esc(l.source_id)}</span>
          <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(l.message)}</span></div>`).join('')
          : '<div class="empty">Пусто</div>'}
      </div>
    </div>
  </div>`;
  bindAdmin();
}

function bindAdmin() {
  const patch = async (id, body, okMsg) => {
    try { await api('/admin/users/' + id, { method: 'PATCH', body: JSON.stringify(body) }); toast(okMsg, 'ok'); await renderAdmin(); }
    catch (e) { toast(e.message, 'err'); }
  };
  $$('[data-approve]').forEach((b) => b.addEventListener('click', () => patch(b.dataset.approve, { status: 'active' }, 'Доступ открыт')));
  $$('[data-block]').forEach((b) => b.addEventListener('click', () => patch(b.dataset.block, { status: 'blocked' }, 'Пользователь заблокирован')));
  $$('[data-unblock]').forEach((b) => b.addEventListener('click', () => patch(b.dataset.unblock, { status: 'active' }, 'Доступ восстановлен')));
  $$('[data-role]').forEach((sel) => sel.addEventListener('change', () => patch(sel.dataset.role, { role: sel.value }, 'Роль изменена')));
  $$('[data-plan]').forEach((b) => b.addEventListener('click', async () => {
    const plan = prompt('Тариф: trial / solo / factory / department', 'factory');
    if (!plan) return;
    try {
      await api('/admin/users/' + b.dataset.plan + '/plan', { method: 'PATCH', body: JSON.stringify({ plan, period: 'month' }) });
      toast('Тариф изменён', 'ok'); await renderAdmin();
    } catch (e) { toast(e.message, 'err'); }
  }));
  $$('[data-reset]').forEach((b) => b.addEventListener('click', () => {
    const pwd = prompt('Новый пароль (минимум 6 символов):');
    if (pwd) patch(b.dataset.reset, { password: pwd }, 'Пароль изменён');
  }));
  $$('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Удалить пользователя вместе с его лентой, профилем и настройками?')) return;
    try { await api('/admin/users/' + b.dataset.del, { method: 'DELETE' }); toast('Пользователь удалён', 'ok'); await renderAdmin(); }
    catch (e) { toast(e.message, 'err'); }
  }));
  $$('[data-lead-status]').forEach((el) => el.addEventListener('change', async () => {
    try {
      await api('/admin/leads/' + el.dataset.leadStatus, { method: 'PATCH', body: JSON.stringify({ status: el.value }) });
      toast('Статус заявки обновлён');
    } catch (e) { toast(e.message, 'err'); }
  }));

  $('[data-save-billing]')?.addEventListener('click', async () => {
    try {
      await api('/admin/billing', { method: 'PUT', body: JSON.stringify({
        company_name: $('#blCompany').value, inn: $('#blInn').value, kpp: $('#blKpp').value,
        address: $('#blAddress').value, account: $('#blAccount').value, bank: $('#blBank').value,
        bik: $('#blBik').value, corr_account: $('#blCorr').value,
      }) });
      toast('Реквизиты сохранены — они появятся в счетах', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  });
  $('[data-save-public]')?.addEventListener('click', async () => {
    try {
      await api('/admin/billing', { method: 'PUT', body: JSON.stringify({
        public_name: $('#publicName').value.trim(), public_inn: $('#publicInn').value.trim(),
      }) });
      toast('Публичные реквизиты сохранены. Проверьте страницу документов.', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  });
  $('[data-save-contacts]')?.addEventListener('click', async () => {
    try {
      await api('/admin/billing', { method: 'PUT', body: JSON.stringify({
        contact_email: $('#blEmail').value.trim(), contact_phone: $('#blPhone').value.trim(),
        contact_telegram: $('#blTg').value.trim(),
      }) });
      toast('Контакты сохранены — они появятся на сайте', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  });
  $('[data-save-reg]')?.addEventListener('click', async () => {
    try {
      await api('/admin/registration', { method: 'PUT', body: JSON.stringify({
        open: $('#regOpen').checked, require_approval: $('#regApprove').checked, default_role: $('#regRole').value,
      }) });
      toast('Настройки регистрации сохранены', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  });
  $('[data-new-user]')?.addEventListener('click', async () => {
    const email = prompt('E-mail нового пользователя:'); if (!email) return;
    const pwd = prompt('Пароль (минимум 6 символов):'); if (!pwd) return;
    const name = prompt('Имя (необязательно):') || email;
    const company = prompt('Название завода (необязательно):') || '';
    try {
      await api('/admin/users', { method: 'POST', body: JSON.stringify({ email, password: pwd, name, company_name: company, role: 'manager', status: 'active' }) });
      toast('Пользователь создан', 'ok'); await renderAdmin();
    } catch (e) { toast(e.message, 'err'); }
  });
}

/* ================= ROUTER / BOOT ================= */
async function route() {
  if (!state.user) return renderLogin();
  closeSide();
  const hash = (location.hash || '').replace(/^#\/?/, '') || 'dashboard';
  const [view, arg] = hash.split('/');
  $$('.nav-item').forEach((el) => el.classList.toggle('active', el.dataset.nav === (view === 'tender' ? 'tenders' : view)));
  if (view === 'dashboard') await renderDashboard();
  else if (view === 'tenders') await renderTenders();
  else if (view === 'tender') await renderTender(+arg);
  else if (view === 'profile') await renderProfile();
  else if (view === 'ai') await renderAiSettings();
  else if (view === 'analytics') { await loadTenders(); await renderAnalytics(); }
  else if (view === 'sources') await renderSources();
  else if (view === 'dopusk') await renderDopusk(arg);
  else if (view === 'billing') await renderBilling();
  else if (view === 'admin' && state.user?.role === 'owner') await renderAdmin();
  else await renderDashboard();
}

async function boot(force = false) {
  try {
    if (!state.user) { const r = await api('/me'); state.user = r.user; }
    const [cat, comp, ais, bill] = await Promise.all([api('/catalog'), api('/company'), api('/ai/settings'), api('/billing')]);
    state.catalog = cat; state.company = comp.company; state.ai = ais.settings; state.presets = ais.presets;
    state.billing = bill;
    renderShell();
    await loadTenders();
    await route();
  } catch (e) {
    if (e.message !== 'Требуется вход') { console.error(e); renderLogin(); }
  }
}

window.addEventListener('hashchange', () => { if (state.user) route(); });
document.addEventListener('DOMContentLoaded', async () => {
  const wantRegister = location.hash === '#register';
  try { const r = await api('/me'); state.user = r.user; await boot(true); }
  catch (e) { renderLogin(wantRegister ? 'register' : 'login'); }
});


/* ================= АВТОПОИСК ПО ПРОФИЛЮ ================= */
const AS_INPUT = 'flex:1;padding:9px 11px;border:1px solid var(--line);border-radius:9px;outline:none';
function asWhen(iso) {
  if (!iso) return 'ещё не запускался';
  const d = new Date(iso); if (isNaN(d)) return iso;
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function renderProfileStep() {
  renderProfileStepBase();
  if (state.profileStep !== 2) return;
  const box = document.getElementById('autoQueries');
  if (!box) return;
  const refresh = async () => {
    collectDraft();
    const d = state.draft || {};
    let p;
    try { p = await api('/autosearch/preview', { method: 'POST', body: JSON.stringify({ products: d.products || '', categories: d.categories || [], okpd: d.okpd || [] }) }); }
    catch (e) { box.innerHTML = ''; return; }
    const custom = new Set((p.custom_queries || []).map((x) => x.toLowerCase()));
    box.innerHTML = `<div class="divider"></div>
      <b style="font-size:13px">🔎 Что будем искать автоматически</b>
      <p class="tiny muted" style="margin:3px 0 6px">Фразы собраны из продукции и направлений. Система сама ищет по ним закупки в ЕИС (44-ФЗ и 223-ФЗ) и на коммерческих площадках (B2B-Center, Фабрикант, Росэлторг, ЭТП ГПБ, Портал поставщиков Москвы) каждый час и кладёт подходящие в ленту. Лишнее уберите крестиком, недостающее добавьте.</p>
      <div style="display:flex;gap:8px"><input id="asIn" placeholder="например: колодка тормозная" style="${AS_INPUT}"><button class="btn sm" data-as-add>Добавить</button></div>
      <div class="tags">${(p.queries || []).map((q) => `<span class="tag"><b>${esc(q)}</b>${custom.has(q.toLowerCase()) ? ' <small class="muted">своя</small>' : ''}<span class="x" data-as-del="${esc(q)}">✕</span></span>`).join('') || '<span class="tiny muted">Заполните продукцию или отметьте направления — фразы появятся здесь</span>'}</div>
      ${(p.excluded || []).length ? `<div class="tiny muted" style="margin-top:6px">Убраны: ${p.excluded.map((x) => `<a href="#" data-as-back="${esc(x)}">${esc(x)} ↺</a>`).join(', ')}</div>` : ''}`;
    const save = async (patch) => { await api('/autosearch', { method: 'PUT', body: JSON.stringify(patch) }); refresh(); };
    const add = () => {
      const v = (box.querySelector('#asIn').value || '').trim(); if (v.length < 3) return;
      save({ queries: [...(p.custom_queries || []), v], excluded: (p.excluded || []).filter((x) => x.toLowerCase() !== v.toLowerCase()) });
    };
    box.querySelector('[data-as-add]').addEventListener('click', (e) => { e.preventDefault(); add(); });
    box.querySelector('#asIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    box.querySelectorAll('[data-as-del]').forEach((el) => el.addEventListener('click', () => {
      const q = el.dataset.asDel;
      if (custom.has(q.toLowerCase())) save({ queries: (p.custom_queries || []).filter((x) => x.toLowerCase() !== q.toLowerCase()) });
      else save({ excluded: [...(p.excluded || []), q] });
    }));
    box.querySelectorAll('[data-as-back]').forEach((el) => el.addEventListener('click', (e) => {
      e.preventDefault(); save({ excluded: (p.excluded || []).filter((x) => x !== el.dataset.asBack) });
    }));
  };
  document.querySelector('[data-f="products"]')?.addEventListener('change', refresh);
  document.querySelectorAll('[data-cat]').forEach((el) => el.addEventListener('click', () => setTimeout(refresh, 50)));
  refresh();
}

function autoCardHtml(st) {
  const err = (st.per_query || []).find((q) => q.status === 'error');
  return `<div class="card" style="margin-bottom:16px">
    <div class="card-head">🔎 Автопоиск по профилю
      <span class="pill" style="margin-left:8px;background:${st.enabled && st.global_enabled ? '#e7f7ee' : '#fdeaea'};color:${st.enabled && st.global_enabled ? 'var(--ok)' : 'var(--bad)'}">${st.enabled && st.global_enabled ? 'включён' : 'выключен'}</span>
      <span style="margin-left:auto;display:flex;gap:8px">
        <label class="tiny" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-as-toggle ${st.enabled ? 'checked' : ''} style="width:auto"> искать автоматически</label>
        <button class="btn sm" data-as-diag>🩺 Проверить поиск</button>
        <button class="btn sm primary" data-as-run>Найти сейчас</button>
      </span></div>
    <div class="card-body">
      <p class="tiny muted" style="margin:0 0 10px">Система ищет закупки по фразам из профиля завода каждые ${st.interval_minutes || 60} мин и сразу делает отсев. Последний запуск: <b>${asWhen(st.last_run_at)}</b>${st.last_run_at ? `, новых: <b>${st.last_added}</b>` : ''}. Фразы меняются в <a href="#/profile">профиле завода</a> (шаг «Номенклатура»).</p>
      ${(st.sources || []).length ? `<div class="tiny muted" style="margin:-4px 0 10px">Ищем на площадках: <b>${st.sources.map(esc).join(', ')}</b></div>` : ''}
      ${err ? `<div class="tiny" style="background:#fff4e0;color:#8a5200;padding:8px 10px;border-radius:8px;margin-bottom:10px">${err.partial ? 'Часть площадок не ответила (остальные работают)' : 'Ни один источник не ответил'}: ${esc(err.message || '')}</div>` : ''}
      ${(st.per_query || []).length ? `<table class="tbl" style="width:100%;font-size:12.5px"><thead><tr><th style="text-align:left">Фраза</th><th style="text-align:right">Найдено</th><th style="text-align:right">Проверено</th></tr></thead><tbody>
        ${st.per_query.map((q) => `<tr><td>${esc(q.query)}</td><td style="text-align:right">${q.status === 'error' ? '<span style="color:var(--bad)">ошибка</span>' : q.found}</td><td style="text-align:right" class="muted">${asWhen(q.last_run_at)}</td></tr>`).join('')}
      </tbody></table>` : '<div class="tiny muted">Фраз пока нет — заполните продукцию и направления в <a href="#/profile">профиле</a>.</div>'}
    </div></div>`;
}

async function mountAutoCard(box) {
  let st;
  try { st = await api('/autosearch'); } catch (e) { box.innerHTML = ''; return; }
  box.innerHTML = autoCardHtml(st);
  box.querySelector('[data-as-toggle]')?.addEventListener('change', async (e) => {
    await api('/autosearch', { method: 'PUT', body: JSON.stringify({ enabled: e.target.checked }) });
    mountAutoCard(box);
  });
  box.querySelector('[data-as-diag]')?.addEventListener('click', async (e) => {
    const b = e.target; b.disabled = true; b.textContent = 'Проверяю… до минуты';
    let out = box.querySelector('[data-as-diag-out]');
    if (!out) { out = document.createElement('div'); out.dataset.asDiagOut = '1'; box.querySelector('.card').appendChild(out); }
    try {
      const d = await api('/autosearch/diagnose', { method: 'POST' });
      out.innerHTML = `<div class="card-body" style="border-top:1px solid var(--line,#e5e7eb)">
        <b style="font-size:13px">Проверка поиска по фразе «${esc(d.query)}»</b>
        ${(d.problems || []).map((p) => `<div class="tiny" style="background:#fff4e0;color:#8a5200;padding:8px 10px;border-radius:8px;margin-top:8px">${esc(p)}</div>`).join('')}
        <div class="table-wrap" style="margin-top:8px"><table class="t" style="font-size:13px"><thead><tr><th>Источник</th><th>Ответ</th><th>Найдено</th><th>Подходит</th></tr></thead><tbody>
        ${(d.results || []).map((r) => `<tr><td><b>${esc(r.source)}</b>${(r.sample || []).length ? `<div class="tiny muted">${r.sample.map(esc).join('<br>')}</div>` : ''}</td>
          <td class="tiny" style="color:${r.ok ? 'var(--ok)' : 'var(--bad)'}">${r.ok ? 'работает' : esc(r.error)}</td><td>${r.found}</td><td><b>${r.relevant}</b></td></tr>`).join('')}
        </tbody></table></div></div>`;
    } catch (err) { toast(err.message, 'err'); }
    b.disabled = false; b.textContent = '🩺 Проверить поиск';
  });
  box.querySelector('[data-as-run]')?.addEventListener('click', async (e) => {
    const b = e.target; b.disabled = true; b.textContent = 'Ищу…';
    try {
      const r = await api('/autosearch/run', { method: 'POST' });
      if ((r.errors || []).length) toast('Часть запросов не прошла: ' + r.errors[0], 'err', 9000);
      else toast(`Готово: проверено фраз ${r.queries || 0}, новых закупок ${r.added || 0}`, 'ok');
      await loadTenders();
    } catch (err) { toast(err.message, 'err'); }
    mountAutoCard(box);
  });
}

async function renderSources() {
  await renderSourcesBase();
  const content = document.getElementById('content');
  if (!content || document.getElementById('autoCard')) return;
  const head = content.querySelector('.page-head');
  const box = document.createElement('div'); box.id = 'autoCard';
  if (head) head.after(box); else content.prepend(box);
  mountAutoCard(box);
}

async function renderAdmin() {
  await renderAdminBase();
  const content = document.getElementById('content');
  if (!content || document.getElementById('adminAuto')) return;
  let d;
  try { d = await api('/admin/autosearch'); } catch (e) { return; }
  const box = document.createElement('div'); box.id = 'adminAuto'; box.style.marginTop = '16px';
  content.appendChild(box);
  const draw = (d) => {
    const s = d.settings || {};
    box.innerHTML = `<div class="card"><div class="card-head">🔎 Автопоиск для клиентов (общий сборщик: ЕИС и площадки)</div><div class="card-body">
      <div class="grid kpis" style="margin-bottom:12px">
        <div class="kpi"><div class="lbl">Клиентов в автопоиске</div><div class="val">${d.participants}</div><div class="sub">уникальных фраз ${d.unique_queries}</div></div>
        <div class="kpi"><div class="lbl">Закупок в общем пуле</div><div class="val">${d.pool}</div><div class="sub">за последние 30 дней</div></div>
        <div class="kpi ${d.queries_errors ? 'warn' : ''}"><div class="lbl">Ошибок по запросам</div><div class="val">${d.queries_errors}</div><div class="sub">последний сбор: ${asWhen(d.last_run_at)}</div></div>
      </div>
      <p class="tiny muted" style="margin:0 0 10px">Один запрос на каждую уникальную фразу и площадку, результат раскладывается по всем подходящим клиентам. Площадки сначала пробуются напрямую, при блокировке — через прокси. Для ЕИС с зарубежного сервера российский прокси обязателен.</p>
      <div class="form-grid">
        <div class="field full"><label>Российский прокси для ЕИС</label><input id="asProxy" value="${esc(s.proxy || '')}" placeholder="http://user:pass@1.2.3.4:8080 или socks5://…"><div class="hint">Можно задать и переменной окружения EIS_PROXY</div></div>
        <div class="field"><label>Интервал сбора, мин</label><input id="asInt" type="number" min="10" value="${s.interval_minutes || 60}"></div>
        <div class="field"><label>Пауза между запросами, сек</label><input id="asPause" type="number" min="0" step="0.5" value="${s.pause_seconds ?? 2.5}"></div>
        <div class="field"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="asOn" ${s.enabled ? 'checked' : ''} style="width:auto"> Автопоиск включён</label>
          <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="as44" ${s.fz44 ? 'checked' : ''} style="width:auto"> 44-ФЗ</label>
          <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="as223" ${s.fz223 ? 'checked' : ''} style="width:auto"> 223-ФЗ</label></div>
      </div>
      <div style="margin-top:12px"><b style="font-size:13px">Площадки</b>
        <div class="table-wrap"><table class="t" style="font-size:13px"><thead><tr><th></th><th>Площадка</th><th>Запросов</th><th>Найдено</th><th>В пуле</th><th>Последний успех</th><th>Ошибка</th></tr></thead><tbody>
        ${(d.platforms || []).map((p) => `<tr>
          <td>${['44-ФЗ', '223-ФЗ'].includes(p.id) ? (p.enabled ? '✓' : '—') : `<input type="checkbox" data-as-plat="${esc(p.id)}" ${p.enabled ? 'checked' : ''} style="width:auto">`}</td>
          <td><b>${esc(p.name)}</b><div class="tiny muted">${esc(p.note || '')}</div></td>
          <td>${p.requests}</td><td>${p.found}</td><td>${p.in_pool}</td>
          <td class="tiny">${p.last_ok_at ? asWhen(p.last_ok_at) : '—'}</td>
          <td class="tiny" style="color:var(--bad);max-width:260px">${esc((p.last_error || '').slice(0, 140))}</td></tr>`).join('')}
        </tbody></table></div>
      ${(d.recent_errors || []).length ? `<div class="tiny" style="background:#fff4e0;color:#8a5200;padding:8px 10px;border-radius:8px;margin:10px 0">Последняя ошибка: «${esc(d.recent_errors[0].query)}» — ${esc(d.recent_errors[0].message)}</div>` : ''}
      <div style="display:flex;gap:8px;margin-top:10px"><button class="btn primary" data-as-save>Сохранить</button><button class="btn" data-as-runall>Собрать для всех сейчас</button></div>
    </div></div>`;
    box.querySelector('[data-as-save]').addEventListener('click', async () => {
      try {
        const nd = await api('/admin/autosearch', { method: 'PUT', body: JSON.stringify({
          proxy: box.querySelector('#asProxy').value.trim(), interval_minutes: Number(box.querySelector('#asInt').value) || 60,
          pause_seconds: Number(box.querySelector('#asPause').value) || 0, enabled: box.querySelector('#asOn').checked,
          fz44: box.querySelector('#as44').checked, fz223: box.querySelector('#as223').checked,
          platforms: Object.fromEntries([...box.querySelectorAll('[data-as-plat]')].filter((el) => !['44-ФЗ', '223-ФЗ'].includes(el.dataset.asPlat)).map((el) => [el.dataset.asPlat, el.checked])) }) });
        toast('Настройки автопоиска сохранены', 'ok'); draw(nd);
      } catch (e) { toast(e.message, 'err'); }
    });
    box.querySelector('[data-as-runall]').addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Собираю…';
      try {
        const r = await api('/admin/autosearch/run', { method: 'POST' });
        const bs = Object.entries(r.by_source || {}).map(([k, v]) => `${k}: ${v.error && !v.found ? 'ошибка' : '+' + v.new}`).join(' · ');
        toast(r.skipped ? r.skipped : `Запросов: ${r.queries}, новых в пуле: ${r.new}${bs ? ' (' + bs + ')' : ''}`, r.new || !(r.errors || []).length ? 'ok' : 'err', 10000);
      } catch (err) { toast(err.message, 'err'); }
      draw(await api('/admin/autosearch'));
    });
  };
  draw(d);
}


/* ================= РАЗВЕДКА: КОНКУРЕНТЫ И ЦЕНА ================= */
const INTEL_VERDICT = {
  'хорошие шансы': ['go', 'Хорошие шансы'], 'можно бороться': ['consider', 'Можно бороться'],
  'слабые шансы': ['no_go', 'Слабые шансы'], 'нет данных': ['plain', 'Пока мало данных'],
};
const pctTxt = (v) => (v === null || v === undefined ? '—' : String(v).replace('.', ',') + '%');

function intelHtml(d, t) {
  const [vcls, vtxt] = INTEL_VERDICT[d.verdict] || ['plain', d.verdict];
  const p = d.prices || {};
  const sig = (d.signals || []).map((x) => `<div class="tiny" style="padding:8px 10px;border-radius:9px;margin-bottom:6px;background:${x.kind === 'bad' ? '#fdeaea' : x.kind === 'good' ? '#e7f7ee' : '#f2f5fa'}">${x.kind === 'bad' ? '⚠' : x.kind === 'good' ? '✓' : 'ℹ'} ${esc(x.text)}</div>`).join('');
  const sup = (list) => (list || []).length ? `<table class="tbl" style="width:100%;font-size:12.5px"><tr><th align="left">Поставщик</th><th>Побед</th><th>Доля</th><th>Снижение</th></tr>
      ${list.map((x) => `<tr><td>${esc(x.name)}${x.inn ? `<div class="tiny muted">ИНН ${esc(x.inn)}</div>` : ''}</td><td align="center">${x.wins}</td><td align="center">${x.share}%</td><td align="center">${pctTxt(x.discount_median)}</td></tr>`).join('')}</table>`
    : '<div class="tiny muted">Нет данных о победителях</div>';
  const st = (s, title) => `<div class="kpi" style="flex:1;min-width:160px"><div class="lbl">${title}</div><div class="val" style="font-size:20px">${s.count}</div>
      <div class="sub">снижение: ${pctTxt(s.discount_median)} (обычно ${pctTxt(s.discount_p25)}–${pctTxt(s.discount_p75)})<br>участников: ${s.participants_avg ?? '—'}${s.single_share !== null && s.single_share !== undefined ? ` · один участник: ${s.single_share}%` : ''}</div></div>`;
  const opts = (p.options || []).map((o) => `<div class="card" style="box-shadow:none;flex:1;min-width:190px;border-color:${o.key === p.recommended ? 'var(--brand-2)' : 'var(--line)'};background:${o.key === p.recommended ? 'var(--brand-soft)' : '#fff'}"><div class="card-body" style="padding:12px 14px">
      <b>${esc(o.name)}${o.key === p.recommended ? ' · рекомендуем' : ''}</b>
      <div style="font-size:20px;font-weight:700;margin:6px 0 2px">${moneyFull(o.price)}</div>
      <div class="tiny muted">снижение ${pctTxt(o.discount_pct)} · маржа ${pctTxt(o.margin_pct)} (${moneyFull(o.margin)})</div>
      <div class="tiny" style="margin-top:4px">${o.win_chance === null || o.win_chance === undefined ? 'шанс победы: нет истории' : `шанс победы ≈ <b>${o.win_chance}%</b>`}</div>
      ${(o.flags || []).map((f) => `<div class="tiny" style="color:var(--bad);margin-top:3px">⚠ ${esc(f)}</div>`).join('')}
    </div></div>`).join('');
  const recent = (d.recent || []).length ? `<table class="tbl" style="width:100%;font-size:12px"><tr><th align="left">Предмет / заказчик</th><th align="left">Победитель</th><th>НМЦК</th><th>Цена</th><th>Снижение</th><th>Уч.</th></tr>
      ${d.recent.map((r) => `<tr><td>${esc(r.title || '—')}<div class="tiny muted">${esc(r.customer || '')} ${r.signed ? '· ' + esc(r.signed) : ''}${r.own ? ' · ваш итог' : ''}</div></td><td>${esc(r.supplier || '—')}</td><td align="right">${r.nmck ? money(r.nmck) : '—'}</td><td align="right">${r.price ? money(r.price) : '—'}</td><td align="center">${pctTxt(r.discount_pct)}</td><td align="center">${r.participants || '—'}</td></tr>`).join('')}</table>` : '';
  return `
    <div class="no-print" style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;align-items:center">
      <span class="chip ${vcls}" style="font-size:13px;padding:6px 12px">${esc(vtxt)}</span>
      ${d.competition ? `<span class="tiny muted">конкуренция: <b>${esc(d.competition)}</b></span>` : ''}
      <div style="flex:1"></div>
      <button class="btn sm" data-intel-refresh>⟳ Обновить из ЕИС</button>
      <label class="btn sm" style="cursor:pointer">⇪ Загрузить выгрузку контрактов<input type="file" accept=".csv,.txt" data-intel-upload style="display:none"></label>
    </div>
    ${!d.proxy_set ? '<div class="tiny muted" style="margin-bottom:8px">Для обновления из ЕИС администратор должен указать российский прокси (Админка → Автопоиск).</div>' : ''}
    ${sig}
    <b style="display:block;margin:14px 0 8px">Сколько поставить</b>
    <div style="display:flex;gap:10px;flex-wrap:wrap">${opts}</div>
    <div class="tiny muted" style="margin-top:6px">${p.based_on_history ? 'Шанс победы — доля прошлых похожих закупок, где победитель снизил цену не больше, чем вы.' : 'Истории пока нет: варианты посчитаны только от вашей экономики.'}
      Предел без потери минимальной маржи: снижение до ${pctTxt(p.max_safe_discount)} (цена ${moneyFull(p.floor_price)}).${p.breakeven_discount !== null && p.breakeven_discount !== undefined ? ` В ноль: ${pctTxt(p.breakeven_discount)}.` : ''}</div>
    <b style="display:block;margin:18px 0 8px">Статистика</b>
    <div style="display:flex;gap:10px;flex-wrap:wrap">${st(d.similar, 'Похожие закупки')}${st(d.customer, 'Этот заказчик')}</div>
    <div class="split" style="grid-template-columns:1fr 1fr;gap:16px;margin-top:16px">
      <div><b style="display:block;margin-bottom:6px">Кто выигрывает у этого заказчика</b>${sup(d.top_suppliers_customer)}</div>
      <div><b style="display:block;margin-bottom:6px">Кто выигрывает похожие закупки</b>${sup(d.top_suppliers_similar)}</div>
    </div>
    ${recent ? `<b style="display:block;margin:18px 0 8px">Последние контракты</b>${recent}` : ''}
    <div class="divider"></div>
    <b style="display:block;margin-bottom:6px">Итог этой закупки</b>
    <div class="tiny muted" style="margin-bottom:8px">Отмечайте результат — так статистика по вашим заказчикам будет точнее. Видно только вашей компании.</div>
    <div class="no-print" style="display:flex;gap:8px;flex-wrap:wrap">
      <select id="resOur" style="padding:8px 10px;border:1px solid var(--line);border-radius:9px"><option value="lost">Проиграли</option><option value="won">Выиграли</option><option value="skip">Не участвовали</option></select>
      <input id="resWinner" placeholder="Победитель (если не мы)" style="flex:2;min-width:170px;padding:8px 10px;border:1px solid var(--line);border-radius:9px">
      <input id="resPrice" placeholder="Цена победителя, ₽" style="flex:1;min-width:130px;padding:8px 10px;border:1px solid var(--line);border-radius:9px">
      <input id="resPart" type="number" min="1" placeholder="Участников" style="width:110px;padding:8px 10px;border:1px solid var(--line);border-radius:9px">
      <button class="btn primary sm" data-intel-result>Сохранить итог</button>
    </div>`;
}

async function renderIntel(id, body) {
  body.innerHTML = '<div class="skel" style="height:240px"></div>';
  let d;
  try { d = await api(`/tenders/${id}/intel`); }
  catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const draw = (data) => {
    body.innerHTML = intelHtml(data, state.tender);
    body.querySelector('[data-intel-refresh]')?.addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Ищу контракты…';
      try {
        const r = await api(`/tenders/${id}/intel/refresh`, { method: 'POST' });
        toast((r.errors || []).length ? r.errors[0] : `Запросов в ЕИС: ${r.queries}, новых контрактов: ${r.added}`, (r.errors || []).length ? 'err' : 'ok', 8000);
        draw({ ...r.intel, proxy_set: data.proxy_set });
      } catch (err) { toast(err.message, 'err'); e.target.disabled = false; e.target.textContent = '⟳ Обновить из ЕИС'; }
    });
    body.querySelector('[data-intel-upload]')?.addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const fd = new FormData(); fd.append('file', f);
      try {
        const r = await api('/history/upload', { method: 'POST', body: fd });
        toast(`Загружено строк: ${r.rows}, новых: ${r.added}`, 'ok');
        renderIntel(id, body);
      } catch (err) { toast(err.message, 'err'); }
    });
    body.querySelector('[data-intel-result]')?.addEventListener('click', async () => {
      const payload = { our_result: $('#resOur').value, winner: $('#resWinner').value, price: $('#resPrice').value, participants: $('#resPart').value };
      try {
        const r = await api(`/tenders/${id}/result`, { method: 'POST', body: JSON.stringify(payload) });
        toast('Итог сохранён', 'ok');
        draw({ ...r.intel, proxy_set: data.proxy_set });
      } catch (err) { toast(err.message, 'err'); }
    });
  };
  draw(d);
}


/* ================= ПОИСКОВАЯ СТРОКА (в стиле onda) ================= */
const SG = { sel: -1, keys: [], t: 0 };
const sgNorm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
function sgMark(text, q) {
  const s = String(text || '');
  if (!q) return esc(s);
  const i = sgNorm(s).indexOf(sgNorm(q));
  if (i < 0) return esc(s);
  return esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length));
}
function sgApply(q) {
  state.filters.q = q;
  state.filters.offset = 0;
  $('#sbClear') && ($('#sbClear').hidden = !q);
  if (!location.hash.startsWith('#/tenders') || location.hash.startsWith('#/tender/')) location.hash = '#/tenders';
  else refreshTenders();
}
function hideSug() { const s = $('#sug'); if (s) s.hidden = true; SG.sel = -1; }
function sgMove(d) {
  const items = $$('#sug .sg-i');
  if (!items.length) return;
  SG.sel = (SG.sel + d + items.length) % items.length;
  items.forEach((el, i) => el.classList.toggle('on', i === SG.sel));
  items[SG.sel].scrollIntoView({ block: 'nearest' });
}
function sgPick(k) {
  const q = $('#globalSearch').value.trim();
  hideSug();
  if (!k || k === 'all') { sgApply(q); $('#globalSearch').blur(); return; }
  if (k.startsWith('t:')) { location.hash = '#/tender/' + k.slice(2); $('#globalSearch').blur(); return; }
  if (k.startsWith('c:')) { const v = k.slice(2); $('#globalSearch').value = v; sgApply(v); $('#globalSearch').blur(); }
}
async function sgShow(v) {
  const box = $('#sug');
  if (!box) return;
  const q = v.trim();
  let suggestions;
  try { suggestions = (await api('/tenders?' + new URLSearchParams({q, limit: '50', sort: q ? 'match' : 'deadline'}))).items; } catch (e) { return; }
  if ($('#globalSearch').value.trim() !== q) return;
  const nq = sgNorm(q);
  const keys = [];
  let h = '';
  if (!q) {
    const soon = suggestions.filter((t) => t.days_left >= 0).sort((a, b) => a.days_left - b.days_left).slice(0, 5);
    if (!soon.length) { hideSug(); return; }
    h += '<div class="sg-h">Скоро дедлайн</div>' + soon.map((t) => { keys.push('t:' + t.id); return sgRow(t, ''); }).join('');
  } else {
    const hits = suggestions;
    const byCust = {};
    hits.forEach((t) => { if (sgNorm(t.customer).includes(nq)) byCust[t.customer] = (byCust[t.customer] || 0) + 1; });
    const custs = Object.entries(byCust).sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (custs.length) {
      h += '<div class="sg-h">Заказчики</div>' + custs.map(([name, n]) => { keys.push('c:' + name); return `<div class="sg-i" data-k="c:${esc(name)}"><span class="sg-ic">🏢</span><div><b>${sgMark(name, q)}</b><small>${n} ${n === 1 ? 'закупка' : n < 5 ? 'закупки' : 'закупок'} в ленте</small></div><span class="sg-go">›</span></div>`; }).join('');
    }
    const top = hits.sort((a, b) => (b.match?.score || 0) - (a.match?.score || 0)).slice(0, 6);
    if (top.length) h += '<div class="sg-h">Закупки</div>' + top.map((t) => { keys.push('t:' + t.id); return sgRow(t, q); }).join('');
    if (!h) h = `<div class="sg-empty">В ленте ничего не нашлось по «${esc(q)}». Добавьте фразу в автопоиск — система поищет её на площадках.</div>`;
    keys.push('all');
    h += `<div class="sg-i sg-all" data-k="all"><span class="sg-ic">${'<svg viewBox="0 0 24 24" class="sb-ico"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'}</span><div><b>Все результаты по «${esc(q)}»</b><small>Открыть результаты поиска</small></div><kbd>Enter</kbd></div>`;
  }
  SG.keys = keys; SG.sel = -1;
  box.innerHTML = h;
  box.hidden = false;
  $$('.sg-i', box).forEach((el) => {
    el.addEventListener('mousedown', (e) => { e.preventDefault(); sgPick(el.dataset.k); });
  });
}
function sgRow(t, q) {
  const dl = t.days_left;
  const dlTxt = dl < 0 ? 'истёк' : dl === 0 ? 'сегодня' : dl + ' дн';
  const dlCls = dl <= 3 ? 'bad' : dl <= 7 ? 'warn' : '';
  return `<div class="sg-i" data-k="t:${t.id}"><span class="sg-sc">${Math.round(t.match?.score || 0)}</span><div><b>${sgMark(t.title, q)}</b><small>${esc(t.platform_short || '')} · ${sgMark(t.customer, q)}${t.sum ? ' · ' + money(t.sum) : ''}</small></div><span class="sg-d ${dlCls}">${dlTxt}</span></div>`;
}
function bindSearch() {
  const inp = $('#globalSearch'), form = $('#sbForm');
  if (!inp || inp.dataset.bound) return;
  inp.dataset.bound = '1';
  inp.addEventListener('input', () => {
    const v = inp.value;
    $('#sbClear').hidden = !v;
    clearTimeout(SG.t);
    SG.t = setTimeout(() => { sgShow(v); if (location.hash.startsWith('#/tenders')) { state.filters.q = v.trim(); state.filters.offset = 0; refreshTenders(); } }, 250);
  });
  inp.addEventListener('focus', () => sgShow(inp.value));
  inp.addEventListener('blur', () => setTimeout(hideSug, 120));
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if ($('#sug').hidden) sgShow(inp.value); else sgMove(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sgMove(-1); }
    else if (e.key === 'Escape') { if (!$('#sug').hidden) hideSug(); else inp.blur(); }
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); sgPick(SG.sel >= 0 ? SG.keys[SG.sel] : 'all'); });
  $('#sbClear').addEventListener('mousedown', (e) => { e.preventDefault(); inp.value = ''; sgApply(''); sgShow(''); inp.focus(); });
  if (!window.__sbHotkey) {
    window.__sbHotkey = true;
    document.addEventListener('keydown', (e) => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if ((e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) && !['input', 'textarea', 'select'].includes(tag)) {
        e.preventDefault(); $('#globalSearch')?.focus(); $('#globalSearch')?.select();
      }
    });
  }
}
