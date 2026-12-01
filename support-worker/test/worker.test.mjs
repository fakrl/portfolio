import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { sign, signedString, cleanText, timingSafeEqual, processDonation } from '../src/index.js';

const KEY = 'streaming-key';
const env = { SAWERIA_STREAMING_KEY: KEY, FIREBASE_DB_URL: 'https://db.test', FIREBASE_SA: '{}' };

async function req(body, { sig, method = 'POST' } = {}) {
    const s = sig ?? await sign(KEY, signedString(body));
    return new Request('https://w.test/', { method, body: JSON.stringify(body), headers: { 'Saweria-Callback-Signature': s } });
}
const good = { version: '2022.01', created_at: 'x', id: 'abc-123', amount_raw: 25000, cut: 500, donator_name: 'Budi', donator_email: 'b@x.id', donator_is_user: false, message: 'semangat' };
const ctx = () => { const p = []; return { p, waitUntil: x => p.push(x) }; };

test('signature: valid accepted, invalid/tampered rejected', async () => {
    const c = ctx();
    assert.equal((await worker.fetch(await req(good), env, c)).status, 200);
    assert.equal((await worker.fetch(await req(good, { sig: 'deadbeef' }), env, ctx())).status, 403);
    const tampered = { ...good, amount_raw: 1 };
    const r = new Request('https://w.test/', { method: 'POST', body: JSON.stringify(tampered), headers: { 'Saweria-Callback-Signature': await sign(KEY, signedString(good)) } });
    assert.equal((await worker.fetch(r, env, ctx())).status, 403);
});

test('rejects bad id and amount even when signed', async () => {
    const b1 = { ...good, id: '../x' };
    assert.equal((await worker.fetch(await req(b1), env, ctx())).status, 400);
    const b2 = { ...good, amount_raw: -5 };
    assert.equal((await worker.fetch(await req(b2), env, ctx())).status, 400);
});

test('timingSafeEqual', () => {
    assert.ok(timingSafeEqual('ab', 'ab'));
    assert.ok(!timingSafeEqual('ab', 'ac'));
    assert.ok(!timingSafeEqual('ab', 'abc'));
});

test('cleanText strips markup, links, swearing, caps length', () => {
    assert.equal(cleanText('<b>hi</b> <script>x</script>', 50).includes('<'), false);
    assert.equal(cleanText('visit https://evil.com', 50), '');
    assert.equal(cleanText('what the fuck', 50), '');
    assert.equal(cleanText('a'.repeat(100), 24).length, 24);
    assert.equal(cleanText(undefined, 24), '');
});

// In-memory fake of the Firebase REST calls the worker makes.
function fakeFirebase() {
    const store = new Map(); const etags = new Map(); let n = 0;
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('oauth2.googleapis.com')) return Response.json({ access_token: 't', expires_in: 3600 });
        const path = u.replace('https://db.test/', '').replace('.json', '');
        const h = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
        if (!init.method || init.method === 'GET') {
            return new Response(JSON.stringify(store.get(path) ?? null), { headers: { etag: etags.get(path) || 'null_etag' } });
        }
        const cur = etags.get(path) || 'null_etag';
        if (h['if-match'] && h['if-match'] !== cur) return new Response('', { status: 412 });
        store.set(path, JSON.parse(init.body)); etags.set(path, 'e' + ++n);
        return new Response('{}');
    };
    return { store, restore: () => (globalThis.fetch = real) };
}

test('processDonation: writes event, leaderboard, latest; duplicate id is ignored', async () => {
    const fb = fakeFirebase();
    try {
        const e = { ...env, FIREBASE_SA: JSON.stringify({ client_email: 'a@b', private_key: await pem() }) };
        assert.equal(await processDonation(e, good), 'ok');
        assert.equal(await processDonation(e, { ...good, message: 'changed' }), 'duplicate');
        const k = [...fb.store.keys()].find(x => x.startsWith('support/leaderboard/'));
        assert.equal(fb.store.get(k).total, 25000);
        assert.equal(fb.store.get('support/events/abc-123').message, 'semangat');
        assert.equal(fb.store.get('support/latest').id, 'abc-123');
        assert.equal(JSON.stringify([...fb.store.values()]).includes('b@x.id'), false, 'email must never be stored');
        await processDonation(e, { ...good, id: 'second', amount_raw: 10000 });
        assert.equal(fb.store.get(k).total, 35000);
        assert.equal(fb.store.get(k).count, 2);
    } finally { fb.restore(); }
});

async function pem() {
    const { privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
    const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey));
    return `-----BEGIN PRIVATE KEY-----\n${Buffer.from(der).toString('base64')}\n-----END PRIVATE KEY-----\n`;
}
