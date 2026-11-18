import type { WorkspaceItem } from './Workspace';

export interface MarketCategory { id: string; name: string; }
export const MARKET_CATEGORIES: MarketCategory[] = [
  { id: 'productivity', name: '效率工具' }, { id: 'lifestyle', name: '生活服务' },
  { id: 'education', name: '教育学习' }, { id: 'games', name: '游戏娱乐' },
  { id: 'creativity', name: '创意表达' }, { id: 'utilities', name: '实用工具' }
];
export function marketCategory(item: WorkspaceItem): string {
  return MARKET_CATEGORIES.some(category => category.id === item.category) ? item.category || 'other' : 'other';
}
export function categoryName(id: string): string {
  return MARKET_CATEGORIES.find(category => category.id === id)?.name || '其他应用';
}
export function categoryItems(items: WorkspaceItem[], id: string): WorkspaceItem[] {
  return items.filter(item => marketCategory(item) === id);
}
