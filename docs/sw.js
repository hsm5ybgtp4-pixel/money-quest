const scopeURL = new URL(self.registration.scope);
const prefix = "money-quest::" + encodeURIComponent(scopeURL.pathname) + "::";
const cacheName = prefix + "shell-v2";
const shell = [
  "index.html", "styles.css", "js/app.js", "js/ledger.js", "js/storage.js", "manifest.webmanifest",
  "icons/ui.svg", "icons/mark.svg", "icons/app-192.png", "icons/app-512.png", "icons/apple-touch-icon.png",
].map(path => new URL(path, scopeURL).href);
const shellURLs = new Set(shell);
const indexURL = shell[0];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(url => new Request(url, {cache: "reload"})));
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== scopeURL.origin) return;
  const isHome = request.mode === "navigate" && (url.pathname === scopeURL.pathname || url.pathname === new URL(indexURL).pathname);
  // 仅处理随应用发布的静态文件。用户导出及账本不经过缓存或网络。
  const key = isHome ? indexURL : url.origin + url.pathname;
  if (!shellURLs.has(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(key) || fetch(request);
  })());
});
