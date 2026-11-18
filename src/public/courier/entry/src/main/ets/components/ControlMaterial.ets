import { Theme } from './Theme';
import { UiLayout } from './UiLayout';

/** Lightweight sheen for controls; no per-button backdrop blur. */
export class ControlSurface implements AttributeModifier<CommonAttribute> {
  private theme: Theme;
  private radius: number;
  constructor(theme: Theme, radius: number = 12) { this.theme = theme; this.radius = radius; }
  applyNormalAttribute(node: CommonAttribute): void {
    node.linearGradient({ angle: 180, colors: [['#14FFFFFF', 0], ['#00FFFFFF', 0.48], ['#08000000', 1]] })
      .border({ width: 0.75, radius: this.radius,
        color: { top: this.theme.glassEdge, left: this.theme.border, right: this.theme.border, bottom: this.theme.border } })
      .shadow({ radius: 6, offsetX: 0, offsetY: 2, color: this.theme.shadow });
  }
}

/** A 36 vp visual surface inside a 48 vp vertical interaction slot. */
export class ActionMaterial implements AttributeModifier<ButtonAttribute> {
  private theme: Theme;
  private horizontalPadding: number;
  private fontScale: number;
  constructor(theme: Theme, horizontalPadding: number = 14, fontScale: number = 1) {
    this.theme = theme; this.horizontalPadding = horizontalPadding; this.fontScale = UiLayout.scale(fontScale);
  }
  applyNormalAttribute(node: ButtonAttribute): void {
    node.type(ButtonType.Normal).fontSize(13).fontWeight(FontWeight.Medium)
      .height(20 * this.fontScale + 16).constraintSize({ minHeight: 36, minWidth: 64 })
      .padding({ left: this.horizontalPadding, right: this.horizontalPadding, top: 0, bottom: 0 }).margin({ top: 6, bottom: 6 })
      .responseRegion([{ x: 0, y: -6, width: '100%', height: '100%' },
        { x: 0, y: 6, width: '100%', height: '100%' }]).stateEffect(true);
    new ControlSurface(this.theme).applyNormalAttribute(node);
  }
}

/** Reserved for small floating surfaces; long lists retain ordinary surfaces. */
export class FrostedSurface implements AttributeModifier<CommonAttribute> {
  private theme: Theme;
  private radius: number;
  constructor(theme: Theme, radius: number = 24) { this.theme = theme; this.radius = radius; }
  applyNormalAttribute(node: CommonAttribute): void {
    node.backgroundColor(Color.Transparent)
      .backgroundEffect({ radius: 20, saturation: 1.12, color: this.theme.frosted,
        policy: BlurStyleActivePolicy.FOLLOWS_WINDOW_ACTIVE_STATE, inactiveColor: this.theme.surface })
      .border({ width: 0.75, color: this.theme.glassEdge, radius: this.radius });
  }
}
