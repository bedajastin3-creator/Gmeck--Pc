import React, { useState, useRef, useEffect } from 'react';
import {
  Sliders,
  Store,
  Receipt,
  ShieldCheck,
  KeyRound,
  User as UserIcon,
  FileSpreadsheet,
  History,
  Check,
  AlertCircle,
  Camera,
  Upload,
  X,
  UserCheck,
  Eye,
  EyeOff,
  Trophy,
  Gift,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { AuthService } from '../../services/authService';
import { StorageService } from '../../db/storage';
import { CloudflareApi } from '../../services/cloudflareApi';
import { SyncService } from '../../services/syncService';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { isCustomerDetailsEnabledForShop } from '../../utils/permissions';
import { useBrowserHideDashboard } from '../../utils/dashboardVisibility';
import { getAssistantTargets } from '../../utils/assistantChallenge';

export const AdminSettings: React.FC = () => {
  const {
    currentUser,
    dbState,
    addToast,
    updateSettings,
    refreshSettingsFromCloud,
    refreshUser,
  } = useApp();

  useEffect(() => {
    void refreshSettingsFromCloud();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Settings Form
  const [businessName, setBusinessName] = useState(dbState.settings.businessName);
  const [tagline, setTagline] = useState(dbState.settings.tagline);
  const [address, setAddress] = useState(dbState.settings.address);
  const [phone, setPhone] = useState(dbState.settings.phone);
  const [email, setEmail] = useState(dbState.settings.email);
  const [currencySymbol, setCurrencySymbol] = useState(dbState.settings.currencySymbol);
  const [currencyCode, setCurrencyCode] = useState(dbState.settings.currencyCode);
  const [enableTax, setEnableTax] = useState(dbState.settings.enableTax);
  const [taxRatePercent, setTaxRatePercent] = useState(dbState.settings.taxRatePercent.toString());
  const [receiptHeaderNote, setReceiptHeaderNote] = useState(dbState.settings.receiptHeaderNote);
  const [receiptFooterNote, setReceiptFooterNote] = useState(dbState.settings.receiptFooterNote);
  const enableSalesAssistant = Boolean(dbState.settings.enableSalesAssistant);
  const enableCustomerDetails = Boolean(dbState.settings.enableCustomerDetails);
  const [isTogglingAssistant, setIsTogglingAssistant] = useState(false);
  const [isTogglingCustomer, setIsTogglingCustomer] = useState(false);
  const [isDashboardHidden, setIsDashboardHidden] = useBrowserHideDashboard();
  const showDashboardData = !isDashboardHidden;

  const savedTargets = getAssistantTargets(dbState.settings);
  const [faidaTargetInput, setFaidaTargetInput] = useState(
    savedTargets.faidaTarget > 0 ? String(savedTargets.faidaTarget) : ''
  );
  const [faidaPrizeInput, setFaidaPrizeInput] = useState(
    savedTargets.faidaPrize > 0 ? String(savedTargets.faidaPrize) : ''
  );
  const [unitTargetInput, setUnitTargetInput] = useState(
    savedTargets.unitTarget > 0 ? String(savedTargets.unitTarget) : ''
  );
  const [unitPrizeInput, setUnitPrizeInput] = useState(
    savedTargets.unitPrize > 0 ? String(savedTargets.unitPrize) : ''
  );
  const [isSavingTargets, setIsSavingTargets] = useState(false);

  useEffect(() => {
    setBusinessName(dbState.settings.businessName);
    setTagline(dbState.settings.tagline);
    setAddress(dbState.settings.address);
    setPhone(dbState.settings.phone);
    setEmail(dbState.settings.email);
    setCurrencySymbol(dbState.settings.currencySymbol);
    setCurrencyCode(dbState.settings.currencyCode);
    setEnableTax(dbState.settings.enableTax);
    setTaxRatePercent(dbState.settings.taxRatePercent.toString());
    setReceiptHeaderNote(dbState.settings.receiptHeaderNote);
    setReceiptFooterNote(dbState.settings.receiptFooterNote);
    const nextTargets = getAssistantTargets(dbState.settings);
    setFaidaTargetInput(nextTargets.faidaTarget > 0 ? String(nextTargets.faidaTarget) : '');
    setFaidaPrizeInput(nextTargets.faidaPrize > 0 ? String(nextTargets.faidaPrize) : '');
    setUnitTargetInput(nextTargets.unitTarget > 0 ? String(nextTargets.unitTarget) : '');
    setUnitPrizeInput(nextTargets.unitPrize > 0 ? String(nextTargets.unitPrize) : '');
  }, [dbState.settings]);

  // Admin username state
  const [adminUsername, setAdminUsername] = useState(currentUser?.username || 'Admin');
  const [usernameError, setUsernameError] = useState('');
  const [isChangingUsername, setIsChangingUsername] = useState(false);

  // Admin password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [isChangingPass, setIsChangingPass] = useState(false);

  // Avatar upload state
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(currentUser?.avatarUrl);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!currentUser || currentUser.role !== 'ADMIN') return null;

  // Helper to compress image
  const compressImage = (file: File, maxWidth: number, maxHeight: number): Promise<Blob> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;

          if (width > maxWidth) {
            height = (maxWidth / width) * height;
            width = maxWidth;
          }
          if (height > maxHeight) {
            width = (maxHeight / height) * width;
            height = maxHeight;
          }

          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx?.drawImage(img, 0, 0, width, height);

          canvas.toBlob((blob) => {
            if (blob) resolve(blob);
            else reject(new Error('Failed to compress image'));
          }, 'image/jpeg', 0.8);
        };
        img.onerror = reject;
        img.src = e.target?.result as string;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !currentUser) return;

    setIsUploading(true);

    try {
      const compressed = await compressImage(file, 200, 200);
      const result = await CloudflareApi.uploadImage(compressed, 'seller', currentUser.id);

      if (result.success) {
        const users = StorageService.getUsers();
        const userIndex = users.findIndex(u => u.id === currentUser.id);
        if (userIndex !== -1) {
          const updatedUser = {
            ...users[userIndex],
            avatarUrl: result.url,
            updatedAt: new Date().toISOString(),
          };
          const commitRes = await SyncService.commitOperation({
            operation: 'UPDATE_SELLER',
            entityType: 'USER',
            entityId: updatedUser.id,
            payload: updatedUser,
          });
          if (!commitRes.success) {
            addToast({
              type: 'error',
              title: 'Upload Failed',
              description: commitRes.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
            });
            return;
          }
          users[userIndex] = updatedUser;
          StorageService.saveUsers(users);
          setAvatarUrl(result.url);
          if (refreshUser) refreshUser();
        }

        addToast({
          type: 'success',
          title: 'Profile Picture Updated',
          description: 'Your admin profile picture has been updated in the cloud.',
        });
      } else {
        addToast({
          type: 'error',
          title: 'Upload Failed',
          description: result.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
        });
      }
    } catch (error: any) {
      addToast({
        type: 'error',
        title: 'Upload Failed',
        description: CloudflareApi.formatError(error, 'Could not upload profile picture.'),
      });
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRemoveAvatar = async () => {
    if (!currentUser) return;

    const users = StorageService.getUsers();
    const userIndex = users.findIndex(u => u.id === currentUser.id);
    if (userIndex !== -1) {
      const updatedUser = {
        ...users[userIndex],
        avatarUrl: undefined,
        updatedAt: new Date().toISOString(),
      };
      const commitRes = await SyncService.commitOperation({
        operation: 'UPDATE_SELLER',
        entityType: 'USER',
        entityId: updatedUser.id,
        payload: updatedUser,
      });
      if (!commitRes.success) {
        addToast({
          type: 'error',
          title: 'Remove Failed',
          description: commitRes.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
        });
        return;
      }
      users[userIndex] = updatedUser;
      StorageService.saveUsers(users);
      setAvatarUrl(undefined);
      if (refreshUser) refreshUser();
    }

    addToast({
      type: 'info',
      title: 'Profile Picture Removed',
      description: 'Your profile picture has been removed.',
    });
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await updateSettings({
      businessName,
      tagline,
      address,
      phone,
      email,
      currencySymbol,
      currencyCode,
      enableTax,
      taxRatePercent: parseFloat(taxRatePercent) || 0,
      receiptHeaderNote,
      receiptFooterNote,
      enableSalesAssistant,
      enableCustomerDetails,
    });

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Settings Saved',
        description: 'Business configurations and receipt policies updated.',
      });
    } else {
      addToast({
        type: 'error',
        title: 'Save Failed',
        description: res.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
    }
  };

  const handleToggleSalesAssistant = async () => {
    if (isTogglingAssistant) return;
    setIsTogglingAssistant(true);
    const nextValue = !enableSalesAssistant;
    const res = await updateSettings({ enableSalesAssistant: nextValue });
    setIsTogglingAssistant(false);
    if (!res.success) {
      addToast({
        type: 'error',
        title: 'Update Failed',
        description: res.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
      return;
    }
    addToast({
      type: nextValue ? 'success' : 'info',
      title: nextValue ? 'Sales Assistant Enabled' : 'Sales Assistant Disabled',
      description: nextValue
        ? 'Sellers can now enter Jina la Muuzaji at checkout, and Assistant Performance is active in Reports.'
        : 'Sales Assistant feature is turned off across POS and Reports.',
    });
  };

  const handleSaveAssistantTargets = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingTargets) return;
    setIsSavingTargets(true);
    const nextFaidaTarget = Math.max(0, Number(faidaTargetInput) || 0);
    const nextFaidaPrize = Math.max(0, Number(faidaPrizeInput) || 0);
    const nextUnitTarget = Math.max(0, Number(unitTargetInput) || 0);
    const nextUnitPrize = Math.max(0, Number(unitPrizeInput) || 0);

    const res = await updateSettings({
      assistantFaidaTarget: nextFaidaTarget,
      assistantFaidaPrize: nextFaidaPrize,
      assistantUnitTarget: nextUnitTarget,
      assistantUnitPrize: nextUnitPrize,
    });
    setIsSavingTargets(false);

    if (!res.success) {
      addToast({
        type: 'error',
        title: 'Save Failed',
        description: res.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
      return;
    }

    addToast({
      type: 'success',
      title: 'Assistant Prize Targets Updated',
      description: 'Targets and prize rewards are now live for both Admin and Seller rankings.',
    });
  };

  const handleClearAssistantTargets = async () => {
    if (isSavingTargets) return;
    setIsSavingTargets(true);
    const res = await updateSettings({
      assistantFaidaTarget: 0,
      assistantFaidaPrize: 0,
      assistantUnitTarget: 0,
      assistantUnitPrize: 0,
    });
    setIsSavingTargets(false);
    if (!res.success) {
      addToast({
        type: 'error',
        title: 'Reset Failed',
        description: res.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
      return;
    }
    setFaidaTargetInput('');
    setFaidaPrizeInput('');
    setUnitTargetInput('');
    setUnitPrizeInput('');
    addToast({
      type: 'info',
      title: 'Prize Targets Cleared',
      description: 'Assistant prize targets have been reset.',
    });
  };

  const handleToggleHideDashboard = () => {
    const nextShow = !showDashboardData;
    setIsDashboardHidden(!nextShow);
    addToast({
      type: nextShow ? 'success' : 'info',
      title: nextShow ? 'Dashboard Data Shown' : 'Dashboard Data Hidden',
      description: nextShow
        ? 'Home dashboard data is now visible in this browser.'
        : 'Home dashboard data is now hidden in this browser until you turn it back ON.',
    });
  };

  const handleToggleCustomerDetails = async () => {
    if (isTogglingCustomer) return;
    setIsTogglingCustomer(true);
    const nextValue = !enableCustomerDetails;
    const allShopPatch: Record<string, boolean> = {};
    for (const sh of dbState.shops || []) {
      allShopPatch[sh.id] = nextValue;
    }
    const res = await updateSettings({
      enableCustomerDetails: nextValue,
      customerDetailsByShopPatch: allShopPatch,
    });
    setIsTogglingCustomer(false);
    if (!res.success) {
      addToast({
        type: 'error',
        title: 'Update Failed',
        description: res.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
      return;
    }
    addToast({
      type: nextValue ? 'success' : 'info',
      title: nextValue ? 'Taarifa za Mteja Imewashwa' : 'Taarifa za Mteja Imezimwa',
      description: nextValue
        ? 'Wauzaji wote kwenye maduka yote lazima wajaze Jina la Mteja, Namba ya Simu, na kupiga picha za bidhaa kabla ya kukamilisha mauzo.'
        : 'Sehemu ya Taarifa za Mteja na picha imezimwa kwenye maduka yote.',
    });
  };

  const handleToggleCustomerDetailsForShop = async (shopId: string, shopName: string) => {
    if (isTogglingCustomer) return;
    setIsTogglingCustomer(true);
    const currentVal = isCustomerDetailsEnabledForShop(dbState.settings, shopId);
    const nextVal = !currentVal;
    const res = await updateSettings({
      customerDetailsByShopPatch: { [shopId]: nextVal },
    });
    setIsTogglingCustomer(false);
    if (!res.success) {
      addToast({
        type: 'error',
        title: 'Update Failed',
        description: res.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
      return;
    }
    addToast({
      type: nextVal ? 'success' : 'info',
      title: `${shopName}: ${nextVal ? 'ON' : 'OFF'}`,
      description: nextVal
        ? `Wauzaji wote chini ya ${shopName} sasa watatumia Taarifa za Mteja.`
        : `Taarifa za Mteja imezimwa kwa wauzaji wa ${shopName}.`,
    });
  };

  const handleChangeUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    setUsernameError('');

    if (!adminUsername.trim() || adminUsername.trim().length < 3) {
      setUsernameError('Username must be at least 3 characters.');
      return;
    }

    setIsChangingUsername(true);
    const res = await AuthService.changeAdminUsername(
      currentUser.id,
      adminUsername.trim(),
      currentUser
    );
    setIsChangingUsername(false);

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Username Changed',
        description: `Admin username updated to '${adminUsername.trim()}'. Use this next time you login.`,
      });
      if (refreshUser) refreshUser();
    } else {
      setUsernameError(res.error || 'Failed to change username.');
    }
  };

  const handleAdminPasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError('');

    if (!currentPassword) {
      setPasswordError('Please enter your current admin password.');
      return;
    }

    if (newPassword.length < 4) {
      setPasswordError('Password must be at least 4 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordError('New password confirmation does not match.');
      return;
    }

    setIsChangingPass(true);
    const res = await AuthService.changePassword(
      currentUser.id,
      currentPassword,
      newPassword,
      currentUser
    );
    setIsChangingPass(false);

    if (res.success) {
      addToast({
        type: 'success',
        title: 'Admin Password Changed',
        description: 'New master administrator password saved securely.',
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } else {
      setPasswordError(res.error || 'Failed to update admin password.');
    }
  };

  const auditLogs = StorageService.getAuditLogs();

  return (
    <div id="admin-settings-view" className="flex-1 p-3.5 sm:p-6 bg-slate-950 text-slate-100 overflow-y-auto space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="pb-3.5 sm:pb-4 border-b border-slate-800">
        <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight">System Configuration & Audit</h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Configure business details, admin credentials, tax rates, and view audit trail
        </p>
      </div>

      <div className="w-full space-y-4 sm:space-y-6">
        {/* Admin Profile Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex items-center gap-2 mb-3.5 pb-3 border-b border-slate-800">
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
            <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">Admin Profile</h3>
          </div>

          <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-6">
            <div className="relative">
              {avatarUrl ? (
                <img src={avatarUrl} alt={currentUser.name} className="w-20 h-20 rounded-full object-cover border-2 border-emerald-500 shadow-lg" />
              ) : (
                <div className="w-20 h-20 rounded-full flex items-center justify-center font-bold text-2xl text-white shadow-lg" style={{ backgroundColor: '#10b981' }}>
                  {currentUser.name.charAt(0).toUpperCase()}
                </div>
              )}
              <button onClick={() => fileInputRef.current?.click()} disabled={isUploading} className="absolute -bottom-1 -right-1 p-1.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg transition disabled:opacity-50" title="Upload profile picture">
                {isUploading ? <Upload className="w-3.5 h-3.5 animate-pulse" /> : <Camera className="w-3.5 h-3.5" />}
              </button>
              {avatarUrl && (
                <button onClick={handleRemoveAvatar} className="absolute -top-1 -right-1 p-1 rounded-full bg-rose-600 hover:bg-rose-500 text-white shadow-lg transition" title="Remove profile picture">
                  <X className="w-3 h-3" />
                </button>
              )}
              <input ref={fileInputRef} type="file" accept="image/*" onChange={handleAvatarUpload} className="hidden" />
            </div>

            <div className="text-center sm:text-left">
              <div className="text-lg font-bold text-white">{currentUser.name}</div>
              <div className="text-sm text-slate-400">@{currentUser.username}</div>
              <div className="text-xs text-slate-500 mt-1">System Administrator</div>
            </div>
          </div>
        </div>

        {/* Change Admin Username */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex items-center gap-2 mb-3 pb-3 border-b border-slate-800">
            <UserIcon className="w-5 h-5 text-blue-400" />
            <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">Change Admin Username</h3>
          </div>

          {usernameError && (
            <div className="mb-4 p-3 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{usernameError}</div>
          )}

          <form onSubmit={handleChangeUsername} className="space-y-3.5 max-w-md text-xs">
            <div>
              <label className="block text-slate-300 font-medium mb-1">Current Username</label>
              <input
                type="text"
                value={currentUser.username}
                disabled
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-slate-500 cursor-not-allowed"
              />
            </div>
            <div>
              <label className="block text-slate-300 font-medium mb-1">New Username</label>
              <input
                type="text"
                required
                value={adminUsername}
                onChange={e => setAdminUsername(e.target.value)}
                placeholder="Enter new admin username..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
              <p className="text-[10px] text-slate-500 mt-1">You will use this username for admin login.</p>
            </div>

            <button
              type="submit"
              disabled={isChangingUsername}
              className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow transition disabled:opacity-50"
            >
              {isChangingUsername ? 'Updating...' : 'Change Username'}
            </button>
          </form>
        </div>

        {/* Hide Dashboard (Browser-Only Toggle) */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                showDashboardData
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
              }`}>
                {showDashboardData ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                    Hide Dashboard
                  </h3>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                    showDashboardData
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  }`}>
                    {showDashboardData ? 'ON (Showing)' : 'OFF (Hidden)'}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-400 border border-slate-700">
                    This Browser Only
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  Turn <span className="text-slate-200 font-medium">OFF</span> to hide <span className="text-slate-200 font-medium">Gross Profit</span> and <span className="text-slate-200 font-medium">Net Bottom Line</span> on the Home dashboard in this browser while keeping <span className="text-slate-200 font-medium">Gross Sales</span> visible. Turn <span className="text-slate-200 font-medium">ON</span> anytime to show them again.
                </p>
              </div>
            </div>

            <button
              id="toggle-hide-dashboard-btn"
              type="button"
              role="switch"
              aria-checked={showDashboardData}
              onClick={handleToggleHideDashboard}
              className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/50 self-end sm:self-center ${
                showDashboardData
                  ? 'bg-emerald-600 border-emerald-500'
                  : 'bg-slate-800 border-slate-700'
              }`}
            >
              <span
                className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform ${
                  showDashboardData ? 'translate-x-7' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Sales Assistant Feature Toggle (Admin & Shop Admin) */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                enableSalesAssistant
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-slate-800 border-slate-700 text-slate-400'
              }`}>
                <UserCheck className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                    Sales Assistant (Jina la Muuzaji)
                  </h3>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                    enableSalesAssistant
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-800 text-slate-400 border-slate-700'
                  }`}>
                    {enableSalesAssistant ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  When enabled, sellers see a <span className="text-slate-200 font-medium">Jina la Muuzaji</span> field above payment methods in New Sale. Assistant names appear in Reports under Price Deviation (<span className="font-mono text-slate-300">Seller/Assistant</span>) and the Assistant Performance card.
                </p>
              </div>
            </div>

            <button
              id="toggle-sales-assistant-btn"
              type="button"
              role="switch"
              aria-checked={enableSalesAssistant}
              disabled={isTogglingAssistant}
              onClick={handleToggleSalesAssistant}
              className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/50 self-end sm:self-center disabled:opacity-60 ${
                enableSalesAssistant
                  ? 'bg-emerald-600 border-emerald-500'
                  : 'bg-slate-800 border-slate-700'
              }`}
            >
              <span
                className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform ${
                  enableSalesAssistant ? 'translate-x-7' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Assistant Prize Targets & Rewards */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3.5 border-b border-slate-800 mb-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border bg-amber-500/15 border-amber-500/30 text-amber-400">
                <Trophy className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                  Assistant Prize Targets &amp; Rewards
                </h3>
                <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                  Set Faida and Unit targets. Only #1 in each category wins, and every target milestone reached multiplies the prize.
                </p>
              </div>
            </div>
            {(savedTargets.faidaTarget > 0 || savedTargets.unitTarget > 0) && (
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold uppercase tracking-wider self-start sm:self-center">
                Active Challenge
              </span>
            )}
          </div>

          <form onSubmit={handleSaveAssistantTargets} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* BINGWA WA FAIDA Challenge */}
              <div className="rounded-xl bg-slate-950/80 border border-amber-500/25 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-300">
                    <Trophy className="w-3.5 h-3.5 text-amber-400" />
                    BINGWA WA FAIDA Target
                  </span>
                  <span className="text-[10px] text-slate-400">Profit Goal</span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">
                      Target Faida ({currencySymbol})
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={faidaTargetInput}
                      onChange={e => setFaidaTargetInput(e.target.value)}
                      placeholder="e.g. 200000"
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">
                      Prize ({currencySymbol})
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={faidaPrizeInput}
                      onChange={e => setFaidaPrizeInput(e.target.value)}
                      placeholder="e.g. 10000"
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-amber-500"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-amber-200/80 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
                  <Gift className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>
                    {(Number(faidaTargetInput) || 0) > 0
                      ? `Each ${formatCurrency(Number(faidaTargetInput) || 0, currencySymbol)} Faida → #1 wins +${formatCurrency(Number(faidaPrizeInput) || 0, currencySymbol)}`
                      : 'Enter a Faida target to activate this prize challenge'}
                  </span>
                </div>
              </div>

              {/* ALIYEUZA VITU VINGI Challenge */}
              <div className="rounded-xl bg-slate-950/80 border border-emerald-500/25 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                    <Gift className="w-3.5 h-3.5 text-emerald-400" />
                    ALIYEUZA VITU VINGI Target
                  </span>
                  <span className="text-[10px] text-slate-400">Units Goal</span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Target Units</label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={unitTargetInput}
                      onChange={e => setUnitTargetInput(e.target.value)}
                      placeholder="e.g. 50"
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">
                      Prize ({currencySymbol})
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={unitPrizeInput}
                      onChange={e => setUnitPrizeInput(e.target.value)}
                      placeholder="e.g. 10000"
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-emerald-200/80 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                  <Gift className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>
                    {(Number(unitTargetInput) || 0) > 0
                      ? `Each ${(Number(unitTargetInput) || 0).toLocaleString()} Units → #1 wins +${formatCurrency(Number(unitPrizeInput) || 0, currencySymbol)}`
                      : 'Enter a Units target to activate this prize challenge'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              {(savedTargets.faidaTarget > 0 || savedTargets.unitTarget > 0) && (
                <button
                  type="button"
                  disabled={isSavingTargets}
                  onClick={handleClearAssistantTargets}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold transition disabled:opacity-50"
                >
                  Clear Targets
                </button>
              )}
              <button
                type="submit"
                disabled={isSavingTargets}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold shadow transition disabled:opacity-50"
              >
                {isSavingTargets ? 'Saving...' : 'Save Prize Targets'}
              </button>
            </div>
          </form>
        </div>

        {/* Taarifa za Mteja (Customer Details & Product Photos) Toggle — Admin Only */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                enableCustomerDetails
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-slate-800 border-slate-700 text-slate-400'
              }`}>
                <Camera className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                    Taarifa za Mteja (Customer Details &amp; Photos)
                  </h3>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                    enableCustomerDetails
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-800 text-slate-400 border-slate-700'
                  }`}>
                    {enableCustomerDetails ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  When enabled, sellers must fill <span className="text-slate-200 font-medium">Jina la Mteja</span>, <span className="text-slate-200 font-medium">Namba ya Simu</span>, and capture up to <span className="text-slate-200 font-medium">3 product photos</span> using the camera after Njia ya Malipo before completing an order.
                </p>
              </div>
            </div>

            <button
              id="toggle-customer-details-btn"
              type="button"
              role="switch"
              aria-checked={enableCustomerDetails}
              disabled={isTogglingCustomer}
              onClick={handleToggleCustomerDetails}
              className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/50 self-end sm:self-center disabled:opacity-60 ${
                enableCustomerDetails
                  ? 'bg-emerald-600 border-emerald-500'
                  : 'bg-slate-800 border-slate-700'
              }`}
            >
              <span
                className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform ${
                  enableCustomerDetails ? 'translate-x-7' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {(dbState.shops || []).length > 0 && (
            <div className="mt-4 pt-3.5 border-t border-slate-800/80">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                Hali kwa Kila Duka (Wauzaji wote wa duka husika)
              </div>
              <div className="flex flex-wrap gap-2">
                {(dbState.shops || []).map(shop => {
                  const shopOn = isCustomerDetailsEnabledForShop(dbState.settings, shop.id);
                  return (
                    <button
                      key={shop.id}
                      type="button"
                      disabled={isTogglingCustomer}
                      onClick={() => handleToggleCustomerDetailsForShop(shop.id, shop.name)}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-semibold transition active:scale-95 disabled:opacity-60 ${
                        shopOn
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      <Store className="w-3.5 h-3.5 shrink-0" />
                      <span>{shop.name}</span>
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                          shopOn ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {shopOn ? 'ON' : 'OFF'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Business & POS Configuration */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex items-center gap-2 mb-3.5 pb-3 border-b border-slate-800">
            <Store className="w-5 h-5 text-blue-400" />
            <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">Store Identity & Contact Details</h3>
          </div>

          <form onSubmit={handleSaveSettings} className="space-y-3.5 sm:space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Business Store Name</label>
                <input type="text" required value={businessName} onChange={e => setBusinessName(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-slate-300 font-medium mb-1">Tagline / Slogan</label>
                <input type="text" value={tagline} onChange={e => setTagline(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Physical Address</label>
                <input type="text" value={address} onChange={e => setAddress(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-slate-300 font-medium mb-1">Phone Number</label>
                <input type="text" value={phone} onChange={e => setPhone(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-slate-300 font-medium mb-1">Store Email</label>
                <input type="email" value={email} onChange={e => setEmail(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Currency Symbol</label>
                <input type="text" value={currencySymbol} onChange={e => setCurrencySymbol(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-slate-300 font-medium mb-1">Currency Code</label>
                <input type="text" value={currencyCode} onChange={e => setCurrencyCode(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-slate-300 font-medium mb-1">Tax Rate (%)</label>
                <div className="flex items-center gap-2">
                  <input type="number" step="0.1" min="0" value={taxRatePercent} onChange={e => setTaxRatePercent(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono focus:outline-none focus:ring-1 focus:ring-blue-500" />
                  <label className="flex items-center gap-1.5 whitespace-nowrap text-slate-300">
                    <input type="checkbox" checked={enableTax} onChange={e => setEnableTax(e.target.checked)} className="rounded bg-slate-950 border-slate-800 text-blue-600 focus:ring-0" />
                    <span>Enable</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Receipt Header Announcement Note</label>
                <input type="text" value={receiptHeaderNote} onChange={e => setReceiptHeaderNote(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-slate-300 font-medium mb-1">Receipt Footer Policy Note</label>
                <input type="text" value={receiptFooterNote} onChange={e => setReceiptFooterNote(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
            </div>

            <div className="pt-3 border-t border-slate-800 flex justify-end">
              <button type="submit" className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow transition">Save Store Settings</button>
            </div>
          </form>
        </div>

        {/* Change Admin Password */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex items-center gap-2 mb-3 pb-3 border-b border-slate-800">
            <KeyRound className="w-5 h-5 text-amber-400" />
            <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">Change Master Admin Password</h3>
          </div>

          {passwordError && (
            <div className="mb-4 p-3 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{passwordError}</div>
          )}

          <form onSubmit={handleAdminPasswordChange} className="space-y-3.5 max-w-md text-xs">
            <div>
              <label className="block text-slate-300 font-medium mb-1">Current Admin Password</label>
              <input type="password" required value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} placeholder="Enter current password..." className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500" />
            </div>
            <div>
              <label className="block text-slate-300 font-medium mb-1">New Admin Password</label>
              <input type="password" required value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="At least 4 characters..." className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500" />
            </div>
            <div>
              <label className="block text-slate-300 font-medium mb-1">Confirm New Password</label>
              <input type="password" required value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} placeholder="Re-enter new password..." className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500" />
            </div>
            <button type="submit" disabled={isChangingPass} className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold shadow transition disabled:opacity-50">
              {isChangingPass ? 'Updating...' : 'Update Admin Password'}
            </button>
          </form>
        </div>

        {/* Security Audit Trail */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 pb-3 border-b border-slate-800 mb-3.5 sm:mb-4">
            <div className="flex items-center gap-2">
              <History className="w-5 h-5 text-purple-400" />
              <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">Security & Audit Logs</h3>
            </div>
            <span className="text-[11px] sm:text-xs text-slate-400">{auditLogs.length} events logged</span>
          </div>

          <div className="max-h-72 overflow-y-auto space-y-2 text-xs pr-1">
            {auditLogs.length === 0 ? (
              <div className="text-center py-6 text-slate-500">No audit events recorded yet.</div>
            ) : (
              auditLogs.slice(0, 30).map(log => (
                <div key={log.id} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1 sm:gap-3 font-mono text-[11px]">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-200 break-words">
                      <span className="text-blue-400">[{log.action}]</span> {log.details}
                    </div>
                    <div className="text-slate-500 text-[10px] mt-0.5">
                      Performed by: <span className="text-slate-300">{log.performedByName}</span>
                    </div>
                  </div>
                  <span className="text-slate-500 text-[10px] sm:text-[11px] shrink-0">{formatDateTime(log.createdAt || log.timestamp)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
