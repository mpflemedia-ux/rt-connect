/* RT Connect service worker */
const CACHE_VERSION = "21";
const CACHE_NAME = "rt-connect-v" + CACHE_VERSION;

const PRECACHE = [
  "./",
  "./index.html",
  "./offline.html",
  "./styles.css?v=21",
  "./config.js?v=21",
  "./i18n.js?v=21",
  "./app.js?v=21",
  "./assets/ajk/mohd-jeffry.webp?v=21",
  "./assets/ajk/mohd-jeffry-full.webp?v=21",
  "./assets/ajk/harus-wahid.webp?v=21",
  "./assets/ajk/luqman.webp?v=21",
  "./assets/ajk/nurul-fareesha.webp?v=21",
  "./assets/ajk/noorazline.webp?v=21",
  "./assets/ajk/muhammad-azri.webp?v=21",
  "./assets/ajk/syarif-azizi.webp?v=21",
  "./assets/ajk/hj-sohaymi.webp?v=21",
  "./assets/ajk/haziq.webp?v=21",
  "./assets/ajk/mohd-rafiq.webp?v=21",
  "./assets/ajk/kamil.webp?v=21",
  "./assets/ajk/zakwan.webp?v=21",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/logo-rt.png",
  "./icons/logo-rt-lockup.png",
  "./vendor/qrcode.js?v=21",
  "./icons/icon-512.png",
  "./icons/icon-maskable-192.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png"
];
// Note: Google Fonts are cached at runtime when fetched.

const BYPASS_HOSTS = [
  "supabase.co",
  "supabase.in",
  "whatsapp.com",
  "whatsapp.net",
  "wa.me",
  "maps.google.com"
];

function shouldBypass(url) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return true;
  const host = url.hostname.toLowerCase();
  if (BYPASS_HOSTS.some((h) => host === h || host.endsWith("." + h))) return true;
  const path = url.pathname.toLowerCase();
  if (path.includes("/rest/v1") || path.includes("/storage/v1") ||
      path.includes("/auth/v1") || path.includes("/realtime/v1")) return true;
  return false;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (shouldBypass(url)) return;

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          return res;
        })
        .catch(() => caches.match(event.request).then((m) => m || caches.match("./offline.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((res) => {
        if (res && res.status === 200 && url.origin === self.location.origin) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return res;
      });
    })
  );
});

self.addEventListener("push", (event) => {
  let data = { title: "RT Connect", body: "Ada kemas kini baharu daripada KRT anda.", url: "./" };
  try { if (event.data) data = Object.assign(data, event.data.json()); }
  catch (e) { try { data.body = event.data.text(); } catch (e2) {} }
  event.waitUntil(
    self.registration.showNotification(data.title || "RT Connect", {
      body: data.body || "",
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-192.png",
      data: { url: data.url || "./" }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "./";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ("focus" in c) { c.navigate(target).catch(() => {}); return c.focus(); }
      }
      return self.clients.openWindow(target);
    })
  );
});
