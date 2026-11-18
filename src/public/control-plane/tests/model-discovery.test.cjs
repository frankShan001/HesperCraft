'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {discoverModels,requestJson,publicAddress}=require('../src/model-discovery.cjs');
test('OpenAI compatible discovery appends models to the exact base path, deduplicates IDs and sends no inference',async()=>{
 let calls=0;const result=await discoverModels({protocol:'openai_compatible',baseUrl:'https://model.example/v1/',apiKey:'fixture-key'},{fetchJson:async(url,headers)=>{calls++;assert.equal(url.href,'https://model.example/v1/models');assert.equal(headers.authorization,'Bearer fixture-key');return {data:[{id:'model-a'},{id:'model-a'},{id:'model-b'}, {id:'invalid id'}]};}});assert.equal(calls,1);assert.deepEqual(result.models.map(m=>m.id),['model-a','model-b']);assert.equal(result.inferencePerformed,false);assert(!JSON.stringify(result).includes('fixture-key'));
});
test('native services use their official model endpoints and bounded pagination',async()=>{
 const seen=[];await discoverModels({protocol:'openai',apiKey:'fixture'},{fetchJson:async u=>{assert.equal(u.href,'https://api.openai.com/v1/models');return {data:[{id:'model-a'}]};}});
 const anthropic=await discoverModels({protocol:'anthropic',apiKey:'fixture'},{fetchJson:async(u,h)=>{seen.push(u.href);assert.equal(h.authorization,'Bearer fixture');return seen.length===1?{data:[{id:'claude-a'}],has_more:true,last_id:'claude-a'}:{data:[{id:'claude-b'}],has_more:false};}});assert.equal(anthropic.models.length,2);assert.match(seen[1],/after_id=claude-a/);
 const gemini=await discoverModels({protocol:'gemini',apiKey:'fixture'},{fetchJson:async(u,h)=>{assert.equal(u.hostname,'generativelanguage.googleapis.com');assert.equal(h['x-goog-api-key'],'fixture');assert(!u.href.includes('fixture'));return {models:[{name:'models/gemini-test',supportedGenerationMethods:['generateContent']},{name:'models/embedding',supportedGenerationMethods:['embedContent']}]};}});assert.deepEqual(gemini.models.map(m=>m.id),['gemini-test']);
});
test('malformed endpoints, empty catalogs and private network destinations fail without sending credentials',async()=>{
 await assert.rejects(discoverModels({protocol:'openai_compatible',baseUrl:'http://model.example/v1',apiKey:'fixture'}),{code:'E_MODEL_ENDPOINT'});
 await assert.rejects(discoverModels({protocol:'openai',apiKey:'fixture'},{fetchJson:async()=>({data:[]})}),{code:'E_MODEL_DISCOVERY_EMPTY'});
 let contacted=false;await assert.rejects(requestJson(new URL('https://internal.example/models'),{}, {lookup:async()=>[{address:'127.0.0.1',family:4}],request:()=>{contacted=true;}}),{code:'E_MODEL_DISCOVERY_ADDRESS'});assert.equal(contacted,false);for(const ip of ['10.0.0.1','169.254.169.254','192.168.1.1','::1','::ffff:127.0.0.1','fc00::1'])assert.equal(publicAddress(ip),false);
});


test('model metadata preserves explicit limits and modalities while absent data stays unverified',async()=>{
 const result=await discoverModels({protocol:'openai_compatible',baseUrl:'https://model.example/v1',apiKey:'fixture'},{fetchJson:async()=>({data:[{id:'vision-test',context_window:1048576,max_output_tokens:8192,architecture:{input_modalities:['text','image'],output_modalities:['text']},supported_parameters:['tools'],private_key:'must-not-leak'},{id:'unknown-test',supported:true,max_tokens:1000}]})});
 const [vision,unknown]=result.models;assert.equal(vision.contextWindow,1048576);assert.equal(vision.maxOutputTokens,8192);assert.equal(vision.multimodal,true);assert.deepEqual(vision.inputModalities,['text','image']);assert.equal(vision.capabilities.tools,true);assert.equal(unknown.multimodal,null);assert.equal(unknown.maxOutputTokens,undefined);assert.equal(unknown.providerTokenLimit,1000);assert(!JSON.stringify(result).includes('must-not-leak'));
});
test('official references use exact model IDs and never override provider declarations',()=>{
 const {normalizeModel,enrichModel}=require('../src/model-discovery.cjs');
 assert.equal(enrichModel(normalizeModel({id:'glm-5.3'})).multimodal,false);const vision=enrichModel(normalizeModel({id:'glm-5.3-flash'}));assert.equal(vision.multimodal,true);assert.match(vision.reference.url,/docs.bigmodel.cn/);assert.equal(enrichModel(normalizeModel({id:'glm-5.3-flash-alias'})).multimodal,null);
 const override=enrichModel(normalizeModel({id:'glm-5.3-flash',multimodal:false}));assert.equal(override.multimodal,false);assert.equal(override.inputModalities,undefined);
 assert.equal(normalizeModel({id:'broken',context_window:-1,max_output_tokens:Infinity,architecture:{input_modalities:['invalid']}}).contextWindow,undefined);
 const claude=normalizeModel({id:'claude-test',max_input_tokens:200000,max_tokens:16384,capabilities:{image_input:{supported:true}}},undefined,'anthropic');assert.equal(claude.multimodal,true);assert.equal(claude.maxOutputTokens,16384);assert.equal(claude.contextWindow,200000);
});
