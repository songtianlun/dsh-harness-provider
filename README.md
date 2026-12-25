# DSH Harness Provider（`@songtianlun/dsh-harness-provider`）

在 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 中直接使用外部 Agent Harness（**Codex**、**Claude Code**、**Antigravity**、**Pi**、**OpenCode**、**WorkBuddy**、**Devin**），并在 DSH 界面内原生切换模型、推理强度、权限模式与查看账户额度。

> **Fork 说明**：本仓库 Fork 自 [wangqiongkaka/dsh-harness-provider](https://github.com/wangqiongkaka/dsh-harness-provider)（MIT 协议），在其基础上进行了界面交互、移动端适配、Antigravity 体验与 npm 自动化发布等定制，并以公开包 [`@songtianlun/dsh-harness-provider`](https://www.npmjs.com/package/@songtianlun/dsh-harness-provider) 发布到 npmjs。

---

## 本 Fork 定制内容

相对上游 `wangqiongkaka/dsh-harness-provider`，本版本主要做了以下优化与调整：

- **恢复左上角「新会话」并支持开关左侧看板**：保留 DSH 左上角「新会话」入口；将插件自带的左侧「Agent 运行」卡片与横向图标栏改为 **设置 → Harness** 中的开关项（**默认关闭**，保持 DSH 原生纵向侧边栏布局，开启后实时生效）。
- **移动端选择框防溢出**：底部 Harness、模型、权限、额度、上下文等浮层按 `visualViewport` 实时约束左右边距与纵向高度，解决手机端选择框超出屏幕的问题。
- **Antigravity 官方图标与权限适配**：
  - 侧边栏 Antigravity 图标替换为官方矢量图形与四色渐变（已关闭会话自动回退为单色灰）。
  - 适配本机 `agy` 权限目录回退，并为 `--dangerously-skip-permissions` 提供清晰的「跳过审批」选项与说明。
- **上下文圆环去重**：从 DSH 原生中途切换到外部 Harness 时，自动隐藏宿主重复的原生上下文圆环，仅展示当前外部 Harness 的真实占用率。
- **额度用尽自动续跑**：识别额度用尽（含 Antigravity「Individual quota reached … Resets in 2h40m」），默认在恢复后再等 5 分钟自动续跑一次；可在设置中关闭或调整等待时长，并可在「会话工具」中取消，发送新消息也会取消。
- **设置页开源信息与 npm 自动发布**：设置页底部新增「开源信息」卡片（展示 Git 仓库、npmjs 地址、Fork 来源与协议），并接入 GitHub Actions OIDC（Trusted Publishing）自动发布。

---

## 核心功能

- **多 Harness 一键切换**：在输入框左下角直接选择 DSH 原生或外部 Harness，右侧自动联动对应的模型、推理强度与权限模式。
- **原生体验集成**：支持对话分支（可跨工作区/切 Harness）、消息编辑与文件检查点回退、关联多项目目录、`/` 斜杠命令与 `@` 插件引用。
- **实时用量与额度**：展示上下文占用圆环、Token 统计以及各 Harness 账户额度 / 订阅窗口。
- **多智能体协作**：开启团队模式后，支持跨 Harness 派发队友（含独立 worktree 隔离与派发前确认）。
- **自定义 Harness**：支持在 Profile 配置中通过 `customHarnesses` 接入额外的 Codex / Claude Code 兼容入口。

> 详细历史变更与底层实现说明可参考 [docs/implementation-status.md](docs/implementation-status.md)。

---

## 安装方式

### 方式一：从 npmjs 安装（推荐）

```bash
dsh plugin --profile web add @songtianlun/dsh-harness-provider
```

或在 DSH 桌面版 / Web 版的 **插件管理器** 中直接搜索并安装 `@songtianlun/dsh-harness-provider`，安装后重启 DSH 并刷新页面即可。

> **从旧包 `dsh-harness-provider` 迁移**：先卸载旧的本地包 `dsh-harness-provider`，再安装 `@songtianlun/dsh-harness-provider`。两者共用同一个 Cordis 插件 ID（`harness-plugin`），已有配置与会话历史会完整保留。

### 方式二：本地构建安装

```bash
git clone git@github.com:songtianlun/dsh-harness-provider.git
cd dsh-harness-provider
npm ci
npm pack
dsh plugin --profile web add "$(pwd)/songtianlun-dsh-harness-provider-$(node -p "require('./package.json').version").tgz"
```

---

## 快速使用

1. 确保本机已安装并登录目标外部 CLI（如 `agy`、`claude`、`codex` 等），且可执行文件位于 `PATH` 中。
2. 在 DSH 输入栏左下角切换 Harness，选择模型、推理强度与权限模式后即可直接对话。
3. 打开 **设置 → Harness** 可配置：
   - 新会话默认 Harness、各 Harness 默认模型/强度/权限及显示开关；
   - **左侧栏显示「Agent 运行」看板**（默认关闭）；
   - 空闲进程回收时长、进展反馈说明、团队派发默认配置与高级超时项。

---

## 开发与发布

```bash
# 安装构建依赖并编译 dist/
npm ci
npm run build

# 运行本地单元测试（需先执行 npm run dev:link 关联本机 DSH 参考包）
npm test
```

仓库内置 [`.github/workflows/publish.yml`](.github/workflows/publish.yml)，通过 npm Trusted Publishing（OIDC）自动发布：

1. 更新 `package.json`（与 `package-lock.json`）中的版本号并提交；
2. 推送与版本号一致的标签触发发布：
   ```bash
   git tag v0.2.22 && git push origin main v0.2.22
   ```
3. 也可在 GitHub **Actions → Publish to npm → Run workflow** 手动触发（支持先勾选 `dry_run` 预检）。

---

## 开源信息与许可证

- **当前仓库**：[https://github.com/songtianlun/dsh-harness-provider](https://github.com/songtianlun/dsh-harness-provider)
- **npmjs 包**：[https://www.npmjs.com/package/@songtianlun/dsh-harness-provider](https://www.npmjs.com/package/@songtianlun/dsh-harness-provider)
- **Fork 来源（上游仓库）**：[https://github.com/wangqiongkaka/dsh-harness-provider](https://github.com/wangqiongkaka/dsh-harness-provider)
- **开源协议**：[MIT](LICENSE)（第三方依赖许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)）
