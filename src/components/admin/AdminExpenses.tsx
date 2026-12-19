import React, { useState, useMemo, useEffect } from 'react';
import {
  CreditCard,
  Plus,
  Calendar,
  DollarSign,
  Search,
  PieChart,
  X,
  AlertCircle,
  TrendingDown,
  Edit2,
  Trash2,
  Tag,
  FolderPlus,
  Save,
  AlertTriangle,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { ExpenseService } from '../../services/expenseService';
import { ExpenseCategory, PaymentMethod, Expense } from '../../types';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { formatPriceInput, parsePriceInput } from '../../utils/priceInput';
import { generateUUID } from '../../utils/crypto';
import {
  canAccessShopAsAdmin,
  getAdminManagedShops,
  getEffectiveSellerPermissions,
  hasAdminAccess,
  isPlatformAdmin,
  isShopAdmin,
} from '../../utils/permissions';
import {
  CUSTOM_EXPENSE_CATEGORIES_MIGRATED_KEY,
  readLocalCustomExpenseCategories,
  sanitizeCustomExpenseCategories,
  writeLocalCustomExpenseCategories,
} from '../../utils/expenseCategories';
import { CustomExpenseCategory } from '../../types';

type PeriodFilter = 'today' | 'week' | 'month' | 'year' | 'custom' | 'all';

type CustomCategory = CustomExpenseCategory;

export const AdminExpenses: React.FC = () => {
  const {
    currentUser,
    dbState,
    addToast,
    selectedShopId,
    expensesSubTab,
    setExpensesSubTab,
    expensesNavTick,
    updateSettings,
    refreshSettingsFromCloud,
  } = useApp();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [deletingExpense, setDeletingExpense] = useState<Expense | null>(null);
  const [editingCategory, setEditingCategory] = useState<CustomCategory | null>(null);
  const [deletingCategory, setDeletingCategory] = useState<CustomCategory | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  // Period filter state — ✅ DEFAULT: TODAY
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>('today');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');

  // Custom Categories State (mirrored locally so instant refresh never flashes empty,
  // and synced to cloud settings so categories survive reloads, logouts, and devices)
  const [localFallbackCategories, setLocalFallbackCategories] = useState<CustomCategory[]>(() =>
    readLocalCustomExpenseCategories()
  );
  const [isSavingCategory, setIsSavingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [categoryError, setCategoryError] = useState('');

  // Form State
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('');
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [expenseShopId, setExpenseShopId] = useState<string>('GENERAL');
  const [formError, setFormError] = useState('');

  // Prefer cloud-synced categories once available; fall back to local cache before load
  const cloudExpenseCategories = dbState.settings.customExpenseCategories;
  const customCategories = useMemo<CustomCategory[]>(() => {
    if (Array.isArray(cloudExpenseCategories)) {
      return sanitizeCustomExpenseCategories(cloudExpenseCategories);
    }
    return localFallbackCategories;
  }, [cloudExpenseCategories, localFallbackCategories]);

  // All categories = user-created custom categories only
  const allCategories = useMemo(() => customCategories, [customCategories]);

  const platformAdmin = currentUser ? isPlatformAdmin(currentUser) : false;
  const shopAdmin = currentUser ? isShopAdmin(currentUser) : false;
  const effectivePerms = currentUser ? getEffectiveSellerPermissions(currentUser) : {};
  const canAccessExpenses = Boolean(
    currentUser &&
      (hasAdminAccess(currentUser) ||
        effectivePerms.canViewExpenses ||
        effectivePerms.canRecordExpenses)
  );
  const canRecordExpense = Boolean(
    currentUser && (hasAdminAccess(currentUser) || effectivePerms.canRecordExpenses)
  );
  const canManageExpenseAdmin = Boolean(currentUser && hasAdminAccess(currentUser));
  const accessibleShops = platformAdmin
    ? dbState.shops || []
    : shopAdmin && currentUser
      ? getAdminManagedShops(currentUser, dbState.shops || [])
      : currentUser
        ? (dbState.shops || []).filter(s => (currentUser.assignedShopIds || []).includes(s.id))
        : [];

  const getDefaultExpenseShopId = (): string => {
    if (
      selectedShopId &&
      selectedShopId !== 'ALL' &&
      (platformAdmin || accessibleShops.some(s => s.id === selectedShopId))
    ) {
      return selectedShopId;
    }
    if (platformAdmin) return 'GENERAL';
    return accessibleShops[0]?.id || '';
  };

  const settings = dbState.settings;

  // Load latest cloud settings on mount so categories stay fresh across refreshes/devices
  useEffect(() => {
    void refreshSettingsFromCloud();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep localStorage mirror in sync whenever cloud categories arrive/change
  useEffect(() => {
    if (Array.isArray(cloudExpenseCategories)) {
      const clean = sanitizeCustomExpenseCategories(cloudExpenseCategories);
      writeLocalCustomExpenseCategories(clean);
      setLocalFallbackCategories(clean);
    }
  }, [cloudExpenseCategories]);

  // One-time migration: push any pre-existing localStorage categories to cloud settings
  useEffect(() => {
    if (!canManageExpenseAdmin || !Array.isArray(cloudExpenseCategories)) return;
    if (cloudExpenseCategories.length > 0) {
      try {
        window.localStorage.setItem(CUSTOM_EXPENSE_CATEGORIES_MIGRATED_KEY, '1');
      } catch {
        // ignore
      }
      return;
    }
    try {
      if (window.localStorage.getItem(CUSTOM_EXPENSE_CATEGORIES_MIGRATED_KEY) === '1') return;
    } catch {
      return;
    }
    const legacyCats = readLocalCustomExpenseCategories();
    if (legacyCats.length === 0) {
      try {
        window.localStorage.setItem(CUSTOM_EXPENSE_CATEGORIES_MIGRATED_KEY, '1');
      } catch {
        // ignore
      }
      return;
    }
    try {
      window.localStorage.setItem(CUSTOM_EXPENSE_CATEGORIES_MIGRATED_KEY, '1');
    } catch {
      // ignore
    }
    void updateSettings({ customExpenseCategories: legacyCats });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManageExpenseAdmin, cloudExpenseCategories]);

  // Save custom categories to both local mirror and Cloudflare D1 settings
  const saveCustomCategories = async (
    nextCats: CustomCategory[]
  ): Promise<{ success: boolean; error?: string }> => {
    const clean = sanitizeCustomExpenseCategories(nextCats);
    const previous = customCategories;

    // Optimistic local mirror so refresh doesn't drop anything
    setLocalFallbackCategories(clean);
    writeLocalCustomExpenseCategories(clean);

    try {
      window.localStorage.setItem(CUSTOM_EXPENSE_CATEGORIES_MIGRATED_KEY, '1');
    } catch {
      // ignore
    }

    setIsSavingCategory(true);
    const res = await updateSettings({ customExpenseCategories: clean });
    setIsSavingCategory(false);

    if (!res.success) {
      // Revert local mirror if cloud commit failed
      setLocalFallbackCategories(previous);
      writeLocalCustomExpenseCategories(previous);
      return { success: false, error: res.error || 'Failed to save category to cloud.' };
    }

    return { success: true };
  };

  // Compute date range
  const dateRange = useMemo(() => {
    const now = new Date();

    switch (periodFilter) {
      case 'today': {
        const d = now.toISOString().slice(0, 10);
        return { from: d, to: d };
      }
      case 'week': {
        const past = new Date(now.getTime() - 7 * 86400000);
        return {
          from: past.toISOString().slice(0, 10),
          to: now.toISOString().slice(0, 10),
        };
      }
      case 'month': {
        const past = new Date(now.getFullYear(), now.getMonth(), 1);
        return {
          from: past.toISOString().slice(0, 10),
          to: now.toISOString().slice(0, 10),
        };
      }
      case 'year': {
        const past = new Date(now.getFullYear(), 0, 1);
        return {
          from: past.toISOString().slice(0, 10),
          to: now.toISOString().slice(0, 10),
        };
      }
      case 'custom': {
        return { from: customStartDate || undefined, to: customEndDate || undefined };
      }
      case 'all':
      default:
        return { from: undefined, to: undefined };
    }
  }, [periodFilter, customStartDate, customEndDate]);

  // Get expenses
  const expenses = useMemo(() => {
    if (!currentUser || !canAccessExpenses) return [];
    return ExpenseService.getExpenses(
      {
        shopId: selectedShopId,
        category: categoryFilter === 'ALL' ? undefined : categoryFilter,
        search: searchQuery,
        startDate: dateRange.from,
        endDate: dateRange.to,
      },
      currentUser
    );
  }, [selectedShopId, categoryFilter, searchQuery, dateRange, currentUser, canAccessExpenses, dbState.expenses]);

  const totalSpent = expenses.reduce((sum, e) => sum + e.amount, 0);

  // Compute top spend category
  const topCategory = useMemo(() => {
    const categoryTotals: Record<string, number> = {};
    expenses.forEach(e => {
      categoryTotals[e.category] = (categoryTotals[e.category] || 0) + e.amount;
    });

    let topCat = '';
    let topAmount = 0;
    Object.entries(categoryTotals).forEach(([cat, amt]) => {
      if (amt > topAmount) {
        topAmount = amt;
        topCat = cat;
      }
    });

    if (topCat) {
      const found = allCategories.find(c => c.id === topCat);
      return found ? found.label : topCat;
    }
    return 'No data';
  }, [expenses, allCategories]);

  // Get category label by ID
  const getCategoryLabel = (catId: string): string => {
    const found = allCategories.find(c => c.id === catId);
    return found ? found.label : catId;
  };

  const openAddModal = () => {
    setEditingExpense(null);
    setTitle('');
    setCategory(customCategories[0]?.id || '');
    setAmount('');
    setPaymentMethod('CASH');
    setReference('');
    setNotes('');
    setExpenseShopId(getDefaultExpenseShopId());
    setFormError('');
    setIsModalOpen(true);
  };

  useEffect(() => {
    if (expensesNavTick === 0) return;
    if (expensesSubTab === 'add' && canRecordExpense) {
      openAddModal();
    } else if (expensesSubTab === 'list') {
      setIsModalOpen(false);
      setEditingExpense(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expensesNavTick, expensesSubTab]);

  if (!currentUser || !canAccessExpenses) return null;

  const openEditModal = (expense: Expense) => {
    setEditingExpense(expense);
    setTitle(expense.title || expense.description);
    setCategory(expense.category);
    setAmount(expense.amount.toString());
    setPaymentMethod(expense.paymentMethod);
    setReference(expense.reference || '');
    setNotes(expense.notes || '');
    setExpenseShopId(expense.shopId || (platformAdmin ? 'GENERAL' : accessibleShops[0]?.id || ''));
    setFormError('');
    setIsModalOpen(true);
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    if (!title.trim()) {
      setFormError('Expense description title is required.');
      return;
    }

    if (!platformAdmin && (!expenseShopId || expenseShopId === 'GENERAL')) {
      setFormError('Please select your shop for this expense.');
      return;
    }

    if (!category.trim()) {
      setFormError('Please create and select an expense category first.');
      return;
    }

    const amt = parsePriceInput(amount);
    if (isNaN(amt) || amt <= 0) {
      setFormError('Please enter a valid expense amount.');
      return;
    }

    const isCompany = expenseShopId === 'GENERAL' || !expenseShopId;
    const targetShopId = isCompany ? null : expenseShopId;

    if (editingExpense) {
      const res = await ExpenseService.updateExpense(
        editingExpense.id,
        {
          title: title.trim(),
          category,
          amount: amt,
          paymentMethod,
          reference: reference.trim() || undefined,
          notes: notes.trim() || undefined,
          shopId: targetShopId,
          isCompanyExpense: isCompany,
        },
        currentUser
      );

      if (res.success) {
        addToast({
          type: 'success',
          title: 'Expense Updated',
          description: `Expense updated successfully.`,
        });
        setIsModalOpen(false);
        setEditingExpense(null);
      } else {
        setFormError(res.error || 'Failed to update expense.');
      }
    } else {
      const res = await ExpenseService.createExpense(
        {
          shopId: targetShopId,
          isCompanyExpense: isCompany,
          title: title.trim(),
          category,
          amount: amt,
          paymentMethod,
          reference: reference.trim() || undefined,
          notes: notes.trim() || undefined,
        },
        currentUser
      );

      if (res.success) {
        addToast({
          type: 'success',
          title: 'Expense Recorded',
          description: `Expense of ${formatCurrency(
            amt,
            settings.currencySymbol
          )} logged under ${getCategoryLabel(category)}.`,
        });
        setIsModalOpen(false);
        setExpensesSubTab('list');
      } else {
        setFormError(res.error || 'Failed to record expense.');
      }
    }
  };

  const handleDeleteExpense = async () => {
    if (!deletingExpense || !currentUser) return;

    const res = await ExpenseService.deleteExpense(deletingExpense.id, currentUser);

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Expense Deleted',
        description: `Expense "${deletingExpense.title}" has been deleted.`,
      });
    } else {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: res.error || 'Could not delete expense.',
      });
    }
    setDeletingExpense(null);
  };

  // Category management functions
  const handleCreateCategory = async () => {
    if (isSavingCategory) return;
    setCategoryError('');

    if (!newCategoryName.trim()) {
      setCategoryError('Category name is required.');
      return;
    }

    const cleanName = newCategoryName.trim();
    const categoryId = `CUSTOM_${cleanName.toUpperCase().replace(/\s+/g, '_')}`;

    const exists = allCategories.some(
      c =>
        c.id.toLowerCase() === categoryId.toLowerCase() ||
        c.label.toLowerCase() === cleanName.toLowerCase()
    );

    if (exists) {
      setCategoryError('A category with this name already exists.');
      return;
    }

    const newCat: CustomCategory = {
      id: categoryId,
      label: cleanName,
      isCustom: true,
    };

    const res = await saveCustomCategories([...customCategories, newCat]);
    if (!res.success) {
      setCategoryError(res.error || 'Could not save category. Please check your connection.');
      addToast({
        type: 'error',
        title: 'Save Failed',
        description: res.error || 'Could not save category to cloud.',
      });
      return;
    }

    if (!category) {
      setCategory(newCat.id);
    }
    setNewCategoryName('');
    addToast({
      type: 'success',
      title: 'Category Created',
      description: `Category "${cleanName}" saved.`,
    });
  };

  const handleEditCategory = (cat: CustomCategory) => {
    setEditingCategory(cat);
    setNewCategoryName(cat.label);
    setCategoryError('');
    setIsCategoryModalOpen(true);
  };

  const handleSaveEditedCategory = async () => {
    if (!editingCategory || isSavingCategory) return;
    setCategoryError('');

    if (!newCategoryName.trim()) {
      setCategoryError('Category name is required.');
      return;
    }

    const cleanName = newCategoryName.trim();
    const updatedCats = customCategories.map(c =>
      c.id === editingCategory.id ? { ...c, label: cleanName } : c
    );

    const res = await saveCustomCategories(updatedCats);
    if (!res.success) {
      setCategoryError(res.error || 'Could not update category.');
      addToast({
        type: 'error',
        title: 'Update Failed',
        description: res.error || 'Could not update category in cloud.',
      });
      return;
    }

    setEditingCategory(null);
    setNewCategoryName('');
    setCategoryError('');
    addToast({
      type: 'success',
      title: 'Category Updated',
      description: `Category renamed to "${cleanName}".`,
    });
  };

  const handleDeleteCategory = async () => {
    if (!deletingCategory || isSavingCategory) return;

    const target = deletingCategory;
    const updatedCats = customCategories.filter(c => c.id !== target.id);
    const res = await saveCustomCategories(updatedCats);

    if (!res.success) {
      addToast({
        type: 'error',
        title: 'Delete Failed',
        description: res.error || 'Could not delete category from cloud.',
      });
      setDeletingCategory(null);
      return;
    }

    if (categoryFilter === target.id) {
      setCategoryFilter('ALL');
    }
    if (category === target.id) {
      setCategory(updatedCats[0]?.id || '');
    }

    addToast({
      type: 'success',
      title: 'Category Deleted',
      description: `Category "${target.label}" removed.`,
    });
    setDeletingCategory(null);
  };

  const handleOpenCategoryModal = () => {
    setEditingCategory(null);
    setNewCategoryName('');
    setCategoryError('');
    setIsCategoryModalOpen(true);
  };

  const getPeriodLabel = () => {
    switch (periodFilter) {
      case 'today':
        return 'Today';
      case 'week':
        return 'Last 7 Days';
      case 'month':
        return 'This Month';
      case 'year':
        return 'This Year';
      case 'custom':
        return 'Custom Range';
      case 'all':
        return 'All Time';
      default:
        return 'Today';
    }
  };

  return (
    <div id="admin-expenses-view" className="flex-1 p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Operating Expenses</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Log overhead operating costs, utility bills, salaries, and maintenance for P&L tracking
          </p>
        </div>

        <div className="flex items-center gap-2">
          {canManageExpenseAdmin && (
            <button
              onClick={handleOpenCategoryModal}
              className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs border border-slate-700 transition"
            >
              <FolderPlus className="w-4 h-4" />
              <span>Manage Categories</span>
            </button>
          )}

          {canRecordExpense && (
            <button
              id="record-expense-btn"
              onClick={openAddModal}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs shadow-lg transition"
            >
              <Plus className="w-4 h-4" />
              <span>Record Expense</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">
              Total Spend ({getPeriodLabel()})
            </span>
            <TrendingDown className="w-4 h-4 text-rose-400" />
          </div>
          <div className="text-2xl font-bold text-rose-300 font-mono">
            {formatCurrency(totalSpent, settings.currencySymbol)}
          </div>
          <p className="text-[11px] text-slate-400 mt-1">
            {expenses.length} expense transactions
          </p>
        </div>

        <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">
              Top Spend Category
            </span>
            <PieChart className="w-4 h-4 text-blue-400" />
          </div>
          <div className="text-lg font-bold text-white truncate">{topCategory}</div>
          <p className="text-[11px] text-slate-400 mt-1">For selected period</p>
        </div>

        <div className="p-4 bg-slate-900 border border-slate-800 rounded-xl">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wider">Categories</span>
            <Tag className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-lg font-bold text-amber-300">{customCategories.length}</div>
          <p className="text-[11px] text-slate-400 mt-1">
            {customCategories.length === 1 ? 'Your created category' : 'Your created categories'}
          </p>
        </div>
      </div>

      {/* Period Filter Tabs */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 mb-5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
            {[
              { id: 'today', label: 'Today' },
              { id: 'week', label: 'This Week' },
              { id: 'month', label: 'This Month' },
              { id: 'year', label: 'This Year' },
              { id: 'all', label: 'All Time' },
              { id: 'custom', label: 'Custom' },
            ].map(p => (
              <button
                key={p.id}
                onClick={() => setPeriodFilter(p.id as PeriodFilter)}
                className={`px-3 py-1.5 rounded-lg transition font-semibold ${
                  periodFilter === p.id
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {periodFilter === 'custom' && (
          <div className="flex items-center gap-3 pt-2 border-t border-slate-800/80">
            <Calendar className="w-4 h-4 text-slate-400" />
            <span className="text-slate-400">From:</span>
            <input
              type="date"
              value={customStartDate}
              onChange={e => setCustomStartDate(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white"
            />
            <span className="text-slate-500">to</span>
            <input
              type="date"
              value={customEndDate}
              onChange={e => setCustomEndDate(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white"
            />
            {(customStartDate || customEndDate) && (
              <button
                onClick={() => {
                  setCustomStartDate('');
                  setCustomEndDate('');
                }}
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
              >
                Clear
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-800/80">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search expenses, reference #, notes..."
              className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={e => setCategoryFilter(e.target.value)}
            className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">All Categories ({customCategories.length})</option>
            {customCategories.map(c => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>

          {(periodFilter !== 'today' || searchQuery || categoryFilter !== 'ALL') && (
            <button
              onClick={() => {
                setPeriodFilter('today');
                setSearchQuery('');
                setCategoryFilter('ALL');
                setCustomStartDate('');
                setCustomEndDate('');
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* Expenses Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <th className="py-3 px-4 font-semibold">Date</th>
                <th className="py-3 px-4 font-semibold">Expense Title</th>
                <th className="py-3 px-4 font-semibold">Shop / Unit</th>
                <th className="py-3 px-4 font-semibold">Category</th>
                <th className="py-3 px-4 font-semibold">Payment Method</th>
                <th className="py-3 px-4 font-semibold">Reference</th>
                <th className="py-3 px-4 font-semibold">Recorded By</th>
                <th className="py-3 px-4 text-right font-semibold">Amount</th>
                {canManageExpenseAdmin && (
                  <th className="py-3 px-4 text-right font-semibold">Actions</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {expenses.length === 0 ? (
                <tr>
                  <td
                    colSpan={canManageExpenseAdmin ? 9 : 8}
                    className="py-10 text-center text-slate-500"
                  >
                    <CreditCard className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    <p>No expense records match your filter.</p>
                  </td>
                </tr>
              ) : (
                expenses.map(expense => {
                  const canManageRow =
                    platformAdmin ||
                    (shopAdmin &&
                      Boolean(expense.shopId && canAccessShopAsAdmin(currentUser, expense.shopId)));

                  return (
                    <tr key={expense.id} className="hover:bg-slate-850/60 transition">
                      <td className="py-3.5 px-4 text-slate-400 font-mono">
                        {formatDateTime(expense.createdAt)}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-white">
                        {expense.title || expense.description}
                      </td>
                      <td className="py-3.5 px-4 text-slate-300">
                        <span className="px-2 py-0.5 rounded-md bg-slate-800/80 text-slate-300 text-[10px] font-medium border border-slate-700/60">
                          {expense.shopName || 'General Company'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-300">
                        <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] font-medium border border-slate-700/60">
                          {getCategoryLabel(expense.category)}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] uppercase font-medium">
                          {expense.paymentMethod}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-400">
                        {expense.reference || '—'}
                      </td>
                      <td className="py-3.5 px-4 text-slate-400">{expense.createdByName}</td>
                      <td className="py-3.5 px-4 text-right font-mono font-bold text-rose-400 text-sm">
                        {formatCurrency(expense.amount, settings.currencySymbol)}
                      </td>
                      {canManageExpenseAdmin && (
                        <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                          {canManageRow && (
                            <>
                              <button
                                onClick={() => openEditModal(expense)}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-blue-600 text-slate-300 hover:text-white transition"
                                title="Edit expense"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => setDeletingExpense(expense)}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white transition"
                                title="Delete expense"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal: Record/Edit Expense */}
      {isModalOpen && canRecordExpense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-blue-400" />
                <h3 className="text-base font-bold text-white">
                  {editingExpense ? 'Edit Expense' : 'Record Operating Expense'}
                </h3>
              </div>
              <button
                onClick={() => {
                  setIsModalOpen(false);
                  setEditingExpense(null);
                  setExpensesSubTab('list');
                }}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="mb-4 p-3 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
                {formError}
              </div>
            )}

            <form onSubmit={handleSaveExpense} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  Shop / Business Unit {!platformAdmin ? '*' : ''}
                </label>
                <select
                  value={expenseShopId}
                  onChange={e => setExpenseShopId(e.target.value)}
                  required={!platformAdmin}
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  {platformAdmin && (
                    <option value="GENERAL">General Company (All Business)</option>
                  )}
                  {accessibleShops.map(sh => (
                    <option key={sh.id} value={sh.id}>
                      {sh.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  Expense Description *
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  placeholder="e.g. Electricity Bill - July 2026"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-slate-300 font-medium">Category *</label>
                    {canManageExpenseAdmin && customCategories.length === 0 && (
                      <button
                        type="button"
                        onClick={handleOpenCategoryModal}
                        className="text-[10px] font-semibold text-amber-400 hover:text-amber-300"
                      >
                        + Create Category
                      </button>
                    )}
                  </div>
                  <select
                    required
                    value={category}
                    onChange={e => setCategory(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    {customCategories.length === 0 && !category && (
                      <option value="">No categories yet — create one</option>
                    )}
                    {editingExpense &&
                      category &&
                      !customCategories.some(c => c.id === category) && (
                        <option value={category}>{getCategoryLabel(category)}</option>
                      )}
                    {customCategories.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Amount Spent *</label>
                  <input
                    type="text"
                    required
                    value={amount}
                    onChange={e => setAmount(formatPriceInput(e.target.value))}
                    placeholder="0"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Payment Method</label>
                  <select
                    value={paymentMethod}
                    onChange={e => setPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="CASH">Cash</option>
                    <option value="BANK">Bank Transfer / Check</option>
                    <option value="CARD">Debit / Credit Card</option>
                    <option value="MOBILE_MONEY">Mobile Money</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Receipt / Invoice #</label>
                  <input
                    type="text"
                    value={reference}
                    onChange={e => setReference(e.target.value)}
                    placeholder="e.g. UTL-9912"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Additional context or account reference..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2.5 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div className="pt-3 border-t border-slate-800 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false);
                    setEditingExpense(null);
                    setExpensesSubTab('list');
                  }}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow transition flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  {editingExpense ? 'Save Changes' : 'Save Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Manage Categories */}
      {isCategoryModalOpen && canManageExpenseAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl animate-in fade-in zoom-in-95 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2">
                <Tag className="w-5 h-5 text-amber-400" />
                <h3 className="text-base font-bold text-white">Manage Expense Categories</h3>
              </div>
              <button
                onClick={() => {
                  setIsCategoryModalOpen(false);
                  setEditingCategory(null);
                  setNewCategoryName('');
                  setCategoryError('');
                }}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mb-4 p-3 rounded-lg bg-slate-950 border border-slate-800">
              <label className="block text-slate-300 font-medium mb-1.5 text-xs">
                {editingCategory ? 'Edit Category Name' : 'Create New Category'}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={e => setNewCategoryName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void (editingCategory ? handleSaveEditedCategory() : handleCreateCategory());
                    }
                  }}
                  placeholder="e.g. Water Bills, Repairs..."
                  disabled={isSavingCategory}
                  className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500 disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={isSavingCategory}
                  onClick={() => void (editingCategory ? handleSaveEditedCategory() : handleCreateCategory())}
                  className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs transition flex items-center gap-1 disabled:opacity-50"
                >
                  {editingCategory ? (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      {isSavingCategory ? 'Saving...' : 'Save'}
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5" />
                      {isSavingCategory ? 'Saving...' : 'Add'}
                    </>
                  )}
                </button>
                {editingCategory && (
                  <button
                    onClick={() => {
                      setEditingCategory(null);
                      setNewCategoryName('');
                      setCategoryError('');
                    }}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs"
                  >
                    Cancel
                  </button>
                )}
              </div>
              {categoryError && (
                <p className="text-rose-400 text-[11px] mt-1.5">{categoryError}</p>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                Custom Categories ({customCategories.length})
              </div>
              {customCategories.length === 0 ? (
                <div className="p-4 text-center text-slate-500 text-xs border border-dashed border-slate-800 rounded-lg">
                  No custom categories yet. Create one above.
                </div>
              ) : (
                customCategories.map(cat => (
                  <div
                    key={cat.id}
                    className="flex items-center justify-between p-2.5 rounded-lg bg-slate-950 border border-slate-800"
                  >
                    <div className="flex items-center gap-2">
                      <Tag className="w-3.5 h-3.5 text-amber-400" />
                      <span className="text-xs text-white font-medium">{cat.label}</span>
                      <span className="text-[10px] text-slate-500 font-mono">{cat.id}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => handleEditCategory(cat)}
                        className="p-1.5 rounded hover:bg-blue-600 text-slate-400 hover:text-white transition"
                        title="Edit category"
                      >
                        <Edit2 className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => setDeletingCategory(cat)}
                        className="p-1.5 rounded hover:bg-rose-600 text-slate-400 hover:text-white transition"
                        title="Delete category"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Expense Confirmation */}
      {deletingExpense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl">
            <div className="flex items-center gap-2 mb-3 text-rose-400">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-base font-bold text-white">Delete Expense?</h3>
            </div>
            <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-200 text-xs mb-4">
              <strong>Warning:</strong> This action cannot be undone.
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Delete expense <strong className="text-white">"{deletingExpense.title}"</strong> of{' '}
              <strong className="text-white">
                {formatCurrency(deletingExpense.amount, settings.currencySymbol)}
              </strong>
              ?
            </p>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                onClick={() => setDeletingExpense(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteExpense}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
              >
                Delete Expense
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Category Confirmation */}
      {deletingCategory && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl">
            <div className="flex items-center gap-2 mb-3 text-rose-400">
              <AlertTriangle className="w-5 h-5" />
              <h3 className="text-base font-bold text-white">Delete Category?</h3>
            </div>
            <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-200 text-xs mb-4">
              <strong>Warning:</strong> This only removes the category option. Existing expenses will
              keep their category label.
            </div>
            <p className="text-xs text-slate-400 mb-4">
              Delete category <strong className="text-white">"{deletingCategory.label}"</strong>?
            </p>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                disabled={isSavingCategory}
                onClick={() => setDeletingCategory(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingCategory}
                onClick={() => void handleDeleteCategory()}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold disabled:opacity-50"
              >
                {isSavingCategory ? 'Deleting...' : 'Delete Category'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
