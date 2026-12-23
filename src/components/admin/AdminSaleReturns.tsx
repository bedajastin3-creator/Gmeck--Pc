import React, { useState, useMemo, useEffect } from 'react';
import {
  RotateCcw,
  Search,
  Calendar,
  Package,
  TrendingDown,
  Receipt,
  RefreshCw,
  History,
  ChevronDown,
  ChevronUp,
  Store,
  User as UserIcon,
  X,
  ArrowUpRight,
  Layers,
  CheckCircle2,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { SalesService } from '../../services/salesService';
import { SaleReturn } from '../../types';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import {
  getAdminManagedShops,
  hasAdminAccess,
  isPlatformAdmin,
  isShopAdmin,
} from '../../utils/permissions';
import { CustomDateRangeCalendar } from '../common/CustomDateRangeCalendar';

type ReturnPeriod = 'ALL' | 'TODAY' | 'WEEK' | 'MONTH' | 'CUSTOM';
type ReturnTypeFilter = 'ALL' | 'FULL' | 'PARTIAL';

const PAGE_SIZE = 15;

const toYMD = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const computePeriodRange = (
  period: ReturnPeriod
): { start: string; end: string } | null => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (period === 'TODAY') {
    return { start: toYMD(today), end: toYMD(today) };
  }
  if (period === 'WEEK') {
    const start = new Date(today);
    start.setDate(start.getDate() - 6);
    return { start: toYMD(start), end: toYMD(today) };
  }
  if (period === 'MONTH') {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    return { start: toYMD(start), end: toYMD(today) };
  }
  return null;
};

const formatReturnDateLabel = (ymd?: string): string => {
  if (!ymd) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

const formatQty = (qty: number): string => {
  const n = Number(qty) || 0;
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
};

export const AdminSaleReturns: React.FC = () => {
  const { currentUser, dbState, setActiveTab, showReceipt, pullLatestNow, addToast } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [period, setPeriod] = useState<ReturnPeriod>('ALL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [customCalendarOpenTrigger, setCustomCalendarOpenTrigger] = useState(0);
  const [shopFilter, setShopFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState<ReturnTypeFilter>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    if (period === 'ALL') {
      setStartDate('');
      setEndDate('');
      return;
    }
    if (period === 'CUSTOM') return;
    const range = computePeriodRange(period);
    if (range) {
      setStartDate(range.start);
      setEndDate(range.end);
    }
  }, [period]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, period, startDate, endDate, shopFilter, typeFilter]);

  useEffect(() => {
    if (!currentUser) return;
    if (document.visibilityState !== 'hidden') {
      void pullLatestNow(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id]);

  const settings = dbState.settings;
  const platformAdmin = currentUser ? isPlatformAdmin(currentUser) : false;
  const shopAdmin = currentUser ? isShopAdmin(currentUser) : false;

  const shops = useMemo(() => {
    const allShops = dbState.shops || [];
    if (!currentUser) return [];
    if (platformAdmin) return allShops;
    if (shopAdmin) return getAdminManagedShops(currentUser, allShops);
    return allShops.filter(s => (currentUser.assignedShopIds || []).includes(s.id));
  }, [dbState.shops, currentUser, platformAdmin, shopAdmin]);

  const salesById = useMemo(
    () => new Map((dbState.sales || []).map(s => [s.id, s])),
    [dbState.sales]
  );

  const filteredReturns: SaleReturn[] = useMemo(() => {
    if (!currentUser) return [];
    const activeRange =
      period === 'ALL' ? null : period === 'CUSTOM' ? { start: startDate, end: endDate } : computePeriodRange(period);
    return SalesService.getSaleReturns(
      {
        shopId: shopFilter,
        returnType: typeFilter,
        search: searchQuery,
        startDate: activeRange?.start || undefined,
        endDate: activeRange?.end || undefined,
      },
      currentUser
    );
  }, [currentUser, dbState.saleReturns, shopFilter, typeFilter, searchQuery, period, startDate, endDate]);

  const metrics = useMemo(() => {
    const totalReturns = filteredReturns.length;
    const fullCount = filteredReturns.filter(r => r.returnType === 'FULL').length;
    const partialCount = totalReturns - fullCount;
    const totalUnits = Number(
      filteredReturns.reduce((sum, r) => sum + (Number(r.totalReturnQty) || 0), 0).toFixed(4)
    );
    const totalRefund = Number(
      filteredReturns.reduce((sum, r) => sum + (Number(r.totalReturnAmount) || 0), 0).toFixed(2)
    );
    const totalProfitReversed = Number(
      filteredReturns.reduce((sum, r) => sum + (Number(r.totalProfitReversed) || 0), 0).toFixed(2)
    );
    return {
      totalReturns,
      fullCount,
      partialCount,
      totalUnits,
      totalRefund,
      totalProfitReversed,
    };
  }, [filteredReturns]);

  if (!currentUser) return null;
  if (
    !hasAdminAccess(currentUser) &&
    !currentUser.permissions?.canEditSales &&
    !currentUser.permissions?.canDeleteSales
  ) {
    return null;
  }

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const ok = await pullLatestNow(true);
      addToast({
        type: ok ? 'success' : 'error',
        title: ok ? 'Synced' : 'Refresh Failed',
        description: ok
          ? 'Latest sales returns loaded from cloud.'
          : 'Could not reach cloud database right now.',
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    period !== 'ALL' ||
    shopFilter !== 'ALL' ||
    typeFilter !== 'ALL';

  const visibleReturns = filteredReturns.slice(0, visibleCount);
  const hasMore = filteredReturns.length > visibleCount;

  const renderTypeBadge = (ret: SaleReturn) =>
    ret.returnType === 'FULL' ? (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">
        Full Sale
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
        Partial Unit
      </span>
    );

  return (
    <div
      id="admin-sale-returns-view"
      className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto pb-24 sm:pb-6"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 shrink-0">
            <RotateCcw className="w-5 h-5 text-amber-400" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight truncate">
              Sales Return List
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Complete log of full and single-unit returns with automatic stock restoration
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 font-semibold text-xs transition disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-sky-400 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            id="sale-returns-to-sales-btn"
            onClick={() => setActiveTab('sales')}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600 border border-indigo-500/40 text-indigo-200 hover:text-white font-semibold text-xs transition"
          >
            <History className="w-3.5 h-3.5" />
            <span>Sales History</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
            <span>Total Returns</span>
            <RotateCcw className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-xl font-bold font-mono text-white mt-1 tabular-nums">
            {metrics.totalReturns}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            {metrics.fullCount} full • {metrics.partialCount} partial
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
            <span>Units Restocked</span>
            <Package className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-xl font-bold font-mono text-emerald-400 mt-1 tabular-nums">
            +{formatQty(metrics.totalUnits)}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5 inline-flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3 text-emerald-500" />
            Returned to shop stock
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
            <span>Total Refunded</span>
            <TrendingDown className="w-4 h-4 text-rose-400" />
          </div>
          <div className="text-xl font-bold font-mono text-rose-400 mt-1 tabular-nums truncate">
            {formatCurrency(metrics.totalRefund, settings.currencySymbol)}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">Value deducted from sales</div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] font-medium text-slate-400 flex items-center justify-between">
            <span>Profit Reversed</span>
            <Layers className="w-4 h-4 text-sky-400" />
          </div>
          <div className="text-xl font-bold font-mono text-sky-300 mt-1 tabular-nums truncate">
            {formatCurrency(metrics.totalProfitReversed, settings.currencySymbol)}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">Margin adjustment</div>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 mb-4 space-y-2.5 text-xs">
        <div className="relative">
          <Search className="w-4 h-4 text-amber-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search return #, receipt #, product, SKU, seller, shop, or reason..."
            className="w-full bg-slate-950 border border-slate-700/90 hover:border-slate-600 focus:border-amber-500 rounded-xl pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500/25 transition"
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

        <div className="grid grid-cols-5 gap-1.5">
          {(
            [
              { id: 'ALL', label: 'All Time' },
              { id: 'TODAY', label: 'Today' },
              { id: 'WEEK', label: 'Week' },
              { id: 'MONTH', label: 'Month' },
              { id: 'CUSTOM', label: 'Custom' },
            ] as const
          ).map(p => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setPeriod(p.id);
                if (p.id === 'CUSTOM') setCustomCalendarOpenTrigger(c => c + 1);
              }}
              className={`py-2 rounded-lg border text-[11px] font-semibold transition ${
                period === p.id
                  ? 'bg-amber-500/25 border-amber-500/50 text-amber-200'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {period === 'CUSTOM' && (
          <CustomDateRangeCalendar
            startDate={startDate}
            endDate={endDate}
            onChangeStartDate={setStartDate}
            onChangeEndDate={setEndDate}
            openTrigger={customCalendarOpenTrigger}
            accent="amber"
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select
            value={shopFilter}
            onChange={e => setShopFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
          >
            <option value="ALL">
              {shopAdmin && !platformAdmin
                ? shops.length === 1
                  ? shops[0].name
                  : 'All Managed Shops'
                : 'All Shops'}
            </option>
            {(platformAdmin || shops.length > 1) &&
              shops.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>

          <select
            value={typeFilter}
            onChange={e => setTypeFilter(e.target.value as ReturnTypeFilter)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-amber-500"
          >
            <option value="ALL">All Return Types</option>
            <option value="FULL">Full Sale Returns</option>
            <option value="PARTIAL">Partial / Single-Unit Returns</option>
          </select>
        </div>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setPeriod('ALL');
              setStartDate('');
              setEndDate('');
              setShopFilter('ALL');
              setTypeFilter('ALL');
            }}
            className="w-full px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition text-xs"
          >
            Reset Filters
          </button>
        )}
      </div>

      {/* Returns Container */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        {filteredReturns.length === 0 ? (
          <div className="py-16 text-center text-slate-500 px-4">
            <RotateCcw className="w-10 h-10 mx-auto mb-3 opacity-35 text-amber-400" />
            <p className="text-sm font-semibold text-slate-200">No sales returns recorded yet</p>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Open <strong className="text-slate-300">All Sales Reports</strong> and click the{' '}
              <strong className="text-amber-300">Return</strong> button next to Void on any
              transaction to return the full sale or individual product units back into stock.
            </p>
            <button
              type="button"
              onClick={() => setActiveTab('sales')}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500 text-amber-200 hover:text-slate-950 border border-amber-500/40 text-xs font-semibold transition"
            >
              <History className="w-3.5 h-3.5" />
              <span>Go to Sales History</span>
            </button>
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-800/80">
              {visibleReturns.map(ret => {
                const isExpanded = expandedId === ret.id;
                const linkedSale = salesById.get(ret.saleId);
                return (
                  <div key={ret.id} className="p-3.5 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[11px] font-bold text-amber-300 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded">
                            {ret.returnNumber}
                          </span>
                          {renderTypeBadge(ret)}
                        </div>
                        <div className="text-[11px] font-mono text-slate-300 mt-1 flex items-center gap-1.5">
                          <Receipt className="w-3 h-3 text-slate-500" />
                          <span>Receipt #{ret.receiptNumber || '—'}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Calendar className="w-3 h-3" />
                            {formatReturnDateLabel(ret.returnDate)} • {formatDateTime(ret.createdAt)}
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="font-mono font-bold text-rose-400 text-sm tabular-nums">
                          -{formatCurrency(ret.totalReturnAmount, settings.currencySymbol)}
                        </div>
                        <div className="text-[10px] font-mono font-bold text-emerald-400 tabular-nums">
                          +{formatQty(ret.totalReturnQty)} restocked
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-950 text-blue-300 border border-blue-800/50 font-semibold">
                        <Store className="w-2.5 h-2.5" />
                        {ret.shopName || 'Shop'}
                      </span>
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                        <UserIcon className="w-2.5 h-2.5" />
                        By {ret.returnedByName}
                      </span>
                      {ret.paymentMethod && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase">
                          {ret.paymentMethod}
                        </span>
                      )}
                    </div>

                    <div className="bg-slate-950/70 rounded-xl border border-slate-800/90 overflow-hidden">
                      <div className="divide-y divide-slate-800/60">
                        {(ret.items || []).slice(0, isExpanded ? undefined : 2).map((item, idx) => (
                          <div
                            key={item.id || idx}
                            className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                          >
                            <div className="min-w-0 flex-1">
                              <span className="text-slate-200 font-medium break-words">
                                {item.productName}
                              </span>
                              <span className="block text-[10px] font-mono text-slate-500">
                                Orig: {formatQty(item.originalQty)} • Returned:{' '}
                                <span className="text-emerald-400 font-bold">
                                  {formatQty(item.returnQty)}
                                </span>{' '}
                                • Left: {formatQty(item.remainingQty)}
                              </span>
                            </div>
                            <span className="shrink-0 font-mono text-[10px] text-rose-300 font-bold tabular-nums">
                              -{formatCurrency(item.returnTotal, settings.currencySymbol)}
                            </span>
                          </div>
                        ))}
                      </div>
                      {(ret.items || []).length > 2 && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : ret.id)}
                          className="w-full py-1.5 bg-slate-900/80 border-t border-slate-800/80 text-[10px] font-semibold text-amber-300 flex items-center justify-center gap-1"
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="w-3 h-3" /> Show Less Items
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3 h-3" /> Show All {ret.items.length} Items
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    <div className="text-[11px] text-slate-300 bg-slate-950/50 border border-slate-800/70 rounded-lg px-2.5 py-1.5">
                      <span className="text-slate-500 font-semibold">Reason: </span>
                      {ret.reason}
                    </div>

                    {linkedSale && (
                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          onClick={() => showReceipt(linkedSale)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold transition"
                        >
                          <Receipt className="w-3 h-3" />
                          View Original Sale
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                    <th className="py-3 px-4 font-semibold">Return #</th>
                    <th className="py-3 px-4 font-semibold">Date</th>
                    <th className="py-3 px-4 font-semibold">Original Receipt</th>
                    <th className="py-3 px-4 font-semibold">Shop</th>
                    <th className="py-3 px-4 font-semibold">Type</th>
                    <th className="py-3 px-4 font-semibold">Returned Products</th>
                    <th className="py-3 px-4 text-right font-semibold">Qty Restocked</th>
                    <th className="py-3 px-4 text-right font-semibold">Refund</th>
                    <th className="py-3 px-4 text-right font-semibold">Profit Adj.</th>
                    <th className="py-3 px-4 font-semibold">Reason & By</th>
                    <th className="py-3 px-4 text-right font-semibold">Sale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {visibleReturns.map(ret => {
                    const linkedSale = salesById.get(ret.saleId);
                    const isExpanded = expandedId === ret.id;
                    const itemsToShow = isExpanded ? ret.items || [] : (ret.items || []).slice(0, 3);
                    const hasExtraItems = (ret.items || []).length > 3;

                    return (
                      <tr key={ret.id} className="hover:bg-slate-850/50 transition align-top">
                        <td className="py-3 px-4 font-mono font-bold text-amber-300 whitespace-nowrap">
                          {ret.returnNumber}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-mono text-slate-200 text-xs">
                            {formatReturnDateLabel(ret.returnDate)}
                          </div>
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            {formatDateTime(ret.createdAt)}
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="font-mono font-semibold text-white">
                            #{ret.receiptNumber || '—'}
                          </span>
                          {ret.sellerName && (
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              Seller: {ret.sellerName}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded bg-blue-950/70 text-blue-300 border border-blue-800/50 text-[10px] font-semibold">
                            {ret.shopName || 'N/A'}
                          </span>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">{renderTypeBadge(ret)}</td>
                        <td className="py-3 px-4 min-w-[240px] max-w-sm">
                          <div className="rounded-lg bg-slate-950/60 border border-slate-800/80 divide-y divide-slate-800/60 overflow-hidden">
                            {itemsToShow.map((item, idx) => (
                              <div
                                key={item.id || idx}
                                className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="text-slate-200 font-medium break-words">
                                    {item.productName}
                                  </div>
                                  <div className="text-[10px] font-mono text-slate-500">
                                    {formatQty(item.originalQty)} sold →{' '}
                                    <span className="text-emerald-400 font-bold">
                                      +{formatQty(item.returnQty)}
                                    </span>{' '}
                                    restocked • {formatQty(item.remainingQty)} left
                                  </div>
                                </div>
                                <span className="shrink-0 font-mono text-[10px] text-rose-300 font-semibold tabular-nums">
                                  -{formatCurrency(item.returnTotal, settings.currencySymbol)}
                                </span>
                              </div>
                            ))}
                            {hasExtraItems && (
                              <button
                                type="button"
                                onClick={() => setExpandedId(isExpanded ? null : ret.id)}
                                className="w-full py-1 text-[10px] font-semibold text-amber-300 bg-slate-900/70 hover:bg-slate-800/80 transition"
                              >
                                {isExpanded
                                  ? 'Show fewer'
                                  : `+${ret.items.length - 3} more item(s)`}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-emerald-400 whitespace-nowrap tabular-nums">
                          +{formatQty(ret.totalReturnQty)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-rose-400 whitespace-nowrap tabular-nums">
                          -{formatCurrency(ret.totalReturnAmount, settings.currencySymbol)}
                          {ret.paymentMethod && (
                            <div className="text-[10px] font-normal text-slate-500 uppercase mt-0.5">
                              {ret.paymentMethod}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-sky-300 whitespace-nowrap tabular-nums">
                          -{formatCurrency(ret.totalProfitReversed, settings.currencySymbol)}
                        </td>
                        <td className="py-3 px-4 max-w-[210px]">
                          <p className="text-slate-200 text-[11px] leading-snug break-words">
                            {ret.reason}
                          </p>
                          <p className="text-[10px] text-slate-500 mt-1">
                            By {ret.returnedByName}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {linkedSale ? (
                            <button
                              type="button"
                              onClick={() => showReceipt(linkedSale)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition"
                            >
                              Receipt
                            </button>
                          ) : (
                            <span className="text-[10px] text-slate-600">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {(filteredReturns.length > PAGE_SIZE || visibleCount > PAGE_SIZE) && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-4 py-3 border-t border-slate-800 bg-slate-950/60 text-xs">
                <span className="text-slate-400">
                  Showing <strong className="text-white">{visibleReturns.length}</strong> of{' '}
                  <strong className="text-white">{filteredReturns.length}</strong> returns
                </span>
                <div className="flex items-center gap-2">
                  {visibleCount > PAGE_SIZE && (
                    <button
                      type="button"
                      onClick={() => setVisibleCount(PAGE_SIZE)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold transition"
                    >
                      Show Less
                    </button>
                  )}
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => setVisibleCount(prev => prev + PAGE_SIZE)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold transition"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                      <span>
                        See More ({Math.min(PAGE_SIZE, filteredReturns.length - visibleReturns.length)})
                      </span>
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
