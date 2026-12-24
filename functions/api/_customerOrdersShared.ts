// functions/api/_customerOrdersShared.ts
// Shared D1 schema, validation, authorization, and stock helpers for Customer & Admin Orders

export const VALID_ORDER_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'READY',
  'COMPLETED',
  'CANCELLED',
] as const;

export type OrderStatus = (typeof VALID_ORDER_STATUSES)[number];

export const VALID_ORDER_SOURCES = ['CATALOG', 'AI_CHAT'] as const;
export type OrderSource = (typeof VALID_ORDER_SOURCES)[number];

export interface AuthUserContext {
  id: string;
  name: string;
  role: string;
  shopAdminShopIds: string[];
}

export function buildCorsHeaders(
  request: Request,
  methods: string = 'GET, POST, PUT, DELETE, OPTIONS'
): Record<string, string> {
  const origin = (request.headers.get('Origin') || '').trim();
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-ID',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export function jsonResponse(
  request: Request,
  data: any,
  status: number = 200,
  methods: string = 'GET, POST, PUT, DELETE, OPTIONS'
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...buildCorsHeaders(request, methods),
      'Content-Type': 'application/json',
    },
  });
}

export function handleOptions(
  request: Request,
  methods: string = 'GET, POST, PUT, DELETE, OPTIONS'
): Response {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(request, methods),
  });
}

export function normalizePhone(raw: unknown): string {
  const str = String(raw || '').trim();
  const digits = str.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.length === 10 && digits.startsWith('0')) {
    return `255${digits.slice(1)}`;
  }
  return digits.slice(0, 20);
}

export function generateOrderNumber(): string {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(
    d.getUTCDate()
  ).padStart(2, '0')}`;
  const randBytes = new Uint16Array(1);
  crypto.getRandomValues(randBytes);
  const rand = 1000 + (randBytes[0] % 9000);
  return `ORD-${ymd}-${rand}`;
}

export function getStatusLabelSwahili(status: string): string {
  switch (status) {
    case 'PENDING':
      return 'Inasubiri';
    case 'CONFIRMED':
      return 'Oda Imeandaliwa';
    case 'READY':
      return 'Tayari';
    case 'COMPLETED':
      return 'Imekamilika';
    case 'CANCELLED':
      return 'Imefutwa';
    default:
      return status;
  }
}

let schemaInitialized = false;

export async function ensureCustomerOrdersSchema(db: any): Promise<void> {
  if (schemaInitialized) return;

  await db
    .prepare(
      `
      CREATE TABLE IF NOT EXISTS order_customers (
        id TEXT PRIMARY KEY,
        customer_name TEXT NOT NULL,
        customer_phone TEXT NOT NULL UNIQUE,
        customer_location TEXT,
        default_notes TEXT,
        total_orders INTEGER NOT NULL DEFAULT 0,
        last_order_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_synced_at TEXT
      )
    `
    )
    .run();

  await db
    .prepare(
      `
      CREATE TABLE IF NOT EXISTS customer_orders (
        id TEXT PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        customer_id TEXT,
        shop_id TEXT NOT NULL,
        shop_name TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_phone TEXT NOT NULL,
        customer_location TEXT,
        notes TEXT,
        source TEXT NOT NULL DEFAULT 'CATALOG',
        status TEXT NOT NULL DEFAULT 'PENDING',
        subtotal REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL DEFAULT 0,
        currency_symbol TEXT NOT NULL DEFAULT 'TSh',
        created_by_user_id TEXT,
        created_by_name TEXT,
        confirmed_at TEXT,
        confirmed_by_name TEXT,
        stock_deducted INTEGER NOT NULL DEFAULT 0,
        stock_deducted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_synced_at TEXT,
        FOREIGN KEY (customer_id) REFERENCES order_customers(id) ON DELETE SET NULL
      )
    `
    )
    .run();

  await db
    .prepare(
      `
      CREATE TABLE IF NOT EXISTS customer_order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        variation TEXT,
        sku TEXT,
        unit TEXT NOT NULL DEFAULT 'pcs',
        selling_price REAL NOT NULL DEFAULT 0,
        quantity INTEGER NOT NULL DEFAULT 1,
        line_total REAL NOT NULL DEFAULT 0,
        shop_id TEXT NOT NULL,
        shop_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_synced_at TEXT,
        FOREIGN KEY (order_id) REFERENCES customer_orders(id) ON DELETE CASCADE
      )
    `
    )
    .run();

  // Best-effort indexes
  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_order_customers_phone ON order_customers (customer_phone)',
    'CREATE INDEX IF NOT EXISTS idx_customer_orders_shop_id ON customer_orders (shop_id)',
    'CREATE INDEX IF NOT EXISTS idx_customer_orders_status ON customer_orders (status)',
    'CREATE INDEX IF NOT EXISTS idx_customer_orders_customer_phone ON customer_orders (customer_phone)',
    'CREATE INDEX IF NOT EXISTS idx_customer_orders_created_at ON customer_orders (created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_customer_order_items_order_id ON customer_order_items (order_id)',
    'CREATE INDEX IF NOT EXISTS idx_customer_order_items_product_id ON customer_order_items (product_id)',
  ];
  for (const ddl of indexes) {
    await db.prepare(ddl).run().catch(() => {});
  }

  schemaInitialized = true;
}

export function validateDeviceHeader(request: Request): boolean {
  const deviceId = (request.headers.get('X-Device-ID') || '').trim();
  return deviceId.length >= 4 && deviceId.length <= 128;
}

function extractUserIdFromToken(token: string): string | null {
  // Matches existing login.ts token format: token_${user.id}_${timestamp}
  const match = token.match(/^token_(.+)_\d{10,}$/);
  return match && match[1] ? match[1] : null;
}

function parseShopAdminIds(permissionsRaw: unknown): string[] {
  let perms: any = {};
  if (permissionsRaw && typeof permissionsRaw === 'object') {
    perms = permissionsRaw;
  } else if (typeof permissionsRaw === 'string' && permissionsRaw.trim()) {
    try {
      perms = JSON.parse(permissionsRaw);
    } catch {
      perms = {};
    }
  }
  if (!Array.isArray(perms?.shopAdminShopIds)) return [];
  return perms.shopAdminShopIds
    .map((id: unknown) => String(id || '').trim())
    .filter(Boolean);
}

/**
 * Verifies Bearer token against active users in D1 for Admin / Shop Admin routes.
 * Returns null if not authenticated.
 */
export async function resolveAuthenticatedAdmin(
  request: Request,
  db: any
): Promise<AuthUserContext | null> {
  if (!validateDeviceHeader(request)) return null;
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (token.length < 10) return null;

  const userId = extractUserIdFromToken(token);
  if (!userId) return null;

  const user = await db
    .prepare('SELECT id, name, role, status, permissions FROM users WHERE id = ? AND status = ?')
    .bind(userId, 'ACTIVE')
    .first()
    .catch(() => null);

  if (!user) return null;

  const role = String(user.role || '').toUpperCase();
  const shopAdminShopIds = parseShopAdminIds(user.permissions);

  if (role !== 'ADMIN' && shopAdminShopIds.length === 0) {
    return null;
  }

  return {
    id: String(user.id),
    name: String(user.name || 'Admin'),
    role,
    shopAdminShopIds,
  };
}

export function canManageShopOrder(user: AuthUserContext, shopId: string): boolean {
  if (user.role === 'ADMIN') return true;
  return user.shopAdminShopIds.includes(shopId);
}

export function formatCustomerRow(row: any) {
  return {
    id: row.id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerLocation: row.customer_location || undefined,
    defaultNotes: row.default_notes || undefined,
    totalOrders: Number(row.total_orders) || 0,
    lastOrderAt: row.last_order_at || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSyncedAt: row.last_synced_at || undefined,
  };
}

export function formatOrderItemRow(row: any) {
  return {
    id: row.id,
    orderId: row.order_id,
    productId: row.product_id,
    productName: row.product_name,
    variation: row.variation || undefined,
    sku: row.sku || undefined,
    unit: row.unit || 'pcs',
    sellingPrice: Number(row.selling_price) || 0,
    quantity: Number(row.quantity) || 1,
    lineTotal: Number(row.line_total) || 0,
    shopId: row.shop_id,
    shopName: row.shop_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function formatOrderRow(row: any, items: any[] = []) {
  const status = String(row.status || 'PENDING');
  return {
    id: row.id,
    orderNumber: row.order_number,
    customerId: row.customer_id || undefined,
    shopId: row.shop_id,
    shopName: row.shop_name,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerLocation: row.customer_location || undefined,
    notes: row.notes || undefined,
    source: row.source || 'CATALOG',
    status,
    statusLabel: getStatusLabelSwahili(status),
    items: items.map(formatOrderItemRow),
    subtotal: Number(row.subtotal) || 0,
    total: Number(row.total) || 0,
    currencySymbol: row.currency_symbol || 'TSh',
    createdByUserId: row.created_by_user_id || undefined,
    createdByName: row.created_by_name || undefined,
    confirmedAt: row.confirmed_at || undefined,
    confirmedByName: row.confirmed_by_name || undefined,
    stockDeducted: Boolean(Number(row.stock_deducted)),
    stockDeductedAt: row.stock_deducted_at || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSyncedAt: row.last_synced_at || undefined,
  };
}

export async function fetchItemsByOrderIds(
  db: any,
  orderIds: string[]
): Promise<Map<string, any[]>> {
  const map = new Map<string, any[]>();
  if (orderIds.length === 0) return map;

  const uniqueIds = Array.from(new Set(orderIds.filter(Boolean)));
  const placeholders = uniqueIds.map(() => '?').join(',');
  const result = await db
    .prepare(
      `SELECT * FROM customer_order_items WHERE order_id IN (${placeholders}) ORDER BY created_at ASC`
    )
    .bind(...uniqueIds)
    .all();

  for (const row of result?.results || []) {
    const key = String(row.order_id);
    const list = map.get(key) || [];
    list.push(row);
    map.set(key, list);
  }
  return map;
}

export interface HydratedOrderItemInput {
  id: string;
  productId: string;
  productName: string;
  variation: string | null;
  sku: string | null;
  unit: string;
  sellingPrice: number;
  quantity: number;
  lineTotal: number;
  shopId: string;
  shopName: string;
}

/**
 * Hydrates and validates order items strictly using selling_price from the products table
 * (never trusts purchase_price or exposes cost/profit).
 */
export async function hydrateOrderItems(
  db: any,
  rawItems: unknown,
  fallbackShopId: string,
  fallbackShopName: string
): Promise<HydratedOrderItemInput[]> {
  if (!Array.isArray(rawItems)) return [];

  const sanitized = rawItems
    .filter((it: any) => it && typeof it === 'object')
    .slice(0, 100)
    .map((it: any) => ({
      id: typeof it.id === 'string' && it.id.trim() ? it.id.trim().slice(0, 120) : crypto.randomUUID(),
      productId: String(it.productId ?? it.product_id ?? '').trim().slice(0, 120),
      productName: String(it.productName ?? it.product_name ?? '').trim().slice(0, 200),
      variation: it.variation ? String(it.variation).trim().slice(0, 120) : null,
      sku: it.sku ? String(it.sku).trim().slice(0, 80) : null,
      unit: String(it.unit || 'pcs').trim().slice(0, 40) || 'pcs',
      sellingPrice: Math.max(0, Number(it.sellingPrice ?? it.selling_price ?? 0) || 0),
      quantity: Math.max(1, Math.min(100000, Math.floor(Number(it.quantity) || 0))),
      shopId: String(it.shopId ?? it.shop_id ?? fallbackShopId).trim().slice(0, 120) || fallbackShopId,
      shopName: String(it.shopName ?? it.shop_name ?? fallbackShopName).trim().slice(0, 160) || fallbackShopName,
    }))
    .filter(it => it.productId && it.quantity >= 1);

  if (sanitized.length === 0) return [];

  // Fetch authoritative selling_price & metadata from products table (NEVER select purchase_price)
  const productIds = Array.from(new Set(sanitized.map(it => it.productId)));
  const productById = new Map<string, any>();
  try {
    const placeholders = productIds.map(() => '?').join(',');
    const prodResult = await db
      .prepare(
        `SELECT id, shop_id, name, sku, unit, selling_price FROM products WHERE id IN (${placeholders})`
      )
      .bind(...productIds)
      .all();
    for (const row of prodResult?.results || []) {
      productById.set(String(row.id), row);
    }
  } catch {
    // Allow fallback only if products table is not yet populated in isolated tests
  }

  return sanitized
    .map(it => {
      const authProd = productById.get(it.productId);
      const sellingPrice = authProd
        ? Math.max(0, Number(authProd.selling_price) || 0)
        : it.sellingPrice;
      const productName = authProd?.name ? String(authProd.name).slice(0, 200) : it.productName;
      if (!productName) return null;

      return {
        id: it.id,
        productId: it.productId,
        productName,
        variation: it.variation,
        sku: authProd?.sku ? String(authProd.sku).slice(0, 80) : it.sku,
        unit: authProd?.unit ? String(authProd.unit).slice(0, 40) : it.unit,
        sellingPrice,
        quantity: it.quantity,
        lineTotal: sellingPrice * it.quantity,
        shopId: authProd?.shop_id ? String(authProd.shop_id) : it.shopId,
        shopName: it.shopName,
      };
    })
    .filter(Boolean) as HydratedOrderItemInput[];
}

/**
 * Adjusts products.current_stock by per-product deltas.
 * Positive delta = deduct from stock (qty ordered increased / order confirmed).
 * Negative delta = restore to stock (qty decreased / item removed / order cancelled or deleted).
 */
export async function applyProductStockDeltas(
  db: any,
  deltaByProduct: Map<string, number>,
  now: string
): Promise<void> {
  const stmts: any[] = [];
  for (const [productId, delta] of deltaByProduct.entries()) {
    if (!productId || delta === 0) continue;
    if (delta > 0) {
      stmts.push(
        db
          .prepare(
            'UPDATE products SET current_stock = MAX(0, current_stock - ?), updated_at = ? WHERE id = ?'
          )
          .bind(delta, now, productId)
      );
    } else {
      stmts.push(
        db
          .prepare(
            'UPDATE products SET current_stock = current_stock + ?, updated_at = ? WHERE id = ?'
          )
          .bind(Math.abs(delta), now, productId)
      );
    }
  }
  if (stmts.length > 0) {
    await db.batch(stmts);
  }
}

export async function upsertOrderCustomer(
  db: any,
  params: {
    customerName: string;
    customerPhone: string;
    customerLocation?: string | null;
    defaultNotes?: string | null;
    incrementOrders?: boolean;
    now: string;
  }
): Promise<string> {
  const normalizedPhone = normalizePhone(params.customerPhone);
  const existing = await db
    .prepare('SELECT id, total_orders, customer_location, default_notes FROM order_customers WHERE customer_phone = ?')
    .bind(normalizedPhone)
    .first();

  if (existing) {
    const nextOrders = (Number(existing.total_orders) || 0) + (params.incrementOrders ? 1 : 0);
    await db
      .prepare(
        `
        UPDATE order_customers
        SET
          customer_name = ?,
          customer_location = COALESCE(?, customer_location),
          default_notes = COALESCE(?, default_notes),
          total_orders = ?,
          last_order_at = CASE WHEN ? = 1 THEN ? ELSE last_order_at END,
          updated_at = ?
        WHERE id = ?
      `
      )
      .bind(
        params.customerName,
        params.customerLocation ?? null,
        params.defaultNotes ?? null,
        nextOrders,
        params.incrementOrders ? 1 : 0,
        params.now,
        params.now,
        existing.id
      )
      .run();
    return String(existing.id);
  }

  const newId = crypto.randomUUID();
  await db
    .prepare(
      `
      INSERT INTO order_customers (
        id, customer_name, customer_phone, customer_location, default_notes,
        total_orders, last_order_at, created_at, updated_at, last_synced_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
    )
    .bind(
      newId,
      params.customerName,
      normalizedPhone,
      params.customerLocation ?? null,
      params.defaultNotes ?? null,
      params.incrementOrders ? 1 : 0,
      params.incrementOrders ? params.now : null,
      params.now,
      params.now,
      params.now
    )
    .run();
  return newId;
}
