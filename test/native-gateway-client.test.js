import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {connectNativeLoginGateway} from '../src/remediation/native-gateway-client.js';
async function fixture(t){const dir=await mkdtemp(path.join(tmpdir(),'native-ws-'));t.after(()=>rm(dir,{recursive:true,force:true}));const canonical=await realpath(dir);const file=path.join(dir,'openclaw.json');await writeFile(file,'{}');let options,stops=0;const credential={status:'active',installationId:'inst_fixture'};const run=argv=>JSON.stringify(argv[1]==='status'?{service:{loaded:true,runtime:{status:'running',pid:123},command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:file}},rpc:{ok:true},gateway:{port:29744}}:argv[2]==='sidewisp.status'?{endpoint:'https://example.test',installation:{installationId:'inst_fixture'},connectionReadiness:{ready:true,stateId:createHash('sha256').update(canonical).digest('hex')}}:{config:{gateway:{tls:{enabled:false}}}});
 class Client{constructor(opts){options=opts;}start(){queueMicrotask(()=>options.onHelloOk({auth:{method:'device-token',role:'operator',scopes:['operator.read','operator.admin']},features:{methods:['models.authLogin','wizard.next','wizard.status','wizard.cancel']}}));}async request(method,params,{signal}){signal.throwIfAborted();if(method==='sidewisp.status')return {endpoint:'https://example.test',installation:{installationId:'inst_fixture'},connectionReadiness:{ready:true,stateId:createHash('sha256').update(canonical).digest('hex')},serving:{pid:123,port:29744}};return {method,params};}stop(){stops++;}async stopAndWait(){stops++;}}
 return {args:{run,stateDir:dir,configPath:file,endpoint:'https://example.test',credentialProvider:{current:async()=>credential},loadSdk:async()=>({GatewayClient:Client}),loadSnapshot:async()=>({valid:true,config:{gateway:{tls:{enabled:false}}}})},get options(){return options;},get stops(){return stops;}};}
test('persistent native login uses existing read-only device grant on exact host and dies on disconnect',async t=>{const f=await fixture(t);let lost=false;const client=await connectNativeLoginGateway({...f.args,onClose:()=>{lost=true;}});assert.equal(f.options.url,'ws://127.0.0.1:29744');assert.equal(f.options.sharedStateMode,'read-only');assert.equal(Object.hasOwn(f.options,'deviceIdentity'),false);assert.deepEqual(f.options.scopes,['operator.read','operator.admin']);await client.request('models.authLogin',{sessionId:'x'});await client.request('wizard.next',{sessionId:'x'});f.options.onClose();assert.equal(lost,true);await assert.rejects(client.request('wizard.next',{sessionId:'x'}));await client.stopAndWait();});

test('native connector rejects a different serving process before the operation can run',async t=>{
 const f=await fixture(t);const {GatewayClient:Base}=await f.args.loadSdk();
 class WrongProcess extends Base{async request(method,params,options){const value=await super.request(method,params,options);if(method==='sidewisp.status')value.serving.pid=999;return value;}}
 await assert.rejects(connectNativeLoginGateway({...f.args,loadSdk:async()=>({GatewayClient:WrongProcess})}),/target_unverified/);assert.ok(f.stops>0);
});
