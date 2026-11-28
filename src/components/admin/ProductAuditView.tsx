import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  History,
  Package,
  RefreshCw,
  Search,
  Store,
  User as UserIcon,
  X,
  ChevronDown,
  Tag,
  Edit,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { ProductAuditLog, Shop } from '../../types';
import { formatDateTime } from '../../utils/formatters';
import { CustomDateRangeCalendar } from '../common/CustomDateRangeCalendar';

type DatePreset = 'ALL' | 'TODAY' | 'YESTERDAY' | 'THIS_WEEK' | 'THIS_MONTH' | 'CUSTOM';
type ChangeScopeFilter = 'ALL' | 'PRICE' | 'STOCK' | 'DETAILS' | 'STATUS';

interface ProductAuditViewProps {
  shops: Shop[];
  platformAdmin: boolean;
  initialProductId?: string | null;
  onClearProductFilter?: () => void;
  onBackToList: () => void;
  onOpenProductEdit?: (productId: string) => void;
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

const isPriceField = (field: string) =>
  field === 'sellingPrice' || field === 'purchasePrice';

const isStockField = (field: string) =>
  field === 'currentStock' || field === 'storeStock' || field === 'minStock';

const isStatusField = (field: string) => field === 'status';

export const ProductAuditView: React.FC<ProductAuditViewProps> = ({
  shops,
  platformAdmin,
  initialProductId,
  onClearProductFilter,
  onBackToList,
  onOpenProductEdit,
}) => {
  const { dbState, pullLatestNow, addToast } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [shopFilter, setShopFilter] = useState('ALL');
  const [changeScope, setChangeScope] = useState<ChangeScopeFilter>('ALL');
  const [datePreset, setDatePreset] = useState<DatePreset>('ALL');
  const [customStartDate, setCustomStartDate] = useState(() => toLocalYmd(new Date()));
  const [customEndDate, setCustomEndDate] = useState(() => toLocalYmd(new Date()));
  const [calendarTrigger, setCalendarTrigger] = useState(0);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const visibleShopIdSet = useMemo(() => new Set(shops.map(s => s.id)), [shops]);
  const shopNameById = useMemo(
    () => new Map(shops.map(s => [s.id, s.name])),
    [shops]
  );
  const productById = useMemo(
    () => new Map((dbState.products || []).map(p => [p.id, p])),
    [dbState.products]
  );

  // Scope audit logs to shops the user is permitted to manage/access
  const scopedLogs: ProductAuditLog[] = useMemo(() => {
    const raw = dbState.productAuditLogs || [];
    return raw
      .filter(log => {
        if (platformAdmin) return true;
        if (log.shopId && visibleShopIdSet.has(log.shopId)) return true;
        const prod = productById.get(log.productId);
        return Boolean(prod?.shopId && visibleShopIdSet.has(prod.shopId));
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }, [dbState.productAuditLogs, platformAdmin, visibleShopIdSet, productById]);

  const focusedProduct = initialProductId ? productById.get(initialProductId) : undefined;
  const focusedProductName =
    focusedProduct?.name ||
    scopedLogs.find(l => l.productId === initialProductId)?.productName ||
    'Selected Product';

  const filteredLogs = useMemo(() => {
    const bounds = getPresetBounds(datePreset, customStartDate, customEndDate);
    const q = searchQuery.toLowerCase().trim();

    return scopedLogs.filter(log => {
      if (initialProductId && log.productId !== initialProductId) return false;
      if (shopFilter !== 'ALL' && log.shopId !== shopFilter) return false;

      if (bounds) {
        const ymd = toLocalYmd(log.createdAt);
        if (!ymd || ymd < bounds.start || ymd > bounds.end) return false;
      }

      if (changeScope !== 'ALL') {
        const fields = (log.changes || []).map(c => c.field);
        if (changeScope === 'PRICE' && !fields.some(isPriceField)) return false;
        if (changeScope === 'STOCK' && !fields.some(isStockField)) return false;
        if (changeScope === 'STATUS' && !fields.some(isStatusField)) return false;
        if (
          changeScope === 'DETAILS' &&
          !fields.some(f => !isPriceField(f) && !isStockField(f) && !isStatusField(f))
        ) {
          return false;
        }
      }

      if (q) {
        const resolvedShopName = log.shopName || shopNameById.get(log.shopId) || '';
        const changesText = (log.changes || [])
          .map(c => `${c.label} ${c.oldValue} ${c.newValue}`)
          .join(' ')
          .toLowerCase();
        const matches =
          (log.productName || '').toLowerCase().includes(q) ||
          (log.productSku || '').toLowerCase().includes(q) ||
          (log.editedByName || '').toLowerCase().includes(q) ||
          resolvedShopName.toLowerCase().includes(q) ||
          changesText.includes(q);
        if (!matches) return false;
      }

      return true;
    });
  }, [
    scopedLogs,
    initialProductId,
    shopFilter,
    datePreset,
    customStartDate,
    customEndDate,
    changeScope,
    searchQuery,
    shopNameById,
  ]);

  const priceEditsCount = useMemo(
    () =>
      filteredLogs.filter(log => (log.changes || []).some(c => isPriceField(c.field)))
        .length,
    [filteredLogs]
  );

  const uniqueEditedProductsCount = useMemo(
    () => new Set(filteredLogs.map(log => log.productId)).size,
    [filteredLogs]
  );

  const visibleLogs = filteredLogs.slice(0, visibleCount);
  const hasMore = filteredLogs.length > visibleCount;
  const remaining = filteredLogs.length - visibleCount;

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const ok = await pullLatestNow(true);
      if (ok) {
        addToast({
          type: 'success',
          title: 'Product Audit Refreshed',
          description: 'Latest product edit history loaded from cloud database.',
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

  return (
    <div
      id="admin-product-audit-page"
      className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-8"
    >
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToList}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back</span>
          </button>
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight flex items-center gap-2">
              <History className="w-5 h-5 text-amber-400 shrink-0" />
              <span className="truncate">Product Audit</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Complete cloud history of edited products, price changes, stock updates, and status toggles
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={onBackToList}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-xs font-semibold transition"
          >
            <Package className="w-3.5 h-3.5 text-violet-400" />
            <span>Product List</span>
          </button>
        </div>
      </div>

      {/* Focused single-product banner if opened from a product row */}
      {initialProductId && (
        <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Tag className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-amber-100 truncate">
              Showing edit history for: <strong className="text-white">{focusedProductName}</strong>
            </span>
          </div>
          {onClearProductFilter && (
            <button
              type="button"
              onClick={onClearProductFilter}
              className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold inline-flex items-center gap-1 shrink-0 transition"
            >
              <X className="w-3.5 h-3.5" />
              <span>Show All Products</span>
            </button>
          )}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-3 gap-2.5 mb-4">
        <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl">
          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
            Total Edits
          </span>
          <span className="text-base sm:text-lg font-bold text-amber-300 font-mono">
            {filteredLogs.length}
          </span>
        </div>
        <div className="p-3 bg-slate-900 border border-emerald-500/20 rounded-xl">
          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
            Price Changes
          </span>
          <span className="text-base sm:text-lg font-bold text-emerald-400 font-mono">
            {priceEditsCount}
          </span>
        </div>
        <div className="p-3 bg-slate-900 border border-blue-500/20 rounded-xl">
          <span className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider block">
            Products Edited
          </span>
          <span className="text-base sm:text-lg font-bold text-blue-300 font-mono">
            {uniqueEditedProductsCount}
          </span>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 mb-4 space-y-2.5 text-xs">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => {
              setSearchQuery(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            placeholder="Search product name, SKU, edited by, shop, or changed value..."
            className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
          />
        </div>

        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
          {datePresetButtons.map(btn => (
            <button
              key={btn.id}
              type="button"
              onClick={() => {
                setDatePreset(btn.id);
                setVisibleCount(PAGE_SIZE);
                if (btn.id === 'CUSTOM') {
                  setCalendarTrigger(c => c + 1);
                }
              }}
              className={`py-2 rounded-lg border text-[11px] font-semibold transition ${
                datePreset === btn.id
                  ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                  : 'bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        {datePreset === 'CUSTOM' && (
          <CustomDateRangeCalendar
            startDate={customStartDate}
            endDate={customEndDate}
            onChangeStartDate={d => {
              setCustomStartDate(d);
              setVisibleCount(PAGE_SIZE);
            }}
            onChangeEndDate={d => {
              setCustomEndDate(d);
              setVisibleCount(PAGE_SIZE);
            }}
            openTrigger={calendarTrigger}
            accent="violet"
          />
        )}

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 flex-1 min-w-[240px] flex-wrap">
            {(
              [
                { id: 'ALL', label: 'All Changes' },
                { id: 'PRICE', label: 'Price' },
                { id: 'STOCK', label: 'Stock' },
                { id: 'DETAILS', label: 'Details' },
                { id: 'STATUS', label: 'Status' },
              ] as Array<{ id: ChangeScopeFilter; label: string }>
            ).map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setChangeScope(opt.id);
                  setVisibleCount(PAGE_SIZE);
                }}
                className={`flex-1 min-w-[60px] py-2 px-2.5 rounded-lg border text-[11px] font-semibold transition ${
                  changeScope === opt.id
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {(platformAdmin || shops.length > 1) && (
            <select
              value={shopFilter}
              onChange={e => {
                setShopFilter(e.target.value);
                setVisibleCount(PAGE_SIZE);
              }}
              className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
            >
              <option value="ALL">All Shops</option>
              {shops.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Audit List */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        {filteredLogs.length === 0 ? (
          <div className="py-14 px-4 text-center text-slate-500">
            <History className="w-10 h-10 mx-auto mb-2.5 opacity-40" />
            <p className="text-sm font-semibold text-slate-300">
              No product edits recorded yet
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Whenever a product&apos;s title, price, category, stock, SKU, barcode, images, or
              active status is edited, the exact before-and-after record appears here.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                    <th className="py-3 px-4 font-semibold">Edited At</th>
                    <th className="py-3 px-4 font-semibold">Product</th>
                    <th className="py-3 px-4 font-semibold">Shop</th>
                    <th className="py-3 px-4 font-semibold">Edited By</th>
                    <th className="py-3 px-4 font-semibold">Changes (Before → After)</th>
                    {onOpenProductEdit && (
                      <th className="py-3 px-4 text-right font-semibold">Action</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {visibleLogs.map(log => {
                    const currentProd = productById.get(log.productId);
                    const shopName =
                      log.shopName || shopNameById.get(log.shopId) || 'Unknown Shop';
                    const isStatusChange = log.action === 'STATUS_CHANGE';

                    return (
                      <tr key={log.id} className="hover:bg-slate-800/35 transition align-top">
                        <td className="py-3.5 px-4 text-slate-300 whitespace-nowrap font-mono text-[11px]">
                          <div>{formatDateTime(log.createdAt)}</div>
                          <span
                            className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                              isStatusChange
                                ? 'bg-violet-500/15 text-violet-300 border border-violet-500/25'
                                : 'bg-amber-500/15 text-amber-300 border border-amber-500/25'
                            }`}
                          >
                            {isStatusChange ? 'Status Change' : 'Product Edited'}
                          </span>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-white">
                            {currentProd?.name || log.productName}
                          </div>
                          {(currentProd?.sku || log.productSku) && (
                            <div className="font-mono text-[10px] text-slate-400 mt-0.5">
                              SKU: {currentProd?.sku || log.productSku}
                            </div>
                          )}
                          {!currentProd && (
                            <span className="inline-block mt-1 px-1.5 py-0.2 rounded text-[9px] bg-rose-500/10 text-rose-300 border border-rose-500/20">
                              Deleted / Removed
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-slate-300 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-medium">
                            <Store className="w-3 h-3 text-blue-400" />
                            {shopName}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-slate-200 font-medium">
                            <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                            {log.editedByName}
                          </span>
                        </td>

                        <td className="py-3.5 px-4">
                          <div className="space-y-1.5">
                            {(log.changes || []).map((chg, idx) => (
                              <div
                                key={`${log.id}-${chg.field}-${idx}`}
                                className="flex items-center gap-1.5 flex-wrap text-[11px] bg-slate-950/70 border border-slate-800/80 rounded-lg px-2.5 py-1.5"
                              >
                                <span className="font-semibold text-slate-300">
                                  {chg.label}:
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 line-through font-mono">
                                  {chg.oldValue}
                                </span>
                                <ArrowRight className="w-3 h-3 text-slate-500 shrink-0" />
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold font-mono">
                                  {chg.newValue}
                                </span>
                              </div>
                            ))}
                          </div>
                        </td>

                        {onOpenProductEdit && (
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            {currentProd && (
                              <button
                                type="button"
                                onClick={() => onOpenProductEdit(currentProd.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold transition"
                                title="Edit product"
                              >
                                <Edit className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-800/80">
              {visibleLogs.map(log => {
                const currentProd = productById.get(log.productId);
                const shopName =
                  log.shopName || shopNameById.get(log.shopId) || 'Unknown Shop';
                const isStatusChange = log.action === 'STATUS_CHANGE';

                return (
                  <div key={log.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="font-bold text-xs text-white truncate">
                          {currentProd?.name || log.productName}
                        </h4>
                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5 text-[10px] text-slate-400">
                          {(currentProd?.sku || log.productSku) && (
                            <span className="font-mono">
                              SKU: {currentProd?.sku || log.productSku}
                            </span>
                          )}
                          <span>• {shopName}</span>
                        </div>
                      </div>

                      <span
                        className={`px-2 py-0.5 rounded-full text-[9px] font-bold shrink-0 ${
                          isStatusChange
                            ? 'bg-violet-500/15 text-violet-300 border border-violet-500/25'
                            : 'bg-amber-500/15 text-amber-300 border border-amber-500/25'
                        }`}
                      >
                        {isStatusChange ? 'Status' : 'Edited'}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      {(log.changes || []).map((chg, idx) => (
                        <div
                          key={`${log.id}-m-${chg.field}-${idx}`}
                          className="p-2 rounded-lg bg-slate-950/80 border border-slate-800 text-[11px] space-y-1"
                        >
                          <div className="font-semibold text-slate-300">{chg.label}</div>
                          <div className="flex items-center gap-1.5 flex-wrap font-mono">
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 line-through">
                              {chg.oldValue}
                            </span>
                            <ArrowRight className="w-3 h-3 text-slate-500 shrink-0" />
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold">
                              {chg.newValue}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between pt-1.5 border-t border-slate-800/70 text-[10px] text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <UserIcon className="w-3 h-3 text-slate-500" />
                        <strong className="text-slate-200">{log.editedByName}</strong>
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono">{formatDateTime(log.createdAt)}</span>
                        {onOpenProductEdit && currentProd && (
                          <button
                            type="button"
                            onClick={() => onOpenProductEdit(currentProd.id)}
                            className="px-2 py-1 rounded bg-slate-800 text-slate-200 font-semibold inline-flex items-center gap-1"
                          >
                            <Edit className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination Footer */}
            {filteredLogs.length > PAGE_SIZE && (
              <div className="px-4 py-3 border-t border-slate-800 bg-slate-950/40 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[11px] text-slate-400">
                  Showing{' '}
                  <strong className="text-slate-200">
                    {Math.min(visibleCount, filteredLogs.length)}
                  </strong>{' '}
                  of <strong className="text-slate-200">{filteredLogs.length}</strong> edits
                </span>
                <div className="flex items-center gap-2">
                  {visibleCount > PAGE_SIZE && (
                    <button
                      type="button"
                      onClick={() => setVisibleCount(PAGE_SIZE)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                    >
                      Show Less
                    </button>
                  )}
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => setVisibleCount(c => c + PAGE_SIZE)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold transition"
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
