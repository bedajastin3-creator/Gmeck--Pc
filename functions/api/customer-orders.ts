// functions/api/customer-orders.ts
// Customer & Admin orders list and creation API (Cloudflare D1)
import {
  VALID_ORDER_SOURCES,
  VALID_ORDER_STATUSES,
  ensureCustomerOrdersSchema,
  fetchItemsByOrderIds,
  formatOrderRow,
  generateOrderNumber,
  handleOptions,
  hydrateOrderItems,
  jsonResponse,
  normalizePhone,
  resolveAuthenticatedAdmin,
  upsertOrderCustomer,
} from './_customerOrdersShared';

const ALLOWED_METHODS = 'GET, POST, OPTIONS';

export async function onRequestOptions(context: any) {
  return handleOptions(context.request, ALLOWED_METHODS);
}

export async function onRequestGet(context: any) {
  const { request, env } = context;

  try {
    await ensureCustomerOrdersSchema(env.DB);

    const url = new URL(request.url);
    const rawPhone = (url.searchParams.get('phone') || '').trim();
    const shopId = (url.searchParams.get('shopId') || '').trim();
    const status = (url.searchParams.get('status') || '').trim().toUpperCase();
    const search = (url.searchParams.get('search') || '').trim();
    const rawLimit = Number(url.searchParams.get('limit') || 200);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
      : 200;

    const admin = await resolveAuthenticatedAdmin(request, env.DB);

    // Non-admin callers must scope strictly to their own phone number (Oda Zote)
    if (!admin && !rawPhone) {
      return jsonResponse(
        request,
        {
          success: false,
          error: 'Phone filter is required for customer orders, or sign in as Admin',
        },
        401,
        ALLOWED_METHODS
      );
    }

    const where: string[] = [];
    const params: any[] = [];

    if (!admin && rawPhone) {
      const normalized = normalizePhone(rawPhone);
      if (!normalized || normalized.length < 7) {
        return jsonResponse(
          request,
          { success: false, error: 'Invalid phone number' },
          400,
          ALLOWED_METHODS
        );
      }
      where.push('customer_phone = ?');
      params.push(normalized);
    } else if (rawPhone) {
      const normalized = normalizePhone(rawPhone);
      if (normalized) {
        where.push('customer_phone = ?');
        params.push(normalized);
      }
    }

    // Shop Admins are strictly scoped to their managed shops
    if (admin && admin.role !== 'ADMIN') {
      const allowedShops = admin.shopAdminShopIds;
      if (allowedShops.length === 0) {
        return jsonResponse(request, { success: true, orders: [] }, 200, ALLOWED_METHODS);
      }
      if (shopId && shopId !== 'ALL') {
        if (!allowedShops.includes(shopId)) {
          return jsonResponse(
            request,
            { success: false, error: 'Forbidden: shop is outside your assigned admin scope' },
            403,
            ALLOWED_METHODS
          );
        }
        where.push('shop_id = ?');
        params.push(shopId);
      } else {
        const placeholders = allowedShops.map(() => '?').join(',');
        where.push(`shop_id IN (${placeholders})`);
        params.push(...allowedShops);
      }
    } else if (shopId && shopId !== 'ALL') {
      where.push('shop_id = ?');
      params.push(shopId);
    }

    if (status && status !== 'ALL') {
      if (!(VALID_ORDER_STATUSES as readonly string[]).includes(status)) {
        return jsonResponse(
          request,
          { success: false, error: 'Invalid order status filter' },
          400,
          ALLOWED_METHODS
        );
      }
      where.push('status = ?');
      params.push(status);
    }

    if (search) {
      const like = `%${search}%`;
      where.push(
        '(order_number LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR shop_name LIKE ? OR COALESCE(notes, \'\') LIKE ?)'
      );
      params.push(like, like, like, like, like);
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    params.push(limit);

    const ordersResult = await env.DB.prepare(
      `SELECT * FROM customer_orders ${whereClause} ORDER BY created_at DESC LIMIT ?`
    )
      .bind(...params)
      .all();

    const orderRows = ordersResult?.results || [];
    const itemsMap = await fetchItemsByOrderIds(
      env.DB,
      orderRows.map((r: any) => String(r.id))
    );

    const orders = orderRows.map((row: any) =>
      formatOrderRow(row, itemsMap.get(String(row.id)) || [])
    );

    return jsonResponse(request, { success: true, orders }, 200, ALLOWED_METHODS);
  } catch (error: any) {
    return jsonResponse(
      request,
      { success: false, error: error?.message || 'Failed to fetch customer orders' },
      500,
      ALLOWED_METHODS
    );
  }
}

export async function onRequestPost(context: any) {
  const { request, env } = context;

  try {
    await ensureCustomerOrdersSchema(env.DB);

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse(
        request,
        { success: false, error: 'Invalid JSON request body' },
        400,
        ALLOWED_METHODS
      );
    }

    const shopId = String(body.shopId ?? body.shop_id ?? '').trim().slice(0, 120);
    const rawShopName = String(body.shopName ?? body.shop_name ?? '').trim().slice(0, 160);
    const customerPhone = normalizePhone(
      body.customerPhone ?? body.customer_phone ?? body.phone
    );
    const customerName = String(
      body.customerName ?? body.customer_name ?? body.name ?? 'Mteja'
    )
      .trim()
      .slice(0, 160);
    const customerLocation =
      body.customerLocation ?? body.customer_location
        ? String(body.customerLocation ?? body.customer_location)
            .trim()
            .slice(0, 200)
        : null;
    const notes = body.notes ? String(body.notes).trim().slice(0, 1000) : null;
    const rawSource = String(body.source || 'CATALOG').trim().toUpperCase();
    const source = (VALID_ORDER_SOURCES as readonly string[]).includes(rawSource)
      ? rawSource
      : 'CATALOG';
    const currencySymbol = String(
      body.currencySymbol ?? body.currency_symbol ?? 'TSh'
    )
      .trim()
      .slice(0, 12) || 'TSh';

    if (!shopId) {
      return jsonResponse(
        request,
        { success: false, error: 'shopId is required' },
        400,
        ALLOWED_METHODS
      );
    }

    if (!customerPhone || customerPhone.length < 7) {
      return jsonResponse(
        request,
        { success: false, error: 'Valid customer phone (Simu) is required' },
        400,
        ALLOWED_METHODS
      );
    }

    // Look up authoritative shop name if available
    const shopRow = await env.DB.prepare('SELECT id, name FROM shops WHERE id = ?')
      .bind(shopId)
      .first()
      .catch(() => null);
    const shopName = shopRow?.name ? String(shopRow.name) : rawShopName || 'Shop';

    // Strictly hydrate selling_price from products table (never trusts client price or purchase_price)
    const items = await hydrateOrderItems(env.DB, body.items, shopId, shopName);
    if (items.length === 0) {
      return jsonResponse(
        request,
        { success: false, error: 'At least one valid product item is required' },
        400,
        ALLOWED_METHODS
      );
    }

    const subtotal = items.reduce((sum, it) => sum + it.lineTotal, 0);
    const now = new Date().toISOString();
    const orderId =
      typeof body.id === 'string' && body.id.trim().length >= 6 && body.id.trim().length <= 120
        ? body.id.trim()
        : crypto.randomUUID();
    const orderNumber =
      typeof body.orderNumber === 'string' &&
      /^ORD-\d{8}-\d{4,6}$/.test(body.orderNumber.trim())
        ? body.orderNumber.trim()
        : generateOrderNumber();

    // Upsert remembered customer profile & increment total_orders
    const customerId = await upsertOrderCustomer(env.DB, {
      customerName: customerName || 'Mteja',
      customerPhone,
      customerLocation,
      defaultNotes: notes,
      incrementOrders: true,
      now,
    });

    const createdByUserId =
      body.createdByUserId ?? body.created_by_user_id
        ? String(body.createdByUserId ?? body.created_by_user_id).trim().slice(0, 120)
        : null;
    const createdByName =
      body.createdByName ?? body.created_by_name
        ? String(body.createdByName ?? body.created_by_name).trim().slice(0, 160)
        : null;

    // IMPORTANT: Always create orders as PENDING with stock_deducted = 0.
    // Stock is NEVER deducted until an Admin/Shop Admin confirms the order.
    const statements = [
      env.DB.prepare(
        `
        INSERT INTO customer_orders (
          id, order_number, customer_id, shop_id, shop_name,
          customer_name, customer_phone, customer_location, notes,
          source, status, subtotal, total, currency_symbol,
          created_by_user_id, created_by_name,
          confirmed_at, confirmed_by_name,
          stock_deducted, stock_deducted_at,
          created_at, updated_at, last_synced_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, ?, ?, ?)
      `
      ).bind(
        orderId,
        orderNumber,
        customerId,
        shopId,
        shopName,
        customerName || 'Mteja',
        customerPhone,
        customerLocation,
        notes,
        source,
        subtotal,
        subtotal,
        currencySymbol,
        createdByUserId,
        createdByName,
        now,
        now,
        now
      ),
      ...items.map(it =>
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
          orderId,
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
      ),
    ];

    await env.DB.batch(statements);

    const savedOrder = await env.DB.prepare('SELECT * FROM customer_orders WHERE id = ?')
      .bind(orderId)
      .first();
    const savedItems = await env.DB.prepare(
      'SELECT * FROM customer_order_items WHERE order_id = ? ORDER BY created_at ASC'
    )
      .bind(orderId)
      .all();

    return jsonResponse(
      request,
      {
        success: true,
        order: formatOrderRow(savedOrder, savedItems?.results || []),
      },
      201,
      ALLOWED_METHODS
    );
  } catch (error: any) {
    return jsonResponse(
      request,
      { success: false, error: error?.message || 'Failed to create customer order' },
      500,
      ALLOWED_METHODS
    );
  }
}
