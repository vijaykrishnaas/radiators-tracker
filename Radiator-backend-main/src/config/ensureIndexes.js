import { connectDB } from "./db.js";

// MongoDB refuses to create an index under a name that already exists with different options or keys
// (IndexOptionsConflict 85 / IndexKeySpecsConflict 86), e.g. after an index definition changed between releases.
// Such an index is dropped and recreated as defined here, so a changed definition never blocks start-up.
const CONFLICT_CODES = new Set([85, 86]);

export async function ensureIndex(collection, keys, options) {
  try {
    return await collection.createIndex(keys, options);
  } catch (err) {
    if (!CONFLICT_CODES.has(err?.code) || !options?.name) throw err;
    console.warn(`Index ${options.name} changed definition; recreating it.`);
    await collection.dropIndex(options.name);
    return collection.createIndex(keys, options);
  }
}

// Indexes that are always safe to (re)create on boot. Idempotent.
export async function ensureIndexes() {
  const db = await connectDB();

  await ensureIndex(db.collection("clients"), { code: 1 }, { unique: true, name: "uniq_code" });

  // Tenant-scoping indexes — every business read filters by clientId.
  await ensureIndex(db.collection("radiators"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("bonuses"), { clientId: 1 }, { name: "clientId_1" });
  // Engineering profit looks up each bill's mechanic bonus entries.
  await ensureIndex(db.collection("bonuses"), { clientId: 1, type: 1, recordId: 1 }, { name: "clientId_1_type_1_recordId_1" });
  await ensureIndex(db.collection("expenses"), { clientId: 1 }, { name: "clientId_1" });

  // Automobile bills — same tenant-scoping index, plus a billDate sort index
  // since the billing list/export default to newest-bill-first.
  await ensureIndex(db.collection("autobills"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("autobills"), { clientId: 1, billDate: -1 }, { name: "clientId_1_billDate_-1" });
  await ensureIndex(db.collection("engbills"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("engbills"), { clientId: 1, billDate: -1 }, { name: "clientId_1_billDate_-1" });
  await ensureIndex(db.collection("engbills"), { clientId: 1, vehicleNo: 1 }, { name: "clientId_1_vehicleNo_1" });
  await ensureIndex(db.collection("tyrebills"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("tyrebills"), { clientId: 1, billDate: -1 }, { name: "clientId_1_billDate_-1" });
  await ensureIndex(db.collection("tyrebills"), { clientId: 1, "installments.dueDate": 1 }, { name: "clientId_1_installments.dueDate_1" });

  // WhatsApp: one account per client; the message log doubles as the retry queue.
  await ensureIndex(db.collection("whatsapp_accounts"), { clientId: 1 }, { unique: true, name: "uniq_clientId" });
  await ensureIndex(db.collection("whatsapp_accounts"), { phoneNumberId: 1 }, { name: "phoneNumberId_1" });
  await ensureIndex(db.collection("whatsapp_messages"), { clientId: 1, refId: 1 }, { name: "clientId_1_refId_1" });
  await ensureIndex(db.collection("whatsapp_messages"), { providerMessageId: 1 }, { name: "providerMessageId_1" });
  await ensureIndex(db.collection("whatsapp_messages"), { status: 1, nextAttemptAt: 1 }, { name: "status_1_nextAttemptAt_1" });
  await ensureIndex(db.collection("whatsapp_messages"), { status: 1, at: 1 }, { name: "status_1_at_1" }); // awaiting-PDF and interrupted scans
  await ensureIndex(db.collection("whatsapp_messages"), { clientId: 1, at: 1 }, { name: "clientId_1_at_1" }); // monthly usage
  await ensureIndex(db.collection("whatsapp_messages"), { clientId: 1, receiptKey: 1 }, { name: "clientId_1_receiptKey_1" });
  await ensureIndex(db.collection("whatsapp_messages"), { clientId: 1, kind: 1, to: 1, at: 1 }, { name: "clientId_1_kind_1_to_1_at_1" }); // one auto-reply a day

  // Audit log (Stage 2) — harmless to ensure early.
  await ensureIndex(db.collection("audit_log"), { at: -1 }, { name: "at_-1" });

  // Salary Management — employees, daily attendance, one-time advances, and
  // per-employee-per-period settlement records.
  await ensureIndex(db.collection("employees"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("attendance"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("attendance"), 
    { clientId: 1, employeeId: 1, date: 1 },
    { unique: true, name: "uniq_client_emp_date" }
  );
  await ensureIndex(db.collection("advances"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("advances"), 
    { clientId: 1, employeeId: 1, status: 1 },
    { name: "client_emp_status" }
  );
  await ensureIndex(db.collection("salaryPeriods"), { clientId: 1 }, { name: "clientId_1" });
  await ensureIndex(db.collection("salaryPeriods"), 
    { clientId: 1, employeeId: 1, periodKey: 1 },
    { unique: true, name: "uniq_client_emp_period" }
  );
}

// Built separately because it must only be created AFTER the migration tags
// existing users with a clientId — otherwise two legacy admins lacking clientId
// could collide. createIndex is idempotent; callers may wrap in try/catch during
// the pre-migration window.
export async function ensureUsersUniqueIndex() {
  const db = await connectDB();
  await db
    .collection("users")
    .createIndex({ clientId: 1, userId: 1 }, { unique: true, name: "uniq_client_user" });
}
