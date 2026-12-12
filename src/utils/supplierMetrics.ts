import { db } from '../db/storage';
import { DebtService } from '../services/debtService';
import type { User } from '../types';
import { getAdminManagedShops, isPlatformAdmin, isShopAdmin } from './permissions';

const SAVED_SUPPLIERS_KEY = 'omnibiz_saved_suppliers_v1';
const DELETED_SUPPLIERS_KEY = 'omnibiz_deleted_suppliers_v1';

interface SavedSupplierEntry {
  shopId?: string;
  name: string;
  sourceKeys?: string[];
}

export interface SupplierWanatudaiSummary {
  totalSuppliersCount: number;
  totalOwedToSuppliers: number;
  suppliersWithDebtCount: number;
}

function makeScopedSupplierKey(shopId: string, nameKey: string): string {
  return `${shopId || '__unassigned__'}::${nameKey.trim().toLowerCase()}`;
}

function loadSavedSuppliersSafe(): SavedSupplierEntry[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(SAVED_SUPPLIERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s: any) => s && typeof s.name === 'string' && s.name.trim())
      .map((s: any) => ({
        shopId: typeof s.shopId === 'string' && s.shopId.trim() ? s.shopId.trim() : undefined,
        name: s.name.trim(),
        sourceKeys: Array.isArray(s.sourceKeys)
          ? s.sourceKeys
              .filter((k: any) => typeof k === 'string' && k.trim())
              .map((k: string) => k.trim().toLowerCase())
          : [],
      }));
  } catch {
    return [];
  }
}

function loadDeletedSupplierKeysSafe(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(DELETED_SUPPLIERS_KEY);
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

/**
 * Computes the exact same "Balance Owed (Wanatudai)" supplier summary shown in Supplier List,
 * scoped by accessible shops and optional selected shopId ('ALL' or specific shop ID).
 */
export function getSupplierWanatudaiSummary(
  currentUser: User | null,
  shopFilter: string = 'ALL'
): SupplierWanatudaiSummary {
  if (!currentUser) {
    return {
      totalSuppliersCount: 0,
      totalOwedToSuppliers: 0,
      suppliersWithDebtCount: 0,
    };
  }

  const platformAdmin = isPlatformAdmin(currentUser);
  const shopAdmin = isShopAdmin(currentUser);
  const allShops = db.getShops() || [];

  const availableShops = platformAdmin
    ? allShops
    : shopAdmin
      ? getAdminManagedShops(currentUser, allShops)
      : allShops.filter(s => {
          const assigned = currentUser.assignedShopIds || [];
          return assigned.length === 0 || assigned.includes(s.id);
        });

  const visibleShopIdSet = new Set(availableShops.map(s => s.id));
  const savedSuppliers = loadSavedSuppliersSafe();
  const deletedSet = new Set(loadDeletedSupplierKeysSafe());
  const isDeletedForShop = (shopId: string, nameKey: string) =>
    deletedSet.has(makeScopedSupplierKey(shopId, nameKey)) || deletedSet.has(nameKey);

  const entries = new Map<
    string,
    {
      shopId: string;
      name: string;
      sourceKeys: string[];
    }
  >();
  const aliasToPrimaryKey = new Map<string, string>();

  const allPurchasesSorted = [...(db.getPurchases() || [])].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  const inferredShopByLegacyName = new Map<string, string>();
  for (const p of allPurchasesSorted) {
    const cleanName = (p.supplierName || '').trim();
    if (!cleanName || !p.shopId) continue;
    const k = cleanName.toLowerCase();
    if (!inferredShopByLegacyName.has(k)) {
      inferredShopByLegacyName.set(k, p.shopId);
    }
  }

  for (const s of savedSuppliers) {
    const cleanName = s.name.trim();
    if (!cleanName || cleanName.toLowerCase() === 'walk-in supplier') continue;
    const nameKey = cleanName.toLowerCase();
    const resolvedShopId = s.shopId || inferredShopByLegacyName.get(nameKey) || '';

    if (!platformAdmin) {
      if (!resolvedShopId || !visibleShopIdSet.has(resolvedShopId)) continue;
    }

    if (isDeletedForShop(resolvedShopId, nameKey)) continue;

    const scopedKey = makeScopedSupplierKey(resolvedShopId, nameKey);
    const sourceKeys = Array.from(
      new Set([nameKey, ...(s.sourceKeys || []).map(k => k.toLowerCase())])
    );

    entries.set(scopedKey, {
      shopId: resolvedShopId,
      name: cleanName,
      sourceKeys,
    });
    for (const alias of sourceKeys) {
      aliasToPrimaryKey.set(makeScopedSupplierKey(resolvedShopId, alias), scopedKey);
    }
  }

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

    if (!entries.has(targetKey)) {
      entries.set(targetKey, {
        shopId: pShopId,
        name: cleanName,
        sourceKeys: [rawNameKey],
      });
      aliasToPrimaryKey.set(rawScopedKey, targetKey);
    }
  }

  const scopedEntries = Array.from(entries.values()).filter(
    entry => !shopFilter || shopFilter === 'ALL' || entry.shopId === shopFilter
  );

  let totalOwedToSuppliers = 0;
  let suppliersWithDebtCount = 0;

  for (const entry of scopedEntries) {
    const payables = DebtService.getSupplierPayables(
      {
        shopId: entry.shopId,
        supplierName: entry.name,
        sourceKeys: entry.sourceKeys,
      },
      currentUser
    );
    const creditRemaining = Number(
      payables
        .filter(p => p.remainingAmount > 0)
        .reduce((sum, p) => sum + p.remainingAmount, 0)
        .toFixed(2)
    );
    if (creditRemaining > 0) {
      totalOwedToSuppliers += creditRemaining;
      suppliersWithDebtCount += 1;
    }
  }

  return {
    totalSuppliersCount: scopedEntries.length,
    totalOwedToSuppliers: Number(totalOwedToSuppliers.toFixed(2)),
    suppliersWithDebtCount,
  };
}
