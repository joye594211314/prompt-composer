// 離線外殼：同源的頁面與程式「先走網路、失敗用快取」（更新會立即生效）。
// 路徑相對這個 service worker 的位置，支援 GitHub Pages 的 /prompt-composer/ 子路徑。
// api/ 與 translate（自架伺服器才有）一律不快取；跨來源請求（Google 翻譯、ComfyUI）也不攔截。
const CACHE = 'prompt-composer-v2';
const SHELL = ['./', 'index.html', 'style.css', 'tags.data.js', 'compose.js', 'note.js', 'features.js', 'web.js', 'app.js', 'tags.json',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const base = self.registration.scope; // 結尾有 /
  const api = new URL('api/', base).href;
  const tr = new URL('translate', base).href;
  if (url.href.startsWith(api) || url.href === tr || url.href.startsWith(tr + '?')) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res && res.ok) { const c = await caches.open(CACHE); c.put(req, res.clone()); }
      return res;
    } catch {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return (await caches.match('index.html')) || Response.error();
      return Response.error();
    }
  })());
});
