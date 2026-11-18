import { AbilityConstant, Configuration, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { TunnelService } from '../service/TunnelService';
import { AppearanceService } from '../service/AppearanceService';
import { NotificationTarget, notificationLaunchTarget } from '../model/NotificationInbox';
import { gitAuthorizationReturnId } from '../model/GitRepository';
import { RemotePushService } from '../service/RemotePushService';

const DOMAIN = 0x0000;
const TAG = 'HDC_COURIER';

export default class EntryAbility extends UIAbility {
  private stageWindow?: window.Window;
  private readonly updateKeyboard = (height: number): void => {
    AppStorage.setOrCreate('courierKeyboardVisible', height > 0);
  };

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    AppStorage.setOrCreate('courierFontScale', this.context.config.fontSizeScale || 1);
    hilog.info(DOMAIN, TAG, 'Ability onCreate');
    RemotePushService.getShared().attachAbility(this);
    this.captureTarget(want);
  }
  onConfigurationUpdate(config: Configuration): void {
    AppStorage.setOrCreate('courierFontScale', config.fontSizeScale || this.context.config.fontSizeScale || 1);
  }
  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void { this.captureTarget(want); }
  private captureTarget(want: Want): void {
    const gitRequest = gitAuthorizationReturnId(want.uri || '');
    if (gitRequest) { hilog.info(DOMAIN, TAG, 'Git authorization return received'); AppStorage.setOrCreate('courierGitAuthorizationReturn', gitRequest); return; }
    const kind = want.parameters?.['courierTargetKind'];
    let target: NotificationTarget | undefined;
    if (kind === 'session') target = { kind: 'session', sessionId: want.parameters?.['courierSessionId'] as string,
      taskId: want.parameters?.['courierTaskId'] as string | undefined };
    else if (kind === 'task') target = { kind: 'task', taskId: want.parameters?.['courierTaskId'] as string };
    else if (kind === 'app') target = { kind: 'app', appId: want.parameters?.['courierAppId'] as string,
      taskId: want.parameters?.['courierTaskId'] as string | undefined };
    else if (kind === 'settings') target = { kind: 'settings', section: want.parameters?.['courierSettingsSection'] as string };
    const noticeId = want.parameters?.['courierNoticeId'];
    const launchTarget = target ? notificationLaunchTarget(target, noticeId) : undefined;
    if (launchTarget) {
      AppStorage.setOrCreate('courierLaunchTarget', JSON.stringify(launchTarget));
      return;
    }
    // Notification taps issued by earlier Courier versions remain usable after upgrade.
    const taskId = want.parameters?.['taskId'];
    const sessionId = want.parameters?.['sessionId'];
    if (typeof taskId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskId)) {
      AppStorage.setOrCreate('courierLaunchTask', taskId);
      if (typeof sessionId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sessionId))
        AppStorage.setOrCreate('courierLaunchSession', sessionId);
    }
  }

  onDestroy(): void {
    hilog.info(DOMAIN, TAG, 'Ability onDestroy');
    RemotePushService.getShared().detachAbility(this);
    TunnelService.getShared().noteAbilityDestroy(this.context);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    hilog.info(DOMAIN, TAG, 'Ability onWindowStageCreate');
    try {
      this.stageWindow = windowStage.getMainWindowSync();
      this.stageWindow.on('keyboardHeightChange', this.updateKeyboard);
    } catch { hilog.warn(DOMAIN, TAG, 'Keyboard height observer unavailable'); }
    void this.prepareAppearanceAndLoad(windowStage);
  }

  private async prepareAppearanceAndLoad(windowStage: window.WindowStage): Promise<void> {
    try { await AppearanceService.getShared().initialize(this.context, windowStage); }
    catch { hilog.warn(DOMAIN, TAG, 'Appearance initialization failed'); }
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'Failed to load content. Cause: %{public}s', JSON.stringify(err) ?? '');
        return;
      }
      void AppearanceService.getShared().afterPageLoaded();
      hilog.info(DOMAIN, TAG, 'Succeeded in loading content.');
    });
  }

  onWindowStageDestroy(): void {
    try { this.stageWindow?.off('keyboardHeightChange', this.updateKeyboard); } catch {}
    this.stageWindow = undefined;
    this.updateKeyboard(0);
    hilog.info(DOMAIN, TAG, 'Ability onWindowStageDestroy');
  }

  onForeground(): void {
    AppStorage.setOrCreate('courierForeground', true);
    hilog.info(DOMAIN, TAG, 'Ability onForeground');
    TunnelService.getShared().noteAbilityForeground(this.context);
  }

  onBackground(): void {
    AppStorage.setOrCreate('courierForeground', false);
    hilog.info(DOMAIN, TAG, 'Ability onBackground');
    TunnelService.getShared().noteAbilityBackground(this.context);
  }
}
