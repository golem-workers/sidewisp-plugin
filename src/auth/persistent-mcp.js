import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const tokenPattern=/^sw_mcp_[A-Za-z0-9_-]{43}$/;
const run=(command,args,options={})=>{try{return execFileSync(command,args,{encoding:'utf8',maxBuffer:1024*1024,timeout:30000,stdio:['pipe','pipe','pipe'],...options});}catch{throw Error('mcp_native_command_failed');}};
async function verifyConnection({endpoint,secret,workspaceId}) {
 const {Client,StreamableHTTPClientTransport}=await import('@modelcontextprotocol/client');
 const client=new Client({name:'sidewisp-persistent-enrollment',version:'1'});
 try {
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp',endpoint),{requestInit:{headers:{Authorization:'Bearer '+secret}}}));
  const reply=await client.callTool({name:'get_workspace',arguments:{}});
  const value=reply.structuredContent??JSON.parse(reply.content.find(item=>item.type==='text').text);
  if(reply.isError||value.id!==workspaceId)throw Error('mcp_workspace_verification_failed');
 }finally{await client.close();}
}
async function atomic(file,value,mode=0o600) {
 const temporary=file+'.'+randomUUID()+'.tmp';
 const handle=await fs.open(temporary,'wx',mode);
 try{await handle.writeFile(value);await handle.sync();}finally{await handle.close();}
 await fs.rename(temporary,file);
 const dir=await fs.open(path.dirname(file),'r');try{await dir.sync();}finally{await dir.close();}
}
async function privateDirectory(directory) {
 await fs.mkdir(directory,{recursive:true,mode:0o700});
 const stat=await fs.lstat(directory);
 if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid())throw Error('mcp_private_directory_required');
 await fs.chmod(directory,0o700);
}

// One normal Codex HTTP client; the short-lived helper supplies headers from
// native host-bound encrypted credentials after every process start/reboot.
export async function installPersistentMcp({endpoint,stateDir,issued,codexHome=process.env.CODEX_HOME??path.join(os.homedir(),'.codex'),execute=run,verify=verifyConnection}) {
 const origin=new URL(endpoint);
 if(origin.protocol!=='https:'||origin.origin!==endpoint||origin.username||origin.password||!path.isAbsolute(stateDir)||!path.isAbsolute(codexHome))throw Error('invalid_mcp_endpoint_or_state');
 if(!tokenPattern.test(issued?.secret??'')||!issued.key?.id?.startsWith('mcp_key_')||!Number.isFinite(Date.parse(issued.key.expiresAt))||Date.parse(issued.key.expiresAt)<=Date.now()||typeof issued.workspaceId!=='string'||!issued.workspaceId)throw Error('invalid_mcp_credential');
 if(process.platform!=='linux'||process.getuid?.()!==0)throw Error('persistent_mcp_requires_linux_root_credential_store');
 const hash=createHash('sha256').update(endpoint).digest('hex').slice(0,16);
 const directory=path.join(stateDir,'sidewisp','mcp',hash),credentialName='sidewisp-mcp-'+hash;
 const name=origin.origin==='https://api.sidewisp.com'?'sidewisp-production':'sidewisp-'+hash;
 const encrypted=path.join(directory,'credential'),helper=path.join(directory,'headers.mjs');
 await privateDirectory(directory);await privateDirectory(codexHome);
 const config=path.join(codexHome,'config.toml'),metadata=path.join(directory,'connection.json');
 const previousFiles=[];
 for(const file of [encrypted,helper,config,metadata]) {
  try{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid())throw Error('mcp_owned_regular_file_required');previousFiles.push({file,bytes:await fs.readFile(file),mode:stat.mode&0o777});}
  catch(error){if(error.code!=='ENOENT')throw error;previousFiles.push({file,bytes:null});}
 }
 try {
 const systemd='/usr/bin/systemd-creds';
 // setup is idempotent. Never use null encryption or plaintext fallback.
 execute(systemd,['setup']);
 const ciphertext=execute(systemd,['encrypt','--with-key=host','--name='+credentialName,'-','-'],{input:issued.secret,encoding:null});
 const readback=execute(systemd,['decrypt','--name='+credentialName,'-','-'],{input:ciphertext}).trim();
 if(readback!==issued.secret)throw Error('mcp_credential_roundtrip_failed');
 await atomic(encrypted,ciphertext);
 const script=`#!${process.execPath}\nimport {execFileSync} from 'node:child_process';\nimport {lstatSync} from 'node:fs';\ntry{const stat=lstatSync(${JSON.stringify(encrypted)});if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==0||(stat.mode&0o777)!==0o600)throw Error();const token=execFileSync(${JSON.stringify(systemd)},['decrypt',${JSON.stringify('--name='+credentialName)},${JSON.stringify(encrypted)},'-'],{encoding:'utf8',timeout:15000,maxBuffer:4096,stdio:['ignore','pipe','pipe']}).trim();if(!/^sw_mcp_[A-Za-z0-9_-]{43}$/.test(token))throw Error();process.stdout.write(JSON.stringify({Authorization:'Bearer '+token}));}catch{process.stderr.write('sidewisp_mcp_credential_unavailable\\n');process.exitCode=1;}\n`;
 await atomic(helper,script,0o700);
 let previous='';try{previous=await fs.readFile(config,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
 // The CLI owns TOML creation/merging. Then replace only its exact newly
 // generated server section; unknown subsection forms fail closed.
 execute('codex',['mcp','add',name,'--url',new URL('/mcp',origin).href],{env:{...process.env,CODEX_HOME:codexHome}});
 const text=await fs.readFile(config,'utf8'),header='[mcp_servers.'+name+']';
 const start=text.indexOf(header);
 if(start<0||text.indexOf(header,start+header.length)>=0)throw Error('codex_mcp_section_unavailable');
 const tail=text.slice(start+header.length),next=tail.search(/^\s*\[/m);
 const end=next<0?text.length:start+header.length+next;
 if(next>=0&&/^\s*\[mcp_servers\./.test(tail.slice(next))&&tail.slice(next).startsWith('[mcp_servers.'+name+'.'))throw Error('codex_mcp_subsection_conflict');
 const section=header+'\nurl = '+JSON.stringify(new URL('/mcp',origin).href)+'\nhttp_headers_helper = '+JSON.stringify(helper)+'\n\n';
 if(previous)await atomic(path.join(directory,'previous-config.encrypted'),execute(systemd,['encrypt','--with-key=host','--name='+credentialName+'-config','-','-'],{input:previous,encoding:null}));
 await atomic(config,text.slice(0,start)+section+text.slice(end));
 const registered=JSON.parse(execute('codex',['mcp','get',name,'--json'],{env:{...process.env,CODEX_HOME:codexHome}}));
 if(registered.transport?.url!==new URL('/mcp',origin).href||!registered.transport?.http_headers_helper||registered.transport?.bearer_token_env_var)throw Error('codex_persistent_mcp_unsupported');
 if(!(await fs.readFile(config,'utf8')).includes(section))throw Error('codex_persistent_mcp_unsupported');
 if(typeof verify!=='function')throw Error('mcp_connection_verification_required');
 await verify({endpoint,secret:issued.secret,workspaceId:issued.workspaceId});
 await atomic(metadata,JSON.stringify({schema:'sidewisp.persistent-mcp.v1',endpoint,client:'codex',serverName:name,keyId:issued.key.id,expiresAt:issued.key.expiresAt,scopes:issued.key.scopes,helper,encryptedCredential:encrypted})+'\n');
 return {client:'codex',keyId:issued.key.id,persistent:true};
 }catch(error){
  try{for(const previous of previousFiles){if(previous.bytes===null)await fs.rm(previous.file,{force:true});else await atomic(previous.file,previous.bytes,previous.mode);}}
  catch{throw Error('mcp_configuration_restore_failed');}
  const safe=new Set(['mcp_native_command_failed','mcp_credential_roundtrip_failed','codex_mcp_section_unavailable','codex_mcp_subsection_conflict','codex_persistent_mcp_unsupported','mcp_connection_verification_required','mcp_workspace_verification_failed']);
  throw Error(safe.has(error.message)?error.message:'persistent_mcp_configuration_failed');
 }
}
