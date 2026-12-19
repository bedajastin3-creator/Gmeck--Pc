import React, { createContext, useContext, useEffect, useState, useMemo, useRef } from 'react';
import { db, DatabaseState } from '../db/storage';
import { AuthService } from '../services/authService';
import { SyncService, SyncState } from '../services/syncService';
import { CloudflareApi } from '../services/cloudflareApi';
import { User, Sale, ToastMessage, Shop } from '../types';
import { getColorOption } from '../utils/colors';
import { canUserSell, hasAdminAccess } from '../utils/permissions';
import { CachedHomeSnapshot, HomeCacheService } from '../services/homeCacheService';
import { PersistentCacheService } from '../services/persistentCacheService';
import {
  getAssistantTargets,
  sanitizeAssistantPrizeHistory,
  upsertAssistantPrizeHistory,
} from '../utils/assistantChallenge';
import { getLocalYMD } from '../utils/saleDate';
import {
  sanitizeCustomExpenseCategories,
  writeLocalCustomExpenseCategories,
} from '../utils/expenseCategories';

export type StoresSubTab = 'stores' | 'inventory' | 'transfer' | 'list' | 'transfer_view';
export type ShopsSubTab = 'list' | 'add';
export type InventoryFilter =
  | 'ALL'
  | 'SHOP'
  | 'STORE'
  | 'ADJUST'
  | 'ADJUSTMENT_LIST'
  | 'INVENTORY_AUDIT';
export type ProductsSubTab =
  | 'product_list'
  | 'add_product'
  | 'category_list'
  | 'add_category'
  | 'product_audit';
export type PurchasesSubTab = 'list' | 'add' | 'returns' | 'suppliers';
export type ExpensesSubTab = 'list' | 'add';
export type SellersSubTab = 'list' | 'add';

interface AppContextType {
  currentUser: User | null;
  dbState: DatabaseState;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  storesSubTab: StoresSubTab;
  setStoresSubTab: (subTab: StoresSubTab) => void;
  openStoresSubTab: (subTab: StoresSubTab) => void;
  storesNavTick: number;
  bumpStoresNavTick: () => void;
  shopsSubTab: ShopsSubTab;
  setShopsSubTab: (subTab: ShopsSubTab) => void;
  openShopsSubTab: (subTab: ShopsSubTab) => void;
  shopsNavTick: number;
  bumpShopsNavTick: () => void;
  inventoryFilter: InventoryFilter;
  setInventoryFilter: (filter: InventoryFilter) => void;
  openInventoryFilter: (filter: InventoryFilter) => void;
  inventoryNavTick: number;
  bumpInventoryNavTick: () => void;
  productsSubTab: ProductsSubTab;
  setProductsSubTab: (subTab: ProductsSubTab) => void;
  openProductsSubTab: (subTab: ProductsSubTab) => void;
  productsNavTick: number;
  bumpProductsNavTick: () => void;
  purchasesSubTab: PurchasesSubTab;
  setPurchasesSubTab: (subTab: PurchasesSubTab) => void;
  openPurchasesSubTab: (subTab: PurchasesSubTab) => void;
  purchasesNavTick: number;
  bumpPurchasesNavTick: () => void;
  expensesSubTab: ExpensesSubTab;
  setExpensesSubTab: (subTab: ExpensesSubTab) => void;
  openExpensesSubTab: (subTab: ExpensesSubTab) => void;
  expensesNavTick: number;
  bumpExpensesNavTick: () => void;
  sellersSubTab: SellersSubTab;
  setSellersSubTab: (subTab: SellersSubTab) => void;
  openSellersSubTab: (subTab: SellersSubTab) => void;
  sellersNavTick: number;
  bumpSellersNavTick: () => void;
  login: (user: User) => void;
  logout: () => void;
  refreshUser: () => void;
  // Shop context
  selectedShopId: string;
  setSelectedShopId: (shopId: string) => void;
  currentShop: Shop | null;
  availableShops: Shop[];
  // Toast notifications
  toasts: ToastMessage[];
  addToast: (toast: Omit<ToastMessage, 'id'>) => void;
  removeToast: (id: string) => void;
  // Receipt modal
  activeReceipt: Sale | null;
  showReceipt: (sale: Sale) => void;
  closeReceipt: () => void;
  // Online-only cloud state
  isOnline: boolean;
  isCloudLoaded: boolean;
  isInitialLoading: boolean;
  cloudError: string | null;
  cachedHome: CachedHomeSnapshot | null;
  retryConnection: () => Promise<boolean>;
  ensureOnlineAndRun: (action: () => void, offlineMessage?: string) => void;
  // Sync status
  syncStatus: { state: SyncState; pendingCount: number };
  triggerSync: () => Promise<void>;
  pullLatestNow: (
    force?: boolean,
    skipHealthCheck?: boolean,
    forceSupersede?: boolean,
    options?: { forceFull?: boolean }
  ) => Promise<boolean>;
  refreshStoresFromCloud: (force?: boolean) => Promise<{ success: boolean; error?: string }>;
  // Settings
  updateSettings: (settings: any) => Promise<{ success: boolean; error?: string }>;
  refreshSettingsFromCloud: () => Promise<boolean>;
  // Seller color theme
  sellerColor: ReturnType<typeof getColorOption>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(() => AuthService.getActiveUser());
  const [dbState, setDbState] = useState<DatabaseState>(() => db.getState());
  const [isOnline, setIsOnline] = useState<boolean>(() => CloudflareApi.isOnline());
  const [isCloudLoaded, setIsCloudLoaded] = useState<boolean>(() => db.isCloudLoaded());
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(() => !db.isCloudLoaded());
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [cachedHome, setCachedHome] = useState<CachedHomeSnapshot | null>(() => {
    const u = AuthService.getActiveUser();
    return u ? HomeCacheService.load(u.id) : null;
  });
  const [activeTab, setActiveTabState] = useState<string>(() => {
    const u = AuthService.getActiveUser();
    if (u && !hasAdminAccess(u)) {
      if (canUserSell(u)) return 'new_sale';
      const canExpense = Boolean(u.permissions?.canViewExpenses || u.permissions?.canRecordExpenses);
      return canExpense ? 'expenses' : 'settings';
    }
    return 'dashboard';
  });
  const [storesSubTab, setStoresSubTab] = useState<StoresSubTab>('stores');
  const [storesNavTick, setStoresNavTick] = useState<number>(0);
  const [shopsSubTab, setShopsSubTab] = useState<ShopsSubTab>('list');
  const [shopsNavTick, setShopsNavTick] = useState<number>(0);
  const [inventoryFilter, setInventoryFilter] = useState<InventoryFilter>('ALL');
  const [inventoryNavTick, setInventoryNavTick] = useState<number>(0);
  const [productsSubTab, setProductsSubTab] = useState<ProductsSubTab>('product_list');
  const [productsNavTick, setProductsNavTick] = useState<number>(0);
  const [purchasesSubTab, setPurchasesSubTab] = useState<PurchasesSubTab>('list');
  const [purchasesNavTick, setPurchasesNavTick] = useState<number>(0);
  const [expensesSubTab, setExpensesSubTab] = useState<ExpensesSubTab>('list');
  const [expensesNavTick, setExpensesNavTick] = useState<number>(0);
  const [sellersSubTab, setSellersSubTab] = useState<SellersSubTab>('list');
  const [sellersNavTick, setSellersNavTick] = useState<number>(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [activeReceipt, setActiveReceipt] = useState<Sale | null>(null);
  const [syncStatus, setSyncStatus] = useState(SyncService.getSyncStatus());
  const [selectedShopId, setSelectedShopIdState] = useState<string>(() => {
    const saved = localStorage.getItem('diocres_selected_shop_id');
    return saved || 'ALL';
  });

  const isPullingRef = useRef<boolean>(false);
  const pullGenerationRef = useRef<number>(0);
  const lastPullTimeRef = useRef<number>(0);
  const currentUserRef = useRef<User | null>(currentUser);
  const isOnlineRef = useRef<boolean>(isOnline);
  const activeTabRef = useRef<string>(activeTab);
  const purchasesSubTabRef = useRef<PurchasesSubTab>(purchasesSubTab);
  const storesSubTabRef = useRef<StoresSubTab>(storesSubTab);
  const PULL_INTERVAL = 120000; // 120 seconds between lightweight incremental delta checks
  const FOCUS_PULL_COOLDOWN = 45000; // 45 seconds cooldown on window focus
  const TAB_SWITCH_COOLDOWN = 45000; // 45 seconds cooldown when navigating tabs

  const isUserComposingWork = () =>
    (activeTabRef.current === 'purchases' && purchasesSubTabRef.current === 'add') ||
    (activeTabRef.current === 'stores' && storesSubTabRef.current === 'transfer');

  useEffect(() => {
    isOnlineRef.current = isOnline;
  }, [isOnline]);

  useEffect(() => {
    purchasesSubTabRef.current = purchasesSubTab;
  }, [purchasesSubTab]);

  useEffect(() => {
    storesSubTabRef.current = storesSubTab;
  }, [storesSubTab]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    currentUserRef.current = currentUser;
    if (currentUser && !hasAdminAccess(currentUser)) {
      const canSell = canUserSell(currentUser);
      const canExpense = Boolean(
        currentUser.permissions?.canViewExpenses || currentUser.permissions?.canRecordExpenses
      );
      setActiveTabState(prev => {
        if (prev === 'settings' || prev === 'assistant_ranking' || prev === 'prize_winners') return prev;
        if (prev === 'expenses' && canExpense) return prev;
        if (prev === 'new_sale' && canSell) return prev;
        if (canSell) return 'new_sale';
        if (canExpense) return 'expenses';
        return 'settings';
      });
    } else if (currentUser && hasAdminAccess(currentUser)) {
      setActiveTabState(prev => (prev === 'assistant_ranking' ? 'dashboard' : prev));
    }
  }, [currentUser]);

  const setActiveTab = (tab: string) => {
    if (!db.isCloudLoaded() && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      void pullCloudData(true, true);
    }
    if (currentUserRef.current && !hasAdminAccess(currentUserRef.current)) {
      const canSell = canUserSell(currentUserRef.current);
      if (tab === 'settings') {
        setActiveTabState('settings');
        return;
      }
      if (tab === 'assistant_ranking') {
        setActiveTabState('assistant_ranking');
        return;
      }
      if (tab === 'prize_winners') {
        setActiveTabState('prize_winners');
        return;
      }
      const canExpense = Boolean(
        currentUserRef.current.permissions?.canViewExpenses ||
          currentUserRef.current.permissions?.canRecordExpenses
      );
      if (tab === 'expenses' && canExpense) {
        setActiveTabState('expenses');
        return;
      }
      if (canSell) {
        setActiveTabState('new_sale');
      } else {
        setActiveTabState(canExpense ? 'expenses' : 'settings');
      }
      return;
    }
    if (tab === 'assistant_ranking') {
      setActiveTabState('dashboard');
      return;
    }
    setActiveTabState(tab);
  };

  const setSelectedShopId = (shopId: string) => {
    setSelectedShopIdState(shopId);
    localStorage.setItem('diocres_selected_shop_id', shopId);
  };

  // Available shops based on current user (uses cached Home shops when offline at startup)
  const availableShops = useMemo(() => {
    const allShops = db.isCloudLoaded()
      ? dbState.shops || []
      : cachedHome?.shops || dbState.shops || [];
    if (!currentUser) return allShops;

    if (currentUser.role === 'ADMIN') {
      return allShops;
    }

    const assigned = currentUser.assignedShopIds || [];
    return allShops.filter(s => s.status === 'ACTIVE' && assigned.includes(s.id));
  }, [dbState.shops, cachedHome?.shops, currentUser, isCloudLoaded]);

  // Current Shop entity
  const currentShop = useMemo(() => {
    if (selectedShopId === 'ALL') return null;
    const allShops = db.isCloudLoaded()
      ? dbState.shops || []
      : cachedHome?.shops || dbState.shops || [];
    return allShops.find(s => s.id === selectedShopId) || null;
  }, [dbState.shops, cachedHome?.shops, selectedShopId, isCloudLoaded]);

  const validateActiveUserAgainstCloud = (state: DatabaseState) => {
    const activeUser = currentUserRef.current;
    if (!activeUser || !db.isCloudLoaded()) return;

    const freshUser = state.users.find(u => u.id === activeUser.id);
    if (!freshUser) {
      AuthService.logout();
      setCurrentUser(null);
      setToasts(prev => [
        ...prev,
        {
          id: Date.now().toString(),
          type: 'warning',
          title: 'Session Expired',
          description: 'Your account was not found in the cloud database. Please sign in again.',
        },
      ]);
      return;
    }

    if (freshUser.status !== 'ACTIVE') {
      AuthService.logout();
      setCurrentUser(null);
      setToasts(prev => [
        ...prev,
        {
          id: Date.now().toString(),
          type: 'warning',
          title: 'Account Deactivated',
          description: 'Your seller account has been deactivated by an Administrator.',
        },
      ]);
      return;
    }

    const changed =
      freshUser.updatedAt !== activeUser.updatedAt ||
      freshUser.name !== activeUser.name ||
      freshUser.color !== activeUser.color ||
      freshUser.avatarUrl !== activeUser.avatarUrl ||
      freshUser.role !== activeUser.role ||
      JSON.stringify(freshUser.permissions || {}) !== JSON.stringify(activeUser.permissions || {}) ||
      JSON.stringify(freshUser.assignedShopIds || []) !== JSON.stringify(activeUser.assignedShopIds || []);

    if (changed) {
      setCurrentUser(freshUser);
      AuthService.setActiveUser(freshUser);
    }
  };

  /**
   * PULL CLOUD UPDATES (INCREMENTAL DELTA BY DEFAULT)
   * Reads `since` + `revision` from PersistentCacheService so previously seen data
   * is served from IndexedDB forever and only new/updated rows are fetched.
   */
  const pullCloudData = async (
    force: boolean = false,
    _skipHealthCheck: boolean = false,
    forceSupersede: boolean = false,
    options?: { forceFull?: boolean }
  ): Promise<boolean> => {
    if (isPullingRef.current && !forceSupersede) return false;

    const browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!browserOnline) {
      isOnlineRef.current = false;
      setIsOnline(false);
      setSyncStatus({ state: 'OFFLINE_LOCAL', pendingCount: 0 });
      if (!db.isCloudLoaded()) {
        setCloudError(CloudflareApi.OFFLINE_ERROR_MESSAGE);
      }
      return false;
    }

    const now = Date.now();
    const timeSinceLastPull = now - lastPullTimeRef.current;

    if (!force && !options?.forceFull && timeSinceLastPull < PULL_INTERVAL) return false;

    const gen = ++pullGenerationRef.current;
    isPullingRef.current = true;

    try {
      const pullResult = await SyncService.pullFromCloud({
        forceFull: Boolean(options?.forceFull),
      });
      if (gen !== pullGenerationRef.current) return db.isCloudLoaded();

      if (pullResult.success) {
        const state = db.getState();
        setDbState({ ...state });
        isOnlineRef.current = true;
        setIsOnline(true);
        setIsCloudLoaded(true);
        setCloudError(null);
        setSyncStatus(SyncService.getSyncStatus());
        lastPullTimeRef.current = Date.now();

        validateActiveUserAgainstCloud(state);
        return true;
      }

      if (!db.isCloudLoaded()) {
        setCloudError(pullResult.error || 'Could not load cloud data. Click retry to try again.');
      }
      lastPullTimeRef.current = Date.now();
      return false;
    } catch (error: any) {
      if (gen !== pullGenerationRef.current) return db.isCloudLoaded();
      const stillBrowserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (!stillBrowserOnline) {
        isOnlineRef.current = false;
        setIsOnline(false);
      } else {
        isOnlineRef.current = true;
        setIsOnline(true);
      }
      const errMsg = CloudflareApi.formatError(error, 'Could not refresh cloud data.');
      if (!db.isCloudLoaded()) {
        setCloudError(errMsg);
      }
      setSyncStatus(SyncService.getSyncStatus());
      return false;
    } finally {
      if (gen === pullGenerationRef.current) {
        isPullingRef.current = false;
      }
    }
  };

  const retryConnection = async (): Promise<boolean> => {
    if (!db.isCloudLoaded()) {
      setIsInitialLoading(true);
    }
    setCloudError(null);

    const browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!browserOnline) {
      isOnlineRef.current = false;
      setIsOnline(false);
      setIsInitialLoading(false);
      if (!db.isCloudLoaded()) {
        setCloudError(CloudflareApi.OFFLINE_ERROR_MESSAGE);
      }
      return false;
    }

    isOnlineRef.current = true;
    setIsOnline(true);
    const ok = await pullCloudData(true, true, true);
    setIsInitialLoading(false);
    return ok;
  };

  const ensureOnlineAndRun = (action: () => void, _offlineMessage?: string) => {
    action();
    if (!db.isCloudLoaded() && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      void pullCloudData(true, true);
    }
  };

  // 1. INSTANT CACHE HYDRATION + INITIAL DELTA SYNC ON STARTUP
  useEffect(() => {
    let active = true;
    PersistentCacheService.attachToDatabase();

    (async () => {
      const hydrated = await PersistentCacheService.hydrateMemoryDb();
      if (active && hydrated) {
        setDbState({ ...db.getState() });
        setIsCloudLoaded(true);
        setIsInitialLoading(false);
        setCloudError(null);
        setSyncStatus(SyncService.getSyncStatus());
      }

      await pullCloudData(true, true, true);
      if (active) {
        setIsInitialLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  // 2. Quiet startup retry only if initial cloud load hasn't completed yet while online
  useEffect(() => {
    if (isCloudLoaded || !isOnline) return;

    const retryTimer = window.setInterval(() => {
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        void pullCloudData(true, true, false).then(ok => {
          if (ok) {
            setIsInitialLoading(false);
          }
        });
      }
    }, 3500);

    return () => {
      window.clearInterval(retryTimer);
    };
  }, [isOnline, isCloudLoaded]);

  // 3. Listen to in-memory DB state changes (keep React state & currentUser fresh)
  useEffect(() => {
    const unsubscribe = db.subscribe(() => {
      const state = db.getState();
      setDbState({ ...state });
      setIsCloudLoaded(db.isCloudLoaded());
      setSyncStatus(SyncService.getSyncStatus());
      validateActiveUserAgainstCloud(state);
    });

    return () => unsubscribe();
  }, []);

  // 4. Lightweight delta checks on login, visibility-gated interval, and focus
  useEffect(() => {
    if (currentUser?.id && Date.now() - lastPullTimeRef.current >= FOCUS_PULL_COOLDOWN) {
      void pullCloudData(true, true);
    }

    const interval = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (db.isCloudLoaded() && isOnlineRef.current && isUserComposingWork()) {
        return;
      }
      void pullCloudData(false, true);
    }, PULL_INTERVAL);

    const handleFocusPull = () => {
      if (document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      isOnlineRef.current = true;
      setIsOnline(true);
      setCloudError(null);
      if (isUserComposingWork() && db.isCloudLoaded()) return;
      if (!db.isCloudLoaded() || Date.now() - lastPullTimeRef.current >= FOCUS_PULL_COOLDOWN) {
        void pullCloudData(true, true).then(ok => {
          if (ok) setIsInitialLoading(false);
        });
      }
    };

    window.addEventListener('focus', handleFocusPull);
    document.addEventListener('visibilitychange', handleFocusPull);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', handleFocusPull);
      document.removeEventListener('visibilitychange', handleFocusPull);
    };
  }, [currentUser?.id]);

  // 4b. Check delta updates on dashboard/purchases navigation only after cooldown
  useEffect(() => {
    if (!currentUser?.id) return;
    if (activeTab === 'dashboard' || (activeTab === 'purchases' && purchasesSubTab !== 'add')) {
      if (Date.now() - lastPullTimeRef.current >= TAB_SWITCH_COOLDOWN) {
        void pullCloudData(true, true);
      }
    }
  }, [activeTab, purchasesSubTab, currentUser?.id]);

  // 5. Standard web network detection (window online/offline & Connection API)
  useEffect(() => {
    const unsubConn = CloudflareApi.onConnectionChange(online => {
      const effectiveOnline =
        online || typeof navigator === 'undefined' || navigator.onLine !== false;
      isOnlineRef.current = effectiveOnline;
      setIsOnline(effectiveOnline);
      setSyncStatus(SyncService.getSyncStatus());
      if (effectiveOnline) {
        setCloudError(null);
      } else if (!db.isCloudLoaded()) {
        setCloudError(CloudflareApi.OFFLINE_ERROR_MESSAGE);
      }
    });

    const handleOnline = () => {
      CloudflareApi.markOnlineVerified();
      isOnlineRef.current = true;
      setIsOnline(true);
      setCloudError(null);
      setSyncStatus(SyncService.getSyncStatus());
      if (!isUserComposingWork() || !db.isCloudLoaded()) {
        void pullCloudData(true, true, !db.isCloudLoaded()).then(ok => {
          if (ok) setIsInitialLoading(false);
        });
      }
    };

    const handleOffline = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine !== false) return;
      CloudflareApi.clearOnlineVerification();
      isOnlineRef.current = false;
      setIsOnline(false);
      setSyncStatus({ state: 'OFFLINE_LOCAL', pendingCount: 0 });
      if (!db.isCloudLoaded()) {
        setCloudError(CloudflareApi.OFFLINE_ERROR_MESSAGE);
      }
    };

    const netInfo = (navigator as any)?.connection;
    const handleNetChange = () => {
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        handleOnline();
      } else {
        handleOffline();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    netInfo?.addEventListener?.('change', handleNetChange);

    return () => {
      unsubConn();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      netInfo?.removeEventListener?.('change', handleNetChange);
    };
  }, []);

  // Refresh lightweight Home-only offline cache whenever live cloud data changes
  useEffect(() => {
    if (!currentUser || !isCloudLoaded || !isOnline) return;
    const timer = window.setTimeout(() => {
      const snap = HomeCacheService.saveFromLiveState(currentUser);
      if (snap) {
        setCachedHome(snap);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [dbState, currentUser, isCloudLoaded, isOnline]);

  // Ensure seller has a valid shop selected
  useEffect(() => {
    if (!currentUser) return;

    if (currentUser.role === 'SELLER') {
      const sellerShops = availableShops;

      if (sellerShops.length > 0) {
        const isCurrentValid = sellerShops.some(s => s.id === selectedShopId);
        if (!isCurrentValid || selectedShopId === 'ALL') {
          setSelectedShopId(sellerShops[0].id);
        }
      }
    }
  }, [currentUser, availableShops, selectedShopId]);

  const refreshUser = () => {
    const u = AuthService.getActiveUser();
    setCurrentUser(u);
  };

  const login = (user: User) => {
    const allUsers = db.getUsers();
    const freshUser = allUsers.find(u => u.id === user.id) || user;

    AuthService.setActiveUser(freshUser);
    setCurrentUser(freshUser);

    const existingCached = HomeCacheService.load(freshUser.id);
    if (existingCached) {
      setCachedHome(existingCached);
    }

    if (freshUser.role === 'ADMIN') {
      setActiveTab('dashboard');
    } else {
      const canExpense = Boolean(
        freshUser.permissions?.canViewExpenses || freshUser.permissions?.canRecordExpenses
      );
      setActiveTab(
        hasAdminAccess(freshUser)
          ? 'dashboard'
          : canUserSell(freshUser)
            ? 'new_sale'
            : canExpense
              ? 'expenses'
              : 'settings'
      );
      const sellerShops = (dbState.shops || []).filter(
        s => s.status === 'ACTIVE' && (freshUser.assignedShopIds || []).includes(s.id)
      );
      if (sellerShops.length > 0) {
        setSelectedShopId(sellerShops[0].id);
      }
    }

    addToast({
      type: 'success',
      title: `Welcome back, ${freshUser.name}`,
      description: `Logged in as ${freshUser.role}`,
    });

    if (Date.now() - lastPullTimeRef.current >= FOCUS_PULL_COOLDOWN) {
      setTimeout(() => {
        void pullCloudData(true);
      }, 200);
    }
  };

  const logout = () => {
    AuthService.logout();
    HomeCacheService.clear();
    setCachedHome(null);
    setCurrentUser(null);
    setActiveTabState('dashboard');
    addToast({
      type: 'info',
      title: 'Logged Out',
      description: 'Session ended securely.',
    });
  };

  const addToast = (toast: Omit<ToastMessage, 'id'>) => {
    const id = Date.now().toString() + Math.random().toString(36).substring(2, 6);
    setToasts(prev => [...prev, { ...toast, id }]);

    setTimeout(() => {
      removeToast(id);
    }, 4000);
  };

  const removeToast = (id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  };

  const showReceipt = (sale: Sale) => {
    setActiveReceipt(sale);
  };

  const closeReceipt = () => {
    setActiveReceipt(null);
  };

  const bumpStoresNavTick = () => {
    setStoresNavTick(prev => prev + 1);
  };

  const openStoresSubTab = (subTab: StoresSubTab) => {
    setStoresSubTab(subTab);
    setStoresNavTick(prev => prev + 1);
    setActiveTab('stores');
  };

  const bumpShopsNavTick = () => {
    setShopsNavTick(prev => prev + 1);
  };

  const openShopsSubTab = (subTab: ShopsSubTab) => {
    setShopsSubTab(subTab);
    setShopsNavTick(prev => prev + 1);
    setActiveTab('shops');
  };

  const bumpInventoryNavTick = () => {
    setInventoryNavTick(prev => prev + 1);
  };

  const openInventoryFilter = (filter: InventoryFilter) => {
    setInventoryFilter(filter);
    setInventoryNavTick(prev => prev + 1);
    setActiveTab('inventory');
  };

  const bumpProductsNavTick = () => {
    setProductsNavTick(prev => prev + 1);
  };

  const openProductsSubTab = (subTab: ProductsSubTab) => {
    setProductsSubTab(subTab);
    setProductsNavTick(prev => prev + 1);
    setActiveTab('products');
  };

  const bumpPurchasesNavTick = () => {
    setPurchasesNavTick(prev => prev + 1);
  };

  const openPurchasesSubTab = (subTab: PurchasesSubTab) => {
    setPurchasesSubTab(subTab);
    setPurchasesNavTick(prev => prev + 1);
    setActiveTab('purchases');
  };

  const bumpExpensesNavTick = () => {
    setExpensesNavTick(prev => prev + 1);
  };

  const openExpensesSubTab = (subTab: ExpensesSubTab) => {
    setExpensesSubTab(subTab);
    setExpensesNavTick(prev => prev + 1);
    setActiveTab('expenses');
  };

  const bumpSellersNavTick = () => {
    setSellersNavTick(prev => prev + 1);
  };

  const openSellersSubTab = (subTab: SellersSubTab) => {
    setSellersSubTab(subTab);
    setSellersNavTick(prev => prev + 1);
    setActiveTab('sellers');
  };

  const refreshStoresFromCloud = async (
    force: boolean = false
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        isOnlineRef.current = false;
        setIsOnline(false);
        return { success: false, error: CloudflareApi.OFFLINE_ERROR_MESSAGE };
      }

      if (!force && db.isCloudLoaded() && db.getStores().length > 0) {
        // Serve cached stores immediately; check incremental delta only if cooldown elapsed
        if (Date.now() - lastPullTimeRef.current >= TAB_SWITCH_COOLDOWN) {
          await pullCloudData(true, true);
        }
        return { success: true };
      }

      const ok = await pullCloudData(force, true);
      if (!ok && db.getStores().length === 0) {
        const cloudStores = await CloudflareApi.getStores();
        if (Array.isArray(cloudStores)) {
          SyncService.applyCloudStores(cloudStores, { reconcileDeleted: true });
        }
      }

      setDbState({ ...db.getState() });
      setSyncStatus(SyncService.getSyncStatus());
      return { success: true };
    } catch (err: any) {
      return {
        success: false,
        error: CloudflareApi.formatError(err, 'Could not refresh stores from cloud.'),
      };
    }
  };

  const triggerSync = async () => {
    setSyncStatus({ state: 'SYNCING', pendingCount: 0 });

    const pulled = await pullCloudData(true, true);
    setSyncStatus(SyncService.getSyncStatus());

    if (pulled) {
      addToast({
        type: 'success',
        title: 'Cloud Database Synced',
        description: 'Live data refreshed from cloud database.',
      });
    } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      addToast({
        type: 'warning',
        title: 'No Internet',
        description: CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
    } else {
      addToast({
        type: 'warning',
        title: 'Sync Delayed',
        description: 'Could not refresh right now. Please try again.',
      });
    }
  };

  const refreshSettingsFromCloud = async (): Promise<boolean> => {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return false;
      }
      const res = await CloudflareApi.getSettings();
      const cloudSettings = res?.settings;
      if (!cloudSettings || typeof cloudSettings !== 'object') {
        return false;
      }

      const localSettings = db.getSettings();
      const mergedSettings = { ...localSettings };

      if (cloudSettings.business_name) mergedSettings.businessName = cloudSettings.business_name;
      if (cloudSettings.tagline !== undefined && cloudSettings.tagline !== null) {
        mergedSettings.tagline = cloudSettings.tagline;
      }
      if (cloudSettings.address !== undefined && cloudSettings.address !== null) {
        mergedSettings.address = cloudSettings.address;
      }
      if (cloudSettings.phone !== undefined && cloudSettings.phone !== null) {
        mergedSettings.phone = cloudSettings.phone;
      }
      if (cloudSettings.email !== undefined && cloudSettings.email !== null) {
        mergedSettings.email = cloudSettings.email;
      }
      if (cloudSettings.currency_symbol) {
        mergedSettings.currencySymbol = cloudSettings.currency_symbol;
      }
      if (cloudSettings.currency_code) {
        mergedSettings.currencyCode = cloudSettings.currency_code;
      }
      if (cloudSettings.tax_rate_percent !== undefined) {
        mergedSettings.taxRatePercent = Number(cloudSettings.tax_rate_percent) || 0;
      }
      if (cloudSettings.enable_tax !== undefined) {
        mergedSettings.enableTax = Boolean(cloudSettings.enable_tax);
      }
      if (cloudSettings.enable_sales_assistant !== undefined) {
        mergedSettings.enableSalesAssistant = Boolean(cloudSettings.enable_sales_assistant);
      }
      if (cloudSettings.assistant_faida_target !== undefined) {
        mergedSettings.assistantFaidaTarget = Math.max(0, Number(cloudSettings.assistant_faida_target) || 0);
      }
      if (cloudSettings.assistant_faida_prize !== undefined) {
        mergedSettings.assistantFaidaPrize = Math.max(0, Number(cloudSettings.assistant_faida_prize) || 0);
      }
      if (cloudSettings.assistant_unit_target !== undefined) {
        mergedSettings.assistantUnitTarget = Math.max(0, Number(cloudSettings.assistant_unit_target) || 0);
      }
      if (cloudSettings.assistant_unit_prize !== undefined) {
        mergedSettings.assistantUnitPrize = Math.max(0, Number(cloudSettings.assistant_unit_prize) || 0);
      }
      if (cloudSettings.assistant_prize_history !== undefined) {
        mergedSettings.assistantPrizeHistory = sanitizeAssistantPrizeHistory(
          cloudSettings.assistant_prize_history
        );
      }
      if (cloudSettings.assistant_prize_updated_at !== undefined && cloudSettings.assistant_prize_updated_at !== null) {
        mergedSettings.assistantPrizeUpdatedAt = String(cloudSettings.assistant_prize_updated_at);
      }
      if (cloudSettings.custom_expense_categories !== undefined) {
        const cleanExpenseCats = sanitizeCustomExpenseCategories(
          cloudSettings.custom_expense_categories
        );
        mergedSettings.customExpenseCategories = cleanExpenseCats;
        writeLocalCustomExpenseCategories(cleanExpenseCats);
      }
      if (cloudSettings.updated_at !== undefined && cloudSettings.updated_at !== null) {
        mergedSettings.updatedAt = String(cloudSettings.updated_at);
      }
      if (cloudSettings.enable_customer_details !== undefined) {
        mergedSettings.enableCustomerDetails = Boolean(cloudSettings.enable_customer_details);
      }
      if (cloudSettings.customer_details_by_shop !== undefined) {
        try {
          const rawMap =
            typeof cloudSettings.customer_details_by_shop === 'string'
              ? JSON.parse(cloudSettings.customer_details_by_shop)
              : cloudSettings.customer_details_by_shop;
          if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
            const cleanMap: Record<string, boolean> = {};
            for (const [k, v] of Object.entries(rawMap)) {
              if (k && typeof v === 'boolean') cleanMap[k] = v;
              else if (k && (v === 1 || v === 0)) cleanMap[k] = v === 1;
            }
            mergedSettings.customerDetailsByShop = cleanMap;
          }
        } catch {
          // keep local map if malformed
        }
      }
      if (cloudSettings.receipt_header_note !== undefined && cloudSettings.receipt_header_note !== null) {
        mergedSettings.receiptHeaderNote = cloudSettings.receipt_header_note;
      }
      if (cloudSettings.receipt_footer_note !== undefined && cloudSettings.receipt_footer_note !== null) {
        mergedSettings.receiptFooterNote = cloudSettings.receipt_footer_note;
      }
      if (cloudSettings.receipt_paper_width) {
        mergedSettings.receiptPaperWidth = cloudSettings.receipt_paper_width;
      }
      if (cloudSettings.low_stock_threshold_default !== undefined) {
        mergedSettings.lowStockThresholdDefault =
          Number(cloudSettings.low_stock_threshold_default) || localSettings.lowStockThresholdDefault;
      }

      db.saveSettings(mergedSettings);
      setDbState(db.getState());
      return true;
    } catch {
      return false;
    }
  };

  const updateSettings = async (
    newSettings: any
  ): Promise<{ success: boolean; error?: string }> => {
    const currentSettings = db.getSettings();
    const { customerDetailsByShopPatch, ...restSettings } = newSettings || {};
    const mergedShopMap =
      customerDetailsByShopPatch && typeof customerDetailsByShopPatch === 'object'
        ? { ...(currentSettings.customerDetailsByShop || {}), ...customerDetailsByShopPatch }
        : restSettings.customerDetailsByShop !== undefined
          ? restSettings.customerDetailsByShop
          : currentSettings.customerDetailsByShop;

    const updatedSettings: any = {
      ...currentSettings,
      ...restSettings,
      ...(mergedShopMap !== undefined ? { customerDetailsByShop: mergedShopMap } : {}),
    };

    const isUpdatingTargetsOrPrizes =
      restSettings.assistantFaidaTarget !== undefined ||
      restSettings.assistantFaidaPrize !== undefined ||
      restSettings.assistantUnitTarget !== undefined ||
      restSettings.assistantUnitPrize !== undefined;

    if (isUpdatingTargetsOrPrizes) {
      const nowIso = new Date().toISOString();
      const todayYMD = getLocalYMD(nowIso);
      const nextTargets = getAssistantTargets(updatedSettings);
      updatedSettings.assistantPrizeUpdatedAt = nowIso;
      updatedSettings.assistantPrizeHistory = upsertAssistantPrizeHistory(
        restSettings.assistantPrizeHistory ?? currentSettings.assistantPrizeHistory,
        nextTargets,
        todayYMD,
        nowIso
      );
    }

    const payloadToSync = {
      ...updatedSettings,
      ...(customerDetailsByShopPatch !== undefined ? { customerDetailsByShopPatch } : {}),
    };

    const commitRes = await SyncService.commitOperation({
      operation: 'UPDATE_SETTINGS',
      entityType: 'SETTINGS',
      entityId: 'global',
      payload: payloadToSync,
    });

    if (!commitRes.success) {
      return { success: false, error: commitRes.error || CloudflareApi.OFFLINE_ERROR_MESSAGE };
    }

    db.saveSettings(updatedSettings);
    setDbState(db.getState());
    setSyncStatus(SyncService.getSyncStatus());
    return { success: true };
  };

  const sellerColor = useMemo(() => {
    return getColorOption(currentUser?.color || 'blue');
  }, [currentUser?.color]);

  return (
    <AppContext.Provider
      value={{
        currentUser,
        dbState,
        activeTab,
        setActiveTab,
        storesSubTab,
        setStoresSubTab,
        openStoresSubTab,
        storesNavTick,
        bumpStoresNavTick,
        shopsSubTab,
        setShopsSubTab,
        openShopsSubTab,
        shopsNavTick,
        bumpShopsNavTick,
        inventoryFilter,
        setInventoryFilter,
        openInventoryFilter,
        inventoryNavTick,
        bumpInventoryNavTick,
        productsSubTab,
        setProductsSubTab,
        openProductsSubTab,
        productsNavTick,
        bumpProductsNavTick,
        purchasesSubTab,
        setPurchasesSubTab,
        openPurchasesSubTab,
        purchasesNavTick,
        bumpPurchasesNavTick,
        expensesSubTab,
        setExpensesSubTab,
        openExpensesSubTab,
        expensesNavTick,
        bumpExpensesNavTick,
        sellersSubTab,
        setSellersSubTab,
        openSellersSubTab,
        sellersNavTick,
        bumpSellersNavTick,
        login,
        logout,
        refreshUser,
        selectedShopId,
        setSelectedShopId,
        currentShop,
        availableShops,
        toasts,
        addToast,
        removeToast,
        activeReceipt,
        showReceipt,
        closeReceipt,
        isOnline,
        isCloudLoaded,
        isInitialLoading,
        cloudError,
        cachedHome,
        retryConnection,
        ensureOnlineAndRun,
        syncStatus,
        triggerSync,
        pullLatestNow: pullCloudData,
        refreshStoresFromCloud,
        updateSettings,
        refreshSettingsFromCloud,
        sellerColor,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
