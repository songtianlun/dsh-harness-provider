# 第三方代码

本插件打包以下依赖：

- Zod 4.4.3，以及 Claude ACP 使用的 Zod 4.6.7（MIT）。
- `jsonc-parser` 3.3.1（MIT），用于读取 OpenCode 的 JSONC 配置。
- `@agentclientprotocol/sdk` 2.6.0，以及适配器使用的 2.0.2（Apache-2.0）。
- `@agentclientprotocol/codex-acp` 2.3.0（Apache-2.0）。
- `@agentclientprotocol/claude-agent-acp` 0.98.0（Apache-2.0）。
- `pi-acp` 0.0.36（MIT，Copyright Sergii Kozak），连同其使用的 `@agentclientprotocol/sdk` 0.26、Zod 3、`cross-spawn` 7.0.6、`path-key`、`shebang-command`、`shebang-regex`（MIT），以及 `which`、`isexe`（ISC）。
- Anthropic Claude Agent SDK 0.3.284 和 0.3.310，用于账户额度探测和 Claude ACP；适用 Anthropic 自有条款，不适用本项目 MIT 许可证。

Host–Harness 契约改编自 codexhost（MIT，Copyright 2026 BytePioneer-AI）。原始许可证和 SDK README 位于 `dist/licenses/`。

DSH 和 Cordis 由宿主提供。Codex、Claude Code、Pi 和 OpenCode 可执行文件由用户单独安装，保留其原有许可证和认证方式；Codex ACP 的 `@openai/codex` 依赖不随插件打包。
