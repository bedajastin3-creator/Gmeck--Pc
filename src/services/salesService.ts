import { db } from '../db/storage';
import { Sale, SaleItem, PaymentMethod, User, SaleEditRequest } from '../types';
import { generateUUID } from '../utils/crypto';
import { generateReceiptNumber, formatDateTime } from '../utils/formatters';
import { NotificationService } from './notificationService';
import { CloudflareApi } from './cloudflareApi';
import { CloudOperation, SyncService } from './syncService';
import {
  canAccessShopAsAdmin,
  canUserSell,
  getShopAdminShopIds,
  hasAdminAccess,
  isPlatformAdmin,
  isShopAdmin,
} from '../utils/permissions';

export interface CartItemInput {
  productId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

/** Returns the accounting date used for reporting (saleDate, or createdAt fallback). */
const getSaleAccountingDate = (sale: Sale): string => {
  const sd = sale.saleDate;
  if (sd && /^\d{4}-\d{2}-\d{2}$/.test(sd)) return sd;
  if (sale.createdAt) {
    return sale.createdAt.slice(0, 10);
  }
  return '';
};

export class SalesService {
  /**
   * Complete a new sale transaction for a specific shop.
   */
  public static async createSale(
    params: {
      shopId: string;
      items: CartItemInput[];
      paymentMethod: PaymentMethod;
      discount?: number;
      amountReceived: number;
      notes?: string;
      assistantName?: string;
      saleDate?: string;
    },
    currentUser: User
  ): Promise<{ success: boolean; sale?: Sale; error?: string }> {
    if (!canUserSell(currentUser)) {
      return {
        success: false,
        error: 'Selling has been disabled for your account by Admin.',
      };
    }

    if (!params.shopId) {
      return { success: false, error: 'Shop identification is required to process sale.' };
    }

    const shop = db.getShops().find(s => s.id === params.shopId);
    if (!shop) {
      return { success: false, error: 'Selected shop does not exist.' };
    }

    if (shop.status !== 'ACTIVE') {
      return { success: false, error: `Shop "${shop.name}" is currently inactive. Sales cannot be recorded.` };
    }

    if (!params.items || params.items.length === 0) {
      return { success: false, error: 'Cart is empty. Please add items to complete sale.' };
    }

    const products = db.getProducts();
    const settings = db.getSettings();

    const requestedByProd = new Map<string, number>();
    for (const itemInput of params.items) {
      if (!itemInput.productId || !Number.isFinite(itemInput.quantity) || itemInput.quantity <= 0) {
        return { success: false, error: 'All sale items must have a quantity greater than 0.' };
      }
      requestedByProd.set(
        itemInput.productId,
        Number(((requestedByProd.get(itemInput.productId) || 0) + Number(itemInput.quantity)).toFixed(4))
      );
    }

    const saleItems: SaleItem[] = [];
    let subtotal = 0;
    let totalCostOfGoods = 0;

    for (const [productId, totalRequested] of requestedByProd.entries()) {
      const product = products.find(p => p.id === productId && p.shopId === params.shopId);
      if (!product) {
        return { success: false, error: `Product not found in ${shop.name} (ID: ${productId})` };
      }
      const rawStock = Number(product.currentStock || 0);
      const avail = Math.max(0, rawStock);
      if (avail < totalRequested - 0.0001) {
        return {
          success: false,
          error:
            rawStock < 0
              ? `${shop.name} has 0 ${product.unit} available for '${product.name}' (DB shows ${rawStock}), you cannot sell ${totalRequested}.`
              : `${shop.name} has ${avail} ${product.unit} of '${product.name}', you cannot sell ${totalRequested}.`,
        };
      }
    }

    for (const itemInput of params.items) {
      const product = products.find(p => p.id === itemInput.productId && p.shopId === params.shopId);
      if (!product) {
        return { success: false, error: `Product not found in ${shop.name} (ID: ${itemInput.productId})` };
      }

      if (product.status !== 'ACTIVE') {
        return { success: false, error: `Product '${product.name}' is inactive and cannot be sold.` };
      }

      const minPurchasePrice = Number(product.purchasePrice || 0);
      if (minPurchasePrice > 0 && Number(itemInput.unitPrice) < minPurchasePrice - 0.0001) {
        return {
          success: false,
          error: `Huwezi kuuza '${product.name}' chini ya bei ya kununulia (${minPurchasePrice}).`,
        };
      }

      const itemTotal = itemInput.quantity * itemInput.unitPrice - (itemInput.discount || 0);
      subtotal += itemTotal;
      totalCostOfGoods += itemInput.quantity * product.purchasePrice;

      const referencePrice =
        product.proposedSellingPrice && product.proposedSellingPrice > 0
          ? product.proposedSellingPrice
          : product.sellingPrice || 0;
      const referenceType: 'PROPOSED' | 'SELLING' =
        product.proposedSellingPrice && product.proposedSellingPrice > 0
          ? 'PROPOSED'
          : 'SELLING';

      saleItems.push({
        id: generateUUID(),
        saleId: '',
        shopId: params.shopId,
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        unitPrice: itemInput.unitPrice,
        purchasePrice: product.purchasePrice,
        quantity: itemInput.quantity,
        discount: itemInput.discount || 0,
        total: Math.max(0, itemTotal),
        referencePrice,
        referenceType,
      });
    }

    const overallDiscount = params.discount || 0;
    const discountedSubtotal = Math.max(0, subtotal - overallDiscount);
    const taxAmount = 0;
    const finalTotal = Number(discountedSubtotal.toFixed(2));

    const safeAmountReceived =
      Number.isFinite(params.amountReceived) && params.amountReceived >= 0
        ? params.amountReceived
        : finalTotal;
    const change = 0;
    const grossProfit = Number((finalTotal - totalCostOfGoods).toFixed(2));

    const now = new Date();
    const localTodayYMD = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // Determine accounting date (saleDate) and audit timestamp (createdAt) separately.
    const canBackdateSale =
      isPlatformAdmin(currentUser) || canAccessShopAsAdmin(currentUser, params.shopId);

    let accountingSaleDate = localTodayYMD;
    if (
      canBackdateSale &&
      params.saleDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(params.saleDate) &&
      params.saleDate <= localTodayYMD
    ) {
      accountingSaleDate = params.saleDate;
    }

    // Audit timestamp — ALWAYS "now". Not the backdated value.
    const nowTimestamp = now.toISOString();

    // Movement timestamps: keep them at "now" for inventory audit purposes.
    const txTimestamp = nowTimestamp;

    const saleId = generateUUID();
    const receiptNumber = generateReceiptNumber();

    saleItems.forEach(item => {
      item.saleId = saleId;
    });

    const trimmedAssistantName = params.assistantName?.trim();

    const newSale: Sale = {
      id: saleId,
      receiptNumber,
      shopId: params.shopId,
      shopName: shop.name,
      sellerId: currentUser.id,
      sellerName: currentUser.name,
      ...(trimmedAssistantName ? { assistantName: trimmedAssistantName } : {}),
      subtotal: Number(subtotal.toFixed(2)),
      discount: Number(overallDiscount.toFixed(2)),
      tax: taxAmount,
      total: finalTotal,
      costOfGoods: Number(totalCostOfGoods.toFixed(2)),
      grossProfit,
      paymentMethod: params.paymentMethod,
      amountReceived: Number(safeAmountReceived.toFixed(2)),
      change,
      status: 'COMPLETED',
      notes: params.notes?.trim(),
      createdAt: nowTimestamp,
      // persist the accounting date so the reporting layer can filter on it
      saleDate: accountingSaleDate,
      items: saleItems,
    };

    const runningStock = new Map<string, number>();
    products.forEach(p => {
      if (p.shopId === params.shopId) {
        runningStock.set(p.id, Number(p.currentStock || 0));
      }
    });

    const newMovements = saleItems.map(item => {
      const prevQty =
        runningStock.get(item.productId) ??
        Number(products.find(p => p.id === item.productId)?.currentStock || 0);
      const nextQty = Number((prevQty - item.quantity).toFixed(4));
      runningStock.set(item.productId, nextQty);
      return {
        id: `sale-mov-${saleId}-${item.id}`,
        shopId: params.shopId,
        shopName: shop.name,
        productId: item.productId,
        productName: item.productName,
        previousQty: prevQty,
        changeQty: -item.quantity,
        newQty: nextQty,
        type: 'SALE' as const,
        reason: `Sale ${receiptNumber} (${currentUser.name}) [${shop.name}]${accountingSaleDate !== localTodayYMD ? ` — backdated to ${accountingSaleDate}` : ''}`,
        costValue: Number((item.quantity * item.purchasePrice).toFixed(2)),
        referenceId: saleId,
        userId: currentUser.id,
        userName: currentUser.name,
        createdAt: txTimestamp,
      };
    });

    const updatedProducts = products.map(prod => {
      if (prod.shopId === params.shopId && runningStock.has(prod.id)) {
        const finalStock = runningStock.get(prod.id)!;
        if (finalStock !== prod.currentStock) {
          return {
            ...prod,
            currentStock: finalStock,
            updatedAt: nowTimestamp,
          };
        }
      }
      return prod;
    });

    const commit = await SyncService.commitOperation({
      operation: 'CREATE_SALE',
      entityType: 'SALE',
      entityId: saleId,
      payload: newSale,
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.saveProducts(updatedProducts);
    db.saveMovements([...newMovements, ...db.getMovements()]);
    db.saveSales([newSale, ...db.getSales()]);

    db.addAuditLog({
      id: generateUUID(),
      userId: currentUser.id,
      userName: currentUser.name,
      action: 'CREATE_SALE',
      details: `Completed sale ${receiptNumber} in [${shop.name}] for ${settings.currencySymbol}${finalTotal.toFixed(2)} (${params.paymentMethod})${accountingSaleDate !== localTodayYMD ? ` [backdated to ${accountingSaleDate}]` : ''}`,
      entityType: 'SALE',
      entityId: saleId,
      timestamp: new Date().toISOString(),
    });

    saleItems.forEach(item => {
      const prod = products.find(p => p.id === item.productId);
      if (prod && prod.purchasePrice > 0 && item.unitPrice < prod.purchasePrice) {
        NotificationService.notifyBelowCostSale(
          prod,
          item.unitPrice,
          currentUser,
          shop.name,
          receiptNumber
        );
      }
    });

    return { success: true, sale: newSale };
  }

  /**
   * Void/Cancel a sale transaction.
   */
  public static async voidSale(
    saleId: string,
    voidReason: string,
    currentUser: User
  ): Promise<{ success: boolean; error?: string }> {
    const canVoid =
      isPlatformAdmin(currentUser) ||
      hasAdminAccess(currentUser) ||
      Boolean(currentUser.permissions?.canDeleteSales);
    if (!canVoid) {
      return { success: false, error: 'Permission Denied: Only Admin can void a sale.' };
    }

    if (!voidReason?.trim()) {
      return { success: false, error: 'A cancellation reason is required to void a sale.' };
    }

    const sales = db.getSales();
    const targetSale = sales.find(s => s.id === saleId);
    if (!targetSale) {
      return { success: false, error: 'Sale record not found.' };
    }

    if (!isPlatformAdmin(currentUser)) {
      const managedIds = getShopAdminShopIds(currentUser);
      const allowedIds = managedIds.length > 0 ? managedIds : currentUser.assignedShopIds || [];
      if (!allowedIds.includes(targetSale.shopId)) {
        return { success: false, error: 'Permission Denied: You can only void sales inside your managed shops.' };
      }
    }

    if (targetSale.status === 'VOIDED') {
      return { success: false, error: 'Sale has already been voided.' };
    }

    const voidedAt = new Date().toISOString();
    const nextProducts = [...db.getProducts()];
    const returnMovements = [];

    for (let idx = 0; idx < targetSale.items.length; idx++) {
      const item = targetSale.items[idx];
      const prodIndex = nextProducts.findIndex(
        p => p.id === item.productId && p.shopId === targetSale.shopId
      );
      if (prodIndex !== -1) {
        const prod = nextProducts[prodIndex];
        const prevQty = Number(prod.currentStock || 0);
        const newQty = Number((prevQty + item.quantity).toFixed(4));

        nextProducts[prodIndex] = { ...prod, currentStock: newQty, updatedAt: voidedAt };

        returnMovements.push({
          id: `void-mov-${saleId}-${item.productId}-${idx}`,
          shopId: targetSale.shopId,
          shopName: targetSale.shopName,
          productId: prod.id,
          productName: prod.name,
          previousQty: prevQty,
          changeQty: item.quantity,
          newQty,
          type: 'VOID_RETURN' as const,
          reason: `Restocked from voided sale ${targetSale.receiptNumber}: ${voidReason.trim()}`,
          costValue: Number((item.quantity * (item.purchasePrice || prod.purchasePrice || 0)).toFixed(2)),
          referenceId: saleId,
          userId: currentUser.id,
          userName: currentUser.name,
          createdAt: voidedAt,
        });
      }
    }

    const commit = await SyncService.commitOperation({
      operation: 'VOID_SALE',
      entityType: 'SALE',
      entityId: saleId,
      payload: {
        saleId,
        voidReason,
        voidedBy: currentUser.name,
        voidedByUserId: currentUser.id,
        voidedAt,
      },
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.saveProducts(nextProducts);
    db.saveMovements([...returnMovements, ...db.getMovements()]);

    const updatedSales = sales.map(s =>
      s.id === saleId
        ? {
            ...s,
            status: 'VOIDED' as const,
            voidReason: voidReason.trim(),
            voidedAt: new Date().toISOString(),
            voidedBy: currentUser.name,
          }
        : s
    );
    db.saveSales(updatedSales);

    db.addAuditLog({
      id: generateUUID(),
      userId: currentUser.id,
      userName: currentUser.name,
      action: 'VOID_SALE',
      details: `Voided sale ${targetSale.receiptNumber} (${voidReason.trim()}) in [${targetSale.shopName || 'Shop'}]. Restored inventory.`,
      entityType: 'SALE',
      entityId: saleId,
      timestamp: new Date().toISOString(),
    });

    return { success: true };
  }

  /**
   * Seller or Admin requests a sale edit — now supports a NEW sale date.
   */
  public static async requestSaleEdit(
    saleId: string,
    newItems: CartItemInput[],
    reason: string,
    currentUser: User,
    newSaleDate?: string
  ): Promise<{ success: boolean; error?: string; requiresApproval?: boolean }> {
    const sales = db.getSales();
    const sale = sales.find(s => s.id === saleId);

    if (!sale) return { success: false, error: 'Sale not found.' };
    if (sale.status === 'VOIDED') return { success: false, error: 'Cannot edit a voided sale.' };

    // 🚨 FIX: If items are missing from the UI but we have a date change, fall back to the original items.
    // This prevents "Please provide at least one item" when only editing the date.
    let effectiveItems = newItems;
    if (!effectiveItems || effectiveItems.length === 0) {
      if (newSaleDate) {
        effectiveItems = sale.items.map(item => ({
          productId: item.productId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discount: item.discount || 0,
        }));
      } else {
        return { success: false, error: 'Please provide at least one item.' };
      }
    }

    // Validate newSaleDate
    const currentSaleDate = getSaleAccountingDate(sale);
    let effectiveSaleDate = currentSaleDate;
    if (newSaleDate !== undefined && newSaleDate !== null && newSaleDate !== '') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(newSaleDate)) {
        return { success: false, error: 'Invalid sale date format. Expected YYYY-MM-DD.' };
      }
      const now = new Date();
      const todayYMD = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      if (newSaleDate > todayYMD) {
        return { success: false, error: 'Sale date cannot be in the future.' };
      }
      effectiveSaleDate = newSaleDate;
    }
    const dateChanged = effectiveSaleDate !== currentSaleDate;

    const products = db.getProducts();
    const oldQtyByProd = new Map<string, number>();
    const newQtyByProd = new Map<string, number>();
    for (const oi of sale.items || []) {
      oldQtyByProd.set(
        oi.productId,
        Number(((oldQtyByProd.get(oi.productId) || 0) + Number(oi.quantity || 0)).toFixed(4))
      );
    }
    for (const ni of effectiveItems) {
      if (!Number.isFinite(ni.quantity) || ni.quantity <= 0) {
        return { success: false, error: 'All edited sale items must have quantity greater than 0.' };
      }
      newQtyByProd.set(
        ni.productId,
        Number(((newQtyByProd.get(ni.productId) || 0) + Number(ni.quantity)).toFixed(4))
      );
    }

    const saleShopName = sale.shopName || db.getShops().find(s => s.id === sale.shopId)?.name || 'Shop';
    for (const [productId, newQty] of newQtyByProd.entries()) {
      const product = products.find(p => p.id === productId);
      if (!product) return { success: false, error: `Product not found: ${productId}` };
      const oldQty = oldQtyByProd.get(productId) || 0;
      const additionalNeeded = Number((newQty - oldQty).toFixed(4));
      if (additionalNeeded > 0.0001) {
        const rawStock = Number(product.currentStock || 0);
        const avail = Math.max(0, rawStock);
        if (avail < additionalNeeded - 0.0001) {
          return {
            success: false,
            error: `${saleShopName} has ${avail} ${product.unit} of '${product.name}'${rawStock < 0 ? ` (DB shows ${rawStock})` : ''}, you cannot add ${additionalNeeded} more to this sale.`,
          };
        }
      }
    }

    let newSubtotal = 0;
    let newCostOfGoods = 0;

    const newSaleItems: SaleItem[] = effectiveItems.map(itemInput => {
      const product = products.find(p => p.id === itemInput.productId)!;
      const itemTotal = itemInput.quantity * itemInput.unitPrice - (itemInput.discount || 0);
      newSubtotal += itemTotal;
      newCostOfGoods += itemInput.quantity * product.purchasePrice;

      const referencePrice =
        product.proposedSellingPrice && product.proposedSellingPrice > 0
          ? product.proposedSellingPrice
          : product.sellingPrice || 0;
      const referenceType: 'PROPOSED' | 'SELLING' =
        product.proposedSellingPrice && product.proposedSellingPrice > 0 ? 'PROPOSED' : 'SELLING';

      return {
        id: generateUUID(),
        saleId: sale.id,
        shopId: sale.shopId,
        productId: product.id,
        productName: product.name,
        sku: product.sku,
        unitPrice: itemInput.unitPrice,
        purchasePrice: product.purchasePrice,
        quantity: itemInput.quantity,
        discount: itemInput.discount || 0,
        total: Math.max(0, itemTotal),
        referencePrice,
        referenceType,
      };
    });

    const newTotal = Number((newSubtotal - sale.discount).toFixed(2));
    const newGrossProfit = Number((newTotal - newCostOfGoods).toFixed(2));

    const canApplyDirectly =
      isPlatformAdmin(currentUser) ||
      (isShopAdmin(currentUser) &&
        (getShopAdminShopIds(currentUser).includes(sale.shopId) ||
          Boolean(
            currentUser.permissions?.canManageShops &&
              (currentUser.assignedShopIds || []).includes(sale.shopId)
          ))) ||
      Boolean(currentUser.permissions?.canEditSales);

    if (canApplyDirectly) {
      return await this.applySaleEdit(
        sale,
        {
          items: newSaleItems,
          subtotal: Number(newSubtotal.toFixed(2)),
          total: newTotal,
          costOfGoods: Number(newCostOfGoods.toFixed(2)),
          grossProfit: newGrossProfit,
          amountReceived: newTotal,
          change: 0,
          saleDate: effectiveSaleDate,
        },
        currentUser,
        reason
      );
    }

    const editRequest: SaleEditRequest = {
      id: generateUUID(),
      saleId: sale.id,
      requestedByUserId: currentUser.id,
      requestedByName: currentUser.name,
      originalValues: {
        items: sale.items,
        total: sale.total,
        subtotal: sale.subtotal,
        grossProfit: sale.grossProfit,
        costOfGoods: sale.costOfGoods,
        amountReceived: sale.amountReceived,
        change: sale.change,
      },
      newValues: {
        items: newSaleItems,
        total: newTotal,
        subtotal: Number(newSubtotal.toFixed(2)),
        grossProfit: newGrossProfit,
        costOfGoods: Number(newCostOfGoods.toFixed(2)),
        amountReceived: newTotal,
        change: 0,
      },
      reason,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      originalSaleDate: currentSaleDate,
      newSaleDate: effectiveSaleDate,
    };

    const commit = await SyncService.commitOperation({
      operation: 'CREATE_SALE_EDIT_REQUEST',
      entityType: 'SALE_EDIT_REQUEST',
      entityId: editRequest.id,
      payload: editRequest,
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    const editRequests = db.getSaleEditRequests?.() || [];
    db.saveSaleEditRequests?.([editRequest, ...editRequests]);

    const admins = db.getUsers().filter(u => u.role === 'ADMIN');
    for (const admin of admins) {
      NotificationService.notifySaleEditRequested(editRequest, admin.id);
    }

    return { success: true, requiresApproval: true };
  }

  private static buildSaleEditMutation(
    sale: Sale,
    newValues: {
      items: SaleItem[];
      subtotal: number;
      total: number;
      costOfGoods: number;
      grossProfit: number;
      amountReceived: number;
      change: number;
      saleDate?: string;
    },
    currentUser: User,
    reason?: string
  ) {
    const products = db.getProducts();
    const sales = db.getSales();
    const nowIso = new Date().toISOString();

    const oldQtyByProd = new Map<string, number>();
    const newQtyByProd = new Map<string, number>();
    const costByProd = new Map<string, number>();

    for (const oldItem of sale.items) {
      oldQtyByProd.set(oldItem.productId, (oldQtyByProd.get(oldItem.productId) || 0) + oldItem.quantity);
      costByProd.set(oldItem.productId, Number(oldItem.purchasePrice || 0));
    }
    for (const newItem of newValues.items) {
      newQtyByProd.set(newItem.productId, (newQtyByProd.get(newItem.productId) || 0) + newItem.quantity);
      costByProd.set(newItem.productId, Number(newItem.purchasePrice || costByProd.get(newItem.productId) || 0));
    }

    const updatedProducts = [...products];
    const editMovements: import('../types').InventoryMovement[] = [];
    const touchedIds = new Set<string>([...oldQtyByProd.keys(), ...newQtyByProd.keys()]);

    for (const productId of touchedIds) {
      const oldQty = oldQtyByProd.get(productId) || 0;
      const newQty = newQtyByProd.get(productId) || 0;
      const netStockDelta = Number((oldQty - newQty).toFixed(4));
      if (Math.abs(netStockDelta) <= 0.0001) continue;

      const prodIndex = updatedProducts.findIndex(p => p.id === productId);
      if (prodIndex !== -1) {
        const prod = updatedProducts[prodIndex];
        const prevQty = Number(prod.currentStock || 0);
        const nextQty = Number(Math.max(0, prevQty + netStockDelta).toFixed(4));
        updatedProducts[prodIndex] = { ...prod, currentStock: nextQty, updatedAt: nowIso };
        const unitCost = costByProd.get(productId) ?? Number(prod.purchasePrice || 0);
        editMovements.push({
          id: `saleedit-${sale.id}-${nowIso}-${productId}`,
          shopId: sale.shopId,
          shopName: sale.shopName,
          productId: prod.id,
          productName: prod.name,
          previousQty: prevQty,
          changeQty: netStockDelta,
          newQty: nextQty,
          type: 'CORRECTION',
          reason: `Sale Edit ${sale.receiptNumber}${reason ? `: ${reason}` : ''}`,
          costValue: Number((Math.abs(netStockDelta) * unitCost).toFixed(2)),
          referenceId: sale.id,
          userId: currentUser.id,
          userName: currentUser.name,
          createdAt: nowIso,
        });
      }
    }

    const updatedSales = [...sales];
    const saleIndex = updatedSales.findIndex(s => s.id === sale.id);
    let updatedSale: (Sale & { editedByUserId?: string; editedByName?: string }) | null = null;
    
    if (saleIndex !== -1) {
      const editNote = `\n[Edited by ${currentUser.name} at ${nowIso}${reason ? ` - Reason: ${reason}` : ''}${
        newValues.saleDate && newValues.saleDate !== getSaleAccountingDate(sale)
          ? ` - Date: ${getSaleAccountingDate(sale)} → ${newValues.saleDate}`
          : ''
      }]`;
      updatedSale = {
        ...sale,
        items: newValues.items,
        subtotal: newValues.subtotal,
        total: newValues.total,
        costOfGoods: newValues.costOfGoods,
        grossProfit: newValues.grossProfit,
        amountReceived: newValues.amountReceived,
        change: newValues.change,
        notes: (sale.notes || '') + editNote,
        saleDate: newValues.saleDate ?? getSaleAccountingDate(sale),
        editedByUserId: currentUser.id,
        editedByName: currentUser.name,
      };
      updatedSales[saleIndex] = updatedSale;
    }

    return { updatedProducts, updatedSales, updatedSale, editMovements };
  }

  private static async applySaleEdit(
    sale: Sale,
    newValues: {
      items: SaleItem[];
      subtotal: number;
      total: number;
      costOfGoods: number;
      grossProfit: number;
      amountReceived: number;
      change: number;
      saleDate?: string;
    },
    currentUser: User,
    reason?: string
  ): Promise<{ success: boolean; error?: string }> {
    const { updatedProducts, updatedSales, updatedSale, editMovements } = this.buildSaleEditMutation(
      sale,
      newValues,
      currentUser,
      reason
    );

    if (updatedSale) {
      const commit = await SyncService.commitOperation({
        operation: 'UPDATE_SALE',
        entityType: 'SALE',
        entityId: sale.id,
        payload: updatedSale,
      });
      if (!commit.success) {
        return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
      }

      db.saveProducts(updatedProducts);
      if (editMovements.length > 0) {
        db.saveMovements([...editMovements, ...db.getMovements()]);
      }
      db.saveSales(updatedSales);

      db.addAuditLog({
        id: generateUUID(),
        userId: currentUser.id,
        userName: currentUser.name,
        action: 'EDIT_SALE',
        details: `Edited sale ${sale.receiptNumber}${reason ? ` - Reason: ${reason}` : ''}${
          newValues.saleDate && newValues.saleDate !== getSaleAccountingDate(sale)
            ? ` - Date: ${getSaleAccountingDate(sale)} → ${newValues.saleDate}`
            : ''
        }`,
        entityType: 'SALE',
        entityId: sale.id,
        timestamp: new Date().toISOString(),
      });
    }

    return { success: true };
  }

  /**
   * Approve or reject a sale edit request (admin only)
   */
  public static async reviewSaleEdit(
    requestId: string,
    action: 'APPROVE' | 'REJECT',
    currentUser: User,
    reviewNote?: string
  ): Promise<{ success: boolean; error?: string }> {
    const requests = db.getSaleEditRequests?.() || [];
    const request = requests.find(r => r.id === requestId);

    if (!request) return { success: false, error: 'Edit request not found.' };

    const saleForReq = db.getSales().find(s => s.id === request.saleId);
    const canReviewAsShopAdmin =
      isShopAdmin(currentUser) &&
      Boolean(saleForReq?.shopId) &&
      getShopAdminShopIds(currentUser).includes(saleForReq!.shopId);

    if (!isPlatformAdmin(currentUser) && !canReviewAsShopAdmin) {
      return { success: false, error: 'Only Platform Admin or designated Shop Admin can review sale edits.' };
    }

    if (request.status !== 'PENDING') {
      return { success: false, error: 'Request already reviewed.' };
    }

    const updatedRequests = requests.map(r =>
      r.id === requestId
        ? {
            ...r,
            status: action === 'APPROVE' ? ('APPROVED' as const) : ('REJECTED' as const),
            reviewedByUserId: currentUser.id,
            reviewedByName: currentUser.name,
            reviewNote,
            reviewedAt: new Date().toISOString(),
          }
        : r
    );
    const updatedRequest = updatedRequests.find(r => r.id === requestId);

    const ops: CloudOperation[] = [
      {
        operation: 'REVIEW_SALE_EDIT_REQUEST',
        entityType: 'SALE_EDIT_REQUEST',
        entityId: requestId,
        payload: { ...updatedRequest, id: requestId },
      },
    ];

    let saleEditMutation: ReturnType<typeof SalesService.buildSaleEditMutation> | null = null;
    if (action === 'APPROVE') {
      const sale = db.getSales().find(s => s.id === request.saleId);
      if (!sale) return { success: false, error: 'Sale not found.' };

      const requestNewSaleDate = request.newSaleDate;
      saleEditMutation = this.buildSaleEditMutation(
        sale,
        {
          ...request.newValues,
          saleDate: requestNewSaleDate,
        },
        currentUser,
        request.reason
      );
      if (saleEditMutation.updatedSale) {
        ops.push({
          operation: 'UPDATE_SALE',
          entityType: 'SALE',
          entityId: sale.id,
          payload: saleEditMutation.updatedSale,
        });
      }
    }

    const commit = await SyncService.commitOperations(ops);
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.saveSaleEditRequests?.(updatedRequests);
    if (saleEditMutation && saleEditMutation.updatedSale) {
      db.saveProducts(saleEditMutation.updatedProducts);
      if (saleEditMutation.editMovements.length > 0) {
        db.saveMovements([...saleEditMutation.editMovements, ...db.getMovements()]);
      }
      db.saveSales(saleEditMutation.updatedSales);
      db.addAuditLog({
        id: generateUUID(),
        userId: currentUser.id,
        userName: currentUser.name,
        action: 'EDIT_SALE',
        details: `Edited sale ${saleForReq?.receiptNumber || request.saleId}${request.reason ? ` - Reason: ${request.reason}` : ''}`,
        entityType: 'SALE',
        entityId: request.saleId,
        timestamp: new Date().toISOString(),
      });
    }

    NotificationService.notifySaleEditReviewed(request, action, currentUser.name, reviewNote);

    return { success: true };
  }

  /**
   * Get sale edit requests
   */
  public static getSaleEditRequests(currentUser: User): SaleEditRequest[] {
    const requests = db.getSaleEditRequests?.() || [];
    if (!Array.isArray(requests)) {
      console.warn('getSaleEditRequests: not an array');
      return [];
    }

    if (isPlatformAdmin(currentUser)) return requests;

    if (isShopAdmin(currentUser) || currentUser.permissions?.canEditSales) {
      const managedIds = getShopAdminShopIds(currentUser);
      const allowedShopIds = managedIds.length > 0 ? managedIds : currentUser.assignedShopIds || [];
      const salesById = new Map(db.getSales().map(s => [s.id, s]));

      return requests.filter(r => {
        if (r.requestedByUserId === currentUser.id) return true;
        const sale = salesById.get(r.saleId);
        const shopId =
          sale?.shopId ||
          r.originalValues?.items?.[0]?.shopId ||
          r.newValues?.items?.[0]?.shopId;
        return Boolean(shopId && allowedShopIds.includes(shopId));
      });
    }

    return requests.filter(r => r.requestedByUserId === currentUser.id);
  }

  /**
   * Query sales.
   */
  public static getSales(
    options: {
      shopId?: string;
      sellerId?: string;
      search?: string;
      paymentMethod?: PaymentMethod | 'ALL';
      status?: 'ALL' | 'COMPLETED' | 'VOIDED';
      startDate?: string;
      endDate?: string;
    },
    currentUser: User
  ): Sale[] {
    let sales = db.getSales();

    if (!Array.isArray(sales)) {
      console.warn('getSales: db.getSales() returned non-array');
      return [];
    }

    const platformAdmin = isPlatformAdmin(currentUser);
    const shopAdmin = isShopAdmin(currentUser);
    const canManageTeamSales =
      platformAdmin ||
      shopAdmin ||
      Boolean(currentUser.permissions?.canEditSales) ||
      Boolean(currentUser.permissions?.canDeleteSales);

    if (!canManageTeamSales) {
      sales = sales.filter(s => s.sellerId === currentUser.id);
    } else {
      if (!platformAdmin) {
        const managedIds = getShopAdminShopIds(currentUser);
        const allowedShopIds = managedIds.length > 0 ? managedIds : currentUser.assignedShopIds || [];
        sales = sales.filter(s => allowedShopIds.includes(s.shopId));
      }
      if (options.sellerId && options.sellerId !== 'ALL') {
        sales = sales.filter(s => s.sellerId === options.sellerId);
      }
    }

    if (options.shopId && options.shopId !== 'ALL') {
      sales = sales.filter(s => s.shopId === options.shopId);
    }

    if (options.status && options.status !== 'ALL') {
      sales = sales.filter(s => s.status === options.status);
    }

    if (options.paymentMethod && options.paymentMethod !== 'ALL') {
      sales = sales.filter(s => s.paymentMethod === options.paymentMethod);
    }

    if (options.search && options.search.trim()) {
      const q = options.search.toLowerCase().trim();
      sales = sales.filter(s => {
        const acctDate = getSaleAccountingDate(s).toLowerCase();
        const dateStr = formatDateTime(s.createdAt).toLowerCase();
        const isoDate = (s.createdAt || '').slice(0, 10).toLowerCase();
        return (
          s.receiptNumber.toLowerCase().includes(q) ||
          s.sellerName.toLowerCase().includes(q) ||
          (s.shopName && s.shopName.toLowerCase().includes(q)) ||
          (s.paymentMethod && s.paymentMethod.toLowerCase().includes(q)) ||
          (s.status && s.status.toLowerCase().includes(q)) ||
          String(s.total).includes(q) ||
          dateStr.includes(q) ||
          isoDate.includes(q) ||
          acctDate.includes(q) ||
          s.items.some(
            i =>
              i.productName.toLowerCase().includes(q) ||
              (i.sku && i.sku.toLowerCase().includes(q))
          )
        );
      });
    }

    if (options.startDate) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(options.startDate.trim());
      const startYMD = m ? options.startDate.trim() : null;
      if (startYMD) {
        sales = sales.filter(s => getSaleAccountingDate(s) >= startYMD);
      } else {
        const startMs = new Date(options.startDate).getTime();
        if (!Number.isNaN(startMs)) {
          sales = sales.filter(s => new Date(s.createdAt).getTime() >= startMs);
        }
      }
    }

    if (options.endDate) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(options.endDate.trim());
      const endYMD = m ? options.endDate.trim() : null;
      if (endYMD) {
        sales = sales.filter(s => getSaleAccountingDate(s) <= endYMD);
      } else {
        const endMs = new Date(options.endDate).getTime() + 86400000;
        if (!Number.isNaN(endMs)) {
          sales = sales.filter(s => new Date(s.createdAt).getTime() <= endMs);
        }
      }
    }

    return sales;
  }

  public static getSaleByReceipt(receiptNumber: string, currentUser: User): Sale | undefined {
    const sale = db.getSales().find(s => s.receiptNumber.toLowerCase() === receiptNumber.toLowerCase());
    if (!sale) return undefined;

    if (currentUser.role === 'SELLER' && sale.sellerId !== currentUser.id) {
      return undefined;
    }
    return sale;
  }
}
