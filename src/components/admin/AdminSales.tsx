import React, { useState, useEffect } from 'react';
import {
  Search,
  Receipt,
  Calendar,
  X,
  Ban,
  RotateCcw,
  Printer,
  Download,
  Pencil,
  Check,
  Clock,
  RefreshCw,
  ClipboardList,
  ArrowLeft,
  Store,
  User as UserIcon,
  ChevronDown,
  Loader2,
  Package,
  Minus,
  Plus,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { SalesService, CartItemInput } from '../../services/salesService';
import { CloudflareApi } from '../../services/cloudflareApi';
import { db } from '../../db/storage';
import { PaymentMethod, Product, Sale, SaleEditRequest } from '../../types';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import {
  downloadSaleEditsReportPdf,
  formatSaleEditDetails,
  printSaleEditsReportPdf,
} from '../../utils/saleEditsPrint';
import {
  downloadSalesReportPdf,
  printSalesReportPdf,
  downloadSoldProductsSummaryPdf,
  printSoldProductsSummaryPdf,
  downloadSoldProductsSoldQtyPdf,
  printSoldProductsSoldQtyPdf,
  SoldProductSummaryRow,
} from '../../utils/pdfExport';
import {
  getAdminManagedShops,
  getShopAdminShopIds,
  hasAdminAccess,
  isPlatformAdmin,
  isShopAdmin,
} from '../../utils/permissions';
import { CustomDateRangeCalendar } from '../common/CustomDateRangeCalendar';

type DatePreset = 'TODAY' | 'WEEK' | 'MONTH' | 'YEAR' | 'CUSTOM';
type EditListPreset = 'ALL' | DatePreset;

const SALES_PAGE_SIZE = 15;
const WEEK_DAY_PAGE_SIZE = 6;

// ─────────────────────────────────────────────────────────────
// Date helpers — used for accounting-date (saleDate) based filtering
// ─────────────────────────────────────────────────────────────
const getLocalTodayYMD = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

/** Returns the accounting date a sale belongs to. Falls back to createdAt if saleDate is missing. */
const getSaleAccountingDate = (sale: Sale): string => {
  const sd = sale.saleDate;
  if (sd && /^\d{4}-\d{2}-\d{2}$/.test(sd)) return sd;
  if (sale.createdAt) {
    const d = new Date(sale.createdAt);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }
  return getLocalTodayYMD();
};

const parseYMDLocal = (ymd?: string): Date | null => {
  if (!ymd) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};

const formatYMDHuman = (ymd?: string): string => {
  if (!ymd) return '';
  const d = parseYMDLocal(ymd);
  if (!d) return ymd;
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

const getWeekdayNameFromYMD = (ymd: string): string => {
  const d = parseYMDLocal(ymd);
  if (!d) return ymd;
  return d.toLocaleDateString('en-US', { weekday: 'long' });
};

const getMonthWeekMeta = (
  ymd: string
): { weekKey: string; weekIndex: number; weekLabel: string; rangeText: string } => {
  const d = parseYMDLocal(ymd);
  if (!d) {
    return {
      weekKey: ymd || 'unknown',
      weekIndex: 1,
      weekLabel: 'Week 1',
      rangeText: ymd,
    };
  }
  const year = d.getFullYear();
  const month = d.getMonth();
  const dayOfMonth = d.getDate();
  const firstOfMonth = new Date(year, month, 1);
  const firstMondayOffset = (firstOfMonth.getDay() + 6) % 7;
  const weekIndex = Math.floor((dayOfMonth - 1 + firstMondayOffset) / 7) + 1;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const rawStartDay = 1 + (weekIndex - 1) * 7 - firstMondayOffset;
  const startDay = Math.max(1, rawStartDay);
  const endDay = Math.min(daysInMonth, rawStartDay + 6);

  const fmtShort = (dayNum: number) =>
    new Date(year, month, dayNum).toLocaleDateString(undefined, {
      day: '2-digit',
      month: 'short',
    });

  const rangeText =
    startDay === endDay ? fmtShort(startDay) : `${fmtShort(startDay)} – ${fmtShort(endDay)}`;
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  return {
    weekKey: `${monthPrefix}:W${String(weekIndex).padStart(2, '0')}`,
    weekIndex,
    weekLabel: `Week ${weekIndex}`,
    rangeText,
  };
};

export const AdminSales: React.FC = () => {
  const { currentUser, showReceipt, dbState, addToast, pullLatestNow, setActiveTab } = useApp();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCurrentPeriodOnly, setSearchCurrentPeriodOnly] = useState(false);
  const [sellerFilter, setSellerFilter] = useState('ALL');
  const [paymentFilter, setPaymentFilter] = useState('ALL');
  const [shopFilter, setShopFilter] = useState('ALL');
  const [datePreset, setDatePreset] = useState<DatePreset>('TODAY');

  const toYMD = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const computePresetRange = (
    preset: DatePreset
  ): { start: string; end: string } | null => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    if (preset === 'TODAY') {
      return { start: toYMD(today), end: toYMD(today) };
    }
    if (preset === 'WEEK') {
      const start = new Date(today);
      start.setDate(start.getDate() - 6);
      return { start: toYMD(start), end: toYMD(today) };
    }
    if (preset === 'MONTH') {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      return { start: toYMD(start), end: toYMD(today) };
    }
    if (preset === 'YEAR') {
      const start = new Date(today.getFullYear(), 0, 1);
      return { start: toYMD(start), end: toYMD(today) };
    }
    return null;
  };

  const initialTodayRange = computePresetRange('TODAY')!;
  const [startDate, setStartDate] = useState<string>(() => initialTodayRange.start);
  const [endDate, setEndDate] = useState<string>(() => initialTodayRange.end);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isPrintingNoProfit, setIsPrintingNoProfit] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isDownloadingSoldProductsPdf, setIsDownloadingSoldProductsPdf] = useState(false);
  const [isPrintingSoldProductsPdf, setIsPrintingSoldProductsPdf] = useState(false);
  const [isDownloadingSoldQtyPdf, setIsDownloadingSoldQtyPdf] = useState(false);
  const [isPrintingSoldQtyPdf, setIsPrintingSoldQtyPdf] = useState(false);
  const [isPrintingEdits, setIsPrintingEdits] = useState(false);
  const [isDownloadingEditList, setIsDownloadingEditList] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [groupVisibleCounts, setGroupVisibleCounts] = useState<Record<string, number>>({});

  // Full-page Edit List
  const [showEditListPage, setShowEditListPage] = useState(false);
  const [editListSearch, setEditListSearch] = useState('');
  const [editListStatus, setEditListStatus] = useState<'ALL' | 'APPROVED' | 'REJECTED'>('ALL');
  const [editListShopFilter, setEditListShopFilter] = useState('ALL');
  const [editListPreset, setEditListPreset] = useState<EditListPreset>('ALL');
  const [editListStartDate, setEditListStartDate] = useState('');
  const [editListEndDate, setEditListEndDate] = useState('');
  const [editListVisibleCount, setEditListVisibleCount] = useState(SALES_PAGE_SIZE);
  const [customCalendarOpenTrigger, setCustomCalendarOpenTrigger] = useState(0);
  const [editListCalendarOpenTrigger, setEditListCalendarOpenTrigger] = useState(0);

  // Void Dialog
  const [voidingSale, setVoidingSale] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);

  // Return Dialog (Full Sale or Single-Unit / Partial Return)
  const [returningSale, setReturningSale] = useState<Sale | null>(null);
  const [returnMode, setReturnMode] = useState<'ALL' | 'PARTIAL'>('ALL');
  const [returnQtyMap, setReturnQtyMap] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState('');
  const [returnPaymentMethod, setReturnPaymentMethod] = useState<PaymentMethod>('CASH');
  const [isProcessingReturn, setIsProcessingReturn] = useState(false);

  // Edit Dialog — now includes editable sale date
  const [editingSale, setEditingSale] = useState<Sale | null>(null);
  const [editItems, setEditItems] = useState<CartItemInput[]>([]);
  const [editReason, setEditReason] = useState('');
  const [editSaleDate, setEditSaleDate] = useState<string>('');
  const [isEditing, setIsEditing] = useState(false);

  const [showEditRequests, setShowEditRequests] = useState(false);

  useEffect(() => {
    if (datePreset === 'CUSTOM') return;
    const range = computePresetRange(datePreset);
    if (range) {
      setStartDate(range.start);
      setEndDate(range.end);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datePreset]);

  useEffect(() => {
    if (editListPreset === 'ALL') {
      setEditListStartDate('');
      setEditListEndDate('');
      return;
    }
    if (editListPreset === 'CUSTOM') return;
    const range = computePresetRange(editListPreset);
    if (range) {
      setEditListStartDate(range.start);
      setEditListEndDate(range.end);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editListPreset]);

  useEffect(() => {
    setGroupVisibleCounts({});
  }, [searchQuery, searchCurrentPeriodOnly, sellerFilter, paymentFilter, shopFilter, datePreset, startDate, endDate]);

  useEffect(() => {
    setEditListVisibleCount(SALES_PAGE_SIZE);
  }, [editListSearch, editListStatus, editListShopFilter, editListPreset, editListStartDate, editListEndDate]);

  useEffect(() => {
    if (!currentUser) return;
    if (document.visibilityState !== 'hidden') {
      void pullLatestNow(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id]);

  if (!currentUser) return null;
  if (
    !hasAdminAccess(currentUser) &&
    !currentUser.permissions?.canEditSales &&
    !currentUser.permissions?.canDeleteSales
  ) {
    return null;
  }

  const platformAdmin = isPlatformAdmin(currentUser);
  const shopAdmin = isShopAdmin(currentUser);
  const managedShopIds = getShopAdminShopIds(currentUser);
  const canEditSale = hasAdminAccess(currentUser) || currentUser.permissions?.canEditSales;
  const canVoidSale = hasAdminAccess(currentUser) || currentUser.permissions?.canDeleteSales;
  const canReturnSale =
    hasAdminAccess(currentUser) ||
    currentUser.permissions?.canDeleteSales ||
    currentUser.permissions?.canEditSales;
  const isAdmin = hasAdminAccess(currentUser);
  const scopedSaleReturnsCount = SalesService.getSaleReturns({}, currentUser).length;

  const refreshEditRequests = async () => {
    setIsRefreshing(true);
    try {
      const ok = await pullLatestNow(true);
      if (ok) {
        addToast({
          type: 'success',
          title: 'Refreshed',
          description: 'Latest sales & edit requests synced.',
        });
      } else {
        addToast({
          type: 'error',
          title: 'Refresh Failed',
          description: 'Could not reach cloud server right now.',
        });
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  const settings = dbState.settings;
  const allShops = dbState.shops || [];
  const shops = platformAdmin
    ? allShops
    : shopAdmin
      ? getAdminManagedShops(currentUser, allShops)
      : allShops.filter(s => (currentUser.assignedShopIds || []).includes(s.id));
  const sellers = dbState.users.filter(
    u =>
      u.role === 'SELLER' &&
      (platformAdmin ||
        !shopAdmin ||
        (u.assignedShopIds || []).some(sid =>
          (managedShopIds.length > 0 ? managedShopIds : currentUser.assignedShopIds || []).includes(sid)
        ))
  );
  const products = dbState.products || [];
  const salesById = new Map<string, Sale>((dbState.sales || []).map(s => [s.id, s]));
  const editRequests = SalesService.getSaleEditRequests(currentUser);
  const pendingRequests = editRequests.filter(
    r => r.status === 'PENDING' && salesById.get(r.saleId)?.status !== 'VOIDED'
  );
  const handledEditRequests = editRequests
    .filter(r => r.status === 'APPROVED' || r.status === 'REJECTED')
    .sort((a, b) => {
      const tA = new Date(a.reviewedAt || a.createdAt).getTime();
      const tB = new Date(b.reviewedAt || b.createdAt).getTime();
      return tB - tA;
    });

  const activePresetRange = datePreset === 'CUSTOM' ? null : computePresetRange(datePreset);
  const effectiveStartDate = datePreset === 'CUSTOM' ? startDate : activePresetRange?.start || startDate;
  const effectiveEndDate = datePreset === 'CUSTOM' ? endDate : activePresetRange?.end || endDate;
  const isSearchingAllDates = searchQuery.trim().length > 0 && !searchCurrentPeriodOnly;

  // ─────────────────────────────────────────────────────────────
  // Fetch sales (no date filter at the service level) and then
  // filter locally by ACCOUNTING DATE (sale.saleDate) so that
  // backdated sales correctly land in their accounting period.
  // This matches the mobile app behaviour.
  // ─────────────────────────────────────────────────────────────
  const sales = SalesService.getSales(
    {
      search: searchQuery,
      sellerId: sellerFilter === 'ALL' ? undefined : sellerFilter,
      paymentMethod: paymentFilter === 'ALL' ? undefined : (paymentFilter as any),
      status: 'COMPLETED',
      shopId: shopFilter === 'ALL' ? undefined : shopFilter,
      // Intentionally omit startDate/endDate — we filter by accounting date below.
    },
    currentUser
  )
    .filter(s => s.status !== 'VOIDED')
    .filter(s => {
      if (isSearchingAllDates) return true;
      const acctDate = getSaleAccountingDate(s);
      if (effectiveStartDate && acctDate < effectiveStartDate) return false;
      if (effectiveEndDate && acctDate > effectiveEndDate) return false;
      return true;
    })
    .sort((a, b) => {
      const da = getSaleAccountingDate(a);
      const db_ = getSaleAccountingDate(b);
      if (da !== db_) return db_.localeCompare(da);
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

  const totalVolume = sales.reduce(
    (sum, s) => (s.status === 'COMPLETED' ? sum + Number(s.total || 0) : sum),
    0
  );
  const totalProfit = sales.reduce(
    (sum, s) => (s.status === 'COMPLETED' ? sum + Number(s.grossProfit || 0) : sum),
    0
  );

  const isWeekDayView = datePreset === 'WEEK' && !isSearchingAllDates;
  const isMonthWeekView = datePreset === 'MONTH' && !isSearchingAllDates;

  const groupByMode: 'SHOP' | 'SELLER' | 'NONE' =
    platformAdmin && shopFilter === 'ALL'
      ? 'SHOP'
      : shopAdmin && !platformAdmin && sellerFilter === 'ALL'
        ? 'SELLER'
        : 'NONE';

  interface DateSubGroup {
    key: string;
    ymd: string;
    weekdayName: string;
    dateHuman: string;
    sales: Sale[];
    totalRevenue: number;
    totalProfit: number;
    completedCount: number;
    totalItemsCount: number;
  }

  interface SalesGroup {
    key: string;
    label: string;
    subLabel?: string;
    kind: 'SHOP' | 'SELLER' | 'SINGLE' | 'DAY' | 'WEEK';
    sales: Sale[];
    dateSubGroups?: DateSubGroup[];
    totalRevenue: number;
    totalProfit: number;
    completedCount: number;
    totalItemsCount: number;
  }

  const countProductsInSales = (list: Sale[]): number =>
    list.reduce((sum, s) => sum + (s.items || []).length, 0);

  const salesGroups: SalesGroup[] = (() => {
    if (sales.length === 0) return [];

    // 1. WEEK VIEW -> Group by Day (Monday, Tuesday, Wednesday...) capped at 6 per day + See More
    if (isWeekDayView) {
      const byDay = new Map<string, Sale[]>();
      for (const sale of sales) {
        const ymd = getSaleAccountingDate(sale);
        const bucket = byDay.get(ymd);
        if (bucket) bucket.push(sale);
        else byDay.set(ymd, [sale]);
      }

      return Array.from(byDay.entries())
        .sort(([ymdA], [ymdB]) => ymdA.localeCompare(ymdB))
        .map(([ymd, items]) => {
          let rev = 0;
          let prof = 0;
          let completedCount = 0;
          for (const s of items) {
            if (s.status === 'COMPLETED') {
              rev += Number(s.total || 0);
              prof += Number(s.grossProfit || 0);
              completedCount += 1;
            }
          }
          return {
            key: `day:${ymd}`,
            label: getWeekdayNameFromYMD(ymd),
            subLabel: formatYMDHuman(ymd),
            kind: 'DAY' as const,
            sales: items,
            totalRevenue: rev,
            totalProfit: prof,
            completedCount,
            totalItemsCount: countProductsInSales(items),
          };
        });
    }

    // 2. MONTH VIEW -> Arrange by Week (Week 1, Week 2...) and inside each Week show Dates
    if (isMonthWeekView) {
      const byWeek = new Map<
        string,
        {
          weekIndex: number;
          weekLabel: string;
          rangeText: string;
          items: Sale[];
          byDate: Map<string, Sale[]>;
        }
      >();

      for (const sale of sales) {
        const ymd = getSaleAccountingDate(sale);
        const wMeta = getMonthWeekMeta(ymd);
        let weekBucket = byWeek.get(wMeta.weekKey);
        if (!weekBucket) {
          weekBucket = {
            weekIndex: wMeta.weekIndex,
            weekLabel: wMeta.weekLabel,
            rangeText: wMeta.rangeText,
            items: [],
            byDate: new Map<string, Sale[]>(),
          };
          byWeek.set(wMeta.weekKey, weekBucket);
        }
        weekBucket.items.push(sale);
        const dayList = weekBucket.byDate.get(ymd);
        if (dayList) dayList.push(sale);
        else weekBucket.byDate.set(ymd, [sale]);
      }

      return Array.from(byWeek.entries())
        .sort(([keyA, a], [keyB, b]) => {
          if (a.weekIndex !== b.weekIndex) return a.weekIndex - b.weekIndex;
          return keyA.localeCompare(keyB);
        })
        .map(([weekKey, bucket]) => {
          let weekRev = 0;
          let weekProf = 0;
          let weekCompleted = 0;
          for (const s of bucket.items) {
            if (s.status === 'COMPLETED') {
              weekRev += Number(s.total || 0);
              weekProf += Number(s.grossProfit || 0);
              weekCompleted += 1;
            }
          }

          const dateSubGroups: DateSubGroup[] = Array.from(bucket.byDate.entries())
            .sort(([ymdA], [ymdB]) => ymdA.localeCompare(ymdB))
            .map(([ymd, dayItems]) => {
              let dayRev = 0;
              let dayProf = 0;
              let dayCompleted = 0;
              for (const s of dayItems) {
                if (s.status === 'COMPLETED') {
                  dayRev += Number(s.total || 0);
                  dayProf += Number(s.grossProfit || 0);
                  dayCompleted += 1;
                }
              }
              return {
                key: `week:${weekKey}:day:${ymd}`,
                ymd,
                weekdayName: getWeekdayNameFromYMD(ymd),
                dateHuman: formatYMDHuman(ymd),
                sales: dayItems,
                totalRevenue: dayRev,
                totalProfit: dayProf,
                completedCount: dayCompleted,
                totalItemsCount: countProductsInSales(dayItems),
              };
            });

          return {
            key: `week:${weekKey}`,
            label: bucket.weekLabel,
            subLabel: bucket.rangeText,
            kind: 'WEEK' as const,
            sales: bucket.items,
            dateSubGroups,
            totalRevenue: weekRev,
            totalProfit: weekProf,
            completedCount: weekCompleted,
            totalItemsCount: countProductsInSales(bucket.items),
          };
        });
    }

    if (groupByMode === 'SHOP') {
      const grouped = new Map<string, { label: string; items: Sale[] }>();
      for (const sale of sales) {
        const key = sale.shopId || sale.shopName || '__UNASSIGNED_SHOP__';
        const shopObj = shops.find(s => s.id === sale.shopId);
        const label = shopObj?.name || sale.shopName || 'Unassigned Shop';
        const bucket = grouped.get(key);
        if (bucket) bucket.items.push(sale);
        else grouped.set(key, { label, items: [sale] });
      }

      const shopOrderIndex = new Map<string, number>(shops.map((s, idx) => [s.id, idx]));
      return Array.from(grouped.entries())
        .sort(([keyA, a], [keyB, b]) => {
          const idxA = shopOrderIndex.has(keyA) ? (shopOrderIndex.get(keyA) as number) : 999999;
          const idxB = shopOrderIndex.has(keyB) ? (shopOrderIndex.get(keyB) as number) : 999999;
          if (idxA !== idxB) return idxA - idxB;
          return a.label.localeCompare(b.label);
        })
        .map(([key, bucket]) => {
          let rev = 0, prof = 0, completedCount = 0;
          for (const s of bucket.items) {
            if (s.status === 'COMPLETED') {
              rev += Number(s.total || 0);
              prof += Number(s.grossProfit || 0);
              completedCount += 1;
            }
          }
          return {
            key: `shop:${key}`,
            label: bucket.label,
            kind: 'SHOP' as const,
            sales: bucket.items,
            totalRevenue: rev,
            totalProfit: prof,
            completedCount,
            totalItemsCount: countProductsInSales(bucket.items),
          };
        });
    }

    if (groupByMode === 'SELLER') {
      const grouped = new Map<string, { label: string; items: Sale[] }>();
      for (const sale of sales) {
        const key = sale.sellerId || sale.sellerName || '__UNKNOWN_SELLER__';
        const sellerObj = sellers.find(u => u.id === sale.sellerId);
        const label = sellerObj?.name || sale.sellerName || 'Unknown Seller';
        const bucket = grouped.get(key);
        if (bucket) bucket.items.push(sale);
        else grouped.set(key, { label, items: [sale] });
      }

      const sellerOrderIndex = new Map<string, number>(sellers.map((u, idx) => [u.id, idx]));
      return Array.from(grouped.entries())
        .sort(([keyA, a], [keyB, b]) => {
          const idxA = sellerOrderIndex.has(keyA) ? (sellerOrderIndex.get(keyA) as number) : 999999;
          const idxB = sellerOrderIndex.has(keyB) ? (sellerOrderIndex.get(keyB) as number) : 999999;
          if (idxA !== idxB) return idxA - idxB;
          return a.label.localeCompare(b.label);
        })
        .map(([key, bucket]) => {
          let rev = 0, prof = 0, completedCount = 0;
          for (const s of bucket.items) {
            if (s.status === 'COMPLETED') {
              rev += Number(s.total || 0);
              prof += Number(s.grossProfit || 0);
              completedCount += 1;
            }
          }
          return {
            key: `seller:${key}`,
            label: bucket.label,
            kind: 'SELLER' as const,
            sales: bucket.items,
            totalRevenue: rev,
            totalProfit: prof,
            completedCount,
            totalItemsCount: countProductsInSales(bucket.items),
          };
        });
    }

    const label =
      shopFilter !== 'ALL'
        ? shops.find(s => s.id === shopFilter)?.name || 'Selected Shop'
        : sellerFilter !== 'ALL'
          ? sellers.find(s => s.id === sellerFilter)?.name || 'Selected Seller'
          : 'Transactions';
    return [
      {
        key: `single:${shopFilter}:${sellerFilter}`,
        label,
        kind: 'SINGLE' as const,
        sales,
        totalRevenue: totalVolume,
        totalProfit,
        completedCount: sales.filter(s => s.status === 'COMPLETED').length,
        totalItemsCount: countProductsInSales(sales),
      },
    ];
  })();

  const selectedShopName =
    shopFilter === 'ALL'
      ? shopAdmin && !platformAdmin
        ? shops.length === 1
          ? shops[0].name
          : 'All Managed Shops'
        : 'All Shops'
      : shops.find(s => s.id === shopFilter)?.name || 'Unknown Shop';

  const handleExecuteVoid = async () => {
    if (!voidingSale || !currentUser) return;
    if (!voidReason.trim()) {
      addToast({
        type: 'warning',
        title: 'Reason Required',
        description: 'Please provide a reason for cancelling this sale.',
      });
      return;
    }

    setIsVoiding(true);
    const res = await SalesService.voidSale(voidingSale.id, voidReason, currentUser);
    setIsVoiding(false);

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Sale Voided & Inventory Restored',
        description: `Receipt #${voidingSale.receiptNumber} marked voided. All product quantities were returned to stock.`,
      });
      setVoidingSale(null);
      setVoidReason('');
    } else {
      addToast({
        type: 'error',
        title: 'Void Failed',
        description: res.error || 'Could not void transaction.',
      });
    }
  };

  const openReturnSale = (sale: Sale) => {
    setReturningSale(sale);
    setReturnMode('ALL');
    const initialMap: Record<string, string> = {};
    for (const item of sale.items || []) {
      initialMap[item.id] = String(item.quantity);
    }
    setReturnQtyMap(initialMap);
    setReturnReason('');
    setReturnPaymentMethod(sale.paymentMethod || 'CASH');
  };

  const switchReturnMode = (mode: 'ALL' | 'PARTIAL') => {
    if (!returningSale) return;
    setReturnMode(mode);
    const nextMap: Record<string, string> = {};
    for (const item of returningSale.items || []) {
      nextMap[item.id] = mode === 'ALL' ? String(item.quantity) : '0';
    }
    setReturnQtyMap(nextMap);
  };

  const setItemReturnQty = (saleItemId: string, maxQty: number, nextRaw: string) => {
    if (nextRaw === '') {
      setReturnQtyMap(prev => ({ ...prev, [saleItemId]: '' }));
      return;
    }
    const parsed = Number(nextRaw);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, Math.min(maxQty, Number(parsed.toFixed(4))));
    setReturnQtyMap(prev => ({ ...prev, [saleItemId]: String(clamped) }));
  };

  const stepItemReturnQty = (saleItemId: string, maxQty: number, delta: number) => {
    const current = Number(returnQtyMap[saleItemId] || 0);
    const next = Math.max(0, Math.min(maxQty, Number((current + delta).toFixed(4))));
    setReturnQtyMap(prev => ({ ...prev, [saleItemId]: String(next) }));
  };

  const returnPreview = (() => {
    if (!returningSale) {
      return {
        selectedUnits: 0,
        selectedItemsCount: 0,
        refundAmount: 0,
        profitReversed: 0,
        remainingTotal: 0,
        isFullReturn: false,
        selections: [] as Array<{ saleItemId: string; productId: string; returnQty: number }>,
      };
    }

    const items = returningSale.items || [];
    let selectedUnits = 0;
    let selectedItemsCount = 0;
    let remainingSubtotal = 0;
    let remainingCost = 0;
    let hasRemaining = false;
    const selections: Array<{ saleItemId: string; productId: string; returnQty: number }> = [];

    for (const item of items) {
      const origQty = Number(item.quantity || 0);
      const rawQty = returnMode === 'ALL' ? origQty : Number(returnQtyMap[item.id] || 0);
      const retQty = Number.isFinite(rawQty) ? Math.max(0, Math.min(origQty, Number(rawQty.toFixed(4)))) : 0;
      const remQty = Math.max(0, Number((origQty - retQty).toFixed(4)));
      const origDiscount = Number(item.discount || 0);

      if (retQty > 0) {
        selectedUnits = Number((selectedUnits + retQty).toFixed(4));
        selectedItemsCount += 1;
        selections.push({
          saleItemId: item.id,
          productId: item.productId,
          returnQty: retQty,
        });
      }

      if (remQty > 0.0001) {
        hasRemaining = true;
        const remDiscount = origQty > 0 ? Number(((origDiscount * remQty) / origQty).toFixed(2)) : 0;
        const remTotal = Math.max(0, Number((remQty * Number(item.unitPrice || 0) - remDiscount).toFixed(2)));
        remainingSubtotal = Number((remainingSubtotal + remTotal).toFixed(2));
        remainingCost = Number((remainingCost + remQty * Number(item.purchasePrice || 0)).toFixed(2));
      }
    }

    const isFullReturn = selectedItemsCount > 0 && !hasRemaining;
    const oldSubtotal = Number(returningSale.subtotal || 0);
    const oldOrderDiscount = Number(returningSale.discount || 0);
    const oldTotal = Number(returningSale.total || 0);
    const oldGrossProfit = Number(returningSale.grossProfit || 0);

    if (selectedItemsCount === 0) {
      return {
        selectedUnits: 0,
        selectedItemsCount: 0,
        refundAmount: 0,
        profitReversed: 0,
        remainingTotal: oldTotal,
        isFullReturn: false,
        selections,
      };
    }

    if (isFullReturn) {
      return {
        selectedUnits,
        selectedItemsCount,
        refundAmount: Number(oldTotal.toFixed(2)),
        profitReversed: Number(oldGrossProfit.toFixed(2)),
        remainingTotal: 0,
        isFullReturn: true,
        selections,
      };
    }

    const newOrderDiscount =
      oldSubtotal > 0
        ? Math.min(remainingSubtotal, Number(((oldOrderDiscount * remainingSubtotal) / oldSubtotal).toFixed(2)))
        : 0;
    const remainingTotal = Number(Math.max(0, remainingSubtotal - newOrderDiscount).toFixed(2));
    const newGrossProfit = Number((remainingTotal - remainingCost).toFixed(2));
    return {
      selectedUnits,
      selectedItemsCount,
      refundAmount: Number(Math.max(0, oldTotal - remainingTotal).toFixed(2)),
      profitReversed: Number((oldGrossProfit - newGrossProfit).toFixed(2)),
      remainingTotal,
      isFullReturn: false,
      selections,
    };
  })();

  const handleConfirmReturn = async () => {
    if (!returningSale || !currentUser || isProcessingReturn) return;
    if (returnPreview.selections.length === 0 || returnPreview.selectedUnits <= 0) {
      addToast({
        type: 'warning',
        title: 'No Items Selected',
        description: 'Select at least one product unit to return.',
      });
      return;
    }
    if (!returnReason.trim()) {
      addToast({
        type: 'warning',
        title: 'Reason Required',
        description: 'Please enter a reason for this sales return.',
      });
      return;
    }

    setIsProcessingReturn(true);
    const res = await SalesService.returnSaleItems(
      {
        saleId: returningSale.id,
        selections: returnPreview.selections,
        reason: returnReason.trim(),
        paymentMethod: returnPaymentMethod,
      },
      currentUser
    );
    setIsProcessingReturn(false);

    if (res.success && res.saleReturn) {
      const ret = res.saleReturn;
      addToast({
        type: 'success',
        title:
          ret.returnType === 'FULL'
            ? 'Full Sale Returned & Restocked'
            : 'Product Unit Returned & Restocked',
        description: `${ret.returnNumber}: +${ret.totalReturnQty} unit(s) returned to stock. Refund: ${formatCurrency(ret.totalReturnAmount, settings.currencySymbol)}.`,
      });
      setReturningSale(null);
      setReturnReason('');
      setReturnQtyMap({});
    } else {
      addToast({
        type: 'error',
        title: 'Return Failed',
        description: res.error || 'Could not process sales return.',
      });
    }
  };

  const openEditSale = (sale: Sale) => {
    setEditingSale(sale);
    // Safely fallback to empty array to prevent crashing if sync missed items
    const items = sale.items || [];
    setEditItems(
      items.map(item => ({
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discount: item.discount || 0,
      }))
    );
    setEditReason('');
    setEditSaleDate(getSaleAccountingDate(sale));
  };

  const handleSaveEdit = async () => {
    if (!editingSale || !currentUser) return;

    // Validate date
    if (!editSaleDate || !/^\d{4}-\d{2}-\d{2}$/.test(editSaleDate)) {
      addToast({
        type: 'warning',
        title: 'Invalid Sale Date',
        description: 'Please select a valid sale date.',
      });
      return;
    }
    if (editSaleDate > getLocalTodayYMD()) {
      addToast({
        type: 'warning',
        title: 'Future Date Not Allowed',
        description: 'Sale date cannot be in the future.',
      });
      return;
    }

    setIsEditing(true);
    const originalDate = getSaleAccountingDate(editingSale);
    const dateChanged = originalDate !== editSaleDate;

    // SalesService.requestSaleEdit must accept newSaleDate and apply it on approval
    const result = await (SalesService.requestSaleEdit as any)(
      editingSale.id,
      editItems,
      editReason || 'Admin correction',
      currentUser,
      dateChanged ? editSaleDate : undefined
    );

    setIsEditing(false);

    if (result.success) {
      addToast({
        type: 'success',
        title: result.requiresApproval ? 'Edit Request Sent' : 'Sale Edited Successfully',
        description: result.requiresApproval
          ? `Your edit request has been sent for admin approval${dateChanged ? ' (including date change)' : ''}.`
          : `Receipt #${editingSale.receiptNumber} updated${dateChanged ? ` — date now ${formatYMDHuman(editSaleDate)}` : ''}. Stock recalculated.`,
      });
      setEditingSale(null);
      setEditItems([]);
      setEditReason('');
      setEditSaleDate('');
    } else {
      addToast({
        type: 'error',
        title: 'Edit Failed',
        description: result.error || 'Could not edit sale.',
      });
    }
  };

  const handleReviewRequest = async (request: SaleEditRequest, action: 'APPROVE' | 'REJECT') => {
    if (!currentUser) return;

    const reviewNote = action === 'REJECT' ? 'Rejected by admin' : undefined;
    const result = await SalesService.reviewSaleEdit(request.id, action, currentUser, reviewNote);

    if (result.success) {
      addToast({
        type: 'success',
        title: action === 'APPROVE' ? 'Edit Approved' : 'Edit Rejected',
        description:
          action === 'APPROVE'
            ? 'Sale edit approved. Stock and date recalculated.'
            : 'Sale edit request rejected.',
      });
    } else {
      addToast({
        type: 'error',
        title: 'Review Failed',
        description: result.error || 'Could not process review.',
      });
    }
  };

  const formatHumanDate = (ymd?: string) => {
    if (!ymd) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
    if (!m) return ymd;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const activePeriodMeta = (() => {
    const startLabel = formatHumanDate(effectiveStartDate);
    const endLabel = formatHumanDate(effectiveEndDate);
    const dateRangeText =
      startLabel && endLabel
        ? startLabel === endLabel
          ? startLabel
          : `${startLabel} to ${endLabel}`
        : startLabel || endLabel || 'All Dates';

    switch (datePreset) {
      case 'TODAY':
        return { periodKey: 'day' as const, shortLabel: 'Day', periodTitle: 'Daily Sales Report', periodLabel: 'Day (Today)', dateRangeText };
      case 'WEEK':
        return { periodKey: 'week' as const, shortLabel: 'Week', periodTitle: 'Weekly Sales Report', periodLabel: 'Week (Last 7 Days)', dateRangeText };
      case 'MONTH':
        return { periodKey: 'month' as const, shortLabel: 'Month', periodTitle: 'Monthly Sales Report', periodLabel: 'Month (This Month)', dateRangeText };
      case 'YEAR':
        return { periodKey: 'year' as const, shortLabel: 'Year', periodTitle: 'Yearly Sales Report', periodLabel: 'Year (This Year)', dateRangeText };
      case 'CUSTOM':
      default:
        return { periodKey: 'custom' as const, shortLabel: 'Custom', periodTitle: 'Custom Period Sales Report', periodLabel: 'Custom Range', dateRangeText };
    }
  })();

  const selectedSellerLabel =
    sellerFilter === 'ALL'
      ? 'All Sellers'
      : sellers.find(s => s.id === sellerFilter)?.name || 'Selected Seller';

  const selectedPaymentLabel =
    paymentFilter === 'ALL'
      ? 'All Payment Methods'
      : paymentFilter === 'MOBILE_MONEY'
        ? 'Mobile Money'
        : paymentFilter.charAt(0) + paymentFilter.slice(1).toLowerCase();

  const buildSalesPdfMeta = () => ({
    shopLabel: selectedShopName,
    startDate: isSearchingAllDates ? undefined : effectiveStartDate || undefined,
    endDate: isSearchingAllDates ? undefined : effectiveEndDate || undefined,
    periodKey: isSearchingAllDates ? 'search' : activePeriodMeta.periodKey,
    periodTitle: isSearchingAllDates ? 'Sales Search Report' : activePeriodMeta.periodTitle,
    periodLabel: isSearchingAllDates ? 'All Dates (Search)' : activePeriodMeta.periodLabel,
    dateRangeText: isSearchingAllDates ? 'All Dates' : activePeriodMeta.dateRangeText,
    sellerLabel: selectedSellerLabel,
    paymentLabel: selectedPaymentLabel,
    statusLabel: 'Completed',
    searchQuery: searchQuery.trim() || undefined,
    totalRevenue: totalVolume,
    totalProfit,
    products,
  });

  const handleDownloadPdf = async () => {
    if (isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const ok = await downloadSalesReportPdf(sales, settings, buildSalesPdfMeta());
      if (ok) {
        addToast({
          type: 'success',
          title: `${isSearchingAllDates ? 'Sales Search Report' : activePeriodMeta.periodTitle} Downloaded`,
          description: `Saved ${sales.length} transaction(s) for ${isSearchingAllDates ? 'All Dates (Search)' : `${activePeriodMeta.periodLabel} (${activePeriodMeta.dateRangeText})`}.`,
        });
      } else {
        addToast({ type: 'error', title: 'PDF Export Failed', description: 'Could not save sales PDF document on this device.' });
      }
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handlePrint = async () => {
    if (isPrinting) return;
    setIsPrinting(true);
    try {
      const res = await printSalesReportPdf(sales, settings, buildSalesPdfMeta());
      if (res.ok) {
        addToast({
          type: 'success',
          title: res.mode === 'fallback_download' ? 'Opened Sales PDF' : 'Print Dialog Opened',
          description:
            res.mode === 'fallback_download'
              ? 'Use the printer option in your PDF viewer to print.'
              : `Ready to print ${sales.length} transaction(s).`,
        });
      } else {
        addToast({ type: 'error', title: 'Print Failed', description: res.error || 'Could not open print dialog on this device.' });
      }
    } finally {
      setIsPrinting(false);
    }
  };

  const soldProductsSummaryRows: SoldProductSummaryRow[] = (() => {
    const productById = new Map<string, Product>(products.map(p => [p.id, p]));
    const getRemainingShopQty = (productId?: string): number => {
      if (!productId) return 0;
      const p = productById.get(productId);
      if (!p) return 0;
      return Math.max(0, Number(p.currentStock) || 0);
    };

    const agg = new Map<string, SoldProductSummaryRow>();
    for (const sale of sales) {
      if (sale.status !== 'COMPLETED') continue;
      for (const item of sale.items || []) {
        const qty = Number(item.quantity) || 0;
        if (qty <= 0) continue;
        const matchedProd = item.productId ? productById.get(item.productId) : undefined;
        const key = item.productId || `${sale.shopId || ''}::${(item.productName || '').trim().toLowerCase()}`;
        if (!agg.has(key)) {
          const baseName = (matchedProd?.name || item.productName || 'Unnamed Product').trim();
          const fullName =
            matchedProd?.variation && !baseName.toLowerCase().includes(matchedProd.variation.toLowerCase())
              ? `${baseName} (${matchedProd.variation})`
              : baseName;
          agg.set(key, {
            productName: fullName,
            totalRemained: getRemainingShopQty(item.productId),
            totalSold: 0,
            unit: matchedProd?.unit,
          });
        }
        const entry = agg.get(key)!;
        entry.totalSold = Number(((entry.totalSold || 0) + qty).toFixed(3));
      }
    }

    return Array.from(agg.values()).sort((a, b) =>
      a.productName.localeCompare(b.productName, undefined, { sensitivity: 'base' })
    );
  })();

  const buildSoldProductsPdfMeta = () => ({
    shopLabel: selectedShopName,
    startDate: isSearchingAllDates ? undefined : effectiveStartDate || undefined,
    endDate: isSearchingAllDates ? undefined : effectiveEndDate || undefined,
    periodKey: isSearchingAllDates ? 'search' : activePeriodMeta.periodKey,
    periodLabel: isSearchingAllDates ? 'All Dates (Search)' : activePeriodMeta.periodLabel,
    dateRangeText: isSearchingAllDates ? 'All Dates' : activePeriodMeta.dateRangeText,
    sellerLabel: selectedSellerLabel,
    paymentLabel: selectedPaymentLabel,
    searchQuery: searchQuery.trim() || undefined,
  });

  const handleDownloadSoldProductsPdf = async () => {
    if (isDownloadingSoldProductsPdf) return;
    setIsDownloadingSoldProductsPdf(true);
    try {
      const ok = await downloadSoldProductsSummaryPdf(soldProductsSummaryRows, settings, buildSoldProductsPdfMeta());
      if (ok) {
        addToast({
          type: 'success',
          title: `Sold Products PDF Downloaded (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`,
          description: `Exported ${soldProductsSummaryRows.length} unique sold product(s).`,
        });
      } else {
        addToast({ type: 'error', title: 'PDF Export Failed', description: 'Could not save Sold Products Summary PDF.' });
      }
    } finally {
      setIsDownloadingSoldProductsPdf(false);
    }
  };

  const handlePrintSoldProductsPdf = async () => {
    if (isPrintingSoldProductsPdf) return;
    setIsPrintingSoldProductsPdf(true);
    try {
      const res = await printSoldProductsSummaryPdf(soldProductsSummaryRows, settings, buildSoldProductsPdfMeta());
      if (res.ok) {
        addToast({
          type: 'success',
          title: res.mode === 'fallback_download' ? 'Opened Sold Products PDF' : 'Print Dialog Opened',
          description:
            res.mode === 'fallback_download'
              ? 'Use the printer icon in your PDF viewer to print.'
              : `Ready to print ${soldProductsSummaryRows.length} unique sold product(s).`,
        });
      } else {
        addToast({ type: 'error', title: 'Print Failed', description: res.error || 'Could not print Sold Products Summary.' });
      }
    } finally {
      setIsPrintingSoldProductsPdf(false);
    }
  };

  const handleDownloadSoldQtyPdf = async () => {
    if (isDownloadingSoldQtyPdf) return;
    setIsDownloadingSoldQtyPdf(true);
    try {
      const ok = await downloadSoldProductsSoldQtyPdf(soldProductsSummaryRows, settings, buildSoldProductsPdfMeta());
      if (ok) {
        addToast({
          type: 'success',
          title: `Sold Quantity PDF Downloaded (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`,
          description: `Exported ${soldProductsSummaryRows.length} unique sold product(s) with sold quantities.`,
        });
      } else {
        addToast({ type: 'error', title: 'PDF Export Failed', description: 'Could not save Sold Products & Sold Quantity PDF.' });
      }
    } finally {
      setIsDownloadingSoldQtyPdf(false);
    }
  };

  const handlePrintSoldQtyPdf = async () => {
    if (isPrintingSoldQtyPdf) return;
    setIsPrintingSoldQtyPdf(true);
    try {
      const res = await printSoldProductsSoldQtyPdf(soldProductsSummaryRows, settings, buildSoldProductsPdfMeta());
      if (res.ok) {
        addToast({
          type: 'success',
          title: res.mode === 'fallback_download' ? 'Opened Sold Quantity PDF' : 'Print Dialog Opened',
          description:
            res.mode === 'fallback_download'
              ? 'Use the printer icon in your PDF viewer to print.'
              : `Ready to print ${soldProductsSummaryRows.length} unique sold product(s) with sold quantities.`,
        });
      } else {
        addToast({ type: 'error', title: 'Print Failed', description: res.error || 'Could not print Sold Products & Sold Quantity.' });
      }
    } finally {
      setIsPrintingSoldQtyPdf(false);
    }
  };

  const handlePrintNoProfit = async () => {
    if (isPrintingNoProfit) return;
    setIsPrintingNoProfit(true);
    try {
      const res = await printSalesReportPdf(sales, settings, {
        ...buildSalesPdfMeta(),
        hideProfit: true,
      });
      if (res.ok) {
        addToast({
          type: 'success',
          title:
            res.mode === 'fallback_download'
              ? 'Opened Sales PDF (No Profit)'
              : 'Print Dialog Opened',
          description:
            res.mode === 'fallback_download'
              ? 'Use the printer option in your PDF viewer to print.'
              : `Ready to print ${sales.length} transaction(s) without profit.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Print Failed',
          description: res.error || 'Could not open print dialog on this device.',
        });
      }
    } finally {
      setIsPrintingNoProfit(false);
    }
  };

  const hasActiveFilters =
    searchQuery ||
    sellerFilter !== 'ALL' ||
    paymentFilter !== 'ALL' ||
    shopFilter !== 'ALL' ||
    datePreset !== 'TODAY' ||
    (datePreset === 'CUSTOM' && (startDate || endDate));

  const presets: { id: DatePreset; label: string; activeClass: string; idleClass: string }[] = [
    { id: 'TODAY', label: 'Day', activeClass: 'bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-500/30', idleClass: 'bg-blue-500/10 border-blue-500/30 text-blue-300 hover:bg-blue-500/20' },
    { id: 'WEEK', label: 'Week', activeClass: 'bg-emerald-600 border-emerald-500 text-white shadow-md shadow-emerald-500/30', idleClass: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20' },
    { id: 'MONTH', label: 'Month', activeClass: 'bg-violet-600 border-violet-500 text-white shadow-md shadow-violet-500/30', idleClass: 'bg-violet-500/10 border-violet-500/30 text-violet-300 hover:bg-violet-500/20' },
    { id: 'YEAR', label: 'Year', activeClass: 'bg-cyan-600 border-cyan-500 text-white shadow-md shadow-cyan-500/30', idleClass: 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300 hover:bg-cyan-500/20' },
    { id: 'CUSTOM', label: 'Custom', activeClass: 'bg-amber-500 border-amber-400 text-white shadow-md shadow-amber-500/30', idleClass: 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20' },
  ];

  const filteredHandledEdits = handledEditRequests.filter(req => {
    if (editListStatus !== 'ALL' && req.status !== editListStatus) return false;

    const sale = salesById.get(req.saleId);
    const reqShopId =
      sale?.shopId ||
      req.originalValues?.items?.[0]?.shopId ||
      req.newValues?.items?.[0]?.shopId ||
      '';

    if (editListShopFilter !== 'ALL' && reqShopId !== editListShopFilter) return false;

    // Filter edit-list by sale accounting date (saleDate, or fallback to createdAt)
    const targetDate = sale ? getSaleAccountingDate(sale) : (req.reviewedAt || req.createdAt).slice(0, 10);
    if (editListStartDate && targetDate < editListStartDate) return false;
    if (editListEndDate && targetDate > editListEndDate) return false;

    if (editListSearch.trim()) {
      const q = editListSearch.toLowerCase().trim();
      const details = formatSaleEditDetails(req, sale, settings.currencySymbol);
      const haystack = [
        details.receiptNumber,
        details.shopName,
        details.sellerName,
        req.requestedByName,
        req.reviewedByName || '',
        req.reason,
        req.reviewNote || '',
        req.status,
        ...details.productNames,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  // ─────────────────────────────────────────────────────────────
  // Edit List Full Page
  // ─────────────────────────────────────────────────────────────
  if (showEditListPage) {
    const approvedCount = filteredHandledEdits.filter(r => r.status === 'APPROVED').length;
    const rejectedCount = filteredHandledEdits.filter(r => r.status === 'REJECTED').length;
    const visibleEdits = filteredHandledEdits.slice(0, editListVisibleCount);
    const hasMoreEdits = editListVisibleCount < filteredHandledEdits.length;

    const editPeriodLabel =
      editListPreset === 'ALL'
        ? 'All Dates'
        : editListStartDate || editListEndDate
          ? `${editListStartDate || 'Start'} to ${editListEndDate || 'Today'}`
          : editListPreset;

    const editShopLabel =
      editListShopFilter === 'ALL'
        ? selectedShopName
        : shops.find(s => s.id === editListShopFilter)?.name || 'Selected Shop';

    const editStatusLabel =
      editListStatus === 'ALL'
        ? 'Approved & Rejected'
        : editListStatus === 'APPROVED'
          ? 'Approved Only'
          : 'Rejected Only';

    const handleDownloadEditListPdf = async () => {
      if (isDownloadingEditList) return;
      setIsDownloadingEditList(true);
      try {
        const ok = await downloadSaleEditsReportPdf(filteredHandledEdits, salesById, settings, {
          periodLabel: editPeriodLabel,
          statusLabel: editStatusLabel,
          shopLabel: editShopLabel,
        });
        if (ok) {
          addToast({
            type: 'success',
            title: 'Edit History PDF Downloaded',
            description: `Saved ${filteredHandledEdits.length} handled sale edit(s) to Downloads.`,
          });
        } else {
          addToast({ type: 'error', title: 'PDF Export Failed', description: 'Could not save sale edits PDF on this device.' });
        }
      } finally {
        setIsDownloadingEditList(false);
      }
    };

    const handlePrintEditList = async () => {
      if (isPrintingEdits) return;
      setIsPrintingEdits(true);
      try {
        const res = await printSaleEditsReportPdf(filteredHandledEdits, salesById, settings, {
          periodLabel: editPeriodLabel,
          statusLabel: editStatusLabel,
          shopLabel: editShopLabel,
        });
        if (res.ok) {
          addToast({
            type: 'success',
            title: res.mode === 'fallback_download' ? 'Opened Edit History PDF' : 'Print Dialog Opened',
            description:
              res.mode === 'fallback_download'
                ? 'Use the printer option in your PDF viewer to print.'
                : `Ready to print ${filteredHandledEdits.length} handled sale edit(s).`,
          });
        } else {
          addToast({ type: 'error', title: 'Print Failed', description: res.error || 'Could not open print dialog on this device.' });
        }
      } finally {
        setIsPrintingEdits(false);
      }
    };

    return (
      <div
        id="admin-sales-edit-list-page"
        className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setShowEditListPage(false)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight flex items-center gap-2">
                <ClipboardList className="w-5 h-5 text-violet-400 shrink-0" />
                <span className="truncate">Sale Edits History</span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                All approved and rejected sale edits handled by admin
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={refreshEditRequests}
              disabled={isRefreshing}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Refreshing' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={handlePrintEditList}
              disabled={isPrintingEdits}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/35 text-xs font-semibold shadow transition disabled:opacity-50"
            >
              {isPrintingEdits ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
              <span>{isPrintingEdits ? 'Printing...' : 'Print'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadEditListPdf}
              disabled={isDownloadingEditList}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow transition disabled:opacity-50"
            >
              {isDownloadingEditList ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>{isDownloadingEditList ? 'Generating...' : 'Download PDF'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 mb-4">
          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Total Handled</span>
            <span className="text-base font-bold text-violet-300 font-mono">{filteredHandledEdits.length}</span>
          </div>
          <div className="p-3 bg-slate-900 border border-emerald-500/20 rounded-xl">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Approved</span>
            <span className="text-base font-bold text-emerald-400 font-mono">{approvedCount}</span>
          </div>
          <div className="p-3 bg-slate-900 border border-rose-500/20 rounded-xl">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Rejected</span>
            <span className="text-base font-bold text-rose-400 font-mono">{rejectedCount}</span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 mb-4 space-y-2.5 text-xs">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={editListSearch}
              onChange={e => setEditListSearch(e.target.value)}
              placeholder="Search product name, seller, receipt, reason..."
              className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-violet-500"
            />
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
            <button
              type="button"
              onClick={() => setEditListPreset('ALL')}
              className={`py-2 rounded-lg border text-[11px] font-semibold transition ${
                editListPreset === 'ALL'
                  ? 'bg-slate-700 border-slate-500 text-white'
                  : 'bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-800'
              }`}
            >
              All Dates
            </button>
            {presets.map(p => {
              const isActive = editListPreset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setEditListPreset(p.id);
                    if (p.id === 'CUSTOM') setEditListCalendarOpenTrigger(c => c + 1);
                  }}
                  className={`py-2 rounded-lg border text-[11px] font-semibold transition ${
                    isActive ? p.activeClass : p.idleClass
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {editListPreset === 'CUSTOM' && (
            <CustomDateRangeCalendar
              startDate={editListStartDate}
              endDate={editListEndDate}
              onChangeStartDate={setEditListStartDate}
              onChangeEndDate={setEditListEndDate}
              openTrigger={editListCalendarOpenTrigger}
              accent="violet"
            />
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 flex-1 min-w-[210px]">
              {(['ALL', 'APPROVED', 'REJECTED'] as const).map(st => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setEditListStatus(st)}
                  className={`flex-1 py-2 px-2.5 rounded-lg border text-[11px] font-semibold transition ${
                    editListStatus === st
                      ? st === 'APPROVED'
                        ? 'bg-emerald-600 border-emerald-500 text-white'
                        : st === 'REJECTED'
                          ? 'bg-rose-600 border-rose-500 text-white'
                          : 'bg-violet-600 border-violet-500 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {st === 'ALL' ? 'All Status' : st === 'APPROVED' ? 'Approved' : 'Rejected'}
                </button>
              ))}
            </div>

            {(platformAdmin || shops.length > 1) && (
              <select
                value={editListShopFilter}
                onChange={e => setEditListShopFilter(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-violet-500"
              >
                <option value="ALL">🏪 All Shops</option>
                {shops.map(s => (
                  <option key={s.id} value={s.id}>
                    🏪 {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          {filteredHandledEdits.length === 0 ? (
            <div className="py-12 text-center text-slate-500">
              <ClipboardList className="w-8 h-8 mx-auto mb-2 opacity-40" />
              <p className="text-xs">No approved or rejected sale edits found.</p>
            </div>
          ) : (
            <>
              <div className="md:hidden divide-y divide-slate-800/80">
                {visibleEdits.map(req => {
                  const sale = salesById.get(req.saleId);
                  const details = formatSaleEditDetails(req, sale, settings.currencySymbol);
                  const isApproved = req.status === 'APPROVED';
                  const originalDate = sale ? getSaleAccountingDate(sale) : '';
                  const dateChange =
                    req.newSaleDate && req.newSaleDate !== req.originalSaleDate
                      ? { from: req.originalSaleDate, to: req.newSaleDate }
                      : null;

                  return (
                    <div key={req.id} className="p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-white text-xs">#{details.receiptNumber}</span>
                            <span className="px-1.5 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-800/50 text-[10px] font-semibold">
                              🏪 {details.shopName}
                            </span>
                          </div>
                          <p className="text-[11px] font-semibold text-slate-200 mt-1">Seller: {details.sellerName}</p>
                          <p className="text-[10px] font-mono text-slate-400">
                            Sold: {originalDate ? formatYMDHuman(originalDate) : '—'}
                          </p>
                          <p className="text-[10px] font-mono text-slate-500">
                            {formatDateTime(req.reviewedAt || req.createdAt)}
                            {req.reviewedByName ? ` • By ${req.reviewedByName}` : ''}
                          </p>
                        </div>

                        <span
                          className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            isApproved
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                          }`}
                        >
                          {req.status}
                        </span>
                      </div>

                      {dateChange && (
                        <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[10px]">
                          <Calendar className="w-3 h-3 text-amber-400 shrink-0" />
                          <span className="text-slate-400">Date:</span>
                          <span className="font-mono text-rose-300 line-through">{formatYMDHuman(dateChange.from)}</span>
                          <span className="text-slate-500">→</span>
                          <span className="font-mono text-amber-300 font-bold">{formatYMDHuman(dateChange.to)}</span>
                        </div>
                      )}

                      <div>
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold block mb-1">Product Name(s)</span>
                        <div className="flex flex-wrap gap-1">
                          {details.productNames.map((name, i) => (
                            <span key={i} className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[11px] text-slate-100 font-medium">
                              {name}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="bg-slate-950/70 p-2.5 rounded-lg border border-slate-800 space-y-1">
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold block">Changes</span>
                        {details.changes.map((c, idx) => (
                          <div
                            key={idx}
                            className={`text-[11px] ${
                              c.kind === 'added'
                                ? 'text-emerald-400'
                                : c.kind === 'removed'
                                  ? 'text-rose-400'
                                  : c.kind === 'total'
                                    ? 'text-blue-300 font-bold pt-1 border-t border-slate-800'
                                    : 'text-amber-300'
                            }`}
                          >
                            <span className="font-semibold">{c.label}:</span> {c.detail}
                          </div>
                        ))}
                      </div>

                      <div className="text-xs text-slate-300 bg-slate-950/40 p-2 rounded-lg border border-slate-800/70">
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold block mb-0.5">Reason</span>
                        <p>{req.reason || 'No reason provided'}</p>
                        {req.reviewNote && <p className="text-[10px] text-slate-400 mt-1">Admin Note: {req.reviewNote}</p>}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                      <th className="py-3 px-4 font-semibold">Sale Date</th>
                      <th className="py-3 px-4 font-semibold">Date & Receipt</th>
                      <th className="py-3 px-4 font-semibold">Product Name</th>
                      <th className="py-3 px-4 font-semibold">Seller Name</th>
                      <th className="py-3 px-4 text-center font-semibold">Status</th>
                      <th className="py-3 px-4 font-semibold">Changes</th>
                      <th className="py-3 px-4 font-semibold">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {visibleEdits.map(req => {
                      const sale = salesById.get(req.saleId);
                      const details = formatSaleEditDetails(req, sale, settings.currencySymbol);
                      const isApproved = req.status === 'APPROVED';
                      const originalDate = sale ? getSaleAccountingDate(sale) : '';
                      const dateChange =
                        req.newSaleDate && req.newSaleDate !== req.originalSaleDate
                          ? { from: req.originalSaleDate, to: req.newSaleDate }
                          : null;

                      return (
                        <tr key={req.id} className="hover:bg-slate-850/60 transition align-top">
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-mono text-xs text-slate-200">{originalDate ? formatYMDHuman(originalDate) : '—'}</div>
                            {dateChange && (
                              <div className="mt-1 flex items-center gap-1 text-[10px]">
                                <span className="text-rose-300 line-through font-mono">{formatYMDHuman(dateChange.from)}</span>
                                <span className="text-slate-500">→</span>
                                <span className="text-amber-300 font-mono font-bold">{formatYMDHuman(dateChange.to)}</span>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-mono font-bold text-white">#{details.receiptNumber}</div>
                            <div className="text-[11px] text-slate-400 mt-0.5">{formatDateTime(req.reviewedAt || req.createdAt)}</div>
                            <span className="inline-block mt-1 px-2 py-0.5 rounded bg-blue-950/70 text-blue-300 border border-blue-800/50 text-[10px] font-semibold">
                              🏪 {details.shopName}
                            </span>
                          </td>
                          <td className="py-3 px-4 max-w-xs">
                            <div className="flex flex-wrap gap-1">
                              {details.productNames.map((name, i) => (
                                <span key={i} className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700/70 text-[11px] text-slate-100 font-medium">
                                  {name}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-200">{details.sellerName}</div>
                            {req.reviewedByName && (
                              <div className="text-[10px] text-slate-500 mt-0.5">Handled by: {req.reviewedByName}</div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span
                              className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                                isApproved
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                              }`}
                            >
                              {req.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 max-w-sm">
                            <div className="space-y-1">
                              {details.changes.map((c, idx) => (
                                <div
                                  key={idx}
                                  className={`text-[11px] ${
                                    c.kind === 'added'
                                      ? 'text-emerald-400'
                                      : c.kind === 'removed'
                                        ? 'text-rose-400'
                                        : c.kind === 'total'
                                          ? 'text-blue-300 font-bold pt-1 border-t border-slate-800/80'
                                          : 'text-amber-300'
                                  }`}
                                >
                                  <span className="font-semibold">{c.label}:</span> {c.detail}
                                </div>
                              ))}
                            </div>
                          </td>
                          <td className="py-3 px-4 max-w-xs text-slate-300">
                            <p>{req.reason || 'No reason provided'}</p>
                            {req.reviewNote && <p className="text-[10px] text-slate-500 mt-1">Note: {req.reviewNote}</p>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {(filteredHandledEdits.length > SALES_PAGE_SIZE || editListVisibleCount > SALES_PAGE_SIZE) && (
                <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-slate-800 bg-slate-950/60 text-xs">
                  <span className="text-slate-400">
                    Showing {visibleEdits.length} of {filteredHandledEdits.length} edits
                  </span>
                  <div className="flex items-center gap-2">
                    {editListVisibleCount > SALES_PAGE_SIZE && (
                      <button
                        type="button"
                        onClick={() => setEditListVisibleCount(SALES_PAGE_SIZE)}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold transition"
                      >
                        Show Less
                      </button>
                    )}
                    {hasMoreEdits && (
                      <button
                        type="button"
                        onClick={() => setEditListVisibleCount(prev => prev + SALES_PAGE_SIZE)}
                        className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-semibold transition"
                      >
                        See More (+{Math.min(SALES_PAGE_SIZE, filteredHandledEdits.length - visibleEdits.length)})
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
  // Main Admin Sales page
  // ─────────────────────────────────────────────────────────────
  return (
    <div
      id="admin-sales-view"
      className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-6"
    >
      <div className="flex flex-col gap-3 mb-5 pb-4 border-b border-slate-800">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">Sales & Transactions</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Audit store sales, filter by cashier or payment gateway, and manage voiding
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            <button
              type="button"
              id="sales-open-return-list-btn"
              onClick={() => setActiveTab('sales_returns')}
              className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/40 text-xs font-semibold transition active:scale-95"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Return List</span>
              <span className="px-1.5 py-0.5 rounded-full bg-amber-500/25 text-[10px] font-bold">
                {scopedSaleReturnsCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setShowEditListPage(true)}
              className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-600/20 hover:bg-violet-600 text-violet-300 hover:text-white border border-violet-500/40 text-xs font-semibold transition active:scale-95"
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>Edit List</span>
              <span className="px-1.5 py-0.5 rounded-full bg-violet-500/30 text-[10px] font-bold">
                {handledEditRequests.length}
              </span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Completed Rev</span>
            <span className="text-sm font-bold text-emerald-400 font-mono">
              {formatCurrency(totalVolume, settings.currencySymbol)}
            </span>
          </div>
          <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl">
            <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">Gross Profit</span>
            <span className="text-sm font-bold text-blue-400 font-mono">
              {formatCurrency(totalProfit, settings.currencySymbol)}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <button
            onClick={handlePrint}
            disabled={isPrinting}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/35 text-xs font-semibold shadow transition disabled:opacity-50"
          >
            {isPrinting ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Printer className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">
              {isPrinting ? 'Printing...' : `Print (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`}
            </span>
          </button>
          <button
            onClick={handleDownloadPdf}
            disabled={isDownloadingPdf}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-semibold shadow transition disabled:opacity-50"
          >
            {isDownloadingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Download className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">
              {isDownloadingPdf ? 'Generating...' : `Download PDF (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`}
            </span>
          </button>
          <button
            id="sales-print-no-profit-btn"
            type="button"
            onClick={handlePrintNoProfit}
            disabled={isPrintingNoProfit}
            title="Print sales document showing sold products and prices without profit"
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-amber-600/20 hover:bg-amber-600 text-amber-300 hover:text-white border border-amber-500/35 text-xs font-semibold shadow transition disabled:opacity-50"
          >
            {isPrintingNoProfit ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Printer className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">
              {isPrintingNoProfit
                ? 'Printing...'
                : `Print No Profit (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`}
            </span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            id="sales-sold-products-pdf-btn"
            type="button"
            onClick={handleDownloadSoldProductsPdf}
            disabled={isDownloadingSoldProductsPdf}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600 active:bg-emerald-700 text-emerald-300 hover:text-white border border-emerald-500/40 text-xs font-semibold shadow transition disabled:opacity-50"
          >
            <Package className="w-3.5 h-3.5 shrink-0" />
            {isDownloadingSoldProductsPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Download className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">
              {isDownloadingSoldProductsPdf
                ? 'Saving Sold Products PDF...'
                : `Sold Products PDF (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`}
            </span>
            <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/25 text-[10px] font-mono font-bold shrink-0">
              {soldProductsSummaryRows.length}
            </span>
          </button>

          <button
            id="sales-sold-products-print-btn"
            type="button"
            onClick={handlePrintSoldProductsPdf}
            disabled={isPrintingSoldProductsPdf}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-teal-600/20 hover:bg-teal-600 active:bg-teal-700 text-teal-300 hover:text-white border border-teal-500/40 text-xs font-semibold shadow transition disabled:opacity-50"
          >
            {isPrintingSoldProductsPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Printer className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">
              {isPrintingSoldProductsPdf
                ? 'Printing Sold Products...'
                : `Print Sold Products (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`}
            </span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            id="sales-sold-qty-pdf-btn"
            type="button"
            onClick={handleDownloadSoldQtyPdf}
            disabled={isDownloadingSoldQtyPdf}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-sky-600/20 hover:bg-sky-600 active:bg-sky-700 text-sky-300 hover:text-white border border-sky-500/40 text-xs font-semibold shadow transition disabled:opacity-50"
          >
            <Package className="w-3.5 h-3.5 shrink-0" />
            {isDownloadingSoldQtyPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Download className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">
              {isDownloadingSoldQtyPdf
                ? 'Saving Sold Qty PDF...'
                : `Sold Products & Qty PDF (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`}
            </span>
            <span className="px-1.5 py-0.5 rounded-full bg-sky-500/25 text-[10px] font-mono font-bold shrink-0">
              {soldProductsSummaryRows.length}
            </span>
          </button>

          <button
            id="sales-sold-qty-print-btn"
            type="button"
            onClick={handlePrintSoldQtyPdf}
            disabled={isPrintingSoldQtyPdf}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600 active:bg-indigo-700 text-indigo-300 hover:text-white border border-indigo-500/40 text-xs font-semibold shadow transition disabled:opacity-50"
          >
            {isPrintingSoldQtyPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Printer className="w-3.5 h-3.5 shrink-0" />}
            <span className="truncate">
              {isPrintingSoldQtyPdf
                ? 'Printing Sold Qty...'
                : `Print Sold Products & Qty (${isSearchingAllDates ? 'Search' : activePeriodMeta.shortLabel})`}
            </span>
          </button>
        </div>
      </div>

      {/* Pending Edit Requests */}
      {canEditSale && (
        <div className="mb-4 p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-xl">
          <div className="flex items-center justify-between mb-2.5 gap-2 flex-wrap">
            <h3 className="text-xs sm:text-sm font-bold text-amber-300 flex items-center gap-2">
              <Clock className="w-4 h-4" />
              Pending Edit Requests ({pendingRequests.length})
            </h3>
            <div className="flex items-center gap-2">
              <button
                onClick={refreshEditRequests}
                disabled={isRefreshing}
                className="flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 active:text-blue-200 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                {isRefreshing ? 'Refreshing' : 'Refresh'}
              </button>
              <button
                onClick={() => setShowEditRequests(!showEditRequests)}
                className="text-xs text-slate-400 hover:text-white transition"
              >
                {showEditRequests ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          {showEditRequests && pendingRequests.length > 0 && (
            <div className="space-y-2.5">
              {pendingRequests.map(request => {
                const requestSale = dbState.sales.find(s => s.id === request.saleId);
                const soldYmd = requestSale
                  ? getSaleAccountingDate(requestSale)
                  : request.originalSaleDate;
                const soldDateObj = soldYmd
                  ? parseYMDLocal(soldYmd)
                  : requestSale?.createdAt
                    ? new Date(requestSale.createdAt)
                    : null;
                const createdObj = requestSale?.createdAt ? new Date(requestSale.createdAt) : null;
                const isValidSoldDate = Boolean(soldDateObj && !Number.isNaN(soldDateObj.getTime()));

                let soldDayTag = '';
                let soldDateReadable = '';
                let soldTimeReadable = '';
                if (isValidSoldDate && soldDateObj) {
                  soldDateReadable = soldDateObj.toLocaleDateString(undefined, {
                    weekday: 'short',
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  });
                  if (createdObj && !Number.isNaN(createdObj.getTime())) {
                    soldTimeReadable = createdObj.toLocaleTimeString(undefined, {
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                  }
                  const todayStart = new Date();
                  todayStart.setHours(0, 0, 0, 0);
                  const soldDayStart = new Date(soldDateObj);
                  soldDayStart.setHours(0, 0, 0, 0);
                  const diffDays = Math.round(
                    (todayStart.getTime() - soldDayStart.getTime()) / 86400000
                  );
                  if (diffDays === 0) soldDayTag = 'Today';
                  else if (diffDays === 1) soldDayTag = 'Yesterday';
                  else if (diffDays > 1) soldDayTag = `${diffDays} days ago`;
                }

                // Combine original & requested products preserving order
                const origItems = request.originalValues?.items || [];
                const newItems = request.newValues?.items || [];
                const origByProduct = new Map(origItems.map(it => [it.productId, it]));
                const newByProduct = new Map(newItems.map(it => [it.productId, it]));
                const orderedProductIds = Array.from(
                  new Set([
                    ...origItems.map(it => it.productId),
                    ...newItems.map(it => it.productId),
                  ])
                );

                const totalDiff =
                  (request.newValues?.total || 0) - (request.originalValues?.total || 0);
                const hasDateChange = Boolean(
                  request.newSaleDate &&
                    request.originalSaleDate &&
                    request.newSaleDate !== request.originalSaleDate
                );
                const canApproveThisRequest =
                  isAdmin &&
                  (platformAdmin ||
                    (!!requestSale?.shopId && managedShopIds.includes(requestSale.shopId)));

                return (
                  <div
                    key={request.id}
                    className="p-3.5 bg-slate-950 rounded-xl border border-slate-800 shadow-sm space-y-3"
                  >
                    {/* Top Meta: Requester, Receipt, Shop & Requested Timestamp */}
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-white text-xs">
                          <UserIcon className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>{request.requestedByName}</span>
                        </span>
                        {requestSale?.receiptNumber && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700/80 text-[10px] font-mono text-slate-300">
                            <Receipt className="w-3 h-3 text-blue-400" />
                            #{requestSale.receiptNumber}
                          </span>
                        )}
                        {requestSale?.shopName && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/10 border border-blue-500/25 text-[10px] font-semibold text-blue-300">
                            <Store className="w-3 h-3 shrink-0" />
                            {requestSale.shopName}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-500 font-mono">
                        Requested: {formatDateTime(request.createdAt)}
                      </span>
                    </div>

                    {/* Prominent Sold Date Strip */}
                    <div className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-2 rounded-lg bg-slate-900/90 border border-slate-800/90">
                      <div className="flex items-center gap-2 text-xs flex-wrap">
                        <Calendar className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        <span className="text-slate-400 font-medium">Sold On:</span>
                        {isValidSoldDate ? (
                          <span className="text-white font-semibold">
                            {soldDateReadable}
                            {soldTimeReadable && (
                              <span className="text-slate-400 font-mono font-normal">
                                {' '}• {soldTimeReadable}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-slate-400 italic">Original sale date unavailable</span>
                        )}
                        {hasDateChange && request.originalSaleDate && request.newSaleDate && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-amber-300 ml-1">
                            <span>• Change to:</span>
                            <span className="line-through text-rose-300 font-mono">
                              {formatYMDHuman(request.originalSaleDate)}
                            </span>
                            <span>→</span>
                            <strong className="font-mono">{formatYMDHuman(request.newSaleDate)}</strong>
                          </span>
                        )}
                      </div>
                      {soldDayTag && (
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                            soldDayTag === 'Today'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                          }`}
                        >
                          {soldDayTag}
                        </span>
                      )}
                    </div>

                    {/* Requested Products List */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400 px-0.5">
                        <span className="flex items-center gap-1.5">
                          <Package className="w-3.5 h-3.5 text-amber-400" />
                          <span>Products in Request ({orderedProductIds.length})</span>
                        </span>
                        <span className="font-mono text-slate-500">
                          {origItems.length} → {newItems.length} item{newItems.length === 1 ? '' : 's'}
                        </span>
                      </div>

                      <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800/90 bg-slate-900/50 overflow-hidden">
                        {orderedProductIds.map(pid => {
                          const orig = origByProduct.get(pid);
                          const next = newByProduct.get(pid);
                          const catalogProd = dbState.products.find(p => p.id === pid);
                          const prodName =
                            next?.productName ||
                            orig?.productName ||
                            catalogProd?.name ||
                            'Unknown Product';
                          const variation = (catalogProd as any)?.variation;
                          const isAdded = !orig && !!next;
                          const isRemoved = !!orig && !next;
                          const isModified =
                            !!orig &&
                            !!next &&
                            (orig.quantity !== next.quantity ||
                              orig.unitPrice !== next.unitPrice ||
                              orig.total !== next.total);

                          return (
                            <div
                              key={pid}
                              className="px-2.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                            >
                              <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                                <span className="font-semibold text-white truncate max-w-full">
                                  {prodName}
                                </span>
                                {variation && (
                                  <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-300 text-[10px]">
                                    {variation}
                                  </span>
                                )}
                                {isAdded && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold uppercase">
                                    Added
                                  </span>
                                )}
                                {isRemoved && (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[10px] font-bold uppercase">
                                    Removed
                                  </span>
                                )}
                                {isModified && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[10px] font-bold uppercase">
                                    Edited
                                  </span>
                                )}
                              </div>

                              <div className="text-[11px] font-mono shrink-0 flex items-center gap-1.5 flex-wrap">
                                {isAdded && next && (
                                  <span className="text-emerald-300 font-semibold">
                                    {next.quantity} × {formatCurrency(next.unitPrice, settings.currencySymbol)}
                                  </span>
                                )}
                                {isRemoved && orig && (
                                  <span className="text-rose-300 line-through">
                                    {orig.quantity} × {formatCurrency(orig.unitPrice, settings.currencySymbol)}
                                  </span>
                                )}
                                {orig && next && (
                                  <>
                                    <span className="text-slate-400">
                                      {orig.quantity} × {formatCurrency(orig.unitPrice, settings.currencySymbol)}
                                    </span>
                                    {isModified && (
                                      <>
                                        <span className="text-slate-600">→</span>
                                        <span className="text-amber-300 font-semibold">
                                          {next.quantity} × {formatCurrency(next.unitPrice, settings.currencySymbol)}
                                        </span>
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Reason & Total Summary */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div className="px-2.5 py-2 rounded-lg bg-slate-900/60 border border-slate-800/80">
                        <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-0.5">
                          Reason
                        </span>
                        <p className="text-slate-200 text-xs leading-snug">{request.reason}</p>
                      </div>

                      <div className="px-2.5 py-2 rounded-lg bg-slate-900/60 border border-slate-800/80 flex flex-col justify-center">
                        <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-0.5">
                          Sale Total Change
                        </span>
                        <div className="flex items-center gap-1.5 flex-wrap font-mono text-xs">
                          <span className="text-slate-400">
                            {formatCurrency(request.originalValues.total, settings.currencySymbol)}
                          </span>
                          <span className="text-slate-600">→</span>
                          <span className="text-white font-bold">
                            {formatCurrency(request.newValues.total, settings.currencySymbol)}
                          </span>
                          {totalDiff !== 0 && (
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                totalDiff > 0
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-300'
                              }`}
                            >
                              {totalDiff > 0 ? '+' : ''}
                              {formatCurrency(totalDiff, settings.currencySymbol)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Approve / Reject Actions */}
                    {canApproveThisRequest && (
                      <div className="flex gap-2 pt-1">
                        <button
                          onClick={() => handleReviewRequest(request, 'APPROVE')}
                          className="flex-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-semibold transition flex items-center justify-center gap-1.5"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Approve Edit
                        </button>
                        <button
                          onClick={() => handleReviewRequest(request, 'REJECT')}
                          className="flex-1 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-semibold transition flex items-center justify-center gap-1.5"
                        >
                          <X className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {showEditRequests && pendingRequests.length === 0 && (
            <div className="p-3 text-center text-slate-500 text-xs">No pending edit requests.</div>
          )}
        </div>
      )}

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 mb-4 space-y-2.5 text-xs">
        <div className="space-y-1.5">
          <div className="relative">
            <Search className="w-4 h-4 text-blue-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search any sale: receipt #, product, SKU, seller, shop, amount, payment, date..."
              className="w-full bg-slate-950 border border-slate-700/90 hover:border-slate-600 focus:border-blue-500 rounded-xl pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {searchQuery.trim() && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-blue-500/10 border border-blue-500/25 text-[11px]">
              <span className="text-blue-200 truncate">
                {isSearchingAllDates ? (
                  <>Searching <strong className="text-white">all dates</strong> • <strong className="text-blue-300">{sales.length}</strong> {sales.length === 1 ? 'sale' : 'sales'} found</>
                ) : (
                  <>Searching <strong className="text-white">{activePeriodMeta.shortLabel}</strong> only • <strong className="text-blue-300">{sales.length}</strong> {sales.length === 1 ? 'sale' : 'sales'} found</>
                )}
              </span>
              <button
                type="button"
                onClick={() => setSearchCurrentPeriodOnly(prev => !prev)}
                className="shrink-0 px-2 py-0.5 rounded-md bg-blue-600/25 hover:bg-blue-600/40 text-blue-200 font-semibold text-[10px] transition"
              >
                {isSearchingAllDates ? `Limit to ${activePeriodMeta.shortLabel}` : 'Search All Dates'}
              </button>
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center gap-1.5 mb-2">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            <span className="text-slate-400 text-[11px] font-semibold uppercase tracking-wider">Period</span>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {presets.map(p => {
              const isActive = datePreset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setDatePreset(p.id);
                    if (p.id === 'CUSTOM') setCustomCalendarOpenTrigger(c => c + 1);
                  }}
                  className={`py-2 rounded-lg border text-[11px] font-semibold transition active:scale-95 ${
                    isActive ? p.activeClass : p.idleClass
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        {datePreset === 'CUSTOM' && (
          <CustomDateRangeCalendar
            startDate={startDate}
            endDate={endDate}
            onChangeStartDate={setStartDate}
            onChangeEndDate={setEndDate}
            openTrigger={customCalendarOpenTrigger}
            accent="amber"
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <select
            value={shopFilter}
            onChange={e => setShopFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">
              🏪 {shopAdmin && !platformAdmin ? (shops.length === 1 ? shops[0].name : 'All Managed Shops') : 'All Shops'}
            </option>
            {(platformAdmin || shops.length > 1) &&
              shops.map(s => (
                <option key={s.id} value={s.id}>
                  🏪 {s.name}
                </option>
              ))}
          </select>

          <select
            value={sellerFilter}
            onChange={e => setSellerFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">All Sellers</option>
            {sellers.map(s => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            value={paymentFilter}
            onChange={e => setPaymentFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">All Payment Methods</option>
            <option value="CASH">Cash</option>
            <option value="CARD">Card</option>
            <option value="MOBILE_MONEY">Mobile Money</option>
            <option value="BANK">Bank</option>
            <option value="OTHER">Other</option>
          </select>
        </div>

        {hasActiveFilters && (
          <button
            onClick={() => {
              setSearchQuery('');
              setSearchCurrentPeriodOnly(false);
              setSellerFilter('ALL');
              setPaymentFilter('ALL');
              setShopFilter('ALL');
              setDatePreset('TODAY');
            }}
            className="w-full px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-300 font-semibold transition text-xs"
          >
            Reset Filters
          </button>
        )}
      </div>

      <div className="space-y-4">
        {salesGroups.length === 0 ? (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl py-12 text-center text-slate-500">
            <Receipt className="w-8 h-8 mx-auto mb-2 opacity-40" />
            <p className="text-xs">No transaction records found.</p>
          </div>
        ) : (
          salesGroups.map(group => {
            const pageSize = group.kind === 'DAY' ? WEEK_DAY_PAGE_SIZE : SALES_PAGE_SIZE;

            const renderMobileSaleCard = (sale: Sale) => {
              const isVoided = sale.status === 'VOIDED';
              const saleDate = getSaleAccountingDate(sale);
              const isBackdated = saleDate !== (sale.createdAt ? sale.createdAt.slice(0, 10) : '');

              return (
                <div key={sale.id} className={`p-3.5 space-y-2.5 ${isVoided ? 'opacity-65' : ''}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-white text-xs">#{sale.receiptNumber}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold ${
                            !isVoided
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                          }`}
                        >
                          {sale.status}
                        </span>
                        {isBackdated && (
                          <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                            Backdated
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                        Sold: {formatYMDHuman(saleDate)} • Recorded {formatDateTime(sale.createdAt)}
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="font-mono font-bold text-white text-sm">
                        {formatCurrency(sale.total, settings.currencySymbol)}
                      </div>
                      <div className="font-mono text-[10px] text-emerald-400">
                        {isVoided
                          ? formatCurrency(0, settings.currencySymbol)
                          : `+${formatCurrency(sale.grossProfit, settings.currencySymbol)}`}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                    <span className="px-1.5 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-800/50 font-semibold">
                      🏪 {sale.shopName || 'N/A'}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{sale.sellerName}</span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase">{sale.paymentMethod}</span>
                  </div>

                  <div className="bg-slate-950/70 rounded-xl border border-slate-800/90 overflow-hidden">
                    <div className="px-2.5 py-1.5 bg-slate-900/80 border-b border-slate-800/80 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      <span>Products ({(sale.items || []).length})</span>
                      <span>Qty × Price</span>
                    </div>
                    <div className="divide-y divide-slate-800/60">
                      {(sale.items || []).map((item, idx) => (
                        <div key={idx} className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-slate-200 font-medium leading-snug break-words min-w-0 flex-1">
                            {item.productName}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                            <span className="text-blue-400 font-bold">{item.quantity}</span>
                            {' × '}
                            {formatCurrency(item.unitPrice, settings.currencySymbol)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-800/60">
                    <button
                      onClick={() => showReceipt(sale)}
                      className="flex-1 min-w-[70px] py-2 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-200 text-[11px] font-semibold transition"
                    >
                      Receipt
                    </button>

                    {!isVoided && canEditSale && (
                      <button
                        onClick={() => openEditSale(sale)}
                        className="flex-1 min-w-[65px] flex items-center justify-center gap-1 py-2 rounded-lg bg-blue-500/15 hover:bg-blue-600 active:bg-blue-700 text-blue-300 hover:text-white text-[11px] font-semibold border border-blue-500/30 transition"
                      >
                        <Pencil className="w-3 h-3" />
                        Edit
                      </button>
                    )}

                    {!isVoided && canReturnSale && (
                      <button
                        onClick={() => openReturnSale(sale)}
                        className="flex-1 min-w-[72px] flex items-center justify-center gap-1 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500 active:bg-amber-600 text-amber-300 hover:text-slate-950 text-[11px] font-semibold border border-amber-500/35 transition"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Return
                      </button>
                    )}

                    {!isVoided && canVoidSale && (
                      <button
                        onClick={() => {
                          setVoidingSale(sale);
                          setVoidReason('');
                        }}
                        className="flex-1 min-w-[60px] py-2 rounded-lg bg-rose-500/15 hover:bg-rose-600 active:bg-rose-700 text-rose-300 hover:text-white text-[11px] font-semibold border border-rose-500/30 transition"
                      >
                        Void
                      </button>
                    )}
                  </div>
                </div>
              );
            };

            const renderDesktopTable = (salesRows: Sale[]) => (
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                      <th className="py-3 px-4 font-semibold">Receipt</th>
                      <th className="py-3 px-4 font-semibold">Sale Date</th>
                      <th className="py-3 px-4 font-semibold">Shop</th>
                      <th className="py-3 px-4 font-semibold">Seller</th>
                      <th className="py-3 px-4 font-semibold">Products</th>
                      <th className="py-3 px-4 font-semibold">Payment</th>
                      <th className="py-3 px-4 text-right font-semibold">Total</th>
                      <th className="py-3 px-4 text-right font-semibold">Profit</th>
                      <th className="py-3 px-4 text-center font-semibold">Status</th>
                      <th className="py-3 px-4 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {salesRows.map(sale => {
                      const isVoided = sale.status === 'VOIDED';
                      const saleDate = getSaleAccountingDate(sale);
                      const isBackdated = saleDate !== (sale.createdAt ? sale.createdAt.slice(0, 10) : '');

                      return (
                        <tr key={sale.id} className={`hover:bg-slate-850/60 transition ${isVoided ? 'opacity-65' : ''}`}>
                          <td className="py-3 px-4 font-mono font-bold text-white">{sale.receiptNumber}</td>
                          <td className="py-3 px-4">
                            <div className="font-mono text-slate-200 text-xs flex items-center gap-1.5">
                              {formatYMDHuman(saleDate)}
                              {isBackdated && (
                                <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                                  Backdated
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              Recorded: {formatDateTime(sale.createdAt)}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 rounded bg-blue-950/70 text-blue-300 border border-blue-800/50 text-[10px] font-semibold">
                              🏪 {sale.shopName || 'N/A'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-slate-300 font-medium">{sale.sellerName}</td>
                          <td className="py-3 px-4 min-w-[230px] max-w-sm align-top">
                            <div className="rounded-lg bg-slate-950/60 border border-slate-800/80 divide-y divide-slate-800/60 overflow-hidden">
                              {(sale.items || []).map((item, idx) => (
                                <div key={idx} className="px-2.5 py-1.5 flex items-center justify-between gap-3 text-[11px]">
                                  <span className="text-slate-200 font-medium leading-snug break-words min-w-0 flex-1">
                                    {item.productName}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums whitespace-nowrap">
                                    <span className="font-bold text-blue-400">{item.quantity}x</span>{' '}
                                    {formatCurrency(item.unitPrice, settings.currencySymbol)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] uppercase font-medium">
                              {sale.paymentMethod}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-bold text-white">
                            {formatCurrency(sale.total, settings.currencySymbol)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-bold text-emerald-400">
                            {isVoided
                              ? formatCurrency(0, settings.currencySymbol)
                              : `+${formatCurrency(sale.grossProfit, settings.currencySymbol)}`}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                !isVoided
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                              }`}
                            >
                              {sale.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                            <button
                              onClick={() => showReceipt(sale)}
                              className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition"
                            >
                              Receipt
                            </button>
                            {!isVoided && (
                              <>
                                {canEditSale && (
                                  <button
                                    onClick={() => openEditSale(sale)}
                                    className="px-2 py-1.5 rounded bg-blue-500/15 hover:bg-blue-600 hover:text-white text-blue-300 text-[11px] font-semibold border border-blue-500/30 transition"
                                  >
                                    <Pencil className="w-3 h-3 inline mr-0.5" />
                                    Edit
                                  </button>
                                )}
                                {canReturnSale && (
                                  <button
                                    onClick={() => openReturnSale(sale)}
                                    className="px-2 py-1.5 rounded bg-amber-500/15 hover:bg-amber-500 hover:text-slate-950 text-amber-300 text-[11px] font-semibold border border-amber-500/35 transition"
                                  >
                                    <RotateCcw className="w-3 h-3 inline mr-0.5" />
                                    Return
                                  </button>
                                )}
                                {canVoidSale && (
                                  <button
                                    onClick={() => {
                                      setVoidingSale(sale);
                                      setVoidReason('');
                                    }}
                                    className="px-2 py-1.5 rounded bg-rose-500/15 hover:bg-rose-600 hover:text-white text-rose-300 text-[11px] font-semibold border border-rose-500/30 transition"
                                  >
                                    Void
                                  </button>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );

            // MONTH VIEW: Week group -> Date sub-groups inside
            if (group.kind === 'WEEK' && group.dateSubGroups) {
              return (
                <div
                  key={group.key}
                  className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-indigo-950/35 border-b border-slate-800">
                    <div className="flex items-center gap-2 min-w-0">
                      <Calendar className="w-4 h-4 text-indigo-400 shrink-0" />
                      <h3 className="text-sm font-bold text-white truncate">{group.label}</h3>
                      {group.subLabel && (
                        <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-mono text-indigo-200 shrink-0">
                          {group.subLabel}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-300">
                      {group.dateSubGroups.length} {group.dateSubGroups.length === 1 ? 'day' : 'days'} • {group.sales.length} {group.sales.length === 1 ? 'sale' : 'sales'}
                    </span>
                  </div>

                  <div className="divide-y divide-slate-800/90">
                    {group.dateSubGroups.map(dateSub => {
                      const subLimit = groupVisibleCounts[dateSub.key] ?? WEEK_DAY_PAGE_SIZE;
                      const visibleDateSales = dateSub.sales.slice(0, subLimit);
                      const hasMoreDate = subLimit < dateSub.sales.length;
                      const remainingDate = dateSub.sales.length - visibleDateSales.length;

                      return (
                        <div key={dateSub.key} className="bg-slate-900/60">
                          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-950/70 border-b border-slate-800/80">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="w-2 h-2 rounded-full bg-blue-400 shrink-0" />
                              <span className="text-xs font-bold text-white">{dateSub.weekdayName}</span>
                              <span className="text-[11px] font-mono text-slate-400">
                                {dateSub.dateHuman}
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] font-semibold text-slate-300">
                                {dateSub.sales.length} {dateSub.sales.length === 1 ? 'sale' : 'sales'}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
                              <span className="text-blue-300 font-bold">
                                {formatCurrency(dateSub.totalRevenue, settings.currencySymbol)}
                              </span>
                              <span className="text-emerald-400 font-bold">
                                +{formatCurrency(dateSub.totalProfit, settings.currencySymbol)}
                              </span>
                            </div>
                          </div>

                          <div className="md:hidden divide-y divide-slate-800/80">
                            {visibleDateSales.map(renderMobileSaleCard)}
                          </div>

                          {renderDesktopTable(visibleDateSales)}

                          {(dateSub.sales.length > WEEK_DAY_PAGE_SIZE || subLimit > WEEK_DAY_PAGE_SIZE) && (
                            <div className="px-3.5 py-2.5 bg-slate-950/35 border-t border-slate-800/70 space-y-1.5">
                              <div className="text-[10px] text-slate-500 text-center">
                                Showing <span className="text-slate-300 font-semibold">{visibleDateSales.length.toLocaleString()}</span>{' '}
                                of <span className="text-slate-300 font-semibold">{dateSub.sales.length.toLocaleString()}</span> sales on {dateSub.weekdayName}
                              </div>
                              <div className="flex items-center gap-2">
                                {subLimit > WEEK_DAY_PAGE_SIZE && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setGroupVisibleCounts(prev => ({
                                        ...prev,
                                        [dateSub.key]: WEEK_DAY_PAGE_SIZE,
                                      }))
                                    }
                                    className="flex-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold transition"
                                  >
                                    Show Less
                                  </button>
                                )}
                                {hasMoreDate && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setGroupVisibleCounts(prev => ({
                                        ...prev,
                                        [dateSub.key]:
                                          (prev[dateSub.key] ?? WEEK_DAY_PAGE_SIZE) + WEEK_DAY_PAGE_SIZE,
                                      }))
                                    }
                                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold shadow transition"
                                  >
                                    <ChevronDown className="w-3.5 h-3.5" />
                                    <span>See More ({Math.min(WEEK_DAY_PAGE_SIZE, remainingDate)})</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="px-3.5 py-3 bg-slate-950/85 border-t border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span className="font-semibold uppercase tracking-wider truncate">
                        {group.label} ({group.subLabel}) Summary
                      </span>
                      <span className="font-mono tabular-nums text-slate-300 shrink-0">
                        {group.completedCount.toLocaleString()} completed {group.completedCount === 1 ? 'sale' : 'sales'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2">
                        <div className="text-[9px] text-slate-400 uppercase font-semibold">Total Sales</div>
                        <div className="text-xs font-bold font-mono tabular-nums text-blue-300 mt-0.5 truncate">
                          {formatCurrency(group.totalRevenue, settings.currencySymbol)}
                        </div>
                      </div>
                      <div className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-right">
                        <div className="text-[9px] text-slate-400 uppercase font-semibold">Total Profit</div>
                        <div className="text-xs font-bold font-mono tabular-nums text-emerald-400 mt-0.5 truncate">
                          {formatCurrency(group.totalProfit, settings.currencySymbol)}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            }

            // STANDARD / WEEK-DAY VIEW
            const visibleLimit = groupVisibleCounts[group.key] ?? pageSize;
            const visibleSales = group.sales.slice(0, visibleLimit);
            const hasMore = visibleLimit < group.sales.length;
            const remaining = group.sales.length - visibleSales.length;

            return (
              <div
                key={group.key}
                className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-slate-950/80 border-b border-slate-800">
                  <div className="flex items-center gap-2 min-w-0">
                    {group.kind === 'SELLER' ? (
                      <UserIcon className="w-4 h-4 text-violet-400 shrink-0" />
                    ) : group.kind === 'DAY' ? (
                      <Calendar className="w-4 h-4 text-cyan-400 shrink-0" />
                    ) : (
                      <Store className="w-4 h-4 text-blue-400 shrink-0" />
                    )}
                    <h3 className="text-sm font-bold text-white truncate">{group.label}</h3>
                    {group.subLabel && (
                      <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-[10px] font-mono text-cyan-200 shrink-0">
                        {group.subLabel}
                      </span>
                    )}
                  </div>
                  <span className="shrink-0 px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-300">
                    {group.sales.length} {group.sales.length === 1 ? 'sale' : 'sales'}
                    {group.kind === 'DAY' ? ` • ${group.totalItemsCount} items` : ''}
                  </span>
                </div>

                <div className="md:hidden divide-y divide-slate-800/80">
                  {visibleSales.map(renderMobileSaleCard)}
                </div>

                {renderDesktopTable(visibleSales)}

                <div className="px-3.5 py-3 bg-slate-950/75 border-t border-slate-800/90 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span className="font-semibold uppercase tracking-wider truncate">
                      {group.label}
                      {group.subLabel ? ` (${group.subLabel})` : ''} Summary
                    </span>
                    <span className="font-mono tabular-nums text-slate-300 shrink-0">
                      {group.completedCount.toLocaleString()} completed {group.completedCount === 1 ? 'sale' : 'sales'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2">
                      <div className="text-[9px] text-slate-400 uppercase font-semibold">Total Sales</div>
                      <div className="text-xs font-bold font-mono tabular-nums text-blue-300 mt-0.5 truncate">
                        {formatCurrency(group.totalRevenue, settings.currencySymbol)}
                      </div>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-right">
                      <div className="text-[9px] text-slate-400 uppercase font-semibold">Total Profit</div>
                      <div className="text-xs font-bold font-mono tabular-nums text-emerald-400 mt-0.5 truncate">
                        {formatCurrency(group.totalProfit, settings.currencySymbol)}
                      </div>
                    </div>
                  </div>
                </div>

                {(group.sales.length > pageSize || visibleLimit > pageSize) && (
                  <div className="p-3 bg-slate-950/40 border-t border-slate-800/80 space-y-2">
                    <div className="text-[10px] text-slate-500 text-center">
                      Showing <span className="text-slate-300 font-semibold">{visibleSales.length.toLocaleString()}</span>{' '}
                      of <span className="text-slate-300 font-semibold">{group.sales.length.toLocaleString()}</span> sales
                    </div>
                    <div className="flex items-center gap-2">
                      {visibleLimit > pageSize && (
                        <button
                          type="button"
                          onClick={() =>
                            setGroupVisibleCounts(prev => ({ ...prev, [group.key]: pageSize }))
                          }
                          className="flex-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-300 text-[11px] font-semibold transition"
                        >
                          Show Less
                        </button>
                      )}
                      {hasMore && (
                        <button
                          type="button"
                          onClick={() =>
                            setGroupVisibleCounts(prev => ({
                              ...prev,
                              [group.key]: (prev[group.key] ?? pageSize) + pageSize,
                            }))
                          }
                          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-[11px] font-semibold shadow transition"
                        >
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>See More ({Math.min(pageSize, remaining)})</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Edit Sale Modal — now with editable Sale Date */}
      {editingSale && canEditSale && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-2xl w-full p-4 sm:p-6 shadow-2xl max-h-[95vh] overflow-y-auto my-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2 text-blue-400 min-w-0">
                <Pencil className="w-5 h-5 shrink-0" />
                <h3 className="text-sm sm:text-base font-bold text-white truncate">
                  Edit Sale #{editingSale.receiptNumber}
                </h3>
              </div>
              <button
                onClick={() => setEditingSale(null)}
                className="text-slate-400 hover:text-white p-1 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 text-xs mb-4">
              <strong>Stock Recalculation:</strong> Editing this sale will reverse the original
              quantities and apply the new ones automatically. You may also correct the sale date.
            </div>

            {/* Sale Date Editor */}
            <div className="mb-4">
              <label className="block text-slate-300 font-medium mb-1 text-xs">
                Sale Date (accounting date)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={editSaleDate}
                  max={getLocalTodayYMD()}
                  onChange={e => setEditSaleDate(e.target.value)}
                  className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-white text-xs font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
                <span className="text-[10px] text-slate-500 font-mono">
                  Recorded: {formatDateTime(editingSale.createdAt)}
                </span>
              </div>
              {editSaleDate && editSaleDate !== getSaleAccountingDate(editingSale) && (
                <p className="mt-1 text-[11px] text-amber-300 flex items-center gap-1">
                  <Calendar className="w-3 h-3" />
                  Date will change from{' '}
                  <strong>{formatYMDHuman(getSaleAccountingDate(editingSale))}</strong> to{' '}
                  <strong>{formatYMDHuman(editSaleDate)}</strong>
                </p>
              )}
            </div>

            <div className="space-y-3 mb-4">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Edit Reason (Optional)</label>
                <input
                  type="text"
                  value={editReason}
                  onChange={e => setEditReason(e.target.value)}
                  placeholder="Optional - e.g. Wrong quantity entered"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-white text-xs"
                />
              </div>

              <div className="space-y-2.5 max-h-72 overflow-y-auto">
                {editItems.length === 0 && (
                  <div className="p-4 text-center text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg text-xs">
                    No items found for this sale. Please refresh your data and try again.
                  </div>
                )}
                {editItems.map((item, idx) => {
                  const product = products.find(p => p.id === item.productId);
                  return (
                    <div key={idx} className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 space-y-2">
                      <div>
                        <span className="text-white text-xs font-semibold">{product?.name || 'Unknown'}</span>
                        <span className="text-slate-500 text-[10px] block font-mono">{product?.sku || ''}</span>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Qty</label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min="0"
                            value={item.quantity}
                            onChange={e => {
                              const val = e.target.value;
                              const newItems = [...editItems];
                              newItems[idx] = {
                                ...newItems[idx],
                                quantity: val === '' ? ('' as any) : parseInt(val) || 0,
                              };
                              setEditItems(newItems);
                            }}
                            className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-2 text-white font-mono text-center text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Price</label>
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="0.01"
                            value={item.unitPrice}
                            onChange={e => {
                              const val = e.target.value;
                              const newItems = [...editItems];
                              newItems[idx] = {
                                ...newItems[idx],
                                unitPrice: val === '' ? ('' as any) : parseFloat(val) || 0,
                              };
                              setEditItems(newItems);
                            }}
                            className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-2 text-white font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-0.5">Discount</label>
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="0.01"
                            value={item.discount || 0}
                            onChange={e => {
                              const val = e.target.value;
                              const newItems = [...editItems];
                              newItems[idx] = {
                                ...newItems[idx],
                                discount: val === '' ? ('' as any) : parseFloat(val) || 0,
                              };
                              setEditItems(newItems);
                            }}
                            className="w-full bg-slate-900 border border-slate-800 rounded px-2 py-2 text-white font-mono text-xs"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                onClick={() => setEditingSale(null)}
                className="px-4 py-2.5 rounded-lg bg-slate-800 text-slate-300 text-xs"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isEditing}
                className="px-4 py-2.5 rounded-lg bg-blue-600 text-white text-xs font-bold disabled:opacity-50"
              >
                {isEditing ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Return Sale Modal (Full Sale or Single-Unit / Partial Return) */}
      {returningSale && canReturnSale && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm sm:p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-t-2xl sm:rounded-2xl max-w-2xl w-full p-4 sm:p-6 shadow-2xl max-h-[95vh] overflow-y-auto my-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 shrink-0">
                  <RotateCcw className="w-4 h-4 text-amber-400" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm sm:text-base font-bold text-white truncate">
                    Return Sale #{returningSale.receiptNumber}
                  </h3>
                  <p className="text-[11px] text-slate-400 truncate">
                    {returningSale.shopName || 'Shop'} • Original Total:{' '}
                    <span className="font-mono text-white font-semibold">
                      {formatCurrency(returningSale.total, settings.currencySymbol)}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReturningSale(null)}
                className="text-slate-400 hover:text-white p-1 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mode Selector: Return All Sale vs Single Unit / Partial Product */}
            <div className="grid grid-cols-2 gap-2 mb-4">
              <button
                type="button"
                id="sale-return-mode-all"
                onClick={() => switchReturnMode('ALL')}
                className={`p-3 rounded-xl border text-left transition ${
                  returnMode === 'ALL'
                    ? 'bg-amber-500/15 border-amber-500 text-white shadow-sm'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                <div className="text-xs font-bold flex items-center gap-1.5">
                  <RotateCcw className={`w-3.5 h-3.5 ${returnMode === 'ALL' ? 'text-amber-400' : 'text-slate-500'}`} />
                  <span>Return All Sale</span>
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  Return every item and restock full receipt quantity
                </p>
              </button>

              <button
                type="button"
                id="sale-return-mode-partial"
                onClick={() => switchReturnMode('PARTIAL')}
                className={`p-3 rounded-xl border text-left transition ${
                  returnMode === 'PARTIAL'
                    ? 'bg-amber-500/15 border-amber-500 text-white shadow-sm'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                }`}
              >
                <div className="text-xs font-bold flex items-center gap-1.5">
                  <Package className={`w-3.5 h-3.5 ${returnMode === 'PARTIAL' ? 'text-amber-400' : 'text-slate-500'}`} />
                  <span>Single / Partial Unit</span>
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  Pick specific product(s) or quantity to return
                </p>
              </button>
            </div>

            {/* Product Items Selector */}
            <div className="mb-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Products in Sale ({(returningSale.items || []).length})
                </span>
                {returnMode === 'PARTIAL' && (
                  <button
                    type="button"
                    onClick={() => {
                      const cleared: Record<string, string> = {};
                      for (const item of returningSale.items || []) cleared[item.id] = '0';
                      setReturnQtyMap(cleared);
                    }}
                    className="text-[10px] font-semibold text-slate-400 hover:text-white transition"
                  >
                    Clear quantities
                  </button>
                )}
              </div>

              <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
                {(returningSale.items || []).map(item => {
                  const maxQty = Number(item.quantity || 0);
                  const selectedQty =
                    returnMode === 'ALL'
                      ? maxQty
                      : Number(returnQtyMap[item.id] ?? 0);
                  const isSelected = selectedQty > 0;
                  const origDiscount = Number(item.discount || 0);
                  const lineRefund =
                    maxQty > 0 && selectedQty > 0
                      ? Math.max(
                          0,
                          Number(
                            (
                              selectedQty * Number(item.unitPrice || 0) -
                              (origDiscount * selectedQty) / maxQty
                            ).toFixed(2)
                          )
                        )
                      : 0;

                  return (
                    <div
                      key={item.id}
                      className={`p-3 rounded-xl border transition ${
                        isSelected
                          ? 'bg-amber-500/5 border-amber-500/40'
                          : 'bg-slate-950 border-slate-800'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white break-words">
                            {item.productName}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                            Sold: <span className="text-blue-400 font-bold">{maxQty}</span> ×{' '}
                            {formatCurrency(item.unitPrice, settings.currencySymbol)}
                            {item.sku ? ` • ${item.sku}` : ''}
                          </div>
                        </div>

                        {returnMode === 'ALL' ? (
                          <div className="text-right shrink-0">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono font-bold text-emerald-300">
                              +{maxQty} to stock
                            </span>
                            <div className="text-[11px] font-mono font-bold text-rose-300 mt-0.5">
                              -{formatCurrency(lineRefund, settings.currencySymbol)}
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setReturnQtyMap(prev => ({
                                    ...prev,
                                    [item.id]: String(Math.min(1, maxQty)),
                                  }))
                                }
                                className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-amber-300 border border-slate-700"
                              >
                                1
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setReturnQtyMap(prev => ({
                                    ...prev,
                                    [item.id]: String(maxQty),
                                  }))
                                }
                                className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-slate-200 border border-slate-700"
                              >
                                All
                              </button>
                            </div>

                            <div className="flex items-center gap-1 bg-slate-900 border border-slate-700 rounded-lg p-0.5">
                              <button
                                type="button"
                                onClick={() => stepItemReturnQty(item.id, maxQty, -1)}
                                className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
                                aria-label="Decrease return quantity"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <input
                                type="number"
                                inputMode="decimal"
                                min="0"
                                max={maxQty}
                                step="any"
                                value={returnQtyMap[item.id] ?? '0'}
                                onChange={e => setItemReturnQty(item.id, maxQty, e.target.value)}
                                className="w-12 bg-transparent text-center font-mono text-xs font-bold text-white focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => stepItemReturnQty(item.id, maxQty, 1)}
                                className="p-1.5 rounded hover:bg-slate-800 text-slate-300"
                                aria-label="Increase return quantity"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                      {returnMode === 'PARTIAL' && isSelected && (
                        <div className="mt-2 pt-2 border-t border-slate-800/70 flex items-center justify-between text-[10px] font-mono">
                          <span className="text-emerald-400 font-semibold">
                            Restocks +{selectedQty} unit{selectedQty === 1 ? '' : 's'} (keeps{' '}
                            {Math.max(0, Number((maxQty - selectedQty).toFixed(4)))})
                          </span>
                          <span className="text-rose-300 font-bold">
                            Refund: {formatCurrency(lineRefund, settings.currencySymbol)}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Refund Method & Reason */}
            <div className="space-y-3 mb-4 text-xs">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">Refund Method</label>
                <select
                  value={returnPaymentMethod}
                  onChange={e => setReturnPaymentMethod(e.target.value as PaymentMethod)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
                >
                  <option value="CASH">Cash</option>
                  <option value="MOBILE_MONEY">Mobile Money</option>
                  <option value="BANK">Bank</option>
                  <option value="CARD">Card</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Return Reason *</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {[
                    'Customer changed mind',
                    'Damaged / defective',
                    'Wrong item sold',
                    'Size / color exchange',
                  ].map(preset => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setReturnReason(preset)}
                      className={`px-2 py-1 rounded-md text-[10px] font-medium border transition ${
                        returnReason === preset
                          ? 'bg-amber-500/25 border-amber-500/50 text-amber-200'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={returnReason}
                  onChange={e => setReturnReason(e.target.value)}
                  placeholder="Enter reason for this return..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-white text-xs focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>
            </div>

            {/* Live Impact Summary */}
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 mb-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Units Returning to Stock</span>
                <span className="font-mono font-bold text-emerald-400">
                  +{returnPreview.selectedUnits}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Refund Amount</span>
                <span className="font-mono font-bold text-rose-400">
                  {formatCurrency(returnPreview.refundAmount, settings.currencySymbol)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Profit Adjustment</span>
                <span className="font-mono font-semibold text-sky-300">
                  -{formatCurrency(returnPreview.profitReversed, settings.currencySymbol)}
                </span>
              </div>
              <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
                <span className="text-slate-300 font-semibold">
                  {returnPreview.isFullReturn ? 'Sale Status After Return' : 'Remaining Sale Total'}
                </span>
                {returnPreview.isFullReturn ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30">
                    Fully Returned (Voided)
                  </span>
                ) : (
                  <span className="font-mono font-bold text-white">
                    {formatCurrency(returnPreview.remainingTotal, settings.currencySymbol)}
                  </span>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setReturningSale(null)}
                className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                type="button"
                id="confirm-sale-return-btn"
                onClick={handleConfirmReturn}
                disabled={isProcessingReturn || returnPreview.selectedUnits <= 0}
                className="px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {isProcessingReturn ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" />
                    {returnPreview.isFullReturn
                      ? 'Confirm Full Return & Restock'
                      : `Confirm Return (+${returnPreview.selectedUnits} Restock)`}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Void Modal */}
      {voidingSale && canVoidSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2 text-rose-400">
                <Ban className="w-5 h-5" />
                <h3 className="text-sm sm:text-base font-bold text-white">Void Sale {voidingSale.receiptNumber}</h3>
              </div>
              <button
                onClick={() => setVoidingSale(null)}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-amber-200 text-xs mb-4 flex items-start gap-2">
              <RotateCcw className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <strong>Automatic Stock Restoration:</strong> Voiding will restock all{' '}
                <strong>{voidingSale.items.reduce((s, i) => s + i.quantity, 0)} units</strong> back into inventory.
              </div>
            </div>

            <div className="space-y-3 text-xs mb-5">
              <label className="block text-slate-300 font-semibold mb-1">Cancellation Reason *</label>
              <textarea
                required
                rows={3}
                value={voidReason}
                onChange={e => setVoidReason(e.target.value)}
                placeholder="e.g. Customer returned items..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                onClick={() => setVoidingSale(null)}
                className="px-4 py-2.5 rounded-lg bg-slate-800 text-slate-300 text-xs"
              >
                Cancel
              </button>
              <button
                onClick={handleExecuteVoid}
                disabled={isVoiding}
                className="px-4 py-2.5 rounded-lg bg-rose-600 text-white text-xs font-bold disabled:opacity-50"
              >
                {isVoiding ? 'Processing...' : 'Confirm Void'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
