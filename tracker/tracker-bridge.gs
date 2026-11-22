/**
 * Job Tracker -> Telegram bridge (Google Apps Script)
 *
 * Fungsi:
 *  1) doPost: menerima ringkasan dari app (tombol "Kirim ringkasan hari ini") lalu meneruskannya ke Telegram.
 *  2) dailyReminder: tiap pagi membaca sheet "Job Tracker" milik app dan mengirim daftar yang perlu follow-up
 *     dan yang siap dilamar.
 *
 * Token bot TIDAK ada di app. Semua rahasia ada di Script properties (Project Settings > Script properties):
 *   TG_TOKEN          token dari BotFather
 *   TG_CHAT_ID        chat id kamu (kirim /start ke bot, lalu cek getUpdates, atau pakai nilai yang sudah ada di bot lama)
 *   TRACKER_SHEET_ID  ID spreadsheet "Job Tracker" (bagian antara /d/ dan /edit di URL sheet)
 *   BRIDGE_SECRET     kata acak panjang; isi yang sama di app (Lainnya > Telegram)
 *   FOLLOWUP_DAYS     opsional, default 7
 *
 * Pasang: Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
 * Lalu jalankan setupDaily() sekali.
 */

const PROPS = PropertiesService.getScriptProperties();
const TZ = 'Asia/Jakarta';

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() { return out_({ ok: true, service: 'job-tracker-bridge' }); }

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const secret = PROPS.getProperty('BRIDGE_SECRET');
    if (!secret || body.secret !== secret) return out_({ ok: false, error: 'unauthorized' });
    if (body.action === 'ping') { tgSend_('Koneksi Job Tracker OK.'); return out_({ ok: true }); }
    if (body.action === 'notify') { tgSend_(String(body.text || '').slice(0, 3800)); return out_({ ok: true }); }
    return out_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  }
}

function tgSend_(text) {
  const token = PROPS.getProperty('TG_TOKEN'), chat = PROPS.getProperty('TG_CHAT_ID');
  if (!token || !chat) throw new Error('TG_TOKEN / TG_CHAT_ID belum diisi');
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ chat_id: chat, text: text, disable_web_page_preview: true }),
  });
}

function iso_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v || '').slice(0, 10);
}

/** Aturan sama persis dengan app: kolom A..S (ID, Perusahaan, Posisi, Portal, Link, Kontak, Status, Tgl Daftar, Update, CV, Catatan, Lokasi, Tipe, Gaji, Fit, Prio, Metode, Prep, Follow-up) */
function dailyReminder() {
  const id = PROPS.getProperty('TRACKER_SHEET_ID');
  if (!id) throw new Error('TRACKER_SHEET_ID belum diisi');
  const days = Number(PROPS.getProperty('FOLLOWUP_DAYS')) || 7;
  const rows = SpreadsheetApp.openById(id).getSheets()[0].getDataRange().getValues().slice(1);
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const ageOf = (d) => d ? Math.floor((new Date(today) - new Date(d)) / 864e5) : null;
  const due = [], ready = [];
  rows.forEach((r) => {
    if (!r[0]) return;
    const status = r[6], touch = iso_(r[8]) || iso_(r[7]), follow = iso_(r[18]), contact = String(r[5] || '');
    const hasContact = /@/.test(contact) || /\d[\d\s\-().]{7,}\d/.test(contact);
    const label = '• ' + r[1] + ' · ' + r[2];
    if (['Applied', 'Screening', 'Interview'].indexOf(status) >= 0) {
      const age = ageOf(touch);
      const isDue = follow ? follow <= today : (age !== null && age >= days);
      if (isDue) due.push({ t: touch || '', s: label + (age !== null ? ' (' + age + ' hari)' : '') });
    } else if (status === 'Wishlist' && hasContact) {
      ready.push({ t: '', s: label });
    }
  });
  if (!due.length && !ready.length) return;   // tidak ada yang perlu dikabari, jangan spam
  due.sort((a, b) => a.t.localeCompare(b.t));
  const parts = ['Job Tracker · ' + today];
  if (due.length) parts.push('\nPerlu follow-up (' + due.length + '):'), due.slice(0, 8).forEach((x) => parts.push(x.s));
  if (ready.length) parts.push('\nSiap dilamar (' + ready.length + '):'), ready.slice(0, 8).forEach((x) => parts.push(x.s));
  parts.push('\nBuka app: https://fakrul.dev/tracker/');
  tgSend_(parts.join('\n'));
}

/** Jalankan sekali: pengingat otomatis tiap hari jam 08.00 WIB. */
function setupDaily() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'dailyReminder').forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyReminder').timeBased().everyDays(1).atHour(8).inTimezone(TZ).create();
}
