'use strict';

/** Public, source-version-bound presentation content. Review evidence stays private. */
function checkedAppDetails(value) {
  if(value===undefined)return undefined;
  const fail=()=>{throw Object.assign(new Error('应用介绍格式无效。'),{code:'E_APP_DETAILS'});};
  const text=(v,max)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&
    !/[\x00-\x1f\x7f]/.test(v)&&!/-----BEGIN|\b(?:password|secret|token|api[_-]?key)\s*[:=]/i.test(v);
  if(!value||Array.isArray(value)||Object.keys(value).sort().join(',')!=='features,technologies')fail();
  const section=name=>{
    const points=value[name];
    if(!Array.isArray(points)||points.length<1||points.length>8)fail();
    return points.map(point=>{
      if(!point||Object.keys(point).sort().join(',')!=='body,title'||!text(point.title,40)||!text(point.body,300))fail();
      return {title:point.title,body:point.body};
    });
  };
  const result={features:section('features'),technologies:section('technologies')};
  if(Buffer.byteLength(JSON.stringify(result))>10000)fail();
  return result;
}
module.exports={checkedAppDetails};
