import {mkdir,open,lstat,rename} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
export function createNativeBackupStore({stateDir,endpoint,credentialProvider}) {
 const directory=path.join(stateDir,'sidewisp','remediation'),origin=new URL(endpoint).origin;
 const file=id=>{if(!/^rtop_[A-Za-z0-9_-]{1,100}$/.test(id??''))throw Error('invalid_native_backup_id');return path.join(directory,'native-backup-'+id+'.json');};
 async function binding(){const credential=await credentialProvider.current();if(credential?.status!=='active')throw Error('host_disabled');return {origin,installationId:credential.installationId};}
 return {
  async save(id,value){await mkdir(directory,{recursive:true,mode:0o700});const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink()||info.mode&0o077)throw Error('unsafe_native_backup');const document={...value,...await binding()},text=JSON.stringify(document);if(Buffer.byteLength(text)>64000)throw Error('native_backup_too_large');const target=file(id),temp=target+'.'+randomUUID()+'.tmp';const handle=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await handle.writeFile(text);await handle.sync();}finally{await handle.close();}await rename(temp,target);const parent=await open(directory,constants.O_RDONLY);try{await parent.sync();}finally{await parent.close();}},
  async load(id){const h=await open(file(id),constants.O_RDONLY|constants.O_NOFOLLOW);let value;try{const info=await h.stat();if(!info.isFile()||info.mode&0o077||info.size>64000)throw Error('unsafe_native_backup');value=JSON.parse(await h.readFile('utf8'));}finally{await h.close();}const current=await binding();if(value.origin!==current.origin||value.installationId!==current.installationId)throw Error('native_backup_binding_mismatch');return value;},
 };
}
