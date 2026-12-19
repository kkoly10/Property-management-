// Crecy push notifications. This worker only shows notifications and opens their links: it has no fetch
// handler and caches nothing, so it never changes how a page loads.
// Residents' sites carry the Living mark; every other site carries the Crecy OS mark.
const ICON = "/api/brand/icon?size=192&surface=" + (/(^|\.)crecyliving\.com$/.test(self.location.hostname) ? "living" : "os");

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = {};
  }
  const title = typeof message.title === "string" && message.title ? message.title : "Crecy";
  const url = typeof message.url === "string" && /^https?:\/\//.test(message.url) ? message.url : self.location.origin + "/";
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof message.body === "string" ? message.body : "",
    tag: typeof message.tag === "string" ? message.tag : undefined,
    icon: ICON,
    badge: ICON,
    data: { url },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url ? event.notification.data.url : self.location.origin + "/";
  event.waitUntil((async () => {
    const target = new URL(url, self.location.origin);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // A window already open on this site is reused, so a tap does not stack copies of the app.
    for (const client of windows) {
      if (new URL(client.url).origin === target.origin && "focus" in client) {
        await client.focus();
        if ("navigate" in client) return client.navigate(target.href);
        return undefined;
      }
    }
    return self.clients.openWindow(target.href);
  })());
});
