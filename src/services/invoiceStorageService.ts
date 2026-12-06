export interface InvoiceItem {
  id: string;
  productId?: string;
  productName: string;
  quantity: number;
  rate: number;
  amount: number;
}

export interface ShopInvoiceProfile {
  shopId: string;
  shopLogoUrl?: string;
  shopName: string;
  shopSubtitle?: string;
  shopAddress?: string;
  shopPhone?: string;
  shopEmail?: string;
  shopTaxId?: string;
  currencyPrefix?: string;
  payableTo?: string;
  bankingDetails?: string;
  otherDetails?: string;
  signatureName?: string;
  signatureImageUrl?: string;
  updatedAt: string;
}

export interface LocalInvoice {
  id: string;
  invoiceNumber: string;
  invoiceDate: string; // YYYY-MM-DD
  shopId: string;
  // Shop Header Info (Shop — never Company)
  shopLogoUrl?: string;
  shopName: string;
  shopSubtitle?: string;
  shopAddress?: string;
  shopPhone?: string;
  shopEmail?: string;
  shopTaxId?: string;
  // Bill To
  billToName: string;
  billToAddress?: string;
  billToEmail?: string;
  billToPhone?: string;
  billToTaxId?: string;
  // Ship To
  shipTo?: string;
  // Line items
  items: InvoiceItem[];
  // Totals
  currencyPrefix: string; // e.g., 'Sh'
  total: number;
  grandTotal: number;
  amountPaid: number;
  balance: number;
  // Notes, Signature & Bottom Footer
  pleaseNote?: string;
  signatureName?: string;
  signatureImageUrl?: string;
  payableTo?: string;
  bankingDetails?: string;
  otherDetails?: string;
  createdAt: string;
  updatedAt: string;
}

const INVOICES_STORAGE_KEY = 'diocres_local_invoices_v1';
const SHOP_PROFILES_STORAGE_KEY = 'diocres_shop_invoice_profiles_v1';

export function formatInvoiceDateDDMMYYYY(ymd: string): string {
  if (!ymd) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd.trim());
  if (match) {
    return `${match[3]}-${match[2]}-${match[1]}`;
  }
  return ymd;
}

export function formatInvoiceNumber2(value: number): string {
  const num = Number.isFinite(value) ? value : 0;
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatInvoiceMoney(value: number, prefix: string = 'Sh'): string {
  const cleanPrefix = (prefix || 'Sh').trim();
  return `${cleanPrefix} ${formatInvoiceNumber2(value)}`;
}

export const InvoiceStorageService = {
  getAllInvoices(): LocalInvoice[] {
    try {
      const raw = localStorage.getItem(INVOICES_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((inv): inv is LocalInvoice => Boolean(inv && typeof inv === 'object' && inv.id))
        .sort((a, b) => {
          const tA = new Date(b.updatedAt || b.createdAt || 0).getTime();
          const tB = new Date(a.updatedAt || a.createdAt || 0).getTime();
          return tA - tB;
        });
    } catch {
      return [];
    }
  },

  saveInvoice(invoice: LocalInvoice): LocalInvoice[] {
    const existing = this.getAllInvoices();
    const idx = existing.findIndex(i => i.id === invoice.id);
    const updated =
      idx >= 0
        ? existing.map((item, i) => (i === idx ? invoice : item))
        : [invoice, ...existing];
    try {
      localStorage.setItem(INVOICES_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // If quota exceeded due to large embedded images, retry stripping oversized logos on oldest entries
      const slim = updated.map(item =>
        item.id === invoice.id
          ? item
          : { ...item, shopLogoUrl: item.shopLogoUrl && item.shopLogoUrl.length > 250000 ? undefined : item.shopLogoUrl }
      );
      localStorage.setItem(INVOICES_STORAGE_KEY, JSON.stringify(slim));
      return slim;
    }
    return updated;
  },

  deleteInvoice(invoiceId: string): LocalInvoice[] {
    const updated = this.getAllInvoices().filter(i => i.id !== invoiceId);
    try {
      localStorage.setItem(INVOICES_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // ignore
    }
    return updated;
  },

  getNextInvoiceNumber(shopId?: string): string {
    const all = this.getAllInvoices();
    const scoped = shopId ? all.filter(i => i.shopId === shopId) : all;
    const list = scoped.length > 0 ? scoped : all;

    let maxNum = 0;
    let detectedPrefix = 'INV';
    for (const inv of list) {
      const m = /^([A-Za-z\-_]*?)(\d+)$/.exec((inv.invoiceNumber || '').trim());
      if (m) {
        const n = parseInt(m[2], 10);
        if (Number.isFinite(n) && n > maxNum) {
          maxNum = n;
          if (m[1]) detectedPrefix = m[1];
        }
      }
    }
    return `${detectedPrefix}${maxNum + 1}`;
  },

  getAllShopProfiles(): Record<string, ShopInvoiceProfile> {
    try {
      const raw = localStorage.getItem(SHOP_PROFILES_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  },

  getShopProfile(shopId: string): ShopInvoiceProfile | null {
    const key = shopId || '__default_shop__';
    const all = this.getAllShopProfiles();
    if (all[key]) return all[key];

    // Fallback: recover shop info, logo, signature & footer from the most recent invoice for this shop
    const matchingInvoice = this.getAllInvoices().find(inv =>
      shopId ? inv.shopId === shopId : true
    );
    if (!matchingInvoice) return null;

    return {
      shopId: key,
      shopLogoUrl: matchingInvoice.shopLogoUrl,
      shopName: matchingInvoice.shopName,
      shopSubtitle: matchingInvoice.shopSubtitle,
      shopAddress: matchingInvoice.shopAddress,
      shopPhone: matchingInvoice.shopPhone,
      shopEmail: matchingInvoice.shopEmail,
      shopTaxId: matchingInvoice.shopTaxId,
      currencyPrefix: matchingInvoice.currencyPrefix || 'Sh',
      payableTo: matchingInvoice.payableTo,
      bankingDetails: matchingInvoice.bankingDetails,
      otherDetails: matchingInvoice.otherDetails,
      signatureName: matchingInvoice.signatureName,
      signatureImageUrl: matchingInvoice.signatureImageUrl,
      updatedAt: matchingInvoice.updatedAt || matchingInvoice.createdAt,
    };
  },

  saveShopProfile(shopId: string, profile: ShopInvoiceProfile): void {
    const key = shopId || '__default_shop__';
    const all = this.getAllShopProfiles();
    all[key] = { ...profile, shopId: key };
    try {
      localStorage.setItem(SHOP_PROFILES_STORAGE_KEY, JSON.stringify(all));
    } catch {
      // ignore storage quota errors
    }
  },

  updateShopProfilePatch(
    shopId: string,
    patch: Partial<ShopInvoiceProfile>
  ): ShopInvoiceProfile {
    const key = shopId || '__default_shop__';
    const existing = this.getShopProfile(key);
    const merged: ShopInvoiceProfile = {
      shopId: key,
      shopName: existing?.shopName || '',
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.saveShopProfile(key, merged);
    return merged;
  },
};
