/**
 * `delegate` tool — delegates a task to a specialized agent, or to a generic
 * sub-agent when no agent is named.
 *
 * Each target runs in an isolated in-process SDK session (no subprocess).
 * The result includes consumption metrics (tokens, cost).
 */

import { Type } from "typebox";
import { Text } from "@earendil-works/pi-tui";
import type {
  AgentToolResult,
  ExtensionAPI,
  ModelRegistry,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import {
  DELEGATE_EFFORT_LEVELS,
  getDelegateEfforts,
  type DelegateEffortLevel,
} from "./config.js";
import {
  checkDelegationTarget,
  discoverAgents,
  findAgent,
  isSelfDelegateTarget,
} from "./registry.js";
import { effectiveToolNames } from "./effective-tools.js";
import {
  DelegationJobLimitError,
  DelegationJobUnknownError,
  DelegationJobs,
  DelegationWaitCancelled,
  summarizeJob,
  type DelegationJob,
} from "./delegation-jobs.js";
import {
  runAgent,
  formatDuration,
  formatTokens,
  modelNotAvailableMessage,
} from "./runner.js";
import type {
  AgentConfig,
  AgentResult,
  AgentUsage,
  DelegateDetails,
  DelegationTarget,
  EffortSelection,
  ResolvedModel,
} from "./types.js";

const DelegateParams = Type.Object({
  agent: Type.Optional(
    Type.String({
      description:
        "Name of the agent to invoke. Omit to delegate to a generic sub-agent " +
        "that inherits the current model, thinking level and tools",
    }),
  ),
  effort: Type.Optional(
    Type.Union(
      [Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")],
      {
        description:
          "Cost/quality tier configured in pi-agents.json under `delegateEfforts`. " +
          "Use `low` for mechanical, fully specified work; `medium` for ordinary bounded tasks; " +
          "`high` for ambiguous, multi-file, or high-stakes work. " +
          "Omit to keep the target's own model and thinking level.",
      },
    ),
  ),
  background: Type.Optional(
    Type.Boolean({
      description:
        "Return a job id immediately instead of waiting for the result. " +
        "Use it only for work you can do in parallel; call delegate_wait before relying on the result.",
    }),
  ),
  task: Type.String({
    description: "Task to delegate, with all necessary context",
  }),
});

const DelegateWaitParams = Type.Object({
  jobId: Type.Optional(
    Type.String({
      description:
        "Job id returned by `delegate background=true`. Omit with all=true to wait for every pending job.",
    }),
  ),
  all: Type.Optional(
    Type.Boolean({
      description:
        "Wait for every pending background delegation instead of one job id.",
    }),
  ),
});

const DelegateStatusParams = Type.Object({
  jobId: Type.Optional(
    Type.String({
      description:
        "Job id to inspect. Omit to list every background delegation.",
    }),
  ),
});

/** Name reported for a sub-agent that inherits the caller's settings. */
const GENERIC_LABEL = "subagent";

/** Metrics placeholder for a delegation that never started. */
const ZERO_USAGE: AgentUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};

/**
 * Decision anchors for the `effort` parameter. Tiers are user-defined, so the
 * model should pick by task difficulty rather than by model name or prompt
 * length.
 */
const EFFORT_GUIDANCE: Record<DelegateEffortLevel, string> = {
  low: "mechanical, fully specified work with a checkable result (locate, extract, list, rename, format, trivial edit)",
  medium:
    "ordinary bounded work (targeted bug fix, small refactor, single-file change, focused test, moderate analysis)",
  high: "ambiguous or open-ended work (multi-file change, design, deep debugging, high-stakes review, synthesis across sources, or a cheaper attempt that failed)",
};

/**
 * Builds promptGuidelines dynamically from the discovered agents.
 */
function buildPromptGuidelines(
  agents: ReturnType<typeof discoverAgents>,
  efforts: ReturnType<typeof getDelegateEfforts>,
): string[] {
  const guidelines: string[] = [
    "Use delegate to hand off to specialized agents. Describe the CONCEPT or TASK to solve.",
    "Omit `agent` to delegate to a generic sub-agent that inherits the current model, thinking level and tools — use it when the user asks to delegate without naming an agent.",
    "Use `delegate background=true` only for independent work; it returns a job id immediately. Call `delegate_wait` with that job id before using the result, or continue with other work. If the next step depends on the result, use the default blocking delegation.",
    "A background delegation has no result until `delegate_wait` returns it. Never assume or invent that output.",
  ];

  const configuredLevels = DELEGATE_EFFORT_LEVELS.filter(
    (level) => efforts[level],
  );
  if (configuredLevels.length) {
    const choices = configuredLevels
      .map((level) => `\`${level}\` for ${EFFORT_GUIDANCE[level]}`)
      .join("; ");
    guidelines.push(
      `Choose \`effort\` by task difficulty, not prompt length: ${choices}.` +
        (configuredLevels.includes("medium")
          ? " When unsure, use `medium`."
          : "") +
        " Omit it to keep the target's own model and thinking level.",
    );
  }

  for (const agent of agents) {
    guidelines.push(`delegate ${agent.name} — ${agent.description}`);
  }

  return guidelines;
}

/**
 * Builds the target for an agent-less delegation: the caller's model, thinking
 * level and effective tool set, minus `delegate` (this extension is excluded
 * from sub-sessions, so the sub-agent could not use it anyway).
 */
export function genericTarget(
  pi: ExtensionAPI,
  ctx: { cwd: string; model?: ResolvedModel },
  thinkingLevel: string | undefined,
  activeAgentName: string | null,
): DelegationTarget {
  // Empty is meaningful: the sub-agent then gets no tools at all, instead of
  // silently falling back to pi's default read/bash/edit/write set.
  const tools = effectiveToolNames(pi, ctx.cwd, activeAgentName).filter(
    (name) => name !== "delegate",
  );

  return {
    kind: "generic",
    label: GENERIC_LABEL,
    // Re-resolved against the sub-session's ModelRuntime, so an unavailable
    // model falls back to the session default instead of failing the run.
    model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
    resolvedModel: ctx.model,
    thinkingLevel,
    tools,
  };
}

/**
 * Resolves an agent's `model:` frontmatter in the calling session.
 *
 * Resolution must happen here rather than in the sub-session: providers
 * registered at runtime by another extension only exist in this registry.
 */
export function resolveAgentModel(
  registry: Pick<ModelRegistry, "find" | "getAll">,
  modelSpec: string,
): ResolvedModel | undefined {
  const slashIdx = modelSpec.indexOf("/");
  if (slashIdx !== -1) {
    const provider = modelSpec.slice(0, slashIdx);
    const modelId = modelSpec.slice(slashIdx + 1);
    return registry.find(provider, modelId) as ResolvedModel | undefined;
  }
  // Bare id: first match wins, mirroring runner.resolveModel.
  return registry.getAll().find((m) => m.id === modelSpec) as
    ResolvedModel | undefined;
}

/**
 * Resolves the `effort` parameter for a delegation.
 *
 * An unconfigured tier or an unavailable tier model refuses the run instead of
 * silently falling back: the caller asked for a specific cost/quality tradeoff,
 * and inheriting the parent's model would hide the mistake.
 */
export function resolveEffortSelection(
  cwd: string,
  level: DelegateEffortLevel,
  registry: Pick<ModelRegistry, "find" | "getAll">,
): { effort?: EffortSelection; message?: string; errorMessage?: string } {
  const efforts = getDelegateEfforts(cwd);
  const configured = efforts[level];
  if (!configured) {
    const configuredLevels = DELEGATE_EFFORT_LEVELS.filter(
      (candidate) => efforts[candidate],
    );
    const state = configuredLevels.length
      ? `Configured efforts: ${configuredLevels.join(", ")}.`
      : "No effort tiers are configured.";
    const message =
      `Effort "${level}" is not configured. ${state} ` +
      `Add delegateEfforts.${level} to pi-agents.json, or omit effort to use the target's own model and thinking level.`;
    return { message, errorMessage: message };
  }

  const effort: EffortSelection = { level };
  if (configured.thinkingLevel) {
    effort.thinkingLevel = configured.thinkingLevel;
  }
  if (configured.model) {
    const resolved = resolveAgentModel(registry, configured.model);
    if (!resolved) {
      const message =
        `Model "${configured.model}" configured for effort "${level}" is not available in the delegated session, so the sub-agent did not run. ` +
        `Fix delegateEfforts.${level}.model in pi-agents.json, or omit effort to use the target's own model.`;
      return { message, errorMessage: message };
    }
    effort.model = { spec: configured.model, resolved };
  }
  return { effort };
}

/** Result payload for a finished delegation, shared by `delegate` and `delegate_wait`. */
function completedDelegationResult(result: AgentResult, job?: DelegationJob) {
  const details: DelegateDetails = {
    agent: result.agent,
    task: result.task,
    exitCode: result.exitCode,
    usage: result.usage,
    model: result.model,
    effort: result.effort,
    errorMessage: result.errorMessage,
    sessionId: result.sessionId,
    sessionFile: result.sessionFile,
    actions: result.actions,
    durationMs: result.durationMs,
    toolCount: result.toolCount,
    toolFailCount: result.toolFailCount,
    thinkingPhases: result.thinkingPhases,
    thinkingText: result.thinkingText,
    jobId: job?.id,
    jobStatus: job?.status,
  };

  if (result.exitCode !== 0 || result.errorMessage) {
    const errMsg = result.errorMessage || result.stderr || "Unknown error";
    return {
      content: [
        {
          type: "text" as const,
          text: failureText(result.agent, errMsg, result),
        },
      ],
      details,
      isError: true,
    };
  }

  return {
    content: [{ type: "text" as const, text: result.output || "(no output)" }],
    details,
  };
}

/** Immediate result of `delegate background=true`. */
function backgroundStartedResult(job: DelegationJob) {
  return {
    content: [
      {
        type: "text" as const,
        text:
          `Background delegation ${job.id} started for ${job.agent}. It is still running.\n` +
          `Call delegate_wait with jobId="${job.id}" before relying on its result, or continue with other work.`,
      },
    ],
    details: {
      agent: job.agent,
      task: job.task,
      exitCode: 0,
      usage: ZERO_USAGE,
      effort: job.effort,
      jobId: job.id,
      jobStatus: "running",
    } as DelegateDetails,
  };
}

/** One job as shown by `delegate_status`. */
function formatJobStatus(job: DelegationJob): string {
  const duration = formatDuration(
    (job.finishedAt ?? Date.now()) - job.startedAt,
  );
  const lines = [
    `Job ${job.id} — ${job.status} (${duration})`,
    `Agent: ${job.agent}`,
    `Task: ${job.task}`,
  ];
  if (job.effort) lines.push(`Effort: ${job.effort}`);

  if (job.status === "running") {
    lines.push(
      `Still running. Call delegate_wait jobId="${job.id}" to wait for it.`,
    );
  } else if (job.status === "done") {
    lines.push(
      `Result ready. Call delegate_wait jobId="${job.id}" to read it.`,
    );
  } else if (job.status === "failed") {
    lines.push(
      `Failed: ${job.result?.errorMessage ?? "unknown error"}. ` +
        `Call delegate_wait jobId="${job.id}" for details and partial output.`,
    );
  } else {
    lines.push(
      `Cancelled. Call delegate_wait jobId="${job.id}" for any partial output.`,
    );
  }
  return lines.join("\n");
}

/** Compact list used when `delegate_status` is called without a job id. */
function formatJobList(jobs: DelegationJob[]): string {
  if (!jobs.length) return "No background delegations.";

  const rows = jobs.map((job) => {
    const duration = formatDuration(
      (job.finishedAt ?? Date.now()) - job.startedAt,
    );
    const task =
      job.task.length > 80 ? `${job.task.slice(0, 77)}...` : job.task;
    const hint =
      job.status === "running"
        ? ` — wait with delegate_wait jobId="${job.id}"`
        : job.status === "done"
          ? ` — result ready; delegate_wait jobId="${job.id}"`
          : ` — delegate_wait jobId="${job.id}" for details`;
    return `- ${job.id} — ${job.status} (${duration}) ${job.agent} — ${task}${hint}`;
  });

  return ["Background delegations:", ...rows].join("\n");
}

/** Combine several background results into one tool result. */
function combinedDelegationResult(jobs: DelegationJob[]) {
  const results = jobs
    .map((job) => job.result)
    .filter((result): result is AgentResult => Boolean(result));
  const failed = results.some(
    (result) => result.exitCode !== 0 || result.errorMessage,
  );
  const usage = results.reduce(
    (total, result) => ({
      input: total.input + result.usage.input,
      output: total.output + result.usage.output,
      cacheRead: total.cacheRead + result.usage.cacheRead,
      cacheWrite: total.cacheWrite + result.usage.cacheWrite,
      cost: total.cost + result.usage.cost,
    }),
    { ...ZERO_USAGE },
  );
  const models = [
    ...new Set(
      results
        .map((result) => result.model)
        .filter((model): model is string => Boolean(model)),
    ),
  ];
  const efforts = [
    ...new Set(
      jobs
        .map((job) => job.effort)
        .filter((effort): effort is DelegateEffortLevel => Boolean(effort)),
    ),
  ];
  const details: DelegateDetails = {
    agent: jobs.length === 1 ? jobs[0].agent : `${jobs.length} delegations`,
    task: jobs.length === 1 ? jobs[0].task : "",
    exitCode: failed ? 1 : 0,
    usage,
    model: models.length ? models.join(", ") : undefined,
    effort: efforts.length === 1 ? efforts[0] : undefined,
    jobStatus: failed ? "failed" : "done",
    jobs: jobs.map(summarizeJob),
    durationMs: Math.max(
      0,
      ...jobs.map((job) => (job.finishedAt ?? Date.now()) - job.startedAt),
    ),
    toolCount: results.reduce(
      (total, result) => total + (result.toolCount ?? 0),
      0,
    ),
    toolFailCount: results.reduce(
      (total, result) => total + (result.toolFailCount ?? 0),
      0,
    ),
    thinkingPhases: results.reduce(
      (total, result) => total + (result.thinkingPhases ?? 0),
      0,
    ),
  };

  const blocks = jobs.map((job) => {
    const result = job.result;
    const header = `=== ${job.id} (${job.agent}) — ${job.status.toUpperCase()} ===`;
    const body = !result
      ? "(no result)"
      : result.exitCode !== 0 || result.errorMessage
        ? failureText(
            result.agent,
            result.errorMessage || result.stderr || "Unknown error",
            result,
          )
        : result.output || "(no output)";
    return `${header}\n${body}`;
  });

  return {
    content: [{ type: "text" as const, text: blocks.join("\n\n") }],
    details,
    ...(failed ? { isError: true } : {}),
  };
}

/** Tell the session a background delegation finished; the result stays in the job registry. */
export function notifyBackgroundFinished(
  pi: Pick<ExtensionAPI, "sendMessage">,
  job: DelegationJob,
): void {
  const duration = formatDuration(
    (job.finishedAt ?? Date.now()) - job.startedAt,
  );
  const outcome = job.status === "done" ? "finished" : "failed";
  const error = job.result?.errorMessage
    ? `: ${job.result.errorMessage.slice(0, 300)}`
    : "";

  pi.sendMessage(
    {
      customType: "pi-agents/delegation",
      content:
        `Background delegation ${job.id} (${job.agent}) ${outcome} in ${duration}${error}.\n` +
        `Result ready: call delegate_wait with jobId="${job.id}" to read it.`,
      display: true,
      details: {
        jobId: job.id,
        agent: job.agent,
        effort: job.effort,
        status: job.status,
        durationMs: (job.finishedAt ?? Date.now()) - job.startedAt,
        usage: job.result?.usage,
        sessionId: job.result?.sessionId,
        sessionFile: job.result?.sessionFile,
      },
    },
    { deliverAs: "followUp", triggerTurn: true },
  );
}

/** Result of a delegation that ended before starting: gate, or unknown agent. */
function refusal(
  agent: string,
  task: string,
  message: string,
  errorMessage: string,
  effort?: DelegateEffortLevel,
) {
  return {
    content: [{ type: "text" as const, text: message }],
    details: {
      agent,
      task,
      exitCode: 1,
      usage: ZERO_USAGE,
      effort,
      errorMessage,
    } as DelegateDetails,
    isError: true,
  };
}

export function registerDelegateTool(
  pi: ExtensionAPI,
  getActiveAgentName: () => string | null,
): void {
  // promptGuidelines is read as a static string[] when the session starts, so
  // it must be built here rather than lazily on the first call. A session
  // switch keeps the workspace; a reload picks up new agents and tiers.
  const guidelines = buildPromptGuidelines(
    discoverAgents(process.cwd()),
    getDelegateEfforts(process.cwd()),
  );

  // Background jobs live for the session: a reload or quit aborts them and
  // drops their cached results.
  const jobs = new DelegationJobs({
    onFinished: (job) => notifyBackgroundFinished(pi, job),
  });
  pi.on("session_shutdown", () => jobs.dispose());

  pi.registerTool({
    name: "delegate",
    label: "Delegate",
    description: [
      "Delegates a task to a specialized agent working in an isolated context.",
      "The agent receives the task, works autonomously, and returns its result.",
      `Omit \`agent\` to delegate to a generic sub-agent (\`${GENERIC_LABEL}\`) that inherits the current model, thinking level and tools.`,
      "Pass `effort` (low, medium, high) to match task difficulty, not prompt length: low for mechanical, fully specified work; medium for ordinary bounded tasks; high for ambiguous, multi-file, or high-stakes work. Tiers are configured in pi-agents.json; omit effort to keep the target's own model and thinking level.",
      "Set `background=true` only when you can continue without the result; it returns a job id immediately. Call `delegate_wait` before relying on a background result, or use blocking mode when the next step depends on the output.",
      "Use to break down complex requests into specialized sub-tasks, or to keep the current context clean.",
    ].join(" "),
    promptSnippet:
      "Delegate a task to a specialized agent — or to a generic sub-agent inheriting the current setup — that works in isolation and returns a targeted summary",
    promptGuidelines: guidelines,
    parameters: DelegateParams,

    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const agents = discoverAgents(ctx.cwd);

      // An empty or blank name is the same request as an omitted one, and the
      // reserved `self` always means the generic sub-agent (see registry.ts).
      const requestedAgent = params.agent?.trim() || undefined;
      const requestedName =
        requestedAgent && !isSelfDelegateTarget(requestedAgent)
          ? requestedAgent
          : undefined;

      // ── Enforcement: if an active agent has a `delegate:` allow-list,
      //     only those targets are permitted. The prompt alone is advisory;
      //     this is the authoritative gate. `self` in the list is what allows
      //     an agent-less delegation. ──
      const activeName = getActiveAgentName();
      if (activeName) {
        const refused = checkDelegationTarget(
          findAgent(ctx.cwd, activeName),
          requestedName,
        );
        if (refused) {
          return refusal(
            requestedName ?? GENERIC_LABEL,
            params.task,
            refused.message,
            refused.errorMessage,
          );
        }
      }

      // ── Resolve the target definition ──
      let namedAgent: AgentConfig | undefined;
      if (requestedName) {
        // Normalize case: the LLM may pass "EXPLORER" while the frontmatter
        // declares name: explorer. Match case-insensitively, then use the
        // canonical name from the frontmatter.
        const needle = requestedName.toLowerCase();
        namedAgent = agents.find((a) => a.name.toLowerCase() === needle);

        if (!namedAgent) {
          const available = agents.map((a) => a.name).join(", ");
          return refusal(
            requestedName,
            params.task,
            `Unknown agent "${requestedName}". Available agents: ${available}`,
            `Unknown agent "${requestedName}".`,
            params.effort,
          );
        }
      }

      // ── Resolve the effort tier before anything runs: an unconfigured tier
      //    or an unavailable tier model must fail loudly. ──
      let effort: EffortSelection | undefined;
      if (params.effort) {
        const selection = resolveEffortSelection(
          ctx.cwd,
          params.effort as DelegateEffortLevel,
          ctx.modelRegistry,
        );
        if (selection.message) {
          return refusal(
            requestedName ?? GENERIC_LABEL,
            params.task,
            selection.message,
            selection.errorMessage ?? selection.message,
            params.effort,
          );
        }
        effort = selection.effort;
      }

      // ── Build the target ──
      let target: DelegationTarget;
      if (namedAgent) {
        // A tier model replaces the agent's, so the declared model only needs
        // to resolve when the tier does not provide one.
        const modelSpec = namedAgent.model?.trim();
        const resolvedModel =
          !effort?.model && modelSpec
            ? resolveAgentModel(ctx.modelRegistry, modelSpec)
            : undefined;
        if (!effort?.model && modelSpec && !resolvedModel) {
          const message = modelNotAvailableMessage(modelSpec);
          return refusal(
            namedAgent.name,
            params.task,
            message,
            message,
            params.effort,
          );
        }
        target = {
          kind: "agent",
          agent: namedAgent,
          resolvedModel,
          effort,
        };
      } else {
        target = {
          ...genericTarget(
            pi,
            ctx,
            ctx.thinkingLevel ?? pi.getThinkingLevel(),
            activeName,
          ),
          effort,
        };
      }

      const targetName =
        target.kind === "agent" ? target.agent.name : target.label;

      // ── Background: return a handle, keep the run in the job registry ──
      if (params.background) {
        let job: DelegationJob;
        try {
          job = jobs.start(
            { agent: targetName, task: params.task, effort: effort?.level },
            (backgroundSignal) =>
              runAgent(
                ctx.cwd,
                target,
                params.task,
                backgroundSignal,
                undefined,
                {
                  sessionDir: ctx.sessionManager.getSessionDir(),
                  parentSession: ctx.sessionManager.getSessionFile(),
                },
              ),
          );
        } catch (error) {
          if (error instanceof DelegationJobLimitError) {
            const message =
              `Too many background delegations are already running (${error.limit}). ` +
              `Wait for one with delegate_wait, or run this delegation in blocking mode.`;
            return refusal(
              targetName,
              params.task,
              message,
              message,
              effort?.level,
            );
          }
          throw error;
        }

        return backgroundStartedResult(job);
      }

      // Run the agent
      const result: AgentResult = await runAgent(
        ctx.cwd,
        target,
        params.task,
        signal,
        onUpdate
          ? (progress) => {
              onUpdate({
                content: [{ type: "text", text: progress.transcript }],
                details: {
                  agent: targetName,
                  task: params.task,
                  effort: effort?.level,
                  exitCode: 0,
                  usage: progress.usage,
                  actions: progress.actions,
                  activeTools: progress.activeTools,
                  durationMs: progress.durationMs,
                  toolCount: progress.toolCount,
                  toolFailCount: progress.toolFailCount,
                  thinkingPhases: progress.thinkingPhases,
                  thinkingText: progress.thinkingText,
                } as DelegateDetails,
              });
            }
          : undefined,
        // The sub-session is written next to the caller's so a failed run stays
        // readable instead of vanishing with the in-memory session.
        {
          sessionDir: ctx.sessionManager.getSessionDir(),
          parentSession: ctx.sessionManager.getSessionFile(),
        },
      );

      return completedDelegationResult(result);
    },

    // ── TUI rendering ──
    renderCall(args, theme, _context) {
      const agentName = args.agent || GENERIC_LABEL;
      const effort = args.effort ? ` [${args.effort}]` : "";
      const background = args.background ? " [background]" : "";
      const task = args.task || "";

      let text = theme.fg(
        "toolTitle",
        theme.bold(`DELEGATE TO ${agentName}${effort}${background}`),
      );
      text += "\n" + theme.fg("dim", "PROMPT:");
      text += "\n" + theme.fg("toolOutput", task);
      return new Text(text, 0, 0);
    },

    renderResult: renderDelegationResult,
  });

  pi.registerTool({
    name: "delegate_wait",
    label: "Wait for Delegation",
    description:
      "Waits for a background delegation and returns its result. " +
      "Use it before relying on a result from `delegate background=true`. " +
      "Pass jobId, or all=true to wait for every pending background delegation.",
    promptSnippet: "Wait for a background delegation and return its result",
    promptGuidelines: [
      "Call delegate_wait before using the result of a `delegate` call made with background=true. A background result does not exist until this tool returns it.",
      "Use delegate_wait all=true to join every pending background delegation; use delegate_status first if you only want to check without blocking.",
    ],
    parameters: DelegateWaitParams,

    async execute(_toolCallId, params, signal) {
      const jobId = params.jobId?.trim();

      if (!jobId && !params.all) {
        const running = jobs.running();
        const hint = running.length
          ? `Running jobs: ${running.map((job) => job.id).join(", ")}.`
          : "No background delegations are running.";
        const message = `Pass jobId, or all=true to wait for every pending background delegation. ${hint}`;
        return refusal("delegate_wait", "", message, message);
      }

      if (jobId) {
        try {
          const result = await jobs.wait(jobId, signal);
          return completedDelegationResult(result, jobs.get(jobId));
        } catch (error) {
          if (error instanceof DelegationJobUnknownError) {
            const known = error.knownIds.length
              ? `Known jobs: ${error.knownIds.join(", ")}.`
              : "No background delegations have been started.";
            const message = `Unknown delegation job "${error.jobId}". ${known}`;
            return refusal("delegate_wait", "", message, message);
          }
          if (error instanceof DelegationWaitCancelled) {
            const message =
              `Wait cancelled. Background delegation "${error.jobId}" is still running; ` +
              `call delegate_wait again when ready.`;
            return refusal("delegate_wait", "", message, message);
          }
          throw error;
        }
      }

      try {
        const waited = await jobs.waitAll(signal);
        if (!waited.length) {
          return {
            content: [
              {
                type: "text" as const,
                text: "No pending background delegations.",
              },
            ],
            details: {
              agent: "delegate_wait",
              task: "",
              exitCode: 0,
              usage: ZERO_USAGE,
            } as DelegateDetails,
          };
        }
        return combinedDelegationResult(waited);
      } catch (error) {
        if (error instanceof DelegationWaitCancelled) {
          const message =
            `Wait cancelled. Background delegation "${error.jobId}" is still running; ` +
            `call delegate_wait again when ready.`;
          return refusal("delegate_wait", "", message, message);
        }
        throw error;
      }
    },

    renderResult: renderDelegationResult,
  });

  pi.registerTool({
    name: "delegate_status",
    label: "Delegation Status",
    description:
      "Lists background delegations or shows one job's status without blocking. " +
      "Use it to decide whether to wait with delegate_wait or continue with other work.",
    promptSnippet: "Inspect background delegation jobs without blocking",
    promptGuidelines: [
      "Use delegate_status to check background delegations without waiting; it never blocks.",
    ],
    parameters: DelegateStatusParams,

    async execute(_toolCallId, params) {
      const jobId = params.jobId?.trim();

      if (jobId) {
        const job = jobs.get(jobId);
        if (!job) {
          const known = jobs.list().map((candidate) => candidate.id);
          const hint = known.length
            ? `Known jobs: ${known.join(", ")}.`
            : "No background delegations have been started.";
          const message = `Unknown delegation job "${jobId}". ${hint}`;
          return refusal("delegate_status", "", message, message);
        }

        return {
          content: [{ type: "text" as const, text: formatJobStatus(job) }],
          details: {
            agent: job.agent,
            task: job.task,
            exitCode: 0,
            usage: job.result?.usage ?? ZERO_USAGE,
            effort: job.effort,
            jobId: job.id,
            jobStatus: job.status,
            jobs: [summarizeJob(job)],
          } as DelegateDetails,
        };
      }

      const all = jobs.list();
      return {
        content: [{ type: "text" as const, text: formatJobList(all) }],
        details: {
          agent: "delegate_status",
          task: "",
          exitCode: 0,
          usage: ZERO_USAGE,
          jobs: all.map(summarizeJob),
        } as DelegateDetails,
      };
    },
  });
}

/**
 * Failure report handed back to the model.
 *
 * Keeps three things: the error, the sub-session id (so the run stays
 * consultable), and the work done before the failure — a rate-limited or timed
 * out sub-agent usually found something worth reading.
 */
export function failureText(
  agent: string,
  errorMessage: string,
  result: Pick<AgentResult, "sessionId" | "sessionFile" | "output">,
): string {
  const lines = [`FAILED: ${agent} — ${errorMessage}`];

  if (result.sessionId) {
    lines.push(
      result.sessionFile
        ? `Sub-session kept: ${result.sessionFile}`
        : `Sub-session ${result.sessionId} kept in memory only.`,
      `Reopen it with: pi --session ${result.sessionId}`,
    );
  }

  if (result.output) {
    lines.push("", "Work done before the failure:", result.output);
  }

  return lines.join("\n");
}

function renderDelegationResult(
  result: AgentToolResult<DelegateDetails>,
  { isPartial }: ToolRenderResultOptions,
  theme: Theme,
  context: { isError: boolean },
): Text {
  const details = result.details as DelegateDetails | undefined;
  const output = result.content?.[0];
  const outputText = output?.type === "text" ? output.text : "";

  const status = isPartial
    ? "RUNNING"
    : details?.jobStatus === "running"
      ? "BACKGROUND"
      : context.isError
        ? "FAILED"
        : "DONE";
  const metricsLine = buildMetricsLine(details, "  ");

  // ── Live status ──
  if (isPartial) {
    let text =
      "\n" +
      theme.fg(
        "toolTitle",
        theme.bold(`DELEGATE TO ${details?.agent ?? "?"}`),
      ) +
      " " +
      theme.fg("dim", `[${status}]`) +
      "\n\n" +
      theme.fg("toolOutput", outputText || "  ...");

    if (details?.thinkingText) {
      const truncatedThinking =
        details.thinkingText.length > 500
          ? details.thinkingText.slice(0, 500) + "..."
          : details.thinkingText;
      text += "\n\n" + theme.fg("dim", `thinking: ${truncatedThinking}`);
    }
    text += "\n\n" + theme.fg("dim", metricsLine);
    return new Text(text, 0, 0);
  }

  // ── Final result ──
  let text =
    "\n" +
    theme.fg("toolTitle", theme.bold(`DELEGATE TO ${details?.agent ?? "?"}`)) +
    " " +
    theme.fg("dim", `[${status}]`);

  if (outputText) {
    text += "\n\n" + theme.fg("toolOutput", outputText);
  }

  if (details?.thinkingText) {
    const truncatedThinking =
      details.thinkingText.length > 500
        ? details.thinkingText.slice(0, 500) + "..."
        : details.thinkingText;
    text += "\n\n" + theme.fg("dim", `thinking: ${truncatedThinking}`);
  }
  text += "\n" + theme.fg("dim", metricsLine);
  return new Text(text, 0, 0);
}

function buildMetricsLine(
  details: DelegateDetails | undefined,
  prefix: string,
): string {
  if (!details?.usage) return "";
  const parts: string[] = [];
  parts.push("in: " + formatTokens(details.usage.input));
  parts.push("out: " + formatTokens(details.usage.output));
  parts.push("$" + (details.usage.cost || 0).toFixed(4));
  if (details.model) parts.push(details.model);
  if (details.effort) parts.push("effort: " + details.effort);
  if (details.jobId) parts.push("job: " + details.jobId);
  if (details.jobs?.length) parts.push("jobs: " + details.jobs.length);
  if (details.toolCount) parts.push("tools: " + details.toolCount);
  if (details.toolFailCount) parts.push("fail: " + details.toolFailCount);
  if (details.thinkingPhases) parts.push("thinking: " + details.thinkingPhases);
  if (details.durationMs) parts.push(formatDuration(details.durationMs));
  return prefix + parts.join(" | ");
}
