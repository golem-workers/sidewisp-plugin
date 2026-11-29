import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readGatewayIdentity} from '../src/remediation/gateway-identity.js';
async function fixture(t){
 const calls=[];const state={boot:'gateway_boot_1',status:'started',ready:200,redirect:false,changing:false};
 const server=createServer((req,res)=>{calls.push({path:req.url,headers:req.headers});res.setHeader('content-type','application/json');
  if(state.redirect){res.writeHead(302,{location:'http://example.invalid/'});res.end('{}');return;}
  if(req.url==='/readyz'){res.statusCode=state.ready;res.end('{"ready":true}');return;}
  res.end(JSON.stringify({status:state.status,...(state.boot?{gatewayBootId:state.boot}:{})}));if(state.changing)state.boot+='x';
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return{calls,state,port:server.address().port,configApi:{current:()=>({gateway:{port:1,auth:{token:'LOCAL_SECRET_MUST_NOT_BE_USED'}}})}};
}
test('direct ready loopback startup probe uses no credentials or Origin and returns genuine hashed boot ID',async t=>{
 const f=await fixture(t);const first=await readGatewayIdentity(f.configApi,{port:f.port});assert.equal(first.length,64);assert.deepEqual(f.calls.map(x=>x.path),['/startupz','/readyz','/startupz']);
 for(const call of f.calls){assert.equal(call.headers['x-openclaw-startup-boot-id'],'1');assert.equal(call.headers.authorization,undefined);assert.equal(call.headers.origin,undefined);assert.ok(call.headers.host.startsWith('127.0.0.1:'));}
 f.state.boot='gateway_boot_2';assert.notEqual(await readGatewayIdentity(f.configApi,{port:f.port}),first);assert.equal(first.includes('LOCAL_SECRET_MUST_NOT_BE_USED'),false);
});
test('missing identity, not-started state, denied readiness, redirects and changing generations fail closed',async t=>{
 const f=await fixture(t);for(const change of [{boot:null},{boot:'valid',status:'starting'},{status:'started',ready:503},{ready:200,redirect:true},{redirect:false,changing:true}]){Object.assign(f.state,change);await assert.rejects(readGatewayIdentity(f.configApi,{port:f.port}),/^Error: runtime_identity_unavailable$/);}
 assert.equal(f.calls.some(x=>x.path!=='/startupz'&&x.path!=='/readyz'),false);
});
test('does not weaken TLS or use an arbitrary destination',async()=>{
 for(const gateway of [{port:0},{port:70000},{port:29743,tls:{enabled:true}}])await assert.rejects(readGatewayIdentity({current:()=>({gateway})},{port:gateway.port}));
});

test('unknown serving listener never falls back to a stale config port',async t=>{
 const f=await fixture(t);await assert.rejects(readGatewayIdentity(f.configApi));assert.equal(f.calls.length,0);
 await readGatewayIdentity(f.configApi,{port:f.port});assert.equal(f.calls.length,3);
});
