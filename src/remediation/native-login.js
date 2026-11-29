import {generateKeyPairSync} from 'node:crypto';
import {sealJson,openJson,validateRecipient} from './sealed-json.js';
// Wizard ownership is one physical WS. Neither raw steps nor sensitive answers
// are written to the durable operation journal/cloud database.
export function createNativeLogin({connect,now=Date.now,activity=async()=>{}}) {
 const sessions=new Map();
 async function close(entry){if(entry.closing)return;entry.closing=true;entry.live=false;try{await entry.client?.stopAndWait?.({timeoutMs:1000});}finally{await activity(null);sessions.delete(entry.sessionId);}}
 return {
  isBusy:()=>[...sessions.values()].some(entry=>entry.live&&entry.expiresAtMs>=now()),
  async execute(operation,params,{ownerId}={}) {
   for(const entry of sessions.values())if(entry.expiresAtMs<now())await close(entry);
   if(typeof ownerId!=='string')throw Error('native_auth_owner_required');
   const sessionId=params.sessionId;let entry=sessions.get(sessionId);
   if(operation==='provider_auth_begin') {
    if(entry)throw Error('native_auth_session_exists');
    if(sessions.size)throw Error('native_auth_session_in_progress');
    if(sessions.size>=4)throw Error('native_auth_session_limit');
    validateRecipient(params.publicKey);
    const pair=generateKeyPairSync('rsa',{modulusLength:3072,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
    entry={sessionId,ownerId,publicKey:params.publicKey,hostPublicKey:pair.publicKey,hostPrivateKey:pair.privateKey,expiresAtMs:now()+900000,live:true};sessions.set(sessionId,entry);
    try{
     await activity({expiresAtMs:entry.expiresAtMs});
     entry.client=await connect(()=>{entry.live=false;void close(entry);});
     await entry.client.request('models.authLogin',{sessionId,authChoice:params.authChoice,...(params.agentId?{agentId:params.agentId}:{}),...(params.selectModel?{selectModel:true}:{})});
    }catch(error){await close(entry);throw error;}
   }
   if(!entry||entry.ownerId!==ownerId||!entry.live||entry.expiresAtMs<now())throw Error('native_auth_session_interrupted');
   if(operation==='provider_auth_cancel') {
    const status=await entry.client.request('wizard.cancel',{sessionId,closeInput:true});const sealed=sealJson({status},entry.publicKey);await close(entry);return {sessionId,sealed};
   }
   if(operation==='provider_auth_status')return {sessionId,sealed:sealJson(await entry.client.request('wizard.status',{sessionId}),entry.publicKey)};
   let answer;
   if(params.sealedAnswer){answer=openJson(params.sealedAnswer,entry.hostPrivateKey);if(!answer||Object.keys(answer).some(k=>!['stepId','value'].includes(k))||typeof answer.stepId!=='string'||answer.stepId!==entry.stepId)throw Error('native_auth_wrong_step');}
   const output=await entry.client.request('wizard.next',{sessionId,...(answer?{answer}:{})});entry.stepId=output.step?.id;
   const sealed=sealJson({...output,hostPublicKey:entry.hostPublicKey},entry.publicKey);
   if(output.done===true||['done','cancelled','error'].includes(output.status))await close(entry);
   return {sessionId,sealed,expiresAtMs:entry.expiresAtMs};
  },
  async stop(){for(const entry of sessions.values())await close(entry);},
 };
}
