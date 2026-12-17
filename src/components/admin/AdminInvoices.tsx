import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  FileText,
  Plus,
  Trash2,
  Printer,
  Download,
  Edit3,
  Eye,
  Search,
  Store,
  Upload,
  CheckCircle2,
  Loader2,
  PenTool,
  RotateCcw,
  ArrowLeft,
  X,
  FolderOpen,
  Package,
  Minus,
  ChevronDown,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  InvoiceItem,
  InvoiceStorageService,
  LocalInvoice,
  formatInvoiceDateDDMMYYYY,
  formatInvoiceMoney,
} from '../../services/invoiceStorageService';
import { downloadInvoicePdf, printInvoicePdf } from '../../utils/invoicePdf';
import { generateUUID } from '../../utils/crypto';
import { InvoiceDocumentPreview } from './InvoiceDocumentPreview';

interface DraftLineItem {
  id: string;
  productId?: string;
  productName: string;
  quantity: string;
  rate: string;
}

const INVOICE_SEARCH_PAGE_SIZE = 15;

const getTodayYMD = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

const prepareImageForLocalStorage = async (file: File, maxWidth = 720): Promise<string> => {
  const rawUrl = await readFileAsDataUrl(file);
  if (typeof Image === 'undefined') return rawUrl;

  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(rawUrl);
          return;
        }
        // Keep exact original if already compact
        if (w <= maxWidth && rawUrl.length <= 280_000) {
          resolve(rawUrl);
          return;
        }
        const scale = Math.min(1, maxWidth / w);
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.clearRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const isPngOrWebp = /image\/(png|webp|svg)/i.test(file.type);
        const out = isPngOrWebp
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', 0.9);
        resolve(out.length < rawUrl.length ? out : rawUrl);
      } catch {
        resolve(rawUrl);
      }
    };
    img.onerror = () => resolve(rawUrl);
    img.src = rawUrl;
  });
};

const parsePositiveNum = (val: string): number => {
  const cleaned = String(val || '').replace(/,/g, '').trim();
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

export const AdminInvoices: React.FC = () => {
  const { availableShops, currentShop, dbState, addToast } = useApp();

  const [savedInvoices, setSavedInvoices] = useState<LocalInvoice[]>(() =>
    InvoiceStorageService.getAllInvoices()
  );
  const [activeView, setActiveView] = useState<'editor' | 'saved' | 'ready'>('editor');
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  const [activePreviewInvoice, setActivePreviewInvoice] = useState<LocalInvoice | null>(null);

  // Non-blocking creation progress & export busy states
  const [creationProgress, setCreationProgress] = useState<number | null>(null);
  const progressRafRef = useRef<number | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [confirmDeleteInvoice, setConfirmDeleteInvoice] = useState<LocalInvoice | null>(null);

  // Saved invoices search filter
  const [savedSearch, setSavedSearch] = useState('');

  // Product catalog quick-picker search (hidden until user types)
  const [productSearch, setProductSearch] = useState('');
  const [invoiceSearchVisibleLimit, setInvoiceSearchVisibleLimit] = useState<number>(
    INVOICE_SEARCH_PAGE_SIZE
  );
  const invoiceProductSearchRef = useRef<HTMLInputElement | null>(null);

  // Selected Shop (Invoice ALWAYS displays Shop details, never Company)
  const initialShopId =
    currentShop?.id || availableShops[0]?.id || dbState.shops[0]?.id || '';
  const [shopId, setShopId] = useState<string>(initialShopId);

  // Shop header fields
  const [shopLogoUrl, setShopLogoUrl] = useState<string>('');
  const [shopName, setShopName] = useState<string>('');
  const [shopSubtitle, setShopSubtitle] = useState<string>('');
  const [shopAddress, setShopAddress] = useState<string>('');
  const [shopPhone, setShopPhone] = useState<string>('');
  const [shopEmail, setShopEmail] = useState<string>('');
  const [shopTaxId, setShopTaxId] = useState<string>('');

  // Invoice metadata & Bill To / Ship To
  const [invoiceNumber, setInvoiceNumber] = useState<string>(() =>
    InvoiceStorageService.getNextInvoiceNumber(initialShopId)
  );
  const [invoiceDate, setInvoiceDate] = useState<string>(() => getTodayYMD());
  const [currencyPrefix, setCurrencyPrefix] = useState<string>('Sh');

  const [billToName, setBillToName] = useState<string>('');
  const [billToAddress, setBillToAddress] = useState<string>('');
  const [billToEmail, setBillToEmail] = useState<string>('');
  const [billToPhone, setBillToPhone] = useState<string>('');
  const [billToTaxId, setBillToTaxId] = useState<string>('');
  const [shipTo, setShipTo] = useState<string>('');

  // Line items
  const [items, setItems] = useState<DraftLineItem[]>([]);

  // Totals, Notes, Signature, Footer
  const [amountPaid, setAmountPaid] = useState<string>('0');
  const [pleaseNote, setPleaseNote] = useState<string>('');
  const [signatureName, setSignatureName] = useState<string>('');
  const [signatureImageUrl, setSignatureImageUrl] = useState<string>('');
  const [payableTo, setPayableTo] = useState<string>('');
  const [bankingDetails, setBankingDetails] = useState<string>('');
  const [otherDetails, setOtherDetails] = useState<string>('Thanks');

  // Add Product Outside Stock modal
  const [isOutsideStockModalOpen, setIsOutsideStockModalOpen] = useState(false);
  const [outsideProductName, setOutsideProductName] = useState('');
  const [outsideProductQty, setOutsideProductQty] = useState('1');
  const [outsideProductRate, setOutsideProductRate] = useState('');
  const outsideNameInputRef = useRef<HTMLInputElement | null>(null);

  // Interactive Signature Pad Modal
  const [isSignaturePadOpen, setIsSignaturePadOpen] = useState(false);
  const sigCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingSigRef = useRef(false);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const sigUploadInputRef = useRef<HTMLInputElement | null>(null);

  const shopsList = availableShops.length > 0 ? availableShops : dbState.shops;

  // Collapsed vs editing state for locally-remembered Shop Info, Logo, Signature & Banking Footer
  const [isEditingShopInfo, setIsEditingShopInfo] = useState<boolean>(true);
  const [isEditingSignature, setIsEditingSignature] = useState<boolean>(true);
  const [isEditingFooter, setIsEditingFooter] = useState<boolean>(true);

  const persistShopPatch = (
    patch: Partial<{
      shopLogoUrl?: string;
      shopName: string;
      shopSubtitle?: string;
      shopAddress?: string;
      shopPhone?: string;
      shopEmail?: string;
      shopTaxId?: string;
      currencyPrefix?: string;
      payableTo?: string;
      bankingDetails?: string;
      otherDetails?: string;
      signatureName?: string;
      signatureImageUrl?: string;
    }>,
    explicitShopId?: string
  ) => {
    const targetKey = explicitShopId || shopId || initialShopId || '__default_shop__';
    InvoiceStorageService.updateShopProfilePatch(targetKey, patch);
  };

  // Populate Shop details & saved shop invoice defaults when shopId changes
  const applyShopDefaults = (targetShopId: string, updateInvNumber: boolean) => {
    const effectiveKey = targetShopId || '__default_shop__';
    const shopObj = shopsList.find(s => s.id === targetShopId);
    const savedProfile = InvoiceStorageService.getShopProfile(effectiveKey);

    const nextName = savedProfile?.shopName || shopObj?.name || '';
    const nextSubtitle = savedProfile?.shopSubtitle || '';
    const nextAddress = savedProfile?.shopAddress ?? shopObj?.address ?? '';
    const nextPhone = savedProfile?.shopPhone ?? shopObj?.phone ?? '';
    const nextEmail = savedProfile?.shopEmail || '';
    const nextTaxId = savedProfile?.shopTaxId || '';
    const nextLogo = savedProfile?.shopLogoUrl || '';
    const nextCurrency = savedProfile?.currencyPrefix || 'Sh';
    const nextPayable = savedProfile?.payableTo || '';
    const nextBanking = savedProfile?.bankingDetails || '';
    const nextOther = savedProfile?.otherDetails ?? 'Thanks';
    const nextSigName = savedProfile?.signatureName || '';
    const nextSigImg = savedProfile?.signatureImageUrl || '';

    setShopName(nextName);
    setShopSubtitle(nextSubtitle);
    setShopAddress(nextAddress);
    setShopPhone(nextPhone);
    setShopEmail(nextEmail);
    setShopTaxId(nextTaxId);
    setShopLogoUrl(nextLogo);
    setCurrencyPrefix(nextCurrency);
    setPayableTo(nextPayable);
    setBankingDetails(nextBanking);
    setOtherDetails(nextOther);
    setSignatureName(nextSigName);
    setSignatureImageUrl(nextSigImg);

    // Don't re-ask once saved locally; user can click "Change" anytime
    const hasRememberedShop = Boolean(
      savedProfile &&
        (savedProfile.shopName ||
          savedProfile.shopLogoUrl ||
          savedProfile.shopAddress ||
          savedProfile.shopPhone ||
          savedProfile.shopEmail ||
          savedProfile.shopTaxId ||
          savedProfile.shopSubtitle)
    );
    const hasRememberedSignature = Boolean(
      savedProfile && (savedProfile.signatureImageUrl || savedProfile.signatureName)
    );
    const hasRememberedFooter = Boolean(
      savedProfile && (savedProfile.payableTo || savedProfile.bankingDetails)
    );

    setIsEditingShopInfo(!hasRememberedShop);
    setIsEditingSignature(!hasRememberedSignature);
    setIsEditingFooter(!hasRememberedFooter);

    if (updateInvNumber) {
      setInvoiceNumber(InvoiceStorageService.getNextInvoiceNumber(targetShopId));
    }
  };

  // Initialize defaults on mount and handle async shop loading
  const initializedRef = useRef(false);
  useEffect(() => {
    if (!shopId && shopsList.length > 0) {
      const nextId = currentShop?.id || shopsList[0].id;
      setShopId(nextId);
      return;
    }
    if (initializedRef.current) return;
    initializedRef.current = true;
    applyShopDefaults(shopId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId, shopsList.length]);

  const handleShopChange = (nextShopId: string) => {
    setShopId(nextShopId);
    setProductSearch('');
    setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE);
    if (!editingInvoiceId) {
      applyShopDefaults(nextShopId, true);
    } else {
      const shopObj = shopsList.find(s => s.id === nextShopId);
      const savedProfile = InvoiceStorageService.getShopProfile(nextShopId);
      setShopName(savedProfile?.shopName || shopObj?.name || '');
      if (savedProfile?.shopAddress || shopObj?.address) {
        setShopAddress(savedProfile?.shopAddress || shopObj?.address || '');
      }
      if (savedProfile?.shopPhone || shopObj?.phone) {
        setShopPhone(savedProfile?.shopPhone || shopObj?.phone || '');
      }
    }
  };

  // Shop's products for quick-pick (hidden until searched, matching Debt Management)
  const shopProducts = useMemo(() => {
    return (dbState.products || []).filter(
      p => p.status === 'ACTIVE' && (!shopId || p.shopId === shopId || !p.shopId)
    );
  }, [dbState.products, shopId]);

  const selectedInvoiceShop = useMemo(
    () => shopsList.find(s => s.id === shopId),
    [shopsList, shopId]
  );

  const matchedShopProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return [];

    const tokens = q.split(/\s+/).filter(Boolean);
    const matched = shopProducts.filter(p => {
      const cf = p.customFields;
      const hay = [
        p.name,
        p.variation || '',
        p.sku || '',
        p.barcode || '',
        cf?.field1 || '',
        cf?.field2 || '',
        cf?.field3 || '',
        cf?.field4 || '',
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every(t => hay.includes(t));
    });

    matched.sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(q) ? 1 : 0;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 1 : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;
      const aQty = Number(a.currentStock || 0);
      const bQty = Number(b.currentStock || 0);
      if (bQty !== aQty) return bQty - aQty;
      return a.name.localeCompare(b.name);
    });

    return matched;
  }, [shopProducts, productSearch]);

  // Live numeric calculations
  const computedItems: InvoiceItem[] = useMemo(() => {
    return items.map(row => {
      const qty = parsePositiveNum(row.quantity);
      const rate = parsePositiveNum(row.rate);
      return {
        id: row.id,
        productId: row.productId,
        productName: row.productName.trim(),
        quantity: qty,
        rate,
        amount: qty * rate,
      };
    });
  }, [items]);

  const totalAmount = useMemo(
    () => computedItems.reduce((sum, it) => sum + it.amount, 0),
    [computedItems]
  );
  const parsedPaid = parsePositiveNum(amountPaid);
  const balanceAmount = Math.max(0, totalAmount - parsedPaid);

  const invoiceReadiness = useMemo(() => {
    const hasShop = shopName.trim().length > 0;
    const hasNumber = invoiceNumber.trim().length > 0;
    const hasCustomer = billToName.trim().length > 0;
    const hasProducts = computedItems.some(
      it => it.productName.trim().length > 0 && it.quantity > 0
    );
    const steps = [
      { label: 'Shop', done: hasShop },
      { label: 'Invoice #', done: hasNumber },
      { label: 'Customer', done: hasCustomer },
      { label: 'Products', done: hasProducts },
    ];
    const completed = steps.filter(s => s.done).length;
    const percent = Math.round((completed / steps.length) * 100);
    return { steps, completed, total: steps.length, percent };
  }, [shopName, invoiceNumber, billToName, computedItems]);

  useEffect(() => {
    return () => {
      if (progressRafRef.current !== null) {
        cancelAnimationFrame(progressRafRef.current);
      }
    };
  }, []);

  // Live preview invoice object for real-time desktop preview
  const liveDraftInvoice: LocalInvoice = useMemo(
    () => ({
      id: editingInvoiceId || 'draft',
      invoiceNumber: invoiceNumber.trim() || 'INV1',
      invoiceDate: invoiceDate || getTodayYMD(),
      shopId,
      shopLogoUrl: shopLogoUrl || undefined,
      shopName: shopName.trim() || shopsList.find(s => s.id === shopId)?.name || 'Shop',
      shopSubtitle: shopSubtitle.trim() || undefined,
      shopAddress: shopAddress.trim() || undefined,
      shopPhone: shopPhone.trim() || undefined,
      shopEmail: shopEmail.trim() || undefined,
      shopTaxId: shopTaxId.trim() || undefined,
      billToName: billToName.trim(),
      billToAddress: billToAddress.trim() || undefined,
      billToEmail: billToEmail.trim() || undefined,
      billToPhone: billToPhone.trim() || undefined,
      billToTaxId: billToTaxId.trim() || undefined,
      shipTo: shipTo.trim() || undefined,
      items: computedItems.filter(it => it.productName || it.rate > 0),
      currencyPrefix: currencyPrefix.trim() || 'Sh',
      total: totalAmount,
      grandTotal: totalAmount,
      amountPaid: parsedPaid,
      balance: balanceAmount,
      pleaseNote: pleaseNote.trim() || undefined,
      signatureName: signatureName.trim() || undefined,
      signatureImageUrl: signatureImageUrl || undefined,
      payableTo: payableTo.trim() || undefined,
      bankingDetails: bankingDetails.trim() || undefined,
      otherDetails: otherDetails.trim() || undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    [
      editingInvoiceId,
      invoiceNumber,
      invoiceDate,
      shopId,
      shopLogoUrl,
      shopName,
      shopsList,
      shopSubtitle,
      shopAddress,
      shopPhone,
      shopEmail,
      shopTaxId,
      billToName,
      billToAddress,
      billToEmail,
      billToPhone,
      billToTaxId,
      shipTo,
      computedItems,
      currencyPrefix,
      totalAmount,
      parsedPaid,
      balanceAmount,
      pleaseNote,
      signatureName,
      signatureImageUrl,
      payableTo,
      bankingDetails,
      otherDetails,
    ]
  );

  // Filtered saved invoices
  const filteredSavedInvoices = useMemo(() => {
    const q = savedSearch.trim().toLowerCase();
    if (!q) return savedInvoices;
    return savedInvoices.filter(inv => {
      const inNum = (inv.invoiceNumber || '').toLowerCase().includes(q);
      const inCust = (inv.billToName || '').toLowerCase().includes(q);
      const inShop = (inv.shopName || '').toLowerCase().includes(q);
      const inPhone = (inv.billToPhone || '').toLowerCase().includes(q);
      const inItems = (inv.items || []).some(it =>
        (it.productName || '').toLowerCase().includes(q)
      );
      return inNum || inCust || inShop || inPhone || inItems;
    });
  }, [savedInvoices, savedSearch]);

  // Handlers for line items
  const openOutsideStockModal = () => {
    setOutsideProductName('');
    setOutsideProductQty('1');
    setOutsideProductRate('');
    setIsOutsideStockModalOpen(true);
    window.requestAnimationFrame(() => {
      outsideNameInputRef.current?.focus();
    });
  };

  const handleAddOutsideStockProduct = (addAnother: boolean = false) => {
    const cleanName = outsideProductName.trim();
    const qtyNum = parsePositiveNum(outsideProductQty);
    const rateNum = parsePositiveNum(outsideProductRate);

    if (!cleanName) {
      addToast({
        type: 'error',
        title: 'Product Name Required',
        description: 'Enter a name or description for the product outside stock.',
      });
      outsideNameInputRef.current?.focus();
      return;
    }

    if (qtyNum <= 0) {
      addToast({
        type: 'error',
        title: 'Invalid Quantity',
        description: 'Quantity must be greater than 0.',
      });
      return;
    }

    setItems(prev => {
      const nextItem: DraftLineItem = {
        id: generateUUID(),
        productId: undefined,
        productName: cleanName,
        quantity: outsideProductQty.trim() || '1',
        rate: outsideProductRate.trim() ? String(rateNum) : '0',
      };
      if (prev.length === 1 && !prev[0].productName.trim() && !prev[0].rate.trim()) {
        return [{ ...nextItem, id: prev[0].id }];
      }
      return [nextItem, ...prev];
    });

    if (addAnother) {
      setOutsideProductName('');
      setOutsideProductQty('1');
      setOutsideProductRate('');
      window.requestAnimationFrame(() => {
        outsideNameInputRef.current?.focus();
      });
    } else {
      setIsOutsideStockModalOpen(false);
    }
  };

  const addProductFromCatalog = (product: {
    id: string;
    name: string;
    variation?: string;
    sellingPrice: number;
    proposedSellingPrice?: number;
  }) => {
    const label = product.variation ? `${product.name} (${product.variation})` : product.name;
    const defaultRate =
      product.proposedSellingPrice && product.proposedSellingPrice > 0
        ? product.proposedSellingPrice
        : product.sellingPrice || 0;

    setItems(prev => {
      const cleaned = prev.filter(
        r => !(prev.length === 1 && !r.productName.trim() && !r.rate.trim())
      );
      const existingIdx = cleaned.findIndex(r => r.productId === product.id);
      if (existingIdx !== -1) {
        const currentQty = parsePositiveNum(cleaned[existingIdx].quantity);
        const updatedRow: DraftLineItem = {
          ...cleaned[existingIdx],
          quantity: String(Number((currentQty + 1).toFixed(4))),
        };
        return [updatedRow, ...cleaned.filter((_, idx) => idx !== existingIdx)];
      }
      return [
        {
          id: generateUUID(),
          productId: product.id,
          productName: label,
          quantity: '1',
          rate: String(defaultRate),
        },
        ...cleaned,
      ];
    });
    setProductSearch('');
    setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE);
  };

  const handleInvoiceSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setProductSearch('');
      setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE);
      return;
    }
    if (e.key === 'Enter' && productSearch.trim()) {
      e.preventDefault();
      const q = productSearch.trim().toLowerCase();
      const exact = matchedShopProducts.find(
        p =>
          (p.barcode || '').toLowerCase() === q ||
          (p.sku || '').toLowerCase() === q
      );
      if (exact) {
        addProductFromCatalog(exact);
        return;
      }
      if (matchedShopProducts.length === 1) {
        addProductFromCatalog(matchedShopProducts[0]);
      }
    }
  };

  const updateRow = (id: string, field: keyof DraftLineItem, value: string) => {
    setItems(prev => prev.map(row => (row.id === id ? { ...row, [field]: value } : row)));
  };

  const stepRowQty = (id: string, delta: number) => {
    setItems(prev =>
      prev.map(row => {
        if (row.id !== id) return row;
        const curr = parsePositiveNum(row.quantity);
        const next = Math.max(0.1, Number((curr + delta).toFixed(4)));
        return { ...row, quantity: String(next) };
      })
    );
  };

  const removeRow = (id: string) => {
    setItems(prev => prev.filter(row => row.id !== id));
  };

  // Logo & Signature image uploads (saved immediately to localStorage)
  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      addToast({ type: 'error', title: 'Invalid Image', description: 'Please select an image file.' });
      return;
    }
    try {
      const dataUrl = await prepareImageForLocalStorage(file, 720);
      setShopLogoUrl(dataUrl);
      persistShopPatch({ shopLogoUrl: dataUrl });
      addToast({
        type: 'success',
        title: 'Shop Logo Saved',
        description: 'Shop logo remembered locally for future invoices.',
      });
    } catch {
      addToast({ type: 'error', title: 'Upload Failed', description: 'Could not read logo image.' });
    }
  };

  const handleSignatureUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      addToast({ type: 'error', title: 'Invalid Image', description: 'Please select an image file.' });
      return;
    }
    try {
      const dataUrl = await prepareImageForLocalStorage(file, 640);
      setSignatureImageUrl(dataUrl);
      persistShopPatch({ signatureImageUrl: dataUrl });
      addToast({
        type: 'success',
        title: 'Signature Saved',
        description: 'Signature remembered locally for future invoices.',
      });
    } catch {
      addToast({ type: 'error', title: 'Upload Failed', description: 'Could not read signature image.' });
    }
  };

  // Signature Canvas Pad drawing helpers
  const getCanvasPoint = (
    canvas: HTMLCanvasElement,
    e: React.MouseEvent | React.TouchEvent
  ) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    if ('touches' in e && e.touches.length > 0) {
      return {
        x: (e.touches[0].clientX - rect.left) * scaleX,
        y: (e.touches[0].clientY - rect.top) * scaleY,
      };
    }
    const me = e as React.MouseEvent;
    return {
      x: (me.clientX - rect.left) * scaleX,
      y: (me.clientY - rect.top) * scaleY,
    };
  };

  const startSigDraw = (e: React.MouseEvent | React.TouchEvent) => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    isDrawingSigRef.current = true;
    const pt = getCanvasPoint(canvas, e);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
  };

  const moveSigDraw = (e: React.MouseEvent | React.TouchEvent) => {
    if (!isDrawingSigRef.current) return;
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pt = getCanvasPoint(canvas, e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  };

  const endSigDraw = () => {
    isDrawingSigRef.current = false;
  };

  const clearSigCanvas = () => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  const saveDrawnSignature = () => {
    const canvas = sigCanvasRef.current;
    if (!canvas) return;
    const dataUrl = canvas.toDataURL('image/png');
    setSignatureImageUrl(dataUrl);
    persistShopPatch({ signatureImageUrl: dataUrl });
    setIsSignaturePadOpen(false);
    addToast({
      type: 'success',
      title: 'Signature Saved',
      description: 'Signature saved locally for future invoices.',
    });
  };

  // Start a fresh new invoice
  const startNewInvoice = () => {
    const targetShop = shopId || initialShopId;
    setEditingInvoiceId(null);
    setActivePreviewInvoice(null);
    setCreationProgress(null);
    setInvoiceNumber(InvoiceStorageService.getNextInvoiceNumber(targetShop));
    setInvoiceDate(getTodayYMD());
    setBillToName('');
    setBillToAddress('');
    setBillToEmail('');
    setBillToPhone('');
    setBillToTaxId('');
    setShipTo('');
    setItems([]);
    setProductSearch('');
    setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE);
    setAmountPaid('0');
    setPleaseNote('');
    applyShopDefaults(targetShop, true);
    setActiveView('editor');
  };

  // Load an existing saved invoice into the editor for editing & re-downloading
  const openEditInvoice = (inv: LocalInvoice) => {
    setCreationProgress(null);
    setEditingInvoiceId(inv.id);
    setShopId(inv.shopId || initialShopId);
    setShopLogoUrl(inv.shopLogoUrl || '');
    setShopName(inv.shopName || '');
    setShopSubtitle(inv.shopSubtitle || '');
    setShopAddress(inv.shopAddress || '');
    setShopPhone(inv.shopPhone || '');
    setShopEmail(inv.shopEmail || '');
    setShopTaxId(inv.shopTaxId || '');
    setInvoiceNumber(inv.invoiceNumber || '');
    setInvoiceDate(inv.invoiceDate || getTodayYMD());
    setCurrencyPrefix(inv.currencyPrefix || 'Sh');
    setBillToName(inv.billToName || '');
    setBillToAddress(inv.billToAddress || '');
    setBillToEmail(inv.billToEmail || '');
    setBillToPhone(inv.billToPhone || '');
    setBillToTaxId(inv.billToTaxId || '');
    setShipTo(inv.shipTo || '');
    setItems(
      inv.items && inv.items.length > 0
        ? inv.items.map(it => ({
            id: it.id || generateUUID(),
            productId: it.productId,
            productName: it.productName,
            quantity: String(it.quantity),
            rate: String(it.rate),
          }))
        : []
    );
    setProductSearch('');
    setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE);
    setAmountPaid(String(inv.amountPaid || 0));
    setPleaseNote(inv.pleaseNote || '');
    setSignatureName(inv.signatureName || '');
    setSignatureImageUrl(inv.signatureImageUrl || '');
    setPayableTo(inv.payableTo || '');
    setBankingDetails(inv.bankingDetails || '');
    setOtherDetails(inv.otherDetails || '');
    setIsEditingShopInfo(!(inv.shopName || inv.shopLogoUrl));
    setIsEditingSignature(!(inv.signatureImageUrl || inv.signatureName));
    setIsEditingFooter(!(inv.payableTo || inv.bankingDetails));
    setActiveView('editor');
  };

  // Validate, save immediately with zero delay, and show non-blocking creation progress
  const handleCreateInvoice = () => {
    const cleanShopName = shopName.trim();
    const cleanInvoiceNumber = invoiceNumber.trim();
    const cleanBillTo = billToName.trim();
    const validItems = computedItems.filter(it => it.productName.trim().length > 0 && it.quantity > 0);

    if (!cleanShopName) {
      addToast({
        type: 'error',
        title: 'Shop Name Required',
        description: 'Please select or enter the shop name for this invoice.',
      });
      return;
    }

    if (!cleanInvoiceNumber) {
      addToast({
        type: 'error',
        title: 'Invoice Number Required',
        description: 'Please enter an invoice number (e.g., INV86).',
      });
      return;
    }

    if (!cleanBillTo) {
      addToast({
        type: 'error',
        title: 'Bill To Customer Required',
        description: 'Please enter the customer name under Bill To.',
      });
      return;
    }

    if (validItems.length === 0) {
      addToast({
        type: 'error',
        title: 'At Least One Product Required',
        description: 'Add at least one product with a name and quantity greater than 0.',
      });
      return;
    }

    const now = new Date().toISOString();
    const existingRecord = editingInvoiceId
      ? savedInvoices.find(i => i.id === editingInvoiceId)
      : undefined;

    const computedTotal = validItems.reduce((sum, it) => sum + it.amount, 0);
    const paid = parsePositiveNum(amountPaid);
    const bal = Math.max(0, computedTotal - paid);

    const finalizedInvoice: LocalInvoice = {
      id: editingInvoiceId || generateUUID(),
      invoiceNumber: cleanInvoiceNumber,
      invoiceDate: invoiceDate || getTodayYMD(),
      shopId,
      shopLogoUrl: shopLogoUrl || undefined,
      shopName: cleanShopName,
      shopSubtitle: shopSubtitle.trim() || undefined,
      shopAddress: shopAddress.trim() || undefined,
      shopPhone: shopPhone.trim() || undefined,
      shopEmail: shopEmail.trim() || undefined,
      shopTaxId: shopTaxId.trim() || undefined,
      billToName: cleanBillTo,
      billToAddress: billToAddress.trim() || undefined,
      billToEmail: billToEmail.trim() || undefined,
      billToPhone: billToPhone.trim() || undefined,
      billToTaxId: billToTaxId.trim() || undefined,
      shipTo: shipTo.trim() || undefined,
      items: validItems,
      currencyPrefix: currencyPrefix.trim() || 'Sh',
      total: computedTotal,
      grandTotal: computedTotal,
      amountPaid: paid,
      balance: bal,
      pleaseNote: pleaseNote.trim() || undefined,
      signatureName: signatureName.trim() || undefined,
      signatureImageUrl: signatureImageUrl || undefined,
      payableTo: payableTo.trim() || undefined,
      bankingDetails: bankingDetails.trim() || undefined,
      otherDetails: otherDetails.trim() || undefined,
      createdAt: existingRecord?.createdAt || now,
      updatedAt: now,
    };

    const nextList = InvoiceStorageService.saveInvoice(finalizedInvoice);
    setSavedInvoices(nextList);

    // Save shop invoice profile defaults locally so future invoices auto-fill shop branding, bank details & signature
    const profileKey = shopId || '__default_shop__';
    InvoiceStorageService.saveShopProfile(profileKey, {
      shopId: profileKey,
      shopLogoUrl: shopLogoUrl || undefined,
      shopName: cleanShopName,
      shopSubtitle: shopSubtitle.trim() || undefined,
      shopAddress: shopAddress.trim() || undefined,
      shopPhone: shopPhone.trim() || undefined,
      shopEmail: shopEmail.trim() || undefined,
      shopTaxId: shopTaxId.trim() || undefined,
      currencyPrefix: currencyPrefix.trim() || 'Sh',
      payableTo: payableTo.trim() || undefined,
      bankingDetails: bankingDetails.trim() || undefined,
      otherDetails: otherDetails.trim() || undefined,
      signatureName: signatureName.trim() || undefined,
      signatureImageUrl: signatureImageUrl || undefined,
      updatedAt: now,
    });
    setIsEditingShopInfo(false);
    if (signatureImageUrl || signatureName.trim()) {
      setIsEditingSignature(false);
    }
    if (payableTo.trim() || bankingDetails.trim()) {
      setIsEditingFooter(false);
    }

    setActivePreviewInvoice(finalizedInvoice);
    setEditingInvoiceId(finalizedInvoice.id);
    setActiveView('ready');

    // Animate non-blocking creation progress bar from 35% -> 100% without delaying the UI
    if (progressRafRef.current !== null) {
      cancelAnimationFrame(progressRafRef.current);
    }
    const startTs = performance.now();
    const durationMs = 260;
    setCreationProgress(35);
    const step = (ts: number) => {
      const elapsed = ts - startTs;
      const ratio = Math.min(1, elapsed / durationMs);
      const eased = 35 + Math.round(65 * (1 - Math.pow(1 - ratio, 2)));
      setCreationProgress(eased);
      if (ratio < 1) {
        progressRafRef.current = requestAnimationFrame(step);
      } else {
        progressRafRef.current = null;
        setCreationProgress(100);
      }
    };
    progressRafRef.current = requestAnimationFrame(step);

    addToast({
      type: 'success',
      title: existingRecord ? 'Invoice Updated' : 'Invoice Created',
      description: `${finalizedInvoice.invoiceNumber} saved locally. Ready to print or download.`,
    });
  };

  const handleDownloadInvoice = async (inv: LocalInvoice) => {
    setBusyActionId(`dl-${inv.id}`);
    try {
      const ok = await downloadInvoicePdf(inv);
      if (ok) {
        addToast({
          type: 'success',
          title: 'Invoice Downloaded',
          description: `${inv.invoiceNumber}.pdf saved to your device.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Download Failed',
          description: 'Could not download invoice PDF.',
        });
      }
    } finally {
      setBusyActionId(null);
    }
  };

  const handlePrintInvoice = async (inv: LocalInvoice) => {
    setBusyActionId(`pr-${inv.id}`);
    try {
      const res = await printInvoicePdf(inv);
      if (!res.ok) {
        addToast({
          type: 'error',
          title: 'Print Failed',
          description: res.error || 'Unable to open print dialog on this device.',
        });
      }
    } finally {
      setBusyActionId(null);
    }
  };

  const handleConfirmDelete = () => {
    if (!confirmDeleteInvoice) return;
    const target = confirmDeleteInvoice;
    const nextList = InvoiceStorageService.deleteInvoice(target.id);
    setSavedInvoices(nextList);
    if (activePreviewInvoice?.id === target.id) {
      setActivePreviewInvoice(null);
      setActiveView('saved');
    }
    if (editingInvoiceId === target.id) {
      setEditingInvoiceId(null);
    }
    setConfirmDeleteInvoice(null);
    addToast({
      type: 'info',
      title: 'Invoice Deleted',
      description: `${target.invoiceNumber} removed from local browser storage.`,
    });
  };

  return (
    <div
      id="admin-invoices-page"
      className="flex-1 flex flex-col bg-slate-950 text-slate-100 overflow-y-auto select-text"
    >
      {/* Top Workspace Header */}
      <div className="sticky top-0 z-20 bg-slate-950/95 backdrop-blur-md border-b border-slate-800 px-4 sm:px-6 py-3.5">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-600/15 border border-blue-500/30 flex items-center justify-center shrink-0">
              <FileText className="w-5 h-5 text-blue-400" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-white tracking-tight truncate">
                Invoice Studio
              </h1>
              <p className="text-xs text-slate-400 truncate">
                Shop invoices saved locally · Print &amp; PDF export
              </p>
            </div>
          </div>

          {/* View Switcher */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => setActiveView('editor')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition whitespace-nowrap ${
                  activeView === 'editor'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {editingInvoiceId ? `Edit ${invoiceNumber}` : 'Create Invoice'}
              </button>
              <button
                type="button"
                onClick={() => setActiveView('saved')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition whitespace-nowrap flex items-center gap-1.5 ${
                  activeView === 'saved'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <span>Saved Invoices</span>
                <span className="font-mono text-[11px] opacity-85">({savedInvoices.length})</span>
              </button>
            </div>

            {(activeView !== 'editor' || editingInvoiceId) && (
              <button
                type="button"
                onClick={startNewInvoice}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>New Invoice</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5">
        {/* ═══════════════════════════════════════════════════════════
            VIEW 1: INVOICE READY (AFTER CREATION — PRINT & DOWNLOAD)
           ═══════════════════════════════════════════════════════════ */}
        {activeView === 'ready' && activePreviewInvoice && (
          <div className="space-y-5">
            {/* Success Action Banner with Progress Bar */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  </div>
                  <div>
                    <h2 className="text-base font-bold text-white">
                      Invoice {activePreviewInvoice.invoiceNumber} Ready
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Saved in browser storage · {activePreviewInvoice.shopName} ·{' '}
                      {activePreviewInvoice.billToName} ·{' '}
                      <span className="font-mono font-semibold text-emerald-400 tabular-nums">
                        {formatInvoiceMoney(
                          activePreviewInvoice.grandTotal,
                          activePreviewInvoice.currencyPrefix
                        )}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    id="invoice-print-btn"
                    type="button"
                    disabled={busyActionId !== null}
                    onClick={() => handlePrintInvoice(activePreviewInvoice)}
                    className="px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
                  >
                    {busyActionId === `pr-${activePreviewInvoice.id}` ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Printer className="w-4 h-4" />
                    )}
                    <span>Print Invoice</span>
                  </button>

                  <button
                    id="invoice-download-btn"
                    type="button"
                    disabled={busyActionId !== null}
                    onClick={() => handleDownloadInvoice(activePreviewInvoice)}
                    className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
                  >
                    {busyActionId === `dl-${activePreviewInvoice.id}` ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                    <span>Download Invoice (PDF)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openEditInvoice(activePreviewInvoice)}
                    className="px-3.5 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 transition flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveView('saved')}
                    className="px-3.5 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-semibold border border-slate-800 transition flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>All Invoices</span>
                  </button>
                </div>
              </div>

              {creationProgress !== null && (
                <div className="pt-3 border-t border-slate-800/80 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-slate-300">
                      {creationProgress < 100
                        ? 'Saving locally & building document...'
                        : 'Invoice created & saved locally'}
                    </span>
                    <span className="font-mono font-semibold text-emerald-400 tabular-nums">
                      {creationProgress}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-500 transition-[width] duration-75"
                      style={{ width: `${creationProgress}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Full Exact A4 Document Preview */}
            <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 sm:p-6 overflow-x-auto">
              <InvoiceDocumentPreview invoice={activePreviewInvoice} />
            </div>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════
            VIEW 2: SAVED INVOICES HISTORY (REDOWNLOAD / EDIT / PRINT)
           ═══════════════════════════════════════════════════════════ */}
        {activeView === 'saved' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={savedSearch}
                  onChange={e => setSavedSearch(e.target.value)}
                  placeholder="Search invoice #, customer, shop, or product..."
                  className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                />
                {savedSearch && (
                  <button
                    type="button"
                    onClick={() => setSavedSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="text-xs text-slate-400 tabular-nums">
                Showing {filteredSavedInvoices.length} of {savedInvoices.length} locally saved invoice(s)
              </div>
            </div>

            {filteredSavedInvoices.length === 0 ? (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-10 text-center space-y-3">
                <FolderOpen className="w-10 h-10 text-slate-600 mx-auto" />
                <h3 className="text-sm font-bold text-white">
                  {savedInvoices.length === 0
                    ? 'No invoices created yet'
                    : 'No matching invoices found'}
                </h3>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  {savedInvoices.length === 0
                    ? 'Create your first shop invoice. Every invoice is saved automatically in your browser so you can print, redownload, or edit it anytime.'
                    : 'Try searching by another invoice number, customer name, or shop name.'}
                </p>
                {savedInvoices.length === 0 && (
                  <button
                    type="button"
                    onClick={startNewInvoice}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Create First Invoice</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-950/70 border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                        <th className="px-4 py-3">Invoice #</th>
                        <th className="px-4 py-3">Date</th>
                        <th className="px-4 py-3">Shop</th>
                        <th className="px-4 py-3">Bill To</th>
                        <th className="px-4 py-3 text-right">Items</th>
                        <th className="px-4 py-3 text-right">Grand Total</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 text-xs">
                      {filteredSavedInvoices.map(inv => (
                        <tr key={inv.id} className="hover:bg-slate-800/35 transition-colors">
                          <td className="px-4 py-3 font-mono font-bold text-white whitespace-nowrap">
                            {inv.invoiceNumber}
                          </td>
                          <td className="px-4 py-3 text-slate-300 font-mono tabular-nums whitespace-nowrap">
                            {formatInvoiceDateDDMMYYYY(inv.invoiceDate)}
                          </td>
                          <td className="px-4 py-3 text-slate-200 font-medium max-w-[180px] truncate">
                            {inv.shopName}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-white truncate max-w-[200px]">
                              {inv.billToName}
                            </div>
                            {inv.billToPhone && (
                              <div className="text-[11px] text-slate-400 font-mono">
                                {inv.billToPhone}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right text-slate-300 font-mono tabular-nums">
                            {inv.items.length}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-bold text-emerald-400 tabular-nums whitespace-nowrap">
                            {formatInvoiceMoney(inv.grandTotal, inv.currencyPrefix)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setCreationProgress(null);
                                  setActivePreviewInvoice(inv);
                                  setActiveView('ready');
                                }}
                                title="Preview Invoice"
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={busyActionId !== null}
                                onClick={() => handlePrintInvoice(inv)}
                                title="Print Invoice"
                                className="p-1.5 rounded-lg bg-blue-600/15 hover:bg-blue-600 text-blue-400 hover:text-white border border-blue-500/30 transition disabled:opacity-40"
                              >
                                {busyActionId === `pr-${inv.id}` ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Printer className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={busyActionId !== null}
                                onClick={() => handleDownloadInvoice(inv)}
                                title="Redownload PDF"
                                className="p-1.5 rounded-lg bg-emerald-600/15 hover:bg-emerald-600 text-emerald-400 hover:text-white border border-emerald-500/30 transition disabled:opacity-40"
                              >
                                {busyActionId === `dl-${inv.id}` ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditInvoice(inv)}
                                title="Edit & Re-download"
                                className="p-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-600 text-amber-300 hover:text-white border border-amber-500/30 transition"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteInvoice(inv)}
                                title="Delete Invoice"
                                className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white border border-rose-500/25 transition"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════
            VIEW 3: CREATE / EDIT INVOICE FORM + LIVE PREVIEW
           ═══════════════════════════════════════════════════════════ */}
        {activeView === 'editor' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* LEFT COLUMN: STRUCTURED INVOICE FORM */}
            <div className="xl:col-span-7 space-y-5">
              {/* Section 1: Shop Header (Remembered Locally — Don't Ask Again Unless Changed) */}
              <section className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <Store className="w-4 h-4 text-blue-400" />
                    <h2 className="text-sm font-bold text-white">1. Shop Details &amp; Logo</h2>
                    {!isEditingShopInfo && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-semibold text-emerald-300">
                        <CheckCircle2 className="w-3 h-3" />
                        Saved Locally
                      </span>
                    )}
                  </div>

                  {!isEditingShopInfo ? (
                    <button
                      type="button"
                      onClick={() => setIsEditingShopInfo(true)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-300 text-xs font-semibold border border-slate-700 transition flex items-center gap-1.5"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Change Shop Info</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        persistShopPatch({
                          shopLogoUrl: shopLogoUrl || undefined,
                          shopName: shopName.trim(),
                          shopSubtitle: shopSubtitle.trim() || undefined,
                          shopAddress: shopAddress.trim() || undefined,
                          shopPhone: shopPhone.trim() || undefined,
                          shopEmail: shopEmail.trim() || undefined,
                          shopTaxId: shopTaxId.trim() || undefined,
                        });
                        if (shopName.trim()) {
                          setIsEditingShopInfo(false);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-xs font-semibold border border-emerald-500/30 transition flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Save &amp; Minimize</span>
                    </button>
                  )}
                </div>

                {!isEditingShopInfo ? (
                  <div className="space-y-3">
                    {shopsList.length > 1 && (
                      <div>
                        <label className="block text-[11px] font-medium text-slate-400 mb-1">
                          Active Shop
                        </label>
                        <select
                          value={shopId}
                          onChange={e => handleShopChange(e.target.value)}
                          className="w-full sm:w-auto min-w-[220px] bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500"
                        >
                          {shopsList.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row sm:items-center gap-3.5 p-3 rounded-lg bg-slate-950/70 border border-slate-800/80">
                      {shopLogoUrl && (
                        <div className="p-2 rounded-lg bg-white border border-slate-700 w-fit shrink-0">
                          <img
                            src={shopLogoUrl}
                            alt="Saved Shop Logo"
                            className="max-h-12 max-w-[140px] object-contain"
                          />
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                        <div className="font-bold text-white text-sm truncate">
                          {shopName || 'Shop'}
                        </div>
                        {shopSubtitle && (
                          <div className="text-slate-300 truncate">{shopSubtitle}</div>
                        )}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                          {shopAddress && <span>{shopAddress}</span>}
                          {shopPhone && <span className="font-mono">{shopPhone}</span>}
                          {shopEmail && <span>{shopEmail}</span>}
                          {shopTaxId && <span className="font-mono">Tax ID: {shopTaxId}</span>}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Shop Selector + Logo Upload */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Select Shop <span className="text-rose-400">*</span>
                        </label>
                        <select
                          value={shopId}
                          onChange={e => handleShopChange(e.target.value)}
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-blue-500"
                        >
                          {shopsList.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Shop Logo (Saved Locally)
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            ref={logoInputRef}
                            type="file"
                            accept="image/*"
                            onChange={handleLogoUpload}
                            className="hidden"
                          />
                          <button
                            type="button"
                            onClick={() => logoInputRef.current?.click()}
                            className="flex-1 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 font-medium flex items-center justify-center gap-1.5 transition"
                          >
                            <Upload className="w-3.5 h-3.5 text-blue-400" />
                            <span>{shopLogoUrl ? 'Change Logo' : 'Upload Logo'}</span>
                          </button>
                          {shopLogoUrl && (
                            <button
                              type="button"
                              onClick={() => {
                                setShopLogoUrl('');
                                persistShopPatch({ shopLogoUrl: undefined });
                              }}
                              title="Remove logo"
                              className="p-2 rounded-lg bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white border border-rose-500/30 transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {shopLogoUrl && (
                      <div className="flex items-center gap-3 p-2.5 rounded-lg bg-white border border-slate-700 w-fit">
                        <img
                          src={shopLogoUrl}
                          alt="Shop Logo Preview"
                          className="max-h-12 max-w-[160px] object-contain"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Shop Display Name <span className="text-rose-400">*</span>
                        </label>
                        <input
                          type="text"
                          value={shopName}
                          onChange={e => {
                            const val = e.target.value;
                            setShopName(val);
                            persistShopPatch({ shopName: val });
                          }}
                          placeholder="e.g. SONKO SOUND MOROGORO"
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Owner / Shop Subtitle (Optional)
                        </label>
                        <input
                          type="text"
                          value={shopSubtitle}
                          onChange={e => {
                            const val = e.target.value;
                            setShopSubtitle(val);
                            persistShopPatch({ shopSubtitle: val || undefined });
                          }}
                          placeholder="e.g. (Shop Manager / Branch)"
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Shop Address / Location
                        </label>
                        <input
                          type="text"
                          value={shopAddress}
                          onChange={e => {
                            const val = e.target.value;
                            setShopAddress(val);
                            persistShopPatch({ shopAddress: val || undefined });
                          }}
                          placeholder="e.g. Morogoro mjini"
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Shop Phone
                        </label>
                        <input
                          type="text"
                          value={shopPhone}
                          onChange={e => {
                            const val = e.target.value;
                            setShopPhone(val);
                            persistShopPatch({ shopPhone: val || undefined });
                          }}
                          placeholder="e.g. 0656738253"
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Shop Email
                        </label>
                        <input
                          type="email"
                          value={shopEmail}
                          onChange={e => {
                            const val = e.target.value;
                            setShopEmail(val);
                            persistShopPatch({ shopEmail: val || undefined });
                          }}
                          placeholder="shop@example.com"
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Shop Tax ID / TIN (Optional)
                        </label>
                        <input
                          type="text"
                          value={shopTaxId}
                          onChange={e => {
                            const val = e.target.value;
                            setShopTaxId(val);
                            persistShopPatch({ shopTaxId: val || undefined });
                          }}
                          placeholder="e.g. TN 109311340"
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        />
                      </div>
                    </div>
                  </>
                )}
              </section>

              {/* Section 2: Invoice Info + Bill To / Ship To */}
              <section className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
                <div className="pb-3 border-b border-slate-800">
                  <h2 className="text-sm font-bold text-white">
                    2. Invoice Number, Bill To &amp; Ship To
                  </h2>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Invoice Number <span className="text-rose-400">*</span>
                    </label>
                    <input
                      id="invoice-number-input"
                      type="text"
                      value={invoiceNumber}
                      onChange={e => setInvoiceNumber(e.target.value)}
                      placeholder="INV86"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono font-bold placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Invoice Date <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="date"
                      value={invoiceDate}
                      onChange={e => setInvoiceDate(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Currency Prefix
                    </label>
                    <input
                      type="text"
                      value={currencyPrefix}
                      onChange={e => {
                        const val = e.target.value;
                        setCurrencyPrefix(val);
                        persistShopPatch({ currencyPrefix: val || 'Sh' });
                      }}
                      placeholder="Sh"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2 border-t border-slate-800/70">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Bill To (Customer / Organization Name) <span className="text-rose-400">*</span>
                    </label>
                    <input
                      id="invoice-bill-to-name"
                      type="text"
                      value={billToName}
                      onChange={e => setBillToName(e.target.value)}
                      placeholder="e.g. KANISA LA EAGT USEVYA KATAVI"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Bill To Address
                    </label>
                    <input
                      type="text"
                      value={billToAddress}
                      onChange={e => setBillToAddress(e.target.value)}
                      placeholder="e.g. Morogoro"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Bill To Phone
                    </label>
                    <input
                      type="text"
                      value={billToPhone}
                      onChange={e => setBillToPhone(e.target.value)}
                      placeholder="e.g. +255625019293"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Bill To Email
                    </label>
                    <input
                      type="email"
                      value={billToEmail}
                      onChange={e => setBillToEmail(e.target.value)}
                      placeholder="customer@example.com"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Bill To Tax ID (Optional)
                    </label>
                    <input
                      type="text"
                      value={billToTaxId}
                      onChange={e => setBillToTaxId(e.target.value)}
                      placeholder="e.g. 10000"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Ship To (Optional)
                    </label>
                    <input
                      type="text"
                      value={shipTo}
                      onChange={e => setShipTo(e.target.value)}
                      placeholder="e.g. Dodoma"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </section>

              {/* Section 3: Products & Line Items */}
              <section className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <Package className="w-4 h-4 text-blue-400" />
                    <h2 className="text-sm font-bold text-white">3. Invoice Products</h2>
                  </div>
                  <button
                    type="button"
                    onClick={openOutsideStockModal}
                    className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 text-xs font-semibold transition flex items-center gap-1.5 whitespace-nowrap"
                    title="Add a custom product or service not in shop stock"
                  >
                    <Plus className="w-3.5 h-3.5 text-amber-400" />
                    <span>Add Product Outside Stock</span>
                  </button>
                </div>

                {/* Product Search (matches Debt Management / Transfer Stock — hidden until searched) */}
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        ref={invoiceProductSearchRef}
                        type="text"
                        value={productSearch}
                        disabled={shopProducts.length === 0}
                        inputMode="search"
                        autoComplete="off"
                        onChange={e => {
                          setProductSearch(e.target.value);
                          setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE);
                        }}
                        onKeyDown={handleInvoiceSearchKeyDown}
                        placeholder={
                          shopProducts.length > 0
                            ? 'Search product name, SKU, or barcode — click to add...'
                            : 'No active shop products available — use Add Product Outside Stock'
                        }
                        className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition"
                      />
                      {productSearch && (
                        <button
                          type="button"
                          onClick={() => {
                            setProductSearch('');
                            setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE);
                            invoiceProductSearchRef.current?.focus();
                          }}
                          aria-label="Clear search"
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    {items.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setItems([])}
                        className="shrink-0 px-3 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 active:bg-rose-500/30 border border-rose-500/30 text-rose-300 text-xs font-semibold whitespace-nowrap transition"
                      >
                        Clear All
                      </button>
                    )}
                  </div>

                  {productSearch.trim() ? (
                    <div className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
                      <div className="px-3 py-2 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                        <span className="text-slate-400">
                          <strong className="text-white">
                            {matchedShopProducts.length.toLocaleString()}
                          </strong>{' '}
                          match{matchedShopProducts.length === 1 ? '' : 'es'} in{' '}
                          <strong className="text-slate-200">
                            {selectedInvoiceShop?.name || shopName || 'Shop'}
                          </strong>{' '}
                          for &ldquo;{productSearch.trim()}&rdquo;
                          {matchedShopProducts.length > 0
                            ? ' — click a product to add'
                            : ''}
                        </span>
                      </div>

                      {matchedShopProducts.length === 0 ? (
                        <div className="py-7 px-4 text-center">
                          <Package className="w-8 h-8 mx-auto text-slate-600 mb-1.5" />
                          <p className="text-xs font-medium text-slate-400">
                            No products match &ldquo;{productSearch.trim()}&rdquo;
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Try a shorter search or use Add Product Outside Stock.
                          </p>
                        </div>
                      ) : (
                        <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70 overscroll-contain">
                          {matchedShopProducts
                            .slice(0, invoiceSearchVisibleLimit)
                            .map(prod => {
                              const availQty = Math.max(0, Number(prod.currentStock || 0));
                              const inCart = items.find(li => li.productId === prod.id);
                              const inCartQty = inCart ? parsePositiveNum(inCart.quantity) : 0;
                              const refPrice =
                                prod.proposedSellingPrice && prod.proposedSellingPrice > 0
                                  ? prod.proposedSellingPrice
                                  : prod.sellingPrice || 0;
                              const isAdded = Boolean(inCart);

                              return (
                                <button
                                  key={prod.id}
                                  type="button"
                                  onClick={() => addProductFromCatalog(prod)}
                                  className={`w-full text-left px-3 py-3 flex items-center justify-between gap-3 transition active:bg-slate-800/80 ${
                                    isAdded
                                      ? 'bg-emerald-950/25 hover:bg-emerald-950/40'
                                      : 'hover:bg-slate-900/80'
                                  }`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-xs sm:text-sm font-medium text-white truncate">
                                        {prod.name}
                                      </span>
                                      {prod.variation && (
                                        <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-300 text-[10px]">
                                          {prod.variation}
                                        </span>
                                      )}
                                      {isAdded && (
                                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-[10px] font-semibold">
                                          In List ({inCartQty})
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center flex-wrap gap-x-2.5 gap-y-0.5 mt-1 text-[11px] text-slate-400 font-mono">
                                      {prod.sku && <span>{prod.sku}</span>}
                                      <span
                                        className={
                                          availQty > 0 ? 'text-emerald-400' : 'text-amber-400'
                                        }
                                      >
                                        Avail: {availQty.toLocaleString()} {prod.unit || 'pcs'}
                                      </span>
                                      <span className="text-emerald-400/90">
                                        {formatInvoiceMoney(refPrice, currencyPrefix)}
                                      </span>
                                    </div>
                                  </div>

                                  <span
                                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold shrink-0 transition ${
                                      isAdded
                                        ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                                        : 'bg-emerald-600 text-white shadow-sm'
                                    }`}
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>{isAdded ? '+1' : 'Add'}</span>
                                  </span>
                                </button>
                              );
                            })}

                          {matchedShopProducts.length > INVOICE_SEARCH_PAGE_SIZE && (
                            <div className="p-2.5 bg-slate-950 border-t border-slate-800/80 flex items-center gap-2">
                              {invoiceSearchVisibleLimit > INVOICE_SEARCH_PAGE_SIZE && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setInvoiceSearchVisibleLimit(INVOICE_SEARCH_PAGE_SIZE)
                                  }
                                  className="flex-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold"
                                >
                                  Show Less
                                </button>
                              )}
                              {matchedShopProducts.length > invoiceSearchVisibleLimit && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setInvoiceSearchVisibleLimit(
                                      v => v + INVOICE_SEARCH_PAGE_SIZE
                                    )
                                  }
                                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
                                >
                                  <ChevronDown className="w-3.5 h-3.5" />
                                  <span>
                                    See More (
                                    {Math.min(
                                      INVOICE_SEARCH_PAGE_SIZE,
                                      matchedShopProducts.length - invoiceSearchVisibleLimit
                                    )}
                                    )
                                  </span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>

                {/* Selected Invoice Products Table (matches Debt Management layout) */}
                {items.length > 0 && (
                  <div className="border border-slate-800 rounded-lg overflow-hidden bg-slate-950">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-900 text-slate-400 border-b border-slate-800 text-[10px]">
                          <tr>
                            <th className="py-2 px-3">Product</th>
                            <th className="py-2 px-2 text-center">Qty</th>
                            <th className="py-2 px-2 text-right">Rate ({currencyPrefix})</th>
                            <th className="py-2 px-3 text-right">Amount</th>
                            <th className="py-2 px-2"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {items.map((row, idx) => {
                            const rowAmt =
                              parsePositiveNum(row.quantity) * parsePositiveNum(row.rate);
                            return (
                              <tr key={row.id}>
                                <td className="py-2 px-3">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                                      #{idx + 1}
                                    </span>
                                    <input
                                      type="text"
                                      value={row.productName}
                                      onChange={e =>
                                        updateRow(row.id, 'productName', e.target.value)
                                      }
                                      placeholder="Product description..."
                                      className="w-full min-w-[140px] bg-slate-900 border border-slate-800 rounded px-2 py-1 text-xs font-semibold text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                                    />
                                  </div>
                                  <div className="text-[10px] font-medium mt-0.5 pl-5">
                                    <span
                                      className={
                                        row.productId ? 'text-emerald-400' : 'text-amber-400'
                                      }
                                    >
                                      {row.productId ? 'From Stock' : 'Outside Stock'}
                                    </span>
                                  </div>
                                </td>
                                <td className="py-2 px-2">
                                  <div className="flex items-center justify-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => stepRowQty(row.id, -1)}
                                      className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                                    >
                                      <Minus className="w-3 h-3" />
                                    </button>
                                    <input
                                      type="number"
                                      step="any"
                                      min="0.01"
                                      value={row.quantity}
                                      onChange={e =>
                                        updateRow(row.id, 'quantity', e.target.value)
                                      }
                                      className="w-16 bg-slate-900 text-center font-mono tabular-nums text-xs text-white py-1 px-1.5 rounded border border-slate-700 focus:outline-none focus:border-emerald-500"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => stepRowQty(row.id, 1)}
                                      className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                  </div>
                                </td>
                                <td className="py-2 px-2 text-right">
                                  <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    value={row.rate}
                                    onChange={e => updateRow(row.id, 'rate', e.target.value)}
                                    placeholder="0"
                                    className="w-24 bg-slate-900 text-right font-mono tabular-nums text-xs text-white py-1 px-2 rounded border border-slate-700 focus:outline-none focus:border-emerald-500"
                                  />
                                </td>
                                <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-emerald-400 whitespace-nowrap">
                                  {formatInvoiceMoney(rowAmt, currencyPrefix)}
                                </td>
                                <td className="py-2 px-2 text-right">
                                  <button
                                    type="button"
                                    onClick={() => removeRow(row.id)}
                                    title="Remove product"
                                    className="p-1 text-slate-500 hover:text-rose-400 transition"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="px-3 py-2.5 bg-slate-900/90 border-t border-slate-800 flex items-center justify-between text-xs">
                      <span className="text-slate-400 font-mono tabular-nums">
                        {items.length} item{items.length === 1 ? '' : 's'} ·{' '}
                        {Number(
                          items
                            .reduce((sum, it) => sum + parsePositiveNum(it.quantity), 0)
                            .toFixed(4)
                        )}{' '}
                        units
                      </span>
                      <span className="font-mono tabular-nums font-extrabold text-sm text-emerald-400">
                        Total: {formatInvoiceMoney(totalAmount, currencyPrefix)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Totals Bar */}
                <div className="pt-3 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">
                      Amount Paid / Deposit (Optional — 0 for full Balance)
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={amountPaid}
                      onChange={e => setAmountPaid(e.target.value)}
                      placeholder="0"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono tabular-nums focus:outline-none focus:border-blue-500"
                    />
                  </div>

                  <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1 text-xs">
                    <div className="flex items-center justify-between text-slate-400">
                      <span>Grand Total</span>
                      <span className="font-mono font-bold text-white tabular-nums">
                        {formatInvoiceMoney(totalAmount, currencyPrefix)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-emerald-400 font-bold">
                      <span>Balance</span>
                      <span className="font-mono tabular-nums">
                        {formatInvoiceMoney(balanceAmount, currencyPrefix)}
                      </span>
                    </div>
                  </div>
                </div>
              </section>

              {/* Section 4: Notes, Signature & Footer Payment Boxes */}
              <section className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
                <div className="pb-3 border-b border-slate-800">
                  <h2 className="text-sm font-bold text-white">
                    4. Notes, Signature &amp; Banking Footer
                  </h2>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Please Note (Optional)
                  </label>
                  <textarea
                    rows={2}
                    value={pleaseNote}
                    onChange={e => setPleaseNote(e.target.value)}
                    placeholder="Optional note displayed on left side below product list..."
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 resize-none"
                  />
                </div>

                {/* Signature Controls (Remembered Locally — Don't Ask Again Unless Changed) */}
                <div className="pt-2 border-t border-slate-800/70 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-200">
                        Shop Signature
                      </span>
                      {!isEditingSignature && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-semibold text-emerald-300">
                          <CheckCircle2 className="w-3 h-3" />
                          Saved Locally
                        </span>
                      )}
                    </div>

                    {!isEditingSignature ? (
                      <button
                        type="button"
                        onClick={() => setIsEditingSignature(true)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-300 text-[11px] font-semibold border border-slate-700 transition flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Change Signature</span>
                      </button>
                    ) : (signatureImageUrl || signatureName.trim()) ? (
                      <button
                        type="button"
                        onClick={() => setIsEditingSignature(false)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-[11px] font-semibold border border-emerald-500/30 transition flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Done</span>
                      </button>
                    ) : null}
                  </div>

                  {!isEditingSignature ? (
                    <div className="flex items-center gap-3 p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80">
                      {signatureImageUrl && (
                        <div className="p-1.5 rounded bg-white border border-slate-700 shrink-0">
                          <img
                            src={signatureImageUrl}
                            alt="Saved Signature"
                            className="max-h-10 max-w-[130px] object-contain"
                          />
                        </div>
                      )}
                      <div className="text-xs">
                        <div className="font-semibold text-white">
                          {signatureName || 'Signature Image Ready'}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Automatically added to every invoice
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-start">
                        <div>
                          <label className="block text-xs font-medium text-slate-300 mb-1.5">
                            Signer Name (Above &ldquo;Signature&rdquo;)
                          </label>
                          <input
                            type="text"
                            value={signatureName}
                            onChange={e => {
                              const val = e.target.value;
                              setSignatureName(val);
                              persistShopPatch({ signatureName: val || undefined });
                            }}
                            placeholder="e.g. GASPER.M.KAVISHE"
                            className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-300 mb-1.5">
                            Signature Image (Saved Locally)
                          </label>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setIsSignaturePadOpen(true)}
                              className="flex-1 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 font-medium flex items-center justify-center gap-1.5 transition"
                            >
                              <PenTool className="w-3.5 h-3.5 text-blue-400" />
                              <span>Draw</span>
                            </button>
                            <input
                              ref={sigUploadInputRef}
                              type="file"
                              accept="image/*"
                              onChange={handleSignatureUpload}
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={() => sigUploadInputRef.current?.click()}
                              className="flex-1 px-3 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 font-medium flex items-center justify-center gap-1.5 transition"
                            >
                              <Upload className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Upload</span>
                            </button>
                            {signatureImageUrl && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSignatureImageUrl('');
                                  persistShopPatch({ signatureImageUrl: undefined });
                                }}
                                title="Clear signature"
                                className="p-2 rounded-lg bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white border border-rose-500/30 transition"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {signatureImageUrl && (
                        <div className="p-2 rounded-lg bg-white border border-slate-700 w-fit">
                          <img
                            src={signatureImageUrl}
                            alt="Signature preview"
                            className="max-h-12 max-w-[160px] object-contain"
                          />
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* 3-Column Footer Inputs (Remembered Locally) */}
                <div className="pt-2 border-t border-slate-800/70 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-200">
                        Payment &amp; Banking Footer
                      </span>
                      {!isEditingFooter && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-semibold text-emerald-300">
                          <CheckCircle2 className="w-3 h-3" />
                          Saved Locally
                        </span>
                      )}
                    </div>

                    {!isEditingFooter ? (
                      <button
                        type="button"
                        onClick={() => setIsEditingFooter(true)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-300 text-[11px] font-semibold border border-slate-700 transition flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Change Banking Info</span>
                      </button>
                    ) : (payableTo.trim() || bankingDetails.trim()) ? (
                      <button
                        type="button"
                        onClick={() => setIsEditingFooter(false)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-[11px] font-semibold border border-emerald-500/30 transition flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Done</span>
                      </button>
                    ) : null}
                  </div>

                  {!isEditingFooter ? (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/80 text-[11px] text-slate-300">
                      <div className="whitespace-pre-line">
                        <div className="font-semibold text-slate-400 mb-0.5">Payable To</div>
                        {payableTo || '—'}
                      </div>
                      <div className="whitespace-pre-line">
                        <div className="font-semibold text-slate-400 mb-0.5">Banking Details</div>
                        {bankingDetails || '—'}
                      </div>
                      <div className="whitespace-pre-line">
                        <div className="font-semibold text-slate-400 mb-0.5">Other Details</div>
                        {otherDetails || '—'}
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Payable To
                        </label>
                        <textarea
                          rows={4}
                          value={payableTo}
                          onChange={e => {
                            const val = e.target.value;
                            setPayableTo(val);
                            persistShopPatch({ payableTo: val || undefined });
                          }}
                          placeholder={'CRDB Bank\nOr Lipa Number'}
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 resize-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Banking Details
                        </label>
                        <textarea
                          rows={4}
                          value={bankingDetails}
                          onChange={e => {
                            const val = e.target.value;
                            setBankingDetails(val);
                            persistShopPatch({ bankingDetails: val || undefined });
                          }}
                          placeholder={'NAME: ...\nACC No: ...\nLipa Number: ...'}
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 resize-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1.5">
                          Other Details
                        </label>
                        <textarea
                          rows={4}
                          value={otherDetails}
                          onChange={e => {
                            const val = e.target.value;
                            setOtherDetails(val);
                            persistShopPatch({ otherDetails: val || undefined });
                          }}
                          placeholder="Thanks"
                          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 resize-none"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* Invoice Completion Progress & Primary CTA */}
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <span>Invoice Progress</span>
                    <span className="text-slate-400 font-normal">
                      ({invoiceReadiness.completed}/{invoiceReadiness.total} required sections)
                    </span>
                  </div>
                  <span
                    className={`font-mono text-xs font-bold tabular-nums ${
                      invoiceReadiness.percent === 100 ? 'text-emerald-400' : 'text-blue-400'
                    }`}
                  >
                    {invoiceReadiness.percent}%
                  </span>
                </div>

                <div className="w-full h-2 rounded-full bg-slate-950 border border-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ${
                      invoiceReadiness.percent === 100
                        ? 'bg-emerald-500'
                        : 'bg-blue-500'
                    }`}
                    style={{ width: `${invoiceReadiness.percent}%` }}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-0.5">
                  {invoiceReadiness.steps.map(step => (
                    <span
                      key={step.label}
                      className={`text-[11px] flex items-center gap-1.5 ${
                        step.done ? 'text-emerald-400 font-medium' : 'text-slate-500'
                      }`}
                    >
                      <CheckCircle2
                        className={`w-3.5 h-3.5 ${
                          step.done ? 'text-emerald-400' : 'text-slate-600'
                        }`}
                      />
                      <span>{step.label}</span>
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-3 pb-4">
                {editingInvoiceId && (
                  <button
                    type="button"
                    onClick={startNewInvoice}
                    className="px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs font-semibold transition"
                  >
                    Cancel Edit
                  </button>
                )}
                <button
                  id="create-invoice-submit-btn"
                  type="button"
                  onClick={handleCreateInvoice}
                  className="w-full sm:w-auto px-7 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 active:scale-[0.98] text-white text-sm font-bold shadow-lg shadow-blue-950/50 transition flex items-center justify-center gap-2"
                >
                  <FileText className="w-4 h-4" />
                  <span>{editingInvoiceId ? 'Update & Generate Invoice' : 'Create Invoice'}</span>
                </button>
              </div>
            </div>

            {/* RIGHT COLUMN: LIVE DOCUMENT PREVIEW */}
            <div className="xl:col-span-5 xl:sticky xl:top-20 space-y-2.5">
              <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                <span className="font-semibold text-slate-300">Live Invoice Preview</span>
                <span>A4 Document Format</span>
              </div>
              <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3 overflow-x-auto">
                <div className="min-w-[440px]">
                  <InvoiceDocumentPreview invoice={liveDraftInvoice} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Interactive Signature Pad Modal */}
      {isSignaturePadOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsSignaturePadOpen(false)}
        >
          <div
            className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Draw Signature</h3>
              <button
                type="button"
                onClick={() => setIsSignaturePadOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl overflow-hidden border border-slate-700 bg-white">
              <canvas
                ref={sigCanvasRef}
                width={420}
                height={180}
                onMouseDown={startSigDraw}
                onMouseMove={moveSigDraw}
                onMouseUp={endSigDraw}
                onMouseLeave={endSigDraw}
                onTouchStart={e => {
                  e.preventDefault();
                  startSigDraw(e);
                }}
                onTouchMove={e => {
                  e.preventDefault();
                  moveSigDraw(e);
                }}
                onTouchEnd={endSigDraw}
                className="w-full h-44 touch-none cursor-crosshair block"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={clearSigCanvas}
                className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsSignaturePadOpen(false)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveDrawnSignature}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
                >
                  Use Signature
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteInvoice && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setConfirmDeleteInvoice(null)}
        >
          <div
            className="bg-slate-900 border border-slate-800 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-white">Delete Saved Invoice?</h3>
            <p className="text-xs text-slate-400">
              Are you sure you want to remove{' '}
              <strong className="text-white">{confirmDeleteInvoice.invoiceNumber}</strong> for{' '}
              <strong className="text-white">{confirmDeleteInvoice.billToName}</strong> from local
              browser storage?
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteInvoice(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white transition"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Product Outside Stock Modal */}
      {isOutsideStockModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsOutsideStockModalOpen(false)}
        >
          <div
            className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full overflow-hidden shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-slate-950/70 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-amber-400" />
                <h3 className="text-sm font-bold text-white">Add Product Outside Stock</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsOutsideStockModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={e => {
                e.preventDefault();
                handleAddOutsideStockProduct(false);
              }}
              className="p-5 space-y-4 text-xs"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Product / Service Name <span className="text-rose-400">*</span>
                </label>
                <input
                  ref={outsideNameInputRef}
                  type="text"
                  required
                  value={outsideProductName}
                  onChange={e => setOutsideProductName(e.target.value)}
                  placeholder="e.g. Custom Speaker Cable 20m, Installation Service..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Quantity <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    required
                    value={outsideProductQty}
                    onChange={e => setOutsideProductQty(e.target.value)}
                    placeholder="1"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-right font-mono tabular-nums text-white focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Unit Rate / Price ({currencyPrefix})
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={outsideProductRate}
                    onChange={e => setOutsideProductRate(e.target.value)}
                    placeholder="0"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-right font-mono tabular-nums text-white focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                <span className="text-slate-400 font-medium">Line Total</span>
                <span className="font-mono tabular-nums font-bold text-sm text-emerald-400">
                  {formatInvoiceMoney(
                    parsePositiveNum(outsideProductQty) * parsePositiveNum(outsideProductRate),
                    currencyPrefix
                  )}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsOutsideStockModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => handleAddOutsideStockProduct(true)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-amber-500/35 text-amber-300 text-xs font-semibold transition"
                >
                  Add &amp; Another
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add to Invoice</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
