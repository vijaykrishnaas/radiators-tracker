import React, { useEffect, useRef, useState } from "react";
import { strToU8, strFromU8, unzipSync, zipSync } from "fflate";
import Modal, { ConfirmDialog } from "../../../Components/ui/Modal";
import { Callout, SegmentedControl, SkeletonRows } from "../../../Components/ui/Basics";
import { useAlertMsg } from "../../../Services/AllServices";
import {
    getBackup, getBackupSummary, importBackupFile,
    type BackupCounts, type BackupResult, type BackupSection, type ClientRow,
} from "../../../Services/AdminApi";

// Everything a company has: one export, one import. (The server still works in sections; the screen doesn't ask.)
const ALL: BackupSection[] = ["bills", "inventory", "bonuses", "expenses", "salary", "settings", "images"];
const BACKUP_FORMAT = "svr-company-backup";
const ENTRY = "backup.json"; // the one file inside the zip

type FileInfo = { name: string; backup: any; from: { name?: string; code?: string; businessType?: string }; exportedAt?: string };

// A backup zip (or a .json saved by the older version of this screen), read in the browser.
const readBackupFile = async (file: File): Promise<FileInfo> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text: string;
    if (/\.json$/i.test(file.name)) {
        text = strFromU8(bytes);
    } else {
        let files: Record<string, Uint8Array>;
        try { files = unzipSync(bytes); } catch { throw new Error("This file is not a company backup (it isn't a zip file)."); }
        if (!files[ENTRY]) throw new Error("This zip is not a company backup.");
        text = strFromU8(files[ENTRY]);
    }
    let backup: any;
    try { backup = JSON.parse(text); } catch { throw new Error("This file is not a company backup."); }
    if (backup?.format !== BACKUP_FORMAT) throw new Error("This file is not a company backup.");
    return { name: file.name, backup, from: backup.company || {}, exportedAt: backup.exportedAt };
};

const fromText = (f: FileInfo) => `${f.from.name || "a company"}${f.from.code ? ` (${f.from.code})` : ""}`;

/** Super admin › Clients › Backup & restore: export the whole company as one zip; import a zip after a confirmation. */
export default function BackupModal({ client, onClose }: { client: ClientRow; onClose: () => void }) {
    const { callAlertMsg } = useAlertMsg();
    const [mode, setMode] = useState<"export" | "import">("export");
    const [counts, setCounts] = useState<BackupCounts | null>(null);
    const [busy, setBusy] = useState(false);
    const [file, setFile] = useState<FileInfo | null>(null);
    const [fileError, setFileError] = useState("");
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [results, setResults] = useState<BackupResult | null>(null);
    const fileRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        getBackupSummary(client._id)
            .then((r: any) => setCounts(r.sections))
            .catch((e: any) => callAlertMsg(e?.message || "Could not read this company's data", "error"));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [client._id]);

    const total = counts ? Object.values(counts).reduce((n, c) => n + c.count, 0) : 0;

    const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        setResults(null);
        try {
            setFile(await readBackupFile(f)); setFileError("");
        } catch (err: any) {
            setFile(null); setFileError(err.message);
        }
    };

    const doExport = async () => {
        setBusy(true);
        try {
            const res: any = await getBackup(client._id, ALL);
            const zip = zipSync({ [ENTRY]: strToU8(JSON.stringify(res.backup)) }, { level: 6 });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(new Blob([zip as unknown as BlobPart], { type: "application/zip" }));
            a.download = `${client.code}-backup-${new Date().toISOString().slice(0, 10)}.zip`;
            a.click();
            URL.revokeObjectURL(a.href);
            callAlertMsg("Backup downloaded", "success");
        } catch (err: any) {
            callAlertMsg(err?.message || "Backup failed", "error");
        } finally {
            setBusy(false);
        }
    };

    const otherType = !!file?.from.businessType && !!client.businessType && file.from.businessType !== client.businessType;

    const doImport = async () => {
        if (!file) return;
        setConfirmOpen(false);
        setBusy(true);
        try {
            const sections = ALL.filter((k) => (file.backup.sections || []).includes(k));
            const res: any = await importBackupFile(client._id, file.backup, sections);
            setResults(res.results);
            callAlertMsg(res.message || "Imported", "success");
            getBackupSummary(client._id).then((r: any) => setCounts(r.sections)).catch(() => {});
        } catch (err: any) {
            callAlertMsg(err?.message || "Import failed", "error");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            busy={busy}
            title={`Backup & restore — ${client.name}`}
            footer={
                <>
                    <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Close</button>
                    {mode === "export" ? (
                        <button type="button" className="btn btn-primary" onClick={doExport} disabled={busy || !counts}>
                            {busy && <span className="spinner" aria-hidden="true" />}{busy ? "Preparing…" : "Download backup (.zip)"}
                        </button>
                    ) : (
                        <button type="button" className="btn btn-primary" onClick={() => setConfirmOpen(true)} disabled={busy || !file || otherType}>
                            {busy && <span className="spinner" aria-hidden="true" />}{busy ? "Importing…" : "Import"}
                        </button>
                    )}
                </>
            }
        >
            <div className="d-grid gap-3">
                <SegmentedControl radio full label="Backup or restore" value={mode} onChange={(m) => { setMode(m); setResults(null); }}
                    options={[{ value: "export", label: "Export" }, { value: "import", label: "Import" }]} />

                {mode === "export" && (
                    counts ? (
                        <p className="t-sm m-0" data-testid="backup-export-text">
                            Downloads everything for <strong className="t-strong">{client.name}</strong> ({total.toLocaleString("en-IN")} records:
                            bills, stock, bonuses, expenses, salary, settings and images) as one zip file. Keep it safe: it holds this company's records.
                        </p>
                    ) : <SkeletonRows rows={2} />
                )}

                {mode === "import" && (
                    <>
                        <div className="t-sm t-muted d-grid gap-1">
                            <p className="m-0">Brings everything in a backup zip into <strong className="t-strong">{client.name}</strong>. You can import the same company's newer file again at any time:</p>
                            <ul className="m-0 ps-3">
                                <li>new records are added; bills from another company get numbers after this company's last bill;</li>
                                <li>a record that changed in the file since it was imported is updated, unless it was also changed here: changes made here are never overwritten;</li>
                                <li>settings: anything not set here yet (still blank or at the default) is taken from the file, and missing mechanics, catalog items, prices… are added; values set here are kept;</li>
                                <li>images are added only where this company has none;</li>
                                <li>nothing is ever deleted.</li>
                            </ul>
                        </div>
                        <input ref={fileRef} type="file" accept=".zip,application/zip,.json,application/json" className="d-none" tabIndex={-1} aria-hidden="true" onChange={onFile} />
                        <button type="button" className="btn btn-secondary justify-self-start" onClick={() => fileRef.current?.click()} disabled={busy}>
                            {file ? "Choose another file" : "Choose backup file"}
                        </button>
                        {fileError && <Callout tone="error">{fileError}</Callout>}
                        {file && (
                            <p className="t-sm m-0">
                                <strong className="t-strong">{file.name}</strong> — from {fromText(file)}
                                {file.exportedAt ? `, saved ${new Date(file.exportedAt).toLocaleString("en-IN")}` : ""}
                            </p>
                        )}
                        {file && otherType && (
                            <Callout tone="error">
                                This backup is from {/^[aeiou]/.test(file.from.businessType || "") ? "an" : "a"} {file.from.businessType} company and {client.name} is {client.businessType}: it can't be imported here.
                            </Callout>
                        )}
                        {results && (
                            <div className="d-grid gap-1" role="status">
                                {Object.entries(results).map(([k, r]) => (
                                    <p key={k} className="t-sm m-0">
                                        <strong className="t-strong">{r.label}:</strong> {r.added} added
                                        {r.merged?.length ? `; brought in from the file: ${r.merged.join(", ")}` : r.updated ? `, ${r.updated} updated from the file` : ""}
                                        {r.alreadyThere ? `, ${r.alreadyThere} already here` : ""}
                                        {r.keptHere ? `, ${r.keptHere} changed here since the import (kept)` : ""}
                                        {r.conflicts ? `, ${r.conflicts} changed in both places (kept as here; check them)` : ""}
                                        {r.renumbered ? ` (given new numbers after this company's last bill; the old number still finds them)` : ""}
                                        {r.matched ? `, ${r.matched} employee${r.matched === 1 ? "" : "s"} matched by name (their records added to the existing employee)` : ""}
                                        {r.otherCompany ? `, ${r.otherCompany} skipped (still in another company)` : ""}
                                    </p>
                                ))}
                            </div>
                        )}
                    </>
                )}
            </div>
            <ConfirmDialog
                open={confirmOpen}
                title={`Import into ${client.name}?`}
                message={file && (
                    <span className="d-grid gap-1" data-testid="backup-confirm">
                        <span>File: <strong className="t-strong">{file.name}</strong></span>
                        <span>From: <strong className="t-strong">{fromText(file)}</strong></span>
                        <span>Into: <strong className="t-strong">{client.name}{client.code ? ` (${client.code})` : ""}</strong></span>
                        {file.from.code && file.from.code === client.code && (
                            <span className="t-warning">This file is from this same company: only records missing here come back.</span>
                        )}
                        <span>Nothing is deleted.</span>
                    </span>
                )}
                confirmLabel="Import"
                busyLabel="Importing…"
                danger={false}
                onConfirm={doImport}
                onCancel={() => setConfirmOpen(false)}
            />
        </Modal>
    );
}
