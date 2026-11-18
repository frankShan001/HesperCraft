'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseModels,parseTest,safeError}=require('../scripts/codearts-runtime.cjs');
test('CodeArts reads the official two-column model table without inventing IDs',()=>{
  assert.deepEqual(parseModels('MODEL NAME\nhuaweicloud-maas/speed  Speed\nhuaweicloud-maas/speed  Speed\ninvalid/id Fake'),['huaweicloud-maas/speed']);
});
test('CodeArts requires a completed answer and rejects an exit-zero quota error',()=>{
  const text=JSON.stringify({type:'text',part:{text:'CLOUD_NODE_OK'}});
  assert.throws(()=>parseTest(text),{code:'E_CODEARTS_RESPONSE'});
  assert(parseTest(text+'\n'+JSON.stringify({type:'step_finish',part:{reason:'stop'}})));
  assert.throws(()=>parseTest('当前模型的使用权益已耗尽，请选择其他模型'),{code:'E_CODEARTS_QUOTA'});
  assert.equal(safeError('HTTP 401 invalid signature'),'E_CODEARTS_AUTH_INVALID');
  assert.equal(safeError('embedder failed to suspend thread'),'E_CODEARTS_RUNTIME');
});


test('custom models use the vendor provider format and never invent an output limit',()=>{
 const {customConfig}=require('../scripts/codearts-runtime.cjs');const c=customConfig({provider:'hespercraft-fixture',protocol:'openai_compatible',model:'glm-test',apiKey:'fixture-key',baseURL:'https://model.example/v1',metadata:{contextWindow:1048576,providerTokenLimit:9999,inputModalities:['text','image'],outputModalities:['text'],multimodal:true}});const p=c.provider['hespercraft-fixture'];assert.equal(p.npm,'@ai-sdk/openai-compatible');assert.equal(p.options.baseURL,'https://model.example/v1');assert.equal(p.models['glm-test'].limit,undefined);assert.equal(p.models['glm-test'].attachment,true);assert.deepEqual(p.models['glm-test'].modalities.input,['text','image']);
});
