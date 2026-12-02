/**
 * Shared types for the agent system
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DelegateEffortLevel } from "./config.js";

/**
 * A model already resolved against the calling session's registry.
 *
 * Model specs are re-resolved inside the sub-session, where a provider
 * registered at runtime by another extension (e.g. `openai-codex-fast`) is
 * absent until that extension loads. Passing the resolved model through keeps
 * the sub-agent on the model the caller is actually using.
 */
export type ResolvedModel = NonNullable<ExtensionContext["model"]>;

export interface AgentConfig {
  name: string;
  description: string;
  tools?: string[];
  /** Skill names selected in frontmatter. Project-local skills are always
   * advertised as well; absent → project-local skills only.
   * `false` → disable all skill injection (even project-local). */
  skills?: string[] | false;
  model?: string;
  thinkingLevel?: string;
  systemPrompt: string;
  source: "system" | "user" | "project";
  filePath: string;
  /** If true, loads AGENTS.md from the current directory and appends it to the
   * system prompt. Silent if absent. */
  useAgentFile?: boolean;
  /** Agent names this agent is allowed to delegate to. The `delegate` tool is
   * injected automatically when set; absent or empty → no delegation. */
  delegate?: string[];
  /** Tools the agent cannot work without. Activation is refused when one of
   * them is not registered, unlike `tools` where a missing entry is silently
   * dropped by the allow-list. */
  requiresTools?: string[];
}

export interface AgentUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

/**
 * Progress snapshot of a delegated agent, emitted on every sub-process event.
 * Replaces a callback that took 8 positional arguments.
 */
export interface AgentProgress {
  actions: string[];
  activeTools: string[];
  transcript: string;
  usage: AgentUsage;
  durationMs: number;
  toolCount: number;
  toolFailCount: number;
  thinkingPhases: number;
  thinkingText: string;
}

export type AgentProgressCallback = (progress: AgentProgress) => void;

export interface AgentResult {
  agent: string;
  task: string;
  exitCode: number;
  output: string;
  stderr: string;
  usage: AgentUsage;
  model?: string;
  /** Effort tier selected for this run, when the caller passed one. */
  effort?: DelegateEffortLevel;
  errorMessage?: string;
  actions?: string[];
  durationMs?: number;
  toolCount?: number;
  toolFailCount?: number;
  thinkingPhases?: number;
  thinkingText?: string;
  /** Sub-session id: `pi --session <id>` reopens it. Absent when the run
   * never reached session creation. */
  sessionId?: string;
  /** Sub-session file, absent when the session manager was in-memory. */
  sessionFile?: string;
}

/** Options for persisting the sub-session and recording its lineage. */
export interface AgentRunOptions {
  /** Directory that stores the sub-session file. Omitted: in-memory session. */
  sessionDir?: string;
  /** Caller's session file, recorded in the sub-session header so session
   * pickers can show it as a child. */
  parentSession?: string;
}

/**
 * A configured effort tier selected for one delegation.
 *
 * The model is resolved in the calling session, where runtime-registered
 * providers exist. Fields the tier leaves out keep the target's own model or
 * thinking level.
 */
export interface EffortSelection {
  level: DelegateEffortLevel;
  model?: { spec: string; resolved: ResolvedModel };
  thinkingLevel?: string;
}

/**
 * What a `delegate` call actually runs.
 *
 * - `agent`: a discovered agent definition (prompt, tools, model and thinking
 *   level all come from its frontmatter).
 * - `generic`: no agent named. The sub-agent inherits the calling session's
 *   model, thinking level and tool set, and keeps pi's default system prompt.
 *
 * Both may carry an `effort` selection, which overrides the target's model
 * and/or thinking level for this run.
 */
export type DelegationTarget =
  | {
      kind: "agent";
      agent: AgentConfig;
      /** `agent.model` resolved in the calling session, when the frontmatter
       * declares one. */
      resolvedModel?: ResolvedModel;
      effort?: EffortSelection;
    }
  | {
      kind: "generic";
      /** Name reported in metrics and in the delegation notice. */
      label: string;
      /** `provider/model` or a bare model ID. Absent: session default. */
      model?: string;
      /** The caller's current model, so the sub-agent runs on it verbatim. */
      resolvedModel?: ResolvedModel;
      thinkingLevel?: string;
      effort?: EffortSelection;
      /** Explicit allow-list, already stripped of `delegate`. An empty array
       * means "no tools": exactly what a parent restricted to pi-agents' own
       * tools (e.g. `tools: [delegate]`) should pass down. */
      tools: string[];
    };

export interface DelegateParams {
  /** Omitted: delegates to a generic sub-agent inheriting the caller's setup. */
  agent?: string;
  /** Cost/quality tier configured in `pi-agents.json` under `delegateEfforts`. */
  effort?: DelegateEffortLevel;
  /** Return a job handle immediately instead of waiting for the result. */
  background?: boolean;
  task: string;
}

export type DelegationJobStatus = "running" | "done" | "failed" | "cancelled";

/** One background delegation as reported by `delegate_status`. */
export interface DelegationJobSummary {
  id: string;
  agent: string;
  task: string;
  effort?: DelegateEffortLevel;
  status: DelegationJobStatus;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  resultAvailable: boolean;
  errorMessage?: string;
}

export interface DelegateDetails {
  agent: string;
  task: string;
  exitCode: number;
  usage: AgentUsage;
  model?: string;
  effort?: DelegateEffortLevel;
  errorMessage?: string;
  sessionId?: string;
  sessionFile?: string;
  actions?: string[];
  activeTools?: string[];
  durationMs?: number;
  toolCount?: number;
  toolFailCount?: number;
  thinkingPhases?: number;
  thinkingText?: string;
  /** Set on the immediate result of a background delegation. */
  jobId?: string;
  jobStatus?: DelegationJobStatus;
  /** Set when one call returns several background results. */
  jobs?: DelegationJobSummary[];
}

export interface ActiveAgentState {
  name: string;
  savedTools: string[];
  savedModelId?: string;
  savedThinkingLevel?: string;
}
