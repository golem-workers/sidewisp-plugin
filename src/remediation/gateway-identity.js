import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';

// Core HTTP goes directly to this profile's loopback listener: no DNS, proxy,
// redirects, Origin, auth credentials or WS/device enrollment. The startup boot
// marker is intentionally disclosed by Gateway only to direct loopback probes.
export async function readGatewayIdentity(configApi, { timeoutMs = 4000 } = {}) {
  const config = configApi.current();
  const port = config.gateway?.port ?? 18789;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || config.gateway?.tls?.enabled) throw new Error('runtime_identity_unsupported');
  const deadline = Date.now() + timeoutMs;
  const get = path => new Promise((resolve, reject) => {
    const fail = () => reject(new Error('runtime_identity_unavailable'));
    const request = httpRequest({ hostname: '127.0.0.1', port, path, method: 'GET',
      headers: { 'X-OpenClaw-Startup-Boot-Id': '1' }, signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) }, response => {
      if (response.statusCode !== 200) { response.resume(); fail(); return; }
      let bytes = 0; const chunks = [];
      response.on('data', chunk => { bytes += chunk.length; if (bytes > 8192) { request.destroy(); fail(); } else chunks.push(chunk); });
      response.on('error', fail);
      response.on('end', () => { try { resolve(path === '/readyz' ? true : JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(); } });
    });
    request.on('error', fail); request.end();
  });
  const parseBoot = value => {
    if (value?.status !== 'started' || typeof value.gatewayBootId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.gatewayBootId)) throw new Error('runtime_identity_unavailable');
    return value.gatewayBootId;
  };
  const before = parseBoot(await get('/startupz'));
  await get('/readyz'); // HTTP 200 is Gateway's documented readiness signal.
  const after = parseBoot(await get('/startupz'));
  if (before !== after) throw new Error('runtime_identity_unavailable');
  return createHash('sha256').update('sidewisp-gateway-boot-v1:' + after).digest('hex');
}
