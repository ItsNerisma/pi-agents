import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

// `delegate` imports sibling modules through .js specifiers and pulls in the
// SDK, so the whole chain is transpiled into a directory inside the package to
// keep node_modules resolution working.
const compiled = mkdtempSync(join(process.cwd(), ".delegation-tool-test-"));
for (const name of [
  "registry",
  "effective-tools",
  "prompt-build",
  "config",
  "delegation-jobs",
  "runner",
  "delegate",
]) {
  const source = readFileSync(
    join(process.cwd(), "extensions", `${name}.ts`),
    "utf8",
  );
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  writeFileSync(join(compiled, `${name}.js`), output);
}
const {
  registerDelegateTool,
  genericTarget,
  resolveAgentModel,
  resolveEffortSelection,
  notifyBackgroundFinished,
  failureText,
} = await import(pathToFileURL(join(compiled, "delegate.js")).href);
rmSync(compiled, { recursive: true, force: true });

const plannerMarkdown = (delegate: string) =>
  `---\nname: planner\ndescription: Plans\ndelegate: ${delegate}\ntools: [delegate]\n---\n\nPlan.\n`;

function harness(
  cwd: string,
  activeAgent: string | null,
  activeTools: string[],
  modelRegistry: {
    find(provider: string, id: string): any;
    getAll(): any[];
  } = {
    find: () => undefined,
    getAll: () => [],
  },
) {
  const tools = new Map<string, any>();
  const pi = {
    on() {},
    registerTool(tool: any) {
      tools.set(tool.name, tool);
    },
    getActiveTools() {
      return activeTools;
    },
    getThinkingLevel() {
      return "low";
    },
  };
  registerDelegateTool(pi as any, () => activeAgent);
  const ctx = {
    cwd,
    model: { provider: "acme", id: "m-1" },
    modelRegistry,
    thinkingLevel: "high",
    sessionManager: {
      getSessionDir: () => join(cwd, "sessions"),
      getSessionFile: () => join(cwd, "sessions", "parent.jsonl"),
    },
  };
  const executeTool = (name: string, params: object) =>
    tools
      .get(name)
      .execute("call", params, new AbortController().signal, undefined, ctx);
  const execute = (params: object) => executeTool("delegate", params);
  return {
    execute,
    executeTool,
    tool: (name: string) => tools.get(name),
  };
}

test("delegate refuses an agent-less call outside the active allow-list", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-agents-delegate-"));
  mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "agents", "planner.md"),
    plannerMarkdown("[code-explorer]"),
  );

  try {
    const { execute } = harness(cwd, "planner", ["delegate", "read"]);
    const result = await execute({ task: "explore" });

    assert.equal(result.details.exitCode, 1);
    assert.match(result.content[0].text, /generic sub-agent/);
    assert.match(result.content[0].text, /"self"/);
    assert.match(result.details.errorMessage, /allow-list/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("delegate keeps refusing unknown named agents", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-agents-delegate-"));

  try {
    // No active agent, so no allow-list: the unknown name is what refuses.
    const { execute } = harness(cwd, null, ["delegate"]);
    const result = await execute({ agent: "ghost", task: "explore" });

    assert.equal(result.details.exitCode, 1);
    assert.match(result.content[0].text, /Unknown agent "ghost"/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("genericTarget inherits the caller's setup and never widens tool access", () => {
  const pi = {
    getActiveTools() {
      return ["delegate", "read", "bash"];
    },
  };
  const callerModel = {
    provider: "acme",
    id: "m-1",
    api: "openai-completions",
  } as any;
  const inherited = genericTarget(
    pi as any,
    { cwd: "/tmp/work", model: callerModel },
    "high",
    null,
  );
  assert.equal(inherited.kind, "generic");
  assert.deepEqual(inherited.tools, ["read", "bash"]);
  assert.equal(inherited.model, "acme/m-1");
  // The resolved model travels with the target: the sub-session's own registry
  // does not know providers registered at runtime by other extensions.
  assert.equal(inherited.resolvedModel, callerModel);
  assert.equal(inherited.thinkingLevel, "high");

  // A parent restricted to pi-agents' own tools must hand down an empty list,
  // not `undefined` — `undefined` would grant the SDK's default tools.
  const restricted = genericTarget(
    { getActiveTools: () => ["delegate"] } as any,
    { cwd: "/tmp/work" },
    undefined,
    "planner",
  );
  assert.deepEqual(restricted.tools, []);
  assert.equal(restricted.model, undefined);
  assert.equal(restricted.resolvedModel, undefined);
});

test("resolveAgentModel mirrors the spec lookup of the runner", () => {
  const fast = { provider: "openai-codex-fast", id: "gpt-6-luna" };
  const registry = {
    find: (provider: string, id: string) =>
      provider === fast.provider && id === fast.id ? fast : undefined,
    getAll: () => [fast],
  };

  assert.equal(
    resolveAgentModel(registry, "openai-codex-fast/gpt-6-luna"),
    fast,
  );
  // Bare ids match on the model id alone, like runner.resolveModel.
  assert.equal(resolveAgentModel(registry, "gpt-6-luna"), fast);
  // An unknown provider must not silently resolve to something else.
  assert.equal(resolveAgentModel(registry, "ghost/gpt-6-luna"), undefined);
  assert.equal(resolveAgentModel(registry, "ghost"), undefined);
});

test("delegate refuses an agent whose declared model does not resolve", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-agents-delegate-"));
  mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "agents", "planner.md"),
    "---\nname: planner\ndescription: Plans\nmodel: ghost/gpt-6-luna\n---\n\nPlan.\n",
  );

  try {
    const { execute } = harness(cwd, null, ["delegate"]);
    const result = await execute({ agent: "planner", task: "explore" });

    assert.equal(result.details.exitCode, 1);
    assert.match(result.content[0].text, /is not available/);
    assert.match(result.content[0].text, /ghost\/gpt-6-luna/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("resolveEffortSelection resolves tiers and refuses unknown ones", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-agents-delegate-"));
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  const writeEfforts = (efforts: unknown) =>
    writeFileSync(
      join(cwd, ".pi", "pi-agents.json"),
      JSON.stringify({ delegateEfforts: efforts }),
    );

  const cheap = { provider: "acme", id: "cheap" };
  const mid = { provider: "acme", id: "mid" };
  const registry = {
    find: (provider: string, id: string) =>
      [cheap, mid].find((m) => m.provider === provider && m.id === id),
    getAll: () => [cheap, mid],
  };

  try {
    writeEfforts({
      low: { model: "acme/cheap", thinkingLevel: "low" },
      medium: "acme/mid",
      high: { thinkingLevel: "xhigh" },
    });

    assert.deepEqual(resolveEffortSelection(cwd, "low", registry), {
      effort: {
        level: "low",
        model: { spec: "acme/cheap", resolved: cheap },
        thinkingLevel: "low",
      },
    });
    assert.deepEqual(resolveEffortSelection(cwd, "medium", registry), {
      effort: { level: "medium", model: { spec: "acme/mid", resolved: mid } },
    });
    // A tier can tune only the thinking level.
    assert.deepEqual(resolveEffortSelection(cwd, "high", registry), {
      effort: { level: "high", thinkingLevel: "xhigh" },
    });

    // A workspace null masks the tier while the others stay available.
    writeEfforts({
      low: { model: "acme/cheap", thinkingLevel: "low" },
      medium: "acme/mid",
      high: null,
    });
    const missing = resolveEffortSelection(cwd, "high", registry);
    assert.equal(missing.effort, undefined);
    assert.match(missing.message ?? "", /Effort "high" is not configured/);
    assert.match(missing.message ?? "", /Configured efforts: low, medium/);
    assert.match(missing.message ?? "", /delegateEfforts\.high/);

    writeEfforts({ low: { model: "ghost/missing" } });
    const unavailable = resolveEffortSelection(cwd, "low", registry);
    assert.equal(unavailable.effort, undefined);
    assert.match(unavailable.message ?? "", /is not available/);
    assert.match(unavailable.message ?? "", /delegateEfforts\.low\.model/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("delegate registers the background helpers", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-agents-delegate-"));

  try {
    const { tool, executeTool } = harness(cwd, null, ["delegate"]);
    assert.ok(tool("delegate_wait"));
    assert.ok(tool("delegate_status"));
    assert.ok(
      (tool("delegate").parameters as any).properties.background,
      "background parameter is declared",
    );

    const wait = await executeTool("delegate_wait", {});
    assert.match(wait.content[0].text, /Pass jobId/);

    const status = await executeTool("delegate_status", {});
    assert.match(status.content[0].text, /No background delegations/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("delegate refuses an unconfigured effort before starting a sub-agent", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-agents-delegate-"));
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "pi-agents.json"),
    // `high: null` masks any global tier, so this test does not depend on the
    // developer's own ~/.pi/pi-agents.json.
    JSON.stringify({
      delegateEfforts: { low: "acme/cheap", medium: "acme/mid", high: null },
    }),
  );

  try {
    const { execute } = harness(cwd, null, ["delegate"]);
    const result = await execute({ task: "explore", effort: "high" });

    assert.equal(result.details.exitCode, 1);
    assert.equal(result.details.effort, "high");
    assert.match(result.content[0].text, /Effort "high" is not configured/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the completion message points at the job, not its result", () => {
  let message: any;
  let options: any;
  const pi = {
    sendMessage(nextMessage: any, nextOptions: any) {
      message = nextMessage;
      options = nextOptions;
    },
  };
  const job = {
    id: "job-1",
    agent: "code-explorer",
    task: "find the entry point",
    effort: "low",
    status: "done",
    startedAt: 1_000,
    finishedAt: 5_000,
    result: {
      agent: "code-explorer",
      task: "find the entry point",
      exitCode: 0,
      output: "SECRET RESULT",
      stderr: "",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 },
    },
  } as any;

  notifyBackgroundFinished(pi as any, job);

  assert.equal(message.customType, "pi-agents/delegation");
  assert.equal(message.display, true);
  assert.match(message.content, /Background delegation job-1/);
  assert.match(message.content, /delegate_wait/);
  assert.doesNotMatch(message.content, /SECRET RESULT/);
  assert.deepEqual(options, { deliverAs: "followUp", triggerTurn: true });
  assert.equal(message.details.jobId, "job-1");
  assert.equal(message.details.status, "done");
});

test("failureText keeps the error, the sub-session and the partial work", () => {
  const text = failureText("subagent", '429: {"type":"rate_limit_error"}', {
    sessionId: "0a1b2c",
    sessionFile: "/tmp/sessions/2026-11-29_0a1b2c.jsonl",
    output: "[OK] bash | ls\nFound the call site.",
  });

  assert.match(text, /^FAILED: subagent — 429/);
  assert.match(text, /\/tmp\/sessions\/2026-11-29_0a1b2c\.jsonl/);
  assert.match(text, /pi --session 0a1b2c/);
  assert.match(text, /Work done before the failure:/);
  assert.match(text, /Found the call site\./);
});

test("failureText stays short when nothing ran", () => {
  const text = failureText("planner", 'Unknown agent "ghost".', {
    output: "",
  });

  assert.equal(text, 'FAILED: planner — Unknown agent "ghost".');
});
