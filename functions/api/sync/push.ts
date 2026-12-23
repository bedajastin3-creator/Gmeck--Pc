// functions/api/sync/push.ts
import { bumpSyncRevision, recordSyncTombstones } from '../../../shared/syncWatermark';
import {
  ensureShopsAssistantsColumn,
  serializeShopAssistants,
} from '../../../shared/shopAssistants';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, X-Device-ID',
  'Access-Control-Max-Age': '86400',
};

const DELETE_OP_ENTITY_TYPE: Record<string, string> = {
  DELETE_SHOP: 'SHOP',
  DELETE_STORE: 'STORE',
  DELETE_PRODUCT: 'PRODUCT',
  DELETE_SELLER: 'USER',
  DELETE_PURCHASE: 'PURCHASE',
  DELETE_EXPENSE: 'EXPENSE',
  DELETE_DEBT: 'DEBT',
  DELETE_CUSTOMER_RECORD: 'CUSTOMER_RECORD',
  DELETE_STOCK_TRANSFER: 'STOCK_TRANSFER',
};

export async function onRequestOptions() {
  return new Response(null, { headers: CORS_HEADERS });
}

export async function onRequestGet() {
  return new Response(
    JSON.stringify({
      success: true,
      message: 'Sync push endpoint. Use POST method.',
    }),
    {
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    }
  );
}

export async function onRequestPost(context: any) {
  const { request, env } = context;

  try {
    const { deviceId, operations } = await request.json();

    console.log('[Push] Received operations:', operations?.length || 0);

    if (!operations || !Array.isArray(operations)) {
      return jsonResponse(
        { error: 'Invalid sync payload' },
        400
      );
    }

    // Preflight atomic validation for stock transfer batches before mutating any rows
    for (const op of operations) {
      if (op?.operation === 'UPSERT_STOCK_TRANSFER' && Array.isArray(op?.payload?._sourceStockGuards)) {
        await validateStockTransferSourceGuards(env.DB, op.payload._sourceStockGuards);
      }
    }

    const results: any[] = [];
    const errors: any[] = [];
    const tombstonesToRecord: Array<{ entityType: string; entityId: string }> = [];

    for (const op of operations) {
      console.log('[Push] Processing:', op.operation, 'ID:', op.entityId);

      try {
        const result = await processOperation(env.DB, op);
        results.push({ id: op.id, success: true, ...result });
        const deleteEntityType = DELETE_OP_ENTITY_TYPE[op.operation];
        if (deleteEntityType) {
          const deletedId = op.payload?.id || op.entityId;
          if (deletedId) {
            tombstonesToRecord.push({ entityType: deleteEntityType, entityId: String(deletedId) });
          }
        }
        console.log('[Push] Success:', op.operation);
      } catch (error: any) {
        console.error('[Push] Error:', op.operation, error.message);
        errors.push({
          id: op.id,
          operation: op.operation,
          entityId: op.entityId,
          error: error.message,
        });
      }
    }

    let watermarkMeta: { previousRevision?: number; revision?: number; serverTime?: string } = {};
    if (results.length > 0) {
      const bumped = await bumpSyncRevision(env.DB);
      watermarkMeta = bumped;
      if (tombstonesToRecord.length > 0) {
        await recordSyncTombstones(env.DB, tombstonesToRecord, bumped.revision, bumped.serverTime);
      }
    }

    // 207 = partial, 400 = all failed, 200 = all ok.
    const status =
      errors.length === 0
        ? 200
        : results.length > 0
        ? 207
        : 400;

    return jsonResponse(
      {
        success: errors.length === 0,
        processedCount: results.length,
        failedCount: errors.length,
        results,
        errors,
        ...watermarkMeta,
      },
      status
    );
  } catch (error: any) {
    console.error('[Push] Request error:', error);
    return jsonResponse({ error: error.message }, 500);
  }
}

function jsonResponse(body: any, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

async function processOperation(db: any, op: any) {
  const { operation, payload } = op;

  switch (operation) {
    case 'CREATE_SHOP':
    case 'UPDATE_SHOP':
    case 'TOGGLE_SHOP_STATUS':
      await upsertShop(db, payload);
      break;
    case 'DELETE_SHOP':
      await deleteShop(db, payload);
      break;

    case 'CREATE_PRODUCT':
    case 'UPDATE_PRODUCT':
    case 'TOGGLE_PRODUCT_STATUS':
      await upsertProduct(db, payload, operation);
      break;
    case 'DELETE_PRODUCT':
      await deleteProduct(db, payload);
      break;

    case 'CREATE_CATEGORY':
    case 'UPDATE_CATEGORY':
      await upsertCategory(db, payload);
      break;

    case 'CREATE_SALE':
      await createSale(db, payload);
      break;
    case 'UPDATE_SALE':
      await updateSale(db, payload);
      break;
    case 'VOID_SALE':
      await voidSale(db, payload);
      break;
    case 'CREATE_SALE_RETURN': {
      const extra = await createSaleReturn(db, payload);
      return { entityType: op.entityType, entityId: op.entityId, ...(extra || {}) };
    }

    case 'CREATE_PURCHASE': {
      const extra = await createPurchase(db, payload);
      return { entityType: op.entityType, entityId: op.entityId, ...(extra || {}) };
    }
    case 'UPDATE_PURCHASE': {
      const extra = await updatePurchase(db, payload);
      return { entityType: op.entityType, entityId: op.entityId, ...(extra || {}) };
    }
    case 'DELETE_PURCHASE': {
      const extra = await deletePurchase(db, payload);
      return { entityType: op.entityType, entityId: op.entityId, ...(extra || {}) };
    }
    case 'CREATE_PURCHASE_RETURN': {
      const extra = await createPurchaseReturn(db, payload);
      return { entityType: op.entityType, entityId: op.entityId, ...(extra || {}) };
    }

    case 'CREATE_EXPENSE':
      await createExpense(db, payload);
      break;
    case 'UPDATE_EXPENSE':
      await updateExpense(db, payload);
      break;
    case 'DELETE_EXPENSE':
      await deleteExpense(db, payload);
      break;

    case 'CREATE_SELLER':
    case 'UPDATE_SELLER':
      await upsertUser(db, payload);
      break;
    case 'DELETE_SELLER':
      await deleteSeller(db, payload);
      break;

    case 'STOCK_ADJUSTMENT':
      await recordStockAdjustment(db, payload);
      break;
    case 'RECORD_MOVEMENT':
      await insertMovementOnly(db, payload);
      break;

    case 'UPDATE_SETTINGS':
      await updateSettings(db, payload);
      break;

    case 'CREATE_DEBT':
      await createDebt(db, payload);
      break;
    case 'UPDATE_DEBT':
      await updateDebt(db, payload);
      break;
    case 'DELETE_DEBT':
      await deleteDebt(db, payload);
      break;

    case 'CREATE_SALE_EDIT_REQUEST':
      await createSaleEditRequest(db, payload);
      break;
    case 'REVIEW_SALE_EDIT_REQUEST':
      await reviewSaleEditRequest(db, payload);
      break;

    // ── STORE OPERATIONS ──
    case 'CREATE_STORE':
    case 'UPDATE_STORE':
      await upsertStore(db, payload);
      break;
    case 'DELETE_STORE':
      await deleteStore(db, payload);
      break;
    case 'TRANSFER_STORE_TO_SHOP':
      await transferStoreToShop(db, payload);
      break;
    case 'UPSERT_STOCK_TRANSFER':
      await upsertStockTransfer(db, payload);
      break;
    case 'DELETE_STOCK_TRANSFER':
      await deleteStockTransfer(db, payload);
      break;

    // ── CUSTOMER RECORDS ──
    case 'CREATE_CUSTOMER_RECORD':
      await upsertCustomerRecord(db, payload);
      break;
    case 'DELETE_CUSTOMER_RECORD':
      await deleteCustomerRecord(db, payload);
      break;

    // ── PRODUCT AUDIT LOGS ──
    case 'CREATE_PRODUCT_AUDIT':
      await insertProductAuditLog(db, payload);
      break;

    default:
      throw new Error(`Unknown operation: ${operation}`);
  }

  return { entityType: op.entityType, entityId: op.entityId };
}

// ──────────────────────────────────────────────────────────
// DELETE HANDLERS
// ──────────────────────────────────────────────────────────

async function deleteShop(db: any, payload: any) {
  // ORDER MATTERS: children first, shops LAST.
  await db
    .prepare(
      'DELETE FROM product_images WHERE product_id IN (SELECT id FROM products WHERE shop_id = ?)'
    )
    .bind(payload.id)
    .run();
  await db
    .prepare('DELETE FROM inventory_movements WHERE shop_id = ?')
    .bind(payload.id)
    .run();
  try {
    await db
      .prepare(
        'DELETE FROM purchase_return_items WHERE return_id IN (SELECT id FROM purchase_returns WHERE shop_id = ?)'
      )
      .bind(payload.id)
      .run();
    await db
      .prepare('DELETE FROM purchase_returns WHERE shop_id = ?')
      .bind(payload.id)
      .run();
  } catch {
    // Ignore if purchase_returns tables are absent
  }
  await db
    .prepare(
      'DELETE FROM purchase_items WHERE purchase_id IN (SELECT id FROM purchases WHERE shop_id = ?)'
    )
    .bind(payload.id)
    .run();
  await db
    .prepare('DELETE FROM purchases WHERE shop_id = ?')
    .bind(payload.id)
    .run();
  try {
    await db
      .prepare(
        'DELETE FROM sale_return_items WHERE return_id IN (SELECT id FROM sale_returns WHERE shop_id = ?)'
      )
      .bind(payload.id)
      .run();
    await db
      .prepare('DELETE FROM sale_returns WHERE shop_id = ?')
      .bind(payload.id)
      .run();
  } catch {
    // Ignore if sale_returns tables are absent
  }
  try {
    await db
      .prepare(
        'DELETE FROM sale_edit_requests WHERE sale_id IN (SELECT id FROM sales WHERE shop_id = ?)'
      )
      .bind(payload.id)
      .run();
  } catch {
    // Ignore if sale_edit_requests table is absent
  }
  await db
    .prepare(
      'DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE shop_id = ?)'
    )
    .bind(payload.id)
    .run();
  await db.prepare('DELETE FROM sales WHERE shop_id = ?').bind(payload.id).run();
  await db
    .prepare('DELETE FROM products WHERE shop_id = ?')
    .bind(payload.id)
    .run();
  await db
    .prepare('DELETE FROM categories WHERE shop_id = ?')
    .bind(payload.id)
    .run();
  await db
    .prepare('DELETE FROM expenses WHERE shop_id = ?')
    .bind(payload.id)
    .run();
  try {
    await db
      .prepare(
        'DELETE FROM debt_payments WHERE debt_id IN (SELECT id FROM debts WHERE shop_id = ?)'
      )
      .bind(payload.id)
      .run();
  } catch {
    // Ignore if debt_payments table is absent
  }
  await db
    .prepare('DELETE FROM debts WHERE shop_id = ?')
    .bind(payload.id)
    .run();
  // Stores BEFORE shops (FK!)
  await db.prepare('DELETE FROM stores WHERE shop_id = ?').bind(payload.id).run();
  // Shops LAST
  await db.prepare('DELETE FROM shops WHERE id = ?').bind(payload.id).run();
}

async function deleteProduct(db: any, payload: any) {
  await db
    .prepare('DELETE FROM product_images WHERE product_id = ?')
    .bind(payload.id)
    .run();
  await db
    .prepare('DELETE FROM inventory_movements WHERE product_id = ?')
    .bind(payload.id)
    .run();
  await db
    .prepare('DELETE FROM purchase_items WHERE product_id = ?')
    .bind(payload.id)
    .run();
  await db
    .prepare('DELETE FROM sale_items WHERE product_id = ?')
    .bind(payload.id)
    .run();
  await db.prepare('DELETE FROM products WHERE id = ?').bind(payload.id).run();
}

async function deleteSeller(db: any, payload: any) {
  await db
    .prepare('DELETE FROM users WHERE id = ? AND role = ?')
    .bind(payload.id, 'SELLER')
    .run();
}

async function deleteDebt(db: any, payload: any) {
  await ensureDebtsExtendedColumns(db);
  const existing = await db
    .prepare(
      'SELECT id, debtor_name, shop_id, shop_name, status, is_stock_loan, stock_deducted, converted_sale_id, items_json, created_by_user_id, created_by_name FROM debts WHERE id = ?'
    )
    .bind(payload.id)
    .first()
    .catch(() => null);

  // Explicit DELETE (only for paid debts) deletes without returning stock;
  // VOID (or restock: true) returns stock before deleting the full debt.
  const isExplicitNoRestock =
    payload?.mode === 'DELETE' || payload?.restock === false;

  if (
    !isExplicitNoRestock &&
    existing &&
    Number(existing.is_stock_loan) === 1 &&
    Number(existing.stock_deducted) === 1 &&
    !existing.converted_sale_id &&
    existing.items_json
  ) {
    let lentItems: any[] = [];
    try {
      const parsed = JSON.parse(existing.items_json);
      if (Array.isArray(parsed)) lentItems = parsed;
    } catch {
      lentItems = [];
    }

    if (lentItems.length > 0) {
      const nowIso = new Date().toISOString();
      const runningStock = new Map<string, number>();
      for (let idx = 0; idx < lentItems.length; idx++) {
        const item = lentItems[idx];
        const qty = Number(item?.quantity || 0);
        if (!item?.productId || !Number.isFinite(qty) || qty <= 0) continue;

        let prevQty: number;
        if (runningStock.has(item.productId)) {
          prevQty = runningStock.get(item.productId)!;
        } else {
          const prodRow = await db
            .prepare('SELECT current_stock, shop_id, purchase_price, name FROM products WHERE id = ?')
            .bind(item.productId)
            .first();
          if (!prodRow) continue;
          prevQty = Number(prodRow.current_stock ?? 0);
        }

        const nextQty = Number((prevQty + qty).toFixed(4));
        runningStock.set(item.productId, nextQty);

        await db
          .prepare('UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?')
          .bind(nextQty, nowIso, item.productId)
          .run();

        const effectiveShopId = item.shopId || existing.shop_id || '';
        await syncShopFloorStoreStocksMap(db, item.productId, effectiveShopId, nextQty, nowIso);

        await insertMovementOnly(db, {
          id: `debt-void-restock-${existing.id}-${idx}`,
          shopId: effectiveShopId,
          shopName: existing.shop_name || null,
          productId: item.productId,
          productName: item.productName || 'Product',
          previousQty: prevQty,
          changeQty: qty,
          newQty: nextQty,
          type: 'VOID_RETURN',
          reason: `Voided stock loan — stock returned (${existing.debtor_name || 'Customer'})`,
          costValue: Number((qty * Number(item.purchasePrice || 0)).toFixed(2)),
          referenceId: existing.id,
          userId: payload?.deletedByUserId || existing.created_by_user_id || 'system',
          userName: payload?.deletedByName || existing.created_by_name || 'Admin',
          createdAt: nowIso,
        });
      }
    }
  }

  await db
    .prepare('DELETE FROM debt_payments WHERE debt_id = ?')
    .bind(payload.id)
    .run();
  await db.prepare('DELETE FROM debts WHERE id = ?').bind(payload.id).run();
}

async function deleteStore(db: any, payload: any) {
  if (!payload?.id) {
    throw new Error('deleteStore: missing store id');
  }
  await db
    .prepare('UPDATE inventory_movements SET store_id = NULL WHERE store_id = ?')
    .bind(payload.id)
    .run();
  await db.prepare('DELETE FROM stores WHERE id = ?').bind(payload.id).run();
}

// ──────────────────────────────────────────────────────────
// UPSERT HANDLERS
// ──────────────────────────────────────────────────────────

async function upsertShop(db: any, shop: any) {
  await ensureShopsAssistantsColumn(db);
  const existing = await db.prepare('SELECT * FROM shops WHERE id = ?').bind(shop.id).first();
  const resolvedName =
    shop.name !== undefined && shop.name !== null ? shop.name : existing?.name || '';
  const hasAssistantsField =
    shop?.assistants !== undefined || shop?.assistants_json !== undefined;
  const assistantsJson = hasAssistantsField
    ? serializeShopAssistants(shop.assistants ?? shop.assistants_json)
    : existing?.assistants ?? existing?.assistants_json ?? '[]';

  await db
    .prepare(
      `
    INSERT INTO shops (id, name, code, description, address, phone, status, color, assistants, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      code = excluded.code,
      description = excluded.description,
      address = excluded.address,
      phone = excluded.phone,
      status = excluded.status,
      color = excluded.color,
      assistants = excluded.assistants,
      updated_at = excluded.updated_at
  `
    )
    .bind(
      shop.id,
      resolvedName,
      shop.code !== undefined ? shop.code || null : existing?.code ?? null,
      shop.description !== undefined ? shop.description || null : existing?.description ?? null,
      shop.address !== undefined ? shop.address || null : existing?.address ?? null,
      shop.phone !== undefined ? shop.phone || null : existing?.phone ?? null,
      shop.status || existing?.status || 'ACTIVE',
      shop.color !== undefined ? shop.color || null : existing?.color ?? null,
      assistantsJson,
      shop.createdAt || existing?.created_at || new Date().toISOString(),
      shop.updatedAt || new Date().toISOString()
    )
    .run();
}

async function upsertStore(db: any, store: any) {
  const shopId = store?.shopId || store?.shop_id;
  if (!store?.id) {
    throw new Error('upsertStore: missing store.id');
  }
  if (!shopId) {
    throw new Error('upsertStore: missing store.shopId');
  }

  // Explicit FK pre-check so errors surface with a clear message
  const shop = await db
    .prepare('SELECT id FROM shops WHERE id = ?')
    .bind(shopId)
    .first();

  if (!shop) {
    throw new Error(
      `Cannot upsert store "${store.name}" (id=${store.id}): shop_id "${shopId}" does not exist in DB. Push the shop before the store.`
    );
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `
    INSERT INTO stores (id, shop_id, name, location, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      shop_id = excluded.shop_id,
      name = excluded.name,
      location = excluded.location,
      status = excluded.status,
      updated_at = excluded.updated_at
  `
    )
    .bind(
      store.id,
      shopId,
      store.name,
      store.location || null,
      store.status || 'ACTIVE',
      store.createdAt || store.created_at || now,
      store.updatedAt || store.updated_at || now
    )
    .run();
}

let productColumnsChecked = false;
let hasProductStoreColumns = false;

async function ensureProductStoreColumns(db: any): Promise<boolean> {
  if (productColumnsChecked) return hasProductStoreColumns;
  productColumnsChecked = true;
  try {
    const info = await db.prepare('PRAGMA table_info(products)').all();
    const existingCols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    const needed = [
      { name: 'store_id', type: 'TEXT' },
      { name: 'store_stocks', type: 'TEXT' },
      { name: 'store_details', type: 'TEXT' },
      { name: 'variation', type: 'TEXT' },
      { name: 'custom_fields', type: 'TEXT' },
    ];
    for (const col of needed) {
      if (!existingCols.has(col.name)) {
        try {
          await db
            .prepare(`ALTER TABLE products ADD COLUMN ${col.name} ${col.type}`)
            .run();
          existingCols.add(col.name);
        } catch {
          // Ignore if ALTER TABLE is restricted or concurrent
        }
      }
    }
    hasProductStoreColumns =
      existingCols.has('store_stocks') && existingCols.has('store_id');
  } catch {
    hasProductStoreColumns = false;
  }
  return hasProductStoreColumns;
}

let productAuditTableReady = false;

async function ensureProductAuditLogsTable(db: any): Promise<void> {
  if (productAuditTableReady) return;
  await db
    .prepare(
      `
      CREATE TABLE IF NOT EXISTS product_audit_logs (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        product_sku TEXT,
        shop_id TEXT NOT NULL,
        shop_name TEXT,
        action TEXT NOT NULL,
        edited_by_user_id TEXT NOT NULL,
        edited_by_name TEXT NOT NULL,
        changes_json TEXT NOT NULL DEFAULT '[]',
        summary TEXT,
        created_at TEXT NOT NULL
      )
    `
    )
    .run();
  productAuditTableReady = true;
}

async function insertProductAuditLog(db: any, audit: any): Promise<void> {
  if (!audit || !audit.productId) return;
  await ensureProductAuditLogsTable(db);
  const now = new Date().toISOString();
  const changesArr = Array.isArray(audit.changes) ? audit.changes : [];
  await db
    .prepare(
      `
      INSERT INTO product_audit_logs (
        id, product_id, product_name, product_sku,
        shop_id, shop_name, action,
        edited_by_user_id, edited_by_name,
        changes_json, summary, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
    )
    .bind(
      audit.id || crypto.randomUUID(),
      audit.productId,
      audit.productName || 'Product',
      audit.productSku || null,
      audit.shopId || '',
      audit.shopName || null,
      audit.action || 'EDIT_PRODUCT',
      audit.editedByUserId || 'system',
      audit.editedByName || 'Staff',
      JSON.stringify(changesArr),
      audit.summary || null,
      audit.createdAt || now
    )
    .run();
}

function clampNonNegativeQty(val: any, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Number(n.toFixed(4)));
}

function sanitizeStoreStocksObject(raw: any): Record<string, number> | null {
  if (!raw) return null;
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    clean[k] = clampNonNegativeQty(v, 0);
  }
  return clean;
}

function sanitizeStoreDetailsObject(raw: any): Record<string, any> | null {
  if (!raw) return null;
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object') {
      const detail = v as Record<string, any>;
      clean[k] = {
        ...detail,
        ...(detail.quantity !== undefined ? { quantity: clampNonNegativeQty(detail.quantity, 0) } : {}),
      };
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

async function validateSingleTransferSourceGuard(db: any, guard: any) {
  if (!guard || !guard.productId) return;
  const requestedQty = Number(guard.requestedQty || 0);
  if (!Number.isFinite(requestedQty) || requestedQty <= 0) return;

  const hasStoreCols = await ensureProductStoreColumns(db);
  const row = hasStoreCols
    ? await db
        .prepare('SELECT id, name, unit, current_stock, store_stock, store_id, store_stocks FROM products WHERE id = ?')
        .bind(guard.productId)
        .first()
    : await db
        .prepare('SELECT id, name, unit, current_stock, store_stock FROM products WHERE id = ?')
        .bind(guard.productId)
        .first();

  if (!row) {
    throw new Error(`Product "${guard.productName || guard.productId}" was not found in database.`);
  }

  const prevHeld = Math.max(0, Number(guard.previousHeldQty || 0));
  let liveAvail = 0;

  if (guard.locationType === 'STORE' && guard.storeId) {
    let parsedStocks: Record<string, number> = {};
    if (hasStoreCols && row.store_stocks) {
      try {
        parsedStocks = JSON.parse(row.store_stocks);
      } catch {
        parsedStocks = {};
      }
    }
    if (guard.storeId in parsedStocks) {
      liveAvail = Math.max(0, Number(parsedStocks[guard.storeId] || 0));
    } else if (!hasStoreCols || Object.keys(parsedStocks).length === 0) {
      liveAvail =
        !row.store_id || row.store_id === guard.storeId
          ? Math.max(0, Number(row.store_stock || 0))
          : 0;
    } else {
      liveAvail = 0;
    }
  } else {
    liveAvail = Math.max(0, Number(row.current_stock || 0));
  }

  const effectiveAvail = Number((liveAvail + prevHeld).toFixed(4));
  if (effectiveAvail < requestedQty - 0.0001) {
    const locName = guard.locationName || 'Source location';
    const unit = row.unit || guard.unit || 'pcs';
    const prodName = row.name || guard.productName || 'Product';
    throw new Error(`${locName} has ${effectiveAvail} ${unit} of "${prodName}", you cannot transfer ${requestedQty}.`);
  }
}

async function validateStockTransferSourceGuards(db: any, guards: any[]) {
  if (!Array.isArray(guards) || guards.length === 0) return;
  for (const guard of guards) {
    await validateSingleTransferSourceGuard(db, guard);
  }
}

async function upsertProduct(db: any, product: any, operation?: string) {
  if (operation === 'UPDATE_PRODUCT' && product._sourceStockGuard) {
    await validateSingleTransferSourceGuard(db, product._sourceStockGuard);
  }

  const hasExplicitStoreStock =
    product.storeStock !== undefined && product.storeStock !== null;
  const currentStock =
    product.storeId && !hasExplicitStoreStock
      ? 0
      : clampNonNegativeQty(product.currentStock, 0);
  const storeStock =
    product.storeId && !hasExplicitStoreStock
      ? clampNonNegativeQty(product.currentStock, 0)
      : clampNonNegativeQty(product.storeStock, 0);

  await db
    .prepare(
      `
    INSERT INTO products (
      id, shop_id, name, sku, barcode, category_id,
      selling_price, proposed_selling_price, purchase_price,
      current_stock, store_stock, min_stock, unit, status, image_url, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      shop_id = excluded.shop_id,
      name = excluded.name,
      sku = excluded.sku,
      barcode = excluded.barcode,
      category_id = excluded.category_id,
      selling_price = excluded.selling_price,
      proposed_selling_price = excluded.proposed_selling_price,
      purchase_price = excluded.purchase_price,
      current_stock = excluded.current_stock,
      store_stock = excluded.store_stock,
      min_stock = excluded.min_stock,
      unit = excluded.unit,
      status = excluded.status,
      image_url = excluded.image_url,
      updated_at = excluded.updated_at
  `
    )
    .bind(
      product.id,
      product.shopId,
      product.name,
      product.sku,
      product.barcode || null,
      product.categoryId || '',
      product.sellingPrice || 0,
      product.proposedSellingPrice || null,
      product.purchasePrice || 0,
      currentStock,
      storeStock,
      product.minStock !== undefined && product.minStock !== null ? clampNonNegativeQty(product.minStock, 0) : 0,
      product.unit || 'pcs',
      product.status || 'ACTIVE',
      product.imageUrl || product.image_url || null,
      product.createdAt || new Date().toISOString(),
      product.updatedAt || new Date().toISOString()
    )
    .run();

  // Safely persist per-store stock breakdown & metadata when columns exist / can be added
  try {
    const canPersistStoreCols = await ensureProductStoreColumns(db);
    if (canPersistStoreCols) {
      const storeIdVal = product.storeId || product.store_id || null;
      const sanitizedStocks = sanitizeStoreStocksObject(product.storeStocks ?? product.store_stocks);
      const storeStocksJson = sanitizedStocks ? JSON.stringify(sanitizedStocks) : null;
      const sanitizedDetails = sanitizeStoreDetailsObject(product.storeDetails ?? product.store_details);
      const storeDetailsJson = sanitizedDetails ? JSON.stringify(sanitizedDetails) : null;
      const variationVal = product.variation || null;
      const customFieldsJson = product.customFields
        ? JSON.stringify(product.customFields)
        : product.custom_fields
          ? typeof product.custom_fields === 'string'
            ? product.custom_fields
            : JSON.stringify(product.custom_fields)
          : null;

      await db
        .prepare(
          `UPDATE products
           SET store_id = ?, store_stocks = ?, store_details = ?, variation = ?, custom_fields = ?
           WHERE id = ?`
        )
        .bind(
          storeIdVal,
          storeStocksJson,
          storeDetailsJson,
          variationVal,
          customFieldsJson,
          product.id
        )
        .run();
    }
  } catch (metaErr: any) {
    console.warn('[Push] Optional store metadata update skipped:', metaErr?.message || metaErr);
  }

  if (
    operation === 'CREATE_PRODUCT' &&
    product.storeId &&
    currentStock === 0 &&
    storeStock > 0 &&
    !product._hasInitialMovement
  ) {
    const existingInit = await db
      .prepare(
        "SELECT id FROM inventory_movements WHERE product_id = ? AND type IN ('INITIAL_STOCK', 'ADJUSTMENT') LIMIT 1"
      )
      .bind(product.id)
      .first();
    if (!existingInit) {
      await db
        .prepare(
          `
        INSERT INTO inventory_movements (
          id, shop_id, shop_name, product_id, product_name, store_id,
          previous_qty, change_qty, new_qty, type, reason, 
          user_id, user_name, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `
        )
        .bind(
          `init-mov-${product.id}`,
          product.shopId,
          null,
          product.id,
          product.name,
          product.storeId,
          0,
          storeStock,
          storeStock,
          'INITIAL_STOCK',
          'Product added directly to store',
          product.createdByUserId || 'system',
          'System',
          product.createdAt || new Date().toISOString()
        )
        .run();
    }
  }

  if (
    product.images &&
    Array.isArray(product.images) &&
    product.images.length > 0
  ) {
    for (let i = 0; i < product.images.length; i++) {
      const img = product.images[i];
      await db
        .prepare(
          `
        INSERT INTO product_images (
          image_id, product_id, image_order, version, r2_key,
          filename, mime_type, file_size, width, height, hash,
          sync_status, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(image_id) DO UPDATE SET
          image_order = excluded.image_order,
          version = excluded.version,
          r2_key = excluded.r2_key,
          filename = excluded.filename,
          mime_type = excluded.mime_type,
          file_size = excluded.file_size,
          sync_status = excluded.sync_status,
          updated_at = excluded.updated_at
      `
        )
        .bind(
          img.imageId || crypto.randomUUID(),
          product.id,
          img.imageOrder !== undefined ? img.imageOrder : i,
          img.version || 1,
          img.dataUrl || img.thumbnailUrl || img.r2_key || null,
          img.filename || null,
          img.mimeType || 'image/jpeg',
          img.fileSize || 0,
          img.width || null,
          img.height || null,
          img.hash || null,
          img.syncStatus || 'SYNCED',
          img.createdAt || new Date().toISOString(),
          img.updatedAt || new Date().toISOString()
        )
        .run();
    }
  }

  if (
    product._productAudit &&
    Array.isArray(product._productAudit.changes) &&
    product._productAudit.changes.length > 0
  ) {
    try {
      await insertProductAuditLog(db, product._productAudit);
    } catch (auditErr: any) {
      console.warn('[Push] Product audit log insert skipped:', auditErr?.message || auditErr);
    }
  }
}

async function upsertCategory(db: any, category: any) {
  await db
    .prepare(
      `
    INSERT INTO categories (id, shop_id, name, icon, color, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      shop_id = excluded.shop_id,
      name = excluded.name,
      icon = excluded.icon,
      color = excluded.color,
      status = excluded.status,
      updated_at = excluded.updated_at
  `
    )
    .bind(
      category.id,
      category.shopId,
      category.name,
      category.icon || null,
      category.color || null,
      category.status || 'ACTIVE',
      category.createdAt || new Date().toISOString(),
      category.updatedAt || new Date().toISOString()
    )
    .run();
}

// ──────────────────────────────────────────────────────────
// SALES
// ──────────────────────────────────────────────────────────

let salesColsChecked = false;
let hasSalesAssistantCol = false;
let hasSalesSaleDateCol = false;

async function ensureSalesExtendedColumns(
  db: any
): Promise<{ hasAssistantName: boolean; hasSaleDate: boolean }> {
  if (salesColsChecked) {
    return { hasAssistantName: hasSalesAssistantCol, hasSaleDate: hasSalesSaleDateCol };
  }
  salesColsChecked = true;
  try {
    const info = await db.prepare('PRAGMA table_info(sales)').all();
    const cols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    if (!cols.has('assistant_name')) {
      try {
        await db.prepare('ALTER TABLE sales ADD COLUMN assistant_name TEXT').run();
        hasSalesAssistantCol = true;
      } catch {
        hasSalesAssistantCol = false;
      }
    } else {
      hasSalesAssistantCol = true;
    }

    if (!cols.has('sale_date')) {
      try {
        await db.prepare('ALTER TABLE sales ADD COLUMN sale_date TEXT').run();
        hasSalesSaleDateCol = true;
      } catch {
        hasSalesSaleDateCol = false;
      }
    } else {
      hasSalesSaleDateCol = true;
    }
  } catch {
    hasSalesAssistantCol = false;
    hasSalesSaleDateCol = false;
  }
  return { hasAssistantName: hasSalesAssistantCol, hasSaleDate: hasSalesSaleDateCol };
}

let saleEditReqColsChecked = false;
let hasSaleEditReqDateCols = false;

async function ensureSaleEditRequestsExtendedColumns(db: any): Promise<boolean> {
  if (saleEditReqColsChecked) return hasSaleEditReqDateCols;
  saleEditReqColsChecked = true;
  try {
    const info = await db.prepare('PRAGMA table_info(sale_edit_requests)').all();
    const cols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    if (!cols.has('original_sale_date')) {
      await db.prepare('ALTER TABLE sale_edit_requests ADD COLUMN original_sale_date TEXT').run();
    }
    if (!cols.has('new_sale_date')) {
      await db.prepare('ALTER TABLE sale_edit_requests ADD COLUMN new_sale_date TEXT').run();
    }
    hasSaleEditReqDateCols = true;
  } catch {
    hasSaleEditReqDateCols = false;
  }
  return hasSaleEditReqDateCols;
}

async function insertMovementOnly(db: any, movement: any) {
  if (!movement || !movement.productId) return;
  await db
    .prepare(
      `
    INSERT INTO inventory_movements (
      id, shop_id, shop_name, store_id, product_id, product_name,
      previous_qty, change_qty, new_qty, type, reason, cost_value,
      reference_id, user_id, user_name, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `
    )
    .bind(
      movement.id || crypto.randomUUID(),
      movement.shopId || '',
      movement.shopName || null,
      movement.storeId || null,
      movement.productId,
      movement.productName || 'Product',
      Number(movement.previousQty ?? 0),
      Number(movement.changeQty ?? 0),
      Number(movement.newQty ?? 0),
      movement.type || 'ADJUSTMENT',
      movement.reason || '',
      movement.costValue !== undefined && movement.costValue !== null
        ? Number(movement.costValue)
        : null,
      movement.referenceId || null,
      movement.userId || 'system',
      movement.userName || 'Staff',
      movement.createdAt || new Date().toISOString()
    )
    .run();
}

async function syncShopFloorStoreStocksMap(
  db: any,
  productId: string,
  shopId: string | null | undefined,
  nextFloorQty: number,
  nowIso: string
) {
  if (!shopId) return;
  try {
    const hasStoreCols = await ensureProductStoreColumns(db);
    if (!hasStoreCols) return;
    const floorRows = await db
      .prepare('SELECT id, name FROM stores WHERE shop_id = ? AND is_shop_floor = 1')
      .bind(shopId)
      .all();
    const floorStores = floorRows?.results || [];
    if (floorStores.length === 0) return;

    const prodRow = await db
      .prepare('SELECT store_stocks, store_details FROM products WHERE id = ?')
      .bind(productId)
      .first();
    if (!prodRow) return;

    let storeStocks: Record<string, number> = {};
    let storeDetails: Record<string, any> = {};
    try {
      if (prodRow.store_stocks) storeStocks = JSON.parse(prodRow.store_stocks);
    } catch {
      storeStocks = {};
    }
    try {
      if (prodRow.store_details) storeDetails = JSON.parse(prodRow.store_details);
    } catch {
      storeDetails = {};
    }

    let touched = false;
    for (const fl of floorStores) {
      if (fl.id in storeStocks) {
        storeStocks[fl.id] = nextFloorQty;
        touched = true;
      }
      if (fl.id in storeDetails) {
        storeDetails[fl.id] = {
          ...(storeDetails[fl.id] || {}),
          storeId: fl.id,
          storeName: storeDetails[fl.id]?.storeName || fl.name,
          quantity: nextFloorQty,
        };
        touched = true;
      }
    }

    if (touched) {
      await db
        .prepare(
          'UPDATE products SET store_stocks = ?, store_details = ?, updated_at = ? WHERE id = ?'
        )
        .bind(JSON.stringify(storeStocks), JSON.stringify(storeDetails), nowIso, productId)
        .run();
    }
  } catch {
    // Non-blocking optional floor map sync
  }
}

async function applyWarehouseStoreStockDelta(
  db: any,
  params: {
    productId: string;
    shopId?: string | null;
    storeId: string;
    storeName?: string | null;
    deltaQty: number;
    unitCost?: number;
    sellingPrice?: number | null;
    nowIso: string;
  }
): Promise<{ prevStoreQty: number; nextStoreQty: number }> {
  const { productId, shopId, storeId, storeName, deltaQty, unitCost, sellingPrice, nowIso } = params;
  const hasStoreCols = await ensureProductStoreColumns(db);

  const product = hasStoreCols
    ? await db
        .prepare(
          'SELECT current_stock, store_stock, store_id, purchase_price, selling_price, store_stocks, store_details, shop_id FROM products WHERE id = ?'
        )
        .bind(productId)
        .first()
    : await db
        .prepare(
          'SELECT current_stock, store_stock, purchase_price, selling_price, shop_id FROM products WHERE id = ?'
        )
        .bind(productId)
        .first();

  if (!product) {
    return { prevStoreQty: 0, nextStoreQty: 0 };
  }

  const effectiveShopId = shopId || product.shop_id;
  let floorIds = new Set<string>();
  let shopWarehouseIds: string[] = [];
  let resolvedStoreName = storeName || '';
  try {
    const storeRows = await db
      .prepare('SELECT id, name, is_shop_floor, shop_id FROM stores WHERE shop_id = ?')
      .bind(effectiveShopId)
      .all();
    for (const r of storeRows?.results || []) {
      if (Number(r.is_shop_floor) === 1) {
        floorIds.add(String(r.id));
      } else {
        shopWarehouseIds.push(String(r.id));
      }
      if (String(r.id) === storeId && r.name) {
        resolvedStoreName = resolvedStoreName || String(r.name);
      }
    }
  } catch {
    floorIds = new Set<string>();
  }

  let storeStocks: Record<string, number> = {};
  let storeDetails: Record<string, any> = {};
  if (hasStoreCols) {
    try {
      if (product.store_stocks) storeStocks = JSON.parse(product.store_stocks);
    } catch {
      storeStocks = {};
    }
    try {
      if (product.store_details) storeDetails = JSON.parse(product.store_details);
    } catch {
      storeDetails = {};
    }
  }

  const mappedWarehouseSum = Object.entries(storeStocks).reduce(
    (sum, [sid, q]) => (floorIds.has(sid) ? sum : sum + Math.max(0, Number(q || 0))),
    0
  );
  const legacyStoreStock = Math.max(0, Number(product.store_stock || 0));
  if (mappedWarehouseSum === 0 && legacyStoreStock > 0 && shopWarehouseIds.length > 0) {
    const legacyId =
      product.store_id && shopWarehouseIds.includes(product.store_id)
        ? product.store_id
        : shopWarehouseIds[0];
    storeStocks[legacyId] = legacyStoreStock;
  }

  const prevStoreQty =
    hasStoreCols && (storeId in storeStocks || mappedWarehouseSum > 0)
      ? Math.max(0, Number(storeStocks[storeId] ?? 0))
      : legacyStoreStock;

  const nextStoreQty = Number(Math.max(0, prevStoreQty + deltaQty).toFixed(4));
  storeStocks[storeId] = nextStoreQty;

  const prevDetail = storeDetails[storeId] || {};
  const finalBuy =
    unitCost !== undefined && Number.isFinite(unitCost)
      ? Number(unitCost.toFixed(2))
      : Number(product.purchase_price || 0);
  const hasSell =
    sellingPrice !== undefined &&
    sellingPrice !== null &&
    String(sellingPrice).trim() !== '' &&
    Number.isFinite(Number(sellingPrice)) &&
    Number(sellingPrice) >= 0;
  const finalSell = hasSell
    ? Number(Number(sellingPrice).toFixed(2))
    : Number(product.selling_price || 0);

  storeDetails[storeId] = {
    ...prevDetail,
    storeId,
    storeName: resolvedStoreName || prevDetail.storeName || 'Store',
    quantity: nextStoreQty,
    unitPurchasePrice: finalBuy,
    unitSellingPrice: finalSell,
  };

  const totalWarehouseStock = Number(
    Object.entries(storeStocks)
      .reduce((sum, [sid, q]) => (floorIds.has(sid) ? sum : sum + Math.max(0, Number(q || 0))), 0)
      .toFixed(4)
  );

  if (hasStoreCols) {
    const primaryStoreId =
      product.store_id && !floorIds.has(product.store_id) ? product.store_id : storeId;
    await db
      .prepare(
        `UPDATE products SET store_stock = ?, store_id = COALESCE(store_id, ?), store_stocks = ?, store_details = ?, purchase_price = ?, selling_price = ?, updated_at = ? WHERE id = ?`
      )
      .bind(
        totalWarehouseStock,
        primaryStoreId,
        JSON.stringify(storeStocks),
        JSON.stringify(storeDetails),
        finalBuy,
        finalSell,
        nowIso,
        productId
      )
      .run();
  } else {
    await db
      .prepare(
        `UPDATE products SET store_stock = ?, purchase_price = ?, selling_price = ?, updated_at = ? WHERE id = ?`
      )
      .bind(nextStoreQty, finalBuy, finalSell, nowIso, productId)
      .run();
  }

  return { prevStoreQty, nextStoreQty };
}

async function validateSaleItemsStockAvailability(
  db: any,
  shopName: string | null | undefined,
  items: Array<{ productId?: string; productName?: string; quantity?: number }>
) {
  const requestedByProd = new Map<string, { qty: number; name: string }>();
  for (const item of items || []) {
    if (!item?.productId) continue;
    const qty = Number(item.quantity || 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const prev = requestedByProd.get(item.productId);
    requestedByProd.set(item.productId, {
      qty: Number(((prev?.qty || 0) + qty).toFixed(4)),
      name: item.productName || prev?.name || 'Product',
    });
  }

  for (const [productId, req] of requestedByProd.entries()) {
    const prodRow = await db
      .prepare('SELECT name, current_stock, unit FROM products WHERE id = ?')
      .bind(productId)
      .first();
    if (!prodRow) continue;
    const rawStock = Number(prodRow.current_stock || 0);
    const avail = Math.max(0, rawStock);
    if (avail < req.qty - 0.0001) {
      const unit = prodRow.unit || 'pcs';
      const pName = prodRow.name || req.name;
      throw new Error(
        rawStock < 0
          ? `${shopName || 'Shop'} has 0 ${unit} available for "${pName}" (DB shows ${rawStock}), you cannot sell ${req.qty}.`
          : `${shopName || 'Shop'} has ${avail} ${unit} of "${pName}", you cannot sell ${req.qty}.`
      );
    }
  }
}

async function validateSaleEditStockAvailability(
  db: any,
  shopName: string | null | undefined,
  oldItems: Array<{ productId?: string; productName?: string; quantity?: number }>,
  newItems: Array<{ productId?: string; productName?: string; quantity?: number }>
) {
  const oldQtyByProd = new Map<string, number>();
  const newQtyByProd = new Map<string, { qty: number; name: string }>();

  for (const oi of oldItems || []) {
    if (!oi?.productId) continue;
    oldQtyByProd.set(oi.productId, Number(((oldQtyByProd.get(oi.productId) || 0) + Number(oi.quantity || 0)).toFixed(4)));
  }
  for (const ni of newItems || []) {
    if (!ni?.productId) continue;
    const prev = newQtyByProd.get(ni.productId);
    newQtyByProd.set(ni.productId, {
      qty: Number(((prev?.qty || 0) + Number(ni.quantity || 0)).toFixed(4)),
      name: ni.productName || prev?.name || 'Product',
    });
  }

  for (const [productId, info] of newQtyByProd.entries()) {
    const oldQty = oldQtyByProd.get(productId) || 0;
    const additionalNeeded = Number((info.qty - oldQty).toFixed(4));
    if (additionalNeeded <= 0.0001) continue;

    const prodRow = await db
      .prepare('SELECT name, current_stock, unit FROM products WHERE id = ?')
      .bind(productId)
      .first();
    if (!prodRow) continue;

    const rawStock = Number(prodRow.current_stock || 0);
    const avail = Math.max(0, rawStock);
    if (avail < additionalNeeded - 0.0001) {
      const unit = prodRow.unit || 'pcs';
      const pName = prodRow.name || info.name;
      throw new Error(
        `${shopName || 'Shop'} has ${avail} ${unit} of "${pName}"${rawStock < 0 ? ` (DB shows ${rawStock})` : ''}, you cannot add ${additionalNeeded} more to this sale.`
      );
    }
  }
}

async function applySaleItemsStockDelta(
  db: any,
  params: {
    saleId: string;
    shopId?: string | null;
    shopName?: string | null;
    receiptNumber?: string | null;
    oldItems: Array<{ productId: string; productName?: string; quantity: number; purchasePrice?: number }>;
    newItems: Array<{ productId: string; productName?: string; quantity: number; purchasePrice?: number }>;
    userId?: string | null;
    userName?: string | null;
    reason?: string | null;
    movementIdPrefix: string;
    nowIso: string;
  }
) {
  const {
    saleId,
    shopId,
    shopName,
    receiptNumber,
    oldItems,
    newItems,
    userId,
    userName,
    reason,
    movementIdPrefix,
    nowIso,
  } = params;

  const oldQtyByProd = new Map<string, number>();
  const newQtyByProd = new Map<string, number>();
  const metaByProd = new Map<string, { name: string; cost: number }>();

  for (const oi of oldItems) {
    if (!oi.productId) continue;
    oldQtyByProd.set(oi.productId, (oldQtyByProd.get(oi.productId) || 0) + Number(oi.quantity || 0));
    if (oi.productName || oi.purchasePrice !== undefined) {
      metaByProd.set(oi.productId, {
        name: oi.productName || metaByProd.get(oi.productId)?.name || 'Product',
        cost: Number(oi.purchasePrice ?? metaByProd.get(oi.productId)?.cost ?? 0),
      });
    }
  }

  for (const ni of newItems) {
    if (!ni.productId) continue;
    newQtyByProd.set(ni.productId, (newQtyByProd.get(ni.productId) || 0) + Number(ni.quantity || 0));
    metaByProd.set(ni.productId, {
      name: ni.productName || metaByProd.get(ni.productId)?.name || 'Product',
      cost: Number(ni.purchasePrice ?? metaByProd.get(ni.productId)?.cost ?? 0),
    });
  }

  const allProdIds = new Set<string>([...oldQtyByProd.keys(), ...newQtyByProd.keys()]);
  for (const productId of allProdIds) {
    const oldQty = oldQtyByProd.get(productId) || 0;
    const newQty = newQtyByProd.get(productId) || 0;
    // If sale qty decreased (e.g. 5 -> 3), stock increases by +2; if increased (3 -> 5), stock decreases by -2
    const netStockDelta = Number((oldQty - newQty).toFixed(4));
    if (Math.abs(netStockDelta) <= 0.0001) continue;

    const prodRow = await db
      .prepare('SELECT current_stock, name, shop_id, purchase_price FROM products WHERE id = ?')
      .bind(productId)
      .first();
    if (!prodRow) continue;

    const prevQty = Number(prodRow.current_stock || 0);
    const nextQty = Number(Math.max(0, prevQty + netStockDelta).toFixed(4));

    await db
      .prepare('UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?')
      .bind(nextQty, nowIso, productId)
      .run();

    const effectiveShopId = shopId || prodRow.shop_id || '';
    await syncShopFloorStoreStocksMap(db, productId, effectiveShopId, nextQty, nowIso);

    const meta = metaByProd.get(productId);
    const unitCost = meta?.cost || Number(prodRow.purchase_price || 0);
    await insertMovementOnly(db, {
      id: `${movementIdPrefix}-${productId}`,
      shopId: effectiveShopId,
      shopName: shopName || null,
      productId,
      productName: meta?.name || prodRow.name || 'Product',
      previousQty: prevQty,
      changeQty: Number((nextQty - prevQty).toFixed(4)),
      newQty: nextQty,
      type: 'CORRECTION',
      reason: reason || `Sale Edit ${receiptNumber || saleId}`,
      costValue: Number((Math.abs(nextQty - prevQty) * unitCost).toFixed(2)),
      referenceId: saleId,
      userId: userId || 'system',
      userName: userName || 'Staff',
      createdAt: nowIso,
    });
  }
}

async function createSale(db: any, sale: any) {
  const now = new Date().toISOString();
  const existingSale = await db
    .prepare('SELECT id FROM sales WHERE id = ?')
    .bind(sale.id)
    .first();

  const items = sale.items || [];
  const skipStockDeduction = Boolean(sale.skipStockDeduction);
  if (!existingSale && !skipStockDeduction) {
    await validateSaleItemsStockAvailability(db, sale.shopName, items);
  }

  const { hasAssistantName, hasSaleDate } = await ensureSalesExtendedColumns(db);
  const resolvedSaleDate =
    sale.saleDate ||
    (sale.createdAt ? String(sale.createdAt).slice(0, 10) : now.slice(0, 10));

  if (hasAssistantName && hasSaleDate) {
    await db
      .prepare(
        `
      INSERT INTO sales (
        id, receipt_number, shop_id, shop_name, seller_id, seller_name, assistant_name,
        subtotal, discount, tax, total, cost_of_goods, gross_profit,
        payment_method, amount_received, change, status, notes, sale_date, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        sale.id,
        sale.receiptNumber,
        sale.shopId,
        sale.shopName || null,
        sale.sellerId,
        sale.sellerName,
        sale.assistantName || null,
        sale.subtotal || 0,
        sale.discount || 0,
        sale.tax || 0,
        sale.total || 0,
        sale.costOfGoods || 0,
        sale.grossProfit || 0,
        sale.paymentMethod,
        sale.amountReceived || 0,
        sale.change || 0,
        sale.status || 'COMPLETED',
        sale.notes || null,
        resolvedSaleDate,
        sale.createdAt || now,
        now
      )
      .run();
  } else if (hasAssistantName) {
    await db
      .prepare(
        `
      INSERT INTO sales (
        id, receipt_number, shop_id, shop_name, seller_id, seller_name, assistant_name,
        subtotal, discount, tax, total, cost_of_goods, gross_profit,
        payment_method, amount_received, change, status, notes, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        sale.id,
        sale.receiptNumber,
        sale.shopId,
        sale.shopName || null,
        sale.sellerId,
        sale.sellerName,
        sale.assistantName || null,
        sale.subtotal || 0,
        sale.discount || 0,
        sale.tax || 0,
        sale.total || 0,
        sale.costOfGoods || 0,
        sale.grossProfit || 0,
        sale.paymentMethod,
        sale.amountReceived || 0,
        sale.change || 0,
        sale.status || 'COMPLETED',
        sale.notes || null,
        sale.createdAt || now,
        now
      )
      .run();
  } else if (hasSaleDate) {
    await db
      .prepare(
        `
      INSERT INTO sales (
        id, receipt_number, shop_id, shop_name, seller_id, seller_name,
        subtotal, discount, tax, total, cost_of_goods, gross_profit,
        payment_method, amount_received, change, status, notes, sale_date, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        sale.id,
        sale.receiptNumber,
        sale.shopId,
        sale.shopName || null,
        sale.sellerId,
        sale.sellerName,
        sale.subtotal || 0,
        sale.discount || 0,
        sale.tax || 0,
        sale.total || 0,
        sale.costOfGoods || 0,
        sale.grossProfit || 0,
        sale.paymentMethod,
        sale.amountReceived || 0,
        sale.change || 0,
        sale.status || 'COMPLETED',
        sale.notes || null,
        resolvedSaleDate,
        sale.createdAt || now,
        now
      )
      .run();
  } else {
    await db
      .prepare(
        `
      INSERT INTO sales (
        id, receipt_number, shop_id, shop_name, seller_id, seller_name,
        subtotal, discount, tax, total, cost_of_goods, gross_profit,
        payment_method, amount_received, change, status, notes, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        sale.id,
        sale.receiptNumber,
        sale.shopId,
        sale.shopName || null,
        sale.sellerId,
        sale.sellerName,
        sale.subtotal || 0,
        sale.discount || 0,
        sale.tax || 0,
        sale.total || 0,
        sale.costOfGoods || 0,
        sale.grossProfit || 0,
        sale.paymentMethod,
        sale.amountReceived || 0,
        sale.change || 0,
        sale.status || 'COMPLETED',
        sale.notes || null,
        sale.createdAt || now,
        now
      )
      .run();
  }

  const runningStock = new Map<string, number>();
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const itemId = item.id || `${sale.id}-item-${idx}`;
    await db
      .prepare(
        `
      INSERT INTO sale_items (
        id, sale_id, shop_id, product_id, product_name, sku,
        unit_price, purchase_price, quantity, discount, total,
        reference_price, reference_type
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        itemId,
        sale.id,
        item.shopId || sale.shopId,
        item.productId,
        item.productName,
        item.sku,
        item.unitPrice || 0,
        item.purchasePrice || 0,
        item.quantity || 0,
        item.discount || 0,
        item.total || 0,
        item.referencePrice ?? null,
        item.referenceType ?? null
      )
      .run();

    // Only deduct stock & record movement once per sale (prevents retry double-deduction
    // and skips deduction when sale is settled from an already-deducted stock loan)
    if (!existingSale && !skipStockDeduction && item.productId && Number(item.quantity || 0) > 0) {
      let prevQty: number;
      if (runningStock.has(item.productId)) {
        prevQty = runningStock.get(item.productId)!;
      } else {
        const prodRow = await db
          .prepare('SELECT current_stock FROM products WHERE id = ?')
          .bind(item.productId)
          .first();
        prevQty = Number(prodRow?.current_stock ?? 0);
      }
      const soldQty = Number(item.quantity || 0);
      const nextQty = Number((prevQty - soldQty).toFixed(4));
      runningStock.set(item.productId, nextQty);

      await db
        .prepare(`UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?`)
        .bind(nextQty, now, item.productId)
        .run();

      await syncShopFloorStoreStocksMap(db, item.productId, item.shopId || sale.shopId, nextQty, now);

      await insertMovementOnly(db, {
        id: `sale-mov-${sale.id}-${item.id || idx}`,
        shopId: item.shopId || sale.shopId,
        shopName: sale.shopName || null,
        productId: item.productId,
        productName: item.productName || 'Product',
        previousQty: prevQty,
        changeQty: -soldQty,
        newQty: nextQty,
        type: 'SALE',
        reason: `Sale ${sale.receiptNumber || sale.id} (${sale.sellerName || 'Seller'})`,
        costValue: Number((soldQty * Number(item.purchasePrice || 0)).toFixed(2)),
        referenceId: sale.id,
        userId: sale.sellerId || 'system',
        userName: sale.sellerName || 'Seller',
        createdAt: sale.createdAt || now,
      });
    }
  }
}

async function updateSale(db: any, sale: any) {
  console.log('[updateSale] Updating sale:', sale.id);
  const now = new Date().toISOString();

  const existingSale = await db
    .prepare('SELECT shop_id, shop_name, receipt_number, seller_id, seller_name FROM sales WHERE id = ?')
    .bind(sale.id)
    .first();

  const oldSaleItemsRes = await db
    .prepare('SELECT product_id, product_name, quantity, purchase_price FROM sale_items WHERE sale_id = ?')
    .bind(sale.id)
    .all();
  const oldItems = (oldSaleItemsRes?.results || []).map((row: any) => ({
    productId: row.product_id,
    productName: row.product_name,
    quantity: Number(row.quantity || 0),
    purchasePrice: Number(row.purchase_price || 0),
  }));

  const newItems = sale.items || [];
  await validateSaleEditStockAvailability(
    db,
    sale.shopName || existingSale?.shop_name,
    oldItems,
    newItems
  );

  await db.prepare('DELETE FROM sale_items WHERE sale_id = ?').bind(sale.id).run();

  const { hasSaleDate } = await ensureSalesExtendedColumns(db);
  if (hasSaleDate) {
    await db
      .prepare(
        `
      UPDATE sales SET
        subtotal = ?, discount = ?, total = ?, cost_of_goods = ?, gross_profit = ?,
        amount_received = ?, change = ?, notes = ?,
        sale_date = ?,
        updated_at = ?
      WHERE id = ?
    `
      )
      .bind(
        sale.subtotal || 0,
        sale.discount || 0,
        sale.total || 0,
        sale.costOfGoods || 0,
        sale.grossProfit || 0,
        sale.amountReceived || 0,
        sale.change || 0,
        sale.notes || null,
        sale.saleDate || (sale.createdAt ? String(sale.createdAt).slice(0, 10) : null),
        now,
        sale.id
      )
      .run();
  } else {
    await db
      .prepare(
        `
      UPDATE sales SET
        subtotal = ?, discount = ?, total = ?, cost_of_goods = ?, gross_profit = ?,
        amount_received = ?, change = ?, notes = ?,
        updated_at = ?
      WHERE id = ?
    `
      )
      .bind(
        sale.subtotal || 0,
        sale.discount || 0,
        sale.total || 0,
        sale.costOfGoods || 0,
        sale.grossProfit || 0,
        sale.amountReceived || 0,
        sale.change || 0,
        sale.notes || null,
        now,
        sale.id
      )
      .run();
  }

  for (const item of newItems) {
    await db
      .prepare(
        `
      INSERT INTO sale_items (
        id, sale_id, shop_id, product_id, product_name, sku,
        unit_price, purchase_price, quantity, discount, total,
        reference_price, reference_type
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        item.id || crypto.randomUUID(),
        sale.id,
        item.shopId || sale.shopId,
        item.productId,
        item.productName,
        item.sku,
        item.unitPrice || 0,
        item.purchasePrice || 0,
        item.quantity || 0,
        item.discount || 0,
        item.total || 0,
        item.referencePrice ?? null,
        item.referenceType ?? null
      )
      .run();
  }


  await applySaleItemsStockDelta(db, {
    saleId: sale.id,
    shopId: sale.shopId || existingSale?.shop_id,
    shopName: sale.shopName || existingSale?.shop_name,
    receiptNumber: sale.receiptNumber || existingSale?.receipt_number,
    oldItems,
    newItems,
    userId: sale.editedByUserId || sale.sellerId || existingSale?.seller_id || 'system',
    userName: sale.editedByName || sale.sellerName || existingSale?.seller_name || 'Admin',
    reason: `Sale Edit ${sale.receiptNumber || existingSale?.receipt_number || sale.id}`,
    movementIdPrefix: `saleedit-${sale.id}-${now}`,
    nowIso: now,
  });
}

async function voidSale(db: any, payload: any) {
  const saleId = payload.saleId || payload.id;
  const now = payload.voidedAt || new Date().toISOString();

  const existingSale = await db
    .prepare('SELECT id, status, shop_id, shop_name, receipt_number FROM sales WHERE id = ?')
    .bind(saleId)
    .first();

  // Only restock once when transitioning from non-VOIDED to VOIDED
  if (!existingSale || existingSale.status !== 'VOIDED') {
    const saleItems = await db
      .prepare('SELECT product_id, product_name, quantity, purchase_price FROM sale_items WHERE sale_id = ?')
      .bind(saleId)
      .all();

    const runningStock = new Map<string, number>();
    const results = saleItems?.results || [];
    for (let idx = 0; idx < results.length; idx++) {
      const item = results[idx];
      if (!item.product_id || Number(item.quantity || 0) <= 0) continue;

      let prevQty: number;
      if (runningStock.has(item.product_id)) {
        prevQty = runningStock.get(item.product_id)!;
      } else {
        const prodRow = await db
          .prepare('SELECT current_stock FROM products WHERE id = ?')
          .bind(item.product_id)
          .first();
        prevQty = Number(prodRow?.current_stock ?? 0);
      }
      const restockQty = Number(item.quantity || 0);
      const nextQty = Number((prevQty + restockQty).toFixed(4));
      runningStock.set(item.product_id, nextQty);

      await db
        .prepare(`UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?`)
        .bind(nextQty, now, item.product_id)
        .run();

      await syncShopFloorStoreStocksMap(db, item.product_id, existingSale?.shop_id, nextQty, now);

      await insertMovementOnly(db, {
        id: `void-mov-${saleId}-${item.product_id}-${idx}`,
        shopId: existingSale?.shop_id || '',
        shopName: existingSale?.shop_name || null,
        productId: item.product_id,
        productName: item.product_name || 'Product',
        previousQty: prevQty,
        changeQty: restockQty,
        newQty: nextQty,
        type: 'VOID_RETURN',
        reason: `Restocked from voided sale ${existingSale?.receipt_number || saleId}: ${payload.voidReason || ''}`,
        costValue: Number((restockQty * Number(item.purchase_price || 0)).toFixed(2)),
        referenceId: saleId,
        userId: payload.voidedByUserId || 'system',
        userName: payload.voidedBy || 'Admin',
        createdAt: now,
      });
    }
  }

  await db
    .prepare(
      `
    UPDATE sales SET
      status = 'VOIDED', void_reason = ?, voided_at = ?, voided_by = ?, updated_at = ?
    WHERE id = ?
  `
    )
    .bind(
      payload.voidReason || '',
      now,
      payload.voidedBy || '',
      new Date().toISOString(),
      saleId
    )
    .run();
}

let saleReturnSchemaReady = false;

async function ensureSaleReturnsSchema(db: any): Promise<void> {
  if (saleReturnSchemaReady) return;
  try {
    await db
      .prepare(
        `
        CREATE TABLE IF NOT EXISTS sale_returns (
          id TEXT PRIMARY KEY,
          return_number TEXT NOT NULL,
          sale_id TEXT NOT NULL,
          receipt_number TEXT,
          shop_id TEXT NOT NULL,
          shop_name TEXT,
          seller_id TEXT,
          seller_name TEXT,
          return_type TEXT NOT NULL DEFAULT 'PARTIAL',
          payment_method TEXT,
          total_return_qty REAL DEFAULT 0,
          total_return_amount REAL DEFAULT 0,
          total_cost_value REAL DEFAULT 0,
          total_profit_reversed REAL DEFAULT 0,
          reason TEXT,
          returned_by_user_id TEXT,
          returned_by_name TEXT,
          return_date TEXT,
          created_at TEXT NOT NULL,
          last_synced_at TEXT
        )
      `
      )
      .run();

    await db
      .prepare(
        `
        CREATE TABLE IF NOT EXISTS sale_return_items (
          id TEXT PRIMARY KEY,
          return_id TEXT NOT NULL,
          sale_item_id TEXT,
          product_id TEXT NOT NULL,
          product_name TEXT,
          sku TEXT,
          original_qty REAL DEFAULT 0,
          return_qty REAL DEFAULT 0,
          remaining_qty REAL DEFAULT 0,
          unit_price REAL DEFAULT 0,
          purchase_price REAL DEFAULT 0,
          discount_share REAL DEFAULT 0,
          return_total REAL DEFAULT 0
        )
      `
      )
      .run();
    saleReturnSchemaReady = true;
  } catch (err) {
    console.warn('[Push] ensureSaleReturnsSchema warning:', err);
  }
}

async function createSaleReturn(db: any, ret: any) {
  if (!ret?.id || !ret?.saleId) {
    throw new Error('Invalid sale return payload: missing id or saleId.');
  }
  const cleanReason = String(ret.reason || '').trim();
  if (!cleanReason) {
    throw new Error('A return reason is required.');
  }

  await ensureSaleReturnsSchema(db);
  const nowIso = new Date().toISOString();
  const createdAt = ret.createdAt || nowIso;

  // Idempotency guard so retries never double-restore stock
  const existingRet = await db
    .prepare('SELECT id FROM sale_returns WHERE id = ?')
    .bind(ret.id)
    .first();
  if (existingRet) {
    return {};
  }

  const existingSale = await db
    .prepare('SELECT * FROM sales WHERE id = ?')
    .bind(ret.saleId)
    .first();
  if (!existingSale) {
    throw new Error('Original sale was not found in database.');
  }
  if (existingSale.status === 'VOIDED') {
    throw new Error('This sale has already been voided or fully returned.');
  }

  const dbItemsRes = await db
    .prepare('SELECT * FROM sale_items WHERE sale_id = ?')
    .bind(ret.saleId)
    .all();
  const dbItems: any[] = dbItemsRes?.results || [];
  if (dbItems.length === 0) {
    throw new Error('No line items found for this sale.');
  }

  const requestedItems: any[] = Array.isArray(ret.items) ? ret.items : [];
  if (requestedItems.length === 0) {
    throw new Error('Select at least one product to return.');
  }

  const reqBySaleItemId = new Map<string, number>();
  const reqByProductId = new Map<string, number>();
  for (const rItem of requestedItems) {
    const qty = Number(rItem?.returnQty || 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    if (rItem.saleItemId) {
      reqBySaleItemId.set(
        String(rItem.saleItemId),
        Number(((reqBySaleItemId.get(String(rItem.saleItemId)) || 0) + qty).toFixed(4))
      );
    } else if (rItem.productId) {
      reqByProductId.set(
        String(rItem.productId),
        Number(((reqByProductId.get(String(rItem.productId)) || 0) + qty).toFixed(4))
      );
    }
  }

  const returnItemsToInsert: any[] = [];
  const remainingSaleItems: any[] = [];
  let totalReturnQty = 0;
  let totalReturnItemSubtotal = 0;
  let totalReturnCost = 0;
  let remainingSubtotal = 0;
  let remainingCost = 0;

  for (const dbItem of dbItems) {
    const originalQty = Number(dbItem.quantity || 0);
    if (originalQty <= 0) continue;

    let rawReturnQty = 0;
    if (reqBySaleItemId.has(String(dbItem.id))) {
      rawReturnQty = reqBySaleItemId.get(String(dbItem.id)) || 0;
      reqBySaleItemId.delete(String(dbItem.id));
    } else if (reqByProductId.has(String(dbItem.product_id))) {
      const pool = reqByProductId.get(String(dbItem.product_id)) || 0;
      rawReturnQty = Math.min(pool, originalQty);
      const leftover = Number((pool - rawReturnQty).toFixed(4));
      if (leftover > 0.0001) {
        reqByProductId.set(String(dbItem.product_id), leftover);
      } else {
        reqByProductId.delete(String(dbItem.product_id));
      }
    }

    if (rawReturnQty > originalQty + 0.0001) {
      throw new Error(
        `Return quantity (${rawReturnQty}) for "${dbItem.product_name || 'Product'}" exceeds sold quantity (${originalQty}).`
      );
    }

    const returnQty = Number(Math.min(rawReturnQty, originalQty).toFixed(4));
    const remainingQty = Math.max(0, Number((originalQty - returnQty).toFixed(4)));
    const unitPrice = Number(dbItem.unit_price || 0);
    const purchasePrice = Number(dbItem.purchase_price || 0);
    const origDiscount = Number(dbItem.discount || 0);

    if (returnQty > 0) {
      const discountShare =
        originalQty > 0 ? Number(((origDiscount * returnQty) / originalQty).toFixed(2)) : 0;
      const returnTotal = Math.max(0, Number((returnQty * unitPrice - discountShare).toFixed(2)));
      const costValue = Number((returnQty * purchasePrice).toFixed(2));

      totalReturnQty = Number((totalReturnQty + returnQty).toFixed(4));
      totalReturnItemSubtotal = Number((totalReturnItemSubtotal + returnTotal).toFixed(2));
      totalReturnCost = Number((totalReturnCost + costValue).toFixed(2));

      returnItemsToInsert.push({
        id: crypto.randomUUID(),
        saleItemId: dbItem.id,
        productId: dbItem.product_id,
        productName: dbItem.product_name || 'Product',
        sku: dbItem.sku || '',
        originalQty,
        returnQty,
        remainingQty,
        unitPrice,
        purchasePrice,
        discountShare,
        returnTotal,
      });
    }

    if (remainingQty > 0.0001) {
      const remDiscount =
        originalQty > 0 ? Number(((origDiscount * remainingQty) / originalQty).toFixed(2)) : 0;
      const remTotal = Math.max(0, Number((remainingQty * unitPrice - remDiscount).toFixed(2)));
      remainingSubtotal = Number((remainingSubtotal + remTotal).toFixed(2));
      remainingCost = Number((remainingCost + remainingQty * purchasePrice).toFixed(2));

      remainingSaleItems.push({
        ...dbItem,
        quantity: remainingQty,
        discount: remDiscount,
        total: remTotal,
      });
    }
  }

  if (returnItemsToInsert.length === 0 || totalReturnQty <= 0) {
    throw new Error('No matching sale items were found for the requested return quantities.');
  }

  const isFullReturn = remainingSaleItems.length === 0;
  const oldSubtotal = Number(existingSale.subtotal || 0);
  const oldOrderDiscount = Number(existingSale.discount || 0);
  const oldTotal = Number(existingSale.total || 0);
  const oldGrossProfit = Number(existingSale.gross_profit || 0);
  const oldCostOfGoods = Number(existingSale.cost_of_goods || 0);

  let finalRefundAmount = totalReturnItemSubtotal;
  let finalCostValue = totalReturnCost;
  let finalProfitReversed = 0;
  let newOrderDiscount = 0;
  let newTotal = 0;
  let newGrossProfit = 0;

  if (isFullReturn) {
    finalRefundAmount = Number(oldTotal.toFixed(2));
    finalCostValue = Number(oldCostOfGoods.toFixed(2));
    finalProfitReversed = Number(oldGrossProfit.toFixed(2));
  } else {
    newOrderDiscount =
      oldSubtotal > 0
        ? Math.min(remainingSubtotal, Number(((oldOrderDiscount * remainingSubtotal) / oldSubtotal).toFixed(2)))
        : 0;
    newTotal = Number(Math.max(0, remainingSubtotal - newOrderDiscount).toFixed(2));
    newGrossProfit = Number((newTotal - remainingCost).toFixed(2));
    finalRefundAmount = Number(Math.max(0, oldTotal - newTotal).toFixed(2));
    finalCostValue = Number(Math.max(0, oldCostOfGoods - remainingCost).toFixed(2));
    finalProfitReversed = Number((oldGrossProfit - newGrossProfit).toFixed(2));
  }

  const returnType = isFullReturn ? 'FULL' : 'PARTIAL';
  const returnNumber = String(ret.returnNumber || `SR-${createdAt.slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`);
  const returnDate =
    typeof ret.returnDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ret.returnDate)
      ? ret.returnDate
      : createdAt.slice(0, 10);
  const returnedByUserId = String(ret.returnedByUserId || 'system');
  const returnedByName = String(ret.returnedByName || 'Admin');
  const paymentMethod = String(ret.paymentMethod || existingSale.payment_method || 'CASH');

  // Insert sale_returns header (20 columns, 20 placeholders)
  await db
    .prepare(
      `
      INSERT INTO sale_returns (
        id, return_number, sale_id, receipt_number, shop_id, shop_name,
        seller_id, seller_name, return_type, payment_method,
        total_return_qty, total_return_amount, total_cost_value, total_profit_reversed,
        reason, returned_by_user_id, returned_by_name, return_date, created_at, last_synced_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
    )
    .bind(
      ret.id,
      returnNumber,
      existingSale.id,
      existingSale.receipt_number || '',
      existingSale.shop_id || '',
      existingSale.shop_name || null,
      existingSale.seller_id || null,
      existingSale.seller_name || null,
      returnType,
      paymentMethod,
      totalReturnQty,
      finalRefundAmount,
      finalCostValue,
      finalProfitReversed,
      cleanReason,
      returnedByUserId,
      returnedByName,
      returnDate,
      createdAt,
      nowIso
    )
    .run();

  // Insert sale_return_items + restore stock atomically
  const runningStock = new Map<string, number>();
  const touchedProductIds: string[] = [];
  const syncedMovements: any[] = [];

  for (let idx = 0; idx < returnItemsToInsert.length; idx++) {
    const rItem = returnItemsToInsert[idx];
    // 13 columns, 13 placeholders
    await db
      .prepare(
        `
        INSERT INTO sale_return_items (
          id, return_id, sale_item_id, product_id, product_name, sku,
          original_qty, return_qty, remaining_qty, unit_price, purchase_price,
          discount_share, return_total
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `
      )
      .bind(
        rItem.id,
        ret.id,
        rItem.saleItemId || null,
        rItem.productId,
        rItem.productName,
        rItem.sku || null,
        rItem.originalQty,
        rItem.returnQty,
        rItem.remainingQty,
        rItem.unitPrice,
        rItem.purchasePrice,
        rItem.discountShare,
        rItem.returnTotal
      )
      .run();

    if (rItem.productId && rItem.returnQty > 0) {
      let prevQty: number;
      if (runningStock.has(rItem.productId)) {
        prevQty = runningStock.get(rItem.productId)!;
      } else {
        const prodRow = await db
          .prepare('SELECT current_stock, name, shop_id FROM products WHERE id = ?')
          .bind(rItem.productId)
          .first();
        if (!prodRow) continue;
        prevQty = Number(prodRow.current_stock ?? 0);
      }

      const nextQty = Number((prevQty + rItem.returnQty).toFixed(4));
      runningStock.set(rItem.productId, nextQty);
      if (!touchedProductIds.includes(rItem.productId)) {
        touchedProductIds.push(rItem.productId);
      }

      await db
        .prepare('UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?')
        .bind(nextQty, nowIso, rItem.productId)
        .run();

      await syncShopFloorStoreStocksMap(
        db,
        rItem.productId,
        existingSale.shop_id,
        nextQty,
        nowIso
      );

      const mov = {
        id: `sr-mov-${ret.id}-${rItem.saleItemId || rItem.productId}-${idx}`,
        shopId: existingSale.shop_id || '',
        shopName: existingSale.shop_name || null,
        productId: rItem.productId,
        productName: rItem.productName,
        previousQty: prevQty,
        changeQty: rItem.returnQty,
        newQty: nextQty,
        type: 'RETURN',
        reason: `Sale Return ${returnNumber} (${returnType === 'FULL' ? 'Full' : 'Partial'} • #${existingSale.receipt_number || existingSale.id}): ${cleanReason}`,
        costValue: Number((rItem.returnQty * rItem.purchasePrice).toFixed(2)),
        referenceId: existingSale.id,
        userId: returnedByUserId,
        userName: returnedByName,
        createdAt,
      };
      await insertMovementOnly(db, mov);
      syncedMovements.push(mov);
    }
  }

  // Update sale & sale_items
  const returnNote = `\n[Sale Return ${returnNumber} (${returnType}) by ${returnedByName}: ${totalReturnQty} unit(s), Refund ${finalRefundAmount} - ${cleanReason}]`;
  const nextNotes = `${existingSale.notes || ''}${returnNote}`;

  if (isFullReturn) {
    await db
      .prepare(
        `
        UPDATE sales SET
          status = 'VOIDED',
          void_reason = ?,
          voided_at = ?,
          voided_by = ?,
          notes = ?,
          updated_at = ?
        WHERE id = ?
      `
      )
      .bind(
        `Full Sale Return ${returnNumber}: ${cleanReason}`,
        createdAt,
        returnedByName,
        nextNotes,
        nowIso,
        existingSale.id
      )
      .run();
  } else {
    await db.prepare('DELETE FROM sale_items WHERE sale_id = ?').bind(existingSale.id).run();
    for (const rem of remainingSaleItems) {
      await db
        .prepare(
          `
          INSERT INTO sale_items (
            id, sale_id, shop_id, product_id, product_name, sku,
            unit_price, purchase_price, quantity, discount, total,
            reference_price, reference_type
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO NOTHING
        `
        )
        .bind(
          rem.id || crypto.randomUUID(),
          existingSale.id,
          rem.shop_id || existingSale.shop_id,
          rem.product_id,
          rem.product_name,
          rem.sku,
          Number(rem.unit_price || 0),
          Number(rem.purchase_price || 0),
          Number(rem.quantity || 0),
          Number(rem.discount || 0),
          Number(rem.total || 0),
          rem.reference_price ?? null,
          rem.reference_type ?? null
        )
        .run();
    }

    await db
      .prepare(
        `
        UPDATE sales SET
          subtotal = ?,
          discount = ?,
          total = ?,
          cost_of_goods = ?,
          gross_profit = ?,
          amount_received = ?,
          notes = ?,
          updated_at = ?
        WHERE id = ?
      `
      )
      .bind(
        remainingSubtotal,
        newOrderDiscount,
        newTotal,
        Number(remainingCost.toFixed(2)),
        newGrossProfit,
        newTotal,
        nextNotes,
        nowIso,
        existingSale.id
      )
      .run();
  }

  const syncedProducts = await fetchProductsSnapshotByIds(db, touchedProductIds);
  const syncedSale = await db
    .prepare('SELECT * FROM sales WHERE id = ?')
    .bind(existingSale.id)
    .first();
  const syncedSaleItemsRes = await db
    .prepare('SELECT * FROM sale_items WHERE sale_id = ?')
    .bind(existingSale.id)
    .all();

  const syncedSaleReturn = await db
    .prepare('SELECT * FROM sale_returns WHERE id = ?')
    .bind(ret.id)
    .first();
  const syncedSaleReturnItemsRes = await db
    .prepare('SELECT * FROM sale_return_items WHERE return_id = ?')
    .bind(ret.id)
    .all();

  return {
    syncedProducts,
    syncedSale,
    syncedSaleItems: syncedSaleItemsRes?.results || [],
    syncedMovements,
    syncedSaleReturn,
    syncedSaleReturnItems: syncedSaleReturnItemsRes?.results || [],
  };
}

// ──────────────────────────────────────────────────────────
// PURCHASES
// ──────────────────────────────────────────────────────────

let purchaseSchemaChecked = false;
let hasPurchaseItemSellingPriceCol = false;

async function ensurePurchaseSchema(db: any): Promise<{ hasSellingPrice: boolean }> {
  if (purchaseSchemaChecked) {
    return { hasSellingPrice: hasPurchaseItemSellingPriceCol };
  }
  purchaseSchemaChecked = true;

  try {
    const purInfo = await db.prepare('PRAGMA table_info(purchases)').all();
    const purCols = new Set(
      (purInfo?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    const neededPurchasesCols = [
      { name: 'supplier_phone', type: 'TEXT' },
      { name: 'store_id', type: 'TEXT' },
      { name: 'store_name', type: 'TEXT' },
      { name: 'updated_at', type: 'TEXT' },
      { name: 'last_synced_at', type: 'TEXT' },
    ];
    for (const col of neededPurchasesCols) {
      if (!purCols.has(col.name)) {
        try {
          await db.prepare(`ALTER TABLE purchases ADD COLUMN ${col.name} ${col.type}`).run();
          purCols.add(col.name);
        } catch {
          // Ignore if column already added concurrently
        }
      }
    }
  } catch {
    // Non-fatal
  }

  try {
    const itemInfo = await db.prepare('PRAGMA table_info(purchase_items)').all();
    const itemCols = new Set(
      (itemInfo?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    if (!itemCols.has('selling_price')) {
      try {
        await db.prepare('ALTER TABLE purchase_items ADD COLUMN selling_price REAL').run();
        itemCols.add('selling_price');
      } catch {
        // Ignore if column cannot be added
      }
    }
    hasPurchaseItemSellingPriceCol = itemCols.has('selling_price');
  } catch {
    hasPurchaseItemSellingPriceCol = false;
  }

  try {
    await db
      .prepare(
        `
        CREATE TABLE IF NOT EXISTS purchase_returns (
          id TEXT PRIMARY KEY,
          return_number TEXT NOT NULL,
          purchase_id TEXT NOT NULL,
          purchase_number TEXT,
          shop_id TEXT NOT NULL,
          shop_name TEXT,
          store_id TEXT,
          store_name TEXT,
          supplier_name TEXT,
          invoice_number TEXT,
          total_return_qty REAL DEFAULT 0,
          total_return_amount REAL DEFAULT 0,
          reason TEXT,
          returned_by_user_id TEXT,
          returned_by_name TEXT,
          created_at TEXT NOT NULL,
          last_synced_at TEXT
        )
      `
      )
      .run();

    await db
      .prepare(
        `
        CREATE TABLE IF NOT EXISTS purchase_return_items (
          id TEXT PRIMARY KEY,
          return_id TEXT NOT NULL,
          product_id TEXT NOT NULL,
          product_name TEXT,
          original_qty REAL DEFAULT 0,
          return_qty REAL DEFAULT 0,
          remaining_qty REAL DEFAULT 0,
          unit_cost REAL DEFAULT 0,
          return_total REAL DEFAULT 0
        )
      `
      )
      .run();
  } catch {
    // Non-fatal if tables already exist
  }

  return { hasSellingPrice: hasPurchaseItemSellingPriceCol };
}

async function resolveWarehouseStoreId(
  db: any,
  storeId: string | null | undefined
): Promise<string | null> {
  if (!storeId) return null;
  try {
    const row = await db
      .prepare('SELECT id, is_shop_floor FROM stores WHERE id = ?')
      .bind(storeId)
      .first();
    if (row && Number(row.is_shop_floor) === 1) {
      return null;
    }
  } catch {
    // Fallback: keep storeId as-is
  }
  return storeId;
}

async function fetchProductsSnapshotByIds(db: any, productIds: string[]): Promise<any[]> {
  const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
  if (uniqueIds.length === 0) return [];
  const results: any[] = [];
  const CHUNK_SIZE = 40;
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    try {
      const res = await db
        .prepare(`SELECT * FROM products WHERE id IN (${placeholders})`)
        .bind(...chunk)
        .all();
      if (Array.isArray(res?.results)) {
        results.push(...res.results);
      }
    } catch {
      // Ignore snapshot query error
    }
  }
  return results;
}

async function fetchPurchaseSnapshot(
  db: any,
  purchaseId: string
): Promise<{ syncedPurchase: any | null; syncedPurchaseItems: any[] }> {
  try {
    const syncedPurchase = await db
      .prepare('SELECT * FROM purchases WHERE id = ?')
      .bind(purchaseId)
      .first();
    const itemsRes = await db
      .prepare('SELECT * FROM purchase_items WHERE purchase_id = ?')
      .bind(purchaseId)
      .all();
    return {
      syncedPurchase: syncedPurchase || null,
      syncedPurchaseItems: Array.isArray(itemsRes?.results) ? itemsRes.results : [],
    };
  } catch {
    return { syncedPurchase: null, syncedPurchaseItems: [] };
  }
}

async function insertOrUpdatePurchaseItemRow(
  db: any,
  item: {
    id: string;
    purchaseId: string;
    productId: string;
    productName: string;
    quantity: number;
    unitCost: number;
    sellingPrice: number | null;
    total: number;
  },
  hasSellingPriceCol: boolean,
  onConflictUpdate: boolean
) {
  const conflictClause = onConflictUpdate
    ? `ON CONFLICT(id) DO UPDATE SET
        purchase_id = excluded.purchase_id,
        product_id = excluded.product_id,
        product_name = excluded.product_name,
        quantity = excluded.quantity,
        unit_cost = excluded.unit_cost,
        ${hasSellingPriceCol ? 'selling_price = excluded.selling_price,' : ''}
        total = excluded.total`
    : 'ON CONFLICT(id) DO NOTHING';

  if (hasSellingPriceCol) {
    try {
      await db
        .prepare(
          `
          INSERT INTO purchase_items (id, purchase_id, product_id, product_name, quantity, unit_cost, selling_price, total)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ${conflictClause}
        `
        )
        .bind(
          item.id,
          item.purchaseId,
          item.productId,
          item.productName,
          item.quantity,
          item.unitCost,
          item.sellingPrice,
          item.total
        )
        .run();
      return;
    } catch {
      // Fall through to legacy 7-column insert
    }
  }

  const legacyConflictClause = onConflictUpdate
    ? `ON CONFLICT(id) DO UPDATE SET
        purchase_id = excluded.purchase_id,
        product_id = excluded.product_id,
        product_name = excluded.product_name,
        quantity = excluded.quantity,
        unit_cost = excluded.unit_cost,
        total = excluded.total`
    : 'ON CONFLICT(id) DO NOTHING';

  await db
    .prepare(
      `
      INSERT INTO purchase_items (id, purchase_id, product_id, product_name, quantity, unit_cost, total)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ${legacyConflictClause}
    `
    )
    .bind(
      item.id,
      item.purchaseId,
      item.productId,
      item.productName,
      item.quantity,
      item.unitCost,
      item.total
    )
    .run();
}

async function createPurchase(db: any, purchase: any) {
  const { hasSellingPrice: hasSellingPriceCol } = await ensurePurchaseSchema(db);
  const nowIso = new Date().toISOString();
  const createdAt = purchase.createdAt || nowIso;
  // Always use server write time for updated_at so incremental pulls pick up backdated purchases
  const updatedAt = nowIso;
  const effectiveStoreId = await resolveWarehouseStoreId(db, purchase.storeId || null);

  const existingPurchase = await db
    .prepare('SELECT id FROM purchases WHERE id = ?')
    .bind(purchase.id)
    .first();

  try {
    await db
      .prepare(
        `
      INSERT INTO purchases (
        id, purchase_number, shop_id, shop_name, store_id, store_name,
        supplier_name, supplier_phone, date,
        total_amount, payment_status, notes, invoice_number,
        created_by_user_id, created_by_name, created_at, updated_at, last_synced_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        purchase.id,
        purchase.purchaseNumber,
        purchase.shopId,
        purchase.shopName || null,
        effectiveStoreId,
        effectiveStoreId ? purchase.storeName || null : null,
        purchase.supplierName,
        purchase.supplierPhone || null,
        purchase.date || nowIso.slice(0, 10),
        purchase.totalAmount || 0,
        purchase.paymentStatus || 'PAID',
        purchase.notes || null,
        purchase.invoiceNumber || null,
        purchase.createdByUserId,
        purchase.createdByName,
        createdAt,
        updatedAt,
        nowIso
      )
      .run();
  } catch {
    try {
      await db
        .prepare(
          `
        INSERT INTO purchases (
          id, purchase_number, shop_id, shop_name, store_id, store_name, supplier_name, date,
          total_amount, payment_status, notes, invoice_number,
          created_by_user_id, created_by_name, created_at, updated_at, last_synced_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `
        )
        .bind(
          purchase.id,
          purchase.purchaseNumber,
          purchase.shopId,
          purchase.shopName || null,
          effectiveStoreId,
          effectiveStoreId ? purchase.storeName || null : null,
          purchase.supplierName,
          purchase.date || nowIso.slice(0, 10),
          purchase.totalAmount || 0,
          purchase.paymentStatus || 'PAID',
          purchase.notes || null,
          purchase.invoiceNumber || null,
          purchase.createdByUserId,
          purchase.createdByName,
          createdAt,
          updatedAt,
          nowIso
        )
        .run();
    } catch {
      await db
        .prepare(
          `
        INSERT INTO purchases (
          id, purchase_number, shop_id, shop_name, supplier_name, date,
          total_amount, payment_status, notes, invoice_number,
          created_by_user_id, created_by_name, created_at, last_synced_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `
        )
        .bind(
          purchase.id,
          purchase.purchaseNumber,
          purchase.shopId,
          purchase.shopName || null,
          purchase.supplierName,
          purchase.date || nowIso.slice(0, 10),
          purchase.totalAmount || 0,
          purchase.paymentStatus || 'PAID',
          purchase.notes || null,
          purchase.invoiceNumber || null,
          purchase.createdByUserId,
          purchase.createdByName,
          createdAt,
          nowIso
        )
        .run();
    }
  }

  const items = purchase.items || [];
  const touchedProductIds: string[] = [];
  const syncedMovements: any[] = [];

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const itemId = item.id || `${purchase.id}-item-${idx}`;
    const newPurchaseQty = Number(item.quantity) || 0;
    const newUnitCost = Number(item.unitCost) || 0;
    const hasItemSellingPrice =
      item.sellingPrice !== undefined &&
      item.sellingPrice !== null &&
      String(item.sellingPrice).trim() !== '' &&
      Number.isFinite(Number(item.sellingPrice)) &&
      Number(item.sellingPrice) >= 0;
    const newSellingPrice = hasItemSellingPrice
      ? Number(Number(item.sellingPrice).toFixed(2))
      : null;

    await insertOrUpdatePurchaseItemRow(
      db,
      {
        id: itemId,
        purchaseId: purchase.id,
        productId: item.productId,
        productName: item.productName || 'Product',
        quantity: newPurchaseQty,
        unitCost: newUnitCost,
        sellingPrice: newSellingPrice,
        total: Number(item.total) || Number((newPurchaseQty * newUnitCost).toFixed(2)),
      },
      hasSellingPriceCol,
      false
    );

    if (item.productId) {
      touchedProductIds.push(item.productId);
    }

    // Only mutate stock & record movement once per purchase (prevents retry double-add)
    if (existingPurchase || !item.productId) continue;

    if (effectiveStoreId) {
      const { prevStoreQty, nextStoreQty } = await applyWarehouseStoreStockDelta(db, {
        productId: item.productId,
        shopId: purchase.shopId,
        storeId: effectiveStoreId,
        storeName: purchase.storeName || null,
        deltaQty: newPurchaseQty,
        unitCost: newUnitCost,
        sellingPrice: newSellingPrice,
        nowIso,
      });

      const mov = {
        id: `pur-mov-${purchase.id}-${item.id || idx}`,
        shopId: purchase.shopId,
        shopName: purchase.shopName || null,
        storeId: effectiveStoreId,
        productId: item.productId,
        productName: item.productName,
        previousQty: prevStoreQty,
        changeQty: Number((nextStoreQty - prevStoreQty).toFixed(4)),
        newQty: nextStoreQty,
        type: 'PURCHASE',
        reason: `Purchase ${purchase.purchaseNumber || purchase.id} from ${purchase.supplierName}${purchase.storeName ? ` [${purchase.storeName}]` : ''}`,
        costValue: Number((newPurchaseQty * newUnitCost).toFixed(2)),
        referenceId: purchase.id,
        userId: purchase.createdByUserId,
        userName: purchase.createdByName,
        createdAt: purchase.createdAt || nowIso,
      };
      await insertMovementOnly(db, mov);
      syncedMovements.push(mov);
    } else {
      const product = await db
        .prepare('SELECT current_stock FROM products WHERE id = ?')
        .bind(item.productId)
        .first();
      if (product) {
        const currentStock = Number(product.current_stock) || 0;
        const newStock = Number((currentStock + newPurchaseQty).toFixed(4));
        if (hasItemSellingPrice) {
          await db
            .prepare(
              `UPDATE products SET current_stock = ?, purchase_price = ?, selling_price = ?, updated_at = ? WHERE id = ?`
            )
            .bind(
              newStock,
              Number(newUnitCost.toFixed(2)),
              newSellingPrice,
              nowIso,
              item.productId
            )
            .run();
        } else {
          await db
            .prepare(
              `UPDATE products SET current_stock = ?, purchase_price = ?, updated_at = ? WHERE id = ?`
            )
            .bind(newStock, Number(newUnitCost.toFixed(2)), nowIso, item.productId)
            .run();
        }
        await syncShopFloorStoreStocksMap(db, item.productId, purchase.shopId, newStock, nowIso);

        const mov = {
          id: `pur-mov-${purchase.id}-${item.id || idx}`,
          shopId: purchase.shopId,
          shopName: purchase.shopName || null,
          productId: item.productId,
          productName: item.productName,
          previousQty: currentStock,
          changeQty: Number((newStock - currentStock).toFixed(4)),
          newQty: newStock,
          type: 'PURCHASE',
          reason: `Purchase ${purchase.purchaseNumber || purchase.id} from ${purchase.supplierName}`,
          costValue: Number((newPurchaseQty * newUnitCost).toFixed(2)),
          referenceId: purchase.id,
          userId: purchase.createdByUserId,
          userName: purchase.createdByName,
          createdAt: purchase.createdAt || nowIso,
        };
        await insertMovementOnly(db, mov);
        syncedMovements.push(mov);
      }
    }
  }

  const [{ syncedPurchase, syncedPurchaseItems }, syncedProducts] = await Promise.all([
    fetchPurchaseSnapshot(db, purchase.id),
    fetchProductsSnapshotByIds(db, touchedProductIds),
  ]);

  return {
    syncedPurchase,
    syncedPurchaseItems,
    syncedProducts,
    syncedMovements,
  };
}

async function updatePurchase(db: any, purchase: any) {
  const { hasSellingPrice } = await ensurePurchaseSchema(db);
  const nowIso = new Date().toISOString();
  const updatedAt = purchase.updatedAt || nowIso;

  let existingRow: any = null;
  try {
    existingRow = await db
      .prepare(
        'SELECT id, store_id, store_name, shop_id, shop_name, purchase_number, created_by_user_id, created_by_name, created_at FROM purchases WHERE id = ?'
      )
      .bind(purchase.id)
      .first();
  } catch {
    try {
      existingRow = await db
        .prepare('SELECT id, shop_id, shop_name, purchase_number, created_by_user_id, created_by_name, created_at FROM purchases WHERE id = ?')
        .bind(purchase.id)
        .first();
    } catch {
      existingRow = null;
    }
  }

  const existingShopId: string = purchase.shopId || existingRow?.shop_id || '';
  const existingShopName: string | null = purchase.shopName || existingRow?.shop_name || null;
  const existingStoreName: string | null = purchase.storeName || existingRow?.store_name || null;
  const existingPurchaseNumber: string | null =
    purchase.purchaseNumber || existingRow?.purchase_number || null;

  const rawStoreId = purchase.storeId || existingRow?.store_id || null;
  const effectiveStoreId = await resolveWarehouseStoreId(db, rawStoreId);
  const hasItemsPayload = Array.isArray(purchase.items);

  const oldQtyByProd = new Map<string, number>();
  const metaByProd = new Map<string, { name: string; unitCost: number; sellingPrice: number | null }>();

  if (hasItemsPayload) {
    const oldPurchase = await db
      .prepare('SELECT product_id, product_name, quantity, unit_cost FROM purchase_items WHERE purchase_id = ?')
      .bind(purchase.id)
      .all();

    for (const oi of oldPurchase?.results || []) {
      if (!oi.product_id) continue;
      oldQtyByProd.set(oi.product_id, (oldQtyByProd.get(oi.product_id) || 0) + Number(oi.quantity || 0));
      metaByProd.set(oi.product_id, {
        name: oi.product_name || 'Product',
        unitCost: Number(oi.unit_cost || 0),
        sellingPrice: null,
      });
    }

    await db
      .prepare('DELETE FROM purchase_items WHERE purchase_id = ?')
      .bind(purchase.id)
      .run();
  }

  if (existingRow) {
    try {
      await db
        .prepare(
          `
        UPDATE purchases
        SET supplier_name = ?, supplier_phone = ?, date = COALESCE(?, date),
            created_at = COALESCE(?, created_at),
            invoice_number = ?, payment_status = ?, notes = ?, total_amount = ?,
            store_id = COALESCE(?, store_id), store_name = COALESCE(?, store_name),
            updated_at = ?, last_synced_at = ?
        WHERE id = ?
      `
        )
        .bind(
          purchase.supplierName,
          purchase.supplierPhone || null,
          purchase.date || null,
          purchase.createdAt || null,
          purchase.invoiceNumber || null,
          purchase.paymentStatus || 'PAID',
          purchase.notes || null,
          purchase.totalAmount || 0,
          effectiveStoreId,
          effectiveStoreId ? existingStoreName : null,
          nowIso,
          nowIso,
          purchase.id
        )
        .run();
    } catch {
      try {
        await db
          .prepare(
            `
          UPDATE purchases
          SET supplier_name = ?, date = COALESCE(?, date),
              created_at = COALESCE(?, created_at),
              invoice_number = ?, payment_status = ?, notes = ?, total_amount = ?,
              store_id = COALESCE(?, store_id), store_name = COALESCE(?, store_name),
              updated_at = ?, last_synced_at = ?
          WHERE id = ?
        `
          )
          .bind(
            purchase.supplierName,
            purchase.date || null,
            purchase.createdAt || null,
            purchase.invoiceNumber || null,
            purchase.paymentStatus || 'PAID',
            purchase.notes || null,
            purchase.totalAmount || 0,
            effectiveStoreId,
            effectiveStoreId ? existingStoreName : null,
            nowIso,
            nowIso,
            purchase.id
          )
          .run();
      } catch {
        await db
          .prepare(
            `
          UPDATE purchases SET supplier_name = ?, date = COALESCE(?, date), invoice_number = ?, payment_status = ?, notes = ?, total_amount = ?, last_synced_at = ? WHERE id = ?
        `
          )
          .bind(
            purchase.supplierName,
            purchase.date || null,
            purchase.invoiceNumber || null,
            purchase.paymentStatus || 'PAID',
            purchase.notes || null,
            purchase.totalAmount || 0,
            nowIso,
            purchase.id
          )
          .run();
      }
    }
  } else {
    // If the purchase row did not exist in D1 yet, insert it so items and edits persist cleanly
    const createdAt = purchase.createdAt || nowIso;
    await db
      .prepare(
        `
      INSERT INTO purchases (
        id, purchase_number, shop_id, shop_name, store_id, store_name,
        supplier_name, supplier_phone, date,
        total_amount, payment_status, notes, invoice_number,
        created_by_user_id, created_by_name, created_at, updated_at, last_synced_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        supplier_name = excluded.supplier_name,
        supplier_phone = excluded.supplier_phone,
        date = excluded.date,
        invoice_number = excluded.invoice_number,
        payment_status = excluded.payment_status,
        notes = excluded.notes,
        total_amount = excluded.total_amount,
        store_id = COALESCE(excluded.store_id, purchases.store_id),
        store_name = COALESCE(excluded.store_name, purchases.store_name),
        updated_at = excluded.updated_at,
        last_synced_at = excluded.last_synced_at
    `
      )
      .bind(
        purchase.id,
        existingPurchaseNumber || `PO-${String(purchase.id).slice(0, 6).toUpperCase()}`,
        existingShopId,
        existingShopName,
        effectiveStoreId,
        effectiveStoreId ? existingStoreName : null,
        purchase.supplierName || 'Walk-in Supplier',
        purchase.supplierPhone || null,
        purchase.date || nowIso.slice(0, 10),
        purchase.totalAmount || 0,
        purchase.paymentStatus || 'PAID',
        purchase.notes || null,
        purchase.invoiceNumber || null,
        purchase.createdByUserId || purchase.editedByUserId || 'system',
        purchase.createdByName || purchase.editedByName || 'Admin',
        createdAt,
        nowIso,
        nowIso
      )
      .run();
  }

  const touchedProductIds: string[] = [];
  const syncedMovements: any[] = [];

  if (hasItemsPayload) {
    const newQtyByProd = new Map<string, number>();
    for (let idx = 0; idx < purchase.items.length; idx++) {
      const item = purchase.items[idx];
      const itemQty = Number(item.quantity || 0);
      const itemUnitCost = Number(item.unitCost || 0);
      const itemTotal =
        item.total !== undefined && item.total !== null
          ? Number(item.total)
          : Number((itemQty * itemUnitCost).toFixed(2));
      const hasSell =
        item.sellingPrice !== undefined &&
        item.sellingPrice !== null &&
        String(item.sellingPrice).trim() !== '' &&
        Number.isFinite(Number(item.sellingPrice)) &&
        Number(item.sellingPrice) >= 0;
      const itemSellingPrice = hasSell ? Number(Number(item.sellingPrice).toFixed(2)) : null;

      await insertOrUpdatePurchaseItemRow(
        db,
        {
          id: item.id || `${purchase.id}-item-${idx}-${crypto.randomUUID().slice(0, 8)}`,
          purchaseId: purchase.id,
          productId: item.productId,
          productName: item.productName || 'Product',
          quantity: itemQty,
          unitCost: itemUnitCost,
          sellingPrice: itemSellingPrice,
          total: itemTotal,
        },
        hasSellingPrice,
        true
      );

      if (!item.productId) continue;
      newQtyByProd.set(item.productId, (newQtyByProd.get(item.productId) || 0) + itemQty);
      metaByProd.set(item.productId, {
        name: item.productName || metaByProd.get(item.productId)?.name || 'Product',
        unitCost: Number(item.unitCost ?? metaByProd.get(item.productId)?.unitCost ?? 0),
        sellingPrice: itemSellingPrice,
      });
    }

    const allProdIds = new Set<string>([...oldQtyByProd.keys(), ...newQtyByProd.keys()]);
    for (const productId of allProdIds) {
      touchedProductIds.push(productId);
      const oldQty = oldQtyByProd.get(productId) || 0;
      const newQty = newQtyByProd.get(productId) || 0;
      const netDelta = Number((newQty - oldQty).toFixed(4));
      const meta = metaByProd.get(productId) || { name: 'Product', unitCost: 0, sellingPrice: null };
      const isInNewItems = newQtyByProd.has(productId);

      if (effectiveStoreId) {
        if (Math.abs(netDelta) <= 0.0001 && !isInNewItems) continue;
        const { prevStoreQty, nextStoreQty } = await applyWarehouseStoreStockDelta(db, {
          productId,
          shopId: existingShopId,
          storeId: effectiveStoreId,
          storeName: existingStoreName,
          deltaQty: netDelta,
          unitCost: isInNewItems ? meta.unitCost : undefined,
          sellingPrice: isInNewItems ? meta.sellingPrice : undefined,
          nowIso,
        });

        const actualDelta = Number((nextStoreQty - prevStoreQty).toFixed(4));
        if (Math.abs(actualDelta) > 0.0001) {
          const mov = {
            id: `puredit-mov-${purchase.id}-${updatedAt}-${productId}`,
            shopId: existingShopId || '',
            shopName: existingShopName,
            storeId: effectiveStoreId,
            productId,
            productName: meta.name,
            previousQty: prevStoreQty,
            changeQty: actualDelta,
            newQty: nextStoreQty,
            type: 'PURCHASE_EDIT',
            reason: `Corrected PO ${existingPurchaseNumber || purchase.id} (${actualDelta > 0 ? '+' : ''}${actualDelta})`,
            costValue: Number((Math.abs(actualDelta) * meta.unitCost).toFixed(2)),
            referenceId: purchase.id,
            userId: purchase.editedByUserId || purchase.createdByUserId || 'system',
            userName: purchase.editedByName || purchase.createdByName || 'Admin',
            createdAt: nowIso,
          };
          await insertMovementOnly(db, mov);
          syncedMovements.push(mov);
        }
      } else {
        const prod = await db
          .prepare('SELECT current_stock, purchase_price, selling_price FROM products WHERE id = ?')
          .bind(productId)
          .first();
        if (!prod) continue;

        const prevFloor = Number(prod.current_stock || 0);
        const nextFloor = Number(Math.max(0, prevFloor + netDelta).toFixed(4));
        const actualDelta = Number((nextFloor - prevFloor).toFixed(4));
        const finalBuy = isInNewItems
          ? Number(meta.unitCost.toFixed(2))
          : Number(prod.purchase_price || 0);
        const finalSell =
          isInNewItems && meta.sellingPrice !== null
            ? meta.sellingPrice
            : Number(prod.selling_price || 0);

        await db
          .prepare(
            'UPDATE products SET current_stock = ?, purchase_price = ?, selling_price = ?, updated_at = ? WHERE id = ?'
          )
          .bind(nextFloor, finalBuy, finalSell, nowIso, productId)
          .run();

        await syncShopFloorStoreStocksMap(db, productId, existingShopId, nextFloor, nowIso);

        if (Math.abs(actualDelta) > 0.0001) {
          const mov = {
            id: `puredit-mov-${purchase.id}-${updatedAt}-${productId}`,
            shopId: existingShopId || '',
            shopName: existingShopName,
            productId,
            productName: meta.name,
            previousQty: prevFloor,
            changeQty: actualDelta,
            newQty: nextFloor,
            type: 'PURCHASE_EDIT',
            reason: `Corrected PO ${existingPurchaseNumber || purchase.id} (${actualDelta > 0 ? '+' : ''}${actualDelta})`,
            costValue: Number((Math.abs(actualDelta) * meta.unitCost).toFixed(2)),
            referenceId: purchase.id,
            userId: purchase.editedByUserId || purchase.createdByUserId || 'system',
            userName: purchase.editedByName || purchase.createdByName || 'Admin',
            createdAt: nowIso,
          };
          await insertMovementOnly(db, mov);
          syncedMovements.push(mov);
        }
      }
    }
  }

  const [{ syncedPurchase, syncedPurchaseItems }, syncedProducts] = await Promise.all([
    fetchPurchaseSnapshot(db, purchase.id),
    fetchProductsSnapshotByIds(db, touchedProductIds),
  ]);

  return {
    syncedPurchase,
    syncedPurchaseItems,
    syncedProducts,
    syncedMovements,
  };
}

async function createPurchaseReturn(db: any, ret: any) {
  if (!ret?.id) return {};

  await ensurePurchaseSchema(db);
  const nowIso = new Date().toISOString();

  // Check if already synced (idempotent on retry so audit movements are not duplicated)
  const existing = await db
    .prepare('SELECT id FROM purchase_returns WHERE id = ?')
    .bind(ret.id)
    .first();

  await db
    .prepare(
      `
    INSERT INTO purchase_returns (
      id, return_number, purchase_id, purchase_number, shop_id, shop_name,
      store_id, store_name, supplier_name, invoice_number,
      total_return_qty, total_return_amount, reason,
      returned_by_user_id, returned_by_name, created_at, last_synced_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `
    )
    .bind(
      ret.id,
      ret.returnNumber,
      ret.purchaseId,
      ret.purchaseNumber || '',
      ret.shopId,
      ret.shopName || null,
      ret.storeId || null,
      ret.storeName || null,
      ret.supplierName || '',
      ret.invoiceNumber || null,
      Number(ret.totalReturnQty) || 0,
      Number(ret.totalReturnAmount) || 0,
      ret.reason || '',
      ret.returnedByUserId || 'system',
      ret.returnedByName || 'Admin',
      ret.createdAt || nowIso,
      nowIso
    )
    .run();

  const syncedMovements: any[] = [];
  for (const item of ret.items || []) {
    await db
      .prepare(
        `
      INSERT INTO purchase_return_items (
        id, return_id, product_id, product_name,
        original_qty, return_qty, remaining_qty, unit_cost, return_total
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        item.id || crypto.randomUUID(),
        ret.id,
        item.productId,
        item.productName || '',
        Number(item.originalQty) || 0,
        Number(item.returnQty) || 0,
        Number(item.remainingQty) || 0,
        Number(item.unitCost) || 0,
        Number(item.returnTotal) || 0
      )
      .run();

    // Record a RETURN audit movement once per synced purchase return
    // (Note: stock deduction itself is applied deterministically by UPDATE_PURCHASE)
    if (!existing && item.productId && Number(item.returnQty) > 0) {
      try {
        const product = await db
          .prepare('SELECT current_stock, store_stock FROM products WHERE id = ?')
          .bind(item.productId)
          .first();

        const postQty = ret.storeId
          ? Number(product?.store_stock) || 0
          : Number(product?.current_stock) || 0;
        const returnQty = Number(item.returnQty) || 0;

        const mov = {
          id: `pr-mov-${ret.id}-${item.id || item.productId}`,
          shopId: ret.shopId,
          shopName: ret.shopName || null,
          storeId: ret.storeId || null,
          productId: item.productId,
          productName: item.productName || '',
          previousQty: postQty + returnQty,
          changeQty: -returnQty,
          newQty: postQty,
          type: 'RETURN',
          reason: `Purchase Return ${ret.returnNumber} (PO ${ret.purchaseNumber || ret.purchaseId}): ${ret.reason || 'Supplier return'}`,
          costValue: Number(item.returnTotal) || 0,
          referenceId: ret.purchaseId,
          userId: ret.returnedByUserId || 'system',
          userName: ret.returnedByName || 'Admin',
          createdAt: ret.createdAt || nowIso,
        };
        await insertMovementOnly(db, mov);
        syncedMovements.push(mov);
      } catch {
        // Non-blocking audit movement log
      }
    }
  }

  return { syncedMovements };
}

async function deletePurchase(db: any, payload: any) {
  await ensurePurchaseSchema(db);
  const purchaseId = payload?.id || payload?.purchaseId;
  if (!purchaseId) return {};

  let existingPurchase: any = null;
  try {
    existingPurchase = await db
      .prepare(
        'SELECT id, shop_id, shop_name, store_id, supplier_name, purchase_number FROM purchases WHERE id = ?'
      )
      .bind(purchaseId)
      .first();
  } catch {
    existingPurchase = await db
      .prepare(
        'SELECT id, shop_id, shop_name, supplier_name, purchase_number FROM purchases WHERE id = ?'
      )
      .bind(purchaseId)
      .first();
  }

  const touchedProductIds: string[] = [];
  const syncedMovements: any[] = [];

  // Only revert stock if the purchase still exists in D1 (idempotent on retry)
  if (existingPurchase) {
    const existingItemsRes = await db
      .prepare(
        'SELECT product_id, product_name, quantity, unit_cost, total FROM purchase_items WHERE purchase_id = ?'
      )
      .bind(purchaseId)
      .all();

    const itemsToRevert =
      existingItemsRes?.results && existingItemsRes.results.length > 0
        ? existingItemsRes.results.map((row: any) => ({
            productId: row.product_id,
            productName: row.product_name,
            quantity: Number(row.quantity) || 0,
            unitCost: Number(row.unit_cost) || 0,
            total: Number(row.total) || 0,
          }))
        : (payload.items || []).map((item: any) => ({
            productId: item.productId,
            productName: item.productName,
            quantity: Number(item.quantity) || 0,
            unitCost: Number(item.unitCost) || 0,
            total: Number(item.total) || 0,
          }));

    const nowIso = payload.voidedAt || new Date().toISOString();
    const effectiveStoreId = await resolveWarehouseStoreId(
      db,
      payload.storeId || existingPurchase.store_id || null
    );

    for (let idx = 0; idx < itemsToRevert.length; idx++) {
      const item = itemsToRevert[idx];
      if (!item.productId || item.quantity <= 0) continue;
      touchedProductIds.push(item.productId);

      if (effectiveStoreId) {
        const { prevStoreQty, nextStoreQty } = await applyWarehouseStoreStockDelta(db, {
          productId: item.productId,
          shopId: payload.shopId || existingPurchase.shop_id,
          storeId: effectiveStoreId,
          deltaQty: -item.quantity,
          nowIso,
        });

        const mov = {
          id: `purvoid-mov-${purchaseId}-${item.productId}-${idx}`,
          shopId: payload.shopId || existingPurchase.shop_id,
          shopName: payload.shopName || existingPurchase.shop_name || null,
          storeId: effectiveStoreId,
          productId: item.productId,
          productName: item.productName,
          previousQty: prevStoreQty,
          changeQty: Number((nextStoreQty - prevStoreQty).toFixed(4)),
          newQty: nextStoreQty,
          type: 'VOID_RETURN',
          reason: `Voided & deleted PO ${payload.purchaseNumber || existingPurchase.purchase_number || purchaseId}: ${payload.reason || 'Purchase voided'}`,
          costValue: item.total || item.unitCost * item.quantity,
          referenceId: purchaseId,
          userId: payload.voidedByUserId || 'system',
          userName: payload.voidedByName || 'Admin',
          createdAt: nowIso,
        };
        await insertMovementOnly(db, mov);
        syncedMovements.push(mov);
      } else {
        const product = await db
          .prepare('SELECT current_stock FROM products WHERE id = ?')
          .bind(item.productId)
          .first();

        if (product) {
          const prevFloor = Number(product.current_stock) || 0;
          const nextFloor = Number(Math.max(0, prevFloor - item.quantity).toFixed(4));
          await db
            .prepare('UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?')
            .bind(nextFloor, nowIso, item.productId)
            .run();

          await syncShopFloorStoreStocksMap(
            db,
            item.productId,
            payload.shopId || existingPurchase.shop_id,
            nextFloor,
            nowIso
          );

          const mov = {
            id: `purvoid-mov-${purchaseId}-${item.productId}-${idx}`,
            shopId: payload.shopId || existingPurchase.shop_id,
            shopName: payload.shopName || existingPurchase.shop_name || null,
            productId: item.productId,
            productName: item.productName,
            previousQty: prevFloor,
            changeQty: Number((nextFloor - prevFloor).toFixed(4)),
            newQty: nextFloor,
            type: 'VOID_RETURN',
            reason: `Voided & deleted PO ${payload.purchaseNumber || existingPurchase.purchase_number || purchaseId}: ${payload.reason || 'Purchase voided'}`,
            costValue: item.total || item.unitCost * item.quantity,
            referenceId: purchaseId,
            userId: payload.voidedByUserId || 'system',
            userName: payload.voidedByName || 'Admin',
            createdAt: nowIso,
          };
          await insertMovementOnly(db, mov);
          syncedMovements.push(mov);
        }
      }
    }
  }

  await db
    .prepare('DELETE FROM purchase_items WHERE purchase_id = ?')
    .bind(purchaseId)
    .run();

  await db
    .prepare('DELETE FROM purchases WHERE id = ?')
    .bind(purchaseId)
    .run();

  const syncedProducts = await fetchProductsSnapshotByIds(db, touchedProductIds);
  return {
    deletedPurchaseId: purchaseId,
    syncedProducts,
    syncedMovements,
  };
}

// ──────────────────────────────────────────────────────────
// SALE EDIT REQUESTS
// ──────────────────────────────────────────────────────────

async function createSaleEditRequest(db: any, request: any) {
  const hasDateCols = await ensureSaleEditRequestsExtendedColumns(db);
  if (hasDateCols) {
    await db
      .prepare(
        `
      INSERT INTO sale_edit_requests (
        id, sale_id, requested_by_user_id, requested_by_name,
        original_values, new_values, original_sale_date, new_sale_date,
        reason, status, reviewed_by_user_id, reviewed_by_name, review_note,
        created_at, reviewed_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        request.id,
        request.saleId,
        request.requestedByUserId,
        request.requestedByName,
        JSON.stringify(request.originalValues),
        JSON.stringify(request.newValues),
        request.originalSaleDate || null,
        request.newSaleDate || null,
        request.reason,
        request.status || 'PENDING',
        request.reviewedByUserId || null,
        request.reviewedByName || null,
        request.reviewNote || null,
        request.createdAt || new Date().toISOString(),
        request.reviewedAt || null
      )
      .run();
  } else {
    await db
      .prepare(
        `
      INSERT INTO sale_edit_requests (
        id, sale_id, requested_by_user_id, requested_by_name,
        original_values, new_values, reason, status,
        reviewed_by_user_id, reviewed_by_name, review_note,
        created_at, reviewed_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `
      )
      .bind(
        request.id,
        request.saleId,
        request.requestedByUserId,
        request.requestedByName,
        JSON.stringify(request.originalValues),
        JSON.stringify(request.newValues),
        request.reason,
        request.status || 'PENDING',
        request.reviewedByUserId || null,
        request.reviewedByName || null,
        request.reviewNote || null,
        request.createdAt || new Date().toISOString(),
        request.reviewedAt || null
      )
      .run();
  }
}

async function reviewSaleEditRequest(db: any, request: any) {
  console.log(
    '[reviewSaleEditRequest] Reviewing:',
    request.id,
    'status:',
    request.status
  );

  if (!request.id) {
    console.error('[reviewSaleEditRequest] ERROR: No ID');
    return;
  }

  await db
    .prepare(
      `
    UPDATE sale_edit_requests SET
      status = ?, reviewed_by_user_id = ?, reviewed_by_name = ?,
      review_note = ?, reviewed_at = ?
    WHERE id = ?
  `
    )
    .bind(
      request.status || 'PENDING',
      request.reviewedByUserId || null,
      request.reviewedByName || null,
      request.reviewNote || null,
      request.reviewedAt || new Date().toISOString(),
      request.id
    )
    .run();

  if (request.status === 'APPROVED') {
    const editRequest = await db
      .prepare('SELECT * FROM sale_edit_requests WHERE id = ?')
      .bind(request.id)
      .first();

    if (editRequest) {
      const newValues =
        typeof editRequest.new_values === 'string'
          ? JSON.parse(editRequest.new_values)
          : editRequest.new_values;

      const saleId = editRequest.sale_id;
      const now = new Date().toISOString();

      const saleRow = await db
        .prepare('SELECT shop_id, shop_name, receipt_number FROM sales WHERE id = ?')
        .bind(saleId)
        .first();

      const oldItemsRes = await db
        .prepare('SELECT product_id, product_name, quantity, purchase_price FROM sale_items WHERE sale_id = ?')
        .bind(saleId)
        .all();
      const oldItems = (oldItemsRes?.results || []).map((oi: any) => ({
        productId: oi.product_id,
        productName: oi.product_name,
        quantity: Number(oi.quantity || 0),
        purchasePrice: Number(oi.purchase_price || 0),
      }));

      const newItems = newValues.items || [];
      await validateSaleEditStockAvailability(
        db,
        saleRow?.shop_name,
        oldItems,
        newItems
      );

      await db
        .prepare('DELETE FROM sale_items WHERE sale_id = ?')
        .bind(saleId)
        .run();

      for (const item of newItems) {
        await db
          .prepare(
            `
          INSERT INTO sale_items (
            id, sale_id, shop_id, product_id, product_name, sku,
            unit_price, purchase_price, quantity, discount, total,
            reference_price, reference_type
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO NOTHING
        `
          )
          .bind(
            item.id || crypto.randomUUID(),
            saleId,
            item.shopId || saleRow?.shop_id || null,
            item.productId,
            item.productName,
            item.sku,
            item.unitPrice || 0,
            item.purchasePrice || 0,
            item.quantity || 0,
            item.discount || 0,
            item.total || 0,
            item.referencePrice ?? null,
            item.referenceType ?? null
          )
          .run();
      }

      await applySaleItemsStockDelta(db, {
        saleId,
        shopId: saleRow?.shop_id,
        shopName: saleRow?.shop_name,
        receiptNumber: saleRow?.receipt_number,
        oldItems,
        newItems,
        userId: request.reviewedByUserId || editRequest.requested_by_user_id || 'system',
        userName: request.reviewedByName || editRequest.requested_by_name || 'Admin',
        reason: `Approved Sale Edit ${saleRow?.receipt_number || saleId}: ${editRequest.reason || ''}`,
        movementIdPrefix: `saleeditreq-${request.id}`,
        nowIso: now,
      });

      const { hasSaleDate } = await ensureSalesExtendedColumns(db);
      const requestedNewSaleDate =
        editRequest.new_sale_date || newValues?.saleDate || undefined;

      if (hasSaleDate && requestedNewSaleDate) {
        await db
          .prepare(
            `
          UPDATE sales SET
            subtotal = ?, discount = ?, total = ?,
            cost_of_goods = ?, gross_profit = ?,
            amount_received = ?, change = ?, sale_date = ?, updated_at = ?
          WHERE id = ?
        `
          )
          .bind(
            newValues.subtotal || 0,
            newValues.discount || 0,
            newValues.total || 0,
            newValues.costOfGoods || 0,
            newValues.grossProfit || 0,
            newValues.amountReceived || 0,
            newValues.change || 0,
            requestedNewSaleDate,
            now,
            saleId
          )
          .run();
      } else {
        await db
          .prepare(
            `
          UPDATE sales SET
            subtotal = ?, discount = ?, total = ?,
            cost_of_goods = ?, gross_profit = ?,
            amount_received = ?, change = ?, updated_at = ?
          WHERE id = ?
        `
          )
          .bind(
            newValues.subtotal || 0,
            newValues.discount || 0,
            newValues.total || 0,
            newValues.costOfGoods || 0,
            newValues.grossProfit || 0,
            newValues.amountReceived || 0,
            newValues.change || 0,
            now,
            saleId
          )
          .run();
      }

      console.log('[reviewSaleEditRequest] ✅ Applied edit to sale:', saleId);
    }
  }
}

// ──────────────────────────────────────────────────────────
// EXPENSES / USERS / STOCK / SETTINGS / DEBTS
// ──────────────────────────────────────────────────────────

async function createExpense(db: any, expense: any) {
  await db
    .prepare(
      `
    INSERT INTO expenses (
      id, shop_id, shop_name, is_company_expense, category, description,
      title, amount, payment_method, date, reference, notes,
      created_by_user_id, created_by_name, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `
    )
    .bind(
      expense.id,
      expense.shopId || null,
      expense.shopName || null,
      expense.isCompanyExpense ? 1 : 0,
      expense.category,
      expense.description || '',
      expense.title || null,
      expense.amount || 0,
      expense.paymentMethod || 'CASH',
      expense.date || new Date().toISOString().slice(0, 10),
      expense.reference || null,
      expense.notes || null,
      expense.createdByUserId,
      expense.createdByName,
      expense.createdAt || new Date().toISOString()
    )
    .run();
}

async function updateExpense(db: any, expense: any) {
  await db
    .prepare(
      `
    UPDATE expenses
    SET shop_id = ?, shop_name = ?, is_company_expense = ?, category = ?,
        description = ?, title = ?, amount = ?, payment_method = ?,
        date = ?, reference = ?, notes = ?
    WHERE id = ?
  `
    )
    .bind(
      expense.shopId || null,
      expense.shopName || null,
      expense.isCompanyExpense ? 1 : 0,
      expense.category,
      expense.description || '',
      expense.title || null,
      expense.amount || 0,
      expense.paymentMethod || 'CASH',
      expense.date || new Date().toISOString().slice(0, 10),
      expense.reference || null,
      expense.notes || null,
      expense.id
    )
    .run();
}

async function deleteExpense(db: any, payload: any) {
  await db
    .prepare('DELETE FROM expenses WHERE id = ?')
    .bind(payload.id)
    .run();
}

async function upsertUser(db: any, user: any) {
  await db
    .prepare(
      `
    INSERT INTO users (
      id, username, name, role, password_hash, color, status,
      assigned_shop_ids, avatar_url, permissions, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      username = excluded.username, name = excluded.name, role = excluded.role,
      password_hash = excluded.password_hash, color = excluded.color,
      status = excluded.status, assigned_shop_ids = excluded.assigned_shop_ids,
      avatar_url = excluded.avatar_url, permissions = excluded.permissions,
      updated_at = excluded.updated_at
  `
    )
    .bind(
      user.id,
      user.username || user.id,
      user.name,
      user.role || 'SELLER',
      user.passwordHash || user.password_hash || '',
      user.color || 'blue',
      user.status || 'ACTIVE',
      JSON.stringify(user.assignedShopIds || []),
      user.avatarUrl || user.avatar_url || null,
      JSON.stringify(user.permissions || {}),
      user.createdAt || new Date().toISOString(),
      user.updatedAt || new Date().toISOString()
    )
    .run();
}

async function recordStockAdjustment(db: any, movement: any) {
  const movementId = movement.id || crypto.randomUUID();
  const existingMov = await db
    .prepare('SELECT id FROM inventory_movements WHERE id = ?')
    .bind(movementId)
    .first();
  if (existingMov) {
    return;
  }

  const requestedNewQty = Number(movement.newQty);
  if (!Number.isFinite(requestedNewQty) || requestedNewQty < 0) {
    throw new Error(`Stock level cannot be negative (attempted ${movement.newQty}).`);
  }

  const nowIso = new Date().toISOString();
  const hasStoreCols = await ensureProductStoreColumns(db);
  const existingProd = hasStoreCols
    ? await db
        .prepare('SELECT name, unit, shop_id, current_stock, store_stock, store_id, store_stocks, store_details, purchase_price FROM products WHERE id = ?')
        .bind(movement.productId)
        .first()
    : await db
        .prepare('SELECT name, unit, shop_id, current_stock, store_stock, purchase_price FROM products WHERE id = ?')
        .bind(movement.productId)
        .first();

  if (!existingProd) {
    throw new Error(`Product "${movement.productName || movement.productId}" was not found in database.`);
  }

  const unitLabel = existingProd.unit || 'pcs';
  const prodName = existingProd.name || movement.productName || 'Product';
  const mode = movement.adjustmentMode as ('SET' | 'IN' | 'OUT' | undefined);
  const rawChange = Number(movement.changeQty || 0);
  const effectiveShopId = movement.shopId || existingProd.shop_id || '';

  let authoritativePrev = 0;
  let authoritativeNew = clampNonNegativeQty(requestedNewQty, 0);
  let alreadyAppliedByPriorUpsert = false;

  if (movement.storeId) {
    let nextStoreStocks: Record<string, number> = {};
    try {
      if (existingProd.store_stocks) {
        nextStoreStocks = sanitizeStoreStocksObject(existingProd.store_stocks) || {};
      }
    } catch {
      nextStoreStocks = {};
    }

    if (movement.storeId in nextStoreStocks) {
      authoritativePrev = Number(nextStoreStocks[movement.storeId] || 0);
    } else if (!hasStoreCols || Object.keys(nextStoreStocks).length === 0) {
      authoritativePrev =
        !existingProd.store_id || existingProd.store_id === movement.storeId
          ? Number(existingProd.store_stock || 0)
          : 0;
    } else {
      authoritativePrev = 0;
    }

    alreadyAppliedByPriorUpsert =
      (mode === undefined || mode === 'SET') &&
      Math.abs(authoritativePrev - requestedNewQty) < 0.0001 &&
      Math.abs(rawChange) > 0.0001;

    const avail = Math.max(0, authoritativePrev);
    if (!alreadyAppliedByPriorUpsert && (mode === 'OUT' || (mode !== 'SET' && rawChange < 0))) {
      const deductQty = Math.abs(rawChange);
      if (deductQty > avail + 0.0001) {
        throw new Error(
          `${movement.storeName || 'Store'} has ${avail} ${unitLabel} of "${prodName}"${authoritativePrev < 0 ? ` (DB shows ${authoritativePrev})` : ''}, you cannot deduct ${deductQty}.`
        );
      }
      authoritativeNew = Number((authoritativePrev - deductQty).toFixed(4));
    } else if (!alreadyAppliedByPriorUpsert && mode === 'IN') {
      const candidate = Number((authoritativePrev + Math.abs(rawChange)).toFixed(4));
      if (candidate < 0) {
        throw new Error(
          `Adding ${Math.abs(rawChange)} to ${authoritativePrev} still leaves negative stock (${candidate}). Use 'Set =' to set exact stock (≥ 0).`
        );
      }
      authoritativeNew = candidate;
    }

    if (authoritativeNew < 0) {
      throw new Error(`Stock level in ${movement.storeName || 'Store'} cannot be negative (${authoritativeNew}).`);
    }

    nextStoreStocks[movement.storeId] = authoritativeNew;

    let floorIds = new Set<string>();
    try {
      const floorRows = await db
        .prepare('SELECT id FROM stores WHERE is_shop_floor = 1')
        .all();
      floorIds = new Set((floorRows?.results || []).map((r: any) => String(r.id)));
    } catch {
      floorIds = new Set<string>();
    }
    const nextTotalStoreStock = Number(
      Object.entries(nextStoreStocks)
        .reduce((sum, [sid, q]) => (floorIds.has(sid) ? sum : sum + Math.max(0, Number(q || 0))), 0)
        .toFixed(4)
    );

    if (hasStoreCols) {
      let nextStoreDetails: Record<string, any> = {};
      if (movement.storeDetails && typeof movement.storeDetails === 'object') {
        nextStoreDetails = sanitizeStoreDetailsObject(movement.storeDetails) || {};
      } else if (existingProd.store_details) {
        nextStoreDetails = sanitizeStoreDetailsObject(existingProd.store_details) || {};
      }
      const prevDet = nextStoreDetails[movement.storeId] || {};
      nextStoreDetails[movement.storeId] = {
        ...prevDet,
        storeId: movement.storeId,
        storeName: movement.storeName || prevDet.storeName || 'Store',
        quantity: authoritativeNew,
      };
      await db
        .prepare(
          `UPDATE products SET store_stock = ?, store_stocks = ?, store_details = ?, updated_at = ? WHERE id = ?`
        )
        .bind(
          nextTotalStoreStock,
          JSON.stringify(nextStoreStocks),
          JSON.stringify(nextStoreDetails),
          nowIso,
          movement.productId
        )
        .run();
    } else {
      await db
        .prepare(`UPDATE products SET store_stock = ?, updated_at = ? WHERE id = ?`)
        .bind(nextTotalStoreStock, nowIso, movement.productId)
        .run();
    }
  } else {
    authoritativePrev = Number(existingProd.current_stock || 0);
    alreadyAppliedByPriorUpsert =
      (mode === undefined || mode === 'SET') &&
      Math.abs(authoritativePrev - requestedNewQty) < 0.0001 &&
      Math.abs(rawChange) > 0.0001;

    const avail = Math.max(0, authoritativePrev);
    if (!alreadyAppliedByPriorUpsert && (mode === 'OUT' || (mode !== 'SET' && rawChange < 0))) {
      const deductQty = Math.abs(rawChange);
      if (deductQty > avail + 0.0001) {
        throw new Error(
          `${movement.shopName || 'Shop'} has ${avail} ${unitLabel} of "${prodName}"${authoritativePrev < 0 ? ` (DB shows ${authoritativePrev})` : ''}, you cannot deduct ${deductQty}.`
        );
      }
      authoritativeNew = Number((authoritativePrev - deductQty).toFixed(4));
    } else if (!alreadyAppliedByPriorUpsert && mode === 'IN') {
      const candidate = Number((authoritativePrev + Math.abs(rawChange)).toFixed(4));
      if (candidate < 0) {
        throw new Error(
          `Adding ${Math.abs(rawChange)} to ${authoritativePrev} still leaves negative stock (${candidate}). Use 'Set =' to set exact stock (≥ 0).`
        );
      }
      authoritativeNew = candidate;
    }

    if (authoritativeNew < 0) {
      throw new Error(`Stock level in ${movement.shopName || 'Shop'} cannot be negative (${authoritativeNew}).`);
    }

    await db
      .prepare(`UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?`)
      .bind(authoritativeNew, nowIso, movement.productId)
      .run();

    await syncShopFloorStoreStocksMap(db, movement.productId, effectiveShopId, authoritativeNew, nowIso);
  }

  const loggedPrev =
    alreadyAppliedByPriorUpsert && Number.isFinite(Number(movement.previousQty))
      ? Number(movement.previousQty)
      : authoritativePrev;
  const authoritativeChange = alreadyAppliedByPriorUpsert
    ? Number((authoritativeNew - loggedPrev).toFixed(4))
    : Number((authoritativeNew - authoritativePrev).toFixed(4));
  const unitCost = Number(existingProd.purchase_price || 0);
  const authoritativeCost =
    movement.costValue !== undefined && movement.costValue !== null && Math.abs(authoritativeChange - rawChange) < 0.0001
      ? Number(movement.costValue)
      : Number((Math.abs(authoritativeChange) * unitCost).toFixed(2));

  await db
    .prepare(
      `
    INSERT INTO inventory_movements (
      id, shop_id, shop_name, store_id, product_id, product_name,
      previous_qty, change_qty, new_qty, type, reason, cost_value,
      reference_id, user_id, user_name, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `
    )
    .bind(
      movementId,
      effectiveShopId,
      movement.shopName || null,
      movement.storeId || null,
      movement.productId,
      prodName,
      loggedPrev,
      authoritativeChange,
      authoritativeNew,
      movement.type || 'ADJUSTMENT',
      movement.reason || '',
      authoritativeCost,
      movement.referenceId || null,
      movement.userId,
      movement.userName,
      movement.createdAt || nowIso
    )
    .run();
}

let settingsFeatureColsChecked = false;
let hasSettingsAssistantCol = false;
let hasSettingsCustomerDetailsCol = false;
let hasSettingsCustomerDetailsByShopCol = false;
let hasSettingsAssistantTargetsCol = false;
let hasSettingsAssistantPrizeHistoryCol = false;
let hasSettingsCustomExpenseCategoriesCol = false;

async function ensureSettingsFeatureColumns(db: any): Promise<{
  hasAssistant: boolean;
  hasCustomerDetails: boolean;
  hasCustomerDetailsByShop: boolean;
  hasAssistantTargets: boolean;
  hasAssistantPrizeHistory: boolean;
  hasCustomExpenseCategories: boolean;
}> {
  if (
    settingsFeatureColsChecked &&
    hasSettingsAssistantCol &&
    hasSettingsCustomerDetailsCol &&
    hasSettingsCustomerDetailsByShopCol &&
    hasSettingsAssistantTargetsCol &&
    hasSettingsAssistantPrizeHistoryCol &&
    hasSettingsCustomExpenseCategoriesCol
  ) {
    return {
      hasAssistant: hasSettingsAssistantCol,
      hasCustomerDetails: hasSettingsCustomerDetailsCol,
      hasCustomerDetailsByShop: hasSettingsCustomerDetailsByShopCol,
      hasAssistantTargets: hasSettingsAssistantTargetsCol,
      hasAssistantPrizeHistory: hasSettingsAssistantPrizeHistoryCol,
      hasCustomExpenseCategories: hasSettingsCustomExpenseCategoriesCol,
    };
  }

  let cols = new Set<string>();
  try {
    const info = await db.prepare('PRAGMA table_info(settings)').all();
    cols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
  } catch {
    return {
      hasAssistant: hasSettingsAssistantCol,
      hasCustomerDetails: hasSettingsCustomerDetailsCol,
      hasCustomerDetailsByShop: hasSettingsCustomerDetailsByShopCol,
      hasAssistantTargets: hasSettingsAssistantTargetsCol,
      hasAssistantPrizeHistory: hasSettingsAssistantPrizeHistoryCol,
      hasCustomExpenseCategories: hasSettingsCustomExpenseCategoriesCol,
    };
  }

  const requiredCols: [string, string][] = [
    [
      'enable_sales_assistant',
      'ALTER TABLE settings ADD COLUMN enable_sales_assistant INTEGER NOT NULL DEFAULT 0',
    ],
    [
      'enable_customer_details',
      'ALTER TABLE settings ADD COLUMN enable_customer_details INTEGER NOT NULL DEFAULT 0',
    ],
    [
      'customer_details_by_shop',
      "ALTER TABLE settings ADD COLUMN customer_details_by_shop TEXT NOT NULL DEFAULT '{}'",
    ],
    [
      'assistant_faida_target',
      'ALTER TABLE settings ADD COLUMN assistant_faida_target REAL NOT NULL DEFAULT 0',
    ],
    [
      'assistant_faida_prize',
      'ALTER TABLE settings ADD COLUMN assistant_faida_prize REAL NOT NULL DEFAULT 0',
    ],
    [
      'assistant_unit_target',
      'ALTER TABLE settings ADD COLUMN assistant_unit_target REAL NOT NULL DEFAULT 0',
    ],
    [
      'assistant_unit_prize',
      'ALTER TABLE settings ADD COLUMN assistant_unit_prize REAL NOT NULL DEFAULT 0',
    ],
    [
      'assistant_prize_history',
      "ALTER TABLE settings ADD COLUMN assistant_prize_history TEXT NOT NULL DEFAULT '[]'",
    ],
    [
      'assistant_prize_updated_at',
      'ALTER TABLE settings ADD COLUMN assistant_prize_updated_at TEXT',
    ],
    [
      'custom_expense_categories',
      "ALTER TABLE settings ADD COLUMN custom_expense_categories TEXT NOT NULL DEFAULT '[]'",
    ],
  ];

  let attemptedAlter = false;
  for (const [colName, ddl] of requiredCols) {
    if (!cols.has(colName)) {
      attemptedAlter = true;
      try {
        await db.prepare(ddl).run();
        cols.add(colName);
      } catch {
        // Ignore concurrent duplicate-column race; re-verified below
      }
    }
  }

  if (attemptedAlter) {
    try {
      const refreshed = await db.prepare('PRAGMA table_info(settings)').all();
      cols = new Set(
        (refreshed?.results || []).map((c: any) => String(c.name || '').toLowerCase())
      );
    } catch {
      // Keep cols set as detected
    }
  }

  hasSettingsAssistantCol = cols.has('enable_sales_assistant');
  hasSettingsCustomerDetailsCol = cols.has('enable_customer_details');
  hasSettingsCustomerDetailsByShopCol = cols.has('customer_details_by_shop');
  hasSettingsAssistantTargetsCol =
    cols.has('assistant_faida_target') &&
    cols.has('assistant_faida_prize') &&
    cols.has('assistant_unit_target') &&
    cols.has('assistant_unit_prize');
  hasSettingsAssistantPrizeHistoryCol =
    cols.has('assistant_prize_history') && cols.has('assistant_prize_updated_at');
  hasSettingsCustomExpenseCategoriesCol = cols.has('custom_expense_categories');
  settingsFeatureColsChecked =
    hasSettingsAssistantCol &&
    hasSettingsCustomerDetailsCol &&
    hasSettingsCustomerDetailsByShopCol &&
    hasSettingsAssistantTargetsCol &&
    hasSettingsAssistantPrizeHistoryCol &&
    hasSettingsCustomExpenseCategoriesCol;

  return {
    hasAssistant: hasSettingsAssistantCol,
    hasCustomerDetails: hasSettingsCustomerDetailsCol,
    hasCustomerDetailsByShop: hasSettingsCustomerDetailsByShopCol,
    hasAssistantTargets: hasSettingsAssistantTargetsCol,
    hasAssistantPrizeHistory: hasSettingsAssistantPrizeHistoryCol,
    hasCustomExpenseCategories: hasSettingsCustomExpenseCategoriesCol,
  };
}

function sanitizePushCustomExpenseCategories(input: unknown) {
  let raw = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, { id: string; label: string; isCustom: true }>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const label = String((item as any).label || '').trim().slice(0, 120);
    if (!label) continue;
    const id = String((item as any).id || `CUSTOM_${label.toUpperCase().replace(/\s+/g, '_')}`)
      .trim()
      .slice(0, 120);
    if (!id) continue;
    if (byId.size >= 500) break;
    byId.set(id, { id, label, isCustom: true });
  }
  return Array.from(byId.values());
}

function sanitizePushPrizeHistory(input: unknown) {
  let raw = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const byDate = new Map<string, any>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = String((item as any).effectiveDate || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    byDate.set(d, {
      effectiveDate: d,
      faidaTarget: Math.max(0, Number((item as any).faidaTarget) || 0),
      faidaPrize: Math.max(0, Number((item as any).faidaPrize) || 0),
      unitTarget: Math.max(0, Number((item as any).unitTarget) || 0),
      unitPrize: Math.max(0, Number((item as any).unitPrize) || 0),
      ...(typeof (item as any).updatedAt === 'string' && (item as any).updatedAt
        ? { updatedAt: (item as any).updatedAt }
        : {}),
    });
  }
  return Array.from(byDate.values())
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
    .slice(-365);
}

function sanitizeSettingsShopMap(input: unknown): Record<string, boolean> {
  const clean: Record<string, boolean> = {};
  if (!input) return clean;
  let obj: any = input;
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input);
    } catch {
      return clean;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return clean;
  let count = 0;
  for (const [k, v] of Object.entries(obj)) {
    if (count >= 200) break;
    const key = String(k || '').trim();
    if (!key || key.length > 128) continue;
    if (typeof v === 'boolean') {
      clean[key] = v;
      count += 1;
    } else if (v === 1 || v === 0) {
      clean[key] = v === 1;
      count += 1;
    }
  }
  return clean;
}

async function updateSettings(db: any, settings: any) {
  const {
    hasAssistant,
    hasCustomerDetails,
    hasCustomerDetailsByShop,
    hasAssistantTargets,
    hasAssistantPrizeHistory,
    hasCustomExpenseCategories,
  } = await ensureSettingsFeatureColumns(db);
  let existingRow = await db.prepare("SELECT * FROM settings WHERE id = 'global'").first();
  const now = new Date().toISOString();

  if (!existingRow) {
    await db
      .prepare(
        `
        INSERT OR IGNORE INTO settings (
          id, business_name, currency_symbol, currency_code,
          tax_rate_percent, enable_tax, receipt_paper_width,
          low_stock_threshold_default, updated_at
        ) VALUES ('global', ?, ?, ?, 0, 0, '80mm', 5, ?)
      `
      )
      .bind(
        settings.businessName || 'Diocres Hardware&Retail Solutions',
        settings.currencySymbol || 'TSh',
        settings.currencyCode || 'TZS',
        now
      )
      .run()
      .catch(() => {});
    existingRow = await db.prepare("SELECT * FROM settings WHERE id = 'global'").first();
  }

  const setClauses = [
    'business_name = ?',
    'tagline = ?',
    'address = ?',
    'phone = ?',
    'email = ?',
    'currency_symbol = ?',
    'currency_code = ?',
    'tax_rate_percent = ?',
    'enable_tax = ?',
    'receipt_header_note = ?',
    'receipt_footer_note = ?',
    'receipt_paper_width = ?',
    'low_stock_threshold_default = ?',
    'updated_at = ?',
  ];
  const params: any[] = [
    settings.businessName || existingRow?.business_name || 'Diocres Hardware&Retail Solutions',
    settings.tagline !== undefined ? settings.tagline || null : existingRow?.tagline || null,
    settings.address !== undefined ? settings.address || null : existingRow?.address || null,
    settings.phone !== undefined ? settings.phone || null : existingRow?.phone || null,
    settings.email !== undefined ? settings.email || null : existingRow?.email || null,
    settings.currencySymbol || existingRow?.currency_symbol || 'TSh',
    settings.currencyCode || existingRow?.currency_code || 'TZS',
    settings.taxRatePercent !== undefined ? settings.taxRatePercent || 0 : existingRow?.tax_rate_percent || 0,
    settings.enableTax !== undefined ? (settings.enableTax ? 1 : 0) : existingRow?.enable_tax ? 1 : 0,
    settings.receiptHeaderNote !== undefined ? settings.receiptHeaderNote || null : existingRow?.receipt_header_note || null,
    settings.receiptFooterNote !== undefined ? settings.receiptFooterNote || null : existingRow?.receipt_footer_note || null,
    settings.receiptPaperWidth || existingRow?.receipt_paper_width || '80mm',
    settings.lowStockThresholdDefault !== undefined ? settings.lowStockThresholdDefault || 5 : existingRow?.low_stock_threshold_default || 5,
    now,
  ];

  if (hasAssistant) {
    setClauses.push('enable_sales_assistant = ?');
    params.push(
      settings.enableSalesAssistant !== undefined
        ? settings.enableSalesAssistant
          ? 1
          : 0
        : existingRow?.enable_sales_assistant
          ? 1
          : 0
    );
  }
  if (hasCustomerDetails) {
    setClauses.push('enable_customer_details = ?');
    params.push(
      settings.enableCustomerDetails !== undefined
        ? settings.enableCustomerDetails
          ? 1
          : 0
        : existingRow?.enable_customer_details
          ? 1
          : 0
    );
  }
  if (hasCustomerDetailsByShop) {
    const existingMap = sanitizeSettingsShopMap(existingRow?.customer_details_by_shop);
    const hasPatch = settings.customerDetailsByShopPatch !== undefined;
    const hasFullMap = settings.customerDetailsByShop !== undefined;
    const mergedMap = hasPatch
      ? { ...existingMap, ...sanitizeSettingsShopMap(settings.customerDetailsByShopPatch) }
      : hasFullMap
        ? { ...existingMap, ...sanitizeSettingsShopMap(settings.customerDetailsByShop) }
        : existingMap;
    setClauses.push('customer_details_by_shop = ?');
    params.push(JSON.stringify(mergedMap));
  }
  if (hasAssistantTargets) {
    setClauses.push('assistant_faida_target = ?');
    params.push(
      settings.assistantFaidaTarget !== undefined
        ? Math.max(0, Number(settings.assistantFaidaTarget) || 0)
        : Math.max(0, Number(existingRow?.assistant_faida_target) || 0)
    );
    setClauses.push('assistant_faida_prize = ?');
    params.push(
      settings.assistantFaidaPrize !== undefined
        ? Math.max(0, Number(settings.assistantFaidaPrize) || 0)
        : Math.max(0, Number(existingRow?.assistant_faida_prize) || 0)
    );
    setClauses.push('assistant_unit_target = ?');
    params.push(
      settings.assistantUnitTarget !== undefined
        ? Math.max(0, Number(settings.assistantUnitTarget) || 0)
        : Math.max(0, Number(existingRow?.assistant_unit_target) || 0)
    );
    setClauses.push('assistant_unit_prize = ?');
    params.push(
      settings.assistantUnitPrize !== undefined
        ? Math.max(0, Number(settings.assistantUnitPrize) || 0)
        : Math.max(0, Number(existingRow?.assistant_unit_prize) || 0)
    );
  }
  if (hasAssistantPrizeHistory) {
    const existingHistory = sanitizePushPrizeHistory(existingRow?.assistant_prize_history);
    const nextHistory =
      settings.assistantPrizeHistory !== undefined
        ? sanitizePushPrizeHistory(settings.assistantPrizeHistory)
        : existingHistory;
    setClauses.push('assistant_prize_history = ?');
    params.push(JSON.stringify(nextHistory));
    setClauses.push('assistant_prize_updated_at = ?');
    params.push(
      settings.assistantPrizeUpdatedAt !== undefined
        ? settings.assistantPrizeUpdatedAt || null
        : existingRow?.assistant_prize_updated_at || null
    );
  }
  if (hasCustomExpenseCategories) {
    const existingCats = sanitizePushCustomExpenseCategories(existingRow?.custom_expense_categories);
    const nextCats =
      settings.customExpenseCategories !== undefined
        ? sanitizePushCustomExpenseCategories(settings.customExpenseCategories)
        : existingCats;
    setClauses.push('custom_expense_categories = ?');
    params.push(JSON.stringify(nextCats));
  }

  await db
    .prepare(`UPDATE settings SET ${setClauses.join(', ')} WHERE id = 'global'`)
    .bind(...params)
    .run();
}

async function upsertCustomerRecord(db: any, payload: any) {
  await db
    .prepare(
      `
      CREATE TABLE IF NOT EXISTS customer_records (
        id TEXT PRIMARY KEY,
        customer_name TEXT NOT NULL,
        phone_number TEXT NOT NULL,
        image_urls TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `
    )
    .run();

  let hasExtended = false;
  try {
    const info = await db.prepare('PRAGMA table_info(customer_records)').all();
    const cols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    const migrations: [string, string][] = [
      ['sale_id', 'ALTER TABLE customer_records ADD COLUMN sale_id TEXT'],
      ['receipt_number', 'ALTER TABLE customer_records ADD COLUMN receipt_number TEXT'],
      ['shop_id', 'ALTER TABLE customer_records ADD COLUMN shop_id TEXT'],
      ['shop_name', 'ALTER TABLE customer_records ADD COLUMN shop_name TEXT'],
      ['sale_date', 'ALTER TABLE customer_records ADD COLUMN sale_date TEXT'],
      ['items_json', "ALTER TABLE customer_records ADD COLUMN items_json TEXT NOT NULL DEFAULT '[]'"],
      ['imei', 'ALTER TABLE customer_records ADD COLUMN imei TEXT'],
    ];
    for (const [col, ddl] of migrations) {
      if (!cols.has(col)) {
        await db.prepare(ddl).run();
      }
    }
    hasExtended = true;
  } catch {
    hasExtended = false;
  }

  const id = String(payload?.id || crypto.randomUUID()).trim();
  const customerName = String(payload?.customerName ?? payload?.customer_name ?? '').trim();
  const phoneNumber = String(payload?.phoneNumber ?? payload?.phone_number ?? '').trim();
  if (!customerName || !phoneNumber) {
    throw new Error('Customer name and phone number are required');
  }

  const rawUrls = Array.isArray(payload?.imageUrls)
    ? payload.imageUrls
    : Array.isArray(payload?.image_urls)
      ? payload.image_urls
      : [];
  const safeUrls = rawUrls
    .filter((u: unknown) => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
    .slice(0, 24);

  const items = Array.isArray(payload?.items) ? payload.items : [];
  const itemImeis = items
    .map((it: any) => (typeof it?.imei === 'string' ? it.imei.trim() : ''))
    .filter(Boolean);
  const imei =
    String(payload?.imei ?? '').trim().slice(0, 240) ||
    Array.from(new Set(itemImeis)).join(', ').slice(0, 240) ||
    null;
  const now = new Date().toISOString();
  const createdAt = String(payload?.createdAt ?? payload?.created_at ?? now);

  if (hasExtended) {
    await db
      .prepare(
        `
        INSERT INTO customer_records (
          id, customer_name, phone_number, image_urls, imei,
          sale_id, receipt_number, shop_id, shop_name, sale_date, items_json,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          customer_name = excluded.customer_name,
          phone_number = excluded.phone_number,
          image_urls = excluded.image_urls,
          imei = excluded.imei,
          sale_id = excluded.sale_id,
          receipt_number = excluded.receipt_number,
          shop_id = excluded.shop_id,
          shop_name = excluded.shop_name,
          sale_date = excluded.sale_date,
          items_json = excluded.items_json,
          updated_at = excluded.updated_at
      `
      )
      .bind(
        id,
        customerName,
        phoneNumber,
        JSON.stringify(safeUrls),
        imei,
        payload?.saleId || payload?.sale_id || null,
        payload?.receiptNumber || payload?.receipt_number || null,
        payload?.shopId || payload?.shop_id || null,
        payload?.shopName || payload?.shop_name || null,
        payload?.saleDate || payload?.sale_date || createdAt,
        JSON.stringify(items),
        createdAt,
        now
      )
      .run();
  } else {
    await db
      .prepare(
        `
        INSERT INTO customer_records (
          id, customer_name, phone_number, image_urls, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          customer_name = excluded.customer_name,
          phone_number = excluded.phone_number,
          image_urls = excluded.image_urls,
          updated_at = excluded.updated_at
      `
      )
      .bind(id, customerName, phoneNumber, JSON.stringify(safeUrls), createdAt, now)
      .run();
  }
}

async function deleteCustomerRecord(db: any, payload: any) {
  const id = String(payload?.id || payload || '').trim();
  if (!id) return;
  await db.prepare('DELETE FROM customer_records WHERE id = ?').bind(id).run();
}

async function syncDebtPaymentsSafe(db: any, debt: any) {
  if (!debt?.id || !Array.isArray(debt.payments) || debt.payments.length === 0) {
    return;
  }
  try {
    const info = await db.prepare('PRAGMA table_info(debt_payments)').all();
    const cols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    if (!cols.has('id') || !cols.has('debt_id') || !cols.has('amount')) {
      return;
    }

    for (const p of debt.payments) {
      if (!p?.id) continue;
      const colNames: string[] = ['id', 'debt_id', 'amount'];
      const colValues: any[] = [p.id, debt.id, Number(p.amount) || 0];

      const candidateFields: Array<[string, any]> = [
        ['payment_date', p.paymentDate || p.date || new Date().toISOString().slice(0, 10)],
        ['date', p.paymentDate || p.date || new Date().toISOString().slice(0, 10)],
        ['payment_method', p.paymentMethod || 'CASH'],
        ['paid_by_user_id', p.paidByUserId || null],
        ['paid_by_name', p.paidByName || p.recordedBy || null],
        ['recorded_by_user_id', p.paidByUserId || null],
        ['recorded_by_name', p.paidByName || p.recordedBy || null],
        ['notes', p.notes || null],
        ['remaining_after', p.remainingAfter !== undefined ? Number(p.remainingAfter) : null],
        ['created_at', p.createdAt || new Date().toISOString()],
      ];

      for (const [col, val] of candidateFields) {
        if (cols.has(col)) {
          colNames.push(col);
          colValues.push(val);
        }
      }

      const placeholders = colNames.map(() => '?').join(', ');
      await db
        .prepare(
          `INSERT INTO debt_payments (${colNames.join(', ')}) VALUES (${placeholders}) ON CONFLICT(id) DO NOTHING`
        )
        .bind(...colValues)
        .run();
    }
  } catch {
    // Non-fatal: preserve mobile & legacy D1 schema compatibility
  }
}

let debtsExtendedColsChecked = false;
let hasDebtsExtendedCols = false;

async function ensureDebtsExtendedColumns(db: any): Promise<boolean> {
  if (debtsExtendedColsChecked) return hasDebtsExtendedCols;
  debtsExtendedColsChecked = true;
  try {
    const info = await db.prepare('PRAGMA table_info(debts)').all();
    const cols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
    const needed = [
      { name: 'paid_at', type: 'TEXT' },
      { name: 'paid_by_user_id', type: 'TEXT' },
      { name: 'paid_by_name', type: 'TEXT' },
      { name: 'payment_notes', type: 'TEXT' },
      { name: 'is_stock_loan', type: 'INTEGER DEFAULT 0' },
      { name: 'shop_name', type: 'TEXT' },
      { name: 'items_json', type: 'TEXT' },
      { name: 'assistant_name', type: 'TEXT' },
      { name: 'stock_deducted', type: 'INTEGER DEFAULT 0' },
      { name: 'converted_sale_id', type: 'TEXT' },
      { name: 'converted_receipt_number', type: 'TEXT' },
      { name: 'converted_sale_date', type: 'TEXT' },
    ];
    for (const col of needed) {
      if (!cols.has(col.name)) {
        try {
          await db.prepare(`ALTER TABLE debts ADD COLUMN ${col.name} ${col.type}`).run();
          cols.add(col.name);
        } catch {
          // Ignore if ALTER TABLE is restricted or concurrent
        }
      }
    }
    hasDebtsExtendedCols =
      cols.has('is_stock_loan') && cols.has('items_json') && cols.has('converted_sale_id');
  } catch {
    hasDebtsExtendedCols = false;
  }
  return hasDebtsExtendedCols;
}

async function createDebt(db: any, debt: any) {
  const amountVal = Number(debt.amount ?? 0);
  const paidVal = Number(debt.paidAmount ?? 0);
  const remainingVal =
    debt.remainingAmount !== undefined && debt.remainingAmount !== null
      ? Number(debt.remainingAmount)
      : Math.max(0, amountVal - paidVal);
  const nowIso = new Date().toISOString();

  const hasExtCols = await ensureDebtsExtendedColumns(db);
  const existingDebt = await db
    .prepare('SELECT id, stock_deducted FROM debts WHERE id = ?')
    .bind(debt.id)
    .first()
    .catch(() => null);

  const items = Array.isArray(debt.items) ? debt.items : [];
  const isStockLoan = Boolean(debt.isStockLoan && items.length > 0);
  const shouldDeductStock = isStockLoan && !existingDebt;

  if (shouldDeductStock) {
    await validateSaleItemsStockAvailability(db, debt.shopName, items);
  }

  await db
    .prepare(
      `
    INSERT INTO debts (
      id, type, debtor_name, product_description, amount, paid_amount,
      remaining_amount, due_date, contact, notes, status,
      created_by_user_id, created_by_name, shop_id, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      type = excluded.type, debtor_name = excluded.debtor_name,
      product_description = excluded.product_description, amount = excluded.amount,
      paid_amount = excluded.paid_amount, remaining_amount = excluded.remaining_amount,
      due_date = excluded.due_date, contact = excluded.contact,
      notes = excluded.notes, status = excluded.status,
      updated_at = excluded.updated_at
  `
    )
    .bind(
      debt.id,
      debt.type,
      debt.debtorName,
      debt.productDescription || null,
      amountVal,
      paidVal,
      remainingVal,
      debt.dueDate || null,
      debt.contact || null,
      debt.notes || null,
      debt.status || 'PENDING',
      debt.createdByUserId,
      debt.createdByName,
      debt.shopId || null,
      debt.createdAt || nowIso,
      nowIso
    )
    .run();

  if (hasExtCols) {
    await db
      .prepare(
        `UPDATE debts SET
          paid_at = ?, paid_by_user_id = ?, paid_by_name = ?, payment_notes = ?,
          is_stock_loan = ?, shop_name = ?, items_json = ?, assistant_name = ?,
          stock_deducted = ?, converted_sale_id = ?, converted_receipt_number = ?, converted_sale_date = ?
        WHERE id = ?`
      )
      .bind(
        debt.paidAt || null,
        debt.paidByUserId || null,
        debt.paidByName || null,
        debt.paymentNotes || null,
        isStockLoan ? 1 : 0,
        debt.shopName || null,
        items.length > 0 ? JSON.stringify(items) : null,
        debt.assistantName || null,
        isStockLoan ? 1 : Number(debt.stockDeducted ? 1 : 0),
        debt.convertedSaleId || null,
        debt.convertedReceiptNumber || null,
        debt.convertedSaleDate || null,
        debt.id
      )
      .run();
  }

  if (shouldDeductStock) {
    const runningStock = new Map<string, number>();
    const shortDebtId = String(debt.id || '').slice(-6);
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const qty = Number(item?.quantity || 0);
      if (!item?.productId || !Number.isFinite(qty) || qty <= 0) continue;

      let prevQty: number;
      if (runningStock.has(item.productId)) {
        prevQty = runningStock.get(item.productId)!;
      } else {
        const prodRow = await db
          .prepare('SELECT current_stock FROM products WHERE id = ?')
          .bind(item.productId)
          .first();
        prevQty = Number(prodRow?.current_stock ?? 0);
      }

      const nextQty = Number((prevQty - qty).toFixed(4));
      runningStock.set(item.productId, nextQty);

      await db
        .prepare('UPDATE products SET current_stock = ?, updated_at = ? WHERE id = ?')
        .bind(nextQty, nowIso, item.productId)
        .run();

      const effectiveShopId = item.shopId || debt.shopId || '';
      await syncShopFloorStoreStocksMap(db, item.productId, effectiveShopId, nextQty, nowIso);

      await insertMovementOnly(db, {
        id: `debt-lend-mov-${debt.id}-${idx}`,
        shopId: effectiveShopId,
        shopName: debt.shopName || null,
        productId: item.productId,
        productName: item.productName || 'Product',
        previousQty: prevQty,
        changeQty: -qty,
        newQty: nextQty,
        type: 'ADJUSTMENT',
        reason: `Lent from stock to ${debt.debtorName || 'Customer'} (Debt #${shortDebtId})`,
        costValue: Number((qty * Number(item.purchasePrice || 0)).toFixed(2)),
        referenceId: debt.id,
        userId: debt.createdByUserId || 'system',
        userName: debt.createdByName || 'Staff',
        createdAt: debt.createdAt || nowIso,
      });
    }
  }

  await syncDebtPaymentsSafe(db, debt);
}

async function updateDebt(db: any, debt: any) {
  const amountVal = Number(debt.amount ?? 0);
  const paidVal = Number(debt.paidAmount ?? 0);
  const remainingVal =
    debt.remainingAmount !== undefined && debt.remainingAmount !== null
      ? Number(debt.remainingAmount)
      : Math.max(0, amountVal - paidVal);
  const nowIso = new Date().toISOString();

  const hasExtCols = await ensureDebtsExtendedColumns(db);
  const existing = hasExtCols
    ? await db
        .prepare('SELECT id, shop_id, shop_name, is_stock_loan, converted_sale_id, items_json, created_by_user_id, created_by_name FROM debts WHERE id = ?')
        .bind(debt.id)
        .first()
        .catch(() => null)
    : null;

  const items = Array.isArray(debt.items) ? debt.items : [];
  if (
    existing &&
    Number(existing.is_stock_loan) === 1 &&
    !existing.converted_sale_id &&
    debt._stockItemsChanged
  ) {
    let oldItems: any[] = [];
    try {
      if (existing.items_json) {
        const parsed = JSON.parse(existing.items_json);
        if (Array.isArray(parsed)) oldItems = parsed;
      }
    } catch {
      oldItems = [];
    }

    await validateSaleEditStockAvailability(
      db,
      debt.shopName || existing.shop_name,
      oldItems,
      items
    );

    await applySaleItemsStockDelta(db, {
      saleId: debt.id,
      shopId: debt.shopId || existing.shop_id,
      shopName: debt.shopName || existing.shop_name,
      receiptNumber: `Debt ${debt.debtorName || ''}`,
      oldItems,
      newItems: items,
      userId: debt.updatedByUserId || debt.createdByUserId || existing.created_by_user_id || 'system',
      userName: debt.updatedByName || debt.createdByName || existing.created_by_name || 'Staff',
      reason: `Stock Loan Edit (${debt.debtorName || debt.id})`,
      movementIdPrefix: `debtedit-${debt.id}-${nowIso}`,
      nowIso,
    });
  }

  await db
    .prepare(
      `
    UPDATE debts SET
      type = ?, debtor_name = ?, product_description = ?, amount = ?,
      paid_amount = ?, remaining_amount = ?, due_date = ?, contact = ?,
      notes = ?, status = ?, updated_at = ?
    WHERE id = ?
  `
    )
    .bind(
      debt.type,
      debt.debtorName,
      debt.productDescription || null,
      amountVal,
      paidVal,
      remainingVal,
      debt.dueDate || null,
      debt.contact || null,
      debt.notes || null,
      debt.status || 'PENDING',
      nowIso,
      debt.id
    )
    .run();

  if (hasExtCols) {
    await db
      .prepare(
        `UPDATE debts SET
          paid_at = COALESCE(?, paid_at),
          paid_by_user_id = COALESCE(?, paid_by_user_id),
          paid_by_name = COALESCE(?, paid_by_name),
          payment_notes = COALESCE(?, payment_notes),
          shop_id = COALESCE(?, shop_id),
          shop_name = COALESCE(?, shop_name),
          is_stock_loan = ?,
          items_json = COALESCE(?, items_json),
          assistant_name = ?,
          stock_deducted = COALESCE(?, stock_deducted),
          converted_sale_id = COALESCE(?, converted_sale_id),
          converted_receipt_number = COALESCE(?, converted_receipt_number),
          converted_sale_date = COALESCE(?, converted_sale_date)
        WHERE id = ?`
      )
      .bind(
        debt.paidAt || null,
        debt.paidByUserId || null,
        debt.paidByName || null,
        debt.paymentNotes || null,
        debt.shopId || null,
        debt.shopName || null,
        debt.isStockLoan ? 1 : 0,
        items.length > 0 ? JSON.stringify(items) : null,
        debt.assistantName || null,
        debt.stockDeducted !== undefined ? (debt.stockDeducted ? 1 : 0) : null,
        debt.convertedSaleId || null,
        debt.convertedReceiptNumber || null,
        debt.convertedSaleDate || null,
        debt.id
      )
      .run();
  }

  await syncDebtPaymentsSafe(db, debt);
}

// ──────────────────────────────────────────────────────────
// STORE TRANSFER
// ──────────────────────────────────────────────────────────

async function transferStoreToShop(db: any, transfer: any) {
  const now = new Date().toISOString();

  // Validate store exists (FK pre-check for inventory_movements.store_id)
  if (transfer.storeId) {
    const store = await db
      .prepare('SELECT id FROM stores WHERE id = ?')
      .bind(transfer.storeId)
      .first();
    if (!store) {
      throw new Error(
        `Store ${transfer.storeId} does not exist in DB. Push the store before transferring.`
      );
    }
  }

  await ensureProductStoreColumns(db);

  const product = await db
    .prepare(
      'SELECT current_stock, store_stock, unit, name FROM products WHERE id = ?'
    )
    .bind(transfer.productId)
    .first();

  if (!product) throw new Error('Product not found');

  const currentShopStock = Math.max(0, Number(product.current_stock) || 0);
  const currentStoreStock = Math.max(0, Number(product.store_stock) || 0);

  if (currentStoreStock < transfer.quantity) {
    throw new Error(
      `${transfer.storeName || 'Store'} has ${currentStoreStock} ${product.unit || 'pcs'} of "${product.name}", you cannot transfer ${transfer.quantity}.`
    );
  }

  const newShopStock = currentShopStock + transfer.quantity;
  const newStoreStock = currentStoreStock - transfer.quantity;

  await db
    .prepare(
      `UPDATE products 
       SET current_stock = ?, store_stock = ?, updated_at = ? 
       WHERE id = ?`
    )
    .bind(newShopStock, newStoreStock, now, transfer.productId)
    .run();

  if (transfer.nextStoreStocks || transfer.nextStoreDetails) {
    try {
      const storeColsOk = await ensureProductStoreColumns(db);
      if (storeColsOk) {
        if (transfer.nextStoreStocks && transfer.nextStoreDetails) {
          await db
            .prepare(
              'UPDATE products SET store_stocks = ?, store_details = ? WHERE id = ?'
            )
            .bind(
              JSON.stringify(transfer.nextStoreStocks),
              JSON.stringify(transfer.nextStoreDetails),
              transfer.productId
            )
            .run();
        } else if (transfer.nextStoreStocks) {
          await db
            .prepare('UPDATE products SET store_stocks = ? WHERE id = ?')
            .bind(JSON.stringify(transfer.nextStoreStocks), transfer.productId)
            .run();
        }
      }
    } catch {
      // Ignore if optional store columns are unavailable
    }
  }

  await db
    .prepare(
      `
    INSERT INTO inventory_movements (
      id, shop_id, shop_name, product_id, product_name, store_id,
      previous_qty, change_qty, new_qty, type, reason, 
      reference_id, user_id, user_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `
    )
    .bind(
      crypto.randomUUID(),
      transfer.shopId,
      transfer.shopName || null,
      transfer.productId,
      product.name,
      transfer.storeId,
      currentShopStock,
      transfer.quantity,
      newShopStock,
      'STORE_TRANSFER',
      `Transferred IN from ${transfer.storeName || 'Store'}`,
      transfer.transferId || null,
      transfer.transferredById,
      transfer.transferredByName,
      now
    )
    .run();

  await db
    .prepare(
      `
    INSERT INTO inventory_movements (
      id, shop_id, shop_name, product_id, product_name, store_id,
      previous_qty, change_qty, new_qty, type, reason, 
      reference_id, user_id, user_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `
    )
    .bind(
      crypto.randomUUID(),
      transfer.shopId,
      transfer.shopName || null,
      transfer.productId,
      product.name,
      transfer.storeId,
      currentStoreStock,
      -transfer.quantity,
      newStoreStock,
      'STORE_TRANSFER',
      `Transferred OUT to Shop`,
      transfer.transferId || null,
      transfer.transferredById,
      transfer.transferredByName,
      now
    )
    .run();
}

const STOCK_TRANSFERS_CREATE_SQL = (tableName: string) => `
  CREATE TABLE IF NOT EXISTS ${tableName} (
    id TEXT PRIMARY KEY,
    transfer_number TEXT,
    transfer_date TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    source_location TEXT,
    source_shop_id TEXT NOT NULL,
    source_shop_name TEXT,
    dest_type TEXT NOT NULL,
    dest_id TEXT NOT NULL,
    dest_name TEXT NOT NULL,
    dest_location TEXT,
    dest_shop_id TEXT NOT NULL,
    dest_shop_name TEXT,
    status TEXT NOT NULL DEFAULT 'COMPLETED',
    shipping_charges REAL DEFAULT 0,
    notice TEXT,
    items_json TEXT NOT NULL,
    total_units INTEGER DEFAULT 0,
    total_amount REAL DEFAULT 0,
    created_by_user_id TEXT,
    created_by_name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`;

let stockTransfersSchemaReady = false;

async function ensureStockTransfersTable(db: any) {
  if (stockTransfersSchemaReady) return;

  await db.prepare(STOCK_TRANSFERS_CREATE_SQL('stock_transfers')).run();

  const info = await db.prepare('PRAGMA table_info(stock_transfers)').all();
  const columns = (info?.results || []) as Array<{ name: string; notnull?: number }>;
  const colNames = new Set(columns.map(c => String(c.name || '').toLowerCase()));

  const isLegacySchema =
    !colNames.has('items_json') ||
    !colNames.has('source_id') ||
    !colNames.has('dest_id') ||
    columns.some(
      c =>
        ['store_id', 'shop_id', 'product_id', 'quantity', 'transferred_by_id', 'transferred_by_name'].includes(
          String(c.name || '').toLowerCase()
        ) && Number(c.notnull || 0) === 1
    );

  if (isLegacySchema) {
    // Migrate legacy single-product stock_transfers table to the multi-product schema
    await db.prepare('DROP TABLE IF EXISTS stock_transfers_v2').run();
    await db.prepare(STOCK_TRANSFERS_CREATE_SQL('stock_transfers_v2')).run();

    try {
      const legacyRows = await db.prepare('SELECT * FROM stock_transfers').all();
      for (const row of legacyRows?.results || []) {
        const createdAt = row.created_at || new Date().toISOString();
        const qty = Number(row.quantity || 0);
        const itemsJson = row.items_json
          ? String(row.items_json)
          : JSON.stringify(
              row.product_id
                ? [
                    {
                      productId: String(row.product_id),
                      productName: String(row.product_id),
                      quantity: qty,
                      unitPrice: 0,
                      subtotal: 0,
                    },
                  ]
                : []
            );

        await db
          .prepare(
            `
            INSERT OR REPLACE INTO stock_transfers_v2 (
              id, transfer_number, transfer_date,
              source_type, source_id, source_name, source_location, source_shop_id, source_shop_name,
              dest_type, dest_id, dest_name, dest_location, dest_shop_id, dest_shop_name,
              status, shipping_charges, notice, items_json,
              total_units, total_amount, created_by_user_id, created_by_name,
              created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `
          )
          .bind(
            row.id,
            row.transfer_number || `TRF-${String(row.id || '').slice(0, 6).toUpperCase()}`,
            row.transfer_date || String(createdAt).slice(0, 10),
            row.source_type || 'STORE',
            row.source_id || row.store_id || '',
            row.source_name || 'Store',
            row.source_location || null,
            row.source_shop_id || row.shop_id || '',
            row.source_shop_name || null,
            row.dest_type || 'SHOP',
            row.dest_id || row.shop_id || '',
            row.dest_name || 'Shop',
            row.dest_location || null,
            row.dest_shop_id || row.shop_id || '',
            row.dest_shop_name || null,
            row.status || 'COMPLETED',
            Number(row.shipping_charges || 0),
            row.notice || row.notes || null,
            itemsJson,
            Number(row.total_units ?? qty),
            Number(row.total_amount || 0),
            row.created_by_user_id || row.transferred_by_id || null,
            row.created_by_name || row.transferred_by_name || null,
            createdAt,
            row.updated_at || createdAt
          )
          .run();
      }
    } catch (migrateErr: any) {
      console.error('[push] Legacy stock_transfers row copy warning:', migrateErr?.message || migrateErr);
    }

    await db.prepare('DROP TABLE stock_transfers').run();
    await db.prepare('ALTER TABLE stock_transfers_v2 RENAME TO stock_transfers').run();
    stockTransfersSchemaReady = true;
    return;
  }

  // Ensure any newer optional columns exist on an already-migrated table
  const requiredColumns: Array<{ name: string; sqlType: string }> = [
    { name: 'transfer_number', sqlType: 'TEXT' },
    { name: 'transfer_date', sqlType: "TEXT DEFAULT ''" },
    { name: 'source_type', sqlType: "TEXT DEFAULT 'STORE'" },
    { name: 'source_id', sqlType: "TEXT DEFAULT ''" },
    { name: 'source_name', sqlType: "TEXT DEFAULT 'Source'" },
    { name: 'source_location', sqlType: 'TEXT' },
    { name: 'source_shop_id', sqlType: "TEXT DEFAULT ''" },
    { name: 'source_shop_name', sqlType: 'TEXT' },
    { name: 'dest_type', sqlType: "TEXT DEFAULT 'SHOP'" },
    { name: 'dest_id', sqlType: "TEXT DEFAULT ''" },
    { name: 'dest_name', sqlType: "TEXT DEFAULT 'Destination'" },
    { name: 'dest_location', sqlType: 'TEXT' },
    { name: 'dest_shop_id', sqlType: "TEXT DEFAULT ''" },
    { name: 'dest_shop_name', sqlType: 'TEXT' },
    { name: 'status', sqlType: "TEXT DEFAULT 'COMPLETED'" },
    { name: 'shipping_charges', sqlType: 'REAL DEFAULT 0' },
    { name: 'notice', sqlType: 'TEXT' },
    { name: 'items_json', sqlType: "TEXT DEFAULT '[]'" },
    { name: 'total_units', sqlType: 'INTEGER DEFAULT 0' },
    { name: 'total_amount', sqlType: 'REAL DEFAULT 0' },
    { name: 'created_by_user_id', sqlType: 'TEXT' },
    { name: 'created_by_name', sqlType: 'TEXT' },
    { name: 'updated_at', sqlType: "TEXT DEFAULT ''" },
  ];

  for (const col of requiredColumns) {
    if (!colNames.has(col.name)) {
      try {
        await db
          .prepare(`ALTER TABLE stock_transfers ADD COLUMN ${col.name} ${col.sqlType}`)
          .run();
      } catch {
        // Ignore if concurrently added
      }
    }
  }

  stockTransfersSchemaReady = true;
}

async function upsertStockTransfer(db: any, t: any) {
  await ensureStockTransfersTable(db);
  const now = new Date().toISOString();
  await db
    .prepare(
      `
      INSERT INTO stock_transfers (
        id, transfer_number, transfer_date,
        source_type, source_id, source_name, source_location, source_shop_id, source_shop_name,
        dest_type, dest_id, dest_name, dest_location, dest_shop_id, dest_shop_name,
        status, shipping_charges, notice, items_json,
        total_units, total_amount, created_by_user_id, created_by_name,
        created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        transfer_number = excluded.transfer_number,
        transfer_date = excluded.transfer_date,
        source_type = excluded.source_type,
        source_id = excluded.source_id,
        source_name = excluded.source_name,
        source_location = excluded.source_location,
        source_shop_id = excluded.source_shop_id,
        source_shop_name = excluded.source_shop_name,
        dest_type = excluded.dest_type,
        dest_id = excluded.dest_id,
        dest_name = excluded.dest_name,
        dest_location = excluded.dest_location,
        dest_shop_id = excluded.dest_shop_id,
        dest_shop_name = excluded.dest_shop_name,
        status = excluded.status,
        shipping_charges = excluded.shipping_charges,
        notice = excluded.notice,
        items_json = excluded.items_json,
        total_units = excluded.total_units,
        total_amount = excluded.total_amount,
        updated_at = excluded.updated_at
    `
    )
    .bind(
      t.id,
      t.transferNumber || null,
      t.transferDate || now.slice(0, 10),
      t.sourceType || 'STORE',
      t.sourceId || '',
      t.sourceName || 'Source',
      t.sourceLocation || null,
      t.sourceShopId || '',
      t.sourceShopName || null,
      t.destType || 'SHOP',
      t.destId || '',
      t.destName || 'Destination',
      t.destLocation || null,
      t.destShopId || '',
      t.destShopName || null,
      t.status || 'COMPLETED',
      Number(t.shippingCharges || 0),
      t.notice || null,
      JSON.stringify(t.items || []),
      Number(t.totalUnits || 0),
      Number(t.totalAmount || 0),
      t.createdByUserId || null,
      t.createdByName || null,
      t.createdAt || now,
      t.updatedAt || now
    )
    .run();
}

async function deleteStockTransfer(db: any, payload: any) {
  try {
    await ensureStockTransfersTable(db);
    await db
      .prepare('DELETE FROM stock_transfers WHERE id = ?')
      .bind(payload.id)
      .run();
  } catch {
    // Ignore if table doesn't exist
  }
  try {
    await db
      .prepare("DELETE FROM inventory_movements WHERE reference_id = ? AND type = 'STORE_TRANSFER'")
      .bind(payload.id)
      .run();
  } catch {
    // Ignore optional movement cleanup failure
  }
}
