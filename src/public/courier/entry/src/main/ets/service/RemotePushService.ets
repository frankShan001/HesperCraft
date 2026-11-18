import { common, UIAbility } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { notificationManager } from '@kit.NotificationKit';
import { pushService } from '@kit.PushKit';
import { BusinessError } from '@kit.BasicServicesKit';

const PREFERENCES_NAME = 'courier_remote_push';
const TOKEN_PATTERN: RegExp = /^[\x21-\x7e]{40,512}$/;

function pushErrorCode(error: Object): string {
  const code = (error as BusinessError).code;
  if (code === 1000900012) return 'E_PUSH_RIGHTS';
  if (code === 1000900010) return 'E_PUSH_IDENTITY';
  if (code === 1000900013) return 'E_PUSH_REGION';
  if (code === 1000900014) return 'E_PUSH_DEVICE_UNSUPPORTED';
  if (code === 1000900011 || code === 1000900008) return 'E_PUSH_NETWORK';
  return 'E_PUSH_TOKEN';
}

/** Push Token bridge. Registration is performed by the authenticated Courier RPC caller. */
export class RemotePushService {
  private static shared: RemotePushService = new RemotePushService();
  static getShared(): RemotePushService { return RemotePushService.shared; }

  private context: common.UIAbilityContext | undefined;
  private ability: UIAbility | undefined;
  private onToken: ((token: string) => void) | undefined;
  private enabled: boolean = false;
  private subscribed: boolean = false;
  private code: string = 'PUSH_NOT_INITIALIZED';
  private tokenUpdateCallback: (token: string) => void = (token: string): void => {
    if (this.enabled) this.deliverToken(token);
  };

  attachAbility(ability: UIAbility): void {
    this.ability = ability;
  }

  detachAbility(ability: UIAbility): void {
    if (this.ability !== ability) return;
    this.unsubscribe();
    this.ability = undefined;
  }

  async initialize(context: common.UIAbilityContext, onToken: (token: string) => void): Promise<string> {
    this.context = context;
    this.onToken = onToken;
    try {
      const pref = await preferences.getPreferences(context, PREFERENCES_NAME);
      this.enabled = (await pref.get('enabled', false)) as boolean === true;
    } catch {
      this.enabled = false;
      this.code = 'E_PUSH_PREFERENCE_READ';
      return this.code;
    }
    if (!this.enabled) { this.code = 'PUSH_DISABLED'; return this.code; }
    return await this.refresh();
  }

  status(): string { return this.code; }

  async enable(): Promise<string> {
    if (!this.context) return 'PUSH_NOT_INITIALIZED';
    try {
      if (!(await notificationManager.isNotificationEnabled())) {
        this.code = 'E_PUSH_NOTIFICATION_PERMISSION';
        return this.code;
      }
      const pref = await preferences.getPreferences(this.context, PREFERENCES_NAME);
      await pref.put('enabled', true); await pref.flush();
      this.enabled = true;
    } catch { this.code = 'E_PUSH_PREFERENCE_WRITE'; return this.code; }
    return await this.refresh();
  }

  async refresh(): Promise<string> {
    if (!this.context) return 'PUSH_NOT_INITIALIZED';
    if (!this.enabled) { this.code = 'PUSH_DISABLED'; return this.code; }
    try {
      if (!(await notificationManager.isNotificationEnabled())) {
        this.unsubscribe();
        this.code = 'E_PUSH_NOTIFICATION_PERMISSION';
        return this.code;
      }
    } catch { this.code = 'E_PUSH_NOTIFICATION_PERMISSION'; return this.code; }
    this.subscribe();
    try {
      const token = await pushService.getToken();
      this.deliverToken(token);
      return this.code;
    } catch (error) {
      this.code = pushErrorCode(error as Object);
      return this.code;
    }
  }

  async disable(): Promise<string> {
    if (!this.context) return 'PUSH_NOT_INITIALIZED';
    let saved = true;
    try {
      const pref = await preferences.getPreferences(this.context, PREFERENCES_NAME);
      await pref.put('enabled', false); await pref.flush();
    } catch { saved = false; }
    this.enabled = false;
    this.unsubscribe();
    // Push Kit advises against unnecessary deleteToken(); the server must unregister this scope.
    this.code = saved ? 'PUSH_DISABLED' : 'E_PUSH_PREFERENCE_WRITE';
    return this.code;
  }

  private subscribe(): void {
    if (this.subscribed || !this.ability || !this.enabled) return;
    try {
      pushService.on('tokenUpdate', this.ability, this.tokenUpdateCallback);
      this.subscribed = true;
    } catch { this.code = 'E_PUSH_TOKEN_LISTENER'; }
  }

  private unsubscribe(): void {
    if (!this.subscribed) return;
    try { pushService.off('tokenUpdate', this.tokenUpdateCallback); }
    catch { this.code = 'E_PUSH_TOKEN_LISTENER'; }
    this.subscribed = false;
  }

  private deliverToken(token: string): void {
    if (!this.enabled || typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
      this.code = 'E_PUSH_TOKEN_FORMAT';
      return;
    }
    // Token is never returned through status or written to preferences/logs.
    try {
      if (!this.onToken) { this.code = 'E_PUSH_REGISTER_CALLBACK'; return; }
      this.onToken(token);
      this.code = 'PUSH_TOKEN_AVAILABLE';
    } catch { this.code = 'E_PUSH_REGISTER_CALLBACK'; }
  }
}
