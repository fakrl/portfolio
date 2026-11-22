import { CONFIG } from './config.js';

const STATUSES = ['Wishlist', 'Applied', 'Screening', 'Interview', 'Offer', 'Rejected', 'Ghosted'];
const HEAD = ['ID', 'Perusahaan', 'Posisi', 'Portal', 'Link', 'Kontak', 'Status', 'Tgl Daftar', 'Update Terakhir', 'CV', 'Catatan',
  'Lokasi', 'Tipe Kerja', 'Gaji', 'Kecocokan', 'Prioritas', 'Metode', 'Yang Perlu Disiapkan', 'Follow-up'];
const LAST_COL = 'S';
const SCHEMA = 2;

const $ = (s) => document.querySelector(s);
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch {} };
const iso = (d) => d.toISOString().slice(0, 10);
const today = () => iso(new Date());
const addDays = (n) => iso(new Date(Date.now() + n * 864e5));
const daysSince = (d) => d ? Math.floor((Date.now() - new Date(d).getTime()) / 864e5) : null;

/* ---------- DOM helper (data tidak pernah lewat innerHTML) ---------- */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const icon = (n) => h('span', { class: 'msym', 'aria-hidden': 'true' }, n);
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ---------- Penyimpanan lokal (mode demo) ---------- */
const localStore = {
  name: 'local',
  async init() { return { name: 'Mode demo' }; },
  async list() { return lsGet('jt.jobs', []); },
  async save(job) {
    const all = lsGet('jt.jobs', []);
    const i = all.findIndex((j) => j.id === job.id);
    if (i >= 0) all[i] = job; else all.push(job);
    lsSet('jt.jobs', all);
  },
  async remove(id) { lsSet('jt.jobs', lsGet('jt.jobs', []).filter((j) => j.id !== id)); },
  async cvList() { return lsGet('jt.cvs', []); },
  async cvUpload(file, role) { const a = lsGet('jt.cvs', []); a.push({ id: crypto.randomUUID(), name: file.name, role, link: '' }); lsSet('jt.cvs', a); },
  async cvRemove(id) { lsSet('jt.cvs', lsGet('jt.cvs', []).filter((c) => c.id !== id)); },
};

/* ---------- Penyimpanan Google (Drive + Sheets milik user) ---------- */
const SCOPE = 'https://www.googleapis.com/auth/drive.file openid email profile';
const googleStore = (() => {
  let token = null, tokenExp = 0, client = null, pending = null, folderId = null, sheetId = null, profile = null;
  const saved = lsGet('jt.tok', null);
  if (saved && saved.exp > Date.now() + 60000) { token = saved.t; tokenExp = saved.exp; }

  const loadGIS = () => new Promise((res, rej) => {
    if (window.google?.accounts?.oauth2) return res();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => rej(new Error('Gagal memuat Google Sign-In'));
    document.head.append(s);
  });

  async function getToken(first) {
    if (token && Date.now() < tokenExp - 60000) return token;
    await loadGIS();
    if (!client) {
      client = google.accounts.oauth2.initTokenClient({
        client_id: CONFIG.CLIENT_ID, scope: SCOPE, hint: lsGet('jt.email', undefined),
        callback: (r) => {
          if (r.error) return pending?.rej(new Error(r.error));
          token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
          lsSet('jt.tok', { t: token, exp: tokenExp }); lsSet('jt.hint', true);
          pending?.res(token);
        },
        error_callback: (e) => pending?.rej(new Error(e.type || 'login dibatalkan')),
      });
    }
    return new Promise((res, rej) => {
      pending = { res, rej };
      client.requestAccessToken({ prompt: first ? 'select_account' : '' });
    });
  }

  async function api(url, opts = {}, retry = true) {
    const t = await getToken(false);
    const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${t}` } });
    if (r.status === 401 && retry) { token = null; lsDel('jt.tok'); return api(url, opts, false); }
    if (!r.ok) throw new Error(`Google API ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r.status === 204 ? null : r.json();
  }
  const D = 'https://www.googleapis.com/drive/v3/files';
  const S = 'https://sheets.googleapis.com/v4/spreadsheets';
  const q = (s) => `${D}?q=${encodeURIComponent(s)}&fields=files(id,name,webViewLink,appProperties,createdTime)&pageSize=100&orderBy=createdTime desc`;
  const tag = `appProperties has { key='app' and value='${CONFIG.APP_TAG}' }`;
  const jsonHd = { 'Content-Type': 'application/json' };
  const post = (url, body) => api(url, { method: 'POST', headers: jsonHd, body: JSON.stringify(body) });
  const put = (url, body) => api(url, { method: 'PUT', headers: jsonHd, body: JSON.stringify(body) });

  async function ensure() {
    folderId = lsGet('jt.folder', null); sheetId = lsGet('jt.sheet', null);
    if (!folderId) {
      const f = await api(q(`mimeType='application/vnd.google-apps.folder' and ${tag} and trashed=false`));
      folderId = f.files[0]?.id || (await post(`${D}?fields=id`, {
        name: CONFIG.FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder', appProperties: { app: CONFIG.APP_TAG } })).id;
      lsSet('jt.folder', folderId);
    }
    if (!sheetId) {
      const f = await api(q(`mimeType='application/vnd.google-apps.spreadsheet' and ${tag} and trashed=false`));
      sheetId = f.files[0]?.id || (await post(`${D}?fields=id`, {
        name: CONFIG.SHEET_NAME, mimeType: 'application/vnd.google-apps.spreadsheet',
        parents: [folderId], appProperties: { app: CONFIG.APP_TAG } })).id;
      lsSet('jt.sheet', sheetId);
    }
    if (lsGet('jt.schema', 0) < SCHEMA) {   // migrasi header ke skema terbaru
      await put(`${S}/${sheetId}/values/A1:${LAST_COL}1?valueInputOption=RAW`, { values: [HEAD] });
      lsSet('jt.schema', SCHEMA);
    }
  }

  const toRow = (j) => [j.id, j.company, j.role, j.portal, j.link, j.contact, j.status, j.applied, j.updated, j.cv, j.notes,
    j.loc, j.type, j.salary, j.fit, j.prio, j.method, j.prep, j.follow].map((v) => v ?? '');
  const fromRow = (r, i) => ({
    id: r[0], company: r[1] || '', role: r[2] || '', portal: r[3] || '', link: r[4] || '', contact: r[5] || '',
    status: STATUSES.includes(r[6]) ? r[6] : 'Wishlist', applied: r[7] || '', updated: r[8] || '', cv: r[9] || '', notes: r[10] || '',
    loc: r[11] || '', type: r[12] || '', salary: r[13] || '', fit: Number(r[14]) || 0, prio: r[15] === '' || r[15] == null ? null : Number(r[15]),
    method: r[16] || '', prep: r[17] || '', follow: r[18] || '', _row: i + 2,
  });

  return {
    name: 'google',
    hasToken: () => !!token && Date.now() < tokenExp - 60000,
    getAccessToken: () => getToken(false),
    async init(first) {
      await getToken(first);
      profile = await api('https://www.googleapis.com/oauth2/v3/userinfo');
      lsSet('jt.email', profile.email); lsSet('jt.me', { name: profile.name || profile.email, email: profile.email });
      await ensure();
      return { name: profile.name || profile.email, email: profile.email, sheetUrl: `https://docs.google.com/spreadsheets/d/${sheetId}` };
    },
    async reattach() { folderId = lsGet('jt.folder', null); sheetId = lsGet('jt.sheet', null); },
    async list() {
      const r = await api(`${S}/${sheetId}/values/A2:${LAST_COL}1000`);
      return (r.values || []).map(fromRow).filter((j) => j.id);
    },
    async save(job) {
      const body = { values: [toRow(job)] };
      if (job._row) await put(`${S}/${sheetId}/values/A${job._row}:${LAST_COL}${job._row}?valueInputOption=RAW`, body);
      else {
        const r = await post(`${S}/${sheetId}/values/A1:${LAST_COL}1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, body);
        const m = /!A(\d+)/.exec(r?.updates?.updatedRange || '');
        if (m) job._row = Number(m[1]);   // supaya edit berikutnya menimpa baris ini, bukan menambah duplikat
      }
    },
    async remove(id, row) { if (row) await post(`${S}/${sheetId}/values/A${row}:${LAST_COL}${row}:clear`, {}); },
    async cvList() {
      const r = await api(q(`appProperties has { key='kind' and value='cv' } and ${tag} and trashed=false`));
      return r.files.map((f) => ({ id: f.id, name: f.name, role: f.appProperties?.role || '', link: f.webViewLink || '' }));
    },
    async cvUpload(file, role) {
      if (file.size > CONFIG.MAX_CV_MB * 1048576) throw new Error(`Maksimal ${CONFIG.MAX_CV_MB} MB`);
      const meta = { name: file.name, parents: [folderId], appProperties: { app: CONFIG.APP_TAG, kind: 'cv', role } };
      const fd = new FormData();
      fd.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
      fd.append('file', file);
      await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body: fd });
    },
    async cvRemove(id) { await api(`${D}/${id}`, { method: 'DELETE' }); },
    signOut() {
      if (token) google.accounts.oauth2.revoke(token, () => {});
      token = null;
      ['jt.tok', 'jt.hint', 'jt.folder', 'jt.sheet', 'jt.schema', 'jt.cache', 'jt.me', 'jt.email'].forEach(lsDel);
    },
  };
})();


/* ---------- State ---------- */
const demo = !CONFIG.CLIENT_ID;
const store = demo ? localStore : googleStore;
let jobs = [], cvs = [], me = { name: '' };
const F0 = { status: 'Semua', portals: [], type: '', loc: '', fit: 0, contact: 'any', sort: 'prio', focus: '', q: '' };
const UI0 = { view: 'today', tab: 'due', size: 10, F: { ...F0 } };
const ui = { ...UI0, ...lsGet('jt.ui', {}) };
ui.F = { ...F0, ...(ui.F || {}) };
const saveUI = () => lsSet('jt.ui', ui);
const page = { today: 1, jobs: 1 };
let pendingSend = null;
let FOLLOWUP_DAYS = lsGet('jt.fu', 7);

/* ---------- Kontak, template pesan ---------- */
const EMAIL_RE = /[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+/g;
const contactCache = new Map();
function parseContact(s) {
  const text = s || '';
  if (contactCache.has(text)) return contactCache.get(text);
  const emails = [...new Set(text.match(EMAIL_RE) || [])];
  const rest = text.replace(EMAIL_RE, ' ');
  const phones = (rest.match(/\+?\d[\d\s\-().]{7,}\d/g) || []).map(waNumber).filter(Boolean);
  const r = { emails, phones: [...new Set(phones)] };
  contactCache.set(text, r);
  return r;
}
function waNumber(s) {
  const d = (s || '').replace(/\D/g, '');
  if (d.length < 9 || d.length > 15) return '';
  if (d.startsWith('62')) return d;
  if (d.startsWith('0')) return '62' + d.slice(1);
  if (d.startsWith('8')) return '62' + d;
  return d;
}
const greet = () => { const hr = new Date().getHours(); return hr < 11 ? 'pagi' : hr < 15 ? 'siang' : hr < 18 ? 'sore' : 'malam'; };
const cvFor = (job) => cvs.find((x) => x.name === job.cv) || (job.status === 'Wishlist' ? cvs[0] : null);

const TPL_NAMES = { apply: 'Lamar', followup: 'Follow-up', schedule: 'Tanya jadwal', thanks: 'Terima kasih' };
const TPL0 = {
  apply: 'Selamat {salam}, Bapak/Ibu.\n\nPerkenalkan, saya {nama}. Saya tertarik melamar posisi {posisi} di {perusahaan}.{cv}\n\nTerima kasih atas waktu dan kesempatannya.',
  followup: 'Selamat {salam}, Bapak/Ibu.\n\nSaya {nama}, ingin menanyakan perkembangan lamaran saya untuk posisi {posisi} di {perusahaan}{tgl}.\n\nTerima kasih atas waktunya.',
  schedule: 'Selamat {salam}, Bapak/Ibu.\n\nSaya {nama}, pelamar posisi {posisi} di {perusahaan}. Mohon info jadwal tahapan seleksi berikutnya.\n\nTerima kasih.',
  thanks: 'Selamat {salam}, Bapak/Ibu.\n\nTerima kasih atas kesempatan interview untuk posisi {posisi} di {perusahaan}. Saya tetap sangat tertarik dan siap bila ada informasi lanjutan.\n\nSalam,\n{nama}',
};
const tpls = () => ({ ...TPL0, ...lsGet('jt.tpl', {}) });
const defaultKey = (job) => (job.status === 'Wishlist' ? 'apply' : 'followup');
function messageFor(job, key = defaultKey(job)) {
  const cv = cvFor(job)?.link;
  const vars = { salam: greet(), nama: me.name || 'saya', posisi: job.role, perusahaan: job.company,
    cv: cv ? `\n\nCV saya: ${cv}` : '', tgl: job.applied ? ` yang saya kirim pada ${job.applied}` : '' };
  return tpls()[key].replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}
const subjectFor = (job, key) => (key === 'apply' ? 'Lamaran ' : 'Tindak lanjut lamaran ') + `${job.role} - ${me.name}`;
const mailUrl = (job, key, body) => `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(parseContact(job.contact).emails.join(','))}&su=${encodeURIComponent(subjectFor(job, key))}&body=${encodeURIComponent(body ?? messageFor(job, key))}`;
const waUrl = (job, key, body) => `https://wa.me/${parseContact(job.contact).phones[0]}?text=${encodeURIComponent(body ?? messageFor(job, key))}`;
const hasContact = (j) => { const c = parseContact(j.contact); return c.emails.length > 0 || c.phones.length > 0; };

/* ---------- Aturan: perlu aksi, siap dilamar, langkah berikutnya ---------- */
const lastTouch = (j) => j.updated || j.applied;
const ACTIVE = ['Applied', 'Screening', 'Interview'];
function needsAction(j) {
  if (!ACTIVE.includes(j.status)) return false;
  if (j.follow) return j.follow <= today();
  const age = daysSince(lastTouch(j));
  return age != null && age >= FOLLOWUP_DAYS;
}
const isReady = (j) => j.status === 'Wishlist' && hasContact(j);
const needsContact = (j) => j.status === 'Wishlist' && !hasContact(j);
const portalKey = (j) => (j.portal || 'Lainnya').split(' (')[0].trim() || 'Lainnya';
const ageText = (j) => { const a = daysSince(lastTouch(j)); return a == null ? '' : a === 0 ? 'hari ini' : `${a} hari lalu`; };

/* Satu fungsi menentukan "harus ngapain" untuk sebuah lamaran. Dipakai kartu dan detail. */
function nextAction(j) {
  const c = parseContact(j.contact);
  const kind = c.emails.length ? 'mail' : c.phones.length ? 'wa' : null;
  const alt = c.emails.length && c.phones.length ? 'wa' : null;
  const via = (k) => (k === 'mail' ? 'Email' : 'WA');
  if (j.status === 'Wishlist') {
    if (kind) return { tone: 'go', ic: 'send', why: 'Belum dilamar. Kontak HR sudah ada, pesan sudah terisi.', kind, alt, key: 'apply', label: `Lamar via ${via(kind)}` };
    return { tone: 'wait', ic: 'person_search', why: 'Belum ada email atau WA HR. Buka lowongan, cari kontaknya, lalu isi lewat Ubah.',
      kind: null, label: j.link ? 'Buka lowongan' : 'Lengkapi data', open: j.link ? 'link' : 'edit' };
  }
  if (ACTIVE.includes(j.status)) {
    if (needsAction(j)) {
      const a = daysSince(lastTouch(j));
      const why = `${a != null ? `${a} hari tanpa kabar. ` : ''}Kirim follow-up singkat ke HR.`;
      if (kind) return { tone: 'due', ic: 'notifications_active', why, kind, alt, key: 'followup', label: `Follow up via ${via(kind)}` };
      return { tone: 'due', ic: 'notifications_active', why: why.replace('Kirim follow-up singkat ke HR.', 'Belum ada kontak HR, tambahkan dulu.'), kind: null, label: 'Tambah kontak', open: 'edit' };
    }
    const nxt = j.follow ? `Cek lagi ${j.follow}.` : `Cek lagi setelah ${FOLLOWUP_DAYS} hari.`;
    if (j.status === 'Applied') return { tone: 'wait', ic: 'hourglass_top', why: `Menunggu balasan. ${nxt}`, kind: null, label: 'Lihat detail', open: 'detail', quiet: true };
    return { tone: 'go', ic: 'event', why: j.prep ? `Siapkan: ${j.prep}` : `Proses ${j.status.toLowerCase()} berjalan. ${nxt}`, kind: null, label: 'Lihat persiapan', open: 'detail' };
  }
  if (j.status === 'Offer') return { tone: 'go', ic: 'celebration', why: 'Ada penawaran. Baca detail dan putuskan.', kind: null, label: 'Buka penawaran', open: 'detail' };
  return { tone: 'wait', ic: 'inventory_2', why: j.status === 'Ghosted' ? 'Tidak ada kabar. Kamu bisa coba sekali lagi atau lanjut.' : 'Ditutup. Tidak ada yang perlu dilakukan.', kind: null, label: 'Lihat detail', open: 'detail', quiet: true };
}

function sendButton(job, key, kind, { label, small = false, solid = true, getBody, aria } = {}) {
  const a = h('a', { class: 'btn' + (solid ? ' cta-main' : '') + (small ? ' sm' : ''), target: '_blank', rel: 'noopener',
    href: kind === 'mail' ? mailUrl(job, key) : waUrl(job, key), 'aria-label': aria,
    onclick: () => {
      if (getBody) a.href = kind === 'mail' ? mailUrl(job, key, getBody()) : waUrl(job, key, getBody());
      pendingSend = { id: job.id, key };
    } }, icon(kind === 'mail' ? 'mail' : 'chat'), label);
  return a;
}
function actionButtons(job, na) {
  const out = [];
  let hasMain = false;
  if (na.kind) {
    hasMain = true;
    out.push(sendButton(job, na.key, na.kind, { label: na.label, small: true }));
    if (na.alt) out.push(sendButton(job, na.key, na.alt, { label: 'WA', small: true, solid: false, aria: `${na.label.split(' via ')[0]} via WhatsApp` }));
  } else if (na.open === 'link' && job.link) {
    hasMain = true;
    out.push(h('a', { class: 'btn cta-main sm', href: job.link, target: '_blank', rel: 'noopener' }, icon('open_in_new'), na.label));
  } else if (na.open === 'edit') {
    hasMain = true;
    out.push(h('button', { class: 'btn cta-main sm', onclick: () => openForm(job) }, icon('edit'), na.label));
  }
  out.push(hasMain
    ? h('button', { class: 'btn sm icon', 'aria-label': 'Buka detail', onclick: () => openDetail(job.id) }, icon('chevron_right'))
    : h('button', { class: 'btn sm' + (na.quiet ? '' : ' cta-main'), onclick: () => openDetail(job.id) }, na.label, icon('chevron_right')));
  return out;
}

/* ---------- Render: kartu, paginasi ---------- */
const stars = (n) => h('span', { class: 'stars', 'aria-label': `Kecocokan ${n} dari 5` },
  [1, 2, 3, 4, 5].map((i) => h('span', { class: 'msym' + (i <= n ? '' : ' off') }, 'star')));

function card(job) {
  const na = nextAction(job);
  const sub = [job.loc, job.type, job.salary].filter(Boolean).join(' · ');
  return h('article', { class: 'card' },
    h('button', { class: 'c-top', onclick: () => openDetail(job.id), 'aria-label': `Detail ${job.role} di ${job.company}` },
      h('div', {}, h('h3', {}, job.role), h('div', { class: 'meta' }, [job.company, portalKey(job)].filter(Boolean).join(' · ')),
        sub ? h('div', { class: 'meta' }, sub) : null,
        job.fit ? h('div', { class: 'meta row' }, stars(job.fit)) : null),
      h('span', { class: `badge ${job.status}` }, job.status)),
    h('div', { class: `why ${na.tone}` }, icon(na.ic), h('span', {}, na.why)),
    h('div', { class: 'cta' }, actionButtons(job, na)));
}

function pager(el, total, cur, onPage) {
  const pages = Math.max(1, Math.ceil(total / ui.size));
  if (pages <= 1) { el.replaceChildren(); return; }
  const set = new Set([1, pages, cur - 1, cur, cur + 1]);
  const nums = [...set].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const kids = [h('button', { 'aria-label': 'Halaman sebelumnya', disabled: cur <= 1, onclick: () => onPage(cur - 1) }, icon('chevron_left'))];
  nums.forEach((n, i) => {
    if (i && n - nums[i - 1] > 1) kids.push(h('span', { class: 'gap' }, '…'));
    kids.push(h('button', { 'aria-label': `Halaman ${n}`, 'aria-current': n === cur ? 'page' : null, onclick: () => onPage(n) }, String(n)));
  });
  kids.push(h('button', { 'aria-label': 'Halaman berikutnya', disabled: cur >= pages, onclick: () => onPage(cur + 1) }, icon('chevron_right')));
  const from = (cur - 1) * ui.size + 1, to = Math.min(total, cur * ui.size);
  kids.push(h('div', { class: 'info' }, `${from}–${to} dari ${total}`));
  el.replaceChildren(...kids);
}
const toTop = () => window.scrollTo({ top: 0, behavior: 'smooth' });

/* ---------- Hari Ini ---------- */
const TODAY_TABS = [
  { k: 'due', label: 'Follow-up', ic: 'notifications_active', test: needsAction,
    hint: 'Lamaran yang sudah lama tanpa kabar. Tap tombol utama, pesan sudah terisi, kirim, lalu konfirmasi.',
    empty: 'Tidak ada yang perlu di-follow up sekarang. Aman.',
    sort: (a, b) => (lastTouch(a) || '').localeCompare(lastTouch(b) || '') },
  { k: 'ready', label: 'Siap dilamar', ic: 'send', test: isReady,
    hint: 'Wishlist yang kontak HR-nya sudah ada. Tinggal kirim lamaran.',
    empty: 'Belum ada Wishlist yang siap. Tambahkan kontak HR di lowongan yang kamu incar.',
    sort: (a, b) => (a.prio ?? 1e9) - (b.prio ?? 1e9) },
  { k: 'find', label: 'Cari kontak', ic: 'person_search', test: needsContact,
    hint: 'Belum ada email atau WA HR. Buka lowongan, cari kontaknya, lalu isi lewat Ubah. Setelah itu pindah ke "Siap dilamar".',
    empty: 'Semua Wishlist sudah punya kontak.',
    sort: (a, b) => (a.prio ?? 1e9) - (b.prio ?? 1e9) },
];
function renderToday() {
  const counts = Object.fromEntries(TODAY_TABS.map((t) => [t.k, jobs.filter(t.test).length]));
  const first = (me.name || '').split(' ')[0];
  const todo = counts.due + counts.ready;
  $('#today-hello').replaceChildren(`Selamat ${greet()}${first ? ', ' : ''}`, first ? h('b', {}, first) : '', '. ',
    todo ? h('b', {}, `${todo} hal`) : 'Tidak ada', todo ? ' bisa kamu kerjakan sekarang.' : ' yang mendesak hari ini.');
  $('#dot-today').hidden = !counts.due;
  const tab = TODAY_TABS.find((t) => t.k === ui.tab) || TODAY_TABS[0];
  $('#today-tabs').replaceChildren(...TODAY_TABS.map((t) => h('button', { role: 'tab', 'aria-selected': String(t.k === tab.k),
    onclick: () => { ui.tab = t.k; page.today = 1; saveUI(); renderToday(); } },
    h('span', { class: 'n' }, String(counts[t.k])), h('small', {}, icon(t.ic), t.label))));
  $('#today-hint').textContent = tab.hint;
  const list = jobs.filter(tab.test).sort(tab.sort);
  const pages = Math.max(1, Math.ceil(list.length / ui.size));
  if (page.today > pages) page.today = pages;
  const slice = list.slice((page.today - 1) * ui.size, page.today * ui.size);
  $('#today-list').replaceChildren(...(slice.length ? slice.map(card) : [h('p', { class: 'empty' }, tab.empty)]));
  pager($('#today-pager'), list.length, page.today, (n) => { page.today = n; renderToday(); toTop(); });
}

/* ---------- Lamaran ---------- */
function filtered() {
  const F = ui.F, needle = F.q.trim().toLowerCase();
  const r = jobs.filter((j) => {
    if (F.status !== 'Semua' && j.status !== F.status) return false;
    if (F.focus === 'due' && !needsAction(j)) return false;
    if (F.focus === 'ready' && !isReady(j)) return false;
    if (F.portals.length && !F.portals.includes(portalKey(j))) return false;
    if (F.type && !(j.type || '').toLowerCase().includes(F.type.toLowerCase())) return false;
    if (F.loc && !(j.loc || '').toLowerCase().includes(F.loc.toLowerCase())) return false;
    if (F.fit && (j.fit || 0) < F.fit) return false;
    const c = parseContact(j.contact);
    if (F.contact === 'email' && !c.emails.length) return false;
    if (F.contact === 'wa' && !c.phones.length) return false;
    if (F.contact === 'none' && (c.emails.length || c.phones.length)) return false;
    if (needle && !`${j.company} ${j.role} ${j.portal} ${j.notes} ${j.loc}`.toLowerCase().includes(needle)) return false;
    return true;
  });
  const cmp = {
    prio: (a, b) => (a.prio ?? 1e9) - (b.prio ?? 1e9),
    recent: (a, b) => (lastTouch(b) || '').localeCompare(lastTouch(a) || ''),
    fit: (a, b) => (b.fit || 0) - (a.fit || 0),
    name: (a, b) => a.company.localeCompare(b.company),
  }[F.sort];
  return r.sort(cmp);
}
const activeFilterCount = () => { const F = ui.F; return (F.portals.length ? 1 : 0) + (F.type ? 1 : 0) + (F.loc ? 1 : 0) + (F.fit ? 1 : 0) + (F.contact !== 'any' ? 1 : 0) + (F.focus ? 1 : 0) + (F.sort !== 'prio' ? 1 : 0); };

function renderJobs() {
  const F = ui.F;
  const count = (s) => jobs.filter((j) => j.status === s).length;
  const chip = (key, label, n) => h('button', { class: 'chip', role: 'tab', 'aria-selected': String(F.status === key),
    onclick: () => { F.status = key; page.jobs = 1; saveUI(); renderJobs(); } }, label, h('small', {}, String(n)));
  $('#status-chips').replaceChildren(chip('Semua', 'Semua', jobs.length), ...STATUSES.map((s) => chip(s, s, count(s))));

  $('#filter-badge').hidden = !activeFilterCount();
  const chips = [];
  const mk = (txt, clear) => h('button', { class: 'chip sm', 'aria-selected': 'true', 'aria-label': `Hapus filter ${txt}`, onclick: () => { clear(); page.jobs = 1; saveUI(); renderJobs(); } }, txt, h('span', { class: 'msym x' }, 'close'));
  F.portals.forEach((p) => chips.push(mk(p, () => { F.portals = F.portals.filter((x) => x !== p); })));
  if (F.type) chips.push(mk(`Tipe: ${F.type}`, () => { F.type = ''; }));
  if (F.loc) chips.push(mk(`Lokasi: ${F.loc}`, () => { F.loc = ''; }));
  if (F.fit) chips.push(mk(`Fit ≥ ${F.fit}`, () => { F.fit = 0; }));
  if (F.contact !== 'any') chips.push(mk(`Kontak: ${F.contact}`, () => { F.contact = 'any'; }));
  if (F.focus) chips.push(mk(F.focus === 'due' ? 'Perlu follow-up' : 'Siap dilamar', () => { F.focus = ''; }));
  $('#active-filters').replaceChildren(...chips);
  $('#active-filters').hidden = !chips.length;

  const list = filtered();
  const pages = Math.max(1, Math.ceil(list.length / ui.size));
  if (page.jobs > pages) page.jobs = pages;
  $('#count').textContent = `${list.length} dari ${jobs.length} lamaran`;
  $('#jobs').replaceChildren(...list.slice((page.jobs - 1) * ui.size, page.jobs * ui.size).map(card));
  $('#empty').hidden = list.length > 0;
  pager($('#jobs-pager'), list.length, page.jobs, (n) => { page.jobs = n; renderJobs(); toTop(); });
}

/* ---------- Pipeline ---------- */
function renderPipe() {
  const count = (s) => jobs.filter((j) => j.status === s).length;
  const total = jobs.length || 1;
  const max = Math.max(1, ...STATUSES.map(count));
  $('#pipe-funnel').replaceChildren(...STATUSES.map((s) => h('button', { 'aria-label': `${s}: ${count(s)} lamaran. Lihat daftar`,
    onclick: () => { ui.F.status = s; page.jobs = 1; saveUI(); go('jobs'); } },
    h('b', {}, s), h('span', { class: 'track' }, h('i', { class: 'fill', style: `width:${Math.round((count(s) / max) * 100)}%` })),
    h('span', { class: 'num' }, String(count(s)), h('small', {}, `${Math.round((count(s) / total) * 100)}%`)))));
  const sent = jobs.filter((j) => j.status !== 'Wishlist').length;
  const resp = jobs.filter((j) => ['Screening', 'Interview', 'Offer'].includes(j.status)).length;
  const waits = jobs.filter((j) => ACTIVE.includes(j.status)).map((j) => daysSince(lastTouch(j))).filter((n) => n != null);
  const avg = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : 0;
  const stat = (n, l) => h('div', { class: 'stat' }, h('b', {}, String(n)), h('span', {}, l));
  $('#pipe-stats').replaceChildren(stat(sent, 'Lamaran terkirim'), stat(sent ? `${Math.round((resp / sent) * 100)}%` : '0%', 'Dapat respon'),
    stat(`${avg} hari`, 'Rata-rata menunggu'), stat(jobs.filter(needsAction).length, 'Perlu follow-up'));
  const by = {};
  jobs.filter((j) => j.status !== 'Wishlist').forEach((j) => {
    const k = portalKey(j); by[k] ||= { sent: 0, resp: 0 }; by[k].sent++;
    if (['Screening', 'Interview', 'Offer'].includes(j.status)) by[k].resp++;
  });
  const rows = Object.entries(by).sort((a, b) => b[1].resp - a[1].resp || b[1].sent - a[1].sent).slice(0, 6);
  $('#pipe-portals').replaceChildren(...(rows.length ? rows.map(([k, v]) => h('div', {}, h('span', {}, k), h('small', {}, `${v.resp} respon dari ${v.sent} terkirim`)))
    : [h('p', { class: 'hint' }, 'Belum ada lamaran terkirim.')]));
}

/* ---------- Lainnya (submenu) ---------- */
const MORE_TITLES = { cv: 'CV kamu', tpl: 'Template pesan', tg: 'Telegram', set: 'Pengaturan' };
function renderMore() {
  const sheetUrl = lsGet('jt.sheet', null) && `https://docs.google.com/spreadsheets/d/${lsGet('jt.sheet', null)}`;
  const item = (ic, t, s, on, { href, danger, ...rest } = {}) => h(href ? 'a' : 'button', { class: 'menu-item' + (danger ? ' danger' : ''), onclick: on, href, ...rest },
    icon(ic), h('div', {}, h('b', {}, t), h('small', {}, s)), h('span', { class: 'msym chev', 'aria-hidden': 'true' }, href ? 'open_in_new' : 'chevron_right'));
  const items = [
    item('description', 'CV saya', `${cvs.length} CV tersimpan`, () => go('more', 'cv')),
    item('edit_note', 'Template pesan', 'Atur isi pesan Email dan WhatsApp', () => go('more', 'tpl')),
    item('send', 'Telegram', lsGet('jt.tg', {}).url ? 'Tersambung. Kirim ringkasan harian ke bot' : 'Sambungkan bot untuk ringkasan harian', () => go('more', 'tg')),
    item('settings', 'Pengaturan', `${ui.size} lamaran per halaman, follow-up ${FOLLOWUP_DAYS} hari`, () => go('more', 'set')),
  ];
  if (sheetUrl) items.push(item('table_view', 'Buka Google Sheet', 'Data mentah, kalau perlu', null, { href: sheetUrl, target: '_blank', rel: 'noopener' }));
  items.push(item('logout', 'Keluar', 'Cache di perangkat ini dihapus, data di Drive aman', logout, { danger: true }));
  $('#more-home').replaceChildren(...items);
}

function renderCVs() {
  const el = $('#cvs');
  if (!cvs.length) { el.replaceChildren(h('p', { class: 'empty' }, 'Belum ada CV.')); return; }
  el.replaceChildren(...cvs.map((c) => h('div', { class: 'card' }, h('div', { class: 'cv-row' },
    h('div', {}, h('b', {}, c.role || 'CV'), h('small', {}, c.name)),
    h('div', { class: 'card-actions' },
      c.link ? h('a', { class: 'btn sm', href: c.link, target: '_blank', rel: 'noopener' }, icon('visibility'), 'Buka') : null,
      h('button', { class: 'btn sm danger icon', 'aria-label': `Hapus ${c.name}`, onclick: () => removeCV(c) }, icon('delete')))))));
}

/* template */
let tplKey = 'apply';
function renderTpl() {
  $('#tpl-tabs').replaceChildren(...Object.keys(TPL_NAMES).map((k) => h('button', { class: 'chip', 'aria-selected': String(k === tplKey),
    onclick: () => { tplKey = k; renderTpl(); } }, TPL_NAMES[k])));
  $('#tpl-text').value = tpls()[tplKey];
}
$('#tpl-save').onclick = () => { const all = lsGet('jt.tpl', {}); all[tplKey] = $('#tpl-text').value; lsSet('jt.tpl', all); toast('Template disimpan'); };
$('#tpl-reset').onclick = () => { const all = lsGet('jt.tpl', {}); delete all[tplKey]; lsSet('jt.tpl', all); renderTpl(); toast('Dikembalikan ke bawaan'); };

/* telegram */
function renderTg() {
  const t = lsGet('jt.tg', {});
  $('#tg-url').value = t.url || ''; $('#tg-secret').value = t.secret || ''; $('#tg-bot').value = t.bot || '';
  const open = $('#tg-open'); open.hidden = !t.bot; if (t.bot) open.href = `https://t.me/${t.bot}`;
}
const tgConf = () => {
  const t = { url: $('#tg-url').value.trim(), secret: $('#tg-secret').value, bot: $('#tg-bot').value.trim().replace(/^@/, '') };
  lsSet('jt.tg', t); return t;
};
$('#tg-save').onclick = () => { tgConf(); renderTg(); toast('Pengaturan Telegram disimpan'); };
async function tgPost(payload) {
  const t = tgConf();
  if (!/^https:\/\/script\.google\.com\//.test(t.url) || !t.secret) { toast('Isi URL Web App dan kode rahasia dulu'); return; }
  try {   // no-cors: respons tidak terbaca, jadi cek hasilnya di chat Telegram
    await fetch(t.url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ secret: t.secret, ...payload }) });
    toast('Dikirim. Cek chat bot Telegram kamu');
  } catch { toast('Gagal menghubungi Web App'); }
}
function summaryText() {
  const line = (j) => `• ${j.company} · ${j.role}${ageText(j) ? ` (${ageText(j)})` : ''}`;
  const due = jobs.filter(needsAction).sort(TODAY_TABS[0].sort), ready = jobs.filter(isReady).sort(TODAY_TABS[1].sort);
  const parts = [`Job Tracker · ${today()}`];
  if (due.length) parts.push(`\nPerlu follow-up (${due.length}):`, ...due.slice(0, 8).map(line));
  if (ready.length) parts.push(`\nSiap dilamar (${ready.length}):`, ...ready.slice(0, 8).map(line));
  if (!due.length && !ready.length) parts.push('\nTidak ada aksi mendesak hari ini.');
  parts.push(`\nBuka: ${location.origin}${location.pathname}`);
  return parts.join('\n');
}
$('#tg-send').onclick = () => tgPost({ action: 'notify', text: summaryText() });
$('#tg-ping').onclick = () => tgPost({ action: 'ping' });

/* pengaturan */
function renderSet() { $('#set-size').value = String(ui.size); $('#set-fu').value = String(FOLLOWUP_DAYS); }
$('#set-size').onchange = (e) => { ui.size = Number(e.target.value); page.today = page.jobs = 1; saveUI(); renderAll(); toast('Disimpan'); };
$('#set-fu').onchange = (e) => { FOLLOWUP_DAYS = Number(e.target.value); lsSet('jt.fu', FOLLOWUP_DAYS); renderAll(); toast('Disimpan'); };
$('#set-refresh').onclick = () => resync(true);
$('#set-clear').onclick = () => { lsDel('jt.cache'); lsDel('jt.ui'); lsDel('jt.queue'); toast('Cache dibersihkan. Memuat ulang...'); setTimeout(() => location.reload(), 600); };

/* ---------- Navigasi (hash routing: tombol Back berfungsi) ---------- */
const VIEWS = ['today', 'jobs', 'pipe', 'more'];
let curView = 'today', curSub = '';
function go(view, sub = '') {
  const hash = '#' + view + (sub ? '/' + sub : '');
  if (location.hash !== hash) location.hash = hash; else applyRoute();
}
function applyRoute() {
  const [v, s = ''] = location.hash.slice(1).split('/');
  curView = VIEWS.includes(v) ? v : (VIEWS.includes(ui.view) ? ui.view : 'today');
  curSub = curView === 'more' && MORE_TITLES[s] ? s : '';
  ui.view = curView; saveUI();
  document.querySelectorAll('[data-view]').forEach((el) => { el.hidden = el.dataset.view !== curView; });
  document.querySelectorAll('.pill-item').forEach((b) => b.setAttribute('aria-current', b.dataset.go === curView ? 'page' : 'false'));
  $('#page-title').textContent = curSub ? MORE_TITLES[curSub] : { today: 'Hari Ini', jobs: 'Lamaran', pipe: 'Pipeline', more: 'Lainnya' }[curView];
  $('#more-home').hidden = !!curSub;
  ['cv', 'tpl', 'tg', 'set'].forEach((k) => { $('#more-' + k).hidden = curSub !== k; });
  if (curSub === 'tpl') renderTpl(); if (curSub === 'tg') renderTg(); if (curSub === 'set') renderSet();
  renderAll();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.pill-item').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => go('more')));
window.addEventListener('hashchange', () => { if ($('#app').hidden === false) applyRoute(); });

function renderAll() {
  if (curView === 'today') renderToday(); else { $('#dot-today').hidden = !jobs.some(needsAction); }
  if (curView === 'jobs') renderJobs();
  if (curView === 'pipe') renderPipe();
  if (curView === 'more') { renderMore(); renderCVs(); }
  saveCache();
}

/* ---------- Detail ---------- */
const detail = $('#detail');
function openDetail(id) {
  const job = jobs.find((j) => j.id === id); if (!job) return;
  const na = nextAction(job);
  let key = na.key || defaultKey(job);
  const msg = h('textarea', { class: 'input msg', 'aria-label': 'Isi pesan' }); msg.value = messageFor(job, key);
  const tabs = h('div', { class: 'chips', role: 'tablist', 'aria-label': 'Jenis pesan' });
  const drawTabs = () => tabs.replaceChildren(...Object.keys(TPL_NAMES).map((k) => h('button', { class: 'chip sm', role: 'tab', 'aria-selected': String(k === key),
    onclick: () => { key = k; msg.value = messageFor(job, key); drawTabs(); drawSend(); } }, TPL_NAMES[k])));
  const sendBox = h('div', { class: 'cta' });
  const drawSend = () => {
    const c = parseContact(job.contact), verb = key === 'apply' ? 'Lamar' : 'Kirim pesan';
    const kids = [];
    if (c.emails.length) kids.push(sendButton(job, key, 'mail', { label: `${verb} via Email`, getBody: () => msg.value }));
    if (c.phones.length) kids.push(sendButton(job, key, 'wa', { label: `${verb} via WA`, getBody: () => msg.value }));
    if (!kids.length) kids.push(h('p', { class: 'hint' }, 'Belum ada kontak HR. Tambahkan lewat tombol Ubah di bawah.'));
    kids.push(h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(msg.value); toast('Pesan disalin'); } catch { toast('Gagal menyalin'); } } }, icon('content_copy'), 'Salin'));
    sendBox.replaceChildren(...kids);
  };
  drawTabs(); drawSend();
  const cvSel = h('select', { class: 'input', 'aria-label': 'CV dipakai', onchange: async (e) => {
    job.cv = e.target.value; msg.value = messageFor(job, key); await update(job); } },
    h('option', { value: '' }, '(belum dipilih)'), ...cvs.map((c) => h('option', { value: c.name }, `${c.role ? c.role + ' · ' : ''}${c.name}`)));
  cvSel.value = job.cv || '';
  const row = (k, v) => v ? h('div', {}, h('small', {}, k), v) : null;
  const age = daysSince(lastTouch(job));
  detail.replaceChildren(...[
    h('div', { class: 'd-head' },
      h('div', {}, h('h2', {}, job.role), h('p', {}, [job.company, portalKey(job)].filter(Boolean).join(' · '))),
      h('button', { class: 'icon-btn', 'aria-label': 'Tutup', onclick: () => detail.close() }, icon('close'))),
    h('div', { class: 'next' },
      h('b', {}, icon(na.ic), na.why),
      na.open === 'link' && job.link ? h('a', { class: 'btn cta-main', href: job.link, target: '_blank', rel: 'noopener' }, icon('open_in_new'), 'Buka lowongan') : null,
      job.link && na.open !== 'link' ? h('a', { class: 'btn sm', href: job.link, target: '_blank', rel: 'noopener', style: 'justify-self:start' }, icon('open_in_new'), 'Lowongan') : null),
    h('div', { class: 'd-sec' }, h('h3', {}, 'Pesan ke HR'), tabs, msg, sendBox),
    h('div', { class: 'd-sec' }, h('h3', {}, 'Status'),
      h('div', { class: 'stepper', role: 'group', 'aria-label': 'Ubah status' }, STATUSES.map((s) =>
        h('button', { class: 'step', 'aria-pressed': String(job.status === s), onclick: async () => { await setStatus(job, s); openDetail(id); } }, s)))),
    h('div', { class: 'info' },
      row('Lokasi', job.loc), row('Tipe kerja', job.type), row('Gaji', job.salary),
      row('Kecocokan', job.fit ? stars(job.fit) : null),
      row('Tgl daftar', job.applied), row('Update terakhir', age == null ? null : (age === 0 ? 'Hari ini' : `${age} hari lalu`)),
      row('Follow-up', job.follow), row('Kontak', job.contact),
      h('div', { class: 'full' }, h('small', {}, 'CV dipakai'), cvSel)),
    job.prep ? h('div', { class: 'd-sec' }, h('h3', {}, 'Yang perlu disiapkan'), h('p', { class: 'note' }, job.prep)) : null,
    job.notes ? h('div', { class: 'd-sec' }, h('h3', {}, 'Catatan'), h('p', { class: 'note' }, job.notes)) : null,
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn', onclick: () => { detail.close(); openForm(job); } }, icon('edit'), 'Ubah'),
      h('button', { class: 'btn', onclick: async () => { job.follow = addDays(FOLLOWUP_DAYS); await update(job); toast(`Diingatkan lagi ${job.follow}`); openDetail(id); } }, icon('snooze'), `Tunda ${FOLLOWUP_DAYS} hari`))].filter(Boolean));
  if (!detail.open) detail.showModal();
}
detail.addEventListener('click', (e) => { if (e.target === detail) detail.close(); });

/* ---------- Mutasi: optimistis, lalu simpan; gagal masuk antrean ---------- */
const getQueue = () => lsGet('jt.queue', []);
function enqueue(job) { const q = getQueue().filter((j) => j.id !== job.id); q.push(job); lsSet('jt.queue', q); }
async function flush() {
  for (const job of getQueue()) {
    try { await store.save(job); lsSet('jt.queue', getQueue().filter((j) => j.id !== job.id)); } catch (e) { console.error(e); return false; }
  }
  return true;
}
async function update(job) {
  const i = jobs.findIndex((j) => j.id === job.id);
  if (i >= 0) jobs[i] = job; else jobs.push(job);
  renderAll();
  try { await store.save(job); setSync('ok'); }
  catch (e) { console.error(e); enqueue(job); setSync('need'); toast('Belum tersimpan, diantrekan. Ketuk "Sinkron" untuk mengirim.'); }
}
async function setStatus(job, s) {
  if (job.status === s) return;
  job.status = s; job.updated = today();
  if (s === 'Applied' && !job.applied) job.applied = today();
  if (ACTIVE.includes(s)) job.follow = addDays(FOLLOWUP_DAYS); else job.follow = '';
  await update(job);
}

/* konfirmasi setelah buka WhatsApp/Gmail */
const confirmBar = $('#confirm');
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !pendingSend) return;
  const job = jobs.find((j) => j.id === pendingSend.id); if (!job) { pendingSend = null; return; }
  $('#confirm-text').textContent = pendingSend.key === 'apply' ? `Lamaran ke ${job.company} sudah terkirim?` : `Pesan ke ${job.company} sudah terkirim?`;
  confirmBar.hidden = false;
});
$('#confirm-no').onclick = () => { pendingSend = null; confirmBar.hidden = true; };
$('#confirm-yes').onclick = async () => {
  const p = pendingSend; pendingSend = null; confirmBar.hidden = true; detail.open && detail.close();
  const job = jobs.find((j) => j.id === p?.id); if (!job) return;
  if (p.key === 'apply') { await setStatus(job, 'Applied'); toast('Ditandai terkirim. Follow-up diingatkan nanti'); }
  else { job.updated = today(); job.follow = addDays(FOLLOWUP_DAYS); await update(job); toast('Tercatat. Diingatkan lagi nanti'); }
};

/* ---------- Form tambah/ubah ---------- */
const dlg = $('#dlg'), form = $('#job-form');
let editing = null;
const FIELDS = ['company', 'role', 'portal', 'link', 'contact', 'status', 'applied', 'follow', 'cv', 'notes', 'loc', 'type', 'salary', 'fit', 'prep'];
function openForm(job) {
  editing = job || null;
  $('#dlg-title').textContent = job ? 'Ubah lamaran' : 'Lamaran baru';
  $('#f-status').replaceChildren(...STATUSES.map((s) => h('option', { value: s }, s)));
  $('#f-cv').replaceChildren(h('option', { value: '' }, '(belum dipilih)'), ...cvs.map((c) => h('option', { value: c.name }, `${c.role ? c.role + ' · ' : ''}${c.name}`)));
  const v = job || { status: 'Wishlist', cv: cvs[0]?.name || '' };
  for (const k of FIELDS) form.elements[k].value = v[k] || '';
  $('#btn-del').hidden = !job;
  dlg.showModal();
}
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  const prev = editing;
  const job = { ...(prev || {}), id: prev?.id || crypto.randomUUID(), company: f.company.trim(), role: f.role.trim(),
    portal: f.portal.trim(), link: f.link.trim(), contact: f.contact.trim(), status: f.status, applied: f.applied, follow: f.follow,
    cv: f.cv, notes: f.notes.trim(), loc: f.loc.trim(), type: f.type.trim(), salary: f.salary.trim(), fit: Number(f.fit) || 0, prep: f.prep.trim(),
    updated: (prev && prev.status === f.status) ? (prev.updated || today()) : today() };
  if (job.status === 'Applied' && !job.applied) job.applied = today();
  dlg.close(); await update(job); toast('Tersimpan');
});
$('#dlg-close').onclick = () => dlg.close();
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
$('#btn-del').onclick = async () => {
  if (!editing || !confirm(`Hapus lamaran ${editing.role} di ${editing.company}?`)) return;
  try { await store.remove(editing.id, editing._row); dlg.close(); await reload(); toast('Dihapus'); } catch { toast('Gagal menghapus'); }
};

/* ---------- Tambah dari link (fungsi Netlify: JSON-LD dulu, Gemini sebagai cadangan) ---------- */
const adlg = $('#dlg-add');
const firstUrl = (t) => ((t || '').match(/https?:\/\/[^\s<>"')]+/i) || [''])[0];
const norm = (x) => (x || '').toLowerCase().replace(/\s+/g, ' ').trim();
function addMsg(text, err) { const m = $('#add-msg'); m.hidden = !text; m.textContent = text || ''; m.classList.toggle('err', !!err); }
function openAdd(pre = {}) {
  $('#add-form').hidden = false; $('#add-result').hidden = true;
  $('#add-url').value = pre.url || ''; $('#add-text').value = pre.url ? '' : (pre.text || '');
  $('#add-more').open = !!$('#add-text').value; addMsg('');
  if (!adlg.open) adlg.showModal();
  if (pre.auto && (pre.url || pre.text)) runImport();
}
async function runImport() {
  const url = $('#add-url').value.trim(), text = $('#add-text').value.trim();
  if (!url && !text) { addMsg('Tempel link atau teks lowongan dulu.', true); return; }
  if (url && !/^https:\/\//i.test(url)) { addMsg('Link harus diawali https://', true); return; }
  const dup = url && jobs.find((j) => j.link && j.link.split('?')[0] === url.split('?')[0]);
  if (dup) { showAddResult(dup, { dup: true }); return; }
  if (demo) { addMsg('Fitur ini butuh login Google (tidak jalan di mode demo).', true); return; }
  const btn = $('#add-go'); btn.setAttribute('aria-busy', 'true'); $('#add-go-text').textContent = 'Membaca...'; addMsg('');
  try {
    const token = await googleStore.getAccessToken();
    const r = await fetch(CONFIG.IMPORT_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url, text }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      if (['fetch_blocked', 'not_job'].includes(d.error)) $('#add-more').open = true;
      addMsg(d.message || `Gagal (kode ${r.status}). Coba lagi atau isi manual.`, true); return;
    }
    const j = d.job;
    const same = jobs.find((x) => norm(x.company) === norm(j.company) && norm(x.role) === norm(j.role) && j.company && j.role);
    if (same) { showAddResult(same, { dup: true }); return; }
    const note = [`Sumber: ${j.portal || 'link'}${j.link ? ' · ' + j.link : ''}`, `Diambil otomatis ${today()} (${d.source === 'jsonld' ? 'data lowongan' : 'dibaca AI'}), belum diverifikasi manual.`,
      d.deadline ? `Batas lamar: ${d.deadline}${d.closed ? ' (sudah lewat)' : ''}` : '', j.summary ? `\n${j.summary}` : ''].filter(Boolean).join('\n');
    const job = { id: crypto.randomUUID(), company: j.company || '(perusahaan belum terbaca)', role: j.role || '(posisi belum terbaca)', portal: j.portal || '', link: j.link || url,
      contact: j.contact || '', status: 'Wishlist', applied: '', updated: today(), cv: cvs[0]?.name || '', notes: note, loc: j.loc || '', type: j.type || '',
      salary: j.salary || '', fit: 0, prio: null, method: j.method || '', prep: '', follow: '' };
    await update(job);
    showAddResult(job, { closed: d.closed, deadline: d.deadline, left: d.left });
  } catch (e) {
    console.error(e); addMsg('Tidak bisa menghubungi server atau izin Google dibatalkan. Ketuk Sinkron lalu coba lagi.', true);
  } finally { btn.removeAttribute('aria-busy'); $('#add-go-text').textContent = 'Ambil data dan simpan'; }
}
function showAddResult(job, o = {}) {
  const missing = [!job.contact && 'kontak HR', !job.loc && 'lokasi', !job.salary && 'gaji', !job.type && 'tipe kerja'].filter(Boolean);
  $('#add-form').hidden = true;
  const res = $('#add-result'); res.hidden = false;
  res.replaceChildren(...[
    h('div', { class: 'add-ok' },
      h('h3', {}, o.dup ? 'Sudah ada di daftar' : 'Masuk ke Wishlist'),
      h('div', {}, h('b', {}, job.role), h('div', { class: 'meta' }, [job.company, job.portal].filter(Boolean).join(' · '))),
      h('ul', {}, ...[o.dup ? null : (missing.length ? h('li', { class: 'warn' }, `Belum ketemu: ${missing.join(', ')}. Lengkapi lewat Ubah.`) : h('li', {}, 'Data utama lengkap.')),
        o.closed ? h('li', { class: 'warn' }, `Lowongan ini kelihatannya sudah ditutup (${o.deadline}).`) : null,
        !o.dup && !job.contact ? h('li', {}, 'Tanpa kontak HR, lamaran ini muncul di tab "Cari kontak".') : null,
        o.left != null ? h('li', {}, `Sisa jatah hari ini: ${o.left}`) : null].filter(Boolean))),
    h('div', { class: 'cta' },
      h('button', { class: 'btn cta-main', onclick: () => { adlg.close(); openDetail(job.id); } }, icon('visibility'), 'Lihat dan lengkapi'),
      h('button', { class: 'btn', onclick: () => openAdd() }, icon('add'), 'Tambah lagi'))]);
}
$('#add-go').onclick = runImport;
$('#add-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runImport(); } });
$('#add-close').onclick = () => adlg.close();
$('#add-manual').onclick = () => { adlg.close(); openForm(null); };
adlg.addEventListener('click', (e) => { if (e.target === adlg) adlg.close(); });
$('#fab').onclick = () => openAdd();

/* Share dari aplikasi lain (Android, PWA terpasang): link/teks datang lewat query string */
(() => {
  const p = new URLSearchParams(location.search);
  const text = [p.get('title'), p.get('text')].filter(Boolean).join('\n'), url = p.get('url') || firstUrl(p.get('text'));
  if (url || text) {
    try { sessionStorage.setItem('jt.share', JSON.stringify({ url: url || '', text: url ? '' : text })); } catch {}
    history.replaceState(null, '', location.pathname + location.hash);
  }
})();
function takeShare() {
  let s = null; try { s = JSON.parse(sessionStorage.getItem('jt.share') || 'null'); sessionStorage.removeItem('jt.share'); } catch {}
  if (s) setTimeout(() => openAdd({ ...s, auto: !demo && googleStore.hasToken() }), 400);
}

/* ---------- Dialog filter lanjutan ---------- */
const fdlg = $('#dlg-filter');
function openFilter() {
  const F = ui.F;
  const counts = {};
  jobs.forEach((j) => { const k = portalKey(j); counts[k] = (counts[k] || 0) + 1; });
  const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  const sel = new Set(F.portals);
  $('#f-portals').replaceChildren(...keys.map((k) => h('button', { type: 'button', class: 'chip sm', 'aria-selected': String(sel.has(k)),
    onclick: (e) => { sel.has(k) ? sel.delete(k) : sel.add(k); e.currentTarget.setAttribute('aria-selected', String(sel.has(k))); } }, `${k} ${counts[k]}`)));
  fdlg._sel = sel;
  const types = [...new Set(jobs.map((j) => j.type).filter(Boolean))];
  $('#f-type').replaceChildren(h('option', { value: '' }, 'Semua'), ...types.map((t) => h('option', { value: t }, t)));
  $('#f-type').value = F.type; $('#f-fit').value = String(F.fit); $('#f-loc').value = F.loc;
  $('#f-contact').value = F.contact; $('#f-sort').value = F.sort; $('#f-focus').value = F.focus;
  fdlg.showModal();
}
$('#btn-filter').onclick = openFilter;
$('#filter-close').onclick = () => fdlg.close();
fdlg.addEventListener('click', (e) => { if (e.target === fdlg) fdlg.close(); });
$('#filter-form').addEventListener('submit', (e) => {
  e.preventDefault();
  Object.assign(ui.F, { portals: [...fdlg._sel], type: $('#f-type').value, fit: Number($('#f-fit').value), loc: $('#f-loc').value.trim(),
    contact: $('#f-contact').value, sort: $('#f-sort').value, focus: $('#f-focus').value });
  page.jobs = 1; saveUI(); fdlg.close(); renderJobs();
});
$('#filter-reset').onclick = () => { ui.F = { ...F0, q: ui.F.q, status: ui.F.status }; page.jobs = 1; saveUI(); fdlg.close(); renderJobs(); };
let qTimer;
$('#q').addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { ui.F.q = e.target.value; page.jobs = 1; saveUI(); renderJobs(); }, 180); });

/* ---------- CV ---------- */
$('#cv-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('#cv-file').files[0], role = $('#cv-role').value.trim();
  if (!file) return;
  toast('Mengunggah...');
  try { await store.cvUpload(file, role); e.target.reset(); await reload(); toast('CV tersimpan'); }
  catch (err) { toast('Gagal: ' + err.message); }
});
async function removeCV(c) {
  if (!confirm(`Hapus CV ${c.name}?`)) return;
  try { await store.cvRemove(c.id); await reload(); } catch { toast('Gagal menghapus CV'); }
}

/* ---------- Tema, pasang aplikasi ---------- */
function setTheme(t) { document.body.classList.remove('light', 'dark'); document.body.classList.add(t); lsSet('jt.theme', t); }
setTheme(lsGet('jt.theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
$('#btn-theme').onclick = () => setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');

let deferredPrompt = null;
const installBtn = $('#btn-install');
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const canInstall = () => !standalone && ('install' in navigator || !!deferredPrompt);
const nagUntil = () => lsGet('jt.nag', 0);

function refreshInstallUI() {
  installBtn.hidden = !canInstall();
  const bar = $('#install-bar');
  if (standalone || $('#app').hidden || Date.now() < nagUntil()) { bar.hidden = true; return; }
  const can = canInstall();
  $('#install-text').textContent = can ? 'Buka lebih cepat dari layar utama, tanpa lewat browser.'
    : isIOS ? 'Ketuk tombol Bagikan di Safari, lalu pilih "Tambahkan ke Layar Utama".'
    : 'Buka lewat Chrome, ketuk menu ⋮, lalu pilih "Install app".';
  $('#install-go').hidden = !can;
  bar.hidden = false;
}
async function doInstall() {
  if (installBtn.getAttribute('aria-disabled') === 'true') return;
  installBtn.setAttribute('aria-disabled', 'true'); $('#install-go').setAttribute('aria-disabled', 'true');
  try {
    if ('install' in navigator) await navigator.install();
    else if (deferredPrompt) { const p = deferredPrompt; deferredPrompt = null; await p.prompt(); await p.userChoice; }
  } catch (err) { if (err.name !== 'AbortError') console.error(err); }
  finally { installBtn.removeAttribute('aria-disabled'); $('#install-go').removeAttribute('aria-disabled'); refreshInstallUI(); }
}
if (!standalone) {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; refreshInstallUI(); });
}
window.addEventListener('appinstalled', () => { deferredPrompt = null; $('#install-bar').hidden = true; installBtn.hidden = true; toast('Aplikasi terpasang. Cari "JobTracker" di layar utama atau daftar aplikasi'); });
installBtn.addEventListener('click', doInstall);
$('#install-go').addEventListener('click', doInstall);
$('#install-x').addEventListener('click', () => { lsSet('jt.nag', Date.now() + 7 * 864e5); $('#install-bar').hidden = true; });

/* ---------- Sesi, cache, sinkronisasi ---------- */
let syncedAt = lsGet('jt.cache', null)?.at || 0;
const rel = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'baru saja' : m < 60 ? `${m} mnt lalu` : m < 1440 ? `${Math.round(m / 60)} jam lalu` : `${Math.round(m / 1440)} hari lalu`; };
function setSync(state) {
  const b = $('#sync');
  b.className = 'sync' + (state === 'busy' ? ' busy' : state === 'need' ? ' need' : '');
  b.querySelector('.msym').textContent = state === 'ok' ? 'cloud_done' : state === 'busy' ? 'sync' : 'cloud_off';
  const q = getQueue().length;
  $('#sync-text').textContent = state === 'busy' ? 'Menyinkron...' : state === 'need' ? (q ? `${q} belum tersimpan · ketuk` : 'Ketuk untuk sinkron')
    : (syncedAt ? `Tersinkron · ${rel(syncedAt)}` : 'Tersinkron');
}
function saveCache() { if (!demo) lsSet('jt.cache', { jobs, cvs, at: syncedAt || Date.now() }); }
async function reload() {
  setSync('busy');
  if (!(await flush())) { setSync('need'); toast('Ada perubahan yang belum tersimpan'); return; }
  [jobs, cvs] = await Promise.all([store.list(), store.cvList()]);
  syncedAt = Date.now(); setSync('ok'); renderAll();
}
async function resync(interactive) {
  setSync('busy');
  try {
    const info = await store.init(false);
    me = info; showBanner(info); await reload(); if (interactive) toast('Tersinkron');
  } catch (e) { console.error(e); setSync('need'); if (interactive) toast('Izin sinkron dibatalkan'); }
}
$('#sync').onclick = () => resync(true);
setInterval(() => { if (!$('#app').hidden && $('#sync').className === 'sync') setSync('ok'); }, 60000);
// kembali ke aplikasi: sinkron otomatis kalau token masih berlaku
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !demo && googleStore.hasToken() && $('#app').hidden === false && !pendingSend) reload().catch(() => setSync('need'));
});

function showBanner(info) {
  const b = $('#banner');
  if (demo) { b.hidden = false; b.textContent = 'Mode demo: data hanya tersimpan di perangkat ini.'; }
  else b.hidden = true;
}

function enterApp() { $('#login').hidden = true; $('#app').hidden = false; applyRoute(); takeShare(); setTimeout(refreshInstallUI, 1500); }
async function firstLogin() {
  try {
    const info = await store.init(true);
    me = info; showBanner(info); enterApp(); await reload();
  } catch (e) { console.error(e); $('#app').hidden = true; $('#login').hidden = false; $('#login-note').textContent = 'Login gagal atau dibatalkan. Coba lagi.'; }
}
$('#btn-login').onclick = firstLogin;
function logout() {
  if (!confirm('Keluar? Cache di perangkat ini dihapus (data di Google Drive tetap aman).')) return;
  store.signOut?.(); ['jt.ui', 'jt.queue', 'jt.tg'].forEach(lsDel); jobs = []; cvs = []; $('#app').hidden = true; $('#login').hidden = false;
}

async function boot() {
  if (demo) {
    me = { name: 'Demo' }; showBanner(); jobs = await store.list(); cvs = await store.cvList(); enterApp(); setSync('ok'); return;
  }
  const cache = lsGet('jt.cache', null);
  if (lsGet('jt.hint', false) && cache) {            // sesi tersimpan: langsung tampil dari cache
    jobs = cache.jobs || []; cvs = cache.cvs || []; syncedAt = cache.at || 0; me = lsGet('jt.me', { name: '' });
    showBanner(); enterApp(); setSync(googleStore.hasToken() ? 'ok' : 'need');
    await googleStore.reattach();
    resync(false);   // diam-diam; kalau diblokir browser, muncul "Ketuk untuk sinkron"
  } else $('#login').hidden = false;
}
boot();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
