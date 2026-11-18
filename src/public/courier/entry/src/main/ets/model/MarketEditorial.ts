import type { WorkspaceItem } from './Workspace';

export interface MarketDeveloper { id: string; name: string; url: string; }
export interface MarketSection { id: string; items: WorkspaceItem[]; updatedAt?: number; error?: string; }
export interface ProjectSection { title: string; body: string; }
export interface ProjectContent { title: string; subtitle: string; sections: ProjectSection[]; repository: string; updatedAt?: string; }
export interface ContentResponse { content?: ProjectContent; stale?: boolean; }

export function developerOf(item: WorkspaceItem): MarketDeveloper {
  const source = item.developer?.url || item.repository || item.sourceRef?.repository || item.presentation?.repository || '';
  const match = /^https:\/\/(gitcode\.com|github\.com|gitee\.com)\/([A-Za-z0-9_.-]+)(?:\/|$)/i.exec(source);
  if (!match) return { id: '', name: '个人创作', url: '' };
  const url = 'https://' + match[1].toLowerCase() + '/' + match[2];
  return { id: item.developer?.id || url, url: url,
    name: match[2].toLowerCase() === 'harmony-practice-center' ? '鸿蒙开发实践中心' : item.developer?.name || match[2] };
}
export function marketDate(value: string | undefined): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return '暂未提供';
  return value.slice(0, 10).replace(/-/g, '/');
}
export function previewRow(items: WorkspaceItem[]): WorkspaceItem[] {
  return items.slice(0, items.length >= 6 ? 6 : items.length >= 3 ? 3 : items.length);
}
export function otherDeveloperApps(items: WorkspaceItem[], selected: WorkspaceItem): WorkspaceItem[] {
  const repository = selected.repository || selected.sourceRef?.repository || '';
  const subPath = (selected.subPath || selected.sourceRef?.subPath || '').replace(/^\.\/?$/, '');
  return items.filter((item: WorkspaceItem) => item.id !== selected.id &&
    !(repository && item.repository === repository && (item.subPath || '').replace(/^\.\/?$/, '') === subPath)).slice(0, 3);
}
export function projectContent(raw: string): ProjectContent {
  try {
    const value = JSON.parse(raw) as ProjectContent;
    if (raw.length <= 30000 && typeof value.title === 'string' && Array.isArray(value.sections) &&
        value.sections.length <= 12 && value.sections.every((item: ProjectSection) =>
          typeof item.title === 'string' && typeof item.body === 'string' && item.body.length <= 4000)) return value;
  } catch (_) {}
  return { title: '长庚开物', subtitle: '用自己的工厂，创造和分享应用', repository: 'https://gitcode.com/shansjl/HesperCraft',
    sections: [{ title: '从想法到应用', body: '在手机上描述需求，由自己的计算工作室开发、构建签名并安装。' },
      { title: '发现与共建', body: '发现开源项目，查看源码、独立构建，也欢迎分享自己的作品与参与共建。' }] };
}


interface PreviewSize { url: string; width: number; height: number; }
export interface PreviewBox { width: number; height: number; }
/** Only immutable media geometry is shared; no image bodies or credentials. */
export class PreviewGeometry {
  private sizes: PreviewSize[] = [];
  restore(raw: string): void {
    try {if(raw.length>65536)return;const list=JSON.parse(raw) as PreviewSize[];
      if(Array.isArray(list))this.sizes=list.filter((v:PreviewSize)=>typeof v.url==='string'&&v.url.length<1200&&Number.isFinite(v.width)&&v.width>0&&Number.isFinite(v.height)&&v.height>0).slice(-128);
    }catch{}
  }
  learn(url: string,width: number,height: number): boolean {
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0||width>32768||height>32768)return false;
    const old=this.sizes.find((v:PreviewSize)=>v.url===url);if(old?.width===width&&old.height===height)return false;
    this.sizes=[...this.sizes.filter((v:PreviewSize)=>v.url!==url),{url,width,height}].slice(-128);return true;
  }
  box(url: string,width?: number,height?: number): PreviewBox {
    const saved=this.sizes.find((v:PreviewSize)=>v.url===url),ratio=(width&&height&&width>0&&height>0&&Number.isFinite(width)&&Number.isFinite(height)?width/height:saved?saved.width/saved.height:168/112);
    const scale=Math.min(280/ratio,saved || (width && height) ? 196 : 112);return {width:Math.max(24,Math.min(280,scale*ratio)),height:Math.max(24,scale)};
  }
  serialize():string{return JSON.stringify(this.sizes);}
}
