import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createNativeControlRunner} from '../src/remediation/native-runner.js';
import {createNativeExecutor} from '../src/remediation/native-executor.js';
async function fixture(t){const stateDir=await mkdtemp(path.join(tmpdir(),'native-control-'));t.after(()=>rm(stateDir,{recursive:true,force:true}));let enabled=true,writes=0,loseAck=false;const jobs=[],results=[];const credential={status:'active',installationId:'inst_fixture',secret:'fixture_secret'};
 const options={stateDir,endpoint:'https://example.test',enabled:()=>enabled,lockImpl:async()=>async()=>{},credentialProvider:{current:async()=>credential},execute:async request=>{writes++;return {operation:request.operation,verified:true};},fetchImpl:async(url,opts)=>{const body=JSON.parse(opts.body);if(body.operation==='poll')return Response.json({job:jobs[0]??null});if(body.operation==='confirm'){jobs[0].confirmed=true;return Response.json({id:body.id,confirmed:true});}results.push(body);if(loseAck){loseAck=false;return Response.json({},{status:503});}jobs.shift();return Response.json({id:body.id,state:body.state});}};
 return {options,jobs,results,get writes(){return writes;},setEnabled(v){enabled=v;},loseAck(){loseAck=true;},queue(){jobs.push({id:'rtop_fixture',claimId:'claim_fixture',request:{operation:'agent_create',params:{name:'worker',agentId:'worker'}},expiresAtMs:Date.now()+600000,confirmed:false});},runner:()=>createNativeControlRunner(options)};}
test('native runner executes once, resends lost ACK without replay and respects local opt-in',async t=>{const f=await fixture(t);f.queue();f.setEnabled(false);await f.runner().runOnce();assert.equal(f.writes,0);f.setEnabled(true);f.loseAck();await assert.rejects(f.runner().runOnce());assert.equal(f.writes,1);await f.runner().runOnce();assert.equal(f.writes,1);assert.equal(f.results.at(-1).state,'succeeded');});
test('confirmed operation without its journal never repeats a side effect',async t=>{const f=await fixture(t);f.queue();f.jobs[0].confirmed=true;await f.runner().runOnce();assert.equal(f.writes,0);assert.equal(f.results.at(-1).errorCode,'execution_interrupted');});
test('native executor uses exact profile and native agent operations, not config array replacement',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-executor-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');let agents=[{id:'main'}],calls=[];
 const run=argv=>{assert.deepEqual(argv,['gateway','status','--no-probe','--json']);return JSON.stringify({service:{loaded:true,runtime:{status:'running',pid:123},command:{environment:{OPENCLAW_STATE_DIR:dir,OPENCLAW_CONFIG_PATH:configPath}}},config:{daemon:{path:configPath}}});};
 const rpc=async(method,params)=>{calls.push({method,params});if(method==='agents.create'){agents.push({id:params.agentId,name:params.name,model:params.model});return {agentId:params.agentId};}if(method==='agents.update'){Object.assign(agents.find(x=>x.id===params.agentId),params);return {agentId:params.agentId};}if(method==='agents.delete'){agents=agents.filter(x=>x.id!==params.agentId);return {agentId:params.agentId};}if(method==='agents.list')return {agents};throw Error('unexpected_method');};
 const execute=createNativeExecutor({run,callGateway:rpc,stateDir:dir,configPath});
 assert.equal((await execute({operation:'agent_create',params:{name:'worker',agentId:'worker',model:'openai/model'}})).verified,true);
 assert.equal((await execute({operation:'agent_update',params:{agentId:'worker',model:'openai/new'}})).agent.model,'openai/new');
 assert.equal((await execute({operation:'agent_delete',params:{agentId:'worker',deleteFiles:false}})).verified,true);
 assert.ok(!calls.some(c=>c.method==='config.patch'));assert.equal(calls.filter(c=>c.method==='agents.list').length,3);
});
test('native config read excludes authority and credentials; patch requires native CAS and active readback',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-config-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'openclaw.json');await writeFile(file,'{}');let config={agents:{defaults:{maxConcurrent:1}},gateway:{auth:{token:'private'}}},hash='a'.repeat(64),revision='old';
 const run=()=>JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:file}}});
 const rpc=async(method,p)=>{if(method==='config.get')return {config,hash,configRevisionHash:revision,appliedConfigHash:revision};if(method==='config.patch'){assert.equal(p.baseHash,hash);assert.equal(p.response,'summary');config.agents.defaults=JSON.parse(p.raw).agents.defaults;hash='b'.repeat(64);revision='new';return {ok:true};}throw Error('unexpected_method');};
 const backups=new Map();const execute=createNativeExecutor({run,callGateway:rpc,stateDir:dir,configPath:file,sleep:async()=>{},backupStore:{async save(id,value){backups.set(id,structuredClone(value));},async load(id){return backups.get(id);}}});
 const read=await execute({operation:'config_read',params:{}});assert.ok(!JSON.stringify(read).includes('private'));assert.equal(read.baseHash,'a'.repeat(64));
 await assert.rejects(execute({operation:'config_patch',params:{baseHash:'c'.repeat(64),patch:{agents:{defaults:{maxConcurrent:3}}}}}),/configuration_conflict/);
 assert.equal((await execute({operation:'config_patch',params:{baseHash:'a'.repeat(64),patch:{agents:{defaults:{maxConcurrent:3}}}}},{operationId:'rtop_fixture'})).verified,true);
 assert.equal((await execute({operation:'config_rollback',params:{operationId:'rtop_fixture'}})).status,'rolled_back');assert.equal(config.agents.defaults.maxConcurrent,1);
});

test('explicit native stop survives outside Gateway; doctor cannot override stop and explicit start clears it',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-stop-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'openclaw.json');await writeFile(file,'{}');let state='running',intent='running',pid=100,doctorCalls=0;
 const run=argv=>{if(argv[0]==='gateway'&&argv[1]==='status')return JSON.stringify({service:{loaded:true,runtime:{status:state,pid},command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:file}}});if(argv[1]==='suspend')return JSON.stringify({status:'ready',suspensionId:'fence_fixture'});if(argv[1]==='stop'){assert.deepEqual(argv,['gateway','stop','--force','--json']);assert.equal(intent,'stopped');state='stopped';pid=0;return '{}';}if(argv[1]==='start'){assert.equal(intent,'running');state='running';pid=101;return '{}';}if(argv[0]==='doctor'){doctorCalls++;return argv.includes('--json')?'{}':'';}throw Error('unexpected_command');};
 const executor=createNativeExecutor({run,callGateway:async()=>({agents:[{id:'main'}]}),stateDir:dir,configPath:file,readDesiredState:async()=>intent,saveDesiredState:async value=>{intent=value;}});
 assert.equal((await executor({operation:'gateway_stop',params:{}})).managerIndependent,true);assert.equal(intent,'stopped');
 await assert.rejects(executor({operation:'doctor_repair',params:{}}),/gateway_intentionally_stopped/);assert.equal(doctorCalls,0);
 assert.equal((await executor({operation:'gateway_start',params:{}})).verified,true);assert.equal(intent,'running');assert.equal(state,'running');
 const repair=await executor({operation:'doctor_repair',params:{}});assert.equal(repair.status,'native_repair_completed');assert.equal(repair.verified,false);assert.equal(doctorCalls,2);
});

test('native config rollback preserves manual additions under a newly created record',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-created-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'openclaw.json');await writeFile(file,'{}');let source={models:{providers:{}}},hash='a'.repeat(64);const backups=new Map();
 const run=()=>JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:file}}});
 const merge=(target,patch)=>{for(const [key,value] of Object.entries(patch)){if(value===null)delete target[key];else if(value&&typeof value==='object'&&!Array.isArray(value)){target[key]??={};merge(target[key],value);}else target[key]=structuredClone(value);}};
 const rpc=async(method,params)=>{if(method==='config.get')return {hash,sourceConfig:structuredClone(source),config:structuredClone(source),configRevisionHash:hash,appliedConfigHash:hash};if(method==='config.patch'){merge(source,JSON.parse(params.raw));hash='b'.repeat(64);return {ok:true,hash};}throw Error('unexpected_method');};
 const executor=createNativeExecutor({run,callGateway:rpc,stateDir:dir,configPath:file,sleep:async()=>{},backupStore:{async save(id,value){backups.set(id,structuredClone(value));},async load(id){return backups.get(id);}}});
 const changed=await executor({operation:'config_patch',params:{baseHash:hash,patch:{models:{providers:{custom:{baseUrl:'https://example.test/v1'}}}}}},{operationId:'rtop_created'});assert.equal(changed.rollbackAvailable,true);
 source.models.providers.custom.ownerAddition='PRESERVE_MANUAL_VALUE';hash='c'.repeat(64);
 await assert.rejects(executor({operation:'config_rollback',params:{operationId:'rtop_created'}}),/rollback_conflict/);assert.equal(source.models.providers.custom.ownerAddition,'PRESERVE_MANUAL_VALUE');
});
test('native arrays explicitly replace and new empty patches cannot broaden rollback scope',async()=>{
 const {configArrayReplacePaths}=await import('../src/remediation/native-config-plan.js');const {validateRuntimeOperation}=await import('../src/remediation/native-catalog.js');
 assert.deepEqual(configArrayReplacePaths({models:{providers:{custom:{models:[{id:'x',input:['text']}]}}}},{}),['models.providers.custom.models','models.providers.custom.models[].input']);
 assert.deepEqual(configArrayReplacePaths({models:{providers:{custom:null}}},{models:{providers:{custom:{models:[]}}}}),['models.providers.custom.models']);
 assert.throws(()=>validateRuntimeOperation('config_patch',{baseHash:'fixture',patch:{agents:{defaults:{}}}}),/empty_patch/);
 assert.throws(()=>validateRuntimeOperation('config_patch',{baseHash:'fixture',patch:{agents:null}}),/native_agent_operation/);
 assert.throws(()=>configArrayReplacePaths({models:{providers:{'ambiguous.key':{models:[]}}}},{}),/owner_action_required/);
});

test('native plugin mutations use supported argv and read state instead of parsing plain mutation stdout',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-plugin-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'openclaw.json');await writeFile(file,'{}');const calls=[];
 const run=argv=>{calls.push(argv);if(argv[0]==='gateway')return JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:file}}});if(argv[1]==='registry')return JSON.stringify({current:{installRecords:{fixture:{source:'npm',spec:'@vendor/fixture@1.0.0',version:'1.0.0',installPath:dir}},plugins:[{pluginId:'fixture',installOwner:'fixture',packageVersion:'1.0.0',rootDir:dir}]}});if(argv[1]==='list')return JSON.stringify({plugins:[{id:'fixture',enabled:true,status:'loaded',version:'1.0.0'}]});return 'Native human-readable command completed';};
 const executor=createNativeExecutor({run,callGateway:async()=>({config:{plugins:{installs:{fixture:{source:'npm',spec:'@vendor/fixture@1.0.0'}}}}}),stateDir:dir,configPath:file});
 assert.equal((await executor({operation:'plugin_enable',params:{pluginId:'fixture'}})).configurationVerified,true);
 assert.equal((await executor({operation:'plugin_install',params:{pluginId:'fixture',packageSpec:'@vendor/fixture@1.0.0'}})).configurationVerified,true);
 assert.ok(calls.some(argv=>JSON.stringify(argv)===JSON.stringify(['plugins','enable','fixture'])));
 assert.ok(calls.some(argv=>JSON.stringify(argv)===JSON.stringify(['plugins','install','npm:@vendor/fixture@1.0.0'])));
 assert.ok(!calls.some(argv=>['enable','install'].includes(argv[1])&&argv.includes('--json')));
 const {validateRuntimeOperation}=await import('../src/remediation/native-catalog.js');
 for(const pluginId of ['sidewisp','Sidewisp','SIDEWISP'])assert.throws(()=>validateRuntimeOperation('plugin_uninstall',{pluginId,confirm:true,keepFiles:true}),/binding_protected/);
});

test('native agent instruction files use workspace/hash fences and restore the private pre-change content',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-agent-file-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');const original='Original private instructions';let content=original;const backups=new Map();const {createHash}=await import('node:crypto');const hash=()=>createHash('sha256').update(content).digest('hex');
 const run=()=>JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:configPath}}});
 const rpc=async(method,p)=>{if(method==='agents.files.get')return {workspace:dir,file:{name:p.name,missing:false,hash:hash(),content}};if(method==='agents.files.set'){assert.equal(p.expectedWorkspace,dir);assert.equal(p.expectedHash,hash());content=p.content;return {ok:true,file:{hash:hash()}};}throw Error('unexpected_method');};
 const execute=createNativeExecutor({run,callGateway:rpc,stateDir:dir,configPath,backupStore:{async save(id,value){backups.set(id,structuredClone(value));},async load(id){return backups.get(id);}}});
 const current=await execute({operation:'agent_file_get',params:{agentId:'main',name:'AGENTS.md'}});
 const changed=await execute({operation:'agent_file_set',params:{agentId:'main',name:'AGENTS.md',content:'New instructions',expectedWorkspace:current.workspace,expectedHash:current.file.hash}},{operationId:'rtop_file_fixture'});assert.equal(changed.verified,true);assert.equal(content,'New instructions');
 const restored=await execute({operation:'agent_file_rollback',params:{operationId:'rtop_file_fixture'}});assert.equal(restored.verified,true);assert.equal(content,original);
});

test('canonical per-agent and installed plugin settings preserve neighbours and use guarded rollback',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-specific-config-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');let source={agents:{entries:{worker:{name:'Worker',thinkingDefault:'low'},neighbour:{name:'Keep me'}}},plugins:{entries:{fixture:{enabled:true,config:{mode:'old'}}}}},hash='a'.repeat(64);const backups=new Map();
 const merge=(target,patch)=>{for(const [key,value] of Object.entries(patch)){if(value===null)delete target[key];else if(value&&typeof value==='object'&&!Array.isArray(value)){target[key]??={};merge(target[key],value);}else target[key]=structuredClone(value);}};
 const run=argv=>JSON.stringify(argv[0]==='plugins'?{plugins:[{id:'fixture'}]}:{service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:configPath}}});
 const rpc=async(method,params)=>{if(method==='config.get')return {sourceConfig:structuredClone(source),config:structuredClone(source),hash,configRevisionHash:hash,appliedConfigHash:hash};if(method==='config.patch'){assert.equal(params.baseHash,hash);merge(source,JSON.parse(params.raw));hash=hash==='a'.repeat(64)?'b'.repeat(64):'c'.repeat(64);return {ok:true,hash};}throw Error('unexpected_method');};
 const execute=createNativeExecutor({run,callGateway:rpc,stateDir:dir,configPath,sleep:async()=>{},backupStore:{async save(id,value){backups.set(id,structuredClone(value));},async load(id){return backups.get(id);}}});
 const changed=await execute({operation:'config_patch',params:{baseHash:hash,patch:{agents:{entries:{worker:{thinkingDefault:'high'}}},plugins:{entries:{fixture:{config:{mode:'new'}}}}}}},{operationId:'rtop_specific'});assert.equal(changed.verified,true);assert.equal(source.agents.entries.worker.thinkingDefault,'high');assert.equal(source.agents.entries.neighbour.name,'Keep me');assert.equal(source.plugins.entries.fixture.enabled,true);
 await execute({operation:'config_rollback',params:{operationId:'rtop_specific'}});assert.equal(source.agents.entries.worker.thinkingDefault,'low');assert.equal(source.plugins.entries.fixture.config.mode,'old');
 await assert.rejects(execute({operation:'config_patch',params:{baseHash:hash,patch:{agents:{entries:{missing:{model:'x'}}}}}},{operationId:'rtop_missing'}),/owner_action_required/);
 const {validateRuntimeOperation}=await import('../src/remediation/native-catalog.js');
 for(const patch of [{agents:{entries:{worker:null}}},{agents:{entries:{worker:{id:'neighbour'}}}},{agents:{entries:{worker:{tools:{exec:{security:'full'}}}}}},{plugins:{entries:{fixture:{enabled:false}}}},{plugins:{entries:{Sidewisp:{config:{enabled:false}}}}}])assert.throws(()=>validateRuntimeOperation('config_patch',{baseHash:hash,patch}));
});

test('skill installation pins source/version/owner and verifies actual workspace provenance',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-skill-install-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');const calls=[],skillDir=path.join(dir,'skills','fixture');await mkdir(skillDir,{recursive:true});await writeFile(path.join(skillDir,'SKILL.md'),'fixture');let linked=true;
 const run=()=>JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:configPath}}});
 const rpc=async(method,params)=>{calls.push({method,params});if(method==='sidewisp.status')return {nativeManagement:{skillRegistry:'https://clawhub.ai'}};if(method==='skills.install'){assert.equal(params.force,false);assert.equal(params.confirmInstall,undefined);assert.equal(params.expectedRegistry,undefined);return {ok:true,slug:'fixture',version:params.version,targetDir:skillDir};}if(method==='skills.status'){assert.equal(params.refresh,true);return {workspaceDir:dir,skills:[{name:'fixture',baseDir:skillDir,filePath:path.join(skillDir,'SKILL.md'),...(linked?{clawhub:{status:'linked',valid:true,registry:'https://clawhub.ai',slug:'fixture',installedVersion:'1.2.3',ownerHandle:'owner'}}:{})}]};}throw Error('unexpected_method');};
 const execute=createNativeExecutor({run,callGateway:rpc,stateDir:dir,configPath});const params={agentId:'main',source:'clawhub',slug:'owner/fixture',version:'1.2.3',confirmInstall:true};
 assert.equal((await execute({operation:'skill_install',params})).verified,true);assert.deepEqual(calls.map(c=>c.method),['sidewisp.status','skills.status','skills.install','skills.status']);
 linked=false;assert.equal((await execute({operation:'skill_install',params})).verified,false);calls.length=0;
 await assert.rejects(execute({operation:'skill_install',params:{...params,expectedRegistry:'https://other.test'}}),/owner_action_required/);assert.ok(!calls.some(c=>c.method==='skills.install'));
 const {validateRuntimeOperation}=await import('../src/remediation/native-catalog.js');
 for(const overrides of [{source:'upload'},{version:'latest'},{slug:'https://example.test/skill'},{confirmInstall:false},{force:true}])assert.throws(()=>validateRuntimeOperation('skill_install',{...params,...overrides}));
});

test('plugin pages stay bounded even when native inventory contains large manifests',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-plugin-size-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');const plugins=Array.from({length:79},(_,i)=>({id:'plugin'+i,name:'P'+i,version:'1.0.0',status:'loaded',configSchema:{description:'large'.repeat(20000)}}));
 const run=argv=>JSON.stringify(argv[0]==='plugins'?{plugins}:{service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:configPath}}});const execute=createNativeExecutor({run,stateDir:dir,configPath,callGateway:async()=>{throw Error('unexpected_rpc');}});
 const first=await execute({operation:'plugins_list',params:{limit:50}});assert.equal(first.plugins.length,50);assert.equal(first.total,79);assert.equal(first.nextOffset,50);assert.ok(JSON.stringify(first).length<64000);
 const second=await execute({operation:'plugins_list',params:{offset:first.nextOffset}});assert.equal(second.plugins.length,29);assert.equal(second.nextOffset,null);
});

test('oversized pre-existing instruction files are refused before backup or mutation',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-large-before-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');let writes=0;const content='я'.repeat(9000);
 const run=()=>JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:configPath}}});
 const execute=createNativeExecutor({run,stateDir:dir,configPath,backupStore:{save:async()=>{writes++;}},callGateway:async method=>{if(method==='agents.files.get')return {workspace:dir,file:{content,hash:'a'.repeat(64)}};writes++;throw Error('must_not_write');}});
 await assert.rejects(execute({operation:'agent_file_set',params:{agentId:'main',name:'AGENTS.md',content:'new',expectedWorkspace:dir,expectedHash:'a'.repeat(64)}},{operationId:'rtop_large'}),/owner_action_required/);assert.equal(writes,0);
});

test('a failed readback after plugin mutation reports completed command with unknown state, never repeats it',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-plugin-readback-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');let writes=0;
 const run=argv=>{if(argv[0]==='gateway')return JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:configPath}}});if(argv[1]==='enable'){writes++;return 'Enabled';}throw Error('readback unavailable');};
 const execute=createNativeExecutor({run,stateDir:dir,configPath,callGateway:async()=>{throw Error('unexpected_rpc');}});const result=await execute({operation:'plugin_enable',params:{pluginId:'fixture'}});assert.equal(writes,1);assert.equal(result.nativeCommandCompleted,true);assert.equal(result.verified,false);assert.equal(result.readbackAvailable,false);assert.equal(result.status,'native_command_completed_pending_readback');
});


test('noninteractive stop acknowledgement cannot bypass native busy fencing or accept caller force',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-stop-busy-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=path.join(dir,'openclaw.json');await writeFile(file,'{}');let writes=0,stopCalls=0;
 const run=argv=>{if(argv[1]==='status')return JSON.stringify({service:{loaded:true,runtime:{status:'running',pid:123},command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:file}}});if(argv[1]==='suspend')return JSON.stringify({status:'busy'});if(argv[1]==='stop'){stopCalls++;throw Error('must_not_stop');}throw Error('unexpected_command');};
 const executor=createNativeExecutor({run,callGateway:async()=>({serving:{port:29744}}),stateDir:dir,configPath:file,saveDesiredState:async()=>{writes++;}});
 await assert.rejects(executor({operation:'gateway_stop',params:{}}),/host_activation_busy/);assert.equal(stopCalls,0);assert.equal(writes,0);
 await assert.rejects(executor({operation:'gateway_stop',params:{force:true}}),/invalid_runtime_params/);assert.equal(stopCalls,0);assert.equal(writes,0);
});

test('plugin reload recovers an unavailable collector using the exact managed port and native refusal gates',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-reload-'));t.after(()=>rm(dir,{recursive:true,force:true}));const configPath=path.join(dir,'openclaw.json');await writeFile(configPath,'{}');const calls=[];let port=19411,rejectReload=false,rpcCalls=0;
 const run=(argv,options)=>{calls.push({argv,options});if(argv[0]==='gateway')return JSON.stringify({service:{loaded:true,command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:configPath}},gateway:{port}});if(argv[1]==='reload'){if(rejectReload)throw Error('native_busy');return JSON.stringify({ok:true});}if(argv[1]==='list')return JSON.stringify({plugins:[{id:'sidewisp',status:'loaded'}]});throw Error('unexpected_command');};
 const execute=createNativeExecutor({run,callGateway:async()=>{rpcCalls++;throw Error('unknown method sidewisp.status');},stateDir:dir,configPath});
 const result=await execute({operation:'plugin_reload',params:{pluginId:'sidewisp'}});assert.equal(result.nativeCommandCompleted,undefined);assert.equal(result.verified,false);assert.equal(result.plugin.status,'loaded');assert.equal(rpcCalls,0);
 const reloads=()=>calls.filter(c=>c.argv[1]==='reload');assert.deepEqual(reloads()[0],{argv:['plugins','reload','sidewisp','--json'],options:{gatewayPort:19411}});
 rejectReload=true;await assert.rejects(execute({operation:'plugin_reload',params:{pluginId:'sidewisp'}}),/native_busy/);assert.equal(reloads().length,2);
 port=undefined;await assert.rejects(execute({operation:'plugin_reload',params:{pluginId:'sidewisp'}}),/native_gateway_target_unverified/);assert.equal(reloads().length,2);
 const {validateRuntimeOperation}=await import('../src/remediation/native-catalog.js');
 for(const pluginId of ['sidewisp','Sidewisp','SIDEWISP']){
  assert.equal(validateRuntimeOperation('plugin_reload',{pluginId}).operation,'plugin_reload');
  for(const operation of ['plugin_disable','plugin_enable','plugin_uninstall'])assert.throws(()=>validateRuntimeOperation(operation,{pluginId,...(operation==='plugin_uninstall'?{confirm:true,keepFiles:true}:{})}),/binding_protected/);
 }
 assert.throws(()=>validateRuntimeOperation('plugin_reload',{pluginId:'sidewisp',force:true}));
});
