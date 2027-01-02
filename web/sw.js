// Keeps the app's own files so the installed phone app opens without internet.
// Always asks the network first, so a new version arrives as soon as the phone is online;
// the saved copy is used only when there is no connection. Google Sheet sync is never touched.
const CACHE = "adaptive-pomodoro-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request, { cache: "no-cache" })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => (await caches.match(request))
        || (request.mode === "navigate" ? await caches.match("./") : undefined)
        || Response.error()),
  );
});
