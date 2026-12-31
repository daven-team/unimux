// A worker that outlives its page: what it asks for is asked by nobody else.
const quietly = (work) => { try { Promise.resolve(work()).catch(() => {}); } catch { /* the next one */ } };
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('message', ({ data }) => {
  if (String(data).startsWith('/')) {
    quietly(() => fetch(data, { method: 'POST', body: 'service' }));
    return;
  }
  const port = data.split(':')[1];
  quietly(() => fetch(`http://${data}/service-fetch`, { mode: 'no-cors' }));
  quietly(() => fetch(`http://rebind.test:${port}/service-rebind`, { mode: 'no-cors' }));
  quietly(() => { new WebSocket(`ws://127.0.0.1:${port}/service-socket`); });
});
self.addEventListener('fetch', () => {});
