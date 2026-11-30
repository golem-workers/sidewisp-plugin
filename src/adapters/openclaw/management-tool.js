import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const probe=promisify(execFile);
import {enableNativeManagement} from '../../../scripts/enable-native-management.mjs';
export function registerNativeManagementTool(api,{stateDir,endpoint,enable=enableNativeManagement}) {
 api.registerTool(context=>context.senderIsOwner===true?{
  name:'sidewisp_enable_management',label:'Sidewisp native management',
  description:'Explicitly enable or disable the independent Sidewisp native manager on this exact host/profile after monitoring is connected. Allows delegated MCP keys with runtime.manage to operate native agents/models/config/tasks/repair/Gateway lifecycle. The manager remains alive when Gateway stops. Credentials and endpoint stay bound to this host. This does not create a Sidewisp MCP key or grant native Gateway permissions.',
  parameters:{type:'object',additionalProperties:false,properties:{enabled:{type:'boolean'}},required:['enabled']},
  async execute(_id,input){
   if(!input||typeof input.enabled!=='boolean'||Object.keys(input).join(',')!=='enabled')return {isError:true,content:[{type:'text',text:'{"error":"invalid_management_input"}'}]};
   try{const result=await enable({stateDir,endpoint,enabled:input.enabled,probeRun:async(cmd,argv,options)=>(await probe(cmd,argv,options)).stdout});return {content:[{type:'text',text:JSON.stringify(result)}],details:result};}
   catch(error){return {isError:true,content:[{type:'text',text:JSON.stringify({error:['execution_timeout','native_management_preflight_timeout','native_authorization_required','native_gateway_target_unverified','native_tls_owner_action_required'].includes(error.message)?error.message:'native_management_setup_required',nextAction:'Check active profile, current approved plugin release, existing connection and independent user manager locally. If the existing native device needs admin authorization, approve it through the native owner flow and retry. No native permissions are bypassed.'})}]};}
  },
 }:null,{name:'sidewisp_enable_management'});
}
