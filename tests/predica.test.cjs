const { test } = require('node:test');
const assert = require('node:assert/strict');
const worker = import('../worker/index.js');

const ID = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

async function setup(files = {}) {
  const { default: app, PanelGate } = await worker;
  const bucket = new Map(Object.entries(files));
  const store = new Map();
  const env = {
    PANEL_PIN: '2468',
    VIDEOS: {
      async get(key) { return bucket.has(key) ? { body: bucket.get(key), json: async () => JSON.parse(bucket.get(key)) } : null; },
      async put(key, value) { bucket.set(key, value); },
      async delete(keys) { [].concat(keys).forEach((key) => bucket.delete(key)); },
      async list({ prefix }) { return { objects: [...bucket.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }; }
    }
  };
  const storage = {
    async get(key) { return store.get(key); },
    async put(key, value) { typeof key === 'object' ? Object.entries(key).forEach(([k, v]) => store.set(k, v)) : store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list() { return new Map(store); }
  };
  const gate = new PanelGate({ storage, blockConcurrencyWhile: (fn) => fn() }, env);
  env.PANEL = { idFromName: (name) => name, get: () => ({ fetch: (url, init) => gate.fetch(new Request(url, init)) }) };
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const response = await app.fetch(new Request('https://example.org/api/' + path, {
      method, body: body && !(body instanceof Uint8Array) ? JSON.stringify(body) : body, headers: { Cookie: cookie, 'CF-Connecting-IP': '1.1.1.1', ...headers }
    }), env);
    const set = response.headers.get('Set-Cookie');
    if (set) cookie = set.split(';')[0];
    return response;
  };
  return { call, bucket, env };
}

test('a sermon is published, served and replaced without touching the videos', async () => {
  const { call, bucket } = await setup({ 'intro.mp4': 'video', 'predicador.mp4': 'video' });
  assert.equal((await call('POST', 'panel/entrar', { pin: '2468' })).status, 200);
  assert.equal((await call('PUT', `panel/pagina?id=${ID}&n=1`, JPG)).status, 200);
  assert.equal((await call('POST', 'panel/publicar', { id: ID, titulo: 'Fe', paginas: [[10, 20], [10, 20]] })).status, 409);
  assert.equal((await (await call('GET', 'predica')).json()).predica, null);
  await call('PUT', `panel/pagina?id=${ID}&n=2`, JPG);
  assert.equal((await call('POST', 'panel/publicar', { id: ID, titulo: 'Fe', paginas: [[10, 20], [10, 20]] })).status, 200);
  assert.equal((await (await call('GET', 'predica')).json()).predica.titulo, 'Fe');
  assert.equal((await call('GET', `predica/${ID}/2.jpg`)).headers.get('Content-Type'), 'image/jpeg');

  await call('PUT', `panel/pagina?id=${OTHER}&n=1`, JPG);
  await call('POST', 'panel/publicar', { id: OTHER, titulo: '', paginas: [[10, 20]] });
  assert.equal((await call('GET', `predica/${ID}/1.jpg`)).status, 404);
  assert.equal((await call('GET', `predica/${OTHER}/1.jpg`)).status, 200);

  assert.equal((await call('DELETE', 'panel/predica')).status, 200);
  assert.deepEqual([...bucket.keys()], ['intro.mp4', 'predicador.mp4']);
});

test('nothing can be changed without the PIN', async () => {
  const { call, bucket, env } = await setup();
  for (const [method, path, body] of [['PUT', `panel/pagina?id=${ID}&n=1`, JPG], ['POST', 'panel/publicar', {}], ['DELETE', 'panel/predica'], ['GET', 'panel/sesion']]) {
    assert.equal((await call(method, path, body)).status, 401);
  }
  assert.equal((await call('POST', 'panel/entrar', { pin: '2468' }, { Origin: 'https://other.org' })).status, 403);
  assert.equal(bucket.size, 0);
  delete env.PANEL_PIN;
  assert.equal((await call('POST', 'panel/entrar', { pin: '2468' })).status, 503);
});

test('five wrong PINs lock that network, but open sessions keep working', async () => {
  const { call } = await setup();
  await call('POST', 'panel/entrar', { pin: '2468' });
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', 'panel/entrar', { pin: '0000' })).status, 401);
  assert.equal((await call('POST', 'panel/entrar', { pin: '2468' })).status, 429);
  assert.equal((await call('GET', 'panel/sesion')).status, 200);
  assert.equal((await call('POST', 'panel/entrar', { pin: '2468' }, { 'CF-Connecting-IP': '2.2.2.2' })).status, 200);
});

test('guessing from many networks is also locked', async () => {
  const { call } = await setup();
  for (let i = 0; i < 30; i++) await call('POST', 'panel/entrar', { pin: '0000' }, { 'CF-Connecting-IP': '3.3.3.' + i });
  assert.equal((await call('POST', 'panel/entrar', { pin: '2468' }, { 'CF-Connecting-IP': '9.9.9.9' })).status, 429);
});

test('changing the PIN closes old sessions and bad pages are rejected', async () => {
  const { call, env } = await setup();
  await call('POST', 'panel/entrar', { pin: '2468' });
  assert.equal((await call('PUT', `panel/pagina?id=${ID}&n=1`, new Uint8Array([1, 2, 3]))).status, 415);
  assert.equal((await call('PUT', 'panel/pagina?id=../intro&n=1', JPG)).status, 400);
  env.PANEL_PIN = '1357';
  assert.equal((await call('GET', 'panel/sesion')).status, 401);
});
