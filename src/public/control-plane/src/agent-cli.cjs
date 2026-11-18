'use strict';

const path = require('node:path');

const MAX_INPUT_BYTES = 128 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const TASK_IN_STDIN = '请仅依据标准输入中的任务内容生成最终答复。不要读取文件、执行命令或修改工作区。';
const {modelProfileTools:supportedAgentTools}=require('./tool-capabilities.cjs');

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Pure command description. The runner must pass stdin and spawn with shell:false.
// Only a dedicated, already authenticated CLI identity may execute it.
function buildAgentInvocation({toolId, executable, prompt, images = []} = {}) {
  if (!supportedAgentTools.includes(toolId)) throw failure('E_AGENT_UNSUPPORTED', '未提供该 CLI 的非交互适配。');
  if (toolId === 'codearts') throw failure('E_AGENT_NATIVE_TRANSPORT', '码道通过独立原生传输调用。');
  if (typeof executable !== 'string' || !path.posix.isAbsolute(executable) || executable.includes('\0'))
    throw failure('E_AGENT_EXECUTABLE', '需要受管安装中的绝对可执行文件路径。');
  if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt, 'utf8') > MAX_INPUT_BYTES)
    throw failure('E_AGENT_INPUT', '任务输入为空或超过 128 KiB。');

  if (!Array.isArray(images) || images.length > 3 || images.some(i => !i || !['image/png','image/jpeg','image/webp','image/gif'].includes(i.mimeType) || !Buffer.isBuffer(i.data) || !i.data.length || i.data.length > 2*1024*1024)) throw failure('E_AGENT_IMAGES', '图片内容不合法。');
  if (images.length && toolId !== 'codebuddy') throw failure('E_AGENT_IMAGES_UNSUPPORTED', '该 CLI 暂不支持图片输入。');
  if (toolId === 'codebuddy') return Object.freeze({
    command: executable,
    args: Object.freeze([
      '--print', '--output-format', images.length ? 'stream-json' : 'json', '--input-format', images.length ? 'stream-json' : 'text',
      ...(images.length ? ['--verbose'] : []),
      '--agent', 'cli', '--tools', '', '--permission-mode', 'plan',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--setting-sources', 'user', '--no-session-persistence',
      '--max-turns', '1', ...(images.length ? [] : [TASK_IN_STDIN]),
    ]),
    stdin: images.length ? JSON.stringify({type:'user',message:{role:'user',content:[{type:'text',text:`${TASK_IN_STDIN}\n\n${prompt}`},...images.map(i=>({type:'image',source:{type:'base64',media_type:i.mimeType,data:i.data.toString('base64')}}))]}})+'\n' : prompt,
    envOverrides: Object.freeze({CODEBUDDY_INTERNET_ENVIRONMENT: 'internal'}),
    outputFormat: 'json', maxOutputBytes: MAX_OUTPUT_BYTES,
  });

  if (toolId === 'qwen') return Object.freeze({
    command: executable,
    args: Object.freeze([
      '--prompt', TASK_IN_STDIN, '--output-format', 'json', '--safe-mode',
      '--approval-mode', 'plan', '--exclude-tools', 'shell,write,edit,agent',
      '--max-tool-calls', '0', '--max-session-turns', '2', '--max-wall-time', '5m',
    ]),
    stdin: prompt,
    envOverrides: Object.freeze({}),
    outputFormat: 'json', maxOutputBytes: MAX_OUTPUT_BYTES,
  });
  if (toolId === 'codex') return Object.freeze({
    command: executable,
    args: Object.freeze(['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-']),
    stdin: `${TASK_IN_STDIN}\n\n${prompt}`, envOverrides: Object.freeze({}),
    outputFormat: 'jsonl', maxOutputBytes: MAX_OUTPUT_BYTES,
  });
  if (toolId === 'deepseek_harness') return Object.freeze({
    command: executable,
    args: Object.freeze(['--profile','headless','--patch','/run/harmony-dsh-patch.json','-']),
    stdin: `${TASK_IN_STDIN}\n\n${prompt}`, envOverrides: Object.freeze({DSH_PERMISSION_MODE:'read-only',DSH_TELEMETRY_MODE:'DISABLED'}),
    outputFormat: 'text', maxOutputBytes: MAX_OUTPUT_BYTES,
  });
  if (toolId === 'claude') return Object.freeze({
    command: executable,
    args: Object.freeze(['--print', '--output-format', 'json', '--input-format', 'text',
      '--tools', '', '--permission-mode', 'plan', '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}', '--setting-sources', 'user',
      '--no-session-persistence', '--max-turns', '1', TASK_IN_STDIN]),
    stdin: prompt, envOverrides: Object.freeze({}),
    outputFormat: 'json', maxOutputBytes: MAX_OUTPUT_BYTES,
  });
  return Object.freeze({
    command: executable,
    args: Object.freeze(['--prompt', TASK_IN_STDIN, '--output-format', 'json',
      '--approval-mode', 'plan', '--exclude-tools', 'shell,write_file,replace,edit_file,run_shell_command']),
    stdin: prompt, envOverrides: Object.freeze({}),
    outputFormat: 'json', maxOutputBytes: MAX_OUTPUT_BYTES,
  });
}

// Helper-facing form: the helper supplies the executable from its managed tool path.
function buildInvocation({toolId, model, text, images} = {}) {
  const invocation = buildAgentInvocation({toolId, executable: `/managed/${toolId}`, prompt: text, images});
  const args = [...invocation.args];
  if (model !== undefined) {
    if (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(model))
      throw failure('E_AGENT_MODEL', '模型标识不合法。');
    if(toolId!=='deepseek_harness') args.unshift('--model', model);
  }
  return {args, stdin: invocation.stdin, environment: {...invocation.envOverrides}, outputFormat: invocation.outputFormat, maxOutputBytes: MAX_OUTPUT_BYTES};
}

function parseAgentResponse(toolId, stdout) {
  if (!supportedAgentTools.includes(toolId)) throw failure('E_AGENT_UNSUPPORTED', '未提供该 CLI 的结果解析。');
  if (typeof stdout !== 'string' || Buffer.byteLength(stdout, 'utf8') > MAX_OUTPUT_BYTES)
    throw failure('E_AGENT_OUTPUT', 'CLI 输出为空或超过 1 MiB。');
  if(toolId==='deepseek_harness')return checkedResult(stdout);
  let parsed;
  try { parsed = toolId === 'codex' ? stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)) : JSON.parse(stdout); }
  catch { try { if(toolId!=='codebuddy') throw Error(); parsed=stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line)); } catch { throw failure('E_AGENT_RESPONSE', 'CLI 未返回有效 JSON。'); } }
  if(toolId==='codebuddy' && parsed?.type==='result') parsed=[parsed];
  if (toolId === 'gemini') {
    if (!parsed || Array.isArray(parsed) || parsed.error || typeof parsed.response !== 'string')
      throw failure('E_AGENT_RESPONSE', 'Gemini CLI 未报告成功结果。');
    return checkedResult(parsed.response);
  }
  if (toolId === 'codex') {
    const terminal = Array.isArray(parsed) && parsed.at(-1);
    const answer = parsed.filter(event => event?.type === 'item.completed' && event.item?.type === 'agent_message').at(-1)?.item?.text;
    if (terminal?.type !== 'turn.completed') throw failure('E_AGENT_RESPONSE', 'Codex CLI 未报告成功结果。');
    return checkedResult(answer);
  }
  if (toolId === 'claude') {
    if (!parsed || Array.isArray(parsed) || parsed.type !== 'result' || parsed.subtype !== 'success' || parsed.is_error !== false)
      throw failure('E_AGENT_RESPONSE', 'Claude CLI 未报告成功结果。');
    return checkedResult(parsed.result);
  }
  // Both current CLIs emit a JSON array whose final item is a terminal result.
  // Never use an intermediate assistant message as a successful final answer.
  const last = Array.isArray(parsed) && parsed.length > 0 && parsed.at(-1);
  if (!last || Array.isArray(last) || last.type !== 'result' ||
      last.subtype !== 'success' || last.is_error !== false)
    throw failure('E_AGENT_RESPONSE', `${toolId} CLI 未报告成功结果。`);
  return checkedResult(last.result);
}

function checkedResult(result) {
  if (typeof result !== 'string' || !result.trim() || Buffer.byteLength(result, 'utf8') > MAX_INPUT_BYTES)
    throw failure('E_AGENT_RESPONSE', 'CLI 未返回有效最终文字。');
  return result.trim();
}

module.exports = {supportedAgentTools, buildInvocation, parseOutput: parseAgentResponse, buildAgentInvocation, parseAgentResponse};
