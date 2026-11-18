/** Shared mobile density. Minimum heights grow with content and the system font scale. */
export class UiLayout {
  static readonly page: number = 16;
  static readonly section: number = 12;
  static readonly card: number = 12;
  static readonly row: number = 48;
  static readonly richRow: number = 64;
  // Grid height does not resolve fp expressions consistently on the target runtime.
  static scale(fontScale: number): number { return Math.min(Math.max(fontScale, 1), 2); }
  static controlSlot(fontScale: number): number { return 20 * UiLayout.scale(fontScale) + 28; }
  static navigationControl(fontScale: number): number { return fontScale >= 1.45 ? 28 * Math.min(fontScale, 2) + 8 : 48; }
  static navigationBar(fontScale: number): number { return UiLayout.navigationControl(fontScale) + 8; }
}

/** Native scrolling containers create only the visible rows and a small cache. */
export class UiDataSource<T extends Object> implements IDataSource {
  private values: T[] = [];
  private listeners: DataChangeListener[] = [];
  totalCount(): number { return this.values.length; }
  getData(index: number): T { return this.values[index]; }
  registerDataChangeListener(listener: DataChangeListener): void { if (this.listeners.indexOf(listener) < 0) this.listeners.push(listener); }
  unregisterDataChangeListener(listener: DataChangeListener): void { this.listeners = this.listeners.filter((value: DataChangeListener) => value !== listener); }
  replace(values: T[]): void { this.values = values; this.listeners.forEach((listener: DataChangeListener) => listener.onDataReloaded()); }
}

/** Single-action text rows. Keep nested actions outside this modifier's target. */
export class CompactRow implements AttributeModifier<CommonAttribute> {
  applyNormalAttribute(instance: CommonAttribute): void {
    instance.constraintSize({ minHeight: UiLayout.row }).padding({ left: UiLayout.card, right: UiLayout.card, top: 6, bottom: 6 });
  }
}
