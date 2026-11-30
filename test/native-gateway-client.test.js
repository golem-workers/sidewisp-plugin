import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {connectNativeLoginGateway} from '../src/remediation/native-gateway-client.js';
async function fixture(t){const dir=await mkdtemp(path.join(tmpdir(),'native-ws-'));t.after(()=>rm(dir,{recursive:true,force:true}));const canonical=await realpath(dir);const file=path.join(dir,'openclaw.json');await writeFile(file,'{}');let options,stops=0;const credential={status:'active',installationId:'inst_fixture'};const run=argv=>JSON.stringify(argv[1]==='status'?{service:{loaded:true,runtime:{status:'running',pid:123},command:{environment:{OPENCLAW_STATE_DIR:dir}}},config:{daemon:{path:file}},rpc:{ok:true},gateway:{port:29744}}:argv[2]==='sidewisp.status'?{endpoint:'https://example.test',installation:{installationId:'inst_fixture'},connectionReadiness:{ready:true,stateId:createHash('sha256').update(canonical).digest('hex')}}:{config:{gateway:{tls:{enabled:false}}}});
 class Client{constructor(opts){options=opts;}start(){queueMicrotask(()=>options.onHelloOk({auth:{method:'device-token',role:'operator',scopes:['operator.read','operator.admin']},features:{methods:['models.authLogin','wizard.next','wizard.status','wizard.cancel','agents.list']}}));}async request(method,params,{signal}){signal.throwIfAborted();if(method==='sidewisp.status')return {endpoint:'https://example.test',installation:{installationId:'inst_fixture'},connectionReadiness:{ready:true,stateId:createHash('sha256').update(canonical).digest('hex')},serving:{pid:123,port:29744}};return {method,params};}stop(){stops++;}async stopAndWait(){stops++;}}
 return {credential,args:{run,stateDir:dir,configPath:file,endpoint:'https://example.test',credentialProvider:{current:async()=>credential},loadSdk:async()=>({GatewayClient:Client}),loadSnapshot:async()=>({valid:true,config:{gateway:{tls:{enabled:false}}}})},get options(){return options;},get stops(){return stops;}};}
test('persistent native login uses existing read-only device grant on exact host and dies on disconnect',async t=>{const f=await fixture(t);let lost=false;const client=await connectNativeLoginGateway({...f.args,onClose:()=>{lost=true;}});assert.equal(f.options.url,'ws://127.0.0.1:29744');assert.equal(f.options.sharedStateMode,'read-only');assert.equal(Object.hasOwn(f.options,'deviceIdentity'),false);assert.deepEqual(f.options.scopes,['operator.read','operator.admin']);await client.request('models.authLogin',{sessionId:'x'});await client.request('wizard.next',{sessionId:'x'});f.options.onClose();assert.equal(lost,true);await assert.rejects(client.request('wizard.next',{sessionId:'x'}));await client.stopAndWait();});

test('native connector rejects a different serving process before the operation can run',async t=>{
 const f=await fixture(t);const {GatewayClient:Base}=await f.args.loadSdk();
 class WrongProcess extends Base{async request(method,params,options){const value=await super.request(method,params,options);if(method==='sidewisp.status')value.serving.pid=999;return value;}}
 await assert.rejects(connectNativeLoginGateway({...f.args,loadSdk:async()=>({GatewayClient:WrongProcess})}),/target_unverified/);assert.ok(f.stops>0);
});

test('degraded collector health permits bound recovery but initial enable and every authority mismatch fail closed',async t=>{
 const f=await fixture(t);const {connectBoundNativeGateway}=await import('../src/remediation/native-gateway-client.js');const {GatewayClient:Base}=await f.args.loadSdk();
 const loader=mutate=>async()=>({GatewayClient:class extends Base{async request(method,params,options){const value=await super.request(method,params,options);if(method==='sidewisp.status'){value.connectionReadiness.ready=false;return mutate?mutate(value):value;}return value;}}});
 const client=await connectBoundNativeGateway({...f.args,loadSdk:loader(),requiredMethods:['agents.list']});assert.equal((await client.request('agents.list',{})).method,'agents.list');await client.stopAndWait();
 await assert.rejects(connectBoundNativeGateway({...f.args,loadSdk:loader(),requireReady:true}),/target_unverified/);
 for(const change of [v=>{v.endpoint='https://wrong.test';return v;},v=>{v.installation.installationId='other';return v;},v=>{v.connectionReadiness.stateId='wrong';return v;},v=>{v.serving.pid++;return v;},v=>{v.serving.port++;return v;},()=>undefined]) {
  const old=f.stops;await assert.rejects(connectBoundNativeGateway({...f.args,loadSdk:loader(change)}));assert.ok(f.stops>old);
 }
 f.credential.status='revoked';await assert.rejects(connectBoundNativeGateway({...f.args,loadSdk:loader()}),/target_unverified/);f.credential.status='active';
 class BadGrant extends Base{constructor(options){super({...options,onHelloOk:hello=>options.onHelloOk({...hello,auth:{...hello.auth,method:'token'}})});}}
 await assert.rejects(connectBoundNativeGateway({...f.args,loadSdk:async()=>({GatewayClient:BadGrant})}),/authorization_required/);
 class FailedStatus extends Base{async request(){throw Error('status_unavailable');}}
 const old=f.stops;await assert.rejects(connectBoundNativeGateway({...f.args,loadSdk:async()=>({GatewayClient:FailedStatus})}),/status_unavailable/);assert.ok(f.stops>old);
});


test('a slow native write gets a bounded budget and timeout never becomes a retry',async t=>{
 const f=await fixture(t);const {GatewayClient:Base}=await f.args.loadSdk();let writes=0;
 class SlowWrite extends Base{async request(method,params,options){
  if(method==='agents.create'){
   writes++;assert.ok(options.timeoutMs>=145009,'measured native creation must fit the request budget');assert.ok(options.timeoutMs<900000,'request stays bounded inside cloud admission lifetime');
   throw Object.assign(Error('private native diagnostic'),{code:'CLIENT_TIMEOUT',requestSent:true,method,timeoutMs:options.timeoutMs});
  }
  return super.request(method,params,options);
 }}
 const {connectBoundNativeGateway}=await import('../src/remediation/native-gateway-client.js');
 const client=await connectBoundNativeGateway({...f.args,loadSdk:async()=>({GatewayClient:SlowWrite})});
 await assert.rejects(client.request('agents.create',{name:'fixture'}),error=>error.message==='execution_interrupted'&&!error.message.includes('private'));
 assert.equal(writes,1);await client.stopAndWait();
});


test('slow hello may complete after ten seconds but still requires the existing admin grant',async t=>{
 const f=await fixture(t);const {GatewayClient:Base}=await f.args.loadSdk();class SlowHello extends Base{start(){}}
 t.mock.timers.enable({apis:['setTimeout']});const {connectBoundNativeGateway}=await import('../src/remediation/native-gateway-client.js');
 const pending=connectBoundNativeGateway({...f.args,loadSdk:async()=>({GatewayClient:SlowHello})});
 await new Promise(resolve=>setImmediate(resolve));assert.ok(f.options);t.mock.timers.tick(12000);
 f.options.onHelloOk({auth:{method:'device-token',role:'operator',scopes:['operator.read','operator.admin']},features:{methods:['agents.list']}});
 const client=await pending;assert.equal((await client.request('agents.list',{})).method,'agents.list');await client.stopAndWait();
});

test('missing hello is a bounded connection timeout, never evidence of denied authority',async t=>{
 const f=await fixture(t);const {GatewayClient:Base}=await f.args.loadSdk();class Silent extends Base{start(){}}
 t.mock.timers.enable({apis:['setTimeout']});const {connectBoundNativeGateway}=await import('../src/remediation/native-gateway-client.js');
 const pending=connectBoundNativeGateway({...f.args,loadSdk:async()=>({GatewayClient:Silent})});
 const rejected=assert.rejects(pending,error=>error.message==='execution_timeout');
 await new Promise(resolve=>setImmediate(resolve));assert.ok(f.options);t.mock.timers.tick(60000);await rejected;assert.ok(f.stops>0);
});
