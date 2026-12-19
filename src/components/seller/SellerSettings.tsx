import React, { useState, useRef, useEffect } from 'react';
import { Palette, KeyRound, Check, Lock, ShieldCheck, User, Camera, Upload, UserCheck, Store, Eye, EyeOff } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { SellerService } from '../../services/sellerService';
import { AuthService } from '../../services/authService';
import { CloudflareApi } from '../../services/cloudflareApi';
import { SyncService } from '../../services/syncService';
import { db } from '../../db/storage';
import { SELLER_COLORS } from '../../utils/colors';
import {
  getAdminManagedShops,
  hasAdminAccess,
  isCustomerDetailsEnabledForShop,
} from '../../utils/permissions';
import { useBrowserHideDashboard } from '../../utils/dashboardVisibility';

export const SellerSettings: React.FC = () => {
  const {
    currentUser,
    dbState,
    addToast,
    sellerColor,
    refreshUser,
    updateSettings,
    refreshSettingsFromCloud,
  } = useApp();
  const isAdminUser = hasAdminAccess(currentUser);
  const managedShops = isAdminUser
    ? getAdminManagedShops(currentUser, dbState.shops || [])
    : [];
  const enableSalesAssistant = Boolean(dbState.settings.enableSalesAssistant);
  const allManagedCustomerDetailsOn =
    managedShops.length > 0 &&
    managedShops.every(sh => isCustomerDetailsEnabledForShop(dbState.settings, sh.id));
  const [isTogglingAssistant, setIsTogglingAssistant] = useState(false);
  const [isTogglingCustomer, setIsTogglingCustomer] = useState(false);
  const [isDashboardHidden, setIsDashboardHidden] = useBrowserHideDashboard();
  const showDashboardData = !isDashboardHidden;

  useEffect(() => {
    void refreshSettingsFromCloud();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [isChangingPass, setIsChangingPass] = useState(false);

  // Avatar upload state
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  if (!currentUser) return null;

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

    setIsUploadingAvatar(true);
    
    try {
      // Compress image to 200x200
      const compressed = await compressImage(file, 200, 200);
      
      // Upload to R2
      const result = await CloudflareApi.uploadImage(compressed, 'seller', currentUser.id);
      
      if (result.success) {
        const users = db.getUsers();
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
          db.saveUsers(users);
          refreshUser();
        }

        addToast({
          type: 'success',
          title: 'Profile Picture Updated',
          description: 'Your profile picture has been updated in the cloud.',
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
      setIsUploadingAvatar(false);
      // Reset file input
      if (avatarInputRef.current) {
        avatarInputRef.current.value = '';
      }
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
      title: nextValue ? 'Jina la Muuzaji Imewashwa' : 'Jina la Muuzaji Imezimwa',
      description: nextValue
        ? 'Sehemu ya Jina la Muuzaji sasa inaonekana kwenye New Sale.'
        : 'Sehemu ya Jina la Muuzaji imezimwa kwenye New Sale.',
    });
  };

  const handleToggleHideDashboard = () => {
    if (!isAdminUser) return;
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

  const handleToggleCustomerDetailsManaged = async () => {
    if (isTogglingCustomer || managedShops.length === 0) return;
    setIsTogglingCustomer(true);
    const nextValue = !allManagedCustomerDetailsOn;
    const patch: Record<string, boolean> = {};
    for (const sh of managedShops) {
      patch[sh.id] = nextValue;
    }
    const res = await updateSettings({ customerDetailsByShopPatch: patch });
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
        ? 'Wauzaji kwenye maduka unayosimamia sasa watajaza Taarifa za Mteja na kupiga picha za bidhaa.'
        : 'Sehemu ya Taarifa za Mteja imezimwa kwa maduka unayosimamia.',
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

  const handleColorChange = async (colorId: string) => {
    const res = await SellerService.updateSellerColor(currentUser.id, colorId, currentUser);
    if (res.success) {
      refreshUser();
      addToast({
        type: 'success',
        title: 'Theme Color Updated',
        description: 'Your personal seller UI theme accent has been updated.',
      });
    } else {
      addToast({
        type: 'error',
        title: 'Update Failed',
        description: res.error || CloudflareApi.OFFLINE_ERROR_MESSAGE,
      });
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess(false);

    if (!currentPassword) {
      setPasswordError('Please enter your current password.');
      return;
    }

    if (newPassword.length < 4) {
      setPasswordError('New password must be at least 4 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordError('New password confirmation does not match.');
      return;
    }

    setIsChangingPass(true);
    const result = await AuthService.changePassword(
      currentUser.id,
      currentPassword,
      newPassword,
      currentUser
    );
    setIsChangingPass(false);

    if (result.success) {
      setPasswordSuccess(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      addToast({
        type: 'success',
        title: 'Password Changed',
        description: 'Your seller login password was updated securely.',
      });
    } else {
      setPasswordError(result.error || 'Failed to update password.');
    }
  };

  return (
    <div id="seller-settings-view" className="flex-1 p-6 bg-slate-950 text-slate-100 overflow-y-auto">
      <div className="mb-6 pb-4 border-b border-slate-800">
        <h2 className="text-xl font-bold text-white tracking-tight">Account Preferences</h2>
        <p className="text-xs text-slate-400 mt-0.5">
          {isAdminUser
            ? 'Customize your profile appearance, manage authentication, and configure Sales Assistant'
            : 'Choose your personal theme color and toggle Sales Assistant (Jina la Muuzaji)'}
        </p>
      </div>

      <div className="w-full space-y-6">
        {isAdminUser && (
          <>
            {/* Hidden file input for avatar */}
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              onChange={handleAvatarUpload}
              className="hidden"
            />

            {/* Profile Card with Avatar Upload */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex items-center justify-between">
              <div className="flex items-center gap-4">
                {/* Avatar with upload button */}
                <div className="relative group">
                  {currentUser.avatarUrl ? (
                    <img 
                      src={currentUser.avatarUrl} 
                      alt={currentUser.name} 
                      className="w-14 h-14 rounded-2xl object-cover shadow-lg"
                      style={{ border: `2px solid ${sellerColor.primary}` }}
                    />
                  ) : (
                    <div
                      className="w-14 h-14 rounded-2xl flex items-center justify-center font-bold text-xl text-white shadow-lg"
                      style={{ backgroundColor: sellerColor.primary }}
                    >
                      {currentUser.name.charAt(0).toUpperCase()}
                    </div>
                  )}
                  
                  {/* Upload button overlay */}
                  <button
                    onClick={() => avatarInputRef.current?.click()}
                    disabled={isUploadingAvatar}
                    className="absolute -bottom-1 -right-1 p-1.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white shadow-lg transition disabled:opacity-50"
                    title="Upload profile picture"
                  >
                    {isUploadingAvatar ? (
                      <Upload className="w-3.5 h-3.5 animate-pulse" />
                    ) : (
                      <Camera className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                
                <div>
                  <h3 className="text-base font-bold text-white">{currentUser.name}</h3>
                  <p className="text-xs text-slate-400">@{currentUser.username} • Active Account</p>
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold">
                      Active
                    </span>
                    <span className="text-[10px] text-slate-500">Theme: {sellerColor.name}</span>
                  </div>
                </div>
              </div>
              
              {/* Upload button (text) */}
              <button
                onClick={() => avatarInputRef.current?.click()}
                disabled={isUploadingAvatar}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium transition disabled:opacity-50"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>{isUploadingAvatar ? 'Uploading...' : 'Change Photo'}</span>
              </button>
            </div>
          </>
        )}

        {/* Hide Dashboard (Browser-Only Toggle) — Shop Admins only */}
        {isAdminUser && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                    showDashboardData
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                      : 'bg-amber-500/15 border-amber-500/30 text-amber-400'
                  }`}
                >
                  {showDashboardData ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                      Hide Dashboard
                    </h3>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                        showDashboardData
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      }`}
                    >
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
                id="shop-admin-toggle-hide-dashboard-btn"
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
        )}

        {/* Sales Assistant (Jina la Muuzaji) Toggle — Visible to Sellers */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                  enableSalesAssistant
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                <UserCheck className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                    Sales Assistant (Jina la Muuzaji)
                  </h3>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                      enableSalesAssistant
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {enableSalesAssistant ? 'ON' : 'OFF'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  When enabled, the <span className="text-slate-200 font-medium">Jina la Muuzaji</span> field appears above payment methods in New Sale so you can record who assisted with each sale.
                </p>
              </div>
            </div>

            <button
              id="seller-toggle-sales-assistant-btn"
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

        {/* Taarifa za Mteja (Customer Details & Photos) — Shop Admins only (hidden for regular sellers) */}
        {isAdminUser && managedShops.length > 0 && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                    allManagedCustomerDetailsOn
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                      : 'bg-slate-800 border-slate-700 text-slate-400'
                  }`}
                >
                  <Camera className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-xs sm:text-sm font-bold text-white uppercase tracking-wider">
                      Taarifa za Mteja (Customer Details &amp; Photos)
                    </h3>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${
                        allManagedCustomerDetailsOn
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                      }`}
                    >
                      {allManagedCustomerDetailsOn ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    When enabled for your shops, sellers must fill <span className="text-slate-200 font-medium">Jina la Mteja</span>, <span className="text-slate-200 font-medium">Namba ya Simu</span>, and capture up to <span className="text-slate-200 font-medium">3 product photos</span> before completing an order.
                  </p>
                </div>
              </div>

              <button
                id="shop-admin-toggle-customer-details-btn"
                type="button"
                role="switch"
                aria-checked={allManagedCustomerDetailsOn}
                disabled={isTogglingCustomer}
                onClick={handleToggleCustomerDetailsManaged}
                className={`relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/50 self-end sm:self-center disabled:opacity-60 ${
                  allManagedCustomerDetailsOn
                    ? 'bg-emerald-600 border-emerald-500'
                    : 'bg-slate-800 border-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition-transform ${
                    allManagedCustomerDetailsOn ? 'translate-x-7' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="mt-4 pt-3.5 border-t border-slate-800/80">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                Hali kwa Kila Duka (Maduka Unayosimamia)
              </div>
              <div className="flex flex-wrap gap-2">
                {managedShops.map(shop => {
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
          </div>
        )}

        {/* Account Color Palette Picker (Requirement #7) */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
          <div className="flex items-center gap-2 mb-2">
            <Palette className="w-5 h-5 text-blue-400" />
            <h3 className="text-sm font-bold text-white">Custom Seller Account Color</h3>
          </div>
          <p className="text-xs text-slate-400 mb-5 leading-relaxed">
            Choose your signature color palette. This color personalizes your buttons, active indicators, avatar badge, and POS register accents.
          </p>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {SELLER_COLORS.map(color => {
              const isSelected = (currentUser.color || 'blue') === color.id;

              return (
                <button
                  key={color.id}
                  id={`seller-color-${color.id}`}
                  onClick={() => handleColorChange(color.id)}
                  className={`p-3 rounded-xl border text-left transition flex items-center gap-3 ${
                    isSelected
                      ? 'bg-slate-850 border-white text-white ring-2 ring-blue-500/50 shadow-lg'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  <span
                    className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0 shadow-sm"
                    style={{ backgroundColor: color.primary }}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 text-white" />}
                  </span>
                  <div className="truncate">
                    <span className="text-xs font-semibold block truncate">{color.name}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Change Password (Admins only) */}
        {isAdminUser && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl">
          <div className="flex items-center gap-2 mb-2">
            <KeyRound className="w-5 h-5 text-purple-400" />
            <h3 className="text-sm font-bold text-white">Change Login Password</h3>
          </div>
          <p className="text-xs text-slate-400 mb-5">
            Update your local password for logging into this POS register.
          </p>

          {passwordError && (
            <div className="mb-4 p-3 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
              {passwordError}
            </div>
          )}

          {passwordSuccess && (
            <div className="mb-4 p-3 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" />
              <span>Password successfully changed and saved locally!</span>
            </div>
          )}

          <form onSubmit={handlePasswordSubmit} className="space-y-4 max-w-md text-xs">
            <div>
              <label className="block text-slate-300 font-medium mb-1">Current Password</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                placeholder="Enter current password..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-medium mb-1">New Password</label>
              <input
                type="password"
                required
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                placeholder="At least 4 characters..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-medium mb-1">Confirm New Password</label>
              <input
                type="password"
                required
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password..."
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <button
              type="submit"
              disabled={isChangingPass}
              className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow transition disabled:opacity-50"
            >
              {isChangingPass ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        </div>
        )}
      </div>
    </div>
  );
};
