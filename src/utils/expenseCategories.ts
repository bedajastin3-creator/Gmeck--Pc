import { CustomExpenseCategory } from '../types';

export const CUSTOM_EXPENSE_CATEGORIES_STORAGE_KEY = 'omnibiz_custom_expense_categories';
export const CUSTOM_EXPENSE_CATEGORIES_MIGRATED_KEY =
  'omnibiz_custom_expense_categories_migrated_v1';

export function sanitizeCustomExpenseCategories(input: unknown): CustomExpenseCategory[] {
  let raw = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];

  const byId = new Map<string, CustomExpenseCategory>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawLabel = String((item as any).label || '').trim().slice(0, 120);
    if (!rawLabel) continue;
    const rawId = String(
      (item as any).id || `CUSTOM_${rawLabel.toUpperCase().replace(/\s+/g, '_')}`
    )
      .trim()
      .slice(0, 120);
    if (!rawId) continue;
    if (byId.size >= 500) break;
    byId.set(rawId, {
      id: rawId,
      label: rawLabel,
      isCustom: true,
    });
  }

  return Array.from(byId.values());
}

export function readLocalCustomExpenseCategories(): CustomExpenseCategory[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const stored = window.localStorage.getItem(CUSTOM_EXPENSE_CATEGORIES_STORAGE_KEY);
    return stored ? sanitizeCustomExpenseCategories(stored) : [];
  } catch {
    return [];
  }
}

export function writeLocalCustomExpenseCategories(categories: CustomExpenseCategory[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      CUSTOM_EXPENSE_CATEGORIES_STORAGE_KEY,
      JSON.stringify(sanitizeCustomExpenseCategories(categories))
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
