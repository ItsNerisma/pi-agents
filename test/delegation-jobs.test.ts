import assert from "node:assert/strict";
import test from "node:test";
import {
  DelegationJobLimitError,
  DelegationJobUnknownError,
  DelegationJobs,
  DelegationWaitCancelled,
  summarizeJob,
} from "../extensions/delegation-jobs.ts";
import type { AgentResult } from "../extensions/types.ts";

function result(agent: string, output = "done"): AgentResult {
  return {
    agent,
    task: "task",
    exitCode: 0,
    output,
    stderr: "",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const meta = {
  agent: "explorer",
  task: "find the entry point",
  effort: "low" as const,
};

test("wait returns a cached result and marks the job done", async () => {
  const run = deferred<AgentResult>();
  const jobs = new DelegationJobs({ newId: () => "job-1" });

  try {
    const job = jobs.start(meta, () => run.promise);
    assert.equal(job.status, "running");
    assert.equal(jobs.get("job-1"), job);

    const waiting = jobs.wait("job-1");
    run.resolve(result("explorer"));
    const waited = await waiting;

    assert.equal(waited.output, "done");
    assert.equal(job.status, "done");
    assert.equal(job.consumed, true);
    assert.deepEqual(summarizeJob(job), {
      id: "job-1",
      agent: "explorer",
      task: "find the entry point",
      effort: "low",
      status: "done",
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      durationMs: (job.finishedAt ?? 0) - job.startedAt,
      resultAvailable: true,
      errorMessage: undefined,
    });

    // Idempotent: a late wait returns the same result from the cache.
    assert.equal(await jobs.wait("job-1"), waited);
  } finally {
    jobs.dispose();
  }
});

test("enforces the concurrent job limit", () => {
  const jobs = new DelegationJobs({
    maxRunning: 1,
    newId: (() => {
      let id = 0;
      return () => `job-${++id}`;
    })(),
  });
  const run = (signal: AbortSignal) =>
    new Promise<AgentResult>((resolve) => {
      signal.addEventListener("abort", () => resolve(result("explorer")), {
        once: true,
      });
    });

  try {
    jobs.start(meta, run);
    assert.throws(() => jobs.start(meta, run), DelegationJobLimitError);
  } finally {
    jobs.dispose();
  }
});

test("notifies when a job finishes unless a waiter is already active", async () => {
  const notified: string[] = [];
  const run = deferred<AgentResult>();
  const jobs = new DelegationJobs({
    newId: () => "job-1",
    onFinished: (job) => notified.push(job.id),
  });

  try {
    jobs.start(meta, () => run.promise);
    run.resolve(result("explorer"));
    await flush();
    assert.deepEqual(notified, ["job-1"]);
  } finally {
    jobs.dispose();
  }

  const waitedNotifications: string[] = [];
  const waitedRun = deferred<AgentResult>();
  const waitedJobs = new DelegationJobs({
    newId: () => "job-2",
    onFinished: (job) => waitedNotifications.push(job.id),
  });

  try {
    waitedJobs.start(meta, () => waitedRun.promise);
    const waiting = waitedJobs.wait("job-2");
    waitedRun.resolve(result("explorer"));
    await waiting;
    assert.deepEqual(waitedNotifications, []);
  } finally {
    waitedJobs.dispose();
  }
});

test("waitAll joins pending jobs and skips already consumed ones", async () => {
  let id = 0;
  const jobs = new DelegationJobs({ newId: () => `job-${++id}` });
  const first = deferred<AgentResult>();
  const second = deferred<AgentResult>();

  try {
    jobs.start(meta, () => first.promise);
    jobs.start({ ...meta, agent: "planner" }, () => second.promise);

    const waiting = jobs.waitAll();
    first.resolve(result("explorer"));
    second.resolve(result("planner"));
    const joined = await waiting;

    assert.deepEqual(
      joined.map((job) => job.id),
      ["job-1", "job-2"],
    );
    assert.deepEqual(await jobs.waitAll(), []);
  } finally {
    jobs.dispose();
  }
});

test("aborting a wait leaves the job running", async () => {
  const run = deferred<AgentResult>();
  const jobs = new DelegationJobs({ newId: () => "job-1" });
  const controller = new AbortController();

  try {
    const job = jobs.start(meta, () => run.promise);
    const waiting = jobs.wait("job-1", controller.signal);
    controller.abort();

    await assert.rejects(
      waiting,
      (error) =>
        error instanceof DelegationWaitCancelled && error.jobId === "job-1",
    );
    assert.equal(job.status, "running");
    assert.equal(job.waiters, 0);

    run.resolve(result("explorer"));
    assert.equal((await jobs.wait("job-1")).output, "done");
  } finally {
    jobs.dispose();
  }
});

test("a thrown runner becomes a failed result", async () => {
  const jobs = new DelegationJobs({ newId: () => "job-1" });

  try {
    jobs.start(meta, async () => {
      throw new Error("provider exploded");
    });
    const failed = await jobs.wait("job-1");

    assert.equal(failed.exitCode, 1);
    assert.match(failed.errorMessage ?? "", /provider exploded/);
  } finally {
    jobs.dispose();
  }
});

test("dispose aborts running jobs and drops cached results", async () => {
  const jobs = new DelegationJobs({ newId: () => "job-1" });
  const run = (signal: AbortSignal) =>
    new Promise<AgentResult>((resolve) => {
      signal.addEventListener("abort", () => resolve(result("explorer")), {
        once: true,
      });
    });

  const job = jobs.start(meta, run);
  jobs.dispose();
  await flush();

  assert.equal(job.controller.signal.aborted, true);
  assert.equal(job.status, "cancelled");
  assert.deepEqual(jobs.list(), []);
});

test("an unknown job id reports the known ids", async () => {
  const jobs = new DelegationJobs({ newId: () => "job-1" });

  try {
    jobs.start(meta, () => new Promise<AgentResult>(() => {}));
    await assert.rejects(
      jobs.wait("ghost"),
      (error) =>
        error instanceof DelegationJobUnknownError &&
        error.jobId === "ghost" &&
        error.knownIds.includes("job-1"),
    );
  } finally {
    jobs.dispose();
  }
});
