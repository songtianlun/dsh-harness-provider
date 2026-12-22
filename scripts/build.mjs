import { build } from 'esbuild';
import { mkdir, copyFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { discussionSandbox } from './discussion-sandbox.mjs';

await mkdir('dist', { recursive: true });
await copyFile('src/delegate-cli.mjs', 'dist/delegate-cli.mjs');
await copyFile('src/pi-dsh-provider.mjs', 'dist/pi-dsh-provider.mjs');
await copyFile('src/pi-permission-gate.mjs', 'dist/pi-permission-gate.mjs');
await copyFile('src/pi-mcp-bridge.mjs', 'dist/pi-mcp-bridge.mjs');
await copyFile('src/pi-account-usage.mjs', 'dist/pi-account-usage.mjs');

// The Claude adapter pairs canUseTool (questions, plan approval) with every permission mode, so the SDK's
// bypassPermissions shadowing notice would land on DSH's stderr as a process warning on each native query.
// Only that bypass notice is dropped; the allowedTools variant is kept. A missing match fails the build.
const quietBypassNotice = {
  name: 'quiet-bypass-notice',
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /codex-acp[\\/]dist[\\/]index\.js$/ }, async ({ path }) => {
      // Codex posts the questions of request_user_input_async as a finished agent message (`delivery: "async"`) with no
      // deltas, and codex-acp forwards agent text only from deltas, so the questions would never show.
      let source = discussionSandbox(await readFile(path, 'utf8'));
      const modelNameSeam = 'name: formatModelDisplayName(model.displayName),';
      const currentModelSeam = 'if (currentBaseModelId !== null && !availableModels.some((model) => model.id === currentBaseModelId)) {';
      if (source.split(modelNameSeam).length !== 2 || source.split(currentModelSeam).length !== 2) throw new Error('codex-acp Comate model options seam changed');
      source = source.replace(modelNameSeam, 'name: process.env.DSH_COMATE_MODELS ? model.displayName : formatModelDisplayName(model.displayName),')
        .replace(currentModelSeam, currentModelSeam.replace('if (', 'if (!process.env.DSH_COMATE_MODELS && '));
      const modelsSeam = '    const listed = this.getGatewayListedModels();\n    return listed === null ? models : narrowToListedModels(models, listed);';
      if (source.split(modelsSeam).length !== 2) throw new Error('codex-acp Comate model directory seam changed');
      source = source.replace(/^(#![^\n]*\n)?/, match => match + `import { comateCodexModels } from ${JSON.stringify(resolve('src/comate-models.ts'))};\n`).replace(modelsSeam,
        '    models.splice(0, models.length, ...comateCodexModels(models, process.env.DSH_COMATE_MODELS));\n' + modelsSeam);
      // Account quota rides on metadata alone: a zero size leaves the independent context reading untouched.
      const quotaSeam = '      case "account/rateLimits/updated":\n        this.handleRateLimitsUpdated(notification.params);\n        return null;';
      if (source.split(quotaSeam).length !== 2) throw new Error('codex-acp rate limits notification seam changed');
      source = source.replace(quotaSeam, quotaSeam.replace('return null;', 'return (notification.params.rateLimits.limitId ?? "codex") === "codex" ? { sessionUpdate: "usage_update", used: 0, size: 0, _meta: { dshCodexRateLimits: { rateLimits: this.sessionState.rateLimits.get("codex").snapshot } } } : null;'));
      // Codex 0.160 omits the deprecated timer. DSH keeps untimed questions open even in Default mode;
      // isBlocking takes precedence, while an explicit legacy timer still expires.
      const inputWait = '    if (params.autoResolutionMs === null) {';
      if (source.split(inputWait).length !== 2) throw new Error('codex-acp user input wait seam changed');
      source = source.replace(inputWait, '    if (params.isBlocking === true || params.autoResolutionMs == null) {');
      const codexSpawnSeam = 'function startCodexConnection(codexPath, env, appServerStartupArgs = ["app-server"], options = {}) {\n  const spawnEnv = env ?? process.env;\n  let codex;\n  if (codexPath) {\n    codex = process.platform === "win32" ? (0, import_cross_spawn.default)(codexPath, appServerStartupArgs, { env: spawnEnv }) : spawn(codexPath, appServerStartupArgs, { env: spawnEnv });\n  } else {\n    const bundledCodexPath = require2.resolve("@openai/codex/bin/codex.js");\n    codex = spawn(process.execPath, [bundledCodexPath, ...appServerStartupArgs], { env: spawnEnv });\n  }';
      if (source.split(codexSpawnSeam).length !== 2) throw new Error('codex-acp spawn seam changed');
      source = source.replace(codexSpawnSeam, 'function startCodexConnection(codexPath, env, appServerStartupArgs = ["app-server"], options = {}) {\n  const spawnEnv = { ...(env ?? process.env) };\n  let extraArgs = [];\n  if (spawnEnv.DSH_CODEX_EXTRA_ARGS) {\n    try { const parsed = JSON.parse(spawnEnv.DSH_CODEX_EXTRA_ARGS); if (Array.isArray(parsed)) extraArgs = parsed.map(String); } catch {}\n    delete spawnEnv.DSH_CODEX_EXTRA_ARGS;\n  }\n  const startupArgs = [...extraArgs, ...appServerStartupArgs];\n  let codex;\n  if (codexPath) {\n    codex = process.platform === "win32" ? (0, import_cross_spawn.default)(codexPath, startupArgs, { env: spawnEnv }) : spawn(codexPath, startupArgs, { env: spawnEnv });\n  } else {\n    const bundledCodexPath = require2.resolve("@openai/codex/bin/codex.js");\n    codex = spawn(process.execPath, [bundledCodexPath, ...startupArgs], { env: spawnEnv });\n  }');
      const seam = '      case "agentMessage":\n        this.rememberAgentMessagePhase(event.item);\n        return null;\n      case "plan":\n        return await this.createCompletedPlanEvent(event.item);';
      if (source.split(seam).length !== 2) throw new Error('codex-acp completed agent message seam changed');
      return { contents: source.replace(seam, seam.replace('return null;', 'return event.item.delivery === "async" && event.item.text\n          ? createAgentTextMessageChunk(event.item.text, event.item.id, createMessagePhaseMeta(event.item.phase ?? null, this.sessionState.clientCapabilities.airClient)) : null;')), loader: 'js' };
    });
    // Claude replays marker-only /rename as a user turn although the CLI handled it locally.
    pluginBuild.onLoad({ filter: /pi-acp[\\/]dist[\\/]index\.js$/ }, async ({ path }) => {
      let source = await readFile(path, 'utf8');
      // pi-acp starts pi with fixed flags; DSH appends its system prompt and the discussion's read-only tools.
      const argsSeam = 'const args = ["--mode", "rpc", "--no-themes"];';
      const envSeam = '      stdio: "pipe",\n      env: process.env\n';
      if (source.split(argsSeam).length !== 2 || source.split(envSeam).length !== 2) throw new Error('pi-acp spawn seam changed');
      source = source.replace(argsSeam, argsSeam + '\n    try { const dshArgs = JSON.parse(process.env.DSH_PI_EXTRA_ARGS || "[]"); if (Array.isArray(dshArgs)) args.push(...dshArgs.map(String)); } catch {}\n    const { DSH_PI_EXTRA_ARGS: _dshPiArgs, ...dshPiEnv } = process.env;')
        .replace(envSeam, '      stdio: "pipe",\n      env: dshPiEnv\n');
      // The startup banner lands in the conversation outside any turn, and its update check blocks session/new on `npm view`.
      const startupSeam = '    const quietStartup = getQuietStartup(params.cwd);\n    const updateNotice = buildUpdateNotice();';
      if (source.split(startupSeam).length !== 2) throw new Error('pi-acp startup info seam changed');
      source = source.replace(startupSeam, '    const quietStartup = true;\n    const updateNotice = null;');
      // Replay shows each tool from its result alone; the call's arguments sit on the assistant message before it.
      const replaySeams = [['    for (const m of messages) {', '    const dshCallArgs = new Map();\n    for (const m of messages) {\n      if (m?.role === "assistant" && Array.isArray(m.content)) for (const part of m.content) if (part?.type === "toolCall" && part.id) dshCallArgs.set(String(part.id), part.arguments);'],
        ['title: bashCommand(m) ?? toolName,', 'title: bashCommand(m) ?? bashCommand(dshCallArgs.get(toolCallId)) ?? toolName,'],
        ['rawInput: null,', 'rawInput: dshCallArgs.get(toolCallId) ?? null,']];
      for (const [seam, patched] of replaySeams) {
        if (source.split(seam).length !== 2) throw new Error('pi-acp replay seam changed');
        source = source.replace(seam, patched);
      }
      // A DSH model (provider `dsh`, registered by pi-dsh-provider) is listed by its bare `dsh~` id, the ref DSH's catalog already holds.
      const dshSeams = [['      modelId: `${provider}/${id}`,', '      modelId: provider === "dsh" ? id : `${provider}/${id}`,'],
        ['    if (provider && id) currentModelId = `${provider}/${id}`;', '    if (provider && id) currentModelId = provider === "dsh" ? id : `${provider}/${id}`;']];
      for (const [seam, patched] of dshSeams) {
        if (source.split(seam).length !== 2) throw new Error('pi-acp model id seam changed');
        source = source.replace(seam, patched);
      }
      // The bundled account extension reports the subscription windows through `ui.setStatus`, the one fire-and-forget
      // record pi emits in rpc mode; carry it as `usage_update._meta.dshAccount` the way Claude's rate limits ride on `_meta`.
      const statusSeam = '    if (method === "notify") {';
      if (source.split(statusSeam).length !== 2) throw new Error('pi-acp setStatus seam changed');
      source = source.replace(statusSeam, '    if (method === "setStatus" && stringProp(ev, "statusKey") === "dsh-account") {\n      const statusText = stringProp(ev, "statusText");\n      let dshAccount;\n      try { dshAccount = statusText ? JSON.parse(statusText) : void 0; } catch {\n      }\n      if (dshAccount && typeof dshAccount === "object") this.emit({ sessionUpdate: "usage_update", used: 0, size: 0, _meta: { dshAccount } });\n      return;\n    }\n' + statusSeam);
      // pi-acp drops a failed reply's error (401, DSH quota, ...), leaving an empty turn; the last one standing at settle is shown.
      const settledSeam = '      case "agent_settled": {\n        void this.settleTurn();';
      if (source.split(settledSeam).length !== 2) throw new Error('pi-acp settled seam changed');
      // pi-acp answers session/prompt with a bare stopReason, so token totals never reach DSH; each assistant message carries
      // its own usage, summed per turn and returned on the prompt response. A failed prompt that never settles carries over.
      source = source.replace(settledSeam, '      case "message_end": {\n        if (ev.message?.role === "assistant") {\n          this.dshReplyError = ev.message.stopReason === "error" ? ev.message.errorMessage || "Unknown error" : void 0;\n'
        + '          const u = ev.message.usage;\n          if (u) {\n            const t = this.dshTurnUsage ??= { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 0 };\n'
        + '            t.inputTokens += u.input || 0; t.outputTokens += u.output || 0; t.cachedReadTokens += u.cacheRead || 0; t.cachedWriteTokens += u.cacheWrite || 0;\n'
        + '            t.totalTokens = t.inputTokens + t.outputTokens + t.cachedReadTokens + t.cachedWriteTokens;\n          }\n        }\n        break;\n      }\n'
        + '      case "agent_settled": {\n        if (this.dshReplyError && !this.cancelRequested) this.emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Error: ${this.dshReplyError}` } });\n        this.dshReplyError = void 0;\n        this.dshSettledUsage = this.dshTurnUsage;\n        this.dshTurnUsage = void 0;\n        void this.settleTurn();');
      const promptReturnSeam = '    return { stopReason };\n  }\n  async cancel(params) {';
      if (source.split(promptReturnSeam).length !== 2) throw new Error('pi-acp prompt return seam changed');
      source = source.replace(promptReturnSeam, '    const usage = session.dshSettledUsage;\n    session.dshSettledUsage = void 0;\n    return usage ? { stopReason, usage } : { stopReason };\n  }\n  async cancel(params) {');
      return { contents: source, loader: 'js' };
    });
    pluginBuild.onLoad({ filter: /claude-agent-acp[\\/]dist[\\/]acp-agent\.js$/ }, async ({ path }) => {
      let source = await readFile(path, 'utf8');
      // Quota is independent of context usage, including before the first token snapshot of a turn.
      const quotaSeam = '                    case "rate_limit_event": {\n                        if (lastAssistantTotalUsage !== null) {\n                            await sendUpdate({\n                                sessionId: params.sessionId,\n                                update: attachUsageModel({\n                                    sessionUpdate: "usage_update",\n                                    used: lastAssistantTotalUsage,\n                                    size: session.contextWindowSize,\n                                    _meta: { "_claude/rateLimit": message.rate_limit_info },\n                                }),\n                            });\n                        }\n                        break;\n                    }';
      if (source.split(quotaSeam).length !== 2) throw new Error('claude-agent-acp rate limits notification seam changed');
      source = source.replace(quotaSeam, '                    case "rate_limit_event": {\n                        await sendUpdate({\n                            sessionId: params.sessionId,\n                            update: attachUsageModel({\n                                sessionUpdate: "usage_update",\n                                used: 0,\n                                size: 0,\n                                _meta: { "_claude/rateLimit": message.rate_limit_info },\n                            }),\n                        });\n                        break;\n                    }');
      // The API runs server tools (advisor, web search), never the local tool runner. When Claude calls one beside a client tool, the API
      // drops it without a result and Claude calls it again under a new id, so the orphan must not fail a turn that ended normally.
      // Upstream made the same fix in 0.117.0 for v1 only; its v2 is a rewrite with its own handling, so recheck this when upgrading.
      const dispatchedSeam = '        if (isToolUseBlock(block))\n            recordDispatchedToolCall(session, block.id);';
      if (source.split(dispatchedSeam).length !== 2) throw new Error('claude-agent-acp dispatched tool seam changed');
      source = source.replace(dispatchedSeam, dispatchedSeam.replace('isToolUseBlock(block)', 'isToolUseBlock(block) && block.type !== "server_tool_use"'));
      const modelsSeam = '            const settingsAvailableModels = settingsManager.getSettings().availableModels;';
      if (source.split(modelsSeam).length !== 2) throw new Error('claude-agent-acp Comate model directory seam changed');
      source = `import { comateClaudeModels } from ${JSON.stringify(resolve('src/comate-models.ts'))};\n` + source.replace(modelsSeam,
        '            initializationResult.models = comateClaudeModels(initializationResult.models, process.env.DSH_COMATE_MODELS);\n' + modelsSeam);
      const launchModelSeam = 'await resumedModelHint, resolvedProvider?.listedModels !== undefined);';
      if (source.split(launchModelSeam).length !== 2) throw new Error('claude-agent-acp Comate startup model call changed');
      source = source.replace(launchModelSeam, 'await resumedModelHint, resolvedProvider?.listedModels !== undefined, process.env.DSH_COMATE_MODELS ? options.model : undefined);');
      const seam = 'const REPLAY_HIDDEN_COMMANDS = new Set([\n';
      if (source.split(seam).length !== 2) throw new Error('claude-agent-acp local command replay seam changed');
      return { contents: source.replace(seam, seam + '    "/rename",\n') + '\nexport { parseSteerRequest };\n', loader: 'js' };
    });
    // Ducc sets its policy from --model. Report that selection instead of the old transcript model,
    // without sending setModel for a model the SDK already supplied at launch.
    pluginBuild.onLoad({ filter: /claude-agent-acp[\\/]dist[\\/]session-model\.js$/ }, async ({ path }) => {
      let source = await readFile(path, 'utf8');
      for (const [seam, replacement] of [
        ['resumedModelHint, narrowedByGateway = false) {', 'resumedModelHint, narrowedByGateway = false, startupModel) {'],
        ['    if (process.env.ANTHROPIC_MODEL) {', '    const launched = models.find(model => model.value === startupModel);\n    if (launched) {\n        currentModel = launched;\n        resolvedFromInput = startupModel;\n    }\n    else if (process.env.ANTHROPIC_MODEL) {'],
        ['const skipSetModel = (resolvedFromInput', 'const skipSetModel = launched !== undefined || (resolvedFromInput'],
      ]) {
        if (source.split(seam).length !== 2) throw new Error('claude-agent-acp Comate startup model resolver changed');
        source = source.replace(seam, replacement);
      }
      return { contents: source, loader: 'js' };
    });
    // Console OAuth (API Usage Billing) reports loggedIn: true without subscriptionType or apiKeySource;
    // upstream mapAuthFields falls through to notLoggedInAuthStatus().
    pluginBuild.onLoad({ filter: /claude-agent-acp[\\/]dist[\\/]auth-status\.js$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8');
      const seam = '    return mapAuthFields({\n        apiProvider: status.apiProvider,\n        subscriptionType: status.subscriptionType,\n        apiKeySource: status.apiKeySource,\n        email: status.email,\n        organization: status.orgName,\n        apiKeyHelper,\n    });';
      if (source.split(seam).length !== 2) throw new Error('claude-agent-acp auth status seam changed');
      return {
        contents: source.replace(seam, '    const mapped = mapAuthFields({\n        apiProvider: status.apiProvider,\n        subscriptionType: status.subscriptionType,\n        apiKeySource: status.apiKeySource,\n        email: status.email,\n        organization: status.orgName,\n        apiKeyHelper,\n    });\n    if (mapped.kind === "none" && status.loggedIn) {\n        const account = {};\n        if (status.email)\n            account.email = status.email;\n        if (status.orgName)\n            account.organization = status.orgName;\n        return {\n            kind: "account",\n            label: "Claude",\n            ...(status.authMethod ? { detail: status.authMethod } : {}),\n            ...(Object.keys(account).length ? { account } : {}),\n        };\n    }\n    return mapped;'),
        loader: 'js',
      };
    });
    // Claude's v2 converter throws on its own AIR subagent/background events; carry them as v2 extensions, like Codex.
    pluginBuild.onLoad({ filter: /claude-agent-acp[\\/]dist[\\/]v2[\\/]session-update\.js$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8'), seam = '        case "current_mode_update":';
      if (source.split(seam).length !== 2) throw new Error('claude-agent-acp v2 background update seam changed');
      return { contents: source.replace(seam, '        case "subagent_spawned":\n        case "subagent_state_update":\n        case "async_task_spawned":\n        case "async_task_progress":\n        case "async_task_state_update":\n            return { ...update, sessionUpdate: "_" + update.sessionUpdate };\n' + seam), loader: 'js' };
    });
    // Expose Claude's existing steering extension on its v2 connection too.
    pluginBuild.onLoad({ filter: /claude-agent-acp[\\/]dist[\\/]v2[\\/]agent\.js$/ }, async ({ path }) => {
      let source = await readFile(path, 'utf8');
      const imported = 'import { ClaudeAcpAgent } from "../acp-agent.js";';
      const seam = '        .onNotification(v2.methods.agent.session.cancel, ({ params }) => agent.cancel(params));';
      if (source.split(imported).length !== 2 || source.split(seam).length !== 2) throw new Error('claude-agent-acp v2 steering seam changed');
      source = source.replace(imported, 'import { ClaudeAcpAgent, parseSteerRequest } from "../acp-agent.js";');
      return { contents: source.replace(seam, '        .onRequest("_session/steering", { parse: parseSteerRequest }, ({ params }) => agent.steer(params))\n' + seam), loader: 'js' };
    });
    pluginBuild.onLoad({ filter: /claude-agent-acp[\\/]dist[\\/]v2[\\/]initialize\.js$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8'), seam = 'const UNSERVED_EXTENSION_KEYS = ["steering"];';
      if (source.split(seam).length !== 2) throw new Error('claude-agent-acp v2 steering capability seam changed');
      return { contents: source.replace(seam, 'const UNSERVED_EXTENSION_KEYS = [];'), loader: 'js' };
    });
    pluginBuild.onLoad({ filter: /claude-agent-sdk[\\/]sdk\.mjs$/ }, async ({ path }) => {
      let source = await readFile(path, 'utf8');
      const notice = /return"canUseTool will not be invoked: permissionMode 'bypassPermissions'[^"]*";/g;
      const hits = source.match(notice)?.length ?? 0;
      if (hits !== 1) throw new Error(`build: expected one bypassPermissions canUseTool notice in the Claude Agent SDK, found ${hits}`);
      source = source.replace(notice, 'return;');
      const argsSeam = /let ([A-Za-z0-9_$]+)=[A-Za-z0-9_$]+\(l\),([A-Za-z0-9_$]+)=\1\?l:s,([A-Za-z0-9_$]+)=\1\?\[\.\.\.i,\.\.\.([A-Za-z0-9_$]+)\]:\[\.\.\.i,l,\.\.\.\4\],([A-Za-z0-9_$]+)=\{command:\2,args:\3,cwd:o,env:c,signal:this\.forwardedAbort\.signal\};/g;
      const argsHits = [...source.matchAll(argsSeam)].length;
      if (argsHits !== 1) throw new Error(`claude-agent-sdk extra args seam changed (${argsHits})`);
      return { contents: source.replace(argsSeam, (match, _isBin, _cmd, _args, flags) =>
        `const dshExtraArgs=c.DSH_CLAUDE_EXTRA_ARGS?(()=>{try{const p=JSON.parse(c.DSH_CLAUDE_EXTRA_ARGS);return Array.isArray(p)?p.map(String):[]}catch{return[]}})():[];delete c.DSH_CLAUDE_EXTRA_ARGS;if(dshExtraArgs.length)${flags}.unshift(...dshExtraArgs);${match}`), loader: 'js' };
    });
  },
};
await build({
  entryPoints: ['src/claude-dsh-models.ts', 'src/completion-projection.ts', 'src/agent-board.ts', 'src/checkpoints.ts', 'src/file-links.ts', 'src/media.ts', 'src/secret-questions.ts', 'src/dsh-output.ts', 'src/contracts.ts', 'src/codex-rpc.ts', 'src/acp-adapter.ts', 'src/acp-profiles.ts', 'src/dsh.ts', 'src/dsh-runner.ts', 'src/bindings.ts', 'src/native-quota.ts', 'src/oneapi-quota.ts', 'src/comate-models.ts', 'src/delegation.ts', 'src/worktree.ts', 'src/settings.ts', 'src/branch-context.ts', 'src/background-jobs.ts'],
  external: ['@deepseek-ai/*'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'warning',
  plugins: [quietBypassNotice],
});

// The ACP agent programs ship inside the plugin and run on the user's Codex / Claude Code / Pi executables
// (CODEX_PATH, CLAUDE_CODE_EXECUTABLE, PI_ACP_PI_COMMAND); the Codex npm binary package is therefore left out of the bundle.
for (const [entry, outfile, external] of [
  ['node_modules/@agentclientprotocol/codex-acp/dist/index.js', 'dist/codex-acp.mjs', ['@openai/codex']],
  ['node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js', 'dist/claude-agent-acp.mjs', []],
  ['node_modules/pi-acp/dist/index.js', 'dist/pi-acp.mjs', []],
]) {
  // pi-acp's CommonJS dependency (cross-spawn) needs `require` inside the ESM bundle; the other two bring their own.
  const banner = entry.includes('pi-acp') ? { js: "import { createRequire as __dshCreateRequire } from 'node:module'; const require = __dshCreateRequire(import.meta.url);" } : undefined;
  await build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', external, logLevel: 'warning', plugins: [quietBypassNotice], ...(banner ? { banner } : {}) });
}

await build({
  entryPoints: ['src/client.tsx'], outfile: 'dist/client.js', bundle: true,
  platform: 'browser', format: 'cjs', target: 'es2022', jsx: 'automatic',
  // The host's module loader serves its primitives (see agent-board-view.tsx).
  external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  banner: { js: 'window.__ModuleLoader__.load({id:"dsh-harness-provider",factory:(require)=>{var module={exports:{}};var exports=module.exports;' },
  footer: { js: 'return module.exports;}});' },
});

await build({
  entryPoints: ['src/agent-board-view.tsx'], outfile: 'dist/agent-board-view.js', bundle: true,
  platform: 'browser', format: 'esm', target: 'es2022', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
});

await mkdir('dist/licenses', { recursive: true });
for (const [source, target] of [
  ['node_modules/zod/LICENSE', 'zod.txt'],
  ['node_modules/@agentclientprotocol/sdk/LICENSE', 'acp-sdk.txt'],
  ['node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md', 'claude-agent-sdk.md'],
  ['node_modules/@anthropic-ai/claude-agent-sdk/README.md', 'claude-agent-sdk-README.md'],
  ['node_modules/@agentclientprotocol/codex-acp/LICENSE', 'codex-acp.txt'],
  ['node_modules/@agentclientprotocol/claude-agent-acp/LICENSE', 'claude-agent-acp.txt'],
  ['node_modules/pi-acp/LICENSE', 'pi-acp.txt'],
  ['node_modules/jsonc-parser/LICENSE.md', 'jsonc-parser.txt'],
  ['licenses/codexhost.txt', 'codexhost.txt'],
]) await copyFile(source, resolve('dist/licenses', target));
