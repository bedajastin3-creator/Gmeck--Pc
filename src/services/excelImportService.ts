
// src/services/excelImportService.ts
import * as XLSX from 'xlsx';
import { db } from '../db/storage';
import { generateUUID } from '../utils/crypto';
import { User, Product } from '../types';
import { SyncService, CloudOperation } from './syncService';

export interface ImportProgressInfo {
  stage: 'READING' | 'PARSING' | 'VALIDATING' | 'SAVING' | 'DONE';
  percent: number;
  processedRows: number;
  totalRows: number;
  message: string;
}

export interface ExcelProductRow {
  productName: string;
  buyingPrice: number;
  sellingPrice: number;
  quantity: number;
}

export interface ExcelParseResult {
  success: boolean;
  rows: ExcelProductRow[];
  errors: { rowNumber: number; message: string }[];
  sheetName?: string;
}

export interface StockModificationRow {
  rowNumber: number;
  sku: string;
  productName: string;
  newQuantity: number;
  matchedProductId: string;
  matchedProductName: string;
  matchedProductSku: string;
  matchedBy: 'SKU' | 'NAME';
  currentQuantity: number;
  delta: number;
  unit: string;
}

export interface StockModificationParseResult {
  success: boolean;
  rows: StockModificationRow[];
  unchangedCount: number;
  errors: { rowNumber: number; message: string }[];
  sheetName?: string;
}

export class ExcelImportService {
  /**
   * Parse an Excel file into structured product rows.
   * Expects columns: "Product Name", "Buying Price", "Selling Price", "Quantity"
   * (case-insensitive, flexible header matching)
   */
  public static async parseExcelFile(
    file: File,
    onProgress?: (info: ImportProgressInfo) => void
  ): Promise<ExcelParseResult> {
    const errors: { rowNumber: number; message: string }[] = [];
    const rows: ExcelProductRow[] = [];

    try {
      onProgress?.({
        stage: 'READING',
        percent: 15,
        processedRows: 0,
        totalRows: 0,
        message: `Reading "${file.name}"...`,
      });

      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });

      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        return {
          success: false,
          rows: [],
          errors: [{ rowNumber: 0, message: 'Excel file has no sheets.' }],
        };
      }

      onProgress?.({
        stage: 'PARSING',
        percent: 45,
        processedRows: 0,
        totalRows: 0,
        message: `Parsing sheet "${firstSheetName}"...`,
      });

      const sheet = workbook.Sheets[firstSheetName];
      const jsonRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });

      if (jsonRows.length === 0) {
        return { success: false, rows: [], errors: [{ rowNumber: 0, message: 'Sheet is empty.' }] };
      }

      // Flexible header matching
      const headerMap = this.detectHeaders(Object.keys(jsonRows[0]));
      if (!headerMap.productName || !headerMap.sellingPrice || !headerMap.quantity) {
        return {
          success: false,
          rows: [],
          errors: [
            {
              rowNumber: 1,
              message:
                'Missing required columns. Need: "Product Name", "Selling Price", "Quantity". Optional: "Buying Price".',
            },
          ],
        };
      }

      const totalRows = jsonRows.length;
      onProgress?.({
        stage: 'VALIDATING',
        percent: 65,
        processedRows: 0,
        totalRows,
        message: `Validating ${totalRows.toLocaleString()} row(s)...`,
      });

      jsonRows.forEach((row, idx) => {
        const rowNum = idx + 2;

        const name = String(row[headerMap.productName!] ?? '').trim();
        const buyingPrice = this.parseNumber(row[headerMap.buyingPrice!]);
        const sellingPrice = this.parseNumber(row[headerMap.sellingPrice!]);
        const quantity = this.parseNumber(row[headerMap.quantity!]);

        if (!name && !sellingPrice && !quantity) return;

        if (!name) {
          errors.push({ rowNumber: rowNum, message: 'Product Name is required.' });
          return;
        }

        if (isNaN(sellingPrice) || sellingPrice < 0) {
          errors.push({ rowNumber: rowNum, message: `Invalid Selling Price for "${name}".` });
          return;
        }

        if (isNaN(quantity) || quantity < 0) {
          errors.push({ rowNumber: rowNum, message: `Invalid Quantity for "${name}".` });
          return;
        }

        rows.push({
          productName: name,
          buyingPrice: isNaN(buyingPrice) ? 0 : buyingPrice,
          sellingPrice,
          quantity: Math.floor(quantity),
        });
      });

      onProgress?.({
        stage: 'DONE',
        percent: 100,
        processedRows: totalRows,
        totalRows,
        message: `Ready: ${rows.length.toLocaleString()} valid product(s).`,
      });

      return { success: errors.length === 0, rows, errors, sheetName: firstSheetName };
    } catch (err: any) {
      return {
        success: false,
        rows: [],
        errors: [{ rowNumber: 0, message: err.message || 'Failed to read Excel file.' }],
      };
    }
  }

  private static detectHeaders(headers: string[]): {
    productName?: string;
    buyingPrice?: string;
    sellingPrice?: string;
    quantity?: string;
  } {
    const normalize = (s: string) => s.toLowerCase().replace(/[\s_\-]/g, '');
    const map: any = {};

    headers.forEach(h => {
      const n = normalize(h);
      if (n === 'productname' || n === 'name' || n === 'product' || n === 'title') {
        map.productName = h;
      } else if (
        n === 'buyingprice' ||
        n === 'buyprice' ||
        n === 'costprice' ||
        n === 'cost' ||
        n === 'purchaseprice'
      ) {
        map.buyingPrice = h;
      } else if (
        n === 'sellingprice' ||
        n === 'sellprice' ||
        n === 'price' ||
        n === 'retailprice'
      ) {
        map.sellingPrice = h;
      } else if (n === 'quantity' || n === 'qty' || n === 'stock' || n === 'currentstock') {
        map.quantity = h;
      }
    });

    return map;
  }

  private static parseNumber(val: any): number {
    if (val === null || val === undefined || val === '') return NaN;
    if (typeof val === 'number') return val;
    const cleaned = String(val).replace(/[^0-9.\-]/g, '');
    return parseFloat(cleaned);
  }

  public static async commitImport(
    rows: ExcelProductRow[],
    shopId: string,
    currentUser: User
  ): Promise<{ success: boolean; created: number; updated: number; errors: string[] }> {
    return this.commitImportAsync(rows, shopId, currentUser);
  }

  public static async commitImportAsync(
    rows: ExcelProductRow[],
    shopId: string,
    currentUser: User,
    storeId?: string,
    onProgress?: (info: ImportProgressInfo) => void
  ): Promise<{ success: boolean; created: number; updated: number; errors: string[] }> {
    const shop = db.getShops().find(s => s.id === shopId);
    if (!shop) {
      return { success: false, created: 0, updated: 0, errors: ['Selected shop does not exist.'] };
    }

    const targetStore = storeId ? db.getStores().find(s => s.id === storeId) : undefined;
    if (storeId && !targetStore) {
      return { success: false, created: 0, updated: 0, errors: ['Selected store does not exist.'] };
    }

    const shopStores = db.getStores().filter(s => s.shopId === shopId);
    const warehouseStoreIds = new Set(shopStores.filter(s => !s.isShopFloor).map(s => s.id));
    const allProducts = [...db.getProducts()];
    const existingMovements = [...db.getMovements()];
    const newMovements: import('../types').InventoryMovement[] = [];
    const cloudOps: CloudOperation[] = [];

    const now = new Date().toISOString();
    let created = 0;
    let updated = 0;
    const errors: string[] = [];
    const totalRows = rows.length;

    const recomputeWarehouseTotal = (storeStocks: Record<string, number>): { total: number; primaryStoreId?: string } => {
      let total = 0;
      let primaryStoreId: string | undefined;
      let maxQty = -1;
      for (const [sid, qty] of Object.entries(storeStocks)) {
        if (!warehouseStoreIds.has(sid)) continue;
        const cleanQty = Math.max(0, Number(qty || 0));
        total += cleanQty;
        if (cleanQty > maxQty) {
          maxQty = cleanQty;
          primaryStoreId = sid;
        }
      }
      return { total, primaryStoreId };
    };

    const yieldToMain = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        const existingIndex = allProducts.findIndex(
          p =>
            p.shopId === shopId &&
            p.name.toLowerCase().trim() === row.productName.toLowerCase().trim()
        );

        const buyPrice = row.buyingPrice > 0 ? row.buyingPrice : 0;
        const sellPrice = row.sellingPrice;

        if (existingIndex !== -1) {
          const existing = allProducts[existingIndex];
          const nextPurchasePrice = buyPrice > 0 ? buyPrice : existing.purchasePrice;
          let updatedProduct: Product;
          let prevQty = Number(existing.currentStock || 0);
          let newQty = Number((Math.max(0, prevQty) + row.quantity).toFixed(4));

          if (targetStore) {
            const nextStoreStocks: Record<string, number> = { ...(existing.storeStocks || {}) };
            const nextStoreDetails = { ...(existing.storeDetails || {}) };

            if (targetStore.isShopFloor) {
              prevQty = Number(existing.currentStock || 0);
              newQty = Number((Math.max(0, prevQty) + row.quantity).toFixed(4));
              nextStoreStocks[targetStore.id] = newQty;
              nextStoreDetails[targetStore.id] = {
                storeId: targetStore.id,
                storeName: targetStore.name,
                quantity: newQty,
                unitPurchasePrice: nextPurchasePrice,
                unitSellingPrice: sellPrice,
                importedPurchaseValue: newQty * nextPurchasePrice,
                importedSaleValue: newQty * sellPrice,
                importedPotentialProfit: newQty * (sellPrice - nextPurchasePrice),
              };
              updatedProduct = {
                ...existing,
                purchasePrice: nextPurchasePrice,
                sellingPrice: sellPrice,
                currentStock: newQty,
                storeStocks: nextStoreStocks,
                storeDetails: nextStoreDetails,
                updatedAt: now,
              };
            } else {
              prevQty = Number(nextStoreStocks[targetStore.id] ?? (existing.storeId === targetStore.id ? existing.storeStock || 0 : 0));
              newQty = Number((Math.max(0, prevQty) + row.quantity).toFixed(4));
              nextStoreStocks[targetStore.id] = newQty;
              nextStoreDetails[targetStore.id] = {
                storeId: targetStore.id,
                storeName: targetStore.name,
                quantity: newQty,
                unitPurchasePrice: nextPurchasePrice,
                unitSellingPrice: sellPrice,
                importedPurchaseValue: newQty * nextPurchasePrice,
                importedSaleValue: newQty * sellPrice,
                importedPotentialProfit: newQty * (sellPrice - nextPurchasePrice),
              };
              const { total, primaryStoreId } = recomputeWarehouseTotal(nextStoreStocks);
              updatedProduct = {
                ...existing,
                purchasePrice: nextPurchasePrice,
                sellingPrice: sellPrice,
                storeId: existing.storeId || primaryStoreId || targetStore.id,
                storeStock: total,
                storeStocks: nextStoreStocks,
                storeDetails: nextStoreDetails,
                updatedAt: now,
              };
            }
          } else {
            updatedProduct = {
              ...existing,
              purchasePrice: nextPurchasePrice,
              sellingPrice: sellPrice,
              currentStock: newQty,
              updatedAt: now,
            };
          }

          allProducts[existingIndex] = updatedProduct;

          cloudOps.push({
            id: generateUUID(),
            operation: 'UPDATE_PRODUCT',
            entityType: 'PRODUCT',
            entityId: existing.id,
            payload: updatedProduct,
          });

          if (row.quantity > 0) {
            newMovements.push({
              id: generateUUID(),
              shopId: shop.id,
              shopName: shop.name,
              storeId: targetStore?.id,
              productId: existing.id,
              productName: row.productName,
              previousQty: prevQty,
              changeQty: row.quantity,
              newQty,
              type: 'ADJUSTMENT',
              reason: targetStore
                ? `Excel import to ${targetStore.name} by ${currentUser.name}`
                : `Excel import by ${currentUser.name}`,
              userId: currentUser.id,
              userName: currentUser.name,
              createdAt: now,
            });
          }

          updated++;
        } else {
          const productId = generateUUID();
          const sku = `SKU-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 900 + 100)}`;
          const barcode = `${Math.floor(100000000000 + Math.random() * 900000000000)}`;

          const isWarehouseImport = Boolean(targetStore && !targetStore.isShopFloor);
          const storeStocks: Record<string, number> | undefined = targetStore
            ? { [targetStore.id]: row.quantity }
            : undefined;
          const storeDetails = targetStore
            ? {
                [targetStore.id]: {
                  storeId: targetStore.id,
                  storeName: targetStore.name,
                  quantity: row.quantity,
                  unitPurchasePrice: buyPrice,
                  unitSellingPrice: sellPrice,
                  importedPurchaseValue: row.quantity * buyPrice,
                  importedSaleValue: row.quantity * sellPrice,
                  importedPotentialProfit: row.quantity * (sellPrice - buyPrice),
                },
              }
            : undefined;

          const newProduct: Product = {
            id: productId,
            shopId,
            storeId: isWarehouseImport ? targetStore!.id : undefined,
            name: row.productName,
            sku,
            barcode,
            categoryId: '',
            sellingPrice: sellPrice,
            purchasePrice: buyPrice,
            currentStock: isWarehouseImport ? 0 : row.quantity,
            storeStock: isWarehouseImport ? row.quantity : 0,
            storeStocks,
            storeDetails,
            minStock: 5,
            unit: 'pcs',
            status: 'ACTIVE',
            createdAt: now,
            updatedAt: now,
          };

          allProducts.push(newProduct);

          cloudOps.push({
            id: generateUUID(),
            operation: 'CREATE_PRODUCT',
            entityType: 'PRODUCT',
            entityId: productId,
            payload: newProduct,
          });

          if (row.quantity > 0) {
            newMovements.push({
              id: generateUUID(),
              shopId: shop.id,
              shopName: shop.name,
              storeId: targetStore?.id,
              productId,
              productName: row.productName,
              previousQty: 0,
              changeQty: row.quantity,
              newQty: row.quantity,
              type: 'INITIAL_STOCK',
              reason: targetStore
                ? `Excel import to ${targetStore.name} by ${currentUser.name}`
                : `Excel import by ${currentUser.name}`,
              userId: currentUser.id,
              userName: currentUser.name,
              createdAt: now,
            });
          }

          created++;
        }
      } catch (err: any) {
        errors.push(`"${row.productName}": ${err.message}`);
      }

      if ((i + 1) % 40 === 0 || i === totalRows - 1) {
        const pct = totalRows > 0 ? Math.min(95, Math.round(((i + 1) / totalRows) * 90) + 5) : 95;
        onProgress?.({
          stage: 'SAVING',
          percent: pct,
          processedRows: i + 1,
          totalRows,
          message: `Saving ${i + 1} of ${totalRows.toLocaleString()} product(s)...`,
        });
        await yieldToMain();
      }
    }

    if (created > 0 || updated > 0) {
      if (cloudOps.length > 0) {
        onProgress?.({
          stage: 'SAVING',
          percent: 96,
          processedRows: totalRows,
          totalRows,
          message: `Saving ${cloudOps.length.toLocaleString()} product(s) to cloud database...`,
        });

        const commitRes = await SyncService.commitOperations(cloudOps);
        if (!commitRes.success) {
          return {
            success: false,
            created: 0,
            updated: 0,
            errors: [commitRes.error || 'Failed to save imported products to cloud database.'],
          };
        }
      }

      db.saveProducts(allProducts);
      if (newMovements.length > 0) {
        db.saveMovements([...newMovements.reverse(), ...existingMovements]);
      }

      db.addImportHistory({
        id: generateUUID(),
        fileName: 'Excel Import',
        dataType: 'PRODUCTS',
        totalRecords: rows.length,
        successCount: created + updated,
        failedCount: errors.length,
        createdCount: created,
        updatedCount: updated,
        importedByUserId: currentUser.id,
        importedByName: currentUser.name,
        createdAt: now,
        notes: targetStore ? `Imported to ${targetStore.name} (${shop.name})` : `Imported to ${shop.name}`,
      });
    }

    onProgress?.({
      stage: 'DONE',
      percent: 100,
      processedRows: totalRows,
      totalRows,
      message: `Completed: ${created.toLocaleString()} created, ${updated.toLocaleString()} updated.`,
    });

    return { success: errors.length === 0, created, updated, errors };
  }

  /**
   * Parse an Excel/CSV file for Stock Modification Import (rewrites current stock to the uploaded quantity).
   * Matches existing products in the shop by SKU first, then by Product Name.
   */
  public static async parseStockModificationFile(
    file: File,
    shopId: string,
    storeId?: string,
    onProgress?: (info: ImportProgressInfo) => void
  ): Promise<StockModificationParseResult> {
    const errors: { rowNumber: number; message: string }[] = [];
    const rows: StockModificationRow[] = [];
    let unchangedCount = 0;

    try {
      if (!shopId) {
        return {
          success: false,
          rows: [],
          unchangedCount: 0,
          errors: [{ rowNumber: 0, message: 'Please select a shop first.' }],
        };
      }

      onProgress?.({
        stage: 'READING',
        percent: 15,
        processedRows: 0,
        totalRows: 0,
        message: `Reading "${file.name}"...`,
      });

      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        return {
          success: false,
          rows: [],
          unchangedCount: 0,
          errors: [{ rowNumber: 0, message: 'Excel file has no sheets.' }],
        };
      }

      onProgress?.({
        stage: 'PARSING',
        percent: 45,
        processedRows: 0,
        totalRows: 0,
        message: `Parsing sheet "${firstSheetName}"...`,
      });

      const sheet = workbook.Sheets[firstSheetName];
      const jsonRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });

      if (jsonRows.length === 0) {
        return {
          success: false,
          rows: [],
          unchangedCount: 0,
          errors: [{ rowNumber: 0, message: 'Sheet is empty.' }],
          sheetName: firstSheetName,
        };
      }

      const headers = Object.keys(jsonRows[0]);
      const normalize = (s: string) => s.toLowerCase().replace(/[\s_\-]/g, '');
      let skuHeader: string | undefined;
      let nameHeader: string | undefined;
      let qtyHeader: string | undefined;

      headers.forEach(h => {
        const n = normalize(h);
        if (n === 'sku' || n === 'productsku' || n === 'itemcode' || n === 'code') {
          skuHeader = h;
        } else if (n === 'productname' || n === 'name' || n === 'product' || n === 'title') {
          nameHeader = h;
        } else if (
          n === 'quantity' ||
          n === 'qty' ||
          n === 'stock' ||
          n === 'currentstock' ||
          n === 'newquantity' ||
          n === 'newqty' ||
          n === 'newstock'
        ) {
          qtyHeader = h;
        }
      });

      if (!qtyHeader || (!skuHeader && !nameHeader)) {
        return {
          success: false,
          rows: [],
          unchangedCount: 0,
          errors: [
            {
              rowNumber: 1,
              message:
                'Missing required columns. Need "Quantity" and at least "SKU" or "Product Name".',
            },
          ],
          sheetName: firstSheetName,
        };
      }

      const targetStore =
        storeId && storeId !== 'SHOP'
          ? db.getStores().find(s => s.id === storeId && s.shopId === shopId)
          : undefined;

      const shopProducts = db.getProducts().filter(p => p.shopId === shopId);
      const bySku = new Map<string, Product>();
      const byName = new Map<string, Product>();
      for (const p of shopProducts) {
        if (p.sku && p.sku.trim()) {
          bySku.set(p.sku.trim().toLowerCase(), p);
        }
        if (p.name && p.name.trim()) {
          const key = p.name.trim().toLowerCase();
          if (!byName.has(key)) {
            byName.set(key, p);
          }
        }
      }

      const getCurrentLocQty = (p: Product): number => {
        if (targetStore && !targetStore.isShopFloor) {
          if (p.storeStocks && targetStore.id in p.storeStocks) {
            return Number(p.storeStocks[targetStore.id] ?? 0);
          }
          if (p.storeDetails && targetStore.id in p.storeDetails) {
            return Number(p.storeDetails[targetStore.id]?.quantity ?? 0);
          }
          return p.storeId === targetStore.id ? Number(p.storeStock ?? 0) : 0;
        }
        return Number(p.currentStock ?? 0);
      };

      const totalRows = jsonRows.length;
      onProgress?.({
        stage: 'VALIDATING',
        percent: 70,
        processedRows: 0,
        totalRows,
        message: `Matching ${totalRows.toLocaleString()} row(s) against shop products...`,
      });

      const seenProductRow = new Map<string, number>();

      jsonRows.forEach((rawRow, idx) => {
        const rowNum = idx + 2;
        const skuVal = skuHeader ? String(rawRow[skuHeader] ?? '').trim() : '';
        const nameVal = nameHeader ? String(rawRow[nameHeader] ?? '').trim() : '';
        const rawQtyCell = rawRow[qtyHeader!];
        const rawQtyStr = rawQtyCell === null || rawQtyCell === undefined ? '' : String(rawQtyCell).trim();

        if (!skuVal && !nameVal && rawQtyStr === '') return;

        if (skuVal.toUpperCase() === 'TOTAL' || nameVal.toUpperCase() === 'TOTAL') return;

        const parsedQty = this.parseNumber(rawQtyCell);
        if (!Number.isFinite(parsedQty) || parsedQty < 0) {
          errors.push({
            rowNumber: rowNum,
            message: `Invalid quantity "${rawQtyStr}" for "${nameVal || skuVal || 'Row'}" (must be 0 or greater).`,
          });
          return;
        }

        let matched: Product | undefined;
        let matchedBy: 'SKU' | 'NAME' = 'SKU';

        if (skuVal) {
          matched = bySku.get(skuVal.toLowerCase());
          matchedBy = 'SKU';
        }
        if (!matched && nameVal) {
          matched = byName.get(nameVal.toLowerCase());
          matchedBy = 'NAME';
        }

        if (!matched) {
          errors.push({
            rowNumber: rowNum,
            message: `Product not found in selected shop: "${nameVal || '-'}"${skuVal ? ` (SKU: ${skuVal})` : ''}.`,
          });
          return;
        }

        const prevSeenRow = seenProductRow.get(matched.id);
        if (prevSeenRow !== undefined) {
          errors.push({
            rowNumber: rowNum,
            message: `Duplicate entry for "${matched.name}" (SKU: ${matched.sku}) — already listed on row ${prevSeenRow}.`,
          });
          return;
        }
        seenProductRow.set(matched.id, rowNum);

        const newQuantity = Number(parsedQty.toFixed(4));
        const currentQuantity = Number(getCurrentLocQty(matched).toFixed(4));
        const delta = Number((newQuantity - currentQuantity).toFixed(4));

        if (Math.abs(delta) <= 0.0001 && currentQuantity >= 0) {
          unchangedCount += 1;
          return;
        }

        rows.push({
          rowNumber: rowNum,
          sku: skuVal || matched.sku || '',
          productName: nameVal || matched.name,
          newQuantity,
          matchedProductId: matched.id,
          matchedProductName: matched.name,
          matchedProductSku: matched.sku || '',
          matchedBy,
          currentQuantity,
          delta,
          unit: matched.unit || 'pcs',
        });
      });

      onProgress?.({
        stage: 'DONE',
        percent: 100,
        processedRows: totalRows,
        totalRows,
        message: `Ready: ${rows.length.toLocaleString()} product(s) to rewrite, ${unchangedCount.toLocaleString()} unchanged.`,
      });

      return {
        success: errors.length === 0,
        rows,
        unchangedCount,
        errors,
        sheetName: firstSheetName,
      };
    } catch (err: any) {
      return {
        success: false,
        rows: [],
        unchangedCount: 0,
        errors: [{ rowNumber: 0, message: err.message || 'Failed to read Excel file.' }],
      };
    }
  }

  /**
   * Commit Stock Modification Import: rewrites currentStock (or selected warehouse store stock)
   * directly to the exact uploaded quantity via atomic STOCK_ADJUSTMENT (SET) operations in D1.
   */
  public static async commitStockModificationAsync(
    rows: StockModificationRow[],
    shopId: string,
    currentUser: User,
    storeId?: string,
    reasonNote?: string,
    onProgress?: (info: ImportProgressInfo) => void
  ): Promise<{ success: boolean; updated: number; errors: string[] }> {
    const shop = db.getShops().find(s => s.id === shopId);
    if (!shop) {
      return { success: false, updated: 0, errors: ['Selected shop does not exist.'] };
    }

    const allStores = db.getStores();
    const floorStoreIds = new Set(allStores.filter(s => s.isShopFloor).map(s => s.id));
    const warehouseStores = allStores.filter(s => s.shopId === shopId && !s.isShopFloor);
    const warehouseStoreIds = new Set(warehouseStores.map(s => s.id));
    const shopFloorStores = allStores.filter(s => s.shopId === shopId && s.isShopFloor);

    const targetWarehouseStore =
      storeId && storeId !== 'SHOP' && !floorStoreIds.has(storeId)
        ? warehouseStores.find(s => s.id === storeId)
        : undefined;

    if (storeId && storeId !== 'SHOP' && !floorStoreIds.has(storeId) && !targetWarehouseStore) {
      return { success: false, updated: 0, errors: ['Selected store location does not exist in this shop.'] };
    }

    const allProducts = [...db.getProducts()];
    const productIndexById = new Map(allProducts.map((p, idx) => [p.id, idx]));
    const existingMovements = [...db.getMovements()];
    const newMovements: import('../types').InventoryMovement[] = [];
    const cloudOps: CloudOperation[] = [];
    const errors: string[] = [];
    const now = new Date().toISOString();
    const totalRows = rows.length;
    const cleanReasonNote = reasonNote?.trim();

    const yieldToMain = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const idx = productIndexById.get(row.matchedProductId);
      if (idx === undefined) {
        errors.push(`"${row.matchedProductName}": Product no longer exists.`);
        continue;
      }

      const prod = allProducts[idx];
      if (!Number.isFinite(row.newQuantity) || row.newQuantity < 0) {
        errors.push(`"${prod.name}": Invalid quantity (${row.newQuantity}).`);
        continue;
      }

      const safeNewQty = Number(row.newQuantity.toFixed(4));

      if (targetWarehouseStore) {
        const nextStoreStocks: Record<string, number> = { ...(prod.storeStocks || {}) };
        const prevQty = Number(
          nextStoreStocks[targetWarehouseStore.id] ??
            (prod.storeId === targetWarehouseStore.id ? prod.storeStock || 0 : 0)
        );
        const diff = Number((safeNewQty - prevQty).toFixed(4));
        if (Math.abs(diff) <= 0.0001 && prevQty >= 0) continue;

        nextStoreStocks[targetWarehouseStore.id] = safeNewQty;

        const nextStoreDetails = { ...(prod.storeDetails || {}) };
        const prevDet = nextStoreDetails[targetWarehouseStore.id];
        const unitBuy = prevDet?.unitPurchasePrice ?? prod.purchasePrice ?? 0;
        const unitSell = prevDet?.unitSellingPrice ?? prod.sellingPrice ?? 0;
        nextStoreDetails[targetWarehouseStore.id] = {
          ...prevDet,
          storeId: targetWarehouseStore.id,
          storeName: targetWarehouseStore.name,
          quantity: safeNewQty,
          unitPurchasePrice: unitBuy,
          unitSellingPrice: unitSell,
          importedPurchaseValue: Number((safeNewQty * unitBuy).toFixed(2)),
          importedSaleValue: Number((safeNewQty * unitSell).toFixed(2)),
          importedPotentialProfit: Number((safeNewQty * (unitSell - unitBuy)).toFixed(2)),
        };

        let totalWarehouse = 0;
        let primaryStoreId: string | undefined;
        let maxQty = -1;
        for (const [sid, q] of Object.entries(nextStoreStocks)) {
          if (!warehouseStoreIds.has(sid)) continue;
          const clean = Math.max(0, Number(q || 0));
          totalWarehouse += clean;
          if (clean > maxQty) {
            maxQty = clean;
            primaryStoreId = sid;
          }
        }

        const updatedProduct: Product = {
          ...prod,
          storeId: prod.storeId || primaryStoreId || targetWarehouseStore.id,
          storeStock: Number(totalWarehouse.toFixed(4)),
          storeStocks: nextStoreStocks,
          storeDetails: nextStoreDetails,
          updatedAt: now,
        };
        allProducts[idx] = updatedProduct;

        const movement: import('../types').InventoryMovement = {
          id: generateUUID(),
          shopId: prod.shopId,
          shopName: shop.name,
          storeId: targetWarehouseStore.id,
          productId: prod.id,
          productName: prod.name,
          previousQty: prevQty,
          changeQty: diff,
          newQty: safeNewQty,
          type: 'CORRECTION',
          costValue: Number((Math.abs(diff) * (prod.purchasePrice || 0)).toFixed(2)),
          reason: cleanReasonNote
            ? `[STOCK_MODIFICATION_IMPORT] ${cleanReasonNote} [${targetWarehouseStore.name}]`
            : `[STOCK_MODIFICATION_IMPORT] Stock rewritten via Excel (${prevQty} → ${safeNewQty}) [${targetWarehouseStore.name}]`,
          userId: currentUser.id,
          userName: currentUser.name,
          createdAt: now,
        };
        newMovements.push(movement);

        cloudOps.push({
          id: generateUUID(),
          operation: 'STOCK_ADJUSTMENT',
          entityType: 'INVENTORY',
          entityId: movement.id,
          payload: {
            ...movement,
            storeName: targetWarehouseStore.name,
            adjustmentMode: 'SET',
            storeDetails: nextStoreDetails,
          },
        });
      } else {
        const prevQty = Number(prod.currentStock || 0);
        const diff = Number((safeNewQty - prevQty).toFixed(4));
        if (Math.abs(diff) <= 0.0001 && prevQty >= 0) continue;

        let nextStoreStocks = prod.storeStocks ? { ...prod.storeStocks } : undefined;
        let nextStoreDetails = prod.storeDetails ? { ...prod.storeDetails } : undefined;

        for (const fl of shopFloorStores) {
          if (nextStoreStocks && fl.id in nextStoreStocks) {
            nextStoreStocks[fl.id] = safeNewQty;
          }
          if (nextStoreDetails && fl.id in nextStoreDetails) {
            const prevFloorDetail = nextStoreDetails[fl.id];
            const unitBuy = prevFloorDetail.unitPurchasePrice ?? prod.purchasePrice ?? 0;
            const unitSell = prevFloorDetail.unitSellingPrice ?? prod.sellingPrice ?? 0;
            nextStoreDetails[fl.id] = {
              ...prevFloorDetail,
              storeId: fl.id,
              storeName: fl.name,
              quantity: safeNewQty,
              ...(prevFloorDetail.importedPurchaseValue !== undefined
                ? { importedPurchaseValue: Number((safeNewQty * unitBuy).toFixed(2)) }
                : {}),
              ...(prevFloorDetail.importedSaleValue !== undefined
                ? { importedSaleValue: Number((safeNewQty * unitSell).toFixed(2)) }
                : {}),
              ...(prevFloorDetail.importedPotentialProfit !== undefined
                ? { importedPotentialProfit: Number((safeNewQty * (unitSell - unitBuy)).toFixed(2)) }
                : {}),
            };
          }
        }

        const updatedProduct: Product = {
          ...prod,
          currentStock: safeNewQty,
          ...(nextStoreStocks ? { storeStocks: nextStoreStocks } : {}),
          ...(nextStoreDetails ? { storeDetails: nextStoreDetails } : {}),
          updatedAt: now,
        };
        allProducts[idx] = updatedProduct;

        const movement: import('../types').InventoryMovement = {
          id: generateUUID(),
          shopId: prod.shopId,
          shopName: shop.name,
          productId: prod.id,
          productName: prod.name,
          previousQty: prevQty,
          changeQty: diff,
          newQty: safeNewQty,
          type: 'CORRECTION',
          costValue: Number((Math.abs(diff) * (prod.purchasePrice || 0)).toFixed(2)),
          reason: cleanReasonNote
            ? `[STOCK_MODIFICATION_IMPORT] ${cleanReasonNote}`
            : `[STOCK_MODIFICATION_IMPORT] Stock rewritten via Excel (${prevQty} → ${safeNewQty})`,
          userId: currentUser.id,
          userName: currentUser.name,
          createdAt: now,
        };
        newMovements.push(movement);

        cloudOps.push({
          id: generateUUID(),
          operation: 'STOCK_ADJUSTMENT',
          entityType: 'INVENTORY',
          entityId: movement.id,
          payload: {
            ...movement,
            adjustmentMode: 'SET',
          },
        });
      }

      if ((i + 1) % 40 === 0 || i === totalRows - 1) {
        const pct = totalRows > 0 ? Math.min(92, Math.round(((i + 1) / totalRows) * 85) + 5) : 92;
        onProgress?.({
          stage: 'SAVING',
          percent: pct,
          processedRows: i + 1,
          totalRows,
          message: `Preparing ${i + 1} of ${totalRows.toLocaleString()} stock rewrite(s)...`,
        });
        await yieldToMain();
      }
    }

    if (cloudOps.length > 0) {
      onProgress?.({
        stage: 'SAVING',
        percent: 95,
        processedRows: totalRows,
        totalRows,
        message: `Rewriting ${cloudOps.length.toLocaleString()} product stock(s) in cloud database...`,
      });

      const commitRes = await SyncService.commitOperations(cloudOps);
      if (!commitRes.success) {
        return {
          success: false,
          updated: 0,
          errors: [commitRes.error || 'Failed to save stock modifications to cloud database.'],
        };
      }

      db.saveProducts(allProducts);
      if (newMovements.length > 0) {
        db.saveMovements([...newMovements.reverse(), ...existingMovements]);
      }

      const locLabel = targetWarehouseStore ? targetWarehouseStore.name : `Shop Floor (${shop.name})`;
      db.addImportHistory({
        id: generateUUID(),
        fileName: 'Stock Modification Import',
        dataType: 'PRODUCTS',
        totalRecords: rows.length,
        successCount: newMovements.length,
        failedCount: errors.length,
        createdCount: 0,
        updatedCount: newMovements.length,
        importedByUserId: currentUser.id,
        importedByName: currentUser.name,
        createdAt: now,
        notes: `Stock rewritten in ${locLabel}${cleanReasonNote ? ` — ${cleanReasonNote}` : ''}`,
      });
    }

    onProgress?.({
      stage: 'DONE',
      percent: 100,
      processedRows: totalRows,
      totalRows,
      message: `Completed: ${newMovements.length.toLocaleString()} product stock(s) rewritten.`,
    });

    return {
      success: errors.length === 0,
      updated: newMovements.length,
      errors,
    };
  }
}

