// src/components/seller/NewSalePOS.tsx
import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Search,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  DollarSign,
  CreditCard,
  Smartphone,
  Landmark,
  Layers,
  CheckCircle,
  X,
  ChevronUp,
  ChevronDown,
  AlertTriangle,
  Loader2,
  TrendingUp,
  Mic,
  Square,
  Calendar,
  Camera,
  Phone,
  User as UserIcon,
  Hash,
  WifiOff,
  RefreshCw,
  Lock,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { SalesService } from '../../services/salesService';
import { SyncService } from '../../services/syncService';
import { Product, PaymentMethod, CustomerRecord, CustomerRecordItem, Sale } from '../../types';
import { formatCurrency } from '../../utils/formatters';
import { ProductThumbnail } from '../common/ProductThumbnail';
import { ProductImageViewerModal } from '../common/ProductImageViewerModal';
import { InAppCameraModal, CameraCapturedPhoto } from '../common/InAppCameraModal';
import { FullScreenImageLightbox } from '../common/FullScreenImageLightbox';
import { VoiceSaleService, VoiceSaleResult, VoiceSaleItem } from '../../services/voiceSaleService';
import { VoiceSalePreview } from '../VoiceSalePreview';
import { CloudflareApi } from '../../services/cloudflareApi';
import { db } from '../../db/storage';
import { generateUUID } from '../../utils/crypto';
import { canUserSell, hasAdminAccess, isCustomerDetailsEnabledForShop } from '../../utils/permissions';

const PAGE_SIZE = 15;
const MAX_PHOTOS_PER_PRODUCT = 3;
const MAX_TOTAL_CUSTOMER_PHOTOS = 24;
const POS_DRAFT_STORAGE_KEY = 'diocres_pos_active_draft_v1';

interface CapturedCustomerPhoto {
  id: string;
  file: File;
  previewUrl: string;
  sizeKb: number;
  productId?: string;
  productName?: string;
}

const formatPhotoSizeKb = (sizeKb: number): string => {
  if (sizeKb >= 1024) {
    return `${(sizeKb / 1024).toFixed(1)} MB`;
  }
  return `${sizeKb} KB`;
};

// ─────────────────────────────────────────────────────────────
// Unit helpers — detect if a product is sold by decimal measure
// ─────────────────────────────────────────────────────────────
const DECIMAL_UNIT_REGEX =
  /(kg|kilogram|g\b|gram|liter|litre|^l$|\bl\b|ml|milliliter|millilitre|meter|mita|metre|^m$|\bm\b|sentimita|cm|oz|lb)/i;

const isDecimalUnit = (unit?: string): boolean => {
  if (!unit) return false;
  return DECIMAL_UNIT_REGEX.test(unit.trim());
};

const minQtyForUnit = (unit?: string): number => (isDecimalUnit(unit) ? 0.01 : 1);
const stepSizeForUnit = (unit?: string): number => (isDecimalUnit(unit) ? 0.25 : 1);
const round3 = (n: number): number => Number(n.toFixed(3));

const getLocalTodayYMD = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const formatSaleDateChip = (ymd: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' });
};

const formatSaleDateFull = (ymd: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
};

interface CartItem {
  product: Product;
  quantity: number | string;
  unitPrice: number | string;
  discount: number;
}

export const NewSalePOS: React.FC = () => {
  const {
    currentUser,
    dbState,
    addToast,
    showReceipt,
    selectedShopId,
    currentShop,
    availableShops,
    refreshSettingsFromCloud,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [isMobileCartOpen, setIsMobileCartOpen] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [overallDiscount, setOverallDiscount] = useState<number>(0);
  const [amountReceived, setAmountReceived] = useState<string>('');
  const [saleNotes, setSaleNotes] = useState<string>('');
  const [assistantName, setAssistantName] = useState<string>('');
  const [assistantNameError, setAssistantNameError] = useState<boolean>(false);
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [customerVerifyMode, setCustomerVerifyMode] = useState<'PHOTO' | 'IMEI'>('PHOTO');
  const [customerImei, setCustomerImei] = useState<string>('');
  const [productImeis, setProductImeis] = useState<Record<string, string>>({});
  const [customerPhotos, setCustomerPhotos] = useState<CapturedCustomerPhoto[]>([]);
  const [customerFieldErrors, setCustomerFieldErrors] = useState<{
    name?: boolean;
    phone?: boolean;
    photos?: boolean;
  }>({});
  const [isLoadingPhoto, setIsLoadingPhoto] = useState(false);
  const [isCameraModalOpen, setIsCameraModalOpen] = useState(false);
  const [cameraTarget, setCameraTarget] = useState<{ productId?: string; productName?: string } | null>(null);
  const [processingLabel, setProcessingLabel] = useState<string>('');
  const [previewPhotoIndex, setPreviewPhotoIndex] = useState<number | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [viewingProduct, setViewingProduct] = useState<Product | null>(null);
  const [isViewerOpen, setIsViewerOpen] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() => CloudflareApi.isOnline());
  const [isCheckingConnection, setIsCheckingConnection] = useState<boolean>(false);
  const draftHydratedRef = useRef(false);

  // Enforce Internet Connection for Creating New Sales
  const verifyInternetConnection = async (showChecking = false): Promise<boolean> => {
    if (!CloudflareApi.isOnline()) {
      setIsOnline(false);
      return false;
    }
    if (showChecking) setIsCheckingConnection(true);
    try {
      const reachable = await CloudflareApi.checkConnection();
      const onlineNow = reachable && CloudflareApi.isOnline();
      setIsOnline(onlineNow);
      return onlineNow;
    } finally {
      if (showChecking) setIsCheckingConnection(false);
    }
  };

  useEffect(() => {
    verifyInternetConnection(false);

    const handleOnline = () => {
      setIsOnline(CloudflareApi.isOnline());
      verifyInternetConnection(false);
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        verifyInternetConnection(false);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);

    const periodicCheck = window.setInterval(() => {
      if (!CloudflareApi.isOnline()) {
        setIsOnline(false);
      } else {
        verifyInternetConnection(false);
      }
    }, 20000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(periodicCheck);
    };
  }, []);

  // Sale Date — only Admin / Shop Admin can select a previous date; regular sellers always sell on Today
  const canBackdateSale = Boolean(currentUser && hasAdminAccess(currentUser));
  const todayYMD = getLocalTodayYMD();
  const [saleDate, setSaleDate] = useState<string>(() => getLocalTodayYMD());
  const isBackdatedSale = canBackdateSale && Boolean(saleDate && saleDate < todayYMD);

  const handleSaleDateChange = (raw: string) => {
    if (!canBackdateSale) {
      setSaleDate(todayYMD);
      return;
    }
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      setSaleDate(todayYMD);
      return;
    }
    if (raw > todayYMD) {
      addToast({
        type: 'warning',
        title: 'Future Date Not Allowed',
        description: 'You can only select today or a previous date.',
      });
      setSaleDate(todayYMD);
      return;
    }
    setSaleDate(raw);
  };

  // Voice sale state
  const [isRecording, setIsRecording] = useState(false);
  const [isParsingVoice, setIsParsingVoice] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState<VoiceSaleResult | null>(null);
  const [voiceWarning, setVoiceWarning] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  // Pagination
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Quick-add search directly inside/above Cart + PC input refs
  const [cartSearchQuery, setCartSearchQuery] = useState('');
  const [cartSearchVisibleCount, setCartSearchVisibleCount] = useState(PAGE_SIZE);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const cartListRef = useRef<HTMLDivElement>(null);
  const cartSearchInputRef = useRef<HTMLInputElement>(null);
  const assistantSelectRef = useRef<HTMLSelectElement>(null);
  const assistantFieldRef = useRef<HTMLDivElement>(null);
  const customerNameInputRef = useRef<HTMLInputElement>(null);
  const customerPhoneInputRef = useRef<HTMLInputElement>(null);
  const customerImeiInputRef = useRef<HTMLInputElement>(null);
  const customerPhotosBoxRef = useRef<HTMLDivElement>(null);

  const settings = dbState.settings;

  const targetShopId =
    currentShop?.id ||
    (selectedShopId !== 'ALL' ? selectedShopId : '') ||
    availableShops[0]?.id ||
    currentUser?.assignedShopIds?.[0] ||
    dbState.shops[0]?.id ||
    '';

  const cartShopId = cart.find(item => item.product.shopId)?.product.shopId || '';

  const activePosShop = useMemo(() => {
    if (currentShop?.id) {
      const live = (dbState.shops || []).find(s => s.id === currentShop.id);
      if (live) return live;
    }
    if (cartShopId) {
      const byCart = (dbState.shops || []).find(s => s.id === cartShopId);
      if (byCart) return byCart;
    }
    if (targetShopId && targetShopId !== 'ALL') {
      const found = (dbState.shops || []).find(s => s.id === targetShopId);
      if (found) return found;
    }
    return (dbState.shops || [])[0] || null;
  }, [dbState.shops, currentShop, cartShopId, targetShopId]);

  const shopAssistants = useMemo(() => {
    const direct = (activePosShop?.assistants || []).map(n => n.trim()).filter(Boolean);
    if (direct.length > 0) return direct;
    if (selectedShopId === 'ALL' && !cartShopId) {
      const seen = new Set<string>();
      const pooled: string[] = [];
      for (const sh of availableShops) {
        for (const raw of sh.assistants || []) {
          const name = raw.trim();
          if (!name) continue;
          const key = name.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          pooled.push(name);
        }
      }
      return pooled;
    }
    return [];
  }, [activePosShop, selectedShopId, cartShopId, availableShops]);

  const isSalesAssistantRequired =
    Boolean(settings.enableSalesAssistant) || shopAssistants.length > 0;

  // Keep selected assistant strictly matched to the active shop's registered assistants (selection only)
  useEffect(() => {
    if (!assistantName.trim()) return;
    if (shopAssistants.length === 0) {
      setAssistantName('');
      return;
    }
    const matched = shopAssistants.find(
      n => n.toLowerCase() === assistantName.trim().toLowerCase()
    );
    if (!matched) {
      setAssistantName('');
    } else if (matched !== assistantName) {
      setAssistantName(matched);
    }
  }, [shopAssistants, assistantName]);

  const isCustomerDetailsActive = isCustomerDetailsEnabledForShop(settings, targetShopId);

  // Immediately sync shop settings from cloud on POS open & periodically so Shop Admin toggles apply to all sellers right away
  useEffect(() => {
    refreshSettingsFromCloud();
    const timer = window.setInterval(() => {
      refreshSettingsFromCloud();
    }, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetShopId]);

  const products = useMemo(() => {
    return dbState.products.filter(
      p => p.status === 'ACTIVE' && (!targetShopId || p.shopId === targetShopId || !p.shopId)
    );
  }, [dbState.products, targetShopId]);

  // Restore active cart + customer draft if browser/session ever reloads
  useEffect(() => {
    if (draftHydratedRef.current || dbState.products.length === 0) return;
    draftHydratedRef.current = true;
    try {
      const raw = sessionStorage.getItem(POS_DRAFT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.shopId && targetShopId && parsed.shopId !== targetShopId) return;

      if (Array.isArray(parsed.cart) && parsed.cart.length > 0) {
        const restoredCart: CartItem[] = [];
        for (const entry of parsed.cart) {
          const prod = dbState.products.find(
            p => p.id === entry.productId && p.status === 'ACTIVE'
          );
          if (prod) {
            restoredCart.push({
              product: prod,
              quantity: entry.quantity ?? 1,
              unitPrice: entry.unitPrice ?? prod.sellingPrice,
              discount: Number(entry.discount) || 0,
            });
          }
        }
        if (restoredCart.length > 0) setCart(restoredCart);
      }
      if (typeof parsed.customerName === 'string') setCustomerName(parsed.customerName);
      if (typeof parsed.customerPhone === 'string') setCustomerPhone(parsed.customerPhone);
      if (parsed.customerVerifyMode === 'IMEI' || parsed.customerVerifyMode === 'PHOTO') {
        setCustomerVerifyMode(parsed.customerVerifyMode);
      }
      if (typeof parsed.customerImei === 'string') setCustomerImei(parsed.customerImei);
      if (parsed.productImeis && typeof parsed.productImeis === 'object') {
        setProductImeis(parsed.productImeis);
      }
      if (typeof parsed.assistantName === 'string') setAssistantName(parsed.assistantName);
      if (typeof parsed.paymentMethod === 'string') {
        setPaymentMethod(parsed.paymentMethod as PaymentMethod);
      }
    } catch {
      // ignore corrupted draft
    }
  }, [dbState.products, targetShopId]);

  // Persist compact POS draft to sessionStorage so cart & customer fields survive unexpected reloads
  useEffect(() => {
    if (!draftHydratedRef.current) return;
    try {
      const hasImeiDraft =
        customerImei.trim().length > 0 ||
        Object.values(productImeis).some(v => typeof v === 'string' && v.trim().length > 0);
      const hasContent =
        cart.length > 0 ||
        customerName.trim().length > 0 ||
        customerPhone.trim().length > 0 ||
        hasImeiDraft;
      if (!hasContent) {
        sessionStorage.removeItem(POS_DRAFT_STORAGE_KEY);
        return;
      }
      const draft = {
        shopId: targetShopId,
        cart: cart.map(i => ({
          productId: i.product.id,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          discount: i.discount,
        })),
        customerName,
        customerPhone,
        customerVerifyMode,
        customerImei,
        productImeis,
        assistantName,
        paymentMethod,
      };
      sessionStorage.setItem(POS_DRAFT_STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // sessionStorage quota exceeded — keep in memory gracefully
    }
  }, [
    cart,
    customerName,
    customerPhone,
    customerVerifyMode,
    customerImei,
    productImeis,
    assistantName,
    paymentMethod,
    targetShopId,
  ]);

  // ─────────────────────────────────────────────────────────────
  // MOST-SELLING RANK MAP
  // ─────────────────────────────────────────────────────────────
  const salesCountMap = useMemo(() => {
    const map = new Map<string, number>();
    const sales = dbState.sales || [];
    for (const sale of sales) {
      if (sale.status !== 'COMPLETED') continue;
      if (targetShopId && sale.shopId !== targetShopId) continue;
      for (const item of sale.items || []) {
        map.set(item.productId, (map.get(item.productId) || 0) + (item.quantity || 0));
      }
    }
    return map;
  }, [dbState.sales, targetShopId]);

  const categories = useMemo(() => {
    const all = dbState.categories || [];
    if (targetShopId === 'ALL') return all;
    return all.filter(c => c.shopId === targetShopId);
  }, [dbState.categories, targetShopId]);

  // ─────────────────────────────────────────────────────────────
  // FILTER + SORT (Only show if there is a search query)
  // ─────────────────────────────────────────────────────────────
  const filteredProducts = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();

    if (!q) return [];

    const filtered = products.filter(p => {
      const matchesCategory = selectedCategory === 'ALL' || p.categoryId === selectedCategory;
      const matchesSearch =
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.variation && p.variation.toLowerCase().includes(q));
      return matchesCategory && matchesSearch;
    });

    return [...filtered].sort((a, b) => {
      const aSales = salesCountMap.get(a.id) || 0;
      const bSales = salesCountMap.get(b.id) || 0;
      if (bSales !== aSales) return bSales - aSales;
      if (b.currentStock !== a.currentStock) return b.currentStock - a.currentStock;
      return a.name.localeCompare(b.name);
    });
  }, [products, selectedCategory, searchQuery, salesCountMap]);

  // Reset pagination on search/category change
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, selectedCategory]);

  // Quick-add search results for the search bar above the cart
  const cartSearchResults = useMemo(() => {
    const q = cartSearchQuery.toLowerCase().trim();
    if (!q) return [];

    const matched = products.filter(p => {
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.variation && p.variation.toLowerCase().includes(q))
      );
    });

    return [...matched].sort((a, b) => {
      const aSales = salesCountMap.get(a.id) || 0;
      const bSales = salesCountMap.get(b.id) || 0;
      if (bSales !== aSales) return bSales - aSales;
      if (b.currentStock !== a.currentStock) return b.currentStock - a.currentStock;
      return a.name.localeCompare(b.name);
    });
  }, [products, cartSearchQuery, salesCountMap]);

  useEffect(() => {
    setCartSearchVisibleCount(PAGE_SIZE);
  }, [cartSearchQuery]);

  const visibleProducts = filteredProducts.slice(0, visibleCount);
  const hasMore = filteredProducts.length > visibleCount;

  const handleSeeMore = () => {
    setIsLoadingMore(true);
    setTimeout(() => {
      setVisibleCount(prev => prev + PAGE_SIZE);
      setIsLoadingMore(false);
    }, 300);
  };

  const handleSeeLess = () => {
    setVisibleCount(PAGE_SIZE);
  };

  // ─────────────────────────────────────────────────────────────
  // Numeric coercion helpers — DECIMAL-AWARE
  // ─────────────────────────────────────────────────────────────
  const qtyNum = (q: number | string): number => {
    if (typeof q === 'number') return Number.isFinite(q) ? q : 0;
    const parsed = parseFloat(q);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const priceNum = (p: number | string): number => {
    if (typeof p === 'number') return Number.isFinite(p) ? p : 0;
    const parsed = parseFloat(p);
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const subtotal = useMemo(() => {
    return cart.reduce(
      (sum, item) => sum + qtyNum(item.quantity) * priceNum(item.unitPrice) - item.discount,
      0
    );
  }, [cart]);

  const totalItemsCount = useMemo(() => {
    return cart.reduce((sum, item) => sum + qtyNum(item.quantity), 0);
  }, [cart]);

  // Clean display label — shows decimals only when a measured product is present
  const cartItemsLabel = useMemo(() => {
    const hasDecimal = cart.some(i => isDecimalUnit(i.product.unit));
    if (hasDecimal) return Number(totalItemsCount.toFixed(2)).toString();
    return totalItemsCount.toString();
  }, [cart, totalItemsCount]);

  const totalAmount = useMemo(() => {
    const discounted = Math.max(0, subtotal - overallDiscount);
    return Number(discounted.toFixed(2));
  }, [subtotal, overallDiscount]);

  const parsedTender = parseFloat(amountReceived);
  const hasWrittenTender =
    amountReceived.trim() !== '' && Number.isFinite(parsedTender) && parsedTender >= 0;
  const tenderValue = hasWrittenTender ? parsedTender : totalAmount;

  useEffect(() => {
    if (paymentMethod === 'CASH') {
      setAmountReceived(totalAmount > 0 ? String(Number(totalAmount.toFixed(2))) : '');
    }
  }, [totalAmount, paymentMethod]);

  // ─────────────────────────────────────────────────────────────
  // Add Product to Cart — seeds 0.25 for decimal units, 1 for pieces
  // ─────────────────────────────────────────────────────────────
  const addToCart = (product: Product) => {
    if (product.currentStock <= 0) {
      addToast({
        type: 'warning',
        title: 'Out of Stock',
        description: `${product.name} is currently out of stock.`,
      });
      return;
    }

    if (window.innerWidth < 1024) {
      setIsMobileCartOpen(true);
    }

    setSearchQuery('');
    setCartSearchQuery('');

    setCart(prev => {
      const existing = prev.find(item => item.product.id === product.id);
      const step = stepSizeForUnit(product.unit);

      window.setTimeout(() => {
        if (cartListRef.current) {
          cartListRef.current.scrollTo({
            top: 0,
            behavior: 'smooth',
          });
        }
      }, 60);

      if (existing) {
        const currentQty = qtyNum(existing.quantity);
        const nextQty = round3(currentQty + step);
        if (nextQty > product.currentStock) {
          addToast({
            type: 'warning',
            title: 'Stock Limit Reached',
            description: `Only ${product.currentStock} ${product.unit} available in inventory.`,
          });
          return prev;
        }
        const updatedItem = { ...existing, quantity: nextQty };
        return [updatedItem, ...prev.filter(item => item.product.id !== product.id)];
      }

      const initialQty = isDecimalUnit(product.unit) ? 0.25 : 1;

      return [
        {
          product,
          quantity: initialQty,
          unitPrice: product.sellingPrice,
          discount: 0,
        },
        ...prev,
      ];
    });
  };

  // ─────────────────────────────────────────────────────────────
  // Voice → Cart batch add
  // ─────────────────────────────────────────────────────────────
  const addDraftToCart = (items: VoiceSaleItem[]) => {
    const warnings: string[] = [];

    setCart(prev => {
      const next = [...prev];

      for (const it of items) {
        const product = it.productId
          ? products.find(p => p.id === it.productId)
          : products.find(
              p => p.name.toLowerCase() === (it.productName ?? '').toLowerCase()
            );

        if (!product) {
          warnings.push(`"${it.productName ?? 'item'}" not found — skipped`);
          continue;
        }
        if (product.currentStock <= 0) {
          warnings.push(`"${product.name}" is out of stock`);
          continue;
        }

        const minQty = minQtyForUnit(product.unit);
        const requested = it.quantity > 0 ? it.quantity : 1;
        const safeQty = Math.min(Math.max(requested, minQty), product.currentStock);
        if (safeQty < requested) {
          warnings.push(
            `Only ${product.currentStock} ${product.unit} of ${product.name} in stock (asked ${requested})`
          );
        }

        const existingIdx = next.findIndex(c => c.product.id === product.id);
        if (existingIdx >= 0) {
          const merged = round3(qtyNum(next[existingIdx].quantity) + safeQty);
          const capped = Math.min(merged, product.currentStock);
          const updatedItem = {
            ...next[existingIdx],
            quantity: capped,
            unitPrice: it.unitPrice ?? next[existingIdx].unitPrice,
          };
          next.splice(existingIdx, 1);
          next.unshift(updatedItem);
        } else {
          next.unshift({
            product,
            quantity: round3(safeQty),
            unitPrice: it.unitPrice ?? product.sellingPrice,
            discount: 0,
          });
        }
      }

      return next;
    });

    window.setTimeout(() => {
      if (cartListRef.current) {
        cartListRef.current.scrollTo({
          top: 0,
          behavior: 'smooth',
        });
      }
    }, 60);

    if (warnings.length) {
      setVoiceWarning(warnings.join(' • '));
      setTimeout(() => setVoiceWarning(null), 6000);
    }
  };

  // ─────────────────────────────────────────────────────────────
  // Voice recording
  // ─────────────────────────────────────────────────────────────
  const startVoiceRecording = async () => {
    if (!CloudflareApi.isOnline() || !isOnline) {
      setIsOnline(false);
      addToast({
        type: 'error',
        title: 'Hakuna Intaneti',
        description: 'Mauzo mapya yamefungwa bila intaneti. Washa intaneti kwanza ili kuuza.',
      });
      return;
    }
    setVoiceWarning(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : 'audio/webm';
      const rec = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];

      rec.ondataavailable = e => e.data.size > 0 && chunksRef.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size === 0) {
          addToast({ type: 'warning', title: 'No audio captured' });
          return;
        }

        setIsParsingVoice(true);
        try {
          const authToken =
            (CloudflareApi as any).getToken?.() ??
            (currentUser as any)?.token ??
            (currentUser as any)?.apiToken ??
            (currentUser as any)?.id ??
            'session';

          const result = await VoiceSaleService.parseAudio(
            blob,
            targetShopId || null,
            authToken
          );

          if (!result.draft.items.length) {
            addToast({
              type: 'error',
              title: 'Could not understand',
              description: 'Try again and mention the product name and price.',
            });
            return;
          }

          addToast({
            type: 'info',
            title: 'Voice sale parsed',
            description:
              result.transcript.length > 90
                ? result.transcript.slice(0, 90) + '…'
                : result.transcript,
          });

          setVoiceDraft(result);
        } catch (err: any) {
          addToast({
            type: 'error',
            title: 'Voice processing failed',
            description: err.message ?? 'Please try again.',
          });
        } finally {
          setIsParsingVoice(false);
        }
      };

      rec.start();
      recorderRef.current = rec;
      setIsRecording(true);
    } catch {
      addToast({
        type: 'error',
        title: 'Microphone blocked',
        description: 'Grant microphone permission to use voice sales.',
      });
    }
  };

  const stopVoiceRecording = () => {
    recorderRef.current?.stop();
    recorderRef.current = null;
    setIsRecording(false);
  };

  const updateUnitPrice = (productId: string, rawValue: string) => {
    if (rawValue === '') {
      setCart(prev =>
        prev.map(i => (i.product.id === productId ? { ...i, unitPrice: '' } : i))
      );
      return;
    }

    let cleaned = rawValue.replace(/[^0-9.]/g, '');
    const parts = cleaned.split('.');
    if (parts.length > 2) {
      cleaned = parts[0] + '.' + parts.slice(1).join('');
    }
    if (cleaned.length > 1 && cleaned[0] === '0' && cleaned[1] !== '.') {
      cleaned = cleaned.replace(/^0+/, '');
      if (cleaned === '') cleaned = '0';
    }

    setCart(prev =>
      prev.map(i => (i.product.id === productId ? { ...i, unitPrice: cleaned } : i))
    );
  };

  const handlePriceBlur = (productId: string) => {
    const targetItem = cart.find(i => i.product.id === productId);
    if (targetItem) {
      const n = priceNum(targetItem.unitPrice);
      const minPurchasePrice = Number(targetItem.product.purchasePrice || 0);
      if (targetItem.unitPrice !== '' && n > 0 && minPurchasePrice > 0 && n < minPurchasePrice) {
        addToast({
          type: 'warning',
          title: 'Bei ya Chini Hairuhusiwi',
          description: `Huwezi kuuza ${targetItem.product.name} chini ya bei ya kununulia (${formatCurrency(minPurchasePrice, settings.currencySymbol)}). Bei imerejeshwa.`,
        });
      }
    }

    setCart(prev =>
      prev.map(i => {
        if (i.product.id !== productId) return i;
        const n = priceNum(i.unitPrice);
        const minPurchasePrice = Number(i.product.purchasePrice || 0);
        if (i.unitPrice === '' || n <= 0) {
          return { ...i, unitPrice: i.product.sellingPrice };
        }
        if (minPurchasePrice > 0 && n < minPurchasePrice) {
          return { ...i, unitPrice: minPurchasePrice };
        }
        return { ...i, unitPrice: n };
      })
    );
  };

  // ─────────────────────────────────────────────────────────────
  // Quantity handling — DECIMAL-AWARE
  // ─────────────────────────────────────────────────────────────
  const updateQuantity = (productId: string, rawValue: string) => {
    const item = cart.find(i => i.product.id === productId);
    if (!item) return;

    if (rawValue === '') {
      setCart(prev =>
        prev.map(i => (i.product.id === productId ? { ...i, quantity: '' } : i))
      );
      return;
    }

    if (rawValue === '.' || rawValue.endsWith('.')) {
      if (/^\d*\.?\d*$/.test(rawValue)) {
        setCart(prev =>
          prev.map(i => (i.product.id === productId ? { ...i, quantity: rawValue } : i))
        );
      }
      return;
    }

    if (!/^\d*\.?\d*$/.test(rawValue)) return;

    const parsed = parseFloat(rawValue);
    if (!Number.isFinite(parsed)) {
      setCart(prev =>
        prev.map(i => (i.product.id === productId ? { ...i, quantity: rawValue } : i))
      );
      return;
    }

    const minQty = minQtyForUnit(item.product.unit);
    let nextQty = parsed;

    if (nextQty < minQty) {
      setCart(prev =>
        prev.map(i => (i.product.id === productId ? { ...i, quantity: rawValue } : i))
      );
      return;
    }

    if (nextQty > item.product.currentStock) {
      addToast({
        type: 'warning',
        title: 'Stock Exceeded',
        description: `Max stock for this item is ${item.product.currentStock} ${item.product.unit}.`,
      });
      nextQty = item.product.currentStock;
    }

    setCart(prev =>
      prev.map(i =>
        i.product.id === productId
          ? { ...i, quantity: String(nextQty === parsed ? rawValue : nextQty) }
          : i
      )
    );
  };

  const handleQuantityBlur = (productId: string) => {
    setCart(prev =>
      prev.map(i => {
        if (i.product.id !== productId) return i;
        const minQty = minQtyForUnit(i.product.unit);
        const n = qtyNum(i.quantity);
        const safe = n < minQty ? minQty : n;
        return { ...i, quantity: round3(safe) };
      })
    );
  };

  const stepQuantity = (productId: string, delta: number) => {
    const item = cart.find(i => i.product.id === productId);
    if (!item) return;

    const step = stepSizeForUnit(item.product.unit);
    const minQty = minQtyForUnit(item.product.unit);
    const current = qtyNum(item.quantity) || minQty;
    const next = Math.max(minQty, round3(current + delta * step));

    updateQuantity(productId, String(next));
  };

  const removeFromCart = (productId: string) => {
    setCart(prev => prev.filter(i => i.product.id !== productId));
    setCustomerPhotos(prev => {
      prev
        .filter(p => p.productId === productId)
        .forEach(p => {
          try {
            URL.revokeObjectURL(p.previewUrl);
          } catch {
            // ignore
          }
        });
      return prev.filter(p => p.productId !== productId);
    });
    setProductImeis(prev => {
      if (!(productId in prev)) return prev;
      const copy = { ...prev };
      delete copy[productId];
      return copy;
    });
  };

  const clearCart = () => {
    try {
      sessionStorage.removeItem(POS_DRAFT_STORAGE_KEY);
    } catch {
      // ignore
    }
    customerPhotos.forEach(p => {
      try {
        URL.revokeObjectURL(p.previewUrl);
      } catch {
        // ignore
      }
    });
    setCart([]);
    setOverallDiscount(0);
    setAmountReceived('');
    setSaleNotes('');
    setAssistantName('');
    setAssistantNameError(false);
    setCustomerName('');
    setCustomerPhone('');
    setCustomerVerifyMode('PHOTO');
    setCustomerImei('');
    setProductImeis({});
    setCustomerPhotos([]);
    setCustomerFieldErrors({});
    setPreviewPhotoIndex(null);
    setIsCameraModalOpen(false);
    setCameraTarget(null);
    setCartSearchQuery('');
    setIsMobileCartOpen(false);
  };

  const getProductPhotos = (productId: string) =>
    customerPhotos.filter(p => p.productId === productId);

  const hasAnyCustomerImei = (): boolean => {
    if (customerImei.trim().length > 0) return true;
    return Object.values(productImeis).some(v => typeof v === 'string' && v.trim().length > 0);
  };

  const openCameraForProduct = (product?: { id: string; name: string }) => {
    if (isLoadingPhoto || isProcessing) return;

    if (customerPhotos.length >= MAX_TOTAL_CUSTOMER_PHOTOS) {
      addToast({
        type: 'warning',
        title: 'Idadi ya Picha Imekamilika',
        description: `Upeo wa picha ${MAX_TOTAL_CUSTOMER_PHOTOS} kwa oda moja umefikiwa.`,
      });
      return;
    }

    if (product) {
      const existingCount = customerPhotos.filter(p => p.productId === product.id).length;
      if (existingCount >= MAX_PHOTOS_PER_PRODUCT) {
        addToast({
          type: 'warning',
          title: 'Picha za Bidhaa Zimekamilika',
          description: `${product.name} tayari ina picha ${MAX_PHOTOS_PER_PRODUCT}/${MAX_PHOTOS_PER_PRODUCT}.`,
        });
        return;
      }
      setCameraTarget({ productId: product.id, productName: product.name });
    } else {
      const nextCartItem = cart.find(
        ci => customerPhotos.filter(p => p.productId === ci.product.id).length < MAX_PHOTOS_PER_PRODUCT
      );
      if (cart.length > 0 && !nextCartItem) {
        addToast({
          type: 'warning',
          title: 'Idadi ya Picha Imekamilika',
          description: `Kila bidhaa kwenye kikapu tayari ina picha ${MAX_PHOTOS_PER_PRODUCT}/${MAX_PHOTOS_PER_PRODUCT}.`,
        });
        return;
      }
      setCameraTarget(
        nextCartItem
          ? { productId: nextCartItem.product.id, productName: nextCartItem.product.name }
          : null
      );
    }

    setIsCameraModalOpen(true);
  };

  const handleInAppCameraCapture = (captured: CameraCapturedPhoto) => {
    const target = cameraTarget;
    setCustomerPhotos(prev => {
      if (prev.length >= MAX_TOTAL_CUSTOMER_PHOTOS) return prev;
      const existingForTarget = target?.productId
        ? prev.filter(p => p.productId === target.productId).length
        : prev.filter(p => !p.productId).length;
      if (existingForTarget >= MAX_PHOTOS_PER_PRODUCT) return prev;

      return [
        ...prev,
        {
          id: generateUUID(),
          file: captured.file,
          previewUrl: captured.previewUrl,
          sizeKb: captured.sizeKb,
          productId: target?.productId,
          productName: target?.productName,
        },
      ];
    });
    setCustomerFieldErrors(prev => ({ ...prev, photos: false }));
  };

  // Attach original image files untouched (NO compression / NO resizing)
  const handleFallbackPhotoFiles = async (files: FileList) => {
    if (!files || files.length === 0) return;

    const target = cameraTarget;
    const totalRemaining = MAX_TOTAL_CUSTOMER_PHOTOS - customerPhotos.length;
    const targetExistingCount = target?.productId
      ? customerPhotos.filter(p => p.productId === target.productId).length
      : customerPhotos.filter(p => !p.productId).length;
    const targetRemaining = MAX_PHOTOS_PER_PRODUCT - targetExistingCount;
    const remainingSlots = Math.min(totalRemaining, targetRemaining);

    if (remainingSlots <= 0) {
      addToast({
        type: 'warning',
        title: 'Idadi ya Picha Imekamilika',
        description: target?.productName
          ? `Upeo wa picha ${MAX_PHOTOS_PER_PRODUCT} pekee unaruhusiwa kwa "${target.productName}".`
          : `Upeo wa picha ${MAX_PHOTOS_PER_PRODUCT} pekee unaruhusiwa kwa bidhaa moja.`,
      });
      return;
    }

    const filesToProcess = (Array.from(files) as File[]).slice(0, remainingSlots);
    setIsLoadingPhoto(true);
    try {
      const newlyCaptured: CapturedCustomerPhoto[] = [];
      for (const rawFile of filesToProcess) {
        if (!rawFile.type.startsWith('image/')) {
          throw new Error('Tafadhali chagua au piga faili la picha pekee.');
        }
        newlyCaptured.push({
          id: generateUUID(),
          file: rawFile,
          previewUrl: URL.createObjectURL(rawFile),
          sizeKb: Math.max(1, Math.round(rawFile.size / 1024)),
          productId: target?.productId,
          productName: target?.productName,
        });
      }
      setCustomerPhotos(prev => [...prev, ...newlyCaptured].slice(0, MAX_TOTAL_CUSTOMER_PHOTOS));
      setCustomerFieldErrors(prev => ({ ...prev, photos: false }));
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Hitilafu ya Picha',
        description: err?.message || 'Imeshindwa kusoma picha iliyochaguliwa.',
      });
    } finally {
      setIsLoadingPhoto(false);
    }
  };

  const handleRemoveCustomerPhoto = (photoId: string) => {
    setCustomerPhotos(prev => {
      const target = prev.find(p => p.id === photoId);
      if (target) {
        try {
          URL.revokeObjectURL(target.previewUrl);
        } catch {
          // ignore
        }
      }
      return prev.filter(p => p.id !== photoId);
    });
  };

  const validateCustomerDetailsIfEnabled = (): boolean => {
    if (!isCustomerDetailsActive) return true;

    const cleanName = customerName.trim();
    const cleanPhone = customerPhone.trim();

    if (!cleanName || !cleanPhone) {
      setCustomerFieldErrors({
        name: !cleanName,
        phone: !cleanPhone,
      });

      if (!cleanName) {
        customerNameInputRef.current?.focus();
        customerNameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        addToast({
          type: 'error',
          title: 'Jina la Mteja Linahitajika',
          description: 'Tafadhali jaza Jina la Mteja kabla ya kukamilisha mauzo.',
        });
      } else if (!cleanPhone) {
        customerPhoneInputRef.current?.focus();
        customerPhoneInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        addToast({
          type: 'error',
          title: 'Namba ya Simu Inahitajika',
          description: 'Tafadhali jaza Namba ya Simu ya mteja kabla ya kukamilisha mauzo.',
        });
      }
      return false;
    }

    setCustomerFieldErrors({});
    return true;
  };

  const uploadCustomerPhotosToR2 = async (
    recordId: string
  ): Promise<Array<{ url: string; productId?: string }>> => {
    if (!isCustomerDetailsActive || customerPhotos.length === 0) return [];

    const uploaded: Array<{ url: string; productId?: string }> = [];
    for (let i = 0; i < customerPhotos.length; i++) {
      setProcessingLabel(`Inapakia picha halisi ${i + 1}/${customerPhotos.length}...`);
      const photo = customerPhotos[i];
      // Upload exact original file without any compression
      const uploadRes = await CloudflareApi.uploadCustomerPhoto(photo.file, recordId, i);
      if (!uploadRes?.success || !uploadRes.url) {
        throw new Error(`Imeshindwa kupakia picha ya ${i + 1} kwenye R2.`);
      }
      uploaded.push({ url: uploadRes.url, productId: photo.productId });
    }
    return uploaded;
  };

  const persistCustomerRecordForSale = async (
    recordId: string,
    uploadedEntries: Array<{ url: string; productId?: string }>,
    sale: Sale
  ): Promise<CustomerRecord | null> => {
    if (!isCustomerDetailsActive) return null;

    setProcessingLabel('Inahifadhi taarifa za mteja...');
    const now = new Date().toISOString();
    const allImageUrls = uploadedEntries.map(e => e.url);
    const generalImei = customerImei.trim();

    // Map per-product photos, IMEIs & exact sale item metrics
    const unlinkedUrls = uploadedEntries.filter(e => !e.productId).map(e => e.url);
    const recordItems: CustomerRecordItem[] = (sale.items || []).map((saleItem, idx) => {
      const matchedProduct = dbState.products.find(p => p.id === saleItem.productId);
      const productSpecificUrls = uploadedEntries
        .filter(e => e.productId === saleItem.productId)
        .map(e => e.url);
      const itemImages =
        productSpecificUrls.length > 0
          ? productSpecificUrls
          : idx === 0 && unlinkedUrls.length > 0
            ? unlinkedUrls
            : [];
      const itemImei =
        (productImeis[saleItem.productId] || '').trim() ||
        (idx === 0 && generalImei ? generalImei : '') ||
        undefined;

      return {
        productId: saleItem.productId,
        productName: saleItem.productName || matchedProduct?.name || 'Bidhaa',
        variation: matchedProduct?.variation || undefined,
        sku: saleItem.sku || matchedProduct?.sku || undefined,
        unit: matchedProduct?.unit || undefined,
        quantity: saleItem.quantity,
        purchasePrice:
          typeof saleItem.purchasePrice === 'number' && saleItem.purchasePrice > 0
            ? saleItem.purchasePrice
            : matchedProduct?.purchasePrice || 0,
        unitPrice: saleItem.unitPrice,
        total: saleItem.total,
        imageUrls: itemImages.slice(0, MAX_PHOTOS_PER_PRODUCT),
        imei: itemImei,
      };
    });

    const combinedImeiList = Array.from(
      new Set(
        [
          generalImei,
          ...Object.values(productImeis).map(v => (typeof v === 'string' ? v.trim() : '')),
          ...recordItems.map(it => it.imei || ''),
        ].filter(Boolean)
      )
    );
    const recordImei = combinedImeiList.join(', ') || undefined;

    const record: CustomerRecord = {
      id: recordId,
      customerName: customerName.trim(),
      phoneNumber: customerPhone.trim(),
      imageUrls: allImageUrls,
      imei: recordImei,
      saleId: sale.id,
      receiptNumber: sale.receiptNumber,
      shopId: sale.shopId,
      shopName: sale.shopName,
      saleDate: sale.createdAt || now,
      items: recordItems,
      createdAt: now,
      updatedAt: now,
    };

    try {
      const apiRes = await CloudflareApi.createCustomerRecord(record);
      if (!apiRes?.success) {
        throw new Error(apiRes?.error || 'Imeshindwa kuhifadhi taarifa za mteja.');
      }
    } catch {
      // Fallback to sync push operation if direct endpoint call fails
      await SyncService.commitOperation({
        id: generateUUID(),
        operation: 'CREATE_CUSTOMER_RECORD',
        entityType: 'CUSTOMER_RECORD',
        entityId: record.id,
        payload: record,
      });
    }

    db.addCustomerRecord(record);
    return record;
  };

  const handleCartSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setCartSearchQuery('');
      return;
    }
    if (e.key === 'Enter' && cartSearchQuery.trim()) {
      e.preventDefault();
      const q = cartSearchQuery.trim().toLowerCase();
      const exact = products.find(
        p => p.currentStock > 0 && p.sku.toLowerCase() === q
      );
      if (exact) {
        addToCart(exact);
        return;
      }
      const inStockMatches = cartSearchResults.filter(p => p.currentStock > 0);
      if (inStockMatches.length === 1) {
        addToCart(inStockMatches[0]);
      }
    }
  };

  // ─────────────────────────────────────────────────────────────
  // Complete Sale
  // ─────────────────────────────────────────────────────────────
  const handleCompleteSale = async () => {
    if (!currentUser || isProcessing) return;

    if (!CloudflareApi.isOnline() || !isOnline) {
      setIsOnline(false);
      addToast({
        type: 'error',
        title: 'Hakuna Intaneti',
        description: 'Huwezi kufanya mauzo mapya bila intaneti. Washa intaneti kwanza ili kuendelea.',
      });
      return;
    }

    if (cart.length === 0) {
      addToast({
        type: 'warning',
        title: 'Cart is Empty',
        description: 'Please add items to cart before completing sale.',
      });
      return;
    }

    if (isSalesAssistantRequired && !assistantName.trim()) {
      setAssistantNameError(true);
      assistantSelectRef.current?.focus();
      (assistantFieldRef.current || assistantSelectRef.current)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
      addToast({
        type: 'error',
        title: 'Jina la Muuzaji Linahitajika',
        description:
          shopAssistants.length > 0
            ? 'Tafadhali chagua Jina la Muuzaji kabla ya kukamilisha mauzo.'
            : 'Hakuna Shop Assistants waliosajiliwa kwenye duka hili. Muombe Shop Admin awaongeze kwenye Shops.',
      });
      return;
    }

    if (!validateCustomerDetailsIfEnabled()) {
      return;
    }

    const invalid = cart.find(i => {
      const q = qtyNum(i.quantity);
      return q < minQtyForUnit(i.product.unit);
    });
    if (invalid) {
      addToast({
        type: 'error',
        title: 'Invalid Quantity',
        description: `Please set a valid quantity for ${invalid.product.name} (min ${minQtyForUnit(invalid.product.unit)} ${invalid.product.unit}).`,
      });
      return;
    }

    const invalidPrice = cart.find(i => priceNum(i.unitPrice) <= 0);
    if (invalidPrice) {
      addToast({
        type: 'error',
        title: 'Invalid Price',
        description: `Please set a price greater than 0 for ${invalidPrice.product.name}.`,
      });
      return;
    }

    const belowPurchasePriceItem = cart.find(i => {
      const minPurchasePrice = Number(i.product.purchasePrice || 0);
      return minPurchasePrice > 0 && priceNum(i.unitPrice) < minPurchasePrice;
    });
    if (belowPurchasePriceItem) {
      addToast({
        type: 'error',
        title: 'Bei Hairuhusiwi',
        description: `Huwezi kuuza ${belowPurchasePriceItem.product.name} chini ya bei ya kununulia (${formatCurrency(belowPurchasePriceItem.product.purchasePrice, settings.currencySymbol)}).`,
      });
      return;
    }

    // Accept whatever amount is written — never return change and never refuse below selling price
    const tender =
      paymentMethod === 'CASH'
        ? hasWrittenTender
          ? parsedTender
          : totalAmount
        : totalAmount;

    setIsProcessing(true);
    setProcessingLabel('Inahakikisha intaneti...');

    try {
      // Double-check live internet reachability before creating any sale
      const hasLiveInternet = await verifyInternetConnection(false);
      if (!hasLiveInternet) {
        addToast({
          type: 'error',
          title: 'Hakuna Intaneti',
          description:
            'Imeshindwa kuunganisha na intaneti. Mauzo mapya hayawezi kufanywa bila intaneti.',
        });
        return;
      }

      const customerRecordId = isCustomerDetailsActive ? generateUUID() : '';
      const uploadedEntries = customerRecordId
        ? await uploadCustomerPhotosToR2(customerRecordId)
        : [];
      setProcessingLabel('Inakamilisha mauzo...');

      const effectiveDate = canBackdateSale ? saleDate || todayYMD : todayYMD;

      // Customer info is NEVER added to sale notes or All Sales Reports
      const result = await SalesService.createSale(
        {
          shopId:
            targetShopId === 'ALL'
              ? dbState.shops[0]?.id || ''
              : targetShopId || dbState.shops[0]?.id || '',
          items: cart.map(i => ({
            productId: i.product.id,
            quantity: qtyNum(i.quantity),
            unitPrice: priceNum(i.unitPrice),
            discount: i.discount,
          })),
          paymentMethod,
          discount: overallDiscount,
          amountReceived: tender,
          notes: saleNotes.trim(),
          assistantName: isSalesAssistantRequired
            ? assistantName.trim() || undefined
            : undefined,
          saleDate: effectiveDate,
        },
        currentUser
      );

      if (result.success && result.sale) {
        const savedCustomerRecord = customerRecordId
          ? await persistCustomerRecordForSale(customerRecordId, uploadedEntries, result.sale)
          : null;

        addToast({
          type: 'success',
          title: isBackdatedSale
            ? `Sale Recorded (${formatSaleDateFull(effectiveDate)})`
            : 'Sale Completed Successfully',
          description: savedCustomerRecord
            ? savedCustomerRecord.imageUrls.length > 0
              ? `Receipt #${result.sale.receiptNumber} generated. Taarifa za mteja na picha ${savedCustomerRecord.imageUrls.length} zimehifadhiwa.`
              : savedCustomerRecord.imei
                ? `Receipt #${result.sale.receiptNumber} generated. Taarifa za mteja na IMEI zimehifadhiwa.`
                : `Receipt #${result.sale.receiptNumber} generated. Taarifa za mteja zimehifadhiwa.`
            : `Receipt #${result.sale.receiptNumber} generated. Inventory updated.`,
        });
        showReceipt(result.sale);
        clearCart();
      } else {
        addToast({
          type: 'error',
          title: 'Sale Failed',
          description: result.error || 'Could not complete transaction.',
        });
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Imeshindwa Kuhifadhi Taarifa za Mteja',
        description:
          err?.message ||
          'Hakikisha una intaneti ili kupakia picha za mteja kwenye server kabla ya kukamilisha mauzo.',
      });
    } finally {
      setIsProcessing(false);
      setProcessingLabel('');
    }
  };

  // Keep latest handlers accessible for PC keyboard shortcuts without stale closures
  const latestShortcutsRef = useRef({
    handleCompleteSale,
    startVoiceRecording,
    stopVoiceRecording,
  });
  latestShortcutsRef.current = {
    handleCompleteSale,
    startVoiceRecording,
    stopVoiceRecording,
  };

  // ─────────────────────────────────────────────────────────────
  // PC keyboard shortcuts
  // ─────────────────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName);

      // Ctrl/Cmd + K — focus search
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      // Ctrl/Cmd + Enter — complete sale when VoiceSalePreview modal is not open
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key === 'Enter' &&
        !voiceDraft &&
        !isCameraModalOpen
      ) {
        e.preventDefault();
        void latestShortcutsRef.current.handleCompleteSale();
        return;
      }

      // Esc — close preview / clear search
      if (e.key === 'Escape') {
        if (previewPhotoIndex !== null) {
          setPreviewPhotoIndex(null);
          return;
        }
        if (isCameraModalOpen) {
          setIsCameraModalOpen(false);
          setCameraTarget(null);
          return;
        }
        if (voiceDraft) {
          setVoiceDraft(null);
          return;
        }
        if (isViewerOpen) {
          setIsViewerOpen(false);
          return;
        }
        if (!isInput && searchQuery) setSearchQuery('');
        return;
      }

      // F2 — start/stop voice recording
      if (e.key === 'F2') {
        e.preventDefault();
        if (isRecording) latestShortcutsRef.current.stopVoiceRecording();
        else if (!isParsingVoice) void latestShortcutsRef.current.startVoiceRecording();
      }
    };

    if (!canUserSell(currentUser)) return;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [currentUser, voiceDraft, isViewerOpen, isCameraModalOpen, previewPhotoIndex, searchQuery, isRecording, isParsingVoice]);

  // Helper to convert VoiceSalePreview items into VoiceSaleItem[]
  const mapPreviewItemsToDraft = (
    items: { productId: string; quantity: number; unitPrice: number }[]
  ): VoiceSaleItem[] =>
    items.map(i => {
      const matchedDraftItem = voiceDraft?.draft.items.find(d => d.productId === i.productId);
      const matchedProduct = products.find(p => p.id === i.productId);
      return {
        productId: i.productId,
        productName: matchedDraftItem?.productName ?? matchedProduct?.name ?? null,
        quantity: i.quantity,
        unit: matchedDraftItem?.unit ?? matchedProduct?.unit ?? null,
        unitPrice: i.unitPrice,
        inStock: true,
        stockQty: matchedProduct?.currentStock ?? 0,
        attributes: {},
      };
    });

  // Cart Items Component
  const renderCartItemsAndCheckout = () => {
    const isSearchingInCart = cartSearchQuery.trim().length > 0;
    const visibleCartSearchMatches = cartSearchResults.slice(0, cartSearchVisibleCount);
    const hasMoreCartMatches = cartSearchResults.length > cartSearchVisibleCount;

    return (
      <div className="flex flex-col h-full justify-between overflow-hidden bg-slate-900">
        {/* Cart Header */}
        <div className="p-3.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <ShoppingCart className="w-4 h-4 text-blue-400" />
            <h3 className="text-xs font-bold text-white uppercase tracking-wider">
              Cart ({cartItemsLabel} Items)
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {cart.length > 0 && (
              <button
                id="clear-cart-btn"
                onClick={clearCart}
                className="text-[11px] text-rose-400 hover:text-rose-300 flex items-center gap-1 font-medium transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
            <button
              onClick={() => {
                setCartSearchQuery('');
                setIsMobileCartOpen(false);
              }}
              className="lg:hidden p-1 rounded-lg text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Quick-Add Product Search Bar Above Cart */}
        <div className="px-3 py-2.5 bg-slate-950/90 border-b border-slate-800/90 shrink-0 space-y-2">
          <div className="flex items-center gap-1.5">
            <div className="relative flex items-center flex-1 min-w-0">
              <Search className="w-4 h-4 text-blue-400 absolute left-3 pointer-events-none" />
              <input
                ref={cartSearchInputRef}
                id="pos-cart-quick-search"
                type="text"
                value={cartSearchQuery}
                onChange={e => setCartSearchQuery(e.target.value)}
                onKeyDown={handleCartSearchKeyDown}
                placeholder="Tafuta kuongeza bidhaa nyingine (jina, SKU)..."
                className="w-full bg-slate-900 border border-slate-700/90 hover:border-slate-600 focus:border-blue-500 rounded-xl pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 transition shadow-inner"
              />
              {cartSearchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setCartSearchQuery('');
                    cartSearchInputRef.current?.focus();
                  }}
                  aria-label="Clear product search"
                  className="absolute right-2.5 p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Calendar Date Picker on Cart Search Bar (Admin / Shop Admin only) */}
            {canBackdateSale && (
              <label
                title={
                  isBackdatedSale
                    ? `Recording sale for ${formatSaleDateFull(saleDate)} (tap to change)`
                    : 'Sale Date: Today (tap to record a previous date)'
                }
                className={`relative shrink-0 inline-flex items-center gap-1.5 px-2.5 py-2.5 rounded-xl border text-[11px] font-semibold cursor-pointer select-none transition active:scale-95 ${
                  isBackdatedSale
                    ? 'bg-amber-500/20 border-amber-500/50 text-amber-300 ring-1 ring-amber-500/30'
                    : 'bg-slate-900 hover:bg-slate-800 border-slate-700/90 text-slate-300'
                }`}
              >
                <Calendar
                  className={`w-4 h-4 shrink-0 ${isBackdatedSale ? 'text-amber-300' : 'text-blue-400'}`}
                />
                <span className="whitespace-nowrap">
                  {isBackdatedSale ? formatSaleDateChip(saleDate) : 'Today'}
                </span>
                <input
                  type="date"
                  value={saleDate}
                  max={todayYMD}
                  onClick={e => {
                    try {
                      (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                    } catch {
                      // Ignore browsers that open picker natively or disallow programmatic showPicker
                    }
                  }}
                  onChange={e => handleSaleDateChange(e.target.value)}
                  aria-label="Select sale date"
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
              </label>
            )}
          </div>

          {isBackdatedSale && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[11px]">
              <span className="flex items-center gap-1.5 min-w-0 truncate">
                <Calendar className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">
                  Previous date: <strong className="text-amber-100">{formatSaleDateFull(saleDate)}</strong>
                </span>
              </span>
              <button
                type="button"
                onClick={() => setSaleDate(todayYMD)}
                className="shrink-0 px-2 py-0.5 rounded-md bg-amber-500/25 hover:bg-amber-500/40 text-amber-100 font-semibold text-[10px] transition"
              >
                Today
              </button>
            </div>
          )}

          {isSearchingInCart && (
            <div className="flex items-center justify-between mt-1.5 px-0.5 text-[10px] text-slate-400">
              <span className="flex items-center gap-1">
                <TrendingUp className="w-3 h-3 text-emerald-400 shrink-0" />
                <span>
                  <strong className="text-slate-200">{cartSearchResults.length}</strong>{' '}
                  {cartSearchResults.length === 1 ? 'product' : 'products'} found — tap to add
                </span>
              </span>
              <button
                type="button"
                onClick={() => setCartSearchQuery('')}
                className="text-blue-400 hover:text-blue-300 font-semibold"
              >
                Back to Cart ({cart.length})
              </button>
            </div>
          )}
        </div>

        {/* Inline Search Results OR Cart Items List */}
        {isSearchingInCart ? (
          <div className="flex-1 p-3 overflow-y-auto space-y-2 bg-slate-950/60">
            {cartSearchResults.length === 0 ? (
              <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center p-6 text-slate-500">
                <Layers className="w-9 h-9 mb-2 opacity-40" />
                <p className="text-xs font-semibold text-slate-300">Hakuna bidhaa inayolingana</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  Jaribu jina lingine au SKU.
                </p>
              </div>
            ) : (
              <>
                {visibleCartSearchMatches.map(product => {
                  const isOutOfStock = product.currentStock <= 0;
                  const isLowStock =
                    product.currentStock > 0 && product.currentStock <= product.minStock;
                  const existingInCart = cart.find(c => c.product.id === product.id);
                  const decimalUnit = isDecimalUnit(product.unit);

                  return (
                    <button
                      key={product.id}
                      type="button"
                      disabled={isOutOfStock}
                      onClick={() => !isOutOfStock && addToCart(product)}
                      className={`w-full text-left p-2.5 rounded-xl border transition-all flex items-center justify-between gap-2.5 active:scale-[0.99] ${
                        isOutOfStock
                          ? 'bg-slate-900/40 border-slate-800/60 opacity-50 cursor-not-allowed'
                          : existingInCart
                            ? 'bg-blue-950/30 border-blue-500/40 hover:border-blue-400 shadow-sm'
                            : 'bg-slate-900 border-slate-800 hover:border-blue-500/60 hover:bg-slate-800/80 shadow-sm'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 flex-1 min-w-0">
                        <ProductThumbnail product={product} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-semibold text-white truncate">
                              {product.name}
                            </span>
                            {existingInCart && (
                              <span className="text-[9px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30 font-bold shrink-0">
                                In Cart: {existingInCart.quantity}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5 flex-wrap">
                            <span className="font-mono text-[10px]">{product.sku}</span>
                            <span className="text-slate-600">•</span>
                            <span
                              className={
                                isOutOfStock
                                  ? 'text-rose-400 font-bold'
                                  : isLowStock
                                    ? 'text-amber-400 font-bold'
                                    : 'text-slate-400'
                              }
                            >
                              {isOutOfStock
                                ? 'Out of Stock'
                                : `${product.currentStock} ${product.unit} left`}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          <div className="text-xs font-bold text-emerald-400 font-mono">
                            {formatCurrency(product.sellingPrice, settings.currencySymbol)}
                          </div>
                          {decimalUnit && (
                            <div className="text-[9px] text-slate-500">per {product.unit}</div>
                          )}
                        </div>
                        <div className="w-7 h-7 rounded-lg bg-blue-600 text-white flex items-center justify-center shadow-sm">
                          <Plus className="w-4 h-4" />
                        </div>
                      </div>
                    </button>
                  );
                })}

                {hasMoreCartMatches && (
                  <button
                    type="button"
                    onClick={() => setCartSearchVisibleCount(prev => prev + PAGE_SIZE)}
                    className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition flex items-center justify-center gap-1.5"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                    <span>
                      Show More ({cartSearchResults.length - cartSearchVisibleCount} remaining)
                    </span>
                  </button>
                )}
              </>
            )}
          </div>
        ) : (
          /* Cart Items List */
          <div ref={cartListRef} className="flex-1 p-3 overflow-y-auto space-y-2.5">
            {cart.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500">
                <ShoppingCart className="w-12 h-12 mb-3 text-slate-700" />
                <p className="text-sm font-semibold text-slate-400">Cart is Empty</p>
                <p className="text-xs text-slate-600 mt-1">
                  Tafuta bidhaa hapo juu ili kuanza.
                </p>
              </div>
            ) : (
              cart.map(item => {
                const purchaseRef = Number(item.product.purchasePrice || 0);
                const sellingRef = Number(item.product.sellingPrice || 0);
                const referencePrice = Number(item.product.proposedSellingPrice || 0);
                const unitPriceNum = priceNum(item.unitPrice);
                const isBelowPurchasePrice =
                  purchaseRef > 0 && (item.unitPrice === '' || unitPriceNum < purchaseRef);
                const isBelowProposedOnly =
                  !isBelowPurchasePrice &&
                  referencePrice > sellingRef &&
                  unitPriceNum > 0 &&
                  unitPriceNum < referencePrice;
                const decimalUnit = isDecimalUnit(item.product.unit);
                const itemPhotos = getProductPhotos(item.product.id);
                const showProductCamera = isCustomerDetailsActive;
                const itemPhotoLimitReached = itemPhotos.length >= MAX_PHOTOS_PER_PRODUCT;

                return (
                  <div
                    key={item.product.id}
                    className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-2 transition shadow-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <ProductThumbnail
                          product={item.product}
                          size="sm"
                          onClick={() => {
                            setViewingProduct(item.product);
                            setIsViewerOpen(true);
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h5 className="text-xs font-semibold text-white truncate">
                              {item.product.name}
                            </h5>
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 font-mono">
                              {item.product.sku}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5 flex-wrap">
                            <span className="font-semibold text-emerald-400 font-mono">
                              Total:{' '}
                              {formatCurrency(
                                qtyNum(item.quantity) * priceNum(item.unitPrice) - item.discount,
                                settings.currencySymbol
                              )}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {showProductCamera && (
                          <button
                            type="button"
                            onClick={() =>
                              openCameraForProduct({
                                id: item.product.id,
                                name: item.product.name,
                              })
                            }
                            disabled={itemPhotoLimitReached || isLoadingPhoto || isProcessing}
                            title={
                              itemPhotoLimitReached
                                ? `Picha ${MAX_PHOTOS_PER_PRODUCT}/${MAX_PHOTOS_PER_PRODUCT} zimekamilika kwa bidhaa hii`
                                : `Piga picha ya ${item.product.name} (${itemPhotos.length}/${MAX_PHOTOS_PER_PRODUCT})`
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[10px] font-semibold transition active:scale-95 disabled:opacity-50 ${
                              itemPhotos.length > 0
                                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                                : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-emerald-300 hover:border-emerald-500/40'
                            }`}
                          >
                            <Camera className="w-3.5 h-3.5 shrink-0" />
                            <span className="font-mono">
                              {itemPhotos.length}/{MAX_PHOTOS_PER_PRODUCT}
                            </span>
                          </button>
                        )}

                        <button
                          onClick={() => removeFromCart(item.product.id)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 shrink-0 transition"
                          title="Remove item"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-900">
                      <div className="flex items-center gap-1.5">
                        <label className="text-[10px] text-slate-400">Bei:</label>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={item.unitPrice}
                          onChange={e => updateUnitPrice(item.product.id, e.target.value)}
                          onBlur={() => handlePriceBlur(item.product.id)}
                          onFocus={e => e.target.select()}
                          className={`w-20 bg-slate-900 border rounded px-2 py-1 text-xs text-white font-mono focus:outline-none focus:ring-1 ${
                            isBelowPurchasePrice
                              ? 'border-rose-500/80 focus:ring-rose-500'
                              : isBelowProposedOnly
                                ? 'border-amber-500/60 focus:ring-amber-500'
                                : 'border-slate-800 focus:ring-blue-500'
                          }`}
                        />
                      </div>

                      <div className="flex items-center gap-1">
                        <label className="text-[10px] text-slate-400">Idadi:</label>
                        <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5">
                          <button
                            type="button"
                            onClick={() => stepQuantity(item.product.id, -1)}
                            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-300 hover:text-white hover:bg-slate-800 active:scale-95 transition"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={item.quantity}
                            onChange={e => updateQuantity(item.product.id, e.target.value)}
                            onBlur={() => handleQuantityBlur(item.product.id)}
                            onFocus={e => e.target.select()}
                            className="w-14 bg-slate-950 border border-slate-700 rounded text-center text-xs font-bold text-white font-mono py-1 focus:outline-none focus:ring-1 focus:ring-blue-500"
                          />
                          <button
                            type="button"
                            onClick={() => stepQuantity(item.product.id, 1)}
                            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-300 hover:text-white hover:bg-slate-800 active:scale-95 transition"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <span className="text-[10px] text-slate-500 font-mono min-w-[24px]">
                          {item.product.unit}
                        </span>
                      </div>
                    </div>

                    {showProductCamera && itemPhotos.length > 0 && (
                      <div className="flex items-center gap-2 pt-1.5 border-t border-slate-900/80 overflow-x-auto">
                        {itemPhotos.map((photo, pIdx) => (
                          <div key={photo.id} className="relative shrink-0 group">
                            <button
                              type="button"
                              onClick={() => {
                                const idx = customerPhotos.findIndex(p => p.id === photo.id);
                                if (idx >= 0) setPreviewPhotoIndex(idx);
                              }}
                              className="block rounded-lg overflow-hidden border border-emerald-500/40"
                              title={`Picha ${pIdx + 1} • ${formatPhotoSizeKb(photo.sizeKb)} (Original)`}
                            >
                              <img
                                src={photo.previewUrl}
                                alt={`${item.product.name} ${pIdx + 1}`}
                                className="w-10 h-10 object-cover"
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveCustomerPhoto(photo.id)}
                              disabled={isProcessing}
                              aria-label="Ondoa picha"
                              className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-rose-600 text-white flex items-center justify-center shadow"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        ))}
                        {!itemPhotoLimitReached && (
                          <button
                            type="button"
                            onClick={() =>
                              openCameraForProduct({
                                id: item.product.id,
                                name: item.product.name,
                              })
                            }
                            disabled={isProcessing}
                            className="w-10 h-10 rounded-lg border border-dashed border-slate-700 hover:border-emerald-500/60 bg-slate-900/70 text-slate-400 hover:text-emerald-300 flex items-center justify-center shrink-0 transition"
                            title="Ongeza picha nyingine ya bidhaa hii"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    )}

                    {decimalUnit && (
                      <div className="text-[10px] text-slate-500 italic">
                        Selling by measure — enter decimal quantity (e.g., 0.25, 1.5)
                      </div>
                    )}

                    {isBelowPurchasePrice && (
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold text-rose-400 bg-rose-500/10 px-2 py-1 rounded border border-rose-500/25 mt-1">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>
                          Huwezi kuuza chini ya bei ya kununulia (Bei ya chini:{' '}
                          {formatCurrency(purchaseRef, settings.currencySymbol)})
                        </span>
                      </div>
                    )}

                    {isBelowProposedOnly && (
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold text-amber-300 bg-amber-500/10 px-2 py-1 rounded border border-amber-500/25 mt-1">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Chini ya bei elekezi</span>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Checkout Panel */}
        {(() => {
          const isAssistantEnabled = isSalesAssistantRequired;
          const isAssistantMissing = isAssistantEnabled && !assistantName.trim();
          const isCustomerDetailsEnabled = isCustomerDetailsActive;
          const isCustomerNameMissing = isCustomerDetailsEnabled && !customerName.trim();
          const isCustomerPhoneMissing = isCustomerDetailsEnabled && !customerPhone.trim();
          const hasImeiEntered = hasAnyCustomerImei();
          const isCustomerDetailsMissing = isCustomerNameMissing || isCustomerPhoneMissing;
          const hasCustomerFieldError = Boolean(
            (customerFieldErrors.name && isCustomerNameMissing) ||
              (customerFieldErrors.phone && isCustomerPhoneMissing)
          );
          const hasValidItems =
            cart.length > 0 &&
            cart.every(i => {
              const q = qtyNum(i.quantity);
              const p = priceNum(i.unitPrice);
              const minPurchasePrice = Number(i.product.purchasePrice || 0);
              return (
                q >= minQtyForUnit(i.product.unit) &&
                p > 0 &&
                (minPurchasePrice <= 0 || p >= minPurchasePrice)
              );
            });
          const isCheckoutReady =
            isOnline &&
            hasValidItems &&
            !isAssistantMissing &&
            !isCustomerDetailsMissing &&
            !isProcessing;
          const isTenderBelowTotal =
            paymentMethod === 'CASH' &&
            hasWrittenTender &&
            totalAmount > 0 &&
            tenderValue < totalAmount;

          return (
            <div
              className={`p-3 sm:p-3.5 bg-slate-950 border-t border-slate-800 space-y-2.5 safe-bottom ${isSearchingInCart ? 'hidden lg:block' : ''}`}
            >
              <div
                className={
                  isCustomerDetailsEnabled
                    ? 'max-h-[48vh] overflow-y-auto pr-0.5 space-y-2.5'
                    : 'space-y-2.5'
                }
              >
                {isAssistantEnabled && (
                  <div ref={assistantFieldRef}>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label
                        htmlFor="pos-assistant-name-select"
                        className={`block text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider ${
                          assistantNameError && isAssistantMissing ? 'text-rose-400' : 'text-slate-400'
                        }`}
                      >
                        Jina la Muuzaji <span className="text-rose-400">*</span>
                      </label>
                      {assistantName && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 truncate max-w-[60%]">
                          <CheckCircle className="w-3 h-3 shrink-0" />
                          <span className="truncate">{assistantName}</span>
                        </span>
                      )}
                    </div>

                    <div className="relative">
                      <UserIcon
                        className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none ${
                          assistantName ? 'text-blue-400' : 'text-slate-400'
                        }`}
                      />
                      <select
                        ref={assistantSelectRef}
                        id="pos-assistant-name-select"
                        value={assistantName}
                        disabled={shopAssistants.length === 0}
                        onChange={e => {
                          setAssistantName(e.target.value);
                          if (assistantNameError && e.target.value.trim()) {
                            setAssistantNameError(false);
                          }
                        }}
                        className={`w-full appearance-none rounded-lg pl-8 pr-8 py-2 text-xs font-semibold focus:outline-none transition ${
                          shopAssistants.length === 0
                            ? 'bg-slate-900/70 border border-amber-500/40 text-amber-300/80 cursor-not-allowed'
                            : assistantNameError && isAssistantMissing
                              ? 'bg-rose-950/30 border border-rose-500 ring-2 ring-rose-500/40 text-rose-200 focus:ring-rose-500 cursor-pointer'
                              : assistantName
                                ? 'bg-slate-900 border border-blue-500/60 text-white focus:ring-1 focus:ring-blue-500 cursor-pointer'
                                : 'bg-slate-900 border border-slate-800 text-slate-400 focus:ring-1 focus:ring-blue-500 cursor-pointer'
                        }`}
                      >
                        <option value="" className="bg-slate-900 text-slate-400">
                          {shopAssistants.length > 0
                            ? 'Select...'
                            : 'Hakuna majina (Ongeza kwenye Shops)'}
                        </option>
                        {shopAssistants.map(name => (
                          <option key={name} value={name} className="bg-slate-900 text-white">
                            {name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    {shopAssistants.length === 0 && (
                      <p className="mt-1 text-[10px] text-amber-400/90">
                        Shop Admin anapaswa kuongeza majina ya Shop Assistants kwenye Shops ili uchague hapa.
                      </p>
                    )}

                    {assistantNameError && isAssistantMissing && shopAssistants.length > 0 && (
                      <p className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-rose-400">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Tafadhali chagua Jina la Muuzaji kabla ya kukamilisha mauzo.</span>
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <span className="block text-[10px] sm:text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                    Njia ya Malipo
                  </span>
                  <div className="grid grid-cols-4 gap-1">
                    {[
                      { id: 'CASH', label: 'Cash', icon: DollarSign },
                      { id: 'MOBILE_MONEY', label: 'M-Pesa', icon: Smartphone },
                      { id: 'CARD', label: 'Card', icon: CreditCard },
                      { id: 'BANK', label: 'Bank', icon: Landmark },
                    ].map(m => {
                      const Icon = m.icon;
                      const active = paymentMethod === m.id;
                      return (
                        <button
                          key={m.id}
                          id={`pay-method-${m.id}`}
                          type="button"
                          onClick={() => setPaymentMethod(m.id as PaymentMethod)}
                          className={`flex flex-col items-center justify-center py-2 rounded-lg text-[10px] font-semibold border transition active:scale-95 ${
                            active
                              ? 'bg-blue-600 border-blue-500 text-white shadow-sm'
                              : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 mb-0.5" />
                          <span className="truncate">{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Taarifa za Mteja (Enabled from Admin Settings — required after Njia ya Malipo) */}
                {isCustomerDetailsEnabled && (
                  <div
                    ref={customerPhotosBoxRef}
                    className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] sm:text-[11px] font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                        <UserIcon className="w-3.5 h-3.5" />
                        <span>Taarifa za Mteja</span>
                        <span className="text-rose-400">*</span>
                      </span>
                      <span
                        className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${
                          customerPhotos.length > 0 || hasImeiEntered
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-slate-950 text-slate-400 border-slate-800'
                        }`}
                      >
                        {customerVerifyMode === 'IMEI' && customerPhotos.length === 0
                          ? hasImeiEntered
                            ? 'IMEI Imewekwa'
                            : 'IMEI (Hiari)'
                          : `Picha ${customerPhotos.length}/${
                              cart.length > 0
                                ? Math.min(MAX_TOTAL_CUSTOMER_PHOTOS, cart.length * MAX_PHOTOS_PER_PRODUCT)
                                : MAX_PHOTOS_PER_PRODUCT
                            } (Hiari)`}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label
                          htmlFor="pos-customer-name-input"
                          className={`block text-[10px] font-semibold mb-1 ${
                            customerFieldErrors.name && isCustomerNameMissing
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          Jina la Mteja <span className="text-rose-400">*</span>
                        </label>
                        <div className="relative">
                          <UserIcon className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={customerNameInputRef}
                            id="pos-customer-name-input"
                            type="text"
                            value={customerName}
                            onChange={e => {
                              setCustomerName(e.target.value);
                              if (customerFieldErrors.name && e.target.value.trim()) {
                                setCustomerFieldErrors(prev => ({ ...prev, name: false }));
                              }
                            }}
                            placeholder="Jina la mteja..."
                            autoComplete="off"
                            className={`w-full rounded-lg pl-8 pr-2.5 py-2 text-xs text-white focus:outline-none transition ${
                              customerFieldErrors.name && isCustomerNameMissing
                                ? 'bg-rose-950/30 border border-rose-500 ring-2 ring-rose-500/40 placeholder-rose-300/70'
                                : 'bg-slate-950 border border-slate-800 placeholder-slate-500 focus:ring-1 focus:ring-emerald-500'
                            }`}
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="pos-customer-phone-input"
                          className={`block text-[10px] font-semibold mb-1 ${
                            customerFieldErrors.phone && isCustomerPhoneMissing
                              ? 'text-rose-400'
                              : 'text-slate-400'
                          }`}
                        >
                          Namba ya Simu <span className="text-rose-400">*</span>
                        </label>
                        <div className="relative">
                          <Phone className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={customerPhoneInputRef}
                            id="pos-customer-phone-input"
                            type="tel"
                            inputMode="tel"
                            value={customerPhone}
                            onChange={e => {
                              setCustomerPhone(e.target.value);
                              if (customerFieldErrors.phone && e.target.value.trim()) {
                                setCustomerFieldErrors(prev => ({ ...prev, phone: false }));
                              }
                            }}
                            placeholder="0712 345 678"
                            autoComplete="off"
                            className={`w-full rounded-lg pl-8 pr-2.5 py-2 text-xs text-white font-mono focus:outline-none transition ${
                              customerFieldErrors.phone && isCustomerPhoneMissing
                                ? 'bg-rose-950/30 border border-rose-500 ring-2 ring-rose-500/40 placeholder-rose-300/70'
                                : 'bg-slate-950 border border-slate-800 placeholder-slate-500 focus:ring-1 focus:ring-emerald-500'
                            }`}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Verification Mode Switcher: Piga Picha OR Andika IMEI */}
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-950 border border-slate-800">
                      <button
                        type="button"
                        onClick={() => setCustomerVerifyMode('PHOTO')}
                        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-[11px] font-semibold transition ${
                          customerVerifyMode === 'PHOTO'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Camera className="w-3.5 h-3.5 shrink-0" />
                        <span>Piga Picha</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustomerVerifyMode('IMEI')}
                        className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-[11px] font-semibold transition ${
                          customerVerifyMode === 'IMEI'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Hash className="w-3.5 h-3.5 shrink-0" />
                        <span>Andika IMEI</span>
                      </button>
                    </div>

                    {customerVerifyMode === 'IMEI' ? (
                      <div className="space-y-2">
                        {cart.length <= 1 ? (
                          <div>
                            <label
                              htmlFor="pos-customer-imei-input"
                              className="block text-[10px] font-semibold mb-1 text-slate-400"
                            >
                              Namba ya IMEI / Serial {cart[0] ? `(${cart[0].product.name})` : ''}{' '}
                              <span className="text-slate-500 font-normal">(Hiari)</span>
                            </label>
                            <div className="relative">
                              <Hash className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                              <input
                                ref={customerImeiInputRef}
                                id="pos-customer-imei-input"
                                type="text"
                                value={
                                  cart[0]
                                    ? (productImeis[cart[0].product.id] ?? customerImei)
                                    : customerImei
                                }
                                onChange={e => {
                                  const val = e.target.value;
                                  setCustomerImei(val);
                                  if (cart[0]) {
                                    setProductImeis(prev => ({
                                      ...prev,
                                      [cart[0].product.id]: val,
                                    }));
                                  }
                                }}
                                placeholder="Mfano: 356938035643809 (Hiari)"
                                autoComplete="off"
                                className="w-full rounded-lg pl-8 pr-2.5 py-2 text-xs text-white font-mono focus:outline-none transition bg-slate-950 border border-slate-800 placeholder-slate-500 focus:ring-1 focus:ring-emerald-500"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="text-[10px] font-semibold text-slate-400">
                              Andika IMEI / Serial kwa kila bidhaa (Hiari):
                            </div>
                            {cart.map((ci, idx) => (
                              <div key={ci.product.id} className="space-y-0.5">
                                <label className="block text-[10px] font-medium text-slate-300 truncate">
                                  {idx + 1}. {ci.product.name}
                                </label>
                                <div className="relative">
                                  <Hash className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                  <input
                                    ref={idx === 0 ? customerImeiInputRef : undefined}
                                    type="text"
                                    value={productImeis[ci.product.id] || ''}
                                    onChange={e => {
                                      const val = e.target.value;
                                      setProductImeis(prev => ({
                                        ...prev,
                                        [ci.product.id]: val,
                                      }));
                                    }}
                                    placeholder={`IMEI ya ${ci.product.name} (Hiari)...`}
                                    autoComplete="off"
                                    className="w-full rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-white font-mono focus:outline-none transition bg-slate-950 border border-slate-800 placeholder-slate-500 focus:ring-1 focus:ring-emerald-500"
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : (
                      /* In-App Camera Trigger (uploads exact original image — NO compression) */
                      <div>
                        {(() => {
                          const maxAllowedForCart = Math.min(
                            MAX_TOTAL_CUSTOMER_PHOTOS,
                            Math.max(1, cart.length) * MAX_PHOTOS_PER_PRODUCT
                          );
                          const allSlotsFull = customerPhotos.length >= maxAllowedForCart;
                          return (
                            <>
                              <button
                                id="pos-customer-camera-btn"
                                type="button"
                                disabled={allSlotsFull || isLoadingPhoto || isProcessing}
                                onClick={() => openCameraForProduct()}
                                className={`w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-semibold border transition active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed ${
                                  allSlotsFull
                                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                                    : 'bg-slate-950 hover:bg-slate-800 border-slate-700 text-slate-200'
                                }`}
                              >
                                {isLoadingPhoto ? (
                                  <>
                                    <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                                    <span>Inapakia picha...</span>
                                  </>
                                ) : (
                                  <>
                                    <Camera className="w-4 h-4 text-emerald-400 shrink-0" />
                                    <span>
                                      {allSlotsFull
                                        ? `Picha ${customerPhotos.length}/${maxAllowedForCart} Zimekamilika`
                                        : customerPhotos.length === 0
                                          ? `Piga Picha ya Bidhaa (Hiari · hadi ${MAX_PHOTOS_PER_PRODUCT}/bidhaa)`
                                          : `Piga Picha Nyingine (${customerPhotos.length}/${maxAllowedForCart})`}
                                    </span>
                                  </>
                                )}
                              </button>

                              {cart.length > 1 && (
                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                  {cart.map(ci => {
                                    const count = getProductPhotos(ci.product.id).length;
                                    const full = count >= MAX_PHOTOS_PER_PRODUCT;
                                    return (
                                      <button
                                        key={ci.product.id}
                                        type="button"
                                        disabled={full || isLoadingPhoto || isProcessing}
                                        onClick={() =>
                                          openCameraForProduct({
                                            id: ci.product.id,
                                            name: ci.product.name,
                                          })
                                        }
                                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-semibold transition max-w-full disabled:opacity-50 ${
                                          count > 0
                                            ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                                            : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-emerald-500/40'
                                        }`}
                                      >
                                        <Camera className="w-3 h-3 shrink-0 text-emerald-400" />
                                        <span className="truncate max-w-[115px]">{ci.product.name}</span>
                                        <span className="font-mono opacity-80">
                                          ({count}/{MAX_PHOTOS_PER_PRODUCT})
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}

                    {/* Captured original product pictures arranged vertically down */}
                    {customerPhotos.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {customerPhotos.map((photo, index) => (
                          <div
                            key={photo.id}
                            className="flex items-center justify-between gap-2.5 p-1.5 rounded-lg bg-slate-950 border border-slate-800"
                          >
                            <button
                              type="button"
                              onClick={() => setPreviewPhotoIndex(index)}
                              className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                              title="Bonyeza kuona picha kubwa (Full Screen)"
                            >
                              <img
                                src={photo.previewUrl}
                                alt={
                                  photo.productName
                                    ? `${photo.productName} - Picha ${index + 1}`
                                    : `Picha ya ${index + 1}`
                                }
                                className="w-11 h-11 rounded-lg object-cover border border-slate-700 shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold text-white truncate">
                                  {photo.productName ? photo.productName : `Picha ya ${index + 1}`}
                                </div>
                                <div className="text-[10px] text-slate-400 flex items-center gap-1.5">
                                  <span>Picha #{index + 1}</span>
                                  <span>·</span>
                                  <span className="font-mono">{formatPhotoSizeKb(photo.sizeKb)}</span>
                                  <span className="text-emerald-400 font-semibold">· Original</span>
                                </div>
                              </div>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveCustomerPhoto(photo.id)}
                              disabled={isProcessing}
                              aria-label={`Ondoa picha ya ${index + 1}`}
                              className="p-1.5 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition shrink-0 disabled:opacity-40"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {paymentMethod === 'CASH' && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400 text-[11px]">Pesa Iliyopokelewa</span>
                      <span className="text-slate-500 text-[9px]">Auto-filled with total</span>
                    </div>

                    <input
                      id="tender-amount-input"
                      type="number"
                      step="any"
                      min="0"
                      value={amountReceived}
                      onChange={e => setAmountReceived(e.target.value)}
                      className={`w-full bg-slate-900 border rounded-lg px-3 py-2 text-sm font-mono font-bold text-white focus:outline-none focus:ring-1 ${
                        isTenderBelowTotal
                          ? 'border-amber-500/60 focus:ring-amber-500'
                          : 'border-slate-800 focus:ring-blue-500'
                      }`}
                    />

                    {isTenderBelowTotal && (
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold text-amber-300 bg-amber-500/10 px-2 py-1 rounded border border-amber-500/30">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Pesa iliyopokelewa ipo chini ya jumla — mauzo yatakubaliwa.</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="bg-slate-900 border border-slate-800 rounded-xl p-2.5 space-y-1 text-xs">
                  <div className="flex justify-between text-slate-400 text-[11px]">
                    <span>Jumla Ndogo (Subtotal)</span>
                    <span className="font-mono">{formatCurrency(subtotal, settings.currencySymbol)}</span>
                  </div>
                  {overallDiscount > 0 && (
                    <div className="flex justify-between text-amber-400 text-[11px]">
                      <span>Punguzo (Discount)</span>
                      <span className="font-mono">
                        -{formatCurrency(overallDiscount, settings.currencySymbol)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm sm:text-base font-extrabold text-white pt-1.5 border-t border-slate-800">
                    <span>JUMLA KUU</span>
                    <span className="text-emerald-400 font-mono">
                      {formatCurrency(totalAmount, settings.currencySymbol)}
                    </span>
                  </div>
                </div>
              </div>

              {!isOnline && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-200 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <WifiOff className="w-4 h-4 text-rose-400 shrink-0" />
                    <span className="truncate font-semibold">
                      Hakuna intaneti — Mauzo mapya yamefungwa.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => verifyInternetConnection(true)}
                    disabled={isCheckingConnection}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 text-rose-100 text-[11px] font-semibold transition disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3 h-3 ${isCheckingConnection ? 'animate-spin' : ''}`} />
                    <span>Jaribu Tena</span>
                  </button>
                </div>
              )}

              <button
                id="complete-sale-btn"
                onClick={handleCompleteSale}
                disabled={!isOnline || cart.length === 0 || isProcessing}
                title="Kamilisha Mauzo (Ctrl+Enter)"
                className={`w-full py-3 rounded-xl font-bold text-sm shadow-xl transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 ${
                  !isOnline
                    ? 'bg-slate-800 text-rose-300 border border-rose-500/40'
                    : isCheckoutReady
                      ? isBackdatedSale
                        ? 'bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white shadow-amber-600/25'
                        : 'bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white shadow-blue-600/25'
                      : (assistantNameError && isAssistantMissing) || hasCustomerFieldError
                        ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-rose-600/25'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                }`}
              >
                {!isOnline ? (
                  <WifiOff className="w-5 h-5 text-rose-400" />
                ) : isProcessing ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <CheckCircle className="w-5 h-5" />
                )}
                <span>
                  {!isOnline
                    ? 'Hakuna Intaneti — Washa Intaneti Kufanya Mauzo'
                    : isProcessing && processingLabel
                      ? processingLabel
                      : isBackdatedSale
                        ? `Kamilisha Mauzo (${formatSaleDateChip(saleDate)} • ${formatCurrency(totalAmount, settings.currencySymbol)})`
                        : `Kamilisha Mauzo (${formatCurrency(totalAmount, settings.currencySymbol)})`}
                </span>
              </button>
            </div>
          );
        })()}
      </div>
    );
  };

  if (!canUserSell(currentUser)) {
    return (
      <div
        id="pos-selling-disabled-view"
        className="flex-1 flex items-center justify-center p-6 bg-slate-950 text-slate-100"
      >
        <div className="max-w-md w-full bg-slate-900 border border-rose-500/30 rounded-2xl p-6 text-center shadow-2xl space-y-3">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <Lock className="w-7 h-7" />
          </div>
          <h2 className="text-lg font-bold text-white">POS Selling Disabled</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Selling has been disabled for your account by an administrator. Contact your Admin or Shop Admin if you need POS access re-enabled.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      id="pos-terminal"
      className="flex-1 flex flex-col lg:flex-row overflow-hidden bg-slate-950 text-slate-100 select-none relative"
    >
      {/* Left / Main: Product Catalog & Search */}
      <div className="flex-1 flex flex-col border-r border-slate-800 overflow-hidden">
        <div className="p-2.5 sm:p-3.5 bg-slate-900 border-b border-slate-800 space-y-2">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                ref={searchInputRef}
                id="pos-search-input"
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Tafuta bidhaa kwa jina au SKU..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            {/* Sale Date Calendar Picker (Admin / Shop Admin only — hidden for regular sellers) */}
            {canBackdateSale && (
              <label
                id="pos-sale-date-picker"
                title={
                  isBackdatedSale
                    ? `Sale date: ${formatSaleDateFull(saleDate)} (tap to change)`
                    : 'Sale date: Today (tap to add previous-date sales)'
                }
                className={`relative shrink-0 inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer select-none transition active:scale-95 ${
                  isBackdatedSale
                    ? 'bg-amber-500/20 border-amber-500/50 text-amber-300 ring-1 ring-amber-500/30 shadow-sm shadow-amber-500/20'
                    : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                }`}
              >
                <Calendar
                  className={`w-4 h-4 shrink-0 ${isBackdatedSale ? 'text-amber-300' : 'text-blue-400'}`}
                />
                <span className="hidden sm:inline whitespace-nowrap">
                  {isBackdatedSale ? formatSaleDateChip(saleDate) : 'Today'}
                </span>
                {isBackdatedSale && (
                  <span className="sm:hidden text-[11px] whitespace-nowrap">
                    {formatSaleDateChip(saleDate)}
                  </span>
                )}
                <input
                  type="date"
                  value={saleDate}
                  max={todayYMD}
                  onClick={e => {
                    try {
                      (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                    } catch {
                      // Ignore browsers that open picker natively or disallow programmatic showPicker
                    }
                  }}
                  onChange={e => handleSaleDateChange(e.target.value)}
                  aria-label="Sale date"
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
              </label>
            )}

            {/* Voice Sale mic button */}
            <button
              type="button"
              onClick={isRecording ? stopVoiceRecording : startVoiceRecording}
              disabled={isParsingVoice || (!isRecording && !isOnline)}
              title={
                !isOnline
                  ? 'Hakuna intaneti — washa intaneti ili kuuza'
                  : isRecording
                    ? 'Stop recording (F2)'
                    : 'Speak the sale (F2)'
              }
              className={`p-2 rounded-xl border transition active:scale-95 disabled:opacity-50 shrink-0 ${
                isRecording
                  ? 'bg-blue-500 border-blue-300 text-white animate-pulse ring-2 ring-blue-400/50 shadow-lg shadow-blue-500/30'
                  : 'bg-blue-600 hover:bg-blue-500 border-blue-500 text-white shadow-sm shadow-blue-500/20'
              }`}
            >
              {isParsingVoice ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isRecording ? (
                <Square className="w-4 h-4" />
              ) : (
                <Mic className="w-4 h-4" />
              )}
            </button>
          </div>

          {/* Offline Sales Lock Banner */}
          {!isOnline && (
            <div
              id="pos-offline-lock-banner"
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs animate-in fade-in"
            >
              <div className="flex items-center gap-2 min-w-0">
                <WifiOff className="w-4 h-4 text-rose-400 shrink-0" />
                <span className="truncate">
                  <strong className="text-rose-100">Hakuna Intaneti:</strong> Mauzo mapya yamefungwa.
                  Washa intaneti (Data/Wi-Fi) ili kuuza.
                </span>
              </div>
              <button
                type="button"
                onClick={() => verifyInternetConnection(true)}
                disabled={isCheckingConnection}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 text-rose-100 text-[11px] font-semibold transition disabled:opacity-60"
              >
                <RefreshCw className={`w-3 h-3 ${isCheckingConnection ? 'animate-spin' : ''}`} />
                <span>{isCheckingConnection ? 'Inakagua...' : 'Angalia Tena'}</span>
              </button>
            </div>
          )}

          {/* Backdated Sale Notice Banner */}
          {isBackdatedSale && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-200 text-xs animate-in fade-in">
              <div className="flex items-center gap-2 min-w-0">
                <Calendar className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="truncate">
                  Recording sales for previous date:{' '}
                  <strong className="text-amber-100">{formatSaleDateFull(saleDate)}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSaleDate(todayYMD)}
                className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-500/25 hover:bg-amber-500/40 text-amber-100 text-[11px] font-semibold transition"
              >
                Back to Today
              </button>
            </div>
          )}

          {/* Voice warning banner */}
          {voiceWarning && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] animate-in fade-in">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span className="flex-1">{voiceWarning}</span>
              <button
                onClick={() => setVoiceWarning(null)}
                className="text-amber-400 hover:text-amber-200 shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 text-xs">
            <button
              onClick={() => setSelectedCategory('ALL')}
              className={`px-3 py-1.5 rounded-xl whitespace-nowrap text-xs font-semibold transition active:scale-95 ${
                selectedCategory === 'ALL'
                  ? 'bg-blue-600 text-white shadow'
                  : 'bg-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-700'
              }`}
            >
              Makundi Yote ({products.length})
            </button>
            {categories.map(cat => {
              const count = products.filter(p => p.categoryId === cat.id).length;
              return (
                <button
                  key={cat.id}
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`px-3 py-1.5 rounded-xl whitespace-nowrap text-xs font-semibold transition active:scale-95 ${
                    selectedCategory === cat.id
                      ? 'bg-blue-600 text-white shadow'
                      : 'bg-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  {cat.name} ({count})
                </button>
              );
            })}
          </div>

          {/* Result count hint */}
          {searchQuery && filteredProducts.length > 0 && (
            <div className="flex items-center gap-1 text-[10px] text-slate-500">
              <TrendingUp className="w-3 h-3 text-emerald-400 shrink-0" />
              <span className="truncate">
                Found{' '}
                <span className="text-slate-300 font-semibold">{filteredProducts.length}</span>{' '}
                matches for "{searchQuery}"
              </span>
            </div>
          )}
        </div>

        {/* Product List (Only shows when searching) */}
        <div className="flex-1 p-2.5 sm:p-4 overflow-y-auto pb-24 lg:pb-4">
          {!searchQuery ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 text-slate-500 opacity-60">
              <Search className="w-12 h-12 mb-3 text-slate-700" />
              <p className="text-sm font-medium text-slate-400">Search for a product to start</p>
              <p className="text-xs text-slate-600 mt-1 max-w-[250px]">
                Type a name or SKU above, or use the mic to speak the sale.
              </p>
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 text-slate-500">
              <Layers className="w-10 h-10 mb-2 opacity-40" />
              <p className="text-sm font-medium text-slate-400">Hakuna bidhaa inayolingana</p>
              <p className="text-xs text-slate-600 mt-1">Jaribu neno lingine au SKU.</p>
            </div>
          ) : (
            <>
              <div className="space-y-2 w-full">
                {visibleProducts.map(product => {
                  const isOutOfStock = product.currentStock <= 0;
                  const isLowStock =
                    product.currentStock > 0 && product.currentStock <= product.minStock;
                  const unitsSold = salesCountMap.get(product.id) || 0;
                  const decimalUnit = isDecimalUnit(product.unit);

                  return (
                    <div
                      key={product.id}
                      id={`pos-product-${product.id}`}
                      onClick={() => !isOutOfStock && addToCart(product)}
                      className={`p-3 rounded-xl border transition-all flex items-center justify-between gap-3 group cursor-pointer active:scale-[0.99] ${
                        isOutOfStock
                          ? 'bg-slate-900/40 border-slate-800/60 opacity-50'
                          : 'bg-slate-900 border-slate-800 hover:border-blue-500/50 hover:bg-slate-850 shadow-sm'
                      }`}
                    >
                      <div className="flex items-center gap-3 flex-1 min-w-0">
                        <ProductThumbnail
                          product={product}
                          size="sm"
                          onClick={() => {
                            setViewingProduct(product);
                            setIsViewerOpen(true);
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="text-sm font-semibold text-white truncate">
                              {product.name}
                            </h4>
                            {unitsSold > 0 && (
                              <span
                                className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 font-bold shrink-0"
                                title={`${unitsSold} units sold`}
                              >
                                🔥 {Number(unitsSold.toFixed(2))}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-xs text-slate-400 mt-1 flex-wrap">
                            <span className="font-mono">{product.sku}</span>
                            <span className="text-slate-600">•</span>
                            <span
                              className={
                                isOutOfStock
                                  ? 'text-rose-400 font-bold'
                                  : isLowStock
                                    ? 'text-amber-400 font-bold'
                                    : ''
                              }
                            >
                              {isOutOfStock
                                ? 'Out of Stock'
                                : `${product.currentStock} ${product.unit} left`}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <span className="text-sm font-bold text-emerald-400 font-mono">
                            {formatCurrency(product.sellingPrice, settings.currencySymbol)}
                          </span>
                          {decimalUnit && (
                            <div className="text-[9px] text-slate-500 font-normal">
                              per {product.unit}
                            </div>
                          )}
                        </div>
                        <div className="w-8 h-8 rounded-lg bg-blue-600/20 group-hover:bg-blue-600 flex items-center justify-center text-blue-300 group-hover:text-white transition">
                          <Plus className="w-4 h-4" />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* See More / See Less Footer */}
              {filteredProducts.length > PAGE_SIZE && (
                <div className="mt-4 pt-4 border-t border-slate-800/60 w-full flex items-center justify-between">
                  <div className="text-[11px] text-slate-500">
                    Showing {Math.min(visibleCount, filteredProducts.length)} of{' '}
                    {filteredProducts.length}
                  </div>
                  <div className="flex items-center gap-2">
                    {visibleCount > PAGE_SIZE && (
                      <button
                        onClick={handleSeeLess}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                      >
                        Show Less
                      </button>
                    )}
                    {hasMore && (
                      <button
                        onClick={handleSeeMore}
                        disabled={isLoadingMore}
                        className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow transition disabled:opacity-60"
                      >
                        {isLoadingMore ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        <span>More</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Floating Bottom Cart Bar for Narrow/Mobile Viewports */}
      {cart.length > 0 && (
        <div className="lg:hidden fixed bottom-14 left-2 right-2 z-30 animate-in slide-in-from-bottom-3 duration-200">
          <button
            id="mobile-view-cart-sticky-bar"
            onClick={() => setIsMobileCartOpen(true)}
            className="w-full p-3 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-2xl flex items-center justify-between font-semibold text-xs border border-blue-400/30 active:scale-95"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center font-mono font-bold">
                {cartItemsLabel}
              </div>
              <div className="text-left">
                <div className="text-[11px] text-blue-100">Kikapu cha Mauzo</div>
                <div className="text-sm font-extrabold font-mono text-white">
                  {formatCurrency(totalAmount, settings.currencySymbol)}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 bg-white/20 px-3 py-1.5 rounded-xl text-xs font-bold">
              <span>Lipia Sasa</span>
              <ChevronUp className="w-4 h-4" />
            </div>
          </button>
        </div>
      )}

      {/* Mobile Cart & Checkout Bottom Sheet Modal */}
      {isMobileCartOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex flex-col justify-end bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div
            className="fixed inset-0"
            onClick={() => {
              setCartSearchQuery('');
              setIsMobileCartOpen(false);
            }}
          />
          <div className="relative bg-slate-900 border-t border-slate-800 rounded-t-3xl h-[92vh] flex flex-col shadow-2xl z-10 overflow-hidden">
            <div className="w-12 h-1.5 bg-slate-700 rounded-full mx-auto my-2 shrink-0" />
            {renderCartItemsAndCheckout()}
          </div>
        </div>
      )}

      {/* Desktop Right Sidebar Cart & Checkout */}
      <div className="hidden lg:flex w-[400px] xl:w-[440px] bg-slate-900 flex-col justify-between shrink-0 overflow-hidden border-l border-slate-800">
        {renderCartItemsAndCheckout()}
      </div>

      {/* Product Image Gallery / Viewer Modal */}
      <ProductImageViewerModal
        product={viewingProduct}
        isOpen={isViewerOpen}
        onClose={() => setIsViewerOpen(false)}
        currencySymbol={settings.currencySymbol}
      />

      {/* Voice Sale Preview Modal */}
      {voiceDraft && (
        <VoiceSalePreview
          result={voiceDraft}
          defaultPaymentMethod={paymentMethod}
          currencySymbol={settings.currencySymbol}
          isOnline={isOnline}
          onCancel={() => setVoiceDraft(null)}
          onConfirm={async payload => {
            if (!currentUser) return;
            if (!CloudflareApi.isOnline() || !isOnline) {
              setIsOnline(false);
              addToast({
                type: 'error',
                title: 'Hakuna Intaneti',
                description:
                  'Huwezi kukamilisha mauzo mapya bila intaneti. Washa intaneti kwanza.',
              });
              return;
            }
            if (isSalesAssistantRequired && !assistantName.trim()) {
              addDraftToCart(mapPreviewItemsToDraft(payload.items));
              setPaymentMethod(payload.paymentMethod as PaymentMethod);
              setVoiceDraft(null);
              if (window.innerWidth < 1024) setIsMobileCartOpen(true);
              setAssistantNameError(true);
              window.setTimeout(() => {
                assistantSelectRef.current?.focus();
                (assistantFieldRef.current || assistantSelectRef.current)?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'center',
                });
              }, 120);
              addToast({
                type: 'error',
                title: 'Jina la Muuzaji Linahitajika',
                description:
                  shopAssistants.length > 0
                    ? 'Tafadhali chagua Jina la Muuzaji kabla ya kukamilisha mauzo.'
                    : 'Hakuna Shop Assistants waliosajiliwa kwenye duka hili. Muombe Shop Admin awaongeze kwenye Shops.',
              });
              return;
            }

            if (
              isCustomerDetailsActive &&
              (!customerName.trim() || !customerPhone.trim())
            ) {
              addDraftToCart(mapPreviewItemsToDraft(payload.items));
              setPaymentMethod(payload.paymentMethod as PaymentMethod);
              setVoiceDraft(null);
              if (window.innerWidth < 1024) setIsMobileCartOpen(true);
              window.setTimeout(() => {
                validateCustomerDetailsIfEnabled();
              }, 120);
              return;
            }

            const belowPurchaseVoiceItem = payload.items.find(i => {
              const matchedProd = products.find(p => p.id === i.productId);
              const minPrice = Number(matchedProd?.purchasePrice || 0);
              return minPrice > 0 && Number(i.unitPrice) < minPrice;
            });
            if (belowPurchaseVoiceItem) {
              const matchedProd = products.find(p => p.id === belowPurchaseVoiceItem.productId);
              addToast({
                type: 'error',
                title: 'Bei Hairuhusiwi',
                description: `Huwezi kuuza ${matchedProd?.name || 'bidhaa'} chini ya bei ya kununulia (${formatCurrency(matchedProd?.purchasePrice || 0, settings.currencySymbol)}).`,
              });
              return;
            }

            setIsProcessing(true);
            setProcessingLabel('Inahakikisha intaneti...');

            try {
              const hasLiveInternet = await verifyInternetConnection(false);
              if (!hasLiveInternet) {
                addToast({
                  type: 'error',
                  title: 'Hakuna Intaneti',
                  description:
                    'Imeshindwa kuunganisha na intaneti. Mauzo mapya hayawezi kufanywa bila intaneti.',
                });
                return;
              }

              const customerRecordId = isCustomerDetailsActive ? generateUUID() : '';
              const uploadedEntries = customerRecordId
                ? await uploadCustomerPhotosToR2(customerRecordId)
                : [];
              setProcessingLabel('Inakamilisha mauzo...');

              const effectiveDate = canBackdateSale ? saleDate || todayYMD : todayYMD;

              // Customer info is NEVER added to sale notes or All Sales Reports
              const salePayload = {
                shopId:
                  targetShopId === 'ALL'
                    ? dbState.shops[0]?.id || ''
                    : targetShopId || dbState.shops[0]?.id || '',
                items: payload.items.map(i => ({
                  productId: i.productId,
                  quantity: i.quantity,
                  unitPrice: i.unitPrice,
                  discount: 0,
                })),
                paymentMethod: payload.paymentMethod as PaymentMethod,
                discount: 0,
                amountReceived: payload.items.reduce(
                  (sum, i) => sum + i.unitPrice * i.quantity,
                  0
                ),
                notes: 'Voice AI Sale',
                assistantName: isSalesAssistantRequired
                  ? assistantName.trim() || undefined
                  : undefined,
                saleDate: effectiveDate,
              };

              const result = await SalesService.createSale(salePayload, currentUser);
              setVoiceDraft(null);

              if (result.success && result.sale) {
                if (customerRecordId) {
                  await persistCustomerRecordForSale(
                    customerRecordId,
                    uploadedEntries,
                    result.sale
                  );
                }
                addToast({
                  type: 'success',
                  title: isBackdatedSale
                    ? `Sale Recorded (${formatSaleDateFull(effectiveDate)})`
                    : 'Sale Completed Successfully',
                  description: `Receipt #${result.sale.receiptNumber} generated via Voice AI.`,
                });
                showReceipt(result.sale);
                clearCart();
              } else {
                addToast({
                  type: 'error',
                  title: 'Voice Sale Failed',
                  description: result.error || 'Could not complete transaction.',
                });
              }
            } catch (err: any) {
              addToast({
                type: 'error',
                title: 'Imeshindwa Kuhifadhi Taarifa za Mteja',
                description:
                  err?.message ||
                  'Imeshindwa kupakia picha za mteja kabla ya kukamilisha mauzo.',
              });
            } finally {
              setIsProcessing(false);
              setProcessingLabel('');
            }
          }}
        />
      )}

      {/* In-App Multi-Photo Live Camera Modal */}
      <InAppCameraModal
        isOpen={isCameraModalOpen}
        productName={cameraTarget?.productName}
        maxPhotos={MAX_PHOTOS_PER_PRODUCT}
        existingPhotos={
          cameraTarget?.productId
            ? customerPhotos.filter(p => p.productId === cameraTarget.productId)
            : customerPhotos.filter(p => !p.productId)
        }
        onCapture={handleInAppCameraCapture}
        onRemovePhoto={handleRemoveCustomerPhoto}
        onFallbackFilePick={handleFallbackPhotoFiles}
        onClose={() => {
          setIsCameraModalOpen(false);
          setCameraTarget(null);
        }}
      />

      {/* Full-screen Zoomable Customer Photo Preview */}
      {previewPhotoIndex !== null && customerPhotos.length > 0 && (
        <FullScreenImageLightbox
          images={customerPhotos.map((p, idx) => ({
            url: p.previewUrl,
            caption: p.productName
              ? `${p.productName} · Picha #${idx + 1} (${formatPhotoSizeKb(p.sizeKb)} Original)`
              : `Picha ya Bidhaa #${idx + 1} (${formatPhotoSizeKb(p.sizeKb)} Original)`,
          }))}
          initialIndex={previewPhotoIndex}
          onClose={() => setPreviewPhotoIndex(null)}
        />
      )}
    </div>
  );
};
