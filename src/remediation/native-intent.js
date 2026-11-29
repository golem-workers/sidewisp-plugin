import {constants,mkdirSync,lstatSync,openSync,readFileSync,fstatSync,writeFileSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const location=stateDir=>path.join(stateDir,'sidewisp','native-desired-state.json');
function valid(value,{endpoint,installationId}){return value&&['running','stopped'].includes(value.state)&&value.endpoint===endpoint&&value.installationId===installationId&&Number.isSafeInteger(value.updatedAtMs)&&value.updatedAtMs>=0;}
export function readNativeIntent({stateDir,endpoint,installationId,allowMissing=false}) {
 let fd;try{fd=openSync(location(stateDir),constants.O_RDONLY|constants.O_NOFOLLOW);const info=fstatSync(fd);if(!info.isFile()||info.mode&0o077||info.size>16000)throw Error();const value=JSON.parse(readFileSync(fd,'utf8'));if(!valid(value,{endpoint,installationId}))throw Error();return value;}
 catch(error){if(error.code==='ENOENT'&&allowMissing)return null;throw Error('native_intent_unavailable');}finally{if(fd!==undefined)closeSync(fd);}
}
export function writeNativeIntent({stateDir,endpoint,installationId,state,nowMs=Date.now()}) {
 const value={state,endpoint,installationId,updatedAtMs:nowMs};if(!valid(value,{endpoint,installationId})||typeof installationId!=='string'||!installationId||new URL(endpoint).origin!==endpoint)throw Error('invalid_native_intent');
 const directory=path.dirname(location(stateDir));mkdirSync(directory,{recursive:true,mode:0o700});const info=lstatSync(directory);if(!info.isDirectory()||info.isSymbolicLink()||info.mode&0o077)throw Error('unsafe_native_intent_directory');
 const temporary=location(stateDir)+'.'+randomUUID()+'.tmp',fd=openSync(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try{writeFileSync(fd,JSON.stringify(value)+'\n');fsyncSync(fd);}finally{closeSync(fd);}renameSync(temporary,location(stateDir));const parent=openSync(directory,constants.O_RDONLY);try{fsyncSync(parent);}finally{closeSync(parent);}return value;
}

export function assertNativeMaintenanceAllowed(options) {
 let fd,management;try {
  fd=openSync(path.join(options.stateDir,'sidewisp','native-management.json'),constants.O_RDONLY|constants.O_NOFOLLOW);const info=fstatSync(fd);
  if(!info.isFile()||info.mode&0o077||info.size>16000)throw Error('native_intent_unavailable');management=JSON.parse(readFileSync(fd,'utf8'));
  if(management?.schema!=='sidewisp.native-management.v1'||typeof management.enabled!=='boolean'||management.stateDir!==options.stateDir||management.endpoint!==options.endpoint||management.installationId!==options.installationId)throw Error('native_intent_unavailable');
 }catch(error){if(error.code!=='ENOENT')throw Error('native_intent_unavailable');}finally{if(fd!==undefined)closeSync(fd);}
 const intent=readNativeIntent({...options,allowMissing:management?.enabled!==true});
 if(intent?.state==='stopped')throw Error('NATIVE_GATEWAY_INTENTIONALLY_STOPPED');return intent;
}
