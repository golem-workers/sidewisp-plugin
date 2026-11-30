# Sidewisp Collector Plugin

[![verify](https://github.com/golem-workers/sidewisp-plugin/actions/workflows/verify.yml/badge.svg)](https://github.com/golem-workers/sidewisp-plugin/actions/workflows/verify.yml)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-7163DD)](LICENSE)

Public, open-source, zero-LLM telemetry collector for observing AI agent
runtimes with Sidewisp.

The repository contains the collector, runtime adapters, privacy boundary,
durable local spool, signed delivery client, and safe diagnostics. OpenClaw,
Hermes, Codex, and Claude Code are supported today. Future runtimes can be
added behind the same telemetry and adapter contracts.

Sidewisp's hosted analysis, incident history, alerts, and recovery workflows
are a separate managed service. They are not included in this repository. See
[Product boundary](docs/PRODUCT_BOUNDARY.md).

## What the plugin does

- Observes deterministic runtime lifecycle, health, and failure metadata.
- Reports read-only native OpenClaw cron inventory (names, cadence and run metadata only) through a filesystem watcher and 30-second fallback, without creating cron jobs or calling a model.
- Reads numeric token usage from OpenClaw transcript storage and Hermes session storage, preserving per-model and per-run attribution without sending conversation content.
- Coalesces absolute usage observations for idempotent signed delivery; retries, cancelled runs, cache tokens, reasoning tokens, and provider quota snapshots remain explicitly classified when the runtime exposes them.
- Exposes only an optional privacy-filtered outgoing `messagePreview` (one line,
  at most 160 characters); unsafe excerpts are omitted. See [contract](docs/MESSAGE_PREVIEW.md).
- Removes prompts, full responses, files, credentials, tool payloads, and personal
  data before an event can enter the spool.
- Stores pending events in a bounded, owner-only SQLite spool.
- Uploads signed batches over outbound HTTPS after one-time enrollment.
- Exposes read-only `sidewisp.status` and `sidewisp.supportBundle` operator
  methods.
- Runs without an LLM, model provider, inbound port, or agent-facing tool.
- Never treats a subscription quota as agent spend or a missing price as zero cost.

The OpenClaw adapter runs as a native background service. It does not add an
agent tool and never sends commands to the observed agent. Hermes uses a
least-privileged per-user sidecar until an equivalent stable native lifecycle
is available. Codex and Claude Code use their documented command-hook
lifecycles plus an owner-only local spool worker.

## Open-source plugin and managed service

You may use this plugin personally or commercially, inspect it, modify it,
test it, and redistribute it under the
[GNU Affero General Public License v3.0](LICENSE). When a covered modified
version is conveyed, or when AGPLv3 section 13 applies, its corresponding
source must remain available under the same license.

Sending telemetry to Sidewisp's managed service requires an eligible account
and a one-time setup token. Access to that service is governed separately from
the plugin's open-source license. See [Licensing](LICENSING.md).

## OpenClaw quick start

Requirements:

- Node.js 22.22.3 or newer.
- OpenClaw 2026.7.1 or newer.
- A setup token from Sidewisp's **Connect agent** flow for managed delivery.

Install an immutable release:

```bash
openclaw plugins install git:github.com/golem-workers/sidewisp-plugin@v0.2.0 --force
openclaw plugins inspect sidewisp --runtime --json
```

Configure managed delivery:

```bash
openclaw config set plugins.entries.sidewisp.config.setupToken sw_setup_REPLACE_ME
openclaw gateway restart
openclaw gateway call sidewisp.status --json
```

The setup token is exchanged once for an installation credential and removed
from active configuration. Never commit or paste a real token into an issue,
log, or support bundle.

Expected status after enrollment:

```json
{
  "plugin": "sidewisp",
  "version": "0.2.0",
  "configured": true,
  "mode": "zero-llm"
}
```

The actual response also includes bounded spool, uploader, adapter, hook, and
health diagnostics.

See [OpenClaw usage](docs/OPENCLAW.md) for artifact verification, upgrades,
rollback, troubleshooting, and removal.

## Hermes quick start

From a verified checkout or release archive:

```bash
SIDEWISP_ENDPOINT=https://api.sidewisp.com \
HERMES_SOURCE_DIR="$HOME/hermes-agent" \
./scripts/install-hermes.sh sw_setup_REPLACE_ME
```

The installer runs without administrator privileges, exchanges the setup token
before creating the service, and never persists the token. It installs a
systemd user service on Linux or a LaunchAgent on macOS.

See [Hermes usage](docs/HERMES.md) for requirements, verification, updates,
and removal.

## Codex quick start

Requirements: Codex CLI 0.145.0 or newer and Node.js 22.22.3 or newer.

```bash
SIDEWISP_ENDPOINT=https://api.sidewisp.com \
./scripts/install-codex.sh sw_setup_REPLACE_ME
```

Restart Codex, open `/hooks`, and trust the reviewed Sidewisp hook definition.
See [Codex usage](docs/CODEX.md) for event coverage, privacy, delivery,
updates, rollback, and removal.

## Claude Code quick start

Requirements: Claude Code 2.1.218 or newer and Node.js 22.22.3 or newer.

```bash
SIDEWISP_ENDPOINT=https://api.sidewisp.com \
./scripts/install-claude-code.sh sw_setup_REPLACE_ME
```

Restart Claude Code after installation. See
[Claude Code usage](docs/CLAUDE_CODE.md) for event coverage, provider-failure
classification, privacy, updates, rollback, and removal.

## Develop locally

```bash
git clone https://github.com/golem-workers/sidewisp-plugin.git
cd sidewisp-plugin
npm test
npm run check
npm run pack:check
./scripts/verify-release.sh
```

The release verifier builds the exact tarball, installs it into an isolated
OpenClaw state directory, confirms the background service and diagnostics, and
rejects accidental agent tools or model providers.

## Documentation

- [OpenClaw installation and use](docs/OPENCLAW.md)
- [Hermes installation and use](docs/HERMES.md)
- [Codex installation and use](docs/CODEX.md)
- [Claude Code installation and use](docs/CLAUDE_CODE.md)
- [Plugin versus managed service](docs/PRODUCT_BOUNDARY.md)
- [Installation permissions](INSTALLATION_PERMISSIONS.md)
- [Compatibility and rollback](COMPATIBILITY.md)
- [E2E and canary evidence](E2E_AND_CANARY.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## License

New releases beginning with `v0.2.0` are available under the
[GNU Affero General Public License v3.0](LICENSE), SPDX identifier
`AGPL-3.0-only`.

This is an OSI-approved open-source license. Commercial use and modification
are permitted. Copyleft and corresponding-source obligations apply when
covered versions are conveyed or AGPLv3 section 13 applies. Earlier MIT
releases remain governed by the license distributed with those releases.

### Explicit endpoint transition (source candidate)

`node scripts/endpoint-transition.mjs plan /absolute/plan.json [target-origin] [source-origin]`
records the actual absolute active profile, endpoints and source fingerprints.
Default origins remain canonical staging → production. Planning does not change
bindings. Obtain explicit host approval for that exact plan, then use `begin
<plan> <confirmation> <request-id>`, `poll <plan>`, `ready <plan>`, and **separately**
`activate <plan> <confirmation>`. Use the same `OPENCLAW_STATE_DIR` and
`OPENCLAW_CONFIG_PATH` for every step; never point them at archive extraction.
Preparation may first report `existing_endpoint_mismatch` to the invitation;
transition reuses only that invitation's proof, not the source credential.

Activation requires the matched managed running Gateway and its idle suspension
fence. It stops the selected collector/manager, archives the source Sidewisp
state and config privately, activates a clean destination credential/config and
restarts the selected services. Old spool, cursors and manager journals are not
replayed with the new identity. Failed activation restores the source; an
interrupted journal requires recovery review rather than blind reactivation.
Verify both signed channels and a fresh server-accepted heartbeat afterward.
No actual production or working-agent transition is authorized by this doc.
The 0.2.88 source artifact is NOT evidence of an official published 0.2.88 release.

For automatic completion after exact host confirmation, use `connect <plan>
<confirmation> <request-id> --enqueue` and end the setup turn. Its independent
systemd job polls approval and waits for host-idle admission; no second chat
command is required. Post-approval activation errors are reportable to the app.

Before planning a cross-endpoint move, complete pinned plugin/manager maintenance
on the CURRENT endpoint with `prepare-openclaw.mjs --enqueue --update-only` and
wait for its independent terminal completion. Existing binding stays unchanged.
To report progress to a NEW invitation during that maintenance, add
`--preparation-endpoint <target-origin> --request-id <target-request-id>
--expires-at-ms <original-invitation-expiry>`;
`--endpoint` remains the CURRENT origin. The reporting endpoint is allowed only
with `--update-only` and a valid public request ID. The first `inspecting` report
precedes source inspection/runtime preparation/upgrade. A separate private
per-request proof is stored without changing the source authorization or
installation credential; no signed source credential is sent to the target.
On cross-endpoint maintenance completion a read-only, fingerprint-bound plan is
created automatically at `sidewisp-transitions/<plan-hash>/plan.json` (0600).
Both the local result and the target report become
`blocked/existing_endpoint_mismatch`; the local result records
`sourceUpdate=completed`, `bindingPreserved=true` and a structured
`nextAction.type=confirm_endpoint_transition` with source/target, planFile,
request ID, original expiry and exact plan confirmation. Completion is NOT a
successful target connection. No begin/poll or cutover is performed by update-only.

The expiry is the integer Unix epoch timestamp in milliseconds from the original
invitation, NOT `Date.now()+600000` at helper start. It is mandatory with the
reporting flag. Expired new jobs cannot enqueue. An already-running supervised
source maintenance may finish after expiry, but cannot create a target transition;
its final blocker is `fresh_invitation_required`. The invitation is never extended.

For a Telegram caller, additionally supply `--telegram-target <initiating-chat-id>`
and optionally `--telegram-account <account>` / `--telegram-thread-id <thread>`.
The worker sends a deduplicated safe source-to-target confirmation question to
that explicitly supplied route, without codes, proof or the plan confirmation
hash. A failed send is recorded as `confirmationDelivery=unavailable`, never as
consent or connection success. The old connection-reply record is not replaced.
Without an outbound route the trusted caller MUST observe `prepare-status.json`
and surface `nextAction`; enqueue returning is not a confirmation-delivery receipt.
The app uses the existing `blocked/existing_endpoint_mismatch` projection, not
an indefinite inspecting spinner: explain that the old binding is retained and
that confirmation in the agent chat is required; expiry offers a fresh invitation.

Only AFTER the user explicitly confirms the exact source-to-target change, run
under the same active profile, using values from that local nextAction:

```sh
node "<verified-candidate>/scripts/endpoint-transition.mjs" connect \
  "<planFile>" "<confirmation>" "<requestId>" \
  --expires-at-ms "<original-expiry-ms>" --enqueue
```

Generating or reading the plan hash is NOT consent. The independent confirmed
transition checks the original expiry, begins the isolated target request, polls
its existing account-approval protocol and activates only through the host idle
gate. After approval no additional setup command is needed. Neither the reporter
nor the worker automatically invokes this command before host confirmation. Without a request ID, maintenance remains silent to
invitations. This is a local candidate interface, not shipped 0.2.88 behavior.
Activation refuses a source collector that is not the target version and ready.

Native cron-result fallback reads only the bounded `task_runs` receipt projection
from the selected profile's SQLite state, including the exact native cron run
session and explicit successful delivery. It never reads task prompts or guesses
identity from response text. Startup and replacement bindings establish a new
baseline (no historical push backfill); receipt/cursor persistence is atomic in
the Sidewisp spool. Missing native receipt storage stays unsupported, not success.

### Source-review archive compatibility

Build a commit-pinned source archive with `python3 scripts/pack-source.py --ref <full-commit> --output <absolute-file.tgz>`.
This emits deterministic USTAR + gzip without Git's global PAX comment, which the strict OpenClaw installer rejects.
Keep the returned full commit and SHA-256 in the external enrollment manifest, never weaken archive admission.
Source acceptance must exercise `plugins install` from an older supported version through real `--enqueue`; a ready, same-version foreground collector does not test archive installation.

### User-invited ordinary staging → production

The explicit `--accept-staging-to-production` preparation flag authorizes only
`https://staging-api.sidewisp.com` → `https://api.sidewisp.com` for this current
profile and invitation. It replaces the separate host-confirmation exchange in
that branch only; all other transitions retain the confirmation flow above.
See [the CLI, consent, retry and recovery contract](docs/invitation-transition-contract.md).
No artifact in this source PR is an official published release.

## Reviewed fixes through MCP

Plugin0.2.91 adds an explicitly opt-in Linux OpenClaw configuration executor.
Monitoring alone remains the default. See [runtime remediation](docs/RUNTIME_REMEDIATION.md)
for supported settings, restart/rollback semantics, host consent and verification.

## Native management through MCP

Plugin0.2.97 extends the existing independent Linux manager with native agents, files, config, models, cron, sessions, plugins, repair, lifecycle and encrypted provider login. Explicit local owner opt-in and existing native authority are required. See [native management](docs/NATIVE_MANAGEMENT.md). Unit fixtures alone do not establish real Gateway acceptance.
