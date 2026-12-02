/**
 * Persisted extension config for global and workspace agent defaults.
 *
 * The global config lives at ~/.pi/pi-agents.json. A workspace override lives
 * at <cwd>/.pi/pi-agents.json and may contain null to mask the global default.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

interface AgentsConfig {
  /** Name of the agent auto-activated once at session start. */
  defaultAgent?: string | null;
  /** Wall-clock cap for one delegated run, in milliseconds. */
  delegateTimeoutMs?: number | null;
  /** Cost/quality tiers selectable through the `delegate` tool's `effort`. */
  delegateEfforts?: unknown;
}

/**
 * Cap applied when neither the workspace nor the global config sets one.
 *
 * A cap, not an inactivity watchdog: it bounds a delegation that got stuck or
 * that a provider keeps timing out on, without guessing what "idle" means.
 */
export const DEFAULT_DELEGATE_TIMEOUT_MS = 20 * 60_000;

function globalConfigPath(): string {
  return path.join(os.homedir(), ".pi", "pi-agents.json");
}

function workspaceConfigPath(cwd: string): string {
  return path.join(cwd, ".pi", "pi-agents.json");
}

function readConfigFile(filePath: string): AgentsConfig {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    return parsed && typeof parsed === "object" ? (parsed as AgentsConfig) : {};
  } catch {
    return {};
  }
}

/** Reads the global config file. */
export function readConfig(): AgentsConfig {
  return readConfigFile(globalConfigPath());
}

/**
 * Reads `delegateTimeoutMs`: a duration, null for an explicit reset to the
 * default, or undefined when this file does not set it. Values that are not a
 * positive finite number are treated as absent rather than as "no timeout".
 */
function configuredTimeout(config: AgentsConfig): number | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(config, "delegateTimeoutMs")) {
    return undefined;
  }
  const value = config.delegateTimeoutMs;
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/**
 * Returns the workspace override for the delegation timeout: a duration, null
 * for an explicit local reset, or undefined when the workspace inherits the
 * global setting.
 */
export function getWorkspaceDelegateTimeoutMs(
  cwd: string,
): number | null | undefined {
  return configuredTimeout(readConfigFile(workspaceConfigPath(cwd)));
}

/**
 * Wall-clock cap for one delegated run, in milliseconds.
 *
 * Precedence: `<cwd>/.pi/pi-agents.json`, then `~/.pi/pi-agents.json`, then
 * {@link DEFAULT_DELEGATE_TIMEOUT_MS}. A workspace `null` masks the global
 * value instead of inheriting it.
 */
export function getDelegateTimeoutMs(cwd?: string): number {
  if (cwd) {
    const workspaceTimeout = getWorkspaceDelegateTimeoutMs(cwd);
    if (workspaceTimeout !== undefined) {
      return workspaceTimeout ?? DEFAULT_DELEGATE_TIMEOUT_MS;
    }
  }
  return configuredTimeout(readConfig()) ?? DEFAULT_DELEGATE_TIMEOUT_MS;
}

/**
 * Thinking levels accepted in a tier. Kept in sync with registry.ts, which
 * validates agent frontmatter; this module stays dependency-free so tests can
 * load it directly.
 */
const THINKING_LEVELS = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** The three cost/quality tiers a `delegate` call can request. */
export const DELEGATE_EFFORT_LEVELS = ["low", "medium", "high"] as const;

export type DelegateEffortLevel = (typeof DELEGATE_EFFORT_LEVELS)[number];

/** One configured tier: a model, a thinking level, or both. */
export interface DelegateEffort {
  /** `provider/id` or a bare model ID, resolved in the calling session. */
  model?: string;
  /** Thinking level passed to the sub-agent. */
  thinkingLevel?: string;
}

/** Parsed tiers. `null` masks a global tier from a workspace config. */
export type DelegateEfforts = Partial<
  Record<DelegateEffortLevel, DelegateEffort | null>
>;

/**
 * Parses one tier. Accepts a model spec string as shorthand, or an object with
 * `model` and/or `thinkingLevel`. A `null` tier explicitly disables the tier
 * for this file; anything invalid is ignored so the next source applies.
 */
function parseEffort(value: unknown): DelegateEffort | null | undefined {
  if (value === null) return null;

  if (typeof value === "string") {
    const model = value.trim();
    return model ? { model } : undefined;
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const raw = value as Record<string, unknown>;
  const effort: DelegateEffort = {};
  if (typeof raw.model === "string" && raw.model.trim()) {
    effort.model = raw.model.trim();
  }
  if (
    typeof raw.thinkingLevel === "string" &&
    THINKING_LEVELS.has(raw.thinkingLevel.trim())
  ) {
    effort.thinkingLevel = raw.thinkingLevel.trim();
  }
  return effort.model || effort.thinkingLevel ? effort : undefined;
}

/**
 * Reads `delegateEfforts`: parsed tiers, null for an explicit local reset, or
 * undefined when this file does not set it.
 */
function configuredEfforts(
  config: AgentsConfig,
): DelegateEfforts | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(config, "delegateEfforts")) {
    return undefined;
  }
  const raw = config.delegateEfforts;
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }

  const efforts: DelegateEfforts = {};
  for (const level of DELEGATE_EFFORT_LEVELS) {
    if (!Object.prototype.hasOwnProperty.call(raw, level)) continue;
    const effort = parseEffort((raw as Record<string, unknown>)[level]);
    if (effort !== undefined) efforts[level] = effort;
  }
  return efforts;
}

/**
 * Effective effort tiers: global config, overridden tier by tier by the
 * workspace. A workspace `null` disables every tier; a `null` tier disables
 * that tier only.
 */
export function getDelegateEfforts(cwd?: string): DelegateEfforts {
  const effective: DelegateEfforts = {};
  const globalEfforts = configuredEfforts(readConfig()) ?? {};
  for (const level of DELEGATE_EFFORT_LEVELS) {
    if (globalEfforts[level]) effective[level] = globalEfforts[level];
  }

  if (!cwd) return effective;
  const workspaceEfforts = configuredEfforts(
    readConfigFile(workspaceConfigPath(cwd)),
  );
  if (workspaceEfforts === undefined) return effective;
  if (workspaceEfforts === null) return {};

  for (const level of DELEGATE_EFFORT_LEVELS) {
    if (!Object.prototype.hasOwnProperty.call(workspaceEfforts, level))
      continue;
    const effort = workspaceEfforts[level];
    if (effort) effective[level] = effort;
    else if (effort === null) delete effective[level];
  }
  return effective;
}

/** Configured tier for one level, or undefined when it is not enabled. */
export function getDelegateEffort(
  cwd: string | undefined,
  level: DelegateEffortLevel,
): DelegateEffort | undefined {
  return getDelegateEfforts(cwd)[level] ?? undefined;
}

/** Writes a config file, creating its parent directory if needed. */
function writeConfig(filePath: string, config: AgentsConfig): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2) + "\n", "utf-8");
}

function configuredDefault(config: AgentsConfig): string | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(config, "defaultAgent")) {
    return undefined;
  }
  if (config.defaultAgent === null) return null;
  return typeof config.defaultAgent === "string" && config.defaultAgent.trim()
    ? config.defaultAgent
    : undefined;
}

/**
 * Returns the workspace override: a name, null for an explicit local disable,
 * or undefined when the workspace inherits the global setting.
 */
export function getWorkspaceDefaultAgentName(
  cwd: string,
): string | null | undefined {
  return configuredDefault(readConfigFile(workspaceConfigPath(cwd)));
}

/**
 * Name of the default agent to auto-activate at startup.
 * PI_DEFAULT_AGENT (env) takes precedence over workspace and global config.
 */
export function getDefaultAgentName(cwd?: string): string | undefined {
  if (process.env.PI_DEFAULT_AGENT) return process.env.PI_DEFAULT_AGENT;

  if (cwd) {
    const workspaceDefault = getWorkspaceDefaultAgentName(cwd);
    if (workspaceDefault !== undefined) return workspaceDefault ?? undefined;
  }

  return configuredDefault(readConfig()) ?? undefined;
}

/** Sets (or clears, when name is undefined) the persisted global default. */
export function setDefaultAgentName(name: string | undefined): void {
  const config = readConfig();
  if (name) config.defaultAgent = name;
  else delete config.defaultAgent;
  writeConfig(globalConfigPath(), config);
}

/**
 * Sets a workspace default. A null name explicitly disables inheritance;
 * undefined removes the workspace override and restores inheritance.
 */
export function setWorkspaceDefaultAgentName(
  cwd: string,
  name: string | null | undefined,
): void {
  const filePath = workspaceConfigPath(cwd);
  const config = readConfigFile(filePath);
  if (name === undefined) delete config.defaultAgent;
  else config.defaultAgent = name;
  writeConfig(filePath, config);
}
