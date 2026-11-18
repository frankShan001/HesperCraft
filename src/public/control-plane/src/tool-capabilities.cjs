'use strict';
// Project integration capabilities, not claims about the upstream product.
// Keep model invocation separate from the native conversation/tool protocol.
const definitions={
  codebuddy:{profile:true,modelTest:true,factory:true,images:true,protocols:['openai_compatible']},
  qwen:{profile:true,modelTest:true,factory:true,images:false,protocols:['openai_compatible']},
  codex:{profile:true,modelTest:true,factory:false,images:false,protocols:['openai']},
  claude:{profile:true,modelTest:true,factory:false,images:false,protocols:['anthropic']},
  gemini:{profile:true,modelTest:true,factory:true,images:false,protocols:['gemini']},
  deepseek_harness:{profile:true,modelTest:true,factory:false,images:false,protocols:['openai_compatible']},
  codearts:{profile:true,modelTest:true,factory:true,images:false,protocols:['openai_compatible','anthropic']},
};
const none=Object.freeze({profile:false,modelTest:false,factory:false,images:false,protocols:Object.freeze([])});
for(const value of Object.values(definitions)){Object.freeze(value.protocols);Object.freeze(value);}Object.freeze(definitions);
const capabilities=id=>definitions[id]||none;
const modelProfileTools=Object.freeze(Object.keys(definitions).filter(id=>definitions[id].profile));
const factoryToolIds=Object.freeze(Object.keys(definitions).filter(id=>definitions[id].factory));
const protocolTools=Object.freeze(Object.fromEntries(['openai_compatible','openai','anthropic','gemini'].map(protocol=>[protocol,Object.freeze(Object.keys(definitions).filter(id=>definitions[id].protocols.includes(protocol)))])));
module.exports={capabilities,modelProfileTools,factoryToolIds,protocolTools};
