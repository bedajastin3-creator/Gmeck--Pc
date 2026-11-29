import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Database,
  History,
  Layers,
  Package,
  RefreshCw,
  Search,
  Store,
  TrendingDown,
  TrendingUp,
  User as UserIcon,
  Warehouse,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { InventoryMovement, MovementType, Product, Shop } from '../../types';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { CustomDateRangeCalendar } from '../common/CustomDateRangeCalendar';

type DatePreset = 'ALL' | 'TODAY' | 'YESTERDAY' | 'THIS_WEEK' | 'THIS_MONTH' | 'CUSTOM';
type DirectionFilter = 'ALL' | 'ADDED' | 'DEDUCTED';
type SourceCategoryFilter =
  | 'ALL'
  | 'ADJUSTMENTS'
  | 'PURCHASES'
  | 'SALES'
  | 'TRANSFERS'
  | 'LOSSES'
  | 'RETURNS'
  | 'INITIAL';

interface AdminInventoryAuditProps {
  shops: Shop[];
  platformAdmin: boolean;
  initialProductId?: string | null;
  onSelectProductFilter?: (productId: string | null) => void;
  onBackToInventory: () => void;
}

const PAGE_SIZE = 20;

const toLocalYmd = (isoOrDate: string | Date): string => {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const getPresetBounds = (
  preset: DatePreset,
  customStart: string,
  customEnd: string
): { start: string; end: string } | null => {
  if (preset === 'ALL') return null;
  const now = new Date();
  const today = toLocalYmd(now);

  if (preset === 'TODAY') return { start: today, end: today };

  if (preset === 'YESTERDAY') {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    const ymd = toLocalYmd(y);
    return { start: ymd, end: ymd };
  }

  if (preset === 'THIS_WEEK') {
    const day = now.getDay();
    const diffToMon = day === 0 ? 6 : day - 1;
    const start = new Date(now);
    start.setDate(now.getDate() - diffToMon);
    return { start: toLocalYmd(start), end: today };
  }

  if (preset === 'THIS_MONTH') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: toLocalYmd(start), end: today };
  }

  if (preset === 'CUSTOM' && (customStart || customEnd)) {
    const s = customStart || customEnd;
    const e = customEnd || customStart;
    return s <= e ? { start: s, end: e } : { start: e, end: s };
  }

  return null;
};

const formatQty = (val: number): string => {
  if (!Number.isFinite(val)) return '0';
  const rounded = Math.round(val * 10000) / 10000;
  return Number.isInteger(rounded) ? rounded.toLocaleString() : String(rounded);
};

const matchesSourceCategory = (type: MovementType, cat: SourceCategoryFilter): boolean => {
  if (cat === 'ALL') return true;
  if (cat === 'ADJUSTMENTS') return ['ADJUSTMENT', 'CORRECTION', 'RESTOCK'].includes(type);
  if (cat === 'PURCHASES') return ['PURCHASE', 'PURCHASE_EDIT'].includes(type);
  if (cat === 'SALES') return type === 'SALE';
  if (cat === 'TRANSFERS') return type === 'STORE_TRANSFER';
  if (cat === 'LOSSES') return ['DAMAGED', 'BROKEN', 'EXPIRED', 'LOST'].includes(type);
  if (cat === 'RETURNS') return ['RETURN', 'VOID_RETURN'].includes(type);
  if (cat === 'INITIAL') return type === 'INITIAL_STOCK';
  return true;
};

const getMovementTypeMeta = (
  type: MovementType
): { label: string; badgeClass: string } => {
  switch (type) {
    case 'PURCHASE':
      return {
        label: 'Purchase In',
        badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      };
    case 'PURCHASE_EDIT':
      return {
        label: 'Purchase Edit',
        badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      };
    case 'SALE':
      return {
        label: 'Sale',
        badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
      };
    case 'STORE_TRANSFER':
      return {
        label: 'Store Transfer',
        badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
      };
    case 'ADJUSTMENT':
      return {
        label: 'Manual Adjust',
        badgeClass: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
      };
    case 'CORRECTION':
      return {
        label: 'Correction',
        badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
      };
    case 'RESTOCK':
      return {
        label: 'Restock',
        badgeClass: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
      };
    case 'RETURN':
      return {
        label: 'Purchase Return',
        badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
      };
    case 'VOID_RETURN':
      return {
        label: 'Void / Reversal',
        badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
      };
    case 'INITIAL_STOCK':
      return {
        label: 'Initial Stock',
        badgeClass: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
      };
    case 'DAMAGED':
    case 'BROKEN':
    case 'EXPIRED':
    case 'LOST':
      return {
        label: type.charAt(0) + type.slice(1).toLowerCase(),
        badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      };
    default:
      return {
        label: type,
        badgeClass: 'bg-slate-800 text-slate-300 border-slate-700',
      };
  }
};

export const AdminInventoryAudit: React.FC<AdminInventoryAuditProps> = ({
  shops,
  platformAdmin,
  initialProductId,
  onSelectProductFilter,
  onBackToInventory,
}) => {
  const { dbState, pullLatestNow, addToast, selectedShopId } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [shopFilter, setShopFilter] = useState(
    selectedShopId && selectedShopId !== 'ALL' ? selectedShopId : 'ALL'
  );
  const [locationFilter, setLocationFilter] = useState<'ALL' | 'SHOP' | 'STORE' | string>('ALL');
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>('ALL');
  const [sourceFilter, setSourceFilter] = useState<SourceCategoryFilter>('ALL');
  const [datePreset, setDatePreset] = useState<DatePreset>('ALL');
  const [customStartDate, setCustomStartDate] = useState(() => toLocalYmd(new Date()));
  const [customEndDate, setCustomEndDate] = useState(() => toLocalYmd(new Date()));
  const [calendarTrigger, setCalendarTrigger] = useState(0);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showConsistencyDetails, setShowConsistencyDetails] = useState(false);

  const settings = dbState.settings;
  const visibleShopIdSet = useMemo(() => new Set(shops.map(s => s.id)), [shops]);
  const shopNameById = useMemo(
    () => new Map(shops.map(s => [s.id, s.name])),
    [shops]
  );

  const storesList = dbState.stores || [];
  const storeById = useMemo(
    () => new Map(storesList.map(st => [st.id, st])),
    [storesList]
  );
  const floorStoreIdSet = useMemo(
    () => new Set(storesList.filter(st => st.isShopFloor).map(st => st.id)),
    [storesList]
  );

  const scopedProducts = useMemo(() => {
    return (dbState.products || []).filter(
      p => platformAdmin || (!!p.shopId && visibleShopIdSet.has(p.shopId))
    );
  }, [dbState.products, platformAdmin, visibleShopIdSet]);

  const productById = useMemo(
    () => new Map((dbState.products || []).map(p => [p.id, p])),
    [dbState.products]
  );
  const visibleProductIdSet = useMemo(
    () => new Set(scopedProducts.map(p => p.id)),
    [scopedProducts]
  );

  const scopedWarehouseStores = useMemo(
    () =>
      storesList.filter(
        st =>
          !st.isShopFloor &&
          (platformAdmin || visibleShopIdSet.has(st.shopId)) &&
          (shopFilter === 'ALL' || st.shopId === shopFilter)
      ),
    [storesList, platformAdmin, visibleShopIdSet, shopFilter]
  );

  // Scope movements to permitted shops
  const scopedMovements = useMemo(() => {
    const all = dbState.movements || [];
    return all
      .filter(m => {
        if (platformAdmin) return true;
        if (m.shopId && visibleShopIdSet.has(m.shopId)) return true;
        return visibleProductIdSet.has(m.productId);
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }, [dbState.movements, platformAdmin, visibleShopIdSet, visibleProductIdSet]);

  // Helper to get live DB stock for a product at a movement's location
  const getLiveDbQtyForLocation = (prod: Product | undefined, storeId?: string): number | null => {
    if (!prod) return null;
    if (storeId && !floorStoreIdSet.has(storeId)) {
      if (prod.storeStocks && storeId in prod.storeStocks) {
        return Math.max(0, Number(prod.storeStocks[storeId] ?? 0));
      }
      if (prod.storeDetails && storeId in prod.storeDetails) {
        return Math.max(0, Number(prod.storeDetails[storeId]?.quantity ?? 0));
      }
      if (!prod.storeId || prod.storeId === storeId) {
        return Math.max(0, Number(prod.storeStock ?? 0));
      }
      return 0;
    }
    return Number(prod.currentStock ?? 0);
  };

  // Live DB consistency audit across scoped movements & products
  const consistencyAudit = useMemo(() => {
    const mathMismatches: InventoryMovement[] = [];
    const latestMovementByProdLoc = new Map<string, InventoryMovement>();

    for (const m of scopedMovements) {
      if (shopFilter !== 'ALL' && m.shopId !== shopFilter) continue;
      if (initialProductId && m.productId !== initialProductId) continue;

      const expectedNew = Number((Number(m.previousQty || 0) + Number(m.changeQty || 0)).toFixed(4));
      if (Math.abs(expectedNew - Number(m.newQty || 0)) > 0.005) {
        mathMismatches.push(m);
      }

      const locKey =
        m.storeId && !floorStoreIdSet.has(m.storeId) ? `STORE:${m.storeId}` : 'SHOP';
      const key = `${m.productId}::${locKey}`;
      const existingLatest = latestMovementByProdLoc.get(key);
      if (
        !existingLatest ||
        (m.createdAt || '').localeCompare(existingLatest.createdAt || '') > 0
      ) {
        latestMovementByProdLoc.set(key, m);
      }
    }

    const storeTotalMismatches: Array<{
      productId: string;
      productName: string;
      recordedStoreStock: number;
      summedStoreStocks: number;
    }> = [];

    const balanceDiscrepancies: Array<{
      movementId: string;
      productId: string;
      productName: string;
      locationLabel: string;
      auditEndQty: number;
      liveDbQty: number;
      lastMovementAt: string;
    }> = [];

    const negativeStockItems: Array<{
      productId: string;
      productName: string;
      sku: string;
      locationLabel: string;
      qty: number;
    }> = [];

    for (const prod of scopedProducts) {
      if (shopFilter !== 'ALL' && prod.shopId !== shopFilter) continue;
      if (initialProductId && prod.id !== initialProductId) continue;

      const rawFloor = Number(prod.currentStock || 0);
      if (rawFloor < 0) {
        negativeStockItems.push({
          productId: prod.id,
          productName: prod.name,
          sku: prod.sku || '',
          locationLabel: `Shop Floor (${shopNameById.get(prod.shopId) || 'Shop'})`,
          qty: rawFloor,
        });
      }

      if (prod.storeStocks) {
        for (const [sid, rawVal] of Object.entries(prod.storeStocks)) {
          if (floorStoreIdSet.has(sid)) continue;
          const numVal = Number(rawVal || 0);
          if (numVal < 0) {
            const st = storeById.get(sid);
            negativeStockItems.push({
              productId: prod.id,
              productName: prod.name,
              sku: prod.sku || '',
              locationLabel: `Store: ${st?.name || sid}`,
              qty: numVal,
            });
          }
        }
        const warehouseKeys = Object.keys(prod.storeStocks).filter(
          sid => !floorStoreIdSet.has(sid)
        );
        if (warehouseKeys.length > 0) {
          const summed = warehouseKeys.reduce(
            (sum, sid) => sum + Math.max(0, Number(prod.storeStocks?.[sid] || 0)),
            0
          );
          const recorded = Math.max(0, Number(prod.storeStock || 0));
          if (Math.abs(summed - recorded) > 0.005) {
            storeTotalMismatches.push({
              productId: prod.id,
              productName: prod.name,
              recordedStoreStock: recorded,
              summedStoreStocks: summed,
            });
          }
        }
      }
    }

    for (const [key, latest] of latestMovementByProdLoc.entries()) {
      const prod = productById.get(latest.productId);
      if (!prod) continue;
      const isStore = key.includes('::STORE:');
      const liveQty = getLiveDbQtyForLocation(prod, isStore ? latest.storeId : undefined);
      if (liveQty === null) continue;
      if (Math.abs(liveQty - Number(latest.newQty || 0)) > 0.005) {
        const st = latest.storeId ? storeById.get(latest.storeId) : undefined;
        balanceDiscrepancies.push({
          movementId: latest.id,
          productId: prod.id,
          productName: prod.name,
          locationLabel: isStore
            ? `Store: ${st?.name || latest.storeId || 'Warehouse'}`
            : `Shop Floor (${shopNameById.get(prod.shopId) || 'Shop'})`,
          auditEndQty: Number(latest.newQty || 0),
          liveDbQty: liveQty,
          lastMovementAt: latest.createdAt,
        });
      }
    }

    const latestIds = new Set(Array.from(latestMovementByProdLoc.values()).map(m => m.id));
    const mismatchedLatestIds = new Set(balanceDiscrepancies.map(d => d.movementId));
    const mathMismatchIds = new Set(mathMismatches.map(m => m.id));

    return {
      mathMismatches,
      storeTotalMismatches,
      balanceDiscrepancies,
      negativeStockItems,
      latestIds,
      mismatchedLatestIds,
      mathMismatchIds,
      checkedLocationsCount: latestMovementByProdLoc.size,
      totalIssueCount:
        mathMismatches.length +
        storeTotalMismatches.length +
        balanceDiscrepancies.length +
        negativeStockItems.length,
    };
  }, [
    scopedMovements,
    scopedProducts,
    shopFilter,
    initialProductId,
    floorStoreIdSet,
    productById,
    storeById,
    shopNameById,
  ]);

  const focusedProduct = initialProductId ? productById.get(initialProductId) : undefined;
  const focusedProductName =
    focusedProduct?.name ||
    scopedMovements.find(m => m.productId === initialProductId)?.productName ||
    'Selected Product';

  const filteredMovements = useMemo(() => {
    const bounds = getPresetBounds(datePreset, customStartDate, customEndDate);
    const q = searchQuery.toLowerCase().trim();

    return scopedMovements.filter(m => {
      if (initialProductId && m.productId !== initialProductId) return false;
      if (shopFilter !== 'ALL' && m.shopId !== shopFilter) return false;

      const isWarehouseLoc = Boolean(m.storeId && !floorStoreIdSet.has(m.storeId));
      if (locationFilter === 'SHOP' && isWarehouseLoc) return false;
      if (locationFilter === 'STORE' && !isWarehouseLoc) return false;
      if (
        locationFilter !== 'ALL' &&
        locationFilter !== 'SHOP' &&
        locationFilter !== 'STORE' &&
        m.storeId !== locationFilter
      ) {
        return false;
      }

      if (directionFilter === 'ADDED' && !(m.changeQty > 0)) return false;
      if (directionFilter === 'DEDUCTED' && !(m.changeQty < 0)) return false;

      if (!matchesSourceCategory(m.type, sourceFilter)) return false;

      if (bounds) {
        const ymd = toLocalYmd(m.createdAt);
        if (!ymd || ymd < bounds.start || ymd > bounds.end) return false;
      }

      if (q) {
        const prod = productById.get(m.productId);
        const shopName = m.shopName || shopNameById.get(m.shopId) || '';
        const storeName = m.storeId ? storeById.get(m.storeId)?.name || '' : 'Shop Floor';
        const hay = [
          m.productName,
          prod?.sku || '',
          prod?.variation || '',
          m.userName,
          m.reason,
          m.type,
          shopName,
          storeName,
          m.referenceId || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [
    scopedMovements,
    initialProductId,
    shopFilter,
    locationFilter,
    directionFilter,
    sourceFilter,
    datePreset,
    customStartDate,
    customEndDate,
    searchQuery,
    floorStoreIdSet,
    productById,
    shopNameById,
    storeById,
  ]);

  const metrics = useMemo(() => {
    let addedUnits = 0;
    let addedCount = 0;
    let deductedUnits = 0;
    let deductedCount = 0;
    const productIds = new Set<string>();

    for (const m of filteredMovements) {
      productIds.add(m.productId);
      const delta = Number(m.changeQty || 0);
      if (delta > 0) {
        addedUnits += delta;
        addedCount += 1;
      } else if (delta < 0) {
        deductedUnits += Math.abs(delta);
        deductedCount += 1;
      }
    }

    return {
      totalEvents: filteredMovements.length,
      uniqueProducts: productIds.size,
      addedUnits: Number(addedUnits.toFixed(4)),
      addedCount,
      deductedUnits: Number(deductedUnits.toFixed(4)),
      deductedCount,
      netDelta: Number((addedUnits - deductedUnits).toFixed(4)),
    };
  }, [filteredMovements]);

  const visibleMovements = filteredMovements.slice(0, visibleCount);
  const hasMore = filteredMovements.length > visibleCount;
  const remaining = filteredMovements.length - visibleCount;

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const ok = await pullLatestNow(true);
      if (ok) {
        addToast({
          type: 'success',
          title: 'Inventory Audit Refreshed',
          description: 'Latest stock changes & live database balances verified from cloud.',
        });
      }
    } finally {
      setIsRefreshing(false);
    }
  };

  const datePresetButtons: Array<{ id: DatePreset; label: string }> = [
    { id: 'ALL', label: 'All Dates' },
    { id: 'TODAY', label: 'Today' },
    { id: 'YESTERDAY', label: 'Yesterday' },
    { id: 'THIS_WEEK', label: 'This Week' },
    { id: 'THIS_MONTH', label: 'This Month' },
    { id: 'CUSTOM', label: 'Custom' },
  ];

  const getRowVerification = (m: InventoryMovement) => {
    const mathFailed = consistencyAudit.mathMismatchIds.has(m.id);
    const dbBalanceFailed = consistencyAudit.mismatchedLatestIds.has(m.id);
    const isLatestForLocation = consistencyAudit.latestIds.has(m.id);

    if (mathFailed || dbBalanceFailed) {
      return {
        status: 'MISMATCH' as const,
        label: mathFailed ? 'Math Mismatch' : 'DB Drift',
        detail: mathFailed
          ? `${formatQty(m.previousQty)} + (${m.changeQty}) != ${formatQty(m.newQty)}`
          : 'Differs from live product stock',
      };
    }
    if (isLatestForLocation) {
      return {
        status: 'LIVE_MATCH' as const,
        label: 'DB Verified',
        detail: 'Matches live DB stock',
      };
    }
    return {
      status: 'LOGGED' as const,
      label: 'Verified',
      detail: 'Arithmetic & ledger valid',
    };
  };

  return (
    <div
      id="admin-inventory-audit-page"
      className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-8"
    >
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToInventory}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back</span>
          </button>
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight flex items-center gap-2">
              <History className="w-5 h-5 text-amber-400 shrink-0" />
              <span className="truncate">Inventory Audit</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Audit stock additions (+), deductions (-), and adjustments (From → To) verified against live database balances
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition disabled:opacity-60 shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>{isRefreshing ? 'Syncing DB...' : 'Verify & Refresh'}</span>
        </button>
      </div>

      {/* Focused Product Filter Banner */}
      {initialProductId && (
        <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Package className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-xs text-amber-200 truncate">
              Auditing product: <strong className="text-white">{focusedProductName}</strong>
              {focusedProduct && (
                <span className="ml-2 font-mono text-[11px] text-amber-300">
                  (Live DB: {formatQty(focusedProduct.currentStock)} Shop
                  {Number(focusedProduct.storeStock || 0) > 0
                    ? ` + ${formatQty(Number(focusedProduct.storeStock || 0))} Store`
                    : ''}
                  {' '}
                  {focusedProduct.unit})
                </span>
              )}
            </span>
          </div>
          {onSelectProductFilter && (
            <button
              type="button"
              onClick={() => {
                onSelectProductFilter(null);
                setVisibleCount(PAGE_SIZE);
              }}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/30 text-[11px] font-semibold transition shrink-0"
            >
              <X className="w-3 h-3" />
              <span>Show All Products</span>
            </button>
          )}
        </div>
      )}

      {/* Database Consistency & Accuracy Verification Banner */}
      <div
        className={`mb-5 rounded-xl border p-3.5 transition ${
          consistencyAudit.totalIssueCount === 0
            ? 'bg-emerald-950/20 border-emerald-500/30'
            : 'bg-amber-950/25 border-amber-500/40'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            {consistencyAudit.totalIssueCount === 0 ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`text-xs font-bold ${
                    consistencyAudit.totalIssueCount === 0
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                  }`}
                >
                  {consistencyAudit.totalIssueCount === 0
                    ? 'Database Stock & Audit Ledger Consistent'
                    : `${consistencyAudit.totalIssueCount} Database Consistency Warning${
                        consistencyAudit.totalIssueCount === 1 ? '' : 's'
                      } Detected`}
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900/80 border border-slate-700 text-[10px] font-mono text-slate-300">
                  <Database className="w-3 h-3 text-sky-400" />
                  {consistencyAudit.checkedLocationsCount} product locations checked
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {consistencyAudit.totalIssueCount === 0
                  ? 'Every recorded addition (+) and deduction (-) satisfies (From + Change = To) and latest audit balances match live cloud inventory.'
                  : 'Some legacy records show historical stock drift or ledger math differences against live product balances.'}
              </p>
            </div>
          </div>

          {consistencyAudit.totalIssueCount > 0 && (
            <button
              type="button"
              onClick={() => setShowConsistencyDetails(v => !v)}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[11px] font-semibold transition shrink-0"
            >
              <span>{showConsistencyDetails ? 'Hide Details' : 'Inspect Warnings'}</span>
              {showConsistencyDetails ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>

        {showConsistencyDetails && consistencyAudit.totalIssueCount > 0 && (
          <div className="mt-3 pt-3 border-t border-amber-500/25 space-y-2 text-[11px]">
            {consistencyAudit.negativeStockItems.map(neg => (
              <div
                key={`neg-${neg.productId}-${neg.locationLabel}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-500/35"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-white">{neg.productName}</span>
                  {neg.sku && <span className="text-slate-400 font-mono ml-2">({neg.sku})</span>}
                  <span className="text-rose-300 ml-2">• {neg.locationLabel}</span>
                </div>
                <div className="font-mono text-rose-300">
                  Negative DB Stock: <strong>{formatQty(neg.qty)}</strong> (Fix in Adjust Inventory via Set =)
                </div>
              </div>
            ))}
            {consistencyAudit.balanceDiscrepancies.map(d => (
              <div
                key={`${d.productId}-${d.locationLabel}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-white">{d.productName}</span>
                  <span className="text-slate-400 ml-2">({d.locationLabel})</span>
                </div>
                <div className="font-mono text-amber-300">
                  Latest Audit To: <strong>{formatQty(d.auditEndQty)}</strong> vs Live DB:{' '}
                  <strong className="text-rose-300">{formatQty(d.liveDbQty)}</strong>
                </div>
              </div>
            ))}
            {consistencyAudit.storeTotalMismatches.map(st => (
              <div
                key={st.productId}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800"
              >
                <span className="font-semibold text-white">{st.productName} (Warehouse Sum)</span>
                <div className="font-mono text-amber-300">
                  Store Total: <strong>{formatQty(st.recordedStoreStock)}</strong> vs Sum of
                  Stores: <strong className="text-rose-300">{formatQty(st.summedStoreStocks)}</strong>
                </div>
              </div>
            ))}
            {consistencyAudit.mathMismatches.map(m => (
              <div
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/70 border border-slate-800"
              >
                <span className="font-semibold text-white">{m.productName} (Math Check)</span>
                <div className="font-mono text-rose-300">
                  {formatQty(m.previousQty)} {m.changeQty >= 0 ? '+' : ''}
                  {formatQty(m.changeQty)} ≠ {formatQty(m.newQty)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 mb-5">
        <div className="p-3 sm:p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider">
              Audit Events
            </span>
            <History className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
          </div>
          <div className="text-lg sm:text-2xl font-bold text-white font-mono tabular-nums">
            {metrics.totalEvents}
          </div>
          <p className="text-[10px] sm:text-[11px] text-slate-400 mt-0.5 truncate">
            Across {metrics.uniqueProducts} product{metrics.uniqueProducts === 1 ? '' : 's'}
          </p>
        </div>

        <div className="p-3 sm:p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider">
              Stock Added (+)
            </span>
            <TrendingUp className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-400" />
          </div>
          <div className="text-lg sm:text-2xl font-bold text-emerald-400 font-mono tabular-nums">
            +{formatQty(metrics.addedUnits)}
          </div>
          <p className="text-[10px] sm:text-[11px] text-slate-400 mt-0.5 truncate">
            {metrics.addedCount} addition event{metrics.addedCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="p-3 sm:p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider">
              Deducted (−)
            </span>
            <TrendingDown className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-rose-400" />
          </div>
          <div className="text-lg sm:text-2xl font-bold text-rose-400 font-mono tabular-nums">
            −{formatQty(metrics.deductedUnits)}
          </div>
          <p className="text-[10px] sm:text-[11px] text-slate-400 mt-0.5 truncate">
            {metrics.deductedCount} deduction event{metrics.deductedCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="p-3 sm:p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider">
              Net Delta
            </span>
            <Database className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-sky-400" />
          </div>
          <div
            className={`text-lg sm:text-2xl font-bold font-mono tabular-nums ${
              metrics.netDelta > 0
                ? 'text-emerald-300'
                : metrics.netDelta < 0
                  ? 'text-rose-300'
                  : 'text-slate-200'
            }`}
          >
            {metrics.netDelta > 0 ? `+${formatQty(metrics.netDelta)}` : formatQty(metrics.netDelta)}
          </div>
          <p className="text-[10px] sm:text-[11px] text-slate-400 mt-0.5 truncate">
            {consistencyAudit.totalIssueCount === 0
              ? '100% DB verified'
              : `${consistencyAudit.totalIssueCount} warning(s)`}
          </p>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 mb-5 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {/* Search */}
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => {
                setSearchQuery(e.target.value);
                setVisibleCount(PAGE_SIZE);
              }}
              placeholder="Search product, SKU, user, reason, or store..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
            />
          </div>

          {/* Direction Filter */}
          <select
            value={directionFilter}
            onChange={e => {
              setDirectionFilter(e.target.value as DirectionFilter);
              setVisibleCount(PAGE_SIZE);
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
          >
            <option value="ALL">All Directions (+ / −)</option>
            <option value="ADDED">+ Added Stock Only</option>
            <option value="DEDUCTED">− Deducted Stock Only</option>
          </select>

          {/* Source/Type Filter */}
          <select
            value={sourceFilter}
            onChange={e => {
              setSourceFilter(e.target.value as SourceCategoryFilter);
              setVisibleCount(PAGE_SIZE);
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
          >
            <option value="ALL">All Stock Events</option>
            <option value="ADJUSTMENTS">Manual Adjustments & Restocks</option>
            <option value="PURCHASES">Purchases & PO Edits</option>
            <option value="SALES">Sales Deductions</option>
            <option value="TRANSFERS">Store Transfers</option>
            <option value="LOSSES">Damaged / Broken / Expired / Lost</option>
            <option value="RETURNS">Returns & Void Reversals</option>
            <option value="INITIAL">Initial Opening Stock</option>
          </select>

          {/* Location Filter */}
          <select
            value={locationFilter}
            onChange={e => {
              setLocationFilter(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
          >
            <option value="ALL">All Locations (Shop + Stores)</option>
            <option value="SHOP">Shop Floor Only</option>
            <option value="STORE">All Warehouse Stores</option>
            {scopedWarehouseStores.map(st => (
              <option key={st.id} value={st.id}>
                Store: {st.name}
              </option>
            ))}
          </select>
        </div>

        {/* Shop Filter + Date Presets */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-800/80">
          <div className="flex flex-wrap items-center gap-1.5">
            {datePresetButtons.map(btn => {
              const active = datePreset === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => {
                    setDatePreset(btn.id);
                    setVisibleCount(PAGE_SIZE);
                    if (btn.id === 'CUSTOM') {
                      setCalendarTrigger(t => t + 1);
                    }
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap ${
                    active
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-white'
                  }`}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(platformAdmin || shops.length > 1) && (
              <select
                value={shopFilter}
                onChange={e => {
                  setShopFilter(e.target.value);
                  setLocationFilter('ALL');
                  setVisibleCount(PAGE_SIZE);
                }}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
              >
                <option value="ALL">All Shops</option>
                {shops.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}

            {datePreset === 'CUSTOM' && (
              <CustomDateRangeCalendar
                startDate={customStartDate}
                endDate={customEndDate}
                openTrigger={calendarTrigger}
                onChange={(start, end) => {
                  setCustomStartDate(start);
                  setCustomEndDate(end);
                  setVisibleCount(PAGE_SIZE);
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Audit List / Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        {filteredMovements.length === 0 ? (
          <div className="py-14 px-4 text-center text-slate-500">
            <History className="w-10 h-10 mx-auto mb-2.5 opacity-35" />
            <p className="text-sm font-medium text-slate-300">No inventory audit records found</p>
            <p className="text-xs text-slate-500 mt-1">
              {scopedMovements.length === 0
                ? 'Stock additions, deductions, transfers, and adjustments will appear here automatically.'
                : 'Try adjusting your search query, direction, location, or date filters.'}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                    <th className="py-3 px-4 font-semibold">Date &amp; Time</th>
                    <th className="py-3 px-4 font-semibold">Product</th>
                    <th className="py-3 px-4 font-semibold">Location</th>
                    <th className="py-3 px-4 font-semibold">Action / Type</th>
                    <th className="py-3 px-4 font-semibold text-center">Adjusted From → To</th>
                    <th className="py-3 px-4 font-semibold text-center">DB Check</th>
                    <th className="py-3 px-4 font-semibold">Reason / Reference</th>
                    <th className="py-3 px-4 font-semibold">By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {visibleMovements.map(m => {
                    const prod = productById.get(m.productId);
                    const unit = prod?.unit || 'pcs';
                    const isPositive = m.changeQty > 0;
                    const isNeutral = m.changeQty === 0;
                    const typeMeta = getMovementTypeMeta(m.type);
                    const isStore = Boolean(m.storeId && !floorStoreIdSet.has(m.storeId));
                    const storeName = m.storeId ? storeById.get(m.storeId)?.name : undefined;
                    const shopName = m.shopName || shopNameById.get(m.shopId) || 'Shop';
                    const verify = getRowVerification(m);

                    return (
                      <tr key={m.id} className="hover:bg-slate-850/60 transition align-top">
                        <td className="py-3.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                          {formatDateTime(m.createdAt)}
                        </td>

                        <td className="py-3.5 px-4 max-w-[220px]">
                          <button
                            type="button"
                            onClick={() => onSelectProductFilter?.(m.productId)}
                            className="text-left group"
                            title="Filter audit to this product"
                          >
                            <div className="font-semibold text-white group-hover:text-amber-300 transition flex items-center gap-1.5 flex-wrap">
                              <span>{m.productName || prod?.name || 'Unnamed Product'}</span>
                              {prod?.variation && (
                                <span className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/25 text-[9px] font-semibold inline-flex items-center gap-0.5">
                                  <Layers className="w-2.5 h-2.5" />
                                  {prod.variation}
                                </span>
                              )}
                            </div>
                            {prod?.sku && (
                              <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                                SKU: {prod.sku}
                              </div>
                            )}
                          </button>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex flex-col gap-1">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold w-fit ${
                                isStore
                                  ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                                  : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              }`}
                            >
                              {isStore ? (
                                <Warehouse className="w-3 h-3" />
                              ) : (
                                <Store className="w-3 h-3" />
                              )}
                              <span>{isStore ? storeName || 'Warehouse Store' : 'Shop Floor'}</span>
                            </span>
                            <span className="text-[10px] text-slate-500">{shopName}</span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex flex-col gap-1">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border w-fit ${
                                isPositive
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : isNeutral
                                    ? 'bg-slate-800 text-slate-300 border-slate-700'
                                    : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                              }`}
                            >
                              {isPositive ? (
                                <>
                                  <TrendingUp className="w-3 h-3" />
                                  <span>ADDED</span>
                                </>
                              ) : isNeutral ? (
                                <span>UNCHANGED</span>
                              ) : (
                                <>
                                  <TrendingDown className="w-3 h-3" />
                                  <span>DEDUCTED</span>
                                </>
                              )}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold border w-fit ${typeMeta.badgeClass}`}
                            >
                              {typeMeta.label}
                            </span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 text-center whitespace-nowrap">
                          <div className="inline-flex flex-col items-center gap-1">
                            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/90 border border-slate-800 font-mono tabular-nums text-[11px]">
                              <span className="text-slate-400">{formatQty(m.previousQty)}</span>
                              <ArrowRight className="w-3 h-3 text-amber-400 shrink-0" />
                              <span className="font-bold text-white">
                                {formatQty(m.newQty)} {unit}
                              </span>
                            </div>
                            <span
                              className={`font-mono tabular-nums text-[11px] font-bold ${
                                isPositive
                                  ? 'text-emerald-400'
                                  : isNeutral
                                    ? 'text-slate-400'
                                    : 'text-rose-400'
                              }`}
                            >
                              {isPositive
                                ? `+${formatQty(m.changeQty)}`
                                : formatQty(m.changeQty)}{' '}
                              {unit}
                            </span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 text-center whitespace-nowrap">
                          <span
                            title={verify.detail}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                              verify.status === 'MISMATCH'
                                ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                : verify.status === 'LIVE_MATCH'
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                            }`}
                          >
                            {verify.status === 'MISMATCH' ? (
                              <AlertTriangle className="w-3 h-3" />
                            ) : (
                              <CheckCircle2 className="w-3 h-3" />
                            )}
                            <span>{verify.label}</span>
                          </span>
                        </td>

                        <td className="py-3.5 px-4 max-w-xs">
                          <p className="text-slate-300 text-[11px] leading-snug break-words">
                            {m.reason || '—'}
                          </p>
                          {m.costValue !== undefined && m.costValue > 0 && (
                            <div className="text-[10px] font-mono text-slate-400 mt-1">
                              Cost Impact:{' '}
                              <span className="text-slate-200 font-semibold">
                                {formatCurrency(m.costValue, settings.currencySymbol)}
                              </span>
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap text-slate-300 text-[11px]">
                          <span className="inline-flex items-center gap-1">
                            <UserIcon className="w-3 h-3 text-slate-500" />
                            {m.userName || 'System'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-800/80">
              {visibleMovements.map(m => {
                const prod = productById.get(m.productId);
                const unit = prod?.unit || 'pcs';
                const isPositive = m.changeQty > 0;
                const isNeutral = m.changeQty === 0;
                const typeMeta = getMovementTypeMeta(m.type);
                const isStore = Boolean(m.storeId && !floorStoreIdSet.has(m.storeId));
                const storeName = m.storeId ? storeById.get(m.storeId)?.name : undefined;
                const shopName = m.shopName || shopNameById.get(m.shopId) || 'Shop';
                const verify = getRowVerification(m);

                return (
                  <div key={m.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => onSelectProductFilter?.(m.productId)}
                          className="text-left w-full"
                        >
                          <h4 className="font-bold text-xs text-white truncate">
                            {m.productName || prod?.name || 'Unnamed Product'}
                          </h4>
                        </button>
                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5 text-[10px] text-slate-400">
                          <span className="font-mono">{formatDateTime(m.createdAt)}</span>
                          {prod?.sku && <span className="font-mono">• {prod.sku}</span>}
                        </div>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border shrink-0 ${
                          isPositive
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : isNeutral
                              ? 'bg-slate-800 text-slate-300 border-slate-700'
                              : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                        }`}
                      >
                        {isPositive ? '+' : ''}
                        {formatQty(m.changeQty)} {unit}
                      </span>
                    </div>

                    {/* Adjusted From -> To Pill */}
                    <div className="flex items-center justify-between gap-2 bg-slate-950/75 border border-slate-800 rounded-xl px-3 py-2">
                      <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                        Adjusted From → To
                      </span>
                      <div className="inline-flex items-center gap-1.5 font-mono tabular-nums text-xs">
                        <span className="text-slate-400">{formatQty(m.previousQty)}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-amber-400" />
                        <span className="font-bold text-white">
                          {formatQty(m.newQty)} {unit}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 flex-wrap text-[10px]">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-semibold ${
                            isStore
                              ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30'
                              : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          }`}
                        >
                          {isStore ? storeName || 'Store' : `Shop Floor (${shopName})`}
                        </span>
                        <span className={`px-2 py-0.5 rounded border font-semibold ${typeMeta.badgeClass}`}>
                          {typeMeta.label}
                        </span>
                      </div>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold border ${
                          verify.status === 'MISMATCH'
                            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            : verify.status === 'LIVE_MATCH'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-300 border-slate-700'
                        }`}
                      >
                        {verify.label}
                      </span>
                    </div>

                    {m.reason && (
                      <p className="text-[11px] text-slate-400 bg-slate-950/60 p-2 rounded-lg border border-slate-800 break-words">
                        {m.reason}
                      </p>
                    )}

                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>By {m.userName || 'System'}</span>
                      {m.costValue !== undefined && m.costValue > 0 && (
                        <span className="font-mono text-slate-300">
                          Cost: {formatCurrency(m.costValue, settings.currencySymbol)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination Footer */}
            {filteredMovements.length > PAGE_SIZE && (
              <div className="p-3 sm:px-5 bg-slate-950/50 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="text-[10px] sm:text-[11px] text-slate-500 text-center sm:text-left">
                  Showing{' '}
                  <span className="text-slate-300 font-semibold">
                    {Math.min(visibleCount, filteredMovements.length)}
                  </span>{' '}
                  of{' '}
                  <span className="text-slate-300 font-semibold">
                    {filteredMovements.length}
                  </span>{' '}
                  audit records
                </div>
                <div className="flex items-center gap-2">
                  {visibleCount > PAGE_SIZE && (
                    <button
                      type="button"
                      onClick={() => setVisibleCount(PAGE_SIZE)}
                      className="flex-1 sm:flex-none px-3 py-2 sm:py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold transition"
                    >
                      Show Less
                    </button>
                  )}
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => setVisibleCount(v => v + PAGE_SIZE)}
                      className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 sm:py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold shadow transition"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                      <span>See More ({Math.min(PAGE_SIZE, remaining)})</span>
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
};
