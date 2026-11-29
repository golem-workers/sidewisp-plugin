import test from 'node:test';
import assert from 'node:assert/strict';
import {readGatewayIdentity} from '../src/remediation/gateway-identity.js';
const configApi={current:()=>({gateway:{port:29743,auth:{mode:'token',token:'LOCAL_FIXTURE_AUTH_ONLY'}}})};
test('reads only authenticated loopback Hello boot identity without RPC, enrollment or shared state writes',async()=>{
 let stopped=false, options;
 class Client{constructor(input){options=input;}start(){queueMicrotask(()=>options.onHelloOk({server:{bootId:'gateway_boot_1'}}));}async stopAndWait(){stopped=true;}request(){throw Error('RPC forbidden');}}
 const id=await readGatewayIdentity(configApi,{loadSdk:async()=>({GatewayClient:Client})});assert.equal(id.length,64);assert.equal(stopped,true);
 assert.equal(options.url,'ws://127.0.0.1:29743');assert.equal(options.token,'LOCAL_FIXTURE_AUTH_ONLY');assert.equal(options.deviceIdentity,null);assert.equal(options.sharedStateMode,'read-only');assert.deepEqual(options.scopes,[]);
 assert.equal(id.includes('LOCAL_FIXTURE_AUTH_ONLY'),false);
});
test('missing boot identity and rejected auth fail closed without raw details',async()=>{
 class Client{constructor(options){this.options=options;}start(){this.options.onHelloOk({server:{version:'same_version'}});}async stopAndWait(){}}
 await assert.rejects(readGatewayIdentity(configApi,{loadSdk:async()=>({GatewayClient:Client})}),/^Error: runtime_identity_unavailable$/);
 class Denied{constructor(options){this.options=options;}start(){this.options.onConnectError(new Error('LOCAL_FIXTURE_AUTH_ONLY'));}async stopAndWait(){}}
 await assert.rejects(readGatewayIdentity(configApi,{loadSdk:async()=>({GatewayClient:Denied})}),/^Error: runtime_identity_unavailable$/);
});
test('does not change gateway policy or disable TLS checks to obtain identity',async()=>{
 for(const gateway of [{port:0},{port:29743,tls:{enabled:true}},{port:29743,auth:{mode:'none'}},{port:29743,auth:{mode:'trusted-proxy'}}])await assert.rejects(readGatewayIdentity({current:()=>({gateway})}));
});
