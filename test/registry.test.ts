import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_AGENT_TOOLS,
  discoverAgents,
  parseAgentMarkdown,
  resolveTools,
} from "../extensions/registry.ts";

const validAgent = `---
name: reviewer
description: Reviews code
tools: [read, ffgrep]
model: openai-codex/gpt-5.6-sol
thinkingLevel: high
---

Review the requested code.
`;

test("parseAgentMarkdown normalizes a valid agent", () => {
  const parsed = parseAgentMarkdown(validAgent, "project", "/tmp/reviewer.md");
  assert.equal(parsed.agent?.name, "reviewer");
  assert.deepEqual(parsed.agent?.tools, ["read", "ffgrep"]);
  assert.deepEqual(parsed.diagnostics, []);
});

test("parseAgentMarkdown reports strict frontmatter diagnostics", () => {
  const parsed = parseAgentMarkdown(
    validAgent
      .replace("name: reviewer", "name: Bad/Name")
      .replace("tools:", "unknown: value\ntools:"),
    "project",
    "/tmp/reviewer.md",
  );
  const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);
  assert.ok(codes.includes("unknown_field"));
  assert.ok(codes.includes("invalid_name"));
  assert.ok(codes.includes("filename_mismatch"));
});

test("parseAgentMarkdown rejects an empty prompt", () => {
  const parsed = parseAgentMarkdown(
    "---\nname: empty\ndescription: Empty\n---\n",
    "user",
    "/tmp/empty.md",
  );
  assert.ok(
    parsed.diagnostics.some((diagnostic) => diagnostic.code === "empty_prompt"),
  );
});

test("resolveTools injects the delegation helpers with delegate", () => {
  const parsed = parseAgentMarkdown(
    `---\nname: orchestrator\ndescription: Routes tasks\ndelegate: [explorer]\n---\n\nDecide.\n`,
    "project",
    "/tmp/orchestrator.md",
  );
  assert.ok(parsed.agent);
  assert.deepEqual(resolveTools(parsed.agent), [
    ...DEFAULT_AGENT_TOOLS,
    "delegate",
    "delegate_wait",
    "delegate_status",
  ]);

  const explicit = parseAgentMarkdown(
    `---\nname: orchestrator\ndescription: Routes tasks\ndelegate: [explorer]\ntools: [read, delegate]\n---\n\nDecide.\n`,
    "project",
    "/tmp/orchestrator.md",
  );
  assert.ok(explicit.agent);
  assert.deepEqual(resolveTools(explicit.agent), [
    "read",
    "delegate",
    "delegate_wait",
    "delegate_status",
  ]);

  const noDelegate = parseAgentMarkdown(
    `---\nname: reviewer\ndescription: Reviews\ntools: [read]\n---\n\nReview.\n`,
    "project",
    "/tmp/reviewer.md",
  );
  assert.ok(noDelegate.agent);
  assert.deepEqual(resolveTools(noDelegate.agent), ["read"]);

  // An explicit `delegate` tool also needs its helpers, even without a
  // frontmatter allow-list.
  const manual = parseAgentMarkdown(
    `---\nname: reviewer\ndescription: Reviews\ntools: [delegate]\n---\n\nReview.\n`,
    "project",
    "/tmp/reviewer.md",
  );
  assert.ok(manual.agent);
  assert.deepEqual(resolveTools(manual.agent), [
    "delegate",
    "delegate_wait",
    "delegate_status",
  ]);
});

test("parseAgentMarkdown handles delegate as a YAML list", () => {
  const md = `---
name: orchestrator
description: Routes tasks to specialists
delegate: [explorer, researcher]
---

Decide who handles what.
`;
  const parsed = parseAgentMarkdown(md, "project", "/tmp/orchestrator.md");
  assert.deepEqual(parsed.agent?.delegate, ["explorer", "researcher"]);
  assert.deepEqual(parsed.diagnostics, []);
});

test("parseAgentMarkdown handles delegate as a comma-separated string", () => {
  const md = `---
name: orchestrator
description: Routes tasks
delegate: explorer, researcher
---

Act.
`;
  const parsed = parseAgentMarkdown(md, "project", "/tmp/orchestrator.md");
  assert.deepEqual(parsed.agent?.delegate, ["explorer", "researcher"]);
  assert.deepEqual(parsed.diagnostics, []);
});

test("parseAgentMarkdown diagnoses duplicate delegates", () => {
  const md = `---
name: orchestrator
description: Routes tasks
delegate: [explorer, explorer, researcher]
---

Act.
`;
  const parsed = parseAgentMarkdown(md, "project", "/tmp/orchestrator.md");
  assert.deepEqual(parsed.agent?.delegate, [
    "explorer",
    "explorer",
    "researcher",
  ]);
  assert.ok(parsed.diagnostics.some((d) => d.code === "duplicate_delegate"));
});

test("parseAgentMarkdown returns undefined delegate when absent", () => {
  const parsed = parseAgentMarkdown(validAgent, "project", "/tmp/reviewer.md");
  assert.equal(parsed.agent?.delegate, undefined);
});

test("parseAgentMarkdown handles requiresTools as a YAML list", () => {
  const md = `---
name: researcher
description: Researches externally
tools: [web_explore]
requiresTools: [web_explore]
---

Research.
`;
  const parsed = parseAgentMarkdown(md, "project", "/tmp/researcher.md");
  assert.deepEqual(parsed.agent?.requiresTools, ["web_explore"]);
  assert.deepEqual(parsed.diagnostics, []);
});

test("parseAgentMarkdown returns undefined requiresTools when absent", () => {
  const parsed = parseAgentMarkdown(validAgent, "project", "/tmp/reviewer.md");
  assert.equal(parsed.agent?.requiresTools, undefined);
});

test("discovers project, global and system agents with precedence", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-agents-registry-"));
  const cwd = join(root, "project");
  const globalAgents = join(root, "agent-home", "agents");
  const projectAgents = join(cwd, ".pi", "agents");
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const agent = (name: string, description: string) =>
    `---\nname: ${name}\ndescription: ${description}\n---\n\nAct.\n`;
  mkdirSync(globalAgents, { recursive: true });
  mkdirSync(projectAgents, { recursive: true });
  writeFileSync(
    join(globalAgents, "agent-session-reviewer.md"),
    agent("agent-session-reviewer", "Global override"),
  );
  writeFileSync(
    join(globalAgents, "global-only.md"),
    agent("global-only", "Global"),
  );
  writeFileSync(
    join(projectAgents, "agent-session-reviewer.md"),
    agent("agent-session-reviewer", "Project override"),
  );
  writeFileSync(
    join(projectAgents, "local-only.md"),
    agent("local-only", "Local"),
  );
  process.env.PI_CODING_AGENT_DIR = join(root, "agent-home");

  try {
    const agents = discoverAgents(cwd);
    assert.deepEqual(
      agents.slice(0, 2).map(({ name, source }) => [name, source]),
      [
        ["agent-session-reviewer", "project"],
        ["local-only", "project"],
      ],
    );
    assert.equal(
      agents.find((item) => item.name === "global-only")?.source,
      "user",
    );
    assert.equal(
      agents.find((item) => item.name === "agent-session-reviewer")?.source,
      "project",
    );
    assert.equal(
      agents.filter((item) => item.name === "agent-session-reviewer").length,
      1,
    );
    assert.equal(
      agents.find((item) => item.name === "agent-architect")?.source,
      "system",
    );
    assert.equal(
      agents.find((item) => item.name === "agent-architect")?.model,
      undefined,
    );
    assert.equal(
      agents.find((item) => item.name === "agent-architect-web")?.source,
      "system",
    );
  } finally {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseAgentMarkdown: skills: false disables skills", () => {
  const md = `---
name: minimal
description: No skills agent
skills: false
---

Act.
`;
  const parsed = parseAgentMarkdown(md, "project", "/tmp/minimal.md");
  assert.equal(parsed.agent?.skills, false);
  assert.deepEqual(parsed.diagnostics, []);
});

test("parseAgentMarkdown: skills absent returns undefined", () => {
  const parsed = parseAgentMarkdown(validAgent, "project", "/tmp/reviewer.md");
  assert.equal(parsed.agent?.skills, undefined);
});

test("parseAgentMarkdown: skills as YAML list", () => {
  const md = `---
name: skilled
description: Has skills
skills: [alpha, beta]
---

Act.
`;
  const parsed = parseAgentMarkdown(md, "project", "/tmp/skilled.md");
  assert.deepEqual(parsed.agent?.skills, ["alpha", "beta"]);
  assert.deepEqual(parsed.diagnostics, []);
});

test("parseAgentMarkdown: skills empty list returns undefined", () => {
  const md = `---
name: unskilled
description: No skills
skills: []
---

Act.
`;
  const parsed = parseAgentMarkdown(md, "project", "/tmp/unskilled.md");
  assert.equal(parsed.agent?.skills, undefined);
});
