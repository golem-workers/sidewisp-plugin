import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {stageRuntimeCompanion,finalizeRuntimeCompanion} from '../src/auth/runtime-companion.js';
function fixture(version){const root=fs.mkdtempSync(path.join(os.tmpdir(),'sidewisp-native-sdk-')),runtime=path.join(root,'runtime'),stateDir=path.join(root,'state');fs.mkdirSync(path.join(runtime,'dist'),{recursive:true});fs.mkdirSync(stateDir);const exports={};for(const k of ['plugin-entry','agent-runtime','config-mutation']){const f='./dist/'+k+'.js';fs.writeFileSync(path.join(runtime,f),'');exports['./plugin-sdk/'+k]={default:f};}fs.writeFileSync(path.join(runtime,'package.json'),JSON.stringify({name:'openclaw',version,exports}));for(const [name,markers] of Object.entries({'services-native.mjs':'withPluginServiceScheduler runOutsideOperatorToolGatewayAuthority retainConsumer lease','hooks-native.mjs':'reply_dispatch message_sent before_dispatch','registry-native.mjs':'registerAgentEventSubscription registerService createPluginApi','delivery-native.mjs':'runMessageSent sessionKeyForInternalHooks'}))fs.writeFileSync(path.join(runtime,'dist',name),markers);return {root,runtime,stateDir,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};}
for(const version of ['2026.10.1','2026.11.0','2027.1.1'])test(`native capabilities admit ${version} without binary transplant or restart`,()=>{const f=fixture(version);try{const result=stageRuntimeCompanion(f);assert.equal(result.native,true);assert.equal(result.changed,false);assert.equal(result.activationRequired,false);assert.equal(fs.existsSync(path.join(f.stateDir,'sidewisp')),false);}finally{f.cleanup();}});
test('a newer version with missing ownership capability is rejected for its actual missing capability',()=>{const f=fixture('2026.10.1');try{fs.writeFileSync(path.join(f.runtime,'dist/services-native.mjs'),'missing ownership');assert.throws(()=>stageRuntimeCompanion(f),/runtime_capability_missing_services_/);}finally{f.cleanup();}});

test('native preparation finalizes its journal on a fresh profile without requiring binary staging',()=>{const f=fixture('2026.10.1');try{const prepared=stageRuntimeCompanion(f);finalizeRuntimeCompanion({...f,prepared});const result=JSON.parse(fs.readFileSync(path.join(f.stateDir,'sidewisp/runtime-companion-4013/result.json')));assert.equal(result.phase,'completed');assert.equal(result.native,true);assert.equal(result.changed,false);}finally{f.cleanup();}});


test('current split native registration is accepted without the retired internal factory',()=>{
 const f=fixture('2026.11.12');try{
  fs.writeFileSync(path.join(f.runtime,'dist/registry-native.mjs'),'registerAgentEventSubscription');
  const loader=path.join(f.runtime,'dist/loader-runtime-load-current.mjs');
  fs.writeFileSync(loader,'registerAgentEventSubscription registerService');
  const result=stageRuntimeCompanion(f);assert.equal(result.native,true);assert.equal(result.changed,false);assert.equal(result.activationRequired,false);
  assert.ok(Object.hasOwn(result.hashes,'dist/loader-runtime-load-current.mjs'));assert.equal(fs.existsSync(path.join(f.stateDir,'sidewisp')),false);
  fs.writeFileSync(loader,'registerAgentEventSubscription');assert.throws(()=>stageRuntimeCompanion(f),/runtime_capability_missing_registry_/);
 }finally{f.cleanup();}
});
