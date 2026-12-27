import { create } from 'zustand';

export interface UIState {
  isLeftSidebarOpen: boolean;
  isFullAdmin: boolean;
  toggleLeftSidebar: () => void;
  setLeftSidebar: (isOpen: boolean) => void;
  setIsFullAdmin: (isFullAdmin: boolean) => void;
}

export const useUIStore = create<UIState>((set) => ({
  isLeftSidebarOpen: true,
  isFullAdmin: false,
  toggleLeftSidebar: () => set((state) => ({ isLeftSidebarOpen: !state.isLeftSidebarOpen })),
  setLeftSidebar: (isOpen) => set({ isLeftSidebarOpen: isOpen }),
  setIsFullAdmin: (isFullAdmin) => set({ isFullAdmin }),
}));
