import React, { useEffect, useMemo, useState } from 'react';
import { Award, Calendar, CheckCircle2, Crown, Gift, Search, Target, Trophy } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { getLocalYMD, isSaleInDateRange } from '../../utils/saleDate';
import { hasAdminAccess } from '../../utils/permissions';
import { formatCurrency } from '../../utils/formatters';
import { computeTargetProgress, getAssistantTargets } from '../../utils/assistantChallenge';

type RankMode = 'mauzo' | 'order_king';

export const SellerAssistantRanking: React.FC = () => {
  const { currentUser, dbState, availableShops, currentShop, refreshSettingsFromCloud, setActiveTab } = useApp();

  const [rankMode, setRankMode] = useState<RankMode>('mauzo');
  const [rankSearch, setRankSearch] = useState('');
  const [shopFilter, setShopFilter] = useState<string>('ALL');

  useEffect(() => {
    void refreshSettingsFromCloud();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const settings = dbState.settings;
  const currencySymbol = settings?.currencySymbol || 'TSh';
  const targets = useMemo(() => getAssistantTargets(settings), [settings]);
  const hasAnyTarget = targets.faidaTarget > 0 || targets.unitTarget > 0;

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

  const todayYMD = getLocalYMD(new Date());
  const rankRange = useMemo(
    () => ({ from: todayYMD, to: todayYMD }),
    [todayYMD]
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
        // Internal-only sorting & target-progress metrics (NEVER displayed as raw currency in Seller UI)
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

    const normalized = Array.from(byAssistant.values()).map(r => {
      const safeProfit = Number(r._sortProfit.toFixed(2));
      const safeUnits = Number(r.itemsSold.toFixed(2));
      const faidaProgress = computeTargetProgress(safeProfit, targets.faidaTarget, targets.faidaPrize);
      const unitProgress = computeTargetProgress(safeUnits, targets.unitTarget, targets.unitPrize);

      return {
        key: r.key,
        assistantName: r.assistantName,
        sellersLabel: Array.from(r.sellers).join(', ') || 'Seller',
        shopsLabel: Array.from(r.shops).join(', '),
        orders: r.orders,
        itemsSold: safeUnits,
        faidaProgress,
        unitProgress,
        _sortSales: Number(r._sortSales.toFixed(2)),
        _sortProfit: safeProfit,
      };
    });

    // BINGWA WA FAIDA: Same ranking rule as Admin (profit -> sales -> orders),
    // exposing ONLY rank, orders, units, and target percentage (never raw profit/sales amounts).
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
        faidaProgress: item.faidaProgress,
        unitProgress: item.unitProgress,
        rank: idx + 1,
      }));

    // ALIYEUZA VITU VINGI: Ranked by Units Sold (tie-broken by orders -> sales -> profit -> name)
    const orderKingRanked = [...normalized]
      .filter(a => a.itemsSold > 0)
      .sort(
        (a, b) =>
          b.itemsSold - a.itemsSold ||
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
        faidaProgress: item.faidaProgress,
        unitProgress: item.unitProgress,
        rank: idx + 1,
      }));

    const topMauzo = mauzoRanked[0] || null;
    const topOrderKing = orderKingRanked[0] || null;
    const faidaWinnerMilestones = topMauzo ? topMauzo.faidaProgress.milestonesHit : 0;
    const unitWinnerMilestones = topOrderKing ? topOrderKing.unitProgress.milestonesHit : 0;
    const faidaWinnersCount = faidaWinnerMilestones > 0 ? 1 : 0;
    const unitWinnersCount = unitWinnerMilestones > 0 ? 1 : 0;

    return {
      mauzoRanked,
      orderKingRanked,
      topMauzo,
      topOrderKing,
      faidaWinnersCount,
      faidaWinnerMilestones,
      unitWinnersCount,
      unitWinnerMilestones,
    };
  }, [
    dbState.sales,
    accessibleShops,
    effectiveShopFilter,
    rankRange.from,
    rankRange.to,
    targets.faidaTarget,
    targets.faidaPrize,
    targets.unitTarget,
    targets.unitPrize,
  ]);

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

  const topUnits = assistantLeaderboard.topOrderKing?.itemsSold || 0;

  if (!currentUser || hasAdminAccess(currentUser)) return null;

  return (
    <div id="seller-assistant-ranking-view" className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 bg-slate-950 pb-8">
      {/* Page Header */}
      <div className="space-y-3 pb-3 border-b border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
              <Crown className="w-5 h-5 text-amber-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight truncate">
                Assistant Rankings
              </h2>
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                {selectedShopName} · Today ({todayYMD})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('prize_winners')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-bold transition"
            >
              <Trophy className="w-3.5 h-3.5" />
              <span>Prize Winners</span>
            </button>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 text-[11px] font-semibold font-mono">
              <Calendar className="w-3 h-3 text-amber-400" />
              <span>Today Only</span>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-bold font-mono">
              {activeList.length} Ranked
            </span>
          </div>
        </div>

        {/* Shop Selector (only if assigned to multiple shops) */}
        {accessibleShops.length > 1 && (
          <div>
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
          </div>
        )}
      </div>

      {/* Active Prize Challenges Banner */}
      {hasAnyTarget && (
        <div className="rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-amber-950/20 border border-amber-500/30 p-3.5 sm:p-4 space-y-3 shadow-lg">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                <Gift className="w-4 h-4 text-amber-400" />
              </div>
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-extrabold text-white tracking-tight truncate">
                  Target &amp; Prize Challenges
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  Only #1 in each category wins · Repeats every milestone reached
                </div>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold uppercase tracking-wider shrink-0">
              #1 Wins
            </span>
          </div>

          <div
            className={`grid grid-cols-1 ${
              targets.faidaTarget > 0 && targets.unitTarget > 0 ? 'sm:grid-cols-2' : ''
            } gap-2.5`}
          >
            {targets.faidaTarget > 0 && (
              <div
                onClick={() => setRankMode('mauzo')}
                className={`cursor-pointer rounded-xl p-3 border transition ${
                  rankMode === 'mauzo'
                    ? 'bg-amber-500/10 border-amber-400/50'
                    : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    <Trophy className="w-3 h-3 text-amber-400" />
                    BINGWA WA FAIDA
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-mono font-bold text-slate-200">
                    {assistantLeaderboard.faidaWinnersCount === 1
                      ? `#1 Won (${assistantLeaderboard.faidaWinnerMilestones}×)`
                      : '0 Winners'}
                  </span>
                </div>
                <div className="text-xs sm:text-sm font-extrabold text-white">
                  Each {formatCurrency(targets.faidaTarget, currencySymbol)} Faida
                  {targets.faidaPrize > 0 && (
                    <span className="text-emerald-400">
                      {' '}
                      → +{formatCurrency(targets.faidaPrize, currencySymbol)}
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  #1 leader wins for every target milestone reached
                </div>
              </div>
            )}

            {targets.unitTarget > 0 && (
              <div
                onClick={() => setRankMode('order_king')}
                className={`cursor-pointer rounded-xl p-3 border transition ${
                  rankMode === 'order_king'
                    ? 'bg-emerald-500/10 border-emerald-400/50'
                    : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                    <Target className="w-3 h-3 text-emerald-400" />
                    ALIYEUZA VITU VINGI
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-mono font-bold text-slate-200">
                    {assistantLeaderboard.unitWinnersCount === 1
                      ? `#1 Won (${assistantLeaderboard.unitWinnerMilestones}×)`
                      : '0 Winners'}
                  </span>
                </div>
                <div className="text-xs sm:text-sm font-extrabold text-white">
                  Each {targets.unitTarget.toLocaleString()}{' '}
                  {targets.unitTarget === 1 ? 'Unit' : 'Units'}
                  {targets.unitPrize > 0 && (
                    <span className="text-emerald-400">
                      {' '}
                      → +{formatCurrency(targets.unitPrize, currencySymbol)}
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  #1 leader wins for every target milestone reached
                </div>
              </div>
            )}
          </div>
        </div>
      )}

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
              BINGWA WA FAIDA #1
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
                {targets.faidaTarget > 0
                  ? ` · ${assistantLeaderboard.topMauzo.faidaProgress.pct}% target`
                  : ''}
              </div>
              {assistantLeaderboard.topMauzo.faidaProgress.won && (
                <div className="inline-flex items-center gap-1 mt-1.5 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[9px] font-bold uppercase">
                  <Gift className="w-2.5 h-2.5" />
                  <span>
                    {assistantLeaderboard.topMauzo.faidaProgress.earnedPrize > 0
                      ? `Won ${formatCurrency(
                          assistantLeaderboard.topMauzo.faidaProgress.earnedPrize,
                          currencySymbol
                        )}${
                          assistantLeaderboard.topMauzo.faidaProgress.milestonesHit > 1
                            ? ` (${assistantLeaderboard.topMauzo.faidaProgress.milestonesHit}×)`
                            : ''
                        }`
                      : `${assistantLeaderboard.topMauzo.faidaProgress.milestonesHit}× Target Hit`}
                  </span>
                </div>
              )}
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
              ALIYEUZA VITU VINGI #1
            </span>
            <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          </div>
          {assistantLeaderboard.topOrderKing ? (
            <>
              <div className="text-xs sm:text-sm font-extrabold text-white truncate">
                1. {assistantLeaderboard.topOrderKing.assistantName}
              </div>
              <div className="text-[11px] font-mono font-bold text-emerald-400 mt-0.5 truncate">
                {assistantLeaderboard.topOrderKing.itemsSold.toLocaleString()}{' '}
                {assistantLeaderboard.topOrderKing.itemsSold === 1 ? 'unit' : 'units'}
              </div>
              <div className="text-[10px] text-slate-400 truncate">
                {assistantLeaderboard.topOrderKing.orders.toLocaleString()}{' '}
                {assistantLeaderboard.topOrderKing.orders === 1 ? 'order' : 'orders'}
                {targets.unitTarget > 0
                  ? ` · ${assistantLeaderboard.topOrderKing.unitProgress.pct}% target`
                  : ''}
              </div>
              {assistantLeaderboard.topOrderKing.unitProgress.won && (
                <div className="inline-flex items-center gap-1 mt-1.5 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[9px] font-bold uppercase">
                  <Gift className="w-2.5 h-2.5" />
                  <span>
                    {assistantLeaderboard.topOrderKing.unitProgress.earnedPrize > 0
                      ? `Won ${formatCurrency(
                          assistantLeaderboard.topOrderKing.unitProgress.earnedPrize,
                          currencySymbol
                        )}${
                          assistantLeaderboard.topOrderKing.unitProgress.milestonesHit > 1
                            ? ` (${assistantLeaderboard.topOrderKing.unitProgress.milestonesHit}×)`
                            : ''
                        }`
                      : `${assistantLeaderboard.topOrderKing.unitProgress.milestonesHit}× Target Hit`}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="text-[11px] text-slate-500 mt-1">No units sold yet</div>
          )}
        </button>
      </div>

      {/* Ranking Mode Tabs: BINGWA WA FAIDA | ALIYEUZA VITU VINGI */}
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
          <span>BINGWA WA FAIDA</span>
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
          <span>ALIYEUZA VITU VINGI</span>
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
            No assistant orders recorded today ({todayYMD})
          </div>
          <p className="text-xs text-slate-500 max-w-xs mx-auto">
            Live daily rankings update as soon as assistant sales are recorded today. Visit Prize Winners to view past winners.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleRanked.map(item => {
            const isFirst = item.rank === 1;
            const isSecond = item.rank === 2;
            const isThird = item.rank === 3;

            const activeProgress =
              rankMode === 'mauzo' ? item.faidaProgress : item.unitProgress;
            const activePrize =
              rankMode === 'mauzo' ? targets.faidaPrize : targets.unitPrize;
            // Only #1 in each category wins the prize
            const wonAsLeader = isFirst && activeProgress.won;
            const earnedPrize = wonAsLeader ? activeProgress.earnedPrize : 0;

            const unitPctOfLeader =
              topUnits > 0
                ? Math.max(4, Math.min(100, Math.round((item.itemsSold / topUnits) * 100)))
                : 100;

            const showProgressBar =
              activeProgress.hasTarget || rankMode === 'order_king';
            const barWidth = activeProgress.hasTarget
              ? activeProgress.barWidth
              : isFirst
                ? 100
                : unitPctOfLeader;
            const barPctLabel = activeProgress.hasTarget
              ? activeProgress.pct
              : isFirst
                ? 100
                : unitPctOfLeader;

            const progressSummaryText = (() => {
              if (!activeProgress.hasTarget) {
                return rankMode === 'order_king' && !isFirst
                  ? `${unitPctOfLeader}% of #1`
                  : '100% Leader';
              }
              if (wonAsLeader) {
                const nextMilestone = activeProgress.milestonesHit + 1;
                if (rankMode === 'mauzo') {
                  return `${activeProgress.milestonesHit}× won (${
                    earnedPrize > 0
                      ? formatCurrency(earnedPrize, currencySymbol)
                      : '100%'
                  }) · ${activeProgress.cyclePct}% toward ${nextMilestone}×`;
                }
                return `${activeProgress.milestonesHit}× won (${
                  earnedPrize > 0
                    ? formatCurrency(earnedPrize, currencySymbol)
                    : '100%'
                }) · ${activeProgress.remainingToNext.toLocaleString()} left for ${nextMilestone}×`;
              }
              if (activeProgress.won && !isFirst) {
                return rankMode === 'mauzo'
                  ? `${activeProgress.milestonesHit}× target pace · Reach #1 to win prize`
                  : `${item.itemsSold.toLocaleString()} units (${activeProgress.milestonesHit}× pace) · Reach #1 to win`;
              }
              if (rankMode === 'mauzo') {
                return activePrize > 0
                  ? `${isFirst ? 'Progress to win' : 'Reach #1 & target to win'} ${formatCurrency(activePrize, currencySymbol)} (${formatCurrency(targets.faidaTarget, currencySymbol)} goal)`
                  : `Progress toward ${formatCurrency(targets.faidaTarget, currencySymbol)} Faida goal`;
              }
              return activePrize > 0
                ? `${item.itemsSold.toLocaleString()} / ${targets.unitTarget.toLocaleString()} units · ${activeProgress.remaining.toLocaleString()} left (${isFirst ? 'to win' : 'need #1 to win'} ${formatCurrency(activePrize, currencySymbol)})`
                : `${item.itemsSold.toLocaleString()} / ${targets.unitTarget.toLocaleString()} units · ${activeProgress.remaining.toLocaleString()} left`;
            })();

            if (isFirst) {
              return (
                <div
                  key={item.key}
                  className={`relative overflow-hidden rounded-2xl bg-gradient-to-br ${
                    wonAsLeader
                      ? 'from-emerald-500/20 via-amber-950/20 to-slate-900 border-emerald-400/60'
                      : 'from-amber-500/20 via-amber-950/20 to-slate-900 border-amber-400/60'
                  } border p-4 shadow-xl shadow-amber-950/30 space-y-3`}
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
                        <div className="flex items-center gap-1.5 flex-wrap mb-1">
                          <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-400/20 border border-amber-400/40 text-amber-200 text-[10px] font-bold uppercase tracking-wider">
                            <span>
                              {rankMode === 'mauzo'
                                ? 'Top BINGWA WA FAIDA Leader'
                                : 'ALIYEUZA VITU VINGI Leader'}
                            </span>
                          </div>
                          {wonAsLeader && (
                            <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/25 border border-emerald-400/50 text-emerald-200 text-[10px] font-extrabold uppercase tracking-wider">
                              <CheckCircle2 className="w-3 h-3 text-emerald-300" />
                              <span>
                                {earnedPrize > 0
                                  ? `Prize Won · ${formatCurrency(earnedPrize, currencySymbol)}${
                                      activeProgress.milestonesHit > 1
                                        ? ` (${activeProgress.milestonesHit}×)`
                                        : ''
                                    }`
                                  : `${activeProgress.milestonesHit}× Target Won`}
                              </span>
                            </div>
                          )}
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
                        {rankMode === 'mauzo' ? 'Orders' : 'Units Sold'}
                      </div>
                      <div className="text-base sm:text-lg font-black font-mono tabular-nums text-amber-300">
                        {rankMode === 'mauzo'
                          ? `${item.orders.toLocaleString()} ${item.orders === 1 ? 'order' : 'orders'}`
                          : `${item.itemsSold.toLocaleString()} ${item.itemsSold === 1 ? 'unit' : 'units'}`}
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

                  {/* Progress Toward Winning Target */}
                  {showProgressBar && (
                    <div className="relative space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span
                          className={
                            wonAsLeader
                              ? 'text-emerald-300 font-semibold'
                              : 'text-amber-100/80'
                          }
                        >
                          {progressSummaryText}
                        </span>
                        <span
                          className={`font-mono font-extrabold shrink-0 ${
                            wonAsLeader ? 'text-emerald-300' : 'text-amber-300'
                          }`}
                        >
                          {barPctLabel}%
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-950/80 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            wonAsLeader
                              ? 'bg-gradient-to-r from-emerald-400 via-teal-300 to-amber-400'
                              : rankMode === 'mauzo'
                                ? 'bg-gradient-to-r from-blue-500 via-cyan-400 to-amber-400'
                                : 'bg-gradient-to-r from-emerald-500 via-teal-400 to-amber-400'
                          }`}
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            }

            // Ranks #2, #3, #4+ (never win prize directly — must overtake #1)
            const badgeStyle = isSecond
              ? 'bg-gradient-to-br from-slate-200 to-slate-400 text-slate-950 ring-1 ring-slate-200/60'
              : isThird
                ? 'bg-gradient-to-br from-amber-600 to-orange-800 text-amber-50 ring-1 ring-amber-500/50'
                : 'bg-slate-800 text-slate-300 border border-slate-700';

            const cardBorder = isSecond
              ? 'border-slate-500/40 bg-slate-900'
              : isThird
                ? 'border-amber-700/40 bg-slate-900'
                : 'border-slate-800 bg-slate-900';

            return (
              <div
                key={item.key}
                className={`rounded-2xl border ${cardBorder} p-3.5 space-y-2.5 shadow-sm`}
              >
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl font-extrabold text-xs font-mono flex items-center justify-center shrink-0 ${badgeStyle}`}
                    >
                      #{item.rank}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <div className="text-sm font-bold text-white truncate">
                          {item.rank}. {item.assistantName}
                        </div>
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
                      {rankMode === 'mauzo'
                        ? `${item.orders.toLocaleString()} ${item.orders === 1 ? 'order' : 'orders'}`
                        : `${item.itemsSold.toLocaleString()} ${item.itemsSold === 1 ? 'unit' : 'units'}`}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      {rankMode === 'mauzo'
                        ? `${item.itemsSold.toLocaleString()} units`
                        : `${item.orders.toLocaleString()} ${item.orders === 1 ? 'order' : 'orders'}`}
                    </div>
                  </div>
                </div>

                {/* Orders & Units Details */}
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span className="truncate">
                    {activeProgress.hasTarget
                      ? progressSummaryText
                      : `${item.orders.toLocaleString()} ${item.orders === 1 ? 'order' : 'orders'} · ${item.itemsSold.toLocaleString()} units sold`}
                  </span>
                  {showProgressBar && (
                    <span className="font-mono text-[10px] font-bold shrink-0 text-slate-300">
                      {activeProgress.hasTarget
                        ? `${barPctLabel}% target`
                        : `${barPctLabel}% of #1`}
                    </span>
                  )}
                </div>

                {showProgressBar && (
                  <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        rankMode === 'mauzo'
                          ? 'bg-gradient-to-r from-blue-500 to-cyan-400'
                          : 'bg-gradient-to-r from-emerald-500 to-teal-400'
                      }`}
                      style={{ width: `${barWidth}%` }}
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
