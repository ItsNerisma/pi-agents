import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { writeFileSync } from "node:fs";
import {
  DEFAULT_DELEGATE_TIMEOUT_MS,
  getDefaultAgentName,
  getDelegateEffort,
  getDelegateEfforts,
  getDelegateTimeoutMs,
  getWorkspaceDefaultAgentName,
  getWorkspaceDelegateTimeoutMs,
  setWorkspaceDefaultAgentName,
} from "../extensions/config.ts";

test("resolves and persists a workspace default", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agents-config-"));
  const cwd = join(root, "workspace");
  const previousHome = process.env.HOME;
  const previousDefaultAgent = process.env.PI_DEFAULT_AGENT;
  mkdirSync(join(root, "home"), { recursive: true });
  process.env.HOME = join(root, "home");
  delete process.env.PI_DEFAULT_AGENT;

  try {
    setWorkspaceDefaultAgentName(cwd, "planner");

    assert.equal(getWorkspaceDefaultAgentName(cwd), "planner");
    assert.equal(getDefaultAgentName(cwd), "planner");
    assert.deepEqual(
      JSON.parse(readFileSync(join(cwd, ".pi", "pi-agents.json"), "utf8")),
      { defaultAgent: "planner" },
    );

    setWorkspaceDefaultAgentName(cwd, null);
    assert.equal(getWorkspaceDefaultAgentName(cwd), null);
    assert.equal(getDefaultAgentName(cwd), undefined);

    setWorkspaceDefaultAgentName(cwd, undefined);
    assert.equal(getWorkspaceDefaultAgentName(cwd), undefined);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousDefaultAgent === undefined) delete process.env.PI_DEFAULT_AGENT;
    else process.env.PI_DEFAULT_AGENT = previousDefaultAgent;
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolves the delegation timeout: workspace, then global, then default", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agents-config-"));
  const cwd = join(root, "workspace");
  const home = join(root, "home");
  const previousHome = process.env.HOME;
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  process.env.HOME = home;

  const writeConfig = (filePath: string, value: unknown) => {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(value), "utf8");
  };
  const globalConfig = join(home, ".pi", "pi-agents.json");
  const workspaceConfig = join(cwd, ".pi", "pi-agents.json");

  try {
    assert.equal(DEFAULT_DELEGATE_TIMEOUT_MS, 20 * 60_000);
    assert.equal(getDelegateTimeoutMs(cwd), DEFAULT_DELEGATE_TIMEOUT_MS);

    // The global config caps every workspace.
    writeConfig(globalConfig, { delegateTimeoutMs: 1_800_000 });
    assert.equal(getDelegateTimeoutMs(cwd), 1_800_000);
    assert.equal(getDelegateTimeoutMs(), 1_800_000);

    // The workspace wins over it.
    writeConfig(workspaceConfig, { delegateTimeoutMs: 60_000 });
    assert.equal(getWorkspaceDelegateTimeoutMs(cwd), 60_000);
    assert.equal(getDelegateTimeoutMs(cwd), 60_000);

    // An explicit null means "the default", not "inherit the global value".
    writeConfig(workspaceConfig, { delegateTimeoutMs: null });
    assert.equal(getWorkspaceDelegateTimeoutMs(cwd), null);
    assert.equal(getDelegateTimeoutMs(cwd), DEFAULT_DELEGATE_TIMEOUT_MS);

    // A value that is not a positive number falls through instead of removing
    // the cap. (NaN cannot be expressed in JSON: it round-trips as null.)
    for (const invalid of ["30s", 0, -5]) {
      writeConfig(workspaceConfig, { delegateTimeoutMs: invalid });
      assert.equal(getWorkspaceDelegateTimeoutMs(cwd), undefined);
      assert.equal(getDelegateTimeoutMs(cwd), 1_800_000);
    }
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolves effort tiers: workspace overrides, null masks, shorthand parses", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agents-config-"));
  const cwd = join(root, "workspace");
  const home = join(root, "home");
  const previousHome = process.env.HOME;
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  process.env.HOME = home;

  const writeConfig = (filePath: string, value: unknown) => {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(value), "utf8");
  };
  const globalConfig = join(home, ".pi", "pi-agents.json");
  const workspaceConfig = join(cwd, ".pi", "pi-agents.json");

  try {
    assert.deepEqual(getDelegateEfforts(cwd), {});
    assert.equal(getDelegateEffort(cwd, "low"), undefined);

    writeConfig(globalConfig, {
      delegateEfforts: {
        low: "acme/cheap",
        medium: { model: "acme/mid", thinkingLevel: "medium" },
        high: { model: "acme/big", thinkingLevel: "sentient" },
      },
    });

    // A string is shorthand for a model-only tier; an unknown thinking level is
    // dropped without discarding the model.
    assert.deepEqual(getDelegateEfforts(cwd), {
      low: { model: "acme/cheap" },
      medium: { model: "acme/mid", thinkingLevel: "medium" },
      high: { model: "acme/big" },
    });
    assert.deepEqual(getDelegateEffort(cwd, "medium"), {
      model: "acme/mid",
      thinkingLevel: "medium",
    });

    // The workspace replaces a tier as a whole, masks one with null, and
    // leaves the others inherited.
    writeConfig(workspaceConfig, {
      delegateEfforts: {
        low: { thinkingLevel: "minimal" },
        medium: null,
        high: "acme/workspace-high",
      },
    });
    assert.deepEqual(getDelegateEfforts(cwd), {
      low: { thinkingLevel: "minimal" },
      high: { model: "acme/workspace-high" },
    });
    assert.equal(getDelegateEffort(cwd, "medium"), undefined);

    // A workspace null disables every tier instead of inheriting the global set.
    writeConfig(workspaceConfig, { delegateEfforts: null });
    assert.deepEqual(getDelegateEfforts(cwd), {});

    // A malformed map is ignored, so the global tiers still apply.
    writeConfig(workspaceConfig, { delegateEfforts: "loud" });
    assert.equal(getDelegateEfforts(cwd).low?.model, "acme/cheap");

    // A tier with neither a model nor a valid thinking level is not configured.
    writeConfig(workspaceConfig, {
      delegateEfforts: { high: { thinkingLevel: "sentient" } },
    });
    assert.equal(getDelegateEffort(cwd, "high")?.model, "acme/big");
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(root, { recursive: true, force: true });
  }
});
