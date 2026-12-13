import { create } from "zustand";

export const SIDEBAR_DEFAULT = 264;
export const SIDEBAR_MIN = 170;
export const SIDEBAR_MAX = 640;

export type SidebarView = "explorer" | "search" | "outline";

export interface LayoutState {
  sidebarVisible: boolean;
  sidebarWidth: number;
  sidebarView: SidebarView;
  zen: boolean;
  zoom: number;
}

export const DEFAULT_LAYOUT: LayoutState = {
  sidebarVisible: true,
  sidebarWidth: SIDEBAR_DEFAULT,
  sidebarView: "explorer",
  zen: false,
  zoom: 1,
};

export const useLayout = create<LayoutState>(() => DEFAULT_LAYOUT);

export function restoreLayout(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const r = raw as Partial<Record<keyof LayoutState, unknown>>;
  useLayout.setState({
    sidebarVisible: typeof r.sidebarVisible === "boolean" ? r.sidebarVisible : DEFAULT_LAYOUT.sidebarVisible,
    sidebarWidth:
      typeof r.sidebarWidth === "number" ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, r.sidebarWidth)) : SIDEBAR_DEFAULT,
    zoom: typeof r.zoom === "number" ? clampZoom(r.zoom) : 1,
    zen: false,
  });
}

export function clampZoom(z: number): number {
  return Math.round(Math.min(2, Math.max(0.6, z)) * 100) / 100;
}

export function toggleSidebar(): void {
  useLayout.setState((s) => ({ sidebarVisible: !s.sidebarVisible, zen: false }));
}

export function showSidebar(view: SidebarView): void {
  useLayout.setState({ sidebarVisible: true, sidebarView: view, zen: false });
}

export function toggleZen(): void {
  useLayout.setState((s) => ({ zen: !s.zen }));
}
