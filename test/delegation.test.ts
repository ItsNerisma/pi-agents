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
import {
  checkDelegationTarget,
  isSelfDelegateTarget,
  parseAgentMarkdown,
} from "../extensions/registry.ts";
import type { AgentConfig } from "../extensions/types.ts";

// prompt-build.ts imports sibling modules through production-style .js
// specifiers. Transpile that chain so this source-only test can load it.
const compiled = mkdtempSync(join(process.cwd(), ".delegation-test-"));
for (const name of ["registry", "effective-tools", "prompt-build"]) {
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
const { delegatesSnippet } = await import(
  pathToFileURL(join(compiled, "prompt-build.js")).href
);
rmSync(compiled, { recursive: true, force: true });

function agentWith(delegate?: string[]): AgentConfig {
  return {
    name: "planner",
    description: "Plans",
    systemPrompt: "Plan.",
    source: "project",
    filePath: "/tmp/planner.md",
    delegate,
  };
}

test("isSelfDelegateTarget matches the sentinel only", () => {
  assert.equal(isSelfDelegateTarget("self"), true);
  assert.equal(isSelfDelegateTarget(" SELF "), true);
  assert.equal(isSelfDelegateTarget("selfish"), false);
});

test("parseAgentMarkdown rejects a reserved `self` name", () => {
  const parsed = parseAgentMarkdown(
    `---\nname: self\ndescription: Shadow\n---\n\nAct.\n`,
    "project",
    "/tmp/self.md",
  );
  assert.equal(parsed.agent?.name, "self");
  assert.ok(
    parsed.diagnostics.some((d) => d.code === "reserved_name"),
    "expected a reserved_name diagnostic",
  );
});

test("checkDelegationTarget allows everything without an allow-list", () => {
  assert.equal(checkDelegationTarget(undefined, undefined), undefined);
  assert.equal(checkDelegationTarget(undefined, "explorer"), undefined);
  assert.equal(checkDelegationTarget(agentWith(), undefined), undefined);
  assert.equal(checkDelegationTarget(agentWith([]), "explorer"), undefined);
});

test("checkDelegationTarget refuses an agent-less request without `self`", () => {
  const refused = checkDelegationTarget(agentWith(["explorer"]), undefined);
  assert.ok(refused);
  assert.match(refused.message, /generic sub-agent/);
  assert.match(refused.message, /"self"/);
  assert.match(refused.errorMessage, /does not include "self"/);
});

test("checkDelegationTarget permits `self` and listed agents", () => {
  const agent = agentWith(["self", "explorer"]);
  assert.equal(checkDelegationTarget(agent, undefined), undefined);
  assert.equal(checkDelegationTarget(agent, "explorer"), undefined);
  assert.equal(checkDelegationTarget(agent, "EXPLORER"), undefined);

  const refused = checkDelegationTarget(agent, "ghost");
  assert.ok(refused);
  assert.match(refused.message, /Allowed targets: self, explorer/);
  assert.match(refused.errorMessage, /"ghost" is not in planner's/);
});

test("delegatesSnippet documents generic delegation without flagging `self`", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-agents-delegates-"));
  mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
  writeFileSync(
    join(cwd, ".pi", "agents", "explorer.md"),
    `---\nname: explorer\ndescription: Explores code\n---\n\nExplore.\n`,
  );

  try {
    const selfOnly = delegatesSnippet(["self"], cwd);
    assert.deepEqual(selfOnly.missing, []);
    assert.match(selfOnly.snippet, /omitting `agent`/);

    const mixed = delegatesSnippet(["self", "explorer", "ghost"], cwd);
    assert.deepEqual(mixed.missing, ["ghost"]);
    assert.match(mixed.snippet, /<name>explorer<\/name>/);
    assert.match(mixed.snippet, /omitting `agent`/);

    const agentsOnly = delegatesSnippet(["explorer"], cwd);
    assert.deepEqual(agentsOnly.missing, []);
    assert.doesNotMatch(agentsOnly.snippet, /omitting `agent`/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
