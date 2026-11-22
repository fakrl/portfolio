import { CONFIG } from './config.js';

const STATUSES = ['Wishlist', 'Applied', 'Screening', 'Interview', 'Offer', 'Rejected', 'Ghosted'];
const HEAD = ['ID', 'Perusahaan', 'Posisi', 'Portal', 'Link', 'Kontak', 'Status', 'Tgl Daftar', 'Update Terakhir', 'CV', 'Catatan'];
const FOLLOWUP_DAYS = 7;
const $ = (s) => document.querySelector(s);
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const today = () => new Date().toISOString().slice(0, 10);
const daysSince = (d) => d ? Math.floor((Date.now() - new Date(d).getTime()) / 864e5) : 0;

/* ---------- DOM helper (aman dari XSS: tidak pernah pakai innerHTML untuk data) ---------- */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const icon = (n) => h('span', { class: 'msym', 'aria-hidden': 'true' }, n);
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- Penyimpanan lokal (mode demo, tanpa login) ---------- */
const localStore = {
  name: 'local',
  async init() { return { name: 'Mode demo (data hanya di perangkat ini)' }; },
  async list() { return lsGet('jt.jobs', []); },
  async save(job) {
    const all = lsGet('jt.jobs', []);
    const i = all.findIndex((j) => j.id === job.id);
    if (i >= 0) all[i] = job; else all.push(job);
    lsSet('jt.jobs', all);
  },
  async remove(id) { lsSet('jt.jobs', lsGet('jt.jobs', []).filter((j) => j.id !== id)); },
  async cvList() { return lsGet('jt.cvs', []); },
  async cvUpload(file, role) {
    const all = lsGet('jt.cvs', []);
    all.push({ id: crypto.randomUUID(), name: file.name, role, link: '' });
    lsSet('jt.cvs', all);
  },
  async cvRemove(id) { lsSet('jt.cvs', lsGet('jt.cvs', []).filter((c) => c.id !== id)); },
};

/* ---------- Penyimpanan Google (Drive + Sheets milik user sendiri) ---------- */
const SCOPE = 'https://www.googleapis.com/auth/drive.file openid email profile';
const googleStore = (() => {
  let token = null, tokenExp = 0, client = null, pending = null, folderId = null, sheetId = null, profile = null;

  const loadGIS = () => new Promise((res, rej) => {
    if (window.google?.accounts?.oauth2) return res();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => rej(new Error('Gagal memuat Google Sign-In'));
    document.head.append(s);
  });

  async function getToken(interactive) {
    if (token && Date.now() < tokenExp - 60000) return token;
    await loadGIS();
    if (!client) {
      client = google.accounts.oauth2.initTokenClient({
        client_id: CONFIG.CLIENT_ID, scope: SCOPE,
        callback: (r) => {
          if (r.error) return pending?.rej(new Error(r.error));
          token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
          lsSet('jt.hint', true); pending?.res(token);
        },
        error_callback: (e) => pending?.rej(new Error(e.type || 'login dibatalkan')),
      });
    }
    return new Promise((res, rej) => {
      pending = { res, rej };
      client.requestAccessToken({ prompt: interactive ? 'select_account' : '' });
    });
  }

  async function api(url, opts = {}, retry = true) {
    const t = await getToken(false);
    const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${t}` } });
    if (r.status === 401 && retry) { token = null; return api(url, opts, false); }
    if (!r.ok) throw new Error(`Google API ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r.status === 204 ? null : r.json();
  }
  const D = 'https://www.googleapis.com/drive/v3/files';
  const S = 'https://sheets.googleapis.com/v4/spreadsheets';
  const q = (s) => `${D}?q=${encodeURIComponent(s)}&fields=files(id,name,webViewLink,appProperties,createdTime)&pageSize=100&orderBy=createdTime desc`;
  const tag = `appProperties has { key='app' and value='${CONFIG.APP_TAG}' }`;
  const post = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  async function ensure() {
    folderId = lsGet('jt.folder', null); sheetId = lsGet('jt.sheet', null);
    if (!folderId) {
      const f = await api(q(`mimeType='application/vnd.google-apps.folder' and ${tag} and trashed=false`));
      folderId = f.files[0]?.id || (await post(`${D}?fields=id`, {
        name: CONFIG.FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder', appProperties: { app: CONFIG.APP_TAG },
      })).id;
      lsSet('jt.folder', folderId);
    }
    if (!sheetId) {
      const f = await api(q(`mimeType='application/vnd.google-apps.spreadsheet' and ${tag} and trashed=false`));
      if (f.files[0]) sheetId = f.files[0].id;
      else {
        sheetId = (await post(`${D}?fields=id`, {
          name: CONFIG.SHEET_NAME, mimeType: 'application/vnd.google-apps.spreadsheet',
          parents: [folderId], appProperties: { app: CONFIG.APP_TAG },
        })).id;
        await api(`${S}/${sheetId}/values/A1:K1?valueInputOption=RAW`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [HEAD] }),
        });
      }
      lsSet('jt.sheet', sheetId);
    }
  }

  const toRow = (j) => [j.id, j.company, j.role, j.portal, j.link, j.contact, j.status, j.applied, j.updated, j.cv, j.notes];
  const fromRow = (r, i) => ({
    id: r[0], company: r[1] || '', role: r[2] || '', portal: r[3] || '', link: r[4] || '', contact: r[5] || '',
    status: r[6] || 'Wishlist', applied: r[7] || '', updated: r[8] || '', cv: r[9] || '', notes: r[10] || '', _row: i + 2,
  });

  return {
    name: 'google',
    async init(interactive) {
      await getToken(interactive);
      profile = await api('https://www.googleapis.com/oauth2/v3/userinfo');
      await ensure();
      return { name: profile.name || profile.email, email: profile.email, sheetUrl: `https://docs.google.com/spreadsheets/d/${sheetId}` };
    },
    async list() {
      const r = await api(`${S}/${sheetId}/values/A2:K1000`);
      return (r.values || []).map(fromRow).filter((j) => j.id);
    },
    async save(job) {
      const body = JSON.stringify({ values: [toRow(job)] });
      const hd = { 'Content-Type': 'application/json' };
      if (job._row) await api(`${S}/${sheetId}/values/A${job._row}:K${job._row}?valueInputOption=RAW`, { method: 'PUT', headers: hd, body });
      else await api(`${S}/${sheetId}/values/A1:K1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', headers: hd, body });
    },
    async remove(id, row) {
      if (row) await post(`${S}/${sheetId}/values/A${row}:K${row}:clear`, {});
    },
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
      token = null; lsSet('jt.hint', false);
      ['jt.folder', 'jt.sheet'].forEach((k) => localStorage.removeItem(k));
    },
  };
})();

/* ---------- State ---------- */
const demo = !CONFIG.CLIENT_ID;
const store = demo ? localStore : googleStore;
let jobs = [], cvs = [], me = { name: '' }, filter = 'Semua', query = '';

/* ---------- WhatsApp & Gmail ---------- */
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s || '');
function waNumber(s) {
  const d = (s || '').replace(/\D/g, '');
  if (d.length < 8) return '';
  if (d.startsWith('62')) return d;
  if (d.startsWith('0')) return '62' + d.slice(1);
  if (d.startsWith('8')) return '62' + d;
  return d;
}
const greet = () => { const hr = new Date().getHours(); return hr < 11 ? 'pagi' : hr < 15 ? 'siang' : hr < 18 ? 'sore' : 'malam'; };
function cvLinkFor(job) { const c = cvs.find((x) => x.name === job.cv); return c?.link || ''; }
function messageFor(job) {
  const cv = cvLinkFor(job);
  const name = me.name || 'saya';
  if (job.status === 'Wishlist') {
    return `Selamat ${greet()}, Bapak/Ibu.\n\nPerkenalkan, saya ${name}. Saya tertarik melamar posisi ${job.role} di ${job.company}.` +
      (cv ? `\n\nCV saya: ${cv}` : '') + `\n\nTerima kasih atas waktu dan kesempatannya.`;
  }
  return `Selamat ${greet()}, Bapak/Ibu.\n\nSaya ${name}, ingin menanyakan perkembangan lamaran saya untuk posisi ${job.role} di ${job.company}` +
    (job.applied ? ` yang saya kirim pada ${job.applied}` : '') + `.\n\nTerima kasih atas waktunya.`;
}
const subjectFor = (job) => job.status === 'Wishlist' ? `Lamaran ${job.role} - ${me.name}` : `Tindak lanjut lamaran ${job.role} - ${me.name}`;
const waUrl = (job) => `https://wa.me/${waNumber(job.contact)}?text=${encodeURIComponent(messageFor(job))}`;
const mailUrl = (job) => `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(job.contact)}&su=${encodeURIComponent(subjectFor(job))}&body=${encodeURIComponent(messageFor(job))}`;

function actionButtons(job, small) {
  const out = [];
  const cls = 'btn' + (small ? ' sm' : '');
  if (waNumber(job.contact) && !isEmail(job.contact)) out.push(h('a', { class: cls, href: waUrl(job), target: '_blank', rel: 'noopener' }, icon('chat'), 'WhatsApp'));
  if (isEmail(job.contact)) out.push(h('a', { class: cls, href: mailUrl(job), target: '_blank', rel: 'noopener' }, icon('mail'), 'Email'));
  if (job.link) out.push(h('a', { class: cls, href: job.link, target: '_blank', rel: 'noopener' }, icon('open_in_new'), 'Lowongan'));
  return out;
}

/* ---------- Render ---------- */
const needsAction = (j) => ['Applied', 'Screening', 'Interview'].includes(j.status) && daysSince(j.updated || j.applied) >= FOLLOWUP_DAYS;

function card(job) {
  const age = daysSince(job.updated || job.applied);
  return h('div', { class: 'card' },
    h('button', { class: 'card-main', onclick: () => openDialog(job) },
      h('div', {}, h('h3', {}, job.role), h('div', { class: 'meta' }, [job.company, job.portal].filter(Boolean).join(' · ')),
        job.updated || job.applied ? h('div', { class: 'meta' }, age === 0 ? 'Update hari ini' : `Update ${age} hari lalu`) : null),
      h('span', { class: `badge ${job.status}` }, job.status)),
    h('div', { class: 'card-actions' }, actionButtons(job, true)));
}

function render() {
  $('#who').textContent = me.name || '';
  const count = (s) => jobs.filter((j) => j.status === s).length;
  const active = jobs.filter((j) => !['Rejected', 'Ghosted', 'Wishlist'].includes(j.status)).length;
  $('#funnel').replaceChildren(...[['Total', jobs.length], ['Aktif', active], ['Interview', count('Interview')], ['Offer', count('Offer')]]
    .map(([l, n]) => h('div', { class: 'stat' }, h('b', {}, String(n)), h('span', {}, l))));

  const due = jobs.filter(needsAction);
  $('#due-wrap').hidden = !due.length;
  $('#due').replaceChildren(...due.map(card));

  $('#filters').replaceChildren(...['Semua', ...STATUSES].map((s) =>
    h('button', { class: 'chip', role: 'tab', 'aria-selected': String(filter === s), onclick: () => { filter = s; render(); } },
      s === 'Semua' ? s : `${s} ${count(s) || ''}`.trim())));

  const needle = query.trim().toLowerCase();
  const shown = jobs.filter((j) => (filter === 'Semua' || j.status === filter) &&
    (!needle || `${j.company} ${j.role} ${j.portal}`.toLowerCase().includes(needle)))
    .sort((a, b) => (b.updated || b.applied || '').localeCompare(a.updated || a.applied || ''));
  $('#jobs').replaceChildren(...shown.map(card));
  $('#empty').hidden = shown.length > 0;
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

/* ---------- Dialog ---------- */
const dlg = $('#dlg'), form = $('#job-form');
let editing = null;
function openDialog(job) {
  editing = job || null;
  $('#dlg-title').textContent = job ? 'Ubah lamaran' : 'Lamaran baru';
  $('#f-status').replaceChildren(...STATUSES.map((s) => h('option', { value: s }, s)));
  $('#f-cv').replaceChildren(h('option', { value: '' }, '(belum dipilih)'),
    ...cvs.map((c) => h('option', { value: c.name }, `${c.role ? c.role + ' · ' : ''}${c.name}`)));
  const v = job || { status: 'Wishlist', applied: '', cv: cvs[0]?.name || '' };
  for (const [k, key] of [['company', 'company'], ['role', 'role'], ['portal', 'portal'], ['link', 'link'], ['contact', 'contact'], ['status', 'status'], ['applied', 'applied'], ['cv', 'cv'], ['notes', 'notes']])
    form.elements[k].value = v[key] || '';
  $('#btn-del').hidden = !job;
  const acts = $('#dlg-actions');
  acts.replaceChildren();
  if (job) {
    acts.append(...actionButtons(job, true));
    if (job.status === 'Wishlist') acts.append(h('button', { type: 'button', class: 'btn sm', onclick: () => markSent(job) }, icon('task_alt'), 'Tandai terkirim'));
  }
  dlg.showModal();
}
async function markSent(job) {
  job.status = 'Applied'; job.applied = job.applied || today(); job.updated = today();
  await persist(job); dlg.close(); toast('Ditandai terkirim');
}
async function persist(job) {
  try { await store.save(job); await reload(); } catch (e) { toast('Gagal menyimpan: ' + e.message); console.error(e); }
}
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  const prev = editing;
  const job = { ...(prev || {}), id: prev?.id || crypto.randomUUID(), company: f.company.trim(), role: f.role.trim(),
    portal: f.portal.trim(), link: f.link.trim(), contact: f.contact.trim(), status: f.status, applied: f.applied,
    cv: f.cv, notes: f.notes.trim(), updated: (prev && prev.status === f.status) ? (prev.updated || today()) : today() };
  if (job.status === 'Applied' && !job.applied) job.applied = today();
  dlg.close(); await persist(job); toast('Tersimpan');
});
$('#dlg-close').onclick = () => dlg.close();
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
$('#btn-del').onclick = async () => {
  if (!editing || !confirm(`Hapus lamaran ${editing.role} di ${editing.company}?`)) return;
  try { await store.remove(editing.id, editing._row); dlg.close(); await reload(); toast('Dihapus'); } catch (e) { toast('Gagal menghapus'); }
};
$('#fab').onclick = () => openDialog(null);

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
$('#q').addEventListener('input', (e) => { query = e.target.value; render(); });
function setTheme(t) { document.body.classList.remove('light', 'dark'); document.body.classList.add(t); lsSet('jt.theme', t); }
setTheme(lsGet('jt.theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
$('#btn-theme').onclick = () => setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');

/* ---------- Pasang aplikasi (install-web-app) ---------- */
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

/* ---------- Boot ---------- */
async function reload() { [jobs, cvs] = await Promise.all([store.list(), store.cvList()]); render(); renderCVs(); }
async function enter(interactive) {
  try {
    const info = await store.init(interactive);
    me = info; $('#login').hidden = true; $('#app').hidden = false;
    const b = $('#banner');
    if (demo) { b.hidden = false; b.textContent = 'Mode demo: data hanya tersimpan di perangkat ini. Login Google aktif setelah CLIENT_ID diisi di config.js.'; }
    else if (info.sheetUrl) { b.hidden = false; b.replaceChildren('Data kamu ada di Google Sheet ', h('a', { href: info.sheetUrl, target: '_blank', rel: 'noopener', style: 'text-decoration:underline' }, 'Job Tracker'), '.'); }
    await reload();
  } catch (e) {
    console.error(e); $('#app').hidden = true; $('#login').hidden = false;
    $('#login-note').textContent = interactive ? 'Login gagal atau dibatalkan. Coba lagi.' : '';
  }
}
$('#btn-login').onclick = () => enter(true);
$('#btn-logout').onclick = () => { store.signOut?.(); jobs = []; cvs = []; $('#app').hidden = true; $('#login').hidden = false; };

if (demo) enter(false);
else if (lsGet('jt.hint', false)) enter(false);
else $('#login').hidden = false;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
