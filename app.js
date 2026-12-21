// Strive management app. Separate from the Strive app: it only reads what Strive and the server collect,
// and writes only to the management tables (versions, tasks, costs) and to approvals.
// Every table answers only to the owner's signed-in account, by the row rules on the server.
'use strict';
const sb = supabase.createClient(STRIVE.url, STRIVE.key, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'pkce' } });
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const USD = 3.2; // rough rate, totals only
const VIEWS = { pilot: ['פיילוט', 'מה קורה בין החברים, שבוע אחרי שבוע'], sources: ['חיבורים', 'Garmin ו-Strava של כל משתמש: מה מחובר, מה הגיע ומתי'], invites: ['עץ הזמנות', 'מי הזמין את מי, ומה עוד פתוח'], leaving: ['עוזבים', 'חשבונות שביקשו מחיקה, ומתי הם נמחקים'], overview: ['סקירה', 'הגרסה שנבחרה מול זו שלפניה'], versions: ['גרסאות', 'מה שינינו בכל גרסה, מה רצינו ללמוד, ומה למדנו'], tasks: ['משימות', 'רעיון, מתוכנן, בעבודה, מחכה, יצא בגרסה'], people: ['משתמשים', 'אישורים, דיווחים, וכמה חוזרים'], costs: ['עלויות', 'כמה זה עולה בחודש'], crashes: ['תקלות', 'דיווחי קריסה אנונימיים לפי גרסה'] };
const STATUS = [['idea', 'רעיון'], ['planned', 'מתוכנן'], ['doing', 'בעבודה'], ['waiting', 'מחכה'], ['done', 'יצא']];
const AREAS = { garmin: 'Garmin', apple: 'Apple', social: 'חברתי', data: 'נתונים', store: 'חנות', design: 'עיצוב', money: 'כסף' };
const EVENTS = { opened: 'ימי שימוש', planned_run: 'ריצות שתוכננו', asked_to_join: 'בקשות הצטרפות', joined: 'הצטרפויות', ran_together: 'ריצות ביחד', invited: 'הזמנות', connected_calendar: 'חיבורי יומן', imported_history: 'ייבוא היסטוריה', signed_in: 'כניסות לחשבון' };
let D = { versions: [], tasks: [], events: [], profiles: [], costs: [], crashes: [], reports: [], garmin: 0, sources: [], invites: [], leaving: [], weeks: [], strava: null }, view = 'overview', pick = 'all', onlyPick = false, me = null;

const toast = (t) => { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (el.hidden = true), 2600); };
const day = (d) => (d ? new Date(d).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' }) : '');
const vkey = (v) => v.split('.').map((n) => n.padStart(4, '0')).join('.');
const sorted = () => [...D.versions].sort((a, b) => vkey(a.version).localeCompare(vkey(b.version)));
const prevOf = (v) => { const s = sorted(), i = s.findIndex((x) => x.version === v); return i > 0 ? s[i - 1].version : null; };

// ---------- sign in: Google, then only the owner gets in ----------
async function start() {
  const { data } = await sb.auth.getSession();
  if (!data.session) return gate('');
  const { data: p, error } = await sb.from('profiles').select('is_owner').eq('id', data.session.user.id).maybeSingle();
  if (error || !p?.is_owner) { const mail = data.session.user.email ?? ''; await sb.auth.signOut(); return gate(`נכנסת עם ${mail}, והוא לא הבעלים של Strive. צריך להיכנס עם חשבון Google של בעל הפרויקט.`); }
  me = data.session.user; $('#gate').hidden = true;
  if (!(await locked())) return;
  $('#app').hidden = false; $('#who').textContent = me.email ?? '';
  await load(); show(view);
}

// ---------- Touch ID on the Mac, Face ID on the iPhone (a passkey kept on this device) ----------
const LOCK = 'strive.lock', b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))), unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
let isOpen = false, hiddenAt = 0;
function locked() {
  return new Promise(async (done) => {
    const cred = store.get(LOCK), fresh = sessionStorage.getItem('strive.fresh') === '1';
    const ok = window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
    $('#app').hidden = true; $('#lock').hidden = false; $('#lock-msg').textContent = '';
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
  if (isOpen && me && Date.now() - hiddenAt > 5 * 60 * 1000) { isOpen = false; locked().then((ok) => { if (ok) $('#app').hidden = false; }); }
});
function gate(msg) { $('#app').hidden = true; $('#gate').hidden = false; $('#gate-msg').textContent = msg; }
$('#signin').onclick = async () => {
  sessionStorage.setItem('strive.fresh', '1');
  $('#gate-msg').textContent = 'פותח את Google…';
  const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
  if (error) $('#gate-msg').textContent = 'הכניסה לא נפתחה. אפשר לנסות שוב.';
};
$('#signout').onclick = async () => { await sb.auth.signOut(); gate(''); };
$('#refresh').onclick = async () => { await load(); show(view); toast('עודכן'); };
document.querySelectorAll('.nav').forEach((b) => (b.onclick = () => show(b.dataset.view)));

async function load() {
  const all = async (q) => { const { data, error } = await q; if (error) console.warn(error.message); return data ?? []; };
  const [versions, tasks, events, profiles, costs, crashes, reports, garmin] = await Promise.all([
    all(sb.from('app_versions').select('*')),
    all(sb.from('tasks').select('*').order('sort')),
    all(sb.from('usage_events').select('event, app_version, install_id, day').limit(50000)),
    all(sb.from('profiles').select('id, name, status, created_at, approved_at, usage_ok, crash_ok, is_owner')),
    all(sb.from('project_costs').select('*').order('id')),
    all(sb.from('crash_reports').select('id, created_at, app_version, os, screen, message').order('created_at', { ascending: false }).limit(500)),
    all(sb.from('reports').select('id, text, handled, created_at').order('created_at', { ascending: false })),
    sb.from('usage_events').select('id', { count: 'exact', head: true }).eq('event', 'connected_garmin').then((r) => r.count ?? 0),
  ]);
  // The owner-only views: each is a function on the server that answers only to the owner. Before migration 007 runs they answer nothing.
  const [sources, invites, leaving, weeks] = await Promise.all([all(sb.rpc('owner_sources')), all(sb.rpc('owner_invites')), all(sb.rpc('owner_leaving')), all(sb.rpc('owner_activity', { weeks: 8 }))]);
  weeks.sort((a, b) => String(a.week).localeCompare(String(b.week))); // oldest first
  D = { versions, tasks, events, profiles, costs, crashes, reports, garmin, sources, invites, leaving, weeks, strava: D.strava };
  $('#leave-badge').hidden = !leaving.length; $('#leave-badge').textContent = leaving.length;
  const wait = profiles.filter((p) => p.status === 'pending').length; $('#wait-badge').hidden = !wait; $('#wait-badge').textContent = wait;
  if (pick !== 'all' && !versions.some((v) => v.version === pick)) pick = 'all';
}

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
    .concat(sorted().map((v) => `<button class="node ${v.stage === 'store' ? 'store' : ''} ${pick === v.version ? 'on' : ''}" data-v="${esc(v.version)}" aria-pressed="${pick === v.version}"><span class="dot"></span><span class="v">${esc(v.version)}</span><span class="d">${v.stage === 'store' ? 'חנות' : 'בדיקה'} · ${day(v.released)}</span></button>`));
  $('#track').innerHTML = nodes.join('');
  $('#track').querySelectorAll('.node').forEach((b) => (b.onclick = () => { pick = b.dataset.v; show(view); }));
}

function show(v) {
  view = v; document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $('#title').textContent = VIEWS[v][0]; $('#sub').textContent = VIEWS[v][1] + (pick === 'all' ? '' : ` · גרסה ${pick}`);
  track(); $('#view').innerHTML = R[v](); (W[v] ?? (() => {}))();
}

const R = {}, W = {};
// ---------- overview ----------
R.overview = () => {
  const s = stats(pick), p = pick === 'all' ? null : prevOf(pick), q = p ? stats(p) : null, has = (k) => (q ? q[k] : null);
  const monthly = D.costs.filter((c) => c.status === 'paid').reduce((a, c) => a + perMonth(c), 0), open = D.tasks.filter((t) => ['planned', 'doing', 'waiting'].includes(t.status)).length;
  const wait = D.profiles.filter((x) => x.status === 'pending').length, approved = D.profiles.filter((x) => x.status === 'approved').length;
  const noData = !D.events.length;
  return `
  ${noData ? `<div class="panel" style="margin-bottom:14px"><h3>עוד אין נתוני שימוש</h3><p class="mute">הנתונים מתחילים להגיע מגרסה 0.9.0, רק ממי שהדליק ״סטטיסטיקה בלי שם״ ולא במצב הדגמה. גם אתה, כמשתמש, צריך להדליק את זה בפרטיות כדי להיספר.</p></div>` : ''}
  <div class="grid g4">
    ${kpi('מכשירים פעילים', fmt(s.installs), delta(s.installs, has('installs')))}
    ${kpi('ימי שימוש למכשיר', fmt(s.perUser('opened'), 1), q ? delta(s.perUser('opened'), q.perUser('opened')) : delta(0, null))}
    ${kpi('הצטרפויות לריצה', fmt(s.joined), delta(s.joined, has('joined')))}
    ${kpi('ריצות שתוכננו', fmt(s.planned_run), delta(s.planned_run, has('planned_run')))}
    ${kpi('הזמנות שנשלחו', fmt(s.invited), delta(s.invited, has('invited')))}
    ${kpi('קריסות ל-100 פתיחות', fmt(s.crashRate, 1), q ? delta(s.crashRate, q.crashRate, true) : delta(0, null))}
  </div>
  <div class="section grid g4">
    ${kpi('מחכים לאישור', `<span class="${wait ? 'down' : ''}">${wait}</span>`, `<div class="delta flat">${approved} מאושרים</div>`)}
    ${kpi('חיבורי Garmin', fmt(D.garmin), '<div class="delta flat">כל הגרסאות</div>')}
    ${kpi('עלות בחודש', `₪${fmt(monthly)}`, `<div class="delta flat">מה שמשולם היום</div>`)}
    ${kpi('משימות פתוחות', fmt(open), `<div class="delta flat">${D.tasks.filter((t) => t.status === 'waiting').length} מחכות למשהו</div>`)}
  </div>
  <div class="section grid g2">
    <div class="panel"><h2>כל הפעולות ${pick === 'all' ? '' : `בגרסה ${esc(pick)}`}</h2>
      <table><thead><tr><th>פעולה</th><th class="n">${pick === 'all' ? 'סה״כ' : esc(pick)}</th>${p ? `<th class="n">${esc(p)}</th>` : ''}<th class="n">למכשיר</th></tr></thead><tbody>
      ${Object.entries(EVENTS).map(([k, t]) => `<tr><td>${t}</td><td class="n">${fmt(s[k])}</td>${p ? `<td class="n">${fmt(q[k])}</td>` : ''}<td class="n">${fmt(s.perUser(k), 1)}</td></tr>`).join('')}
      </tbody></table></div>
    <div class="panel"><h2>מה מגיע מ-Apple</h2>
      <p class="mute">הורדות, דירוגים, ביקורות וקריסות מה-App Store נכנסים לכאן כשיהיה חשבון מפתח ב-Apple והאפליקציה תהיה ב-TestFlight.</p>
      <span class="pill p-wait">מחכה לחשבון מפתח</span>
      ${pick !== 'all' ? (() => { const v = D.versions.find((x) => x.version === pick); return v ? `<div class="section"><h3>מה רצינו ללמוד ב-${esc(pick)}</h3><p>${esc(v.hope || '—')}</p><h3>מה למדנו</h3><p>${esc(v.learned || 'עוד לא נכתב')}</p></div>` : ''; })() : ''}
    </div>
  </div>`;
};

// ---------- pilot: what happens between friends, week by week ----------
const COLS = [['friendships', 'חברויות חדשות'], ['planned', 'ריצות שתוכננו'], ['asked', 'בקשות להצטרף'], ['joined', 'אישורים'], ['runs_in', 'ריצות שהגיעו מ-Garmin/Strava'], ['shared', 'ריצות שחברים ראו'], ['kudos', 'פרגונים'], ['comments', 'תגובות']];
const ago = (d) => { if (!d) return '—'; const h = (Date.now() - new Date(d)) / 36e5; return h < 1 ? 'לפני פחות משעה' : h < 48 ? `לפני ${Math.round(h)} שע׳` : `לפני ${Math.round(h / 24)} ימים`; };
R.pilot = () => {
  const w = D.weeks, last = w[w.length - 1] ?? {}, prev = w[w.length - 2] ?? null, n = (r, k) => Number(r?.[k] ?? 0);
  const approved = D.profiles.filter((p) => p.status === 'approved').length, active = D.sources.filter((x) => x.last_run && (Date.now() - new Date(x.last_run)) / 864e5 <= 7).length;
  if (!w.length) return '<div class="panel empty">עוד אין נתוני פיילוט. הם מופיעים אחרי שינוי מסד הנתונים 007, ומתמלאים כשחברים מצטרפים.</div>';
  const max = Math.max(1, ...w.map((r) => n(r, 'shared') + n(r, 'planned')));
  return `
  <div class="grid g4">
    ${kpi('משתתפים מאושרים', fmt(approved), `<div class="delta flat">יעד: 10 עד 20</div>`)}
    ${kpi('רצו השבוע (ריצה מהשעון)', fmt(active), `<div class="delta flat">מתוך ${fmt(D.sources.length)} עם חשבון</div>`)}
    ${kpi('ריצות שתוכננו השבוע', fmt(n(last, 'planned')), prev ? delta(n(last, 'planned'), n(prev, 'planned')).replace(/מול .*?</, 'מול שבוע שעבר<') : '')}
    ${kpi('הצטרפויות השבוע', fmt(n(last, 'joined')), prev ? delta(n(last, 'joined'), n(prev, 'joined')).replace(/מול .*?</, 'מול שבוע שעבר<') : '')}
  </div>
  <div class="section panel"><h2>שבוע אחרי שבוע</h2>
    <table><thead><tr><th>שבוע מ-</th>${COLS.map(([, l]) => `<th class="n">${l}</th>`).join('')}</tr></thead><tbody>
    ${[...w].reverse().map((r) => `<tr><td>${day(r.week)}</td>${COLS.map(([k]) => `<td class="n">${fmt(n(r, k))}</td>`).join('')}</tr>`).join('')}
    </tbody></table>
    <p class="mute small">ספירות בלבד, בלי שמות. ״ריצות שחברים ראו״ סופר כל ריצה שעלתה לשרת כדי שחבר יראה אותה; היא נמחקת אחרי 14 יום.</p>
  </div>
  <div class="section panel"><h2>פעילות בין חברים</h2><div class="bars" role="img" aria-label="ריצות שתוכננו וריצות שחברים ראו, לפי שבוע">
    ${w.map((r) => `<div class="bar-col"><div class="bar" style="height:${Math.round(((n(r, 'shared') + n(r, 'planned')) / max) * 100)}%" title="${day(r.week)}: ${n(r, 'planned')} תוכננו, ${n(r, 'shared')} נראו"></div><span class="small mute">${day(r.week).slice(0, -3)}</span></div>`).join('')}
  </div></div>`;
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
  return `
  <div class="grid g4">
    ${kpi('מחוברים ל-Garmin', fmt(g), `<div class="delta flat">מתוך ${fmt(list.length)}</div>`)}
    ${kpi('צריכים בדיקה', `<span class="${sick ? 'down' : ''}">${fmt(sick)}</span>`, '<div class="delta flat">Garmin לא שולחת או סירבה</div>')}
    ${kpi('מחוברים ל-Strava', fmt(st), '<div class="delta flat">קריאה בלבד</div>')}
    ${kpi('ריצות על השרת', fmt(list.reduce((a, x) => a + Number(x.runs_garmin) + Number(x.runs_strava), 0)), '<div class="delta flat">תקצירים בלבד, בלי מסלול</div>')}
  </div>
  <div class="section panel"><h2>כל משתמש</h2>
    ${list.length ? `<table><thead><tr><th>שם</th><th>Garmin</th><th>ריצה אחרונה מ-Garmin</th><th>היסטוריה</th><th class="n">ריצות Garmin</th><th>Strava</th><th class="n">ריצות Strava</th><th>יום ריצה אחרון</th></tr></thead><tbody>
    ${list.map((x) => { const [c, t] = health(x); return `<tr><td>${esc(x.name || '—')}</td><td><span class="pill ${c}">${t}</span></td><td>${ago(x.garmin_push)}</td>
      <td>${x.garmin_history ? `${day(x.garmin_history)} <span class="mute small">${esc(x.garmin_codes ?? '')}</span>` : '—'}</td><td class="n">${fmt(Number(x.runs_garmin))}</td>
      <td>${x.strava_since ? `<span class="pill p-ok">מחובר</span> <span class="mute small">${ago(x.strava_push)}</span>` : '<span class="pill p-mute">לא</span>'}</td><td class="n">${fmt(Number(x.runs_strava))}</td><td>${x.last_run ? day(x.last_run) : '—'}</td></tr>`; }).join('')}
    </tbody></table>` : '<div class="empty">אין עדיין נתונים. הם מופיעים אחרי שינוי מסד הנתונים 007.</div>'}
    <p class="mute small">״היסטוריה״: מתי ביקשנו מ-Garmin שנתיים אחורה, ומה ענתה בכל צעד (202 = התקבל, 409 = כבר בוקש, 401/403 = אין הרשאה).</p>
  </div>
  <div class="section panel"><h2>Strava: מינוי לעדכונים</h2>
    <p class="mute">אחרי ש-STRAVA_CLIENT_ID ו-STRAVA_CLIENT_SECRET נכנסו לסודות של Supabase, לוחצים פעם אחת. בלי זה ריצות חדשות מ-Strava לא מגיעות לבד.</p>
    <div class="row"><button class="quiet" id="sv-check">לבדוק</button><button class="primary" id="sv-sub">ליצור מינוי</button><span id="sv-out" class="mute small">${esc(D.strava ?? '')}</span></div>
  </div>`;
};
W.sources = () => {
  const go = async (action) => {
    $('#sv-out').textContent = 'שולח…';
    const { data, error } = await sb.functions.invoke('strava-admin', { body: { action } });
    const t = error ? `לא הצליח: ${error.message}` : data?.subscribed ? '✓ יש מינוי: ריצות חדשות מ-Strava יגיעו לבד' : data?.status ? `Strava לא יצרה מינוי (קוד ${data.status}). כדאי לבדוק את המפתחות` : 'אין מינוי עדיין';
    D.strava = t; $('#sv-out').textContent = t;
  };
  $('#sv-check').onclick = () => go('list'); $('#sv-sub').onclick = () => go('subscribe');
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
    <div class="panel"><h2>הזמנות פתוחות</h2>${open.length ? `<table><thead><tr><th>מזמין</th><th>נוצרה</th><th>קוד</th></tr></thead><tbody>${open.map((i) => `<tr><td>${esc(i.inviter_name || '—')}</td><td>${day(i.created_at)}</td><td class="mute small">${esc(String(i.code).slice(0, 2))}••••</td></tr>`).join('')}</tbody></table>` : '<div class="empty">אין</div>'}
    <p class="mute small">הקוד מוסתר: רק מי שקיבל אותו צריך לראות אותו.</p></div>
  </div>`;
};

// ---------- accounts being deleted ----------
R.leaving = () => D.leaving.length ? `
  <div class="panel"><table><thead><tr><th>שם</th><th>ביקש מחיקה</th><th>יימחק ב-</th><th class="n">ימים שנשארו</th></tr></thead><tbody>
  ${D.leaving.map((x) => { const left = Math.max(0, Math.ceil((new Date(x.leave_after) - Date.now()) / 864e5)); return `<tr><td>${esc(x.name || '—')}</td><td>${day(new Date(new Date(x.leave_after) - 30 * 864e5))}</td><td>${day(x.leave_after)}</td><td class="n">${left}</td></tr>`; }).join('')}
  </tbody></table>
  <p class="mute small">Garmin ו-Strava נותקו כבר ברגע הבקשה. אם האדם נכנס שוב לפני התאריך ולוחץ ״להישאר״, החשבון חוזר. אחרי התאריך הכול נמחק בלילה, אוטומטית.</p></div>`
  : '<div class="panel empty">אף אחד לא ביקש למחוק חשבון.</div>';

// ---------- versions ----------
R.versions = () => {
  const list = sorted().reverse().filter((v) => pick === 'all' || v.version === pick);
  return `
  <div class="grid">${list.map((v) => { const s = stats(v.version), p = prevOf(v.version), q = p ? stats(p) : null; return `
    <article class="panel" data-ver="${esc(v.version)}">
      <div class="row spread"><div class="row"><h2 style="margin:0">גרסה ${esc(v.version)}</h2>
        <span class="pill ${v.stage === 'store' ? 'p-org' : 'p-mute'}">${v.stage === 'store' ? 'בחנות' : 'בדיקה'}</span>
        <span class="mute small">${day(v.released)}</span></div>
        ${v.approved ? '<span class="pill p-ok">אישרת</span>' : `<button class="primary js-approve">לאשר את רשימת השינויים</button>`}</div>
      <ul class="changes">${(v.changes ?? []).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      <div class="grid g2">
        <label class="form"><span class="mute small">מה רצינו ללמוד</span><textarea class="js-hope">${esc(v.hope ?? '')}</textarea></label>
        <label class="form"><span class="mute small">מה למדנו בפועל</span><textarea class="js-learned" placeholder="ממלאים אחרי שבוע של שימוש">${esc(v.learned ?? '')}</textarea></label>
      </div>
      <div class="row" style="margin-top:8px"><button class="quiet js-save">לשמור</button></div>
      <table style="margin-top:12px"><thead><tr><th>מדד</th><th class="n">${esc(v.version)}</th>${p ? `<th class="n">${esc(p)}</th>` : ''}</tr></thead><tbody>
        <tr><td>מכשירים פעילים</td><td class="n">${fmt(s.installs)}</td>${p ? `<td class="n">${fmt(q.installs)}</td>` : ''}</tr>
        <tr><td>ימי שימוש למכשיר</td><td class="n">${fmt(s.perUser('opened'), 1)}</td>${p ? `<td class="n">${fmt(q.perUser('opened'), 1)}</td>` : ''}</tr>
        <tr><td>הצטרפויות</td><td class="n">${fmt(s.joined)}</td>${p ? `<td class="n">${fmt(q.joined)}</td>` : ''}</tr>
        <tr><td>קריסות ל-100 פתיחות</td><td class="n">${fmt(s.crashRate, 1)}</td>${p ? `<td class="n">${fmt(q.crashRate, 1)}</td>` : ''}</tr>
        <tr><td>משימות שיצאו בגרסה</td><td class="n">${D.tasks.filter((t) => t.version === v.version && t.status === 'done').length}</td>${p ? `<td class="n">${D.tasks.filter((t) => t.version === p && t.status === 'done').length}</td>` : ''}</tr>
      </tbody></table>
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

// ---------- tasks ----------
R.tasks = () => {
  const vs = sorted().map((v) => v.version), list = D.tasks.filter((t) => !onlyPick || pick === 'all' || t.version === pick), dropped = list.filter((t) => t.status === 'dropped');
  const card = (t) => `<div class="card" draggable="true" data-id="${t.id}"><div class="t">${esc(t.title)}</div>${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}
    <div class="meta">${t.area ? `<span class="pill p-mute">${esc(AREAS[t.area] ?? t.area)}</span>` : ''}
    <select aria-label="גרסה" class="js-ver"><option value="">בלי גרסה</option>${vs.map((v) => `<option ${t.version === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
    <select aria-label="מצב" class="js-st">${[...STATUS, ['dropped', 'לא עושים']].map(([k, l]) => `<option value="${k}" ${t.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>`;
  return `
  <div class="row" style="margin-bottom:12px">${pick !== 'all' ? `<label class="row small"><input type="checkbox" id="only" ${onlyPick ? 'checked' : ''}> רק משימות של גרסה ${esc(pick)}</label>` : '<span class="mute small">בוחרים גרסה למעלה כדי לסנן לפיה</span>'}</div>
  <div class="board">${STATUS.map(([k, l]) => { const c = list.filter((t) => t.status === k); return `<div class="col" data-col="${k}"><h3><span>${l}</span><span class="mute num">${c.length}</span></h3>${c.map(card).join('')}</div>`; }).join('')}</div>
  ${dropped.length ? `<details class="section"><summary class="mute">לא עושים (${dropped.length})</summary><div class="grid g2" style="margin-top:10px">${dropped.map(card).join('')}</div></details>` : ''}
  <div class="section panel"><h2>משימה או רעיון חדש</h2><div class="form">
    <label>מה<input id="nt-t"></label><label>הערה<input id="nt-n"></label>
    <div class="row"><label>מצב<select id="nt-s">${STATUS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
    <label>תחום<select id="nt-a"><option value="">—</option>${Object.entries(AREAS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
    <label>גרסה<select id="nt-v"><option value="">—</option>${vs.map((v) => `<option>${esc(v)}</option>`).join('')}</select></label></div>
    <div><button class="primary" id="nt-go">להוסיף</button></div></div></div>`;
};
W.tasks = () => {
  const only = $('#only'); if (only) only.onchange = () => { onlyPick = only.checked; show('tasks'); };
  const set = (id, row) => upd('tasks', row, 'id', id, 'עודכן');
  document.querySelectorAll('.card').forEach((c) => {
    const id = Number(c.dataset.id);
    c.querySelector('.js-st').onchange = (e) => set(id, { status: e.target.value, done_on: e.target.value === 'done' ? new Date().toISOString().slice(0, 10) : null });
    c.querySelector('.js-ver').onchange = (e) => set(id, { version: e.target.value || null });
    c.ondragstart = (e) => e.dataTransfer.setData('text/plain', String(id));
  });
  document.querySelectorAll('.col').forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add('drop'); };
    col.ondragleave = () => col.classList.remove('drop');
    col.ondrop = (e) => { e.preventDefault(); col.classList.remove('drop'); const id = Number(e.dataTransfer.getData('text/plain')), st = col.dataset.col; if (id) set(id, { status: st, done_on: st === 'done' ? new Date().toISOString().slice(0, 10) : null }); };
  });
  $('#nt-go').onclick = async () => {
    const title = $('#nt-t').value.trim(); if (!title) return toast('צריך לכתוב מה');
    const { error } = await sb.from('tasks').insert({ title, note: $('#nt-n').value || null, status: $('#nt-s').value, area: $('#nt-a').value || null, version: $('#nt-v').value || null, sort: Date.now() / 1e10 + 100 });
    if (error) return toast('לא נוסף: ' + error.message); await load(); show('tasks'); toast('נוסף');
  };
};

// ---------- people ----------
R.people = () => {
  const by = (s) => D.profiles.filter((p) => p.status === s), wait = by('pending'), cb = comeback(), open = D.reports.filter((r) => !r.handled);
  const versions = Object.keys(cb).sort((a, b) => vkey(a).localeCompare(vkey(b)));
  return `
  <div class="grid g4">${kpi('מאושרים', by('approved').length)}${kpi('מחכים', wait.length)}${kpi('נדחו או נחסמו', by('rejected').length + by('blocked').length)}${kpi('הסכימו לסטטיסטיקה', D.profiles.filter((p) => p.usage_ok).length)}</div>
  <div class="section panel"><h2>מחכים לאישור שלך</h2>
    ${wait.length ? `<table><tbody>${wait.map((p) => `<tr data-p="${p.id}"><td>${esc(p.name || 'בלי שם')}</td><td class="mute small">נרשם ${day(p.created_at)}</td><td class="n"><button class="primary js-yes">לאשר</button> <button class="quiet js-no">לדחות</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">אין אף אחד שמחכה</div>'}
    <p class="mute small" style="margin-top:8px">השם מוצג רק כאן, לצורך האישור. בכל שאר המקומות יש רק סיכומים.</p></div>
  <div class="section panel"><h2>כמה חוזרים, לפי הגרסה שבה התחילו</h2>
    ${versions.length ? `<table><thead><tr><th>גרסה</th><th class="n">מכשירים</th><th class="n">חזרו אחרי יום</th><th class="n">אחרי שבוע</th><th class="n">אחרי חודש</th></tr></thead><tbody>
    ${versions.map((v) => { const r = cb[v]; return `<tr><td>${esc(v)}</td><td class="n">${r.n}</td>${['d1', 'd7', 'd30'].map((k) => `<td class="n">${pct(r[k][0], r[k][1])}<span class="mute small"> (${r[k][0]}/${r[k][1]})</span></td>`).join('')}</tr>`; }).join('')}</tbody></table>
    <p class="mute small" style="margin-top:8px">נספר רק מכשיר שעבר מספיק זמן מאז הפעם הראשונה. המספר אנונימי ולא קשור לחשבון.</p>` : '<div class="empty">עוד אין נתונים. הם מתחילים מגרסה 0.9.0.</div>'}</div>
  <div class="section panel"><h2>דיווחים פתוחים</h2>
    ${open.length ? `<table><tbody>${open.map((r) => `<tr data-r="${r.id}"><td>${esc(r.text)}</td><td class="mute small">${day(r.created_at)}</td><td class="n"><button class="quiet js-done">טופל</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">אין דיווחים</div>'}</div>`;
};
W.people = () => {
  document.querySelectorAll('[data-p]').forEach((tr) => {
    tr.querySelector('.js-yes').onclick = () => upd('profiles', { status: 'approved', approved_at: new Date().toISOString() }, 'id', tr.dataset.p, 'אושר');
    tr.querySelector('.js-no').onclick = () => confirm('לדחות את הבקשה?') && upd('profiles', { status: 'rejected' }, 'id', tr.dataset.p, 'נדחה');
  });
  document.querySelectorAll('[data-r]').forEach((tr) => (tr.querySelector('.js-done').onclick = () => upd('reports', { handled: true }, 'id', tr.dataset.r, 'סומן כטופל')));
};

// ---------- costs ----------
const perMonth = (c) => (Number(c.amount) * (c.currency === 'USD' ? USD : 1)) / (c.period === 'yearly' ? 12 : c.period === 'once' ? Infinity : 1) || 0;
R.costs = () => {
  const paid = D.costs.filter((c) => c.status === 'paid'), planned = D.costs.filter((c) => c.status === 'planned'), sum = (l) => l.reduce((a, c) => a + perMonth(c), 0);
  return `
  <div class="grid g4">${kpi('משולם היום, בחודש', `₪${fmt(sum(paid))}`)}${kpi('מתוכנן, בחודש', `₪${fmt(sum(planned))}`)}${kpi('אחרי המתוכנן', `₪${fmt(sum(paid) + sum(planned))}`)}${kpi('בשנה, אחרי המתוכנן', `₪${fmt((sum(paid) + sum(planned)) * 12)}`)}</div>
  <div class="section panel"><table><thead><tr><th>מה</th><th>למה</th><th class="n">סכום</th><th class="n">בחודש</th><th>מצב</th></tr></thead><tbody>
  ${D.costs.map((c) => `<tr data-c="${c.id}"><td><b>${esc(c.item)}</b></td><td class="mute">${esc(c.note ?? '')}</td><td class="n">${c.currency === 'USD' ? '$' : '₪'}${fmt(Number(c.amount))} / ${c.period === 'yearly' ? 'שנה' : c.period === 'once' ? 'פעם אחת' : 'חודש'}</td><td class="n">₪${fmt(perMonth(c))}</td>
  <td><select class="js-cs" aria-label="מצב">${[['paid', 'משולם'], ['planned', 'מתוכנן'], ['free', 'חינם']].map(([k, l]) => `<option value="${k}" ${c.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('')}
  </tbody></table><p class="mute small" style="margin-top:8px">דולר מחושב לפי ${USD} ש״ח, רק לסיכום.</p></div>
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
    const { error } = await sb.from('project_costs').insert({ item, amount, currency: $('#nc-c').value, period: $('#nc-p').value, status: $('#nc-s').value, category: 'other', note: $('#nc-n').value || null, since: $('#nc-s').value === 'paid' ? new Date().toISOString().slice(0, 10) : null });
    if (error) return toast('לא נוסף: ' + error.message); await load(); show('costs'); toast('נוסף');
  };
};

// ---------- crashes ----------
R.crashes = () => {
  const list = D.crashes.filter((c) => pick === 'all' || c.app_version === pick), vs = [...new Set(D.crashes.map((c) => c.app_version ?? '?'))].sort((a, b) => vkey(b).localeCompare(vkey(a)));
  return `
  <div class="panel"><h2>לפי גרסה</h2>${vs.length ? `<table><thead><tr><th>גרסה</th><th class="n">קריסות</th><th class="n">פתיחות</th><th class="n">ל-100 פתיחות</th></tr></thead><tbody>
  ${vs.map((v) => { const s = stats(v); return `<tr><td>${esc(v)}</td><td class="n">${s.crashes}</td><td class="n">${s.opened}</td><td class="n">${fmt(s.crashRate, 1)}</td></tr>`; }).join('')}</tbody></table>` : '<div class="empty">אין קריסות. נשלחות רק ממי שהדליק ״שליחת דוחות קריסה״.</div>'}</div>
  <div class="section panel"><h2>האחרונות</h2>${list.length ? `<table><thead><tr><th>מתי</th><th>גרסה</th><th>מסך</th><th>שגיאה</th><th>מערכת</th></tr></thead><tbody>
  ${list.slice(0, 100).map((c) => `<tr><td class="mute small">${day(c.created_at)}</td><td>${esc(c.app_version)}</td><td>${esc(c.screen)}</td><td>${esc(c.message)}</td><td class="mute small">${esc(c.os)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">אין</div>'}</div>`;
};

sb.auth.onAuthStateChange((e) => { if (e === 'SIGNED_IN' && $('#app').hidden) start(); });
start();
