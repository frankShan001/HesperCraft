import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantMarkdown, markdownSpans } from '../entry/src/main/ets/model/AssistantMarkdown.ts';

test('renders headings, list, emphasis, inline code and fenced code as inert text', () => {
  const blocks = assistantMarkdown('# Title\n- **bold** and `code`\n```js\n<script>alert(1)</script>\n```');
  assert.deepEqual(blocks.map(b => b.kind), ['heading', 'list', 'code']);
  assert.equal(blocks[0].level, 1);
  assert.deepEqual(blocks[1].spans.map(s => s.style), ['plain', 'bold', 'plain', 'code']);
  assert.equal(blocks[2].text, '<script>alert(1)</script>');
});

test('unclosed markup and unsupported syntax retain their literal text', () => {
  assert.equal(markdownSpans('a **unfinished `also')[0].text, 'a **unfinished `also');
  assert.equal(assistantMarkdown('```js\nhello')[0].text, '```js\nhello');
  assert.equal(assistantMarkdown('[link](https://example.test)\n<div>test</div>').map(b => b.text).join('\n'),
    '[link](https://example.test)\n<div>test</div>');
});

test('bounds block and span counts without discarding the remainder', () => {
  const input = Array.from({length:100}, (_, i) => `line-${i}`).join('\n');
  const blocks = assistantMarkdown(input);
  assert.equal(blocks.length, 48);
  assert.equal(blocks.map(b => b.text).join('\n'), input);
  const spans = markdownSpans('**x**'.repeat(200));
  assert.ok(spans.length <= 121);
  assert.ok(spans.at(-1).text.includes('**x**'));
});
