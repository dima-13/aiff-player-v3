const CACHE_NAME = 'salut-band-player-shell-v3';
const SHELL_PATHS = [
  './index.html',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];
const SHELL_FILES = SHELL_PATHS.map(path => new URL(path, self.registration.scope).href);
const INDEX_URL = new URL('./index.html', self.registration.scope).href;
const START_URL = new URL('./', self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // index.html — единственный обязательный файл для офлайн-запуска.
      // Если какой-либо необязательный файл отсутствует (например, иконка
      // ещё не загружена в репозиторий), Service Worker всё равно установится.
      await cache.add(INDEX_URL);
      // PWA запускается с корневого адреса, поэтому сохраняем и его точный URL.
      const indexResponse = await cache.match(INDEX_URL);
      if (indexResponse) await cache.put(START_URL, indexResponse.clone());
      await Promise.all(SHELL_FILES
        .filter(url => url !== INDEX_URL)
        .map(async url => {
          try {
            const response = await fetch(url);
            if (response.ok) await cache.put(url, response);
          } catch (error) {
            console.warn('Не удалось добавить файл в офлайн-кэш:', url, error);
          }
        }));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith('salut-band-player-shell-') && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  const isNavigation = request.mode === 'navigate';
  const isShellAsset = SHELL_FILES.some(path => new URL(path).pathname === url.pathname);
  if (!isNavigation && !isShellAsset) return;

  if (isNavigation) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (response.ok) {
          await cache.put(INDEX_URL, response.clone());
          return response;
        }
        // Если сервер недоступен или вернул ошибку, используем ранее
        // закэшированную оболочку PWA, а не показываем сетевую страницу ошибки.
        const cached = await cache.match(request) || await cache.match(START_URL) || await cache.match(INDEX_URL);
        if (cached) return cached;
        return response;
      } catch {
        const cached = await cache.match(request) || await cache.match(START_URL) || await cache.match(INDEX_URL);
        return cached || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
