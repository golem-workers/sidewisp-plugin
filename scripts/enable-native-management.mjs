#!/usr/bin/env node
import {connectBoundNativeGateway} from '../src/remediation/native-gateway-client.js';
import {readNativeIntent,writeNativeIntent} from '../src/remediation/native-intent.js';
// Explicit local owner opt-in, never executed by merely connecting monitoring.
import path from 'node:path';
import {readFileSync,writeFileSync,renameSync,mkdirSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {installUpdateManager} from './install-update-manager.mjs';
import {createFileCredentialStore} from '../src/auth/credentials.js';
import {assertNativeProfile} from '../src/remediation/native-executor.js';
export async function enableNativeManagement({stateDir,endpoint,enabled,environment=process.env,run=execFileSync,probeRun=run,verifyNativeAccess,install=installUpdateManager}) {
 if(typeof enabled!=='boolean'||!path.isAbsolute(stateDir??'')||environment.OPENCLAW_STATE_DIR!==stateDir||!path.isAbsolute(environment.OPENCLAW_CONFIG_PATH??''))throw Error('EXPLICIT_ACTIVE_PROFILE_REQUIRED');
 const url=new URL(endpoint);if(url.protocol!=='https:'||url.origin!==endpoint)throw Error('INVALID_ENDPOINT');
 const directory=path.join(stateDir,'sidewisp'),file=path.join(directory,'native-management.json');
 mkdirSync(directory,{recursive:true,mode:0o700});const info=lstatSync(directory);if(info.isSymbolicLink()||info.mode&0o077)throw Error('UNSAFE_MANAGEMENT_DIRECTORY');
 const store=createFileCredentialStore({stateDir}),credential=await store.read();if(credential?.status!=='active')throw Error('ACTIVE_CONNECTION_REQUIRED');
 if(enabled){
  // Native CLI startup can exceed 30s on slow hosts. Keep a finite deadline
  // and distinguish it from missing authority; never persist opt-in on timeout.
  const probe=async argv=>{try{return await probeRun('openclaw',argv,{env:environment,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:120000});}catch(error){if(error.code==='ETIMEDOUT'||(error.killed===true&&error.signal==='SIGTERM'))throw Error('native_management_preflight_timeout');throw error;}};
  const call=async argv=>JSON.parse(await probe(argv));
  assertNativeProfile(await call(['gateway','status','--no-probe','--json']),{stateDir,configPath:environment.OPENCLAW_CONFIG_PATH});
  if(verifyNativeAccess)await verifyNativeAccess();else{const client=await connectBoundNativeGateway({run:probe,stateDir,configPath:environment.OPENCLAW_CONFIG_PATH,endpoint,credentialProvider:{current:()=>store.read()},requireReady:true,scopes:['operator.read','operator.admin'],requiredMethods:['agents.list','config.get']});await client.stopAndWait();}
 }
 const opt={schema:'sidewisp.native-management.v1',enabled,stateDir,endpoint,installationId:credential.installationId,updatedAtMs:Date.now()};
 // Refuse a stale binding before an installer can update the running manager.
 const intent=enabled?readNativeIntent({stateDir,endpoint,installationId:credential.installationId,allowMissing:true}):null;
 const manager=enabled?install({stateDir,endpoint,environment,run,upgrade:true}):null;
 if(enabled&&!intent)writeNativeIntent({stateDir,endpoint,installationId:credential.installationId,state:'running'});
 const temporary=file+'.'+process.pid+'.tmp';writeFileSync(temporary,JSON.stringify(opt)+'\n',{mode:0o600,flag:'wx'});renameSync(temporary,file);
 return {enabled,installationId:credential.installationId,manager,permissions:'Native agent/config/session/cron/repair/lifecycle operations using this host owner profile. No arbitrary shell or authority change.'};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const args=process.argv.slice(2);if(args.length!==2||!['--enable','--disable'].includes(args[1]))throw Error('USAGE_ENDPOINT_ENABLE_OR_DISABLE_REQUIRED');
 enableNativeManagement({stateDir:process.env.OPENCLAW_STATE_DIR,endpoint:args[0],enabled:args[1]==='--enable'})
  .then(result=>console.log(JSON.stringify(result)))
  .catch(error=>{console.error(JSON.stringify({error:['native_management_preflight_timeout','execution_timeout'].includes(error.message)?error.message:'native_management_setup_failed',nextAction:'Check the exact active managed OpenClaw profile and existing Sidewisp connection locally. No credentials are printed.'}));process.exitCode=1;});
}
