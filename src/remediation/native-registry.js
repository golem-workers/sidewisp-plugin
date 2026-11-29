// Report only the non-secret registry address used by this actual Gateway,
// never the rest of its process environment or an embedded credential.
export function normalizeSkillRegistry(value) {
 try{const url=new URL(value);if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)return null;return url.href.replace(/\/+$/,'');}catch{return null;}
}
export function nativeSkillRegistry(environment=process.env) {
 return normalizeSkillRegistry(environment.OPENCLAW_CLAWHUB_URL?.trim()||environment.CLAWHUB_URL?.trim()||'https://clawhub.ai');
}
