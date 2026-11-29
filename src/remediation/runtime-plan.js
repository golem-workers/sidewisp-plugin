// Closed reversible plans. No prompt, arbitrary path, shell, secret or provider call.
export const RUNTIME_CONFIG_PATHS = Object.freeze({
  'agents.defaults.maxConcurrent': [1, 256],
  'agents.defaults.timeoutSeconds': [1, 3600],
  'agents.defaults.contextTokens': [1024, 2000000],
  'plugins.entries.sidewisp.config.diagnosticsIntervalMs': [60000, 86400000],
  'plugins.entries.sidewisp.config.diagnosticsMaxRefreshMs': [60000, 86400000],
  'plugins.entries.sidewisp.config.usageIntervalMs': [60000, 86400000],
});
export function validateRuntimePlan(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).sort().join(',') !== 'changes,kind' || input.kind !== 'runtime_config_patch_v1'
    || !Array.isArray(input.changes) || input.changes.length < 1 || input.changes.length > 6) throw new TypeError('invalid_runtime_plan');
  const seen = new Set();
  const changes = input.changes.map(change => {
    if (!change || typeof change !== 'object' || Array.isArray(change) || Object.keys(change).sort().join(',') !== 'path,value') throw new TypeError('invalid_runtime_plan');
    const bounds = Object.hasOwn(RUNTIME_CONFIG_PATHS, change.path) && RUNTIME_CONFIG_PATHS[change.path];
    if (!bounds || seen.has(change.path) || !Number.isSafeInteger(change.value) || change.value < bounds[0] || change.value > bounds[1]) throw new TypeError('invalid_runtime_plan');
    seen.add(change.path); return { path: change.path, value: change.value };
  });
  return { kind: input.kind, changes };
}
