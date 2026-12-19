// functions/api/settings.ts
import { bumpSyncRevision } from '../../shared/syncWatermark';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device-ID',
  'Access-Control-Max-Age': '86400',
};

function jsonResponse(data: any, status: number = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  });
}

async function ensureSettingsFeatureColumns(db: any): Promise<{
  hasAssistant: boolean;
  hasCustomerDetails: boolean;
  hasCustomerDetailsByShop: boolean;
  hasAssistantTargets: boolean;
  hasAssistantPrizeHistory: boolean;
  hasCustomExpenseCategories: boolean;
}> {
  let cols = new Set<string>();
  try {
    const info = await db.prepare('PRAGMA table_info(settings)').all();
    cols = new Set(
      (info?.results || []).map((c: any) => String(c.name || '').toLowerCase())
    );
  } catch {
    return {
      hasAssistant: false,
      hasCustomerDetails: false,
      hasCustomerDetailsByShop: false,
      hasAssistantTargets: false,
      hasAssistantPrizeHistory: false,
      hasCustomExpenseCategories: false,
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

  return {
    hasAssistant: cols.has('enable_sales_assistant'),
    hasCustomerDetails: cols.has('enable_customer_details'),
    hasCustomerDetailsByShop: cols.has('customer_details_by_shop'),
    hasAssistantTargets:
      cols.has('assistant_faida_target') &&
      cols.has('assistant_faida_prize') &&
      cols.has('assistant_unit_target') &&
      cols.has('assistant_unit_prize'),
    hasAssistantPrizeHistory:
      cols.has('assistant_prize_history') && cols.has('assistant_prize_updated_at'),
    hasCustomExpenseCategories: cols.has('custom_expense_categories'),
  };
}

function sanitizeCustomExpenseCategories(input: unknown) {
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

function sanitizePrizeHistory(input: unknown) {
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

function sanitizeCustomerDetailsByShop(input: unknown): Record<string, boolean> {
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

function validateRequestHeaders(request: Request): Response | null {
  const deviceId = (request.headers.get('X-Device-ID') || '').trim();
  if (!deviceId || deviceId.length < 4 || deviceId.length > 128) {
    return jsonResponse({ success: false, error: 'Missing or invalid device header' }, 401);
  }
  const authHeader = request.headers.get('Authorization');
  if (authHeader !== null) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!authHeader.startsWith('Bearer ') || token.length < 10) {
      return jsonResponse({ success: false, error: 'Invalid authorization token' }, 401);
    }
  }
  return null;
}

export async function onRequestOptions() {
  return new Response(null, { headers: CORS_HEADERS });
}

export async function onRequestGet(context: any) {
  const { request, env } = context;
  const authError = validateRequestHeaders(request);
  if (authError) return authError;

  try {
    await ensureSettingsFeatureColumns(env.DB);
    const row = await env.DB.prepare("SELECT * FROM settings WHERE id = 'global'").first();
    return jsonResponse({ success: true, settings: row || null });
  } catch (error: any) {
    return jsonResponse(
      { success: false, error: error?.message || 'Failed to load settings' },
      500
    );
  }
}

export async function onRequestPut(context: any) {
  const { request, env } = context;
  const authError = validateRequestHeaders(request);
  if (authError) return authError;

  try {
    const settings = await request.json().catch(() => null);
    if (!settings || typeof settings !== 'object') {
      return jsonResponse({ success: false, error: 'Invalid settings payload' }, 400);
    }

    const {
      hasAssistant,
      hasCustomerDetails,
      hasCustomerDetailsByShop,
      hasAssistantTargets,
      hasAssistantPrizeHistory,
      hasCustomExpenseCategories,
    } = await ensureSettingsFeatureColumns(env.DB);
    let existingRow = await env.DB.prepare("SELECT * FROM settings WHERE id = 'global'").first();
    const now = new Date().toISOString();

    if (!existingRow) {
      await env.DB.prepare(
        `
        INSERT OR IGNORE INTO settings (
          id, business_name, currency_symbol, currency_code,
          tax_rate_percent, enable_tax, receipt_paper_width,
          low_stock_threshold_default, updated_at
        ) VALUES ('global', ?, ?, ?, 0, 0, '80mm', 5, ?)
      `
      )
        .bind(
          String(settings.businessName || 'Diocres Hardware&Retail Solutions'),
          String(settings.currencySymbol || 'TSh'),
          String(settings.currencyCode || 'TZS'),
          now
        )
        .run()
        .catch(() => {});
      existingRow = await env.DB.prepare("SELECT * FROM settings WHERE id = 'global'").first();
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
      String(settings.businessName || existingRow?.business_name || 'Diocres Hardware&Retail Solutions'),
      settings.tagline !== undefined ? settings.tagline || null : existingRow?.tagline || null,
      settings.address !== undefined ? settings.address || null : existingRow?.address || null,
      settings.phone !== undefined ? settings.phone || null : existingRow?.phone || null,
      settings.email !== undefined ? settings.email || null : existingRow?.email || null,
      String(settings.currencySymbol || existingRow?.currency_symbol || 'TSh'),
      String(settings.currencyCode || existingRow?.currency_code || 'TZS'),
      settings.taxRatePercent !== undefined
        ? Number(settings.taxRatePercent) || 0
        : Number(existingRow?.tax_rate_percent) || 0,
      settings.enableTax !== undefined
        ? settings.enableTax
          ? 1
          : 0
        : existingRow?.enable_tax
          ? 1
          : 0,
      settings.receiptHeaderNote !== undefined
        ? settings.receiptHeaderNote || null
        : existingRow?.receipt_header_note || null,
      settings.receiptFooterNote !== undefined
        ? settings.receiptFooterNote || null
        : existingRow?.receipt_footer_note || null,
      String(settings.receiptPaperWidth || existingRow?.receipt_paper_width || '80mm'),
      settings.lowStockThresholdDefault !== undefined
        ? Number(settings.lowStockThresholdDefault) || 5
        : Number(existingRow?.low_stock_threshold_default) || 5,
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
      const existingMap = sanitizeCustomerDetailsByShop(existingRow?.customer_details_by_shop);
      const hasPatch = settings.customerDetailsByShopPatch !== undefined;
      const hasFullMap = settings.customerDetailsByShop !== undefined;
      const mergedMap = hasPatch
        ? { ...existingMap, ...sanitizeCustomerDetailsByShop(settings.customerDetailsByShopPatch) }
        : hasFullMap
          ? { ...existingMap, ...sanitizeCustomerDetailsByShop(settings.customerDetailsByShop) }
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
      const existingHistory = sanitizePrizeHistory(existingRow?.assistant_prize_history);
      const nextHistory =
        settings.assistantPrizeHistory !== undefined
          ? sanitizePrizeHistory(settings.assistantPrizeHistory)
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
      const existingCats = sanitizeCustomExpenseCategories(existingRow?.custom_expense_categories);
      const nextCats =
        settings.customExpenseCategories !== undefined
          ? sanitizeCustomExpenseCategories(settings.customExpenseCategories)
          : existingCats;
      setClauses.push('custom_expense_categories = ?');
      params.push(JSON.stringify(nextCats));
    }

    await env.DB.prepare(`UPDATE settings SET ${setClauses.join(', ')} WHERE id = 'global'`)
      .bind(...params)
      .run();

    const updated = await env.DB.prepare("SELECT * FROM settings WHERE id = 'global'").first();
    await bumpSyncRevision(env.DB);
    return jsonResponse({ success: true, settings: updated });
  } catch (error: any) {
    return jsonResponse(
      { success: false, error: error?.message || 'Failed to update settings' },
      500
    );
  }
}
