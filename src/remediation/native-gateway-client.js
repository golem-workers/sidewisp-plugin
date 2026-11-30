import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolveManagedSdkExport} from '../auth/managed-runtime.js';
import {assertNativeProfile} from './native-executor.js';
// Native agent creation includes workspace and database preparation. A client
// deadline does not cancel that server-side write; never replay on timeout.
const REQUEST_TIMEOUT_MS=300000;
// Every RPC uses this actual local managed listener and verifies the serving
// process + installation before invoking the requested operation. No CLI URL
// defaults, shared admin-token reads, new identity or re-pair fallback.
export async function connectBoundNativeGateway({run,stateDir,configPath,endpoint,credentialProvider,onClose,loadSdk,loadSnapshot,scopes=['operator.read'],requiredMethods=[],requireReady=false}) {
 const status=JSON.parse(await run(['gateway','status','--no-probe','--json']));assertNativeProfile(status,{stateDir,configPath});
 if(status.service.runtime?.status!=='running'||!Number.isSafeInteger(status.service.runtime?.pid)||!Number.isSafeInteger(status.gateway?.port)||status.gateway.port<1||status.gateway.port>65535)throw Error('native_gateway_target_unverified');
 const context={serviceStatus:status,stateDir,configPath};
 const sdkLoader=loadSdk??(()=>import(pathToFileURL(resolveManagedSdkExport(context,'gateway-runtime')).href));
 const snapshotLoader=loadSnapshot??(async()=>{const sdk=await import(pathToFileURL(resolveManagedSdkExport(context,'config-mutation')).href);return (await sdk.readConfigFileSnapshotForWrite()).snapshot;});
 const snapshot=await snapshotLoader();if(!snapshot?.valid)throw Error('native_gateway_target_unverified');
 if((snapshot.config??snapshot.sourceConfig)?.gateway?.tls?.enabled)throw Error('native_tls_owner_action_required');
 const {GatewayClient}=await sdkLoader();if(typeof GatewayClient!=='function')throw Error('native_gateway_sdk_unavailable');
 let client,timer,readyDone=false;const lifetime=new AbortController();
 const deadline=setTimeout(()=>{lifetime.abort(Error('native_auth_expired'));onClose?.();client?.stop();},900000);deadline.unref?.();
 const lost=()=>{if(lifetime.signal.aborted)return;lifetime.abort(Error('native_auth_session_interrupted'));onClose?.();client?.stop();};
 const ready=new Promise((resolve,reject)=>{
  timer=setTimeout(()=>reject(Error('native_authorization_required')),10000);
  client=new GatewayClient({url:'ws://127.0.0.1:'+status.gateway.port,clientName:'cli',clientDisplayName:'Sidewisp native management',clientVersion:'0.2.95',requestTimeoutMs:REQUEST_TIMEOUT_MS,mode:'cli',role:'operator',scopes,sharedStateMode:'read-only',
   onHelloOk(hello){if(readyDone)return;readyDone=true;const auth=hello.auth;if(auth?.method!=='device-token'||auth.role!=='operator'||!scopes.every(scope=>auth.scopes?.includes(scope)||auth.scopes?.includes('operator.admin'))){lost();reject(Error('native_authorization_required'));return;}const methods=hello.features?.methods;if(!Array.isArray(methods)||!requiredMethods.every(method=>methods.includes(method)))reject(Error('native_auth_methods_unavailable'));else resolve();},
   onConnectError(){if(!readyDone)reject(Error('native_authorization_required'));lost();},onClose:lost,
  });
 });
 const request=async(method,params)=>{try{return await client.request(method,params,{signal:lifetime.signal,timeoutMs:REQUEST_TIMEOUT_MS});}catch(error){if(error.code==='CLIENT_TIMEOUT')throw Error('execution_interrupted');throw error;}};
 try{
  client.start();await ready;
  const binding=await request('sidewisp.status',{}),credential=await credentialProvider.current();
  if(binding.endpoint!==endpoint||binding.installation?.installationId!==credential?.installationId||credential?.status!=='active'||binding.connectionReadiness?.stateId!==createHash('sha256').update(realpathSync(stateDir)).digest('hex')||(requireReady&&binding.connectionReadiness?.ready!==true)||binding.serving?.pid!==status.service.runtime.pid||binding.serving?.port!==status.gateway.port)throw Error('native_gateway_target_unverified');
  return {request,async stopAndWait(){clearTimeout(deadline);lifetime.abort();await client.stopAndWait({timeoutMs:1000});}};
 }catch(error){clearTimeout(deadline);await client?.stopAndWait?.({timeoutMs:1000});throw error;}finally{clearTimeout(timer);}
}
export function connectNativeLoginGateway(options) {return connectBoundNativeGateway({...options,scopes:['operator.read','operator.admin'],requiredMethods:['models.authLogin','wizard.next','wizard.status','wizard.cancel']});}
