# DSH Harness Provider

将 Codex、Claude Code、Antigravity、Pi、OpenCode、WorkBuddy 和 Devin 接入 DSH 的独立插件，无需修改 DSH 源码。

插件通过 [Agent Client Protocol](https://agentclientprotocol.com)（ACP）接入外部 CLI：随包提供官方适配器 `codex-acp`（驱动本机 Codex CLI）和 `claude-agent-acp`（驱动本机 Claude Code CLI，兼容 `reclaude`），并通过原生 `agy acp --stdio` 直连本机 Antigravity CLI，通过 `opencode acp` 直连本机 OpenCode，通过 WorkBuddy 内置 CLI 接入 WorkBuddy，通过 `devin acp` 直连本机 Devin CLI；Pi 没有原生 ACP，随包提供的社区适配器 `pi-acp` 驱动本机 `pi --mode rpc`。对话、工具活动、提问、历史、分支和恢复都保留在 DSH 原生会话中；认证、模型推理、工具、沙箱、hooks 和权限策略仍由对应 CLI 管理。

> 当前为开发预览版，仅在 macOS 上验证。

![Codex 原生聊天页](docs/codex-web.png)

## 功能特性

- 在 DSH 输入栏切换 DSH 原生、Codex、Claude Code、Antigravity、Pi、OpenCode、WorkBuddy 或 Devin。
- Claude Code 模型菜单同时列出 DSH 已配置服务商的模型（标记 `(DSH)`），复用 DSH 的接口、凭据和模型适配器，兼容 OpenAI 等接口；文件、终端和审批仍由 Claude Code 执行。
- Claude Code 支持通过 `claudeCommand` 或 `CLAUDE_COMMAND_PATH` 指向 `reclaude`，自动同步其当前绑定账号的隔离 `CLAUDE_CONFIG_DIR`。
- 使用 Harness 原生的模型、推理强度和权限配置（Antigravity 的模型与推理强度分开展示）。
- 流式显示回复、Claude Code / Antigravity 思考、命令、文件操作、网页访问、计划、提问和审批；Codex 的 reasoning summary 不展示。
- 支持图片输入、工具图片输出和本地文件附件。
- 显示上下文用量、账户额度（原生会话切换模型厂商后立即刷新；Codex 额度对话一轮后同步，旧值先行展示；Claude Code 的 5 小时与 7 天窗口由会话在用量变化时推送，分模型周限额与套餐名只在首次读取或切换登录后更新；Antigravity 通过 `agy -p /usage` 读取并默认优先展示 Gemini 5 小时窗口，展开查看其他模型及周限额；Pi 使用 ChatGPT 订阅模型时，首次读取通过 Pi 自身登录只读查询周窗口与 5 小时窗口，打开历史会话无需再发消息；对话后继续同步，不额外调用模型）、输出速度、token 和缓存命中。Claude Code 的模型窗口由原生适配器读取，首次使用时可能短暂显示估计值。
- 支持停止、运行中追加消息、排队消息在当前轮次完成后依次启动、分支、回滚和异常恢复；分支在发送第一条消息前可切换到其他 Harness（Antigravity 不支持接收继承的宿主上下文）。
- Codex / Claude Code 的用户消息旁提供独立的「恢复文件与对话」入口：预览文件差异并确认后，恢复到该轮开始前的文件和原生上下文，保留后续不冲突的修改；有冲突时不执行恢复。原有编辑和仅回滚对话的行为不变。
- 外部 Harness 会话沿用 DSH 的自动标题插件：默认只在首条提示时生成；开启“随对话更新的标题”后随新用户消息更新，手动修改的标题保持锁定。标题使用插件显式配置的 DSH 模型，未指定时使用 DSH 默认模型，需要对应凭据和额度；失败不影响对话。
- 外部 Harness 会话可关联 DSH 已添加的其他项目，Harness 在同一会话中直接访问这些项目的目录。
- Agent 按要求创建并进入 Worktree 时，同步当前会话的工作目录、成员弹窗和 Git 面板；保留原项目归属和其他会话的目录。
- 开启宿主的“启用智能体团队协作”后，DSH 原生或外部 Harness 的 Lead 可派出外部 Harness 可写队友，与 DSH 原生子智能体共用任务板与消息；外部队友也可以设为只读（只调研、评审，结果自动回传，不使用任务板和消息），或在独立 worktree 中修改（每轮结束后在 Lead 会话里询问是否合并）。
- 左侧边栏「新会话」下方显示「Agent 运行」卡片：四格分别统计待确认（等待审批、计划待审或等待回答）、运行中、已完成（数字仅统计未读完成会话，列表包含已读与未读）、未释放（外部 Harness 会话已空闲但原生进程仍在，每 30 秒刷新）的会话，默认列出运行中会话，点统计格原位切换列表；「已完成」把已读和未读会话统一按最近一次任务结束事件的时间倒序排列；查看、改名和其他会话更新不改变顺序，记录从宿主日志恢复。未读会话标题旁显示「未读」，查看后标记清除。行首是会话的 Harness 图标（运行中呼吸闪动，旧版委派会话带角标），点行打开会话，行尾「…」提供置顶、重命名、分叉、归档（仍在运行时先确认停止）和复制 Session ID。列表区域最多展示 5 行高度，更多条目通过原生滚动浏览；卡片较窄（如默认 280px 侧栏）时统计格排成两行两列。远程手机抽屉中由 dsh-remote-control 把它放到「新会话」的位置，同样采用五行滚动。
- 外部 Harness 会话不在屏幕上且空闲 1 分钟后自动关闭其原生进程（仍有后台任务时保留），下一轮对话按原生会话恢复（首条消息多几秒冷启动）。
- Codex / Claude Code 的后台命令显示在 DSH 原生「后台任务」面板：查看运行状态、命令、输出、退出码（原生提供时）与耗时，停止单个任务或清空已结束任务。需要宿主提供 `jobs` 服务；清空仅隐藏列表记录，沿用宿主行为。输出以 CLI 上报为准，Codex 可能省略转入后台前已被工具收取的早期日志。
- Claude Code 的后台任务结束后，它自行继续执行的内容显示在一个自动开启的跟进轮次里（以“后台任务已结束，Harness 继续执行。”开头），期间会话保持运行中、进程不被回收；此时发送的消息在跟进轮次结束后作为下一轮发出。跟进轮次不对应单独的原生轮次：回滚会连同它所跟随的那一轮一起撤销，分支请从它前后的普通轮次创建。

## 前置条件

- Node.js 22 或更高版本。
- 使用 DSH 0.1.7-rc.2 的 Web Profile，或 DSH 0.2.0-rc.1 / 0.2.0-rc.2 / 0.2.1-rc.2 / 0.2.1-rc.3 / 0.2.1-rc.5 / 0.2.2-rc.1 / 0.2.2-rc.2 / 0.2.2-rc.3 / 0.2.2-rc.5 / 0.3.0-rc.1 / 0.3.0-rc.2 / 0.3.0-rc.3 / 0.3.0-rc.4 / 0.3.0-rc.5 桌面版。本插件按这些版本的消息来源、工具结果、预设注册表和实时配置接口构建。各版本的验证范围见 [实现状态](docs/implementation-status.md)。
- 已安装并完成登录或环境配置的 [Codex CLI](https://developers.openai.com/codex/cli/)、[Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code/overview)（或托管 Claude Code 的 `reclaude`），或 [Devin CLI](https://docs.devin.ai/cli/acp/jetbrains)，或支持原生 `acp` 子命令的 Antigravity CLI（`agy`），或 [Pi](https://github.com/earendil-works/pi)（可直接使用 DSH 外部模型，或另行配置 Pi 自己的服务商）（`npm i -g @earendil-works/pi-coding-agent`，`pi` v0.81.0 及以上）。

## 安装

将发布包加入 DSH Profile，然后启动 DSH：

```sh
dsh plugin --profile web add /absolute/path/dsh-harness-provider-0.2.20.tgz
dsh --profile web
```

桌面版可在插件管理器中安装同一个 `dsh-harness-provider-0.2.20.tgz`，然后重新启动 DSH。

外部 Harness 不需要 DeepSeek API Key。首次引导时可以选择“稍后配置”；插件会在当前会话使用外部 Harness 时跳过 DeepSeek 凭据引导。

## 快速开始

1. 新建一个空会话。
2. 在输入栏选择 **Codex**、**Claude Code**、**Antigravity**、**Pi**、**OpenCode**、**WorkBuddy** 或 **Devin**。
3. 按需选择模型、推理强度和权限模式。
4. 发送第一条消息。

普通会话在首条消息后仍可切换 Harness。请先等当前请求和后台任务结束，处理未确认的请求。委派、受控、只读和团队子会话有独立限制。新会话按设置 **新会话默认 Harness** 选择 Harness（默认沿用上次选择的 Harness），并按设置中该 Harness 的模型、推理强度和权限启动；会话内的选择只影响当前会话，不带到下一个会话。

选择“仅当前轮次”时，新会话只显示所选轮次的问答和工具活动，模型也只继承这一轮的对话。原会话和已创建的分支保持不变。

选择“全部上下文”时，从消息新建的分支默认沿用原会话的 Harness；在分支里发送第一条消息之前，可以在输入栏切换 Harness：

- 保持原 Harness：沿用原生会话分支，上下文完整。
- 切到 DSH 原生：直接使用分支继承的会话记录。
- 切到另一个 Codex / Claude Code：原生会话无法跨 Harness 复制，分支前的对话（用户消息、回复和工具名称，不含工具参数及输出）作为引用数据交给新会话，不进入用户消息；已回滚或编辑撤销的内容不会携带。超过“分支携带记录上限”时只保留最近部分。会话做过交接预览时，交接前的部分沿用编辑后的交接内容，交接之后的对话照常携带。原会话中的工具细节和原生内部状态不会带过去，切走后再切回原 Harness 也改用这种方式。
- Antigravity 无法接收继承的宿主上下文，不支持从已有消息分支切换进入；如需使用请新建会话。

运行中的主要行为：

- 使用 DSH 输入框继续对话，使用原停止按钮取消当前轮次。
- 运行中发送的消息会插入当前原生轮次；如果 Agent 未确认插入，本轮会取消并暂停，等待恢复。
- 图片由 DSH 校验后发送给 Harness；普通文件以本地路径提供，由 CLI 按其权限读取。
- 外部 Harness 的 `/` 菜单显示 Agent 公布的技能和本地命令。Codex 技能会在发送时由 `/name` 转为 `$name`。

### 权限模式

| Harness | 可选模式 | 默认值 |
| --- | --- | --- |
| Codex | 逐项审批、自动审批、完全权限 | 自动审批（`agent`） |
| Claude Code | 默认、接受编辑、计划、自动；符合条件时提供完全权限 | 自动（`auto`） |
| Antigravity | 默认、接受编辑、计划模式、自动（账号可用时）、跳过审批（`--dangerously-skip-permissions`） | 自动（`auto`）；当前 agy 不提供时用其当前默认模式（通常是 `default`） |
| Devin | Code、Smart、Ask、Plan、Bypass Permissions | Code（`accept-edits`） |
| WorkBuddy | 请求批准、接受编辑、计划模式、自动、拒绝需审批的操作、跳过常规审批、完全访问权限 | 请求批准（`default`） |
| Pi | 完全权限、只读免问、逐条确认（由插件随会话加载的 Pi 扩展实现审批） | 完全权限（`default`） |

新会话首次绑定和切换 Harness 时，权限不从来源映射，而是使用设置 **内置 Harness** / **自定义 Harness** 中该 Harness 的权限；未设置或该模式已不提供时使用初始默认：Codex 自动（`agent`）、Claude Code 自动（`auto`）、Antigravity 自动（`auto`；agy 不提供自动模式时使用它返回的当前默认模式，通常是 `default`）、Pi 完全权限（`default`）、OpenCode 逐条确认（`ask`）、WorkBuddy 请求批准（`default`），自定义 Harness 随底座。切到 DSH 原生时，按 DSH 原生一行设置的模型、推理强度和权限预设生效（未设置时保持宿主默认，不修改宿主自身设置）；新的 DSH 原生会话只在首次打开时应用一次。未发消息前切回刚才的外部 Harness 时，仍无损恢复它原来的模型、权限和会话；切回 DSH 原生时则重新应用 DSH 原生一行的设置（有设置时会覆盖该会话此前在原生下的选择）。Antigravity 默认自动模式；agy 不提供自动模式时，新会话改用其当前默认模式，旧绑定中的 `auto` 会回退到 `default` 后继续。它提供的原生模式（默认、接受编辑、计划，以及账号可用的自动模式）间可实时切换，切入或切出“跳过审批”会重启 `agy` 进程并以新参数恢复会话。Pi 默认完全权限；切换到只读免问或逐条确认会重启 Pi 进程，下一轮对话以新模式继续。Pi 在只读会话之外没有只读模式。Claude Code 的当前模型不支持自动模式时会退回接受编辑。运行期间不能切换模型、推理强度或权限模式。

### 会话工作目录

要在 Worktree 中工作，请先手工创建 Worktree，再在该目录新开会话。宿主说明不向 Agent 提供目录切换入口，Agent 不会把现有会话切换到 Worktree；单条命令传入 `workdir` 或执行 `cd` 也不会更新会话目录。会话专属的 `delegate-cli.mjs directory '{"path":"绝对路径"}'` 入口仍保留，供 Git 侧栏等调用方切换目录；此能力需要宿主提供 `workingDirectory` 服务，Git 侧栏同步需要对应插件支持 Harness 目录切换。

切换成功后，成员弹窗和 Git 面板立即跟随当前目录；原项目归属、其他会话和原工作区的新会话默认目录保持不变。本轮后续命令显式使用返回目录，文件操作使用绝对路径；下一轮从新目录恢复同一原生会话，保留历史、模型及权限配置。现有 DSH 终端保持其进程目录。有原生后台任务时拒绝切换，不关闭任务来强行恢复；无效目录、能力缺失和保存失败明确报错并保留或恢复原目录；原目录也无法恢复时单独说明，不能声称切换已回滚。

### 关联项目

Codex / Claude Code 会话点输入栏的 **+**（或输入 `/link`），在“添加”分组的“文件”下面有 **关联项目**。点开后在输入框上方列出 DSH 已添加的其他项目，已关联的带勾并排在最前，每项下方是它所在的位置（主目录写作 `~`）；项目多时列表可滚动，滚轮或手指滑到尽头再继续时列表会顺势让位并回弹。点一项即切换它的关联，面板保持打开，可连续勾选，点面板外或按 Esc 关闭。面板没有输入框，不会唤起输入法；手机上点 **+** 时宿主会聚焦输入框并带起键盘，打开面板时会把它收回，除非输入框是你自己点进去的。关联后，Harness 在本会话中除工作目录外还能直接访问这些项目的目录，并在系统说明中得知各项目的名称与路径；不需要手写路径。

- 读写范围跟随会话的权限模式：Codex 在自动审批（工作区可写沙箱）下可写入关联目录，逐项审批下不扩大写入范围；Claude Code 把关联目录视为附加工作目录，编辑仍按当前模式审批。没有“仅只读关联”的选项。
- 关联项目会被 Harness 当作受信任的工作目录（Codex 会加载其中的项目配置），只关联可信项目。
- 关联按会话保存，随时可改，下一轮生效：已打开的原生进程会关闭并在下一轮按原生会话恢复（多几秒冷启动）。运行中或仍有后台任务时不能修改。
- 分支沿用来源会话的关联；首条消息前切换 Harness 时保留。团队队友不继承；只读会话与 DSH 原生会话不支持（包括浏览目录）。
- 项目从 DSH 移除后，相应关联自动失效。
- 不在 DSH 项目列表里的目录也能关联：面板末尾的 **选择其他目录…** 从主目录开始逐级浏览电脑上的文件夹（不显示隐藏文件夹，每级最多列 500 个），在目标文件夹里点 **关联此目录**。全程点选，不需要输入路径，手机上同样可用。这样选的目录只对当前会话生效，不会出现在 DSH 的项目列表里；取消勾选即移除，目录被删除后自动失效。

### 活动映射

| Harness 活动 | DSH 显示 |
| --- | --- |
| 回复、Claude Code / Antigravity 思考 | 回复流、思考行；Codex reasoning summary 不展示 |
| 命令 | Bash 行 |
| 读取、搜索、编辑文件 | Read、Grep、Glob、Edit 或 Write 行 |
| 网页访问 | Web 行 |
| 计划 | 待办行 |
| 提问 | DSH 问题卡 |
| 审批 | DSH 审批卡 |
| 上下文压缩、失败说明 | 通知或说明消息 |

未识别的工具显示为通用工具行，工具输出超过 64,000 字符时会截断。密码类问题使用插件自己的保密表单，答案仅在内存中转交 Harness，不写入日志、状态文件或浏览器存储。

在 Codex / Claude Code 会话中，可明确要求 Agent“把当前 DSH 会话标题改为……”或“根据上下文为当前 DSH 会话重新命名”。成功后只更新当前 DSH 会话标题，Codex / Claude Code 的原生会话标题保持独立。

### Claude Code 使用 DSH 外部模型

先在 DSH 的模型设置中配置服务商和模型，再选择 Claude Code Harness，打开输入栏的模型菜单，选择带 `(DSH)` 标记的条目。无需为 Claude Code 再配置 API Key；模型请求通过仅监听 `127.0.0.1`、带随机凭据的插件转接层交给 DSH 的 LLM 适配器，服务商凭据由 DSH 管理。仍需安装本机 Claude Code。

支持正文流式输出、Claude 工具调用及结果、内嵌图片、错误与取消。模型选择会保存；空闲时切换到 DSH 模型或切回原生模型，会关闭当前原生连接，下一次发送时恢复原生会话和历史。有后台任务时先等待任务结束。模型目录随原生进程重建刷新；已移除的 DSH 模型会明确报错，不自动改用其他服务商。

对话栏显示外部模型名与当前推理强度，窄屏优先保留强度标签；服务商与 `(DSH)` 来源提示保留在模型菜单中。推理强度菜单按当前模型在 DSH 中声明的能力显示真实档位，未手动选择时沿用 DSH 默认值；没有推理档位的模型隐藏标签和入口。选择会保存并在恢复时继续生效，存在后台任务时暂不允许切换。

外部模型下隐藏未接入的“快速模式”和“Ultracode”，接口也拒绝操作这两项，创建和恢复时跳过历史保存的值。Agent 预设入口保留；预设使用 `model: inherit` 时沿用所选外部模型，固定指定其他模型或依赖专有工具的预设仍需确认兼容性。切回原生模型后使用原有配置选项。

外部推理通过 DSH 模型适配器执行，不将内部推理伪造成 Claude 签名思考写回历史。Claude 专有的服务端工具、强制工具选择和无法转换的内容会明确报错；此模式不显示 Claude 订阅额度。原生模型保持原有行为。

输入栏仅展示当前所选外部模型对应账户的额度：ZAI / 智谱 Coding Plan 默认显示 5 小时剩余额度，点击展开 5 小时、本周及模型限额、重置时间等明细；原生 Harness 使用相同展示方式。没有 5 小时窗口时展示接口实际提供的窗口。DeepSeek API 和 DeepSeek Account 显示钱包余额，入口及充值、赠送明细统一四舍五入保留两位小数，原始金额保持不变。切换模型立即刷新，旧账户的在途响应不会覆盖新账户；每 60 秒同步一次。模型列表不增加逐项额度。DeepSeek Account 当前公开接口只提供钱包余额，没有订阅窗口；其他未提供可查询接口的服务商不显示数值，不以零代替未知额度。

### Antigravity

默认直接调用本机 `agy` CLI 内置的原生 ACP 服务（`agy acp --stdio`），复用已有的 `agy` 登录；可通过 `AGY_BIN` 指定 `agy` 路径，或设置 `ANTIGRAVITY_ACP_PATH` 覆盖为自定义 ACP 可执行文件。

- 支持在权限菜单选择 **默认**（编辑和命令前询问）、**接受编辑**、**自动**（默认；当前 agy 不提供时回退为它返回的当前默认模式）、**计划模式** 和 **跳过审批**（以 `--dangerously-skip-permissions` 启动 agy：文件修改、命令和 MCP 工具调用都会自动批准，不再询问；下次启动 agy 进程时生效）。普通模式直接通过 `agy acp --stdio` 运行并按需弹窗审批，原生模式间实时切换；仅跳过审批传入 `--dangerously-skip-permissions`（切入/切出时自动重启并恢复会话）；只读会话以计划模式加沙箱（`--sandbox` + `mode=plan`）运行；受控会话（如 Superagent 执行器）以跳过审批运行；带继承上下文的分支不提供此选项。
- 模型与推理强度在菜单中分开展示；流式思考、工具调用过程、用量统计和历史回放均由原生 ACP 服务端提供，DSH 进展反馈与宿主说明通过 `_meta.antigravity.systemPrompt.append` 传入。
- 账户额度通过 `agy -p /usage` 读取，默认优先展示 Gemini 5 小时窗口，展开可查看周限额与其他模型分组额度。

### Devin

安装 [Devin CLI](https://docs.devin.ai/cli/reference/commands)，在终端执行 `devin auth login` 后从输入栏选择 **Devin**。插件从 PATH 查找 `devin`，也可用 `DEVIN_BIN` 指向可执行文件。未安装时选择列表自动隐藏该入口。已用 3000.18.2 验证本地 ACP 握手和会话恢复。

- 通过 `devin acp --process-model in-process` 在本地项目工作。模型、推理强度和速度取自 CLI 返回的可用配置。支持团队派发，旁聊锁定 Ask。Bypass 会跳过常规工具审批，请谨慎使用。
- 每个进程使用独立临时配置目录，链接已有配置，将个人规则和 DSH 说明一起放在临时 `devin/AGENTS.local.md`，退出时清理。请在正常终端中登录和修改长期配置。禁用标准 AGENTS 规则导入会影响宿主说明加载。
- 仅接入本地 CLI 的原生模型，暂不提供 Devin Cloud、DSH 外部模型和账户余额。已使用 `devin` 作为自定义 Harness 标识的用户请注意，该标识现由内置项保留。

### WorkBuddy

macOS 默认识别 `/Applications/WorkBuddy AI.app`。其他安装位置可用 `WORKBUDDY_BIN` 指向该应用内置的 `app.asar.unpacked/cli/bin/codebuddy`。这个文件名和 `CODEBUDDY_*` 是 WorkBuddy 内置 CLI 的接口。独立安装的 CodeBuddy 不支持作为入口。已用 WorkBuddy AI 5.12.5 内置 CLI 2.181.0 验证。

- 首次使用原生模型时，先打开 WorkBuddy AI 并登录，再在 DSH 输入栏的模型菜单点击 **登录 WorkBuddy**，在浏览器中完成独立授权。桌面登录不能代替这一步。授权后插件会启动新进程确认登录可恢复。授权过期时可在同一菜单重新授权。未授权时仍可手动选择 DSH 外部模型。
- 原生 CLI 和它启动的工具使用配置目录下的 `dsh-cli-home` 作为独立的 `HOME`，由 CLI 自行保存授权。依赖 `~` 的工具配置可能与桌面环境不同。插件从 `WORKBUDDY_CONFIG_DIR` 或 `~/.workbuddy-ai` 读取桌面产品快照，优先使用 `product-snapshots`，其次使用经过校验的 `cache`。无有效快照时只提供已配置的 DSH 外部模型，否则提示打开桌面应用。旧版 `~/.workbuddy` 历史文件不会自动迁移。
- 模型名称、倍率、限时活动和套餐标记使用桌面配置，套餐权限由 WorkBuddy 校验。选中项跟随当前 DSH 会话，未指定时使用 ACP 返回的默认模型。旧版已选模型不在当前目录时需要重新选择。
- 插件通过 `--serve --acp --acp-transport stdio` 启动，附带的 HTTP 服务只绑定 `127.0.0.1` 随机端口并启用密码认证。系统说明由 `--append-system-prompt` 传入。
- 可选原生模型和 DSH 外部模型。外部模型通过本机 Chat Completions 网关调用，推理强度、用量和上下文窗口使用 DSH 模型信息。选择外部模型时显示对应服务商的额度。
- 使用原生模型时，输入栏显示 WorkBuddy 账号的剩余积分，建议独立授权时使用同一账号，点击查看总积分、已用积分及账号返回的套餐或重置时间。每轮结束后刷新，页面每 60 秒同步。优先读取 `dsh-cli-home` 中独立登录的访问令牌直接查询积分接口，无需保持桌面端运行；未独立登录、令牌过期或查询失败时，回退到桌面端 IPC（需保持 WorkBuddy AI 桌面端运行并登录，插件通过本机 `python3` 调用应用内置的 `workbuddy_ipc` 客户端）。无法查询时隐藏入口，余额为零时显示 0 积分。
- 默认使用原生 `default` 审批。只读讨论使用 `plan`，工具限于 Read、Glob、Grep，禁用额外 MCP 工具。托管会话使用 `fullAccess`。
- 运行真实 CLI 回归用例时设置 `WORKBUDDY_TEST_BIN` 为上述入口路径。测试使用临时目录和模拟模型。

### OpenCode

安装 [OpenCode](https://opencode.ai/) 即可在输入栏选择，已验证 v2.2.7 的原生 `opencode acp`，无需额外桥接器。可用 `OPENCODE_BIN` 指定可执行文件；未安装时不出现在选择器。使用 OpenCode 本身的登录、模型目录和推理档位，也可直接选择 DSH 外部模型和 DSH 声明的推理档位（无需为该模型另行配置 OpenCode 凭据）。

- 支持会话恢复、末尾分支、模型及推理强度选择，可作为团队队友。OpenCode ACP 不支持按历史轮次截断分支和原生撤回。和 Pi 一样，不对受控会话开放。
- 要在 DSH 显示 ChatGPT 订阅额度，在终端运行 `opencode auth login openai --method chatgpt-browser --standalone` 并完成授权，再选 OpenCode 的 `openai/` 原生模型。插件只读查询 OpenCode 当前启用的 Codex OAuth（也支持 `chatgpt-headless`），不发送模型请求、不复用其他 Harness 的账号。「Sign in with ChatGPT」的令牌共享登录不走此接口，余量请在 [ChatGPT 用量设置](https://chatgpt.com/settings/usage) 查看；API Key 不算订阅，DSH 转接模型仍沿用其服务商额度。若切换登录后仍显示旧快照，可热重载插件清空缓存。
- DSH 系统说明通过当前进程的临时配置目录传入，不进入用户消息。临时目录不改写 OpenCode 的用户配置或项目文件，退出后清理，模型请求通过已复用的本机 Anthropic Messages 网关转发。
- 默认逐条确认，可选择只读免问、只读或 OpenCode 原生权限。限制权限或使用 DSH 外部模型时不加载项目级配置，避免项目规则放宽权限或覆盖网关路由；原生权限加原生模型继续加载项目配置。只读会话禁止命令、写入、子代理和 MCP 工具，不提供审批提权入口。这是工具权限，不是操作系统沙箱。

### Pi

Pi 没有原生 ACP，插件随包提供社区适配器 [`pi-acp`](https://github.com/svkozak/pi-acp)（0.0.36），由它启动本机 `pi --mode rpc`；用户只需安装 `pi`；模型可以用 DSH 已配置的外部模型（默认开启，无需登录 Pi），也可以按 Pi 自身方式配置服务商（`/login`、API Key 环境变量或 `~/.pi/agent/models.json`），两者同时列在模型菜单中。可通过启动环境变量 `PI_ACP_PI_COMMAND` 指定 `pi` 路径。

- Pi 本体没有权限系统，插件通过随会话加载的 Pi 扩展（`--extension pi-permission-gate.mjs`）在工具调用前提供审批：**完全权限**不经审批（默认，已有的 DSH 完全访问权限会自动继承）；**只读免问**放行 `read`、`grep`、`find`、`ls`，其余工具逐条确认；**逐条确认**对每次工具调用弹窗，由用户在 DSH 中允许或拒绝。审批策略在 Pi 启动时固定，运行中切换模式会关闭并重启 Pi 进程。`pi-acp` 不把 MCP 服务器交给 Pi，受控会话（如 Superagent 执行器）依赖 MCP 工具，因此 Pi 不出现在受控会话可选列表中，直接绑定会被拒绝。
- 只读会话以 `--tools read,grep,find,ls` 启动 Pi：工具白名单同时作用于内置与扩展工具，参与者无法执行命令或写文件。这是工具白名单而非沙箱，Pi 扩展本身仍会加载。
- 模型与推理强度来自 Pi 的模型目录和 thinking 档位，分开展示；DSH 进展反馈与宿主说明通过 `--append-system-prompt` 传入，不进入用户消息。
- Pi 回复时可以插话。如果消息到达时 Pi 已经结束当前轮次，DSH 会把它排到下一轮，避免重复发送。
- 会话历史保存在 Pi 自己的会话文件中（`~/.pi/agent/sessions`），`pi-acp` 在 `~/.pi/pi-acp/session-map.json` 记录对应关系，关掉后可恢复；恢复时从历史中补回每次工具调用的命令与参数。插件读取模型目录时创建的探测会话会在结束后删除，不留在对应关系中。
- 选择带 `(DSH)` 标记的模型时，插件以随包扩展 `pi-dsh-provider` 启动 Pi，把该模型注册为服务商 `dsh`，请求经仅监听 `127.0.0.1`、带随机凭据的转接层（Anthropic Messages 协议）交给 DSH 的 LLM 适配器；推理强度按 DSH 声明的档位由转接层施加。不写入 Pi 的设置与凭据文件，Pi 自身的默认模型保持不变；转接凭据只留在 Pi 进程内，模型执行的命令读不到。Pi 尚未登录且未选模型时，首个会话使用菜单中默认的第一个 DSH 模型。空闲时在 DSH 模型之间或与 Pi 自己的模型之间切换，会关闭当前进程，下次发送时恢复同一会话和历史。
- `pi-acp` 的回合结果不带 token 用量，插件在构建时为它补上：把本回合每条助手消息自带的用量相加，随回合结果交给 DSH，所以会话和子智能体列表里的 token 数能正常累计。
- 使用 Pi 自己的模型时，思考过程会显示在会话中；DSH 外部模型的推理由转接层执行，不回传给 Pi，不显示思考内容。使用 DSH 外部模型时显示该服务商的额度；Pi 自己的服务商没有统一的账户额度接口，不显示额度。

## 会话工具与团队审阅

| 入口 | 使用方法和范围 |
| --- | --- |
| Agent 运行 → 详情 | 在当前状态中按项目、标题、Harness 或待审队友搜索，展开子任务看层级和最近工具。计数仍按主会话计算。等待时长从看板首次观察到当前请求开始计时。 |
| 队友独立目录完成一轮 | 主会话显示相对派发起点的差异、统计和可用的冲突预判。自定义回答会交给原队友继续修改。安装配套 Git 侧栏后可点行号合并反馈。合并前核对队友目录在审阅后未再改动，否则保留目录并在下一轮结束时重新询问；主目录在审阅后的改动照常参与三方合并，有冲突时不应用任何改动。差异预览失败时仍会询问。自定义回答未能送达时，主会话会提示并附上原文。 |
| 消息分支 → 只读旁聊 | 选择 Codex 或 Claude Code，共用原目录。无法确认只读权限时停止。选中结论后打开「会话工具」，点击「带回主会话」放入草稿。 |
| 会话工具 → 引用选段 | 先选中可见文字再打开，可继续追加选区。能识别时附上轮次与工具名。终端、编辑器等独立控件没有暴露选区时可粘贴片段并填写来源和行号。 |
| 会话工具 → 交接预览 | 选择完整记录、最后一轮或任务摘要模板，在文本框编辑。工具参数和输出默认省略，可手动加入日志。确认后按预览文字新建目标 Harness 的上下文。会话已更新时须重新预览。 |
| 会话工具 → 文件范围重叠 | 根据任务板声明的写入路径提示，可引用到草稿或点名通知负责人。不会拦截写入，未申报的路径无法预判。 |
| 会话工具 → 本次恢复后继续 | 明确限额错误、耗尽窗口和未来重置时间同时存在时才提供。每次需主动开启，按预计时间发一条继续请求。取消后可再次开启。重启、手动开新轮、切换 Harness 或检测到账户变化会取消计划。 |
| 会话工具 → 多模型只读评审 | 输入同一个问题，分别发给 Codex 与 Claude Code 的只读分支。刷新结果后，可另开一次 Codex 只读讨论汇总共识和分歧。每次调用都消耗额度。评审关联只保留到宿主重启。 |
| 会话工具 → 轮次报告与用量 | 本机保留本会话最近 200 条记录，可按 Harness 与模型筛选，用「引用交付报告」把选中轮次的结果放进草稿。显示轮次、推理强度、用量、检查退出结果及可获得的文件快照差异。仅统计能识别的独立测试命令。文件变化可能包含同时在目录中工作的其他人。 |
| 会话工具 → 点选页面元素 | 打开侧栏网页后点选元素。按宿主支持情况提供地址、标签、选择器、样式和局部截图。受限页面仅提供能取得的地址，可粘贴文字或截图。按 Esc 取消。 |

### 本机工作流

普通外部 Harness 会话可在「会话工具 → 工作流」保存多步提示，每行一步，以 `?` 开头的步骤等待明确批准。默认手动执行。点击「复用步骤」可编辑副本，副本恢复为手动触发。每条可独立选择宿主当地时间每天执行、会话完成或检测到测试失败时触发。没有公网回调。

同一会话的步骤串行执行，使用该会话的当前权限并消耗相应额度。工作流自身的轮次不再触发事件流程。暂停会阻止后续步骤，当前轮次仍可完成。发送失败、测试失败或执行中重启后先核对结果，再手动重试。模板保存在插件本机数据目录，避免写入密钥。

## 智能体团队协作

在模型菜单中打开宿主的 **启用智能体团队协作** 后，当前会话成为团队的 Lead，直接用自然语言说明分工即可。Lead 可以是 DSH 原生会话，也可以是 Codex、Claude Code、Antigravity、Pi、OpenCode、WorkBuddy、Devin 或自定义 Harness 会话：

- Lead 可派出 DSH 原生或外部 Harness 队友，队友与 DSH 原生子智能体共用任务板与消息；队友完成后结果作为消息送回 Lead，Lead 不轮询。
- DSH 原生与外部 Harness 地位相同，都可以当 Lead，也可以被派成队友。队友可修改代码，与团队共用工作目录；Lead 应按互不重叠的文件范围分工。独立 worktree 队友仅支持外部 Harness。队友不区分只读角色（`readOnly` 参数已取消，只需调研或评审时由 Lead 在分工中写明）。队友权限按设置 **派发默认设置** 中该 Harness 的“权限”启动（可比 Lead 更宽），未设置时使用该 Harness 自身的设置（见上文），不跟随 Lead；DSH 原生两处都未设置时由宿主决定。
- Lead 可按每项分工的复杂度为队友指定模型与推理强度（先查询可用值，DSH 原生的模型写作 `provider/model`）；省略时使用设置中该 Harness 的 **派发默认设置**，未设置的项使用该 Harness 自身的模型和推理强度设置，再未设置时为 Harness 默认（DSH 原生为宿主默认模型）。在 **派发默认设置** 中关闭某个 Harness 后，Lead 不能再派出它的队友。
- **队友的权限申请**：宿主不允许子会话弹窗，外部队友申请权限时，在团队主会话（Lead）中询问并注明是哪个队友，多个申请与 worktree 合并询问依次弹出；Lead 不在运行时能拒绝的自动拒绝。
- **只读队友**（旧版本派出、已保存的只读队友仍按原规则运行；新版本不再派出）：只调研或评审，不能使用任务板、消息或继续派出队友，结果自动送回 Lead。只读锁定：Codex 使用真正的只读沙箱；Claude Code 只开放读取、文件搜索和内置网页搜索/抓取工具；Antigravity 使用 `--sandbox` 沙箱与 `plan` 模式（拒绝授权时 agy 会中止整轮）；Pi 只开放 `read`、`grep`、`find`、`ls` 工具；OpenCode 只开放读取和文件搜索。权限申请在 Lead 会话中询问，只能逐次允许或拒绝，不能整段放行；不能切换权限、修改配置或创建会话分支；限制在恢复后继续生效。原始网络与外部 MCP/应用操作不可用；无法安全拒绝或检测到权限变化时停止该会话并报告原因。
- **独立 worktree 队友**（仅外部 Harness，不能与只读同时开启）：以 Lead 工作目录当前内容（含未提交修改和未被忽略的新文件，不含 `node_modules`、`.env` 等被忽略文件）为起点，在插件数据目录下创建分离的 git worktree，队友在其中工作；工作目录不是 git 仓库时拒绝创建。队友每轮结束且有未合并改动时，在 Lead 会话中询问：**合并并删除 worktree**（三方合并，作为未提交修改应用到主目录，不创建提交、不改动暂存区；有冲突时不应用任何改动并保留 worktree）、**放弃改动并删除 worktree** 或 **暂不处理**（下一轮结束时再问）。合并或删除进行中以及删除后，该队友都不接受新的对话。worktree 队友不能切换工作目录，也不能再派出独立 worktree 队友；它派出的普通队友在同一检出目录中工作。被 git 忽略的新文件（如构建产物）不会合并，询问时会列出，删除 worktree 时一并删除。

- **删除子智能体 / 一键清理**：在会话顶部 **N 个子智能体** 弹层中，悬停某一行会出现删除按钮，底部有 **清理全部子智能体**，两者都需要确认。删除即停止并释放：正在运行的先中断，关闭外部 Harness 进程，移除插件绑定和独立 worktree（其中未合并的改动会被丢弃），下级子智能体一并删除；之后它不能再继续，有消息唤醒它时该轮会被拒绝。会话记录保留在磁盘上。宿主的子智能体目录只能追加，插件把已删除的子智能体记在数据目录的 `removed-subagents.json` 中，在弹层里隐藏这些行并修正计数。

早期版本的 `/delegate` 委派与 `/discuss` 讨论已由团队协作取代并移除。已有的委派、讨论会话仍可打开查看并保持原有的只读或 Harness 锁定；带独立 worktree 的委派会话每轮结束后仍会询问是否合并。

## 会话恢复与数据

插件在提交每轮消息前记录“未确认”状态。进程退出或协议错误导致结果不明确时，会话会暂停；重新打开后，插件会回放原生历史并尝试确认结果：

- Codex 通过 `codex app-server` 读取原生轮次状态。
- Claude Code 根据 ACP 回放中的消息和工具状态推断结果。

执行停止后仍无法确认结果时，界面会显示 **处理未确认请求**，可选择重新核对原生记录，或解除暂停且不重发。执行期间不显示此入口；它用于处理未确认结果，不能强制结束正在执行的任务。插件不会自动重发结果不明确的请求。

状态目录仅保存会话侧车文件和 `defaults.json`，不保存密钥或对话全文。侧车文件名使用会话 ID 的 SHA-256，权限为 `0600`。

Claude 原生连接丢失或报告会话已结束时，插件会关闭失效连接并暂停结果未确认的请求，不自动重发。通过 **处理未确认请求** 核对原生记录或手动解除暂停后，下一条消息使用新进程恢复原生会话；原有历史保留。临时重试警告和普通模型错误不关闭连接。

## 配置

插件无需额外配置即可使用。默认值可在 DSH 的 **设置 → Harness**（位于“Agent 预设”下方）中修改，修改立即保存到当前 Profile 的 `cordis.patch.yml`，每项都可恢复默认；当前连接不能写入配置时页面只读。

| 分组 | 配置项 | 默认值 | 生效时机 |
| --- | --- | --- | --- |
| 会话 | `defaultHarness` 新会话默认 Harness | `last`（沿用上次选择） | 新会话首次打开；可固定为 `dsh`、`codex`、`claude-code` 或 `antigravity`，已有会话和单次手动选择保持不变 |
| 会话 | `builtinHarnesses` 内置 Harness | 全部显示、默认名称 | 保存后立即生效；按 `dsh`/`codex`/`claude-code`/`antigravity`/`pi`/`opencode`/`workbuddy` 分别设置 `label`（显示名称，留空用默认名称，所有显示名称处生效）和 `hidden`（为 `true` 时不出现在切换、默认 Harness 和派发默认设置的选择列表中，已在使用它的会话照常可用）。同一行还可选择该 Harness 的模型、推理强度和权限，保存在 `harnessConfigs`（见下行）。默认 Harness 或上次选择被隐藏时，新会话使用第一个可见项；全部隐藏时保留 DSH 原生。也可在 YAML 中写，如 `builtinHarnesses: { antigravity: { hidden: true }, claude-code: { label: Claude } }` |
| 会话 | `customHarnessOverrides` 自定义 Harness | 沿用 YAML | 仅在配置了 `customHarnesses` 时显示，保存后立即生效，不需要重载或重启。按自定义项的 `id` 设置 `label`（显示名称，留空沿用 YAML）和 `hidden`（隐藏规则同内置 Harness）；改回 YAML 的值不会留下覆盖。新增、删除自定义项，以及 `command`/`args`/`env`/`configDir`/`dshModels`/`oneApiQuota` 只能在 YAML 的 `customHarnesses` 中修改 |
| 会话 | `harnessConfigs` Harness 启动配置 | 全部未设置 | 按 Harness id（含 `dsh` 和自定义 id）存 `model`、`thinking`、`permission`，在内置 / 自定义 Harness 行内选择。新会话、切换到该 Harness，以及派发默认设置中未设置的项使用它；未设置或已不提供的项用 Harness 默认（权限用上文的初始默认，DSH 原生用宿主默认）。下次新建、切换或派发生效 |
| 会话 | `idleCloseSeconds` 空闲回收（秒） | 60 | 下一次空闲扫描 |
| 会话 | `progressFeedback` / `progressFeedbackText` 是否向外部 Harness（Codex、Claude Code、Antigravity、Pi、OpenCode）注入中文进展反馈说明，及其文本 | 开 / 内置说明 | 原生进程下次启动 |
| 团队协作 | `dispatchModels` / `dispatchPermissions` 派发默认设置：DSH 原生和每个外部 Harness 各一行，带模型、推理强度、权限选择和开关（DSH 原生的权限即宿主的权限预设，模型来自宿主已配置的模型）。权限（`dispatchPermissions`，按 Harness id 存模式 id）决定队友的启动权限，可比 Lead 更宽，菜单中危险模式带盾牌标记；所选模式已不被该 Harness 提供时派出会报错而不是静默改用其他模式；只能选择两种以上模式的 Harness 才显示该项。开关关闭（`disabled: true`）时 Lead 不能派出该 Harness 的队友，团队说明也不再列出它；开启时，队友未指定模型就按这里的选择启动。未设置的项显示为“跟随 Harness 设置”，使用 `harnessConfigs` 中该 Harness 的配置（只设了推理强度时，模型取 Harness 配置；设了模型时，不沿用 Harness 配置的推理强度） | 全部开启、跟随 Harness 设置 | 下次派发；团队说明在成员下次启动时更新 |
| 高级 | `requestTimeoutSeconds` / `sessionLoadTimeoutSeconds` ACP 请求、会话加载与分支超时（秒） | 60 / 120 | 下一次请求 |
| 高级 | `toolOutputChars` 工具输出（字符） | 64,000 | 下一次使用 |
| 高级 | `branchContextChars` 分支切换到其他 Harness 时携带的对话记录上限（字符，最多 120,000） | 60,000 | 原生进程下次启动 |
| 高级 | `catalogCacheSeconds` / `quotaCacheSeconds` / `pluginCacheSeconds` / `recoveryCheckSeconds` 模型目录、原生额度（最少 10）、插件目录缓存与恢复核对间隔（秒） | 60 / 60 / 30 / 30 | 下一次缓存填充 |
| 高级 | `antigravityQuotaSeconds` Agy 额度刷新间隔（秒，最少 1） | 30 | 下一次定时安排 |
| 高级 | `acpStderr` 将 ACP Agent 的 stderr 输出到 DSH，仅用于排查启动问题；输出可能包含提示词或凭据（环境变量 `DSH_HARNESS_ACP_STDERR=1` 同样有效） | 关 | 原生进程下次启动 |

只读会话的权限锁定和协议上限不开放配置。以下配置项不在设置页展示，只能在 `cordis.patch.yml` 中修改：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `codexCommand` | `codex` | Codex 可执行文件，也用于额度、插件和轮次记录查询；原生进程下次启动时生效 |
| `codexConfigDir` | 继承环境或 CLI 默认值 | 指定 Codex 用户目录（注入为 `CODEX_HOME`，支持 `~/` 展开），优先于环境变量；配置文件为该目录下的 `config.toml`，登录信息、会话记录及插件也随目录切换；原生进程下次启动时生效，额度、插件和轮次记录查询使用同一目录 |
| `claudeCommand` | 自动查找 | Claude Code 可执行文件；未设置时使用环境变量 `CLAUDE_COMMAND_PATH`，再从 PATH、常见安装目录和版本管理器目录中查找；原生进程下次启动时生效。指向 `reclaude` 时自动同步其当前绑定账号的 `CLAUDE_CONFIG_DIR` |
| `claudeConfigDir` | 自动推导 | 显式指定 Claude Code 配置目录（注入为 `CLAUDE_CONFIG_DIR`，支持 `~/` 展开）；优先级高于环境变量与 `reclaude` 自动探测，并可供同环境插件（如 `dsh-agent-packages`）共用；原生进程下次启动时生效 |
| `customHarnesses` | `[]` | 在保留内置 Harness 的同时并列注册多个自定义 Harness（基于 `codex` 或 `claude-code` 底座，如 `reclaude`、`ducc`、`ducx`）。每项支持字段：`id`（稳定标识，匹配 `^[a-z0-9][a-z0-9_-]{0,63}$` 且不可为 `dsh`/`last`/`harness`/`codex`/`claude-code`/`antigravity`/`pi`/`opencode`/`workbuddy`/`devin`，写入会话绑定文件，创建后请勿更改）、`label`（可选显示名称，默认用 `id`）、`kind`（底座：`codex` 或 `claude-code`）、`command`（可执行文件名或路径，不继承全局 `codexCommand`/`claudeCommand`）、`configDir`（可选配置目录，支持 `~/` 展开，映射为 `CODEX_HOME` 或 `CLAUDE_CONFIG_DIR`）、`args`（可选前置启动参数数组）、`env`（可选环境变量键值对）、`dshModels`（可选布尔值，支持 `codex` 与 `claude-code` 底座，默认 `false`；设为 `true` 时接入 `(DSH)` 外部模型；内置 `codex` 与 `claude-code` 默认开启）、`oneApiQuota`（可选布尔值，支持 `codex` 与 `claude-code` 底座，默认 `false`；设为 `true` 时账户额度改为 OneAPI 网关的人民币余额，适用于 ducx 与 ducc，见下方说明）、`reclaudeApiKey`（可选字符串，仅 `claude-code` 底座的 reclaude 使用：填入 reclaude 网页后台“设置 → API Key”生成的只读 Key 后，额度弹层在官方窗口之后增加“席位本周”一行，以美元显示拼车席位周额度的剩余、已用与上限，组织取自 `reclaude status --json` 的当前绑定，每轮对话后刷新，查询失败时保留上次数值；该 Key 只由插件读取，不传给 CLI 子进程，远程设置页也不返回）。侧边栏图标与选中高亮沿用同底座内置 Harness 的颜色，不可自定义。除 `label` 与隐藏可在设置页的“自定义 Harness”中覆盖（见 `customHarnessOverrides`）外，其余字段仅在 YAML 中配置，修改后需重新加载插件或重启 DSH 生效；Codex 会话开始后不支持在原生模型与 DSH 外部模型之间切换；若日后从配置中移除某自定义项，已有历史会话仍可只读打开查看记录，继续发送或切换模型时会提示该项未配置而不会回落到内置底座 |
| `root` | `$DSH_HOME/harness-plugin` | 插件状态目录；未设置 `DSH_HOME` 时为 `~/.dsh/harness-plugin`；修改后插件重新加载 |

Antigravity 在当前页面可见且回合运行时，默认每 30 秒执行 `agy -p /usage` 重新查询额度；可在高级设置调整 `antigravityQuotaSeconds`。隐藏或关闭页面后停止定时查询，空闲时不查询；每个回合结束仍立即后台刷新。并发请求共用同一 Harness 的查询，查询失败保留旧窗口。Codex 原生 `account/rateLimits/updated` 事件经随插件构建的 ACP 桥接更新缓存，首次读取仍可探测；原生推送不覆盖自定义 OneAPI 账户余额。额度缓存成功更新后通过插件订阅流通知当前页面重读，不必等待 60 秒界面轮询。CLI 与服务端自身的统计延迟仍取决于上游。

Claude 的 `rate_limit_event` 由插件构建期补丁独立透传，不再等待当前回合的 token 用量，也不改写上下文占用。首次额度查询前或查询期间收到的部分窗口推送会暂存并合并，保留查询中的套餐名和分模型窗口，避免旧查询覆盖新推送；首次查询失败时保留暂存数据，等待后续成功查询再合并。切换账户或收到完整快照会清空暂存，避免串用旧数据。

Antigravity 可执行文件通过启动环境变量配置：`AGY_BIN`（默认 `agy`）指定 Antigravity CLI 路径，或设置 `ANTIGRAVITY_ACP_PATH` 覆盖为自定义 ACP 可执行文件。Pi 可执行文件通过 `PI_ACP_PI_COMMAND`（默认 `pi`）指定。OpenCode 可执行文件通过 `OPENCODE_BIN`（默认 `opencode`）指定。

```yaml
- id: harness-plugin
  config:
    root: /absolute/path/harness-state
    codexCommand: /absolute/path/codex
    codexConfigDir: /absolute/path/codex-home
    claudeCommand: reclaude
    claudeConfigDir: ~/.rec/claude/accounts/<account_id>/config
    customHarnesses:
      - id: ducx
        label: 百度 Codex
        kind: codex
        command: ducx
        configDir: ~/.ducx
      - id: ducc
        label: 百度 Claude
        kind: claude-code
        command: ducc
        configDir: ~/.ducc
        dshModels: true
```

```yaml
      - id: ducc
        label: 百度 Claude
        kind: claude-code
        command: ducc
        configDir: ~/.baidu-cc
        dshModels: true
        oneApiQuota: true
```

`oneApiQuota: true` 时，输入栏的额度入口显示该账户在 OneAPI 网关上的人民币余额，展开可查看余额明细（网关只提供一个剩余金额，全部计入“充值余额”）；展开底部显示来源。读取方式：`GET {ANTHROPIC_BASE_URL}/openapi/v3/user/quota?username=…`，请求头 `Authorization: Bearer <令牌>`。ducc 不在磁盘保存这里所需的用户名和令牌，只在启动 Claude Code 时注入进程环境（`BAIDU_CC_USERNAME`、`DUCC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`），因此插件从**正在运行的会话进程**的环境读取凭据（ducc 读其 Claude Code 引擎进程的 `BAIDU_CC_USERNAME`、`DUCC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`；ducx 读其 Codex 引擎进程的 `DUCX_USERNAME`、`ONEAPI_AUTH_TOKEN`，网关地址取该进程 Codex 主目录下 `config.toml` 中 `[model_providers.oneapi]` 的 `base_url`）；没有任何该 Harness 的会话在运行时读不到凭据，额度入口不显示数值（上次读到的余额在下次回合结束刷新后隐藏），不会显示 0。接口返回无限额（`is_unlimited`）时同样不显示。余额在回合结束后刷新，读取沿用外部 Harness 的额度缓存。

`command` 为 `aione`（AgentOne，`claude-code` 底座）时，真实额度只随对话推送；不发消息的单独查询固定返回 0% 且没有重置时间。插件因此把最近一次推送的额度按 AgentOne 当前组织保存在状态目录的 `pushed-quotas.json`（只有百分比、重置时间和组织标识，不含凭据），重启后先显示该值，已过重置时间的窗口归零，下一次推送再更新。该组织还没有推送记录时不显示额度入口，完成一轮对话后出现。

ID 为 `ducc`（Claude Code 底座）和 `ducx`（Codex 底座）的自定义 Harness，模型及派发默认模型的选择列表同步 Comate 对应设置页，并显示目录提供的计费倍率；此目录同步独立于 `oneApiQuota` 开关。Ducc 合并账号可用目录与内部 Stack，Ducx 从全量目录按 `support_codex` 和当前工作目录的外部模型权限过滤。目录查询携带仓库和嵌套仓库信息，按账号、目录及 Harness 缓存，使用 `catalogCacheSeconds`。新增模型使用原始 ID 交给相应适配器，终端的精简模型菜单不会限制 Harness 列表；已开启的 DSH 外部模型继续额外提供。

上述同步需要本机已安装 Comate，并存在可确定的 Ducc／Ducx 登录账号。插件运行时读取本机 Comate 安装包的目录认证信息，不内置或保存密钥；安装包格式不兼容、未登录或目录请求失败时提示原因，已有会话继续使用原模型。

其它启用 `oneApiQuota` 的自定义 Harness 仍复用上述网关凭据，以 `POST /openapi/v2/available_models`（JSON 请求体 `{}`）读取每个模型的 `capability.ratio`，按原始模型 ID 匹配；`price_type` 分类不参与倍数推算。查询按网关账号共享缓存，使用 `catalogCacheSeconds`。没有凭据、接口失败或模型未提供有效倍数时省略标记；DSH 外部模型不使用这份倍率。

从图形界面启动 DSH 时，插件会读取登录 shell 的环境；PATH 保留 DSH 自身的条目，并追加 shell 中的其他目录（如 nvm、pnpm），因此 `codexCommand` 可以指向 nvm 安装的 `#!/usr/bin/env node` 脚本。

## 工作原理

```text
DSH Host
└── HarnessService
    ├── DshRunner              运行、取消、插入消息和持久化状态
    ├── DshOutput              将 Harness 事件转换为 DSH 消息
    ├── DelegationBridge       会话指令入口：改名、工作目录、模型查询与团队工具
    └── AcpAdapter
        ├── codex-acp          → 本机 Codex CLI
        ├── claude-agent-acp   → 本机 Claude Code CLI（兼容 reclaude）
        ├── agy acp --stdio    → 本机 Antigravity CLI（原生 ACP）
        ├── devin acp         → 本机 Devin CLI（原生 ACP）
        └── pi-acp             → 本机 pi --mode rpc
```

外部 Harness 共用同一个 ACP 适配层，差异集中在 `src/acp-profiles.ts`。插件不向 Agent 声明文件系统或终端能力；工具由各 CLI 在自己的权限策略下执行。普通会话不额外传入 MCP 服务器。

选择 DSH 外部模型的会话通过 `src/claude-dsh-models.ts` 将协议转为宿主的 `llm.stream()`（Claude Code 走 Anthropic Messages 协议，Codex 走 OpenAI Responses 协议，Pi 经随包扩展 `pi-dsh-provider` 走 Anthropic Messages 协议），复用各服务商适配器与上下文窗口配置；工具执行仍留在对应 CLI（Codex 会话开始后不支持在原生模型与 DSH 模型间跨服务商切换）。

### 供插件管理的工单会话

`ctx.harness.manageSession(sessionId, { owner, harness, context, selection? })` 绑定已有的 DSH 会话，不创建新会话，也不修改用户记忆的 Harness、模型或推理强度。`harness: 'dsh'` 固定主会话使用原生执行；外部工单使用 `codex` 或 `claude-code`（不支持 `antigravity`），并以完全权限执行。该接口仅供可信插件调用，没有开放远程或模型工具入口。

`managedSessionOptionsVersion >= 1` 表示支持 `selection: { model?: string, thinking?: string, fast?: boolean }`。省略字段保留 Harness 默认行为（模型和推理沿用最近可用选择）；显式值按能力目录校验，快速模式适配 `fast` / `fast-mode` 的布尔值或 `on/off` 表示，不支持时拒绝绑定。只在首次绑定时应用，恢复已有受控会话不会覆盖原选择。插件可用 `models({ sessionId, harness })` 查询目录，并用 `validateManagedSessionSelection(sessionId, harness, selection)` 在保存设置前只读校验；调用方应先检查能力版本，避免旧版本忽略参数。DSH 原生会话不接受 `selection`。

外部工单的 `context()` 返回 `{ instructions, environment?, mcpServers }`。系统说明通过原生系统／开发者通道传入，HTTP MCP 配置通过 ACP 创建及恢复请求传入，不混入用户正文。说明或连接配置变化时，下一轮关闭空闲进程并恢复原生会话；仍有后台任务时明确暂停，避免更新上下文时杀死任务。

绑定持久化 `managedBy` 管理方标识和模型、推理、快速模式选择；说明、环境和 MCP 凭据只在内存中。重启后，管理方须重新调用 `manageSession`，否则会话拒绝运行。结束派工时调用 `releaseManagedSession(sessionId, owner)` 撤销接入并关闭原生进程，持久化绑定保留以供后续恢复。

Harness 的工具仍可并行执行，DSH 中的工具记录按启动顺序逐项登记和结算；后一项等待前一项结算后才显示，保证每项调用都有完整的日志关联，并保留冷恢复和轮次用量统计。原生模型的额度查询按提供商注册的配置行与字段路径读取当前配置，支持自定义配置行名。

## 开发

开发需要一个已构建的 `deepseek-harness` 参考仓库，默认位于 `../../deepseek-harness`。也可以通过 `DSH_REFERENCE_ROOT` 指定路径。

```sh
npm install
npm run dev:link
npm run check
```

`npm run dev:link` 会链接参考仓库中的 `@deepseek-ai/*` 包，每次运行 `npm install` 后都需要重新执行。`npm run check` 依次执行类型检查、构建和全部测试。

本次会话目录同步改动通过 `npm run check`（223 项测试，含类型检查和构建）。新增回归先在修改前失败，覆盖鉴权目录入口、会话隔离、无效目标和能力缺失、后台任务拒绝、保存与恢复失败、当前轮结束不写回旧目录，以及下一轮保留原生会话身份并从新目录恢复。无界面 Chromium 验证成员弹窗打开时跟随目录投影更新和切回，已截图核对。临时真实 Git 仓库联通验证 Agent CLI、Harness 服务和 Git 侧栏接口的目录、分支、文件读取、其他会话隔离与切回主目录；宿主目录服务使用测试替身。未重载正在运行的插件，未实测真实 Codex / Claude Code 进程和已有终端的目录切换。

在 DSH `0.1.7-rc.2` 参考构建上运行 `npm run check`；DSH `0.2.0-rc.1` 桌面版发行包还验证了类型检查、构建和发行版测试，覆盖工具结果、通知来源、实时额度配置、并行调用日志、取消与会话冷恢复。DSH `0.2.0-rc.2` 桌面版已验证安装、冷启动和插件加载。DSH `0.2.1-rc.2` 发行包已验证类型检查、构建和全部 173 项测试（宿主源码取自该版本的 Git 标签）。DSH `0.2.1-rc.3` 标签源码已验证类型检查、构建和全部 225 项测试。

DSH `0.2.2-rc.2` 的 macOS 桌面发行包已验证类型检查、构建和全部 290 项测试，原有 `0.2.1-alpha.4` 参考环境也通过同一组检查。工作目录面板使用 CSS 锚点定位，兼容新版宿主移除 `useAnchoredPosition` 后的公共组件接口；回归覆盖手机与桌面宽度、打开时调整窗口、底边上翻、Escape、外部点击和卸载。插件也精确支持 `0.2.2-rc.3`，验证记录与环境限制见 [实现状态](docs/implementation-status.md)。

### 免重启重载

开发时可以让运行中的 DSH 直接换上新构建，不必重新打包、安装和重启。重载由 DSH 自带的热重载完成，本插件只负责把构建发布到被监听的目录。

一次性设置：

1. 运行一次 `npm run dev:reload`，生成 `.cache/live`。
2. 在目标 Profile 中把本插件改为链接安装：先移除已安装的包，再添加 `link:<本仓库绝对路径>/.cache/live`。桌面版的 Profile 只能在应用内的插件管理器中操作（`dsh plugin --profile desktop` 会被拒绝），其他 Profile 使用 `dsh plugin --profile <名称> remove|add`。DSH 的热重载不处理安装在 `node_modules` 内的实体包，只有链接安装才会被重载。
3. 在该 Profile 的 `cordis.patch.yml` 中打开模块监听，然后重启一次 DSH：

   ```yaml
   - id: hmr
     name: "@deepseek-ai/dsh-hmr"
     config:
       base: <本仓库绝对路径>/.cache/live
       root: [dist]
   ```

   `hmr` 条目只有一个 `base`。同一个 Profile 还要监听其他链接安装的插件时，把 `base` 设为它们的共同父目录，在 `root` 中逐个列出各插件的产物目录（本插件为 `dsh-harness-provider/.cache/live/dist`）。

之后每次运行 `npm run dev:reload`，DSH 会重新加载插件的主机侧和界面。`npm run build` 与 `npm run check` 只写 `dist/`，不会触发重载。

重载走的是与退出 DSH 相同的释放路径：取消所有正在运行的 Harness 轮次并关闭原生进程，子代理面板快照等仅存于内存的状态会丢失。

其他验证命令：

| 命令 | 用途 |
| --- | --- |
| `npm run probe:acp` | 使用本机 CLI 和本地模型桩验证 ACP 目录、对话、历史、分支、技能、恢复和插入 |
| `npm pack && npm run probe:web` | 使用临时 DSH Web Profile 运行 Playwright 端到端验证 |
| `npm run probe -- <DSH 构建目录>` | 在指定 DSH 检出中验证进程内扩展点 |
| `node scripts/install-test-profile.mjs` | 打包并离线安装到隔离的测试 Profile |

贡献或修改前请阅读 [AGENTS.md](AGENTS.md)。更多实现决定和历史验证记录见 [docs/implementation-status.md](docs/implementation-status.md)。

## 已知限制

- 文件恢复只适用于当前 Git 仓库中已记录完整前后检查点的轮次。升级前的历史、非 Git 目录、存在后台任务或检查点记录失败的轮次不提供该入口；关联项目不在恢复范围内。同一轮期间的手动修改或其他会话修改无法与 Harness 修改区分，确认前须核对预览。
- 检查点保存在 Git 公共目录内的独立库 `dsh-checkpoints.git` 中，不进入项目提交图，保留用户暂存区；相同文件内容复用快照，仍会占用本地磁盘空间。升级后首次使用快照或恢复功能时自动迁移旧 `refs/dsh/checkpoints/`，确认快照已保存才移除旧引用，已有会话仍可回退。恢复中断时暂停发送，可从输入栏「继续完成文件与对话恢复」重试；恢复期间文件又变化时继续保留当前文件并暂停，不自动覆盖。
- Claude Code 的 ACP 回放不提供原生轮次结束状态，只能根据消息和工具状态推断。Claude Code 在原生记录中写下的中断标记会被识别为已中断；没有写下该标记的中断轮次，若以回复结尾，仍可能被判定为成功。
- 普通文件附件需要本地文件存储后端。
- 外部会话续聊依赖插件保持启用；DSH 更新后需要重新验证公开方法包装和客户端插槽。
- Windows、Linux 和独立 Desktop 发行包尚未验证。
- 项目级 hooks 与直接运行 CLI 一样会执行本地命令，只应在可信工作区使用。

## 许可证

本项目采用 [MIT License](LICENSE)。第三方依赖许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

DSH 原生的 `baidu-oneapi` 模型使用模型配置中的 API Key 查询计费倍率，并复用 Ducc 登录查询余额。百度原生模型和 Harness 中的百度 DSH 外部模型，优先使用账号目录明确返回的倍率；确认与本机 Comate 登录使用同一网关时，从完整目录按精确模型 ID 补齐缺失项，不通过“内部”等后缀推算倍率。补全失败仍保留账号目录已有的倍率。Harness 模型菜单、Lead 的派发模型列表和启动队友时的模型校验都不提供账号目录（`available_models`）中没有列出的百度模型；会话当前已绑定的模型仍显示，目录读取失败或没有可识别的模型时保留全部模型。DSH 原生模型菜单不做此过滤。Ducc／Ducx Harness 自身的目录和倍率同步 Comate。账号凭据优先取自运行中的 Ducc／Ducx；没有运行进程时，读取 Ducc 的 `~/.comate/login-user/<用户名>` 登录令牌和 `~/.baidu-cc/baidu-cc/settings.json` 网关地址。仅存在一个本地登录账号时采用该账号；登录信息缺失、过期或账号不唯一时不显示余额。
