// functions/api/sync/pull.ts
import { getSyncWatermark } from '../../../shared/syncWatermark';
import { ensureShopsAssistantsColumn, hydrateShopRow } from '../../../shared/shopAssistants';

export async function onRequestOptions() {
  return new Response(null, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-ID',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet(context: any) {
  const { request, env } = context;
  const url = new URL(request.url);
  const rawSince = url.searchParams.get('since');
  const forceFull = url.searchParams.get('full') === '1';
  const rawRevision = Number(url.searchParams.get('revision') || 0);
  const clientRevision = Number.isFinite(rawRevision) && rawRevision > 0 ? Math.floor(rawRevision) : 0;

  const hasSince = !forceFull && Boolean(rawSince && rawSince.trim() !== '');
  const since = hasSince ? rawSince!.trim() : new Date(0).toISOString();

  try {
    // 1 single primary-key row read to check if anything changed since client's cached revision
    const watermark = await getSyncWatermark(env.DB);
    const serverTime = new Date().toISOString();

    if (
      hasSince &&
      clientRevision > 0 &&
      watermark.revision > 0 &&
      clientRevision === watermark.revision
    ) {
      return new Response(
        JSON.stringify({
          success: true,
          unchanged: true,
          isDelta: true,
          revision: watermark.revision,
          serverTime: watermark.lastUpdatedAt || serverTime,
          tombstones: [],
        }),
        {
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          },
        }
      );
    }

    const state: any = {};

    // ═══════════════════════════════════════════════════════
    // SHOPS
    // ═══════════════════════════════════════════════════════
    await ensureShopsAssistantsColumn(env.DB);
    const shopsResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM shops WHERE updated_at >= ? OR created_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM shops ORDER BY created_at DESC').all();
    state.shops = (shopsResult.results || []).map(hydrateShopRow);

    // ═══════════════════════════════════════════════════════
    // STORES (WAREHOUSES)
    // ═══════════════════════════════════════════════════════
    try {
      const storesResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM stores WHERE updated_at >= ? OR created_at >= ?'
          )
            .bind(since, since)
            .all()
        : await env.DB.prepare('SELECT * FROM stores ORDER BY created_at DESC').all();
      state.stores = storesResult.results || [];
    } catch {
      try {
        const fallbackStores = await env.DB.prepare('SELECT * FROM stores').all();
        state.stores = fallbackStores.results || [];
      } catch {
        state.stores = [];
      }
    }

    // ═══════════════════════════════════════════════════════
    // USERS (Delta when `since` provided, full on initial pull)
    // ═══════════════════════════════════════════════════════
    const usersResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM users WHERE updated_at >= ? OR created_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM users').all();
    state.users = usersResult.results || [];

    // ═══════════════════════════════════════════════════════
    // CATEGORIES
    // ═══════════════════════════════════════════════════════
    const categoriesResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM categories WHERE updated_at >= ? OR created_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM categories').all();
    state.categories = categoriesResult.results || [];

    // ═══════════════════════════════════════════════════════
    // PRODUCTS
    // ═══════════════════════════════════════════════════════
    const productsResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM products WHERE updated_at >= ? OR created_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM products').all();
    state.products = productsResult.results || [];

    // ═══════════════════════════════════════════════════════
    // PRODUCT IMAGES
    // ═══════════════════════════════════════════════════════
    const productImagesResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM product_images WHERE updated_at >= ? OR created_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM product_images').all();
    state.productImages = productImagesResult.results || [];

    // ═══════════════════════════════════════════════════════
    // SALES — filtered by updated_at (so approved edits re-sync)
    // ═══════════════════════════════════════════════════════
    const salesResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM sales WHERE updated_at >= ? OR created_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM sales').all();
    state.sales = salesResult.results || [];

    const saleItemsResult = hasSince
      ? await env.DB.prepare(`
          SELECT si.* FROM sale_items si
          JOIN sales s ON si.sale_id = s.id
          WHERE s.updated_at >= ? OR s.created_at >= ?
        `)
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM sale_items').all();
    state.saleItems = saleItemsResult.results || [];

    // ═══════════════════════════════════════════════════════
    // SAFETY NET: include sales for recently approved edit requests
    // (only scoped to `since` on delta pulls to avoid full-history reads)
    // ═══════════════════════════════════════════════════════
    const approvedEditRequests = hasSince
      ? await env.DB.prepare(
          "SELECT sale_id FROM sale_edit_requests WHERE status = 'APPROVED' AND (reviewed_at >= ? OR created_at >= ?)"
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare(
          "SELECT sale_id FROM sale_edit_requests WHERE status = 'APPROVED'"
        ).all();

    const existingSaleIds = new Set<string>(
      (state.sales || []).map((s: any) => s.id).filter(Boolean)
    );
    const missingApprovedSaleIds: string[] = Array.from(
      new Set<string>(
        (approvedEditRequests.results || [])
          .map((r: any) => String(r.sale_id || ''))
          .filter((id: string) => Boolean(id) && !existingSaleIds.has(id))
      )
    );

    if (missingApprovedSaleIds.length > 0) {
      const placeholders = missingApprovedSaleIds.map(() => '?').join(',');

      const extraSalesResult = await env.DB.prepare(
        `SELECT * FROM sales WHERE id IN (${placeholders})`
      )
        .bind(...missingApprovedSaleIds)
        .all();

      const extraItemsResult = await env.DB.prepare(
        `SELECT * FROM sale_items WHERE sale_id IN (${placeholders})`
      )
        .bind(...missingApprovedSaleIds)
        .all();

      const salesById = new Map<string, any>();
      (state.sales || []).forEach((s: any) => salesById.set(s.id, s));
      (extraSalesResult.results || []).forEach((s: any) => salesById.set(s.id, s));
      state.sales = Array.from(salesById.values());

      const itemsById = new Map<string, any>();
      (state.saleItems || []).forEach((i: any) => itemsById.set(i.id, i));
      (extraItemsResult.results || []).forEach((i: any) => itemsById.set(i.id, i));
      state.saleItems = Array.from(itemsById.values());
    }

    // ═══════════════════════════════════════════════════════
    // PURCHASES (includes updated_at so edits & returns re-sync)
    // ═══════════════════════════════════════════════════════
    try {
      const purchasesResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM purchases WHERE updated_at >= ? OR created_at >= ? ORDER BY created_at DESC'
          )
            .bind(since, since)
            .all()
        : await env.DB.prepare('SELECT * FROM purchases ORDER BY created_at DESC').all();
      state.purchases = purchasesResult.results || [];

      const purchaseItemsResult = hasSince
        ? await env.DB.prepare(`
            SELECT pi.* FROM purchase_items pi
            JOIN purchases p ON pi.purchase_id = p.id
            WHERE p.updated_at >= ? OR p.created_at >= ?
          `)
            .bind(since, since)
            .all()
        : await env.DB.prepare('SELECT * FROM purchase_items').all();
      state.purchaseItems = purchaseItemsResult.results || [];
    } catch {
      const purchasesResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM purchases WHERE created_at >= ? ORDER BY created_at DESC'
          )
            .bind(since)
            .all()
        : await env.DB.prepare('SELECT * FROM purchases ORDER BY created_at DESC').all();
      state.purchases = purchasesResult.results || [];

      const purchaseItemsResult = hasSince
        ? await env.DB.prepare(`
            SELECT pi.* FROM purchase_items pi
            JOIN purchases p ON pi.purchase_id = p.id
            WHERE p.created_at >= ?
          `)
            .bind(since)
            .all()
        : await env.DB.prepare('SELECT * FROM purchase_items').all();
      state.purchaseItems = purchaseItemsResult.results || [];
    }

    // ═══════════════════════════════════════════════════════
    // PURCHASE RETURNS
    // ═══════════════════════════════════════════════════════
    try {
      const returnsResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM purchase_returns WHERE created_at >= ? ORDER BY created_at DESC'
          )
            .bind(since)
            .all()
        : await env.DB.prepare('SELECT * FROM purchase_returns ORDER BY created_at DESC').all();
      state.purchaseReturns = returnsResult.results || [];

      const returnItemsResult = hasSince
        ? await env.DB.prepare(`
            SELECT pri.* FROM purchase_return_items pri
            JOIN purchase_returns pr ON pri.return_id = pr.id
            WHERE pr.created_at >= ?
          `)
            .bind(since)
            .all()
        : await env.DB.prepare('SELECT * FROM purchase_return_items').all();
      state.purchaseReturnItems = returnItemsResult.results || [];
    } catch {
      state.purchaseReturns = [];
      state.purchaseReturnItems = [];
    }

    // ═══════════════════════════════════════════════════════
    // SALE RETURNS
    // ═══════════════════════════════════════════════════════
    try {
      const saleReturnsResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM sale_returns WHERE created_at >= ? ORDER BY created_at DESC'
          )
            .bind(since)
            .all()
        : await env.DB.prepare('SELECT * FROM sale_returns ORDER BY created_at DESC').all();
      state.saleReturns = saleReturnsResult.results || [];

      const saleReturnItemsResult = hasSince
        ? await env.DB.prepare(`
            SELECT sri.* FROM sale_return_items sri
            JOIN sale_returns sr ON sri.return_id = sr.id
            WHERE sr.created_at >= ?
          `)
            .bind(since)
            .all()
        : await env.DB.prepare('SELECT * FROM sale_return_items').all();
      state.saleReturnItems = saleReturnItemsResult.results || [];
    } catch {
      state.saleReturns = [];
      state.saleReturnItems = [];
    }

    // ═══════════════════════════════════════════════════════
    // EXPENSES
    // ═══════════════════════════════════════════════════════
    try {
      const expensesResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM expenses WHERE updated_at >= ? OR created_at >= ?'
          )
            .bind(since, since)
            .all()
        : await env.DB.prepare('SELECT * FROM expenses ORDER BY created_at DESC').all();
      state.expenses = expensesResult.results || [];
    } catch {
      const expensesResult = hasSince
        ? await env.DB.prepare('SELECT * FROM expenses WHERE created_at >= ?').bind(since).all()
        : await env.DB.prepare('SELECT * FROM expenses ORDER BY created_at DESC').all();
      state.expenses = expensesResult.results || [];
    }

    // ═══════════════════════════════════════════════════════
    // INVENTORY MOVEMENTS
    // ═══════════════════════════════════════════════════════
    const movementsResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM inventory_movements WHERE created_at >= ?'
        )
          .bind(since)
          .all()
      : await env.DB.prepare('SELECT * FROM inventory_movements').all();
    state.movements = movementsResult.results || [];

    // ═══════════════════════════════════════════════════════
    // STOCK TRANSFERS
    // ═══════════════════════════════════════════════════════
    try {
      const transfersResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM stock_transfers WHERE updated_at >= ? OR created_at >= ?'
          )
            .bind(since, since)
            .all()
        : await env.DB.prepare('SELECT * FROM stock_transfers ORDER BY created_at DESC').all();
      state.stockTransfers = transfersResult.results || [];
    } catch {
      try {
        const fallbackTransfers = hasSince
          ? await env.DB.prepare(
              'SELECT * FROM stock_transfers WHERE created_at >= ? ORDER BY created_at DESC'
            )
              .bind(since)
              .all()
          : await env.DB.prepare('SELECT * FROM stock_transfers ORDER BY created_at DESC').all();
        state.stockTransfers = fallbackTransfers.results || [];
      } catch {
        state.stockTransfers = [];
      }
    }

    // ═══════════════════════════════════════════════════════
    // DEBTS & DEBT PAYMENTS
    // ═══════════════════════════════════════════════════════
    const debtsResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM debts WHERE updated_at >= ? OR created_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM debts').all();
    state.debts = debtsResult.results || [];

    if (hasSince) {
      try {
        const debtPaymentsResult = await env.DB.prepare(`
          SELECT dp.* FROM debt_payments dp
          JOIN debts d ON dp.debt_id = d.id
          WHERE d.updated_at >= ? OR dp.created_at >= ?
        `)
          .bind(since, since)
          .all();
        state.debtPayments = debtPaymentsResult.results || [];
      } catch {
        const debtPaymentsResult = await env.DB.prepare(
          'SELECT * FROM debt_payments WHERE created_at >= ?'
        )
          .bind(since)
          .all()
          .catch(() => ({ results: [] }));
        state.debtPayments = debtPaymentsResult.results || [];
      }
    } else {
      const debtPaymentsResult = await env.DB.prepare('SELECT * FROM debt_payments').all();
      state.debtPayments = debtPaymentsResult.results || [];
    }

    // ═══════════════════════════════════════════════════════
    // SALE EDIT REQUESTS (Delta-filtered by created_at / reviewed_at)
    // ═══════════════════════════════════════════════════════
    const saleEditRequestsResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM sale_edit_requests WHERE created_at >= ? OR reviewed_at >= ?'
        )
          .bind(since, since)
          .all()
      : await env.DB.prepare('SELECT * FROM sale_edit_requests').all();
    state.saleEditRequests = saleEditRequestsResult.results || [];

    // ═══════════════════════════════════════════════════════
    // CUSTOMER RECORDS
    // ═══════════════════════════════════════════════════════
    try {
      const customerRecordsResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM customer_records WHERE updated_at >= ? OR created_at >= ? ORDER BY created_at DESC'
          )
            .bind(since, since)
            .all()
        : await env.DB.prepare('SELECT * FROM customer_records ORDER BY created_at DESC').all();
      state.customerRecords = customerRecordsResult.results || [];
    } catch {
      state.customerRecords = [];
    }

    // ═══════════════════════════════════════════════════════
    // PRODUCT AUDIT LOGS
    // ═══════════════════════════════════════════════════════
    try {
      const auditLogsResult = hasSince
        ? await env.DB.prepare(
            'SELECT * FROM product_audit_logs WHERE created_at >= ? ORDER BY created_at DESC'
          )
            .bind(since)
            .all()
        : await env.DB.prepare(
            'SELECT * FROM product_audit_logs ORDER BY created_at DESC LIMIT 500'
          ).all();
      state.productAuditLogs = auditLogsResult.results || [];
    } catch {
      state.productAuditLogs = [];
    }

    // ═══════════════════════════════════════════════════════
    // SETTINGS (only sent when changed or on full pull)
    // ═══════════════════════════════════════════════════════
    const settingsResult = hasSince
      ? await env.DB.prepare(
          'SELECT * FROM settings WHERE id = ? AND updated_at >= ?'
        )
          .bind('global', since)
          .first()
      : await env.DB.prepare('SELECT * FROM settings WHERE id = ?').bind('global').first();
    state.settings = settingsResult || null;

    // ═══════════════════════════════════════════════════════
    // DELETION TOMBSTONES (so delta pulls evict deleted IDs)
    // ═══════════════════════════════════════════════════════
    let tombstones: any[] = [];
    if (hasSince) {
      try {
        const tombRes =
          clientRevision > 0 && watermark.revision > clientRevision
            ? await env.DB.prepare(
                'SELECT entity_type, entity_id, revision, deleted_at FROM sync_tombstones WHERE revision > ?'
              )
                .bind(clientRevision)
                .all()
            : await env.DB.prepare(
                'SELECT entity_type, entity_id, revision, deleted_at FROM sync_tombstones WHERE deleted_at >= ?'
              )
                .bind(since)
                .all();
        tombstones = tombRes.results || [];
      } catch {
        tombstones = [];
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        unchanged: false,
        isDelta: hasSince,
        revision: watermark.revision,
        serverTime,
        tombstones,
        data: state,
      }),
      {
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        },
      }
    );
  } catch (error: any) {
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      {
        status: 500,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        },
      }
    );
  }
}
