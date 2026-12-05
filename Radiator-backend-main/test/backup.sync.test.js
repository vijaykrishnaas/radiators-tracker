// Backup & restore, second round: settings merge, images in the file, and bringing changed records up to date.
// Run with: node --experimental-test-module-mocks --test test/backup.sync.test.js
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { FakeDb } from "./helpers/fakeDb.js";

let fakeDb;
// Staging and production are separate databases: each test switches between them.
let stagingDb;
let productionDb;
const onStaging = () => { fakeDb = stagingDb; };
const onProduction = () => { fakeDb = productionDb; };
const assets = new Map(); // `${bucket}:${clientId}` -> { buffer, contentType }
mock.module("../src/config/db.js", { namedExports: { connectDB: async () => fakeDb } });
mock.module("../src/dao/logo.dao.js", {
  namedExports: {
    readAsset: async (bucket, cid) => assets.get(`${bucket}:${cid}`) || null,
    findAssetFile: async (bucket, cid) => (assets.has(`${bucket}:${cid}`) ? { _id: 1 } : null),
    saveAsset: async (bucket, cid, buffer, contentType) => { assets.set(`${bucket}:${cid}`, { buffer, contentType }); },
  },
});

const { exportBackup, importBackup, backupSummary, mergeSettings } = await import("../src/dao/backup.dao.js");

const STG = new ObjectId(); // the company on staging
const PRD = new ObjectId(); // the same shop's production company
const stg = { _id: STG, name: "Sri Murugan Engineering", code: "smew-stg", businessType: "engineering" };
const prd = { _id: PRD, name: "Sri Murugan Engineering", code: "smew", businessType: "engineering" };
const file = (o) => JSON.parse(JSON.stringify(o)); // as downloaded and uploaded by the browser
const bills = (cid) => fakeDb.collection("engbills").docs.filter((d) => String(d.clientId) === String(cid));

beforeEach(async () => {
  stagingDb = new FakeDb();
  productionDb = new FakeDb();
  fakeDb = stagingDb;
  assets.clear();
});
// Export on staging, as the browser downloads it.
const exportFromStaging = async (sections) => { onStaging(); const b = file(await exportBackup(STG, stg, sections)); return b; };
const importIntoProduction = async (backup, sections, opts) => { onProduction(); return importBackup(PRD, prd, backup, sections, opts); };

// ---- settings merge ------------------------------------------------------------

test("settings merge adds what production lacks and keeps every value production already has", () => {
  const here = {
    _id: PRD, businessType: "engineering",
    company: { name: "SME Production", phone1: "9000000001", phone2: "", logoUrl: "/public/clients/smew/logo?v=1" },
    mechanics: ["Ramesh"], labour: [],
    engineering: {
      bsModels: [{ label: "BS-3", value: "bs3" }],
      serviceTypes: [{ label: "Turbo", value: "turbo", items: [{ label: "Hold set", value: "hold-set", prices: { bs3: 500, bs4: null } }] }],
      gst: { cgstRate: 6 },
    },
  };
  const there = {
    _id: STG, businessType: "engineering",
    company: { name: "SME Staging", phone1: "9111111111", phone2: "9222222222", address: "Salem", logoUrl: "/public/clients/smew-stg/logo?v=9" },
    mechanics: ["ramesh ", "Suresh"], labour: ["Kumar"],
    engineering: {
      bsModels: [{ label: "BS-3", value: "bs3" }, { label: "BS-6", value: "bs6" }],
      serviceTypes: [
        { label: "Turbo", value: "turbo", items: [{ label: "Hold set", value: "hold-set", prices: { bs3: 999, bs4: 700, bs6: 800 } }, { label: "O-ring kit", value: "o-ring", prices: { bs3: 2000 } }] },
        { label: "Air Compressor", value: "compressor", items: [] },
      ],
      gst: { cgstRate: 9, sgstRate: 9 },
    },
  };
  const { merged, changes } = mergeSettings(here, there);
  assert.equal(merged.company.name, "SME Production", "production's own values win");
  assert.equal(merged.company.phone1, "9000000001");
  assert.equal(merged.company.phone2, "9222222222", "a blank field is filled");
  assert.equal(merged.company.address, "Salem");
  assert.equal(merged.company.logoUrl, "/public/clients/smew/logo?v=1", "image links are never taken from the file");
  assert.deepEqual(merged.mechanics, ["Ramesh", "Suresh"], "the same name in other case or spacing is not added twice");
  assert.deepEqual(merged.labour, ["Kumar"]);
  assert.deepEqual(merged.engineering.bsModels.map((b) => b.value), ["bs3", "bs6"]);
  const hold = merged.engineering.serviceTypes[0].items[0];
  assert.deepEqual(hold.prices, { bs3: 500, bs4: null, bs6: 800 }, "own prices and 'not offered' kept; a missing BS price added");
  assert.deepEqual(merged.engineering.serviceTypes[0].items.map((i) => i.value), ["hold-set", "o-ring"]);
  assert.deepEqual(merged.engineering.serviceTypes.map((t) => t.value), ["turbo", "compressor"]);
  assert.deepEqual(merged.engineering.gst, { cgstRate: 6, sgstRate: 9 });
  assert.equal(merged._id, PRD);
  assert.ok(changes.length > 0);
  assert.deepEqual(mergeSettings(merged, there).changes, [], "merging again adds nothing");
});

test("importing settings into an existing company merges them and says which areas gained entries", async () => {
  const auto = (c) => ({ ...c, businessType: "automobile" });
  onStaging();
  await fakeDb.collection("settings").insertOne({ _id: STG, businessType: "automobile", mechanics: ["Ravi"], automobile: { units: ["pcs", "L"], parts: [{ label: "Oil filter", value: "oil-filter", rate: 320 }] } });
  const backup = file(await exportBackup(STG, auto(stg), ["settings"]));
  onProduction();
  await fakeDb.collection("settings").insertOne({ _id: PRD, businessType: "automobile", mechanics: [], automobile: { units: ["pcs"], parts: [{ label: "Oil Filter", value: "oil-filter-2", rate: 300 }] } });
  const r = await importBackup(PRD, auto(prd), backup, ["settings"]);
  const s = await fakeDb.collection("settings").findOne({ _id: PRD });
  assert.deepEqual(s.mechanics, ["Ravi"]);
  assert.deepEqual(s.automobile.units, ["pcs", "L"]);
  assert.deepEqual(s.automobile.parts.map((p) => [p.value, p.rate]), [["oil-filter-2", 300]], "a part with the same name under another id is the same part");
  assert.equal(r.settings.updated, 1);
  assert.ok(r.settings.merged.includes("mechanics") && r.settings.merged.includes("automobile parts and units"), JSON.stringify(r.settings.merged));
  const again = await importBackup(PRD, auto(prd), backup, ["settings"]);
  assert.deepEqual([again.settings.updated, again.settings.alreadyThere], [0, 1], "nothing new the second time");
});

// ---- images --------------------------------------------------------------------

test("images travel in the file; production gets the ones it lacks, linked under its own code, and keeps its own", async () => {
  assets.set(`logos:${STG}`, { buffer: Buffer.from("PNG-logo-staging"), contentType: "image/png" });
  assets.set(`signatures:${STG}`, { buffer: Buffer.from("PNG-sign"), contentType: "image/webp" });
  assets.set(`logos:${PRD}`, { buffer: Buffer.from("PNG-logo-production"), contentType: "image/png" });
  onStaging();
  assert.equal((await backupSummary(STG)).images.count, 2);
  const backup = await exportFromStaging(["images"]);
  assert.equal(backup.data.images.length, 2);
  onProduction();
  await fakeDb.collection("settings").insertOne({ _id: PRD, businessType: "engineering", company: { name: "SME", logoUrl: "/public/clients/smew/logo?v=1" } });
  const r = await importBackup(PRD, prd, backup, ["images"]);
  assert.deepEqual([r.images.added, r.images.alreadyThere], [1, 1]);
  assert.equal(assets.get(`logos:${PRD}`).buffer.toString(), "PNG-logo-production", "production's logo is kept");
  assert.equal(assets.get(`signatures:${PRD}`).buffer.toString(), "PNG-sign");
  assert.equal(assets.get(`signatures:${PRD}`).contentType, "image/webp");
  const s = await fakeDb.collection("settings").findOne({ _id: PRD });
  assert.match(s.company.signatureUrl, /^\/public\/clients\/smew\/signature\?v=\d+$/);
  assert.equal(s.company.logoUrl, "/public/clients/smew/logo?v=1");
  assert.equal(s.company.name, "SME");
});

// ---- bringing changed records up to date --------------------------------------------

async function stagingBill(over = {}) {
  onStaging();
  const { insertedId } = await fakeDb.collection("engbills").insertOne({ clientId: STG, billNo: 5, billDate: new Date("2026-11-01T00:00:00Z"), vehicleNo: "TN52J2622", netTotal: 1000, amountReceived: 0, ...over });
  return insertedId;
}
const onStagingDo = async (fn) => { onStaging(); await fn(fakeDb); };
const onProductionDo = async (fn) => { onProduction(); await fn(fakeDb); };
const prodBills = () => { onProduction(); return bills(PRD); };

test("a bill changed on staging after the first import is updated in production; numbering and WhatsApp status stay", async () => {
  const id = await stagingBill();
  await onProductionDo(async (db) => { await db.collection("engbills").insertOne({ clientId: PRD, billNo: 40, billDate: new Date("2026-10-01T00:00:00Z"), vehicleNo: "OWN1" }); });
  await importIntoProduction(await exportFromStaging(["bills"]), ["bills"]);
  const first = prodBills().find((b) => b.importedBillNo === 5);
  assert.equal(first.billNo, 41);
  assert.ok(first.importHash);
  await onProductionDo((db) => db.collection("engbills").updateOne({ _id: first._id }, { $set: { whatsapp: { status: "sent" } } })); // a send isn't an edit
  await onStagingDo((db) => db.collection("engbills").updateOne({ _id: id }, { $set: { amountReceived: 600, paymentStatus: "Partial" } })); // paid on staging
  const again = await exportFromStaging(["bills"]);
  const off = await importIntoProduction(again, ["bills"], { update: false });
  assert.deepEqual([off.bills.updated, off.bills.alreadyThere], [0, 1], "with updating switched off nothing changes");
  const on = await importIntoProduction(again, ["bills"]);
  assert.equal(on.bills.updated, 1);
  const now = prodBills().find((b) => b.importedBillNo === 5);
  assert.deepEqual([now.amountReceived, now.paymentStatus, now.billNo, now.whatsapp.status, String(now.clientId)], [600, "Partial", 41, "sent", String(PRD)]);
  assert.equal(prodBills().length, 2, "no second copy");
  const third = await importIntoProduction(again, ["bills"], { update: true });
  assert.deepEqual([third.bills.updated, third.bills.alreadyThere], [0, 1], "nothing left to update");
});

test("a bill changed in production is never overwritten; changed in both places is reported and production's kept", async () => {
  await stagingBill();
  const id2 = await stagingBill({ billNo: 6, vehicleNo: "TN01AB1234" });
  await importIntoProduction(await exportFromStaging(["bills"]), ["bills"]);
  const [p1, p2] = prodBills();
  await onProductionDo(async (db) => {
    await db.collection("engbills").updateOne({ _id: p1._id }, { $set: { lorryAddress: "Edited in production" } });
    await db.collection("engbills").updateOne({ _id: p2._id }, { $set: { lorryAddress: "Edited in production" } });
  });
  await onStagingDo((db) => db.collection("engbills").updateOne({ _id: id2 }, { $set: { amountReceived: 100 } })); // and on staging
  const r = await importIntoProduction(await exportFromStaging(["bills"]), ["bills"], { update: true });
  assert.deepEqual([r.bills.updated, r.bills.keptHere, r.bills.conflicts], [0, 1, 1]);
  assert.deepEqual(prodBills().map((b) => [b.lorryAddress, b.amountReceived]), [["Edited in production", 0], ["Edited in production", 0]]);
});

test("an older backup restored into the same company never rolls its own records back", async () => {
  const id = await stagingBill();
  const backup = await exportFromStaging(["bills"]);
  await onStagingDo((db) => db.collection("engbills").updateOne({ _id: id }, { $set: { netTotal: 1 } }));
  onStaging();
  const r = await importBackup(STG, stg, backup, ["bills"], { update: true });
  assert.deepEqual([r.bills.updated, r.bills.alreadyThere], [0, 1]);
  assert.equal(bills(STG)[0].netTotal, 1);
});

test("updates cover the other sections too: expenses and employees", async () => {
  let exp; let emp;
  await onStagingDo(async (db) => {
    exp = await db.collection("expenses").insertOne({ clientId: STG, date: new Date("2026-11-05T00:00:00Z"), amount: 250 });
    emp = await db.collection("employees").insertOne({ clientId: STG, name: "Kumar", monthlySalary: 15000 });
  });
  const sections = ["expenses", "salary"];
  await importIntoProduction(await exportFromStaging(sections), sections);
  await onStagingDo(async (db) => {
    await db.collection("expenses").updateOne({ _id: exp.insertedId }, { $set: { amount: 300 } });
    await db.collection("employees").updateOne({ _id: emp.insertedId }, { $set: { monthlySalary: 16000 } });
  });
  const r = await importIntoProduction(await exportFromStaging(sections), sections, { update: true });
  assert.deepEqual([r.expenses.updated, r.salary.updated], [1, 1]);
  onProduction();
  assert.deepEqual([fakeDb.collection("expenses").docs[0].amount, fakeDb.collection("employees").docs[0].monthlySalary], [300, 16000]);
});

test("a bill deleted on staging stays in production (nothing is ever deleted by an import)", async () => {
  const id = await stagingBill();
  await importIntoProduction(await exportFromStaging(["bills"]), ["bills"]);
  await onStagingDo((db) => db.collection("engbills").deleteOne({ _id: id }));
  await importIntoProduction(await exportFromStaging(["bills"]), ["bills"], { update: true });
  assert.equal(prodBills().length, 1);
});

test("the settings merge leaves WhatsApp alone (each environment sets up its own)", () => {
  const { merged } = mergeSettings(
    { _id: PRD, whatsapp: { ownerPhone: "", receipt: false } },
    { _id: STG, whatsapp: { ownerPhone: "9876500000", receipt: true, ownerSummary: true } },
  );
  assert.deepEqual(merged.whatsapp, { ownerPhone: "", receipt: false });
});

test("images into a company that never opened its settings: full default settings first, then the image links", async () => {
  assets.set(`qrcodes:${STG}`, { buffer: Buffer.from("PNG-qr"), contentType: "image/png" });
  const backup = await exportFromStaging(["images"]);
  const r = await importIntoProduction(backup, ["images"]);
  assert.equal(r.images.added, 1);
  const s = await fakeDb.collection("settings").findOne({ _id: PRD });
  assert.match(s.company.qrUrl, /^\/public\/clients\/smew\/qr\?v=\d+$/);
  assert.ok(s.invoice && s.labels && Array.isArray(s.mechanics), "the defaults are there, not just the image link");
});

test("a record imported before changes were tracked gets its mark when it still matches, so later changes come through", async () => {
  const id = await stagingBill();
  await importIntoProduction(await exportFromStaging(["bills"]), ["bills"]);
  onProduction();
  const [p] = bills(PRD);
  await fakeDb.collection("engbills").replaceOne({ _id: p._id }, Object.fromEntries(Object.entries(p).filter(([k]) => k !== "importHash"))); // as imported by the old release
  const r1 = await importIntoProduction(await exportFromStaging(["bills"]), ["bills"]);
  assert.equal(r1.bills.alreadyThere, 1);
  assert.ok(prodBills()[0].importHash, "marked now");
  await onStagingDo((db) => db.collection("engbills").updateOne({ _id: id }, { $set: { amountReceived: 250 } }));
  const r2 = await importIntoProduction(await exportFromStaging(["bills"]), ["bills"]);
  assert.equal(r2.bills.updated, 1);
  assert.equal(prodBills()[0].amountReceived, 250);
});

test("settings still at the app's defaults take the file's values; values production changed are kept", async () => {
  const { defaultSettings } = await import("../src/config/defaultSettings.js");
  const prodSettings = structuredClone(defaultSettings);
  prodSettings._id = PRD;
  prodSettings.businessType = "engineering";
  prodSettings.company.name = "SME Production";            // set at provisioning
  prodSettings.engineering.invoice.footerNote = "Prod note"; // changed in production
  const stagingSettings = structuredClone(defaultSettings);
  stagingSettings._id = STG;
  stagingSettings.businessType = "engineering";
  stagingSettings.company.name = "SME Staging";
  stagingSettings.engineering.bonus.mechanicAmount = 500;     // production still has the default 0
  stagingSettings.engineering.invoice.billTitle = "TAX INVOICE";
  stagingSettings.engineering.invoice.footerNote = "Staging note";
  stagingSettings.engineering.serviceTypes = [{ label: "Turbo only", value: "turbo-only", items: [] }];
  stagingSettings.automobile.units = ["pcs"];                 // a list production never touched
  const { merged } = mergeSettings(prodSettings, stagingSettings);
  assert.equal(merged.company.name, "SME Production");
  assert.equal(merged.engineering.invoice.footerNote, "Prod note");
  assert.equal(merged.engineering.bonus.mechanicAmount, 500);
  assert.equal(merged.engineering.invoice.billTitle, "TAX INVOICE");
  assert.deepEqual(merged.engineering.serviceTypes.map((t) => t.value), ["turbo-only"], "an untouched default catalog is replaced by the staging one");
  assert.deepEqual(merged.automobile.units, ["pcs"]);
});

test("settings into a company that has none: defaults first (right company type), no staging image links or WhatsApp", async () => {
  onStaging();
  await fakeDb.collection("settings").insertOne({ _id: STG, businessType: "engineering", company: { name: "SME", logoUrl: "/public/clients/smew-stg/logo?v=1" }, whatsapp: { ownerPhone: "9876500000" }, mechanics: ["Ravi"] });
  const backup = file(await exportBackup(STG, stg, ["settings"]));
  onProduction();
  await importBackup(PRD, prd, backup, ["settings"]);
  const s = await fakeDb.collection("settings").findOne({ _id: PRD });
  assert.equal(s.businessType, "engineering");
  assert.deepEqual(s.mechanics, ["Ravi"]);
  assert.equal(s.company.logoUrl || "", "", "no link to staging's images");
  assert.equal(s.whatsapp?.ownerPhone || "", "", "WhatsApp is set up separately");
  assert.ok(s.invoice && s.engineering, "the full defaults are there");
});

test("bills moved into a company with no bills yet start at its own first bill number (paper book at 802)", async () => {
  await stagingBill({ billNo: 1 });
  await stagingBill({ billNo: 2, vehicleNo: "TN01AB1234" });
  await onProductionDo((db) => db.collection("settings").insertOne({ _id: PRD, businessType: "engineering", engineering: { billStartNumber: 802 } }));
  await importIntoProduction(await exportFromStaging(["bills"]), ["bills"]);
  assert.deepEqual(prodBills().map((b) => b.billNo).sort(), [802, 803]);
  onProduction();
  assert.equal((await fakeDb.collection("counters").findOne({ _id: PRD })).engbill, 803, "the next bill made here is 804");
});
