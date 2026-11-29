import { db } from '../db/storage';
import {
  Product,
  ProductAuditChange,
  ProductAuditLog,
  ProductImage,
  ProductStatus,
  User,
} from '../types';
import { generateUUID } from '../utils/crypto';
import { formatCurrency } from '../utils/formatters';
import { normalizeProductImages } from '../utils/imageUtils';
import { CloudflareApi } from './cloudflareApi';
import { CloudOperation, SyncService } from './syncService';
import { getAdminManagedShops, hasAdminAccess, isPlatformAdmin } from '../utils/permissions';

// Helper to convert base64 to Blob
function base64ToBlob(dataUrl: string, mimeType: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      const base64 = dataUrl.split(',')[1];
      const binary = atob(base64);
      const array = new Uint8Array(binary.length);
      
      for (let i = 0; i < binary.length; i++) {
        array[i] = binary.charCodeAt(i);
      }
      
      resolve(new Blob([array], { type: mimeType }));
    } catch (error) {
      reject(error);
    }
  });
}

export class ProductService {
  public static getProducts(options?: {
    shopId?: string;
    categoryId?: string;
    search?: string;
    status?: ProductStatus | 'ALL';
    lowStockOnly?: boolean;
  }): Product[] {
    let products = db.getProducts();

    if (options?.shopId && options.shopId !== 'ALL') {
      products = products.filter(p => p.shopId === options.shopId);
    }

    if (options?.status && options.status !== 'ALL') {
      products = products.filter(p => p.status === options.status);
    }

    if (options?.categoryId && options.categoryId !== 'ALL') {
      products = products.filter(p => p.categoryId === options.categoryId);
    }

    if (options?.search) {
      const q = options.search.toLowerCase().trim();
      products = products.filter(
        p =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q)
      );
    }

    if (options?.lowStockOnly) {
      products = products.filter(p => p.currentStock <= p.minStock);
    }

    return products;
  }

  public static getProductById(id: string): Product | undefined {
    return db.getProducts().find(p => p.id === id);
  }

  public static getProductByBarcode(barcode: string, shopId?: string): Product | undefined {
    return db.getProducts().find(p => {
      const match = p.barcode === barcode && p.status === 'ACTIVE';
      if (!match) return false;
      if (shopId && shopId !== 'ALL') return p.shopId === shopId;
      return true;
    });
  }

  /**
   * Upload product images to R2 and return updated images with URLs
   */
  private static async uploadImagesToR2(
    images: ProductImage[],
    productId: string
  ): Promise<ProductImage[]> {
    const uploadedImages: ProductImage[] = [];

    for (let i = 0; i < images.length; i++) {
      const img = images[i];

      // Skip if already synced with R2 URL
      if (img.syncStatus === 'SYNCED' && (img.dataUrl.includes('m.gmeck.sonkosound.store') || img.dataUrl.includes('m.diocres.jobsreport.online'))) {
        uploadedImages.push(img);
        continue;
      }

      try {
        // Check if online
        const online = await CloudflareApi.checkConnection();
        if (!online) {
          uploadedImages.push(img); // Keep local if offline
          continue;
        }

        // Convert base64 to Blob
        const blob = await base64ToBlob(img.dataUrl, img.mimeType);

        // Upload to R2
        const result = await CloudflareApi.uploadImage(blob, 'product', productId, i);

        if (result.success && result.url) {
          uploadedImages.push({
            ...img,
            dataUrl: result.url,
            thumbnailUrl: result.url,
            syncStatus: 'SYNCED',
          });
        } else {
          uploadedImages.push(img); // Keep local if upload fails
        }
      } catch (error) {
        console.log(`Image ${i} upload failed, keeping local:`, error);
        uploadedImages.push(img); // Keep local on error
      }
    }

    return uploadedImages;
  }

  /**
   * Seller or Admin can create a new product.
   * Associated with the target shop.
   */
  public static async createProduct(
    data: {
      shopId: string;
      storeId?: string;
      secondLocation?: {
        type: 'SHOP_FLOOR' | 'STORE';
        shopId: string;
        storeId?: string;
      };
      name: string;
      variation?: string;
      sku?: string;
      barcode?: string;
      categoryId: string;
      sellingPrice: number;
      purchasePrice?: number;
      currentStock: number;
      minStock?: number;
      unit?: string;
      status?: ProductStatus;
      images?: ProductImage[];
      imageUrl?: string;
    },
    currentUser: User
  ): Promise<{ success: boolean; product?: Product; error?: string }> {
    // Sellers can create products for their assigned/managed shops
    if (!isPlatformAdmin(currentUser)) {
      const managedIds = getAdminManagedShops(currentUser, db.getShops()).map(s => s.id);
      const assigned = currentUser.assignedShopIds || [];
      const allowedIds = Array.from(new Set([...managedIds, ...assigned]));
      if (allowedIds.length > 0 && !allowedIds.includes(data.shopId)) {
        return { success: false, error: 'Permission Denied: You are not assigned to this shop.' };
      }
    }

    if (!data.name?.trim()) {
      return { success: false, error: 'Product name is required.' };
    }

    if (!data.shopId) {
      return { success: false, error: 'Shop assignment is required for the product.' };
    }

    const shop = db.getShops().find(s => s.id === data.shopId);
    if (!shop) {
      return { success: false, error: 'Selected shop does not exist.' };
    }

    if (!CloudflareApi.isOnline()) {
      return { success: false, error: CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    if (data.sellingPrice === undefined || data.sellingPrice < 0) {
      return { success: false, error: 'Valid selling price is required.' };
    }

    if (data.currentStock !== undefined && (!Number.isFinite(Number(data.currentStock)) || Number(data.currentStock) < 0)) {
      return { success: false, error: 'Stock cannot be negative. Enter 0 or greater.' };
    }

    const products = db.getProducts();
    const cleanSku = data.sku?.trim() || `SKU-${Date.now().toString().slice(-6)}`;
    const cleanBarcode = data.barcode?.trim() || `${Math.floor(100000000000 + Math.random() * 900000000000)}`;

    // SKU uniqueness within the shop
    const duplicateSku = products.find(
      p => p.shopId === data.shopId && p.sku.toLowerCase() === cleanSku.toLowerCase()
    );
    if (duplicateSku) {
      return { success: false, error: `SKU '${cleanSku}' already exists in this shop.` };
    }

    const productId = generateUUID();
    
    // Normalize images first
    let normalizedImages = data.images && data.images.length > 0
      ? normalizeProductImages(data.images.map(img => ({ ...img, productId })))
      : undefined;

    // Upload images to R2
    if (normalizedImages && normalizedImages.length > 0) {
      normalizedImages = await this.uploadImagesToR2(normalizedImages, productId);
    }

    const mainImageUrl = normalizedImages && normalizedImages.length > 0
      ? (normalizedImages[0].thumbnailUrl || normalizedImages[0].dataUrl)
      : data.imageUrl;

    const allStores = db.getStores();
    const targetStore = data.storeId
      ? allStores.find(s => s.id === data.storeId && s.shopId === data.shopId)
      : undefined;
    const isWarehouseCreate = Boolean(targetStore && !targetStore.isShopFloor);
    const initialQty = Math.max(0, Number(data.currentStock || 0));
    const buyPrice = Number(data.purchasePrice || 0);
    const sellPrice = Number(data.sellingPrice);

    const storeStocksMap: Record<string, number> = {};
    const storeDetailsMap: Product['storeDetails'] = {};

    if (isWarehouseCreate && targetStore) {
      storeStocksMap[targetStore.id] = initialQty;
      storeDetailsMap[targetStore.id] = {
        storeId: targetStore.id,
        storeName: targetStore.name,
        quantity: initialQty,
        unitPurchasePrice: buyPrice,
        unitSellingPrice: sellPrice,
        importedPurchaseValue: initialQty * buyPrice,
        importedSaleValue: initialQty * sellPrice,
        importedPotentialProfit: initialQty * (sellPrice - buyPrice),
      };
    }

    if (
      data.secondLocation &&
      data.secondLocation.shopId === data.shopId &&
      data.secondLocation.type === 'STORE' &&
      data.secondLocation.storeId
    ) {
      const secStore = allStores.find(
        s => s.id === data.secondLocation!.storeId && s.shopId === data.shopId && !s.isShopFloor
      );
      if (secStore && !(secStore.id in storeStocksMap)) {
        storeStocksMap[secStore.id] = 0;
        storeDetailsMap[secStore.id] = {
          storeId: secStore.id,
          storeName: secStore.name,
          quantity: 0,
          unitPurchasePrice: buyPrice,
          unitSellingPrice: sellPrice,
          importedPurchaseValue: 0,
          importedSaleValue: 0,
          importedPotentialProfit: 0,
        };
      }
    }

    const hasStoreEntries = Object.keys(storeStocksMap).length > 0;

    const newProduct: Product = {
      id: productId,
      shopId: data.shopId,
      storeId: isWarehouseCreate && targetStore ? targetStore.id : undefined,
      name: data.name.trim(),
      variation: data.variation?.trim() || undefined,
      sku: cleanSku,
      barcode: cleanBarcode,
      categoryId: data.categoryId || 'cat-supplies',
      sellingPrice: sellPrice,
      purchasePrice: buyPrice,
      currentStock: isWarehouseCreate ? 0 : initialQty,
      storeStock: isWarehouseCreate ? initialQty : 0,
      ...(hasStoreEntries
        ? {
            storeStocks: storeStocksMap,
            storeDetails: storeDetailsMap,
          }
        : {}),
      minStock: Number(data.minStock ?? 0),
      unit: data.unit?.trim() || 'pcs',
      status: data.status || 'ACTIVE',
      images: normalizedImages,
      imageUrl: mainImageUrl,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const initialMovement =
      initialQty > 0
        ? {
            id: generateUUID(),
            shopId: newProduct.shopId,
            shopName: shop.name,
            storeId: isWarehouseCreate && targetStore ? targetStore.id : undefined,
            productId: newProduct.id,
            productName: newProduct.name,
            previousQty: 0,
            changeQty: initialQty,
            newQty: initialQty,
            type: (isWarehouseCreate ? 'INITIAL_STOCK' : 'ADJUSTMENT') as 'INITIAL_STOCK' | 'ADJUSTMENT',
            reason:
              isWarehouseCreate && targetStore
                ? `Initial stock opening in store '${targetStore.name}' (${shop.name}) by ${currentUser.name}`
                : `Initial stock opening in ${shop.name} by ${currentUser.name}`,
            userId: currentUser.id,
            userName: currentUser.name,
            createdAt: new Date().toISOString(),
          }
        : null;

    const ops: CloudOperation[] = [
      {
        operation: 'CREATE_PRODUCT',
        entityType: 'PRODUCT',
        entityId: newProduct.id,
        payload: initialMovement ? { ...newProduct, _hasInitialMovement: true } : newProduct,
      },
    ];
    if (initialMovement) {
      ops.push({
        operation: 'STOCK_ADJUSTMENT',
        entityType: 'INVENTORY',
        entityId: initialMovement.id,
        payload: initialMovement,
      });
    }

    const commit = await SyncService.commitOperations(ops);
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.saveProducts([newProduct, ...products]);
    if (initialMovement) {
      db.saveMovements([initialMovement, ...db.getMovements()]);
    }

    db.addAuditLog({
      id: generateUUID(),
      userId: currentUser.id,
      userName: currentUser.name,
      action: 'CREATE_PRODUCT',
      details: `Created product '${newProduct.name}' in [${shop.name}] (SKU: ${newProduct.sku}, Stock: ${newProduct.currentStock})`,
      entityType: 'PRODUCT',
      entityId: newProduct.id,
      timestamp: new Date().toISOString(),
    });

    return { success: true, product: newProduct };
  }

  /**
   * Admin or Seller with canEditProducts permission can edit existing products.
   */
  public static async updateProduct(
    id: string,
    updates: Partial<Omit<Product, 'id' | 'createdAt'>>,
    currentUser: User
  ): Promise<{ success: boolean; product?: Product; error?: string }> {
    if (
      !hasAdminAccess(currentUser) &&
      !currentUser.permissions?.canEditProducts &&
      !currentUser.permissions?.canManageInventory &&
      !currentUser.permissions?.canManageShops
    ) {
      return {
        success: false,
        error: 'Permission Denied: You do not have permission to edit products.',
      };
    }

    const products = db.getProducts();
    const index = products.findIndex(p => p.id === id);
    if (index === -1) {
      return { success: false, error: 'Product not found.' };
    }

    const current = products[index];
    const targetShopId = updates.shopId || current.shopId;

    // If SKU changed, check uniqueness within shop
    if (updates.sku && updates.sku !== current.sku) {
      const dup = products.find(
        p => p.id !== id && p.shopId === targetShopId && p.sku.toLowerCase() === updates.sku!.toLowerCase()
      );
      if (dup) {
        return { success: false, error: `SKU '${updates.sku}' is already assigned in this shop.` };
      }
    }

    if (
      updates.currentStock !== undefined &&
      (!Number.isFinite(Number(updates.currentStock)) || Number(updates.currentStock) < 0)
    ) {
      return { success: false, error: 'Floor stock cannot be negative. Enter 0 or greater.' };
    }
    if (
      updates.storeStock !== undefined &&
      (!Number.isFinite(Number(updates.storeStock)) || Number(updates.storeStock) < 0)
    ) {
      return { success: false, error: 'Store stock cannot be negative. Enter 0 or greater.' };
    }
    if (updates.storeStocks) {
      for (const [sid, q] of Object.entries(updates.storeStocks)) {
        if (!Number.isFinite(Number(q)) || Number(q) < 0) {
          return {
            success: false,
            error: `Stock for store "${sid}" cannot be negative. Enter 0 or greater.`,
          };
        }
      }
    }

    let finalImages = updates.images !== undefined ? updates.images : current.images;
    if (finalImages && finalImages.length > 0) {
      finalImages = normalizeProductImages(finalImages.map(img => ({ ...img, productId: id })));
      // Upload images to R2
      finalImages = await this.uploadImagesToR2(finalImages, id);
    } else {
      finalImages = undefined;
    }

    const finalImageUrl = finalImages && finalImages.length > 0
      ? (finalImages[0].thumbnailUrl || finalImages[0].dataUrl)
      : (updates.imageUrl !== undefined ? updates.imageUrl : (finalImages ? undefined : current.imageUrl));

    const nowIso = new Date().toISOString();
    const updatedProduct: Product = {
      ...current,
      ...updates,
      images: finalImages,
      imageUrl: finalImageUrl,
      updatedAt: nowIso,
    };

    const currencySymbol = db.getSettings()?.currencySymbol || 'TSh';
    const allShops = db.getShops();
    const allCategories = db.getCategories();
    const changes: ProductAuditChange[] = [];

    if (current.shopId !== updatedProduct.shopId) {
      const oldShop = allShops.find(s => s.id === current.shopId)?.name || current.shopId || '—';
      const newShop =
        allShops.find(s => s.id === updatedProduct.shopId)?.name || updatedProduct.shopId || '—';
      changes.push({ field: 'shopId', label: 'Shop', oldValue: oldShop, newValue: newShop });
    }
    if ((current.name || '').trim() !== (updatedProduct.name || '').trim()) {
      changes.push({
        field: 'name',
        label: 'Product Name',
        oldValue: current.name || '—',
        newValue: updatedProduct.name || '—',
      });
    }
    if ((current.variation || '').trim() !== (updatedProduct.variation || '').trim()) {
      changes.push({
        field: 'variation',
        label: 'Variation',
        oldValue: current.variation?.trim() || 'None',
        newValue: updatedProduct.variation?.trim() || 'None',
      });
    }
    if ((current.sku || '').trim() !== (updatedProduct.sku || '').trim()) {
      changes.push({
        field: 'sku',
        label: 'SKU',
        oldValue: current.sku || '—',
        newValue: updatedProduct.sku || '—',
      });
    }
    if ((current.barcode || '').trim() !== (updatedProduct.barcode || '').trim()) {
      changes.push({
        field: 'barcode',
        label: 'Barcode',
        oldValue: current.barcode || '—',
        newValue: updatedProduct.barcode || '—',
      });
    }
    if (current.categoryId !== updatedProduct.categoryId) {
      const oldCat =
        allCategories.find(c => c.id === current.categoryId)?.name || current.categoryId || '—';
      const newCat =
        allCategories.find(c => c.id === updatedProduct.categoryId)?.name ||
        updatedProduct.categoryId ||
        '—';
      changes.push({
        field: 'categoryId',
        label: 'Category',
        oldValue: oldCat,
        newValue: newCat,
      });
    }
    if (Number(current.purchasePrice || 0) !== Number(updatedProduct.purchasePrice || 0)) {
      changes.push({
        field: 'purchasePrice',
        label: 'Buying Price',
        oldValue: formatCurrency(Number(current.purchasePrice || 0), currencySymbol),
        newValue: formatCurrency(Number(updatedProduct.purchasePrice || 0), currencySymbol),
      });
    }
    if (Number(current.sellingPrice || 0) !== Number(updatedProduct.sellingPrice || 0)) {
      changes.push({
        field: 'sellingPrice',
        label: 'Selling Price',
        oldValue: formatCurrency(Number(current.sellingPrice || 0), currencySymbol),
        newValue: formatCurrency(Number(updatedProduct.sellingPrice || 0), currencySymbol),
      });
    }
    if (Number(current.currentStock || 0) !== Number(updatedProduct.currentStock || 0)) {
      changes.push({
        field: 'currentStock',
        label: 'Floor Stock',
        oldValue: `${Number(current.currentStock || 0)} ${current.unit || 'pcs'}`,
        newValue: `${Number(updatedProduct.currentStock || 0)} ${updatedProduct.unit || 'pcs'}`,
      });
    }
    if (Number(current.storeStock || 0) !== Number(updatedProduct.storeStock || 0)) {
      changes.push({
        field: 'storeStock',
        label: 'Store Stock',
        oldValue: `${Number(current.storeStock || 0)} ${current.unit || 'pcs'}`,
        newValue: `${Number(updatedProduct.storeStock || 0)} ${updatedProduct.unit || 'pcs'}`,
      });
    }
    if (Number(current.minStock || 0) !== Number(updatedProduct.minStock || 0)) {
      changes.push({
        field: 'minStock',
        label: 'Min Threshold',
        oldValue: String(Number(current.minStock || 0)),
        newValue: String(Number(updatedProduct.minStock || 0)),
      });
    }
    if ((current.unit || 'pcs') !== (updatedProduct.unit || 'pcs')) {
      changes.push({
        field: 'unit',
        label: 'Unit',
        oldValue: current.unit || 'pcs',
        newValue: updatedProduct.unit || 'pcs',
      });
    }
    if (current.status !== updatedProduct.status) {
      changes.push({
        field: 'status',
        label: 'Status',
        oldValue: current.status,
        newValue: updatedProduct.status,
      });
    }

    const oldImgSig = (current.images || [])
      .map(img => img.imageId || img.dataUrl)
      .join('|');
    const newImgSig = (updatedProduct.images || [])
      .map(img => img.imageId || img.dataUrl)
      .join('|');
    if (oldImgSig !== newImgSig) {
      const oldCount = (current.images || []).length;
      const newCount = (updatedProduct.images || []).length;
      changes.push({
        field: 'images',
        label: 'Images',
        oldValue: `${oldCount} image${oldCount === 1 ? '' : 's'}`,
        newValue: `${newCount} image${newCount === 1 ? '' : 's'}`,
      });
    }

    const targetShop = allShops.find(s => s.id === updatedProduct.shopId);
    const isStatusOnly = changes.length === 1 && changes[0].field === 'status';
    const productAuditEntry: ProductAuditLog | null =
      changes.length > 0
        ? {
            id: generateUUID(),
            productId: updatedProduct.id,
            productName: updatedProduct.name,
            productSku: updatedProduct.sku || undefined,
            shopId: updatedProduct.shopId,
            shopName: targetShop?.name || undefined,
            action: isStatusOnly ? 'STATUS_CHANGE' : 'EDIT_PRODUCT',
            editedByUserId: currentUser.id,
            editedByName: currentUser.name,
            changes,
            summary: changes.map(c => `${c.label}: ${c.oldValue} -> ${c.newValue}`).join('; '),
            createdAt: nowIso,
          }
        : null;

    const directStockMovements: import('../types').InventoryMovement[] = [];
    const oldFloorQty = Number(current.currentStock || 0);
    const newFloorQty = Number(updatedProduct.currentStock || 0);
    if (Math.abs(newFloorQty - oldFloorQty) > 0.0001) {
      const diff = Number((newFloorQty - oldFloorQty).toFixed(4));
      directStockMovements.push({
        id: generateUUID(),
        shopId: updatedProduct.shopId,
        shopName: targetShop?.name || undefined,
        productId: updatedProduct.id,
        productName: updatedProduct.name,
        previousQty: oldFloorQty,
        changeQty: diff,
        newQty: newFloorQty,
        type: 'ADJUSTMENT',
        costValue: Number((Math.abs(diff) * Number(updatedProduct.purchasePrice || 0)).toFixed(2)),
        reason: `Direct floor stock edit in Product Details [${targetShop?.name || 'Shop'}]`,
        userId: currentUser.id,
        userName: currentUser.name,
        createdAt: nowIso,
      });
    }

    const oldStoreQty = Number(current.storeStock || 0);
    const newStoreQty = Number(updatedProduct.storeStock || 0);
    if (Math.abs(newStoreQty - oldStoreQty) > 0.0001) {
      const diff = Number((newStoreQty - oldStoreQty).toFixed(4));
      directStockMovements.push({
        id: generateUUID(),
        shopId: updatedProduct.shopId,
        shopName: targetShop?.name || undefined,
        storeId: updatedProduct.storeId || current.storeId || undefined,
        productId: updatedProduct.id,
        productName: updatedProduct.name,
        previousQty: oldStoreQty,
        changeQty: diff,
        newQty: newStoreQty,
        type: 'ADJUSTMENT',
        costValue: Number((Math.abs(diff) * Number(updatedProduct.purchasePrice || 0)).toFixed(2)),
        reason: `Direct store stock edit in Product Details [${targetShop?.name || 'Shop'}]`,
        userId: currentUser.id,
        userName: currentUser.name,
        createdAt: nowIso,
      });
    }

    const updateOps: CloudOperation[] = [
      {
        operation: 'UPDATE_PRODUCT',
        entityType: 'PRODUCT',
        entityId: id,
        payload: productAuditEntry
          ? { ...updatedProduct, _productAudit: productAuditEntry }
          : updatedProduct,
      },
      ...directStockMovements.map(m => ({
        operation: 'RECORD_MOVEMENT',
        entityType: 'INVENTORY',
        entityId: m.id,
        payload: m,
      })),
    ];

    const commit = await SyncService.commitOperations(updateOps);
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    const nextProducts = [...products];
    nextProducts[index] = updatedProduct;
    db.saveProducts(nextProducts);

    if (directStockMovements.length > 0) {
      db.saveMovements([...directStockMovements, ...db.getMovements()]);
    }

    if (productAuditEntry) {
      db.addProductAuditLog(productAuditEntry);
    }

    db.addAuditLog({
      id: generateUUID(),
      userId: currentUser.id,
      userName: currentUser.name,
      action: 'UPDATE_PRODUCT',
      details:
        changes.length > 0
          ? `Updated '${updatedProduct.name}': ${changes
              .map(c => `${c.label} (${c.oldValue} -> ${c.newValue})`)
              .join(', ')}`
          : `Updated product '${updatedProduct.name}' (Price: ${formatCurrency(
              updatedProduct.sellingPrice,
              currencySymbol
            )})`,
      entityType: 'PRODUCT',
      entityId: id,
      timestamp: nowIso,
    });

    return { success: true, product: updatedProduct };
  }

  /**
   * Toggle Product Active/Inactive status.
   * Admin or Seller with canEditProducts permission.
   */
  public static async toggleProductStatus(
    id: string,
    newStatus: ProductStatus,
    currentUser: User
  ): Promise<{ success: boolean; error?: string }> {
    // Allow Platform Admin, Shop Admin, or Seller with canEditProducts permission
    if (!hasAdminAccess(currentUser) && !currentUser.permissions?.canEditProducts) {
      return { success: false, error: 'Permission Denied: You do not have permission to change product status.' };
    }

    return this.updateProduct(id, { status: newStatus }, currentUser);
  }

  /**
   * Delete a product permanently.
   * Admin, Shop Admin, or Seller with canDeleteProducts permission.
   */
  public static async deleteProduct(
    productId: string,
    currentUser: User
  ): Promise<{ success: boolean; error?: string }> {
    if (!hasAdminAccess(currentUser) && !currentUser.permissions?.canDeleteProducts) {
      return { success: false, error: 'Permission Denied: You do not have permission to delete products.' };
    }

    const products = db.getProducts();
    const product = products.find(p => p.id === productId);

    if (!product) {
      return { success: false, error: 'Product not found.' };
    }

    const commit = await SyncService.commitOperation({
      operation: 'DELETE_PRODUCT',
      entityType: 'PRODUCT',
      entityId: productId,
      payload: { id: productId },
    });
    if (!commit.success) {
      return { success: false, error: commit.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    const updatedProducts = products.filter(p => p.id !== productId);
    db.saveProducts(updatedProducts);

    db.addAuditLog({
      id: generateUUID(),
      userId: currentUser.id,
      userName: currentUser.name,
      action: 'DELETE_PRODUCT',
      details: `Deleted product: ${product.name} (${product.sku})`,
      entityType: 'PRODUCT',
      entityId: productId,
      timestamp: new Date().toISOString(),
    });

    return { success: true };
  }
}
