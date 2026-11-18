import test from 'node:test';
import assert from 'node:assert/strict';
import { appMentionMatches, mentionTrigger, removeMentionTrigger } from '../entry/src/main/ets/model/AppMentions.ts';

test('only a newly typed at sign at a message boundary opens the picker', () => {
  assert.equal(mentionTrigger('', '@'), 0);
  assert.equal(mentionTrigger('hello ', 'hello @'), 6);
  assert.equal(mentionTrigger('你好，', '你好，@'), 3);
  assert.equal(mentionTrigger('帮我修改', '帮我修改@'), 4);
  assert.equal(mentionTrigger('请把改好', '请把@改好'), 2);
  assert.equal(mentionTrigger('请把 改好', '请把@ 改好'), 2);
  assert.equal(mentionTrigger('hello world', 'hello @world'), -1);
  assert.equal(mentionTrigger('mail', 'mail@'), -1);
  assert.equal(mentionTrigger('a@b', 'a@bc'), -1);
  assert.equal(mentionTrigger('say ', 'say @someone'), -1);
  assert.equal(mentionTrigger('const a = ', 'const a = @'), -1);
  assert.equal(mentionTrigger('`source ', '`source @'), -1);
  assert.equal(mentionTrigger('```ts\nlet x ', '```ts\nlet x @'), -1);
});

test('removes only the actual trigger and leaves unrelated text intact', () => {
  assert.equal(removeMentionTrigger('hello @ world', 6), 'hello  world');
  assert.equal(removeMentionTrigger('email@host', -1), 'email@host');
  assert.equal(removeMentionTrigger('ordinary', 2), 'ordinary');
});

test('selector requires a real app ID and filters by name or ID', () => {
  const app = { appId:'app-123', name:'计时器 Timer' };
  assert.equal(appMentionMatches(app, 'timer'), true);
  assert.equal(appMentionMatches(app, '123'), true);
  assert.equal(appMentionMatches(app, '购物'), false);
  assert.equal(appMentionMatches({name:'伪应用'}, ''), false);
});
