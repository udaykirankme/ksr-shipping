self.addEventListener('push', function (event) {
  if (event.data) {
    const data = event.data.json();
    const options = {
      body: data.body,
      icon: data.icon || '/logo.png',
      badge: data.badge || '/favicon.ico',
      vibrate: [100, 50, 100],
      data: {
        url: data.url
      }
    };
    event.waitUntil(
      self.registration.showNotification(data.title, options)
    );
  }
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var rawUrl = event.notification.data && event.notification.data.url;
  if (!rawUrl) return;

  var targetUrl = rawUrl;
  if (
    (targetUrl === '/admin' || targetUrl.startsWith('/admin/')) &&
    (self.location.hostname === 'www.ksrshipping.com' ||
      self.location.hostname === 'ksrshipping.com')
  ) {
    targetUrl =
      targetUrl === '/admin' || targetUrl === '/admin/' || targetUrl === '/admin/dashboard'
        ? 'https://admin.ksrshipping.com/'
        : 'https://admin.ksrshipping.com' + targetUrl;
  }

  event.waitUntil(clients.openWindow(targetUrl));
});
