import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

export const renameRequest = z.object({ title: z.string().trim().min(1).max(512) }).strict();
export const directoryRequest = z.object({ path: z.string().min(1).refine(isAbsolute, '工作目录必须是绝对路径') }).strict();

export type SessionCommand = 'models' | 'rename' | 'directory' | 'team';
const COMMANDS: readonly string[] = ['models', 'rename', 'directory', 'team'] satisfies SessionCommand[];

/** Loopback-only, per-source credentials; no Host Runtime or global CLI configuration. */
export class DelegationBridge {
  private server?: Server;
  private starting?: Promise<string>;
  private closed = false;
  private readonly pending = new Set<Promise<unknown>>();
  private readonly tokens = new Map<string, string>();
  constructor(private readonly call: (source: string, method: SessionCommand, input: unknown) => Promise<unknown>) {}

  async environment(source: string): Promise<Record<string, string>> {
    if (this.closed) throw new Error('DSH delegation is closed');
    const endpoint = await (this.starting ??= this.listen());
    if (this.closed) throw new Error('DSH delegation is closed');
    const token = randomBytes(32).toString('hex');
    this.tokens.set(token, source);
    return { DSH_DELEGATE_ENDPOINT: endpoint, DSH_DELEGATE_TOKEN: token };
  }

  /** Ends one issued credential once the process holding it is closed. */
  revoke(token: string): void { this.tokens.delete(token); }

  private listen(): Promise<string> {
    const server = this.server = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const source = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
        ? this.tokens.get(req.headers.authorization.slice(7)) : undefined;
      if (!source || req.headers.origin) { res.writeHead(403).end(JSON.stringify({ error: 'Forbidden' })); return; }
      if (req.method !== 'POST' || !COMMANDS.includes(req.url?.slice(1) ?? '')) {
        res.writeHead(404).end(JSON.stringify({ error: 'Unknown session operation' })); return;
      }
      try {
        let size = 0;
        let oversized = false;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 256_000) oversized = true;
          if (!oversized) chunks.push(chunk);
        }
        if (oversized) { res.setHeader('Connection', 'close'); res.writeHead(413).end(JSON.stringify({ error: 'Request too large' })); return; }
        if (this.closed) throw new Error('DSH delegation is closed');
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const work = this.call(source, req.url!.slice(1) as SessionCommand, req.url === '/rename' ? renameRequest.parse(input) : req.url === '/directory' ? directoryRequest.parse(input) : input);
        this.pending.add(work);
        try { res.end(JSON.stringify(await work)); } finally { this.pending.delete(work); }
      } catch (error) {
        res.writeHead(400).end(JSON.stringify({ error: error instanceof Error ? error.message : 'Delegation failed' }));
      }
    });
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') { reject(new Error('Missing delegation address')); return; }
        resolve(`http://127.0.0.1:${address.port}`);
      });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.tokens.clear();
    await this.starting?.catch(() => {});
    const server = this.server;
    if (server) await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
    await Promise.allSettled(this.pending);
  }
}

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
export function delegationInstructions(harnesses?: ReadonlyArray<{ id: string; label: string }>): string {
  const command = `${quote(process.execPath)} ${quote(fileURLToPath(new URL('./delegate-cli.mjs', import.meta.url)))}`;
  // The list names every Harness a Lead may dispatch, DSH native included unless switched off in Settings.
  const native = harnesses ? harnesses.some(item => item.id === 'dsh') : true;
  const others = harnesses?.filter(item => item.id !== 'dsh');
  const external = others?.length
    ? others.map(item => `${item.label}（${item.id}）`).join('、')
    : harnesses ? '' : 'Codex（codex）、Claude Code（claude-code）、Antigravity（antigravity）、Pi（pi）、OpenCode（opencode）、WorkBuddy（workbuddy）、Devin（devin）';
  const offered = [native ? 'dsh（DSH 原生）' : '', external ? `外部 Harness：${external}` : ''].filter(Boolean).join('或');
  const exampleHarness = others?.[0]?.id ?? (native && harnesses ? 'dsh' : 'codex');
  // Leading blank line: the agent joins prompt blocks verbatim, so this stays apart from the user's last line.
  return `\n\n[DSH 会话能力，由宿主提供]
仅当用户明确要求修改当前 DSH 会话标题时，根据上下文选择简洁标题，调用 ${command} rename '{"title":"简洁标题"}'。只修改当前 DSH 标题，不修改原生会话标题；参数只能有 title，不要传 sessionId。等待返回接受的 title 和 seq 后才能声称成功；失败时如实告知，不要声称已改名。
不要自行创建独立会话或建议调用创建入口。
仅当本轮输入末尾注明“智能体团队协作已开启”时，可用 ${command} team '{"tool":"操作","arguments":{参数}}' 以本会话身份参与团队，每次等待返回后再继续：
- harness_teammate 派出可继续的队友：{"harness":"${exampleHarness}","task":"分工","name":"可选的小写名称"}；harness 可选 ${offered || '无（均已在设置中关闭）'}。可加 model、thinking（先运行 ${command} models 查询各 Harness 可用的模型与推理强度，简单分工选较轻的模型或较低强度，复杂分工选更强的模型或更高强度），省略时按设置中该 Harness 的派发默认设置，未设置的项使用该 Harness 的默认配置。队友能修改代码、权限同样按派发默认设置或 Harness 默认配置，请按互不重叠的文件范围分工。在 git 仓库中派出外部队友时，默认会弹出卡片由用户决定共用目录还是使用独立 worktree，通常无需传 worktree（仅用户明确指定时再传 true 或 false；独立 worktree 队友自己不能再设 worktree；每轮结束后由用户在团队主会话中决定是否合并，合并或放弃后不能继续）。
- 共享任务板：team_task_create {"subject","description","blocked_by"?,"write_scopes"?}、team_task_list、team_task_get {"task_id"}、team_task_update {"task_id","expected_revision","action":"claim|complete|release|edit|set_dependencies|reopen|reassign|delete"}。先 list/get，再按当前 revision 认领，完成后 complete。
- list_agents 查看成员名称；send_message {"agent":"成员名称","message":"内容"} 请成员行动。队友完成后结果会作为消息送回本会话，不要轮询。
调用返回团队未开启时停止使用 team 命令。
环境凭据已注入，不要打印或写入消息。
[/DSH 会话能力]`;
}
