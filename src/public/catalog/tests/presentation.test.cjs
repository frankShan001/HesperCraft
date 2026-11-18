'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {SourcePresentationReader,mediaUrl,description,introduction}=require('../src/presentation');
const {CatalogService}=require('../src');
const {checkedCenter}=require('../src');
test('gallery accepts bounded trusted video references alongside images without fetching video payloads',async()=>{
 const readme='# Demo\n\n![image](https://sample.obs.cn-north-4.myhuaweicloud.com/preview.png)\n<video src="https://sample.obs.cn-north-4.myhuaweicloud.com/demo.mp4"></video>';
 const reader=new SourcePresentationReader({fetchJson:async url=>{if(url.includes('/contents/README.md'))return {encoding:'base64',content:Buffer.from(readme).toString('base64')};throw Error();}});
 const r=await reader.read({repository:'https://gitcode.com/team/repo',commit:'a'.repeat(40)},{includeIcon:false});assert.deepEqual(r.previews.map(p=>p.kind),['image','video']);assert.equal(mediaUrl('https://127.0.0.1/demo.mp4'),'');
});
const checkedEntry=entry=>checkedCenter({version:1,entries:[entry]})[0];
const C='a'.repeat(40),repository='https://gitcode.com/example/car.git';
const icon=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1kAAAAASUVORK5CYII=','base64');
function readerFixture() {
  const seen=[];
  const content={
    'ohos/AppScope/app.json5':Buffer.from('{app:{icon:"$media:app_icon"}}'),
    'ohos/AppScope/resources/base/media/app_icon.png':icon,
    'docs/screen.png':icon,
    'README.md':Buffer.from('# 汽车控制中心\n\n基于 Flutter 的汽车控制界面，提供真实仓库声明的动画与交互演示。\n\n## 预览\n![动态演示](https://sample.obs.cn-north-4.myhuaweicloud.com/demo.gif)\n![页面](docs/screen.png)\n![bad](http://127.0.0.1/p.png)\n![license](https://img.shields.io/badge/test.svg)')};
  return {seen,reader:new SourcePresentationReader({fetchJson:async value=>{
    const u=new URL(value);assert.equal(u.hostname,'api.gitcode.com');assert.equal(u.searchParams.get('ref'),C);seen.push(u.pathname);
    const file=u.pathname.split('/contents/')[1];if(!content[file])throw Error('missing');
    return {encoding:'base64',content:content[file].toString('base64'),download_url:`https://raw.gitcode.com/example/car/blobs/${'b'.repeat(40)}/${file}`};
  }})};
}
test('pinned README supplies a real description, manifest icon and preview links without source execution',async()=>{
  const {reader,seen}=readerFixture();const result=await reader.read({repository,commit:C,subPath:''});
  assert.equal(result.repository,repository);assert.equal(result.commit,C);assert.match(result.summary,/汽车控制界面/);
  assert.match(result.iconDataUri,/^data:image\/png;base64,/);
  assert.equal(result.iconPath,'ohos/AppScope/resources/base/media/app_icon.png');
  assert.equal(result.previews.length,2);assert.equal(result.previews[0].kind,'animation');
  assert.equal(result.previews[0].external,true);assert.equal(result.previews[1].url,`https://raw.gitcode.com/example/car/blobs/${'b'.repeat(40)}/docs/screen.png`);
  assert(seen.some(value=>value.endsWith('/contents/docs/screen.png')));
  assert(seen.every(value=>value.includes('/contents/')));
});
test('media URLs reject private hosts, credentials, scripts, SVG and signed query strings',()=>{
  for(const value of ['http://gitcode.com/a.png','https://127.0.0.1/a.png','https://localhost/a.png','https://user:password@raw.gitcode.com/a.png','https://raw.gitcode.com/a.svg','https://raw.gitcode.com/a.png?token=secret','data:image/png;base64,abc','https://untrusted.example/a.png'])assert.equal(mediaUrl(value),'');
  assert(mediaUrl('https://raw.gitcode.com/a/b/blobs/'+C+'/image.png'));
});

test('manifest icon above the former 130 KB limit is retrieved from the pinned source',async()=>{
  const large=Buffer.concat([icon,Buffer.alloc(146011-icon.length)]);
  const reader=new SourcePresentationReader({fetchJson:async value=>{
    const file=new URL(value).pathname.split('/contents/')[1];
    const body=file==='AppScope/app.json5'?Buffer.from('{app:{icon:"$media:wheel"}}'):
      file==='AppScope/resources/base/media/wheel.png'?large:null;
    if(!body)throw Error('missing');return {encoding:'base64',content:body.toString('base64')};
  }});
  const result=await reader.read({repository,commit:C});
  assert.equal(result.iconPath,'AppScope/resources/base/media/wheel.png');
  assert.equal(result.iconUrl,''); // Never invent a GitCode raw URL from a commit.
});
test('instruction-only README uses its real project title rather than installation steps as the introduction',()=>{
  assert.equal(description('# 鸿蒙 H5 应用模板\n\n## 快速开始\n\n1. 下载压缩文件并生成签名再安装应用。'), '鸿蒙 H5 应用模板');
});
test('detail introduction extracts stated features and conditions without build instructions',()=>{
 const readme='# 日历\n\n用于查看日期、农历和记录日程的应用模板。\n\n### 核心功能与体验\n1. 日期选择与公历、农历展示。\n2. 日程和生日保存在本地数据库。\n\n### 边界说明\n- 未配置账号服务时使用模拟用户信息登录。\n- 源码中 bundleType 默认 app，构建产物会规范化。\n\n## 运行案例\n1. 执行 ohpm install 再进行构建。';
 const details=introduction(readme);assert.equal(details.features.length,2);assert.equal(details.notes.length,1);
 assert(!JSON.stringify(details).includes('ohpm'));assert.deepEqual(introduction('# 名称\n\n## 安装\n运行命令'),{description:'名称',features:[],technologies:[],notes:[]});
});
test('discovery details load and cache a pinned README without collecting the project',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'catalog-detail-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 let calls=0;const service=new CatalogService({directory,presentationLoader:async p=>{calls++;return {detailSchema:1,version:1,repository:p.repository,commit:p.commit,status:'available',description:'来自源码的完整介绍。',features:['可以查看公历和农历日期。'],iconDataUri:'data:image/png;base64,'+icon.toString('base64')};}});
 const entry={id:'catalog-calendar',repository,commit:C,subPath:'',name:'日历',summary:'目录摘要'};service.center=async()=>({entries:[entry],stale:false});
 const req={ownerId:'owner',deviceId:'device',requestId:'get',op:'catalog.get',args:{id:entry.id}};
 assert.equal((await service.handle(req)).presentation.features.length,1);await service.handle(req);assert.equal(calls,1);
 const listed=await service.handle({...req,op:'catalog.list',args:{}});assert.equal(listed.items[0].iconDataUri,'data:image/png;base64,'+icon.toString('base64'));assert.equal(calls,1);
 assert.equal((await service.handle({...req,op:'projects.list',args:{}})).items.length,0);
 await service.handle({...req,args:{id:entry.id,force:true}});assert.equal(calls,2);
 entry.commit='b'.repeat(40);assert.equal((await service.handle(req)).presentation.commit,entry.commit);assert.equal(calls,3);
});
test('public introduction follows the source commit and rejects internal report fields',()=>{
 const details={features:[{title:'日历',body:'浏览公历和农历。'}],technologies:[{title:'RDB',body:'本地保存日程数据。'}]};
 const entry={id:'calendar',name:'日历',summary:'摘要',repository,commit:C,subPath:'',license:'MIT',permissions:[],review:{status:'unreviewed',commit:C,summary:'资料'},descriptor:{source:{repository,commit:C,subPath:'.'},details}};
 assert.equal(checkedEntry(entry).details.technologies[0].title,'RDB');
 entry.descriptor.source.commit='b'.repeat(40);assert.throws(()=>checkedEntry(entry));entry.descriptor.source.commit=C;
 details.technologies[0].privateReport='not public';assert.throws(()=>checkedEntry(entry));
});
test('layered application icons resolve their declared foreground without inventing a logo',async()=>{
  const reader=new SourcePresentationReader({fetchJson:async value=>{
    const name=new URL(value).pathname.split('/contents/')[1];
    const files={'README.md':'# H5 模板\n\n## 使用方法','AppScope/app.json5':'{app:{icon:"$media:layered_image"}}',
      'AppScope/resources/base/media/layered_image.json':'{"layered-image":{"foreground":"$media:foreground","background":"$media:background"}}'};
    const body=name==='AppScope/resources/base/media/foreground.png'?icon:files[name]&&Buffer.from(files[name]);
    if(!body)throw Error('missing');return {encoding:'base64',content:body.toString('base64')};
  }});
  const result=await reader.read({repository,commit:C});assert.equal(result.iconRole,'foreground');assert.equal(result.iconPath,'AppScope/resources/base/media/foreground.png');assert(result.iconDataUri);
});
test('missing repository material stays explicit, and caller cancellation makes no fetches',async()=>{
  let calls=0;const reader=new SourcePresentationReader({fetchJson:async()=>{calls++;throw Error('offline');}});
  const result=await reader.read({repository,commit:C});assert.equal(result.status,'unavailable');assert.equal(result.summary,'');assert.deepEqual(result.previews,[]);
  const n=calls;await assert.rejects(reader.read({repository,commit:C},{signal:AbortSignal.abort()}),{code:'E_TASK_CANCELLED'});assert.equal(calls,n);
});
test('add and refresh persist presentation without changing source identity, review, permissions or build state',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'source-presentation-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const {reader}=readerFixture();let offline=false;
  const service=new CatalogService({directory,presentationLoader:(p,o)=>offline?Promise.reject(Error('offline')):reader.read(p,o)});
  const request=(op,args={})=>({ownerId:'owner',deviceId:'device',requestId:'request',op,args});
  const p=await service.handle(request('projects.add',{name:'Car',repository,commit:C}));
  assert(p.summary);assert(p.presentation.iconDataUri);assert.equal(p.permissionSource,'unknown');
  const before={id:p.id,repository:p.repository,commit:p.commit,subPath:p.subPath,review:p.review,permissions:p.permissions};
  const same=await service.handle(request('projects.add',{name:'changed',repository,commit:C}));assert.equal(same.id,p.id);
  const list=await service.handle(request('projects.list'));assert.equal(list.items.length,1);assert.equal(list.items[0].presentation.iconDataUri,undefined);assert(list.items[0].iconDataUri);assert(list.items[0].presentation.iconUrl);
  const details=await service.handle(request('projects.get',{id:p.id}));assert(details.presentation.iconDataUri);
  service.center=async()=>({entries:[{...before,name:'Car',summary:'center summary'}],stale:false});
  const centerList=await service.handle(request('catalog.list'));
  assert.equal(centerList.items[0].iconDataUri,p.presentation.iconDataUri);
  assert.equal(centerList.items[0].presentation.iconDataUri,undefined);
  const centerDetail=await service.handle(request('catalog.get',{id:p.id}));assert.equal(centerDetail.presentation.iconDataUri,p.presentation.iconDataUri);
  service.center=async()=>({entries:[{...before,commit:'b'.repeat(40)}],stale:false});
  assert.equal((await service.handle(request('catalog.list'))).items[0].presentation,undefined);
  service.center=async()=>({entries:[{...before,name:'Car',summary:'center summary'}],stale:false});
  offline=true;const refreshed=await service.handle(request('projects.refresh',{id:p.id}));
  assert.equal(refreshed.presentation.status,'available');assert(refreshed.presentation.lastError);assert.equal(refreshed.summary,'center summary');
  assert.deepEqual({id:refreshed.id,repository:refreshed.repository,commit:refreshed.commit,subPath:refreshed.subPath,review:refreshed.review,permissions:refreshed.permissions},before);
  assert.equal(refreshed.build,undefined);assert.equal(refreshed.inspection,undefined);
  service.center=async()=>({entries:[{...before,commit:'b'.repeat(40)}],stale:false});
  const latest=await service.handle(request('projects.refresh',{id:p.id}));
  assert.equal(latest.commit,'b'.repeat(40));assert.equal(latest.presentation.status,'unavailable');
  assert.equal((await service.handle(request('projects.get',{id:p.id,commit:C}))).presentation.status,'available');
});
