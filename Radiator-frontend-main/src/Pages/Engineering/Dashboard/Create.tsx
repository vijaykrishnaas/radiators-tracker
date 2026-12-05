import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import Icons from "../../../Components/Icons";
import InputText from "../../../Components/InputText";
import Selector from "../../../Components/Selector";
import ItemMultiSelect from "../Components/ItemMultiSelect";
import { getData, postData, putData } from "../../../Services/ApiServices";
import { useAlertMsg } from "../../../Services/AllServices";
import { useSettings } from "../../../Context/SettingsContext";
import { money, today } from "../../../Utils/format";
import { PageHeader, Field, FormFooter, CardHead, SkeletonRows } from "../../../Components/ui/Basics";
import { AffixInput } from "../../../Components/ui/Inputs";
import { ConfirmDialog } from "../../../Components/ui/Modal";
import { WaStatusLine, WaTick } from "../../../Components/WhatsAppStatus";
import { fetchBill, useWaTick, useWhatsAppSend } from "../../../Utils/whatsapp";
import { defaultRate, isOffered, round2, type EngBill } from "../types";

// Cost prices never appear on the bill form: catalog items take their cost from Settings on save, "Other" has none.
type Row = { item: string; label: string; comment: string; requiresComment: boolean; qty: string; rate: string };
type Card = { key: number; type: string; bsModel: string; rows: Row[] };

let keySeq = 1;
const newCard = (type = "", bsModel = ""): Card => ({ key: keySeq++, type, bsModel, rows: [] });

const EngCreate = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { id } = useParams();
    const { settings } = useSettings();
    const { callAlertMsg } = useAlertMsg();
    const eng = settings.engineering;
    const serviceTypes = eng?.serviceTypes || [];
    const bsModels = eng?.bsModels || [];

    const isView = location.pathname.includes("/view/");
    const isEdit = !!id && !isView;

    const [loading, setLoading] = useState(false);          // submit in flight
    const [loadingRecord, setLoadingRecord] = useState(!!id); // edit/view record being fetched
    const [lookingUp, setLookingUp] = useState(false);
    const [filledNote, setFilledNote] = useState(false);
    const [discardOpen, setDiscardOpen] = useState(false);
    const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const [billDate, setBillDate] = useState(today());
    const [vehicleNo, setVehicleNo] = useState("");
    const [lorryAddress, setLorryAddress] = useState("");
    const [mechanic, setMechanic] = useState("");
    const [phone, setPhone] = useState("");
    const [cards, setCards] = useState<Card[]>([newCard()]);
    // One BS model for the whole bill (header select). Cards still carry it so the saved payload shape is unchanged.
    const [billBs, setBillBs] = useState("");
    const [discount, setDiscount] = useState("");
    // GST bill (off by default): rates start from Settings; an amount typed by hand is kept (override) until "Recalculate".
    const gstDefaults = settings.engineering?.gst || {};
    const [gstOn, setGstOn] = useState(false);
    const [gstRates, setGstRates] = useState({ cgst: String(gstDefaults.cgstRate ?? 9), sgst: String(gstDefaults.sgstRate ?? 9) });
    const [gstOverride, setGstOverride] = useState<{ cgst: string | null; sgst: string | null }>({ cgst: null, sgst: null });
    const [mechanics, setMechanics] = useState<string[]>([]);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [savedBill, setSavedBill] = useState<EngBill | null>(null);
    const wa = useWaTick({ isEdit, phone, saved: savedBill?.whatsapp });
    const { enabled: waEnabled, sendBill: waSendBill } = useWhatsAppSend();

    useEffect(() => {
        getData("engbills/mechanics").then((r) => setMechanics(r.mechanics || [])).catch(() => {});
    }, []);

    useEffect(() => {
        if (!id) return;
        (async () => {
            setLoadingRecord(true);
            try {
                const { bill } = (await getData(`engbills/${id}`)) as { bill: EngBill };
                setSavedBill(bill);
                setBillDate(String(bill.billDate).slice(0, 10));
                setVehicleNo(bill.vehicleNo || "");
                setLorryAddress(bill.lorryAddress || "");
                setMechanic(bill.mechanic || "");
                setPhone(bill.phone || "");
                const bsSet = new Set((bill.services || []).map((s) => s.bsModel || ""));
                setBillBs(bsSet.size === 1 ? [...bsSet][0] : ""); // legacy bills with mixed BS per card show "Mixed" and keep each card's own value
                setCards((bill.services || []).map((s) => ({
                    key: keySeq++,
                    type: s.type,
                    bsModel: s.bsModel || "",
                    rows: s.items.map((i) => ({
                        item: i.item, label: i.label, comment: i.comment || "",
                        // "Other" rows have no quantity: an older bill's qty × rate is folded into a single amount.
                        requiresComment: !!i.requiresComment,
                        qty: i.requiresComment ? "1" : String(i.qty),
                        rate: i.requiresComment ? String(round2((Number(i.qty) || 1) * (Number(i.rate) || 0))) : String(i.rate),
                    })),
                })));
                setDiscount(bill.discount ? String(bill.discount) : "");
                if (bill.gst?.enabled) {
                    const base = Number(bill.total) || 0;
                    const keep = (amt: number, rate: number) => (round2((base * rate) / 100) === round2(Number(amt) || 0) ? null : String(amt));
                    setGstOn(true);
                    setGstRates({ cgst: String(bill.gst.cgstRate), sgst: String(bill.gst.sgstRate) });
                    setGstOverride({ cgst: keep(bill.gst.cgst, bill.gst.cgstRate), sgst: keep(bill.gst.sgst, bill.gst.sgstRate) });
                }
            } catch (e: any) {
                callAlertMsg(e?.message || "Error loading bill", "error");
            } finally {
                setLoadingRecord(false);
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    const findType = (t: string) => serviceTypes.find((x) => x.value === t);

    const updateCard = (key: number, fn: (c: Card) => Card) =>
        setCards((cs) => cs.map((c) => (c.key === key ? fn(c) : c)));

    const removeCard = (key: number) => setCards((cs) => (cs.length > 1 ? cs.filter((x) => x.key !== key) : [newCard("", billBs)]));
    // Changing a service's type or removing the service throws its items away, so either asks first when it has any.
    const [confirm, setConfirm] = useState<{ kind: "type" | "card"; key: number; type?: string; n: number } | null>(null);

    const setType = (key: number, type: string) => updateCard(key, (c) => ({ ...c, type, rows: [] }));

    // Changing the bill's BS model re-applies the catalog rate on every item priced for that model. Items with no price
    // for it stay on the bill with the rate already typed; free-description rows ("Other") keep what was typed too.
    const setBs = (bsModel: string) => {
        setBillBs(bsModel);
        const next = cards.map((c) => {
            const t = findType(c.type);
            return {
                ...c,
                bsModel,
                rows: c.rows.map((r) => {
                    const it = t?.items.find((i) => i.value === r.item);
                    // Clearing the BS model keeps the rates already on the bill.
                    return it && !r.requiresComment && bsModel && isOffered(it, bsModel) ? { ...r, rate: defaultRate(it, bsModel) } : r;
                }),
            };
        });
        setCards(next);
        // Rates just filled from Settings: drop their "enter a rate" errors.
        const filledKeys = new Set(next.flatMap((c) => c.rows.filter((r) => String(r.rate).trim() !== "").map((r) => `r${c.key}-${r.item}`)));
        setErrors((e) => (Object.keys(e).some((k) => filledKeys.has(k)) ? Object.fromEntries(Object.entries(e).filter(([k]) => !filledKeys.has(k))) : e));
    };

    const setItems = (key: number, values: string[]) =>
        updateCard(key, (c) => {
            const t = findType(c.type);
            const kept = c.rows.filter((r) => values.includes(r.item));
            const added = values
                .filter((v) => !c.rows.some((r) => r.item === v))
                .map((v) => {
                    const it = t?.items.find((i) => i.value === v);
                    return {
                        item: v, label: it?.label || v, comment: "", requiresComment: !!it?.requiresComment,
                        qty: "1", rate: defaultRate(it, c.bsModel),
                    };
                });
            return { ...c, rows: [...kept, ...added] };
        });

    const setRow = (key: number, item: string, patch: Partial<Row>) => {
        updateCard(key, (c) => ({ ...c, rows: c.rows.map((r) => (r.item === item ? { ...r, ...patch } : r)) }));
        setErrors((e) => {
            const k = patch.comment !== undefined ? `c${key}-${item}` : patch.qty !== undefined ? `q${key}-${item}` : patch.rate !== undefined ? `r${key}-${item}` : "";
            if (!k || !e[k]) return e;
            const { [k]: _drop, ...rest } = e;
            return rest;
        });
    };

    // Clears one field's error as soon as it is fixed (e.g. "Add at least one service" once an item is added).
    const clearErr = (key: string) => setErrors((e) => {
        if (!e[key]) return e;
        const { [key]: _drop, ...rest } = e;
        return rest;
    });

    const quickAdd = (type: string, item: string) => {
        const it = findType(type)?.items.find((i) => i.value === item);
        clearErr("services");
        setCards((cs) => {
            let list = cs;
            let target = list.find((c) => c.type === type);
            if (!target) {
                const blank = list.find((c) => !c.type);
                target = blank ? { ...blank, type } : newCard(type, billBs);
                list = blank ? list.map((c) => (c.key === blank.key ? target! : c)) : [...list, target];
            }
            if (target.rows.some((r) => r.item === item)) return list;
            const row: Row = {
                item, label: it?.label || item, comment: "", requiresComment: !!it?.requiresComment,
                qty: "1", rate: defaultRate(it, target.bsModel),
            };
            return list.map((c) => (c.key === target!.key ? { ...c, rows: [...c.rows, row] } : c));
        });
    };

    const amount = (r: Row) => round2((Number(r.qty) || 0) * (Number(r.rate) || 0));
    const subtotal = (c: Card) => round2(c.rows.reduce((s, r) => s + amount(r), 0));

    const typeTotals = useMemo(() => {
        const t: Record<string, number> = {};
        for (const c of cards) if (c.type) t[c.type] = round2((t[c.type] || 0) + subtotal(c));
        return t;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cards]);
    const total = round2(Object.values(typeTotals).reduce((a, b) => a + b, 0));
    const gstAmount = (k: "cgst" | "sgst") => gstOverride[k] ?? String(round2((total * (Number(gstRates[k]) || 0)) / 100));
    const gstTotal = gstOn ? round2((Number(gstAmount("cgst")) || 0) + (Number(gstAmount("sgst")) || 0)) : 0;
    const disc = Math.min(Math.max(Number(discount) || 0, 0), round2(total + gstTotal));
    const net = round2(total + gstTotal - disc);

    const validate = () => {
        const e: Record<string, string> = {};
        if (!billDate) e.billDate = "Date is required";
        if (!vehicleNo.trim()) e.vehicleNo = "Truck number is required";
        if (!mechanic) e.mechanic = "Mechanic is required";
        if (phone && !/^[0-9]{10}$/.test(phone)) e.phone = "Enter a valid 10 digit number";
        const filled = cards.filter((c) => c.type && c.rows.length);
        if (!filled.length) e.services = "Add at least one service with an item";
        cards.forEach((c) => c.rows.forEach((r) => {
            if (r.requiresComment && !r.comment.trim()) e[`c${c.key}-${r.item}`] = "Describe the work";
            if (!r.requiresComment && !(Number(r.qty) > 0)) e[`q${c.key}-${r.item}`] = "Qty must be more than 0";
            if (String(r.rate).trim() === "" || !(Number(r.rate) >= 0)) e[`r${c.key}-${r.item}`] = r.requiresComment ? "Enter the amount" : billBs ? "Enter a rate" : "Choose a BS model or enter a rate";
        }));
        if (gstOn) {
            (["cgst", "sgst"] as const).forEach((k) => {
                const rate = Number(gstRates[k]);
                if (String(gstRates[k]).trim() === "" || !(rate >= 0 && rate <= 100)) e[`${k}Rate`] = "Enter a rate from 0 to 100";
                const amt = gstAmount(k);
                if (String(amt).trim() === "" || !(Number(amt) >= 0)) e[`${k}Amt`] = "Enter the amount";
            });
        }
        setErrors(e);
        return Object.keys(e).length === 0;
    };

    useEffect(() => () => clearTimeout(noteTimer.current), []);

    const lookupVehicle = async () => {
        const v = vehicleNo.trim().toUpperCase();
        if (!v || isView || isEdit) return;
        setLookingUp(true);
        try {
            const res = await getData("engbills/lookup-vehicle", { params: { vehicleNo: v } });
            if (res?.match) {
                let filled = false;
                if (!lorryAddress && res.match.lorryAddress) { setLorryAddress(res.match.lorryAddress); filled = true; }
                if (!phone && res.match.phone) { setPhone(res.match.phone); filled = true; }
                if (filled) {
                    setFilledNote(true);
                    clearTimeout(noteTimer.current);
                    noteTimer.current = setTimeout(() => setFilledNote(false), 3000);
                }
            }
        } catch { /* autofill is best-effort */ }
        finally { setLookingUp(false); }
    };

    // Cancel returns to the bills list. A new bill with anything entered asks first; editing just leaves (as before).
    const cancel = () => {
        const dirty = !!(vehicleNo || lorryAddress || mechanic || phone || billBs || cards.some((c) => c.type || c.rows.length));
        if (!isEdit && dirty) { setDiscardOpen(true); return; }
        navigate("/engineering/billing");
    };

    const save = async () => {
        if (isView || !validate()) return;
        setLoading(true);
        try {
            const payload = {
                billDate,
                vehicleNo: vehicleNo.trim().toUpperCase(),
                lorryAddress,
                mechanic,
                phone,
                services: cards.filter((c) => c.type && c.rows.length).map((c) => ({
                    type: c.type,
                    bsModel: c.bsModel,
                    items: c.rows.map((r) => ({
                        item: r.item, label: r.label, comment: r.comment, requiresComment: r.requiresComment,
                        qty: r.requiresComment ? 1 : Number(r.qty), rate: Number(r.rate) || 0,
                    })),
                })),
                // Payment fields are no longer on this form. New bills start unpaid; when editing they are left out so the
                // server keeps what is stored (and a payment recorded elsewhere meanwhile is not overwritten).
                gst: gstOn
                    ? { enabled: true, cgstRate: Number(gstRates.cgst), sgstRate: Number(gstRates.sgst), cgst: Number(gstAmount("cgst")), sgst: Number(gstAmount("sgst")) }
                    : { enabled: false },
                ...(isEdit ? {} : { discount: 0, amountReceived: 0, paymentMode: "cash" }),
            };
            const res = isEdit ? await putData(`engbills/${id}`, payload) : await postData("engbills", payload);
            callAlertMsg(res.message || "Saved", "success");
            wa.afterSave("engineering", isEdit ? id : res.bill?._id ?? res.id);
            navigate("/engineering/billing");
        } catch (e: any) {
            callAlertMsg(e?.message || "Error saving. Please try again.", "error");
        } finally {
            setLoading(false);
        }
    };

    const quick = (eng?.quickAdd || [])
        .map((q) => {
            const t = findType(q.type);
            const it = t?.items.find((i) => i.value === q.item);
            return t && it ? { ...q, text: `${t.label} · ${it.label}` } : null;
        })
        .filter(Boolean) as { type: string; item: string; text: string }[];

    const title = isView ? "View service" : isEdit ? "Edit service" : "Turbo & air compressor service";
    const mixedBs = !billBs && new Set(cards.filter((c) => c.type).map((c) => c.bsModel || "")).size > 1;
    const typeOpts = serviceTypes.map((t) => ({ label: t.label, value: t.value }));
    const bsOpts = bsModels.map((b) => ({ label: b.label, value: b.value }));
    const subtitle = (
        <>
            {bsModels.map((b) => b.label).join(" / ") || "BS"} service work record
        </>
    );

    return (
        <>
            <PageHeader title={title} subtitle={subtitle} back={{ to: "/engineering/billing", label: "Bills" }} />
            {isView && waEnabled && savedBill?.whatsapp && (
                <WaStatusLine wa={savedBill.whatsapp} onResend={async () => { if (await waSendBill("engineering", savedBill)) setSavedBill(await fetchBill("engineering", savedBill._id)); }} />
            )}
            <div className="card-stack">
                <section className="card">
                    <div className="card-body">
                        <CardHead title="Bill details" />
                        {loadingRecord ? <SkeletonRows rows={3} /> : (
                            <div className="form-grid mt-4">
                                <Field label="Bill date" htmlFor="eng-bill-date" required error={errors.billDate}>
                                    <input id="eng-bill-date" type="date" className="form-control" value={billDate} disabled={isView}
                                        onChange={(e) => setBillDate(e.target.value)} />
                                </Field>
                                <Field label="Truck number" htmlFor="eng-truck-no" required error={errors.vehicleNo}
                                    help={filledNote ? <span className="t-success" role="status">Filled from last bill</span> : undefined}>
                                    <div className="input-icon">
                                        <InputText id="eng-truck-no" value={vehicleNo} placeholder="Enter Truck Number" disabled={isView}
                                            onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} onBlur={lookupVehicle} />
                                        {lookingUp && <span className="spinner input-spinner" role="status" aria-label="Looking up truck" />}
                                    </div>
                                </Field>
                                <Field label="Lorry address" htmlFor="eng-lorry-address">
                                    <InputText id="eng-lorry-address" value={lorryAddress} placeholder="Enter Lorry Address" disabled={isView}
                                        onChange={(e) => setLorryAddress(e.target.value)} />
                                </Field>
                                <Field label="Mechanic name" htmlFor="eng-mechanic" required error={errors.mechanic}>
                                    <Selector
                                        inputId="eng-mechanic"
                                        options={mechanics.map((m) => ({ label: m, value: m }))}
                                        value={mechanic ? { label: mechanic, value: mechanic } : null}
                                        isDisabled={isView}
                                        placeholder="Select Mechanic Name"
                                        aria-invalid={!!errors.mechanic}
                                        onChange={(o: any) => setMechanic(o ? o.value : "")}
                                    />
                                </Field>
                                <Field label="Phone number" htmlFor="eng-phone" error={errors.phone}>
                                    <InputText id="eng-phone" type="tel" inputMode="numeric" value={phone} placeholder="Enter Phone Number" disabled={isView}
                                        onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))} />
                                </Field>
                                <Field label="BS model" htmlFor="eng-bs"
                                    help={!isView && !mixedBs ? "Rates are filled from Settings for the chosen BS model; items without a price take the rate you type." : undefined}>
                                    <Selector inputId="eng-bs" options={bsOpts} isDisabled={isView} isClearable
                                        placeholder={mixedBs ? "Mixed" : "Select BS model"}
                                        value={billBs ? bsOpts.find((b) => b.value === billBs) || { label: billBs, value: billBs } : null}
                                        onChange={(o: any) => setBs(o ? o.value : "")} />
                                </Field>
                            </div>
                        )}
                    </div>
                </section>

                <section className="card">
                    <div className="card-body">
                        <CardHead
                            title="Services"
                            actions={!isView && (
                                <button type="button" className="btn btn-primary btn-sm eng-add-service" onClick={() => setCards((cs) => [...cs, newCard("", billBs)])}>
                                    <Icons iconName="plus-circle" />Add New Service
                                </button>
                            )}
                        />
                        {!isView && quick.length > 0 && (
                            <div className="eng-quick-row mt-3">
                                <span className="eng-quick-label">Quick add:</span>
                                {quick.map((q) => (
                                    <button key={`${q.type}-${q.item}`} type="button" className="eng-quick-chip" onClick={() => quickAdd(q.type, q.item)}>
                                        {q.text}
                                    </button>
                                ))}
                            </div>
                        )}
                        {errors.services && <p className="field-error mt-3" role="alert">{errors.services}</p>}

                        <div className="d-grid gap-3 mt-3">
                            {cards.map((c, ci) => {
                                const t = findType(c.type);
                                // Every item of the type can be picked; one with no price for this BS model starts with a blank rate to type.
                                const itemOpts = (t?.items || []).map((i) => ({
                                    label: !i.requiresComment && c.bsModel && !isOffered(i, c.bsModel) ? `${i.label} (no price set)` : i.label,
                                    value: i.value,
                                }));
                                return (
                                    <section key={c.key} className="nested-card eng-svc" aria-label={`Service ${ci + 1}`}>
                                        <div className="eng-svc-head">
                                            <div className="eng-svc-type">
                                                <label className="eng-cap-label" htmlFor={`eng-type-${c.key}`}>Service type</label>
                                                <Selector inputId={`eng-type-${c.key}`} options={typeOpts} isDisabled={isView}
                                                    placeholder="Select type"
                                                    value={c.type ? { label: t?.label || c.type, value: c.type } : null}
                                                    onChange={(o: any) => {
                                                        const v = o ? o.value : "";
                                                        if (v === c.type) return;
                                                        if (c.rows.length) setConfirm({ kind: "type", key: c.key, type: v, n: ci + 1 });
                                                        else setType(c.key, v);
                                                    }} />
                                            </div>
                                            <div className="eng-svc-items">
                                                <label className="eng-cap-label" htmlFor={`eng-items-${c.key}`}>Work / service items</label>
                                                <ItemMultiSelect inputId={`eng-items-${c.key}`} options={itemOpts} value={c.rows.map((r) => r.item)}
                                                    disabled={isView || !c.type}
                                                    placeholder={c.type ? "Select items" : "Select type first"}
                                                    onChange={(v) => { setItems(c.key, v); if (v.length) clearErr("services"); }} />
                                            </div>
                                            {!isView && (
                                                <button type="button" className="btn btn-outline-danger eng-svc-remove" aria-label={`Remove service ${ci + 1}`}
                                                    onClick={() => (c.rows.length ? setConfirm({ kind: "card", key: c.key, n: ci + 1 }) : removeCard(c.key))}>
                                                    <Icons iconName="delete" /><span aria-hidden="true">Remove</span>
                                                </button>
                                            )}
                                        </div>

                                        {c.rows.length > 0 && (
                                            <ul className="eng-lines" aria-label={`Items for service ${ci + 1}`}>
                                                {c.rows.map((r) => {
                                                    const ce = errors[`c${c.key}-${r.item}`];
                                                    const qe = errors[`q${c.key}-${r.item}`];
                                                    return (
                                                        <li key={r.item} className={`eng-line${r.requiresComment ? " is-other" : ""}`}>
                                                            <div className="eng-line-main">
                                                                <span className="eng-line-name">{r.label}</span>
                                                                {r.requiresComment && (
                                                                    <div className={`eng-line-comment field${ce ? " has-error" : ""}`}>
                                                                        <InputText value={r.comment} placeholder="Describe the work" aria-label={`Description for ${r.label}`} aria-invalid={!!ce || undefined} disabled={isView}
                                                                            onChange={(e) => setRow(c.key, r.item, { comment: e.target.value })} />
                                                                        {ce && <span className="field-error" role="alert">{ce}</span>}
                                                                    </div>
                                                                )}
                                                            </div>
                                                            {/* "Other" work has no quantity: just the description and one amount (saved as qty 1). */}
                                                            {r.requiresComment ? (
                                                                <><span className="eng-line-qty is-empty" aria-hidden="true" /><span className="eng-line-times" aria-hidden="true" /></>
                                                            ) : (<>
                                                            <div className={`eng-line-qty field${qe ? " has-error" : ""}`}>
                                                                <span className="eng-mlabel" aria-hidden="true">Qty</span>
                                                                <InputText type="number" inputMode="decimal" value={r.qty} placeholder="Qty" aria-label={`Qty for ${r.label}`} aria-invalid={!!qe || undefined} disabled={isView}
                                                                    className="tabular text-end" onChange={(e) => setRow(c.key, r.item, { qty: e.target.value })} />
                                                                {qe && <span className="field-error" role="alert">{qe}</span>}
                                                            </div>
                                                            <span className="eng-line-times" aria-hidden="true">×</span>
                                                            </>)}
                                                            <div className={`eng-line-rate field${errors[`r${c.key}-${r.item}`] ? " has-error" : ""}`}>
                                                                <span className="eng-mlabel" aria-hidden="true">{r.requiresComment ? "Amount" : "Rate"}</span>
                                                                <AffixInput prefix="₹" type="number" inputMode="decimal" value={r.rate} placeholder={r.requiresComment ? "Amount" : "Rate"}
                                                                    aria-label={`${r.requiresComment ? "Amount" : "Rate"} for ${r.label}`} disabled={isView}
                                                                    invalid={!!errors[`r${c.key}-${r.item}`]}
                                                                    className="tabular text-end" onChange={(e) => setRow(c.key, r.item, { rate: e.target.value })} />
                                                                {errors[`r${c.key}-${r.item}`] && <span className="field-error" role="alert">{errors[`r${c.key}-${r.item}`]}</span>}
                                                            </div>
                                                            <span className="eng-line-amt tabular"><span className="eng-mlabel" aria-hidden="true">Amount</span>{money(amount(r))}</span>
                                                            {!isView ? (
                                                                <button type="button" className="btn btn-icon eng-line-x" aria-label={`Remove ${r.label}`}
                                                                    onClick={() => {
                                                                        setItems(c.key, c.rows.filter((x) => x.item !== r.item).map((x) => x.item));
                                                                        // The button disappears with its row: keep keyboard focus in this service.
                                                                        setTimeout(() => document.getElementById(`eng-items-${c.key}`)?.focus(), 0);
                                                                    }}>
                                                                    <Icons iconName="x" />
                                                                </button>
                                                            ) : <span className="eng-line-x" />}
                                                        </li>
                                                    );
                                                })}
                                            </ul>
                                        )}

                                        {c.rows.length > 0 && (
                                            <div className="eng-subtotal">
                                                <span>Subtotal:</span>
                                                <strong className="tabular">{money(subtotal(c))}</strong>
                                            </div>
                                        )}
                                    </section>
                                );
                            })}
                        </div>
                    </div>
                </section>

                <section className="card" aria-label="GST">
                    <div className="card-body">
                        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
                            <label className="form-check d-flex align-items-center gap-2 m-0" htmlFor="eng-gst">
                                <input id="eng-gst" type="checkbox" className="form-check-input m-0" checked={gstOn} disabled={isView}
                                    onChange={(e) => setGstOn(e.target.checked)} />
                                <span className="t-semibold">GST bill</span>
                                <span className="t-sm t-muted">(adds CGST and SGST)</span>
                            </label>
                            {gstOn && <span className="t-sm t-muted tabular">Services {money(total)} + GST {money(gstTotal)} = {money(round2(total + gstTotal))}</span>}
                        </div>
                        {gstOn && (
                            <div className="eng-gst-grid mt-3">
                                {(["cgst", "sgst"] as const).map((k) => {
                                    const name = k.toUpperCase();
                                    return (
                                        <div key={k} className="eng-gst-row">
                                            <Field label={`${name} rate`} htmlFor={`eng-${k}-rate`} error={errors[`${k}Rate`]}>
                                                <AffixInput id={`eng-${k}-rate`} type="number" inputMode="decimal" className="num tabular" suffix="%" min={0} max={100} step={0.5}
                                                    value={gstRates[k]} disabled={isView} invalid={!!errors[`${k}Rate`]}
                                                    onChange={(e) => { setGstRates((r) => ({ ...r, [k]: e.target.value })); setGstOverride((o) => ({ ...o, [k]: null })); clearErr(`${k}Rate`); clearErr(`${k}Amt`); }} />
                                            </Field>
                                            <Field label={`${name} amount`} htmlFor={`eng-${k}-amt`} error={errors[`${k}Amt`]}
                                                help={!isView && gstOverride[k] !== null ? (
                                                    <button type="button" className="btn btn-link p-0 align-baseline t-sm" onClick={() => { setGstOverride((o) => ({ ...o, [k]: null })); clearErr(`${k}Amt`); }}>
                                                        Recalculate ({money(round2((total * (Number(gstRates[k]) || 0)) / 100))})
                                                    </button>
                                                ) : undefined}>
                                                <AffixInput id={`eng-${k}-amt`} type="number" inputMode="decimal" className="num tabular" prefix="₹" min={0} step={0.01}
                                                    value={gstAmount(k)} disabled={isView} invalid={!!errors[`${k}Amt`]}
                                                    onChange={(e) => { setGstOverride((o) => ({ ...o, [k]: e.target.value })); clearErr(`${k}Amt`); }} />
                                            </Field>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </section>
            </div>

            <FormFooter totalLabel="Total amount" total={money(net)}>
                {isView ? (
                    <button type="button" className="btn btn-secondary" onClick={() => navigate(-1)}>Back</button>
                ) : (
                    <>
                        {wa.enabled && <WaTick checked={wa.checked} onChange={wa.setChecked} phoneOk={wa.phoneOk} sentAt={wa.sentAt} />}
                        <button type="button" className="btn btn-secondary" onClick={cancel}>Cancel</button>
                        <button type="button" className="btn btn-primary" disabled={loading || loadingRecord} onClick={save}>
                            {loading && <span className="spinner" aria-hidden="true" />}
                            {loading ? "Saving..." : isEdit ? "Update service" : "Save service"}
                        </button>
                    </>
                )}
            </FormFooter>

            <ConfirmDialog
                open={!!confirm}
                title={confirm?.kind === "type" ? `Change service ${confirm?.n}'s type?` : `Remove service ${confirm?.n}?`}
                message={confirm?.kind === "type" ? "Its items will be cleared, because each service type has its own items." : "It and its items will be removed from this bill."}
                confirmLabel={confirm?.kind === "type" ? "Change type" : "Remove service"}
                onConfirm={() => {
                    if (confirm?.kind === "type") setType(confirm.key, confirm.type || "");
                    else if (confirm) removeCard(confirm.key);
                    setConfirm(null);
                }}
                onCancel={() => setConfirm(null)}
            />
            <ConfirmDialog
                open={discardOpen}
                title="Discard this bill?"
                message="Anything entered will be lost."
                confirmLabel="Discard"
                danger={false}
                onConfirm={() => { setDiscardOpen(false); navigate("/engineering/billing"); }}
                onCancel={() => setDiscardOpen(false)}
            />
        </>
    );
};

export default EngCreate;
