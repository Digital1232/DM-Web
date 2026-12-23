/**
 * One Desk - PWA Service Worker
 * Provides offline shell support, asset caching, and PWABuilder / TWA compliance.
 */

const CACHE_NAME = 'onedesk-pwa-v1.1.52';

// Core shell assets to pre-cache
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './chat.html',
  './shoot.html',
  './manifest.json',
  './mobile-app.css',
  './app-realistic-ui.css',
  './dark-neon-theme.css',
  './js/mobile-app.js',
  './js/shoot-mode.js',
  './js/toasts.js',
  './js/december-snow.js',
  './img/december-santa.svg',
  './img/december-xmas-tree.svg',
  './img/app-icon-192.jpg',
  './img/Fav-Icon.png',
  './img/favicon-64.png',
  './img/onedesk-logo.png',
  './img/loading_logo.webp'
];

// Install Event - Pre-cache core shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS).catch((err) => {
        console.warn('[SW] Non-critical pre-cache error:', err);
      });
    }).then(() => self.skipWaiting())
  );
});

// Activate Event - Clean up outdated caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (name !== CACHE_NAME) {
            return caches.delete(name);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch Event - Network First with Cache Fallback for same-origin content
self.addEventListener('fetch', (event) => {
  // Only handle GET requests
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);

  // Do not intercept cross-origin requests, chrome extensions, or external APIs
  if (url.origin !== self.location.origin) {
    return;
  }

  // Always bypass SW cache for version/update checks so live deployments are detected immediately
  if (
    event.request.cache === 'no-store' ||
    url.searchParams.has('cache-bust') ||
    url.pathname.endsWith('/version.txt') ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  // Navigation (HTML): Network-First with short 4s timeout + Cache Fallback so slow networks never stall 15s.
  // Static assets (JS/CSS/images): Stale-While-Revalidate for instant loads + background refresh.
  event.respondWith(
    (async () => {
      const isNavigate = event.request.mode === 'navigate';
      if (!isNavigate) {
        const cached = (await caches.match(event.request)) || (await caches.match(event.request, { ignoreSearch: true }));
        const networkPromise = fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseClone).catch(() => {});
            });
          }
          return networkResponse;
        }).catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const netResp = await networkPromise;
        if (netResp) return netResp;
        return new Response('Network request failed and no offline cache available.', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/plain' }
        });
      }

      const timeoutMs = 4000;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const networkResponse = await fetch(event.request, controller ? { signal: controller.signal } : undefined);
        if (timeoutId) clearTimeout(timeoutId);
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone).catch(() => {});
          });
        }
        return networkResponse;
      } catch (err) {
        if (timeoutId) clearTimeout(timeoutId);
        const cachedResponse = (await caches.match(event.request)) || (await caches.match(event.request, { ignoreSearch: true }));
        if (cachedResponse) {
          return cachedResponse;
        }
        // Fallback to root index for HTML navigation requests (scope-relative for GitHub Pages & root)
        const navFallback = (await caches.match('./index.html')) || (await caches.match('./')) || (await caches.match('/index.html')) || (await caches.match('/'));
        if (navFallback) {
          return navFallback;
        }
        // Fallback error response to ensure a valid Response is always returned
        return new Response('Network request failed and no offline cache available.', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/plain' }
        });
      }
    })()
  );
});

// Message Event - Support immediate activation when user clicks "Update"
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Notification Click Event - Focus window and post routing data
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};

  const isChatPage = (c) => {
    try { return new URL(c.url).pathname.endsWith('/chat.html'); } catch (e) { return false; }
  };

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // If discussion notification:
      if (data.view === 'discussions') {
        const indexPage = clientList.find(c => {
          try { return !new URL(c.url).pathname.endsWith('/chat.html'); } catch (e) { return false; }
        }) || clientList.find(c => c.url && 'focus' in c);
        if (indexPage) {
          return indexPage.focus().then((focused) => {
            (focused || indexPage).postMessage({
              type: 'NOTIFICATION_CLICK',
              view: 'discussions',
              data: data
            });
          });
        }
        if (self.clients.openWindow) {
          const url = new URL('index.html#discussions', self.registration.scope);
          return self.clients.openWindow(url.href);
        }
      }

      // Prefer an already-open dedicated chat window, then any other One Desk window.
      const target = clientList.find(isChatPage) || clientList.find((c) => c.url && 'focus' in c);
      if (target) {
        return target.focus().then((focusedClient) => {
          (focusedClient || target).postMessage({
            type: 'NOTIFICATION_CLICK',
            chatData: data
          });
        });
      }

      // Nothing open: open the dedicated chat page straight on the conversation.
      if (self.clients.openWindow) {
        const url = new URL('chat.html', self.registration.scope);
        if (data.convId) {
          url.searchParams.set('conv', data.convId);
          if (data.type) url.searchParams.set('type', data.type);
          if (data.name) url.searchParams.set('name', data.name);
          if (data.senderEmail) url.searchParams.set('email', data.senderEmail);
          // Photos can be huge data: URIs; only pass real URLs.
          if (/^https?:\/\//.test(data.profilePicture || '') && data.profilePicture.length < 500) {
            url.searchParams.set('pic', data.profilePicture);
          }
        }
        return self.clients.openWindow(url.href);
      }
    })
  );
});

// Push Event - Handle Web Push messages if triggered
self.addEventListener('push', (event) => {
  if (!event.data) return;
  try {
    const payload = event.data.json();
    const title = payload.title || 'One Desk Alert';
    const options = {
      body: payload.body || '',
      icon: payload.icon || '/img/Fav-Icon.png',
      badge: payload.badge || '/img/Fav-Icon.png',
      tag: payload.tag || 'onedesk-notification',
      renotify: true,
      data: payload.data || {}
    };
    event.waitUntil(self.registration.showNotification(title, options));
  } catch (e) {
    const text = event.data.text();
    event.waitUntil(
      self.registration.showNotification('One Desk', {
        body: text,
        icon: '/img/Fav-Icon.png',
        badge: '/img/Fav-Icon.png'
      })
    );
  }
});
