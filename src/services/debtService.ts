import { db } from '../db/storage';
import {
  DebtPayment,
  DebtRecord,
  DebtStatus,
  DebtStockItem,
  DebtSummary,
  DebtType,
  InventoryMovement,
  PaymentMethod,
  PaymentStatus,
  Purchase,
  Sale,
  SaleItem,
  User,
} from '../types';
import { generateUUID } from '../utils/crypto';
import { generateReceiptNumber } from '../utils/formatters';
import {
  canUserSell,
  getShopAdminShopIds,
  hasAdminAccess,
  isPlatformAdmin,
  isShopAdmin,
} from '../utils/permissions';
import { CloudflareApi } from './cloudflareApi';
import { CloudOperation, SyncService } from './syncService';

export const PURCHASE_DEBT_ID_PREFIX = 'debt-pur-';

export interface StockLoanItemInput {
  productId: string;
  quantity: number;
  unitPrice: number;
}

export interface SupplierPayableItem {
  kind: 'DEBT' | 'LEGACY_PURCHASE';
  id: string;
  debtId: string;
  purchaseId?: string;
  purchaseNumber?: string;
  date: string;
  dueDate?: string;
  description: string;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  status: string;
  debt?: DebtRecord;
  purchase?: Purchase;
}

const VALID_SALE_PAYMENT_METHODS: ReadonlySet<PaymentMethod> = new Set([
  'CASH',
  'MOBILE_MONEY',
  'CARD',
  'BANK',
  'OTHER',
]);

function normalizePaymentMethodForSale(method?: string): PaymentMethod {
  const upper = String(method || 'CASH').toUpperCase().trim() as PaymentMethod;
  return VALID_SALE_PAYMENT_METHODS.has(upper) ? upper : 'CASH';
}

export class DebtService {
  /**
   * Helper to normalize a date string (YYYY-MM-DD) to compare with today
   */
  public static getTodayStr(): string {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  public static buildStockLoanDescription(items: DebtStockItem[]): string {
    if (!Array.isArray(items) || items.length === 0) return '';
    const preview = items
      .slice(0, 3)
      .map(i => `${i.quantity}${i.unit ? ` ${i.unit}` : 'x'} ${i.productName}`)
      .join(', ');
    const extra = items.length > 3 ? ` (+${items.length - 3} more)` : '';
    return `${preview}${extra}`;
  }

  private static canManageAllDebts(user?: User | null): boolean {
    if (!user) return false;
    return isPlatformAdmin(user) || isShopAdmin(user) || Boolean(user.permissions?.canManageDebts);
  }

  private static canAccessDebtRecord(debt: DebtRecord, user?: User | null): boolean {
    if (!user) return true;
    if (isPlatformAdmin(user)) return true;
    if (debt.createdByUserId === user.id) return true;
    if (isShopAdmin(user)) {
      const managedIds = getShopAdminShopIds(user);
      if (debt.shopId && managedIds.includes(debt.shopId)) return true;
    }
    if (user.permissions?.canManageDebts) {
      const assigned = user.assignedShopIds || [];
      if (!debt.shopId || assigned.length === 0 || assigned.includes(debt.shopId)) return true;
    }
    return false;
  }

  public static getPurchaseLinkedDebtId(purchaseId: string): string {
    return `${PURCHASE_DEBT_ID_PREFIX}${purchaseId}`;
  }

  public static extractPurchaseIdFromDebt(
    debt: Pick<DebtRecord, 'id' | 'purchaseId' | 'notes'>
  ): string | undefined {
    if (debt.purchaseId && String(debt.purchaseId).trim()) {
      return String(debt.purchaseId).trim();
    }
    if (typeof debt.id === 'string' && debt.id.startsWith(PURCHASE_DEBT_ID_PREFIX)) {
      const extracted = debt.id.slice(PURCHASE_DEBT_ID_PREFIX.length).trim();
      if (extracted) return extracted;
    }
    return undefined;
  }

  public static buildPurchaseDebtDescription(purchase: Purchase): string {
    const items = purchase.items || [];
    if (items.length === 0) {
      return `Purchase ${purchase.purchaseNumber}`;
    }
    const preview = items
      .slice(0, 3)
      .map(i => `${i.quantity}x ${i.productName}`)
      .join(', ');
    const extra = items.length > 3 ? ` (+${items.length - 3} more)` : '';
    return `${purchase.purchaseNumber} · ${preview}${extra}`;
  }

  public static buildPurchaseDebtNotes(purchase: Purchase): string {
    const parts: string[] = [`[PO:${purchase.purchaseNumber}]`, `Date: ${purchase.date}`];
    if (purchase.invoiceNumber) {
      parts.push(`Inv: ${purchase.invoiceNumber}`);
    }
    if (purchase.notes && purchase.notes.trim()) {
      parts.push(purchase.notes.trim());
    }
    return parts.join(' | ');
  }

  public static buildPurchaseDebtRecord(
    purchase: Purchase,
    user: Pick<User, 'id' | 'name'>,
    options?: {
      dueDate?: string;
      initialPaidAmount?: number;
      now?: string;
    }
  ): DebtRecord {
    const now = options?.now || purchase.createdAt || new Date().toISOString();
    const totalAmt = Math.max(0, Number((purchase.totalAmount || 0).toFixed(2)));
    const rawPaid =
      purchase.paymentStatus === 'PARTIAL'
        ? Math.max(0, Number(options?.initialPaidAmount || 0))
        : purchase.paymentStatus === 'PAID'
          ? totalAmt
          : 0;
    const paidAmt = Math.min(totalAmt, Number(rawPaid.toFixed(2)));
    const remainingAmt = Math.max(0, Number((totalAmt - paidAmt).toFixed(2)));
    const dueDate = options?.dueDate?.trim() || undefined;
    const debtId = this.getPurchaseLinkedDebtId(purchase.id);

    const payments: DebtPayment[] =
      paidAmt > 0
        ? [
            {
              id: `pay-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              debtId,
              amount: paidAmt,
              paymentDate: (purchase.date || now.slice(0, 10)).slice(0, 10),
              paymentMethod: 'CASH',
              paidByUserId: user.id,
              paidByName: user.name,
              notes: `Initial payment recorded on ${purchase.purchaseNumber}`,
              remainingAfter: remainingAmt,
              createdAt: now,
            },
          ]
        : [];

    const initialStatus = this.calculateStatus({
      id: debtId,
      type: 'THEY_DEMAND',
      debtorName: purchase.supplierName,
      amount: totalAmt,
      paidAmount: paidAmt,
      remainingAmount: remainingAmt,
      dueDate,
      status: remainingAmt <= 0 ? 'PAID' : paidAmt > 0 ? 'PARTIALLY_PAID' : 'PENDING',
      createdByUserId: user.id,
      createdByName: user.name,
      createdAt: now,
      updatedAt: now,
    });

    return {
      id: debtId,
      type: 'THEY_DEMAND',
      debtorName: purchase.supplierName,
      productDescription: this.buildPurchaseDebtDescription(purchase),
      amount: totalAmt,
      paidAmount: paidAmt,
      remainingAmount: remainingAmt,
      payments,
      dueDate,
      contact: purchase.supplierPhone?.trim() || undefined,
      notes: this.buildPurchaseDebtNotes(purchase),
      status: initialStatus,
      ...(remainingAmt <= 0
        ? {
            paidAt: (purchase.date || now.slice(0, 10)).slice(0, 10),
            paidByUserId: user.id,
            paidByName: user.name,
          }
        : {}),
      createdByUserId: purchase.createdByUserId || user.id,
      createdByName: purchase.createdByName || user.name,
      shopId: purchase.shopId || undefined,
      purchaseId: purchase.id,
      purchaseNumber: purchase.purchaseNumber,
      createdAt: now,
      updatedAt: now,
    };
  }

  public static getLinkedPurchaseForDebt(
    debt: DebtRecord,
    purchases: Purchase[] = db.getPurchases()
  ): Purchase | undefined {
    if (debt.type !== 'THEY_DEMAND') return undefined;
    const directId = this.extractPurchaseIdFromDebt(debt);
    if (directId) {
      const byId = purchases.find(p => p.id === directId);
      if (byId) return byId;
    }

    const poMatch = /\[PO:([^\]]+)\]/i.exec(debt.notes || '');
    if (poMatch && poMatch[1]) {
      const poNum = poMatch[1].trim().toLowerCase();
      return purchases.find(
        p =>
          p.purchaseNumber.toLowerCase() === poNum &&
          (!debt.shopId || p.shopId === debt.shopId)
      );
    }

    return undefined;
  }

  private static buildMetadataOnlyPurchasePayload(
    purchase: Purchase,
    nextStatus: PaymentStatus,
    updatedAt: string
  ): Record<string, unknown> {
    const { items: _omitItems, ...rest } = purchase;
    return {
      ...rest,
      paymentStatus: nextStatus,
      updatedAt,
    };
  }

  /**
   * Calculate effective status of a debt based on current local date & remaining balance
   */
  public static calculateStatus(debt: DebtRecord, todayStr: string = this.getTodayStr()): DebtStatus {
    if (debt.status === 'PAID') return 'PAID';
    if (debt.status === 'CANCELLED') return 'CANCELLED';
    if (debt.status === 'ARCHIVED') return 'ARCHIVED';

    const paidAmt = debt.paidAmount || 0;
    const remaining =
      debt.remainingAmount !== undefined ? debt.remainingAmount : Math.max(0, debt.amount - paidAmt);

    if (remaining <= 0) {
      return 'PAID';
    }

    if (paidAmt > 0) {
      if (debt.dueDate) {
        const due = debt.dueDate.slice(0, 10);
        if (due < todayStr) return 'OVERDUE';
        if (due === todayStr) return 'DUE_TODAY';
      }
      return 'PARTIALLY_PAID';
    }

    if (!debt.dueDate) {
      return 'PENDING';
    }

    const due = debt.dueDate.slice(0, 10);
    if (due < todayStr) {
      return 'OVERDUE';
    } else if (due === todayStr) {
      return 'DUE_TODAY';
    } else {
      return 'PENDING';
    }
  }

  /**
   * Calculate overdue days from due date to today
   */
  public static getOverdueDays(dueDate?: string, todayStr: string = this.getTodayStr()): number {
    if (!dueDate) return 0;
    const due = new Date(dueDate.slice(0, 10)).getTime();
    const today = new Date(todayStr).getTime();
    if (today <= due) return 0;
    const diffMs = today - due;
    return Math.floor(diffMs / (1000 * 60 * 60 * 24));
  }

  /**
   * Get all debts with user filtering
   * Admin sees all, Shop Admin / canManageDebts sees managed shops + own, Seller sees own
   */
  public static getAllDebts(currentUser?: User): DebtRecord[] {
    let rawDebts = db.getDebts();

    if (currentUser && !isPlatformAdmin(currentUser)) {
      if (this.canManageAllDebts(currentUser)) {
        rawDebts = rawDebts.filter(d => this.canAccessDebtRecord(d, currentUser));
      } else {
        rawDebts = rawDebts.filter(d => d.createdByUserId === currentUser.id);
      }
    }

    const todayStr = this.getTodayStr();

    return rawDebts.map(d => {
      const paidAmount = d.paidAmount || 0;
      const remainingAmount =
        d.remainingAmount !== undefined ? d.remainingAmount : Math.max(0, d.amount - paidAmount);
      const computedStatus = this.calculateStatus({ ...d, remainingAmount, paidAmount }, todayStr);
      const purchaseId = this.extractPurchaseIdFromDebt(d);

      return {
        ...d,
        paidAmount,
        remainingAmount,
        purchaseId,
        status: d.status === 'CANCELLED' || d.status === 'ARCHIVED' ? d.status : computedStatus,
      };
    });
  }

  /**
   * Get Debt Dashboard Summary Metrics with user filtering
   */
  public static getSummary(currentUser?: User): DebtSummary {
    const debts = this.getAllDebts(currentUser);

    const summary: DebtSummary = {
      weDemand: {
        totalOutstanding: 0,
        dueTodayCount: 0,
        dueTodayAmount: 0,
        overdueCount: 0,
        overdueAmount: 0,
        paidCount: 0,
        paidAmount: 0,
        totalCount: 0,
      },
      theyDemand: {
        totalOutstanding: 0,
        dueTodayCount: 0,
        dueTodayAmount: 0,
        overdueCount: 0,
        overdueAmount: 0,
        paidCount: 0,
        paidAmount: 0,
        totalCount: 0,
      },
    };

    debts.forEach(d => {
      const target = d.type === 'WE_DEMAND' ? summary.weDemand : summary.theyDemand;
      target.totalCount += 1;

      const remaining =
        d.remainingAmount !== undefined ? d.remainingAmount : d.status === 'PAID' ? 0 : d.amount;
      const paid = d.paidAmount !== undefined ? d.paidAmount : d.status === 'PAID' ? d.amount : 0;

      if (d.status === 'PAID') {
        target.paidCount += 1;
        target.paidAmount += d.amount;
      } else if (d.status !== 'CANCELLED' && d.status !== 'ARCHIVED') {
        target.totalOutstanding += remaining;
        target.paidAmount += paid;

        if (d.status === 'DUE_TODAY') {
          target.dueTodayCount += 1;
          target.dueTodayAmount += remaining;
        } else if (d.status === 'OVERDUE') {
          target.overdueCount += 1;
          target.overdueAmount += remaining;
        }
      }
    });

    return summary;
  }

  /**
   * Get all supplier payables (THEY_DEMAND debts + any legacy UNPAID/PARTIAL purchases lacking a debt row)
   */
  public static getSupplierPayables(
    options: {
      shopId: string;
      supplierName: string;
      sourceKeys?: string[];
    },
    currentUser?: User
  ): SupplierPayableItem[] {
    const nameKeys = new Set(
      [options.supplierName, ...(options.sourceKeys || [])]
        .map(k => String(k || '').trim().toLowerCase())
        .filter(Boolean)
    );

    const allPurchases = db.getPurchases().filter(p => {
      if ((p as any).status === 'VOIDED') return false;
      if (options.shopId && p.shopId !== options.shopId) return false;
      const supKey = String(p.supplierName || '').trim().toLowerCase();
      return nameKeys.has(supKey);
    });
    const purchaseById = new Map(allPurchases.map(p => [p.id, p]));
    const coveredPurchaseIds = new Set<string>();

    const allDebts = this.getAllDebts(currentUser).filter(d => {
      if (d.type !== 'THEY_DEMAND') return false;
      if (d.status === 'CANCELLED' || d.status === 'ARCHIVED') return false;

      const linkedPurId = this.extractPurchaseIdFromDebt(d);
      if (linkedPurId && purchaseById.has(linkedPurId)) {
        return true;
      }

      if (options.shopId && d.shopId && d.shopId !== options.shopId) {
        return false;
      }
      const debtorKey = String(d.debtorName || '').trim().toLowerCase();
      return nameKeys.has(debtorKey);
    });

    const items: SupplierPayableItem[] = [];

    for (const d of allDebts) {
      const linkedPur = this.getLinkedPurchaseForDebt(d, allPurchases);
      if (linkedPur) {
        coveredPurchaseIds.add(linkedPur.id);
      }
      const total = Math.max(0, Number(d.amount || 0));
      const paid = Math.max(0, Number(d.paidAmount ?? (d.status === 'PAID' ? total : 0)));
      const remaining = Math.max(0, Number(d.remainingAmount ?? Math.max(0, total - paid)));
      items.push({
        kind: 'DEBT',
        id: d.id,
        debtId: d.id,
        purchaseId: linkedPur?.id,
        purchaseNumber: linkedPur?.purchaseNumber || d.purchaseNumber,
        date: (linkedPur?.date || d.createdAt || '').slice(0, 10),
        dueDate: d.dueDate,
        description:
          d.productDescription ||
          (linkedPur ? this.buildPurchaseDebtDescription(linkedPur) : 'Supplier Credit'),
        totalAmount: total,
        paidAmount: paid,
        remainingAmount: remaining,
        status: d.status,
        debt: d,
        purchase: linkedPur,
      });
    }

    for (const p of allPurchases) {
      if (coveredPurchaseIds.has(p.id)) continue;
      if (p.paymentStatus !== 'UNPAID' && p.paymentStatus !== 'PARTIAL') continue;

      const total = Math.max(0, Number(p.totalAmount || 0));
      if (total <= 0) continue;

      items.push({
        kind: 'LEGACY_PURCHASE',
        id: p.id,
        debtId: this.getPurchaseLinkedDebtId(p.id),
        purchaseId: p.id,
        purchaseNumber: p.purchaseNumber,
        date: (p.date || p.createdAt || '').slice(0, 10),
        description: this.buildPurchaseDebtDescription(p),
        totalAmount: total,
        paidAmount: 0,
        remainingAmount: total,
        status: p.paymentStatus === 'PARTIAL' ? 'PARTIALLY_PAID' : 'PENDING',
        purchase: p,
      });
    }

    return items.sort((a, b) => {
      const aOpen = a.remainingAmount > 0 ? 0 : 1;
      const bOpen = b.remainingAmount > 0 ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      const aKey = a.dueDate || a.date || '';
      const bKey = b.dueDate || b.date || '';
      return aKey.localeCompare(bKey);
    });
  }

  /**
   * Create a new debt record — supports both Manual plain-text debts AND Stock-Loan debts
   * that immediately deduct stock from the selected shop and auto-create a sale once fully paid.
   */
  public static async createDebt(
    input: {
      type: DebtType;
      debtorName: string;
      productDescription?: string;
      amount: number;
      dueDate?: string;
      contact?: string;
      notes?: string;
      shopId?: string;
      isStockLoan?: boolean;
      items?: StockLoanItemInput[];
      assistantName?: string;
    },
    user: User
  ): Promise<{ success: boolean; debt?: DebtRecord; error?: string }> {
    const id = `debt-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const now = new Date().toISOString();

    const isStockLoan = Boolean(input.type === 'WE_DEMAND' && input.isStockLoan);
    let totalAmt = Math.max(0, Number(input.amount));
    let resolvedShopName: string | undefined;
    let stockItems: DebtStockItem[] | undefined;
    let updatedProducts: ReturnType<typeof db.getProducts> | null = null;
    let lendMovements: InventoryMovement[] = [];

    if (isStockLoan) {
      if (!canUserSell(user)) {
        return {
          success: false,
          error: 'Lending from stock is disabled because selling is disabled for your account.',
        };
      }
      if (!input.shopId) {
        return { success: false, error: 'Chagua duka / Please select a shop for stock lending.' };
      }

      const shop = db.getShops().find(s => s.id === input.shopId);
      if (!shop) {
        return { success: false, error: 'Selected shop does not exist.' };
      }
      if (shop.status !== 'ACTIVE') {
        return { success: false, error: `Shop "${shop.name}" is currently inactive.` };
      }
      resolvedShopName = shop.name;

      const rawItems = input.items || [];
      if (rawItems.length === 0) {
        return { success: false, error: 'Ongeza angalau bidhaa moja kutoka stock / Add at least one product.' };
      }

      const products = db.getProducts();
      const requestedByProd = new Map<string, number>();
      for (const item of rawItems) {
        if (!item.productId || !Number.isFinite(item.quantity) || item.quantity <= 0) {
          return { success: false, error: 'Kiasi cha kila bidhaa kinapaswa kuwa zaidi ya 0.' };
        }
        if (!Number.isFinite(item.unitPrice) || item.unitPrice <= 0) {
          return { success: false, error: 'Bei ya kila bidhaa inapaswa kuwa zaidi ya 0.' };
        }
        requestedByProd.set(
          item.productId,
          Number(((requestedByProd.get(item.productId) || 0) + Number(item.quantity)).toFixed(4))
        );
      }

      for (const [productId, totalRequested] of requestedByProd.entries()) {
        const product = products.find(p => p.id === productId && p.shopId === input.shopId);
        if (!product) {
          return { success: false, error: `Bidhaa haijapatikana katika ${shop.name}.` };
        }
        if (product.status !== 'ACTIVE') {
          return { success: false, error: `Bidhaa '${product.name}' imezimwa (Inactive).` };
        }
        const avail = Math.max(0, Number(product.currentStock || 0));
        if (avail < totalRequested - 0.0001) {
          return {
            success: false,
            error: `${shop.name} ina ${avail} ${product.unit || 'pcs'} za '${product.name}', huwezi kukopesha ${totalRequested}.`,
          };
        }
      }

      stockItems = [];
      let sumTotal = 0;

      for (const itemInput of rawItems) {
        const product = products.find(p => p.id === itemInput.productId && p.shopId === input.shopId)!;
        const minPurchasePrice = Number(product.purchasePrice || 0);
        if (minPurchasePrice > 0 && Number(itemInput.unitPrice) < minPurchasePrice - 0.0001) {
          return {
            success: false,
            error: `Huwezi kukopesha '${product.name}' chini ya bei ya kununulia (${minPurchasePrice}).`,
          };
        }

        const lineTotal = Number((itemInput.quantity * itemInput.unitPrice).toFixed(2));
        sumTotal += lineTotal;

        const referencePrice =
          product.proposedSellingPrice && product.proposedSellingPrice > 0
            ? product.proposedSellingPrice
            : product.sellingPrice || 0;
        const referenceType: 'PROPOSED' | 'SELLING' =
          product.proposedSellingPrice && product.proposedSellingPrice > 0 ? 'PROPOSED' : 'SELLING';

        stockItems.push({
          id: generateUUID(),
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          unit: product.unit || 'pcs',
          shopId: input.shopId,
          quantity: Number(Number(itemInput.quantity).toFixed(4)),
          unitPrice: Number(Number(itemInput.unitPrice).toFixed(2)),
          purchasePrice: Number(product.purchasePrice || 0),
          total: lineTotal,
          referencePrice,
          referenceType,
        });
      }

      totalAmt = Number(sumTotal.toFixed(2));

      const runningStock = new Map<string, number>();
      products.forEach(p => {
        if (p.shopId === input.shopId) {
          runningStock.set(p.id, Number(p.currentStock || 0));
        }
      });

      const shortId = id.slice(-6);
      lendMovements = stockItems.map((item, idx) => {
        const prevQty = runningStock.get(item.productId) ?? 0;
        const nextQty = Number((prevQty - item.quantity).toFixed(4));
        runningStock.set(item.productId, nextQty);
        return {
          id: `debt-lend-mov-${id}-${idx}`,
          shopId: input.shopId!,
          shopName: shop.name,
          productId: item.productId,
          productName: item.productName,
          previousQty: prevQty,
          changeQty: -item.quantity,
          newQty: nextQty,
          type: 'ADJUSTMENT',
          reason: `Lent from stock to ${input.debtorName.trim()} (Debt #${shortId})`,
          costValue: Number((item.quantity * item.purchasePrice).toFixed(2)),
          referenceId: id,
          userId: user.id,
          userName: user.name,
          createdAt: now,
        };
      });

      updatedProducts = products.map(prod => {
        if (prod.shopId === input.shopId && runningStock.has(prod.id)) {
          const finalStock = runningStock.get(prod.id)!;
          if (finalStock !== prod.currentStock) {
            return {
              ...prod,
              currentStock: finalStock,
              updatedAt: now,
            };
          }
        }
        return prod;
      });
    }

    const descriptionText = isStockLoan
      ? (input.productDescription || '').trim() || this.buildStockLoanDescription(stockItems || [])
      : (input.productDescription || '').trim();

    const initialStatus = input.dueDate
      ? this.calculateStatus({
          id,
          type: input.type,
          debtorName: input.debtorName.trim(),
          amount: totalAmt,
          paidAmount: 0,
          remainingAmount: totalAmt,
          dueDate: input.dueDate,
          status: 'PENDING',
          createdByUserId: user.id,
          createdByName: user.name,
          createdAt: now,
          updatedAt: now,
        })
      : 'PENDING';

    const trimmedAssistant = input.assistantName?.trim();

    const record: DebtRecord = {
      id,
      type: input.type,
      debtorName: input.debtorName.trim(),
      productDescription: descriptionText,
      amount: totalAmt,
      paidAmount: 0,
      remainingAmount: totalAmt,
      payments: [],
      dueDate: input.dueDate || undefined,
      contact: (input.contact || '').trim() || undefined,
      notes: (input.notes || '').trim() || undefined,
      status: initialStatus,
      createdByUserId: user.id,
      createdByName: user.name,
      shopId: input.shopId || undefined,
      ...(resolvedShopName ? { shopName: resolvedShopName } : {}),
      ...(isStockLoan
        ? {
            isStockLoan: true,
            items: stockItems,
            stockDeducted: true,
            ...(trimmedAssistant ? { assistantName: trimmedAssistant } : {}),
          }
        : {}),
      createdAt: now,
      updatedAt: now,
    };

    const commit = await SyncService.commitOperation({
      operation: 'CREATE_DEBT',
      entityType: 'DEBT',
      entityId: record.id,
      payload: record,
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.runBatch(() => {
      if (updatedProducts) {
        db.saveProducts(updatedProducts);
      }
      if (lendMovements.length > 0) {
        db.saveMovements([...lendMovements, ...db.getMovements()]);
      }
      db.addDebt(record);

      if (isStockLoan && stockItems) {
        db.addAuditLog({
          id: generateUUID(),
          userId: user.id,
          userName: user.name,
          action: 'CREATE_STOCK_LOAN_DEBT',
          details: `Lent ${stockItems.length} item(s) to ${record.debtorName} from [${resolvedShopName}] (${totalAmt.toLocaleString()}) — stock deducted immediately`,
          entityType: 'DEBT',
          entityId: record.id,
          shopId: record.shopId,
          timestamp: now,
        });
      }
    });

    return { success: true, debt: record };
  }

  /**
   * Record a partial or full payment on a debt with ownership check.
   * - For supplier debts (THEY_DEMAND): updates linked Purchase paymentStatus to PAID/PARTIAL.
   * - For stock-loan debts (WE_DEMAND + isStockLoan): once remaining reaches 0, automatically
   *   creates a Sale on the exact payment date WITHOUT double-deducting stock.
   */
  public static async recordPayment(
    debtId: string,
    paymentAmount: number,
    user: User,
    options?: {
      paymentDate?: string;
      paymentMethod?: string;
      notes?: string;
    }
  ): Promise<{
    success: boolean;
    debt?: DebtRecord;
    createdSale?: Sale;
    settledPurchase?: Purchase;
    updatedPurchase?: Purchase;
    error?: string;
  }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) {
      return { success: false, error: 'Rekodi ya deni haijapatikana / Debt not found' };
    }

    if (!isPlatformAdmin(user) && !this.canAccessDebtRecord(existing, user)) {
      return {
        success: false,
        error: 'Unaweza kusimamia madeni yako tu / You can only manage your own debts.',
      };
    }

    if (paymentAmount <= 0) {
      return {
        success: false,
        error: 'Kiasi cha malipo kinapaswa kuwa zaidi ya 0 / Payment amount must be > 0',
      };
    }

    const currentPaid = existing.paidAmount || (existing.status === 'PAID' ? existing.amount : 0);
    const currentRemaining =
      existing.remainingAmount !== undefined
        ? existing.remainingAmount
        : Math.max(0, existing.amount - currentPaid);

    if (paymentAmount > currentRemaining && currentRemaining > 0) {
      return {
        success: false,
        error: `Kiasi kinacholipwa (TSh ${paymentAmount.toLocaleString()}) kinazidi salio lililobaki (TSh ${currentRemaining.toLocaleString()})`,
      };
    }

    const newPaidAmount = Number((currentPaid + paymentAmount).toFixed(2));
    const newRemaining = Math.max(0, Number((existing.amount - newPaidAmount).toFixed(2)));
    const isFullyPaid = newRemaining <= 0;
    const rawPayDate = (options?.paymentDate || this.getTodayStr()).slice(0, 10);
    const paymentDate = /^\d{4}-\d{2}-\d{2}$/.test(rawPayDate) ? rawPayDate : this.getTodayStr();
    const now = new Date().toISOString();

    const paymentEntry: DebtPayment = {
      id: `pay-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      debtId: existing.id,
      amount: Number(paymentAmount.toFixed(2)),
      paymentDate,
      paymentMethod: options?.paymentMethod || 'CASH',
      paidByUserId: user.id,
      paidByName: user.name,
      notes: options?.notes?.trim() || undefined,
      remainingAfter: newRemaining,
      createdAt: now,
    };

    const existingPayments = existing.payments || [];
    const updatedPayments = [...existingPayments, paymentEntry];
    const newStatus: DebtStatus = isFullyPaid ? 'PAID' : 'PARTIALLY_PAID';

    // Check if this stock-loan debt has now finished paying -> auto-create Sale on paymentDate
    const shouldCreateSale =
      isFullyPaid &&
      existing.type === 'WE_DEMAND' &&
      Boolean(existing.isStockLoan) &&
      Array.isArray(existing.items) &&
      existing.items.length > 0 &&
      !existing.convertedSaleId;

    let createdSaleLocal: Sale | undefined;
    let createdSaleCloudPayload: Sale | undefined;

    if (shouldCreateSale && existing.items) {
      const saleShopId = existing.shopId || existing.items[0]?.shopId || '';
      const shop = db.getShops().find(s => s.id === saleShopId);
      const saleShopName = existing.shopName || shop?.name || 'Shop';
      const saleId = generateUUID();
      const receiptNumber = generateReceiptNumber();

      const saleItems: SaleItem[] = existing.items.map(item => ({
        id: generateUUID(),
        saleId,
        shopId: saleShopId,
        productId: item.productId,
        productName: item.productName,
        sku: item.sku || '',
        unitPrice: Number(item.unitPrice || 0),
        purchasePrice: Number(item.purchasePrice || 0),
        quantity: Number(item.quantity || 0),
        discount: 0,
        total: Number(item.total ?? Number(item.quantity || 0) * Number(item.unitPrice || 0)),
        referencePrice: item.referencePrice,
        referenceType: item.referenceType,
      }));

      const itemsSubtotal = Number(saleItems.reduce((s, i) => s + i.total, 0).toFixed(2));
      const totalCostOfGoods = Number(
        saleItems.reduce((s, i) => s + i.quantity * i.purchasePrice, 0).toFixed(2)
      );
      const finalTotal = Number((existing.amount > 0 ? existing.amount : itemsSubtotal).toFixed(2));
      const overallDiscount = Number(Math.max(0, itemsSubtotal - finalTotal).toFixed(2));
      const grossProfit = Number((finalTotal - totalCostOfGoods).toFixed(2));
      const salePaymentMethod = normalizePaymentMethodForSale(options?.paymentMethod);

      const noteParts: string[] = [
        `Settled from Stock Loan (${existing.debtorName})`,
        `Paid on ${paymentDate}`,
      ];
      if (existing.notes?.trim()) noteParts.push(existing.notes.trim());
      if (options?.notes?.trim()) noteParts.push(options.notes.trim());

      const baseSale: Sale = {
        id: saleId,
        receiptNumber,
        shopId: saleShopId,
        shopName: saleShopName,
        sellerId: existing.createdByUserId || user.id,
        sellerName: existing.createdByName || user.name,
        ...(existing.assistantName ? { assistantName: existing.assistantName } : {}),
        subtotal: itemsSubtotal,
        discount: overallDiscount,
        tax: 0,
        total: finalTotal,
        costOfGoods: totalCostOfGoods,
        grossProfit,
        paymentMethod: salePaymentMethod,
        amountReceived: finalTotal,
        change: 0,
        status: 'COMPLETED',
        notes: noteParts.join(' · '),
        createdAt: now,
        saleDate: paymentDate,
        items: saleItems,
      };

      createdSaleLocal = baseSale;
      createdSaleCloudPayload = {
        ...baseSale,
        skipStockDeduction: true,
      };
    }

    const patch: Partial<DebtRecord> = {
      paidAmount: newPaidAmount,
      remainingAmount: newRemaining,
      payments: updatedPayments,
      status: newStatus,
      updatedAt: now,
      ...(isFullyPaid
        ? {
            paidAt: paymentDate,
            paidByUserId: user.id,
            paidByName: user.name,
            paymentNotes: options?.notes?.trim() || undefined,
            ...(createdSaleLocal
              ? {
                  convertedSaleId: createdSaleLocal.id,
                  convertedReceiptNumber: createdSaleLocal.receiptNumber,
                  convertedSaleDate: paymentDate,
                }
              : {}),
          }
        : {}),
    };

    const updated = { ...existing, ...patch };
    const operations: CloudOperation[] = [
      {
        operation: 'UPDATE_DEBT',
        entityType: 'DEBT',
        entityId: debtId,
        payload: updated,
      },
    ];

    if (createdSaleCloudPayload) {
      operations.push({
        operation: 'CREATE_SALE',
        entityType: 'SALE',
        entityId: createdSaleCloudPayload.id,
        payload: createdSaleCloudPayload,
      });
    }

    // Bidirectional sync: if this is a supplier debt linked to a purchase, update Purchase paymentStatus automatically
    const linkedPurchase = this.getLinkedPurchaseForDebt(existing);
    let nextPurchaseStatus: PaymentStatus | null = null;
    if (linkedPurchase) {
      if (isFullyPaid && linkedPurchase.paymentStatus !== 'PAID') {
        nextPurchaseStatus = 'PAID';
      } else if (!isFullyPaid && newPaidAmount > 0 && linkedPurchase.paymentStatus === 'UNPAID') {
        nextPurchaseStatus = 'PARTIAL';
      }

      if (nextPurchaseStatus) {
        operations.push({
          operation: 'UPDATE_PURCHASE',
          entityType: 'PURCHASE',
          entityId: linkedPurchase.id,
          payload: this.buildMetadataOnlyPurchasePayload(linkedPurchase, nextPurchaseStatus, now),
        });
      }
    }

    const commit = await SyncService.commitOperations(operations);
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    let updatedPurchaseObj: Purchase | undefined;
    db.runBatch(() => {
      db.updateDebt(debtId, patch);

      if (createdSaleLocal) {
        db.saveSales([createdSaleLocal, ...db.getSales()]);
        db.addAuditLog({
          id: generateUUID(),
          userId: user.id,
          userName: user.name,
          action: 'DEBT_SETTLED_AUTO_SALE',
          details: `Stock loan for ${existing.debtorName} fully paid on ${paymentDate}; auto-created sale ${createdSaleLocal.receiptNumber} (${createdSaleLocal.total.toLocaleString()})`,
          entityType: 'SALE',
          entityId: createdSaleLocal.id,
          shopId: createdSaleLocal.shopId,
          timestamp: now,
        });
      }

      if (linkedPurchase && nextPurchaseStatus) {
        updatedPurchaseObj = {
          ...linkedPurchase,
          paymentStatus: nextPurchaseStatus,
          updatedAt: now,
        };
        const nextPurchases = db
          .getPurchases()
          .map(p => (p.id === linkedPurchase.id ? updatedPurchaseObj! : p));
        db.savePurchases(nextPurchases);

        db.addAuditLog({
          id: generateUUID(),
          userId: user.id,
          userName: user.name,
          action:
            nextPurchaseStatus === 'PAID' ? 'SUPPLIER_DEBT_SETTLED' : 'SUPPLIER_DEBT_PARTIAL',
          details: `Supplier debt payment (${paymentAmount.toLocaleString()}) updated PO ${linkedPurchase.purchaseNumber} (${linkedPurchase.supplierName}) to ${nextPurchaseStatus}`,
          entityType: 'PURCHASE',
          entityId: linkedPurchase.id,
          shopId: linkedPurchase.shopId,
          timestamp: now,
        });
      }
    });

    return {
      success: true,
      debt: updated,
      createdSale: createdSaleLocal,
      settledPurchase: nextPurchaseStatus === 'PAID' ? updatedPurchaseObj : undefined,
      updatedPurchase: updatedPurchaseObj,
    };
  }

  /**
   * Pay one or multiple supplier debts / credit purchases from the Supplier List.
   */
  public static async paySupplierDebts(
    params: {
      shopId: string;
      supplierName: string;
      supplierPhone?: string;
      sourceKeys?: string[];
      amount: number;
      paymentDate?: string;
      paymentMethod?: string;
      notes?: string;
      targetItemId?: string;
    },
    user: User
  ): Promise<{
    success: boolean;
    appliedAmount?: number;
    settledPurchaseCount?: number;
    updatedDebtCount?: number;
    error?: string;
  }> {
    const cleanAmount = Number((Number(params.amount) || 0).toFixed(2));
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      return { success: false, error: 'Payment amount must be greater than 0.' };
    }

    const payables = this.getSupplierPayables(
      {
        shopId: params.shopId,
        supplierName: params.supplierName,
        sourceKeys: params.sourceKeys,
      },
      user
    ).filter(item => item.remainingAmount > 0);

    if (payables.length === 0) {
      return { success: false, error: 'This supplier has no remaining credit balance to pay.' };
    }

    const targetPayables = params.targetItemId
      ? payables.filter(p => p.id === params.targetItemId || p.debtId === params.targetItemId)
      : payables;

    if (targetPayables.length === 0) {
      return {
        success: false,
        error: 'Selected supplier invoice/debt was not found or is already paid.',
      };
    }

    const maxPayable = Number(
      targetPayables.reduce((s, p) => s + p.remainingAmount, 0).toFixed(2)
    );
    if (cleanAmount > maxPayable + 0.01) {
      return {
        success: false,
        error: `Payment amount (${cleanAmount.toLocaleString()}) exceeds remaining balance (${maxPayable.toLocaleString()}).`,
      };
    }

    const now = new Date().toISOString();
    const paymentDate = params.paymentDate || this.getTodayStr();
    const paymentMethod = params.paymentMethod || 'CASH';
    const noteText = params.notes?.trim() || `Paid from Supplier List (${params.supplierName})`;

    const operations: CloudOperation[] = [];
    const debtUpdates: Array<{ id: string; patch: Partial<DebtRecord> }> = [];
    const debtsToAdd: DebtRecord[] = [];
    const purchaseUpdates = new Map<string, Purchase>();

    let remainingBudget = cleanAmount;
    let settledPurchaseCount = 0;
    let updatedDebtCount = 0;

    for (let idx = 0; idx < targetPayables.length && remainingBudget > 0.001; idx++) {
      const item = targetPayables[idx];
      const applyAmt = Number(Math.min(remainingBudget, item.remainingAmount).toFixed(2));
      if (applyAmt <= 0) continue;

      remainingBudget = Number((remainingBudget - applyAmt).toFixed(2));
      updatedDebtCount += 1;

      if (item.kind === 'DEBT' && item.debt) {
        const existing = item.debt;
        const currentPaid = existing.paidAmount || 0;
        const newPaidAmount = Number((currentPaid + applyAmt).toFixed(2));
        const newRemaining = Math.max(0, Number((existing.amount - newPaidAmount).toFixed(2)));
        const isFullyPaid = newRemaining <= 0;
        const newStatus: DebtStatus = isFullyPaid ? 'PAID' : 'PARTIALLY_PAID';

        const paymentEntry: DebtPayment = {
          id: `pay-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`,
          debtId: existing.id,
          amount: applyAmt,
          paymentDate,
          paymentMethod,
          paidByUserId: user.id,
          paidByName: user.name,
          notes: noteText,
          remainingAfter: newRemaining,
          createdAt: now,
        };

        const patch: Partial<DebtRecord> = {
          paidAmount: newPaidAmount,
          remainingAmount: newRemaining,
          payments: [...(existing.payments || []), paymentEntry],
          status: newStatus,
          updatedAt: now,
          ...(isFullyPaid
            ? {
                paidAt: paymentDate,
                paidByUserId: user.id,
                paidByName: user.name,
                paymentNotes: noteText,
              }
            : {}),
        };

        const updatedDebt = { ...existing, ...patch };
        operations.push({
          operation: 'UPDATE_DEBT',
          entityType: 'DEBT',
          entityId: existing.id,
          payload: updatedDebt,
        });
        debtUpdates.push({ id: existing.id, patch });

        const linkedPur = item.purchase || this.getLinkedPurchaseForDebt(existing);
        if (linkedPur) {
          const nextPurStatus: PaymentStatus | null = isFullyPaid
            ? linkedPur.paymentStatus !== 'PAID'
              ? 'PAID'
              : null
            : linkedPur.paymentStatus === 'UNPAID'
              ? 'PARTIAL'
              : null;

          if (nextPurStatus) {
            operations.push({
              operation: 'UPDATE_PURCHASE',
              entityType: 'PURCHASE',
              entityId: linkedPur.id,
              payload: this.buildMetadataOnlyPurchasePayload(linkedPur, nextPurStatus, now),
            });
            purchaseUpdates.set(linkedPur.id, {
              ...linkedPur,
              paymentStatus: nextPurStatus,
              updatedAt: now,
            });
            if (nextPurStatus === 'PAID') settledPurchaseCount += 1;
          }
        }
      } else if (item.kind === 'LEGACY_PURCHASE' && item.purchase) {
        const pur = item.purchase;
        const newPaidAmount = applyAmt;
        const newRemaining = Math.max(0, Number((pur.totalAmount - newPaidAmount).toFixed(2)));
        const isFullyPaid = newRemaining <= 0;
        const nextPurStatus: PaymentStatus = isFullyPaid ? 'PAID' : 'PARTIAL';

        const createdDebt = this.buildPurchaseDebtRecord(
          { ...pur, paymentStatus: nextPurStatus },
          user,
          { initialPaidAmount: newPaidAmount, now }
        );
        createdDebt.paidAmount = newPaidAmount;
        createdDebt.remainingAmount = newRemaining;
        createdDebt.status = isFullyPaid ? 'PAID' : 'PARTIALLY_PAID';
        createdDebt.payments = [
          {
            id: `pay-${Date.now()}-${idx}-${Math.floor(Math.random() * 1000)}`,
            debtId: createdDebt.id,
            amount: applyAmt,
            paymentDate,
            paymentMethod,
            paidByUserId: user.id,
            paidByName: user.name,
            notes: noteText,
            remainingAfter: newRemaining,
            createdAt: now,
          },
        ];
        if (isFullyPaid) {
          createdDebt.paidAt = paymentDate;
          createdDebt.paidByUserId = user.id;
          createdDebt.paidByName = user.name;
          createdDebt.paymentNotes = noteText;
        }

        operations.push({
          operation: 'CREATE_DEBT',
          entityType: 'DEBT',
          entityId: createdDebt.id,
          payload: createdDebt,
        });
        debtsToAdd.push(createdDebt);

        operations.push({
          operation: 'UPDATE_PURCHASE',
          entityType: 'PURCHASE',
          entityId: pur.id,
          payload: this.buildMetadataOnlyPurchasePayload(pur, nextPurStatus, now),
        });
        purchaseUpdates.set(pur.id, {
          ...pur,
          paymentStatus: nextPurStatus,
          updatedAt: now,
        });
        if (nextPurStatus === 'PAID') settledPurchaseCount += 1;
      }
    }

    if (operations.length === 0) {
      return { success: false, error: 'No payment operations could be prepared.' };
    }

    const commit = await SyncService.commitOperations(operations);
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.runBatch(() => {
      for (const u of debtUpdates) {
        db.updateDebt(u.id, u.patch);
      }
      for (const d of debtsToAdd) {
        if (!db.getDebts().some(existing => existing.id === d.id)) {
          db.addDebt(d);
        }
      }
      if (purchaseUpdates.size > 0) {
        const nextPurchases = db.getPurchases().map(p => purchaseUpdates.get(p.id) || p);
        db.savePurchases(nextPurchases);
      }
    });

    const appliedAmount = Number((cleanAmount - remainingBudget).toFixed(2));
    db.addAuditLog({
      id: generateUUID(),
      userId: user.id,
      userName: user.name,
      action: 'SUPPLIER_PAYMENT',
      details: `Paid ${appliedAmount.toLocaleString()} to supplier ${params.supplierName} across ${updatedDebtCount} record(s); ${settledPurchaseCount} purchase(s) marked PAID.`,
      entityType: 'DEBT',
      shopId: params.shopId,
      timestamp: now,
    });

    return {
      success: true,
      appliedAmount,
      settledPurchaseCount,
      updatedDebtCount,
    };
  }

  /**
   * Mark a debt as fully Paid with ownership check
   */
  public static async markAsPaid(
    debtId: string,
    user: User,
    paymentNotes?: string,
    paymentDate: string = new Date().toISOString()
  ): Promise<{ success: boolean; createdSale?: Sale; error?: string }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) return { success: false, error: 'Debt not found.' };

    if (!isPlatformAdmin(user) && !this.canAccessDebtRecord(existing, user)) {
      return { success: false, error: 'You can only manage your own debts.' };
    }

    const currentPaid = existing.paidAmount || 0;
    const currentRemaining =
      existing.remainingAmount !== undefined
        ? existing.remainingAmount
        : Math.max(0, existing.amount - currentPaid);

    const res = await this.recordPayment(
      debtId,
      currentRemaining > 0 ? currentRemaining : existing.amount,
      user,
      {
        paymentDate: paymentDate.slice(0, 10),
        notes: paymentNotes,
        paymentMethod: 'CASH',
      }
    );

    return { success: res.success, createdSale: res.createdSale, error: res.error };
  }

  /**
   * Update an existing debt record with ownership check.
   * Supports editing items on active (unpaid) stock-loan debts while syncing inventory deltas.
   */
  public static async updateDebt(
    debtId: string,
    patch: Partial<DebtRecord> & { editItems?: StockLoanItemInput[] },
    currentUser?: User
  ): Promise<{ success: boolean; error?: string }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) return { success: false, error: 'Debt not found.' };

    if (currentUser && !isPlatformAdmin(currentUser) && !this.canAccessDebtRecord(existing, currentUser)) {
      return { success: false, error: 'You can only manage your own debts.' };
    }

    const { editItems, ...cleanPatch } = patch;
    const nextPatch: Partial<DebtRecord> = { ...cleanPatch };
    const now = new Date().toISOString();

    let updatedProducts: ReturnType<typeof db.getProducts> | null = null;
    const editMovements: InventoryMovement[] = [];
    let stockItemsChanged = false;

    if (
      editItems &&
      existing.isStockLoan &&
      !existing.convertedSaleId &&
      existing.status !== 'PAID'
    ) {
      if (editItems.length === 0) {
        return { success: false, error: 'Ongeza angalau bidhaa moja / At least one item is required.' };
      }

      const targetShopId = nextPatch.shopId || existing.shopId || '';
      const shop = db.getShops().find(s => s.id === targetShopId);
      const products = db.getProducts();

      const oldQtyByProd = new Map<string, number>();
      const newQtyByProd = new Map<string, number>();

      for (const oi of existing.items || []) {
        oldQtyByProd.set(
          oi.productId,
          Number(((oldQtyByProd.get(oi.productId) || 0) + Number(oi.quantity || 0)).toFixed(4))
        );
      }

      for (const ni of editItems) {
        if (!ni.productId || !Number.isFinite(ni.quantity) || ni.quantity <= 0) {
          return { success: false, error: 'Kiasi cha kila bidhaa kinapaswa kuwa zaidi ya 0.' };
        }
        if (!Number.isFinite(ni.unitPrice) || ni.unitPrice <= 0) {
          return { success: false, error: 'Bei ya kila bidhaa inapaswa kuwa zaidi ya 0.' };
        }
        newQtyByProd.set(
          ni.productId,
          Number(((newQtyByProd.get(ni.productId) || 0) + Number(ni.quantity)).toFixed(4))
        );
      }

      for (const [productId, newQty] of newQtyByProd.entries()) {
        const product = products.find(p => p.id === productId && (!targetShopId || p.shopId === targetShopId));
        if (!product) {
          return { success: false, error: `Bidhaa haijapatikana (${productId}).` };
        }
        const oldQty = oldQtyByProd.get(productId) || 0;
        const additionalNeeded = Number((newQty - oldQty).toFixed(4));
        if (additionalNeeded > 0.0001) {
          const avail = Math.max(0, Number(product.currentStock || 0));
          if (avail < additionalNeeded - 0.0001) {
            return {
              success: false,
              error: `${shop?.name || 'Shop'} ina ${avail} ${product.unit || 'pcs'} za '${product.name}', huwezi kuongeza ${additionalNeeded}.`,
            };
          }
        }
      }

      const rebuiltItems: DebtStockItem[] = [];
      let sumTotal = 0;

      for (const itemInput of editItems) {
        const product = products.find(p => p.id === itemInput.productId)!;
        const minPurchasePrice = Number(product.purchasePrice || 0);
        if (minPurchasePrice > 0 && Number(itemInput.unitPrice) < minPurchasePrice - 0.0001) {
          return {
            success: false,
            error: `Huwezi kukopesha '${product.name}' chini ya bei ya kununulia (${minPurchasePrice}).`,
          };
        }

        const lineTotal = Number((itemInput.quantity * itemInput.unitPrice).toFixed(2));
        sumTotal += lineTotal;

        const referencePrice =
          product.proposedSellingPrice && product.proposedSellingPrice > 0
            ? product.proposedSellingPrice
            : product.sellingPrice || 0;
        const referenceType: 'PROPOSED' | 'SELLING' =
          product.proposedSellingPrice && product.proposedSellingPrice > 0 ? 'PROPOSED' : 'SELLING';

        rebuiltItems.push({
          id: generateUUID(),
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          unit: product.unit || 'pcs',
          shopId: targetShopId || product.shopId,
          quantity: Number(Number(itemInput.quantity).toFixed(4)),
          unitPrice: Number(Number(itemInput.unitPrice).toFixed(2)),
          purchasePrice: Number(product.purchasePrice || 0),
          total: lineTotal,
          referencePrice,
          referenceType,
        });
      }

      const alreadyPaid = existing.paidAmount || 0;
      const newTotal = Number(sumTotal.toFixed(2));
      if (newTotal < alreadyPaid - 0.01) {
        return {
          success: false,
          error: `Jumla mpya (${newTotal.toLocaleString()}) haiwezi kuwa chini ya kiasi kilicholipwa tayari (${alreadyPaid.toLocaleString()}).`,
        };
      }

      nextPatch.items = rebuiltItems;
      nextPatch.amount = newTotal;
      if (!nextPatch.productDescription || nextPatch.productDescription.trim() === existing.productDescription) {
        nextPatch.productDescription = this.buildStockLoanDescription(rebuiltItems);
      }

      // Compute local stock adjustments
      const workingProducts = [...products];
      const touchedIds = new Set<string>([...oldQtyByProd.keys(), ...newQtyByProd.keys()]);

      for (const productId of touchedIds) {
        const oldQty = oldQtyByProd.get(productId) || 0;
        const newQty = newQtyByProd.get(productId) || 0;
        const netDelta = Number((oldQty - newQty).toFixed(4));
        if (Math.abs(netDelta) <= 0.0001) continue;
        stockItemsChanged = true;

        const idx = workingProducts.findIndex(p => p.id === productId);
        if (idx !== -1) {
          const prod = workingProducts[idx];
          const prevQty = Number(prod.currentStock || 0);
          const nextQty = Number(Math.max(0, prevQty + netDelta).toFixed(4));
          workingProducts[idx] = { ...prod, currentStock: nextQty, updatedAt: now };
          editMovements.push({
            id: `debtedit-${existing.id}-${now}-${productId}`,
            shopId: targetShopId || prod.shopId,
            shopName: shop?.name || existing.shopName,
            productId: prod.id,
            productName: prod.name,
            previousQty: prevQty,
            changeQty: netDelta,
            newQty: nextQty,
            type: 'CORRECTION',
            reason: `Stock Loan Edit (${nextPatch.debtorName || existing.debtorName})`,
            costValue: Number((Math.abs(netDelta) * Number(prod.purchasePrice || 0)).toFixed(2)),
            referenceId: existing.id,
            userId: currentUser?.id || existing.createdByUserId,
            userName: currentUser?.name || existing.createdByName,
            createdAt: now,
          });
        }
      }

      if (stockItemsChanged) {
        updatedProducts = workingProducts;
      }
    }

    if (nextPatch.amount !== undefined) {
      const paid = nextPatch.paidAmount !== undefined ? nextPatch.paidAmount : existing.paidAmount || 0;
      nextPatch.remainingAmount = Math.max(0, Number((nextPatch.amount - paid).toFixed(2)));
      if (nextPatch.remainingAmount <= 0) {
        nextPatch.status = 'PAID';
      } else {
        nextPatch.status = this.calculateStatus({
          ...existing,
          ...nextPatch,
          paidAmount: paid,
          remainingAmount: nextPatch.remainingAmount,
        });
      }
    }

    nextPatch.updatedAt = now;
    const updated = { ...existing, ...nextPatch };
    const cloudPayload: any = {
      ...updated,
      ...(stockItemsChanged
        ? {
            _stockItemsChanged: true,
            updatedByUserId: currentUser?.id,
            updatedByName: currentUser?.name,
          }
        : {}),
    };

    const operations: CloudOperation[] = [
      {
        operation: 'UPDATE_DEBT',
        entityType: 'DEBT',
        entityId: debtId,
        payload: cloudPayload,
      },
    ];

    const linkedPurchase = this.getLinkedPurchaseForDebt(updated);
    const updatedPaid = updated.paidAmount || 0;
    const updatedRemaining =
      updated.remainingAmount !== undefined
        ? updated.remainingAmount
        : Math.max(0, updated.amount - updatedPaid);
    let nextPurStatus: PaymentStatus | null = null;
    if (linkedPurchase) {
      if ((updated.status === 'PAID' || updatedRemaining <= 0) && linkedPurchase.paymentStatus !== 'PAID') {
        nextPurStatus = 'PAID';
      } else if (updatedPaid > 0 && updatedRemaining > 0 && linkedPurchase.paymentStatus === 'UNPAID') {
        nextPurStatus = 'PARTIAL';
      }
      if (nextPurStatus) {
        operations.push({
          operation: 'UPDATE_PURCHASE',
          entityType: 'PURCHASE',
          entityId: linkedPurchase.id,
          payload: this.buildMetadataOnlyPurchasePayload(linkedPurchase, nextPurStatus, now),
        });
      }
    }

    const commit = await SyncService.commitOperations(operations);
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.runBatch(() => {
      if (updatedProducts) {
        db.saveProducts(updatedProducts);
      }
      if (editMovements.length > 0) {
        db.saveMovements([...editMovements, ...db.getMovements()]);
      }
      db.updateDebt(debtId, nextPatch);
      if (linkedPurchase && nextPurStatus) {
        const nextPurchases = db.getPurchases().map(p =>
          p.id === linkedPurchase.id ? { ...p, paymentStatus: nextPurStatus!, updatedAt: now } : p
        );
        db.savePurchases(nextPurchases);
      }
    });

    return { success: true };
  }

  private static canVoidOrDeleteDebt(existing: DebtRecord, currentUser?: User): boolean {
    if (!currentUser) return true;
    return (
      isPlatformAdmin(currentUser) ||
      hasAdminAccess(currentUser) ||
      Boolean(currentUser.permissions?.canManageDebts) ||
      existing.createdByUserId === currentUser.id
    );
  }

  /**
   * Void an active/unpaid debt: returns everything as before (restores lent stock to shop
   * inventory if stock loan) and deletes the full debt record & any partial payment rows.
   */
  public static async voidDebt(
    debtId: string,
    currentUser?: User
  ): Promise<{ success: boolean; restockedCount?: number; error?: string }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) return { success: false, error: 'Debt not found.' };

    if (!this.canVoidOrDeleteDebt(existing, currentUser)) {
      return { success: false, error: 'You do not have permission to void this debt.' };
    }

    if (existing.status === 'PAID') {
      return {
        success: false,
        error: 'Fully paid debts cannot be voided — use Delete instead.',
      };
    }

    const shouldRestock =
      Boolean(existing.isStockLoan) &&
      Boolean(existing.stockDeducted) &&
      !existing.convertedSaleId &&
      Array.isArray(existing.items) &&
      existing.items.length > 0;

    const commit = await SyncService.commitOperation({
      operation: 'DELETE_DEBT',
      entityType: 'DEBT',
      entityId: debtId,
      payload: {
        id: debtId,
        mode: 'VOID',
        restock: true,
        deletedByUserId: currentUser?.id,
        deletedByName: currentUser?.name,
      },
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    let restockedCount = 0;
    const nowIso = new Date().toISOString();

    db.runBatch(() => {
      if (shouldRestock && existing.items) {
        const products = [...db.getProducts()];
        const restockMovements: InventoryMovement[] = [];

        existing.items.forEach((item, idx) => {
          const qty = Number(item.quantity || 0);
          if (!item.productId || qty <= 0) return;
          const pIdx = products.findIndex(p => p.id === item.productId);
          if (pIdx === -1) return;

          const prod = products[pIdx];
          const prevQty = Number(prod.currentStock || 0);
          const nextQty = Number((prevQty + qty).toFixed(4));
          products[pIdx] = { ...prod, currentStock: nextQty, updatedAt: nowIso };
          restockedCount += 1;

          restockMovements.push({
            id: `debt-void-restock-${existing.id}-${idx}`,
            shopId: item.shopId || existing.shopId || prod.shopId,
            shopName: existing.shopName,
            productId: prod.id,
            productName: item.productName || prod.name,
            previousQty: prevQty,
            changeQty: qty,
            newQty: nextQty,
            type: 'VOID_RETURN',
            reason: `Voided stock loan — stock returned (${existing.debtorName})`,
            costValue: Number((qty * Number(item.purchasePrice || prod.purchasePrice || 0)).toFixed(2)),
            referenceId: existing.id,
            userId: currentUser?.id || existing.createdByUserId,
            userName: currentUser?.name || existing.createdByName,
            createdAt: nowIso,
          });
        });

        if (restockedCount > 0) {
          db.saveProducts(products);
          db.saveMovements([...restockMovements, ...db.getMovements()]);
        }
      }

      db.deleteDebt(debtId);
    });

    if (currentUser) {
      db.addAuditLog({
        id: generateUUID(),
        userId: currentUser.id,
        userName: currentUser.name,
        action: 'VOID_DEBT',
        details: `Voided ${existing.type} debt for ${existing.debtorName} (${existing.amount.toLocaleString()})${
          restockedCount > 0 ? `; returned ${restockedCount} product(s) to stock` : ''
        }.`,
        entityType: 'DEBT',
        entityId: debtId,
        shopId: existing.shopId,
        timestamp: nowIso,
      });
    }

    return { success: true, restockedCount };
  }

  /**
   * Permanently delete a fully paid debt record WITHOUT returning stock.
   * Only available for PAID debts (unpaid debts should be Voided instead).
   */
  public static async deleteDebt(
    debtId: string,
    currentUser?: User
  ): Promise<{ success: boolean; error?: string }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) return { success: false, error: 'Debt not found.' };

    if (!this.canVoidOrDeleteDebt(existing, currentUser)) {
      return { success: false, error: 'You can only delete your own debts.' };
    }

    if (existing.status !== 'PAID') {
      return {
        success: false,
        error: 'Only fully paid debts can be deleted. Use Void to cancel unpaid debts and return stock.',
      };
    }

    const commit = await SyncService.commitOperation({
      operation: 'DELETE_DEBT',
      entityType: 'DEBT',
      entityId: debtId,
      payload: {
        id: debtId,
        mode: 'DELETE',
        restock: false,
        deletedByUserId: currentUser?.id,
        deletedByName: currentUser?.name,
      },
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    const nowIso = new Date().toISOString();
    db.deleteDebt(debtId);

    if (currentUser) {
      db.addAuditLog({
        id: generateUUID(),
        userId: currentUser.id,
        userName: currentUser.name,
        action: 'DELETE_DEBT',
        details: `Deleted fully paid ${existing.type} debt for ${existing.debtorName} (${existing.amount.toLocaleString()}) with no stock return.`,
        entityType: 'DEBT',
        entityId: debtId,
        shopId: existing.shopId,
        timestamp: nowIso,
      });
    }

    return { success: true };
  }
}
