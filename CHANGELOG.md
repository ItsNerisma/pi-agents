# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.3.0] - 2026-11-30

### Added

- `delegate` accepts an optional `effort` (`low`, `medium`, `high`) that runs the target on a cost/quality tier configured in `pi-agents.json` under `delegateEfforts`.
- `delegateEfforts` maps each tier to a model and an optional `thinkingLevel`; a tier may set either field, and the other is inherited from the agent frontmatter or the calling session.
- Workspace effort tiers override global ones tier by tier, with `null` disabling every tier or a single one.
- `delegate` guidelines explain how to choose a tier by task difficulty: mechanical work for `low`, ordinary bounded work for `medium`, and ambiguous, multi-file, or high-stakes work for `high`.
- `delegate background=true` returns a job id immediately and keeps the run in a session job registry; `delegate_wait` returns the cached result, and `delegate_status` inspects jobs without blocking.
- Background jobs send a follow-up message when they finish, and the guidelines require `delegate_wait` before the result is used.
- Agents with `delegate:` receive `delegate_wait` and `delegate_status` automatically.

### Changed

- Effort tiers apply to named agents too, overriding their frontmatter model and thinking level for that run.
- An unknown effort tier or a tier model that cannot be resolved refuses the delegation instead of silently inheriting the parent model.
- Background delegations are capped at 3 concurrent jobs and aborted on session shutdown; blocking delegation remains the default.

### Fixed

- `delegate` registers its prompt guidelines as a static array. The previous lazy getter was ignored by pi, so the agent list and effort guidance never reached the system prompt.
- Refused delegation calls now return `isError: true`, so the UI marks them as failures instead of successful empty results.

## [2.2.0] - 2026-11-29

### Added

- `delegateTimeoutMs` in `pi-agents.json` sets the wall-clock cap of a delegated run, per workspace then globally, with `null` resetting a workspace to the default.
- Delegated runs are persisted as child sessions: the sub-session is written next to the caller's session file, appears under its parent in `pi --resume`, and reopens with `pi --session <id>`.
- `delegate` failure results carry the error, the sub-session id, and the work the sub-agent completed before failing (rate limit, timeout, cancellation) instead of a bare `FAILED`.

### Changed

- The delegation timeout goes from a hardcoded 10 minutes to a configurable 20-minute default.
- A failed delegation now reports `exitCode: 1`; it previously kept `0` while setting `errorMessage`.
- A cancelled or timed-out delegation returns its partial transcript instead of throwing, so the tool result keeps its details.

### Fixed

- Delegation resolves the target model in the calling session and passes the resolved model down. A declared `model:` that cannot be resolved now refuses the delegation with an explicit message, instead of silently leaving the sub-agent on the session's default model — which sent every sub-agent of an `openai-codex-fast` session to `opencode-go` and into its rate limit.
- Sub-sessions bind their extensions, so `session_start` fires for them. A provider that needs per-session setup from its extension (for example `openai-codex-fast`) now works inside a delegated run instead of answering `session is not initialized`.

## [2.1.0] - 2026-11-22

### Added

- Agent-less delegation: `delegate` accepts an omitted `agent` and runs the task in a generic `subagent` that inherits the session's model, thinking level, authentication, and effective tool set, while keeping pi's default system prompt. The reserved `self` entry in an agent's `delegate:` allow-list permits it.
- `requiresTools` frontmatter field: activation is refused when a tool the agent cannot work without is not registered, with the install command that provides it.

### Changed

- `agent-architect-web`, `planner`, and `agent-skill-creator` now use the single `web_explore` tool from `pi-web-agent` instead of the three `pi-web-access` tools, so external research needs one extension instead of a search-then-fetch round trip.
- The activation guard is driven by `requiresTools` data instead of a hardcoded agent name.
- `agent_validate` reports `requiresTools` in its normalized output.

## [2.0.0] - 2026-08-09

### Added

- Adaptive read-only planning and explicit approval for non-trivial `agent-pi-engineer` work, with durable decisions and validation mapped before implementation.
- Responsibility-based architecture, strict TypeScript, Prettier, and focused Node tests as the default quality baseline for new standalone extension packages.

### Changed

- Expanded `agent-pi-engineer` from tools and commands to the full Pi extension lifecycle, including events, UI, state, packaging, security, and mode-aware behavior.
- Replaced systematic project scaffolding with proportional profiles for local extensions, existing projects, and standalone packages.
- Raised the minimum supported `@earendil-works/pi-coding-agent` version from 0.80.8 to 0.82.1 (breaking).

## [1.4.0] - 2026-08-07

### Added

- Workspace-scoped default agents via `/agent-default --workspace`.

### Changed

- Injecter automatiquement les `promptGuidelines` des outils actifs dans le prompt des agents, sans recopier leur liste.

## [1.3.2] - 2026-07-29

### Fixed

- Agent thinking level overwritten by global default when switching model: `applyAgent` now sets thinking level after `set_model` so the agent's declared level always wins.

## [1.3.1] - 2026-07-28

### Added

- Prettier formatting with `npm run lint` / `npm run format` scripts and a pre-commit hook (`lint` → `typecheck` → `test`).
- `AGENTS.md` with gitmoji conventions, version bump criteria, and changelog process.

### Fixed

- Missing `result` property on `StreamEntry` tool type, causing `tsc --noEmit` to fail.

## [1.3.0] - 2026-07-28

### Added

- Bundled `planner`, `code-explorer`, and `builder` agents. They inherit the active model and thinking level; `planner` delegates targeted code harvesting only to `code-explorer`.

## [1.2.0] - 2026-07-28

### Added

- Progressive transcript in `AgentProgress.transcript`: built from real text
  deltas and tool events, skipping thinking entirely. Uses `[…]`/`✓`/`✗`
  markers for pending/resolved/failed tools, updated live.

### Changed

- `delegate` sends the full transcript as `content` on each progress update
  instead of only the latest action.
- TUI `renderResult` reads `content` directly for live display, no longer
  depends on `details.actions`.

## [1.1.0] - 2026-07-21

### Added

- `delegate:` frontmatter field: list of agent names this agent may delegate to.
  The `delegate` tool is injected automatically (de-duplicated if already in
  `tools:`), and allowed targets are enforced at execution time.
- `<available_delegates>` XML section in composed prompts, listing each allowed
  agent's name and description so the model knows when to delegate.
- `agent_validate` checks that every delegate name resolves to a discoverable
  agent and reports `unknown_delegate` errors.

### Changed

- Effective tool list is now computed by a single helper (`resolveTools`) shared
  by activation, the hook guard, and the tools UI, ensuring `delegate` is
  present exactly once when configured.
- README and inline comments no longer describe delegation as a subprocess; it
  runs in an in-process SDK session via `createAgentSession`.

## [1.0.3] - 2026-07-21

### Changed

- README : bannière ASCII centrée, tagline et badges centrés, titre Markdown restauré.
- `agent-pi-engineer` : règles README mises à jour (centrage, `-w 120`, LICENSE obligatoire).

## [1.0.2] - 2026-07-20

### Added

- Bundled `agent-pi-engineer` for creating or modifying Pi extensions that expose tools or commands.
- `bundled` scope for `agent_validate`, validating uppercase bundled-agent filenames.

### Changed

- `agent-pi-engineer` replaces `agent-tool-creator`.
- `agent-architect` and `agent-architect-web` can run local shell checks with `bash`.
- `agent-skill-creator` uses the built-in `find` and `grep` tools.

## [1.0.1] - 2026-07-20

### Added

- Optional `agent-architect-web`, which requires `pi-web-access` for external research.
- Explicit activation error with installation and reload instructions when `pi-web-access` is unavailable.

### Changed

- `agent-architect` now works offline and validates agent definitions written directly to their final paths.

### Removed

- The `agent_save` tool and its staged agent-save workflow.

## [1.0.0] - 2026-07-19

### Added

- System-agent discovery directly from the installed `pi-agents` package.
- Grouped agent selector sections for project-local, global and system agents.

### Changed

- Agent precedence is now project-local, then global, then system.
- Successfully saved and verified agent and skill drafts are removed.
- Documented `Alt+A` as the agent-selector shortcut.

### Removed

- Post-install export of bundled agents into the global pi agent directory.
- Bundled-agent installation script and its obsolete test.

## [0.2.0] - 2026-07-18

### Added

- Bundled `agent-architect`, automatically deployed during installation with
  pi's configured default provider/model.
- Existing `agent-architect.md` files are backed up as `agent-architect-old`
  before deployment.
- Deterministic architect tools for capability discovery, validation and safe
  agent saving.

## [0.1.4] - 2026-07-18

### Added

- `skills:` frontmatter field: allow-list of skill names advertised in the
  agent's composed system prompt.
- `/agent-prompt [first]` command to inspect the system prompt actually sent
  (post-rewrite), dumped to `~/.pi/last-system-prompt.md`. Displayed as a
  scrollable chat message (filtered out of the LLM context), not a modal.
- `/agent-tools` command to inspect the tools actually sent to the provider on
  the last request, captured after the allow-list guard runs.

### Changed

- Project-local skills are always added to an agent's frontmatter `skills:`
  selection and de-duplicated by name.
- Agent system prompts (agent mode and delegation) are now composed with the
  skills allow-list, pi's `contextFiles`, an environment block and the current
  date instead of using the raw `.md` body.
- `delegate` now passes the composed prompt natively via `pi --system-prompt`
  instead of writing it to a temporary file.

## [0.1.2] - 2026-07-03

### Fixed

- Tool allow-list (`tools:` frontmatter) is now enforced in `before_agent_start`
  by re-applying it on `state.tools` after context-mode's `before_agent_start`
  handler has injected the `ctx_*` family. This makes the filtering work for
  **all** providers, including custom `streamSimple` transports (e.g.
  pi-anthropic-oauth) that bypass the `before_provider_request` hook.
- `/agent-tools` now records and shows the final tool list for every provider,
  not only those that fire `before_provider_request`.

### Changed

- `before_provider_request` hook repositioned as a defense-in-depth safety net;
  the primary filtering point is now `before_agent_start`.

## [0.1.1] - 2025-07-17

### Fixed

- Removed deprecated `outputFormat` field from frontmatter example in README.


## [0.1.0] - 2025-07-15

### Added

- Initial release: `delegate` tool, `/agent` and `/agent-list` commands, `before_agent_start` hook, `Alt+A` shortcut.
- Agent discovery from `.pi/agents/*.md` (project) and `~/.pi/agent/agents/*.md` (global).
