'use strict';
const crypto = require('node:crypto');
const {repository} = require('../../catalog/src/discovery');
const fail = code => Object.assign(new Error(code), {code});
const canceled = signal => {if(signal?.aborted)throw fail('E_TASK_CANCELLED');};
const md = s => String(s||'').replace(/[\r\n\[\]<>`*\\]/g,' ').slice(0,600);
const localTime = s => Number.isFinite(Date.parse(s))?new Date(s).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）':'未提供';
function discoveryContext(store, task) {
  const prior=store.list(task.ownerId,task.deviceId).filter(t=>t.taskId!==task.taskId && t.kind==='chat' &&
    t.sessionId===task.sessionId && t.state==='succeeded' && t.result?.discovery?.version===1).at(-1);
  return prior ? {checkedAt:prior.result.discovery.checkedAt,candidates:prior.result.discovery.candidates.slice(0,8)} : {candidates:[]};
}
function hasAddIntent(text) {
  return /(添加|加入|加到|收藏|保存到|收进|收录到|\badd\b|\bsave\b|\bbookmark\b)/i.test(text) &&
    !/(?:不要|别|不必|不需要|禁止|勿|无需|不).{0,5}(?:添加|加入|加到|收藏|保存到|收进|收录)|(?:do not|don't|never)\s+(?:add|save|bookmark)/i.test(text);
}
function formatSearch(data) {
  const lines=[`查询主题：${md(data.query)}。查询时间：${localTime(data.checkedAt)}。`];
  if(data.sort==='stars')lines.push('按平台当前总 Star 数排序；不代表近期增长或实际安装量。');
  if(data.sort==='updated')lines.push('按可获取的最后推送/更新时间排序；未提供日期的中心项目不能用于判断近期热度。');
  if(data.filters.length)lines.push('必须有资料依据的筛选条件：'+data.filters.map(md).join('、')+'。');
  if(!data.candidates.length)lines.push('本次查询未找到有资料支持、符合条件的项目。可减少筛选条件或改用其他关键词继续搜索。');
  const names={harmonyos:'HarmonyOS',openharmony:'OpenHarmony',both:'同时提及 HarmonyOS / OpenHarmony',unknown:'平台待确认'};
  data.candidates.forEach((c,i)=>{
    lines.push(`\n${i+1}. [${md(c.name)}](${c.repository}) · ${names[c.ecosystem]||names.unknown} · ${c.origin==='center'?'中心目录':c.origin}`,
      md(c.summary)||'暂无简介。',
      `许可：${md(c.license)||'待核实，公开仓库不等于已确认开源许可'}；Star：${c.stars??'未提供'}；最后推送/更新：${localTime(c.updatedAt)}。`);
    if(c.commit)lines.push('中心固定版本：'+c.commit+(c.subPath?'；工程目录：'+md(c.subPath):''));
    if(c.importedStars>0)lines.push(`平台另列镜像导入 Star：${c.importedStars}，未计入上面的本站 Star 数。`);
    for(const m of c.matches)lines.push(`匹配“${md(m.feature)}”的资料摘录：${md(m.excerpt)}`);
    if(c.kind==='collection')lines.push('这是资源/项目合集，不能直接视为可安装 APP。');
    if(c.kind==='component')lines.push('这是组件、框架或教程工程，需要核对其中的示例或应用工程目录。');
    if(c.kind==='demo')lines.push('这是演示或示例工程，需要核对工程目录和适配条件。');
    lines.push('依据为仓库/目录资料，运行效果和设备兼容性尚未实测。');
  });
  for(const w of data.warnings)lines.push(`部分查询未完成：${w.source}（${w.code}），请稍后重试。`);
  if(data.sources.some(s=>s.stale))lines.push('中心内容来自缓存或备用清单，可能过期。');
  if(data.sources.some(s=>s.dateUnavailable))lines.push('中心目录未提供更新时间，其项目未纳入本次“近期”筛选。');
  if(data.candidates.length)lines.push('\n可以说“把第几个加入我的收藏”，或给出仓库根链接和工程目录。添加后仍需独立检查、构建和安装。');
  lines.push('查询范围有限，不代表全网完整排名。');
  return lines.join('\n');
}
async function runDiscoveryAction({action,task,store,workspaceApi,signal,onProgress=()=>{}}) {
  canceled(signal);
  if(action.type==='source.search') {
    onProgress('searching_sources');
    if(typeof workspaceApi.discoverApplications!=='function')throw fail('E_DISCOVERY_UNAVAILABLE');
    const {type,confidence,...args}=action;
    const data=await workspaceApi.discoverApplications(args,{signal});
    canceled(signal);
    data.candidates=data.candidates.map(c=>({...c,candidateId:'pick-'+crypto.createHash('sha256')
      .update(JSON.stringify([task.ownerId,task.deviceId,task.sessionId,c.repository,c.commit,c.subPath])).digest('hex').slice(0,16)}));
    return {summary:formatSearch(data),discovery:data};
  }
  if(action.type!=='source.add')throw fail('E_DISCOVERY_ACTION');
  if(!hasAddIntent(task.text))throw fail('E_SOURCE_ADD_INTENT');
  if(typeof workspaceApi.resolveApplicationSource!=='function'||typeof workspaceApi.addApplicationSource!=='function')throw fail('E_DISCOVERY_UNAVAILABLE');
  let input;
  if(action.candidateId) {
    const choices=discoveryContext(store,task).candidates;
    const c=choices.find(c=>c.candidateId===action.candidateId);
    if(!c)throw fail('E_DISCOVERY_SELECTION');
    const ordinal=/第\s*([一二三四五六七八1-8])\s*(?:个|项|条|款)/.exec(task.text);
    if(ordinal) {
      const n='一二三四五六七八'.indexOf(ordinal[1]);
      const expected=choices[n<0?Number(ordinal[1])-1:n];
      if(expected?.candidateId!==c.candidateId)throw fail('E_DISCOVERY_SELECTION');
    }
    input={name:c.name,repository:c.repository,subPath:c.subPath||'',...(c.commit?{commit:c.commit}:{ref:'HEAD'})};
  }else {
    const selected=repository(action.repository);
    const urls=task.text.match(/https:\/\/[^\s<>"'，。；、)]+/g)||[];
    if(!urls.some(url=>{try{return repository(url).url===selected.url;}catch{return false;}}))throw fail('E_DISCOVERY_SELECTION');
    input={repository:selected.url,ref:action.ref,subPath:action.subPath};
  }
  // A resolved, durable pin is reused if this accepted operation is retried.
  const current=store.get(task.taskId,task.ownerId,task.deviceId);
  onProgress('resolving_source');
  let fixed=current.result?.sourceResolution;
  if(!fixed) {
    fixed=input.commit?input:await workspaceApi.resolveApplicationSource(input,{signal});
    canceled(signal);
    store.transition(task.taskId,{state:'running',stage:'discussing',result:{sourceResolution:fixed}});
  }
  canceled(signal);
  onProgress('adding_source');
  const project=await workspaceApi.addApplicationSource(fixed,{signal});
  return {summary:`已加入你的收藏：[${md(project.name)}](${project.repository})。\n固定版本：${project.commit}\n工程目录：${md(project.subPath)||'仓库根目录'}。\n当前尚未执行源码检查、构建、签名或安装；可以在“我的收藏”继续检查。`,
    sourceResolution:fixed,sourceAdded:{projectId:project.id,repository:project.repository,commit:project.commit,subPath:project.subPath}};
}
const errorMessages={
  E_DISCOVERY_UNAVAILABLE:'此工作室尚未接入聊天发现工具，请升级个人工作室；仍可在发现页和我的收藏操作。',
  E_DISCOVERY_SELECTION:'无法确认你选中的项目，请重新搜索后说明编号，或提供仓库根链接。',
  E_SOURCE_ADD_INTENT:'本条消息没有明确要求添加来源，尚未写入；可说“把第二个加入我的收藏”。',
  E_DISCOVERY_REF:'无法取得可核验的固定版本，请检查仓库地址、分支或提交后重试。',
  E_DISCOVERY_REPOSITORY:'请提供 GitHub、Gitee 或 GitCode 的公网 HTTPS 仓库根链接。',
  E_DISCOVERY_NETWORK:'公开仓库查询暂不可用，请检查工作室网络后重试。',
  E_DISCOVERY_RATE_LIMIT:'公开仓库服务暂时限流，请稍后重试。',
  E_DISCOVERY_TIMEOUT:'公开仓库查询超时，请减少条件或稍后重试。',
  E_REPOSITORY:'仓库地址未通过检查，请提供不含凭据的公网 HTTPS 仓库链接。',
  E_SUBPATH:'工程目录无效，请使用仓库内的相对目录。'
};
module.exports={discoveryContext,runDiscoveryAction,hasAddIntent,errorMessages};
