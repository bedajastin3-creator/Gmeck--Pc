import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Plus,
  Trash2,
  Search,
  X,
  Pencil,
  Package,
  Check,
  ChevronDown,
  Loader2,
  Ban,
  RotateCcw,
  ArrowLeft,
  ClipboardList,
  Store,
  Warehouse,
  User as UserIcon,
  Calendar,
  Phone,
  Download,
  FileDown,
  Printer,
  PackagePlus,
  UserPlus,
  Truck,
  RefreshCw,
  Save,
  FileText,
  Send,
  DollarSign,
  History,
  Clock,
  AlertTriangle,
  CheckCircle2,
  Wallet,
  ArrowUpRight,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { PurchaseIcon } from '../common/PurchaseIcon';
import { PurchaseService } from '../../services/purchaseService';
import { ProductService } from '../../services/productService';
import { DebtService, SupplierPayableItem } from '../../services/debtService';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import {
  downloadPurchasesReportPdf,
  downloadSinglePurchasePdf,
  printPurchasesReportPdf,
  printSinglePurchasePdf,
} from '../../utils/pdfExport';
import type { DebtPayment, PaymentMethod, Purchase } from '../../types';
import {
  getAdminManagedShops,
  hasAdminAccess,
  isPlatformAdmin,
  isShopAdmin,
} from '../../utils/permissions';

const PAGE_SIZE = 15;
const SAVED_SUPPLIERS_KEY = 'omnibiz_saved_suppliers_v1';
const DELETED_SUPPLIERS_KEY = 'omnibiz_deleted_suppliers_v1';
const PURCHASE_DRAFTS_KEY = 'omnibiz_purchase_drafts_v1';
const PURCHASE_WIP_KEY = 'omnibiz_purchase_wip_v1';
type PurchasePeriodFilter = 'all' | 'day' | 'week' | 'month' | 'custom';

interface SavedSupplier {
  id?: string;
  shopId?: string;
  shopName?: string;
  name: string;
  phone?: string;
  notes?: string;
  sourceKeys?: string[];
  updatedAt?: string;
}

interface SupplierDirectoryItem {
  id: string;
  shopId: string;
  shopName: string;
  name: string;
  phone?: string;
  notes?: string;
  sourceKeys: string[];
  purchaseCount: number;
  totalSpent: number;
  lastPurchaseDate?: string;
  isSaved: boolean;
  // Credit & Debt Management ("Wanatudai") payment progress metrics
  totalObligation: number;
  totalPaid: number;
  creditRemaining: number;
  creditTotal: number;
  creditPaid: number;
  progressPct: number;
  openDebtCount: number;
  overdueDebtCount: number;
  hasPaymentHistory: boolean;
  payables: SupplierPayableItem[];
}

function makeScopedSupplierKey(shopId: string, nameKey: string): string {
  return `${shopId || '__unassigned__'}::${nameKey.trim().toLowerCase()}`;
}

function loadSavedSuppliers(): SavedSupplier[] {
  try {
    const raw = localStorage.getItem(SAVED_SUPPLIERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s: any) => s && typeof s.name === 'string' && s.name.trim())
      .map((s: any) => {
        const cleanName = s.name.trim();
        const cleanShopId =
          typeof s.shopId === 'string' && s.shopId.trim() ? s.shopId.trim() : undefined;
        return {
          id:
            typeof s.id === 'string' && s.id.trim()
              ? s.id.trim()
              : `sup_${cleanShopId || 'legacy'}_${cleanName.toLowerCase()}`,
          shopId: cleanShopId,
          shopName:
            typeof s.shopName === 'string' && s.shopName.trim() ? s.shopName.trim() : undefined,
          name: cleanName,
          phone: typeof s.phone === 'string' && s.phone.trim() ? s.phone.trim() : undefined,
          notes: typeof s.notes === 'string' && s.notes.trim() ? s.notes.trim() : undefined,
          sourceKeys: Array.isArray(s.sourceKeys)
            ? s.sourceKeys
                .filter((k: any) => typeof k === 'string' && k.trim())
                .map((k: string) => k.trim().toLowerCase())
            : [],
          updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
        };
      });
  } catch {
    return [];
  }
}

function persistSavedSuppliers(list: SavedSupplier[]) {
  try {
    localStorage.setItem(SAVED_SUPPLIERS_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

function loadDeletedSupplierKeys(): string[] {
  try {
    const raw = localStorage.getItem(DELETED_SUPPLIERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((k: any) => typeof k === 'string' && k.trim())
      .map((k: string) => k.trim().toLowerCase());
  } catch {
    return [];
  }
}

function persistDeletedSupplierKeys(keys: string[]) {
  try {
    localStorage.setItem(DELETED_SUPPLIERS_KEY, JSON.stringify(Array.from(new Set(keys))));
  } catch {
    // ignore storage quota errors
  }
}

function toLocalYMD(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getPurchaseLocalYMD(purchase: Purchase): string {
  const rawDate = typeof purchase.date === 'string' ? purchase.date.trim() : '';
  const exactOrPrefix = /^(\d{4}-\d{2}-\d{2})/.exec(rawDate);
  if (exactOrPrefix) {
    return exactOrPrefix[1];
  }
  if (rawDate) {
    const parsedDate = new Date(rawDate);
    if (!Number.isNaN(parsedDate.getTime())) {
      return toLocalYMD(parsedDate);
    }
  }
  const d = new Date(purchase.createdAt);
  if (!Number.isNaN(d.getTime())) {
    return toLocalYMD(d);
  }
  return toLocalYMD(new Date());
}

function formatReadableYMD(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

interface PurchaseItemInput {
  rowId?: string;
  productId: string;
  productName?: string;
  sku?: string;
  quantity: number | string;
  unitCost: number | string;
  sellingPrice: number | string;
}

interface PurchaseDraft {
  id: string;
  draftNumber: string;
  shopId: string;
  shopName: string;
  businessLocationKey: string;
  destinationType: 'SHOP_FLOOR' | 'STORE';
  storeId?: string;
  storeName?: string;
  date: string;
  supplierName: string;
  supplierPhone?: string;
  invoiceNumber?: string;
  paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID';
  creditDueDate?: string;
  initialPaidAmount?: string;
  notes?: string;
  items: PurchaseItemInput[];
  totalAmount: number;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

function generateDraftNumber(): string {
  const now = new Date();
  const ymd = toLocalYMD(now).replace(/-/g, '');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `DRF-${ymd}-${rand}`;
}

function loadPurchaseDrafts(): PurchaseDraft[] {
  try {
    const raw = localStorage.getItem(PURCHASE_DRAFTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((d: any) => d && typeof d.id === 'string')
      .map((d: any): PurchaseDraft => ({
        id: d.id,
        draftNumber: typeof d.draftNumber === 'string' && d.draftNumber ? d.draftNumber : 'DRF-LOCAL',
        shopId: typeof d.shopId === 'string' ? d.shopId : '',
        shopName: typeof d.shopName === 'string' && d.shopName ? d.shopName : 'Shop',
        businessLocationKey: typeof d.businessLocationKey === 'string' ? d.businessLocationKey : '',
        destinationType: d.destinationType === 'STORE' ? 'STORE' : 'SHOP_FLOOR',
        storeId: typeof d.storeId === 'string' && d.storeId ? d.storeId : undefined,
        storeName: typeof d.storeName === 'string' && d.storeName ? d.storeName : undefined,
        date: typeof d.date === 'string' && d.date ? d.date : toLocalYMD(new Date()),
        supplierName: typeof d.supplierName === 'string' ? d.supplierName : '',
        supplierPhone: typeof d.supplierPhone === 'string' ? d.supplierPhone : undefined,
        invoiceNumber: typeof d.invoiceNumber === 'string' ? d.invoiceNumber : undefined,
        paymentStatus:
          d.paymentStatus === 'PARTIAL' || d.paymentStatus === 'UNPAID' ? d.paymentStatus : 'PAID',
        creditDueDate: typeof d.creditDueDate === 'string' ? d.creditDueDate : undefined,
        initialPaidAmount:
          typeof d.initialPaidAmount === 'string' ? d.initialPaidAmount : undefined,
        notes: typeof d.notes === 'string' ? d.notes : undefined,
        items: Array.isArray(d.items)
          ? d.items
              .filter((it: any) => it && typeof it.productId === 'string' && it.productId)
              .map((it: any, idx: number) => ({
                rowId: typeof it.rowId === 'string' ? it.rowId : `${it.productId}-${idx}`,
                productId: it.productId,
                productName: typeof it.productName === 'string' ? it.productName : undefined,
                sku: typeof it.sku === 'string' ? it.sku : undefined,
                quantity: it.quantity ?? '1',
                unitCost: it.unitCost ?? '',
                sellingPrice: it.sellingPrice ?? '',
              }))
          : [],
        totalAmount: Number(d.totalAmount) || 0,
        createdByUserId: typeof d.createdByUserId === 'string' ? d.createdByUserId : '',
        createdByName: typeof d.createdByName === 'string' ? d.createdByName : 'User',
        createdAt: typeof d.createdAt === 'string' ? d.createdAt : new Date().toISOString(),
        updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : new Date().toISOString(),
      }))
      .sort(
        (a: PurchaseDraft, b: PurchaseDraft) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );
  } catch {
    return [];
  }
}

function persistPurchaseDrafts(drafts: PurchaseDraft[]) {
  try {
    localStorage.setItem(PURCHASE_DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // ignore storage quota errors
  }
}

interface PurchaseWipState {
  editingDraftId: string | null;
  purchaseShopId: string;
  businessLocationKey: string;
  destinationType: 'SHOP_FLOOR' | 'STORE';
  purchaseStoreId: string;
  purchaseDate: string;
  supplierName: string;
  supplierPhone: string;
  invoiceNumber: string;
  paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID';
  creditDueDate?: string;
  initialPaidAmount?: string;
  notes: string;
  items: PurchaseItemInput[];
  updatedAt: string;
}

function loadPurchaseWip(): PurchaseWipState | null {
  try {
    const raw = localStorage.getItem(PURCHASE_WIP_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object') return null;
    return {
      editingDraftId: typeof d.editingDraftId === 'string' && d.editingDraftId ? d.editingDraftId : null,
      purchaseShopId: typeof d.purchaseShopId === 'string' ? d.purchaseShopId : '',
      businessLocationKey: typeof d.businessLocationKey === 'string' ? d.businessLocationKey : '',
      destinationType: d.destinationType === 'STORE' ? 'STORE' : 'SHOP_FLOOR',
      purchaseStoreId: typeof d.purchaseStoreId === 'string' ? d.purchaseStoreId : '',
      purchaseDate: typeof d.purchaseDate === 'string' && d.purchaseDate ? d.purchaseDate : toLocalYMD(new Date()),
      supplierName: typeof d.supplierName === 'string' ? d.supplierName : '',
      supplierPhone: typeof d.supplierPhone === 'string' ? d.supplierPhone : '',
      invoiceNumber: typeof d.invoiceNumber === 'string' ? d.invoiceNumber : '',
      paymentStatus:
        d.paymentStatus === 'PARTIAL' || d.paymentStatus === 'UNPAID' ? d.paymentStatus : 'PAID',
      creditDueDate: typeof d.creditDueDate === 'string' ? d.creditDueDate : '',
      initialPaidAmount: typeof d.initialPaidAmount === 'string' ? d.initialPaidAmount : '',
      notes: typeof d.notes === 'string' ? d.notes : '',
      items: Array.isArray(d.items)
        ? d.items.filter((it: any) => it && typeof it.productId === 'string' && it.productId)
        : [],
      updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function savePurchaseWip(wip: PurchaseWipState): void {
  try {
    localStorage.setItem(PURCHASE_WIP_KEY, JSON.stringify(wip));
  } catch {
    // ignore storage quota errors
  }
}

function clearPurchaseWip(): void {
  try {
    localStorage.removeItem(PURCHASE_WIP_KEY);
  } catch {
    // ignore storage errors
  }
}

export const AdminPurchases: React.FC = () => {
  const {
    currentUser,
    dbState,
    addToast,
    selectedShopId,
    currentShop,
    purchasesSubTab,
    setPurchasesSubTab,
    purchasesNavTick,
    pullLatestNow,
    syncStatus,
  } = useApp();

  const [isEditMode, setIsEditMode] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null);
  const [voidingPurchase, setVoidingPurchase] = useState<Purchase | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);

  // Purchase Return modal state
  const [returningPurchase, setReturningPurchase] = useState<Purchase | null>(null);
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState('');
  const [returnError, setReturnError] = useState('');
  const [isReturning, setIsReturning] = useState(false);

  // List search, period filter & pagination
  const todayYMD = toLocalYMD(new Date());
  const yesterdayYMD = (() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return toLocalYMD(d);
  })();
  const [searchQuery, setSearchQuery] = useState('');
  const [periodFilter, setPeriodFilter] = useState<PurchasePeriodFilter>('all');
  const [selectedDayDate, setSelectedDayDate] = useState(() => toLocalYMD(new Date()));
  const [customStartDate, setCustomStartDate] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return toLocalYMD(d);
  });
  const [customEndDate, setCustomEndDate] = useState(() => toLocalYMD(new Date()));
  const [searchPeriodOnly, setSearchPeriodOnly] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isPrintingPdf, setIsPrintingPdf] = useState(false);
  const [downloadingPurchaseId, setDownloadingPurchaseId] = useState<string | null>(null);
  const [printingPurchaseId, setPrintingPurchaseId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Return List search, period filter & pagination
  const [returnSearchQuery, setReturnSearchQuery] = useState('');
  const [returnPeriod, setReturnPeriod] = useState<'ALL' | 'TODAY' | 'WEEK' | 'MONTH'>('ALL');
  const [visibleReturnsCount, setVisibleReturnsCount] = useState(PAGE_SIZE);

  const initialWip = useMemo(() => loadPurchaseWip(), []);

  // Form state (full-page Add / Edit Purchase)
  const [purchaseShopId, setPurchaseShopId] = useState(() => initialWip?.purchaseShopId || '');
  const [businessLocationKey, setBusinessLocationKey] = useState(
    () => initialWip?.businessLocationKey || ''
  );
  const [destinationType, setDestinationType] = useState<'SHOP_FLOOR' | 'STORE'>(
    () => initialWip?.destinationType || 'SHOP_FLOOR'
  );
  const [purchaseStoreId, setPurchaseStoreId] = useState(() => initialWip?.purchaseStoreId || '');
  const [purchaseDate, setPurchaseDate] = useState(
    () => initialWip?.purchaseDate || toLocalYMD(new Date())
  );
  const [supplierName, setSupplierName] = useState(() => initialWip?.supplierName || '');
  const [supplierPhone, setSupplierPhone] = useState(() => initialWip?.supplierPhone || '');
  const [invoiceNumber, setInvoiceNumber] = useState(() => initialWip?.invoiceNumber || '');
  const [paymentStatus, setPaymentStatus] = useState<'PAID' | 'PARTIAL' | 'UNPAID'>(
    () => initialWip?.paymentStatus || 'PAID'
  );
  const [creditDueDate, setCreditDueDate] = useState(() => initialWip?.creditDueDate || '');
  const [initialPaidAmount, setInitialPaidAmount] = useState(
    () => initialWip?.initialPaidAmount || ''
  );
  const [notes, setNotes] = useState(() => initialWip?.notes || '');
  const [items, setItems] = useState<PurchaseItemInput[]>(() => initialWip?.items || []);
  const [formError, setFormError] = useState('');
  const [isSavingPurchase, setIsSavingPurchase] = useState(false);
  const isSavingPurchaseRef = useRef(false);
  const [isRefreshingPurchases, setIsRefreshingPurchases] = useState(false);
  const [purchaseProductSearch, setPurchaseProductSearch] = useState('');
  const [purchaseSearchLimit, setPurchaseSearchLimit] = useState(PAGE_SIZE);
  const purchaseProductSearchRef = useRef<HTMLInputElement>(null);

  // Local purchase drafts (stored strictly in localStorage until submitted to database)
  const [purchaseDrafts, setPurchaseDrafts] = useState<PurchaseDraft[]>(() => loadPurchaseDrafts());
  const [editingDraftId, setEditingDraftId] = useState<string | null>(
    () => initialWip?.editingDraftId || null
  );
  const [purchaseListMode, setPurchaseListMode] = useState<'submitted' | 'drafts'>('submitted');
  const [draftToDelete, setDraftToDelete] = useState<PurchaseDraft | null>(null);
  const [submittingDraftId, setSubmittingDraftId] = useState<string | null>(null);
  const skipNextAddInitRef = useRef(false);

  // Inline Create Product Modal state (from Add/Edit Purchase page)
  const [isCreateProductOpen, setIsCreateProductOpen] = useState(false);
  const [newProdName, setNewProdName] = useState('');
  const [newProdVariation, setNewProdVariation] = useState('');
  const [newProdCategoryId, setNewProdCategoryId] = useState('');
  const [newProdUnit, setNewProdUnit] = useState('pcs');
  const [newProdBuyPrice, setNewProdBuyPrice] = useState('');
  const [newProdSellPrice, setNewProdSellPrice] = useState('');
  const [newProdSku, setNewProdSku] = useState('');
  const [newProdMinStock, setNewProdMinStock] = useState('0');
  const [newProdSecondLocationKey, setNewProdSecondLocationKey] = useState('');
  const [createProdError, setCreateProdError] = useState('');
  const [isCreatingProduct, setIsCreatingProduct] = useState(false);

  // Saved suppliers directory + Add/Edit/Delete Supplier state + Create Purchase vendor search
  const [savedSuppliers, setSavedSuppliers] = useState<SavedSupplier[]>(() => loadSavedSuppliers());
  const [deletedSupplierKeys, setDeletedSupplierKeys] = useState<string[]>(() =>
    loadDeletedSupplierKeys()
  );
  const [isAddSupplierOpen, setIsAddSupplierOpen] = useState(false);
  const [editingSupplierTarget, setEditingSupplierTarget] = useState<SupplierDirectoryItem | null>(
    null
  );
  const [newSupplierName, setNewSupplierName] = useState('');
  const [newSupplierPhone, setNewSupplierPhone] = useState('');
  const [newSupplierNotes, setNewSupplierNotes] = useState('');
  const [newSupplierShopId, setNewSupplierShopId] = useState('');
  const [newSupplierError, setNewSupplierError] = useState('');
  const [supplierToDelete, setSupplierToDelete] = useState<SupplierDirectoryItem | null>(null);
  const [vendorSearchQuery, setVendorSearchQuery] = useState('');
  const [isVendorSearchOpen, setIsVendorSearchOpen] = useState(false);
  const vendorSearchBoxRef = useRef<HTMLDivElement>(null);
  const [supplierListSearch, setSupplierListSearch] = useState('');
  const [supplierListShopFilter, setSupplierListShopFilter] = useState('ALL');

  // Pay Supplier from Supplier List Modal state
  const [payingSupplierId, setPayingSupplierId] = useState<string | null>(null);
  const [payTargetItemId, setPayTargetItemId] = useState<string>('AUTO');
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payDate, setPayDate] = useState(() => toLocalYMD(new Date()));
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [payNotes, setPayNotes] = useState('');
  const [payError, setPayError] = useState('');
  const [isSubmittingSupplierPay, setIsSubmittingSupplierPay] = useState(false);

  const canRecordPurchase = true;
  const settings = dbState.settings;
  const platformAdmin = currentUser ? isPlatformAdmin(currentUser) : false;
  const shopAdmin = currentUser ? isShopAdmin(currentUser) : false;
  const canSelectPurchaseDate = platformAdmin || shopAdmin;
  const isSeller = currentUser ? !hasAdminAccess(currentUser) : false;

  const availableShops = useMemo(() => {
    const allShops = dbState.shops || [];
    if (!currentUser) return [];
    if (platformAdmin) return allShops;
    if (shopAdmin) return getAdminManagedShops(currentUser, allShops);
    return allShops.filter(s => {
      const assigned = currentUser.assignedShopIds || [];
      return assigned.length === 0 || assigned.includes(s.id);
    });
  }, [dbState.shops, currentUser, platformAdmin, shopAdmin]);

  const visibleShopIdSet = useMemo(() => new Set(availableShops.map(s => s.id)), [availableShops]);

  const visibleProducts = useMemo(
    () =>
      (dbState.products || []).filter(
        p => platformAdmin || (!!p.shopId && visibleShopIdSet.has(p.shopId))
      ),
    [dbState.products, platformAdmin, visibleShopIdSet]
  );

  const shopProducts = useMemo(
    () =>
      visibleProducts.filter(
        p => !purchaseShopId || purchaseShopId === 'ALL' || p.shopId === purchaseShopId
      ),
    [visibleProducts, purchaseShopId]
  );

  const purchaseProductPool = shopProducts.length > 0 ? shopProducts : visibleProducts;

  const purchaseSearchResults = useMemo(() => {
    const raw = purchaseProductSearch.trim().toLowerCase();
    if (!raw) return [];
    const tokens = raw.split(/\s+/).filter(Boolean);
    const matches = purchaseProductPool.filter(p => {
      const hay = `${p.name || ''} ${p.sku || ''} ${p.barcode || ''} ${p.variation || ''}`.toLowerCase();
      return tokens.every(tok => hay.includes(tok));
    });
    return matches.sort((a, b) => {
      const aName = (a.name || '').toLowerCase();
      const bName = (b.name || '').toLowerCase();
      const aExact = aName === raw || (a.sku || '').toLowerCase() === raw ? 0 : 1;
      const bExact = bName === raw || (b.sku || '').toLowerCase() === raw ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aStarts = aName.startsWith(raw) ? 0 : 1;
      const bStarts = bName.startsWith(raw) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return aName.localeCompare(bName);
    });
  }, [purchaseProductPool, purchaseProductSearch]);

  // Compute active date range for Purchase List period filter
  const periodRange = useMemo(() => {
    const now = new Date();
    const today = toLocalYMD(now);
    if (periodFilter === 'day') {
      const targetDay = selectedDayDate && selectedDayDate <= today ? selectedDayDate : today;
      return {
        startDate: targetDay,
        endDate: targetDay,
        periodTitle: 'Daily Purchases Report',
        periodLabel: targetDay === today ? 'Day (Today)' : formatReadableYMD(targetDay),
        dateRangeText: formatReadableYMD(targetDay),
      };
    }
    if (periodFilter === 'week') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
      const startStr = toLocalYMD(start);
      return {
        startDate: startStr,
        endDate: today,
        periodTitle: 'Weekly Purchases Report',
        periodLabel: 'Week (Last 7 Days)',
        dateRangeText: `${formatReadableYMD(startStr)} - ${formatReadableYMD(today)}`,
      };
    }
    if (periodFilter === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      const startStr = toLocalYMD(start);
      return {
        startDate: startStr,
        endDate: today,
        periodTitle: 'Monthly Purchases Report',
        periodLabel: 'Month (This Month)',
        dateRangeText: `${formatReadableYMD(startStr)} - ${formatReadableYMD(today)}`,
      };
    }
    if (periodFilter === 'custom') {
      const s = customStartDate || today;
      const e = customEndDate || today;
      const [lo, hi] = s <= e ? [s, e] : [e, s];
      return {
        startDate: lo,
        endDate: hi,
        periodTitle: 'Custom Period Purchases Report',
        periodLabel: 'Custom Range',
        dateRangeText:
          lo === hi
            ? formatReadableYMD(lo)
            : `${formatReadableYMD(lo)} - ${formatReadableYMD(hi)}`,
      };
    }
    return {
      startDate: undefined as string | undefined,
      endDate: undefined as string | undefined,
      periodTitle: 'All Purchases Report',
      periodLabel: 'All Dates',
      dateRangeText: 'All Recorded Dates',
    };
  }, [periodFilter, selectedDayDate, customStartDate, customEndDate]);

  const storeNameMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const st of dbState.stores || []) {
      map[st.id] = st.name;
    }
    return map;
  }, [dbState.stores]);

  const isGlobalSearchActive =
    Boolean(searchQuery.trim()) && !searchPeriodOnly && periodFilter !== 'all';

  // Filter (period + multi-token search) -> sort by purchase date desc, then createdAt desc
  const purchases = useMemo(() => {
    if (!currentUser) return [];
    const base = PurchaseService.getPurchases(
      {
        shopId: isSeller
          ? currentShop?.id || selectedShopId
          : selectedShopId === 'ALL'
          ? undefined
          : selectedShopId,
      },
      currentUser
    );

    const rawQ = searchQuery.trim().toLowerCase();
    const tokens = rawQ ? rawQ.split(/\s+/).filter(Boolean) : [];
    const applyDateWindow = periodFilter !== 'all' && (!rawQ || searchPeriodOnly);

    const filtered = base.filter(purchase => {
      if (applyDateWindow && periodRange.startDate && periodRange.endDate) {
        const pYmd = getPurchaseLocalYMD(purchase);
        if (pYmd < periodRange.startDate || pYmd > periodRange.endDate) {
          return false;
        }
      }

      if (tokens.length === 0) return true;

      const storeLabel =
        purchase.storeName || (purchase.storeId ? storeNameMap[purchase.storeId] || '' : '');
      const itemsText = (purchase.items || [])
        .map(i => `${i.productName} ${i.productId}`)
        .join(' ');
      const haystack = [
        purchase.supplierName,
        purchase.supplierPhone || '',
        purchase.purchaseNumber,
        purchase.invoiceNumber || '',
        purchase.shopName || '',
        storeLabel,
        purchase.notes || '',
        purchase.paymentStatus,
        purchase.date || '',
        getPurchaseLocalYMD(purchase),
        purchase.createdByName || '',
        itemsText,
      ]
        .join(' ')
        .toLowerCase();

      return tokens.every(tok => haystack.includes(tok));
    });

    return [...filtered].sort((a, b) => {
      const ymdA = getPurchaseLocalYMD(a);
      const ymdB = getPurchaseLocalYMD(b);
      if (ymdA !== ymdB) return ymdB.localeCompare(ymdA);
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [
    dbState.purchases,
    searchQuery,
    periodFilter,
    periodRange,
    searchPeriodOnly,
    storeNameMap,
    selectedShopId,
    currentShop,
    currentUser,
    isSeller,
  ]);

  const listMetrics = useMemo(() => {
    const totalSpend = purchases.reduce((sum, p) => sum + (Number(p.totalAmount) || 0), 0);
    const totalUnits = purchases.reduce(
      (sum, p) => sum + (p.items || []).reduce((s, i) => s + (Number(i.quantity) || 0), 0),
      0
    );
    return {
      orderCount: purchases.length,
      totalSpend,
      totalUnits: Number(totalUnits.toFixed(3)),
    };
  }, [purchases]);

  // Shop-scoped local drafts & search filter
  const scopedDrafts = useMemo(() => {
    if (!currentUser) return [];
    const activeShopFilter = isSeller
      ? currentShop?.id || selectedShopId
      : selectedShopId === 'ALL'
        ? undefined
        : selectedShopId;

    return purchaseDrafts.filter(draft => {
      if (!draft.shopId) return true;
      if (!platformAdmin && !visibleShopIdSet.has(draft.shopId)) return false;
      if (activeShopFilter && activeShopFilter !== 'ALL' && draft.shopId !== activeShopFilter) {
        return false;
      }
      return true;
    });
  }, [
    purchaseDrafts,
    currentUser,
    isSeller,
    currentShop,
    selectedShopId,
    platformAdmin,
    visibleShopIdSet,
  ]);

  const filteredDrafts = useMemo(() => {
    const rawQ = searchQuery.trim().toLowerCase();
    const tokens = rawQ ? rawQ.split(/\s+/).filter(Boolean) : [];
    const list =
      tokens.length === 0
        ? scopedDrafts
        : scopedDrafts.filter(draft => {
            const storeLabel =
              draft.storeName || (draft.storeId ? storeNameMap[draft.storeId] || '' : '');
            const itemsText = (draft.items || [])
              .map(i => `${i.productName || ''} ${i.sku || ''} ${i.productId}`)
              .join(' ');
            const haystack = [
              draft.supplierName || 'Walk-in Supplier',
              draft.supplierPhone || '',
              draft.draftNumber,
              draft.invoiceNumber || '',
              draft.shopName || '',
              storeLabel,
              draft.notes || '',
              draft.paymentStatus,
              draft.date || '',
              itemsText,
            ]
              .join(' ')
              .toLowerCase();
            return tokens.every(tok => haystack.includes(tok));
          });

    return [...list].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }, [scopedDrafts, searchQuery, storeNameMap]);

  // Filter purchase returns (Return List)
  const purchaseReturns = useMemo(() => {
    if (!currentUser) return [];
    const raw = PurchaseService.getPurchaseReturns(
      {
        shopId: isSeller
          ? currentShop?.id || selectedShopId
          : selectedShopId === 'ALL'
          ? undefined
          : selectedShopId,
        search: returnSearchQuery,
      },
      currentUser
    );

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekAgo = startOfToday - 6 * 24 * 60 * 60 * 1000;
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

    const periodFiltered = raw.filter(ret => {
      if (returnPeriod === 'ALL') return true;
      const t = new Date(ret.createdAt).getTime();
      if (returnPeriod === 'TODAY') return t >= startOfToday;
      if (returnPeriod === 'WEEK') return t >= weekAgo;
      if (returnPeriod === 'MONTH') return t >= startOfMonth;
      return true;
    });

    return [...periodFiltered].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [
    dbState.purchaseReturns,
    returnSearchQuery,
    returnPeriod,
    selectedShopId,
    currentShop,
    currentUser,
    isSeller,
  ]);

  const returnMetrics = useMemo(() => {
    const totalReturns = purchaseReturns.length;
    const totalUnits = purchaseReturns.reduce((s, r) => s + (r.totalReturnQty || 0), 0);
    const totalValue = purchaseReturns.reduce((s, r) => s + (r.totalReturnAmount || 0), 0);
    return { totalReturns, totalUnits, totalValue };
  }, [purchaseReturns]);

  // Reset pagination on search, period, or shop change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [
    searchQuery,
    periodFilter,
    selectedDayDate,
    customStartDate,
    customEndDate,
    searchPeriodOnly,
    selectedShopId,
  ]);

  useEffect(() => {
    setVisibleReturnsCount(PAGE_SIZE);
  }, [returnSearchQuery, returnPeriod, selectedShopId]);

  const initNewPurchaseForm = (forceClear: boolean = false) => {
    const targetShop =
      (currentShop?.id && visibleShopIdSet.has(currentShop.id) ? currentShop.id : undefined) ||
      (selectedShopId !== 'ALL' && visibleShopIdSet.has(selectedShopId)
        ? selectedShopId
        : availableShops[0]?.id) ||
      '';
    if (forceClear) {
      clearPurchaseWip();
    }
    setPurchaseShopId(targetShop);
    setBusinessLocationKey('');
    setDestinationType('SHOP_FLOOR');
    setPurchaseStoreId('');
    setPurchaseDate(toLocalYMD(new Date()));
    setSupplierName('');
    setSupplierPhone('');
    setInvoiceNumber('');
    setPaymentStatus('PAID');
    setCreditDueDate('');
    setInitialPaidAmount('');
    setNotes('');
    setIsEditMode(false);
    setEditingPurchase(null);
    setEditingDraftId(null);

    setItems([]);
    setPurchaseProductSearch('');
    setPurchaseSearchLimit(PAGE_SIZE);
    setVendorSearchQuery('');
    setIsVendorSearchOpen(false);
    setFormError('');
  };

  // Ensure default shop is selected if empty on Add Purchase
  useEffect(() => {
    if (!isEditMode && !purchaseShopId && availableShops.length > 0) {
      const targetShop =
        (currentShop?.id && visibleShopIdSet.has(currentShop.id) ? currentShop.id : undefined) ||
        (selectedShopId !== 'ALL' && visibleShopIdSet.has(selectedShopId)
          ? selectedShopId
          : availableShops[0]?.id) ||
        '';
      if (targetShop) {
        setPurchaseShopId(targetShop);
      }
    }
  }, [isEditMode, purchaseShopId, availableShops, currentShop?.id, selectedShopId, visibleShopIdSet]);

  // Auto-persist active new purchase / draft work locally so it never disappears on glitches or tab switches
  useEffect(() => {
    if (isEditMode || editingPurchase) return;
    const hasWork =
      items.length > 0 ||
      Boolean(businessLocationKey) ||
      Boolean(supplierName.trim()) ||
      Boolean(supplierPhone.trim()) ||
      Boolean(invoiceNumber.trim()) ||
      Boolean(creditDueDate.trim()) ||
      Boolean(initialPaidAmount.trim()) ||
      Boolean(notes.trim()) ||
      Boolean(editingDraftId);
    if (!hasWork) {
      clearPurchaseWip();
      return;
    }
    savePurchaseWip({
      editingDraftId,
      purchaseShopId,
      businessLocationKey,
      destinationType,
      purchaseStoreId,
      purchaseDate,
      supplierName,
      supplierPhone,
      invoiceNumber,
      paymentStatus,
      creditDueDate,
      initialPaidAmount,
      notes,
      items,
      updatedAt: new Date().toISOString(),
    });
  }, [
    isEditMode,
    editingPurchase,
    editingDraftId,
    purchaseShopId,
    businessLocationKey,
    destinationType,
    purchaseStoreId,
    purchaseDate,
    supplierName,
    supplierPhone,
    invoiceNumber,
    paymentStatus,
    creditDueDate,
    initialPaidAmount,
    notes,
    items,
  ]);

  // Clicking "Add Purchase" in menu exits submitted-purchase edit mode without wiping in-progress new purchase work
  const prevNavTickRef = useRef(purchasesNavTick);
  useEffect(() => {
    if (prevNavTickRef.current === purchasesNavTick) return;
    prevNavTickRef.current = purchasesNavTick;
    skipNextAddInitRef.current = false;
    if (purchasesSubTab === 'add') {
      if (isEditMode || editingPurchase) {
        initNewPurchaseForm(true);
      }
    } else {
      setEditingPurchase(null);
      setIsEditMode(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchasesNavTick, purchasesSubTab]);

  // Close Create Purchase vendor search dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        vendorSearchBoxRef.current &&
        !vendorSearchBoxRef.current.contains(event.target as Node)
      ) {
        setIsVendorSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Keep local purchase drafts synced across windows (never expire until user removes or submits)
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === PURCHASE_DRAFTS_KEY) {
        setPurchaseDrafts(loadPurchaseDrafts());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const shopNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const sh of dbState.shops || []) {
      map[sh.id] = sh.name;
    }
    return map;
  }, [dbState.shops]);

  // Build shop-scoped Supplier Directory:
  // Each supplier belongs to the Shop that created it and is visible ONLY to that shop's Shop Admin/users and Platform Admin.
  const supplierDirectory = useMemo<SupplierDirectoryItem[]>(() => {
    if (!currentUser) return [];
    const deletedSet = new Set(deletedSupplierKeys.map(k => k.toLowerCase()));
    const isDeletedForShop = (shopId: string, nameKey: string) =>
      deletedSet.has(makeScopedSupplierKey(shopId, nameKey)) || deletedSet.has(nameKey);

    const entries = new Map<string, SupplierDirectoryItem>();
    const aliasToPrimaryKey = new Map<string, string>();

    const allPurchasesSorted = [...(dbState.purchases || [])].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    // Helper for legacy saved suppliers missing shopId: infer shop from matching purchase if any
    const inferredShopByLegacyName = new Map<string, string>();
    for (const p of allPurchasesSorted) {
      const cleanName = (p.supplierName || '').trim();
      if (!cleanName || !p.shopId) continue;
      const k = cleanName.toLowerCase();
      if (!inferredShopByLegacyName.has(k)) {
        inferredShopByLegacyName.set(k, p.shopId);
      }
    }

    // 1. Seed from savedSuppliers first (strictly scoped by shopId)
    for (const s of savedSuppliers) {
      const cleanName = s.name.trim();
      if (!cleanName || cleanName.toLowerCase() === 'walk-in supplier') continue;
      const nameKey = cleanName.toLowerCase();
      const resolvedShopId = s.shopId || inferredShopByLegacyName.get(nameKey) || '';

      // Enforce shop visibility: non-platform admins ONLY see suppliers belonging to their accessible shop(s)
      if (!platformAdmin) {
        if (!resolvedShopId || !visibleShopIdSet.has(resolvedShopId)) continue;
      }

      if (isDeletedForShop(resolvedShopId, nameKey)) continue;

      const scopedKey = makeScopedSupplierKey(resolvedShopId, nameKey);
      const sourceKeys = Array.from(
        new Set([nameKey, ...(s.sourceKeys || []).map(k => k.toLowerCase())])
      );
      entries.set(scopedKey, {
        id: s.id || `sup_${scopedKey}`,
        shopId: resolvedShopId,
        shopName:
          (resolvedShopId && shopNameById[resolvedShopId]) ||
          s.shopName ||
          (resolvedShopId ? 'Unknown Shop' : 'Unassigned'),
        name: cleanName,
        phone: s.phone?.trim() || undefined,
        notes: s.notes?.trim() || undefined,
        sourceKeys,
        purchaseCount: 0,
        totalSpent: 0,
        lastPurchaseDate: undefined,
        isSaved: true,
        totalObligation: 0,
        totalPaid: 0,
        creditRemaining: 0,
        creditTotal: 0,
        creditPaid: 0,
        progressPct: 0,
        openDebtCount: 0,
        overdueDebtCount: 0,
        hasPaymentHistory: false,
        payables: [],
      });
      for (const alias of sourceKeys) {
        aliasToPrimaryKey.set(makeScopedSupplierKey(resolvedShopId, alias), scopedKey);
      }
    }

    // 2. Merge accessible historical purchases scoped to each purchase's shopId
    const accessiblePurchases = allPurchasesSorted.filter(
      p => !!p.shopId && (platformAdmin || visibleShopIdSet.has(p.shopId))
    );

    for (const p of accessiblePurchases) {
      const cleanName = (p.supplierName || '').trim();
      if (!cleanName || cleanName.toLowerCase() === 'walk-in supplier') continue;
      const pShopId = p.shopId;
      const rawNameKey = cleanName.toLowerCase();
      const rawScopedKey = makeScopedSupplierKey(pShopId, rawNameKey);
      const mappedKey = aliasToPrimaryKey.get(rawScopedKey);
      const targetKey = mappedKey || rawScopedKey;

      if (!mappedKey && isDeletedForShop(pShopId, rawNameKey)) continue;

      let item = entries.get(targetKey);
      if (!item) {
        item = {
          id: `sup_${rawScopedKey}`,
          shopId: pShopId,
          shopName: shopNameById[pShopId] || p.shopName || 'Unknown Shop',
          name: cleanName,
          phone: p.supplierPhone?.trim() || undefined,
          notes: undefined,
          sourceKeys: [rawNameKey],
          purchaseCount: 0,
          totalSpent: 0,
          lastPurchaseDate: undefined,
          isSaved: false,
          totalObligation: 0,
          totalPaid: 0,
          creditRemaining: 0,
          creditTotal: 0,
          creditPaid: 0,
          progressPct: 0,
          openDebtCount: 0,
          overdueDebtCount: 0,
          hasPaymentHistory: false,
          payables: [],
        };
        entries.set(targetKey, item);
        aliasToPrimaryKey.set(rawScopedKey, targetKey);
      } else if (!item.phone && p.supplierPhone?.trim()) {
        item.phone = p.supplierPhone.trim();
      }

      if ((p as any).status !== 'VOIDED') {
        item.purchaseCount += 1;
        item.totalSpent += p.totalAmount || 0;
        const pDate = getPurchaseLocalYMD(p);
        if (!item.lastPurchaseDate || pDate > item.lastPurchaseDate) {
          item.lastPurchaseDate = pDate;
        }
      }
    }

    // 3. Enrich every supplier with live Debt Management ("Wanatudai") & credit purchase paying progress
    for (const item of entries.values()) {
      const payables = DebtService.getSupplierPayables(
        {
          shopId: item.shopId,
          supplierName: item.name,
          sourceKeys: item.sourceKeys,
        },
        currentUser
      );
      item.payables = payables;
      const openPayables = payables.filter(p => p.remainingAmount > 0);
      const creditTotal = Number(payables.reduce((sum, p) => sum + p.totalAmount, 0).toFixed(2));
      const creditRemaining = Number(
        openPayables.reduce((sum, p) => sum + p.remainingAmount, 0).toFixed(2)
      );
      const openCreditTotal = Number(
        openPayables.reduce((sum, p) => sum + p.totalAmount, 0).toFixed(2)
      );
      const openCreditPaid = Math.max(0, Number((openCreditTotal - creditRemaining).toFixed(2)));
      const allCreditPaid = Math.max(0, Number((creditTotal - creditRemaining).toFixed(2)));

      // Progress strictly tracks active/open credit purchases (0% until payments begin on them).
      // Only when all credit purchases are settled (openPayables.length === 0 && creditTotal > 0) does it show 100% Paid in Full.
      const basisTotal = openPayables.length > 0 ? openCreditTotal : creditTotal;
      const basisPaid = openPayables.length > 0 ? openCreditPaid : allCreditPaid;

      item.creditTotal = creditTotal;
      item.creditRemaining = creditRemaining;
      item.creditPaid = basisPaid;
      item.totalObligation = basisTotal;
      item.totalPaid = basisPaid;
      item.openDebtCount = openPayables.length;
      item.overdueDebtCount = openPayables.filter(p => p.status === 'OVERDUE').length;
      item.hasPaymentHistory = payables.some(
        p => p.paidAmount > 0 || (p.debt?.payments && p.debt.payments.length > 0)
      );
      if (basisTotal <= 0) {
        item.progressPct = 0;
      } else if (creditRemaining <= 0) {
        item.progressPct = 100;
      } else if (basisPaid <= 0) {
        item.progressPct = 0;
      } else {
        item.progressPct = Math.min(99, Math.max(0, Math.round((basisPaid / basisTotal) * 100)));
      }
    }

    return Array.from(entries.values()).sort(
      (a, b) =>
        (b.creditRemaining > 0 ? 1 : 0) - (a.creditRemaining > 0 ? 1 : 0) ||
        a.name.localeCompare(b.name) ||
        a.shopName.localeCompare(b.shopName)
    );
  }, [
    currentUser,
    dbState.purchases,
    dbState.debts,
    savedSuppliers,
    deletedSupplierKeys,
    platformAdmin,
    visibleShopIdSet,
    shopNameById,
  ]);

  const payingSupplier = useMemo(
    () => (payingSupplierId ? supplierDirectory.find(s => s.id === payingSupplierId) || null : null),
    [supplierDirectory, payingSupplierId]
  );

  // Quick lookup of linked DebtRecord by purchaseId for Purchase List credit status pills
  const debtByPurchaseId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof DebtService.getAllDebts>[number]>();
    for (const d of DebtService.getAllDebts(currentUser || undefined)) {
      if (d.type !== 'THEY_DEMAND') continue;
      const pid = DebtService.extractPurchaseIdFromDebt(d);
      if (pid) map.set(pid, d);
    }
    return map;
  }, [dbState.debts, currentUser]);

  // Supplier list used by Create Purchase dropdown & vendor search bar — strictly scoped to the selected Purchase Shop
  const existingSuppliers = useMemo(() => {
    const targetShopId = purchaseShopId || availableShops[0]?.id || '';
    const list: SupplierDirectoryItem[] = targetShopId
      ? supplierDirectory.filter(s => s.shopId === targetShopId)
      : [...supplierDirectory];

    const currentClean = supplierName.trim();
    if (
      currentClean &&
      currentClean.toLowerCase() !== 'walk-in supplier' &&
      !list.some(s => s.name.toLowerCase() === currentClean.toLowerCase())
    ) {
      list.push({
        id: `sup_${makeScopedSupplierKey(targetShopId, currentClean)}`,
        shopId: targetShopId,
        shopName: (targetShopId && shopNameById[targetShopId]) || 'Selected Shop',
        name: currentClean,
        phone: supplierPhone.trim() || undefined,
        notes: undefined,
        sourceKeys: [currentClean.toLowerCase()],
        purchaseCount: 0,
        totalSpent: 0,
        isSaved: false,
        totalObligation: 0,
        totalPaid: 0,
        creditRemaining: 0,
        creditTotal: 0,
        creditPaid: 0,
        progressPct: 0,
        openDebtCount: 0,
        overdueDebtCount: 0,
        hasPaymentHistory: false,
        payables: [],
      });
      list.sort((a, b) => a.name.localeCompare(b.name));
    }
    return list;
  }, [supplierDirectory, purchaseShopId, availableShops, supplierName, supplierPhone, shopNameById]);

  const filteredVendorSearchResults = useMemo(() => {
    const raw = vendorSearchQuery.trim().toLowerCase();
    if (!raw) return existingSuppliers.slice(0, 12);
    const tokens = raw.split(/\s+/).filter(Boolean);
    return existingSuppliers.filter(sup => {
      const hay = `${sup.name} ${sup.phone || ''} ${sup.notes || ''}`.toLowerCase();
      return tokens.every(tok => hay.includes(tok));
    });
  }, [existingSuppliers, vendorSearchQuery]);

  // Suppliers scoped by the Supplier List shop filter (for Platform Admin / multi-shop users)
  const shopFilteredSuppliers = useMemo(() => {
    if (supplierListShopFilter === 'ALL') return supplierDirectory;
    return supplierDirectory.filter(sup => sup.shopId === supplierListShopFilter);
  }, [supplierDirectory, supplierListShopFilter]);

  const filteredSupplierList = useMemo(() => {
    const raw = supplierListSearch.trim().toLowerCase();
    if (!raw) return shopFilteredSuppliers;
    const tokens = raw.split(/\s+/).filter(Boolean);
    return shopFilteredSuppliers.filter(sup => {
      const hay = `${sup.name} ${sup.phone || ''} ${sup.notes || ''} ${sup.shopName || ''}`.toLowerCase();
      return tokens.every(tok => hay.includes(tok));
    });
  }, [shopFilteredSuppliers, supplierListSearch]);

  // Categories scoped to the active purchase shop (for inline Create Product modal)
  const purchaseShopCategories = useMemo(() => {
    const allCats = dbState.categories || [];
    const shopSpecific = allCats.filter(c => !c.shopId || c.shopId === purchaseShopId);
    return shopSpecific.length > 0 ? shopSpecific : allCats;
  }, [dbState.categories, purchaseShopId]);

  // Primary location resolved from the purchase form (Shop Floor vs Warehouse Store)
  const createProdPrimaryLocation = useMemo(() => {
    const targetShopId = purchaseShopId || availableShops[0]?.id || '';
    const shopObj = availableShops.find(s => s.id === targetShopId);
    const shopName = shopObj?.name || 'Selected Shop';

    if (!isEditMode && !businessLocationKey) {
      return {
        key: '',
        type: 'SHOP_FLOOR' as const,
        shopId: targetShopId,
        storeId: undefined as string | undefined,
        label: 'Not selected — choose Business Location first',
      };
    }

    if (destinationType === 'STORE' && purchaseStoreId) {
      const storeObj = (dbState.stores || []).find(
        st => st.id === purchaseStoreId && st.shopId === targetShopId
      );
      if (storeObj) {
        return {
          key: `STORE:${storeObj.id}`,
          type: 'STORE' as const,
          shopId: targetShopId,
          storeId: storeObj.id,
          label: `Store: ${storeObj.name} (${shopName})`,
        };
      }
    }

    return {
      key: targetShopId ? `SHOP:${targetShopId}` : '',
      type: 'SHOP_FLOOR' as const,
      shopId: targetShopId,
      storeId: undefined as string | undefined,
      label: `Shop Floor: ${shopName}`,
    };
  }, [
    purchaseShopId,
    availableShops,
    isEditMode,
    businessLocationKey,
    destinationType,
    purchaseStoreId,
    dbState.stores,
  ]);

  // Optional second location options — strictly SAME SHOP ONLY, excluding the location already selected on the purchase form
  const createProdSecondLocationOptions = useMemo(() => {
    const targetShopId = createProdPrimaryLocation.shopId;
    const primaryKey = createProdPrimaryLocation.key;
    if (!targetShopId || !primaryKey) return [] as { key: string; label: string }[];

    const targetShop = availableShops.find(s => s.id === targetShopId);
    const targetShopName = targetShop?.name || 'Shop';
    const sameShopWarehouseStores = (dbState.stores || []).filter(
      st => st.shopId === targetShopId && st.status === 'ACTIVE' && !st.isShopFloor
    );

    const options: { key: string; label: string }[] = [];

    const floorKey = `SHOP:${targetShopId}`;
    if (floorKey !== primaryKey) {
      options.push({
        key: floorKey,
        label: `${targetShopName} — Shop Floor`,
      });
    }

    for (const st of sameShopWarehouseStores) {
      const storeKey = `STORE:${st.id}`;
      if (storeKey === primaryKey) continue;
      options.push({
        key: storeKey,
        label: `${st.name} (Store)${st.location ? ` — ${st.location}` : ''}`,
      });
    }

    return options;
  }, [createProdPrimaryLocation, availableShops, dbState.stores]);

  const effectiveSecondLocationKey = useMemo(() => {
    if (!newProdSecondLocationKey) return '';
    return createProdSecondLocationOptions.some(opt => opt.key === newProdSecondLocationKey)
      ? newProdSecondLocationKey
      : '';
  }, [newProdSecondLocationKey, createProdSecondLocationOptions]);

  const selectedSecondLocationLabel = useMemo(() => {
    if (!effectiveSecondLocationKey) return '';
    return (
      createProdSecondLocationOptions.find(opt => opt.key === effectiveSecondLocationKey)?.label || ''
    );
  }, [effectiveSecondLocationKey, createProdSecondLocationOptions]);

  const returnPreview = useMemo(() => {
    if (!returningPurchase) {
      return { totalReturnUnits: 0, totalReturnAmount: 0, updatedPurchaseTotal: 0 };
    }
    let totalReturnUnits = 0;
    let totalReturnAmount = 0;
    for (const item of returningPurchase.items || []) {
      const qty = Math.max(0, parseFloat(returnQuantities[item.id] || '0') || 0);
      const clamped = Math.min(qty, item.quantity);
      if (clamped > 0) {
        totalReturnUnits += clamped;
        totalReturnAmount += clamped * item.unitCost;
      }
    }
    const updatedPurchaseTotal = Math.max(
      0,
      Number((returningPurchase.totalAmount - totalReturnAmount).toFixed(2))
    );
    return {
      totalReturnUnits: Number(totalReturnUnits.toFixed(4)),
      totalReturnAmount: Number(totalReturnAmount.toFixed(2)),
      updatedPurchaseTotal,
    };
  }, [returningPurchase, returnQuantities]);

  if (!currentUser) return null;

  // Visible slices
  const visiblePurchases = purchases.slice(0, visibleCount);
  const hasMore = purchases.length > visibleCount;
  const remaining = purchases.length - visibleCount;

  const visibleReturns = purchaseReturns.slice(0, visibleReturnsCount);
  const hasMoreReturns = purchaseReturns.length > visibleReturnsCount;

  const handleSeeMore = () => {
    setIsLoadingMore(true);
    setTimeout(() => {
      setVisibleCount(prev => prev + PAGE_SIZE);
      setIsLoadingMore(false);
    }, 300);
  };

  const handleSeeLess = () => {
    setVisibleCount(PAGE_SIZE);
  };

  const openNewPurchasePage = () => {
    if (isEditMode || editingPurchase || editingDraftId) {
      initNewPurchaseForm(true);
    }
    setPurchasesSubTab('add');
  };

  const resolveDefaultSupplierShopId = () => {
    if (purchasesSubTab === 'add') {
      return purchaseShopId || availableShops[0]?.id || '';
    }
    if (supplierListShopFilter !== 'ALL' && visibleShopIdSet.has(supplierListShopFilter)) {
      return supplierListShopFilter;
    }
    if (selectedShopId !== 'ALL' && visibleShopIdSet.has(selectedShopId)) {
      return selectedShopId;
    }
    if (currentShop?.id && visibleShopIdSet.has(currentShop.id)) {
      return currentShop.id;
    }
    return availableShops[0]?.id || '';
  };

  const openAddSupplierModal = (prefillName: string = '') => {
    setEditingSupplierTarget(null);
    setNewSupplierName(prefillName);
    setNewSupplierPhone('');
    setNewSupplierNotes('');
    setNewSupplierShopId(resolveDefaultSupplierShopId());
    setNewSupplierError('');
    setIsAddSupplierOpen(true);
  };

  const openEditSupplierModal = (sup: SupplierDirectoryItem) => {
    setEditingSupplierTarget(sup);
    setNewSupplierName(sup.name);
    setNewSupplierPhone(sup.phone || '');
    setNewSupplierNotes(sup.notes || '');
    setNewSupplierShopId(sup.shopId || resolveDefaultSupplierShopId());
    setNewSupplierError('');
    setIsAddSupplierOpen(true);
  };

  const handleSelectSupplier = (selectedValue: string) => {
    if (selectedValue === '__ADD_NEW_SUPPLIER__') {
      openAddSupplierModal('');
      return;
    }

    if (!selectedValue) {
      setSupplierName('');
      setSupplierPhone('');
      return;
    }

    const matched = existingSuppliers.find(
      s => s.name.toLowerCase() === selectedValue.toLowerCase()
    );
    setSupplierName(matched ? matched.name : selectedValue);
    if (matched?.phone) {
      setSupplierPhone(matched.phone);
    } else {
      setSupplierPhone('');
    }
  };

  const handleSaveNewSupplier = (e: React.FormEvent) => {
    e.preventDefault();
    setNewSupplierError('');
    const cleanName = newSupplierName.trim();
    const cleanPhone = newSupplierPhone.trim() || undefined;
    const cleanNotes = newSupplierNotes.trim() || undefined;
    const targetShopId =
      purchasesSubTab === 'add'
        ? purchaseShopId || newSupplierShopId || availableShops[0]?.id || ''
        : newSupplierShopId || resolveDefaultSupplierShopId();

    if (!targetShopId) {
      setNewSupplierError('Please select the Shop that owns this supplier.');
      return;
    }

    if (!platformAdmin && !visibleShopIdSet.has(targetShopId)) {
      setNewSupplierError('You can only create or manage suppliers under your own shop.');
      return;
    }

    if (!cleanName) {
      setNewSupplierError('Please enter the supplier name.');
      return;
    }

    if (cleanName.toLowerCase() === 'walk-in supplier') {
      setNewSupplierError('"Walk-in Supplier" is reserved as the default option.');
      return;
    }

    const targetShopName = shopNameById[targetShopId] || 'Shop';
    const newNameKey = cleanName.toLowerCase();
    const newScopedKey = makeScopedSupplierKey(targetShopId, newNameKey);

    if (editingSupplierTarget) {
      const oldShopId = editingSupplierTarget.shopId || targetShopId;
      const oldNameKey = editingSupplierTarget.name.toLowerCase();
      const duplicate = supplierDirectory.find(
        s =>
          s.shopId === targetShopId &&
          s.name.toLowerCase() === newNameKey &&
          !(s.shopId === oldShopId && s.name.toLowerCase() === oldNameKey)
      );
      if (duplicate) {
        setNewSupplierError(
          `A supplier named "${duplicate.name}" already exists under ${targetShopName}.`
        );
        return;
      }

      const mergedSourceKeys = Array.from(
        new Set([
          ...(oldShopId === targetShopId ? editingSupplierTarget.sourceKeys : []),
          ...(oldShopId === targetShopId ? [oldNameKey] : []),
          newNameKey,
        ])
      );

      const updatedEntry: SavedSupplier = {
        id: editingSupplierTarget.id || `sup_${newScopedKey}`,
        shopId: targetShopId,
        shopName: targetShopName,
        name: cleanName,
        phone: cleanPhone,
        notes: cleanNotes,
        sourceKeys: mergedSourceKeys,
        updatedAt: new Date().toISOString(),
      };

      const nextList: SavedSupplier[] = [
        updatedEntry,
        ...savedSuppliers.filter(s => {
          const sShopId = s.shopId || '';
          const sameOld =
            sShopId === oldShopId &&
            (s.name.toLowerCase() === oldNameKey ||
              (s.sourceKeys || []).includes(oldNameKey));
          const sameNew = sShopId === targetShopId && s.name.toLowerCase() === newNameKey;
          return !sameOld && !sameNew;
        }),
      ];
      setSavedSuppliers(nextList);
      persistSavedSuppliers(nextList);

      // Ensure renamed supplier is not hidden under this shop
      const oldScopedKey = makeScopedSupplierKey(oldShopId, oldNameKey);
      const nextDeleted = deletedSupplierKeys.filter(
        k => k !== newScopedKey && k !== oldScopedKey && k !== newNameKey
      );
      if (nextDeleted.length !== deletedSupplierKeys.length) {
        setDeletedSupplierKeys(nextDeleted);
        persistDeletedSupplierKeys(nextDeleted);
      }

      if (purchaseShopId === targetShopId && supplierName.trim().toLowerCase() === oldNameKey) {
        setSupplierName(cleanName);
        setSupplierPhone(cleanPhone || '');
      }

      setIsAddSupplierOpen(false);
      setEditingSupplierTarget(null);
      setNewSupplierName('');
      setNewSupplierPhone('');
      setNewSupplierNotes('');

      addToast({
        type: 'success',
        title: 'Supplier Updated',
        description: `${cleanName} (${targetShopName}) was updated successfully.`,
      });
      return;
    }

    // Creating a new shop-scoped supplier
    const existingDuplicate = supplierDirectory.find(
      s => s.shopId === targetShopId && s.name.toLowerCase() === newNameKey
    );
    if (existingDuplicate) {
      setNewSupplierError(
        `A supplier named "${existingDuplicate.name}" already exists under ${targetShopName}.`
      );
      return;
    }

    const nextList: SavedSupplier[] = [
      {
        id: `sup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        shopId: targetShopId,
        shopName: targetShopName,
        name: cleanName,
        phone: cleanPhone,
        notes: cleanNotes,
        sourceKeys: [newNameKey],
        updatedAt: new Date().toISOString(),
      },
      ...savedSuppliers.filter(
        s => !((s.shopId || '') === targetShopId && s.name.toLowerCase() === newNameKey)
      ),
    ];
    setSavedSuppliers(nextList);
    persistSavedSuppliers(nextList);

    // If this shop-scoped supplier name was previously deleted, restore it cleanly
    const nextDeleted = deletedSupplierKeys.filter(
      k => k !== newScopedKey && k !== newNameKey
    );
    if (nextDeleted.length !== deletedSupplierKeys.length) {
      setDeletedSupplierKeys(nextDeleted);
      persistDeletedSupplierKeys(nextDeleted);
    }

    if (purchasesSubTab === 'add' && targetShopId === purchaseShopId) {
      setSupplierName(cleanName);
      setSupplierPhone(cleanPhone || '');
      setVendorSearchQuery('');
      setIsVendorSearchOpen(false);
    }

    setIsAddSupplierOpen(false);
    setEditingSupplierTarget(null);
    setNewSupplierName('');
    setNewSupplierPhone('');
    setNewSupplierNotes('');

    addToast({
      type: 'success',
      title: purchasesSubTab === 'add' ? 'Supplier Added & Selected' : 'Supplier Added',
      description:
        purchasesSubTab === 'add'
          ? `${cleanName} added under ${targetShopName} and selected for this purchase.`
          : `${cleanName} has been added under ${targetShopName}.`,
    });
  };

  const handleConfirmDeleteSupplier = () => {
    if (!supplierToDelete) return;
    const supShopId = supplierToDelete.shopId || '';
    if (!platformAdmin && supShopId && !visibleShopIdSet.has(supShopId)) {
      setSupplierToDelete(null);
      return;
    }

    const rawNameKeys = Array.from(
      new Set([
        supplierToDelete.name.toLowerCase(),
        ...supplierToDelete.sourceKeys.map(k => k.toLowerCase()),
      ])
    );
    const scopedKeysToRemove = rawNameKeys.map(k => makeScopedSupplierKey(supShopId, k));
    const removeRawSet = new Set(rawNameKeys);

    const nextSaved = savedSuppliers.filter(s => {
      const sameShop = (s.shopId || '') === supShopId;
      if (!sameShop) return true;
      return (
        !removeRawSet.has(s.name.toLowerCase()) &&
        !(s.sourceKeys || []).some(k => removeRawSet.has(k.toLowerCase()))
      );
    });
    setSavedSuppliers(nextSaved);
    persistSavedSuppliers(nextSaved);

    const nextDeleted = Array.from(new Set([...deletedSupplierKeys, ...scopedKeysToRemove]));
    setDeletedSupplierKeys(nextDeleted);
    persistDeletedSupplierKeys(nextDeleted);

    if (
      purchaseShopId === supShopId &&
      removeRawSet.has(supplierName.trim().toLowerCase())
    ) {
      setSupplierName('');
      setSupplierPhone('');
    }

    const removedName = supplierToDelete.name;
    const removedShopName = supplierToDelete.shopName;
    setSupplierToDelete(null);

    addToast({
      type: 'info',
      title: 'Supplier Deleted',
      description: `${removedName} (${removedShopName}) was removed from Supplier List.`,
    });
  };

  const openEditPurchase = (purchase: Purchase) => {
    setEditingDraftId(null);
    setEditingPurchase(purchase);
    setIsEditMode(true);
    setPurchaseShopId(purchase.shopId);
    setBusinessLocationKey(
      purchase.storeId ? `STORE:${purchase.storeId}` : `SHOP:${purchase.shopId}`
    );
    setDestinationType(purchase.storeId ? 'STORE' : 'SHOP_FLOOR');
    setPurchaseStoreId(purchase.storeId || '');
    setPurchaseDate(getPurchaseLocalYMD(purchase));
    setSupplierName(
      purchase.supplierName && purchase.supplierName.toLowerCase() !== 'walk-in supplier'
        ? purchase.supplierName
        : ''
    );
    setSupplierPhone(purchase.supplierPhone || '');
    const linkedDebt = (dbState.debts || []).find(
      d => d.id === DebtService.getPurchaseLinkedDebtId(purchase.id)
    );
    setInvoiceNumber(purchase.invoiceNumber || '');
    setPaymentStatus(purchase.paymentStatus);
    setCreditDueDate(linkedDebt?.dueDate || '');
    setInitialPaidAmount(
      linkedDebt?.paidAmount !== undefined && linkedDebt.paidAmount > 0
        ? String(linkedDebt.paidAmount)
        : ''
    );
    setNotes(purchase.notes || '');

    setItems(
      (purchase.items || []).map((item, idx) => {
        const matchedProd = visibleProducts.find(p => p.id === item.productId);
        const currentSell =
          item.sellingPrice !== undefined && item.sellingPrice !== null
            ? item.sellingPrice
            : matchedProd?.sellingPrice;
        return {
          rowId: item.id || `${item.productId || 'row'}-${idx}`,
          productId: item.productId,
          productName: matchedProd?.name || item.productName,
          sku: matchedProd?.sku,
          quantity: item.quantity.toString(),
          unitCost: item.unitCost.toString(),
          sellingPrice:
            currentSell !== undefined && currentSell !== null ? currentSell.toString() : '',
        };
      })
    );

    setPurchaseProductSearch('');
    setPurchaseSearchLimit(PAGE_SIZE);
    setVendorSearchQuery('');
    setIsVendorSearchOpen(false);
    setFormError('');
    setPurchasesSubTab('add');
  };

  const openEditDraft = (draft: PurchaseDraft, errorMessage: string = '') => {
    skipNextAddInitRef.current = true;
    setEditingPurchase(null);
    setIsEditMode(false);
    setEditingDraftId(draft.id);
    setPurchaseShopId(draft.shopId || availableShops[0]?.id || '');
    setBusinessLocationKey(
      draft.businessLocationKey ||
        (draft.storeId ? `STORE:${draft.storeId}` : draft.shopId ? `SHOP:${draft.shopId}` : '')
    );
    setDestinationType(draft.destinationType || (draft.storeId ? 'STORE' : 'SHOP_FLOOR'));
    setPurchaseStoreId(draft.storeId || '');
    setPurchaseDate(
      canSelectPurchaseDate ? draft.date || toLocalYMD(new Date()) : toLocalYMD(new Date())
    );
    setSupplierName(
      draft.supplierName && draft.supplierName.toLowerCase() !== 'walk-in supplier'
        ? draft.supplierName
        : ''
    );
    setSupplierPhone(draft.supplierPhone || '');
    setInvoiceNumber(draft.invoiceNumber || '');
    setPaymentStatus(draft.paymentStatus || 'PAID');
    setCreditDueDate(draft.creditDueDate || '');
    setInitialPaidAmount(draft.initialPaidAmount || '');
    setNotes(draft.notes || '');

    setItems(
      (draft.items || []).map((item, idx) => {
        const matchedProd = visibleProducts.find(p => p.id === item.productId);
        return {
          rowId: item.rowId || `draft-${item.productId || 'row'}-${idx}-${Date.now()}`,
          productId: item.productId,
          productName: matchedProd?.name || item.productName,
          sku: matchedProd?.sku || item.sku,
          quantity: String(item.quantity ?? '1'),
          unitCost: String(item.unitCost ?? ''),
          sellingPrice: String(item.sellingPrice ?? ''),
        };
      })
    );

    setPurchaseProductSearch('');
    setPurchaseSearchLimit(PAGE_SIZE);
    setVendorSearchQuery('');
    setIsVendorSearchOpen(false);
    setFormError(errorMessage);
    setPurchasesSubTab('add');
  };

  const handleSelectPurchaseProduct = (product: (typeof visibleProducts)[number]) => {
    setFormError('');
    setItems(prev => {
      const existingIdx = prev.findIndex(i => i.productId === product.id);
      if (existingIdx >= 0) {
        const existing = prev[existingIdx];
        const currentQty = parseFloat(String(existing.quantity)) || 0;
        const nextQty = currentQty > 0 ? currentQty + 1 : 1;
        const updatedItem: PurchaseItemInput = {
          ...existing,
          rowId: existing.rowId || `row-${product.id}-${Date.now()}`,
          productName: existing.productName || product.name,
          sku: existing.sku || product.sku,
          quantity: String(Number(nextQty.toFixed(3))),
        };
        return [updatedItem, ...prev.filter((_, idx) => idx !== existingIdx)];
      }
      return [
        {
          rowId: `row-${product.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          quantity: '1',
          unitCost:
            product.purchasePrice !== undefined &&
            product.purchasePrice !== null &&
            product.purchasePrice > 0
              ? product.purchasePrice.toString()
              : '',
          sellingPrice:
            product.sellingPrice !== undefined &&
            product.sellingPrice !== null &&
            product.sellingPrice > 0
              ? product.sellingPrice.toString()
              : '',
        },
        ...prev,
      ];
    });
    setPurchaseProductSearch('');
    setPurchaseSearchLimit(PAGE_SIZE);
    window.setTimeout(() => {
      purchaseProductSearchRef.current?.focus();
    }, 30);
  };

  const handlePurchaseSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && purchaseProductSearch.trim()) {
      e.preventDefault();
      const q = purchaseProductSearch.trim().toLowerCase();
      const exact = purchaseSearchResults.find(
        p =>
          (p.sku || '').toLowerCase() === q ||
          (p.barcode || '').toLowerCase() === q ||
          (p.name || '').toLowerCase() === q
      );
      if (exact) {
        handleSelectPurchaseProduct(exact);
      } else if (purchaseSearchResults.length === 1) {
        handleSelectPurchaseProduct(purchaseSearchResults[0]);
      }
    }
  };

  const removeItemRow = (idx: number) => {
    if (editingPurchase && !editingDraftId) return;
    setItems(prev => prev.filter((_, i) => i !== idx));
  };

  const updateItemRow = (idx: number, field: keyof PurchaseItemInput, value: any) => {
    setItems(prev =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        if (field === 'productId') {
          const matched = visibleProducts.find(p => p.id === value);
          return {
            ...item,
            productId: value,
            productName: matched?.name,
            sku: matched?.sku,
            unitCost:
              matched?.purchasePrice !== undefined && matched?.purchasePrice !== null
                ? matched.purchasePrice.toString()
                : '',
            sellingPrice:
              matched?.sellingPrice !== undefined && matched?.sellingPrice !== null
                ? matched.sellingPrice.toString()
                : '',
          };
        }
        return { ...item, [field]: value };
      })
    );
  };

  const calculatedTotal = items.reduce((sum, item) => {
    const qty = parseFloat(item.quantity as string) || 0;
    const cost = parseFloat(item.unitCost as string) || 0;
    return sum + qty * cost;
  }, 0);

  const openCreateProductModal = (prefillName?: string) => {
    const trimmedPrefill = (prefillName ?? purchaseProductSearch).trim();
    setNewProdName(trimmedPrefill);
    setNewProdVariation('');
    setNewProdCategoryId('');
    setNewProdUnit('pcs');
    setNewProdBuyPrice('');
    setNewProdSellPrice('');
    setNewProdSku('');
    setNewProdMinStock('0');
    setNewProdSecondLocationKey('');
    setCreateProdError('');
    setIsCreateProductOpen(true);
  };

  const closeCreateProductModal = () => {
    if (isCreatingProduct) return;
    setIsCreateProductOpen(false);
    setCreateProdError('');
  };

  const handleCreateProductAndAttach = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateProdError('');

    const targetShopId = purchaseShopId || availableShops[0]?.id || '';
    if (!targetShopId) {
      setCreateProdError('Please select a Target Shop / Unit first.');
      return;
    }

    if (!isEditMode && !businessLocationKey) {
      setCreateProdError('Please select a Business Location on the purchase form first.');
      return;
    }

    const isStoreDirected = destinationType === 'STORE';
    if (isStoreDirected && !purchaseStoreId) {
      setCreateProdError('Please select a valid Business Location on the purchase form first.');
      return;
    }

    const trimmedName = newProdName.trim();
    if (!trimmedName) {
      setCreateProdError('Product name is required.');
      return;
    }

    const buyPriceVal = newProdBuyPrice.trim() ? parseFloat(newProdBuyPrice) : 0;
    if (!Number.isFinite(buyPriceVal) || buyPriceVal < 0) {
      setCreateProdError('Buy price must be a valid non-negative number.');
      return;
    }

    const sellPriceVal = newProdSellPrice.trim() ? parseFloat(newProdSellPrice) : buyPriceVal;
    if (!Number.isFinite(sellPriceVal) || sellPriceVal < 0) {
      setCreateProdError('Selling price must be a valid non-negative number.');
      return;
    }

    const minStockVal = newProdMinStock.trim() ? parseFloat(newProdMinStock) : 0;

    let secondLocation:
      | { type: 'SHOP_FLOOR' | 'STORE'; shopId: string; storeId?: string }
      | undefined;

    if (effectiveSecondLocationKey) {
      if (effectiveSecondLocationKey.startsWith('SHOP:')) {
        const secShopId = effectiveSecondLocationKey.slice('SHOP:'.length);
        if (secShopId && secShopId === targetShopId) {
          secondLocation = { type: 'SHOP_FLOOR', shopId: secShopId };
        }
      } else if (effectiveSecondLocationKey.startsWith('STORE:')) {
        const secStoreId = effectiveSecondLocationKey.slice('STORE:'.length);
        const secStore = (dbState.stores || []).find(
          st => st.id === secStoreId && st.shopId === targetShopId
        );
        if (!secStore) {
          setCreateProdError('Selected second location store must belong to this same shop.');
          return;
        }
        secondLocation = {
          type: 'STORE',
          shopId: targetShopId,
          storeId: secStore.id,
        };
      }
    }

    setIsCreatingProduct(true);
    try {
      const res = await ProductService.createProduct(
        {
          shopId: targetShopId,
          storeId: isStoreDirected ? purchaseStoreId : undefined,
          secondLocation,
          name: trimmedName,
          variation: newProdVariation.trim() || undefined,
          categoryId: newProdCategoryId || '',
          unit: newProdUnit.trim() || 'pcs',
          purchasePrice: buyPriceVal,
          sellingPrice: sellPriceVal,
          currentStock: 0,
          minStock: Number.isFinite(minStockVal) && minStockVal >= 0 ? minStockVal : 0,
          sku: newProdSku.trim() || undefined,
          status: 'ACTIVE',
        },
        currentUser
      );

      if (!res.success || !res.product) {
        setCreateProdError(res.error || 'Could not create product.');
        return;
      }

      const createdProduct = res.product;

      setItems(prev => [
        {
          rowId: `row-${createdProduct.id}-${Date.now()}`,
          productId: createdProduct.id,
          productName: createdProduct.name,
          sku: createdProduct.sku,
          quantity: '1',
          unitCost:
            createdProduct.purchasePrice && createdProduct.purchasePrice > 0
              ? createdProduct.purchasePrice.toString()
              : buyPriceVal > 0
                ? buyPriceVal.toString()
                : '',
          sellingPrice:
            createdProduct.sellingPrice !== undefined && createdProduct.sellingPrice !== null
              ? createdProduct.sellingPrice.toString()
              : sellPriceVal > 0
                ? sellPriceVal.toString()
                : '',
        },
        ...prev.filter(i => i.productId !== createdProduct.id),
      ]);

      setPurchaseProductSearch('');
      setPurchaseSearchLimit(PAGE_SIZE);
      setNewProdSecondLocationKey('');
      setIsCreateProductOpen(false);
      setFormError('');

      addToast({
        type: 'success',
        title: secondLocation
          ? 'Product Created in Both Locations & Attached'
          : 'Product Created & Added to Purchase',
        description:
          secondLocation && selectedSecondLocationLabel
            ? `"${createdProduct.name}" was created at 0 qty in ${createProdPrimaryLocation.label} & ${selectedSecondLocationLabel}, and attached to this purchase.`
            : `"${createdProduct.name}" was created in ${createProdPrimaryLocation.label} and attached to your purchase list.`,
      });
    } finally {
      setIsCreatingProduct(false);
    }
  };

  const buildPurchasesPdfMeta = () => {
    const scopeLabel = isSeller
      ? currentShop?.name || 'My Shop'
      : selectedShopId === 'ALL'
        ? 'All Shops'
        : availableShops.find(s => s.id === selectedShopId)?.name || 'Shop';

    const effectivePeriodKey = isGlobalSearchActive ? 'search' : periodFilter;
    return {
      shopLabel: scopeLabel,
      periodKey: effectivePeriodKey,
      periodTitle: isGlobalSearchActive ? 'Purchases Search Report' : periodRange.periodTitle,
      periodLabel: isGlobalSearchActive
        ? 'Search Results (All Dates)'
        : periodRange.periodLabel,
      dateRangeText: isGlobalSearchActive ? 'All Dates' : periodRange.dateRangeText,
      startDate: isGlobalSearchActive ? undefined : periodRange.startDate,
      endDate: isGlobalSearchActive ? undefined : periodRange.endDate,
      searchQuery: searchQuery.trim() || undefined,
      storeNameById: storeNameMap,
    };
  };

  const handleDownloadPurchasesPdf = async () => {
    if (isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const ok = await downloadPurchasesReportPdf(purchases, settings, buildPurchasesPdfMeta());
      if (ok) {
        addToast({
          type: 'success',
          title: 'Purchases PDF Downloaded',
          description: `Exported ${purchases.length} purchase order(s) for ${
            isGlobalSearchActive ? 'your search' : periodRange.periodLabel
          }.`,
        });
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handlePrintPurchasesPdf = async () => {
    if (isPrintingPdf) return;
    setIsPrintingPdf(true);
    try {
      const res = await printPurchasesReportPdf(purchases, settings, buildPurchasesPdfMeta());
      if (res.ok) {
        addToast({
          type: 'success',
          title: res.mode === 'fallback_download' ? 'Opened Purchases PDF' : 'Print Dialog Opened',
          description:
            res.mode === 'fallback_download'
              ? 'Use the printer option in your PDF viewer to print.'
              : `Ready to print ${purchases.length} purchase order(s).`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Print Failed',
          description: res.error || 'Could not open print dialog on this device.',
        });
      }
    } finally {
      setIsPrintingPdf(false);
    }
  };

  const handleDownloadSinglePurchasePdf = async (purchase: Purchase) => {
    if (downloadingPurchaseId) return;
    setDownloadingPurchaseId(purchase.id);
    try {
      const resolvedStore =
        purchase.storeName || (purchase.storeId ? storeNameMap[purchase.storeId] : undefined);
      const ok = await downloadSinglePurchasePdf(purchase, settings, resolvedStore);
      if (ok) {
        addToast({
          type: 'success',
          title: 'Purchase Voucher Downloaded',
          description: `Saved PDF for ${purchase.purchaseNumber || purchase.supplierName}.`,
        });
      }
    } finally {
      setDownloadingPurchaseId(null);
    }
  };

  const handlePrintSinglePurchasePdf = async (purchase: Purchase) => {
    if (printingPurchaseId) return;
    setPrintingPurchaseId(purchase.id);
    try {
      const resolvedStore =
        purchase.storeName || (purchase.storeId ? storeNameMap[purchase.storeId] : undefined);
      const res = await printSinglePurchasePdf(purchase, settings, resolvedStore);
      if (res.ok) {
        addToast({
          type: 'success',
          title: res.mode === 'fallback_download' ? 'Opened Purchase Voucher' : 'Print Dialog Opened',
          description: `Ready to print ${purchase.purchaseNumber || purchase.supplierName}.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Print Failed',
          description: res.error || 'Could not open print dialog on this device.',
        });
      }
    } finally {
      setPrintingPurchaseId(null);
    }
  };

  const removeLocalDraftById = (draftId: string) => {
    setPurchaseDrafts(prev => {
      const next = prev.filter(d => d.id !== draftId);
      persistPurchaseDrafts(next);
      return next;
    });
  };

  const focusPurchaseListOnDateIfHidden = (targetYmd: string) => {
    if (periodFilter === 'all') return;
    if (periodFilter === 'day') {
      if (selectedDayDate !== targetYmd) {
        setSelectedDayDate(targetYmd);
      }
      return;
    }
    if (
      periodRange.startDate &&
      periodRange.endDate &&
      (targetYmd < periodRange.startDate || targetYmd > periodRange.endDate)
    ) {
      setPeriodFilter('day');
      setSelectedDayDate(targetYmd);
    }
  };

  const handleSaveDraft = () => {
    if (isSavingPurchaseRef.current || editingPurchase) return;
    setFormError('');

    const targetShopId = purchaseShopId || availableShops[0]?.id || '';
    if (!targetShopId) {
      setFormError('Please select a Target Shop / Unit before saving a draft.');
      return;
    }

    const effectiveDate = canSelectPurchaseDate
      ? purchaseDate.trim() || toLocalYMD(new Date())
      : toLocalYMD(new Date());
    if (effectiveDate > toLocalYMD(new Date())) {
      setFormError('Purchase date cannot be in the future. Choose today or a previous date.');
      return;
    }

    const hasDetails =
      items.length > 0 ||
      Boolean(supplierName.trim()) ||
      Boolean(invoiceNumber.trim()) ||
      Boolean(notes.trim());
    if (!hasDetails) {
      setFormError('Add at least one product or supplier details before saving a draft.');
      return;
    }

    for (const item of items) {
      const rawQty = String(item.quantity ?? '').trim();
      if (rawQty !== '') {
        const q = parseFloat(rawQty);
        if (!Number.isFinite(q) || q < 0) {
          setFormError('Draft item quantity cannot be negative.');
          return;
        }
      }
      const rawCost = String(item.unitCost ?? '').trim();
      if (rawCost !== '') {
        const c = parseFloat(rawCost);
        if (!Number.isFinite(c) || c < 0) {
          setFormError('Draft buy price cannot be negative.');
          return;
        }
      }
      const rawSell = String(item.sellingPrice ?? '').trim();
      if (rawSell !== '') {
        const s = parseFloat(rawSell);
        if (!Number.isFinite(s) || s < 0) {
          setFormError('Draft selling price cannot be negative.');
          return;
        }
      }
    }

    const nowIso = new Date().toISOString();
    const existingDraft = editingDraftId
      ? purchaseDrafts.find(d => d.id === editingDraftId)
      : undefined;
    const draftTotal = items.reduce((sum, item) => {
      const qty = Math.max(0, parseFloat(String(item.quantity ?? '')) || 0);
      const cost = Math.max(0, parseFloat(String(item.unitCost ?? '')) || 0);
      return sum + qty * cost;
    }, 0);

    const storeIdVal =
      destinationType === 'STORE' && purchaseStoreId ? purchaseStoreId : undefined;
    const draftRecord: PurchaseDraft = {
      id: existingDraft?.id || `draft_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      draftNumber: existingDraft?.draftNumber || generateDraftNumber(),
      shopId: targetShopId,
      shopName: shopNameById[targetShopId] || 'Shop',
      businessLocationKey,
      destinationType,
      storeId: storeIdVal,
      storeName: storeIdVal ? storeNameMap[storeIdVal] : undefined,
      date: effectiveDate,
      supplierName: supplierName.trim(),
      supplierPhone: supplierPhone.trim() || undefined,
      invoiceNumber: invoiceNumber.trim() || undefined,
      paymentStatus,
      creditDueDate: creditDueDate.trim() || undefined,
      initialPaidAmount: initialPaidAmount.trim() || undefined,
      notes: notes.trim() || undefined,
      items: items.map((item, idx) => {
        const matchedProd = visibleProducts.find(p => p.id === item.productId);
        return {
          rowId: item.rowId || `draft-${item.productId || 'row'}-${idx}`,
          productId: item.productId,
          productName: matchedProd?.name || item.productName,
          sku: matchedProd?.sku || item.sku,
          quantity: String(item.quantity ?? ''),
          unitCost: String(item.unitCost ?? ''),
          sellingPrice: String(item.sellingPrice ?? ''),
        };
      }),
      totalAmount: Number(draftTotal.toFixed(2)),
      createdByUserId: existingDraft?.createdByUserId || currentUser.id,
      createdByName: existingDraft?.createdByName || currentUser.name,
      createdAt: existingDraft?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const nextDrafts = [
      draftRecord,
      ...purchaseDrafts.filter(d => d.id !== draftRecord.id),
    ];
    setPurchaseDrafts(nextDrafts);
    persistPurchaseDrafts(nextDrafts);

    clearPurchaseWip();
    setItems([]);
    setBusinessLocationKey('');
    setDestinationType('SHOP_FLOOR');
    setPurchaseStoreId('');
    setSupplierName('');
    setSupplierPhone('');
    setInvoiceNumber('');
    setCreditDueDate('');
    setInitialPaidAmount('');
    setNotes('');
    setEditingDraftId(null);
    setEditingPurchase(null);
    setIsEditMode(false);
    setPurchaseListMode('drafts');
    setPurchasesSubTab('list');

    addToast({
      type: 'info',
      title: existingDraft ? 'Local Draft Updated' : 'Saved as Local Draft',
      description: `${draftRecord.draftNumber} saved on this device only (not sent to database yet).`,
    });
  };

  const handleSubmitDraftFromList = async (draft: PurchaseDraft) => {
    if (submittingDraftId || isSavingPurchaseRef.current) return;

    if (!draft.businessLocationKey) {
      openEditDraft(draft, 'Please select a Business Location before submitting to database.');
      return;
    }
    if (draft.destinationType === 'STORE' && !draft.storeId) {
      openEditDraft(draft, 'Please select a valid Store location before submitting.');
      return;
    }
    if (!draft.items || draft.items.length === 0) {
      openEditDraft(draft, 'Please add at least one product before submitting to database.');
      return;
    }

    const isCreditDraft = draft.paymentStatus === 'UNPAID' || draft.paymentStatus === 'PARTIAL';
    if (
      isCreditDraft &&
      (!draft.supplierName?.trim() || draft.supplierName.trim().toLowerCase() === 'walk-in supplier')
    ) {
      openEditDraft(
        draft,
        'Please select or enter a Supplier Name when submitting a Pending / On Credit or Partial purchase so it syncs to Debt Management (Wanatudai).'
      );
      return;
    }

    const validatedItems: Array<{
      productId: string;
      quantity: number;
      unitCost: number;
      sellingPrice?: number;
    }> = [];

    for (const item of draft.items) {
      if (!item.productId) {
        openEditDraft(draft, 'All draft items must have a valid product selected.');
        return;
      }
      const qty = parseFloat(String(item.quantity ?? '').trim());
      if (!Number.isFinite(qty) || qty <= 0) {
        openEditDraft(draft, 'All products must have quantity greater than 0 before submitting.');
        return;
      }
      const rawCost = String(item.unitCost ?? '').trim();
      const parsedCost = rawCost !== '' ? parseFloat(rawCost) : NaN;
      if (!Number.isFinite(parsedCost) || parsedCost < 0) {
        openEditDraft(draft, 'Enter a valid non-negative buy price for every product.');
        return;
      }
      const rawSell = String(item.sellingPrice ?? '').trim();
      const parsedSell = rawSell !== '' ? parseFloat(rawSell) : undefined;
      if (parsedSell !== undefined && (!Number.isFinite(parsedSell) || parsedSell < 0)) {
        openEditDraft(draft, 'Selling price cannot be negative.');
        return;
      }
      validatedItems.push({
        productId: item.productId,
        quantity: qty,
        unitCost: parsedCost,
        sellingPrice: parsedSell,
      });
    }

    const effectiveDate = canSelectPurchaseDate
      ? (draft.date || '').trim() || toLocalYMD(new Date())
      : toLocalYMD(new Date());
    if (effectiveDate > toLocalYMD(new Date())) {
      openEditDraft(
        draft,
        'Purchase date cannot be in the future. Choose today or a previous date.'
      );
      return;
    }
    const finalSupplierName = draft.supplierName?.trim() || 'Walk-in Supplier';
    const parsedDraftPaid =
      draft.paymentStatus === 'PARTIAL' && draft.initialPaidAmount
        ? parseFloat(draft.initialPaidAmount)
        : 0;

    setSubmittingDraftId(draft.id);
    try {
      const res = await PurchaseService.createPurchase(
        {
          shopId: draft.shopId || availableShops[0]?.id || '',
          storeId: draft.destinationType === 'STORE' ? draft.storeId : undefined,
          supplierName: finalSupplierName,
          supplierPhone: draft.supplierPhone?.trim() || undefined,
          date: effectiveDate,
          invoiceNumber: draft.invoiceNumber?.trim() || undefined,
          items: validatedItems,
          paymentStatus: draft.paymentStatus,
          dueDate: isCreditDraft ? draft.creditDueDate?.trim() || undefined : undefined,
          initialPaidAmount: Number.isFinite(parsedDraftPaid) ? parsedDraftPaid : 0,
          notes: draft.notes,
        },
        currentUser
      );

      if (res.success) {
        removeLocalDraftById(draft.id);
        setPurchaseListMode('submitted');
        focusPurchaseListOnDateIfHidden(effectiveDate);
        addToast({
          type: 'success',
          title: res.createdDebt
            ? 'Draft Submitted & Added to Wanatudai'
            : 'Draft Submitted to Database',
          description: res.createdDebt
            ? `${draft.draftNumber} recorded and ${finalSupplierName} (${formatCurrency(
                res.createdDebt.remainingAmount || res.createdDebt.amount,
                settings.currencySymbol
              )}) added to Debt Management (Wanatudai).`
            : `${draft.draftNumber} was recorded to the live database and inventory was updated.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Submit Failed',
          description: res.error || 'Could not submit draft to database.',
        });
      }
    } finally {
      setSubmittingDraftId(null);
    }
  };

  const handleConfirmDeleteDraft = () => {
    if (!draftToDelete) return;
    const removedNum = draftToDelete.draftNumber;
    removeLocalDraftById(draftToDelete.id);
    if (editingDraftId === draftToDelete.id) {
      setEditingDraftId(null);
    }
    setDraftToDelete(null);
    addToast({
      type: 'info',
      title: 'Local Draft Deleted',
      description: `${removedNum} was removed from local drafts.`,
    });
  };

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingPurchaseRef.current) return;
    setFormError('');

    const effectiveDate = canSelectPurchaseDate
      ? purchaseDate.trim() || toLocalYMD(new Date())
      : editingPurchase
        ? getPurchaseLocalYMD(editingPurchase)
        : toLocalYMD(new Date());
    if (effectiveDate > toLocalYMD(new Date())) {
      setFormError('Purchase date cannot be in the future. Choose today or a previous date.');
      return;
    }

    if (items.length === 0) {
      setFormError('Please add at least one line item.');
      return;
    }

    let finalItems: Array<{
      productId: string;
      quantity: number;
      unitCost: number;
      sellingPrice?: number;
    }> = [];

    if (editingPurchase && !editingDraftId) {
      // Submitted purchases cannot remove products, while quantities and prices remain editable.
      const originalItems = editingPurchase.items || [];
      if (originalItems.length === 0) {
        setFormError('Cannot save an empty submitted purchase.');
        return;
      }

      for (let i = 0; i < originalItems.length; i++) {
        const orig = originalItems[i];
        const editedRow =
          items.find(row => row.rowId && row.rowId === orig.id) || items[i];

        const rawQty = String(editedRow?.quantity ?? orig.quantity).trim();
        const parsedQty = rawQty !== '' ? parseFloat(rawQty) : NaN;
        if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
          setFormError('Quantity must be greater than 0 for all items.');
          return;
        }

        const rawCost = String(editedRow?.unitCost ?? orig.unitCost).trim();
        const parsedCost = rawCost !== '' ? parseFloat(rawCost) : NaN;
        if (!Number.isFinite(parsedCost) || parsedCost < 0) {
          setFormError('Enter a valid non-negative buy price for all items.');
          return;
        }

        const rawSell = String(editedRow?.sellingPrice ?? '').trim();
        const parsedSell = rawSell !== '' ? parseFloat(rawSell) : undefined;
        if (parsedSell !== undefined && (!Number.isFinite(parsedSell) || parsedSell < 0)) {
          setFormError('Selling price cannot be negative.');
          return;
        }

        finalItems.push({
          productId: orig.productId,
          quantity: parsedQty,
          unitCost: parsedCost,
          sellingPrice: parsedSell,
        });
      }
    } else {
      for (const item of items) {
        if (!item.productId) {
          setFormError('Please select a product for all items.');
          return;
        }

        const qty = parseFloat(String(item.quantity ?? '').trim());
        if (!Number.isFinite(qty) || qty <= 0) {
          setFormError('Quantity must be greater than 0 for all items.');
          return;
        }

        const rawCost = String(item.unitCost ?? '').trim();
        const parsedCost = rawCost !== '' ? parseFloat(rawCost) : NaN;
        if (!Number.isFinite(parsedCost) || parsedCost < 0) {
          setFormError('Enter a valid non-negative buy price for all items.');
          return;
        }

        const rawSell = String(item.sellingPrice ?? '').trim();
        const parsedSell = rawSell !== '' ? parseFloat(rawSell) : undefined;
        if (parsedSell !== undefined && (!Number.isFinite(parsedSell) || parsedSell < 0)) {
          setFormError('Selling price cannot be negative.');
          return;
        }

        finalItems.push({
          productId: item.productId,
          quantity: qty,
          unitCost: parsedCost,
          sellingPrice: parsedSell,
        });
      }
    }

    if (!editingPurchase) {
      if (!businessLocationKey) {
        setFormError('Please select a Business Location.');
        return;
      }
      if (destinationType === 'STORE' && !purchaseStoreId) {
        setFormError('Please select a valid Business Location.');
        return;
      }
    }

    const finalSupplierName = supplierName.trim() || 'Walk-in Supplier';
    const finalSupplierPhone = supplierPhone.trim() || undefined;
    const isCreditStatus = paymentStatus === 'UNPAID' || paymentStatus === 'PARTIAL';

    if (isCreditStatus && (!supplierName.trim() || finalSupplierName.toLowerCase() === 'walk-in supplier')) {
      setFormError(
        'Please select or enter a Supplier Name when Payment Status is Pending / On Credit or Partially Paid so it syncs with Debt Management (Wanatudai) and Supplier List.'
      );
      return;
    }

    const parsedTotalEstimate = finalItems.reduce((sum, it) => sum + it.quantity * it.unitCost, 0);
    let parsedInitialPaid = 0;
    if (!editingPurchase && paymentStatus === 'PARTIAL' && initialPaidAmount.trim()) {
      parsedInitialPaid = parseFloat(initialPaidAmount.trim());
      if (!Number.isFinite(parsedInitialPaid) || parsedInitialPaid < 0) {
        setFormError('Initial paid amount must be a valid non-negative number.');
        return;
      }
      if (parsedInitialPaid > parsedTotalEstimate + 0.01) {
        setFormError('Initial paid amount cannot exceed the total purchase cost.');
        return;
      }
    }

    const targetPurchaseShopId = editingPurchase
      ? editingPurchase.shopId
      : purchaseShopId || availableShops[0]?.id || '';
    const targetPurchaseShopName =
      (targetPurchaseShopId && shopNameById[targetPurchaseShopId]) || undefined;

    // Remember supplier details in shop-scoped local directory for future purchases & credit tracking
    if (
      finalSupplierName.toLowerCase() !== 'walk-in supplier' &&
      (finalSupplierPhone || isCreditStatus) &&
      targetPurchaseShopId
    ) {
      const nameKey = finalSupplierName.toLowerCase();
      const existingEntry = savedSuppliers.find(
        s =>
          (s.shopId || '') === targetPurchaseShopId &&
          (s.name.toLowerCase() === nameKey || (s.sourceKeys || []).includes(nameKey))
      );
      const nextSaved: SavedSupplier[] = [
        {
          id: existingEntry?.id || `sup_${makeScopedSupplierKey(targetPurchaseShopId, nameKey)}`,
          shopId: targetPurchaseShopId,
          shopName: targetPurchaseShopName || existingEntry?.shopName,
          name: existingEntry?.name || finalSupplierName,
          phone: finalSupplierPhone || existingEntry?.phone,
          notes: existingEntry?.notes,
          sourceKeys: Array.from(new Set([nameKey, ...(existingEntry?.sourceKeys || [])])),
          updatedAt: new Date().toISOString(),
        },
        ...savedSuppliers.filter(
          s =>
            !(
              (s.shopId || '') === targetPurchaseShopId &&
              (s.name.toLowerCase() === nameKey || (s.sourceKeys || []).includes(nameKey))
            )
        ),
      ];
      setSavedSuppliers(nextSaved);
      persistSavedSuppliers(nextSaved);
    }

    isSavingPurchaseRef.current = true;
    setIsSavingPurchase(true);
    try {
      if (editingPurchase) {
        const res = await PurchaseService.updatePurchase(
          editingPurchase.id,
          {
            supplierName: finalSupplierName,
            supplierPhone: finalSupplierPhone ?? '',
            date: effectiveDate,
            invoiceNumber: invoiceNumber.trim() || undefined,
            paymentStatus,
            dueDate: isCreditStatus ? creditDueDate.trim() || undefined : undefined,
            notes,
            items: finalItems,
          },
          currentUser
        );

        if (res.success) {
          addToast({
            type: 'success',
            title: 'Purchase Updated',
            description: `Purchase ${
              editingPurchase.purchaseNumber || editingPurchase.id
            } details updated (${effectiveDate}).`,
          });
          setEditingPurchase(null);
          setIsEditMode(false);
          setEditingDraftId(null);
          setCreditDueDate('');
          setInitialPaidAmount('');
          setPurchaseListMode('submitted');
          focusPurchaseListOnDateIfHidden(effectiveDate);
          setPurchasesSubTab('list');
        } else {
          setFormError(res.error || 'Failed to update purchase.');
        }
      } else {
        const res = await PurchaseService.createPurchase(
          {
            shopId: purchaseShopId || availableShops[0]?.id || '',
            storeId: destinationType === 'STORE' ? purchaseStoreId : undefined,
            supplierName: finalSupplierName,
            supplierPhone: finalSupplierPhone,
            date: effectiveDate,
            invoiceNumber: invoiceNumber.trim() || undefined,
            items: finalItems,
            paymentStatus,
            dueDate: isCreditStatus ? creditDueDate.trim() || undefined : undefined,
            initialPaidAmount: parsedInitialPaid,
            notes,
          },
          currentUser
        );

        if (res.success) {
          const submittedFromDraftId = editingDraftId;
          if (submittedFromDraftId) {
            removeLocalDraftById(submittedFromDraftId);
            setEditingDraftId(null);
          }
          clearPurchaseWip();
          setItems([]);
          setBusinessLocationKey('');
          setDestinationType('SHOP_FLOOR');
          setPurchaseStoreId('');
          setSupplierName('');
          setSupplierPhone('');
          setInvoiceNumber('');
          setPaymentStatus('PAID');
          setCreditDueDate('');
          setInitialPaidAmount('');
          setNotes('');
          const isPast = effectiveDate < toLocalYMD(new Date());
          addToast({
            type: 'success',
            title: res.createdDebt
              ? 'Purchase Recorded & Added to Wanatudai'
              : submittedFromDraftId
                ? 'Draft Submitted & Stock Ingested'
                : isPast
                  ? `Past Purchase Recorded (${effectiveDate})`
                  : 'Purchase Recorded & Stock Ingested',
            description: res.createdDebt
              ? `${finalSupplierName} debt (${formatCurrency(
                  res.createdDebt.remainingAmount ?? res.createdDebt.amount,
                  settings.currencySymbol
                )}) was added to Debt Management (Wanatudai). Paying it will mark this purchase Paid in Full.`
              : destinationType === 'STORE'
                ? `Order from ${finalSupplierName} recorded for ${effectiveDate} and added to Store warehouse stock.`
                : `Order from ${finalSupplierName} recorded for ${effectiveDate}. Shop floor inventories were restocked.`,
          });
          setPurchaseListMode('submitted');
          focusPurchaseListOnDateIfHidden(effectiveDate);
          setPurchasesSubTab('list');
        } else {
          setFormError(res.error || 'Failed to record purchase.');
        }
      }
    } finally {
      isSavingPurchaseRef.current = false;
      setIsSavingPurchase(false);
    }
  };

  const handleCancelForm = () => {
    if (isSavingPurchaseRef.current) return;
    const wasDraft = Boolean(editingDraftId);
    const wasSubmitted = Boolean(editingPurchase);
    if (wasDraft) {
      initNewPurchaseForm(true);
      setPurchaseListMode('drafts');
    } else if (wasSubmitted) {
      const savedWip = loadPurchaseWip();
      setEditingPurchase(null);
      setIsEditMode(false);
      setEditingDraftId(savedWip?.editingDraftId || null);
      setPurchaseShopId(savedWip?.purchaseShopId || '');
      setBusinessLocationKey(savedWip?.businessLocationKey || '');
      setDestinationType(savedWip?.destinationType || 'SHOP_FLOOR');
      setPurchaseStoreId(savedWip?.purchaseStoreId || '');
      setPurchaseDate(
        canSelectPurchaseDate
          ? savedWip?.purchaseDate || toLocalYMD(new Date())
          : toLocalYMD(new Date())
      );
      setSupplierName(savedWip?.supplierName || '');
      setSupplierPhone(savedWip?.supplierPhone || '');
      setInvoiceNumber(savedWip?.invoiceNumber || '');
      setPaymentStatus(savedWip?.paymentStatus || 'PAID');
      setCreditDueDate(savedWip?.creditDueDate || '');
      setInitialPaidAmount(savedWip?.initialPaidAmount || '');
      setNotes(savedWip?.notes || '');
      setItems(savedWip?.items || []);
    }
    setFormError('');
    setPurchasesSubTab('list');
  };

  // Pay Supplier from Supplier List (and Purchase List) handlers
  const openPaySupplierModal = (sup: SupplierDirectoryItem, targetItemId: string = 'AUTO') => {
    const openPayables = sup.payables.filter(p => p.remainingAmount > 0);
    const targeted =
      targetItemId !== 'AUTO'
        ? openPayables.find(p => p.id === targetItemId || p.debtId === targetItemId || p.purchaseId === targetItemId)
        : undefined;
    const defaultAmt = targeted ? targeted.remainingAmount : sup.creditRemaining;
    setPayingSupplierId(sup.id);
    setPayTargetItemId(targeted ? targeted.id : 'AUTO');
    setPayAmountInput(defaultAmt > 0 ? String(Number(defaultAmt.toFixed(2))) : '');
    setPayDate(toLocalYMD(new Date()));
    setPayMethod('CASH');
    setPayNotes('');
    setPayError('');
  };

  const closePaySupplierModal = () => {
    if (isSubmittingSupplierPay) return;
    setPayingSupplierId(null);
    setPayError('');
  };

  const handleConfirmPaySupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingSupplier || !currentUser || isSubmittingSupplierPay) return;
    setPayError('');

    const amt = parseFloat(payAmountInput.replace(/,/g, '').trim());
    if (!Number.isFinite(amt) || amt <= 0) {
      setPayError('Enter a valid payment amount greater than 0.');
      return;
    }

    setIsSubmittingSupplierPay(true);
    try {
      const res = await DebtService.paySupplierDebts(
        {
          shopId: payingSupplier.shopId,
          supplierName: payingSupplier.name,
          supplierPhone: payingSupplier.phone,
          sourceKeys: payingSupplier.sourceKeys,
          amount: amt,
          paymentDate: payDate || toLocalYMD(new Date()),
          paymentMethod: payMethod,
          notes: payNotes.trim() || undefined,
          targetItemId: payTargetItemId !== 'AUTO' ? payTargetItemId : undefined,
        },
        currentUser
      );

      if (!res.success) {
        setPayError(res.error || 'Could not save supplier payment.');
        return;
      }

      const settledCount = res.settledPurchaseCount || 0;
      addToast({
        type: 'success',
        title: settledCount > 0 ? 'Supplier Paid & Purchase Settled' : 'Supplier Payment Recorded',
        description:
          settledCount > 0
            ? `Paid ${formatCurrency(res.appliedAmount || amt, settings.currencySymbol)} to ${payingSupplier.name}. ${settledCount} purchase order(s) updated to Paid in Full.`
            : `Paid ${formatCurrency(res.appliedAmount || amt, settings.currencySymbol)} to ${payingSupplier.name}. Debt ledger & supplier progress updated.`,
      });
      setPayingSupplierId(null);
      setPayAmountInput('');
      setPayNotes('');
    } finally {
      setIsSubmittingSupplierPay(false);
    }
  };

  // Purchase Return handlers
  const openReturnPurchaseModal = (purchase: Purchase) => {
    setReturningPurchase(purchase);
    const initialMap: Record<string, string> = {};
    (purchase.items || []).forEach(item => {
      initialMap[item.id] = '';
    });
    setReturnQuantities(initialMap);
    setReturnReason('');
    setReturnError('');
  };

  const closeReturnPurchaseModal = () => {
    setReturningPurchase(null);
    setReturnQuantities({});
    setReturnReason('');
    setReturnError('');
  };

  const handleExecuteReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returningPurchase) return;
    setReturnError('');

    const selections: { productId: string; itemId: string; returnQty: number }[] = [];
    for (const item of returningPurchase.items || []) {
      const raw = returnQuantities[item.id];
      if (!raw || !raw.trim()) continue;
      const qty = parseFloat(raw);
      if (!Number.isFinite(qty) || qty < 0) {
        setReturnError(`Enter a valid return quantity for ${item.productName}.`);
        return;
      }
      if (qty > item.quantity) {
        setReturnError(
          `Return quantity (${qty}) for ${item.productName} exceeds purchased quantity (${item.quantity}).`
        );
        return;
      }
      if (qty > 0) {
        selections.push({ productId: item.productId, itemId: item.id, returnQty: qty });
      }
    }

    if (selections.length === 0) {
      setReturnError('Enter a return quantity greater than 0 for at least one product.');
      return;
    }

    if (!returnReason.trim()) {
      setReturnError('Please provide a reason for returning these items.');
      return;
    }

    setIsReturning(true);
    const res = await PurchaseService.returnPurchaseItems(
      returningPurchase.id,
      selections,
      returnReason,
      currentUser
    );
    setIsReturning(false);

    if (res.success && res.purchaseReturn) {
      addToast({
        type: 'success',
        title: 'Purchase Return Processed',
        description: `Returned ${res.purchaseReturn.totalReturnQty} unit(s) (${formatCurrency(
          res.purchaseReturn.totalReturnAmount,
          settings.currencySymbol
        )}). Stock and purchase total reduced.`,
      });
      closeReturnPurchaseModal();
    } else {
      setReturnError(res.error || 'Could not process purchase return.');
    }
  };

  const openVoidPurchaseModal = (purchase: Purchase) => {
    setVoidingPurchase(purchase);
    setVoidReason('');
  };

  const handleExecuteVoid = async () => {
    if (!voidingPurchase) return;
    if (!voidReason.trim()) {
      addToast({
        type: 'warning',
        title: 'Reason Required',
        description: 'Please enter a reason for voiding this purchase.',
      });
      return;
    }

    setIsVoiding(true);
    const res = await PurchaseService.voidPurchase(voidingPurchase.id, voidReason, currentUser);
    setIsVoiding(false);

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Purchase Voided & Deleted',
        description: `${voidingPurchase.purchaseNumber || voidingPurchase.supplierName} was deleted and ${res.revertedUnits || 0} unit(s) were reverted from stock.`,
      });
      setVoidingPurchase(null);
      setVoidReason('');
    } else {
      addToast({
        type: 'error',
        title: 'Void Failed',
        description: res.error || 'Could not void this purchase.',
      });
    }
  };

  const renderPaySupplierModal = () => {
    if (!payingSupplier) return null;

    const openPayables = payingSupplier.payables.filter(p => p.remainingAmount > 0);
    const selectedTarget =
      payTargetItemId !== 'AUTO'
        ? payingSupplier.payables.find(p => p.id === payTargetItemId) || null
        : null;
    const maxPayableAmount = selectedTarget
      ? selectedTarget.remainingAmount
      : payingSupplier.creditRemaining;
    const parsedPayAmt = parseFloat(payAmountInput.replace(/,/g, '').trim()) || 0;
    const previewRemainingAfter = Math.max(0, maxPayableAmount - Math.max(0, parsedPayAmt));

    // Preview how many POs would be settled with this payment
    let estimatedSettledOrders = 0;
    if (parsedPayAmt > 0) {
      if (selectedTarget) {
        if (selectedTarget.purchaseId && parsedPayAmt >= selectedTarget.remainingAmount - 0.01) {
          estimatedSettledOrders = 1;
        }
      } else {
        let pool = parsedPayAmt;
        for (const item of openPayables) {
          if (pool <= 0.005) break;
          const applied = Math.min(pool, item.remainingAmount);
          if (item.purchaseId && applied >= item.remainingAmount - 0.01) {
            estimatedSettledOrders += 1;
          }
          pool -= applied;
        }
      }
    }

    // Aggregate payment history across all supplier payables
    const allInstallments: Array<{
      id: string;
      paymentDate: string;
      amount: number;
      paymentMethod: string;
      paidByName?: string;
      notes?: string;
      refLabel: string;
      createdAt: string;
    }> = [];

    for (const item of payingSupplier.payables) {
      const refLabel = item.purchaseNumber || item.description;
      const paymentsList: DebtPayment[] = item.debt?.payments || [];
      if (paymentsList.length > 0) {
        for (const pm of paymentsList) {
          allInstallments.push({
            id: pm.id,
            paymentDate: pm.paymentDate,
            amount: pm.amount,
            paymentMethod: pm.paymentMethod || 'CASH',
            paidByName: pm.paidByName,
            notes: pm.notes,
            refLabel,
            createdAt: pm.createdAt || pm.paymentDate,
          });
        }
      } else if (item.paidAmount > 0) {
        allInstallments.push({
          id: `legacy_${item.id}`,
          paymentDate: item.date,
          amount: item.paidAmount,
          paymentMethod: 'CASH',
          paidByName: undefined,
          notes: 'Recorded payment',
          refLabel,
          createdAt: item.date,
        });
      }
    }
    allInstallments.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

    return (
      <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4 overflow-y-auto">
        <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-2xl w-full p-4 sm:p-6 shadow-2xl max-h-[92vh] overflow-y-auto my-auto">
          {/* Header */}
          <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-slate-800 mb-4">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 shrink-0">
                <Wallet className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm sm:text-base font-bold text-white truncate">
                    {payingSupplier.name}
                  </h3>
                  <span className="px-2 py-0.5 rounded bg-blue-950/80 border border-blue-800/60 text-blue-300 text-[10px] font-semibold">
                    {payingSupplier.shopName}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {payingSupplier.phone ? `${payingSupplier.phone} · ` : ''}
                  Synced with Debt Management (Wanaotudai) &amp; Purchase Orders
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={closePaySupplierModal}
              disabled={isSubmittingSupplierPay}
              className="text-slate-400 hover:text-white p-1 shrink-0 disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Active Credit / Selected Purchase Paying Progress */}
          {(() => {
            const modalBasisTotal = selectedTarget
              ? selectedTarget.totalAmount
              : payingSupplier.totalObligation;
            const modalBasisPaid = selectedTarget
              ? selectedTarget.paidAmount
              : payingSupplier.totalPaid;
            const modalBasisRemaining = selectedTarget
              ? selectedTarget.remainingAmount
              : payingSupplier.creditRemaining;
            const modalPct =
              modalBasisTotal <= 0
                ? 0
                : modalBasisRemaining <= 0
                  ? 100
                  : modalBasisPaid <= 0
                    ? 0
                    : Math.min(99, Math.round((modalBasisPaid / modalBasisTotal) * 100));

            return (
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 mb-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="text-slate-400 font-semibold truncate">
                    {selectedTarget
                      ? `${selectedTarget.purchaseNumber || selectedTarget.description} Progress`
                      : openPayables.length === 1
                        ? `${openPayables[0].purchaseNumber || openPayables[0].description} Progress`
                        : 'Open Credit Paying Progress'}
                  </span>
                  <span
                    className={`font-mono font-bold shrink-0 ${
                      modalBasisRemaining <= 0 && modalBasisTotal > 0
                        ? 'text-emerald-400'
                        : payingSupplier.overdueDebtCount > 0
                          ? 'text-rose-400'
                          : 'text-amber-300'
                    }`}
                  >
                    {modalPct}% Paid
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      modalBasisRemaining <= 0 && modalBasisTotal > 0
                        ? 'bg-emerald-500'
                        : payingSupplier.overdueDebtCount > 0
                          ? 'bg-rose-500'
                          : 'bg-amber-400'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(0, modalPct))}%` }}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                  <div>
                    <span className="text-slate-500 block text-[10px]">Purchase / Credit Total</span>
                    <span className="font-mono font-bold text-slate-200">
                      {formatCurrency(modalBasisTotal, settings.currencySymbol)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block text-[10px]">Amount Paid</span>
                    <span className="font-mono font-bold text-emerald-400">
                      {formatCurrency(modalBasisPaid, settings.currencySymbol)}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-slate-500 block text-[10px]">Balance Owed</span>
                    <span
                      className={`font-mono font-bold ${
                        modalBasisRemaining > 0 ? 'text-amber-300' : 'text-emerald-400'
                      }`}
                    >
                      {formatCurrency(modalBasisRemaining, settings.currencySymbol)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Credit Orders / Payables Breakdown */}
          {payingSupplier.payables.length > 0 && (
            <div className="mb-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Credit Purchases &amp; Wanaotudai Debts ({payingSupplier.payables.length})
                </span>
                {openPayables.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setPayTargetItemId('AUTO');
                      setPayAmountInput(
                        payingSupplier.creditRemaining > 0
                          ? String(Number(payingSupplier.creditRemaining.toFixed(2)))
                          : ''
                      );
                      setPayError('');
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition ${
                      payTargetItemId === 'AUTO'
                        ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                        : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
                    }`}
                  >
                    Auto-Distribute (Oldest First)
                  </button>
                )}
              </div>

              <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                {payingSupplier.payables.map(item => {
                  const isOpen = item.remainingAmount > 0;
                  const isSelected = payTargetItemId === item.id;
                  const itemPct =
                    item.totalAmount <= 0
                      ? 100
                      : item.remainingAmount <= 0
                        ? 100
                        : Math.min(99, Math.round((item.paidAmount / item.totalAmount) * 100));

                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (!isOpen) return;
                        setPayTargetItemId(item.id);
                        setPayAmountInput(String(Number(item.remainingAmount.toFixed(2))));
                        setPayError('');
                      }}
                      className={`p-2.5 rounded-xl border text-xs transition ${
                        isOpen ? 'cursor-pointer' : 'opacity-75'
                      } ${
                        isSelected
                          ? 'bg-emerald-500/10 border-emerald-500/50'
                          : isOpen
                            ? 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                            : 'bg-slate-950/40 border-slate-800/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-white truncate">
                              {item.purchaseNumber || item.description}
                            </span>
                            {isOpen ? (
                              item.status === 'OVERDUE' ? (
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/30 text-rose-300 text-[9px] font-bold">
                                  Overdue
                                </span>
                              ) : item.paidAmount > 0 ? (
                                <span className="px-1.5 py-0.5 rounded bg-blue-500/20 border border-blue-500/30 text-blue-300 text-[9px] font-bold">
                                  Paying ({itemPct}%)
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/30 text-amber-300 text-[9px] font-bold">
                                  On Credit
                                </span>
                              )
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-[9px] font-bold inline-flex items-center gap-0.5">
                                <CheckCircle2 className="w-2.5 h-2.5" /> Paid in Full
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400 truncate mt-0.5">
                            {item.description}
                            {item.dueDate ? ` · Due: ${formatReadableYMD(item.dueDate)}` : ''}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div
                            className={`font-mono font-bold text-xs ${
                              isOpen ? 'text-amber-300' : 'text-emerald-400'
                            }`}
                          >
                            {isOpen
                              ? `${formatCurrency(item.remainingAmount, settings.currencySymbol)} left`
                              : formatCurrency(item.totalAmount, settings.currencySymbol)}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">
                            Paid {formatCurrency(item.paidAmount, settings.currencySymbol)} /{' '}
                            {formatCurrency(item.totalAmount, settings.currencySymbol)}
                          </div>
                        </div>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden mt-2">
                        <div
                          className={`h-full rounded-full ${
                            isOpen ? 'bg-amber-400' : 'bg-emerald-500'
                          }`}
                          style={{ width: `${itemPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Payment Form when balance > 0 */}
          {payingSupplier.creditRemaining > 0 ? (
            <form onSubmit={handleConfirmPaySupplier} className="space-y-3 text-xs border-t border-slate-800 pt-4">
              {payError && (
                <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 font-medium">
                  {payError}
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-slate-300 font-semibold">
                    Payment Amount ({settings.currencySymbol}) *
                  </label>
                  <div className="flex items-center gap-1">
                    {[
                      { label: '25%', mult: 0.25 },
                      { label: '50%', mult: 0.5 },
                      { label: 'Full Balance', mult: 1 },
                    ].map(preset => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          const v = Number((maxPayableAmount * preset.mult).toFixed(2));
                          setPayAmountInput(String(v));
                          setPayError('');
                        }}
                        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-emerald-600/30 border border-slate-700 hover:border-emerald-500/40 text-slate-300 hover:text-emerald-200 text-[10px] font-semibold transition"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  max={maxPayableAmount + 0.01}
                  required
                  value={payAmountInput}
                  onChange={e => {
                    setPayAmountInput(e.target.value);
                    setPayError('');
                  }}
                  placeholder={`Max ${formatCurrency(maxPayableAmount, settings.currencySymbol)}`}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white font-mono font-bold text-sm focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
                <div className="flex items-center justify-between text-[11px] text-slate-400 mt-1.5">
                  <span>
                    Balance after payment:{' '}
                    <strong className="font-mono text-emerald-300">
                      {formatCurrency(previewRemainingAfter, settings.currencySymbol)}
                    </strong>
                  </span>
                  {estimatedSettledOrders > 0 && (
                    <span className="text-emerald-400 font-semibold flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      Marks {estimatedSettledOrders} PO Paid in Full
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Payment Date</label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={e => setPayDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">Payment Method</label>
                  <select
                    value={payMethod}
                    onChange={e => setPayMethod(e.target.value as PaymentMethod)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  >
                    <option value="CASH">Cash</option>
                    <option value="MOBILE_MONEY">Mobile Money (M-Pesa / Tigo / Airtel)</option>
                    <option value="BANK">Bank Transfer</option>
                    <option value="CARD">Card</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Notes (Optional)</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={e => setPayNotes(e.target.value)}
                  placeholder="e.g. Receipt # / M-Pesa ref"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>

              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={closePaySupplierModal}
                  disabled={isSubmittingSupplierPay}
                  className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingSupplierPay}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-bold shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {isSubmittingSupplierPay ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving Payment...</span>
                    </>
                  ) : (
                    <>
                      <DollarSign className="w-4 h-4" />
                      <span>Pay Supplier &amp; Sync Purchases</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          ) : (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400" />
              <div>
                <div className="font-bold text-white">Paid in Full</div>
                <div className="text-[11px] text-emerald-200/80">
                  All supplier credit purchases and Wanaotudai records for {payingSupplier.name} are settled.
                </div>
              </div>
            </div>
          )}

          {/* Installments Payment History */}
          {allInstallments.length > 0 && (
            <div className="mt-4 pt-3.5 border-t border-slate-800">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                <History className="w-3.5 h-3.5 text-sky-400" />
                <span>Payment History ({allInstallments.length})</span>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                {allInstallments.map(inst => (
                  <div
                    key={inst.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800/80 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-semibold truncate">{inst.refLabel}</div>
                      <div className="text-[10px] text-slate-400">
                        {formatReadableYMD(inst.paymentDate)} · {inst.paymentMethod}
                        {inst.paidByName ? ` · by ${inst.paidByName}` : ''}
                        {inst.notes ? ` · ${inst.notes}` : ''}
                      </div>
                    </div>
                    <span className="font-mono font-bold text-emerald-400 shrink-0">
                      +{formatCurrency(inst.amount, settings.currencySymbol)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  // ─────────────────────────────────────────────────────────────
  // VIEW 1: FULL-PAGE ADD / EDIT PURCHASE
  // ─────────────────────────────────────────────────────────────
  if (purchasesSubTab === 'add' && canRecordPurchase) {
    const activeShopStores = (dbState.stores || []).filter(
      st => st.shopId === purchaseShopId && st.status === 'ACTIVE' && !st.isShopFloor
    );
    const selectedPurchaseShop =
      availableShops.find(s => s.id === purchaseShopId) || availableShops[0] || null;
    const businessLocationOptions: { key: string; label: string; kind: 'SHOP' | 'STORE' }[] = [
      ...(selectedPurchaseShop
        ? [
            {
              key: `SHOP:${selectedPurchaseShop.id}`,
              label: `🏪 ${selectedPurchaseShop.name} (Shop)`,
              kind: 'SHOP' as const,
            },
          ]
        : []),
      ...activeShopStores.map(st => ({
        key: `STORE:${st.id}`,
        label: `🏭 ${st.name} (Store)${st.location ? ` — ${st.location}` : ''}`,
        kind: 'STORE' as const,
      })),
    ];

    const handleBusinessLocationChange = (val: string) => {
      setBusinessLocationKey(val);
      setFormError('');
      if (val.startsWith('STORE:')) {
        setDestinationType('STORE');
        setPurchaseStoreId(val.slice('STORE:'.length));
      } else if (val.startsWith('SHOP:')) {
        setDestinationType('SHOP_FLOOR');
        setPurchaseStoreId('');
      } else {
        setDestinationType('SHOP_FLOOR');
        setPurchaseStoreId('');
      }
    };

    const isSubmittedEdit = Boolean(editingPurchase && !editingDraftId);
    const activeDraft = editingDraftId
      ? purchaseDrafts.find(d => d.id === editingDraftId) || null
      : null;

    return (
      <div
        id="admin-purchases-add-page"
        className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-8"
      >
        <div className="w-full">
          {/* Page Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                disabled={isSavingPurchase}
                onClick={handleCancelForm}
                className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white transition shrink-0 disabled:opacity-50"
                title="Back to Purchase List"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  {isSubmittedEdit ? (
                    <Pencil className="w-5 h-5 text-amber-400 shrink-0" />
                  ) : activeDraft ? (
                    <FileText className="w-5 h-5 text-amber-400 shrink-0" />
                  ) : (
                    <PurchaseIcon className="w-5 h-5 text-orange-400 shrink-0" />
                  )}
                  <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight truncate">
                    {isSubmittedEdit
                      ? `Edit Purchase ${editingPurchase?.purchaseNumber || ''}`
                      : activeDraft
                        ? `Edit Draft ${activeDraft.draftNumber}`
                        : 'Add Purchase'}
                  </h2>
                  {activeDraft && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-bold uppercase tracking-wider">
                      Local Draft
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  {isSubmittedEdit
                    ? 'Update supplier, invoice, date, payment, quantities, or unit prices'
                    : activeDraft
                      ? 'Add or remove products and adjust quantities locally before submitting to the database'
                      : 'Record incoming supplier stock or save a local draft before submitting to database'}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={isSavingPurchase}
              onClick={handleCancelForm}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-xs font-semibold transition shrink-0 disabled:opacity-50"
            >
              <ClipboardList className="w-3.5 h-3.5 text-orange-400" />
              <span>{activeDraft ? 'Local Drafts' : 'Purchase List'}</span>
            </button>
          </div>

          {formError && (
            <div className="mb-4 p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium">
              {formError}
            </div>
          )}

          {/* Full-Page Form Card */}
          <form
            onSubmit={handleSavePurchase}
            className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl space-y-5 text-xs"
          >
            {isEditMode && editingPurchase ? (
              <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Store className="w-4 h-4 text-blue-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                      Target Shop / Unit
                    </div>
                    <div className="text-xs font-semibold text-white truncate">
                      {editingPurchase.shopName ||
                        shopNameById[editingPurchase.shopId] ||
                        'Shop'}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 min-w-0">
                  {editingPurchase.storeId ? (
                    <Warehouse className="w-4 h-4 text-indigo-400 shrink-0" />
                  ) : (
                    <Store className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                      Stock Destination
                    </div>
                    <div className="text-xs font-semibold text-white truncate">
                      {editingPurchase.storeId
                        ? `Store: ${
                            editingPurchase.storeName ||
                            storeNameMap[editingPurchase.storeId] ||
                            'Store Warehouse'
                          }`
                        : `${editingPurchase.shopName || shopNameById[editingPurchase.shopId] || 'Shop'} (Shop Floor)`}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1.5">
                    Target Shop / Unit *
                  </label>
                  <select
                    value={purchaseShopId}
                    onChange={e => {
                      const nextShopId = e.target.value;
                      setPurchaseShopId(nextShopId);
                      setPurchaseProductSearch('');
                      setPurchaseSearchLimit(PAGE_SIZE);
                      setBusinessLocationKey('');
                      setDestinationType('SHOP_FLOOR');
                      setPurchaseStoreId('');
                      setSupplierName('');
                      setSupplierPhone('');
                      setVendorSearchQuery('');
                      setIsVendorSearchOpen(false);
                    }}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    {availableShops.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.code || 'UNIT'})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2">
                  <label className="block text-slate-300 font-semibold">
                    Business Location *
                  </label>
                  <select
                    id="purchase-business-location-select"
                    value={businessLocationKey}
                    onChange={e => handleBusinessLocationChange(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="">Select location</option>
                    {businessLocationOptions.map(opt => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {businessLocationKey && (
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-400 pt-0.5">
                      {destinationType === 'STORE' ? (
                        <>
                          <Warehouse className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                          <span>
                            Incoming stock will be added to{' '}
                            <span className="text-indigo-300 font-semibold">
                              {activeShopStores.find(st => st.id === purchaseStoreId)?.name || 'Store'}
                            </span>{' '}
                            (Store).
                          </span>
                        </>
                      ) : (
                        <>
                          <Store className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span>
                            Incoming stock will be added directly to{' '}
                            <span className="text-emerald-300 font-semibold">
                              {selectedPurchaseShop?.name || 'Shop'}
                            </span>{' '}
                            (Shop Floor).
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Purchase Date Calendar — Visible ONLY to Platform Admin and Shop Admin */}
            {canSelectPurchaseDate && (
              <div
                className={`p-3.5 rounded-xl border space-y-2.5 transition ${
                  purchaseDate < todayYMD
                    ? 'bg-amber-500/10 border-amber-500/35'
                    : 'bg-slate-950/80 border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-slate-200 font-semibold flex items-center gap-1.5">
                    <Calendar
                      className={`w-4 h-4 ${
                        purchaseDate < todayYMD ? 'text-amber-400' : 'text-blue-400'
                      }`}
                    />
                    <span>Purchase Date</span>
                    {purchaseDate === todayYMD ? (
                      <span className="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 text-blue-300 text-[10px] font-bold">
                        Today
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[10px] font-bold">
                        Past Date ({formatReadableYMD(purchaseDate)})
                      </span>
                    )}
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      id="purchase-date-calendar"
                      type="date"
                      value={purchaseDate}
                      max={todayYMD}
                      onChange={e => {
                        const val = e.target.value;
                        if (!val) {
                          setPurchaseDate(todayYMD);
                          return;
                        }
                        setPurchaseDate(val > todayYMD ? todayYMD : val);
                      }}
                      className={`bg-slate-900 border rounded-lg px-3 py-1.5 text-xs font-mono text-white focus:outline-none focus:ring-1 ${
                        purchaseDate < todayYMD
                          ? 'border-amber-500/50 focus:ring-amber-500'
                          : 'border-slate-700 focus:ring-blue-500'
                      }`}
                    />
                    {purchaseDate !== yesterdayYMD && (
                      <button
                        type="button"
                        onClick={() => setPurchaseDate(yesterdayYMD)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold transition"
                      >
                        Yesterday
                      </button>
                    )}
                    {purchaseDate !== todayYMD && (
                      <button
                        type="button"
                        onClick={() => setPurchaseDate(todayYMD)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 text-[11px] font-semibold transition"
                      >
                        Today
                      </button>
                    )}
                  </div>
                </div>
                <p
                  className={`text-[11px] ${
                    purchaseDate < todayYMD ? 'text-amber-300/90' : 'text-slate-500'
                  }`}
                >
                  {purchaseDate < todayYMD
                    ? `This purchase will be saved and listed under ${formatReadableYMD(purchaseDate)}.`
                    : 'Defaults to today. Select a previous calendar date to record a past purchase.'}
                </p>
              </div>
            )}

            {/* Supplier Selector (+ New Supplier), Supplier Phone Number, Vendor Invoice # */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-slate-300 font-semibold">Supplier / Vendor</label>
                  <button
                    type="button"
                    onClick={() => openAddSupplierModal(vendorSearchQuery.trim())}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 transition"
                  >
                    <UserPlus className="w-3 h-3" />
                    <span>+ New Supplier</span>
                  </button>
                </div>

                {/* Vendor Search Bar */}
                <div ref={vendorSearchBoxRef} className="relative mb-2">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="purchase-vendor-search-input"
                    type="text"
                    value={vendorSearchQuery}
                    inputMode="search"
                    autoComplete="off"
                    onFocus={() => setIsVendorSearchOpen(true)}
                    onChange={e => {
                      setVendorSearchQuery(e.target.value);
                      setIsVendorSearchOpen(true);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Escape') {
                        setIsVendorSearchOpen(false);
                        return;
                      }
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const q = vendorSearchQuery.trim().toLowerCase();
                        if (!q) return;
                        const exact = filteredVendorSearchResults.find(
                          s => s.name.toLowerCase() === q
                        );
                        const match =
                          exact ||
                          (filteredVendorSearchResults.length === 1
                            ? filteredVendorSearchResults[0]
                            : null);
                        if (match) {
                          handleSelectSupplier(match.name);
                          setVendorSearchQuery('');
                          setIsVendorSearchOpen(false);
                        }
                      }
                    }}
                    placeholder="Search vendor name or phone..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  {vendorSearchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setVendorSearchQuery('');
                        setIsVendorSearchOpen(false);
                      }}
                      aria-label="Clear vendor search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {isVendorSearchOpen && vendorSearchQuery.trim().length > 0 && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl overflow-hidden max-h-56 overflow-y-auto divide-y divide-slate-800/80">
                      {filteredVendorSearchResults.length > 0 ? (
                        filteredVendorSearchResults.map(sup => {
                          const isCurrent =
                            supplierName.trim().toLowerCase() === sup.name.toLowerCase();
                          return (
                            <button
                              key={sup.id}
                              type="button"
                              onClick={() => {
                                handleSelectSupplier(sup.name);
                                setVendorSearchQuery('');
                                setIsVendorSearchOpen(false);
                              }}
                              className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-800/80 transition ${
                                isCurrent ? 'bg-blue-600/15' : ''
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white truncate">
                                  {sup.name}
                                </div>
                                {sup.phone && (
                                  <div className="text-[10px] text-slate-400 font-mono truncate">
                                    {sup.phone}
                                  </div>
                                )}
                              </div>
                              {isCurrent ? (
                                <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                              ) : (
                                <span className="text-[10px] text-slate-500 shrink-0">Select</span>
                              )}
                            </button>
                          );
                        })
                      ) : (
                        <div className="px-3 py-2.5 text-[11px] text-slate-400">
                          No vendor found matching &ldquo;{vendorSearchQuery.trim()}&rdquo;.
                        </div>
                      )}

                      {!existingSuppliers.some(
                        s => s.name.toLowerCase() === vendorSearchQuery.trim().toLowerCase()
                      ) && (
                        <button
                          type="button"
                          onClick={() => {
                            const prefill = vendorSearchQuery.trim();
                            setIsVendorSearchOpen(false);
                            openAddSupplierModal(prefill);
                          }}
                          className="w-full px-3 py-2 text-left text-[11px] font-semibold text-emerald-400 hover:bg-emerald-500/10 flex items-center gap-1.5 transition"
                        >
                          <UserPlus className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            Add &ldquo;{vendorSearchQuery.trim()}&rdquo; as New Supplier
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Supplier Select Dropdown */}
                <div className="flex items-center gap-1.5">
                  <select
                    value={supplierName}
                    onChange={e => {
                      handleSelectSupplier(e.target.value);
                      setVendorSearchQuery('');
                      setIsVendorSearchOpen(false);
                    }}
                    className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="">Walk-in Supplier (Default)</option>
                    {existingSuppliers.map(sup => (
                      <option key={sup.name.toLowerCase()} value={sup.name}>
                        {sup.name}
                        {sup.phone ? ` (${sup.phone})` : ''}
                      </option>
                    ))}
                    <option value="__ADD_NEW_SUPPLIER__">+ Add New Supplier...</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => openAddSupplierModal(vendorSearchQuery.trim())}
                    title="Add New Supplier"
                    aria-label="Add New Supplier"
                    className="shrink-0 p-2.5 rounded-xl bg-emerald-600/15 hover:bg-emerald-600 border border-emerald-500/30 text-emerald-400 hover:text-white transition"
                  >
                    <UserPlus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Supplier Number / Phone
                </label>
                <div className="relative">
                  <Phone className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="tel"
                    inputMode="tel"
                    value={supplierPhone}
                    onChange={e => setSupplierPhone(e.target.value)}
                    placeholder="Auto-fills or enter phone"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">
                  Vendor Invoice # (Optional)
                </label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={e => setInvoiceNumber(e.target.value)}
                  placeholder="e.g. INV-98442"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            </div>

            {/* Line Items — Quick Search Bar + Create Product Button (Draft / New only) */}
            <div className="space-y-3">
              {/* Search Bar + Create Product + Clear All (hidden once submitted to database) */}
              {!isSubmittedEdit && (
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={purchaseProductSearchRef}
                      type="text"
                      value={purchaseProductSearch}
                      inputMode="search"
                      autoComplete="off"
                      onChange={e => {
                        setPurchaseProductSearch(e.target.value);
                        setPurchaseSearchLimit(PAGE_SIZE);
                      }}
                      onKeyDown={handlePurchaseSearchKeyDown}
                      placeholder="Search product name, SKU, or barcode — tap to add..."
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500 transition"
                    />
                    {purchaseProductSearch && (
                      <button
                        type="button"
                        onClick={() => {
                          setPurchaseProductSearch('');
                          setPurchaseSearchLimit(PAGE_SIZE);
                          purchaseProductSearchRef.current?.focus();
                        }}
                        aria-label="Clear search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => openCreateProductModal()}
                    className="shrink-0 inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-semibold shadow-sm whitespace-nowrap transition"
                  >
                    <PackagePlus className="w-4 h-4" />
                    <span>Create Product</span>
                  </button>

                  {items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setItems([]);
                        setFormError('');
                        clearPurchaseWip();
                      }}
                      className="shrink-0 px-3 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 active:bg-rose-500/30 border border-rose-500/30 text-rose-300 text-xs font-semibold whitespace-nowrap transition"
                    >
                      Clear All
                    </button>
                  )}
                </div>
              )}

              {/* Matching Results Dropdown — shown strictly when user types in search (Draft / New only) */}
              {!isSubmittedEdit && purchaseProductSearch.trim() && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
                  <div className="px-3 py-2 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-400">
                      <strong className="text-white">
                        {purchaseSearchResults.length.toLocaleString()}
                      </strong>{' '}
                      match{purchaseSearchResults.length === 1 ? '' : 'es'} for &ldquo;
                      {purchaseProductSearch.trim()}&rdquo; — tap a product to add
                    </span>
                  </div>

                  {purchaseSearchResults.length === 0 ? (
                    <div className="py-7 px-4 text-center space-y-2.5">
                      <Package className="w-8 h-8 mx-auto text-slate-600" />
                      <div>
                        <p className="text-xs font-medium text-slate-300">
                          No products match &ldquo;{purchaseProductSearch.trim()}&rdquo;
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Create it now and it will attach directly to your purchase list.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openCreateProductModal(purchaseProductSearch.trim())}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow transition"
                      >
                        <PackagePlus className="w-4 h-4" />
                        <span>Create &ldquo;{purchaseProductSearch.trim()}&rdquo;</span>
                      </button>
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70 overscroll-contain">
                      {purchaseSearchResults.slice(0, purchaseSearchLimit).map(p => {
                        const existingItem = items.find(i => i.productId === p.id);
                        const isAdded = Boolean(existingItem);

                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => handleSelectPurchaseProduct(p)}
                            className={`w-full text-left px-3 py-3 flex items-center justify-between gap-3 transition active:bg-slate-800/80 ${
                              isAdded
                                ? 'bg-blue-950/25 hover:bg-blue-950/40'
                                : 'hover:bg-slate-900/80'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs sm:text-sm font-medium text-white truncate">
                                  {p.name}
                                </span>
                                {p.variation && (
                                  <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-300 text-[10px]">
                                    {p.variation}
                                  </span>
                                )}
                                {isAdded && (
                                  <span className="px-1.5 py-0.5 rounded bg-blue-500/20 border border-blue-500/30 text-blue-300 text-[10px] font-semibold">
                                    In List ({existingItem?.quantity || 0})
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center flex-wrap gap-x-2.5 gap-y-0.5 mt-1 text-[11px] text-slate-400 font-mono">
                                <span>{p.sku}</span>
                                <span className="text-blue-400">
                                  Shop: {(p.currentStock ?? 0).toLocaleString()} {p.unit}
                                </span>
                                {(p.storeStock ?? 0) > 0 && (
                                  <span className="text-violet-400">
                                    Store: {(p.storeStock ?? 0).toLocaleString()} {p.unit}
                                  </span>
                                )}
                                <span className="text-emerald-400/90">
                                  Buy: {formatCurrency(Number(p.purchasePrice || 0), settings.currencySymbol)}
                                </span>
                              </div>
                            </div>

                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold shrink-0 transition ${
                                isAdded
                                  ? 'bg-blue-600/25 text-blue-200 border border-blue-500/40'
                                  : 'bg-blue-600 text-white shadow-sm'
                              }`}
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>{isAdded ? '+1' : 'Add'}</span>
                            </span>
                          </button>
                        );
                      })}

                      {purchaseSearchResults.length > purchaseSearchLimit && (
                        <button
                          type="button"
                          onClick={() => setPurchaseSearchLimit(prev => prev + PAGE_SIZE)}
                          className="w-full py-2.5 text-center text-xs font-semibold text-blue-400 hover:bg-slate-900 transition"
                        >
                          Show More ({purchaseSearchResults.length - purchaseSearchLimit} remaining)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Selected Purchase Products List */}
              {items.length === 0 ? (
                <div className="p-6 rounded-xl bg-slate-950/60 border border-dashed border-slate-800 text-center">
                  <Package className="w-7 h-7 mx-auto text-slate-600 mb-1.5" />
                  <p className="text-xs font-medium text-slate-400">No products added yet</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Search above and tap a product to add it to this purchase.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-slate-400 font-bold uppercase tracking-wider text-[11px]">
                      {isEditMode ? 'Purchase Items' : 'Selected Products'} ({items.length})
                    </span>
                  </div>

                  {items.map((item, idx) => {
                    const matchedProduct = visibleProducts.find(p => p.id === item.productId);
                    const qtyVal = parseFloat(item.quantity as string) || 0;
                    const costVal = parseFloat(item.unitCost as string) || 0;
                    const lineTotal = qtyVal * costVal;
                    const displayName = matchedProduct?.name || item.productName || 'Unknown Product';
                    const displaySku = matchedProduct?.sku || item.sku;

                    return (
                      <div
                        key={item.rowId || `${item.productId || 'row'}-${idx}`}
                        className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono">
                                #{idx + 1}
                              </span>
                              <span className="text-xs sm:text-sm font-semibold text-white truncate">
                                {displayName}
                              </span>
                              {matchedProduct?.variation && (
                                <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-300 text-[10px]">
                                  {matchedProduct.variation}
                                </span>
                              )}
                            </div>
                            {(matchedProduct || displaySku) && (
                              <div className="flex items-center flex-wrap gap-x-2.5 gap-y-0.5 mt-1 text-[10px] text-slate-400 font-mono">
                                {displaySku && <span>{displaySku}</span>}
                                {matchedProduct && (
                                  <>
                                    <span className="text-blue-400">
                                      Shop: {(matchedProduct.currentStock ?? 0).toLocaleString()}{' '}
                                      {matchedProduct.unit}
                                    </span>
                                    {(matchedProduct.storeStock ?? 0) > 0 && (
                                      <span className="text-violet-400">
                                        Store: {(matchedProduct.storeStock ?? 0).toLocaleString()}{' '}
                                        {matchedProduct.unit}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>

                          {!isSubmittedEdit && (
                            <button
                              type="button"
                              disabled={isSavingPurchase}
                              onClick={() => removeItemRow(idx)}
                              className="shrink-0 p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition disabled:opacity-50"
                              title="Remove product"
                              aria-label="Remove product"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        {(() => {
                          const sellVal = parseFloat(String(item.sellingPrice ?? '')) || 0;
                          const originalSell = matchedProduct?.sellingPrice ?? 0;
                          const sellChanged =
                            String(item.sellingPrice ?? '').trim() !== '' &&
                            Math.abs(sellVal - originalSell) > 0.001;
                          const isBelowCost =
                            String(item.sellingPrice ?? '').trim() !== '' &&
                            costVal > 0 &&
                            sellVal < costVal;
                          const unitMargin = sellVal - costVal;

                          return (
                            <>
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 items-end pt-1.5 border-t border-slate-900">
                                <div>
                                  <label className="block text-slate-400 text-[10px] mb-1">
                                    Quantity{matchedProduct?.unit ? ` (${matchedProduct.unit})` : ''}
                                  </label>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    min="0"
                                    step="any"
                                    value={item.quantity}
                                    onChange={e => updateItemRow(idx, 'quantity', e.target.value)}
                                    onFocus={e => e.target.select()}
                                    onWheel={e => e.currentTarget.blur()}
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') e.preventDefault();
                                    }}
                                    placeholder="0"
                                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono text-xs text-center focus:outline-none focus:ring-1 focus:ring-blue-500"
                                  />
                                </div>

                                <div>
                                  <label className="block text-slate-400 text-[10px] mb-1">
                                    Buy Price ({settings.currencySymbol})
                                  </label>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    step="0.01"
                                    min="0"
                                    value={item.unitCost}
                                    onChange={e => updateItemRow(idx, 'unitCost', e.target.value)}
                                    onFocus={e => e.target.select()}
                                    onWheel={e => e.currentTarget.blur()}
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') e.preventDefault();
                                    }}
                                    placeholder="0"
                                    className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                                  />
                                </div>

                                <div>
                                  <label className="flex items-center justify-between text-slate-400 text-[10px] mb-1">
                                    <span>Sell Price ({settings.currencySymbol})</span>
                                    {sellChanged && (
                                      <span className="text-[9px] font-bold text-amber-300 bg-amber-500/15 px-1 rounded">
                                        New
                                      </span>
                                    )}
                                  </label>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    step="0.01"
                                    min="0"
                                    value={item.sellingPrice}
                                    onChange={e =>
                                      updateItemRow(idx, 'sellingPrice', e.target.value)
                                    }
                                    onFocus={e => e.target.select()}
                                    onWheel={e => e.currentTarget.blur()}
                                    onKeyDown={e => {
                                      if (e.key === 'Enter') e.preventDefault();
                                    }}
                                    placeholder="0"
                                    className={`w-full bg-slate-900 border rounded-lg px-2.5 py-2 text-white font-mono text-xs focus:outline-none focus:ring-1 ${
                                      isBelowCost
                                        ? 'border-rose-500/60 focus:ring-rose-500'
                                        : sellChanged
                                          ? 'border-amber-500/60 focus:ring-amber-500'
                                          : 'border-slate-800 focus:ring-blue-500'
                                    }`}
                                  />
                                </div>

                                <div className="text-right pb-1.5">
                                  <label className="block text-slate-500 text-[10px] mb-1">
                                    Subtotal
                                  </label>
                                  <div className="font-mono font-bold text-emerald-400 text-xs sm:text-sm truncate">
                                    {formatCurrency(lineTotal, settings.currencySymbol)}
                                  </div>
                                </div>
                              </div>

                              {(sellChanged || isBelowCost || (costVal > 0 && sellVal > 0)) && (
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] pt-0.5">
                                  <span
                                    className={
                                      isBelowCost
                                        ? 'text-rose-400 font-semibold'
                                        : 'text-slate-400'
                                    }
                                  >
                                    {isBelowCost
                                      ? `Warning: Selling price is below buy cost (${formatCurrency(unitMargin, settings.currencySymbol)}/unit)`
                                      : costVal > 0 && sellVal > 0
                                        ? `Profit/unit: ${formatCurrency(unitMargin, settings.currencySymbol)}`
                                        : ''}
                                  </span>
                                  {sellChanged && (
                                    <span className="text-amber-300/90 font-medium">
                                      Updates product price:{' '}
                                      {formatCurrency(originalSell, settings.currencySymbol)} →{' '}
                                      {formatCurrency(sellVal, settings.currencySymbol)}
                                    </span>
                                  )}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2">
              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">Payment Status</label>
                <select
                  value={paymentStatus}
                  onChange={e => setPaymentStatus(e.target.value as any)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  <option value="PAID">Paid in Full</option>
                  <option value="PARTIAL">Partially Paid</option>
                  <option value="UNPAID">Pending / On Credit</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1.5">Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="e.g. Delivered by freight truck"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            </div>

            {(paymentStatus === 'UNPAID' || paymentStatus === 'PARTIAL') && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <ArrowUpRight className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-bold text-amber-200">
                        Auto-Sync to Debt Management (Wanaotudai)
                      </div>
                      <p className="text-[11px] text-amber-100/80 mt-0.5">
                        Saving this purchase as{' '}
                        <strong>
                          {paymentStatus === 'UNPAID' ? 'Pending / On Credit' : 'Partially Paid'}
                        </strong>{' '}
                        automatically adds <strong>{supplierName.trim() || 'the supplier'}</strong>{' '}
                        to Debt Management → Wanaotudai. Once paid there or from Supplier List, this
                        purchase automatically becomes <strong>Paid in Full</strong>.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-amber-200 mb-1">
                      Due Date / Day to Pay (Optional)
                    </label>
                    <input
                      type="date"
                      value={creditDueDate}
                      onChange={e => setCreditDueDate(e.target.value)}
                      className="w-full bg-slate-950 border border-amber-500/30 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:ring-1 focus:ring-amber-400"
                    />
                  </div>

                  {paymentStatus === 'PARTIAL' && !isSubmittedEdit && (
                    <div>
                      <label className="block text-[11px] font-semibold text-amber-200 mb-1">
                        Amount Paid Upfront ({settings.currencySymbol})
                      </label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        max={calculatedTotal > 0 ? calculatedTotal : undefined}
                        value={initialPaidAmount}
                        onChange={e => setInitialPaidAmount(e.target.value)}
                        placeholder="0"
                        className="w-full bg-slate-950 border border-amber-500/30 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:ring-1 focus:ring-amber-400"
                      />
                      {calculatedTotal > 0 && (
                        <span className="block text-[10px] text-amber-200/80 mt-1 font-mono">
                          Credit added to Wanaotudai:{' '}
                          {formatCurrency(
                            Math.max(
                              0,
                              calculatedTotal - (parseFloat(initialPaidAmount || '0') || 0)
                            ),
                            settings.currencySymbol
                          )}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Footer Total & Actions */}
            <div className="pt-4 border-t border-slate-800 space-y-3.5">
              <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-950 border border-slate-800">
                <div>
                  <span className="text-slate-400 font-medium block">Total Purchase Cost</span>
                  <span className="text-[10px] text-slate-500">
                    {items.reduce((s, i) => s + (parseFloat(i.quantity as string) || 0), 0)} total
                    units across {items.length} item(s)
                  </span>
                </div>
                <span className="text-lg sm:text-xl font-bold font-mono text-white">
                  {formatCurrency(calculatedTotal, settings.currencySymbol)}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  disabled={isSavingPurchase}
                  onClick={handleCancelForm}
                  className="sm:w-36 px-4 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition disabled:opacity-50"
                >
                  Cancel
                </button>

                {!isSubmittedEdit && (
                  <button
                    type="button"
                    disabled={isSavingPurchase}
                    onClick={handleSaveDraft}
                    className="sm:w-52 px-4 py-3 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 active:bg-amber-600/40 border border-amber-500/40 text-amber-300 font-bold transition flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{editingDraftId ? 'Update Local Draft' : 'Save Draft (Local)'}</span>
                  </button>
                )}

                <button
                  type="submit"
                  disabled={isSavingPurchase}
                  className="flex-1 px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-bold shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSavingPurchase ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>
                        {isSubmittedEdit ? 'Saving Changes...' : 'Submitting to Database...'}
                      </span>
                    </>
                  ) : (
                    <>
                      {isSubmittedEdit ? (
                        <Check className="w-4 h-4" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      <span>
                        {isSubmittedEdit
                          ? 'Save Purchase Details'
                          : editingDraftId
                            ? 'Submit Draft to Database'
                            : 'Submit Purchase to Database'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>
        </div>

        {/* Inline Create Product Modal (auto-attaches to purchase list) */}
        {isCreateProductOpen && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4 overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-lg w-full p-4 sm:p-6 shadow-2xl max-h-[92vh] overflow-y-auto my-auto">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
                <div className="flex items-center gap-2 text-emerald-400 min-w-0">
                  <PackagePlus className="w-5 h-5 shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-bold text-white truncate">
                      Create New Product
                    </h3>
                    <p className="text-[11px] text-slate-400 truncate">
                      Saves to {createProdPrimaryLocation.label} &amp; attaches directly to this purchase
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeCreateProductModal}
                  className="text-slate-400 hover:text-white p-1 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {createProdError && (
                <div className="mb-3.5 p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium">
                  {createProdError}
                </div>
              )}

              <form onSubmit={handleCreateProductAndAttach} className="space-y-3.5 text-xs">
                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Product Name *
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={newProdName}
                    onChange={e => setNewProdName(e.target.value)}
                    placeholder="e.g. Samsung Galaxy A15 128GB"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-semibold mb-1">
                      Category (Optional)
                    </label>
                    <select
                      value={newProdCategoryId}
                      onChange={e => setNewProdCategoryId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    >
                      <option value="">Select category (Optional)...</option>
                      {purchaseShopCategories.map(c => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-semibold mb-1">
                      Unit of Measure *
                    </label>
                    <select
                      value={newProdUnit}
                      onChange={e => setNewProdUnit(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    >
                      <option value="pcs">Pieces (pcs)</option>
                      <option value="meter">Meter (m)</option>
                      <option value="pack">Pack</option>
                      <option value="box">Box</option>
                      <option value="kg">Kilogram (kg)</option>
                      <option value="pair">Pair</option>
                      <option value="roll">Roll</option>
                      <option value="liter">Liter</option>
                      <option value="set">Set</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-semibold mb-1">
                      Buy Price / Cost ({settings.currencySymbol})
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      value={newProdBuyPrice}
                      onChange={e => setNewProdBuyPrice(e.target.value)}
                      onWheel={e => e.currentTarget.blur()}
                      placeholder="0"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-semibold mb-1">
                      Selling Price ({settings.currencySymbol}) *
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      required
                      value={newProdSellPrice}
                      onChange={e => setNewProdSellPrice(e.target.value)}
                      onWheel={e => e.currentTarget.blur()}
                      placeholder="0"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-400 font-medium mb-1">
                      Variation (Optional)
                    </label>
                    <input
                      type="text"
                      value={newProdVariation}
                      onChange={e => setNewProdVariation(e.target.value)}
                      placeholder="e.g. 500ml, Red"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 font-medium mb-1">
                      SKU (Auto if blank)
                    </label>
                    <input
                      type="text"
                      value={newProdSku}
                      onChange={e => setNewProdSku(e.target.value)}
                      placeholder="Auto-generated"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-400 font-medium mb-1">
                      Min Stock Alert
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      min="0"
                      value={newProdMinStock}
                      onChange={e => setNewProdMinStock(e.target.value)}
                      onWheel={e => e.currentTarget.blur()}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                {/* Location Assignment (Primary from Purchase + Optional Second Location at 0 Qty) */}
                <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-semibold text-slate-300">
                      Product Locations
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-blue-300 text-[10px] font-bold">
                      Initial Qty: 0
                    </span>
                  </div>

                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-[11px]">
                    {createProdPrimaryLocation.type === 'STORE' ? (
                      <Warehouse className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    ) : (
                      <Store className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <span className="text-slate-400">Primary (Business Location): </span>
                      <span
                        className={`font-semibold ${
                          !createProdPrimaryLocation.key ? 'text-amber-400' : 'text-white'
                        }`}
                      >
                        {createProdPrimaryLocation.label}
                      </span>
                    </div>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-semibold mb-1">
                      Second Location (Optional — Same Shop Only)
                    </label>
                    {createProdSecondLocationOptions.length > 0 ? (
                      <select
                        value={effectiveSecondLocationKey}
                        onChange={e => setNewProdSecondLocationKey(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                      >
                        <option value="">None — Single Location Only (Default)</option>
                        {createProdSecondLocationOptions.map(opt => (
                          <option key={opt.key} value={opt.key}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="px-3 py-2 rounded-xl bg-slate-900/70 border border-slate-800 text-[11px] text-slate-400">
                        No other active stores under this shop yet. Create a store under this shop
                        to assign a second location.
                      </div>
                    )}
                  </div>

                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    {effectiveSecondLocationKey && selectedSecondLocationLabel ? (
                      <>
                        Multi-location rule: Only products with{' '}
                        <strong className="text-white">0 quantity</strong> qualify for multiple
                        locations within the same shop. This product will be visible in both{' '}
                        <strong className="text-emerald-300">
                          {createProdPrimaryLocation.label}
                        </strong>{' '}
                        and{' '}
                        <strong className="text-blue-300">{selectedSecondLocationLabel}</strong>{' '}
                        starting at <strong className="text-white">0</strong> qty (and{' '}
                        <strong className="text-blue-300">{selectedSecondLocationLabel}</strong>{' '}
                        stays at <strong className="text-white">0</strong> when this purchase is
                        saved).
                      </>
                    ) : (
                      <>
                        Initial stock starts at <strong className="text-white">0</strong> in{' '}
                        <strong className="text-white">{createProdPrimaryLocation.label}</strong> so
                        saving this purchase adds the exact purchased quantity without
                        double-counting.
                      </>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={closeCreateProductModal}
                    disabled={isCreatingProduct}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isCreatingProduct}
                    className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-bold shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {isCreatingProduct ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Creating...</span>
                      </>
                    ) : (
                      <>
                        <PackagePlus className="w-4 h-4" />
                        <span>Create &amp; Attach to Purchase</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Add / Edit Supplier Modal */}
        {isAddSupplierOpen && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4 overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl my-auto">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
                <div className="flex items-center gap-2 text-emerald-400 min-w-0">
                  <UserPlus className="w-5 h-5 shrink-0" />
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-bold text-white truncate">
                      {editingSupplierTarget ? 'Edit Supplier' : 'Add New Supplier'}
                    </h3>
                    <p className="text-[11px] text-slate-400 truncate">
                      {editingSupplierTarget
                        ? 'Update vendor details in your supplier directory'
                        : 'Saves supplier for future purchases & selects them now'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddSupplierOpen(false);
                    setEditingSupplierTarget(null);
                  }}
                  className="text-slate-400 hover:text-white p-1 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {newSupplierError && (
                <div className="mb-3.5 p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium">
                  {newSupplierError}
                </div>
              )}

              <form onSubmit={handleSaveNewSupplier} className="space-y-3.5 text-xs">
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/90 border border-slate-800">
                  <div className="flex items-center gap-2 min-w-0">
                    <Store className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="text-slate-400 shrink-0">Shop:</span>
                    <span className="font-semibold text-white truncate">
                      {shopNameById[newSupplierShopId || purchaseShopId] ||
                        availableShops[0]?.name ||
                        'Selected Shop'}
                    </span>
                  </div>
                  <span className="text-[10px] font-medium text-emerald-400/90 shrink-0">
                    Private to shop
                  </span>
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Supplier Name *
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={newSupplierName}
                    onChange={e => setNewSupplierName(e.target.value)}
                    placeholder="e.g. Kariakoo Wholesale Ltd"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Supplier Number / Phone (Optional)
                  </label>
                  <div className="relative">
                    <Phone className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="tel"
                      inputMode="tel"
                      value={newSupplierPhone}
                      onChange={e => setNewSupplierPhone(e.target.value)}
                      placeholder="e.g. +255 712 345 678"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Location / Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={newSupplierNotes}
                    onChange={e => setNewSupplierNotes(e.target.value)}
                    placeholder="e.g. Kariakoo Street, Electronics Wholesaler"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <div className="flex items-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddSupplierOpen(false);
                      setEditingSupplierTarget(null);
                    }}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-bold shadow-lg transition flex items-center justify-center gap-2"
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>
                      {editingSupplierTarget ? 'Save Changes' : 'Save & Select Supplier'}
                    </span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────
  // VIEW 2: PURCHASE RETURN LIST
  // ─────────────────────────────────────────────────────────────
  if (purchasesSubTab === 'returns') {
    return (
      <div
        id="admin-purchase-returns-view"
        className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-6"
      >
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
          <div>
            <div className="flex items-center gap-2">
              <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/25">
                <RotateCcw className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
                  Purchase Return List
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Complete audit trail of returned supplier items, stock deductions, and value
                  adjustments
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPurchasesSubTab('list')}
            className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 font-semibold text-xs transition"
          >
            <ClipboardList className="w-4 h-4 text-orange-400" />
            <span>Purchase List</span>
          </button>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>Total Returns</span>
              <RotateCcw className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-xl font-bold font-mono text-white mt-1">
              {returnMetrics.totalReturns}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>Units Returned</span>
              <Package className="w-4 h-4 text-orange-400" />
            </div>
            <div className="text-xl font-bold font-mono text-amber-300 mt-1">
              {returnMetrics.totalUnits}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>Total Deducted Value</span>
              <PurchaseIcon className="w-4 h-4 text-rose-400" />
            </div>
            <div className="text-xl font-bold font-mono text-rose-400 mt-1">
              {formatCurrency(returnMetrics.totalValue, settings.currencySymbol)}
            </div>
          </div>
        </div>

        {/* Toolbar: Search + Period Filter */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 mb-4 space-y-2.5 text-xs">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={returnSearchQuery}
                onChange={e => setReturnSearchQuery(e.target.value)}
                placeholder="Search return #, PO #, supplier, product, reason..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
            </div>

            <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 shrink-0">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'TODAY', label: 'Today' },
                  { id: 'WEEK', label: 'Week' },
                  { id: 'MONTH', label: 'Month' },
                ] as const
              ).map(p => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setReturnPeriod(p.id)}
                  className={`px-3 py-1.5 rounded-md text-[11px] font-semibold transition ${
                    returnPeriod === p.id
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Returns List Container */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          {purchaseReturns.length === 0 ? (
            <div className="py-14 text-center text-slate-500 px-4">
              <RotateCcw className="w-9 h-9 mx-auto mb-2.5 opacity-35 text-amber-400" />
              <p className="text-sm font-semibold text-slate-300">No purchase returns recorded</p>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                Use the Return button on any purchase in Purchase List to return items to a
                supplier and automatically adjust stock and purchase totals.
              </p>
            </div>
          ) : (
            <>
              {/* Mobile Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-800/80">
                {visibleReturns.map(ret => (
                  <div key={ret.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] font-bold text-amber-300 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded">
                            {ret.returnNumber}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            PO: {ret.purchaseNumber}
                          </span>
                        </div>
                        <h4 className="font-bold text-xs text-white truncate mt-1">
                          {ret.supplierName}
                        </h4>
                        <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Calendar className="w-3 h-3" />
                            {formatDateTime(ret.createdAt)}
                          </span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono font-bold text-rose-400 text-sm">
                          -{formatCurrency(ret.totalReturnAmount, settings.currencySymbol)}
                        </div>
                        <span className="text-[10px] font-bold text-amber-300">
                          -{ret.totalReturnQty} unit{ret.totalReturnQty === 1 ? '' : 's'}
                        </span>
                      </div>
                    </div>

                    <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className="font-semibold uppercase tracking-wider">
                          Returned Items
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded font-semibold ${
                            ret.storeId
                              ? 'bg-indigo-500/15 text-indigo-300'
                              : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {ret.storeId ? `Store: ${ret.storeName || 'Warehouse'}` : 'Shop Floor'}
                        </span>
                      </div>
                      {(ret.items || []).map(item => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 text-[11px] pt-1 border-t border-slate-800/60"
                        >
                          <div className="min-w-0">
                            <div className="text-slate-200 font-medium truncate">
                              {item.productName}
                            </div>
                            <div className="text-[10px] text-slate-400 font-mono">
                              Purchased {item.originalQty} → Returned{' '}
                              <span className="text-amber-300 font-bold">{item.returnQty}</span> ·{' '}
                              <span className="text-emerald-400">{item.remainingQty} left</span>
                            </div>
                          </div>
                          <div className="font-mono font-bold text-rose-300 shrink-0">
                            -{formatCurrency(item.returnTotal, settings.currencySymbol)}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-start justify-between gap-2 text-[11px] bg-amber-500/5 border border-amber-500/20 rounded-lg px-2.5 py-2">
                      <div className="text-slate-300">
                        <span className="text-amber-400 font-semibold">Reason: </span>
                        {ret.reason}
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 pt-0.5">
                      <span className="inline-flex items-center gap-1">
                        <UserIcon className="w-3 h-3 text-slate-500" />
                        Processed by <strong className="text-slate-300">{ret.returnedByName}</strong>
                      </span>
                      {ret.shopName && <span>{ret.shopName}</span>}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                      <th className="py-3 px-4 font-semibold">Return # &amp; Date</th>
                      <th className="py-3 px-4 font-semibold">Supplier &amp; PO #</th>
                      <th className="py-3 px-4 font-semibold">Returned Products</th>
                      <th className="py-3 px-4 font-semibold">Reason</th>
                      <th className="py-3 px-4 font-semibold">Processed By</th>
                      <th className="py-3 px-4 text-right font-semibold">Deducted Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {visibleReturns.map(ret => (
                      <tr key={ret.id} className="hover:bg-slate-800/30 transition align-top">
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span className="font-mono text-[11px] font-bold text-amber-300 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded inline-block">
                            {ret.returnNumber}
                          </span>
                          <div className="text-[10px] font-mono text-slate-400 mt-1">
                            {formatDateTime(ret.createdAt)}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-white">{ret.supplierName}</div>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                            PO: {ret.purchaseNumber}
                          </div>
                          <span
                            className={`inline-block mt-1 text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                              ret.storeId
                                ? 'bg-indigo-500/15 text-indigo-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                            }`}
                          >
                            {ret.storeId ? `Store: ${ret.storeName || 'Warehouse'}` : 'Shop Floor'}
                          </span>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="space-y-1.5 max-w-sm">
                            {(ret.items || []).map(item => (
                              <div
                                key={item.id}
                                className="flex items-center justify-between gap-3 bg-slate-950/70 border border-slate-800/80 rounded-lg px-2.5 py-1.5"
                              >
                                <div className="min-w-0">
                                  <div className="text-slate-200 font-semibold truncate">
                                    {item.productName}
                                  </div>
                                  <div className="text-[10px] font-mono text-slate-400">
                                    Qty: {item.originalQty} →{' '}
                                    <span className="text-amber-300 font-bold">
                                      -{item.returnQty} returned
                                    </span>{' '}
                                    ({item.remainingQty} left) @{' '}
                                    {formatCurrency(item.unitCost, settings.currencySymbol)}
                                  </div>
                                </div>
                                <div className="font-mono text-[11px] font-bold text-rose-300 shrink-0">
                                  -{formatCurrency(item.returnTotal, settings.currencySymbol)}
                                </div>
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 max-w-xs">
                          <p className="text-slate-300 text-xs leading-relaxed">{ret.reason}</p>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="text-slate-200 font-medium">{ret.returnedByName}</div>
                          {ret.shopName && (
                            <div className="text-[10px] text-slate-500 mt-0.5">{ret.shopName}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="font-mono font-bold text-rose-400 text-sm">
                            -{formatCurrency(ret.totalReturnAmount, settings.currencySymbol)}
                          </div>
                          <div className="text-[10px] font-semibold text-amber-300 mt-0.5">
                            -{ret.totalReturnQty} unit{ret.totalReturnQty === 1 ? '' : 's'}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {purchaseReturns.length > PAGE_SIZE && (
                <div className="p-3 bg-slate-950/40 border-t border-slate-800/80 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    Showing {Math.min(visibleReturnsCount, purchaseReturns.length)} of{' '}
                    {purchaseReturns.length} returns
                  </span>
                  <div className="flex items-center gap-2">
                    {visibleReturnsCount > PAGE_SIZE && (
                      <button
                        type="button"
                        onClick={() => setVisibleReturnsCount(PAGE_SIZE)}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold"
                      >
                        Show Less
                      </button>
                    )}
                    {hasMoreReturns && (
                      <button
                        type="button"
                        onClick={() => setVisibleReturnsCount(prev => prev + PAGE_SIZE)}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold"
                      >
                        See More
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────
  // VIEW 3: SUPPLIER LIST
  // ─────────────────────────────────────────────────────────────
  if (purchasesSubTab === 'suppliers') {
    const totalSuppliersCount = shopFilteredSuppliers.length;
    const totalSupplierVolume = shopFilteredSuppliers.reduce((sum, s) => sum + s.totalSpent, 0);
    const totalOwedToSuppliers = shopFilteredSuppliers.reduce(
      (sum, s) => sum + s.creditRemaining,
      0
    );
    const totalPaidToSuppliers = Math.max(0, totalSupplierVolume - totalOwedToSuppliers);
    const suppliersWithDebtCount = shopFilteredSuppliers.filter(s => s.creditRemaining > 0).length;

    return (
      <div
        id="admin-suppliers-view"
        className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-6"
      >
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-sky-500/15 border border-sky-500/25 shrink-0">
              <Truck className="w-5 h-5 text-sky-400" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
                Supplier List
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {platformAdmin
                  ? 'Manage suppliers, track paying progress, and pay Wanaotudai balances across shops'
                  : 'Manage vendors, track paying progress, and pay supplier credit balances directly'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setPurchasesSubTab('list')}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 font-semibold text-xs transition"
            >
              <ClipboardList className="w-4 h-4 text-orange-400" />
              <span>Purchase List</span>
            </button>

            <button
              type="button"
              id="add-supplier-page-btn"
              onClick={() => openAddSupplierModal('')}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-semibold text-xs shadow-lg transition"
            >
              <UserPlus className="w-4 h-4" />
              <span>Add Supplier</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>Total Suppliers</span>
              <Truck className="w-4 h-4 text-sky-400" />
            </div>
            <div className="text-xl font-bold font-mono text-white mt-1">
              {totalSuppliersCount}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>Total Purchased</span>
              <PurchaseIcon className="w-4 h-4 text-orange-400" />
            </div>
            <div className="text-xl font-bold font-mono text-orange-300 mt-1">
              {formatCurrency(totalSupplierVolume, settings.currencySymbol)}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>Paid to Suppliers</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-xl font-bold font-mono text-emerald-300 mt-1">
              {formatCurrency(totalPaidToSuppliers, settings.currencySymbol)}
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
              <span>Balance Owed (Wanatudai)</span>
              <Wallet className="w-4 h-4 text-amber-400" />
            </div>
            <div
              className={`text-xl font-bold font-mono mt-1 ${
                totalOwedToSuppliers > 0 ? 'text-amber-300' : 'text-emerald-300'
              }`}
            >
              {formatCurrency(totalOwedToSuppliers, settings.currencySymbol)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              {suppliersWithDebtCount > 0
                ? `${suppliersWithDebtCount} supplier(s) on credit`
                : 'All suppliers settled'}
            </div>
          </div>
        </div>

        {/* Search Bar + Shop Filter (when multi-shop) */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="supplier-list-search-input"
              type="text"
              value={supplierListSearch}
              onChange={e => setSupplierListSearch(e.target.value)}
              placeholder="Search supplier by name, phone number, shop, or notes..."
              className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
            />
            {supplierListSearch && (
              <button
                type="button"
                onClick={() => setSupplierListSearch('')}
                aria-label="Clear supplier search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {(platformAdmin || availableShops.length > 1) && (
            <select
              id="supplier-list-shop-filter"
              value={supplierListShopFilter}
              onChange={e => setSupplierListShopFilter(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-sky-500 shrink-0"
            >
              <option value="ALL">All Accessible Shops</option>
              {availableShops.map(sh => (
                <option key={sh.id} value={sh.id}>
                  {sh.name}
                </option>
              ))}
            </select>
          )}
          <div className="text-[11px] text-slate-400 font-medium px-1 shrink-0">
            Showing <span className="text-white font-semibold">{filteredSupplierList.length}</span>{' '}
            of <span className="text-white font-semibold">{totalSuppliersCount}</span> suppliers
          </div>
        </div>

        {/* Suppliers List Container */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          {filteredSupplierList.length === 0 ? (
            <div className="py-14 text-center text-slate-500 px-4">
              <Truck className="w-9 h-9 mx-auto mb-2.5 opacity-35 text-sky-400" />
              <p className="text-sm font-semibold text-slate-300">
                {supplierListSearch.trim()
                  ? `No suppliers match "${supplierListSearch.trim()}"`
                  : 'No suppliers recorded yet'}
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                {supplierListSearch.trim()
                  ? 'Try a different vendor name or phone number, or add a new supplier.'
                  : 'Add your suppliers here or when creating a purchase to keep vendor contacts organized.'}
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                {supplierListSearch.trim() && (
                  <button
                    type="button"
                    onClick={() => setSupplierListSearch('')}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
                  >
                    Clear Search
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openAddSupplierModal(supplierListSearch.trim())}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Add Supplier</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Mobile Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-800/80">
                {filteredSupplierList.map(sup => {
                  const hasDebt = sup.creditRemaining > 0;
                  const isSettled = !hasDebt && sup.creditTotal > 0;
                  const openItems = sup.payables.filter(p => p.remainingAmount > 0);
                  return (
                    <div key={sup.id} className="p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/25 text-sky-300 font-bold text-xs flex items-center justify-center shrink-0 uppercase">
                            {sup.name.charAt(0)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h4 className="font-bold text-xs text-white truncate">{sup.name}</h4>
                              <span className="px-1.5 py-0.5 rounded bg-blue-950/80 border border-blue-800/50 text-blue-300 text-[10px] font-semibold">
                                🏪 {sup.shopName}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 font-mono mt-0.5">
                              <Phone className="w-3 h-3 text-slate-500 shrink-0" />
                              <span className="truncate">{sup.phone || 'No phone number'}</span>
                            </div>
                            {sup.notes && (
                              <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">
                                {sup.notes}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditSupplierModal(sup)}
                            title="Edit supplier"
                            className="p-2 rounded-lg bg-slate-800 hover:bg-blue-600/25 border border-slate-700 hover:border-blue-500/40 text-slate-300 hover:text-blue-300 transition"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setSupplierToDelete(sup)}
                            title="Delete supplier"
                            className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600/25 border border-slate-700 hover:border-rose-500/40 text-slate-300 hover:text-rose-300 transition"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 bg-slate-950/70 border border-slate-800/80 rounded-xl p-2.5 text-[11px]">
                        <div>
                          <span className="text-slate-500 block text-[10px]">Orders</span>
                          <span className="text-slate-200 font-mono font-semibold">
                            {sup.purchaseCount} purchase{sup.purchaseCount === 1 ? '' : 's'}
                          </span>
                          {sup.lastPurchaseDate && (
                            <span className="block text-[10px] text-slate-500 mt-0.5">
                              Last: {formatReadableYMD(sup.lastPurchaseDate)}
                            </span>
                          )}
                        </div>
                        <div className="text-right">
                          <span className="text-slate-500 block text-[10px]">Total Purchased</span>
                          <span className="text-orange-300 font-mono font-bold">
                            {formatCurrency(sup.totalSpent, settings.currencySymbol)}
                          </span>
                        </div>
                      </div>

                      {/* Paying Progress Card */}
                      <div className="bg-slate-950/80 border border-slate-800/80 rounded-xl p-2.5 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-400 font-semibold">
                            Paying Progress
                            {openItems.length === 1 && openItems[0].purchaseNumber
                              ? ` · ${openItems[0].purchaseNumber}`
                              : ''}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {hasDebt ? (
                              sup.overdueDebtCount > 0 ? (
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/35 text-rose-300 text-[9px] font-bold">
                                  Overdue
                                </span>
                              ) : sup.creditPaid > 0 ? (
                                <span className="px-1.5 py-0.5 rounded bg-blue-500/20 border border-blue-500/35 text-blue-300 text-[9px] font-bold">
                                  Paying
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/35 text-amber-300 text-[9px] font-bold">
                                  On Credit ({sup.openDebtCount})
                                </span>
                              )
                            ) : isSettled ? (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 text-[9px] font-bold inline-flex items-center gap-0.5">
                                <CheckCircle2 className="w-2.5 h-2.5" /> Paid in Full
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-500">
                                {sup.purchaseCount > 0 ? 'Paid Cash (No credit)' : 'No balance yet'}
                              </span>
                            )}
                            {sup.totalObligation > 0 && (
                              <span className="font-mono font-bold text-slate-200">
                                {sup.progressPct}%
                              </span>
                            )}
                          </div>
                        </div>

                        {sup.totalObligation > 0 && (
                          <>
                            <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${
                                  !hasDebt
                                    ? 'bg-emerald-500'
                                    : sup.overdueDebtCount > 0
                                      ? 'bg-rose-500'
                                      : 'bg-amber-400'
                                }`}
                                style={{
                                  width: `${Math.min(100, Math.max(0, sup.progressPct))}%`,
                                }}
                              />
                            </div>
                            <div className="flex items-center justify-between text-[10px] font-mono">
                              <span className="text-emerald-400">
                                Paid: {formatCurrency(sup.totalPaid, settings.currencySymbol)} /{' '}
                                {formatCurrency(sup.totalObligation, settings.currencySymbol)}
                              </span>
                              <span className={hasDebt ? 'text-amber-300 font-bold' : 'text-slate-500'}>
                                Owed: {formatCurrency(sup.creditRemaining, settings.currencySymbol)}
                              </span>
                            </div>
                            {openItems.length > 1 && (
                              <div className="space-y-1 pt-1 border-t border-slate-800/70">
                                {openItems.map(po => {
                                  const poPct =
                                    po.totalAmount <= 0 || po.paidAmount <= 0
                                      ? 0
                                      : Math.min(99, Math.round((po.paidAmount / po.totalAmount) * 100));
                                  return (
                                    <button
                                      key={po.id}
                                      type="button"
                                      onClick={() => openPaySupplierModal(sup, po.id)}
                                      className="w-full flex items-center justify-between text-[10px] px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-left transition"
                                    >
                                      <span className="text-slate-300 font-mono truncate">
                                        {po.purchaseNumber || po.description}
                                      </span>
                                      <span className="text-amber-300 font-mono font-bold shrink-0">
                                        {poPct}% ({formatCurrency(po.paidAmount, settings.currencySymbol)}/
                                        {formatCurrency(po.totalAmount, settings.currencySymbol)})
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </>
                        )}

                        {hasDebt ? (
                          <button
                            type="button"
                            onClick={() => openPaySupplierModal(sup)}
                            className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow transition"
                          >
                            <DollarSign className="w-3.5 h-3.5" />
                            <span>
                              Pay Supplier ({formatCurrency(sup.creditRemaining, settings.currencySymbol)})
                            </span>
                          </button>
                        ) : (sup.creditTotal > 0 || sup.hasPaymentHistory) && (
                          <button
                            type="button"
                            onClick={() => openPaySupplierModal(sup)}
                            className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-[11px] flex items-center justify-center gap-1.5 transition"
                          >
                            <History className="w-3.5 h-3.5 text-sky-400" />
                            <span>View Payment History</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                      <th className="py-3 px-4 font-semibold">Supplier / Vendor</th>
                      <th className="py-3 px-4 font-semibold">Shop</th>
                      <th className="py-3 px-4 font-semibold">Phone Number</th>
                      <th className="py-3 px-4 font-semibold">Purchases</th>
                      <th className="py-3 px-4 text-right font-semibold">Total Purchased</th>
                      <th className="py-3 px-4 font-semibold min-w-[210px]">Paying Progress</th>
                      <th className="py-3 px-4 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredSupplierList.map(sup => {
                      const hasDebt = sup.creditRemaining > 0;
                      const isSettled = !hasDebt && sup.creditTotal > 0;
                      const openItems = sup.payables.filter(p => p.remainingAmount > 0);
                      return (
                        <tr key={sup.id} className="hover:bg-slate-800/30 transition">
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/25 text-sky-300 font-bold text-xs flex items-center justify-center shrink-0 uppercase">
                                {sup.name.charAt(0)}
                              </div>
                              <div className="min-w-0">
                                <div className="font-bold text-white">{sup.name}</div>
                                {sup.notes && (
                                  <div className="text-[11px] text-slate-400 truncate max-w-xs">
                                    {sup.notes}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-950/70 border border-blue-800/50 text-blue-300 text-[11px] font-semibold">
                              <Store className="w-3 h-3 shrink-0" />
                              <span>{sup.shopName}</span>
                            </span>
                          </td>
                          <td className="py-3.5 px-4 font-mono text-slate-300 whitespace-nowrap">
                            {sup.phone ? (
                              <span className="inline-flex items-center gap-1.5">
                                <Phone className="w-3.5 h-3.5 text-emerald-400" />
                                {sup.phone}
                              </span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className="font-mono font-semibold text-slate-200">
                              {sup.purchaseCount}
                            </span>{' '}
                            <span className="text-slate-400">
                              order{sup.purchaseCount === 1 ? '' : 's'}
                            </span>
                            {sup.lastPurchaseDate && (
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                Last: {formatReadableYMD(sup.lastPurchaseDate)}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono font-bold text-orange-300 whitespace-nowrap">
                            {formatCurrency(sup.totalSpent, settings.currencySymbol)}
                          </td>
                          <td className="py-3.5 px-4 min-w-[230px]">
                            {sup.totalObligation <= 0 ? (
                              <span className="text-[11px] text-slate-500">
                                {sup.purchaseCount > 0 ? 'Paid Cash (No credit)' : 'No balance yet'}
                              </span>
                            ) : (
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2 text-[10px]">
                                  {hasDebt ? (
                                    sup.overdueDebtCount > 0 ? (
                                      <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/35 text-rose-300 font-bold">
                                        Overdue
                                      </span>
                                    ) : sup.creditPaid > 0 ? (
                                      <span className="px-1.5 py-0.5 rounded bg-blue-500/20 border border-blue-500/35 text-blue-300 font-bold">
                                        Paying
                                      </span>
                                    ) : (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/35 text-amber-300 font-bold">
                                        On Credit ({sup.openDebtCount})
                                      </span>
                                    )
                                  ) : isSettled ? (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 font-bold inline-flex items-center gap-0.5">
                                      <CheckCircle2 className="w-2.5 h-2.5" /> Paid in Full
                                    </span>
                                  ) : null}
                                  <span className="font-mono font-bold text-slate-200">
                                    {sup.progressPct}%
                                  </span>
                                </div>
                                <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${
                                      !hasDebt
                                        ? 'bg-emerald-500'
                                        : sup.overdueDebtCount > 0
                                          ? 'bg-rose-500'
                                          : 'bg-amber-400'
                                    }`}
                                    style={{
                                      width: `${Math.min(100, Math.max(0, sup.progressPct))}%`,
                                    }}
                                  />
                                </div>
                                <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                                  <span className="text-emerald-400">
                                    Paid: {formatCurrency(sup.totalPaid, settings.currencySymbol)} /{' '}
                                    {formatCurrency(sup.totalObligation, settings.currencySymbol)}
                                  </span>
                                  <span
                                    className={
                                      hasDebt ? 'text-amber-300 font-bold' : 'text-slate-500'
                                    }
                                  >
                                    Owed: {formatCurrency(sup.creditRemaining, settings.currencySymbol)}
                                  </span>
                                </div>
                                {openItems.length > 1 && (
                                  <div className="space-y-0.5 pt-0.5">
                                    {openItems.slice(0, 3).map(po => {
                                      const poPct =
                                        po.totalAmount <= 0 || po.paidAmount <= 0
                                          ? 0
                                          : Math.min(99, Math.round((po.paidAmount / po.totalAmount) * 100));
                                      return (
                                        <button
                                          key={po.id}
                                          type="button"
                                          onClick={() => openPaySupplierModal(sup, po.id)}
                                          className="w-full flex items-center justify-between gap-2 text-[9px] text-slate-400 hover:text-white transition text-left"
                                        >
                                          <span className="font-mono truncate">
                                            {po.purchaseNumber || po.description}
                                          </span>
                                          <span className="font-mono text-amber-300 font-semibold shrink-0">
                                            {poPct}%
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {hasDebt ? (
                                <button
                                  type="button"
                                  onClick={() => openPaySupplierModal(sup)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-[11px] font-bold shadow transition"
                                >
                                  <DollarSign className="w-3.5 h-3.5" />
                                  <span>Pay</span>
                                </button>
                              ) : (sup.creditTotal > 0 || sup.hasPaymentHistory) && (
                                <button
                                  type="button"
                                  onClick={() => openPaySupplierModal(sup)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-300 text-[11px] font-semibold transition"
                                >
                                  <History className="w-3.5 h-3.5" />
                                  <span>History</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditSupplierModal(sup)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-blue-600/25 border border-slate-700 hover:border-blue-500/40 text-slate-200 hover:text-blue-300 text-[11px] font-semibold transition"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setSupplierToDelete(sup)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/25 border border-slate-700 hover:border-rose-500/40 text-slate-200 hover:text-rose-300 text-[11px] font-semibold transition"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Add / Edit Supplier Modal */}
        {isAddSupplierOpen && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4 overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl my-auto">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
                <div className="flex items-center gap-2 text-emerald-400 min-w-0">
                  {editingSupplierTarget ? (
                    <Pencil className="w-5 h-5 shrink-0 text-blue-400" />
                  ) : (
                    <UserPlus className="w-5 h-5 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-bold text-white truncate">
                      {editingSupplierTarget ? 'Edit Supplier' : 'Add New Supplier'}
                    </h3>
                    <p className="text-[11px] text-slate-400 truncate">
                      {editingSupplierTarget
                        ? 'Update vendor name, phone number, or notes'
                        : 'Save a new vendor to your Supplier List'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddSupplierOpen(false);
                    setEditingSupplierTarget(null);
                  }}
                  className="text-slate-400 hover:text-white p-1 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {newSupplierError && (
                <div className="mb-3.5 p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium">
                  {newSupplierError}
                </div>
              )}

              <form onSubmit={handleSaveNewSupplier} className="space-y-3.5 text-xs">
                {availableShops.length > 1 ? (
                  <div>
                    <label className="block text-slate-300 font-semibold mb-1">
                      Shop / Business Unit *
                    </label>
                    <select
                      value={newSupplierShopId}
                      onChange={e => setNewSupplierShopId(e.target.value)}
                      required
                      disabled={Boolean(editingSupplierTarget && !platformAdmin)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:opacity-60"
                    >
                      <option value="">Select shop...</option>
                      {availableShops.map(sh => (
                        <option key={sh.id} value={sh.id}>
                          {sh.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-[11px]">
                    <Store className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    <span className="text-slate-400">Shop:</span>
                    <span className="font-semibold text-white truncate">
                      {shopNameById[newSupplierShopId] || availableShops[0]?.name || 'Your Shop'}
                    </span>
                  </div>
                )}

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Supplier Name *
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={newSupplierName}
                    onChange={e => setNewSupplierName(e.target.value)}
                    placeholder="e.g. Kariakoo Wholesale Ltd"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Supplier Number / Phone (Optional)
                  </label>
                  <div className="relative">
                    <Phone className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="tel"
                      inputMode="tel"
                      value={newSupplierPhone}
                      onChange={e => setNewSupplierPhone(e.target.value)}
                      placeholder="e.g. +255 712 345 678"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 pr-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    Location / Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={newSupplierNotes}
                    onChange={e => setNewSupplierNotes(e.target.value)}
                    placeholder="e.g. Kariakoo Street, Electronics Wholesaler"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <div className="flex items-center gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddSupplierOpen(false);
                      setEditingSupplierTarget(null);
                    }}
                    className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className={`flex-1 px-4 py-2.5 rounded-xl text-white font-bold shadow-lg transition flex items-center justify-center gap-2 ${
                      editingSupplierTarget
                        ? 'bg-blue-600 hover:bg-blue-500 active:bg-blue-700'
                        : 'bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700'
                    }`}
                  >
                    {editingSupplierTarget ? (
                      <>
                        <Check className="w-4 h-4" />
                        <span>Save Changes</span>
                      </>
                    ) : (
                      <>
                        <UserPlus className="w-4 h-4" />
                        <span>Save Supplier</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Delete Supplier Confirmation Modal */}
        {supplierToDelete && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4">
            <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-sm w-full p-5 shadow-2xl">
              <div className="flex items-center gap-2.5 text-rose-400 mb-3">
                <div className="p-2 rounded-xl bg-rose-500/15 border border-rose-500/25">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-white">Delete Supplier</h3>
                  <p className="text-[11px] text-slate-400">Remove vendor from Supplier List</p>
                </div>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed mb-4">
                Are you sure you want to delete{' '}
                <strong className="text-white">{supplierToDelete.name}</strong>? Past purchase
                records remain preserved in Purchase List, while this supplier will be removed from
                your Supplier List and vendor selector.
              </p>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setSupplierToDelete(null)}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteSupplier}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-bold shadow-lg transition"
                >
                  Delete Supplier
                </button>
              </div>
            </div>
          </div>
        )}

        {renderPaySupplierModal()}
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────
  // VIEW 4: PURCHASE LIST (Default)
  // ─────────────────────────────────────────────────────────────
  return (
    <div
      id="admin-purchases-view"
      className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-6"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Purchase List
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Filter procurement orders by period, download PDF reports, edit, return, or void
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePrintPurchasesPdf}
            disabled={isPrintingPdf}
            className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600 border border-indigo-500/35 text-indigo-300 hover:text-white font-semibold text-xs transition disabled:opacity-60"
          >
            {isPrintingPdf ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Printer className="w-4 h-4" />
            )}
            <span>
              Print (
              {isGlobalSearchActive
                ? 'Search'
                : periodFilter === 'all'
                  ? 'All'
                  : periodFilter === 'day'
                    ? 'Day'
                    : periodFilter === 'week'
                      ? 'Week'
                      : periodFilter === 'month'
                        ? 'Month'
                        : 'Custom'}
              )
            </span>
          </button>

          <button
            type="button"
            onClick={handleDownloadPurchasesPdf}
            disabled={isDownloadingPdf}
            className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600/15 hover:bg-emerald-600 border border-emerald-500/30 text-emerald-300 hover:text-white font-semibold text-xs transition disabled:opacity-60"
          >
            {isDownloadingPdf ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            <span>
              Download PDF (
              {isGlobalSearchActive
                ? 'Search'
                : periodFilter === 'all'
                  ? 'All'
                  : periodFilter === 'day'
                    ? 'Day'
                    : periodFilter === 'week'
                      ? 'Week'
                      : periodFilter === 'month'
                        ? 'Month'
                        : 'Custom'}
              )
            </span>
          </button>

          <button
            type="button"
            onClick={() => setPurchasesSubTab('returns')}
            className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-amber-300 font-semibold text-xs transition"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Return List</span>
            {purchaseReturns.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                {purchaseReturns.length}
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={isRefreshingPurchases || syncStatus.state === 'SYNCING'}
            onClick={async () => {
              if (isRefreshingPurchases) return;
              setIsRefreshingPurchases(true);
              try {
                const ok = await pullLatestNow(true);
                addToast({
                  type: ok ? 'success' : 'error',
                  title: ok ? 'Purchases Refreshed' : 'Refresh Failed',
                  description: ok
                    ? 'Synced latest purchase orders and stock from database.'
                    : 'Could not reach the live database. Please try again.',
                });
              } finally {
                setIsRefreshingPurchases(false);
              }
            }}
            className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 font-semibold text-xs transition disabled:opacity-60"
            title="Refresh live purchase list from database"
          >
            <RefreshCw
              className={`w-4 h-4 text-sky-400 ${
                isRefreshingPurchases || syncStatus.state === 'SYNCING' ? 'animate-spin' : ''
              }`}
            />
            <span>Refresh</span>
          </button>

          {canRecordPurchase && (
            <button
              type="button"
              id="new-purchase-btn"
              onClick={openNewPurchasePage}
              className="flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-semibold text-xs shadow-lg transition"
            >
              <Plus className="w-4 h-4" />
              <span>Add Purchase</span>
            </button>
          )}
        </div>
      </div>

      {/* Submitted vs Local Drafts Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-900 border border-slate-800">
          <button
            type="button"
            onClick={() => setPurchaseListMode('submitted')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition ${
              purchaseListMode === 'submitted'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>Submitted Purchases</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                purchaseListMode === 'submitted'
                  ? 'bg-blue-500/40 text-white'
                  : 'bg-slate-800 text-slate-300'
              }`}
            >
              {purchases.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setPurchaseListMode('drafts')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition ${
              purchaseListMode === 'drafts'
                ? 'bg-amber-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Local Drafts</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                purchaseListMode === 'drafts'
                  ? 'bg-amber-500/40 text-white'
                  : scopedDrafts.length > 0
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-slate-800 text-slate-400'
              }`}
            >
              {scopedDrafts.length}
            </span>
          </button>
        </div>

        {purchaseListMode === 'drafts' && (
          <div className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/25 px-3 py-1.5 rounded-lg">
            Saved locally on this device only — edit products/quantities freely, then submit to database.
          </div>
        )}
      </div>

      {/* Period Filter + Search Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 sm:p-3.5 mb-4 space-y-3 text-xs">
        <div className="flex flex-col md:flex-row md:items-center gap-2.5">
          {/* Search Input */}
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={
                purchaseListMode === 'drafts'
                  ? 'Search draft #, supplier, phone, product, invoice #...'
                  : 'Search supplier, phone, PO #, product, invoice #, date...'
              }
              className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-slate-400 hover:text-white"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Period Pills: All | Day | Week | Month | Custom */}
          {purchaseListMode === 'submitted' && (
            <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 overflow-x-auto shrink-0">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'day', label: 'Day' },
                  { id: 'week', label: 'Week' },
                  { id: 'month', label: 'Month' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              ).map(p => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPeriodFilter(p.id)}
                  className={`px-3 py-1.5 rounded-md text-[11px] font-semibold whitespace-nowrap transition ${
                    periodFilter === p.id
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Single Day Calendar Selector */}
        {purchaseListMode === 'submitted' && periodFilter === 'day' && (
          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-800/80">
            <div className="flex items-center gap-2">
              <Calendar className="w-3.5 h-3.5 text-blue-400" />
              <label className="text-[11px] text-slate-400 font-medium">Selected Date</label>
              <input
                type="date"
                value={selectedDayDate}
                max={todayYMD}
                onChange={e => {
                  const val = e.target.value;
                  setSelectedDayDate(!val || val > todayYMD ? todayYMD : val);
                }}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            {selectedDayDate !== yesterdayYMD && (
              <button
                type="button"
                onClick={() => setSelectedDayDate(yesterdayYMD)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold transition"
              >
                Yesterday
              </button>
            )}
            {selectedDayDate !== todayYMD && (
              <button
                type="button"
                onClick={() => setSelectedDayDate(todayYMD)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-300 text-[11px] font-semibold transition"
              >
                Today
              </button>
            )}
          </div>
        )}

        {/* Custom Date Range Inputs */}
        {purchaseListMode === 'submitted' && periodFilter === 'custom' && (
          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-800/80">
            <div className="flex items-center gap-2">
              <label className="text-[11px] text-slate-400 font-medium">From</label>
              <input
                type="date"
                value={customStartDate}
                max={todayYMD}
                onChange={e => setCustomStartDate(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-[11px] text-slate-400 font-medium">To</label>
              <input
                type="date"
                value={customEndDate}
                max={todayYMD}
                onChange={e => setCustomEndDate(e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>
        )}

        {/* Search-across-all-dates indicator + Period Summary Strip */}
        {purchaseListMode === 'submitted' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70 text-[11px]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-400">
              <span>
                Orders: <strong className="text-white font-mono">{listMetrics.orderCount}</strong>
              </span>
              <span>
                Units:{' '}
                <strong className="text-blue-300 font-mono">
                  {listMetrics.totalUnits.toLocaleString()}
                </strong>
              </span>
              <span>
                Total Spend:{' '}
                <strong className="text-emerald-400 font-mono">
                  {formatCurrency(listMetrics.totalSpend, settings.currencySymbol)}
                </strong>
              </span>
              <span className="text-slate-500 hidden sm:inline">
                · {isGlobalSearchActive ? 'Searching across all dates' : periodRange.dateRangeText}
              </span>
            </div>

            {searchQuery.trim() && periodFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setSearchPeriodOnly(prev => !prev)}
                className="text-[11px] font-semibold text-blue-400 hover:text-blue-300 underline-offset-2 hover:underline"
              >
                {searchPeriodOnly
                  ? `Searching ${periodRange.periodLabel} only — Search all dates`
                  : `Searching all dates — Filter to ${periodRange.periodLabel} only`}
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-2 border-t border-slate-800/70 text-[11px] text-slate-400">
            <span>
              Local Drafts: <strong className="text-amber-300 font-mono">{filteredDrafts.length}</strong>
            </span>
            <span>
              Draft Value:{' '}
              <strong className="text-emerald-400 font-mono">
                {formatCurrency(
                  filteredDrafts.reduce((sum, d) => sum + (Number(d.totalAmount) || 0), 0),
                  settings.currencySymbol
                )}
              </strong>
            </span>
            <span className="text-slate-500">
              Saved on this device until you submit or delete them.
            </span>
          </div>
        )}
      </div>

      {/* Purchases or Local Drafts: Cards + Table */}
      {purchaseListMode === 'drafts' ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          {filteredDrafts.length === 0 ? (
            <div className="py-12 text-center text-slate-500 px-4">
              <FileText className="w-8 h-8 mx-auto mb-2 opacity-40 text-amber-400" />
              <p className="text-xs text-slate-300 font-medium">
                {searchQuery.trim()
                  ? `No local drafts match "${searchQuery.trim()}".`
                  : 'No local purchase drafts saved on this device.'}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Use &ldquo;Add Purchase&rdquo; and click &ldquo;Save Draft (Local)&rdquo; to prepare a purchase before submitting it to the database.
              </p>
            </div>
          ) : (
            <>
              {/* Mobile Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-800/80">
                {filteredDrafts.map(draft => (
                  <div key={draft.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-bold text-xs text-white truncate">
                            {draft.supplierName || 'Walk-in Supplier'}
                          </h4>
                          <span className="text-[10px] font-mono text-amber-300 bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 rounded">
                            {draft.draftNumber}
                          </span>
                          <span className="text-[9px] font-bold text-slate-300 bg-slate-800 px-1.5 py-0.5 rounded uppercase">
                            Local
                          </span>
                        </div>
                        {draft.supplierPhone && (
                          <div className="flex items-center gap-1 text-[10px] font-mono text-sky-400 mt-0.5">
                            <Phone className="w-2.5 h-2.5 shrink-0" />
                            <span>{draft.supplierPhone}</span>
                          </div>
                        )}
                        <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                          {formatReadableYMD(draft.date)} · Updated {formatDateTime(draft.updatedAt)}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono font-bold text-white text-sm">
                          {formatCurrency(draft.totalAmount, settings.currencySymbol)}
                        </div>
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold inline-block mt-0.5 bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          DRAFT
                        </span>
                      </div>
                    </div>

                    <div className="text-xs text-slate-300 bg-slate-950/60 p-2 rounded-lg border border-slate-800 space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400 font-medium">
                          {draft.items.length} item(s) · {draft.shopName}
                          {draft.storeId && (
                            <span className="text-blue-400 ml-1">
                              ({draft.storeName || storeNameMap[draft.storeId] || 'Store'})
                            </span>
                          )}
                        </span>
                        {draft.invoiceNumber && (
                          <span className="font-mono text-slate-400">
                            Inv: {draft.invoiceNumber}
                          </span>
                        )}
                      </div>
                      {draft.items.length > 0 && (
                        <p className="text-[10px] text-slate-500 truncate">
                          {draft.items
                            .map(i => `${i.quantity || 0}x ${i.productName || i.productId}`)
                            .join(', ')}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 pt-1.5 border-t border-slate-800/60">
                      <button
                        type="button"
                        onClick={() => openEditDraft(draft)}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-slate-800 hover:bg-blue-600 text-slate-200 hover:text-white transition text-[11px] font-semibold"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit Draft</span>
                      </button>
                      <button
                        type="button"
                        disabled={submittingDraftId === draft.id}
                        onClick={() => handleSubmitDraftFromList(draft)}
                        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white transition text-[11px] font-semibold disabled:opacity-50"
                      >
                        {submittingDraftId === draft.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        <span>Submit</span>
                      </button>
                      <button
                        type="button"
                        disabled={submittingDraftId === draft.id}
                        onClick={() => setDraftToDelete(draft)}
                        className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white border border-rose-500/20 transition text-[11px] font-semibold disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                      <th className="py-3 px-4 font-semibold">Date &amp; Draft #</th>
                      <th className="py-3 px-4 font-semibold">Supplier &amp; Phone</th>
                      <th className="py-3 px-4 font-semibold">Shop / Location</th>
                      <th className="py-3 px-4 font-semibold">Items</th>
                      <th className="py-3 px-4 font-semibold">Status</th>
                      <th className="py-3 px-4 text-right font-semibold">Total</th>
                      <th className="py-3 px-4 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredDrafts.map(draft => (
                      <tr key={draft.id} className="hover:bg-slate-800/30 transition">
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="text-slate-200 font-semibold font-mono text-[11px]">
                            {formatReadableYMD(draft.date)}
                          </div>
                          <div className="text-[10px] font-mono text-amber-300 mt-0.5">
                            {draft.draftNumber}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-white">
                            {draft.supplierName || 'Walk-in Supplier'}
                          </div>
                          {draft.supplierPhone && (
                            <div className="flex items-center gap-1 text-[10px] font-mono text-sky-400 mt-0.5">
                              <Phone className="w-2.5 h-2.5 shrink-0" />
                              <span>{draft.supplierPhone}</span>
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-300">
                          <div>{draft.shopName}</div>
                          <div className="text-[10px] text-slate-400">
                            {draft.storeId
                              ? `Store: ${draft.storeName || storeNameMap[draft.storeId] || 'Warehouse'}`
                              : draft.businessLocationKey
                                ? 'Shop Floor'
                                : 'Location not selected'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-slate-300">
                          <div>{draft.items.length} item(s)</div>
                          <div className="text-[10px] text-slate-500 truncate max-w-xs">
                            {draft.items
                              .map(i => `${i.quantity || 0}x ${i.productName || i.productId}`)
                              .join(', ')}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            LOCAL DRAFT
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-bold text-white text-sm">
                          {formatCurrency(draft.totalAmount, settings.currencySymbol)}
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditDraft(draft)}
                              className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-blue-600 text-slate-200 hover:text-white text-[11px] font-medium transition inline-flex items-center gap-1"
                            >
                              <Pencil className="w-3 h-3" />
                              Edit Draft
                            </button>
                            <button
                              type="button"
                              disabled={submittingDraftId === draft.id}
                              onClick={() => handleSubmitDraftFromList(draft)}
                              className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold transition inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              {submittingDraftId === draft.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Send className="w-3 h-3" />
                              )}
                              Submit
                            </button>
                            <button
                              type="button"
                              disabled={submittingDraftId === draft.id}
                              onClick={() => setDraftToDelete(draft)}
                              className="px-2.5 py-1.5 rounded bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white border border-rose-500/20 text-[11px] font-medium transition inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        {purchases.length === 0 ? (
          <div className="py-12 text-center text-slate-500 px-4">
            <PurchaseIcon className="w-8 h-8 mx-auto mb-2 opacity-40" />
            <p className="text-xs text-slate-300 font-medium">
              {searchQuery.trim()
                ? `No purchases match "${searchQuery.trim()}".`
                : periodFilter === 'all'
                  ? 'No supplier purchases recorded yet.'
                  : `No purchases recorded for ${periodRange.periodLabel} (${periodRange.dateRangeText}).`}
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Cards (< md) */}
            <div className="md:hidden divide-y divide-slate-800/80">
              {visiblePurchases.map(purchase => {
                const purchaseYmd = getPurchaseLocalYMD(purchase);
                const linkedDebt = debtByPurchaseId.get(purchase.id);
                const purchaseBasisTotal = linkedDebt?.amount || purchase.totalAmount || 0;
                const remainingBalance =
                  purchase.paymentStatus === 'PAID'
                    ? 0
                    : linkedDebt
                      ? linkedDebt.remainingAmount !== undefined
                        ? linkedDebt.remainingAmount
                        : Math.max(0, purchaseBasisTotal - (linkedDebt.paidAmount || 0))
                      : purchaseBasisTotal;
                const paidOnPurchase =
                  purchase.paymentStatus === 'PAID'
                    ? purchaseBasisTotal
                    : Math.max(0, Number((purchaseBasisTotal - remainingBalance).toFixed(2)));
                const pctOnPurchase =
                  purchaseBasisTotal <= 0
                    ? 0
                    : purchase.paymentStatus === 'PAID' || remainingBalance <= 0
                      ? 100
                      : paidOnPurchase <= 0
                        ? 0
                        : Math.min(99, Math.round((paidOnPurchase / purchaseBasisTotal) * 100));
                const showPurchaseProgress = Boolean(linkedDebt) || purchase.paymentStatus !== 'PAID';
                const matchedSupplier =
                  purchase.paymentStatus !== 'PAID'
                    ? supplierDirectory.find(
                        s =>
                          s.shopId === purchase.shopId &&
                          (s.name.toLowerCase() === (purchase.supplierName || '').trim().toLowerCase() ||
                            s.sourceKeys.includes((purchase.supplierName || '').trim().toLowerCase()))
                      ) || null
                    : null;

                return (
                  <div key={purchase.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-bold text-xs text-white truncate">
                            {purchase.supplierName}
                          </h4>
                          {purchase.purchaseNumber && (
                            <span className="text-[10px] font-mono text-slate-400 bg-slate-800/80 px-1.5 py-0.5 rounded">
                              {purchase.purchaseNumber}
                            </span>
                          )}
                        </div>
                        {purchase.supplierPhone && (
                          <div className="flex items-center gap-1 text-[10px] font-mono text-sky-400 mt-0.5">
                            <Phone className="w-2.5 h-2.5 shrink-0" />
                            <span>{purchase.supplierPhone}</span>
                          </div>
                        )}
                        <p className="text-[10px] font-mono text-slate-400 mt-0.5 flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-blue-400 shrink-0" />
                          <span className="text-slate-200 font-semibold">
                            {formatReadableYMD(purchaseYmd)}
                          </span>
                          {purchase.createdAt && !Number.isNaN(new Date(purchase.createdAt).getTime()) && (
                            <span className="text-slate-500">
                              ·{' '}
                              {new Date(purchase.createdAt).toLocaleTimeString(undefined, {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono font-bold text-white text-sm">
                          {formatCurrency(purchase.totalAmount, settings.currencySymbol)}
                        </div>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold inline-block mt-0.5 ${
                            purchase.paymentStatus === 'PAID'
                              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                              : purchase.paymentStatus === 'PARTIAL'
                                ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                                : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          }`}
                        >
                          {purchase.paymentStatus === 'PAID'
                            ? 'Paid in Full'
                            : purchase.paymentStatus === 'PARTIAL'
                              ? 'Partially Paid'
                              : 'On Credit'}
                        </span>
                      </div>
                    </div>

                    <div className="text-xs text-slate-300 bg-slate-950/60 p-2 rounded-lg border border-slate-800 space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400 font-medium">
                          {(purchase.items || []).length} items received
                          {purchase.storeId && (
                            <span className="text-blue-400 ml-1.5">
                              · Store:{' '}
                              {purchase.storeName || storeNameMap[purchase.storeId] || 'Warehouse'}
                            </span>
                          )}
                        </span>
                        {purchase.invoiceNumber && (
                          <span className="font-mono text-slate-400">
                            Inv: {purchase.invoiceNumber}
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-500 truncate">
                        {(purchase.items || [])
                          .map(i => `${i.quantity}x ${i.productName}`)
                          .join(', ')}
                      </p>
                    </div>

                    {showPurchaseProgress && (
                      <div className="bg-slate-950/75 border border-slate-800/80 rounded-xl p-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-slate-400 font-semibold">
                            Paying Progress
                            {linkedDebt ? ' · Wanaotudai' : ''}
                          </span>
                          <span
                            className={`font-mono font-bold ${
                              pctOnPurchase >= 100 ? 'text-emerald-400' : 'text-amber-300'
                            }`}
                          >
                            {pctOnPurchase}%{pctOnPurchase >= 100 ? ' Paid in Full' : ''}
                          </span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              pctOnPurchase >= 100 ? 'bg-emerald-500' : 'bg-amber-400'
                            }`}
                            style={{ width: `${pctOnPurchase}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                          <span className="text-emerald-400">
                            Paid: {formatCurrency(paidOnPurchase, settings.currencySymbol)} /{' '}
                            {formatCurrency(purchaseBasisTotal, settings.currencySymbol)}
                          </span>
                          <span
                            className={
                              remainingBalance > 0
                                ? 'text-amber-300 font-semibold'
                                : 'text-slate-500'
                            }
                          >
                            Left: {formatCurrency(remainingBalance, settings.currencySymbol)}
                            {linkedDebt?.dueDate && remainingBalance > 0
                              ? ` · Due ${formatReadableYMD(linkedDebt.dueDate)}`
                              : ''}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-slate-800/60">
                      {purchase.paymentStatus !== 'PAID' && matchedSupplier && matchedSupplier.creditRemaining > 0 && (
                        <button
                          type="button"
                          onClick={() => openPaySupplierModal(matchedSupplier, linkedDebt?.id || purchase.id)}
                          className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white transition text-[11px] font-bold"
                        >
                          <DollarSign className="w-3.5 h-3.5" />
                          <span>Pay</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handlePrintSinglePurchasePdf(purchase)}
                        disabled={printingPurchaseId === purchase.id}
                        className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-indigo-500/15 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/30 transition text-[11px] font-semibold disabled:opacity-50"
                        title="Print Purchase Voucher"
                      >
                        {printingPurchaseId === purchase.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Printer className="w-3.5 h-3.5" />
                        )}
                        <span>Print</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDownloadSinglePurchasePdf(purchase)}
                        disabled={downloadingPurchaseId === purchase.id}
                        className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-emerald-500/10 hover:bg-emerald-600 text-emerald-400 hover:text-white border border-emerald-500/25 transition text-[11px] font-semibold disabled:opacity-50"
                        title="Download Purchase PDF"
                      >
                        {downloadingPurchaseId === purchase.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileDown className="w-3.5 h-3.5" />
                        )}
                        <span>PDF</span>
                      </button>

                      {canRecordPurchase && (
                        <>
                          <button
                            onClick={() => openEditPurchase(purchase)}
                            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-slate-800 hover:bg-blue-600 active:bg-blue-700 text-slate-300 hover:text-white transition text-[11px] font-semibold"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            onClick={() => openReturnPurchaseModal(purchase)}
                            disabled={(purchase.items || []).length === 0}
                            className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-amber-500/10 hover:bg-amber-600 active:bg-amber-700 text-amber-400 hover:text-white border border-amber-500/25 transition text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Return
                          </button>
                          <button
                            onClick={() => openVoidPurchaseModal(purchase)}
                            className="flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-rose-500/10 hover:bg-rose-600 active:bg-rose-700 text-rose-400 hover:text-white border border-rose-500/20 transition text-[11px] font-semibold"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            Void
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Tablet / Desktop Table (md+) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                    <th className="py-3 px-4 font-semibold">Date &amp; PO #</th>
                    <th className="py-3 px-4 font-semibold">Supplier &amp; Phone</th>
                    <th className="py-3 px-4 font-semibold">Invoice #</th>
                    <th className="py-3 px-4 font-semibold">Items</th>
                    <th className="py-3 px-4 font-semibold">Payment</th>
                    <th className="py-3 px-4 text-right font-semibold">Total</th>
                    <th className="py-3 px-4 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {visiblePurchases.map(purchase => {
                    const purchaseYmd = getPurchaseLocalYMD(purchase);
                    const linkedDebt = debtByPurchaseId.get(purchase.id);
                    const purchaseBasisTotal = linkedDebt?.amount || purchase.totalAmount || 0;
                    const remainingBalance =
                      purchase.paymentStatus === 'PAID'
                        ? 0
                        : linkedDebt
                          ? linkedDebt.remainingAmount !== undefined
                            ? linkedDebt.remainingAmount
                            : Math.max(0, purchaseBasisTotal - (linkedDebt.paidAmount || 0))
                          : purchaseBasisTotal;
                    const paidOnPurchase =
                      purchase.paymentStatus === 'PAID'
                        ? purchaseBasisTotal
                        : Math.max(0, Number((purchaseBasisTotal - remainingBalance).toFixed(2)));
                    const pctOnPurchase =
                      purchaseBasisTotal <= 0
                        ? 0
                        : purchase.paymentStatus === 'PAID' || remainingBalance <= 0
                          ? 100
                          : paidOnPurchase <= 0
                            ? 0
                            : Math.min(99, Math.round((paidOnPurchase / purchaseBasisTotal) * 100));
                    const showPurchaseProgress =
                      Boolean(linkedDebt) || purchase.paymentStatus !== 'PAID';
                    const matchedSupplier =
                      purchase.paymentStatus !== 'PAID'
                        ? supplierDirectory.find(
                            s =>
                              s.shopId === purchase.shopId &&
                              (s.name.toLowerCase() === (purchase.supplierName || '').trim().toLowerCase() ||
                                s.sourceKeys.includes(
                                  (purchase.supplierName || '').trim().toLowerCase()
                                ))
                          ) || null
                        : null;

                    return (
                      <tr key={purchase.id} className="hover:bg-slate-800/30 transition">
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="text-slate-200 font-semibold font-mono text-[11px]">
                            {formatReadableYMD(purchaseYmd)}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                            {purchase.purchaseNumber || formatDateTime(purchase.createdAt)}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-white">{purchase.supplierName}</div>
                          {purchase.supplierPhone && (
                            <div className="flex items-center gap-1 text-[10px] font-mono text-sky-400 mt-0.5">
                              <Phone className="w-2.5 h-2.5 shrink-0" />
                              <span>{purchase.supplierPhone}</span>
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-400">
                          {purchase.invoiceNumber || '—'}
                        </td>
                        <td className="py-3.5 px-4 text-slate-300">
                          <div>
                            {(purchase.items || []).length} items
                            {purchase.storeId && (
                              <span className="text-[11px] text-blue-400 ml-1.5">
                                · Store:{' '}
                                {purchase.storeName || storeNameMap[purchase.storeId] || 'Warehouse'}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate max-w-xs">
                            {(purchase.items || [])
                              .map(i => `${i.quantity}x ${i.productName}`)
                              .join(', ')}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold inline-block ${
                              purchase.paymentStatus === 'PAID'
                                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                                : purchase.paymentStatus === 'PARTIAL'
                                  ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                            }`}
                          >
                            {purchase.paymentStatus === 'PAID'
                              ? 'Paid in Full'
                              : purchase.paymentStatus === 'PARTIAL'
                                ? 'Partially Paid'
                                : 'On Credit'}
                          </span>
                          {purchase.paymentStatus !== 'PAID' && linkedDebt && (
                            <div className="text-[10px] text-sky-400 mt-1">In Wanaotudai</div>
                          )}
                          {purchase.paymentStatus !== 'PAID' && linkedDebt?.dueDate && (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Due: {formatReadableYMD(linkedDebt.dueDate)}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-bold text-white text-sm">
                          {formatCurrency(purchase.totalAmount, settings.currencySymbol)}
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex flex-col items-end gap-2">
                            {showPurchaseProgress && (
                              <div className="w-full min-w-[230px] bg-slate-950/75 border border-slate-800/80 rounded-lg px-2.5 py-1.5 text-left space-y-1">
                                <div className="flex items-center justify-between gap-3 text-[10px] font-mono">
                                  <span className="text-emerald-400">
                                    Paid {formatCurrency(paidOnPurchase, settings.currencySymbol)} /{' '}
                                    {formatCurrency(purchaseBasisTotal, settings.currencySymbol)}
                                  </span>
                                  <span
                                    className={`font-bold ${
                                      pctOnPurchase >= 100 ? 'text-emerald-400' : 'text-amber-300'
                                    }`}
                                  >
                                    {pctOnPurchase}%
                                  </span>
                                </div>
                                <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${
                                      pctOnPurchase >= 100 ? 'bg-emerald-500' : 'bg-amber-400'
                                    }`}
                                    style={{ width: `${pctOnPurchase}%` }}
                                  />
                                </div>
                              </div>
                            )}
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {purchase.paymentStatus !== 'PAID' &&
                                matchedSupplier &&
                                matchedSupplier.creditRemaining > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openPaySupplierModal(
                                        matchedSupplier,
                                        linkedDebt?.id || purchase.id
                                      )
                                    }
                                    className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition inline-flex items-center gap-1"
                                    title="Pay supplier & settle purchase"
                                  >
                                    <DollarSign className="w-3 h-3" />
                                    Pay
                                  </button>
                                )}
                            <button
                              type="button"
                              onClick={() => handlePrintSinglePurchasePdf(purchase)}
                              disabled={printingPurchaseId === purchase.id}
                              className="px-2.5 py-1.5 rounded bg-indigo-500/15 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/30 text-[11px] font-medium transition inline-flex items-center gap-1 disabled:opacity-50"
                              title="Print Purchase Voucher"
                            >
                              {printingPurchaseId === purchase.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Printer className="w-3 h-3" />
                              )}
                              Print
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownloadSinglePurchasePdf(purchase)}
                              disabled={downloadingPurchaseId === purchase.id}
                              className="px-2.5 py-1.5 rounded bg-emerald-500/10 hover:bg-emerald-600 text-emerald-400 hover:text-white border border-emerald-500/25 text-[11px] font-medium transition inline-flex items-center gap-1 disabled:opacity-50"
                              title="Download Purchase PDF"
                            >
                              {downloadingPurchaseId === purchase.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <FileDown className="w-3 h-3" />
                              )}
                              PDF
                            </button>
                            {canRecordPurchase && (
                              <>
                                <button
                                  onClick={() => openEditPurchase(purchase)}
                                  className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition inline-flex items-center gap-1"
                                >
                                  <Pencil className="w-3 h-3" />
                                  Edit
                                </button>
                                <button
                                  onClick={() => openReturnPurchaseModal(purchase)}
                                  disabled={(purchase.items || []).length === 0}
                                  className="px-2.5 py-1.5 rounded bg-amber-500/10 hover:bg-amber-600 text-amber-400 hover:text-white border border-amber-500/25 text-[11px] font-medium transition inline-flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  Return
                                </button>
                                <button
                                  onClick={() => openVoidPurchaseModal(purchase)}
                                  className="px-2.5 py-1.5 rounded bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white border border-rose-500/20 text-[11px] font-medium transition inline-flex items-center gap-1"
                                >
                                  <Ban className="w-3 h-3" />
                                  Void
                                </button>
                                </>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            {purchases.length > PAGE_SIZE && (
              <div className="p-3 bg-slate-950/40 border-t border-slate-800/80 space-y-2">
                <div className="text-[10px] text-slate-500 text-center">
                  Showing{' '}
                  <span className="text-slate-300 font-semibold">
                    {Math.min(visibleCount, purchases.length)}
                  </span>{' '}
                  of{' '}
                  <span className="text-slate-300 font-semibold">{purchases.length}</span>{' '}
                  purchase orders
                </div>
                <div className="flex items-center gap-2">
                  {visibleCount > PAGE_SIZE && (
                    <button
                      onClick={handleSeeLess}
                      className="flex-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-300 text-[11px] font-semibold transition"
                    >
                      Show Less
                    </button>
                  )}
                  {hasMore && (
                    <button
                      onClick={handleSeeMore}
                      disabled={isLoadingMore}
                      className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-[11px] font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                    >
                      {isLoadingMore ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Loading...</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>See More ({Math.min(PAGE_SIZE, remaining)})</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
        </div>
      )}

      {/* Delete Local Draft Confirmation Modal */}
      {draftToDelete && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-sm w-full p-5 shadow-2xl">
            <div className="flex items-center gap-2.5 text-rose-400 mb-3">
              <div className="p-2 rounded-xl bg-rose-500/15 border border-rose-500/25">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-bold text-white">Delete Local Draft</h3>
                <p className="text-[11px] text-slate-400">{draftToDelete.draftNumber}</p>
              </div>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed mb-4">
              Delete draft{' '}
              <strong className="text-white">{draftToDelete.draftNumber}</strong> (
              {draftToDelete.items.length} item(s)) from this device? This draft was not submitted
              to the database, so inventory is unaffected.
            </p>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setDraftToDelete(null)}
                className="flex-1 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteDraft}
                className="flex-1 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-bold shadow-lg transition"
              >
                Delete Draft
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Purchase Return Modal */}
      {returningPurchase && canRecordPurchase && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-xl w-full p-4 sm:p-6 shadow-2xl max-h-[92vh] overflow-y-auto my-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2 text-amber-400 min-w-0">
                <RotateCcw className="w-5 h-5 shrink-0" />
                <h3 className="text-sm sm:text-base font-bold text-white truncate">
                  Purchase Return — {returningPurchase.purchaseNumber || returningPurchase.supplierName}
                </h3>
              </div>
              <button
                type="button"
                onClick={closeReturnPurchaseModal}
                className="text-slate-400 hover:text-white p-1 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-xl text-xs mb-4 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-white truncate">
                  {returningPurchase.supplierName}
                </div>
                <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                  {formatDateTime(returningPurchase.createdAt)} ·{' '}
                  <span className="text-blue-400">
                    {returningPurchase.storeId
                      ? `Store: ${
                          returningPurchase.storeName ||
                          (dbState.stores || []).find(s => s.id === returningPurchase.storeId)
                            ?.name ||
                          'Warehouse'
                        }`
                      : 'Shop Floor'}
                  </span>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[10px] text-slate-400">Current Total</div>
                <div className="font-mono font-bold text-white text-sm">
                  {formatCurrency(returningPurchase.totalAmount, settings.currencySymbol)}
                </div>
              </div>
            </div>

            {returnError && (
              <div className="mb-3 p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium">
                {returnError}
              </div>
            )}

            <form onSubmit={handleExecuteReturn} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold uppercase tracking-wider text-[11px] mb-2">
                  Enter Quantity to Return
                </label>

                <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                  {(returningPurchase.items || []).map(item => {
                    const rawVal = returnQuantities[item.id] ?? '';
                    const parsedQty = Math.max(0, parseFloat(rawVal) || 0);
                    const isOver = parsedQty > item.quantity;
                    const clampedQty = Math.min(parsedQty, item.quantity);
                    const remainingQty = Number((item.quantity - clampedQty).toFixed(4));
                    const lineDeduction = clampedQty * item.unitCost;

                    return (
                      <div
                        key={item.id}
                        className={`p-3 rounded-xl bg-slate-950 border transition space-y-2 ${
                          isOver
                            ? 'border-rose-500/60'
                            : clampedQty > 0
                            ? 'border-amber-500/50 bg-amber-500/5'
                            : 'border-slate-800'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-white text-xs truncate">
                              {item.productName}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                              Purchased: <strong className="text-slate-200">{item.quantity}</strong>{' '}
                              × {formatCurrency(item.unitCost, settings.currencySymbol)} ={' '}
                              {formatCurrency(item.total, settings.currencySymbol)}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setReturnQuantities(prev => ({
                                ...prev,
                                [item.id]: item.quantity.toString(),
                              }))
                            }
                            className="px-2 py-1 rounded bg-slate-800 hover:bg-amber-600/30 text-amber-300 text-[10px] font-semibold shrink-0 transition"
                          >
                            Max ({item.quantity})
                          </button>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <div className="w-28 shrink-0">
                            <label className="block text-[10px] text-slate-500 mb-0.5">
                              Return Qty
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              max={item.quantity}
                              step="any"
                              value={rawVal}
                              onChange={e =>
                                setReturnQuantities(prev => ({
                                  ...prev,
                                  [item.id]: e.target.value,
                                }))
                              }
                              onWheel={e => e.currentTarget.blur()}
                              placeholder="0"
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white font-mono text-xs text-center focus:outline-none focus:ring-1 focus:ring-amber-500"
                            />
                          </div>

                          <div className="flex-1 flex items-center justify-between bg-slate-900/70 border border-slate-800 rounded-lg px-2.5 py-2 mt-3.5">
                            <span className="text-[11px] font-mono text-slate-300">
                              {item.quantity} →{' '}
                              <strong
                                className={
                                  clampedQty > 0 ? 'text-emerald-400' : 'text-slate-400'
                                }
                              >
                                {remainingQty} left
                              </strong>
                            </span>
                            {clampedQty > 0 && (
                              <span className="text-[11px] font-mono font-bold text-rose-400">
                                -{formatCurrency(lineDeduction, settings.currencySymbol)}
                              </span>
                            )}
                          </div>
                        </div>

                        {isOver && (
                          <p className="text-[10px] text-rose-400">
                            Cannot return more than purchased quantity ({item.quantity}).
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Live Deduction Summary */}
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-amber-200/90">Units to Return:</span>
                  <span className="font-mono font-bold text-amber-300">
                    -{returnPreview.totalReturnUnits}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-amber-200/90">Purchase Price Reduction:</span>
                  <span className="font-mono font-bold text-rose-300">
                    -{formatCurrency(returnPreview.totalReturnAmount, settings.currencySymbol)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs pt-1.5 border-t border-amber-500/20">
                  <span className="text-slate-200 font-semibold">Updated Purchase Total:</span>
                  <span className="font-mono font-bold text-white">
                    {formatCurrency(returningPurchase.totalAmount, settings.currencySymbol)} →{' '}
                    <span className="text-emerald-400">
                      {formatCurrency(
                        returnPreview.updatedPurchaseTotal,
                        settings.currencySymbol
                      )}
                    </span>
                  </span>
                </div>
              </div>

              {/* Reason */}
              <div className="space-y-1.5">
                <label className="block text-slate-300 font-semibold">Return Reason *</label>
                <textarea
                  required
                  rows={3}
                  value={returnReason}
                  onChange={e => setReturnReason(e.target.value)}
                  placeholder="e.g. Damaged items on arrival, wrong item delivered, excess quantity..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={closeReturnPurchaseModal}
                  className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isReturning || returnPreview.totalReturnUnits <= 0}
                  className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white text-xs font-bold shadow-lg disabled:opacity-50 disabled:cursor-not-allowed transition inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{isReturning ? 'Processing...' : 'Return Now'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Void & Delete Purchase Modal */}
      {voidingPurchase && canRecordPurchase && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2 text-rose-400 min-w-0">
                <Ban className="w-5 h-5 shrink-0" />
                <h3 className="text-sm sm:text-base font-bold text-white truncate">
                  Void Purchase {voidingPurchase.purchaseNumber || ''}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setVoidingPurchase(null);
                  setVoidReason('');
                }}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-xl text-xs mb-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-white truncate">
                  {voidingPurchase.supplierName}
                </div>
                <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                  {formatDateTime(voidingPurchase.createdAt)}
                </div>
              </div>
              <div className="font-mono font-bold text-white text-sm shrink-0">
                {formatCurrency(voidingPurchase.totalAmount, settings.currencySymbol)}
              </div>
            </div>

            <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 text-xs mb-4 space-y-2">
              <div className="flex items-start gap-2">
                <RotateCcw className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <strong>Automatic Stock Reversal &amp; Permanent Delete:</strong> Voiding will
                  revert{' '}
                  <strong>
                    {(voidingPurchase.items || []).reduce((s, i) => s + (i.quantity || 0), 0)} units
                  </strong>{' '}
                  from{' '}
                  <strong>
                    {voidingPurchase.storeId
                      ? `Store: ${
                          voidingPurchase.storeName ||
                          (dbState.stores || []).find(s => s.id === voidingPurchase.storeId)
                            ?.name ||
                          'Warehouse'
                        }`
                      : 'Shop Floor'}
                  </strong>{' '}
                  back to their previous quantities and permanently delete this purchase record.
                </div>
              </div>

              {(voidingPurchase.items || []).length > 0 && (
                <div className="pt-1.5 border-t border-amber-500/20 max-h-28 overflow-y-auto space-y-1 text-[11px]">
                  {(voidingPurchase.items || []).map(item => (
                    <div key={item.id} className="flex items-center justify-between gap-2">
                      <span className="truncate text-amber-100">{item.productName}</span>
                      <span className="font-mono font-bold text-rose-300 shrink-0">
                        -{item.quantity}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 text-xs mb-5">
              <label className="block text-slate-300 font-semibold">
                Void / Deletion Reason *
              </label>
              <textarea
                required
                rows={3}
                value={voidReason}
                onChange={e => setVoidReason(e.target.value)}
                placeholder="e.g. Wrong purchase entry, duplicate stock-in, cancelled delivery..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-rose-500"
              />
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setVoidingPurchase(null);
                  setVoidReason('');
                }}
                className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteVoid}
                disabled={isVoiding}
                className="px-4 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-bold disabled:opacity-50 transition"
              >
                {isVoiding ? 'Processing...' : 'Confirm Void & Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {renderPaySupplierModal()}
    </div>
  );
};
