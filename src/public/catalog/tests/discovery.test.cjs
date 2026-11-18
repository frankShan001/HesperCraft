'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {ApplicationDiscovery,repository,requestJson}=require('../src/discovery');
const sha='a'.repeat(40),now=()=>new Date('2026-11-08T04:00:00Z');
const args={source:'all',query:'动画',webQuery:'animation',filters:[{label:'卡片翻转',terms:['卡片翻转','card flip']}],sort:'stars',ecosystem:'harmonyos',days:0};
const row=(name,desc,stars=10)=>({name,html_url:'https://github.com/example/'+name,description:desc,stargazers_count:stars,pushed_at:'2026-11-07T00:00:00Z',license:{spdx_id:'MIT'}});
test('center and public hosts return only documented feature matches with provenance, dates and honest platform labels',async()=>{
  const calls=[];
  const service=new ApplicationDiscovery({now,catalog:{center:async()=>({stale:true,entries:[
    {id:'center-one',name:'鸿蒙动画',summary:'HarmonyOS 卡片翻转动画',repository:'https://gitcode.com/example/cards',commit:sha,subPath:'app',license:'Apache-2.0',review:{status:'passed'}},
    {id:'other',name:'鸿蒙天气',summary:'HarmonyOS 天气应用',repository:'https://gitcode.com/example/weather',commit:sha,license:'MIT',review:{status:'passed'}}]})},
    fetchJson:async url=>{calls.push(url);if(url.includes('/readme'))return {encoding:'base64',content:Buffer.from('HarmonyOS app with card flip animation').toString('base64')};
      if(url.startsWith('https://api.gitcode.com'))return {content:[]};
      if(url.startsWith('https://gitee.com'))return [];
      return {items:[row('cards','HarmonyOS animation'),row('open-only','OpenHarmony animation',100)]};}});
  const result=await service.search(args);
  assert(result.sources.some(s=>s.source==='gitcode'));
  assert.equal(result.checkedAt,now().toISOString());assert(result.sources.some(s=>s.stale));
  assert.equal(result.candidates[0].repository,'https://github.com/example/open-only');
  assert.equal(result.candidates[0].ecosystem,'both');
  assert(result.candidates.every(c=>c.matches[0].excerpt.match(/card flip|卡片翻转/)));
  assert(result.candidates.every(c=>c.verifiedRuntime===false));
  assert(result.candidates.some(c=>c.commit===sha&&c.subPath==='app'));
  assert(!result.candidates.some(c=>c.name==='鸿蒙天气'));
  assert(calls.every(u=>/^https:\/\/(api.github.com|api.gitcode.com|gitee.com)\//.test(u)));
});
test('search failure and no matches stay explicit; OpenHarmony-only projects do not become HarmonyOS results',async()=>{
  const service=new ApplicationDiscovery({now,catalog:{center:async()=>({entries:[],stale:false})},fetchJson:async url=>{
    if(url.startsWith('https://api.gitcode.com'))return {content:[]};
    if(url.startsWith('https://gitee.com'))throw Object.assign(Error(),{code:'E_DISCOVERY_RATE_LIMIT'});
    if(url.includes('/readme'))return {};
    return {items:[row('oh','OpenHarmony animation with card flip')]};}});
  const result=await service.search(args);
  assert.equal(result.candidates.length,0);assert(result.warnings.some(w=>w.code==='E_DISCOVERY_RATE_LIMIT'));
});
test('recent public search uses a dated query and excludes unknown/old update dates',async()=>{
  const queries=[];
  const service=new ApplicationDiscovery({now,fetchJson:async url=>{queries.push(url);if(url.includes('/readme'))return {};
    if(url.startsWith('https://api.gitcode.com'))return {content:[]};
    return url.includes('api.github.com')?{items:[row('new','HarmonyOS card flip'),{...row('old','HarmonyOS card flip'),pushed_at:'2024-01-01T00:00:00Z'}]}:[];}});
  const result=await service.search({...args,source:'web',days:30,sort:'updated'});
  assert.equal(result.candidates.length,1);assert(decodeURIComponent(queries[0]).includes('pushed:>=2026-10-09'));
});
test('adding a public repository resolves the actual immutable commit and never runs its code',async()=>{
  const calls=[];
  const service=new ApplicationDiscovery({fetchJson:async url=>{calls.push(url);return {sha};}});
  assert.deepEqual(await service.resolve({repository:'https://github.com/example/cards.git',ref:'main',subPath:'demo'}),
    {name:'cards',repository:'https://github.com/example/cards',commit:sha,subPath:'demo'});
  assert(calls[0].endsWith('/commits/main'));
  const gitcode=new ApplicationDiscovery({resolveGit:async(url,ref)=>{
    assert.equal(url,'https://gitcode.com/example/cards.git');assert.equal(ref,'HEAD');return sha;}});
  assert.equal((await gitcode.resolve({repository:'https://gitcode.com/example/cards',ref:'HEAD',subPath:''})).commit,sha);
  for(const url of ['http://github.com/example/cards','https://127.0.0.1/a/b','https://github.com/example/cards/tree/main','https://user:pass@github.com/a/b'])
    assert.throws(()=>repository(url));
  await assert.rejects(requestJson('https://localhost/api/v5/test'),{code:'E_DISCOVERY_NETWORK'});
  await assert.rejects(service.resolve({repository:'https://github.com/example/cards',ref:'HEAD',subPath:'../private'}));
});
test('canceled search does not fetch external data',async()=>{
  let count=0;const service=new ApplicationDiscovery({fetchJson:async()=>{count++;}});
  const c=new AbortController();c.abort();
  await assert.rejects(service.search({...args,source:'web'},{signal:c.signal}),{code:'E_TASK_CANCELLED'});
  assert.equal(count,0);
});
test('canceling a waiting center query returns promptly and never starts public repository requests',async()=>{
  const controller=new AbortController();let queries=0;
  const service=new ApplicationDiscovery({catalog:{center:()=>new Promise(()=>{})},fetchJson:async()=>{queries++;}});
  const pending=service.search(args,{signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,{code:'E_TASK_CANCELLED'});assert.equal(queries,0);
});
test('GitCode anonymous search normalizes code repositories, local stars, README evidence and UTC+8 dates',async()=>{
  const calls=[];
  const base={project_type:'ugr',repo_type:'repo',visibility:null,license:{key:'NOASSERTION'},star_count:7,
    import_star_count:90000,last_repository_updated_at:'2026-11-07 20:00:00'};
  const service=new ApplicationDiscovery({now,fetchJson:async url=>{
    calls.push(url);const u=new URL(url);assert.equal(u.hostname,'api.gitcode.com');
    if(u.pathname.endsWith('/contents/README.md'))return {encoding:'base64',content:Buffer.from('HarmonyOS card flip 动画效果').toString('base64')};
    assert.equal(u.pathname,'/api/v5/search');assert.equal(u.searchParams.get('type'),'repo');
    assert.equal(u.searchParams.get('repo_type'),'0');assert.equal(u.searchParams.get('q'),'HarmonyOS 动画');
    assert.equal(u.searchParams.get('s'),'star');assert(!u.searchParams.has('access_token'));
    return {content:[
      {...base,name:'cards',project_type:'g-star',web_url:'https://gitcode.com/example/cards',description:'HarmonyOS 卡片翻转'},
      {...base,name:'mirror',project_type:'org-ugr',web_url:'https://gitcode.com/gh_mirrors/example/mirror',description:'HarmonyOS animation',star_count:2},
      {...base,name:'secret',web_url:'https://gitcode.com/example/secret',description:'HarmonyOS 卡片翻转',private:1},
      {...base,name:'model',web_url:'https://gitcode.com/example/model',description:'HarmonyOS 卡片翻转',repo_type:'model'},
      {...base,name:'oh',web_url:'https://gitcode.com/example/oh',description:'OpenHarmony card flip'}]};
  }});
  const result=await service.search({...args,source:'web',providers:['gitcode']});
  assert.equal(result.candidates.length,2);assert.equal(result.warnings.length,0);
  assert.equal(result.candidates[0].stars,7);assert.equal(result.candidates[0].importedStars,90000);
  assert.equal(result.candidates[0].updatedAt,'2026-11-07T12:00:00.000Z');
  assert.equal(result.candidates[0].license,'');assert.equal(result.candidates[1].matches.length,1);
  assert(result.candidates.every(c=>c.origin==='gitcode'&&c.ecosystem==='harmonyos'));
  assert(calls.some(u=>u.includes('/gh_mirrors/example/mirror/contents/README.md')));
});
test('GitCode recent search uses its own sorting and timestamps; failures preserve results from other services',async()=>{
  let mode='recent';
  const service=new ApplicationDiscovery({now,fetchJson:async url=>{
    const u=new URL(url);
    if(u.hostname==='api.gitcode.com') {
      if(mode==='fail')throw Object.assign(Error(),{code:'E_DISCOVERY_RATE_LIMIT'});
      assert.equal(u.searchParams.get('s'),'updated_at');
      return {content:[{name:'new',web_url:'https://gitcode.com/example/new',description:'HarmonyOS card flip',last_repository_updated_at:'2026-11-07T00:00:00Z'},
        {name:'old',web_url:'https://gitcode.com/example/old',description:'HarmonyOS card flip',last_repository_updated_at:'2024-01-01T00:00:00Z'}]};
    }
    return {items:[row('github','HarmonyOS card flip')]};
  }});
  const recent=await service.search({...args,source:'web',providers:['gitcode'],sort:'updated',days:30});
  assert.equal(recent.candidates.length,1);assert.equal(recent.candidates[0].name,'new');
  mode='fail';const partial=await service.search({...args,source:'web',providers:['github','gitcode']});
  assert.equal(partial.candidates.length,1);assert(partial.warnings.some(w=>w.source==='gitcode'&&w.code==='E_DISCOVERY_RATE_LIMIT'));
  await assert.rejects(service.search({...args,providers:['unexpected']}),{code:'E_DISCOVERY_INPUT'});
});
test('real CodeBuddy verbose search wording does not turn feature synonyms into an empty GitCode AND query',async()=>{
  const queries=[];
  const service=new ApplicationDiscovery({now,fetchJson:async url=>{
    queries.push(new URL(url).searchParams.get('q'));
    return {content:[{name:'cards',web_url:'https://gitcode.com/example/cards',description:'HarmonyOS 动画与卡片翻转 card flip'}]};
  }});
  const result=await service.search({...args,source:'web',providers:['gitcode'],query:'HarmonyOS 鸿蒙 动画 动效 开源应用 示例'});
  assert.deepEqual(queries,['HarmonyOS 动画']);assert.equal(result.candidates.length,1);
  assert.equal(result.candidates[0].matches[0].feature,'卡片翻转');
  await service.search({...args,source:'web',providers:['gitcode'],query:'HarmonyOS-Examples'});
  assert.equal(queries.at(-1),'HarmonyOS HarmonyOS-Examples');
});
