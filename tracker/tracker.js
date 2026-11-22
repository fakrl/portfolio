import { CONFIG } from './config.js';

const STATUSES = ['Wishlist', 'Applied', 'Screening', 'Interview', 'Offer', 'Rejected', 'Ghosted'];
const HEAD = ['ID', 'Perusahaan', 'Posisi', 'Portal', 'Link', 'Kontak', 'Status', 'Tgl Daftar', 'Update Terakhir', 'CV', 'Catatan',
  'Lokasi', 'Tipe Kerja', 'Gaji', 'Kecocokan', 'Prioritas', 'Metode', 'Yang Perlu Disiapkan', 'Follow-up'];
const LAST_COL = 'S';
const SCHEMA = 2;
const FOLLOWUP_DAYS = 7;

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
      else await post(`${S}/${sheetId}/values/A1:${LAST_COL}1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, body);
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
let F = { ...F0 };
let pendingSend = null;

/* ---------- Kontak, pesan, aksi ---------- */
const EMAIL_RE = /[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+/g;
function parseContact(s) {
  const text = s || '';
  const emails = [...new Set(text.match(EMAIL_RE) || [])];
  const rest = text.replace(EMAIL_RE, ' ');
  const phones = (rest.match(/\+?\d[\d\s\-().]{7,}\d/g) || []).map(waNumber).filter(Boolean);
  return { emails, phones: [...new Set(phones)] };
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
const isFollowUp = (job) => job.status !== 'Wishlist';
function messageFor(job) {
  const cv = cvFor(job)?.link;
  const name = me.name || 'saya';
  if (!isFollowUp(job)) {
    return `Selamat ${greet()}, Bapak/Ibu.\n\nPerkenalkan, saya ${name}. Saya tertarik melamar posisi ${job.role} di ${job.company}.` +
      (cv ? `\n\nCV saya: ${cv}` : '') + `\n\nTerima kasih atas waktu dan kesempatannya.`;
  }
  return `Selamat ${greet()}, Bapak/Ibu.\n\nSaya ${name}, ingin menanyakan perkembangan lamaran saya untuk posisi ${job.role} di ${job.company}` +
    (job.applied ? ` yang saya kirim pada ${job.applied}` : '') + `.\n\nTerima kasih atas waktunya.`;
}
const subjectFor = (job) => (isFollowUp(job) ? 'Tindak lanjut lamaran ' : 'Lamaran ') + `${job.role} - ${me.name}`;
const mailUrl = (job, body) => `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(parseContact(job.contact).emails.join(','))}&su=${encodeURIComponent(subjectFor(job))}&body=${encodeURIComponent(body ?? messageFor(job))}`;
const waUrl = (job, body) => `https://wa.me/${parseContact(job.contact).phones[0]}?text=${encodeURIComponent(body ?? messageFor(job))}`;

function sendLink(job, kind, small, getBody) {
  const label = isFollowUp(job) ? 'Follow up' : 'Lamar';
  const a = h('a', { class: 'btn cta-main' + (small ? ' sm' : ''), target: '_blank', rel: 'noopener',
    href: kind === 'mail' ? mailUrl(job) : waUrl(job),
    onclick: () => {
      if (getBody) a.href = kind === 'mail' ? mailUrl(job, getBody()) : waUrl(job, getBody());
      pendingSend = { id: job.id, follow: isFollowUp(job) };
    } },
    icon(kind === 'mail' ? 'mail' : 'chat'), `${label} via ${kind === 'mail' ? 'Email' : 'WA'}`);
  return a;
}
function ctaFor(job, small, getBody) {
  const c = parseContact(job.contact);
  const out = [];
  const active = ['Wishlist', 'Applied', 'Screening', 'Interview'].includes(job.status);
  if (active && c.emails.length) out.push(sendLink(job, 'mail', small, getBody));
  if (active && c.phones.length) out.push(sendLink(job, 'wa', small, getBody));
  if (job.link) out.push(h('a', { class: 'btn' + (small ? ' sm' : '') + (out.length ? '' : ' cta-main'), href: job.link, target: '_blank', rel: 'noopener' }, icon('open_in_new'), 'Lowongan'));
  return out;
}

/* ---------- Aturan "perlu aksi" / "siap dilamar" ---------- */
const lastTouch = (j) => j.updated || j.applied;
function needsAction(j) {
  if (!['Applied', 'Screening', 'Interview'].includes(j.status)) return false;
  if (j.follow) return j.follow <= today();
  const age = daysSince(lastTouch(j));
  return age != null && age >= FOLLOWUP_DAYS;
}
const hasContact = (j) => { const c = parseContact(j.contact); return c.emails.length || c.phones.length; };
const isReady = (j) => j.status === 'Wishlist' && hasContact(j);
const portalKey = (j) => (j.portal || 'Lainnya').split(' (')[0].trim() || 'Lainnya';

/* ---------- Filter ---------- */
function filtered() {
  const needle = F.q.trim().toLowerCase();
  let r = jobs.filter((j) => {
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
const activeFilterCount = () => (F.portals.length ? 1 : 0) + (F.type ? 1 : 0) + (F.loc ? 1 : 0) + (F.fit ? 1 : 0) + (F.contact !== 'any' ? 1 : 0) + (F.sort !== 'prio' ? 1 : 0);

/* ---------- Render ---------- */
const stars = (n) => h('span', { class: 'stars', 'aria-label': `Kecocokan ${n} dari 5` },
  [1, 2, 3, 4, 5].map((i) => h('span', { class: 'msym' + (i <= n ? '' : ' off') }, 'star')));

function card(job) {
  const age = daysSince(lastTouch(job));
  const meta = [job.company, portalKey(job)].filter(Boolean).join(' · ');
  const sub = [job.loc, job.type, job.salary].filter(Boolean).join(' · ');
  return h('div', { class: 'card' },
    h('button', { class: 'card-main', onclick: () => openDetail(job.id) },
      h('div', {}, h('h3', {}, job.role), h('div', { class: 'meta' }, meta),
        sub ? h('div', { class: 'meta' }, sub) : null,
        h('div', { class: 'meta row' }, job.fit ? stars(job.fit) : null,
          age != null ? (age === 0 ? 'Update hari ini' : `Update ${age} hari lalu`) : null,
          needsAction(job) ? h('b', { style: 'color:var(--warn)' }, 'Perlu follow-up') : null)),
      h('span', { class: `badge ${job.status}` }, job.status)),
    h('div', { class: 'cta' }, ctaFor(job, true)));
}

function render() {
  const count = (s) => jobs.filter((j) => j.status === s).length;
  const max = Math.max(1, ...STATUSES.map(count));
  $('#funnel').replaceChildren(
    h('button', { class: 'stage', 'aria-pressed': String(F.status === 'Semua'), onclick: () => { F.status = 'Semua'; render(); } },
      h('b', {}, String(jobs.length)), h('span', {}, 'Semua')),
    ...STATUSES.map((s) => h('button', { class: 'stage', 'aria-pressed': String(F.status === s), onclick: () => { F.status = F.status === s ? 'Semua' : s; render(); } },
      h('b', {}, String(count(s))), h('span', {}, s), h('i', { class: 'bar', style: `width:${Math.round((count(s) / max) * 100)}%` }))));
  const sent = count('Applied') + count('Screening') + count('Interview') + count('Offer');
  const resp = count('Screening') + count('Interview') + count('Offer');
  $('#rate').textContent = sent ? `${sent} lamaran terkirim, ${resp} dapat respon (${Math.round((resp / sent) * 100)}%)` : '';

  const due = jobs.filter(needsAction).length, ready = jobs.filter(isReady).length;
  const fbtn = (key, ic, n, label) => h('button', { 'aria-pressed': String(F.focus === key), onclick: () => { F.focus = F.focus === key ? '' : key; render(); } },
    icon(ic), h('div', {}, h('b', {}, String(n)), h('small', {}, label)));
  $('#focus').replaceChildren(fbtn('due', 'notifications_active', due, 'Perlu follow-up'), fbtn('ready', 'send', ready, 'Siap dilamar'));

  const n = activeFilterCount();
  $('#filter-badge').hidden = !n;
  const chips = [];
  const mk = (txt, clear) => h('button', { class: 'chip sm', 'aria-selected': 'true', onclick: () => { clear(); render(); } }, txt, h('span', { class: 'msym x' }, 'close'));
  F.portals.forEach((p) => chips.push(mk(p, () => { F.portals = F.portals.filter((x) => x !== p); })));
  if (F.type) chips.push(mk(`Tipe: ${F.type}`, () => { F.type = ''; }));
  if (F.loc) chips.push(mk(`Lokasi: ${F.loc}`, () => { F.loc = ''; }));
  if (F.fit) chips.push(mk(`Fit ≥ ${F.fit}`, () => { F.fit = 0; }));
  if (F.contact !== 'any') chips.push(mk(`Kontak: ${F.contact}`, () => { F.contact = 'any'; }));
  $('#active-filters').replaceChildren(...chips);

  const list = filtered();
  $('#count').textContent = `${list.length} dari ${jobs.length} lamaran`;
  $('#jobs').replaceChildren(...list.slice(0, 80).map(card));
  if (list.length > 80) $('#jobs').append(h('p', { class: 'empty' }, 'Menampilkan 80 teratas. Persempit dengan filter atau pencarian.'));
  $('#empty').hidden = list.length > 0;
  saveCache();
}

function renderCVs() {
  const el = $('#cvs');
  if (!cvs.length) { el.replaceChildren(h('p', { class: 'empty' }, 'Belum ada CV.')); return; }
  el.replaceChildren(...cvs.map((c) => h('div', { class: 'card' }, h('div', { class: 'cv-row' },
    h('div', {}, h('b', {}, c.role || 'CV'), h('small', {}, c.name)),
    h('div', { class: 'card-actions' },
      c.link ? h('a', { class: 'btn sm', href: c.link, target: '_blank', rel: 'noopener' }, icon('visibility'), 'Buka') : null,
      h('button', { class: 'btn sm danger', 'aria-label': `Hapus ${c.name}`, onclick: () => removeCV(c) }, icon('delete')))))));
}

/* ---------- Detail ---------- */
const detail = $('#detail');
function openDetail(id) {
  const job = jobs.find((j) => j.id === id); if (!job) return;
  const msg = h('textarea', { class: 'input msg', 'aria-label': 'Pesan' }); msg.value = messageFor(job);
  const cvSel = h('select', { class: 'input', 'aria-label': 'CV dipakai', onchange: async (e) => {
    job.cv = e.target.value; msg.value = messageFor(job); await update(job); } },
    h('option', { value: '' }, '(belum dipilih)'), ...cvs.map((c) => h('option', { value: c.name }, `${c.role ? c.role + ' · ' : ''}${c.name}`)));
  cvSel.value = job.cv || '';
  const row = (k, v) => v ? h('div', {}, h('small', {}, k), v) : null;
  const age = daysSince(lastTouch(job));
  detail.replaceChildren(
    h('div', { class: 'd-head' },
      h('div', {}, h('h2', {}, job.role), h('p', {}, [job.company, portalKey(job)].filter(Boolean).join(' · '))),
      h('button', { class: 'icon-btn', 'aria-label': 'Tutup', onclick: () => detail.close() }, icon('close'))),
    h('div', { class: 'stepper', role: 'group', 'aria-label': 'Ubah status' }, STATUSES.map((s) =>
      h('button', { class: 'step', 'aria-pressed': String(job.status === s), onclick: async () => {
        await setStatus(job, s); openDetail(id); } }, s))),
    h('div', { class: 'cta' }, ctaFor(job, false, () => msg.value),
      h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(msg.value); toast('Pesan disalin'); } catch { toast('Gagal menyalin'); } } }, icon('content_copy'), 'Salin pesan')),
    h('div', { class: 'd-sec' }, h('h3', {}, isFollowUp(job) ? 'Pesan follow-up' : 'Pesan lamaran'), msg),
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
      h('button', { class: 'btn', onclick: async () => { job.follow = addDays(FOLLOWUP_DAYS); await update(job); toast(`Diingatkan ${job.follow}`); openDetail(id); } }, icon('snooze'), 'Tunda 7 hari')));
  if (!detail.open) detail.showModal();
}
detail.addEventListener('click', (e) => { if (e.target === detail) detail.close(); });

/* ---------- Mutasi (optimistis, lalu simpan ke Google) ---------- */
async function update(job) {
  const i = jobs.findIndex((j) => j.id === job.id);
  if (i >= 0) jobs[i] = job; else jobs.push(job);
  render();
  try { await store.save(job); setSync('ok'); }
  catch (e) { console.error(e); setSync('need'); toast('Belum tersimpan. Ketuk "Sinkron" lalu coba lagi.'); }
}
async function setStatus(job, s) {
  if (job.status === s) return;
  job.status = s; job.updated = today();
  if (s === 'Applied' && !job.applied) job.applied = today();
  if (['Applied', 'Screening', 'Interview'].includes(s)) job.follow = addDays(FOLLOWUP_DAYS); else job.follow = '';
  await update(job);
}

/* konfirmasi setelah buka WhatsApp/Gmail */
const confirmBar = $('#confirm');
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !pendingSend) return;
  const job = jobs.find((j) => j.id === pendingSend.id); if (!job) { pendingSend = null; return; }
  $('#confirm-text').textContent = pendingSend.follow ? `Sudah follow up ke ${job.company}?` : `Lamaran ke ${job.company} sudah terkirim?`;
  confirmBar.hidden = false;
});
$('#confirm-no').onclick = () => { pendingSend = null; confirmBar.hidden = true; };
$('#confirm-yes').onclick = async () => {
  const p = pendingSend; pendingSend = null; confirmBar.hidden = true; detail.open && detail.close();
  const job = jobs.find((j) => j.id === p?.id); if (!job) return;
  if (p.follow) { job.updated = today(); job.follow = addDays(FOLLOWUP_DAYS); await update(job); toast('Follow-up dicatat'); }
  else { await setStatus(job, 'Applied'); toast('Ditandai terkirim'); }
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
$('#fab').onclick = () => openForm(null);

/* ---------- Dialog filter ---------- */
const fdlg = $('#dlg-filter');
function openFilter() {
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
  $('#f-contact').value = F.contact; $('#f-sort').value = F.sort;
  fdlg.showModal();
}
$('#btn-filter').onclick = openFilter;
$('#filter-close').onclick = () => fdlg.close();
fdlg.addEventListener('click', (e) => { if (e.target === fdlg) fdlg.close(); });
$('#filter-form').addEventListener('submit', (e) => {
  e.preventDefault();
  F.portals = [...fdlg._sel]; F.type = $('#f-type').value; F.fit = Number($('#f-fit').value); F.loc = $('#f-loc').value.trim();
  F.contact = $('#f-contact').value; F.sort = $('#f-sort').value;
  fdlg.close(); render();
});
$('#filter-reset').onclick = () => { F = { ...F0, q: F.q, status: F.status, focus: F.focus }; fdlg.close(); render(); };
$('#q').addEventListener('input', (e) => { F.q = e.target.value; render(); });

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

/* ---------- Navigasi, tema ---------- */
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  const v = t.dataset.view;
  $('#view-jobs').hidden = v !== 'jobs'; $('#view-cv').hidden = v !== 'cv';
  document.body.classList.toggle('cv-view', v === 'cv');
}));
function setTheme(t) { document.body.classList.remove('light', 'dark'); document.body.classList.add(t); lsSet('jt.theme', t); }
setTheme(lsGet('jt.theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
$('#btn-theme').onclick = () => setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');

/* ---------- Pasang aplikasi ---------- */
let deferredPrompt = null;
const installBtn = $('#btn-install');
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (!standalone) {
  if ('install' in navigator) installBtn.hidden = false;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; installBtn.hidden = false; });
}
window.addEventListener('appinstalled', () => { installBtn.hidden = true; deferredPrompt = null; toast('Aplikasi terpasang'); });
installBtn.addEventListener('click', async () => {
  if (installBtn.getAttribute('aria-disabled') === 'true') return;
  installBtn.setAttribute('aria-disabled', 'true');
  try {
    if ('install' in navigator) await navigator.install();
    else if (deferredPrompt) { const p = deferredPrompt; deferredPrompt = null; await p.prompt(); await p.userChoice; }
  } catch (err) { if (err.name !== 'AbortError') console.error(err); }
  finally { installBtn.removeAttribute('aria-disabled'); }
});

/* ---------- Sesi, cache, sinkronisasi ---------- */
function setSync(state) {
  const b = $('#sync');
  b.className = 'sync' + (state === 'busy' ? ' busy' : state === 'need' ? ' need' : '');
  b.querySelector('.msym').textContent = state === 'ok' ? 'cloud_done' : state === 'busy' ? 'sync' : 'cloud_off';
  $('#sync-text').textContent = { ok: 'Tersinkron', busy: 'Menyinkron...', need: 'Ketuk untuk sinkron' }[state];
}
function saveCache() { if (!demo) lsSet('jt.cache', { jobs, cvs, at: Date.now() }); }
async function reload() {
  setSync('busy');
  [jobs, cvs] = await Promise.all([store.list(), store.cvList()]);
  setSync('ok'); render(); renderCVs();
}
async function resync(interactive) {
  setSync('busy');
  try {
    const info = await store.init(false);
    me = info; showBanner(info); await reload();
  } catch (e) { console.error(e); setSync('need'); if (interactive) toast('Izin sinkron dibatalkan'); }
}
$('#sync').onclick = () => resync(true);
// kembali ke tab setelah lama: sinkron otomatis kalau token masih berlaku
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !demo && googleStore.hasToken() && $('#app').hidden === false && !pendingSend) reload().catch(() => setSync('need'));
});

function showBanner(info) {
  const b = $('#banner');
  if (demo) { b.hidden = false; b.textContent = 'Mode demo: data hanya tersimpan di perangkat ini.'; }
  else if (info?.sheetUrl) { b.hidden = false; b.replaceChildren('Data ada di Google Sheet ', h('a', { href: info.sheetUrl, target: '_blank', rel: 'noopener', style: 'text-decoration:underline' }, 'Job Tracker'), '.'); }
  else b.hidden = true;
}

async function firstLogin() {
  try {
    const info = await store.init(true);
    me = info; $('#login').hidden = true; $('#app').hidden = false; showBanner(info); await reload();
  } catch (e) { console.error(e); $('#app').hidden = true; $('#login').hidden = false; $('#login-note').textContent = 'Login gagal atau dibatalkan. Coba lagi.'; }
}
$('#btn-login').onclick = firstLogin;
$('#btn-logout').onclick = () => {
  if (!confirm('Keluar? Cache di perangkat ini dihapus (data di Google Drive tetap aman).')) return;
  store.signOut?.(); jobs = []; cvs = []; $('#app').hidden = true; $('#login').hidden = false;
};

async function boot() {
  if (demo) {
    $('#app').hidden = false; me = { name: 'Demo' }; showBanner(); setSync('ok');
    jobs = await store.list(); cvs = await store.cvList(); render(); renderCVs(); return;
  }
  const cache = lsGet('jt.cache', null);
  if (lsGet('jt.hint', false) && cache) {            // sesi tersimpan: langsung tampil dari cache
    jobs = cache.jobs || []; cvs = cache.cvs || []; me = lsGet('jt.me', { name: '' });
    $('#app').hidden = false; showBanner(); render(); renderCVs();
    await googleStore.reattach();
    resync(false);   // diam-diam; kalau diblokir browser, muncul "Ketuk untuk sinkron"
  } else $('#login').hidden = false;
}
boot();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
