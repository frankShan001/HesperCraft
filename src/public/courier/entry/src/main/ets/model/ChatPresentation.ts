interface SessionPresentation { title?: string; name?: string; updatedAt?: string; createdAt?: string; at?: string; pinned?: boolean; seq?: number; }

function sessionTime(item: SessionPresentation): number {
  const time = Date.parse(item.updatedAt || item.createdAt || item.at || '');
  return Number.isFinite(time) ? time : 0;
}

export function compareSessions(a: SessionPresentation, b: SessionPresentation): number {
  return Number(b.pinned === true) - Number(a.pinned === true) ||
    sessionTime(b) - sessionTime(a) || (b.seq || 0) - (a.seq || 0);
}

export function sessionGroup(item: SessionPresentation, now: number = Date.now()): string {
  if (item.pinned) return '置顶';
  const time = Date.parse(item.updatedAt || item.createdAt || item.at || '');
  if (!Number.isFinite(time)) return '更早或时间未知';
  const today = new Date(now);
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (time >= midnight) return '今天';
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
  if (time >= yesterday) return '昨天';
  const week = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7).getTime();
  if (time >= week) return '最近 7 天';
  return '更早或时间未知';
}

export function sessionMatches(item: SessionPresentation, query: string): boolean {
  const term = query.trim().toLocaleLowerCase();
  return !term || (item.title || item.name || '新对话').toLocaleLowerCase().includes(term);
}
