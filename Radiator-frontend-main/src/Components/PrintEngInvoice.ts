import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { fitDetail } from "../Utils/pdfDetails";
import QRCode from "qrcode";
import { fetchPdfImage } from "../Utils/pdfImage";
import type { AppSettings } from "../Context/SettingsContext";
import type { EngBill } from "../Pages/Engineering/types";
import { bsLabel, itemText, typeLabel } from "../Pages/Engineering/types";

type RGB = [number, number, number];

// Company-name size on the bill, chosen in Settings › Invoice options.
const NAME_SIZE: Record<string, number> = { small: 14, medium: 17, large: 21 };

const hexToRgb = (hex: string): RGB => {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || "");
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [18, 70, 130];
};

const rs = (n: number) => `Rs ${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`; // radiator format: no forced decimals


// "TN52J2622" -> "TN 52 J 2622" (reads like the plate); anything else is left as typed.
const spacedPlate = (v: string) => {
    const m = /^([A-Z]{2})(\d{1,2})([A-Z]{1,3})(\d{1,4})$/.exec((v || "").replace(/[\s-]/g, "").toUpperCase());
    return m ? `${m[1]} ${m[2]} ${m[3]} ${m[4]}` : (v || "—");
};

/**
 * Engineering Works bill (A5), laid out like the radiator / automobile invoices: masthead (company left, bill
 * title + date right), Billed to / Details, particulars table with S.No, totals, QR + signature, footer. The bill
 * number and the mechanic are not printed; the company's GST No (Settings) is.
 * Standalone — it shares no drawing code with those invoices, so they stay byte-identical. Identity, colour and
 * options all come from settings; nothing is hardcoded.
 */
export const printEngInvoice = async (bill: EngBill, settings: AppSettings, opts?: { output?: "blob" }): Promise<Blob | void> => {
    const accent = hexToRgb(settings.branding.primaryColor);
    const ink: RGB = [29, 29, 31];
    const sub: RGB = [110, 110, 115];
    const hair: RGB = [224, 224, 229];
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a5" });

    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    const M = 12;
    const co = settings.company;
    const inv = settings.engineering?.invoice;
    const setRGB = (c: RGB) => doc.setTextColor(c[0], c[1], c[2]);
    const drawRGB = (c: RGB) => doc.setDrawColor(c[0], c[1], c[2]);

    const gross = Number(bill.total ?? (bill.services || []).reduce((sum, s) => sum + Number(s.subtotal || 0), 0));
    const discount = Math.max(Number(bill.discount || 0), 0);
    // GST bill: CGST + SGST as saved on the bill (each printed with its rate).
    const tax = bill.gst?.enabled ? bill.gst : null;
    const gstTotal = tax ? Number(tax.cgst || 0) + Number(tax.sgst || 0) : 0;
    const net = Number(bill.netTotal ?? Math.max(gross + gstTotal - discount, 0));
    const received = Number(bill.amountReceived || 0);
    const pending = Number(bill.balance ?? Math.max(net - received, 0));
    const billDateObj = bill.billDate ? new Date(bill.billDate) : new Date();
    const billDate = billDateObj.toLocaleDateString("en-IN");

    /* ---- Masthead: company (left) · title + date (right) ---- */
    const titleText = (inv?.billTitle || "Invoice").toUpperCase();
    doc.setFont("helvetica", "bold"); doc.setFontSize(12);
    const titleW = doc.getTextWidth(titleText);
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5);
    const metaW = Math.max(titleW, doc.getTextWidth(billDate));
    const nameMaxW = Math.max(46, W - 2 * M - metaW - 8);

    const coName = (co.name || "").trim().toUpperCase();
    const nameY = 15.5;
    const nameSize = NAME_SIZE[inv?.titleSize || "medium"] || NAME_SIZE.medium;
    setRGB(ink); doc.setFont("times", "bold"); doc.setFontSize(nameSize);
    doc.text(coName, M, nameY, { maxWidth: nameMaxW });
    const nameH = coName ? doc.getTextDimensions(coName, { maxWidth: nameMaxW, fontSize: nameSize }).h : 6;

    doc.setFont("helvetica", "bold"); doc.setFontSize(12); setRGB(accent);
    doc.text(titleText, W - M, nameY - 0.5, { align: "right" });
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); setRGB(sub);
    doc.text(billDate, W - M, nameY + 5, { align: "right" });

    let cy = nameY + Math.max(nameH, 6) + 2.5;
    const owner = inv?.showOwner ? (inv?.ownerName || "").trim() : "";
    if (owner) {
        // "Prop: <name>" on its own line under the company name (Settings › Invoice options).
        doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); setRGB(ink);
        doc.text(`Prop: ${owner}`, M, cy, { maxWidth: nameMaxW });
        cy += doc.getTextDimensions(`Prop: ${owner}`, { maxWidth: nameMaxW, fontSize: 7.5 }).h + 1.2;
    }
    doc.setFont("helvetica", "normal"); doc.setFontSize(7); setRGB(sub);
    if (co.address) {
        doc.text(co.address, M, cy, { maxWidth: 84 });
        cy += doc.getTextDimensions(co.address, { maxWidth: 84, fontSize: 7 }).h + 1;
    }
    const phone = `${co.phone1 || ""}${co.phone2 ? "  ·  " + co.phone2 : ""}`;
    const gst = (inv?.gstNo || "").trim();
    const contact = [phone.trim(), gst ? `GST No: ${gst}` : ""].filter(Boolean);
    contact.forEach((t, i) => doc.text(t, M, cy + i * 3.6));
    if (contact.length) cy += (contact.length - 1) * 3.6;

    /* ---- Billed to / Details ---- */
    let y = Math.max(36, cy + 7);
    drawRGB(hair); doc.setLineWidth(0.3);
    doc.line(M, y - 4, W - M, y - 4);

    const colR = W / 2 + 6;
    doc.setFont("helvetica", "bold"); doc.setFontSize(6.5); setRGB(sub);
    doc.text("BILLED TO", M, y);

    doc.setFont("helvetica", "bold"); doc.setFontSize(9); setRGB(ink);
    doc.text(spacedPlate(bill.vehicleNo), M, y + 5);
    let by = y + 9.5;
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); setRGB(sub);
    if (bill.lorryAddress) {
        doc.text(bill.lorryAddress, M, by, { maxWidth: colR - M - 6 });
        by += doc.getTextDimensions(bill.lorryAddress, { maxWidth: colR - M - 6, fontSize: 7.5 }).h + 0.8;
    }
    if (bill.phone) { doc.text(String(bill.phone), M, by); by += 4; }

    const bsSet = [...new Set((bill.services || []).map((s) => bsLabel(settings, s.bsModel)).filter(Boolean))];
    const details: [string, string][] = [];
    if (bsSet.length) details.push(["BS model", bsSet.join(", ")]);
    if (details.length) { doc.setFont("helvetica", "bold"); doc.setFontSize(6.5); setRGB(sub); doc.text("DETAILS", colR, y); }
    doc.setFontSize(7.5);
    let dy = y + 5;
    details.forEach(([k, v]) => {
        // A long value (several BS models) or label wraps (see fitDetail); the next row starts below it.
        doc.setFont("helvetica", "normal");
        const row = fitDetail(doc, k, v, W - M - colR, 50);
        setRGB(sub); doc.text(row.labelLines, colR, dy);
        setRGB(ink); doc.text(row.valueLines, W - M, dy, { align: "right" });
        dy += 4.6 + (row.lines - 1) * 3.4;
    });
    y = Math.max(y + 13, dy + 3, by + 2);

    /* ---- Particulars: a quiet group row per service, then its items ---- */
    const body: any[] = [];
    let sno = 0;
    (bill.services || []).forEach((s) => {
        const tag = [s.typeLabel || typeLabel(settings, s.type), bsLabel(settings, s.bsModel)].filter(Boolean).join(" · ");
        body.push([{ content: tag.toUpperCase(), colSpan: 5, styles: { halign: "left", fontSize: 6.5, fontStyle: "bold", textColor: sub, cellPadding: { top: 2.4, bottom: 0.6 } } }]);
        // An "Others" line is a described job with one amount: no quantity or rate to print.
        s.items.forEach((i) => body.push([String(++sno), itemText(i), i.requiresComment ? "" : String(i.qty), i.requiresComment ? "" : rs(Number(i.rate || 0)), rs(Number(i.amount || 0))]));
    });

    autoTable(doc, {
        startY: y,
        margin: { left: M, right: M },
        head: [["S.No", "Particulars", "Qty", "Rate", "Amount"]],
        body,
        theme: "plain",
        headStyles: { fontSize: 7, fontStyle: "bold", textColor: sub, cellPadding: { top: 1, bottom: 2.5 } },
        bodyStyles: { fontSize: 8, textColor: ink, cellPadding: { top: 2.6, bottom: 2.6 } },
        columnStyles: {
            0: { halign: "center", cellWidth: 11 },
            1: { halign: "left" },
            2: { halign: "center", cellWidth: 14 },
            3: { halign: "right", cellWidth: 26 },
            4: { halign: "right", cellWidth: 28 },
        },
        didParseCell: (data: any) => {
            if (data.cell.colSpan > 1) return;
            const c = data.column.index;
            data.cell.styles.halign = c === 1 ? "left" : c === 0 || c === 2 ? "center" : "right";
        },
        didDrawCell: (data: any) => {
            if (data.section === "head" || (data.section === "body" && data.cell.colSpan === 1)) {
                drawRGB(hair);
                doc.setLineWidth(data.section === "head" ? 0.35 : 0.2);
                doc.line(data.cell.x, data.cell.y + data.cell.height, data.cell.x + data.cell.width, data.cell.y + data.cell.height);
            }
        },
    });

    let ty = (doc as any).lastAutoTable.finalY + 7;
    const valX = W - M;
    const labX = W - 58;
    // Keep the totals together: if they would run into the signature block, move to a new page.
    if (ty + 22 + (tax ? 10 : 0) > H - 46) { doc.addPage(); ty = M + 8; }
    const row = (label: string, val: string, opt: { bold?: boolean; size?: number; lc?: RGB; vc?: RGB; gap?: number } = {}) => {
        doc.setFont("helvetica", opt.bold ? "bold" : "normal");
        doc.setFontSize(opt.size || 8);
        setRGB(opt.lc || sub); doc.text(label, labX, ty);
        setRGB(opt.vc || ink); doc.text(val, valX, ty, { align: "right" });
        ty += opt.gap || 5;
    };
    row("Subtotal", rs(gross));
    const pct = (r: number) => `${Number(r || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
    if (tax) {
        row(`CGST @ ${pct(tax.cgstRate)}`, rs(tax.cgst));
        row(`SGST @ ${pct(tax.sgstRate)}`, rs(tax.sgst));
    }
    if (discount > 0) row("Discount", `- ${rs(discount)}`);
    drawRGB(hair); doc.setLineWidth(0.3); doc.line(labX, ty - 2.6, valX, ty - 2.6); ty += 1.5;
    row("Total", rs(net), { bold: true, size: 9.5, lc: ink });
    if (received > 0) row("Amount paid", rs(received));

    /* ---- QR (left) · signature (right) ---- */
    const QR = 30;
    const footerLineY = H - 9;
    const blockH = Math.max(QR + 9, 28);
    const sectionY = Math.max(ty + 4, footerLineY - 3 - blockH);
    let qrShown = false;
    const drawQrCaption = () => {
        doc.setFont("helvetica", "bold"); doc.setFontSize(7); setRGB(ink);
        doc.text("Scan to pay", M, sectionY + QR + 5);
        if (co.upiDisplay) { doc.setFont("helvetica", "normal"); doc.setFontSize(6.5); setRGB(sub); doc.text(co.upiDisplay, M, sectionY + QR + 9); }
    };
    if (co.qrUrl) {
        try {
            const { dataUrl, format } = await fetchPdfImage(co.qrUrl);
            doc.addImage(dataUrl, format, M, sectionY, QR, QR);
            drawQrCaption(); qrShown = true;
        } catch { /* fall through */ }
    }
    if (!qrShown && inv?.showQr && co.upiId) {
        const upi = `upi://pay?pa=${encodeURIComponent(co.upiId)}&pn=${encodeURIComponent(co.name)}&am=${pending > 0 ? pending : net}&cu=INR`;
        const qr = await QRCode.toDataURL(upi, { margin: 0 });
        doc.addImage(qr, "PNG", M, sectionY, QR, QR);
        drawQrCaption();
    } else if (!qrShown && co.upiDisplay) {
        doc.setFont("helvetica", "bold"); doc.setFontSize(6.5); setRGB(sub); doc.text("PAY VIA", M, sectionY + 6);
        doc.setFont("helvetica", "bold"); doc.setFontSize(9); setRGB(ink); doc.text(co.upiDisplay, M, sectionY + 11);
    }

    const fitOneLine = (t: string, maxW: number, size: number) => {
        doc.setFontSize(size);
        if (doc.getTextWidth(t) <= maxW) return t;
        let c = t;
        while (c.length > 1 && doc.getTextWidth(c + "…") > maxW) c = c.slice(0, -1);
        return c.trimEnd() + "…";
    };
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); setRGB(sub);
    if (co.name) doc.text(fitOneLine(`For ${co.name}`, 58, 7.5), W - M, sectionY + 5, { align: "right" });
    if (inv?.showSignature && co.signatureUrl) {
        try {
            const { dataUrl, format } = await fetchPdfImage(co.signatureUrl);
            doc.addImage(dataUrl, format, W - 46, sectionY + 8, 34, 14);
        } catch { /* blank signing space */ }
    }
    drawRGB(hair); doc.setLineWidth(0.3);
    doc.line(W - 48, sectionY + 24, W - M, sectionY + 24);
    doc.setFontSize(6.5); setRGB(sub);
    doc.text("Authorised signatory", W - M, sectionY + 28, { align: "right" });

    drawRGB(hair); doc.setLineWidth(0.3);
    doc.line(M, H - 9, W - M, H - 9);
    doc.setFont("helvetica", "normal"); doc.setFontSize(6.8); setRGB(sub);
    const footer = [inv?.footerNote, co.name].filter(Boolean).join("  ·  ");
    doc.text(footer, W / 2, H - 5, { align: "center" });

    const fileDate = `${billDateObj.getFullYear()}-${String(billDateObj.getMonth() + 1).padStart(2, "0")}-${String(billDateObj.getDate()).padStart(2, "0")}`;
    if (opts?.output === "blob") return doc.output("blob");
    doc.save(`Bill-${fileDate}-${bill.vehicleNo || ""}.pdf`);
};
