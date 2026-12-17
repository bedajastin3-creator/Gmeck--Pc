import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Calendar,
  Crown,
  Gift,
  Search,
  Sparkles,
  Star,
  Target,
  Trophy,
  Users,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { getLocalYMD, getSaleEffectiveDateYMD, isSaleInDateRange } from '../../utils/saleDate';
import {
  getAdminManagedShops,
  hasAdminAccess,
  isPlatformAdmin,
  isShopAdmin,
} from '../../utils/permissions';
import { formatCurrency } from '../../utils/formatters';
import {
  computeMilestonePrize,
  getAssistantPrizeRuleForDay,
  getAssistantTargets,
  hasAnyConfiguredPrize,
} from '../../utils/assistantChallenge';
import { CustomDateRangeCalendar } from './CustomDateRangeCalendar';

type WinnerPeriod = 'today' | 'week' | 'month' | 'custom';

function computeWinnerRange(period: WinnerPeriod, customFrom: string, customTo: string) {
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

interface AssistantWinnerRow {
  key: string;
  assistantName: string;
  sellersLabel: string;
  shopsLabel: string;
  faidaWins: number;
  faidaMoneyWon: number;
  unitWins: number;
  unitMoneyWon: number;
  totalWins: number;
  totalMoneyWon: number;
  winningDates: string[];
  ordersInWins: number;
  rank: number;
}

interface SellerWinnerTotalRow {
  sellerKey: string;
  sellerName: string;
  shopsLabel: string;
  faidaWins: number;
  faidaMoneyWon: number;
  unitWins: number;
  unitMoneyWon: number;
  totalWins: number;
  totalMoneyWon: number;
  assistants: Array<{
    key: string;
    assistantName: string;
    totalMoneyWon: number;
    faidaWins: number;
    unitWins: number;
  }>;
  rank: number;
}

export const PrizeWinnersPage: React.FC = () => {
  const {
    currentUser,
    dbState,
    availableShops,
    currentShop,
    refreshSettingsFromCloud,
  } = useApp();

  const [period, setPeriod] = useState<WinnerPeriod>('today');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [calendarTrigger, setCalendarTrigger] = useState(0);
  const [shopFilter, setShopFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    void refreshSettingsFromCloud();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const settings = dbState.settings;
  const currencySymbol = settings?.currencySymbol || 'TSh';
  const targets = useMemo(() => getAssistantTargets(settings), [settings]);
  const hasAnyPrize = useMemo(() => hasAnyConfiguredPrize(settings), [settings]);
  const todayYMD = getLocalYMD(new Date());

  const platformAdmin = isPlatformAdmin(currentUser);
  const shopAdmin = isShopAdmin(currentUser);
  const isAdminUser = hasAdminAccess(currentUser);

  const accessibleShops = useMemo(() => {
    const allShops = dbState.shops || [];
    if (!currentUser) return [];
    if (platformAdmin) return allShops;
    if (shopAdmin) return getAdminManagedShops(currentUser, allShops);
    if (availableShops && availableShops.length > 0) return availableShops;
    const assigned = currentUser.assignedShopIds || [];
    if (assigned.length > 0) {
      return allShops.filter(s => assigned.includes(s.id));
    }
    return currentShop ? [currentShop] : [];
  }, [dbState.shops, currentUser, platformAdmin, shopAdmin, availableShops, currentShop]);

  const effectiveShopFilter = useMemo(() => {
    if (accessibleShops.length === 1) return accessibleShops[0].id;
    if (shopFilter !== 'ALL' && !accessibleShops.some(s => s.id === shopFilter)) {
      return 'ALL';
    }
    return shopFilter;
  }, [accessibleShops, shopFilter]);

  const dateRange = useMemo(
    () => computeWinnerRange(period, customStart, customEnd),
    [period, customStart, customEnd]
  );

  const selectedShopName = useMemo(() => {
    if (effectiveShopFilter === 'ALL') {
      if (accessibleShops.length === 1) return accessibleShops[0].name;
      if (platformAdmin) return 'All Shops';
      if (shopAdmin) return 'All Managed Shops';
      return 'All Assigned Shops';
    }
    return accessibleShops.find(s => s.id === effectiveShopFilter)?.name || currentShop?.name || 'Shop';
  }, [effectiveShopFilter, accessibleShops, platformAdmin, shopAdmin, currentShop]);

  const winnersData = useMemo(() => {
    const allowedShopIds = new Set(accessibleShops.map(s => s.id));
    const sales = (dbState.sales || []).filter(sale => {
      if (!sale || sale.status === 'VOIDED') return false;
      if (!(sale.assistantName || '').trim()) return false;

      if (effectiveShopFilter !== 'ALL') {
        if (sale.shopId !== effectiveShopFilter) return false;
      } else if (!platformAdmin && allowedShopIds.size > 0 && sale.shopId && !allowedShopIds.has(sale.shopId)) {
        return false;
      }

      return isSaleInDateRange(sale, dateRange.from, dateRange.to);
    });

    // Aggregate per (dayYMD, assistantKey) so multi-day filters (Week/Month/Custom)
    // accumulate every day an assistant achieved a target.
    const byAssistantDay = new Map<
      string,
      {
        day: string;
        assistantKey: string;
        assistantName: string;
        orders: number;
        units: number;
        // Internal only — never rendered
        _profit: number;
        _sales: number;
        shops: Set<string>;
        sellerContrib: Map<string, { sellerKey: string; sellerName: string; sales: number; orders: number }>;
      }
    >();

    for (const sale of sales) {
      const rawAssistant = (sale.assistantName || '').trim();
      const day = getSaleEffectiveDateYMD(sale);
      if (!rawAssistant || !day) continue;

      const assistantKey = rawAssistant.toLowerCase();
      const mapKey = `${day}::${assistantKey}`;

      if (!byAssistantDay.has(mapKey)) {
        byAssistantDay.set(mapKey, {
          day,
          assistantKey,
          assistantName: rawAssistant,
          orders: 0,
          units: 0,
          _profit: 0,
          _sales: 0,
          shops: new Set<string>(),
          sellerContrib: new Map(),
        });
      }

      const rec = byAssistantDay.get(mapKey)!;
      const saleUnits = (sale.items || []).reduce(
        (sum, it) => sum + Number(it.quantity || 0),
        0
      );
      const saleTotal = Number(sale.total || 0);
      const saleProfit = Number(sale.grossProfit || 0);

      rec.orders += 1;
      rec.units += saleUnits;
      rec._profit += saleProfit;
      rec._sales += saleTotal;
      if (sale.shopName) rec.shops.add(sale.shopName);

      const sellerKey = sale.sellerId || sale.sellerName || 'seller';
      const sellerName = sale.sellerName || 'Seller';
      if (!rec.sellerContrib.has(sellerKey)) {
        rec.sellerContrib.set(sellerKey, {
          sellerKey,
          sellerName,
          sales: 0,
          orders: 0,
        });
      }
      const sc = rec.sellerContrib.get(sellerKey)!;
      sc.sales += saleTotal;
      sc.orders += 1;
    }

    const assistantTotals = new Map<
      string,
      {
        key: string;
        assistantName: string;
        sellers: Set<string>;
        shops: Set<string>;
        faidaWins: number;
        faidaMoneyWon: number;
        unitWins: number;
        unitMoneyWon: number;
        winningDates: Set<string>;
        ordersInWins: number;
      }
    >();

    const sellerTotals = new Map<
      string,
      {
        sellerKey: string;
        sellerName: string;
        shops: Set<string>;
        faidaWins: number;
        faidaMoneyWon: number;
        unitWins: number;
        unitMoneyWon: number;
        assistants: Map<
          string,
          {
            key: string;
            assistantName: string;
            totalMoneyWon: number;
            faidaWins: number;
            unitWins: number;
          }
        >;
      }
    >();

    type DayRec = {
      day: string;
      assistantKey: string;
      assistantName: string;
      orders: number;
      units: number;
      _profit: number;
      _sales: number;
      shops: Set<string>;
      sellerContrib: Map<string, { sellerKey: string; sellerName: string; sales: number; orders: number }>;
    };

    const byDay = new Map<string, DayRec[]>();
    for (const dayRec of byAssistantDay.values()) {
      const list = byDay.get(dayRec.day) || [];
      list.push(dayRec);
      byDay.set(dayRec.day, list);
    }

    for (const [day, dayRecs] of byDay.entries()) {
      const dayRule = getAssistantPrizeRuleForDay(day, settings, todayYMD);

      const dayAwards = new Map<
        string,
        {
          dayRec: DayRec;
          faidaMilestones: number;
          faidaEarned: number;
          unitMilestones: number;
          unitEarned: number;
        }
      >();

      // 1. Only #1 in BINGWA WA FAIDA wins on this day (multiplied per milestone reached)
      if (dayRule.faidaTarget > 0 && dayRule.faidaPrize > 0) {
        const topFaida = [...dayRecs]
          .filter(r => r.orders > 0)
          .sort(
            (a, b) =>
              b._profit - a._profit ||
              b._sales - a._sales ||
              b.orders - a.orders ||
              a.assistantName.localeCompare(b.assistantName)
          )[0];

        if (topFaida) {
          const { milestonesHit, earnedPrize } = computeMilestonePrize(
            topFaida._profit,
            dayRule.faidaTarget,
            dayRule.faidaPrize
          );
          if (milestonesHit > 0 && earnedPrize > 0) {
            dayAwards.set(topFaida.assistantKey, {
              dayRec: topFaida,
              faidaMilestones: milestonesHit,
              faidaEarned: earnedPrize,
              unitMilestones: 0,
              unitEarned: 0,
            });
          }
        }
      }

      // 2. Only #1 in ALIYEUZA VITU VINGI wins on this day (multiplied per milestone reached)
      if (dayRule.unitTarget > 0 && dayRule.unitPrize > 0) {
        const topUnits = [...dayRecs]
          .filter(r => r.units > 0)
          .sort(
            (a, b) =>
              b.units - a.units ||
              b.orders - a.orders ||
              b._sales - a._sales ||
              b._profit - a._profit ||
              a.assistantName.localeCompare(b.assistantName)
          )[0];

        if (topUnits) {
          const { milestonesHit, earnedPrize } = computeMilestonePrize(
            topUnits.units,
            dayRule.unitTarget,
            dayRule.unitPrize
          );
          if (milestonesHit > 0 && earnedPrize > 0) {
            const existing = dayAwards.get(topUnits.assistantKey);
            if (existing) {
              existing.unitMilestones = milestonesHit;
              existing.unitEarned = earnedPrize;
            } else {
              dayAwards.set(topUnits.assistantKey, {
                dayRec: topUnits,
                faidaMilestones: 0,
                faidaEarned: 0,
                unitMilestones: milestonesHit,
                unitEarned: earnedPrize,
              });
            }
          }
        }
      }

      for (const award of dayAwards.values()) {
        const { dayRec, faidaMilestones, faidaEarned, unitMilestones, unitEarned } = award;
        const dayEarned = Number((faidaEarned + unitEarned).toFixed(2));

        // Primary seller for this assistant on this day (highest sales -> highest orders)
        const primarySeller =
          Array.from(dayRec.sellerContrib.values()).sort(
            (a, b) =>
              b.sales - a.sales || b.orders - a.orders || a.sellerName.localeCompare(b.sellerName)
          )[0] || { sellerKey: 'seller', sellerName: 'Seller', sales: 0, orders: 0 };

        // Accumulate Assistant Totals
        if (!assistantTotals.has(dayRec.assistantKey)) {
          assistantTotals.set(dayRec.assistantKey, {
            key: dayRec.assistantKey,
            assistantName: dayRec.assistantName,
            sellers: new Set<string>(),
            shops: new Set<string>(),
            faidaWins: 0,
            faidaMoneyWon: 0,
            unitWins: 0,
            unitMoneyWon: 0,
            winningDates: new Set<string>(),
            ordersInWins: 0,
          });
        }
        const asstAcc = assistantTotals.get(dayRec.assistantKey)!;
        asstAcc.faidaWins += faidaMilestones;
        asstAcc.faidaMoneyWon += faidaEarned;
        asstAcc.unitWins += unitMilestones;
        asstAcc.unitMoneyWon += unitEarned;
        asstAcc.winningDates.add(dayRec.day);
        asstAcc.ordersInWins += dayRec.orders;
        dayRec.sellerContrib.forEach(s => asstAcc.sellers.add(s.sellerName));
        dayRec.shops.forEach(sh => asstAcc.shops.add(sh));

        // Accumulate Seller Totals
        if (!sellerTotals.has(primarySeller.sellerKey)) {
          sellerTotals.set(primarySeller.sellerKey, {
            sellerKey: primarySeller.sellerKey,
            sellerName: primarySeller.sellerName,
            shops: new Set<string>(),
            faidaWins: 0,
            faidaMoneyWon: 0,
            unitWins: 0,
            unitMoneyWon: 0,
            assistants: new Map(),
          });
        }
        const sellerAcc = sellerTotals.get(primarySeller.sellerKey)!;
        sellerAcc.faidaWins += faidaMilestones;
        sellerAcc.faidaMoneyWon += faidaEarned;
        sellerAcc.unitWins += unitMilestones;
        sellerAcc.unitMoneyWon += unitEarned;
        dayRec.shops.forEach(sh => sellerAcc.shops.add(sh));

        if (!sellerAcc.assistants.has(dayRec.assistantKey)) {
          sellerAcc.assistants.set(dayRec.assistantKey, {
            key: dayRec.assistantKey,
            assistantName: dayRec.assistantName,
            totalMoneyWon: 0,
            faidaWins: 0,
            unitWins: 0,
          });
        }
        const sa = sellerAcc.assistants.get(dayRec.assistantKey)!;
        sa.totalMoneyWon += dayEarned;
        sa.faidaWins += faidaMilestones;
        sa.unitWins += unitMilestones;
      }
    }

    const rankedAssistants: AssistantWinnerRow[] = Array.from(assistantTotals.values())
      .map(a => {
        const totalWins = a.faidaWins + a.unitWins;
        const totalMoneyWon = Number((a.faidaMoneyWon + a.unitMoneyWon).toFixed(2));
        return {
          key: a.key,
          assistantName: a.assistantName,
          sellersLabel: Array.from(a.sellers).join(', ') || 'Seller',
          shopsLabel: Array.from(a.shops).join(', '),
          faidaWins: a.faidaWins,
          faidaMoneyWon: Number(a.faidaMoneyWon.toFixed(2)),
          unitWins: a.unitWins,
          unitMoneyWon: Number(a.unitMoneyWon.toFixed(2)),
          totalWins,
          totalMoneyWon,
          winningDates: Array.from(a.winningDates).sort().reverse(),
          ordersInWins: a.ordersInWins,
          rank: 0,
        };
      })
      .sort(
        (a, b) =>
          b.totalMoneyWon - a.totalMoneyWon ||
          b.totalWins - a.totalWins ||
          b.winningDates.length - a.winningDates.length ||
          a.assistantName.localeCompare(b.assistantName)
      )
      .map((row, idx) => ({ ...row, rank: idx + 1 }));

    const rankedSellers: SellerWinnerTotalRow[] = Array.from(sellerTotals.values())
      .map(s => {
        const totalWins = s.faidaWins + s.unitWins;
        const totalMoneyWon = Number((s.faidaMoneyWon + s.unitMoneyWon).toFixed(2));
        const assistantsList = Array.from(s.assistants.values()).sort(
          (a, b) =>
            b.totalMoneyWon - a.totalMoneyWon ||
            b.faidaWins + b.unitWins - (a.faidaWins + a.unitWins) ||
            a.assistantName.localeCompare(b.assistantName)
        );
        return {
          sellerKey: s.sellerKey,
          sellerName: s.sellerName,
          shopsLabel: Array.from(s.shops).join(', '),
          faidaWins: s.faidaWins,
          faidaMoneyWon: Number(s.faidaMoneyWon.toFixed(2)),
          unitWins: s.unitWins,
          unitMoneyWon: Number(s.unitMoneyWon.toFixed(2)),
          totalWins,
          totalMoneyWon,
          assistants: assistantsList,
          rank: 0,
        };
      })
      .sort(
        (a, b) =>
          b.totalMoneyWon - a.totalMoneyWon ||
          b.totalWins - a.totalWins ||
          a.sellerName.localeCompare(b.sellerName)
      )
      .map((row, idx) => ({ ...row, rank: idx + 1 }));

    const totalPayout = Number(
      rankedAssistants.reduce((sum, r) => sum + r.totalMoneyWon, 0).toFixed(2)
    );
    const totalWinsCount = rankedAssistants.reduce((sum, r) => sum + r.totalWins, 0);

    return {
      rankedAssistants,
      rankedSellers,
      topWinner: rankedAssistants[0] || null,
      totalPayout,
      totalWinsCount,
    };
  }, [
    dbState.sales,
    accessibleShops,
    effectiveShopFilter,
    platformAdmin,
    dateRange.from,
    dateRange.to,
    settings,
    todayYMD,
  ]);

  const q = searchQuery.trim().toLowerCase();
  const visibleAssistants = q
    ? winnersData.rankedAssistants.filter(
        a =>
          a.assistantName.toLowerCase().includes(q) ||
          a.sellersLabel.toLowerCase().includes(q) ||
          a.shopsLabel.toLowerCase().includes(q)
      )
    : winnersData.rankedAssistants;

  const visibleSellers = q
    ? winnersData.rankedSellers.filter(
        s =>
          s.sellerName.toLowerCase().includes(q) ||
          s.shopsLabel.toLowerCase().includes(q) ||
          s.assistants.some(a => a.assistantName.toLowerCase().includes(q))
      )
    : winnersData.rankedSellers;

  const topMoney = winnersData.topWinner?.totalMoneyWon || 0;

  if (!currentUser) return null;

  return (
    <div
      id="prize-winners-view"
      className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 bg-slate-950 text-slate-100 pb-10"
    >
      {/* Page Header & Filters */}
      <div className="space-y-3 pb-4 border-b border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-amber-400/20 to-emerald-500/15 border border-amber-400/40 flex items-center justify-center shrink-0 shadow-lg shadow-amber-950/30">
              <Trophy className="w-5 h-5 text-amber-300" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-extrabold text-white tracking-tight truncate">
                Target &amp; Prize Winners
              </h2>
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                {selectedShopName} ·{' '}
                {dateRange.from && dateRange.to
                  ? dateRange.from === dateRange.to
                    ? dateRange.from
                    : `${dateRange.from} → ${dateRange.to}`
                  : dateRange.from || dateRange.to || 'All Dates'}
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[11px] font-bold font-mono shrink-0">
            <Gift className="w-3.5 h-3.5" />
            <span>
              {winnersData.rankedAssistants.length}{' '}
              {winnersData.rankedAssistants.length === 1 ? 'Winner' : 'Winners'}
            </span>
          </span>
        </div>

        {/* Filter Controls: Shop + Day | Week | Month | Custom */}
        <div
          className={`grid grid-cols-1 ${accessibleShops.length > 1 ? 'md:grid-cols-2' : ''} gap-2.5`}
        >
          {accessibleShops.length > 1 && (
            <select
              value={effectiveShopFilter}
              onChange={e => setShopFilter(e.target.value)}
              className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-amber-500"
            >
              <option value="ALL">
                🏪{' '}
                {platformAdmin
                  ? 'All Shops Combined'
                  : shopAdmin
                    ? 'All Managed Shops'
                    : 'All Assigned Shops'}
              </option>
              {accessibleShops.map(s => (
                <option key={s.id} value={s.id}>
                  🏪 {s.name}
                </option>
              ))}
            </select>
          )}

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
                  setPeriod(p.id);
                  if (p.id === 'custom') {
                    setCalendarTrigger(c => c + 1);
                  }
                }}
                className={`py-2 rounded-lg transition ${
                  period === p.id
                    ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {period === 'custom' && (
          <CustomDateRangeCalendar
            startDate={customStart}
            endDate={customEnd}
            onChangeStartDate={setCustomStart}
            onChangeEndDate={setCustomEnd}
            openTrigger={calendarTrigger}
            accent="amber"
          />
        )}
      </div>

      {/* Active Target & Prize Rules Strip */}
      {((targets.faidaTarget > 0 && targets.faidaPrize > 0) ||
        (targets.unitTarget > 0 && targets.unitPrize > 0)) && (
        <div
          className={`grid grid-cols-1 ${
            targets.faidaTarget > 0 &&
            targets.faidaPrize > 0 &&
            targets.unitTarget > 0 &&
            targets.unitPrize > 0
              ? 'sm:grid-cols-2'
              : ''
          } gap-2.5`}
        >
          {targets.faidaTarget > 0 && targets.faidaPrize > 0 && (
            <div className="rounded-xl bg-slate-900 border border-amber-500/30 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Trophy className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="text-xs font-bold text-amber-200 truncate">
                    BINGWA WA FAIDA (#1 Only)
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 truncate mt-0.5">
                  #1 wins per milestone hit
                </div>
              </div>
              <span className="text-xs font-mono font-bold text-white shrink-0">
                Each {formatCurrency(targets.faidaTarget, currencySymbol)} →{' '}
                <span className="text-emerald-400">
                  +{formatCurrency(targets.faidaPrize, currencySymbol)}
                </span>
              </span>
            </div>
          )}

          {targets.unitTarget > 0 && targets.unitPrize > 0 && (
            <div className="rounded-xl bg-slate-900 border border-emerald-500/30 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Target className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-xs font-bold text-emerald-200 truncate">
                    ALIYEUZA VITU VINGI (#1 Only)
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 truncate mt-0.5">
                  #1 wins per milestone hit
                </div>
              </div>
              <span className="text-xs font-mono font-bold text-white shrink-0">
                Each {targets.unitTarget.toLocaleString()} Units →{' '}
                <span className="text-emerald-400">
                  +{formatCurrency(targets.unitPrize, currencySymbol)}
                </span>
              </span>
            </div>
          )}
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="rounded-2xl bg-slate-900 border border-emerald-500/30 p-3.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
            Total Prizes Won
          </div>
          <div className="text-sm sm:text-lg font-black font-mono tabular-nums text-emerald-400 mt-1 truncate">
            {formatCurrency(winnersData.totalPayout, currencySymbol)}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            {winnersData.totalWinsCount} milestone {winnersData.totalWinsCount === 1 ? 'win' : 'wins'}
          </div>
        </div>

        <div className="rounded-2xl bg-slate-900 border border-amber-500/30 p-3.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
            Winning Assistants
          </div>
          <div className="text-sm sm:text-lg font-black font-mono tabular-nums text-white mt-1">
            {winnersData.rankedAssistants.length}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5 truncate">
            Ranked by money won
          </div>
        </div>

        <div className="rounded-2xl bg-slate-900 border border-blue-500/30 p-3.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-blue-300">
            Winning Sellers
          </div>
          <div className="text-sm sm:text-lg font-black font-mono tabular-nums text-white mt-1">
            {winnersData.rankedSellers.length}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5 truncate">
            With prize payouts
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
        <input
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Search winner assistant, seller, or shop..."
          className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
        />
      </div>

      {/* Empty States */}
      {!hasAnyPrize ? (
        <div className="rounded-2xl bg-slate-900 border border-slate-800 py-12 px-4 text-center space-y-2">
          <Gift className="w-10 h-10 text-amber-400/70 mx-auto" />
          <div className="text-sm font-bold text-slate-200">
            No Prizes Configured Yet
          </div>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            {isAdminUser
              ? 'Open Reports → Assistant Rankings (or Account Settings) to set Faida or Unit targets and prize amounts.'
              : 'Ask your administrator to set daily Faida and Unit prize rewards so winners appear here.'}
          </p>
        </div>
      ) : visibleAssistants.length === 0 ? (
        <div className="rounded-2xl bg-slate-900 border border-slate-800 py-12 px-4 text-center space-y-2">
          <Award className="w-10 h-10 text-slate-600 mx-auto" />
          <div className="text-sm font-bold text-slate-300">
            No Prize Winners Found in This Period
          </div>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            Only days when a prize reward was active count toward wins, and only #1 in each category wins per milestone reached. Try switching between Day, Week, Month, or Custom dates.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* 1. RANKED WINNERS LEADERBOARD (Arranged by Highest Money Won) */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Crown className="w-4 h-4 text-amber-400" />
                <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-white">
                  Prize Winners Ranking
                </h3>
              </div>
              <span className="text-[11px] text-slate-400">
                Sorted by highest money won
              </span>
            </div>

            {visibleAssistants.map(winner => {
              const isChampion = winner.rank === 1;
              const isSecond = winner.rank === 2;
              const isThird = winner.rank === 3;
              const pctOfTop =
                topMoney > 0
                  ? Math.max(6, Math.min(100, Math.round((winner.totalMoneyWon / topMoney) * 100)))
                  : 100;

              if (isChampion) {
                return (
                  <div
                    key={winner.key}
                    className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-amber-500/20 via-yellow-950/25 to-slate-900 border-2 border-amber-400/75 p-4 sm:p-5 shadow-2xl shadow-amber-950/40 space-y-4"
                  >
                    {/* Ambient Shining Stars & Glow Watermarks */}
                    <div className="pointer-events-none absolute -top-10 -right-10 w-40 h-40 rounded-full bg-amber-400/15 blur-2xl animate-pulse" />
                    <div className="pointer-events-none absolute -bottom-10 -left-10 w-36 h-36 rounded-full bg-emerald-400/10 blur-2xl animate-pulse" />

                    {/* Top-right constellation of shining stars */}
                    <div className="pointer-events-none absolute top-3 right-3 flex items-center gap-1.5">
                      <Star className="w-3.5 h-3.5 text-yellow-200 fill-yellow-300 animate-pulse" />
                      <Sparkles className="w-5 h-5 text-amber-300 animate-pulse delay-150" />
                      <Star className="w-4 h-4 text-amber-300 fill-amber-300 animate-pulse delay-300" />
                    </div>

                    <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex items-center gap-4 min-w-0">
                        {/* #1 Trophy Medallion with Shining Stars Orbit */}
                        <div className="relative flex items-center justify-center w-16 h-16 shrink-0">
                          <div className="absolute inset-0 rounded-full bg-amber-400/25 blur-md animate-pulse" />
                          <div className="absolute inset-1 rounded-full border border-amber-300/40 animate-ping opacity-30" />

                          {/* Surrounding Shining Stars */}
                          <Star className="w-3.5 h-3.5 text-yellow-200 fill-yellow-300 absolute -top-1 left-1 animate-pulse" />
                          <Star className="w-3 h-3 text-amber-300 fill-amber-300 absolute -top-0.5 right-0.5 animate-pulse delay-300" />
                          <Star className="w-3 h-3 text-yellow-300 fill-yellow-200 absolute -bottom-0.5 left-0 animate-pulse delay-500" />
                          <Sparkles className="w-3.5 h-3.5 text-amber-200 absolute -bottom-1 right-0 animate-pulse delay-700" />

                          <div className="relative w-12 h-12 rounded-2xl bg-gradient-to-br from-yellow-200 via-amber-400 to-amber-600 text-slate-950 font-black text-base font-mono flex flex-col items-center justify-center shadow-lg shadow-amber-500/40 ring-2 ring-yellow-200">
                            <Crown className="w-4 h-4 fill-slate-950/20 -mb-0.5" />
                            <span className="text-xs leading-none">#1</span>
                          </div>
                        </div>

                        <div className="min-w-0">
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/50 text-yellow-200 text-[10px] font-extrabold uppercase tracking-wider mb-1">
                            <Star className="w-3 h-3 fill-yellow-300 text-yellow-300 animate-pulse" />
                            <span>Grand Prize Winner</span>
                            <Star className="w-3 h-3 fill-yellow-300 text-yellow-300 animate-pulse delay-200" />
                          </div>
                          <div className="text-lg sm:text-xl font-black text-white leading-tight truncate">
                            1. {winner.assistantName}
                          </div>
                          <div className="text-xs text-amber-100/80 truncate mt-0.5">
                            Seller: {winner.sellersLabel}
                            {winner.shopsLabel ? ` · ${winner.shopsLabel}` : ''}
                          </div>
                        </div>
                      </div>

                      <div className="sm:text-right shrink-0 bg-slate-950/60 sm:bg-transparent rounded-2xl px-3.5 py-2.5 sm:p-0 border border-amber-400/30 sm:border-0">
                        <div className="text-[10px] uppercase tracking-wider text-amber-200/85 font-bold">
                          Total Money Won
                        </div>
                        <div className="text-xl sm:text-2xl font-black font-mono tabular-nums text-emerald-300 drop-shadow">
                          {formatCurrency(winner.totalMoneyWon, currencySymbol)}
                        </div>
                        <div className="text-[10px] text-amber-200/80 font-mono">
                          {winner.totalWins} {winner.totalWins === 1 ? 'prize win' : 'prize wins'} ·{' '}
                          {winner.winningDates.length}{' '}
                          {winner.winningDates.length === 1 ? 'day' : 'days'}
                        </div>
                      </div>
                    </div>

                    {/* Champion Breakdown Tiles */}
                    <div className="relative grid grid-cols-1 sm:grid-cols-3 gap-2 pt-3 border-t border-amber-400/25">
                      <div className="bg-slate-950/65 rounded-xl px-3 py-2 border border-amber-500/25">
                        <div className="text-[10px] text-amber-200/80 uppercase font-bold">
                          BINGWA WA FAIDA
                        </div>
                        <div className="text-xs sm:text-sm font-extrabold font-mono text-white mt-0.5">
                          {formatCurrency(winner.faidaMoneyWon, currencySymbol)}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {winner.faidaWins} {winner.faidaWins === 1 ? 'win' : 'wins'}
                        </div>
                      </div>

                      <div className="bg-slate-950/65 rounded-xl px-3 py-2 border border-emerald-500/25">
                        <div className="text-[10px] text-emerald-200/80 uppercase font-bold">
                          ALIYEUZA VITU VINGI
                        </div>
                        <div className="text-xs sm:text-sm font-extrabold font-mono text-white mt-0.5">
                          {formatCurrency(winner.unitMoneyWon, currencySymbol)}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {winner.unitWins} {winner.unitWins === 1 ? 'win' : 'wins'}
                        </div>
                      </div>

                      <div className="bg-slate-950/65 rounded-xl px-3 py-2 border border-slate-700/80">
                        <div className="text-[10px] text-slate-400 uppercase font-bold flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-amber-300" />
                          <span>Winning Dates</span>
                        </div>
                        <div className="text-[11px] font-mono font-semibold text-amber-200 mt-1 truncate">
                          {winner.winningDates.slice(0, 3).join(', ')}
                          {winner.winningDates.length > 3
                            ? ` +${winner.winningDates.length - 3} more`
                            : ''}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              }

              const badgeStyle = isSecond
                ? 'bg-gradient-to-br from-slate-200 to-slate-400 text-slate-950 ring-1 ring-slate-200/60'
                : isThird
                  ? 'bg-gradient-to-br from-amber-600 to-orange-800 text-amber-50 ring-1 ring-amber-500/50'
                  : 'bg-slate-800 text-slate-200 border border-slate-700';

              const cardBorder = isSecond
                ? 'border-slate-500/50'
                : isThird
                  ? 'border-amber-700/50'
                  : 'border-slate-800';

              return (
                <div
                  key={winner.key}
                  className={`rounded-2xl bg-slate-900 border ${cardBorder} p-3.5 sm:p-4 space-y-2.5 shadow-sm`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl font-extrabold text-xs font-mono flex items-center justify-center shrink-0 ${badgeStyle}`}
                      >
                        #{winner.rank}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm sm:text-base font-bold text-white truncate">
                          {winner.rank}. {winner.assistantName}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          Seller: {winner.sellersLabel}
                          {winner.shopsLabel ? ` · ${winner.shopsLabel}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-sm sm:text-base font-black font-mono tabular-nums text-emerald-400">
                        {formatCurrency(winner.totalMoneyWon, currencySymbol)}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono">
                        {winner.totalWins} {winner.totalWins === 1 ? 'win' : 'wins'} ·{' '}
                        {winner.winningDates.length}{' '}
                        {winner.winningDates.length === 1 ? 'day' : 'days'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                    <div className="flex flex-wrap items-center gap-2">
                      {winner.faidaWins > 0 && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200 font-mono text-[10px]">
                          Faida: {winner.faidaWins}× ({formatCurrency(winner.faidaMoneyWon, currencySymbol)})
                        </span>
                      )}
                      {winner.unitWins > 0 && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 font-mono text-[10px]">
                          Units: {winner.unitWins}× ({formatCurrency(winner.unitMoneyWon, currencySymbol)})
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-mono text-slate-400">
                      {winner.winningDates.slice(0, 2).join(', ')}
                      {winner.winningDates.length > 2 ? ` +${winner.winningDates.length - 2}` : ''}
                    </span>
                  </div>

                  <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-amber-400"
                      style={{ width: `${pctOfTop}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* 2. TOTAL PRIZE MONEY PER SELLER */}
          <div className="space-y-3 pt-2 border-t border-slate-800/80">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-400" />
                <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-white">
                  Total Prizes Won Per Seller
                </h3>
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                {visibleSellers.length} {visibleSellers.length === 1 ? 'Seller' : 'Sellers'}
              </span>
            </div>

            {visibleSellers.length === 0 ? (
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-6 text-center text-xs text-slate-500">
                No seller totals match your search.
              </div>
            ) : (
              <div className="space-y-2.5">
                {visibleSellers.map(seller => (
                  <div
                    key={seller.sellerKey}
                    className={`rounded-2xl border p-4 space-y-3 ${
                      seller.rank === 1
                        ? 'bg-gradient-to-br from-blue-950/30 via-slate-900 to-slate-900 border-blue-500/40 shadow-lg'
                        : 'bg-slate-900 border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-xl font-extrabold text-xs font-mono flex items-center justify-center shrink-0 ${
                            seller.rank === 1
                              ? 'bg-amber-400 text-slate-950'
                              : 'bg-slate-800 text-slate-300 border border-slate-700'
                          }`}
                        >
                          #{seller.rank}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-white truncate">
                            {seller.sellerName}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {seller.assistants.length}{' '}
                            {seller.assistants.length === 1 ? 'winning assistant' : 'winning assistants'}
                            {seller.shopsLabel ? ` · ${seller.shopsLabel}` : ''}
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                          Seller Total
                        </div>
                        <div className="text-sm sm:text-base font-black font-mono tabular-nums text-emerald-400">
                          {formatCurrency(seller.totalMoneyWon, currencySymbol)}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono">
                      <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">
                        Total Wins: {seller.totalWins}
                      </span>
                      {seller.faidaWins > 0 && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200">
                          Faida: {seller.faidaWins}× ({formatCurrency(seller.faidaMoneyWon, currencySymbol)})
                        </span>
                      )}
                      {seller.unitWins > 0 && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-200">
                          Units: {seller.unitWins}× ({formatCurrency(seller.unitMoneyWon, currencySymbol)})
                        </span>
                      )}
                    </div>

                    {/* Assistants under this Seller */}
                    <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-800/80">
                      {seller.assistants.map(asst => (
                        <span
                          key={asst.key}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-[11px]"
                        >
                          <span className="font-semibold text-white">{asst.assistantName}</span>
                          <span className="font-mono font-bold text-emerald-400">
                            {formatCurrency(asst.totalMoneyWon, currencySymbol)}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
