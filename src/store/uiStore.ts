import { create } from 'zustand';
import type { AppRole } from '@/lib/auth/routePermissions';

export interface UIState {
  isLeftSidebarOpen: boolean;
  isFullAdmin: boolean;
  userRole: AppRole | null;
  isApprovedUser: boolean;
  toggleLeftSidebar: () => void;
  setLeftSidebar: (isOpen: boolean) => void;
  setIsFullAdmin: (isFullAdmin: boolean) => void;
  setUserAuthState: (role: AppRole | null, isApproved: boolean) => void;
}

export const useUIStore = create<UIState>((set) => ({
  isLeftSidebarOpen: true,
  isFullAdmin: false,
  userRole: null,
  isApprovedUser: false,
  toggleLeftSidebar: () => set((state) => ({ isLeftSidebarOpen: !state.isLeftSidebarOpen })),
  setLeftSidebar: (isOpen) => set({ isLeftSidebarOpen: isOpen }),
  setIsFullAdmin: (isFullAdmin) => set({ isFullAdmin }),
  setUserAuthState: (role, isApproved) =>
    set({
      userRole: role,
      isApprovedUser: isApproved,
      isFullAdmin: role === 'admin',
    }),
}));
