import {createPublicKey} from 'node:crypto';
// Fixed native operations. No shell, arbitrary RPC method or CLI arguments.
const rpc = (method, scope = 'operator.read') => ({ transport: 'gateway', method, nativeScope: scope });
const cli = (...argv) => ({ transport: 'cli', argv });
export const RUNTIME_ERROR_CODES=Object.freeze(['execution_interrupted','execution_timeout','host_disabled','native_operation_failed','managed_active_profile_required','host_activation_busy','configuration_conflict','native_verification_failed','native_operation_rejected','native_plugin_owner_action_required','runtime_management_binding_protected','gateway_start_unverified','gateway_stop_unverified','gateway_restart_unverified','runtime_config_owner_action_required','rollback_conflict','native_backup_missing','gateway_intentionally_stopped','native_auth_session_in_progress','native_authorization_required','native_gateway_sdk_unavailable','native_auth_methods_unavailable','native_auth_session_interrupted','native_auth_wrong_step','native_tls_owner_action_required','native_gateway_target_unverified','native_intent_unavailable']);
export const RUNTIME_OPERATIONS = Object.freeze({
  provider_auth_options: {readOnly:true,...rpc('models.authStatus')},
  provider_auth_begin: {readOnly:false,scope:'runtime.auth',transport:'provider-auth'},
  provider_auth_next: {readOnly:false,scope:'runtime.auth',transport:'provider-auth'},
  provider_auth_status: {readOnly:false,scope:'runtime.auth',transport:'provider-auth'},
  provider_auth_cancel: {readOnly:false,scope:'runtime.auth',transport:'provider-auth'},
  inventory: { readOnly: true, transport: 'inventory' },
  config_schema: { readOnly: true, ...rpc('config.schema.lookup') },
  config_read: { readOnly: true, transport: 'config-read' },
  config_rollback: { readOnly: false, transport: 'config-rollback' },
  config_patch: { readOnly: false, ...rpc('config.patch', 'operator.admin') },
  agent_files_list: {readOnly:true,...rpc('agents.files.list')},
  agent_file_get: {readOnly:true,...rpc('agents.files.get')},
  agent_file_set: {readOnly:false,...rpc('agents.files.set','operator.admin')},
  agent_file_rollback: {readOnly:false,transport:'agent-file-rollback'},
  skill_install: {readOnly:false,...rpc('skills.install','operator.admin')},
  skill_toggle: {readOnly:false,...rpc('skills.update','operator.admin')},
  agents_list: { readOnly: true, ...rpc('agents.list') },
  agent_create: { readOnly: false, ...rpc('agents.create', 'operator.admin') },
  agent_update: { readOnly: false, ...rpc('agents.update', 'operator.admin') },
  agent_delete: { readOnly: false, ...rpc('agents.delete', 'operator.admin') },
  models_list: { readOnly: true, ...rpc('models.list') },
  models_status: { readOnly: true, transport: 'models-status' },
  cron_list: { readOnly: true, ...rpc('cron.list') },
  cron_add: { readOnly: false, ...rpc('cron.add', 'operator.admin') },
  cron_update: { readOnly: false, ...rpc('cron.update', 'operator.admin') },
  cron_remove: { readOnly: false, ...rpc('cron.remove', 'operator.admin') },
  cron_run: { readOnly: false, ...rpc('cron.run', 'operator.admin') },
  sessions_list: { readOnly: true, ...rpc('sessions.list') },
  run_start: { readOnly: false, ...rpc('chat.send', 'operator.write') },
  run_wait: {readOnly:true,...rpc('agent.wait','operator.write')},
  run_abort: { readOnly: false, ...rpc('chat.abort', 'operator.write') },
  session_reset: { readOnly: false, ...rpc('sessions.reset', 'operator.admin') },
  session_delete: { readOnly: false, ...rpc('sessions.delete', 'operator.admin') },
  skills_status: { readOnly: true, ...rpc('skills.status') },
  plugin_inspect: {readOnly:true,transport:'plugin-inspect'},
  plugin_reload: {readOnly:false,transport:'plugin'},
  plugin_enable: { readOnly: false, transport: 'plugin' },
  plugin_disable: { readOnly: false, transport: 'plugin' },
  plugin_uninstall: { readOnly: false, transport: 'plugin' },
  plugin_install: { readOnly: false, transport: 'plugin' },
  plugins_list: { readOnly: true, ...cli('plugins', 'list', '--json') },
  doctor_read: { readOnly: true, ...cli('doctor', '--json') },
  doctor_repair: { readOnly: false, transport: 'doctor-repair' },
  gateway_status: { readOnly: true, ...cli('gateway', 'status', '--json') },
  gateway_start: { readOnly: false, transport: 'lifecycle' },
  gateway_stop: { readOnly: false, transport: 'lifecycle' },
  gateway_restart: { readOnly: false, transport: 'lifecycle' },
});
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const secretKey = /^(?:api[-_]?key|token|password|secret|authorization|privateKey|accessToken|refreshToken)$/i;
export function validateRuntimeJson(value, depth = 0) {
  if (depth > 20) throw new TypeError('runtime_input_too_deep');
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return;
  if (typeof value === 'string') { if (value.length > 16000 || /sw_(?:secret|setup|mcp)_/.test(value)) throw new TypeError('runtime_secret_ref_required'); return; }
  if (Array.isArray(value)) { if (value.length > 200) throw new TypeError('runtime_input_too_large'); for (const item of value) validateRuntimeJson(item, depth + 1); return; }
  if (!plain(value)) throw new TypeError('invalid_runtime_input');
  for (const [key, item] of Object.entries(value)) {
    if (forbidden.has(key)) throw new TypeError('invalid_runtime_input');
    if (secretKey.test(key) && !(plain(item) && item.source === 'env' && typeof item.id === 'string' && Object.keys(item).every(k => ['source','provider','id'].includes(k)))) throw new TypeError('runtime_secret_ref_required');
    validateRuntimeJson(item, depth + 1);
  }
}
const keys = (params, allowed, required = []) => {
  if (!plain(params) || Object.keys(params).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(params, key))) throw new TypeError('invalid_runtime_params');
};
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
export function validateSealedEnvelope(value) {
  if(!plain(value)||value.kind!=='sidewisp.sealed-json.v1'||Object.keys(value).sort().join(',')!=='data,iv,key,kind,tag')throw new TypeError('invalid_native_auth_envelope');
  for(const key of ['key','iv','tag','data']) {
    const text=value[key];if(typeof text!=='string'||!text.length||text.length>16000||!/^[A-Za-z0-9_-]+$/.test(text))throw new TypeError('invalid_native_auth_envelope');
    const bytes=Buffer.from(text,'base64url');if(bytes.toString('base64url')!==text)throw new TypeError('invalid_native_auth_envelope');
    const size=bytes.length;if(key==='key'?(size<384||size>1024):key==='iv'?size!==12:key==='tag'?size!==16:size<1||size>11000)throw new TypeError('invalid_native_auth_envelope');
  }
  return value;
}
export function validateRuntimeOperation(operation, params = {}) {
  const spec = RUNTIME_OPERATIONS[operation];
  if (!spec || !Object.hasOwn(RUNTIME_OPERATIONS, operation) || !plain(params) || Buffer.byteLength(JSON.stringify(params)) > 24000) throw new TypeError('invalid_runtime_operation');
  validateRuntimeJson(params);
  if (spec.transport === 'cli' && operation!=='plugins_list' || spec.transport === 'inventory' || spec.transport === 'lifecycle' || spec.transport === 'doctor-repair') keys(params, []);
  if(spec.transport==='plugin-inspect'){keys(params,['pluginId'],['pluginId']);if(typeof params.pluginId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(params.pluginId))throw new TypeError('invalid_runtime_params');}
  if (spec.transport === 'plugin') {
    if(operation==='plugin_install') {
      keys(params,['packageSpec','pluginId'],['packageSpec','pluginId']);
      if(typeof params.pluginId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(params.pluginId)||params.pluginId.toLowerCase()==='sidewisp'||params.packageSpec?.toLowerCase().startsWith('@sidewisp/plugin@'))throw new TypeError('runtime_management_binding_protected');
      if(typeof params.packageSpec!=='string'||!/^(@[a-z0-9_-]+\/)?[a-z0-9_-]+@[0-9]+\.[0-9]+\.[0-9]+$/.test(params.packageSpec))throw new TypeError('runtime_pinned_registry_package_required');
    }else{
      if(operation==='plugin_uninstall'){keys(params,['pluginId','confirm','keepFiles'],['pluginId','confirm','keepFiles']);if(params.confirm!==true||typeof params.keepFiles!=='boolean')throw new TypeError('runtime_plugin_confirmation_required');}
      else keys(params,['pluginId'],['pluginId']);
      if(typeof params.pluginId!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(params.pluginId)||(params.pluginId.toLowerCase()==='sidewisp'&&operation!=='plugin_reload'))throw new TypeError('runtime_management_binding_protected');
    }
  }
  if(operation==='plugins_list'){keys(params,['limit','offset']);if(params.limit!==undefined&&(!Number.isSafeInteger(params.limit)||params.limit<1||params.limit>100)||params.offset!==undefined&&(!Number.isSafeInteger(params.offset)||params.offset<0||params.offset>10000))throw new TypeError('invalid_runtime_params');}
  if(operation==='provider_auth_options')keys(params,['agentId']);
  if(spec.transport==='provider-auth') {
    if(operation==='provider_auth_begin') {
      keys(params,['sessionId','authChoice','agentId','publicKey','selectModel'],['sessionId','authChoice','publicKey']);
      if(typeof params.publicKey!=='string'||!params.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')||params.publicKey.length>2000||typeof params.authChoice!=='string'||params.authChoice.length>256||params.selectModel!==undefined&&params.selectModel!==true)throw new TypeError('invalid_runtime_params');
      try{const key=createPublicKey(params.publicKey);if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<3072||key.asymmetricKeyDetails.modulusLength>8192||params.publicKey.replaceAll('\r\n','\n').trim()!==key.export({type:'spki',format:'pem'}).trim())throw Error();}catch{throw new TypeError('native_auth_public_key_required');}
    }else keys(params,['sessionId','sealedAnswer'],['sessionId']);
    if(!identifier(params.sessionId))throw new TypeError('invalid_runtime_params');
    if(params.sealedAnswer!==undefined){if(operation!=='provider_auth_next')throw new TypeError('invalid_runtime_params');validateSealedEnvelope(params.sealedAnswer);}
  }
  if (operation === 'config_schema') { keys(params, ['path'], ['path']); if (typeof params.path !== 'string' || params.path.length > 256) throw new TypeError('invalid_runtime_params'); }
  if (operation === 'config_read') keys(params, []);
  if (operation === 'config_rollback') { keys(params,['operationId'],['operationId']); if(!/^rtop_[A-Za-z0-9_-]{1,100}$/.test(params.operationId??''))throw new TypeError('invalid_runtime_params'); }
  if (operation === 'config_patch') {
    keys(params, ['patch','baseHash'], ['patch','baseHash']);
    if (!plain(params.patch) || !Object.keys(params.patch).length || typeof params.baseHash !== 'string' || !/^[A-Za-z0-9_.:-]{1,256}$/.test(params.baseHash)) throw new TypeError('invalid_runtime_params');
    // Native authority/security, host binding and plugin code require their own
    // owner authorization flows; config editing must not grant itself powers.
    if (Object.keys(params.patch).some(k => !['agents','models','session','messages','cron','skills','channels','plugins'].includes(k))) throw new TypeError('runtime_config_owner_action_required');
    const rejectEmpty=value=>{if(plain(value)){if(!Object.keys(value).length)throw new TypeError('runtime_empty_patch_object');for(const nested of Object.values(value))rejectEmpty(nested);}};rejectEmpty(params.patch);
    if (Object.hasOwn(params.patch,'agents')) {
      if(!plain(params.patch.agents)||Object.keys(params.patch.agents).some(k=>!['defaults','entries'].includes(k)))throw new TypeError('runtime_use_native_agent_operation');
      if(Object.hasOwn(params.patch.agents,'entries')) {
        const entries=params.patch.agents.entries;
        if(!plain(entries)||!Object.keys(entries).length||Object.entries(entries).some(([id,entry])=>!identifier(id)||!plain(entry)||!Object.keys(entry).length||Object.hasOwn(entry,'id')))throw new TypeError('runtime_use_native_agent_operation');
      }
    }
    for(const settings of [params.patch.agents?.defaults,...Object.values(params.patch.agents?.entries??{})])if(plain(settings)) {
      if(Object.keys(settings).some(k=>['nativeRuntimeConsent','newSessionPermissionMode','sandbox','tools','heartbeat'].includes(k)))throw new TypeError('runtime_config_owner_action_required');
      if(settings.subagents&&(!plain(settings.subagents)||Object.keys(settings.subagents).some(k=>!['model','thinking','maxConcurrent','runTimeoutSeconds','announceTimeoutMs','archiveAfterMinutes','maxSpawnDepth','maxChildrenPerAgent'].includes(k))))throw new TypeError('runtime_config_owner_action_required');
    }
    if(Object.hasOwn(params.patch,'plugins')) {
      const plugins=params.patch.plugins;
      if(!plain(plugins)||Object.keys(plugins).join(',')!=='entries'||!plain(plugins.entries)||!Object.keys(plugins.entries).length)throw new TypeError('runtime_config_owner_action_required');
      for(const [id,entry] of Object.entries(plugins.entries))if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id)||id.toLowerCase()==='sidewisp'||!plain(entry)||Object.keys(entry).join(',')!=='config'||entry.config!==null&&(!plain(entry.config)||!Object.keys(entry.config).length))throw new TypeError('runtime_management_binding_protected');
    }
  }
  if(operation==='agent_files_list')keys(params,['agentId'],['agentId']);
  if(operation==='agent_file_get')keys(params,['agentId','name'],['agentId','name']);
  if(operation==='agent_file_set'){
    keys(params,['agentId','name','content','expectedWorkspace','expectedHash','expectedMissing'],['agentId','name','content','expectedWorkspace']);
    if(typeof params.content!=='string'||Buffer.byteLength(params.content)>16000||typeof params.expectedWorkspace!=='string'||Boolean(params.expectedHash)===(params.expectedMissing===true)||params.expectedHash!==undefined&&!/^[a-f0-9]{64}$/.test(params.expectedHash)||params.expectedMissing!==undefined&&params.expectedMissing!==true)throw new TypeError('invalid_runtime_params');
  }
  if(['agent_file_get','agent_file_set'].includes(operation)&&!['AGENTS.md','SOUL.md','IDENTITY.md','USER.md','BOOTSTRAP.md','MEMORY.md'].includes(params.name))throw new TypeError('runtime_native_file_name_required');
  if(operation==='agent_file_rollback'){keys(params,['operationId'],['operationId']);if(!/^rtop_[A-Za-z0-9_-]{1,100}$/.test(params.operationId??''))throw new TypeError('invalid_runtime_params');}
  if(operation==='skill_install') {
    keys(params,['agentId','source','slug','version','confirmInstall','expectedRegistry'],['agentId','source','slug','version','confirmInstall']);
    if(params.expectedRegistry!==undefined){try{const url=new URL(params.expectedRegistry);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error();}catch{throw new TypeError('invalid_runtime_params');}}
    if(!identifier(params.agentId)||params.source!=='clawhub'||params.confirmInstall!==true||typeof params.slug!=='string'||!/^@?[a-z0-9][a-z0-9_-]{0,79}\/[a-z0-9][a-z0-9_-]{0,79}$/.test(params.slug)||typeof params.version!=='string'||!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(params.version))throw new TypeError('runtime_pinned_registry_package_required');
  }
  if(operation==='skill_toggle'){keys(params,['skillKey','enabled'],['skillKey','enabled']);if(typeof params.skillKey!=='string'||!params.skillKey||typeof params.enabled!=='boolean')throw new TypeError('invalid_runtime_params');}
  if (operation === 'agents_list') keys(params, []);
  if (operation === 'models_list') keys(params,['agentId','sessionKey','authProfileId','provider','includeDetails','includeProviderCapabilities','includeDefaultModels','preparedOnly','refresh','view']);
  if (operation === 'models_status') { keys(params,['agentId']);if(params.agentId!==undefined&&!identifier(params.agentId))throw new TypeError('invalid_runtime_params'); }
  if (operation === 'agent_create') { keys(params, ['name','agentId','workspace','model','emoji','avatar'], ['name']); if (typeof params.name !== 'string' || params.name.length < 1 || params.name.length > 120) throw new TypeError('invalid_runtime_params'); }
  if (operation === 'agent_update') keys(params, ['agentId','name','workspace','model','agentRuntime','emoji','avatar'], ['agentId']);
  if (operation === 'agent_delete') { keys(params, ['agentId','deleteFiles'], ['agentId','deleteFiles']); if (typeof params.deleteFiles !== 'boolean') throw new TypeError('invalid_runtime_params'); }
  if (operation.startsWith('agent_') && params.agentId !== undefined && !identifier(params.agentId)) throw new TypeError('invalid_runtime_params');
  if (operation === 'cron_list') keys(params, ['includeDisabled']);
  if (operation === 'cron_add') keys(params, ['name','description','agentId','enabled','deleteAfterRun','schedule','sessionTarget','wakeMode','payload','delivery','failureAlert'], ['name','schedule','sessionTarget','wakeMode','payload']);
  if (operation === 'cron_update') keys(params, ['id','patch','expectedConfigRevision'], ['id','patch']);
  if (operation === 'cron_remove') keys(params, ['id','expectedConfigRevision'], ['id']);
  if (operation === 'cron_run') keys(params, ['id','mode','expectedProcessInstanceId','waitTimeoutMs'], ['id']);
  if (operation === 'run_start') keys(params, ['sessionKey','message','idempotencyKey','thinking','timeoutMs'], ['sessionKey','message','idempotencyKey']);
  if (operation === 'run_wait') keys(params,['runId','timeoutMs'],['runId']);
  if (operation === 'run_abort') keys(params, ['sessionKey','runId'], ['sessionKey']);
  if (operation === 'sessions_list') keys(params, ['limit','activeMinutes','includeGlobal','includeUnknown','agentId','label','spawnedBy']);
  if (operation === 'session_reset') keys(params, ['key','agentId','reason','expectedSessionId'], ['key']);
  if (operation === 'session_delete') keys(params, ['key','agentId','deleteTranscript','expectedSessionId','expectedLifecycleRevision','expectedSessionUpdatedAt','emitLifecycleHooks','archivedOnly'], ['key']);
  if (operation === 'skills_status') keys(params, ['agentId','refresh']);
  if (operation === 'cron_add' || operation === 'cron_update') {
    const job=operation==='cron_add'?params:params.patch;
    if (!plain(job)) throw new TypeError('invalid_runtime_params');
    const allowed=['name','description','agentId','enabled','deleteAfterRun','schedule','sessionTarget','wakeMode','payload','delivery','failureAlert'];
    if(Object.keys(job).some(key=>!allowed.includes(key)))throw new TypeError('invalid_runtime_params');
    if(job.schedule && (!plain(job.schedule)||!['at','every','cron'].includes(job.schedule.kind)))throw new TypeError('runtime_native_shell_not_delegated');
    if(job.payload && (!plain(job.payload)||!['systemEvent','agentTurn'].includes(job.payload.kind)))throw new TypeError('runtime_native_shell_not_delegated');
  }
  return { operation, params: structuredClone(params) };
}
export function sanitizeRuntimeResult(value, depth = 0) {
  if (depth > 20) return '[truncated]';
  if (plain(value) && value.kind==='sidewisp.sealed-json.v1' && Object.keys(value).sort().join(',')==='data,iv,key,kind,tag' && ['data','iv','key','tag'].every(key=>typeof value[key]==='string'&&value[key].length<=16000&&/^[A-Za-z0-9_-]+$/.test(value[key]))) return structuredClone(value); // Ciphertext must remain byte-exact.
  if (typeof value === 'string') return value.replace(/sw_(?:secret|setup|mcp)_[A-Za-z0-9_-]+/g, '[redacted]').replace(/(?:sk-|Bearer )[A-Za-z0-9_./+-]{12,}/g, '[redacted]').slice(0,16000);
  if (Array.isArray(value)) return value.slice(0,200).map(x => sanitizeRuntimeResult(x, depth + 1));
  if (plain(value)) return Object.fromEntries(Object.entries(value).filter(([k]) => !forbidden.has(k)).map(([k,v]) => [k, secretKey.test(k) || /^(?:env|environment|authProfiles|credentials|command|sourceConfig|config)$/i.test(k) ? '[redacted]' : sanitizeRuntimeResult(v, depth + 1)]));
  return value;
}
