// Strive management app. Separate from the Strive app: it only reads what Strive and the server collect,
// and writes only to the management tables (versions, tasks, costs) and to approvals.
// Every table answers only to the owner's signed-in account, by the row rules on the server.
'use strict';
if (window.top !== window.self) { document.documentElement.innerHTML = ''; throw new Error('not inside another page'); }
const sb = supabase.createClient(STRIVE.url, STRIVE.key, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'pkce' } });
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const USD = 3.2; // rough rate, totals only
const VIEWS = {
  overview: ['סקירה', 'מה מחכה לך, ומה קורה עכשיו'], progress: ['סטטוס התקדמות', 'איפה אנחנו, מה חסר, ומה הצעד הבא'], tasks: ['משימות', 'מה עושים עכשיו, ומה אחר כך'], ideas: ['רעיונות', 'מה אפשר להוסיף, מה אתה רוצה ומה אני מציע'], versions: ['גרסאות', 'מה שינינו, מה רצינו ללמוד ומה למדנו'],
  people: ['אישורים ודיווחים', 'מי מחכה לך, וכמה חוזרים'], review: ['בודק Apple', 'האם נכנס, ומה כבר ניסה'], invites: ['עץ הזמנות', 'מי הזמין את מי, ומה עוד פתוח'], leaving: ['עוזבים', 'חשבונות שביקשו מחיקה, ומתי הם נמחקים'],
  pilot: ['פעילות', 'מה קורה בין החברים, שבוע אחרי שבוע'], sources: ['חיבורים', 'מה מחובר, מה הגיע ומתי'], crashes: ['תקלות', 'קריסות אנונימיות לפי גרסה'], costs: ['עלויות', 'כמה זה עולה בחודש, וכמה לכל משתמש'], docs: ['מסמכים', 'קבצים פרטיים. נשמרים בשרת ונפתחים רק לך'],
};
/** The side menu has eight areas. Two of them have parts, picked at the top of the page. */
const AREA = { people: ['people', 'review', 'invites', 'leaving'], system: ['sources', 'crashes', 'costs', 'docs'] };
const areaOf = (v) => Object.keys(AREA).find((a) => AREA[a].includes(v)) ?? v;
const BY_VERSION = ['overview', 'versions', 'crashes'];
const STATUS = [['idea', 'רעיון'], ['planned', 'מתוכנן'], ['doing', 'בעבודה'], ['waiting', 'מחכה'], ['done', 'יצא']];
const AREAS = { garmin: 'Garmin', apple: 'Apple', social: 'חברתי', data: 'נתונים', store: 'חנות', design: 'עיצוב', money: 'כסף' };
const EVENTS = { opened: 'ימי שימוש', planned_run: 'ריצות שתוכננו', asked_to_join: 'בקשות הצטרפות', joined: 'הצטרפויות', ran_together: 'ריצות ביחד', invited: 'הזמנות', connected_calendar: 'חיבורי יומן', imported_history: 'ייבוא היסטוריה', signed_in: 'כניסות לחשבון' };
let D = { versions: [], tasks: [], events: [], profiles: [], costs: [], crashes: [], reports: [], garmin: 0, sources: [], invites: [], leaving: [], weeks: [], anon: [], reviewers: [], codeUntil: null, later: [], docs: [], strava: null }, view = 'overview', pick = 'all', board = 'now', me = null;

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
  if (error || !p?.is_owner) { const mail = data.session.user.email ?? ''; await sb.auth.signOut(); return gate(`נכנסת עם ${mail}, והוא לא הבעלים של Strive. צריך להיכנס עם חשבון Google של בעל הפרויקט.`); }
  me = data.session.user; $('#gate').hidden = true;
  if (!(await locked())) return;
  await enter();
}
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
const EMPTY = () => ({ versions: [], tasks: [], events: [], profiles: [], costs: [], crashes: [], reports: [], garmin: 0, sources: [], invites: [], leaving: [], weeks: [], anon: [], reviewers: [], codeUntil: null, later: [], docs: [], strava: null });
function wipe() { D = EMPTY(); $('#app').hidden = true; $('#view').innerHTML = ''; $('#track').innerHTML = ''; $('#who').textContent = ''; dropFiles(); }
function gate(msg) { isOpen = false; me = null; wipe(); $('#gate').hidden = false; $('#gate-msg').textContent = msg; }
$('#signin').onclick = async () => {
  sessionStorage.setItem('strive.fresh', '1');
  $('#gate-msg').textContent = 'פותח את Google…';
  const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
  if (error) $('#gate-msg').textContent = 'הכניסה לא נפתחה. אפשר לנסות שוב.';
};
$('#signout').onclick = async () => { await sb.auth.signOut(); store.set('strive.view', ''); gate(''); };
$('#refresh').onclick = async () => { await load(); show(view); toast('עודכן'); };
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
    all(sb.from('profiles').select('id, name, status, created_at, approved_at, usage_ok, crash_ok, is_owner')),
    all(sb.from('project_costs').select('*').order('id')),
    all(sb.from('crash_reports').select('id, created_at, app_version, os, screen, message').order('created_at', { ascending: false }).limit(500)),
    all(sb.from('reports').select('id, text, handled, created_at').order('created_at', { ascending: false })),
    sb.from('usage_events').select('id', { count: 'exact', head: true }).eq('event', 'connected_garmin').then((r) => r.count ?? 0),
  ]);
  // The owner-only views: each is a function on the server that answers only to the owner.
  const [sources, invites, leaving, weeks, anon, reviewers, code, later, docs] = await Promise.all([all(sb.rpc('owner_sources')), all(sb.rpc('owner_invites')), all(sb.rpc('owner_leaving')), all(sb.rpc('owner_activity', { weeks: 8 })), all(sb.rpc('owner_anon_weeks', { weeks: 12 })), all(sb.rpc('owner_reviewers')), all(sb.rpc('owner_review_code')), all(sb.from('owner_later').select('who')), all(sb.from('owner_docs').select('id, sort, title, note, link, size, updated_at').order('sort'))]);
  weeks.sort((a, b) => String(a.week).localeCompare(String(b.week))); // oldest first
  D = { versions, tasks, events, profiles, costs, crashes, reports, garmin, sources, invites, leaving, weeks, anon, reviewers, codeUntil: code[0]?.open_until ?? null, later: later.map((x) => x.who), docs, strava: D.strava };
  realOnly();
  const wait = pending().length; $('#wait-badge').hidden = !wait; $('#wait-badge').textContent = wait;
  $('#stale').hidden = !failed; $('#stale').textContent = failed ? 'חלק מהנתונים לא נטענו. אפשר ללחוץ על רענון.' : '';
  $('#read-at').textContent = `עודכן ${new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
  if (pick !== 'all' && !versions.some((v) => v.version === pick)) pick = 'all';
}

// ---------- live: only real people are counted ----------
/** Everyone who signed up, without the owner. The trial accounts were deleted from the server on 22.12.2026. */
const people = () => D.profiles.filter((p) => !p.is_owner);
/** Waiting for an answer now, without the ones the owner put aside for later. */
const pending = () => D.profiles.filter((p) => p.status === 'pending' && !D.later.includes(p.id));
/** Our own trial builds (versions marked as a test) never enter a number. */
function realOnly() {
  const tests = new Set(D.versions.filter((v) => v.stage === 'test').map((v) => v.version)), ids = new Set(people().map((p) => p.id)), ok = (v) => !tests.has(v);
  D.events = D.events.filter((e) => ok(e.app_version)); D.crashes = D.crashes.filter((c) => ok(c.app_version));
  D.sources = D.sources.filter((x) => ids.has(x.id)); D.garmin = D.sources.filter((x) => x.garmin_since).length;
  if (!ids.size) { D.weeks = []; D.anon = []; }
}
const zeroNote = () => (people().length ? '' : '<p class="quiet-note">עוד לא נכנסו משתמשים. המספרים יעלו לבד כשמישהו יירשם דרך קישור הזמנה.</p>');

// ---------- numbers by version ----------
function stats(v) {
  const ev = D.events.filter((e) => v === 'all' || e.app_version === v), installs = new Set(ev.map((e) => e.install_id).filter(Boolean));
  const n = {}; for (const k of Object.keys(EVENTS)) n[k] = 0; for (const e of ev) if (e.event in n) n[e.event]++;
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
    .concat(sorted().map((v) => `<button class="node ${v.stage === 'store' ? 'store' : ''} ${pick === v.version ? 'on' : ''}" data-v="${esc(v.version)}" aria-pressed="${pick === v.version}"><span class="dot"></span><span class="v">${esc(v.version)}</span><span class="d">${v.stage === 'store' && !v.released ? 'בדרך לחנות' : `${v.stage === 'store' ? 'חנות' : 'בדיקה'} · ${day(v.released)}`}</span></button>`));
  $('#track').innerHTML = nodes.join('');
  $('#track').querySelectorAll('.node').forEach((b) => (b.onclick = () => { pick = b.dataset.v; show(view); }));
}

function show(v) {
  view = VIEWS[v] ? v : 'overview'; const area = areaOf(view), parts = AREA[area] ?? [];
  document.querySelectorAll('.nav').forEach((b) => { const on = b.dataset.area === area; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#title').textContent = VIEWS[view][0]; $('#sub').textContent = VIEWS[view][1] + (pick === 'all' || !BY_VERSION.includes(view) ? '' : `, גרסה ${pick}`);
  $('#parts').hidden = !parts.length; $('#parts').innerHTML = parts.map((p) => `<button class="part ${p === view ? 'on' : ''}" data-part="${p}" aria-pressed="${p === view}">${VIEWS[p][0]}${p === 'leaving' && D.leaving.length ? ` (${D.leaving.length})` : ''}</button>`).join('');
  document.querySelectorAll('.part').forEach((b) => (b.onclick = () => show(b.dataset.part)));
  $('#track-box').hidden = !BY_VERSION.includes(view); track(); $('#view').innerHTML = R[view](); (W[view] ?? (() => {}))();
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
/** Everything that waits for the owner, each line leading to where it is done. */
function waiting() {
  const out = [], add = (n, text, to) => { if (n) out.push([n, text, to]); };
  add(pending().length, 'מחכים שתאשר אותם', 'people');
  add(D.reports.filter((x) => !x.handled).length, 'דיווחים פתוחים', 'people');
  add(D.sources.filter((x) => x.garmin_since && health(x)[0] === 'p-bad').length, 'חיבורי Garmin שצריכים בדיקה', 'sources');
  add(D.versions.filter((v) => !v.approved).length, 'גרסאות שרשימת השינויים שלהן לא אושרה', 'versions');
  add(D.leaving.length, 'חשבונות שביקשו מחיקה', 'leaving');
  add(ideas().filter((t) => !t.verdict).length, 'רעיונות שעוד לא אמרת עליהם מה דעתך', 'ideas');
  return out;
}
R.overview = () => {
  const s = stats(pick), p = pick === 'all' ? null : prevOf(pick), q = p ? stats(p) : null, has = (k) => (q ? q[k] : null), wait = waiting(), g = plan(), v = D.versions.find((x) => x.version === pick);
  const monthly = D.costs.filter((c) => c.status === 'paid').reduce((a, c) => a + perMonth(c), 0), approved = people().filter((x) => x.status === 'approved').length;
  const d = (now, was, low) => (pick === 'all' ? '' : delta(now, was, low));
  return `
  <div class="grid g2">
    <div class="panel"><h2>מחכה לך</h2>${wait.length ? `<ul class="todo">${wait.map(([n, t, to]) => `<li><button data-go="${to}"><b class="num">${n}</b><span>${t}</span><i aria-hidden="true"></i></button></li>`).join('')}</ul>` : '<p class="calm">אין כרגע שום דבר שמחכה לך.</p>'}</div>
    <div class="panel next"><h2>הצעד הבא</h2>${g.next ? `<p class="big-line">${esc(g.next.t)}</p><p class="mute">${esc(g.next.title)}. ${WHO[g.next.w] ?? ''}</p>${meter(g.done, g.all)}${away(g)}<button class="quiet" data-go="progress">לכל ההתקדמות</button>` : '<p class="mute">עוד לא נכתבו צעדים. אפשר להוסיף בסטטוס התקדמות.</p>'}</div>
  </div>
  <div class="section panel row spread"><div><h2 class="flat-h">בודק Apple</h2><p class="calm">${reviewLine()}</p></div><button class="quiet" data-go="review">לפרטים</button></div>
  <div class="section"><h2>אנשים ושימוש</h2>${zeroNote()}<div class="grid g6">
    ${kpi('משתמשים מאושרים', fmt(approved))}
    ${kpi('מכשירים פעילים', fmt(s.installs), d(s.installs, has('installs')))}
    ${kpi('הצטרפויות לריצה', fmt(s.joined), d(s.joined, has('joined')))}
    ${kpi('קריסות ל-100 פתיחות', fmt(s.crashRate, 1), d(s.crashRate, q?.crashRate, true))}
    ${kpi('חיבורי Garmin', fmt(D.garmin))}
    ${kpi('עלות בחודש', `₪${fmt(monthly)}`, `<div class="delta flat">${approved ? `₪${fmt(monthly / approved, 1)} למשתמש` : 'עוד אין משתמשים'}</div>`)}
  </div></div>
  ${v ? `<div class="section panel"><h2>גרסה ${esc(pick)}</h2><div class="grid g2"><div><h3>מה רצינו ללמוד</h3><p>${esc(v.hope || 'לא נכתב')}</p></div><div><h3>מה למדנו</h3><p>${esc(v.learned || 'עוד לא נכתב')}</p></div></div></div>` : ''}
  <details class="section panel fold"><summary>כל הפעולות ${pick === 'all' ? '' : `בגרסה ${esc(pick)}`}</summary>
    ${D.events.length ? '' : '<p class="mute small">עוד אין נתוני שימוש. נספר רק מי שהדליק ״סטטיסטיקה בלי שם״.</p>'}
    <div class="wide"><table><thead><tr><th>פעולה</th><th class="n">${pick === 'all' ? 'סה״כ' : esc(pick)}</th>${p ? `<th class="n">${esc(p)}</th>` : ''}<th class="n">למכשיר</th></tr></thead><tbody>
    ${Object.entries(EVENTS).map(([k, t]) => `<tr><td>${t}</td><td class="n">${fmt(s[k])}</td>${p ? `<td class="n">${fmt(q[k])}</td>` : ''}<td class="n">${fmt(s.perUser(k), 1)}</td></tr>`).join('')}
    </tbody></table></div></details>`;
};
W.overview = () => goLinks();
const goLinks = () => document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => { show(b.dataset.go); scrollTo(0, 0); }));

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

// ---------- pilot: what happens between friends, week by week ----------
const COLS = [['friendships', 'חברויות חדשות'], ['planned', 'ריצות שתוכננו'], ['asked', 'בקשות להצטרף'], ['joined', 'אישורים'], ['runs_in', 'ריצות שהגיעו מ-Garmin/Strava'], ['shared', 'ריצות שחברים ראו'], ['kudos', 'פרגונים'], ['comments', 'תגובות']];
const ago = (d) => { if (!d) return '—'; const h = (Date.now() - new Date(d)) / 36e5; return h < 1 ? 'לפני פחות משעה' : h < 48 ? `לפני ${Math.round(h)} שע׳` : `לפני ${Math.round(h / 24)} ימים`; };
R.pilot = () => {
  const w = D.weeks, last = w[w.length - 1] ?? {}, prev = w[w.length - 2] ?? null, n = (r, k) => Number(r?.[k] ?? 0);
  const approved = people().filter((p) => p.status === 'approved').length, active = D.sources.filter((x) => x.last_run && (Date.now() - new Date(x.last_run)) / 864e5 <= 7).length;
  if (!w.length) return `${zeroNote()}<div class="grid g4">${kpi('משתתפים מאושרים', '0')}${kpi('רצו השבוע', '0')}${kpi('ריצות שתוכננו השבוע', '0')}${kpi('הצטרפויות השבוע', '0')}</div><div class="section panel empty">כאן יופיע כל שבוע בשורה, מהרגע שייכנס המשתמש הראשון.</div>`;
  const max = Math.max(1, ...w.map((r) => n(r, 'shared') + n(r, 'planned')));
  return `
  <div class="grid g4">
    ${kpi('משתתפים מאושרים', fmt(approved), `<div class="delta flat">יעד: 10 עד 20</div>`)}
    ${kpi('רצו השבוע (ריצה מהשעון)', fmt(active), `<div class="delta flat">מתוך ${fmt(D.sources.length)} עם חשבון</div>`)}
    ${kpi('ריצות שתוכננו השבוע', fmt(n(last, 'planned')), prev ? delta(n(last, 'planned'), n(prev, 'planned')).replace(/מול .*?</, 'מול שבוע שעבר<') : '')}
    ${kpi('הצטרפויות השבוע', fmt(n(last, 'joined')), prev ? delta(n(last, 'joined'), n(prev, 'joined')).replace(/מול .*?</, 'מול שבוע שעבר<') : '')}
  </div>
  <div class="section panel"><h2>שבוע אחרי שבוע</h2>
    <div class="wide"><table><thead><tr><th>שבוע מ-</th>${COLS.map(([, l]) => `<th class="n">${l}</th>`).join('')}</tr></thead><tbody>
    ${[...w].reverse().map((r) => `<tr><td>${day(r.week)}</td>${COLS.map(([k]) => `<td class="n">${fmt(n(r, k))}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
    <p class="mute small">ספירות בלבד, בלי שמות. ״ריצות שחברים ראו״ סופר כל ריצה שעלתה לשרת כדי שחבר יראה אותה; היא נמחקת אחרי 14 יום.</p>
  </div>
  ${anonPanel()}
  <div class="section panel"><h2>פעילות בין חברים</h2><div class="bars" role="img" aria-label="ריצות שתוכננו וריצות שחברים ראו, לפי שבוע">
    ${w.map((r) => `<div class="bar-col"><div class="col-bar" style="height:${Math.round(((n(r, 'shared') + n(r, 'planned')) / max) * 100)}%" title="${day(r.week)}: ${n(r, 'planned')} תוכננו, ${n(r, 'shared')} נראו"></div><span class="small mute">${day(r.week).slice(0, -3)}</span></div>`).join('')}
  </div></div>`;
};

// The anonymous weeks (migration 008): a random id per person on the server, no name, no route. Here only totals per week.
const anonPanel = () => {
  const a = D.anon, n = (r, k) => Number(r?.[k] ?? 0);
  if (!a.length) return '<div class="section panel"><h2>המאגר האנונימי</h2><p class="mute">עוד אין שבועות. כל טלפון שולח את השבועות שלו, והשרת שומר עותק בלי שם.</p></div>';
  const share = (r) => { const all = n(r, 'alone') + n(r, 'together'); return all ? `${Math.round((n(r, 'together') / all) * 100)}%` : '—'; };
  return `<div class="section panel"><h2>המאגר האנונימי: שבוע אחרי שבוע</h2>
    <div class="wide"><table><thead><tr><th>שבוע מ-</th><th class="n">אנשים</th><th class="n">אימונים</th><th class="n">אימונים לאדם</th><th class="n">ק״מ</th><th class="n">דקות</th><th class="n">עם חברים</th></tr></thead><tbody>
    ${a.map((r) => `<tr><td>${day(r.week)}</td><td class="n">${fmt(n(r, 'people'))}</td><td class="n">${fmt(n(r, 'workouts'))}</td><td class="n">${n(r, 'people') ? (n(r, 'workouts') / n(r, 'people')).toFixed(1) : '—'}</td><td class="n">${fmt(Math.round(n(r, 'km')))}</td><td class="n">${fmt(n(r, 'minutes'))}</td><td class="n">${share(r)}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="mute small">בלי שמות ובלי מסלולים. כשחשבון נמחק, הקשר בין המספר האקראי לאדם נמחק איתו, והשבועות נשארים אנונימיים.</p></div>`;
};

// ---------- sources: Garmin and Strava health per person ----------
const health = (x) => {
  if (!x.garmin_since) return ['p-mute', 'לא מחובר'];
  const codes = String(x.garmin_codes ?? ''), bad = /401|403/.test(codes);
  if (x.garmin_token_end && new Date(x.garmin_token_end) < new Date() && !x.garmin_push) return ['p-bad', 'החיבור פג'];
  if (bad) return ['p-bad', 'Garmin סירבה להיסטוריה'];
  if (!x.garmin_push) return (Date.now() - new Date(x.garmin_since)) / 36e5 > 24 ? ['p-wait', 'מחובר, שום ריצה לא הגיעה'] : ['p-wait', 'מחכה לריצה ראשונה'];
  return (Date.now() - new Date(x.garmin_push)) / 864e5 > 14 ? ['p-wait', 'שקט יותר משבועיים'] : ['p-ok', 'עובד'];
};
R.sources = () => {
  const list = D.sources, g = list.filter((x) => x.garmin_since).length, st = list.filter((x) => x.strava_since).length, sick = list.filter((x) => ['p-bad', 'p-wait'].includes(health(x)[0]) && x.garmin_since).length;
  return `${zeroNote()}
  <div class="grid g4">
    ${kpi('מחוברים ל-Garmin', fmt(g), `<div class="delta flat">מתוך ${fmt(list.length)}</div>`)}
    ${kpi('צריכים בדיקה', `<span class="${sick ? 'down' : ''}">${fmt(sick)}</span>`, '<div class="delta flat">Garmin לא שולחת או סירבה</div>')}
    ${kpi('מחוברים ל-Strava', fmt(st), '<div class="delta flat">קריאה בלבד</div>')}
    ${kpi('ריצות על השרת', fmt(list.reduce((a, x) => a + Number(x.runs_garmin) + Number(x.runs_strava), 0)), '<div class="delta flat">תקצירים בלבד, בלי מסלול</div>')}
  </div>
  <div class="section panel"><h2>כל משתמש</h2>
    ${list.length ? `<div class="wide"><table><thead><tr><th>שם</th><th>Garmin</th><th>ריצה אחרונה מ-Garmin</th><th>היסטוריה</th><th class="n">ריצות Garmin</th><th>Strava</th><th class="n">ריצות Strava</th><th>יום ריצה אחרון</th></tr></thead><tbody>
    ${list.map((x) => { const [c, t] = health(x); return `<tr><td>${esc(x.name || '—')}</td><td><span class="pill ${c}">${t}</span></td><td>${ago(x.garmin_push)}</td>
      <td>${x.garmin_history ? `${day(x.garmin_history)} <span class="mute small">${esc(x.garmin_codes ?? '')}</span>` : '—'}</td><td class="n">${fmt(Number(x.runs_garmin))}</td>
      <td>${x.strava_since ? `<span class="pill p-ok">מחובר</span> <span class="mute small">${ago(x.strava_push)}</span>` : '<span class="pill p-mute">לא</span>'}</td><td class="n">${fmt(Number(x.runs_strava))}</td><td>${x.last_run ? day(x.last_run) : '—'}</td></tr>`; }).join('')}
    </tbody></table></div>` : '<div class="empty">אין עדיין נתונים</div>'}
    <p class="mute small">״היסטוריה״: מתי ביקשנו מ-Garmin שנתיים אחורה, ומה ענתה בכל צעד (202 = התקבל, 409 = כבר בוקש, 401/403 = אין הרשאה).</p>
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
  </div>`;
};

// ---------- accounts being deleted ----------
R.leaving = () => D.leaving.length ? `
  <div class="panel"><div class="wide"><table><thead><tr><th>שם</th><th>ביקש מחיקה</th><th>יימחק ב-</th><th class="n">ימים שנשארו</th></tr></thead><tbody>
  ${D.leaving.map((x) => { const left = Math.max(0, Math.ceil((new Date(x.leave_after) - Date.now()) / 864e5)); return `<tr><td>${esc(x.name || '—')}</td><td>${day(new Date(new Date(x.leave_after) - 30 * 864e5))}</td><td>${day(x.leave_after)}</td><td class="n">${left}</td></tr>`; }).join('')}
  </tbody></table></div>
  <p class="mute small">Garmin ו-Strava נותקו כבר ברגע הבקשה. אם האדם נכנס שוב לפני התאריך ולוחץ ״להישאר״, החשבון חוזר. אחרי התאריך הכול נמחק בלילה, אוטומטית.</p></div>`
  : '<div class="panel empty">אף אחד לא ביקש למחוק חשבון.</div>';

// ---------- versions ----------
R.versions = () => {
  const list = sorted().reverse().filter((v) => pick === 'all' || v.version === pick);
  return `
  <div class="grid">${list.map((v) => { const s = stats(v.version), p = prevOf(v.version), q = p ? stats(p) : null; return `
    <article class="panel" data-ver="${esc(v.version)}">
      <div class="row spread"><div class="row"><h2 style="margin:0">גרסה ${esc(v.version)}</h2>
        <span class="pill ${v.stage === 'store' ? 'p-org' : 'p-mute'}">${v.stage === 'store' ? (v.released ? 'בחנות' : 'בדרך לחנות') : 'בדיקה'}</span>
        <span class="mute small">${day(v.released)}</span></div>
        ${v.approved ? '<span class="pill p-ok">אישרת</span>' : !v.changes?.length ? '' : `<button class="primary js-approve">לאשר את רשימת השינויים</button>`}</div>
      <ul class="changes">${(v.changes ?? []).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      <div class="grid g2">
        <label class="form"><span class="mute small">מה רצינו ללמוד</span><textarea class="js-hope">${esc(v.hope ?? '')}</textarea></label>
        <label class="form"><span class="mute small">מה למדנו בפועל</span><textarea class="js-learned" placeholder="ממלאים אחרי שבוע של שימוש">${esc(v.learned ?? '')}</textarea></label>
      </div>
      <div class="row" style="margin-top:8px"><button class="quiet js-save">לשמור</button></div>
      <div class="wide"><table style="margin-top:12px"><thead><tr><th>מדד</th><th class="n">${esc(v.version)}</th>${p ? `<th class="n">${esc(p)}</th>` : ''}</tr></thead><tbody>
        <tr><td>מכשירים פעילים</td><td class="n">${fmt(s.installs)}</td>${p ? `<td class="n">${fmt(q.installs)}</td>` : ''}</tr>
        <tr><td>ימי שימוש למכשיר</td><td class="n">${fmt(s.perUser('opened'), 1)}</td>${p ? `<td class="n">${fmt(q.perUser('opened'), 1)}</td>` : ''}</tr>
        <tr><td>הצטרפויות</td><td class="n">${fmt(s.joined)}</td>${p ? `<td class="n">${fmt(q.joined)}</td>` : ''}</tr>
        <tr><td>קריסות ל-100 פתיחות</td><td class="n">${fmt(s.crashRate, 1)}</td>${p ? `<td class="n">${fmt(q.crashRate, 1)}</td>` : ''}</tr>
        <tr><td>משימות שיצאו בגרסה</td><td class="n">${D.tasks.filter((t) => t.version === v.version && t.status === 'done').length}</td>${p ? `<td class="n">${D.tasks.filter((t) => t.version === p && t.status === 'done').length}</td>` : ''}</tr>
      </tbody></table></div>
    </article>`; }).join('') || '<div class="panel empty">אין גרסאות עדיין</div>'}</div>
  <div class="section panel"><h2>גרסה חדשה</h2>
    <div class="form"><div class="row"><label>מספר<input id="nv-v" placeholder="0.9.1" size="8"></label><label>תאריך<input id="nv-d" type="date"></label>
      <label>שלב<select id="nv-s"><option value="test">בדיקה</option><option value="store">חנות</option></select></label></div>
      <label>מה השתנה (שורה לכל שינוי)<textarea id="nv-c"></textarea></label><label>מה רוצים ללמוד מהגרסה<input id="nv-h"></label>
      <div><button class="primary" id="nv-go">להוסיף</button></div></div></div>`;
};
W.versions = () => {
  document.querySelectorAll('[data-ver]').forEach((el) => {
    const v = el.dataset.ver;
    el.querySelector('.js-save').onclick = () => upd('app_versions', { hope: el.querySelector('.js-hope').value || null, learned: el.querySelector('.js-learned').value || null }, 'version', v, 'נשמר');
    const a = el.querySelector('.js-approve'); if (a) a.onclick = () => upd('app_versions', { approved: true }, 'version', v, 'אושר');
  });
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
const IDEA_TABS = [['new', 'לעבור עליהם', (t) => !t.verdict], ['want', 'רוצה', (t) => t.verdict === 'want'], ['maybe', 'אולי', (t) => t.verdict === 'maybe'], ['all', 'הכול', () => true], ['no', 'לא עושים', null]];
let ideaTab = '';
R.ideas = () => {
  const all = ideas(), no = D.tasks.filter((t) => t.status === 'dropped' && !t.stage), list = (f) => (f ? all.filter(f) : no);
  if (!ideaTab) ideaTab = all.some((t) => !t.verdict) ? 'new' : 'want';
  const [, , pickF] = IDEA_TABS.find(([k]) => k === ideaTab), show = list(pickF);
  const say = (t) => [['want', 'רוצה'], ['maybe', 'אולי'], ['no', 'לא']].map(([k, l]) => `<button class="quiet js-say ${t.verdict === k ? 'on' : ''}" data-say="${k}" aria-pressed="${t.verdict === k}">${l}</button>`).join('');
  const row = (t) => `<li data-id="${t.id}" class="${t.area === 'store' && t.sort === 1 ? 'first' : ''}"><span class="rank num">${all.indexOf(t) + 1}</span><div><b>${esc(t.title)}</b>${t.sort === 1 ? ' <span class="pill p-org">קריטי</span>' : ''}${t.note ? `<p class="mute small">${esc(t.note)}</p>` : ''}<p class="small from ${t.origin === 'alon' ? 'me' : 'mute'}">${ORIGIN[t.origin] ?? ''}${t.origin && t.area ? ', ' : ''}${esc(AREAS[t.area] ?? '')}</p></div>
    <span class="acts">${say(t)}${t.verdict === 'want' ? '<button class="primary js-start">להתחיל</button>' : ''}${all.indexOf(t) ? '<button class="quiet js-up" aria-label="להעלות בסדר" title="להעלות בסדר">↑</button>' : ''}</span></li>`;
  const back = (t) => `<li data-id="${t.id}"><span class="rank"></span><div><b>${esc(t.title)}</b>${t.note ? `<p class="mute small">${esc(t.note)}</p>` : ''}</div><span class="acts"><button class="quiet js-back">להחזיר</button></span></li>`;
  return `<div class="seg" role="group" aria-label="אילו רעיונות להציג">${IDEA_TABS.map(([k, l, f]) => `<button data-idea="${k}" class="${ideaTab === k ? 'on' : ''}" aria-pressed="${ideaTab === k}">${l} (${list(f).length})</button>`).join('')}</div>
  <ol class="ideas">${show.map(ideaTab === 'no' ? back : row).join('') || `<li class="none">${ideaTab === 'new' ? 'עברת על הכול.' : 'אין כאן כלום כרגע.'}</li>`}</ol>
  <p class="mute small">״רוצה״ שומר את הרעיון להמשך. ״להתחיל״ מעביר אותו למשימות, לעמודה ״הבא בתור״. ״לא״ מעביר ל״לא עושים״, ואפשר להחזיר.</p>
  <details class="section panel fold"><summary><span>רעיון חדש</span></summary><div class="form"><label>מה<input id="ni-t" maxlength="120"></label><label>הערה<input id="ni-n" maxlength="300"></label>
    <label>תחום<select id="ni-a"><option value="">בלי</option>${Object.entries(AREAS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
    <div><button class="primary" id="ni-go">להוסיף</button></div></div></details>`;
};
W.ideas = () => {
  const of = (el) => Number(el.closest('[data-id]').dataset.id), put = (id, row, ok) => upd('tasks', row, 'id', id, ok);
  document.querySelectorAll('[data-idea]').forEach((b) => (b.onclick = () => { ideaTab = b.dataset.idea; show('ideas'); }));
  document.querySelectorAll('.js-say').forEach((b) => (b.onclick = () => (b.dataset.say === 'no' ? put(of(b), { status: 'dropped', verdict: null }, 'עבר ל״לא עושים״') : put(of(b), { verdict: b.dataset.say }, 'נשמר'))));
  document.querySelectorAll('.js-back').forEach((b) => (b.onclick = () => put(of(b), { status: 'idea' }, 'חזר לרעיונות')));
  document.querySelectorAll('.js-start').forEach((b) => (b.onclick = () => put(of(b), { status: 'planned', version: latest() }, 'עבר ל״הבא בתור״ במשימות')));
  document.querySelectorAll('.js-up').forEach((b) => (b.onclick = () => { // one place up among the ideas shown now
    const seen = ideas().filter(IDEA_TABS.find(([k]) => k === ideaTab)[2]), all = ideas(), i = seen.findIndex((t) => t.id === of(b)); if (i < 1) return;
    const j = all.indexOf(seen[i - 1]); put(of(b), { sort: j ? (all[j].sort + all[j - 1].sort) / 2 : all[0].sort - 1 }, 'עלה בסדר'); }));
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
  <p class="mute small section">רואים רק זמנים וכמויות, בלי תוכן ובלי כתובת מייל. הבודק לא נספר במשתמשים ולא רואה אנשים אמיתיים. ${D.codeUntil ? `הקוד פתוח עד ${day(D.codeUntil)}. ` : ''}בודק שנרשם בלי הקוד יופיע ב״מחכים לאישור״ כמו כל אדם אחר.</p>`;
};

// ---------- people ----------
R.people = () => {
  const by = (s) => people().filter((p) => p.status === s), wait = pending(), later = D.profiles.filter((p) => p.status === 'pending' && D.later.includes(p.id)), cb = comeback(), open = D.reports.filter((r) => !r.handled);
  const versions = Object.keys(cb).sort((a, b) => vkey(a).localeCompare(vkey(b)));
  return `
  <div class="grid g4">${kpi('מאושרים', by('approved').length)}${kpi('מחכים', wait.length)}${kpi('נדחו או נחסמו', by('rejected').length + by('blocked').length)}${kpi('הסכימו לסטטיסטיקה', people().filter((p) => p.usage_ok).length)}</div>
  <div class="section panel"><h2>מחכים לאישור שלך</h2>
    ${wait.length ? `<div class="wide"><table><tbody>${wait.map((p) => `<tr data-p="${p.id}"><td>${esc(p.name || 'בלי שם')}</td><td class="mute small">נרשם ${day(p.created_at)}</td><td class="n"><button class="primary js-yes">לאשר</button> <button class="quiet js-later">לא עכשיו</button> <button class="quiet js-no">לדחות</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין אף אחד שמחכה</div>'}
    ${later.length ? `<details class="fold later"><summary><span>לא עכשיו (${later.length})</span></summary><div class="wide"><table><tbody>${later.map((p) => `<tr data-p="${p.id}"><td>${esc(p.name || 'בלי שם')}</td><td class="mute small">נרשם ${day(p.created_at)}</td><td class="n"><button class="quiet js-yes">לאשר</button> <button class="quiet js-again">להחזיר לרשימה</button></td></tr>`).join('')}</tbody></table></div><p class="mute small">הם עדיין לא בפנים, ולא נספרים בהתראות בניהול.</p></details>` : ''}
    <p class="mute small" style="margin-top:8px">השם מוצג רק כאן, לצורך האישור. בכל שאר המקומות יש רק סיכומים.</p></div>
  <div class="section panel"><h2>כמה חוזרים, לפי הגרסה שבה התחילו</h2>
    ${versions.length ? `<div class="wide"><table><thead><tr><th>גרסה</th><th class="n">מכשירים</th><th class="n">חזרו אחרי יום</th><th class="n">אחרי שבוע</th><th class="n">אחרי חודש</th></tr></thead><tbody>
    ${versions.map((v) => { const r = cb[v]; return `<tr><td>${esc(v)}</td><td class="n">${r.n}</td>${['d1', 'd7', 'd30'].map((k) => `<td class="n">${pct(r[k][0], r[k][1])}<span class="mute small"> (${r[k][0]}/${r[k][1]})</span></td>`).join('')}</tr>`; }).join('')}</tbody></table></div>
    <p class="mute small" style="margin-top:8px">נספר רק מכשיר שעבר מספיק זמן מאז הפעם הראשונה. המספר אנונימי ולא קשור לחשבון.</p>` : '<div class="empty">עוד אין נתונים</div>'}</div>
  <div class="section panel"><h2>דיווחים פתוחים</h2>
    ${open.length ? `<div class="wide"><table><tbody>${open.map((r) => `<tr data-r="${r.id}"><td>${esc(r.text)}</td><td class="mute small">${day(r.created_at)}</td><td class="n"><button class="quiet js-done">טופל</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין דיווחים</div>'}</div>`;
};
W.people = () => {
  document.querySelectorAll('[data-p]').forEach((tr) => {
    tr.querySelector('.js-yes').onclick = () => upd('profiles', { status: 'approved', approved_at: new Date().toISOString() }, 'id', tr.dataset.p, 'אושר');
    const no = tr.querySelector('.js-no'), wait = tr.querySelector('.js-later'), again = tr.querySelector('.js-again');
    if (wait) wait.onclick = async () => { const { error } = await sb.from('owner_later').insert({ who: tr.dataset.p }); if (error) return toast('לא נשמר: ' + error.message); await load(); show('people'); toast('עבר ל״לא עכשיו״'); };
    if (again) again.onclick = async () => { const { error } = await sb.from('owner_later').delete().eq('who', tr.dataset.p); if (error) return toast('לא נשמר: ' + error.message); await load(); show('people'); toast('חזר לרשימה'); };
    if (no) no.onclick = () => confirm('לדחות את הבקשה?') && upd('profiles', { status: 'rejected' }, 'id', tr.dataset.p, 'נדחה');
  });
  document.querySelectorAll('[data-r]').forEach((tr) => (tr.querySelector('.js-done').onclick = () => upd('reports', { handled: true }, 'id', tr.dataset.r, 'סומן כטופל')));
};

// ---------- costs ----------
const perMonth = (c) => (Number(c.amount) * (c.currency === 'USD' ? USD : 1)) / (c.period === 'yearly' ? 12 : c.period === 'once' ? Infinity : 1) || 0;
/** The same monthly cost divided by the number of people. Claude is what it costs to build, so it is also shown without it. */
const perUser = (paid, planned, sum) => {
  const now = people().filter((p) => p.status === 'approved').length, run = paid.filter((c) => c.category !== 'ai'), rows = [...new Set([now, 10, 20, 40, 100, 1000])].sort((a, b) => a - b), one = (l, n) => (n ? `₪${fmt(sum(l) / n, 2)}` : '—');
  return `<div class="section panel"><h2>עלות לכל משתמש, בחודש</h2><div class="wide"><table><thead><tr><th>משתמשים מאושרים</th><th class="n">כל מה שמשולם היום</th><th class="n">בלי Claude</th><th class="n">אחרי המתוכנן</th></tr></thead><tbody>
  ${rows.map((n) => `<tr class="${n === now ? 'here' : ''}"><td>${fmt(n)}${n === now ? ' <span class="pill p-ok">היום</span>' : ''}</td><td class="n">${one(paid, n)}</td><td class="n">${one(run, n)}</td><td class="n">${one([...paid, ...planned], n)}</td></tr>`).join('')}
  </tbody></table></div><p class="mute small" style="margin-top:8px">העלות מחולקת במספר המשתמשים, בלעדיך. ״בלי Claude״ הוא מה שעולה להחזיק את האפליקציה באוויר. החישוב מניח שהסכומים לא משתנים, אבל כשיש הרבה משתמשים ייתכן שהשרת יצטרך תוכנית בתשלום.</p></div>`;
};
R.costs = () => {
  const paid = D.costs.filter((c) => c.status === 'paid'), planned = D.costs.filter((c) => c.status === 'planned'), sum = (l) => l.reduce((a, c) => a + perMonth(c), 0);
  return `
  <div class="grid g4">${kpi('משולם היום, בחודש', `₪${fmt(sum(paid))}`)}${kpi('מתוכנן, בחודש', `₪${fmt(sum(planned))}`)}${kpi('אחרי המתוכנן', `₪${fmt(sum(paid) + sum(planned))}`)}${kpi('בשנה, אחרי המתוכנן', `₪${fmt((sum(paid) + sum(planned)) * 12)}`)}</div>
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
  <div class="panel"><h2>לפי גרסה</h2>${vs.length ? `<div class="wide"><table><thead><tr><th>גרסה</th><th class="n">קריסות</th><th class="n">פתיחות</th><th class="n">ל-100 פתיחות</th></tr></thead><tbody>
  ${vs.map((v) => { const s = stats(v); return `<tr><td>${esc(v)}</td><td class="n">${s.crashes}</td><td class="n">${s.opened}</td><td class="n">${fmt(s.crashRate, 1)}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty">אין קריסות. נשלחות רק ממי שהדליק ״שליחת דוחות קריסה״.</div>'}</div>
  <div class="section panel"><h2>האחרונות</h2>${list.length ? `<div class="wide"><table><thead><tr><th>מתי</th><th>גרסה</th><th>מסך</th><th>שגיאה</th><th>מערכת</th></tr></thead><tbody>
  ${list.slice(0, 100).map((c) => `<tr><td class="mute small">${day(c.created_at)}</td><td>${esc(c.app_version)}</td><td>${esc(c.screen)}</td><td>${esc(c.message)}</td><td class="mute small">${esc(c.os)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין</div>'}</div>`;
};

sb.auth.onAuthStateChange((e) => { if (e === 'SIGNED_IN' && $('#app').hidden) start(); });
start();
