# Native OpenClaw management through MCP

MCP now controls two distinct resources: Sidewisp installation records and the native agents/tasks/configuration inside an explicitly authorized OpenClaw host. Native agentId is not installationId. The API does not invent network access to a machine that has no installed host channel.

## Bootstrap and consent

Use prepare_agent_connection and get_connection_release. A host-authorized AI uses the exact approved SHA256-verified release and the existing preparation/sidewisp_connect flow on the intended machine. Wait for first server-accepted telemetry. The host owner then calls local sidewisp_enable_management {enabled:true}, or runs scripts/enable-native-management.mjs EXACT_SIDEWISP_ORIGIN --enable from that verified release in the existing explicit OPENCLAW_STATE_DIR/OPENCLAW_CONFIG_PATH environment.

This explicitly upgrades the existing independent user update manager to plugin0.2.92; it does not install a second lifecycle daemon, grant SSH access, create a new Gateway identity, or broaden existing MCP keys. Monitoring by itself stays non-executing. Linux systemd-user/autostart and matching managed service ownership are required. Local disable stops admitting native work; key revocation stops new dispatch/confirmation. The old remoteRemediation option remains independent for legacy six-field incident plans.

## MCP use

Create a NEW key with runtime.read/runtime.manage and, for native provider login, runtime.auth (admin only). Full access includes these explicit scopes. Call get_runtime_capabilities, then request_runtime_operation with installationId, a catalog operation, closed params and a stable idempotencyKey. Poll get_runtime_operation; queued/claimed/confirmed are not success. get_runtime_capabilities with installationId reports signed manager liveness/opt-in; absent, disabled or stale hosts are refused before queuing a new command. Terminal cloud operation history is retained for30 days with bounded cleanup on admission; active/uncertain commands and local rollback backups are not deleted by that cleanup. After transport loss, use the same request identity; uncertain mutations are never automatically repeated. Native failures remain failures; read current native state before any new attempt.

The catalog covers native agent create/update/delete, models and configuration, sessions/runs, cron, plugin inventory/approved registry commands, doctor diagnosis/repair, Gateway status/start/stop/restart and encrypted provider login. No open-ended RPC, shell, caller argv, native command/script cron payload or self-granting security change is exposed. Native schema/permission/capability checks remain authoritative. A requested plugin install uses an exact-version explicit npm: registry source and does not auto-accept new native capabilities; explicit native approval can be required. Native mutations do not use unsupported --json flags or parse their human stdout. Uninstall requires confirm:true and an explicit keepFiles choice, a real primary install record, and protection of the Sidewisp package root (case-insensitive ID and overlapping package roots). Only that exact native confirmation is acknowledged with --force; native auth, owner, leases/drain and storage policy remain enforced. Retained files may remain in discovery, so configuration proof is distinct from active runtime proof. Config editing supports agents.defaults, models, session, messages, cron, skills and channels with native schema and source revision. Native agents must be created/deleted through native handlers, not by replacing agents.list. Gateway authority/network security, management opt-in and arbitrary plugin code/security configuration require their owner flow.

agent_delete requires deleteFiles explicitly. gateway_stop stops the entire managed Gateway; run_abort targets a native session/run. Native agent records are not independent OS services. run_start and cron_run may only report accepted/enqueued, never completed inference. Read run/usage/telemetry separately. Budget alerts do not impose provider hard spending caps.

## Configuration and repair proof

config_read returns redacted editable settings and the opaque native baseHash. config_schema reads the actual installed schema. config_patch requires that baseHash and uses native CAS. It stores a binding-specific private backup of only touched prior fields before writing. Config changes are verified by saved/active revision equality and touched-field readback; unknown active revision remains accepted_pending_active_verification, not verified. This is proof of application, not of a Gateway restart or incident resolution. The legacy incident executor additionally verifies genuine gatewayBootId when it promises a restart.

config_rollback references the original operationId. It refuses later conflicting touched-field changes, preserves unrelated settings and native CAS, and never restores a redacted placeholder. Backups remain local0600, directories0700. An uncertain write is not automatically repeated.

Doctor uses separate doctor --json advisory read and doctor --fix --non-interactive repair; general --fix --json is invalid. Repair stdout is not returned. A subsequent advisory diagnosis/RPC gives fresh evidence. Native exit0 is repair_completed, not proof every original issue is fixed. Doctor has native recovery semantics, not universal undo.

## Surviving Gateway stop

The independent manager outlives the Gateway. Explicit stop writes desiredState=stopped for this endpoint/installation before stopping. Native work, collector recovery, update helper and manager maintenance share the existing profile update kernel lock; queued helpers also check the durable stop after acquiring it. Maintenance cannot restart an intentionally stopped Gateway. Only an explicit native start changes the desired state back to running, including when that start reveals a broken configuration requiring repair. Existing lifecycle helpers retain managed-profile and native suspension/idle guards; no force/idle exclusion is introduced.

## Provider login

provider_auth_options reads native models.authStatus loginOptions without refresh/probe or returning raw auth profiles. authChoice is the advertised id, never synthesized. provider_auth_begin/next/status/cancel require runtime.auth and current admin. They retain one live public GatewayClient connection using an existing paired device-token admin grant and read-only identity storage; there is no raw admin-token read, identity creation or re-pair fallback. Profile target/collector binding must match. TLS requires an owner-supported secure route; no downgrade bypass.

The initiating AI generates a temporary RSA3072 keypair privately using scripts/native-auth-client.mjs. Only the public key goes to begin. Wizard steps are AES256-GCM encrypted with RSA-OAEP-SHA256 wrapping to that key. Step answers use the transient host public key in the encrypted response; plaintext sensitive answers/URLs/device codes are never saved in queue journals/cloud JSON. One creator key owns the live wizard. A physical WS close or manager restart invalidates it; already-written provider credentials are not undone by cancellation. Required browser/device approval remains a real owner action, never fabricated by the agent.

## Verification status

Local unit/HTTP fixtures are not a real native Gateway acceptance test. Record exact Git SHA, Linux/PG tests and actual OpenClaw results in the release acceptance report before declaring the candidate deployed/ready. Production, store releases, existing user agents/plans/keys must remain unchanged during synthetic testing.
