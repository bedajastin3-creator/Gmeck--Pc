import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  LocalInvoice,
  formatInvoiceDateDDMMYYYY,
  formatInvoiceMoney,
  formatInvoiceNumber2,
} from '../services/invoiceStorageService';
import { downloadPdfBlob, PdfPrintResult, printPdfBlob } from './pdfExport';

type RGB = [number, number, number];

const INVOICE_BLUE: RGB = [74, 116, 184]; // Crisp corporate steel-blue matching reference
const TEXT_DARK: RGB = [15, 23, 42];
const TEXT_MUTED: RGB = [71, 85, 105];
const BORDER_GREY: RGB = [196, 204, 214];
const RULE_DARK: RGB = [100, 116, 139];
const WHITE: RGB = [255, 255, 255];

function pdfSafe(input: string): string {
  return String(input || '').replace(/[^\x20-\x7E]/g, ' ');
}

function detectImageFormat(dataUrl: string): 'PNG' | 'JPEG' | 'WEBP' {
  const lower = dataUrl.slice(0, 40).toLowerCase();
  if (lower.includes('image/png')) return 'PNG';
  if (lower.includes('image/webp')) return 'WEBP';
  return 'JPEG';
}

function loadImageDimensions(dataUrl: string): Promise<{ width: number; height: number } | null> {
  return new Promise(resolve => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width || 1,
        height: img.naturalHeight || img.height || 1,
      });
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function getLastTableY(doc: jsPDF, fallbackY: number): number {
  const y = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
  return typeof y === 'number' ? y : fallbackY;
}

/**
 * Builds an A4 Portrait Invoice PDF matching the exact professional reference layout:
 * - Top-left Shop Logo & Shop Details (Shop name, optional owner/subtitle, address, phone, email, Tax ID)
 * - Full-width bordered centered "INVOICE" heading in blue
 * - 3-column metadata band: Bill To (left) | Ship To (center) | Invoice # & DD-MM-YYYY Date (right)
 * - Clean grid items table with blue header: Sr no. | Product | Qty | Rate | Amount
 * - Below table: Please Note (left) | Total, Blue Grand Total bar, Balance (right)
 * - Right-aligned Signature image + Signer Name + "Signature"
 * - 3-column boxed footer: Payable To | Banking Details | Other Details
 */
export async function buildInvoicePdfDoc(invoice: LocalInvoice): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth(); // 210mm
  const pageH = doc.internal.pageSize.getHeight(); // 297mm
  const marginX = 12;
  const contentW = pageW - marginX * 2; // 186mm
  const currencyPrefix = invoice.currencyPrefix || 'Sh';

  let y = 12;

  // ─────────────────────────────────────────────────────────────
  // 1. TOP-LEFT SHOP LOGO & SHOP IDENTITY (SHOP ONLY — NOT COMPANY)
  // ─────────────────────────────────────────────────────────────
  if (invoice.shopLogoUrl) {
    try {
      const dims = await loadImageDimensions(invoice.shopLogoUrl);
      const maxLogoW = 54;
      const maxLogoH = 22;
      let drawW = 42;
      let drawH = 18;
      if (dims && dims.width > 0 && dims.height > 0) {
        const ratio = dims.width / dims.height;
        drawW = maxLogoW;
        drawH = drawW / ratio;
        if (drawH > maxLogoH) {
          drawH = maxLogoH;
          drawW = drawH * ratio;
        }
      }
      doc.addImage(
        invoice.shopLogoUrl,
        detectImageFormat(invoice.shopLogoUrl),
        marginX,
        y,
        drawW,
        drawH,
        undefined,
        'FAST'
      );
      y += drawH + 3.5;
    } catch {
      // Skip invalid logo image gracefully
    }
  }

  // Shop Name (Bold, Uppercase / Large)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...TEXT_DARK);
  const shopNameLines = doc.splitTextToSize(pdfSafe(invoice.shopName || 'Shop'), 120);
  doc.text(shopNameLines, marginX, y);
  y += shopNameLines.length * 4.8;

  // Optional Shop Subtitle / Manager / Owner Name
  if (invoice.shopSubtitle?.trim()) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...TEXT_DARK);
    const subLines = doc.splitTextToSize(pdfSafe(invoice.shopSubtitle.trim()), 120);
    doc.text(subLines, marginX, y);
    y += subLines.length * 4.4;
  }

  // Shop Contact Lines (Address, Phone, Email, Tax ID)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...TEXT_MUTED);

  const shopMetaLines: string[] = [];
  if (invoice.shopAddress?.trim()) shopMetaLines.push(pdfSafe(invoice.shopAddress.trim()));
  if (invoice.shopPhone?.trim()) shopMetaLines.push(pdfSafe(invoice.shopPhone.trim()));
  if (invoice.shopEmail?.trim()) shopMetaLines.push(pdfSafe(invoice.shopEmail.trim()));
  if (invoice.shopTaxId?.trim()) {
    const rawTax = invoice.shopTaxId.trim();
    shopMetaLines.push(
      /^tax\s*id/i.test(rawTax) ? pdfSafe(rawTax) : `Tax Id : ${pdfSafe(rawTax)}`
    );
  }

  for (const line of shopMetaLines) {
    const wrapped = doc.splitTextToSize(line, 120);
    doc.text(wrapped, marginX, y);
    y += wrapped.length * 3.7;
  }

  y += 4;

  // ─────────────────────────────────────────────────────────────
  // 2. CENTERED "INVOICE" HEADER BAND BETWEEN TWO HORIZONTAL LINES
  // ─────────────────────────────────────────────────────────────
  doc.setDrawColor(...RULE_DARK);
  doc.setLineWidth(0.35);
  doc.line(marginX, y, pageW - marginX, y);

  y += 6.2;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(15.5);
  doc.setTextColor(...INVOICE_BLUE);
  doc.text('INVOICE', pageW / 2, y, { align: 'center' });

  y += 2.6;
  doc.setDrawColor(...RULE_DARK);
  doc.setLineWidth(0.35);
  doc.line(marginX, y, pageW - marginX, y);

  y += 5;

  // ─────────────────────────────────────────────────────────────
  // 3. THREE-COLUMN METADATA BAND: BILL TO | SHIP TO | INV# & DATE
  // ─────────────────────────────────────────────────────────────
  const colBillX = marginX;
  const colShipX = marginX + 68;
  const colRightX = pageW - marginX;

  let billY = y;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(...TEXT_MUTED);
  doc.text('Bill To', colBillX, billY);
  billY += 3.8;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...TEXT_DARK);
  const billNameLines = doc.splitTextToSize(pdfSafe(invoice.billToName || '-'), 62);
  doc.text(billNameLines, colBillX, billY);
  billY += billNameLines.length * 3.7;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...TEXT_MUTED);
  const billDetailLines: string[] = [];
  if (invoice.billToAddress?.trim()) billDetailLines.push(pdfSafe(invoice.billToAddress.trim()));
  if (invoice.billToEmail?.trim()) billDetailLines.push(pdfSafe(invoice.billToEmail.trim()));
  if (invoice.billToPhone?.trim()) billDetailLines.push(pdfSafe(invoice.billToPhone.trim()));
  if (invoice.billToTaxId?.trim()) {
    const rawTax = invoice.billToTaxId.trim();
    billDetailLines.push(
      /^tax\s*id/i.test(rawTax) ? pdfSafe(rawTax) : `Tax Id : ${pdfSafe(rawTax)}`
    );
  }
  for (const line of billDetailLines) {
    const wrapped = doc.splitTextToSize(line, 62);
    doc.text(wrapped, colBillX, billY);
    billY += wrapped.length * 3.6;
  }

  let shipY = y;
  if (invoice.shipTo?.trim()) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(...TEXT_MUTED);
    doc.text('Ship To', colShipX, shipY);
    shipY += 3.8;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(...TEXT_DARK);
    const shipLines = doc.splitTextToSize(pdfSafe(invoice.shipTo.trim()), 56);
    doc.text(shipLines, colShipX, shipY);
    shipY += shipLines.length * 3.8;
  }

  // Right column: Large Bold Invoice Number + DD/MM/YYYY Date
  let rightY = y + 2.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...TEXT_DARK);
  doc.text(pdfSafe(invoice.invoiceNumber || 'INV1'), colRightX, rightY, { align: 'right' });
  rightY += 5.2;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...TEXT_DARK);
  doc.text(
    pdfSafe(formatInvoiceDateDDMMYYYY(invoice.invoiceDate)),
    colRightX,
    rightY,
    { align: 'right' }
  );
  rightY += 4;

  y = Math.max(billY, shipY, rightY) + 5;

  // ─────────────────────────────────────────────────────────────
  // 4. PRODUCTS TABLE (BLUE HEADER + CLEAN GRID BORDERS)
  // ─────────────────────────────────────────────────────────────
  const tableBody = (invoice.items || []).map((item, index) => [
    String(index + 1),
    pdfSafe(item.productName || '-'),
    formatInvoiceNumber2(Number(item.quantity) || 0),
    formatInvoiceNumber2(Number(item.rate) || 0),
    formatInvoiceNumber2(Number(item.amount) || 0),
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX, bottom: 18 },
    tableWidth: contentW,
    theme: 'grid',
    rowPageBreak: 'avoid',
    head: [['Sr no.', 'Product', 'Qty', 'Rate', 'Amount']],
    body: tableBody.length > 0 ? tableBody : [['1', '-', '0.00', '0.00', '0.00']],
    styles: {
      font: 'helvetica',
      fontSize: 8.3,
      fontStyle: 'bold',
      textColor: TEXT_DARK,
      fillColor: WHITE,
      lineColor: BORDER_GREY,
      lineWidth: 0.22,
      cellPadding: { top: 2.3, right: 2.5, bottom: 2.3, left: 2.5 },
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: INVOICE_BLUE,
      textColor: WHITE,
      fontStyle: 'bold',
      fontSize: 8.3,
      lineColor: INVOICE_BLUE,
      lineWidth: 0.22,
      cellPadding: { top: 2.5, right: 2.5, bottom: 2.5, left: 2.5 },
    },
    columnStyles: {
      0: { cellWidth: 14, halign: 'center', fontStyle: 'normal' },
      1: { cellWidth: 94, halign: 'left', fontStyle: 'bold' },
      2: { cellWidth: 20, halign: 'right', fontStyle: 'bold' },
      3: { cellWidth: 29, halign: 'right', fontStyle: 'bold' },
      4: { cellWidth: 29, halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: data => {
      if (data.section === 'head') {
        if (data.column.index === 0) data.cell.styles.halign = 'center';
        if (data.column.index === 1) data.cell.styles.halign = 'left';
        if (data.column.index >= 2) data.cell.styles.halign = 'right';
      }
    },
  });

  let afterTableY = getLastTableY(doc, y + 30) + 5;

  // Ensure enough space for Totals + Signature + 3-col Footer; break cleanly if near bottom
  if (afterTableY > pageH - 86) {
    doc.addPage();
    afterTableY = 16;
  }

  // ─────────────────────────────────────────────────────────────
  // 5. PLEASE NOTE (LEFT) + TOTAL / GRAND TOTAL / BALANCE (RIGHT)
  // ─────────────────────────────────────────────────────────────
  const noteX = marginX;
  const noteW = 104;
  const totalsX = marginX + 114;
  const totalsW = contentW - 114; // 72mm

  // Left: Please Note band with crisp horizontal rules
  doc.setDrawColor(...RULE_DARK);
  doc.setLineWidth(0.28);
  doc.line(noteX, afterTableY, noteX + noteW, afterTableY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(...TEXT_DARK);
  doc.text('Please Note', noteX + 0.5, afterTableY + 4);

  doc.setDrawColor(...RULE_DARK);
  doc.setLineWidth(0.28);
  doc.line(noteX, afterTableY + 5.5, noteX + noteW, afterTableY + 5.5);

  let noteBottomY = afterTableY + 7;
  if (invoice.pleaseNote?.trim()) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...TEXT_MUTED);
    const noteLines = doc.splitTextToSize(pdfSafe(invoice.pleaseNote.trim()), noteW - 1);
    doc.text(noteLines, noteX + 0.5, afterTableY + 9.5);
    noteBottomY = afterTableY + 9.5 + noteLines.length * 3.8;
  }

  // Right: Total / Blue Grand Total / Balance
  let totY = afterTableY;
  doc.setDrawColor(...RULE_DARK);
  doc.setLineWidth(0.28);
  doc.line(totalsX, totY, totalsX + totalsW, totY);

  // Total row
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.4);
  doc.setTextColor(...TEXT_DARK);
  doc.text('Total', totalsX + 1, totY + 4);
  doc.text(
    pdfSafe(formatInvoiceMoney(invoice.total, currencyPrefix)),
    totalsX + totalsW - 1,
    totY + 4,
    { align: 'right' }
  );

  totY += 5.5;
  doc.setDrawColor(...RULE_DARK);
  doc.setLineWidth(0.28);
  doc.line(totalsX, totY, totalsX + totalsW, totY);

  // Grand Total solid blue highlight bar
  totY += 1.2;
  const barH = 6.2;
  doc.setFillColor(...INVOICE_BLUE);
  doc.rect(totalsX, totY, totalsW, barH, 'F');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...WHITE);
  doc.text('Grand Total', totalsX + 1.2, totY + 4.2);
  doc.text(
    pdfSafe(formatInvoiceMoney(invoice.grandTotal, currencyPrefix)),
    totalsX + totalsW - 1.2,
    totY + 4.2,
    { align: 'right' }
  );

  // Balance row right below blue bar
  totY += barH + 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.3);
  doc.setTextColor(...TEXT_DARK);
  doc.text('Balance', totalsX + 1, totY);
  doc.text(
    pdfSafe(formatInvoiceMoney(invoice.balance, currencyPrefix)),
    totalsX + totalsW - 1,
    totY,
    { align: 'right' }
  );

  // ─────────────────────────────────────────────────────────────
  // 6. RIGHT-ALIGNED SIGNATURE BLOCK
  // ─────────────────────────────────────────────────────────────
  let sigY = Math.max(totY + 10, noteBottomY + 6);
  const sigCenterX = pageW - marginX - 24;

  if (invoice.signatureImageUrl) {
    try {
      const sigDims = await loadImageDimensions(invoice.signatureImageUrl);
      const maxSigW = 36;
      const maxSigH = 14;
      let sw = 28;
      let sh = 12;
      if (sigDims && sigDims.width > 0 && sigDims.height > 0) {
        const ratio = sigDims.width / sigDims.height;
        sw = maxSigW;
        sh = sw / ratio;
        if (sh > maxSigH) {
          sh = maxSigH;
          sw = sh * ratio;
        }
      }
      doc.addImage(
        invoice.signatureImageUrl,
        detectImageFormat(invoice.signatureImageUrl),
        sigCenterX - sw / 2,
        sigY,
        sw,
        sh,
        undefined,
        'FAST'
      );
      sigY += sh + 4.5;
    } catch {
      sigY += 14;
    }
  } else {
    sigY += 13;
  }

  if (invoice.signatureName?.trim()) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(pdfSafe(invoice.signatureName.trim()), sigCenterX, sigY, { align: 'center' });
    sigY += 4;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(...TEXT_DARK);
  doc.text('Signature', sigCenterX, sigY, { align: 'center' });

  // ─────────────────────────────────────────────────────────────
  // 7. THREE-COLUMN BOXED FOOTER: PAYABLE TO | BANKING DETAILS | OTHER DETAILS
  // ─────────────────────────────────────────────────────────────
  let footerY = sigY + 6;
  const colW = contentW / 3; // 62mm each
  const padX = 2.8;
  const padTop = 4.8;

  const col1Lines = (invoice.payableTo || '')
    .split('\n')
    .flatMap(line => doc.splitTextToSize(pdfSafe(line), colW - padX * 2));
  const col2Lines = (invoice.bankingDetails || '')
    .split('\n')
    .flatMap(line => doc.splitTextToSize(pdfSafe(line), colW - padX * 2));
  const col3Lines = (invoice.otherDetails || '')
    .split('\n')
    .flatMap(line => doc.splitTextToSize(pdfSafe(line), colW - padX * 2));

  const maxFooterLines = Math.max(col1Lines.length, col2Lines.length, col3Lines.length, 3);
  const boxH = Math.max(24, padTop + 5 + maxFooterLines * 3.7 + 4);

  if (footerY + boxH > pageH - 12) {
    doc.addPage();
    footerY = 16;
  }

  doc.setDrawColor(...BORDER_GREY);
  doc.setLineWidth(0.28);
  doc.rect(marginX, footerY, contentW, boxH);
  doc.line(marginX + colW, footerY, marginX + colW, footerY + boxH);
  doc.line(marginX + colW * 2, footerY, marginX + colW * 2, footerY + boxH);

  const footerColumns: Array<{ title: string; lines: string[]; x: number }> = [
    { title: 'Payable To', lines: col1Lines, x: marginX + padX },
    { title: 'Banking Details', lines: col2Lines, x: marginX + colW + padX },
    { title: 'Other Details', lines: col3Lines, x: marginX + colW * 2 + padX },
  ];

  for (const col of footerColumns) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(...TEXT_DARK);
    doc.text(col.title, col.x, footerY + padTop);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(...TEXT_MUTED);
    let lineY = footerY + padTop + 4.3;
    for (const ln of col.lines) {
      if (ln) {
        doc.text(ln, col.x, lineY);
      }
      lineY += 3.7;
    }
  }

  return doc;
}

export async function downloadInvoicePdf(invoice: LocalInvoice): Promise<boolean> {
  try {
    const doc = await buildInvoicePdfDoc(invoice);
    const safeNum = invoice.invoiceNumber || 'invoice';
    const safeCustomer = (invoice.billToName || 'customer').slice(0, 32);
    const blob = doc.output('blob');
    return downloadPdfBlob(blob, `${safeNum}_${safeCustomer}.pdf`);
  } catch (err) {
    console.error('[invoicePdf] Failed to download invoice PDF:', err);
    return false;
  }
}

export async function printInvoicePdf(invoice: LocalInvoice): Promise<PdfPrintResult> {
  try {
    const doc = await buildInvoicePdfDoc(invoice);
    const safeNum = invoice.invoiceNumber || 'invoice';
    const safeCustomer = (invoice.billToName || 'customer').slice(0, 32);
    const blob = doc.output('blob');
    return printPdfBlob(blob, `${safeNum}_${safeCustomer}.pdf`);
  } catch (err: any) {
    console.error('[invoicePdf] Failed to print invoice PDF:', err);
    return {
      ok: false,
      error: err?.message || 'Unable to generate invoice PDF for printing.',
    };
  }
}
