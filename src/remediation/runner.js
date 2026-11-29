import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open, rename, unlink, lstat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { signBatch } from '../delivery/uploader.js';
import { validateRuntimePlan, RUNTIME_CONFIG_PATHS } from './runtime-plan.js';

const get = (object, dotted) => dotted.split('.').reduce((value, key) => value?.[key], object);
const snapshot = (config, changes) => changes.map(({path}) => { const value = get(config, path); if (value !== undefined && !Number.isSafeInteger(value)) throw new Error('invalid_config_value'); return { path, present: value !== undefined, ...(value !== undefined ? { value } : {}) }; });
const matches = (config, fields) => fields.every(field => field.present ? get(config, field.path) === field.value : get(config, field.path) === undefined);
function validateFields(fields, changes) {
  if (!Array.isArray(fields) || fields.length !== changes.length || new Set(fields.map(field => field?.path)).size !== fields.length
    || fields.some(field => !field || !changes.some(change => change.path === field.path) || typeof field.present !== 'boolean'
      || Object.keys(field).some(key => !['path','present','value'].includes(key))
      || (field.present ? !Number.isSafeInteger(field.value) : Object.hasOwn(field, 'value')))) throw new Error('invalid_remediation_backup');
}
function apply(config, fields) {
  for (const field of fields) {
    const keys = field.path.split('.'); const key = keys.pop(); let target = config;
    for (const part of keys) { if (!target[part]) target[part] = {}; target = target[part]; }
    if (field.present) target[key] = field.value; else delete target[key];
  }
}
const proof = (checks = [], restored = false) => ({ healthSignal: 'unknown', restored, checks });

export async function acquireRuntimeLock(file) {
  if (process.platform !== 'linux') throw new Error('runtime_control_requires_linux');
  const handle = await open(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  const info = await handle.stat();
  if (!info.isFile() || info.mode & 0o077) { await handle.close(); throw new Error('unsafe_remediation_lock'); }
  const acquired = spawnSync('/usr/bin/flock', ['--exclusive', '--nonblock', '3'], { stdio: ['ignore', 'ignore', 'ignore', handle.fd], timeout: 2000 });
  if (acquired.status !== 0) { await handle.close(); if (acquired.status === 1) return null; throw new Error('runtime_lock_unavailable'); }
  return () => handle.close();
}

// Explicit host opt-in, fixed numeric paths, no model invocation or shell.
// The journal survives gateway restart; only a new service generation can verify.
export function createRemediationRunner({ stateDir, endpoint, credentialProvider, configApi, readSource, readRuntimeIdentity, enabled = () => false,
  canExecute = () => true, lockImpl = acquireRuntimeLock, bindingIsCurrent = () => true, fetchImpl = fetch, now = Date.now, intervalMs = 5000, generation = randomUUID() }) {
  const origin = new URL(endpoint).origin;
  const directory = path.join(stateDir, 'sidewisp', 'remediation');
  const pendingFile = path.join(directory, 'pending.json');
  const lockFile = path.join(directory, 'runner.lock');
  let stopped = true, timer = null, running = null;
  async function prepareDirectory() {
    const parent = path.dirname(directory);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if ((await lstat(parent)).isSymbolicLink()) throw new Error('unsafe_remediation_directory');
    await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077)) throw new Error('unsafe_remediation_directory');
  }
  async function load(file) {
    try {
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { const info = await handle.stat(); if (!info.isFile() || info.size > 32000 || info.mode & 0o077) throw new Error('unsafe_remediation_journal'); return JSON.parse(await handle.readFile('utf8')); }
      finally { await handle.close(); }
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async function save(file, value) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, file);
    const parent = await open(directory, constants.O_RDONLY); try { await parent.sync(); } finally { await parent.close(); }
  }
  async function request(credential, operation, payload = {}) {
    const body = Buffer.from(JSON.stringify({ operation, ...payload }));
    const timestamp = String(Math.floor(now() / 1000)), nonce = randomBytes(16).toString('base64url');
    const signature = signBatch({ secret: credential.secret, timestamp, nonce, body });
    const response = await fetchImpl(new URL(`/v1/remediation-execution/${operation}`, origin), { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(10000), headers: {
      'content-type': 'application/json', authorization: `Sidewisp ${credential.installationId}:${signature}`,
      'x-sidewisp-algorithm': 'hmac-sha256-v1', 'x-sidewisp-timestamp': timestamp, 'x-sidewisp-nonce': nonce } });
    if (!response.ok) throw Object.assign(new Error('remediation_request_failed'), { status: response.status });
    const text = await response.text(); if (Buffer.byteLength(text) > 32000) throw new Error('invalid_remediation_response'); return JSON.parse(text);
  }
  async function step() {
    if (!canExecute()) return;
    const credential = await credentialProvider.current(); if (credential?.status !== 'active') return;
    await prepareDirectory();
    // Linux flock is attached to the inherited open-file description. The
    // parent retains it after the helper exits; process exit releases it safely.
    const release = await lockImpl(lockFile);
    if (!release) return;
    try { await execute(credential); } finally { await release(); }
  }
  async function execute(credential) {
    let entry = await load(pendingFile);
    if (entry && (entry.origin !== origin || entry.installationId !== credential.installationId)) {
      await rename(pendingFile, `${pendingFile}.quarantine-${randomUUID()}`); return;
    }
    if (!entry && !enabled()) return;
    if (!entry) {
      const { job } = await request(credential, 'poll', { allowedPaths: Object.keys(RUNTIME_CONFIG_PATHS) });
      if (!job) return;
      if (['actionId','remediationId','claimId'].some(key => !/^[A-Za-z0-9_-]{1,128}$/.test(job[key] ?? ''))
        || !['execute','retry','rollback'].includes(job.action) || !Number.isSafeInteger(job.expiresAtMs)) throw new Error('invalid_remediation_job');
      job.plan = validateRuntimePlan(job.plan);
      entry = { origin, installationId: credential.installationId, job, generation, phase: 'received' };
      if (job.confirmed) entry.result = { state: 'failed', errorCode: 'execution_interrupted', verification: proof() };
      await save(pendingFile, entry);
    }
    validateRuntimePlan(entry.job.plan);
    if (!Array.isArray(entry.job.permissions) || [...entry.job.permissions].sort().join(',') !== 'runtime.config.write,runtime.health.read,runtime.service.restart') throw new Error('invalid_remediation_permissions');
    if (['actionId','remediationId','claimId'].some(key => !/^[A-Za-z0-9_-]{1,128}$/.test(entry.job[key] ?? '')) || !['execute','retry','rollback'].includes(entry.job.action)) throw new Error('invalid_remediation_journal');
    const identity = { actionId: entry.job.actionId, remediationId: entry.job.remediationId, claimId: entry.job.claimId };
    const finish = async (state, errorCode, verification = proof()) => { entry.result = { state, errorCode, verification }; await save(pendingFile, entry); };
    if (entry.phase === 'mutating') {
      validateFields(entry.expectedSource, entry.job.plan.changes); validateFields(entry.expectedActive, entry.job.plan.changes);
      if (typeof entry.runtimeIdentity !== 'string' || !/^[a-f0-9]{64}$/.test(entry.runtimeIdentity)
        || typeof entry.generation !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(entry.generation)) await finish('verification_failed', 'verification_failed');
    }
    if (!bindingIsCurrent(credential.installationId)) return;
    if (!entry.result && entry.phase === 'received') {
      if (!enabled()) await finish('failed', 'host_disabled');
      else if (now() > entry.job.expiresAtMs) await finish('failed', 'execution_timeout');
      else if (typeof configApi?.mutateConfigFile !== 'function' || typeof configApi?.current !== 'function' || typeof readSource !== 'function' || typeof readRuntimeIdentity !== 'function') await finish('failed', 'runtime_unsupported');
      else {
        entry.phase = 'confirmed'; await save(pendingFile, entry);
        try {
          const confirmed = await request(credential, 'confirm', identity);
          if (confirmed.actionId !== identity.actionId || confirmed.confirmed !== true) throw new Error('invalid_confirmation');
        } catch (error) {
          if ([401, 403].includes(error.status)) await finish('failed', 'access_revoked');
          else await finish('failed', 'execution_interrupted');
        }
        if (!entry.result) {
          try {
            const readableSource = await readSource();
            if (!readableSource || typeof readableSource !== 'object' || Array.isArray(readableSource)) throw new Error('runtime_unsupported');
            entry.runtimeIdentity = await readRuntimeIdentity();
            if (typeof entry.runtimeIdentity !== 'string' || !/^[a-f0-9]{64}$/.test(entry.runtimeIdentity)) throw new Error('runtime_identity_unavailable');
            await save(pendingFile, entry);
          } catch { await finish('failed', 'runtime_unsupported'); }
          if (!entry.result) {
          const backupFile = path.join(directory, `${entry.job.remediationId}.json`);
          const after = entry.job.plan.changes.map(change => ({ ...change, present: true }));
          let backup = await load(backupFile);
          if (backup && (backup.origin !== origin || backup.installationId !== credential.installationId || JSON.stringify(backup.plan) !== JSON.stringify(entry.job.plan))) throw new Error('invalid_remediation_backup');
          if (backup) for (const fields of [backup.before, backup.beforeActive, backup.after]) validateFields(fields, entry.job.plan.changes);
          if (entry.job.action === 'rollback' && !backup) await finish('failed', 'backup_missing');
          else {
            try {
              await configApi.mutateConfigFile({
                afterWrite: { mode: 'restart', reason: 'Apply reviewed Sidewisp remediation' },
                writeOptions: { assertCurrent() { if (!enabled() || !canExecute() || !bindingIsCurrent(credential.installationId)) throw new Error('host_disabled'); } },
                async mutate(draft) {
                  if (!enabled() || !bindingIsCurrent(credential.installationId)) throw new Error('host_disabled');
                  if (entry.job.action === 'rollback') {
                    if (!matches(draft, backup.after)) throw new Error('rollback_conflict');
                    entry.expectedSource = backup.before; entry.expectedActive = backup.beforeActive;
                  } else {
                    if (backup && !matches(draft, backup.before) && !matches(draft, backup.after)) throw new Error('configuration_conflict');
                    if (!backup) {
                      backup = { origin, installationId: credential.installationId, plan: entry.job.plan, before: snapshot(draft, entry.job.plan.changes), beforeActive: snapshot(configApi.current(), entry.job.plan.changes), after };
                      await save(backupFile, backup);
                    }
                    entry.expectedSource = after; entry.expectedActive = after;
                  }
                  if (entry.phase === 'mutating') throw new Error('configuration_conflict'); // SDK retry must not repeat an uncertain mutation.
                  entry.phase = 'mutating'; await save(pendingFile, entry);
                  apply(draft, entry.expectedSource);
                },
              });
            } catch (error) {
              if (entry.phase !== 'mutating') await finish('failed', ['rollback_conflict', 'configuration_conflict', 'host_disabled'].includes(error.message) ? error.message : 'execution_failed');
              // A write/restart failure after staging is uncertain: reconcile the persisted journal.
            }
          }
        }
      }
    }
    } else if (!entry.result && entry.phase === 'confirmed') await finish('failed', 'execution_interrupted');
    if (!entry.result && entry.phase === 'mutating') {
      if (entry.generation !== generation) {
        try {
          const source = await readSource();
          const identity = await readRuntimeIdentity();
          if (typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity) && identity !== entry.runtimeIdentity && matches(source, entry.expectedSource) && matches(configApi.current(), entry.expectedActive)) {
            const rollback = entry.job.action === 'rollback';
            await finish(rollback ? 'rolled_back' : 'rollback_available', null, proof(['config.persisted','config.active','runtime.reloaded', ...(rollback ? ['backup.restored'] : [])], rollback));
          } else if (now() > entry.job.expiresAtMs) await finish('verification_failed', 'verification_failed');
        } catch { if (now() > entry.job.expiresAtMs) await finish('verification_failed', 'verification_failed'); }
      } else if (now() > entry.job.expiresAtMs) await finish('verification_failed', 'verification_failed');
    }
    if (entry.result) {
      const ack = await request(credential, 'result', { ...identity, ...entry.result });
      if (ack.actionId !== identity.actionId || ack.state !== entry.result.state) throw new Error('invalid_remediation_ack');
      await unlink(pendingFile);
    }
  }
  function tick() { if (!running) running = step().finally(() => { running = null; }); return running; }
  function schedule() { if (stopped) return; timer = setTimeout(() => { void tick().catch(() => {}).finally(schedule); }, intervalMs); timer.unref?.(); }
  return { start() { if (!stopped) return; stopped = false; schedule(); }, async stop() { stopped = true; clearTimeout(timer); await running?.catch(() => {}); }, runOnce: tick };
}
