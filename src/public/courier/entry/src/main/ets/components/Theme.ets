/** Resource tokens for the selected app appearance. */
@Observed
export class Theme {
  mode: string;
  canvas: Resource;
  surface: Resource;
  ink: Resource;
  secondary: Resource;
  faint: Resource;
  blue: Resource;
  blueTint: Resource;
  green: Resource;
  greenTint: Resource;
  amber: Resource;
  amberTint: Resource;
  border: Resource;
  red: Resource;
  glass: Resource;
  frosted: Resource;
  glassEdge: Resource;
  glowTop: Resource;
  glowBottom: Resource;
  shadow: Resource;

  constructor(mode: string = 'anime') {
    this.mode = mode;
    if (mode === 'anime') {
      this.canvas = $r('app.color.anime_canvas');
      this.surface = $r('app.color.anime_surface');
      this.ink = $r('app.color.anime_ink');
      this.secondary = $r('app.color.anime_secondary');
      this.faint = $r('app.color.anime_faint');
      this.blue = $r('app.color.anime_blue');
      this.blueTint = $r('app.color.anime_blue_tint');
      this.green = $r('app.color.anime_green');
      this.greenTint = $r('app.color.anime_green_tint');
      this.amber = $r('app.color.anime_amber');
      this.amberTint = $r('app.color.anime_amber_tint');
      this.border = $r('app.color.anime_border');
      this.red = $r('app.color.anime_red');
      this.glass = $r('app.color.anime_glass');
      this.frosted = $r('app.color.anime_frosted');
      this.glassEdge = $r('app.color.anime_glass_edge');
      this.glowTop = $r('app.color.anime_glow_top');
      this.glowBottom = $r('app.color.anime_glow_bottom');
      this.shadow = $r('app.color.anime_shadow');
    } else if (mode === 'starry') {
      this.canvas = $r('app.color.starry_canvas');
      this.surface = $r('app.color.starry_surface');
      this.ink = $r('app.color.starry_ink');
      this.secondary = $r('app.color.starry_secondary');
      this.faint = $r('app.color.starry_faint');
      this.blue = $r('app.color.starry_blue');
      this.blueTint = $r('app.color.starry_blue_tint');
      this.green = $r('app.color.starry_green');
      this.greenTint = $r('app.color.starry_green_tint');
      this.amber = $r('app.color.starry_amber');
      this.amberTint = $r('app.color.starry_amber_tint');
      this.border = $r('app.color.starry_border');
      this.red = $r('app.color.starry_red');
      this.glass = $r('app.color.starry_glass');
      this.frosted = $r('app.color.starry_frosted');
      this.glassEdge = $r('app.color.starry_glass_edge');
      this.glowTop = $r('app.color.starry_glow_top');
      this.glowBottom = $r('app.color.starry_glow_bottom');
      this.shadow = $r('app.color.starry_shadow');
    } else {
      this.canvas = $r('app.color.theme_canvas');
      this.surface = $r('app.color.theme_surface');
      this.ink = $r('app.color.theme_ink');
      this.secondary = $r('app.color.theme_secondary');
      this.faint = $r('app.color.theme_faint');
      this.blue = $r('app.color.theme_blue');
      this.blueTint = $r('app.color.theme_blue_tint');
      this.green = $r('app.color.theme_green');
      this.greenTint = $r('app.color.theme_green_tint');
      this.amber = $r('app.color.theme_amber');
      this.amberTint = $r('app.color.theme_amber_tint');
      this.border = $r('app.color.theme_border');
      this.red = $r('app.color.theme_red');
      this.glass = $r('app.color.theme_glass');
      this.frosted = $r('app.color.theme_frosted');
      this.glassEdge = $r('app.color.theme_glass_edge');
      this.glowTop = $r('app.color.theme_glow_top');
      this.glowBottom = $r('app.color.theme_glow_bottom');
      this.shadow = $r('app.color.theme_shadow');
    }
  }
}
