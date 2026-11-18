import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';

// ArkTS keeps extensionless project imports; Node's TS test runner needs exact files.
registerHooks({resolve(specifier,context,nextResolve){
  if(specifier.startsWith('./') || specifier.startsWith('../')){
    const url=new URL(specifier,context.parentURL);
    if(!/\.[a-z]+$/i.test(url.pathname) && fs.existsSync(fileURLToPath(url)+'.ts'))
      return nextResolve(specifier+'.ts',context);
  }
  return nextResolve(specifier,context);
}});
