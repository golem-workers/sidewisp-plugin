import { constants } from 'node:fs';
import { mkdir, open, rename, unlink, lstat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID,randomBytes } from 'node:crypto';
import { acquireRuntimeLock } from './runner.js';
import { signBatch } from '../delivery/uploader.js';
import { RUNTIME_OPERATIONS, validateRuntimeOperation, sanitizeRuntimeResult } from './native-catalog.js';
// One result outbox, fenced confirm, no automatic replay of uncertain mutations.
export function createNativeControlRunner({stateDir,endpoint,credentialProvider,execute,enabled=()=>false,canExecute=()=>true,lockImpl=acquireRuntimeLock,fetchImpl=fetch,now=Date.now,intervalMs=5000,managerVersion='0.2.92'}) {
 const origin=new URL(endpoint).origin,dir=path.join(stateDir,'sidewisp','remediation'),file=path.join(dir,'native-pending.json');
 let stopped=true,timer,running;
 async function save(value){const temp=file+'.'+randomUUID()+'.tmp';const h=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await h.writeFile(JSON.stringify(value));await h.sync();}finally{await h.close();}await rename(temp,file);const d=await open(dir,constants.O_RDONLY);try{await d.sync();}finally{await d.close();}}
 async function load(){try{const h=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const info=await h.stat();if(!info.isFile()||info.mode&0o077||info.size>96000)throw Error('unsafe_native_journal');return JSON.parse(await h.readFile('utf8'));}finally{await h.close();}}catch(e){if(e.code==='ENOENT')return null;throw e;}}
 async function request(credential,operation,payload={}){
  const body=Buffer.from(JSON.stringify({operation,...payload})),timestamp=String(Math.floor(now()/1000)),nonce=randomBytes(16).toString('base64url');
  const signature=signBatch({secret:credential.secret,timestamp,nonce,body});
  const response=await fetchImpl(new URL('/v1/runtime-control/'+operation,origin),{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(15000),headers:{'content-type':'application/json',authorization:`Sidewisp ${credential.installationId}:${signature}`,'x-sidewisp-algorithm':'hmac-sha256-v1','x-sidewisp-timestamp':timestamp,'x-sidewisp-nonce':nonce}});
  if(!response.ok)throw Object.assign(Error('native_control_transport_failed'),{status:response.status});
  const text=await response.text();if(Buffer.byteLength(text)>96000)throw Error('invalid_native_control_response');return JSON.parse(text);
 }
 async function step(){
  if(!canExecute())return;
  const credential=await credentialProvider.current();if(credential?.status!=='active')return;
  if(!enabled()){await request(credential,'poll',{operations:[],enabled:false,managerVersion});return;}
  await mkdir(path.dirname(dir),{recursive:true,mode:0o700});await mkdir(dir,{recursive:true,mode:0o700});
  for(const directory of [path.dirname(dir),dir]){const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink()||info.mode&0o077)throw Error('unsafe_native_directory');}
  const release=await lockImpl(path.join(dir,'runner.lock'));if(!release)return;
  let updateRelease;
  try {
   // The existing independent updater shares this lock; doctor/config/lifecycle
   // must not race a plugin replacement or host recovery.
   updateRelease=await lockImpl(path.join(stateDir,'sidewisp','update-status.json.kernel-lock'));if(!updateRelease)return;
   let entry=await load();
   if(entry&&(entry.origin!==origin||entry.installationId!==credential.installationId)){await rename(file,file+'.quarantine-'+randomUUID());return;}
   const recovered=Boolean(entry);
   if(!entry){const {job}=await request(credential,'poll',{operations:Object.keys(RUNTIME_OPERATIONS),enabled:true,managerVersion});if(!job)return;
    if(!/^rtop_[A-Za-z0-9_-]{1,100}$/.test(job.id??'')||!/^claim_[A-Za-z0-9_-]{1,100}$/.test(job.claimId??'')||!Number.isSafeInteger(job.expiresAtMs))throw Error('invalid_native_job');
    validateRuntimeOperation(job.request.operation,job.request.params);
    entry={origin,installationId:credential.installationId,job,phase:'received'};await save(entry);
   }
   const identity={id:entry.job.id,claimId:entry.job.claimId};
   if(!entry.result){
    const fail=errorCode=>{entry.result={...identity,state:'failed',errorCode,result:null};};
    if(entry.job.confirmed||recovered)fail('execution_interrupted');
    else if(now()>entry.job.expiresAtMs)fail('execution_timeout');
    else {
     entry.phase='confirming';await save(entry);
     let confirmed=false;
     try{const ack=await request(credential,'confirm',identity);confirmed=ack.id===identity.id&&ack.confirmed===true;}catch{}
     if(!confirmed) {
      // The server might have committed confirm despite a lost response. Keep
      // this fenced journal: never execute or silently retry confirmation.
      fail('execution_interrupted');
     }else{
      entry.phase='executing';await save(entry);
      const current=await credentialProvider.current();
      if(!enabled()||!canExecute()||current?.installationId!==credential.installationId||current?.secret!==credential.secret)fail('host_disabled');
      else try {
       const output=sanitizeRuntimeResult(await execute(entry.job.request,{operationId:entry.job.id,ownerId:entry.job.ownerId}));
       if(JSON.stringify(output).length>64000)throw Error('native_result_too_large');
       entry.result={...identity,state:'succeeded',result:output,errorCode:null};
      }catch(error){const safe=new Set(['managed_active_profile_required','host_activation_busy','configuration_conflict','native_verification_failed','native_operation_rejected','native_plugin_owner_action_required','runtime_management_binding_protected','gateway_start_unverified','gateway_stop_unverified','gateway_restart_unverified','runtime_config_owner_action_required','rollback_conflict','native_backup_missing','gateway_intentionally_stopped','native_auth_session_in_progress','native_authorization_required','native_gateway_sdk_unavailable','native_auth_methods_unavailable','native_auth_session_interrupted','native_auth_wrong_step','native_tls_owner_action_required']);fail(safe.has(error.message)?error.message:'native_operation_failed');}
     }
    }
    await save(entry);
   }
   const ack=await request(credential,'result',entry.result);
   if(ack.id!==entry.job.id||ack.state!==entry.result.state)throw Error('invalid_native_result_ack');
   await unlink(file);
  }finally{await updateRelease?.();await release();}
 }
 const tick=()=>running??(running=step().finally(()=>{running=null;}));
 function schedule(){if(stopped)return;timer=setTimeout(()=>void tick().catch(()=>{}).finally(schedule),intervalMs);timer.unref?.();}
 return {runOnce:tick,start(){if(!stopped)return;stopped=false;schedule();},async stop(){stopped=true;clearTimeout(timer);await running?.catch(()=>{});}};
}
