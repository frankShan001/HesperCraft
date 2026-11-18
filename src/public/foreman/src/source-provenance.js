'use strict';
const {validSourceRef}=require('./tasks');

function personalSourceChecksPass(checks,sourceRef,project,actor) {
  if(!checks?.scope?.complete||!Array.isArray(checks.issues))return false;
  const access=sourceRef?.access,stored=project?.access;
  const personal=!!access&&validSourceRef(sourceRef)&&!!stored&&
    stored.ownerId===actor?.ownerId&&stored.deviceId===actor?.deviceId&&
    ['platform','accountId','repositoryId'].every(k=>stored[k]===access[k])&&
    project.id===sourceRef.id&&project.repository===sourceRef.repository&&
    project.commit===sourceRef.commit&&(project.subPath||'')===sourceRef.subPath;
  return !checks.issues.some(issue=>issue.severity==='blocker'&&!(personal&&issue.code==='E_LICENSE_MISSING'));
}

function publicSourceRef(task) {
  if (!['external_install','workspace_install'].includes(task?.kind)||!validSourceRef(task.sourceRef)) return null;
  const {id,repository,commit,subPath}=task.sourceRef;
  const url=new URL(repository);
  // A pinned repository URL is public metadata, but never reflect credential-like
  // path segments or encoded URL syntax into a phone response.
  const unsafePart=part=>part.length>100||/%|@|:/.test(part)||
    /(?:token|secret|password|api[_-]?key|gh[pousr]_|github_pat_)/i.test(part);
  if (repository.length>512||url.pathname.split('/').some(unsafePart)||
      subPath.split('/').some(unsafePart)) return null;
  return {id,repository,commit,subPath};
}

function installedExternalSource(task,identity) {
  const sourceRef=publicSourceRef(task),result=task?.result,artifact=task?.artifact;
  if (!sourceRef||task.state!=='succeeded'||!result||
      task.appId!==identity.appId||result.appId!==identity.appId||
      result.bundleName!==identity.bundleName||result.versionCode!==identity.versionCode||
      result.versionName!==identity.versionName||
      (artifact&&(artifact.appId!==identity.appId||artifact.bundleName!==identity.bundleName||
        artifact.versionCode!==identity.versionCode||artifact.versionName!==identity.versionName))) return null;
  return sourceRef;
}

module.exports={publicSourceRef,installedExternalSource,personalSourceChecksPass};
