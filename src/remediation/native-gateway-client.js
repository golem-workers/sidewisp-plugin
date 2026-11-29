import {resolveManagedSdkExport} from '../auth/managed-runtime.js';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {assertNativeProfile} from './native-executor.js';
export async function connectNativeLoginGateway({run,stateDir,configPath,endpoint,credentialProvider,onClose,loadSdk}) {
 const status=JSON.parse(await run(['gateway','status','--require-rpc','--json']));assertNativeProfile(status,{stateDir,configPath});
 if(status.rpc?.ok!==true||!Number.isSafeInteger(status.gateway?.port)||status.gateway.port<1||status.gateway.port>65535)throw Error('native_gateway_target_unverified');
 const binding=JSON.parse(await run(['gateway','call','sidewisp.status','--params','{}','--json']));
 const credential=await credentialProvider.current();
 if(binding.endpoint!==endpoint||binding.installation?.installationId!==credential?.installationId||credential?.status!=='active'||binding.connectionReadiness?.stateId!==createHash('sha256').update(realpathSync(stateDir)).digest('hex')||binding.connectionReadiness?.ready!==true)throw Error('native_gateway_target_unverified');
 const nativeConfig=JSON.parse(await run(['gateway','call','config.get','--params','{}','--json']));
 if(nativeConfig.config?.gateway?.tls?.enabled)throw Error('native_tls_owner_action_required');
 const sdkLoader=loadSdk??(()=>import(pathToFileURL(resolveManagedSdkExport({serviceStatus:status,stateDir,configPath},'gateway-runtime')).href));
 const {GatewayClient}=await sdkLoader();if(typeof GatewayClient!=='function')throw Error('native_gateway_sdk_unavailable');
 let client,timer,readyDone=false;const lifetime=new AbortController();
 const deadline=setTimeout(()=>{lifetime.abort(Error('native_auth_expired'));onClose?.();client?.stop();},900000);deadline.unref?.();
 const lost=()=>{lifetime.abort(Error('native_auth_session_interrupted'));onClose?.();client?.stop();};
 const ready=new Promise((resolve,reject)=>{
  timer=setTimeout(()=>reject(Error('native_authorization_required')),10000);
  client=new GatewayClient({url:'ws://127.0.0.1:'+status.gateway.port,clientName:'cli',clientDisplayName:'Sidewisp native management',clientVersion:'0.2.92',mode:'cli',role:'operator',scopes:['operator.read','operator.admin'],sharedStateMode:'read-only',
   onHelloOk(hello){if(readyDone)return;readyDone=true;const auth=hello.auth;if(auth?.method!=='device-token'||auth.role!=='operator'||!auth.scopes?.includes('operator.admin')){lost();reject(Error('native_authorization_required'));return;}const methods=hello.features?.methods;if(!Array.isArray(methods)||!['models.authLogin','wizard.next','wizard.status','wizard.cancel'].every(method=>methods.includes(method)))reject(Error('native_auth_methods_unavailable'));else resolve();},
   onConnectError(){if(!readyDone)reject(Error('native_authorization_required'));lost();},onClose:lost,
  });
 });
 try{client.start();await ready;return {request:(method,params)=>client.request(method,params,{signal:lifetime.signal}),async stopAndWait(){clearTimeout(deadline);lifetime.abort();await client.stopAndWait({timeoutMs:1000});}};}catch(error){clearTimeout(deadline);await client?.stopAndWait?.({timeoutMs:1000});throw error;}finally{clearTimeout(timer);}
}
