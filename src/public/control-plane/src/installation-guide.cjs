'use strict';
const fs=require('node:fs');
const path=require('node:path');
const reusableHostTools = new Set(['codearts','codebuddy','qwen','gemini','codex','deepseek_harness']);

function installationPolicy(tool) {
  const mode=tool.supportTier==='not_compatible'?'unavailable':
    tool.supportTier==='manual_guided'?'ai_assisted':'integrated';
  return {mode,recipe:mode==='integrated'?(tool.packageName?'npm':'offline_native'):null,
    hostReuse:reusableHostTools.has(tool.id),
    guidePath:mode==='unavailable'?null:`/console/api/v1/tools/${encodeURIComponent(tool.id)}/installation-guide`};
}

function createInstallationGuide(tool) {
  if(!tool||!/^[a-z0-9_-]{1,48}$/.test(tool.id||''))throw Object.assign(Error(),{code:'E_TOOL'});
  const policy=installationPolicy(tool);
  if(policy.mode==='unavailable')throw Object.assign(Error(),{code:'E_TOOL_NOT_COMPATIBLE'});
  const sources=(tool.sources||[]).filter(value=>{
    try {const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password;}
    catch{return false;}
  });
  const text=value=>String(value||'未提供').replace(/[\r\n\u0000-\u001f\u007f]/g,' ').slice(0,1500);
  const template=fs.readFileSync(path.join(__dirname,'../docs/ai-assisted-cli-installation.md'),'utf8').replace(/\r\n/g,'\n');
  return {toolId:tool.id,fileName:`${tool.id}-ai-installation.md`,document:[
    '# 所选 AI CLI 安装交接任务', '',
    `工具：${text(tool.name)}（${tool.id}）`,
    `安装方式：${policy.mode==='integrated'?'先检查工作室和 服务器账号已有的工具。需要新装时可使用管理台的集成安装配方。':'由服务器上的 AI 协同安装；暂未纳入本项目集成安装。'}`,
    `已有执行适配：${tool.executionAdapter===true?'是，仍须验证所选版本、隔离运行与授权。':'否，安装成功后仍需实现接入适配，不能直接激活。'}`,
    `目录参考包名：${text(tool.packageName)}`,
    '在部署工作室的服务器上执行以下步骤。', '',
    '## 官方参考入口',...sources.map(source=>`- ${source}`),'',
    '以上入口用于查证当前安装方法，不自动执行网页命令；若官方已经迁移，请沿官方链接核实并在交接报告记录。', '',
    ...(policy.hostReuse ? [
      '## 接入服务器上已有的程序', '',
      '在初始化向导的「连接 AI」选择工具。若已安装，直接配置账号和模型。',
      '如需沿用服务器的系统级安装，展开「使用服务器已有工具」，点「检查并接入」。工作室会检查系统命令目录、导入所选程序并验证版本。',
      tool.id==='codearts'?'未找到兼容程序时，在向导点「查看可安装的码道版本」，核对后点「安装这个版本」。':'未找到兼容程序时，点「生成固定版本安装计划」，核对版本后点「确认安装此版本」。',
    ] : []), template,
  ].join('\n')};
}

module.exports={installationPolicy,createInstallationGuide};
