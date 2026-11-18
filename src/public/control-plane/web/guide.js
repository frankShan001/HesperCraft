(() => {
  'use strict';
  const { $, el, api, button, controller, state } = window.HC;
  const steps = [
    {id:'node', title:'检查工作室', help:'确认连接服务、执行服务和构建工具的状态。'},
    {id:'signing', title:'应用签名', help:'保存自己的华为开发者凭据，检查并选择项目。手机接入后可返回这一步登记设备。'},
    {id:'ai', title:'连接 AI', help:'选择工具并配置账号。使用支持自动执行的工具时，请在这里完成一次模型验证。', page:'tools'},
    {id:'phone', title:'接入手机', help:'打开已安装的快递员扫描接入码，在下方批准这部手机，再回手机领取开发连接。'},
    {id:'push', title:'测试通知（可选）', help:'需要离线通知时配置华为推送，也可直接进入下一步。'},
    {id:'first-app', title:'制作首个应用', help:'在快递员的工厂助手中描述第一个应用，查看任务的装机结果，再打开应用验证。'}
  ];
  let embedded, originalParent, generation=0, saving=false;

  function unmount() {
    if (!embedded) return;
    controller(embedded).stop();
    originalParent.append($(embedded+'-root'));
    embedded=null;
  }
  function stop() {
    generation++;
    unmount();
  }
  async function select(step) {
    if (saving || state.page!=='guide') return;
    saving=true;
    const session=state.sessionToken;
    try {
      const saved=await api('/onboarding/guide',{method:'PUT',body:JSON.stringify({step})});
      if (!state.authenticated || state.sessionToken!==session) return;
      state.guideStep=saved.guideStep;
    } catch(error) {
      if (state.page==='guide') window.HC.notify('未能保存向导位置，请重试。'+error.message,true);
      return;
    } finally { saving=false; }
    if (state.page!=='guide') return;
    if (step===null) return window.HC.navigate('overview');
    load().catch(error=>{if(state.page==='guide') window.HC.pageError(error);});
    $('guide-heading')?.focus();
  }
  async function load() {
    const turn=++generation;
    unmount();
    const index=Math.max(0,steps.findIndex(step=>step.id===state.guideStep));
    const step=steps[index], root=$('guide-root');
    const nav=el('nav',{className:'guide-steps','aria-label':'初始化步骤'});
    for (const [i,item] of steps.entries()) {
      const tab=button((i+1)+'. '+item.title,()=>select(item.id),i===index?'primary':'secondary');
      if (i===index) tab.setAttribute('aria-current','step');
      nav.append(tab);
    }
    const heading=el('h2',{id:'guide-heading',tabIndex:-1,text:step.title});
    const actions=el('div',{className:'guide-actions'});
    if (index) actions.append(button('上一步',()=>select(steps[index-1].id)));
    const next=steps[index+1];
    actions.append(button(next?'下一步 · '+next.title:'进入总览',()=>select(next?.id??null),'primary'));
    const body=el('div',{className:'guide-content'});
    root.replaceChildren(nav,el('section',{className:'panel stack'},heading,el('p',{text:step.help}),actions),body);
    if (step.id==='first-app') {
      body.append(button('返回应用签名登记手机',()=>select('signing')));
    }
    if (step.id==='node' || step.id==='first-app') {
      const result=await api('/onboarding');
      if (turn!==generation) return;
      const labels={configured:'已配置',verified:'已验证',needs_action:'待处理',not_configured:'未配置'};
      for (const item of result.stages) {
        if (step.id==='node' && item.id!=='node') continue;
        body.append(el('article',{className:'panel stack'},el('strong',{text:item.label+' · '+(labels[item.status]||'待检查')}),el('p',{text:item.next})));
      }
      return;
    }
    embedded=step.page||'settings';
    const content=$(embedded+'-root');
    originalParent=content.parentElement;
    body.append(content);
    return controller(embedded).load({section:step.id});
  }
  function pause(){if(embedded)controller(embedded).pause?.();}
  async function resume(){if(!embedded)return load();const current=controller(embedded);return current.resume?current.resume():current.load();}
  window.HC.register('guide',{load,stop,pause,resume});
})();
