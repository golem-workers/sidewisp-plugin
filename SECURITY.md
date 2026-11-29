# Security policy

## Supported versions

Security fixes are provided for the latest signed release. Older versions may
receive a fix when the affected contract is still supported, but users should
upgrade to the latest release unless release notes say otherwise.

## Report a vulnerability

Use GitHub's private vulnerability reporting flow:

<https://github.com/golem-workers/sidewisp-plugin/security/advisories/new>

Do not open a public issue for a vulnerability. Include:

- affected plugin and runtime versions;
- operating system and installation mode;
- minimal reproduction steps;
- impact and known exposure;
- a redacted support bundle when useful.

Do not include setup tokens, installation secrets, prompts, responses, tool
payloads, personal data, or full spool databases.

## Security boundary

The collector is outbound-only, zero-LLM, and unable to control the observed
agent. Telemetry is metadata-only except the explicitly bounded `messagePreview`
contract described in docs/MESSAGE_PREVIEW.md. Changes that add model calls, inbound listeners,
agent-facing tools, broad filesystem access, content collection, or autonomous
remediation require a new threat model and explicit review.

Codex and Claude Code hook inputs contain sensitive content fields. Adapters
must use explicit scalar allowlists and must not serialize `prompt`,
`transcript_path`, `last_assistant_message`, `tool_input`, `tool_response`,
provider error text, or arbitrary hook fields. Hook failures must exit without
blocking or steering the observed runtime.

## Opt-in runtime remediation (0.2.91)

The default observer remains outbound-only and does not execute fixes. Setting
`plugins.entries.sidewisp.config.remoteRemediation: true` enables a separate
signed outbound poll/confirm/result runner for `runtime_config_patch_v1` only.
The supported numeric fields are listed in docs/RUNTIME_REMEDIATION.md. This
capability changes runtime settings and requests a gateway restart. It requires
a new explicit MCP `remediations.host.execute` grant plus reviewed action
approval. It does not execute prompts, shell commands, provider calls or edits
to credentials, networking, plugins, permissions or arbitrary files. An existing
local Gateway credential may be used only for a loopback read-only Hello to
verify the kernel bootId; it is never exposed, persisted, or sent to Sidewisp.
Rejected auth, missing identity support and TLS are not bypassed.

A durable journal and touched-field backup stay owner-only on the host. The
server trusts the bound host credential's typed result, not an AI claim. Neither
config verification nor an ACK proves that the original incident has resolved.
The runtime must be reloaded and both persisted and active values checked. A
rollback conflicts rather than overwriting later manual changes. Revoked access
blocks unconfirmed dispatch; an already applied change still needs an accurate
result, not silent deletion of its history.
