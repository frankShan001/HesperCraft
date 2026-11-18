import { Theme } from '../Theme';
import { UiLayout } from '../UiLayout';
import { WorkspaceItem, taskStatus, localEventTime } from '../../model/Workspace';
import { taskKindLabel, taskTriggerLabel } from '../../model/TaskRecords';

@Component
export struct TaskRecordRow {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop task: WorkspaceItem = {};
  onSelect: (task: WorkspaceItem) => void = () => {};
  build() {
    Row({ space: 12 }) {
      Column({ space: 3 }) {
        Text(this.task.title || taskKindLabel(this.task.kind)).fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor(this.theme.ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        Text(taskKindLabel(this.task.kind) + ' · ' + taskTriggerLabel(this.task.trigger) + ' · ' + localEventTime(this.task.createdAt))
          .fontSize(11).fontColor(this.theme.secondary).width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Row({ space: 6 }) {
        Text(taskStatus(this.task)).fontSize(12)
          .fontColor(this.task.state === 'succeeded' ? this.theme.green : this.task.state === 'failed' ? this.theme.red : this.theme.blue)
          .maxLines(2).constraintSize({ maxWidth: 96 })
        Text('›').fontSize(24).fontColor(this.theme.faint)
      }
    }.width('100%').constraintSize({ minHeight: UiLayout.richRow }).padding({ left: UiLayout.card, right: UiLayout.card, top: 8, bottom: 8 }).backgroundColor(this.theme.surface)
      .borderRadius(12).onClick(() => this.onSelect(this.task)).id('task-record-' + (this.task.taskId || ''))
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText((this.task.title || '云端操作') + '，' + taskStatus(this.task) + '，查看详情')
  }
}
