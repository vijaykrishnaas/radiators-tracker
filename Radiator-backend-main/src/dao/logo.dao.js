import { GridFSBucket } from "mongodb";
import { connectDB } from "../config/db.js";
import { toClientId } from "../utils/tenant.js";

// Generic per-client image asset store backed by GridFS. Four buckets are used:
//   "logos"      — the business logo
//   "qrcodes"    — the payment QR printed on invoices
//   "loginbg"    — the per-client login-page background image
//   "signatures" — the authorised-signatory image printed on invoices

async function bucketOf(name) {
  const db = await connectDB();
  return new GridFSBucket(db, { bucketName: name });
}

export async function saveAsset(bucketName, clientId, buffer, contentType) {
  const cid = toClientId(clientId);
  await deleteAsset(bucketName, cid);
  const b = await bucketOf(bucketName);
  return new Promise((resolve, reject) => {
    const stream = b.openUploadStream(String(cid), { metadata: { clientId: cid, contentType } });
    stream.on("error", reject);
    stream.on("finish", () => resolve(stream.id));
    stream.end(buffer);
  });
}

export async function findAssetFile(bucketName, clientId) {
  const db = await connectDB();
  const cid = toClientId(clientId);
  const files = await db
    .collection(`${bucketName}.files`)
    .find({ "metadata.clientId": cid })
    .sort({ uploadDate: -1 })
    .limit(1)
    .toArray();
  return files[0] || null;
}

export async function streamAsset(bucketName, clientId, res) {
  const file = await findAssetFile(bucketName, clientId);
  if (!file) return false;
  const b = await bucketOf(bucketName);
  res.set("Content-Type", file.metadata?.contentType || "image/png");
  res.set("Cache-Control", "public, max-age=300");
  // Harden against scripted-SVG content-injection when an asset URL is opened
  // directly as a document: never MIME-sniff, and sandbox + block all
  // subresources so any embedded script cannot execute. Image rendering via
  // <img>/CSS background is unaffected (these only apply to document loads).
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Security-Policy", "default-src 'none'; sandbox");
  b.openDownloadStream(file._id).pipe(res);
  return true;
}

// The newest file of a bucket for this company, read into memory (company backup), or null.
export async function readAsset(bucketName, clientId) {
  const file = await findAssetFile(bucketName, clientId);
  if (!file) return null;
  const b = await bucketOf(bucketName);
  const chunks = [];
  await new Promise((resolve, reject) => {
    b.openDownloadStream(file._id).on("data", (c) => chunks.push(c)).on("error", reject).on("end", resolve);
  });
  return { buffer: Buffer.concat(chunks), contentType: file.metadata?.contentType || "image/png" };
}

export async function deleteAsset(bucketName, clientId) {
  const db = await connectDB();
  const cid = toClientId(clientId);
  const b = await bucketOf(bucketName);
  const files = await db.collection(`${bucketName}.files`).find({ "metadata.clientId": cid }).toArray();
  for (const f of files) {
    try {
      await b.delete(f._id);
    } catch {
      /* already gone */
    }
  }
}

// --- Convenience wrappers (preserve existing call sites) ---
export const saveLogo = (clientId, buffer, contentType) => saveAsset("logos", clientId, buffer, contentType);
export const streamLogo = (clientId, res) => streamAsset("logos", clientId, res);
export const deleteLogo = (clientId) => deleteAsset("logos", clientId);

export const saveQr = (clientId, buffer, contentType) => saveAsset("qrcodes", clientId, buffer, contentType);
export const streamQr = (clientId, res) => streamAsset("qrcodes", clientId, res);
export const deleteQr = (clientId) => deleteAsset("qrcodes", clientId);

export const saveLoginBg = (clientId, buffer, contentType) => saveAsset("loginbg", clientId, buffer, contentType);
export const streamLoginBg = (clientId, res) => streamAsset("loginbg", clientId, res);
export const deleteLoginBg = (clientId) => deleteAsset("loginbg", clientId);

export const saveSignature = (clientId, buffer, contentType) => saveAsset("signatures", clientId, buffer, contentType);
export const streamSignature = (clientId, res) => streamAsset("signatures", clientId, res);
export const deleteSignature = (clientId) => deleteAsset("signatures", clientId);
