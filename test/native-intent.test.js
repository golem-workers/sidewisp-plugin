import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,stat,symlink} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {writeNativeIntent,readNativeIntent} from '../src/remediation/native-intent.js';
test('native desired state is private and durable; malformed or foreign state never means absent',async t=>{
 const stateDir=await mkdtemp(path.join(tmpdir(),'native-intent-'));t.after(()=>rm(stateDir,{recursive:true,force:true}));const options={stateDir,endpoint:'https://example.test',installationId:'inst_fixture'};
 assert.equal(readNativeIntent({...options,allowMissing:true}),null);writeNativeIntent({...options,state:'stopped'});
 assert.equal(readNativeIntent(options).state,'stopped');const file=path.join(stateDir,'sidewisp/native-desired-state.json');assert.equal((await stat(file)).mode&0o777,0o600);
 assert.throws(()=>readNativeIntent({...options,installationId:'other',allowMissing:true}),/unavailable/);
 await writeFile(file,'{broken',{mode:0o600});assert.throws(()=>readNativeIntent({...options,allowMissing:true}),/unavailable/);
 writeNativeIntent({...options,state:'running'});assert.equal(readNativeIntent(options).state,'running');
 await rm(file);const outside=path.join(stateDir,'outside.json');await writeFile(outside,'{}',{mode:0o600});await symlink(outside,file);assert.throws(()=>readNativeIntent({...options,allowMissing:true}),/unavailable/);
});
