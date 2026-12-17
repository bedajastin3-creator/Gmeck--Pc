import { AssistantPrizeHistoryEntry } from '../types';
import { getLocalYMD } from './saleDate';

export interface AssistantTargetsConfig {
  faidaTarget: number;
  faidaPrize: number;
  unitTarget: number;
  unitPrize: number;
}

export interface TargetProgressResult {
  hasTarget: boolean;
  won: boolean;
  milestonesHit: number;
  earnedPrize: number;
  pct: number;
  cyclePct: number;
  barWidth: number;
  remaining: number;
  remainingToNext: number;
}

export function computeMilestonePrize(
  value: number,
  target: number,
  prizePerMilestone: number
): { milestonesHit: number; earnedPrize: number } {
  if (!(target > 0)) {
    return { milestonesHit: 0, earnedPrize: 0 };
  }
  const safeVal = Math.max(0, Number(value) || 0);
  // Protect against floating-point edge cases like 60 / 20 = 2.9999999999999996
  const ratio = Number((safeVal / target).toFixed(6));
  const milestonesHit = Math.floor(ratio);
  const safePrize = Math.max(0, Number(prizePerMilestone) || 0);
  const earnedPrize = safePrize > 0 ? Number((milestonesHit * safePrize).toFixed(2)) : 0;
  return { milestonesHit, earnedPrize };
}

export function computeTargetProgress(
  value: number,
  target: number,
  prizePerMilestone: number = 0
): TargetProgressResult {
  if (!(target > 0)) {
    return {
      hasTarget: false,
      won: false,
      milestonesHit: 0,
      earnedPrize: 0,
      pct: 0,
      cyclePct: 0,
      barWidth: 0,
      remaining: 0,
      remainingToNext: 0,
    };
  }
  const safeVal = Math.max(0, Number(value) || 0);
  const { milestonesHit, earnedPrize } = computeMilestonePrize(safeVal, target, prizePerMilestone);
  const won = milestonesHit >= 1;
  const rawPct = Math.floor(Number(((safeVal / target) * 100).toFixed(6)));
  const pct = won ? rawPct : Math.min(99, rawPct);

  const cycleBase = milestonesHit * target;
  const inCycleVal = Math.max(0, safeVal - cycleBase);
  const cyclePct = won
    ? Math.min(99, Math.floor(Number(((inCycleVal / target) * 100).toFixed(6))))
    : pct;

  const barWidth = safeVal > 0 ? Math.max(3, Math.min(100, won ? (cyclePct > 0 ? cyclePct : 100) : pct)) : 0;
  const remaining = Math.max(0, Number((target - safeVal).toFixed(2)));
  const nextMilestoneTarget = (milestonesHit + 1) * target;
  const remainingToNext = Math.max(0, Number((nextMilestoneTarget - safeVal).toFixed(2)));

  return {
    hasTarget: true,
    won,
    milestonesHit,
    earnedPrize,
    pct,
    cyclePct,
    barWidth,
    remaining,
    remainingToNext,
  };
}

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function getAssistantTargets(settings: any): AssistantTargetsConfig {
  return {
    faidaTarget: Math.max(0, Number(settings?.assistantFaidaTarget) || 0),
    faidaPrize: Math.max(0, Number(settings?.assistantFaidaPrize) || 0),
    unitTarget: Math.max(0, Number(settings?.assistantUnitTarget) || 0),
    unitPrize: Math.max(0, Number(settings?.assistantUnitPrize) || 0),
  };
}

export function sanitizeAssistantPrizeHistory(input: unknown): AssistantPrizeHistoryEntry[] {
  let raw = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];

  const byDate = new Map<string, AssistantPrizeHistoryEntry>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawDate = String((item as any).effectiveDate || '').trim().slice(0, 10);
    if (!YMD_PATTERN.test(rawDate)) continue;
    byDate.set(rawDate, {
      effectiveDate: rawDate,
      faidaTarget: Math.max(0, Number((item as any).faidaTarget) || 0),
      faidaPrize: Math.max(0, Number((item as any).faidaPrize) || 0),
      unitTarget: Math.max(0, Number((item as any).unitTarget) || 0),
      unitPrize: Math.max(0, Number((item as any).unitPrize) || 0),
      ...(typeof (item as any).updatedAt === 'string' && (item as any).updatedAt
        ? { updatedAt: (item as any).updatedAt }
        : {}),
    });
  }

  return Array.from(byDate.values()).sort((a, b) =>
    a.effectiveDate.localeCompare(b.effectiveDate)
  );
}

export function upsertAssistantPrizeHistory(
  existingHistory: unknown,
  nextTargets: AssistantTargetsConfig,
  effectiveDate: string = getLocalYMD(new Date()),
  updatedAt: string = new Date().toISOString()
): AssistantPrizeHistoryEntry[] {
  const cleanDate = YMD_PATTERN.test(effectiveDate)
    ? effectiveDate
    : getLocalYMD(new Date());
  const cleanExisting = sanitizeAssistantPrizeHistory(existingHistory);
  const filtered = cleanExisting.filter(entry => entry.effectiveDate !== cleanDate);

  filtered.push({
    effectiveDate: cleanDate,
    faidaTarget: Math.max(0, Number(nextTargets.faidaTarget) || 0),
    faidaPrize: Math.max(0, Number(nextTargets.faidaPrize) || 0),
    unitTarget: Math.max(0, Number(nextTargets.unitTarget) || 0),
    unitPrize: Math.max(0, Number(nextTargets.unitPrize) || 0),
    updatedAt,
  });

  return filtered
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
    .slice(-365);
}

/**
 * Resolves the active prize rule for a specific calendar day (YYYY-MM-DD).
 * - If prize history exists, uses the latest entry with effectiveDate <= dayYMD.
 *   Any day BEFORE the first entry returns all zeros so days before prizes were
 *   set are never counted.
 * - For legacy settings saved before history tracking existed, applies current
 *   targets only on/after the settings' prize-updated date (or today if unknown).
 */
export function getAssistantPrizeRuleForDay(
  dayYMD: string,
  settings: any,
  fallbackTodayYMD: string = getLocalYMD(new Date())
): AssistantTargetsConfig {
  if (!YMD_PATTERN.test(dayYMD)) {
    return { faidaTarget: 0, faidaPrize: 0, unitTarget: 0, unitPrize: 0 };
  }

  const history = sanitizeAssistantPrizeHistory(settings?.assistantPrizeHistory);
  if (history.length > 0) {
    let matched: AssistantPrizeHistoryEntry | null = null;
    for (const entry of history) {
      if (entry.effectiveDate <= dayYMD) {
        matched = entry;
      } else {
        break;
      }
    }
    if (!matched) {
      return { faidaTarget: 0, faidaPrize: 0, unitTarget: 0, unitPrize: 0 };
    }
    return {
      faidaTarget: matched.faidaTarget,
      faidaPrize: matched.faidaPrize,
      unitTarget: matched.unitTarget,
      unitPrize: matched.unitPrize,
    };
  }

  // Legacy fallback: settings configured before assistantPrizeHistory existed
  const current = getAssistantTargets(settings);
  const hasActivePrize =
    (current.faidaTarget > 0 && current.faidaPrize > 0) ||
    (current.unitTarget > 0 && current.unitPrize > 0);
  if (!hasActivePrize) {
    return { faidaTarget: 0, faidaPrize: 0, unitTarget: 0, unitPrize: 0 };
  }

  const rawStart =
    settings?.assistantPrizeUpdatedAt || settings?.updatedAt || fallbackTodayYMD;
  const startYMD = getLocalYMD(rawStart) || fallbackTodayYMD;
  if (dayYMD < startYMD) {
    return { faidaTarget: 0, faidaPrize: 0, unitTarget: 0, unitPrize: 0 };
  }
  return current;
}

export function hasAnyConfiguredPrize(settings: any): boolean {
  const current = getAssistantTargets(settings);
  if (
    (current.faidaTarget > 0 && current.faidaPrize > 0) ||
    (current.unitTarget > 0 && current.unitPrize > 0)
  ) {
    return true;
  }
  const history = sanitizeAssistantPrizeHistory(settings?.assistantPrizeHistory);
  return history.some(
    entry =>
      (entry.faidaTarget > 0 && entry.faidaPrize > 0) ||
      (entry.unitTarget > 0 && entry.unitPrize > 0)
  );
}

