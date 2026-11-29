#!/usr/bin/env node
import {readNativeIntent,writeNativeIntent} from '../src/remediation/native-intent.js';
import {createNativeLogin} from '../src/remediation/native-login.js';
import {connectNativeLoginGateway,connectBoundNativeGateway} from '../src/remediation/native-gateway-client.js';
// Private code copy OUTSIDE the replaceable plugin and Gateway service.
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {execFile,execFileSync} from 'node:child_process';
import {createNativeControlRunner} from '../src/remediation/native-runner.js';
import {createNativeBackupStore} from '../src/remediation/native-backups.js';
import {RUNTIME_OPERATIONS} from '../src/remediation/native-catalog.js';
import {createNativeExecutor} from '../src/remediation/native-executor.js';
import {promisify} from 'node:util';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {maintenancePlan} from '../src/update/collector-maintenance.js';
import {fileURLToPath} from 'node:url';
import {workerActive,startUpdateWorker,recoverableDirective} from '../src/update/worker.js';
import {createFileCredentialStore} from '../src/auth/credentials.js';
import {updateHeartbeat,shouldApply} from '../src/update/manager.js';
import {consumeUpdateEvents,maintainUpdateEvents,watchManagerFiles} from '../src/update/event-client.js';
const exec=promisify(execFile),configPath=process.argv[2];
if(!path.isAbsolute(configPath??''))throw Error('MANAGER_CONFIG_REQUIRED');
const config=JSON.parse(readFileSync(configPath,'utf8'));
if(config.schema!=='sidewisp.update-manager.v1'||!path.isAbsolute(config.stateDir??''))throw Error('INVALID_MANAGER_CONFIG');
const version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const store=createFileCredentialStore({stateDir:config.stateDir});
const directory=path.join(config.stateDir,'sidewisp'),stateFile=path.join(directory,'update-status.json'),managerFile=path.join(directory,'manager-status.json');
const read=file=>{try{return JSON.parse(readFileSync(file,'utf8'));}catch{return null;}};
const save=(file,value)=>{writeFileSync(file+'.manager.tmp',JSON.stringify(value)+'\n',{mode:0o600});renameSync(file+'.manager.tmp',file);};
const nativeFile=path.join(directory,'native-management.json');
const nativeEnabled=()=>{const opt=read(nativeFile);return opt?.enabled===true&&opt.endpoint===config.endpoint&&opt.stateDir===config.stateDir&&opt.installationId===read(path.join(directory,'installation.json'))?.installationId;};
const nativeRun=(argv,{gatewayPort}={})=>execFileSync('openclaw',argv,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:1024*1024,env:{...process.env,...(Number.isSafeInteger(gatewayPort)?{OPENCLAW_GATEWAY_PORT:String(gatewayPort)}:{}),NO_PROXY:[process.env.NO_PROXY,'127.0.0.1,localhost,::1'].filter(Boolean).join(','),no_proxy:[process.env.no_proxy,'127.0.0.1,localhost,::1'].filter(Boolean).join(',')}});
const nativeBackups=createNativeBackupStore({stateDir:config.stateDir,endpoint:config.endpoint,credentialProvider:{current:()=>store.read()}});
const nativeLogin=createNativeLogin({activity:async value=>save(path.join(directory,'native-auth-active.json'),{active:Boolean(value),expiresAtMs:value?.expiresAtMs??0,endpoint:config.endpoint,installationId:(await store.read())?.installationId}),connect:onClose=>connectNativeLoginGateway({run:nativeRun,stateDir:config.stateDir,configPath:process.env.OPENCLAW_CONFIG_PATH,endpoint:config.endpoint,credentialProvider:{current:()=>store.read()},onClose})});
const nativeExecutor=createNativeExecutor({nativeLogin,backupStore:nativeBackups,stateDir:config.stateDir,configPath:process.env.OPENCLAW_CONFIG_PATH,run:nativeRun,
 callGateway:async(method,params)=>{const scope=Object.values(RUNTIME_OPERATIONS).find(spec=>spec.method===method)?.nativeScope??'operator.read';const client=await connectBoundNativeGateway({run:nativeRun,stateDir:config.stateDir,configPath:process.env.OPENCLAW_CONFIG_PATH,endpoint:config.endpoint,credentialProvider:{current:()=>store.read()},scopes:[...new Set(['operator.read',scope])],requiredMethods:method==='sidewisp.status'?[]:[method]});try{return await client.request(method,params);}finally{await client.stopAndWait();}},
 readDesiredState:async()=>readNativeIntent({stateDir:config.stateDir,endpoint:config.endpoint,installationId:(await store.read())?.installationId,allowMissing:true})?.state??null,
 saveDesiredState:async state=>writeNativeIntent({stateDir:config.stateDir,endpoint:config.endpoint,installationId:(await store.read())?.installationId,state}),
});
const nativeRunner=createNativeControlRunner({stateDir:config.stateDir,endpoint:config.endpoint,credentialProvider:{current:()=>store.read()},
 managerVersion:version,enabled:nativeEnabled,canExecute:()=>!stopping,execute:nativeExecutor});
let running=null,dirty=false,stopping=false,pendingDirective=null,stream=null,streamCredential=null,lastReport=null;
const lifetime=new AbortController();
nativeRunner.start();
const credentialKey=c=>c?.status==='active'?`${c.installationId}\0${c.secret}`:null;
function unavailable(error){const old=read(managerFile)??{};save(managerFile,{...old,controlStatus:'unavailable',errorCode:/^[A-Z_]+$/.test(error.message)?error.message:'MANAGER_CHECK_FAILED',checkedAt:new Date().toISOString()});}
async function tick(){
 lastReport=null;
 const credential=await store.read();if(credential?.status!=='active'){pendingDirective=null;return;}
 let current=null;
 try{const r=await exec('openclaw',['gateway','call','sidewisp.status','--params','{}','--json'],{timeout:20000,maxBuffer:1024*1024});current=JSON.parse(r.stdout);
 if(current.endpoint!==config.endpoint||current.installation?.installationId!==credential.installationId)throw Error('BINDING_MISMATCH');
 if(current.enabled&&current.running&&current.connectionReadiness?.ready)save(path.join(directory,'manager-baseline.json'),{version:current.version,endpoint:current.endpoint,installationId:credential.installationId,stateId:current.connectionReadiness.stateId});
 }catch(e){if(e.message==='BINDING_MISMATCH')throw e;}
 const desired=readNativeIntent({stateDir:config.stateDir,endpoint:config.endpoint,installationId:credential.installationId,allowMissing:true});
 const intentionallyStopped=desired?.state==='stopped'&&desired.endpoint===config.endpoint&&desired.installationId===credential.installationId;
 const attempt=read(stateFile),previous=read(managerFile);
 const report={managerVersion:version,currentVersion:current?.enabled&&current?.running&&current?.connectionReadiness?.ready?current.version:null,status:attempt?.status??(current?'idle':'unavailable'),targetVersion:attempt?.targetVersion??null,revision:attempt?.revision??previous?.revision??null,reasonCode:attempt?.reasonCode??attempt?.errorCode??null};
 lastReport=report;
 // This heartbeat reports liveness/results only. Never apply its update field.
 let controlStatus='connected',controlError=null;try {await updateHeartbeat({endpoint:config.endpoint,credential,report});}catch(error){controlStatus='unavailable';controlError=error;unavailable(error);}
 save(managerFile,{...report,mode:'event_driven',controlStatus,checkedAt:new Date().toISOString(),requiredVersion:pendingDirective?.targetVersion??null});
 if(controlError?.message==='CREDENTIAL_REJECTED'||intentionallyStopped||nativeLogin.isBusy())return;
 const journalPath=path.join(directory,'current-update.json'),journal=read(journalPath);
 if(existsSync(journalPath)&&!journal)throw Error('INVALID_UPDATE_JOURNAL');
 const recovery=recoverableDirective({journal,credential,endpoint:config.endpoint,stateDir:config.stateDir,attempt});
 const recovering=!!recovery;
 if(journal&&!recovery&&!['completed','failed'].includes(journal.status))throw Error('UPDATE_RECOVERY_REVIEW_REQUIRED');
 // Already-authorized intent (including pre-mutation) resumes without SSE.
 // Keep the completed update immutable; a separate profile-scoped worker
 // maintains the installed plugin even with no new server directive.
 const maintenanceFile=path.join(directory,'collector-recovery.json');
 const plan=maintenancePlan({current,attempt,journal,baseline:read(path.join(directory,'manager-baseline.json')),credential,endpoint:config.endpoint,stateId:createHash('sha256').update(realpathSync(config.stateDir)).digest('hex'),state:read(maintenanceFile)??{}});
 if(!stopping&&!await workerActive({stateDir:config.stateDir,run:exec})){
  save(maintenanceFile,plan.state);
  if(plan.due&&!recovery&&(!pendingDirective||!shouldApply({directive:pendingDirective,currentVersion:current?.version,currentReady:!!current?.connectionReadiness?.ready,attempt}))){
   save(maintenanceFile,{...plan.state,nextAttemptAtMs:Date.now()+180000});
   await startUpdateWorker({stateDir:config.stateDir,directive:config,helper:fileURLToPath(new URL('./collector-recovery.mjs',import.meta.url)),run:exec});return;
  }
 }
 const directive=recovery??pendingDirective;
 if(stopping||(!recovering&&credentialKey(credential)!==streamCredential)||!directive)return;
 if(await workerActive({stateDir:config.stateDir,run:exec}))return;
 if(!recovering&&!shouldApply({directive,currentVersion:current?.version,currentReady:!!(current?.enabled&&current?.running&&current?.connectionReadiness?.ready),attempt}))return;
 if(existsSync(stateFile+'.lock'))return; // Legacy interrupted transactions require explicit recovery.
 // The helper owns the durable attempt; never erase its crash checkpoint here.
 const latestCredential=await store.read();if(credentialKey(latestCredential)!==credentialKey(credential))return;
 const payload={...directive,stateFile,baselineFile:path.join(directory,'manager-baseline.json')};
 // systemd owns this worker in a separate cgroup, never a child of manager/Gateway.
 await startUpdateWorker({stateDir:config.stateDir,directive:payload,helper:fileURLToPath(new URL('./openclaw-update-helper.mjs',import.meta.url)),run:exec});
}
function run(){dirty=true;if(running)return running;return running=(async()=>{while(dirty&&!stopping){dirty=false;try{await tick();}catch(e){unavailable(e);}}})().finally(()=>{running=null;});}
await run();
// Transport/result heartbeats remain independent of release notification.
const timer=setInterval(()=>{if(!stopping)void run();},60000);
const watcher=watchManagerFiles({directory,
 onCredential:c=>{if(credentialKey(c)!==streamCredential){pendingDirective=null;stream?.abort();}},
 // Do not immediately re-launch a helper that exhausted its idle window.
 onAttempt:attempt=>{if(attempt?.status!=='deferred')void run();},
 onError:error=>{unavailable(error);stream?.abort();},
});
process.on('SIGTERM',()=>{stopping=true;void nativeRunner.stop();void nativeLogin.stop();lifetime.abort();stream?.abort();clearInterval(timer);watcher.close();process.exit(0);});
await maintainUpdateEvents({signal:lifetime.signal,onError:unavailable,connect:async connected=>{
 const credential=await store.read();if(credential?.status!=='active')throw Error('CREDENTIAL_UNAVAILABLE');
 streamCredential=credentialKey(credential);stream=new AbortController();
 const abort=()=>stream.abort();lifetime.signal.addEventListener('abort',abort,{once:true});
 try{await run();if(!lastReport)throw Error('MANAGER_CHECK_FAILED');
 await consumeUpdateEvents({endpoint:config.endpoint,credential,report:lastReport,signal:stream.signal,onDirective:async directive=>{connected();pendingDirective=directive;await run();}});
 }finally{lifetime.signal.removeEventListener('abort',abort);streamCredential=null;pendingDirective=null;}
}});
