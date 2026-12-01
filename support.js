// ==========================================
// SUPPORT.JS — leaderboard + realtime thank-you animation
// Used by /support/ and the home-page teaser.
// Reads only: Firebase RTDB /support/* (written by the Cloudflare Worker, never by the browser).
// Markup hooks: [data-support-board], [data-support-demo], [data-support-total]
// ==========================================
(function () {
    'use strict';

    const DB = 'https://fakrul-feeeb-default-rtdb.asia-southeast1.firebasedatabase.app/support';
    const SHOWN_KEY = 'support_shown';
    const MIN_GAP = 6000;           // at most one animation per 6 s
    const SHOW_MS = 4200;
    const FRESH_MS = 90 * 1000;     // a donor returning right after paying still sees theirs

    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const lang = () => (localStorage.getItem('lang') === 'id' ? 'id' : 'en');
    const T = {
        thanks: { en: 'Thanks, {n}!', id: 'Makasih, {n}!' },
        anon: { en: 'Someone kind', id: 'Orang baik' },
        gave: { en: 'just supported with {a}', id: 'baru aja support {a}' },
        empty: { en: 'No supporters yet. Be the first one.', id: 'Belum ada supporter. Jadi yang pertama.' },
        fail: { en: 'Leaderboard is offline right now.', id: 'Leaderboard lagi offline.' },
        close: { en: 'Close', id: 'Tutup' },
        demoName: { en: 'Recruiter', id: 'Rekruter' },
        demoMsg: { en: 'This is only a preview. Nothing was paid.', id: 'Ini cuma preview. Nggak ada yang bayar.' }
    };
    const tr = (k, v) => {
        let s = T[k][lang()];
        if (v) for (const x in v) s = s.replace('{' + x + '}', v[x]);
        return s;
    };
    const rupiah = n => 'Rp ' + Number(n || 0).toLocaleString('id-ID');
    const shown = (() => { try { return JSON.parse(localStorage.getItem(SHOWN_KEY) || '[]'); } catch (e) { return []; } })();
    const remember = id => {
        shown.push(id);
        try { localStorage.setItem(SHOWN_KEY, JSON.stringify(shown.slice(-30))); } catch (e) { /* ignore */ }
    };

    // ── Leaderboard ─────────────────────────────
    function renderBoard(data) {
        const boxes = document.querySelectorAll('[data-support-board]');
        if (!boxes.length) return;
        const rows = Object.values(data || {})
            .filter(r => r && typeof r.total === 'number')
            .sort((a, b) => b.total - a.total || (b.last || 0) - (a.last || 0));
        const limit = n => rows.slice(0, n);
        boxes.forEach(box => {
            const max = Number(box.dataset.supportBoard) || 10;
            box.textContent = '';
            if (!rows.length) {
                const p = document.createElement('p');
                p.className = 'sp-empty';
                p.textContent = tr('empty');
                box.appendChild(p);
                return;
            }
            const medals = ['🥇', '🥈', '🥉'];
            limit(max).forEach((r, i) => {
                const li = document.createElement('div');
                li.className = 'sp-row' + (i < 3 ? ' sp-row--top' : '');
                const rank = document.createElement('span');
                rank.className = 'sp-rank';
                rank.textContent = medals[i] || String(i + 1);
                const name = document.createElement('span');
                name.className = 'sp-name';
                name.textContent = r.name || tr('anon');
                const amt = document.createElement('span');
                amt.className = 'sp-amt';
                amt.textContent = rupiah(r.total);
                li.append(rank, name, amt);
                box.appendChild(li);
            });
        });
        const sum = rows.reduce((s, r) => s + r.total, 0);
        document.querySelectorAll('[data-support-total]').forEach(el => {
            el.textContent = rows.length ? rupiah(sum) : '';
            el.hidden = !rows.length;
        });
    }

    function loadBoard() {
        return fetch(DB + '/leaderboard.json')
            .then(r => r.json())
            .then(renderBoard)
            .catch(() => {
                document.querySelectorAll('[data-support-board]').forEach(box => {
                    box.textContent = '';
                    const p = document.createElement('p');
                    p.className = 'sp-empty';
                    p.textContent = tr('fail');
                    box.appendChild(p);
                });
            });
    }

    // ── Thank-you animation ─────────────────────
    const STICKERS = [
        ['🙏', 'makasih!'], ['🎉', 'W donor'], ['🤩', 'no way'], ['😭', 'terharu'],
        ['🫶', 'love u'], ['🔥', 'sheesh'], ['💸', 'sultan'], ['🥹', 'huhu'],
        ['🕺', 'let’s go'], ['🐐', 'GOAT'], ['😎', 'mantap'], ['🚀', 'to the moon']
    ];
    let overlay = null, hideTimer = 0, lastAt = 0;
    const queue = [];
    let playing = false;

    function build() {
        overlay = document.createElement('div');
        overlay.className = 'sp-overlay';
        overlay.setAttribute('role', 'status');
        overlay.setAttribute('aria-live', 'polite');
        overlay.hidden = true;
        document.body.appendChild(overlay);
    }

    function stop() {
        clearTimeout(hideTimer);
        if (!overlay) return;
        overlay.classList.remove('is-on');
        setTimeout(() => { overlay.hidden = true; overlay.textContent = ''; playing = false; next(); }, 300);
    }

    function play(ev) {
        if (!overlay) build();
        playing = true;
        lastAt = Date.now();
        overlay.textContent = '';

        const card = document.createElement('div');
        card.className = 'sp-card';
        const h = document.createElement('strong');
        h.className = 'sp-card__title';
        h.textContent = tr('thanks', { n: ev.name || tr('anon') });
        const sub = document.createElement('span');
        sub.className = 'sp-card__sub';
        sub.textContent = tr('gave', { a: rupiah(ev.amount) });
        card.append(h, sub);
        if (ev.message) {
            const m = document.createElement('q');
            m.className = 'sp-card__msg';
            m.textContent = ev.message;
            card.appendChild(m);
        }
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'sp-card__close';
        x.setAttribute('aria-label', tr('close'));
        x.textContent = '×';
        x.addEventListener('click', stop);
        card.appendChild(x);
        overlay.appendChild(card);

        overlay.hidden = false;
        requestAnimationFrame(() => overlay.classList.add('is-on'));

        if (!reduce) {
            const W = window.innerWidth, H = window.innerHeight;
            const n = W < 560 ? 9 : 14;
            for (let i = 0; i < n; i++) {
                const [emo, cap] = STICKERS[Math.floor(Math.random() * STICKERS.length)];
                const s = document.createElement('div');
                s.className = 'sp-sticker';
                const e = document.createElement('span');
                e.textContent = emo;
                const c = document.createElement('small');
                c.textContent = cap;
                s.append(e, c);
                const left = Math.random() * (W - 90);
                s.style.left = left + 'px';
                overlay.appendChild(s);
                const rot = (Math.random() - 0.5) * 50;
                s.animate([
                    { transform: 'translateY(-120px) rotate(' + (rot - 20) + 'deg) scale(.6)', opacity: 0 },
                    { transform: 'translateY(' + H * 0.45 + 'px) rotate(' + rot + 'deg) scale(1.08)', opacity: 1, offset: 0.55 },
                    { transform: 'translateY(' + (H * 0.55) + 'px) rotate(' + (rot + 8) + 'deg) scale(1)', opacity: 1, offset: 0.7 },
                    { transform: 'translateY(' + (H + 80) + 'px) rotate(' + (rot + 30) + 'deg) scale(.9)', opacity: 0 }
                ], { duration: SHOW_MS - 400, delay: Math.random() * 900, easing: 'cubic-bezier(.3,.7,.4,1)', fill: 'both' });
            }
        }
        hideTimer = setTimeout(stop, SHOW_MS + 900);
    }

    function next() {
        if (playing || !queue.length) return;
        const wait = Math.max(0, MIN_GAP - (Date.now() - lastAt));
        if (wait > 0) { setTimeout(next, wait); return; }
        play(queue.shift());
    }

    function enqueue(ev) {
        if (queue.length >= 3) return;      // never pile up
        queue.push(ev);
        next();
    }

    // ── Realtime ────────────────────────────────
    function clean(e) {
        if (!e || typeof e !== 'object' || !e.id) return null;
        return {
            id: String(e.id),
            name: typeof e.name === 'string' ? e.name.slice(0, 40) : '',
            amount: Number(e.amount) || 0,
            message: typeof e.message === 'string' ? e.message.slice(0, 200) : '',
            ts: Number(e.ts) || 0
        };
    }

    function onLatest(raw, state) {
        const ev = clean(raw);
        if (!ev) return;
        if (state.first) {
            state.first = false;
            state.baseline = ev.id;
            if (Date.now() - ev.ts > FRESH_MS || shown.includes(ev.id)) return;
        } else if (ev.id === state.baseline || shown.includes(ev.id)) {
            return;
        }
        state.baseline = ev.id;
        remember(ev.id);
        loadBoard();
        enqueue(ev);
    }

    function listen() {
        const state = { first: true, baseline: null };
        if (!('EventSource' in window)) {
            const poll = () => fetch(DB + '/latest.json').then(r => r.json()).then(d => onLatest(d, state)).catch(() => {});
            poll(); setInterval(poll, 20000);
            return;
        }
        const es = new EventSource(DB + '/latest.json');
        const handle = m => {
            try {
                const p = JSON.parse(m.data);
                if (p && p.data !== undefined && p.path === '/') onLatest(p.data, state);
            } catch (e) { /* ignore */ }
        };
        es.addEventListener('put', handle);
        es.addEventListener('patch', () => {
            fetch(DB + '/latest.json').then(r => r.json()).then(d => onLatest(d, state)).catch(() => {});
        });
        document.addEventListener('visibilitychange', () => {
            // closed streams are re-opened by the browser; nothing to do, but refresh the board on return
            if (!document.hidden) loadBoard();
        });
    }

    // ── Demo ────────────────────────────────────
    document.addEventListener('click', e => {
        const b = e.target.closest('[data-support-demo]');
        if (!b) return;
        queue.length = 0;
        enqueue({ id: 'demo', name: tr('demoName'), amount: 25000, message: tr('demoMsg') });
    });

    function start() {
        loadBoard();
        listen();
    }
    if ('requestIdleCallback' in window) requestIdleCallback(start, { timeout: 2500 });
    else setTimeout(start, 800);
})();
