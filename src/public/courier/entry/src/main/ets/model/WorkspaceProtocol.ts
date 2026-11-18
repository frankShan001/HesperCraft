/** Both directions must accept exactly the same bounded workspace operation names. */
export function validWorkspaceOperation(op: string): boolean {
  return typeof op === 'string' && /^(conversation|sessions|tasks|apps|source|catalog|projects|environment|courier|notifications|assistant|attachments|packages|repositories|devices)\.[a-zA-Z]{1,32}$/.test(op);
}

export function validActionErrorTarget(action: string, requestId?: string, taskId?: string): boolean {
  const validId = (value: string | undefined): boolean => typeof value === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
  if (action === 'resume') return validId(taskId) && requestId === undefined;
  if (action === 'chat' || action === 'improve') return validId(requestId) && taskId === undefined;
  return false;
}
