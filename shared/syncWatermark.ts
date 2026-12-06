// shared/syncWatermark.ts
// Lightweight D1 sync revision watermark, tombstones, and timestamp indexes.
// Allows /api/sync/pull to return in 1 single primary-key row read when nothing changed,
// and cleanly propagate incremental updates and deletions across PC & Mobile devices.

export interface SyncWatermarkState {
  revision: number;
  lastUpdatedAt: string;
}

export interface SyncTombstoneRecord {
  entity_type: string;
  entity_id: string;
  revision: number;
  deleted_at: string;
}

let infraReadyPromise: Promise<void> | null = null;
let infraVerified = false;

const SYNC_INDEX_STATEMENTS: string[] = [
  'CREATE INDEX IF NOT EXISTS idx_shops_updated_at ON shops(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_stores_updated_at ON stores(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_users_updated_at ON users(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_categories_updated_at ON categories(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_product_images_updated_at ON product_images(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_sales_updated_at ON sales(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON sale_items(sale_id)',
  'CREATE INDEX IF NOT EXISTS idx_purchases_updated_at ON purchases(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_purchases_created_at ON purchases(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase_id ON purchase_items(purchase_id)',
  'CREATE INDEX IF NOT EXISTS idx_purchase_returns_created_at ON purchase_returns(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_purchase_return_items_return_id ON purchase_return_items(return_id)',
  'CREATE INDEX IF NOT EXISTS idx_expenses_updated_at ON expenses(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_expenses_created_at ON expenses(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_inventory_movements_created_at ON inventory_movements(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_stock_transfers_updated_at ON stock_transfers(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_debts_updated_at ON debts(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_debt_payments_debt_id ON debt_payments(debt_id)',
  'CREATE INDEX IF NOT EXISTS idx_debt_payments_created_at ON debt_payments(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_sale_edit_requests_created_at ON sale_edit_requests(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_sale_edit_requests_reviewed_at ON sale_edit_requests(reviewed_at)',
  'CREATE INDEX IF NOT EXISTS idx_customer_records_updated_at ON customer_records(updated_at)',
  'CREATE INDEX IF NOT EXISTS idx_product_audit_logs_created_at ON product_audit_logs(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_sync_tombstones_revision ON sync_tombstones(revision)',
  'CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted_at ON sync_tombstones(deleted_at)',
];

/**
 * Ensures sync_meta, sync_tombstones, and query indexes exist once per worker isolate.
 */
export async function ensureSyncInfrastructure(db: any): Promise<void> {
  if (infraVerified) return;
  if (infraReadyPromise) return infraReadyPromise;

  infraReadyPromise = (async () => {
    try {
      await db
        .prepare(
          `
          CREATE TABLE IF NOT EXISTS sync_meta (
            id TEXT PRIMARY KEY,
            revision INTEGER NOT NULL DEFAULT 1,
            last_updated_at TEXT NOT NULL
          )
        `
        )
        .run();

      await db
        .prepare(
          `
          CREATE TABLE IF NOT EXISTS sync_tombstones (
            id TEXT PRIMARY KEY,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0,
            deleted_at TEXT NOT NULL
          )
        `
        )
        .run();

      await db
        .prepare(
          "INSERT OR IGNORE INTO sync_meta (id, revision, last_updated_at) VALUES ('global', 1, ?)"
        )
        .bind(new Date().toISOString())
        .run();

      for (const ddl of SYNC_INDEX_STATEMENTS) {
        await db.prepare(ddl).run().catch(() => {});
      }

      infraVerified = true;
    } catch {
      // Allow retry on next request if transient failure occurred
    } finally {
      infraReadyPromise = null;
    }
  })();

  return infraReadyPromise;
}

/**
 * Reads the current global sync watermark (1 single primary-key row read).
 */
export async function getSyncWatermark(db: any): Promise<SyncWatermarkState> {
  await ensureSyncInfrastructure(db);
  try {
    const row = await db
      .prepare("SELECT revision, last_updated_at FROM sync_meta WHERE id = 'global'")
      .first();
    if (row && typeof row.revision === 'number') {
      return {
        revision: row.revision,
        lastUpdatedAt: String(row.last_updated_at || new Date().toISOString()),
      };
    }
  } catch {
    // Fallback if sync_meta unavailable
  }
  return {
    revision: 0,
    lastUpdatedAt: new Date().toISOString(),
  };
}

/**
 * Atomically increments the global sync revision after a mutation succeeds.
 * Returns both previousRevision and new revision so pushing clients can advance
 * their local cursor without re-pulling their own writes.
 */
export async function bumpSyncRevision(
  db: any,
  atIso?: string
): Promise<{ previousRevision: number; revision: number; serverTime: string }> {
  await ensureSyncInfrastructure(db);
  const now = atIso || new Date().toISOString();

  try {
    const before = await db
      .prepare("SELECT revision FROM sync_meta WHERE id = 'global'")
      .first();
    const previousRevision = Number(before?.revision || 0);

    await db
      .prepare(
        `
        INSERT INTO sync_meta (id, revision, last_updated_at)
        VALUES ('global', 1, ?)
        ON CONFLICT(id) DO UPDATE SET
          revision = sync_meta.revision + 1,
          last_updated_at = excluded.last_updated_at
      `
      )
      .bind(now)
      .run();

    const after = await db
      .prepare("SELECT revision, last_updated_at FROM sync_meta WHERE id = 'global'")
      .first();

    return {
      previousRevision,
      revision: Number(after?.revision || previousRevision + 1),
      serverTime: String(after?.last_updated_at || now),
    };
  } catch {
    return {
      previousRevision: 0,
      revision: 0,
      serverTime: now,
    };
  }
}

/**
 * Records a deletion tombstone so incremental delta pulls can evict deleted records
 * from client IndexedDB caches without performing a full database pull.
 */
export async function recordSyncTombstones(
  db: any,
  entries: Array<{ entityType: string; entityId: string }>,
  revision: number,
  deletedAt: string
): Promise<void> {
  if (!entries || entries.length === 0) return;
  await ensureSyncInfrastructure(db);

  for (const entry of entries) {
    if (!entry?.entityType || !entry?.entityId) continue;
    const tombstoneId = `${entry.entityType}:${entry.entityId}`;
    await db
      .prepare(
        `
        INSERT INTO sync_tombstones (id, entity_type, entity_id, revision, deleted_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          revision = excluded.revision,
          deleted_at = excluded.deleted_at
      `
      )
      .bind(tombstoneId, entry.entityType, entry.entityId, revision, deletedAt)
      .run()
      .catch(() => {});
  }

  // Periodically prune tombstones older than 90 days (roughly 1 in 25 deletes)
  if (revision % 25 === 0) {
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    await db
      .prepare('DELETE FROM sync_tombstones WHERE deleted_at < ?')
      .bind(cutoff)
      .run()
      .catch(() => {});
  }
}
