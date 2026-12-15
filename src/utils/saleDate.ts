import { Sale } from '../types';

/**
 * Formats a Date (or date string) as YYYY-MM-DD in local calendar time.
 */
export function getLocalYMD(value: Date | string = new Date()): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const day = String(parsed.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
    return trimmed.slice(0, 10);
  }

  const d = value;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Returns the effective YYYY-MM-DD accounting date for a sale
 * (`saleDate` when valid YYYY-MM-DD, otherwise local date from `createdAt`).
 */
export function getSaleEffectiveDateYMD(
  sale?: Pick<Sale, 'saleDate' | 'createdAt'> | { saleDate?: string; createdAt?: string } | null
): string {
  if (!sale) return '';
  const sd = typeof sale.saleDate === 'string' ? sale.saleDate.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(sd)) {
    return sd;
  }
  return sale.createdAt ? getLocalYMD(sale.createdAt) : '';
}

/**
 * Returns true if the sale's accounting date (`saleDate`, or `createdAt` fallback)
 * falls inclusively within [fromYMD, toYMD].
 */
export function isSaleInDateRange(
  sale?: Pick<Sale, 'saleDate' | 'createdAt'> | { saleDate?: string; createdAt?: string } | null,
  fromYMD?: string,
  toYMD?: string
): boolean {
  if (!sale) return false;
  if (!fromYMD && !toYMD) return true;

  const ymd = getSaleEffectiveDateYMD(sale);
  if (!ymd) return false;
  if (fromYMD && ymd < fromYMD) return false;
  if (toYMD && ymd > toYMD) return false;
  return true;
}

/**
 * Resolves the effective Date object for a sale, respecting backdated `saleDate`
 * while preserving the time-of-day from `createdAt` when available.
 */
export function getSaleEffectiveDateObj(
  sale?: Pick<Sale, 'saleDate' | 'createdAt'> | { saleDate?: string; createdAt?: string } | null
): Date | null {
  if (!sale) return null;

  const createdParsed = sale.createdAt ? new Date(sale.createdAt) : null;
  const hasValidCreated = Boolean(createdParsed && !Number.isNaN(createdParsed.getTime()));

  const sd = typeof sale.saleDate === 'string' ? sale.saleDate.trim() : '';
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(sd);
  if (ymdMatch) {
    if (hasValidCreated && createdParsed && getLocalYMD(createdParsed) === sd) {
      return createdParsed;
    }
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]) - 1;
    const day = Number(ymdMatch[3]);
    if (hasValidCreated && createdParsed) {
      return new Date(
        year,
        month,
        day,
        createdParsed.getHours(),
        createdParsed.getMinutes(),
        createdParsed.getSeconds(),
        createdParsed.getMilliseconds()
      );
    }
    return new Date(year, month, day, 12, 0, 0, 0);
  }

  if (sd) {
    const parsedSd = new Date(sd);
    if (!Number.isNaN(parsedSd.getTime())) {
      return parsedSd;
    }
  }

  return hasValidCreated && createdParsed ? createdParsed : null;
}
