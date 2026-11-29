import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import { createRemediationRunner } from '../src/remediation/runner.js';
import { validateRuntimePlan } from '../src/remediation/runtime-plan.js';
async function fixture(t,{absent=false}={}) {
  const directory=await mkdtemp(path.join(tmpdir(),'sidewisp-runtime-fix-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=path.join(directory,'runtime.json');await writeFile(file,JSON.stringify({agents:{defaults:absent?{}:{maxConcurrent:1}},privateToken:'NEVER_EXPORT_THIS_VALUE'}),{mode:0o600});
  const load=async()=>JSON.parse(await readFile(file,'utf8'));let active=await load(),readSource=load,enabled=true,generation=0,writes=0,polls=0,loseAck=false,clock=Date.now(),gatewayBoot=0;
  active.agents.defaults.maxConcurrent??=4;
  const jobs=[],results=[],confirmed=new Set();const plan={kind:'runtime_config_patch_v1',changes:[{path:'agents.defaults.maxConcurrent',value:3}]};
  const credential={status:'active',installationId:'inst_fixture',secret:'fixture_secret'};
  const api={current:()=>structuredClone(active),async mutateConfigFile(options){assert.equal(options.afterWrite.mode,'restart');options.writeOptions.assertCurrent();const draft=await load();await options.mutate(draft);options.writeOptions.assertCurrent();await writeFile(file,JSON.stringify(draft));writes++;}};
  const fetchImpl=async(url,options)=>{
    assert.equal(options.redirect,'error');const input=JSON.parse(options.body.toString());const ts=options.headers['x-sidewisp-timestamp'],nonce=options.headers['x-sidewisp-nonce'];
    assert.equal(options.headers.authorization,'Sidewisp inst_fixture:'+createHmac('sha256',credential.secret).update(ts+'\n'+nonce+'\n'+createHash('sha256').update(options.body).digest('hex')).digest('hex'));
    if(input.operation==='poll'){polls++;return Response.json({job:jobs[0]??null});}const job=jobs[0];assert.equal(input.actionId,job.actionId);assert.equal(input.claimId,job.claimId);
    if(input.operation==='confirm'){if(confirmed.has(job.actionId))return Response.json({},{status:409});confirmed.add(job.actionId);return Response.json({actionId:job.actionId,confirmed:true});}
    results.push(input);if(loseAck){loseAck=false;return Response.json({},{status:503});}jobs.shift();return Response.json({actionId:input.actionId,state:input.state});
  };
  const make=()=>createRemediationRunner({lockImpl:process.platform === 'linux' ? undefined : async()=>async()=>{},stateDir:directory,endpoint:'https://example.test',credentialProvider:{current:async()=>credential},configApi:api,readSource:()=>readSource(),readRuntimeIdentity:async()=>createHash('sha256').update('fixture_gateway_'+gatewayBoot).digest('hex'),enabled:()=>enabled,fetchImpl,now:()=>clock,generation:'generation_'+generation++});let runner=make();
  return{directory,load,plan,jobs,results,get writes(){return writes;},get polls(){return polls;},get runner(){return runner;},advance(){clock+=600001;},setReadSource(value){readSource=value;},setEnabled(v){enabled=v;},loseAck(){loseAck=true;},async edit(value){const source=await load();source.agents.defaults.maxConcurrent=value;await writeFile(file,JSON.stringify(source));active=await load();},queue(action='execute',extra={}){jobs.push({actionId:'rma_'+(results.length+jobs.length+1),remediationId:'rem_fixture',claimId:'claim_'+(results.length+jobs.length+1),action,plan,permissions:['runtime.config.write','runtime.health.read','runtime.service.restart'],confirmed:false,expiresAtMs:clock+600000,...extra});},async reloadPlugin(){active=await load();active.agents.defaults.maxConcurrent??=4;runner=make();},async restart(){gatewayBoot++;active=await load();active.agents.defaults.maxConcurrent??=4;runner=make();}};
}
test('file mutation waits for active generation, rollback restores source, secrets stay local',async t=>{
 const f=await fixture(t);f.queue();await f.runner.runOnce();assert.equal((await f.load()).agents.defaults.maxConcurrent,3);assert.equal(f.results.length,0);await f.runner.runOnce();assert.equal(f.writes,1);assert.equal(f.results.length,0);
 await f.restart();await f.runner.runOnce();assert.equal(f.results.at(-1).state,'rollback_available');f.queue('rollback');await f.runner.runOnce();assert.equal((await f.load()).agents.defaults.maxConcurrent,1);await f.restart();await f.runner.runOnce();assert.equal(f.results.at(-1).state,'rolled_back');assert.equal(f.writes,2);
 for(const name of await readdir(path.join(f.directory,'sidewisp/remediation'))){const file=path.join(f.directory,'sidewisp/remediation',name);assert.equal((await stat(file)).mode&0o077,0);assert.equal((await readFile(file,'utf8')).includes('NEVER_EXPORT_THIS_VALUE'),false);}assert.equal((await f.load()).privateToken,'NEVER_EXPORT_THIS_VALUE');assert.equal(JSON.stringify(f.results).includes('NEVER_EXPORT_THIS_VALUE'),false);
});
test('rollback restores absent source field and its active default',async t=>{const f=await fixture(t,{absent:true});f.queue();await f.runner.runOnce();await f.restart();await f.runner.runOnce();f.queue('rollback');await f.runner.runOnce();assert.equal(Object.hasOwn((await f.load()).agents.defaults,'maxConcurrent'),false);await f.restart();await f.runner.runOnce();assert.equal(f.results.at(-1).state,'rolled_back');});
test('lost ACK retries only durable result',async t=>{const f=await fixture(t);f.queue();await f.runner.runOnce();await f.restart();f.loseAck();await assert.rejects(f.runner.runOnce());await f.runner.runOnce();assert.equal(f.writes,1);assert.deepEqual(f.results[0],f.results[1]);});
test('rollback conflict preserves manual changes',async t=>{const f=await fixture(t);f.queue();await f.runner.runOnce();await f.restart();await f.runner.runOnce();await f.edit(7);f.queue('rollback');await f.runner.runOnce();assert.equal(f.results.at(-1).errorCode,'rollback_conflict');assert.equal((await f.load()).agents.defaults.maxConcurrent,7);assert.equal(f.writes,1);});
test('disabled host never polls and confirmed job without journal is not executed',async t=>{const f=await fixture(t);f.setEnabled(false);f.queue();await f.runner.runOnce();assert.equal(f.polls,0);f.setEnabled(true);f.jobs[0].confirmed=true;await f.runner.runOnce();assert.equal(f.results.at(-1).errorCode,'execution_interrupted');assert.equal(f.writes,0);});
test('plans reject arbitrary paths, secrets, duplicates, wrong types and shell',()=>{for(const changes of [[{path:'gateway.auth.token',value:3}],[{path:'__proto__.polluted',value:3}],[{path:'agents.defaults.maxConcurrent',value:'shell'}],[{path:'agents.defaults.maxConcurrent',value:0}],[{path:'agents.defaults.maxConcurrent',value:2},{path:'agents.defaults.maxConcurrent',value:3}]])assert.throws(()=>validateRuntimePlan({kind:'runtime_config_patch_v1',changes}));assert.throws(()=>validateRuntimePlan({kind:'shell',changes:[]}));});

test('uncertain committed mutation preserves backup, retry conflicts, explicit rollback recovers',async t=>{
 const f=await fixture(t);f.queue();await f.runner.runOnce();assert.equal((await f.load()).agents.defaults.maxConcurrent,3);
 f.advance();await f.runner.runOnce();assert.equal(f.results.at(-1).state,'verification_failed');
 await f.edit(7);f.queue('retry');await f.runner.runOnce();assert.equal(f.results.at(-1).errorCode,'configuration_conflict');assert.equal((await f.load()).agents.defaults.maxConcurrent,7);
 await f.edit(3);f.queue('rollback');await f.runner.runOnce();assert.equal((await f.load()).agents.defaults.maxConcurrent,1);await f.restart();await f.runner.runOnce();assert.equal(f.results.at(-1).state,'rolled_back');
});

test('a new runner or hot plugin reload without actual Gateway boot change is not success',async t=>{
 const f=await fixture(t);f.queue();await f.runner.runOnce();await f.reloadPlugin();await f.runner.runOnce();assert.equal(f.results.length,0);
 await f.restart();await f.runner.runOnce();assert.equal(f.results.at(-1).state,'rollback_available');
});

test('missing or corrupt saved boot identity never verifies an old mutating journal',async t=>{
 for(const value of [undefined,'not_a_boot_hash']){
  const f=await fixture(t);f.queue();await f.runner.runOnce();const pending=path.join(f.directory,'sidewisp/remediation/pending.json');
  const entry=JSON.parse(await readFile(pending,'utf8'));if(value===undefined)delete entry.runtimeIdentity;else entry.runtimeIdentity=value;
  await writeFile(pending,JSON.stringify(entry),{mode:0o600});await f.reloadPlugin();await f.runner.runOnce();
  assert.equal(f.results.at(-1).state,'verification_failed');assert.equal(f.results.at(-1).verification.checks.includes('runtime.reloaded'),false);assert.equal(f.writes,1);
 }
});

test('missing native persisted-config reader is rejected before changing any field',async t=>{
 const f=await fixture(t);f.setReadSource(async()=>{throw Error('runtime_unsupported');});f.queue();await f.runner.runOnce();
 assert.equal(f.writes,0);assert.equal(f.results.at(-1).errorCode,'runtime_unsupported');assert.equal((await f.load()).agents.defaults.maxConcurrent,1);
});
