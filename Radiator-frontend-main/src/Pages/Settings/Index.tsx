import { useEffect, useRef, useState } from "react";

import Icons from "../../Components/Icons";
import InputText from "../../Components/InputText";
import { getData, putData, postData, deleteData } from "../../Services/ApiServices";
import { useAlertMsg } from "../../Services/AllServices";
import EngCatalogTab from "../Engineering/Settings/EngCatalogTab";
import FixNamesTab from "./FixNamesTab";
import { TyreCatalogTab, TyreInvoiceTab, catalogDuplicate } from "../Tyre/Settings/TyreSettingsTabs";
import { useSettings, AppSettings, CatalogOption } from "../../Context/SettingsContext";
import { Badge, BtnSpinner, Callout, CardHead, Field, FormFooter, PageHeader, SegmentedControl, TabsScroll } from "../../Components/ui/Basics";
import { AffixInput, ChipInput, Switch, Upload } from "../../Components/ui/Inputs";
import { usePhone } from "../../Components/ui/hooks";
import { buildBrand, parseHex, toHex } from "../../theme/applyTenantBrand";
import { assetUrl, BACKEND } from "../../Utils/pdfImage";
import { ConfirmDialog } from "../../Components/ui/Modal";
import { resolveTheme, useThemePref } from "../../theme/themeMode";

const resolveLogo = assetUrl;

// Uploaded images are served by the backend, so a deployed site with a missing or http backend address shows blank
// images even though the upload succeeded. Spot the two setups that always break it.
function serverAddressProblem(): string | null {
    try {
        const u = new URL(BACKEND);
        const local = (h: string) => /^(localhost|127\.0\.0\.1)$/.test(h);
        if (local(u.hostname) && !local(window.location.hostname))
            return `This site is pointing at ${u.origin}. Set VITE_BACKEND_BASE_URL to your server's address and redeploy.`;
        if (window.location.protocol === "https:" && u.protocol === "http:")
            return `The server address (${u.origin}) uses http on an https site, so browsers block the images. Use https in VITE_BACKEND_BASE_URL.`;
    } catch {
        return `The server address "${BACKEND}" is not a valid URL. Fix VITE_BACKEND_BASE_URL and redeploy.`;
    }
    return null;
}

const slugify = (label: string) =>
    label.toLowerCase().replace(/[^a-z0-9]+/g, "").trim() || label.toLowerCase();

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const IMAGE_ACCEPT = "image/png,image/jpeg,image/svg+xml,image/webp";
const DEFAULT_LOGIN_TEXT = toHex([255, 255, 255]);

type TabId = "company" | "catalog" | "people" | "bonus" | "invoice" | "salary" | "engCatalog" | "engPeople" | "engBonus" | "engInvoice"
    | "tyreCatalog" | "tyreInvoice" | "whatsapp" | "names";

const WA_TEMPLATE_LABELS: Record<string, string> = {
    bill_document: "Bill / challan",
    payment_receipt: "Payment receipt",
    payment_receipt_document: "Payment receipt with bill PDF",
    owner_daily_summary: "Owner's daily summary",
    billing_connected: "Connection test",
};
const WA_TONE: Record<string, "success" | "warning" | "error" | "neutral"> = { APPROVED: "success", PENDING: "warning", REJECTED: "error", MISSING: "neutral" };
type WaStatus = { displayPhone?: string; verifiedName?: string; templates?: Record<string, { status: string; reason?: string }> };

/** One card per sub-section: title + one-line description, then the body. */
const SectionCard = ({ title, subtitle, children }: { title: string; subtitle?: React.ReactNode; children: React.ReactNode }) => (
    <section className="card" aria-label={title}>
        <div className="card-body">
            <CardHead title={title} subtitle={subtitle} />
            {children}
        </div>
    </section>
);

/** Colour picker + hex text input bound to the same value. */
const ColorField = ({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) => {
    const [text, setText] = useState(value);
    useEffect(() => setText(value), [value]);
    const norm = (t: string) => (parseHex(t) ? toHex(parseHex(t)!) : null);
    return (
        <Field label={label} htmlFor={id}>
            <div className="color-field">
                <input id={id} type="color" className="form-control form-control-color" value={value} onChange={(e) => onChange(e.target.value)} />
                <input
                    type="text"
                    className="form-control t-mono"
                    aria-label={`${label} hex value`}
                    maxLength={7}
                    spellCheck={false}
                    value={text}
                    onChange={(e) => {
                        setText(e.target.value);
                        const hex = /^#[0-9a-f]{6}$/i.test(e.target.value.trim()) ? norm(e.target.value.trim()) : null;
                        if (hex) onChange(hex);
                    }}
                    onBlur={() => setText(value)}
                />
            </div>
        </Field>
    );
};

const SettingsPage = () => {
    const { settings, loading: settingsLoading, loaded: settingsLoaded, refreshSettings } = useSettings();
    const { callAlertMsg } = useAlertMsg();
    const phone = usePhone();

    const [draft, setDraft] = useState<AppSettings>(settings);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState<Record<string, boolean>>({});
    const [newProduct, setNewProduct] = useState("");
    const [newService, setNewService] = useState("");
    const [activeTab, setActiveTab] = useState<TabId>("company");
    const [waStatus, setWaStatus] = useState<WaStatus | null>(null);
    const [waState, setWaState] = useState<"idle" | "loading" | "error">("idle");
    const [waTesting, setWaTesting] = useState(false);
    const [ownerPhoneError, setOwnerPhoneError] = useState("");
    const waEnabled = !!settings.whatsappEnabled;
    const serverProblem = serverAddressProblem();
    const anyUploading = Object.values(uploading).some(Boolean);
    const brokenHint = serverProblem || `Check that ${BACKEND} is reachable from this device.`;
    const [newPartLabel, setNewPartLabel] = useState("");
    const [newPartRate, setNewPartRate] = useState("");
    const [newPartUnit, setNewPartUnit] = useState("");

    // Automobile tenants get a parallel set of settings tabs (parts catalog,
    // ₹ per bill bonus, automobile-specific labels/invoice) instead of the
    // radiator catalog/price-matrix/bonus-matrix tabs. Engineering tenants use their own tab ids.
    const isAutomobile = draft.businessType === "automobile";
    const auto = draft.automobile;
    const autoUnits = (auto?.units || []).filter(Boolean);
    const isEngineering = draft.businessType === "engineering";
    const isTyre = draft.businessType === "tyre";

    // The form is filled once, from the first successful load. Later refreshes (after an upload, so the header logo
    // updates, or after Save) don't reset it, so unsaved edits are never thrown away.
    const seeded = useRef(false);
    useEffect(() => {
        if (settingsLoaded && !seeded.current) {
            seeded.current = true;
            setDraft(settings);
            savedSnap.current = snap(settings);
        }
    }, [settings, settingsLoaded]);

    // Unsaved changes. Every edit here (a catalog brand or model added, a rate, a label) is kept only by
    // Save All Settings; leaving the page used to drop them without a word ("my catalog changes disappear").
    // Image links are left out of the comparison: uploads and removals are saved the moment they happen.
    const savedSnap = useRef("");
    const snap = (d: AppSettings) => JSON.stringify({ ...d, company: { ...d.company, logoUrl: "", qrUrl: "", signatureUrl: "", loginBgUrl: "" } });
    const dirty = seeded.current && snap(draft) !== savedSnap.current;
    useEffect(() => {
        if (!dirty) return;
        const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
        const onLinkClick = (e: MouseEvent) => {
            const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
            if (!a || a.target === "_blank" || (a.getAttribute("href") || "").startsWith("#")) return;
            if (!window.confirm("You have unsaved changes in Settings. Leave without saving them?")) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener("beforeunload", onBeforeUnload);
        document.addEventListener("click", onLinkClick, true);
        return () => {
            window.removeEventListener("beforeunload", onBeforeUnload);
            document.removeEventListener("click", onLinkClick, true);
        };
    }, [dirty]);

    const loadWaStatus = () => {
        setWaState("loading");
        getData("whatsapp/status")
            .then((r: any) => { setWaStatus(r); setWaState("idle"); })
            .catch(() => setWaState("error"));
    };
    useEffect(() => {
        if (activeTab === "whatsapp" && waEnabled) loadWaStatus();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, waEnabled]);

    const sendWaTest = async () => {
        setWaTesting(true);
        try {
            const res = await postData("whatsapp/test", {});
            callAlertMsg(res?.message || "Test message sent", "success");
        } catch (err: any) {
            callAlertMsg(err?.message || "Couldn't send the test message", "error");
        } finally {
            setWaTesting(false);
        }
    };

    const set = (path: string, value: unknown) => {
        setDraft((prev) => {
            const next: any = structuredClone(prev);
            const keys = path.split(".");
            let obj = next;
            // A section an older company never stored (e.g. engineering.gst) is created on first change.
            for (let i = 0; i < keys.length - 1; i++) obj = (obj[keys[i]] ??= {});
            obj[keys[keys.length - 1]] = value;
            return next;
        });
    };

    // ---- Uploads (each posts immediately, then the draft gets the returned url) ----
    const runUpload = async (key: string, endpoint: string, urlField: string, path: string, okMsg: string, failMsg: string, file: File | undefined) => {
        if (!file) return;
        setUploading((u) => ({ ...u, [key]: true }));
        try {
            const fd = new FormData();
            fd.append("logo", file); // the upload field is named "logo" on the backend for every kind
            const res = await postData(endpoint, fd);
            set(path, res[urlField]);
            await refreshSettings();
            callAlertMsg(res.message || okMsg, "success");
        } catch (err: any) {
            callAlertMsg(err?.message || failMsg, "error");
        } finally {
            setUploading((u) => ({ ...u, [key]: false }));
        }
    };
    // Remove deletes the stored image right away (like upload), so it can't be undone by a later Save: ask first.
    const [confirmRemove, setConfirmRemove] = useState<{ key: string; kind: string; path: string; label: string } | null>(null);
    const removeAsset = async (key: string, kind: string, path: string) => {
        setUploading((u) => ({ ...u, [key]: true }));
        try {
            const res = await deleteData(`settings/asset/${kind}`);
            set(path, "");
            await refreshSettings();
            callAlertMsg(res?.message || "Image removed", "success");
        } catch (err: any) {
            callAlertMsg(err?.message || "Couldn't remove the image", "error");
        } finally {
            setUploading((u) => ({ ...u, [key]: false }));
        }
    };
    const uploadLogo = (f: File | undefined) => runUpload("logo", "settings/logo", "logoUrl", "company.logoUrl", "Logo updated", "Logo upload failed", f);
    const uploadQr = (f: File | undefined) => runUpload("qr", "settings/qr", "qrUrl", "company.qrUrl", "Payment QR updated", "QR upload failed", f);
    const uploadSignature = (f: File | undefined) => runUpload("signature", "settings/signature", "signatureUrl", "company.signatureUrl", "Signature updated", "Signature upload failed", f);
    const uploadLoginBg = (f: File | undefined) => runUpload("bg", "settings/login-bg", "loginBgUrl", "company.loginBgUrl", "Login background updated", "Background upload failed", f);

    const handleSave = async () => {
        // A brand / model renamed to nothing would be saved as a blank choice that every new challan then refuses
        // ("choose a brand"), so it is not saved.
        if (isTyre && (draft.tyre?.brands || []).some((b) => !String(b.label || "").trim() || (b.models || []).some((m) => !String(m.label || "").trim()))) {
            callAlertMsg("Every tyre brand and model needs a name (Tyre Catalog). Type a name or remove it, then save.", "error");
            return;
        }
        // Parts are renamed in place too: a blank name or the same name twice is not saved.
        if (isAutomobile) {
            const parts = draft.automobile?.parts || [];
            if (parts.some((p) => !String(p.label || "").trim())) {
                callAlertMsg("Every part needs a name (Parts Catalog). Type a name or remove it, then save.", "error");
                return;
            }
            const seen = new Set<string>();
            const twice = parts.find((p) => { const k = slugify(p.label.trim()); if (seen.has(k)) return true; seen.add(k); return false; });
            if (twice) {
                callAlertMsg(`${twice.label.trim()} is in the parts catalog twice. Give each part its own name, then save.`, "error");
                return;
            }
        }
        const wa = draft.whatsapp;
        const ownerDigits = String(wa?.ownerPhone || "").replace(/\D/g, "");
        if (waEnabled && wa && ((wa.ownerSummary && !ownerDigits) || (ownerDigits && ownerDigits.length !== 10))) {
            setOwnerPhoneError(wa.ownerSummary && !ownerDigits ? "Enter the owner's WhatsApp number for the daily summary" : "Enter a 10-digit mobile number");
            setActiveTab("whatsapp");
            callAlertMsg("Fix the owner's WhatsApp number (WhatsApp tab), then save.", "error");
            return;
        }
        setOwnerPhoneError("");
        const duplicate = isTyre ? catalogDuplicate(draft.tyre?.brands || []) : null;
        if (duplicate) {
            callAlertMsg(duplicate, "error");
            return;
        }
        try {
            setSaving(true);
            // whatsappEnabled is set by the super admin and is not part of what a company saves.
            const { whatsappEnabled: _omit, ...body } = draft;
            const res = await putData("settings", body);
            savedSnap.current = snap(draft);
            callAlertMsg(res.message || "Settings saved", "success");
            await refreshSettings();
        } catch (err: any) {
            callAlertMsg(err?.message || "Failed to save settings", "error");
        } finally {
            setSaving(false);
        }
    };

    // ---- Catalog helpers ----
    const priceableServices = draft.catalog.serviceTypes.filter((s) => !s.requiresComment);

    const addProduct = () => {
        if (!newProduct.trim()) return;
        const value = slugify(newProduct);
        if (draft.catalog.productTypes.some((p) => p.value === value)) return;
        set("catalog.productTypes", [...draft.catalog.productTypes, { label: newProduct.trim(), value }]);
        set(`catalog.priceMatrix.${value}`, {});
        set("bonus.mechanic.amountMatrix", { ...(draft.bonus.mechanic.amountMatrix || {}), [value]: {} });
        set("bonus.labour.amountMatrix", { ...(draft.bonus.labour.amountMatrix || {}), [value]: {} });
        setNewProduct("");
    };

    const removeProduct = (value: string) => {
        set("catalog.productTypes", draft.catalog.productTypes.filter((p) => p.value !== value));
        const matrix = { ...draft.catalog.priceMatrix };
        delete matrix[value];
        set("catalog.priceMatrix", matrix);
        const mech = { ...(draft.bonus.mechanic.amountMatrix || {}) };
        delete mech[value];
        set("bonus.mechanic.amountMatrix", mech);
        const lab = { ...(draft.bonus.labour.amountMatrix || {}) };
        delete lab[value];
        set("bonus.labour.amountMatrix", lab);
    };

    const addService = () => {
        if (!newService.trim()) return;
        const value = slugify(newService);
        if (draft.catalog.serviceTypes.some((s) => s.value === value)) return;
        set("catalog.serviceTypes", [...draft.catalog.serviceTypes, { label: newService.trim(), value }]);
        setNewService("");
    };

    const removeService = (value: string) => {
        set("catalog.serviceTypes", draft.catalog.serviceTypes.filter((s) => s.value !== value));
    };

    const setPrice = (product: string, service: string, price: string) => {
        set(`catalog.priceMatrix.${product}.${service}`, Number(price || 0));
    };

    // Bonus is in rupees only: each cell is a fixed ₹ per service line. The grid is rebuilt whole, since older settings
    // have no amountMatrix yet (their % matrix is no longer used).
    const setBonusAmount = (role: "mechanic" | "labour", product: string, service: string, amount: string) => {
        const grid = draft.bonus[role].amountMatrix || {};
        set(`bonus.${role}.amountMatrix`, { ...grid, [product]: { ...(grid[product] || {}), [service]: Math.max(Number(amount || 0), 0) } });
    };

    // Same grid pattern as the price matrix: cells are ₹ per service line.
    const bonusMatrixGrid = (role: "mechanic" | "labour") => (
        <div className="matrix-wrap">
            <table className="matrix">
                <thead>
                    <tr>
                        <th scope="col">{draft.labels.product}</th>
                        {priceableServices.map((s) => (
                            <th scope="col" key={s.value}>{s.label} (₹)</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {draft.catalog.productTypes.map((p) => (
                        <tr key={p.value}>
                            <th scope="row">{p.label}</th>
                            {priceableServices.map((s) => (
                                <td key={s.value}>
                                    <AffixInput
                                        type="number"
                                        className="num"
                                        prefix="₹"
                                        id={`bonus-${role}-${p.value}-${s.value}`}
                                        name={`bonus-${role}-${p.value}-${s.value}`}
                                        aria-label={`${role} bonus ₹ for ${p.label} ${s.label}`}
                                        min={0}
                                        step={10}
                                        placeholder="0"
                                        value={draft.bonus[role].amountMatrix?.[p.value]?.[s.value] || ""}
                                        onChange={(e) => setBonusAmount(role, p.value, s.value, e.target.value)}
                                    />
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );

    // ---- Automobile: parts catalog ----
    const addPart = () => {
        if (!newPartLabel.trim()) return;
        // A duplicate is judged by the names on screen: a renamed part keeps its old stored value, which used to make
        // adding a part under that old name do nothing at all. The new part then gets the next free value.
        if (auto.parts.some((p) => slugify(p.label.trim()) === slugify(newPartLabel.trim()))) {
            callAlertMsg(`${newPartLabel.trim()} is already in the parts catalog`, "error");
            return;
        }
        let value = slugify(newPartLabel);
        for (let n = 2; auto.parts.some((p) => p.value === value); n++) value = `${slugify(newPartLabel)}-${n}`;
        set("automobile.parts", [
            ...auto.parts,
            { label: newPartLabel.trim(), value, rate: Number(newPartRate || 0), ...(newPartUnit ? { unit: newPartUnit } : {}) },
        ]);
        setNewPartLabel(""); setNewPartRate(""); setNewPartUnit("");
    };

    const removePart = (value: string) => {
        set("automobile.parts", auto.parts.filter((p) => p.value !== value));
    };

    const updatePartField = (value: string, field: "label" | "rate" | "unit", fieldValue: string) => {
        set(
            "automobile.parts",
            auto.parts.map((p) =>
                p.value === value ? { ...p, [field]: field === "rate" ? Number(fieldValue || 0) : fieldValue } : p
            )
        );
    };

    const mechanics = draft.mechanics ?? [];
    const loginHighlights = draft.loginHighlights ?? [];

    const textField = (label: string, path: string, value: string, placeholder = "") => {
        const fieldId = `setting-${path.replace(/\./g, "-")}`;
        return (
            <Field label={label} htmlFor={fieldId}>
                <InputText id={fieldId} name={fieldId} value={value} placeholder={placeholder} onChange={(e) => set(path, e.target.value)} />
            </Field>
        );
    };

    const monthSelect = (id: string, value: number, onChange: (n: number) => void) => (
        <Field label="Bonus year starts in" htmlFor={id}>
            <select id={id} name={id} className="form-select" value={value} onChange={(e) => onChange(Number(e.target.value))}>
                {MONTHS.map((m, i) => (
                    <option key={m} value={i + 1}>{m}</option>
                ))}
            </select>
        </Field>
    );

    // Bonus is in rupees only.
    const rupeeField = (id: string, label: string, value: number | undefined, onChange: (n: number) => void) => (
        <Field label={label} htmlFor={id}>
            <AffixInput id={id} name={id} type="number" className="num" prefix="₹" min={0} step={10} value={value || ""} placeholder="0"
                onChange={(e) => onChange(Math.max(Number(e.target.value || 0), 0))} />
        </Field>
    );

    const invoiceSwitches = (prefix: string, base: string, inv: { showQr: boolean; showSignature: boolean }) => (
        <div className="form-grid">
            <Switch id={`${prefix}show-qr`} label="Show payment QR on invoice (requires UPI ID)" checked={!!inv.showQr}
                onChange={(v) => set(`${base}.showQr`, v)} />
            <Switch id={`${prefix}show-signature`} label="Show signature on invoice (requires a signature image)" checked={!!inv.showSignature}
                onChange={(v) => set(`${base}.showSignature`, v)} />
        </div>
    );

    // ---- Tabs ----
    const tabs: ReadonlyArray<readonly [TabId, string]> = isEngineering ? [
        ["company", "Company"],
        ["engCatalog", "Service Catalog"],
        ["engPeople", "Mechanics"],
        ["engBonus", "Bonus"],
        ["engInvoice", "Invoice"],
    ] : isTyre ? [
        ["company", "Company"],
        ["tyreCatalog", "Tyre Catalog"],
        ["tyreInvoice", "Labels & Challan"],
    ] : isAutomobile ? [
        ["company", "Company"],
        ["catalog", "Parts Catalog"],
        ["people", `${auto.labels.agent} & ${auto.labels.worker}`],
        ["bonus", "Bonus"],
        ["invoice", "Labels & Invoice"],
        ["salary", "Salary"],
    ] : [
        ["company", "Company"],
        ["catalog", "Catalog & Pricing"],
        ["people", `${draft.labels.agent} & ${draft.labels.worker}`],
        ["bonus", "Bonus"],
        ["invoice", "Invoice"],
        ["salary", "Salary"],
    ];

    const waTab: ReadonlyArray<readonly [TabId, string]> = waEnabled ? [["whatsapp", "WhatsApp"]] : [];
    // Tyre bills carry no part, unit or mechanic names, so there is nothing to fix there.
    const namesTab: ReadonlyArray<readonly [TabId, string]> = isTyre ? [] : [["names", "Fix names"]];
    const allTabs = [...tabs, ...waTab, ...namesTab];

    // ---- Branding preview (rendered from the same buildBrand() the app uses) ----
    const primary = draft.branding.primaryColor;
    const [themePref] = useThemePref();
    const brand = buildBrand(primary, resolveTheme(themePref));
    const adjusted = brand.solid.toUpperCase() !== (primary || "").toUpperCase();
    const previewVars = {
        "--brand-solid": brand.solid,
        "--on-brand": brand.onBrand,
        "--brand-hover": brand.hover,
        "--brand-50": brand.scale[50],
        "--brand-text": brand.brandText,
        "--brand-solid-border": brand.solidBorder,
    } as React.CSSProperties;

    const agentLabel = isAutomobile ? auto.labels.agent : isTyre ? draft.tyre.labels.agent : draft.labels.agent;
    const workerLabel = isAutomobile ? auto.labels.worker : isTyre ? draft.tyre.labels.worker : draft.labels.worker;

    const saveButton = (
        <button type="button" className="btn btn-primary" onClick={handleSave} disabled={saving || settingsLoading || !settingsLoaded || anyUploading}>
            <BtnSpinner show={saving} />
            {saving ? "Saving..." : "Save All Settings"}
        </button>
    );

    return (
        <>
            <PageHeader title="Settings" primary={saveButton} />
            {!settingsLoading && !settingsLoaded && (
                <div className="mb-3">
                    <Callout tone="error" title="Couldn't load your settings">
                        Saving is turned off so the defaults shown here can't overwrite your real settings.{" "}
                        <button type="button" className="btn btn-link p-0 align-baseline" onClick={() => refreshSettings()}>Try again</button>
                    </Callout>
                </div>
            )}

            {/* Tabbed sections: Save All Settings persists every tab at once. */}
            <div className="settings-nav">
                {phone ? (
                    <Field label="Section" htmlFor="settings-section">
                        <select id="settings-section" className="form-select" value={activeTab} onChange={(e) => setActiveTab(e.target.value as TabId)}>
                            {allTabs.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                        </select>
                    </Field>
                ) : (
                    <TabsScroll>
                        <SegmentedControl<TabId>
                            label="Settings sections"
                            value={activeTab}
                            onChange={setActiveTab}
                            options={allTabs.map(([value, label]) => ({ value, label }))}
                        />
                    </TabsScroll>
                )}
            </div>

            <div className="card-stack" role="tabpanel">
                {/* ---- Company ---- */}
                {activeTab === "company" && (
                    <>
                        {serverProblem && <Callout tone="warning">{serverProblem}</Callout>}
                        <SectionCard title="Company profile" subtitle="Shown on printed bills, the sign-in page and reports.">
                            <div className="form-grid">
                                {textField("Company name", "company.name", draft.company.name)}
                                {textField("Address", "company.address", draft.company.address)}
                                {textField("Phone 1", "company.phone1", draft.company.phone1)}
                                {textField("Phone 2", "company.phone2", draft.company.phone2)}
                                {textField("UPI ID (for payment QR)", "company.upiId", draft.company.upiId, "e.g. 7708093151@ybl")}
                                {textField("Payment display text", "company.upiDisplay", draft.company.upiDisplay, "e.g. PhonePe 77080 93151")}
                            </div>
                            <div className="settings-uploads">
                                <div>
                                    <Upload id="upload-logo" brokenHint={brokenHint} label="Business logo" hint="PNG, JPG, SVG or WebP, up to 1 MB."
                                        accept={IMAGE_ACCEPT} previewUrl={resolveLogo(draft.company.logoUrl)} uploading={!!uploading.logo}
                                        emptyText="No logo uploaded" onFile={uploadLogo} onRemove={() => setConfirmRemove({ key: "logo", kind: "logo", path: "company.logoUrl", label: "business logo" })} />
                                </div>
                                <div>
                                    <Upload id="upload-qr" brokenHint={brokenHint} label="Payment QR (printed on the bill)" hint="PNG, JPG, SVG or WebP."
                                        accept={IMAGE_ACCEPT} previewUrl={resolveLogo(draft.company.qrUrl)} uploading={!!uploading.qr}
                                        emptyText="No QR uploaded" onFile={uploadQr} onRemove={() => setConfirmRemove({ key: "qr", kind: "qr", path: "company.qrUrl", label: "payment QR" })} />
                                    <span className="field-help">Upload your UPI/payment QR image. If set, it's printed on the invoice instead of the auto-generated one.</span>
                                </div>
                                <div>
                                    <Upload id="upload-signature" brokenHint={brokenHint} label="Authorised signature (printed on the bill)" hint="PNG, JPG, SVG or WebP, up to 1 MB."
                                        accept={IMAGE_ACCEPT} previewUrl={resolveLogo(draft.company.signatureUrl)} uploading={!!uploading.signature}
                                        emptyText="No signature uploaded" onFile={uploadSignature} onRemove={() => setConfirmRemove({ key: "signature", kind: "signature", path: "company.signatureUrl", label: "signature" })} />
                                    <span className="field-help">Upload a signature image (png with transparency works best, ≤1MB). It's printed above "Authorised signatory" when enabled in Invoice Options below.</span>
                                </div>
                                <div>
                                    <Upload id="upload-login-bg" brokenHint={brokenHint} label="Login background (shown on your login page)" hint="PNG, JPG or WebP, up to 4 MB."
                                        accept="image/png,image/jpeg,image/webp" previewUrl={resolveLogo(draft.company.loginBgUrl)} uploading={!!uploading.bg}
                                        cover emptyText="Using default background" onFile={uploadLoginBg} onRemove={() => setConfirmRemove({ key: "bg", kind: "login-bg", path: "company.loginBgUrl", label: "login background" })} />
                                    <span className="field-help">Upload a full-screen background image (png/jpeg/webp, ≤4MB) for your branded login page. Your brand colours are layered over it automatically.</span>
                                </div>
                            </div>
                        </SectionCard>

                        <SectionCard title="Branding" subtitle="Pick the colours used across the app, printed documents and your sign-in screen.">
                            <div className="form-grid settings-colors">
                                <ColorField id="primary-color" label="Primary color" value={draft.branding.primaryColor}
                                    onChange={(v) => set("branding.primaryColor", v)} />
                                <ColorField id="accent-color" label="Accent color" value={draft.branding.accentColor}
                                    onChange={(v) => set("branding.accentColor", v)} />
                                <ColorField id="login-text-color" label="Login text color" value={draft.branding.loginTextColor || DEFAULT_LOGIN_TEXT}
                                    onChange={(v) => set("branding.loginTextColor", v)} />
                            </div>
                            <div className="brand-preview" style={previewVars} aria-label="Brand preview">
                                <button type="button" className="btn btn-primary" tabIndex={-1}>Primary button</button>
                                <span className="sidebar-item is-active brand-preview-nav"><Icons iconName="grid" className="sidebar-icon" />Active menu item</span>
                                <Badge tone="brand">Badge</Badge>
                            </div>
                            {adjusted && <p className="t-xs t-muted mt-2 mb-0">Adjusted slightly for readability.</p>}
                            <span className="field-help">
                                Primary drives the app theme and printed documents; accent drives the login screen highlights; login text color sets your company name's color on the sign-in screen.
                            </span>
                        </SectionCard>

                        <SectionCard title="Login highlight lines" subtitle="Short lines that fade in and out over your login background.">
                            <ChipInput id="login-highlights" label="Login highlight lines" values={loginHighlights}
                                onChange={(v) => set("loginHighlights", v)} placeholder="Type a short line and press Enter" />
                            <span className="field-help">Short lines that fade in and out over your login background. Leave empty to use the defaults.</span>
                        </SectionCard>
                    </>
                )}

                {/* ---- Automobile: Parts Catalog ---- */}
                {activeTab === "catalog" && isAutomobile && (
                    <>
                        <SectionCard title="Parts catalog" subtitle="Parts you sell, with a default rate. Track their stock under Inventory.">
                            <div className="settings-add-row">
                                <Field label="Part name" htmlFor="new-part-label">
                                    <InputText id="new-part-label" value={newPartLabel} placeholder="e.g. Engine Oil 15W40"
                                        onChange={(e) => setNewPartLabel(e.target.value)} />
                                </Field>
                                <Field label="Unit" htmlFor="new-part-unit">
                                    <select id="new-part-unit" className="form-select" value={newPartUnit} onChange={(e) => setNewPartUnit(e.target.value)}>
                                        <option value="">—</option>
                                        {autoUnits.map((u) => <option key={u} value={u}>{u}</option>)}
                                    </select>
                                </Field>
                                <Field label="Default rate (₹)" htmlFor="new-part-rate">
                                    <InputText id="new-part-rate" type="number" className="num" value={newPartRate} placeholder="e.g. 450"
                                        onChange={(e) => setNewPartRate(e.target.value)} />
                                </Field>
                                <button type="button" className="btn btn-primary" onClick={addPart}>
                                    <Icons iconName="plus-circle" />Add
                                </button>
                            </div>

                            <div className="matrix-wrap mt-3">
                                <table className="matrix matrix-parts">
                                    <thead>
                                        <tr>
                                            <th scope="col">Part name</th>
                                            <th scope="col">Unit</th>
                                            <th scope="col">Rate (₹)</th>
                                            <th scope="col"><span className="visually-hidden">Actions</span></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {auto.parts.map((p) => (
                                            <tr key={p.value}>
                                                <th scope="row">
                                                    <input type="text" className="form-control" aria-label={`${p.label} name`} value={p.label}
                                                        onChange={(e) => updatePartField(p.value, "label", e.target.value)} />
                                                </th>
                                                <td>
                                                    <select className="form-select" aria-label={`${p.label} unit`} value={p.unit || ""}
                                                        onChange={(e) => updatePartField(p.value, "unit", e.target.value)}>
                                                        <option value="">—</option>
                                                        {[...autoUnits, ...(p.unit && !autoUnits.includes(p.unit) ? [p.unit] : [])].map((u) => <option key={u} value={u}>{u}</option>)}
                                                    </select>
                                                </td>
                                                <td>
                                                    <AffixInput prefix="₹" type="number" className="num" aria-label={`${p.label} rate`} value={p.rate}
                                                        onChange={(e) => updatePartField(p.value, "rate", e.target.value)} />
                                                </td>
                                                <td className="matrix-actions">
                                                    <button type="button" className="btn btn-icon is-danger" aria-label={`Remove ${p.label}`} onClick={() => removePart(p.value)}>
                                                        <Icons iconName="delete" />
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                        {!auto.parts.length && (
                                            <tr><td colSpan={4} className="t-muted text-center py-3">No parts yet</td></tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                            <span className="field-help">
                                Picking a part on the bill form auto-fills its unit and rate; one-off items can still be typed freely.
                            </span>
                        </SectionCard>
                        <SectionCard title="Units" subtitle="Units to pick on each bill line, e.g. pcs, set, L. Printed next to the quantity.">
                            <ChipInput id="unit-list" label="Units" values={autoUnits} onChange={(v) => set("automobile.units", v)} />
                        </SectionCard>
                    </>
                )}

                {/* ---- Catalog & Prices ---- */}
                {activeTab === "catalog" && !isAutomobile && (
                    <SectionCard title="Catalog and price matrix" subtitle="Products, service types and the price of each combination.">
                        <div className="form-grid">
                            <Field label={`Add ${draft.labels.product}`} htmlFor="new-product">
                                <div className="d-flex gap-2">
                                    <InputText id="new-product" value={newProduct} placeholder="e.g. BS-VII"
                                        onChange={(e) => setNewProduct(e.target.value)} />
                                    <button type="button" className="btn btn-primary" onClick={addProduct}>
                                        <Icons iconName="plus-circle" />Add
                                    </button>
                                </div>
                            </Field>
                            <Field label="Add service type" htmlFor="new-service">
                                <div className="d-flex gap-2">
                                    <InputText id="new-service" value={newService} placeholder="e.g. Pressure Test"
                                        onChange={(e) => setNewService(e.target.value)} />
                                    <button type="button" className="btn btn-primary" onClick={addService}>
                                        <Icons iconName="plus-circle" />Add
                                    </button>
                                </div>
                            </Field>
                        </div>

                        <div className="matrix-wrap mt-3">
                            <table className="matrix">
                                <thead>
                                    <tr>
                                        <th scope="col">{draft.labels.product}</th>
                                        {priceableServices.map((s: CatalogOption) => (
                                            <th scope="col" key={s.value}>
                                                <div className="matrix-th">
                                                    <span>{s.label}</span>
                                                    <button type="button" className="btn btn-icon" aria-label={`Remove ${s.label}`} onClick={() => removeService(s.value)}>
                                                        <Icons iconName="x" />
                                                    </button>
                                                </div>
                                            </th>
                                        ))}
                                        <th scope="col"><span className="visually-hidden">Actions</span></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {draft.catalog.productTypes.map((p) => (
                                        <tr key={p.value}>
                                            <th scope="row">{p.label}</th>
                                            {priceableServices.map((s) => (
                                                <td key={s.value}>
                                                    <AffixInput
                                                        prefix="₹"
                                                        type="number"
                                                        className="num"
                                                        id={`price-${p.value}-${s.value}`}
                                                        name={`price-${p.value}-${s.value}`}
                                                        aria-label={`${p.label} ${s.label} price`}
                                                        value={draft.catalog.priceMatrix[p.value]?.[s.value] ?? ""}
                                                        onChange={(e) => setPrice(p.value, s.value, e.target.value)}
                                                    />
                                                </td>
                                            ))}
                                            <td className="matrix-actions">
                                                <button type="button" className="btn btn-icon is-danger" aria-label={`Remove ${p.label}`} onClick={() => removeProduct(p.value)}>
                                                    <Icons iconName="delete" />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <span className="field-help">
                            Service types with a comment box (e.g. "Other") are priced manually per bill and don't appear in the matrix.
                        </span>
                    </SectionCard>
                )}

                {/* ---- People ---- */}
                {activeTab === "people" && (
                    <>
                        <SectionCard title={`${agentLabel} list`} subtitle={`Drag to reorder, or use the chip menu.`}>
                            <ChipInput id="mechanic-list" label={`${agentLabel} list`} values={mechanics} onChange={(v) => set("mechanics", v)}
                                placeholder="Type a name and press Enter" />
                            <span className="field-help">Used as the source for the {agentLabel.toLowerCase()} dropdown in the bill form and filters.</span>
                        </SectionCard>
                        <SectionCard title={`${workerLabel} list`} subtitle="Drag to reorder, or use the chip menu.">
                            <ChipInput id="labour-list" label={`${workerLabel} list`} values={draft.labour} onChange={(v) => set("labour", v)}
                                placeholder="Type a name and press Enter" />
                        </SectionCard>
                    </>
                )}

                {/* ---- Automobile: ₹ per bill Bonus ---- */}
                {activeTab === "bonus" && isAutomobile && (
                    <SectionCard title="Bonus configuration" subtitle="A fixed amount per bill.">
                        <div className="form-grid settings-three">
                            {rupeeField("auto-mech-amt", `${auto.labels.agent} bonus per bill`, auto.bonus.mechanicAmount,
                                (n) => set("automobile.bonus.mechanicAmount", n))}
                            {rupeeField("auto-labour-amt", `${auto.labels.worker} bonus per bill (shared)`, auto.bonus.labourAmount,
                                (n) => set("automobile.bonus.labourAmount", n))}
                            {monthSelect("auto-year-start-month", auto.bonus.yearStartMonth, (n) => set("automobile.bonus.yearStartMonth", n))}
                        </div>
                        <span className="field-help">
                            {auto.labels.agent} bonus settles yearly; {auto.labels.worker.toLowerCase()} bonus settles daily and is split equally
                            among the workers listed on each bill. Each bill with a total earns these fixed amounts, paid in proportion
                            to the amount collected.
                        </span>
                    </SectionCard>
                )}

                {/* ---- Bonus (radiator) ---- */}
                {activeTab === "bonus" && !isAutomobile && (() => {
                    // Each role: a fixed ₹ per service line (grid) or a fixed ₹ per bill. Rupees only; an older "percent" mode
                    // (or none) is shown and saved as ₹ per service.
                    const modeSwitch = (role: "mechanic" | "labour") => (
                        <Field label="Bonus type" labelId={`${role}-mode-label`}>
                            <SegmentedControl<"line" | "amount">
                                label={`${role === "mechanic" ? "Mechanic" : draft.labels.worker} bonus type`}
                                radio
                                full
                                options={[{ value: "line", label: "₹ per service" }, { value: "amount", label: "₹ per bill" }]}
                                value={draft.bonus[role].mode === "amount" ? "amount" : "line"}
                                onChange={(v) => set(`bonus.${role}.mode`, v)}
                            />
                        </Field>
                    );
                    const amountField = (role: "mechanic" | "labour", label: string) => (
                        <Field label={label} htmlFor={`${role}-bonus-amt`}>
                            <AffixInput id={`${role}-bonus-amt`} name={`${role}-bonus-amt`} type="number" className="num" prefix="₹" min={0} step={10}
                                value={draft.bonus[role].amount || ""} placeholder="0"
                                onChange={(e) => set(`bonus.${role}.amount`, Math.max(Number(e.target.value || 0), 0))} />
                        </Field>
                    );
                    const mechFixed = draft.bonus.mechanic.mode === "amount";
                    const labFixed = draft.bonus.labour.mode === "amount";
                    return (
                        <>
                            <SectionCard title="Mechanic bonus" subtitle={mechFixed
                                ? "Settled yearly. A fixed amount per bill, paid in proportion to the amount collected on the bill."
                                : "Settled yearly. A fixed amount for each service line on the bill, paid in proportion to the amount collected."}>
                                <div className="form-grid settings-three mb-3">
                                    {modeSwitch("mechanic")}
                                    {mechFixed && amountField("mechanic", "Mechanic bonus per bill")}
                                </div>
                                {!mechFixed && bonusMatrixGrid("mechanic")}
                                <div className="form-grid settings-three mt-3">
                                    {!mechFixed && rupeeField("mech-default-amt", "Default ₹ per service (Other / unmatched)", draft.bonus.mechanic.defaultAmount,
                                        (n) => set("bonus.mechanic.defaultAmount", n))}
                                    {monthSelect("year-start-month", draft.bonus.mechanic.yearStartMonth, (n) => set("bonus.mechanic.yearStartMonth", n))}
                                </div>
                            </SectionCard>
                            <SectionCard title={`${draft.labels.worker} bonus`} subtitle={labFixed
                                ? "Settled daily. A fixed amount per bill, split equally among the workers on the bill."
                                : "Settled daily. A fixed amount for each service line, split equally among the workers on the bill."}>
                                <div className="form-grid settings-three mb-3">
                                    {modeSwitch("labour")}
                                    {labFixed && amountField("labour", `${draft.labels.worker} bonus per bill (shared)`)}
                                </div>
                                {!labFixed && (
                                    <>
                                        {bonusMatrixGrid("labour")}
                                        <div className="form-grid settings-three mt-3">
                                            {rupeeField("labour-default-amt", "Default ₹ per service (Other / unmatched)", draft.bonus.labour.defaultAmount,
                                                (n) => set("bonus.labour.defaultAmount", n))}
                                        </div>
                                    </>
                                )}
                            </SectionCard>
                            <span className="field-help">Bills with a zero total earn nothing. After changing the bonus, use Recalculate on the Bonus page to re-price bills that are not paid out yet.</span>
                        </>
                    );
                })()}

                {/* ---- Automobile: Labels & Invoice ---- */}
                {activeTab === "invoice" && isAutomobile && (
                    <>
                        <SectionCard title="Field labels" subtitle="Rename the fields shown on bill forms and lists.">
                            <div className="form-grid">
                                {textField("Vehicle number label", "automobile.labels.vehicleNo", auto.labels.vehicleNo, "Vehicle Number")}
                                {textField("Customer label", "automobile.labels.customer", auto.labels.customer, "Customer Name")}
                                {textField("Agent label", "automobile.labels.agent", auto.labels.agent, "Mechanic")}
                                {textField("Worker label", "automobile.labels.worker", auto.labels.worker, "Labour")}
                            </div>
                        </SectionCard>
                        <SectionCard title="Invoice options" subtitle="Title, footer and extras printed on every invoice.">
                            <div className="form-grid">
                                {textField("Bill title", "automobile.invoice.billTitle", auto.invoice.billTitle, "CASH / CREDIT BILL")}
                                {textField("Footer note", "automobile.invoice.footerNote", auto.invoice.footerNote)}
                            </div>
                            <div className="mt-3">{invoiceSwitches("auto-", "automobile.invoice", auto.invoice)}</div>
                        </SectionCard>
                    </>
                )}

                {/* ---- Labels & Invoice (radiator) ---- */}
                {activeTab === "invoice" && !isAutomobile && (
                    <>
                        <SectionCard title="Field labels" subtitle="Rename the fields shown on bill forms and lists.">
                            <div className="form-grid">
                                {textField("Vehicle number label", "labels.vehicleNo", draft.labels.vehicleNo, "Truck Number")}
                                {textField("Party / customer label", "labels.party", draft.labels.party, "Lorry Address")}
                                {textField("Agent label", "labels.agent", draft.labels.agent, "Mechanic Name")}
                                {textField("Product label", "labels.product", draft.labels.product, "Radiator Model")}
                                {textField("Worker label", "labels.worker", draft.labels.worker, "Labour Name")}
                            </div>
                        </SectionCard>
                        <SectionCard title="Invoice options" subtitle="Title, footer and extras printed on every invoice.">
                            <div className="form-grid">
                                {textField("Bill title", "invoice.billTitle", draft.invoice.billTitle, "CASH / CREDIT BILL")}
                                {textField("Footer note", "invoice.footerNote", draft.invoice.footerNote)}
                            </div>
                            <div className="mt-3">{invoiceSwitches("", "invoice", draft.invoice)}</div>
                        </SectionCard>
                    </>
                )}

                {/* ---- Salary (applies to every non-engineering tenant) ---- */}
                {activeTab === "salary" && (
                    <>
                        <SectionCard title="Salary defaults" subtitle="How net salary is worked out for each pay period.">
                            <div className="form-grid settings-three">
                                <Field label="Pay cycle" htmlFor="salary-pay-cycle">
                                    <select id="salary-pay-cycle" className="form-select" value={draft.salary.payCycle}
                                        onChange={(e) => set("salary.payCycle", e.target.value)}>
                                        <option value="monthly">Monthly</option>
                                    </select>
                                </Field>
                                <Field label="Working day rule" htmlFor="salary-working-day-rule">
                                    <select id="salary-working-day-rule" className="form-select" value={draft.salary.workingDayRule}
                                        onChange={(e) => set("salary.workingDayRule", e.target.value)}>
                                        <option value="allDays">Every calendar day</option>
                                        <option value="excludeWeeklyOff">Exclude a weekly off day</option>
                                    </select>
                                </Field>
                                {draft.salary.workingDayRule === "excludeWeeklyOff" && (
                                    <Field label="Weekly off day" htmlFor="salary-weekly-off-day">
                                        <select id="salary-weekly-off-day" className="form-select" value={draft.salary.weeklyOffDay}
                                            onChange={(e) => set("salary.weeklyOffDay", Number(e.target.value))}>
                                            {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => (
                                                <option key={d} value={i}>{d}</option>
                                            ))}
                                        </select>
                                    </Field>
                                )}
                            </div>
                            <span className="field-help">
                                Working days control the salary formula: net = base salary × present days / working days
                                in the settlement period. Applies identically to radiator, automobile and tyre tenants.
                            </span>
                        </SectionCard>
                        <SectionCard title="Payslip" subtitle="Heading and footer printed on each payslip.">
                            <div className="form-grid">
                                {textField("Payslip title", "salary.payslip.title", draft.salary.payslip.title, "SALARY SLIP")}
                                {textField("Payslip footer note", "salary.payslip.footerNote", draft.salary.payslip.footerNote)}
                            </div>
                        </SectionCard>
                    </>
                )}

                {/* ---- WhatsApp (only when the super admin has enabled it) ---- */}
                {waEnabled && activeTab === "whatsapp" && (
                    <>
                        <SectionCard title="WhatsApp connection" subtitle="Set up by your administrator. Bills and receipts go from this number.">
                            {waState === "loading" && !waStatus && <p className="t-muted m-0">Loading…</p>}
                            {waState === "error" && (
                                <Callout tone="error" title="Couldn't load WhatsApp status">
                                    <button type="button" className="btn btn-link p-0 align-baseline" onClick={loadWaStatus}>Try again</button>
                                </Callout>
                            )}
                            {waStatus && (
                                <div className="d-grid gap-2">
                                    <dl className="kv-list">
                                        <div><dt>Number</dt><dd>{waStatus.displayPhone || "—"}</dd></div>
                                        <div><dt>Verified name</dt><dd>{waStatus.verifiedName || "—"}</dd></div>
                                    </dl>
                                    <ul className="list-unstyled d-grid gap-2 m-0">
                                        {Object.entries(waStatus.templates || {}).map(([name, t]) => (
                                            <li key={name} className="d-flex flex-wrap align-items-center gap-2">
                                                <span className="flex-grow-1">{WA_TEMPLATE_LABELS[name] || name}</span>
                                                <Badge tone={WA_TONE[t.status] || "neutral"} dot>{t.status}</Badge>
                                                {t.reason && <span className="t-sm t-muted w-100">{t.reason}</span>}
                                            </li>
                                        ))}
                                    </ul>
                                    <span className="field-help">A message type sends only after its template is approved.</span>
                                </div>
                            )}
                        </SectionCard>
                        <SectionCard title="What to send" subtitle="Each message type is yours to switch on or off. Save All Settings to apply.">
                            <div className="form-grid">
                                <Switch id="wa-bill-tick" label="Tick 'Send on WhatsApp' by default when saving a bill" checked={!!draft.whatsapp.billDefaultTick}
                                    onChange={(v) => set("whatsapp.billDefaultTick", v)} />
                                <Switch id="wa-receipt" label="Send a payment receipt" checked={!!draft.whatsapp.receipt}
                                    onChange={(v) => set("whatsapp.receipt", v)} />
                                <Switch id="wa-receipt-pdf" label="Attach the updated bill PDF to receipts" checked={!!draft.whatsapp.receiptPdf}
                                    disabled={!draft.whatsapp.receipt} onChange={(v) => set("whatsapp.receiptPdf", v)} />
                                <Switch id="wa-summary" label="Daily summary to owner" checked={!!draft.whatsapp.ownerSummary}
                                    onChange={(v) => set("whatsapp.ownerSummary", v)} />
                            </div>
                            <div className="form-grid mt-3">
                                <Field label="Owner's WhatsApp number" htmlFor="wa-owner-phone" required={!!draft.whatsapp.ownerSummary} error={ownerPhoneError}
                                    help="10-digit mobile number">
                                    <input id="wa-owner-phone" className={`form-control${ownerPhoneError ? " is-invalid" : ""}`} inputMode="numeric" maxLength={10}
                                        value={draft.whatsapp.ownerPhone || ""}
                                        onChange={(e) => { setOwnerPhoneError(""); set("whatsapp.ownerPhone", e.target.value.replace(/\D/g, "").slice(0, 10)); }} />
                                </Field>
                                <Field label="Summary time" htmlFor="wa-summary-time">
                                    <input id="wa-summary-time" type="time" className="form-control" value={draft.whatsapp.summaryTime || "20:00"}
                                        onChange={(e) => set("whatsapp.summaryTime", e.target.value)} />
                                </Field>
                            </div>
                            <p className="t-sm t-muted mt-3 mb-0">
                                {draft.company.phone1?.trim()
                                    ? <>When a customer replies, they get an automatic answer asking them to call <strong className="t-strong">{draft.company.phone1}</strong>.</>
                                    : <>When a customer replies, they get an automatic answer with your Company phone 1. Set Company › Phone 1 first.</>}
                            </p>
                            <div className="mt-3">
                                <button type="button" className="btn btn-secondary" onClick={sendWaTest} disabled={waTesting || dirty}>
                                    <BtnSpinner show={waTesting} />Send test message to owner
                                </button>
                                {dirty && <span className="field-help d-block">Save your changes first. The test uses the saved number.</span>}
                            </div>
                        </SectionCard>
                    </>
                )}

                {/* ---- Tyre tenants only ---- */}
                {isTyre && activeTab === "tyreCatalog" && <TyreCatalogTab tyre={draft.tyre} set={set} />}
                {isTyre && activeTab === "tyreInvoice" && <TyreInvoiceTab tyre={draft.tyre} set={set} />}

                {/* ---- Engineering tenants only ---- */}
                {isEngineering && draft.engineering && activeTab === "engCatalog" && (
                    <EngCatalogTab eng={draft.engineering} set={set} />
                )}

                {isEngineering && activeTab === "engPeople" && (
                    <SectionCard title="Mechanic list" subtitle="Drag to reorder, or use the chip menu.">
                        <ChipInput id="mechanic-list" label="Mechanic list" values={mechanics} onChange={(v) => set("mechanics", v)}
                            placeholder="Type a name and press Enter" />
                        <span className="field-help">Used as the source for the mechanic dropdown in the service form.</span>
                    </SectionCard>
                )}

                {isEngineering && draft.engineering && activeTab === "engBonus" && (
                    <SectionCard title="Mechanic bonus" subtitle="A fixed amount per bill.">
                        <div className="form-grid settings-three">
                            {rupeeField("eng-mech-amt", "Mechanic bonus per bill", draft.engineering.bonus?.mechanicAmount,
                                (n) => set("engineering.bonus", { ...(draft.engineering.bonus || {}), mechanicAmount: n }))}
                        </div>
                        <span className="field-help">
                            Each bill with a total earns its mechanic this fixed amount. It becomes payable in proportion to the amount collected.
                            Bonus settles once a year; the year starts in the month set under Service Catalog<Icons iconName="chevron-right" className="icon-14 mx-1" />
                            Financial year. After changing the bonus, use Recalculate on the Bonus page to re-price existing bills.
                        </span>
                    </SectionCard>
                )}

                {isEngineering && draft.engineering?.invoice && activeTab === "engInvoice" && (
                    <SectionCard title="Invoice options" subtitle="Title, footer and extras printed on every invoice.">
                        <div className="form-grid">
                            {textField("Bill title", "engineering.invoice.billTitle", draft.engineering.invoice.billTitle, "CASH / CREDIT BILL")}
                            {textField("Footer note", "engineering.invoice.footerNote", draft.engineering.invoice.footerNote)}
                            {textField("GST No (printed under your address)", "engineering.invoice.gstNo", draft.engineering.invoice.gstNo || "", "e.g. 33ABCDE1234F1Z5")}
                            <Field label="Company name size on the bill" htmlFor="eng-title-size">
                                <select id="eng-title-size" className="form-select" value={draft.engineering.invoice.titleSize || "medium"}
                                    onChange={(e) => set("engineering.invoice.titleSize", e.target.value)}>
                                    <option value="small">Small</option>
                                    <option value="medium">Medium</option>
                                    <option value="large">Large</option>
                                </select>
                            </Field>
                            {textField("Owner name", "engineering.invoice.ownerName", draft.engineering.invoice.ownerName || "", "e.g. R. Kumar")}
                        </div>
                        <div className="form-grid mt-3">
                            {(["cgstRate", "sgstRate"] as const).map((k) => {
                                const id = `eng-gst-${k}`;
                                const v = draft.engineering.gst?.[k];
                                return (
                                    <Field key={k} label={`${k === "cgstRate" ? "CGST" : "SGST"} rate for GST bills`} htmlFor={id}
                                        help={k === "cgstRate" ? "A bill marked as a GST bill starts with these rates; its amounts can still be changed on the bill." : undefined}>
                                        <AffixInput id={id} name={id} type="number" inputMode="decimal" className="num" suffix="%" min={0} max={100} step={0.5}
                                            value={v === undefined || v === null ? 9 : v}
                                            onChange={(e) => set(`engineering.gst.${k}`, e.target.value === "" ? 0 : Math.min(Math.max(Number(e.target.value) || 0, 0), 100))} />
                                    </Field>
                                );
                            })}
                        </div>
                        <div className="mt-3">{invoiceSwitches("eng-", "engineering.invoice", draft.engineering.invoice)}</div>
                        <div className="form-grid mt-3">
                            <Switch id="eng-show-owner" label={'Print owner name on the bill ("Prop: <name>" under the company name)'} checked={!!draft.engineering.invoice.showOwner}
                                onChange={(v) => set("engineering.invoice.showOwner", v)} />
                        </div>
                    </SectionCard>
                )}
                {activeTab === "names" && !isTyre && (
                    <FixNamesTab blocked={dirty} onRenamed={async () => { seeded.current = false; await refreshSettings(); }} />
                )}
            </div>

            <FormFooter>
                {dirty && <span className="me-auto" role="status"><Badge tone="warning" dot>Unsaved changes</Badge> <span className="t-sm t-muted">Press Save All Settings to keep them</span></span>}
                {saveButton}
            </FormFooter>

            <ConfirmDialog
                open={!!confirmRemove}
                title={`Remove the ${confirmRemove?.label}?`}
                message="The image is deleted now; Save isn't needed and it can't be undone (you can upload it again)."
                confirmLabel="Remove"
                onConfirm={() => { if (confirmRemove) removeAsset(confirmRemove.key, confirmRemove.kind, confirmRemove.path); setConfirmRemove(null); }}
                onCancel={() => setConfirmRemove(null)}
            />
        </>
    );
};

export default SettingsPage;
