import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { flowTemplate, type flowAction, type flowRow } from './remote.js';
type Flow = z.infer<typeof flowRow>;

export function nextDaily(time: string, now: number) {
  const next = new Date(now);
  next.setHours(Number(time.slice(0, 2)), Number(time.slice(3)), 0, 0);
  if (+next <= now) next.setDate(next.getDate() + 1);
  return +next;
}

export class Workflows {
  private rows: Flow[] = [];
  private queue: Promise<unknown>;
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(load: () => Promise<Flow[]>, private save: (rows: Flow[]) => Promise<void>,
    private send: (session: string, id: string, text: string, harness: string) => Promise<void>) {
    this.queue = load().then(rows => {
      this.rows = rows;
      for (const row of rows) if (row.status === 'running' || row.status === 'queued') {
        row.status = 'failed';
        row.error = '上次执行已中断，请核对结果再重试';
      }
      this.arm();
    }).catch(error => { this.problem = error; });
  }
  private problem?: unknown;

  private serial(work: () => Promise<void>) {
    const run = this.queue.then(async () => {
      if (this.problem) throw this.problem;
      if (this.stopped) return;
      await work();
      this.arm();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private arm() {
    clearTimeout(this.timer);
    if (this.stopped) return;
    const next = Math.min(...this.rows.flatMap(row => row.next && row.status !== 'paused' ? [row.next] : []));
    if (!Number.isFinite(next)) return;
    this.timer = setTimeout(() => {
      void this.serial(async () => {
        for (const row of this.rows) if (row.next && row.next <= Date.now() && row.status !== 'paused') {
          row.next = nextDaily(row.time, Date.now());
          if (row.status === 'ready' || row.status === 'done') this.enqueue(row);
        }
        await this.dispatch();
      }).catch(() => {}); // A failed save is retried by the next change; only an unreadable file stops the workflows.
    }, Math.max(0, next - Date.now()));
    this.timer.unref();
  }

  private enqueue(row: Flow) {
    row.step = 0;
    row.status = row.steps[0]!.approval ? 'approval' : 'queued';
    delete row.error;
  }

  private async persist() { await this.save(this.rows); }

  private async dispatch() {
    for (const row of this.rows) {
      if (row.status !== 'queued' || this.rows.some(r => r.sessionId === row.sessionId && r.status === 'running')) continue;
      row.rpc = 'workflow-' + randomUUID();
      row.status = 'running';
      delete row.error;
      await this.persist();
      if (this.stopped) return;
      try { await this.send(row.sessionId, row.rpc, row.steps[row.step]!.text, row.harness); }
      catch (error) { row.status = 'failed'; row.error = String(error).slice(0, 300); }
    }
    await this.persist();
  }

  async edit(sessionId: string, action: z.infer<typeof flowAction>, id?: string, template?: unknown, harness = '') {
    await this.serial(async () => {
      if (action === 'list') return;
      if (action === 'add') {
        const config = flowTemplate.parse(template);
        this.rows.push({ ...config, id: randomUUID(), sessionId, harness, status: 'ready', step: 0,
          ...(config.trigger === 'daily' ? { next: nextDaily(config.time, Date.now()) } : {}) });
      } else {
        const row = this.rows.find(r => r.sessionId === sessionId && r.id === id);
        if (!row) throw new Error('工作流不存在');
        if (action === 'remove' && row.status !== 'running') this.rows.splice(this.rows.indexOf(row), 1);
        else if (action === 'pause') row.status = 'paused';
        else if (action === 'run' && ['ready','done'].includes(row.status)) this.enqueue(row);
        else if (action === 'resume' && row.status === 'paused') {
          row.status = 'ready';
          if (row.trigger === 'daily') row.next = nextDaily(row.time, Date.now());
        } else if ((action === 'approve' && row.status === 'approval') || (action === 'resume' && row.status === 'failed')) row.status = 'queued';
        else throw new Error('工作流状态已变化，请刷新');
      }
      await this.dispatch();
    });
    return this.rows.filter(r => r.sessionId === sessionId).map(r => ({ ...r }));
  }

  async end(sessionId: string, outcome: string, ids: string[], testFailed: boolean) {
    await this.serial(async () => {
      const local = this.rows.filter(row => row.sessionId === sessionId);
      if (!local.length) return;
      const current = local.find(row => row.status === 'running');
      if (current) {
        if (!current.rpc || !ids.includes(current.rpc)) return;
        if (outcome !== 'completed' || testFailed) {
          current.status = 'failed';
          current.error = testFailed ? '测试失败' : outcome;
        } else if (current.step + 1 === current.steps.length) current.status = 'done';
        else current.status = current.steps[++current.step]!.approval ? 'approval' : 'queued';
      } else {
        if (ids.some(id => id.startsWith('workflow-'))) return;
        for (const row of local) if (['ready', 'done'].includes(row.status) &&
          (testFailed ? row.trigger === 'testFailed' : outcome === 'completed' && row.trigger === 'completed')) this.enqueue(row);
      }
      await this.dispatch();
    });
  }
  stop() { this.stopped = true; clearTimeout(this.timer); }
}
