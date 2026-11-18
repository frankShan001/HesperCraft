'use strict';
module.exports = function checks(commit, issues=[]) {
  return {version:1,commit,issues,facts:{bundleName:'org.example.test',versionCode:1,permissions:[],license:'LICENSE'},
    evidence:['AppScope/app.json5','entry/src/main/module.json5'].map(path=>({path,bytes:2,sha256:'f'.repeat(64)})),
    scope:{complete:true,scannedFiles:5,scannedBytes:500,manifestSha256:'e'.repeat(64),
      excludedDirectories:[],unscanned:[],reviewStatus:'unreviewed'}};
};
