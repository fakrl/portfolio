// Service worker for fakrul.dev PWA
// - Navigation (HTML): network-first so Netlify updates appear immediately, fallback to cache then /offline.html
// - Same-origin static assets: stale-while-revalidate for fast repeat loads + fresh background updates
// - Cross-origin / non-GET / admin / netlify functions: bypassed straight to network

const CACHE_NAME = 'fakrul-pwa-v1';

const PRECACHE_URLS = [
    '/',
    '/offline.html',
    '/manifest.webmanifest',
    '/style.css',
    '/components.css',
    '/animations.css',
    '/forms.css',
    '/pages.css',
    '/script.js',
    '/i18n.js',
    '/ui-dialog.js',
    '/image/favicon.webp',
    '/image/icon-192.png',
    '/image/icon-512.png',
];

const BYPASS_PREFIXES = ['/admin/', '/.netlify/', '/tracker/'];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => Promise.allSettled(PRECACHE_URLS.map((url) => cache.add(url))))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (BYPASS_PREFIXES.some((p) => url.pathname.startsWith(p))) return;

    // HTML navigations: network-first so deploys show up immediately
    if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
                    }
                    return res;
                })
                .catch(async () => {
                    const cached = await caches.match(req);
                    return cached || caches.match('/offline.html');
                })
        );
        return;
    }

    // Same-origin static assets: stale-while-revalidate
    event.respondWith(
        caches.match(req).then((cached) => {
            const networkFetch = fetch(req)
                .then((res) => {
                    if (res && res.ok && res.type === 'basic') {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
                    }
                    return res;
                })
                .catch(() => cached);

            return cached || networkFetch;
        })
    );
});
