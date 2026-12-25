# Harness 能力补齐

## 兼容 DSH 0.4.0-alpha.1 及 0.4.x（2026-12-25，插件 0.2.22）

- 修改：为 9 个 `@deepseek-ai/dsh-*` peer 追加 `^0.4.0-alpha.1`，为 `@deepseek-ai/cordis` 追加 `^4.2.2-alpha.3`，为 `@deepseek-ai/schemastery` 追加 `^3.20.2-alpha.3`，同步纳入精简版 `README.md`。
- 验证：在 DSH `0.4.0-alpha.1` 实际环境下，`evaluatePluginCompatibility` 返回兼容，`npm run build` 与核心后端/清单/设置/界面测试全部通过。

## npm 公开发布与设置页开源信息（2026-12-25，插件 0.2.21）

- 修改：
  - 更名为 `@songtianlun/dsh-harness-provider`，开放 npmjs 公开包发布配置并新增 `.github/workflows/publish.yml`（支持 Trusted Publishing OIDC 与 `NPM_TOKEN` 自动发布）。
  - 在「设置 → Harness」新增「开源信息」分组卡片，展示插件包名与版本、当前 Git 仓库、npmjs 仓库、Fork 上游来源及 MIT 开源协议。
- 验证：`npm run build`、`npm publish --dry-run --access public` 与 5 组设置/清单/界面测试 27/27 全部通过。

## 外部 Harness 上下文圆环去重（2026-12-25，插件 0.2.20）

- 现象：从 DSH 原生中途切换到外部 Harness 后，底部 `[data-composer-dock]` 会同时显示插件 `HarnessContext`（准确占用）和宿主硬编码渲染的旧版 `ContextMeter`（按原模型窗口估算的滞留读数）。
- 修改：在 `client.tsx` 样式中新增 `[data-composer-dock]:has(.hp-ring)` 去重规则，外部 Harness 渲染上下文圆环时自动隐藏宿主重复的 `ContextMeter`（中英文 `aria-label` 均覆盖），切回 DSH 原生会话时自动恢复显示。
- 验证：新增 `tests/mobile-popover-and-branding.test.mjs` 去重用例（旧代码失败、新代码通过）；构建后 4 组相关界面测试 33/33 全部通过。

## 左侧栏「Agent 运行」看板改为设置开关（默认关闭）（2026-12-25，插件 0.2.19）

- 修改：
  - 在 `Config` 新增可热更新的布尔配置项 `sidebarAgentBoard`（默认 `false`），并在「设置 → Harness → 会话」分组提供对应开关。
  - 关闭时（默认）不挂载 `AgentBoard` 浮层，也不启用侧边栏横向面板图标栏与折叠隐藏样式，保持 DSH 原生纵向侧边栏布局（会话 Harness 图标和左上角「新会话」按钮不受影响）；开启后实时挂载看板并切换横向图标栏。
- 验证：在 `tests/settings.test.mjs`、`tests/plugin-mentions.test.mjs`、`tests/mobile-popover-and-branding.test.mjs` 中补充默认关闭、实时开关与原生布局断言；构建后 12 组设置与界面测试 111/111 全部通过（含 `tests/remote-settings.test.mjs`）。

## 左上角新会话恢复、移动端选择框防溢出与 Antigravity 官方图标（2026-12-25，插件 0.2.18）

- 修改：
  - 侧边栏与顶栏恢复展示宿主「新会话」按钮，保留水平面板图标栏与 Agent 看板顺序。
  - 重写 `useOnScreen` 支持左/右/自动对齐浮层，按 `visualViewport` 实时限制 16px 视口边距与可用纵向高度，并接入 `HarnessSelect`、`HarnessModel`、`ContextRing`、`DispatchPick`、`SettingSelect`、`SecretPanel` 等所有选择框。
  - 将侧边栏 Antigravity 图标替换为 `antigravity.google/press` 官方矢量路径与四色渐变（已关闭会话自动回退为官方轮廓单色灰）。
- 验证：新增 `tests/mobile-popover-and-branding.test.mjs` 并更新 `tests/plugin-mentions.test.mjs`，新测试在改动前代码上均失败；构建后 10 组客户端与界面测试 103/103 全部通过。

## Antigravity 跳过审批选项（2026-12-25，插件 0.2.17）

- 背景：插件原先已通过追加 `bypassPermissions` 实现 Antigravity 的全自动批准：spawn 时传 `--dangerously-skip-permissions`，文件修改、命令与 MCP 工具调用由 agy 自动批准；切入或切出该模式会关闭当前 agy 进程，下一轮以新参数恢复。此前界面显示为“完全权限”，没有行为说明。
- 修改：Antigravity 的该模式在权限菜单和设置选择器中显示为“跳过审批”/“Skip approvals”，会话权限菜单项附说明（以 `--dangerously-skip-permissions` 启动 agy，文件修改、命令和 MCP 工具调用自动批准，不再询问，下次启动 agy 进程生效）；服务端追加模式的 label 与 description 同步更新。内部 id 仍为 `bypassPermissions`，绑定无需迁移，原有启动参数与重启行为不变。
- 验证：`agy --help` 确认 `--dangerously-skip-permissions` 会自动批准全部工具权限请求。新增断言在旧实现上均失败（服务端标签实际为“完全访问”，前端实际为“完全权限”且没有说明），当前通过；原有 spawn 参数与切入/切出关闭进程断言继续通过。`npm run build` 通过；全量测试 548 项，542 通过、4 失败、2 跳过，失败项与 0.2.16 记录相同（Codex ACP v2 协商、agent-team 原生队友超时、ForkDialogOverlay 的 `/Users` 路径、子代理指南缺少参考包解析）；类型检查仍是未改动文件上的 30 个既有错误。

## Antigravity 自动权限回退（2026-12-25，插件 0.2.16）

- 现象与根因：切到 Antigravity 后每轮失败，报“这个 Harness 不支持权限模式 auto”。本机 `agy` 1.5.29 的 ACP `session/new` 只声明 `default`、`accept-edits`、`plan`（插件另外追加 `bypassPermissions`）；自动模式受账号/版本条件限制。插件把 Antigravity 初始权限固定为 `auto`，`startingPermission` 在未设置或设置中的模式不可用时回到该初始值却不检查目录；旧绑定把 `auto` 持久化下来；`AcpAdapter.#applyHints` 对 Antigravity 目录里没有的模式直接抛错。Claude Code 自身会降级，Antigravity 没有对应的回退。
- 修复：`startingPermission` 接受目录给出的默认模式，Antigravity 初始 `auto` 不在目录中时改用它；`bind` 对 Antigravity 读取能力目录，使新绑定和切换直接落到目录里存在的模式（其他 Harness 仍只在设置项需要时读取）；`#applyHints` 把旧绑定中的 `auto` 回退到 `default`（仍直接拒绝其他未知模式）。README 同步初始默认说明。
- 验证：新增两条测试，旧实现下失败，当前通过：
  - `tests/harness-switch.test.mjs`：目录没有 `auto` 时，切换/设置中的 `auto` 绑定为目录的默认模式。
  - `tests/antigravity-delegation.test.mjs`：旧绑定以 `auto` 打开（create 与 resume）回退到 `default`，未知模式仍失败。
  - `npm run build` 通过。全量测试（`node --test --test-timeout=60000 --test-force-exit tests/*.test.mjs`）548 项，542 通过、4 失败、2 跳过。4 项均与本次改动无关：Codex ACP v2 协商、agent-team 外部 Lead 等原生队友超时、ForkDialogOverlay 写死 `/Users` 目录、子代理指南测试因本环境用已安装 DSH 包重建参考目录而解析不到 `@deepseek-ai/dsh-client-store`。
  - `npm run typecheck` 在本环境有 30 个错误，全部位于未改动的 `src/client.tsx`（14）和 `src/agent-board-view.tsx`（16）；临时还原本改动后仍是同样 30 个错误，未新增。当前环境缺少 `../../deepseek-harness` 参考源码，使用已安装 DSH 0.3.0-rc.4 的包和 React 19 类型检查；这不是本次改动带来的。

## 兼容 DSH 0.3.0-rc.5（2026-12-24，插件 0.2.15）

- `295fe0d` 为 9 个 DSH peer 追加精确版本 `0.3.0-rc.5`；桌面版内置的 Cordis `4.2.1` 和 Schemastery `3.20.1` 已在支持范围内。本次把插件版本升到 0.2.15，与 0.2.14（不接受 rc.5）区分。
- 在 rc.5 桌面安装包（`app.asar`，以桌面版 Electron 的 Node 模式加载）里实际加载核对了 rc.4 记录列出的全部宿主值导入，均存在；客户端 inject 列表的 9 个包均为 `0.3.0-rc.5` 且保留 `./client` 导出。未在桌面版中重装插件做界面核对。
- 百度模型菜单：2026-12-24 用当前会话的网关令牌请求 `oneapi-comate.baidu-int.com`，账号目录（`available_models`）列出 27 个模型；DSH 配置的 36 个百度模型中有 16 个不在目录里。对这 16 个各发一条最短请求，6 个返回 200（`ERNIE-Light-DT-1.0`、`gpt-6-astra`、`gpt-6.2-astra`、`ERNIE-5.5-Flash-Preview`、`gpt-6-luna`、`DeepSeek-V4-Flash`），10 个返回 503“暂无可用渠道”。账号目录并不等于可用清单。经确认，Harness 模型菜单、Lead 的派发模型列表和启动队友时的模型校验都不提供账号目录缺席的百度模型（会话已绑定的除外）。本机 Ducc 登录令牌已过期（401），完整目录（`models/all`）的 Comate 认证同样被拒，未参与本次核对。
- 参考仓库检出 `dsh-v0.3.0-rc.5` 并按其 engines 用 Node 24.22.3 构建 `lib/` 后，`npm run typecheck` 与构建通过（rc.4 记录中的类型落后错误消失）。构建时需清掉 pnpm 缓存的旧 `@botiverse/oar` 补丁目录，否则补丁不会重新应用；`native/system` 的 `system.node` 取自 rc.5 安装包。
- 全量测试：Node 22 下 522 项 493 通过、26 失败、1 取消、2 跳过；Node 24 下 544 项 517 通过、25 失败、2 跳过。两边各有 21 个失败来自本机 git 2.39.3 不支持 `git merge-tree --merge-base`（需 2.40+，检查点和 worktree 合并都用到）；Homebrew 因 Xcode 命令行工具过旧、conda 因证书校验失败，均未能装上新版 git。其余失败：worktree 审阅预测冲突与 Team worktree 合并回主目录（`agent-team`）同样走 `merge-tree --merge-base`；Node 22 下 rc.5 宿主用到的 `node:zlib` `createZstdCompress` 不存在，真实宿主全栈用例和 `dsh-runner` 等文件无法加载（Node 24 下 `dsh-runner` 23 项全过）；Node 24 下两个 Codex ACP 用例中 Codex app-server 启动即以退出码 1 结束（原因未查明），同样用例在 Node 22 下单独运行通过。OpenCode 用例在 Node 22 全量并发时失败、单独运行通过；`team-idle-teammate` 在 Node 22 下超时，Node 24 下通过。

## 兼容 DSH 0.3.0-rc.4（2026-12-18，插件 0.2.14）

- 9 个 DSH peer 追加精确版本 `0.3.0-rc.4`，仍拒绝 rc.5。桌面版内置的 Cordis `4.2.1` 和 Schemastery `3.20.1` 已在支持范围内。新断言在旧清单上失败（rc.4 被拒、4.2.1 缺失），更新后 8 项清单测试通过。
- 安装目录的升级指南没有 `v0.3.0-rc.3` 目录，即 rc.3→rc.4 没有记录破坏性变更。在 rc.4 安装包里实际加载核对了宿主侧的全部值导入（cordis `Context`；dsh-agent `agentEvents`、`installModelSelection`；dsh-session `SessionId`、`SessionLogOffset`、`SessionSeq`、`buildForkSeed`；dsh-llm `ToolCallId`、`createMessage`、`createSystemMessage`、`createUserMessage`；dsh-typert-protocol `TypertRemoteService`、`RemoteError`；dsh-brand `brandString`；dsh-tools `defineTool`；schemastery 默认导出），客户端 inject 列表的 9 个包都保留 `./client` 导出。
- macOS 桌面版内置 rc.4 CLI 在隔离 Web Profile 中离线安装成功，无需版本豁免。桌面版当前会话中 `npm run dev:reload` 后 `list_bundles` 不再报 `incompatible-version`，但启动时被跳过的 bundle 不会因 HMR 自动进入组合树，需在插件管理器中关闭再启用该 bundle，`include:harness-plugin` 才显示 active；之后 `harness_models` 返回各 Harness 的模型列表（reclaude 报账号暂不可用，属外部服务）。
- 本地 0.2.2-rc.5 开发依赖下 `npm run check` 在类型检查阶段失败（32 个错误，均为参考仓库类型落后），本次未改源码。单独构建成功，全量测试 485 项 401 通过、82 失败、1 取消、1 跳过；用 `git stash` 在改动前的清单上重跑基线为 484 项 400 通过、82 失败、1 取消、1 跳过，失败用例名集合完全一致。82 个失败均为环境问题：27 个宿主 UI 组件库含 `.css` 无法在测试中打包（另有 8 个由此导致 `window.HarnessProvider` 未定义），检查点和 worktree 夹具的 `git merge-tree --write-tree` 失败，1 个参考仓库缺少 `dsh-session-persistence-sqlite`，1 个超时。未重跑 rc.3 记录中的本地模型夹具 Codex 两轮对话与工作目录面板核对。

## 兼容 DSH 0.3.0-rc.3（2026-12-17，插件 0.2.13）

- 9 个 DSH peer 追加精确版本 `0.3.0-rc.3`，仍拒绝 rc.4。新断言在旧清单上失败，更新后 7 项清单测试通过。
- macOS 桌面版内置 rc.3 CLI 在隔离 Web Profile 中离线安装成功。本地模型夹具验证了 Codex 连续两轮对话和 1320 px、390 px 下工作目录面板的打开与关闭。
- 本地 rc.1 开发依赖下 `npm run check` 在类型检查阶段失败。单独构建成功，全量测试 440 项通过、64 项失败、1 项跳过，失败用例名称与上次 rc.2 验证记录一致。

## 兼容 DSH 0.3.0-rc.2（2026-12-15，插件 0.2.12）

- 9 个 DSH peer 在原有范围内追加精确版本 `0.3.0-rc.2`，未验证的 `0.3.0-rc.3` 仍被拒绝。桌面版内置的 Cordis `4.2.0` 和 Schemastery `3.20.0` 已在支持范围内。
- macOS 桌面版内置 CLI 在隔离 Web Profile 中拒绝了 0.2.11，0.2.12 无需版本豁免即可安装。用本地模型夹具验证了 Codex 连续两轮对话，以及 1320 px 和 390 px 下工作目录面板的显示和关闭。
- rc.2 兼容性断言在旧清单上失败，更新后 7 项清单测试全部通过。开发参考环境的 `npm run check` 在类型检查阶段失败，报错与改动前一致。单独构建成功，全量测试 440 项通过、64 项失败、1 项跳过，失败用例与改动前一致。

## 兼容 DSH 0.3.0-rc.1（2026-12-14，插件 0.2.11）

- 9 个 DSH peer 新增精确版本 `0.3.0-rc.1`，同步声明桌面版内置的 Cordis `4.2.0` 和 Schemastery `3.20.0`。保留既有版本范围，当时尚未验证的 `0.3.0-rc.2` 由插件 0.2.12 起支持。
- macOS 桌面版内置 CLI 在隔离 Web Profile 中拒绝旧清单，新清单无需豁免即可安装。7 项清单测试通过。用本地模型夹具验证了安装包的 Codex 连续两轮对话，以及 1320 px 和 390 px 下工作目录面板的显示和关闭。
- 开发参考环境的 `npm run check` 仍在类型检查阶段失败，报错与改动前相同。单独构建成功，全量测试 440 项通过、64 项失败、1 项跳过。对照提交 `e67c16d` 的失败用例相同，新增的两项回归在旧清单上均失败。

## Harness 后台配置取代权限映射（2026-12-08）

- 需求（用户重新梳理）：去掉会话内切换 Harness 和派发队友时的全部权限映射；每个 Harness 在后台配置模型、推理强度和权限，新会话和切换 Harness 用这份配置，插件初始给默认值；派发时用团队协作中的派发默认设置，没有的项用 Harness 配置。
- 用户决定：初始权限沿用此前的新会话默认（Codex `agent`、Claude Code 与 Antigravity `auto`、Pi `default`、OpenCode `ask`，自定义 Harness 随底座）；模型与推理强度初始为 Harness 默认；派发去掉角色区分，取消 `readOnly`；DSH 原生一行在切到原生时生效，初始为宿主默认，不改宿主自身设置。自定义 Harness 一起加。
- 实现：
  - 新增设置 `harnessConfigs`（按 Harness id 存 `model` / `thinking` / `permission`），在设置页内置与自定义 Harness 行内用与派发相同的选择器编辑。单独存放而不并入 `builtinHarnesses` / `customHarnessOverrides`，因为自定义 Harness 的改名会只保留名称和显示两项。
  - `bind()` 按配置设模型、推理强度和权限。只有设了配置时才读取目录校验，配置的权限不可用时回退初始默认；目录读取失败时仍取配置值。初始默认与以前一样不经校验直接写入（Claude Code 的模型不支持 `auto` 时由其自身回退）。删除 `mapPermission`、`inheritedPermission`、`inheritedPreset`、`NATIVE_PERMISSION_MODES` 和按 Harness 记住上次模型（`remember`）。`defaults.json` 中旧版写入的模型记录照常读取但不再使用；上次选择的 Harness 仍用于 `defaultHarness: last`。
  - 切到 DSH 原生时用 `agent.model.select()` 和 `permissionPresets.set()` 应用 DSH 配置；新的原生会话只应用一次（内存记录，宿主重启后未发消息的会话会再应用一次）。未发消息前切回原外部 Harness 的无损恢复不变；切回 DSH 原生总是重新应用 DSH 配置（用户要求切换时使用后台配置）。
  - 派发：外部队友权限为派发设置 → Harness 配置 → 初始默认；模型与推理强度为 Lead 指定 → 派发设置 → Harness 配置（派发设置指定了模型时不沿用 Harness 配置的推理强度）。DSH 原生队友预设为派发设置 → DSH 配置，都没有时由宿主决定。`readOnly` 参数改为明确报错（“readOnly 已取消”），工具说明和团队说明同步更新；已保存的只读队友绑定仍按讨论锁运行。
  - 设置页：派发行的“沿用上次选择”“跟随 Lead”合并为“跟随 Harness 设置”；Harness 行未设置时显示“Harness 默认 · 具体值”（DSH 原生为“宿主默认”，避免与名为“默认”的模式重名），权限默认值由服务端返回（外部 Harness 为初始默认，DSH 原生为宿主 `defaultPreset`）。窄屏下 Harness 行的选择器换到第二行占满整行。
- 验证：新增或改写的测试在改动前的构建上全部失败（切换、矩阵、新会话权限、自定义 Harness 配置、团队派发、设置默认值、原生配置应用，以及派发选择器的未设置显示）。全部测试 466 个，403 通过，62 个失败；相比基线多出的一个是新增的派发选择器界面测试，与同文件其他界面测试一样因宿主组件库无法打包而失败，用组件替身运行时该文件 9 个测试全部通过。类型检查只有已知的宿主版本错误。设置页用无界面浏览器在 1000 px 深浅主题和 390 px 深色触屏下截图核对，无横向溢出。
- 取代：下文“设置的队友权限优先于 Lead 的只读要求”“队友权限按 Harness 配置”中跟随 Lead、只读队友相关的规则，以及“团队协作评审问题修复”中 Pi 映射为逐条确认的规则。

## 团队协作评审问题修复（2026-12-08）

- 起因：用团队协作模式评审团队协作代码。Antigravity 和 Pi 各派一个评审队友，Lead 抽查核实后合并成 25 条。本次修复其中 7 条。
- **Pi 普通会话不再提供只读（`plan`）。**
  - 问题：普通会话启动时不允许 Pi 使用 `plan`。设置页和派发校验却放行了，设成只读的 Pi 队友首轮必定失败。更严重的是，运行中从完全访问切到 `plan` 不会重启 Pi（两者都不挂权限门），只改了显示，Pi 实际仍是完全访问。
  - 现状：只读只保留给只读会话，那里在启动时就限制了工具。只读来源（换 Harness，或只读的 Lead 派普通队友）映射到 Pi 时用逐条确认。
  - 派只读队友时不再拿普通会话的模式列表校验它的锁定模式，只读 Pi 队友照常以 `plan` 启动。
  - Pi 上的 `/plan` 现在提示“没有计划模式”；原来会切到一个没有限制作用的 `plan`。
- **worktree 合并补丁按原始字节读写。** 原来经 UTF-8 解码后再写回，非 UTF-8 的文本文件（如 Latin-1）会被替换成乱码，随后 worktree 被删除。
- **审批选项按位置对应。** 原来按显示文字回查，两个同名选项（一个允许、一个拒绝）时总会取到第一个。现在同名选项加序号区分。
- **团队工具准入读取的模型选择改为 `{provider, model}`。** 原来传的是 `{pending, lastUsed}` 投影状态，回退到默认模型的分支永远走不到。
- **DSH 原生队友保留宿主固定的审批策略。** 有审批服务时，宿主把子会话的审批策略固定为 `never`；插件套用权限预设时会把它改回 `ask`。现在套用预设后恢复 `never`，预设只带来沙箱。
- **worktree 合并或放弃前检查整个检出目录。**
  - 忙碌检查覆盖在该目录里工作的其他会话（如 worktree 队友派出的队友）。
  - 关闭锁按目录生效，期间在该目录启动的任何一轮都会被拒绝。
  - 询问时记下 worktree 内容；作答时内容已变（例如又跑完了一轮），这次选择不执行，按最新改动重新询问。
- **Harness 撤回的请求同时撤掉 Lead 的弹窗。** 请求关闭（非已答复）时中止对应弹窗，这一轮继续进行。对已撤回请求的迟到回答（`invalidState`）不再取消这一轮。
- 验证：
  - `tests/agent-team.test.mjs`：模型选择、原生队友审批策略、同名审批选项、只读 Pi 队友以 `plan` 启动、下级队友仍在写入时不询问也不合并（写完后的下一轮照常询问）、过期回答重新询问、请求撤回、迟到回答。
  - `tests/pi-harness.test.mjs`：普通会话不列出、也不能切到 `plan`。
  - `tests/harness-switch.test.mjs`：Codex 只读切到 Pi 为 `ask`。
  - `tests/worktree.test.mjs`：Latin-1 文件逐字节合并。
  - 每项都撤回修复确认测试失败。全部测试 464 个，402 通过，61 个失败均为已有问题。
- 未修：评审清单中的其余 18 条（权限映射细节、设置界面并发保存、steering 不支持时的处理、说明文字等）。

## 外部成员在桌面宿主上调用团队工具报 unknown tool（2026-12-08）

- 起因：在桌面版（0.2.2-rc.5）里，外部 Harness 成员通过会话 CLI 调用 `harness_teammate`、`team_task_list` 等团队工具，都返回 `unknown tool`。原因：这些工具是按步骤准入的条件工具。这个宿主执行条件工具时，要求调用带上本步准入的工具集。`runTeamTool` 解析出了工具集，但只拿来查找工具，执行时没有传给 `tools.execute`。测试链接的宿主（0.2.3-alpha.3）不提供 `resolve`，执行时不检查工具集，所以测试没有发现这个问题。
- 改动：`runTeamTool` 把解析出的工具集一并传给 `tools.execute`。
- 验证：`tests/agent-team.test.mjs` 模拟桌面宿主：提供 `resolve`，团队工具调用不带工具集时报 `unknown tool`。撤回改动后测试失败，报 `unknown tool "team_task_create"`。全部测试 464 个，402 通过，61 个失败均为已有问题。

## 审批弹窗说明是谁在请求、请求做什么（2026-12-08）

- 起因：用户的手机截图里，Lead 收到的队友审批是“队友 review-settings：File ../../deepseek-harness/…/package.json”，说明里只有一条绝对路径，既看不出是哪个 Harness，也看不出要做什么。排查结果：外部 Harness 的审批一直原样展示它自己的标题（这次是 Antigravity 读取工作区外文件时给的“File <路径>”）和描述，这一点不限于团队模式；团队模式只在前面加了队友名。
- 改动：ACP 适配器把权限请求的操作种类（ACP tool kind，请求里没有时取同一 `toolCallId` 先前上报的工具调用）记在审批的 `action` 上。runner 把问题写成“谁 请求做什么”：队友是“队友 名称（Harness）请求读取文件”，自己会话里是“Antigravity 请求运行命令”。种类映射为读取文件、修改文件、删除文件、移动文件、搜索文件、运行命令、访问网络、切换权限模式，未知种类显示“请求授权”。Harness 原来的标题和描述移到说明里。队友提出的普通问题写成“队友 名称（Harness）：问题”。
- 验证：`tests/acp-adapter.test.mjs` 断言审批带上请求里的种类，以及请求没写种类时从先前上报的工具调用补上。`tests/agent-team.test.mjs` 断言：队友审批为“队友 historian（Codex）请求运行命令”；没有种类的只读队友审批为“队友 auditor（Antigravity）请求授权”；Lead 自己的审批为“Codex 请求授权”，原标题都在说明里。恢复旧格式后团队测试失败。全部测试 464 个，402 通过，61 个失败均为已有问题。弹窗由宿主渲染，本次只改了文字，没有做界面截图核对。

## 设置的队友权限优先于 Lead 的只读要求（2026-12-08）

- 起因：用户测试时，在设置中给 Antigravity 设了 `bypassPermissions`、给 Pi 设了 `default`，派出的队友权限却是 `plan`。查看 `~/.dsh/harness-plugin` 的绑定发现，这几个队友都是 Lead 用 `readOnly` 派出的（`delegation.discussion: true`），而原规则是只读队友不受设置影响。
- 决定（用户选择“设置优先，按普通队友派”）：Harness 在“派发默认设置”中设了权限时，忽略 Lead 的 `readOnly`，按设置的权限派出普通队友（能修改代码、使用任务板和消息，结果照常送回），返回结果带 `note` 告诉 Lead 这不是只读队友。DSH 原生同样处理：设了预设时，`readOnly` 请求不再报错。没设权限的 Harness 仍可派只读队友。工具描述、团队说明、设置页提示和 README 同步更新。
- 验证：`tests/agent-team.test.mjs` 断言：设了权限的 Claude Code 收到 `readOnly` 请求时，按 `bypassPermissions` 派出，没有只读委派标记，并带提示；没设权限的 Codex 收到 `readOnly` 请求时仍锁在 `read-only`；设了预设的 DSH 原生收到 `readOnly` 请求时按预设派出。去掉覆盖逻辑后该测试失败。全部测试 464 个，402 通过，61 个失败均为已有问题；类型检查只有已知的宿主版本错误。

## DSH 原生加入派发设置（2026-12-08）

- 需求：用户指出原生 DSH 与其他 Harness 地位相同，既可以当 Lead，也可以当队友，团队协作的后台设置应同样包含它（取代上一条把 DSH 原生排除在外的做法）。
- 实现：设置页“派发默认设置”的第一行改为 DSH 原生，带开关、模型、推理强度和权限，与外部 Harness 行一致。`dispatchModels` RPC 接受 `dsh`，模型来自宿主 `llm`（id 为 `provider/model`，推理强度用宿主的 effort id），默认项为宿主默认模型，权限列表为宿主的权限预设（`danger-full-access` 标为危险，内置预设显示中文名）。DSH 没有“沿用上次选择”，未设置即宿主默认。`harness_teammate` 派出 DSH 原生队友时：设置关闭则拒绝；权限优先用设置中的预设（Lead 为原生或外部都生效；预设失效时报错），未设置时保持原行为；模型按 Lead 指定、设置、宿主默认的顺序决定，通过宿主 `startActivation` 的 `agentOptions` 传给子会话（provider 不支持时，Lead 显式指定会报错，来自设置的值则忽略）。`harness_models` 和会话 CLI 的 `models` 也列出 DSH 原生；外部成员的团队说明在 DSH 原生被关闭时不再提供它。只读和独立 worktree 队友仍只支持外部 Harness。
- 限制：原生 Lead 仍能直接使用宿主自带的 `subagent` 工具派出原生子会话，这条路径不经过插件，不受上述设置约束；要约束它需要改宿主。
- 验证：`tests/agent-team.test.mjs` 注册假 LLM 适配器，从宿主真实创建的子会话读取模型，断言以下几点：Lead 指定的模型和强度生效；设置的模型生效，Lead 指定会覆盖设置，模型不支持的强度被丢弃；不存在的模型或强度报错；设置的预设在外部 Lead 和原生 Lead 下都生效，原生 Lead 未设置时不设预设；失效预设报错；关闭后拒绝派出，`harness_models` 和团队说明也不再列出 DSH。令模型设置失效后该测试失败。`available-harnesses`、`plugin-mentions` 按新行为更新了断言（模型目录包含 dsh，设置页多一个开关）。全部测试 464 个，与基线相比没有新增失败（`harness-running-status` 的 3 条在改动前的代码上同样失败，是已有问题）。无界面浏览器桌面探针：DSH 原生显示为第一行；权限菜单为 跟随 Lead / 只读 / 工作区可写 / 完全访问；选择后芯片显示“Default · Full access”；390 px 深色窄屏没有横向溢出。隔离环境没有配置模型，模型列表只有“默认”。

## 队友权限按 Harness 配置（2026-12-08）

- 需求：用户要求在团队协作的后台设置中为每个 Harness 配置权限。按“固定启动权限，默认跟随 Lead”实现（在派发菜单里加一项，未设置时行为与原来相同）。（DSH 原生最初不在范围内，已被下文“DSH 原生加入派发设置”取代。）
- 实现：新增设置 `dispatchPermissions`（Harness id 对应模式 id）。没有并入 `dispatchModels` 条目，因为条目存在与否已经区分“沿用上次选择”和“Harness 默认”，放进去会让只设权限的 Harness 悄悄改用默认模型。`spawnTeammate` 对可写队友优先使用这个设置，可以比 Lead 更宽：这是用户在设置里显式选择的，远程连接本来也能通过 `selectPermission` 给会话选危险模式，所以不算新的提权途径。只读队友仍锁在讨论模式。所选模式已不在 Harness 的模式列表中时，派出会报错并指向设置，不会静默退回。设置页“派发默认设置”（原名“派发默认模型”）的选择菜单增加“权限”一项：默认“跟随 Lead”，危险模式带盾牌图标，选中的模式显示在芯片上；只提供一种模式或不提供模式的 Harness 不显示这一项。该项保存失败时，错误提示显示在同一行。团队说明和 `harness_teammate` 工具描述同步改写。
- 验证：`tests/agent-team.test.mjs` 断言以下几点：设置后，可写队友按设置模式启动，即使比 Lead 更宽；只读队友仍是 `plan`；其他 Harness 和未设置时跟随 Lead；设置失效的模式时派出报错。令设置失效后，该测试失败（断言抛错后收尾超时）。全部测试 464 个，402 通过，61 个失败与基线一致；类型检查只有已知的宿主版本错误。无界面浏览器桌面探针（App 内置 CLI，Codex 使用 fixture 模型，英文界面）：菜单出现 Permissions / Follow Lead 及 Codex 的四种模式；选择 Full access 后芯片显示“Last pick · Full access”，改回 Follow Lead 后恢复；390 px 深色窄屏没有横向溢出。

## 队友权限申请转到 Lead 弹窗（2026-12-08）

- 起因：用户问只读队友遇到授权被拒（Antigravity 因此中止整轮）时，能否直接弹窗提权。调查后发现问题不限于只读队友：宿主 `userQuestions.ask` 遇到子会话一律抛 `DELEGATED_CALLER`（宿主自己的插件遇到这种情况也只是拒绝，比如 `dsh-cua` 的 `APP_APPROVAL_UNAVAILABLE`）。runner 原先在队友自己的会话里提问，提问失败后取消这一轮，所以只要 Lead 的权限模式会逐条询问，可写的外部队友一申请权限这一轮就失败（测试在旧代码上复现）。
- 决定（用户选择“只读队友也弹窗”）：外部队友的权限申请和问题都改到团队根会话（Lead，经 `subagents.rootOf` 找到）中询问，问题前加“队友 名称：”。询问与 worktree 合并询问共用 `lead-question:<Lead>` 串行队列。只读队友的审批只保留 `allowOnce` / `denyOnce` 两个选项（没有允许一次的选项时仍自动拒绝），只读权限模式本身不变，已有的模式变化检测照常生效；只读队友提出的问题仍自动取消。Lead 不在运行时，按只读会话的规则拒绝一次，无法拒绝时报错停止。给只读队友的启动说明改为“需要授权的操作会请用户逐条批准”，旧讨论会话保持原文。
- 因此恢复 Antigravity 只读队友。注意：用户在弹窗中选择拒绝时，agy 仍会中止整轮。
- 验证：`tests/agent-team.test.mjs` 新增断言：可写队友的申请在 Lead 弹窗，选项完整，批准后回给 Harness；Antigravity 只读队友可以派出，申请在 Lead 弹窗，只有 Allow / Deny 两项。去掉转发后，两处断言分别失败。全部测试 464 个，402 通过，61 个失败与基线一致。期间发现单测中的假 agent 可能没有 `session` 或 `header`，读取改为 `agent.session?.header?.origin`。

## 团队协作评审修复（2026-12-08）

- 来源：多 Harness 团队协作代码评审（由 Lead 加 Antigravity、Pi 两名只读队友完成），用户要求按建议实现其中三项。
- worktree 队友不再写到主目录：`harness_teammate` 的 Lead 若处在独立 worktree 中，派出时把检出目录作为 `cwd` 传给宿主。宿主会用 `workingDirectory.set` 设置子会话目录，否则子会话继承父会话的 DSH 目录，也就是主目录。会话 CLI 的 `directory` 拒绝 worktree 会话。宿主默认 `maxDepth` 为 1，只有用户调高深度后，worktree 队友才可能再派出队友。
- Antigravity 不支持只读队友（已被上节取代：现在队友的权限申请在 Lead 弹窗，Antigravity 只读队友已恢复）：实测只读的 Antigravity 队友在 `plan` 加 `--sandbox` 下发起 `git show` 时需要确认，只读会话按规则拒绝；agy 随即取消整个调用（`~/.gemini/antigravity-cli/log/acp-server-*.log` 中出现 `approved=false` 后紧跟 `CancelCascadeInvocation` / `ForceStopCascadeTree`），并行的 `read` 一起失败，这一轮没有输出就结束了。打印模式下 `plan --sandbox` 读文件正常，所以问题出在“拒绝即中止”。现在派出时直接报错，工具描述和会话能力说明中也已注明。
- worktree 合并收尾：选择合并或放弃后，从作答到检出目录删除完毕，该会话处于“正在关闭”状态（`DshRunner.closingWorktrees`），这期间新一轮会被拒绝，不会把改动写进将被删除的目录。队友忙碌的判断加上了 Harness 后台任务。
- 验证：`tests/agent-team.test.mjs` 通过，并新增四条断言：Antigravity 只读被拒、worktree 队友不能切换目录、它派出的队友在检出目录中工作、合并期间新一轮被拒。已在源码上逐项去掉对应修复，确认每条断言都会失败。全部测试与 HEAD 一样是 401 过、61 失败，失败名单完全一致。类型检查的错误数与 HEAD 相同，都来自链接的宿主源码版本较新。
- 未验证：后台任务这一项的判断没有测试覆盖。测试宿主在 turn 结束后会立即卸载空闲队友，live 会话随之关闭；真实宿主中，后台 job 能否让队友保持加载，没有核实。
- 第二批（用户要求继续处理评审遗留问题）：
  - 外部成员的 Team 工具调用改走宿主的 `tools.execute`，`tools/pre-execute`、审批和 guards 都会生效。准入仍由步骤时的工具视图判断（团队关闭时没有这些工具）。成功时返回工具的 `value`，失败时以宿主给出的原因报错。桌面版 app.asar 中存在 `setExecutor` 和 `ToolBatchExecutionError`，说明它的工具执行已是批量接口。
  - 嵌套 worktree（用户选择“禁止嵌套”）：独立 worktree 队友派出的队友不能再设 `worktree`。不设 `worktree` 派出的队友会在同一检出目录中工作。
  - 被忽略的新文件（用户选择“在询问中列出”）：合并询问的说明中列出检出目录里被 git 忽略的新文件（`git ls-files --others --ignored --exclude-standard --directory`，最多显示 5 项并附总数），并说明它们不会合并，删除 worktree 时会一并删除。合并行为本身不变。
  - 会话 CLI 凭据：每个原生进程的 token 在该会话关闭时撤销（runner 包装 `session.close`，打开失败时也撤销），会话卸载、空闲回收、切换 Harness 等路径都会经过这里。
  - 插入被拒：ACP 适配器在 `_session/steering` 返回非 `injected` 时给出 `invalidState`，表示确定没有送达。runner 遇到这种情况不再暂停会话，而是等 agent 空闲后用 `followup` 改在下一轮发送，并且不重复写入日志。之所以要等空闲：宿主循环在轮次即将结束时（`turn()` 已判定没有待处理消息、但还没切到空闲状态）收到的唤醒会被丢弃，测试实测复现了这种情况。其他错误（送达结果不确定）仍然暂停会话，等待用户核对。
  - 验证：`tests/agent-team.test.mjs` 新增断言：宿主 guard 拒绝外部成员的调用、嵌套 worktree 被拒、合并询问列出 `build.log`、卸载后旧 token 返回 Forbidden；`tests/dsh-runner.test.mjs` 新增插入被拒用例。新用例需要加载 `dsh-tool-registry-native` 才能驱动 agent 循环；同一文件里其他靠循环驱动的旧用例没有加载它，目前在 HEAD 上也失败。五项都已在源码上去掉对应修复，确认测试会失败。全部测试 464 个，402 通过，61 个失败与 HEAD 完全一致。

## 进展反馈并入“会话”分组（2026-12-07）

- 进展反馈仍然有效：Codex、Claude Code、Antigravity、Pi、OpenCode 启动时都会注入（`src/acp-profiles.ts` 的 `feedbackOf`）。原说明只写了 Codex / Claude Code，已改为列出全部五个外部 Harness。
- 这个分组只有两项，用户同意把它并入“会话”分组，放在“空闲回收”之后；设置页分组现为 会话 / 团队协作 / 高级。设置项与默认值不变。
- 验证：相关单测通过。桌面宿主探针（英文界面）确认分组导航只剩三项、说明文字已更新，390 px 深色窄屏没有横向溢出。

## 派发默认模型逐行展示与开关（2026-12-07）

- 用户要求按设置页“内置 Harness”列表的样式重做“派发默认模型”，每行加开关；开关含义由用户选定为“是否允许派出该 Harness”。
- 设置：`dispatchModels` 的每个条目新增 `disabled`，只在关闭时写入。关闭时保留已选的模型与强度，重新开启后恢复；只剩开关的条目在重新开启时删除，回到“沿用上次选择”。
- 后端：`harness_teammate` 派出已关闭的外部 Harness 时报错，并提示请用户在设置中开启；外部成员启动时拿到的团队说明不再列出已关闭的 Harness。说明在进程启动时注入，所以已在运行的成员要到下次启动才看到变化，派发时的拒绝则立即生效。DSH 原生队友不在此列表中，不受影响。
- 界面：每行依次是圆点、名称、模型框和开关，模型框只显示“模型 · 强度”，样式与名称输入框一致；关闭后模型框置灰。已选模型的行在页面打开时就读取模型目录，因此显示可读的模型名，而不是 `dsh~…`、`b64.…` 这类编码 ID；未选模型的行仍在第一次打开菜单时读取。下拉菜单需要伸出列表外，所以这个列表不裁切溢出。
- 验证：`tests/agent-team.test.mjs` 新增断言并通过，覆盖关闭后派发被拒绝，以及之后启动的成员说明中不含该 Harness。构建通过，类型检查没有新增错误。桌面宿主探针（App 内置 CLI，英文界面，无界面浏览器）验证了以下内容：五个外部 Harness 各一行；关闭 Codex 后其开关为关、模型框置灰，配置中写入 `codex: { disabled: true }`；重新开启后能选模型，刷新后仍显示所选模型；390 px 深色窄屏没有横向溢出。
- 未验证：fixture 模型的名称与 ID 相同，探针不能区分“显示名称”和“显示 ID”，可读名称只经代码确认；相关 UI 单测受 primitives 环境问题影响，未能执行。

## 移除委派与讨论（2026-12-07）

- 决定（用户选择“彻底移除”）：团队协作已能跨 Harness 派出可写、只读和独立 worktree 队友并互相通信，委派和讨论不再需要。移除内容包括 `/delegate`、`/discuss` 入口，输入框上方的委派和讨论面板（含目标项目、回传、worktree 选择），委派和讨论相关设置（`delegateHarnesses`、`delegateReportBack`、`delegateWorktree`、`discussHarnesses`、`discussionTimeoutMinutes`、`peerReviewChars`、`discussionResultChars`），以及 Agent 侧会话 CLI 的 `create`、`read`、`discuss` 命令和 DSH 原生的 `harness_delegate_read`、`harness_discussion_dispatch` 工具。用户同时决定不新增 `/team` 入口，团队仍由模型菜单开关和自然语言触发。
- 保留：`dispatchModels` 移到设置页新分组“团队协作”，只作用于团队队友；会话 CLI 只剩 `models`、`rename`、`directory`、`team`。旧委派和讨论会话仍可打开查看，继续沿用原来的只读或 Harness 锁定；带 worktree 的旧委派会话每轮结束后照常询问是否合并；侧栏的委派角标保留。只读队友仍复用讨论的只读锁和 `scripts/discussion-sandbox.mjs` 构建补丁。旧配置里残留的已删除设置项会被忽略，加载时不报错。
- 手机端设置页原先给委派目标按钮的 44px 触控高度，改为作用于“团队协作”分组的派发模型芯片。
- 测试：删除 `tests/delegation.test.mjs`、`tests/delegation-models.test.mjs`；`tests/delegate-pick.test.mjs` 改名为 `tests/dispatch-pick.test.mjs`，删除项目选择用例；其余文件删除委派和讨论专属用例或断言，按团队协作和派发模型改写混合用例。
- 验证：构建通过；`npm run typecheck` 没有新增错误。全量 `npm test` 共 463 项，61 项失败，全部与改动前副本的失败一致（主要是参考宿主版本差异，以及打包时把 `@deepseek-ai/dsh-client-ui-primitives` 作为外部依赖导致的“Dynamic require”）。`quota-refresh` 的 “only the visible main-view…” 在全量并发时偶发失败，单独运行三次都通过。设置测试新增断言：带有已删除设置项的旧配置经 Loader 校验没有问题。
- 桌面宿主探针（App 内置 CLI，Codex 使用 fixture 模型，无界面浏览器，英文界面）：DSH 原生和 Codex 会话的 `/` 菜单都没有委派和讨论；设置页分组为 Sessions / Teamwork / Progress feedback / Advanced，Teamwork 只剩派发默认模型；390 px 深色窄屏没有横向溢出。用真实样式在触屏环境测量，派发芯片高 44 px（非触屏 28 px）。
- 未验证：改写后的设置页 UI 用例（默认 Harness、自定义 Harness、Antigravity、派发选择器）因上述 primitives 环境问题，在页面加载时就失败，新断言没有实际执行；中文界面；实际打开旧委派或讨论会话，以及旧 worktree 委派会话的合并询问（只读代码确认 `turn/end` 仍触发 `offerWorktreeMerge`，非队友会话在自身会话中提问）。

## 多 Harness 智能体团队协作（2026-12-07）

- 在根会话的模型菜单中开启宿主的“启用智能体团队协作”后，Lead 可以派外部 Harness 当可写队友。Lead 可以是 DSH 原生会话，也可以是 Codex、Claude Code 等外部 Harness 会话。DSH 原生 Lead 使用 `harness_teammate` 工具；该工具只在团队模式开启的步骤中出现。外部 Lead 通过会话 CLI 执行 `team '{"tool":…,"arguments":…}'`。
- 队友是宿主 subagent 树中的可继续子会话：插件先为预留的 `childId` 写入 Harness 绑定，再调用 `subagents.startActivation({ provider: 'spawn', childId, delivery: 'parent' })`，所以第一轮就由外部 Harness 接管。队友会出现在宿主成员树中，可以当任务负责人，结果自动回传给 Lead，`send_message` 可以唤醒它继续。
- 外部成员（Lead 或队友）通过 CLI 只能调用白名单内的工具：`harness_teammate`、`team_task_create/list/get/update`、`list_agents`、`send_message`。这些工具都以成员自己的 live Agent 身份调用宿主已注册的同名工具，按步骤准入、负责人名称解析和权限校验都与原生一致。团队关闭后这些调用都会被拒绝；讨论会话不能参与团队。
- 已确认的决定：队友沿用 Lead 的权限，并按 `mapPermission` 映射：跨 Harness 时只读或计划模式映射为讨论权限，绝不放宽为自动模式；外部 Lead 派出的 DSH 原生队友在 `agent/created` 时设置映射后的预设。全员共用同一个检出目录；worktree 委派会话当 Lead 时，队友使用它的 worktree 目录。普通 `/delegate` 仍然只能由用户发起。
- 宿主的开关只在原生模型菜单中渲染，所以外部 Harness 根会话的插件模型菜单里加了同款“启用智能体团队协作”开关。它读取宿主的 `agentTeam` 投影，通过 `remote.agentTeams.setEnabled` 保存，保存失败时在菜单里报错；队友子会话不显示这个开关。与宿主不同，关闭时没有二次确认。
- 宿主拒绝用通用会话路由解析 subagent 子会话（`session "…" is owned by subagent routing`），插件读取队友子会话时改用它的 live Agent，所以队友页面的输入栏与单独使用该 Harness 时一样显示 Harness、模型和权限；插件也不会给子会话绑定默认 Harness。
- 派发默认模型（2026-12-07，用户决定按 Harness 配置）：设置页“委派与讨论”新增 `dispatchModels`，团队队友、委派和讨论参与者在 Lead 或用户未指定时按该 Harness 的设置启动；未设置时沿用上次的选择（委派与讨论原有行为，队友此前直接用 Harness 自身默认，现已一致），已不在模型列表中的模型退回 Harness 默认。委派面板显示的默认值跟随该设置；设置页的选择器通过 `dispatchModels` RPC 在用户主目录读取模型列表。
- CLI 调用团队工具时使用不会中止的信号，CLI 进程退出不会打断已经开始的工具调用。
- 只读与 worktree 队友（2026-12-07，用户选择“先补齐团队能力、暂留委派和讨论”）：`harness_teammate` 新增 `readOnly`、`worktree`，仅外部 Harness 可用，且二者不能同时开启。两类队友的绑定都带 `delegation`（`requestHash: team:<childId>`、`reportBack: false`、`parentSessionId` 为团队根会话），以复用讨论锁和 worktree 流程；侧栏不会把它们标成委派。
  - 只读队友沿用讨论会话的锁：只读权限、拒绝审批、不注入会话 CLI，也不追加团队提示，结果由宿主自动回传 Lead。实测 Codex 在 read-only 和 workspace-write 沙箱下访问本机回环地址都返回 EPERM，所以用户决定只读队友不使用任务板和消息，由 Lead 代为更新任务板。相关报错文案从“讨论会话…”改为“只读会话…”。
  - worktree 队友在 `worktrees/<childId>` 的快照检出中工作。宿主 `userQuestions.ask` 拒绝 subagent 会话，所以每轮结束有改动时，合并问题挂在团队根会话（Lead）上，并按 Lead 串行；结果通知等 Lead 空闲后再写入。合并或放弃后该队友不能再继续。队友已开始新一轮（运行中或有待处理消息）时不提问；作答时若队友已重新开工，则本次不合并也不放弃，该轮结束后再问。派发失败时会删除尚未用上的 worktree。
- 冷队友：宿主会在队友空闲结算后卸载它，重启后也是如此；此时 `resolveAgent` 返回 `session/agent-busy`。`state`、`quota`、`models` 改为按绑定读取（额度返回空），所以队友页面始终显示其 Harness。下一条 `send_message` 由宿主恢复子会话，插件按绑定里的 `nativeRef` resume 同一个外部会话。
- 外部会话的说明是在进程启动时注入的，而团队开关可能在会话中途变化。所以团队开启时，在每轮输入末尾追加“智能体团队协作已开启”提示；讨论会话和受控会话不追加。
- 验证：`tests/agent-team.test.mjs` 在本地参考宿主 0.2.3-alpha.3 和从 App 解包的 0.2.2-rc.5 上都通过。覆盖范围包括：关闭时被拒、外部队友继承权限和目录、队友自己的那一轮通过 CLI 认领并完成任务、结果唤醒外部 Lead 和原生 Lead、消息唤醒队友并带发送方、Lead 当前轮进行中派出的队友结果插入同一轮（不取消该轮）、只读 Codex Lead 派出的 Claude Code 队友得到 `plan`、DSH 队友拒绝模型参数、未知 Harness 被拒、原生 Lead 的工具只在团队开启时出现、外部 Lead 派出的原生队友预设、启动失败时清除预写绑定。全量 `npm test` 的失败清单与改动前的 HEAD 相同（67 项既有失败，来自参考宿主版本差异），没有新增失败。最终改动后重跑全量 `npm test`：471 项中 67 项失败，与 HEAD 的失败清单逐条一致。`npm run typecheck` 只剩改动前已存在的错误（`dsh.ts` 的 `sandbox`/`pending`/`lastUsed` 与第 1545 行、`client.tsx` 模型标签槽位、`completion-projection.ts`、`agent-board-view.tsx`），新代码没有引入新错误。
- 桌面宿主探针（App 内置 CLI 0.2.2-rc.5，Codex 使用 fixture 模型，无界面浏览器）：Codex 根会话的模型菜单显示开关，打开后成功保存、没有报错；390 px 深色窄屏下菜单完整，页面没有横向溢出。
- 未验证：真实 Codex 或 Claude Code CLI 加真实模型的端到端运行；队友子会话内的审批提示（宿主对委派子会话固定 `approval/policy: never`）；真实宿主重启后冷恢复团队成员（单测已用宿主子智能体服务覆盖空闲卸载后的恢复）；worktree 合并卡片能否在运行中的 Lead 页面弹出并作答（未跑桌面探针）；空闲（已卸载）队友页面上切模型、推理强度、配置已改为直接写绑定，权限和 Harness 置灰（见“团队协作复核修复”一节）；插件开关保存失败时的报错路径（仓库内没有对应测试）；中文界面下开关的视觉效果（探针只用了英文界面）。外部 Lead 的插件子代理侧栏仍然显示外部 Harness 自己的子代理，团队成员请在宿主标题栏的子智能体菜单中查看。

## 兼容 DSH 0.2.2-rc.5（2026-11-19，插件 0.2.8）

- 9 个 DSH peer 精确加入 `0.2.2-rc.5`，并声明发行包使用的 Cordis `4.1.0` 和 Schemastery `3.19.0`。两个兼容回归均先在旧声明上失败，未验证的 `0.2.2-rc.4` 仍被拒绝。
- 默认开发参考环境的 `npm run check` 通过类型检查、构建及全部 320 项测试。使用 rc.5 的 npm 依赖通过 9 项宿主与清单兼容测试。额外尝试的完整检查遇到 rc.5 投影声明与开发参考环境的类型差异，以及缺失的浏览器夹具依赖。
- 使用 macOS rc.5 自带 CLI，在隔离 Web Profile 验证离线安装、Codex 和 Claude Code 连续对话与跨重启恢复、Codex 编辑重生成、回滚、分支和未确认请求保护，以及工作目录面板和侧栏会话图标。模型响应来自本地夹具，原生桌面窗口、Windows 和 Linux 未验证。

## Claude v2 子代理生命周期转换（2026-11-14）

- 复现截图中的 `The ACP v2 surface does not translate subagent_spawned session updates yet`。Claude ACP 0.98.0 的 `node_modules/@agentclientprotocol/claude-agent-acp/dist/v2/session-update.js` 缺少 `subagent_spawned` 和 `subagent_state_update` 的转换；`dist/acp-agent.js` 的原生子代理历史回放会发布这两类事件，导致恢复也可能失败。
- 扩展插件现有 `scripts/build.mjs` 打包补丁，将两类事件保留为 v2 扩展；`src/acp-adapter.ts` 还原事件名，复用已有子代理路由及完成、失败、取消、断联状态处理。不修改宿主或第三方源码。
- 新增 9 项回归先在旧构建上失败，覆盖打包转换、实时子代理消息、历史恢复和恢复后继续对话。开发验证 `npm run check` 类型检查、构建及全部 318 项测试通过。
- 真实 Claude CLI 配合本机模型夹具、启用 AIR 原生子代理能力，验证子代理创建与完成、跨进程恢复、恢复前后轮次标识一致及继续对话。未调用真实模型服务，未重载运行中的插件；无界面渲染变化，未截图。

## 对话栏显示推理强度（2026-11-14）

- 按用户最新补充要求，外部模型对话栏在模型名旁显示当前真实推理档位，替代此前仅在菜单内显示的方式；服务商提示仍保留在菜单中。窄屏优先保留强度文字，模型名可省略，悬停保留完整名称与档位。无推理能力的模型隐藏标签与入口。
- 更新现有浏览器回归，先在旧实现上复现缺少“高”标签；覆盖默认档位、切换“关闭”及“高”后立即更新、190px 控件中强度不被截断、无推理模型隐藏。最终开发验证 `npm run check` 类型检查、构建及全部 308 项测试通过。
- 无界面浏览器截图 `.cache/claude-dsh-effort-chip-{desktop,mobile}.png` 已核对；未调用真实模型 API，本次只调整已有配置的可见展示。

## 默认展示 5 小时额度与余额精度（2026-11-14）

- 按用户最新参考图替代初版并列展示方式：原生及外部模型的额度入口优先只显示 5 小时剩余比例，进度环和颜色与该窗口一致。点击后 5 小时置顶，保留本周、模型专属限额及重置明细；没有 5 小时窗口时展示实际存在的其他窗口。
- 余额入口及账户总额、充值、赠送明细统一四舍五入保留两位小数。直接用 `Intl.NumberFormat` 格式化十进制字符串，避免浮点转换导致末位错误；原始金额不变。
- 默认窗口、明细顺序、两位精度及高精度舍入回归分别先在修改前失败。最终开发验证 `npm run check` 类型检查、构建和全部 308 项测试通过；无界面浏览器核对宽屏与窄屏截图，无截断、遮挡或横向溢出。截图仍为本地夹具数据，未验证真实账户接口。

## 外部模型展示当前账户用量或余额（2026-11-14）

- 按用户选择，仅在输入栏展示当前外部模型对应账户，模型列表不增加逐项额度。初版并列展示 5 小时与本周已用比例，现由上节默认 5 小时剩余额度的方式替代。DeepSeek API 和 DeepSeek Account 展示钱包余额，弹层显示充值与赠送明细，并随窗口尺寸调整。
- 外部 Claude 模型从其 DSH 模型标识解析真实服务商，复用已有额度路由、注册配置与凭据，不误查 Claude 原生账户。切换立即隐藏旧值并重取，过期响应不能覆盖新值；API 凭据变更也隔离缓存。DeepSeek Account 通过宿主公开账户服务读取钱包，精确十进制合计充值与赠送余额；失败或无接口不显示伪造的零值。宿主当前不提供该账户的订阅窗口，因此只能显示余额。
- 新服务及钱包测试在旧构建上失败；暂时还原旧订阅刷新行为后，浏览器测试无法收到新账户查询。弹层越界、用量截断和换行遮挡断言也分别在修正前失败。初版开发验证 `npm run check` 类型检查、构建和全部 307 项测试通过；最新验证见上节。
- 无界面浏览器截图位于 `.cache/external-subscription-{1000,390}.png` 与 `.cache/external-balance-mobile.png`，窄屏已核对无截断和遮挡。截图比例与金额均为本地夹具数据；未请求真实账户 API，不能据此推断用户实际额度或余额。

## 外部模型隐藏不兼容配置（2026-11-14）

- Claude Code 使用 DSH 外部模型时隐藏 `fast`（快速模式）和 `ultracode`，保留 Agent、模型及推理档位。`supportsModelConfig` 在界面、服务端目录及选择接口、ACP 直接配置接口和恢复提示应用中共用；旧菜单缓存不能绕过限制，历史保存的这两项不会在创建或恢复时重新下发。原生 Claude 和 Codex 不受这条限制影响。
- 三处回归先在旧实现上失败：旧配置实际被重新应用、服务端仍返回不兼容选项、浏览器仍显示快速模式。修复后 `npm run check` 类型检查、构建及全部 304 项测试通过；桌面和窄屏截图 `.cache/claude-dsh-menu-{desktop,mobile}.png` 核对菜单保留模型、强度和 Agent，Agent 选择可保存，无横向溢出。
- 真实 Claude Code 与本机夹具验证：不兼容选项直接操作返回 `unsupported`；`model: inherit` 的自定义 Agent 在外部模型中生效，角色提示进入模型请求，Read 工具、推理选择、跨进程恢复及切回原生模型均通过。没有调用真实外部模型 API；固定指定其他模型或依赖专有工具的 Agent 仍需按其定义确认兼容性。

## 外部模型名称与推理能力（2026-11-14）

- 初版 Claude Code 对话栏中的 DSH 外部模型仅显示模型名，推理档位放在菜单内；此展示已由上节“对话栏显示推理强度”的补充要求替代。服务商和 `(DSH)` 来源仍放在菜单提示中。
- 从宿主 `llm.resolveModelInfo()` 获取每个模型的真实推理档位和默认值，为模型及档位生成独立、稳定的传输 ID。选项随模型过滤，无推理能力时隐藏入口；选择及默认值进入绑定、委派和恢复链路。转接通过会话自己的本机 URL 路径传递选择，每次模型请求映射为原始 `GenerateOptions.reasoningEffort`，不依赖 Claude 的原生档位枚举。
- 切换外部推理档位时关闭空闲原生连接，下次发送恢复；后台任务期间拒绝切换。真实 CLI 发现初始模型切换会推送原生配置，把已选“关闭”覆盖成默认“高”；会话保存请求的推理档位，使初始化及后续原生配置更新都不能覆盖它。
- 名称及能力测试在旧构建上先失败；临时恢复旧的对话栏强度显示后，浏览器回归失败，再还原源码。初始化覆盖回归先复现 `dsh~high` 与 `dsh~off` 不一致，修复后通过。最终开发验证 `npm run check` 类型检查、构建及全部 303 项测试通过；桌面与窄屏截图位于 `.cache/claude-dsh-models-{desktop,mobile}.png` 和 `.cache/claude-dsh-reasoning-{desktop,mobile}.png`。
- 真实 Claude Code 与本机夹具验证关闭推理、工具执行、跨进程恢复后保持关闭、切换高档位、轮次标识及切回原生模型均通过。未调用真实外部模型 API；外部推理仍不伪造成 Claude 签名思考写回历史。

## Claude Code 复用 DSH 外部模型（2026-11-14）

- 用户确认复用 DSH 的服务商和模型配置，并覆盖 OpenAI 等各类接口。Claude Code 的现有模型菜单追加带 `(DSH)` 标记的模型，保留服务商身份；委派与讨论共用目录。`src/claude-dsh-models.ts` 提供带随机凭据、仅监听 `127.0.0.1` 的 Anthropic 消息转接，经宿主 `llm.stream()` 调用模型，外部凭据仍由 DSH 管理，工具仍由 Claude Code 执行。
- 创建和恢复时同时在进程环境与 Claude 程序化设置层注入路由，避免用户、项目配置覆盖本次选择。空闲切换外部模型或切回原生模型时关闭旧连接，下次发送恢复原生会话；后台任务期间拒绝切换。选择持久化；外部模型不显示 Claude 订阅额度。无官方登录时目录探测可使用已配置的 DSH 模型。
- 转接覆盖正文流、工具调用与结果、内嵌图片、用量、错误和取消。真实 CLI 会在消息序列中插入 `system` 消息，按原角色和顺序保留。无法转换的内容、Claude 专有服务端工具和强制工具选择明确失败；不伪造 Claude 签名思考，外部推理强度沿用 DSH 默认值。模型目录随原生进程重建刷新。
- 新增测试先在旧构建上因缺少转接模块失败；系统消息回归先复现 400；临时恢复旧的模型切换实现后，切换回归断言确实失败，随后还原源码重新构建。开发验证 `npm run check` 类型检查、构建及全部 300 项测试通过。
- `node experiments/claude-dsh-models-probe.mjs` 使用真实 Claude Code 与本机模型夹具，验证无官方登录时读取目录、外部模型请求、Read 工具执行与结果回传、用户层路由覆盖、跨进程恢复、轮次标识一致及切回原生模型。桌面与窄屏无界面浏览器组件截图核对通过，截图位于 `.cache/claude-dsh-models-{desktop,mobile}.png`。未调用真实外部模型 API，未重载运行中的插件，未验证 Windows 或 Linux。

## 兼容 DSH 0.2.2-rc.3（2026-11-14）

- 9 个 DSH peer 精确加入 `0.2.2-rc.3`，同步 npm 锁文件、支持版本说明和兼容测试；未验证的 rc.4 继续拒绝。兼容断言先在旧清单上复现拒绝，再修改清单。
- 只读比较宿主 `dsh-v0.2.2-rc.2` 与 `dsh-v0.2.2-rc.3` 标签：会话控制、Agent、LLM、消息和聊天组件源码未变化；公共组件新增上传图标，工作区和侧栏增加插槽。rc.3 在“新会话”按钮外增加横向 `newSessionRow`，插件原先把运行卡片插进该行，导致卡片被裁切；挂载锚点优先选择整行，旧版仍回退到按钮。未修改宿主文件。
- 浏览器回归先在旧构建复现卡片错误父容器，再验证新版整行下方的层级与完整宽度；原有旧版挂载和卸载测试保留。最终 `npm run check` 类型检查、构建及全部 291 项测试通过。
- 使用本机 rc.3 桌面发行版自带 CLI，在隔离 Web Profile 运行 `experiments/dsh-web-probe.mjs`，覆盖目录面板、Codex / Claude Code 连续会话、跨重启恢复、编辑重生成、回滚、分支和未确认请求保护。真实 CLI 仅连接本地模型响应夹具，未请求真实模型端点；完整测试在既有开发参考环境执行，未声称在 rc.3 发行包依赖环境重跑完整测试。未验证原生桌面窗口交互、Windows 或 Linux。

## 兼容 DSH 0.2.2-rc.2（2026-11-12）

- 9 个 DSH peer 精确加入 `0.2.2-rc.2`，同时更新 npm 锁文件；`0.2.2-rc.3` 等未验证版本继续拒绝。新兼容断言先在旧清单上复现拒绝，再确认更新后的清单通过。
- 新版公共组件移除了 `useAnchoredPosition`。工作目录动作在渲染时调用旧 Hook，导致宿主移除该动作、按钮不可见。插件改用 CSS 锚点与每个实例独立的锚点名称，限制水平边距，并在下方空间不足时上翻或回退到视窗内；目录浮层使用公共 `MenuSurface` 绘制新版半透明菜单材质，较早宿主保留普通容器回退。保留 portal、Escape、外部点击和数据更新行为。未修改宿主源码、产物或依赖。
- 工作目录回归为插件提供不含旧 Hook 的公共导出，旧实现无法渲染按钮，修复后通过；参考仓库的实验性团队组件仍使用自身的旧导入。新增打开时缩放和底边上翻断言。真实 Agent 测试显式配置 `agentOptions`，冷恢复沿用同一模型配置；测试组合兼容新版独立原生执行器与批量执行参数，不改变生产执行流程。
- 开发环境与 `0.2.2-rc.2` 发行包环境分别运行 `npm run check`，类型检查、构建及全部 290 项测试通过。发行包文件只读复制到 `.cache/compat-0.2.2-rc.2/runtime`，缺失的公共组件取自同版本 npm 包；React、Lexical 和源码对照 UI 测试使用参考仓库的测试依赖与夹具。测试未改写原有开发链接，也未重载运行中的插件。
- 使用该桌面版自带 CLI，在隔离 Web Profile 中通过完整 `experiments/dsh-web-probe.mjs`：Codex / Claude Code 连续对话与跨重启恢复、编辑重生成、回滚、分叉、未确认请求处理和侧栏标识。`DSH_IMAGE_PROBE=1` 验证两种 Harness 的图片与文件进入原生请求；`DSH_DIRECTORY_PROBE=1` 单独验证 390 / 1320px 目录面板边界与 Escape，并在减少动态效果模式截图核对材质和定位。真实 CLI 仅连接本地模型响应夹具，未请求真实模型端点。未验证原生桌面窗口交互、Windows 或 Linux。

## Claude ACP v2 后台任务转换（2026-11-11）

- 用户实际报错 `The ACP v2 surface does not translate async_task_spawned session updates yet`。当前 Claude ACP 0.98.0 的 `dist/async-tasks.js` 发布启动、进度和状态事件，但 `dist/v2/session-update.js` 的 `v2SessionUpdate` 未转换这三类事件，走默认分支抛错。这是本次后台任务失败的直接原因，不能反推此前所有连接丢失都由它导致。
- 在插件 `scripts/build.mjs` 的已有打包兼容层，将三类后台事件完整保留并转为带下划线的 v2 扩展；`src/acp-adapter.ts` 补齐进度扩展事件归一化，沿用现有任务状态、输出路径和日志处理。不修改第三方或宿主源码；上游转换位置变化时构建明确失败。
- 新增 `tests/claude-v2-background.test.mjs`，读取实际打包产物的转换函数：三类事件及后台任务后继续对话四项在旧构建全部失败，原始错误与截图一致；修复后通过。`npm run check` 类型检查、构建和全部 289 项测试通过。
- 真实 Claude CLI 配合本地 Messages 模型响应夹具，调用 `Bash` 的 `run_in_background`：收到任务运行和完成状态，轮次正常结束。临时探针及日志位于 `.cache/claude-v2-background/`；未请求真实模型端点，无界面渲染变化，未截图。

## Claude 断线后不再复用失效 Query（2026-11-11）

- 修复 Claude 内部 Query 已结束、外层 ACP 进程仍存活时，发送“继续”反复报 `The Claude Agent session has ended`。主会话 AIR 失败为 `severity: error`、`category: connection` 且动作包含 `new_session` 时，统一进入已有的连接失效处理，结束输出并关闭进程。旧连接缺失 AIR 通知时，识别 Claude 的明确 session-ended / process-exited 错误，覆盖 prompt 拒绝和 v2 idle 错误两条路径。
- 沿用 runner 的未确认请求保护：保留原生引用及轮次映射，不自动重发；用户核对历史或手动解除暂停后由新进程恢复原生会话。历史回放的旧失败不会使新连接失效；重试警告、普通服务错误和子会话失败不会关闭主连接。
- 上游依据：`node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js` 的 Query 消费异常处理、`queryClosed` 检查，以及 `dist/session-failure-extension.js` 的连接失败策略。未修改宿主或第三方源码。
- 回归先在修复前构建上复现两项失败（致命断线和已结束会话被误作普通轮次失败），修复后五项通过，包括历史恢复、轮次键一致和新消息仅启动一次。`npm run check` 类型检查、构建及全部 285 项测试通过。无界面渲染变更，未做截图；未重载运行中的插件，未在真实线上模型环境复现首次断线。

## ACP SDK 2.6.0（2026-11-11）

- 插件直接使用的 `@agentclientprotocol/sdk` 从 2.1.0 升至 npm `latest` 2.6.0，更新 `package-lock.json` 和第三方说明。Codex ACP 2.3.0、Claude ACP 0.98.0 及各自固定的 SDK 2.0.2 保持原版本；不覆盖上游依赖。
- 核对安装包 `dist/v2/acp.d.ts`、`dist/v2/unstable/schema/types.gen.d.ts` 和 `dist/core/stream.js`：新版 v2 传输流采用单条消息类型，连接处移除 `as never`，由类型检查验证流兼容性。新增可选能力不主动启用，既有协议行为沿用。
- 开发验证：`npm run check` 的类型检查、构建及全部 280 项测试通过；`node experiments/acp-native-probe.mjs` 使用真实 Codex / Claude CLI 和本地模型响应夹具，通过模型与技能读取、多轮、指定边界分支、技能调用、跨进程恢复及 Claude 运行中追加。未请求真实模型端点，未重载运行中的插件。
- 本次没有新增行为或缺陷修复，复用现有协议回归测试，未新增测试；此前 Claude Query 断线后复用失效会话的问题不在本次升级中修复。既有 `pnpm-lock.yaml` 早已与当前清单不一致，本次沿用项目 npm 流程，仅更新有效的 npm 锁文件。

> 各节记录的测试数量是该次 `npm run check` 的结果，括号内注明对应提交；之后的改动会增减测试，当前数量以实际运行输出为准。

## 修复新版上传回执（2026-11-05，0.2.7）

- DSH 0.2.2 的 `fileUploads.resolve()` 返回包含 `type`、`attachment` 的暂存附件，图片还有用于限额校验的 `encodedBytes`；旧版返回裸文件引用。插件原先再次包装成文件，导致 `File attachment reference is invalid`。
- 普通发送、用户委派及讨论共用格式归一化：新版保留完整暂存附件，旧版只包装一次；归属校验、附件内容验证和上传字节限制仍交给宿主。依据为该版本 `packages/client/file-upload/src/types.ts` 和 `packages/api/session-controller/src/commands.ts`。
- 回归先在旧构建复现重复包装及附件读取失败，修复后完整检查通过 282 项测试；真实 rc.1 的 `DSH_IMAGE_PROBE=1` 验证 Codex / Claude Code 同时上传图片与文件，两类附件都进入原生模型请求。只用本地模型响应夹具。没有改写已有会话中失败消息的引用。
- 额外运行的技能菜单探针未通过：原生 DSH 的技能选项未在超时内出现，未将该项算作本次附件验证通过，也未扩大到技能菜单修复。

## 兼容 DSH 0.2.2-rc.1（2026-11-05）

- 插件升至 0.2.6，9 个 DSH peer 精确加入 `0.2.2-rc.1`；未验证的 `0.2.2-rc.2` 仍被拒绝。
- 新宿主 `packages/client/ui-chat/src/client/chat/MessageItem.tsx` 的用户消息组件要求消息来源插槽的 `renderSlotChain`。原先另行注册包装组件会丢失此能力，导致宿主回退到原生消息、编辑入口消失。插件现在装饰运行时注册项的组件，保留宿主注入能力，通过注册表修订通知刷新已挂载消息，卸载时恢复原组件并保留其他插件后续替换。未修改宿主文件。
- 回归断言覆盖兼容版本、宿主注入能力、重复更新和卸载恢复；在原实现上确认失败。开发环境 `npm run check` 类型检查、构建及全部 281 项测试通过，环境仍链接既有宿主构建。
- 使用本机 DSH 0.2.2-rc.1 桌面版自带 CLI，在隔离 Web Profile 中运行完整 `experiments/dsh-web-probe.mjs`：Codex / Claude Code 连续对话和跨重启恢复、Codex 编辑重生成、刷新后旧轮次隐藏、回滚、分叉、未确认请求恢复及侧栏标识均通过。真实 CLI 使用本地响应夹具，不请求真实模型端点。无头 Chromium 截图已核对，编辑结果为 `.cache/edit-result-web.png`。

## 兼容 DSH 0.2.1-rc.5（2026-10-30）

- 清单将 9 个 DSH peer 增加 `0.2.1-rc.5`，插件版本升至 0.2.5，未经确认的 rc.4 和 rc.6 仍被拒绝。新增兼容检查在原清单上复现拒绝。
- 核对宿主 `dsh-v0.2.1-rc.3` 与 `dsh-v0.2.1-rc.5` 标签的源码差异：插件使用的后端核心包源码未改变；客户端主要变更推理展示及会话标签，插件未使用变更的推理插槽。
- 开发环境链接的是 `0.2.1-alpha.4` 宿主构建：`npm run check` 类型检查、构建及 278 项测试通过。尚未在 rc.5 桌面宿主中安装或运行插件，不能据此保证运行时完全兼容。

## ACP v2 与文件 rewind（2026-10-28）

- 两个生产配置均使用 ACP v2：`codex-acp 2.3.0`、`claude-agent-acp 0.98.0`、ACP SDK `2.1.0`。轮次由 prompt 接收确认及对应的 `state_update idle` 共同结束；错误、取消和不确定结果分别处理。恢复使用 `session/resume` 的完整回放，保留原有轮次键与指定消息边界分叉。
- 适配配置项标识、权限模式、权限请求、完整消息替换、终端 Base64/UTF-8 分片、文件差异和子代理；Claude 的 `_session/steering` 通过插件打包层接入已有实现。命令列表兼容两个上游适配器未提供 `type: command` 的旧格式，避免 SDK 2.1 过滤技能。没有修改宿主或 node_modules 源码。
- 上游依据：`node_modules/@agentclientprotocol/claude-agent-acp/dist/v2/{prompt,session,session-update,permission,tool-call}.js`；`node_modules/@agentclientprotocol/codex-acp/dist/index.js` 的 `toV2SessionUpdates`、`toV2AvailableCommands`、`startReplayMessage`、`promptV2`；SDK `dist/v2/unstable/schema/zod.gen.js`。宿主文本替换复用现有流的 abandoned/start 事件，最终仅保存一条消息。
- 独立「恢复文件与对话」入口位于用户消息旁。发送前及确认结束后记录 Git 快照；预览按轮次逆序三方恢复，展示文件列表、补丁和冲突。确认时复核工作区与对话身份，先准备原生分叉，再应用文件并切换绑定；冲突不执行恢复，不冲突的后续修改保留。编辑和仅回滚对话不恢复文件。
- 快照保存到 Git 公共目录内的独立库 `dsh-checkpoints.git`，保留引用只存在于该库，不进入项目提交图；无父提交且固定元数据，相同文件树复用快照和保留引用。首次使用时先迁移旧快照再移除项目中的旧引用，保留旧哈希和待完成预览；独立库引用保护快照免于垃圾回收。暂存区不变，覆盖二进制、增删、符号链接和特殊文件名。仓库锁协调恢复与新轮次开始，阻止同仓库运行中请求/后台任务与恢复并行。确认过程先持久化恢复记录，中断后可继续完成；未完成时阻止新请求、分支和目录切换，重复确认不重复执行。
- 范围：仅当前 Git 仓库的已跟踪和未忽略文件，不含关联项目；旧历史或缺失完整检查点的轮次不提供文件恢复。同轮期间的外部修改不能与代理修改区分，预览中明确说明。检查点会占用本地 Git 对象空间；恢复期间文件再次变化时保留文件并暂停。
- 实际验证：真实 Codex / Claude CLI 配合本地 Responses/Messages 夹具运行 `node experiments/acp-native-probe.mjs`，通过目录与技能读取、多轮、指定边界分叉、技能调用、跨进程恢复和 Claude 运行中追加。未请求真实模型端点。恢复服务、持久检查点、冲突、预览失效、存储中断重试和幂等由临时 Git 仓库测试覆盖。桌面和 390px 窄屏预览经无头 Chromium 验证并核对截图：`.cache/rewind-preview-web.png`、`.cache/rewind-preview-mobile-web.png`。

- 最终检查：`npm run check` 的类型检查、构建及全部 271 项测试通过。关键失败条件已先复现，持久恢复记录和索引错误保护还通过临时移除实现的反向验证。当前工作区同步至 `origin/main@7bb10c8`，无合并冲突；未提交、推送或重载正在运行的宿主。

## Codex / Claude Code 原生后台任务面板（2026-10-24）

- 范围：后台任务面板，包含运行中/已结束任务、命令、输出、退出码（有可靠值时）、耗时、单任务停止和清空已结束任务；不包含文件变更汇总。复用宿主 `jobs` 服务和已有面板，不修改宿主及其构建产物。
- 接入：`AcpSession` 将 AIR `async_task_*` 生命周期与来源工具的终端输出关联，发送独立于轮次的 `session.task.changed`；`DshRunner` 持续消费这些事件，`BackgroundJobs` 按 DSH 会话登记原生任务。后台任务跨轮次保活、Claude Code 的自动跟进机制保持原样；登记层收取终态，阻止 `tool-jobs` 重复唤醒模型。进程退出时结束仍在运行的面板记录。
- 原生依据：`node_modules/@agentclientprotocol/codex-acp/dist/index.js` 的 `CodexBackgroundTerminalTasks` / `handleNotification` 先发布任务结束，再渲染命令最终输出与退出码，按同一工具 ID 合并后提交终态；两种适配器的 `_session/async_task/stop` 都由根会话持有，子代理任务停止也发往根会话。Claude 事件及日志路径见 `node_modules/@agentclientprotocol/claude-agent-acp/dist/async-tasks.js`。
- 退出码与输出：Claude 的 `dist/tool-calls/reporters/bash.js` 会给工具调用默认填入 `0/1`，不能把后台启动成功当作进程退出成功；有任务输出文件时，从 CLI 最终 `[exited with code N]` 标记读取真实退出码，缺少可靠值时保留任务状态。日志按宿主输出源拉取，支持文件晚于任务生成、UTF-8 跨读取边界、输出截断与结束前最后一次排空。
- 已知限制：没有 `jobs` 服务的旧宿主继续原有会话行为，不提供此面板。输出以原生 CLI 的实际事件/日志为准；本地原始 ACP 探针确认 Codex 可能不发布转入后台前已被工具收取的早期输出，不能在面板中补造。原生面板的清空仅隐藏已结束行，任务列表与宿主一样不跨应用重启持久化。
- 测试：新增任务登记、输出去重、暂停恢复、会话隔离、停止路由、退出码和进程退出用例；适配器测试覆盖任务前输出、跨轮次更新及超过最近命令缓存容量的关联。缺少任务事件、恢复后遗留暂停进度、子代理停止会话 ID 错误及后台退出码误用均已先验证失败再修正。`npm run check` 的类型检查、构建及全部 229 项测试通过。
- 界面验证：使用桌面 rc.3 自带后台 CLI、本地 Responses/Messages 夹具与无界面 Chromium，运行 `DSH_BACKGROUND_PROBE=1 node experiments/dsh-web-probe.mjs`。真实 Codex / Claude Code 均显示运行中与已结束任务，终端输出区域保留“开始/完成”日志、退出码和耗时，清空后入口隐藏；截图保存为 `.cache/background-{codex,claude-code}-{running,done}.png` 并已人工核对。没有调用真实模型端点；停止与失败条件由真实宿主任务登记层和 ACP 协议夹具验证。
- 基线：在已有主工作区开发，开始时 `main` 与本地 `origin/main` 均为 `a17be19`，没有合并冲突；当前运行中的插件未重载。

## 兼容 DSH 0.2.1-rc.3（2026-10-24）

- 问题：DSH 0.2.1-rc.3 的插件兼容检查拒绝本插件 0.2.3——9 个 `@deepseek-ai/dsh-*` peer 范围只到 `0.2.1-rc.2`，宿主提示不兼容并建议卸载重装。0.2.1-rc.2 起宿主按标签源码 `packages/boot/app-boot/src/plugin-compatibility.ts` 的规则，逐个比对带 `engines.dsh` 或 `@deepseek-ai/dsh-*` peer 的插件与运行版本。
- 决定：把 `0.2.1-rc.3` 加入这 9 个 peer 范围，版本升到 0.2.4；未验证的 `0.2.1-rc.4` 与更早的 alpha 继续拒绝。`@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery` 不在宿主这项检查的范围内，沿用原声明。
- 客户端：rc.3 的 `ConfigFormSnapshot` 已没有 `mode` 字段（浏览器偏好统一由 Host settings 文档持久化，0.2.1-rc.2 源码即无该字段）。把“进程内表单”的判定改为防御性读取 `mode`：旧宿主仍走插件 RPC 兜底，新宿主走宿主 `configForms`。自建快照的类型用交叉声明兼容仍要求 `mode` 的旧宿主构建类型，运行时不再写该字段。rc.2/rc.3 上该兜底本就不触发，行为与之前一致。
- 工具链：rc.3 宿主把 React 类型包提到根 `node_modules`（此前在各客户端包内），`scripts/typecheck.mjs` 改为优先根目录、回退旧布局，同一脚本覆盖两种宿主源码树。
- 测试适配 rc.3：JSONL 会话后端由默认导出类改为 `{ name, apply }` 函数式模块，用 `tests/session-persistence.mjs` 归一化两种形状；技能客户端新增 `ctx.uiConversation.userText` 依赖，补替身；原生开始页的 `GuideBody` 新增 `useEntryPins` / `useEntryActions` / `setPinned` 与 `Menu`，测试补上；远程配置表单快照不再断言 `mode`。
- 验证：在 `dsh-v0.2.1-rc.3` 标签源码的临时 clone（`pnpm install`、`build:native-system` 使用桌面版自带的 `system.node`、`build:lib`）上运行 `npm run check`，类型检查、构建及全部 225 项测试通过。用 rc.3 的 `evaluatePluginCompatibility` 验证：0.2.4 通过，`0.2.1-rc.4` 仍被拒绝。`.cache/live` 已更新到 0.2.4。
- 未验证：未重启运行中的 DSH，兼容提示是否消失需重启后确认；未在 rc.3 桌面版里实测 Codex / Claude Code 会话（复用 rc.2 的验证范围）。

## 宿主说明不再引导 Agent 切换会话目录（2026-10-20）

- 决定：Worktree 只由用户手工创建，并在该目录新开会话进入。宿主说明删除 `directory` 入口的指引，Agent 不再把现有会话切换到 Worktree；入口、目录服务和 Git 侧栏调用保持不变。下一节“显式进入 Worktree 时调用 `directory`”的决定由本节替代。
- 验证：说明不再包含该入口的回归测试已在旧代码上失败；`npm run check` 的类型检查、构建及全部 223 项测试通过。未重载运行中的插件，新说明在重载后的新会话生效。

## Agent 进入 Worktree 的会话目录同步（2026-10-20）

- 问题：Agent 通过命令创建 Worktree 并为后续命令指定 `workdir`，没有更新宿主会话目录或 Harness 绑定；成员弹窗与 Git 面板因此仍显示主目录。成员弹窗还只监听原始项目目录，打开后不会跟随当前目录投影刷新。
- 决定：显式进入新建或已有 Worktree 时调用会话鉴权的 `directory {path}` 入口，立即同步宿主目录和绑定；本轮后续命令显式使用新目录，下一轮从该目录恢复同一原生会话。有后台任务时拒绝切换，不终止任务。临时读取其他目录不切换会话。
- 实现：复用现有会话凭据和桥接，拒绝伪造 `sessionId`、非绝对路径及无效目录；统一服务也供 Git 侧栏调用。执行器保存绑定时按会话串行保留已提交目录，避免当前轮完成时写回旧值；读取宿主当前目录并在原生进程目录变化后恢复原身份。成员弹窗监听目录投影并取消旧请求。
- 验证：`npm run check` 的类型检查、构建及全部 223 项测试通过；核心新增回归先在旧代码上失败。无界面成员弹窗截图位于 `.cache/team-directory-switched.png`。临时真实 Git 仓库通过 Agent CLI → Harness → Git 侧栏接口的目录、分支、文件读取、其他会话隔离和切回主目录验证；宿主目录服务为测试替身。Git 侧栏配套改动的类型检查、86 项测试和构建通过。
- 基线：本插件 `origin/main` 为 `db19b96`，Git 侧栏为 `eb0d51c`；使用独立 worktree 的 `fix/agent-worktree-directory` 分支，未修改宿主。未重载当前运行中的插件，未实测真实原生 CLI 进程及已有终端；需重载两个插件后在新轮次使用新入口。

## 外部 Harness 自动标题（2026-10-19）

- Codex / Claude Code 的用户消息原本会被标题服务记录为待处理任务，但外部对话不经过 DSH 的原生 LLM 请求，因而不会启动标题生成。`DshRunner` 现在在这些用户消息写入后消费标题服务已排好的任务；沿用其首条 / 全部提示频率、手动标题锁定、插件开关、旧请求取消和结果验收，不调用会解除锁定的 `refresh()`。
- 标题模型按用户决定沿用 DSH：标题插件显式配置的 provider/model 优先；否则提供 `agentDefaultModel.currentSelection()` 的当前默认路由。标题请求独立于原生会话，不发送额外的 Harness 提示，不写入虚构的 `request/header`，失败或缺少模型凭据时保留原标题且不阻塞对话。
- 兼容入口集中在 `src/dsh-runner.ts`：当前宿主没有公开的自动启动接口，读取 `sessionTitle.work` 并调用 `startPending`（依据 `node_modules/@deepseek-ai/dsh-session-title/lib/index.js`）。启动前检查 Map / 函数能力，宿主接口不匹配时记录警告并保留兜底标题；未修改宿主文件。宿主将来提供公共接口时应替换此入口。
- 验证：6 项新增行为测试均在改动前的构建产物上失败；修复后，包含原生会话对照的 7 项新测试通过。最终 `npm run check` 的类型检查、构建和全部 180 项测试通过，覆盖两种 Harness、首条 / 全部提示、显式 / 默认标题路由、手动标题锁定、插件关闭、失败不阻塞及旧结果不能覆盖新消息或手动标题。
- 真实网页：使用桌面版附带的 DSH 0.2.1-rc.2 CLI，在隔离 Profile 中运行 `DSH_TITLES_PROBE=1` 网页探针；真实 Codex / Claude Code CLI 各连续对话两轮，顶部与侧栏更新到第二轮标题，4 条用户消息恰好生成 4 次标题，截图已核对。模型全部使用本地响应夹具，未调用真实模型端点；当前使用中的 Profile 未重载。探针支持 `DSH_COMMAND` 指定匹配的宿主 CLI，未指定 `CLAUDE_COMMAND` 时按 PATH 查找 Claude Code。

## 会话关联项目（2026-10-06）

- 行为：Codex / Claude Code 会话在加号菜单“添加”分组的“关联项目”（`/link`）中勾选宿主已注册的其他项目；Harness 在本会话中直接访问这些目录。按会话保存在绑定的 `linked`（工作区 id），每次打开会话时按宿主当前的项目列表解析为路径，已移除的项目与会话自身目录自动排除。
- 做法：两个适配器都支持 ACP 标准字段 `additionalDirectories`，插件只负责在 `session/new`、`session/load`、`session/fork` 传入，不自建访问机制。依据：claude-agent-acp 0.84.0 `dist/acp-agent.js` 的能力声明（`sessionCapabilities.additionalDirectories`）与 `createSession`（合并进 SDK `options.additionalDirectories`），`computeSessionFingerprint` 把它计入会话指纹；codex-acp 2.1.0 `dist/index.js` 的 `readAdditionalDirectories`（要求绝对路径）、`createSessionConfig`（各根目录标为 `trust_level: "trusted"`，并经 `mergeSandboxWorkspaceWriteRoots` 并入 `sandbox_workspace_write.writable_roots`）与 `addAdditionalDirectoriesToSandboxPolicy`（仅 `workspaceWrite` 策略扩大可写根）。
- 修改关联：两个适配器都没有在已打开会话上更换目录的请求，所以保存时关闭该会话的原生进程（保留其子代理记录），下一轮按 `session/load` 带新目录恢复。运行中、有待确认结果或仍有后台任务时拒绝修改。
- 模型如何得知：项目名称与路径写进会话说明（`OpenSessionInput.instructions`，Claude Code 的系统提示、Codex 的 developer instructions），不进入用户输入，不影响原生标题与轮次标识。
- 范围：分支复制绑定时沿用关联；首条消息前切换 Harness 时保留。委派出的会话不继承，讨论会话与 DSH 原生会话不支持。读写范围由各 Harness 的权限模式决定，插件不另设只读关联。
- 未做：Codex 的 `@` 插件列表（`plugin/installed` 的 `cwds`）仍只按会话目录读取。
- 入口：用宿主指令菜单的公开注册接口 `commandUi.register` 注册动作类指令 `link`（`deepseek-harness/packages/client/ui-commands/src/client/contract.ts` 的 `ActionSpec`），选中后打开插件自己的项目面板，渲染在宿主弹出列表所在的 `conversation.input.overlay` 插槽。宿主把贡献的指令排在“指令”分组末尾（`presentation.ts` 的 `sectionRows`），插件在已有的菜单改写里把它挪到“文件”下面并沿用其分组标题；DSH 原生会话不显示该项。最初放在输入栏左侧的独立入口已移除：那一行在手机宽度下本就放不下。
- 为什么不用宿主的弹出选择（`PopupSelectSpec`）：它打开后一定聚焦自己的搜索框（`PopupSelectView.tsx` 的 “Focus the search input after it mounts”），手机上会唤起输入法，且没有关闭搜索框的选项；选中一项后还会关闭，无法连续勾选。插件面板没有输入框、不取焦点，勾选后保持打开。
- 面板展示：打开时已关联的项目排在最前，勾选后不重排；每项下方显示所在位置而非完整路径（主目录写作 `~`，与项目同名的末级目录省略）。修正了一处布局缺陷：菜单是带最大高度的纵向弹性容器，选项行原先可被压缩，条目多到需要滚动时每行被压到最小高度，换行的路径压在下一项的名称上；现在选项行不收缩（`.hp-option{flex:none}`），该样式由插件所有菜单共用，模型等列表在条目很多时同样受益。
- 列表两端的缓冲动画（用户要求）：滚轮或手指拖到列表尽头再继续时，行按 iOS 式阻尼让位（累计拉力越大越硬，上限约 33px），松开后带回一点过冲地弹回（`useRubberBand`，340ms `cubic-bezier(.3,.9,.35,1.05)`）；外壳（背景、圆角、阴影）不动，行包在一层 `hp-menu-body` 里整体位移，避免浮层脱离输入栏。内容不超过最大高度（无可滚动）的列表不触发；`prefers-reduced-motion: reduce` 时整体关闭。反向输入先把拉力解到 0 再恢复原生滚动，回弹中途再次接手会从当前视觉位置续拉。滚轮与触摸（CDP 派发触摸事件）两条路径均有测试，测试先在未实现的代码上确认失败。
- 自定义目录（仅本会话，用户决定）：面板的“选择其他目录…”逐级浏览主机文件夹并关联当前目录，存入绑定的 `linkedPaths`（绝对路径），打开会话时排在已关联项目之后一并作为 `additionalDirectories` 传入，说明文字里以末级目录名称呼。路径来自远程调用，服务端逐个校验：必须是绝对路径、存在且是目录、不是会话自己的目录（或 worktree 的来源仓库）；与已注册项目同路径的转为关联该项目。已删除的目录在打开会话时跳过，避免把不存在的工作区根交给 Harness。
- 目录列表接口 `directories`：只对已绑定 Harness 的会话开放（与其他接口相同，先经宿主的会话归属校验），每次返回一级的普通子目录，跳过隐藏目录，上限 500 个；缺省列主目录。没有复用宿主的目录浏览接口：其后端在启动时二选一（`deepseek-harness/packages/host/directory-picker-auto/src/resolve.ts`），绑定回环地址的 macOS / Windows 用系统对话框，此时浏览接口直接拒绝（`api/workspace-controller/src/directory-picker.ts` 的 `requireCapability`），对话框又开在电脑屏幕上，手机无法使用。
- 未做：新建文件夹、显示隐藏文件夹、手动输入路径、把目录注册成 DSH 项目（最后一项是用户选择不做）。
- 点 **+** 带起的键盘：宿主在打开加号菜单前会聚焦草稿编辑器（`ui-conversation/src/client/skeleton/InputBar.tsx` 的 `onToggleCommandMenu`），触屏上因此弹出键盘。插件记录当前文本框的焦点是否来自用户自己（点在该文本框内，或来自键盘），打开面板时只在“触屏、且焦点是点别的控件带来的”情况下让它失焦（`trackTyping`）；鼠标与键盘操作不受影响。键盘在点 **+** 到选中条目之间仍会出现，这一段由宿主决定。
- 手机端：手机经浏览器打开的是同一套 DSH Web，加号菜单是宿主界面。同一行里从入口左缘展开的两个浮层（额度浮层、恢复会话浮层）共用 `useOnScreen`：打开后若超出屏幕右缘则向左拉回；额度浮层此前在 390px 下横跨 252–516。
- 未验证：真实 Codex / Claude Code CLI 在关联目录中的实际读写与审批表现；真实 DSH（桌面版与手机经 dsh-remote-control）里加号菜单条目、项目面板的实际位置与外观，以及真机上键盘是否如预期收回；目前验证的是传给宿主的条目、面板自身的行为和焦点判断逻辑。

## 开发时免重启重载（2026-10-02）

- 做法：不在插件内实现重载，使用 DSH 自带的热重载。Profile 以 `link:` 安装 `.cache/live`，并在 `cordis.patch.yml` 的 `hmr` 条目里把 `base` 指向该目录、`root` 设为 `dist`；`npm run dev:reload` 构建后把发布文件复制进去，入口 `dist/dsh.js` 最后写入。设置步骤见 README。
- 为什么必须链接安装：宿主 `dsh-hmr` 在收集依赖和判定重载时跳过路径含 `/node_modules/` 的模块（`deepseek-harness/packages/boot/hmr/src/index.ts` 的 `loadDependencies` 与 `analyzeChanges`），以 tgz 安装的实体包永远不会被重载。
- 为什么不直接监听 `dist/`：`npm run check` 会重建 `dist/`，而重载会执行 `harness: adapters` 的释放逻辑，取消所有运行中的轮次；在 DSH 里用本插件开发本插件时，检查会打断正在跑检查的会话。
- 验证：隔离的 `DSH_HOME`（Web Profile，DSH 0.2.0-rc.2）中，发布后宿主在不重启进程的情况下重新求值 `dist/dsh.js` 并重新执行 `apply`；仅运行 `npm run build` 不触发；触碰 live 中的 `dist/client.js` 后，`/plugins/events` 推送了本插件的 `rebuilt` 帧。进程带或不带 `--expose-internals` 都会重载（不带时宿主经 `node-addon-require-builtin` 取得模块加载器，`deepseek-harness/vendor/loader/src/internal.ts` 的 `requireInternal`）。新增 `tests/dev-reload.test.mjs`，在脚本缺失和入口先写两种情况下均失败；`npm run check` 全部 135 项通过。
- 清单修正：`dist/dsh.js` 运行时导入 `@deepseek-ai/dsh-brand`，此前未声明为 peer。宿主对链接安装的插件只把声明为 peer 的包路由到自带副本（`deepseek-harness/packages/boot/app-boot/src/profile-resolution/resolver.ts` 的 `routeLinked`），其余按 Node 默认规则向上查找；未声明时只能经由本仓库 `node_modules` 的开发链接解析，上层没有 `node_modules` 的链接目录会报 `failed to import`。现已补入 `peerDependencies`，并加测试要求入口导入的每个 `@deepseek-ai/*` 包都已声明（修正前失败）。
- 多插件监听：`base` 设为共同父目录、`root` 列出三个目录（本插件的 `.cache/live/dist`、`dsh-git-sidebar/lib`、`dsh-remote-control/lib`）时，三个插件的主机侧入口各自改动后都被重新求值，进程不重启。使用三个插件的副本在隔离环境中验证，未改动另外两个仓库。
- 未验证：桌面版上的实际表现（界面不刷新即更新、桌面壳转发事件流）、重载后已有 Harness 会话继续对话。

## Codex 默认模式下的提问面板（2026-10-01）

- 现象：Codex 会话有时说“已发出选项”却没有弹出选项面板。原生记录显示模型调用的是 `request_user_input_async`，立即得到 `{"accepted":true}` 后继续并结束该轮。
- 原因一：Codex 的等待式工具 `request_user_input` 在默认协作模式下返回 `request_user_input is unavailable in Default mode`，只有打开 `features.default_mode_request_user_input` 才可用（Codex CLI 0.159.2，标记为 under development）。插件此前没有设置它，而提示文字要求模型使用这个工具。
- 原因二：带 `request_user_input_async` 的模型（模型目录的 `model_messages` 引导使用它）改用这个不等待的工具。Codex 把问题作为一条已完成的助手消息（`delivery: "async"`）发出，没有增量；codex-acp 2.1.0 的 `createItemEvent` 对已完成的 `agentMessage` 只记录阶段并返回 `null`（`node_modules/@agentclientprotocol/codex-acp/dist/index.js`），所以问题正文也不显示。
- 修正：`CODEX_CONFIG` 合并 `features.default_mode_request_user_input = true`（用户自己设置的值优先）；交互说明明确 Codex 不要使用 `request_user_input_async`；构建时给 codex-acp 加一处补丁，把 `delivery: "async"` 的已完成消息作为助手消息转发，模型仍用异步工具时问题和选项至少以文字显示。
- 未做：把异步提问变成可点击的面板。它不等待回答，选择只能作为下一条用户消息发出，与等待式提问的语义不同。
- 验证：`node experiments/user-input-probe.mjs`（真实 Codex CLI 与打包的 codex-acp，本地模型夹具）。修正前失败于 `request_user_input is unavailable in Default mode`；修正后两项均通过。异步一项需要含该工具的模型目录，默认读取 `~/.codex/models_cache.json`。

## ACP 2.1.0 同步兼容（2026-10-01）

- Codex ACP 更新至 `2.1.0`；Claude ACP `0.84.0`、ACP SDK `1.5.1`、Claude Agent SDK `0.3.284` 保持当前版本。本次按 npm 发布包的 ACP v1 接口实现，未切换尚未发布的 v2 路由。
- 文件工具实时与回放共用映射：读取 AIR 的 `content.diff`，支持 Write 的 `path`、`file_text`、`file_content` 别名；保留稀疏更新直到完成，通用多文件补丁恢复为逐文件编辑行。依据：`node_modules/@agentclientprotocol/claude-agent-acp/dist/tool-calls/renderer.js`、`dist/tool-calls/reporters/file-edit.js`。
- 自定义答案按 AIR 的布尔或对象元数据关联问题，保留旧 Claude 字段名兼容。单选允许一个选项加一段备注；Codex 纯自定义答案写入主字段，Claude 写入备注字段。保密选择及备注通过现有临时保密面板发送，不写入普通问题记录。依据：Claude `dist/elicitation.js` 和 Codex `dist/index.js` 的 `buildUserInputRequest` / `convertUserInputResponse`。
- 审批读取 `_meta.jetbrains.air.permission`，兼容旧字段并保留长标题；网页工具识别新版 `{ query, action }`；本地图片 `resource_link` 进入已有持久附件通道，拒绝远程链接及普通文件。依据：Claude `dist/permissions/presentation.js`，Codex `dist/index.js` 的 `WebSearchReporter`、`ViewImageReporter`、`ImageGenerationReporter`。
- 声明 `session.notices`，结构化通知、Claude `informational` 与连接提醒投射为宿主 notice，不当作模型回答或历史完成证据。工具未完成时，通知仍按已有消息顺序等待工具结果。依据：Claude `dist/session-notices.js` / `dist/acp-agent.js`。
- `config_option_update` 替换完整目录与校验集，同步模型、思考、权限和附加配置；活跃会话菜单直接读取当前目录，委派目标仍读取独立默认目录。打开菜单重新加载，避免旧绑定值覆盖当前值。
- `_auth/status_update` 更新临时账户状态；身份变化或认证失败使旧额度和目录缓存失效，旧账户在途探测不能写回新缓存。相同身份重复上报继续复用缓存。界面显示上游账户标签，账户信息不保存到绑定；共享轮询按依赖匹配结果，切换账户来源或会话时立即隐藏旧值。依据：两适配器的 `dist/auth-status.js`（Codex 合并在 `dist/index.js`）。
- 保留 SDK 32 MiB 输入帧限制，超限的具体传输错误使轮次和会话报告故障；边界内的工具输出仍受插件输出上限约束。依据：SDK `dist/stream.js`、`dist/stream-limits.js`。
- 保留讨论只读、隐藏 `/rename` 回放、SDK 提示屏蔽及子代理线协议兼容；许可证声明更新并打包 SDK 原始许可证。原生 ACP 探针不再固定 Homebrew 路径。
- 验证：`npm run check` 全部 127 项通过，包含类型检查与构建；9 项相关回归在修改前源码上均失败；旧轮询显示旧额度的浏览器回归也在修正前失败，还原后全部通过。真实 Codex / Claude 原生恢复、轮次键、按轮分支、技能和 Claude 运行中插入通过；两 CLI 的实际工具写入均被只读讨论阻止；浏览器保密面板验证密码及选择备注遮蔽、按会话提交和提交后清除。完整网页探针覆盖两种 Harness 的对话、重启恢复、编辑重跑、回滚、分支和侧栏标识。
- Review 后修正（同日，`npm run check` 133 项通过；下列各项的新测试均先在修正前的代码上失败）：
  - 模型、权限菜单：打开时通过已有的重载计数重新读取目录；关闭不再打断选择请求，选择后按钮恢复可用并显示新值。
  - `config_option_update` 重建目录时保留 `session/new` 的 `models` 扩展，各模型支持的思考强度不再丢失。
  - 已显示为 `edit` / `write` 的行保留工具输入，不被 Claude PostToolUse hook 的分段 diff 改写（`dist/diff.js` 的 `toolUpdateFromDiffToolResponse` 按 hunk 拆分）；实时与回放一致。只带状态的完成更新保留已有文本，图片不再覆盖文本。
  - 本地图片读取失败、超限或格式不支持时，在工具结果里写一行说明，不再让整轮失败。
  - 共享轮询区分“身份依赖”和“刷新依赖”：只有会话、账户来源或账户变化才隐藏旧值，轮次开始和结束只重新读取。
  - 账户身份按上游 `sameIdentity` 的口径比较（kind，加 `account` 的邮箱或 `api_key` 的来源），同一登录的不同载荷不再清缓存；首次上报不清缓存，除非是未登录。账户状态按 Harness 保存在内存中，会话进程关闭后仍显示。
  - 适配器在轮次之外发出的通知，等当前步结束后再写入会话记录，不会插在工具调用与结果之间。
  - 活跃目录与配置当前值使用同一判定：只有同一 Harness 的活跃会话才代表该绑定。
  - 修正后用重新打包的插件重跑了完整网页探针和保密面板探针，均通过；原生 ACP 探针与讨论只读探针未重跑。

## Codex ACP 2.0.1（2026-10-01）

- `@agentclientprotocol/codex-acp` 从 1.12.0 升级到 2.0.1，ACP SDK 保持 1.5.1。新版 `node_modules/@agentclientprotocol/codex-acp/dist/index.js` 的 `CommandReporter` / `AcpToolCallRenderer` 将 AIR 终端输出改为 `_meta.terminal_output_delta`，退出码放在 `_meta.terminal_exit`；客户端声明增量能力，实时、历史回放与子代理共用转换逻辑并保留输出上限。非终端搜索结果的 `rawOutput` 同样显示。
- 新版 `AgentMode.ReadOnly` 已恢复真正只读，且新增 `workspace-write` 预设；讨论仍保留强制只读与禁用继承执行能力的构建补丁。完全访问模式的危险标记读取 `_meta.jetbrains.air.kind`，同时兼容旧字段。文件 diff 未声明 `diffPatch` 能力，继续使用上游提供的 `oldText` / `newText` 格式。
- 回归用例直接执行已安装新版的事件渲染代码，验证增量输出、失败退出码、截断、子代理输出与恢复后的轮次键；输出与危险标记用例均已在修复前失败。
- 验证：`npm run check` 通过（120 项测试，含类型检查与构建）；真实 Codex CLI 0.159.2 的目录探测、多轮对话、技能、按轮分支、新进程恢复与轮次键一致性通过，Codex / Claude 的实际只读写入探针均通过。原生模型夹具复用 `delayedFixture` 为 Codex 回复生成唯一消息 ID，避免新版按消息 ID 截止分页时被夹具重复 ID 提前截断。
- Claude 分支历史差异已一并修复：`node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js` 的 `REPLAY_HIDDEN_COMMANDS` 漏了本地 `/rename`，导致插件开场命名被恢复成用户轮次。`scripts/build.mjs` 仅为打包产物补齐该列表，并校验替换位置；普通 `/rename` 文本、混合正文、自定义技能仍保留。打包产物的回归测试已在修复前失败；最终 `npm run check` 121 项通过，真实 Codex / Claude 探针的分支、恢复、轮次键、技能与 Claude 运行中插入消息全部通过。

## 子代理运行态可见性（2026-09-26）

### 问题

- 右侧「子代理」面板每个子代理只有 8px 圆点加一行 12px 灰色状态字：运行中与已完成只差一个颜色和一个词，看不出它是否还在动，也没有「跑了多久 / 多久没动静」。
- 状态只在展开面板里可见，切到同一分栏的其它 tab 就完全看不到还有子代理在运行。

### 决定

- 契约 `HarnessSubagent` 增加 `startedAt` / `updatedAt` / `finishedAt`（ISO 字符串）。ACP 适配器首次出现时写下起点与更新时间，运行期间每次活动刷新 `updatedAt`，结束（完成/失败/取消）时把两者定格为同一读数，之后到达的迟到事件只进 entries、不再改动时钟。DSH 原生子代理（`nativeSubagent`）按子会话日志的事件时间打点：最后一个 `turn/start` 为本轮起点、`turn/end` 为终点（与状态取同一轮）；fork 子会话的继承前缀按 `observation.inheritedEventCount` 切掉，只用它自己的事件（顺带修掉「任务写成父会话提问」）；日志不可读时退回实时会话的 `header.createdAt`。
- 面板每行改为状态芯片：运行中（蓝）显示「运行中 · 已跑时长」，已完成（绿）/失败（红）/取消（灰）显示「状态 · 耗时」，底与字取同一个状态色（`color-mix`，与宿主状态 Tag 同法）。运行中的行再补一行「当前动作 + 距上次活动多久」，让「还在跑」与「卡住了」分得开。耗时才用 1 秒时钟，数据仍按 2 秒轮询；没有运行中子代理时不挂时钟。resume 重放没有原始时间（ACP `session/update` 不带时间戳），不足 1 秒的读数就不打印，避免给出「耗时 0 秒」。
- 面板与标签页 chip 共用同一 `sessionId` 的 subagent feed，并按宿主 `useTabInfo().tab.visible` 门控：只有真正在屏上的那一方（面板作为活动 tab，或 chip 在展开的侧栏里）才轮询，隐藏的一方只读缓存，最后一个在屏读者离开即停表。于是侧栏收起、切到别的 tab 或会话只在后台保留时都不会继续请求宿主。chip 上显示运行中数量，不必打开面板也能看出是否在运行。
- 淘汰（`SUBAGENT_LIMIT`）优先丢第一个非运行中的子代理，运行中的不会被静默挤掉。

### 验证

- 新增 `tests/subagent-panel.test.mjs`：运行中子代理的芯片、耗时、当前动作与静默时长；运行中/已完成靠颜色与动画区分（Chromium 计算样式 + `prefers-reduced-motion`）；折叠的任务两行截断按行盒裁剪（间距改用 margin，渲染实测高度 36px；修前是 44px，会露出下一行的上半截）；chip 与面板注册同一个 `sessionId` 的 `harness/subagents` 读取；chip 渲染出运行中数量、无运行时不带角标；两个在屏订阅者只发一次请求、隐藏订阅者不发请求、最后一个在屏读者停表而最后一个读者释放缓存。旧客户端上五条全部失败（`SubagentRow`/`subscribeSubagents` 不存在、无 `sidebar.right.pane.tab.title` 注册）。
- `tests/acp-adapter.test.mjs` 补时间戳断言：Agent 调用打开时 running 且 `finishedAt: null`；完成后 `finishedAt` 不早于 `startedAt` 且与 `updatedAt` 相等；**settle 之后 25ms 才到的迟到消息**不改变时钟（去掉「仅运行中才推进 `updatedAt`」即失败）；重放后仍为已结束状态、时间戳是本次恢复时刻。
- `tests/dsh-service.test.mjs` 的 DSH 原生子代理用例改成确定时间与 fork 前缀：日志首条是父会话继承的提问，`startedAt` 取自己的 `turn/start`、`finishedAt`/`updatedAt` 取 `turn/end`，`task` 是自己那条；无日志的子代理退回 `header.createdAt`。去掉前缀切片即失败。
- 已知残留：进程被回收后保留的是最后一次快照，若快照里仍有 running 的子代理，芯片会继续计时；此时「当前动作 + 多久没动静」仍在增长，可据此判断它已经没有活动。原生路径里子会话日志损坏且会话已不在世时，起点只能取当前时刻（无从得知真实起点）。`SUBAGENT_LIMIT` 在原生路径仍按最旧淘汰（>200 个后代才会遇到）。
- `npm run check` 通过（104 项测试，含类型检查与构建）。
- 未执行：`npm run probe:web`（本机没有 `dsh` CLI，无法在临时 Profile 里做真实浏览器的端到端验证）。面板外观改为用 `.cache/panel-preview.mjs` 以宿主真实 token 渲染截图核对（`.cache/panel-preview.png`）。

## 讨论只读权限（2026-09-20）

- 委派和讨论输入条统一使用多选分段按钮，至少保留一个目标。委派为每个选中类型创建独立会话，附件与回传设置共用，skill 只执行一次后批量交接；重复请求复用原会话。讨论授权记录所选类型，主 Agent 分工必须覆盖所选类型且不得越界，DSH 原生选项禁用。

- `delegation.discussion` 持久标记讨论参与者，创建、恢复与审批统一按该身份限制；普通委派保持原行为。讨论参与者不可嵌套委派、创建讨论或分支、切换权限或配置。
- ACP 保留 `reject_once` / `reject_always` 语义；讨论自动选择一次性拒绝，缺少该选项则停止。问题自动取消，权限漂移停止会话，失败状态与原因进入汇总且不自动互评。
- `codex-acp@1.12.0/dist/index.js` 的 `AgentMode.ReadOnly` 实际是 `workspaceWrite`，因此在打包时通过 `scripts/discussion-sandbox.mjs` 对讨论进程强制 `readOnly` 沙箱，并禁用继承 MCP、应用、多 Agent、hooks、插件、电脑/浏览器操作与依赖安装能力；构建会校验补丁接缝，版本不兼容时失败。
- `claude-agent-acp@0.78.0/dist/acp-agent.js` 的 `createSession` 支持 `_meta.claudeCode.options`：讨论使用 `plan`，同时仅提供 Read / Glob / Grep / WebSearch / WebFetch，禁用继承设置中的 hooks、插件和 MCP，不能将 `plan` 本身当作强制只读。
- DSH 原生因无法锁定只读，整组分工在创建参与者之前拒绝包含 DSH 的请求。下文历史记录的可选参与者与嵌套行为由本节替代。
- 验证：`npm run check` 的 67 项测试通过，新增核心用例已在旧实现失败；`node experiments/discussion-native-probe.mjs` 使用本地模型夹具驱动真实 Codex / Claude Code CLI，两者写入均被阻止，Claude 未向模型暴露写入、Shell 或子 Agent 工具。

## 当前委派与讨论行为（2026-09-19）

- 委派只能由用户通过输入框的 `/delegate` 指令明确发起；模型不再拥有创建委派会话的工具或凭据，subagent 能力不受影响。
- 任务复用原输入框，支持文本、图片和文件；新会话与来源会话在左侧列表中同层展示。
- 完成回传是每次委派的显式开关，默认关闭；关闭时不唤醒来源会话。
- 任何会话，包括委派会话，都可以由用户继续明确委派新会话。下文更早的“自动委派/自动唤醒/禁止嵌套委派”仅为历史记录，不代表当前行为。
- 委派可选独立 worktree（仅 Codex / Claude Code，默认关闭）：代码创建含未提交改动的快照 worktree；每轮结束有改动时在委派会话中询问合并（三方合并为未提交修改）、放弃或暂不处理；合并冲突时不应用任何改动。讨论模式暂不使用 worktree。
- 委派可指定目标项目（2026-10-04）：委派栏的“项目”下拉列出宿主已注册的工作区，默认当前项目；选中后会话创建在该工作区，Harness 探测、模型目录与校验、独立 worktree 均以该项目目录为准，权限映射、回传与读取不变。仅支持已注册项目；讨论模式不跨项目。
- 讨论只能由用户通过 `/discuss` 明确开启；主 Agent 随后可按任务并发性选择 1–4 个 DSH 原生、Codex 或 Claude Code 同级会话并分工。
- 一个参与者直接执行；多个参与者先独立执行，再在原会话中互评一轮，最后由主 Agent 汇总。任务支持文本、图片和文件。
- 讨论授权只在当前来源轮次内单次有效；重复调用必须保持相同分工并复用同一结果，普通委派权限不因此开放。
- 验证：`npm run check` 的 43 项测试全部通过；临时 DSH Web Profile 中，委派与讨论位于同一 Commands 分组，讨论输入条及原委派图片/回传流程通过。浏览器模型请求均由本地 fixture 响应。

## 已确认决定

- 六项边界全部纳入本次实现：附件/图片工具结果、插入当前轮/分支/回滚、保密问题、异常对账与恢复界面、委派自动唤醒与完整结果、DSH 原生委派入口。
- 回滚只撤销最后一轮对话上下文，保留工作区文件。
- 委派完成后自动唤醒来源会话读取结果并继续任务。
- 无法证明原生请求结果时，允许手动解除暂停，保留原生上下文，不重发原请求。
- 保留本任务开始前四个文件中的工具展示/思考摘要改动。
- 不修改 DSH 上游；复用公开服务与现有 UI 样式。项目没有 DESIGN.md。

## 验收

1. 图片和文件经 DSH 上传校验后进入两个 Harness；图片结果入附件存储后可在历史中查看；错误输入不能绕过存储校验。
2. 运行中追加消息进入当前原生轮；分支继承选定已完成边界；回滚与后续续聊使用一致的原生上下文，不撤销文件。
3. 保密问题通过密码控件答复；插件不把答复写进日志、绑定文件或本地存储；取消/过期关闭等待。
4. 可确认的原生结果能对账；未知结果不自动重发；用户能在界面检查与恢复。
5. 委派完成通知去重并唤醒来源；结果能分页读完整；来源隔离与原有幂等规则保持。
6. DSH 原生模型可调用同一委派能力，授权、状态、分页和自动唤醒行为一致。

## 实现结果

- 附件复用 DSH 上传票据、归属校验和附件存储；两种 Harness 支持图片输入，工具内嵌图片与本地图片结果导入持久附件。
- 运行中消息转交原生插入接口；分支使用原生历史边界；回滚通过原生分支切换后续上下文，保留文件与旧界面记录。
- 保密问题采用密码表单和内存等待队列，支持取消、过期及原生关闭；答复不进入插件持久状态。
- 暂停会话自动核对原生结束证据；会话操作菜单支持主动核对及手动解除暂停，均不重发原请求。
- 委派结果支持固定事件边界的分页读取；完成通知持久去重，自动唤醒来源会话，重启后可补发未通知的结果。
- DSH 原生模型注册 `harness_delegate` 与 `harness_delegate_read`，复用外部 Harness 的授权、来源隔离和幂等实现。

## 验证记录（2026-09-16）

- `npm run check`：类型检查、构建及 33 项测试通过（提交 e213d70 时）。覆盖附件校验和图片落盘、保密答复隔离及关闭、运行中插入去重、历史分支和回滚、未知结果不重发、委派分页及自动唤醒、原生 DSH 工具调用，以及 Claude/Codex 的 MCP elicitation、权限请求、斜杠命令、hooks、子代理活动和增量工具输出投影。
- `node experiments/codex-native-probe.mjs`：真实 Codex CLI 的多轮、历史读取、指定边界分支及跨进程续聊通过。
- `node experiments/codex-capabilities-probe.mjs`：真实 Codex CLI 加载项目 skill 与 MCP；MCP 工具审批和表单问答经 DSH 往返；`/skills`、`/mcp` 不触发模型请求；Codex 哈希授信后的用户 hook 实际执行、反馈注入模型上下文并投影活动。模型端仅使用本地 fixture。
- `node experiments/claude-native-probe.mjs`：真实 Claude Code CLI 的多轮、历史读取、指定边界分支、跨进程续聊及运行中插入通过。原始回复先结束时，仍等待插入消息对应的后续回复完成。
- `node experiments/claude-capabilities-probe.mjs`：真实 Claude Code CLI 的项目 MCP 工具与表单提问、项目 hook 上下文与阻断反馈、原生 `/help` 斜杠命令通过；模型端仅使用本地 fixture。
- 以上四个 `codex-*-probe` / `claude-*-probe` 脚本驱动 ACP 重构前的直连适配器，已随提交 9eeb592 删除，可用 `git show e213d70:experiments/<脚本名>` 查看。ACP 下的多轮、历史、分支、跨进程续聊和运行中插入由 `npm run probe:acp`（`experiments/acp-native-probe.mjs`）覆盖；真实 CLI 的 MCP 审批与表单、hooks 检查目前没有对应脚本。
- `node experiments/secret-ui-probe.mjs`：实际密码组件的浏览器输入、提交及提交后清除通过。
- `DSH_PLUGIN_TAR=.cache/dsh-harness-provider-0.1.2.tgz node experiments/dsh-web-probe.mjs`：临时 DSH Profile 安装、两种 Harness 原输入框续聊及重启恢复通过；回滚后下一请求不再包含被撤销轮；分支保留 Harness 绑定；未知结果核对保持暂停，手动解除没有增加模型请求。
- 同一 Web 检查加 `DSH_DELEGATION_PROBE=1`：真实 Claude Code 工具创建的 Codex review 出现在侧栏，能查看回复；完成通知实际进入来源 Claude Code 的下一次模型请求，自动唤醒通过。

以上真实 CLI 与浏览器检查使用本地模拟模型服务，没有调用真实云模型。未执行真实云模型、真实写文件审批、Windows/Linux 和独立 Desktop 发行包验证；未安装到用户日常 Profile。

## 图片发送修复

修复 `cannot get property "attachments" without inject (gateway/internal)`：插件入口漏声明 `attachments` 和 `fileUploads`，导致真实 Cordis 插件作用域拒绝访问。直接在根 Context 上验证附件转换无法发现这一问题。

回归检查改为通过声明依赖的插件作用域发送图片，并验证文件上传票据隔离。`npm run check` 的类型检查、构建和 28 项测试通过（提交 fe3e1cb 时）。`DSH_IMAGE_PROBE=1 DSH_PLUGIN_TAR=.cache/dsh-harness-provider-0.1.2.tgz node experiments/dsh-web-probe.mjs` 使用真实输入框上传 PNG，并检查实际原生模型请求包含图片；模型服务仍使用本地模拟端点。

## 保留的边界

- 普通文件提供已校验的本地附件路径，由原生工具按权限读取；不内置通用文档解析器。远程图片 URL 保留引用，不自动下载。
- 更新前缺少轮次映射的历史可以整体分支，不能按旧消息猜测截断位置。
- 回滚保留旧界面记录并新增说明；只改变后续原生上下文。无法确认的原生执行结果保持暂停，等待手动解除。
- 插件保密答复通道不落盘；原生 Harness 自己的日志行为由其控制。

## 嵌套委派修复

修复委派子会话收到委派说明和凭据后，在完成通知触发的续轮中再次创建 review 会话的问题。宿主现在拒绝委派子会话再次委派，并且不再向它注入委派说明或环境凭据；来源主会话仍可在用户提出新任务时继续创建独立委派。回归测试先复现“子会话可再次委派”，修复后 `npm run check` 的类型检查、构建及 28 项测试通过（修复完成时；随提交 e213d70 入库，该提交包含后续新增测试，共 33 项）。

## Claude Code 原生配置范围

Claude Code 主会话的 SDK `settingSources` 使用 `user`、`project`、`local`，与直接运行 CLI 的默认文件设置范围一致。项目 `CLAUDE.md`、项目与本地 settings，以及由这些设置启用的 skills、MCP、plugins 和 hooks 均由原生 Claude Code 加载。MCP 表单 elicitation 通过 DSH 问题卡交互，原生斜杠命令及 hooks 的 informational 消息投影为可见回复。短时模型与额度检查仍使用无工具查询，避免检查动作执行项目任务。

## Codex 原生能力补齐

Codex app-server 初始化现在声明标准及扩展 MCP 表单能力。MCP 工具调用审批会按原生元数据提供一次、本会话和永久授权；普通表单、多选表单、URL 流程和额外权限请求通过 DSH 交互返回。命令与 MCP 进度、hooks、子代理委派及新出现的原生活动都有安全投影，未知展示型 item 不再导致会话故障。原生 `skills/list`、`hooks/list`、`mcpServerStatus/list`、上下文压缩和 review API 接到对应斜杠命令；未识别命令保留给 Codex 处理。

## ACP 重构（2026-09-16）

### 决定

- 两个 Harness 改为通过 Agent Client Protocol v1 连接官方适配器：`@agentclientprotocol/codex-acp` 1.12.0 与 `@agentclientprotocol/claude-agent-acp` 0.78.0，SDK 锁定 `@agentclientprotocol/sdk` 1.4.0（DSH 自带的 `dsh-acp` 也用这个版本）。两个适配器脚本随插件打包，运行用户安装的 `codex` / `claude`。
- 统一契约 `HarnessAdapter/HarnessSession` 不变；`src/acp-adapter.ts` 是唯一实现，`src/acp-profiles.ts` 提供两个配置档。删除 `codex-adapter`、`codex-items`、`claude-adapter`、`claude-native`、`claude-history*`。
- 只保留两处原生补充：账户额度窗口（Codex `account/rateLimits/read`；Claude Agent SDK 账户快照，2026-10-05 起会话内改读 ACP 推送，见“Claude Code 会话内读取限额”）和 Claude 可执行文件发现。
- 客户端不向 Agent 声明文件系统与终端能力，工具继续由各 CLI 在自己的沙箱和权限策略下执行。声明表单/URL 征询、计划、压缩、布尔配置项，以及 `steering`、`sessionFailure`、`recommendedValue` 扩展。
- 轮次键改为“提示文本哈希.出现序号”，由 ACP 回放重建；分支边界使用该轮最后一条 Agent 消息 ID（AIR fork 扩展），分支在独立短进程执行（Codex 会持有分支线程的写者）。
- 新会话用首行提示 `/rename` 原生会话，避免两个适配器各自多发一次标题生成的模型请求。
- Codex 技能菜单显示去掉 `$` 的名称，发送时改写为 `$技能名`（Codex 只对这种拼写注入技能正文）；Claude 保留 `/技能名`。
- 旧标识映射：Codex 权限 `readOnly/workspaceWrite/dangerFullAccess` → `read-only/agent/agent-full-access`；Claude 推理 `auto/off` → `default`；Claude 旧模型引用 `claude-model-v1.*` 解码为 ACP 配置值。

### 现有行为 → ACP 对应

| 现有行为 | ACP / 扩展 / 原生补充 |
| --- | --- |
| 建会话、续聊、重启恢复 | `session/new`、`session/load`（回放历史）、原生会话 ID 即 ACP session ID |
| 流式文本、推理摘要 | `agent_message_chunk`、`agent_thought_chunk` |
| 命令/工具/文件改动活动 | `tool_call` / `tool_call_update`（`execute` 类映射为命令卡，diff 内容映射为文件改动卡） |
| 审批（命令、文件、权限、MCP 工具） | `session/request_permission` + 权限展示扩展 `_meta.permission` |
| MCP 表单、URL 流程、Codex requestUserInput（含保密）、Claude AskUserQuestion | `elicitation/create`（form/url），保密字段来自 `_meta.codex.isSecret`，自定义答案字段来自 `_askUserQuestionCustomAnswer` |
| 模型 / 推理强度 / 权限切换 | `session/set_config_option`、`session/set_mode`、`config_option_update`、`current_mode_update` |
| 上下文占用、累计 token | `usage_update`、`PromptResponse.usage` 累加 |
| 账户额度 | 原生补充（见上） |
| 插入当前轮 | `_session/steering` |
| 取消 | `session/cancel` → `stopReason: cancelled`；10 秒（`AcpLimits.cancelTimeoutMs`）内未结束则本地按取消结束并关闭进程，下一轮恢复原生会话（Codex 0.157 中断 `cua_repl` 调用后不再发 `turn/completed`） |
| 技能菜单、斜杠命令 | `available_commands_update`；本地命令由适配器执行 |
| 历史读取、恢复对账 | 回放重建的转录；有输出的轮次视为已执行 |
| 分支、回滚 | `session/fork` + AIR fork 消息边界 |
| 委派、保密问题、附件 | 宿主侧逻辑不变 |
| 新增：计划/待办、压缩卡、重连与会话失败说明、推荐默认值 | `plan`、`compaction_update`、`session_info_update._meta`、`recommendedValue` |

### 验证

- `npm run check`：类型检查、构建及 23 项测试通过（提交 9eeb592 时，ACP 重构删除了直连适配器的测试）；`tests/acp-adapter.test.mjs` 用官方 SDK 写的假 Agent 覆盖目录读取、轮次流、提示前缀与会话命名、插入、取消、审批、表单（保密与自定义答案）、URL 征询、工具/文件改动/计划/压缩投影、会话失败扩展、跨进程回放与分支、Agent 崩溃。
- `node experiments/acp-native-probe.mjs`：真实 Codex 0.154.0 与 Claude Code 2.1.273 经内置 ACP 适配器：目录与技能读取不发模型请求、两轮对话、历史快照、指定轮次分支、技能调用到达模型请求、跨进程恢复携带上下文、Claude 运行中插入；模型端为本地桩服务。
- `node experiments/delegation-native-probe.mjs`：两个真实 CLI 的 shell 工具继承会话凭据并调用委派 CLI 通过。
- `node experiments/dsh-web-probe.mjs`（默认模式）：临时 DSH Profile 安装、Codex 两轮、重启续聊、恢复入口、回滚后请求不含被撤销轮、分支保留绑定、Claude 两轮与重启续聊通过；`DSH_SKILLS_PROBE=1`、`DSH_IMAGE_PROBE=1`、`DSH_DELEGATION_PROBE=1` 三种模式也通过。
- 修复过程中发现并处理：Claude Code 的 Bash 工具调用先以空 `rawInput` 宣告、参数随后在更新中到达，适配器在拿到输入或终态前不建活动卡；命令卡的用途描述取 `rawInput.description`，输出取终态的 `rawOutput`。

## 历史验证记录（自 README 迁入，ACP 重构之前）

**2026-09-16（0.1.3，直连时期）**：新增按 Harness 读取的 `/` 技能菜单（切换清除缓存、失败不回退 DSH 技能）、`sessionSkillCatalog.list` 包装与卸载恢复、DSH 0.1.6 的 preset 失效通知、恢复入口改为独立的 **恢复会话** 面板，并在 `tests/` 中补充技能菜单与用量环两项测试（当时共 12 个测试文件、37 项测试；本仓库提交历史中没有对应版本，无法核对）。

**2026-09-16（直连时期）**：

- 新增附件、保密输入、原生插入/分支/上下文回滚、异常恢复、委派分页与自动唤醒、DSH 原生委派工具，并补齐 Codex 的 MCP 交互、原生目录型斜杠命令、hooks 与子代理活动投影。
- 会话委派改动：类型检查、构建及 15 项自动化测试通过；两个真实 CLI 均通过 shell 调用委派入口验证；临时 Web Profile 中，Claude Code 创建的 Codex review 实时出现在侧栏。
- 环境：DSH `0.1.6-alpha.1`（本地构建标识 `0.1.6-alpha.1-0d1f500`）；Codex CLI `0.144.6`；Claude Code CLI `2.1.272`。
- 两个真实 CLI 均通过多轮、原生身份保存和跨进程恢复验证；Web 安装后 Codex、Claude Code 均通过原输入框两轮对话及重启后续聊。
- 一次与原生 CLI 检查并行运行的 Web 复验中，Codex 模型目录查询进程退出；随后单独运行完整 Web 复验通过，该次退出原因未确认。

## 标题、委派说明与恢复开销修复（2026-09-16）

### 问题

- 宿主把委派说明作为独立文本块追加在用户输入后，而标题取所有文本块直接拼接后的首行，原生会话标题变成“用户原话[DSH 会话能力，由宿主提供]”。说明每轮都进入用户消息，Claude Code 的对话记录里每条都带着这段文字。
- 会话处于待恢复状态时，界面多处读取状态各触发一次原生核对，每次都启动 Agent 进程加载历史（Codex 另启动 app-server）。
- 模型目录探测不合并同时发起的请求，也不缓存失败结果；CLI 未安装或未登录时，每次读取都会启动探测进程。
- 新会话的 `/rename` 请求没有超时，原生端卡住时首轮无法开始。

### 决定

- 标题只取用户输入第一个文本块的首个非空行。
- 委派说明由宿主在打开会话时通过 `OpenSessionInput.instructions` 交给适配器：配置档定义了 `sessionMeta` 的（Claude Code）放进系统提示；没有的（Codex）追加在每轮提示末尾。说明以空行开头，Codex 进展反馈前缀以空行结尾。委派子会话仍不附加。依据：`codex-acp` 与 `claude-agent-acp` 逐段原样保存并回放用户文本块，加入空行不改变已有轮次键；`claude-agent-acp` 的 `newSession` 与 `loadSession` 都经 `getOrCreateSession` 读取 `_meta.systemPrompt`。
- 自动恢复核对按会话共用进行中的一次，结束后 30 秒内不重复，失败时保持暂停；用户手动核对或解除暂停不受限制。
- 模型目录按 Harness 与工作目录共用进行中的探测，成功结果缓存 60 秒、失败 10 秒，探测抛异常时删除缓存。
- `/rename` 请求 30 秒超时，超时后通过 ACP 取消信号结束请求，本轮继续。
- 新增 `AGENTS.md` 项目规则（`CLAUDE.md` 引用同一份），并同步 README。

### 验证

- `npm run check`：类型检查、构建及 30 项测试通过（未提交的工作区，基于 5a842ea）。新增或调整的测试覆盖：标题不含宿主追加的文本块；委派说明作为打开参数传给适配器、不混入用户输入；有系统提示通道时说明进入 `_meta.systemPrompt.append` 且不出现在提示中；无通道时说明追加在每轮提示末尾，关闭后在新进程恢复，轮次键与实时记录一致，恢复后的新一轮也一致；并发状态读取只触发一次自动核对，手动核对仍执行；探测失败时并发与随后的读取只启动一次探测。
- 通过临时改坏实现确认回归辨识力：把委派说明挪到记录轮次文本之后，Codex 冷恢复轮次键测试失败；源码还原后完整检查通过。
- Codex 委派会话只读审查未发现高或中严重度的功能缺陷，指出的测试缺口中“Codex 冷恢复轮次键”已补测试。

未执行：真实 Codex / Claude Code CLI 与 DSH Web 探针（`npm run probe:acp`、`npm run probe:web`），未确认 Claude Code 模型实际收到的系统提示内容；未安装到用户 Profile。

### 保留的问题

- `/rename` 超时、缓存 60 / 10 / 30 秒到期后重新执行、探测抛异常删除缓存均无自动化测试。
- 目录与核对缓存不主动清理过期条目；影响有限，未处理。
- 插件启动时同步读取登录 shell 环境（最多 3 秒），Codex 未做同样的环境补全；打开会话时最多等待 3 秒的命令列表；`updateQueue` 透传包装、`refreshUsage` 调用等死代码；构建不清理 `dist/` 旧产物。

## 编辑用户消息（2026-09-18）

- 决定：只支持 Codex / Claude Code 会话，在原会话中继续；在气泡内直接编辑，只能改文字，原附件随编辑后的消息一起发送。
- 当前会话是 Harness 时，插件以更高优先级接管 `conversation.chat.node` 的 `user` 渲染器，包装宿主原气泡并在操作行末尾加铅笔按钮；DSH 原生会话继续使用宿主渲染器。原生轮次边界已知（`binding.turns` 中存在该轮）、没有进行中的请求、也没有未确认结果时才显示铅笔。
- 发送后通过 `harness/edit` 把原生上下文分支到该轮之前（与回滚共用 `rewind`），追加“消息已编辑”说明，再按原顺序重新排队该轮开头的消息。宿主日志只能追加，插件聊天视图隐藏被编辑轮次及其后续轮次；工作区文件不还原。同一 `requestId` 重试不会重复执行。
- 验证：`npm run check` 通过 41 项测试；新测试在回退边界被改坏时失败。`DSH_PLUGIN_TAR=.cache/dsh-harness-provider-0.1.5.tgz node experiments/dsh-web-probe.mjs` 在真实浏览器中完成悬停、编辑、Enter 发送，并确认下一次 Codex 请求只包含编辑点之前的上下文和编辑后的文字，已回滚轮次不显示铅笔。模型端只使用本地 fixture。

## 额度探测修复（2026-09-19）

### 问题

- GLM Coding Plan（`llm-pi-ai` 的 `zai-coding-cn`）会话完全不显示额度，5 小时窗口也看不到。
- DeepSeek 余额有时显示成 `$0.00`，看起来像没取到余额。

### 决定

- 原因一：宿主只把用户写进设置的字段交给插件，而 `zai-coding-cn` 通常只配 `apiKeyEnv`；`nativeRoute` 要求 `baseURL` 与 `apiKeyEnv` 同时存在，缺失时返回 null，整块额度消失。改为按 provider 路由 id 兜底 provider 自带的端点与凭据变量（`zai-coding-cn`、`zai`、`deepseek`、`deepseek-official`），设置里的 `baseURL` 仍然优先；来源是 `@earendil-works/pi-ai` 的 provider 目录和 `@deepseek-ai/dsh-llm-deepseek` 的默认值，`DEEPSEEK_BASE_URL` 的优先级不变。
- 原因二：`balance_infos[]` 是账户的多个币种钱包，顺序不稳定——实测同一账户在 `[CNY, USD]` 与 `[USD, CNY]` 之间交替，取第一项会把 ¥17.11 显示成 USD 0.00。改为人民币优先，其次任何有余额的钱包，全为零才退回第一项。
- 合并设置与 provider 默认值的逻辑放在 `nativeQuotaRoute`，与 `fetchNativeQuota` 的兜底互补，使“只配 `apiKeyEnv`”这条链路可测。

### 验证

- 真实接口探测：`open.bigmodel.cn/api/monitor/usage/quota/limit` 对该 key 返回 `unit 3/number 5` 的 5 小时窗口与 `unit 6/number 1` 的周窗口；`api.deepseek.com/user/balance` 连续采样中出现两种钱包顺序。
- 新增测试在改动前的代码上失败：旧实现对 USD 在前的响应返回 `0.00`，对只配 `apiKeyEnv` 的 provider 返回 `null`。
- 用真实凭据跑通 `nativeQuotaRoute` + `fetchNativeQuota`：GLM 返回 `five_hour` 与 `seven_day` 两个窗口，DeepSeek 连续多次都给出 CNY 余额。
- `npm run check` 通过（48 项测试，含类型检查与构建）。

## 切换模型厂商即刷新额度（2026-09-19）

### 问题

- DSH 原生会话里把模型换到另一家厂商（例如 DeepSeek → GLM）后，额度 chip 最长 60 秒才换成新厂商的用量，期间显示的是上一家的账户。

### 决定

- 额度描述的是“当前路由到哪家厂商的账户”，所以刷新信号取宿主自己的 per-session 模型目录：`ctx.modelDirectories.directoryFor(sessionId).store`。`/model` 弹窗与输入栏模型座位写的是同一份投影，因此选择一变客户端就能读到。
- 座位用 `useSyncExternalStore` 订阅该 store，把 provider 放进 `usePolled` 的依赖：切换立即重取，60 秒间隔只负责 5 小时/周窗口自身推进。
- 宿主没有 `modelDirectories` 服务（较旧构建）、会话作用域缺失或目录尚未就绪时，`modelProvider` 返回 null 并退回纯轮询，不影响额度显示；handle 按会话缓存，保证 React 跨渲染只保留一个订阅。
- 服务端缓存按 `provider` 分键（`native\0${source}\0${baseURL}`），所以切回上一家直接命中缓存，不会重复探测。

### 验证

- 新增 `tests/quota-refresh.test.mjs`：用 esbuild 打包真实 `HarnessSelect`、在 Chromium 中渲染，并用一个镜像宿主 store 的假目录发布新 provider；断言发布后立刻产生一次新 provider 的额度请求。回退实现（把 provider 移出依赖）后该测试 5 秒超时失败，确认回归辨识力。
- `npm run check` 通过（49 项测试，含类型检查与构建）。

## 外部 Harness 额度改为 stale-while-revalidate（2026-09-19）

### 问题

- Codex / Claude Code 的额度探测要为每次读取冷启动一个一次性 CLI 进程（实测 Codex ~1.4s、Claude ~2.5s）；切换会话后最长要等这几秒才显示，且停留在外部 Harness 会话时「60 秒轮询 + 60 秒缓存」等于每分钟起一个进程。

### 决定

- 新增 `HarnessQuotaCache`（每个 harness 一份，`dsh.ts` 导出以便测试）：读取直接返回缓存；只有无缓存（首次）或已过最早窗口的 `resetsAt` 时才探测并等待结果，并发读取共用同一次探测；每轮回合结束都在后台探测（包括该 Harness 从未读取过额度时），期间读取返回旧值；其他时候（切换会话、客户端轮询、长时间闲置）不探测。探测失败时保留仍有效的旧值，否则记为无数据，直到下一回合结束再重试。
- 刷新时机放在回合结束而不是提交时刻：回合结束才是用量真正确定（含本轮消耗）的时刻，探测在后台与一切并行。DSH 原生会话的回合不触碰该缓存；原生 provider（DeepSeek/GLM）仍是廉价 HTTP 探测，维持原 60 秒缓存不变。
- 面板脚注按来源区分：外部 Harness 显示「对话一轮后同步」，原生 provider 保留「每 60 秒同步」。

### 验证

- `tests/quota.test.mjs` 新增两组时钟注入的单测：首次并发读取共用一次探测、重置前长时间闲置不探测、回合结束后台刷新且期间读取返回旧值、过重置时间读取探测一次且不重复、首次失败记为无数据直到下一回合、后台失败保留有效旧值且无重试风暴。新测试在旧的“闲置 10 分钟补探”实现上失败。
- `tests/dsh-service.test.mjs` 新增服务级测试：绑定 Codex 后首次读取内联探测、重复读取不探测；`turn/end` 事件后无需任何读取即触发后台探测并落地新值；切回 DSH 原生后的回合不再探测。
- `npm run check` 通过（52 项测试，含类型检查与构建）。

## 空闲 Harness 会话回收（2026-09-19）

### 问题

- 外部 Harness 进程持有原生对话，只要 DSH 会话不删除就常驻；长期挂着的 Codex / Claude Code 会话一直占着一个 CLI 进程及其内存。

### 决定

- `DshRunner` 增加空闲回收：默认 10 分钟无活动即关闭该会话进程并移出 `live` 表，下一回合按绑定的 `nativeRef` 以 `kind: 'resume'` 重新拉起（恢复通道本来就有），代价是回收后首条消息多 2~4 秒冷启动。
- 活动时间在创建会话、回合开始与回合结束（`finally`）时刷新；`turnId` 存在（回合进行中）、agent 正在运行、收件箱有待处理消息、或上次结果未确认（`binding.pending`，用户即将核对原生记录）都不回收。读绑定期间回合重新开始的竞态用 `live` 身份比较挡掉。
- 扫描周期取 `min(60s, 空闲窗口/4)`，既省电也让测试能用短窗口验证；回收器与其他生命周期一样挂在 `ctx.effect` 上随插件作用域销毁。
- 核实过「复用常驻进程做额度探测」不可行：`codex-acp` 只把账户限额留在自己的会话状态里（供 `/status` 文本用），不经 ACP 暴露给客户端；`claude-agent-acp` 完全没有限额字段；ACP 扩展方法只有 `_session/goal` 与 `_session/steering`。探测仍需自起进程，维持既有的 stale-while-revalidate 频率。

### 验证

- `tests/dsh-runner.test.mjs` 新增：120ms 空闲窗口下，会话在没有任何提示的情况下被关闭（`live` 表清空），下一回合以 `resume` 重新打开且原生身份不变；回合进行中即使远超空闲窗口也不回收。把扫描周期临时改成一小时该测试即失败，确认回归辨识力。
- `npm run check` 通过（53 项测试，含类型检查与构建）。

### 修订：1 分钟回收、查看保活、后台任务保活

- 空闲窗口改为 1 分钟，扫描周期随之为 15 秒。空闲计时取「上一回合结束」与「最后一次查看上报」中较晚者。
- 查看保活：前端 `HarnessSelect` 在外部 Harness 会话且页面可见时，挂载即上报、之后每 15 秒上报一次（`harness/viewing`），页面恢复可见时立即补报；页面隐藏或关闭即停止上报。心跳间隔远小于空闲窗口，因此不需要单独的「查看有效期」，离开后 45~75 秒回收。
- 后台任务保活：两个适配器都通过 AIR `asyncTasks` 能力发布后台任务生命周期（`claude-agent-acp` 0.78.0 `dist/async-tasks.js`，`codex-acp` 1.12.0 `CodexBackgroundTerminalTasks`），客户端声明该能力后才发送。ACP SDK 1.4.0 的 schema 不认识 `async_task_*`，与子代理生命周期一样在线路上改名放行。`AcpSession` 记录 running / paused 的任务，`hasBackgroundTasks()` 为真时不回收，并把空闲计时重置到当前，任务全部结束后再等一个空闲窗口。后台子代理无需额外处理：`claude-agent-acp` 在其结束前保持回合未结束（`isHeldOpen`），`turnId` 一直存在。
- 子代理卡片：回收前把 `subagents()` 的最后结果留在 `DshRunner.retainedSubagents`（内存），无存活进程时 `harness/subagents` 读它；会话恢复或 agent 销毁时清除。未写入 binding，因为 binding 约定不保存对话副本；DSH 重启后该快照丢失，卡片回到空列表。
- 不做切换会话时预先 resume：对话、上下文用量、模型设置均不依赖存活进程，仅第一条消息多一次冷启动。
- 验证：新增适配器测试（后台任务开始/进度/结束的跟踪、不进入对话内容）、runner 测试（查看期间保活、离开后回收并保留子代理、后台任务期间保活且结束后重新计时）、服务层断言（保留的子代理回退、`viewing` 转发）、浏览器测试（外部会话可见时上报、隐藏时不上报、恢复可见立即补报，DSH 原生会话不上报）。逐项把对应实现改坏，相应测试均失败。



## Harness 每轮用量口径修复（2026-09-19）

### 问题

- Codex / Claude Code 会话的「本轮用量」角标缺失或数字失真：未缓存输入恒为 0，总量漏掉缓存输入。真实绑定数据可见 `inputTokens: 88` 与 `cachedInputTokens: 3,467,527` 并存，契约（`contracts.ts`「`inputTokens` includes cached input」）被违反。

### 根因（依据随包适配器实现，非文档转述）

- `codex-acp` 1.12.0 `dist/index.js` `toTokenCount()`：`inputTokens: usage.inputTokens - usage.cachedInputTokens`，且 PromptResponse 的 usage 取自 `sessionState.lastTokenUsage`——只是该轮最后一次模型调用。
- `claude-agent-acp` 0.78.0 `dist/acp-agent.js`：按 Anthropic 原生 `input_tokens`（不含 cache_read/cache_write）逐条累加，按轮重置。
- 插件 `usageDelta()` 按契约再减一次缓存桶，`Math.max(0, …)` 把未缓存输入钳成 0。

### 决定

- 在 `#finishPrompt` 边界归一化：累加前把 `cachedReadTokens + cachedWriteTokens` 并入 `inputTokens`，`usageDelta` 无需改动；`totalTokens` 继续由归一化后的桶重算（`sessionTotal` 显示同步修正）。
- 已知残留：Codex 的每轮用量仍是「该轮最后一次模型调用」口径（多步回合被低估），精确总量需要适配器暴露线程累计 `totalTokenUsage`（`dist/index.js` `handleTokenUsageUpdated` 已持有但不外露），属后续上游补丁议题。Claude 的每轮用量只含主循环（Task 子代理与压缩只进 `_meta.quota.model_usage`）。
- 升级后第一轮的持久化基线是旧口径，未缓存输入可能仍被钳为 0，之后自愈。

### 验证

- 先改测试确认红灯：现实现得 `inputTokens: 1100 / totalTokens: 1210`，期望 `1107 / 1217`（夹具补上 `cachedWriteTokens` 以覆盖写桶）。
- `npm run check` 通过（60 项测试，含类型检查与构建）。

## Claude Code 会话内读取限额（2026-10-05）

### 问题

- Claude Code 每个回合结束都另起一个 `claude` 进程查账户额度（`ClaudeInspector.account()`），而限额其实已经随会话的 ACP 消息流送到插件，只是没有读取。

### 决定

- claude-agent-acp 把 SDK 的 `rate_limit_event` 原样放进 `usage_update._meta["_claude/rateLimit"]`（0.84.0 的 `dist/acp-agent.js`，`case "rate_limit_event"`；`attachUsageModel` 展开原有 `_meta`，该键保留）。配置档的 `accountUpdate` 读取它，适配器发出 `session.account.changed`，运行器转给服务层，写入按 Harness 共用的额度缓存。
- 用量在 `unifiedWindows` 里，SDK 的 `SDKRateLimitInfo` 类型声明没有这个字段。实测 Claude Code 2.1.289：`{ five_hour: { utilization: 0.07, resetsAt: 1791178800 }, seven_day: {…} }`，两个窗口一次给全，用量是 0–1 的小数，重置时间是秒；探测进程的 `usage()` 是 0–100 和 ISO 字符串。两条来源都经 `claudeAccountSnapshot` → `accountQuota`，窗口 id 一致，按 id 合并。没有 `unifiedWindows` 的事件不含可用的用量，忽略。
- 事件只在限额信息变化时推送：同一进程连续三个回合只有第一个回合收到。所以缓存收到过一次推送后，回合结束不再探测；切换登录（`reset()`）后恢复。
- 探测进程保留给两种情况：还没有任何探测结果时的首次读取（推送不含套餐名和分模型窗口，不能单独充当缓存），以及推送里出现探测结果没有的窗口（两边对账户的描述不一致，回合结束继续探测）。
- 已知上限（用户选定）：推送不含的内容——套餐名、分模型周限额（如 `Fable · 7-day`）——在收到推送后保持首次探测的值，直到切换登录或插件重启。需要它们跟随时，在 `HarnessQuotaCache.invalidate()` 里按间隔补一次探测。
- 适配器只在本回合已有助手消息的用量记录后才转发（`lastAssistantTotalUsage !== null`），实测事件在助手消息之后、回合结果之前到达。请求直接被限额拒绝、没有助手消息的回合不会转发。
- Codex 不变，仍在每回合结束后探测。

### 验证

- 新增测试在改动前的构建产物上失败：映射函数不存在、缓存没有 `supply`、适配器不发 `session.account.changed`、运行器没有 `accountChanged`。
- 真实链路：用构建产物的 `AcpAdapter` + `claudeProfile` 开一个真实会话跑一轮，冷启动探测 1 次，收到推送并合并，回合结束后探测次数仍为 1，套餐名与 `Fable · 7-day` 保留。

## Agent 运行卡片迁入（2026-10-19）

- 「Agent 运行」卡片原在 dsh-remote-control，只在远程手机抽屉显示；按用户决定迁入本插件，因为它的 Harness 图标与「未释放」统计都来自本插件的 `harnesses` 接口。电脑本机与手机都由本插件显示，dsh-remote-control 只保留手机抽屉的布局（隐藏「新会话」、点行收起抽屉），worktree 折叠另迁入 dsh-git-sidebar。
- `src/agent-board.ts`（纯逻辑）与 `src/agent-board-view.tsx`（卡片）由原实现搬来，只改类名（`hp-agents-*`）与标记（`data-hp-agents`、`data-hp-agents-pick`）；历史记录沿用原存储键 `dsh-remote-control.agent-history.v1`，迁移后不丢失。卡片在 `shell.overlay` 中注册，置顶、重命名等调用宿主 ui-workspace 与 Session Controller，与侧栏会话菜单一致。
- 宿主组件库（`@deepseek-ai/dsh-client-ui-primitives`）在渲染时经宿主模块加载器 `require`，构建设为 external：该包的产物导入 CSS 模块与 katex 字体，静态导入会让所有在 Node 或浏览器中打包 `client.tsx` 的测试打包失败。`react-dom`（`createPortal`）同样由宿主提供；类型检查补了宿主仓库的 `@types/react-dom` 路径映射，相关测试的打包配置加了 external 或 `react-dom` 别名。
- 验证：原 dsh-remote-control 的 6 项逻辑测试与 29 项渲染测试移植为 `tests/agent-board.test.mjs`（渲染用例在无界面 Chromium 中运行，组件库用替身），临时改坏折叠阈值与行标记后 13 项失败、还原后通过；`npm run check` 全部 215 项测试通过。隔离 Profile（桌面版附带的 DSH CLI）装上三个插件的新包，在 1280×800 与 390×844（加远程代理标记）下截图核对：卡片位于「新会话」之后、旧卡片不再出现，手机抽屉中卡片占据「新会话」位置。隔离环境无法创建会话，只核对了空卡片的版式；当前使用中的 Profile 未重载。

## Pi 用量上报与子智能体删除（2026-12-08）

### Pi 用量为 0
- 根因：`pi-acp` 0.0.35 的 `session/prompt` 只返回 `{ stopReason }`，`usage_update` 只带上下文占用（used/size）；适配器只从 `PromptResponse.usage` 累计 token，所以 Pi 会话和子智能体列表一直显示 0 tok。
- 修复（`scripts/build.mjs` 的 pi-acp 补丁）：在已有的 `message_end` 分支里累加助手消息自带的 `usage`（`input / output / cacheRead / cacheWrite`），在 `agent_settled` 时转为本回合用量，由 `prompt` 随 `stopReason` 返回。失败而未结算的回合，其用量计入下一次结算。DSH 外部模型经转接层时，用量来自 `message_start` / `message_delta`。
- 验证：`tests/pi-harness.test.mjs` 新增两轮累计用例（含缓存读写折算），6/6 通过。没有用真实 Pi 进程端到端核对。

### 子智能体删除与一键清理
- 用户决定：入口注入宿主的“N 个子智能体”弹层（不改宿主源码）；删除含义为“停止并释放”，会话记录保留、不归档。
- 服务端（`src/dsh.ts`）：`removeSubagents({ sessionId, all? })` 先写墓碑（`removed-subagents.json`），然后分两段：先对全部目标中断运行中的子级（宿主 `interrupt`，最多等 10 秒）、关闭外部进程、清除保留的子代理快照，全部停下后才删除独立 worktree 与绑定（下级可能还在上级的 worktree 里写入）；单个删除只接受 `origin: 'subagent'` 的会话，并连同其后代。`agent/pre-step` 拒绝已删除子智能体的任何一步，防止宿主冷恢复后以 DSH 原生身份继续运行。`subagentCleanup` 返回墓碑和直接子级，供前端修正计数；插件“子代理”页同样过滤已删除的子智能体。
- 前端（`src/subagent-cleanup.tsx`）：宿主行上没有会话 id，从 React fiber 读取（行节点的 key 是子会话 id，弹层组件的 props 带 `rootSessionId`）；“清理全部”走宿主扩展槽 `conversation.session.header.actions.subagent.footer`，确认框挂在 `shell.overlay` 并复用 Agent 卡片的 `ActionDialogView`；打开确认框前，在弹层外派发一次 `pointerdown` 关闭弹层（弹层位于顶层，会盖住对话框；不用 Escape，以免触发停止运行等全局快捷键）。没有可见条目且没有任务板内容时，按宿主自己的规则隐藏计数按钮。
- 已知限制：宿主目录仍保留这些条目，同名队友再次派出会因名称已占用被拒；计数按钮悬停提示仍显示宿主原数字；子会话面包屑切换器里的弹层也会出现删除按钮，未截图核对；依赖宿主 0.2.2-rc.5 的 DOM 与 fiber 结构，宿主改版后可能失效。
- 验证：`tests/agent-team.test.mjs` 新增删除场景：非子会话拒绝删除、进程与绑定释放、墓碑持久化、`send_message` 不再唤醒、运行中的 worktree 队友先被取消再删除 worktree、一键清理。分别去掉 pre-step 拦截和 `removeWorktree` 后，该测试都会失败。在桌面版自带 CLI 的隔离环境中，用真实会话副本在浅色 1440 与深色 760 宽度下截图核对：4→3→0，清理后计数按钮隐藏。全量 467 项，失败 62 项，与改动前的失败集合一致。

## 团队协作复核修复（2026-12-08）

用团队协作模式（Antigravity、Pi 队友加 Lead）复核了三个遗留问题，三个都确认存在，修复如下。

### 空闲队友切换报错
- 根因：宿主在队友空闲结算后卸载子会话，之后 `resolveAgent` 对它返回 `session/agent-busy`。`selectModel`、`selectThinking`、`selectPermission`、`selectConfig` 以及 `usage`、`subagents`、`viewing`、`watchQuota` 都用 `this.agent()`，所以在队友页面上报 `session "<id>" is owned by subagent routing`。
- 修复：这些入口改用 `loadedAgent()`（会话不存在仍报错；宿主 `resolveAgent` 路径上 `session/agent-busy` 只来自子会话归属拒绝 `apiSessionSubagentOwnershipError`，其余同码错误出自 prompt/continue，不经此路径）；未加载的队友按空闲处理（`hasPendingRequest(undefined)` 为 false），直接写绑定，下一轮按新绑定打开或恢复。`watchQuota` 每次判断运行状态时重新读取已加载的 agent。
- 宿主 `subagents.selectModelByUser` 原先没有拦截：在主视图以外打开外部队友时，宿主模型菜单会给子会话记一个 Harness 看不到的模型。现在与 `sessionController.selectModel` 一样，有绑定的会话会被拒绝，并提示“请使用 Harness 模型选择器”。DSH 原生队友仍走宿主路径。宿主网关每次调用时用 `Reflect.get` 从服务实例取方法，与 `sessionController.selectModel` 的包装同理生效。
- 遗留：关联项目（`linkProjects`、`directories`）仍用 `this.agent()`，空闲队友页面上会报同样的路由错误。
- 权限与 Harness 禁用切换（2026-12-08，用户实测后决定，取代上面“四项切换”中的权限一项和“原生队友权限保持现状”）：队友（`origin: 'subagent'`，含外部和 DSH 原生）的权限与 Harness 都不支持切换，页面正常展示但禁用选择，样式与正常会话运行中一致（文字 `label-tertiary`，箭头 `label-dimmed`，点击不弹出菜单）。
  - 服务端：`state` 对子会话返回 `locked: true, subagent: true`；`selectPermission` 和 `select` 拒绝子会话（“团队队友不能切换权限/Harness”）。
  - 外部队友：插件自己的权限芯片按 `state.subagent` 禁用，提示“团队队友不支持切换权限，请在设置的派发默认设置中配置”。
  - 原生队友：权限芯片由宿主渲染（宿主 `/permission` 经 `commands.execute` 对所有子会话一律拒绝，选项会弹回），插件就地包装 `conversation.input.permission` 槽位条目，在子会话页面套一层 `fieldset disabled`，保留宿主条目注入的 props，并覆盖禁用态配色与插件运行中样式一致。
  - 模型、推理强度、配置仍可切换。队友权限在“派发默认设置”中配置。

### 合并期间原生会话可以开始新一轮
- 根因：`closingWorktrees` 只在外部 Harness 的 `runTurn` 里检查；DSH 原生会话没有绑定，`agent/pre-step` 直接放行。worktree 队友派出的 DSH 原生队友就在检出目录中工作：合并的忙碌检查通过之后到删除完成之前，它可以开始新一轮写入正在合并的目录；删除之后，它也仍能在已不存在的目录里继续。
- 修复：`pre-step` 的无绑定分支按会话工作目录检查：位于正在合并或删除的 worktree 中则拒绝，位于插件 `worktrees/` 下但目录已不存在也拒绝，提示文案与外部队友一致。判断合并为 `DshRunner.closingWorktree(cwd)`。

### `harness_teammate` / `harness_models` 结果编码两次
- 根因：两个工具声明字符串输出，执行时返回 `JSON.stringify(...)`，会话 CLI 再编码一次，外部成员拿到 `"{\"name\":…}"`；宿主团队工具返回的是对象。
- 修复：改为返回对象，输出声明为开放对象，并以 JSON 文本呈现给模型（同宿主 `jsonOutput`）。DSH 原生 Lead 看到的文本不变。

### 验证
- 新增 `tests/team-idle-teammate.test.mjs`（真实宿主子智能体服务）：队友卸载后模型、推理强度、配置写进绑定，权限和 Harness 切换被拒且 `state` 返回锁定，`viewing`、`usage`、`subagents` 不报错，未知会话仍被拒绝；宿主模型菜单对外部队友被拒，对原生队友照常；工作目录在正在合并的 worktree 中时原生一轮被拒，删除后同样被拒。`tests/agent-team.test.mjs` 的 CLI 辅助函数不再兼容二次编码，改为断言结果是对象。
- 旧源码上两项测试都失败（二次编码、`session/agent-busy`）；分别在构建产物中去掉 `selectModelByUser` 拦截和 pre-step 检查，对应断言失败。
- 全量 469 项：除 `tests/quota-live.test.mjs` 一个直接调用 `watchQuota` 的夹具改名为 `loadedAgent` 外，失败集合与改动前一致（62 项）。类型检查错误与改动前相同。
- 置灰补充：`tests/quota-refresh.test.mjs` 新增队友权限芯片禁用用例；两个测试的假 `slots` 补了 `entries`、`subscribe`。全量失败集合仍与改动前一致，类型检查无新增错误。隔离宿主（用户会话副本、Web 端、1440 宽、深浅主题）中核对：外部队友页的“Full access”和“Antigravity”、原生子智能体页的“Full access”和“Native DSH”均置灰且带提示，模型选择器可用，Lead 页不受影响，无控制台报错。未核对窄屏（探针在窄屏下点不到收起的侧栏）和中文界面。
