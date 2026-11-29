import { createHash } from 'node:crypto';

// Only a loopback, authenticated, read-only Hello is allowed. No RPC, device
// enrollment or shared identity files. Local Gateway credentials never leave
// this process and are never included in the journal, errors or cloud result.
export async function readGatewayIdentity(configApi, { loadSdk = () => import('openclaw/plugin-sdk/gateway-runtime'), timeoutMs = 4000 } = {}) {
  const config = configApi.current();
  const port = config.gateway?.port ?? 18789;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || config.gateway?.tls?.enabled) throw new Error('runtime_identity_unsupported');
  const auth = config.gateway?.auth ?? {};
  if (auth.mode === 'none' || auth.mode === 'trusted-proxy') throw new Error('runtime_identity_unsupported');
  const token = auth.token, password = auth.password;
  if (typeof token !== 'string' && typeof password !== 'string') throw new Error('runtime_identity_unsupported');
  const { GatewayClient } = await loadSdk();
  if (typeof GatewayClient !== 'function') throw new Error('runtime_identity_unsupported');
  let client;
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const done = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(new Error('runtime_identity_unavailable')) : resolve(value); };
      const timer = setTimeout(() => done(true), timeoutMs);
      try {
        client = new GatewayClient({ url: `ws://127.0.0.1:${port}`, token: typeof token === 'string' ? token : undefined, password: typeof password === 'string' ? password : undefined,
          role: 'operator', scopes: [], mode: 'probe', deviceIdentity: null, sharedStateMode: 'read-only',
          onHelloOk(hello) {
            const bootId = hello?.server?.bootId;
            if (typeof bootId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(bootId)) return done(true);
            done(false, createHash('sha256').update('sidewisp-gateway-boot-v1:' + bootId).digest('hex'));
          }, onConnectError() { done(true); },
        });
        if (typeof client.stopAndWait !== 'function') return done(true);
        client.start();
      } catch { done(true); }
    });
  } finally { if (client?.stopAndWait) await client.stopAndWait({ timeoutMs: 1000 }).catch(() => {}); }
}
