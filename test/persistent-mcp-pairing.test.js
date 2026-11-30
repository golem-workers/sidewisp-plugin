import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {createDeviceAuthorizationClient} from '../src/auth/device-authorization.js';
import {createFileCredentialStore} from '../src/auth/credentials.js';

const issued={workspaceId:'workspace',secret:'sw_mcp_'+'a'.repeat(43),key:{id:'mcp_key_fixture',expiresAt:new Date(Date.now()+86400000).toISOString(),scopes:['monitoring.read']}};
test('persistent MCP is negotiated before begin and never ACKed before successful storage and verification',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'sw-mcp-pair-'));t.after(()=>fs.rm(stateDir,{recursive:true,force:true}));
 const id='sw_pair_'+'x'.repeat(32);let mayPersist=false,saved=false,acks=0;
 const client=createDeviceAuthorizationClient({endpoint:'https://example.com',stateDir,persistMcp:async input=>{assert.equal(input.issued.secret,issued.secret);if(!mayPersist)throw Error('credential_store_unavailable');saved=true;},fetchImpl:async(url,options)=>{
  const input=JSON.parse(options.body);
  if(url.pathname.endsWith('/begin'))return input.mcpClient==='codex-persistent-v1'?Response.json({id,userCode:'ABCDEF1234',autoConnect:true,expiresAtMs:Date.now()+60000}):Response.json({error:'persistent_mcp_client_required'},{status:409});
  if(input.acknowledge){assert.equal(saved,true);assert.equal(input.mcpAcknowledge,true);acks++;return Response.json({status:'completed'});}
  return Response.json({status:'approved',credential:{installationId:'sw_ins_12345678abcdefgh',installationSecret:'sw_secret_'+'b'.repeat(43)},mcpCredential:issued});
 }});
 assert.equal((await client.begin({id,runtime:'openclaw'})).autoConnect,true);
 await assert.rejects(client.poll(),/credential_store_unavailable/);assert.equal(acks,0);
 await fs.stat(path.join(stateDir,'sidewisp/device-authorization.json'));
 mayPersist=true;assert.equal((await client.poll()).status,'credential_saved');assert.equal(acks,1);
});
test('same-installation reuse persists MCP before signed ACK, without rewriting the collector binding',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'sw-mcp-reuse-'));t.after(()=>fs.rm(stateDir,{recursive:true,force:true}));
 const id='sw_pair_'+'y'.repeat(32),expiresAtMs=Date.now()+60000,binding={installationId:'sw_ins_12345678abcdefgh',secret:'sw_secret_'+'b'.repeat(43),status:'active'};
 const store=createFileCredentialStore({stateDir});await store.write(binding);let saved=false,calls=0;
 const client=createDeviceAuthorizationClient({endpoint:'https://example.com',stateDir,persistMcp:async()=>{saved=true;},fetchImpl:async(url,options)=>{
  const input=JSON.parse(options.body);
  if(url.pathname.endsWith('/preparation'))return Response.json({status:'waiting'});
  calls++;assert.ok(options.headers.authorization.startsWith('Sidewisp '+binding.installationId+':'));
  if(!input.mcpClient)return Response.json({error:'persistent_mcp_client_required'},{status:409});
  const base={id,expiresAtMs,installationId:binding.installationId,reusedExistingInstallation:true};
  if(input.mcpAcknowledge){assert.equal(saved,true);return Response.json({...base,status:'completed'});}
  return Response.json({...base,status:'approved',mcpCredential:issued});
 }});
 await client.reportPreparation({id,stage:'verifying'});
 const result=await client.reuseExisting({id,runtime:'openclaw',expiresAtMs});assert.equal(result.bindingPreserved,true);assert.equal(calls,3);assert.deepEqual(await store.read(),binding);
});
