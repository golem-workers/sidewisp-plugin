import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createFileCredentialStore} from '../src/auth/credentials.js';
import {enableNativeManagement} from '../scripts/enable-native-management.mjs';
import {writeNativeIntent} from '../src/remediation/native-intent.js';
test('owner opt-in awaits asynchronous probes and native grant before installing or enabling',async t=>{
 const stateDir=await mkdtemp(path.join(tmpdir(),'native-enable-'));t.after(()=>rm(stateDir,{recursive:true,force:true}));const configPath=path.join(stateDir,'openclaw.json');await writeFile(configPath,'{}');
 await createFileCredentialStore({stateDir}).write({status:'active',installationId:'sw_ins_fixture_123',secret:'sw_secret_'+'x'.repeat(32)});
 let probes=0,verified=false,installs=0;
 const options={stateDir,endpoint:'https://example.test',enabled:true,environment:{OPENCLAW_STATE_DIR:stateDir,OPENCLAW_CONFIG_PATH:configPath},run:()=>{throw Error('Synchronous self-RPC would block Gateway');},probeRun:async(_cmd,argv,options)=>{assert.equal(options.timeout,120000);await Promise.resolve();probes++;assert.deepEqual(argv,['gateway','status','--no-probe','--json']);return JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:stateDir}}},config:{daemon:{path:configPath}}});},verifyNativeAccess:async()=>{await Promise.resolve();verified=true;},install:()=>{assert.equal(verified,true);installs++;return {status:'enabled'};}};
 await enableNativeManagement(options);assert.equal(probes,1);assert.equal(installs,1);assert.equal(JSON.parse(await readFile(path.join(stateDir,'sidewisp/native-management.json'))).enabled,true);
 await enableNativeManagement({...options,enabled:false});
 await assert.rejects(enableNativeManagement({...options,verifyNativeAccess:async()=>{throw Error('native_authorization_required');}}),/native_authorization_required/);
 assert.equal(installs,1);assert.equal(JSON.parse(await readFile(path.join(stateDir,'sidewisp/native-management.json'))).enabled,false);
});

test('native management tool graph supports the native synchronous ESM loader',async()=>{
 const {execFileSync}=await import('node:child_process');
 const modulePath=new URL('../src/adapters/openclaw/management-tool.js',import.meta.url).pathname;
 const result=execFileSync(process.execPath,['-e','const module = require(process.argv[1]); if (typeof module.registerNativeManagementTool !== "function") process.exit(1);',modulePath],{encoding:'utf8'});
 assert.equal(result,'');
});

test('the owner management tool is declared in the native manifest contract',async()=>{
 const {readFile}=await import('node:fs/promises');const {registerNativeManagementTool}=await import('../src/adapters/openclaw/management-tool.js');
 const manifest=JSON.parse(await readFile(new URL('../openclaw.plugin.json',import.meta.url),'utf8'));let factory,options;
 registerNativeManagementTool({registerTool(value,opts){factory=value;options=opts;}},{stateDir:'/fixture',endpoint:'https://example.test',enable:async()=>({enabled:true})});
 assert.ok(manifest.contracts.tools.includes(options.name));assert.ok(manifest.contracts.tools.includes(factory({senderIsOwner:true}).name));assert.equal(factory({senderIsOwner:false}),null);
});


test('preflight timeout preserves disabled state and never installs a manager',async t=>{
 const stateDir=await mkdtemp(path.join(tmpdir(),'native-enable-timeout-'));t.after(()=>rm(stateDir,{recursive:true,force:true}));const configPath=path.join(stateDir,'openclaw.json');await writeFile(configPath,'{}');
 await createFileCredentialStore({stateDir}).write({status:'active',installationId:'sw_ins_fixture_123',secret:'sw_secret_'+'x'.repeat(32)});
 const options={stateDir,endpoint:'https://example.test',environment:{OPENCLAW_STATE_DIR:stateDir,OPENCLAW_CONFIG_PATH:configPath},install:()=>{assert.fail('must not install on failed preflight');}};
 await enableNativeManagement({...options,enabled:false});
 for(const failure of [{code:'ETIMEDOUT'},{killed:true,signal:'SIGTERM'}]){
  await assert.rejects(enableNativeManagement({...options,enabled:true,probeRun:async(_cmd,_argv,opts)=>{assert.equal(opts.timeout,120000);throw Object.assign(Error('private diagnostic'),failure);}}),/native_management_preflight_timeout/);
  assert.equal(JSON.parse(await readFile(path.join(stateDir,'sidewisp/native-management.json'))).enabled,false);
 }
 await assert.rejects(enableNativeManagement({...options,enabled:true,probeRun:async()=>{throw Error('not_a_timeout');}}),/not_a_timeout/);
});

test('owner tool reports a sanitized preflight timeout distinctly',async()=>{
 const {registerNativeManagementTool}=await import('../src/adapters/openclaw/management-tool.js');let factory;
 registerNativeManagementTool({registerTool(value){factory=value;}},{stateDir:'/fixture',endpoint:'https://example.test',enable:async()=>{throw Error('native_management_preflight_timeout');}});
 const result=await factory({senderIsOwner:true}).execute('fixture',{enabled:true});
 assert.equal(result.isError,true);assert.equal(JSON.parse(result.content[0].text).error,'native_management_preflight_timeout');
});

test('stale or corrupt lifecycle intent refuses enable before manager installation',async t=>{
 const stateDir=await mkdtemp(path.join(tmpdir(),'native-enable-intent-'));t.after(()=>rm(stateDir,{recursive:true,force:true}));
 const configPath=path.join(stateDir,'openclaw.json'),endpoint='https://example.test';await writeFile(configPath,'{}');
 const installationId='sw_ins_fixture_current';
 await createFileCredentialStore({stateDir}).write({status:'active',installationId,secret:'sw_secret_'+'x'.repeat(32)});
 let installs=0;
 const options={stateDir,endpoint,environment:{OPENCLAW_STATE_DIR:stateDir,OPENCLAW_CONFIG_PATH:configPath},probeRun:async()=>JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:stateDir}}},config:{daemon:{path:configPath}}}),verifyNativeAccess:async()=>{},install:()=>{installs++;return {status:'enabled'};}};
 await enableNativeManagement({...options,enabled:false});
 const managementFile=path.join(stateDir,'sidewisp/native-management.json'),intentFile=path.join(stateDir,'sidewisp/native-desired-state.json');
 const disabled=await readFile(managementFile,'utf8');
 writeNativeIntent({stateDir,endpoint,installationId:'sw_ins_fixture_previous',state:'stopped'});
 const stale=await readFile(intentFile,'utf8');
 for(const content of [stale,'{invalid']){
  await writeFile(intentFile,content);
  await assert.rejects(enableNativeManagement({...options,enabled:true}),/native_intent_unavailable/);
  assert.equal(installs,0);assert.equal(await readFile(managementFile,'utf8'),disabled);assert.equal(await readFile(intentFile,'utf8'),content);
 }
 writeNativeIntent({stateDir,endpoint,installationId,state:'stopped'});
 const stopped=await readFile(intentFile,'utf8');
 await enableNativeManagement({...options,enabled:true});
 assert.equal(installs,1);assert.equal(await readFile(intentFile,'utf8'),stopped);
});
