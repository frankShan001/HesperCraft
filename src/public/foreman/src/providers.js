const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { loadConfig, workspaceRoot } = require('./config');
const MAX_OUTPUT_BYTES = 128 * 1024;
const MAX_INPUT_BYTES = 128 * 1024;

function failure(code, message) {
  const error = new Error(code + '：' + message);
  error.code = code;
  return error;
}

function commandArguments(command) {
  const values = [];
  let word = '';
  let quote = '';
  for (const character of command) {
    if (quote) {
      if (character === quote) quote = '';
      else word += character;
    } else if (character === '"' || character === "'") quote = character;
    else if (/\s/.test(character)) { if (word) { values.push(word); word = ''; } }
    else word += character;
  }
  if (quote) throw failure('E_AI_COMMAND', '执行命令引号不匹配，请检查 AI_CMD，或使用 AI_EXECUTABLE / AI_ARGS_JSON。');
  if (word) values.push(word);
  if (!values.length) throw failure('E_AI_COMMAND', '请配置执行工具路径与参数。');
  return values;
}

class EchoProvider {
  constructor() { this.name = 'echo'; }
  call(text, done, {signal,images}={}) {
    if (images?.length) return done(failure('E_AI_IMAGES_UNSUPPORTED','当前引擎不支持图片。'));
    if (signal?.aborted) return done(failure('E_TASK_CANCELLED','任务已停止。'));
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);done(null,`[模拟引擎回复] 收到: ${text}`);},200);
    const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);done(failure('E_TASK_CANCELLED','任务已停止。'));};
    signal?.addEventListener('abort',abort,{once:true});
  }
}

class CliProvider {
  constructor(config) {
    this.name = 'cli';
    this.inputMode = config.aiInputMode || 'argument';
    if (!['argument','stdin'].includes(this.inputMode)) throw failure('E_AI_INPUT_CONFIG', 'AI_INPUT_MODE 应为 argument 或 stdin。');
    this.spawnProcess = config.spawnProcess || spawn;
    const command = config.aiExecutable ? [config.aiExecutable, ...(config.aiArgs || [])] : commandArguments(config.aiCmd || 'claude -p');
    this.executable = command[0];
    this.args = command.slice(1);
    this.managedProfiles=this.args.some(arg => /(?:^|[\\/])ai-cloud-client\.cjs$/.test(arg));
    this.timeout = config.timeout || 600000;
    this.cwd = config.workspaceDir || path.join(workspaceRoot, 'local/workspaces/assistant');
  }

  capabilities() {
    if (!this.args.some(arg => /(?:^|[\\/])ai-cloud-client\.cjs$/.test(arg))) return Promise.resolve({tools:[]});
    try { fs.mkdirSync(this.cwd,{recursive:true}); } catch { return Promise.reject(failure('E_AI_WORKSPACE','无法初始化工作目录。')); }
    return new Promise((resolve,reject) => {
      const child=this.spawnProcess(this.executable,[...this.args,'--capabilities'],{cwd:this.cwd,shell:false,windowsHide:true,stdio:['ignore','pipe','ignore']});
      let out='';const timer=setTimeout(()=>child.kill(),30000);
      child.stdout.on('data',chunk=>{out+=chunk;if(out.length>65536)child.kill();});
      child.on('error',()=>{clearTimeout(timer);reject(failure('E_AI_EXECUTABLE','无法查询执行工具。'));});
      child.on('close',code=>{clearTimeout(timer);try{if(code!==0)throw 0;const v=JSON.parse(out);if(!Array.isArray(v.tools))throw 0;resolve(v);}catch{reject(failure('E_AI_EXEC','无法查询执行工具。'));}});
    });
  }

  sessionAvailability(items) {
    if(!this.managedProfiles)return Promise.resolve({items:items.map(s=>({sessionId:s.sessionId,availability:{state:'ready',label:'可继续交流',reason:'',action:'none',canSend:true}}))});
    const input=items.map(s=>({ownerId:s.ownerId,deviceId:s.deviceId,sessionId:s.sessionId,selection:s.selection,boundToolId:s.boundToolId,
      toolBindingUnknown:s.toolBindingUnknown===true,nativeSessionEstablished:s.nativeSessionEstablished===true,...(s.nativeContextRole!==undefined?{nativeContextRole:s.nativeContextRole}:{})}));
    return new Promise((resolve,reject)=>{
      const child=this.spawnProcess(this.executable,[...this.args,'--availability'],{cwd:this.cwd,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
      let output='';const timer=setTimeout(()=>child.kill(),15000);
      child.stdout.on('data',b=>{output+=b;if(output.length>65536)child.kill();});child.stdin.on('error',()=>{});
      child.on('error',()=>{clearTimeout(timer);reject(failure('E_AI_EXECUTABLE','暂时无法检查 AI 工具，请稍后重试。'));});
      child.on('close',code=>{clearTimeout(timer);try{const value=JSON.parse(output);if(code!==0||!Array.isArray(value.items))throw 0;resolve(value);}catch{reject(failure('E_AI_EXEC','暂时无法检查 AI 工具，请稍后重试。'));}});
      child.stdin.end(JSON.stringify({items:input}));
    });
  }

  call(text, done, {signal,selection,images}={}) {
    if (signal?.aborted) {done(failure('E_TASK_CANCELLED','任务已停止。'));return;}
    if (typeof text !== 'string' || Buffer.byteLength(text,'utf8') > MAX_INPUT_BYTES ||
        (this.inputMode === 'argument' && process.platform === 'win32' && text.length > 24000)) {
      done(failure('E_AI_INPUT_LIMIT', '输入超出当前引擎支持范围，请缩小需求或选择标准输入模式。'));
      return;
    }
    if (/\.(cmd|bat)$/i.test(this.executable)) {
      done(failure('E_AI_EXECUTABLE', '请指向实际可执行文件；Node 工具可用 node 加脚本路径，不能使用 cmd / bat 包装。'));
      return;
    }
    if (images?.length && !this.managedProfiles) { done(failure('E_AI_IMAGES_UNSUPPORTED','当前引擎不支持图片。')); return; }
    if (selection && !this.args.some(arg => /(?:^|[\\/])ai-cloud-client\.cjs$/.test(arg))) {
      done(failure('E_AI_PROFILE_CHANGED','此执行引擎不支持会话配置。')); return;
    }
    try { fs.mkdirSync(this.cwd, { recursive: true }); }
    catch {
      done(failure('E_AI_WORKSPACE', '无法初始化工作目录，请检查工厂端工作目录配置与写入权限后重试。'));
      return;
    }
    let finished = false;
    let timer;
    let onAbort=()=>{};
    let bytes = 0;
    let diagnostic = '';
    let inputFinished = this.inputMode !== 'stdin';
    let abortRequested = false;
    const chunks = [];
    const finish = (error, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);
      done(error, result);
    };
    let child;
    try {
      const childEnv={...process.env};delete childEnv.HARMONY_AI_SELECTION;delete childEnv.HARMONY_AI_IMAGES_JSON;
      if(images?.length)childEnv.HARMONY_AI_IMAGES_JSON=JSON.stringify(images);
      if(selection)childEnv.HARMONY_AI_SELECTION=JSON.stringify(selection);
      child = this.spawnProcess(this.executable, [...this.args, this.inputMode === 'stdin' ? '-' : text], {
        cwd: this.cwd, shell: false, windowsHide: true, env:childEnv, stdio: [this.inputMode === 'stdin' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    } catch { finish(failure('E_AI_EXECUTABLE', '无法启动执行工具，请检查工厂端的可执行文件路径。')); return; }
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill();
        finish(failure('E_AI_OUTPUT_LIMIT', '回复过长，请缩小本次需求后重试。'));
      } else chunks.push(chunk);
    });
    // Do not forward arbitrary CLI stderr: it can contain account or credential details.
    child.stderr.on('data', chunk => { if (diagnostic.length<128) diagnostic+=chunk.toString('utf8').slice(0,128-diagnostic.length); });
    onAbort=()=>{abortRequested=true;child.kill();};
    signal?.addEventListener('abort',onAbort,{once:true});
    if (signal?.aborted) onAbort();
    child.on('error', () => {if(!abortRequested) finish(failure('E_AI_EXECUTABLE',
      '无法启动执行工具，请检查工厂端的可执行文件路径。'));});
    child.on('close', code => {
      if (abortRequested) {finish(failure('E_TASK_CANCELLED','任务已停止。'));return;}
      if (!inputFinished) { finish(failure('E_AI_INPUT', '执行工具未完整接收输入，请检查工具状态后重试。')); return; }
      if (code !== 0 && this.managedProfiles && diagnostic.trim()==='E_AI_PROFILE_CHANGED') finish(failure('E_AI_PROFILE_CHANGED','所选执行配置或凭据已变化，请重新选择后重试。'));
      else if (code !== 0) finish(failure('E_AI_EXEC', '执行工具未成功完成，请检查工厂端配置与登录状态。'));
      else finish(null, Buffer.concat(chunks).toString('utf8').trim() || '执行工具未返回文字，请调整需求后重试。');
    });
    timer = setTimeout(() => {
      child.kill();
      finish(failure('E_AI_TIMEOUT', '执行超时，请检查工厂端状态后再决定是否重试。'));
    }, this.timeout);
    if (this.inputMode === 'stdin') {
      const failed = () => { child.kill(); finish(failure('E_AI_INPUT', '无法向执行工具发送输入，请检查工具状态后重试。')); };
      child.stdin.on('error', failed);
      child.stdin.on('finish', () => { inputFinished = true; });
      try { child.stdin.end(Buffer.from(text,'utf8')); } catch { failed(); }
    }
  }
}

class ApiProvider {
  constructor(config) {
    this.name = 'api';
    this.baseUrl = config.llmBaseUrl;
    this.key = config.llmApiKey;
    this.model = config.llmModel || 'deepseek-chat';
    this.timeout = config.timeout || 300000;
  }

  call(text, done, {signal,images}={}) {
    if (images?.length) return done(failure('E_AI_IMAGES_UNSUPPORTED','当前引擎不支持图片。'));
    if (signal?.aborted) {done(failure('E_TASK_CANCELLED','任务已停止。'));return;}
    if (!this.baseUrl || !this.key) {
      done(failure('E_CONFIG_LLM', '请在工厂配置中设置 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL。'));
      return;
    }
    let url;
    try { url = new URL(this.baseUrl.replace(/\/+$/, '') + '/chat/completions'); }
    catch { done(failure('E_CONFIG_LLM', '模型服务地址无效，请检查 LLM_BASE_URL。')); return; }
    if (!['http:', 'https:'].includes(url.protocol)) {
      done(failure('E_CONFIG_LLM', '模型服务地址需要使用 HTTP 或 HTTPS。')); return;
    }
    const body = JSON.stringify({ model: this.model, messages: [
      { role: 'system', content: '你是鸿蒙个人应用工厂的助手，简体中文回答。' },
      { role: 'user', content: text },
    ], stream: false });
    let finished = false;
    let onAbort=()=>{};
    const finish = (error, value) => { if (!finished) { finished = true; signal?.removeEventListener('abort',onAbort);done(error, value); } };
    const transport = require(url.protocol === 'https:' ? 'https' : 'http');
    let abortRequested=false;
    const request = transport.request(url, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'Authorization': `Bearer ${this.key}`,
      'Content-Length': Buffer.byteLength(body),
    } }, response => {
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        finish(failure('E_AI_HTTP', `模型服务返回 HTTP ${response.statusCode}，请检查工厂端模型和授权配置。`));
        return;
      }
      let bytes = 0;
      let data = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 1024 * 1024) {
          response.destroy();
          finish(failure('E_AI_OUTPUT_LIMIT', '模型响应超过限制，请缩小需求后重试。'));
        } else data += chunk;
      });
      response.on('error', () => finish(abortRequested?failure('E_TASK_CANCELLED','任务已停止。'):
        failure('E_AI_NETWORK', '模型响应中断，请检查工厂网络后重试。')));
      response.on('end', () => {
        if (finished) return;
        let value;
        try { value = JSON.parse(data); }
        catch { finish(failure('E_AI_RESPONSE', '模型返回格式异常，请检查模型接口兼容性。')); return; }
        const content = value.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) {
          finish(failure('E_AI_RESPONSE', '模型未返回有效文字，请检查模型和接口配置。'));
        } else if (Buffer.byteLength(content) > MAX_OUTPUT_BYTES) {
          finish(failure('E_AI_OUTPUT_LIMIT', '回复过长，请缩小本次需求后重试。'));
        } else finish(null, content);
      });
    });
    onAbort=()=>{abortRequested=true;request.destroy();};
    signal?.addEventListener('abort',onAbort,{once:true});
    if (signal?.aborted) onAbort();
    request.setTimeout(this.timeout, () => {
      request.destroy();
      finish(failure('E_AI_TIMEOUT', '模型响应超时，请检查工厂网络和模型服务后重试。'));
    });
    request.on('error', () => finish(abortRequested?failure('E_TASK_CANCELLED','任务已停止。'):
      failure('E_AI_NETWORK', '无法连接模型服务，请检查工厂网络和服务地址。')));
    request.end(body);
  }
}

function createProvider() {
  const config = { ...loadConfig(), ...process.env };
  const type = config.AI_PROVIDER || 'echo';
  let args = [];
  if (config.AI_ARGS_JSON) {
    try { args = JSON.parse(config.AI_ARGS_JSON); } catch { throw failure('E_AI_COMMAND', 'AI_ARGS_JSON 应为字符串数组。'); }
    if (!Array.isArray(args) || args.some(value => typeof value !== 'string')) throw failure('E_AI_COMMAND', 'AI_ARGS_JSON 应为字符串数组。');
  }
  const options = {
    aiCmd: config.AI_CMD || 'claude -p', aiExecutable: config.AI_EXECUTABLE, aiArgs: args,
    timeout: Number(config.AI_TIMEOUT || 600000), workspaceDir: config.AI_WORKSPACE_DIR,
    aiInputMode: config.AI_INPUT_MODE || 'argument',
    llmBaseUrl: config.LLM_BASE_URL, llmApiKey: config.LLM_API_KEY, llmModel: config.LLM_MODEL,
  };
  if (!Number.isFinite(options.timeout) || options.timeout < 100 || options.timeout > 3600000) throw failure('E_AI_TIMEOUT_CONFIG', 'AI_TIMEOUT 应为 100–3600000 毫秒。');
  if (type === 'echo') return new EchoProvider();
  if (type === 'cli') return new CliProvider(options);
  if (type === 'api') return new ApiProvider(options);
  throw failure('E_AI_PROVIDER', 'AI_PROVIDER 应为 echo / cli / api。');
}

module.exports = { createProvider, EchoProvider, CliProvider, ApiProvider, commandArguments };
