const CACHE_NAME = 'salut-band-player-shell-v5';
const CACHE_PREFIX = 'salut-band-player-shell-';
const SHELL_PATHS = [
  './index.html',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];
const SCOPE = self.registration.scope;
const START_URL = new URL('./', SCOPE).href;
const INDEX_URL = new URL('./index.html', SCOPE).href;
const START_PATH = new URL(START_URL).pathname;
const INDEX_PATH = new URL(INDEX_URL).pathname;

async function clean(response) {
  if (!response.redirected) return response;
  const headers = new Headers(response.headers);
  ['content-encoding', 'content-length', 'transfer-encoding', 'content-range'].forEach(name => headers.delete(name));
  return new Response(await response.clone().blob(), {
    status: 200,
    statusText: 'OK',
    headers
  });
}

async function fetchForCache(url) {
  try {
    const response = await fetch(url, { cache: 'reload' });
    return response.ok ? await clean(response) : null;
  } catch (error) {
    console.warn('Не удалось загрузить файл для офлайн-кэша:', url, error);
    return null;
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const [startResponse, indexResponse] = await Promise.all([
      fetchForCache(START_URL),
      fetchForCache(INDEX_URL)
    ]);

    if (startResponse) await cache.put(START_URL, startResponse.clone());
    if (indexResponse) await cache.put(INDEX_URL, indexResponse.clone());
    if (!startResponse && indexResponse) await cache.put(START_URL, indexResponse.clone());
    if (!indexResponse && startResponse) await cache.put(INDEX_URL, startResponse.clone());
    if (!startResponse && !indexResponse) {
      throw new Error('Не удалось сохранить стартовую страницу для офлайн-запуска');
    }

    await Promise.all(SHELL_PATHS
      .filter(path => path !== './index.html')
      .map(async path => {
        const url = new URL(path, SCOPE).href;
        const response = await fetchForCache(url);
        if (response) {
          try { await cache.put(url, response); }
          catch (error) { console.warn('Не удалось сохранить файл в офлайн-кэш:', url, error); }
        }
      }));

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function navigationFallback(cache, request) {
  return await cache.match(request) || await cache.match(START_URL) || await cache.match(INDEX_URL) || Response.error();
}

function makeRangeResponse(request, cached) {
  const range = request.headers.get('range');
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range || '');
  if (!match || cached.status !== 200) return null;

  return cached.arrayBuffer().then(buffer => {
    const size = buffer.byteLength;
    let start = match[1] ? Number(match[1]) : null;
    let end = match[2] ? Number(match[2]) : null;

    if (start === null && end === null) return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' }
    });
    if (start === null) {
      const suffixLength = end;
      if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' }
      });
      start = Math.max(0, size - suffixLength);
      end = size - 1;
    } else {
      if (!Number.isSafeInteger(start) || start >= size || start < 0) return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' }
      });
      if (end === null) end = size - 1;
      if (!Number.isSafeInteger(end) || end < start) return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' }
      });
      end = Math.min(end, size - 1);
    }

    const headers = new Headers(cached.headers);
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(end - start + 1));
    headers.set('Accept-Ranges', 'bytes');
    return new Response(buffer.slice(start, end + 1), { status: 206, statusText: 'Partial Content', headers });
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (response.ok && (url.pathname === START_PATH || url.pathname === INDEX_PATH)) {
          const cachedCopy = await clean(response.clone());
          await cache.put(START_URL, cachedCopy.clone());
          await cache.put(INDEX_URL, cachedCopy.clone());
        }
        if (response.ok) return response;
      } catch (error) {
        // При сетевой ошибке переходим к сохранённой оболочке приложения.
      }
      return navigationFallback(cache, request);
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    const range = request.headers.has('range');

    if (range && cached) {
      const partial = await makeRangeResponse(request, cached);
      if (partial) return partial;
      return fetch(request);
    }
    if (cached) return cached;

    try {
      if (range) {
        const headers = new Headers(request.headers);
        headers.delete('range');
        const fullRequest = new Request(request, { headers });
        const response = await fetch(fullRequest);
        if (response.ok) {
          const fullCopy = await clean(response.clone());
          try { await cache.put(request.url, fullCopy.clone()); }
          catch (error) { console.warn('Не удалось сохранить ресурс для офлайн-доступа:', request.url, error); }
          const partial = await makeRangeResponse(request, fullCopy);
          if (partial) return partial;
        }
        return response;
      }

      const response = await fetch(request);
      if (response.ok) {
        try { await cache.put(request, await clean(response.clone())); }
        catch (error) { console.warn('Не удалось сохранить ресурс для офлайн-доступа:', request.url, error); }
      }
      return response;
    } catch (error) {
      return Response.error();
    }
  })());
});
