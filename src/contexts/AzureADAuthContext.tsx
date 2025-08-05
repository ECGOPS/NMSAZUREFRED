import React, { createContext, useContext, useEffect, useState } from "react";
import { User, UserRole } from "@/lib/types";
import { toast } from "@/components/ui/sonner";
import { 
  msalInstance, 
  login as msalLogin, 
  logout as msalLogout, 
  getAccount,
  acquireToken,
  NAME_MAPPING_CONFIG
} from "@/config/azure-ad";
import { azureADApiService } from "@/services/AzureADApiService";
import { StaffIdEntry } from "@/components/user-management/StaffIdManagement";
import { trackAuthOperation } from "@/utils/performance";

// Export the interface
export interface AzureADAuthContextType {
  user: User | null;
  loading: boolean;
  login: (forceReLogin?: boolean) => Promise<void>;
  logout: (navigateToLogin?: () => void) => void;
  isAuthenticated: boolean;
  users: User[];
  setUsers: React.Dispatch<React.SetStateAction<User[]>>;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  addUser: (user: Omit<User, "id">) => Promise<string>;
  updateUser: (id: string, userData: Partial<User>) => Promise<void>;
  deleteUser: (id: string) => Promise<void>;
  toggleUserStatus: (id: string, disabled: boolean) => Promise<void>;
  verifyStaffId: (staffId: string) => { isValid: boolean; staffInfo?: { name: string; role: UserRole; region?: string; district?: string } };
  staffIds: StaffIdEntry[];
  setStaffIds: React.Dispatch<React.SetStateAction<StaffIdEntry[]>>;
  addStaffId: (entry: Omit<StaffIdEntry, "id"> & { customId?: string }) => Promise<string>;
  updateStaffId: (id: string, entry: Omit<StaffIdEntry, "id">) => void;
  deleteStaffId: (id: string) => void;
}

const AzureADAuthContext = createContext<AzureADAuthContextType | undefined>(undefined);

export { AzureADAuthContext };

export const AzureADAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<User[]>([]);
  const [staffIds, setStaffIds] = useState<StaffIdEntry[]>([]);
  const [usersLoaded, setUsersLoaded] = useState(false);

  // Initialize MSAL and check for existing session
  useEffect(() => {
    const initializeAuth = async () => {
      try {
        setLoading(true);
        console.log('[Auth] Starting authentication initialization...');
        
        // Track overall authentication initialization
        await trackAuthOperation('initialize', async () => {
          // Initialize MSAL instance with timeout
          const msalInitPromise = msalInstance.initialize();
          const msalTimeout = new Promise((_, reject) => 
            setTimeout(() => reject(new Error('MSAL initialization timeout')), 10000)
          );
          
          await Promise.race([msalInitPromise, msalTimeout]);
          console.log('[Auth] MSAL initialized successfully');
          
          // Handle redirect response if any
          const response = await msalInstance.handleRedirectPromise();
          console.log('MSAL redirect response:', response);
          
          let hasAccount = false;
          
          if (response) {
            // User just completed login via redirect
            console.log('User completed login via redirect');
            await handleUserLogin(response.account);
            hasAccount = true;
            toast.success("Login successful");
            
            // Navigate to dashboard after successful login
            console.log('Navigating to dashboard');
            window.location.href = '/dashboard';
          } else {
            // Check if user is already signed in
            const account = getAccount();
            console.log('Existing account found:', account);
            if (account) {
              // Verify the account is still valid by trying to acquire a token
              try {
                const token = await acquireToken();
                if (token) {
                  await handleUserLogin(account);
                  hasAccount = true;
                } else {
                  // Token acquisition failed, clear the account
                  console.log('[Auth] Token acquisition failed, clearing stale account');
                  await msalInstance.clearCache();
                  setUser(null);
                }
              } catch (error) {
                console.error('[Auth] Error verifying account:', error);
                // Clear stale account data
                await msalInstance.clearCache();
                setUser(null);
              }
            }
          }
          
          // Check if we're returning from a logout redirect
          const urlParams = new URLSearchParams(window.location.search);
          if (urlParams.get('logout') === 'true') {
            console.log('[Auth] Returning from logout redirect');
            // Clear any remaining state and redirect to login with timestamp to prevent caching
            setUser(null);
            setUsers([]);
            setUsersLoaded(false);
            const timestamp = Date.now();
            window.location.href = `/login?t=${timestamp}`;
            return;
          }
          
          // Load staff IDs and users in parallel if authenticated
          if (hasAccount) {
            console.log('[Auth] Loading staff IDs and users in parallel...');
            await Promise.all([
              loadStaffIds(),
              loadUsers()
            ]);
          } else {
            // Only load staff IDs if not authenticated (for login form)
            console.log('[Auth] Loading staff IDs only...');
            await loadStaffIds();
          }
          
          console.log('[Auth] Authentication initialization completed');
        });
        
      } catch (error) {
        console.error('Error initializing auth:', error);
        toast.error("Error initializing authentication");
      } finally {
        setLoading(false);
      }
    };

    initializeAuth();
  }, []);

  // Load users when user state changes (backup mechanism)
  useEffect(() => {
    if (user && !usersLoaded) {
      loadUsers();
    }
  }, [user, usersLoaded]);

  const handleUserLogin = async (account: any) => {
    try {
      console.log('Handling user login for account:', account);
      
      await trackAuthOperation('handleUserLogin', async () => {
        // Get user info from Azure AD with timeout
        const tokenPromise = acquireToken();
        const tokenTimeout = new Promise((_, reject) => 
          setTimeout(() => reject(new Error('Token acquisition timeout')), 15000)
        );
        
        const token = await Promise.race([tokenPromise, tokenTimeout]);
        if (!token) {
          throw new Error('Failed to acquire token');
        }

        // Decode JWT token to get user info
        const payload = JSON.parse(atob((token as string).split('.')[1]));
        
        // Only log token payload in development, not production
        if (process.env.NODE_ENV !== 'production') {
          console.log('Token payload:', payload);
        }
        
        // Create initial user object from Azure AD data
        const azureUser: User = {
          id: account.localAccountId || account.homeAccountId,
          uid: account.localAccountId || account.homeAccountId,
          email: payload.email || account.username,
          name: payload.name || payload.preferred_username || account.username,
          displayName: payload.name || payload.preferred_username || account.username,
          role: 'pending' as UserRole, // Default to pending, will be updated by backend on first API call
          status: 'pre_registered',
          region: '',
          district: '',
          staffId: '',
          disabled: false,
          createdAt: new Date().toISOString(),
        };

        console.log('Created initial user from Azure AD:', azureUser);
        
        // Set the initial user state
        setUser(azureUser);
        
        // Fetch actual user data from backend to get proper role and status
        try {
          console.log('Fetching actual user data from backend...');
          const backendUser = await azureADApiService.getCurrentUser();
          console.log('Backend user data:', backendUser);
          
          // Update user with actual backend data
          const updatedUser: User = {
            ...azureUser,
            id: backendUser.id || azureUser.id,
            uid: backendUser.uid || azureUser.uid,
            email: backendUser.email || azureUser.email,
            name: backendUser.name || azureUser.name,
            displayName: backendUser.displayName || azureUser.displayName,
            role: backendUser.role || azureUser.role,
            status: backendUser.status || azureUser.status,
            region: backendUser.region || azureUser.region,
            district: backendUser.district || azureUser.district,
            staffId: backendUser.staffId || azureUser.staffId,
            disabled: backendUser.disabled || azureUser.disabled,
            createdAt: backendUser.createdAt || azureUser.createdAt,
          };
          
          console.log('Updated user with backend data:', updatedUser);
          setUser(updatedUser);
        } catch (backendError) {
          console.error('Error fetching user data from backend:', backendError);
          console.log('Using Azure AD data only');
        }
      });

    } catch (error) {
      console.error('Error handling user login:', error);
      toast.error("Error during login");
    }
  };

  const loadStaffIds = async () => {
    try {
      console.log('[Auth] Loading staff IDs...');
      await trackAuthOperation('loadStaffIds', async () => {
        const staffIdsList = await azureADApiService.getStaffIds();
        setStaffIds(staffIdsList);
        console.log('[Auth] Staff IDs loaded:', staffIdsList.length);
      });
    } catch (error) {
      console.error('Error loading staff IDs:', error);
      toast.error("Error loading staff IDs");
    }
  };

  const loadUsers = async () => {
    try {
      console.log('[Auth] Loading users...');
      await trackAuthOperation('loadUsers', async () => {
        const usersList = await azureADApiService.getUsers();
        setUsers(usersList);
        setUsersLoaded(true);
        console.log('[Auth] Users loaded:', usersList.length);
      });
    } catch (error) {
      console.error('Error loading users:', error);
      toast.error("Error loading users");
      setUsersLoaded(true); // Set to true even on error to prevent infinite retries
    }
  };

  const login = async (forceReLogin?: boolean) => {
    try {
      setLoading(true);
      console.log('Starting login redirect...');
      await msalLogin(forceReLogin);
      // The redirect will happen automatically
    } catch (error) {
      console.error('Login error:', error);
      toast.error("Login failed");
      setLoading(false);
    }
  };

  const logout = async (navigateToLogin?: () => void) => {
    try {
      // ✅ Step 1: Clear local state first
      setUser(null);
      setUsers([]);
      setUsersLoaded(false);
      
      // ✅ Step 2: Clear application cache (load monitoring, dashboard data, etc.)
      try {
        const { cache } = await import('@/utils/cache');
        await cache.clear();
        console.log('[Logout] ✅ Cleared IndexedDB cache');
      } catch (cacheError) {
        console.warn('[Logout] ⚠️ Failed to clear app cache:', cacheError);
      }
      
      // ✅ Step 3: Clear browser storage (app state, tokens)
      try {
        localStorage.clear();
        sessionStorage.clear();
        
        // Clear specific MSAL-related items that might persist
        const msalKeys = Object.keys(localStorage).filter(key => key.startsWith('msal.'));
        msalKeys.forEach(key => localStorage.removeItem(key));
        
        console.log('[Logout] ✅ Cleared localStorage, sessionStorage, and MSAL keys');
      } catch (storageError) {
        console.warn('[Logout] ⚠️ Failed to clear browser storage:', storageError);
      }
      
      // ✅ Step 4: Clear cookies with proper domain handling
      try {
        document.cookie.split(';').forEach(cookie => {
          const name = cookie.split('=')[0].trim();
          document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/; domain=${window.location.hostname}`;
        });
        console.log('[Logout] ✅ Cleared cookies');
      } catch (cookieError) {
        console.warn('[Logout] ⚠️ Failed to clear cookies:', cookieError);
      }
      
      // ✅ Step 5: Show logout message
      toast.success("You have been logged out");
      
      // ✅ Step 6: Prepare logout redirect URL
      const postLogoutRedirectUri = `${
        import.meta.env.VITE_AZURE_AD_POST_LOGOUT_REDIRECT_URI || window.location.origin
      }/login?logout=true&forceReLogin=true`;
      
      // ✅ Step 7: Redirect logout via MSAL (clears Microsoft session too)
      const account = getAccount();
      if (account) {
        await msalInstance.logoutRedirect({
          account,
          postLogoutRedirectUri,
        });
      } else {
        // Fallback if no account is found
        await msalInstance.clearCache();
        window.location.href = postLogoutRedirectUri;
      }
      
    } catch (error) {
      console.error('[Logout] ❌ Error during logout:', error);
      toast.error("Error during logout");
      
      // Fallback navigation on error
      try {
        await msalInstance.clearCache();
        window.location.href = '/login?logoutError=true';
      } catch (fallbackError) {
        console.error('[Logout] ❌ Fallback error:', fallbackError);
        if (navigateToLogin) {
          navigateToLogin();
        } else {
          window.location.href = '/login';
        }
      }
    }
  };

  const verifyStaffId = (staffId: string) => {
    const staffIdEntry = staffIds.find(id => id.customId === staffId);
    if (staffIdEntry) {
      return {
        isValid: true,
        staffInfo: {
          name: staffIdEntry.name,
          role: staffIdEntry.role as UserRole,
          region: staffIdEntry.region,
          district: staffIdEntry.district,
        },
      };
    }
    return { isValid: false };
  };

  const addStaffId = async (entry: Omit<StaffIdEntry, "id"> & { customId?: string }) => {
    try {
      const newStaffId = await azureADApiService.createStaffId(entry);
      setStaffIds(prev => [...prev, newStaffId]);
      toast.success("Staff ID added successfully");
      return newStaffId.id;
    } catch (error) {
      console.error('Error adding staff ID:', error);
      toast.error("Error adding staff ID");
      throw error;
    }
  };

  const updateStaffId = async (id: string, entry: Omit<StaffIdEntry, "id">) => {
    try {
      await azureADApiService.updateStaffId(id, entry);
      setStaffIds(prev => prev.map(staffId => 
        staffId.id === id ? { ...staffId, ...entry } : staffId
      ));
      toast.success("Staff ID updated successfully");
    } catch (error) {
      console.error('Error updating staff ID:', error);
      toast.error("Error updating staff ID");
      throw error;
    }
  };

  const deleteStaffId = async (id: string) => {
    try {
      await azureADApiService.deleteStaffId(id);
      setStaffIds(prev => prev.filter(staffId => staffId.id !== id));
      toast.success("Staff ID deleted successfully");
    } catch (error) {
      console.error('Error deleting staff ID:', error);
      toast.error("Error deleting staff ID");
      throw error;
    }
  };

  const addUser = async (userData: Omit<User, "id">): Promise<string> => {
    try {
      const newUser = await azureADApiService.createUser(userData);
      setUsers(prev => [...prev, newUser]);
      toast.success("User added successfully");
      return newUser.id;
    } catch (error) {
      console.error('Error adding user:', error);
      toast.error("Error adding user");
      throw error;
    }
  };

  const updateUser = async (id: string, userData: Partial<User>): Promise<void> => {
    try {
      await azureADApiService.updateUser(id, userData);
      setUsers(prev => prev.map(user => 
        user.id === id ? { ...user, ...userData } : user
      ));
      if (user?.id === id) {
        setUser(prev => prev ? { ...prev, ...userData } : null);
      }
      toast.success("User updated successfully");
    } catch (error) {
      console.error('Error updating user:', error);
      toast.error("Error updating user");
      throw error;
    }
  };

  const deleteUser = async (id: string): Promise<void> => {
    try {
      await azureADApiService.deleteUser(id);
      setUsers(prev => prev.filter(user => user.id !== id));
      if (user?.id === id) {
        setUser(null);
      }
      toast.success("User deleted successfully");
    } catch (error) {
      console.error('Error deleting user:', error);
      toast.error("Error deleting user");
      throw error;
    }
  };

  const toggleUserStatus = async (id: string, disabled: boolean): Promise<void> => {
    try {
      await azureADApiService.updateUser(id, { disabled });
      setUsers(prev => prev.map(user => 
        user.id === id ? { ...user, disabled } : user
      ));
      if (user?.id === id) {
        setUser(prev => prev ? { ...prev, disabled } : null);
      }
      toast.success(`User ${disabled ? 'disabled' : 'enabled'} successfully`);
    } catch (error) {
      console.error('Error toggling user status:', error);
      toast.error("Error updating user status");
      throw error;
    }
  };

  const value: AzureADAuthContextType = {
    user,
    loading,
    login,
    logout,
    isAuthenticated: !!user,
    users,
    setUsers,
    setUser,
    addUser,
    updateUser,
    deleteUser,
    toggleUserStatus,
    verifyStaffId,
    staffIds,
    setStaffIds,
    addStaffId,
    updateStaffId,
    deleteStaffId,
  };

  return (
    <AzureADAuthContext.Provider value={value}>
      {children}
    </AzureADAuthContext.Provider>
  );
};

export const useAzureADAuth = () => {
  const context = useContext(AzureADAuthContext);
  if (context === undefined) {
    throw new Error('useAzureADAuth must be used within an AzureADAuthProvider');
  }
  return context;
}; 