/*
 * Finanšu pārvaldnieks (BudzetsIMT)
 * Copyright (c) 2026 Mārtiņš Barons. Visas tiesības paturētas.
 * Skatīt LICENSE failu repozitorija saknē.
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, onSnapshot, setDoc, getDoc, getDocs, deleteDoc, collection, writeBatch } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult, onAuthStateChanged, signOut, deleteUser, reauthenticateWithPopup, initializeAuth, indexedDBLocalPersistence } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, CustomProvider, getToken as getAppCheckToken } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js';
import { CHANGELOG } from './changelog.js';

// Capacitor runtime + native Firebase Authentication plugin (bundler-free copies
// in js/, wired up via the import map in index.html). On the public web the
// plugin is inert — the native sign-in path is only used inside the Capacitor
// WebView, where window.open() based popups do not work.
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { FirebaseAppCheck } from '@capacitor-firebase/app-check';
import { LocalNotifications } from '@capacitor/local-notifications';

import { setStars } from './js/stars.js';
import { initI18n, getLang, setLang, t, SUPPORTED_LANGS, applyStaticTranslations, onLangChange, currentLocale } from './js/i18n.js';
initI18n();
applyStaticTranslations();
onLangChange(() => applyStaticTranslations());

/* ═══════════════════════════════════════════════════════════════
   1. KONFIGURĀCIJA — Firebase, App Check, versija, changelog
   Faila augšā glabājas visas galvenās konstantes.
   VERSION un CHANGELOG jāatjaunina KATRĀ izmaiņā.
   ═══════════════════════════════════════════════════════════════ */

// ---- Firebase config (embedded) ----
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyDNHrObS8v_US22wzuqKnAI_PuI7P1JVlw",
  authDomain: "budzets-c5d39.firebaseapp.com",
  projectId: "budzets-c5d39",
  storageBucket: "budzets-c5d39.firebasestorage.app",
  messagingSenderId: "862378422626",
  appId: "1:862378422626:web:6f7da765c63f158fd43c3b"
};

// ---- App Check (reCAPTCHA Enterprise) ----
// Šī atslēga ir publiska pēc dizaina — aizsardzība balstās uz domēna
// pārbaudi Google pusē, ne uz atslēgas slēpšanu.
const RECAPTCHA_SITE_KEY = '6LeK61gtAAAAABRdlySKloEkIl5F1mq-rQDmYPmx';

// ---- Version (atvasināta no changelog.js) ----
const VERSION = CHANGELOG[0].v;

/* ═══════════════════════════════════════════════════════════════
   2. PALĪGFUNKCIJAS UN STĀVOKLIS (state)
   Formatēšana (€), rēķinu/kredītu aprēķini, kategorijas,
   noklusējuma dati un mainīgais `state`, kas tur visu lietotnes info.
   ═══════════════════════════════════════════════════════════════ */

const fmt = n => '€ ' + (Number(n)||0).toLocaleString(currentLocale(),{minimumFractionDigits:2,maximumFractionDigits:2});
// Rounded, no-decimals version for the compact topbar pace indicator (full precision stays in the popover)
const fmtCompact = n => '€' + Math.round(Number(n)||0).toLocaleString(currentLocale(),{maximumFractionDigits:0});
// Tikai lasāmām summām bez "€ " (valūtas zīme ir atsevišķā <span class="eur">) un procentiem —
// vienā valodas formātā ar fmt(). <input type="number"> vērtības tam NEDRĪKST iet cauri (tur vajag punktu).
const fmtPlain = n => (Number(n)||0).toLocaleString(currentLocale(),{minimumFractionDigits:2,maximumFractionDigits:2});
const fmtPct = n => fmtPlain(n) + ' %';
// ---- Dialogi un toast (v1.46.0) — aizstāj pārlūka confirm()/alert() ----
// Dialogs tiek uzzīmēts atsevišķā slānī (#dlgRoot), lai to varētu atvērt arī virs jau atvērta
// modāļa (#modalRoot saturs tiek pārrakstīts). Atgriež Promise: askConfirm → true/false.
function openDialog(message, buttons){
  return new Promise(resolve=>{
    const back = document.createElement('div');
    back.className = 'dlg-back';
    const box = document.createElement('div');
    box.className = 'dlg'; box.setAttribute('role','alertdialog'); box.setAttribute('aria-modal','true');
    const p = document.createElement('p'); p.className = 'dlg-msg'; p.textContent = message;
    const actions = document.createElement('div'); actions.className = 'dlg-actions';
    let done = false;
    const prevFocus = document.activeElement;
    const finish = v => {
      if(done) return; done = true;
      document.removeEventListener('keydown', onKey, true);
      back.remove();
      try{ prevFocus && prevFocus.focus && prevFocus.focus(); }catch(e){}
      resolve(v);
    };
    const cancelVal = buttons.find(b=>b.cancel)?.value ?? false;
    function onKey(e){
      if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); finish(cancelVal); }
    }
    let primary = null;
    buttons.forEach(b=>{
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn dlg-btn' + (b.ghost?' ghost':'') + (b.danger?' dlg-danger':'');
      btn.textContent = b.label;
      btn.addEventListener('click', ()=>finish(b.value));
      actions.appendChild(btn);
      if(b.primary) primary = btn;
    });
    box.appendChild(p); box.appendChild(actions); back.appendChild(box);
    back.addEventListener('click', e=>{ if(e.target===back) finish(cancelVal); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(back);
    (primary || actions.lastChild).focus();
  });
}
function askConfirm(message, {okLabel, danger=false}={}){
  return openDialog(message, [
    { label: t('common.cancel'), value: false, ghost: true, cancel: true },
    { label: okLabel || t('dialog.ok'), value: true, danger, primary: !danger }
  ]);
}
function showAlert(message){
  return openDialog(message, [{ label: t('dialog.ok'), value: true, primary: true, cancel: true }]);
}
let toastTimer = null;
function toast(message, {undo, ms=6000}={}){
  let el = document.getElementById('toast');
  if(!el){ el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role','status'); document.body.appendChild(el); }
  clearTimeout(toastTimer);
  el.innerHTML = '';
  const span = document.createElement('span'); span.className = 'toast-msg'; span.textContent = message; el.appendChild(span);
  if(undo){
    const b = document.createElement('button'); b.type = 'button'; b.className = 'toast-undo'; b.textContent = t('toast.undo');
    b.addEventListener('click', ()=>{ clearTimeout(toastTimer); el.classList.remove('show'); undo(); });
    el.appendChild(b);
  }
  el.classList.add('show');
  toastTimer = setTimeout(()=>el.classList.remove('show'), ms);
}
function delToast(name, undo){ toast(t('toast.deleted', {name: name || t('common.no_name')}), {undo}); }
// Actual spent for a summing bill = sum of entries; for normal bill = its amount
function billSpent(b){
  if(b && b.type==='summing') return (b.entries||[]).reduce((s,e)=>s+(Number(e.amount)||0),0);
  return Number(b.amount)||0;
}
// Budget amount used in "Kopā rēķini" etc: summing bill with a limit uses the limit,
// unless actual spending has exceeded it — then the real spent amount is used instead.
function billAmount(b){
  if(b && b.type==='summing'){
    const lim = Number(b.limit);
    const spent = billSpent(b);
    if(lim>0) return Math.max(lim, spent);
    return spent;
  }
  return Number(b.amount)||0;
}
// Summing bills (fuel etc.) have no single deferred payment — each entry is money already
// spent at the time it was logged, so they're always treated as "paid" for totals/sorting.
function isBillPaid(b){ return b && b.type==='summing' ? true : !!b.paid; }
// Papildus (neregulāri, neprognozējami) ienākumi šim mēnesim — summējas klāt bāzes
// ienākumam (state.income) visos aprēķinos (Paliek, Vēl jāmaksā, tēriņu temps u.c.).
function extraIncomeTotal(){ return (state.extraIncome||[]).reduce((s,e)=>s+(Number(e.amount)||0),0); }
function totalIncome(){ return (Number(state.income)||0) + extraIncomeTotal(); }
// Reāli iztērētais TIEŠI šodien: parastam rēķinam — ja apzīmēts "Samaksāts" ŠODIEN
// (paidDate), summējošam rēķinam — epizodes ar šodienas datumu (tām jau ir savs datums).
function spentToday(){
  const today = todayStr();
  return (state.bills||[]).reduce((total,b)=>{
    if(b.type==='summing'){
      return total + (b.entries||[]).filter(e=>e.date===today).reduce((s,e)=>s+(Number(e.amount)||0),0);
    }
    return total + (b.paid && b.paidDate===today ? (Number(b.amount)||0) : 0);
  }, 0);
}
function todayStr(){ const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
// Stable random id for bills/reminders — lets reminders reference a bill across
// reorders, renames, and "Jauns mēnesis" resets (which only touch amount/paid/entries).
function genId(){ return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2,9); }
function goalById(id){ return (state.savingsGoals||[]).find(g=>g.id===id); }
// Aptuvenais atlikušais laiks/datums, balstīts uz ATLIKUŠAJIEM (vēl neapmaksātajiem)
// maksājumiem no ŠODIENAS — nevis fiksētu, izveides brīdī aprēķinātu datumu, jo izlaists
// maksājums mērķi nobīda uz priekšu (sk. lēmumu Nr.3 diskusijā par šo funkciju).
function goalProjectedEndDate(remainingInstallments){
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth()+Math.max(remainingInstallments,0), now.getDate());
  return next.getFullYear()+'-'+String(next.getMonth()+1).padStart(2,'0')+'-'+String(next.getDate()).padStart(2,'0');
}

// ---- Reminder date logic ----
// Linked reminders (billId set) store only a day-of-month ("day"); the actual due date
// is always computed against the REAL current calendar month, so it stays correct
// automatically after "Jauns mēnesis" without any extra bookkeeping.
function daysInMonth(year, month){ return new Date(year, month+1, 0).getDate(); } // month: 0-11
function reminderDueDate(r){
  if(r.billId){
    const day = Math.min(Math.max(parseInt(r.day,10)||1,1),31);
    const now = new Date();
    const clamped = Math.min(day, daysInMonth(now.getFullYear(), now.getMonth()));
    return now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0')+'-'+String(clamped).padStart(2,'0');
  }
  return r.date || '';
}
// Nākamā mēneša termiņš tam pašam day — izmanto, lai parādītu korektu "nākamreiz" datumu
// jau atrisinātam (apmaksātam) atgādinājumam, kura reminderDueDate() vēl rāda šo mēnesi.
function reminderNextMonthDueDate(r){
  if(!r.billId) return reminderDueDate(r);
  const day = Math.min(Math.max(parseInt(r.day,10)||1,1),31);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth()+1, 1);
  const clamped = Math.min(day, daysInMonth(next.getFullYear(), next.getMonth()));
  return next.getFullYear()+'-'+String(next.getMonth()+1).padStart(2,'0')+'-'+String(clamped).padStart(2,'0');
}
// 'overdue' | 'today' | 'upcoming' | null (no valid date)
function reminderStatus(r){
  const due = reminderDueDate(r);
  if(!due) return null;
  const today = todayStr();
  if(due < today) return 'overdue';
  if(due === today) return 'today';
  return 'upcoming';
}
function billById(id){ return (state.bills||[]).find(b=>b.id===id); }
// Bill-linked atgādinājums, kura rēķins jau atzīmēts "Samaksāts", šim ciklam
// tiek uzskatīts par atrisinātu (nerādās Šodien/Nokavēts, kamēr rēķins nav "atpazīmēts"
// vai nav sācies jauns mēnesis, kas paid atiestata uz false). Summējošiem rēķiniem
// (kuriem nav "paid" lauka vispār) šī pārbaude nekad neaktivizējas — bill.paid ir
// vienmēr falsy — tāpēc to atgādinājumi (ja tādi palikuši no laika pirms šī ierobežojuma)
// turpina rādīties tīri pēc datuma, bez izmaiņām.
function reminderIsResolved(r){
  if(!r.billId) return false;
  const b = billById(r.billId);
  return !!(b && b.paid);
}
function reminderDisplayName(r){
  if(r.billId){ const b = billById(r.billId); return b ? (b.name||t('common.no_name')) : (r.name || t('common.deleted_bill')); }
  return r.name || t('common.no_name');
}

// ---- Native paziņojumi priekš atgādinājumiem (tikai Android/iOS, ne web/PWA) ----
// LocalNotifications prasa skaitlisku id, bet mūsu genId() ģenerē teksta virkni —
// šī ir stabila 32-bit hash funkcija, kas no viena un tā paša r.id vienmēr atgriež
// to pašu skaitli (vajadzīgs, lai varētu atcelt/pārrakstīt konkrētu paziņojumu).
function reminderNotifId(id){
  let h = 0;
  const s = String(id);
  for(let i=0;i<s.length;i++){ h = ((h<<5)-h + s.charCodeAt(i))|0; }
  return Math.abs(h) || 1;
}

// Pieprasa paziņojumu atļauju vienreiz (ja vēl nav lūgta/atteikta) un pēc tam
// pilnībā pārplāno visus native paziņojumus atbilstoši pašreizējam state.reminders.
// Ar rēķinu saistīti atgādinājumi (billId+day) → atkārtojas katru mēnesi tajā
// pašā dienā (schedule.on), tāpat kā UI aprēķina due date pret reālo kalendāru.
// Brīvie atgādinājumi (date) → vienreizējs paziņojums tajā datumā.
async function scheduleReminderNotifications(){
  if(!IS_NATIVE) return;
  try {
    let perm = await LocalNotifications.checkPermissions();
    if(perm.display === 'prompt' || perm.display === 'prompt-with-rationale'){
      perm = await LocalNotifications.requestPermissions();
    }
    if(perm.display !== 'granted') return;

    const pending = await LocalNotifications.getPending();
    if(pending.notifications.length){
      await LocalNotifications.cancel({ notifications: pending.notifications.map(n=>({ id:n.id })) });
    }

    const [notifHour, notifMinute] = getReminderNotifTime().split(':').map(n=>parseInt(n,10));
    const notifications = [];
    (state.reminders||[]).filter(r=>r.active).forEach(r=>{
      const id = reminderNotifId(r.id);
      const title = t('notif.reminder_title');
      const body = reminderDisplayName(r);
      if(r.billId){
        const day = Math.min(Math.max(parseInt(r.day,10)||1,1),31);
        // Katra mēneša reālais garums atšķiras (28-31 diena). Native atkārtojošais
        // `on:{day}` trigeris VIENKĀRŠI NEKAD neuzdodas mēnešos, kam nav šīs dienas
        // (piem. 31. datums februārī/aprīlī/jūnijā/septembrī/novembrī) — tā vietā
        // ieplānojam vienreizējus paziņojumus tuvākajiem 2 mēnešiem, katru ar TO PAŠU
        // clamp loģiku, ko jau izmanto reminderDueDate() ekrānā. Šī funkcija tāpat tiek
        // pārsaukta pēc katras sinhronizācijas, tāpēc 2 mēnešu priekšstats ir droši
        // pietiekams, lai nekad neizsīktu starp diviem app palaišanas reizēm.
        const now = new Date();
        for(let m=0; m<2; m++){
          const clampedDay = Math.min(day, daysInMonth(now.getFullYear(), now.getMonth()+m));
          const at = new Date(now.getFullYear(), now.getMonth()+m, clampedDay, notifHour, notifMinute, 0);
          if(at.getTime() <= Date.now()) continue;
          notifications.push({ id: id+m, title, body, schedule: { at, allowWhileIdle:true } });
        }
      } else if(r.date){
        let at = new Date(r.date + 'T' + getReminderNotifTime() + ':00');
        if(isNaN(at)) return;
        // Ja izvēlētais laiks šodien jau pagājis (bet datums vēl nav pagātnē),
        // paziņo tuvākajā minūtē, nevis izlaiž pavisam — citādi lietotājs, kas
        // pievieno "šodienas" atgādinājumu pēc plkst. 9:00, paziņojumu nesaņemtu.
        const today = new Date(); today.setHours(0,0,0,0);
        const remDate = new Date(r.date + 'T00:00:00');
        if(at.getTime() <= Date.now()){
          if(remDate.getTime() === today.getTime()) at = new Date(Date.now() + 60000);
          else return; // datums pats ir pagātnē — neko nesūtām
        }
        notifications.push({ id, title, body, schedule: { at, allowWhileIdle:true } });
      }
    });
    if(notifications.length){
      await LocalNotifications.schedule({ notifications });
    }
  } catch(e){
    console.warn('Atgādinājumu paziņojumu plānošana neizdevās:', e);
  }
}
// Time-based credit progress from start/end dates. Returns null if dates missing/invalid.
function creditProgress(c){
  if(!c || !c.start || !c.end) return null;
  const s = new Date(c.start+'T00:00:00'), e = new Date(c.end+'T00:00:00'), now = new Date();
  if(isNaN(s) || isNaN(e) || e<=s) return null;
  const totalMs = e - s;
  const elapsedMs = Math.min(Math.max(now - s, 0), totalMs);
  const pct = totalMs>0 ? (elapsedMs/totalMs*100) : 0;
  // Months remaining (rounded up), 0 if past end
  const msRemaining = Math.max(e - now, 0);
  const monthsRemaining = Math.ceil(msRemaining / (1000*60*60*24*30.44));
  const totalMonths = Math.round(totalMs / (1000*60*60*24*30.44));
  const done = now >= e;
  return { pct: Math.min(pct,100), monthsRemaining, totalMonths, done };
}
// Default categories — now editable and stored in Firebase. 'cits' is protected (fallback).
const DEFAULT_CATEGORIES = [
  { key:'partika', name:'Pārtika', color:'#c76b5a' },
  { key:'ire', name:'Īre', color:'#5a8ca8' },
  { key:'komunalie', name:'Komunālie', color:'#4a7c59' },
  { key:'kredits', name:'Kredīts', color:'#8d6e8f' },
  { key:'transports', name:'Transports', color:'#c8923a' },
  { key:'abonementi', name:'Abonementi', color:'#5b7a99' },
  { key:'uzkrajumi', name:'Uzkrājumi', color:'#3f8f7a' },
  { key:'cits', name:'Cits', color:'#8a8576' },
];
const DEFAULT_CATEGORIES_EN = [
  { key:'partika', name:'Groceries', color:'#c76b5a' },
  { key:'ire', name:'Rent', color:'#5a8ca8' },
  { key:'komunalie', name:'Utilities', color:'#4a7c59' },
  { key:'kredits', name:'Credit', color:'#8d6e8f' },
  { key:'transports', name:'Transport', color:'#c8923a' },
  { key:'abonementi', name:'Subscriptions', color:'#5b7a99' },
  { key:'uzkrajumi', name:'Savings', color:'#3f8f7a' },
  { key:'cits', name:'Other', color:'#8a8576' },
];
// Keys/colors are identical across languages (they're data IDs, not UI text) — only
// `name` differs, so nothing that matches on `key` needs to know which language seeded it.
function defaultCategories(){ return structuredClone(getLang()==='en' ? DEFAULT_CATEGORIES_EN : DEFAULT_CATEGORIES); }
// Live lookups derived from state.categories
function catList(){ return (state.categories && state.categories.length) ? state.categories : defaultCategories(); }
function catName(key){ const c = catList().find(x=>x.key===key); return c ? c.name : 'Cits'; }
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
// Vienots aizsardzības punkts: jebkura kategorijas krāsa, kas nonāk DOM inline style
// atribūtā, vispirms iet caur šo — neatkarīgi no tā, vai tā nāk no color picker,
// JSON importa vai sinhronizācijas no citas ierīces (piem., ja tur nonāktu dati,
// kas apietu Firestore rules validāciju, piem. no vecākas app versijas).
function safeColor(c){ return (typeof c==='string' && HEX_COLOR_RE.test(c)) ? c : '#8a8576'; }
function catColor(key){ const c = catList().find(x=>x.key===key); return safeColor(c ? c.color : '#8a8576'); }

// Jauna konta/atiestatīta konta sākuma stāvoklis — APZINĀTI TUKŠS (bez demo rēķiniem/
// kredītiem/ienākuma). Iepriekš seit bija piemēra dati (algas summa + 4 rēķini +
// 3 kredīti), bet reāla testera atsauksme (2026-08-20): ar noklusējuma ienākumu
// nesakrītošas demo summas radīja mulsinošu, dažkārt SARKANU/negatīvu bilanci pašā
// pirmajā iespaidā, un lietotājam vēl bija manuāli jādzēš piemēra ieraksti, pirms
// varēja sākt reāli lietot. Kategorijas PALIEK (strukturāli noklusējumi, ne skaitliski
// dati — nekad nerada "mīnusā" pārsteigumu), tāpēc tās vienīgās sēj tālāk.
const DEFAULT = {
  income: 0,
  periodName: '',
  periodKey: '',
  creditAutoPay: false,
  bills: [],
  credits: [],
  categories: structuredClone(DEFAULT_CATEGORIES),
  reminders: [],
  extraIncome: [],
  salaryDay: null,
  savingsGoals: []
};
const DEFAULT_EN = {
  income: 0,
  periodName: '',
  periodKey: '',
  creditAutoPay: false,
  bills: [],
  credits: [],
  categories: structuredClone(DEFAULT_CATEGORIES_EN),
  reminders: [],
  extraIncome: [],
  salaryDay: null,
  savingsGoals: []
};
// Picked fresh at every seed point (not baked into a constant) so it also respects a
// language change made just before a brand-new account's first sign-in.
function defaultSeed(){ return structuredClone(getLang()==='en' ? DEFAULT_EN : DEFAULT); }

let state = structuredClone(defaultSeed());
let db, auth, docRef, roomId, applyingRemote=false, saveTimer=null, localDirty=false;
let lastSentJSON = null, pendingSnapshot = null, pendingReload = false;
let currentUser = null, snapshotUnsub = null, categoriesUnsub = null;
let creditsUnsub = null, extraIncomeUnsub = null, remindersUnsub = null;
let billsUnsub = null, savingsGoalsUnsub = null;
let lastSyncedCredits = [], lastSyncedExtraIncome = [], lastSyncedReminders = [];
let lastSyncedBills = [], lastSyncedSavingsGoals = [];
let pendingCreditsSnapshot = null, pendingExtraIncomeSnapshot = null, pendingRemindersSnapshot = null;
let pendingBillsSnapshot = null, pendingSavingsGoalsSnapshot = null;

const $ = id => document.getElementById(id);

// Reset ALL account-scoped in-memory caches — not just `state` — so a different user
// signing in within the same tab (no page reload) never inherits the previous account's
// data. Broader than an earlier fix that only reset `state`: also clears the debounced-save
// timer, every deferred pending*Snapshot, the sync diff baselines, and the archive cache,
// since any of these surviving a sign-out could leak/corrupt the next account's data (an
// orphaned pushNow() write landing in the new account's document, a deferred snapshot from
// the old account applied after the switch, stale archive entries shown before the new
// account's archive loads, etc.).
function resetAccountState(){
  clearTimeout(saveTimer); saveTimer = null;
  localDirty = false;
  lastSentJSON = null;
  pendingSnapshot = null;
  pendingCreditsSnapshot = null;
  pendingExtraIncomeSnapshot = null;
  pendingRemindersSnapshot = null;
  pendingBillsSnapshot = null;
  pendingSavingsGoalsSnapshot = null;
  lastSyncedCredits = [];
  lastSyncedExtraIncome = [];
  lastSyncedReminders = [];
  lastSyncedBills = [];
  lastSyncedSavingsGoals = [];
  archiveCache = [];
  archiveLoaded = false;
  state = structuredClone(defaultSeed());
}

/* ═══════════════════════════════════════════════════════════════
   3. FIREBASE — inicializācija, App Check, pieteikšanās/izrakstīšanās
   Šeit startē Firebase, notiek Google Sign-In, un tiek izveidots
   savienojums ar lietotāja datiem mākonī (Firestore sinhronizācija).
   ═══════════════════════════════════════════════════════════════ */

// ---- Firebase init + Google auth ----
const fbApp = initializeApp(FIREBASE_CONFIG);
// True inside the Capacitor WebView; false on the public web.
const IS_NATIVE = !!Capacitor.isNativePlatform();

// App Check IESLĒGTS KLIENTA PUSĒ (2026-08-13, Fāze 1) — pēc Billing konta pievienošanas
// un reCAPTCHA Enterprise API/IAM lomu apstiprināšanas Google Cloud Console.
// ROOT CAUSE ATRASTS UN ATRISINĀTS (2026-08-17, Firebase Support): `request.app` NAV
// derīgs lauks Firestore Security Rules `request` objektā (tas eksistē TIKAI Cloud
// Functions Callable kontekstā) — tāpēc rules līmeņa `appChecked()` NEKAD nevarēja
// strādāt un tika APZINĀTI atstāts neizmantots `firestore.rules`. Pareizais enforcement
// mehānisms Firestore priekš ir Firebase Console → App Check → APIs → Cloud Firestore
// "Enforce" poga (infrastruktūras līmenī, PIRMS pieprasījums sasniedz rules) — tas
// IESLĒGTS 2026-08-17. Sk. BUDZETSIMT_MASTER_INSTRUKCIJA.md faila sākuma 2026-08-17
// ierakstu pilnam aprakstam.
// NATIVE Play Integrity (2026-08-17, mēģinājums): @capacitor-firebase/app-check
// spraudnis (bundler-free kopija js/app-check/, tas pats modelis kā firebase-auth,
// CustomProvider bridge — oficiāli dokumentēts capawesome-team/capacitor-firebase
// integrācijas modelis) TIKA UZBŪVĒTS un ir kodā, BET reālā ierīces testā
// (2026-08-17) VIENMĒR atgriež `403 App attestation failed` no
// `exchangePlayIntegrityToken`, arī pēc pareiza debug keystore SHA-256 pievienošanas
// App Check konsolē. Hipotēze (NAV apstiprināta): Play Integrity servera puse
// pilnībā neatpazīst app, kas nekad nav bijis Play Console (reģistrācija vēl nav
// sākta). Rezultātā šis salauza reālu Firestore piekļuvi native app (App Check
// enforcement noraidīja placeholder tokenu) — tāpēc TAD bija PAGAIDĀM IZSLĒGTS.
// 2026-08-20: Play Console reģistrācija tagad IR pabeigta (app ieraksts
// `lv.mrbir.budzetsimt` eksistē), kas bija trūkstošais priekšnoteikums hipotēzei —
// atkārtoti IESLĒGTS izmēģināšanai internal testing būvējumā.
const NATIVE_APP_CHECK_PLAY_INTEGRITY = true;
// Kamēr karogs ir false, native platforma (Capacitor WebView, kas serverē no
// https://localhost) izmanto TIEŠI TO PAŠU ceļu, kas zemāk — `location.hostname`
// pārbaude jau dabiski aptver arī native gadījumu.
// appCheckReady: connectForUser() to nogaida PIRMS Firestore klausītāja atvēršanas.
// Bez tā initializeAppCheck() ir "fire-and-forget" — ja lietotājam jau ir saglabāta
// sesija, onAuthStateChanged var nostrādāt ātrāk nekā App Check tokena tīkla
// pieprasījums, un pirmais onSnapshot() pieprasījums aizceļo BEZ tokena — ar Enforce
// ieslēgtu tas nozīmētu tūlītēju noraidījumu Firebase infrastruktūras līmenī, no kā
// Firestore SDK pats no jauna nemēģina pieslēgties.
// Timeout (3s) nodrošina, ka lietotne netiek bloķēta, ja App Check pats nestrādā.
let appCheckReady = Promise.resolve();
try {
  if(IS_NATIVE && NATIVE_APP_CHECK_PLAY_INTEGRITY){
    const initPromise = FirebaseAppCheck.initialize().then(()=>{
      const provider = new CustomProvider({
        getToken: () => FirebaseAppCheck.getToken()
      });
      const appCheckInstance = initializeAppCheck(fbApp, {
        provider,
        isTokenAutoRefreshEnabled: true
      });
      return getAppCheckToken(appCheckInstance);
    }).catch(e=>{
      console.warn('App Check (native/Play Integrity) inicializācija neizdevās:', e);
    });
    appCheckReady = Promise.race([initPromise, new Promise(resolve=>setTimeout(resolve, 3000))]);
  } else {
    if(location.hostname === 'localhost' || location.hostname === '127.0.0.1'){
      self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    }
    const appCheckInstance = initializeAppCheck(fbApp, {
      provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY),
      isTokenAutoRefreshEnabled: true
    });
    const tokenPromise = getAppCheckToken(appCheckInstance).catch(e=>{
      console.warn('App Check tokena iegūšana neizdevās:', e);
    });
    appCheckReady = Promise.race([tokenPromise, new Promise(resolve=>setTimeout(resolve, 3000))]);
  }
} catch(e){
  // App Check kļūme nedrīkst apturēt lietotni, kamēr enforcement nav ieslēgts
  console.warn('App Check inicializācija neizdevās:', e);
}

// Offline atbalsts: IndexedDB lokālais kešs ļauj datiem palikt lasāmi/rediģējami
// bez interneta (SDK automātiski rindo rakstīšanas un nosūta tās, tiklīdz savienojums
// atgriežas). persistentMultipleTabManager, jo lietotājs var atvērt vairākas cilnes
// vienā pārlūkā — bez tā persistence strādātu tikai VIENĀ cilnē uzreiz. Ar drošu
// fallback uz parasto (tikai atmiņas) kešu, ja IndexedDB nav pieejams (piem., dažu
// pārlūku privātais režīms).
try {
  db = initializeFirestore(fbApp, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });
} catch(e){
  console.warn('Firestore offline persistence neizdevās, izmanto tikai-atmiņas kešu:', e);
  db = getFirestore(fbApp);
}
// In the WebView the native plugin performs Google sign-in; the web SDK is then
// told to persist its session in IndexedDB (sessionStorage/localStorage are
// unreliable there). On the public web default getAuth() behavior is used.
auth = IS_NATIVE ? initializeAuth(fbApp, { persistence: indexedDBLocalPersistence }) : getAuth(fbApp);
const provider = new GoogleAuthProvider();

// Native Google sign-in via the @capacitor-firebase/authentication plugin. Returns
// a web-SDK AuthCredential built from the native ID token; rejects if the user
// cancels or fails in the native account chooser. Only used on Android/iOS.
async function nativeGoogleCredential(){
  const res = await FirebaseAuthentication.signInWithGoogle();
  const idToken = res.credential && res.credential.idToken;
  if(!idToken) throw new Error(t('auth.google_not_confirmed'));
  return GoogleAuthProvider.credential(idToken);
}

$('signInBtn').addEventListener('click', async ()=>{
  $('gateErr').textContent = '';
  try {
    if(IS_NATIVE){
      // WebView path: window.open()-based popups and full-page redirects do not
      // work inside the Capacitor WebView, so sign in natively and bridge the
      // resulting ID token into the web SDK.
      await signInWithCredential(auth, await nativeGoogleCredential());
    } else {
      // Popup is Firebase's recommended flow — avoids the third-party storage
      // partitioning that breaks signInWithRedirect in Chrome M115+/Brave.
      await signInWithPopup(auth, provider);
    }
  } catch(e){
    if(IS_NATIVE){
      $('gateErr').textContent = t('auth.signin_failed', {msg: e?.message || e});
    } else if(e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment' || e.code === 'auth/cancelled-popup-request')){
      // Popup blocked or unsupported (e.g. some mobile PWAs) → fall back to redirect
      try { await signInWithRedirect(auth, provider); }
      catch(e2){ $('gateErr').textContent = t('auth.signin_failed', {msg: e2.message}); }
    } else if(e && e.code === 'auth/popup-closed-by-user'){
      // User closed the popup — no error message needed
    } else {
      $('gateErr').textContent = t('auth.signin_failed', {msg: e?.message || e});
    }
  }
});

// Still handle redirect result, in case the fallback redirect flow was used on web
if(!IS_NATIVE){
  getRedirectResult(auth).catch(e=>{
    if(e && e.code !== 'auth/no-auth-event'){ $('gateErr').textContent = t('auth.signin_error', {msg: e.message}); }
  });
}

// React to auth state changes
onAuthStateChanged(auth, user=>{
  if(user){
    currentUser = user;
    connectForUser(user.uid);
  } else {
    currentUser = null;
    // Reset in-memory state on sign-out so a different user signing in within the same
    // tab (no page reload) never inherits the previous account's data — otherwise the
    // "new user, no doc yet" branch in subscribeSnapshot() would push these stale
    // bills/credits/categories/etc. straight into the new account's Firestore document.
    resetAccountState();
    if(snapshotUnsub){ snapshotUnsub(); snapshotUnsub = null; }
    if(categoriesUnsub){ categoriesUnsub(); categoriesUnsub = null; }
    if(creditsUnsub){ creditsUnsub(); creditsUnsub = null; }
    if(extraIncomeUnsub){ extraIncomeUnsub(); extraIncomeUnsub = null; }
    if(remindersUnsub){ remindersUnsub(); remindersUnsub = null; }
    if(billsUnsub){ billsUnsub(); billsUnsub = null; }
    if(savingsGoalsUnsub){ savingsGoalsUnsub(); savingsGoalsUnsub = null; }
    $('app').classList.add('hidden');
    $('gate').classList.remove('hidden');
    $('modalRoot').innerHTML = ''; // close any open modal (e.g. Iestatījumi after account deletion)
    const splashEl = $('splash'); if(splashEl) splashEl.classList.add('hidden');
    if(window.__clearSplashWatchdog) window.__clearSplashWatchdog();
  }
});

async function connectForUser(uid){
  roomId = uid;
  docRef = doc(db, 'budgets', uid);
  $('gate').classList.add('hidden');
  $('app').classList.remove('hidden');
  const splashEl = $('splash'); if(splashEl) splashEl.classList.add('hidden');
  if(window.__clearSplashWatchdog) window.__clearSplashWatchdog();
  const nameEl = $('userName'); if(nameEl) nameEl.textContent = currentUser?.displayName || currentUser?.email || '';
  setSync('saving', t('drawer.sync_connecting'));
  loadArchive();

  await appCheckReady;
  if(roomId !== uid) return; // lietotājs izgājis/nomainījies, kamēr gaidījām tokenu
  subscribeSnapshot(uid, false);
  subscribeCategoriesSnapshot(uid);
  subscribeCreditsSnapshot(uid);
  subscribeExtraIncomeSnapshot(uid);
  subscribeRemindersSnapshot(uid);
  subscribeBillsSnapshot(uid);
  subscribeSavingsGoalsSnapshot(uid);
}

// isRetry: true, ja šis ir pašdziedinošais atkārtotais mēģinājums pēc permission-denied
// (sk. connectForUser augstāk) — ierobežo uz VIENU atkārtojumu, lai reāls piekļuves
// noraidījums (piem. izlogošanās starplaikā) neradītu bezgalīgu ciklu.
function subscribeSnapshot(uid, isRetry){
  if(snapshotUnsub){ snapshotUnsub(); }
  snapshotUnsub = onSnapshot(docRef, snap=>{
    if(snap.exists()){
      const d = snap.data();
      const incoming = {
        income: d.income ?? DEFAULT.income,
        periodName: d.periodName || '',
        periodKey: validMonthKey(d.periodKey) ? d.periodKey : '',
        creditAutoPay: d.creditAutoPay === true,
        bills: state.bills,
        credits: state.credits,
        categories: state.categories,
        reminders: state.reminders,
        extraIncome: state.extraIncome,
        salaryDay: (d.salaryDay !== undefined && d.salaryDay !== null) ? Number(d.salaryDay) : null,
        savingsGoals: state.savingsGoals
      };
      const incomingJSON = JSON.stringify({ income: incoming.income, periodName: incoming.periodName, salaryDay: incoming.salaryDay, periodKey: incoming.periodKey || null, creditAutoPay: incoming.creditAutoPay });
      if(incomingJSON === lastSentJSON){ setSync('ok', t('sync.synced')); return; }
      // localDirty: kamēr lokālā izmaiņa vēl nav veiksmīgi nosūtīta uz Firestore (600ms
      // debounce + pats setDoc), NEKAD nepārrakstīt state ar ienākošo snapshot — tas ir
      // veca datu kopija, kas šo lokālo izmaiņu vēl neredz. Pretējā gadījumā jauns ieraksts
      // (piem. atgādinājums) uzmirgo un momentā pazūd. isEditingActive() vien nepietiek, jo
      // tā pārbauda tikai fokusu — modālis var jau būt aizvērts, kad snapshot pienāk.
      if(isEditingActive() || localDirty){ pendingSnapshot = incoming; setSync('ok', t('sync.synced')); return; }
      applyRemote(incoming);
    } else {
      // New user: start with empty-ish defaults (no personal data). `categories`/`credits`/
      // `extraIncome`/`reminders`/`bills`/`savingsGoals` NAV šeit — tos pārvalda savi
      // neatkarīgie subkolekciju klausītāji.
      const incoming = { income: 0, periodName: '', periodKey: '', creditAutoPay: false, bills: state.bills, credits: state.credits, categories: state.categories, reminders: state.reminders, extraIncome: state.extraIncome, salaryDay: null, savingsGoals: state.savingsGoals };
      // Tas pats drošības aizsargs, ko izmanto "dokuments eksistē" zars augstāk — šis
      // zars var nostrādāt arī tad, ja galvenais dokuments tiek dzēsts KAMĒR lietotājs
      // aktīvi rediģē (piem. paralēla konta dzēšana citā cilnē) — bez šī tas uzreiz
      // pārrakstītu viņa nesaglabātās izmaiņas ar tukšiem noklusējumiem.
      if(isEditingActive() || localDirty){ pendingSnapshot = incoming; setSync('ok', t('sync.synced')); return; }
      state = incoming;
      render(); pushNow();
    }
  }, err=>{
    setSync('err', t('sync.error', {code: err.code}));
    if(err.code === 'permission-denied' && !isRetry){
      // Ja App Check tokens paspēja piesaistīties tikai PĒC šī pieprasījuma (sacensība
      // ar onAuthStateChanged), Firestore klausītājs pats no jauna nepieslēgsies —
      // vienu reizi mēģinām atjaunot pēc īsas pauzes.
      setTimeout(()=>{ if(currentUser && currentUser.uid === uid) subscribeSnapshot(uid, true); }, 2000);
    }
  });
}

// Kategoriju subkolekcija (budgets/{uid}/categories/{key}) — atsevišķs klausītājs no
// galvenā dokumenta. Kategorijas migrētas prom no state.categories masīva uz Firestore
// apakškolekciju, lai rules varētu validēt katru kategoriju atsevišķi (pa dokumentam),
// nevis nedrošo masīva-izmēra-tikai pārbaudi. DROŠI BEZ localDirty/pendingSnapshot
// aizsardzības, kas vajadzīga galvenajam dokumentam: kategoriju redaktors
// (openCategoriesModal) rediģē LOKĀLU `draft[]` kopiju un commito visu uzreiz TIKAI uz
// "Saglabāt" klikšķi — ienākošs attālais snapshot nekad neredz pusē-rediģētu stāvokli,
// tāpēc var droši pārrakstīt state.categories jebkurā brīdī.
function subscribeCategoriesSnapshot(uid, isRetry){
  if(categoriesUnsub){ categoriesUnsub(); }
  categoriesUnsub = onSnapshot(collection(db, 'budgets', uid, 'categories'), snap=>{
    let cats = snap.docs.map(d=>({ key: d.id, ...d.data() }));
    if(cats.length===0){
      // Jauns lietotājs VAI vēl nemigrēti veci dati — sēj noklusējuma kategorijas.
      cats = defaultCategories();
      seedCategories(uid, cats);
    } else {
      // Backfill lietotājiem, kas sinhronizējuši PIRMS kāda no PAŠREIZĒJĀM noklusējuma
      // kategorijām tika ieviesta — diff pret VISU noklusējuma sarakstu (nevis vienu
      // burtiski hardkodētu atslēgu), lai jebkura NĀKAMĀ jauna noklusējuma kategorija
      // automātiski nonāktu arī pie esošajiem kontiem, bez vajadzības pievienot vēl vienu
      // manuālu backfill zaru katru reizi, kad saraksts paplašinās.
      const existingKeys = new Set(cats.map(c=>c.key));
      const missing = defaultCategories().filter(c=>!existingKeys.has(c.key));
      if(missing.length){
        cats = cats.concat(missing);
        seedCategories(uid, missing);
      }
    }
    state.categories = cats;
    render();
  }, err=>{
    console.error('Kļūda ielādējot kategorijas:', err);
    // Tas pats pašdziedinošais atkārtojums, ko izmanto subscribeSnapshot() — visi 7
    // klausītāji startē uzreiz pēc tā paša appCheckReady, tāpēc vienlīdz pakļauti tai
    // pašai App Check tokena sacensībai, ne tikai galvenais dokuments.
    if(err.code === 'permission-denied' && !isRetry){
      setTimeout(()=>{ if(currentUser && currentUser.uid === uid) subscribeCategoriesSnapshot(uid, true); }, 2000);
    }
  });
}

// credits/extraIncome subkolekcijas — atšķirībā no categories, šie saraksti TIEK dzīvi
// rediģēti (katra rakstzīme/klikšķis, sk. syncListSubcollection komentāru), tāpēc VAJAG
// to pašu localDirty/isEditingActive() atliktā-snapshot aizsardzību, kas jau strādā
// galvenajam dokumentam (subscribeSnapshot augstāk) — pretējā gadījumā cita ierīce/cilne
// varētu pārrakstīt tikko ievadītu, vēl nenosūtītu izmaiņu. Atliktais snapshot pielietots
// vai nu nākamajā veiksmīgajā pushNow() (sk. turpat), vai focusout handlerī zemāk.
function subscribeCreditsSnapshot(uid, isRetry){
  if(creditsUnsub){ creditsUnsub(); }
  creditsUnsub = onSnapshot(collection(db, 'budgets', uid, 'credits'), snap=>{
    const list = snap.docs.map(d=>({ id: d.id, ...d.data() })).sort((a,b)=>(a.order??0)-(b.order??0));
    // Seed the diff baseline from every remote snapshot (not just after a successful local
    // push) — otherwise a delete as the FIRST edit of a session diffs against an empty
    // lastSyncedCredits, so syncListSubcollection() never issues a batch.delete() for it and
    // the "deleted" item silently survives in Firestore, reappearing on next reload.
    lastSyncedCredits = structuredClone(list);
    if(isEditingActive() || localDirty){ pendingCreditsSnapshot = list; return; }
    state.credits = list; render();
  }, err=>{
    console.error('Kļūda ielādējot kredītus:', err);
    if(err.code === 'permission-denied' && !isRetry){
      setTimeout(()=>{ if(currentUser && currentUser.uid === uid) subscribeCreditsSnapshot(uid, true); }, 2000);
    }
  });
}

function subscribeExtraIncomeSnapshot(uid, isRetry){
  if(extraIncomeUnsub){ extraIncomeUnsub(); }
  extraIncomeUnsub = onSnapshot(collection(db, 'budgets', uid, 'extraIncome'), snap=>{
    const list = snap.docs.map(d=>({ id: d.id, ...d.data() })).sort((a,b)=>(a.order??0)-(b.order??0));
    // See subscribeCreditsSnapshot() comment — seeds the delete-diff baseline from every
    // remote snapshot, not just after a successful local push.
    lastSyncedExtraIncome = structuredClone(list);
    if(isEditingActive() || localDirty){ pendingExtraIncomeSnapshot = list; return; }
    state.extraIncome = list; render();
  }, err=>{
    console.error('Kļūda ielādējot papildu ienākumus:', err);
    if(err.code === 'permission-denied' && !isRetry){
      setTimeout(()=>{ if(currentUser && currentUser.uid === uid) subscribeExtraIncomeSnapshot(uid, true); }, 2000);
    }
  });
}

function subscribeRemindersSnapshot(uid, isRetry){
  if(remindersUnsub){ remindersUnsub(); }
  remindersUnsub = onSnapshot(collection(db, 'budgets', uid, 'reminders'), snap=>{
    const list = snap.docs.map(d=>({ id: d.id, ...d.data() })).sort((a,b)=>(a.order??0)-(b.order??0));
    // See subscribeCreditsSnapshot() comment — seeds the delete-diff baseline from every
    // remote snapshot, not just after a successful local push.
    lastSyncedReminders = structuredClone(list);
    if(isEditingActive() || localDirty){ pendingRemindersSnapshot = list; return; }
    state.reminders = list; render(); scheduleReminderNotifications();
  }, err=>{
    console.error('Kļūda ielādējot atgādinājumus:', err);
    if(err.code === 'permission-denied' && !isRetry){
      setTimeout(()=>{ if(currentUser && currentUser.uid === uid) subscribeRemindersSnapshot(uid, true); }, 2000);
    }
  });
}

function subscribeBillsSnapshot(uid, isRetry){
  if(billsUnsub){ billsUnsub(); }
  billsUnsub = onSnapshot(collection(db, 'budgets', uid, 'bills'), snap=>{
    const list = snap.docs.map(d=>({ id: d.id, ...d.data() })).sort((a,b)=>(a.order??0)-(b.order??0));
    // See subscribeCreditsSnapshot() comment — seeds the delete-diff baseline from every
    // remote snapshot, not just after a successful local push.
    lastSyncedBills = structuredClone(list);
    if(isEditingActive() || localDirty){ pendingBillsSnapshot = list; return; }
    state.bills = list; render();
  }, err=>{
    console.error('Kļūda ielādējot rēķinus:', err);
    if(err.code === 'permission-denied' && !isRetry){
      setTimeout(()=>{ if(currentUser && currentUser.uid === uid) subscribeBillsSnapshot(uid, true); }, 2000);
    }
  });
}

function subscribeSavingsGoalsSnapshot(uid, isRetry){
  if(savingsGoalsUnsub){ savingsGoalsUnsub(); }
  savingsGoalsUnsub = onSnapshot(collection(db, 'budgets', uid, 'savingsGoals'), snap=>{
    const list = snap.docs.map(d=>({ id: d.id, ...d.data() })).sort((a,b)=>(a.order??0)-(b.order??0));
    // See subscribeCreditsSnapshot() comment — seeds the delete-diff baseline from every
    // remote snapshot, not just after a successful local push.
    lastSyncedSavingsGoals = structuredClone(list);
    if(isEditingActive() || localDirty){ pendingSavingsGoalsSnapshot = list; return; }
    state.savingsGoals = list; render();
  }, err=>{
    console.error('Kļūda ielādējot uzkrājuma mērķus:', err);
    if(err.code === 'permission-denied' && !isRetry){
      setTimeout(()=>{ if(currentUser && currentUser.uid === uid) subscribeSavingsGoalsSnapshot(uid, true); }, 2000);
    }
  });
}

// Vienkāršs batch-raksts jaunām/trūkstošām kategorijām (seed/backfill gadījumi augstāk).
async function seedCategories(uid, cats){
  try {
    const batch = writeBatch(db);
    cats.forEach(c=>{ batch.set(doc(db, 'budgets', uid, 'categories', c.key), { name: c.name, color: safeColor(c.color) }); });
    await batch.commit();
  } catch(e){
    console.error('Kļūda sējot noklusējuma kategorijas:', e);
  }
}

// Batch-raksta pilnu kategoriju saraksta izmaiņu (pievienots/rediģēts/dzēsts) kā vienu
// atomāru writeBatch — izsaukts TIKAI no apzinātas "Saglabāt" darbības (categoriju
// redaktors, JSON imports), nevis no scheduleSave() debounce ķēdes.
async function saveCategoriesBatch(oldList, newList){
  const batch = writeBatch(db);
  const oldKeys = new Set((oldList||[]).map(c=>c.key));
  const newKeys = new Set(newList.map(c=>c.key));
  oldKeys.forEach(key=>{ if(!newKeys.has(key)) batch.delete(doc(db, 'budgets', roomId, 'categories', key)); });
  newList.forEach(c=>{ batch.set(doc(db, 'budgets', roomId, 'categories', c.key), { name: c.name, color: safeColor(c.color) }); });
  await batch.commit();
}

// Vispārīgs diff-batch sinhronizētājs sarakstiem, kas TIEK dzīvi rediģēti (atšķirībā no
// categories, kam ir "draft, saglabā uz klikšķi" modelis) — izmanto `pushNow()` katrai
// debounced saglabāšanai, lai `credits`/`extraIncome` subkolekcijas paliktu sinhronā ar
// `state.X`. `order` (masīva pozīcija rakstīšanas brīdī) ierakstīts katram dokumentam, lai
// `credits` vilkšanas-pārkārtošana un `extraIncome` pievienošanas secība saglabātos —
// subkolekcijai nav iebūvētas secības, tāpēc tā VIENMĒR jāatvasina no pašreizējās
// `state.X` masīva kārtības, nevis jāuztur atsevišķi.
async function syncListSubcollection(listName, oldList, newList){
  const batch = writeBatch(db);
  const oldIds = new Set((oldList||[]).map(x=>x.id));
  const newIds = new Set(newList.map(x=>x.id));
  oldIds.forEach(id=>{ if(!newIds.has(id)) batch.delete(doc(db, 'budgets', roomId, listName, id)); });
  newList.forEach((item,i)=>{
    const { id, ...rest } = item;
    batch.set(doc(db, 'budgets', roomId, listName, id), { ...rest, order: i });
  });
  await batch.commit();
}



function applyRemote(incoming){
  applyingRemote = true;
  state = incoming;
  render();
  applyingRemote = false;
  pendingSnapshot = null;
  setSync('ok', t('sync.synced'));
  scheduleReminderNotifications();
}

// Permanently deletes all Firestore data for a user: the archive subcollection
// docs, then the main budgets/{uid} document. Does NOT touch the Auth account —
// that's a separate step (see deleteAccountBtn handler) since it can fail with
// auth/requires-recent-login and needs its own retry path.
async function deleteAllUserData(uid){
  for(const sub of ['archive', 'categories', 'credits', 'extraIncome', 'reminders', 'bills', 'savingsGoals']){
    const snap = await getDocs(collection(db, 'budgets', uid, sub));
    await Promise.all(snap.docs.map(d => deleteDoc(d.ref)));
  }
  await deleteDoc(doc(db, 'budgets', uid));
}

// True if focus is in a bill/credit/income input on the main view (not the archive modal)
function isEditingActive(){
  const el = document.activeElement;
  if(!el) return false;
  if(el.closest && el.closest('#modalRoot')) return true; // archive editor open
  return !!(el.closest && el.closest('#billsList, #creditsList, #extraIncomeList')) || el.id==='income';
}

// When the user leaves a field, apply any deferred remote update
document.addEventListener('focusout', ()=>{
  setTimeout(()=>{
    if(pendingSnapshot && !isEditingActive() && !localDirty){
      applyRemote(pendingSnapshot);
    }
    if(pendingCreditsSnapshot && !isEditingActive() && !localDirty){
      state.credits = pendingCreditsSnapshot; pendingCreditsSnapshot = null; render();
    }
    if(pendingExtraIncomeSnapshot && !isEditingActive() && !localDirty){
      state.extraIncome = pendingExtraIncomeSnapshot; pendingExtraIncomeSnapshot = null; render();
    }
    if(pendingRemindersSnapshot && !isEditingActive() && !localDirty){
      state.reminders = pendingRemindersSnapshot; pendingRemindersSnapshot = null; render();
    }
    if(pendingBillsSnapshot && !isEditingActive() && !localDirty){
      state.bills = pendingBillsSnapshot; pendingBillsSnapshot = null; render();
    }
    if(pendingSavingsGoalsSnapshot && !isEditingActive() && !localDirty){
      state.savingsGoals = pendingSavingsGoalsSnapshot; pendingSavingsGoalsSnapshot = null; render();
    }
    if(pendingReload && !isEditingActive()){
      window.location.reload();
    }
  }, 150);
});

function setSync(cls, text){
  const dot = $('syncDot');
  dot.className = 'dot ' + cls;
  $('syncText').textContent = text;
}

function scheduleSave(){
  if(applyingRemote) return;
  localDirty = true;
  setSync('saving', t('sync.saving'));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(pushNow, 600);
}

async function pushNow(){
  try {
    // 1. STINGRĀ DATU SANITIZĀCIJA (lai atbilstu firebase.rules)
    const safeIncome = Math.min(Math.max(Number(state.income) || 0, 0), 1000000);
    const safePeriodName = String(state.periodName || '').slice(0, 60);

    // Kategorijas kopš šīs versijas dzīvo budgets/{uid}/categories/{key} subkolekcijā
    // (sk. saveCategoriesBatch/subscribeCategoriesSnapshot), NEVIS šī dokumenta laukā —
    // tāpēc te vairs netiek sanitizētas/sūtītas.

    // Atgādinājumiem jābūt tieši 7 laukiem un korektam datumam/dienai
    const safeReminders = (state.reminders || []).map(r => {
      let parsedDay = parseInt(r.day, 10);
      return {
        id: r.id ? String(r.id).slice(0, 40) : genId(),
        billId: (r.billId !== undefined && r.billId !== null) ? String(r.billId).slice(0, 40) : null,
        name: r.name ? String(r.name).slice(0, 80) : '',
        day: (!isNaN(parsedDay) && parsedDay >= 1 && parsedDay <= 31) ? parsedDay : null,
        date: (r.date !== undefined && r.date !== null) ? String(r.date).slice(0, 10) : null,
        active: r.active !== undefined ? Boolean(r.active) : true,
        dismissedFor: (r.dismissedFor !== undefined && r.dismissedFor !== null) ? String(r.dismissedFor).slice(0, 10) : null
      };
    }).slice(0, 50);

    // Papildus ienākumiem jābūt tieši 4 laukiem, pareiziem tipiem (analoģiski reminders)
    const safeExtraIncome = (Array.isArray(state.extraIncome) ? state.extraIncome : []).slice(0, 100).map(e => ({
      id: e.id ? String(e.id).slice(0, 40) : genId(),
      name: String(e.name || '').slice(0, 120),
      amount: Math.min(Math.max(Number(e.amount) || 0, 0), 1000000),
      date: String(e.date || '').slice(0, 10)
    }));

    // Rēķinu un kredītu sanitizācija (2026-08-10) — pēc tā paša principa, kā jau tiek
    // darīts categories/reminders: piespiežam pareizus tipus, lai UI kļūda (piem., amount
    // kā teksts) nevarētu nokļūt Firebase un salauzt aprēķinus. SVARĪGI: limit/monthly ir
    // NEOBLIGĀTI lauki ar nozīmi "nav iestatīts" (atšķiras no "iestatīts uz 0" —
    // sk. kredīta "Mēneša maksājums" lauku, kas rāda tukšu vietu vs "0"), tāpēc, ja lauks
    // nebija klāt, to arī NEPIEVIENOJAM, nevis piespiežam uz 0.
    const safeBills = (Array.isArray(state.bills) ? state.bills : []).slice(0, 200).map(b => {
      const out = {
        id: String(b.id || genId()),
        name: String(b.name || '').slice(0, 120),
        amount: Number(b.amount) || 0,
        cat: String(b.cat || 'cits').slice(0, 20)
      };
      if (b.goalId !== undefined && b.goalId !== null) out.goalId = String(b.goalId).slice(0, 40);
      if (b.type === 'summing') {
        out.type = 'summing';
        out.entries = (Array.isArray(b.entries) ? b.entries : []).slice(0, 200).map(e => ({
          amount: Number(e.amount) || 0,
          note: String(e.note || '').slice(0, 200),
          date: String(e.date || '').slice(0, 10)
        }));
        if (b.limit !== undefined && b.limit !== null && b.limit !== '') out.limit = Number(b.limit) || 0;
      } else {
        out.paid = Boolean(b.paid);
        if (out.paid && b.paidDate) out.paidDate = String(b.paidDate).slice(0, 10);
      }
      return out;
    });
    const safeCredits = (Array.isArray(state.credits) ? state.credits : []).slice(0, 100).map(c => {
      const out = {
        id: c.id ? String(c.id).slice(0, 40) : genId(),
        name: String(c.name || '').slice(0, 120),
        amount: Number(c.amount) || 0
      };
      if (c.monthly !== undefined && c.monthly !== null && c.monthly !== '') out.monthly = Number(c.monthly) || 0;
      if (c.start) out.start = String(c.start).slice(0, 10);
      if (c.end) out.end = String(c.end).slice(0, 10);
      return out;
    });

    // Uzkrājuma mērķiem jābūt tieši 9 laukiem, pareiziem tipiem (analoģiski reminders/extraIncome)
    const safeSavingsGoals = (Array.isArray(state.savingsGoals) ? state.savingsGoals : []).slice(0, 50).map(g => ({
      id: g.id ? String(g.id).slice(0, 40) : genId(),
      name: String(g.name || '').slice(0, 120),
      targetAmount: Math.min(Math.max(Number(g.targetAmount) || 0, 0), 1000000),
      months: Number(g.months) || 0,
      monthlyAmount: Math.min(Math.max(Number(g.monthlyAmount) || 0, 0), 1000000),
      billId: (g.billId !== undefined && g.billId !== null) ? String(g.billId).slice(0, 40) : null,
      paidInstallments: Math.min(Math.max(Number(g.paidInstallments) || 0, 0), 200),
      achieved: Boolean(g.achieved),
      achievedAt: (g.achievedAt !== undefined && g.achievedAt !== null) ? String(g.achievedAt).slice(0, 10) : null
    }));

    // Sagatavojam tīru sūtījumu. `credits`/`extraIncome`/`reminders`/`bills`/`savingsGoals`
    // kopš šīs versijas dzīvo budgets/{uid}/{list}/{id} subkolekcijās (sk.
    // syncListSubcollection), NEVIS šī dokumenta laukos — tāpēc te vairs netiek iekļauti.
    // Galvenajā dokumentā tagad paliek TIKAI skalārie lauki.
    const payload = {
      income: safeIncome,
      periodName: safePeriodName,
      updated: Date.now()
    };
    // salaryDay ir neobligāts (analoģiski periodName) — ja nav iestatīts, lauku VISPĀR
    // nesūtām, nevis sūtām null (Firestore rules validē to kā skaitli 1-31).
    if(state.salaryDay !== undefined && state.salaryDay !== null && state.salaryDay !== ''){
      payload.salaryDay = Math.min(Math.max(parseInt(state.salaryDay,10)||1, 1), 31);
    }
    // periodKey — kuru kalendāro mēnesi attēlo pašreizējie (nearhivētie) dati. Neobligāts
    // lauks (veciem kontiem vēl nav): ja trūkst, vienreiz atvasinām un saglabājam, lai
    // turpmāk tas būtu STABILS un nebūtu jāmin no arhīva (sk. resolveLivePeriodKey()).
    const pk = resolveLivePeriodKey(true);
    if(pk){ payload.periodKey = pk; state.periodKey = pk; }
    // Sūtām tikai ieslēgtu — trūkstošs lauks nozīmē "izslēgts".
    if(state.creditAutoPay) payload.creditAutoPay = true;

    lastSentJSON = JSON.stringify({
      income: payload.income,
      periodName: payload.periodName,
      salaryDay: payload.salaryDay ?? null,
      periodKey: payload.periodKey ?? null,
      creditAutoPay: payload.creditAutoPay === true
    });

    // 2. SŪTĀM UZ MĀKONI
    await Promise.all([
      setDoc(docRef, payload),
      syncListSubcollection('credits', lastSyncedCredits, safeCredits),
      syncListSubcollection('extraIncome', lastSyncedExtraIncome, safeExtraIncome),
      syncListSubcollection('reminders', lastSyncedReminders, safeReminders),
      syncListSubcollection('bills', lastSyncedBills, safeBills),
      syncListSubcollection('savingsGoals', lastSyncedSavingsGoals, safeSavingsGoals)
    ]);
    lastSyncedCredits = safeCredits;
    lastSyncedExtraIncome = safeExtraIncome;
    lastSyncedReminders = safeReminders;
    lastSyncedBills = safeBills;
    lastSyncedSavingsGoals = safeSavingsGoals;

    localDirty = false;
    setSync('ok', t('sync.synced'));
    scheduleReminderNotifications();

    if(pendingSnapshot && !isEditingActive()){
      applyRemote(pendingSnapshot);
    }
    if(pendingCreditsSnapshot && !isEditingActive()){
      state.credits = pendingCreditsSnapshot; pendingCreditsSnapshot = null; render();
    }
    if(pendingExtraIncomeSnapshot && !isEditingActive()){
      state.extraIncome = pendingExtraIncomeSnapshot; pendingExtraIncomeSnapshot = null; render();
    }
    if(pendingRemindersSnapshot && !isEditingActive()){
      state.reminders = pendingRemindersSnapshot; pendingRemindersSnapshot = null; render();
    }
    if(pendingBillsSnapshot && !isEditingActive()){
      state.bills = pendingBillsSnapshot; pendingBillsSnapshot = null; render();
    }
    if(pendingSavingsGoalsSnapshot && !isEditingActive()){
      state.savingsGoals = pendingSavingsGoalsSnapshot; pendingSavingsGoalsSnapshot = null; render();
    }
  } catch(e){
    console.error('Kļūda saglabājot datus Firebase:', e);
    setSync('err', t('sync.save_failed'));
    // Ja neatiestatām, localDirty paliek `true` uz visiem laikiem — visi turpmākie
    // onSnapshot klausītāji uzskata šo klientu par "vidū rediģēšanā" un mūžīgi atliek
    // ienākošos attālinātos atjauninājumus. Nākamais scheduleSave() jebkurā gadījumā to
    // atkal uzstādīs uz `true`, ja lietotājs turpina rediģēt.
    localDirty = false;
  }
}

/* ═══════════════════════════════════════════════════════════════
   4. ATTĒLOŠANA (rendering) — Budžeta sadaļa
   Zīmē rēķinu sarakstu, kopsummas (alga/paliek/jāmaksā),
   progresa joslu un kategoriju donut diagrammu.
   ═══════════════════════════════════════════════════════════════ */

// ---- Rendering ----
function catOptions(sel){ return catList().map(c=>`<option value="${c.key}"${c.key===sel?' selected':''}>${escapeHtml(c.name)}</option>`).join(''); }
function escapeHtml(s){ return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

// Which summing bills have their entries list collapsed. Index-based and
// intentionally not persisted — resets on reload, same as any accordion UI.
const collapsedBills = new Set();
// Filtrs "paslēpt samaksātos" (v1.46.1) — tikai skats šajā ierīcē, summas un aprēķinus nemaina.
// Summējošie rēķini netiek slēpti: isBillPaid() tos uzskata par samaksātiem, bet tajos vēl krāj epizodes.
let hidePaidBills = localStorage.getItem('hidePaidBills') === '1';

// ---- Working month label (shown next to "Rēķini", editable) ----
function currentPeriodLabel(){ return (state.periodName||'').trim() || monthLabel(liveMonthKey()); }
function renderPeriodLabel(){ const el = $('periodLabel'); if(el) el.textContent = '· ' + currentPeriodLabel(); }
function openPeriodLabelEdit(){
  const span = $('periodLabel'), input = $('periodLabelInput');
  if(!span || !input) return;
  input.value = (state.periodName||'').trim() || currentPeriodLabel();
  span.classList.add('hidden');
  input.classList.remove('hidden');
  input.focus(); input.select();
}
function closePeriodLabelEdit(save){
  const span = $('periodLabel'), input = $('periodLabelInput');
  if(!span || !input) return;
  if(save){
    const val = input.value.trim().slice(0,60);
    if(val !== (state.periodName||'').trim()){ state.periodName = val; scheduleSave(); }
  }
  renderPeriodLabel();
  input.classList.add('hidden');
  span.classList.remove('hidden');
}
$('periodLabel').addEventListener('click', openPeriodLabelEdit);
$('periodLabel').addEventListener('keydown', e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); openPeriodLabelEdit(); } });
$('periodLabelInput').addEventListener('blur', ()=>closePeriodLabelEdit(true));
$('periodLabelInput').addEventListener('keydown', e=>{
  if(e.key==='Enter'){ e.preventDefault(); e.target.blur(); }
  if(e.key==='Escape'){ e.preventDefault(); closePeriodLabelEdit(false); }
});

function render(){
  renderPeriodLabel();
  const income = totalIncome();
  $('income').value = state.income;
  renderExtraIncome();
  const list = $('billsList'); list.innerHTML='';
  let hiddenPaidCount = 0;
  (state.bills||[]).forEach((b,i)=>{
    if(hidePaidBills && b.paid && b.type!=='summing'){ hiddenPaidCount++; return; }
    const amt = billAmount(b);
    const pct = income>0 ? (amt/income*100) : 0;
    const isSum = b.type==='summing';
    const spent = isSum ? billSpent(b) : 0;
    const lim = isSum ? (Number(b.limit)||0) : 0;
    const row = document.createElement('div');
    row.className='bill' + (b.paid?' paid':'') + (isSum?' summing':''); row.dataset.cat=b.cat||'cits'; row.dataset.idx=i;
    const amountCell = isSum
      ? `<div class="amount-wrap"><span class="eur">€</span><span class="amount amount-ro" title="${lim>0?t('bills.planned_limit_title'):t('bills.sum_from_entries_title')}">${fmtPlain(amt)}</span><button class="add-entry" data-addentry="${i}" title="${t('bills.add_entry_title')}">+</button></div>`
      : `<div class="amount-wrap"><span class="eur">€</span><span class="amount amount-ro">${fmtPlain(b.amount)}</span></div>`;
    const billName = (b.name||'').trim();
    row.innerHTML = `
      <div class="drag-handle" data-drag="${i}" title="${t('bills.drag_title')}" aria-label="${t('bills.move_aria')}" style="border-left-color:${catColor(b.cat||'cits')}">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>
      </div>
      ${isSum
        ? `<div class="pay-check pay-check-auto pay-check-meter" title="${t('bills.summing_auto_title')}${lim>0?' · '+fmtPct(spent/lim*100):''}">${lim>0
            ? `<svg class="pc-ring${spent>lim?' over':''}" viewBox="0 0 24 24" fill="none"><circle class="pc-track" cx="12" cy="12" r="9"/><circle class="pc-arc" cx="12" cy="12" r="9" transform="rotate(-90 12 12)" stroke-dasharray="${(56.549*Math.min(spent/lim,1)).toFixed(2)} 56.549"/></svg>`
            : `<span class="pc-sigma" aria-hidden="true">Σ</span>`}</div>`
        : `<button class="pay-check" data-pay="${i}" title="${t('bills.mark_paid_title')}" aria-label="${t('bills.paid_aria')}"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></button>`}
      <button class="bill-main" type="button" data-editbill="${i}" title="${t('bills.edit_title')}">
        <span class="name${billName?'':' name-empty'}">${billName ? escapeHtml(billName) : t('bills.name_placeholder')}</span>
        <span class="pct">${fmtPct(pct)}</span>
      </button>
      ${amountCell}`;
    list.appendChild(row);
    // Summing bill detail block: limit progress + entries
    if(isSum){
      const sub = document.createElement('div');
      sub.className = 'entries';
      const over = lim>0 && spent>lim;
      const ratio = lim>0 ? Math.min(spent/lim,1) : 0;
      const collapsed = collapsedBills.has(i);
      const labelHtml = lim>0
        ? `${t('bills.spent_prefix')} <strong>${fmt(spent)}</strong> ${t('bills.spent_of', {limit: fmt(lim)})}${over?` · <span class="over">${t('bills.overspent',{amount:fmt(spent-lim)})}</span>`:''}`
        : `${t('bills.spent_prefix')} <strong>${fmt(spent)}</strong> · ${t('bills.no_limit_suffix')}`;
      const limitLine = `
        <div class="limit-row">
          <button class="entries-toggle" data-toggle="${i}" aria-expanded="${collapsed?'false':'true'}" title="${collapsed?t('bills.show_entries_title'):t('bills.collapse_entries_title')}">
            <svg class="chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            <span class="limit-label">${labelHtml}</span>
          </button>
          <button class="limit-edit" data-limit="${i}" title="${lim>0?t('bills.change_limit'):t('bills.set_limit')}">${lim>0?t('bills.change_limit'):t('bills.set_limit')}</button>
        </div>
        ${lim>0 ? `<div class="limit-track"><div class="limit-fill" style="width:${ratio*100}%;background:${over?'var(--red)':'var(--green)'}"></div></div>` : ''}`;
      const entriesHtml = (b.entries||[]).length
        ? (b.entries||[]).map((e,ei)=>`
          <div class="entry-row">
            <span class="entry-date">${escapeHtml(fmtDate(e.date))}</span>
            <span class="entry-note">${escapeHtml(e.note||'')}</span>
            <span class="entry-amt">${fmt(e.amount)}</span>
            <button class="entry-del" data-entrydel="${i}" data-entryidx="${ei}" title="${t('bills.delete_entry_title')}">×</button>
          </div>`).join('')
        : `<div class="entry-empty">${t('bills.no_entries_yet')}</div>`;
      sub.innerHTML = limitLine + `<div class="entries-list${collapsed?' collapsed':''}">${entriesHtml}</div>`;
      list.appendChild(sub);
    }
  });
  $('creditAutoPayToggle').checked = state.creditAutoPay === true;
  const cl = $('creditsList'); cl.innerHTML='';
  (state.credits||[]).forEach((c,i)=>{
    const row = document.createElement('div'); row.className='credit'; row.dataset.idx=i;
    const hasDates = c.start && c.end;
    row.innerHTML = `
      <div class="cdrag" data-cdrag="${i}" title="${t('credits.drag_title')}" aria-label="${t('credits.move_aria')}"><svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></div>
      <input class="cname" value="${escapeHtml(c.name)}" data-ci="${i}" data-f="name" placeholder="${t('credits.name_placeholder')}">
      <div class="camount-wrap"><span class="eur">€</span><input class="camount" type="number" step="0.01" inputmode="decimal" value="${(Number(c.amount)||0).toFixed(2)}" data-ci="${i}" data-f="amount"></div>
      <button class="del" data-cdel="${i}" title="${t('credits.delete_title')}">×</button>`;
    cl.appendChild(row);
    // Progress block (time-based) when dates are set; otherwise a small "set dates" link
    const prog = creditProgress(c);
    const sub = document.createElement('div');
    sub.className = 'credit-detail';
    let datesHtml;
    if(prog){
      const pctTxt = prog.pct.toFixed(0);
      const remTxt = prog.done ? t('credits.paid_off') : t('credits.remaining_months', {count: prog.monthsRemaining});
      datesHtml = `
        <div class="cd-row">
          <span class="cd-label"><strong>${pctTxt}%</strong> ${t('credits.pct_paid_suffix', {rest: remTxt})}</span>
          <button class="cd-edit" data-cdate="${i}">${t('credits.change_dates')}</button>
        </div>
        <div class="cd-track"><div class="cd-fill" style="width:${prog.pct}%"></div></div>`;
    } else {
      datesHtml = `
        <div class="cd-row">
          <span class="cd-label cd-muted">${t('credits.no_deadline')}</span>
          <button class="cd-edit" data-cdate="${i}">${t('credits.set_dates')}</button>
        </div>`;
    }
    // Monthly payment control: [-] [amount] [+]
    const pay = Number(c.monthly)||0;
    const payHtml = `
      <div class="cd-pay-row">
        <span class="cd-pay-label">${t('credits.monthly_payment_label')}</span>
        <div class="cd-pay-controls">
          <button class="cd-pay-btn minus" data-cpay-minus="${i}" title="${t('credits.minus_title')}" ${pay>0?'':'disabled'}>−</button>
          <div class="cd-pay-amt-wrap"><span class="cd-pay-eur">€</span><input class="cd-pay-amt" type="number" step="0.01" inputmode="decimal" value="${c.monthly!=null?(Number(c.monthly)||0):''}" data-cpay="${i}" placeholder="0.00"></div>
          <button class="cd-pay-btn plus" data-cpay-plus="${i}" title="${t('credits.plus_title')}" ${pay>0?'':'disabled'}>+</button>
        </div>
      </div>`;
    sub.innerHTML = datesHtml + payHtml;
    cl.appendChild(sub);
  });
  $('hidePaidBtn').classList.toggle('active', hidePaidBills);
  $('hidePaidBtn').setAttribute('aria-pressed', String(hidePaidBills));
  const paidCount = $('hidePaidCount');
  paidCount.classList.toggle('hidden', hiddenPaidCount===0);
  paidCount.textContent = hiddenPaidCount || '';
  const paidNote = $('hiddenPaidNote');
  paidNote.classList.toggle('hidden', hiddenPaidCount===0);
  paidNote.textContent = hiddenPaidCount ? t('bills.hidden_paid', {count: hiddenPaidCount}) : '';
  updateTotals();
  renderReminders();
  updateNewMonthBanner();
  renderSavingsGoals();
  // Tikai pārzīmē no jau esošās <select> izvēles — NEIZSAUC populateDailyMonthSelect(),
  // lai nepārrakstītu lietotāja izvēlētu arhivētu mēnesi ar "current" ikreiz, kad
  // kaut kas mainās Budžeta sadaļā (šī funkcija darbojas uz katru state izmaiņu).
  renderDailySpendingChart();
}

// Papildus ienākumu saraksts ("Papildus ienākumi" panelis) — epizodes ar datumu,
// nosaukumu un summu, kas šim mēnesim summējas klāt bāzes ienākumam.
function renderExtraIncome(){
  const list = $('extraIncomeList');
  if(!list) return;
  list.innerHTML = '';
  const items = state.extraIncome || [];
  items.forEach((it,i)=>{
    const row = document.createElement('div');
    row.className = 'extra-income-row';
    row.dataset.idx = i;
    row.innerHTML = `
      <input type="date" class="eidate" value="${escapeHtml(it.date||'')}" data-ei="${i}" data-f="date">
      <input class="einame" value="${escapeHtml(it.name||'')}" data-ei="${i}" data-f="name" placeholder="${t('extra_income.name_placeholder')}">
      <div class="eamount-wrap"><span class="eur">€</span><input class="eamount" type="number" step="0.01" inputmode="decimal" value="${(Number(it.amount)||0).toFixed(2)}" data-ei="${i}" data-f="amount"></div>
      <button class="del" data-eidel="${i}" title="${t('extra_income.delete_title')}">×</button>`;
    list.appendChild(row);
  });
  const empty = $('extraIncomeEmptyNote');
  if(empty) empty.classList.toggle('hidden', items.length>0);
}

// Vienots datumu formāts visā lietotnē (v1.46.0): dd.mm.gggg abās valodās. Pieņem ISO
// 'YYYY-MM-DD' (glabāšanas formāts), laika zīmogu (ms) vai Date. <input type="date">
// rāda ierīces formātu un šeit neiet cauri.
function fmtDate(v){
  if(v===null || v===undefined || v==='') return '';
  let d;
  if(typeof v==='string' && /^\d{4}-\d{2}-\d{2}/.test(v)) d = new Date(v.slice(0,10) + 'T00:00:00');
  else d = new Date(v);
  if(isNaN(d)) return String(v);
  return String(d.getDate()).padStart(2,'0') + '.' + String(d.getMonth()+1).padStart(2,'0') + '.' + d.getFullYear();
}
function formatDateLocale(iso){ return fmtDate(iso); }

// Baneris: kalendārais mēnesis ir pagājis tālāk par datiem, ko lietotājs vēl nav
// "aizvēris" ar Jauns mēnesis. Necenšas uzminēt pareizo brīdi pēc šodienas datuma
// (tieši tā radās 2x-Augusts kļūda) — vienkārši salīdzina liveMonthKey() (dati uz
// ekrāna) ar monthKey() (reālā šodiena). newMonthBannerDismissed ir TIKAI atmiņā
// (nevis saglabāts Firestore) — apzināti pazūd, kad lietotājs pats atgriežas nākamajā
// sesijā/pārlādē, lai atgādinājums neapklustu uz visiem laikiem, kamēr mēnesis vēl
// nav aizvērts.
let newMonthBannerDismissed = false;
function updateNewMonthBanner(){
  const banner = $('newMonthBanner');
  if(!banner) return;
  const live = liveMonthKey();
  const today = monthKey();
  // TIKAI "live < today" (t.i. darba mēnesis atpaliek no reālā kalendāra) ir jēga
  // rādīt baneri — "YYYY-MM" virknes salīdzināmas leksikogrāfiski. Ja live > today,
  // tas nozīmē kādu NEATBILSTĪBU arhīva datos (piem., ieraksts ar nepareizu ID no
  // senākas kļūdas), nevis to, ka lietotājam PATIEŠĀM jāsāk mēnesis, kas vēl nav
  // pienācis — tādu stāvokli klusējot ignorējam, nevis rādām mulsinošu ziņu "otrādi".
  const mismatch = live < today && (state.bills||[]).length > 0;
  if(!mismatch || newMonthBannerDismissed){ banner.classList.add('hidden'); return; }
  const textEl = $('newMonthBannerText');
  if(textEl) textEl.textContent = t('new_month_banner.text', {label: monthLabel(live), current: monthLabel(today)});
  banner.classList.remove('hidden');
}

// Renders the Atgādinājumi section lists + the always-visible nav badge/banner.
// Called from render() so it stays in sync with every state change automatically.
function renderReminders(){
  const reminders = state.reminders || [];
  const dueBox = $('remListDue'), upBox = $('remListUpcoming'), pauseBox = $('remListPaused');
  const pauseGroup = $('remGroupPaused'), emptyNote = $('remEmptyNote');
  if(dueBox && upBox && pauseBox){
    dueBox.innerHTML=''; upBox.innerHTML=''; pauseBox.innerHTML='';
    const dueRows=[], upRows=[], pausedRows=[];
    reminders.forEach((r,i)=>{
      const status = reminderStatus(r);
      if(!r.active){ pausedRows.push({r,i,status}); return; }
      const resolved = reminderIsResolved(r);
      if(!resolved && (status==='overdue' || status==='today')) dueRows.push({r,i,status,resolved});
      else upRows.push({r,i,status,resolved});
    });
    dueRows.sort((a,b)=> reminderDueDate(a.r) < reminderDueDate(b.r) ? -1 : 1);
    upRows.sort((a,b)=> reminderDueDate(a.r) < reminderDueDate(b.r) ? -1 : 1);

    const rowHtml = (r,i,status,paused,resolved)=>{
      const due = reminderDueDate(r);
      const name = reminderDisplayName(r);
      let subHtml;
      if(paused) subHtml = `<span class="rem-sub">${t('reminders.paused_suffix')}${r.billId?t('reminders.paused_bill_inactive'):''}</span>`;
      else if(resolved){
        const nextDue = (status==='overdue'||status==='today') ? reminderNextMonthDueDate(r) : due;
        subHtml = `<span class="rem-sub">${t('reminders.paid_next', {date: formatDateLocale(nextDue)})}</span>`;
      }
      else if(status==='today') subHtml = `<span class="rem-sub due-text">${t('reminders.due_today')}</span>`;
      else if(status==='overdue') subHtml = `<span class="rem-sub due-text">${t('reminders.overdue', {date: formatDateLocale(due)})}</span>`;
      else if(r.billId) subHtml = `<span class="rem-sub">${t('reminders.monthly_around', {day: Math.min(Math.max(parseInt(r.day,10)||1,1),31), date: formatDateLocale(due)})}</span>`;
      else subHtml = `<span class="rem-sub">${t('reminders.due_date', {date: formatDateLocale(due)})}</span>`;
      return `
        <div class="rem-row${(status==='today'||status==='overdue')&&!paused&&!resolved?' due':''}${paused?' paused':''}" data-remidx="${i}">
          <div class="rem-main">
            <span class="rem-name">${escapeHtml(name)}</span>
            ${subHtml}
          </div>
          <button class="rem-toggle" data-remtoggle="${i}">${paused?t('reminders.resume'):t('reminders.pause')}</button>
          <button class="rem-del" data-remdel="${i}" title="${t('common.delete_title')}">×</button>
        </div>`;
    };

    dueBox.innerHTML = dueRows.map(x=>rowHtml(x.r,x.i,x.status,false,x.resolved)).join('');
    upBox.innerHTML = upRows.map(x=>rowHtml(x.r,x.i,x.status,false,x.resolved)).join('') || `<div class="empty-note" style="padding:14px;">${t('reminders.none_upcoming')}</div>`;
    pauseBox.innerHTML = pausedRows.map(x=>rowHtml(x.r,x.i,x.status,true,false)).join('');
    if(pauseGroup) pauseGroup.classList.toggle('hidden', pausedRows.length===0);
    if(emptyNote) emptyNote.classList.toggle('hidden', reminders.length>0);
    $('remGroupDue')?.classList.toggle('hidden', reminders.length===0);
    $('remGroupUpcoming')?.classList.toggle('hidden', reminders.length===0);
  }

  // ---- Badge + banner (visible in ALL sections, not just Atgādinājumi) ----
  const activeDue = reminders.filter(r=>r.active && (reminderStatus(r)==='overdue'||reminderStatus(r)==='today') && !reminderIsResolved(r));
  const badge = $('remindersBadge');
  if(badge){
    if(activeDue.length>0){ badge.textContent = String(activeDue.length); badge.classList.remove('hidden'); }
    else badge.classList.add('hidden');
  }
  const undismissed = activeDue.filter(r=>r.dismissedFor !== reminderDueDate(r));
  const banner = $('reminderBanner');
  if(banner){
    if(undismissed.length>0){
      const names = undismissed.slice(0,2).map(r=>reminderDisplayName(r)).join(', ');
      const extra = undismissed.length>2 ? ` +${undismissed.length-2}` : '';
      const textEl = $('reminderBannerText');
      if(textEl) textEl.textContent = undismissed.length===1 ? t('reminders.due_today_banner', {names}) : t('reminders.due_multi_banner', {count: undismissed.length, names, extra});
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }
}

// Renders the Uzkrājuma mērķi section: aktīvie mērķi (ar progresu) + sasniegtie (arhīva stilā,
// pēc Atgādinājumu grupu parauga). Katra aktīvā mērķa "šomēnes samaksāts" statuss nāk tieši
// no saistītā rēķina `paid` lauka — progress pats (paidInstallments) mainās TIKAI "Jauns
// mēnesis" solī, sk. advanceGoalBill().
function renderSavingsGoals(){
  const activeBox = $('goalListActive'), achievedBox = $('goalListAchieved');
  const achievedGroup = $('goalGroupAchieved'), emptyNote = $('goalEmptyNote');
  if(!activeBox || !achievedBox) return;
  const goals = state.savingsGoals || [];
  const active = goals.filter(g=>!g.achieved);
  const achieved = goals.filter(g=>g.achieved);

  activeBox.innerHTML = active.map(g=>{
    const i = goals.indexOf(g);
    const pct = g.months>0 ? Math.min((g.paidInstallments/g.months)*100, 100) : 0;
    const bill = g.billId ? billById(g.billId) : null;
    const paidThisMonth = !!(bill && bill.paid);
    const remaining = Math.max(g.months - g.paidInstallments, 0);
    const etaTxt = remaining>0 ? t('goals.remaining', {count: remaining, date: formatDateLocale(goalProjectedEndDate(remaining))}) : '';
    const statusTxt = paidThisMonth ? t('goals.paid_this_month') : (bill ? t('goals.not_paid_this_month') : '');
    return `
      <div class="goal-card" data-goalidx="${i}">
        <div class="goal-main">
          <span class="goal-name">${escapeHtml(g.name||t('common.no_name'))}</span>
          <span class="goal-sub">${t('goals.per_month_of', {monthly: fmt(g.monthlyAmount), target: fmt(g.targetAmount), paid: g.paidInstallments, months: g.months})}</span>
        </div>
        <div class="goal-track"><div class="goal-fill" style="width:${pct}%"></div></div>
        <div class="goal-foot">
          <span class="goal-status${paidThisMonth?' paid':''}">${statusTxt}</span>
          <span class="goal-eta">${etaTxt}</span>
        </div>
        <button class="goal-del" data-goaldel="${i}" title="${t('goals.delete_title')}">×</button>
      </div>`;
  }).join('') || '';

  achievedBox.innerHTML = achieved.map(g=>{
    const i = goals.indexOf(g);
    return `
      <div class="goal-card achieved" data-goalidx="${i}">
        <div class="goal-main">
          <span class="goal-name">${escapeHtml(g.name||t('common.no_name'))}</span>
          <span class="goal-sub">${t('goals.achieved_suffix', {amount: fmt(g.targetAmount)})}${g.achievedAt?t('goals.achieved_date_suffix', {date: formatDateLocale(g.achievedAt)}):''}</span>
        </div>
        <button class="goal-del" data-goaldel="${i}" title="${t('goals.delete_from_list_title')}">×</button>
      </div>`;
  }).join('');

  if(achievedGroup) achievedGroup.classList.toggle('hidden', achieved.length===0);
  if(emptyNote) emptyNote.classList.toggle('hidden', goals.length>0);
}

['goalListActive','goalListAchieved'].forEach(id=>{
  $(id)?.addEventListener('click', async e=>{
    const delBtn = e.target.closest('[data-goaldel]');
    if(!delBtn) return;
    const i = +delBtn.dataset.goaldel;
    const g = state.savingsGoals[i];
    if(!g) return;
    const msg = g.achieved
      ? t('goals.confirm_delete_achieved', {name: g.name||t('common.no_name')})
      : t('goals.confirm_delete', {name: g.name||t('common.no_name')});
    if(await askConfirm(msg, {danger:true, okLabel:t('common.delete_title')})){
      if(g.billId){
        const bi = state.bills.findIndex(b=>b.id===g.billId);
        if(bi>=0) state.bills.splice(bi,1);
        // Tāpat kā parastā rēķina dzēšana — atslēdz (nevis dzēš) jebkuru atgādinājumu, kas
        // bija piesaistīts šim rēķinam, lai tas nepaliktu mūžīgi "nokavēts" neeksistējošam
        // rēķinam.
        (state.reminders||[]).forEach(r=>{ if(r.billId===g.billId) r.active=false; });
      }
      state.savingsGoals.splice(i,1);
      render(); scheduleSave();
    }
  });
});

function openAddSavingsGoalModal(){
  const root = $('modalRoot');
  const MONTH_OPTIONS = [3,6,12,24,36,48,72];
  root.innerHTML = `
    <div class="modal-back" id="agBack">
      <div class="modal" style="max-width:440px;">
        <button class="modal-close" id="agClose">×</button>
        <h3>${t('goal_modal.title')}</h3>
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:6px 0;">${t('goal_modal.name_label')}</label>
        <input id="agName" type="text" placeholder="${t('goal_modal.name_placeholder')}" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--ink);">
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;">${t('goal_modal.amount_label')}</label>
        <div class="amount-wrap"><span class="eur">€</span><input id="agAmount" type="number" step="0.01" inputmode="decimal" min="0" style="width:100%;font:inherit;font-size:18px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);"></div>
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;">${t('goal_modal.months_label')}</label>
        <div class="rem-type-toggle goal-months-toggle" id="agMonths">
          ${MONTH_OPTIONS.map(m=>`<button class="rem-type-btn" type="button" data-months="${m}">${m}</button>`).join('')}
        </div>
        <div class="goal-ag-preview" id="agPreview"></div>
        <div style="display:flex;gap:10px;margin-top:20px;justify-content:flex-end;">
          <button class="btn ghost sm" id="agCancel">${t('common.cancel')}</button>
          <button class="btn" id="agSave">${t('common.add')}</button>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('agBack').addEventListener('click', e=>{ if(e.target.id==='agBack') close(); });
  $('agClose').addEventListener('click', close);
  $('agCancel').addEventListener('click', close);

  let selectedMonths = null;
  const updatePreview = ()=>{
    const amount = parseFloat($('agAmount').value)||0;
    const preview = $('agPreview');
    if(!selectedMonths || amount<=0){ preview.textContent=''; return; }
    const monthly = Math.round((amount/selectedMonths)*100)/100;
    preview.textContent = t('goal_modal.monthly_preview', {amount: fmt(monthly), date: formatDateLocale(goalProjectedEndDate(selectedMonths))});
  };
  $('agMonths').addEventListener('click', e=>{
    const btn = e.target.closest('[data-months]'); if(!btn) return;
    selectedMonths = +btn.dataset.months;
    $('agMonths').querySelectorAll('.rem-type-btn').forEach(b=>b.classList.toggle('active', b===btn));
    updatePreview();
  });
  $('agAmount').addEventListener('input', updatePreview);

  $('agSave').addEventListener('click', ()=>{
    const name = $('agName').value.trim();
    const amount = Math.round((parseFloat($('agAmount').value)||0)*100)/100;
    if(!name){ showAlert(t('goal_modal.name_required')); return; }
    if(amount<=0){ showAlert(t('goal_modal.amount_required')); return; }
    if(!selectedMonths){ showAlert(t('goal_modal.months_required')); return; }
    const monthlyAmount = Math.round((amount/selectedMonths)*100)/100;
    const goalId = genId(), billId = genId();
    if(!state.savingsGoals) state.savingsGoals = [];
    state.savingsGoals.push({
      id: goalId, name, targetAmount: amount, months: selectedMonths, monthlyAmount,
      billId, paidInstallments: 0, achieved: false, achievedAt: null, createdAt: todayStr()
    });
    state.bills.push({ id: billId, name, amount: monthlyAmount, cat: 'uzkrajumi', goalId, paid: false });
    close(); render(); scheduleSave();
  });
}
$('addGoalBtn')?.addEventListener('click', openAddSavingsGoalModal);

function updateTotals(){
  const income = totalIncome();
  const bills = state.bills||[];
  const total = bills.reduce((s,b)=>s+billAmount(b),0);
  const ctotal = (state.credits||[]).reduce((s,c)=>s+(Number(c.amount)||0),0);
  const paidSum = bills.filter(isBillPaid).reduce((s,b)=>s+billAmount(b),0);
  const toPay = total - paidSum;
  const paidCount = bills.filter(isBillPaid).length;
  const extraTotal = extraIncomeTotal();
  const incomeBreakdown = $('incomeBreakdown');
  if(incomeBreakdown){
    if(extraTotal>0){
      incomeBreakdown.textContent = t('summary.base_plus_extra', {base: fmt(Number(state.income)||0), extra: fmt(extraTotal)});
      incomeBreakdown.classList.remove('hidden');
    } else {
      incomeBreakdown.textContent = '';
      incomeBreakdown.classList.add('hidden');
    }
  }
  const eFoot = $('extraIncomeFootTotal');
  if(eFoot) eFoot.textContent = fmt(extraTotal);
  $('sumTotal').textContent = fmt(total);
  $('sumPct').textContent = t('summary.pct_of_income', {pct: income>0?(total/income*100).toFixed(1):'0'});
  // Show "iztērēts" only when it differs from the planned total (i.e. summing bills with limits exist)
  const spentTotal = bills.reduce((s,b)=>s+billSpent(b),0);
  const hasLimits = bills.some(b=>b.type==='summing' && (Number(b.limit)||0)>0);
  $('sumSpent').textContent = hasLimits ? t('summary.spent_prefix', {amount: fmt(spentTotal)}) : '';
  $('billsFootTotal').textContent = fmt(total);
  $('creditsFootTotal').textContent = fmt(ctotal);
  const monthlyTotal = (state.credits||[]).reduce((s,c)=>s+(Number(c.monthly)||0),0);
  const monthlyFoot = $('creditsMonthlyFoot');
  if(monthlyFoot){
    if(monthlyTotal>0){ monthlyFoot.style.display=''; $('creditsMonthlyTotal').textContent = fmt(monthlyTotal); }
    else { monthlyFoot.style.display='none'; }
  }
  $('toPay').textContent = fmt(toPay);
  $('paidHint').textContent = t('summary.paid_count', {paid: paidCount, total: bills.length, sum: fmt(paidSum)});
  const remaining = income-total;
  const rem = $('remaining');
  rem.textContent = fmt(remaining); rem.className='value '+(remaining>=0?'pos':'neg');
  $('remHint').textContent = remaining>=0?t('summary.remaining_over'):t('summary.remaining_under');
  // Overspend warning: summing bills where actual spending exceeds the set limit
  const overBills = bills.filter(b=>b.type==='summing' && (Number(b.limit)||0)>0 && billSpent(b)>Number(b.limit));
  const overTitle = overBills.length
    ? t('summary.overspent_prefix') + overBills.map(b=>t('summary.overspent_item', {name: b.name||t('default_bill_name'), amount: fmt(billSpent(b)-Number(b.limit))})).join(', ')
    : '';
  [$('remOverBadge'), $('payOverBadge')].forEach(badge=>{
    if(!badge) return;
    badge.classList.toggle('hidden', overBills.length===0);
    badge.title = overTitle;
  });
  document.querySelectorAll('#billsList .bill').forEach((row,idx)=>{
    const bi = +row.dataset.idx;
    const pct = income>0?(billAmount(state.bills[bi])/income*100):0;
    row.querySelector('.pct').textContent = fmtPct(pct);
  });
  const bar=$('bar'); const ratio=income>0?Math.min(total/income,1):0;
  bar.style.width=(ratio*100)+'%';
  bar.style.background = total>income?'var(--red)':total>income*0.8?'var(--amber)':'var(--green)';
  renderCategories(total);
  updatePace();
}

// Cik dienu atlicis LĪDZ NĀKAMAJAI ALGAS DIENAI. Algas datums VIENMĒR nozīmē šo
// dienu līdz algai: šī mēneša algas diena, ja tā vēl NAV pienākusi; ja šodien JAU ir algas
// diena vai tā pagājusi — uz nākamā mēneša datumu (sk. v1.45.1; iepriekš algas dienā rādīja 1 dienu).
// Precīzāk par "līdz mēneša beigām", jo pēc mēneša
// beigām vēl jānodzīvo līdz algai.
function daysUntilNextSalary(day){
  const d = parseInt(day, 10);
  if(!d || d<1 || d>31) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const thisMonthCandidate = new Date(now.getFullYear(), now.getMonth(), Math.min(d, daysInMonth(now.getFullYear(), now.getMonth())));
  let candidate = thisMonthCandidate;
  if(thisMonthCandidate <= today){
    const ny = now.getFullYear() + (now.getMonth()===11 ? 1 : 0);
    const nm = (now.getMonth()+1) % 12;
    candidate = new Date(ny, nm, Math.min(d, daysInMonth(ny, nm)));
  }
  return Math.max(Math.round((candidate - today) / 86400000), 1);
}

// Spending-pace indicator: PaceDaily rāda ŠODIEN reāli iztērēto (nevis vidējo/dienā),
// PaceAvailable — cik nauda pieejama TAGAD, PaceSafe — droša summa/dienā līdz nākamajai
// algai (ja "Algas datums" iestatīts iestatījumos) vai līdz mēneša beigām (ja nav).
// Dot salīdzina šodienas tēriņu pret šo drošo dienas apjomu.
function updatePace(){
  const group = $('topbarPace');
  if(!group) return;
  const income = totalIncome();
  const bills = state.bills||[];
  const spentSoFar = bills.filter(isBillPaid).reduce((s,b)=>s+billSpent(b),0);
  const spentTodayAmt = spentToday();
  const now = new Date();
  const daysInMonthNow = new Date(now.getFullYear(), now.getMonth()+1, 0).getDate();
  const daysElapsed = Math.min(now.getDate(), daysInMonthNow);
  const daysRemaining = state.salaryDay
    ? daysUntilNextSalary(state.salaryDay)
    : Math.max(daysInMonthNow - daysElapsed, 1);
  const available = income - spentSoFar;
  const safeDaily = available / daysRemaining;

  // Compact topbar values (rounded, no labels — full precision lives in the popover)
  $('paceDaily').textContent = fmtCompact(spentTodayAmt);
  $('paceDaily').title = t('pace.spent_today_title', {amount: fmt(spentTodayAmt)});
  $('paceAvailable').textContent = fmtCompact(available);
  $('paceAvailable').title = t('pace.available_now_title', {amount: fmt(available)});
  $('paceSafe').textContent = fmtCompact(safeDaily);
  $('paceSafe').title = t('pace.safe_per_day_title', {amount: fmt(safeDaily)});
  const daysLeftKey = state.salaryDay ? 'pace.days_left_payday_title' : 'pace.days_left_month_title';
  $('paceDaysLeft').textContent = String(daysRemaining);
  $('paceDaysLeft').title = t(daysLeftKey, {count: daysRemaining});

  // Full-precision popover values
  $('paceDailyFull').textContent = fmt(spentTodayAmt);
  $('paceAvailableFull').textContent = fmt(available);
  $('paceSafeFull').textContent = fmt(safeDaily) + t('pace.per_day_suffix');
  $('paceDaysLeftLabel').textContent = t(state.salaryDay ? 'popover.days_left_payday' : 'popover.days_left_month');
  $('paceDaysLeftFull').textContent = String(daysRemaining);

  const dot = $('paceDot');
  const status = $('pacePopStatus');
  if(dot){
    dot.classList.remove('under','over');
    if(income>0){
      const under = spentTodayAmt<=safeDaily;
      dot.classList.add(under ? 'under' : 'over');
      const statusText = under
        ? t('pace.under_status', {amount: fmt(safeDaily)})
        : t('pace.over_status', {amount: fmt(safeDaily)});
      dot.title = statusText;
      if(status) status.textContent = statusText;
    } else {
      dot.title = '';
      if(status) status.textContent = '';
    }
  }
}

// Donut segment hover/tap tooltip — shown above the chart with the category's
// swatch, name, amount, and share of the total. Mouse gets true hover
// (pointerenter/pointerleave); touch gets tap-to-pin (see click handler below)
// since pointerenter/pointerleave fire too unreliably on touch to use alone.
let donutPinnedCat = null;
function showDonutTooltip(key, amount, pct){
  const tip = $('donutTooltip');
  if(!tip) return;
  $('dtSwatch').style.background = catColor(key);
  $('dtName').textContent = catName(key);
  $('dtAmt').textContent = `${fmt(amount)} · ${pct.toFixed(1)}%`;
  tip.classList.remove('hidden');
  $('donut').querySelectorAll('circle.donut-seg').forEach(s=>{
    s.classList.toggle('dimmed', s.getAttribute('data-cat') !== key);
  });
}
function hideDonutTooltip(){
  donutPinnedCat = null;
  const tip = $('donutTooltip');
  if(!tip) return;
  tip.classList.add('hidden');
  $('donut').querySelectorAll('circle.donut-seg').forEach(s=>s.classList.remove('dimmed'));
}
// Tap anywhere outside the donut to dismiss a pinned (tapped) tooltip. Bound
// once at module load — must NOT go inside renderCategories(), which reruns
// on every state change and would otherwise stack up duplicate listeners.
document.addEventListener('click', (e)=>{
  if(donutPinnedCat && !e.target.closest('.donut')) hideDonutTooltip();
});

function renderCategories(total){
  const sums = {};
  catList().forEach(c=>sums[c.key]=0);
  (state.bills||[]).forEach(b=>{ const c=b.cat||'cits'; sums[c]=(sums[c]||0)+billAmount(b); });
  const entries = Object.entries(sums).filter(([k,v])=>v>0).sort((a,b)=>b[1]-a[1]);

  // Segments are rebuilt from scratch below, taking any hover state with them —
  // reset the tooltip so a re-render mid-hover (e.g. a remote sync landing while
  // the user's pointer is still over the chart) can't leave it stuck open.
  hideDonutTooltip();

  // Donut
  const svg = $('donut');
  svg.innerHTML = '';
  const r = 38, c = 2*Math.PI*r;
  let offset = 0;
  if(total<=0){
    svg.innerHTML = `<circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--line)" stroke-width="14"/>`;
  } else {
    entries.forEach(([k,v])=>{
      const frac = v/total;
      const pct = total>0 ? v/total*100 : 0;
      const seg = document.createElementNS('http://www.w3.org/2000/svg','circle');
      seg.setAttribute('cx','50'); seg.setAttribute('cy','50'); seg.setAttribute('r',r);
      seg.setAttribute('fill','none'); seg.setAttribute('stroke',catColor(k));
      seg.setAttribute('stroke-width','14');
      seg.setAttribute('stroke-dasharray',`${frac*c} ${c}`);
      seg.setAttribute('stroke-dashoffset',`${-offset*c}`);
      seg.setAttribute('class','donut-seg');
      seg.setAttribute('data-cat', k);
      // Desktop: true hover, mouse only — pointerenter/pointerleave fire on
      // touch too, but too unreliably (no real "leave" on tap) to build a
      // touch interaction on top of them.
      seg.addEventListener('pointerenter', (e)=>{ if(e.pointerType==='mouse') showDonutTooltip(k, v, pct); });
      seg.addEventListener('pointerleave', (e)=>{ if(e.pointerType==='mouse') hideDonutTooltip(); });
      // Touch (and click in general): tap to pin the tooltip open, tap the
      // same segment again to close it (tapping elsewhere closes it too, see
      // the document-level listener next to hideDonutTooltip above).
      seg.addEventListener('click', ()=>{
        if(donutPinnedCat === k){ hideDonutTooltip(); }
        else { donutPinnedCat = k; showDonutTooltip(k, v, pct); }
      });
      svg.appendChild(seg);
      offset += frac;
    });
  }
  $('donutTotal').textContent = '€ ' + Math.round(total).toLocaleString(currentLocale());

  // Legend with mini bars
  const legend = $('catLegend');
  legend.innerHTML = '';
  if(entries.length===0){ legend.innerHTML = `<div class="cat-pct">${t('categories.none')}</div>`; return; }
  entries.forEach(([k,v])=>{
    const pct = total>0 ? v/total*100 : 0;
    const div = document.createElement('div');
    div.className = 'cat-row';
    div.innerHTML = `
      <span class="cat-swatch" style="background:${catColor(k)}"></span>
      <span class="cat-name">${escapeHtml(catName(k))}</span>
      <span class="cat-amount">${fmt(v)}</span>
      <span class="cat-pct">${pct.toFixed(1)} %</span>`;
    legend.appendChild(div);
  });
}

/* ═══════════════════════════════════════════════════════════════
   5. MĒNEŠU ARHĪVS
   Mēneša aizvēršana → momentuzņēmums Firestore apakškolekcijā.
   Arhīva ielāde, attēlošana, rediģēšana, dublēšana, dzēšana.
   ═══════════════════════════════════════════════════════════════ */

// ---- Archive ----
let archiveCache = [];

function monthKey(d=new Date()){ return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0'); }
function validMonthKey(k){ return typeof k==='string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(k); }
let archiveLoaded = false;

// Mēnesis, ko FAKTISKI attēlo pašreizējie (vēl nearhivētie) dati ("dzīvais periods").
// Tas ir NEATKARĪGS gan no šodienas datuma (monthKey()), gan no arhīva satura:
// glabājas tieši kā `state.periodKey` (galvenajā budgets/{uid} dokumentā) un mainās
// TIKAI divos gadījumos — "Jauns mēnesis" (→ nākamais periods) un "Atjaunot" no arhīva.
// Iepriekš to atvasināja no arhīva ("pēdējais arhivētais + 1"), bet arhīvs nevar atšķirt
// starpsaglabājumu ("Saglabāt") no aizvērta mēneša — tāpēc pirmā saglabāšana pēc
// kalendārā mēneša maiņas (1. oktobrī, kad arhīvā jau bija septembra starpsaglabājums)
// ierakstīja septembra datus ar atslēgu 2026-10 un radīja divus vienādus mēnešus.
function legacyLiveMonthKey(){
  const validIds = archiveCache.map(a=>archiveMonthId(a)).filter(id=>id).sort();
  if(!validIds.length) return monthKey();
  const last = validIds[validIds.length-1];
  const [y,m] = last.split('-').map(Number);
  const next = monthKey(new Date(y, m, 1));
  return next <= monthKey() ? next : last;
}
// forSave=true: ja nevar droši noteikt (arhīvs vēl nav ielādēts un periodName nav
// atpazīstams), atgriež null — pushNow tad lauku neraksta, nevis ieraksta minējumu.
// Migrācijai (veciem kontiem bez periodKey): vispirms periodName ("Oktobris 2026"),
// tad vecā arhīva heiristika, tikai pēc tam šodienas mēnesis.
function resolveLivePeriodKey(forSave){
  if(validMonthKey(state.periodKey)) return state.periodKey;
  const fromName = parseMonthName(state.periodName);
  if(validMonthKey(fromName)) return fromName;
  if(archiveLoaded) return legacyLiveMonthKey();
  return forSave ? null : monthKey();
}
function liveMonthKey(){ return resolveLivePeriodKey(false); }
// Nākamais dzīvais periods pēc "Jauns mēnesis": mēnesis pēc pašreizējā, bet ne agrāk
// par šodienas kalendāro mēnesi (ja aizver vēlu vai izlaiž mēnešus).
function nextPeriodKey(){
  const next = monthKey((()=>{ const [y,m]=liveMonthKey().split('-').map(Number); return new Date(y, m, 1); })());
  const today = monthKey();
  return next > today ? next : today;
}
// Ieraksta nosaukums arhīvā: periodName, ja tas neatrunā atslēgai (custom teksts vai
// tā paša mēneša nosaukums); ja periodName atpazīstami norāda UZ CITU mēnesi, nosaukumu
// nesaglabājam — arhīvs tad rāda monthLabel(atslēga) un nav "nepareizi iezīmēts".
function archiveNameForKey(label, key){
  const parsed = parseMonthName(label);
  return (label && (!parsed || parsed===key)) ? label : '';
}
// Mēneša nosaukumu tabulas TIKAI parseMonthName() vajadzībām — neatkarīgas no i18n
// sistēmas un no lietotāja PAŠREIZĒJĀS valodas, jo arhīva ieraksta `name` lauks
// reiz tika saglabāts VIENĀ konkrētā valodā (tajā brīdī aktīvajā), neatkarīgi no tā,
// kādā valodā lietotne strādā tagad.
const MONTH_NAMES_LV = ['Janvāris','Februāris','Marts','Aprīlis','Maijs','Jūnijs','Jūlijs','Augusts','Septembris','Oktobris','Novembris','Decembris'];
const MONTH_NAMES_EN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
// Atgriež "YYYY-MM", ja `name` izskatās pēc "Mēnesis Gads" (jebkurā no abām
// atbalstītajām valodām), citādi null. Vajadzīgs, lai atgūtu arhīva ierakstus, kuru
// Firestore DOKUMENTA ID nav derīgs YYYY-MM (piem., "Dublēt" pogas izveidoti
// "kopija-<laikspiedols>" ieraksti, ko lietotājs vēlāk pārdēvējis, noņemot "(kopija)"
// piedēkli) — pēc izskata tie arhīva sarakstā neatšķiras no parasta mēneša, bet bez
// šī fallback tie klusi tiktu izslēgti no Tendences/dienas-tēriņu izvēlnes, jo tā
// filtrē TIEŠI pēc dokumenta ID formāta.
function parseMonthName(name){
  const s = String(name||'').trim();
  const m = /^(.+?)\s+(\d{4})$/.exec(s);
  if(!m) return null;
  const monthText = m[1].trim().toLowerCase();
  const year = m[2];
  for(const table of [MONTH_NAMES_LV, MONTH_NAMES_EN]){
    const idx = table.findIndex(name=>name.toLowerCase()===monthText);
    if(idx !== -1) return year + '-' + String(idx+1).padStart(2,'0');
  }
  return null;
}
// Hronoloģiskā atslēga arhīva ierakstam: dokumenta ID, ja tas jau derīgs YYYY-MM,
// citādi mēģina to atgūt no `name` lauka (sk. parseMonthName), citādi null (patiess
// dublikāts/pārdēvēts ieraksts bez atpazīstama mēneša — apzināti paliek ārpus
// hronoloģiskajiem skatiem, jo nav droša veida, KUR to novietot laika skalā).
function archiveMonthId(a){
  if(/^\d{4}-\d{2}$/.test(a.id)) return a.id;
  return parseMonthName(a.name);
}
function monthLabel(key){
  const m = /^(\d{4})-(\d{2})$/.exec(key||'');
  if(!m) return t('archive.default_entry_name');
  return t('months.'+(+m[2])) + ' ' + m[1];
}
function archName(a){ return (a.name && a.name.trim()) ? a.name.trim() : monthLabel(a.id); }

async function loadArchive(){
  try {
    const snap = await getDocs(collection(db, 'budgets', roomId, 'archive'));
    archiveCache = [];
    snap.forEach(d => archiveCache.push({ id: d.id, ...d.data() }));
    archiveCache.sort((a,b)=> (b.archivedAt||0) - (a.archivedAt||0) || String(b.id).localeCompare(String(a.id)));
    archiveLoaded = true;
    renderArchive();
    renderTrends();
    updateNewMonthBanner();
  } catch(e){
    $('archiveList').innerHTML = `<div class="empty-note">${t('archive.load_failed', {code: e.code})}</div>`;
  }
}

// Shared by renderArchive() (per-row figures) and renderTrends() (chart values) —
// one archived month's totals, computed the same way both places need them.
function archiveMonthStats(a){
  const total = (a.bills||[]).reduce((s,b)=>s+billAmount(b),0);
  const extraTotal = (a.extraIncome||[]).reduce((s,e)=>s+(Number(e.amount)||0),0);
  const archIncome = (Number(a.income)||0) + extraTotal;
  return { total, extraTotal, archIncome, remaining: archIncome - total };
}

function renderArchive(){
  const list = $('archiveList');
  if(archiveCache.length===0){
    list.innerHTML = `<div class="empty-note">${t('archive.empty')}</div>`;
    return;
  }
  list.innerHTML = '';
  archiveCache.forEach(a=>{
    const { total, extraTotal, archIncome, remaining } = archiveMonthStats(a);
    const row = document.createElement('div');
    row.className = 'arch-row';
    row.innerHTML = `
      <div><div class="arch-month">${escapeHtml(archName(a))}</div><div class="arch-sub">${t('archive.bills_count', {count: (a.bills||[]).length, income: fmt(archIncome)})}${extraTotal>0?t('archive.income_breakdown', {base: fmt(a.income), extra: fmt(extraTotal)}):''}</div></div>
      <div class="arch-figure"><span class="lbl">${t('archive.bills_label')}</span>${fmt(total)}</div>
      <div class="arch-figure ${remaining>=0?'rem-pos':'rem-neg'}"><span class="lbl">${t('archive.remaining_label')}</span>${fmt(remaining)}</div>
      <div class="arch-actions">
        <button class="btn ghost sm" data-view="${a.id}">${t('archive.view')}</button>
        <button class="btn ghost sm" data-adup="${a.id}">${t('archive.duplicate')}</button>
        <button class="btn ghost sm" data-arestore="${a.id}" title="${t('archive.restore_title')}">${t('archive.restore')}</button>
        <button class="btn ghost sm" data-adel="${a.id}">×</button>
      </div>`;
    list.appendChild(row);
  });
}

// Kopīga hronoloģisko mēnešu sagatavošana VISIEM trim "Tendences" grafikiem —
// izmanto TIKAI ierakstus ar atpazīstamu mēneša atslēgu (sk. archiveMonthId —
// dokumenta ID, ja tas jau YYYY-MM, citādi atgūts no `name`), kārtotus hronoloģiski
// augoši. Ieraksti bez atpazīstama mēneša (patiesi dublikāti/pārdēvēti bez mēneša
// nosaukuma) neattiecas uz konkrētu vietu laika rindā, tāpēc tiek izslēgti (bet
// paliek redzami parastajā arhīva sarakstā virs grafikiem).
function trendMonths(){
  return archiveCache
    .map(a => ({ a, key: archiveMonthId(a) }))
    .filter(x => x.key)
    .sort((x,y) => x.key.localeCompare(y.key))
    .map(({a,key}) => ({ id: key, label: monthLabel(key), categories: a.categories, bills: a.bills||[], ...archiveMonthStats(a) }));
}

// Kategorijas nosaukums/krāsa TĀ MĒNEŠA snapshot, kad rēķins reāli bija iztērēts —
// ja lietotājs vēlāk pārdēvē/maina krāsu, VECIE grafika segmenti paliek vēsturiski
// pareizi. Vecākiem (pirms categories-snapshot labojuma) arhīva ierakstiem bez šī
// lauka — fallback uz dzīvo catList() (catName()/catColor() to jau dara pašas).
function catFromSnapshot(categories, key){
  const c = (categories||[]).find(x=>x.key===key);
  return c ? { name: c.name, color: safeColor(c.color) } : { name: catName(key), color: catColor(key) };
}

// Dienas tēriņi VIENAM izvēlētam mēnesim (kārtējam VAI arhivētam) — atšķirībā no
// pārējiem 3 grafikiem, šis NEsalīdzina mēnešus savā starpā, tāpēc darbojas pat ar
// 0 arhivētiem mēnešiem (tikai kārtējais). Parastam rēķinam summa pieskaitāma
// dienai no `paidDate` (uzstādīts uz šodienu, kad atzīmē kā samaksātu — sk.
// pushNow()/pay handleri), summējošam — katrai `entries[]` epizodei tās pašas
// `date`. Abiem laukiem jau bija reāli datumi PIRMS šī grafika — nekas jauns
// nav jāsāk vākt, tikai jāagregē esošais. Atgriež PILNU sarakstu ({name,amount,cat})
// katrai dienai (nevis tikai summu) — vajadzīgs gan stabiņu sadalīšanai pa
// kategorijām, gan hover tooltip ar konkrētiem rēķinu/epizožu nosaukumiem.
function dailySpendingDetails(bills, year, monthIdx0){
  const days = daysInMonth(year, monthIdx0);
  const perDay = Array.from({length: days}, () => []);
  const prefix = year + '-' + String(monthIdx0+1).padStart(2,'0') + '-';
  const addOnDate = (dateStr, amount, name, cat) => {
    let day;
    if(typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)){
      // Nav derīga datuma vispār (piem., rēķins atzīmēts kā samaksāts Arhīva
      // rediģēšanas logā, kur nav sava datuma lauka) — labāk parādīt to mēneša
      // 1. dienā, nekā klusi izlaist un padarīt kategoriju "neredzamu" grafikā,
      // kaut arī summā (Arhīvs/pārējie Tendences grafiki) tas jau tiek ieskaitīts.
      day = 1;
    } else if(dateStr.startsWith(prefix)){
      day = parseInt(dateStr.slice(prefix.length, prefix.length+2), 10);
    } else {
      // paidDate/entry.date ir reālais kalendāra datums, kad tas atzīmēts — ja
      // lietotājs mēnesi aizver dažas dienas VĒLU (piem. dažus augusta rēķinus
      // atzīmē par samaksātiem septembra sākumā, pirms nospiest "Jauns mēnesis"),
      // šis datums var iekrist ĀRPUS attēlotā mēneša robežām. Klusi to izlaist
      // radītu neatbilstību ar mēneša kopsummu (Arhīvs/Tendences to jau summē
      // neatkarīgi no datuma) — tā vietā piespiežam uz tuvāko derīgo dienu.
      day = dateStr < prefix ? 1 : days;
    }
    if(day>=1 && day<=days) perDay[day-1].push({ name, amount, cat: cat||'cits' });
  };
  (bills||[]).forEach(b=>{
    if(b.type==='summing'){
      (b.entries||[]).forEach(e=> addOnDate(e.date, Number(e.amount)||0, e.note || b.name, b.cat));
    } else if(b.paid){
      addOnDate(b.paidDate, Number(b.amount)||0, b.name, b.cat);
    }
  });
  return perDay;
}

// Vienkārša kustīgā vidējā vērtība "trenda līnijai" — logs sarūk pie mēneša
// malām (nevis pieprasa pilnu logu), lai pirmajām/pēdējām dienām nebūtu
// nedefinētu vērtību.
function movingAverage(arr, window=5){
  const half = Math.floor(window/2);
  return arr.map((_,i)=>{
    const from = Math.max(0, i-half), to = Math.min(arr.length-1, i+half);
    let sum=0; for(let j=from;j<=to;j++) sum+=arr[j];
    return sum/(to-from+1);
  });
}

// Select opciju uzbūve — "Šis mēnesis" vienmēr pirmais, tad arhivētie mēneši
// jaunākais-vispirms. Saglabā lietotāja esošo izvēli, ja tā joprojām derīga —
// šo izsauc renderTrends() ik reizi, kad ielādējas arhīvs, un NEDRĪKST katru
// reizi pārrakstīt uz "current", ja lietotājs jau skatās kādu arhivētu mēnesi.
function populateDailyMonthSelect(){
  const sel = $('trendsDailyMonthSelect');
  const prevValue = sel.value;
  // Kārtošanai/etiķetei izmanto archiveMonthId() (ID vai atgūts no name), bet
  // <option value> paliek ĪSTAIS dokumenta ID — pēc tā renderDailySpendingChart()
  // vēlāk meklē ierakstu archiveCache sarakstā.
  const archived = archiveCache
    .map(a => ({ a, key: archiveMonthId(a) }))
    .filter(x => x.key)
    .sort((x,y) => y.key.localeCompare(x.key));
  sel.innerHTML = `<option value="current">${escapeHtml(t('trends.daily_current_month'))}</option>` +
    archived.map(({a,key})=>`<option value="${a.id}">${escapeHtml(monthLabel(key))}</option>`).join('');
  if(prevValue && [...sel.options].some(o=>o.value===prevValue)) sel.value = prevValue;
}

// Dienas stabiņa segmenta hover/tap — tā pati "hover pelei, tap-to-pin touch
// ierīcēm" pieeja, kas jau strādā donut/kategoriju grafikam. Atšķirībā no
// kategoriju-laika-gaitā grafika (kur izceļas VISI mēneši ar to pašu kategoriju),
// šeit izcelšana NAV vajadzīga — katra diena/kategorija ir sava unikāla vieta,
// tāpēc pietiek TIKAI ar tooltip, kas rāda konkrētos rēķinu/epizožu nosaukumus.
let dailyTooltipPinned = false;
function showDailyTooltip(segEl, name, amount, color, items){
  const wrap = segEl.closest('.trends-chart-wrap');
  const tooltip = $('trendsDailyTooltip');
  const segRect = segEl.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  $('tdtSwatch').style.background = color;
  $('tdtName').textContent = name;
  $('tdtAmt').textContent = fmt(amount);
  // Ja segmentā TIKAI VIENS rēķins/epizode, galvene jau pilnībā to apraksta —
  // saraksta rinda tikai dublētu to pašu informāciju.
  $('tdtItems').textContent = items.length > 1 ? items.map(it => `${it.name} ${fmt(it.amount)}`).join(' · ') : '';
  let x = segRect.left - wrapRect.left + segRect.width/2 + wrap.scrollLeft;
  tooltip.style.left = x + 'px';
  tooltip.style.top = (segRect.top - wrapRect.top + wrap.scrollTop) + 'px';
  tooltip.classList.remove('hidden');
  // Segmenti tuvu wrap malai (piem., mēneša 1. diena) citādi izietu ārpus
  // redzamā `overflow-x:auto` apgabala un tiktu apgriezti — pēc pirmās
  // pozicionēšanas izmēra reālo tooltip platumu un koriģē, ja tas pārsniedz malu.
  const tRect = tooltip.getBoundingClientRect();
  if(tRect.left < wrapRect.left) x += (wrapRect.left - tRect.left) + 4;
  else if(tRect.right > wrapRect.right) x -= (tRect.right - wrapRect.right) + 4;
  tooltip.style.left = x + 'px';
}
function hideDailyTooltip(){
  dailyTooltipPinned = false;
  $('trendsDailyTooltip').classList.add('hidden');
}
document.addEventListener('click', (e)=>{
  if(dailyTooltipPinned && !e.target.closest('#trendsDailyChart')) hideDailyTooltip();
});

function renderDailySpendingChart(){
  const svg = $('trendsDailyChart');
  const sel = $('trendsDailyMonthSelect');
  const selected = sel.value || 'current';

  let bills, year, monthIdx0, categoriesSnapshot;
  if(selected === 'current'){
    // "Šis mēnesis" = DZĪVAIS periods (periodKey), nevis šodienas kalendārais mēnesis —
    // citādi pēc mēneša maiņas, kamēr vēl rediģē iepriekšējo, visi maksājumi tiktu
    // sabīdīti uz jaunā mēneša 1. dienu.
    const [ly, lm] = liveMonthKey().split('-').map(Number);
    bills = state.bills||[]; year = ly; monthIdx0 = lm-1;
    categoriesSnapshot = null; // catFromSnapshot() fallback uz dzīvo catList()
  } else {
    const a = archiveCache.find(x=>x.id===selected);
    if(!a){ svg.innerHTML=''; return; }
    const m = /^(\d{4})-(\d{2})$/.exec(archiveMonthId(a));
    if(!m){ svg.innerHTML=''; return; }
    bills = a.bills||[]; year = +m[1]; monthIdx0 = +m[2]-1;
    categoriesSnapshot = a.categories;
  }

  const dayItems = dailySpendingDetails(bills, year, monthIdx0);
  const totals = dayItems.map(items => items.reduce((s,it)=>s+it.amount,0));
  const trend = movingAverage(totals, 5);
  const days = totals.length;

  // Konsekventa kategoriju secība visā mēnesī (tāda pati loģika kā
  // renderCategoryChart() — kopējais tēriņš DESC), lai viena kategorija vienmēr
  // ieņem to pašu vietu stabiņa iekšā neatkarīgi no dienas.
  const totalByCat = {};
  dayItems.forEach(items => items.forEach(it => { totalByCat[it.cat] = (totalByCat[it.cat]||0) + it.amount; }));
  const catOrder = Object.entries(totalByCat).sort((a,b)=>b[1]-a[1]).map(([k])=>k);

  // Šaurā ekrānā (≤760px) viss mēnesis ietilpst konteinera platumā bez horizontālas
  // ritināšanas: stabiņu platums izrēķināts no pieejamā platuma. Platā ekrānā — kā līdz šim
  // (14px stabiņi); overflow-x:auto paliek kā rezerve, lai tooltip pozicionēšana neizjūk.
  let barW = 14, gap = 4;
  const padTop = 24, padBottom = 30, chartH = 180;
  const wrapEl = svg.parentElement;
  const cs = wrapEl ? getComputedStyle(wrapEl) : null;
  const availW = wrapEl ? wrapEl.clientWidth - (parseFloat(cs.paddingLeft)||0) - (parseFloat(cs.paddingRight)||0) : 0;
  if(window.innerWidth <= 760 && availW > 120 && days*(barW+gap)+gap > availW){
    gap = 2;
    barW = Math.max(3, (availW - gap*(days+1)) / days);
  }
  const plotH = chartH - padTop - padBottom;
  const maxVal = Math.max(...totals, 1);
  const width = Math.round((days*(barW+gap)+gap)*100)/100;
  const baseY = chartH - padBottom;
  const xCenter = i => gap + i*(barW+gap) + barW/2;
  const yFor = v => baseY - (v/maxVal)*plotH;

  svg.setAttribute('viewBox', `0 0 ${width} ${chartH}`);
  svg.setAttribute('width', width);
  svg.setAttribute('height', chartH);
  svg.innerHTML = '';
  hideDailyTooltip();

  const ns = 'http://www.w3.org/2000/svg';
  const baseLine = document.createElementNS(ns,'line');
  baseLine.setAttribute('x1', 0); baseLine.setAttribute('x2', width);
  baseLine.setAttribute('y1', baseY); baseLine.setAttribute('y2', baseY);
  baseLine.setAttribute('class', 'trend-zero-line');
  svg.appendChild(baseLine);

  dayItems.forEach((items,i)=>{
    let stackY = baseY;
    const dayByCat = {};
    items.forEach(it => { (dayByCat[it.cat] = dayByCat[it.cat]||[]).push(it); });
    catOrder.forEach(cat=>{
      const catItems = dayByCat[cat];
      if(!catItems || !catItems.length) return;
      const catTotal = catItems.reduce((s,it)=>s+it.amount,0);
      // Minimums nedaudz augstāks par citiem grafikiem (1.5) — dienas stabiņā var
      // sakrāties vairākas mazas kategorijas vienlaicīgi, un pārāk plāni segmenti
      // kļūst praktiski neiespējami precīzi trāpīt ar pirkstu touch ierīcē.
      const segH = Math.max((catTotal/maxVal)*plotH, 3);
      const { name, color } = catFromSnapshot(categoriesSnapshot, cat);
      const rect = document.createElementNS(ns,'rect');
      rect.setAttribute('x', gap+i*(barW+gap)); rect.setAttribute('y', stackY-segH);
      rect.setAttribute('width', barW); rect.setAttribute('height', segH);
      rect.setAttribute('rx', 1.5);
      rect.setAttribute('fill', color);
      rect.setAttribute('class', 'daily-bar');
      const dayLabel = `${i+1}.` + ' ' + name;
      rect.addEventListener('pointerenter', e=>{ if(e.pointerType==='mouse' && !dailyTooltipPinned) showDailyTooltip(rect, dayLabel, catTotal, color, catItems); });
      rect.addEventListener('pointerleave', e=>{ if(e.pointerType==='mouse' && !dailyTooltipPinned) hideDailyTooltip(); });
      rect.addEventListener('click', e=>{
        e.stopPropagation();
        dailyTooltipPinned = false;
        showDailyTooltip(rect, dayLabel, catTotal, color, catItems);
        dailyTooltipPinned = true;
      });
      svg.appendChild(rect);
      stackY -= segH;
    });
    // Reta dienu numerācija (1/5/10/15/20/25/pēdējā) — visu 31 uzrakstīt nesalasāmi šaurā vietā.
    if(i===0 || i===days-1 || ((i+1)%5===0 && days-(i+1) > 2)){
      const label = document.createElementNS(ns,'text');
      label.setAttribute('x', xCenter(i)); label.setAttribute('y', chartH-8);
      label.setAttribute('class', 'trend-label');
      label.textContent = i+1;
      svg.appendChild(label);
    }
  });

  // Gluda trenda līkne — kvadrātiskās Bezjē līknes caur katru punktu (vadības
  // punkts = pats punkts, beigu punkts = nākamā punkta viduspunkts), vienkārša
  // lēta gludināšanas tehnika bez ārējām bibliotēkām.
  let d = `M ${xCenter(0)} ${yFor(trend[0])}`;
  for(let i=0;i<trend.length-1;i++){
    const x1=xCenter(i), y1=yFor(trend[i]), x2=xCenter(i+1), y2=yFor(trend[i+1]);
    const mx=(x1+x2)/2, my=(y1+y2)/2;
    d += ` Q ${x1} ${y1} ${mx} ${my}`;
  }
  d += ` T ${xCenter(trend.length-1)} ${yFor(trend[trend.length-1])}`;
  const path = document.createElementNS(ns,'path');
  path.setAttribute('d', d);
  path.setAttribute('class', 'daily-trend-line');
  svg.appendChild(path);
}
$('trendsDailyMonthSelect').addEventListener('change', renderDailySpendingChart);
// Pagriežot ierīci / mainot loga platumu — pārrēķina dienas grafika stabiņu platumu.
let dailyChartResizeTimer = null;
window.addEventListener('resize', ()=>{
  clearTimeout(dailyChartResizeTimer);
  dailyChartResizeTimer = setTimeout(()=>{
    const c = $('trendsDailyChart');
    if(c && c.parentElement && c.parentElement.clientWidth > 0 && currentUser) renderDailySpendingChart();
  }, 150);
});

function renderTrends(){
  populateDailyMonthSelect();
  renderDailySpendingChart();

  const emptyNote = $('trendsEmptyNote');
  const chartsWrap = $('trendsCharts');
  const months = trendMonths();

  if(months.length < 2){
    chartsWrap.classList.add('hidden');
    emptyNote.classList.remove('hidden');
    return;
  }
  chartsWrap.classList.remove('hidden');
  emptyNote.classList.add('hidden');
  renderRemainingChart(months);
  renderIncomeExpenseChart(months);
  renderCategoryChart(months);
}

// "Atlikums pa mēnešiem" — viens stabiņš/mēnesī, aug uz augšu (pozitīvs) vai uz
// leju (negatīvs) no nulles līnijas.
function renderRemainingChart(months){
  const svg = $('trendsChart');
  // padBottom must fit TWO stacked text lines below the plot floor (amount label
  // for a negative bar, then the month label) — a negative bar at max height
  // reaches exactly the plot floor, so there's no slack unless these offsets are
  // spaced apart deliberately (an earlier version had them only 4px apart, which
  // visually merged into one blob).
  const barW = 56, gap = 18, padTop = 28, padBottom = 56, chartH = 220;
  const midY = padTop + (chartH - padTop - padBottom) / 2;
  const halfH = (chartH - padTop - padBottom) / 2;
  const maxAbs = Math.max(...months.map(m => Math.abs(m.remaining)), 1);
  const width = months.length * (barW + gap) + gap;

  svg.setAttribute('viewBox', `0 0 ${width} ${chartH}`);
  svg.setAttribute('width', width);
  svg.setAttribute('height', chartH);
  svg.innerHTML = '';

  const ns = 'http://www.w3.org/2000/svg';
  const zeroLine = document.createElementNS(ns,'line');
  zeroLine.setAttribute('x1', 0); zeroLine.setAttribute('x2', width);
  zeroLine.setAttribute('y1', midY); zeroLine.setAttribute('y2', midY);
  zeroLine.setAttribute('class', 'trend-zero-line');
  svg.appendChild(zeroLine);

  months.forEach((m,i)=>{
    const x = gap + i*(barW+gap);
    const barH = Math.max((Math.abs(m.remaining)/maxAbs) * halfH, 2);
    const y = m.remaining >= 0 ? midY - barH : midY;

    const bar = document.createElementNS(ns,'rect');
    bar.setAttribute('x', x); bar.setAttribute('y', y);
    bar.setAttribute('width', barW); bar.setAttribute('height', barH);
    bar.setAttribute('rx', 4);
    bar.setAttribute('class', 'trend-bar ' + (m.remaining>=0 ? 'trend-bar-pos' : 'trend-bar-neg'));
    svg.appendChild(bar);

    const amt = document.createElementNS(ns,'text');
    amt.setAttribute('x', x + barW/2);
    amt.setAttribute('y', m.remaining>=0 ? y - 6 : y + barH + 16);
    amt.setAttribute('class', 'trend-amount');
    amt.textContent = fmt(m.remaining);
    svg.appendChild(amt);

    const label = document.createElementNS(ns,'text');
    label.setAttribute('x', x + barW/2);
    label.setAttribute('y', chartH - padBottom + 34);
    label.setAttribute('class', 'trend-label');
    label.textContent = m.label;
    svg.appendChild(label);
  });
}

// "Ienākumi vs izdevumi" — divi stabiņi blakus katram mēnesim, kopīga bāzes līnija
// apakšā (abas vērtības vienmēr >=0, nav zero-crossing kā atlikuma grafikā).
function renderIncomeExpenseChart(months){
  const svg = $('trendsIncomeExpenseChart');
  const pairW = 56, barW = 24, gap = 18, padTop = 28, padBottom = 40, chartH = 220;
  const plotH = chartH - padTop - padBottom;
  const maxAbs = Math.max(...months.map(m => Math.max(m.archIncome, m.total)), 1);
  const width = months.length * (pairW + gap) + gap;

  svg.setAttribute('viewBox', `0 0 ${width} ${chartH}`);
  svg.setAttribute('width', width);
  svg.setAttribute('height', chartH);
  svg.innerHTML = '';

  const ns = 'http://www.w3.org/2000/svg';
  const baseY = chartH - padBottom;
  const baseLine = document.createElementNS(ns,'line');
  baseLine.setAttribute('x1', 0); baseLine.setAttribute('x2', width);
  baseLine.setAttribute('y1', baseY); baseLine.setAttribute('y2', baseY);
  baseLine.setAttribute('class', 'trend-zero-line');
  svg.appendChild(baseLine);

  months.forEach((m,i)=>{
    const pairX = gap + i*(pairW+gap);
    [
      { val: m.archIncome, cls: 'trend-bar-pos', x: pairX },
      { val: m.total, cls: 'trend-bar-neg', x: pairX + barW + 4 }
    ].forEach((bar,bi)=>{
      const barH = Math.max((bar.val/maxAbs) * plotH, 2);
      const rect = document.createElementNS(ns,'rect');
      rect.setAttribute('x', bar.x); rect.setAttribute('y', baseY - barH);
      rect.setAttribute('width', barW); rect.setAttribute('height', barH);
      rect.setAttribute('rx', 3);
      rect.setAttribute('class', 'trend-bar ' + bar.cls);
      svg.appendChild(rect);

      // The two bars in a pair often land at nearly the same height (income ≈
      // expenses), which would put both amount labels at the same y — since
      // they're horizontally close (narrow bars), that merges into one
      // unreadable blob. Giving the second label a fixed extra lift avoids the
      // collision unconditionally, not just when heights happen to differ.
      const amt = document.createElementNS(ns,'text');
      amt.setAttribute('x', bar.x + barW/2);
      amt.setAttribute('y', baseY - barH - 6 - (bi===1 ? 12 : 0));
      amt.setAttribute('class', 'trend-amount trend-amount-sm');
      amt.textContent = fmt(bar.val);
      svg.appendChild(amt);
    });

    const label = document.createElementNS(ns,'text');
    label.setAttribute('x', pairX + pairW/2);
    label.setAttribute('y', baseY + 18);
    label.setAttribute('class', 'trend-label');
    label.textContent = m.label;
    svg.appendChild(label);
  });
}

// "Izdevumi pa kategorijām laika gaitā" — sakrauti (stacked) stabiņi, segmenti
// KONSEKVENTĀ secībā (kopējais tēriņš DESC visos redzamajos mēnešos) visiem
// mēnešiem, lai salīdzināšana starp stabiņiem būtu viegla. Katra segmenta krāsa/
// nosaukums nāk no TĀ PAŠA mēneša categories snapshot (sk. catFromSnapshot()).
// Kategoriju grafika hover/tap — tāpat kā donut grafikam: īsts hover TIKAI pelei
// (pointerType==='mouse'), tap-to-pin touch ierīcēm (sk. showDonutTooltip()/
// hideDonutTooltip() vēsturi — pointerenter/pointerleave paši par sevi neuzticami
// strādā uz touch, tāpēc nešķiro pēc pointerType, atkārtotu to pašu kļūdu).
// Uzbrauc/pieskaries VAI nu segmentam VAI leģendas rindai ar to pašu kategorijas
// atslēgu — izgaismojas VISI segmenti/rindas ar to pašu atslēgu VISOS mēnešos,
// pārējie pieblāvējas, lai vienas kategorijas tendenci būtu viegli izsekot.
let trendCatPinnedKey = null;
function highlightTrendCat(key){
  document.querySelectorAll('.trend-seg, .trends-cat-legend .cat-row').forEach(el=>{
    const match = el.dataset.catKey === key;
    el.classList.toggle('dim', !match);
    el.classList.toggle('lit', match);
  });
}
function clearTrendCatHighlight(){
  trendCatPinnedKey = null;
  $('trendsCatTooltip').classList.add('hidden');
  document.querySelectorAll('.trend-seg, .trends-cat-legend .cat-row').forEach(el=>el.classList.remove('dim','lit'));
}
function showCatSegTooltip(segEl, name, amount, color){
  const wrap = segEl.closest('.trends-chart-wrap');
  const tooltip = $('trendsCatTooltip');
  const segRect = segEl.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  $('tctSwatch').style.background = color;
  $('tctName').textContent = name;
  $('tctAmt').textContent = fmt(amount);
  let x = segRect.left - wrapRect.left + segRect.width/2 + wrap.scrollLeft;
  tooltip.style.left = x + 'px';
  tooltip.style.top = (segRect.top - wrapRect.top + wrap.scrollTop) + 'px';
  tooltip.classList.remove('hidden');
  // Sk. showDailyTooltip() komentāru — tā pati malas apgriešanas korekcija.
  const tRect = tooltip.getBoundingClientRect();
  if(tRect.left < wrapRect.left) x += (wrapRect.left - tRect.left) + 4;
  else if(tRect.right > wrapRect.right) x -= (tRect.right - wrapRect.right) + 4;
  tooltip.style.left = x + 'px';
}
// Tap jebkur ārpus kategoriju grafika/leģendas aizver piespraustu izcēlumu —
// piesiets VIENU REIZI moduļa ielādes brīdī, ne katrā renderCategoryChart()
// izsaukumā (citādi dublētos ar katru re-renderēšanu).
document.addEventListener('click', (e)=>{
  if(trendCatPinnedKey && !e.target.closest('#trendsCategoryChart') && !e.target.closest('.trends-cat-legend')){
    clearTrendCatHighlight();
  }
});
let trendCatLegendExpanded = false;
$('trendsCatLegendToggle').addEventListener('click', ()=>{
  trendCatLegendExpanded = !trendCatLegendExpanded;
  renderTrends();
});

function renderCategoryChart(months){
  const svg = $('trendsCategoryChart');
  const legend = $('trendsCategoryLegend');
  const barW = 56, gap = 18, padTop = 28, padBottom = 40, chartH = 220;
  const plotH = chartH - padTop - padBottom;

  // Katra mēneša izdevumi sagrupēti pa kategorijām (tāda pati loģika kā
  // renderCategories() dara dzīvajiem datiem, tikai uz arhivētajiem a.bills).
  const monthSums = months.map(m=>{
    const sums = {};
    m.bills.forEach(b=>{ const c=b.cat||'cits'; sums[c]=(sums[c]||0)+billAmount(b); });
    return sums;
  });

  const totalByKey = {};
  monthSums.forEach(sums=>{
    Object.entries(sums).forEach(([k,v])=>{ totalByKey[k]=(totalByKey[k]||0)+v; });
  });
  const orderedKeys = Object.entries(totalByKey).sort((a,b)=>b[1]-a[1]).map(([k])=>k);

  const maxTotal = Math.max(...months.map(m=>m.total), 1);
  const width = months.length * (barW + gap) + gap;

  svg.setAttribute('viewBox', `0 0 ${width} ${chartH}`);
  svg.setAttribute('width', width);
  svg.setAttribute('height', chartH);
  svg.innerHTML = '';

  const ns = 'http://www.w3.org/2000/svg';
  const baseY = chartH - padBottom;
  const baseLine = document.createElementNS(ns,'line');
  baseLine.setAttribute('x1', 0); baseLine.setAttribute('x2', width);
  baseLine.setAttribute('y1', baseY); baseLine.setAttribute('y2', baseY);
  baseLine.setAttribute('class', 'trend-zero-line');
  svg.appendChild(baseLine);

  months.forEach((m,i)=>{
    const x = gap + i*(barW+gap);
    let stackY = baseY;
    orderedKeys.forEach(key=>{
      const val = monthSums[i][key];
      if(!val) return;
      const segH = (val/maxTotal) * plotH;
      const { name, color } = catFromSnapshot(m.categories, key);
      const rect = document.createElementNS(ns,'rect');
      rect.setAttribute('x', x); rect.setAttribute('y', stackY - segH);
      rect.setAttribute('width', barW); rect.setAttribute('height', segH);
      rect.setAttribute('fill', color);
      rect.setAttribute('class', 'trend-seg');
      rect.dataset.catKey = key;
      rect.addEventListener('pointerenter', e=>{ if(e.pointerType==='mouse'){ highlightTrendCat(key); showCatSegTooltip(rect, name, val, color); } });
      rect.addEventListener('pointerleave', e=>{ if(e.pointerType==='mouse') clearTrendCatHighlight(); });
      rect.addEventListener('click', ()=>{
        if(trendCatPinnedKey === key){ clearTrendCatHighlight(); }
        else { trendCatPinnedKey = key; highlightTrendCat(key); showCatSegTooltip(rect, name, val, color); }
      });
      svg.appendChild(rect);
      stackY -= segH;
    });

    if(m.total>0){
      const amt = document.createElementNS(ns,'text');
      amt.setAttribute('x', x + barW/2);
      amt.setAttribute('y', baseY - (m.total/maxTotal)*plotH - 6);
      amt.setAttribute('class', 'trend-amount trend-amount-sm');
      amt.textContent = fmt(m.total);
      svg.appendChild(amt);
    }

    const label = document.createElementNS(ns,'text');
    label.setAttribute('x', x + barW/2);
    label.setAttribute('y', baseY + 18);
    label.setAttribute('class', 'trend-label');
    label.textContent = m.label;
    svg.appendChild(label);
  });

  // Leģenda no PĒDĒJĀ (jaunākā) redzamā mēneša kategoriju saraksta — vienkāršošanas
  // lēmums, sk. plāna piezīmi; atsevišķie stabiņu segmenti tik un tā paliek
  // vēsturiski precīzi neatkarīgi no leģendas. Rādīti TIKAI pirmie 5 pēc noklusējuma —
  // "Rādīt vairāk" poga (piesieta VIENU REIZI ārpus šīs funkcijas) atklāj pārējos.
  const CAT_LEGEND_LIMIT = 5;
  legend.innerHTML = '';
  const lastMonth = months[months.length-1];
  const visibleKeys = orderedKeys.filter(key=>totalByKey[key]);
  const keysToShow = trendCatLegendExpanded ? visibleKeys : visibleKeys.slice(0, CAT_LEGEND_LIMIT);
  keysToShow.forEach(key=>{
    const { name, color } = catFromSnapshot(lastMonth.categories, key);
    const row = document.createElement('div');
    row.className = 'cat-row';
    row.dataset.catKey = key;
    row.innerHTML = `<span class="cat-swatch" style="background:${color}"></span><span class="cat-name">${escapeHtml(name)}</span>`;
    row.addEventListener('pointerenter', e=>{ if(e.pointerType==='mouse') highlightTrendCat(key); });
    row.addEventListener('pointerleave', e=>{ if(e.pointerType==='mouse') clearTrendCatHighlight(); });
    row.addEventListener('click', ()=>{
      if(trendCatPinnedKey === key){ clearTrendCatHighlight(); }
      else { trendCatPinnedKey = key; highlightTrendCat(key); }
    });
    legend.appendChild(row);
  });

  const toggleBtn = $('trendsCatLegendToggle');
  if(visibleKeys.length > CAT_LEGEND_LIMIT){
    toggleBtn.classList.remove('hidden');
    toggleBtn.textContent = trendCatLegendExpanded ? t('common.show_less') : t('common.show_more');
  } else {
    toggleBtn.classList.add('hidden');
  }
}

$('closeMonthBtn').addEventListener('click', async ()=>{
  const key = liveMonthKey();
  const existing = archiveCache.find(a=>a.id===key);
  const label = archiveNameForKey((state.periodName||'').trim(), key);
  const displayLabel = label || monthLabel(key);
  const msg = existing
    ? t('archive.confirm_overwrite', {label: displayLabel})
    : t('archive.confirm_save', {label: displayLabel});
  if(!(await askConfirm(msg))) return;
  try {
    const snapshot = {
      income: state.income,
      bills: structuredClone(state.bills),
      credits: structuredClone(state.credits),
      extraIncome: structuredClone(state.extraIncome||[]),
      categories: structuredClone(catList()),
      archivedAt: Date.now()
    };
    if(label) snapshot.name = label;
    else if(existing && existing.name) snapshot.name = existing.name;
    await setDoc(doc(db, 'budgets', roomId, 'archive', key), snapshot);
    await loadArchive();
    toast(t('archive.saved', {label: displayLabel}));
  } catch(e){
    showAlert(t('archive.save_failed', {msg: e.message}));
  }
});

$('archiveList').addEventListener('click', async e=>{
  if(e.target.dataset.view){ openArchiveModal(e.target.dataset.view); }
  if(e.target.dataset.adup){
    const src = archiveCache.find(x=>x.id===e.target.dataset.adup);
    if(!src) return;
    const newId = 'kopija-' + Date.now();
    const baseName = archName(src);
    const copy = {
      name: baseName + t('archive.duplicate_suffix'),
      income: src.income,
      bills: structuredClone(src.bills||[]),
      credits: structuredClone(src.credits||[]),
      extraIncome: structuredClone(src.extraIncome||[]),
      archivedAt: Date.now()
    };
    e.target.textContent = t('archive.duplicating');
    try {
      await setDoc(doc(db, 'budgets', roomId, 'archive', newId), copy);
      await loadArchive();
      openArchiveModal(newId);
    } catch(err){
      e.target.textContent = t('archive.duplicate');
      showAlert(t('archive.duplicate_failed', {msg: err.message}));
    }
  }
  if(e.target.dataset.adel){
    const key = e.target.dataset.adel;
    const label = archName(archiveCache.find(x=>x.id===key)||{id:key});
    if(await askConfirm(t('archive.confirm_delete', {label}), {danger:true, okLabel:t('common.delete_title')})){
      try { await deleteDoc(doc(db, 'budgets', roomId, 'archive', key)); await loadArchive(); }
      catch(err){ showAlert(t('archive.delete_failed', {msg: err.message})); }
    }
  }
  // "Atjaunot" — pārkopē arhivētā mēneša ienākumu/rēķinu/kredītu/papildu ienākumu
  // datus 1:1 atpakaļ AKTUĀLAJĀ (dzīvajā) budžetā. Domāts, lai atgūtu no nejaušas
  // "Jauns mēnesis" nospiešanas (sk. incidentu 2026-09-09) BEZ manuālas pārrakstīšanas
  // pa vienam ierakstam. Kategorijas UN reminders/savingsGoals/salaryDay APZINĀTI
  // netiek skartas — tās nav mēnesim-specifiskas, un arhīva `categories` lauks ir
  // tikai vēsturisks snapshot krāsu/nosaukumu vajadzībām, ne dzīvais avots.
  if(e.target.dataset.arestore){
    const key = e.target.dataset.arestore;
    const src = archiveCache.find(x=>x.id===key);
    if(!src) return;
    const label = archName(src);
    if(!(await askConfirm(t('archive.confirm_restore', {label, current: currentPeriodLabel()})))) return;
    state.income = Number(src.income)||0;
    state.bills = structuredClone(src.bills||[]);
    state.credits = structuredClone(src.credits||[]);
    state.extraIncome = structuredClone(src.extraIncome||[]);
    if(label) state.periodName = label;
    const restoredKey = archiveMonthId(src);
    if(validMonthKey(restoredKey)) state.periodKey = restoredKey;
    render(); pushNow();
    toast(t('archive.restore_done', {label}));
  }
});

function openArchiveModal(key){
  const a = archiveCache.find(x=>x.id===key);
  if(!a) return;
  // Work on a draft copy; only persist on "Saglabāt izmaiņas"
  let draft = {
    name: (a.name||'').trim(),
    income: Number(a.income)||0,
    bills: structuredClone(a.bills||[]),
    credits: structuredClone(a.credits||[]),
    extraIncome: structuredClone(a.extraIncome||[])
  };
  let dirty = false;
  let locked = true;

  const root = $('modalRoot');
  root.innerHTML = `
    <div class="modal-back" id="modalBack">
      <div class="modal">
        <button class="modal-close" id="modalClose">×</button>
        <div class="arch-name-edit">
          <input id="archNameInput" value="${escapeHtml(archName(a))}" placeholder="${escapeHtml(monthLabel(key))}">
        </div>
        <div class="msub">${/^\d{4}-\d{2}$/.test(key) ? monthLabel(key)+' · ' : ''}${t('archive_modal.archived_on', {date: a.archivedAt ? fmtDate(a.archivedAt) : ''})}</div>

        <div class="mini-summary" id="mMini"></div>

        <h4 style="margin:0 0 4px;font-family:Georgia,serif;">${t('archive_modal.income_title')}</h4>
        <div class="m-income">€ <input id="mIncome" type="number" step="0.01" inputmode="decimal" value="${Number(draft.income)||0}"></div>

        <h4 style="margin:18px 0 4px;font-family:Georgia,serif;display:flex;justify-content:space-between;align-items:baseline;">${t('archive_modal.bills_title')} <span id="mPaidInfo" style="font-family:inherit;font-size:12px;font-weight:400;color:var(--muted);"></span></h4>
        <div id="mBills"></div>
        <button class="btn ghost sm add-line" id="mAddBill">${t('archive_modal.add_bill')}</button>

        <h4 style="margin:18px 0 4px;font-family:Georgia,serif;">${t('archive_modal.extra_income_title')}</h4>
        <div id="mExtraIncome"></div>
        <button class="btn ghost sm add-line" id="mAddExtraIncome">${t('archive_modal.add_extra_income')}</button>

        <h4 style="margin:18px 0 4px;font-family:Georgia,serif;">${t('archive_modal.credits_title')}</h4>
        <div id="mCredits"></div>
        <button class="btn ghost sm add-line" id="mAddCredit">${t('archive_modal.add_credit')}</button>

        <div class="m-savebar">
          <span class="status" id="mStatus">${t('archive_modal.view_only')}</span>
          <span class="spacer"></span>
          <button class="btn ghost sm" id="mCancel">${t('common.close')}</button>
          <button class="btn" id="mSave">${t('archive_modal.edit')}</button>
        </div>
      </div>
    </div>`;

  const catOpts = sel => { let opts = catList().map(c=>`<option value="${c.key}"${c.key===sel?' selected':''}>${escapeHtml(c.name)}</option>`).join(''); if(sel && !catList().some(c=>c.key===sel)) opts = `<option value="${sel}" selected>${escapeHtml(sel)}</option>` + opts; return opts; };

  function markDirty(){ dirty = true; $('mStatus').textContent = t('archive_modal.unsaved'); $('mStatus').style.color = 'var(--amber)'; }

  function renderMini(){
    const extraTotal = (draft.extraIncome||[]).reduce((s,e)=>s+(Number(e.amount)||0),0);
    const income = (Number(draft.income)||0) + extraTotal;
    const total = draft.bills.reduce((s,b)=>s+billAmount(b),0);
    const remaining = income - total;
    $('mMini').innerHTML = `
      <div class="ms"><div class="l">${t('budget.income_label')}</div><div class="v">${fmt(income)}</div></div>
      <div class="ms"><div class="l">${t('archive_modal.bills_title')}</div><div class="v">${fmt(total)}</div></div>
      <div class="ms"><div class="l">${t('budget.remaining_label')}</div><div class="v" style="color:${remaining>=0?'var(--green)':'var(--red)'}">${fmt(remaining)}</div></div>`;
    const paidCount = draft.bills.filter(isBillPaid).length;
    const paidSum = draft.bills.filter(isBillPaid).reduce((s,b)=>s+billAmount(b),0);
    $('mPaidInfo').textContent = t('archive_modal.paid_count', {paid: paidCount, total: draft.bills.length, sum: fmt(paidSum)});
  }

  function renderBills(){
    const c = $('mBills'); c.innerHTML = '';
    draft.bills.forEach((b,i)=>{
      const row = document.createElement('div');
      const isSumB = b.type==='summing';
      row.className = 'ebill' + (b.paid?' paid':''); row.dataset.cat = b.cat||'cits'; row.dataset.idx = i;
      row.innerHTML = `
        <div class="ehandle" data-edrag="${i}" title="${t('archive_modal.drag_title')}" style="border-left-color:${catColor(b.cat||'cits')}"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></div>
        ${isSumB
          ? `<div class="echk echk-auto" title="${t('archive_modal.summing_auto_title')}"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></div>`
          : `<button class="echk" data-echk="${i}" title="${t('archive_modal.paid_title')}"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></button>`}
        <input class="ename" value="${escapeHtml(b.name||'')}" data-ei="${i}" data-ef="name" placeholder="${t('bills.name_placeholder')}">
        <div class="epaid-info">
          <span class="pay-badge ${isBillPaid(b)?'yes':'no'}">${isSumB?t('archive_modal.auto_paid_badge'):(b.paid?t('archive_modal.paid_badge'):t('archive_modal.unpaid_badge'))}</span>
          ${(!isSumB && b.paid) ? `<input class="edate" type="date" value="${b.paidDate||''}" data-ei="${i}" data-ef="paidDate" title="${t('archive_modal.paid_date_title')}">` : ''}
        </div>
        <div class="eamt-wrap"><span class="e-eur">€</span>${b.type==='summing' ? `<span class="eamt" style="display:inline-block;" title="${t('archive_modal.sum_from_entries_title', {count: (b.entries||[]).length})}">${fmtPlain(billAmount(b))}</span>` : `<input class="eamt" type="number" step="0.01" inputmode="decimal" value="${Number(b.amount)||0}" data-ei="${i}" data-ef="amount">`}</div>
        <div style="display:flex;gap:4px;align-items:center;">
          <select class="ecat" data-ei="${i}" data-ef="cat">${catOpts(b.cat||'cits')}</select>
          <button class="edel" data-edel="${i}" title="${t('common.delete_title')}">×</button>
        </div>`;
      c.appendChild(row);
      // Summējoša rēķina epizodes — pati summa rindā augstāk ir tikai to kopsumma;
      // bez šī sub-bloka atsevišķie ieraksti (datums/piezīme/summa) vispār nekad
      // nebija redzami Arhīva skatā, kaut arī tie visu laiku bija saglabāti datos
      // (izmantoti Tendences "Dienas tēriņi" grafikā) — lietotājs pamanīja šo spraugu.
      if(isSumB){
        const sub = document.createElement('div');
        sub.className = 'entries';
        const entriesHtml = (b.entries||[]).length
          ? (b.entries||[]).map((e,ei)=>`
            <div class="entry-row">
              <span class="entry-date">${escapeHtml(fmtDate(e.date))}</span>
              <span class="entry-note">${escapeHtml(e.note||'')}</span>
              <span class="entry-amt">${fmt(Number(e.amount)||0)}</span>
              <button class="entry-del" data-eentrydel="${i}" data-eentryidx="${ei}" title="${t('bills.delete_entry_title')}">×</button>
            </div>`).join('')
          : `<div class="entry-empty">${t('bills.no_entries_yet')}</div>`;
        sub.innerHTML = `<div class="entries-list">${entriesHtml}</div>`;
        c.appendChild(sub);
      }
    });
  }

  function renderExtraIncome(){
    const c = $('mExtraIncome'); c.innerHTML = '';
    (draft.extraIncome||[]).forEach((it,i)=>{
      const row = document.createElement('div');
      row.className = 'extra-income-row';
      row.innerHTML = `
        <input type="date" class="eidate" value="${escapeHtml(it.date||'')}" data-eii="${i}" data-eif="date">
        <input class="einame" value="${escapeHtml(it.name||'')}" data-eii="${i}" data-eif="name" placeholder="${t('extra_income.name_placeholder')}">
        <div class="eamount-wrap"><span class="eur">€</span><input class="eamount" type="number" step="0.01" inputmode="decimal" value="${(Number(it.amount)||0).toFixed(2)}" data-eii="${i}" data-eif="amount"></div>
        <button class="edel" data-eidel="${i}" title="${t('extra_income.delete_title')}">×</button>`;
      c.appendChild(row);
    });
  }

  function renderCredits(){
    const c = $('mCredits'); c.innerHTML = '';
    draft.credits.forEach((cr,i)=>{
      const row = document.createElement('div');
      row.className = 'ecredit';
      row.innerHTML = `
        <input class="ec-name" value="${escapeHtml(cr.name||'')}" data-ci="${i}" data-cf="name" placeholder="${t('credits.name_placeholder')}">
        <div class="eamt-wrap"><span class="e-eur">€</span><input class="ec-amt" type="number" step="0.01" inputmode="decimal" value="${Number(cr.amount)||0}" data-ci="${i}" data-cf="amount"></div>
        <button class="edel" data-cdel="${i}" title="${t('common.delete_title')}">×</button>`;
      c.appendChild(row);
    });
    if(draft.credits.length){
      const ctotal = draft.credits.reduce((s,cr)=>s+(Number(cr.amount)||0),0);
      const foot = document.createElement('div');
      foot.className = 'ecredit-foot';
      foot.innerHTML = `<span>${t('archive_modal.total_label')}</span><span class="ec-total">${fmt(ctotal)}</span>`;
      c.appendChild(foot);
    }
  }

  function renderAll(){ renderMini(); renderBills(); renderExtraIncome(); renderCredits(); applyLock(); }
  function applyLock(){
    const modalEl = root.querySelector('.modal');
    if(modalEl) modalEl.classList.toggle('locked', locked);
    const nameInp = $('archNameInput'); if(nameInp) nameInp.readOnly = locked;
  }
  renderAll();

  // Income
  $('mIncome').addEventListener('input', e=>{ draft.income = parseFloat(e.target.value)||0; renderMini(); markDirty(); });
  $('archNameInput').addEventListener('input', ()=>markDirty());

  // Bills input
  $('mBills').addEventListener('input', e=>{
    const i=e.target.dataset.ei, f=e.target.dataset.ef; if(i===undefined) return;
    if(f==='amount'){ draft.bills[i].amount = parseFloat(e.target.value)||0; renderMini(); }
    else if(f==='name'){ draft.bills[i].name = e.target.value; }
    markDirty();
  });
  $('mBills').addEventListener('change', e=>{
    const f = e.target.dataset.ef;
    if(f==='cat'){ const i=e.target.dataset.ei; draft.bills[i].cat=e.target.value; const rowEl=e.target.closest('.ebill'); rowEl.dataset.cat=e.target.value; const h=rowEl.querySelector('.ehandle'); if(h) h.style.borderLeftColor=catColor(e.target.value); markDirty(); }
    else if(f==='paidDate'){ const i=e.target.dataset.ei; draft.bills[i].paidDate = e.target.value || null; markDirty(); }
  });
  $('mBills').addEventListener('click', e=>{
    const del=e.target.closest('[data-edel]'); const chk=e.target.closest('[data-echk]');
    const entryDel=e.target.closest('[data-eentrydel]');
    if(del){ const i=+del.dataset.edel; const removed=draft.bills[i]; const nm=(removed.name||'').trim(); draft.bills.splice(i,1); renderAll(); markDirty(); delToast(nm, ()=>{ draft.bills.splice(Math.min(i,draft.bills.length),0,removed); renderAll(); markDirty(); }); return; }
    if(entryDel){
      const i=+entryDel.dataset.eentrydel, ei=+entryDel.dataset.eentryidx;
      draft.bills[i].entries.splice(ei,1);
      renderAll(); markDirty();
      return;
    }
    if(chk){
      const i=+chk.dataset.echk;
      draft.bills[i].paid = !draft.bills[i].paid;
      // Šeit (atšķirībā no parastā "atzīmēt kā samaksātu" pogas Budžeta sadaļā)
      // nav sava datuma lauka rediģēšanai — bez šī paidDate paliktu tukšs, un
      // "Dienas tēriņi" grafiks šo rēķinu NEKAD neparādītu (tas tur meklē pēc
      // paidDate), kaut arī summā (Arhīvs/pārējie Tendences grafiki) tas jau tiek
      // ieskaitīts neatkarīgi no paid statusa. 1. datums šajā mēnesī ir labākais
      // pieejamais minējums, ja precīzā diena nav zināma.
      if(draft.bills[i].paid && !draft.bills[i].paidDate){
        const mk = archiveMonthId(a);
        draft.bills[i].paidDate = mk ? (mk + '-01') : todayStr();
      }
      renderAll(); markDirty();
    }
  });
  $('mAddBill').addEventListener('click', ()=>{ draft.bills.push({name:'',amount:0,cat:'cits'}); renderAll(); markDirty(); });

  // Extra income input
  $('mExtraIncome').addEventListener('input', e=>{
    const i=e.target.dataset.eii, f=e.target.dataset.eif; if(i===undefined) return;
    if(f==='amount') draft.extraIncome[i].amount = Math.round((parseFloat(e.target.value)||0)*100)/100;
    else draft.extraIncome[i][f] = e.target.value;
    if(f==='amount') renderMini();
    markDirty();
  });
  $('mExtraIncome').addEventListener('click', e=>{
    const del=e.target.closest('[data-eidel]'); if(!del) return;
    const i=+del.dataset.eidel; const removed=draft.extraIncome[i]; const nm=(removed.name||'').trim();
    draft.extraIncome.splice(i,1); renderAll(); markDirty();
    delToast(nm, ()=>{ draft.extraIncome.splice(Math.min(i,draft.extraIncome.length),0,removed); renderAll(); markDirty(); });
  });
  $('mAddExtraIncome').addEventListener('click', ()=>{
    draft.extraIncome.push({name:'', amount:0, date:todayStr()});
    renderAll(); markDirty();
    const n=document.querySelectorAll('#mExtraIncome .einame'); n[n.length-1]?.focus();
  });

  // Credits input
  $('mCredits').addEventListener('input', e=>{
    const i=e.target.dataset.ci, f=e.target.dataset.cf; if(i===undefined) return;
    if(f==='amount') draft.credits[i].amount = parseFloat(e.target.value)||0; else draft.credits[i].name = e.target.value;
    markDirty();
  });
  $('mCredits').addEventListener('click', e=>{
    const del=e.target.closest('[data-cdel]');
    if(del){ const i=+del.dataset.cdel; const removed=draft.credits[i]; const nm=(removed.name||'').trim(); draft.credits.splice(i,1); renderCredits(); markDirty(); delToast(nm, ()=>{ draft.credits.splice(Math.min(i,draft.credits.length),0,removed); renderCredits(); markDirty(); }); }
  });
  $('mAddCredit').addEventListener('click', ()=>{ draft.credits.push({name:'',amount:0}); renderCredits(); markDirty(); });

  // Drag reorder in modal
  let dFrom=null, dRow=null;
  const clearMarks=()=>document.querySelectorAll('#mBills .ebill').forEach(r=>r.classList.remove('drag-over','dragging'));
  $('mBills').addEventListener('pointerdown', e=>{
    const h=e.target.closest('.ehandle'); if(!h) return;
    e.preventDefault(); dRow=h.closest('.ebill'); dFrom=+dRow.dataset.idx; dRow.classList.add('dragging'); dRow.setPointerCapture?.(e.pointerId);
  });
  $('mBills').addEventListener('pointermove', e=>{
    if(dFrom===null) return;
    const t=document.elementFromPoint(e.clientX,e.clientY)?.closest('#mBills .ebill');
    document.querySelectorAll('#mBills .ebill').forEach(r=>{ if(r!==dRow) r.classList.remove('drag-over'); });
    if(t && t!==dRow) t.classList.add('drag-over');
  });
  $('mBills').addEventListener('pointerup', e=>{
    if(dFrom===null) return;
    const t=document.elementFromPoint(e.clientX,e.clientY)?.closest('#mBills .ebill');
    if(t && t!==dRow){ const to=+t.dataset.idx; const [m]=draft.bills.splice(dFrom,1); draft.bills.splice(to,0,m); renderAll(); markDirty(); }
    clearMarks(); dFrom=null; dRow=null;
  });
  $('mBills').addEventListener('pointercancel', ()=>{ clearMarks(); dFrom=null; dRow=null; });

  // Close / cancel with dirty guard
  async function tryClose(){
    if(dirty && !(await askConfirm(t('archive_modal.discard_confirm'), {danger:true, okLabel:t('dialog.discard')}))) return;
    root.innerHTML='';
  }
  $('modalBack').addEventListener('click', e=>{ if(e.target.id==='modalBack') tryClose(); });
  $('modalClose').addEventListener('click', tryClose);
  $('mCancel').addEventListener('click', tryClose);

  // Save
  $('mSave').addEventListener('click', async ()=>{
    // First click while locked → enter edit mode
    if(locked){
      locked = false;
      applyLock();
      $('mSave').textContent = t('archive_modal.save_changes');
      $('mStatus').textContent = t('archive_modal.edit_mode');
      $('mStatus').style.color = 'var(--muted)';
      $('mIncome')?.focus();
      return;
    }
    // Editing → save
    const nameRaw = $('archNameInput').value.trim();
    const nameVal = nameRaw === monthLabel(key) ? '' : nameRaw;
    const payload = {
      name: nameVal,
      income: draft.income,
      bills: draft.bills.map(b=> b.type==='summing'
        ? ({ name:b.name||'', type:'summing', limit:Number(b.limit)||0, entries:(b.entries||[]).map(e=>({amount:Number(e.amount)||0, note:e.note||'', date:e.date||''})), cat:b.cat||'cits', paid:!!b.paid })
        : ({ name:b.name||'', amount:Number(b.amount)||0, cat:b.cat||'cits', paid:!!b.paid, ...(b.paid && b.paidDate ? {paidDate:String(b.paidDate).slice(0,10)} : {}) })),
      credits: draft.credits.map(c=>({ name:c.name||'', amount:Number(c.amount)||0 })),
      extraIncome: (draft.extraIncome||[]).map(e=>({ name:e.name||'', amount:Number(e.amount)||0, date:e.date||'' })),
      archivedAt: a.archivedAt || Date.now()
    };
    const btn = $('mSave'); btn.textContent=t('archive_modal.saving'); btn.disabled=true;
    try {
      await setDoc(doc(db, 'budgets', roomId, 'archive', key), payload);
      const cached = archiveCache.find(x=>x.id===key);
      if(cached) Object.assign(cached, payload);
      renderArchive();
      dirty=false;
      // Return to view-only mode
      locked = true;
      applyLock();
      $('mStatus').textContent=t('archive_modal.saved'); $('mStatus').style.color='var(--green)';
      btn.textContent=t('archive_modal.edit'); btn.disabled=false;
    } catch(err){
      btn.textContent=t('archive_modal.save_changes'); btn.disabled=false;
      showAlert(t('archive_modal.save_failed', {msg: err.message}));
    }
  });
}

/* ═══════════════════════════════════════════════════════════════
   6. RĒĶINI — notikumi un logi
   Algas ievade, rēķinu rediģēšana galvenajā skatā, summējošo
   rēķinu epizožu pievienošana un limita iestatīšana.
   ═══════════════════════════════════════════════════════════════ */

// ---- Events ----
$('income').addEventListener('input', e=>{ state.income=parseFloat(e.target.value)||0; updateTotals(); scheduleSave(); });
$('billsList').addEventListener('click', e=>{
  const payBtn = e.target.closest('[data-pay]');
  const addEntryBtn = e.target.closest('[data-addentry]');
  const entryDelBtn = e.target.closest('[data-entrydel]');
  const limitBtn = e.target.closest('[data-limit]');
  const toggleBtn = e.target.closest('[data-toggle]');
  if(payBtn){
    const i=+payBtn.dataset.pay;
    state.bills[i].paid = !state.bills[i].paid;
    // paidDate: kad rēķins atzīmēts kā samaksāts, fiksējam ŠODIENAS datumu — vienīgais
    // veids, kā "Iztērēts šodien" (topbar pace) var zināt, kuri (ne-summējošie) rēķini
    // reāli apmaksāti tieši šodien, nevis kādā citā dienā šomēnes.
    if(state.bills[i].paid) state.bills[i].paidDate = todayStr();
    else delete state.bills[i].paidDate;
    render(); updateTotals(); scheduleSave(); return;
  }
  if(addEntryBtn){ openAddEntry(+addEntryBtn.dataset.addentry); return; }
  if(!limitBtn && !toggleBtn && !entryDelBtn && !e.target.closest('.drag-handle') && !e.target.closest('.entries') && Date.now()-lastBillDragEnd > 400){
    const rowEl = e.target.closest('.bill');
    if(rowEl){ openEditBill(+rowEl.dataset.idx); return; }
  }
  if(limitBtn){ openSetLimit(+limitBtn.dataset.limit); return; }
  if(toggleBtn){
    const i = +toggleBtn.dataset.toggle;
    const nowCollapsed = !collapsedBills.has(i);
    if(nowCollapsed) collapsedBills.add(i); else collapsedBills.delete(i);
    const entriesListEl = toggleBtn.closest('.entries').querySelector('.entries-list');
    if(entriesListEl) entriesListEl.classList.toggle('collapsed', nowCollapsed);
    toggleBtn.setAttribute('aria-expanded', String(!nowCollapsed));
    toggleBtn.title = nowCollapsed ? t('bills.show_entries_title') : t('bills.collapse_entries_title');
    return;
  }
  if(entryDelBtn){
    const bi=+entryDelBtn.dataset.entrydel, ei=+entryDelBtn.dataset.entryidx;
    const ent = state.bills[bi].entries[ei];
    state.bills[bi].entries.splice(ei,1); render(); scheduleSave();
    delToast(fmt(ent.amount) + (ent.date ? ' ('+fmtDate(ent.date)+')' : ''), ()=>{ const arr = state.bills[bi] && state.bills[bi].entries; if(!arr) return; arr.splice(Math.min(ei,arr.length),0,ent); render(); scheduleSave(); });
    return;
  }
});

// Dzēš rēķinu uzreiz un piedāvā "Atsaukt" (atjauno rēķinu savā vietā un tam piesaistīto
// atgādinājumu aktivitāti). Lieto gan rēķina rediģēšanas logs, gan (agrāk) rindas poga.
function deleteBillAt(i){
  const removed = state.bills[i];
  if(!removed) return;
  if(removed.goalId){ showAlert(t('bills.cant_delete_goal_linked')); return; }
  const removedId = removed.id;
  const prevActive = (state.reminders||[]).filter(r=>r.billId===removedId).map(r=>[r, r.active]);
  state.bills.splice(i,1);
  prevActive.forEach(([r])=>{ r.active = false; });
  render(); scheduleSave();
  delToast((removed.name||'').trim(), ()=>{
    state.bills.splice(Math.min(i,state.bills.length),0,removed);
    prevActive.forEach(([r,a])=>{ r.active = a; });
    render(); scheduleSave();
  });
}

// Rēķina rediģēšanas logs (v1.46.0) — rinda sarakstā ir tikai skatāma. `i` = indekss
// state.bills masīvā; jaunam rēķinam i=null un `draftBill` = vēl nepievienots objekts
// (pievieno tikai, nospiežot "Saglabāt", tāpēc atcelšana neatstāj tukšu rēķinu).
function openEditBill(i, draftBill){
  const isNew = i === null;
  const b = isNew ? draftBill : state.bills[i];
  if(!b) return;
  const isSum = b.type === 'summing';
  const root = $('modalRoot');
  const lbl = 'display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;';
  const fld = 'width:100%;font:inherit;font-size:16px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--ink);';
  root.innerHTML = `
    <div class="modal-back" id="ebBack">
      <div class="modal" style="max-width:420px;">
        <button class="modal-close" id="ebClose" aria-label="${t('common.close')}">×</button>
        <h3>${isNew ? t('bills.new_bill_title') : t('bills.edit_title')}</h3>
        <label style="${lbl}margin-top:6px;" for="ebName">${t('bills.name_label')}</label>
        <input id="ebName" type="text" maxlength="60" value="${escapeHtml(b.name||'')}" placeholder="${t('bills.name_placeholder')}" style="${fld}">
        ${isSum ? '' : `<label style="${lbl}" for="ebAmount">${t('bills.amount_label')}</label>
        <input id="ebAmount" type="number" step="0.01" inputmode="decimal" value="${Number(b.amount)||0}" style="${fld}">`}
        <label style="${lbl}" for="ebCat">${t('bills.category_label')}</label>
        <select id="ebCat" style="${fld}">${catOptions(b.cat||'cits')}</select>
        <div style="display:flex;gap:10px;margin-top:22px;justify-content:space-between;align-items:center;">
          ${isNew ? '<span></span>' : (b.goalId
            ? `<span class="set-hint" style="margin:0;">🔒 ${t('bills.delete_locked_title')}</span>`
            : `<button class="btn danger sm" id="ebDelete" type="button">${t('common.delete_title')}</button>`)}
          <span style="display:flex;gap:10px;">
            <button class="btn ghost sm" id="ebCancel" type="button">${t('common.cancel')}</button>
            <button class="btn" id="ebSave" type="button">${t('common.save')}</button>
          </span>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('ebBack').addEventListener('click', e=>{ if(e.target.id==='ebBack') close(); });
  $('ebClose').addEventListener('click', close);
  $('ebCancel').addEventListener('click', close);
  setTimeout(()=>$('ebName')?.focus(), 50);
  const doSave = ()=>{
    b.name = $('ebName').value;
    if(!isSum) b.amount = Math.round((parseFloat($('ebAmount').value)||0)*100)/100;
    b.cat = $('ebCat').value;
    if(isNew) state.bills.push(b);
    close(); render(); scheduleSave();
  };
  $('ebSave').addEventListener('click', doSave);
  root.querySelectorAll('#ebName, #ebAmount').forEach(el=>el.addEventListener('keydown', e=>{ if(e.key==='Enter'){ e.preventDefault(); doSave(); } }));
  $('ebDelete')?.addEventListener('click', ()=>{ close(); deleteBillAt(i); });
}

function openAddEntry(bi){
  const b = state.bills[bi];
  const root = $('modalRoot');
  root.innerHTML = `
    <div class="modal-back" id="aeBack">
      <div class="modal" style="max-width:420px;">
        <button class="modal-close" id="aeClose">×</button>
        <h3>${t('entry_modal.title')}</h3>
        <div class="msub">${t('entry_modal.subtitle', {name: escapeHtml(b.name||t('default_bill_name')), amount: fmt(billAmount(b))})}</div>
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:6px 0;">${t('entry_modal.amount_label')}</label>
        <input id="aeAmount" type="number" step="0.01" inputmode="decimal" placeholder="0.00" style="width:100%;font:inherit;font-size:18px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;">${t('entry_modal.note_label')}</label>
        <input id="aeNote" type="text" placeholder="${t('entry_modal.note_placeholder')}" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;">${t('entry_modal.date_label')}</label>
        <input id="aeDate" type="date" value="${todayStr()}" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
        <div style="display:flex;gap:10px;margin-top:20px;justify-content:flex-end;">
          <button class="btn ghost sm" id="aeCancel">${t('common.cancel')}</button>
          <button class="btn" id="aeSave">${t('common.add')}</button>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('aeBack').addEventListener('click', e=>{ if(e.target.id==='aeBack') close(); });
  $('aeClose').addEventListener('click', close);
  $('aeCancel').addEventListener('click', close);
  setTimeout(()=>$('aeAmount')?.focus(), 50);
  const doSave = ()=>{
    const amt = parseFloat($('aeAmount').value);
    if(!amt || amt<=0){ showAlert(t('entry_modal.amount_required')); return; }
    if(!state.bills[bi].entries) state.bills[bi].entries = [];
    state.bills[bi].entries.push({ amount: amt, note: $('aeNote').value.trim(), date: $('aeDate').value || todayStr() });
    close(); render(); scheduleSave();
  };
  $('aeSave').addEventListener('click', doSave);
  $('aeAmount').addEventListener('keydown', e=>{ if(e.key==='Enter') doSave(); });
}

function openSetLimit(bi){
  const b = state.bills[bi];
  const cur = Number(b.limit)||0;
  const root = $('modalRoot');
  root.innerHTML = `
    <div class="modal-back" id="slBack">
      <div class="modal" style="max-width:420px;">
        <button class="modal-close" id="slClose">×</button>
        <h3>${t('limit_modal.title')}</h3>
        <div class="msub">${t('limit_modal.subtitle', {name: escapeHtml(b.name||t('default_bill_name'))})}</div>
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:6px 0;">${t('limit_modal.amount_label')}</label>
        <input id="slAmount" type="number" step="0.01" inputmode="decimal" value="${cur>0?cur:''}" placeholder="piem. 100" style="width:100%;font:inherit;font-size:18px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
        <div style="font-size:12px;color:var(--muted);margin-top:8px;">${t('limit_modal.hint')}</div>
        <div style="display:flex;gap:10px;margin-top:20px;justify-content:flex-end;">
          <button class="btn ghost sm" id="slCancel">${t('common.cancel')}</button>
          <button class="btn" id="slSave">${t('common.save')}</button>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('slBack').addEventListener('click', e=>{ if(e.target.id==='slBack') close(); });
  $('slClose').addEventListener('click', close);
  $('slCancel').addEventListener('click', close);
  setTimeout(()=>$('slAmount')?.focus(), 50);
  const doSave = ()=>{
    const val = $('slAmount').value.trim();
    if(val===''){ delete state.bills[bi].limit; }
    else { const n=parseFloat(val); if(isNaN(n)||n<0){ showAlert(t('limit_modal.invalid_amount')); return; } state.bills[bi].limit = n; }
    close(); render(); scheduleSave();
  };
  $('slSave').addEventListener('click', doSave);
  $('slAmount').addEventListener('keydown', e=>{ if(e.key==='Enter') doSave(); });
}

// Progresē vienu uzkrājuma mērķa maksājumu "Jauns mēnesis" solī. Ja saistītais rēķins bija
// atzīmēts "Samaksāts", palielina paidInstallments — un, ja tas bija pēdējais maksājums,
// atzīmē mērķi kā sasniegtu un rēķins pazūd no saraksta (atgriež null). Ja NEBIJA samaksāts,
// progress NEmainās (izlaists maksājums — mērķis nobīdās, nevis turpina pēc kalendāra),
// rēķins vienkārši atkārtojas nākammēnes ar to pašu summu. Pēdējais maksājums vienmēr ir
// atlikums (starpība), nevis vienmērīga daļa, lai noapaļošana nekrātos.
// Cik katram kredītam tiks atskaitīts: mēneša maksājums, bet ne vairāk par atlikumu.
function creditAutoPayAmount(c){
  const pay = Number(c.monthly)||0, left = Number(c.amount)||0;
  return pay>0 && left>0 ? Math.min(pay, left) : 0;
}
function payCreditsForMonth(credits){
  return (credits||[]).map(c=>{
    const pay = creditAutoPayAmount(c);
    return pay>0 ? { ...c, amount: Math.round(((Number(c.amount)||0)-pay)*100)/100 } : c;
  });
}
function advanceGoalBill(bill){
  const goal = goalById(bill.goalId);
  if(!goal) return null;
  if(bill.paid){
    goal.paidInstallments = Math.min(goal.paidInstallments + 1, goal.months);
    if(goal.paidInstallments >= goal.months){
      goal.achieved = true;
      goal.achievedAt = todayStr();
      goal.billId = null;
      // Rēķins pazūd uz visiem laikiem (mērķis sasniegts) — atslēdz arī jebkuru tam
      // piesaistīto atgādinājumu, tāpat kā dara parastā rēķina dzēšana un pārējā
      // "Jauns mēnesis" tīrīšana — citādi tas paliktu mūžīgi "nokavēts" neeksistējošam
      // rēķinam.
      (state.reminders||[]).forEach(r=>{ if(r.billId===bill.id) r.active=false; });
      return null;
    }
  }
  const remaining = goal.months - goal.paidInstallments;
  const amount = remaining === 1
    ? Math.round((goal.targetAmount - goal.monthlyAmount * goal.paidInstallments) * 100) / 100
    : goal.monthlyAmount;
  return { ...bill, amount, paid: false, paidDate: null };
}

function openNewMonthModal(){
  if(!state.bills.length){ showAlert(t('new_month.no_bills')); return; }
  const root = $('modalRoot');
  const hasGoalBills = state.bills.some(b=>b.goalId);
  // Uzkrājumu mērķu rēķini apzināti IZSLĒGTI no šī checkbox saraksta — tie vienmēr tiek
  // pārcelti automātiski (sk. advanceGoalBill), lietotājs tos šeit nevar netīšām atzīmēt
  // dzēšanai. data-i saglabā ORIĢINĀLO indeksu state.bills, lai keepIdx zemāk sakristu.
  const rowsHtml = state.bills.map((b,i)=> b.goalId ? '' : `
    <label class="nm-row">
      <input type="checkbox" class="nm-keep" data-i="${i}" checked>
      <span class="nm-name">${escapeHtml(b.name||t('common.no_name'))}</span>
      <span class="nm-amt">${fmt(billAmount(b))}</span>
    </label>`).join('');
  const hintHtml = t('new_month.hint') + '<br><br>'
    + t('new_month.hint_archive', {label: `<strong>${escapeHtml(currentPeriodLabel())}</strong>`}) + ' '
    + t('new_month.hint_rename', {label: `<strong>${escapeHtml(monthLabel(nextPeriodKey()))}</strong>`})
    + (hasGoalBills ? t('new_month.hint_goals') : '');
  const creditTotal = state.creditAutoPay ? (state.credits||[]).reduce((s,c)=>s+creditAutoPayAmount(c),0) : 0;
  const creditHint = creditTotal>0 ? `<br><br>${t('new_month.hint_credits', {amount: `<strong>${fmt(creditTotal)}</strong>`})}` : '';
  // Šī darbība NEATGRIEZENISKI notīra summējošo rēķinu epizodes un papildu
  // ienākumus (arhivē tos, bet dzīvajā skatā tie pazūd) — reāls incidents parādīja,
  // ka telefons kabatā spēj "izgāt cauri" gan pogas klikšķim, gan pārlūka
  // confirm() dialogam. Rakstīšanas apstiprinājums (jāieraksta nākamā mēneša
  // nosaukums) ir daudz drošāks pret nejaušiem pieskārieniem, jo prasa reālu
  // teksta ievadi caur ekrāna tastatūru, ne tikai pieskārienu jebkurā vietā.
  const nextMonthLabel = monthLabel(nextPeriodKey());
  root.innerHTML = `
    <div class="modal-back" id="nmBack">
      <div class="modal" style="max-width:460px;">
        <button class="modal-close" id="nmClose">×</button>
        <h3>${t('new_month.title')}</h3>
        <div class="msub">${hintHtml}${creditHint}</div>
        <div class="nm-list">${rowsHtml}</div>
        <label class="nm-archive-opt"><input type="checkbox" id="nmArchiveFirst" checked> ${t('new_month.archive_first')}</label>
        <div class="nm-type-confirm">
          <label for="nmTypeConfirm">${t('new_month.type_confirm_label', {label: `<strong>${escapeHtml(nextMonthLabel)}</strong>`})}</label>
          <input type="text" id="nmTypeConfirm" autocomplete="off" placeholder="${escapeHtml(nextMonthLabel)}">
        </div>
        <div style="display:flex;gap:10px;margin-top:20px;justify-content:flex-end;">
          <button class="btn ghost sm" id="nmCancel">${t('common.cancel')}</button>
          <button class="btn" id="nmConfirm" disabled>${t('new_month.confirm_btn')}</button>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('nmBack').addEventListener('click', e=>{ if(e.target.id==='nmBack') close(); });
  $('nmClose').addEventListener('click', close);
  $('nmCancel').addEventListener('click', close);
  $('nmTypeConfirm').addEventListener('input', e=>{
    const match = e.target.value.trim().toLowerCase() === nextMonthLabel.trim().toLowerCase();
    $('nmConfirm').disabled = !match;
  });
  $('nmConfirm').addEventListener('click', async ()=>{
    const keepIdx = new Set([...root.querySelectorAll('.nm-keep:checked')].map(el=>+el.dataset.i));
    const removedCount = state.bills.filter(b=>!b.goalId).length - keepIdx.size;
    if(!(await askConfirm(t('new_month.confirm_removal', {count: removedCount}), {danger:true}))) return;
    if($('nmArchiveFirst').checked){
      try {
        const key = liveMonthKey();
        const existing = archiveCache.find(a=>a.id===key);
        const label = archiveNameForKey((state.periodName||'').trim(), key);
        const snapshot = {
          income: state.income,
          bills: structuredClone(state.bills),
          credits: structuredClone(state.credits),
          extraIncome: structuredClone(state.extraIncome||[]),
          categories: structuredClone(catList()),
          archivedAt: Date.now()
        };
        if(label) snapshot.name = label;
        else if(existing && existing.name) snapshot.name = existing.name;
        await setDoc(doc(db, 'budgets', roomId, 'archive', key), snapshot);
        await loadArchive();
      } catch(e){
        showAlert(t('new_month.archive_failed', {msg: e.message}));
        return;
      }
    }
    const removedIds = state.bills.filter((b,i)=>!b.goalId && !keepIdx.has(i)).map(b=>b.id);
    state.bills = state.bills
      .filter((b,i)=> b.goalId || keepIdx.has(i))
      .map(b=> b.goalId ? advanceGoalBill(b) : (b.type==='summing' ? { ...b, entries: [] } : { ...b, paid: false, paidDate: null }))
      .filter(Boolean);
    // Reminders linked to a bill that wasn't kept are paused, not deleted — the
    // data stays in case the bill reappears later. Reminders on KEPT bills need no
    // change here: their due date is computed live from the real calendar month.
    (state.reminders||[]).forEach(r=>{ if(r.billId && removedIds.includes(r.billId)) r.active=false; });
    // Papildus ienākumi ir piesaistīti konkrētajam mēnesim (kā rēķinu epizodes) —
    // arhivēti augstāk, tagad notīrīti jaunajam mēnesim.
    state.extraIncome = [];
    // PĒC arhivēšanas — arhivētais mēnesis saglabā savus atlikumus.
    if(state.creditAutoPay) state.credits = payCreditsForMonth(state.credits);
    const newKey = nextPeriodKey();
    state.periodKey = newKey;
    state.periodName = monthLabel(newKey);
    close(); render(); updateTotals(); scheduleSave();
    toast(t('new_month.done'));
  });
}

$('newMonthBtn').addEventListener('click', ()=>{ closeDrawer(); openNewMonthModal(); });

/* ═══════════════════════════════════════════════════════════════
   6.5 ATGĀDINĀJUMI — pievienošanas modālis + saraksta darbības
   Atgādinājums var būt piesaistīts esošam rēķinam (atkārtojas katru
   mēnesi pēc izvēlētās dienas — pārdzīvo "Jauns mēnesis") vai brīvs
   (fiksēts vienreizējs datums, nesaistīts ar rēķinu).
   ═══════════════════════════════════════════════════════════════ */

function openAddReminderModal(){
  const root = $('modalRoot');
  const linkableBills = (state.bills||[]).filter(b=>b.type!=='summing');
  const billsOptions = linkableBills.map(b=>`<option value="${b.id}">${escapeHtml(b.name||t('common.no_name'))}</option>`).join('');
  const hasBills = linkableBills.length>0;
  root.innerHTML = `
    <div class="modal-back" id="arBack">
      <div class="modal" style="max-width:440px;">
        <button class="modal-close" id="arClose">×</button>
        <h3>${t('reminder_modal.title')}</h3>
        <div class="rem-type-toggle">
          <button class="rem-type-btn${hasBills?' active':''}" id="arTypeLinked" type="button" ${hasBills?'':'disabled'}>${t('reminder_modal.linked_tab')}</button>
          <button class="rem-type-btn${hasBills?'':' active'}" id="arTypeFree" type="button">${t('reminder_modal.free_tab')}</button>
        </div>

        <div id="arLinkedFields" class="${hasBills?'':'hidden'}">
          <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:6px 0;">${t('reminder_modal.bill_label')}</label>
          <select id="arBillSelect" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--ink);">${billsOptions}</select>
          <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;">${t('reminder_modal.day_label')}</label>
          <input id="arDay" type="number" min="1" max="31" step="1" value="15" style="width:100%;font:inherit;font-size:18px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
          <div style="font-size:12px;color:var(--muted);margin-top:8px;">${t('reminder_modal.day_hint')}</div>
        </div>

        <div id="arFreeFields" class="${hasBills?'hidden':''}">
          <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:6px 0;">${t('reminder_modal.name_label')}</label>
          <input id="arName" type="text" placeholder="${t('reminder_modal.name_placeholder')}" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
          <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;">${t('reminder_modal.date_label')}</label>
          <input id="arDate" type="date" value="${todayStr()}" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
        </div>

        <div style="display:flex;gap:10px;margin-top:20px;justify-content:flex-end;">
          <button class="btn ghost sm" id="arCancel">${t('common.cancel')}</button>
          <button class="btn" id="arSave">${t('common.add')}</button>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('arBack').addEventListener('click', e=>{ if(e.target.id==='arBack') close(); });
  $('arClose').addEventListener('click', close);
  $('arCancel').addEventListener('click', close);

  let mode = hasBills ? 'linked' : 'free';
  const setMode = m=>{
    mode = m;
    $('arTypeLinked').classList.toggle('active', m==='linked');
    $('arTypeFree').classList.toggle('active', m==='free');
    $('arLinkedFields').classList.toggle('hidden', m!=='linked');
    $('arFreeFields').classList.toggle('hidden', m!=='free');
  };
  $('arTypeLinked').addEventListener('click', ()=>{ if(hasBills) setMode('linked'); });
  $('arTypeFree').addEventListener('click', ()=>setMode('free'));

  $('arSave').addEventListener('click', ()=>{
    if(!state.reminders) state.reminders = [];
    if(mode==='linked'){
      const billId = $('arBillSelect').value;
      const bill = billById(billId);
      let day = parseInt($('arDay').value,10);
      if(!day || day<1 || day>31){ showAlert(t('reminder_modal.invalid_day')); return; }
      state.reminders.push({ id: genId(), billId, name: bill?bill.name:'', day, date:null, active:true, dismissedFor:null });
    } else {
      const name = $('arName').value.trim();
      const date = $('arDate').value;
      if(!name){ showAlert(t('reminder_modal.name_required')); return; }
      if(!date){ showAlert(t('reminder_modal.date_required')); return; }
      state.reminders.push({ id: genId(), billId:null, name, day:null, date, active:true, dismissedFor:null });
    }
    close(); render(); scheduleSave();
  });
}
$('addReminderBtn')?.addEventListener('click', openAddReminderModal);

// Reminder list clicks: pause/resume, delete
['remListDue','remListUpcoming','remListPaused'].forEach(id=>{
  $(id)?.addEventListener('click', e=>{
    const toggleBtn = e.target.closest('[data-remtoggle]');
    const delBtn = e.target.closest('[data-remdel]');
    if(toggleBtn){
      const i = +toggleBtn.dataset.remtoggle;
      const r = state.reminders[i];
      if(r){ r.active = !r.active; if(r.active) r.dismissedFor = null; render(); scheduleSave(); }
      return;
    }
    if(delBtn){
      const i = +delBtn.dataset.remdel;
      const r = state.reminders[i];
      if(r){
        state.reminders.splice(i,1); render(); scheduleSave();
        delToast(reminderDisplayName(r), ()=>{ state.reminders.splice(Math.min(i,state.reminders.length),0,r); render(); scheduleSave(); });
      }
      return;
    }
  });
});

// Banner: "Skatīt" jumps to the section, "✓" dismisses today's/overdue reminders
// (per-reminder dismissedFor, so it reappears automatically once the due date moves on)
$('reminderBannerView')?.addEventListener('click', ()=>{ showSection('reminders'); });
$('reminderBannerDismiss')?.addEventListener('click', ()=>{
  (state.reminders||[]).forEach(r=>{
    if(r.active){ const st = reminderStatus(r); if(st==='overdue'||st==='today') r.dismissedFor = reminderDueDate(r); }
  });
  renderReminders(); scheduleSave();
});

// Jauna mēneša baneris: "Sākt jaunu mēnesi" atver TIEŠI TO PAŠU modāli, ko atver
// nav poga; "Turpināt" tikai apklusina baneri šai sesijai (sk. updateNewMonthBanner).
$('newMonthBannerStart')?.addEventListener('click', ()=>{ openNewMonthModal(); });
$('newMonthBannerDismiss')?.addEventListener('click', ()=>{
  newMonthBannerDismissed = true;
  updateNewMonthBanner();
});

/* ═══════════════════════════════════════════════════════════════
   7. KĀRTOŠANA AR VILKŠANU (drag & drop) + KREDĪTI
   Rēķinu un kredītu pārkārtošana ar pirkstu/peli, kredītu
   rediģēšana un kredīta termiņu (sākums/beigas) logs.
   ═══════════════════════════════════════════════════════════════ */

// ---- Drag to reorder bills ----
let dragFrom = null, dragRow = null;
let lastBillDragEnd = 0;
function clearDragMarks(){ document.querySelectorAll('#billsList .bill').forEach(r=>r.classList.remove('drag-over','dragging')); }

$('billsList').addEventListener('pointerdown', e=>{
  const handle = e.target.closest('.drag-handle');
  if(!handle) return;
  e.preventDefault();
  dragRow = handle.closest('.bill');
  dragFrom = +dragRow.dataset.idx;
  dragRow.classList.add('dragging');
  dragRow.setPointerCapture?.(e.pointerId);
});

$('billsList').addEventListener('pointermove', e=>{
  if(dragFrom===null) return;
  const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('#billsList .bill');
  document.querySelectorAll('#billsList .bill').forEach(r=>{ if(r!==dragRow) r.classList.remove('drag-over'); });
  if(target && target!==dragRow) target.classList.add('drag-over');
});

$('billsList').addEventListener('pointerup', e=>{
  if(dragFrom===null) return;
  const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('#billsList .bill');
  if(target && target!==dragRow){
    const to = +target.dataset.idx;
    const [moved] = state.bills.splice(dragFrom,1);
    state.bills.splice(to,0,moved);
    render(); scheduleSave();
  }
  clearDragMarks();
  dragFrom = null; dragRow = null;
  lastBillDragEnd = Date.now();
});

$('billsList').addEventListener('pointercancel', ()=>{ clearDragMarks(); dragFrom=null; dragRow=null; });

$('creditAutoPayToggle').addEventListener('change', e=>{
  state.creditAutoPay = e.target.checked;
  scheduleSave();
});
$('creditsList').addEventListener('input', e=>{
  if(e.target.dataset.cpay!==undefined){
    const i=+e.target.dataset.cpay;
    const v=e.target.value.trim();
    if(v==='') delete state.credits[i].monthly; else state.credits[i].monthly=parseFloat(v)||0;
    const pay=Number(state.credits[i].monthly)||0;
    const row=e.target.closest('.credit-detail');
    row.querySelectorAll('.cd-pay-btn').forEach(b=>b.disabled = !(pay>0));
    updateTotals();
    scheduleSave();
    return;
  }
  const i=e.target.dataset.ci, f=e.target.dataset.f; if(i===undefined) return;
  if(f==='amount') state.credits[i][f]=Math.round((parseFloat(e.target.value)||0)*100)/100; else state.credits[i][f]=e.target.value;
  if(f==='amount') updateTotals(); scheduleSave();
});
$('creditsList').addEventListener('click', e=>{
  const del=e.target.closest('[data-cdel]');
  const dateBtn=e.target.closest('[data-cdate]');
  const minusBtn=e.target.closest('[data-cpay-minus]');
  const plusBtn=e.target.closest('[data-cpay-plus]');
  if(del){ const i=+del.dataset.cdel; const removed=state.credits[i]; const nm=(removed.name||'').trim(); state.credits.splice(i,1); render(); scheduleSave(); delToast(nm, ()=>{ state.credits.splice(Math.min(i,state.credits.length),0,removed); render(); scheduleSave(); }); return; }
  if(dateBtn){ openCreditDates(+dateBtn.dataset.cdate); return; }
  if(minusBtn){ const i=+minusBtn.dataset.cpayMinus; const pay=Number(state.credits[i].monthly)||0; if(pay>0){ state.credits[i].amount=Math.round(Math.max((Number(state.credits[i].amount)||0)-pay,0)*100)/100; render(); scheduleSave(); } return; }
  if(plusBtn){ const i=+plusBtn.dataset.cpayPlus; const pay=Number(state.credits[i].monthly)||0; if(pay>0){ state.credits[i].amount=Math.round(((Number(state.credits[i].amount)||0)+pay)*100)/100; render(); scheduleSave(); } return; }
});

function openCreditDates(ci){
  const c = state.credits[ci];
  const root = $('modalRoot');
  root.innerHTML = `
    <div class="modal-back" id="cdBack">
      <div class="modal" style="max-width:420px;">
        <button class="modal-close" id="cdClose">×</button>
        <h3>${t('credit_dates_modal.title')}</h3>
        <div class="msub">${t('credit_dates_modal.subtitle', {name: escapeHtml(c.name||t('default_credit_name'))})}</div>
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:6px 0;">${t('credit_dates_modal.start_label')}</label>
        <input id="cdStart" type="date" value="${c.start||''}" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
        <label style="display:block;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:14px 0 6px;">${t('credit_dates_modal.end_label')}</label>
        <input id="cdEnd" type="date" value="${c.end||''}" style="width:100%;font:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--line);border-radius:9px;background:var(--paper);">
        <div style="font-size:12px;color:var(--muted);margin-top:8px;">${t('credit_dates_modal.hint')}</div>
        <div style="display:flex;gap:10px;margin-top:20px;justify-content:flex-end;">
          <button class="btn ghost sm" id="cdCancel">${t('common.cancel')}</button>
          <button class="btn" id="cdSave">${t('common.save')}</button>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('cdBack').addEventListener('click', e=>{ if(e.target.id==='cdBack') close(); });
  $('cdClose').addEventListener('click', close);
  $('cdCancel').addEventListener('click', close);
  $('cdSave').addEventListener('click', ()=>{
    const s = $('cdStart').value, e = $('cdEnd').value;
    if(s && e && new Date(e) <= new Date(s)){ showAlert(t('credit_dates_modal.end_before_start')); return; }
    if(s){ state.credits[ci].start = s; } else { delete state.credits[ci].start; }
    if(e){ state.credits[ci].end = e; } else { delete state.credits[ci].end; }
    close(); render(); scheduleSave();
  });
}

// ---- Drag to reorder credits ----
let cDragFrom = null, cDragRow = null;
function clearCreditMarks(){ document.querySelectorAll('#creditsList .credit').forEach(r=>r.classList.remove('drag-over','dragging')); }
$('creditsList').addEventListener('pointerdown', e=>{
  const handle = e.target.closest('.cdrag'); if(!handle) return;
  e.preventDefault();
  cDragRow = handle.closest('.credit');
  cDragFrom = +cDragRow.dataset.idx;
  cDragRow.classList.add('dragging');
  cDragRow.setPointerCapture?.(e.pointerId);
});
$('creditsList').addEventListener('pointermove', e=>{
  if(cDragFrom===null) return;
  const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('#creditsList .credit');
  document.querySelectorAll('#creditsList .credit').forEach(r=>{ if(r!==cDragRow) r.classList.remove('drag-over'); });
  if(target && target!==cDragRow) target.classList.add('drag-over');
});
$('creditsList').addEventListener('pointerup', e=>{
  if(cDragFrom===null) return;
  const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('#creditsList .credit');
  if(target && target!==cDragRow){
    const to = +target.dataset.idx;
    const [moved] = state.credits.splice(cDragFrom,1);
    state.credits.splice(to,0,moved);
    render(); scheduleSave();
  }
  clearCreditMarks();
  cDragFrom = null; cDragRow = null;
});
$('creditsList').addEventListener('pointercancel', ()=>{ clearCreditMarks(); cDragFrom=null; cDragRow=null; });

/* ═══════════════════════════════════════════════════════════════
   8. POGAS UN RĪKJOSLA
   Pievienot rēķinu/kredītu, sakārtot, notīrīt ķeksīšus,
   eksports (JSON/CSV), imports, sākt no jauna, izrakstīties.
   ═══════════════════════════════════════════════════════════════ */

$('addBill').addEventListener('click', ()=>{
  const root = $('modalRoot');
  root.innerHTML = `
    <div class="modal-back" id="nbBack">
      <div class="modal" style="max-width:440px;">
        <button class="modal-close" id="nbClose">×</button>
        <h3>${t('bills.new_bill_title')}</h3>
        <div class="msub">${t('bills.new_bill_subtitle')}</div>
        <button class="btn ghost" id="nbNormal" style="width:100%;text-align:left;padding:14px;margin-top:8px;display:block;">
          <strong style="display:block;color:var(--ink);">${t('bills.normal_title')}</strong>
          <span style="font-size:13px;color:var(--muted);">${t('bills.normal_desc')}</span>
        </button>
        <button class="btn ghost" id="nbSumming" style="width:100%;text-align:left;padding:14px;margin-top:10px;display:block;">
          <strong style="display:block;color:var(--ink);">${t('bills.summing_title')}</strong>
          <span style="font-size:13px;color:var(--muted);">${t('bills.summing_desc')}</span>
        </button>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('nbBack').addEventListener('click', e=>{ if(e.target.id==='nbBack') close(); });
  $('nbClose').addEventListener('click', close);
  $('nbNormal').addEventListener('click', ()=>{
    close(); openEditBill(null, {id:genId(),name:'',amount:0,cat:'cits'});
  });
  $('nbSumming').addEventListener('click', ()=>{
    close(); openEditBill(null, {id:genId(),name:'',type:'summing',entries:[],cat:'cits'});
  });
});
function setHidePaidBills(on){
  hidePaidBills = on;
  localStorage.setItem('hidePaidBills', on ? '1' : '0');
  render();
}
$('hidePaidBtn').addEventListener('click', ()=>setHidePaidBills(!hidePaidBills));
$('hiddenPaidNote').addEventListener('click', ()=>setHidePaidBills(false));
$('sortBillsBtn').addEventListener('click', ()=>{
  state.bills.sort((a,b)=> billAmount(b) - billAmount(a));
  render(); scheduleSave();
});
$('addCredit').addEventListener('click', ()=>{ state.credits.push({id:genId(),name:'',amount:0}); render(); scheduleSave(); const n=document.querySelectorAll('#creditsList .cname'); n[n.length-1]?.focus(); });

// ---- Papildus ienākumi (list edit) ----
$('extraIncomeList').addEventListener('input', e=>{
  const i=e.target.dataset.ei, f=e.target.dataset.f; if(i===undefined) return;
  if(f==='amount') state.extraIncome[i][f]=Math.round((parseFloat(e.target.value)||0)*100)/100;
  else state.extraIncome[i][f]=e.target.value;
  if(f==='amount') updateTotals();
  scheduleSave();
});
$('extraIncomeList').addEventListener('click', e=>{
  const del=e.target.closest('[data-eidel]');
  if(!del) return;
  const i=+del.dataset.eidel;
  const removed=state.extraIncome[i]; const nm=(removed.name||'').trim();
  state.extraIncome.splice(i,1); render(); scheduleSave();
  delToast(nm, ()=>{ state.extraIncome.splice(Math.min(i,state.extraIncome.length),0,removed); render(); scheduleSave(); });
});
$('addExtraIncomeBtn').addEventListener('click', ()=>{
  if(!state.extraIncome) state.extraIncome = [];
  state.extraIncome.push({id:genId(), name:'', amount:0, date:todayStr()});
  render(); scheduleSave();
  const n=document.querySelectorAll('#extraIncomeList .einame'); n[n.length-1]?.focus();
});

$('exportBtn').addEventListener('click', ()=>{
  const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'});
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
  a.download='finanses-'+new Date().toISOString().slice(0,10)+'.json'; a.click();
});
$('exportCsvBtn')?.addEventListener('click', ()=>{
  const rows = [[t('export.csv_header_type'),t('export.csv_header_name'),t('export.csv_header_amount'),t('export.csv_header_category'),t('export.csv_header_paid')]];
  state.bills.forEach(b=>rows.push([t('export.csv_type_bill'), b.name||'', billAmount(b).toFixed(2), catName(b.cat||'cits'), isBillPaid(b)?t('export.csv_yes'):t('export.csv_no')]));
  state.credits.forEach(c=>rows.push([t('export.csv_type_credit'), c.name||'', (Number(c.amount)||0).toFixed(2), '', '']));
  (state.extraIncome||[]).forEach(e=>rows.push([t('export.csv_type_extra_income'), e.name||'', (Number(e.amount)||0).toFixed(2), e.date||'', '']));
  const esc = v => /[";\n]/.test(v) ? '"'+String(v).replace(/"/g,'""')+'"' : v;
  const csv = '\uFEFF' + rows.map(r=>r.map(esc).join(';')).join('\r\n');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'finanses-'+new Date().toISOString().slice(0,10)+'.csv'; a.click();
});
$('importBtn').addEventListener('click', ()=>$('fileIn').click());
$('fileIn').addEventListener('change', e=>{
  const file = e.target.files[0]; if(!file) return;
  const r = new FileReader();
  r.onload = async ()=>{
    let data;
    try { data = JSON.parse(r.result); }
    catch(err){ showAlert(t('import.invalid_json')); $('fileIn').value=''; return; }
    if(typeof data !== 'object' || data===null || !Array.isArray(data.bills)){
      showAlert(t('import.invalid_data')); $('fileIn').value=''; return;
    }
    if(!(await askConfirm(t('import.confirm'), {danger:true}))){ $('fileIn').value=''; return; }
    const importedCategories = (Array.isArray(data.categories)&&data.categories.length)
      ? data.categories.map(c=>({ key: String(c.key||'cits').slice(0,20), name: String(c.name||'Cits').slice(0,40), color: safeColor(c.color) }))
      : defaultCategories();
    // Ensure 'cits' fallback category always exists
    if(!importedCategories.some(c=>c.key==='cits')) importedCategories.push({key:'cits',name:'Cits',color:'#8a8576'});
    try {
      await saveCategoriesBatch(state.categories, importedCategories);
    } catch(err){
      console.error('Kļūda importējot kategorijas:', err);
      showAlert(t('categories.save_failed', {msg: err?.message || err}));
      $('fileIn').value=''; return;
    }
    // Sākam ar `...state` bāzi (nevis tukšu objektu), lai lauki, ko šis imports
    // neaptver (piem. veca eksporta fails no PIRMS reminders/savingsGoals/salaryDay
    // pastāvēja), paliktu neskarti, nevis klusi izdzēstos nākamajā pushNow().
    state = {
      ...state,
      income: Number(data.income)||0,
      periodName: (typeof data.periodName==='string') ? data.periodName : (state.periodName||''),
      periodKey: validMonthKey(data.periodKey) ? data.periodKey : (state.periodKey||''),
      creditAutoPay: typeof data.creditAutoPay==='boolean' ? data.creditAutoPay : state.creditAutoPay,
      bills: Array.isArray(data.bills)?data.bills:[],
      credits: Array.isArray(data.credits)?data.credits:[],
      categories: importedCategories,
      extraIncome: Array.isArray(data.extraIncome)?data.extraIncome:[],
      reminders: Array.isArray(data.reminders)?data.reminders:(state.reminders||[]),
      savingsGoals: Array.isArray(data.savingsGoals)?data.savingsGoals:(state.savingsGoals||[]),
      salaryDay: (data.salaryDay!==undefined && data.salaryDay!==null) ? data.salaryDay : state.salaryDay
    };
    render(); pushNow();
    $('fileIn').value='';
    toast(t('import.done'));
  };
  r.readAsText(file);
});

$('signOutBtn').addEventListener('click', async ()=>{
  if(!(await askConfirm(t('auth.signout_confirm')))) return;
  try {
    if(IS_NATIVE) await FirebaseAuthentication.signOut();
    await signOut(auth);
  } catch(e){
    showAlert(t('auth.signout_failed', {msg: e.message}));
  }
});

/* ═══════════════════════════════════════════════════════════════
   9. KATEGORIJU PĀRVALDNIEKS
   Logs, kur pievienot/rediģēt/dzēst kategorijas un to krāsas.
   ═══════════════════════════════════════════════════════════════ */

// ---- Category manager ----
function slugify(s){
  const base = (s||'').toLowerCase()
    .replace(/[āĀ]/g,'a').replace(/[čČ]/g,'c').replace(/[ēĒ]/g,'e').replace(/[ģĢ]/g,'g')
    .replace(/[īĪ]/g,'i').replace(/[ķĶ]/g,'k').replace(/[ļĻ]/g,'l').replace(/[ņŅ]/g,'n')
    .replace(/[šŠ]/g,'s').replace(/[ūŪ]/g,'u').replace(/[žŽ]/g,'z')
    .replace(/[^a-z0-9]+/g,'').slice(0,20);
  return base || 'kat';
}

$('manageCatBtn').addEventListener('click', openCategoryManager);

function openCategoryManager(){
  // Work on a draft of categories
  let draft = structuredClone(catList());
  const root = $('modalRoot');

  function usageCount(key){ return (state.bills||[]).filter(b=>(b.cat||'cits')===key).length; }

  function rowsHtml(){
    return draft.map((c,i)=>{
      const used = usageCount(c.key);
      const isCits = c.key==='cits';
      return `
        <div class="cat-mgr-row" data-i="${i}">
          <input type="color" value="${c.color}" data-cmcolor="${i}" ${isCits?'':''}>
          <input class="cm-name" value="${escapeHtml(c.name)}" data-cmname="${i}" placeholder="${t('categories.name_placeholder')}">
          <span class="cm-count">${t('categories.usage_count', {count: used})}</span>
          <button class="cm-del" data-cmdel="${i}" ${isCits?`disabled title="${t('categories.delete_protected_title')}"`:`title="${t('categories.delete_title')}"`}>×</button>
        </div>`;
    }).join('');
  }

  root.innerHTML = `
    <div class="modal-back" id="catBack">
      <div class="modal">
        <button class="modal-close" id="catClose">×</button>
        <h3>${t('categories.manager_title')}</h3>
        <div class="msub">${t('categories.manager_hint')}</div>
        <div id="catRows">${rowsHtml()}</div>
        <button class="btn ghost sm add-line" id="catAdd">${t('categories.add')}</button>
        <div class="m-savebar">
          <span class="status" id="catStatus">${t('categories.unsaved_hint')}</span>
          <span class="spacer"></span>
          <button class="btn ghost sm" id="catCancel">${t('common.close')}</button>
          <button class="btn" id="catSave">${t('common.save')}</button>
        </div>
      </div>
    </div>`;

  let dirty = false;
  const mark = ()=>{ dirty=true; $('catStatus').textContent=t('categories.unsaved_status'); $('catStatus').style.color='var(--amber)'; };
  function rerender(){ $('catRows').innerHTML = rowsHtml(); }

  $('catRows').addEventListener('input', e=>{
    const ci=e.target.dataset.cmcolor, ni=e.target.dataset.cmname;
    if(ci!==undefined){ draft[ci].color = e.target.value; mark(); }
    if(ni!==undefined){ draft[ni].name = e.target.value; mark(); }
  });
  $('catRows').addEventListener('click', async e=>{
    const del = e.target.closest('[data-cmdel]');
    if(del && !del.disabled){
      const i = +del.dataset.cmdel;
      const used = usageCount(draft[i].key);
      const msg = used>0
        ? t('categories.confirm_delete_used', {name: draft[i].name, count: used})
        : t('categories.confirm_delete', {name: draft[i].name});
      if(await askConfirm(msg, {danger:true, okLabel:t('common.delete_title')})){ draft.splice(i,1); rerender(); mark(); }
    }
  });
  $('catAdd').addEventListener('click', ()=>{
    draft.push({ key: 'kat-'+Date.now(), name: '', color: '#7a9bb0' });
    rerender(); mark();
    const inputs = $('catRows').querySelectorAll('.cm-name');
    inputs[inputs.length-1]?.focus();
  });

  async function tryClose(){ if(dirty && !(await askConfirm(t('categories.discard_confirm'), {danger:true, okLabel:t('dialog.discard')}))) return; root.innerHTML=''; }
  $('catBack').addEventListener('click', e=>{ if(e.target.id==='catBack') tryClose(); });
  $('catClose').addEventListener('click', tryClose);
  $('catCancel').addEventListener('click', tryClose);

  $('catSave').addEventListener('click', async ()=>{
    // Validate: names non-empty, ensure 'cits' still present
    const cleaned = draft
      .map(c=>({ key:c.key, name:(c.name||'').trim(), color:safeColor(c.color) }))
      .filter(c=>c.name.length>0);
    if(!cleaned.some(c=>c.key==='cits')){
      cleaned.push({ key:'cits', name:'Cits', color:'#8a8576' });
    }
    if(cleaned.length===0){ showAlert(t('categories.name_required')); return; }
    // Reassign bills whose category was removed → 'cits'
    const validKeys = new Set(cleaned.map(c=>c.key));
    (state.bills||[]).forEach(b=>{ if(!validKeys.has(b.cat||'cits')) b.cat='cits'; });
    const saveBtn = $('catSave'); saveBtn.disabled = true;
    try {
      await saveCategoriesBatch(state.categories, cleaned);
      state.categories = cleaned;
      render(); scheduleSave(); // scheduleSave šeit tikai priekš bills.cat pārcelšanas augstāk, categories vairs NAV daļa no galvenā dokumenta
      dirty=false;
      $('catStatus').textContent=t('categories.saved_status'); $('catStatus').style.color='var(--green)';
      setTimeout(()=>{ root.innerHTML=''; }, 500);
    } catch(e){
      console.error('Kļūda saglabājot kategorijas:', e);
      $('catStatus').textContent=t('categories.save_failed', {msg: e?.message || e}); $('catStatus').style.color='var(--red)';
      saveBtn.disabled = false;
    }
  });
}

/* ═══════════════════════════════════════════════════════════════
   10. TĒMA, NAVIGĀCIJA, PWA, IESTATĪJUMI
   Gaišā/tumšā tēma, sadaļu pārslēgšana (Budžets/Kredīti/...),
   lietotnes instalēšana + service worker, iestatījumu modālis.
   ═══════════════════════════════════════════════════════════════ */

// ---- Valodas pārslēgs pieteikšanās ekrānā (v1.46.0) ----
function renderGateLang(){
  const el = $('gateLang'); if(!el) return;
  el.innerHTML = SUPPORTED_LANGS.map(l=>`<button class="ts-opt ${getLang()===l?'active':''}" data-lang-opt="${l}" type="button">${t('lang.'+l)}</button>`).join('');
}
renderGateLang();
onLangChange(renderGateLang);
$('gateLang')?.addEventListener('click', e=>{
  const o = e.target.closest('[data-lang-opt]');
  if(o) setLang(o.dataset.langOpt);
});

// ---- Version ----
document.title = t('app.name') + ' v' + VERSION;
onLangChange(() => {
  document.title = t('app.name') + ' v' + VERSION;
  // Valodas maiņa pārtulko tikai data-i18n tekstus; summas, datumi un t()-ģenerētie
  // teksti galvenajā skatā ir uzzīmēti ar VECO valodu, tāpēc pārzīmē tos (citādi EN
  // režīmā palika LV formāts, piem. "€ 4.635,00"). Tikai pēc pieslēgšanās.
  if(currentUser){
    render();
    if(archiveLoaded){ renderArchive(); renderTrends(); }
  }
});

// ---- Theme (light/dark/cool), saved locally per device ----
// "cool" ir tumšās tēmas variants: data-theme="dark" (lai darbojas visi tumšie
// noteikumi) + klase .cool + zvaigžņu fons.
const THEME_COLOR_META = document.querySelector('meta[name="theme-color"]');
const DEFAULT_THEME_COLOR = THEME_COLOR_META?.content;
function currentTheme(){
  const root = document.documentElement;
  if(root.getAttribute('data-theme')!=='dark') return 'light';
  return root.classList.contains('cool') ? 'cool' : 'dark';
}
function starEffectsOn(){
  try { return localStorage.getItem('starFx') !== '0'; } catch(e){ return true; }
}
function setStarEffects(on){
  try { localStorage.setItem('starFx', on ? '1' : '0'); } catch(e){}
  setStars({ active: currentTheme()==='cool', effects: on });
}
function showTheme(theme){
  const root = document.documentElement;
  if(theme==='dark' || theme==='cool') root.setAttribute('data-theme','dark');
  else root.removeAttribute('data-theme');
  root.classList.toggle('cool', theme==='cool');
  if(THEME_COLOR_META) THEME_COLOR_META.content = theme==='cool' ? '#000000' : DEFAULT_THEME_COLOR;
  setStars({ active: theme==='cool', effects: starEffectsOn() });
}
function applyTheme(theme){
  showTheme(theme);
  try { localStorage.setItem('theme', theme); } catch(e){}
}
(function initTheme(){
  let saved='light';
  try { saved = localStorage.getItem('theme') || 'light'; } catch(e){}
  showTheme(saved);
})();

// ---- Atgādinājumu native paziņojumu laiks, saglabāts lokāli šajā ierīcē ----
function getReminderNotifTime(){
  let t = '09:00';
  try { t = localStorage.getItem('reminderNotifTime') || '09:00'; } catch(e){}
  return /^\d{2}:\d{2}$/.test(t) ? t : '09:00';
}
function setReminderNotifTime(t){
  try { localStorage.setItem('reminderNotifTime', t); } catch(e){}
}

// ---- Summary pin (sticky compact overview below the compact top bar) ----
(function initSummaryPin(){
  const wrap = document.querySelector('.summary-wrap');
  const summaryEl = document.querySelector('.summary');
  const btn = $('summaryPinBtn');
  const nav = $('topbar');
  if(!wrap || !summaryEl || !btn) return;

  function updateNavHeightVar(){
    if(nav) document.documentElement.style.setProperty('--nav-h', nav.offsetHeight + 'px');
  }
  function setPinned(pinned){
    summaryEl.classList.toggle('pinned', pinned);
    wrap.classList.toggle('pinned', pinned);
    btn.classList.toggle('active', pinned);
    btn.setAttribute('aria-pressed', String(pinned));
    btn.title = pinned ? t('budget.summary_unpin_title') : t('budget.summary_pin_title');
    try { localStorage.setItem('summaryPinned', pinned ? '1' : '0'); } catch(e){}
  }

  updateNavHeightVar();
  if('ResizeObserver' in window && nav){
    new ResizeObserver(updateNavHeightVar).observe(nav);
  } else {
    window.addEventListener('resize', updateNavHeightVar);
  }

  btn.addEventListener('click', ()=> setPinned(!summaryEl.classList.contains('pinned')));

  let savedPinned = false;
  try { savedPinned = localStorage.getItem('summaryPinned') === '1'; } catch(e){}
  setPinned(savedPinned);
})();

// ---- Section navigation (inside the drawer) ----
const SECTIONS = ['budget','extra-income','credits','reminders','savings','trends'];
function showSection(name){
  if(!SECTIONS.includes(name)) return;
  document.querySelectorAll('.panel').forEach(p=>{
    p.classList.toggle('hidden', p.id !== 'panel-' + name);
  });
  document.querySelectorAll('.drawer-nav-item').forEach(b=>{
    b.classList.toggle('active', b.dataset.section === name);
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('drawerNav').addEventListener('click', e=>{
  const btn = e.target.closest('.drawer-nav-item');
  if(!btn) return;
  showSection(btn.dataset.section);
  closeDrawer();
});

// ---- Hamburger drawer: open/close, backdrop, Escape ----
const hamburgerBtn = $('hamburgerBtn');
const drawerEl = $('drawer');
const drawerBackdrop = $('drawerBackdrop');
function openDrawer(){
  drawerEl.classList.add('open');
  drawerBackdrop.classList.add('open');
  drawerEl.setAttribute('aria-hidden', 'false');
  hamburgerBtn.setAttribute('aria-expanded', 'true');
}
function closeDrawer(){
  drawerEl.classList.remove('open');
  drawerBackdrop.classList.remove('open');
  drawerEl.setAttribute('aria-hidden', 'true');
  hamburgerBtn.setAttribute('aria-expanded', 'false');
}
hamburgerBtn.addEventListener('click', ()=>{
  if(drawerEl.classList.contains('open')) closeDrawer(); else openDrawer();
});
$('drawerClose').addEventListener('click', closeDrawer);
drawerBackdrop.addEventListener('click', closeDrawer);
document.addEventListener('keydown', e=>{
  if(e.key === 'Escape' && drawerEl.classList.contains('open')) closeDrawer();
});

// ---- Pace popover (topbar ⓘ button): open/close, outside click, Escape ----
const paceInfoBtn = $('paceInfoBtn');
const pacePopover = $('pacePopover');
function openPacePopover(){
  pacePopover.classList.remove('hidden');
  paceInfoBtn.setAttribute('aria-expanded', 'true');
}
function closePacePopover(){
  pacePopover.classList.add('hidden');
  paceInfoBtn.setAttribute('aria-expanded', 'false');
}
paceInfoBtn.addEventListener('click', e=>{
  e.stopPropagation();
  if(pacePopover.classList.contains('hidden')) openPacePopover(); else closePacePopover();
});
document.addEventListener('click', e=>{
  if(!pacePopover.classList.contains('hidden') && !pacePopover.contains(e.target) && e.target !== paceInfoBtn){
    closePacePopover();
  }
});
document.addEventListener('keydown', e=>{
  if(e.key === 'Escape' && !pacePopover.classList.contains('hidden')) closePacePopover();
});

// ---- PWA: install prompt + service worker ----
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e=>{
  e.preventDefault();
  deferredInstall = e;
  $('installBtn')?.classList.remove('hidden');
});
$('installBtn')?.addEventListener('click', async ()=>{
  closeDrawer();
  if(!deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  $('installBtn')?.classList.add('hidden');
});
window.addEventListener('appinstalled', ()=>{ $('installBtn')?.classList.add('hidden'); });

if('serviceWorker' in navigator){
  window.addEventListener('load', ()=>{
    navigator.serviceWorker.register('sw.js').catch(()=>{});
  });
  // Listen for cache updates from service worker
  navigator.serviceWorker.addEventListener('message', event => {
    if(event.data.type === 'CACHE_UPDATED'){
      if(isEditingActive()){
        console.log('SW: Cache updated — reload atlikts, lietotājs tobrīd raksta');
        pendingReload = true;
        return;
      }
      console.log('SW: Cache updated — reloading page');
      setTimeout(() => window.location.reload(), 500);
    }
  });
  // Fallback: ja atliktais reload nekad neatbrīvojas caur focusout (piem., lietotājs
  // aizver modāli ar peli, nevis pamet lauku), pārbauda ik pa 5s, kamēr nav rediģēšanas.
  setInterval(()=>{
    if(pendingReload && !isEditingActive()) window.location.reload();
  }, 5000);
}
// ---- Settings modal ----
function openChangelog(){
  const root = $('modalRoot');
  const entries = CHANGELOG.map(c=>{
    const notes = (getLang()==='en' && c.notesEn) ? c.notesEn : c.notes;
    return `
    <div class="cl-entry">
      <div><span class="cl-ver">v${c.v}</span><span class="cl-date">${fmtDate(c.date)}</span></div>
      <ul class="cl-list">${notes.map(n=>`<li>${escapeHtml(n)}</li>`).join('')}</ul>
    </div>`;
  }).join('');
  root.innerHTML = `
    <div class="modal-back" id="clBack">
      <div class="modal">
        <button class="modal-close" id="clClose">×</button>
        <h3>${t('changelog.title')}</h3>
        <div class="msub">${t('changelog.subtitle', {version: VERSION})}</div>
        ${entries}
      </div>
    </div>`;
  $('clBack').addEventListener('click', e=>{ if(e.target.id==='clBack') root.innerHTML=''; });
  $('clClose').addEventListener('click', ()=>{ root.innerHTML=''; });
}

// Shows a standalone HTML document (privacy policy, terms of use) inline in a
// modal via an iframe, so the page content has a single source of truth — the
// same file also serves as the public URL required by Play Store / GDPR.
function openDocModal(title, url){
  const root = $('modalRoot');
  root.innerHTML = `
    <div class="modal-back" id="docBack">
      <div class="modal modal-doc">
        <button class="modal-close" id="docClose">×</button>
        <h3>${escapeHtml(title)}</h3>
        <iframe class="doc-frame" src="${url}" title="${escapeHtml(title)}"></iframe>
      </div>
    </div>`;
  $('docBack').addEventListener('click', e=>{ if(e.target.id==='docBack') root.innerHTML=''; });
  $('docClose').addEventListener('click', ()=>{ root.innerHTML=''; });
}

function renderSettingsModal(){
  const root = $('modalRoot');
  const theme = currentTheme();
  const lang = getLang();
  root.innerHTML = `
    <div class="modal-back" id="setBack">
      <div class="modal" style="max-width:460px;">
        <button class="modal-close" id="setClose">×</button>
        <div class="brand" style="margin-bottom:14px;"><span class="eyebrow">${t('settings.brand_eyebrow')}</span> · <span class="app-name">${t('app.name')}</span></div>
        <h3>${t('settings.title')}</h3>
        <div class="msub">${t('settings.subtitle')}</div>

        <div class="set-row">
          <div>
            <div class="set-label">${t('settings.language')}</div>
            <div class="set-hint">${t('settings.language_hint')}</div>
          </div>
          <div class="theme-switch" id="langSwitch">
            ${SUPPORTED_LANGS.map(l=>`<button class="ts-opt ${lang===l?'active':''}" data-lang-opt="${l}" type="button">${t('lang.'+l)}</button>`).join('')}
          </div>
        </div>

        <div class="set-row set-row-stack">
          <div>
            <div class="set-label">${t('settings.theme_label')}</div>
            <div class="set-hint">${t('settings.theme_hint')}</div>
          </div>
          <div class="theme-switch" id="themeSwitch">
            <button class="ts-opt ${theme==='light'?'active':''}" data-theme-opt="light" type="button">${t('settings.theme_light')}</button>
            <button class="ts-opt ${theme==='dark'?'active':''}" data-theme-opt="dark" type="button">${t('settings.theme_dark')}</button>
            <button class="ts-opt ${theme==='cool'?'active':''}" data-theme-opt="cool" type="button">${t('settings.theme_cool')}</button>
          </div>
        </div>

        <div class="set-row ${theme==='cool'?'':'hidden'}" id="starFxRow">
          <label for="starFxToggle">
            <div class="set-label">${t('settings.star_fx_label')}</div>
            <div class="set-hint">${t('settings.star_fx_hint')}</div>
          </label>
          <input type="checkbox" class="set-check" id="starFxToggle" ${starEffectsOn()?'checked':''}>
        </div>

        <div class="set-row">
          <div>
            <div class="set-label">${t('settings.salary_day_label')}</div>
            <div class="set-hint">${t('settings.salary_day_hint')}</div>
          </div>
          <select id="salaryDaySelect" style="font:inherit;font-size:14px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--ink);">
            <option value="">${t('settings.salary_day_none')}</option>
            ${Array.from({length:31}, (_,i)=>i+1).map(n=>`<option value="${n}" ${state.salaryDay===n?'selected':''}>${n}.</option>`).join('')}
          </select>
        </div>

        ${IS_NATIVE ? `
        <div class="set-row">
          <div>
            <div class="set-label">${t('settings.reminder_time_label')}</div>
            <div class="set-hint">${t('settings.reminder_time_hint')}</div>
          </div>
          <input type="time" id="reminderTimeInput" value="${getReminderNotifTime()}" style="font:inherit;font-size:14px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--ink);">
        </div>
        ` : ''}

        <div class="set-row">
          <div>
            <div class="set-label">${t('settings.version_label')}</div>
            <div class="set-hint">v${VERSION}</div>
          </div>
          <button class="btn ghost sm" id="setChangelog" type="button">${t('settings.changelog_button')}</button>
        </div>

        <div class="set-row">
          <div>
            <div class="set-label">${t('settings.privacy_label')}</div>
            <div class="set-hint">${t('settings.privacy_hint')}</div>
          </div>
          <button class="btn ghost sm" id="privacyPolicyBtn" type="button">${t('settings.privacy_button')}</button>
        </div>

        <div class="set-row">
          <div>
            <div class="set-label">${t('settings.terms_label')}</div>
            <div class="set-hint">${t('settings.terms_hint')}</div>
          </div>
          <button class="btn ghost sm" id="termsBtn" type="button">${t('settings.terms_button')}</button>
        </div>

        <div class="set-danger">
          <div class="set-row">
            <div>
              <div class="set-label">${t('settings.delete_account_label')}</div>
              <div class="set-hint">${t('settings.delete_account_hint')}</div>
            </div>
            <button class="btn danger sm" id="deleteAccountBtn" type="button">${t('settings.delete_account_button')}</button>
          </div>
        </div>
      </div>
    </div>`;
  const close = ()=>{ root.innerHTML=''; };
  $('setBack').addEventListener('click', e=>{ if(e.target.id==='setBack') close(); });
  $('setClose').addEventListener('click', close);
  $('themeSwitch').addEventListener('click', e=>{
    const opt = e.target.closest('[data-theme-opt]');
    if(!opt) return;
    applyTheme(opt.dataset.themeOpt);
    $('themeSwitch').querySelectorAll('.ts-opt').forEach(b=>{
      b.classList.toggle('active', b.dataset.themeOpt === opt.dataset.themeOpt);
    });
    $('starFxRow').classList.toggle('hidden', opt.dataset.themeOpt !== 'cool');
  });
  $('starFxToggle').addEventListener('change', e=> setStarEffects(e.target.checked));
  $('langSwitch').addEventListener('click', e=>{
    const opt = e.target.closest('[data-lang-opt]');
    if(!opt || opt.dataset.langOpt === getLang()) return;
    setLang(opt.dataset.langOpt);
    renderSettingsModal();
  });
  $('salaryDaySelect').addEventListener('change', e=>{
    const val = e.target.value;
    state.salaryDay = val ? parseInt(val,10) : null;
    updatePace();
    scheduleSave();
  });
  $('setChangelog').addEventListener('click', openChangelog);
  $('privacyPolicyBtn').addEventListener('click', ()=> openDocModal(t('settings.privacy_button'), getLang()==='en' ? 'privacy-policy.html' : 'privatuma-politika.html'));
  $('termsBtn').addEventListener('click', ()=> openDocModal(t('settings.terms_button'), getLang()==='en' ? 'terms-of-use.html' : 'lietosanas-noteikumi.html'));
  $('reminderTimeInput')?.addEventListener('change', e=>{
    const val = e.target.value;
    if(/^\d{2}:\d{2}$/.test(val)){
      setReminderNotifTime(val);
      scheduleReminderNotifications();
    }
  });

  $('deleteAccountBtn').addEventListener('click', async ()=>{
    if(!(await askConfirm(t('settings.delete_account_confirm1'), {danger:true}))) return;
    if(!(await askConfirm(t('settings.delete_account_confirm2'), {danger:true}))) return;

    const btn = $('deleteAccountBtn');
    btn.disabled = true; btn.textContent = t('settings.deleting');

    // Detach every live listener BEFORE deleting anything — otherwise they react to the
    // deletes in real time (e.g. the categories listener's empty-collection auto-seed)
    // and silently recreate documents while deleteAllUserData() is still running.
    if(snapshotUnsub){ snapshotUnsub(); snapshotUnsub = null; }
    if(categoriesUnsub){ categoriesUnsub(); categoriesUnsub = null; }
    if(creditsUnsub){ creditsUnsub(); creditsUnsub = null; }
    if(extraIncomeUnsub){ extraIncomeUnsub(); extraIncomeUnsub = null; }
    if(remindersUnsub){ remindersUnsub(); remindersUnsub = null; }
    if(billsUnsub){ billsUnsub(); billsUnsub = null; }
    if(savingsGoalsUnsub){ savingsGoalsUnsub(); savingsGoalsUnsub = null; }

    const uid = currentUser.uid;
    try {
      await deleteAllUserData(uid);
      await deleteUser(currentUser);
      // onAuthStateChanged (user=null) automatically shows the sign-in gate and closes this modal.
    } catch(e){
      if(e && e.code === 'auth/requires-recent-login'){
        // Firebase requires a fresh sign-in for account deletion; re-prompt Google, then retry once.
        btn.textContent = t('settings.reauth_required');
        try {
          if(IS_NATIVE){
            // Same flow as the initial sign-in: native chooser, then bridge the
            // fresh ID token into the web SDK to reauthenticate the current user.
            await signInWithCredential(auth, await nativeGoogleCredential());
          } else {
            await reauthenticateWithPopup(currentUser, provider);
          }
          await deleteAllUserData(uid);
          await deleteUser(currentUser);
        } catch(e2){
          showAlert(t('settings.delete_account_failed', {msg: e2?.message || e2}));
          btn.disabled = false; btn.textContent = t('settings.delete_account_button');
        }
      } else {
        showAlert(t('settings.delete_account_failed', {msg: e?.message || e}));
        btn.disabled = false; btn.textContent = t('settings.delete_account_button');
      }
    }
  });
}
$('settingsBtn').addEventListener('click', ()=>{
  closeDrawer();
  renderSettingsModal();
});

// ---- Boot ----
// onAuthStateChanged (above) handles showing the app once the user is signed in.
// Nothing else needed here — the sign-in gate is visible by default.