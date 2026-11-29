# Reviewed runtime remediation (0.2.91)

The default Sidewisp observer does not execute changes. On a Linux OpenClaw host,
explicitly enable `plugins.entries.sidewisp.config.remoteRemediation: true` in the
owner's configuration and restart/reload the plugin. This permits only the closed
`runtime_config_patch_v1` plan. It requires the public transactional config API
`runtime.config.current/mutateConfigFile`, `afterWrite: {mode: 'restart', reason}`,
SDK `readConfigFileSnapshotForWrite`, and the native Gateway loopback
`/startupz` boot identity probe (tested OpenClaw2026.11.12). Unsupported hosts must not be called
verified. Native `flock` at `/usr/bin/flock` supplies process-safe locking; no new
listener, shell interpreter, model invocation or dependency is added.

MCP access requires a newly issued `remediations.host.execute` scope plus
`remediations.write` and `remediations.execute`. Existing keys keep their previous
capabilities. Prepare an immutable plan with `prepare_runtime_fix`, inspect it,
then approve the returned version, evidenceRevision, promptRevision, permissions
(including restart), and a unique idempotency key through `execute_remediation`.
`get_remediation` reports queued/executing/rollback_available, not immediate success.
`cancel_runtime_fix` can cancel only unclaimed queued work.

Supported numeric paths (no arbitrary JSON paths):

| Path | Bounds |
|---|---|
| agents.defaults.maxConcurrent | 1–256 |
| agents.defaults.timeoutSeconds | 1–3600 |
| agents.defaults.contextTokens | 1024–2000000 |
| plugins.entries.sidewisp.config.diagnosticsIntervalMs | 60000–86400000 |
| plugins.entries.sidewisp.config.diagnosticsMaxRefreshMs | 60000–86400000 |
| plugins.entries.sidewisp.config.usageIntervalMs | 60000–86400000 |

The native SDK also validates the actual host schema before writing. Unsupported
settings or invalid combinations cannot bypass that validator. Credentials,
provider accounts, arbitrary files, access policies, networking, plugin loading
and prompts are outside this executor. Free-text review instructions remain
copy-only guidance; this is not a universal automatic repair of any error class.

## Execution and recovery

The host uses signed outbound `/v1/remediation-execution/poll`, `/confirm`, and
`/result`. Tenant/installation binding, replay protection and cloud permission
checks apply. Each action is claimed once; a second confirmation is refused.
There is one admitted action per installation. A lost response never silently
launches it again. Revocation blocks dispatch and confirmation of unexecuted work.

Before mutation, only touched fields and their original source presence/effective
values are saved in `<state>/sidewisp/remediation/<review-id>.json` (0700 directory,
0600 files, atomic writes and fsync). No whole config or credential backup leaves
the host. Do not delete these files while an action or rollback is pending.
The pending journal is bound to origin and installation; a changed binding is
quarantined. Kernel locking is released by process exit, without PID-based stale
lock deletion. The actual mutation uses the public config transaction and asks
Gateway for its normal restart; no service name/PID is supplied by the cloud.

Success requires both a new service generation and a changed genuine Gateway
kernel bootId plus source and active config readback. A new runner UUID or
plugin hot reload alone is not a restart. The bootId is obtained by direct core-HTTP loopback GET /startupz with
X-OpenClaw-Startup-Boot-Id:1, then readiness HTTP200 and a second matching
startup identity. No credentials, Origin, proxy, redirect or RPC are used.
Only a hash is journaled. A missing marker, unready Gateway or TLS profile
is unsupported: never weaken Gateway security to work around it.
This also ensures Sidewisp intervals are recreated, not merely written to disk.
A missing restart or readback mismatch remains uncertain and can end in
verification_failed. A rollback may still be attempted from that state: it needs
the retained backup and must find the action's after-state in every touched field.
Third-party/manual changes cause rollback_conflict rather than being overwritten.
Retry also compares against the retained before/after state. After a failed
rollback use rollback_remediation again, not retry_remediation.

A verified configuration change reports rollback_available. Restoring the backed
up fields, including original absence/defaults, and verifying a fresh generation
reports rolled_back. These do not fabricate resolution of the original incident;
that requires new telemetry. Results contain closed status codes and check names,
never runtime logs, provider replies, model output or config dumps.

## Verification

`node --test test/remediation-runner.test.js test/plugin.test.js` uses a file-backed
SDK fixture. Cross-repository HTTP integration:

```sh
SIDEWISP_REMEDIATION_RUNNER=/absolute/plugin/src/remediation/runner.js \
  node --test test/runtime-host.integration.test.mjs
```

Run the latter from the backend repository. macOS fixtures inject an in-process
test lock; production host execution requires Linux kernel flock. A real OpenClaw
Gateway test is separate and must verify actual restart and config application in
an isolated namespace/container, never the operator's working gateway.

SDK references: [config utilities](https://docs.openclaw.ai/plugins/sdk-runtime/config-and-utilities),
[public types](https://github.com/openclaw/openclaw/blob/main/src/plugins/runtime/types-core.ts).

Batch runtime execution admits one plan per installation in one database
transaction. If any target is busy, no new host action is queued. Cached batch
results recheck all current host/write/execute grants and the review key binding.
A recovered mutating journal without a valid original boot hash is reported as
verification_failed, never runtime.reloaded; its local backup is preserved.
The persisted-config reader is checked before any mutation.

The probe is routed to the actual serving port reported by gateway_start, not
config.gateway.port (which can differ under a CLI --port override). The hook
provides routing only, never restart proof. Unknown listener metadata fails
closed instead of probing another profile/default port.
