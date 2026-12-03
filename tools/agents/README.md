# Local agent tooling

Run Codex from the repository root. To delegate from the same root, run:

```powershell
codex
# In a second terminal, delegate from the repository root.
node tools/agents/orchestrator.js text
node tools/agents/orchestrator.js fixture
node tools/agents/orchestrator.js review tools/agents/review.example.json
```

The Windows setup was built for FreeLLMAPI Desktop 0.16.60 at `http://127.0.0.1:31415` and Claude Code 2.1.335. The installed desktop launcher is interactive. The project bridge supports non-interactive work and pins every inference request to a checked, dedicated free profile. It reads only the unified key from the local FreeLLMAPI database and retains it in memory. Claude Code receives an ephemeral loopback credential; the bridge forwards the unified credential only to the gateway. Claude sign-in and global settings are preserved.

On a compatible installation, `node tools/agents/setup-profiles.js` creates named Kilo-only profiles transactionally without selecting them globally. Existing profiles are preserved. Delete only the dedicated `codex-free-*` profiles in FreeLLMAPI to reverse the setup. If its SQLite schema changes, recheck the gateway implementation before provisioning. Make a separate copy of the example configuration to use another loopback port or one of the named profiles. The current command format is `review <task.json> [config.json]`.

A review sends selected committed source to the upstream provider. The bridge is local and inference is external. Audit the exact committed paths before delegation, especially in a private repository. The path and credential-pattern checks provide a second layer. Only the explicitly named Kilo `:free` models are eligible. Reviews use bounded sequential batches. The example config uses Ultra through Claude Code for tool tests and Lightning through the Messages API for repository review. To try Claude Code first on a reviewer task, set `reviewMode` to `auto` and `reviewProfile` to `codex-free-ultra` in a separate config. The gateway may time out on this route.

The fixture command is the only mode with file mutation and command permissions. Its context consists of synthetic files in a disposable directory. Ordinary reviews disable built-in tools and hand back proposed changes as reviewed text. Never automatically execute a returned command or apply an agent's patch. See the [task and worktree protocol](../../docs/agents/AGENT_PROTOCOL.md).

## Windows launchers

Open a new PowerShell terminal. The PowerShell profile loads an installed copy
of the launchers from `%LOCALAPPDATA%\UptimeMonitorAgentTools`. The working
directory remains the project you opened.

```powershell
codex-native
codex-free --json 'Review or work on the approved files in this isolated workspace.'
claude-free text
claude-free fixture
claude-free review .\path\to\review-task.json
agent-auto .\path\to\agent-task.json
agent-auto --resume-free 'C:\path\printed\by\agent-auto\checkpoint.json'
```

Run `codex-free` inside a dedicated worktree or disposable directory containing
only material approved for external inference. Keep credentials, personal
data, untracked `.env` files and sensitive fixtures outside it. The launcher
uses Codex's Responses custom provider, a fresh Codex home, an ephemeral
loopback bridge credential and explicit MXC workspace permissions. Native
configuration, credentials and session history remain separate. If MXC is
unavailable, the launcher fails with the sandbox error. For Node commands in
the restricted workspace, use `node --preserve-symlinks
--preserve-symlinks-main regression.js` if Node cannot resolve the filesystem
root. Use `--output-schema FILE` before the prompt for structured Codex output.
The launcher caps context at 128,000 tokens for both routes. Keep the task
focused and use a fresh task checkpoint when context grows. If a linked
worktree's Git metadata is outside the approved workspace, run Git from the
native session and provide an approved summary of completed work.

`codex-free` tries the Kilo Ultra route followed by the Kilo Lightning route
for retryable HTTP failures and explicit pre-stream tool incompatibility.
Each route receives at most one attempt per request. The bridge uses gateway
cooldown records and honors Retry-After for the life of the process. Both
models share one provider and may become unavailable together. If every route
is cooling down, the launcher returns an error and reports the earliest
locally known retry delay. A stream that has already started or an invalid
model-generated tool call requires a new task turn.

For the supervisor, store a small local task file outside the free workspace
when the native prompt is private. The free workspace and the separate
`freePrompt` must both be suitable for external inference before enabling
handoff. Omit the two free fields for a native-only run.

```json
{
  "nativePrompt": "Inspect the current diff, implement the pending behavior, and run the existing tests.",
  "approvedForExternalInference": true,
  "freePrompt": "Inspect the current files and tests. Verify completed work, then fix the remaining behavior and run its regression test."
}
```

The supervisor runs a native CLI session using ChatGPT login. On a recognized
native usage-limit error it records the native session ID and working
directory, preserves edits in place, and starts a separate free run using
the approved handoff. A generic HTTP 429 alone does not trigger an external
handoff. If free work cannot finish, the printed checkpoint can be resumed
from the original working directory. Native transcripts are never copied
into the free run. To resume the native conversation separately, use
`codex-native exec resume SESSION_ID 'Continue the pending task.'`.
Keep the printed checkpoint and task file until the work is complete.

For another Windows machine, copy these launcher sources and
`config.example.json` to a directory outside projects that agents can write.
Install the project's pinned Zod dependency there and dot-source
`launchers.ps1` from your PowerShell profile. Verify MXC with the
[Windows sandbox probe](https://learn.chatgpt.com/docs/windows/windows-sandbox)
and run the localhost FreeLLMAPI profile setup before launching. To undo the
installation, restore the timestamped PowerShell profile backup.

## Provider diversification

The router tries the first eligible model from each approved provider before a
second model from any one provider. A 429 cools the whole provider. Responses
and Messages share a local cooldown database under `%LOCALAPPDATA%`, and
the bridge also honors FreeLLMAPI's model cooldowns. Transient 502, 503 and 504
errors cool the model for the current process.

The verified inference allowlist currently contains Kilo only. A healthy
Google credential or a Gemini catalog entry does not establish that the
credential belongs to a billing-disabled project or that both gateway
protocols handle its tools correctly.

1. Check the intended project in Google AI Studio. Confirm it is on the Free
   tier with Cloud Billing disabled, and read the active limits in AI Studio.
2. Reuse the existing FreeLLMAPI Google credential when it is for that
   project. For a replacement, enter it in the FreeLLMAPI Desktop Keys panel
   on localhost. Keep it out of chat, command arguments and config files.
3. Before enrolling a Gemini route, test a dedicated single-model profile
   with synthetic prompts. Require tool-call and tool-result round trips on
   each endpoint to be enabled, verify the actual route in gateway analytics,
   and repeat the coding fixture. Keep paid projects out of the allowlist.

`agent-auto --claude-review .\review-task.json` runs the established scoped
Claude review directly. It uses approved committed paths and cannot act as an
automatic continuation of a Codex editing task.

`antigravity-api -Check` reports the installed Antigravity CLI version.
On a version that supports Gemini API key authentication, configure
`modelProvider` as `gemini` per Google's documentation. The launcher leaves
those settings alone. With a billing-disabled project,
`antigravity-api -ConfirmBillingDisabled` requests the API key through a
masked local prompt and passes it to the child process. It selects Flash-Lite
in plan mode and requests the terminal sandbox. Keep this mode out of
automated fallback until the installed version, model and sandbox are
verified on the device.

- [Google AI Studio active limits](https://aistudio.google.com/rate-limit)
- [Antigravity Gemini API key authentication](https://antigravity.google/docs/install)
