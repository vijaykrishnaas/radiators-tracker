// An index whose definition changed between releases is recreated instead of stopping start-up.
// Run with: node --test test/ensureIndexes.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureIndex } from "../src/config/ensureIndexes.js";

// A collection that behaves like MongoDB for one named index.
function fakeCollection(existing) {
  const calls = [];
  const indexes = new Map(existing ? [[existing.name, existing]] : []);
  return {
    calls, indexes,
    async createIndex(keys, options) {
      calls.push(["create", options.name]);
      const have = indexes.get(options.name);
      if (have && (JSON.stringify(have.keys) !== JSON.stringify(keys) || !!have.sparse !== !!options.sparse)) {
        throw Object.assign(new Error("An existing index has the same name as the requested index"), { code: 85, codeName: "IndexOptionsConflict" });
      }
      indexes.set(options.name, { name: options.name, keys, ...options });
      return options.name;
    },
    async dropIndex(name) { calls.push(["drop", name]); indexes.delete(name); },
  };
}

test("an index created earlier with other options (sparse) is dropped and recreated as defined now", async () => {
  const c = fakeCollection({ name: "clientId_1_receiptKey_1", keys: { clientId: 1, receiptKey: 1 }, sparse: true });
  await ensureIndex(c, { clientId: 1, receiptKey: 1 }, { name: "clientId_1_receiptKey_1" });
  assert.deepEqual(c.calls, [["create", "clientId_1_receiptKey_1"], ["drop", "clientId_1_receiptKey_1"], ["create", "clientId_1_receiptKey_1"]]);
  assert.equal(c.indexes.get("clientId_1_receiptKey_1").sparse, undefined);
});

test("an index that already matches is left alone; other errors still surface", async () => {
  const c = fakeCollection({ name: "clientId_1", keys: { clientId: 1 } });
  await ensureIndex(c, { clientId: 1 }, { name: "clientId_1" });
  assert.deepEqual(c.calls, [["create", "clientId_1"]]);
  const broken = { createIndex: async () => { throw Object.assign(new Error("not authorized"), { code: 13 }); }, dropIndex: async () => assert.fail("must not drop") };
  await assert.rejects(ensureIndex(broken, { a: 1 }, { name: "a_1" }), /not authorized/);
});
