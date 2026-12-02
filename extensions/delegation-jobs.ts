/**
 * Background delegation jobs.
 *
 * `delegate background=true` returns a handle immediately; the job keeps the
 * sub-agent promise, its result and its lifecycle. `wait` is the only way to
 * consume a result and is idempotent. Results stay cached for the session so a
 * late or repeated wait can always recover the output.
 */

import { randomUUID } from "node:crypto";
import type { DelegateEffortLevel } from "./config.js";
import type {
  AgentResult,
  DelegationJobStatus,
  DelegationJobSummary,
} from "./types.js";

export interface DelegationJob {
  id: string;
  agent: string;
  task: string;
  effort?: DelegateEffortLevel;
  status: DelegationJobStatus;
  startedAt: number;
  finishedAt?: number;
  result?: AgentResult;
  /** Number of `wait` calls currently awaiting this job. */
  waiters: number;
  /** Set once a result has been returned by a wait; used to keep `all` short. */
  consumed: boolean;
  controller: AbortController;
  promise: Promise<AgentResult>;
}

export interface DelegationJobMeta {
  agent: string;
  task: string;
  effort?: DelegateEffortLevel;
}

export type DelegationJobRunner = (signal: AbortSignal) => Promise<AgentResult>;

export interface DelegationJobsOptions {
  /** Maximum number of simultaneously running jobs. */
  maxRunning?: number;
  /** Maximum number of jobs kept in memory, completed ones evicted first. */
  maxRetained?: number;
  /** Called when a job finishes and nobody is already waiting on it. */
  onFinished?: (job: DelegationJob) => void;
  /** Job id generator, injectable for tests. */
  newId?: () => string;
}

export class DelegationJobLimitError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`At most ${limit} background delegations can run at once.`);
    this.name = "DelegationJobLimitError";
    this.limit = limit;
  }
}

export class DelegationJobUnknownError extends Error {
  readonly jobId: string;
  readonly knownIds: string[];

  constructor(jobId: string, knownIds: string[]) {
    super(`Unknown background delegation "${jobId}".`);
    this.name = "DelegationJobUnknownError";
    this.jobId = jobId;
    this.knownIds = knownIds;
  }
}

export class DelegationWaitCancelled extends Error {
  readonly jobId: string;

  constructor(jobId: string) {
    super(`Waiting for background delegation "${jobId}" was cancelled.`);
    this.name = "DelegationWaitCancelled";
    this.jobId = jobId;
  }
}

const DEFAULT_MAX_RUNNING = 3;
const DEFAULT_MAX_RETAINED = 20;

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
};

function failedResult(meta: DelegationJobMeta, error: unknown): AgentResult {
  return {
    agent: meta.agent,
    task: meta.task,
    exitCode: 1,
    output: "",
    stderr: "",
    usage: ZERO_USAGE,
    effort: meta.effort,
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

/** Races a promise against an AbortSignal without leaking the abort listener. */
function waitWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbort: () => Error,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(onAbort());

  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(onAbort());
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

/** Snapshot used by `delegate_status` and the TUI. */
export function summarizeJob(job: DelegationJob): DelegationJobSummary {
  return {
    id: job.id,
    agent: job.agent,
    task: job.task,
    effort: job.effort,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    durationMs: (job.finishedAt ?? Date.now()) - job.startedAt,
    resultAvailable: job.result !== undefined,
    errorMessage: job.result?.errorMessage,
  };
}

/**
 * Registry of background delegations for one session.
 *
 * The class is deliberately independent of pi and of `runAgent`: tests inject
 * a fake runner, and delegate.ts wires the real one. A job never rejects; a
 * thrown runner error becomes an `AgentResult` with `exitCode: 1`, so `wait`
 * has a single, reliable return shape.
 */
export class DelegationJobs {
  private readonly jobs = new Map<string, DelegationJob>();
  private readonly maxRunning: number;
  private readonly maxRetained: number;
  private readonly onFinished?: (job: DelegationJob) => void;
  private readonly newId: () => string;
  private disposed = false;

  constructor(options: DelegationJobsOptions = {}) {
    this.maxRunning = options.maxRunning ?? DEFAULT_MAX_RUNNING;
    this.maxRetained = options.maxRetained ?? DEFAULT_MAX_RETAINED;
    this.onFinished = options.onFinished;
    this.newId = options.newId ?? (() => randomUUID().slice(0, 8));
  }

  /** Starts a job and returns its handle immediately. */
  start(meta: DelegationJobMeta, run: DelegationJobRunner): DelegationJob {
    if (this.disposed) {
      throw new Error("Delegation jobs are no longer available.");
    }
    if (this.running().length >= this.maxRunning) {
      throw new DelegationJobLimitError(this.maxRunning);
    }

    let resolveJob!: (result: AgentResult) => void;
    const promise = new Promise<AgentResult>((resolve) => {
      resolveJob = resolve;
    });
    const controller = new AbortController();
    const job: DelegationJob = {
      id: this.nextId(),
      ...meta,
      status: "running",
      startedAt: Date.now(),
      waiters: 0,
      consumed: false,
      controller,
      promise,
    };
    this.jobs.set(job.id, job);
    this.prune();

    void (async () => {
      let result: AgentResult;
      try {
        result = await run(controller.signal);
      } catch (error) {
        result = failedResult(meta, error);
      }

      job.result = result;
      job.status = this.disposed
        ? "cancelled"
        : result.exitCode === 0 && !result.errorMessage
          ? "done"
          : "failed";
      job.finishedAt = Date.now();

      if (!this.disposed && job.waiters === 0) {
        try {
          this.onFinished?.(job);
        } catch {
          // The result is cached regardless; a failed notification must not
          // leave a waiter hanging.
        }
      }
      resolveJob(result);
    })();

    return job;
  }

  get(id: string): DelegationJob | undefined {
    return this.jobs.get(id);
  }

  list(): DelegationJob[] {
    return [...this.jobs.values()];
  }

  running(): DelegationJob[] {
    return this.list().filter((job) => job.status === "running");
  }

  /**
   * Waits for one job. The result is cached, so repeated or late calls return
   * the same value. Aborting the wait leaves the job running.
   */
  async wait(id: string, signal?: AbortSignal): Promise<AgentResult> {
    const job = this.jobs.get(id);
    if (!job) {
      throw new DelegationJobUnknownError(id, [...this.jobs.keys()]);
    }
    return this.awaitJob(job, signal);
  }

  /**
   * Waits for every pending job: running ones plus completed ones whose result
   * has not been consumed yet. Consumed jobs are skipped to keep the output
   * focused on the current batch.
   */
  async waitAll(signal?: AbortSignal): Promise<DelegationJob[]> {
    const pending = this.list().filter(
      (job) => job.status === "running" || !job.consumed,
    );
    await Promise.all(pending.map((job) => this.awaitJob(job, signal)));
    return pending;
  }

  /** Aborts running jobs and drops every cached result. */
  dispose(): void {
    this.disposed = true;
    for (const job of this.jobs.values()) {
      if (job.status === "running") {
        job.status = "cancelled";
        job.controller.abort();
      }
    }
    this.jobs.clear();
  }

  private async awaitJob(
    job: DelegationJob,
    signal?: AbortSignal,
  ): Promise<AgentResult> {
    job.waiters++;
    try {
      const result = await waitWithAbort(
        job.promise,
        signal,
        () => new DelegationWaitCancelled(job.id),
      );
      job.consumed = true;
      return result;
    } finally {
      job.waiters--;
    }
  }

  private nextId(): string {
    for (let attempt = 0; attempt < 10; attempt++) {
      const id = this.newId();
      if (!this.jobs.has(id)) return id;
    }
    return `${this.newId()}-${Date.now()}`;
  }

  private prune(): void {
    if (this.jobs.size <= this.maxRetained) return;

    const completed = this.list()
      .filter((job) => job.status !== "running" && job.waiters === 0)
      .sort(
        (a, b) =>
          Number(a.consumed) - Number(b.consumed) ||
          (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt),
      );
    for (const job of completed) {
      if (this.jobs.size <= this.maxRetained) break;
      this.jobs.delete(job.id);
    }
  }
}
