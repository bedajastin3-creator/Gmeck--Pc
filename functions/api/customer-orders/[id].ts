// functions/api/customer-orders/[id].ts
// Single-order GET, Admin PUT (confirm status, edit quantities/remove items, update details), and DELETE
import {
  VALID_ORDER_STATUSES,
  applyProductStockDeltas,
  canManageShopOrder,
  ensureCustomerOrdersSchema,
  formatOrderRow,
  handleOptions,
  hydrateOrderItems,
  jsonResponse,
  normalizePhone,
  resolveAuthenticatedAdmin,
  upsertOrderCustomer,
} from '../_customerOrdersShared';

const ALLOWED_METHODS = 'GET, PUT, DELETE, OPTIONS';

export async function onRequestOptions(context: any) {
  return handleOptions(context.request, ALLOWED_METHODS);
}

export async function onRequestGet(context: any) {
  const { request, params, env } = context;
  const id = String(params?.id || '').trim();
  if (!id) {
    return jsonResponse(request, { success: false, error: 'Missing order id' }, 400, ALLOWED_METHODS);
  }

  try {
    await ensureCustomerOrdersSchema(env.DB);

    const existing = await env.DB.prepare('SELECT * FROM customer_orders WHERE id = ?')
      .bind(id)
      .first();
    if (!existing) {
      return jsonResponse(request, { success: false, error: 'Order not found' }, 404, ALLOWED_METHODS);
    }

    const admin = await resolveAuthenticatedAdmin(request, env.DB);
    if (admin) {
      if (!canManageShopOrder(admin, String(existing.shop_id))) {
        return jsonResponse(
          request,
          { success: false, error: 'Forbidden: order belongs to another shop' },
          403,
          ALLOWED_METHODS
        );
      }
    } else {
      const url = new URL(request.url);
      const rawPhone = normalizePhone(url.searchParams.get('phone'));
      if (!rawPhone || rawPhone !== normalizePhone(existing.customer_phone)) {
        return jsonResponse(
          request,
          { success: false, error: 'Authentication or matching customer phone required' },
          401,
          ALLOWED_METHODS
        );
      }
    }

    const itemsResult = await env.DB.prepare(
      'SELECT * FROM customer_order_items WHERE order_id = ? ORDER BY created_at ASC'
    )
      .bind(id)
      .all();

    return jsonResponse(
      request,
      { success: true, order: formatOrderRow(existing, itemsResult?.results || []) },
      200,
      ALLOWED_METHODS
    );
  } catch (error: any) {
    return jsonResponse(
      request,
      { success: false, error: error?.message || 'Failed to load order' },
      500,
      ALLOWED_METHODS
    );
  }
}

export async function onRequestPut(context: any) {
  const { request, params, env } = context;
  const id = String(params?.id || '').trim();
  if (!id) {
    return jsonResponse(request, { success: false, error: 'Missing order id' }, 400, ALLOWED_METHODS);
  }

  try {
    await ensureCustomerOrdersSchema(env.DB);

    const admin = await resolveAuthenticatedAdmin(request, env.DB);
    if (!admin) {
      return jsonResponse(
        request,
        { success: false, error: 'Admin or Shop Admin authentication required' },
        401,
        ALLOWED_METHODS
      );
    }

    const existing = await env.DB.prepare('SELECT * FROM customer_orders WHERE id = ?')
      .bind(id)
      .first();
    if (!existing) {
      return jsonResponse(request, { success: false, error: 'Order not found' }, 404, ALLOWED_METHODS);
    }

    if (!canManageShopOrder(admin, String(existing.shop_id))) {
      return jsonResponse(
        request,
        { success: false, error: 'Forbidden: order belongs to another shop' },
        403,
        ALLOWED_METHODS
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse(
        request,
        { success: false, error: 'Invalid JSON request body' },
        400,
        ALLOWED_METHODS
      );
    }

    const now = new Date().toISOString();
    const existingItemsResult = await env.DB.prepare(
      'SELECT * FROM customer_order_items WHERE order_id = ? ORDER BY created_at ASC'
    )
      .bind(id)
      .all();
    const existingItems = existingItemsResult?.results || [];

    const wasDeducted = Boolean(Number(existing.stock_deducted));
    const currentStatus = String(existing.status || 'PENDING');

    const nextStatus =
      body.status !== undefined ? String(body.status).trim().toUpperCase() : currentStatus;
    if (!(VALID_ORDER_STATUSES as readonly string[]).includes(nextStatus)) {
      return jsonResponse(
        request,
        { success: false, error: 'Invalid order status' },
        400,
        ALLOWED_METHODS
      );
    }

    // Optional customer details / notes edits
    const nextCustomerName =
      body.customerName !== undefined || body.customer_name !== undefined
        ? String(body.customerName ?? body.customer_name ?? '').trim().slice(0, 160) ||
          String(existing.customer_name)
        : String(existing.customer_name);

    const rawNextPhone =
      body.customerPhone !== undefined || body.customer_phone !== undefined
        ? normalizePhone(body.customerPhone ?? body.customer_phone)
        : String(existing.customer_phone);

    if (!rawNextPhone || rawNextPhone.length < 7) {
      return jsonResponse(
        request,
        { success: false, error: 'Valid phone number (Simu) is required' },
        400,
        ALLOWED_METHODS
      );
    }

    const nextCustomerLocation =
      body.customerLocation !== undefined || body.customer_location !== undefined
        ? String(body.customerLocation ?? body.customer_location ?? '').trim().slice(0, 200) || null
        : existing.customer_location ?? null;

    const nextNotes =
      body.notes !== undefined
        ? String(body.notes ?? '').trim().slice(0, 1000) || null
        : existing.notes ?? null;

    // Optional items modification (Admin adding/changing quantity or removing product)
    const itemsProvided = Array.isArray(body.items);
    let nextItemsForTotals = existingItems.map((row: any) => ({
      id: String(row.id),
      productId: String(row.product_id),
      productName: String(row.product_name),
      variation: row.variation ? String(row.variation) : null,
      sku: row.sku ? String(row.sku) : null,
      unit: String(row.unit || 'pcs'),
      sellingPrice: Math.max(0, Number(row.selling_price) || 0),
      quantity: Math.max(1, Math.floor(Number(row.quantity) || 1)),
      lineTotal: Math.max(0, Number(row.line_total) || 0),
      shopId: String(row.shop_id),
      shopName: String(row.shop_name),
    }));

    if (itemsProvided) {
      const hydrated = await hydrateOrderItems(
        env.DB,
        body.items,
        String(existing.shop_id),
        String(existing.shop_name)
      );
      if (hydrated.length === 0) {
        return jsonResponse(
          request,
          {
            success: false,
            error: 'Order must contain at least one product. Use DELETE to remove the entire order.',
          },
          400,
          ALLOWED_METHODS
        );
      }
      nextItemsForTotals = hydrated;
    }

    const nextSubtotal = nextItemsForTotals.reduce((sum, it) => sum + it.lineTotal, 0);

    // ───────────────────────────────────────────────────────────────
    // STRICT STOCK RULE:
    // - Never deduct stock while status === 'PENDING'.
    // - Deduct once (stock_deducted: 0 -> 1) when Admin confirms (CONFIRMED/READY/COMPLETED).
    // - If already deducted and Admin modifies items, apply exact per-product delta (new - old).
    // - Restore stock (stock_deducted: 1 -> 0) when Admin cancels (CANCELLED).
    // ───────────────────────────────────────────────────────────────
    const willBeDeducted =
      nextStatus === 'CANCELLED'
        ? false
        : wasDeducted ||
          nextStatus === 'CONFIRMED' ||
          nextStatus === 'READY' ||
          nextStatus === 'COMPLETED';

    const oldQtyByProd = new Map<string, number>();
    if (wasDeducted) {
      for (const row of existingItems) {
        const pid = String(row.product_id || '');
        const qty = Math.max(0, Number(row.quantity) || 0);
        if (pid && qty > 0) {
          oldQtyByProd.set(pid, (oldQtyByProd.get(pid) || 0) + qty);
        }
      }
    }

    const newQtyByProd = new Map<string, number>();
    if (willBeDeducted) {
      for (const it of nextItemsForTotals) {
        const pid = it.productId;
        const qty = Math.max(0, Number(it.quantity) || 0);
        if (pid && qty > 0) {
          newQtyByProd.set(pid, (newQtyByProd.get(pid) || 0) + qty);
        }
      }
    }

    const stockDeltas = new Map<string, number>();
    const touchedIds = new Set<string>([
      ...Array.from(oldQtyByProd.keys()),
      ...Array.from(newQtyByProd.keys()),
    ]);
    for (const pid of touchedIds) {
      const delta = (newQtyByProd.get(pid) || 0) - (oldQtyByProd.get(pid) || 0);
      if (delta !== 0) {
        stockDeltas.set(pid, delta);
      }
    }

    await applyProductStockDeltas(env.DB, stockDeltas, now);

    // Sync customer details if changed
    let customerId = existing.customer_id || null;
    if (
      nextCustomerName !== existing.customer_name ||
      rawNextPhone !== normalizePhone(existing.customer_phone) ||
      nextCustomerLocation !== (existing.customer_location ?? null)
    ) {
      customerId = await upsertOrderCustomer(env.DB, {
        customerName: nextCustomerName,
        customerPhone: rawNextPhone,
        customerLocation: nextCustomerLocation,
        defaultNotes: nextNotes,
        incrementOrders: false,
        now,
      });
    }

    const confirmedAt =
      nextStatus === 'CONFIRMED' && !existing.confirmed_at
        ? now
        : existing.confirmed_at ?? null;
    const confirmedByName =
      nextStatus === 'CONFIRMED' && !existing.confirmed_by_name
        ? admin.name
        : existing.confirmed_by_name ?? null;
    const stockDeductedAt = willBeDeducted
      ? existing.stock_deducted_at || now
      : null;

    const batchStmts: any[] = [
      env.DB.prepare(
        `
        UPDATE customer_orders
        SET
          customer_id = ?,
          customer_name = ?,
          customer_phone = ?,
          customer_location = ?,
          notes = ?,
          status = ?,
          subtotal = ?,
          total = ?,
          confirmed_at = ?,
          confirmed_by_name = ?,
          stock_deducted = ?,
          stock_deducted_at = ?,
          updated_at = ?
        WHERE id = ?
      `
      ).bind(
        customerId,
        nextCustomerName,
        rawNextPhone,
        nextCustomerLocation,
        nextNotes,
        nextStatus,
        nextSubtotal,
        nextSubtotal,
        confirmedAt,
        confirmedByName,
        willBeDeducted ? 1 : 0,
        stockDeductedAt,
        now,
        id
      ),
    ];

    if (itemsProvided) {
      batchStmts.push(
        env.DB.prepare('DELETE FROM customer_order_items WHERE order_id = ?').bind(id)
      );
      for (const it of nextItemsForTotals) {
        batchStmts.push(
          env.DB.prepare(
            `
            INSERT INTO customer_order_items (
              id, order_id, product_id, product_name, variation, sku, unit,
              selling_price, quantity, line_total, shop_id, shop_name,
              created_at, updated_at, last_synced_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `
          ).bind(
            it.id,
            id,
            it.productId,
            it.productName,
            it.variation,
            it.sku,
            it.unit,
            it.sellingPrice,
            it.quantity,
            it.lineTotal,
            it.shopId,
            it.shopName,
            now,
            now,
            now
          )
        );
      }
    }

    await env.DB.batch(batchStmts);

    const updatedOrder = await env.DB.prepare('SELECT * FROM customer_orders WHERE id = ?')
      .bind(id)
      .first();
    const updatedItems = await env.DB.prepare(
      'SELECT * FROM customer_order_items WHERE order_id = ? ORDER BY created_at ASC'
    )
      .bind(id)
      .all();

    return jsonResponse(
      request,
      {
        success: true,
        order: formatOrderRow(updatedOrder, updatedItems?.results || []),
      },
      200,
      ALLOWED_METHODS
    );
  } catch (error: any) {
    return jsonResponse(
      request,
      { success: false, error: error?.message || 'Failed to update customer order' },
      500,
      ALLOWED_METHODS
    );
  }
}

export async function onRequestDelete(context: any) {
  const { request, params, env } = context;
  const id = String(params?.id || '').trim();
  if (!id) {
    return jsonResponse(request, { success: false, error: 'Missing order id' }, 400, ALLOWED_METHODS);
  }

  try {
    await ensureCustomerOrdersSchema(env.DB);

    const admin = await resolveAuthenticatedAdmin(request, env.DB);
    if (!admin) {
      return jsonResponse(
        request,
        { success: false, error: 'Admin or Shop Admin authentication required' },
        401,
        ALLOWED_METHODS
      );
    }

    const existing = await env.DB.prepare('SELECT * FROM customer_orders WHERE id = ?')
      .bind(id)
      .first();
    if (!existing) {
      return jsonResponse(request, { success: false, error: 'Order not found' }, 404, ALLOWED_METHODS);
    }

    if (!canManageShopOrder(admin, String(existing.shop_id))) {
      return jsonResponse(
        request,
        { success: false, error: 'Forbidden: order belongs to another shop' },
        403,
        ALLOWED_METHODS
      );
    }

    // Restore stock before deleting if this order had already been confirmed (stock_deducted === 1)
    if (Boolean(Number(existing.stock_deducted))) {
      const itemsResult = await env.DB.prepare(
        'SELECT product_id, quantity FROM customer_order_items WHERE order_id = ?'
      )
        .bind(id)
        .all();
      const restoreDeltas = new Map<string, number>();
      for (const row of itemsResult?.results || []) {
        const pid = String(row.product_id || '');
        const qty = Math.max(0, Number(row.quantity) || 0);
        if (pid && qty > 0) {
          // Negative delta restores stock in applyProductStockDeltas
          restoreDeltas.set(pid, (restoreDeltas.get(pid) || 0) - qty);
        }
      }
      await applyProductStockDeltas(env.DB, restoreDeltas, new Date().toISOString());
    }

    await env.DB.batch([
      env.DB.prepare('DELETE FROM customer_order_items WHERE order_id = ?').bind(id),
      env.DB.prepare('DELETE FROM customer_orders WHERE id = ?').bind(id),
    ]);

    return jsonResponse(request, { success: true, id }, 200, ALLOWED_METHODS);
  } catch (error: any) {
    return jsonResponse(
      request,
      { success: false, error: error?.message || 'Failed to delete customer order' },
      500,
      ALLOWED_METHODS
    );
  }
}
