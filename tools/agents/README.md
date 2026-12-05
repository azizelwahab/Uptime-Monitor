# Local multi-agent development

Use Windows PowerShell from the repository root. Start with:

```powershell
ai-status
ai-doctor
ai-models
codex-native
```

Use native Codex for integration and difficult work. Assign short frontend
tasks to Antigravity and read-only checks to Claude. Run one external agent
at a time when providers share quota.

```mermaid
flowchart LR
    U[PowerShell] --> T[Team manifest or launcher]
    T --> N[Native Codex with ChatGPT sign-in]
    T --> A[Scoped free agent]
    A --> B[Ephemeral loopback credential bridge]
    B --> F[FreeLLMAPI Desktop on 127.0.0.1:31415]
    F --> K[Kilo verified free routes]
    F --> G[Google Gemini protocol only]
    T --> C[Local checkpoint or proposed snapshot]
```

## Launch commands

| Command                                                              | Mode                                                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `codex-native`                                                       | Standard Codex with existing sign-in.                                                                  |
| `codex-free --json 'Return FREE_OK.'`                                | Free Responses API with the MXC workspace and no shell network. Run in an approved isolated directory. |
| `claude-free text` or `claude-free fixture`                          | Claude Code Messages API smoke or disposable tool fixture.                                             |
| `claude-free review .\review-task.json`                              | Read-only review of approved committed paths. See `review.example.json`.                               |
| `antigravity-native`                                                 | Native interactive Google authentication, with credit fallback disabled.                               |
| `antigravity-free -Prompt 'Inspect the approved fixture.'`           | Free Gemini-compatible headless mode. Use an approved isolated directory.                              |
| `antigravity-api -ConfirmBillingDisabled -Prompt 'Reply GEMINI_OK.'` | Direct Google API with your confirmed billing-disabled project and a masked prompt.                    |
| `ai-team .\tools\agents\team.example.json`                           | Sequential free-only assignments with a per-repository lock. Review the example before running.        |
| `agent-auto .\native-task.json`                                      | Native Codex task with a local checkpoint and an optional approved free handoff.                       |
| `ai-resume 'C:\path\checkpoint.json'`                                | Resume a pending free handoff after reviewing existing changes.                                        |

To stop an active foreground task, press **Ctrl+C** in its terminal. Team
cancellation stops its current child and prevents subsequent assignments
from starting. Check the printed assignment and current worktree before
resuming. If a process was forcibly killed and left a lock, confirm that the
recorded PID and child processes are gone before removing only that stale lock.

## Routing and limits

`ai-gateway freellmapi` uses the existing dedicated profiles and is the default
for a new PowerShell session. `ai-gateway fallback` enables an independently
verified OmniRoute alternative for compatible protocols. `ai-gateway omniroute`
requires that alternative and exits if verification or key policy is missing.
Fallback applies to eligible HTTP failures before a response starts. It does
not replay an interrupted tool stream.

The OmniRoute launcher pins `orfree/openrouter/free` and uses the local
`AI-Agents-Free` credential stored with Windows user-bound encryption.
The key must allow that model alone, with combos disabled. Only a protocol
with a successful live streaming and tool-result receipt is eligible.
Run `ai-verify-omni` after setting up or changing the route. It verifies
authentication first, then tests each protocol with a synthetic fixture.

`gemini-free 'Read the approved fixture and report its result.'` runs the
pinned Gemini CLI with an isolated configuration and file tools. Use an approved
workspace without project `.env` or Gemini settings. The example team manifest
uses Gemini CLI for the frontend role on the registered frontend branch.

Desktop 0.16.60 runs the verified gateway wire implementation. An upgrade
requires rechecking exact provider-qualified dispatch before inference
continues. No launcher changes the active dashboard profile or uses Fusion.

| Use                           | Runtime routes                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex Responses               | Kilo Nemotron Ultra and Lightning. Ultra passed the live Windows editing and terminal fixture.                                                                                   |
| Claude Code Messages          | Kilo Nemotron Ultra. Lightning is the lightweight direct Messages review route.                                                                                                  |
| Antigravity Gemini            | Kilo Nemotron Ultra and Google Gemini 3.5 Flash-Lite. Both passed native Gemini tool round trips. The actual Antigravity CLI fixture passed on Kilo with bounded tool selection. |
| Google Responses and Messages | Responses produced a valid first tool call, then HTTP 429 on the result turn. Messages was deferred during shared cooldown. These routes stay out of those launchers.            |

The router tries an eligible different provider before another model from
the same provider. HTTP 429 cools the provider across processes. The client
honors model and provider cooldowns, skips routes that lack approval, and
tries one request per eligible route before returning a bounded error.
A failed stream needs a new user-approved task turn. Gateway advertisements
and catalog context windows describe capacity or metadata. Actual RPM, TPM
and RPD depend on the provider and project. Read current Google project
limits in [AI Studio](https://aistudio.google.com/rate-limit).

Kilo is allowed only for the two exact published free model IDs. Google is
allowed only for a documented free model and the sole approved default-endpoint
key slot from a project the owner confirmed has billing disabled. A local
fingerprint binds that slot without copying its key into the repository.
Replacing the key requires reapproval. Google direct and gateway traffic
share project quota when their keys belong to that project. Do not try a new
key or another model to evade a shared cooldown.

## Worktrees and handoff

Keep the main checkout for integration. The lead, independent reviewer and
frontend agent use the registered `agent/codex`, `agent/claude`, and
`agent/antigravity` worktrees. Refresh clean agent branches with an explicit
fast-forward when the next assignment needs a newer base. Preserve any
existing branch changes.

Set each team task's ID, role, mode, branch, prompt, source paths, permitted
edits and dependencies. Pin the approved revision with `baseCommit` and
set `requireChanges: true` when a proposed edit is required. A task can list the
same approved file as another read-only input. Give each editable file one
owner. A failed task blocks its declared dependants while independent tasks
continue. A team manifest never merges or pushes.

Set `freeOnly: true` to reject native dispatch. Codex Free and Antigravity
receive disposable snapshots of the approved committed files. The host handles
Git, dependency installation and tests. Review proposed snapshot changes and
apply them to the assigned worktree before starting a downstream assignment
that needs those edits. Dependencies control order and failure propagation.
Claude reviews selected committed files in read-only mode.

The team prints its checkpoint path on launch. To resume with the original
manifest, run `ai-team .\tools\agents\team.example.json --resume 'C:\path\checkpoint.json'`.
Completed assignments are reused while their registered branch base and
snapshot are available. Inspect any partial snapshot before retrying a failed
assignment. Use `ai-resume` for a pending handoff created by `agent-auto`.

For native-to-free continuation, supply a local JSON task with
`nativePrompt`, a separate `freePrompt`, and
`approvedForExternalInference: true`. Leave out the last two fields for a
native-only run. Only a recognized native usage-limit error starts the
handoff. A generic 429 or application failure leaves a checkpoint. The
native transcript stays local. Before resuming, verify completed changes,
update the approved pending prompt and avoid replaying non-idempotent steps.

## Security and troubleshooting

Agents receive only short-lived loopback bridge tokens. The unified gateway
key stays inside the bridge. Direct Google keys are supplied to the relay
through a private pipe. Native Google settings, Codex login, and Claude
login remain independent. Check exact source paths and prompts for protected
data even when automated credential-pattern checks pass.

Use PowerShell commands in Windows fixtures. Antigravity file tools require
absolute paths. Its terminal sandbox can forbid filesystem writes even when
the workspace file tools can edit files. Verify command stdout and exit
status instead of having a terminal test create a proof file. The disposable
fixture can opt into the exact `node regression.js` command with
`-AllowRegressionCommand`. Keep other commands behind approval.

Use `ai-doctor` to identify stale installed copies, missing executables, or
invalid worktrees. Use `ai-models` and `ai-status` to check observed routes
and cooldowns before retrying. Build and test one stack at a time on this
16 GB host. Use focused agent tasks and short output, with one full test
suite running at a time.

## Local installation and rollback

The all-hosts Windows PowerShell profile dot-sources
`%LOCALAPPDATA%\UptimeMonitorAgentTools\launchers.ps1`. It preserves the
user PATH and finds the signed Antigravity executable under `.gemini\bin`.
The installed script directory holds the same agent JavaScript and JSON files
as this repository and the pinned Zod dependency. Copy reviewed updates there
after local tests pass. Keep the profile line pointed at the installed copy,
outside agent-writable worktrees.

`node tools/agents/setup-profiles.js` provisions dedicated Kilo profiles on
this compatible installation. After confirming that the existing Google
credential is the sole configured Google slot and its project has Cloud
Billing disabled, use
`node tools/agents/setup-profiles.js --confirm-google-free-project`. The
setup preserves existing profiles and does not choose a new active profile.
A catalog model still needs protocol-specific live verification before it
can appear in the runtime registry.

For rollback, restore the launcher and supporting JavaScript files from the
protected local recovery backup. Leave native authentication files alone.
The gateway's user settings and existing conversation histories are not
required for rollback.
