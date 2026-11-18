// A deliberately small, bounded display parser. Raw message text remains authoritative.
export interface MarkdownSpan { text: string; style: string; }
export interface MarkdownBlock { kind: string; text: string; spans: MarkdownSpan[]; level: number; }
const MAX_BLOCKS = 48;
const MAX_SPANS = 120;

export function markdownSpans(input: string): MarkdownSpan[] {
  const spans: MarkdownSpan[] = [];
  let index = 0;
  let plain = '';
  while (index < input.length && spans.length < MAX_SPANS - 1) {
    const marker = input.startsWith('**', index) ? '**' : input[index] === '`' ? '`' : '';
    if (marker) {
      const end = input.indexOf(marker, index + marker.length);
      if (end > index + marker.length) {
        if (plain) { spans.push({ text: plain, style: 'plain' }); plain = ''; }
        spans.push({ text: input.slice(index + marker.length, end), style: marker === '**' ? 'bold' : 'code' });
        index = end + marker.length;
        continue;
      }
    }
    plain += input[index++];
  }
  plain += input.slice(index);
  if (plain || spans.length === 0) spans.push({ text: plain, style: 'plain' });
  return spans;
}

export function assistantMarkdown(input: string): MarkdownBlock[] {
  const lines = input.split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  const add = (kind: string, text: string, level: number = 0): void => {
    blocks.push({ kind, text, level, spans: kind === 'code' ? [] : markdownSpans(text) });
  };
  while (index < lines.length && blocks.length < MAX_BLOCKS - 1) {
    const line = lines[index];
    if (/^\s*```/.test(line)) {
      let end = index + 1;
      while (end < lines.length && !/^\s*```\s*$/.test(lines[end])) end++;
      if (end < lines.length) { add('code', lines.slice(index + 1, end).join('\n')); index = end + 1; continue; }
      add('paragraph', lines.slice(index).join('\n')); index = lines.length; continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) { add('heading', heading[2], heading[1].length); index++; continue; }
    const list = /^(\s*)([-*+]\s+|\d+[.)]\s+)(.*)$/.exec(line);
    if (list) { add('list', list[1] + list[2] + list[3]); index++; continue; }
    add('paragraph', line); index++;
  }
  if (index < lines.length) add('paragraph', lines.slice(index).join('\n'));
  return blocks;
}
