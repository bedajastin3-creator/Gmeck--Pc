import React, { useMemo, useState } from 'react';
import { Award, Crown, Search, Trophy } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { getLocalYMD, isSaleInDateRange } from '../../utils/saleDate';
import { hasAdminAccess } from '../../utils/permissions';
import { CustomDateRangeCalendar } from '../common/CustomDateRangeCalendar';

type RankPeriod = 'today' | 'week' | 'month' | 'custom';
type RankMode = 'mauzo' | 'order_king';

function computeRankRange(period: RankPeriod, customFrom: string, customTo: string) {
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  if (period === 'today') {
    const d = getLocalYMD(now);
    return { from: d, to: d };
  }
  if (period === 'week') {
    const past = new Date(now);
    past.setDate(past.getDate() - 6);
    return { from: getLocalYMD(past), to: getLocalYMD(now) };
  }
  if (period === 'month') {
    const past = new Date(now.getFullYear(), now.getMonth(), 1);
    return { from: getLocalYMD(past), to: getLocalYMD(now) };
  }
  return { from: customFrom || undefined, to: customTo || undefined };
}

export const SellerAssistantRanking: React.FC = () => {
  const { currentUser, dbState, availableShops, currentShop } = useApp();

  const [rankPeriod, setRankPeriod] = useState<RankPeriod>('month');
  const [rankStart, setRankStart] = useState('');
  const [rankEnd, setRankEnd] = useState('');
  const [rankCalendarTrigger, setRankCalendarTrigger] = useState(0);
  const [rankMode, setRankMode] = useState<RankMode>('mauzo');
  const [rankSearch, setRankSearch] = useState('');
  const [shopFilter, setShopFilter] = useState<string>('ALL');

  const accessibleShops = useMemo(() => {
    if (availableShops && availableShops.length > 0) return availableShops;
    const assignedIds = currentUser?.assignedShopIds || [];
    const allShops = dbState.shops || [];
    if (assignedIds.length > 0) {
      return allShops.filter(s => assignedIds.includes(s.id));
    }
    return currentShop ? [currentShop] : [];
  }, [availableShops, currentUser?.assignedShopIds, dbState.shops, currentShop]);

  const effectiveShopFilter = useMemo(() => {
    if (accessibleShops.length === 1) return accessibleShops[0].id;
    if (shopFilter !== 'ALL' && !accessibleShops.some(s => s.id === shopFilter)) {
      return 'ALL';
    }
    return shopFilter;
  }, [accessibleShops, shopFilter]);

  const rankRange = useMemo(
    () => computeRankRange(rankPeriod, rankStart, rankEnd),
    [rankPeriod, rankStart, rankEnd]
  );

  const selectedShopName = useMemo(() => {
    if (effectiveShopFilter === 'ALL') {
      if (accessibleShops.length === 1) return accessibleShops[0].name;
      return 'All Assigned Shops';
    }
    return accessibleShops.find(s => s.id === effectiveShopFilter)?.name || currentShop?.name || 'Shop';
  }, [effectiveShopFilter, accessibleShops, currentShop]);

  const assistantLeaderboard = useMemo(() => {
    const allowedShopIds = new Set(accessibleShops.map(s => s.id));
    const sales = (dbState.sales || []).filter(sale => {
      if (!sale || sale.status === 'VOIDED') return false;
      if (effectiveShopFilter !== 'ALL') {
        if (sale.shopId !== effectiveShopFilter) return false;
      } else if (allowedShopIds.size > 0 && sale.shopId && !allowedShopIds.has(sale.shopId)) {
        return false;
      }
      return isSaleInDateRange(sale, rankRange.from, rankRange.to);
    });

    const byAssistant = new Map<
      string,
      {
        key: string;
        assistantName: string;
        sellers: Set<string>;
        shops: Set<string>;
        orders: number;
        itemsSold: number;
        // Internal-only sorting metrics (NEVER displayed in Seller UI)
        _sortSales: number;
        _sortProfit: number;
      }
    >();

    for (const sale of sales) {
      const rawAssistant = (sale.assistantName || '').trim();
      if (!rawAssistant) continue;

      const key = rawAssistant.toLowerCase();
      if (!byAssistant.has(key)) {
        byAssistant.set(key, {
          key,
          assistantName: rawAssistant,
          sellers: new Set<string>(),
          shops: new Set<string>(),
          orders: 0,
          itemsSold: 0,
          _sortSales: 0,
          _sortProfit: 0,
        });
      }

      const rec = byAssistant.get(key)!;
      if (sale.sellerName) rec.sellers.add(sale.sellerName);
      if (sale.shopName) rec.shops.add(sale.shopName);

      const saleUnits = (sale.items || []).reduce(
        (sum, it) => sum + Number(it.quantity || 0),
        0
      );

      rec.orders += 1;
      rec.itemsSold += saleUnits;
      rec._sortSales += Number(sale.total || 0);
      rec._sortProfit += Number(sale.grossProfit || 0);
    }

    const normalized = Array.from(byAssistant.values()).map(r => ({
      key: r.key,
      assistantName: r.assistantName,
      sellersLabel: Array.from(r.sellers).join(', ') || 'Seller',
      shopsLabel: Array.from(r.shops).join(', '),
      orders: r.orders,
      itemsSold: Number(r.itemsSold.toFixed(2)),
      _sortSales: Number(r._sortSales.toFixed(2)),
      _sortProfit: Number(r._sortProfit.toFixed(2)),
    }));

    // Mauzo Mengi: Same ranking rule as Admin (profit -> sales -> orders),
    // but only orders & units are rendered for sellers.
    const mauzoRanked = [...normalized]
      .filter(a => a.orders > 0)
      .sort(
        (a, b) =>
          b._sortProfit - a._sortProfit ||
          b._sortSales - a._sortSales ||
          b.orders - a.orders ||
          a.assistantName.localeCompare(b.assistantName)
      )
      .map((item, idx) => ({
        key: item.key,
        assistantName: item.assistantName,
        sellersLabel: item.sellersLabel,
        shopsLabel: item.shopsLabel,
        orders: item.orders,
        itemsSold: item.itemsSold,
        rank: idx + 1,
      }));

    // Order King: Ranked by number of orders (tie-broken by sales -> profit -> name)
    const orderKingRanked = [...normalized]
      .filter(a => a.orders > 0)
      .sort(
        (a, b) =>
          b.orders - a.orders ||
          b._sortSales - a._sortSales ||
          b._sortProfit - a._sortProfit ||
          a.assistantName.localeCompare(b.assistantName)
      )
      .map((item, idx) => ({
        key: item.key,
        assistantName: item.assistantName,
        sellersLabel: item.sellersLabel,
        shopsLabel: item.shopsLabel,
        orders: item.orders,
        itemsSold: item.itemsSold,
        rank: idx + 1,
      }));

    return {
      mauzoRanked,
      orderKingRanked,
      topMauzo: mauzoRanked[0] || null,
      topOrderKing: orderKingRanked[0] || null,
    };
  }, [dbState.sales, accessibleShops, effectiveShopFilter, rankRange.from, rankRange.to]);

  const activeList =
    rankMode === 'mauzo'
      ? assistantLeaderboard.mauzoRanked
      : assistantLeaderboard.orderKingRanked;

  const q = rankSearch.trim().toLowerCase();
  const visibleRanked = q
    ? activeList.filter(
        a =>
          a.assistantName.toLowerCase().includes(q) ||
          a.sellersLabel.toLowerCase().includes(q) ||
          a.shopsLabel.toLowerCase().includes(q)
      )
    : activeList;

  const topOrders = assistantLeaderboard.topOrderKing?.orders || 0;

  if (!currentUser || hasAdminAccess(currentUser)) return null;

  return (
    <div id="seller-assistant-ranking-view" className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 bg-slate-950 pb-8">
      {/* Page Header */}
      <div className="space-y-3 pb-3 border-b border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
              <Crown className="w-5 h-5 text-amber-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight truncate">
                Assistant Rankings
              </h2>
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                {selectedShopName} ·{' '}
                {rankRange.from && rankRange.to
                  ? `${rankRange.from} → ${rankRange.to}`
                  : rankRange.from || rankRange.to || 'All Dates'}
              </p>
            </div>
          </div>

          <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-bold font-mono shrink-0">
            {activeList.length} Ranked
          </span>
        </div>

        <div className={`grid grid-cols-1 ${accessibleShops.length > 1 ? 'md:grid-cols-2' : ''} gap-2.5`}>
          {/* Shop Selector (only if assigned to multiple shops) */}
          {accessibleShops.length > 1 && (
            <select
              value={effectiveShopFilter}
              onChange={e => setShopFilter(e.target.value)}
              className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-amber-500"
            >
              <option value="ALL">All Assigned Shops</option>
              {accessibleShops.map(s => (
                <option key={s.id} value={s.id}>
                  🏪 {s.name}
                </option>
              ))}
            </select>
          )}

          {/* Period Filter: Day | Week | Month | Custom */}
          <div className="grid grid-cols-4 gap-1 bg-slate-900 p-1 rounded-xl border border-slate-800 text-xs font-semibold">
            {(
              [
                { id: 'today', label: 'Day' },
                { id: 'week', label: 'Week' },
                { id: 'month', label: 'Month' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setRankPeriod(p.id);
                  if (p.id === 'custom') {
                    setRankCalendarTrigger(c => c + 1);
                  }
                }}
                className={`py-2 rounded-lg transition ${
                  rankPeriod === p.id
                    ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {rankPeriod === 'custom' && (
          <CustomDateRangeCalendar
            startDate={rankStart}
            endDate={rankEnd}
            onChangeStartDate={setRankStart}
            onChangeEndDate={setRankEnd}
            openTrigger={rankCalendarTrigger}
            accent="amber"
          />
        )}
      </div>

      {/* Dual Category Leaders Summary (Orders & Units only — NO Sales or Profit) */}
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => setRankMode('mauzo')}
          className={`text-left p-3.5 rounded-2xl border transition ${
            rankMode === 'mauzo'
              ? 'bg-gradient-to-br from-amber-500/15 via-slate-900 to-slate-900 border-amber-400/50 shadow-lg shadow-amber-950/20'
              : 'bg-slate-900 border-slate-800 hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
              Mauzo Mengi #1
            </span>
            <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          </div>
          {assistantLeaderboard.topMauzo ? (
            <>
              <div className="text-xs sm:text-sm font-extrabold text-white truncate">
                1. {assistantLeaderboard.topMauzo.assistantName}
              </div>
              <div className="text-[11px] font-mono font-bold text-blue-300 mt-0.5 truncate">
                {assistantLeaderboard.topMauzo.orders.toLocaleString()}{' '}
                {assistantLeaderboard.topMauzo.orders === 1 ? 'order' : 'orders'}
              </div>
              <div className="text-[10px] text-slate-400 truncate">
                {assistantLeaderboard.topMauzo.itemsSold.toLocaleString()} units
              </div>
            </>
          ) : (
            <div className="text-[11px] text-slate-500 mt-1">No orders yet</div>
          )}
        </button>

        <button
          type="button"
          onClick={() => setRankMode('order_king')}
          className={`text-left p-3.5 rounded-2xl border transition ${
            rankMode === 'order_king'
              ? 'bg-gradient-to-br from-emerald-500/15 via-slate-900 to-slate-900 border-emerald-400/50 shadow-lg shadow-emerald-950/20'
              : 'bg-slate-900 border-slate-800 hover:border-slate-700'
          }`}
        >
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
              Order King #1
            </span>
            <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          </div>
          {assistantLeaderboard.topOrderKing ? (
            <>
              <div className="text-xs sm:text-sm font-extrabold text-white truncate">
                1. {assistantLeaderboard.topOrderKing.assistantName}
              </div>
              <div className="text-[11px] font-mono font-bold text-emerald-400 mt-0.5 truncate">
                {assistantLeaderboard.topOrderKing.orders.toLocaleString()}{' '}
                {assistantLeaderboard.topOrderKing.orders === 1 ? 'order' : 'orders'}
              </div>
              <div className="text-[10px] text-slate-400 truncate">
                {assistantLeaderboard.topOrderKing.itemsSold.toLocaleString()} units
              </div>
            </>
          ) : (
            <div className="text-[11px] text-slate-500 mt-1">No orders yet</div>
          )}
        </button>
      </div>

      {/* Ranking Mode Tabs: Mauzo Mengi | Order King */}
      <div className="grid grid-cols-2 gap-1.5 bg-slate-900 p-1 rounded-xl border border-slate-800">
        <button
          type="button"
          onClick={() => setRankMode('mauzo')}
          className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-xs font-bold transition ${
            rankMode === 'mauzo'
              ? 'bg-blue-600 text-white shadow'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Trophy className="w-3.5 h-3.5" />
          <span>Mauzo Mengi</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
              rankMode === 'mauzo' ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-400'
            }`}
          >
            {assistantLeaderboard.mauzoRanked.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setRankMode('order_king')}
          className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg text-xs font-bold transition ${
            rankMode === 'order_king'
              ? 'bg-emerald-600 text-white shadow'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Crown className="w-3.5 h-3.5" />
          <span>Order King</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
              rankMode === 'order_king'
                ? 'bg-white/20 text-white'
                : 'bg-slate-800 text-slate-400'
            }`}
          >
            {assistantLeaderboard.orderKingRanked.length}
          </span>
        </button>
      </div>

      {/* Search Assistant */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
        <input
          type="text"
          value={rankSearch}
          onChange={e => setRankSearch(e.target.value)}
          placeholder="Search ranked assistant..."
          className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
        />
      </div>

      {/* Ranked List */}
      {visibleRanked.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl py-12 px-4 text-center space-y-2">
          <Award className="w-9 h-9 text-slate-600 mx-auto" />
          <div className="text-sm font-semibold text-slate-300">
            No assistant orders recorded in this period
          </div>
          <p className="text-xs text-slate-500 max-w-xs mx-auto">
            Try switching to Week, Month, or Custom dates to view assistant rankings.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleRanked.map(item => {
            const isFirst = item.rank === 1;
            const isSecond = item.rank === 2;
            const isThird = item.rank === 3;
            const orderPctOfLeader =
              topOrders > 0
                ? Math.max(4, Math.min(100, Math.round((item.orders / topOrders) * 100)))
                : 100;

            if (isFirst) {
              return (
                <div
                  key={item.key}
                  className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-amber-500/20 via-amber-950/20 to-slate-900 border border-amber-400/60 p-4 shadow-xl shadow-amber-950/30 space-y-3"
                >
                  {/* Subtle Crown watermark */}
                  <Crown className="w-24 h-24 text-amber-400/10 absolute -right-4 -top-4 rotate-12 pointer-events-none" />

                  <div className="relative flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {/* Crown + #1 Gold Medallion */}
                      <div className="flex flex-col items-center shrink-0">
                        <Crown className="w-5 h-5 text-amber-300 fill-amber-400/40 drop-shadow mb-0.5" />
                        <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-amber-300 via-yellow-400 to-amber-600 text-slate-950 font-black text-base font-mono flex items-center justify-center shadow-lg shadow-amber-500/30 ring-2 ring-amber-200/70">
                          #1
                        </div>
                      </div>

                      <div className="min-w-0">
                        <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-400/20 border border-amber-400/40 text-amber-200 text-[10px] font-bold uppercase tracking-wider mb-1">
                          <span>
                            {rankMode === 'mauzo'
                              ? 'Top Mauzo Mengi Leader'
                              : 'Order King Leader'}
                          </span>
                        </div>
                        <div className="text-base sm:text-lg font-extrabold text-white leading-tight truncate">
                          1. {item.assistantName}
                        </div>
                        <div className="text-[11px] text-amber-100/75 truncate mt-0.5">
                          Seller: {item.sellersLabel}
                          {item.shopsLabel ? ` · ${item.shopsLabel}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-[10px] uppercase tracking-wider text-amber-200/80 font-semibold">
                        Orders
                      </div>
                      <div className="text-base sm:text-lg font-black font-mono tabular-nums text-amber-300">
                        {item.orders.toLocaleString()} {item.orders === 1 ? 'order' : 'orders'}
                      </div>
                    </div>
                  </div>

                  {/* Champion Metrics Strip — Orders & Units Only */}
                  <div className="relative grid grid-cols-2 gap-2 pt-2 border-t border-amber-400/20">
                    <div className="bg-slate-950/60 rounded-xl px-3 py-2 border border-amber-500/20">
                      <div className="text-[10px] text-slate-400">Orders</div>
                      <div className="text-sm font-bold font-mono text-blue-300 mt-0.5">
                        {item.orders.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-slate-950/60 rounded-xl px-3 py-2 border border-amber-500/20">
                      <div className="text-[10px] text-slate-400">Units Sold</div>
                      <div className="text-sm font-bold font-mono text-emerald-400 mt-0.5">
                        {item.itemsSold.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {/* Order King Leader Bar (Order count only — never profit/sales ratio) */}
                  {rankMode === 'order_king' && (
                    <div className="relative flex items-center gap-2">
                      <div className="flex-1 h-2 rounded-full bg-slate-950/80 overflow-hidden">
                        <div className="h-full w-full rounded-full bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500" />
                      </div>
                      <span className="text-[10px] font-mono font-bold text-amber-300 shrink-0">
                        100%
                      </span>
                    </div>
                  )}
                </div>
              );
            }

            // Ranks #2, #3, #4+
            const badgeStyle = isSecond
              ? 'bg-gradient-to-br from-slate-200 to-slate-400 text-slate-950 ring-1 ring-slate-200/60'
              : isThird
                ? 'bg-gradient-to-br from-amber-600 to-orange-800 text-amber-50 ring-1 ring-amber-500/50'
                : 'bg-slate-800 text-slate-300 border border-slate-700';

            const cardBorder = isSecond
              ? 'border-slate-500/40'
              : isThird
                ? 'border-amber-700/40'
                : 'border-slate-800';

            return (
              <div
                key={item.key}
                className={`rounded-2xl bg-slate-900 border ${cardBorder} p-3.5 space-y-2.5 shadow-sm`}
              >
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl font-extrabold text-xs font-mono flex items-center justify-center shrink-0 ${badgeStyle}`}
                    >
                      #{item.rank}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-white truncate">
                        {item.rank}. {item.assistantName}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        Seller: {item.sellersLabel}
                        {item.shopsLabel ? ` · ${item.shopsLabel}` : ''}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div
                      className={`text-sm font-extrabold font-mono tabular-nums ${
                        rankMode === 'mauzo' ? 'text-blue-400' : 'text-emerald-400'
                      }`}
                    >
                      {item.orders.toLocaleString()} {item.orders === 1 ? 'order' : 'orders'}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      {item.itemsSold.toLocaleString()} units
                    </div>
                  </div>
                </div>

                {/* Orders & Units Details */}
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    {item.orders.toLocaleString()} {item.orders === 1 ? 'order' : 'orders'} ·{' '}
                    {item.itemsSold.toLocaleString()} units sold
                  </span>
                  {rankMode === 'order_king' && (
                    <span className="font-mono text-[10px] text-slate-500 shrink-0 ml-2">
                      {orderPctOfLeader}% of #1
                    </span>
                  )}
                </div>

                {rankMode === 'order_king' && (
                  <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400"
                      style={{ width: `${orderPctOfLeader}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
