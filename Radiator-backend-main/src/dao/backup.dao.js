import crypto from "crypto";
import { BSON } from "mongodb";
import { connectDB } from "../config/db.js";
import { assertClientId, toClientId } from "../utils/tenant.js";
import { readAsset, saveAsset, findAssetFile } from "./logo.dao.js";
import { getSettings, seedSettingsForClient } from "./settings.dao.js";
import { defaultSettings } from "../config/defaultSettings.js";

const { EJSON } = BSON;

// A company's data, grouped into the sections the super admin can tick. Only these collections are ever read or
// written here: a backup file can't name any other collection. "images" is not a collection: it holds the company's
// logo, payment QR, signature and login background (GridFS), carried in the file as base64.
export const BACKUP_SECTIONS = {
  bills: { label: "Bills and challans", collections: ["radiators", "autobills", "engbills", "tyrebills"] },
  inventory: { label: "Stock purchases", collections: ["stockentries"] },
  bonuses: { label: "Bonuses", collections: ["bonuses"] },
  expenses: { label: "Expenses", collections: ["expenses"] },
  salary: { label: "Salary (employees, attendance, advances, settled periods)", collections: ["employees", "attendance", "advances", "salaryPeriods"] },
  settings: { label: "Settings and bill numbering", collections: ["settings", "counters"] },
  images: { label: "Images (logo, payment QR, signature, login background)", collections: ["images"] },
};
export const BACKUP_FORMAT = "svr-company-backup";
const BACKUP_VERSION = 1;

// The image stores, the Settings field each one's link lives in, and the public path it is served at.
const IMAGES = [
  { bucket: "logos", field: "logoUrl", path: "logo" },
  { bucket: "qrcodes", field: "qrUrl", path: "qr" },
  { bucket: "signatures", field: "signatureUrl", path: "signature" },
  { bucket: "loginbg", field: "loginBgUrl", path: "login-bg" },
];

// settings and counters are one document per company, keyed by the company id; the rest carry a clientId field.
const KEYED_BY_ID = new Set(["settings", "counters"]);
// Sections whose records only make sense for the company type they were made in.
const TYPE_BOUND = new Set(["bills", "inventory", "bonuses", "settings"]);

const pickSections = (sections) => {
  const list = (Array.isArray(sections) ? sections : String(sections || "").split(",")).map((s) => String(s).trim()).filter(Boolean);
  const bad = list.filter((s) => !BACKUP_SECTIONS[s]);
  if (bad.length) throw Object.assign(new Error(`Unknown section: ${bad.join(", ")}`), { statusCode: 400 });
  if (!list.length) throw Object.assign(new Error("Choose at least one section"), { statusCode: 400 });
  return [...new Set(list)];
};

const filterFor = (coll, cid) => (KEYED_BY_ID.has(coll) ? { _id: cid } : { clientId: cid });

async function countImages(cid) {
  let n = 0;
  for (const img of IMAGES) if (await findAssetFile(img.bucket, cid)) n += 1;
  return n;
}

/** Record counts per section, for the export dialog. */
export async function backupSummary(clientId) {
  assertClientId(clientId);
  const cid = toClientId(clientId);
  const db = await connectDB();
  const out = {};
  for (const [key, s] of Object.entries(BACKUP_SECTIONS)) {
    let n = 0;
    if (key === "images") n = await countImages(cid);
    else for (const coll of s.collections) n += await db.collection(coll).countDocuments(filterFor(coll, cid));
    out[key] = { label: s.label, count: n };
  }
  return out;
}

/**
 * One file with the chosen sections. Values are Extended JSON (ids and dates keep their type), so the file can be
 * read back by importBackup without losing anything.
 */
export async function exportBackup(clientId, client, sections) {
  assertClientId(clientId);
  const cid = toClientId(clientId);
  const chosen = pickSections(sections);
  const db = await connectDB();
  const data = {};
  for (const key of chosen) {
    if (key === "images") {
      data.images = [];
      for (const img of IMAGES) {
        const a = await readAsset(img.bucket, cid);
        if (a) data.images.push({ bucket: img.bucket, contentType: a.contentType, data: a.buffer.toString("base64") });
      }
      continue;
    }
    for (const coll of BACKUP_SECTIONS[key].collections) {
      data[coll] = EJSON.serialize(await db.collection(coll).find(filterFor(coll, cid)).toArray(), { relaxed: true });
    }
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    company: { name: client?.name || "", code: client?.code || "", businessType: client?.businessType || "" },
    sections: chosen,
    data,
  };
}

/** What a backup file holds, per section, before anything is imported. */
export function describeBackup(backup) {
  if (!backup || backup.format !== BACKUP_FORMAT) {
    throw Object.assign(new Error("This is not a company backup file"), { statusCode: 400 });
  }
  if (backup.version !== BACKUP_VERSION) {
    throw Object.assign(new Error(`Unsupported backup version ${backup.version}`), { statusCode: 400 });
  }
  const sections = {};
  for (const key of backup.sections || []) {
    if (!BACKUP_SECTIONS[key]) continue;
    sections[key] = {
      label: BACKUP_SECTIONS[key].label,
      count: BACKUP_SECTIONS[key].collections.reduce((n, c) => n + (Array.isArray(backup.data?.[c]) ? backup.data[c].length : 0), 0),
    };
  }
  return { company: backup.company || {}, exportedAt: backup.exportedAt, sections };
}

// Bill collections that carry a running number, and the counter each draws from.
const NUMBERED = { autobills: "autobill", engbills: "engbill", tyrebills: "tyrebill" };
// Where each one's "first bill number" setting lives.
const START_NUMBER = { autobills: "automobile", engbills: "engineering", tyrebills: "tyre" };

const nameKey = (n) => String(n || "").trim().toLowerCase().replace(/\s+/g, " ");

// The company the file was exported from: any record's clientId (or the settings / counters id).
const sourceCompanyId = (data) => {
  for (const [coll, docs] of Object.entries(data || {})) {
    if (coll === "images") continue;
    const d = Array.isArray(docs) ? docs[0] : null;
    if (!d) continue;
    const id = KEYED_BY_ID.has(coll) ? d._id : d.clientId;
    if (id) return String(id.$oid || id);
  }
  return "";
};

// ---- fingerprints: has a record changed since it was imported? -------------------------------------------------
// Fields that differ between the source and this company by design (ids, numbering, the import markers) or that
// change on their own (last WhatsApp send, edit time) are left out, so the fingerprint is the record's content.
const UNHASHED = new Set(["_id", "clientId", "billNo", "importedBillNo", "importHash", "whatsapp", "updatedAt", "employeeId"]);

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

export function fingerprint(doc) {
  const plain = EJSON.serialize(doc, { relaxed: false });
  const body = Object.fromEntries(Object.entries(plain).filter(([k]) => !UNHASHED.has(k)));
  return crypto.createHash("sha1").update(stable(body)).digest("hex");
}

// ---- settings merge -----------------------------------------------------------------------------------------------
// Brings in from the file's settings everything this company hasn't set itself, and never changes what it has set:
//  - a value still blank, or still at the app's default (e.g. a ₹0 bonus, the default bill title or catalog), takes
//    the file's value; a value this company changed is kept;
//  - lists this company changed (mechanics, labour, units, catalog items, BS models, brands, …) gain the entries
//    they lack; an entry already here (same id, or same name) gains only the fields it is missing (e.g. a price for
//    another BS model).
// Image links, the company type, the id and WhatsApp are left alone. (A value a company set back to exactly the
// default can't be told apart from one never set: it takes the file's value too.)
const SKIP_SETTINGS = new Set(["_id", "businessType", "logoUrl", "qrUrl", "signatureUrl", "loginBgUrl"]);
// WhatsApp is set up separately in each environment (owner number, which messages go out): never merged.
const SKIP_TOP = new Set(["whatsapp"]);
const isPlain = (v) => v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof BSON.ObjectId);
const isEmpty = (v) => v === undefined || (typeof v === "string" && v.trim() === "");
const entryKey = (e) => (isPlain(e) ? (e.value != null ? `v:${e.value}` : e.label != null ? `l:${nameKey(e.label)}` : `j:${stable(e)}`) : `s:${nameKey(e)}`);

const same = (a, b) => stable(a) === stable(b);

function mergeInto(target, source, path, changes, defaults) {
  for (const [k, sv] of Object.entries(source || {})) {
    if (SKIP_SETTINGS.has(k) || (!path && SKIP_TOP.has(k))) continue;
    const at = path ? `${path}.${k}` : k;
    const tv = target[k];
    const dv = isPlain(defaults) ? defaults[k] : undefined;
    // Still blank, or still exactly the app's default (and the file has something else): not set here yet.
    const unset = isEmpty(tv) || (dv !== undefined && !isPlain(tv) && same(tv, dv));
    if (unset) {
      if (isEmpty(sv) || same(tv, sv)) continue;
      target[k] = structuredClone(sv);
      changes.push(at);
    } else if (isPlain(tv) && isPlain(sv)) {
      mergeInto(tv, sv, at, changes, dv);
    } else if (Array.isArray(tv) && Array.isArray(sv)) {
      for (const se of sv) {
        // An entry already here: same id, or (for named entries) the same name under another id.
        const te = tv.find((x) => entryKey(x) === entryKey(se))
          || (isPlain(se) && se.label != null ? tv.find((x) => isPlain(x) && x.label != null && nameKey(x.label) === nameKey(se.label)) : undefined);
        if (te === undefined) { tv.push(structuredClone(se)); changes.push(`${at}[+]`); continue; }
        if (isPlain(te) && isPlain(se)) mergeInto(te, se, `${at}[${te.label ?? te.value ?? ""}]`, changes);
      }
    }
    // A value this company already has (text, number, switch, a "not offered" null) is kept as it is.
  }
}

// Short, readable list of what the merge added, by area.
const AREA_NAMES = {
  company: "company details", mechanics: "mechanics", labour: "labour", catalog: "catalog and prices", labels: "labels",
  invoice: "invoice options", bonus: "bonus", automobile: "automobile parts and units", engineering: "engineering catalog",
  tyre: "tyre catalog", salary: "salary", whatsapp: "WhatsApp options", branding: "colours", loginHighlights: "login lines",
};
const describeChanges = (changes) => [...new Set(changes.map((c) => AREA_NAMES[c.split(/[.[]/)[0]] || c.split(/[.[]/)[0]))];

export function mergeSettings(target, source) {
  // The id is kept as it is (a copy would lose its ObjectId type).
  const { _id, ...rest } = target;
  const merged = { _id, ...structuredClone(rest) };
  const changes = [];
  mergeInto(merged, source, "", changes, defaultSettings);
  return { merged, changes };
}

/**
 * Brings a backup's records into a company. New records are added. A record already here is replaced by the file's
 * version only when the file changed it since it was imported AND nobody changed it here; one changed in both places
 * is kept as it is here and reported. Nothing is ever deleted. (`update: false` only adds.)
 *
 * Restoring into the SAME company keeps every number as it was. Moving into ANOTHER company (e.g. a company's
 * staging data into its production company, which already has bills of its own):
 *  - imported bills are renumbered after the company's last number, in their original order, and keep their old
 *    number as `importedBillNo` (searchable); the company's own bills and numbering are untouched;
 *  - an imported employee whose name matches one of the company's employees is the same person: their
 *    attendance, advances and settled periods are attached to that employee (a day or period the employee already
 *    has is left as it is);
 *  - settings are merged: this company's values are kept and what it lacks is added (see mergeSettings);
 *  - images are added where the company has none of that kind; its own are kept.
 */
export async function importBackup(clientId, client, backup, sections, { update = true } = {}) {
  assertClientId(clientId);
  const cid = toClientId(clientId);
  describeBackup(backup);
  const chosen = pickSections(sections);
  const missing = chosen.filter((s) => !(backup.sections || []).includes(s));
  if (missing.length) {
    throw Object.assign(new Error(`The file has no ${missing.map((s) => BACKUP_SECTIONS[s].label).join(", ")}`), { statusCode: 400 });
  }
  const fromType = backup.company?.businessType || "";
  const toType = client?.businessType || "";
  const typeBound = chosen.filter((s) => TYPE_BOUND.has(s));
  if (fromType && toType && fromType !== toType && typeBound.length) {
    throw Object.assign(new Error(
      `The backup is from ${/^[aeiou]/.test(fromType) ? "an" : "a"} ${fromType} company and this one is ${toType}: ${typeBound.map((s) => BACKUP_SECTIONS[s].label).join(", ")} can't be imported into it`
    ), { statusCode: 400 });
  }
  const sameCompany = sourceCompanyId(backup.data) === String(cid);

  const db = await connectDB();
  const results = {};
  const employeeMap = new Map(); // backup employee id -> this company's employee id (matched by name)
  const insert = async (c, doc, r) => {
    try {
      await c.insertOne(doc);
      r.added += 1;
    } catch (e) {
      if (e?.code === 11000) r.alreadyThere += 1; // a unique index already holds this record
      else throw e;
    }
  };
  for (const key of chosen) {
    const r = { added: 0, alreadyThere: 0, otherCompany: 0, renumbered: 0, matched: 0, updated: 0, keptHere: 0, conflicts: 0, merged: [] };

    if (key === "images") {
      const links = {};
      for (const img of Array.isArray(backup.data?.images) ? backup.data.images : []) {
        const def = IMAGES.find((i) => i.bucket === img?.bucket);
        if (!def || typeof img.data !== "string") continue;
        if (await findAssetFile(def.bucket, cid)) { r.alreadyThere += 1; continue; } // this company's own image stays
        const buffer = Buffer.from(img.data, "base64");
        if (!buffer.length || buffer.length > 2 * 1024 * 1024) continue;
        await saveAsset(def.bucket, cid, buffer, String(img.contentType || "image/png"));
        links[`company.${def.field}`] = `/public/clients/${client?.code || ""}/${def.path}?v=${Date.now()}`;
        r.added += 1;
      }
      if (Object.keys(links).length) {
        // A company that never opened its settings gets the full defaults first (getSettings creates them).
        const settingsDoc = await getSettings(cid);
        const company = { ...(settingsDoc?.company || {}) };
        for (const [k, v] of Object.entries(links)) company[k.slice("company.".length)] = v;
        await db.collection("settings").updateOne({ _id: cid }, { $set: { company } });
      }
      results[key] = { label: BACKUP_SECTIONS[key].label, ...r };
      continue;
    }

    for (const coll of BACKUP_SECTIONS[key].collections) {
      const docs = EJSON.deserialize(Array.isArray(backup.data?.[coll]) ? backup.data[coll] : [], { relaxed: true });
      const c = db.collection(coll);
      if (coll === "counters") {
        // A restore keeps the higher of each number. Another company's numbering never comes across: imported bills
        // are renumbered into this company's own sequence instead.
        if (!docs.length || !sameCompany) continue;
        const cur = (await c.findOne({ _id: cid })) || {};
        const next = {};
        for (const [k, v] of Object.entries(docs[0])) {
          if (k !== "_id" && typeof v === "number") next[k] = Math.max(v, typeof cur[k] === "number" ? cur[k] : 0);
        }
        if (Object.keys(next).length) await c.updateOne({ _id: cid }, { $set: next }, { upsert: true });
        continue;
      }
      if (coll === "settings") {
        if (!docs.length) continue;
        // A company without settings gets the app's defaults first (as at provisioning); the file is merged into them.
        const current = (await c.findOne({ _id: cid })) || await seedSettingsForClient(cid, client?.name || "", toType || docs[0].businessType);
        const { merged, changes } = mergeSettings(current, docs[0]);
        if (!changes.length) { r.alreadyThere += 1; continue; }
        const { _id, ...rest } = merged;
        await c.updateOne({ _id: cid }, { $set: rest });
        r.merged = describeChanges(changes);
        r.updated += 1;
        continue;
      }

      // Records not yet in the database (by id) are added; one already here may be brought up to date (see above).
      const fresh = [];
      const withIds = docs.filter((d) => d && d._id);
      const found = new Map();
      // One look-up per collection (in slices, so a big company never builds one huge query).
      for (let i = 0; i < withIds.length; i += 500) {
        const ids = withIds.slice(i, i + 500).map((d) => d._id);
        for (const e of await c.find({ _id: { $in: ids } }).toArray()) found.set(String(e._id), e);
      }
      for (const doc of withIds) {
        const existing = found.get(String(doc._id));
        if (!existing) { fresh.push(doc); continue; }
        if (String(existing.clientId) !== String(cid)) { r.otherCompany += 1; continue; }
        const incoming = fingerprint(doc);
        const here = fingerprint(existing);
        if (incoming === here) {
          // Same content as the file: from now on later changes in the file can be brought in (records imported
          // before changes were tracked get their mark here).
          if (!existing.importHash && !sameCompany) await c.updateOne({ _id: existing._id, clientId: cid }, { $set: { importHash: incoming } });
          r.alreadyThere += 1;
          continue;
        }
        // Imported before changes were tracked, or one of this company's own records: can't tell which side changed.
        if (!update || !existing.importHash) { r.alreadyThere += 1; continue; }
        const changedHere = here !== existing.importHash;
        const changedThere = incoming !== existing.importHash;
        if (changedHere && changedThere) { r.conflicts += 1; continue; }
        if (changedHere || !changedThere) { r.keptHere += 1; continue; }
        // Changed only in the file: take the file's version, keeping this company's id, number and WhatsApp status.
        const row = {
          ...doc, _id: existing._id, clientId: cid, importHash: incoming,
          ...(existing.billNo !== undefined ? { billNo: existing.billNo } : {}),
          ...(existing.importedBillNo !== undefined ? { importedBillNo: existing.importedBillNo } : {}),
          ...(existing.whatsapp !== undefined ? { whatsapp: existing.whatsapp } : {}),
          ...(existing.employeeId !== undefined ? { employeeId: existing.employeeId } : {}),
        };
        await c.replaceOne({ _id: existing._id, clientId: cid }, row);
        r.updated += 1;
      }

      if (NUMBERED[coll] && !sameCompany && fresh.length) {
        const counterKey = NUMBERED[coll];
        const counter = (await db.collection("counters").findOne({ _id: cid })) || {};
        const own = await c.find({ clientId: cid }).project({ billNo: 1 }).toArray();
        // A first bill number set here (e.g. a paper bill book at 802) is respected, as for a bill made here.
        const here = await db.collection("settings").findOne({ _id: cid });
        const start = Number(here?.[START_NUMBER[coll]]?.billStartNumber) || 1;
        let next = Math.max(Number(counter[counterKey]) || 0, start - 1, ...own.map((b) => Number(b.billNo) || 0));
        fresh.sort((a, b) => (Number(a.billNo) || 0) - (Number(b.billNo) || 0) || new Date(a.billDate) - new Date(b.billDate));
        for (const doc of fresh) {
          next += 1;
          await insert(c, { ...doc, clientId: cid, billNo: next, importHash: fingerprint(doc), ...(doc.billNo != null ? { importedBillNo: doc.billNo } : {}) }, r);
          r.renumbered += 1;
        }
        await db.collection("counters").updateOne({ _id: cid }, { $set: { [counterKey]: next } }, { upsert: true });
        continue;
      }

      if (coll === "employees" && !sameCompany) {
        const own = await c.find({ clientId: cid }).toArray();
        const byName = new Map(own.map((e) => [nameKey(e.name), e._id]));
        for (const doc of fresh) {
          const match = byName.get(nameKey(doc.name));
          if (match) { employeeMap.set(String(doc._id), match); r.matched += 1; continue; }
          await insert(c, { ...doc, clientId: cid, importHash: fingerprint(doc) }, r);
        }
        continue;
      }

      for (const doc of fresh) {
        const row = { ...doc, clientId: cid, importHash: fingerprint(doc) };
        if (row.employeeId && employeeMap.has(String(row.employeeId))) row.employeeId = employeeMap.get(String(row.employeeId));
        // One attendance mark per person per day, one settled period per person per month: the company's own wins.
        if (coll === "attendance" && await c.findOne({ clientId: cid, employeeId: row.employeeId, date: row.date })) { r.alreadyThere += 1; continue; }
        if (coll === "salaryPeriods" && await c.findOne({ clientId: cid, employeeId: row.employeeId, periodKey: row.periodKey })) { r.alreadyThere += 1; continue; }
        await insert(c, row, r);
      }
    }
    results[key] = { label: BACKUP_SECTIONS[key].label, ...r };
  }
  return results;
}
