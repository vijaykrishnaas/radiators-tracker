// More Engineering Works DAO coverage (second QA lap): bill numbering from a
// start number, payments + discounts, edits that change received, vehicle lookup.
// Each test gets a fresh in-memory fake DB. No live MongoDB needed.
// Run with: node --experimental-test-module-mocks --test test/engbill.more.test.js
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { FakeDb } from "./helpers/fakeDb.js";

let fakeDb;
let catalog;

mock.module("../src/config/db.js", { namedExports: { connectDB: async () => fakeDb } });
mock.module("../src/dao/settings.dao.js", {
  namedExports: { getSettings: async () => ({ engineering: catalog }) },
});

const { createEngBill, updateEngBill, recordEngPayment, lookupVehicle, getEngAnalytics } = await import("../src/dao/engbill.dao.js");

const CLIENT = new ObjectId();

beforeEach(() => {
  fakeDb = new FakeDb();
  catalog = {
    billStartNumber: 1,
    serviceTypes: [
      { label: "Turbo", value: "turbo", items: [{ label: "Hold set", value: "hold-set", prices: { bs3: 500 } }] },
    ],
  };
});

const bill = (over = {}) => ({
  billDate: "2026-09-26",
  vehicleNo: "tn52j2622",
  mechanic: "Ramesh",
  lorryAddress: "Sankari",
  phone: "9894830886",
  services: [{ type: "turbo", bsModel: "bs3", items: [{ item: "hold-set", qty: 2, rate: 500 }] }],
  ...over,
});

test("bill numbers continue from billStartNumber (paper book 802)", async () => {
  catalog.billStartNumber = 802;
  const a = await createEngBill(CLIENT, bill());
  const b = await createEngBill(CLIENT, bill());
  assert.equal(a.billNo, 802);
  assert.equal(b.billNo, 803);
});

test("raising billStartNumber later jumps ahead; lowering it never reuses numbers", async () => {
  const a = await createEngBill(CLIENT, bill());
  assert.equal(a.billNo, 1);
  catalog.billStartNumber = 500;
  const b = await createEngBill(CLIENT, bill());
  assert.equal(b.billNo, 500);
  catalog.billStartNumber = 10;
  const c = await createEngBill(CLIENT, bill());
  assert.equal(c.billNo, 501);
});

test("partial payment then discount settles the bill", async () => {
  const created = await createEngBill(CLIENT, bill()); // total 1000
  assert.equal(created.paymentStatus, "Not Received");
  const p1 = await recordEngPayment(CLIENT, created._id, { amount: 600, mode: "upi" });
  assert.equal(p1.amountReceived, 600);
  assert.equal(p1.paymentStatus, "Partial");
  // Frontend sends existing + extra discount; server stores total discount.
  const p2 = await recordEngPayment(CLIENT, created._id, { amount: 300, discount: 100 });
  assert.equal(p2.discount, 100);
  assert.equal(p2.netTotal, 900);
  assert.equal(p2.amountReceived, 900);
  assert.equal(p2.balance, 0);
  assert.equal(p2.paymentStatus, "Received");
  assert.deepEqual(p2.payments.map((p) => [p.amount, p.mode]), [[600, "upi"], [300, "cash"]]);
});

test("payment without discount keeps the existing discount", async () => {
  const created = await createEngBill(CLIENT, bill({ discount: 50 }));
  const p = await recordEngPayment(CLIENT, created._id, { amount: 100 });
  assert.equal(p.discount, 50);
  assert.equal(p.netTotal, 950);
});

test("overpayment is capped at net and only the applied part is logged", async () => {
  const created = await createEngBill(CLIENT, bill()); // 1000
  const p = await recordEngPayment(CLIENT, created._id, { amount: 5000 });
  assert.equal(p.amountReceived, 1000);
  assert.equal(p.balance, 0);
  assert.equal(p.payments.at(-1).amount, 1000);
});

test("editing a bill below what was received caps received and logs a negative adjustment", async () => {
  const created = await createEngBill(CLIENT, bill({ amountReceived: 1000 })); // paid in full
  const edited = await updateEngBill(CLIENT, created._id, bill({
    services: [{ type: "turbo", bsModel: "bs3", items: [{ item: "hold-set", qty: 1, rate: 500 }] }],
  }));
  assert.equal(edited.total, 500);
  assert.equal(edited.amountReceived, 500);
  const adj = edited.payments.at(-1);
  assert.equal(adj.adjustment, true);
  assert.equal(adj.amount, -500);
});

test("lookupVehicle returns the latest bill's address/phone, case-insensitive, tenant-scoped", async () => {
  await createEngBill(CLIENT, bill({ billDate: "2026-09-01", lorryAddress: "Old address" }));
  await createEngBill(CLIENT, bill({ billDate: "2026-09-20", lorryAddress: "New address" }));
  await createEngBill(new ObjectId(), bill({ billDate: "2026-09-25", lorryAddress: "Other tenant" }));
  const m = await lookupVehicle(CLIENT, "TN52J2622");
  assert.equal(m.lorryAddress, "New address");
  assert.equal(m.phone, "9894830886");
  assert.equal(await lookupVehicle(CLIENT, "TN00X0000"), null);
  assert.equal(await lookupVehicle(CLIENT, ""), null);
});

// ---- GST (CGST + SGST) ----------------------------------------------------

test("GST is off unless asked for: no tax, net = services total", async () => {
  const b = await createEngBill(CLIENT, bill());
  assert.deepEqual([b.gst.enabled, b.gstTotal, b.total, b.netTotal], [false, 0, 1000, 1000]);
});

test("a GST bill works out CGST and SGST on the services total at the Settings rates, and adds them to what is due", async () => {
  catalog.gst = { cgstRate: 9, sgstRate: 9 };
  const b = await createEngBill(CLIENT, bill({ gst: { enabled: true } }));
  assert.deepEqual(b.gst, { enabled: true, cgstRate: 9, sgstRate: 9, cgst: 90, sgst: 90 });
  assert.deepEqual([b.total, b.gstTotal, b.netTotal, b.balance], [1000, 180, 1180, 1180]);
  assert.equal(b.grossProfit, 1000, "tax is not profit");
});

test("typed CGST / SGST amounts are kept; rates from the bill win over Settings; bad values are refused", async () => {
  catalog.gst = { cgstRate: 9, sgstRate: 9 };
  const b = await createEngBill(CLIENT, bill({ gst: { enabled: true, cgstRate: 6, sgstRate: 6, cgst: 60.5, sgst: 59.5 } }));
  assert.deepEqual([b.gst.cgst, b.gst.sgst, b.netTotal], [60.5, 59.5, 1120]);
  await assert.rejects(createEngBill(CLIENT, bill({ gst: { enabled: true, cgstRate: 120 } })), /CGST % can't be more than 100%/);
  await assert.rejects(createEngBill(CLIENT, bill({ gst: { enabled: true, cgst: "abc" } })), (e) => e.statusCode === 400);
});

test("a discount and payments work on the total with GST; the tax stays as saved", async () => {
  const b = await createEngBill(CLIENT, bill({ gst: { enabled: true, cgstRate: 9, sgstRate: 9 } }));
  const p1 = await recordEngPayment(CLIENT, b._id, { amount: 1000, discount: 80 });
  assert.deepEqual([p1.gst.cgst, p1.gstTotal, p1.discount, p1.netTotal, p1.amountReceived, p1.balance, p1.paymentStatus], [90, 180, 80, 1100, 1000, 100, "Partial"]);
  const p2 = await recordEngPayment(CLIENT, b._id, { amount: 100 });
  assert.equal(p2.paymentStatus, "Received");
});

test("editing: leaving GST out keeps it; turning it off removes it; turning it on works it out", async () => {
  const b = await createEngBill(CLIENT, bill({ gst: { enabled: true, cgstRate: 9, sgstRate: 9, cgst: 100, sgst: 80 } }));
  const kept = await updateEngBill(CLIENT, String(b._id), bill());
  assert.deepEqual([kept.gst.cgst, kept.gst.sgst, kept.netTotal], [100, 80, 1180]);
  const off = await updateEngBill(CLIENT, String(b._id), bill({ gst: { enabled: false } }));
  assert.deepEqual([off.gst.enabled, off.gstTotal, off.netTotal], [false, 0, 1000]);
  const on = await updateEngBill(CLIENT, String(b._id), bill({ gst: { enabled: true, cgstRate: 2.5, sgstRate: 2.5 } }));
  assert.deepEqual([on.gst.cgst, on.gst.sgst, on.netTotal], [25, 25, 1050]);
});

test("dashboard: billed leaves GST out, outstanding is what customers still owe (GST included)", async () => {
  await createEngBill(CLIENT, bill({ gst: { enabled: true, cgstRate: 9, sgstRate: 9 } })); // 1000 + 180
  const plain = await createEngBill(CLIENT, bill());                                       // 1000
  await recordEngPayment(CLIENT, plain._id, { amount: 400 });
  const { kpis, byMonth, byMechanic } = await getEngAnalytics(CLIENT, {});
  assert.deepEqual([kpis.totalBills, kpis.totalBilled, kpis.totalReceived, kpis.totalOutstanding, kpis.totalGst], [2, 2000, 400, 1780, 180]);
  assert.equal(byMonth[0].billed, 2000);
  assert.equal(byMechanic[0].billed, 2000);
});
