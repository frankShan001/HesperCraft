import { UIAbility, Want, AbilityConstant } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { Lab } from '../service/Lab';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void { this.handle(want); }
  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void { this.handle(want); }
  private async handle(want: Want): Promise<void> {
    const lab = Lab.shared();
    await lab.initialize(this.context);
    const action = want.parameters?.['labAction'];
    const request = want.parameters?.['labRequest'];
    if (typeof request !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(request)) return;
    if (action === 'startTaskKeeping') await lab.start(this.context, true);
    else if (action === 'stop') await lab.stop(this.context);
    else if (action !== 'snapshot') return;
    await lab.complete(this.context, action as string, request as string);
  }
  onWindowStageCreate(stage: window.WindowStage): void {
    Lab.shared().initialize(this.context);
    stage.loadContent('pages/Index');
  }
  onForeground(): void { Lab.shared().event(this.context, '前台'); }
  onBackground(): void { Lab.shared().event(this.context, '后台'); }
  onDestroy(): void { Lab.shared().event(this.context, '销毁'); }
}
