// Strive management app. Separate from the Strive app: it only reads what Strive and the server collect,
// and writes only to the management tables (versions, tasks, costs), to who is blocked or not counted, and to reports that were handled.
// Every table answers only to the owner's signed-in account, by the row rules on the server.
'use strict';
if (window.top !== window.self) { document.documentElement.innerHTML = ''; throw new Error('not inside another page'); }
const sb = supabase.createClient(STRIVE.url, STRIVE.key, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'pkce' } });
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const USD = 3.2; // rough rate, totals only
const VIEWS = {
  overview: ['היום', 'מה מחכה לך, ומה השתנה'], progress: ['סטטוס התקדמות', 'איפה אנחנו, מה חסר, ומה הצעד הבא'], tasks: ['משימות', 'מה עושים עכשיו, ומה אחר כך'], ideas: ['רעיונות', 'מה אפשר להוסיף, מה אתה רוצה ומה אני מציע'], versions: ['גרסאות ופיצ׳רים', 'מה שינינו, מה רצינו ללמוד ומה למדנו'],
  people: ['אנשים', 'מי בפנים, ומי צריך עזרה'], reports: ['דיווחים', 'מה דווח, על מי, ומה עושים'], review: ['בודק Apple', 'האם נכנס, ומה כבר ניסה'], invites: ['הזמנות ועוזבים', 'מי הזמין את מי, ומי ביקש למחוק חשבון'],
  glance: ['גרפים', 'הסיכום, המשפך והגרפים שבחרת'],
  usage: ['טבלאות', 'הפעילות בכל שבוע, והשימוש לפי גרסה'], sources: ['חיבורים', 'מה מחובר, מה הגיע ומתי'], crashes: ['תקלות', 'קריסות אנונימיות לפי גרסה'], costs: ['עלויות', 'כמה זה עולה בחודש, וכמה לכל משתמש'], docs: ['מסמכים', 'קבצים פרטיים. נשמרים בשרת ונפתחים רק לך'],
};
/** The side menu has six areas. Most of them have parts, picked at the top of the page. What is needed only now and then (documents, Apple's reviewer) is under the system. */
const AREA = { people: ['people', 'reports', 'invites'], numbers: ['glance', 'usage'], versions: ['versions', 'tasks', 'progress'], ideas: ['ideas'], system: ['sources', 'crashes', 'costs', 'docs', 'review'] };
const AREA_NAME = { people: 'אנשים', numbers: 'Stats', versions: 'גרסאות', ideas: 'רעיונות', system: 'מערכת' };
const areaOf = (v) => Object.keys(AREA).find((a) => AREA[a].includes(v)) ?? v;
const BY_VERSION = ['usage', 'versions', 'crashes'];
const STATUS = [['idea', 'רעיון'], ['planned', 'מתוכנן'], ['doing', 'בעבודה'], ['waiting', 'מחכה'], ['done', 'יצא']];
const AREAS = { garmin: 'Garmin', apple: 'Apple', social: 'חברתי', data: 'נתונים', store: 'חנות', design: 'עיצוב', money: 'כסף' };
const EVENTS = { opened: 'ימי שימוש', planned_run: 'ריצות שתוכננו', asked_to_join: 'בקשות הצטרפות', joined: 'הצטרפויות', connected_calendar: 'חיבורי יומן', imported_history: 'ייבוא היסטוריה', signed_in: 'כניסות לחשבון' };
/** Sent only from version 1.1.0. A row appears when the first one arrives, so a zero is never shown for something the app does not report. */
const EVENTS_NEXT = { ran_together: 'ימים שרצו עם מישהו', invited: 'פתחו WhatsApp כדי להזמין', link_asked: 'בקשות חברות מקישור', connected_health: 'חיבורי Apple Health', joined_from_home: 'הצטרפו מההמלצה במסך הבית' };
/** Version 1.0.0 counted these again each time the app was opened, so its numbers are too high and are never compared with another version. */
const TOO_HIGH = ['planned_run', 'asked_to_join', 'joined', 'connected_calendar', 'invited'], mixed = (k, p) => TOO_HIGH.includes(k) && [pick, p].includes('1.0.0');
let D = { ai: null, versions: [], tasks: [], events: [], profiles: [], costs: [], crashes: [], reports: [], garmin: 0, sources: [], invites: [], leaving: [], weeks: [], anon: [], reviewers: [], codeUntil: null, later: [], docs: [], strava: null, board: null, feats: { list: [], by: {}, at: {} } }, view = 'overview', pick = 'all', board = '', me = null;

const today = () => new Date().toLocaleDateString('sv-SE'); // the day here, not in London
const toast = (t) => { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (el.hidden = true), 2600); };
const day = (d) => (d ? new Date(d).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' }) : '');
const vkey = (v) => v.split('.').map((n) => n.padStart(4, '0')).join('.');
const sorted = () => [...D.versions].sort((a, b) => vkey(a.version).localeCompare(vkey(b.version)));
const prevOf = (v) => { const s = sorted(), i = s.findIndex((x) => x.version === v); return i > 0 ? s[i - 1].version : null; };

// ---------- sign in: Google, then only the owner gets in ----------
let starting = false;
async function start() { if (starting) return; starting = true; try { await begin(); } finally { starting = false; } }
async function begin() {
  const { data } = await sb.auth.getSession();
  if (!data.session) return gate('');
  const { data: p, error } = await sb.from('profiles').select('is_owner').eq('id', data.session.user.id).maybeSingle();
  if (error) return offline(); // not reached is not "not the owner": nobody is signed out, and nothing opens
  if (!p?.is_owner) { const mail = data.session.user.email ?? ''; await sb.auth.signOut(); return gate(`נכנסת עם ${mail}, והוא לא הבעלים של Strive. צריך להיכנס עם חשבון Google של בעל הפרויקט.`); }
  me = data.session.user; $('#gate').hidden = true;
  if (!(await locked())) return;
  await enter();
}
/** The server did not answer. The page stays closed and empty until it is loaded again. */
function offline() { gate('השרת לא ענה, ולכן הניהול לא נפתח. כדאי לבדוק את החיבור לאינטרנט ולטעון את הדף שוב.'); }
async function enter() { $('#who').textContent = me.email ?? ''; await load(); $('#app').hidden = false; show(view); }

// ---------- Touch ID on the Mac, Face ID on the iPhone (a passkey kept on this device) ----------
const LOCK = 'strive.lock', b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))), unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
let isOpen = false, hiddenAt = 0;
function locked() {
  return new Promise(async (done) => {
    const cred = store.get(LOCK), fresh = sessionStorage.getItem('strive.fresh') === '1';
    const ok = window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
    wipe(); $('#lock').hidden = false; $('#lock-msg').textContent = '';
    if (!ok) { $('#lock-title').textContent = 'אין כאן זיהוי'; $('#lock-text').textContent = 'המכשיר או הדפדפן הזה לא תומך בטביעת אצבע או בזיהוי פנים, אז הניהול לא נפתח בו. פתחו ב-Chrome במק או ב-Safari באייפון.'; $('#unlock').hidden = true; return done(false); }
    $('#unlock').hidden = false;
    if (!cred && !fresh) { $('#lock-title').textContent = 'צריך להיכנס שוב'; $('#lock-text').textContent = 'כדי להגדיר טביעת אצבע או זיהוי פנים במכשיר הזה, צריך קודם להיכנס עם Google.'; $('#unlock').hidden = true; await sb.auth.signOut(); $('#lock').hidden = true; gate('היכנסו עם Google, ואז נגדיר את הזיהוי במכשיר הזה.'); return done(false); }
    $('#lock-title').textContent = cred ? 'נעול' : 'הגדרת זיהוי במכשיר הזה';
    $('#lock-text').textContent = cred ? 'פתיחה עם טביעת אצבע במחשב או זיהוי פנים בטלפון.' : 'מעכשיו הניהול ייפתח רק עם טביעת האצבע (במחשב) או זיהוי הפנים (בטלפון). לוחצים פעם אחת כדי להגדיר.';
    $('#unlock').textContent = cred ? 'פתיחה' : 'הגדרה';
    $('#unlock').onclick = async () => {
      $('#lock-msg').textContent = '';
      try {
        if (!cred) {
          const c = await navigator.credentials.create({ publicKey: { challenge: rnd(32), rp: { name: 'Strive ניהול', id: location.hostname }, user: { id: rnd(16), name: me.email ?? 'owner', displayName: 'Strive ניהול' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }], authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000 } });
          store.set(LOCK, b64(c.rawId)); sessionStorage.removeItem('strive.fresh');
        } else {
          const a = await navigator.credentials.get({ publicKey: { challenge: rnd(32), rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: unb64(cred) }], userVerification: 'required', timeout: 60000 } });
          if (!(new Uint8Array(a.response.authenticatorData)[32] & 4)) throw new Error('not verified');
        }
        isOpen = true; $('#lock').hidden = true; done(true);
      } catch (e) { $('#lock-msg').textContent = e?.name === 'NotAllowedError' ? 'הזיהוי בוטל או לא הצליח. נסו שוב.' : 'הזיהוי לא עבד. נסו שוב.'; }
    };
  });
}
$('#lock-out').onclick = async () => { await sb.auth.signOut(); $('#lock').hidden = true; gate(''); };
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (isOpen && me && Date.now() - hiddenAt > 5 * 60 * 1000) { isOpen = false; locked().then((ok) => { if (ok) enter(); }); }
});
/** Nothing stays on the page behind the lock: the numbers and names are removed, and read again after opening. */
const EMPTY = () => ({ ai: null, versions: [], tasks: [], events: [], profiles: [], costs: [], crashes: [], reports: [], garmin: 0, sources: [], invites: [], leaving: [], weeks: [], anon: [], reviewers: [], codeUntil: null, later: [], docs: [], strava: null, board: null, feats: { list: [], by: {}, at: {} } });
function wipe() { D = EMPTY(); since = null; $('#app').hidden = true; $('#view').innerHTML = ''; $('#track').innerHTML = ''; $('#who').textContent = ''; badge(0); dropFiles(); shutFeat(); }
function gate(msg) { isOpen = false; me = null; wipe(); $('#gate').hidden = false; $('#gate-msg').textContent = msg; }
$('#signin').onclick = async () => {
  sessionStorage.setItem('strive.fresh', '1');
  $('#gate-msg').textContent = 'פותח את Google…';
  const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
  if (error) $('#gate-msg').textContent = 'הכניסה לא נפתחה. אפשר לנסות שוב.';
};
$('#signout').onclick = async () => { await sb.auth.signOut(); store.set('strive.view', ''); gate(''); };
$('#refresh').onclick = async () => { const ok = await load(); show(view); toast(ok ? 'עודכן' : 'חלק מהנתונים לא נטענו'); };
setInterval(async () => { if (isOpen && !document.hidden && !$('#app').hidden && view === 'overview') { await load(); if (isOpen && view === 'overview') show(view); } }, 5 * 60 * 1000);
document.querySelectorAll('.nav').forEach((b) => (b.onclick = () => { show(AREA[b.dataset.area]?.[0] ?? b.dataset.area); scrollTo(0, 0); }));

async function load() {
  let failed = 0;
  const all = async (q) => { const { data, error } = await q; if (error) failed++; return data ?? []; };
  // the server gives at most 1,000 rows at a time, so a long list is read page by page
  const pages = async (q) => { const out = []; for (let from = 0; from < 200000; from += 1000) { const part = await all(q().range(from, from + 999)); out.push(...part); if (part.length < 1000) break; } return out; };
  const [versions, tasks, events, profiles, costs, crashes, reports, garmin] = await Promise.all([
    all(sb.from('app_versions').select('*')),
    all(sb.from('tasks').select('*').order('sort')),
    pages(() => sb.from('usage_events').select('event, app_version, install_id, day').order('id')),
    all(sb.from('profiles').select('id, name, last_name, status, created_at, approved_at, usage_ok, crash_ok, is_owner')),
    all(sb.from('project_costs').select('*').order('id')),
    all(sb.from('crash_reports').select('id, created_at, app_version, os, screen, message').order('created_at', { ascending: false }).limit(500)),
    all(sb.from('reports').select('id, text, handled, created_at, about, reporter').order('created_at', { ascending: false })),
    sb.from('usage_events').select('id', { count: 'exact', head: true }).eq('event', 'connected_garmin').then((r) => r.count ?? 0),
  ]);
  // The owner-only views: each is a function on the server that answers only to the owner.
  const [sources, invites, leaving, weeks, anon, reviewers, code, later, docs] = await Promise.all([all(sb.rpc('owner_sources')), all(sb.rpc('owner_invites')), all(sb.rpc('owner_leaving')), all(sb.rpc('owner_activity', { weeks: 26 })), all(sb.rpc('owner_anon_weeks', { weeks: 26 })), all(sb.rpc('owner_reviewers')), all(sb.rpc('owner_review_code')), all(sb.from('owner_later').select('who')), all(sb.from('owner_docs').select('id, sort, title, note, link, size, updated_at').order('sort'))]);
  const ai = await sb.rpc('owner_ai').then((r) => (Array.isArray(r.data?.months) ? r.data : null)); // 052; null until the server has it
  // The table of features: one row for the list, and one for each version (owner_settings, 035).
  const feats = readFeats(await all(sb.from('owner_settings').select('key, value').like('key', 'features%')));
  // Migrations 035 and 037. If they do not answer, the pages say so and show the rest.
  const [{ data: bd }, cf] = await Promise.all([sb.rpc('owner_board', { weeks: 26 }), sb.from('owner_settings').select('value').eq('key', 'boards')]);
  const table = Array.isArray(bd?.counts) ? bd : null; shared = !cf.error;
  if (!editing && cf.data?.[0]) { conf = readConf(cf.data[0].value); store.set(CONF, JSON.stringify(conf)); }
  if (table) { // the older function counts what is left on the server, and plans leave it a day after they pass
    const at = new Map(table.counts.map((x) => [`${x.week} ${x.what}`, x.n])), of = (w, k) => at.get(`${w} ${k}`) ?? 0;
    weeks.length = 0; for (const w of lastWeeks(26)) weeks.push({ week: w, friendships: of(w, 'friends'), planned: of(w, 'planned'), from_calendar: of(w, 'from_calendar'), asked: of(w, 'asked'), joined: of(w, 'joined'), runs_in: of(w, 'runs'), shared: of(w, 'shared'), kudos: of(w, 'kudos'), comments: of(w, 'comments') });
  }
  weeks.sort((a, b) => String(a.week).localeCompare(String(b.week))); // oldest first
  D = { versions, tasks, events, profiles, costs, crashes, reports, garmin, sources, invites, leaving, weeks, anon, reviewers, codeUntil: code[0]?.open_until ?? null, later: later.map((x) => x.who), docs, strava: D.strava, board: table, feats, ai };
  realOnly();
  const wait = pending().length; badge(wait + openReports().length);
  $('#stale').hidden = !failed; $('#stale').textContent = failed ? 'חלק מהנתונים לא נטענו. אפשר ללחוץ על רענון.' : '';
  if (!failed) remember();
  if (!failed) $('#read-at').textContent = `עודכן ${new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
  if (pick !== 'all' && !versions.some((v) => v.version === pick) && !feats.by[pick]) pick = 'all';
  return !failed;
}

// ---------- live: only real people are counted ----------
/** Everyone who signed up, without the owner and without the ones put aside with "not now", such as the owner's own second account. The trial accounts were deleted from the server on 22.12.2026. */
const people = () => D.profiles.filter((p) => !p.is_owner && !D.later.includes(p.id));
const openReports = () => D.reports.filter((x) => !x.handled);
/** What waits is written beside "people" and in the title of the window, so it is seen without opening the page. */
function badge(n) { $('#wait-badge').hidden = !n; $('#wait-badge').textContent = n; document.title = n ? `(${n}) Strive ניהול` : 'Strive ניהול'; }
/** Waiting for an answer now, without the ones the owner put aside for later. */
const pending = () => people().filter((p) => p.status === 'pending');
/** Our own trial builds (versions marked as a test) never enter a number. */
function realOnly() {
  const tests = new Set(D.versions.filter((v) => v.stage === 'test').map((v) => v.version)), ids = new Set(people().map((p) => p.id)), ok = (v) => !tests.has(v);
  D.events = D.events.filter((e) => ok(e.app_version)); D.crashes = D.crashes.filter((c) => ok(c.app_version));
  D.sources = D.sources.filter((x) => ids.has(x.id)); D.garmin = D.sources.filter((x) => x.garmin_since).length;
  if (!ids.size) { D.weeks = []; D.anon = []; D.events = []; D.crashes = []; } // before the first person, whatever arrived is ours
}
const zeroNote = () => (people().length ? '' : '<p class="quiet-note">עוד לא נכנסו משתמשים. המספרים יעלו לבד כשמישהו יירשם.</p>');

// ---------- numbers by version ----------
function stats(v) {
  const ev = D.events.filter((e) => v === 'all' || e.app_version === v), installs = new Set(ev.map((e) => e.install_id).filter(Boolean));
  const n = {}; for (const k of Object.keys({ ...EVENTS, ...EVENTS_NEXT })) n[k] = 0; for (const e of ev) if (e.event in n) n[e.event]++;
  const crashes = D.crashes.filter((c) => v === 'all' || c.app_version === v).length;
  return { installs: installs.size, ...n, crashes, crashRate: n.opened ? (crashes / n.opened) * 100 : 0, perUser: (k) => (installs.size ? n[k] / installs.size : 0) };
}
/** Who came back: each install counted under the version it was first seen on. */
function comeback() {
  const first = new Map(), last = new Map(), today = new Date();
  for (const e of [...D.events].sort((a, b) => a.day.localeCompare(b.day))) {
    if (!e.install_id) continue;
    if (!first.has(e.install_id)) first.set(e.install_id, { day: e.day, v: e.app_version ?? '?' });
    if (e.event === 'opened') last.set(e.install_id, e.day);
  }
  const out = {};
  for (const [id, f] of first) {
    const r = (out[f.v] ??= { n: 0, d1: [0, 0], d7: [0, 0], d30: [0, 0] }), age = (today - new Date(f.day)) / 864e5, gap = (new Date(last.get(id) ?? f.day) - new Date(f.day)) / 864e5;
    r.n++;
    for (const [k, d] of [['d1', 1], ['d7', 7], ['d30', 30]]) if (age >= d) { r[k][1]++; if (gap >= d) r[k][0]++; }
  }
  return out;
}
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
function delta(now, was, lowerIsGood = false) {
  if (was === null || was === undefined) return '<div class="delta flat">אין גרסה קודמת</div>';
  if (!was && !now) return '<div class="delta flat">ללא שינוי</div>';
  const d = was ? ((now - was) / was) * 100 : 100, good = lowerIsGood ? d < 0 : d > 0;
  if (Math.abs(d) < 1) return '<div class="delta flat">ללא שינוי</div>';
  return `<div class="delta ${good ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${Math.abs(Math.round(d))}% מול ${esc(prevOf(pick))}</div>`;
}
const kpi = (label, value, d = '') => `<div class="panel kpi"><div class="label">${label}</div><div class="value">${value}</div>${d}</div>`;
const fmt = (x, digits = 0) => (Number.isFinite(x) ? x.toLocaleString('he-IL', { maximumFractionDigits: digits, minimumFractionDigits: digits }) : '—');

// ---------- the version track ----------
function track() {
  const nodes = [`<button class="node all ${pick === 'all' ? 'on' : ''}" data-v="all"><span class="dot"></span><span class="v">הכול</span><span class="d">כל הגרסאות</span></button>`]
    .concat(sorted().map((v) => `<button class="node ${v.stage === 'store' ? 'store' : ''} ${pick === v.version ? 'on' : ''}" data-v="${esc(v.version)}" aria-pressed="${pick === v.version}"><span class="dot"></span><span class="v">${esc(v.version)}</span><span class="d">${!v.released && D.feats.at[v.version]?.sent ? `נשלחה ${day(D.feats.at[v.version].sent)}` : v.stage === 'store' && !v.released ? 'בדרך לחנות' : `${v.stage === 'store' ? 'חנות' : 'בדיקה'}${v.released ? `, ${day(v.released)}` : ''}`}</span></button>`));
  $('#track').innerHTML = nodes.join('');
  $('#track').querySelectorAll('.node').forEach((b) => (b.onclick = () => { pick = b.dataset.v; show(view); }));
}

function show(v) {
  const to = VIEWS[v] ? v : 'overview'; if (to !== view) { if (editing) { conf = readConf(JSON.parse(editing)); editing = null; toast('השינויים בדשבורד לא נשמרו'); } week = null; more = null; how = false; }
  view = to; if (view !== 'versions' && pick !== 'all' && !D.versions.some((x) => x.version === pick)) pick = 'all'; const area = areaOf(view), parts = AREA[area] ?? [];
  document.querySelectorAll('.nav').forEach((b) => { const on = b.dataset.area === area; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#title').textContent = AREA_NAME[area] ?? VIEWS[view][0]; $('#sub').textContent = pick === 'all' || view === 'versions' || !BY_VERSION.includes(view) ? '' : `גרסה ${pick}`;
  const tag = { invites: D.leaving.length, reports: openReports().length, people: pending().length, ideas: ideas().filter((x) => !x.verdict).length, versions: unread().length };
  $('#parts').hidden = parts.length < 2; $('#parts').innerHTML = parts.map((p) => `<button class="part ${p === view ? 'on' : ''}" data-part="${p}" title="${VIEWS[p][1]}" aria-pressed="${p === view}">${VIEWS[p][0]}${tag[p] ? ` (${tag[p]})` : ''}</button>`).join('');
  document.querySelectorAll('.part').forEach((b) => (b.onclick = () => show(b.dataset.part)));
  $('#track-box').hidden = !BY_VERSION.includes(view) || view === 'versions' || (!D.events.length && !D.crashes.length); track(); $('#view').innerHTML = R[view](); [...document.querySelectorAll('#view .primary')].slice(1).forEach((b) => b.classList.replace('primary', 'soft')); (W[view] ?? (() => {}))(); // one strong key on a page
}

const R = {}, W = {};
// ---------- private documents: read from the server only when this page opens, and dropped when the lock closes ----------
const files = new Map(); // id -> { at, url }
function dropFiles() { for (const f of files.values()) URL.revokeObjectURL(f.url); files.clear(); }
const mb = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
R.docs = () => (D.docs.length ? `<div class="grid g2">${D.docs.map((d) => {
  const f = files.get(d.id), ready = f && f.at === d.updated_at, name = `strive-${d.id}-${String(d.updated_at ?? '').slice(0, 10)}.pdf`;
  return `<div class="panel doc"><h2>${esc(d.title)}</h2><p>${esc(d.note)}</p><p class="mute small">${d.updated_at ? `עודכן ${day(d.updated_at)}, ${mb(d.size)}` : 'עוד לא הועלה קובץ'}</p>
    <div class="row">${!d.updated_at ? '' : ready ? `<a class="primary" href="${f.url}" target="_blank" rel="noopener">לפתוח</a><a class="quiet" href="${f.url}" download="${esc(name)}">להוריד</a>` : '<span class="mute small" role="status">טוען את הקובץ…</span>'}
    <label class="quiet pick">${d.updated_at ? 'להחליף קובץ' : 'להעלות קובץ'}<input type="file" accept="application/pdf,.pdf" data-doc="${esc(d.id)}"></label></div>
    ${/^https:\/\//.test(d.link ?? '') ? `<p class="small"><a href="${esc(d.link)}" target="_blank" rel="noopener noreferrer">לדף האינטרנט</a> <span class="mute">(נפתח רק בחשבון Claude שלך)</span></p>` : ''}</div>`; }).join('')}</div>`
  : '<p class="calm">המסמכים לא נטענו. אפשר ללחוץ על רענון.</p>');
W.docs = async () => {
  document.querySelectorAll('[data-doc]').forEach((el) => (el.onchange = () => putDoc(el.dataset.doc, el.files[0])));
  const need = D.docs.filter((d) => d.updated_at && files.get(d.id)?.at !== d.updated_at); if (!need.length) return;
  const who = me; let bad = 0;
  await Promise.all(need.map(async (d) => {
    const { data, error } = await sb.from('owner_docs').select('file').eq('id', d.id).single();
    if (error || !data?.file) { bad++; return; }
    if (me !== who || $('#app').hidden) return; // locked or signed out meanwhile
    if (files.has(d.id)) URL.revokeObjectURL(files.get(d.id).url);
    files.set(d.id, { at: d.updated_at, url: URL.createObjectURL(new Blob([unb64(data.file)], { type: 'application/pdf' })) });
  }));
  if (bad) return void toast('קובץ אחד או יותר לא נטען. אפשר ללחוץ על רענון.');
  if (view === 'docs' && me === who && !$('#app').hidden) show('docs');
};
async function putDoc(id, f) {
  if (!f) return;
  if (f.size > 5.9e6) return toast('הקובץ גדול מדי. עד 6 MB.');
  const file = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = no; r.readAsDataURL(f); }).catch(() => '');
  if (!file.startsWith('JVBERi')) return toast('זה לא קובץ PDF');
  toast('מעלה…');
  const { data, error } = await sb.from('owner_docs').update({ file, updated_at: new Date().toISOString() }).eq('id', id).select('id, sort, title, note, link, size, updated_at').single();
  if (error) return toast('ההעלאה לא הצליחה. הקובץ הקודם נשאר.');
  D.docs = D.docs.map((d) => (d.id === id ? data : d)); show('docs'); toast('הקובץ נשמר');
}

// ---------- overview ----------
/** Everything that waits for the owner, and nothing that takes care of itself. Each row says who and what, and its key opens the exact place: a report, the card of one person, or a page. */
function waiting() {
  const out = [], add = (title, text, key, to, more) => out.push({ title, text, key, to, ...more });
  for (const x of openReports()) add(x.about ? `דיווח על ${nameOf(x.about)}` : `משוב${x.reporter ? ` מ${nameOf(x.reporter)}` : ''}`, `״${cut(x.text)}״, ${ago(x.created_at)}`, 'לפתוח', 'reports', { main: true });
  for (const p of pending()) add(`${full(p)}: בקשת הצטרפות`, `${ago(p.created_at)}`, 'לפתוח', 'people', { main: true });
  for (const p of people().filter((y) => y.status === 'approved')) { const s = personState(p); if (s.to === 'sources') add(full(p), s.why, 'מה לעשות', 'people', { who: p.id }); }
  const c = D.crashes.filter((x) => fresh(x.created_at)).length; if (c) add('קריסות השבוע', say(c, 'דוח אחד', 'דוחות'), 'לפתוח', 'crashes');
  for (const x of redCharts()) add(PARTS_OF[x.k].l, x.h.replace(/<[^>]+>/g, ''), 'לראות את הגרף', 'glance', { chart: x.k });
  const i = ideas().filter((t) => !t.verdict).length; if (i) add('רעיונות בלי החלטה', say(i, 'רעיון אחד', 'רעיונות'), 'לעבור עליהם', 'ideas');
  return out;
}
/** What changed since the visit before this one. On this device only, and without a name: how much there was then, and the status of each feature. */
const SEEN = 'strive.seen', APART = 36e5; // less than an hour between two readings is one visit
let since = null;
const snapshot = () => ({ at: Date.now(), week: lastWeeks(1)[0], n: Object.fromEntries(['planned', 'from_calendar', 'joined', 'runs_in', 'friendships'].map((k) => [k, fromWeeks(k)(lastWeeks(1))[0]])), v: Object.fromEntries(featVersions().map((v) => [v, { l: verState(v).l, s: Object.fromEntries(D.feats.list.map((f) => [f.id, featOf(v, f.id).s])) }])) });
function remember() {
  let was = null; try { was = JSON.parse(store.get(SEEN) ?? 'null'); } catch { /* a broken note is as good as none */ }
  const ok = (x) => x && Number.isFinite(x.at) && x.at <= Date.now() && typeof x.n === 'object' && typeof x.v === 'object' && x.n && x.v; if (!ok(was?.last)) was = null;
  since = was ? (Date.now() - was.last.at > APART ? was.last : ok(was.since) ? was.since : null) : null;
  store.set(SEEN, JSON.stringify({ since, last: snapshot() }));
}
/** New runs by the way they came: set in the app, or read from the phone's calendar. Before migration 048 the server gives only the whole, and only when everyone uses one way is it known which. */
const byWay = (all, cal) => { const p = D.board?.plans, known = D.board?.counts.some((x) => x.what === 'from_calendar'), c = known ? Math.min(all, cal) : p?.calendar && !p.both && !p.written ? all : 0; return [all - c, c]; };
function changed() {
  const out = [], from = since?.at ?? Date.now() - 7 * 864e5, later = (d) => d && new Date(d).getTime() > from, add = (l, text, to, more) => out.push({ l, text, to, ...more });
  const came = people().filter((p) => p.status === 'approved' && later(p.created_at)); if (came.length) add('אנשים', `${say(came.length, 'הצטרפות אחת', 'הצטרפויות')}: ${came.slice(0, 4).map((p) => p.name || 'בלי שם').join(', ')}${came.length > 4 ? ` ועוד ${came.length - 4}` : ''}`, 'people');
  if (since) {
    const weeks = lastWeeks(26).filter((w) => w >= since.week), more = (k) => Math.max(0, fromWeeks(k)(weeks).reduce((a, x) => a + x, 0) - Number(since.n[k] ?? 0));
    const [app, cal] = byWay(more('planned'), more('from_calendar'));
    const runs = [[app, 'ריצה אחת נקבעה באפליקציה', 'ריצות נקבעו באפליקציה'], [cal, 'ריצה אחת נכנסה מהיומן שבטלפון', 'ריצות נכנסו מהיומן שבטלפון'], [more('joined'), 'הצטרפות אחת לריצה', 'הצטרפויות לריצות'], [more('runs_in'), 'ריצה אחת הגיעה לשרת', 'ריצות הגיעו לשרת']].filter((x) => x[0]).map(([n, one, many]) => say(n, one, many)); if (runs.length) add('ריצות', runs.join(', '), 'glance');
    const pals = more('friendships'); if (pals) add('חברויות', say(pals, 'חברות חדשה אחת', 'חברויות חדשות'), 'glance');
    for (const v of featVersions().reverse()) {
      const old = since.v[v]; if (!old) { add(`גרסה ${v}`, 'נוספה', 'versions', { v }); continue; }
      const moved = D.feats.list.filter((f) => (old.s?.[f.id] ?? 'none') !== featOf(v, f.id).s), l = verState(v).l, words = [old.l !== l && l, moved.length && `${moved.slice(0, 2).map((f) => `${f.n}: ${FEAT[featOf(v, f.id).s]?.[0] ?? 'ירד'}`).join(', ')}${moved.length > 2 ? `, ועוד ${moved.length - 2}` : ''}`].filter(Boolean);
      if (words.length) add(`גרסה ${v}`, words.join('. '), 'versions', { v });
    }
  }
  const c = D.crashes.filter((x) => later(x.created_at)).length; if (c) add('תקלות', say(c, 'קריסה אחת', 'קריסות'), 'crashes');
  if (D.leaving.length) add('עוזבים', say(D.leaving.length, 'חשבון אחד יימחק לבד', 'חשבונות יימחקו לבד'), 'invites');
  return out;
}
/** Lists of changes the owner has not approved yet. Counted beside the page's name, not on the opening page. */
const unread = () => D.versions.filter((x) => !x.approved && x.changes?.length);
const cut = (s, n = 70) => { const x = String(s ?? '').replace(/[.\s]+$/, ''); return x.length > n ? x.slice(0, n) + '…' : x; };
const fresh = (d) => Date.now() - new Date(d) < 7 * 864e5;
/** One or many, the way it is said in Hebrew. */
const say = (n, one, many) => (n === 1 ? one : `${fmt(n)} ${many}`);
/** The numbers in words: one line for each subject, only what can be read from them, and never a guess at the reason. Runs are told for the last whole week, because the week that has not ended is always lower. */
function summary() {
  const out = [], add = (l, text, to) => out.push({ l, text, to }), n = inside().length, wait = pending().length, two = lastWeeks(3);
  const news = inside().filter((p) => fresh(p.approved_at ?? p.created_at)).length, waits = wait ? ` ${say(wait, 'אדם אחד מחכה', 'מחכים')} לאישור שלך.` : '';
  add('אנשים', n ? `${say(n, 'משתמש אחד', 'משתמשים')} בפנים${news ? `, ${news === n ? (n === 1 ? 'והוא נכנס' : 'וכולם נכנסו') : say(news, 'אחד מהם נכנס', 'מהם נכנסו')} ב-7 הימים האחרונים` : ', ואף אחד חדש ב-7 הימים האחרונים'}.${waits}` : waits.trim() || 'אף אחד עוד לא נרשם.', 'people');
  if (n) {
    const [, open, now] = series('planned', two), [, joined] = series('joined', two);
    const [, was, is] = fromWeeks('from_calendar')(two), way = (all, c) => { const [a, b] = byWay(all, c); return [a && say(a, 'ריצה אחת נקבעה באפליקציה', 'ריצות נקבעו באפליקציה'), b && say(b, 'ריצה אחת נכנסה מהיומן שבטלפון', 'ריצות נכנסו מהיומן שבטלפון')].filter(Boolean).join(', ו-'); };
    add('ריצות', `${open ? `בשבוע שעבר ${way(open, was)}, ${joined ? `והיו ${say(joined, 'הצטרפות אחת', 'הצטרפויות')}` : 'ואף אחד לא הצטרף'}.` : 'בשבוע שעבר לא נכנסו ריצות חדשות.'} ${now ? `השבוע עד עכשיו: ${way(now, is)}.` : 'השבוע עוד לא נכנסה ריצה חדשה.'}`, 'glance');
    const b = answer('back'); add('חוזרים', returning().n ? `${b.t}.` : 'עוד אין נתונים מהטלפונים.', 'glance');
    const s = D.board ? stuck() : null; if (s) add('כדאי לחזק', `${s.name}. ${s.t} ${s.todo}`, 'glance');
  }
  const c = D.crashes.filter((x) => fresh(x.created_at)).length, o = openReports().length, h = linked().filter((x) => fix(x)).length;
  const bad = [c && `${say(c, 'קריסה אחת', 'קריסות')} ב-7 הימים האחרונים`, o && say(o, 'דיווח אחד פתוח', 'דיווחים פתוחים'), h && `${say(h, 'חיבור Garmin אחד', 'חיבורי Garmin')} שצריך לבדוק`].filter(Boolean);
  add('תקלות', bad.length ? `${bad.join(', ')}.` : 'אין קריסות, אין דיווחים פתוחים, ואין חיבור שצריך לבדוק.', c ? 'crashes' : o ? 'reports' : h ? 'sources' : 'crashes');
  add('עלות', `₪${fmt(monthly())} בחודש${n ? `, שהם ₪${fmt(monthly() / n, monthly() % n ? 1 : 0)} לכל משתמש` : ''}.`, 'costs');
  return out;
}
/** The first thing in the app and on the first dashboard: the answer, and under it the summary. Each line opens the page it talks about. */
/** Counts are bold, so the eye finds them. A length of time (\u05d1-7 days) is not a count. */
const strong = (t) => t.replace(/(^|[ ₪(])(\d[\d,.]*\d|\d)(?=[ .,%]|$)/g, '$1<strong>$2</strong>');
const summaryList = () => `<ul class="news">${summary().map((x) => `<li><button data-go="${x.to}"><span class="mute">${x.l}</span><span>${strong(x.text)}</span></button></li>`).join('')}</ul>`;
const sinceWords = () => { if (!since) return 'ב-7 הימים האחרונים'; const n = daysSince(since.at), h = new Date(since.at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }); return `מאז הביקור הקודם, ${n === 0 ? 'היום' : n === 1 ? 'אתמול' : day(since.at)} ב-${h}`; };
R.overview = () => {
  const wait = waiting(), news = changed(), top = !wait.length ? 'אין כרגע שום דבר שמחכה לך.' : `${say(wait.length, 'דבר אחד מחכה לך', 'דברים מחכים לך')}.`;
  return `
  <p class="folk-say">${top}</p>
  ${wait.length ? `<ul class="asks panel">${wait.map((x) => `<li class="ask"><div><b>${esc(x.title)}</b><p class="mute">${esc(x.text)}</p></div><button class="${x.main ? 'primary' : 'soft'}" ${x.who ? `data-person="${esc(x.who)}"` : x.chart ? `data-chart="${x.chart}"` : `data-go="${x.to}"`}>${x.key}</button></li>`).join('')}</ul>` : ''}
  <h2 class="section">מה השתנה <span class="mute small">${sinceWords()}</span></h2>
  <div class="panel">${news.length ? `<ul class="news">${news.map((x) => `<li><button data-go="${x.to}" ${x.v ? `data-of-version="${esc(x.v)}"` : ''}><span class="mute">${esc(x.l)}</span><span>${esc(x.text)}</span></button></li>`).join('')}</ul>` : '<p class="calm">שום דבר לא השתנה.</p>'}</div>
  <details class="section panel fold"><summary><span>המספרים בקצרה</span></summary>${summaryList()}</details>`;
};
W.overview = () => {
  goLinks(); document.querySelectorAll('[data-of-version]').forEach((b) => (b.onclick = () => { pick = b.dataset.ofVersion; show('versions'); scrollTo(0, 0); }));
  document.querySelectorAll('[data-chart]').forEach((b) => (b.onclick = () => openChart(b.dataset.chart)));
  document.querySelectorAll('[data-person]').forEach((b) => (b.onclick = () => { show('people'); scrollTo(0, 0); openPerson(b.dataset.person); }));
};
/** Opens the charts at one of them, unfolded, with a mark around it. */
function openChart(k) { const x = conf.boards.glance.find((y) => y.m === k); if (x?.shut) { delete x.shut; saveConf(); } show('glance'); const el = document.querySelector(`[data-part-of="${k}"]`); if (el) { el.classList.add('found'); el.scrollIntoView({ block: 'center' }); } }
const goLinks = () => document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => { show(b.dataset.go); scrollTo(0, 0); }));

// ---------- dashboards: three pages, each a list of parts the owner picks, orders and resizes ----------
const iso = (d) => d.toLocaleDateString('sv-SE'), monday = (d) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return iso(x); };
const lastWeeks = (n) => Array.from({ length: n }, (_, i) => { const x = new Date(); x.setDate(x.getDate() - 7 * (n - 1 - i)); return monday(x); }); // oldest first
const short = (w) => new Date(w + 'T12:00').toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });
const count = (w, what) => D.board?.counts.find((x) => x.week === w && x.what === what)?.n ?? 0;
const perWeek = (list, at) => (weeks) => { const c = list().map((x) => monday(at(x))); return weeks.map((w) => c.filter((x) => x === w).length); };
const fromWeeks = (k) => (weeks) => weeks.map((w) => Number(D.weeks.find((r) => String(r.week).slice(0, 10) === w)?.[k] ?? 0));
const fromAnon = (f) => (weeks) => weeks.map((w) => { const r = D.anon.find((x) => String(x.week).slice(0, 10) === w); return r ? Number(f(r)) : 0; });
const inside = () => people().filter((p) => p.status === 'approved' && !D.leaving.some((x) => x.id === p.id)), linked = () => { const ids = new Set(inside().map((p) => p.id)); return D.sources.filter((x) => ids.has(x.id)); };
const monthly = () => D.costs.filter((c) => c.status === 'paid').reduce((a, c) => a + perMonth(c), 0);
// Statistics without a name are on from the start, from 1.1.0 (Alon, 27.12.2026); the weekly totals of workouts also need the separate yes to health data. Turning off either one takes the person's earlier weeks out too (036, 041).
const CONSENT = 'נספרים רק טלפונים שבהם ״סטטיסטיקה בלי שם״ דולקת. היא דולקת מההתחלה, ואפשר לכבות אותה.', WEEKS_OF = 'נספר בלי שמות, ולכן גם האימונים שלך יכולים להיות בפנים. נספר רק מי שהסטטיסטיקה דולקת אצלו וגם אישר שימוש במידע בריאותי. מי שמכבה או מבטל יורד גם מהשבועות הקודמים, ולכן מספר ישן יכול לרדת. מגרסה 1.1.0.';

/** Every number that can stand on a dashboard. `weeks`: a number for each week. `now`: one number, true at this moment. `draw`: a view of its own.
 * `split`: one whole and its parts, for a pie. `many`: a few numbers for each week in one chart; `stack` when together they make one whole. `unit`: what is counted, written above the axis.
 * `sum`: weeks may be added up. Different people in different weeks may not, because the same person would be counted twice. */
const PARTS_OF = {
  together: { g: 'ריצות ביחד', unit: 'אנשים', l: 'רצו ביחד', how: 'כמה אנשים שונים רצו השבוע עם מישהו מהאפליקציה: או שהייתה ריצה שקבעו ואושר בה שותף, והזמן שלה עבר, או שסימנו אחרי הריצה עם מי רצו וחברים יכולים לראות אותה. מי שכתב ״לא אגיע״ לא נספר. גם רכיבה או שחייה ביחד נספרות. ריצות מ-Apple Health לא נספרות, לפי הכללים של Apple.', weeks: (w) => (D.board ? w.map((x) => count(x, 'together')) : null) },
  planned: { g: 'ריצות ביחד', unit: 'ריצות', l: 'ריצות חדשות ביומן', how: 'ריצות חדשות שנכנסו השבוע ליומן, וחבר יכול לראות אותן. נספרות גם ריצות שהגיעו לבד מהיומן שבטלפון, וגם של מי שעוד אין לו חבר. ריצה פרטית נשארת בטלפון ולא נספרת.', weeks: fromWeeks('planned'), sum: true },
  brought: { g: 'ריצות ביחד', l: 'ריצות חדשות: מהאפליקציה או מהיומן', how: 'ריצות חדשות שנכנסו השבוע ליומן, לפי הדרך: מי שקבע אותן בתוך Strive Together, או שהאפליקציה קראה אותן מהיומן שבטלפון, של Google או של Apple.', many: (w) => { if (!D.board) return null; const c = fromWeeks('from_calendar')(w), x = PARTS_OF.planned.weeks(w).map((n, i) => byWay(n, c[i])); return [{ l: 'נקבעו באפליקציה', c: 1, v: x.map((y) => y[0]) }, { l: 'מהיומן שבטלפון', c: 5, v: x.map((y) => y[1]) }]; }, stack: true, look: 'cols', unit: 'ריצות', size: 2 },
  asked: { g: 'ריצות ביחד', unit: 'בקשות', l: 'רצו להצטרף', how: 'כמה פעמים ביקשו השבוע להצטרף לריצה של חבר, או אמרו כן להזמנה.', weeks: fromWeeks('asked'), sum: true },
  joined: { g: 'ריצות ביחד', unit: 'הצטרפויות', l: 'הצטרפו לריצה', how: 'בקשות מהשבוע שקיבלו כן, והזמנות מהשבוע שאמרו להן כן.', weeks: fromWeeks('joined'), sum: true },
  flow: { g: 'ריצות ביחד', l: 'מריצה פתוחה להצטרפות', how: 'שלושה מספרים לכל שבוע: ריצות חדשות שנכנסו ליומן, גם מהיומן שבטלפון, כמה פעמים רצו להצטרף, וכמה הצטרפויות אושרו. הם לא חלקים של אותו שלם, כי לריצה אחת יכולות להיות כמה בקשות.', many: (w) => [['נכנסו ליומן', 1, 'planned'], ['רצו להצטרף', 2, 'asked'], ['הצטרפו', 3, 'joined']].map(([l, c, k]) => ({ l, c, v: PARTS_OF[k].weeks(w) })), look: 'line', unit: 'כמות', size: 2 },
  open: { g: 'ריצות ביחד', l: 'מה קורה לריצה פתוחה', how: 'ריצות שהיו פתוחות לחברים והזמן שלהן עבר, מחולקות לשלוש: היה שותף שאושר ולא ביטל, מישהו רצה להצטרף אבל לא היה שותף בסוף, או שאף אחד לא ביקש.', split: splitOpen, look: 'pie', unit: 'ריצות', size: 1 },
  opens: { g: 'ריצות ביחד', l: 'ריצות פתוחות, עם שותף ובלי', how: 'ריצות שהיו פתוחות לחברים והזמן שלהן עבר, לפי השבוע שבו היו. הגובה הוא כל הריצות.', many: (w) => (D.board ? [{ l: 'היה שותף', c: 1, v: w.map((x) => count(x, 'open_yes')) }, { l: 'בלי שותף', c: 0, v: w.map((x) => count(x, 'open') - count(x, 'open_yes')) }] : null), stack: true, look: 'cols', unit: 'ריצות', size: 2, lead: ([a, b]) => partLead(a, b, 'מהריצות הפתוחות היה שותף') },
  team: { g: 'ריצות ביחד', l: 'שניים, או יותר', how: 'ריצות ביחד שכבר היו, לפי מספר האנשים שהיו בהן. ריצה שכמה חברים סימנו נספרת פעם אחת. נספרות גם ריצות שהיית בהן, אם היה בהן עוד משתמש.', many: (w) => (D.board ? [{ l: 'שלושה ויותר', c: 1, v: w.map((x) => count(x, 'group')) }, { l: 'שניים', c: 5, v: w.map((x) => count(x, 'pair')) }] : null), stack: true, look: 'cols', unit: 'ריצות', size: 2, lead: ([a, b]) => partLead(a, b, 'מהריצות ביחד היו של יותר משניים') },
  home: { g: 'ריצות ביחד', l: 'הצטרפו מההמלצה במסך הבית', how: `מכל ההצטרפויות לריצה של חבר, כמה התחילו בלחיצה על ההמלצה שבמסך הבית. זה מראה מאיפה הגיעו, ולא מוכיח שבלי ההמלצה לא היו רצים. ${CONSENT}`, many: manyHome, stack: true, look: 'cols', unit: 'הצטרפויות', size: 2, lead: ([a, b]) => partLead(a, b, 'מההצטרפויות התחילו בהמלצה'), empty: 'יתחיל להתמלא אחרי עדכון של אפליקציית המשתמשים' },
  plans: { g: 'אנשים', l: 'איך מכניסים ריצות ליומן', how: 'כל משתמש נספר פעם אחת, לפי הריצות שחברים יכולים לראות. ״מהיומן שבטלפון״: ריצות שהאפליקציה קראה מיומן Google או Apple. מי שחיבר יומן ועוד אין בו ריצה נמצא ב״עוד לא קבעו״.', split: splitPlans, look: 'pie', unit: 'אנשים', size: 2, still: true },
  days: { g: 'ריצות ביחד', l: 'באילו ימים ושעות רצים', how: 'ריצות שהיו פתוחות לחברים והזמן שלהן עבר, לפי יום וחלק ביום. בוקר: 4 עד 11. צהריים: 11 עד 16. ערב: 16 עד 21. לילה: 21 עד 4.', draw: drawWhen, size: 2 },
  heat: { g: 'ריצות ביחד', l: 'ימים ושעות בטבלה אחת', how: 'ריצות שהיו פתוחות לחברים והזמן שלהן עבר, לפי יום וחלק ביום. בוקר: 4 עד 11. צהריים: 11 עד 16. ערב: 16 עד 21. לילה: 21 עד 4.', draw: drawTimes, size: 4 },
  hours: { g: 'ריצות ביחד', l: 'באיזה חלק ביום רצים', how: 'ריצות שהיו פתוחות לחברים והזמן שלהן עבר. בוקר: 4 עד 11. צהריים: 11 עד 16. ערב: 16 עד 21. לילה: 21 עד 4.', split: splitHours, look: 'pie', unit: 'ריצות', size: 1 },
  top: { g: 'ריצות ביחד', l: 'מתי הכי הרבה רצים', how: 'שלושת הזמנים עם הכי הרבה ריצות שהיו פתוחות לחברים והזמן שלהן עבר. בוקר: 4 עד 11. צהריים: 11 עד 16. ערב: 16 עד 21. לילה: 21 עד 4.', draw: drawTop, size: 2 },
  times: { g: 'ריצות ביחד', l: 'כמה ריצות בכל יום', how: 'היום והשעה של ריצות שהיו פתוחות לחברים והזמן שלהן עבר.', draw: drawDays, size: 2 },
  steps: { g: 'אנשים', l: 'איפה נתקעים', how: 'כל אדם נספר פעם אחת, לפי השלב הכי רחוק שהגיע אליו אי פעם. מי שהגיע לשלב נספר גם בכל השלבים שלפניו. האחוז: כמה מהשלב הקודם המשיכו. ״קבעו ריצה״: פתחו ריצה, ביקשו להצטרף לריצה של חבר, או אמרו כן להזמנה. מי שיש לו ריצות ביומן ואין לו חבר נספר רק בשלב הראשון.', draw: drawSteps, size: 2, still: true },
  in: { g: 'אנשים', l: 'משתמשים', how: 'כל מי שבפנים, בלי החשבון שלך, בלי חשבון הבדיקה של Apple ובלי מי שסימנת ״לא לספור״.', now: () => inside().length, note: () => (pending().length ? `ועוד ${pending().length} מחכים` : 'נכון לעכשיו'), to: 'people' },
  grow: { g: 'אנשים', l: 'משתמשים לאורך זמן', how: 'כמה משתמשים היו בסוף כל שבוע, לפי היום שבו נכנסו. נספר רק מי שנמצא היום: מי שמחק חשבון או נחסם יורד גם מהשבועות הקודמים.', weeks: (w) => { const c = inside().map((p) => monday(p.approved_at ?? p.created_at)); return w.map((x) => c.filter((y) => y <= x).length); }, level: true, look: 'line', unit: 'אנשים', size: 2 },
  link: { g: 'אנשים', l: 'מאיפה מגיעים האימונים', how: 'כל משתמש נספר פעם אחת. מי שמחובר גם ל-Garmin וגם ל-Strava נספר ב-Garmin. Apple Health: כמה טלפונים דיווחו שחיברו, רק כשהסטטיסטיקה דולקת. הריצות עצמן מ-Apple Health לא נספרות באף מספר כאן, לפי הכללים של Apple, ולכן ״לא ידוע״ יכול להיות גם מי שמחובר ל-Apple Health וכיבה את הסטטיסטיקה.', split: splitLink, look: 'pie', unit: 'אנשים', size: 1, still: true },
  fresh: { g: 'אנשים', unit: 'אנשים', l: 'הצטרפו', how: 'אנשים שנכנסו השבוע.', weeks: perWeek(inside, (p) => p.approved_at ?? p.created_at), sum: true },
  friends: { g: 'אנשים', unit: 'חברויות', l: 'חברויות חדשות', how: 'חברויות שאושרו, לפי השבוע שבו נשלחה הבקשה.', weeks: fromWeeks('friendships'), sum: true },
  invites: { g: 'אנשים', l: 'הזמנות שנוצלו', how: 'כמה הזמנות הביאו אדם לאפליקציה, מתוך כל ההזמנות שנוצרו ולא בוטלו. רק קודים של גרסה 1.0.0: קישור חברות אישי לא נספר כאן.', now: () => D.invites.filter((i) => i.used_by).length, note: () => `מתוך ${D.invites.filter((i) => !i.revoked).length}`, to: 'invites' },
  sent: { g: 'אנשים', l: 'מה קורה להזמנות', how: 'כל ההזמנות שנוצרו ולא בוטלו: אלה שהביאו אדם לאפליקציה, ואלה שעוד לא נוצלו. רק קודים של גרסה 1.0.0: קישור חברות אישי לא נספר כאן.', split: splitSent, look: 'pie', unit: 'הזמנות', size: 1, still: true },
  curve: { g: 'חזרה', l: 'כמה ממשיכים, שבוע אחרי שבוע', how: `מכל הטלפונים שכבר הגיעו לשבוע הזה, כמה אחוזים פתחו בו את האפליקציה. שבוע 0 הוא הפעם הראשונה, ולכן הוא תמיד 100%. השורה שמתחת לשבועות היא מספר הטלפונים. ${CONSENT}`, draw: drawCurve, size: 3, still: true },
  last: { g: 'חזרה', l: 'מתי פתחו לאחרונה', how: `כל הטלפונים שפתחו את האפליקציה אי פעם, לפי הפעם האחרונה. ${CONSENT}`, split: splitLast, look: 'pie', unit: 'טלפונים', size: 1, still: true },
  mix: { g: 'חזרה', l: 'טלפונים פעילים, חדשים וחוזרים', how: `טלפונים שפתחו את האפליקציה בכל שבוע. חדש: זה השבוע הראשון שלו. חוזר: כבר פתח בשבוע קודם. ${CONSENT}`, many: manyMix, stack: true, look: 'cols', unit: 'טלפונים', size: 2 },
  back: { g: 'חזרה', l: 'כמה חזרו', how: `כל נקודה היא טלפון. נקודה מלאה: פתחו את האפליקציה באותו שבוע מאז הפעם הראשונה. נספר רק מי שעבר לו מספיק זמן. ${CONSENT}`, draw: drawBack, size: 2, still: true },
  met: { g: 'חזרה', l: 'עם חבר חוזרים יותר?', how: `״הצטרפו״: קיבלו כן לבקשה להצטרף לריצה של חבר. מגרסה 1.1.0 נספר גם מי שסימן שרץ עם מישהו, גם אם כתב את השם ביד. נקודה מלאה: פתחו את האפליקציה ב-7 הימים האחרונים. נספרים טלפונים שהתחילו לפני שבועיים ויותר. זה קשר ולא הוכחה. ${CONSENT}`, draw: drawMet, size: 2, still: true },
  active: { g: 'חזרה', unit: 'טלפונים', l: 'טלפונים פעילים', how: `כמה טלפונים שונים פתחו את האפליקציה השבוע. ${CONSENT} גם הטלפון שלך נספר אם היא דולקת בו, כי המספר אנונימי.`, weeks: (w) => { const by = new Map(); for (const e of D.events) if (e.install_id) { const k = monday(e.day + 'T12:00'); by.set(k, (by.get(k) ?? new Set()).add(e.install_id)); } return w.map((x) => by.get(x)?.size ?? 0); } },
  kudos: { g: 'קהילה', unit: 'פרגונים', l: 'פרגונים', how: 'פרגונים שנתנו השבוע לריצה של חבר.', weeks: fromWeeks('kudos'), sum: true },
  comments: { g: 'קהילה', unit: 'תגובות', l: 'תגובות', how: 'תגובות שנכתבו השבוע. רק הכמות, לא התוכן.', weeks: fromWeeks('comments'), sum: true },
  shared: { g: 'קהילה', unit: 'אימונים', l: 'אימונים שחברים רואים', how: 'אימונים שהסתיימו השבוע והאדם בחר להראות לחברים. אימונים מ-Strava לא יכולים להופיע לחברים. ריצות מ-Apple Health לא נספרות, לפי הכללים של Apple.', weeks: fromWeeks('shared'), sum: true },
  workouts: { g: 'אימונים', unit: 'אימונים', l: 'אימונים', how: `כל האימונים בשבוע, גם לבד. ${WEEKS_OF}`, weeks: fromAnon((r) => r.workouts), sum: true },
  km: { g: 'אימונים', unit: 'ק״מ', l: 'קילומטרים', how: `סך הקילומטרים בשבוע. ${WEEKS_OF}`, weeks: fromAnon((r) => Math.round(r.km)), sum: true },
  company: { g: 'אימונים', unit: 'אימונים', l: 'אימונים עם חבר', how: `אימונים שהאדם סימן שהיה בהם חבר. ${WEEKS_OF}`, weeks: fromAnon((r) => r.together), sum: true },
  alone: { g: 'אימונים', l: 'אימונים, לבד ועם חבר', how: `כל האימונים בשבוע, מחולקים לפי מה שהאדם סימן. ${WEEKS_OF}`, many: (w) => { const a = PARTS_OF.workouts.weeks(w), b = PARTS_OF.company.weeks(w); return [{ l: 'עם חבר', c: 1, v: b }, { l: 'לבד', c: 0, v: a.map((x, i) => Math.max(0, x - b[i])) }]; }, stack: true, look: 'cols', unit: 'אימונים', size: 2, lead: shareLead, empty: 'יתחיל להתמלא מגרסה 1.1.0' },
  runs: { g: 'אימונים', unit: 'אימונים', l: 'אימונים מהשעון', how: 'אימונים מכל סוג שהגיעו לשרת מ-Garmin או מ-Strava, לפי היום שבו היו. אימון שהגיע משניהם נספר פעם אחת. מה שמגיע מ-Apple Health נשאר בטלפון.', weeks: fromWeeks('runs_in'), sum: true },
  garmin: { g: 'תקינות', l: 'מחוברים ל-Garmin', how: 'משתמשים עם חיבור פעיל ל-Garmin. מי שמביא ריצות מהאייפון לא נספר כאן.', now: () => linked().filter((x) => x.garmin_since).length, note: () => `מתוך ${inside().length}`, to: 'sources' },
  help: { g: 'תקינות', l: 'צריכים עזרה בחיבור', how: 'החיבור ל-Garmin פג, סירב, או ששום ריצה לא הגיעה.', now: () => linked().filter((x) => fix(x)).length, note: () => 'עם Garmin', to: 'sources' },
  crashes: { g: 'תקינות', unit: 'קריסות', l: 'קריסות', how: 'דוחות קריסה שהגיעו השבוע, רק ממי שהסכים לשלוח אותם.', weeks: perWeek(() => D.crashes, (c) => c.created_at), sum: true, low: true },
  reports: { g: 'תקינות', unit: 'דיווחים', l: 'דיווחים ומשוב', how: 'דיווחים על אנשים ומשוב כללי שהגיעו השבוע.', weeks: perWeek(() => D.reports, (x) => x.created_at), sum: true, low: true },
  cost: { g: 'כסף', l: 'עלות בחודש', how: `כל העלויות שסומנו ״משולם״. מנוי שנתי מחולק ל-12. דולר לפי ${USD} ש״ח, בערך.`, now: () => `₪${fmt(monthly())}`, note: () => 'בלי תשלומים חד פעמיים', to: 'costs' },
  costs: { g: 'כסף', l: 'על מה הכסף הולך', how: `העלות בחודש של כל מה שסומן ״משולם״. מנוי שנתי מחולק ל-12. תשלום חד פעמי לא נכלל. דולר לפי ${USD} ש״ח, בערך.`, split: splitCosts, look: 'pie', unit: '₪ בחודש', size: 1, still: true },
  each: { g: 'כסף', l: 'עלות למשתמש', how: 'העלות בחודש חלקי מספר המשתמשים.', now: () => (inside().length ? `₪${fmt(monthly() / inside().length, 1)}` : '—'), note: () => 'בחודש', to: 'costs' },
  says: { g: 'סיכום', l: 'מה זה אומר', how: 'משפטים שנכתבים לבד מתוך המספרים, רק לפי מה שאפשר לראות בהם. הם לא מנחשים למה זה קרה.', draw: drawSays, size: 2, still: true },
};
const LOOK = { num: 'מספר', cols: 'עמודות', line: 'קו', pie: 'עוגה', bars: 'פסים', table: 'טבלה' }, SIZE = { 1: 'שליש', 2: 'חצי', 3: 'שני שלישים', 4: 'כל הרוחב' };
/** The ways a part can be drawn. Parts of one whole never get a line, and different things never get a pie. */
const looks = (p) => (p.weeks ? (p.level ? ['num', 'line', 'table'] : ['num', 'cols', 'line', 'table']) : p.split ? ['pie', 'bars', 'table'] : p.many ? (p.stack ? ['cols', 'table'] : ['line', 'cols', 'table']) : []);
const lookOf = (k, v) => { const p = PARTS_OF[k], l = looks(p); return l.includes(v) ? v : p.look ?? l[0] ?? ''; };
const START = { // chosen by the owner on 27.12.2026: the funnel and eleven charts. The rest wait in the list of things to add.
  glance: [['steps', '', 3], ['link', 'pie', 1], ['together', 'cols', 2], ['grow', 'line', 2], ['alone', 'cols', 2], ['friends', 'cols', 2], ['mix', 'cols', 2], ['met', '', 2], ['days', '', 2], ['plans', 'pie', 2], ['team', 'cols', 2], ['home', 'cols', 2]],
};
const fresh0 = () => ({ span: 8, goals: {}, boards: Object.fromEntries(Object.entries(START).map(([k, l]) => [k, l.map(([m, v, w]) => ({ m, v, w }))])) });
/** What was saved is read with care: an unknown part, look or size is left out and never shown. */
function readConf(x) {
  const c = fresh0(); if (!x || typeof x !== 'object') return c;
  if ([4, 8, 12, 26].includes(x.span)) c.span = x.span;
  for (const [k, n] of Object.entries(x.goals ?? {})) if (Object.hasOwn(PARTS_OF, k) && PARTS_OF[k].weeks && Number.isInteger(n) && n > 0 && n < 1e6) c.goals[k] = n;
  for (const k of Object.keys(START)) if (Array.isArray(x.boards?.[k])) c.boards[k] = x.boards[k].filter((i) => i && Object.hasOwn(PARTS_OF, i.m)).slice(0, 24).map((i) => ({ m: i.m, v: lookOf(i.m, i.v), w: [1, 2, 3, 4].includes(i.w) ? i.w : 1, ...(i.shut === true ? { shut: true } : {}) }));
  return c;
}
const CONF = 'strive.boards';
let conf = readConf((() => { try { return JSON.parse(store.get(CONF)); } catch { return null; } })()), editing = null, week = null, shared = false, drag = null, more = null, how = false;
/** Kept on this device at once, and on the server so that the phone and the computer show the same. */
async function saveConf(say) {
  store.set(CONF, JSON.stringify(conf)); if (!shared) { if (say) toast('נשמר במכשיר הזה'); return; }
  const { error } = await sb.from('owner_settings').upsert({ key: 'boards', value: conf, at: new Date().toISOString() });
  if (say || error) toast(error ? 'נשמר רק במכשיר הזה. השמירה בשרת לא הצליחה' : 'נשמר, גם לטלפון וגם למחשב');
}
const series = (k, weeks) => PARTS_OF[k].weeks(weeks);
/** Clean steps for the scale, always whole numbers: 0, 1, 2, 3, 4 or 0, 5, 10, 15... */
const steps5 = (m) => { m = Math.max(m, 4); const p = 10 ** Math.floor(Math.log10(m / 4)), s = [1, 2, 2.5, 5, 10].map((x) => x * p).find((x) => x >= 1 && x % 1 === 0 && x * 5 >= m); return Array.from({ length: Math.ceil(m / s) + 1 }, (_, i) => i * s); };
const wait35 = '<p class="calm">המספרים לא נטענו. אפשר ללחוץ על רענון.</p>';

// ---------- what a colour says: 1 good, 2 could be better, 3 needs attention, 0 not judged ----------
const TONES = [[1, 'טוב'], [2, 'אפשר יותר'], [3, 'דורש טיפול'], [0, 'בלי ציון']];
/** A part of people who went on: 80% and up is good, half and up could be better. With fewer than three people nothing is judged. */
const rate = (got, of) => (of < 3 ? 0 : got / of >= 0.8 ? 1 : got / of >= 0.5 ? 2 : 3);
/** What a week is measured against: the weekly goal, or the average of the whole weeks since the first one with a number, when there are at least three. */
function baseOf(k, v) { if (conf.goals[k]) return conf.goals[k]; const full = v.slice(0, -1), from = full.findIndex(Boolean), l = from < 0 ? [] : full.slice(from); return l.length >= 3 ? l.reduce((a, x) => a + x, 0) / l.length : null; }
/** Each week against its measure. The week that has not ended is only ever good, never bad. For crashes and reports less is better. */
function tonesOf(k, v) {
  const base = baseOf(k, v), from = v.findIndex(Boolean), low = PARTS_OF[k].low;
  return v.map((x, i) => { if (base === null || i < from) return 0; const t = low ? (!x ? 1 : x <= base ? 2 : 3) : x >= base ? 1 : x >= base / 2 ? 2 : 3; return i === v.length - 1 && (low || t !== 1) ? 0 : t; });
}
/** The rule of the colours of a part, beside how it is counted. */
const COLOUR = (k, p) => (['steps', 'met', 'back'].includes(k) ? ' הצבע: ירוק מ-80%, צהוב מ-50%, אדום פחות. עם פחות מ-3 אנשים אפור.' : p.weeks && !p.level ? (p.low ? ' הצבע: ירוק כשאין, צהוב עד הקו, אדום מעליו.' : ' הצבע: ירוק מהקו ומעלה, צהוב מחצי ממנו, אדום פחות. הקו הוא היעד, ואם אין יעד, הממוצע. השבוע הנוכחי אפור עד שהוא מגיע לקו.') : '');
const short1 = (x) => fmt(Math.round(x * 10) / 10, Math.round(x * 10) % 10 ? 1 : 0);
const toneKey = () => `<ul class="tones" aria-label="מה אומר כל צבע">${TONES.map(([t, l]) => `<li><i class="k${t}"></i>${l}</li>`).join('')}</ul>`;

/** One chart with an axis: columns, columns made of parts, or lines. x: [{ t, tip, sub, week }], s: [{ l, c, v }]. The last week is still open, so it is paler, and its line is dashed. Time runs from left to right, as in the users' app; the days of a week run from the right, as in a Hebrew calendar. */
function figure({ x, s, look = 'cols', stack = false, unit = '', goal = 0, at = null, open = false, pct = false, few = [], tipOf, rtl = false, tones = null, mean = 0, empty = 'עוד אין נתונים', shade = null }) {
  const n = x.length, end = n - 1, sums = x.map((_, i) => s.reduce((a, y) => a + y.v[i], 0)), most = Math.max(goal, ...(stack ? sums : s.flatMap((y) => y.v))), ticks = pct ? [0, 25, 50, 75, 100] : steps5(most), top = ticks.at(-1), h = (v) => (v / top) * 100, one = s.length === 1, best = one ? s[0].v.indexOf(Math.max(...s[0].v)) : -1;
  const X = (i) => ((rtl ? n - i - 0.5 : i + 0.5) / n) * 100, pts = (v, a, b) => v.slice(a, b + 1).map((y, i) => `${X(a + i)},${100 - h(y)}`).join(' '), solid = open ? end - 1 : end, gap = n > 12 ? Math.ceil(n / 7) : 1;
  const cap = (i) => (look === 'line' ? one && ((pct && (!i || s[0].v[i] !== s[0].v[i - 1])) || i === best || i === end || i === at) : (one || stack) && (n <= 12 || i === best || i === end || i === at)), val = (v) => (pct ? `${fmt(v)}%` : fmt(v));
  const tip = (i) => (tipOf ? tipOf(i) : one ? `${fmt(s[0].v[i])} ${unit}|${x[i].tip}` : `${stack ? `${fmt(sums[i])} ${unit}` : x[i].tip}|${stack ? `${x[i].tip}\n` : ''}${s.map((y) => `${y.l}: ${fmt(y.v[i])}`).join('\n')}`) + (goal ? `\nהיעד ${fmt(goal)}` : mean ? `\nהממוצע ${short1(mean)}` : '');
  const inner = (i) => (look === 'line' ? s.map((y) => `<i class="fig-dot f${y.c} ${few[i] ? 'hollow' : ''}" style="bottom:${h(y.v[i])}%">${cap(i) ? `<b>${val(y.v[i])}</b>` : ''}</i>`).join('')
    : stack ? `<i class="fig-pile" style="height:${h(sums[i])}%">${cap(i) ? `<b>${fmt(sums[i])}</b>` : ''}${s.map((y) => (y.v[i] ? `<u class="f${y.c}" style="flex-grow:${y.v[i]}"></u>` : '')).join('')}</i>`
    : s.map((y) => `<i class="fig-col ${tones ? `k${tones[i]}` : `f${shade ? shade[i] : y.c}`}" style="height:${h(y.v[i])}%">${cap(i) ? `<b>${val(y.v[i])}</b>` : ''}</i>`).join(''));
  const none = !sums.some(Boolean), keys = [...(one && look !== 'line' ? [] : s.filter((y) => y.l).map((y) => `<li><i class="${look === 'line' ? 'as-line' : ''} f${y.c}"></i>${y.l}</li>`)), ...(goal || mean ? [`<li><i class="as-dash"></i>${goal ? `היעד: ${fmt(goal)}` : `הממוצע: ${short1(mean)}`}</li>`] : [])];
  return `<div class="fig ${none ? 'fig-none' : ''}">${keys.length && !none ? `<ul class="fig-key">${keys.join('')}</ul>` : ''}<div class="fig-unit" dir="${rtl ? 'rtl' : 'ltr'}">${pct ? '' : unit}</div>
    <div class="fig-body ${look === 'line' ? 'fig-line' : ''} ${n > 12 ? 'fig-tight' : ''}" dir="${rtl ? 'rtl' : 'ltr'}"><div class="fig-ax" aria-hidden="true">${ticks.map((v) => `<span style="bottom:${h(v)}%">${val(v)}</span>`).join('')}</div>
    <div class="fig-plot">${none ? `<p class="calm" dir="rtl">${empty}</p>` : ''}${ticks.map((v) => `<s style="bottom:${h(v)}%"></s>`).join('')}${look === 'line' ? `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${s.map((y) => `${one && solid > 0 ? `<polygon class="f${y.c}" points="${X(0)},100 ${pts(y.v, 0, solid)} ${X(solid)},100"/>` : ''}<polyline class="f${y.c}" points="${pts(y.v, 0, solid)}"/>${open && end ? `<polyline class="f${y.c} fig-open" points="${pts(y.v, end - 1, end)}"/>` : ''}`).join('')}</svg>` : ''}${goal ? `<div class="goal" style="bottom:${h(goal)}%"></div>` : mean && !none ? `<div class="goal" style="bottom:${h(mean)}%"></div>` : ''}
    ${x.map((p, i) => `<button class="c ${open && i === end ? 'now' : ''} ${at === null ? '' : at === i ? 'sel' : 'dim'}" ${p.week ? `data-week="${p.week}" aria-pressed="${at === i}"` : ''} ${p.day === undefined ? '' : `data-day="${p.day}" aria-pressed="${at === i}"`} data-tip="${esc(tip(i))}">${inner(i)}</button>`).join('')}</div>
    <div class="fig-x" aria-hidden="true">${x.map((p, i) => `<span>${i !== end && gap > 1 && ((end - i) % gap || end - i < gap) ? '' : p.t}${p.sub ? `<small>${p.sub}</small>` : ''}</span>`).join('')}</div></div></div>`;
}
/** The part of the workouts that were with a friend: the last whole week against the first one that has workouts. */
function shareLead([a, b]) {
  const all = a.v.map((x, i) => x + b.v[i]).slice(0, -1), from = all.findIndex(Boolean), to = all.length - 1; if (from < 0 || !all[to]) return '';
  const p = (i) => Math.round((a.v[i] / all[i]) * 100), d = p(to) - p(from), t = from === to || all[from] < 3 || all[to] < 3 || !d ? 0 : d > 0 ? 1 : 3;
  return `<b class="tone k${t}">${t ? (d > 0 ? '▲ ' : '▼ ') : ''}${p(to)}%</b> עם חבר בשבוע שעבר${from === to ? '' : `, לעומת ${p(from)}% לפני ${to - from === 1 ? 'שבוע' : `${to - from} שבועות`}`}`;
}
/** One part out of the whole, over all the weeks on the screen. A few cases are said as a count too, so a percent of three runs is not read as a rule. */
function partLead(a, b, l) { const n = a.v.reduce((x, y) => x + y, 0), all = n + b.v.reduce((x, y) => x + y, 0); return all ? `<b class="tone k0">${Math.round((n / all) * 100)}%</b> ${l}, ${fmt(n)} מתוך ${fmt(all)}` : ''; }
const weekX = (weeks) => weeks.map((w, i) => ({ t: i === weeks.length - 1 ? 'השבוע' : short(w), tip: i === weeks.length - 1 ? 'השבוע, עד עכשיו' : `שבוע מ-${short(w)}`, week: w }));
/** Under the title: the average of the whole weeks, or the change for something that only grows. */
function lead(k, v) { const p = PARTS_OF[k], base = baseOf(k, v); if (v.length < 2 || !v.some(Boolean)) return ''; if (p.level) { const d = v.at(-1) - v[0]; return d ? `<b class="tone k${d > 0 ? 1 : 3}">${d > 0 ? '▲' : '▼'} ${fmt(Math.abs(d))}</b> ${d > 0 ? 'יותר' : 'פחות'} מאשר לפני ${v.length - 1} שבועות` : `אותו מספר כמו לפני ${v.length - 1} שבועות`; } return base === null ? 'הצבעים והקו יופיעו אחרי שלושה שבועות מלאים' : ''; }
function chart(k, look, weeks, at) {
  const p = PARTS_OF[k], v = series(k, weeks); if (!v) return wait35;
  return `${figure({ x: weekX(weeks), s: [{ l: p.level ? p.unit ?? p.l : p.l, c: 1, v }], look, unit: p.unit, goal: conf.goals[k] ?? 0, at, open: !p.level, ...(p.level ? {} : { tones: look === 'cols' ? tonesOf(k, v) : null, mean: baseOf(k, v) ?? 0 }) })}`;
}
const manyChart = (p, look, weeks, at) => { const s = p.many(weeks); return s ? (look === 'table' ? `<div class="wide short"><table><thead><tr><th>שבוע מ-</th>${s.map((y) => `<th class="n">${y.l}</th>`).join('')}</tr></thead><tbody>${weeks.map((w, i) => `<tr><td>${i === weeks.length - 1 ? 'השבוע, עד עכשיו' : day(w)}</td>${s.map((y) => `<td class="n">${fmt(y.v[i])}</td>`).join('')}</tr>`).reverse().join('')}</tbody></table></div>` : `${figure({ x: weekX(weeks), s, look, stack: p.stack, unit: p.unit, at, open: true, empty: p.empty })}`) : wait35; };
/** Whole percents that always add up to 100: what is left goes to the parts that lost most in the rounding. */
function whole(l) { const f = l.map((x) => Math.floor(x * 100 + 1e-9)), by = l.map((x, i) => [x * 100 - f[i], i]).sort((a, b) => b[0] - a[0]); for (let i = 0, left = 100 - f.reduce((a, x) => a + x, 0); i < left; i++) f[by[i % by.length][1]]++; return f; }
/** One whole and its parts: a pie with the whole in its middle, the count of each part beside its name. */
function splitChart(p, look, weeks) {
  const all = p.split(weeks); if (!all) return wait35; const l = all.filter((x) => x.n > 0), sum = l.reduce((a, x) => a + x.n, 0); if (!sum) return `<p class="calm">${p.none ?? 'עוד אין נתונים.'}</p>`;
  const share = whole(all.map((x) => x.n / sum)), part = (x) => `${share[all.indexOf(x)]}%`, num = (x) => fmt(x.n, p === PARTS_OF.costs ? 1 : 0);
  if (look === 'table') return `<div class="wide"><table><thead><tr><th></th><th class="n">${p.unit}</th><th class="n">חלק</th></tr></thead><tbody>${all.map((x) => `<tr><td>${esc(x.l)}</td><td class="n">${num(x)}</td><td class="n">${part(x)}</td></tr>`).join('')}</tbody></table></div>`;
  if (look === 'bars') return `<ul class="funnel big">${all.map((x) => meterRow(esc(x.l), x.n, sum)).join('')}</ul>`;
  const P = (a, r) => `${(60 + r * Math.sin(a)).toFixed(2)} ${(60 - r * Math.cos(a)).toFixed(2)}`; let a = 0;
  const arcs = l.map((x) => { const from = a, to = (a += (x.n / sum) * 2 * Math.PI), tip = `data-tip="${esc(`${num(x)} ${p.unit}|${x.l}, ${part(x)}`)}"`; return l.length === 1 ? `<path class="f${x.c}" fill-rule="evenodd" ${tip} d="M60 4a56 56 0 1 0 .01 0zM60 25a35 35 0 1 0 .01 0z"/>` : `<path class="f${x.c}" ${tip} d="M${P(from, 56)}A56 56 0 ${to - from > Math.PI ? 1 : 0} 1 ${P(to, 56)}L${P(to, 35)}A35 35 0 ${to - from > Math.PI ? 1 : 0} 0 ${P(from, 35)}Z"/>`; }).join('');
  return `<div class="pie-box"><div class="pie-ring"><svg viewBox="0 0 120 120" role="img" aria-label="${esc(l.map((x) => `${x.l}: ${num(x)}`).join(', '))}">${arcs}</svg><div class="pie-mid"><b>${fmt(sum)}</b><span>${p.unit}</span></div></div>
    <ul class="pie-key">${all.map((x) => `<li><i class="f${x.c}"></i><span>${esc(x.l)}</span><b class="num">${num(x)}</b><small class="num">${part(x)}</small></li>`).join('')}</ul></div>`;
}
function number(p, k, weeks, at) {
  if (p.now) return `<b class="big">${p.now()}</b><span class="was">${p.note?.() ?? ''}</span>`;
  const v = series(k, weeks); if (!v) return '<b class="big">—</b><span class="was">לא נטען</span>';
  const i = at ?? v.length - 1, goal = conf.goals[k];
  return `<b class="big">${fmt(v[i])}</b><span class="was">${at === null ? (p.level ? 'נכון לעכשיו' : 'השבוע, עד עכשיו') : `בשבוע מ-${short(weeks[i])}`}</span><span class="was">${i ? `${at === null ? 'בשבוע שעבר' : 'בשבוע שלפניו'}: ${fmt(v[i - 1])}` : ''}${goal ? `${i ? ', ' : ''}היעד ${fmt(goal)}` : ''}</span>`;
}
const tableOf = (k, weeks) => { const v = series(k, weeks), t = v && !PARTS_OF[k].level ? tonesOf(k, v) : []; return v ? `<div class="wide short"><table><thead><tr><th>שבוע מ-</th><th class="n">${PARTS_OF[k].l}</th></tr></thead><tbody>${weeks.map((w, i) => `<tr><td>${i === weeks.length - 1 ? 'השבוע, עד עכשיו' : day(w)}</td><td class="n">${t[i] ? `<b class="tone k${t[i]}">${fmt(v[i])}</b>` : fmt(v[i])}</td></tr>`).reverse().join('')}</tbody></table></div>` : wait35; };

/** The answer to the question of the page, in one line, and one thing worth doing about it. */
function answer(name) {
  if (!inside().length) return { t: 'עוד אין משתמשים', s: 'הדשבורד יתמלא לבד כשהראשון ייכנס.' };
  if (name === 'back') {
    const r = returning(), l = r.weeks.filter((x) => x.of && [1, 2, 4, 8].includes(x.w)), w = [...l].reverse().find((x) => x.of >= 5) ?? l[0]; // the longest time that at least five phones have passed
    if (!r.n) return { t: 'עוד אין נתונים', s: CONSENT };
    return w ? { t: `${fmt(w.back)} מתוך ${fmt(w.of)} חזרו אחרי ${after(w.w)}`, s: 'כמה טלפונים פתחו שוב את האפליקציה, מתוך מי שכבר עבר לו מספיק זמן.' } : { t: 'עוד מוקדם לדעת', s: 'צריך שיעברו שבועיים מהפעם הראשונה של מישהו.' };
  }
  if (!D.board) return { t: 'חלק מהמספרים לא נטענו', s: 'אפשר ללחוץ על רענון.' };
  const v = series('together', lastWeeks(3)), d = v[1] - v[0], q = conf.goals.together, s = stuck();
  return { t: `${v[1] === 1 ? 'אדם אחד רץ' : `${fmt(v[1])} אנשים רצו`} ביחד בשבוע שעבר`, s: `${d ? `${Math.abs(d) === 1 ? 'אחד' : fmt(Math.abs(d))} ${d > 0 ? 'יותר' : 'פחות'} מהשבוע שלפניו` : 'כמו בשבוע שלפניו'}. השבוע עד עכשיו: ${fmt(v[2])}.${q ? ` היעד: ${fmt(q)}.` : ''}` };
}
const after = (w) => (w === 1 ? 'שבוע' : w === 2 ? 'שבועיים' : w === 4 ? 'חודש' : w === 8 ? 'חודשיים' : `${w} שבועות`);
/** A folded chart still says its main number, in one line. */
function brief(k, weeks) {
  const p = PARTS_OF[k], end = weeks.length - 2; if (p.now) return p.now();
  if (k === 'steps') { const f = way(); return f?.[0].n ? `<b class="tone k${rate(f.at(-1).n, f[0].n)}">${Math.round((f.at(-1).n / f[0].n) * 100)}%</b> רצו ביחד` : ''; }
  if (k === 'met') { const m = returning().met; return m?.of ? `<b class="tone k${rate(m.back, m.of)}">${fmt(m.back)} מתוך ${fmt(m.of)}</b> חזרו` : ''; }
  if (k === 'days') return verdict(k, weeks)?.h ?? ''; // the same words folded and open
  if (k === 'heat') { if (!D.board) return ''; const l = DAYS.flatMap((d, i) => PARTS.map(([q], j) => ({ t: `${i === 6 ? 'שבת' : `יום ${d}`}, ${q}`, n: timeOf(weeks, i, j) }))).reduce((a, x) => (x.n > a.n ? x : a), { n: 0 }); return l.n ? `הכי הרבה: ${l.t}` : ''; }
  if (p.weeks) { const v = series(k, weeks); return !v || !v.some(Boolean) ? '' : p.level ? `<b>${fmt(v.at(-1))}</b> עכשיו` : `<b class="tone k${tonesOf(k, v)[end]}">${fmt(v[end])}</b> בשבוע שעבר`; }
  if (p.many) { const l = p.many(weeks); return !l ? '' : p.lead ? p.lead(l) : p.stack && l.some((y) => y.v[end]) ? `<b>${fmt(l.reduce((a, y) => a + y.v[end], 0))}</b> בשבוע שעבר` : ''; }
  if (p.split) { const l = p.split(weeks), all = l?.reduce((a, x) => a + x.n, 0), top = all && l.reduce((a, x) => (x.n > a.n ? x : a)); return top ? `${esc(top.l)} <b>${Math.round((top.n / all) * 100)}%</b>` : ''; }
  return '';
}
const ONE = { אנשים: 'אדם אחד', חברויות: 'חברות אחת', טלפונים: 'טלפון אחד', ריצות: 'ריצה אחת', אימונים: 'אימון אחד', הצטרפויות: 'הצטרפות אחת', בקשות: 'בקשה אחת', פרגונים: 'פרגון אחד', תגובות: 'תגובה אחת', קריסות: 'קריסה אחת', דיווחים: 'דיווח אחד', 'ק״מ': 'ק״מ אחד' };
/** What a chart says, in one short sentence above it: { h: the sentence, tone: its colour, small: too few to act on }. Whole weeks only, and never a guess at the reason. Nothing when there is nothing to say yet. */
function verdict(k, weeks) {
  const p = PARTS_OF[k], end = weeks.length - 2, chip = (t, x) => `<b class="tone k${t}">${x}</b>`, much = (n, unit) => (n === 1 ? ONE[unit] ?? `1 ${unit}` : n ? `${fmt(n)} ${unit}` : `אין ${unit}`);
  if (k === 'steps') { const s = D.board || way() ? stuck() : null; if (!s) return null; const t = rate(s.got, s.of); return { h: `השלב שכדאי לחזק: ${s.name}. ${chip(t, `${fmt(s.got)} מתוך ${fmt(s.of)}`)} ${way() ? 'המשיכו אליו' : 'הגיעו אליו'}`, tone: t }; }
  if (k === 'met') { const { n, met: a, alone: b } = returning(); if (!n) return null; if (a.of < 3 || b.of < 3) return { h: 'עוד מוקדם לדעת אם ריצה עם חבר מחזירה לאפליקציה', tone: 0 }; const x = Math.round((a.back / a.of) * 100), y = Math.round((b.back / b.of) * 100); return { h: `${x > y ? 'מי שרצו עם חבר חוזרים יותר' : x < y ? 'מי שרצו עם חבר חוזרים פחות' : 'אין הבדל בין מי שרצו עם חבר לאחרים'}: ${chip(0, `${x}%`)} לעומת ${y}%`, tone: 0 }; }
  if (k === 'back' || k === 'curve') return returning().n ? { h: answer('back').t, tone: 0 } : null;
  if (k === 'days' || k === 'times') { // the tallest day of the chart, and the busiest part of a day over all of them: two separate things
    if (!D.board) return null; const n = DAYS.map((_, d) => PARTS.map((_, q) => timeOf(weeks, d, q))), v = n.map((r) => r.reduce((a, x) => a + x, 0)), part = PARTS.map((_, q) => n.reduce((a, r) => a + r[q], 0)), top = Math.max(...v), high = Math.max(...part); if (!top) return null;
    const days = v.flatMap((x, d) => (x === top ? [d === 6 ? 'שבת' : `יום ${DAYS[d]}`] : [])), times = part.flatMap((x, q) => (x === high ? [PARTS[q][0]] : []));
    return { h: `${days.length < 3 ? `היום החזק: ${days.join(' ו')}` : 'אין יום אחד שבולט'}. ${times.length === 1 ? `השעות החזקות: ${times[0]}` : 'אין שעה שבולטת'}`, tone: 0 };
  }
  if (['heat', 'top'].includes(k)) { const t = brief('heat', weeks); return t ? { h: t.replace('הכי הרבה:', 'הכי הרבה ריצות:').replace(', ', ' ב'), tone: 0 } : null; }
  if (p.weeks) {
    const v = series(k, weeks); if (!v || !v.some(Boolean) || end < 0) return null; if (p.level) { const t = lead(k, v); return t ? { h: t, tone: 0 } : null; }
    const x = v[end], base = baseOf(k, v), goal = conf.goals[k], t = tonesOf(k, v)[end], near = base !== null && Math.abs(x - base) < 0.5;
    return { h: `בשבוע שעבר ${chip(t, much(x, p.unit))}${base === null ? '. עוד מוקדם להשוות' : goal && !p.low ? (x >= goal ? ', היעד הושג' : `, ${fmt(goal - x)} פחות מהיעד`) : near ? ', כמו הממוצע' : x > base ? ', מעל הממוצע' : ', מתחת לממוצע'}`, tone: t, small: base !== null && base < 3 };
  }
  if (p.many) {
    const l = p.many(weeks); if (!l || end < 0) return null; if (p.lead) { const t = p.lead(l); return t ? { h: t, tone: Number(/tone k(\d)/.exec(t)?.[1] ?? 0) } : null; }
    const all = l.reduce((a, y) => a + y.v[end], 0); if (!l.some((y) => y.v.some(Boolean))) return null; if (!all) return { h: `בשבוע שעבר אין ${p.unit}`, tone: 0 };
    return { h: p.stack ? `בשבוע שעבר ${chip(0, much(all, p.unit))}, ${l.filter((y) => y.v[end]).map((y) => `${fmt(y.v[end])} ${y.l}`).join(' ו-')}` : `בשבוע שעבר: ${l.map((y) => `${y.l} ${fmt(y.v[end])}`).join(', ')}`, tone: 0 };
  }
  if (p.split) { const l = p.split(weeks), all = l?.reduce((a, x) => a + x.n, 0); if (!all) return null; const share = whole(l.map((x) => x.n / all)), i = l.reduce((a, x, j) => (x.n > l[a].n ? j : a), 0), tie = l.filter((x) => x.n === l[i].n); return { h: tie.length === 2 ? `${esc(tie[0].l)} ו${/^[א-ת]/.test(tie[1].l) ? '' : '-'}${esc(tie[1].l)}, ${chip(0, `${share[i]}%`)} כל אחד` : tie.length > 2 ? 'מתחלק בערך שווה, בלי חלק שבולט' : `הכי הרבה: ${esc(l[i].l)}, ${chip(0, `${share[i]}%`)}`, tone: 0 }; }
  return null;
}
/** The charts on the owner's own page whose sentence is red. Crashes, reports and connections have a row of their own on the opening page, and a number too small to mean anything is left out. */
const redCharts = () => (inside().length ? [...new Set(conf.boards.glance.map((x) => x.m))].filter((k) => !['crashes', 'reports', 'help'].includes(k)).map((k) => ({ k, ...(verdict(k, lastWeeks(conf.span)) ?? { tone: 0 }) })).filter((x) => x.tone === 3 && !x.small) : []);
/** How wide each part is, in sixths. A folded one is a line of its own, and what stays open in a row takes the whole of it. */
function widths(list) {
  const u = list.map((x) => (x.shut ? 6 : [0, 2, 3, 4, 6][x.w])); if (!list.some((x) => x.shut)) return u;
  let from = 0, sum = 0; const close = (to) => { if (to > from && sum < 6) u[to - 1] += 6 - sum; from = to; sum = 0; };
  u.forEach((n, i) => { if (sum + n > 6) close(i); sum += n; if (sum === 6) { from = i + 1; sum = 0; } }); close(u.length); return u;
}
function boardPage(name) {
  const weeks = lastWeeks(conf.span), at = week && weeks.includes(week) ? weeks.indexOf(week) : null, list = conf.boards[name], ctx = at === null ? weeks : [weeks[at]], a = answer(name), wide = widths(list);
  const card = (it, i) => {
    const shut = !!it.shut && !editing;
    const k = it.m, p = PARTS_OF[k], tile = it.v === 'num' || p.now, body = shut ? '' : p.draw ? p.draw(ctx, at) : p.split ? splitChart(p, it.v, ctx) : p.many ? manyChart(p, it.v, weeks, at) : tile ? number(p, k, weeks, at) : it.v === 'table' ? tableOf(k, weeks) : chart(k, it.v, weeks, at);
    const said = shut || tile || at !== null ? null : verdict(k, weeks);
    return `<section class="part-card w${it.w} ${tile ? 'tile' : 'panel'} ${shut ? 'shut' : ''}" style="--u:${wide[i]}" data-i="${i}" data-part-of="${k}" ${editing ? 'draggable="true"' : ''}><div class="part-top"><h2>${p.l}${!tile && p.weeks && !p.level ? ' בכל שבוע' : ''}</h2>${shut ? `<span class="brief">${brief(k, weeks)}</span>` : ''}${editing ? '' : `<button class="fold-key" data-shut aria-expanded="${!shut}" aria-label="${shut ? 'להרחיב' : 'לצמצם'}: ${p.l}" title="${shut ? 'להרחיב' : 'לצמצם'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>`}</div>${how && !shut ? `<p class="how-text">${p.how}${COLOUR(k, p)}${at !== null && p.still ? ' לא משתנה לפי השבוע שבחרת.' : ''}</p>` : ''}
      ${said ? `<p class="verdict">${said.h}</p>` : ''}${body}${p.now && p.to && !editing && !shut ? `<button class="cover" data-go="${p.to}" aria-label="${p.l}: לפתוח"></button>` : ''}
      ${editing ? `<div class="tools"><button data-move="-1" ${i ? '' : 'disabled'} aria-label="להזיז אחורה: ${p.l}">▶</button><button data-move="1" ${i < list.length - 1 ? '' : 'disabled'} aria-label="להזיז קדימה: ${p.l}">◀</button><button class="off" data-more aria-expanded="${more === i}" aria-label="לשנות: ${p.l}">לשנות</button><button class="off" data-off aria-label="להסיר: ${p.l}">להסיר</button>
        ${more === i ? `<div class="more">${looks(p).length > 1 ? `<label>תצוגה <select data-look>${looks(p).map((v) => `<option value="${v}" ${v === it.v ? 'selected' : ''}>${LOOK[v]}</option>`).join('')}</select></label>` : ''}<label>רוחב <select data-size>${Object.entries(SIZE).map(([v, l]) => `<option value="${v}" ${Number(v) === it.w ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        ${p.weeks && !p.level ? `<label>יעד לשבוע <input data-goal type="number" min="0" max="999999" inputmode="numeric" value="${conf.goals[k] ?? ''}" placeholder="אין"></label>` : ''}</div>` : ''}</div>` : ''}</section>`; };
  const bar = editing ? `<div class="row edit-bar"><button class="primary" id="add">להוסיף נתון</button><label class="row">כמה זמן אחורה <select id="span">${[4, 8, 12, 26].map((n) => `<option value="${n}" ${n === conf.span ? 'selected' : ''}>${n} שבועות</option>`).join('')}</select></label><button class="quiet" id="reset">ברירת מחדל</button><span class="grow"></span><button class="quiet" id="undo">ביטול</button><button class="soft" id="done">סיום ושמירה</button></div>` : '';
  return `${bar || `<div class="answer"><div><p class="say">${a.t}</p><p>${a.s}</p></div></div>`}
  ${editing || !list.length ? '' : `<div class="row key-row">${inside().length ? toneKey() : ''}<span class="grow"></span><button class="text-key" id="fold-all">${list.every((x) => x.shut) ? 'להרחיב הכול' : 'לצמצם הכול'}</button></div>`}
  ${at === null ? '' : `<div class="row one-week"><b>מוצג רק השבוע מ-${short(week)}</b><button class="soft" id="all-weeks">לחזור לכל השבועות</button></div>`}
  <div class="dash ${editing ? 'arrange' : ''}">${list.map(card).join('') || '<div class="panel empty w4">הדשבורד ריק. לוחצים על ״לערוך״ ואז על ״להוסיף נתון״.</div>'}</div>
  ${editing ? '' : `<div class="row foot-keys"><button class="quiet" id="edit">לערוך</button><button class="quiet" id="how" aria-pressed="${how}">${how ? 'להסתיר הסברים' : 'איך זה נספר'}</button></div>`}`;
}
/** The list of everything that can be added, by subject, with a search. */
function picker(name) {
  let d = $('#picker'); if (!d) { d = document.createElement('dialog'); d.id = 'picker'; d.setAttribute('aria-label', 'להוסיף נתון'); document.body.append(d); }
  const groups = [...new Set(Object.values(PARTS_OF).map((p) => p.g))], on = (k) => conf.boards[name].some((x) => x.m === k);
  d.innerHTML = `<div class="row spread"><h2 class="flat-h">להוסיף נתון</h2><button class="soft" data-close>סיום</button></div><input id="find" type="search" placeholder="חיפוש, למשל קריסות" aria-label="חיפוש נתון">
    ${groups.map((g) => `<div data-g><h3>${g}</h3>${Object.entries(PARTS_OF).filter(([, p]) => p.g === g).map(([k, p]) => `<div class="opt" data-text="${esc(`${p.l} ${p.how}`)}"><div><b>${p.l}</b><p class="mute small">${p.how}</p></div><button class="${on(k) ? 'quiet' : 'soft'}" data-add="${k}" aria-label="להוסיף: ${p.l}">${on(k) ? 'להוסיף שוב' : 'להוסיף'}</button></div>`).join('')}</div>`).join('')}`;
  const fill = () => { if (editing && view === name) show(name); }; d.querySelector('[data-close]').onclick = () => { d.close(); fill(); }; d.onclose = fill;
  d.querySelector('#find').oninput = (e) => { const q = e.target.value.trim(); d.querySelectorAll('.opt').forEach((o) => (o.hidden = !!q && !o.dataset.text.includes(q))); d.querySelectorAll('[data-g]').forEach((g) => (g.hidden = ![...g.querySelectorAll('.opt')].some((o) => !o.hidden))); };
  d.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => { if (conf.boards[name].length >= 24) return toast('עד 24 נתונים בדשבורד'); const p = PARTS_OF[b.dataset.add]; conf.boards[name].push({ m: b.dataset.add, v: lookOf(b.dataset.add, null), w: p.size ?? 1 }); b.textContent = 'נוסף'; b.className = 'quiet'; }));
  d.showModal();
}
function wireBoard(name) {
  goLinks(); tips(); const list = conf.boards[name], again = (sel) => { show(name); if (sel) document.querySelector(sel)?.focus(); }, click = (s, f) => { const b = $(s); if (b) b.onclick = f; };
  document.querySelectorAll('[data-week]').forEach((b) => (b.onclick = () => { if (editing) return; const w = b.dataset.week; week = week === w ? null : w; again(`[data-week="${w}"]`); }));
  document.querySelectorAll('[data-day], [data-all-days]').forEach((b) => (b.onclick = () => { if (editing) return; const d = b.dataset.day === undefined ? dayPick : Number(b.dataset.day), i = b.closest('[data-i]').dataset.i; dayPick = dayPick === d ? null : d; again(`[data-i="${i}"] [data-day="${d}"]`); }));
  click('#how', () => { how = !how; again('#how'); }); const span = $('#span'); if (span) span.onchange = () => { conf.span = Number(span.value); again('#span'); };
  if (!editing) document.querySelectorAll('.part-top').forEach((e) => (e.onclick = () => { const i = Number(e.closest('[data-i]').dataset.i), x = list[i]; if (x.shut) delete x.shut; else x.shut = true; saveConf(); again(`[data-i="${i}"] [data-shut]`); }));
  click('#fold-all', () => { const all = list.every((x) => x.shut); for (const x of list) if (all) delete x.shut; else x.shut = true; saveConf(); again('#fold-all'); });
  click('#all-weeks', () => { week = null; again(); }); click('#edit', () => { editing = JSON.stringify(conf); week = null; more = null; how = false; again('#add'); scrollTo(0, 0); });
  click('#add', () => picker(name)); click('#done', () => { editing = null; saveConf(true); again('#edit'); }); click('#undo', () => { conf = readConf(JSON.parse(editing)); editing = null; again('#edit'); });
  click('#reset', () => { if (confirm('להחזיר את הדשבורד הזה למה שהיה בהתחלה?')) { conf.boards[name] = fresh0().boards[name]; more = null; again('#add'); } });
  if (!editing) return;
  document.querySelectorAll('.part-card').forEach((el) => {
    const i = Number(el.dataset.i), move = (from, to) => { const [x] = list.splice(from, 1); list.splice(to, 0, x); };
    el.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => { const d = Number(b.dataset.move); move(i, i + d); more = null; again(`[data-i="${i + d}"] [data-move="${d}"]:not(:disabled)`); }));
    const look = el.querySelector('[data-look]'), size = el.querySelector('[data-size]'), g = el.querySelector('[data-goal]');
    if (look) look.onchange = () => { const was = list[i].v; list[i].v = look.value; if (was === 'num' && look.value !== 'num' && list[i].w === 1) list[i].w = 2; again(`[data-i="${i}"] [data-look]`); };
    el.querySelector('[data-more]').onclick = () => { more = more === i ? null : i; again(`[data-i="${i}"] [data-more]`); };
    if (size) size.onchange = () => { list[i].w = Number(size.value); again(`[data-i="${i}"] [data-size]`); };
    if (g) g.onchange = () => { const n = Math.round(Number(g.value)); if (n > 0 && n < 1e6) conf.goals[list[i].m] = n; else delete conf.goals[list[i].m]; again(`[data-i="${i}"] [data-goal]`); };
    el.querySelector('[data-off]').onclick = () => { list.splice(i, 1); more = null; again('#add'); };
    el.ondragstart = (e) => { drag = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); el.classList.add('lift'); }; el.ondragend = () => { drag = null; el.classList.remove('lift'); };
    el.ondragover = (e) => { if (drag !== null) { e.preventDefault(); el.classList.add('over'); } }; el.ondragleave = () => el.classList.remove('over');
    el.ondrop = (e) => { e.preventDefault(); if (drag !== null && drag !== i) move(drag, i); drag = null; more = null; again(); };
  });
}
for (const k of Object.keys(START)) { R[k] = () => boardPage(k); W[k] = () => wireBoard(k); }
/** One small box beside the pointer or the focused mark: the number first, then what it is. */
function tips() {
  let t = $('#tip'); if (!t) { t = document.createElement('div'); t.id = 'tip'; t.setAttribute('role', 'status'); document.body.append(t); } t.hidden = true;
  document.querySelectorAll('[data-tip]').forEach((el) => {
    const [n, l] = el.dataset.tip.split('|'); el.setAttribute('aria-label', `${l.replaceAll('\n', ', ')}: ${n}`);
    const on = (e) => { const b = document.createElement('b'), s = document.createElement('span'); b.textContent = n; s.textContent = l; t.replaceChildren(b, s); t.hidden = false; const o = (el.querySelector('i') ?? el).getBoundingClientRect(), r = e?.clientX !== undefined && el instanceof SVGElement ? { left: e.clientX, top: e.clientY, width: 0 } : o, w = t.offsetWidth; t.style.left = `${Math.min(innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2))}px`; t.style.top = `${Math.max(8, r.top - t.offsetHeight - (el.classList.contains('c') ? 32 : 12))}px`; }, off = () => { t.hidden = true; };
    el.onpointerenter = on; if (el instanceof SVGElement) el.onpointermove = on; el.onfocus = on; el.onpointerleave = off; el.onblur = off;
  });
}

// ---------- the parts that are not a plain number for each week ----------
const STEPS = [['people', 'בפנים'], ['data', 'יש להם ריצות מ-Garmin או מקובץ', 'להביא ריצות לאפליקציה', 'כדאי לשאול אם חיברו שעון או את Apple Health.'], ['friend', 'יש להם חבר', 'להוסיף חבר ראשון', 'כדאי להזכיר להזמין חבר אחד.'], ['planned', 'פתחו ריצה לחברים', 'לפתוח ריצה לחברים', 'כדאי לבקש לפתוח ריצה אחת השבוע.'], ['together', 'רצו ביחד', 'לרוץ ביחד בפעם הראשונה', 'כדאי לבדוק אם בקשות להצטרף נשארות בלי תשובה.']];
const reached = () => (D.board ? { people: D.board.people, ...D.board.steps } : null);
/** The step before which most people stop. */
/** The funnel (migration 037): each person once, by the farthest step, so each number is a part of the one before it. Without it: the separate steps of 035. */
const WAY = [['people', 'נכנסו לאפליקציה'], ['friend', 'יש להם חבר', 'להוסיף חבר ראשון', 'כדאי להזכיר להזמין חבר אחד.'], ['plan', 'קבעו ריצה', 'לקבוע ריצה ראשונה', 'כדאי לבקש לפתוח ריצה אחת השבוע, או להצטרף לריצה של חבר.'], ['together', 'רצו ביחד', 'לרוץ ביחד בפעם הראשונה', 'כדאי לבדוק אם בקשות להצטרף נשארות בלי תשובה.']];
const way = () => (D.board?.funnel ? WAY.map(([k, l, name, todo]) => ({ key: k, l, name, todo, n: k === 'people' ? D.board.people : D.board.funnel[k] })) : null);
/** The place to work on: in the funnel, the step with the lowest part that went on. Without it, where most people are missing. */
function stuck() {
  const f = way(), g = reached(); if (!g?.people) return null;
  const l = f ? f.slice(1).map((x, i) => ({ ...x, got: x.n, of: f[i].n, lost: f[i].n - x.n })) : STEPS.slice(1).map(([key, , name, todo], i) => ({ key, name, todo, got: g[key], of: g.people, lost: g[STEPS[i][0]] - g[key] }));
  const top = l.filter((x) => x.lost > 0).reduce((a, x) => (!a || (f ? x.got / x.of < a.got / a.of : x.lost > a.lost) ? x : a), null); return top && { ...top, t: `${fmt(top.got)} מתוך ${fmt(top.of)} ${f ? 'המשיכו לשלב הזה' : 'הגיעו אליו'}.` };
}
/** Each step is as wide as its part of all the people, and between two steps stands how many went on. */
function drawFunnel(f) {
  const all = f[0].n, w = (n) => (all ? Math.max(1.5, (n / all) * 100) : 0), got = D.board.steps.data;
  return `<div class="way">${f.map((x, i) => { const p = f[i - 1], a = w(x.n), b = w((f[i + 1] ?? x).n), lost = p ? p.n - x.n : 0;
    return `${p ? `<p class="way-go">${p.n ? `<b class="tone k${rate(x.n, p.n)}">${Math.round((x.n / p.n) * 100)}%</b> <span>המשיכו${lost ? `, ${say(lost, 'אחד נעצר', 'נעצרו')} כאן` : ''}</span>` : '<span>אף אחד עוד לא הגיע לכאן</span>'}</p>` : ''}
    <div class="way-row"><span class="way-l">${x.l}</span><svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><polygon class="${p ? `k${rate(x.n, p.n)}` : 'first'}" points="${50 - a / 2},0 ${50 + a / 2},0 ${50 + b / 2},40 ${50 - b / 2},40"/></svg><b class="num">${fmt(x.n)}</b></div>`; }).join('')}
    ${all ? `<p class="way-sum">מכל מי שנכנס, <b>${Math.round((f.at(-1).n / all) * 100)}%</b> כבר רצו ביחד. ל-${fmt(got)} מתוך ${fmt(all)} יש אימונים באפליקציה.</p>` : ''}</div>`;
}
const meterRow = (l, n, all, hot) => `<li class="${hot ? 'hot' : ''}"><span>${l}</span><i><s style="width:${all ? Math.min(100, (n / all) * 100) : 0}%"></s></i><b class="num">${fmt(n)}</b></li>`;
function drawSteps() { const f = way(), g = reached(), s = stuck(); return f ? drawFunnel(f) : g ? `<ul class="funnel big">${STEPS.map(([k, l]) => meterRow(l, g[k], g.people, s?.key === k)).join('')}</ul>` : wait35; }
const total = (weeks, what) => weeks.reduce((a, w) => a + count(w, what), 0);
function splitOpen(weeks) { if (!D.board) return null; const all = total(weeks, 'open'), asked = total(weeks, 'open_asked'), yes = total(weeks, 'open_yes'); return [{ l: 'היה שותף', n: yes, c: 1 }, { l: 'ביקשו, בלי שותף בסוף', n: Math.max(0, asked - yes), c: 5 }, { l: 'אף אחד לא ביקש', n: Math.max(0, all - Math.max(asked, yes)), c: 0 }]; }
/** Garmin and Strava from the links. Apple Health: runs that came from it are never counted (Apple's rule, migration 040), so it is the phones that said they connected it, only while statistics are on. Someone with runs and no link brought a file, or disconnected the watch. */
function splitLink() {
  const l = linked(), all = inside().length, g = l.filter((x) => x.garmin_since).length, s = l.filter((x) => !x.garmin_since && x.strava_since).length, have = D.board ? Math.min(all, D.board.steps.data) : null, of = (e) => new Set(D.events.filter((x) => x.event === e && x.install_id).map((x) => x.install_id)), watch = of('connected_garmin');
  const file = have === null ? 0 : Math.max(0, have - g - s), a = Math.min(all - g - s - file, [...of('connected_health')].filter((x) => !watch.has(x)).length);
  return [{ l: 'Garmin', n: g, c: 1 }, { l: 'Apple Health', n: a, c: 5 }, { l: 'Strava', n: s, c: 7 }, ...(file ? [{ l: 'קובץ, או שעון שנותק', n: file, c: 6 }] : []), { l: 'לא ידוע, או עוד בלי', n: all - g - a - s - file, c: 0 }];
}
function splitSent() { const l = D.invites.filter((i) => !i.revoked), n = l.filter((i) => i.used_by).length; return [{ l: 'הביאו אדם', n, c: 1 }, { l: 'עוד לא נוצלו', n: l.length - n, c: 5 }]; }
function splitCosts() { const l = D.costs.filter((c) => c.status === 'paid').map((c) => ({ l: c.item, n: perMonth(c) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n), few = l.slice(0, 4).map((x, i) => ({ ...x, c: i + 1 })), rest = l.slice(4).reduce((a, x) => a + x.n, 0); return rest ? [...few, { l: 'כל השאר', n: rest, c: 0 }] : few; }
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'], PARTS = [['בוקר', '4 עד 11'], ['צהריים', '11 עד 16'], ['ערב', '16 עד 21'], ['לילה', '21 עד 4']];
const timeOf = (weeks, d, q) => total(weeks, `time:${d}:${q}`);
function splitHours(weeks) { return D.board ? PARTS.map(([l], q) => ({ l, c: q + 1, n: DAYS.reduce((a, _, d) => a + timeOf(weeks, d, q), 0) })) : null; }
function drawDays(weeks) { return D.board ? figure({ x: DAYS.map((d) => ({ t: d, tip: d === 'שבת' ? d : `יום ${d}` })), s: PARTS.map(([l], q) => ({ l, c: [5, 6, 1, 7][q], v: DAYS.map((_, d) => timeOf(weeks, d, q)) })), stack: true, unit: 'ריצות', rtl: true }) : wait35; }
/** The days of the week, and under them the parts of the day: of all the days, or of the day that was pressed. The darkest is where most runs are. */
let dayPick = null;
function drawWhen(weeks) {
  if (!D.board) return wait35; const n = DAYS.map((_, d) => PARTS.map((_, q) => timeOf(weeks, d, q))), v = n.map((r) => r.reduce((a, x) => a + x, 0)), most = Math.max(...v), name = (d) => (d === 6 ? 'שבת' : `יום ${DAYS[d]}`), one = most ? dayPick : null;
  const part = PARTS.map((_, q) => (one === null ? n.reduce((a, r) => a + r[q], 0) : n[one][q])), top = Math.max(...part);
  return `${most ? '<ul class="fig-key"><li><i class="f1"></i>הכי הרבה ריצות</li></ul>' : ''}${figure({ x: DAYS.map((d, i) => ({ t: d, tip: name(i), ...(most ? { day: i } : {}) })), s: [{ l: 'ריצות', c: 5, v }], shade: v.map((x) => (x === most ? 1 : 5)), unit: 'ריצות', rtl: true, at: one })}
    ${most ? `<div class="when"><div class="when-top"><b>${one === null ? 'כל הימים' : name(one)}</b>${one === null ? '<span class="mute">לוחצים על יום כדי לראות רק אותו</span>' : '<button class="text-key" data-all-days>לכל הימים</button>'}</div>${top ? `<ul class="funnel big">${PARTS.map(([l, h], q) => `<li class="${part[q] === top ? 'most' : ''}"><span>${l} <small>${h}</small></span><i><s style="width:${(part[q] / top) * 100}%"></s></i><b class="num">${fmt(part[q])}</b></li>`).join('')}</ul>` : '<p class="calm">אין ריצות ביום הזה.</p>'}</div>` : ''}`;
}
function splitPlans() { const p = D.board?.plans; return p ? [{ l: 'מהיומן שבטלפון', n: p.calendar, c: 1 }, { l: 'גם וגם', n: p.both, c: 6 }, { l: 'כותבים באפליקציה', n: p.written, c: 5 }, { l: 'עוד לא קבעו', n: Math.max(0, D.board.people - p.calendar - p.both - p.written), c: 0 }] : null; }
/** Joined runs by where it began. Only versions that send it are counted, from the first one that did, so an older version does not look like "another way". */
function manyHome(weeks) {
  const h = D.events.filter((e) => e.event === 'joined_from_home'), from = h.map((e) => vkey(e.app_version ?? '')).sort()[0], j = h.length ? D.events.filter((e) => e.event === 'joined' && vkey(e.app_version ?? '') >= from) : [];
  const per = (l) => weeks.map((w) => l.filter((e) => monday(e.day + 'T12:00') === w).length), a = per(h), b = per(j); return [{ l: 'מההמלצה במסך הבית', c: 1, v: a }, { l: 'בדרך אחרת', c: 5, v: b.map((x, i) => Math.max(0, x - a[i])) }];
}
function drawTop(weeks) {
  if (!D.board) return wait35; const l = DAYS.flatMap((d, i) => PARTS.map(([p], q) => ({ t: `${i === 6 ? 'שבת' : `יום ${d}`} ב${p}`, n: total(weeks, `time:${i}:${q}`) }))).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 3);
  return l.length ? `<ul class="funnel big">${l.map((x) => meterRow(x.t, x.n, l[0].n)).join('')}</ul>` : '<p class="calm">עוד אין ריצות.</p>';
}
function drawTimes(weeks) {
  if (!D.board) return wait35; const n = DAYS.map((_, d) => PARTS.map((_, q) => total(weeks, `time:${d}:${q}`))), most = Math.max(...n.flat()), step = (x) => (x ? Math.max(1, Math.ceil((x / most) * 4)) : 0), peak = most ? n.findIndex((r) => r.includes(most)) : -1;
  return `${most ? '<ul class="fig-key heat-key"><li>פחות ריצות <i class="h1"></i><i class="h2"></i><i class="h3"></i><i class="h4"></i> יותר</li></ul>' : ''}<div class="heat" role="table" aria-label="כמה ריצות לפי יום ושעה"><div role="row"><span role="columnheader"></span>${DAYS.map((d) => `<span role="columnheader">${d}</span>`).join('')}</div>${PARTS.map(([l, h], q) => `<div role="row"><span role="rowheader">${l} <small>${h}</small></span>${DAYS.map((d, i) => `<span role="cell"><button class="h${step(n[i][q])}" data-tip="${n[i][q]}|יום ${d}, ${l}">${n[i][q] || ''}</button></span>`).join('')}</div>`).join('')}</div>
    <p class="mute small">${peak >= 0 ? `הכי הרבה: יום ${DAYS[peak]}, ${PARTS[n[peak].indexOf(most)][0]}.` : 'עוד אין ריצות.'}</p>`;
}
/** Counted on the phone's random number, only while statistics are on. The app sends "joined" when a request got a yes; "ran_together" only from version 1.1.0. Only yes or no is used here, so the double counting of 1.0.0 does not matter. */
function returning() {
  const by = new Map(); for (const e of D.events) if (e.install_id) { const x = by.get(e.install_id) ?? { days: [], met: false }; if (e.event === 'opened') x.days.push(Date.parse(e.day)); x.met ||= e.event === 'joined' || e.event === 'ran_together'; by.set(e.install_id, x); }
  const now = Date.parse(today()), W7 = 7 * 864e5, all = [...by.values()].filter((x) => x.days.length).map((x) => ({ ...x, first: Math.min(...x.days), last: Math.max(...x.days) }));
  const weeks = [1, 2, 3, 4, 5, 6, 7, 8].map((w) => { const could = all.filter((x) => now - x.first >= W7 * (w + 1)); return { w, of: could.length, back: could.filter((x) => x.days.some((d) => d - x.first >= W7 * w && d - x.first < W7 * (w + 1))).length }; });
  const old = all.filter((x) => now - x.first >= 2 * W7), grp = (m) => { const l = old.filter((x) => x.met === m); return { of: l.length, back: l.filter((x) => now - x.last < W7).length }; };
  return { n: all.length, all, weeks, met: grp(true), alone: grp(false) };
}
/** With few people a percent misleads, so each phone is one dot. Above 40 it becomes a bar. */
const dots = (back, of) => (of > 40 ? `<i class="long"><s style="width:${(back / of) * 100}%"></s></i>` : `<span class="dots" aria-hidden="true">${Array.from({ length: of }, (_, i) => `<i class="${i < back ? 'in' : ''}"></i>`).join('')}</span>`);
const dotRow = (l, r) => `<li><span>${l}</span>${r.of ? `<span class="as-dots k${rate(r.back, r.of)}">${dots(r.back, r.of)}</span>` : '<span class="mute small">עוד לא עבר מספיק זמן</span>'}<b class="num">${r.of ? `${fmt(r.back)} מתוך ${fmt(r.of)}` : ''}</b></li>`;
const noUse = '<p class="calm">עוד אין נתונים. הם מגיעים מטלפונים שבהם ״סטטיסטיקה בלי שם״ דולקת.</p>';
function drawBack() { const r = returning(); return r.n ? `<ul class="dotlist">${r.weeks.filter((x) => [1, 2, 4, 8].includes(x.w)).map((x) => dotRow(`אחרי ${after(x.w)}`, x)).join('')}</ul><p class="mute small">כל נקודה היא טלפון. מלאה: חזר.</p>` : noUse; }
/** How many go on, week after week. A hollow dot: fewer than five phones have come this far, so it can change a lot. */
function drawCurve() {
  const r = returning(); if (!r.n) return noUse; const l = [{ w: 0, of: r.n, back: r.n }, ...r.weeks.filter((x) => x.of)], few = l.map((x) => x.of < 5);
  return `${figure({ x: l.map((x) => ({ t: String(x.w), sub: fmt(x.of) })), s: [{ l: '', c: 1, v: l.map((x) => Math.round((x.back / x.of) * 100)) }], look: 'line', pct: true, few, tipOf: (i) => `${fmt(l[i].back)} מתוך ${fmt(l[i].of)}|${l[i].w ? `טלפונים פתחו אחרי ${after(l[i].w)}` : 'הפעם הראשונה'}` })}<p class="mute small">למטה: כמה שבועות עברו מהפעם הראשונה, ומתחת כמה טלפונים כבר הגיעו לשם.${few.some(Boolean) ? ' נקודה ריקה: פחות מ-5 טלפונים, ולכן האחוז יכול להשתנות מהר.' : ''}</p>`;
}
function splitLast() { const l = returning().all ?? [], now = Date.parse(today()), n = (a, b) => l.filter((x) => { const d = (now - x.last) / 864e5; return d >= a && d < b; }).length; return [{ l: 'ב-7 הימים האחרונים', n: n(-9, 7), c: 1 }, { l: 'לפני שבוע עד חודש', n: n(7, 30), c: 5 }, { l: 'לפני יותר מחודש', n: n(30, 1e9), c: 0 }]; }
function manyMix(weeks) { const by = new Map(); for (const e of D.events) if (e.install_id) { const k = monday(e.day + 'T12:00'); by.set(e.install_id, (by.get(e.install_id) ?? new Set()).add(k)); } const l = [...by.values()].map((s) => ({ s, first: [...s].sort()[0] })), n = (w, f) => l.filter((x) => x.s.has(w) && f(x)).length; return [{ l: 'חוזרים', c: 1, v: weeks.map((w) => n(w, (x) => x.first < w)) }, { l: 'חדשים', c: 5, v: weeks.map((w) => n(w, (x) => x.first === w)) }]; }
function drawMet() { const r = returning(); return r.n ? `<ul class="fig-key"><li><i class="round"></i>פתחו את האפליקציה בשבוע האחרון</li><li><i class="round hollow"></i>לא פתחו</li></ul><ul class="dotlist wide-l">${dotRow('הצטרפו לריצה של חבר', r.met)}${dotRow('עוד לא', r.alone)}</ul><p class="mute small">במעט אנשים ההבדל יכול להיות מקרי.</p>` : noUse; }
/** What the numbers say, in words, and where to go because of it. Whole weeks are compared with whole weeks; the week that has not ended stands alone. */
function drawSays() {
  const g = reached(), out = [], add = (text, key, to) => out.push({ text, key, to });
  if (!inside().length) return '<p class="calm">עוד אין משתמשים. הדשבורד יתמלא לבד כשהראשון ייכנס.</p>';
  const v = series('together', lastWeeks(3));
  if (v) { const d = v[1] - v[0]; add(`בשבוע שעבר ${fmt(v[1])} אנשים רצו ביחד${d ? `, ${fmt(Math.abs(d))} ${d > 0 ? 'יותר' : 'פחות'} מהשבוע שלפניו` : ', כמו בשבוע שלפניו'}. השבוע עד עכשיו: ${fmt(v[2])}. בסך הכול יש ${fmt(g.people)} משתמשים.`); }
  const s = stuck(); if (s) add(`השלב שכדאי לחזק: ${s.name}. ${s.t} ${s.todo}`, 'לראות את המשפך', 'glance');
  const four = lastWeeks(4), open = total(four, 'open'), quiet = open - total(four, 'open_asked'); if (quiet > 0) add(`ב-4 השבועות האחרונים ${fmt(quiet)} מתוך ${fmt(open)} ריצות פתוחות עברו בלי שאף אחד ביקש להצטרף.`, 'מתי רצים', 'glance');
  const h = linked().filter((x) => fix(x)).length; if (h) add(`${h === 1 ? 'לאדם אחד' : `ל-${h} אנשים`} החיבור ל-Garmin לא עובד כמו שצריך.`, 'מה לעשות', 'sources');
  return `<div class="says">${out.slice(0, 3).map((x) => `<div><p>${x.text}</p>${x.to ? `<button class="soft" data-go="${x.to}">${x.key}</button>` : ''}</div>`).join('') || '<p class="calm">עוד אין מספיק נתונים.</p>'}</div>`;
}

// ---------- usage by version ----------
R.usage = () => {
  if (!D.events.length && !D.weeks.length && !D.crashes.length) return '<div class="panel empty">עוד אין נתונים. הטבלאות יופיעו כשהמשתמש הראשון יתחיל להשתמש באפליקציה.</div>';
  const s = stats(pick), p = pick === 'all' ? null : prevOf(pick), q = p ? stats(p) : null, has = (k) => (q ? q[k] : null), v = D.versions.find((x) => x.version === pick), d = (now, was, low) => (pick === 'all' ? '' : delta(now, was, low));
  const monthly = D.costs.filter((c) => c.status === 'paid').reduce((a, c) => a + perMonth(c), 0), approved = people().filter((x) => x.status === 'approved').length, cb = comeback(), versions = Object.keys(cb).sort((a, b) => vkey(a).localeCompare(vkey(b)));
  return `${zeroNote()}<div class="grid g6">
    ${kpi('משתמשים מאושרים', fmt(approved))}
    ${kpi('מכשירים פעילים', fmt(s.installs), d(s.installs, has('installs')))}
    ${kpi('הצטרפויות לריצה', fmt(s.joined), p && mixed('joined', p) ? '' : d(s.joined, has('joined')))}
    ${kpi('קריסות ל-100 ימי שימוש', fmt(s.crashRate, 1), d(s.crashRate, q?.crashRate, true))}
    ${kpi('חיבורי Garmin', fmt(D.garmin))}
    ${kpi('עלות בחודש', `₪${fmt(monthly)}`, `<div class="delta flat">${approved ? `₪${fmt(monthly / approved, 1)} למשתמש` : 'עוד אין משתמשים'}</div>`)}
  </div>
  ${v ? `<div class="section panel"><h2>גרסה ${esc(pick)}</h2><div class="grid g2"><div><h3>מה רצינו ללמוד</h3><p>${esc(v.hope || 'לא נכתב')}</p></div><div><h3>מה למדנו</h3><p>${esc(v.learned || 'עוד לא נכתב')}</p></div></div></div>` : ''}
  <div class="section panel"><h2>כמה חוזרים, לפי הגרסה שבה התחילו</h2>
    ${versions.length ? `<div class="wide"><table><thead><tr><th>גרסה</th><th class="n">מכשירים</th><th class="n">חזרו אחרי יום</th><th class="n">אחרי שבוע</th><th class="n">אחרי חודש</th></tr></thead><tbody>
    ${versions.map((x) => { const r = cb[x]; return `<tr><td>${esc(x)}</td><td class="n">${r.n}</td>${['d1', 'd7', 'd30'].map((k) => `<td class="n">${r[k][1] ? `${r[k][0]} מתוך ${r[k][1]}` : '—'}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div>
    <p class="mute small">נספר רק מכשיר שעבר מספיק זמן מאז הפעם הראשונה. המספר אנונימי ולא קשור לחשבון.</p>` : '<div class="empty">עוד אין נתונים</div>'}</div>
  <div class="section panel"><h2>כל הפעולות ${pick === 'all' ? '' : `בגרסה ${esc(pick)}`}</h2>
    <p class="mute small">נספרים רק טלפונים שבהם ״סטטיסטיקה בלי שם״ דולקת. ${people().some((x) => x.usage_ok) ? `כרגע היא דולקת אצל ${people().filter((x) => x.usage_ok).length} מתוך ${say(people().length, 'אדם אחד', 'אנשים')}. מי שעדיין בגרסה 1.0.0 נראה כאן ככבוי.` : 'אצל כמה אנשים היא דולקת יופיע כאן מגרסה 1.1.0.'}${D.events.some((e) => e.app_version === '1.0.0') ? ' גרסה 1.0.0 ספרה תכנון, בקשות, הצטרפויות וחיבור יומן יותר מפעם אחת, ולכן המספרים שלה גבוהים מדי. המספרים המדויקים נמצאים בדשבורדים.' : ''}</p>
    <div class="wide"><table><thead><tr><th>פעולה</th><th class="n">${pick === 'all' ? 'סה״כ' : esc(pick)}</th>${p ? `<th class="n">${esc(p)}</th>` : ''}<th class="n">למכשיר</th></tr></thead><tbody>
    ${[...Object.entries(EVENTS), ...Object.entries(EVENTS_NEXT).filter(([k]) => D.events.some((e) => e.event === k))].map(([k, l]) => `<tr><td>${l}</td><td class="n">${fmt(s[k])}</td>${p ? `<td class="n">${mixed(k, p) ? 'לא להשוואה' : fmt(q[k])}</td>` : ''}<td class="n">${fmt(s.perUser(k), 1)}</td></tr>`).join('')}
    </tbody></table></div></div>
  ${activity()}`;
};

// ---------- progress: the road to the store, stage by stage ----------
// The names of the stages are here. What is in them is read from the server, so nothing about the project is in this public file.
const STAGES = ['האפליקציה מוכנה', 'נתונים אמיתיים', 'חשבון Apple', 'ניסיון בשני טלפונים', 'החנות', 'החברים הראשונים'];
const WHO = { alon: 'מחכה לך', claude: 'מחכה ל-Claude', apple: 'מחכה ל-Apple', garmin: 'מחכה ל-Garmin', other: 'מחכה למישהו אחר' };
const stepsOf = (t) => (Array.isArray(t.steps) && t.steps.length ? t.steps : [{ t: t.title, w: 'claude', d: t.status === 'done' }]);
function plan() {
  const list = D.tasks.filter((t) => t.stage && t.status !== 'dropped').sort((a, b) => a.stage - b.stage || a.sort - b.sort), open = [];
  const stages = STAGES.map((name, i) => { const mine = list.filter((t) => t.stage === i + 1), all = mine.flatMap(stepsOf); return { name, n: i + 1, tasks: mine, done: all.filter((x) => x.d).length, all: all.length }; });
  for (const t of list) for (const x of stepsOf(t)) if (!x.d) open.push({ ...x, title: t.title, id: t.id, stage: t.stage });
  return { stages, open, next: open.find((x) => x.w === 'alon') ?? open[0], away: open.filter((x) => !['alon', 'claude'].includes(x.w)), done: stages.reduce((a, x) => a + x.done, 0), all: stages.reduce((a, x) => a + x.all, 0), now: open[0]?.stage ?? 0 };
}
const meter = (a, b) => `<div class="meter-row"><div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="${b}" aria-valuenow="${a}" aria-label="צעדים שהושלמו"><i style="width:${b ? Math.round((a / b) * 100) : 0}%"></i></div><span class="num small mute">${a} מתוך ${b}</span></div>`;
/** What is out of our hands for now, in one line under the next step. */
const away = (g) => (g.away.length ? `<p class="mute small away">בינתיים: ${g.away.slice(0, 3).map((x) => `${esc(x.t)} (${WHO[x.w] ?? ''})`).join(', ')}</p>` : '');
let openStage = 0;
R.progress = () => {
  const g = plan(), sel = openStage || g.now || 1, st = g.stages[sel - 1];
  if (D.tasks.length && !('stage' in D.tasks[0])) return '<div class="panel empty">הדף מוכן. הוא יתמלא אחרי עדכון המאגר (017).</div>';
  const mine = (w) => g.open.filter((x) => (w === 'alon' ? x.w === 'alon' : w === 'claude' ? x.w === 'claude' : !['alon', 'claude'].includes(x.w))).slice(0, 5);
  const lane = (name, w) => { const l = mine(w); return `<div class="panel"><h2>${name}</h2>${l.length ? `<ul class="plain">${l.map((x) => `<li>${esc(x.t)}<span class="mute small">${esc(x.title)}</span></li>`).join('')}</ul>` : '<p class="calm">כלום כרגע</p>'}</div>`; };
  return `
  <ol class="road">${g.stages.map((x) => `<li><button class="stage ${x.n === sel ? 'on' : ''} ${x.all && x.done === x.all ? 'ok' : ''} ${x.n === g.now ? 'now' : ''}" data-stage="${x.n}" aria-pressed="${x.n === sel}"><span class="ring" style="--p:${x.all ? (x.done / x.all) * 360 : 0}deg"><b class="num">${x.all && x.done === x.all ? '✓' : x.n}</b></span><span class="stage-name">${x.name}</span><span class="small mute num">${x.all ? `${x.done} מתוך ${x.all}` : 'ריק'}</span></button></li>`).join('')}</ol>
  ${g.next ? `<div class="panel next section"><h2>הצעד הבא</h2><p class="big-line">${esc(g.next.t)}</p><p class="mute">${esc(g.next.title)}. ${WHO[g.next.w] ?? ''}</p>${meter(g.done, g.all)}${away(g)}</div>` : ''}
  <div class="duo"><div class="section"><h2>שלב ${sel}: ${st.name}</h2><div class="grid">
    ${st.tasks.map((t) => { const x = stepsOf(t), n = x.filter((y) => y.d).length; return `<details class="panel fold feat" data-task="${t.id}" ${n < x.length ? 'open' : ''}><summary><span>${esc(t.title)}</span><span class="pill ${n === x.length ? 'p-ok' : n ? 'p-wait' : 'p-mute'}">${n === x.length ? 'גמור' : `${n} מתוך ${x.length}`}</span></summary>
      ${t.note ? `<p class="mute small">${esc(t.note)}</p>` : ''}
      <ul class="steps">${x.map((y, i) => `<li><label><input type="checkbox" data-step="${i}" ${y.d ? 'checked' : ''}><span>${esc(y.t)}</span></label>${y.d ? '' : `<span class="pill ${y.w === 'alon' ? 'p-org' : 'p-mute'}">${WHO[y.w] ?? ''}</span>`}</li>`).join('')}</ul></details>`; }).join('') || '<div class="panel empty">עוד אין כאן כלום</div>'}
  </div></div>
  <div class="section grid g3">${lane('מחכה לך', 'alon')}${lane('מחכה ל-Claude', 'claude')}${lane('מחכה לאחרים', 'other')}</div></div>
  <details class="section panel fold"><summary>להוסיף משהו שרוצים לעשות</summary><div class="form">
    <label>מה רוצים<input id="np-t" maxlength="120"></label>
    <label>מה צריך כדי לסיים (שורה לכל צעד)<textarea id="np-s"></textarea></label>
    <div class="row"><label>באיזה שלב<select id="np-g">${STAGES.map((x, i) => `<option value="${i + 1}" ${i + 1 === sel ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <label>מי עושה<select id="np-w"><option value="claude">Claude</option><option value="alon">אני</option><option value="other">מישהו אחר</option></select></label></div>
    <div><button class="primary" id="np-go">להוסיף</button></div></div></details>`;
};
W.progress = () => {
  document.querySelectorAll('[data-stage]').forEach((b) => (b.onclick = () => { openStage = Number(b.dataset.stage); show('progress'); }));
  document.querySelectorAll('[data-task]').forEach((el) => el.querySelectorAll('[data-step]').forEach((box) => (box.onchange = () => {
    const t = D.tasks.find((x) => x.id === Number(el.dataset.task)), steps = stepsOf(t).map((x, i) => (i === Number(box.dataset.step) ? { ...x, d: box.checked } : x)), all = steps.every((x) => x.d);
    openStage = t.stage; upd('tasks', { steps, status: all ? 'done' : t.status === 'done' ? 'doing' : t.status, done_on: all ? today() : null }, 'id', t.id, all ? 'המשימה גמורה' : 'נשמר');
  })));
  const add = $('#np-go'); if (add) add.onclick = async () => {
    const title = $('#np-t').value.trim(), w = $('#np-w').value, steps = $('#np-s').value.split('\n').map((x) => x.trim()).filter(Boolean).map((t) => ({ t, w, d: false })), stage = Number($('#np-g').value);
    if (!title) return toast('צריך לכתוב מה רוצים');
    const { error } = await sb.from('tasks').insert({ title, stage, steps: steps.length ? steps : [{ t: title, w, d: false }], status: 'planned', sort: Date.now() / 1e10 + 100 });
    if (error) return toast('לא נוסף: ' + error.message); openStage = stage; await load(); show('progress'); toast('נוסף');
  };
};

// ---------- the weeks, as a table ----------
const COLS = [['friendships', 'חברויות חדשות'], ['planned', 'ריצות שתוכננו'], ['asked', 'בקשות להצטרף'], ['joined', 'אישורים'], ['runs_in', 'ריצות שהגיעו מ-Garmin/Strava'], ['shared', 'ריצות שחברים ראו'], ['kudos', 'פרגונים'], ['comments', 'תגובות']];
const ago = (d) => { if (!d) return '—'; const h = (Date.now() - new Date(d)) / 36e5; return h < 1 ? 'לפני פחות משעה' : h < 48 ? `לפני ${Math.round(h)} שע׳` : `לפני ${Math.round(h / 24)} ימים`; };
/** The weeks as a table. The same numbers are drawn on the dashboards. */
const activity = () => {
  const w = D.weeks.slice(-8), n = (r, k) => Number(r?.[k] ?? 0), active = linked().filter((x) => x.last_run && (Date.now() - new Date(x.last_run)) / 864e5 <= 7).length;
  if (!w.length) return '';
  return `<div class="section panel"><h2>הפעילות בכל שבוע</h2><p class="mute small">ב-7 הימים האחרונים הגיע אימון מהשעון של ${fmt(active)} מתוך ${fmt(inside().length)} משתמשים.</p>
    <div class="wide"><table><thead><tr><th>שבוע מ-</th>${COLS.map(([, l]) => `<th class="n">${l}</th>`).join('')}</tr></thead><tbody>
    ${[...w].reverse().map((r) => `<tr><td>${day(r.week)}</td>${COLS.map(([k]) => `<td class="n">${fmt(n(r, k))}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
    <p class="mute small">ספירות בלבד, בלי שמות. ״ריצות שחברים ראו״ סופר כל ריצה שעלתה לשרת כדי שחבר יראה אותה; היא נמחקת אחרי 14 יום.</p>
  </div>${anonPanel()}`;
};

// The anonymous weeks (migration 008): a random id per person on the server, no name, no route. Here only totals per week.
const anonPanel = () => {
  const a = D.anon.slice(0, 12), n = (r, k) => Number(r?.[k] ?? 0);
  if (!a.length) return '<div class="section panel"><h2>המאגר האנונימי</h2><p class="mute">עוד אין שבועות. נשלחים רק שבועות של מי שהסטטיסטיקה בלי שם דולקת אצלו וגם אישר שימוש במידע בריאותי.</p></div>';
  const share = (r) => { const all = n(r, 'alone') + n(r, 'together'); return all ? `${Math.round((n(r, 'together') / all) * 100)}%` : '—'; };
  return `<div class="section panel"><h2>המאגר האנונימי: שבוע אחרי שבוע</h2>
    <div class="wide"><table><thead><tr><th>שבוע מ-</th><th class="n">אנשים</th><th class="n">אימונים</th><th class="n">אימונים לאדם</th><th class="n">ק״מ</th><th class="n">דקות</th><th class="n">עם חברים</th></tr></thead><tbody>
    ${a.map((r) => `<tr><td>${day(r.week)}</td><td class="n">${fmt(n(r, 'people'))}</td><td class="n">${fmt(n(r, 'workouts'))}</td><td class="n">${n(r, 'people') ? (n(r, 'workouts') / n(r, 'people')).toFixed(1) : '—'}</td><td class="n">${fmt(Math.round(n(r, 'km')))}</td><td class="n">${fmt(n(r, 'minutes'))}</td><td class="n">${share(r)}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="mute small">בלי שמות ובלי מסלולים. מי שמכבה את הסטטיסטיקה או מבטל את האישור למידע בריאותי, השבועות שלו נמחקים מכאן. כשחשבון נמחק, הקשר בין המספר האקראי לאדם נמחק איתו, והשבועות נשארים אנונימיים.</p></div>`;
};

// ---------- sources: Garmin and Strava health per person ----------
const health = (x) => {
  if (!x.garmin_since) return ['p-mute', 'לא מחובר'];
  const codes = String(x.garmin_codes ?? ''), bad = /401|403|412/.test(codes) && !/\b2\d\d\b/.test(codes);
  if (x.garmin_token_end && new Date(x.garmin_token_end) < new Date() && !x.garmin_push) return ['p-bad', 'החיבור פג'];
  if (bad) return ['p-bad', 'Garmin סירבה להיסטוריה'];
  if (!x.garmin_push) return (Date.now() - new Date(x.garmin_since)) / 36e5 > 24 ? ['p-wait', 'מחובר, שום ריצה לא הגיעה'] : ['p-wait', 'מחכה לריצה ראשונה'];
  return (Date.now() - new Date(x.garmin_push)) / 864e5 > 14 ? ['p-wait', 'שקט יותר משבועיים'] : ['p-ok', 'עובד'];
};
/** What to ask of the person, for each trouble. Empty when nothing is needed. */
const fix = (x) => { const [c, l] = health(x); return c === 'p-ok' || !x.garmin_since || l === 'מחכה לריצה ראשונה' ? '' : ({
  'החיבור פג': 'לבקש לנתק ולחבר שוב את Garmin בתוך Strive Together.',
  'Garmin סירבה להיסטוריה': 'ריצות חדשות אמורות להגיע. ריצות מהעבר מביאים בקובץ אחד מ-Garmin: בעמוד של Garmin בתוך Strive Together, ״להביא את ההיסטוריה שלי״.',
  'מחובר, שום ריצה לא הגיעה': 'לשאול אם רצו מאז החיבור, ואם השעון הסתנכרן עם Garmin Connect. אם כן, לנתק ולחבר שוב.',
  'שקט יותר משבועיים': 'אולי פשוט לא רצו. אם כן רצו, לבדוק שהשעון הסתנכרן עם Garmin Connect.' })[l] ?? ''; };
R.sources = () => {
  const list = D.sources, g = list.filter((x) => x.garmin_since).length, st = list.filter((x) => x.strava_since).length, sick = list.filter((x) => fix(x)).length;
  const help = list.filter((x) => fix(x));
  return `${zeroNote()}
  ${help.length ? `<div class="panel first"><h2>צריכים עזרה (${help.length})</h2><ul class="plain">${help.map((x) => `<li><b>${esc(x.name || 'בלי שם')}</b>: ${health(x)[1]}<span class="mute">${fix(x)}</span></li>`).join('')}</ul></div>` : ''}
  <div class="grid g4">
    ${kpi('מחוברים ל-Garmin', fmt(g), `<div class="delta flat">מתוך ${fmt(list.length)}</div>`)}
    ${kpi('צריכים בדיקה', `<span class="${sick ? 'down' : ''}">${fmt(sick)}</span>`, '<div class="delta flat">Garmin לא שולחת או סירבה</div>')}
    ${st ? kpi('מחוברים ל-Strava', fmt(st), '<div class="delta flat">קריאה בלבד</div>') : ''}
    ${kpi('ריצות על השרת', fmt(list.reduce((a, x) => a + Number(x.runs_garmin) + Number(x.runs_strava), 0)), '<div class="delta flat">תקצירים בלבד, בלי מסלול</div>')}
  </div>
  <div class="section panel"><h2>כל משתמש</h2>
    ${list.length ? `<div class="wide"><table><thead><tr><th>שם</th><th>Garmin</th><th>ריצה אחרונה מ-Garmin</th><th>היסטוריה</th><th class="n">ריצות Garmin</th>${st ? '<th>Strava</th><th class="n">ריצות Strava</th>' : ''}<th>יום ריצה אחרון</th></tr></thead><tbody>
    ${list.map((x) => { const [c, t] = health(x); return `<tr><td>${esc(x.name || '—')}</td><td><span class="pill ${c}">${t}</span></td><td>${ago(x.garmin_push)}</td>
      <td>${x.garmin_history ? `${day(x.garmin_history)} <span class="mute small">${esc(x.garmin_codes ?? '')}</span>` : '—'}</td><td class="n">${fmt(Number(x.runs_garmin))}</td>
      ${st ? `<td>${x.strava_since ? `<span class="pill p-ok">מחובר</span> <span class="mute small">${ago(x.strava_push)}</span>` : '<span class="pill p-mute">לא</span>'}</td><td class="n">${fmt(Number(x.runs_strava))}</td>` : ''}<td>${x.last_run ? day(x.last_run) : '—'}</td></tr>`; }).join('')}
    </tbody></table></div>` : '<div class="empty">אין עדיין נתונים</div>'}
    ${list.length ? '<p class="mute small">״היסטוריה״: מתי ביקשנו מ-Garmin שנתיים אחורה, ומה ענתה בכל צעד (202 = התקבל, 409 = כבר בוקש, 401/403/412 = אין הרשאה, 429 = עמוס).</p>' : ''}
  </div>`;
};

// ---------- the invitation tree ----------
R.invites = () => {
  const used = D.invites.filter((i) => i.used_by), open = D.invites.filter((i) => !i.used_by && !i.revoked);
  const kids = new Map(); for (const i of used) (kids.get(i.inviter) ?? kids.set(i.inviter, []).get(i.inviter)).push(i);
  const names = new Map(D.profiles.map((p) => [p.id, p])), invitedIds = new Set(used.map((i) => i.used_by));
  const roots = D.profiles.filter((p) => !invitedIds.has(p.id) && (p.is_owner || kids.has(p.id)));
  const pill = (id) => { const s = names.get(id)?.status; return s === 'approved' ? '' : `<span class="pill ${s === 'pending' ? 'p-wait' : 'p-bad'}">${s === 'pending' ? 'מחכה' : esc(s ?? '')}</span>`; };
  const node = (id, depth, seen) => { if (seen.has(id) || depth > 8) return ''; seen.add(id); const ch = kids.get(id) ?? [];
    return `<li><span class="who">${esc(names.get(id)?.name || '—')}</span> ${pill(id)} ${ch.length ? `<span class="mute small">הזמין ${ch.length}</span>` : ''}${ch.length ? `<ul>${ch.map((i) => node(i.used_by, depth + 1, seen)).join('')}</ul>` : ''}</li>`; };
  const seen = new Set();
  return `
  <div class="grid g4">
    ${kpi('הזמנות שנוצלו', fmt(used.length))}${kpi('פתוחות', fmt(open.length))}${kpi('בוטלו', fmt(D.invites.filter((i) => i.revoked).length))}${kpi('שיעור ניצול', pct(used.length, D.invites.length))}
  </div>
  <div class="section grid g2">
    <div class="panel"><h2>מי הזמין את מי</h2>${roots.length ? `<ul class="tree">${roots.map((p) => node(p.id, 0, seen)).join('')}</ul>` : '<div class="empty">עוד אין הזמנות שנוצלו</div>'}</div>
    <div class="panel"><h2>הזמנות פתוחות</h2>${open.length ? `<div class="wide"><table><thead><tr><th>מזמין</th><th>נוצרה</th><th>קוד</th></tr></thead><tbody>${open.map((i) => `<tr><td>${esc(i.inviter_name || '—')}</td><td>${day(i.created_at)}</td><td class="mute small">${esc(String(i.code).slice(0, 2))}••••</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין</div>'}
    <p class="mute small">הקוד מוסתר: רק מי שקיבל אותו צריך לראות אותו.</p></div>
  </div>
  <p class="mute small section">כאן נספרים רק קודי הזמנה חד-פעמיים, של גרסה 1.0.0. מגרסה 1.1.0 שולחים קישור חברות אישי, ובו לא נשמר מי הזמין את מי.</p>
  <h2 class="section">עוזבים</h2>${leavers()}`;
};

// ---------- accounts being deleted ----------
const leavers = () => D.leaving.length ? `
  <div class="panel"><div class="wide"><table><thead><tr><th>שם</th><th>ביקש מחיקה</th><th>יימחק ב-</th><th class="n">ימים שנשארו</th></tr></thead><tbody>
  ${D.leaving.map((x) => { const left = Math.max(0, Math.ceil((new Date(x.leave_after) - Date.now()) / 864e5)); return `<tr><td>${esc(x.name || '—')}</td><td>${day(new Date(new Date(x.leave_after) - 30 * 864e5))}</td><td>${day(x.leave_after)}</td><td class="n">${left}</td></tr>`; }).join('')}
  </tbody></table></div>
  <p class="mute small">Garmin ו-Strava נותקו כבר ברגע הבקשה. אם האדם נכנס שוב לפני התאריך ולוחץ ״להישאר״, החשבון חוזר. אחרי התאריך הכול נמחק בלילה, אוטומטית.</p></div>`
  : '<div class="panel empty">אף אחד לא ביקש למחוק חשבון.</div>';

// ---------- features by version ----------
/** One status for each feature in each version. The names and the notes are in the database (owner_settings), never in this public code. */
const FEAT = { // green: seen working for real, or had a fault that was fixed (Alon, 31.12.2026). Built and never seen for real stays yellow
  good: ['מצוין', '✓✓', 'f-ok', 'עובד אצל אנשים אמיתיים, בלי תקלות'], on: ['עובד', '✓', 'f-ok', 'נראה עובד באייפון או מול השירות האמיתי, או שהייתה בו תקלה והיא תוקנה'],
  look: ['לא הוכח', '?', 'f-mid', 'בנוי ועבר בדיקות במחשב. עוד לא ראינו אותו עובד באמת'], issue: ['יש בעיה', '!', 'f-mid', 'עובד, אבל לא תמיד או לא עד הסוף'],
  bug: ['לא עובד', '✕', 'f-bad', 'נותן תוצאה לא נכונה, או לא פועל'], plan: ['מתוכנן', '○', 'f-no', 'רוצים אותו, עוד לא בנוי'], off: ['כבוי', '–', 'f-no', 'בנוי, ובכוונה לא מופעל'], none: ['אין', '', 'f-no', 'לא נמצא בגרסה הזו'],
};
const FEAT_GROUPS = { friends: 'חברים', plan: 'תכנון ויומן', data: 'שעון ונתונים', runs: 'אימונים', me: 'חשבון ופרטיות' }, FEAT_KEY = /^features (\d+\.\d+(?:\.\d+)?)$/;
const FEAT_LEVEL = { bug: 0, issue: 1, look: 2, on: 3, good: 4 }, featIn = (k) => k in FEAT_LEVEL;
let featShow = 'all';
function readFeats(rows) {
  const out = { list: [], by: {}, at: {} }, date = (x) => (/^\d{4}-\d\d-\d\d$/.test(x ?? '') ? x : null);
  for (const { key, value } of rows) {
    if (key === 'features') out.list = (Array.isArray(value?.list) ? value.list : []).filter((f) => f && f.id && f.n).map((f) => ({ id: String(f.id), n: String(f.n), g: Object.hasOwn(FEAT_GROUPS, f.g) ? f.g : 'friends', ideas: Array.isArray(f.ideas) ? f.ideas.filter(Number.isInteger) : [] }));
    const v = FEAT_KEY.exec(key)?.[1]; if (v) out.at[v] = { sent: date(value?.sent), due: date(value?.due), need: String(value?.need ?? '') }; if (v) out.by[v] = new Map(Object.entries(value?.s ?? {}).filter(([, x]) => Array.isArray(x) && Object.hasOwn(FEAT, x[0])).map(([id, x]) => [id, { s: x[0], t: String(x[1] ?? '') }]));
  }
  return out;
}
const featVersions = () => Object.keys(D.feats.by).sort((a, b) => vkey(a).localeCompare(vkey(b)));
const featOf = (v, id) => D.feats.by[v]?.get(id) ?? { s: 'none', t: '' };
const featBefore = (v) => featVersions().filter((x) => vkey(x) < vkey(v)).at(-1) ?? null;
/** The dates of a version: when it came out, or what is known until then. The day it came out is in app_versions, the rest in owner_settings. */
function verWhen(v) {
  const out = D.versions.find((x) => x.version === v)?.released, { sent, due } = D.feats.at[v] ?? {}, past = (x) => D.feats.at[x]?.sent || D.versions.find((y) => y.version === x)?.released;
  if (out) return [`יצאה ${day(out)}`]; if (sent) return [featVersions().some((x) => vkey(x) > vkey(v) && past(x)) ? 'לא יצאה' : 'עוד לא יצאה', `נשלחה ${day(sent)}`];
  return due ? ['עוד לא יצאה', `מתוכננת ל-${day(due)}`] : ['בבנייה', 'אין תאריך'];
}
/** What happened to a feature since the version before. Only something that can be used counts as "there". */
function featMove(v, id) {
  const p = featBefore(v); if (!p) return null; const was = featOf(p, id).s, now = featOf(v, id).s;
  if (featIn(now) && !featIn(was)) return 'added'; if (featIn(was) && !featIn(now)) return 'gone'; if (now === 'plan' && was !== 'plan') return 'soon';
  if (featIn(now) && featIn(was) && now !== was) return FEAT_LEVEL[now] < FEAT_LEVEL[was] ? 'worse' : FEAT_LEVEL[was] < FEAT_LEVEL.look && FEAT_LEVEL[now] >= FEAT_LEVEL.look ? 'fixed' : 'better'; return null;
}
const FEAT_MOVE = { added: ['חדש', 'p-org'], fixed: ['תוקן', 'p-ok'], better: ['השתפר', 'p-ok'], soon: ['מתוכנן', 'p-plan'], worse: ['נחלש', 'p-bad'], gone: ['ירד', 'p-mute'] };
const featPill = (s) => `<span class="pill f-pill ${FEAT[s][2]}">${FEAT[s][1] ? `<i aria-hidden="true">${FEAT[s][1]}</i> ` : ''}${FEAT[s][0]}</span>`;
function drawFeats() {
  const all = featVersions(), one = pick !== 'all', has = !!D.feats.by[pick];
  const add = `<details class="fold feat-add"><summary><span>להוסיף</span></summary><div class="form"><div class="row"><label>פיצ׳ר חדש<input id="nf-n" maxlength="60"></label><label>תחום<select id="nf-g">${Object.entries(FEAT_GROUPS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label><button class="quiet" id="nf-go">להוסיף פיצ׳ר</button></div>
    <div class="row"><label>גרסה מתוכננת<input id="nf-v" placeholder="1.2.0" size="8" dir="ltr"></label><button class="quiet" id="nf-new">להוסיף גרסה לטבלה</button></div><p class="mute small">גרסה חדשה מתחילה מהסטטוסים של הגרסה שלפניה, ומשם משנים.</p></div></details>`;
  if (!D.feats.list.length) return `<section class="panel feats"><h2>פיצ׳רים לפי גרסה</h2><p class="mute">עוד אין פיצ׳רים בטבלה.</p>${add}</section>`;
  if (one && !has) return `<section class="panel feats"><h2>פיצ׳רים לפי גרסה</h2><p class="mute">לגרסה ${esc(pick)} עוד אין טבלה.</p><button class="quiet" id="nf-start">${featBefore(pick) ? `להתחיל מהסטטוסים של ${esc(featBefore(pick))}` : 'לפתוח טבלה'}</button></section>`;
  const cols = one ? [pick] : all.slice(-4), before = one ? featBefore(pick) : null, last = cols.at(-1);
  const bad = (f) => ['bug', 'issue'].includes(featOf(last, f.id).s), look = (f) => featOf(last, f.id).s === 'look', did = (m) => (f) => cols.some((v, i) => (one || i) && featMove(v, f.id) === m);
  const tests = { all: () => true, added: did('added'), fixed: did('fixed'), bad, look }, list = D.feats.list.filter(tests[featShow]);
  // Only a sign and a colour, and one word where something is new or was fixed. The words open with a click.
  const cell = (v, f, i) => { const x = featOf(v, f.id), m = !one && i ? featMove(v, f.id) : null, tag = ['added', 'fixed'].includes(m) ? FEAT_MOVE[m] : null; return `<td class="feat-c"><button class="feat-key ${FEAT[x.s][2]}" data-feat="${esc(f.id)}" data-of="${esc(v)}" aria-label="${esc(f.n)}, גרסה ${esc(v)}: ${FEAT[x.s][0]}${tag ? `, ${tag[0]}` : ''}. לפירוט"><i aria-hidden="true">${FEAT[x.s][1]}</i>${tag ? `<span class="pill f-${m}">${tag[0]}</span>` : ''}</button></td>`; };
  const row = (f) => { const m = one ? featMove(pick, f.id) : null; return `<tr><th scope="row"><button class="feat-name" data-name="${esc(f.id)}" title="לשנות שם או תחום">${esc(f.n)}</button></th>${cols.map((v, i) => cell(v, f, i)).join('')}${before ? `<td class="feat-m">${m ? `<span class="pill ${FEAT_MOVE[m][1]}">${FEAT_MOVE[m][0]}</span>` : ''}</td>` : ''}</tr>`; };
  const wide = 1 + cols.length + (before ? 1 : 0);
  const head = (v) => `<th><button class="feat-ver" data-when="${esc(v)}" aria-label="גרסה ${esc(v)}: ${esc(verWhen(v).join(', '))}. לשינוי התאריכים"><b>${esc(v)}</b>${verWhen(v).map((x) => `<span>${esc(x)}</span>`).join('')}</button></th>`;
  const table = (list) => `<div class="wide"><table class="feat-table ${one ? 'one' : ''}"><thead><tr><th>פיצ׳ר</th>${cols.map(head).join('')}${before ? `<th>לעומת ${esc(before)}</th>` : ''}</tr></thead>
  ${Object.entries(FEAT_GROUPS).map(([g, l]) => { const mine = list.filter((f) => f.g === g); return mine.length ? `<tbody><tr class="feat-g"><th colspan="${wide}" scope="rowgroup">${l}</th></tr>${mine.map(row).join('')}</tbody>` : ''; }).join('') || `<tbody><tr><td colspan="${wide}" class="empty">${{ bad: 'אין כרגע תקלות.', look: 'אין פיצ׳ר שמחכה להוכחה.' }[featShow] ?? (featShow === 'fixed' ? 'לא תוקנה כאן תקלה.' : 'אין כאן פיצ׳ר חדש.')}</td></tr></tbody>`}</table></div>`;
  const used = Object.keys(FEAT).filter((k) => D.feats.list.some((f) => cols.some((v) => featOf(v, f.id).s === k)));
  return `<section class="panel feats"><h2>${one ? 'הפיצ׳רים' : 'פיצ׳רים לפי גרסה'}</h2>
  <div class="seg" role="group" aria-label="אילו פיצ׳רים להציג">${[['all', 'הכול'], ['added', 'חדש'], ['fixed', 'תוקן'], ['bad', 'יש בעיה'], ['look', 'לא הוכח']].map(([k, l]) => `<button data-fshow="${k}" class="${featShow === k ? 'on' : ''}" aria-pressed="${featShow === k}">${l}</button>`).join('')}</div>
  <ul class="feat-keys">${used.filter((k) => k !== 'none').map((k) => `<li>${featPill(k)}</li>`).join('')}</ul>
  ${table(list)}
  <p class="mute small">ריבוע ריק: הפיצ׳ר לא היה בגרסה הזו. לחיצה על ריבוע פותחת את הפירוט, ולחיצה על מספר הגרסה את התאריכים.</p>${add}</section>`;
}
/** Read the row again just before writing, so a change made on the phone is not lost. `turn` gets the value and gives the new one, or null to stop. */
async function writeFeat(key, turn) {
  const { data, error } = await sb.from('owner_settings').select('value').eq('key', key); if (error) return toast('לא נשמר: ' + error.message), false;
  const value = turn(data?.[0]?.value ?? null); if (!value) return false;
  const { error: e } = await sb.from('owner_settings').upsert({ key, value, at: new Date().toISOString() }); return e ? (toast('לא נשמר: ' + e.message), false) : true;
}
async function putFeat(key, turn, ok) { if (!(await writeFeat(key, turn))) return false; await load(); if (view === 'versions') show('versions'); toast(ok); return true; }
/** A new version starts from the statuses of the one before it. */
const copyFeats = (v) => (was) => was ?? { s: Object.fromEntries([...(D.feats.by[featBefore(v)] ?? [])].filter(([, x]) => x.s !== 'none').map(([id, x]) => [id, [x.s, x.t]])) };
const startFeats = (v) => putFeat(`features ${v}`, copyFeats(v), `נוספה טבלה לגרסה ${v}`);
function shutFeat() { const d = $('#feat'); if (d) { d.close(); d.remove(); } }
function openFeat(title, body, save) {
  shutFeat(); const d = document.createElement('dialog'); d.id = 'feat'; d.setAttribute('aria-label', title);
  d.innerHTML = `<h2>${esc(title)}</h2><div class="form">${body}</div><div class="row"><button class="primary" data-ok>לשמור</button><button class="quiet" data-no>לסגור</button></div>`;
  document.body.append(d); d.addEventListener('close', () => d.remove()); d.onclick = (e) => { if (e.target === d) d.close(); };
  d.querySelector('[data-no]').onclick = () => d.close(); d.querySelector('[data-ok]').onclick = async (e) => { e.target.disabled = true; if (await save(d)) { d.close(); d.remove(); } else if (d.isConnected) e.target.disabled = false; };
  d.showModal(); d.querySelector('input:checked')?.focus(); return d;
}
function wireFeats() {
  document.querySelectorAll('[data-fshow]').forEach((b) => (b.onclick = () => { featShow = b.dataset.fshow; show('versions'); }));
  document.querySelectorAll('[data-feat]').forEach((b) => (b.onclick = () => {
    const { feat: id, of: v } = b.dataset, f = D.feats.list.find((x) => x.id === id), x = featOf(v, id), p = featBefore(v), was = p ? featOf(p, id) : null, m = p ? featMove(v, id) : null;
    const say = (s) => esc(s.t || FEAT[s.s][3]);
    const d = openFeat(`${f.n}, גרסה ${v}`, `<div class="feat-now"><p>${featPill(x.s)}${m ? ` <span class="pill ${FEAT_MOVE[m][1]}">${FEAT_MOVE[m][0]}</span>` : ''}</p><p class="feat-t">${say(x)}</p></div>
      ${was ? `<div class="feat-was"><p><b>לפני כן, ב-${esc(p)}</b> ${featPill(was.s)}</p><p>${say(was)}</p></div>` : ''}
      <details class="fold" id="fs-edit"><summary><span>לשנות</span></summary><fieldset class="feat-pick"><legend class="mute">סטטוס</legend>${Object.keys(FEAT).map((k) => `<label><input type="radio" name="fs" value="${k}" ${x.s === k ? 'checked' : ''}>${featPill(k)}<span class="mute">${FEAT[k][3]}</span></label>`).join('')}</fieldset><label>פירוט<textarea id="fs-t" maxlength="160" placeholder="מה עובד, מה לא, ואיך יודעים">${esc(x.t)}</textarea></label></details>`,
      (d) => putFeat(`features ${v}`, (was) => { const s = d.querySelector('[name=fs]:checked').value, t = d.querySelector('#fs-t').value.trim(), all = { ...(was?.s ?? {}) }; if (s === 'none' && !t) delete all[id]; else all[id] = [s, t]; return { ...was, s: all }; }, 'נשמר'));
    // First only the details. Saving shows up together with the fields.
    const ok = d.querySelector('[data-ok]'), edit = d.querySelector('#fs-edit'); ok.hidden = true; edit.ontoggle = () => { ok.hidden = !edit.open; }; d.querySelector('[data-no]').focus();
  }));
  document.querySelectorAll('[data-when]').forEach((b) => (b.onclick = () => {
    const v = b.dataset.when, ver = D.versions.find((x) => x.version === v), { sent, due } = D.feats.at[v] ?? {}, field = (id, l, x) => `<label>${l}<input type="date" id="${id}" value="${esc(x ?? '')}"></label>`;
    openFeat(`גרסה ${v}`, `${ver ? field('fv-out', 'יצאה לחנות', ver.released) : ''}${field('fv-sent', 'נשלחה לאפל', sent)}${field('fv-due', 'מתוכננת ל', due)}<label>מה חסר כדי לשחרר<input id="fv-need" maxlength="120" value="${esc(D.feats.at[v]?.need ?? '')}"></label><p class="mute small">${ver ? 'תאריך היציאה מופיע ברגע שממלאים אותו. עד אז רואים מתי היא נשלחה.' : 'תאריך יציאה אפשר למלא אחרי שמוסיפים את הגרסה בתחתית העמוד.'}</p>`,
      async (d) => {
        const at = (id) => d.querySelector(id)?.value || null, out = at('#fv-out');
        if (ver && out !== (ver.released ?? null)) { const { error } = await sb.from('app_versions').update({ released: out }).eq('version', v); if (error) return toast('לא נשמר: ' + error.message), false; }
        return putFeat(`features ${v}`, (was) => ({ ...was, s: was?.s ?? {}, sent: at('#fv-sent'), due: at('#fv-due'), need: d.querySelector('#fv-need').value.trim() }), 'נשמר');
      });
  }));
  document.querySelectorAll('[data-name]').forEach((b) => (b.onclick = () => {
    const id = b.dataset.name, f = D.feats.list.find((x) => x.id === id);
    const d = openFeat(f.n, `<label>שם<input id="fn-n" maxlength="60" value="${esc(f.n)}"></label><label>תחום<select id="fn-g">${Object.entries(FEAT_GROUPS).map(([k, l]) => `<option value="${k}" ${k === f.g ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`,
      (box) => { const n = box.querySelector('#fn-n').value.trim(), g = box.querySelector('#fn-g').value; if (!n) return toast('צריך לכתוב שם'), false; return putFeat('features', (was) => ({ list: (was?.list ?? []).map((x) => (x.id === id ? { ...x, n, g } : x)) }), 'נשמר'); });
    const off = document.createElement('button'); off.className = 'danger'; off.textContent = 'למחוק מהטבלה'; d.querySelector('.row:last-child').append(off);
    off.onclick = async () => { if (confirm(`למחוק את ״${f.n}״ מכל הגרסאות בטבלה?`) && await putFeat('features', (was) => ({ list: (was?.list ?? []).filter((x) => x.id !== id) }), 'נמחק מהטבלה')) { d.close(); d.remove(); } };
  }));
  const on = (s, f) => { const b = $(s); if (b) b.onclick = f; };
  on('#nf-start', () => startFeats(pick));
  on('#nf-go', () => { const n = $('#nf-n').value.trim(), g = $('#nf-g').value; if (!n) return toast('צריך לכתוב שם'); if (D.feats.list.some((x) => x.n === n)) return toast('הפיצ׳ר כבר בטבלה'); return putFeat('features', (was) => ({ list: [...(was?.list ?? []), { id: `f${Date.now().toString(36)}`, n, g }] }), 'נוסף. עכשיו בוחרים לו סטטוס'); });
  on('#nf-new', () => { const v = $('#nf-v').value.trim(); if (!/^\d+\.\d+(\.\d+)?$/.test(v)) return toast('מספר גרסה כמו 1.2.0'); if (D.feats.by[v]) return toast('הגרסה כבר בטבלה'); return startFeats(v); });
}

// ---------- versions ----------
/** Where a version stands: a word, its colour, and whether it is still being built. */
function verState(v) {
  const row = D.versions.find((x) => x.version === v), at = D.feats.at[v];
  if (!at) return { l: row?.stage === 'store' ? (row.released ? 'בחנות' : 'בדרך לחנות') : 'גרסת בדיקה', c: 'p-mute' };
  if (row?.released) return { l: 'יצאה', c: 'p-ok' }; if (!at.sent) return { l: 'בבנייה', c: 'p-plan', open: true };
  return featVersions().some((x) => vkey(x) > vkey(v) && (D.feats.at[x].sent || D.versions.find((y) => y.version === x)?.released)) ? { l: 'הוחלפה', c: 'p-mute' } : { l: 'מחכה ל-Apple', c: 'p-org', wait: true };
}
/** What still stands between a version and the people. The rest is read from the table, so it is never old. */
function verNeed(v) {
  const st = verState(v), own = D.feats.at[v]?.need, names = (k) => D.feats.list.filter((f) => k.includes(featOf(v, f.id).s)).map((f) => f.n), bad = names(['bug', 'issue']), look = names(['look']).length, plan = names(['plan']).length;
  if (st.wait) return [own, 'תשובה מ-Apple, ואז האישור שלך לשחרר'].filter(Boolean);
  return st.open ? [own, bad.length && `פיצ׳רים לתקן: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? ' ועוד' : ''}`, plan && `לבנות: ${say(plan, 'פיצ׳ר אחד', 'פיצ׳רים')}`, look && `עוד לא ראינו עובד באייפון: ${say(look, 'פיצ׳ר אחד', 'פיצ׳רים')}`].filter(Boolean) : [];
}
/** The table in one line: how much was seen working, how much was not yet, and what does not work. */
function verBar(v) {
  const n = (k) => D.feats.list.filter((f) => k.includes(featOf(v, f.id).s)).length, parts = [['f-ok', n(['on', 'good']), 'עובד', 'עובדים'], ['f-mid', n(['look']), 'לא הוכח', 'לא הוכחו'], ['f-warn', n(['issue']), 'עם בעיה', 'עם בעיה'], ['f-bad', n(['bug']), 'לא עובד', 'לא עובדים']].filter((x) => x[1]);
  return parts.length ? `<span class="ver-of">${say(parts.reduce((a, x) => a + x[1], 0), 'פיצ׳ר אחד', 'פיצ׳רים')} בגרסה</span><span class="ver-bar" aria-hidden="true">${parts.map(([c, k]) => `<i class="${c}" style="flex:${k}"></i>`).join('')}</span><span class="ver-n">${parts.map(([c, k, one, many]) => `<span><i class="${c}" aria-hidden="true"></i>${k} ${k === 1 ? one : many}</span>`).join('')}</span>` : '';
}
const openTasks = (v) => D.tasks.filter((t) => t.version === v && ['doing', 'waiting', 'planned'].includes(t.status)).length;
/** The dates only. The state is already written in the coloured mark beside the number. */
const verDates = (v) => verWhen(v).filter((x) => !['בבנייה', 'עוד לא יצאה'].includes(x)).join(', ');
const verCard = (v) => { const st = verState(v), need = verNeed(v), n = openTasks(v); return `<button class="panel ver" data-open="${esc(v)}"><span class="ver-top"><b>${esc(v)}</b><span class="pill ${st.c}">${st.l}</span></span><span class="mute">${esc(verDates(v))}</span>${verBar(v)}
  ${need.length ? `<span class="ver-need"><span class="mute small">מה חסר</span>${need.map((x) => `<span>${esc(x)}</span>`).join('')}</span>` : ''}${n ? `<span class="mute small">${say(n, 'משימה פתוחה אחת', 'משימות פתוחות')}</span>` : ''}</button>`; };
R.versions = () => {
  if (pick !== 'all') return oneVersion(pick);
  const mine = featVersions().reverse(), old = sorted().reverse().filter((v) => !D.feats.by[v.version]);
  return `${mine.length ? `<div class="vers">${mine.slice(0, 3).map(verCard).join('')}</div>` : ''}
  ${old.length || mine.length > 3 ? `<p class="olds"><span class="mute">גרסאות קודמות</span>${[...mine.slice(3), ...old.map((v) => v.version)].map((v) => `<button class="quiet" data-open="${esc(v)}">${esc(v)}${unread().some((x) => x.version === v) ? ' <span class="pill p-org">לאישור</span>' : ''}</button>`).join('')}</p>` : ''}
  ${drawFeats()}
  <details class="section panel fold"><summary><span>גרסה חדשה</span></summary>
    <div class="form"><div class="row"><label>מספר<input id="nv-v" placeholder="0.9.1" size="8"></label><label>תאריך<input id="nv-d" type="date"></label>
      <label>שלב<select id="nv-s"><option value="test">בדיקה</option><option value="store">חנות</option></select></label></div>
      <label>מה השתנה (שורה לכל שינוי)<textarea id="nv-c"></textarea></label><label>מה רוצים ללמוד מהגרסה<input id="nv-h"></label>
      <div><button class="primary" id="nv-go">להוסיף</button></div></div></details>`;
};
/** One version by itself: where it stands, its features, and folded below what changed and its numbers. */
function oneVersion(name) {
  const v = D.versions.find((x) => x.version === name), st = verState(name), need = verNeed(name), s = stats(name), p = v ? prevOf(name) : null, q = p ? stats(p) : null, ask = v && !v.approved && v.changes?.length;
  const line = (l, a, b, d = 0) => `<tr><td>${l}</td><td class="n">${fmt(a, d)}</td>${p ? `<td class="n">${fmt(b, d)}</td>` : ''}</tr>`, done = (x) => D.tasks.filter((t) => t.version === x && t.status === 'done').length;
  return `<p><button class="quiet" data-open="all">כל הגרסאות</button></p>
  <div class="panel ver-one"><div class="ver-top"><h2>גרסה ${esc(name)}</h2><span class="pill ${st.c}">${st.l}</span></div><p class="mute">${esc(D.feats.at[name] ? verDates(name) : day(v?.released))}</p>${verBar(name)}
    ${need.length ? `<div class="ver-need"><span class="mute small">מה חסר</span>${need.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''}</div>
  ${D.feats.by[name] || !v ? drawFeats() : ''}
  ${v ? `<div data-ver="${esc(name)}"><details class="section panel fold"${ask ? ' open' : ''}><summary><span>מה שינינו, ומה למדנו</span></summary>
      <ul class="changes">${(v.changes ?? []).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>${v.approved ? '<p><span class="pill p-ok">אישרת</span></p>' : ask ? '<p><button class="primary js-approve">לאשר את רשימת השינויים</button></p>' : ''}
      <div class="grid g2"><label class="form"><span class="mute small">מה רצינו ללמוד</span><textarea class="js-hope">${esc(v.hope ?? '')}</textarea></label><label class="form"><span class="mute small">מה למדנו בפועל</span><textarea class="js-learned" placeholder="ממלאים אחרי שבוע של שימוש">${esc(v.learned ?? '')}</textarea></label></div>
      <div class="row" style="margin-top:8px"><button class="quiet js-save">לשמור</button></div></details>
    <details class="section panel fold"><summary><span>המספרים של הגרסה</span></summary><div class="wide"><table><thead><tr><th>מדד</th><th class="n">${esc(name)}</th>${p ? `<th class="n">${esc(p)}</th>` : ''}</tr></thead><tbody>
      ${line('מכשירים פעילים', s.installs, q?.installs)}${line('ימי שימוש למכשיר', s.perUser('opened'), q?.perUser('opened'), 1)}${line('הצטרפויות', s.joined, q?.joined)}${line('קריסות ל-100 פתיחות', s.crashRate, q?.crashRate, 1)}${line('משימות שיצאו בגרסה', done(name), done(p))}
    </tbody></table></div></details>
    ${D.feats.by[name] ? '' : `<p class="section"><button class="quiet" id="nf-start">${featBefore(name) ? `לפתוח טבלת פיצ׳רים, לפי ${esc(featBefore(name))}` : 'לפתוח טבלת פיצ׳רים'}</button></p>`}</div>` : ''}`;
}
W.versions = () => {
  wireFeats();
  document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => { pick = b.dataset.open; show('versions'); scrollTo(0, 0); }));
  document.querySelectorAll('[data-ver]').forEach((el) => {
    const v = el.dataset.ver;
    el.querySelector('.js-save').onclick = () => upd('app_versions', { hope: el.querySelector('.js-hope').value || null, learned: el.querySelector('.js-learned').value || null }, 'version', v, 'נשמר');
    const a = el.querySelector('.js-approve'); if (a) a.onclick = () => upd('app_versions', { approved: true }, 'version', v, 'אושר');
  });
  if (!$('#nv-go')) return;
  $('#nv-d').valueAsDate = new Date();
  $('#nv-go').onclick = async () => {
    const version = $('#nv-v').value.trim(); if (!/^\d+\.\d+(\.\d+)?$/.test(version)) return toast('מספר גרסה כמו 0.9.1');
    const { error } = await sb.from('app_versions').insert({ version, released: $('#nv-d').value || null, stage: $('#nv-s').value, changes: $('#nv-c').value.split('\n').map((x) => x.trim()).filter(Boolean), hope: $('#nv-h').value || null });
    if (error) return toast('לא נוסף: ' + error.message); await load(); pick = version; show('versions'); toast('נוספה גרסה ' + version);
  };
};
async function upd(table, row, key, val, ok) {
  const { error } = await sb.from(table).update(row).eq(key, val); if (error) return toast('לא נשמר: ' + error.message);
  await load(); show(view); toast(ok);
}

// ---------- tasks: three calm columns ----------
const latest = () => sorted().at(-1)?.version ?? null;
const LANES = [['doing', 'בעבודה עכשיו'], ['waiting', 'מחכה למישהו'], ['planned', 'הבא בתור']];
const openCards = new Set();
R.tasks = () => {
  board ||= D.tasks.some((t) => t.version === latest() && t.status !== 'idea') ? 'now' : 'all';
  const last = latest(), mine = D.tasks.filter((t) => t.status !== 'idea' && (board !== 'now' || t.version === last)), done = mine.filter((t) => t.status === 'done').sort((a, b) => String(b.done_on).localeCompare(String(a.done_on))), dropped = D.tasks.filter((t) => t.status === 'dropped');
  const edit = (t) => `<div class="edit"><label>מצב<select class="js-st">${[...STATUS, ['dropped', 'לא עושים']].map(([k, l]) => `<option value="${k}" ${t.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>גרסה<select class="js-ver"><option value="">בלי</option>${sorted().map((v) => `<option ${t.version === v.version ? 'selected' : ''}>${esc(v.version)}</option>`).join('')}</select></label></div>`;
  const card = (t) => { const x = Array.isArray(t.steps) ? t.steps : [], n = x.filter((y) => y.d).length, next = x.find((y) => !y.d);
    return `<details class="card" data-id="${t.id}" draggable="true" ${openCards.has(t.id) ? 'open' : ''}><summary><span class="t">${esc(t.title)}</span>${x.length ? `<span class="num small mute">${n}/${x.length}</span>` : ''}${next && t.status !== 'done' ? `<span class="sub"><b class="${next.w === 'alon' ? 'me' : ''}">${WHO[next.w] ?? ''}</b> ${esc(next.t)}</span>` : ''}</summary>
      ${t.note ? `<p class="mute small">${esc(t.note)}</p>` : ''}${x.length ? `<ul class="mini">${x.map((y) => `<li class="${y.d ? 'd' : ''}">${esc(y.t)}</li>`).join('')}</ul>` : ''}${edit(t)}</details>`; };
  const line = (t) => `<tr data-id="${t.id}"><td>${esc(t.title)}</td><td class="mute small">${esc(AREAS[t.area] ?? '')}</td><td class="mute small">${t.version ? esc(t.version) : ''}</td><td class="n mute small">${t.done_on ? day(t.done_on) : ''}</td></tr>`;
  const tabs = [['now', `גרסה ${last ?? ''}`], ['all', 'כל המשימות']];
  const add = `<details class="section panel fold"><summary><span>משימה חדשה</span></summary><div class="form"><label>מה<input id="nt-t" maxlength="120"></label><label>הערה<input id="nt-n" maxlength="300"></label>
    <div class="row"><label>מצב<select id="nt-s">${LANES.map(([k, l]) => `<option value="${k}" ${k === 'planned' ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>תחום<select id="nt-a"><option value="">בלי</option>${Object.entries(AREAS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label></div>
    <div><button class="primary" id="nt-go">להוסיף</button></div></div></details>`;
  const head = `<div class="seg" role="group" aria-label="מה להציג">${tabs.map(([k, l]) => `<button data-board="${k}" class="${board === k ? 'on' : ''}" aria-pressed="${board === k}">${esc(l)}</button>`).join('')}</div>`;
  return `${head}
  <div class="lanes">${LANES.map(([k, l]) => { const c = mine.filter((t) => t.status === k).sort((a, b) => (a.stage ?? 9) - (b.stage ?? 9) || a.sort - b.sort); return `<section class="lane" data-col="${k}"><h2><span>${l}</span><span class="mute num">${c.length}</span></h2>${c.map(card).join('') || '<p class="calm">כלום כרגע</p>'}</section>`; }).join('')}</div>
  <details class="section panel fold"><summary><span>גמור (${done.length})</span></summary><div class="wide"><table><tbody>${done.map(line).join('')}</tbody></table></div></details>
  ${board === 'all' && dropped.length ? `<details class="section panel fold"><summary><span>לא עושים (${dropped.length})</span></summary><div class="wide"><table><tbody>${dropped.map((t) => `<tr><td>${esc(t.title)}</td><td class="mute small">${esc(t.note ?? '')}</td></tr>`).join('')}</tbody></table></div></details>` : ''}${add}`;
};
W.tasks = () => {
  const again = () => show('tasks'), of = (el) => Number(el.closest('[data-id]').dataset.id);
  document.querySelectorAll('[data-board]').forEach((b) => (b.onclick = () => { board = b.dataset.board; again(); }));
  const set = (id, row) => { const t = D.tasks.find((x) => x.id === id); if (row.status === 'done' && Array.isArray(t?.steps)) row.steps = t.steps.map((x) => ({ ...x, d: true })); return upd('tasks', row, 'id', id, 'עודכן'); };
  document.querySelectorAll('.card').forEach((c) => {
    const id = Number(c.dataset.id);
    c.ontoggle = () => (c.open ? openCards.add(id) : openCards.delete(id));
    c.querySelector('.js-st').onchange = (e) => set(id, { status: e.target.value, done_on: e.target.value === 'done' ? today() : null });
    c.querySelector('.js-ver').onchange = (e) => set(id, { version: e.target.value || null });
    c.ondragstart = (e) => e.dataTransfer.setData('text/plain', String(id));
  });
  document.querySelectorAll('.lane').forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add('drop'); };
    col.ondragleave = () => col.classList.remove('drop');
    col.ondrop = (e) => { e.preventDefault(); col.classList.remove('drop'); const id = Number(e.dataTransfer.getData('text/plain')); if (D.tasks.some((t) => t.id === id)) set(id, { status: col.dataset.col, done_on: null }); };
  });
  $('#nt-go').onclick = async () => {
    const title = $('#nt-t').value.trim(); if (!title) return toast('צריך לכתוב מה');
    const { error } = await sb.from('tasks').insert({ title, note: $('#nt-n').value.trim() || null, status: $('#nt-s').value, area: $('#nt-a').value || null, version: board === 'now' ? latest() : null, sort: 200 });
    if (error) return toast('לא נוסף: ' + error.message); await load(); again(); toast('נוסף');
  };
};

// ---------- ideas: one list by importance, who raised it, and what the owner thinks ----------
const ideas = () => D.tasks.filter((t) => t.status === 'idea').sort((a, b) => a.sort - b.sort);
const ORIGIN = { alon: 'אתה ביקשת', claude: 'הצעה של Claude' };
const IDEA_TABS = [['new', 'לעבור עליהם', (t) => !t.verdict], ['want', 'נבחרו', (t) => t.verdict === 'want'], ['maybe', 'אחר כך', (t) => t.verdict === 'maybe'], ['no', 'לא עושים', null]];
const IDEA_GROUP = { social: 'friends', garmin: 'data', data: 'data', apple: 'data' };
let ideaTab = '', ideaAt = 0;
/** The feature an idea became, in which version it first appears, and how it does in the newest one. */
function ideaPlace(t) {
  const f = D.feats.list.find((x) => x.ideas.includes(t.id)); if (!f) return null;
  const all = featVersions().filter((v) => featOf(v, f.id).s !== 'none'); return all.length ? { f, v: all[0], s: featOf(all.at(-1), f.id).s } : null;
}
/** The version that is being built now, and the one after it. An idea goes into one of them. */
function openVersions() {
  const all = featVersions(), open = all.filter((v) => verState(v).open), [a, b] = (all.at(-1) ?? latest() ?? '1.0.0').split('.').map(Number), next = `${a}.${b + 1}.0`;
  return open.length > 1 ? open.slice(0, 2) : [...open, next];
}
/** An idea becomes a planned feature. If it was planned in another version, it moves. The idea itself stays, so its history is kept. */
async function placeIdea(t, v) {
  const old = D.feats.list.find((f) => f.ideas.includes(t.id)), id = old?.id ?? `i${t.id}`;
  if (!old && !(await writeFeat('features', (was) => ({ ...was, list: [...(was?.list ?? []).filter((f) => f.id !== id), { id, n: t.title.slice(0, 60), g: IDEA_GROUP[t.area] ?? 'plan', ideas: [t.id] }] })))) return false;
  for (const x of featVersions()) if (x !== v && featOf(x, id).s === 'plan' && !(await writeFeat(`features ${x}`, (was) => { const s = { ...was.s }; delete s[id]; return { ...was, s }; }))) return false;
  if (!(await writeFeat(`features ${v}`, (was) => { const base = copyFeats(v)(was), s = { ...base.s }; if (!s[id] || s[id][0] === 'none') s[id] = ['plan', String(t.note ?? '').slice(0, 160)]; return { ...base, s }; }))) return false;
  return upd('tasks', { verdict: 'want' }, 'id', t.id, `נכנס לגרסה ${v}`), true;
}
const linkIdea = (t, id) => writeFeat('features', (was) => ({ ...was, list: (was?.list ?? []).map((f) => ({ ...f, ideas: [...(f.ideas ?? []).filter((x) => x !== t.id), ...(f.id === id ? [t.id] : [])] })) })).then((ok) => ok && upd('tasks', { verdict: 'want' }, 'id', t.id, 'חובר לפיצ׳ר'));
const ideaFrom = (t) => [ORIGIN[t.origin], AREAS[t.area]].filter(Boolean).join(', ');
const ideaActs = (t, main) => { const at = ideaPlace(t); return `<div class="idea-acts">${at && at.s !== 'plan' ? '' : openVersions().filter((v) => v !== at?.v).map((v, i) => `<button class="${main && !i ? 'primary' : 'soft'}" data-to="${esc(v)}">לגרסה ${esc(v)}</button>`).join('')}${t.verdict === 'maybe' ? '' : '<button class="quiet" data-say="maybe">אחר כך</button>'}<button class="quiet" data-say="no">לא</button></div>`; };
R.ideas = () => {
  const all = ideas(), no = D.tasks.filter((t) => t.status === 'dropped' && !t.stage), list = (f) => (f ? all.filter(f) : no);
  if (!IDEA_TABS.some(([k]) => k === ideaTab)) ideaTab = all.some((t) => !t.verdict) ? 'new' : 'want';
  const shown = list(IDEA_TABS.find(([k]) => k === ideaTab)[2]), t = shown[ideaAt %= Math.max(1, shown.length)];
  const row = (x) => { const at = ideaPlace(x); return `<li><button data-one="${x.id}"><b>${esc(x.title)}</b>${at ? `<span class="idea-at">${ideaTab === 'want' ? '' : `<span class="mute small">${esc(at.v)}</span>`}${featPill(at.s)}</span>` : ''}</button></li>`; };
  const rows = (l) => `<ul class="idea-list panel">${l.map(row).join('')}</ul>`, by = (v) => shown.filter((x) => ideaPlace(x)?.v === v), free = shown.filter((x) => !ideaPlace(x));
  const one = t && `<article class="panel idea-one" data-id="${t.id}"><p class="mute small">${ideaAt + 1} מתוך ${shown.length}</p><h2>${esc(t.title)}</h2>${t.note ? `<p>${esc(t.note)}</p>` : ''}<p class="mute small">${esc(ideaFrom(t))}</p>${ideaActs(t, true)}
    <p class="idea-more"><button class="text-key" data-same>כבר קיים באפליקציה</button>${shown.length > 1 ? '<button class="text-key" data-skip>לדלג</button>' : ''}</p></article>`;
  const body = !shown.length ? `<div class="panel empty">${ideaTab === 'new' ? 'עברת על הכול.' : 'אין כאן כלום כרגע.'}</div>` : ideaTab === 'new' ? one : ideaTab === 'want' ? `${featVersions().reverse().filter((v) => by(v).length).map((v) => `<h2 class="idea-h">גרסה ${esc(v)}</h2>${rows(by(v))}`).join('')}${free.length ? `<h2 class="idea-h">עוד בלי גרסה (${free.length})</h2>${rows(free)}` : ''}` : rows(shown);
  return `<div class="seg wrap-seg" role="group" aria-label="אילו רעיונות להציג">${IDEA_TABS.map(([k, l, f]) => `<button data-idea="${k}" class="${ideaTab === k ? 'on' : ''}" aria-pressed="${ideaTab === k}">${l} (${list(f).length})</button>`).join('')}</div>
  ${body}
  <details class="section panel fold"><summary><span>רעיון חדש</span></summary><div class="form"><label>מה<input id="ni-t" maxlength="120"></label><label>הערה<input id="ni-n" maxlength="300"></label>
    <label>תחום<select id="ni-a"><option value="">בלי</option>${Object.entries(AREAS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
    <div><button class="primary" id="ni-go">להוסיף</button></div></div></details>`;
};
/** The keys of one idea, on its card or in its dialog. */
function wireIdea(box, t) {
  const on = (s, f) => box.querySelectorAll(s).forEach((b) => (b.onclick = async () => { box.querySelectorAll('button').forEach((x) => (x.disabled = true)); shutFeat(); await f(b); if (box.isConnected) box.querySelectorAll('button').forEach((x) => (x.disabled = false)); })), put = (row, ok) => upd('tasks', row, 'id', t.id, ok);
  on('[data-to]', (b) => placeIdea(t, b.dataset.to));
  on('[data-say]', (b) => (b.dataset.say === 'no' ? put({ status: 'dropped', verdict: null }, 'עבר ל״לא עושים״') : put({ verdict: b.dataset.say }, 'נשמר לאחר כך')));
  on('[data-back]', () => put({ status: 'idea' }, 'חזר לרעיונות'));
  on('[data-start]', () => put({ status: 'planned', version: latest() }, 'עבר ל״הבא בתור״ במשימות'));
  on('[data-up]', () => { const seen = ideas().filter((x) => x.verdict === t.verdict), all = ideas(), i = seen.findIndex((x) => x.id === t.id); if (i < 1) return toast('כבר ראשון'); const j = all.indexOf(seen[i - 1]); return put({ sort: j ? (all[j].sort + all[j - 1].sort) / 2 : all[0].sort - 1 }, 'עלה בסדר'); });
  const same = box.querySelector('[data-same]'); if (same) same.onclick = () => openFeat('כבר קיים באפליקציה', `<p>${esc(t.title)}</p><label>איזה פיצ׳ר זה?<select id="is-f">${Object.entries(FEAT_GROUPS).map(([g, l]) => `<optgroup label="${l}">${D.feats.list.filter((f) => f.g === g).map((f) => `<option value="${esc(f.id)}">${esc(f.n)}</option>`).join('')}</optgroup>`).join('')}</select></label>`, async (d) => { await linkIdea(t, d.querySelector('#is-f').value); return true; });
}
function openIdea(t) {
  const at = ideaPlace(t), gone = t.status === 'dropped';
  const d = openFeat(t.title, `${t.note ? `<p>${esc(t.note)}</p>` : ''}<p class="mute small">${esc(ideaFrom(t))}</p>${at ? `<p>${featPill(at.s)} מגרסה ${esc(at.v)}${at.f.n === t.title ? '' : `, בתור ״${esc(at.f.n)}״`}</p>` : ''}
    ${gone ? '<div class="idea-acts"><button class="soft" data-back>להחזיר לרעיונות</button></div>' : `${ideaActs(t)}<p class="idea-more"><button class="text-key" data-same>${at ? 'לחבר לפיצ׳ר אחר' : 'כבר קיים באפליקציה'}</button><button class="text-key" data-up>להעלות בסדר</button>${t.verdict === 'want' ? '<button class="text-key" data-start>להעביר למשימות</button>' : ''}</p>`}`, () => true);
  d.querySelector('[data-ok]').remove(); wireIdea(d, t); d.querySelector('[data-no]').focus();
}
W.ideas = () => {
  document.querySelectorAll('[data-idea]').forEach((b) => (b.onclick = () => { ideaTab = b.dataset.idea; ideaAt = 0; show('ideas'); }));
  document.querySelectorAll('[data-one]').forEach((b) => (b.onclick = () => openIdea(D.tasks.find((t) => t.id === Number(b.dataset.one)))));
  const card = $('.idea-one'); if (card) { wireIdea(card, D.tasks.find((t) => t.id === Number(card.dataset.id))); const skip = card.querySelector('[data-skip]'); if (skip) skip.onclick = () => { ideaAt++; show('ideas'); }; }
  $('#ni-go').onclick = async () => {
    const title = $('#ni-t').value.trim(); if (!title) return toast('צריך לכתוב מה');
    const { error } = await sb.from('tasks').insert({ title, note: $('#ni-n').value.trim() || null, status: 'idea', area: $('#ni-a').value || null, origin: 'alon', verdict: 'want', sort: Math.max(0, ...ideas().map((t) => t.sort)) + 1 });
    if (error) return toast('לא נוסף: ' + error.message); ideaTab = 'want'; await load(); show('ideas'); toast('נוסף');
  };
};

// ---------- Apple's reviewer: came in or not, and what was tried ----------
const at = (d) => (d ? new Date(d).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const reviewLine = () => (D.reviewers.length ? `נכנס ${ago(D.reviewers[0].code_at)}. נראה לאחרונה ${ago(D.reviewers[0].last_seen)}.` : 'עוד לא נכנס עם קוד הבודק.');
const TRIED = [['planned', 'תכנן אימון'], ['joined', 'ביקש להצטרף לאימון'], ['kudos', 'פרגן'], ['comments', 'הגיב'], ['reports', 'דיווח'], ['blocked', 'חסם']];
R.review = () => {
  const l = D.reviewers, line = (ok, t, x) => `<li class="${ok ? 'd' : ''}">${t}<span class="mute small">${x}</span></li>`;
  return `${l.length ? `<div class="grid g2">${l.map((p, i) => `<article class="panel"><div class="row spread"><h2 class="flat-h">${l.length > 1 ? `בודק ${l.length - i}` : 'הבודק'}${p.name ? `: ${esc(p.name)}` : ''}</h2><span class="pill p-ok">נכנס</span></div>
    <p class="mute small">נראה לאחרונה: ${ago(p.last_seen)}</p><ul class="tried">
    ${line(true, 'נרשם', at(p.signed_up))}${line(true, 'הכניס את קוד הבודק', at(p.code_at))}
    ${TRIED.map(([k, t]) => line(Number(p[k]) > 0, t, Number(p[k]) === 1 ? 'פעם אחת' : Number(p[k]) ? `${fmt(Number(p[k]))} פעמים` : 'עוד לא')).join('')}
    ${line(!!p.leaving, 'ביקש למחוק את החשבון', p.leaving ? 'כן' : 'עוד לא')}</ul></article>`).join('')}</div>` : '<div class="panel empty">הבודק של Apple עוד לא נכנס עם הקוד. ברגע שייכנס, הוא יופיע כאן.</div>'}
  <p class="mute small section">רואים רק זמנים וכמויות, בלי תוכן ובלי כתובת מייל. הבודק לא נספר במשתמשים ולא רואה אנשים אמיתיים. ${D.codeUntil ? `הקוד פתוח עד ${day(D.codeUntil)}. ` : ''}בודק שנרשם בלי הקוד נכנס מיד, ומופיע ב״אנשים״ כמו כל אדם אחר. אפשר לסמן אותו שם ״לא לספור״.</p>`;
};

// ---------- people: who is in, who waits, and who was closed out ----------
const nameOf = (id) => { const p = D.profiles.find((x) => x.id === id); return p ? full(p) : 'חשבון הבדיקה של Apple'; };
/** With the family name, so two people with one first name are told apart. Only in the list of people and in reports. */
const full = (p) => [p.name, p.last_name].filter(Boolean).join(' ') || 'בלי שם';
const STATE = { approved: ['p-ok', 'בפנים'], pending: ['p-wait', 'מחכה'], blocked: ['p-bad', 'חסום'], rejected: ['p-bad', 'נדחה'] };
const PERSON = { help: ['p-org', 'צריך עזרה'], quiet: ['f-mid', 'שקט'], fresh: ['p-plan', 'חדש'], ok: ['p-ok', 'תקין'], bye: ['p-mute', 'עוזב'] };
const daysSince = (d) => Math.max(0, Math.round((new Date(today()) - new Date(new Date(d).toLocaleDateString('sv-SE'))) / 864e5)), inDays = (n) => (n === 0 ? 'היום' : n === 1 ? 'אתמול' : `לפני ${n} ימים`);
/** One state for each person, the reason in words, and what to do. Only from what the server already gives here: when they joined, the state of Garmin, the last run that arrived, and reports. Use of the app itself is anonymous, so "quiet" speaks about runs and not about opening the app. */
function personState(p) {
  const x = D.sources.find((y) => y.id === p.id), bye = D.leaving.find((y) => y.id === p.id), about = openReports().filter((r) => r.about === p.id).length, wrote = openReports().filter((r) => !r.about && r.reporter === p.id).length, todo = x ? fix(x) : '', sleepy = x && health(x)[1] === 'שקט יותר משבועיים', joined = daysSince(p.created_at), run = x?.last_run ? daysSince(x.last_run) : null;
  if (bye) return { k: 'bye', why: `החשבון יימחק ${bye.leave_after ? `ב-${day(bye.leave_after)}` : 'בקרוב'}`, todo: 'הבקשה הגיעה מתוך האפליקציה, והמחיקה קורית לבד.' };
  if (about) return { k: 'help', why: about === 1 ? 'דיווח פתוח על החשבון הזה' : `${about} דיווחים פתוחים על החשבון הזה`, todo: 'לקרוא ולהחליט תוך יממה.', key: 'לפתוח את הדיווחים', to: 'reports' };
  if (todo && !sleepy) return { k: 'help', why: health(x)[1].startsWith('Garmin') ? health(x)[1] : `Garmin: ${health(x)[1]}`, todo, key: 'לפרטי החיבור', to: 'sources' };
  if (wrote) return { k: 'help', why: 'משוב שמחכה לך', todo: 'לקרוא ולענות.', key: 'לפתוח את המשוב', to: 'reports' };
  if (run !== null && run <= 14) return { k: 'ok', why: `ריצה אחרונה ${inDays(run)}` };
  if (run === null && joined <= 14) return { k: 'fresh', why: `הצטרפות ${inDays(joined)}, עוד בלי ריצה` };
  return { k: 'quiet', why: run === null ? `שום ריצה לא הגיעה מאז ההצטרפות, ${inDays(joined)}` : `הריצה האחרונה הגיעה ${inDays(run)}`, todo: todo || 'לשאול אם היו ריצות, ואם השעון או Apple Health מחוברים לאפליקציה.' };
}
let personShow = 'all';
R.people = () => {
  const all = people(), wait = pending(), out = all.filter((p) => ['rejected', 'blocked'].includes(p.status)), later = D.profiles.filter((p) => D.later.includes(p.id)), order = Object.keys(PERSON);
  const list = all.filter((p) => p.status === 'approved').map((p) => ({ p, ...personState(p) })).sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k) || String(b.p.created_at).localeCompare(String(a.p.created_at))), n = (k) => list.filter((x) => x.k === k).length;
  if (personShow !== 'all' && !n(personShow)) personShow = 'all';
  const shown = list.filter((x) => personShow === 'all' || x.k === personShow), line = (p, pill, why) => `<li><button data-who="${esc(p.id)}"><b>${esc(full(p))}</b><span class="mute">${esc(why)}</span>${pill}</button></li>`, pillOf = (k) => `<span class="pill ${PERSON[k][0]}">${PERSON[k][1]}</span>`;
  const head = !list.length ? '' : `${say(list.length, 'אדם אחד באפליקציה', 'אנשים באפליקציה')}. ${n('help') ? say(n('help'), 'אחד צריך עזרה', 'צריכים עזרה') : 'אף אחד לא צריך עזרה'}${n('quiet') ? `, ${say(n('quiet'), 'אחד שקט', 'שקטים')}` : ''}.`;
  const rest = (t, l) => (l.length ? `<details class="section panel fold"><summary><span>${t} (${l.length})</span></summary><ul class="folk">${l.map((p) => line(p, `<span class="pill ${STATE[p.status][0]}">${STATE[p.status][1]}</span>`, `הצטרפות ${day(p.created_at)}`)).join('')}</ul></details>` : '');
  return `
  ${wait.length ? `<div class="panel"><h2 class="due">מחכים לאישור שלך</h2><div class="wide"><table><tbody>${wait.map((p) => `<tr data-p="${p.id}"><td><b>${esc(full(p))}</b></td><td class="mute">נרשם ${ago(p.created_at)}</td><td class="n"><button class="primary js-yes">לאשר</button> <button class="quiet js-later">לא לספור</button> <button class="quiet js-no">לדחות</button></td></tr>`).join('')}</tbody></table></div></div>` : ''}
  ${list.length ? `<p class="folk-say ${wait.length ? 'section' : ''}">${head}</p>
  <div class="seg wrap-seg" role="group" aria-label="אילו אנשים להציג">${[['all', 'כולם', list.length], ...order.map((k) => [k, PERSON[k][1], n(k)])].filter((x) => x[2]).map(([k, l, c]) => `<button data-folk="${k}" class="${personShow === k ? 'on' : ''}" aria-pressed="${personShow === k}">${l} (${c})</button>`).join('')}</div>
  <ul class="folk panel">${shown.map((x) => line(x.p, pillOf(x.k), x.why)).join('')}</ul>
  <p class="mute small">״שקט״: יותר משבועיים בלי ריצה שהגיעה לשרת. כניסות לאפליקציה הן אנונימיות, ולכן לא רואים אותן כאן.</p>` : '<div class="panel empty">עוד אין משתמשים. מי שנרשם נכנס מיד, וכאן תופיע שורה לכל אדם.</div>'}
  ${rest('חסומים ונדחים', out)}${rest('לא נספרים', later)}`;
};
/** Closing someone out: they cannot use the app, and friends stop seeing them. Asked first, and can be undone. */
const askBlock = (id) => confirm(`לחסום את ${nameOf(id)}?\n\nהחשבון ייסגר באפליקציה, והחברים לא יראו אותו. אפשר לבטל את החסימה אחר כך.`);
/** The keys that change an account. Used in the list of those who wait, and in the card of one person. */
function wirePerson(box, id) {
  const on = (c, f) => { const b = box.querySelector(c); if (b) b.onclick = f; }, st = (row, ok) => { shutFeat(); return upd('profiles', row, 'id', id, ok); };
  const aside = async (q, ok) => { const { error } = await q; if (error) return toast('לא נשמר: ' + error.message); shutFeat(); await load(); show('people'); toast(ok); };
  on('.js-yes', () => st({ status: 'approved', approved_at: new Date().toISOString() }, 'אושר'));
  on('.js-no', () => confirm(`לדחות את ${nameOf(id)}?`) && st({ status: 'rejected' }, 'נדחה'));
  on('.js-block', () => askBlock(id) && st({ status: 'blocked' }, 'נחסם'));
  on('.js-later', () => aside(sb.from('owner_later').insert({ who: id }), 'לא ייספר'));
  on('.js-again', () => aside(sb.from('owner_later').delete().eq('who', id), 'חזר לספירה'));
}
/** The card of one person: the state, what to do about it, and the facts. What friends see (plans, friends, comments) is never here. */
function openPerson(id) {
  const p = D.profiles.find((y) => y.id === id); if (!p) return;
  const x = D.sources.find((y) => y.id === id), aside = D.later.includes(id), inApp = p.status === 'approved', s = inApp && !aside ? personState(p) : null, by = D.invites.find((i) => i.used_by === id), n = D.reports.filter((r) => r.about === id).length, runs = Number(x?.runs_garmin ?? 0) + Number(x?.runs_strava ?? 0);
  const facts = [['הצטרפות', day(p.created_at)], by && ['הזמנה של', nameOf(by.inviter)], ['Garmin', x ? health(x)[1] : 'לא מחובר'], x?.strava_since && ['Strava', 'מחובר'], ['ריצות בשרת', runs ? fmt(runs) : 'עוד אין'], x?.last_run && ['ריצה אחרונה', day(x.last_run)], aiOf(id).asks && ['AI החודש', `${say(aiOf(id, thisMonth()).asks, 'בקשה אחת', 'בקשות')}, ${usd(aiOf(id, thisMonth()).usd)}`], n && ['דיווחים על החשבון', `${n}`]].filter(Boolean);
  const d = openFeat(full(p), `${s ? `<div class="who-now"><p><span class="pill ${PERSON[s.k][0]}">${PERSON[s.k][1]}</span> ${esc(s.why)}</p>${s.todo ? `<p>${esc(s.todo)}</p>` : ''}${s.to ? `<p><button class="primary" data-to-page="${s.to}">${s.key}</button></p>` : ''}</div>` : `<p><span class="pill ${aside ? 'p-mute' : STATE[p.status][0]}">${aside ? 'לא נספר' : STATE[p.status][1]}</span></p>`}
    <dl class="facts">${facts.map(([l, v]) => `<div><dt>${l}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    ${aside ? '<div class="who-acts"><button class="soft js-again">להחזיר לספירה</button></div>' : !inApp ? '<div class="who-acts"><button class="soft js-yes">להחזיר לאפליקציה</button></div>' : `<details class="fold"><summary><span>שינויים בחשבון</span></summary><div class="who-acts"><div><button class="quiet js-later">לא לספור</button><span class="mute small">לחשבון ניסיון שלך. נשאר באפליקציה, ויורד מהרשימה ומכל המספרים.</span></div><div><button class="danger js-block">לחסום</button><span class="mute small">החשבון נסגר, והחברים לא רואים אותו. אפשר לבטל.</span></div></div></details>`}`, () => true);
  d.querySelector('[data-ok]').remove(); wirePerson(d, id); d.querySelector('[data-no]').focus();
  const go = d.querySelector('[data-to-page]'); if (go) go.onclick = () => { shutFeat(); show(go.dataset.toPage); scrollTo(0, 0); };
}
W.people = () => {
  document.querySelectorAll('[data-p]').forEach((tr) => wirePerson(tr, tr.dataset.p));
  document.querySelectorAll('[data-who]').forEach((b) => (b.onclick = () => openPerson(b.dataset.who)));
  document.querySelectorAll('[data-folk]').forEach((b) => (b.onclick = () => { personShow = b.dataset.folk; show('people'); }));
};

// ---------- reports: on whom, by whom, what was written, and what to do ----------
R.reports = () => {
  const open = openReports(), done = D.reports.filter((x) => x.handled), about = open.filter((x) => x.about), words = open.filter((x) => !x.about), who = (id) => (id ? nameOf(id) : 'חשבון שנמחק');
  const card = (x) => { const p = D.profiles.find((y) => y.id === x.about), n = D.reports.filter((y) => y.about === x.about).length, shut = p && ['blocked', 'rejected'].includes(p.status);
    return `<article class="panel rep" data-r="${x.id}"><div class="row spread"><h2 class="flat-h">על ${esc(nameOf(x.about))}</h2><span class="mute">${ago(x.created_at)}</span></div>
      <p class="said">${esc(x.text || 'בלי הסבר')}</p><p class="mute">דיווח: ${esc(who(x.reporter))}. ${n > 1 ? `סך הכול ${n} דיווחים על האדם הזה` : 'דיווח ראשון על האדם הזה'}${p ? `, באפליקציה מ-${day(p.created_at)}` : ''}.</p>
      <div class="row"><button class="primary js-done">טופל</button>${p && !p.is_owner ? (shut ? '<span class="pill p-bad">כבר חסום</span>' : `<button class="danger js-shut">לחסום את ${esc(p.name || 'האדם')}</button>`) : ''}</div></article>`; };
  return `<h2>דיווחים על אנשים (${about.length})</h2><div class="grid">${about.map(card).join('') || '<div class="panel empty">אין דיווחים פתוחים</div>'}</div>
  <div class="section"><h2>משוב (${words.length})</h2><div class="grid">${words.map((x) => `<article class="panel rep" data-r="${x.id}"><p class="said">${esc(x.text)}</p><div class="row spread"><span class="mute">${esc(who(x.reporter))}, ${ago(x.created_at)}</span><button class="soft js-done">טופל</button></div></article>`).join('') || '<div class="panel empty">אין משוב חדש</div>'}</div></div>
  ${done.length ? `<details class="section panel fold"><summary><span>טופלו (${done.length})</span></summary><div class="wide"><table><tbody>${done.map((x) => `<tr data-r="${x.id}"><td>${x.about ? `על ${esc(nameOf(x.about))}` : 'משוב'}</td><td>${esc(cut(x.text, 120))}</td><td class="mute">${day(x.created_at)}</td><td class="n"><button class="quiet js-open">לפתוח שוב</button></td></tr>`).join('')}</tbody></table></div></details>` : ''}
  <p class="mute small section">התחייבנו בתנאי השימוש לבדוק כל דיווח תוך יממה, וגם Apple מצפה לזה. כשמגיע דיווח על אדם, האייפון שבו נכנסת לאפליקציה למשתמשים מצלצל.</p>`;
};
W.reports = () => document.querySelectorAll('[data-r]').forEach((el) => {
  const id = el.dataset.r, on = (c, f) => { const b = el.querySelector(c); if (b) b.onclick = f; }, x = D.reports.find((y) => y.id === id);
  on('.js-done', () => upd('reports', { handled: true }, 'id', id, 'סומן כטופל'));
  on('.js-open', () => upd('reports', { handled: false }, 'id', id, 'נפתח שוב'));
  on('.js-shut', async () => { if (!askBlock(x.about)) return; const { error } = await sb.from('profiles').update({ status: 'blocked' }).eq('id', x.about); if (error) return toast('לא נחסם: ' + error.message); await upd('reports', { handled: true }, 'id', id, 'נחסם, והדיווח סומן כטופל'); });
});

// ---------- costs ----------
const perMonth = (c) => (Number(c.amount) * (c.currency === 'USD' ? USD : 1)) / (c.period === 'yearly' ? 12 : c.period === 'once' ? Infinity : 1) || 0;
/** The same monthly cost divided by the number of people. Claude is what it costs to build, so it is also shown without it. */
const perUser = (paid, planned, sum) => {
  const now = people().filter((p) => p.status === 'approved').length, run = paid.filter((c) => c.category !== 'ai'), rows = [...new Set([now, 10, 20, 40, 100, 1000])].sort((a, b) => a - b), one = (l, n) => (n ? `₪${fmt(sum(l) / n, 2)}` : '—');
  return `<div class="section panel"><h2>עלות לכל משתמש, בחודש</h2><div class="wide"><table><thead><tr><th>משתמשים מאושרים</th><th class="n">כל מה שמשולם היום</th><th class="n">בלי Claude</th><th class="n">אחרי המתוכנן</th></tr></thead><tbody>
  ${rows.map((n) => `<tr class="${n === now ? 'here' : ''}"><td>${fmt(n)}${n === now ? ' <span class="pill p-ok">היום</span>' : ''}</td><td class="n">${one(paid, n)}</td><td class="n">${one(run, n)}</td><td class="n">${one([...paid, ...planned], n)}</td></tr>`).join('')}
  </tbody></table></div><p class="mute small" style="margin-top:8px">העלות מחולקת במספר המשתמשים, בלעדיך. ״בלי Claude״ הוא מה שעולה להחזיק את האפליקציה באוויר. החישוב מניח שהסכומים לא משתנים, אבל כשיש הרבה משתמשים ייתכן שהשרת יצטרך תוכנית בתשלום.</p></div>`;
};
// ---------- the AI: what each person used (052). Counts and money, never what was sent ----------
const AI_CREDIT = 100; // dollars of API credit that the Max plan gives each month
const usd = (x) => (!x ? '$0' : x < 0.01 ? 'פחות מסנט' : `$${x.toFixed(2)}`);
const thisMonth = () => `${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }).slice(0, 7)}-01`;
const monthName = (m, long) => new Date(`${m}T12:00:00`).toLocaleDateString('he-IL', long ? { month: 'long', year: 'numeric' } : { month: 'short' });
const aiSum = (l) => l.reduce((a, x) => ({ asks: a.asks + x.asks, usd: a.usd + Number(x.usd) }), { asks: 0, usd: 0 });
const aiOf = (id, month) => aiSum((D.ai?.people ?? []).filter((x) => x.who === id && (!month || x.month === month)));
/** Every month from the first one with use until now, a quiet month as nothing: at most a year. */
function aiMonths() {
  const out = [], now = thisMonth(); let m = D.ai.months[0]?.month ?? now;
  while (m <= now) { out.push({ month: m, ...aiSum(D.ai.months.filter((x) => x.month === m)) }); const [y, n] = m.split('-').map(Number); m = `${n === 12 ? y + 1 : y}-${String((n % 12) + 1).padStart(2, '0')}-01`; }
  return out.slice(-12);
}
function aiPanel() {
  const head = '<div class="section panel"><h2>שימוש ב-AI</h2>';
  if (!D.ai) return `${head}<p class="calm">הספירה תתחיל אחרי עדכון השרת.</p></div>`;
  if (!D.ai.months.length) return `${head}<p class="calm">עוד לא היה שימוש.</p></div>`;
  const list = aiMonths(), cur = list.at(-1), part = (cur.usd / AI_CREDIT) * 100;
  const rows = [...new Set(D.ai.people.map((x) => x.who))].map((id) => ({ id, now: aiOf(id, cur.month), all: aiOf(id) })).sort((a, b) => b.now.usd - a.now.usd || b.all.usd - a.all.usd);
  const gone = cur.usd - aiSum(D.ai.people.filter((x) => x.month === cur.month)).usd;
  return `${head}<p class="big-line">החודש ניצלנו ${usd(cur.usd)} מתוך $${AI_CREDIT}</p>
    <div class="meter-row"><div class="meter"><i style="width:${Math.min(100, part)}%"></i></div><b class="num">${!part ? '0%' : part < 1 ? 'פחות מ-1%' : `${Math.round(part)}%`}</b></div>
    <p class="mute" style="margin-top:8px">${say(cur.asks, 'בקשה אחת', 'בקשות')} החודש</p>
    ${list.length > 1 ? `<h3 style="margin-top:18px">בקשות לפי חודש</h3>${figure({ x: list.map((m) => ({ t: monthName(m.month), tip: monthName(m.month, true) })), s: [{ l: 'בקשות', c: 1, v: list.map((m) => m.asks) }], unit: 'בקשות', open: true, tipOf: (i) => `${say(list[i].asks, 'בקשה אחת', 'בקשות')}, ${usd(list[i].usd)}|${monthName(list[i].month, true)}` })}` : ''}
    <div class="wide" style="margin-top:14px"><table><thead><tr><th>משתמש</th><th class="n">בקשות החודש</th><th class="n">עלות החודש</th><th class="n">עלות בסך הכול</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td><b>${esc(nameOf(r.id))}</b></td><td class="n">${fmt(r.now.asks)}</td><td class="n">${usd(r.now.usd)}</td><td class="n">${usd(r.all.usd)}</td></tr>`).join('')}
    </tbody></table></div><p class="mute small" style="margin-top:8px">העלות מחושבת לפי המחירון של Anthropic.${gone > 0.000001 ? ' הסכום החודשי כולל גם חשבונות שנמחקו, בלי שמות.' : ''}</p></div>`;
}

R.costs = () => {
  const paid = D.costs.filter((c) => c.status === 'paid'), planned = D.costs.filter((c) => c.status === 'planned'), sum = (l) => l.reduce((a, c) => a + perMonth(c), 0);
  return `
  ${aiPanel()}
  <div class="section grid g4">${kpi('משולם היום, בחודש', `₪${fmt(sum(paid))}`)}${kpi('מתוכנן, בחודש', `₪${fmt(sum(planned))}`)}${kpi('אחרי המתוכנן', `₪${fmt(sum(paid) + sum(planned))}`)}${kpi('בשנה, אחרי המתוכנן', `₪${fmt((sum(paid) + sum(planned)) * 12)}`)}</div>
  <div class="section panel"><div class="wide"><table><thead><tr><th>מה</th><th>למה</th><th class="n">סכום</th><th class="n">בחודש</th><th>מצב</th></tr></thead><tbody>
  ${D.costs.map((c) => `<tr data-c="${c.id}"><td><b>${esc(c.item)}</b></td><td class="mute">${esc(c.note ?? '')}</td><td class="n">${c.currency === 'USD' ? '$' : '₪'}${fmt(Number(c.amount))} / ${c.period === 'yearly' ? 'שנה' : c.period === 'once' ? 'פעם אחת' : 'חודש'}</td><td class="n">₪${fmt(perMonth(c))}</td>
  <td><select class="js-cs" aria-label="מצב">${[['paid', 'משולם'], ['planned', 'מתוכנן'], ['free', 'חינם']].map(([k, l]) => `<option value="${k}" ${c.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('')}
  </tbody></table></div><p class="mute small" style="margin-top:8px">דולר מחושב לפי ${USD} ש״ח, רק לסיכום.</p></div>
  ${perUser(paid, planned, sum)}
  <div class="section panel"><h2>עלות חדשה</h2><div class="form"><div class="row">
    <label>מה<input id="nc-i"></label><label>סכום<input id="nc-a" type="number" min="0" step="0.01" style="width:110px"></label>
    <label>מטבע<select id="nc-c"><option>ILS</option><option>USD</option></select></label>
    <label>כל כמה<select id="nc-p"><option value="monthly">חודש</option><option value="yearly">שנה</option><option value="once">פעם אחת</option></select></label>
    <label>מצב<select id="nc-s"><option value="planned">מתוכנן</option><option value="paid">משולם</option><option value="free">חינם</option></select></label></div>
    <label>למה<input id="nc-n"></label><div><button class="primary" id="nc-go">להוסיף</button></div></div></div>`;
};
W.costs = () => {
  document.querySelectorAll('[data-c]').forEach((tr) => (tr.querySelector('.js-cs').onchange = (e) => upd('project_costs', { status: e.target.value }, 'id', Number(tr.dataset.c), 'עודכן')));
  $('#nc-go').onclick = async () => {
    const item = $('#nc-i').value.trim(), amount = Number($('#nc-a').value); if (!item || !(amount >= 0)) return toast('צריך שם וסכום');
    const { error } = await sb.from('project_costs').insert({ item, amount, currency: $('#nc-c').value, period: $('#nc-p').value, status: $('#nc-s').value, category: 'other', note: $('#nc-n').value || null, since: $('#nc-s').value === 'paid' ? today() : null });
    if (error) return toast('לא נוסף: ' + error.message); await load(); show('costs'); toast('נוסף');
  };
};

// ---------- crashes ----------
R.crashes = () => {
  const list = D.crashes.filter((c) => pick === 'all' || c.app_version === pick), vs = [...new Set(D.crashes.map((c) => c.app_version ?? '?'))].sort((a, b) => vkey(b).localeCompare(vkey(a)));
  return `
  <div class="panel"><h2>לפי גרסה</h2>${vs.length ? `<div class="wide"><table><thead><tr><th>גרסה</th><th class="n">קריסות</th><th class="n">ימי שימוש</th><th class="n">ל-100 ימי שימוש</th></tr></thead><tbody>
  ${vs.map((v) => { const s = stats(v); return `<tr><td>${esc(v)}</td><td class="n">${s.crashes}</td><td class="n">${s.opened}</td><td class="n">${fmt(s.crashRate, 1)}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty">אין קריסות. נשלחות רק ממי שהדליק ״שליחת דוחות קריסה״.</div>'}</div>
  <div class="section panel"><h2>האחרונות</h2>${list.length ? `<div class="wide"><table><thead><tr><th>מתי</th><th>גרסה</th><th>מסך</th><th>שגיאה</th><th>מערכת</th></tr></thead><tbody>
  ${list.slice(0, 100).map((c) => `<tr><td class="mute small">${day(c.created_at)}</td><td>${esc(c.app_version)}</td><td>${esc(c.screen)}</td><td>${esc(c.message)}</td><td class="mute small">${esc(c.os)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין</div>'}</div>`;
};

sb.auth.onAuthStateChange((e) => { if (e === 'SIGNED_IN' && $('#app').hidden) start(); });
start();
