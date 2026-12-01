// Saweria webhook -> Firebase Realtime Database.
// Secrets (wrangler secret put): SAWERIA_STREAMING_KEY, FIREBASE_SA (service-account JSON).
// Var (wrangler.toml): FIREBASE_DB_URL.

const enc = new TextEncoder();

// ── helpers ────────────────────────────────────────────────
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const b64url = data => {
    const bytes = typeof data === 'string' ? enc.encode(data) : new Uint8Array(data);
    let s = '';
    bytes.forEach(b => (s += String.fromCharCode(b)));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export function timingSafeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let r = 0;
    for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
}

export async function sign(key, payload) {
    const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return toHex(await crypto.subtle.sign('HMAC', k, enc.encode(payload)));
}

// version + id + amount_raw + donator_name + donator_email (Saweria docs; order matters)
export const signedString = b => `${b.version}${b.id}${b.amount_raw}${b.donator_name}${b.donator_email}`;

const BAD = /\b(anjing|anjir|bangsat|babi|kontol|memek|ngentot|jancok|asu|tai|fuck|shit|bitch|nigg\w*|fag\w*|porn|slut)\b/i;

export function cleanText(s, max) {
    if (typeof s !== 'string') return '';
    let t = s.replace(/<[^>]*>/g, ' ').replace(/[<>]/g, '').replace(/[\u0000-\u001f\u007f​-‏‪-‮]/g, ' ');
    t = t.replace(/\s+/g, ' ').trim().slice(0, max).trim();
    if (/https?:\/\/|www\./i.test(t)) t = '';
    if (BAD.test(t)) t = '';
    return t;
}

export async function nameKey(name) {
    if (!name) return 'anonymous';
    const d = await crypto.subtle.digest('SHA-256', enc.encode(name.toLowerCase()));
    return toHex(d).slice(0, 16);
}

// ── Firebase (REST + service account) ──────────────────────
let tokenCache = { value: null, exp: 0 };

async function accessToken(env) {
    if (tokenCache.value && Date.now() < tokenCache.exp - 60000) return tokenCache.value;
    const sa = JSON.parse(env.FIREBASE_SA);
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = b64url(JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600
    }));
    const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${head}.${claim}`));
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: `${head}.${claim}.${b64url(sig)}`
        })
    });
    if (!res.ok) throw new Error('token ' + res.status);
    const j = await res.json();
    tokenCache = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return tokenCache.value;
}

const dbUrl = (env, path) => `${env.FIREBASE_DB_URL.replace(/\/$/, '')}/${path}.json`;

async function fb(env, path, init = {}) {
    const token = await accessToken(env);
    return fetch(dbUrl(env, path), { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers || {}) } });
}

// Add `amount` to the supporter's total; ETag-conditional so concurrent donations don't clobber each other.
async function bumpLeaderboard(env, key, name, amount, ts) {
    for (let i = 0; i < 6; i++) {
        const got = await fb(env, `support/leaderboard/${key}`, { headers: { 'x-firebase-etag': 'true' } });
        if (!got.ok) throw new Error('lb get ' + got.status);
        const etag = got.headers.get('etag') || 'null_etag';
        const cur = (await got.json()) || {};
        const next = { name, total: (Number(cur.total) || 0) + amount, count: (Number(cur.count) || 0) + 1, last: ts };
        const put = await fb(env, `support/leaderboard/${key}`, { method: 'PUT', headers: { 'if-match': etag }, body: JSON.stringify(next) });
        if (put.ok) return next;
        if (put.status !== 412) throw new Error('lb put ' + put.status);
    }
    throw new Error('lb contention');
}

export async function processDonation(env, body) {
    const id = String(body.id);
    const amount = body.amount_raw;
    const name = cleanText(body.donator_name, 24);
    const message = cleanText(body.message, 160);
    const ts = Date.now();

    // First write per id wins: replays (even with a changed, unsigned message) are ignored.
    const claim = await fb(env, `support/events/${id}`, {
        method: 'PUT',
        headers: { 'if-match': 'null_etag' },
        body: JSON.stringify({ name, amount, message, ts })
    });
    if (claim.status === 412) return 'duplicate';
    if (!claim.ok) throw new Error('event put ' + claim.status);

    await bumpLeaderboard(env, await nameKey(name), name, amount, ts);
    const latest = await fb(env, 'support/latest', { method: 'PUT', body: JSON.stringify({ id, name, amount, message, ts }) });
    if (!latest.ok) throw new Error('latest put ' + latest.status);
    return 'ok';
}

// ── entry ──────────────────────────────────────────────────
export default {
    async fetch(request, env, ctx) {
        if (request.method !== 'POST') return new Response('ok', { status: 200 });
        const raw = await request.text();
        if (raw.length > 8192) return new Response('too large', { status: 413 });

        let body;
        try { body = JSON.parse(raw); } catch { return new Response('bad json', { status: 400 }); }
        if (!body || typeof body !== 'object') return new Response('bad body', { status: 400 });

        const sig = request.headers.get('Saweria-Callback-Signature') || '';
        const expected = await sign(env.SAWERIA_STREAMING_KEY, signedString({
            version: body.version, id: body.id, amount_raw: body.amount_raw,
            donator_name: body.donator_name, donator_email: body.donator_email
        }));
        if (!timingSafeEqual(sig.toLowerCase(), expected)) return new Response('forbidden', { status: 403 });

        if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(body.id))) return new Response('bad id', { status: 400 });
        if (!Number.isInteger(body.amount_raw) || body.amount_raw <= 0 || body.amount_raw > 1e9) return new Response('bad amount', { status: 400 });

        const job = processDonation(env, body).catch(e => console.error('support:', e.message));
        ctx.waitUntil(job);
        return new Response('ok', { status: 200 });
    }
};
