import { db } from '../db/storage';
import {
  DebtPayment,
  DebtRecord,
  DebtStatus,
  DebtSummary,
  DebtType,
  PaymentStatus,
  Purchase,
  User,
} from '../types';
import { generateUUID } from '../utils/crypto';
import { CloudflareApi } from './cloudflareApi';
import { CloudOperation, SyncService } from './syncService';

export const PURCHASE_DEBT_ID_PREFIX = 'debt-pur-';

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

export class DebtService {
  /**
   * Helper to normalize a date string (YYYY-MM-DD) to compare with today
   */
  private static getTodayStr(): string {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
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
    const remaining = debt.remainingAmount !== undefined ? debt.remainingAmount : Math.max(0, debt.amount - paidAmt);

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
   * Admin sees all, Seller sees only their own
   */
  public static getAllDebts(currentUser?: User): DebtRecord[] {
    let rawDebts = db.getDebts();

    // Filter: Admin sees all, Sellers see only their own
    if (currentUser && currentUser.role === 'SELLER') {
      rawDebts = rawDebts.filter(d => d.createdByUserId === currentUser.id);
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

      const remaining = d.remainingAmount !== undefined ? d.remainingAmount : d.status === 'PAID' ? 0 : d.amount;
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
        description: d.productDescription || (linkedPur ? this.buildPurchaseDebtDescription(linkedPur) : 'Supplier Credit'),
        totalAmount: total,
        paidAmount: paid,
        remainingAmount: remaining,
        status: d.status,
        debt: d,
        purchase: linkedPur,
      });
    }

    // Include legacy UNPAID / PARTIAL purchases that do not yet have a linked debt record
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
   * Create a new independent debt record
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
    },
    user: User
  ): Promise<{ success: boolean; debt?: DebtRecord; error?: string }> {
    const id = `debt-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const now = new Date().toISOString();
    const totalAmt = Math.max(0, Number(input.amount));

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

    const record: DebtRecord = {
      id,
      type: input.type,
      debtorName: input.debtorName.trim(),
      productDescription: (input.productDescription || '').trim(),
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

    db.addDebt(record);

    return { success: true, debt: record };
  }

  /**
   * Record a partial or full payment on a debt with ownership check.
   * When a supplier credit purchase debt (THEY_DEMAND) is paid in full (or partially),
   * automatically updates the linked Purchase paymentStatus to PAID (or PARTIAL).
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
    settledPurchase?: Purchase;
    updatedPurchase?: Purchase;
    error?: string;
  }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) {
      return { success: false, error: 'Rekodi ya deni haijapatikana / Debt not found' };
    }

    // Ownership check: Seller can only pay their own debts
    if (user.role === 'SELLER' && existing.createdByUserId !== user.id) {
      return { success: false, error: 'Unaweza kusimamia madeni yako tu / You can only manage your own debts.' };
    }

    if (paymentAmount <= 0) {
      return { success: false, error: 'Kiasi cha malipo kinapaswa kuwa zaidi ya 0 / Payment amount must be > 0' };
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
    const paymentDate = options?.paymentDate || new Date().toISOString().slice(0, 10);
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

    db.updateDebt(debtId, patch);

    let updatedPurchaseObj: Purchase | undefined;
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
        action: nextPurchaseStatus === 'PAID' ? 'SUPPLIER_DEBT_SETTLED' : 'SUPPLIER_DEBT_PARTIAL',
        details: `Supplier debt payment (${paymentAmount.toLocaleString()}) updated PO ${linkedPurchase.purchaseNumber} (${linkedPurchase.supplierName}) to ${nextPurchaseStatus}`,
        entityType: 'PURCHASE',
        entityId: linkedPurchase.id,
        shopId: linkedPurchase.shopId,
        timestamp: now,
      });
    }

    return {
      success: true,
      debt: updated,
      settledPurchase: nextPurchaseStatus === 'PAID' ? updatedPurchaseObj : undefined,
      updatedPurchase: updatedPurchaseObj,
    };
  }

  /**
   * Pay one or multiple supplier debts / credit purchases from the Supplier List.
   * Automatically distributes lump-sum payments FIFO across open payables (or targets a specific item),
   * syncs Debt Management (Wanatudai), and flips settled Purchases to PAID (Paid in Full).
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
      return { success: false, error: 'Selected supplier invoice/debt was not found or is already paid.' };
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
        const nextPurchases = db
          .getPurchases()
          .map(p => purchaseUpdates.get(p.id) || p);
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
  ): Promise<{ success: boolean; error?: string }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) return { success: false, error: 'Debt not found.' };

    if (user.role === 'SELLER' && existing.createdByUserId !== user.id) {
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

    return { success: res.success, error: res.error };
  }

  /**
   * Update an existing debt record with ownership check.
   * Keeps linked purchase payment status in sync if settled via edit.
   */
  public static async updateDebt(
    debtId: string,
    patch: Partial<DebtRecord>,
    currentUser?: User
  ): Promise<{ success: boolean; error?: string }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) return { success: false, error: 'Debt not found.' };

    if (currentUser && currentUser.role === 'SELLER' && existing.createdByUserId !== currentUser.id) {
      return { success: false, error: 'You can only manage your own debts.' };
    }

    const nextPatch: Partial<DebtRecord> = { ...patch };
    if (nextPatch.amount !== undefined) {
      const paid = nextPatch.paidAmount !== undefined ? nextPatch.paidAmount : existing.paidAmount || 0;
      nextPatch.remainingAmount = Math.max(0, Number((nextPatch.amount - paid).toFixed(2)));
      if (nextPatch.remainingAmount <= 0) {
        nextPatch.status = 'PAID';
      }
    }

    const now = new Date().toISOString();
    nextPatch.updatedAt = now;
    const updated = { ...existing, ...nextPatch };
    const operations: CloudOperation[] = [
      {
        operation: 'UPDATE_DEBT',
        entityType: 'DEBT',
        entityId: debtId,
        payload: updated,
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

    db.updateDebt(debtId, nextPatch);
    if (linkedPurchase && nextPurStatus) {
      const nextPurchases = db.getPurchases().map(p =>
        p.id === linkedPurchase.id ? { ...p, paymentStatus: nextPurStatus!, updatedAt: now } : p
      );
      db.savePurchases(nextPurchases);
    }

    return { success: true };
  }

  /**
   * Delete or archive a debt record with ownership check
   * Admin can delete any, Seller can only delete their own
   */
  public static async deleteDebt(
    debtId: string,
    currentUser?: User
  ): Promise<{ success: boolean; error?: string }> {
    const rawDebts = db.getDebts();
    const existing = rawDebts.find(d => d.id === debtId);
    if (!existing) return { success: false, error: 'Debt not found.' };

    if (currentUser && currentUser.role === 'SELLER' && existing.createdByUserId !== currentUser.id) {
      return { success: false, error: 'You can only delete your own debts.' };
    }

    const commit = await SyncService.commitOperation({
      operation: 'DELETE_DEBT',
      entityType: 'DEBT',
      entityId: debtId,
      payload: { id: debtId },
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.deleteDebt(debtId);

    return { success: true };
  }
}
