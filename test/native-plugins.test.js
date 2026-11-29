import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readNativePluginRegistry,nativePluginOwner,pinnedNpmPluginMatches} from '../src/remediation/native-plugins.js';
test('plugin ownership uses durable native index; missing, shared and overlapping roots fail closed',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'native-registry-'));t.after(()=>rm(dir,{recursive:true,force:true}));const own=path.join(dir,'sidewisp'),target=path.join(dir,'fixture');await mkdir(own);await mkdir(target);
 const registry=readNativePluginRegistry({current:{plugins:[{pluginId:'sidewisp',rootDir:own},{pluginId:'fixture',installOwner:'fixture',packageVersion:'1.0.0',rootDir:target}],installRecords:{fixture:{source:'npm',spec:'@vendor/fixture@1.0.0',resolvedName:'@vendor/fixture',resolvedVersion:'1.0.0',installPath:target}}}});
 assert.equal(nativePluginOwner(registry,'fixture',{uninstall:true}).owner,'fixture');assert.equal(pinnedNpmPluginMatches(registry,'fixture','@vendor/fixture@1.0.0'),true);assert.equal(pinnedNpmPluginMatches(registry,'fixture','@vendor/fixture@2.0.0'),false);
 registry.plugins[1].installOwnerAmbiguous=true;assert.throws(()=>nativePluginOwner(registry,'fixture'),/owner_action_required/);delete registry.plugins[1].installOwnerAmbiguous;
 assert.throws(()=>readNativePluginRegistry({current:{plugins:[]}}),/owner_action_required/);
 registry.plugins.push({pluginId:'secondary',rootDir:target});assert.throws(()=>nativePluginOwner(registry,'fixture',{uninstall:true}),/owner_action_required/);registry.plugins.pop();
 registry.installRecords.ambiguous={...registry.installRecords.fixture};assert.throws(()=>nativePluginOwner(registry,'fixture',{uninstall:true}),/owner_action_required/);delete registry.installRecords.ambiguous;
 registry.installRecords.fixture.installPath=dir;assert.throws(()=>nativePluginOwner(registry,'fixture',{uninstall:true}),/binding_protected/);
});
