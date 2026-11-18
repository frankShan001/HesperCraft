const NATIVE_ROUTES: number[] = [2, 1, 0, 4];

export function routeForNativeTab(index: number): number | undefined {
  return NATIVE_ROUTES[index];
}

export function nativeIndexForRoute(currentTab: number, tasksReturnTab: number): number {
  const route = currentTab === 3 ? tasksReturnTab : currentTab;
  const index = NATIVE_ROUTES.indexOf(route);
  return index >= 0 ? index : 3;
}

export function shouldOpenPrimaryTab(currentTab: number, route: number, childDepth: number,
                                     showOnboarding: boolean, showConnection: boolean,
                                     settingsSection: string): boolean {
  return currentTab !== route || childDepth > 0 || showOnboarding ||
    (route === 4 && (showConnection || settingsSection.length > 0));
}
