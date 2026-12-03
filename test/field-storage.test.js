const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '../public/field/storage.js'), 'utf8');

function phone({uploadTimeout = 60000} = {}) {
  const device = new Map();
  const records = new Map();
  const db = {
    transaction(name) {
      const rows = name === 'device' ? device : records;
      const apply = callback => {
        const request = {};
        queueMicrotask(() => {
          request.result = structuredClone(callback());
          tx.oncomplete();
        });
        return request;
      };
      const tx = {
        objectStore: () => ({
          get: key => apply(() => rows.get(JSON.stringify(key))),
          put: (value, key) => apply(() => rows.set(JSON.stringify(key ?? [value.owner, value.entry]), structuredClone(value))),
          index: () => ({ getAll: owner => apply(() => [...rows.values()].filter(entry => entry.owner === owner)) }),
        }),
      };
      return tx;
    },
  };
  const indexedDB = {
    open() {
      const request = { result:db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  return fetch => {
    const timer = (callback, ms) => setTimeout(callback,ms === 60000 ? uploadTimeout : ms);
    const context = { indexedDB, fetch, AbortController, Uint8Array, setTimeout:timer, clearTimeout };
    vm.runInNewContext(source,context);
    return context.fieldStore;
  };
}

const session = () => Response.json({owner:'1',csrf:'test'});
const accepted = () => Response.json({state:'accepted'});
const chunkSaved = () => new Response(null,{status:204});
function photoFile(size) {
  const bytes = new Uint8Array(size).fill(123);
  bytes.set([255,216]);
  bytes.set([255,217],size - 2);
  return bytes.buffer;
}
function visit(id, photo) {
  return {
    owner:'1',entry:id,revision:`revision-${id}`,status:'queued',savedAt:Number(id),
    fields:{date:'2026-12-03',type:'visit'},
    photos:[{id:`photo-${id}`,alt:'Fixture photo',identifiable:false,confirmed:true,people:[],...photo}],
  };
}

test('ten photo entries saved offline sync after the app reopens without duplicate requests', async () => {
  const open = phone();
  const offline = open(() => assert.fail('Sync requests made offline should only update local storage.'));
  await offline.setDevice('owner','1');
  for (let i = 1; i <= 10; i++) await offline.save(visit(String(i),{bytes:photoFile(135000)}));
  assert.equal(await offline.requestSync('1'),10);

  const staged = new Map();
  const received = new Set();
  const online = open((url,{body} = {}) => {
    if (url.endsWith('/session')) return session();
    if (url.includes('/photos/')) {
      const [,id,part] = url.match(/\/photos\/([^/]+)\/(\d+)$/);
      assert.ok(body instanceof ArrayBuffer);
      const prior = staged.get(id) || [];
      assert.equal(Number(part),prior.length);
      prior.push(body.byteLength);
      staged.set(id,prior);
      return chunkSaved();
    }
    const entry = JSON.parse(body);
    assert.equal(received.has(entry.entry),false);
    assert.deepEqual(staged.get(entry.photos[0].id),[65536,65536,3928]);
    assert.equal(entry.photos[0].parts,3);
    assert.equal(entry.photos[0].confirmed,true);
    received.add(entry.entry);
    return accepted();
  });
  assert.equal(await online.sync(),true);
  assert.equal(await online.sync(),undefined);
  assert.equal(received.size,10);
  assert.ok((await online.entries('1')).every(entry => entry.status === 'synced'));
});

test('interrupted later chunks resume from each saved checkpoint', async () => {
  const open = phone({uploadTimeout:20});
  const attempts = [];
  const bytes = photoFile(150000);
  const interrupted = new Set();
  const fetch = (url,{body,signal} = {}) => {
    if (url.endsWith('/session')) return session();
    if (url.endsWith('/entries')) return accepted();
    const part = Number(url.split('/').at(-1));
    attempts.push(part);
    assert.deepEqual(body,bytes.slice(part * 65536,(part + 1) * 65536));
    if (part > 0 && !interrupted.has(part)) {
      interrupted.add(part);
      return new Promise((_,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
    }
    return chunkSaved();
  };
  // Older saved entries held a Blob, including entries with an empty MIME type.
  const first = open(fetch);
  await first.setDevice('owner','1');
  await first.save(visit('1',{blob:new Blob([bytes])}));
  await first.requestSync('1');
  await assert.rejects(first.sync(),{status:503,message:/photo part 2 timed out after 60 seconds/});
  const queued = await first.read('1','1');
  assert.equal(queued.photos[0].next,1);
  assert.equal(queued.photos[0].blob,undefined);
  assert.deepEqual(queued.photos[0].bytes,bytes);
  const reopened = open(fetch);
  await assert.rejects(reopened.sync(),{status:503,message:/photo part 3 timed out after 60 seconds/});
  assert.equal((await reopened.read('1','1')).photos[0].next,2);
  assert.equal(await reopened.sync(),true);
  assert.deepEqual(attempts,[0,1,1,2,2]);
  assert.equal((await reopened.read('1','1')).status,'synced');
});

test('a size rejection leaves the affected entry editable and sends later entries', async () => {
  const open = phone();
  const rejected = [];
  const store = open((url,{body} = {}) => {
    if (url.endsWith('/session')) return session();
    if (url.endsWith('/entries')) {
      assert.equal(JSON.parse(body).entry,'2');
      return accepted();
    }
    if (url.includes('/photo-1/')) {
      rejected.push(url);
      return Response.json({error:'This submission is too large.'},{status:413});
    }
    return chunkSaved();
  });
  await store.setDevice('owner','1');
  await store.save(visit('1',{bytes:photoFile(140000)}));
  await store.save(visit('2',{bytes:photoFile(140000)}));
  await store.requestSync('1');
  assert.equal(await store.sync(),true);
  assert.equal(await store.sync(),undefined);
  const blocked = await store.read('1','1');
  assert.equal(blocked.status,'blocked');
  assert.match(blocked.error,/Photo upload part 1 failed/);
  assert.equal(blocked.photos[0].bytes.byteLength,140000);
  assert.equal((await store.read('1','2')).status,'synced');
  assert.equal(rejected.length,1);
});

test('a corrupt saved photo gets a format error and stays available for repair', async () => {
  const open = phone();
  const store = open(url => {
    assert.ok(url.endsWith('/session'));
    return session();
  });
  await store.setDevice('owner','1');
  await store.save(visit('1',{bytes:new ArrayBuffer(10)}));
  await store.requestSync('1');
  assert.equal(await store.sync(),true);
  const blocked = await store.read('1','1');
  assert.equal(blocked.status,'blocked');
  assert.match(blocked.error,/could not be read as a JPEG/);
  assert.equal(blocked.photos[0].bytes.byteLength,10);
});
