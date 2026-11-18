'use strict';
const {GitAccounts}=require('../src/git-accounts.cjs');
(async()=>{let text='';for await(const chunk of process.stdin){text+=chunk;if(text.length>8192)throw Error();}const {dir,...input}=JSON.parse(text);const data=await new GitAccounts(dir).resolveCredential(input);process.stdout.write(JSON.stringify({ok:true,data}));})().catch(e=>{const code=/^E_GIT_[A-Z0-9_]{1,50}$/.test(e.code||'')?e.code:'E_GIT_CREDENTIAL';process.stdout.write(JSON.stringify({ok:false,error:{code}}));process.exitCode=1;});
