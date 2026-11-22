// Konfigurasi Job Tracker.
// Isi CLIENT_ID dengan "OAuth 2.0 Web Client ID" dari Google Cloud Console:
//   1. console.cloud.google.com -> buat project -> aktifkan Google Drive API dan Google Sheets API
//   2. Google Auth Platform -> Branding/Audience (External) -> Scopes: drive.file, openid, email, profile
//   3. Clients -> Create client -> Web application
//      Authorized JavaScript origins: https://fakrul.dev  dan  http://localhost:8080 (untuk uji lokal)
//   4. Tempel Client ID-nya di bawah ini. Client ID bukan rahasia, aman ada di kode klien.
export const CONFIG = {
  CLIENT_ID: '1051426024706-170mnvoau1mb3ebjbmk7cjp68ld8pqc9.apps.googleusercontent.com',
  APP_TAG: 'jobtracker',          // penanda file buatan app (appProperties di Drive)
  SHEET_NAME: 'Job Tracker',
  FOLDER_NAME: 'Job Tracker',
  MAX_CV_MB: 8,
  IMPORT_URL: '/.netlify/functions/import-link',   // fungsi Netlify untuk fitur "Tempel link"
};
