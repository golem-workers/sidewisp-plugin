import {normalizeSkillRegistry} from './native-registry.js';
import {readNativePluginRegistry,nativePluginOwner,pinnedNpmPluginMatches} from './native-plugins.js';
import {createHash} from 'node:crypto';
import {inverseConfigPatch,configArrayReplacePaths,fieldAt,createdConfigGuardsMatch} from './native-config-plan.js';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { RUNTIME_OPERATIONS, validateRuntimeOperation, sanitizeRuntimeResult } from './native-catalog.js';
import { coldActivateOpenClaw, startStoppedOpenClaw } from '../../scripts/cold-activate-openclaw.mjs';
const compactPlugin=plugin=>Object.fromEntries(['id','name','version','enabled','status','origin'].filter(key=>plugin?.[key]!==undefined).map(key=>[key,typeof plugin[key]==='string'?plugin[key].slice(0,256):plugin[key]]));
const compactPlugins=(inventory,{limit=50,offset=0}={})=>{const rows=inventory.plugins??inventory.items;if(!Array.isArray(rows))throw Error('native_verification_failed');return {plugins:rows.slice(offset,offset+limit).map(compactPlugin),total:rows.length,offset,nextOffset:offset+limit<rows.length?offset+limit:null};};
const compactInventory=(value,field,keys,limit)=>{const rows=Array.isArray(value)?value:value?.[field];if(!Array.isArray(rows))return {available:false};return {[field]:rows.slice(0,limit).map(row=>Object.fromEntries(keys.filter(key=>row[key]!==undefined).map(key=>[key,typeof row[key]==='string'?row[key].slice(0,256):typeof row[key]==='object'?null:row[key]]))),total:rows.length,truncated:rows.length>limit};};
const roots=['agents','models','session','messages','cron','skills','channels','plugins'];
const json=value=>typeof value==='string'?JSON.parse(value):value;
const matches=(current,patch)=>Object.entries(patch).every(([key,value])=>value===null ? current?.[key]===undefined || current?.[key]===null : value && typeof value==='object' && !Array.isArray(value) ? Object.keys(value).length?matches(current?.[key],value):Boolean(current?.[key]&&typeof current[key]==='object'&&!Array.isArray(current[key])&&!Object.keys(current[key]).length) : isDeepStrictEqual(current?.[key],value));
export function assertNativeProfile(status,{stateDir,configPath}) {
  const same=(a,b)=>{try{return path.isAbsolute(a??'')&&path.isAbsolute(b??'')&&realpathSync(a)===realpathSync(b);}catch{return false;}};
  const service=status?.service,env=service?.command?.environment;
  if(service?.loaded!==true||service.targetRole==='diagnostic-only'||status.config?.mismatch===true||!same(status.config?.daemon?.path,configPath)||!same(env?.OPENCLAW_STATE_DIR??path.dirname(status.config?.daemon?.path??''),stateDir)||(env?.OPENCLAW_CONFIG_PATH&&!same(env.OPENCLAW_CONFIG_PATH,configPath)))throw Error('managed_active_profile_required');
  return service;
}
export function createNativeExecutor({run:runNative,callGateway,stateDir,configPath,saveDesiredState=async()=>{},readDesiredState=async()=>null,backupStore,nativeLogin,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
  const rpc=async(method,params={})=>json(await callGateway(method,params));
  const status=async()=>json(await runNative(['gateway','status','--no-probe','--json']));
  return async function execute(request,{operationId,ownerId}={}) {
    const {operation,params}=validateRuntimeOperation(request.operation,request.params),spec=RUNTIME_OPERATIONS[operation];
    if(nativeLogin?.isBusy()&&spec.transport!=='provider-auth')throw Error('native_auth_session_in_progress');
    if(spec.transport==='provider-auth'){if(!nativeLogin)throw Error('native_gateway_sdk_unavailable');return nativeLogin.execute(operation,params,{ownerId});}
    // Verify the exact managed profile before every native operation, including
    // reads. A detached manager never guesses another/default Gateway target.
    const beforeStatus=await status();const service=assertNativeProfile(beforeStatus,{stateDir,configPath});
    let boundPort=beforeStatus.gateway?.port;const run=argv=>runNative(argv,{gatewayPort:boundPort});
    if(operation==='provider_auth_options') {
      const status=await rpc('models.authStatus',params);
      return {providers:(status.providerCapabilities??[]).map(provider=>({provider:provider.provider??provider.id,loginOptions:(provider.loginOptions??[]).map(option=>({id:option.id,label:option.label,kind:option.kind,...(option.requiresSetup!==undefined?{requiresSetup:option.requiresSetup}:{})}))})),available:!status.unavailable&&status.status!=='unavailable'};
    }
    if(operation==='agent_file_get') {
      const native=await rpc('agents.files.get',params);const content=native.file?.content;
      if(typeof content==='string'&&Buffer.byteLength(content)>16000)return {...native,file:{...native.file,content:undefined,contentOmitted:true,maxEditableBytes:16000}};
      const safe=sanitizeRuntimeResult(native);return {...safe,contentRedacted:typeof content==='string'&&safe.file?.content!==content};
    }
    if(operation==='agent_file_set'||operation==='agent_file_rollback') {
      if(!backupStore)throw Error('native_backup_missing');let backup,backupId,write;
      if(operation==='agent_file_set') {
        const before=await rpc('agents.files.get',{agentId:params.agentId,name:params.name});
        if(typeof before.file?.content==='string'&&Buffer.byteLength(before.file.content)>16000)throw Error('runtime_config_owner_action_required');
        if(before.workspace!==params.expectedWorkspace)throw Error('configuration_conflict');
        if(before.file?.missing?params.expectedMissing!==true:before.file?.hash!==params.expectedHash)throw Error('configuration_conflict');
        backup={schema:'sidewisp.native-agent-file-backup.v1',agentId:params.agentId,name:params.name,workspace:before.workspace,before:before.file};backupId=operationId;
        await backupStore.save(backupId,backup);write=params;
      }else{
        backupId=params.operationId;backup=await backupStore.load(backupId);
        if(backup.schema!=='sidewisp.native-agent-file-backup.v1'||backup.before?.missing||typeof backup.before?.content!=='string'||!backup.afterHash)throw Error('native_backup_missing');
        if(Buffer.byteLength(backup.before.content)>16000)throw Error('runtime_config_owner_action_required');
        const current=await rpc('agents.files.get',{agentId:backup.agentId,name:backup.name});
        if(current.workspace!==backup.workspace||current.file?.hash!==backup.afterHash)throw Error('rollback_conflict');
        write={agentId:backup.agentId,name:backup.name,content:backup.before.content,expectedWorkspace:backup.workspace,expectedHash:current.file.hash};
      }
      const native=await rpc('agents.files.set',write);if(native.ok===false||native.error)throw Error('native_operation_rejected');
      const after=await rpc('agents.files.get',{agentId:write.agentId,name:write.name});const expected=createHash('sha256').update(write.content).digest('hex');
      if(operation==='agent_file_set'){backup.afterHash=native.file?.hash??after.file?.hash;await backupStore.save(backupId,backup);}
      const verified=after.workspace===write.expectedWorkspace&&after.file?.hash===expected&&after.file?.content===write.content;
      return {agentId:write.agentId,name:write.name,hash:after.file?.hash,verified,backupId,rollbackAvailable:!backup.before?.missing,status:verified?(operation==='agent_file_rollback'?'rolled_back':'applied'):'native_command_completed_pending_readback'};
    }
    if(operation==='skill_install') {
      const {confirmInstall,expectedRegistry='https://clawhub.ai',...requested}=params;
      const serving=await rpc('sidewisp.status'),registry=normalizeSkillRegistry(expectedRegistry);
      if(!registry||registry!==normalizeSkillRegistry(serving.nativeManagement?.skillRegistry))throw Error('runtime_config_owner_action_required');
      const before=await rpc('skills.status',{agentId:params.agentId,refresh:true});
      if(!path.isAbsolute(before.workspaceDir??''))throw Error('native_verification_failed');
      const native=await rpc('skills.install',{...requested,force:false});
      if(native.ok!==true||native.error)throw Error('native_operation_rejected');
      const after=await rpc('skills.status',{agentId:params.agentId,refresh:true});
      const [owner,slug]=params.slug.replace(/^@/,'').split('/');
      const installed=(after.skills??[]).find(skill=>{
        const provenance=skill.clawhub;
        if(provenance?.status!=='linked'||provenance.valid!==true||normalizeSkillRegistry(provenance.registry)!==registry||provenance.slug!==slug||provenance.installedVersion!==params.version||provenance.ownerHandle?.toLowerCase()!==owner.toLowerCase())return false;
        try{const workspace=realpathSync(before.workspaceDir),root=realpathSync(skill.baseDir),file=realpathSync(skill.filePath);return realpathSync(after.workspaceDir)===workspace&&root.startsWith(workspace+path.sep)&&file===path.join(root,'SKILL.md')&&(!native.targetDir||realpathSync(native.targetDir)===root);}catch{return false;}
      });
      return {slug:params.slug,version:params.version,registry,agentId:params.agentId,verified:Boolean(installed),status:installed?'installed':'native_command_completed_pending_readback',native:sanitizeRuntimeResult(native)};
    }
    if(operation==='skill_toggle') {
      const native=await rpc('skills.update',params);if(native.ok===false||native.error)throw Error('native_operation_rejected');
      const current=await rpc('config.get');const verified=current.config?.skills?.entries?.[params.skillKey]?.enabled===params.enabled&&Boolean(current.configRevisionHash&&current.configRevisionHash===current.appliedConfigHash);
      return {skillKey:params.skillKey,enabled:params.enabled,verified,status:verified?'applied':'native_command_completed_pending_readback'};
    }
    if(spec.transport==='inventory')return {platform:process.platform,declaredOperations:Object.keys(RUNTIME_OPERATIONS),nativeVersion:String(await run(['--version'])).trim(),capabilityNote:'Declared operations are checked by this exact native host at execution; missing methods or authority are never bypassed.',gateway:sanitizeRuntimeResult(beforeStatus),agents:compactInventory(await rpc('agents.list'),'agents',['id','name','workspace','model'],50),models:compactInventory(await rpc('models.list',{preparedOnly:true}),'models',['id','ref','name','provider','contextWindow','maxTokens','reasoning'],50),plugins:compactPlugins(json(await run(['plugins','list','--json'])),{limit:25}),skillRegistry:(await rpc('sidewisp.status')).nativeManagement?.skillRegistry??null,secretInput:'host environment SecretRefs; native provider login when required'};
    if(spec.transport==='config-read') {
      const current=await rpc('config.get');
      return {baseHash:current.hash,configRevisionHash:current.configRevisionHash,appliedConfigHash:current.appliedConfigHash,settings:Object.fromEntries(roots.filter(key=>current.config?.[key]!==undefined).map(key=>[key,current.config[key]])),secretsRedacted:true};
    }
    if(spec.transport==='lifecycle') {
      if(operation==='gateway_start') {
        // A deliberate stop is durable across manager maintenance and reboot.
        await saveDesiredState('running');
        const started=await startStoppedOpenClaw({run:argv=>run(argv),stateDir,configPath,prepare:async()=>{}});
        if(!started && service.runtime?.status!=='running')throw Error('gateway_start_unverified');
        const after=await status();assertNativeProfile(after,{stateDir,configPath});
        if(after.service.runtime?.status!=='running')throw Error('gateway_start_unverified');
        await rpc('agents.list');await saveDesiredState('running');return {status:'running',verified:true};
      }
      if(operation==='gateway_restart') {
        const serving=await rpc('sidewisp.status');boundPort=serving.serving?.port??boundPort;
        await coldActivateOpenClaw({run:argv=>run(argv),stateDir,configPath,sleep});
        await rpc('agents.list');const after=await status();assertNativeProfile(after,{stateDir,configPath});
        if(after.service.runtime?.status!=='running')throw Error('gateway_restart_unverified');
        return {status:'running',verified:true};
      }
      if(service.runtime?.status==='stopped'){await saveDesiredState('stopped');return {status:'stopped',verified:true,managerIndependent:true};}
      if(service.runtime?.status!=='running')throw Error('gateway_not_running');
      const serving=await rpc('sidewisp.status');boundPort=serving.serving?.port??boundPort;
      // Require native suspension/idle fencing before acknowledging non-TTY stop.
      const fence=json(await run(['gateway','suspend','--request-id','sidewisp-native-stop','--json']));
      if(fence.status!=='ready'||typeof fence.suspensionId!=='string')throw Error('host_activation_busy');
      await saveDesiredState('stopped');
      // Native --force acknowledges this explicit noninteractive stop only.
      // Native service preflight and the ready suspension above still apply.
      try {await run(['gateway','stop','--force','--json']);}
      catch(error){try{await run(['gateway','resume',fence.suspensionId,'--json']);}catch{}throw error;}
      const after=await status();assertNativeProfile(after,{stateDir,configPath});
      if(after.service.runtime?.status!=='stopped')throw Error('gateway_stop_unverified');
      return {status:'stopped',verified:true,managerIndependent:true};
    }
    if(operation==='config_patch'||operation==='config_rollback') {
      if(!backupStore)throw Error('native_backup_missing');
      const before=await rpc('config.get'),beforeSource=before.sourceConfig??before.config;let patch,backup,backupId;
      if(operation==='config_patch') {
        if(before.hash!==params.baseHash)throw Error('configuration_conflict');
        patch=params.patch;backupId=operationId;
        if(patch.agents?.entries)for(const id of Object.keys(patch.agents.entries)) {
          if(!beforeSource.agents?.entries?.[id]||Array.isArray(beforeSource.agents?.list))throw Error('runtime_config_owner_action_required');
        }
        if(patch.plugins?.entries) {
          const inventory=json(await run(['plugins','list','--json']));
          for(const id of Object.keys(patch.plugins.entries))if(!(inventory.plugins??[]).some(plugin=>plugin.id===id))throw Error('runtime_config_owner_action_required');
        }
        const createdPaths=[];const restore=inverseConfigPatch(beforeSource,patch,[],createdPaths);
        if(JSON.stringify(restore).includes('__OPENCLAW_REDACTED__'))throw Error('runtime_config_owner_action_required');
        backup={schema:'sidewisp.native-config-backup.v1',before:restore,after:patch,createdPaths,createdAtMs:Date.now()};
        await backupStore.save(backupId,backup);
      }else{
        backupId=params.operationId;backup=await backupStore.load(backupId);
        if(backup.schema!=='sidewisp.native-config-backup.v1'||!backup.before||!backup.after)throw Error('native_backup_missing');
        validateRuntimeOperation('config_patch',{patch:backup.after,baseHash:before.hash});
        if(backup.rolledBack && matches(beforeSource,backup.before)){const verified=Boolean(before.configRevisionHash&&before.appliedConfigHash&&before.configRevisionHash===before.appliedConfigHash);return {status:verified?'rolled_back':'rollback_saved_pending_active_verification',verified,backupId};}
        if(!matches(beforeSource,backup.after))throw Error('rollback_conflict');
        if(backup.createdPaths?.length&&(!backup.createdGuards||!createdConfigGuardsMatch(beforeSource,backup.createdGuards)))throw Error('rollback_conflict');
        patch=backup.before;
      }
      const native=await rpc('config.patch',{raw:JSON.stringify(patch),replacePaths:configArrayReplacePaths(patch,beforeSource),baseHash:before.hash,response:'summary',note:'Sidewisp native configuration '+(operation==='config_rollback'?'rollback':'change')});
      // A native write/restart ticket is acceptance, not proof of active config.
      for(let n=0;n<24;n++) {
        try {const after=await rpc('config.get');
        if(operation==='config_patch'&&backup.createdPaths.length&&!backup.createdGuards&&native.hash&&native.hash===after.hash){backup.createdGuards=backup.createdPaths.map(keys=>({keys,value:structuredClone(fieldAt(after.sourceConfig??after.config,keys))}));await backupStore.save(backupId,backup);}
        if(matches(after.sourceConfig??after.config,patch)&&after.appliedConfigHash&&after.configRevisionHash===after.appliedConfigHash){
          if(operation==='config_rollback')await backupStore.save(backupId,{...backup,rolledBack:true});
          return {status:operation==='config_rollback'?'rolled_back':'applied',verified:true,baseHash:after.hash,backupId,rollbackAvailable:!backup.createdPaths?.length||Boolean(backup.createdGuards),native:sanitizeRuntimeResult(native)};
        }}catch{}
        await sleep(1000);
      }
      return {status:'accepted_pending_active_verification',verified:false,backupId,rollbackAvailable:!backup.createdPaths?.length||Boolean(backup.createdGuards),native:sanitizeRuntimeResult(native)};
    }
    if(spec.transport==='models-status')return {native:sanitizeRuntimeResult(json(await run(['models',...(params.agentId?['--agent',params.agentId]:[]),'status','--json'])))};
    if(spec.transport==='doctor-repair') {
      if(await readDesiredState()!=='running')throw Error('gateway_intentionally_stopped');
      // --json is advisory lint and conflicts with general --fix. Keep repair
      // output private; use a separate native JSON lint as fresh evidence.
      await run(['doctor','--fix','--non-interactive']);
      const after=await status();assertNativeProfile(after,{stateDir,configPath});
      const diagnostics=json(await run(['doctor','--json']));
      let ready=false;try{await rpc('agents.list');ready=after.service.runtime?.status==='running'&&after.rpc?.ok!==false;}catch{}
      return {status:'native_repair_completed',gatewayRpcReady:ready,verified:false,diagnostics:sanitizeRuntimeResult(diagnostics),rollback:'Native doctor backups/recovery only; no universal undo is promised.'};
    }
    if(spec.transport==='plugin-inspect')return {native:sanitizeRuntimeResult(json(await run(['plugins','inspect',params.pluginId,'--runtime','--json'])))};
    if(spec.transport==='plugin') {
      const action=operation.slice('plugin_'.length);
      let removedOwner;
      if(action==='install')readNativePluginRegistry(json(await run(['plugins','registry','--json'])));
      if(action==='uninstall') {
        const registry=readNativePluginRegistry(json(await run(['plugins','registry','--json'])));
        const target=nativePluginOwner(registry,params.pluginId,{uninstall:true});removedOwner=target.owner;
        // --force acknowledges only the caller's typed uninstall confirmation;
        // native owner, lease/drain and storage checks are still authoritative.
        await run(['plugins','uninstall',target.owner,'--force',...(params.keepFiles?['--keep-files']:[])]);
      }else if(action==='reload'){
        // Reload is also the recovery path when this collector failed to load.
        // Use the exact managed profile's port; never depend on its own RPC.
        if(!Number.isSafeInteger(boundPort)||boundPort<1||boundPort>65535)throw Error('native_gateway_target_unverified');
        const reloaded=json(await run(['plugins','reload',params.pluginId,'--json']));
        if(reloaded?.ok===false||reloaded?.success===false||reloaded?.error)throw Error('native_operation_rejected');
      }
      else await run(action==='install'?['plugins','install','npm:'+params.packageSpec]:['plugins',action,params.pluginId]);
      let rows,found;
      try{const inventory=json(await run(['plugins','list','--json']));rows=inventory.plugins??inventory.items;if(!Array.isArray(rows))throw Error('native_verification_failed');found=rows.find(plugin=>plugin.id?.toLowerCase()===params.pluginId.toLowerCase());}
      catch{return {nativeCommandCompleted:true,configurationVerified:false,verified:false,readbackAvailable:false,status:'native_command_completed_pending_readback',restartMayBeRequired:true};}
      let configurationVerified=false;
      try{if(action==='uninstall') {
        const registry=readNativePluginRegistry(json(await run(['plugins','registry','--json'])));
        const removed=!Object.hasOwn(registry.installRecords,removedOwner);
        configurationVerified=removed&&rows.filter(plugin=>plugin.id?.toLowerCase()===params.pluginId.toLowerCase()).every(plugin=>plugin.enabled===false||plugin.status==='disabled');
      }else if(action==='enable')configurationVerified=Boolean(found&&(found.enabled===true||found.status==='loaded'));
      else if(action==='disable')configurationVerified=Boolean(found&&(found.enabled===false||found.status==='disabled'));
      else if(action==='install'){const registry=readNativePluginRegistry(json(await run(['plugins','registry','--json'])));configurationVerified=Boolean(found&&pinnedNpmPluginMatches(registry,params.pluginId,params.packageSpec));}}catch{configurationVerified=false;}
      return {plugin:found?compactPlugin(found):null,configurationVerified,verified:false,status:configurationVerified?'configuration_applied_runtime_readback_required':'native_command_completed_pending_readback',restartMayBeRequired:true};
    }
    if(spec.transport==='cli') {
      const value=json(await run(spec.argv));
      if(operation==='plugins_list')return {status:'read',...compactPlugins(value,params)};
      return {status:operation==='doctor_repair'?'native_repair_completed':'read',native:sanitizeRuntimeResult(value),rollback:operation==='doctor_repair'?'Use native doctor recovery/backup evidence. This operation has no universal undo.':undefined};
    }
    const native=await rpc(spec.method,params);
    if(native?.ok===false||native?.success===false||native?.error||native?.purgeFailed===true||Array.isArray(native?.failed)&&native.failed.length)throw Error('native_operation_rejected');
    if(operation==='agent_create'||operation==='agent_update'||operation==='agent_delete') {
      const agents=await rpc('agents.list');const rows=agents.agents??agents.items??[];
      const agentId=params.agentId??native.agentId??native.agent?.id;
      if(typeof agentId!=='string'||!Array.isArray(rows))throw Error('native_verification_failed');
      const found=rows.find(row=>row.id===agentId||row.agentId===agentId);
      if(operation==='agent_delete' ? Boolean(found) : !found)throw Error('native_verification_failed');
      let verified=true;
      if(found&&operation!=='agent_delete') {
        let source;try{const config=(await rpc('config.get')).config;source=config?.agents?.entries?.[agentId]??config?.agents?.list?.find(row=>row.id===agentId);}catch{}
        const projection={name:found.name??found.identity?.name??source?.name??source?.identity?.name,workspace:found.workspace??source?.workspace,model:(found.model??source?.model)?.primary??found.model??source?.model,emoji:found.emoji??found.identity?.emoji??source?.identity?.emoji,avatar:found.avatar??found.identity?.avatar??source?.identity?.avatar,agentRuntime:found.agentRuntime??source?.agentRuntime??source?.runtime};
        verified=Object.entries(params).filter(([key])=>!['agentId'].includes(key)).every(([key,value])=>key==='model'&&value===null ? Boolean(source)&&source.model==null : isDeepStrictEqual(projection[key],value));
      }
      return {native:sanitizeRuntimeResult(native),verified,status:verified?'applied':'native_command_completed_pending_readback',agentId,agent:found??null};
    }
    if(['cron_add','cron_update','cron_remove'].includes(operation)) {
      const id=params.id??native.id??native.job?.id;
      let jobs;try{const listed=await rpc('cron.list',{includeDisabled:true});jobs=listed.jobs??listed.items;}catch{}
      const found=Array.isArray(jobs)?jobs.find(job=>job.id===id):null;
      const expected=operation==='cron_add'?params:params.patch;
      const verified=typeof id==='string'&&Array.isArray(jobs)&&(operation==='cron_remove'?!found:Boolean(found)&&matches(found,expected));
      return {native:sanitizeRuntimeResult(native),job:found??null,verified,status:verified?'applied':'native_command_completed_pending_readback'};
    }
    if(operation==='run_abort')return {native:sanitizeRuntimeResult(native),verified:false,status:native.aborted===false?'no_matching_active_run':'abort_requested'};
    if(operation==='cron_run'||operation==='run_start')return {native:sanitizeRuntimeResult(native),verified:false,status:native.ran===false?'not_run':'accepted'};
    return {native:sanitizeRuntimeResult(native),verified:spec.readOnly,status:spec.readOnly?'read':'native_command_completed_pending_readback'};
  };
}
