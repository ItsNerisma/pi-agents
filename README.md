# @nerisma/pi-agents

<div align="center"><pre>
██████╗ ██╗       █████╗  ██████╗ ███████╗███╗   ██╗████████╗███████╗
██╔══██╗██║      ██╔══██╗██╔════╝ ██╔════╝████╗  ██║╚══██╔══╝██╔════╝
██████╔╝██║█████╗███████║██║  ███╗█████╗  ██╔██╗ ██║   ██║   ███████╗
██╔═══╝ ██║╚════╝██╔══██║██║   ██║██╔══╝  ██║╚██╗██║   ██║   ╚════██║
██║     ██║      ██║  ██║╚██████╔╝███████╗██║ ╚████║   ██║   ███████║
╚═╝     ╚═╝      ╚═╝  ╚═╝ ╚═════╝ ╚══════╝╚═╝  ╚═══╝   ╚═╝   ╚══════╝
                                                                     
</pre></div>

<div align="center">

> A specialized-agent system for [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent).

</div>

`pi-agents` lets you switch from a general coding assistant to a focused role with a dedicated prompt, a least-privilege tool set, optional skills, and an appropriate model. It also provides safe workflows for creating agents and Pi extensions, authoring Agent Skills, and reviewing persisted sessions with evidence-based recommendations.

## What you get

| System agent | Use it when you want to… |
|---|---|
| `agent-architect` | Decide whether a need calls for a prompt, skill, tool, or agent, then create an agent when justified — no web access required. |
| `agent-architect-web` | Same role, with web research when external or unstable information matters; requires the `web_explore` tool. |
| `agent-skill-creator` | Compare existing public skills, create or adapt a standards-compliant skill, and install it safely. |
| `agent-pi-engineer` | Design, create, or modify maintainable Pi extensions — tools, commands, events, UI, or packages — with adaptive planning and targeted validation. |
| `agent-session-reviewer` | Audit a session, including decision quality, tool usage, missed parallelism, and opportunities for agents, skills, or tools. |
| `planner` | Explore a change in read-only mode and produce an implementation plan; delegates targeted code harvesting when entry points are unknown. |
| `code-explorer` | Harvest relevant files, symbols, line ranges, and snippets through a read-only funnel for an agent that will reason from them. |
| `builder` | Execute an established implementation plan, validate it, and create a focused local commit. |

The extension supports two execution modes:

- **Agent mode** replaces the current system prompt and enforces the selected agent's tool allow-list before the request reaches the model.
- **Delegation** runs a specialized agent in an isolated in-process session, returning its result with usage and cost metrics.

## Philosophy

`pi-agents` is built on four principles drawn from how the agents themselves operate:

- **Least invention.** Before creating an agent, skill, or tool, first check whether an existing capability, a one-off prompt, or a native pi feature already covers the need. The architect agents enforce this explicitly.
- **Least privilege.** Each agent declares only the tools it actually needs. While an agent is active, the allow-list is reapplied before every provider request, including tools injected by other extensions.
- **Bounded delegation.** A delegated task runs in an isolated session with its own prompt, tools, and model. The main agent keeps its role and context; the sub-agent returns a targeted result with usage metrics.
- **Evidence over opinion.** Session reviews use persisted traces, branch relationships, and tool-level metrics. Recommendations cite concrete occurrences, not general trends.

## Install

Requires **Pi ≥ 0.82.1**.

```bash
pi install npm:@nerisma/pi-agents
```

The eight system agents remain in the installed `pi-agents` package and are read when agents are discovered. They are not copied into `~/.pi/agent/agents/`. Project agents override global agents with the same name, and global agents override system agents.

Reload pi after installation so its extensions and system agents are discovered:

```text
/reload
```

> Upgrading from an earlier release? Remove the previously exported agent files from `~/.pi/agent/agents/` if you want to use the system versions. Keep any file you intentionally customized: global definitions override system agents. The legacy `tool-creator.md` alias can also be removed when no longer needed.

## Quick start

Open the agent selector with `/agent` or `Alt+A`:

```text
/agent
```

The selector groups available agents as project-local, global, then system agents. Empty sections are omitted.

Or activate a role directly:

```text
/agent agent-architect
/agent agent-architect-web
/agent agent-skill-creator
/agent agent-pi-engineer
/agent agent-session-reviewer
/agent planner
/agent code-explorer
/agent builder
```

Return to the normal pi prompt with:

```text
/agent off
```

### Create an agent

```text
/agent agent-architect
Create a project-local agent that reviews database migrations without modifying files.
```

The architect first checks existing capabilities and challenges whether a new agent is needed. If it is, it proposes the prompt, permissions, scope, and final path before writing it. It then validates the saved file and corrects it only if validation fails.

### Choose an architect

`agent-architect` is the offline default. It works with pi alone, including when `pi-fff` replaces pi's native `find` and `grep` tools.

Use `agent-architect-web` only when research on external or unstable information is needed. Install the extension that provides `web_explore`, then reload pi:

```bash
pi install npm:@demigodmode/pi-web-agent
```

```text
/reload
```

Its frontmatter declares `requiresTools: [web_explore]`. When that tool is not registered, activation is refused with the missing tool and its install command, so the agent never answers from memory while its prompt claims it verified externally.

### Create or reuse a skill

```text
/agent agent-skill-creator
I want a project skill for preparing safe PostgreSQL migration plans.
```

The skill creator:

1. clarifies triggers, inputs, outputs, scope, and success criteria;
2. checks loaded skills and searches public sources for close matches;
3. compares reuse, adaptation, and creation, including maintenance, license, dependencies, security, and portability;
4. proposes the exact `SKILL.md`, references, scripts, and assets that are actually needed;
5. writes to a non-discovered draft directory;
6. validates scripts and resources;
7. displays the complete change and asks before installing it.

Project skills are installed under `.pi/skills/<name>/`; global skills go under `~/.pi/agent/skills/<name>/`. Downloading or cloning a public skill and installing dependencies require separate confirmation. External skills and their scripts are treated as untrusted code and reviewed before installation.

### Create or modify a Pi extension

```text
/agent agent-pi-engineer
Add a tool that extracts the schema version from this project's migration files to the nearest project extension.
```

The engineer infers the appropriate target, explores the installed Pi version and local contracts, and requires an approved implementation plan for non-trivial work. It reuses host tooling for local extensions; new standalone packages default to responsibility-based modules, strict TypeScript, Prettier, and focused Node tests where behavior warrants them. Durable architecture, compatibility, state, and security decisions are made explicit instead of being hidden in scaffolding.

### Review a session

```text
/agent agent-session-reviewer
Review the latest session for agent-pi-engineer.
```

The reviewer follows persisted branch relationships instead of treating JSONL as a flat log. It evaluates results, permissions, decision quality, validation, repeated Bash work, context usage, and calls that could safely have run in parallel. Recommendations require session evidence; a single occurrence is not presented as a general trend.

## Safety model

Agent definitions declare their tools explicitly. While an agent is active, pi-agents reapplies that allow-list to the request sent to the provider, including tools injected by other extensions.

Agent creation writes the approved definition directly to its final path, then validates it and corrects only validation errors. Skill creation keeps its staged-save workflow because it manages a directory and preserves existing resources omitted from its draft.

## Everyday commands

| Command | Purpose |
|---|---|
| `/agent` | Open the agent selector (`Alt+A` also works). |
| `/agent <name>` | Activate an agent. |
| `/agent off` | Restore the original prompt, tools, model, and thinking level. |
| `/agent-list` | List discovered agents. |
| `/agent-prompt [first]` | Inspect the effective prompt sent for the active agent. |
| `/agent-tools` | Inspect the effective tool list sent to the provider. |
| `/agent-default <name>` | Configure the global agent auto-activated at the next pi start. |
| `/agent-default off` | Clear the global default agent. |
| `/agent-default --workspace <name>` | Configure the current workspace's default agent. |
| `/agent-default --workspace off` | Disable the workspace default and mask the global one. |
| `/agent-default --workspace clear` | Remove the workspace override and inherit the global default. |

Workspace defaults are stored in `<workspace>/.pi/pi-agents.json`. `PI_DEFAULT_AGENT` overrides both workspace and global defaults when set.

## Delegation

The `delegate` tool runs a focused task in an isolated in-process session:

```text
delegate agent=<name> task=<task with all required context>
delegate agent=<name> effort=<low|medium|high> task=<task with all required context>
delegate effort=<low|medium|high> task=<task with all required context>
delegate task=<task with all required context>
```

With `agent`, the sub-agent runs in an isolated SDK session with its own composed prompt, tools, model, and thinking level. Output is streamed back with token, cost, duration, and tool-call metrics. Delegation is useful when the main agent should keep its role or context while a specialist handles a bounded subtask. The bundled `planner` delegates only to `code-explorer`, which returns targeted code excerpts rather than an implementation analysis.

Without `agent`, the task runs in a generic sub-agent named `subagent`. It inherits your session's model, thinking level, authentication, and effective tool set (minus `delegate`, which no sub-session has), and keeps pi's default system prompt plus the delegation notice. Use it to hand off a bounded task — a long exploration, a self-contained piece of work — when no specialized agent fits, or when you ask for a delegation without naming one. It is not a clone of the calling session: it does not inherit the active agent's system prompt.

### Effort tiers

Pass `effort=<low|medium|high>` to run a delegation on one of three cost/quality tiers you define. The calling agent picks the tier; you choose the model and reasoning level behind each one:

```json
{
  "delegateEfforts": {
    "low": { "model": "provider/fast", "thinkingLevel": "low" },
    "medium": "provider/balanced",
    "high": { "model": "provider/deep", "thinkingLevel": "high" }
  }
}
```

`low`, `medium`, and `high` are the only tier names. A tier accepts a model spec string as shorthand, or an object with `model` and/or `thinkingLevel`. A tier that sets only one of them keeps the target's other value: the agent's frontmatter, or your session's setting for a generic sub-agent. Without `effort`, delegation behaves exactly as before.

Tiers apply to named agents too. `delegate agent=planner effort=low task=...` runs the planner's prompt and tools on the low tier, which is useful when the task does not need the model configured in the agent's frontmatter.

#### How the calling agent chooses

The tier names are the only shared vocabulary between you and the model, so `delegate`'s guidelines anchor them to task difficulty rather than prompt length:

- `low` — mechanical, fully specified work with a checkable result: locate, extract, list, rename, format, a trivial edit.
- `medium` — ordinary bounded work: targeted bug fix, small refactor, single-file change, focused test, moderate analysis. The default when unsure.
- `high` — ambiguous or open-ended work: multi-file change, design, deep debugging, high-stakes review, synthesis across sources, or a cheaper attempt that failed.

The model can still choose badly; the tier it picked appears in the tool call (`[high]`) and in the result's `effort:` metric, so you can correct it or adjust the tier mapping.

### Background delegations

By default `delegate` waits for the sub-agent and returns its result. Add `background=true` when the work is independent and the main agent can continue without it:

```text
delegate background=true agent=code-explorer effort=low task=...
```

The call returns immediately with a job id and `status: "running"`. The result stays in the session's job registry; it is never assumed or injected silently. The agent can:

- continue with other work;
- inspect jobs without blocking with `delegate_status`;
- wait for one with `delegate_wait jobId=<id>`, or join every pending job with `delegate_wait all=true`.

When a background job finishes, pi-agents sends a session message: the result is ready and the job id to pass to `delegate_wait`. The message uses `followUp`, so it waits for the agent's current work; if the session is idle, it starts a new turn.

Safety rules:

- The default remains blocking. Use `background=true` only when the next step does not depend on the result.
- A background delegation has no result until `delegate_wait` returns it. The guidelines tell the model to call it before using the output.
- `delegate_wait` is idempotent: a late or repeated call returns the cached result.
- Agents with `delegate:` in their frontmatter get `delegate_wait` and `delegate_status` automatically, alongside `delegate`.
- At most 3 background jobs run at once; a fourth call is refused with an instruction to wait or use blocking mode.
- Up to 20 jobs stay cached for the session. Eviction prefers results that were already consumed.
- Jobs are aborted and their cached results dropped on `/reload`, quit, or session shutdown. The 20-minute delegation timeout still applies.

Background delegation is not the same as parallel tool calls: parallel calls still hold the assistant turn until every result returns, while a background job lets the model decide what to do next.

Precedence:

- `<workspace>/.pi/pi-agents.json` overrides `~/.pi/pi-agents.json`, tier by tier.
- `"delegateEfforts": null` in the workspace disables every tier; `"high": null` disables only that tier.
- An invalid tier is ignored, so the next source applies. A tier with a valid `model` but an unknown `thinkingLevel` keeps the model and inherits the thinking level.

An `effort` naming a tier that is not configured, or a tier whose model cannot be resolved in your session, refuses the delegation with an explicit message instead of silently running on the parent model.

Delegation targets are authoritative. When the active agent declares `delegate:`, the tool refuses every target outside that list, including the generic sub-agent. Add the reserved `self` entry to allow it:

```yaml
delegate: self, code-explorer
```

`self` is reserved: `agent_validate` rejects an agent named `self`, and passing `agent: "self"` asks for the generic sub-agent.

### Sub-sessions stay readable

Each delegation is written to the session store next to your own session, with the caller recorded as its parent. `pi --resume` shows it under that parent, and `pi --session <id>` reopens it, so a sub-agent's full transcript does not disappear with the tool call.

This matters on failure. A rate-limited, timed-out, or cancelled sub-agent returns the error, the sub-session id, and the work it had already completed, instead of a bare `FAILED`:

```text
FAILED: subagent — 429: {"type":"rate_limit_error","message":"Rate limit exceeded. Please try again later."}
Sub-session kept: ~/.pi/agent/sessions/<project>/<date>_<id>.jsonl
Reopen it with: pi --session <id>

Work done before the failure:
  [OK] bash | find . -maxdepth 2 -type f
...
```

### Timeout

A delegated run is capped at **20 minutes** of wall-clock time. Past that, the sub-agent is aborted and returns what it had done so far, plus its sub-session id.

The cap is set in `pi-agents.json`, next to `defaultAgent`:

```json
{
  "delegateTimeoutMs": 1200000
}
```

- `<workspace>/.pi/pi-agents.json` wins over `~/.pi/pi-agents.json`.
- `"delegateTimeoutMs": null` in the workspace file resets that workspace to the 20-minute default instead of inheriting the global value.
- A value that is not a positive finite number is ignored (the next source applies), so a typo never silently removes the cap.
- It is a cap on the whole run, not an inactivity watchdog: a sub-agent that keeps making slow progress still hits it.

### Models are resolved before the sub-session starts

The target model — from the agent frontmatter or the selected effort tier — is resolved against your session and handed down as a resolved model. A declared `model:` or `delegateEfforts.<level>.model` that cannot be resolved refuses the delegation with an explicit message rather than silently leaving the sub-agent on the session's default model. Providers registered at runtime by another extension (for example `openai-codex-fast`) therefore work inside a sub-session, and a typo in an agent's frontmatter is reported instead of hidden. The sub-session binds its extensions before running, so `session_start` handlers — provider registration, per-session state — see it too.

## Built-in tools

Specialized tools are registered globally but kept inactive unless an agent explicitly allows them.

### Capability and agent creation

- `agent_capabilities` lists loaded tools, authenticated models, skills, and agents. Use it instead of inventing capability names.
- `agent_validate scope=<global|project|bundled> name=<name>` validates an agent written to its final path.

Agent locations:

- project: `<cwd>/.pi/agents/<name>.md`
- global: `~/.pi/agent/agents/<name>.md`
- bundled: `<cwd>/agents/<NAME_EN_MAJUSCULES>.md`

### Skill creation

- `skill_validate scope=<global|project> name=<name>` checks a complete staged skill directory, its Agent Skills frontmatter, resources, collisions, symlinks, and proposed changes.
- `skill_save scope=<global|project> name=<name>` validates, confirms, overlays, atomically swaps, and verifies the skill directory. Existing files omitted from the draft are preserved.

Skill draft locations:

- project: `<cwd>/.pi/skills/.drafts/<name>/`
- global: `~/.pi/agent/skills/.drafts/<name>/`

Both tools enforce portable Agent Skills names and require a root `SKILL.md` with a non-empty `description`. Detailed knowledge belongs in `references/`, deterministic helpers in `scripts/`, and output resources in `assets/` only when the workflow uses them.

### Session review

- `session_find agentName=<name>` finds recent persisted sessions containing the requested agent on the active branch.
- `session_stats path=<file> agentName=<name>` computes branch-aware tool, cost, model, failure, confirmation, and compaction landmarks.
- `session_extract path=<file> agentName=<name>` returns bounded, redacted evidence with filters, projections, pagination, and causal context.

A typical audit uses `session_stats` first, then targeted `session_extract` calls. Thinking text and obvious credentials are omitted.

## Define your own agents

Agents are discovered from:

- `.pi/agents/*.md` for the current project;
- `~/.pi/agent/agents/*.md` globally;
- the `agents/` directory shipped with `pi-agents` for system agents.

Project agents override global agents with the same name, and global agents override system agents. Each file contains YAML frontmatter followed by its system prompt. Only `name` and `description` are required — every other field is opt-in, so you declare exactly what the agent needs and nothing more:

```markdown
---
name: explorer
description: Explores a codebase and reports where relevant behavior lives
tools: read, fffind, ffgrep
skills: code-review
model: __PI_DEFAULT_MODEL__
thinkingLevel: medium
useAgentFile: true
delegate: agent-architect, agent-session-reviewer
---

Locate the relevant flow and return concise file and symbol references. Do not modify files.
```

| Field | Required | Purpose |
|---|---|---|
| `name` | yes | Unique name used by `/agent` and `delegate`. |
| `description` | yes | Routing guidance shown to models and users. |
| `tools` | no | Explicit allow-list. Omission grants defaults including `bash`; explicit lists are safer. |
| `skills` | no | Skill names advertised to this agent. Project skills are always included and de-duplicated. |
| `model` | no | `provider/model` or a bare model ID. Omitted: current model unchanged. |
| `thinkingLevel` | no | Reasoning level supported by the selected model. Omitted: current level unchanged. |
| `useAgentFile` | no | Append the current directory's `AGENTS.md` when `true`. |
| `delegate` | no | Agent names this agent may delegate to, plus the reserved `self` for agent-less delegation. `delegate`, `delegate_wait`, and `delegate_status` are added automatically. |
| `requiresTools` | no | Tools the agent cannot work without. Activation is refused when one is unavailable, with the matching install command. |

Every omitted field inherits the current session's setting: `model` and `thinkingLevel` stay as they were, `tools` default to pi's built-in set including `bash`. This keeps definitions minimal — declare only what must differ. An explicit `effort` on a `delegate` call overrides `model` and `thinkingLevel` for that run. The final prompt is composed with selected skills, allowed delegates, optional project context, environment information, and the current date. Use `/agent-prompt` to inspect the effective result.

## Development

```bash
npm test
npm run typecheck
```

## License

MIT
