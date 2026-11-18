import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { window } from '@kit.ArkUI';
import { Theme } from '../components/Theme';
import { NativeMaterialService } from './NativeMaterialService';

export type AppearanceMode = 'anime' | 'light' | 'dark' | 'starry';

/** App-owned appearance; an unset preference always means anime mode. */
export class AppearanceService {
  private static shared: AppearanceService = new AppearanceService();
  private context?: common.UIAbilityContext;
  private stage?: window.WindowStage;
  private mode: AppearanceMode = 'anime';
  private pending: Promise<boolean> = Promise.resolve(true);

  static getShared(): AppearanceService { return AppearanceService.shared; }
  getMode(): AppearanceMode { return this.mode; }

  async initialize(context: common.UIAbilityContext, stage: window.WindowStage): Promise<AppearanceMode> {
    this.context = context;
    this.stage = stage;
    let saved: preferences.ValueType = 'anime';
    try {
      const pref = await preferences.getPreferences(context, 'courier_appearance');
      saved = await pref.get('mode', 'anime');
    } catch { saved = 'anime'; }
    this.mode = saved === 'dark' || saved === 'light' || saved === 'starry' ? saved : 'anime';
    AppStorage.setOrCreate('courierAppearance', this.mode);
    AppStorage.setOrCreate('courierTheme', new Theme(this.mode));
    await NativeMaterialService.initialize(context);
    // The launch background and bars are light by default. The SDK also asks
    // callers to repeat setColorMode after loadContent; do that below.
    this.applyNativeMode(this.mode);
    await this.applySystemBars(this.mode);
    return this.mode;
  }

  async afterPageLoaded(): Promise<void> {
    this.applyNativeMode(this.mode);
    await this.applySystemBars(this.mode);
  }

  setMode(mode: AppearanceMode): Promise<boolean> {
    const action = async (): Promise<boolean> => {
      if ((mode !== 'anime' && mode !== 'light' && mode !== 'dark' && mode !== 'starry') || !this.context) return false;
      const previous = this.mode;
      if (mode === previous) return true;
      if (!this.applyNativeMode(mode)) return false;
      this.mode = mode;
      AppStorage.setOrCreate('courierAppearance', mode);
      AppStorage.setOrCreate('courierTheme', new Theme(mode));
      await this.applySystemBars(mode);
      try {
        const pref = await preferences.getPreferences(this.context, 'courier_appearance');
        await pref.put('mode', mode);
        await pref.flush();
        return true;
      } catch {
        this.mode = previous;
        this.applyNativeMode(previous);
        AppStorage.setOrCreate('courierAppearance', previous);
        AppStorage.setOrCreate('courierTheme', new Theme(previous));
        await this.applySystemBars(previous);
        return false;
      }
    };
    const result = this.pending.then(action, action);
    this.pending = result.catch(() => false);
    return result;
  }

  private applyNativeMode(mode: AppearanceMode): boolean {
    if (!this.context) return false;
    try {
      this.context.getApplicationContext().setColorMode(mode === 'dark' || mode === 'starry' ?
        ConfigurationConstant.ColorMode.COLOR_MODE_DARK : ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT);
      return true;
    } catch { return false; }
  }

  private async applySystemBars(mode: AppearanceMode): Promise<void> {
    if (!this.stage) return;
    try {
      const mainWindow: window.Window = await this.stage.getMainWindow();
      await mainWindow.setWindowSystemBarProperties(mode === 'starry' ? {
        statusBarColor: '#101C2D', statusBarContentColor: '#E6F0F1',
        navigationBarColor: '#192D3F', navigationBarContentColor: '#E6F0F1'
      } : mode === 'dark' ? {
        statusBarColor: '#10171E', statusBarContentColor: '#EAF0F4',
        navigationBarColor: '#19232D', navigationBarContentColor: '#EAF0F4'
      } : mode === 'anime' ? {
        statusBarColor: '#EDF7F1', statusBarContentColor: '#223C36',
        navigationBarColor: '#D8EEE7', navigationBarContentColor: '#223C36'
      } : {
        statusBarColor: '#F5F7F8', statusBarContentColor: '#172B35',
        navigationBarColor: '#FFFFFF', navigationBarContentColor: '#172B35'
      });
    } catch { /* The app colors still work when a window bar is unavailable. */ }
  }
}
