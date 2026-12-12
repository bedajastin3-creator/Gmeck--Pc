// src/services/cloudflareApi.ts
import { PersistentCacheService } from './persistentCacheService';

export interface CloudflareApiConfig {
  baseUrl: string;
  deviceId: string;
}

export class CloudflareApi {
  private static config: CloudflareApiConfig = {
    baseUrl: 'https://gmeck.sonkosound.store',
    deviceId: '',
  };

  private static token: string | null = localStorage.getItem('omnibiz_auth_token');

  // ==========================================
  // CONFIGURATION METHODS
  // ==========================================
  public static setBaseUrl(url: string): void {
    this.config.baseUrl = url;
  }

  public static getBaseUrl(): string {
    return this.config.baseUrl;
  }

  public static getR2BaseUrl(): string {
    return 'https://m.gmeck.sonkosound.store';
  }

  public static setToken(token: string): void {
    this.token = token;
    localStorage.setItem('omnibiz_auth_token', token);
  }

  public static getToken(): string | null {
    return this.token;
  }

  public static clearToken(): void {
    this.token = null;
    localStorage.removeItem('omnibiz_auth_token');
  }

  public static getDeviceId(): string {
    if (!this.config.deviceId) {
      const stored = localStorage.getItem('omnibiz_device_id');
      if (stored) {
        this.config.deviceId = stored;
      } else {
        this.config.deviceId = `device_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        localStorage.setItem('omnibiz_device_id', this.config.deviceId);
      }
    }
    return this.config.deviceId;
  }

  public static readonly OFFLINE_ERROR_MESSAGE =
    'No internet connection. Please check your network and try again.';

  private static connectionListeners = new Set<(online: boolean) => void>();

  public static onConnectionChange(listener: (online: boolean) => void): () => void {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  private static notifyConnection(online: boolean): void {
    this.connectionListeners.forEach(fn => {
      try {
        fn(online);
      } catch {
        // ignore listener error
      }
    });
  }

  public static isNetworkError(err: any): boolean {
    if (!this.isOnline()) return true;
    const msg = String(err?.message || err || '').toLowerCase();
    return (
      err?.name === 'TypeError' ||
      msg.includes('offline') ||
      msg.includes('no internet') ||
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('network error') ||
      msg.includes('load failed') ||
      msg.includes('err_internet_disconnected') ||
      msg.includes('cannot reach cloud')
    );
  }

  public static formatError(err: any, fallback: string = 'Request failed'): string {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return this.OFFLINE_ERROR_MESSAGE;
    }
    if (this.isNetworkError(err)) {
      return 'Connection hiccup reaching server. Please try again.';
    }
    return err?.message || fallback;
  }

  private static lastVerifiedOnlineAt = 0;
  private static probeOverrideOnlineUntil = 0;
  private static activeHealthProbe: Promise<boolean> | null = null;
  private static healthProbeSeq = 0;

  public static wasRecentlyVerifiedOnline(withinMs: number = 3000): boolean {
    return Date.now() - this.lastVerifiedOnlineAt < withinMs;
  }

  public static markOnlineVerified(): void {
    const now = Date.now();
    this.lastVerifiedOnlineAt = now;
    this.probeOverrideOnlineUntil = now + 60000;
  }

  public static clearOnlineVerification(): void {
    this.lastVerifiedOnlineAt = 0;
    this.probeOverrideOnlineUntil = 0;
  }

  public static isOnline(): boolean {
    if (Date.now() < this.probeOverrideOnlineUntil) {
      return true;
    }
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  private static handleTransportFailure(isTimeoutOrAbort: boolean = false): void {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.clearOnlineVerification();
      this.notifyConnection(false);
      return;
    }
    // Browser reports online: do not flip UI offline on a transient timeout or socket hiccup.
    // Silently refresh health status in the background.
    void this.checkConnection(isTimeoutOrAbort ? 5000 : 4000, {
      bypassNavigatorCheck: true,
      silentFail: true,
      forceFresh: true,
    });
  }

  // ==========================================
  // CORE REQUEST METHOD
  // ==========================================
  private static async request<T = any>(
    endpoint: string,
    options: RequestInit = {},
    timeoutMs: number = 20000
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Device-ID': this.getDeviceId(),
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...(options.headers as Record<string, string> | undefined),
    };

    const controller =
      !options.signal && typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && timeoutMs > 0
        ? window.setTimeout(() => controller.abort(), timeoutMs)
        : undefined;

    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}/api${endpoint}`, {
        cache: 'no-store',
        ...options,
        headers,
        signal: options.signal || controller?.signal,
      });
    } catch (err: any) {
      const isTimeoutOrAbort = err?.name === 'AbortError';
      this.handleTransportFailure(isTimeoutOrAbort);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error(this.OFFLINE_ERROR_MESSAGE);
      }
      if (isTimeoutOrAbort) {
        throw new Error('Server request took too long to respond. Please try again.');
      }
      throw new Error('Temporary connection issue reaching server. Please try again.');
    } finally {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    }

    this.markOnlineVerified();
    this.notifyConnection(true);

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Unknown error' }));
      const err: any = new Error(error?.error || `API Error: ${response.status}`);
      err.status = response.status;
      err.code = error?.code;
      throw err;
    }

    return await response.json();
  }

  // ==========================================
  // HEALTH CHECK
  // ==========================================
  public static async checkConnection(
    timeoutMs: number = 4000,
    options?: { bypassNavigatorCheck?: boolean; silentFail?: boolean; forceFresh?: boolean }
  ): Promise<boolean> {
    const bypassNav = options?.bypassNavigatorCheck ?? false;
    const silentFail = options?.silentFail ?? true;
    const forceFresh = options?.forceFresh ?? false;

    if (!bypassNav && typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (!silentFail) {
        this.notifyConnection(false);
      }
      return false;
    }

    if (this.activeHealthProbe && !forceFresh) {
      return this.activeHealthProbe;
    }

    const seq = ++this.healthProbeSeq;
    const probe = (async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller
        ? window.setTimeout(() => controller.abort(), timeoutMs)
        : undefined;
      try {
        // Keep GET /api/health as a CORS-simple request (no custom headers) so browser skips OPTIONS preflight
        const response = await fetch(`${this.config.baseUrl}/api/health`, {
          method: 'GET',
          cache: 'no-store',
          signal: controller?.signal,
        });
        const ok = response.ok;
        if (ok) {
          this.markOnlineVerified();
          this.notifyConnection(true);
        } else if (
          seq === this.healthProbeSeq &&
          typeof navigator !== 'undefined' &&
          navigator.onLine === false &&
          !silentFail
        ) {
          this.clearOnlineVerification();
          this.notifyConnection(false);
        }
        return ok;
      } catch {
        if (
          seq === this.healthProbeSeq &&
          typeof navigator !== 'undefined' &&
          navigator.onLine === false &&
          !silentFail
        ) {
          this.clearOnlineVerification();
          this.notifyConnection(false);
        }
        return false;
      } finally {
        if (timer !== undefined) {
          window.clearTimeout(timer);
        }
        if (this.activeHealthProbe === probe) {
          this.activeHealthProbe = null;
        }
      }
    })();

    this.activeHealthProbe = probe;
    return probe;
  }

  // ==========================================
  // AUTH ENDPOINTS
  // ==========================================
  public static async login(username: string, password: string): Promise<any> {
    return this.request('/login', {
      method: 'POST',
      body: JSON.stringify({ username: username.trim(), password }),
    });
  }

  public static async logout(userId: string): Promise<any> {
    return this.request('/logout', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  }

  private static activePullRequests = new Map<string, Promise<any>>();

  // ==========================================
  // SYNC ENDPOINTS
  // ==========================================
  public static async pushSync(operations: any[]): Promise<{
    success: boolean;
    processedCount?: number;
    failedCount?: number;
    results?: any[];
    errors?: any[];
    error?: string;
    previousRevision?: number;
    revision?: number;
    serverTime?: string;
  }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Device-ID': this.getDeviceId(),
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    };

    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}/api/sync/push`, {
        method: 'POST',
        cache: 'no-store',
        headers,
        body: JSON.stringify({
          deviceId: this.getDeviceId(),
          operations,
        }),
      });
    } catch {
      this.handleTransportFailure(false);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error(this.OFFLINE_ERROR_MESSAGE);
      }
      throw new Error('Could not reach cloud server. Please try again.');
    }

    this.markOnlineVerified();
    this.notifyConnection(true);

    const data = await response.json().catch(() => null);

    if (data?.success && typeof data?.revision === 'number') {
      PersistentCacheService.adoptPushRevision(
        data.previousRevision,
        data.revision,
        data.serverTime
      );
    }

    // /api/sync/push returns 200 (all ok), 207 (partial), or 400 (all failed with per-item errors[]).
    // Preserve structured results/errors so SyncService can reconcile each operation accurately.
    if (data && (Array.isArray(data.results) || Array.isArray(data.errors))) {
      return data;
    }

    if (!response.ok) {
      throw new Error(data?.error || `API Error: ${response.status}`);
    }

    return data || { success: false, errors: [{ error: 'Empty sync response' }] };
  }

  public static async pullSync(
    since?: string,
    shopId?: string,
    revision?: number,
    forceFull?: boolean
  ): Promise<any> {
    const params = new URLSearchParams();
    if (!forceFull && since) params.append('since', since);
    if (shopId && shopId !== 'ALL') params.append('shopId', shopId);
    if (!forceFull && typeof revision === 'number' && revision > 0) {
      params.append('revision', String(revision));
    }
    if (forceFull) params.append('full', '1');
    const qs = params.toString();
    const endpoint = qs ? `/sync/pull?${qs}` : '/sync/pull';

    const existing = this.activePullRequests.get(endpoint);
    if (existing) return existing;

    const reqPromise = this.request(endpoint, {}, 35000).finally(() => {
      if (this.activePullRequests.get(endpoint) === reqPromise) {
        this.activePullRequests.delete(endpoint);
      }
    });
    this.activePullRequests.set(endpoint, reqPromise);
    return reqPromise;
  }

  // ==========================================
  // SHOPS ENDPOINTS
  // ==========================================
  public static async getShops(status?: string): Promise<any> {
    const params = new URLSearchParams();
    if (status) params.append('status', status);
    return this.request(`/shops?${params}`);
  }

  public static async createShop(shop: any): Promise<any> {
    return this.request('/shops', {
      method: 'POST',
      body: JSON.stringify(shop),
    });
  }

  public static async updateShop(id: string, shop: any): Promise<any> {
    return this.request(`/shops/${id}`, {
      method: 'PUT',
      body: JSON.stringify(shop),
    });
  }

  public static async getShop(id: string): Promise<any> {
    return this.request(`/shops/${id}`);
  }

  public static async deleteShop(id: string): Promise<any> {
    return this.request(`/shops/${id}`, {
      method: 'DELETE',
    });
  }

  // ==========================================
  // STORES (WAREHOUSES) ENDPOINTS
  // ==========================================
  public static async getStores(filters?: {
    shopId?: string;
    status?: string;
  }): Promise<any[]> {
    const params = new URLSearchParams();
    if (filters?.shopId && filters.shopId !== 'ALL') {
      params.append('shopId', filters.shopId);
    }
    if (filters?.status && filters.status !== 'ALL') {
      params.append('status', filters.status);
    }
    const qs = params.toString();
    const res = await this.request<any>(qs ? `/stores?${qs}` : '/stores');
    if (Array.isArray(res)) return res;
    if (res && Array.isArray(res.stores)) return res.stores;
    if (res && Array.isArray(res.data)) return res.data;
    return [];
  }

  public static async getStore(id: string): Promise<any> {
    return this.request(`/stores/${id}`);
  }

  public static async createStore(store: any): Promise<any> {
    return this.request('/stores', {
      method: 'POST',
      body: JSON.stringify(store),
    });
  }

  public static async updateStore(id: string, store: any): Promise<any> {
    return this.request(`/stores/${id}`, {
      method: 'PUT',
      body: JSON.stringify(store),
    });
  }

  public static async deleteStore(id: string): Promise<any> {
    return this.request(`/stores/${id}`, {
      method: 'DELETE',
    });
  }

  // ==========================================
  // PRODUCTS ENDPOINTS
  // ==========================================
  public static async getProducts(filters?: {
    shopId?: string;
    status?: string;
    categoryId?: string;
    search?: string;
  }): Promise<any> {
    const params = new URLSearchParams();
    if (filters?.shopId) params.append('shopId', filters.shopId);
    if (filters?.status) params.append('status', filters.status);
    if (filters?.categoryId) params.append('categoryId', filters.categoryId);
    if (filters?.search) params.append('search', filters.search);
    return this.request(`/products?${params}`);
  }

  public static async createProduct(product: any): Promise<any> {
    return this.request('/products', {
      method: 'POST',
      body: JSON.stringify(product),
    });
  }

  public static async updateProduct(id: string, product: any): Promise<any> {
    return this.request(`/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify(product),
    });
  }

  public static async getProduct(id: string): Promise<any> {
    return this.request(`/products/${id}`);
  }

  // ==========================================
  // CATEGORIES ENDPOINTS
  // ==========================================
  public static async getCategories(shopId?: string): Promise<any> {
    const params = new URLSearchParams();
    if (shopId) params.append('shopId', shopId);
    return this.request(`/categories?${params}`);
  }

  public static async createCategory(category: any): Promise<any> {
    return this.request('/categories', {
      method: 'POST',
      body: JSON.stringify(category),
    });
  }

  // ==========================================
  // SALES ENDPOINTS
  // ==========================================
  public static async getSales(filters?: {
    shopId?: string;
    sellerId?: string;
    status?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
  }): Promise<any> {
    const params = new URLSearchParams();
    if (filters?.shopId) params.append('shopId', filters.shopId);
    if (filters?.sellerId) params.append('sellerId', filters.sellerId);
    if (filters?.status) params.append('status', filters.status);
    if (filters?.startDate) params.append('startDate', filters.startDate);
    if (filters?.endDate) params.append('endDate', filters.endDate);
    if (filters?.search) params.append('search', filters.search);
    return this.request(`/sales?${params}`);
  }

  public static async createSale(sale: any): Promise<any> {
    return this.request('/sales', {
      method: 'POST',
      body: JSON.stringify(sale),
    });
  }

  public static async updateSale(id: string, sale: any): Promise<any> {
    return this.request(`/sales/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(sale),
    });
  }

  public static async voidSale(id: string, voidReason: string, voidedBy: string): Promise<any> {
    return this.request(`/sales/${encodeURIComponent(id)}/void`, {
      method: 'POST',
      body: JSON.stringify({ voidReason, voidedBy }),
    });
  }

  // ==========================================
  // PURCHASES ENDPOINTS
  // ==========================================
  public static async getPurchases(shopId?: string): Promise<any> {
    const params = new URLSearchParams();
    if (shopId) params.append('shopId', shopId);
    return this.request(`/purchases?${params}`);
  }

  public static async createPurchase(purchase: any): Promise<any> {
    return this.request('/purchases', {
      method: 'POST',
      body: JSON.stringify(purchase),
    });
  }

  public static async updatePurchase(id: string, purchase: any): Promise<any> {
    return this.request(`/purchases/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(purchase),
    });
  }

  public static async deletePurchase(id: string): Promise<any> {
    return this.request(`/purchases/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  // ==========================================
  // EXPENSES ENDPOINTS
  // ==========================================
  public static async getExpenses(shopId?: string, category?: string): Promise<any> {
    const params = new URLSearchParams();
    if (shopId) params.append('shopId', shopId);
    if (category) params.append('category', category);
    return this.request(`/expenses?${params}`);
  }

  public static async createExpense(expense: any): Promise<any> {
    return this.request('/expenses', {
      method: 'POST',
      body: JSON.stringify(expense),
    });
  }

  public static async updateExpense(id: string, expense: any): Promise<any> {
    return this.request(`/expenses/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(expense),
    });
  }

  public static async deleteExpense(id: string): Promise<any> {
    return this.request(`/expenses/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  // ==========================================
  // INVENTORY ENDPOINTS
  // ==========================================
  public static async getMovements(productId?: string, shopId?: string): Promise<any> {
    const params = new URLSearchParams();
    if (productId) params.append('productId', productId);
    if (shopId) params.append('shopId', shopId);
    return this.request(`/inventory/movements?${params}`);
  }

  public static async createMovement(movement: any): Promise<any> {
    return this.request('/inventory/movements', {
      method: 'POST',
      body: JSON.stringify(movement),
    });
  }

  public static async getValuation(shopId?: string): Promise<any> {
    const params = new URLSearchParams();
    if (shopId) params.append('shopId', shopId);
    return this.request(`/inventory/valuation?${params}`);
  }

  // ==========================================
  // STOCK TRANSFERS & PRODUCT AUDITS (PC + MOBILE SHARED)
  // ==========================================
  public static async getStockTransfers(shopId?: string): Promise<any[]> {
    const params = new URLSearchParams();
    if (shopId && shopId !== 'ALL') params.append('shopId', shopId);
    const qs = params.toString();
    const res = await this.request<any>(qs ? `/stock-transfers?${qs}` : '/stock-transfers');
    if (Array.isArray(res)) return res;
    if (res && Array.isArray(res.transfers)) return res.transfers;
    if (res && Array.isArray(res.data)) return res.data;
    return [];
  }

  public static async upsertStockTransfer(transfer: any): Promise<any> {
    return this.pushSync([
      {
        id: `op_transfer_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        operation: 'UPSERT_STOCK_TRANSFER',
        entityType: 'STOCK_TRANSFER',
        entityId: transfer.id,
        payload: transfer,
      },
    ]);
  }

  public static async deleteStockTransfer(id: string): Promise<any> {
    return this.pushSync([
      {
        id: `op_del_transfer_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        operation: 'DELETE_STOCK_TRANSFER',
        entityType: 'STOCK_TRANSFER',
        entityId: id,
        payload: { id },
      },
    ]);
  }

  public static async createProductAuditLog(audit: any): Promise<any> {
    return this.pushSync([
      {
        id: `op_audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        operation: 'CREATE_PRODUCT_AUDIT',
        entityType: 'PRODUCT_AUDIT',
        entityId: audit.id || audit.productId || `audit_${Date.now()}`,
        payload: audit,
      },
    ]);
  }

  // ==========================================
  // DEBTS ENDPOINTS
  // ==========================================
  public static async getDebts(type?: string, status?: string): Promise<any> {
    const params = new URLSearchParams();
    if (type) params.append('type', type);
    if (status) params.append('status', status);
    return this.request(`/debts?${params}`);
  }

  public static async createDebt(debt: any): Promise<any> {
    return this.request('/debts', {
      method: 'POST',
      body: JSON.stringify(debt),
    });
  }

  public static async addDebtPayment(debtId: string, payment: any): Promise<any> {
    return this.request(`/debts/${debtId}/payments`, {
      method: 'POST',
      body: JSON.stringify(payment),
    });
  }

  // ==========================================
  // NOTIFICATIONS ENDPOINTS
  // ==========================================
  public static async getNotifications(userId: string, role: string): Promise<any> {
    const params = new URLSearchParams();
    params.append('userId', userId);
    params.append('role', role);
    return this.request(`/notifications?${params}`);
  }

  public static async createNotification(notification: any): Promise<any> {
    return this.request('/notifications', {
      method: 'POST',
      body: JSON.stringify(notification),
    });
  }

  public static async markNotificationRead(notificationId: string, userId: string): Promise<any> {
    return this.request('/notifications/read', {
      method: 'POST',
      body: JSON.stringify({ notificationId, userId }),
    });
  }

  // ==========================================
  // SETTINGS ENDPOINTS
  // ==========================================
  public static async getSettings(): Promise<any> {
    return this.request('/settings');
  }

  public static async updateSettings(settings: any): Promise<any> {
    return this.request('/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  }

  // ==========================================
  // R2 FILE OPERATIONS
  // ==========================================
  public static async uploadImage(
    file: Blob | File,
    type: string,
    entityId: string,
    imageOrder: number = 0
  ): Promise<any> {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('type', type);
    formData.append('entityId', entityId);
    formData.append('imageOrder', imageOrder.toString());

    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}/api/r2/upload`, {
        method: 'POST',
        headers: {
          'X-Device-ID': this.getDeviceId(),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: formData,
      });
    } catch {
      this.handleTransportFailure(false);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error(this.OFFLINE_ERROR_MESSAGE);
      }
      throw new Error('Image upload connection interrupted. Please try again.');
    }

    this.markOnlineVerified();
    this.notifyConnection(true);

    if (!response.ok) {
      throw new Error(`Upload failed: ${response.status}`);
    }

    const result = await response.json();
    const r2Base = this.getR2BaseUrl();
    if (result.key && (!result.url || !String(result.url).startsWith(r2Base))) {
      result.url = `${r2Base}/${result.key}`;
    }
    return result;
  }

  public static async uploadFile(file: Blob | File, productId: string, imageOrder: number): Promise<any> {
    return this.uploadImage(file, 'product', productId, imageOrder);
  }

  public static async uploadCustomerPhoto(
    file: Blob | File,
    recordId: string,
    imageOrder: number
  ): Promise<{ success: boolean; key: string; url: string; size?: number; mimeType?: string }> {
    return this.uploadImage(file, 'customer_record', recordId, imageOrder);
  }

  // ==========================================
  // CUSTOMER RECORDS ENDPOINTS
  // ==========================================
  public static async getCustomerRecords(search?: string, limit: number = 100): Promise<any[]> {
    const params = new URLSearchParams();
    if (search?.trim()) params.set('search', search.trim());
    params.set('limit', String(limit));
    const result = await this.request<{ success?: boolean; records?: any[] }>(
      `/customer-records?${params.toString()}`
    );
    return result.records || [];
  }

  public static async createCustomerRecord(record: {
    id?: string;
    customerName: string;
    phoneNumber: string;
    imageUrls: string[];
    imei?: string;
    saleId?: string;
    receiptNumber?: string;
    shopId?: string;
    shopName?: string;
    saleDate?: string;
    items?: any[];
    createdAt?: string;
  }): Promise<{ success: boolean; record?: any; error?: string }> {
    return this.request('/customer-records', {
      method: 'POST',
      body: JSON.stringify(record),
    });
  }

  public static async updateCustomerRecord(
    id: string,
    record: {
      customerName?: string;
      phoneNumber?: string;
      imageUrls?: string[];
      imei?: string | null;
    }
  ): Promise<{ success: boolean; record?: any; error?: string }> {
    return this.request(`/customer-records/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(record),
    });
  }

  public static async deleteCustomerRecord(id: string): Promise<{ success: boolean; id?: string }> {
    return this.request(`/customer-records/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  public static async uploadBackup(backupFile: Blob | File): Promise<any> {
    const formData = new FormData();
    formData.append('backup', backupFile);

    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}/api/r2/backup`, {
        method: 'POST',
        headers: {
          'X-Device-ID': this.getDeviceId(),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: formData,
      });
    } catch {
      this.handleTransportFailure(false);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error(this.OFFLINE_ERROR_MESSAGE);
      }
      throw new Error('Backup upload connection interrupted. Please try again.');
    }

    this.markOnlineVerified();
    this.notifyConnection(true);

    if (!response.ok) {
      throw new Error(`Backup upload failed: ${response.status}`);
    }

    return await response.json();
  }

  public static getFileUrl(key: string): string {
    return `https://m.gmeck.sonkosound.store/${key}`;
  }

  public static async deleteFile(key: string): Promise<any> {
    return this.request(`/r2/files/${key}`, { method: 'DELETE' });
  }

  public static async listBackups(): Promise<any[]> {
    const result = await this.request<{ backups?: any[] }>('/r2/backups');
    return result.backups || [];
  }
}
