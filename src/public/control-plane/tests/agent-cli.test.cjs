'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {supportedAgentTools, buildInvocation, parseOutput, buildAgentInvocation, parseAgentResponse} = require('../src/agent-cli.cjs');

test('CodeBuddy sends image as a bounded stream-json user message and rejects unsupported tools',()=>{
  const input=buildInvocation({toolId:'codebuddy',text:'看图',images:[{mimeType:'image/png',data:Buffer.from('test')}]});
  assert.equal(input.args[input.args.indexOf('--input-format')+1],'stream-json');
  const message=JSON.parse(input.stdin);assert.equal(message.message.content[1].source.data,'dGVzdA==');
  assert.equal(parseOutput('codebuddy','{"type":"system"}\n{"type":"result","subtype":"success","is_error":false,"result":"ok"}'),'ok');
  assert.throws(()=>buildInvocation({toolId:'deepseek_harness',text:'x',images:[{mimeType:'image/png',data:Buffer.from('x')}]}),{code:'E_AGENT_IMAGES_UNSUPPORTED'});
});

test('CodeBuddy uses China endpoint selection and stdin without granting tools', () => {
  const prompt = '生成鸿蒙应用源码 JSON';
  const command = buildAgentInvocation({toolId: 'codebuddy', executable: '/var/lib/harmony-node-tools/codebuddy/current/bin/codebuddy', prompt});
  assert.equal(command.stdin, prompt);
  assert.equal(command.args.includes(prompt), false);
  assert.deepEqual(command.args.slice(0, 5), ['--print', '--output-format', 'json', '--input-format', 'text']);
  assert.ok(command.args.includes('--strict-mcp-config'));
  assert.equal(command.args[command.args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
  assert.equal(command.args[command.args.indexOf('--permission-mode') + 1], 'plan');
  assert.equal(command.args[command.args.indexOf('--tools') + 1], '');
  assert.equal(command.args.includes('--dangerously-skip-permissions'), false);
  assert.deepEqual(command.envOverrides, {CODEBUDDY_INTERNET_ENVIRONMENT: 'internal'});
  assert.equal(parseAgentResponse('codebuddy', JSON.stringify([
    {type: 'message', role: 'assistant', content: 'intermediate'},
    {type: 'result', subtype: 'success', is_error: false, result: '{"files":[]}'}
  ])), '{"files":[]}');
});

test('helper-facing invocation keeps task out of argv and fixes China routing', () => {
  const invocation = buildInvocation({toolId: 'codebuddy', model: 'primary-model', text: '私有任务'});
  assert.equal(invocation.stdin, '私有任务');
  assert.equal(invocation.args.includes('私有任务'), false);
  assert.equal(invocation.args[invocation.args.indexOf('--model') + 1], 'primary-model');
  assert.deepEqual(invocation.environment, {CODEBUDDY_INTERNET_ENVIRONMENT: 'internal'});
  assert.equal(parseOutput('codebuddy', '[{"type":"result","subtype":"success","is_error":false,"result":"ok"}]'), 'ok');
  assert.throws(() => buildInvocation({toolId: 'codebuddy', model: '--unsafe', text: 'x'}), {code: 'E_AGENT_MODEL'});
});

test('Qwen headless command is bounded and parses the final result only', () => {
  const command = buildAgentInvocation({toolId: 'qwen', executable: '/var/lib/harmony-node-tools/qwen/current/bin/qwen', prompt: '任务'});
  assert.ok(command.args.includes('--safe-mode'));
  assert.ok(command.args.includes('--max-wall-time'));
  assert.equal(command.args.includes('任务'), false);
  const selected=buildInvocation({toolId:'qwen',model:'chosen-model',text:'任务'});
  assert.equal(selected.args[selected.args.indexOf('--max-wall-time')+1],'5m');
  assert.equal(selected.args[selected.args.indexOf('--model')+1],'chosen-model');
  assert.equal(parseAgentResponse('qwen', JSON.stringify([{type: 'assistant', message: {content: 'intermediate'}}, {type: 'result', subtype: 'success', is_error: false, result: '最终答复'}])), '最终答复');
  assert.throws(() => parseAgentResponse('qwen', JSON.stringify([{type: 'result', subtype: 'error', is_error: true, result: 'secret'}])), {code: 'E_AGENT_RESPONSE'});
});

test('official headless adapters keep task out of argv and require a terminal result', () => {
  assert.deepEqual(supportedAgentTools, ['codebuddy', 'qwen', 'codex', 'claude', 'gemini', 'deepseek_harness', 'codearts']);
  for (const toolId of ['codex', 'claude', 'gemini']) {
    const invocation = buildInvocation({toolId, text: '私有任务'});
    assert.equal(invocation.args.includes('私有任务'), false);
    assert.match(invocation.stdin, /私有任务/);
    assert.ok(invocation.maxOutputBytes > 0);
  }
  const codex = buildInvocation({toolId: 'codex', model: 'gpt-6', text: '私有任务'});
  assert.ok(codex.args.includes('read-only'));
  assert.equal(codex.outputFormat, 'jsonl');
  assert.equal(parseOutput('codex', [
    {type: 'item.completed', item: {type: 'agent_message', text: '最终答复'}},
    {type: 'turn.completed', usage: {}},
  ].map(JSON.stringify).join('\n')), '最终答复');
  assert.throws(() => parseOutput('codex', JSON.stringify({type: 'item.completed', item: {type: 'agent_message', text: '部分'}})), {code: 'E_AGENT_RESPONSE'});
  const claude = buildInvocation({toolId: 'claude', text: '私有任务'});
  assert.equal(claude.args[claude.args.indexOf('--tools') + 1], '');
  assert.equal(parseOutput('claude', JSON.stringify({type: 'result', subtype: 'success', is_error: false, result: '答复'})), '答复');
  assert.throws(() => parseOutput('claude', JSON.stringify({type: 'result', subtype: 'error', is_error: true, result: '部分'})), {code: 'E_AGENT_RESPONSE'});
  const gemini = buildInvocation({toolId: 'gemini', text: '私有任务'});
  assert.ok(gemini.args.includes('plan'));
  assert.equal(parseOutput('gemini', JSON.stringify({response: '答复', stats: {}})), '答复');
  assert.throws(() => parseOutput('gemini', JSON.stringify({response: '部分', error: {message: 'failed'}})), {code: 'E_AGENT_RESPONSE'});
});

test('rejects arbitrary commands, oversized prompts, and unstructured output', () => {
  assert.throws(() => buildAgentInvocation({toolId: 'other', executable: '/bin/other', prompt: 'x'}), {code: 'E_AGENT_UNSUPPORTED'});
  assert.throws(() => buildAgentInvocation({toolId: 'codebuddy', executable: 'bash', prompt: 'x'}), {code: 'E_AGENT_EXECUTABLE'});
  assert.throws(() => buildAgentInvocation({toolId: 'codebuddy', executable: '/bin/codebuddy', prompt: '中'.repeat(50000)}), {code: 'E_AGENT_INPUT'});
  assert.throws(() => parseAgentResponse('codebuddy', 'not json'), {code: 'E_AGENT_RESPONSE'});
  assert.throws(() => parseAgentResponse('codebuddy', '{"response":"legacy"}'), {code: 'E_AGENT_RESPONSE'});
  assert.throws(() => parseAgentResponse('codebuddy', JSON.stringify([
    {type: 'message', role: 'assistant', content: 'intermediate'},
    {type: 'result', subtype: 'error_during_execution', is_error: true, result: 'partial'}
  ])), {code: 'E_AGENT_RESPONSE'});
  assert.throws(() => parseAgentResponse('codebuddy', JSON.stringify([
    {type: 'message', role: 'assistant', content: 'intermediate'}
  ])), {code: 'E_AGENT_RESPONSE'});
  assert.throws(() => parseAgentResponse('codebuddy', JSON.stringify([
    {type: 'result', subtype: 'success', is_error: false, result: ''}
  ])), {code: 'E_AGENT_RESPONSE'});
});


test('DeepSeek Harness uses headless stdin, explicit denial policy and final stdout',()=>{
  const v=buildInvocation({toolId:'deepseek_harness',model:'custom-model',text:'私人需求'});
  assert.deepEqual(v.args,['--profile','headless','--patch','/run/harmony-dsh-patch.json','-']);
  assert(!v.args.includes('私人需求'));assert(v.stdin.includes('私人需求'));assert.equal(v.outputFormat,'text');
  assert.equal(parseOutput('deepseek_harness','  最终答复\n'),'最终答复');
  assert.throws(()=>parseOutput('deepseek_harness','  '),{code:'E_AGENT_RESPONSE'});
});
