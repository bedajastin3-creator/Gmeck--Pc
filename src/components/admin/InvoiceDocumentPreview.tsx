import React from 'react';
import {
  LocalInvoice,
  formatInvoiceDateDDMMYYYY,
  formatInvoiceMoney,
  formatInvoiceNumber2,
} from '../../services/invoiceStorageService';

interface InvoiceDocumentPreviewProps {
  invoice: LocalInvoice;
}

export const InvoiceDocumentPreview: React.FC<InvoiceDocumentPreviewProps> = ({ invoice }) => {
  const currency = invoice.currencyPrefix || 'Sh';
  const items = invoice.items || [];

  return (
    <div className="bg-white text-slate-900 rounded-md shadow-xl border border-slate-200 max-w-[794px] mx-auto p-6 sm:p-8 select-text font-sans">
      {/* 1. Top-Left Shop Logo & Shop Identity */}
      <div className="space-y-1 max-w-md mb-4">
        {invoice.shopLogoUrl && (
          <div className="mb-2.5">
            <img
              src={invoice.shopLogoUrl}
              alt={invoice.shopName || 'Shop Logo'}
              className="max-h-16 max-w-[180px] object-contain"
            />
          </div>
        )}
        <div className="text-sm font-bold text-slate-900 leading-snug">
          {invoice.shopName || 'Shop'}
        </div>
        {invoice.shopSubtitle && (
          <div className="text-xs font-bold text-slate-900">{invoice.shopSubtitle}</div>
        )}
        {invoice.shopAddress && (
          <div className="text-[11px] text-slate-600 whitespace-pre-line">{invoice.shopAddress}</div>
        )}
        {invoice.shopPhone && (
          <div className="text-[11px] text-slate-600">{invoice.shopPhone}</div>
        )}
        {invoice.shopEmail && (
          <div className="text-[11px] text-slate-600">{invoice.shopEmail}</div>
        )}
        {invoice.shopTaxId && (
          <div className="text-[11px] text-slate-600">
            {/^tax\s*id/i.test(invoice.shopTaxId.trim())
              ? invoice.shopTaxId.trim()
              : `Tax Id : ${invoice.shopTaxId.trim()}`}
          </div>
        )}
      </div>

      {/* 2. Centered "INVOICE" Header Band Between Two Horizontal Lines */}
      <div className="border-y border-slate-500 py-1.5 text-center mb-4">
        <span className="text-lg font-normal tracking-wide text-[#4A74B8] uppercase">
          INVOICE
        </span>
      </div>

      {/* 3. Three-Column Metadata Band: Bill To | Ship To | Inv# & Date */}
      <div className="grid grid-cols-12 gap-4 items-start mb-5 text-[11px]">
        <div className="col-span-5 space-y-0.5">
          <div className="text-[10px] text-slate-500">Bill To</div>
          <div className="text-xs font-bold text-slate-900">
            {invoice.billToName || '-'}
          </div>
          {invoice.billToAddress && (
            <div className="text-slate-600 whitespace-pre-line">{invoice.billToAddress}</div>
          )}
          {invoice.billToEmail && <div className="text-slate-600">{invoice.billToEmail}</div>}
          {invoice.billToPhone && <div className="text-slate-600">{invoice.billToPhone}</div>}
          {invoice.billToTaxId && (
            <div className="text-slate-600">
              {/^tax\s*id/i.test(invoice.billToTaxId.trim())
                ? invoice.billToTaxId.trim()
                : `Tax Id : ${invoice.billToTaxId.trim()}`}
            </div>
          )}
        </div>

        <div className="col-span-4 space-y-0.5">
          {invoice.shipTo?.trim() ? (
            <>
              <div className="text-[10px] text-slate-500">Ship To</div>
              <div className="text-slate-900 whitespace-pre-line">{invoice.shipTo.trim()}</div>
            </>
          ) : null}
        </div>

        <div className="col-span-3 text-right space-y-1">
          <div className="text-base font-bold text-slate-900 leading-tight">
            {invoice.invoiceNumber || 'INV1'}
          </div>
          <div className="text-xs font-bold text-slate-900">
            {formatInvoiceDateDDMMYYYY(invoice.invoiceDate)}
          </div>
        </div>
      </div>

      {/* 4. Products Table (Blue Header + Clean Grid Borders) */}
      <div className="mb-4 overflow-x-auto">
        <table className="w-full text-left border-collapse border border-[#C4CCD6]">
          <thead>
            <tr className="bg-[#4A74B8] text-white text-[11px] font-bold">
              <th className="py-1.5 px-2 text-center w-12 border border-[#4A74B8]">Sr no.</th>
              <th className="py-1.5 px-2.5 border border-[#4A74B8]">Product</th>
              <th className="py-1.5 px-2.5 text-right w-20 border border-[#4A74B8]">Qty</th>
              <th className="py-1.5 px-2.5 text-right w-28 border border-[#4A74B8]">Rate</th>
              <th className="py-1.5 px-2.5 text-right w-28 border border-[#4A74B8]">Amount</th>
            </tr>
          </thead>
          <tbody className="text-[11px] font-bold text-slate-900">
            {items.length === 0 ? (
              <tr>
                <td className="py-2 px-2 text-center font-normal border border-[#C4CCD6]">1</td>
                <td className="py-2 px-2.5 border border-[#C4CCD6]">-</td>
                <td className="py-2 px-2.5 text-right border border-[#C4CCD6]">0.00</td>
                <td className="py-2 px-2.5 text-right border border-[#C4CCD6]">0.00</td>
                <td className="py-2 px-2.5 text-right border border-[#C4CCD6]">0.00</td>
              </tr>
            ) : (
              items.map((item, index) => (
                <tr key={item.id || index} className="bg-white">
                  <td className="py-1.5 px-2 text-center font-normal border border-[#C4CCD6]">
                    {index + 1}
                  </td>
                  <td className="py-1.5 px-2.5 border border-[#C4CCD6]">
                    {item.productName || '-'}
                  </td>
                  <td className="py-1.5 px-2.5 text-right tabular-nums border border-[#C4CCD6]">
                    {formatInvoiceNumber2(Number(item.quantity) || 0)}
                  </td>
                  <td className="py-1.5 px-2.5 text-right tabular-nums border border-[#C4CCD6]">
                    {formatInvoiceNumber2(Number(item.rate) || 0)}
                  </td>
                  <td className="py-1.5 px-2.5 text-right tabular-nums border border-[#C4CCD6]">
                    {formatInvoiceNumber2(Number(item.amount) || 0)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* 5. Please Note (Left) + Total / Blue Grand Total / Balance (Right) */}
      <div className="grid grid-cols-12 gap-6 items-start mb-6 text-[11px]">
        <div className="col-span-7">
          <div className="border-y border-slate-500 py-1 font-bold text-slate-900">
            Please Note
          </div>
          {invoice.pleaseNote?.trim() ? (
            <div className="pt-1.5 text-slate-600 whitespace-pre-line leading-relaxed">
              {invoice.pleaseNote.trim()}
            </div>
          ) : null}
        </div>

        <div className="col-span-5">
          <div className="border-y border-slate-500 py-1 px-0.5 flex items-center justify-between font-bold text-slate-900">
            <span>Total</span>
            <span className="tabular-nums">{formatInvoiceMoney(invoice.total, currency)}</span>
          </div>
          <div className="mt-1 bg-[#4A74B8] text-white py-1.5 px-1.5 flex items-center justify-between text-xs">
            <span>Grand Total</span>
            <span className="tabular-nums">{formatInvoiceMoney(invoice.grandTotal, currency)}</span>
          </div>
          <div className="mt-1.5 px-0.5 flex items-center justify-between text-slate-900">
            <span>Balance</span>
            <span className="tabular-nums">{formatInvoiceMoney(invoice.balance, currency)}</span>
          </div>
        </div>
      </div>

      {/* 6. Right-Aligned Centered Signature Block */}
      <div className="flex justify-end mb-5">
        <div className="w-44 text-center space-y-1">
          {invoice.signatureImageUrl ? (
            <div className="flex justify-center pb-0.5">
              <img
                src={invoice.signatureImageUrl}
                alt="Authorized Signature"
                className="max-h-12 max-w-[140px] object-contain"
              />
            </div>
          ) : (
            <div className="h-8" />
          )}
          {invoice.signatureName?.trim() && (
            <div className="text-[11px] text-slate-600">{invoice.signatureName.trim()}</div>
          )}
          <div className="text-[11px] font-bold text-slate-900">Signature</div>
        </div>
      </div>

      {/* 7. Three-Column Boxed Footer: Payable To | Banking Details | Other Details */}
      <div className="border border-[#C4CCD6] grid grid-cols-3 divide-x divide-[#C4CCD6] text-[11px]">
        <div className="p-2.5 min-h-[72px]">
          <div className="font-bold text-slate-900 mb-1">Payable To</div>
          <div className="text-slate-600 whitespace-pre-line leading-snug">
            {invoice.payableTo || ''}
          </div>
        </div>
        <div className="p-2.5 min-h-[72px]">
          <div className="font-bold text-slate-900 mb-1">Banking Details</div>
          <div className="text-slate-600 whitespace-pre-line leading-snug">
            {invoice.bankingDetails || ''}
          </div>
        </div>
        <div className="p-2.5 min-h-[72px]">
          <div className="font-bold text-slate-900 mb-1">Other Details</div>
          <div className="text-slate-600 whitespace-pre-line leading-snug">
            {invoice.otherDetails || ''}
          </div>
        </div>
      </div>
    </div>
  );
};
