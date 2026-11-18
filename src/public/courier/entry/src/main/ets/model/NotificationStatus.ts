export interface NotificationStatusText {
  local: string;
  remote: string;
  connection: string;
  code: string;
}

export interface NotificationQueueStatus { pending?: number; dead?: number; }
export function notificationQueueSummary(value: NotificationQueueStatus): string {
  if (typeof value.pending !== 'number' || typeof value.dead !== 'number' ||
    !Number.isInteger(value.pending) || !Number.isInteger(value.dead) ||
    value.pending < 0 || value.dead < 0 || value.pending + value.dead > 1000) return '';
  return '云端待处理 ' + value.pending.toString() + ' 条，未成功 ' + value.dead.toString() +
    ' 条。此为发送队列记录，不代表手机已收取。';
}

/** Presentation only: registration is not evidence of delivery. */
export function notificationStatus(enabled: boolean, connected: boolean, unregisterPending: boolean,
  rawCode: string): NotificationStatusText {
  const code: string = /^(E|PUSH)_[A-Z0-9_]{1,60}$/.test(rawCode) ? rawCode : 'E_PUSH_UNAVAILABLE';
  const local: string = enabled ?
    '站内通知在任务状态同步后保存；连接时可尝试显示系统通知，显示还取决于系统权限。' :
    '站内通知在任务状态同步后仍可查看；本应用的系统通知已关闭。';
  const connection: string = connected ? '工作室已连接；离线期间的状态以重新同步结果为准。' :
    '工作室未连接，任务和通知状态待连接后同步。';
  let remote: string = '';
  if (unregisterPending) remote = '离线推送的关闭请求尚未同步；连接工作室后重新同步。';
  else if (!enabled) remote = '本应用未启用华为离线推送。';
  else if (code === 'PUSH_REGISTERED') remote = '华为离线推送已具备尝试条件，实际送达仍需验证。';
  else if (code === 'PUSH_DISABLED') remote = '本机尚未启用离线推送；点击“重新同步远程通知”启用并检查。';
  else if (code === 'E_PUSH_DISABLED') remote = '工作室尚未启用华为离线推送；请在工作室管理端检查推送配置。';
  else if (code === 'E_PUSH_STATE_DIVERGED') remote = '工作室任务与通知记录不一致，离线推送已暂停。请由工作室管理者按完整备份恢复一致状态；不要单独删除通知记录。';
  else if (code === 'E_PUSH_CONFIG_MISSING' || code === 'E_PUSH_SERVICE_ACCOUNT' || code === 'E_PUSH_CONFIG_PATH')
    remote = '工作室尚未配置可用的推送服务账号；请在工作室管理端检查推送配置。';
  else if (code === 'E_PUSH_CONFIG_INVALID' || code === 'E_PUSH_AUTH_OR_RIGHTS' || code === 'E_PUSH_RIGHTS')
    remote = '华为推送配置或权益尚未确认；请在工作室管理端核对服务账号和推送权益。';
  else if (code === 'E_PUSH_TOKEN' || code === 'E_PUSH_TOKEN_FORMAT' || code === 'E_PUSH_TOKEN_INVALID' ||
    code === 'E_PUSH_TOKEN_REVOKED' || code === 'E_PUSH_TOKEN_NOT_REGISTERED' || code === 'E_PUSH_TOKEN_LISTENER')
    remote = '手机推送令牌暂不可用；检查网络及通知权限后重新同步。';
  else if (code === 'E_PUSH_NOTIFICATION_PERMISSION') remote = '系统通知权限未开启；请在系统设置中允许通知后重新同步。';
  else if (code === 'E_PUSH_IDENTITY')
    remote = '华为未通过当前应用的身份验证；请在工作室管理端核对原长庚开物的应用身份、Push 开通状态及对应 Profile，保留原包名和签名。';
  else if (code === 'E_PUSH_DEVICE_UNSUPPORTED' || code === 'E_PUSH_REGION')
    remote = '当前设备或应用身份暂无法使用华为离线推送；请核对设备与应用的推送支持情况。';
  else if (code === 'PUSH_TOKEN_AVAILABLE' || code === 'E_PUSH_REGISTER_WAIT' || code === 'E_PUSH_REGISTER_SEND' ||
    code === 'E_PUSH_NETWORK' || code === 'E_PUSH_TRANSPORT' || code === 'E_PUSH_TRANSIENT' || code === 'E_WORKSPACE_OFFLINE')
    remote = '华为离线推送尚未同步完成；请检查网络和工作室连接后重新同步。';
  else if (code === 'PUSH_NOT_INITIALIZED') remote = '华为离线推送尚未初始化；请稍后重新同步。';
  else if (code === 'PUSH_CONFIGURED_UNVERIFIED') remote = '华为离线推送已配置，实际送达尚未验证。';
  else remote = '华为离线推送暂不可用；请检查工作室配置和手机通知权限后重新同步。';
  return { local, remote, connection, code };
}
