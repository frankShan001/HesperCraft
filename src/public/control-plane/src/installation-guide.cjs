'use strict';
const fs=require('node:fs');
const path=require('node:path');

function installationPolicy(tool) {
  const mode=tool.supportTier==='not_compatible'?'unavailable':
    tool.supportTier==='manual_guided'?'ai_assisted':'integrated';
  return {mode,recipe:mode==='integrated'?(tool.packageName?'npm':'offline_native'):null,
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
    `安装方式：${policy.mode==='integrated'?'项目已有集成安装配方，可优先在管理台安装；协同安装作为补充。':'由用户自己的 AI 协同安装；暂未纳入本项目集成安装。'}`,
    `已有执行适配：${tool.executionAdapter===true?'是，仍须验证所选版本、隔离运行与授权。':'否，安装成功后仍需实现接入适配，不能直接激活。'}`,
    `目录参考包名：${text(tool.packageName)}`,
    '本说明不含 SSH 地址、账号、令牌或其他凭据；由用户在其信任的环境中提供目标信息。', '',
    '## 官方参考入口',...sources.map(source=>`- ${source}`),'',
    '以上入口用于查证当前安装方法，不自动执行网页命令；若官方已经迁移，请沿官方链接核实并在交接报告记录。', '',
    template,
  ].join('\n')};
}

module.exports={installationPolicy,createInstallationGuide};
