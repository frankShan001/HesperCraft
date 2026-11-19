(() => {
  'use strict';
  const HC=window.HC;
  const {$,el,api,button,tag,statusLabels,kindLabels,pageError,state,time,navigate,notify,download,register}=HC;
  let detailEpoch=0;
  $('detail-dialog').addEventListener('close',()=>++detailEpoch);
  function params(value){const q=new URLSearchParams();for(const [k,v] of Object.entries(value))if(v!==''&&v!==null&&v!==undefined)q.set(k,String(v));return q.toString();}
  const scope=item=>({ownerId:item.ownerId,deviceId:item.deviceId});
  const routeFor=(type,item,extra={})=>'/factory/'+type+'/'+encodeURIComponent(item[type==='applications'?'appId':type==='sessions'?'sessionId':'taskId'])+'?'+params({...scope(item),...(type==='sessions'&&item.deleted?{deleted:'only'}:{}),...extra});
  const errorBox=e=>el('div',{className:'empty-state'},el('strong',{text:'暂时无法读取'}),el('span',{text:e.message||e.code||'请刷新后重试。'}));
  const empty=(title,text)=>el('div',{className:'empty-state'},el('strong',{text:title}),el('span',{text}));
  const appType=value=>({app:'普通应用',atomicService:'元服务'})[value]||'未确认';
  const stageLabel=value=>({repository:'仓库操作',repository_checking:'核对远端结果',queued:'等待执行',resume_queued:'等待继续执行',preparing:'准备环境',signing_identity:'准备签名身份',building_identity:'构建签名身份',verifying_identity:'核验签名身份',discussing:'AI 交流',searching_sources:'查找源码',resolving_source:'确认源码',generating:'生成源码',inspecting:'检查源码',checking:'检查',building:'构建',build:'构建',repairing:'修复源码',signing:'签名',transferring:'传输安装包',installing:'安装',verifying:'核验安装',delivering:'交付',completed:'已完成',succeeded:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断',waiting_download:'等待下载安装',waiting_configuration:'等待配置',waiting_device:'等待设备',waiting_input:'等待输入'})[value]||value||'—';
  function appImage(a){const placeholder=()=>el('span',{className:'app-icon app-placeholder',text:'暂无图标',title:'该版本暂无可用图标'});return typeof a.iconDataUri==='string'&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(a.iconDataUri)?el('img',{className:'app-icon',src:a.iconDataUri,alt:(a.name||'应用')+'图标',onError:e=>e.currentTarget.replaceWith(placeholder())}):placeholder();}
  function table(headers,rows){return el('div',{className:'table-wrap'},el('table',{className:headers[0]==='操作'?'task-table':headers[0]==='应用'?'apps-table':'event-table'},el('thead',{},el('tr',{},headers.map(t=>el('th',{scope:'col',text:t})))),el('tbody',{},rows.map(cells=>el('tr',{},cells.map(v=>el('td',{},v)))))));}
  function facts(entries){return el('dl',{className:'detail-grid'},entries.flatMap(([k,v])=>[el('dt',{text:k}),el('dd',{},v??'—')]));}
  function pager(data,action){const previous=button('上一页',()=>action(data.page-1));previous.disabled=data.page<=1;const next=button('下一页',()=>action(data.page+1));next.disabled=!data.hasMore;return el('div',{className:'pagination'},el('span',{text:'共 '+data.total+' 条 · 第 '+data.page+' 页'}),el('div',{className:'toolbar'},previous,next));}
  function external(value,label){try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password)return el('span',{text:label||'—'});return el('a',{href:u.href,target:'_blank',rel:'noopener noreferrer',text:label||u.hostname});}catch{return el('span',{text:label||'—'});}}
  async function copy(text){try{await navigator.clipboard.writeText(text);notify('已复制');}catch{notify('浏览器未允许复制，请选中文字后手动复制。',true);}}
  function showDetail(kind,title){const epoch=++detailEpoch;$('detail-kind').textContent=kind;$('detail-title').textContent=title;$('detail-body').replaceChildren(el('p',{className:'muted',text:'正在读取…'}));if(!$('detail-dialog').open)$('detail-dialog').showModal();return epoch;}
  async function fullText(item,field){let offset=0,text='';for(let n=0;n<128;n++){const v=await api(routeFor('tasks',item,{field,offset,textLimit:8192}));text+=v.content||'';if(!v.hasMore)return text;if(!Number.isSafeInteger(v.nextOffset)||v.nextOffset<=offset)throw Error('全文分页异常');offset=v.nextOffset;}return text+'\n[内容较长，当前显示前 1 MiB]';}
  function inlineText(value){
    const fragment=document.createDocumentFragment();
    const pattern=/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https:\/\/[^\s)]+\))/g;
    let position=0;
    for(const m of value.matchAll(pattern)){fragment.append(document.createTextNode(value.slice(position,m.index)));const token=m[0];
      if(token.startsWith('`'))fragment.append(el('code',{text:token.slice(1,-1)}));
      else if(token.startsWith('**'))fragment.append(el('strong',{text:token.slice(2,-2)}));
      else{const cut=token.indexOf('](');fragment.append(external(token.slice(cut+2,-1),token.slice(1,cut)));}
      position=m.index+token.length;
    }fragment.append(document.createTextNode(value.slice(position)));return fragment;
  }
  function richText(text){
    const root=el('div',{className:'rich-text'}),lines=String(text||'暂无内容').split('\n');let code=null,list=null;
    for(const line of lines){
      if(/^\s*```/.test(line)){if(code!==null){root.append(el('pre',{},el('code',{text:code.join('\n')})));code=null;}else code=[];list=null;continue;}
      if(code!==null){code.push(line);continue;}
      if(!line.trim()){list=null;continue;}
      const heading=line.match(/^#{1,4}\s+(.+)/),bullet=line.match(/^\s*[-*]\s+(.+)/),number=line.match(/^\s*\d+\.\s+(.+)/);
      if(heading){root.append(el('h3',{},inlineText(heading[1])));list=null;}
      else if(bullet||number){const type=bullet?'ul':'ol';if(!list||list.tagName.toLowerCase()!==type){list=el(type);root.append(list);}list.append(el('li',{},inlineText((bullet||number)[1])));}
      else if(line.startsWith('> ')){root.append(el('blockquote',{},inlineText(line.slice(2))));list=null;}
      else{root.append(el('p',{},inlineText(line)));list=null;}
    }if(code!==null)root.append(el('pre',{},el('code',{text:code.join('\n')})));return root;
  }
  function textBlock(title,text){return el('section',{className:'stack'},el('div',{className:'section-head'},el('h3',{text:title}),button('复制',()=>copy(text))),el('pre',{className:'text-body',text:text||'暂无内容'}));}
  const outputNames={build:'构建输出','verify-app':'应用签名校验输出','verify-profile':'Profile 校验输出',unpack:'源码解包输出'};
  const knownTaskErrors={
    E_SANDBOX_COMMAND:['隔离构建未完成','请查看已保存的隔离构建诊断；若没有输出，请检查构建环境。'],
    E_AGC_REJECTED:['AGC 请求被拒绝','请核对 AGC 项目、账号权限和原申请记录。'],
    E_AGC_CERT_CREATE_REJECTED:['AGC 证书创建被拒绝','请核对账号证书数量、权限和现有材料；不要重建或删除证书。'],
    E_EXTERNAL_SIGN_UNCERTAIN:['外部签名结果未确认','请先核对原操作及签名材料，不要直接重试或重建身份。']
  };
  const errorTitle=code=>knownTaskErrors[code]?.[0]||'操作失败';
  const errorAdvice=(code,next)=>knownTaskErrors[code]?.[1]||next||'';
  function readableBytes(value){
    if(!Number.isSafeInteger(value)||value<0)return '';
    const exact=value.toLocaleString('en-US')+' 字节';
    if(value<1024)return exact;
    const units=['KB','MB','GB','TB','PB'];let amount=value,unit=-1;
    do{amount/=1024;unit++;}while(amount>=1024&&unit<units.length-1);
    return amount.toFixed(1).replace(/\.0$/,'')+' '+units[unit]+'（'+exact+'）';
  }
  function logStatus(event,current){
    const original=event.state;
    if(!['running','queued','waiting_download','waiting_configuration','waiting_device','waiting_input','cancelling'].includes(original))return {label:statusLabels[original]||original||'状态未知',kind:original};
    const validSeq=value=>Number.isSafeInteger(value)&&value>0;
    if(!validSeq(event.seq)||!validSeq(current?.seq))return {label:'过程记录',kind:''};
    if(event.seq<current.seq)return {label:'已结束',kind:''};
    if(event.seq===current.seq&&original===current.state)return {label:statusLabels[original]||original,kind:original};
    return {label:'过程记录',kind:''};
  }
  function logDetails(event){const d=event.detail||{},rows=[];
    if(Number.isSafeInteger(d.fileCount))rows.push(['文件数',String(d.fileCount)]);
    if(Number.isSafeInteger(d.attempt))rows.push(['尝试次数',String(d.attempt)]);
    if(readableBytes(d.artifactBytes))rows.push(['产物大小',readableBytes(d.artifactBytes)]);
    if(d.errorCode)rows.push(['阶段错误代码',d.errorCode]);
    if(typeof d.diagnostic==='string'&&d.diagnostic)rows.push(['构建诊断',d.diagnostic+(d.diagnosticTruncated?'\n[前文已省略，仅显示末尾片段]':'')]);
    if(Array.isArray(d.files)&&d.files.length)rows.push(['涉及文件',d.files.join('\n')]);
    for(const [key,label] of [['added','新增'],['modified','修改'],['removed','删除']])if(Array.isArray(d.changes?.[key])&&d.changes[key].length)rows.push([label+'文件',d.changes[key].join('\n')]);
    return rows;
  }
  function logEventText(event,current){const error=event.error||{},details=logDetails(event);return [time(event.at)+' · '+stageLabel(event.stage)+' · '+logStatus(event,current).label,event.message||'',error.code?errorTitle(error.code)+'（'+error.code+'）':'',errorAdvice(error.code,error.next)?'处理建议：'+errorAdvice(error.code,error.next):'',error.message?'原始错误说明：'+error.message:'',...details.map(([label,value])=>label+'：'+value)].filter(Boolean).join('\n');}
  function logEventCard(event,current){const error=event.error||{},details=logDetails(event),failed=event.state==='failed'||!!error.code||!!event.detail?.errorCode,status=logStatus(event,current);
    const compact=!event.message&&!error.code&&!error.message&&!error.next&&!details.length;
    const card=el('article',{className:'task-log-event'+(failed?' failed':'')+(compact?' compact':'')},el('div',{className:'task-log-head'},el('strong',{text:stageLabel(event.stage)}),tag(status.kind,status.label),el('time',{text:time(event.at)})));
    if(typeof event.message==='string'&&event.message)card.append(el('p',{className:'task-log-message',text:event.message}));
    if(error.code)card.append(el('p',{className:'feedback error',text:errorTitle(error.code)+'（'+error.code+'）'}));
    if(errorAdvice(error.code,error.next))card.append(el('p',{className:'help',text:'处理建议：'+errorAdvice(error.code,error.next)}));
    if(error.message){const raw=el('details',{className:'task-log-raw'},el('summary',{text:'原始错误说明'}),el('p',{text:error.message}));card.append(raw);}
    if(details.length)card.append(facts(details));
    return card;
  }
  function outputCard(output){const name=outputNames[output.kind]||'操作输出';return el('section',{className:'task-output'},el('div',{className:'section-head'},el('h3',{text:name}),...(output.truncated?[tag('warning','前文已省略')]:[])),el('pre',{text:output.content||'无可查看内容'}));}
  async function openTask(item){
    const epoch=showDetail(kindLabels[item.kind]||'操作详情',item.title||item.taskId);
    try{
      const [detail,request,answer]=await Promise.all([api(routeFor('tasks',item)),fullText(item,'request'),fullText(item,'summary')]);
      if(epoch!==detailEpoch)return;
      let t=detail.item;const tabs=el('div',{className:'tabs'}),content=el('div',{className:'stack'});let logRequest=0;
      const detailButton=el('button',{type:'button',text:'操作详情',className:'active'}),logsButton=el('button',{type:'button',text:'操作日志'});
      function renderDetail(){++logRequest;detailButton.classList.add('active');logsButton.classList.remove('active');content.replaceChildren(facts([['操作状态',tag(t.state)],['操作类型',kindLabels[t.kind]||t.kind],['当前阶段',stageLabel(t.stage)],['发起时间',time(t.createdAt)],['最近更新',time(t.updatedAt)],['操作 ID',t.taskId],...(t.errorCode?[['错误',t.errorCode]]:[])]),...(t.errorNext?[el('p',{className:'feedback',role:'status',text:'处理建议：'+t.errorNext})]:[]),textBlock('原始指令',request),textBlock('执行结果',answer));}
      async function renderLogs(page=1){
        const requestId=++logRequest;detailButton.classList.remove('active');logsButton.classList.add('active');content.replaceChildren(el('p',{className:'muted',text:'正在读取第 '+page+' 页执行记录…'}));
        try{const [result,latest]=await Promise.all([api('/factory/tasks/'+encodeURIComponent(t.taskId)+'/logs?'+params({...scope(t),page,pageSize:10})),api(routeFor('tasks',item)).catch(()=>null)]);
          if(epoch!==detailEpoch||requestId!==logRequest||!logsButton.classList.contains('active'))return;
          if(latest?.item)t=latest.item;
          const events=Array.isArray(result.items)?result.items:[],outputs=page===1&&Array.isArray(result.outputs)?result.outputs:[];
          const exportText=[`操作 ${t.taskId} · 日志第 ${page} 页`,...events.map(e=>logEventText(e,latest?.item)),...outputs.map(o=>[outputNames[o.kind]||'操作输出',o.content||'',o.truncated?'[前文已省略，仅显示末尾片段]':''].join('\n'))].join('\n\n');
          const actions=el('div',{className:'toolbar'},button('刷新本页',()=>void renderLogs(page)),button('复制本页',()=>copy(exportText)),button('下载本页',()=>download('task-'+t.taskId+'-logs-'+page+'.txt',exportText)));
          if(!events.length&&!outputs.length)for(const b of actions.querySelectorAll('button'))if(b.textContent!=='刷新本页')b.disabled=true;
          const timeline=el('div',{className:'task-log-list'},...(events.length?events.map(e=>logEventCard(e,latest?.item)):[empty('没有持久化执行事件','此操作没有可查看的阶段记录；旧操作可能未保存详细日志。')]));
          const outputSection=page===1?el('section',{className:'task-log-outputs'},el('h3',{text:'构建与签名输出'}),el('p',{className:'help',text:'仅展示可信工作区中可读取的脱敏末尾片段；前文可能省略。旧操作可能没有留存输出。'}),...(outputs.length?outputs.map(outputCard):[empty('没有可查看的输出','旧操作或未留存可信工作区日志时，这里不会补造内容。')])):null;
          const hasCompact=events.some(e=>!e.message&&!e.error?.code&&!e.error?.message&&!e.error?.next&&!logDetails(e).length);
          const lastError=events.slice().reverse().find(e=>e.error?.code)?.error;
          const lastEvent=events[events.length-1],summaryState=latest?.item?.state||(['succeeded','failed','interrupted','cancelled'].includes(lastEvent?.state)?lastEvent.state:t.state);
          const failureCode=lastError?.code||t.errorCode,advice=errorAdvice(failureCode,lastError?.next||t.errorNext);
          const failure=failureCode&&summaryState==='failed'?el('div',{className:'task-failure-summary'},el('strong',{text:errorTitle(failureCode)+'（'+failureCode+'）'}),...(advice?[el('p',{text:'处理建议：'+advice})]:[])):null;
          content.replaceChildren(el('div',{className:'section-head task-log-toolbar'},el('div',{},el('h3',{text:'执行记录'}),el('p',{className:'help',text:'按执行顺序显示真实保存的事件；本页 '+events.length+' 条。'})),tag(summaryState),actions),...(failure?[failure]:[]),...(hasCompact?[el('p',{className:'help',text:'部分历史阶段仅保存了时间、状态和阶段，未留存更多细节。'})]:[]),timeline,...(outputSection?[outputSection]:[]),pager(result,p=>void renderLogs(p)));
        }catch(e){if(epoch===detailEpoch&&requestId===logRequest)content.replaceChildren(errorBox(e));}
      }
      detailButton.addEventListener('click',renderDetail);logsButton.addEventListener('click',()=>void renderLogs());
      tabs.append(detailButton,logsButton);$('detail-body').replaceChildren(tabs,content);renderDetail();
    }catch(e){if(epoch===detailEpoch)$('detail-body').replaceChildren(errorBox(e));}
  }
  async function openApp(item){
    const epoch=showDetail('应用详情',item.name||'未命名应用');
    try{
      const result=await api(routeFor('applications',item,{pageSize:20}));if(epoch!==detailEpoch)return;
      const a=result.item,versionList=el('div',{className:'stack'});
      function versions(data){
        const entries=data.versions||{items:[],total:0,page:1,hasMore:false};versionList.replaceChildren(el('h3',{text:'版本记录'}));
        for(const v of entries.items)versionList.append(el('section',{className:'version-card stack'},el('div',{className:'section-head'},el('strong',{text:v.versionName||String(v.versionCode||'版本')}),tag(v.state||'succeeded')),facts([['完成时间',time(v.updatedAt||v.createdAt)],['版本号',v.versionCode],['操作',v.taskId||'—']]),v.taskId?button('查看制作操作',()=>openTask({...v,...scope(a),title:a.name})):null));
        if(!entries.items.length)versionList.append(empty('暂无版本记录','成功构建交付后，会保留独立的版本记录。'));
        versionList.append(pager(entries,async p=>{try{const next=await api(routeFor('applications',a,{page:p,pageSize:20}));if(epoch===detailEpoch)versions(next);}catch(e){notify(e.message,true);}}));
      }
      $('detail-body').replaceChildren(el('div',{className:'app-title app-detail-heading'},appImage(a),el('div',{},el('h2',{text:a.name||'未命名应用'}),el('p',{className:'help',text:appType(a.bundleType)+' · '+(a.versionName||'待交付')}))),facts([['包名',a.bundleName],['应用类型',appType(a.bundleType)],['最新交付版本',a.versionName||'待交付'],['创建时间',time(a.createdAt)],['最近更新',time(a.updatedAt)],['手机安装状态','需由手机核对'],['应用 ID',a.appId]]),a.sourceRef?el('section',{className:'stack'},el('h3',{text:'源码来源'}),facts([['仓库',external(a.sourceRef.repository,a.sourceRef.repository)],['源码版本',a.sourceRef.commit],['工程目录',a.sourceRef.subPath||'/']])):el('p',{className:'help',text:'个人创作的源码由当前工作室保存。'}),versionList);versions(result);
    }catch(e){if(epoch===detailEpoch)$('detail-body').replaceChildren(errorBox(e));}
  }
  const taskRows=items=>items.map(t=>[el('div',{},el('button',{type:'button',className:'text-button table-title',text:t.title||kindLabels[t.kind]||t.taskId,title:t.title||t.taskId,onClick:()=>openTask(t)})),kindLabels[t.kind]||t.kind,tag(t.state),el('span',{className:'nowrap',text:time(t.updatedAt||t.createdAt)}),button('查看',()=>openTask(t))]);
  let overviewTimer,overviewEpoch=0;
  register('overview',{async load(){
    const epoch=++overviewEpoch;
    clearTimeout(overviewTimer);
    const root=$('overview-root');
    if(!root.children.length)root.append(el('div',{className:'page-loading',text:'正在读取工作室状态…'}));
    const settled=await Promise.allSettled([api('/factory/summary'),api('/status'),api('/setup'),api('/signing/agc')]);
    if(state.page!=='overview'||epoch!==overviewEpoch)return;
    const [summary,status,setup,signing]=settled.map(result=>result.status==='fulfilled'?result.value:null);
    if(!summary&&!status&&!setup&&!signing)throw settled[0].reason;
    const [signingTone,signingLabel]=HC.signingBadge(signing?.state);
    const counts=summary?.counts,states=counts?.states||{},running=(states.running||0)+(states.queued||0),attention=(states.failed||0)+(states.interrupted||0);
    const stats=el('div',{className:'stat-grid'});for(const [label,value,note] of [['应用',counts?.applications,'个人工作室管理的应用'],['会话',counts?.sessions,'工厂助手历史交流'],['进行中',counts?running:null,'执行中与排队中的操作'],['失败 / 中断',counts?attention:null,'保留执行记录，便于排查']])stats.append(el('div',{className:'stat-card'},el('p',{className:'stat-label',text:label}),el('p',{className:'stat-value',text:value??'—'}),el('p',{className:'stat-note',text:note})));
    const recent=el('section',{className:'panel'},el('div',{className:'section-head'},el('h3',{text:'近期操作'}),button('全部操作',()=>navigate('tasks'))),summary?(summary.recentTasks.length?table(['操作','类型','状态','更新',''],taskRows(summary.recentTasks)):empty('暂时没有操作','从手机创作或安装应用后，可在这里查看进度。')):empty('操作状态暂不可用','其他工作室状态仍可查看，请刷新重试。'));
    const services=el('section',{className:'panel'},el('div',{className:'section-head'},el('h3',{text:'工作室运行'}),button('工作室设置',()=>navigate('settings'))));
    const map={active:['运行中','good'],inactive:['未启动','warning'],failed:['异常','failed'],unknown:['待检查','']};
    for(const [name,value] of [['管理服务',['已连接','good']],['执行服务',map[status?.foreman]||map.unknown],['连接中继',map[status?.relay]||map.unknown],['构建环境',status?.buildConfigured===true?['已配置','good']:status?.buildConfigured===false?['未配置','warning']:['未检查','']],['应用签名',[signingLabel,signingTone]],['AI 账号',setup?.authorization==='authorized'?['已授权','good']:setup?.authorization==='unauthorized'?['需要授权','warning']:['待检查','']]])services.append(el('div',{className:'list-row'},el('span',{text:name}),tag(value[1],value[0])));
    services.append(el('p',{className:'help',text:'运行与配置状态分别显示；实际装机结果以交付操作和手机回执为准。'}));
    root.replaceChildren(stats,el('div',{className:'overview-grid'},recent,el('div',{className:'stack'},services,el('section',{className:'panel stack'},el('h3',{text:'常用管理'}),button('查看应用与版本',()=>navigate('applications')),button('查阅会话历史',()=>navigate('sessions')),button('排查工作室日志',()=>navigate('logs'))))));
    if(settled.some(r=>r.status==='rejected'))pageError(settled.find(r=>r.status==='rejected').reason);
    overviewTimer=setTimeout(()=>{if(state.page==='overview'&&document.visibilityState==='visible')void HC.controller('overview').load().catch(pageError);},30000);},pause(){clearTimeout(overviewTimer);},stop(){overviewEpoch++;clearTimeout(overviewTimer);}});
  function collection(name,{headers,render,pageSize=20,filters=[]}){
    let mounted=false,currentPage=1,version=0,hasResults=false;const values={},root=$(name+'-root');let body,pagination,readState;
    async function load(){
      if(!mounted){
        const panel=el('section',{className:'panel'}),form=el('form',{className:'toolbar'}),search=el('input',{type:'search',placeholder:name==='applications'?'搜索应用名称或包名':'搜索操作内容或 ID','aria-label':'搜索'});form.append(search);
        for(const [key,label,options] of filters){const select=el('select',{'aria-label':label},options.map(([value,text])=>el('option',{value,text})));select.addEventListener('change',()=>{values[key]=select.value;currentPage=1;void load().catch(pageError);});form.append(select);}
        form.append(button('搜索',()=>{},'secondary',{type:'submit'}));form.addEventListener('submit',e=>{e.preventDefault();values.query=search.value.trim();currentPage=1;void load().catch(pageError);});
        body=el('div');pagination=el('div');readState=el('p',{className:'feedback',role:'status'});panel.append(form,readState,body,pagination);root.append(panel);mounted=true;
      }
      const epoch=++version;readState.textContent=hasResults?'正在更新，当前显示上次结果…':'正在读取…';readState.classList.remove('error');body.setAttribute('aria-busy','true');for(const b of pagination.querySelectorAll('button'))b.disabled=true;
      try{
        const data=await api('/factory/'+name+'?'+params({...values,page:currentPage,pageSize}));if(epoch!==version)return {ok:false};
        body.replaceChildren(data.items.length?table(headers,render(data.items)):empty(name==='applications'?'没有匹配的应用':'没有匹配的操作',name==='applications'?'从手机创作或安装应用后会出现在这里，也可调整搜索条件。':'试试其他关键词或状态。'));
        pagination.replaceChildren(pager(data,p=>{currentPage=p;void load().catch(pageError);}));readState.textContent='';hasResults=true;if(state.page===name)$('page-feedback').textContent='';
      }catch(e){if(epoch!==version)return {ok:false};readState.textContent=hasResults?'读取失败，当前显示上次成功读取的结果，尚未应用本次筛选。':'读取失败，请刷新重试。';readState.classList.add('error');if(!hasResults)body.replaceChildren(errorBox(e));throw e;}
      finally{if(epoch===version)body.setAttribute('aria-busy','false');}
    }
    return {load,stop(){version++;}};
  }
  register('applications',collection('applications',{pageSize:8,headers:['应用','类型','交付版本','最近更新',''],render:items=>items.map(a=>{const image=appImage(a);return [el('div',{className:'app-title'},image,el('div',{},el('button',{type:'button',className:'text-button table-title',text:a.name||'未命名应用',onClick:()=>openApp(a)}),el('span',{className:'table-sub',text:a.bundleName||a.appId}))),appType(a.bundleType),a.versionName||'待交付',time(a.updatedAt),button('详情',()=>openApp(a))];})}));
  register('tasks',collection('tasks',{headers:['操作','类型','状态','最近更新',''],render:taskRows,filters:[['state','操作状态',[['','全部状态'],['running','执行中'],['queued','排队中'],['waiting_download','等待下载安装'],['waiting_configuration','等待配置'],['waiting_device','等待设备'],['waiting_input','等待输入'],['cancelling','正在取消'],['succeeded','已完成'],['failed','失败'],['interrupted','已中断'],['cancelled','已取消']]],['taskKind','操作类型',[['','全部类型'],['chat','助手交流'],['create','创作应用'],['improve','修改应用'],['external_install','源码构建安装']]]]}));
  let sessionsMounted=false,sessionPage=1,sessionItems=[],sessionSelected='',sessionEpoch=0,sessionFilter='',sessionTool='',sessionQuery='',sessionLeft,sessionRight,sessionPagination,sessionListEpoch=0,sessionViewKey='',sessionCurrent=null,sessionReading=false,sessionReadEpoch=0;
  const cliNames={codearts:'华为云码道 / CodeArts',codebuddy:'CodeBuddy',dsh:'DeepSeek Harness',qwen:'Qwen Code',gemini:'Gemini CLI',codex:'Codex',claude:'Claude Code'};
  const sessionCli=s=>s.deleted?'已删除 · 只读历史':s.toolBindingUnknown?'历史 AI 工具无法确认':(cliNames[s.boundToolId||s.toolId]||s.boundToolId||s.toolId||'尚未选择 AI 工具')+((s.boundToolId)?' · 已绑定':' · 待开始')+(s.availability&&!s.availability.canSend?' · '+s.availability.label:'');
  function sessionKeyFor(s){return [s.ownerId,s.deviceId,s.sessionId].join(':');}
  function renderNativeRows(result,item,epoch,messages){
    for(const event of [...result.items].reverse()){
      const labels={factory_applications:'查询应用与版本',harmony_project_prepare:'准备鸿蒙工程',harmony_project_install:'签名并交付应用'},key=(event.title||'').split('__').at(-1);
      const toolTitle=['DeferExecuteTool','调用节点工具'].includes(event.title)?'调用工作室工具':Object.hasOwn(labels,key)?labels[key]:(event.title||'调用工作室工具').replace(/节点/g,'工作室');
      const role=event.type==='user'?'你':event.type==='message'?'AI':event.type==='tool'?toolTitle:event.title||'执行过程';
      const text=el('div',{},event.type==='message'?richText(event.text):el('pre',{className:'text-body',text:event.text}));let currentText=event.text;
      const controls=el('div',{className:'message-head'},el('span',{text:role+' · '+time(event.at)}),button('复制',()=>copy(currentText),'secondary'));
      const body=event.type==='tool'||event.type==='plan'?el('details',{},el('summary',{text:role+(event.status?' · '+(statusLabels[event.status]||event.status):'')}),text):el('article',{className:'message '+(event.type==='user'?'user':'assistant')},controls,text);
      if(event.textTruncated){const expand=button('展开完整内容（约 '+event.textLength+' 字）',async()=>{
        if(expand.disabled)return;expand.disabled=true;expand.textContent='正在读取完整内容…';
        try{let offset=0,full='',more=true;for(let n=0;n<1024&&more;n++){const chunk=await api(routeFor('sessions',item,{eventSeq:event.seq,offset,textLimit:8192}));if(epoch!==sessionEpoch||!text.isConnected)return;if(chunk.nextOffset<=offset&&chunk.hasMore)throw Error('读取未取得进展');full+=chunk.content;offset=chunk.nextOffset;more=chunk.hasMore;}if(more)throw Error('内容过长，请稍后重试');currentText=full;text.replaceChildren(event.type==='message'?richText(full):el('pre',{className:'text-body',text:full}));expand.remove();}
        catch(e){if(epoch===sessionEpoch&&expand.isConnected){expand.disabled=false;expand.textContent='完整内容读取未完成，点击重试';}}
      });body.append(expand);}messages.append(body);
    }
  }
  function nativePager(result,item,epoch,messages){
    if(!result.hasMore)return;const more=button('查看更早的交流',()=>showOlder(1,item,epoch,messages,result.nextBeforeSeq));more.classList.add('native-older');messages.prepend(more);
  }
  function renderNativeConversation(result,item,epoch,messages){
    const summary=el('p',{className:'help conversation-range',text:'当前显示最近 '+result.items.length+' 条记录，共 '+(result.totalMessages??result.total)+' 条。回复片段已合并；可加载更早记录，较长内容可展开全文。'});messages.before(summary);
    renderNativeRows(result,item,epoch,messages);nativePager(result,item,epoch,messages);
    if(!result.items.length)messages.append(empty(item.deleted?'没有保留可查看的历史':'此会话暂无交流',item.deleted?'节点仅保留删除标记，没有可读取的会话正文。':'发送消息后，交流内容会显示在这里。'));
  }
  async function showConversation(item){const key=sessionKeyFor(item),epoch=++sessionEpoch;sessionSelected=key;sessionCurrent=item;sessionReading=true;sessionReadEpoch=epoch;for(const n of sessionLeft.querySelectorAll('.session-row'))n.classList.toggle('active',n.dataset.key===key);sessionRight.replaceChildren(el('p',{className:'muted',text:'正在读取会话…'}));try{const result=await api(routeFor('sessions',item,{pageSize:20}));if(epoch!==sessionEpoch)return;const header=el('div',{className:'section-head'},el('div',{},el('h2',{text:item.title||'未命名会话'}),el('p',{className:'help',text:sessionCli(result.item||item)+' · '+(item.archived?'已归档 · ':'')+time(item.updatedAt)})));const messages=el('div',{className:'conversation'});const availability=result.item?.availability;const recovery=result.item?.deleted?el('div',{className:'feedback warning',role:'status',text:'此会话已删除，仅查看节点上仍保留的历史。不会恢复会话、重新启动 AI 或允许继续发送。'}):availability&&!availability.canSend?el('div',{className:'feedback warning',role:'status'},el('strong',{text:availability.label}),el('p',{text:availability.reason}),button('重新检查',()=>showConversation(result.item||item)),availability.action==='manage_tool'||availability.action==='choose_model'?el('a',{href:'?tool='+encodeURIComponent(result.item?.boundToolId||result.item?.toolId||'')+'#tools',text:'修复此工具配置'}):el('p',{className:'help',text:'历史记录保留；需要新对话时，请在手机工厂助手操作。'})):null;sessionRight.replaceChildren(header,...(recovery?[recovery]:[]),el('p',{className:'help',text:result.item?.deleted?'已删除记录仅供查阅；没有保留的正文无法从删除标记重建。':'会话固定使用原 AI 工具；工具不可用时保留历史和草稿，恢复配置后可继续。此处仅查阅历史。'}),messages);if(result.native){renderNativeConversation(result,item,epoch,messages);return;}const ordered=[...result.items].reverse();for(const t of ordered){const [request,answer]=await Promise.all([fullText(t,'request'),fullText(t,'summary')]);if(epoch!==sessionEpoch)return;for(const [role,text,css] of [['你',request,'user'],['工厂助手',answer,'assistant']]){if(!text&&css==='assistant'&&t.state!=='succeeded'){messages.append(el('p',{className:'help',text:'此轮操作：'+(statusLabels[t.state]||t.state)}));continue;}messages.append(el('article',{className:'message '+css},el('div',{className:'message-head'},el('span',{text:role+' · '+time(t.createdAt)}),el('button',{type:'button',className:'text-button',text:'复制',onClick:()=>copy(text)})),css==='assistant'?richText(text||'暂无回复'):el('pre',{className:'text-body',text:text})));}}if(!ordered.length)messages.append(empty('此会话没有可显示的内容','已删除的会话内容不会被恢复。'));if(result.hasMore)messages.append(button('查看更早的交流',()=>showOlder(result.page+1,item,epoch,messages)));}catch(e){if(epoch===sessionEpoch)sessionRight.replaceChildren(errorBox(e));}finally{if(epoch===sessionEpoch)sessionReading=false;}}
  async function showOlder(page,item,epoch,messages,beforeSeq){
    const more=messages.querySelector(':scope > .native-older');if(more?.disabled)return;if(more)more.disabled=true;
    try{const r=await api(routeFor('sessions',item,{page,pageSize:20,...(beforeSeq?{beforeSeq}: {})}));if(epoch!==sessionEpoch||!messages.isConnected)return;const holder=el('div',{className:'conversation'});
      if(r.native){renderNativeRows(r,item,epoch,holder);messages.prepend(holder);more?.remove();nativePager(r,item,epoch,messages);const range=sessionRight.querySelector('.conversation-range');if(range)range.textContent='已加载更早记录，按时间顺序展示；较长内容可展开全文。';return;}
      for(const t of [...r.items].reverse()){const [a,b]=await Promise.all([fullText(t,'request'),fullText(t,'summary')]);if(epoch!==sessionEpoch)return;holder.append(el('article',{className:'message user'},el('div',{className:'message-head',text:'你 · '+time(t.createdAt)}),el('pre',{className:'text-body',text:a})),el('article',{className:'message assistant'},el('div',{className:'message-head',text:'工厂助手'}),richText(b||'暂无回复')));}messages.prepend(holder);messages.querySelector(':scope > button')?.remove();if(r.hasMore)messages.append(button('查看更早的交流',()=>showOlder(page+1,item,epoch,messages)));
    }catch(e){if(epoch===sessionEpoch){if(more)more.disabled=false;notify('读取历史未完成，请重试。',true);}}
  }
  register('sessions',{async load({refresh=false}={}){if(!sessionsMounted){const query=el('input',{type:'search',placeholder:'搜索会话标题','aria-label':'搜索会话'}),filter=el('select',{'aria-label':'会话范围'},[['','全部会话'],['active','未归档'],['archived','已归档'],['deleted','已删除（只读）']].map(([value,text])=>el('option',{value,text}))),toolFilter=el('select',{'aria-label':'会话 AI 工具'},[['','全部工具'],...Object.entries(cliNames)].map(([value,text])=>el('option',{value,text}))),form=el('form',{className:'stack'},query,filter,toolFilter,button('搜索',()=>{},'secondary',{type:'submit'}));form.addEventListener('submit',e=>{e.preventDefault();sessionQuery=query.value.trim();sessionPage=1;void HC.controller('sessions').load().catch(pageError);});toolFilter.addEventListener('change',()=>{sessionTool=toolFilter.value;sessionPage=1;void HC.controller('sessions').load().catch(pageError);});filter.addEventListener('change',()=>{sessionFilter=filter.value;sessionPage=1;void HC.controller('sessions').load().catch(pageError);});sessionLeft=el('div',{className:'session-list'});sessionPagination=el('div');sessionRight=el('section',{className:'session-content'},empty('选择一条会话','查看你与工厂助手的交流内容。'));$('sessions-root').append(el('div',{className:'sessions-layout'},el('aside',{className:'session-sidebar'},form,sessionLeft,sessionPagination),sessionRight));sessionsMounted=true;}const viewKey=JSON.stringify([sessionQuery,sessionTool,sessionFilter,sessionPage]),listEpoch=++sessionListEpoch;const r=await api('/factory/sessions?'+params({query:sessionQuery,toolId:sessionTool,archived:sessionFilter==='archived'?'yes':sessionFilter==='active'?'no':'',deleted:sessionFilter==='deleted'?'only':'',page:sessionPage,pageSize:20}));if(listEpoch!==sessionListEpoch)return {ok:false};sessionItems=r.items.filter(s=>!sessionFilter||(sessionFilter==='deleted'?s.deleted:sessionFilter==='archived'?s.archived:!s.archived));if(sessionSelected&&sessionViewKey!==viewKey&&!sessionItems.some(s=>sessionKeyFor(s)===sessionSelected)){sessionCurrent=null;sessionReading=false;sessionSelected='';++sessionEpoch;sessionRight.replaceChildren(empty('选择一条会话','当前筛选不包含之前的会话，请从列表重新选择。'));}sessionViewKey=viewKey;sessionLeft.replaceChildren(...sessionItems.map(s=>el('button',{type:'button',className:'session-row'+(sessionSelected===sessionKeyFor(s)?' active':''),dataset:{key:sessionKeyFor(s)},onClick:()=>showConversation(s)},el('span',{className:'session-title',text:(s.pinned?'置顶 · ':'')+(s.title||'未命名会话')}),el('span',{className:'session-meta',text:sessionCli(s)+' · '+(s.archived?'归档 · ':'')+time(s.updatedAt)}))));if(!sessionItems.length)sessionLeft.append(empty('没有匹配会话','调整关键词或范围后重试。'));sessionPagination.replaceChildren(pager(r,p=>{sessionPage=p;void HC.controller('sessions').load().catch(pageError);}));if((refresh||sessionReading&&sessionReadEpoch!==sessionEpoch)&&sessionSelected){const item=sessionItems.find(s=>sessionKeyFor(s)===sessionSelected)||sessionCurrent;if(item)await showConversation(item);}},stop(){++sessionEpoch;++sessionListEpoch;}});
  let logsMounted=false,logPage=1,logRows=[],logsTimer,logEpoch=0,logValues={},logBox,logPagination,logSummary,logAuto,logExport;
  async function loadLogs(){
    if(!logsMounted){
      const form=el('form',{className:'toolbar'}),service=el('select',{'aria-label':'日志来源'},[['','全部服务'],['harmony-control','管理服务'],['harmony-foreman','工作室执行'],['hm-tunnel','连接中继']].map(([value,text])=>el('option',{value,text}))),level=el('select',{'aria-label':'日志级别'},[['','全部级别'],['err','错误'],['warning','警告'],['info','信息'],['debug','调试']].map(([value,text])=>el('option',{value,text}))),query=el('input',{type:'search',placeholder:'搜索日志内容','aria-label':'日志关键词'});
      for(const [n,k] of [[service,'service'],[level,'level']])n.addEventListener('change',()=>{logValues[k]=n.value;logPage=1;void loadLogs().catch(pageError);});
      logAuto=el('input',{type:'checkbox'});logAuto.addEventListener('change',()=>scheduleLogs());
      const period=el('select',{'aria-label':'日志时间范围'},[['','最近记录'],['1','最近 1 小时'],['24','最近 24 小时'],['168','最近 7 天']].map(([value,text])=>el('option',{value,text})));
      period.addEventListener('change',()=>{logValues.from=period.value?new Date(Date.now()-Number(period.value)*3600000).toISOString():'';logPage=1;void loadLogs().catch(pageError);});
      logExport=button('导出当前页',()=>download('factory-logs-'+Date.now()+'.log',logRows.map(r=>[r.at,r.level,r.service,r.message].join(' ')).join('\n')));logExport.disabled=true;
      form.append(service,level,period,query,button('搜索',()=>{},'secondary',{type:'submit'}),logExport,el('label',{className:'inline-check'},logAuto,'每 10 秒刷新'));form.addEventListener('submit',e=>{e.preventDefault();logValues.query=query.value.trim();logPage=1;void loadLogs().catch(pageError);});
      logBox=el('div',{className:'log-screen',role:'log','aria-label':'工作室服务日志'});logPagination=el('div');logSummary=el('p',{className:'log-summary',role:'status'});$('logs-root').append(el('section',{className:'panel'},form,logSummary,logBox,logPagination));logsMounted=true;
    }
    const epoch=++logEpoch;clearTimeout(logsTimer);logExport.disabled=true;logBox.setAttribute('aria-busy','true');logSummary.textContent=logRows.length?'正在更新，以下为上次结果…':'正在读取日志…';for(const b of logPagination.querySelectorAll('button'))b.disabled=true;
    try{
      const r=await api('/factory/service-logs?'+params({...logValues,page:logPage,pageSize:40}));if(epoch!==logEpoch)return {ok:false};
      logRows=r.items;const oldScroll=logBox.scrollTop;logBox.replaceChildren(...r.items.map(row=>el('div',{className:'log-line'},el('span',{className:'log-time',text:time(row.at)}),el('span',{className:row.level,text:row.level}),el('span',{className:'log-service',text:row.service}),el('pre',{text:row.message}))));if(!r.items.length)logBox.append(el('p',{text:'当前范围没有匹配日志。'}));
      logBox.scrollTop=oldScroll;logExport.disabled=!r.items.length;logBox.dataset.stale='false';logSummary.classList.remove('error');if(state.page==='logs')$('page-feedback').textContent='';logSummary.textContent='更新于 '+time(new Date().toISOString())+' · 最近最多 500 条服务日志，可检索并导出当前页。敏感凭据会隐藏。';logPagination.replaceChildren(pager(r,p=>{logPage=p;void loadLogs().catch(pageError);}));scheduleLogs();
    }catch(e){if(epoch!==logEpoch)return {ok:false};logBox.dataset.stale='true';logSummary.classList.add('error');logSummary.textContent=logRows.length?'读取失败；以下为上次结果，不代表当前筛选。暂不可导出，请重试。':'日志读取失败，请刷新重试。';if(!logRows.length)logBox.replaceChildren(el('p',{text:'暂时无法读取日志。'}));throw e;}
    finally{if(epoch===logEpoch)logBox.setAttribute('aria-busy','false');}
  }
  function scheduleLogs(){clearTimeout(logsTimer);if(state.page==='logs'&&logAuto?.checked&&document.visibilityState==='visible')logsTimer=setTimeout(()=>{if(document.visibilityState==='visible')void loadLogs().catch(pageError);},10000);}
  register('logs',{load:loadLogs,pause(){clearTimeout(logsTimer);},stop(){clearTimeout(logsTimer);++logEpoch;}});

})();
