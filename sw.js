// Network-only artwork and media. Provide a small offline navigation response.
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  const current = new URL(event.request.url);
  const scope = new URL(self.registration.scope);
  if (![scope.pathname, scope.pathname + 'index.html'].includes(current.pathname)) return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Human Analytica</title><body style="color:#eee;background:#111;font:18px system-ui;padding:10vw"><h1>Human Analytica</h1><p>Reconnect to play the artwork.</p><a style="color:inherit" href="./">Try again</a></body></html>',
    {headers: {'Content-Type':'text/html; charset=utf-8'}}
  )));
});
