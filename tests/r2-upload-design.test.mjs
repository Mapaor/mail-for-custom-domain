import { test } from 'node:test';
import assert from 'node:assert/strict';

// Design counterexamples only. This model is NOT an R2 emulator/conformance test.
// Separate admission from commit to explore unresolved/ambiguous remote writes.
function storeModel() {
  const objects = new Map();
  return {
    read: key => objects.get(key),
    delete: key => objects.delete(key),
    retire: key => objects.set(key, { protocol: 'r2-fenced-v1', state: 'retired', bytes: '' }),
    admit({ key, bytes, expiresAt, now, createOnly = false }) {
      if (now >= expiresAt) throw new Error('Expired admission');
      return {
        commit() {
          // Models documented atomic conditions against committed state, NOT HEAD.
          if (createOnly && objects.has(key)) return 412;
          objects.set(key, bytes);
          return 200;
        },
      };
    },
  };
}

const capability = { key: 'reserved-private-key', expiresAt: 300 };

test('design counterexample: a random key and short expiry do not prevent overwrite after ready', () => {
  const store = storeModel();
  const upload = bytes => store.admit({ ...capability, now: 1, bytes }).commit();
  assert.equal(upload('verified bytes'), 200);
  const readySnapshot = store.read(capability.key);
  assert.equal(upload('different bytes'), 200);
  assert.notEqual(store.read(capability.key), readySnapshot);
});

test('design counterexample: HEAD-then-unconditional-PUT races cannot enforce create-only semantics', () => {
  const store = storeModel();
  assert.equal(store.read(capability.key), undefined);
  const first = store.admit({ ...capability, now: 1, bytes: 'first' });
  assert.equal(store.read(capability.key), undefined);
  const second = store.admit({ ...capability, now: 2, bytes: 'second' });
  assert.equal(first.commit(), 200);
  assert.equal(second.commit(), 200);
  assert.equal(store.read(capability.key), 'second');
});

test('design model: atomic create-only commits have one winner while its object exists, including after ready', () => {
  const store = storeModel();
  const admit = bytes => store.admit({ ...capability, now: 1, bytes, createOnly: true });
  const first = admit('verified bytes');
  const concurrent = admit('concurrent bytes');
  assert.equal(first.commit(), 200);
  const readySnapshot = store.read(capability.key);
  assert.equal(concurrent.commit(), 412);
  assert.equal(admit('replayed bytes').commit(), 412);
  assert.equal(store.read(capability.key), readySnapshot);
});

test('design counterexample: deletion reopens the key to an already admitted conditional PUT', () => {
  const store = storeModel();
  const first = store.admit({ ...capability, now: 1, bytes: 'first', createOnly: true });
  const unresolved = store.admit({ ...capability, now: 2, bytes: 'late', createOnly: true });
  assert.equal(first.commit(), 200);
  assert.equal(store.read(capability.key), 'first'); // completion verified it
  store.delete(capability.key); // account cleanup also removes its queue entry
  assert.equal(store.read(capability.key), undefined);
  assert.equal(unresolved.commit(), 200);
  assert.equal(store.read(capability.key), 'late'); // no row/cleanup work remains
});

test('design counterexample: expiry of new admissions does not itself fence an unresolved commit', () => {
  const store = storeModel();
  const unresolved = store.admit({ ...capability, now: 299, bytes: 'late', createOnly: true });
  assert.throws(() => store.admit({ ...capability, now: 300, bytes: 'new', createOnly: true }), /Expired/);
  // This schedule needs a proven provider drain bound or durable fencing protocol;
  // the model does not claim that real R2 requests can stay in flight indefinitely.
  assert.equal(store.read(capability.key), undefined);
  assert.equal(unresolved.commit(), 200);
});

test('design counterexample: a negative read cannot establish that an ambiguous PUT failed', () => {
  const store = storeModel();
  const unresolved = store.admit({ ...capability, now: 1, bytes: 'uploaded', createOnly: true });
  assert.equal(store.read(capability.key), undefined);
  assert.equal(unresolved.commit(), 200);
  assert.equal(store.read(capability.key), 'uploaded');
});

for (const markerFirst of [true, false]) {
  test(`design model: permanent marker fences an admitted create-only write (${markerFirst ? 'marker first' : 'write first'})`, () => {
    const store = storeModel();
    const delayed = store.admit({ ...capability, now: 299, bytes: 'late bytes', createOnly: true });
    if (markerFirst) {
      store.retire(capability.key);
      assert.equal(delayed.commit(), 412);
    } else {
      assert.equal(delayed.commit(), 200);
      store.retire(capability.key);
    }
    const marker = store.read(capability.key);
    assert.deepEqual(marker, { protocol: 'r2-fenced-v1', state: 'retired', bytes: '' });
    store.retire(capability.key); // Retry after an ambiguous response/DB confirmation failure.
    assert.deepEqual(store.read(capability.key), marker);
    assert.equal(store.admit({ ...capability, now: 299, bytes: 'replay', createOnly: true }).commit(), 412);
  });
}

test('design model: a Worker paused before PUT cannot reopen a retired key', () => {
  const store = storeModel();
  store.retire(capability.key);
  // Model the writer starting only after retirement (not just delaying its commit).
  assert.equal(store.admit({ ...capability, now: 1, bytes: 'paused writer', createOnly: true }).commit(), 412);
  assert.equal(store.read(capability.key).state, 'retired');
});
