import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {installPersistentMcp} from '../src/auth/persistent-mcp.js';

// Adapter unit tests only. Real systemd-creds + native Codex acceptance is
// separately exercised on the authorized Linux host; no production key here.
const supported=process.platform==='linux'&&process.getuid?.()===0;
for(const fail of [false,true])test(`persistent MCP installer preserves unrelated config and rolls back failed verification (${fail})`,{skip:!supported},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sw-mcp-install-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const stateDir=path.join(dir,'state'),codexHome=path.join(dir,'codex');fs.mkdirSync(codexHome,{mode:0o700});
 const config=path.join(codexHome,'config.toml'),previous='[mcp_servers.other]\nurl = "https://other.example/mcp"\n';fs.writeFileSync(config,previous,{mode:0o600});
 const secret='sw_mcp_'+'a'.repeat(43),key=randomBytes(32);let verified=false;
 const execute=(cmd,args,opts={})=>{
  assert.ok(args.every(arg=>!arg.includes(secret)));
  if(cmd==='/usr/bin/systemd-creds') {
   if(args[0]==='setup')return '';
   if(args[0]==='encrypt'){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([cipher.update(opts.input),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]);}
   const data=opts.input,decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));decipher.setAuthTag(data.subarray(12,28));return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString();
  }
  assert.equal(cmd,'codex');assert.equal(opts.env.CODEX_HOME,codexHome);
  if(args[1]==='add'){fs.writeFileSync(config,previous+'\n[mcp_servers.'+args[2]+']\nurl = "'+args[4]+'"\n');return '';}
  const text=fs.readFileSync(config,'utf8'),helper=JSON.parse(text.match(/^http_headers_helper = (.+)$/m)[1]);return JSON.stringify({transport:{url:'https://api.sidewisp.com/mcp',http_headers_helper:'<redacted>'}});
 };
 const issued={workspaceId:'fixture',secret,key:{id:'mcp_key_fixture',scopes:['monitoring.read'],expiresAt:new Date(Date.now()+86400000).toISOString()}};
 const action=()=>installPersistentMcp({endpoint:'https://api.sidewisp.com',stateDir,codexHome,issued,execute,verify:async input=>{assert.equal(input.secret,secret);if(fail)throw Error(secret);verified=true;}});
 if(fail){await assert.rejects(action(),/^Error: persistent_mcp_configuration_failed$/);assert.equal(fs.readFileSync(config,'utf8'),previous);return;}
 const result=await action();assert.equal(result.persistent,true);assert.equal(verified,true);
 assert.ok(fs.readFileSync(config,'utf8').startsWith(previous));assert.ok(!fs.readFileSync(config,'utf8').includes(secret));
 const metadataPath=path.join(stateDir,'sidewisp','mcp',fs.readdirSync(path.join(stateDir,'sidewisp/mcp'))[0],'connection.json');
 const metadata=JSON.parse(fs.readFileSync(metadataPath));assert.equal(metadata.keyId,'mcp_key_fixture');
 assert.ok(!fs.readFileSync(metadata.encryptedCredential).includes(Buffer.from(secret)));assert.equal(fs.statSync(metadata.encryptedCredential).mode&0o777,0o600);assert.equal(fs.statSync(metadata.helper).mode&0o777,0o700);
});
