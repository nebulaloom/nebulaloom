import { randomUUID } from 'node:crypto';
import type { ScheduledJobKind, ScheduledJobRecord } from '@nebulaloom/protocol';
import type { ScheduleJobOptions, ScheduledJobHandler } from '@nebulaloom/sdk';
import type { KernelDatabase } from './db.js';

/**
 * Parses a single standard 5-field cron component ("*", "* /n", "a", "a-b", "a,b,c").
 * Zero external dependencies, deterministic UTC evaluation.
 */
function parseCronField(field: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of field.trim().split(',')) {
    if (!part) continue;
    const [rangeRaw, stepRaw] = part.split('/');
    const step = stepRaw !== undefined ? Number(stepRaw) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step "${part}"`);
    }
    let start = min;
    let end = max;
    if (rangeRaw && rangeRaw !== '*') {
      if (rangeRaw.includes('-')) {
        const parts = rangeRaw.split('-');
        const a = Number(parts[0]);
        const b = Number(parts[1]);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) {
          throw new Error(`Invalid cron range "${part}"`);
        }
        start = a;
        end = b;
      } else {
        const v = Number(rangeRaw);
        if (!Number.isInteger(v) || v < min || v > max) {
          throw new Error(`Invalid cron value "${part}"`);
        }
        start = v;
        end = stepRaw !== undefined ? max : v;
      }
    }
    for (let i = start; i <= end; i += step) {
      out.add(i);
    }
  }
  if (out.size === 0) {
    throw new Error(`Empty cron field "${field}"`);
  }
  return out;
}

/** Computes the next UTC Date strictly after `from` matching a 5-field cron expression. */
export function computeNextCronDate(cronExpr: string, from: Date = new Date()): Date {
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Cron expression must have 5 fields (min hour dom mon dow), got "${cronExpr}"`);
  }
  const mins = parseCronField(fields[0]!, 0, 59);
  const hours = parseCronField(fields[1]!, 0, 23);
  const doms = parseCronField(fields[2]!, 1, 31);
  const months = parseCronField(fields[3]!, 1, 12);
  const rawDows = parseCronField(fields[4]!, 0, 7);
  const dows = new Set<number>();
  for (const d of rawDows) dows.add(d === 7 ? 0 : d);

  const cursor = new Date(from.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  // Bounded search up to 366 days ahead (guaranteed termination)
  const limit = cursor.getTime() + 366 * 24 * 60 * 60 * 1000;
  while (cursor.getTime() <= limit) {
    if (!months.has(cursor.getUTCMonth() + 1)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!doms.has(cursor.getUTCDate()) || !dows.has(cursor.getUTCDay())) {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!hours.has(cursor.getUTCHours())) {
      cursor.setUTCHours(cursor.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (!mins.has(cursor.getUTCMinutes())) {
      cursor.setUTCMinutes(cursor.getUTCMinutes() + 1, 0, 0);
      continue;
    }
    return cursor;
  }
  throw new Error(`Could not compute next run time for cron "${cronExpr}"`);
}

/**
 * Persistent Workspace-Scoped Plugin Job Scheduler.
 * Supports one-shot delayed jobs, recurring intervals, and 5-field UTC cron expressions.
 * Jobs survive process restarts via `core_scheduled_jobs` and always execute inside
 * the owning workspace context.
 */
export class PluginScheduler {
  private readonly handlers = new Map<string, ScheduledJobHandler>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly db: KernelDatabase,
    private readonly runInWorkspace: <T>(workspaceId: string, fn: () => Promise<T>) => Promise<T>,
    private readonly tickMs = 5_000
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runDueJobsNow();
    }, this.tickMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private handlerKey(pluginId: string, jobKey: string): string {
    return `${pluginId}:${jobKey}`;
  }

  registerHandler(pluginId: string, jobKey: string, handler: ScheduledJobHandler): () => void {
    const key = this.handlerKey(pluginId, jobKey);
    this.handlers.set(key, handler);
    return () => {
      if (this.handlers.get(key) === handler) {
        this.handlers.delete(key);
      }
    };
  }

  unregisterPluginHandlers(pluginId: string): void {
    const prefix = `${pluginId}:`;
    for (const key of [...this.handlers.keys()]) {
      if (key.startsWith(prefix)) {
        this.handlers.delete(key);
      }
    }
  }

  async schedule(
    pluginId: string,
    workspaceId: string,
    options: ScheduleJobOptions
  ): Promise<ScheduledJobRecord> {
    const jobKey = String(options.jobKey ?? '').trim();
    if (!jobKey || jobKey.length > 100) {
      throw new Error('jobKey must be a non-empty string (<= 100 chars)');
    }
    if (options.handler) {
      this.registerHandler(pluginId, jobKey, options.handler);
    }

    const now = new Date();
    let scheduleKind: ScheduledJobKind;
    let cronExpr: string | null = null;
    let intervalMs: number | null = null;
    let nextRunAt: Date;

    if (options.cron) {
      scheduleKind = 'cron';
      cronExpr = options.cron.trim();
      nextRunAt = computeNextCronDate(cronExpr, now);
    } else if (options.intervalMs !== undefined) {
      const iv = Math.floor(Number(options.intervalMs));
      if (!Number.isFinite(iv) || iv < 1000) {
        throw new Error('intervalMs must be at least 1000ms');
      }
      scheduleKind = 'interval';
      intervalMs = iv;
      nextRunAt = new Date(now.getTime() + iv);
    } else if (options.runAt !== undefined) {
      scheduleKind = 'once';
      nextRunAt = options.runAt instanceof Date ? options.runAt : new Date(options.runAt);
      if (Number.isNaN(nextRunAt.getTime())) {
        throw new Error('Invalid runAt timestamp');
      }
    } else if (options.delayMs !== undefined) {
      const delay = Math.max(0, Math.floor(Number(options.delayMs)));
      scheduleKind = 'once';
      nextRunAt = new Date(now.getTime() + delay);
    } else {
      throw new Error('Schedule must specify one of: cron, intervalMs, runAt, or delayMs');
    }

    return this.db.upsertScheduledJob({
      id: `job_${randomUUID().slice(0, 12)}`,
      workspaceId,
      pluginId,
      jobKey,
      scheduleKind,
      cronExpr,
      intervalMs,
      nextRunAt: nextRunAt.toISOString(),
      payload: options.payload ?? {},
    });
  }

  async cancel(pluginId: string, workspaceId: string, jobKey: string): Promise<boolean> {
    return this.db.deleteScheduledJob(workspaceId, pluginId, jobKey);
  }

  async listJobs(workspaceId: string, pluginId?: string): Promise<ScheduledJobRecord[]> {
    return this.db.listScheduledJobs(workspaceId, pluginId);
  }

  /** Executes all currently due scheduled jobs once (also used directly in deterministic tests) */
  async runDueJobsNow(now: Date = new Date()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    let executed = 0;
    try {
      const dueJobs = await this.db.listDueScheduledJobs(now.toISOString());
      for (const job of dueJobs) {
        const handler = this.handlers.get(this.handlerKey(job.pluginId, job.jobKey));
        if (!handler) continue;
        executed++;
        let lastError: string | null = null;
        try {
          await this.runInWorkspace(job.workspaceId, async () => {
            await handler(job);
          });
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }

        let nextRunAt: string | null = null;
        let nextStatus: ScheduledJobRecord['status'] = 'active';
        if (job.scheduleKind === 'once') {
          nextStatus = lastError ? 'failed' : 'completed';
          nextRunAt = null;
        } else if (job.scheduleKind === 'interval' && job.intervalMs) {
          nextRunAt = new Date(now.getTime() + job.intervalMs).toISOString();
        } else if (job.scheduleKind === 'cron' && job.cronExpr) {
          try {
            nextRunAt = computeNextCronDate(job.cronExpr, now).toISOString();
          } catch (e) {
            lastError = e instanceof Error ? e.message : String(e);
            nextStatus = 'failed';
          }
        }

        await this.db.recordScheduledJobRun({
          id: job.id,
          status: nextStatus,
          nextRunAt,
          lastRunAt: now.toISOString(),
          lastError,
        });
      }
    } finally {
      this.ticking = false;
    }
    return executed;
  }
}
