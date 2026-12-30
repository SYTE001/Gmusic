// Retire the old PWA shell without touching IndexedDB or user files.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("local-music-shell-"))
      .map((name) => caches.delete(name)));
    await self.registration.unregister();
  })());
});
