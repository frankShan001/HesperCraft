import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { deviceInfo } from '@kit.BasicServicesKit';
import uiMaterial from '@ohos.arkui.uiMaterial';

/** Controls the bottom bar material preference; module metadata remains independent. */
export class NativeMaterialService {
  private static enabled: boolean = true;
  private static pending: Promise<boolean> = Promise.resolve(true);

  static available(): boolean {
    try {
      if (deviceInfo.sdkApiVersion < 26 || !uiMaterial.isImmersiveMaterialSupported()) return false;
      return uiMaterial.getMaterialInfo().state !== uiMaterial.MaterialState.DISABLE;
    } catch { return false; }
  }

  /** Invoke from the page's scoped UIContext after its container exists. */
  static refreshAvailability(): void {
    AppStorage.setOrCreate('courierImmersiveAvailable', NativeMaterialService.available());
  }

  /** Call only after available() returns true. */
  static tabMaterial(): uiMaterial.ImmersiveMaterial {
    return new uiMaterial.ImmersiveMaterial({ style: uiMaterial.ImmersiveStyle.THIN, interactive: true });
  }

  static async initialize(context: common.UIAbilityContext): Promise<void> {
    let saved: preferences.ValueType = true;
    try {
      const pref = await preferences.getPreferences(context, 'courier_appearance');
      saved = await pref.get('barImmersive', true);
    } catch { saved = true; }
    NativeMaterialService.enabled = saved !== false;
    AppStorage.setOrCreate('courierImmersiveEnabled', NativeMaterialService.enabled);
    // Ability initialization precedes the ArkUI container; capability APIs there
    // may report false. The page refreshes this inside its scoped UIContext.
    AppStorage.setOrCreate('courierImmersiveAvailable', false);
  }

  static setEnabled(context: common.UIAbilityContext, value: boolean): Promise<boolean> {
    const action = async (): Promise<boolean> => {
      if (typeof value !== 'boolean') return false;
      const previous = NativeMaterialService.enabled;
      if (value === previous) return true;
      try {
        const pref = await preferences.getPreferences(context, 'courier_appearance');
        await pref.put('barImmersive', value);
        await pref.flush();
        NativeMaterialService.enabled = value;
        AppStorage.setOrCreate('courierImmersiveEnabled', value);
        return true;
      } catch {
        try {
          const pref = await preferences.getPreferences(context, 'courier_appearance');
          await pref.put('barImmersive', previous);
          await pref.flush();
        } catch { /* Keep the in-memory value conservative when storage cannot recover. */ }
        NativeMaterialService.enabled = previous;
        AppStorage.setOrCreate('courierImmersiveEnabled', previous);
        return false;
      }
    };
    const result = NativeMaterialService.pending.then(action, action);
    NativeMaterialService.pending = result.catch(() => false);
    return result;
  }

  /** Capability and configuration only; this is not a rendered-effect test. */
  static diagnostics(): string {
    let api: number = 0;
    try { api = deviceInfo.sdkApiVersion; }
    catch { return 'api=unknown;support=unknown;state=unknown;type=unknown;globalLevel=unknown'; }
    if (api < 26) return 'api=' + api + ';support=false;state=unavailable;type=unavailable;globalLevel=unavailable';
    try {
      const supported = uiMaterial.isImmersiveMaterialSupported();
      const info: uiMaterial.MaterialInfo = uiMaterial.getMaterialInfo();
      const level = uiMaterial.getGlobalMaterialLevel();
      const state = info.state === uiMaterial.MaterialState.ENABLE ? 'enable' :
        info.state === uiMaterial.MaterialState.DISABLE ? 'disable' : 'default';
      const type = info.type === uiMaterial.MaterialType.IMMERSIVE ? 'immersive' : 'other';
      const globalLevel = level === uiMaterial.MaterialLevel.EXQUISITE ? 'exquisite' :
        level === uiMaterial.MaterialLevel.GENTLE ? 'gentle' :
          level === uiMaterial.MaterialLevel.SMOOTH ? 'smooth' : 'unknown';
      return 'api=' + api + ';support=' + supported + ';state=' + state + ';type=' + type +
        ';globalLevel=' + globalLevel;
    } catch {
      return 'api=' + api + ';support=unknown;state=unknown;type=unknown;globalLevel=unknown';
    }
  }
}
