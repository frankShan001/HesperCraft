export interface MentionApp { appId?: string; name?: string; title?: string; }

/** Return a newly typed @ at a message boundary, never a pasted token. */
export function mentionTrigger(before: string, after: string): number {
  if (after.length !== before.length + 1) return -1;
  let index = 0;
  while (index < before.length && before[index] === after[index]) index++;
  if (after[index] !== '@' || before.slice(index) !== after.slice(index + 1)) return -1;
  const previous = index ? after[index - 1] : '';
  const following = after[index + 1] || '';
  if (previous && !/[\s\u3000\u3400-\u9fff，。！？：；（(“「]/.test(previous)) return -1;
  if (following && !/[\s\u3000\u3400-\u9fff，。！？：；）)“”「」]/.test(following)) return -1;
  const prefix = after.slice(0, index);
  if ((prefix.match(/```/g) || []).length % 2 !== 0) return -1;
  const line = prefix.slice(prefix.lastIndexOf('\n') + 1);
  if ((line.match(/`/g) || []).length % 2 !== 0 || /[=;{}]/.test(line)) return -1;
  return index;
}

export function removeMentionTrigger(text: string, index: number): string {
  return index >= 0 && text[index] === '@' ? text.slice(0, index) + text.slice(index + 1) : text;
}

export function appMentionMatches(app: MentionApp, query: string): boolean {
  const term = query.trim().toLocaleLowerCase();
  return !!app.appId && (!term || (app.name || app.title || '').toLocaleLowerCase().includes(term) || app.appId.toLocaleLowerCase().includes(term));
}
