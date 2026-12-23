// src/services/persistentCacheService.ts
// Persistent IndexedDB cache for all seen & locally created business records.
// Eliminates redundant full-database reads across sessions, tabs, and views:
// once data is loaded or created, it stays cached locally forever and only
// incremental deltas (since last server cursor/revision) are fetched.

import { DatabaseState, db } from '../db/storage';

const IDB_NAME = 'diocres_pos_persistent_cache_v1';
const IDB_VERSION = 1;
const IDB_STORE = 'kv';
const META_LOCAL_STORAGE_KEY = 'diocres_cache_sync_meta_v1';
const META_IDB_KEY = 'sync_meta';

const PERSISTENT_KEYS = [
  'shops',
  'stores',
  'users',
  'categories',
  'products',
  'sales',
  'purchases',
  'purchaseReturns',
  'saleReturns',
  'expenses',
  'movements',
  'settings',
  'debts',
  'saleEditRequests',
  'stockTransfers',
  'customerRecords',
  'productAuditLogs',
] as const;

type PersistentCollectionKey = (typeof PERSISTENT_KEYS)[number];

export interface CacheSyncMetadata {
  version: 1;
  lastSyncedAt: string | null;
  lastRevision: number | null;
  lastFullSyncAt: string | null;
  updatedAt: string;
}

const DEFAULT_META: CacheSyncMetadata = {
  version: 1,
  lastSyncedAt: null,
  lastRevision: null,
  lastFullSyncAt: null,
  updatedAt: '',
};

export class PersistentCacheService {
  private static dbPromise: Promise<IDBDatabase | null> | null = null;
  private static hydratePromise: Promise<boolean> | null = null;
  private static isHydrated = false;
  private static isHydratingNow = false;
  private static attached = false;
  private static persistTimer: number | null = null;
  private static lastPersistedRefs: Partial<Record<PersistentCollectionKey, unknown>> = {};
  private static metaCache: CacheSyncMetadata | null = null;

  private static openIdb(): Promise<IDBDatabase | null> {
    if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise(resolve => {
      try {
        const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const database = req.result;
          if (!database.objectStoreNames.contains(IDB_STORE)) {
            database.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => {
          const database = req.result;
          database.onversionchange = () => {
            database.close();
            this.dbPromise = null;
          };
          resolve(database);
        };
        req.onerror = () => {
          this.dbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          resolve(null);
        };
      } catch {
        this.dbPromise = null;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  public static getSyncMeta(): CacheSyncMetadata {
    if (this.metaCache) return this.metaCache;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = localStorage.getItem(META_LOCAL_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as CacheSyncMetadata;
          if (parsed && parsed.version === 1) {
            this.metaCache = parsed;
            return parsed;
          }
        }
      }
    } catch {
      // Ignore storage read failure
    }
    return { ...DEFAULT_META };
  }

  private static saveSyncMetaSync(meta: CacheSyncMetadata): void {
    this.metaCache = meta;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem(META_LOCAL_STORAGE_KEY, JSON.stringify(meta));
      }
    } catch {
      // Ignore storage write failure
    }
  }

  private static async writeMetaToIdb(meta: CacheSyncMetadata): Promise<void> {
    const idb = await this.openIdb();
    if (!idb) return;
    await new Promise<void>(resolve => {
      try {
        const tx = idb.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(meta, META_IDB_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /**
   * Returns a safe incremental `since` cursor (with a 2-second overlap window
   * so simultaneous writes on another device at the exact boundary are never missed).
   */
  public static getIncrementalSinceCursor(): string | undefined {
    const meta = this.getSyncMeta();
    if (!meta.lastSyncedAt) return undefined;
    const ms = Date.parse(meta.lastSyncedAt);
    if (!Number.isFinite(ms) || ms <= 0) return undefined;
    return new Date(Math.max(0, ms - 2000)).toISOString();
  }

  public static getLastRevision(): number | undefined {
    const meta = this.getSyncMeta();
    return typeof meta.lastRevision === 'number' && meta.lastRevision > 0
      ? meta.lastRevision
      : undefined;
  }

  public static hasCachedSnapshot(): boolean {
    if (this.isHydrated && db.isCloudLoaded()) return true;
    const meta = this.getSyncMeta();
    return Boolean(meta.lastSyncedAt);
  }

  /**
   * Hydrates MemoryDatabase from IndexedDB on startup so previously seen or
   * locally created data renders immediately without waiting for or reading from D1.
   */
  public static async hydrateMemoryDb(): Promise<boolean> {
    if (this.isHydrated && db.isCloudLoaded()) return true;
    if (this.hydratePromise) return this.hydratePromise;

    this.hydratePromise = (async () => {
      const idb = await this.openIdb();
      if (!idb) return false;

      try {
        const loaded = await new Promise<{
          snapshot: Partial<DatabaseState>;
          meta: CacheSyncMetadata | null;
        } | null>(resolve => {
          try {
            const tx = idb.transaction(IDB_STORE, 'readonly');
            const store = tx.objectStore(IDB_STORE);
            const snapshot: Partial<DatabaseState> = {};
            let meta: CacheSyncMetadata | null = null;
            let pending = PERSISTENT_KEYS.length + 1;

            const done = () => {
              pending -= 1;
              if (pending === 0) {
                resolve({ snapshot, meta });
              }
            };

            PERSISTENT_KEYS.forEach(key => {
              const req = store.get(`col_${key}`);
              req.onsuccess = () => {
                if (req.result !== undefined) {
                  (snapshot as any)[key] = req.result;
                }
                done();
              };
              req.onerror = () => done();
            });

            const metaReq = store.get(META_IDB_KEY);
            metaReq.onsuccess = () => {
              if (metaReq.result && typeof metaReq.result === 'object') {
                meta = metaReq.result as CacheSyncMetadata;
              }
              done();
            };
            metaReq.onerror = () => done();

            tx.onerror = () => resolve(null);
            tx.onabort = () => resolve(null);
          } catch {
            resolve(null);
          }
        });

        if (!loaded) return false;

        const { snapshot, meta } = loaded;
        const effectiveMeta = meta?.lastSyncedAt ? meta : this.getSyncMeta();
        if (meta?.lastSyncedAt) {
          this.saveSyncMetaSync(meta);
        }

        const hasEntityData =
          (Array.isArray(snapshot.users) && snapshot.users.length > 0) ||
          (Array.isArray(snapshot.shops) && snapshot.shops.length > 0) ||
          (Array.isArray(snapshot.products) && snapshot.products.length > 0) ||
          (Array.isArray(snapshot.sales) && snapshot.sales.length > 0) ||
          Boolean(effectiveMeta?.lastSyncedAt);

        if (!hasEntityData) {
          return false;
        }

        this.isHydratingNow = true;
        try {
          db.hydrateFromCache(snapshot);
          const state = db.getState();
          PERSISTENT_KEYS.forEach(key => {
            this.lastPersistedRefs[key] = state[key];
          });
          this.isHydrated = true;
        } finally {
          this.isHydratingNow = false;
        }

        return true;
      } catch {
        return false;
      }
    })();

    try {
      return await this.hydratePromise;
    } finally {
      this.hydratePromise = null;
    }
  }

  /**
   * Persists only collections whose object/array reference changed since last IndexedDB write.
   * Ensures every user write (new sale, product, purchase, etc.) and every delta pull
   * is cached permanently with minimal overhead.
   */
  public static async persistDirtyCollections(forceAll: boolean = false): Promise<void> {
    if (!db.isCloudLoaded() && !forceAll) return;

    const idb = await this.openIdb();
    if (!idb) return;

    const state = db.getState();
    const changedEntries: Array<{ key: PersistentCollectionKey; value: unknown }> = [];

    for (const key of PERSISTENT_KEYS) {
      const val = state[key];
      if (val === undefined) continue;
      if (forceAll || this.lastPersistedRefs[key] !== val) {
        changedEntries.push({ key, value: val });
      }
    }

    if (changedEntries.length === 0) return;

    await new Promise<void>(resolve => {
      try {
        const tx = idb.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        for (const entry of changedEntries) {
          store.put(entry.value, `col_${entry.key}`);
        }
        tx.oncomplete = () => {
          for (const entry of changedEntries) {
            this.lastPersistedRefs[entry.key] = entry.value;
          }
          resolve();
        };
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public static schedulePersist(delayMs: number = 180): void {
    if (this.isHydratingNow || !db.isCloudLoaded()) return;
    if (typeof window === 'undefined') return;
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
    }
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      void this.persistDirtyCollections(false);
    }, delayMs);
  }

  public static flushNow(): void {
    if (typeof window !== 'undefined' && this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (db.isCloudLoaded()) {
      void this.persistDirtyCollections(false);
    }
  }

  /**
   * Subscribes once to MemoryDatabase so all writes and pulled updates are
   * cached automatically to IndexedDB.
   */
  public static attachToDatabase(): void {
    if (this.attached) return;
    this.attached = true;

    db.subscribe(() => {
      if (this.isHydratingNow) return;
      if (!db.isCloudLoaded()) return;
      this.schedulePersist(180);
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => {
        this.flushNow();
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.flushNow();
        }
      });
    }
  }

  public static async recordSyncSuccess(options: {
    serverTime?: string;
    revision?: number;
    isFullPull?: boolean;
  }): Promise<void> {
    const current = this.getSyncMeta();
    const nowIso = new Date().toISOString();
    const nextMeta: CacheSyncMetadata = {
      version: 1,
      lastSyncedAt: options.serverTime || current.lastSyncedAt || nowIso,
      lastRevision:
        typeof options.revision === 'number' && options.revision > 0
          ? options.revision
          : current.lastRevision,
      lastFullSyncAt: options.isFullPull ? nowIso : current.lastFullSyncAt,
      updatedAt: nowIso,
    };

    this.saveSyncMetaSync(nextMeta);
    await Promise.all([
      this.writeMetaToIdb(nextMeta),
      this.persistDirtyCollections(Boolean(options.isFullPull)),
    ]);
  }

  /**
   * When this device pushes mutations to D1 and no other device wrote in between
   * (previousRevision === our cached lastRevision), advance our local revision
   * immediately so the next background check sees unchanged=true instead of
   * re-fetching our own newly written rows.
   */
  public static adoptPushRevision(
    previousRevision?: number,
    nextRevision?: number,
    serverTime?: string
  ): void {
    if (
      typeof nextRevision !== 'number' ||
      nextRevision <= 0 ||
      typeof previousRevision !== 'number'
    ) {
      return;
    }
    const current = this.getSyncMeta();
    if (current.lastRevision && current.lastRevision === previousRevision) {
      const nowIso = new Date().toISOString();
      const nextMeta: CacheSyncMetadata = {
        ...current,
        lastRevision: nextRevision,
        lastSyncedAt: serverTime || current.lastSyncedAt || nowIso,
        updatedAt: nowIso,
      };
      this.saveSyncMetaSync(nextMeta);
      void this.writeMetaToIdb(nextMeta);
    }
  }

  public static async clearCache(): Promise<void> {
    if (typeof window !== 'undefined' && this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.lastPersistedRefs = {};
    this.isHydrated = false;
    this.metaCache = { ...DEFAULT_META };
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.removeItem(META_LOCAL_STORAGE_KEY);
      }
    } catch {
      // ignore
    }

    const idb = await this.openIdb();
    if (!idb) return;
    await new Promise<void>(resolve => {
      try {
        const tx = idb.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public static getCacheStats(): {
    hasCache: boolean;
    lastSyncedAt: string | null;
    lastRevision: number | null;
    lastFullSyncAt: string | null;
    totalCachedRecords: number;
  } {
    const meta = this.getSyncMeta();
    const s = db.getState();
    const totalCachedRecords =
      (s.shops?.length || 0) +
      (s.stores?.length || 0) +
      (s.users?.length || 0) +
      (s.categories?.length || 0) +
      (s.products?.length || 0) +
      (s.sales?.length || 0) +
      (s.purchases?.length || 0) +
      (s.purchaseReturns?.length || 0) +
      (s.saleReturns?.length || 0) +
      (s.expenses?.length || 0) +
      (s.movements?.length || 0) +
      (s.debts?.length || 0) +
      (s.saleEditRequests?.length || 0) +
      (s.stockTransfers?.length || 0) +
      (s.customerRecords?.length || 0) +
      (s.productAuditLogs?.length || 0);

    return {
      hasCache: Boolean(meta.lastSyncedAt),
      lastSyncedAt: meta.lastSyncedAt,
      lastRevision: meta.lastRevision,
      lastFullSyncAt: meta.lastFullSyncAt,
      totalCachedRecords,
    };
  }
}
