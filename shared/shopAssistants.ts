// shared/shopAssistants.ts
// Shared helpers for normalizing, validating, and migrating shop assistant names
// across both browser services and Cloudflare D1 API routes.

let shopsAssistantsColumnReady = false;
let shopsAssistantsColumnPromise: Promise<void> | null = null;

/**
 * Normalizes a list of assistant names (or serialized JSON string):
 * - Collapses internal whitespace and trims
 * - Drops empty entries
 * - Truncates names longer than 80 characters
 * - Deduplicates case-insensitively while preserving first-seen order
 */
export function normalizeShopAssistants(raw: unknown): string[] {
  let items: unknown[] = [];

  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        items = parsed;
      } else {
        return [];
      }
    } catch {
      return [];
    }
  } else {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const entry of items) {
    if (typeof entry !== 'string') continue;
    const cleaned = entry.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 100) break;
  }

  return result;
}

export function serializeShopAssistants(raw: unknown): string {
  return JSON.stringify(normalizeShopAssistants(raw));
}

export function hydrateShopRow<T extends Record<string, any>>(
  row: T
): T & { assistants: string[] } {
  if (!row || typeof row !== 'object') return row as T & { assistants: string[] };
  const assistants = normalizeShopAssistants(row.assistants ?? row.assistants_json);
  return {
    ...row,
    assistants,
  };
}

/**
 * Lazily ensures `shops.assistants` exists in D1 once per worker isolate.
 */
export async function ensureShopsAssistantsColumn(db: any): Promise<void> {
  if (!db || shopsAssistantsColumnReady) return;
  if (shopsAssistantsColumnPromise) return shopsAssistantsColumnPromise;

  shopsAssistantsColumnPromise = (async () => {
    try {
      const tableInfo = await db.prepare('PRAGMA table_info(shops)').all();
      const columns = new Set<string>(
        (tableInfo?.results || []).map((c: any) => String(c.name || '').toLowerCase())
      );

      if (!columns.has('assistants')) {
        try {
          await db
            .prepare("ALTER TABLE shops ADD COLUMN assistants TEXT NOT NULL DEFAULT '[]'")
            .run();
        } catch {
          // Ignore if another concurrent worker already added the column
        }

        if (columns.has('assistants_json')) {
          try {
            await db
              .prepare(
                "UPDATE shops SET assistants = assistants_json WHERE (assistants IS NULL OR assistants = '' OR assistants = '[]') AND assistants_json IS NOT NULL AND assistants_json != '' AND assistants_json != '[]'"
              )
              .run();
          } catch {
            // Ignore non-fatal backfill failures
          }
        }
      }

      shopsAssistantsColumnReady = true;
    } catch {
      // Allow retry on subsequent requests if PRAGMA transiently fails
    } finally {
      shopsAssistantsColumnPromise = null;
    }
  })();

  return shopsAssistantsColumnPromise;
}
