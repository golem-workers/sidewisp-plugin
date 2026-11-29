import {isDeepStrictEqual} from 'node:util';
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
export const fieldAt=(value,keys)=>keys.reduce((current,key)=>current?.[key],value);
export function inverseConfigPatch(before,patch,keys=[],createdPaths=[]) {
 return Object.fromEntries(Object.entries(patch).map(([key,value])=>{
  if(!Object.hasOwn(before??{},key)){createdPaths.push([...keys,key]);return [key,null];}
  return [key,object(value)&&Object.keys(value).length&&object(before[key])?inverseConfigPatch(before[key],value,[...keys,key],createdPaths):structuredClone(before[key])];
 }));
}
// Native replacePaths uses dotted paths and [] for array entries. Do not guess
// escaping for record keys containing dots/brackets; reject ambiguous paths.
export function configArrayReplacePaths(patch,before) {
 const paths=new Set();
 const walk=(value,old,segments)=>{
  const format=()=>{if(segments.some(segment=>!/^[A-Za-z0-9_/-]+(?:\[\])?$/.test(segment)))throw Error('runtime_config_owner_action_required');return segments.join('.');};
  if(Array.isArray(value)){paths.add(format());for(const item of value)if(object(item))for(const [key,nested] of Object.entries(item))walk(nested,undefined,[...segments.slice(0,-1),segments.at(-1)+'[]',key]);}
  else if(value===null){if(Array.isArray(old))paths.add(format());else if(object(old))for(const [key,nested] of Object.entries(old))walk(null,nested,[...segments,key]);}
  else if(object(value))for(const [key,nested] of Object.entries(value))walk(nested,old?.[key],[...segments,key]);
 };
 for(const [key,value] of Object.entries(patch))walk(value,before?.[key],[key]);
 if(paths.size>128)throw Error('runtime_config_owner_action_required');return [...paths].sort();
}
export function createdConfigGuardsMatch(source,guards) {return guards.every(guard=>isDeepStrictEqual(fieldAt(source,guard.keys),guard.value));}
