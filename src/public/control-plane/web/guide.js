(() => {
  'use strict';
  const { $, el, api, button, controller, state } = window.HC;
  const steps = [
    {id:'node', title:'检查工作室', help:'查看服务器的运行状态。处理待办项后，可在这里重新检查。'},
    {id:'signing', title:'应用签名', help:'保存自己的华为开发者凭据，检查并选择项目。手机接入后可返回这一步登记设备。'},
    {id:'ai', title:'连接 AI', help:'首次配置建议使用华为云码道。连接账号、测试模型，再将通过验证的模型设为新会话默认。', page:'tools'},
    {id:'phone', title:'接入手机', help:'第一次安装时，用手机浏览器扫描安装二维码。装好后，打开快递员扫描工作室接入码，再在这里批准这部手机。'},
    {id:'push', title:'配置通知（可选）', help:'需要离线通知时，在这里配置华为推送发送端。也可以跳过，以后再配置。'},
    {id:'first-app', title:'制作首个应用', help:'在快递员的工厂助手中描述第一个应用，查看任务的装机结果，再打开应用验证。'}
  ];
  let embedded, originalParent, generation=0, current=null, saving=false, timer, paused=false;
  let lastRead=0;
  const root=()=> $('guide-root');

  function unmount() {
    if(!embedded)return;
    controller(embedded).stop();
    originalParent.append($(embedded+'-root'));
    embedded=null;
  }
  function stop() {
    generation++;lastRead++;paused=true;clearTimeout(timer);current=null;unmount();
  }
  function schedule(delay=12000) {
    clearTimeout(timer);
    if(!paused&&state.page==='guide'&&document.visibilityState==='visible')
      timer=setTimeout(refresh,delay);
  }
  window.addEventListener('hc:guide-change',()=>schedule(150));
  async function select(step,skipPush=false) {
    if(saving||paused||state.page!=='guide')return;
    const session=state.sessionToken;
    saving=true;
    try {
      const saved=await api('/onboarding/guide',{method:'PUT',body:JSON.stringify({step,...(skipPush?{skipPush:true}:{})})});
      if(!state.authenticated||state.sessionToken!==session||state.page!=='guide')return;
      state.guideStep=saved.guideStep;
      if(step===null)return window.HC.navigate('overview');
      await load();
      $('guide-heading')?.focus();
    }catch(error){
      if(state.page==='guide'){
        window.HC.notify(error.code==='E_GUIDE_STEP_LOCKED'?'配置状态已变化，请完成提示的步骤。':'未能保存向导进度，请重试。',true);
        await refresh();
      }
    }finally{saving=false;}
  }
  function navAndActions(progress,index){
    const nav=$('guide-progress'),rows=progress.steps;
    for(const [i,item] of steps.entries()){
      const row=rows[i],tab=nav.children[i],selected=i===index;
      tab.disabled=!row.allowed;
      tab.title=row.allowed?'':'请先完成「'+steps[rows.findIndex(s=>s.state==='pending')].title+'」。';
      tab.toggleAttribute('data-selected',selected);
      if(selected)tab.setAttribute('aria-current','step');else tab.removeAttribute('aria-current');
      tab.dataset.status=row.state;
      const badge=tab.lastElementChild;
      badge.textContent=row.state==='done'?'已完成':row.state==='skipped'?'已跳过':!row.allowed?'未解锁':'未完成';
    }
    const row=rows[index],next=steps[index+1];
    const skip=row.id==='push'&&row.state==='pending';
    const advance=$('guide-next');
    advance.disabled=skip?false:next?!rows[index+1].allowed:!progress.complete;
    advance.textContent=skip?'跳过通知，继续':next?'下一步 · '+next.title:'进入总览';
    advance.onclick=()=>select(next?.id??null,skip);
    $('guide-reason').textContent=row.hint;
  }
  function details(progress,step){
    if(embedded)return;
    const body=$('guide-detail');body.replaceChildren();
    if(step.id==='first-app'){
      body.append(button('返回应用签名登记手机',()=>select('signing')));
      return;
    }
    const item=progress.stages.find(s=>s.id==='node');
    const panel=el('article',{className:'panel stack'},el('strong',{text:item.label+' · '+(item.status==='configured'?'已配置':'待处理')}));
    for(const check of item.checks){
      panel.append(el('div',{},el('div',{className:'action-row'},el('strong',{text:check.label}),
        el('span',{className:'tag '+(check.hint?'warning':check.result==='待检测'?'':'good'),text:check.result})),
        check.hint&&el('p',{className:'muted',text:check.hint})));
    }
    if(item.status!=='configured')panel.append(el('a',{text:'查看首次部署指南',target:'_blank',rel:'noopener noreferrer',
      href:'https://gitcode.com/shansjl/HesperCraft/blob/main/docs/workshop-setup.md'}));
    body.append(panel);
  }
  async function paint(progress){
    const index=steps.findIndex(s=>s.id===progress.guideStep), step=steps[index];
    if(!step||progress.steps.length!==steps.length||!steps.every((s,i)=>s.id===progress.steps[i].id))throw Error('E_GUIDE_RESPONSE');
    const changed=step.id!==current;
    if(changed){
      unmount();current=step.id;state.guideStep=step.id;
      const nav=el('nav',{id:'guide-progress',className:'guide-list','aria-label':'初始化步骤'});
      steps.forEach((s,i)=>{
        const tab=button('',()=>select(s.id),'guide-step',{'aria-label':(i+1)+'. '+s.title,'aria-describedby':'guide-status-'+s.id});
        tab.append(el('span',{text:(i+1)+'. '+s.title}),el('small',{id:'guide-status-'+s.id}));nav.append(tab);
      });
      const actions=el('div',{id:'guide-actions',className:'guide-actions'});
      if(index)actions.append(button('上一步',()=>select(steps[index-1].id)));
      actions.append(button('重新检查',refresh),el('button',{id:'guide-next',type:'button',className:'button primary',disabled:true,'aria-describedby':'guide-reason'}));
      const body=el('div',{id:'guide-detail',className:'guide-content'});
      root().replaceChildren(el('aside',{className:'guide-sidebar'},el('h2',{text:'初始化步骤'}),nav),
        el('div',{className:'guide-content'},el('section',{className:'panel stack'},
        el('h2',{id:'guide-heading',tabIndex:-1,text:step.title}),el('p',{text:step.help}),
        el('p',{id:'guide-reason',className:'help',role:'status'}),actions),body));
      if(step.id!=='node'&&step.id!=='first-app'){
        embedded=step.page||'settings';
        const content=$(embedded+'-root');originalParent=content.parentElement;body.append(content);
      }
    }
    navAndActions(progress,index);
    if(embedded){
      if(changed)await controller(embedded).load({section:step.id,guideSigning:progress.signing});
      else if(step.id==='signing')await controller(embedded).syncGuideSigning(progress.signing);
    }else details(progress,step);
  }
  async function refresh(){
    clearTimeout(timer);
    if(paused||state.page!=='guide')return;
    const turn=generation,read=++lastRead;
    try{
      const progress=await api('/onboarding/guide');
      if(turn!==generation||read!==lastRead||paused)return;
      await paint(progress);
    }catch{
      if(turn!==generation||read!==lastRead||paused)return;
      if(current){
        $('guide-next').disabled=true;
        for(const tab of $('guide-progress').children){tab.disabled=true;tab.lastElementChild.textContent='待核对';}
        $('guide-reason').textContent='暂时无法核对初始化进度，请重新检查。';
      }else root().replaceChildren(el('p',{role:'alert',text:'暂时无法读取初始化进度。'}),button('重新检查',refresh));
    }finally{if(turn===generation&&read===lastRead)schedule();}
  }
  async function load(){
    stop();paused=false;
    root().replaceChildren(el('p',{role:'status',text:'正在核对初始化进度…'}));
    await refresh();
  }
  function pause(){paused=true;lastRead++;clearTimeout(timer);if(embedded)controller(embedded).pause?.();}
  async function resume(){paused=false;const before=embedded;await refresh();if(before&&before===embedded)await controller(embedded).resume?.();}
  window.HC.register('guide',{load,stop,pause,resume,refresh});
})();
