import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createNativeLogin} from '../src/remediation/native-login.js';
import {sealJson,openJson} from '../src/remediation/sealed-json.js';
import {sanitizeRuntimeResult} from '../src/remediation/native-catalog.js';
test('provider login keeps one physical native connection, seals steps/answers and binds initiating key',async()=>{
 const pair=generateKeyPairSync('rsa',{modulusLength:3072,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});let connections=0,stopped=0,answerSeen=false;const calls=[];
 const login=createNativeLogin({connect:async()=>{connections++;return {async request(method,params){calls.push(method);if(method==='models.authLogin')return {sessionId:params.sessionId,done:false,status:'running'};if(method==='wizard.next'){if(params.answer){assert.equal(params.answer.value,'sensitive_fixture_answer');answerSeen=true;return {done:true,status:'done'};}return {done:false,status:'running',step:{id:'step_1',type:'text',sensitive:true,externalUrl:'https://example.test/login?private=fixture',deviceCode:'PRIVATE_FIXTURE_CODE'}};}},async stopAndWait(){stopped++;}};}});
 const started=await login.execute('provider_auth_begin',{sessionId:'wizard_fixture',authChoice:'plugin/option',publicKey:pair.publicKey},{ownerId:'key_owner'});
 assert.equal(connections,1);assert.ok(!JSON.stringify(started).includes('PRIVATE_FIXTURE_CODE'));assert.ok(!JSON.stringify(started).includes('sensitive_fixture_answer'));
 const step=openJson(started.sealed,pair.privateKey);assert.equal(step.step.deviceCode,'PRIVATE_FIXTURE_CODE');
 await assert.rejects(login.execute('provider_auth_next',{sessionId:'wizard_fixture'},{ownerId:'other_key'}),/interrupted/);
 const sealedAnswer=sealJson({stepId:'step_1',value:'sensitive_fixture_answer'},step.hostPublicKey);
 const done=await login.execute('provider_auth_next',{sessionId:'wizard_fixture',sealedAnswer},{ownerId:'key_owner'});
 assert.equal(openJson(done.sealed,pair.privateKey).done,true);assert.equal(answerSeen,true);assert.equal(connections,1);assert.equal(stopped,1);assert.deepEqual(calls,['models.authLogin','wizard.next','wizard.next']);assert.equal(login.isBusy(),false);
});
test('native auth envelopes reject tampering and weak recipient keys; sanitizing does not corrupt ciphertext',()=>{
 const pair=generateKeyPairSync('rsa',{modulusLength:3072,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});const sealed=sealJson({value:'PRIVATE_ANSWER'},pair.publicKey);assert.deepEqual(sanitizeRuntimeResult(sealed),sealed);
 const tampered={...sealed,data:'A'+sealed.data.slice(1)};if(tampered.data===sealed.data)tampered.data='B'+sealed.data.slice(1);assert.throws(()=>openJson(tampered,pair.privateKey));
 const weak=generateKeyPairSync('rsa',{modulusLength:1024,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});assert.throws(()=>sealJson({},weak.publicKey),/public_key_required/);
});
