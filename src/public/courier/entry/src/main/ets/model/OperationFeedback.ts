export interface OperationFeedback { message: string; code: string; }

/** Keep a recoverable explanation visible; technical identifiers belong in details. */
export function operationFeedback(value: string): OperationFeedback {
  const text = value.trim();
  const match = /^(E_[A-Z0-9_]+)(?:\s*[：:]\s*|$)/.exec(text);
  if (!match) return { message: text, code: '' };
  const code = match[1];
  const explanation = text.slice(match[0].length).trim();
  if (explanation) return { message: explanation, code };
  if (/DRAFT|HISTORY_SAVE|PREFERENCE|STORAGE/.test(code))
    return { message: '本机记录尚未保存。当前输入仍保留，请检查设备空间后重试。', code };
  if (/TIMEOUT|OFFLINE|UNAVAILABLE|CONNECT/.test(code))
    return { message: '暂时未能取得结果。请检查连接后刷新；已经提交的操作请先核对状态，避免重复执行。', code };
  if (/CANCEL/.test(code)) return { message: '操作已取消。', code };
  if (/SOURCE|EXPORT|DOWNLOAD/.test(code))
    return { message: '未能完成源码或文件操作。已有应用保留，请回到详情核对状态后重试。', code };
  if (/LIMIT|QUOTA/.test(code)) return { message: '已达到当前数量或空间限制。请清理不再需要的内容后重试。', code };
  if (/AUTH|CREDENTIAL|PERMISSION/.test(code))
    return { message: '当前授权不可用。请在配置管理检查对应账号，恢复后再试。', code };
  return { message: '操作结果尚未确认。请刷新对应页面核对状态，再决定是否重试。', code };
}
