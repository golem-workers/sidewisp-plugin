import path from 'node:path';
import {realpathSync} from 'node:fs';
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
export function readNativePluginRegistry(value) {
 const current=value?.current;
 if(!object(current)||!object(current.installRecords)||!Array.isArray(current.plugins)||Object.values(current.installRecords).some(record=>!object(record)||typeof record.source!=='string'))throw Error('native_plugin_owner_action_required');
 return current;
}
const under=(root,parent)=>root===parent||root.startsWith(parent+path.sep);
export function nativePluginOwner(registry,pluginId,{uninstall=false}={}) {
 const rows=registry.plugins.filter(row=>row.pluginId?.toLowerCase()===pluginId.toLowerCase());
 if(rows.length!==1||rows[0].installOwnerAmbiguous===true||typeof rows[0].installOwner!=='string'||!rows[0].installOwner||!path.isAbsolute(rows[0].rootDir??''))throw Error('native_plugin_owner_action_required');
 let root;try{root=realpathSync(rows[0].rootDir);}catch{throw Error('native_plugin_owner_action_required');}
 const owners=Object.entries(registry.installRecords).filter(([,record])=>{try{return path.isAbsolute(record.installPath??'')&&under(root,realpathSync(record.installPath));}catch{return false;}});
 if(owners.length!==1||owners[0][0]!==rows[0].installOwner)throw Error('native_plugin_owner_action_required');
 const [owner,record]=owners[0],installRoot=realpathSync(record.installPath);
 if(uninstall) {
  // One native package can own several runtime entries. Removing a secondary
  // entry or an unreviewed shared package is not a single-plugin removal.
  if(owner.toLowerCase()!==pluginId.toLowerCase())throw Error('native_plugin_owner_action_required');
  const children=registry.plugins.filter(row=>{if(row.installOwner===owner)return true;try{return under(realpathSync(row.rootDir),installRoot);}catch{return false;}});
  if(children.some(row=>row.pluginId?.toLowerCase()==='sidewisp'))throw Error('runtime_management_binding_protected');
  if(children.length!==1)throw Error('native_plugin_owner_action_required');
  const protectedRows=registry.plugins.filter(row=>row.pluginId?.toLowerCase()==='sidewisp');
  if(protectedRows.length!==1)throw Error('native_plugin_owner_action_required');
  let protectedRoot;try{protectedRoot=realpathSync(protectedRows[0].rootDir);}catch{throw Error('native_plugin_owner_action_required');}
  if(under(protectedRoot,installRoot)||under(installRoot,protectedRoot))throw Error('runtime_management_binding_protected');
 }
 return {owner,record,row:rows[0]};
}
export function pinnedNpmPluginMatches(registry,pluginId,packageSpec) {
 let installed;try{installed=nativePluginOwner(registry,pluginId);}catch{return false;}
 const split=packageSpec.lastIndexOf('@'),name=packageSpec.slice(0,split),version=packageSpec.slice(split+1),record=installed.record;
 return installed.row.packageVersion===version&&record.source==='npm'&&(record.resolvedVersion??record.version)===version&&(record.resolvedName===name||[packageSpec,'npm:'+packageSpec].includes(record.spec));
}
