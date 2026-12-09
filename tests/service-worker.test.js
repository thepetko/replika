import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');

function worker({ response, offline = false, cached, page, quota = false } = {}) {
  const handlers = {};
  const writes = [];
  const deleted = [];
  const cache = {
    match: async request => request === './index.html' ? page : cached,
    put: async (request, value) => {
      if (quota) throw new Error('QuotaExceededError');
      writes.push(value);
    }
  };
  const context = {
    self: { addEventListener: (name, handler) => { handlers[name] = handler; },
      location: { origin: 'https://example.test' }, clients: { claim() {} } },
    caches: { open: async () => cache, keys: async () => ['other-app', 'replika-shell-v1'],
      delete: async key => { deleted.push(key); } },
    fetch: async () => { if (offline) throw new Error('Offline'); return response; },
    Response, URL
  };
  runInNewContext(source, context);
  return { context, handlers, writes, deleted };
}

test('chyba servera neprepíše funkčnú offline kópiu', async () => {
  const cached = new Response('working');
  const { context, writes } = worker({ response: new Response('error', { status: 503 }), cached });
  assert.equal(await context.networkFirst({ mode: 'navigate' }), cached);
  assert.equal(writes.length, 0);
});

test('offline navigácia použije shell, chýbajúci modul nikdy nedostane HTML', async () => {
  const page = new Response('<html>shell</html>');
  const { context } = worker({ offline: true, page });
  assert.equal(await context.networkFirst({ mode: 'navigate' }), page);
  assert.equal((await context.networkFirst({ mode: 'cors' })).type, 'error');
});

test('plná cache nezahodí úspešnú sieťovú odpoveď', async () => {
  const response = new Response('module');
  const { context } = worker({ response, quota: true });
  assert.equal(await context.networkFirst({ mode: 'cors' }), response);
});

test('aktivácia nevymaže cache inej aplikácie na spoločnej doméne', async () => {
  const { handlers, deleted } = worker();
  await new Promise(resolve => handlers.activate({ waitUntil: promise => promise.then(resolve) }));
  assert.deepEqual(deleted, ['replika-shell-v1']);
});
