import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { DebtService, StockLoanItemInput } from '../../services/debtService';
import { DebtRecord, DebtType, Product, Sale } from '../../types';
import { formatCurrency, formatDate } from '../../utils/formatters';
import { formatPriceInput, parsePriceInput } from '../../utils/priceInput';
import {
  canUserSell,
  hasAdminAccess,
  isPlatformAdmin,
} from '../../utils/permissions';
import { normalizeShopAssistants } from '../../../shared/shopAssistants';
import {
  downloadDebtDetailPdf,
  downloadDebtLedgerPdf,
  printDebtDetailPdf,
  printDebtLedgerPdf,
} from '../../utils/pdfExport';
import {
  DollarSign,
  Plus,
  Minus,
  Search,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Phone,
  Edit2,
  Trash2,
  Filter,
  FileText,
  ArrowUpRight,
  ArrowDownLeft,
  X,
  History,
  Eye,
  Printer,
  Download,
  RotateCcw,
  Receipt,
  Check,
  ChevronDown,
  Loader2,
  Archive,
  CircleDot,
  Package,
  Store as StoreIcon,
  UserCheck,
} from 'lucide-react';

const PAGE_SIZE = 10;
const LOAN_SEARCH_PAGE_SIZE = 15;

const DECIMAL_UNIT_REGEX =
  /(kg|kilogram|g\b|gram|liter|litre|^l$|\bl\b|ml|milliliter|millilitre|meter|mita|metre|^m$|\bm\b|sentimita|cm|oz|lb)/i;

const isDecimalUnit = (unit?: string): boolean => {
  if (!unit) return false;
  return DECIMAL_UNIT_REGEX.test(unit.trim());
};

interface DraftLoanItem {
  product: Product;
  quantity: string;
  unitPrice: string;
}

export const DebtManagement: React.FC = () => {
  const {
    currentUser,
    dbState,
    addToast,
    showReceipt,
    availableShops,
    currentShop,
  } = useApp();
  const settings = dbState.settings;
  const products = dbState.products || [];
  const sales = dbState.sales || [];

  // Active type filter: 'ALL' | 'WE_DEMAND' | 'THEY_DEMAND'
  const [activeTypeTab, setActiveTypeTab] = useState<'ALL' | DebtType>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'STOCK_LOAN' | 'MANUAL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // Pagination — separate counters for ACTIVE and COMPLETED
  const [activeVisible, setActiveVisible] = useState(PAGE_SIZE);
  const [completedVisible, setCompletedVisible] = useState(PAGE_SIZE);
  const [loadingActive, setLoadingActive] = useState(false);
  const [loadingCompleted, setLoadingCompleted] = useState(false);

  // Modal states
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [editingDebt, setEditingDebt] = useState<DebtRecord | null>(null);
  const [payingDebt, setPayingDebt] = useState<DebtRecord | null>(null);
  const [viewingHistoryDebt, setViewingHistoryDebt] = useState<DebtRecord | null>(null);
  const [voidingDebt, setVoidingDebt] = useState<DebtRecord | null>(null);
  const [deletingDebt, setDeletingDebt] = useState<DebtRecord | null>(null);
  const [isSubmittingDebt, setIsSubmittingDebt] = useState(false);
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const [isVoidingDebt, setIsVoidingDebt] = useState(false);
  const [isDeletingDebt, setIsDeletingDebt] = useState(false);
  const [pdfBusyMode, setPdfBusyMode] = useState<'ledger_print' | 'ledger_download' | 'detail_print' | 'detail_download' | null>(null);

  // Form State (Create / Edit)
  const [formType, setFormType] = useState<DebtType>('WE_DEMAND');
  const [debtMode, setDebtMode] = useState<'STOCK_LOAN' | 'MANUAL'>('MANUAL');
  const [formShopId, setFormShopId] = useState<string>('');
  const [formAssistantName, setFormAssistantName] = useState<string>('');
  const [productSearch, setProductSearch] = useState<string>('');
  const [loanSearchVisibleLimit, setLoanSearchVisibleLimit] = useState<number>(
    LOAN_SEARCH_PAGE_SIZE
  );
  const loanProductSearchRef = useRef<HTMLInputElement>(null);
  const [loanItems, setLoanItems] = useState<DraftLoanItem[]>([]);
  const [formName, setFormName] = useState('');
  const [formProduct, setFormProduct] = useState('');
  const [formAmount, setFormAmount] = useState('');
  const [formDueDate, setFormDueDate] = useState('');
  const [formContact, setFormContact] = useState('');
  const [formNotes, setFormNotes] = useState('');

  // Payment Form State
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('CASH');
  const [paymentNote, setPaymentNote] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => DebtService.getTodayStr());

  const activeShops = useMemo(
    () => (availableShops || []).filter(s => s.status === 'ACTIVE'),
    [availableShops]
  );

  const selectedFormShop = useMemo(
    () => activeShops.find(s => s.id === formShopId) || availableShops.find(s => s.id === formShopId),
    [activeShops, availableShops, formShopId]
  );

  const shopAssistants = useMemo(() => {
    if (!settings?.enableSalesAssistant || !selectedFormShop) return [];
    return normalizeShopAssistants(selectedFormShop.assistants);
  }, [settings?.enableSalesAssistant, selectedFormShop]);

  const canLendFromStock = Boolean(currentUser && canUserSell(currentUser));

  // Products available for lending in the selected shop (accounting for already-held qty when editing)
  const editingOriginalQtyMap = useMemo(() => {
    const map = new Map<string, number>();
    if (editingDebt?.isStockLoan && !editingDebt.convertedSaleId && editingDebt.items) {
      for (const item of editingDebt.items) {
        map.set(
          item.productId,
          Number(((map.get(item.productId) || 0) + Number(item.quantity || 0)).toFixed(4))
        );
      }
    }
    return map;
  }, [editingDebt]);

  const getMaxAllowableQty = (product: Product): number => {
    const current = Math.max(0, Number(product.currentStock || 0));
    const heldByEditing = editingOriginalQtyMap.get(product.id) || 0;
    return Number((current + heldByEditing).toFixed(4));
  };

  const { searchableShopProducts, zeroStockSearchMatches } = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!formShopId || !q) {
      return {
        searchableShopProducts: [] as Product[],
        zeroStockSearchMatches: [] as Product[],
      };
    }

    const tokens = q.split(/\s+/).filter(Boolean);
    const inStock: Product[] = [];
    const outOfStock: Product[] = [];

    for (const p of products) {
      if (p.shopId !== formShopId) continue;
      if (p.status !== 'ACTIVE') continue;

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

      if (!tokens.every(t => hay.includes(t))) continue;

      const maxAvail = getMaxAllowableQty(p);
      if (maxAvail > 0) {
        inStock.push(p);
      } else {
        outOfStock.push(p);
      }
    }

    inStock.sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(q) ? 1 : 0;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 1 : 0;
      if (aStarts !== bStarts) return bStarts - aStarts;
      const aQty = getMaxAllowableQty(a);
      const bQty = getMaxAllowableQty(b);
      if (bQty !== aQty) return bQty - aQty;
      return a.name.localeCompare(b.name);
    });

    return {
      searchableShopProducts: inStock,
      zeroStockSearchMatches: outOfStock,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, formShopId, productSearch, editingOriginalQtyMap]);

  const loanSubtotal = useMemo(() => {
    return Number(
      loanItems
        .reduce((sum, item) => {
          const q = Number(item.quantity) || 0;
          const p = parsePriceInput(item.unitPrice) || 0;
          return sum + q * p;
        }, 0)
        .toFixed(2)
    );
  }, [loanItems]);

  const loanTotalUnits = useMemo(() => {
    return Number(
      loanItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0).toFixed(4)
    );
  }, [loanItems]);

  const salesById = useMemo(() => {
    const m = new Map<string, Sale>();
    for (const s of sales) {
      m.set(s.id, s);
    }
    return m;
  }, [sales]);

  // Compute live debts (FILTERED BY USER)
  const debts = useMemo(() => {
    return DebtService.getAllDebts(currentUser || undefined);
  }, [dbState.debts, currentUser]);

  // Compute summary metrics (FILTERED BY USER)
  const summary = useMemo(() => {
    return DebtService.getSummary(currentUser || undefined);
  }, [dbState.debts, currentUser]);

  const stockLoanCount = useMemo(
    () => debts.filter(d => d.isStockLoan).length,
    [debts]
  );

  // ─────────────────────────────────────────────────────────────
  // 1) FILTER (type, source, status, search, date)
  // ─────────────────────────────────────────────────────────────
  const filteredDebts = useMemo(() => {
    return debts.filter(d => {
      if (activeTypeTab !== 'ALL' && d.type !== activeTypeTab) return false;
      if (sourceFilter === 'STOCK_LOAN' && !d.isStockLoan) return false;
      if (sourceFilter === 'MANUAL' && d.isStockLoan) return false;
      if (statusFilter !== 'ALL' && d.status !== statusFilter) return false;

      if (startDate) {
        const compareDate = (d.dueDate || d.createdAt).slice(0, 10);
        if (compareDate < startDate) return false;
      }
      if (endDate) {
        const compareDate = (d.dueDate || d.createdAt).slice(0, 10);
        if (compareDate > endDate) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const nameMatch = d.debtorName.toLowerCase().includes(q);
        const prodMatch = (d.productDescription || '').toLowerCase().includes(q);
        const contactMatch = (d.contact || '').toLowerCase().includes(q);
        const notesMatch = (d.notes || '').toLowerCase().includes(q);
        const shopMatch = (d.shopName || '').toLowerCase().includes(q);
        const receiptMatch = (d.convertedReceiptNumber || '').toLowerCase().includes(q);
        const itemMatch = (d.items || []).some(
          i => i.productName.toLowerCase().includes(q) || (i.sku || '').toLowerCase().includes(q)
        );
        if (
          !nameMatch &&
          !prodMatch &&
          !contactMatch &&
          !notesMatch &&
          !shopMatch &&
          !receiptMatch &&
          !itemMatch
        ) {
          return false;
        }
      }

      return true;
    });
  }, [debts, activeTypeTab, sourceFilter, statusFilter, startDate, endDate, searchQuery]);

  // ─────────────────────────────────────────────────────────────
  // 2) SPLIT — Active vs Completed
  // ─────────────────────────────────────────────────────────────
  const activeDebts = useMemo(() => {
    return filteredDebts
      .filter(d => d.status !== 'PAID' && d.status !== 'CANCELLED' && d.status !== 'ARCHIVED')
      .sort((a, b) => {
        const order: Record<string, number> = {
          OVERDUE: 0,
          DUE_TODAY: 1,
          PARTIALLY_PAID: 2,
          PENDING: 3,
        };
        const oa = order[a.status] ?? 99;
        const ob = order[b.status] ?? 99;
        if (oa !== ob) return oa - ob;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
  }, [filteredDebts]);

  const completedDebts = useMemo(() => {
    return filteredDebts
      .filter(d => d.status === 'PAID' || d.status === 'CANCELLED' || d.status === 'ARCHIVED')
      .sort((a, b) => {
        return (
          new Date(b.updatedAt || b.createdAt).getTime() -
          new Date(a.updatedAt || a.createdAt).getTime()
        );
      });
  }, [filteredDebts]);

  // Reset pagination when filters change
  useEffect(() => {
    setActiveVisible(PAGE_SIZE);
    setCompletedVisible(PAGE_SIZE);
  }, [activeTypeTab, sourceFilter, statusFilter, searchQuery, startDate, endDate]);

  const visibleActive = activeDebts.slice(0, activeVisible);
  const visibleCompleted = completedDebts.slice(0, completedVisible);

  const hasMoreActive = activeDebts.length > activeVisible;
  const hasMoreCompleted = completedDebts.length > completedVisible;
  const remainingActive = activeDebts.length - activeVisible;
  const remainingCompleted = completedDebts.length - completedVisible;

  const handleSeeMoreActive = () => {
    setLoadingActive(true);
    setTimeout(() => {
      setActiveVisible(prev => prev + PAGE_SIZE);
      setLoadingActive(false);
    }, 250);
  };

  const handleSeeMoreCompleted = () => {
    setLoadingCompleted(true);
    setTimeout(() => {
      setCompletedVisible(prev => prev + PAGE_SIZE);
      setLoadingCompleted(false);
    }, 250);
  };

  const handleSeeLessActive = () => setActiveVisible(PAGE_SIZE);
  const handleSeeLessCompleted = () => setCompletedVisible(PAGE_SIZE);

  // Resolve default shop for stock lending
  const getDefaultShopId = () => {
    if (currentShop && currentShop.status === 'ACTIVE') return currentShop.id;
    return activeShops[0]?.id || '';
  };

  // Open Create Modal
  const openCreateModal = (
    type: DebtType = 'WE_DEMAND',
    mode: 'STOCK_LOAN' | 'MANUAL' = 'MANUAL'
  ) => {
    setEditingDebt(null);
    setFormType(type);
    const resolvedMode = type === 'WE_DEMAND' ? mode : 'MANUAL';
    setDebtMode(resolvedMode);
    setFormShopId(getDefaultShopId());
    setFormAssistantName('');
    setProductSearch('');
    setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);
    setLoanItems([]);
    setFormName('');
    setFormProduct('');
    setFormAmount('');
    setFormDueDate('');
    setFormContact('');
    setFormNotes('');
    setIsCreateModalOpen(true);
  };

  // Open Edit Modal
  const openEditModal = (debt: DebtRecord) => {
    setEditingDebt(debt);
    setFormType(debt.type);
    const isStock = Boolean(debt.isStockLoan);
    setDebtMode(isStock ? 'STOCK_LOAN' : 'MANUAL');
    setFormShopId(debt.shopId || getDefaultShopId());
    setFormAssistantName(debt.assistantName || '');
    setProductSearch('');
    setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);

    if (isStock && Array.isArray(debt.items)) {
      const mapped: DraftLoanItem[] = [];
      for (const item of debt.items) {
        const prod = products.find(p => p.id === item.productId);
        if (prod) {
          mapped.push({
            product: prod,
            quantity: String(item.quantity),
            unitPrice: formatPriceInput(String(item.unitPrice)),
          });
        }
      }
      setLoanItems(mapped);
    } else {
      setLoanItems([]);
    }

    setFormName(debt.debtorName);
    setFormProduct(debt.productDescription || '');
    setFormAmount(formatPriceInput(debt.amount.toString()));
    setFormDueDate(debt.dueDate ? debt.dueDate.slice(0, 10) : '');
    setFormContact(debt.contact || '');
    setFormNotes(debt.notes || '');
    setIsCreateModalOpen(true);
  };

  // Open Payment Modal
  const openPaymentModal = (debt: DebtRecord) => {
    setPayingDebt(debt);
    const remaining =
      debt.remainingAmount !== undefined
        ? debt.remainingAmount
        : debt.status === 'PAID'
        ? 0
        : debt.amount;
    setPaymentAmountInput(
      remaining > 0 ? formatPriceInput(remaining.toString()) : formatPriceInput(debt.amount.toString())
    );
    setPaymentMethod('CASH');
    setPaymentNote('');
    setPaymentDate(DebtService.getTodayStr());
  };

  const handleOpenConvertedSaleReceipt = (debt: DebtRecord) => {
    if (!debt.convertedSaleId) return;
    const sale = salesById.get(debt.convertedSaleId);
    if (sale) {
      showReceipt(sale);
    } else {
      addToast({
        type: 'info',
        title: `Sale ${debt.convertedReceiptNumber || ''}`,
        description: 'Pull latest cloud data if the receipt was recorded on another device.',
      });
    }
  };

  // Stock Loan Cart helpers
  const handleAddLoanProduct = (product: Product) => {
    const maxAvail = getMaxAllowableQty(product);
    if (maxAvail <= 0) {
      addToast({
        type: 'warning',
        title: 'Stock Imekwisha',
        description: `${product.name} haina salio dukani.`,
      });
      return;
    }

    const existingIdx = loanItems.findIndex(li => li.product.id === product.id);
    if (existingIdx !== -1) {
      const currentQty = Number(loanItems[existingIdx].quantity) || 0;
      const step = isDecimalUnit(product.unit) ? 0.5 : 1;
      const nextQty = Number(Math.min(maxAvail, currentQty + step).toFixed(4));
      if (nextQty <= currentQty) {
        addToast({
          type: 'warning',
          title: 'Imefikia Kiwango cha Stock',
          description: `Zimebaki ${maxAvail} ${product.unit || 'pcs'} pekee.`,
        });
        return;
      }
      setLoanItems(prev => {
        const updated = { ...prev[existingIdx], quantity: String(nextQty) };
        return [updated, ...prev.filter((_, idx) => idx !== existingIdx)];
      });
      setProductSearch('');
      setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);
      return;
    }

    const defaultQty = isDecimalUnit(product.unit) ? Math.min(1, maxAvail) : 1;
    const defaultPrice =
      product.proposedSellingPrice && product.proposedSellingPrice > 0
        ? product.proposedSellingPrice
        : product.sellingPrice || 0;

    setLoanItems(prev => [
      {
        product,
        quantity: String(defaultQty),
        unitPrice: formatPriceInput(String(defaultPrice)),
      },
      ...prev,
    ]);
    setProductSearch('');
    setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);
  };

  const handleLoanSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setProductSearch('');
      setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);
      return;
    }
    if (e.key === 'Enter' && productSearch.trim()) {
      e.preventDefault();
      const q = productSearch.trim().toLowerCase();
      const exact = searchableShopProducts.find(
        p =>
          (p.barcode || '').toLowerCase() === q ||
          (p.sku || '').toLowerCase() === q
      );
      if (exact) {
        handleAddLoanProduct(exact);
        return;
      }
      if (searchableShopProducts.length === 1) {
        handleAddLoanProduct(searchableShopProducts[0]);
      }
    }
  };

  const handleUpdateLoanItemQty = (productId: string, rawQty: string) => {
    const item = loanItems.find(li => li.product.id === productId);
    if (!item) return;
    if (rawQty === '' || rawQty === '.') {
      setLoanItems(prev =>
        prev.map(li => (li.product.id === productId ? { ...li, quantity: rawQty } : li))
      );
      return;
    }
    const parsed = Number(rawQty);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    const maxAvail = getMaxAllowableQty(item.product);
    const clamped = parsed > maxAvail ? maxAvail : parsed;
    setLoanItems(prev =>
      prev.map(li =>
        li.product.id === productId ? { ...li, quantity: clamped === parsed ? rawQty : String(clamped) } : li
      )
    );
  };

  const handleStepLoanItemQty = (productId: string, delta: number) => {
    const item = loanItems.find(li => li.product.id === productId);
    if (!item) return;
    const current = Number(item.quantity) || 0;
    const maxAvail = getMaxAllowableQty(item.product);
    const minVal = isDecimalUnit(item.product.unit) ? 0.1 : 1;
    const next = Number(Math.max(minVal, Math.min(maxAvail, current + delta)).toFixed(4));
    setLoanItems(prev =>
      prev.map(li => (li.product.id === productId ? { ...li, quantity: String(next) } : li))
    );
  };

  const handleUpdateLoanItemPrice = (productId: string, rawPrice: string) => {
    setLoanItems(prev =>
      prev.map(li =>
        li.product.id === productId ? { ...li, unitPrice: formatPriceInput(rawPrice) } : li
      )
    );
  };

  const handleRemoveLoanItem = (productId: string) => {
    setLoanItems(prev => prev.filter(li => li.product.id !== productId));
  };

  // Handle Form Submit (Create / Edit)
  const handleSaveDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || isSubmittingDebt) return;

    if (!formName.trim()) {
      addToast({ type: 'error', title: 'Tafadhali weka jina / Name is required' });
      return;
    }

    const isStockMode = formType === 'WE_DEMAND' && debtMode === 'STOCK_LOAN';

    if (editingDebt) {
      const isSettledStockLoan = Boolean(
        editingDebt.isStockLoan && (editingDebt.convertedSaleId || editingDebt.status === 'PAID')
      );

      if (isStockMode && !isSettledStockLoan) {
        if (loanItems.length === 0) {
          addToast({
            type: 'error',
            title: 'Chagua Bidhaa',
            description: 'Ongeza angalau bidhaa moja kutoka stock.',
          });
          return;
        }

        const editItemInputs: StockLoanItemInput[] = [];
        for (const li of loanItems) {
          const qty = Number(li.quantity);
          const price = parsePriceInput(li.unitPrice);
          if (!Number.isFinite(qty) || qty <= 0) {
            addToast({
              type: 'error',
              title: 'Kiasi Batili',
              description: `Weka kiasi halali kwa ${li.product.name}.`,
            });
            return;
          }
          if (!Number.isFinite(price) || price <= 0) {
            addToast({
              type: 'error',
              title: 'Bei Batili',
              description: `Weka bei halali kwa ${li.product.name}.`,
            });
            return;
          }
          editItemInputs.push({
            productId: li.product.id,
            quantity: qty,
            unitPrice: price,
          });
        }

        setIsSubmittingDebt(true);
        try {
          const res = await DebtService.updateDebt(
            editingDebt.id,
            {
              debtorName: formName.trim(),
              productDescription: formProduct.trim() || undefined,
              dueDate: formDueDate || undefined,
              contact: formContact.trim() || undefined,
              notes: formNotes.trim() || undefined,
              assistantName: formAssistantName.trim() || undefined,
              shopId: formShopId || editingDebt.shopId,
              editItems: editItemInputs,
            },
            currentUser
          );

          if (!res.success) {
            addToast({
              type: 'error',
              title: 'Imeshindikana Kusasisha',
              description: res.error || 'Imeshindikana kuhifadhi mabadiliko mtandaoni.',
            });
            return;
          }

          addToast({
            type: 'success',
            title: 'Deni la Stock Limesasishwa',
            description: `Rekodi ya ${formName.trim()} na salio la stock vimesasishwa.`,
          });
        } finally {
          setIsSubmittingDebt(false);
        }
      } else {
        const amt = isSettledStockLoan ? editingDebt.amount : parsePriceInput(formAmount);
        if (isNaN(amt) || amt <= 0) {
          addToast({ type: 'error', title: 'Weka kiasi sahihi / Enter a valid amount' });
          return;
        }

        const currentPaid = editingDebt.paidAmount || 0;
        const newRemaining = Math.max(0, amt - currentPaid);

        setIsSubmittingDebt(true);
        try {
          const res = await DebtService.updateDebt(
            editingDebt.id,
            {
              ...(isSettledStockLoan ? {} : { type: formType, amount: amt }),
              debtorName: formName.trim(),
              productDescription: formProduct.trim() || editingDebt.productDescription,
              paidAmount: currentPaid,
              remainingAmount: isSettledStockLoan ? editingDebt.remainingAmount : newRemaining,
              dueDate: formDueDate || undefined,
              contact: formContact.trim() || undefined,
              notes: formNotes.trim() || undefined,
              status: isSettledStockLoan
                ? editingDebt.status
                : newRemaining <= 0
                ? 'PAID'
                : currentPaid > 0
                ? 'PARTIALLY_PAID'
                : DebtService.calculateStatus({
                    ...editingDebt,
                    amount: amt,
                    paidAmount: currentPaid,
                    remainingAmount: newRemaining,
                    dueDate: formDueDate,
                  }),
            },
            currentUser
          );

          if (!res.success) {
            addToast({
              type: 'error',
              title: 'Imeshindikana Kusasisha',
              description: res.error || 'Imeshindikana kuhifadhi mabadiliko mtandaoni.',
            });
            return;
          }

          addToast({
            type: 'success',
            title: 'Deni Limesasishwa / Debt Updated',
            description: `Rekodi ya ${formName.trim()} imesasishwa kwa mafanikio.`,
          });
        } finally {
          setIsSubmittingDebt(false);
        }
      }
    } else if (isStockMode) {
      if (!canLendFromStock) {
        addToast({
          type: 'error',
          title: 'Ruhusa Imezuiwa',
          description: 'Selling/lending from stock has been disabled for your account.',
        });
        return;
      }
      if (!formShopId) {
        addToast({
          type: 'error',
          title: 'Chagua Duka',
          description: 'Tafadhali chagua duka unakokopeshea bidhaa.',
        });
        return;
      }
      if (loanItems.length === 0) {
        addToast({
          type: 'error',
          title: 'Hakuna Bidhaa',
          description: 'Ongeza angalau bidhaa moja kutoka stock.',
        });
        return;
      }

      const itemInputs: StockLoanItemInput[] = [];
      for (const li of loanItems) {
        const qty = Number(li.quantity);
        const price = parsePriceInput(li.unitPrice);
        if (!Number.isFinite(qty) || qty <= 0) {
          addToast({
            type: 'error',
            title: 'Kiasi Batili',
            description: `Weka kiasi halali kwa ${li.product.name}.`,
          });
          return;
        }
        if (!Number.isFinite(price) || price <= 0) {
          addToast({
            type: 'error',
            title: 'Bei Batili',
            description: `Weka bei halali kwa ${li.product.name}.`,
          });
          return;
        }
        itemInputs.push({
          productId: li.product.id,
          quantity: qty,
          unitPrice: price,
        });
      }

      setIsSubmittingDebt(true);
      try {
        const res = await DebtService.createDebt(
          {
            type: 'WE_DEMAND',
            debtorName: formName.trim(),
            productDescription: formProduct.trim() || undefined,
            amount: loanSubtotal,
            dueDate: formDueDate || undefined,
            contact: formContact.trim() || undefined,
            notes: formNotes.trim() || undefined,
            shopId: formShopId,
            isStockLoan: true,
            items: itemInputs,
            assistantName: formAssistantName.trim() || undefined,
          },
          currentUser
        );

        if (!res.success) {
          addToast({
            type: 'error',
            title: 'Imeshindikana Kukopesha',
            description: res.error || 'Imeshindikana kuhifadhi deni na kupunguza stock.',
          });
          return;
        }

        addToast({
          type: 'success',
          title: 'Mkopo wa Stock Umehifadhiwa',
          description: `Bidhaa (${loanItems.length}) zimetolewa kwenye stock ya ${selectedFormShop?.name || 'duka'} kwa ${formName.trim()} (${formatCurrency(loanSubtotal, settings.currencySymbol)}).`,
        });
      } finally {
        setIsSubmittingDebt(false);
      }
    } else {
      const amt = parsePriceInput(formAmount);
      if (isNaN(amt) || amt <= 0) {
        addToast({ type: 'error', title: 'Weka kiasi sahihi / Enter a valid amount' });
        return;
      }

      setIsSubmittingDebt(true);
      try {
        const res = await DebtService.createDebt(
          {
            type: formType,
            debtorName: formName.trim(),
            productDescription: formProduct.trim() || undefined,
            amount: amt,
            dueDate: formDueDate || undefined,
            contact: formContact.trim() || undefined,
            notes: formNotes.trim() || undefined,
          },
          currentUser
        );

        if (!res.success) {
          addToast({
            type: 'error',
            title: 'Imeshindikana Kuhifadhi',
            description: res.error || 'Imeshindikana kuhifadhi deni mtandaoni.',
          });
          return;
        }

        addToast({
          type: 'success',
          title:
            formType === 'WE_DEMAND'
              ? 'Deni la Mteja Limehifadhiwa'
              : 'Deni la Kampuni Limehifadhiwa',
          description: `Rekodi ya ${formName.trim()} (${formatCurrency(amt, settings.currencySymbol)}) imehifadhiwa.`,
        });
      } finally {
        setIsSubmittingDebt(false);
      }
    }

    setIsCreateModalOpen(false);
    setEditingDebt(null);
  };

  // Handle Recording Payment
  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingDebt || !currentUser || isSubmittingPayment) return;

    const paymentAmt = parsePriceInput(paymentAmountInput);
    if (isNaN(paymentAmt) || paymentAmt <= 0) {
      addToast({
        type: 'error',
        title: 'Kiasi Batili',
        description: 'Tafadhali weka kiasi halali cha malipo.',
      });
      return;
    }

    const currentRemaining =
      payingDebt.remainingAmount !== undefined
        ? payingDebt.remainingAmount
        : payingDebt.amount - (payingDebt.paidAmount || 0);

    if (paymentAmt > currentRemaining && currentRemaining > 0) {
      addToast({
        type: 'error',
        title: 'Kiasi Kimezidi Salio',
        description: `Kiasi ulichoweka (${formatCurrency(
          paymentAmt,
          settings.currencySymbol
        )}) kinazidi salio lililobaki (${formatCurrency(
          currentRemaining,
          settings.currencySymbol
        )}).`,
      });
      return;
    }

    const todayStr = DebtService.getTodayStr();
    if (paymentDate > todayStr) {
      addToast({
        type: 'error',
        title: 'Tarehe ya Mbele Hairuhusiwi',
        description: 'Tarehe ya malipo haiwezi kuwa siku zijazo.',
      });
      return;
    }

    setIsSubmittingPayment(true);
    try {
      const res = await DebtService.recordPayment(payingDebt.id, paymentAmt, currentUser, {
        paymentDate,
        paymentMethod,
        notes: paymentNote,
      });

      if (res.success && res.debt) {
        const remainingAfter = res.debt.remainingAmount ?? 0;
        const isComplete = remainingAfter <= 0;

        if (res.createdSale) {
          addToast({
            type: 'success',
            title: 'Deni Limelipwa & Mauzo Yamerekodiwa!',
            description: `Deni la ${payingDebt.debtorName} limekamilika na risiti ${res.createdSale.receiptNumber} imetengenezwa kwa tarehe ${res.createdSale.saleDate}.`,
          });
          showReceipt(res.createdSale);
        } else {
          const settledMsg = res.settledPurchase
            ? ` Purchase ${res.settledPurchase.purchaseNumber} imebadilishwa kuwa Paid in Full.`
            : '';

          addToast({
            type: 'success',
            title: isComplete ? 'Malipo Yamekamilika!' : 'Malipo ya Awamu Yamepokelewa',
            description: isComplete
              ? `Deni la ${payingDebt.debtorName} limelipwa kikamilifu (${formatCurrency(
                  payingDebt.amount,
                  settings.currencySymbol
                )}).${settledMsg}`
              : `Imelipwa ${formatCurrency(
                  paymentAmt,
                  settings.currencySymbol
                )}. Baki iliyobaki: ${formatCurrency(remainingAfter, settings.currencySymbol)}.`,
          });
        }

        setPayingDebt(null);
        setPaymentAmountInput('');
        setPaymentNote('');
      } else {
        addToast({
          type: 'error',
          title: 'Hitilafu ya Malipo',
          description: res.error || 'Imeshindikana kurekodi malipo.',
        });
      }
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const buildLedgerPdfMeta = () => {
    const scopeParts: string[] = [];
    if (activeTypeTab === 'WE_DEMAND') scopeParts.push('Tunadai');
    else if (activeTypeTab === 'THEY_DEMAND') scopeParts.push('Wanatudai');
    if (sourceFilter === 'STOCK_LOAN') scopeParts.push('Stock Loans');
    else if (sourceFilter === 'MANUAL') scopeParts.push('Manual');

    let title = 'DEBT LEDGER REPORT';
    let scopeSlug = 'all_debts';

    if (sourceFilter === 'STOCK_LOAN' && activeTypeTab === 'WE_DEMAND') {
      title = 'TUNADAI - STOCK LOANS REPORT';
      scopeSlug = 'tunadai_stock_loans';
    } else if (sourceFilter === 'STOCK_LOAN') {
      title = 'STOCK LOANS REPORT';
      scopeSlug = 'stock_loans';
    } else if (activeTypeTab === 'WE_DEMAND') {
      title = 'TUNAWADAI (WE DEMAND) REPORT';
      scopeSlug = 'tunawadai_we_demand';
    } else if (activeTypeTab === 'THEY_DEMAND') {
      title = 'WANAOTUDAI (THEY DEMAND) REPORT';
      scopeSlug = 'wanaotudai_they_demand';
    }

    const notes: string[] = [];
    if (scopeParts.length > 0) notes.push(`View: ${scopeParts.join(' / ')}`);
    if (statusFilter !== 'ALL') notes.push(`Status: ${statusFilter}`);
    if (startDate || endDate) notes.push(`Dates: ${startDate || '...'} to ${endDate || '...'}`);
    if (searchQuery.trim()) notes.push(`Search: "${searchQuery.trim()}"`);

    return {
      title,
      scopeSlug,
      filterNotes: notes.length > 0 ? notes.join(' | ') : 'Scope: All Records',
    };
  };

  const handlePrintLedgerPdf = async () => {
    if (pdfBusyMode) return;
    if (filteredDebts.length === 0) {
      addToast({
        type: 'warning',
        title: 'Nothing to Print',
        description: 'No debt records match the active view or filters.',
      });
      return;
    }
    setPdfBusyMode('ledger_print');
    try {
      const meta = buildLedgerPdfMeta();
      const res = await printDebtLedgerPdf(filteredDebts, settings, meta);
      if (res.ok) {
        addToast({
          type: 'success',
          title: res.mode === 'fallback_download' ? 'Debt Ledger PDF Saved' : 'Print Dialog Opened',
          description: `Prepared ${filteredDebts.length} debt record(s) for ${meta.title}.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Print Failed',
          description: res.error || 'Could not print debt ledger.',
        });
      }
    } finally {
      setPdfBusyMode(null);
    }
  };

  const handleDownloadLedgerPdf = async () => {
    if (pdfBusyMode) return;
    if (filteredDebts.length === 0) {
      addToast({
        type: 'warning',
        title: 'Nothing to Export',
        description: 'No debt records match the active view or filters.',
      });
      return;
    }
    setPdfBusyMode('ledger_download');
    try {
      const meta = buildLedgerPdfMeta();
      const ok = await downloadDebtLedgerPdf(filteredDebts, settings, meta);
      if (ok) {
        addToast({
          type: 'success',
          title: 'PDF Downloaded',
          description: `Exported ${filteredDebts.length} debt record(s).`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Export Failed',
          description: 'Could not generate debt ledger PDF.',
        });
      }
    } finally {
      setPdfBusyMode(null);
    }
  };

  const handlePrintDebtDetail = async (debt: DebtRecord) => {
    if (pdfBusyMode) return;
    setPdfBusyMode('detail_print');
    try {
      const res = await printDebtDetailPdf(debt, settings);
      if (res.ok) {
        addToast({
          type: 'success',
          title: res.mode === 'fallback_download' ? 'Debt Statement PDF Saved' : 'Print Dialog Opened',
          description: `Statement for ${debt.debtorName} is ready.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Print Failed',
          description: res.error || 'Could not print debt statement.',
        });
      }
    } finally {
      setPdfBusyMode(null);
    }
  };

  const handleDownloadDebtDetail = async (debt: DebtRecord) => {
    if (pdfBusyMode) return;
    setPdfBusyMode('detail_download');
    try {
      const ok = await downloadDebtDetailPdf(debt, settings);
      if (ok) {
        addToast({
          type: 'success',
          title: 'PDF Downloaded',
          description: `Saved statement for ${debt.debtorName}.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Download Failed',
          description: 'Could not generate debt statement PDF.',
        });
      }
    } finally {
      setPdfBusyMode(null);
    }
  };

  // Handle Void - returns lent stock back to shop and deletes full unpaid debt
  const handleConfirmVoid = async () => {
    if (!voidingDebt || !currentUser || isVoidingDebt) return;

    const canManage =
      isPlatformAdmin(currentUser) ||
      hasAdminAccess(currentUser) ||
      Boolean(currentUser.permissions?.canManageDebts) ||
      voidingDebt.createdByUserId === currentUser.id;

    if (!canManage) {
      addToast({
        type: 'error',
        title: 'Imeshindikana Ku-Void',
        description: 'Huna ruhusa ya ku-void deni hili.',
      });
      setVoidingDebt(null);
      return;
    }

    setIsVoidingDebt(true);
    try {
      const result = await DebtService.voidDebt(voidingDebt.id, currentUser);
      if (result.success) {
        addToast({
          type: 'success',
          title: 'Deni Limefutwa (Voided)',
          description:
            result.restockedCount && result.restockedCount > 0
              ? `Deni la ${voidingDebt.debtorName} limefutwa na bidhaa ${result.restockedCount} zimerudishwa kwenye stock.`
              : `Deni la ${voidingDebt.debtorName} limefutwa kama awali.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Imeshindikana Ku-Void',
          description: result.error || 'Imeshindikana ku-void deni hili.',
        });
      }
      setVoidingDebt(null);
    } finally {
      setIsVoidingDebt(false);
    }
  };

  // Handle Delete - ONLY for fully paid debts (deletes permanently without returning stock)
  const handleConfirmDelete = async () => {
    if (!deletingDebt || !currentUser || isDeletingDebt) return;

    const canDelete =
      isPlatformAdmin(currentUser) ||
      hasAdminAccess(currentUser) ||
      Boolean(currentUser.permissions?.canManageDebts) ||
      deletingDebt.createdByUserId === currentUser.id;

    if (!canDelete) {
      addToast({
        type: 'error',
        title: 'Imeshindikana Kufuta',
        description: 'Huna ruhusa ya kufuta rekodi za madeni.',
      });
      setDeletingDebt(null);
      return;
    }

    setIsDeletingDebt(true);
    try {
      const result = await DebtService.deleteDebt(deletingDebt.id, currentUser);

      if (result.success) {
        addToast({
          type: 'success',
          title: 'Deni Limefutwa',
          description: `Rekodi ya ${deletingDebt.debtorName} imefutwa bila kurudisha stock.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Imeshindikana Kufuta',
          description: result.error || 'Rekodi ya deni haikupatikana au imeshindikana kufutwa.',
        });
      }

      setDeletingDebt(null);
    } finally {
      setIsDeletingDebt(false);
    }
  };

  // ─────────────────────────────────────────────────────────────
  // ROW RENDERER (shared for active + completed)
  // ─────────────────────────────────────────────────────────────
  const renderDebtRow = (debt: DebtRecord) => {
    const isPaid = debt.status === 'PAID';
    const isPartiallyPaid = debt.status === 'PARTIALLY_PAID';
    const isOverdue = debt.status === 'OVERDUE';
    const isDueToday = debt.status === 'DUE_TODAY';
    const overdueDays = isOverdue ? DebtService.getOverdueDays(debt.dueDate) : 0;
    const paidAmount = debt.paidAmount || (isPaid ? debt.amount : 0);
    const remainingAmount =
      debt.remainingAmount !== undefined
        ? debt.remainingAmount
        : isPaid
        ? 0
        : Math.max(0, debt.amount - paidAmount);
    const paymentsCount = debt.payments?.length || (paidAmount > 0 ? 1 : 0);
    const canDelete =
      isPlatformAdmin(currentUser) ||
      hasAdminAccess(currentUser) ||
      Boolean(currentUser?.permissions?.canManageDebts);

    return (
      <tr
        key={debt.id}
        className={`hover:bg-slate-850/60 transition ${
          isOverdue && !isPaid ? 'bg-rose-950/10' : ''
        }`}
      >
        {/* Type */}
        <td className="py-3.5 px-4 whitespace-nowrap">
          {debt.type === 'WE_DEMAND' ? (
            <div className="space-y-0.5">
              <span className="inline-flex items-center gap-1 text-emerald-400 text-[11px] font-semibold">
                <ArrowDownLeft className="w-3.5 h-3.5" /> Tunadai
              </span>
              {debt.isStockLoan && (
                <div className="text-[10px] text-sky-400 font-medium">
                  Stock Loan
                </div>
              )}
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-400 text-[11px] font-semibold">
              <ArrowUpRight className="w-3.5 h-3.5" /> Wanatudai
            </span>
          )}
        </td>

        {/* Debtor Name */}
        <td className="py-3.5 px-4 font-semibold text-white">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span>{debt.debtorName}</span>
            {debt.type === 'THEY_DEMAND' && DebtService.extractPurchaseIdFromDebt(debt) && (
              <span className="text-[10px] text-sky-400 font-medium">
                · Purchase Linked
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400 font-normal mt-0.5 flex-wrap">
            {debt.contact && (
              <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                <Phone className="w-3 h-3 text-slate-500" />
                {debt.contact}
              </span>
            )}
            {debt.isStockLoan && debt.shopName && (
              <span className="text-slate-500">
                {debt.contact ? '· ' : ''}
                {debt.shopName}
                {debt.assistantName ? ` · ${debt.assistantName}` : ''}
              </span>
            )}
          </div>
        </td>

        {/* Product / Description */}
        <td className="py-3.5 px-4 text-slate-300">
          <div className="font-medium max-w-xs truncate">
            {debt.productDescription || '—'}
          </div>
          {debt.isStockLoan && debt.items && debt.items.length > 0 && (
            <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span>{debt.items.length} stock item{debt.items.length > 1 ? 's' : ''} deducted</span>
              {debt.convertedSaleId && debt.convertedReceiptNumber && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => handleOpenConvertedSaleReceipt(debt)}
                    className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-mono tabular-nums underline-offset-2 hover:underline"
                    title="View auto-created sale receipt"
                  >
                    <Receipt className="w-3 h-3" />
                    <span>
                      Sale #{debt.convertedReceiptNumber} ({debt.convertedSaleDate || debt.paidAt})
                    </span>
                  </button>
                </>
              )}
            </div>
          )}
          {debt.notes && (
            <div className="text-[10px] text-slate-500 truncate max-w-xs mt-0.5">{debt.notes}</div>
          )}
        </td>

        {/* Total */}
        <td className="py-3.5 px-4 font-mono tabular-nums font-semibold text-slate-300 whitespace-nowrap">
          {formatCurrency(debt.amount, settings.currencySymbol)}
        </td>

        {/* Paid */}
        <td className="py-3.5 px-4 font-mono tabular-nums whitespace-nowrap">
          <span className={paidAmount > 0 ? 'text-emerald-400 font-bold' : 'text-slate-500'}>
            {formatCurrency(paidAmount, settings.currencySymbol)}
          </span>
          {paymentsCount > 1 && (
            <button
              onClick={() => setViewingHistoryDebt(debt)}
              className="block text-[10px] text-blue-400 hover:underline mt-0.5 font-sans"
            >
              ({paymentsCount} awamu)
            </button>
          )}
        </td>

        {/* Remaining */}
        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-sm whitespace-nowrap">
          {remainingAmount <= 0 ? (
            <span className="text-emerald-400 text-xs flex items-center gap-1 font-sans font-semibold">
              <Check className="w-3.5 h-3.5" /> 0 (Hakuna Deni)
            </span>
          ) : (
            <span
              className={
                debt.type === 'WE_DEMAND'
                  ? 'text-emerald-300 font-extrabold'
                  : 'text-amber-300 font-extrabold'
              }
            >
              {formatCurrency(remainingAmount, settings.currencySymbol)}
            </span>
          )}
        </td>

        {/* Due Date */}
        <td className="py-3.5 px-4 whitespace-nowrap">
          {debt.dueDate ? (
            <div>
              <div className="font-mono tabular-nums text-slate-300">
                {formatDate(debt.dueDate)}
              </div>
              {isOverdue && !isPaid && (
                <div className="text-[10px] font-semibold text-rose-400 flex items-center gap-1 mt-0.5">
                  <AlertTriangle className="w-3 h-3" /> Zimepita siku {overdueDays}
                </div>
              )}
              {isDueToday && !isPaid && (
                <div className="text-[10px] font-semibold text-amber-400 flex items-center gap-1 mt-0.5">
                  <Clock className="w-3 h-3" /> Inatakiwa leo
                </div>
              )}
            </div>
          ) : (
            <span className="text-slate-500">Haina tarehe</span>
          )}
        </td>

        {/* Status */}
        <td className="py-3.5 px-4 whitespace-nowrap">
          {isPaid ? (
            <span className="inline-flex items-center gap-1 text-emerald-400 text-[11px] font-bold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {debt.convertedSaleId ? 'Imelipwa · Sale Created' : 'Imelipwa Kamili'}
            </span>
          ) : isPartiallyPaid ? (
            <span className="inline-flex items-center gap-1 text-blue-400 text-[11px] font-semibold">
              <Clock className="w-3.5 h-3.5" /> Imelipwa Sehemu
            </span>
          ) : isOverdue ? (
            <span className="inline-flex items-center gap-1 text-rose-400 text-[11px] font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" /> Imechelewa
            </span>
          ) : isDueToday ? (
            <span className="inline-flex items-center gap-1 text-amber-400 text-[11px] font-semibold">
              <Clock className="w-3.5 h-3.5" /> Inatakiwa Leo
            </span>
          ) : (
            <span className="inline-flex items-center text-slate-300 text-[11px] font-medium">
              Inasubiri (Pending)
            </span>
          )}
        </td>

        {/* Actions */}
        <td className="py-3.5 px-4 text-right whitespace-nowrap">
          <div className="flex items-center justify-end gap-1.5">
            {!isPaid && (
              <button
                onClick={() => openPaymentModal(debt)}
                className={`px-2.5 py-1.5 rounded text-white font-bold text-xs flex items-center gap-1 shadow-sm transition whitespace-nowrap shrink-0 ${
                  debt.type === 'WE_DEMAND'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-amber-600 hover:bg-amber-500'
                }`}
                title="Weka malipo ya deni hili"
              >
                <DollarSign className="w-3.5 h-3.5" />
                <span>Lipa</span>
              </button>
            )}

            {debt.convertedSaleId && (
              <button
                onClick={() => handleOpenConvertedSaleReceipt(debt)}
                className="p-1.5 rounded hover:bg-slate-800 text-emerald-400 hover:text-emerald-300 transition"
                title="Fungua Risiti ya Mauzo"
              >
                <Receipt className="w-4 h-4" />
              </button>
            )}

            <button
              onClick={() => setViewingHistoryDebt(debt)}
              className="p-1.5 rounded hover:bg-slate-800 text-blue-400 hover:text-blue-300 transition"
              title="View Full Debt & History"
            >
              <Eye className="w-4 h-4" />
            </button>

            <button
              onClick={() => openEditModal(debt)}
              className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition"
              title="Hariri rekodi"
            >
              <Edit2 className="w-3.5 h-3.5" />
            </button>

            {canDelete && !isPaid && (
              <button
                onClick={() => setVoidingDebt(debt)}
                className="px-2 py-1 rounded bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/30 text-rose-300 hover:text-rose-200 text-[11px] font-semibold flex items-center gap-1 transition"
                title="Void debt (returns lent stock and deletes full debt)"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Void</span>
              </button>
            )}

            {canDelete && isPaid && (
              <button
                onClick={() => setDeletingDebt(debt)}
                className="p-1.5 rounded hover:bg-rose-900/40 text-slate-400 hover:text-rose-400 transition"
                title="Delete paid debt permanently (no stock return)"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  };

  const renderTableHead = () => (
    <thead>
      <tr className="border-b border-slate-800 bg-slate-950/80 text-slate-400 font-semibold text-[11px]">
        <th className="py-3 px-4">Aina</th>
        <th className="py-3 px-4">Mteja / Mtoa Huduma</th>
        <th className="py-3 px-4">Bidhaa / Maelezo</th>
        <th className="py-3 px-4">Jumla ya Deni</th>
        <th className="py-3 px-4">Kilicholipwa</th>
        <th className="py-3 px-4">Salio Lililobaki</th>
        <th className="py-3 px-4">Tarehe ya Kulipa</th>
        <th className="py-3 px-4">Hali</th>
        <th className="py-3 px-4 text-right">Vitendo</th>
      </tr>
    </thead>
  );

  return (
    <div
      id="debt-management-page"
      className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100"
    >
      {/* Top Header */}
      <header className="p-4 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-white">
                Usimamizi wa Madeni (Debt Ledger)
              </h1>
              <p className="text-xs text-slate-400">
                Kopesha kutoka stock au rekodi madeni ya kawaida · Mauzo hujirekodi siku deni linapokamilika
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => openCreateModal('WE_DEMAND', 'STOCK_LOAN')}
            disabled={!canLendFromStock}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
            title={
              canLendFromStock
                ? 'Kopesha bidhaa kutoka kwenye stock ya duka'
                : 'Selling is disabled for your account'
            }
          >
            <Package className="w-4 h-4" />
            <span>Lend From Stock</span>
          </button>

          <button
            onClick={() => openCreateModal('WE_DEMAND', 'MANUAL')}
            className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Tunadai (Manual)</span>
          </button>

          <button
            onClick={() => openCreateModal('THEY_DEMAND', 'MANUAL')}
            className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Wanatudai</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* SUMMARY KPI CARDS */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* WE DEMAND */}
          <div className="bg-slate-900/80 border border-emerald-500/30 rounded-xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
                <ArrowDownLeft className="w-4 h-4" />
                <span>Tunadai / We Demand</span>
                <span className="text-[11px] font-normal text-slate-400">
                  · Wateja wanaotudai pesa
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums font-semibold text-emerald-400">
                {summary.weDemand.totalCount} Rekodi
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                <div className="text-[11px] text-slate-400 font-medium">Kinachodaiwa</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-emerald-400 mt-0.5">
                  {formatCurrency(summary.weDemand.totalOutstanding, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">Salio lililobaki</div>
              </div>

              <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                <div className="text-[11px] text-amber-400 font-medium">Kulipwa Leo</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-amber-300 mt-0.5">
                  {formatCurrency(summary.weDemand.dueTodayAmount, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
                  {summary.weDemand.dueTodayCount} wateja
                </div>
              </div>

              <div className="bg-rose-950/15 border border-rose-900/40 rounded-lg p-2.5">
                <div className="text-[11px] text-rose-400 font-medium">Zimechelewa</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-rose-400 mt-0.5">
                  {formatCurrency(summary.weDemand.overdueAmount, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-rose-300/70 mt-0.5 font-mono tabular-nums">
                  {summary.weDemand.overdueCount} zimepitiliza
                </div>
              </div>

              <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                <div className="text-[11px] text-slate-400 font-medium">Zimelipwa</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-slate-200 mt-0.5">
                  {formatCurrency(summary.weDemand.paidAmount, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 font-mono tabular-nums">
                  {summary.weDemand.paidCount} zimekamilika
                </div>
              </div>
            </div>
          </div>

          {/* THEY DEMAND */}
          <div className="bg-slate-900/80 border border-amber-500/30 rounded-xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2 text-amber-400 font-bold text-sm">
                <ArrowUpRight className="w-4 h-4" />
                <span>Wanatudai / They Demand Us</span>
                <span className="text-[11px] font-normal text-slate-400">
                  · Watoa huduma
                </span>
              </div>
              <span className="text-xs font-mono tabular-nums font-semibold text-amber-400">
                {summary.theyDemand.totalCount} Rekodi
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                <div className="text-[11px] text-slate-400 font-medium">Wanachotudai</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-amber-400 mt-0.5">
                  {formatCurrency(summary.theyDemand.totalOutstanding, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">Madeni yetu</div>
              </div>

              <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                <div className="text-[11px] text-amber-400 font-medium">Kulipa Leo</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-amber-300 mt-0.5">
                  {formatCurrency(summary.theyDemand.dueTodayAmount, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">
                  {summary.theyDemand.dueTodayCount} watoa huduma
                </div>
              </div>

              <div className="bg-rose-950/15 border border-rose-900/40 rounded-lg p-2.5">
                <div className="text-[11px] text-rose-400 font-medium">Zimechelewa</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-rose-400 mt-0.5">
                  {formatCurrency(summary.theyDemand.overdueAmount, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-rose-300/70 mt-0.5 font-mono tabular-nums">
                  {summary.theyDemand.overdueCount} zimepitiliza
                </div>
              </div>

              <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                <div className="text-[11px] text-slate-400 font-medium">Tumeshalipa</div>
                <div className="text-sm sm:text-base font-bold font-mono tabular-nums text-slate-200 mt-0.5">
                  {formatCurrency(summary.theyDemand.paidAmount, settings.currencySymbol)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 font-mono tabular-nums">
                  {summary.theyDemand.paidCount} zimekamilika
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* CONTROLS & FILTER BAR */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-950 rounded-lg border border-slate-800 text-xs">
                <button
                  onClick={() => setActiveTypeTab('ALL')}
                  className={`px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap shrink-0 ${
                    activeTypeTab === 'ALL'
                      ? 'bg-slate-800 text-white shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Yote ({debts.length})
                </button>
                <button
                  onClick={() => setActiveTypeTab('WE_DEMAND')}
                  className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
                    activeTypeTab === 'WE_DEMAND'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-emerald-400 hover:bg-slate-900'
                  }`}
                >
                  <ArrowDownLeft className="w-3.5 h-3.5" />
                  Tunadai ({summary.weDemand.totalCount})
                </button>
                <button
                  onClick={() => setActiveTypeTab('THEY_DEMAND')}
                  className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 ${
                    activeTypeTab === 'THEY_DEMAND'
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'text-amber-400 hover:bg-slate-900'
                  }`}
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  Wanatudai ({summary.theyDemand.totalCount})
                </button>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-950 rounded-lg border border-slate-800 text-xs">
                <button
                  onClick={() => setSourceFilter('ALL')}
                  className={`px-2.5 py-1.5 rounded-md font-medium transition whitespace-nowrap shrink-0 ${
                    sourceFilter === 'ALL'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  All Sources
                </button>
                <button
                  onClick={() => setSourceFilter('STOCK_LOAN')}
                  className={`px-2.5 py-1.5 rounded-md font-medium transition whitespace-nowrap shrink-0 ${
                    sourceFilter === 'STOCK_LOAN'
                      ? 'bg-sky-600 text-white'
                      : 'text-sky-400 hover:bg-slate-900'
                  }`}
                >
                  Stock Loans ({stockLoanCount})
                </button>
                <button
                  onClick={() => setSourceFilter('MANUAL')}
                  className={`px-2.5 py-1.5 rounded-md font-medium transition whitespace-nowrap shrink-0 ${
                    sourceFilter === 'MANUAL'
                      ? 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Manual
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handlePrintLedgerPdf}
                  disabled={Boolean(pdfBusyMode)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 disabled:opacity-50"
                  title="Print PDF for active view (Tunadai / Wanatudai / Stock Loans)"
                >
                  {pdfBusyMode === 'ledger_print' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Printer className="w-3.5 h-3.5 text-sky-400" />
                  )}
                  <span>
                    Print PDF (
                    {sourceFilter === 'STOCK_LOAN'
                      ? 'Stock Loans'
                      : activeTypeTab === 'WE_DEMAND'
                      ? 'Tunawadai'
                      : activeTypeTab === 'THEY_DEMAND'
                      ? 'Wanaotudai'
                      : 'All'}
                    )
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadLedgerPdf}
                  disabled={Boolean(pdfBusyMode)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-800 text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 disabled:opacity-50"
                  title="Download PDF"
                >
                  {pdfBusyMode === 'ledger_download' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                  <span>PDF</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 flex items-center gap-1">
                  <Filter className="w-3.5 h-3.5" /> Hali:
                </span>
                <select
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value)}
                  className="bg-slate-950 text-xs text-white px-2.5 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
                >
                  <option value="ALL">Hali Zote (All Statuses)</option>
                  <option value="PENDING">Inasubiri (Pending)</option>
                  <option value="PARTIALLY_PAID">Imelipwa Sehemu (Partially Paid)</option>
                  <option value="DUE_TODAY">Inatakiwa Leo (Due Today)</option>
                  <option value="OVERDUE">Imechelewa (Overdue)</option>
                  <option value="PAID">Imelipwa Kamili (Fully Paid)</option>
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Tafuta jina, bidhaa, duka, risiti, simu..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full bg-slate-950 text-xs text-white pl-9 pr-8 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500 whitespace-nowrap">Kuanzia:</span>
              <input
                type="date"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
                className="w-full bg-slate-950 text-xs text-white px-2.5 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500 whitespace-nowrap">Mpaka:</span>
              <input
                type="date"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
                className="w-full bg-slate-950 text-xs text-white px-2.5 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
              />
              {(startDate || endDate) && (
                <button
                  onClick={() => {
                    setStartDate('');
                    setEndDate('');
                  }}
                  className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs"
                  title="Ondoa tarehe"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ACTIVE DEBTS SECTION */}
        <div>
          <div className="flex items-center justify-between mb-2 px-1">
            <div className="flex items-center gap-2">
              <CircleDot className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-bold text-white">
                Madeni Yanayoendelea (Active Debts)
              </h2>
              <span className="text-xs font-mono tabular-nums text-amber-400 font-semibold">
                · {activeDebts.length}
              </span>
            </div>
            <span className="text-[11px] text-slate-500">
              Yaliyochelewa, yanayotakiwa leo, na yenye malipo ya awamu
            </span>
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                {renderTableHead()}
                <tbody className="divide-y divide-slate-800/60">
                  {activeDebts.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-500">
                        <CheckCircle2 className="w-8 h-8 mx-auto mb-2 opacity-30 text-emerald-500" />
                        <div className="font-medium text-slate-400">
                          Hakuna madeni yanayoendelea
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          Madeni yote yamekamilika kulingana na vichujio vilivyowekwa.
                        </div>
                      </td>
                    </tr>
                  ) : (
                    visibleActive.map(renderDebtRow)
                  )}
                </tbody>
              </table>
            </div>

            {activeDebts.length > PAGE_SIZE && (
              <div className="px-5 py-3 border-t border-slate-800/60 bg-slate-950/30 flex items-center justify-between gap-3">
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  Showing{' '}
                  <span className="text-slate-300 font-semibold">
                    {Math.min(activeVisible, activeDebts.length)}
                  </span>{' '}
                  of{' '}
                  <span className="text-slate-300 font-semibold">{activeDebts.length}</span>{' '}
                  active debts
                </div>
                <div className="flex items-center gap-2">
                  {activeVisible > PAGE_SIZE && (
                    <button
                      onClick={handleSeeLessActive}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                    >
                      Show Less
                    </button>
                  )}
                  {hasMoreActive && (
                    <button
                      onClick={handleSeeMoreActive}
                      disabled={loadingActive}
                      className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white text-xs font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                    >
                      {loadingActive ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Loading...</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>
                            See More ({Math.min(PAGE_SIZE, remainingActive)} of {remainingActive})
                          </span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* COMPLETED DEBTS SECTION */}
        <div>
          <div className="flex items-center justify-between mb-2 px-1">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-bold text-white">
                Madeni Yaliyokamilika (All Completed)
              </h2>
              <span className="text-xs font-mono tabular-nums text-emerald-400 font-semibold">
                · {completedDebts.length}
              </span>
            </div>
            <span className="text-[11px] text-slate-500">
              Yaliyolipwa kikamilifu · Mikopo ya stock inaonyesha risiti ya mauzo
            </span>
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                {renderTableHead()}
                <tbody className="divide-y divide-slate-800/60">
                  {completedDebts.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-500">
                        <Archive className="w-8 h-8 mx-auto mb-2 opacity-30" />
                        <div className="font-medium text-slate-400">
                          Hakuna madeni yaliyokamilika bado
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          Madeni yatakayolipwa kikamilifu yataonekana hapa.
                        </div>
                      </td>
                    </tr>
                  ) : (
                    visibleCompleted.map(renderDebtRow)
                  )}
                </tbody>
              </table>
            </div>

            {completedDebts.length > PAGE_SIZE && (
              <div className="px-5 py-3 border-t border-slate-800/60 bg-slate-950/30 flex items-center justify-between gap-3">
                <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                  Showing{' '}
                  <span className="text-slate-300 font-semibold">
                    {Math.min(completedVisible, completedDebts.length)}
                  </span>{' '}
                  of{' '}
                  <span className="text-slate-300 font-semibold">{completedDebts.length}</span>{' '}
                  completed debts
                </div>
                <div className="flex items-center gap-2">
                  {completedVisible > PAGE_SIZE && (
                    <button
                      onClick={handleSeeLessCompleted}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                    >
                      Show Less
                    </button>
                  )}
                  {hasMoreCompleted && (
                    <button
                      onClick={handleSeeMoreCompleted}
                      disabled={loadingCompleted}
                      className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                    >
                      {loadingCompleted ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Loading...</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          <span>
                            See More ({Math.min(PAGE_SIZE, remainingCompleted)} of {remainingCompleted})
                          </span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* CREATE / EDIT DEBT MODAL */}
      {isCreateModalOpen && (() => {
        const isStockMode = formType === 'WE_DEMAND' && debtMode === 'STOCK_LOAN';
        const isSettledStockLoan = Boolean(
          editingDebt?.isStockLoan && (editingDebt.convertedSaleId || editingDebt.status === 'PAID')
        );

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs overflow-y-auto">
            <div
              className={`bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full ${
                isStockMode ? 'max-w-2xl' : 'max-w-lg'
              } overflow-hidden my-auto max-h-[92vh] flex flex-col`}
            >
              <div className="p-4 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between shrink-0">
                <h3 className="font-bold text-sm text-white flex items-center gap-2">
                  {isStockMode ? (
                    <Package className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <FileText className="w-4 h-4 text-emerald-400" />
                  )}
                  <span>
                    {editingDebt
                      ? editingDebt.isStockLoan
                        ? 'Hariri Mkopo wa Stock / Edit Stock Loan'
                        : 'Hariri Deni / Edit Debt Record'
                      : isStockMode
                      ? 'Kopesha Bidhaa Kutoka Stock (Lend From Stock)'
                      : formType === 'WE_DEMAND'
                      ? 'Rekodi Deni Jipya la Mteja (Tunadai)'
                      : 'Rekodi Deni Jipya la Kampuni (Wanatudai)'}
                  </span>
                </h3>
                <button
                  onClick={() => setIsCreateModalOpen(false)}
                  className="text-slate-400 hover:text-white p-1 rounded"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveDebt} className="p-5 space-y-4 overflow-y-auto">
                {/* Debt Type Selector (Hidden when editing settled stock loan) */}
                {!editingDebt && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setFormType('WE_DEMAND')}
                      className={`py-2 px-3 rounded-lg border text-xs font-semibold flex items-center justify-center gap-2 transition ${
                        formType === 'WE_DEMAND'
                          ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      <ArrowDownLeft className="w-4 h-4 text-emerald-400" />
                      <span>Tunadai (Mteja Anatupa)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setFormType('THEY_DEMAND');
                        setDebtMode('MANUAL');
                      }}
                      className={`py-2 px-3 rounded-lg border text-xs font-semibold flex items-center justify-center gap-2 transition ${
                        formType === 'THEY_DEMAND'
                          ? 'bg-amber-600/20 border-amber-500 text-amber-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      <ArrowUpRight className="w-4 h-4 text-amber-400" />
                      <span>Wanatudai (Mtoa Huduma)</span>
                    </button>
                  </div>
                )}

                {/* Lend From Stock vs Manual Switcher for WE_DEMAND on Create */}
                {!editingDebt && formType === 'WE_DEMAND' && (
                  <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-lg border border-slate-800 text-xs">
                    <button
                      type="button"
                      disabled={!canLendFromStock}
                      onClick={() => setDebtMode('STOCK_LOAN')}
                      className={`py-2 px-3 rounded-md font-semibold flex items-center justify-center gap-1.5 transition ${
                        debtMode === 'STOCK_LOAN'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      } disabled:opacity-40`}
                    >
                      <Package className="w-3.5 h-3.5" />
                      <span>Lend From Stock (Deduct Qty)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDebtMode('MANUAL')}
                      className={`py-2 px-3 rounded-md font-semibold flex items-center justify-center gap-1.5 transition ${
                        debtMode === 'MANUAL'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Manual / Cash Debt</span>
                    </button>
                  </div>
                )}

                {/* STOCK LENDING SECTION */}
                {isStockMode && (
                  <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                    {isSettledStockLoan ? (
                      <div className="text-xs text-emerald-300 space-y-2">
                        <div className="font-semibold flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                          <span>
                            Mkopo huu umeshalipwa na kurekodiwa kama Mauzo (#{editingDebt?.convertedReceiptNumber})
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">
                          Bidhaa na kiasi hakiwezi kubadilishwa hapa kwa kuwa risiti ya mauzo imeshatolewa. Unaweza kusasisha jina, simu, au maelezo.
                        </p>
                      </div>
                    ) : (
                      <>
                        {/* Shop + Assistant row */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-300 mb-1 flex items-center gap-1">
                              <StoreIcon className="w-3.5 h-3.5 text-emerald-400" />
                              Duka (Shop Stock Source) <span className="text-rose-400">*</span>
                            </label>
                            <select
                              value={formShopId}
                              disabled={Boolean(editingDebt)}
                              onChange={e => {
                                const nextShop = e.target.value;
                                if (nextShop !== formShopId) {
                                  setFormShopId(nextShop);
                                  setLoanItems([]);
                                  setFormAssistantName('');
                                  setProductSearch('');
                                  setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);
                                }
                              }}
                              className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-700 focus:outline-none focus:border-emerald-500 disabled:opacity-60"
                            >
                              {activeShops.length === 0 && (
                                <option value="">No active shops available</option>
                              )}
                              {activeShops.map(shop => (
                                <option key={shop.id} value={shop.id}>
                                  {shop.name}
                                </option>
                              ))}
                            </select>
                          </div>

                          {settings?.enableSalesAssistant && shopAssistants.length > 0 && (
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-300 mb-1 flex items-center gap-1">
                                <UserCheck className="w-3.5 h-3.5 text-sky-400" />
                                Sales Assistant (Hiari)
                              </label>
                              <select
                                value={formAssistantName}
                                onChange={e => setFormAssistantName(e.target.value)}
                                className="w-full bg-slate-900 text-xs text-white px-3 py-2 rounded-lg border border-slate-700 focus:outline-none focus:border-emerald-500"
                              >
                                <option value="">— Chagua Msaidizi —</option>
                                {shopAssistants.map(name => (
                                  <option key={name} value={name}>
                                    {name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>

                        {/* Product Search (matches Transfer Stock search layout — hidden until searched) */}
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-2">
                            <div className="relative flex-1 min-w-0">
                              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                              <input
                                ref={loanProductSearchRef}
                                type="text"
                                value={productSearch}
                                disabled={!formShopId}
                                inputMode="search"
                                autoComplete="off"
                                onChange={e => {
                                  setProductSearch(e.target.value);
                                  setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);
                                }}
                                onKeyDown={handleLoanSearchKeyDown}
                                placeholder={
                                  formShopId
                                    ? 'Search product name, SKU, or barcode — click to add...'
                                    : 'Select Shop above to search products...'
                                }
                                className="w-full bg-slate-900 border border-slate-700 rounded-xl pl-9 pr-9 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition"
                              />
                              {productSearch && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setProductSearch('');
                                    setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE);
                                    loanProductSearchRef.current?.focus();
                                  }}
                                  aria-label="Clear search"
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                            {loanItems.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setLoanItems([])}
                                className="shrink-0 px-3 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 active:bg-rose-500/30 border border-rose-500/30 text-rose-300 text-xs font-semibold whitespace-nowrap transition"
                              >
                                Clear All
                              </button>
                            )}
                          </div>

                          {formShopId && productSearch.trim() ? (
                            <div className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
                              <div className="px-3 py-2 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-slate-400">
                                  <strong className="text-white">
                                    {searchableShopProducts.length.toLocaleString()}
                                  </strong>{' '}
                                  match{searchableShopProducts.length === 1 ? '' : 'es'} in{' '}
                                  <strong className="text-slate-200">
                                    {selectedFormShop?.name || 'Shop'}
                                  </strong>{' '}
                                  for &ldquo;{productSearch.trim()}&rdquo;
                                  {searchableShopProducts.length > 0
                                    ? ' — click a product to add'
                                    : ''}
                                </span>
                              </div>

                              {searchableShopProducts.length === 0 ? (
                                <div className="py-7 px-4 text-center">
                                  <Package className="w-8 h-8 mx-auto text-slate-600 mb-1.5" />
                                  <p className="text-xs font-medium text-slate-400">
                                    {zeroStockSearchMatches.length > 0
                                      ? `"${zeroStockSearchMatches[0].name}" has 0 stock in ${selectedFormShop?.name || 'this shop'}`
                                      : `No products match “${productSearch.trim()}”`}
                                  </p>
                                  <p className="text-[11px] text-slate-500 mt-0.5">
                                    {zeroStockSearchMatches.length > 0
                                      ? `${zeroStockSearchMatches.length} matching item${zeroStockSearchMatches.length === 1 ? '' : 's'} out of stock — restock or transfer stock to this shop first.`
                                      : `Try a shorter search or check the SKU in ${selectedFormShop?.name || 'this shop'}.`}
                                  </p>
                                </div>
                              ) : (
                                <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/70 overscroll-contain">
                                  {searchableShopProducts
                                    .slice(0, loanSearchVisibleLimit)
                                    .map(prod => {
                                      const maxAvail = getMaxAllowableQty(prod);
                                      const inCart = loanItems.find(
                                        li => li.product.id === prod.id
                                      );
                                      const inCartQty = inCart
                                        ? Number(inCart.quantity) || 0
                                        : 0;
                                      const remainingAfterCart = Number(
                                        Math.max(0, maxAvail - inCartQty).toFixed(4)
                                      );
                                      const refPrice =
                                        prod.proposedSellingPrice && prod.proposedSellingPrice > 0
                                          ? prod.proposedSellingPrice
                                          : prod.sellingPrice || 0;
                                      const isAdded = Boolean(inCart);

                                      return (
                                        <button
                                          key={prod.id}
                                          type="button"
                                          onClick={() => handleAddLoanProduct(prod)}
                                          disabled={remainingAfterCart <= 0}
                                          className={`w-full text-left px-3 py-3 flex items-center justify-between gap-3 transition active:bg-slate-800/80 disabled:opacity-60 ${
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
                                                  remainingAfterCart > 0
                                                    ? 'text-emerald-400'
                                                    : 'text-amber-400'
                                                }
                                              >
                                                Avail: {remainingAfterCart.toLocaleString()}{' '}
                                                {prod.unit || 'pcs'}
                                              </span>
                                              <span className="text-emerald-400/90">
                                                {formatCurrency(refPrice, settings.currencySymbol)}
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
                                            <span>
                                              {isAdded
                                                ? remainingAfterCart <= 0
                                                  ? 'In List'
                                                  : '+1'
                                                : 'Add'}
                                            </span>
                                          </span>
                                        </button>
                                      );
                                    })}

                                  {searchableShopProducts.length > LOAN_SEARCH_PAGE_SIZE && (
                                    <div className="p-2.5 bg-slate-950 border-t border-slate-800/80 flex items-center gap-2">
                                      {loanSearchVisibleLimit > LOAN_SEARCH_PAGE_SIZE && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setLoanSearchVisibleLimit(LOAN_SEARCH_PAGE_SIZE)
                                          }
                                          className="flex-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold"
                                        >
                                          Show Less
                                        </button>
                                      )}
                                      {searchableShopProducts.length > loanSearchVisibleLimit && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setLoanSearchVisibleLimit(
                                              v => v + LOAN_SEARCH_PAGE_SIZE
                                            )
                                          }
                                          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold"
                                        >
                                          <ChevronDown className="w-3.5 h-3.5" />
                                          <span>
                                            See More (
                                            {Math.min(
                                              LOAN_SEARCH_PAGE_SIZE,
                                              searchableShopProducts.length -
                                                loanSearchVisibleLimit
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

                        {/* Selected Lent Items Table */}
                        {loanItems.length > 0 && (
                          <div className="border border-slate-800 rounded-lg overflow-hidden bg-slate-900">
                            <div className="overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="bg-slate-950 text-slate-400 border-b border-slate-800 text-[10px]">
                                  <tr>
                                    <th className="py-2 px-3">Bidhaa</th>
                                    <th className="py-2 px-2 text-center">Kiasi (Qty)</th>
                                    <th className="py-2 px-2 text-right">Bei / Unit</th>
                                    <th className="py-2 px-3 text-right">Jumla</th>
                                    <th className="py-2 px-2"></th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800/70">
                                  {loanItems.map(li => {
                                    const maxAvail = getMaxAllowableQty(li.product);
                                    const dec = isDecimalUnit(li.product.unit);
                                    const step = dec ? 0.5 : 1;
                                    const q = Number(li.quantity) || 0;
                                    const price = parsePriceInput(li.unitPrice) || 0;
                                    const lineTotal = Number((q * price).toFixed(2));
                                    const belowCost =
                                      li.product.purchasePrice > 0 &&
                                      price > 0 &&
                                      price < li.product.purchasePrice;

                                    return (
                                      <tr key={li.product.id}>
                                        <td className="py-2 px-3">
                                          <div className="font-semibold text-white">
                                            {li.product.name}
                                          </div>
                                          <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                                            Max: {maxAvail} {li.product.unit || 'pcs'}
                                            {li.product.purchasePrice > 0 && (
                                              <span>
                                                {' '}
                                                · Cost: {formatCurrency(li.product.purchasePrice, settings.currencySymbol)}
                                              </span>
                                            )}
                                          </div>
                                          {belowCost && (
                                            <div className="text-[10px] text-rose-400 font-medium">
                                              Bei iko chini ya bei ya kununulia
                                            </div>
                                          )}
                                        </td>
                                        <td className="py-2 px-2">
                                          <div className="flex items-center justify-center gap-1">
                                            <button
                                              type="button"
                                              onClick={() => handleStepLoanItemQty(li.product.id, -step)}
                                              className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                                            >
                                              <Minus className="w-3 h-3" />
                                            </button>
                                            <input
                                              type="number"
                                              step={dec ? 'any' : '1'}
                                              min={dec ? '0.01' : '1'}
                                              max={maxAvail}
                                              value={li.quantity}
                                              onChange={e =>
                                                handleUpdateLoanItemQty(li.product.id, e.target.value)
                                              }
                                              className="w-16 bg-slate-950 text-center font-mono tabular-nums text-xs text-white py-1 px-1.5 rounded border border-slate-700 focus:outline-none focus:border-emerald-500"
                                            />
                                            <button
                                              type="button"
                                              onClick={() => handleStepLoanItemQty(li.product.id, step)}
                                              className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                                            >
                                              <Plus className="w-3 h-3" />
                                            </button>
                                          </div>
                                        </td>
                                        <td className="py-2 px-2 text-right">
                                          <input
                                            type="text"
                                            value={li.unitPrice}
                                            onChange={e =>
                                              handleUpdateLoanItemPrice(li.product.id, e.target.value)
                                            }
                                            className="w-24 bg-slate-950 text-right font-mono tabular-nums text-xs text-white py-1 px-2 rounded border border-slate-700 focus:outline-none focus:border-emerald-500"
                                          />
                                        </td>
                                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-emerald-400 whitespace-nowrap">
                                          {formatCurrency(lineTotal, settings.currencySymbol)}
                                        </td>
                                        <td className="py-2 px-2 text-right">
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveLoanItem(li.product.id)}
                                            className="p-1 text-slate-500 hover:text-rose-400 transition"
                                            title="Ondoa bidhaa"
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
                            <div className="px-3 py-2.5 bg-slate-950/80 border-t border-slate-800 flex items-center justify-between text-xs">
                              <span className="text-slate-400 font-mono tabular-nums">
                                {loanItems.length} bidhaa · {loanTotalUnits} units zitatolewa kwenye stock
                              </span>
                              <span className="font-mono tabular-nums font-extrabold text-sm text-emerald-400">
                                Jumla: {formatCurrency(loanSubtotal, settings.currencySymbol)}
                              </span>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Jina la Mteja / Mtoa Huduma (Name) <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder={
                      formType === 'WE_DEMAND'
                        ? 'Mfano: Juma, Mama Amina, Musa...'
                        : 'Mfano: ABC Supplier, Twiga Cement...'
                    }
                    value={formName}
                    onChange={e => setFormName(e.target.value)}
                    className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                  />
                </div>

                {!isStockMode && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-slate-300">
                        Bidhaa / Maelezo ya Deni (Product/Description)
                      </label>
                      <span className="text-[10px] text-slate-500">Andika kwa mkono</span>
                    </div>
                    <input
                      type="text"
                      placeholder="Mfano: Daftari, Simenti mifuko 10, Sare ya shule..."
                      value={formProduct}
                      onChange={e => setFormProduct(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {!isStockMode && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Jumla ya Deni / Total Amount (TSh) <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="10,000"
                        value={formAmount}
                        onChange={e => setFormAmount(formatPriceInput(e.target.value))}
                        className="w-full bg-slate-950 text-xs font-mono tabular-nums font-bold text-emerald-400 px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Siku ya Kulipa (Due Date)
                    </label>
                    <input
                      type="date"
                      value={formDueDate}
                      onChange={e => setFormDueDate(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Namba ya Simu (Contact)
                    </label>
                    <input
                      type="text"
                      placeholder="Mfano: 0712345678"
                      value={formContact}
                      onChange={e => setFormContact(e.target.value)}
                      className="w-full bg-slate-950 text-xs font-mono tabular-nums text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Maelezo ya Ziada / Notes (Hiari)
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Maelezo mengine yoyote kuhusu deni hili..."
                    value={formNotes}
                    onChange={e => setFormNotes(e.target.value)}
                    className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 resize-none"
                  />
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setIsCreateModalOpen(false)}
                    className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  >
                    Ghairi (Cancel)
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingDebt}
                    className={`px-5 py-2 rounded-lg text-white text-xs font-semibold shadow-sm transition flex items-center gap-1.5 disabled:opacity-50 ${
                      formType === 'WE_DEMAND'
                        ? 'bg-emerald-600 hover:bg-emerald-500'
                        : 'bg-amber-600 hover:bg-amber-500'
                    }`}
                  >
                    {isSubmittingDebt && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      {editingDebt
                        ? 'Hifadhi Mabadiliko'
                        : isStockMode
                        ? 'Kopesha & Punguza Stock'
                        : 'Hifadhi Deni Hili'}
                    </span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* PAYMENT MODAL */}
      {payingDebt &&
        (() => {
          const totalDebt = payingDebt.amount;
          const currentPaid =
            payingDebt.paidAmount || (payingDebt.status === 'PAID' ? totalDebt : 0);
          const currentRemaining =
            payingDebt.remainingAmount !== undefined
              ? payingDebt.remainingAmount
              : Math.max(0, totalDebt - currentPaid);
          const typedPayAmt = parsePriceInput(paymentAmountInput) || 0;
          const calculatedRemainder = Math.max(0, currentRemaining - typedPayAmt);
          const isPayingFull = calculatedRemainder <= 0 && typedPayAmt >= currentRemaining;

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs overflow-y-auto">
              <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden my-auto max-h-[92vh] flex flex-col">
                <div
                  className={`p-4 border-b flex items-center justify-between shrink-0 ${
                    payingDebt.type === 'WE_DEMAND'
                      ? 'bg-emerald-950/60 border-emerald-800/60 text-emerald-300'
                      : 'bg-amber-950/60 border-amber-800/60 text-amber-300'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 rounded-lg bg-black/40">
                      <DollarSign className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-white">
                        {payingDebt.type === 'WE_DEMAND'
                          ? 'Pokea Malipo ya Deni (Kutoka kwa Mteja)'
                          : 'Lipa Deni la Mtoa Huduma (Wanatudai)'}
                      </h3>
                      <p className="text-[11px] text-slate-300 font-normal">
                        Unaweza kulipa kiasi chote au sehemu ya deni (Partial payment)
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setPayingDebt(null)}
                    className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <form onSubmit={handleConfirmPayment} className="p-5 space-y-4 text-xs overflow-y-auto">
                  <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-2">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400">Jina la Mhusika:</span>
                      <span className="font-bold text-white text-sm">
                        {payingDebt.debtorName}
                      </span>
                    </div>
                    {payingDebt.shopName && (
                      <div className="flex justify-between items-center">
                        <span className="text-slate-400">Duka la Stock:</span>
                        <span className="text-sky-300 font-medium">{payingDebt.shopName}</span>
                      </div>
                    )}
                    {payingDebt.productDescription && (
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-slate-400 shrink-0">Bidhaa/Maelezo:</span>
                        <span className="text-slate-300 text-right">{payingDebt.productDescription}</span>
                      </div>
                    )}

                    {payingDebt.isStockLoan && payingDebt.items && payingDebt.items.length > 0 && (
                      <div className="pt-2 border-t border-slate-800/80 space-y-1">
                        <div className="text-[10px] font-semibold text-slate-400">
                          Bidhaa Zilizokopeshwa ({payingDebt.items.length}):
                        </div>
                        <div className="max-h-24 overflow-y-auto space-y-1">
                          {payingDebt.items.map(it => (
                            <div
                              key={it.id}
                              className="flex items-center justify-between text-[11px] text-slate-300 font-mono tabular-nums"
                            >
                              <span className="font-sans truncate pr-2">
                                {it.quantity} {it.unit || 'pcs'} × {it.productName}
                              </span>
                              <span className="text-slate-200 shrink-0">
                                {formatCurrency(it.total, settings.currencySymbol)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800/80 text-center">
                      <div className="p-2 rounded bg-slate-900 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Jumla ya Deni</div>
                        <div className="font-mono tabular-nums font-bold text-white text-xs mt-0.5">
                          {formatCurrency(totalDebt, settings.currencySymbol)}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-slate-900 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Zilizolipwa</div>
                        <div className="font-mono tabular-nums font-bold text-emerald-400 text-xs mt-0.5">
                          {formatCurrency(currentPaid, settings.currencySymbol)}
                        </div>
                      </div>
                      <div className="p-2 rounded bg-slate-900 border border-emerald-500/30">
                        <div className="text-[10px] text-amber-400 font-semibold">
                          Baki ya Sasa
                        </div>
                        <div className="font-mono tabular-nums font-extrabold text-amber-300 text-sm mt-0.5">
                          {formatCurrency(currentRemaining, settings.currencySymbol)}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-bold text-slate-200">
                        Kiasi Kinacholipwa Sasa / Amount Paying (TSh) *
                      </label>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setPaymentAmountInput(formatPriceInput(currentRemaining.toString()))
                          }
                          className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-[10px] font-bold border border-emerald-500/40"
                        >
                          Lipa Yote ({formatCurrency(currentRemaining, settings.currencySymbol)})
                        </button>
                        {currentRemaining > 100 && (
                          <button
                            type="button"
                            onClick={() =>
                              setPaymentAmountInput(
                                formatPriceInput(Math.floor(currentRemaining / 2).toString())
                              )
                            }
                            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold"
                          >
                            50%
                          </button>
                        )}
                      </div>
                    </div>

                    <input
                      type="text"
                      required
                      placeholder="Weka kiasi..."
                      value={paymentAmountInput}
                      onChange={e =>
                        setPaymentAmountInput(formatPriceInput(e.target.value))
                      }
                      className="w-full bg-slate-950 text-base font-mono tabular-nums font-extrabold text-white px-3 py-2 rounded-xl border-2 border-emerald-500/50 focus:outline-none focus:border-emerald-400 shadow-inner"
                    />
                  </div>

                  <div
                    className={`p-3 rounded-xl border space-y-1.5 ${
                      isPayingFull
                        ? 'bg-emerald-950/40 border-emerald-600/40 text-emerald-300'
                        : 'bg-blue-950/40 border-blue-600/40 text-blue-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-[11px] block text-slate-400">
                          Salio Litakalobaki Baada ya Malipo:
                        </span>
                        <span className="font-mono tabular-nums text-base font-extrabold text-white">
                          {formatCurrency(calculatedRemainder, settings.currencySymbol)}
                        </span>
                      </div>

                      <span className="text-[11px] font-bold">
                        {isPayingFull ? '✓ Limelipwa Kamili' : '⏱ Bado Deni (Sehemu)'}
                      </span>
                    </div>

                    {isPayingFull && payingDebt.isStockLoan && !payingDebt.convertedSaleId && (
                      <div className="pt-1.5 border-t border-emerald-500/20 text-[11px] text-emerald-200 flex items-start gap-1.5">
                        <Receipt className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <span>
                          Malipo haya yatakamilisha deni na <strong>kuunda Mauzo moja kwa moja</strong> ya{' '}
                          <strong className="font-mono tabular-nums">
                            {formatCurrency(totalDebt, settings.currencySymbol)}
                          </strong>{' '}
                          kwenye tarehe <strong className="font-mono tabular-nums">{paymentDate}</strong> (bila kupunguza stock mara ya pili).
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Njia ya Malipo (Method)
                      </label>
                      <select
                        value={paymentMethod}
                        onChange={e => setPaymentMethod(e.target.value)}
                        className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                      >
                        <option value="CASH">Taslimu (Cash)</option>
                        <option value="MOBILE_MONEY">Simu (M-Pesa / Tigo / Airtel)</option>
                        <option value="BANK">Benki (Bank Transfer)</option>
                        <option value="OTHER">Nyingine (Other)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1">
                        Tarehe ya Malipo (Date)
                      </label>
                      <input
                        type="date"
                        max={DebtService.getTodayStr()}
                        value={paymentDate}
                        onChange={e => setPaymentDate(e.target.value)}
                        className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Maelezo ya Malipo (Hiari / Notes)
                    </label>
                    <input
                      type="text"
                      placeholder="Mfano: Malipo ya awamu ya kwanza taslimu dukani..."
                      value={paymentNote}
                      onChange={e => setPaymentNote(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  {payingDebt.payments && payingDebt.payments.length > 0 && (
                    <div className="pt-2 border-t border-slate-800">
                      <div className="text-[11px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1">
                        <History className="w-3.5 h-3.5 text-blue-400" />
                        <span>Historia ya Awamu Zilizolipwa Kabla:</span>
                      </div>
                      <div className="space-y-1 max-h-24 overflow-y-auto pr-1">
                        {payingDebt.payments.map((p, idx) => (
                          <div
                            key={p.id || idx}
                            className="flex justify-between items-center p-1.5 rounded bg-slate-950 border border-slate-800 text-[10px]"
                          >
                            <div>
                              <span className="font-mono tabular-nums text-slate-400">
                                {p.paymentDate}
                              </span>
                              <span className="text-slate-500 ml-1">({p.paymentMethod})</span>
                              {p.notes && (
                                <span className="text-slate-400 ml-1 italic">- {p.notes}</span>
                              )}
                            </div>
                            <span className="font-mono tabular-nums font-bold text-emerald-400">
                              +{formatCurrency(p.amount, settings.currencySymbol)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={() => setPayingDebt(null)}
                      className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                    >
                      Ghairi
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmittingPayment}
                      className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md transition flex items-center gap-2 disabled:opacity-50"
                    >
                      {isSubmittingPayment ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      <span>
                        {isPayingFull && payingDebt.isStockLoan
                          ? `Kamilisha & Unda Mauzo (${formatCurrency(typedPayAmt || 0, settings.currencySymbol)})`
                          : `Hifadhi Malipo (${formatCurrency(typedPayAmt || 0, settings.currencySymbol)})`}
                      </span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          );
        })()}

      {/* VIEW FULL DEBT & PAYMENT HISTORY MODAL */}
      {viewingHistoryDebt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs overflow-y-auto">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden my-auto max-h-[90vh] flex flex-col">
            <div className="p-4 bg-slate-950/60 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 text-blue-400 font-bold text-sm">
                <Eye className="w-5 h-5" />
                <span>Maelezo Kamili & Historia: {viewingHistoryDebt.debtorName}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handlePrintDebtDetail(viewingHistoryDebt)}
                  disabled={Boolean(pdfBusyMode)}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50"
                >
                  {pdfBusyMode === 'detail_print' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Printer className="w-3.5 h-3.5" />
                  )}
                  <span>Print PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadDebtDetail(viewingHistoryDebt)}
                  disabled={Boolean(pdfBusyMode)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50"
                  title="Download PDF"
                >
                  {pdfBusyMode === 'detail_download' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                  <span>PDF</span>
                </button>
                <button
                  onClick={() => setViewingHistoryDebt(null)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4 text-xs overflow-y-auto">
              {/* Full Debt Metadata Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 p-3 bg-slate-950/70 rounded-xl border border-slate-800">
                <div>
                  <div className="text-[10px] text-slate-500">Aina (Type)</div>
                  <div className="font-semibold text-white mt-0.5">
                    {viewingHistoryDebt.type === 'WE_DEMAND'
                      ? viewingHistoryDebt.isStockLoan
                        ? 'Tunadai (Stock Loan)'
                        : 'Tunadai (We Demand)'
                      : 'Wanatudai (They Demand)'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Hali (Status)</div>
                  <div className="font-semibold text-white mt-0.5">
                    {viewingHistoryDebt.status}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Simu / Contact</div>
                  <div className="font-mono tabular-nums text-slate-300 mt-0.5">
                    {viewingHistoryDebt.contact || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Tarehe ya Rekodi</div>
                  <div className="font-mono tabular-nums text-slate-300 mt-0.5">
                    {formatDate(viewingHistoryDebt.createdAt)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Tarehe ya Kulipa</div>
                  <div className="font-mono tabular-nums text-slate-300 mt-0.5">
                    {viewingHistoryDebt.dueDate ? formatDate(viewingHistoryDebt.dueDate) : 'Haina tarehe'}
                  </div>
                </div>
                {viewingHistoryDebt.shopName && (
                  <div>
                    <div className="text-[10px] text-slate-500">Duka / Msaidizi</div>
                    <div className="text-sky-300 font-medium mt-0.5">
                      {viewingHistoryDebt.shopName}
                      {viewingHistoryDebt.assistantName ? ` · ${viewingHistoryDebt.assistantName}` : ''}
                    </div>
                  </div>
                )}
                {viewingHistoryDebt.productDescription && (
                  <div className="col-span-2 sm:col-span-3 pt-1 border-t border-slate-800/70">
                    <div className="text-[10px] text-slate-500">Bidhaa / Maelezo</div>
                    <div className="text-slate-200 mt-0.5">{viewingHistoryDebt.productDescription}</div>
                  </div>
                )}
                {viewingHistoryDebt.notes && (
                  <div className="col-span-2 sm:col-span-3">
                    <div className="text-[10px] text-slate-500">Maelezo ya Ziada (Notes)</div>
                    <div className="text-slate-400 mt-0.5">{viewingHistoryDebt.notes}</div>
                  </div>
                )}
              </div>

              <div className="p-3 bg-slate-950 rounded-xl border border-slate-800 flex justify-between items-center">
                <div>
                  <div className="text-slate-400">Jumla ya Deni:</div>
                  <div className="text-sm font-bold font-mono tabular-nums text-white">
                    {formatCurrency(viewingHistoryDebt.amount, settings.currencySymbol)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Zilizolipwa:</div>
                  <div className="text-sm font-bold font-mono tabular-nums text-emerald-400">
                    {formatCurrency(
                      viewingHistoryDebt.paidAmount ||
                        (viewingHistoryDebt.status === 'PAID' ? viewingHistoryDebt.amount : 0),
                      settings.currencySymbol
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Baki Iliyobaki:</div>
                  <div className="text-sm font-bold font-mono tabular-nums text-amber-400">
                    {formatCurrency(
                      viewingHistoryDebt.remainingAmount !== undefined
                        ? viewingHistoryDebt.remainingAmount
                        : viewingHistoryDebt.status === 'PAID'
                        ? 0
                        : viewingHistoryDebt.amount,
                      settings.currencySymbol
                    )}
                  </div>
                </div>
              </div>

              {viewingHistoryDebt.convertedSaleId && (
                <div className="p-3 rounded-xl bg-emerald-950/30 border border-emerald-700/40 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-emerald-300">
                      Imegeuzwa kuwa Mauzo (#{viewingHistoryDebt.convertedReceiptNumber})
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                      Tarehe ya Mauzo: {viewingHistoryDebt.convertedSaleDate || viewingHistoryDebt.paidAt}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const target = viewingHistoryDebt;
                      setViewingHistoryDebt(null);
                      handleOpenConvertedSaleReceipt(target);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Receipt className="w-3.5 h-3.5" />
                    <span>Risiti</span>
                  </button>
                </div>
              )}

              {viewingHistoryDebt.isStockLoan &&
                viewingHistoryDebt.items &&
                viewingHistoryDebt.items.length > 0 && (
                  <div>
                    <h4 className="font-bold text-slate-300 mb-2">
                      Bidhaa Zilizokopeshwa ({viewingHistoryDebt.shopName || 'Duka'})
                    </h4>
                    <div className="border border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="p-2.5 font-semibold">Bidhaa</th>
                            <th className="p-2.5 font-semibold text-right">Kiasi</th>
                            <th className="p-2.5 font-semibold text-right">Bei</th>
                            <th className="p-2.5 font-semibold text-right">Jumla</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {viewingHistoryDebt.items.map((item, idx) => (
                            <tr key={item.id || idx}>
                              <td className="p-2.5 text-white font-medium">{item.productName}</td>
                              <td className="p-2.5 font-mono tabular-nums text-right text-slate-300">
                                {item.quantity} {item.unit || 'pcs'}
                              </td>
                              <td className="p-2.5 font-mono tabular-nums text-right text-slate-400">
                                {formatCurrency(item.unitPrice, settings.currencySymbol)}
                              </td>
                              <td className="p-2.5 font-mono tabular-nums text-right font-semibold text-emerald-400">
                                {formatCurrency(item.total, settings.currencySymbol)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

              <div>
                <h4 className="font-bold text-slate-300 mb-2">Orodha ya Awamu za Malipo</h4>
                {!viewingHistoryDebt.payments || viewingHistoryDebt.payments.length === 0 ? (
                  <div className="p-6 text-center text-slate-500 bg-slate-950 rounded-lg border border-slate-800">
                    Hakuna malipo yaliyorekodiwa bado.
                  </div>
                ) : (
                  <div className="border border-slate-800 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="p-2.5 font-semibold">Tarehe</th>
                          <th className="p-2.5 font-semibold">Kiasi</th>
                          <th className="p-2.5 font-semibold">Njia</th>
                          <th className="p-2.5 font-semibold">Baki Baada</th>
                          <th className="p-2.5 font-semibold">Mpokeaji</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {viewingHistoryDebt.payments.map((payment, idx) => (
                          <tr key={payment.id || idx} className="hover:bg-slate-850/40">
                            <td className="p-2.5 font-mono tabular-nums text-slate-300">
                              {payment.paymentDate}
                            </td>
                            <td className="p-2.5 font-mono tabular-nums font-bold text-emerald-400">
                              {formatCurrency(payment.amount, settings.currencySymbol)}
                            </td>
                            <td className="p-2.5 text-slate-400">{payment.paymentMethod}</td>
                            <td className="p-2.5 font-mono tabular-nums text-slate-300">
                              {payment.remainingAfter !== undefined
                                ? formatCurrency(
                                    payment.remainingAfter,
                                    settings.currencySymbol
                                  )
                                : '—'}
                            </td>
                            <td className="p-2.5 text-slate-400">
                              {payment.paidByName || 'Cashier'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  onClick={() => setViewingHistoryDebt(null)}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs transition"
                >
                  Funga
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* VOID DEBT CONFIRMATION MODAL (Unpaid debts — restores stock & deletes full debt) */}
      {voidingDebt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-5 space-y-3">
              <div className="flex items-center gap-3 text-amber-400">
                <RotateCcw className="w-6 h-6 shrink-0" />
                <h3 className="font-bold text-sm text-white">
                  Void Deni la &ldquo;{voidingDebt.debtorName}&rdquo;?
                </h3>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                Ku-Void deni hili la{' '}
                <strong className="font-mono tabular-nums text-white">
                  {formatCurrency(voidingDebt.amount, settings.currencySymbol)}
                </strong>{' '}
                kutafuta rekodi yote ya deni na kurudisha kila kitu kama kilivyokuwa awali.
              </p>

              {voidingDebt.isStockLoan &&
              voidingDebt.stockDeducted &&
              !voidingDebt.convertedSaleId ? (
                <div className="p-3 rounded-lg bg-sky-950/30 border border-sky-700/40 text-[11px] text-sky-200">
                  Bidhaa zote zilizokopeshwa ({voidingDebt.items?.length || 0}){' '}
                  <strong>zitarudishwa kwenye stock</strong> ya{' '}
                  {voidingDebt.shopName || 'duka'} na deni lote litafutwa.
                </div>
              ) : (
                <p className="text-[11px] text-amber-300/90 font-medium">
                  Rekodi ya deni na malipo yake ya awali yatafutwa kikamilifu.
                </p>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isVoidingDebt}
                  onClick={() => setVoidingDebt(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  Ghairi
                </button>
                <button
                  type="button"
                  disabled={isVoidingDebt}
                  onClick={handleConfirmVoid}
                  className="px-5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shadow-sm transition flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isVoidingDebt && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Void & Return Stock</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DELETE PAID DEBT CONFIRMATION MODAL (Fully paid debts ONLY — deletes permanently, NO stock return) */}
      {deletingDebt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="p-5 space-y-3">
              <div className="flex items-center gap-3 text-rose-400">
                <AlertTriangle className="w-6 h-6 shrink-0" />
                <h3 className="font-bold text-sm text-white">
                  Futa Deni Lililolipwa: &ldquo;{deletingDebt.debtorName}&rdquo;?
                </h3>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                Deni hili la{' '}
                <strong className="font-mono tabular-nums text-white">
                  {formatCurrency(deletingDebt.amount, settings.currencySymbol)}
                </strong>{' '}
                tayari limelipwa kikamilifu. Kufuta hapa kutafuta rekodi ya deni tu{' '}
                <strong className="text-rose-300">bila kurudisha stock</strong>.
              </p>

              {deletingDebt.convertedSaleId && (
                <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-700/40 text-[11px] text-amber-200">
                  Risiti ya mauzo (#{deletingDebt.convertedReceiptNumber}) iliyotengenezwa haitafutwa wala stock haitarudi.
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isDeletingDebt}
                  onClick={() => setDeletingDebt(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  Ghairi
                </button>
                <button
                  type="button"
                  disabled={isDeletingDebt}
                  onClick={handleConfirmDelete}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm transition flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isDeletingDebt && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Futa Deni (No Return)</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
