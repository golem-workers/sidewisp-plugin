#!/usr/bin/env node
// Run on the initiating AI's private machine, not in a repository/report.
import {mkdirSync,writeFileSync,readFileSync,lstatSync} from 'node:fs';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import path from 'node:path';
import {sealJson,openJson} from '../src/remediation/sealed-json.js';
const [action,directory,inputFile,answerFile]=process.argv.slice(2);
if(!path.isAbsolute(directory??''))throw Error('absolute_private_directory_required');
if(action==='init'){
 mkdirSync(directory,{mode:0o700});const pair=generateKeyPairSync('rsa',{modulusLength:3072,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
 writeFileSync(path.join(directory,'private.pem'),pair.privateKey,{mode:0o600,flag:'wx'});writeFileSync(path.join(directory,'public.pem'),pair.publicKey,{mode:0o600,flag:'wx'});
 console.log(JSON.stringify({sessionId:randomUUID(),publicKey:pair.publicKey}));
}else{
 const info=lstatSync(directory);if(!info.isDirectory()||info.isSymbolicLink()||info.mode&0o077)throw Error('private_directory_required');
 const input=JSON.parse(readFileSync(inputFile,'utf8'));
 if(action==='open')console.log(JSON.stringify(openJson(input.sealed??input.result?.sealed??input.structuredContent?.result?.sealed,readFileSync(path.join(directory,'private.pem'),'utf8'))));
 else if(action==='seal')console.log(JSON.stringify(sealJson(JSON.parse(readFileSync(answerFile,'utf8')),input.hostPublicKey)));
 else throw Error('action_init_open_or_seal_required');
}
