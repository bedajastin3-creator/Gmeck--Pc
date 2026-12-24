// functions/api/order-customers.ts
// Customer details table API (remembers returning customers by phone number)
import {
  ensureCustomerOrdersSchema,
  formatCustomerRow,
  handleOptions,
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

    // Public lookup by exact normalized phone number so returning customers never re-enter details
    if (rawPhone) {
      const normalized = normalizePhone(rawPhone);
      if (!normalized || normalized.length < 7) {
        return jsonResponse(
          request,
          { success: false, error: 'Invalid phone number' },
          400,
          ALLOWED_METHODS
        );
      }

      const row = await env.DB.prepare(
        'SELECT * FROM order_customers WHERE customer_phone = ?'
      )
        .bind(normalized)
        .first();

      return jsonResponse(
        request,
        { success: true, customer: row ? formatCustomerRow(row) : null },
        200,
        ALLOWED_METHODS
      );
    }

    // Listing/searching all customers requires Admin or Shop Admin auth
    const admin = await resolveAuthenticatedAdmin(request, env.DB);
    if (!admin) {
      return jsonResponse(
        request,
        { success: false, error: 'Admin authentication required' },
        401,
        ALLOWED_METHODS
      );
    }

    const search = (url.searchParams.get('search') || '').trim();
    const rawLimit = Number(url.searchParams.get('limit') || 100);
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
      : 100;

    let result;
    if (search) {
      const like = `%${search}%`;
      result = await env.DB.prepare(
        `
        SELECT * FROM order_customers
        WHERE customer_name LIKE ? OR customer_phone LIKE ? OR COALESCE(customer_location, '') LIKE ?
        ORDER BY updated_at DESC
        LIMIT ?
      `
      )
        .bind(like, like, like, limit)
        .all();
    } else {
      result = await env.DB.prepare(
        'SELECT * FROM order_customers ORDER BY updated_at DESC LIMIT ?'
      )
        .bind(limit)
        .all();
    }

    return jsonResponse(
      request,
      {
        success: true,
        customers: (result?.results || []).map(formatCustomerRow),
      },
      200,
      ALLOWED_METHODS
    );
  } catch (error: any) {
    return jsonResponse(
      request,
      { success: false, error: error?.message || 'Failed to fetch order customers' },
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

    const customerPhone = normalizePhone(body.customerPhone ?? body.customer_phone ?? body.phone);
    if (!customerPhone || customerPhone.length < 7) {
      return jsonResponse(
        request,
        { success: false, error: 'Valid phone number (Simu) is required' },
        400,
        ALLOWED_METHODS
      );
    }

    const customerName = String(
      body.customerName ?? body.customer_name ?? body.name ?? 'Mteja'
    )
      .trim()
      .slice(0, 160);
    const customerLocation =
      body.customerLocation ?? body.customer_location ?? body.location
        ? String(body.customerLocation ?? body.customer_location ?? body.location)
            .trim()
            .slice(0, 200)
        : null;
    const defaultNotes =
      body.defaultNotes ?? body.default_notes ?? body.notes
        ? String(body.defaultNotes ?? body.default_notes ?? body.notes)
            .trim()
            .slice(0, 500)
        : null;

    const now = new Date().toISOString();
    const customerId = await upsertOrderCustomer(env.DB, {
      customerName: customerName || 'Mteja',
      customerPhone,
      customerLocation,
      defaultNotes,
      incrementOrders: false,
      now,
    });

    const saved = await env.DB.prepare('SELECT * FROM order_customers WHERE id = ?')
      .bind(customerId)
      .first();

    return jsonResponse(
      request,
      { success: true, customer: saved ? formatCustomerRow(saved) : null },
      200,
      ALLOWED_METHODS
    );
  } catch (error: any) {
    return jsonResponse(
      request,
      { success: false, error: error?.message || 'Failed to save customer details' },
      500,
      ALLOWED_METHODS
    );
  }
}
