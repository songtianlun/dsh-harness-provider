import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { BUILTIN_EXTERNAL_HARNESSES, HARNESS_SELECTION_PATTERN, isFullAccessOnly, supportsModelConfig, type HarnessMeta, type ModelStatus } from './contracts.js';
import { createPortal } from 'react-dom';
import { Button, IconInfoOutlineRegular, Switch, Tag, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Context } from '@deepseek-ai/cordis';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client';
import type {} from '@deepseek-ai/dsh-settings/types';
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client';
import type { ClientSessionContext, InputTriggerCandidate, InputTriggerPick, PickOutcome, SubmitEnvelope } from '@deepseek-ai/dsh-client-ui-input-trigger/client';
import type {} from '@deepseek-ai/dsh-client-ui-commands/client';
import type { PropsRuntime, PropsLocale, InjectFace } from '@deepseek-ai/dsh-client-ui-slots';
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { Settings } from './settings.js';
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client';
import { AgentBoard, agentsEn, agentsZh, type AgentBoardInjected } from './agent-board-view.js';
import pkgMeta from '../package.json' with { type: 'json' };
import { SubagentCleanup, SubagentCleanupFooter, subagentCleanupEn, subagentCleanupStyles, subagentCleanupZh, type SubagentCleanupInjected } from './subagent-cleanup.js';
import { pickElement } from './browser-reference.js';
import { parseLocalFileUrl, sessionFileResource } from './file-links.js';
import { contribution, SETTINGS_ENTRY, type stateSchema, type modelsSchema, type usageSchema, type quotaSchema, type secretStatusSchema, type subagentsSchema, type pluginsSchema, type settingsViewSchema, type updateSettingsRequest, type workspacesSchema, type directoriesSchema } from './remote.js';
import type { z } from 'zod';
import type { rewindDiffSchema, rewindModeSchema, rewindPreviewSchema, pendingDispatchSchema, answerDispatchRequest } from './remote.js';

type State = z.infer<typeof stateSchema>;
type Models = z.infer<typeof modelsSchema>;
type Usage = z.infer<typeof usageSchema>;
type Quota = z.infer<typeof quotaSchema>;
type SecretStatus = z.infer<typeof secretStatusSchema>;
type PendingDispatch = z.infer<typeof pendingDispatchSchema>;
type DispatchAnswer = z.infer<typeof answerDispatchRequest>;
type Subagents = z.infer<typeof subagentsSchema>;
type Plugin = z.infer<typeof pluginsSchema>[number];
type SettingsView = z.infer<typeof settingsViewSchema>;
type Workspaces = z.infer<typeof workspacesSchema>;
type Directories = z.infer<typeof directoriesSchema>;
type RewindPreview = z.infer<typeof rewindPreviewSchema>;
type RewindMode = z.infer<typeof rewindModeSchema>;
type RewindDiff = z.infer<typeof rewindDiffSchema>;
/** A row of the linked-projects panel: a registered project, or (`custom`) a directory picked for this session alone. */
type Project = Workspaces[number] & { linked: boolean; custom?: true };
type Flow = z.infer<typeof import('./remote.js').flowRow>;
type FlowInput = z.input<typeof import('./remote.js').workflowRequest>;
type Report = z.infer<typeof import('./remote.js').reportSchema>;
type Reviewer = z.infer<typeof import('./remote.js').reviewerSchema>;
type ReviewAction = 'read' | 'start' | 'summarize';
type Handoff = { text: string; last: string; seq: number };
type Overlap = { owner: string; tasks: string; paths: string[] };
type Api = {
  workflow(request: FlowInput): Promise<RemoteResult<Flow[]>>;
  reports(request: { sessionId: string }): Promise<RemoteResult<Report[]>>;
  peerReview(request: { sessionId: string; action: ReviewAction; task?: string }): Promise<RemoteResult<Reviewer[]>>;
  handoff(request: {sessionId: string}): Promise<RemoteResult<Handoff>>;
  notifyOverlap(request: {sessionId: string; warning: Overlap}): Promise<RemoteResult<null>>;
  overlaps(request: {sessionId: string}): Promise<RemoteResult<Overlap[]>>;
  recover(request: {sessionId: string; action: 'check' | 'unlock'}): Promise<RemoteResult<State & {detail: string}>>;
  secretStatus(request: {sessionId: string}): Promise<RemoteResult<SecretStatus>>;
  answerSecret(request: {sessionId: string; id: string; answers: Record<string,string[]>; cancelled?: boolean}): Promise<RemoteResult<{accepted: boolean}>>;
  state(request: {sessionId: string}): Promise<RemoteResult<State>>;
  availableHarnesses(request: Record<string, never>): Promise<RemoteResult<State['harness'][]>>;
  harnessCatalog?(request: Record<string, never>): Promise<RemoteResult<HarnessMeta[]>>;
  dispatchModels?(request: {harness: State['harness']}): Promise<RemoteResult<Models>>;
  select(request: {sessionId: string; harness: State['harness']; handoff?: { seq: number; text: string }}): Promise<RemoteResult<State>>;
  models(request: {sessionId: string; harness?: Exclude<State['harness'], 'dsh'>; workspaceId?: string}): Promise<RemoteResult<Models>>;
  workspaces(request: {sessionId: string; includeWorktrees?: boolean}): Promise<RemoteResult<Workspaces>>;
  fork?(request: {sideChat?: boolean; sessionId: string; atSeq?: number; workspaceId?: string; scope?: 'all' | 'turn'; harness?: State['harness']}): Promise<RemoteResult<{sessionId: string}>>;
  loginWorkbuddy(request: {sessionId: string}): Promise<RemoteResult<null>>;
  selectModel(request: {sessionId: string; model: string}): Promise<RemoteResult<State>>;
  selectThinking(request: {sessionId: string; thinking: string}): Promise<RemoteResult<State>>;
  selectPermission(request: {sessionId: string; permission: string}): Promise<RemoteResult<State>>;
  selectConfig(request: {sessionId: string; configId: string; value: string | boolean}): Promise<RemoteResult<State>>;
  linkProjects(request: {sessionId: string; workspaceIds: string[]; paths?: string[]}): Promise<RemoteResult<State>>;
  directories(request: {sessionId: string; path?: string}): Promise<RemoteResult<Directories>>;
  usage(request: {sessionId: string}): Promise<RemoteResult<Usage>>;
  harnesses(request: {sessionIds: string[]}): Promise<RemoteResult<Record<string, {harness: State['harness']; delegated: boolean; running: boolean; sideParent?: string; cwd?: string}>>>;
  completions(request: {sessionIds: string[]}): Promise<RemoteResult<Record<string, number | null>>>;
  quota(request: {sessionId: string; provider?: string}): Promise<RemoteResult<Quota>>;
  watchQuota(request: {sessionId: string}, signal?: AbortSignal): AsyncIterable<null>;
  watchDispatch?(request: Record<string, never>, signal?: AbortSignal): AsyncIterable<PendingDispatch>;
  answerDispatch?(request: DispatchAnswer): Promise<RemoteResult<{accepted: boolean}>>;
  viewing(request: {sessionId: string}): Promise<RemoteResult<null>>;
  boardMembers(request: {sessionId: string}): Promise<RemoteResult<Subagents>>;
  continuation(request: {sessionId: string; action: 'read' | 'schedule' | 'cancel'}): Promise<RemoteResult<LimitState>>;
  subagents(request: {sessionId: string}): Promise<RemoteResult<Subagents>>;
  subagentCleanup(request: {sessionId: string}): Promise<RemoteResult<{removed: string[]; direct: string[]}>>;
  removeSubagents(request: {sessionId: string; all?: boolean}): Promise<RemoteResult<{removed: string[]; direct: string[]}>>;
  plugins(request: {sessionId: string}): Promise<RemoteResult<Plugin[]>>;
  readSettings(request: Record<string, never>): Promise<RemoteResult<SettingsView>>;
  updateSettings(request: z.input<typeof updateSettingsRequest>): Promise<RemoteResult<SettingsView>>;
  edit(request: {sessionId: string; seq: number; text: string; requestId: string; restoreFiles?: boolean; keepAttachmentIndices?: number[]; images?: Array<{mimeType: string; base64Data: string}>}): Promise<RemoteResult<State>>;
  previewRewind(request: {sessionId: string; turn: number}): Promise<RemoteResult<RewindPreview>>;
  rewindDiff(request: {sessionId: string; token: string}): Promise<RemoteResult<RewindDiff>>;
  confirmRewind(request: {sessionId: string; token: string; mode?: RewindMode}): Promise<RemoteResult<State>>;
};
const zh = {
  workingDirectory: '工作目录', noWorkingDirectory: '未连接工作目录', collapseAllProjects: '折叠所有项目',
  harness: '选择 Harness', model: '选择 Harness 模型', native: 'DSH 原生', defaultModel: '默认模型',
  retry: '重试', locked: '团队队友、旧版委派或受控会话不支持切换 Harness', teammatePermission: '团队队友不支持切换权限，请在设置的派发默认设置中配置', switchBusy: '请先等待当前请求或恢复完成后再切换 Harness',
  recovery: '上次请求结果未确认，已暂停发送以避免重复执行。', loading: '加载中', reloading: '插件正在重载，正在自动恢复…',
  teamMode: '启用智能体团队协作', teamModeInfo: '关于智能体团队协作', teamModeHint: '通过共享任务板协调多个智能体的分工与进度，复杂任务表现更佳，token 开销也相应更高。', teamModeFailed: '无法确认智能体团队协作设置已保存，请重试：{message}',
  wbDesktop: 'WorkBuddy 桌面账号', wbPick: '选择模型', wbLogin: '登录 WorkBuddy', wbWaiting: '等待浏览器授权…', wbRelogin: '重新授权 WorkBuddy', wbSuccess: 'WorkBuddy 已登录',
  menuModel: '模型', menuEffort: '强度', effortDefault: '默认', emptyModels: '没有可用模型', reselectModel: '请重新选择模型', emptyEfforts: '当前模型不支持调整强度',
  modelRates: '模型计费倍率', billingMultiplier: '计费 {value}',
  'modelStatus.green': '正常', 'modelStatus.yellow': '繁忙', 'modelStatus.red': '不稳定', 'modelStatus.gray': '暂无繁忙度数据', modelStatusUpdated: '更新于 {value}',
  fastMode: '快速模式', collaborationMode: '协作模式', enabled: '开启', disabled: '关闭',
  'effort.off': '关闭', 'effort.auto': '自动', 'effort.minimal': '极低', 'effort.low': '低', 'effort.medium': '中',
  'effort.high': '高', 'effort.xhigh': '极高', 'effort.max': '最大', 'effort.ultra': '极限', 'effort.default': '默认',
  permissionAria: '权限模式', 'mode.blocked': '尚未授权', 'mode.plan': '计划模式', 'mode.default': '默认', 'mode.acceptEdits': '接受编辑', 'mode.accept-edits': '接受编辑', 'mode.auto': '自动',
  'wb.fullAccess': '完全访问权限', 'wb.bypassPermissions': '跳过常规审批', 'wb.dontAsk': '拒绝需审批的操作', 'wb.default': '请求批准',
  'mode.bypassPermissions': '完全权限', 'mode.dangerFullAccess': '完全权限', 'mode.workspaceWrite': '工作区可写', 'mode.readOnly': '只读',
  'mode.skipApprovals': '跳过审批', 'mode.skipApprovals.hint': '以 --dangerously-skip-permissions 启动 agy：文件修改、命令和 MCP 工具调用都会自动批准，不再询问。下次启动 agy 进程时生效。',
  'codex.workspace-write': '请求批准', 'codex.agent': '帮我批准', 'codex.agent-full-access': '完全访问权限', 'codex.read-only': '只读',
  'codex.workspace-write.hint': '编辑工作区外的文件和使用互联网时始终询问',
  'codex.agent.hint': '仅对检测到的风险操作请求批准',
  'codex.agent-full-access.hint': '可不受限制地访问互联网和你电脑上的任何文件',
  'mode.agent-full-access': '完全权限', 'mode.agent': '自动审批', 'mode.read-only': '逐项审批',
  contextAria: '上下文', contextUsed: '上下文已用', contextWindow: '模型窗口', sessionTotal: '本会话累计',
  quotaAria: '额度', quotaUsed: '已用', quotaLeft: '剩余', quotaReset: '{time} 重置', balance: '余额', balanceTotal: '账户余额',
  creditBalance: '积分余额', creditTotal: '总积分', creditUnit: '{value} 积分', unlimitedCredits: '不限积分',
  balanceTopped: '充值余额', balanceGranted: '赠送余额', quotaSource: '{source} · {sync}',
  'sync.poll': '每 60 秒同步', 'sync.turn': '每轮对话后同步',
  'window.five_hour': '5 小时', 'window.seven_day': '本周', 'window.weekly': '本周', 'window.monthly': '本月', 'window.month_total': '月度总额度', 'window.month_code': '月度编程额度', 'window.unknown': '额度',
  'window.5-hour window': '5 小时', 'window.7-day window': '本周', 'window.Opus · 7-day': 'Opus 本周', 'window.Sonnet · 7-day': 'Sonnet 本周',
  'window.OAuth apps · 7-day': 'OAuth 应用本周', 'window.reclaude_seat': '席位本周',
  'window.Gemini Models · Five Hour Limit': 'Gemini 5 小时', 'window.Gemini Models · Weekly Limit': 'Gemini 本周',
  'window.Claude and GPT models · Five Hour Limit': 'Claude / GPT 5 小时', 'window.Claude and GPT models · Weekly Limit': 'Claude / GPT 本周',
  subagents: '子代理', subagentsDescription: '查看子代理的运行状态和内容',
  subagentsEmpty: '当前会话还没有子代理活动。Codex / Claude Code 会话在本次运行中打开后才会显示其子代理。', subagentNoActivity: '暂无内容',
  'subagent.running': '运行中', 'subagent.completed': '已完成', 'subagent.failed': '失败', 'subagent.cancelled': '已取消',
  subagentsRunning: '{count} 个子代理正在运行', subagentStarting: '等待首个动作', subagentSince: '已运行 {time}', subagentTook: '耗时 {time}',
  'time.seconds': '{seconds} 秒', 'time.minutes': '{minutes} 分 {seconds} 秒', 'time.hours': '{hours} 小时 {minutes} 分', 'time.ago': '{time}前',
  plugins: '插件',
  edit: '编辑', editCancel: '取消', editSend: '发送', editSending: '正在重发…', editSendingFiles: '正在恢复并重发…', editAddImage: '添加图片', editRestoreFiles: '与文件一起重置 / 回退', editRestoreFilesOn: '已开启：发送时将同时重置文件（点击收起）', editRestoreFilesOff: '与文件一起重置 / 查看文件差异与回退', editRestoreFilesNone: '仅回退对话（当前轮次无文件检查点）', editAttachmentItem: '原附件 {index}', editRemoveAttachment: '移除附件',
  rewind: '回退到此轮之前', rewindTitle: '回退到此轮之前', rewindLoading: '正在检查文件改动…', rewindApplying: '正在恢复…',
  rewindModeBoth: '恢复文件与对话', rewindModeBothDesc: '撤销本轮及之后的文件改动与对话上下文',
  rewindModeConversation: '仅恢复对话', rewindModeConversationDesc: '撤销对话上下文，保留当前工作区文件',
  rewindModeFiles: '仅恢复文件', rewindModeFilesDesc: '仅撤销文件改动，保留对话记录',
  rewindConfirm: '确认恢复', rewindDraftHint: '原消息将回填到输入框', rewindKeepLater: '不冲突的后续修改会保留',
  rewindFilesCount: '{count} 个文件将恢复', rewindBinary: '二进制',
  rewindConflicts: '存在冲突，无法恢复文件（可改选「仅恢复对话」）：', rewindDiff: '查看文件差异', rewindDiffHide: '收起文件差异', rewindDiffLoading: '正在加载差异…',
  rewindTruncated: '差异过长，预览已截断', rewindEmpty: '无文件改动', rewindResume: '继续完成文件与对话恢复',
  clear: '清理', clearDescription: '清理上下文',
  commands: '指令',
  linkBrowse: '选择其他目录…', linkHere: '关联此目录', linkUp: '上一级', linkNoFolders: '没有子文件夹', linkTruncated: '文件夹过多，仅显示前 500 个',
  linked: '关联项目', pickLinked: '选择本会话关联的项目', linkedNone: '没有其他已添加的项目', linkedHint: 'Harness 可按当前权限直接读写关联项目的目录，下一轮生效',
  pickModel: '{harness} 的模型与推理强度', pickDefault: '默认', pickHarnessDefault: 'Harness 默认', pickHostDefault: '宿主默认',
  settingsNav: 'Harness', settingsIntro: '设置各个 Harness 的默认行为。修改立即保存到当前 Profile 的配置文件。',
  settingsReadOnly: '当前连接不能修改配置，以下内容只读。', settingsUnavailable: '当前 Profile 没有提供本插件的配置。', settingsReset: '恢复默认', settingsSaved: '已自动保存', settingsSections: '设置分组', settingsNextLaunch: '下次启动生效', settingsWithUnit: '{name}（{unit}）',
  settingsAdvancedTitle: '超时、缓存与上限', settingsAdvancedMeta: '{count} 项 · 一般无需修改', 'unit.Seconds': '秒', 'unit.Minutes': '分钟', 'unit.Chars': '字符', customBase: '{name} 底座',
  settingsRejected: '未保存：取值无效或超出范围。',
  'settingsGroup.sessions': '会话', 'settingsGroup.team': '团队协作', 'settingsGroup.advanced': '高级', 'settingsGroup.about': '开源信息',
  aboutPackage: '插件包', aboutGitRepo: 'Git 仓库', aboutNpmRepo: 'npmjs 仓库', aboutForkFrom: 'Fork 来源', aboutLicense: '开源协议',
  lastHarness: '沿用上次选择',
  'setting.defaultHarness': '新会话默认 Harness', 'setting.defaultHarness.hint': '新会话首次打开时使用此 Harness；可随时手动切换，已有会话保持原选择。',
  'setting.sidebarAgentBoard': '左侧栏显示「Agent 运行」看板', 'setting.sidebarAgentBoard.hint': '开启后在左侧边栏显示「Agent 运行」卡片并将面板入口收起为横向图标栏；关闭时保持 DSH 原生纵向侧边栏布局（会话 Harness 图标不受影响）。',
  'setting.builtinHarnesses': '内置 Harness', 'setting.builtinHarnesses.hint': '修改内置 Harness 的显示名称（留空使用默认名称）；设置新会话或切换到该 Harness 时使用的模型、推理强度和权限（未设置的项使用 Harness 默认，DSH 原生使用宿主默认）；关闭开关可在切换、默认 Harness 和派发默认设置的选择列表中隐藏它，已在使用它的会话不受影响。默认 Harness 被隐藏时，新会话使用第一个可见项。',
  builtinName: '{name} 显示名称', builtinShown: '在选择列表中显示 {name}',
  'setting.customHarnessOverrides': '自定义 Harness', 'setting.customHarnessOverrides.hint': '修改 customHarnesses 中各项的显示名称、新会话或切换时使用的模型、推理强度和权限，以及是否在选择列表中显示，保存后立即生效；名称留空即沿用 YAML。颜色跟随同底座的内置 Harness。',
  customHarnessYaml: '新增、删除，以及启动命令、参数、环境变量、配置目录、DSH 外部模型和 OneAPI 额度只能在 YAML 中修改。',
  'setting.autoResume': '额度用尽后自动续跑', 'setting.autoResume.hint': '回合因额度用尽结束且能确定恢复时间时（如 Antigravity 的「Resets in 2h40m」），自动安排一次续跑；可在「会话工具」中取消，发送新消息也会取消。',
  'setting.autoResumeDelayMinutes': '续跑等待', 'setting.autoResumeDelayMinutes.hint': '额度恢复后再等待该时长才续跑，避免恢复时间略有偏差时再次失败。',
  'setting.idleCloseSeconds': '空闲回收', 'setting.idleCloseSeconds.hint': '会话不在屏幕上且空闲超过该时长后关闭原生进程，下一轮按原生会话恢复；仍有后台任务时保留。',
  'setting.dispatchModels': '派发默认设置', 'setting.dispatchModels.hint': '关闭后 Lead 不能派出该 Harness 的队友。开启时，队友未指定模型就使用这里的模型和推理强度，并按这里的权限启动；未设置的项跟随上方该 Harness 的设置。', menuPermission: '权限', pickHarness: '跟随 Harness 设置', 'preset.read-only': '只读', 'preset.workspace-write': '工作区可写', 'preset.danger-full-access': '完全访问', dispatchEnabled: '允许派出 {name}',
  dispatchConfirmTitle: '确认派出队友', dispatchConfirmTask: '任务分工', dispatchConfirmHarness: '选择 Harness', dispatchConfirmRecommended: '推荐',
  dispatchConfirmDefault: '使用后台默认', dispatchConfirmDefaultWith: '使用默认 · {value}', dispatchConfirmDirectory: '工作目录',
  dispatchConfirmShared: '共用当前目录', dispatchConfirmWorktree: '使用独立 worktree', dispatchConfirmWorktreeHint: '独立 worktree 隔离修改，每轮结束后询问是否合并',
  dispatchConfirmHint: '已按后台默认配置预选，可直接确认或修改后派出', dispatchConfirmSubmit: '确认派出', dispatchConfirmSubmitting: '正在派出…', dispatchConfirmLoadingModels: '正在加载该 Harness 选项…',
  forkDialogTitle: '在新对话中分支', forkDialogWorkspace: '目标工作区', forkDialogCurrent: '当前',
  flow_flows: '工作流', flow_flowName: '名称', flow_flowSteps: '每行一个步骤，行首加 ? 表示执行前审批', flow_manual: '手动', flow_daily: '每天（主机时间）', flow_completed: '本会话完成', flow_testFailed: '测试命令失败', flow_flowSave: '保存工作流', flow_flowRefresh: '刷新', flow_run: '执行', flow_approve: '批准此步骤', flow_retryStep: '重试此步骤', flow_pause: '停止后续步骤', flow_resume: '恢复触发', flow_removeFlow: '移除', flow_confirmRemove: '确定移除该工作流？', flow_ready: '待执行', flow_approval: '待审批', flow_queued: '排队中', flow_paused: '已暂停', flow_done: '已完成', flow_failed: '失败，重试前请核对执行结果', flow_running: '执行中', flow_flowWarning: '沿用本会话权限，自动触发会消耗额度。暂停不打断正在执行的轮次。',
  pickElement: '点选页面元素', restrictedPage: '页面受限，可补充选区文字，或在聊天输入框粘贴截图。', copyClip: '复制局部截图', clipCopied: '已复制，可粘贴到聊天',
  excerptSource: '补充来源（如 src/app.ts:12–18 或终端命令）',
  reuseSteps: '复用步骤', quoteReport: '引用交付报告',
  cacheHits: '缓存读取', checkPassed: '通过', taskTemplate: '目标\n\n已完成\n\n待办与约束\n\n验证证据\n',
  reportTitle: '轮次报告与用量', reportNone: '暂无可用的轮次记录', reportUnknown: '未记录', testsLabel: '验证命令', reviewTitle: '多模型只读评审', reviewStart: '用上方问题发起双评审', reviewHint: '分别创建 Codex 和 Claude Code 只读旁聊。汇总时另开一次 Codex 旁聊。', tooLong: '内容过长：{n} / {max} 字符', reviewRefresh: '刷新结果', reviewSum: '汇总共识与分歧', allModels: '全部模型', reportFiles: '期间文件变化', reportTurn: '第 {n} 轮', reportOK: '完成', reportFailed: '失败', reportRunning: '进行中', reportStop: '中断',
  transfer: '交接预览', transferNow: '确认交接', overlap: '文件范围重叠', notifyOwner: '通知 {name}', notifyTeam: '将提醒放进草稿', transferHint: '可编辑交接内容。目标将使用新的原生上下文，权限按目标设置。', summary: '任务摘要',
  resumeOnce: '本次恢复后继续', cancelResume: '取消续跑', resetTime: '续跑时间（重启 DSH 后失效）', quoteHint: '选中文字后打开，或在此粘贴要引用的内容',
  sideChat: '只读旁聊', sideChatHint: '共享当前目录，只读分析，不会修改主会话。', quoteSelection: '引用选段', quoteParent: '带回主会话', quoteFailed: '无法插入，请保留选段并重试', toolsMenu: '会话工具',
  forkDialogScope: '上下文范围', forkDialogScopeAll: '全部上下文', forkDialogScopeTurn: '仅当前轮次',
  forkDialogScopeAllHint: '带入至此轮的全部上下文（与默认分支行为一致）',
  forkDialogScopeTurnHint: '仅带入本轮的提问与助手回复，不带更早的历史',
  forkDialogHarness: '选择 Harness', forkDialogLoading: '正在读取工作区与 Harness 信息…',
  forkDialogHint: '默认保持当前工作区、全部上下文与当前 Harness', forkDialogSubmit: '创建分支', forkDialogSubmitting: '正在创建…',
  'setting.progressFeedback': '注入进展反馈说明', 'setting.progressFeedback.hint': '要求外部 Harness（Codex、Claude Code、Antigravity、Pi、OpenCode、WorkBuddy、Devin）在执行过程中用中文汇报进展。',
  'setting.progressFeedbackText': '进展反馈说明', 'setting.progressFeedbackText.hint': '作为系统说明交给新启动的原生会话，不进入用户消息。',
  'setting.requestTimeoutSeconds': 'ACP 请求超时', 'setting.requestTimeoutSeconds.hint': '新建会话、切换模型等单次请求的等待上限，不限制对话轮次本身。',
  'setting.sessionLoadTimeoutSeconds': '会话加载超时', 'setting.sessionLoadTimeoutSeconds.hint': '恢复或分支原生会话时回放历史的等待上限。',
  'setting.toolOutputChars': '工具输出上限', 'setting.toolOutputChars.hint': '单个工具输出超过该长度时截断显示。',
  'setting.branchContextChars': '切换或分支携带记录上限', 'setting.branchContextChars.hint': '分支或同一会话切换到另一个 Harness 时，交给它的此前对话记录保留最近的这么多字符，最多 120,000。',
  'setting.catalogCacheSeconds': '模型目录缓存', 'setting.catalogCacheSeconds.hint': '模型、推理强度和权限模式列表的缓存时长；0 表示每次重新读取。',
  'setting.quotaCacheSeconds': '额度缓存', 'setting.quotaCacheSeconds.hint': 'DSH 原生模型账户额度的缓存时长，最少 10 秒。',
  'setting.antigravityQuotaSeconds': 'Agy 额度刷新间隔', 'setting.antigravityQuotaSeconds.hint': '页面可见且回合运行时查询额度；回合结束立即更新。最少 1 秒。',
  'setting.pluginCacheSeconds': '插件目录缓存', 'setting.pluginCacheSeconds.hint': '@ 菜单中 Harness 插件列表的缓存时长。',
  'setting.recoveryCheckSeconds': '恢复核对间隔', 'setting.recoveryCheckSeconds.hint': '暂停的会话打开时自动核对原生记录的最短间隔。',
  'setting.acpStderr': 'ACP 调试输出', 'setting.acpStderr.hint': '把 Agent 进程的 stderr 输出到 DSH 日志，仅用于排查启动问题；可能包含提示词或凭据。',
  ...agentsZh,
  ...subagentCleanupZh,
};
const en: Record<keyof typeof zh,string> = {
  workingDirectory: 'Working directory', noWorkingDirectory: 'No working directory connected', collapseAllProjects: 'Collapse all projects',
  harness:'Select Harness', model:'Select Harness model', native:'Native DSH', defaultModel:'Default model',
  retry:'Retry', locked:'Team teammates, legacy delegated sessions, and managed sessions cannot switch Harness.', teammatePermission:'Team teammates cannot switch permission; set it in Dispatch defaults in Settings.', switchBusy:'Wait for the current request or recovery to finish before switching Harness.',
  recovery:'The previous request was not confirmed. Sending is paused to avoid duplicate execution.', loading:'Loading', reloading:'Plugin is reloading, recovering…',
  teamMode:'Enable agent teamwork', teamModeInfo:'About agent teamwork', teamModeHint:'Coordinate work and progress across agents with a shared task board for better results on complex tasks, with correspondingly higher token costs.', teamModeFailed:'Could not confirm the agent teamwork setting was saved. Try again: {message}',
  wbDesktop: 'WorkBuddy desktop account', wbPick: 'Choose a model', wbLogin: 'Sign in to WorkBuddy', wbWaiting: 'Waiting for browser approval…', wbRelogin: 'Reauthorize WorkBuddy', wbSuccess: 'Signed in to WorkBuddy',
  menuModel:'Model', menuEffort:'Effort', effortDefault:'Default', emptyModels:'No models available', reselectModel:'Select a model again', emptyEfforts:'This model has no effort levels',
  modelRates:'Model billing multipliers', billingMultiplier:'Billing {value}',
  'modelStatus.green':'Normal', 'modelStatus.yellow':'Busy', 'modelStatus.red':'Unstable', 'modelStatus.gray':'No health data', modelStatusUpdated:'Updated at {value}',
  fastMode:'Fast mode', collaborationMode:'Collaboration mode', enabled:'On', disabled:'Off',
  'effort.off':'Off', 'effort.auto':'Auto', 'effort.minimal':'Minimal', 'effort.low':'Low', 'effort.medium':'Medium',
  'effort.high':'High', 'effort.xhigh':'Extra High', 'effort.max':'Max', 'effort.ultra':'Ultra', 'effort.default':'Default',
  permissionAria:'Permission mode', 'mode.blocked':'Access not granted', 'mode.plan':'Plan mode', 'mode.default':'Default', 'mode.acceptEdits':'Accept edits', 'mode.accept-edits':'Accept edits', 'mode.auto':'Auto mode',
  'wb.fullAccess': 'Full access', 'wb.bypassPermissions': 'Bypass standard approvals', 'wb.dontAsk': 'Deny actions requiring approval', 'wb.default': 'Ask for approval',
  'mode.bypassPermissions':'Full access', 'mode.dangerFullAccess':'Full access', 'mode.workspaceWrite':'Workspace write', 'mode.readOnly':'Read-only',
  'mode.skipApprovals':'Skip approvals', 'mode.skipApprovals.hint':'Starts agy with --dangerously-skip-permissions: file edits, commands, and MCP tool calls are approved automatically without prompting. Takes effect on the next agy process start.',
  'codex.workspace-write': 'Ask for approval', 'codex.agent': 'Approve for me', 'codex.agent-full-access': 'Full access', 'codex.read-only': 'Read-only',
  'codex.workspace-write.hint': 'Always ask before editing files outside the workspace or accessing the internet',
  'codex.agent.hint': 'Only ask for actions detected as potentially unsafe',
  'codex.agent-full-access.hint': 'Unrestricted access to the internet and any file on your computer',
  'mode.agent-full-access':'Full access', 'mode.agent':'Approve for me', 'mode.read-only':'Ask for approval',
  contextAria:'Context', contextUsed:'Context used', contextWindow:'Model window', sessionTotal:'Session total',
  quotaAria:'Quota', quotaUsed:'Used', quotaLeft:'Left', quotaReset:'Resets {time}', balance:'Balance', balanceTotal:'Account balance',
  creditBalance:'Credit balance', creditTotal:'Total credits', creditUnit:'{value} credits', unlimitedCredits:'Unlimited',
  balanceTopped:'Topped up', balanceGranted:'Granted', quotaSource:'{source} · {sync}',
  'sync.poll':'synced every 60s', 'sync.turn':'synced per turn',
  'window.five_hour':'5-hour', 'window.seven_day':'Weekly', 'window.weekly':'Weekly', 'window.monthly':'Monthly', 'window.month_total':'Monthly total', 'window.month_code':'Monthly coding', 'window.unknown':'Quota',
  'window.5-hour window':'5-hour', 'window.7-day window':'Weekly', 'window.Opus · 7-day':'Opus weekly', 'window.Sonnet · 7-day':'Sonnet weekly', 'window.reclaude_seat':'Seat weekly',
  'window.OAuth apps · 7-day':'OAuth apps weekly',
  'window.Gemini Models · Five Hour Limit':'Gemini 5-hour', 'window.Gemini Models · Weekly Limit':'Gemini weekly',
  'window.Claude and GPT models · Five Hour Limit':'Claude / GPT 5-hour', 'window.Claude and GPT models · Weekly Limit':'Claude / GPT weekly',
  subagents:'Subagents', subagentsDescription:'Status and activity of subagents',
  subagentsEmpty:'No subagent activity in this session yet. Codex / Claude Code subagents appear once the session is open in this run.', subagentNoActivity:'Nothing yet',
  'subagent.running':'Running', 'subagent.completed':'Completed', 'subagent.failed':'Failed', 'subagent.cancelled':'Cancelled',
  subagentsRunning:'{count} running', subagentStarting:'Waiting for its first step', subagentSince:'Running for {time}', subagentTook:'Took {time}',
  'time.seconds':'{seconds}s', 'time.minutes':'{minutes}m {seconds}s', 'time.hours':'{hours}h {minutes}m', 'time.ago':'{time} ago',
  plugins:'Plugins',
  edit:'Edit', editCancel:'Cancel', editSend:'Send', editSending:'Resending…', editSendingFiles:'Restoring & resending…', editAddImage:'Add image', editRestoreFiles:'Reset with files / Rewind', editRestoreFilesOn:'Enabled: will reset files on send (click to close)', editRestoreFilesOff:'Reset with files / View diff & rewind', editRestoreFilesNone:'Rewind conversation only (no file checkpoint)', editAttachmentItem:'Attachment {index}', editRemoveAttachment:'Remove attachment',
  rewind: 'Rewind to before this turn', rewindTitle: 'Rewind to before this turn', rewindLoading: 'Checking file changes…', rewindApplying: 'Restoring…',
  rewindModeBoth: 'Restore files & conversation', rewindModeBothDesc: 'Undo file changes and conversation from this turn onward',
  rewindModeConversation: 'Conversation only', rewindModeConversationDesc: 'Undo conversation context and keep workspace files',
  rewindModeFiles: 'Files only', rewindModeFilesDesc: 'Undo file changes and keep the conversation',
  rewindConfirm: 'Confirm restore', rewindDraftHint: 'Prompt will refill the composer', rewindKeepLater: 'Non-conflicting later edits are kept',
  rewindFilesCount: '{count} file(s) affected', rewindBinary: 'binary',
  rewindConflicts: 'Conflicts prevent restoring files (you can still choose Conversation only):', rewindDiff: 'View diff', rewindDiffHide: 'Hide diff', rewindDiffLoading: 'Loading diff…',
  rewindTruncated: 'The diff preview was truncated', rewindEmpty: 'No file changes', rewindResume: 'Finish restoring files and conversation',
  clear:'Clear', clearDescription:'Clear context',
  commands:'Commands',
  linkBrowse:'Choose another folder…', linkHere:'Link this folder', linkUp:'Parent folder', linkNoFolders:'No subfolders', linkTruncated:'Too many folders; showing the first 500',
  linked:'Linked projects', pickLinked:'Choose the projects linked to this session', linkedNone:'No other projects added', linkedHint:'The Harness can read and write linked project directories under the current permission mode, from the next turn',
  pickModel:'{harness} model and effort', pickDefault:'Default', pickHarnessDefault:'Harness default', pickHostDefault:'Host default',
  settingsNav:'Harness', settingsIntro:'Defaults for each Harness. Changes save to this profile\'s configuration at once.',
  settingsReadOnly:'This connection cannot change configuration; the values below are read-only.', settingsUnavailable:'This profile does not serve the plugin\'s configuration.', settingsReset:'Reset', settingsSaved:'Saved automatically', settingsSections:'Setting groups', settingsNextLaunch:'Applies on next start', settingsWithUnit:'{name} ({unit})',
  settingsAdvancedTitle:'Timeouts, caches and limits', settingsAdvancedMeta:'{count} settings · rarely changed', 'unit.Seconds':'s', 'unit.Minutes':'min', 'unit.Chars':'chars', customBase:'{name} based',
  settingsRejected:'Not saved: the value is invalid or out of range.',
  'settingsGroup.sessions':'Sessions', 'settingsGroup.team':'Teamwork', 'settingsGroup.advanced':'Advanced', 'settingsGroup.about':'Open source',
  aboutPackage:'Package', aboutGitRepo:'Git repository', aboutNpmRepo:'npmjs package', aboutForkFrom:'Forked from', aboutLicense:'License',
  lastHarness: 'Use last selection',
  'setting.defaultHarness':'Default Harness for new sessions', 'setting.defaultHarness.hint':'Used when a new session first opens. You can switch manually; existing sessions keep their selection.',
  'setting.sidebarAgentBoard':'Show "Agents" board in sidebar', 'setting.sidebarAgentBoard.hint':'Shows the Agents status card in the left sidebar and compacts panel launchers into a horizontal icon bar; off keeps DSH\'s native vertical sidebar layout (session Harness icons remain visible).',
  'setting.builtinHarnesses':'Built-in Harnesses', 'setting.builtinHarnesses.hint':'Rename a built-in Harness (empty keeps the default name); set the model, effort and permissions a new session or a switch to it starts in (unset uses the Harness default, the host default for DSH native); or switch it off to hide it from the switcher, default Harness and dispatch choices, leaving sessions already using it unaffected. A hidden default makes new sessions start on the first visible one.',
  builtinName:'{name} display name', builtinShown:'Show {name} in choices',
  'setting.customHarnessOverrides':'Custom Harnesses', 'setting.customHarnessOverrides.hint':'Change the display name of each customHarnesses entry, the model, effort and permissions a new session or a switch starts in, and its visibility; changes apply at once, and an empty name keeps the YAML one. The color follows the built-in Harness of the same kind.',
  customHarnessYaml:'Adding or removing entries, and their command, args, env, config directory, DSH external models and OneAPI quota, stay YAML-only.',
  'setting.autoResume':'Auto-continue after limit', 'setting.autoResume.hint':'When a turn ends on a usage limit with a known reset (e.g. Antigravity\'s "Resets in 2h40m"), plans one continuation; cancel it from Session tools, or by sending a new message.',
  'setting.autoResumeDelayMinutes':'Continue delay', 'setting.autoResumeDelayMinutes.hint':'Waits this long after the reset before continuing, in case the stated reset is slightly off.',
  'setting.idleCloseSeconds':'Idle close', 'setting.idleCloseSeconds.hint':'An off-screen session idle this long closes its native process and resumes on the next turn; background tasks keep it open.',
  'setting.dispatchModels':'Dispatch defaults', 'setting.dispatchModels.hint':'A Lead cannot dispatch a Harness switched off. When on, teammates started without a model pick use the model and effort here and start in the permissions here; anything unset follows that Harness\'s setting above.', menuPermission:'Permissions', pickHarness:'Follow Harness setting', 'preset.read-only':'Read only', 'preset.workspace-write':'Workspace write', 'preset.danger-full-access':'Full access', dispatchEnabled:'Allow dispatching {name}',
  dispatchConfirmTitle:'Confirm teammate dispatch', dispatchConfirmTask:'Task', dispatchConfirmHarness:'Harness', dispatchConfirmRecommended:'Suggested',
  dispatchConfirmDefault:'Use configured default', dispatchConfirmDefaultWith:'Default · {value}', dispatchConfirmDirectory:'Working directory',
  dispatchConfirmShared:'Shared directory', dispatchConfirmWorktree:'Isolated worktree', dispatchConfirmWorktreeHint:'Changes stay isolated and prompt to merge after each turn',
  dispatchConfirmHint:'Prefilled with backend defaults; confirm as is or customize before dispatching', dispatchConfirmSubmit:'Dispatch', dispatchConfirmSubmitting:'Dispatching…', dispatchConfirmLoadingModels:'Loading Harness options…',
  forkDialogTitle:'Branch into new conversation', forkDialogWorkspace:'Target workspace', forkDialogCurrent:'Current',
  flow_flows: 'Workflows', flow_flowName: 'Name', flow_flowSteps: 'One step per line. Prefix with ? to require approval.', flow_manual: 'Manual', flow_daily: 'Daily (host time)', flow_completed: 'Session completed', flow_testFailed: 'Test command failed', flow_flowSave: 'Save workflow', flow_flowRefresh: 'Refresh', flow_run: 'Run', flow_approve: 'Approve step', flow_retryStep: 'Retry step', flow_pause: 'Stop next steps', flow_resume: 'Resume trigger', flow_removeFlow: 'Remove', flow_confirmRemove: 'Remove this workflow?', flow_ready: 'Ready', flow_approval: 'Approval required', flow_queued: 'Queued', flow_paused: 'Paused', flow_done: 'Done', flow_failed: 'Failed. Check results before retrying.', flow_running: 'Running', flow_flowWarning: 'Uses this session’s permissions. Automation consumes quota. Pausing does not interrupt a running turn.',
  pickElement: 'Pick page element', restrictedPage: 'Restricted page. Add selected text or paste a screenshot into chat.', copyClip: 'Copy screenshot', clipCopied: 'Copied. Paste into chat.',
  excerptSource: 'Add a source (file:lines or terminal command)',
  reuseSteps: 'Reuse steps', quoteReport: 'Quote delivery report',
  cacheHits: 'Cache read', checkPassed: 'Passed', taskTemplate: 'Goal\n\nProgress\n\nNext steps and constraints\n\nEvidence\n',
  reportTitle: 'Turn reports and usage', reportNone: 'No recorded turns', reportUnknown: 'Unavailable', testsLabel: 'Checks', reviewTitle: 'Independent read-only review', reviewStart: 'Ask both reviewers', reviewHint: 'Starts separate Codex and Claude Code read-only chats. Summarizing uses an additional Codex chat.', tooLong: 'Too long: {n} / {max} characters', reviewRefresh: 'Refresh', reviewSum: 'Summarize agreements and differences', allModels: 'All models', reportFiles: 'File changes during turn', reportTurn: 'Turn {n}', reportOK: 'Completed', reportFailed: 'Failed', reportRunning: 'Running', reportStop: 'Interrupted',
  transfer: 'Preview handoff', transferNow: 'Hand off', overlap: 'Overlapping files', notifyOwner: 'Notify {name}', notifyTeam: 'Quote warning', transferHint: 'Edit the handoff. The new session uses the target permissions.', summary: 'Task summary',
  resumeOnce: 'Continue once after reset', cancelResume: 'Cancel continuation', resetTime: 'Continues at (lost on restart)', quoteHint: 'Select text before opening, or paste an excerpt here',
  sideChat: 'Read-only side chat', sideChatHint: 'Read-only analysis in this directory. Leaves the original chat unchanged.', quoteSelection: 'Quote selection', quoteParent: 'Quote in main chat', quoteFailed: 'Could not insert. Keep the selection and retry.', toolsMenu: 'Session tools',
  forkDialogScope:'Context scope', forkDialogScopeAll:'All context', forkDialogScopeTurn:'This turn only',
  forkDialogScopeAllHint:'Carries all conversation context up through this turn (default behavior)',
  forkDialogScopeTurnHint:'Carries only this turn\'s prompt and reply without earlier history',
  forkDialogHarness:'Harness', forkDialogLoading:'Loading workspaces and Harnesses…',
  forkDialogHint:'Defaults keep the current workspace, full context, and current Harness', forkDialogSubmit:'Create branch', forkDialogSubmitting:'Creating…',
  'setting.progressFeedback':'Progress feedback contract', 'setting.progressFeedback.hint':'Asks external Harnesses (Codex, Claude Code, Antigravity, Pi, OpenCode, WorkBuddy, Devin) to report progress in Chinese while they work.',
  'setting.progressFeedbackText':'Contract text', 'setting.progressFeedbackText.hint':'Given to newly started native sessions as system instructions, never as a user message.',
  'setting.requestTimeoutSeconds':'ACP request timeout', 'setting.requestTimeoutSeconds.hint':'Limit for one request such as a new session or a model switch; turns themselves are not limited.',
  'setting.sessionLoadTimeoutSeconds':'Session load timeout', 'setting.sessionLoadTimeoutSeconds.hint':'Limit for replaying history when resuming or branching a native session.',
  'setting.toolOutputChars':'Tool output limit', 'setting.toolOutputChars.hint':'Longer tool output is truncated in the transcript.',
  'setting.branchContextChars':'History handoff limit', 'setting.branchContextChars.hint':'When branching or switching Harness in a session, the most recent part of the earlier conversation handed over; at most 120,000.',
  'setting.catalogCacheSeconds':'Model catalog cache', 'setting.catalogCacheSeconds.hint':'Cache for model, effort and permission lists; 0 reads them every time.',
  'setting.quotaCacheSeconds':'Quota cache', 'setting.quotaCacheSeconds.hint':'Cache for native DSH account quota; at least 10 seconds.',
  'setting.antigravityQuotaSeconds':'Agy quota refresh interval', 'setting.antigravityQuotaSeconds.hint':'Query quota during a running turn on a visible page; refresh immediately at turn end. At least 1 second.',
  'setting.pluginCacheSeconds':'Plugin catalog cache', 'setting.pluginCacheSeconds.hint':'Cache for the Harness plugins in the @ menu.',
  'setting.recoveryCheckSeconds':'Recovery check interval', 'setting.recoveryCheckSeconds.hint':'Minimum gap between automatic native-record checks of a paused session.',
  'setting.acpStderr':'ACP debug output', 'setting.acpStderr.hint':'Sends the agent process stderr to the DSH log, for startup problems only; it may contain prompts or credentials.',
  ...agentsEn,
  ...subagentCleanupEn,
};
type Key = keyof typeof zh;
/** The Session Controller call ui-workspace's rename dialog makes. */
interface RenamingSessions {
  using(sessionId: string, options: { source: 'workspaceOperation' },
    operation: (reference: { binding: { session: { rename(title: string): Promise<RenameResult> } } }) => Promise<RenameResult>): Promise<RenameResult>;
}
type RenameResult = { ok: true } | { ok: false; error: { message: string } };
// The host releases a session's unsent composer images the moment its last reference goes (a sidebar switch to
// another session). This label marks the reference the plugin holds while a draft still has attachments.
declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap { harnessDraftAttachments: unknown }
}
/** The one thing this plugin needs from the workspace service: which sessions are archived. */
type WorkspaceArchiveList = { list: { getSnapshot(): { archivedSessionIds: readonly SessionId[] }; subscribe(listener: () => void): () => void } };

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { harness: Key }
}
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap { harness: Api }
}
export const inject = ['remote', 'slots', 'locale'];
async function value<T>(promise: Promise<RemoteResult<T>>): Promise<T> {
  const result = await promise;
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
const TRANSIENT_RELOAD_RE = /typert gateway:.*(?:strict definition was withdrawn|not registered|unavailable)/i;
export const isTransientReloadError = (cause: unknown): boolean => TRANSIENT_RELOAD_RE.test(cause instanceof Error ? cause.message : String(cause));
export const displayError = (cause: unknown, t: T): string => isTransientReloadError(cause) ? t('reloading') : (cause instanceof Error ? cause.message : String(cause));
const RELOAD_BACKOFF_MS = [250, 500, 800, 1200, 1500] as const;
export async function retryTransient<T>(call: () => Promise<RemoteResult<T>>, delays: readonly number[] = RELOAD_BACKOFF_MS): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await value(call()); }
    catch (cause) {
      if (!isTransientReloadError(cause) || i >= delays.length) throw cause;
      await new Promise(resolve => setTimeout(resolve, delays[i]!));
    }
  }
}
interface Injected {
  /** Save the host's Agent Team selection for a root session; null on success, else the failure. */
  setTeamMode(sessionId: string, enabled: boolean): Promise<string | null>;
  recover(id: string, action: 'check' | 'unlock'): Promise<State & {detail: string}>;
  confirmRewind(id: string, token: string): Promise<State>;
  secretStatus(id: string): Promise<SecretStatus>;
  answerSecret(id: string, question: string, answers: Record<string,string[]>, cancelled?: boolean): Promise<{accepted: boolean}>;
  read(id: string): Promise<State>;
  select(id: string, harness: State['harness']): Promise<State>;
  models(id: string): Promise<Models>;
  loginWorkbuddy(id: string): Promise<void>;
  selectModel(id: string, model: string): Promise<State>;
  selectThinking(id: string, thinking: string): Promise<State>;
  selectPermission(id: string, permission: string): Promise<State>;
  selectConfig(id: string, configId: string, value: string | boolean): Promise<State>;
  /** The other registered projects, each marked when this session links it, then the directories linked to it alone. */
  projects(id: string): Promise<Project[]>;
  linkProjects(id: string, workspaceIds: string[], paths: string[]): Promise<State>;
  /** One level of the Host's folders; the home directory without `path`. */
  directories(id: string, path?: string): Promise<Directories>;
  usage(id: string): Promise<Usage>;
  quota(id: string): Promise<Quota>;
  subscribeQuota?(id: string, listener: () => void): () => void;
  /** Reports the session on screen, so the host keeps its Harness process open. */
  viewing(id: string): Promise<null>;
  /**
   * The model route this session will use next, as the host's own directory sees it, so account quota can follow a
   * provider switch immediately. Null when the host exposes no directory (an older build), which falls back to the
   * quota interval alone.
   */
  modelProvider(id: string): ModelProvider | null;
  changed(id: string, harness: State['harness']): void;
  /** Fires after any selection made in a sibling seat; seats reload their state on it. */
  subscribe(listener: () => void): () => void;
}
/** Live read of one session's routed provider; both the /model popup and the composer seat write the same selection. */
type ModelProvider = { get(): string | null; model?(): string | null; subscribe(onChange: () => void): () => void };
type T = (key: Key, params?: Record<string, unknown>) => string;
type LeftProps = PropsRuntime<'conversation.input.left'> & PropsLocale<'harness'> & InjectFace<Injected>;
type ModelProps = PropsRuntime<'conversation.input.model'> & PropsLocale<'harness'> & InjectFace<Injected>;
type PermissionProps = PropsRuntime<'conversation.input.permission'> & PropsLocale<'harness'> & InjectFace<Injected>;
type LinkPanelProps = PropsRuntime<'conversation.input.overlay'> & PropsLocale<'harness'> & InjectFace<Pick<Injected, 'projects' | 'linkProjects' | 'directories'>>;
type ContextDockProps = PropsRuntime<'conversation.composer.dock'> & PropsLocale<'harness'> & InjectFace<Injected>;

// ---- shared chrome (copies the host's ModelSelect / PermissionSelect / ContextMeter geometry) ----
const Chevron = ({ open }: { open?: boolean }) => <svg className={`hp-chevron${open ? ' hp-chevron-open' : ''}`} width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden><path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const ChevronRight = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const Back = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M10 4L6 8l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const PluginIcon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden><path d="M6 2.5h4v2a1.5 1.5 0 003 0V6h.5v4H13v-.5a1.5 1.5 0 00-3 0v4H6v-2a1.5 1.5 0 00-3 0V12h-.5V6H3v.5a1.5 1.5 0 003 0v-4z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"/></svg>;
const LinkIcon = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden><path d="M6.8 9.2a2.6 2.6 0 003.7 0l2-2a2.6 2.6 0 00-3.7-3.7l-.7.7M9.2 6.8a2.6 2.6 0 00-3.7 0l-2 2a2.6 2.6 0 003.7 3.7l.7-.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const FolderIcon = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M2 4.6c0-.7.5-1.2 1.2-1.2h2.9l1.4 1.5h5.3c.7 0 1.2.5 1.2 1.2v5.3c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2V4.6z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"/></svg>;
const ClearIcon = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M3.2 8.8 8.4 3.6a1.4 1.4 0 012 0L12.4 5.6a1.4 1.4 0 010 2L8 12H5.2a1.4 1.4 0 01-1-.4l-1-1a1.4 1.4 0 010-2zM6.1 6l3.9 3.9M8 12h5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const Reset = () => <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden><path d="M2.5 6a3.5 3.5 0 1 0 1.03-2.47M2.5 1.75v2.25h2.25" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const Info = () => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden><circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.3"/><path d="M8 7.2v3.8M8 5h.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>;
const Check = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>;
const icons: Record<string, ReactNode> = {
  clock: <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden><circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4"/><path d="M8 4.5V8l2.5 1.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>,
  calendar: <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden><rect x="2" y="3" width="12" height="11" rx="1.6" stroke="currentColor" strokeWidth="1.4"/><path d="M2 6.5h12M5 1.8v2.4M11 1.8v2.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>,
  sparkle: <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M8 2l1.4 3.6L13 7l-3.6 1.4L8 12l-1.4-3.6L3 7l3.6-1.4L8 2z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/></svg>,
  wallet: <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M2.5 5A1.5 1.5 0 014 3.5h8A1.5 1.5 0 0113.5 5v6A1.5 1.5 0 0112 12.5H4A1.5 1.5 0 012.5 11V5z" stroke="currentColor" strokeWidth="1.4"/><path d="M9.5 8h4" stroke="currentColor" strokeWidth="1.4"/><circle cx="10.5" cy="8" r=".9" fill="currentColor"/></svg>,
};
const windowIcon = (id: string) => id === 'reclaude_seat' ? icons.wallet : id === 'five_hour' ? icons.clock : id.startsWith('product:') && !id.includes('7-day window') ? icons.sparkle : icons.calendar;
const windowLabel = (t: T, id: string, label: string) => {
  const named = `window.${label}` as Key;
  if (named in zh) return t(named);
  const key = `window.${id.startsWith('product:') ? label : id}` as Key;
  if (key in zh) return t(key);
  const generic = label.match(/^(.*) · 7-day$/);
  if (generic) return `${generic[1]} ${t('window.seven_day')}`;
  const antigravity = label.match(/^(.*) · (?:(.*) )?(Weekly|Five Hour) Limit$/i);
  if (antigravity && (!antigravity[2] || antigravity[2].toLowerCase() === antigravity[1]!.toLowerCase())) {
    return `${antigravity[1]} ${t(antigravity[3]!.toLowerCase() === 'weekly' ? 'window.seven_day' : 'window.five_hour')}`;
  }
  return label;
};
const effortLabel = (t: T, id: string, fallback: string) => { const key = `effort.${id.startsWith('dsh~') ? fallback.toLowerCase() : id}` as Key; return key in zh ? t(key) : fallback; };
const modeLabel = (t: T, id: string, fallback: string) => { const key = `mode.${id}` as Key; return key in zh ? t(key) : fallback; };
/** A DSH permission preset's name: the built-in ones translated, a configured one as the host labels it. */
const nativePresetLabel = (t: T, id: string, fallback: string) => { const key = `preset.${id}` as Key; return key in zh ? t(key) : fallback; };
const configLabel = (t: T, id: string, fallback: string) => id === 'fast' || id === 'fast-mode' ? t('fastMode') : id === 'collaboration_mode' ? t('collaborationMode') : fallback;
const configValueLabel = (t: T, value: string | boolean, fallback?: string) => typeof value === 'boolean' ? t(value ? 'enabled' : 'disabled')
  : value === 'default' ? t('mode.default') : value === 'plan' ? t('mode.plan') : fallback ?? value;
// Copied from the host's PermissionSelect glyphs (dsh-client-ui-primitives SHIELD_OUTLINE_PATH + mode marks) so external
// Harness rows show the same shields as DSH native: check = read-only / plan, pencil = write, exclamation = full access.
const SHIELD = 'M8.20554 0.899994L14.7901 3.36857V7.01026C14.7901 12 11.0466 14.2103 8.20554 15.3C5.36446 14.2103 1.62012 12 1.62012 7.01026V3.36857L8.20554 0.899994Z';
const Shield = ({ kind }: { kind: 'full' | 'check' | 'write' }) => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
  {kind !== 'write' && <path d={SHIELD} stroke="currentColor" strokeWidth="1.31831" strokeLinejoin="round"/>}
  {kind === 'full' && <><path d="M9.10094 4.5V8.75939H7.59888V4.5H9.10094Z" fill="currentColor"/><path d="M9.10094 9.8114V11.5H7.59888V9.8114H9.10094Z" fill="currentColor"/></>}
  {kind === 'check' && <path d="M12.1654 5.7552L8.9447 9.41475C8.73044 9.65816 8.53628 9.8804 8.35774 10.0423C8.1713 10.2114 7.94235 10.3717 7.64016 10.4254C7.48207 10.4535 7.32 10.4552 7.16151 10.4294C6.85843 10.3801 6.62728 10.2223 6.43836 10.0559C6.25752 9.89653 6.06037 9.67732 5.84264 9.43705L4.72925 8.20897L5.63557 7.38707L6.74897 8.61594C6.98603 8.87755 7.12974 9.03533 7.24673 9.13839C7.31033 9.19443 7.34485 9.21476 7.35823 9.22122C7.38068 9.22484 7.40352 9.22515 7.42593 9.22122C7.40522 9.22502 7.42893 9.23294 7.53583 9.136C7.65132 9.03126 7.79316 8.87139 8.02643 8.60638L11.2479 4.94763L12.1654 5.7552Z" fill="currentColor"/>}
  {kind === 'write' && <>
    <path d="M8.08887 0.251709C8.20479 0.23085 8.32486 0.241168 8.43652 0.282959L15.0215 2.75171C15.2787 2.84819 15.4492 3.09414 15.4492 3.3689V7.0105C15.4492 7.10986 15.4441 7.2081 15.4414 7.30542C15.0285 7.07175 14.5905 6.87695 14.1309 6.73022V3.82495L8.20508 1.60327L2.2793 3.82495V7.0105C2.27936 9.7171 3.4745 11.5379 5.02734 12.7947C5.01025 12.9942 5 13.1962 5 13.4001C5.00001 13.7617 5.02722 14.1169 5.08008 14.4636C2.91555 13.0393 0.961014 10.752 0.960938 7.0105V3.3689C0.960938 3.09417 1.13146 2.84821 1.38867 2.75171L7.97461 0.282959L8.08887 0.251709Z" fill="currentColor"/>
    <path d="M11.3525 5.64688V6.85688H5V5.64688H11.3525Z" fill="currentColor"/><path d="M9.5824 8.29376V9.50376H5V8.29376H9.5824Z" fill="currentColor"/>
    <path d="M14.6647 15.6852H10.0338C10.3878 15.3751 10.7567 15.0517 11.0772 14.7706C11.2531 14.6164 11.4144 14.4746 11.5511 14.3547H14.6647V15.6852Z" fill="currentColor"/>
    <path d="M8.14852 14.1308L7.33925 15.4976C7.22458 15.6912 7.42245 15.9194 7.63037 15.8333L9.09785 15.2254L15.0399 10.0719L14.0905 8.97733L8.14852 14.1308Z" fill="currentColor"/>
  </>}
</svg>;
const shieldKind = (id: string, dangerous: boolean) => dangerous || id === 'fullAccess' || id === 'dangerFullAccess' || id === 'agent-full-access' || id === 'bypassPermissions' ? 'full' : id === 'plan' || id === 'readOnly' || id === 'read-only' ? 'check' : 'write';
const compact = (tokens: number) => tokens < 1000 ? String(tokens) : tokens < 1_000_000 ? `${Math.round(tokens / 100) / 10}K` : `${Math.round(tokens / 100_000) / 10}M`;
const clock = (iso: string | null) => {
  if (!iso) return null;
  const date = new Date(iso), now = new Date();
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  return date.toDateString() === now.toDateString() ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
};

/** Closes on outside pointer-down or Escape while `open`, the same one-listener pattern as the host's ContextMeter. */
function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => { if (!(event.target instanceof Node && ref.current?.contains(event.target))) close(); };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointerDown); document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('pointerdown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, [open, close, ref]);
}
/**
 * Keeps a popover within the viewport horizontally (supporting both left- and right-aligned triggers) and caps its
 * height to the available vertical space so menus never clip off mobile screens. `deps` are whatever changes its
 * presence, pane, or content.
 */
function useOnScreen<E extends HTMLElement>(deps: unknown[], align: 'left' | 'right' | 'auto' = 'left') {
  const ref = useRef<E>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    let raf = 0;
    const fit = () => {
      const vw = Math.min(document.documentElement.clientWidth || window.innerWidth, window.visualViewport?.width ?? Infinity);
      const vh = Math.min(document.documentElement.clientHeight || window.innerHeight, window.visualViewport?.height ?? Infinity);
      const margin = 16;
      const rightAligned = align === 'right' || (align === 'auto' && vw > 600);
      const parent = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
      const parentRect = parent?.getBoundingClientRect();
      const originLeft = parent && parentRect ? parentRect.left + parent.clientLeft : 0;
      const originRight = parent && parentRect ? originLeft + parent.clientWidth : vw;
      const rect = node.getBoundingClientRect();
      const naturalLeft = rightAligned ? originRight - rect.width : originLeft;
      const naturalRight = naturalLeft + rect.width;
      let dx = 0;
      if (naturalRight > vw - margin) dx = (vw - margin) - naturalRight;
      if (naturalLeft + dx < margin) dx = margin - naturalLeft;
      const nextLeft = rightAligned ? 'auto' : `${Math.round(dx)}px`;
      const nextRight = rightAligned ? `${Math.round(-dx)}px` : 'auto';
      if (node.style.left !== nextLeft) node.style.left = nextLeft;
      if (node.style.right !== nextRight) node.style.right = nextRight;
      const cs = getComputedStyle(node);
      const opensUpward = cs.bottom !== 'auto' && cs.top === 'auto';
      const opensDownward = cs.top !== 'auto' && cs.bottom === 'auto';
      if (opensUpward) {
        const available = Math.floor(rect.bottom - margin);
        const nextMaxH = available > 0 && available < 360 ? `${Math.max(96, available)}px` : '';
        if (node.style.maxHeight !== nextMaxH) node.style.maxHeight = nextMaxH;
      } else if (opensDownward) {
        const available = Math.floor(vh - rect.top - margin);
        const nextMaxH = available > 0 && available < 360 ? `${Math.max(96, available)}px` : '';
        if (node.style.maxHeight !== nextMaxH) node.style.maxHeight = nextMaxH;
      }
    };
    const scheduleFit = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; fit(); });
    };
    fit();
    window.addEventListener('resize', scheduleFit);
    window.visualViewport?.addEventListener('resize', scheduleFit);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleFit) : null;
    ro?.observe(node);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', scheduleFit);
      window.visualViewport?.removeEventListener('resize', scheduleFit);
      ro?.disconnect();
    };
  }, deps);
  return ref;
}
/**
 * The give a touch list has at its ends, for the `+` panel's rows: wheeling or dragging past the top or bottom of a
 * scrolled menu draws the rows aside with damping — the shell (background, radius, shadow) stays where it is — and
 * springs them back on release. A list that fits never scrolls and gets no give, and `prefers-reduced-motion` skips
 * the effect altogether. `deps` are whatever swaps the rows or closes the panel.
 */
function useRubberBand(deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const shell = ref.current;
    if (!shell || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const give = 44, reach = 132; // px of travel at an endless pull, and the raw pull that nears it
    let pull = 0, wheel = 0, back = 0, from = Number.NaN;
    const rows = () => shell.firstElementChild instanceof HTMLElement ? shell.firstElementChild : null;
    const scrolled = () => shell.scrollHeight > shell.clientHeight + 1;
    // The pull gathers raw pixels and is shown damped, stiffening the further it goes; which side of rest it is on is
    // set by the direction that started it, and unwinding stops at rest instead of crossing to the other side.
    const wind = (delta: number) => {
      const side = pull > 0 ? 1 : pull < 0 ? -1 : delta < 0 ? 1 : -1;
      pull = side > 0 ? Math.min(Math.max(pull - delta, 0), reach) : Math.max(Math.min(pull - delta, 0), -reach);
    };
    const draw = () => {
      const node = rows();
      if (!node) return;
      const drawn = pull && scrolled() ? Math.sign(pull) * give * (1 - 1 / (1 + Math.abs(pull) / give)) : 0;
      node.style.transform = drawn ? `translateY(${drawn.toFixed(2)}px)` : '';
    };
    // A held pull is released on its own: the rows spring home, overshooting a little before they settle.
    const release = () => {
      window.clearTimeout(wheel);
      const node = rows();
      pull = 0;
      if (!node || !node.style.transform) return;
      node.classList.add('hp-menu-back');
      node.style.transform = '';
      node.addEventListener('transitionend', event => { if (event.target === node) node.classList.remove('hp-menu-back'); }, { once: true });
      window.clearTimeout(back);
      back = window.setTimeout(() => node.classList.remove('hp-menu-back'), 400);
    };
    // Taking hold again while the spring still runs starts from where the rows are, not from rest.
    const hold = () => {
      window.clearTimeout(wheel); window.clearTimeout(back);
      const node = rows();
      if (!node) return;
      const drawn = node.classList.contains('hp-menu-back') ? new DOMMatrixReadOnly(getComputedStyle(node).transform).m42 : 0;
      node.classList.remove('hp-menu-back');
      if (drawn) pull = drawn > 0 ? Math.min(give * drawn / (give - drawn), reach) : Math.max(give * drawn / (give + drawn), -reach);
    };
    const onWheel = (event: WheelEvent) => {
      if (!scrolled()) return;
      const top = shell.scrollTop <= 0, end = shell.scrollTop + shell.clientHeight >= shell.scrollHeight - 1;
      const outward = event.deltaY < 0 ? top : event.deltaY > 0 ? end : null;
      if (!pull && !outward) return; // plain scrolling: the list itself moves until an end stops it
      event.preventDefault(); // past an end, or unwinding a pull: the rows give instead
      hold(); wind(event.deltaY); draw();
      wheel = window.setTimeout(release, 150);
    };
    const onTouchStart = (event: TouchEvent) => { from = event.touches[0]?.clientY ?? Number.NaN; };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      // A gesture already in flight when the listeners were re-attached has no start: this move only provides one.
      if (y === undefined || !Number.isFinite(from)) { from = y ?? Number.NaN; return; }
      if (!scrolled()) return;
      const top = shell.scrollTop <= 0, end = shell.scrollTop + shell.clientHeight >= shell.scrollHeight - 1;
      const step = y - from; from = y;
      const outward = step > 0 ? top : step < 0 ? end : null;
      if (!pull && !outward) return; // let the platform scroll the list to its end first
      event.preventDefault();
      hold(); wind(-step); draw();
    };
    const onTouchEnd = () => release();
    shell.addEventListener('wheel', onWheel, { passive: false });
    shell.addEventListener('touchstart', onTouchStart);
    shell.addEventListener('touchmove', onTouchMove, { passive: false });
    shell.addEventListener('touchend', onTouchEnd); shell.addEventListener('touchcancel', onTouchEnd);
    return () => {
      shell.removeEventListener('wheel', onWheel);
      shell.removeEventListener('touchstart', onTouchStart);
      shell.removeEventListener('touchmove', onTouchMove);
      shell.removeEventListener('touchend', onTouchEnd); shell.removeEventListener('touchcancel', onTouchEnd);
      window.clearTimeout(wheel); window.clearTimeout(back);
      const node = rows();
      if (node) { node.classList.remove('hp-menu-back'); node.style.transform = ''; }
    };
  }, deps);
  return ref;
}
function missingModelLabel(harness: string, id: string, catalog: Models | undefined, t: T) {
  if (harness !== 'workbuddy' || id.startsWith('dsh~')) return id;
  return catalog ? t('reselectModel') : t('loading');
}
function ModelStatusIndicator({ status, t }: { status?: ModelStatus; t: T }) {
  if (!status) return null;
  const label = t(`modelStatus.${status.status}`);
  const title = status.updatedAt ? `${label} · ${t('modelStatusUpdated', { value: status.updatedAt })}` : label;
  return <span className="hp-model-status" data-status={status.status} role="img" aria-label={label} title={title} />;
}
function Option({ icon, label, hint, billing, status, selected, disabled, multiple, onClick, title, className, ariaLabel }: { icon?: ReactNode; label: ReactNode; title?: string; className?: string; ariaLabel?: string; hint?: string; billing?: string; status?: ReactNode; selected: boolean; disabled?: boolean; multiple?: boolean; onClick: () => void }) {
  return <button type="button" role={multiple ? 'menuitemcheckbox' : 'menuitemradio'} aria-checked={selected} aria-label={ariaLabel} title={title} className={className ? `hp-option ${className}` : 'hp-option'} disabled={disabled} onClick={onClick}>
    {icon && <span className="hp-option-icon">{icon}</span>}
    <span className="hp-option-copy"><span className="hp-option-heading">{status}<span className="hp-option-name">{label}</span>
      {billing && <span className="hp-option-billing">{billing}</span>}</span>{hint && <span className="hp-option-hint">{hint}</span>}</span>
    <span className="hp-check">{selected ? <Check /> : null}</span>
  </button>;
}
function Cell({ label, value, onClick }: { label: string; value: string; onClick: () => void }) {
  return <button type="button" role="menuitem" className="hp-cell" onClick={onClick}>
    <span className="hp-cell-label">{label}</span><span className="hp-cell-value">{value}</span><span className="hp-cell-chevron"><ChevronRight /></span>
  </button>;
}

/**
 * Polls `load` while mounted: immediately, on every dependency change, and every `everyMs`. A reading shows only while
 * `identity` — whose reading it is, a subset of `deps` — is unchanged; any other dependency just re-reads it.
 */
function usePolled<V>(load: () => Promise<V>, everyMs: number, deps: unknown[], identity: unknown[] = deps): V | undefined {
  const [state, setState] = useState<{ identity: unknown[]; value: V }>();
  useEffect(() => {
    let live = true;
    const tick = () => { void load().then(next => { if (live) setState({ identity, value: next }); }).catch(() => {}); };
    tick();
    const timer = setInterval(tick, everyMs);
    return () => { live = false; clearInterval(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state && state.identity.length === identity.length && state.identity.every((entry, index) => Object.is(entry, identity[index])) ? state.value : undefined;
}

/**
 * Reports an external Harness session as on screen while the page is visible, so the host keeps its process open; a
 * hidden or closed page just stops reporting and the host reclaims the process after its idle window.
 */
function useViewing(viewing: Injected['viewing'], sessionId: string, external: boolean): void {
  useEffect(() => {
    if (!external) return;
    const tick = () => { if (document.visibilityState === 'visible') void viewing(sessionId).catch(() => {}); };
    tick();
    const timer = setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [viewing, sessionId, external]);
}

/**
 * The session's routed model provider, re-read whenever the host's directory publishes a new selection. It stays null
 * while the host has no directory to read, so quota keeps polling on its interval instead of failing.
 */
function useModelRoute(modelProvider: Injected['modelProvider'], sessionId: string): string | null {
  const handle = modelProvider(sessionId);
  const subscribe = useCallback((onChange: () => void) => handle?.subscribe(onChange) ?? (() => {}), [handle]);
  const getSnapshot = useCallback(() => `${handle?.get() ?? ''}\0${handle?.model?.() ?? ''}`, [handle]);
  // A third, server-side reader keeps the seat renderable outside a browser (where no host directory exists).
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type Target = Exclude<State['harness'], 'dsh'>;
/** Model / thinking picked per dispatched Harness. */
type Picks = Partial<Record<Target, { model?: string; thinking?: string }>>;
/**
 * Whether the Host keeps this config form process-local. Hosts before browser preferences moved into the Host settings
 * document mark that form with `mode: 'memory'`; newer Hosts persist preferences for every authenticated browser and
 * dropped the field, so it is read defensively and an absent field means the Host serves the shared form.
 */
const processLocalForm = (form: ConfigForm<Settings>): boolean =>
  (form.getSnapshot() as { mode?: string }).mode === 'memory';
/**
 * A snapshot built by the plugin's own RPC fallback. Older Host types require the `mode` marker, newer ones omit it from
 * `ConfigFormSnapshot`; the intersection and the cast keep both typechecks happy while the runtime snapshot stays the
 * plain shape every reader uses (`mode` is only meaningful on a Host form, which `processLocalForm` reads).
 */
type LocalSnapshot = ConfigFormSnapshot<Settings> & { mode?: string };
const localSnapshot = (value: Omit<LocalSnapshot, 'mode'>): LocalSnapshot => value as LocalSnapshot;
/**
 * The settings form of a page the Host keeps process-local (a legacy remote browser, `mode: 'memory'`): the same reads
 * and revision-fenced writes, through this plugin's own RPC. Writes run one at a time, each fenced by the revision the
 * previous one produced; a refused write re-reads the Host and reports false.
 */
function remoteSettingsForm(api: Pick<Api, 'readSettings' | 'updateSettings'>): ConfigForm<Settings> & { load(): Promise<void> } {
  let snapshot: LocalSnapshot = localSnapshot({ status: 'loading', value: undefined, base: undefined, user: undefined, revision: undefined, writable: false });
  const listeners = new Set<() => void>();
  let tail: Promise<unknown> = Promise.resolve();
  const publish = (view: SettingsView) => {
    snapshot = view ? localSnapshot({ status: 'ready', value: view.value as Settings, base: undefined, user: view.user, revision: view.revision, writable: view.writable })
      : { ...snapshot, status: 'unavailable', writable: false };
    for (const listener of listeners) listener();
  };
  const load = async () => publish(await value(api.readSettings({})));
  const mutate: ConfigForm<Settings>['mutate'] = (ops, expectedRevision) => {
    const task = tail.then(async () => {
      const view = await value(api.updateSettings({ ops: ops as z.input<typeof updateSettingsRequest>['ops'], revision: expectedRevision ?? snapshot.revision }));
      if (view) publish(view); else await load();
      return !!view;
    });
    tail = task.catch(() => {});
    return task;
  };
  return {
    load, mutate, getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: (field, next) => mutate([{ op: 'set', path: [field], value: next as never }]),
    unset: field => mutate([{ op: 'unset', path: [field] }]),
  };
}
const ALL_HARNESSES: readonly State['harness'][] = ['dsh', 'codex', 'claude-code', 'antigravity', 'pi', 'opencode', 'workbuddy', 'devin'];
const BUILTIN_HARNESS_META: readonly HarnessMeta[] = [
  { id: 'dsh', label: 'DSH 原生', kind: 'dsh' },
  { id: 'codex', label: 'Codex', kind: 'codex' },
  { id: 'claude-code', label: 'Claude Code', kind: 'claude-code' },
  { id: 'antigravity', label: 'Antigravity', kind: 'antigravity' },
  { id: 'pi', label: 'Pi', kind: 'pi' },
  { id: 'opencode', label: 'OpenCode', kind: 'opencode' },
  { id: 'workbuddy', label: 'WorkBuddy', kind: 'workbuddy' },
  { id: 'devin', label: 'Devin', kind: 'devin' },
];
let knownHarnessCatalog: readonly HarnessMeta[] = BUILTIN_HARNESS_META;
let knownHarnessMeta = new Map<string, HarnessMeta>(BUILTIN_HARNESS_META.map(item => [item.id, item]));
const catalogListeners = new Set<() => void>();
function setKnownHarnessCatalog(next?: readonly HarnessMeta[]) {
  if (!next?.length) return;
  if (knownHarnessCatalog.length === next.length && knownHarnessCatalog.every((item, index) => item.id === next[index]?.id && item.label === next[index]?.label && item.kind === next[index]?.kind)) return;
  knownHarnessCatalog = [...next];
  knownHarnessMeta = new Map(BUILTIN_HARNESS_META.map(item => [item.id, item]));
  for (const item of next) knownHarnessMeta.set(item.id, item);
  for (const listener of catalogListeners) listener();
}
const subscribeHarnessCatalog = (listener: () => void) => { catalogListeners.add(listener); return () => { catalogListeners.delete(listener); }; };
const currentHarnessCatalog = (): readonly HarnessMeta[] => knownHarnessCatalog;
const useHarnessCatalog = () => useSyncExternalStore(subscribeHarnessCatalog, currentHarnessCatalog, currentHarnessCatalog);
let sidebarAgentBoardEnabled = false;
const sidebarAgentBoardListeners = new Set<() => void>();
function setSidebarAgentBoardEnabled(next: boolean) {
  if (sidebarAgentBoardEnabled === next) return;
  sidebarAgentBoardEnabled = next;
  for (const listener of sidebarAgentBoardListeners) listener();
}
const subscribeSidebarAgentBoard = (listener: () => void) => {
  sidebarAgentBoardListeners.add(listener);
  return () => { sidebarAgentBoardListeners.delete(listener); };
};
const currentSidebarAgentBoard = (): boolean => sidebarAgentBoardEnabled;
const harnessKind = (id: string): HarnessMeta['kind'] | undefined => knownHarnessMeta.get(id)?.kind ?? (id === 'dsh' ? 'dsh' : (BUILTIN_EXTERNAL_HARNESSES as readonly string[]).includes(id) ? id as HarnessMeta['kind'] : undefined);
function permissionMenu(t: T, harness: string, modes: Models['permissionModes']) {
  const kind = harnessKind(harness);
  const name = (id: string, fallback: string) => {
    if (harness === 'dsh') return nativePresetLabel(t, id, fallback);
    if (harness === 'antigravity' && id === 'bypassPermissions') return t('mode.skipApprovals');
    if (id === 'default' && (kind === 'pi' || isFullAccessOnly(kind))) return t('mode.agent-full-access');
    if (kind === 'workbuddy' && `wb.${id}` in zh) return t(`wb.${id}` as Key);
    const key = `codex.${id}` as Key;
    return kind === 'codex' && key in zh ? t(key) : modeLabel(t, id, fallback);
  };
  const hint = (id: string) => {
    if (harness === 'antigravity' && id === 'bypassPermissions') return t('mode.skipApprovals.hint');
    const key = `codex.${id}.hint` as Key;
    return kind === 'codex' && key in zh ? t(key) : undefined;
  };
  // Keep read-only in the catalog for existing sessions and discussions, outside the picker.
  const choices = kind === 'codex' ? modes.filter(mode => mode.id !== 'read-only') : modes;
  return { name, hint, choices };
}

const harnessLabel = (id: string, t: T): string => {
  const label = knownHarnessMeta.get(id)?.label;
  // DSH native's default name follows the UI language; a user's rename shows as written.
  return id === 'dsh' && (!label || label === BUILTIN_HARNESS_META[0]!.label) ? t('native') : label ?? id;
};
let knownAvailableHarnesses: readonly State['harness'][] | undefined;
const availableListeners = new Set<() => void>();
function setKnownAvailableHarnesses(next?: readonly State['harness'][]) {
  if (!next?.length) return;
  if (knownAvailableHarnesses && knownAvailableHarnesses.length === next.length && knownAvailableHarnesses.every((item, index) => item === next[index])) return;
  knownAvailableHarnesses = [...next];
  for (const listener of availableListeners) listener();
}
const subscribeAvailableHarnesses = (listener: () => void) => { availableListeners.add(listener); return () => { availableListeners.delete(listener); }; };
const currentAvailableHarnesses = (): readonly State['harness'][] => knownAvailableHarnesses ?? ALL_HARNESSES;
const useAvailableHarnesses = () => useSyncExternalStore(subscribeAvailableHarnesses, currentAvailableHarnesses, currentAvailableHarnesses);
const refreshAvailable = (remote: Api) => {
  if (typeof remote.availableHarnesses === 'function') void value(remote.availableHarnesses({})).then(next => setKnownAvailableHarnesses(next), () => {});
  if (typeof remote.harnessCatalog === 'function') void value(remote.harnessCatalog({})).then(next => setKnownHarnessCatalog(next), () => {});
};
/**
 * "model · effort · permission" field for one Harness setting (its row names the Harness), with the seat's two-level menu.
 * `unset` names what an unset field follows; without it, an unset field is the catalog's default, named beside it and called
 * `defaultLabel` (a Harness mode may itself be called "Default").
 */
function DispatchPick({ harness, pick, load, disabled, onChange, unset, defaultLabel, permission, t }: { harness: State['harness']; pick: NonNullable<Picks[Target]>; load?: (harness: State['harness']) => Promise<Models>; disabled: boolean; unset?: string; defaultLabel?: string;
  onChange: (pick: NonNullable<Picks[Target]>) => void; permission?: { value?: string; select: (id?: string) => void }; t: T }) {
  useHarnessCatalog();
  const [open, setOpen] = useState(false);
  const [pane, setPane] = useState<'root' | 'model' | 'effort' | 'permission'>('root');
  const [catalog, setCatalog] = useState<Models>();
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => { setOpen(false); setPane('root'); }, []);
  useDismiss(open, close, root);
  // Read on first open, or at once for a picked model so its name shows instead of its id; a failed read is shown with a retry.
  useEffect(() => {
    if ((!open && !pick.model && !permission?.value) || catalog || !load) return;
    let live = true;
    void load(harness).then(next => { if (live) setCatalog(next); }, error => { if (live) setCatalog({ models: [], defaultModel: null, thinkingOptions: [],
      defaultThinkingOptionId: null, permissionModes: [], defaultPermissionModeId: null, configOptions: [], error: error instanceof Error ? error.message : String(error) }); });
    return () => { live = false; };
  }, [open, catalog, load, harness]);
  const name = harnessLabel(harness, t);
  const model = catalog?.models.find(entry => entry.id === pick.model);
  const defaultWord = defaultLabel ?? t('pickDefault');
  const modelLabel = pick.model ? model?.label ?? missingModelLabel(harness, pick.model, catalog, t) : unset ?? defaultWord;
  // Without a pick the session starts on the catalog's default, so its thinking levels and default level are the ones offered.
  const effective = model ?? catalog?.models.find(entry => entry.id === catalog.defaultModel?.id);
  const efforts = (catalog?.thinkingOptions ?? []).filter(option => !effective?.thinkingOptionIds || effective.thinkingOptionIds.includes(option.id));
  const effortText = pick.thinking ? effortLabel(t, pick.thinking, catalog?.thinkingOptions.find(option => option.id === pick.thinking)?.label ?? pick.thinking) : undefined;
  const defaultModel = catalog?.defaultModel?.label;
  const defaultEffort = efforts.find(option => option.id === catalog?.defaultThinkingOptionId);
  const defaultEffortText = defaultEffort && effortLabel(t, defaultEffort.id, defaultEffort.label);
  const withDefault = (value?: string) => unset ?? (value ? `${defaultWord} · ${value}` : defaultWord);
  const choose = (next: NonNullable<Picks[Target]>) => { onChange(next); close(); };
  // A Harness offering one mode (full access only) or none has no permission to pick.
  const modes = catalog?.permissionModes ?? [];
  const offersPermission = !!permission && (!catalog || modes.length > 1 || !!permission.value);
  const { name: permissionName, choices } = permissionMenu(t, harness, modes);
  const permissionText = permission?.value ? permissionName(permission.value, modes.find(mode => mode.id === permission.value)?.label ?? permission.value) : undefined;
  const defaultMode = modes.find(mode => mode.id === catalog?.defaultPermissionModeId);
  const defaultPermissionText = defaultMode && permissionName(defaultMode.id, defaultMode.label);
  const menu = useOnScreen<HTMLDivElement>([open, pane, catalog], 'left');
  return <div ref={root} className="hp-anchor">
    <button type="button" className="hp-chip" aria-label={t('pickModel', { harness: name })} aria-haspopup="menu" aria-expanded={open}
      title={`${name} · ${modelLabel}${effortText ? ` · ${effortText}` : ''}${permissionText ? ` · ${permissionText}` : ''}`} disabled={disabled} onClick={() => { if (open) close(); else setOpen(true); }}>
      <span className="hp-chip-label">{modelLabel}</span>
      {effortText && <span className="hp-chip-effort">· {effortText}</span>}
      {permissionText && <span className="hp-chip-effort">· {permissionText}</span>}
      <Chevron open={open} />
    </button>
    {open && <div ref={menu} className="hp-menu hp-menu-left" role="menu" aria-label={t('pickModel', { harness: name })} aria-busy={!catalog}>
      {pane === 'root' && <>
        <Cell label={t('menuModel')} value={pick.model ? modelLabel : withDefault(defaultModel)} onClick={() => setPane('model')} />
        {(!catalog || efforts.length > 0) && <Cell label={t('menuEffort')} value={effortText ?? withDefault(defaultEffortText)} onClick={() => setPane('effort')} />}
        {offersPermission && <Cell label={t('menuPermission')} value={permissionText ?? withDefault(defaultPermissionText)} onClick={() => setPane('permission')} />}
      </>}
      {pane !== 'root' && <>
        <button type="button" role="menuitem" className="hp-cell" onClick={() => setPane('root')}><span className="hp-cell-back"><Back /></span><span className="hp-cell-label">{t(pane === 'model' ? 'menuModel' : pane === 'effort' ? 'menuEffort' : 'menuPermission')}</span></button>
        <div className="hp-separator" />
        {!catalog && <div className="hp-empty">{t('loading')}</div>}
        {catalog?.error && <div className="hp-error"><span>{catalog.error}</span><button type="button" className="hp-retry" onClick={() => setCatalog(undefined)}>{t('retry')}</button></div>}
      </>}
      {pane === 'model' && catalog && !catalog.error && <>
        <Option label={unset ?? defaultWord} hint={unset ? undefined : defaultModel} selected={!pick.model} onClick={() => choose({ ...pick, model: undefined })} />
        {catalog.models.map(entry => <Option key={entry.id} label={entry.label} hint={!['ducc', 'ducx'].includes(harness) && entry.resolved && entry.resolved !== entry.label ? entry.resolved : undefined} selected={entry.id === pick.model}
          status={<ModelStatusIndicator status={entry.modelStatus} t={t} />}
          billing={entry.billingLabel ?? (entry.billingMultiplier != null ? t('billingMultiplier', { value: `${entry.billingMultiplier}×` }) : undefined)}
          // A thinking level the newly picked model lacks is dropped rather than sent and rejected.
          onClick={() => choose({ model: entry.id, thinking: pick.thinking && (!entry.thinkingOptionIds || entry.thinkingOptionIds.includes(pick.thinking)) ? pick.thinking : undefined })} />)}
      </>}
      {pane === 'effort' && catalog && !catalog.error && <>
        <Option label={unset ?? defaultWord} hint={unset ? undefined : defaultEffortText} selected={!pick.thinking} onClick={() => choose({ ...pick, thinking: undefined })} />
        {efforts.map(option => <Option key={option.id} label={effortLabel(t, option.id, option.label)} selected={option.id === pick.thinking} onClick={() => choose({ ...pick, thinking: option.id })} />)}
      </>}
      {pane === 'permission' && permission && catalog && !catalog.error && <>
        <Option label={unset ?? defaultWord} hint={unset ? undefined : defaultPermissionText} selected={!permission.value} onClick={() => { permission.select(undefined); close(); }} />
        {choices.map(mode => <Option key={mode.id} icon={<Shield kind={shieldKind(mode.id, mode.dangerous)} />} label={permissionName(mode.id, mode.label)} selected={mode.id === permission.value}
          onClick={() => { permission.select(mode.id); close(); }} />)}
      </>}
    </div>}
  </div>;
}
/**
 * One row per Harness, shaped like the built-in list: its dispatch pick (an unset field follows the Harness's own config) and
 * whether a Lead may dispatch it at all. Switching off keeps the pick for when it is switched back on.
 */
function DispatchModelEditor({ available, value, permissions, load, disabled, onChange, onPermissionChange, t }: { available: readonly State['harness'][]; value: NonNullable<Settings['dispatchModels']>;
  permissions: NonNullable<Settings['dispatchPermissions']>; load?: (harness: State['harness']) => Promise<Models>; disabled: boolean; onChange: (next: NonNullable<Settings['dispatchModels']>) => void;
  onPermissionChange: (next: NonNullable<Settings['dispatchPermissions']>) => void; t: T }) {
  useHarnessCatalog();
  return <div className="hp-set-builtins hp-dispatch">{available.map(harness => {
    const entry = value[harness];
    const { disabled: off, ...picked } = entry ?? {};
    const pick = { ...(picked.model ? { model: picked.model } : {}), ...(picked.thinking ? { thinking: picked.thinking } : {}) };
    const { [harness]: _, ...rest } = value;
    // An entry holding nothing is left out, so an unset row leaves no trace in the profile.
    const save = (next: { model?: string; thinking?: string; disabled?: boolean }) => {
      const kept = { ...(next.model ? { model: next.model } : {}), ...(next.thinking ? { thinking: next.thinking } : {}), ...(next.disabled ? { disabled: true } : {}) };
      onChange(Object.keys(kept).length ? { ...rest, [harness]: kept } : rest);
    };
    const name = harnessLabel(harness, t), kind = harnessKind(harness);
    return <div key={harness} className="hp-set-builtin">
      <span className="hp-set-builtin-id" title={harness}><span className="hp-set-dot" style={{ background: kind ? logos[kind].color : undefined }} aria-hidden /><span className="hp-set-builtin-name">{name}</span></span>
      <span className="hp-set-builtin-edit">
        <DispatchPick harness={harness} pick={pick} load={load} disabled={disabled || !!off} t={t} unset={t('pickHarness')}
          permission={{ value: permissions[harness], select: id => { const { [harness]: _, ...others } = permissions; onPermissionChange(id ? { ...others, [harness]: id } : others); } }}
          onChange={next => save({ ...next, ...(off ? { disabled: true } : {}) })} />
        <Toggle checked={!off} label={t('dispatchEnabled', { name })} disabled={disabled} onChange={on => save({ ...pick, ...(on ? {} : { disabled: true }) })} />
      </span>
    </div>;
  })}</div>;
}
/** Rows for directories linked to one session alone, named after their last folder. */
const customProjects = (paths: string[]): Project[] => paths.map(path => ({ id: `path:${path}`, title: path.split(/[\\/]/u).filter(Boolean).pop() ?? path, path, current: false, linked: true, custom: true }));
/**
 * The rows a session can link: every registered project but its own, marked when linked, then the directories picked for
 * this session alone. A host on the previous build (mid-reload) reports neither kind of link.
 */
const linkable = (linked: string[] | undefined, list: Workspaces, paths: string[] = []): Project[] => {
  const projects = list.filter(workspace => !workspace.current).map(workspace => ({ ...workspace, linked: (linked ?? []).includes(workspace.id) }));
  return [...projects, ...customProjects(paths.filter(path => !list.some(workspace => workspace.path === path)))];
};
/**
 * Tapping `+` makes the Host focus the draft editor for its menu, which raises the on-screen keyboard. This follows
 * whether the focused text field got its caret from the user — a tap inside it, or the keyboard — rather than from a
 * tap on another control; `putAway` blurs a field a touch on another control focused, and leaves the user's own alone.
 */
function trackTyping() {
  let typed = false, touched: EventTarget | null = null, touch = false;
  const editable = (target: EventTarget | null): target is HTMLElement => target instanceof HTMLElement && (target.isContentEditable || target.matches('input,textarea'));
  const onPointerDown = (event: PointerEvent) => { touched = event.target; touch = event.pointerType === 'touch'; };
  const onFocusIn = (event: FocusEvent) => { typed = editable(event.target) && (!(touched instanceof Node) || event.target.contains(touched)); };
  const onKeyDown = () => { touched = null; };
  document.addEventListener('pointerdown', onPointerDown, true); document.addEventListener('focusin', onFocusIn, true); document.addEventListener('keydown', onKeyDown, true);
  return {
    stop: () => { document.removeEventListener('pointerdown', onPointerDown, true); document.removeEventListener('focusin', onFocusIn, true); document.removeEventListener('keydown', onKeyDown, true); },
    putAway: () => { if (touch && !typed && editable(document.activeElement)) document.activeElement.blur(); },
  };
}
/** Where a project lives, short enough for a phone: `~` for the home directory, and without a folder named like the project itself. */
const shortPath = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/u, '~');
function projectPlace({ title, path }: { title: string; path: string }): string {
  const short = shortPath(path);
  return short.endsWith(`/${title}`) ? short.slice(0, -title.length - 1) || '/' : short;
}
/** Sessions whose linked-projects panel is open; the `+` menu row opens it. */
const linkPanels = new Set<string>(), linkPanelListeners = new Set<() => void>();
const subscribeLinkPanel = (listener: () => void) => { linkPanelListeners.add(listener); return () => { linkPanelListeners.delete(listener); }; };
function setLinkPanel(sessionId: string, open: boolean) {
  if (open) linkPanels.add(sessionId); else linkPanels.delete(sessionId);
  for (const listener of linkPanelListeners) listener();
}
/**
 * The other projects this session's Harness may also work in, above the composer card where the Host's own select popup
 * opens. That popup always focuses its search field, which raises the on-screen keyboard; this panel has no text field
 * and takes no focus. Each toggle is saved at once and applies from the next turn; the panel stays open for more.
 *
 * "Choose another folder" walks the Host's folders a level at a time and links one to this session alone. The Host's
 * own directory browser is not used: on a loopback-bound desktop it is the OS chooser, on the computer's screen.
 */
export function LinkedProjectsPanel({ sessionId, projects, linkProjects, directories, t }: LinkPanelProps) {
  const open = useSyncExternalStore(subscribeLinkPanel, () => linkPanels.has(sessionId), () => false);
  const [list, setList] = useState<Project[] | { error: string }>();
  // Browsing folders: the level asked for, then its listing or the reason it could not be read. Absent on the project list.
  const [folder, setFolder] = useState<{ path?: string; listing?: Directories; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The rows sit in one body so their ends can give (`useRubberBand`); a folder swap or a re-read resets any pull.
  const root = useRubberBand([open, folder === undefined, folder?.listing?.path, list]);
  const reads = useRef(0);
  const close = useCallback(() => setLinkPanel(sessionId, false), [sessionId]);
  useDismiss(open, close, root);
  // Read on every open: projects are added and removed outside this panel.
  useEffect(() => {
    if (!open) { setList(undefined); setFolder(undefined); setError(undefined); return; }
    if (list) return;
    let live = true;
    // Linked projects lead a long list; a toggle leaves the order alone, so rows do not jump under the finger.
    void projects(sessionId).then(next => { if (live) setList([...next].sort((a, b) => Number(b.linked) - Number(a.linked))); }, cause => { if (live) setList({ error: cause instanceof Error ? cause.message : String(cause) }); });
    return () => { live = false; };
  }, [open, list, projects, sessionId]);
  // A refusal shows above the rows; in a scrolled list it is brought into view. Each folder level starts at its top.
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) alert.current?.scrollIntoView({ block: 'nearest' }); }, [error]);
  useEffect(() => { root.current?.scrollTo(0, 0); }, [folder?.listing?.path, folder === undefined]);
  if (!open) return null;
  const rows = list && !('error' in list) ? list : [];
  // The whole set is sent, built from the listed rows, so a link to a project the Host no longer has is dropped.
  async function save(next: Project[], added: string[] = []): Promise<boolean> {
    setBusy(true); setError(undefined);
    try {
      const picked = next.filter(row => row.linked);
      const state = await linkProjects(sessionId, picked.filter(row => !row.custom).map(row => row.id), [...picked.filter(row => row.custom).map(row => row.path), ...added]);
      const linked = state.linked ?? [], paths = state.linkedPaths ?? [];
      // A picked folder that is a registered project comes back as that project; any other becomes a row of its own.
      setList([...rows.map(row => ({ ...row, linked: row.custom ? paths.includes(row.path) : linked.includes(row.id) })),
        ...customProjects(paths.filter(path => !rows.some(row => row.path === path)))]);
      return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return false; }
    finally { setBusy(false); }
  }
  const toggle = (id: string) => save(rows.map(row => row.id === id ? { ...row, linked: !row.linked } : row));
  function browse(path?: string) {
    const read = ++reads.current;
    setError(undefined); setFolder({ ...(path ? { path } : {}) });
    void directories(sessionId, path).then(listing => { if (reads.current === read) setFolder({ path: listing.path, listing }); },
      cause => { if (reads.current === read) setFolder({ ...(path ? { path } : {}), error: cause instanceof Error ? cause.message : String(cause) }); });
  }
  const folderRow = (path: string, label: string, hint?: string) => <button key={path} type="button" role="menuitem" className="hp-option" disabled={busy} onClick={() => browse(path)}>
    <span className="hp-option-icon"><FolderIcon /></span>
    <span className="hp-option-copy"><span className="hp-option-name">{label}</span>{hint && <span className="hp-option-hint">{hint}</span>}</span>
    <span className="hp-cell-chevron"><ChevronRight /></span>
  </button>;
  const listing = folder?.listing;
  return <div ref={root} className="hp-menu hp-menu-left" role="menu" aria-label={t('pickLinked')} aria-busy={!list || busy || (!!folder && !listing && !folder.error)}>
    <div className="hp-menu-body">
      {folder ? <>
        <button type="button" role="menuitem" className="hp-cell" onClick={() => { reads.current++; setFolder(undefined); setError(undefined); }}><span className="hp-cell-back"><Back /></span><span className="hp-cell-label">{t('linked')}</span></button>
        <div className="hp-separator" />
        {error && <div ref={alert} className="hp-error" role="alert"><span>{error}</span></div>}
        {folder.error && <div className="hp-error" role="alert"><span>{folder.error}</span><button type="button" className="hp-retry" onClick={() => browse(folder.path)}>{t('retry')}</button></div>}
        {!listing && !folder.error && <div className="hp-empty">{t('loading')}</div>}
        {listing && <>
          <button type="button" role="menuitem" className="hp-option" disabled={busy} onClick={() => void save(rows, [listing.path]).then(saved => { if (saved) setFolder(undefined); })}>
            <span className="hp-option-icon"><LinkIcon /></span>
            <span className="hp-option-copy"><span className="hp-option-name">{t('linkHere')}</span><span className="hp-option-hint">{shortPath(listing.path)}</span></span>
          </button>
          <div className="hp-separator" />
          {listing.parent !== null && folderRow(listing.parent, t('linkUp'), shortPath(listing.parent))}
          {listing.entries.map(entry => folderRow(entry.path, entry.name))}
          {!listing.entries.length && <div className="hp-empty">{t('linkNoFolders')}</div>}
          {listing.truncated && <div className="hp-empty">{t('linkTruncated')}</div>}
        </>}
      </> : <>
        {!list && <div className="hp-empty">{t('loading')}</div>}
        {list && 'error' in list && <div className="hp-error"><span>{list.error}</span><button type="button" className="hp-retry" onClick={() => setList(undefined)}>{t('retry')}</button></div>}
        {list && !('error' in list) && !rows.length && <div className="hp-empty">{t('linkedNone')}</div>}
        {error && <div ref={alert} className="hp-error" role="alert"><span>{error}</span></div>}
        {rows.map(row => <Option key={row.id} multiple label={row.title} hint={projectPlace(row)} selected={row.linked} disabled={busy} onClick={() => void toggle(row.id)} />)}
        {list && !('error' in list) && <>
          <div className="hp-separator" />
          <button type="button" role="menuitem" className="hp-cell" disabled={busy} onClick={() => browse()}>
            <span className="hp-option-icon"><FolderIcon /></span><span className="hp-cell-label">{t('linkBrowse')}</span><span className="hp-cell-value" /><span className="hp-cell-chevron"><ChevronRight /></span>
          </button>
        </>}
      </>}
    </div>
  </div>;
}
const RADIUS = 5.5, CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function NativeModelLabel({ sessionId, provider, model, placement, readQuota, resolveText, t }:
  PropsRuntime<'conversation.input.model.label'> & PropsLocale<'harness'> & InjectFace<{
    readQuota: (id: string, provider: string) => Promise<Quota>;
    resolveText: (text: NonNullable<PropsRuntime<'conversation.input.model.label'>['model']['badge']>['text']) => string;
  }>) {
  const quota = usePolled<Quota>(() => provider.id === 'baidu-oneapi' ? readQuota(sessionId, provider.id) : Promise.resolve(null),
    60_000, [sessionId, provider.id]);
  const multiplier = placement !== 'trigger' && quota && 'multipliers' in quota ? quota.multipliers?.[model.id] : undefined;
  const status = placement !== 'trigger' && provider.id === 'baidu-oneapi'
    ? (quota && 'modelStatuses' in quota ? quota.modelStatuses?.[model.id] : undefined) ?? { status: 'gray' as const }
    : undefined;
  const badge = model.badge && <Tag tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag>;
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
    {placement === 'trigger' && badge}
    <ModelStatusIndicator status={status} t={t} />
    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{model.name}</span>
    {placement !== 'trigger' && badge}
    {multiplier != null && <span className="hp-option-billing" style={{ flexShrink: 0 }}>{t('billingMultiplier', { value: `${multiplier}×` })}</span>}
  </span>;
}

// ---- quota chip: five-hour remaining capacity (or the balance), with all windows in the panel ----
/** Classify consumed capacity: quota remaining <=30% / <=10%, context used >=70% / >=90%. */
const tier = (percent: number) => percent >= 90 ? ' hp-danger' : percent >= 70 ? ' hp-warn' : '';
const creditFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const balanceFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
// Intl accepts decimal strings directly, preserving precision when rounding the display.
const balanceText = (value: string) => balanceFormat.format(value as `${number}`);
function QuotaChip({ quota, t }: { quota: Quota | undefined; t: T }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  const popover = useOnScreen<HTMLDivElement>([open, quota?.kind]);
  if (!quota) return null;
  const rates = quota.kind === 'multipliers' || quota.kind === 'balance' ? quota : undefined;
  const selectedModel = rates?.selectedModel;
  const multiplier = selectedModel ? rates?.multipliers?.[selectedModel] : undefined;
  const status = selectedModel ? rates?.modelStatuses?.[selectedModel] ?? (quota.source === 'baidu-oneapi' ? { status: 'gray' as const } : undefined) : undefined;
  let trigger: ReactNode, panel: ReactNode, level = '';
  if (quota.kind === 'multipliers') {
    // Rates alone say nothing about a model the gateway does not price.
    if (multiplier == null) return null;
    trigger = <>{icons.wallet}<span>{t('modelRates')}</span></>;
  } else if (quota.kind === 'credits') {
    const remaining = quota.remaining === null ? t('unlimitedCredits') : t('creditUnit', { value: creditFormat.format(quota.remaining) });
    const reset = clock(quota.resetsAt);
    trigger = <>{icons.wallet}<span>{remaining}</span></>;
    panel = <>
      <div className="hp-panel-head"><span className="hp-panel-icon">{icons.wallet}</span><span className="hp-panel-title">{t('creditBalance')}</span><span className="hp-figure">{remaining}</span></div>
      <dl className="hp-rows">
        {quota.total !== null && <div className="hp-row"><dt>{t('creditTotal')}</dt><dd>{creditFormat.format(quota.total)}</dd></div>}
        <div className="hp-row"><dt>{t('quotaUsed')}</dt><dd>{creditFormat.format(quota.used)}</dd></div>
      </dl>
      {reset && <div className="hp-muted">{t('quotaReset', { time: reset })}</div>}
    </>;
  } else if (quota.kind === 'balance') {
    const total = balanceText(quota.total);
    trigger = <>{icons.wallet}<span><span className="hp-quota-word">{t('balance')} </span>{quota.currency === 'CNY' ? '¥' : '$'}{total}</span></>;
    panel = <>
      <div className="hp-panel-head"><span className="hp-panel-icon">{icons.wallet}</span><span className="hp-panel-title">{t('balanceTotal')}</span><span className="hp-figure">{quota.currency} {total}</span></div>
      <dl className="hp-rows"><div className="hp-row"><dt>{t('balanceTopped')}</dt><dd>{balanceText(quota.toppedUp)}</dd></div><div className="hp-row"><dt>{t('balanceGranted')}</dt><dd>{balanceText(quota.granted)}</dd></div></dl>
    </>;
  } else {
    if (!quota.windows.length) return null;
    const tight = quota.windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
    const shown = quota.windows.find(window => window.id === 'five_hour')
      ?? quota.windows.find(window => !window.id.startsWith('product:')) ?? tight;
    level = tier(shown.usedPercent);
    // Windows read as what is left: the chip and bars shrink toward empty as the quota runs out.
    const left = (percent: number) => Math.max(0, 100 - Math.round(percent));
    trigger = <>
      {windowIcon(shown.id)}
      <span><span className="hp-quota-word">{windowLabel(t, shown.id, shown.label)} </span>{left(shown.usedPercent)}%</span>
      <svg className={`hp-quota-ring${level}`} width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        <circle className="hp-track" cx="7" cy="7" r={RADIUS} />
        <circle className="hp-fill" cx="7" cy="7" r={RADIUS} strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * shown.usedPercent / 100} transform="rotate(-90 7 7)" />
      </svg>
    </>;
    // A dollar-metered window (reclaude's seat) reads in dollars; a whole sum drops its cents, like the reclaude dashboard.
    const usd = (value: number) => `$${Number.isInteger(value) ? value : value.toFixed(2)}`;
    panel = [shown, ...quota.windows.filter(window => window !== shown)].map((window, index) => {
      const reset = clock(window.resetsAt);
      const used = window.amount && (Number.parseFloat(window.amount.used) || 0), limit = window.amount && (Number.parseFloat(window.amount.limit) || 0);
      return <div key={window.id} className={index ? 'hp-section' : undefined}>
        <div className="hp-panel-head"><span className="hp-panel-icon">{windowIcon(window.id)}</span><span className="hp-panel-title">{windowLabel(t, window.id, window.label)}</span>
          <span className={`hp-figure${tier(window.usedPercent)}`}>{t('quotaLeft')} {limit !== undefined ? usd(Math.max(0, limit - used!)) : `${left(window.usedPercent)}%`}</span></div>
        <div className="hp-bar"><span className={`hp-bar-fill${tier(window.usedPercent)}`} style={{ width: `${left(window.usedPercent)}%` }} /></div>
        <div className="hp-row hp-muted"><span>{t('quotaUsed')} {limit !== undefined ? `${usd(used!)} / ${usd(limit)}` : `${Math.min(100, Math.round(window.usedPercent))}%`}</span>{reset && <span>{t('quotaReset', { time: reset })}</span>}</div>
      </div>;
    });
  }
  // External Harness quota is served stale-while-revalidate (a probe spawns a CLI process): it follows turns, not the poll.
  // One line in the panel; a longer plan name ends in an ellipsis, with the whole text on hover.
  const sourceMeta = knownHarnessMeta.get(quota.source);
  const isBuiltinExternal = (BUILTIN_EXTERNAL_HARNESSES as readonly string[]).includes(quota.source);
  const isExternalSource = isBuiltinExternal || Boolean(sourceMeta && sourceMeta.kind !== 'dsh');
  const sourceName = quota.kind === 'credits' ? t('wbDesktop') : !isBuiltinExternal && sourceMeta && sourceMeta.kind !== 'dsh' ? sourceMeta.label : quota.source;
  const foot = t('quotaSource', { source: 'plan' in quota && quota.plan ? `${sourceName} · ${quota.plan}` : sourceName,
    sync: isExternalSource && quota.kind !== 'credits' ? t('sync.turn') : t('sync.poll') });
  return <div ref={root} className="hp-anchor">
    <button type="button" className={`hp-chip${level}`} aria-label={t('quotaAria')} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      {trigger}<Chevron open={open} />
    </button>
    {open && <div ref={popover} className="hp-panel hp-panel-left" role="dialog" aria-label={t('quotaAria')}>
      {panel}
      {selectedModel && multiplier != null && <section>
        <strong>{t('modelRates')}</strong>
        <dl className="hp-rows"><div className="hp-row"><dt style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}><ModelStatusIndicator status={status} t={t} /><span style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{selectedModel}</span></dt><dd>{multiplier}×</dd></div></dl>
      </section>}
      <div className="hp-foot" title={foot}>{foot}</div>
    </div>}
  </div>;
}

// ---- context ring: the host ContextMeter's ring and percentage under the composer, in scarcity colors ----
function ContextRing({ usage, t }: { usage: Usage | undefined; t: T }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const popover = useOnScreen<HTMLDivElement>([open], 'right');
  useDismiss(open, close, root);
  if (!usage || usage.contextUsedTokens === null || !usage.contextWindowTokens) return null;
  const ratio = Math.min(1, usage.contextUsedTokens / usage.contextWindowTokens);
  const percent = Math.round(ratio * 100), level = tier(ratio * 100);
  return <span ref={root} className="hp-anchor">
    <button type="button" className={`hp-ring${level}`} aria-label={`${t('contextUsed')} ${percent}%`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
        <circle className="hp-track" cx="7" cy="7" r={RADIUS} />
        <circle className="hp-fill" cx="7" cy="7" r={RADIUS} strokeDasharray={CIRCUMFERENCE} strokeDashoffset={CIRCUMFERENCE * (1 - ratio)} transform="rotate(-90 7 7)" />
      </svg>
      <span>{percent}%</span>
    </button>
    {open && <div ref={popover} className="hp-panel hp-panel-right" role="dialog" aria-label={t('contextAria')}>
      <div className="hp-panel-head"><span className="hp-muted">{t('contextUsed')}</span><span className={`hp-percent${level}`}>{percent}%</span>
        <span className="hp-figure">{compact(usage.contextUsedTokens)} / {compact(usage.contextWindowTokens)}</span></div>
      <div className="hp-bar hp-bar-context"><span className={`hp-bar-fill hp-bar-messages${level}`} style={{ width: `${percent}%` }} /></div>
      <dl className="hp-rows">
        <div className="hp-row"><dt>{t('contextWindow')}</dt><dd>{compact(usage.contextWindowTokens)}</dd></div>
        {usage.totalTokens !== null && <div className="hp-row"><dt>{t('sessionTotal')}</dt><dd>{compact(usage.totalTokens)} tokens</dd></div>}
      </dl>
    </div>}
  </span>;
}

/** A Harness session's context reading, in the dock slot where DSH native sessions show theirs; DSH sessions read null. */
export function HarnessContext({ sessionId, useSessions, usage, subscribe, t }: ContextDockProps) {
  const running = useSessions(s => s.byId[sessionId]?.running);
  const [reload, setReload] = useState(0);
  useEffect(() => subscribe?.(() => setReload(n => n + 1)), [subscribe]);
  const view = usePolled(() => usage(sessionId), running ? 5_000 : 30_000, [sessionId, running, reload], [sessionId]);
  return <ContextRing usage={view ?? undefined} t={t} />;
}

function SessionRecovery({ sessionId, recover, running, onChange }: {
  sessionId: string; recover: Injected['recover']; running: boolean; onChange: (state: State) => void;
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [detail, setDetail] = useState('');
  const root = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  const popover = useOnScreen<HTMLDivElement>([open]);
  async function act(operation: 'check' | 'unlock') {
    setBusy(true); setDetail('');
    try {
      const state = await recover(sessionId, operation);
      onChange(state); setDetail(state.detail);
    } catch (error) { setDetail(error instanceof Error ? error.message : '操作失败'); }
    finally { setBusy(false); }
  }
  return <span className="hp-anchor" ref={root}>
    <button type="button" className="hp-chip" aria-expanded={open} aria-label="处理未确认请求" onClick={() => setOpen(!open)}>处理未确认请求</button>
    {open && <div ref={popover} className="hp-panel hp-panel-left" role="dialog" aria-label="处理未确认请求">
      <p>上次执行已停止，但结果未确认。先核对原生记录；如仍无法确认，可手动解除暂停，保留原生上下文，不重发上次请求。</p>
      <button disabled={busy || running} onClick={() => void act('check')}>核对原生记录</button>
      <button disabled={busy || running} onClick={() => void act('unlock')}>解除暂停，不重发</button>
      {detail && <p role="status" style={{whiteSpace:'pre-wrap',maxHeight:240,overflow:'auto'}}>{detail}</p>}
    </div>}
  </span>;
}

type ModalSelectOption = {
  value: string; label: string; hint?: string; icon?: ReactNode;
  workspace?: { path: string; name: ReactNode; child: boolean; heading?: string };
};

const WorktreeIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
  <circle cx="6" cy="18" r="2.6" /><circle cx="18" cy="6" r="2.6" /><path d="M6 3v12.4M18 8.6c0 6.2-10.4 2.5-12 7" />
</svg>;

function forkWorkspaceOptions(items: Workspaces, t: T): ModalSelectOption[] {
  const groups = new Map<string, Workspaces>();
  for (const item of items) {
    const key = item.mainPath ?? item.path;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  const current = items.find(item => item.current);
  const first = current?.mainPath ?? current?.path;
  return [...groups].sort(([a], [b]) => Number(b === first) - Number(a === first)).flatMap(([path, group]) => {
    const main = group.find(item => !item.mainPath);
    const project = main?.title ?? path.split(/[\\/]/).pop() ?? path;
    const children = group.filter(item => item.mainPath);
    // Only shorten generated directory titles, never a workspace alias.
    const names = children.map(({ title, path }) => path.split(/[\\/]/).pop() === title ? title.replace(/^(.+)-[a-f0-9]{12}$/iu, '$1') : title);
    const option = (item: Workspaces[number], name: string, heading?: string): ModalSelectOption => {
      const suffix = item.current ? ` (${t('forkDialogCurrent')})` : '';
      return {
        value: item.id, label: (item.mainPath ? `${project} / ${name}` : name) + suffix,
        hint: item.mainPath ? undefined : projectPlace(item),
        workspace: { path: item.path, child: !!item.mainPath, heading,
          name: <>{name}{suffix && <span className="hp-fork-current">{suffix}</span>}</> },
      };
    };
    const rows = main ? [option(main, project)] : [];
    children.forEach((item, index) => {
      let name = names[index];
      if (name !== item.title && names.some((other, i) => i !== index && other === name)) {
        const short = item.title.slice(0, -8);
        name = children.some(other => other !== item && other.title.startsWith(short)) ? item.title : short;
      }
      rows.push(option(item, name, !main && index === 0 ? project : undefined));
    });
    return rows;
  });
}
/** Modal dropdown using the project's `.hp-menu` + `Option` surface, portaled above the modal so long lists never clip. */
function ModalSelect({ value, fallbackLabel, options, label, disabled = false, onChange }: {
  value: string;
  fallbackLabel?: string;
  options: ModalSelectOption[];
  label: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>();
  const workspaceMenu = !!options[0]?.workspace;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const scrolledRef = useRef(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { if (!open) { scrolledRef.current = false; setPos(undefined); } }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) return;
      close();
      // Clicking the modal backdrop while the menu is open should only close the menu, not dismiss the whole dialog.
      if (target instanceof HTMLElement && target.classList.contains('hp-dispatch-backdrop')) {
        let timer = 0;
        const eatClick = (clickEvent: MouseEvent) => {
          window.clearTimeout(timer);
          if (clickEvent.target instanceof HTMLElement && clickEvent.target.classList.contains('hp-dispatch-backdrop')) {
            clickEvent.preventDefault();
            clickEvent.stopPropagation();
          }
        };
        document.addEventListener('click', eatClick, { capture: true, once: true });
        timer = window.setTimeout(() => document.removeEventListener('click', eatClick, true), 400);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, close]);

  useLayoutEffect(() => {
    if (!open) return;
    const GAP = 4, MARGIN = 12, MAX_H = workspaceMenu ? 460 : 320;
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const vh = document.documentElement.clientHeight || window.innerHeight;
      if (rect.bottom < 0 || rect.top > vh) { close(); return; }
      const width = Math.min(Math.max(rect.width, 160), vw - MARGIN * 2);
      const left = Math.min(Math.max(MARGIN, rect.left), Math.max(MARGIN, vw - width - MARGIN));
      const below = vh - rect.bottom - GAP - MARGIN;
      const above = rect.top - GAP - MARGIN;
      const openAbove = below < 200 && above > below;
      const maxHeight = Math.max(100, Math.min(MAX_H, openAbove ? above : below));
      setPos(openAbove
        ? { position: 'fixed', left, width, bottom: vh - rect.top + GAP, top: 'auto', maxHeight }
        : { position: 'fixed', left, width, top: rect.bottom + GAP, bottom: 'auto', maxHeight });
    };
    place();
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      place();
    };
    window.addEventListener('resize', place);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [open, close, workspaceMenu]);

  useLayoutEffect(() => {
    if (!open || !pos || scrolledRef.current) return;
    scrolledRef.current = true;
    menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, pos]);

  const selected = options.find(option => option.value === value);
  const focusItem = (step: number) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)') ?? [])];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length;
    items[next]?.focus();
  };

  return <div className="hp-dispatch-select-wrap">
    <button ref={triggerRef} type="button" className={workspaceMenu ? 'hp-dispatch-select hp-fork-select' : 'hp-dispatch-select'}
      title={selected?.workspace?.path} aria-description={workspaceMenu ? selected?.label : undefined} aria-label={label} aria-haspopup="menu" aria-expanded={open}
      disabled={disabled} onClick={() => setOpen(v => !v)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); }
      }}>
      {selected?.icon && <span className="hp-option-icon">{selected.icon}</span>}
      <span className="hp-dispatch-select-label">{selected?.label ?? fallbackLabel ?? value}</span>
      <Chevron open={open} />
    </button>
    {open && createPortal(<div ref={menuRef} className="hp-menu hp-dispatch-menu" role="menu" aria-label={label} style={pos}
      onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); focusItem(1); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); focusItem(-1); }
        else if (event.key === 'Home') { event.preventDefault(); menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)')?.focus(); }
        else if (event.key === 'End') { event.preventDefault(); const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)'); items?.[items.length - 1]?.focus(); }
      }}>
      {options.map(({ value: id, icon, label, hint, workspace }) => <Fragment key={id}>
        {workspace?.heading && <div className="hp-fork-heading" role="presentation"><FolderIcon />{workspace.heading}</div>}
        <Option icon={workspace ? (workspace.child ? <WorktreeIcon /> : <FolderIcon />) : icon}
          title={workspace?.path} className={workspace && (workspace.child ? 'hp-fork-child' : 'hp-fork-project')}
          label={workspace?.name ?? label} ariaLabel={workspace?.child ? label : undefined} hint={hint} selected={id === value}
          onClick={() => { close(); if (id !== value) onChange(id); }} />
      </Fragment>)}
    </div>, document.body)}
  </div>;
}

export type DispatchConfirmInjected = {
  subscribe(listener: (pending: PendingDispatch) => void): () => void;
  loadModels(harness: State['harness']): Promise<Models>;
  answer(payload: DispatchAnswer): Promise<{ accepted: boolean }>;
};

export type ForkDialogRequest = {
  sessionId: string;
  atSeq: number;
  fallbackForkAt?: (seq: number) => void;
};
export type ForkDialogInjected = {
  subscribe: (listener: (request: ForkDialogRequest | null) => void) => () => void;
  close: () => void;
  loadState: (sessionId: string) => Promise<State>;
  loadWorkspaces: (sessionId: string) => Promise<Workspaces>;
  fork: (request: { sideChat?: boolean; sessionId: string; atSeq: number; workspaceId?: string; scope: 'all' | 'turn'; harness: State['harness'] }) => Promise<{ sessionId: string }>;
  openSession: (sessionId: string) => void;
};

export function ForkDialogOverlay({ subscribe, close, loadState, loadWorkspaces, fork, openSession, t }: PropsLocale<'harness'> & InjectFace<ForkDialogInjected>) {
  const [req, setReq] = useState<ForkDialogRequest | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspaces>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [sideChat, setSideChat] = useState(false);
  const [scope, setScope] = useState<'all' | 'turn'>('all');
  const [harness, setHarness] = useState<State['harness']>('dsh');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => subscribe(next => {
    setReq(next);
    setError('');
    setBusy(false);
    setScope('all');
    setSideChat(false);
    if (!next) {
      setState(null);
      setWorkspaces([]);
      setWorkspaceId('');
      setHarness('dsh');
      setLoading(false);
    }
  }), [subscribe]);

  useEffect(() => {
    if (!req) return;
    let live = true;
    setLoading(true);
    setError('');
    void Promise.all([
      loadState(req.sessionId),
      loadWorkspaces(req.sessionId).catch(() => [] as Workspaces),
    ]).then(([nextState, nextWorkspaces]) => {
      if (!live) return;
      setState(nextState);
      setWorkspaces(nextWorkspaces);
      setWorkspaceId(nextWorkspaces.find(w => w.current)?.id ?? nextWorkspaces[0]?.id ?? '');
      setHarness(nextState.harness);
    }, cause => {
      if (!live) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [req, loadState, loadWorkspaces]);

  useEffect(() => {
    if (!req) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) close(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [req, busy, close]);

  if (!req) return null;
  const currentWorkspaceId = workspaces.find(w => w.current)?.id ?? '';
  const currentHarness = state?.harness ?? 'dsh';
  const selectedWorkspace = workspaces.find(w => w.id === workspaceId);
  const harnessOptions: Array<{ id: State['harness']; label: string; kind: HarnessMeta['kind'] }> = state?.harnessCatalog?.length
    ? state.harnessCatalog.map(item => ({ id: item.id as State['harness'], label: item.label, kind: item.kind }))
    : (state?.availableHarnesses ?? []).map(id => ({ id, label: harnessLabel(id, t), kind: harnessKind(id) ?? 'codex' }));
  // The catalog usually lists DSH native itself; add it only when missing (e.g. hidden in settings).
  if (!harnessOptions.some(item => item.id === 'dsh')) harnessOptions.unshift({ id: 'dsh', label: t('native'), kind: 'dsh' });
  if (currentHarness !== 'dsh' && !harnessOptions.some(item => item.id === currentHarness)) {
    harnessOptions.push({ id: currentHarness, label: harnessLabel(currentHarness, t), kind: harnessKind(currentHarness) ?? 'codex' });
  }

  async function submit() {
    if (!req || busy || loading) return;
    const sameWorkspace = !workspaceId || workspaceId === currentWorkspaceId;
    const unchanged = !sideChat && sameWorkspace && scope === 'all' && harness === currentHarness;
    if (unchanged && req.fallbackForkAt && currentHarness === 'dsh') {
      const { atSeq, fallbackForkAt } = req;
      close();
      fallbackForkAt(atSeq);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await fork({
        sessionId: req.sessionId,
        atSeq: req.atSeq,
        ...(sideChat ? { sideChat } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        scope,
        harness,
      });
      close();
      openSession(result.sessionId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return <div className="hp-dispatch-backdrop" role="presentation" onClick={event => { if (event.target === event.currentTarget && !busy) close(); }}>
    <div className="hp-dispatch-modal" role="dialog" aria-modal="true" aria-label={t('forkDialogTitle')} aria-busy={busy || loading}>
      <div className="hp-dispatch-head">
        <div className="hp-dispatch-title">
          <strong>{t('forkDialogTitle')}</strong>
        </div>
        <button type="button" className="hp-rewind-close" disabled={busy} aria-label={t('editCancel')} onClick={close}>×</button>
      </div>
      {harnessOptions.some(item => ['codex', 'claude-code'].includes(item.id)) && <label className="hp-dispatch-label">
        <input type="checkbox" checked={sideChat} disabled={busy || loading} onChange={event => {
          setSideChat(event.target.checked);
          if (event.target.checked) {
            setWorkspaceId(currentWorkspaceId);
            if (!['codex','claude-code'].includes(harness)) setHarness(harnessOptions.find(item => ['codex','claude-code'].includes(item.id))!.id);
          }
        }} /> {t('sideChat')}
      </label>}
      {!sideChat && workspaces.length > 0 && <div className="hp-dispatch-section">
        <div className="hp-dispatch-field">
          <span className="hp-dispatch-label">{t('forkDialogWorkspace')}</span>
          <ModalSelect label={t('forkDialogWorkspace')} disabled={busy || loading} value={workspaceId}
            options={forkWorkspaceOptions(workspaces, t)}
            onChange={setWorkspaceId} />
        </div>
        {selectedWorkspace && <div className="hp-dispatch-cwd hp-fork-path" title={selectedWorkspace.path}>{shortPath(selectedWorkspace.path)}</div>}
      </div>}
      <div className="hp-dispatch-section">
        <span className="hp-dispatch-label">{t('forkDialogScope')}</span>
        <div className="hp-dispatch-seg" role="group" aria-label={t('forkDialogScope')}>
          <button type="button" disabled={busy || loading} aria-pressed={scope === 'all'} onClick={() => setScope('all')}>{t('forkDialogScopeAll')}</button>
          <button type="button" disabled={busy || loading} aria-pressed={scope === 'turn'} onClick={() => setScope('turn')}>{t('forkDialogScopeTurn')}</button>
        </div>
        <span className="hp-rewind-hint">{scope === 'all' ? t('forkDialogScopeAllHint') : t('forkDialogScopeTurnHint')}</span>
      </div>
      <div className="hp-dispatch-section">
        <span className="hp-dispatch-label">{t('forkDialogHarness')}</span>
        <div className="hp-dispatch-harnesses" role="group" aria-label={t('forkDialogHarness')}>
          {harnessOptions.filter(item => !sideChat || ['codex', 'claude-code'].includes(item.id)).map(item => <button key={item.id} type="button" className="hp-dispatch-pill" disabled={busy || loading}
            aria-pressed={harness === item.id} onClick={() => setHarness(item.id)}>
            <span className="hp-set-dot" style={{ background: logos[item.kind]?.color }} aria-hidden />
            <span>{item.label}</span>
            {item.id === currentHarness && <span className="hp-dispatch-rec">{t('forkDialogCurrent')}</span>}
          </button>)}
        </div>
      </div>
      {loading && <div className="hp-rewind-hint" role="status"><span className="hp-spinner" style={{ marginRight: 6, verticalAlign: '-2px' }} aria-hidden />{t('forkDialogLoading')}</div>}
      {error && <p className="hp-edit-error" role="alert">{error}</p>}
      <div className="hp-dispatch-foot">
        <span className="hp-rewind-hint">{t(sideChat ? 'sideChatHint' : 'forkDialogHint')}</span>
        <div className="hp-edit-bar">
          <button type="button" disabled={busy} onClick={close}>{t('editCancel')}</button>
          <button type="button" className="hp-edit-send" disabled={busy || loading} onClick={() => void submit()}>
            {busy && <span className="hp-spinner" aria-hidden />}
            {busy ? t('forkDialogSubmitting') : t(sideChat ? 'sideChat' : 'forkDialogSubmit')}
          </button>
        </div>
      </div>
    </div>
  </div>;
}

export function DispatchConfirmOverlay({ subscribe, loadModels, answer, t }: PropsLocale<'harness'> & InjectFace<DispatchConfirmInjected>) {
  const [pending, setPending] = useState<PendingDispatch>(null);
  const [harness, setHarness] = useState<State['harness']>('dsh');
  const [model, setModel] = useState('');
  const [thinking, setThinking] = useState('');
  const [permission, setPermission] = useState('');
  const [worktree, setWorktree] = useState(false);
  const [catalogs, setCatalogs] = useState<Record<string, Models>>({});
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingId = pending?.id;
  const applyDefaults = useCallback((item: NonNullable<PendingDispatch>, target: State['harness']) => {
    const entry = item.availableHarnesses.find(row => row.id === target);
    const sameAsSuggested = target === item.harness;
    setHarness(target);
    setModel(entry?.defaults.model ?? (sameAsSuggested ? item.model : undefined) ?? '');
    setThinking(entry?.defaults.thinking ?? (sameAsSuggested ? item.thinking : undefined) ?? '');
    setPermission(entry?.defaults.permission ?? '');
  }, []);
  useEffect(() => subscribe(next => {
    setPending(prev => {
      if (prev?.id === next?.id) return next;
      if (next) {
        setError('');
        setBusy(false);
        setWorktree(next.defaultWorktree);
        applyDefaults(next, next.harness);
      } else {
        setError('');
        setBusy(false);
      }
      return next;
    });
  }), [subscribe, applyDefaults]);
  useEffect(() => {
    if (!pending) return;
    if (catalogs[harness]) { setLoadingCatalog(false); return; }
    let live = true;
    setLoadingCatalog(true);
    void loadModels(harness).then(next => {
      if (!live) return;
      setCatalogs(prev => ({ ...prev, [harness]: next }));
    }, () => {}).finally(() => { if (live) setLoadingCatalog(false); });
    return () => { live = false; };
  }, [pendingId, harness, loadModels]);
  useEffect(() => {
    if (!pending) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) void submit(true); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [pending, busy]);
  if (!pending) return null;
  const catalog = catalogs[harness];
  const models = catalog?.models ?? [];
  const selectedModel = models.find(entry => entry.id === model);
  const effectiveModel = selectedModel ?? models.find(entry => entry.id === catalog?.defaultModel?.id);
  const efforts = (catalog?.thinkingOptions ?? []).filter(option => !effectiveModel?.thinkingOptionIds || effectiveModel.thinkingOptionIds.includes(option.id));
  const modes = catalog?.permissionModes ?? [];
  const { name: permissionName, choices } = permissionMenu(t, harness, modes);
  const defaultModelLabel = catalog?.defaultModel?.label;
  const defaultEffort = efforts.find(option => option.id === catalog?.defaultThinkingOptionId);
  const defaultEffortLabel = defaultEffort && effortLabel(t, defaultEffort.id, defaultEffort.label);
  const defaultMode = modes.find(option => option.id === catalog?.defaultPermissionModeId);
  const defaultPermissionLabel = defaultMode && permissionName(defaultMode.id, defaultMode.label);
  const showWorktree = pending.canWorktree && harness !== 'dsh';
  async function submit(cancelled: boolean) {
    if (!pending || busy) return;
    setBusy(true);
    setError('');
    try {
      await answer(cancelled ? { id: pending.id, cancelled: true } : {
        id: pending.id,
        harness,
        ...(model ? { model } : {}),
        ...(thinking ? { thinking } : {}),
        ...(permission ? { permission } : {}),
        ...(showWorktree ? { worktree } : {}),
      });
      setPending(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
  return <div className="hp-dispatch-backdrop" role="presentation" onClick={event => { if (event.target === event.currentTarget && !busy) void submit(true); }}>
    <div className="hp-dispatch-modal" role="dialog" aria-modal="true" aria-label={t('dispatchConfirmTitle')} aria-busy={busy}>
      <div className="hp-dispatch-head">
        <div className="hp-dispatch-title">
          <strong>{t('dispatchConfirmTitle')}</strong>
          {pending.name && <span className="hp-dispatch-badge">{pending.name}</span>}
        </div>
        <button type="button" className="hp-rewind-close" disabled={busy} aria-label={t('editCancel')} onClick={() => void submit(true)}>×</button>
      </div>
      <div className="hp-dispatch-section">
        <span className="hp-dispatch-label">{t('dispatchConfirmTask')}</span>
        <div className="hp-dispatch-task">{pending.task}</div>
        <div className="hp-dispatch-cwd" title={pending.cwd}>{shortPath(pending.cwd)}</div>
      </div>
      <div className="hp-dispatch-section">
        <span className="hp-dispatch-label">{t('dispatchConfirmHarness')}</span>
        <div className="hp-dispatch-harnesses" role="group" aria-label={t('dispatchConfirmHarness')}>
          {pending.availableHarnesses.map(item => <button key={item.id} type="button" className="hp-dispatch-pill" disabled={busy}
            aria-pressed={harness === item.id} onClick={() => applyDefaults(pending, item.id)}>
            <span className="hp-set-dot" style={{ background: logos[item.kind]?.color }} aria-hidden />
            <span>{item.label}</span>
            {item.id === pending.harness && <span className="hp-dispatch-rec">{t('dispatchConfirmRecommended')}</span>}
          </button>)}
        </div>
      </div>
      <div className="hp-dispatch-grid">
        <div className="hp-dispatch-field hp-dispatch-field-full">
          <span className="hp-dispatch-label">{t('menuModel')}</span>
          <ModalSelect label={t('menuModel')} disabled={busy} value={model}
            options={[
              { value: '', label: defaultModelLabel ? t('dispatchConfirmDefaultWith', { value: defaultModelLabel }) : t('dispatchConfirmDefault') },
              ...(model && !selectedModel ? [{ value: model, label: missingModelLabel(harness, model, catalog, t) }] : []),
              ...models.map(entry => ({ value: entry.id, label: entry.billingLabel ? entry.label + ' · ' + entry.billingLabel : entry.label })),
            ]}
            onChange={nextModel => {
              setModel(nextModel);
              const target = models.find(entry => entry.id === nextModel);
              if (thinking && target?.thinkingOptionIds && !target.thinkingOptionIds.includes(thinking)) setThinking('');
            }} />
        </div>
        <div className="hp-dispatch-field">
          <span className="hp-dispatch-label">{t('menuEffort')}</span>
          <ModalSelect label={t('menuEffort')} disabled={busy || (!!catalog && efforts.length === 0 && !thinking)} value={thinking}
            options={[
              { value: '', label: defaultEffortLabel ? t('dispatchConfirmDefaultWith', { value: defaultEffortLabel }) : t('dispatchConfirmDefault') },
              ...(thinking && !efforts.some(option => option.id === thinking) ? [{ value: thinking, label: effortLabel(t, thinking, thinking) }] : []),
              ...efforts.map(option => ({ value: option.id, label: effortLabel(t, option.id, option.label) })),
            ]}
            onChange={setThinking} />
        </div>
        <div className="hp-dispatch-field">
          <span className="hp-dispatch-label">{t('menuPermission')}</span>
          <ModalSelect label={t('menuPermission')} fallbackLabel={permissionName(permission, permission)} disabled={busy || (!!catalog && modes.length <= 1 && !permission)} value={permission}
            options={[
              { value: '', label: defaultPermissionLabel ? t('dispatchConfirmDefaultWith', { value: defaultPermissionLabel }) : t('dispatchConfirmDefault') },
              ...(permission && !modes.some(mode => mode.id === permission) ? [{ value: permission, label: permissionName(permission, permission), icon: <Shield kind={shieldKind(permission, false)} /> }] : []),
              ...choices.map(mode => ({ value: mode.id, label: permissionName(mode.id, mode.label), icon: <Shield kind={shieldKind(mode.id, mode.dangerous)} /> })),
            ]}
            onChange={setPermission} />
        </div>
      </div>
      {loadingCatalog && <div className="hp-rewind-hint" role="status"><span className="hp-spinner" style={{ marginRight: 6, verticalAlign: '-2px' }} aria-hidden />{t('dispatchConfirmLoadingModels')}</div>}
      {showWorktree && <div className="hp-dispatch-section">
        <span className="hp-dispatch-label">{t('dispatchConfirmDirectory')}</span>
        <div className="hp-dispatch-seg" role="group" aria-label={t('dispatchConfirmDirectory')}>
          <button type="button" disabled={busy} aria-pressed={!worktree} onClick={() => setWorktree(false)}>{t('dispatchConfirmShared')}</button>
          <button type="button" disabled={busy} aria-pressed={worktree} onClick={() => setWorktree(true)}>{t('dispatchConfirmWorktree')}</button>
        </div>
        {worktree && <span className="hp-rewind-hint">{t('dispatchConfirmWorktreeHint')}</span>}
      </div>}
      {error && <p className="hp-edit-error" role="alert">{error}</p>}
      <div className="hp-dispatch-foot">
        <span className="hp-rewind-hint">{t('dispatchConfirmHint')}</span>
        <div className="hp-edit-bar">
          <button type="button" disabled={busy} onClick={() => void submit(true)}>{t('editCancel')}</button>
          <button type="button" className="hp-edit-send" disabled={busy} onClick={() => void submit(false)}>
            {busy && <span className="hp-spinner" aria-hidden />}
            {busy ? t('dispatchConfirmSubmitting') : t('dispatchConfirmSubmit')}
          </button>
        </div>
      </div>
    </div>
  </div>;
}

/** Password values remain in the form DOM until submission; never put them in a draft/store. */
export function SecretPanel({ sessionId, read, answer }: { sessionId: string; read: Injected['secretStatus']; answer: Injected['answerSecret'] }) {
  const pending = usePolled(() => read(sessionId), 1000, [sessionId]);
  const [closed, setClosed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const panel = useOnScreen<HTMLFormElement>([pending?.id, closed], 'left');
  if (!pending || pending.id === closed) return null;
  async function submit(form: HTMLFormElement, cancelled = false) {
    if (!pending) return;
    setBusy(true); setError(false);
    const data = new FormData(form);
    const answers: Record<string,string[]> = {};
    if (!cancelled) for (const question of pending.questions) {
      const values = data.getAll(question.id).map(String).filter(Boolean);
      const other = data.get(`${question.id}:other`);
      answers[question.id] = [...values, ...(other ? [String(other)] : [])];
    }
    form.reset();
    try { await answer(sessionId, pending.id, answers, cancelled); setClosed(pending.id); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  return <form ref={panel} key={pending.id} className="hp-secret" aria-label={pending.title} aria-busy={busy} autoComplete="off"
    onSubmit={event => { event.preventDefault(); void submit(event.currentTarget); }}>
    <strong>{pending.title}</strong>
    <p>保密答复仅发送给当前 Harness，不保存到 DSH 对话记录。</p>
    {pending.questions.map(question => <label key={question.id} style={{display:'block',margin:'8px 0'}}>
      {question.prompt}
      {question.type === 'text' ? <input name={question.id} type={question.secret ? 'password' : 'text'} required={!question.optional}
        placeholder={question.placeholder} autoComplete="off" disabled={busy} />
        : <><select name={question.id} multiple={question.multiple} required={!question.optional && !question.allowOther} disabled={busy} defaultValue={question.multiple ? [] : ''}>
          {!question.multiple && <option value="">请选择</option>}
          {question.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>{question.allowOther && <input name={`${question.id}:other`} type={question.secret ? 'password' : 'text'} aria-label="其他答复" autoComplete="off" disabled={busy}/>}</>}
    </label>)}
    {error && <p role="alert">提交失败，请检查问题是否已过期，重新填写后再提交。</p>}
    <button type="submit" disabled={busy}>提交</button>
    <button type="button" disabled={busy} onClick={event => { const form = event.currentTarget.form; if (form) void submit(form, true); }}>取消</button>
  </form>;
}

// ---- left slot: Harness chip + quota chip ----
export function HarnessSelect({ sessionId, useSessions, read, select, quota, subscribeQuota, viewing, modelProvider, changed, subscribe, secretStatus, answerSecret, recover, confirmRewind, t }: LeftProps) {
  useHarnessCatalog();
  // Choices are global (installed, not hidden): the shared list follows a Settings edit before this session is read again.
  const sharedAvailable = useAvailableHarnesses();
  const [state,setState] = useState<State>();
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribe?.(() => setRevision(value => value + 1)), [subscribe]);
  const reported = useRef('');
  const [error,setError] = useState<string>();
  const [retryTick,setRetryTick] = useState(0);
  const [busy,setBusy] = useState(false);
  const [open,setOpen] = useState(false);
  const generation = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const menu = useOnScreen<HTMLDivElement>([open, sharedAvailable.length, state?.harness], 'left');
  useDismiss(open, close, root);
  const summary = useSessions(s => s.byId[sessionId]);
  useEffect(() => {
    const version = ++generation.current;
    // A newer read abandons any pick still in flight; its answer is dropped, so it must not keep the seat disabled.
    setBusy(false); setError(undefined);
    void read(sessionId).then(next => { if (generation.current === version) {
      setState(next);
      setKnownAvailableHarnesses(next.availableHarnesses);
      setKnownHarnessCatalog(next.harnessCatalog);
      const key = `${sessionId}\0${next.harness}`;
      if (reported.current !== key) { reported.current = key; changed(sessionId, next.harness); }
    } })
      .catch(error => {
        if (generation.current !== version) return;
        setError(displayError(error, t));
        if (isTransientReloadError(error)) setTimeout(() => { if (generation.current === version) setRetryTick(n => n + 1); }, 2000);
      });
    return () => { generation.current++; };
  }, [sessionId,summary?.running,summary?.blank,read,changed,revision,retryTick]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void read(sessionId).then(next => { if (live) { setState(next); setKnownAvailableHarnesses(next.availableHarnesses); setKnownHarnessCatalog(next.harnessCatalog); } }, () => {});
    return () => { live = false; };
  }, [open, sessionId, read]);
  // Switching the session's model provider changes whose account the quota describes, so the provider joins the
  // dependencies: a switch re-reads at once, while the interval still covers a window moving on its own.
  const route = useModelRoute(modelProvider, sessionId);
  const authStatus = usePolled(() => state?.harness && state.harness !== 'dsh' ? read(sessionId).then(next => next.authStatus ?? null) : Promise.resolve(null), 15_000, [sessionId, state?.harness, state?.model]);
  // The login itself, as the host compares it: a status still loading or absent is not another account.
  const account = authStatus ? `${authStatus.kind}\0${authStatus.account?.email ?? authStatus.detail ?? ''}` : '';
  const [quotaRevision, setQuotaRevision] = useState(0);
  const viewed = (summary?.retainedBy.mainView ?? 0) > 0;
  useEffect(() => {
    if (!subscribeQuota || !viewed || !state || state.harness === 'dsh') return;
    let off: (() => void) | undefined;
    const sync = () => {
      off?.(); off = undefined;
      if (document.visibilityState === 'visible') off = subscribeQuota(sessionId, () => setQuotaRevision(value => value + 1));
    };
    sync(); document.addEventListener('visibilitychange', sync);
    return () => { off?.(); document.removeEventListener('visibilitychange', sync); };
  }, [subscribeQuota, sessionId, state?.harness, viewed]);
  const quotaView = usePolled(() => quota(sessionId), 60_000, [sessionId, state?.harness, state?.model, summary?.running, route, account, quotaRevision], [sessionId, state?.harness, state?.model, route, account]);
  useViewing(viewing, sessionId, state !== undefined && state.harness !== 'dsh' && (summary?.retainedBy.mainView ?? 0) > 0);
  async function choose(next: State['harness']) {
    const version = generation.current; setBusy(true); setError(undefined); setOpen(false);
    try {
      const result = await select(sessionId, next);
      if (generation.current !== version) return;
      setState(result); setKnownAvailableHarnesses(result.availableHarnesses); setKnownHarnessCatalog(result.harnessCatalog); changed(sessionId, result.harness);
    } catch(error) { if (generation.current === version) setError(displayError(error, t)); }
    finally { if (generation.current === version) setBusy(false); }
  }
  const current = state?.harness ?? 'dsh';
  const baseAvailable = state ? sharedAvailable : ALL_HARNESSES;
  const menuHarnesses = baseAvailable.includes(current) ? baseAvailable : [...baseAvailable, current];
  // Ordinary sessions can switch anytime while idle; delegated, discussion, and managed sessions stay locked.
  const waitBusy = !!summary?.running || !!state?.recoveryRequired || !!state?.rewindRecoveryToken;
  const disabled = !state || busy || state.locked || waitBusy;
  const disabledTitle = state?.locked ? t('locked') : waitBusy ? t('switchBusy') : undefined;
  return <div className="hp-root" aria-busy={busy || !state}>
    <div ref={root} className="hp-anchor">
      <button type="button" className="hp-chip" aria-label={t('harness')} aria-haspopup="menu" aria-expanded={open} title={disabled ? disabledTitle : undefined}
        disabled={disabled} onClick={() => setOpen(v => !v)}>
        <span className="hp-chip-label">{harnessLabel(current, t)}</span><Chevron open={open} />
      </button>
      {open && <div ref={menu} className="hp-menu hp-menu-left" role="menu" aria-label={t('harness')}>
        {menuHarnesses.map(id => <Option key={id} label={harnessLabel(id, t)} selected={current === id} onClick={() => void choose(id)} />)}
      </div>}
    </div>
    {/* Only "not logged in" earns composer-row space; the identity labels (plan, API key, external backend) do not. */}
    {authStatus?.kind === 'none' && <span className="hp-chip-label" role="status" title={authStatus.detail ?? authStatus.account?.email}>{authStatus.label}</span>}
    <QuotaChip quota={quotaView} t={t} />
    {current !== 'dsh' && state?.recoveryRequired && !summary?.running && <SessionRecovery key={`recovery:${sessionId}`} sessionId={sessionId} recover={recover} running={!!summary?.running} onChange={setState} />}
    {state?.rewindRecoveryToken && !summary?.running && <button type="button" className="hp-chip" disabled={busy} onClick={() => {
      setBusy(true); setError(undefined);
      void confirmRewind(sessionId, state.rewindRecoveryToken!).then(setState, cause => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy(false));
    }}>{t('rewindResume')}</button>}
    <SecretPanel key={sessionId} sessionId={sessionId} read={secretStatus} answer={answerSecret} />
    {error && <span role="alert" className="hp-alert">{error}</span>}
    {state?.recoveryRequired && !summary?.running && <span role="status" className="hp-alert">{t('recovery')}</span>}
  </div>;
}

// ---- permission seat (external Harness only) ----
export function HarnessPermission({ sessionId, locked, useSessions, read, models, selectPermission, subscribe, t }: PermissionProps) {
  const [state,setState] = useState<State>();
  const [catalogState,setCatalog] = useState<{ harness: State['harness']; data: Models }>();
  const [error,setError] = useState<string>();
  const [busy,setBusy] = useState(false);
  const [open,setOpen] = useState(false);
  const [reload,setReload] = useState(0);
  const generation = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const menu = useOnScreen<HTMLDivElement>([open, catalogState]);
  useDismiss(open, close, root);
  useEffect(() => subscribe(() => setReload(n => n + 1)), [subscribe]);
  // Opening re-reads the directory. Closing does not: a pick closes the menu and still has to land its answer.
  useEffect(() => { if (open) setReload(n => n + 1); }, [open]);
  const summary = useSessions(s => s.byId[sessionId]);
  useEffect(() => {
    const version = ++generation.current;
    // A newer read abandons any pick still in flight; its answer is dropped, so it must not keep the seat disabled.
    setBusy(false); setError(undefined);
    void read(sessionId).then(async next => {
      if (generation.current !== version) return;
      setState(next);
      if (next.harness === 'dsh') { setCatalog(undefined); return; }
      const list = await models(sessionId);
      if (generation.current === version) setCatalog({ harness: next.harness, data: list });
    }).catch(error => { if (generation.current === version) setError(displayError(error, t)); });
    return () => { generation.current++; };
  }, [sessionId,summary?.running,reload,read,models]);
  if (!state || state.harness === 'dsh') return null;
  const catalog = catalogState?.harness === state.harness ? catalogState.data : undefined;
  const modes = catalog?.permissionModes ?? [];
  const current = modes.find(mode => mode.id === state.permission) ?? (state.permission ? { id: state.permission, label: state.permission, dangerous: false }
    : modes.find(mode => mode.id === catalog?.defaultPermissionModeId) ?? modes[0]);
  if (!current) return null;
  const { name: label, hint, choices } = permissionMenu(t, state.harness, modes);
  const selectable = choices.length > 0;
  const disabled = !selectable || locked || busy || !!summary?.running || state.recoveryRequired || !!state.subagent;
  async function choose(id: string) {
    const version = generation.current; setBusy(true); setError(undefined); close();
    try { const next = await selectPermission(sessionId, id); if (generation.current === version) setState(next); }
    catch(error) { if (generation.current === version) setError(displayError(error, t)); }
    finally { if (generation.current === version) setBusy(false); }
  }
  return <div ref={root} className="hp-root">
    <div className="hp-anchor">
      <button type="button" className="hp-chip" aria-label={t('permissionAria')} aria-haspopup={selectable ? 'menu' : undefined} aria-expanded={selectable ? open : undefined}
        title={state.subagent ? t('teammatePermission') : label(current.id, current.label)} disabled={disabled} onClick={() => setOpen(v => !v)}>
        <span className="hp-chip-icon"><Shield kind={shieldKind(current.id, current.dangerous)} /></span>
        <span className="hp-chip-label">{label(current.id, current.label)}</span>
        {selectable && <Chevron open={open} />}
      </button>
      {open && selectable && <div ref={menu} className="hp-menu hp-menu-left" role="menu" aria-label={t('permissionAria')}>
        {choices.map(mode => <Option key={mode.id} icon={<Shield kind={shieldKind(mode.id, mode.dangerous)} />} label={label(mode.id, mode.label)} hint={hint(mode.id)} selected={mode.id === current.id}
          onClick={() => { if (mode.id !== current.id) void choose(mode.id); else close(); }} />)}
      </div>}
    </div>
    {error && <span role="alert" className="hp-alert">{error}</span>}
  </div>;
}

// ---- model seat (external Harness only): context ring + "model · effort" chip with the host's two-level menu ----
export function HarnessModel({ sessionId, locked, useSessions, read, models, loginWorkbuddy, selectModel, selectThinking, selectConfig, setTeamMode, subscribe, t, ...runtime }: ModelProps) {
  // The host draws its Agent Team switch inside its own model menu, which external sessions replace; this row saves the
  // same selection. Like the host, a teammate (a subagent child) has no switch of its own.
  const team = (runtime as { useProjection?: (key: string) => unknown }).useProjection?.('agentTeam') as { enabled: boolean } | undefined;
  const teammate = useSessions(s => (s.byId[sessionId] as { origin?: string } | undefined)?.origin === 'subagent');
  const [state,setState] = useState<State>();
  const [login,setLogin] = useState<'waiting' | 'done'>();
  useEffect(() => setLogin(undefined), [sessionId, state?.harness]);
  const [teamPending,setTeamPending] = useState(false);
  const [catalogState,setCatalog] = useState<{ harness: State['harness']; data: Models }>();
  const [error,setError] = useState<string>();
  const [busy,setBusy] = useState(false);
  const [open,setOpen] = useState(false);
  const [pane,setPane] = useState<'root' | 'model' | 'effort' | `config:${string}`>('root');
  const [reload,setReload] = useState(0);
  const generation = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => { setLogin(value => value === 'done' ? undefined : value); setOpen(false); setPane('root'); }, []);
  const menu = useOnScreen<HTMLDivElement>([open, pane, catalogState], 'right');
  useEffect(() => subscribe(() => setReload(n => n + 1)), [subscribe]);
  useEffect(() => { if (open) setReload(n => n + 1); }, [open]);
  useDismiss(open, close, root);
  const summary = useSessions(s => s.byId[sessionId]);
  useEffect(() => {
    const version = ++generation.current;
    // A newer read abandons any pick still in flight; its answer is dropped, so it must not keep the seat disabled.
    setBusy(false); setError(undefined);
    void read(sessionId).then(async next => {
      if (generation.current !== version) return;
      setState(next);
      if (next.harness === 'dsh') { setCatalog(undefined); return; }
      const list = await models(sessionId);
      if (generation.current === version) setCatalog({ harness: next.harness, data: list });
    }).catch(error => { if (generation.current === version) setError(displayError(error, t)); });
    return () => { generation.current++; };
  }, [sessionId,summary?.running,reload,read,models]);
  async function choose(work: () => Promise<State>) {
    const version = generation.current; setBusy(true); setError(undefined); close();
    try { const next = await work(); if (generation.current === version) setState(next); }
    catch(error) { if (generation.current === version) setError(displayError(error, t)); }
    finally { if (generation.current === version) setBusy(false); }
  }
  if (!state || state.harness === 'dsh') return null;
  const catalog = catalogState?.harness === state.harness ? catalogState.data : undefined;
  const modelEntry = catalog?.models.find(model => model.id === (state.model ?? catalog.defaultModel?.id));
  const shown = modelEntry ?? (state.model ? undefined : catalog?.defaultModel ?? undefined);
  const needsLogin = state.harness === 'workbuddy' && catalog && !state.model?.startsWith('dsh~')
    && (state.authStatus?.kind === 'none' || !catalog.defaultModel);
  const modelLabel = needsLogin ? shown?.label ?? t('wbPick') : state.model ? shown?.label ?? missingModelLabel(state.harness, state.model, catalog, t) : catalog ? shown?.label ?? t('defaultModel') : t('loading');
  const modelTitle = shown?.resolved && shown.resolved !== modelLabel ? `${modelLabel} (${shown.resolved})` : modelLabel;
  const triggerLabel = needsLogin ? t('wbLogin') : state.harness === 'pi' && !shown?.id.startsWith('dsh~') ? modelLabel.replace(/^[^/]+\//u, '') : modelLabel;
  const efforts = (catalog?.thinkingOptions ?? []).filter(option => !modelEntry?.thinkingOptionIds || modelEntry.thinkingOptionIds.includes(option.id));
  const effective = state.thinking ?? catalog?.defaultThinkingOptionId ?? null;
  const effortOption = efforts.find(option => option.id === effective);
  const effortText = efforts.length ? (effortOption ? effortLabel(t, effortOption.id, effortOption.label) : effective ?? t('effortDefault')) : undefined;
  const configs = (catalog?.configOptions ?? []).filter(option => supportsModelConfig(state.harness, state.model ?? catalog?.defaultModel?.id, option.id, harnessKind(state.harness)));
  const disabled = locked || busy || !!summary?.running || state.recoveryRequired;
  const toggleTeam = (enabled: boolean) => {
    if (disabled || teamPending) return;
    setTeamPending(true);
    void setTeamMode(sessionId, enabled).then(failure => { if (failure !== null) setError(t('teamModeFailed', { message: failure })); },
      error => setError(t('teamModeFailed', { message: error instanceof Error ? error.message : String(error) }))).finally(() => setTeamPending(false));
  };
  return <div ref={root} className="hp-root hp-model-seat">
    <div className="hp-anchor">
      <button type="button" className="hp-chip" aria-label={t('model')} aria-haspopup="menu" aria-expanded={open} title={effortText ? `${modelTitle} · ${effortText}` : modelTitle}
        disabled={disabled} onClick={() => { if (open) close(); else { setPane('root'); setOpen(true); } }}>
        <span className="hp-chip-label">{triggerLabel}</span>
        {effortText && <span className="hp-chip-effort">· {effortText}</span>}
        <Chevron open={open} />
      </button>
      {open && <div ref={menu} className="hp-menu hp-menu-right" role="menu" aria-label={t('model')} aria-busy={!catalog}>
        {pane === 'root' && <>
          <Cell label={t('menuModel')} value={modelLabel} onClick={() => setPane('model')} />
          {state.harness === 'workbuddy' && <button type="button" role="menuitem" className="hp-cell" disabled={disabled || !!login}
            onClick={() => {
              setLogin('waiting'); setError(undefined);
              void loginWorkbuddy(sessionId).then(() => { setLogin('done'); setReload(n => n + 1); },
                cause => { setLogin(undefined); setError(displayError(cause, t)); });
            }}>
            <span className="hp-cell-label" aria-live="polite">{t(login === 'waiting' ? 'wbWaiting' : login === 'done' ? 'wbSuccess'
              : needsLogin || !catalog || state.model?.startsWith('dsh~') ? 'wbLogin' : 'wbRelogin')}</span>
          </button>}
          {efforts.length > 0 && <Cell label={t('menuEffort')} value={effortText ?? ''} onClick={() => setPane('effort')} />}
          {configs.map(option => {
            const current = state.configs[option.id] ?? option.currentValue;
            const choice = option.choices?.find(entry => entry.value === current);
            return <Cell key={option.id} label={configLabel(t, option.id, option.label)} value={configValueLabel(t, current, choice?.label)}
              onClick={() => option.choices ? setPane(`config:${option.id}`) : void choose(() => selectConfig(sessionId, option.id, !current))} />;
          })}
          {/* Mirrors the host's TeamModeToggle: info button with the description, and its Switch covering the whole row. */}
          {team && !teammate && <div className="hp-cell hp-cell-switch">
            <span className="hp-cell-label hp-team-label">
              <span>{t('teamMode')}</span>
              <Tooltip label={t('teamModeHint')} side="top" delayMs={300} maxWidth={300} portal openOnClick>
                <Button variant="ghost" size="sm" className="hp-team-info" aria-label={t('teamModeInfo')}>
                  <IconInfoOutlineRegular size={11} aria-hidden="true" />
                </Button>
              </Tooltip>
            </span>
            <Switch className="hp-team-switch" checked={team.enabled} label={t('teamMode')} disabled={disabled || teamPending} onChange={toggleTeam} />
          </div>}
        </>}
        {pane === 'model' && <>
          <button type="button" role="menuitem" className="hp-cell" onClick={() => setPane('root')}><span className="hp-cell-back"><Back /></span><span className="hp-cell-label">{t('menuModel')}</span></button>
          <div className="hp-separator" />
          {catalog?.error && <div className="hp-error"><span>{catalog.error}</span><button type="button" className="hp-retry" onClick={() => setReload(n => n + 1)}>{t('retry')}</button></div>}
          {catalog && !catalog.models.length && !catalog.error && <div className="hp-empty">{t('emptyModels')}</div>}
          {state.model && catalog && !modelEntry && modelLabel === state.model && <Option label={state.model} selected onClick={() => {}} />}
          {catalog?.models.map(model => <Option key={model.id} label={model.label}
            hint={(model.id.startsWith('dsh~') || !['ducc', 'ducx'].includes(state.harness)) && model.resolved !== model.label ? model.resolved ?? undefined : undefined}
            status={<ModelStatusIndicator status={model.modelStatus} t={t} />}
            billing={model.billingLabel ?? (model.billingMultiplier != null ? t('billingMultiplier', { value: `${model.billingMultiplier}×` }) : undefined)}
            selected={model.id === (state.model ?? catalog.defaultModel?.id)}
            onClick={() => { if (model.id !== state.model) void choose(() => selectModel(sessionId, model.id)); else close(); }} />)}
        </>}
        {pane === 'effort' && <>
          <button type="button" role="menuitem" className="hp-cell" onClick={() => setPane('root')}><span className="hp-cell-back"><Back /></span><span className="hp-cell-label">{t('menuEffort')}</span></button>
          <div className="hp-separator" />
          {!efforts.length && <div className="hp-empty">{t('emptyEfforts')}</div>}
          {efforts.map(option => <Option key={option.id} label={effortLabel(t, option.id, option.label)} selected={option.id === effective}
            onClick={() => { if (option.id !== state.thinking) void choose(() => selectThinking(sessionId, option.id)); else close(); }} />)}
        </>}
        {pane.startsWith('config:') && (() => {
          const option = configs.find(entry => entry.id === pane.slice(7));
          if (!option?.choices) return null;
          const current = state.configs[option.id] ?? option.currentValue;
          return <>
            <button type="button" role="menuitem" className="hp-cell" onClick={() => setPane('root')}><span className="hp-cell-back"><Back /></span><span className="hp-cell-label">{configLabel(t, option.id, option.label)}</span></button>
            <div className="hp-separator" />
            {option.choices.map(choice => <Option key={choice.value} label={configValueLabel(t, choice.value, choice.label)} hint={choice.description ?? undefined}
              selected={choice.value === current} onClick={() => { if (choice.value !== current) void choose(() => selectConfig(sessionId, option.id, choice.value)); else close(); }} />)}
          </>;
        })()}
      </div>}
    </div>
    {error && <span role="alert" className="hp-alert">{error}</span>}
  </div>;
}

// ---- Settings page: the plugin's live configuration; DSH Settings validates each edit and persists it in the profile ----
type SettingsSectionInjected = { hooks: { harnessSettings: ConfigForm<Settings> }; form: ConfigForm<Settings>; loadAvailableHarnesses?: () => Promise<State['harness'][]>; loadHarnessCatalog?: () => Promise<HarnessMeta[]>; loadDispatchModels?: (harness: Target) => Promise<Models> };
type SettingsSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'harness'> & InjectFace<SettingsSectionInjected>;
type SettingField = keyof Settings;

const SETTING_GROUPS = ['settingsGroup.sessions', 'settingsGroup.team', 'settingsGroup.advanced', 'settingsGroup.about'] as const;
const ABOUT_LINKS = {
  git: 'https://github.com/songtianlun/dsh-harness-provider',
  npm: `https://www.npmjs.com/package/${pkgMeta.name}`,
  upstream: 'https://github.com/wangqiongkaka/dsh-harness-provider',
} as const;
const ADVANCED_FIELDS = ['requestTimeoutSeconds', 'sessionLoadTimeoutSeconds', 'toolOutputChars', 'branchContextChars',
  'catalogCacheSeconds', 'quotaCacheSeconds', 'antigravityQuotaSeconds', 'pluginCacheSeconds', 'recoveryCheckSeconds'] as const;
/** Read only by a native process when it starts, so an edit waits for the next one. */
const NEXT_LAUNCH_FIELDS: ReadonlySet<SettingField> = new Set(['progressFeedbackText', 'acpStderr']);

/** The settings dropdown: the composer's own menu, opening downward, instead of the OS popup a native select draws. */
function SettingSelect({ value, options, label, disabled, onChange }: { value: string; options: { value: string; label: string }[]; label: string; disabled: boolean; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const menu = useOnScreen<HTMLDivElement>([open, options.length], 'auto');
  useDismiss(open, close, root);
  return <div ref={root} className="hp-anchor">
    <button type="button" className="hp-set-select" aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
      <span>{options.find(option => option.value === value)?.label ?? value}</span><Chevron open={open} />
    </button>
    {open && <div ref={menu} className="hp-menu hp-set-menu" role="menu" aria-label={label}>
      {options.map(option => <Option key={option.value} label={option.label} selected={option.value === value} onClick={() => { close(); if (option.value !== value) onChange(option.value); }} />)}
    </div>}
  </div>;
}
/** Text kept locally while typing and committed on blur or Enter, so every keystroke is not a profile write. */
function DraftInput({ value, label, numeric, multiline, disabled, placeholder, onCommit }: { value: string; label: string; numeric?: boolean; multiline?: boolean; disabled: boolean; placeholder?: string; onCommit: (text: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  const common = { value: draft, disabled, placeholder, 'aria-label': label, onBlur: commit };
  return multiline ? <textarea {...common} rows={12} onChange={event => setDraft(event.target.value)} />
    : <input {...common} className={numeric ? 'hp-set-number' : undefined} inputMode={numeric ? 'numeric' : undefined} onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') commit(); else if (event.key === 'Escape') setDraft(value); }} />;
}
function Toggle({ checked, label, disabled, onChange }: { checked: boolean; label: string; disabled: boolean; onChange: (checked: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="hp-switch" disabled={disabled} onClick={() => onChange(!checked)}><span className="hp-switch-thumb" /></button>;
}
type HarnessConfigs = NonNullable<Settings['harnessConfigs']>;
/** The model / effort / permission a Harness's sessions start in; an unset field is the Harness's default, named beside it. */
function HarnessConfigPick({ harness, value, load, disabled, onChange, t }: { harness: State['harness']; value: HarnessConfigs; load?: (harness: State['harness']) => Promise<Models>; disabled: boolean;
  onChange: (next: HarnessConfigs) => void; t: T }) {
  const entry = value[harness] ?? {};
  const save = (patch: { model?: string; thinking?: string; permission?: string }) => {
    const next = { ...entry, ...patch };
    const kept = { ...(next.model ? { model: next.model } : {}), ...(next.thinking ? { thinking: next.thinking } : {}), ...(next.permission ? { permission: next.permission } : {}) };
    const { [harness]: _, ...rest } = value;
    onChange(Object.keys(kept).length ? { ...rest, [harness]: kept } : rest);
  };
  return <DispatchPick harness={harness} load={load} disabled={disabled} t={t} defaultLabel={t(harness === 'dsh' ? 'pickHostDefault' : 'pickHarnessDefault')}
    pick={{ ...(entry.model ? { model: entry.model } : {}), ...(entry.thinking ? { thinking: entry.thinking } : {}) }}
    permission={{ value: entry.permission, select: id => save({ permission: id }) }}
    onChange={next => save({ model: next.model, thinking: next.thinking })} />;
}
type BuiltinHarnessSettings = NonNullable<Settings['builtinHarnesses']>;
/** One line per built-in Harness: its display name (empty keeps the default), what its sessions start in, and whether pickers offer it. */
function BuiltinHarnessEditor({ value, available, disabled, t, onChange, configs, load, onConfigChange }: { value: BuiltinHarnessSettings; available: readonly State['harness'][]; disabled: boolean; t: T; onChange: (next: BuiltinHarnessSettings) => void;
  configs: HarnessConfigs; load?: (harness: State['harness']) => Promise<Models>; onConfigChange: (next: HarnessConfigs) => void }) {
  return <div className="hp-set-builtins hp-dispatch">{ALL_HARNESSES.map(id => {
    const key = id as keyof BuiltinHarnessSettings;
    const entry = value[key] ?? {};
    const name = id === 'dsh' ? t('native') : BUILTIN_HARNESS_META.find(item => item.id === id)!.label;
    // Defaults are left out rather than written (the parsed value carries `{}` for each Harness), so a reset leaves no trace in the profile.
    const update = (patch: { label?: string; hidden?: boolean }) => onChange(Object.fromEntries(Object.entries({ ...value, [key]: { ...entry, ...patch } }).flatMap(([id, item]) => {
      const kept = Object.fromEntries(Object.entries(item ?? {}).filter(([, field]) => field !== undefined && field !== '' && field !== false));
      return Object.keys(kept).length ? [[id, kept]] : [];
    })));
    // The last Harness a picker offers cannot be hidden too.
    const lastShown = !entry.hidden && available.length === 1 && available[0] === id;
    return <div key={id} className="hp-set-builtin">
      <span className="hp-set-builtin-id"><span className="hp-set-dot" style={{ background: logos[id as HarnessMeta['kind']].color }} aria-hidden /><span className="hp-set-builtin-name">{name}</span></span>
      <span className="hp-set-builtin-edit">
        <DraftInput value={entry.label ?? ''} placeholder={name} label={t('builtinName', { name })} disabled={disabled} onCommit={draft => update({ label: draft.trim() })} />
        <HarnessConfigPick harness={id} value={configs} load={load} disabled={disabled} t={t} onChange={onConfigChange} />
        <Toggle checked={!entry.hidden} label={t('builtinShown', { name })} disabled={disabled || lastShown} onChange={shown => update({ hidden: !shown })} />
      </span>
    </div>;
  })}</div>;
}
type CustomHarnessOverrides = NonNullable<Settings['customHarnessOverrides']>;
type CustomHarnessOverride = CustomHarnessOverrides[string];
/** One line per custom Harness, shaped like a built-in one; its color follows its kind, and everything else stays in YAML. */
function CustomHarnessEditor({ catalog, value, available, disabled, t, onChange, configs, load, onConfigChange }: { catalog: readonly HarnessMeta[]; value: CustomHarnessOverrides; available: readonly State['harness'][]; disabled: boolean; t: T; onChange: (next: CustomHarnessOverrides) => void;
  configs: HarnessConfigs; load?: (harness: State['harness']) => Promise<Models>; onConfigChange: (next: HarnessConfigs) => void }) {
  return <div className="hp-set-builtins hp-dispatch">{catalog.flatMap(item => item.custom ? [{ id: item.id, kind: item.kind, yaml: item.custom }] : []).map(({ id, kind, yaml }) => {
    const entry: CustomHarnessOverride = value[id] ?? {};
    const name = yaml.label;
    // Only what differs from the YAML entry is written, so a field set back to its YAML value leaves no override; fields an older
    // version wrote (color, DSH models, OneAPI quota) are dropped on the next edit.
    const update = (patch: CustomHarnessOverride) => {
      const { label, hidden } = { ...entry, ...patch };
      const kept = { ...(label ? { label } : {}), ...(hidden ? { hidden } : {}) };
      const rest = Object.fromEntries(Object.entries(value).filter(([other]) => other !== id));
      onChange(Object.keys(kept).length ? { ...rest, [id]: kept } : rest);
    };
    const lastShown = !entry.hidden && available.length === 1 && available[0] === id;
    return <div key={id} className="hp-set-builtin">
      <span className="hp-set-builtin-id" title={id}><span className="hp-set-dot" style={{ background: logos[kind].color }} aria-hidden /><span className="hp-set-builtin-text"><span className="hp-set-builtin-name">{name}</span>
        <span className="hp-set-base">{t('customBase', { name: BUILTIN_HARNESS_META.find(item => item.kind === kind)?.label ?? kind })}</span></span></span>
      <span className="hp-set-builtin-edit">
        <DraftInput value={entry.label ?? ''} placeholder={name} label={t('builtinName', { name })} disabled={disabled} onCommit={draft => update({ label: draft.trim() })} />
        <HarnessConfigPick harness={id} value={configs} load={load} disabled={disabled} t={t} onChange={onConfigChange} />
        <Toggle checked={!entry.hidden} label={t('builtinShown', { name })} disabled={disabled || lastShown} onChange={shown => update({ hidden: !shown })} />
      </span>
    </div>;
  })}</div>;
}
export function HarnessSettingsSection({ useHarnessSettings, form, loadAvailableHarnesses, loadHarnessCatalog, loadDispatchModels, t }: SettingsSectionProps) {
  const catalog = useHarnessCatalog();
  const snapshot = useHarnessSettings(value => value);
  const [failed, setFailed] = useState<SettingField>();
  const [available, setAvailable] = useState<readonly State['harness'][]>(ALL_HARNESSES);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedId = useId();
  const sections = useRef<Partial<Record<Key, HTMLElement | null>>>({});
  const live = useRef(true);
  // Names and choices come from the host; read again after a rename or hide so every picker follows at once.
  const refreshHarnesses = useCallback(() => {
    if (loadHarnessCatalog) void loadHarnessCatalog().then(next => { if (live.current && next.length) setKnownHarnessCatalog(next); }, () => {});
    if (loadAvailableHarnesses) void loadAvailableHarnesses().then(next => { if (live.current && next.length) { setAvailable(next); setKnownAvailableHarnesses(next); } }, () => {});
  }, [loadAvailableHarnesses, loadHarnessCatalog]);
  // Also on a reset or an edit made elsewhere (YAML, a remote page), not only on this page's own save.
  const overrides = JSON.stringify([snapshot.value?.builtinHarnesses ?? {}, snapshot.value?.customHarnessOverrides ?? {}]);
  useEffect(() => { live.current = true; refreshHarnesses(); return () => { live.current = false; }; }, [refreshHarnesses, overrides]);
  const value = snapshot.value;
  if (snapshot.status !== 'ready' || !value) return <div className="hp-set">
    <h2 className="hp-set-page">{t('settingsNav')}</h2>
    <p className="hp-set-intro">{snapshot.status === 'loading' ? t('loading') : t('settingsUnavailable')}</p>
  </div>;
  const disabled = !snapshot.writable;
  const savedDefault = value.defaultHarness ?? 'last';
  const defaultOptions: readonly State['harness'][] = savedDefault !== 'last' && !available.includes(savedDefault as State['harness'])
    ? [...available, savedDefault as State['harness']] : available;
  // A field present in the profile's own layer is an override, even when it equals the default.
  const user = typeof snapshot.user === 'object' && snapshot.user !== null ? snapshot.user as Record<string, unknown> : {};
  const settle = (field: SettingField, work: Promise<boolean>) => { setFailed(undefined); void work.then(ok => { if (!ok) setFailed(field); }, () => setFailed(field)); };
  const label = (field: SettingField) => t(`setting.${field}` as Key);
  const badge = <span className="hp-set-badge">{t('settingsNextLaunch')}</span>;
  // kind: wide puts the control under the copy, field is one cell of the advanced grid, warn is the debug-output callout.
  const row = (field: SettingField, control: ReactNode, kind?: 'wide' | 'field' | 'warn', note?: ReactNode) => <div key={field} className={`hp-set-row${kind ? ` hp-set-${kind}` : ''}`}>
    <div className="hp-set-copy">
      <div className="hp-set-title"><span>{label(field)}</span>
        {NEXT_LAUNCH_FIELDS.has(field) && badge}
        {field in user && <button type="button" className="hp-set-reset" disabled={disabled} onClick={() => settle(field, form.unset(field))}><Reset />{t('settingsReset')}</button>}
      </div>
      <div className="hp-set-hint">{t(`setting.${field}.hint` as Key)}</div>
      {failed === field && <div role="alert" className="hp-set-error">{t('settingsRejected')}</div>}
    </div>
    <div className="hp-set-control">{control}</div>
    {note}
  </div>;
  const number = (field: SettingField) => {
    const unit = t(`unit.${/(Seconds|Minutes|Chars)$/.exec(field)![1]}` as Key);
    return <span className="hp-set-unit">
      <DraftInput numeric value={String(value[field])} label={t('settingsWithUnit', { name: label(field), unit })} disabled={disabled} onCommit={draft => {
        const parsed = Number(draft.trim());
        if (!draft.trim() || !Number.isInteger(parsed) || parsed < 0) setFailed(field); else settle(field, form.set(field, parsed));
      }} />
      <span aria-hidden>{unit}</span>
    </span>;
  };
  const toggle = (field: SettingField, off = false) => <Toggle checked={value[field] === true} label={label(field)} disabled={disabled || off} onChange={next => settle(field, form.set(field, next))} />;
  const group = (title: typeof SETTING_GROUPS[number], rows: ReactNode) => <section ref={node => { sections.current[title] = node; }} className="hp-set-group" aria-label={t(title)}>
    <h3 className="hp-set-head">{t(title)}</h3><div className="hp-set-card">{rows}</div>
  </section>;
  const jump = (title: Key) => sections.current[title]?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  return <div className="hp-set">
    <h2 className="hp-set-page">{t('settingsNav')}</h2>
    <p className="hp-set-intro">{t('settingsIntro')}</p>
    {disabled ? <p className="hp-set-intro" role="note">{t('settingsReadOnly')}</p>
      : !failed && <p className="hp-set-saved"><Check />{t('settingsSaved')}</p>}
    <nav className="hp-set-nav" aria-label={t('settingsSections')}>
      {SETTING_GROUPS.map(title => <button key={title} type="button" onClick={() => jump(title)}>{t(title)}</button>)}
    </nav>
    {group('settingsGroup.sessions', <>
      {row('defaultHarness', <SettingSelect label={label('defaultHarness')} disabled={disabled} value={savedDefault}
        options={[{ value: 'last', label: t('lastHarness') }, ...defaultOptions.map(id => ({ value: id, label: harnessLabel(id, t) }))]}
        onChange={next => settle('defaultHarness', form.set('defaultHarness', next))} />)}
      {row('builtinHarnesses', <BuiltinHarnessEditor value={value.builtinHarnesses ?? {}} available={available} disabled={disabled} t={t}
        configs={value.harnessConfigs ?? {}} load={loadDispatchModels} onConfigChange={next => settle('builtinHarnesses', form.set('harnessConfigs', next))}
        onChange={next => settle('builtinHarnesses', form.set('builtinHarnesses', next).then((ok: boolean) => { if (ok) refreshHarnesses(); return ok; }))} />, 'wide')}
      {catalog.some(item => item.custom) && row('customHarnessOverrides', <CustomHarnessEditor catalog={catalog} value={value.customHarnessOverrides ?? {}} available={available} disabled={disabled} t={t}
        configs={value.harnessConfigs ?? {}} load={loadDispatchModels} onConfigChange={next => settle('customHarnessOverrides', form.set('harnessConfigs', next))}
        onChange={next => settle('customHarnessOverrides', form.set('customHarnessOverrides', next).then((ok: boolean) => { if (ok) refreshHarnesses(); return ok; }))} />, 'wide',
        <p className="hp-set-note"><Info />{t('customHarnessYaml')}</p>)}
      {row('idleCloseSeconds', number('idleCloseSeconds'))}
      {row('autoResume', toggle('autoResume'))}
      {row('autoResumeDelayMinutes', number('autoResumeDelayMinutes'))}
      {row('sidebarAgentBoard', toggle('sidebarAgentBoard'))}
      {row('progressFeedback', toggle('progressFeedback'))}
      {row('progressFeedbackText', <DraftInput multiline value={value.progressFeedbackText ?? ''} label={label('progressFeedbackText')} disabled={disabled || !value.progressFeedback}
        onCommit={draft => settle('progressFeedbackText', form.set('progressFeedbackText', draft))} />, 'wide')}
    </>)}
    {group('settingsGroup.team', <>
      {row('dispatchModels', <DispatchModelEditor available={available} value={value.dispatchModels ?? {}} permissions={value.dispatchPermissions ?? {}} load={loadDispatchModels} disabled={disabled} t={t}
        onChange={next => settle('dispatchModels', form.set('dispatchModels', next))}
        // Both halves share the one row, so a rejected permission edit shows there too.
        onPermissionChange={next => settle('dispatchModels', form.set('dispatchPermissions', next))} />, 'wide')}
    </>)}
    {group('settingsGroup.advanced', <>
      <button type="button" className="hp-set-fold" aria-expanded={advancedOpen} aria-controls={advancedId} onClick={() => setAdvancedOpen(!advancedOpen)}>
        <span className="hp-set-fold-title">{t('settingsAdvancedTitle')}</span>
        <span className="hp-set-fold-meta">{t('settingsAdvancedMeta', { count: ADVANCED_FIELDS.length })}</span>
        <Chevron open={advancedOpen} />
      </button>
      {advancedOpen && <div id={advancedId} className="hp-set-fold-body">
        <div className="hp-set-fields">{ADVANCED_FIELDS.map(field => row(field, number(field), 'field'))}</div>
        {row('acpStderr', toggle('acpStderr'), 'warn')}
      </div>}
    </>)}
    {group('settingsGroup.about', <>
      <div className="hp-set-row hp-set-meta-row">
        <span className="hp-set-title">{t('aboutPackage')}</span>
        <span className="hp-set-meta-val">{pkgMeta.name} · v{pkgMeta.version}</span>
      </div>
      <div className="hp-set-row hp-set-meta-row">
        <span className="hp-set-title">{t('aboutGitRepo')}</span>
        <a className="hp-set-link" href={ABOUT_LINKS.git} target="_blank" rel="noopener noreferrer">{ABOUT_LINKS.git}</a>
      </div>
      <div className="hp-set-row hp-set-meta-row">
        <span className="hp-set-title">{t('aboutNpmRepo')}</span>
        <a className="hp-set-link" href={ABOUT_LINKS.npm} target="_blank" rel="noopener noreferrer">{ABOUT_LINKS.npm}</a>
      </div>
      <div className="hp-set-row hp-set-meta-row">
        <span className="hp-set-title">{t('aboutForkFrom')}</span>
        <a className="hp-set-link" href={ABOUT_LINKS.upstream} target="_blank" rel="noopener noreferrer">{ABOUT_LINKS.upstream}</a>
      </div>
      <div className="hp-set-row hp-set-meta-row">
        <span className="hp-set-title">{t('aboutLicense')}</span>
        <span className="hp-set-meta-val">{pkgMeta.license}</span>
      </div>
    </>)}
  </div>;
}

// ---- right sidebar tab: Harness subagents, newest first; one poll per session serves the tab body and its chip ----
type SubagentsTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'harness'> & { sessionId: string; load(): Promise<Subagents> };
type SubagentsTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<'harness'> & { sessionId: string; load(): Promise<Subagents> };

/** One session's list while anything watches it: the last answer, its listeners, and how many of them are on screen. */
type SubagentFeed = { value?: Subagents; listeners: Set<() => void>; watching: number; timer?: ReturnType<typeof setInterval>; load: () => Promise<Subagents> };
const subagentFeeds = new Map<string, SubagentFeed>();
/**
 * One poll per session, shared by the panel and its chip, and only while one of them is on screen: a hidden tab, a
 * collapsed sidebar, or a session kept in the background reads the last answer without asking the host again.
 */
function subscribeSubagents(sessionId: string, load: () => Promise<Subagents>, watching: boolean, publish: () => void): () => void {
  const known = subagentFeeds.get(sessionId);
  // Nothing cached and nothing on screen: the hidden reader parks without touching the host or the store.
  if (!known && !watching) return () => {};
  const opened = known ?? { listeners: new Set<() => void>(), watching: 0, load };
  opened.load = load;
  subagentFeeds.set(sessionId, opened);
  opened.listeners.add(publish);
  if (watching) {
    opened.watching += 1;
    if (!opened.timer) {
      const tick = () => { void opened.load().then(next => { opened.value = next; for (const listener of opened.listeners) listener(); }).catch(() => {}); };
      tick();
      opened.timer = setInterval(tick, 2_000);
    }
  }
  return () => {
    opened.listeners.delete(publish);
    if (watching) opened.watching -= 1;
    if (opened.watching) return;
    clearInterval(opened.timer);
    opened.timer = undefined;
    if (opened.listeners.size) return;
    if (subagentFeeds.get(sessionId) === opened) subagentFeeds.delete(sessionId);
  };
}
function useSubagents(sessionId: string, load: () => Promise<Subagents>, watching: boolean): Subagents | undefined {
  const latest = useRef(load); latest.current = load;
  const subscribe = useCallback((publish: () => void) => subscribeSubagents(sessionId, () => latest.current(), watching, publish), [sessionId, watching]);
  const snapshot = () => subagentFeeds.get(sessionId)?.value;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
/** A one-second clock, running only while a subagent is; the panel times it and its silence from the same reading. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}
/** Whole seconds since an ISO stamp, clamped to zero: a stamp the clock cannot read counts as just now, never `NaN`. */
const elapsed = (from: string, to: number): number => {
  const ms = to - Date.parse(from);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1_000)) : 0;
};
/** A duration the way the host's subagent catalog reads it: seconds, then minutes with seconds, then hours with minutes. */
const durationText = (seconds: number, t: T): string => seconds < 60 ? t('time.seconds', { seconds })
  : seconds < 3_600 ? t('time.minutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
  : t('time.hours', { hours: Math.floor(seconds / 3_600), minutes: Math.floor(seconds % 3_600 / 60) });
/** What a subagent is doing now: the title of its last tool call, or the opening of its last message or thought. */
const currentStep = (agent: Subagents[number]): string | undefined => {
  const last = agent.entries.at(-1);
  if (!last) return undefined;
  const step = last.kind === 'tool' ? last.title : last.text.replace(/\s+/g, ' ').trim();
  return step ? step.slice(0, 160) : undefined;
};

/** One subagent: its state chip, and — while it runs — the step it is on and how long that step has been silent. */
export function SubagentRow({ agent, now, expanded, onToggle, t }: { agent: Subagents[number]; now: number; expanded: boolean; onToggle(): void; t: T }) {
  const running = agent.status === 'running';
  const seconds = running ? elapsed(agent.startedAt, now) : elapsed(agent.startedAt, Date.parse(agent.finishedAt ?? agent.updatedAt));
  // A resumed session replays its subagents without their original clock, so a sub-second reading is left off rather than printed as "0 秒".
  const duration = !running && seconds === 0 ? undefined : durationText(seconds, t);
  const step = running ? currentStep(agent) ?? t('subagentStarting') : undefined;
  return <section className="hp-sub-agent">
    <button type="button" className="hp-sub-head" aria-expanded={expanded} onClick={onToggle}>
      <span className={`hp-sub-dot hp-sub-${agent.status}`} aria-hidden />
      <span className="hp-sub-name">{agent.name}</span>
      <span className={`hp-sub-chip hp-sub-chip-${agent.status}`} title={duration === undefined ? undefined : t(running ? 'subagentSince' : 'subagentTook', { time: duration })}>
        {t(`subagent.${agent.status}`)}{duration && <span className="hp-sub-elapsed">{duration}</span>}
      </span>
      <Chevron open={expanded} />
    </button>
    {agent.task && <p className={expanded ? 'hp-sub-task' : 'hp-sub-task hp-sub-clamp'}>{agent.task}</p>}
    {step && <p className="hp-sub-live">
      <span className="hp-sub-live-dot" aria-hidden />
      <span className="hp-sub-live-step" title={step}>{step}</span>
      <span className="hp-sub-live-age">{t('time.ago', { time: durationText(elapsed(agent.updatedAt, now), t) })}</span>
    </p>}
    {expanded && <div className="hp-sub-entries">
      {!agent.entries.length && <p className="hp-muted">{t('subagentNoActivity')}</p>}
      {agent.entries.map((entry, index) => entry.kind === 'tool'
        ? <details key={index} className="hp-sub-tool"><summary><span className={`hp-sub-dot hp-sub-${entry.status}`} aria-hidden />{entry.title}</summary>{entry.output && <pre>{entry.output}</pre>}</details>
        : <p key={index} className={entry.kind === 'thought' ? 'hp-sub-text hp-muted' : 'hp-sub-text'}>{entry.text}</p>)}
    </div>}
  </section>;
}

export function SubagentsTab({ useTabInfo, sessionId, load, t }: SubagentsTabProps) {
  const { tab } = useTabInfo();
  const list = useSubagents(sessionId, load, tab.visible);
  const [open, setOpen] = useState<string>();
  const running = list?.some(agent => agent.status === 'running') ?? false;
  const now = useNow(running);
  if (!list) return <div className="hp-sub-empty">{t('loading')}</div>;
  if (!list.length) return <div className="hp-sub-empty">{t('subagentsEmpty')}</div>;
  return <div className="hp-sub">
    {[...list].reverse().map(agent => <SubagentRow key={agent.id} agent={agent} now={now} expanded={open === agent.id} t={t}
      onToggle={() => setOpen(open === agent.id ? undefined : agent.id)} />)}
  </div>;
}

/** The tab's chip: the same list, so a running subagent shows without opening the panel or switching its pane's tab. */
export function SubagentsTitle({ useTabInfo, sessionId, load, t }: SubagentsTitleProps) {
  const { tab } = useTabInfo();
  const list = useSubagents(sessionId, load, tab.visible);
  const running = list?.filter(agent => agent.status === 'running').length ?? 0;
  return <>
    {t('subagents')}
    {running > 0 && <span className="hp-sub-badge" title={t('subagentsRunning', { count: running })}>
      <span className="hp-sub-live-dot" aria-hidden />{running}
    </span>}
  </>;
}

function ExternalOnboarding({ complete }: PropsRuntime<'settings.onboarding'>) {
  useEffect(() => { complete(); }, [complete]);
  return null;
}

/* Copied from the host's ModelSelect.module.css / PermissionSelect.module.css / ContextMeter.module.css so the
   plugin controls read as the same material: 28px r24 chips, r20 menus, 40px cells, 38px options, r12 panels. */
// The host ContextMeter (DSH native sessions) has no tier classes; its aria-label carries the reading (capped at 100%),
// so the same scarcity colors key on it: zh `上下文已用 N%`, en `N% of context used`.
const hostContextRing = (from = 0, to = 100) => from === 0 && to === 100
  ? 'button[aria-label^="上下文已用 "],button[aria-label$="% of context used"]'
  : Array.from({ length: to - from + 1 }, (_, i) => `button[aria-label="上下文已用 ${from + i}%"],button[aria-label="${from + i}% of context used"]`).join(',');
const nativeContextColors = `${hostContextRing()}{--hp-usage-color:var(--dsw-alias-state-success-primary)}
${hostContextRing(70, 89)}{--hp-usage-color:var(--dsw-alias-state-warn-primary)}
${hostContextRing(90, 100)}{--hp-usage-color:var(--dsw-alias-state-error-primary)}
:is(${hostContextRing()})>svg>circle:first-child{stroke:var(--hp-usage-color);stroke-opacity:.2}
:is(${hostContextRing()})>svg>circle:last-child{stroke:var(--hp-usage-color)}
[data-composer-dock]:has(.hp-ring)>:not([data-slot]):not(.hp-anchor):has(button[aria-label^="上下文已用 "]:not(.hp-ring),button[aria-label$="% of context used"]:not(.hp-ring)){display:none}`;
const styles = `
.hp-root{display:flex;align-items:center;gap:12px;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.hp-anchor{position:relative;display:inline-flex;min-width:0}
.hp-chip{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:220px;height:28px;padding:0 4px 0 8px;border:none;border-radius:24px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer}
.hp-chip:hover:not(:disabled),.hp-chip[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover)}
.hp-chip:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
.hp-chip:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
.hp-chip:disabled .hp-chevron{color:var(--dsw-alias-label-dimmed)}
.hp-chip svg{flex:none}
.hp-chip-icon{display:inline-flex;flex:0 0 auto}.hp-chip-icon svg{width:14px;height:14px}
.hp-option-icon{display:inline-flex;flex:none;width:16px;height:16px;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}
.hp-chip-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hp-chip-effort{flex-shrink:1000;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-caption)}
.hp-model-seat .hp-chip-effort{flex-shrink:0}
.hp-chip.hp-warn,.hp-figure.hp-warn{color:var(--dsw-alias-state-warn-label)}.hp-chip.hp-danger,.hp-figure.hp-danger{color:var(--dsw-alias-state-error-primary)}
.hp-chevron{flex:none;color:var(--dsw-alias-label-caption);transition:transform 120ms ease}
.hp-chevron-open{transform:rotate(180deg)}
.hp-quota-ring{flex:none}
.hp-bar-fill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-state-success-primary)}
.hp-bar-fill.hp-warn{background:var(--dsw-alias-state-warn-primary)}.hp-bar-fill.hp-danger{background:var(--dsw-alias-state-error-primary)}
.hp-menu{position:absolute;bottom:calc(100% + 8px);z-index:100;display:flex;flex-direction:column;box-sizing:border-box;width:max-content;min-width:min(240px,calc(100vw - 32px));max-width:min(420px,calc(100vw - 32px));max-height:min(360px,calc(100dvh - 96px));overflow-y:auto;padding:4px;border:0;border-radius:20px;background:var(--dsw-specific-menu);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);text-align:left;-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);backdrop-filter:var(--dsw-menu-backdrop-filter)}
.hp-menu-left,.hp-panel-left{left:0}.hp-menu-right,.hp-panel-right{right:0}
.hp-cell{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;height:40px;padding:0 10px;border:none;border-radius:10px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;text-align:left;cursor:pointer}
.hp-cell:hover{background:var(--dsw-alias-interactive-bg-hover)}
.hp-cell-label{flex:0 0 auto;white-space:nowrap}
.hp-dispatch.hp-set-builtins{overflow:visible}.hp-dispatch .hp-anchor{display:flex;flex:1 1 auto;min-width:0}.hp-dispatch .hp-chip{flex:1 1 auto;max-width:none;height:32px;padding:0 8px 0 10px;border:.5px solid var(--dsw-alias-border-l4);border-radius:8px;background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-3));color:var(--dsw-alias-label-primary);font-size:14px;font-weight:400}.hp-dispatch .hp-chip .hp-chevron{margin-left:auto}.hp-dispatch .hp-chip:hover:not(:disabled),.hp-dispatch .hp-chip[aria-expanded=true]{background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-3));border-color:var(--dsw-alias-border-l3)}.hp-dispatch .hp-chip:disabled{color:var(--dsw-alias-label-tertiary)}.hp-cell-switch{position:relative;justify-content:space-between;gap:16px;cursor:default}.hp-cell-switch:hover{background:transparent}.hp-team-label{display:inline-flex;align-items:center;gap:4px;flex:1 1 auto;min-width:0}.hp-team-label>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis}.hp-cell-switch .hp-team-info{position:relative;z-index:1;flex:none;width:20px;height:20px;padding:0;color:var(--dsw-alias-label-caption)}.hp-cell-switch .hp-team-switch{position:static;flex:none}.hp-team-switch::after{content:'';position:absolute;inset:0;border-radius:10px}.hp-cell-switch:has(.hp-team-switch:focus-visible){background:var(--dsw-alias-interactive-bg-hover)}@media (hover:hover){.hp-cell-switch:has(.hp-team-switch:not(:disabled)):hover{background:var(--dsw-alias-interactive-bg-hover)}}
.hp-cell-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--dsw-alias-label-tertiary)}
.hp-cell-chevron,.hp-cell-back{display:inline-flex;flex:0 0 auto;color:var(--dsw-alias-label-tertiary)}
.hp-separator{height:.5px;margin:4px 0;background:var(--dsw-alias-border-l2)}
/* A menu is a column with a height cap: a row that could shrink is squeezed under its own text once the list overflows. */
.hp-menu>*{flex-shrink:0}
/* The rows of a menu that gives at its ends sit in one body (useRubberBand): drawn aside past the top or bottom with
   damping and sprung back on release, while the shell — background, radius, shadow — stays where it is. */
.hp-menu-body{display:flex;flex-direction:column}
.hp-menu-body>*{flex-shrink:0}
.hp-menu-back{transition:transform 340ms cubic-bezier(.3,.9,.35,1.05)}
.hp-option{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;min-height:38px;padding:6px 8px;border:none;border-radius:10px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}
.hp-option:hover:not(:disabled),.hp-option:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover)}
.hp-option:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}
.hp-option-copy{display:flex;flex:1;flex-direction:column;min-width:0}
.hp-option-heading{display:flex;align-items:center;gap:8px;min-width:0}
.hp-option-name{flex:1;min-width:0;overflow:hidden;font-size:14px;line-height:20px;font-weight:500;text-overflow:ellipsis;white-space:nowrap}
.hp-option-billing{flex:none;white-space:nowrap;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}
.hp-model-status{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:#999}
.hp-model-status[data-status=green]{background:#55b783}
.hp-model-status[data-status=yellow]{background:#e6b34b}
.hp-model-status[data-status=red]{background:#e76b6b}
.hp-option-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.hp-check{display:grid;place-items:center;flex:0 0 18px;color:var(--dsw-alias-label-primary)}
.hp-status,.hp-empty{padding:10px;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}
.hp-error{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:4px;padding:7px 8px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.hp-retry{flex:0 0 auto;padding:0;border:none;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}
.hp-ring{display:inline-flex;align-items:center;gap:6px;flex:none;padding:1px 8px;border:none;border-radius:24px;background:transparent;color:var(--dsw-alias-label-tertiary);font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);font-variant-numeric:tabular-nums;line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));white-space:nowrap;cursor:pointer}
.hp-ring:hover,.hp-ring[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.hp-quota-ring,.hp-ring{--hp-usage-color:var(--dsw-alias-state-success-primary)}
.hp-quota-ring.hp-warn,.hp-ring.hp-warn{--hp-usage-color:var(--dsw-alias-state-warn-primary)}
.hp-quota-ring.hp-danger,.hp-ring.hp-danger{--hp-usage-color:var(--dsw-alias-state-error-primary)}
.hp-track{fill:none;stroke:var(--hp-usage-color);stroke-opacity:.2;stroke-width:2}
.hp-fill{fill:none;stroke:var(--hp-usage-color);stroke-width:2;stroke-linecap:round}
${nativeContextColors}
.hp-panel{position:absolute;bottom:calc(100% + 8px);z-index:100;box-sizing:border-box;width:264px;max-width:calc(100vw - 32px);max-height:calc(100dvh - 96px);overflow-y:auto;padding:12px;border:0;border-radius:12px;background:var(--dsw-specific-menu);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:20px;font-weight:400;color:var(--dsw-alias-label-secondary);text-align:left;white-space:normal;cursor:default;-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);backdrop-filter:var(--dsw-menu-backdrop-filter)}
.hp-panel-head{display:flex;align-items:center;gap:6px}
.hp-directory-trigger{display:inline-flex;align-items:center;gap:5px;min-height:28px;padding:3px 7px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer}
.hp-directory-trigger:hover,.hp-directory-trigger:focus-visible,.hp-directory-trigger[aria-expanded=true]{color:var(--dsw-alias-label-primary)}
.hp-directory-trigger svg{flex:none;width:14px;height:14px}
@container (max-width:480px){.hp-directory-label{display:none}}
/* Narrow composer row (the host's 460px cut): the host drops the permission mode's text there and keeps only its glyph;
   keep the text whole, as external Harness sessions show it, and make room by dropping the quota chip's words. */
@container (max-width:460px){[class*="_modes"]{flex-shrink:0}[class*="_modes"] [class*="_triggerLabel"]{display:block!important}.hp-quota-word{display:none}.hp-root{gap:6px}}
.hp-panel.hp-directory-panel{--hp-directory-width:min(420px,calc(100vw - 32px));position:fixed;inset:auto;z-index:1100;top:calc(anchor(bottom) + 8px);left:clamp(16px,calc(anchor(right) - var(--hp-directory-width)),calc(100vw - 16px - var(--hp-directory-width)));position-try-fallbacks:--hp-directory-above,--hp-directory-window;width:var(--hp-directory-width);max-height:calc(100dvh - max(16px,var(--dsh-frame-overlay-top,16px)) - 16px);overflow-y:auto}
.hp-directory-panel[data-hp-menu-surface]{background:transparent}
@position-try --hp-directory-above{top:auto;bottom:calc(anchor(top) + 8px)}
@position-try --hp-directory-window{position-area:none;top:max(16px,var(--dsh-frame-overlay-top,16px));left:16px;right:16px;bottom:16px;margin:0;justify-self:safe end;align-self:safe start}
.hp-directory-path{margin-top:8px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}
.hp-panel-icon{display:inline-flex;color:var(--dsw-alias-label-tertiary)}
.hp-panel-title{font-weight:500;color:var(--dsw-alias-label-primary)}
.hp-figure{margin-left:auto;font-weight:500;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.hp-percent{font-weight:500;color:var(--dsw-alias-label-primary)}.hp-percent.hp-warn{color:var(--dsw-alias-state-warn-label)}.hp-percent.hp-danger{color:var(--dsw-alias-state-error-primary)}
.hp-muted{color:var(--dsw-alias-label-tertiary)}
.hp-bar{display:flex;margin:8px 0 6px;height:4px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden}
.hp-bar-context{margin:10px 0 12px}
.hp-bar-messages{background:var(--dsw-static-blue-450)}.hp-bar-messages.hp-warn{background:var(--dsw-alias-state-warn-primary)}.hp-bar-messages.hp-danger{background:var(--dsw-alias-state-error-primary)}
.hp-rows{margin:6px 0 0}
.hp-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:2px 0}
.hp-row.hp-muted>span:last-child:not(:first-child){flex:none;white-space:nowrap}
.hp-row dt{color:var(--dsw-alias-label-secondary)}
.hp-row dd{margin:0;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.hp-section{margin-top:12px;padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l2)}
.hp-foot{margin-top:10px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-caption);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hp-sub{display:flex;flex-direction:column;gap:8px;height:100%;box-sizing:border-box;overflow:auto;padding:12px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.hp-sub-empty{padding:24px 16px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);text-align:center}
.hp-sub-agent{border-radius:12px;background:var(--dsw-alias-interactive-bg-hover)}
.hp-sub-head{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:6px 10px;border:none;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.hp-sub-name{flex:1;min-width:0;overflow:hidden;font-weight:500;text-overflow:ellipsis;white-space:nowrap}
.hp-sub-chip{flex:none;display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 8px;border-radius:10px;font-size:12px;line-height:20px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}
/* Chip fill and text come from one state color, as the host's state tags do. */
.hp-sub-chip-running{color:var(--dsw-static-blue-450);background:color-mix(in srgb,var(--dsw-static-blue-450) 12%,transparent)}
.hp-sub-chip-completed{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent)}
.hp-sub-chip-failed{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
.hp-sub-chip-cancelled{background:var(--dsw-alias-interactive-bg-active)}
.hp-sub-elapsed:before{content:"·";margin-right:4px}
.hp-sub-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-dimmed)}
.hp-sub-running{background:var(--dsw-static-blue-450);animation:hp-pulse 1.2s ease-in-out infinite}.hp-sub-completed{background:var(--dsw-alias-state-success-primary)}.hp-sub-failed{background:var(--dsw-alias-state-error-primary)}
@keyframes hp-pulse{50%{opacity:.35}}
.hp-sub-live{display:flex;align-items:center;gap:6px;margin:0;padding:0 10px 8px 26px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.hp-sub-live-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-static-blue-450);animation:hp-pulse 1.2s ease-in-out infinite}
.hp-sub-live-step{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.hp-sub-live-age{flex:none;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.hp-sub-badge{display:inline-flex;align-items:center;gap:4px;margin-left:6px;color:var(--dsw-static-blue-450);font-variant-numeric:tabular-nums}
@media (prefers-reduced-motion:reduce){.hp-sub-running,.hp-sub-live-dot{animation:none}}
/* The task's own spacing is a margin, so the two-line clamp clips on the line box instead of letting half of the next line show through its padding. */
.hp-sub-task{margin:0 0 8px;padding:0 10px 0 26px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}
.hp-sub-clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.hp-sub-entries{display:flex;flex-direction:column;gap:6px;padding:8px 10px 10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.hp-sub-text{margin:0;white-space:pre-wrap;word-break:break-word}
.hp-sub-tool summary{display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.hp-sub-tool pre{max-height:240px;margin:4px 0 0;padding:8px;overflow:auto;border-radius:8px;background:var(--dsw-specific-menu);font-size:12px;line-height:18px;white-space:pre-wrap;word-break:break-word}
.hp-secret{position:absolute;bottom:100%;left:0;z-index:110;max-height:60vh;overflow:auto;width:340px;max-width:calc(100vw - 32px);box-sizing:border-box;padding:16px;border-radius:12px;background:var(--dsw-specific-menu);box-shadow:var(--dsw-elevation-prominent);font-size:14px;-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);backdrop-filter:var(--dsw-menu-backdrop-filter)}.hp-secret input,.hp-secret select{display:block;box-sizing:border-box;width:100%;margin-top:4px}.hp-secret p{font-size:12px}.hp-fieldset{display:contents;border:0;margin:0;padding:0;min-width:0}.hp-fieldset button:disabled{color:var(--dsw-alias-label-tertiary)}.hp-fieldset button:disabled [class*="chevron"]{color:var(--dsw-alias-label-dimmed)}.hp-alert{max-width:360px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
@keyframes hp-spin{to{transform:rotate(360deg)}}
.hp-spinner{display:inline-block;width:13px;height:13px;border:1.8px solid currentColor;border-right-color:transparent;border-radius:50%;animation:hp-spin .65s linear infinite;flex-shrink:0}
.hp-user-editable{position:relative}
.hp-user-editable>div>div:last-child{padding-right:calc(36px + var(--dsh-content-font-delta,0px))}
.hp-edit-action{position:absolute;right:0;bottom:0;display:inline-flex;align-items:center;justify-content:center;width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));padding:6px;border:none;border-radius:28px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background-color 100ms ease,color 100ms ease}
.hp-edit-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.hp-edit-action:disabled{opacity:.5;cursor:default}
.hp-user-actions{position:absolute;right:0;bottom:0;display:flex;gap:2px}
.hp-user-actions .hp-edit-action{position:static}
.hp-rewind{box-sizing:border-box;margin:10px 0 0 auto;padding:14px 16px;width:min(100%,560px);border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-specific-bubble);font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.hp-rewind-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.hp-rewind-head strong{font-size:13.5px;font-weight:600}
.hp-rewind-close{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:12px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:15px;line-height:1}
.hp-rewind-close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.hp-rewind-loading{display:flex;align-items:center;gap:8px;padding:12px 2px;color:var(--dsw-alias-label-secondary)}
.hp-rewind-modes{display:flex;flex-direction:column;gap:6px;margin-bottom:10px}
.hp-rewind-mode{display:flex;align-items:flex-start;gap:10px;width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease}
.hp-rewind-mode:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.hp-rewind-mode[aria-checked='true']{border-color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.hp-rewind-mode:disabled{opacity:.48;cursor:not-allowed}
.hp-rewind-radio{width:14px;height:14px;margin-top:3px;border:1.5px solid var(--dsw-alias-label-tertiary);border-radius:50%;flex-shrink:0;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center}
.hp-rewind-mode[aria-checked='true'] .hp-rewind-radio{border-color:var(--dsw-alias-label-primary)}
.hp-rewind-mode[aria-checked='true'] .hp-rewind-radio::after{content:'';width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-primary)}
.hp-rewind-mode-body{display:flex;flex-direction:column;gap:1px;min-width:0}
.hp-rewind-mode-title{font-weight:500;font-size:13px;color:var(--dsw-alias-label-primary)}
.hp-rewind-mode-desc{font-size:12px;color:var(--dsw-alias-label-secondary)}
.hp-rewind-files{margin:8px 0 0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:rgba(127,127,127,.05)}
.hp-rewind-files-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:6px}
.hp-rewind-files-list{list-style:none;margin:0;padding:0;max-height:132px;overflow:auto;display:flex;flex-direction:column;gap:3px}
.hp-rewind-file{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;line-height:1.45;min-width:0}
.hp-rewind-file-left{display:flex;align-items:center;gap:6px;min-width:0}
.hp-rewind-badge{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:4px;font-size:10px;font-weight:600;flex-shrink:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.hp-rewind-badge-M{background:rgba(234,179,8,.16);color:#d99b00}
.hp-rewind-badge-A{background:rgba(34,197,94,.16);color:#22a559}
.hp-rewind-badge-D{background:rgba(239,68,68,.16);color:#e05252}
.hp-rewind-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-primary)}
.hp-rewind-stat{display:inline-flex;align-items:center;gap:5px;flex-shrink:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
.hp-stat-add{color:#22a559}
.hp-stat-del{color:#e05252}
.hp-stat-bin{color:var(--dsw-alias-label-tertiary)}
.hp-rewind-diff-toggle{margin-top:8px;padding:0;border:none;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.hp-rewind-diff-toggle:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.hp-rewind-diff{margin:8px 0 0;padding:8px 0;max-height:240px;overflow:auto;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:rgba(0,0,0,.14);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.5}
.hp-diff-line{padding:0 10px;white-space:pre-wrap;overflow-wrap:anywhere}
.hp-diff-add{background:rgba(34,197,94,.12);color:#34c769}
.hp-diff-del{background:rgba(239,68,68,.12);color:#f06565}
.hp-diff-hunk{color:var(--dsw-alias-label-tertiary);background:rgba(127,127,127,.08)}
.hp-diff-head{color:var(--dsw-alias-label-secondary);font-weight:600;padding-top:4px}
.hp-rewind-conflict{margin:8px 0 0;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-state-error-primary);background:rgba(239,68,68,.08);font-size:12px;color:var(--dsw-alias-state-error-primary)}
.hp-rewind-conflict ul{margin:4px 0 0;padding-left:18px;max-height:100px;overflow:auto;overflow-wrap:anywhere}
.hp-rewind-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px}
.hp-rewind-hint{font-size:12px;color:var(--dsw-alias-label-tertiary)}
@media (hover:hover){
[data-chat-flow-kind='user']:has(~ :is([data-chat-flow-kind='user'],[data-chat-flow-kind='steering'])) .hp-edit-action{opacity:0;transition:opacity 80ms ease}
[data-chat-flow-kind='user']:has(~ :is([data-chat-flow-kind='user'],[data-chat-flow-kind='steering'])):is(:hover,:focus-within) .hp-edit-action{opacity:1}
}
.hp-edit{display:flex;flex-direction:column;gap:6px;margin-left:auto;width:min(100%,720px)}
.hp-edit-card{display:flex;flex-direction:column;gap:10px;padding:14px 14px 10px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-specific-bubble);transition:border-color 120ms ease}
.hp-edit-card:focus-within{border-color:var(--dsw-alias-border-l3)}
.hp-edit textarea{box-sizing:border-box;width:100%;min-height:54px;max-height:260px;padding:0;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px));resize:none;outline:none}
.hp-edit-chips{display:flex;flex-wrap:wrap;gap:6px}
.hp-edit-chip{display:inline-flex;align-items:center;gap:6px;max-width:200px;height:26px;padding:0 6px 0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:rgba(127,127,127,.08);font-size:12px;color:var(--dsw-alias-label-secondary)}
.hp-edit-chip img{width:18px;height:18px;object-fit:cover;border-radius:4px;flex-shrink:0}
.hp-edit-chip-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hp-edit-chip button{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:13px;line-height:1}
.hp-edit-chip button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.hp-edit-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:2px}
.hp-edit-tools{display:flex;align-items:center;gap:8px}
.hp-edit-icon{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:none;border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background-color 100ms ease,color 100ms ease,opacity 100ms ease}
.hp-edit-icon:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.hp-edit-icon:disabled{opacity:.38;cursor:default}
.hp-edit-restore{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease,color 120ms ease,opacity 100ms ease}
.hp-edit-restore:hover:not(:disabled):not([aria-pressed='true']){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.hp-edit-restore[aria-pressed='true']{border-color:var(--dsw-alias-brand-primary,#4D6BFE);background:rgba(77,107,254,.16);color:var(--dsw-alias-brand-primary,#4D6BFE)}
.hp-edit-restore:disabled{opacity:.35;cursor:not-allowed}
.hp-edit-submit{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:none;border-radius:9px;background:var(--dsw-alias-label-primary);color:var(--dsw-specific-bubble);cursor:pointer;transition:background-color 100ms ease,opacity 100ms ease}
.hp-edit-submit:hover:not(:disabled){background:var(--dsw-alias-label-secondary)}
.hp-edit-submit:disabled{opacity:.38;cursor:default}
.hp-tip-wrap{position:relative;display:inline-flex}
.hp-tip{position:absolute;bottom:calc(100% + 8px);left:50%;transform:translate(-50%,2px);z-index:20;display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-specific-menu,#242427);color:var(--dsw-alias-label-primary);font-size:12.5px;line-height:1.3;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.32);opacity:0;visibility:hidden;pointer-events:none;transition:opacity 100ms ease,transform 100ms ease}
.hp-tip-left{left:0;transform:translate(0,2px)}
.hp-tip-right{left:auto;right:0;transform:translate(0,2px)}
.hp-tip-wrap:hover>.hp-tip,.hp-tip-wrap:focus-within>.hp-tip{opacity:1;visibility:visible;transform:translate(-50%,0)}
.hp-tip-wrap:hover>.hp-tip-left,.hp-tip-wrap:focus-within>.hp-tip-left,.hp-tip-wrap:hover>.hp-tip-right,.hp-tip-wrap:focus-within>.hp-tip-right{transform:translate(0,0)}
.hp-tip kbd{padding:1px 5px;border-radius:4px;background:rgba(127,127,127,.22);color:var(--dsw-alias-label-secondary);font-family:inherit;font-size:11px;line-height:1.3}
.hp-edit-bar{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-left:auto}
.hp-edit-bar button{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:15px;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;cursor:pointer;transition:background-color 100ms ease,opacity 100ms ease}
.hp-edit-bar button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.hp-edit-bar .hp-edit-send{border-color:transparent;background:var(--dsw-alias-label-primary);color:var(--dsw-specific-bubble)}
.hp-edit-bar .hp-edit-send:hover:not(:disabled){background:var(--dsw-alias-label-secondary)}
.hp-edit-bar button:disabled{opacity:.5;cursor:default}
.hp-edit-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
@media (max-width:600px){.hp-edit{width:100%}.hp-edit-card{padding:12px 12px 10px 14px}.hp-rewind{padding:12px}}
.hp-dispatch-backdrop{position:fixed;inset:0;z-index:220;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.46);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}
.hp-dispatch-modal{box-sizing:border-box;width:min(100%,520px);max-height:min(88vh,680px);overflow:auto;display:flex;flex-direction:column;gap:14px;padding:18px 20px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-specific-menu,#1f2023);box-shadow:var(--dsw-elevation-prominent,0 16px 40px rgba(0,0,0,.42));color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.hp-dispatch-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.hp-dispatch-title{display:flex;align-items:center;gap:8px;min-width:0}
.hp-dispatch-title strong{font-size:15px;font-weight:600}
.hp-dispatch-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.hp-dispatch-task{padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:rgba(127,127,127,.06);max-height:92px;overflow:auto;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary);font-size:13px}
.hp-dispatch-cwd{margin-top:4px;font-size:11.5px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hp-session-tools{gap:9px}.hp-session-tools>*{flex-shrink:0}.hp-session-tools summary{cursor:pointer;padding:6px 0}.hp-session-tools .hp-edit-bar{flex-wrap:wrap}
.hp-session-tools input,.hp-session-tools select,.hp-session-tools textarea{box-sizing:border-box;max-width:100%;min-width:0;background:var(--dsw-alias-fill-tertiary,transparent);color:inherit;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:8px;font:inherit}
@media(pointer:coarse){.hp-session-tools button,.hp-session-tools summary,.hp-session-tools select,.hp-session-tools input{min-height:44px}.hp-session-tools textarea,.hp-session-tools input,.hp-session-tools select{font-size:16px}}
.hp-dispatch-section{display:flex;flex-direction:column;gap:6px}
.hp-dispatch-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.hp-dispatch-harnesses{display:flex;flex-wrap:wrap;gap:6px}
.hp-dispatch-pill{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease}
.hp-dispatch-pill:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.hp-dispatch-pill[aria-pressed='true']{border-color:var(--dsw-alias-brand-primary,#4D6BFE);background:rgba(77,107,254,.14);color:var(--dsw-alias-label-primary)}
.hp-dispatch-rec{font-size:10.5px;padding:0 5px;border-radius:999px;background:rgba(77,107,254,.18);color:var(--dsw-alias-brand-primary,#4D6BFE)}
.hp-dispatch-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.hp-dispatch-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.hp-dispatch-field-full{grid-column:1 / -1}
.hp-dispatch-select-wrap{position:relative;display:flex;width:100%;min-width:0}
.hp-dispatch-select{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;height:34px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-3,#2b2c30));color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;text-align:left;outline:none;cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease}
.hp-dispatch-select:hover:not(:disabled),.hp-dispatch-select[aria-expanded='true']{border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover-solid,var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-3,#2b2c30)))}
.hp-dispatch-select:focus-visible{border-color:var(--dsw-alias-brand-primary,#4D6BFE)}
.hp-dispatch-select:disabled{opacity:.5;cursor:not-allowed}
.hp-dispatch-select-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hp-dispatch-menu{position:fixed;z-index:1100;bottom:auto;left:auto;min-width:0;max-width:none;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.hp-dispatch-menu .hp-option{min-height:32px;padding:5px 8px;border-radius:8px}
.hp-dispatch-menu .hp-option-name{font-size:13px;line-height:20px;font-weight:400}
.hp-dispatch-menu .hp-option[aria-checked='true'] .hp-option-name{font-weight:500}
.hp-dispatch-menu .hp-option-hint{font-size:11.5px;line-height:16px}
.hp-dispatch-menu .hp-fork-project .hp-option-name,.hp-fork-heading{font-weight:500}
.hp-fork-heading{display:flex;align-items:center;gap:8px;padding:6px 8px;font-size:13px;overflow-wrap:anywhere}
.hp-fork-heading svg,.hp-fork-project .hp-option-icon,.hp-fork-project .hp-option-hint{color:var(--dsw-alias-label-secondary)}
.hp-dispatch-menu .hp-fork-child{position:relative;margin-left:30px;width:calc(100% - 30px)}
.hp-fork-child::before,.hp-fork-child:has(+.hp-fork-child)::after{content:'';position:absolute;left:-14px;top:0;height:50%;border-left:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2))}
.hp-fork-child::before{width:12px;border-bottom:1px solid var(--dsw-alias-border-l3,var(--dsw-alias-border-l2));border-bottom-left-radius:5px}
.hp-fork-child:has(+.hp-fork-child)::after{top:50%}
.hp-fork-current,.hp-fork-child .hp-option-icon,.hp-fork-child .hp-check,.hp-fork-project .hp-check{color:color-mix(in srgb,var(--dsw-alias-brand-primary,#4D6BFE) 62%,var(--dsw-alias-label-primary))}
.hp-fork-current{font-size:11.5px;font-weight:400;white-space:nowrap}
.hp-dispatch-select.hp-fork-select{height:auto;min-height:34px;padding-block:6px}
.hp-fork-select .hp-dispatch-select-label,.hp-fork-child .hp-option-name,.hp-fork-project .hp-option-name{white-space:normal;overflow-wrap:anywhere}
@media(pointer:coarse){.hp-dispatch-select.hp-fork-select{min-height:44px}}
.hp-dispatch-cwd.hp-fork-path{white-space:normal;overflow-wrap:anywhere;font-family:inherit;color:var(--dsw-alias-label-secondary)}
.hp-dispatch-seg{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.hp-dispatch-seg button{height:34px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease,color 120ms ease}
.hp-dispatch-seg button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.hp-dispatch-seg button[aria-pressed='true']{border-color:var(--dsw-alias-brand-primary,#4D6BFE);background:rgba(77,107,254,.14);color:var(--dsw-alias-label-primary);font-weight:500}
.hp-dispatch-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding-top:4px;border-top:.5px solid var(--dsw-alias-border-l2)}
@media (max-width:520px){.hp-dispatch-modal{padding:15px 14px 14px}.hp-dispatch-grid{grid-template-columns:1fr}}
[data-composer-seat] [role=status]:has(~ [data-composer-card]){box-sizing:border-box;width:calc(100% - 2*var(--dsw-radius-panel));max-width:calc(var(--dsh-composer-card-max-width) - 2*var(--dsw-radius-panel))}
.hp-set{display:flex;flex-direction:column;gap:12px;max-width:880px;color:var(--dsw-alias-label-primary)}
.hp-set-page{margin:0;font-size:22px;font-weight:600}
.hp-set-intro{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
.hp-set-saved{display:flex;align-items:center;gap:6px;margin:-6px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-success-primary)}.hp-set-saved svg{width:14px;height:14px}
.hp-set-nav{display:flex;gap:8px;margin-top:4px;overflow-x:auto;scrollbar-width:none}
.hp-set-nav button{flex:none;height:36px;padding:0 14px;border:0;border-radius:18px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;cursor:pointer}
@media(hover:hover){.hp-set-nav button:hover{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary)}.hp-set-reset:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.hp-set-select:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,var(--dsw-alias-bg-layer-3))}}
.hp-set-nav button:focus-visible,.hp-set-fold:focus-visible,.hp-set-reset:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px}
.hp-set-group{display:flex;flex-direction:column;gap:8px;margin-top:12px;scroll-margin-top:12px}
.hp-set-head{margin:0 4px;font-size:12px;font-weight:600;letter-spacing:.06em;color:var(--dsw-alias-label-tertiary)}
.hp-set-card{padding:0 16px;border:.5px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-interactive-bg-hover)}
.hp-set-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 24px;padding:14px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.hp-set-row:last-child{border-bottom:none}
.hp-set-row:has(>.hp-set-control>.hp-switch){flex-wrap:nowrap}.hp-set-row:has(>.hp-set-control>.hp-switch)>.hp-set-copy{flex-basis:0}
.hp-set-wide{flex-direction:column;flex-wrap:nowrap;align-items:stretch;gap:12px}.hp-set-wide .hp-set-copy{flex:none}.hp-set-wide .hp-set-control{margin-left:0;justify-content:flex-start}
.hp-set-copy{display:grid;flex:1 1 260px;gap:2px;min-width:0}
.hp-set-title{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:14px;line-height:20px;font-weight:500}
.hp-set-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.hp-set-badge{padding:0 6px;border-radius:6px;background:var(--dsw-alias-state-warn-tertiary);box-shadow:inset 0 0 0 .5px color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;font-weight:400;white-space:nowrap}
.hp-set-reset{position:relative;display:inline-flex;align-items:center;gap:4px;margin-left:auto;padding:1px 6px;border:0;border-radius:6px;background:none;color:var(--dsw-alias-link);font:inherit;font-size:12px;line-height:18px;font-weight:400;white-space:nowrap;cursor:pointer}
.hp-set-reset:disabled{opacity:.5;cursor:not-allowed}
.hp-set-error{font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.hp-set-control{display:flex;justify-content:flex-end;flex:0 0 auto;min-width:0;margin-left:auto}
.hp-set-control input,.hp-set-control textarea,.hp-set-select{box-sizing:border-box;padding:8px 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:10px;background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-3));color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:20px}
.hp-set-select{display:inline-flex;align-items:center;justify-content:space-between;gap:8px;min-width:180px;height:40px;cursor:pointer}
.hp-set-menu{top:calc(100% + 4px);bottom:auto;right:0;min-width:100%;border-radius:12px}
.hp-set-menu .hp-option{min-height:32px}
.hp-set-control textarea{width:100%;resize:vertical;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:12px;line-height:18px}
.hp-set-control input:focus-visible,.hp-set-control textarea:focus-visible,.hp-set-select:focus-visible,.hp-set-unit:focus-within{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px}
.hp-set-control :disabled{opacity:.5;cursor:not-allowed}
.hp-set-unit{display:inline-flex;align-items:center;box-sizing:border-box;width:140px;height:40px;border:.5px solid var(--dsw-alias-border-l4);border-radius:10px;background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-3));color:var(--dsw-alias-label-tertiary);font-size:13px;overflow:hidden}
.hp-set-control .hp-set-unit input{flex:1 1 auto;width:auto;min-width:0;height:100%;padding:0 4px 0 12px;border:0;border-radius:0;background:none;outline:none;text-align:right;font-variant-numeric:tabular-nums}
.hp-set-unit>span{flex:none;padding:0 12px 0 4px;white-space:nowrap}
.hp-set-builtins{display:flex;flex-direction:column;width:100%;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-bg-base) 45%,transparent);overflow:hidden}
.hp-set-builtin{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:5px 10px 5px 12px}
.hp-set-builtin+.hp-set-builtin{border-top:.5px solid var(--dsw-alias-border-l2)}
.hp-set-builtin-id{display:flex;flex:0 1 140px;align-items:center;gap:10px;min-width:120px}
.hp-set-builtin-text{display:flex;flex-direction:column;min-width:0}
.hp-set-builtin-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px;font-weight:500}
.hp-set-dot{flex:none;width:10px;height:10px;border-radius:50%}
.hp-set-base{overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap}
.hp-set-builtin-edit{display:flex;flex:1 1 280px;align-items:center;gap:8px;min-width:0}
/* The basis covers both fields' minimums and the switch, so a narrow card wraps before the switch leaves it; a wrapped name takes the whole line. */
.hp-set-builtin-edit:has(input+.hp-anchor){flex:999 1 312px}.hp-set-builtin-id:has(+.hp-set-builtin-edit>input+.hp-anchor){flex-grow:1}
.hp-set-control .hp-set-builtin input{flex:1 1 auto;width:auto;min-width:0;height:32px;padding:0 10px;border-radius:8px}
.hp-set-builtin input:has(+.hp-anchor){flex:1 1 0;min-width:96px}
.hp-set-builtin input+.hp-anchor{flex:2.2 1 0;min-width:160px}
.hp-set-note{display:flex;align-items:flex-start;gap:8px;margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.hp-set-note svg{flex:none;margin-top:2px}
.hp-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);cursor:pointer}
.hp-switch::before{content:'';position:absolute;inset:-10px -4px}
.hp-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary,var(--dsw-static-blue-450))}.hp-switch:disabled{opacity:.5;cursor:default}
.hp-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,var(--dsw-static-blue-450)));outline-offset:2px}
.hp-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-label-primary-foreground,var(--dsw-static-neutral-00,#fff));transition:transform 120ms ease}
.hp-switch[aria-checked=false] .hp-switch-thumb{background:var(--dsw-alias-switch-thumb,var(--dsw-static-neutral-00,#fff))}
.hp-switch[aria-checked=true] .hp-switch-thumb{transform:translateX(16px)}
.hp-set-fold{display:flex;align-items:center;gap:10px;box-sizing:border-box;width:calc(100% + 32px);min-height:56px;margin:0 -16px;padding:0 16px;border:0;border-radius:14px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.hp-set-fold-title{font-size:14px;line-height:20px;font-weight:500}
.hp-set-fold-meta{flex:1 1 auto;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.hp-set-fold .hp-chevron{flex:none;color:var(--dsw-alias-label-tertiary)}
.hp-set-fold-body{padding:16px 0;border-top:.5px solid var(--dsw-alias-border-l2)}
.hp-set-fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:18px 20px}
.hp-set-row.hp-set-field{flex-direction:column;flex-wrap:nowrap;align-items:stretch;justify-content:flex-start;gap:6px;padding:0;border:0}
.hp-set-field .hp-set-copy{display:contents}
.hp-set-field .hp-set-control{order:1;margin-left:0;justify-content:stretch}
.hp-set-field .hp-set-hint{order:2}.hp-set-field .hp-set-error{order:3}
.hp-set-field .hp-set-unit{width:100%}
.hp-set-row.hp-set-warn{margin-top:18px;padding:12px 14px;border:.5px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 40%,transparent);border-radius:12px;background:var(--dsw-alias-state-warn-tertiary)}
.hp-set-meta-row{gap:6px 16px;padding:12px 0}
.hp-set-meta-val{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);font-family:var(--dsw-font-mono,ui-monospace,monospace);overflow-wrap:anywhere}
.hp-set-link{font-size:13px;line-height:20px;color:var(--dsw-alias-link);text-decoration:none;overflow-wrap:anywhere}
@media(hover:hover){.hp-set-link:hover{text-decoration:underline}}
@media(max-width:600px){.hp-set-row:not(:has(>.hp-set-control>.hp-switch)) .hp-set-control{margin-left:0}.hp-set-menu{left:0;right:auto}}
/* Phone (host settings breakpoint): the group nav sticks to the top of the host's scrolling options pane (bg-layer-2) so jumps stay reachable on the long page. */
@media(max-width:767px){.hp-set-builtin-edit:has(input+.hp-anchor){flex-wrap:wrap}.hp-set-builtin input+.hp-anchor{order:1;flex-basis:100%}.hp-set-nav{position:sticky;top:0;z-index:2;margin:-4px 0 -8px;padding:8px 0;background:var(--dsw-alias-bg-layer-2)}.hp-set-group{scroll-margin-top:72px}}
/* Touch: 44px targets, and 16px fields so iOS does not zoom on focus (host Input does the same). */
@media(pointer:coarse){.hp-set-nav button,.hp-set-control .hp-dispatch .hp-chip,.hp-set-select,.hp-set-unit,.hp-set-control .hp-set-builtin input,.hp-dispatch-select{height:44px}.hp-set-menu .hp-option,.hp-dispatch-menu .hp-option{min-height:44px}.hp-set-control input,.hp-set-control textarea,.hp-set-select,.hp-dispatch-select{font-size:16px}.hp-set-control textarea{line-height:24px}.hp-set-reset::before{content:'';position:absolute;inset:-12px -6px}}
@media(prefers-reduced-motion:reduce){.hp-switch-thumb{transition:none}}
`;

// ---- editable user messages: wraps the host's user bubble; registered only while the current session runs on a Harness ----
const Pencil = () => <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M10.2 3.3l2.5 2.5M3 13l.6-2.9 7.3-7.3a1.2 1.2 0 011.7 0l.6.6a1.2 1.2 0 010 1.7l-7.3 7.3L3 13z" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/></svg>;
type EditOptions = { restoreFiles?: boolean; keepAttachmentIndices?: number[]; images?: Array<{ mimeType: string; base64Data: string }> };
interface EditInjected {
  read(id: string): Promise<State>;
  cached?(id: string): State | undefined;
  edit(id: string, seq: number, text: string, requestId: string, options?: EditOptions): Promise<State>;
  previewRewind(id: string, turn: number): Promise<RewindPreview>;
  rewindDiff?(id: string, token: string): Promise<RewindDiff>;
  confirmRewind(id: string, token: string, mode?: RewindMode): Promise<State>;
  restoreDraft?(id: string, text: string): void;
  subscribe?: Injected['subscribe'];
  /** The user renderer this one shadows (the host's bubble). */
  host(): ComponentType<ChatNodeViewProps<'user'>> | undefined;
  ht: T;
}
// Keep the host registration's injected child-slot capabilities when decorating its renderer.
/**
 * The host refuses `/permission` for every subagent Session, so the host's permission menu is shown disabled on a teammate's
 * page. Its own entry is decorated in place, keeping the props the host injects into it; our Harness menu is left alone.
 */
export function disableTeammatePermission(slots: Pick<Context['slots'], 'entries' | 'subscribe' | 'register'>, isTeammate: (sessionId: string) => boolean, title: () => string) {
  const name = 'conversation.input.permission';
  const wrapped = new Map<{ component: unknown }, { original: unknown; wrapper: unknown }>();
  // A lowest-priority-renders seat: a higher priority publishes a revision without being drawn.
  const refresh = () => { if (slots.entries(name).length) slots.register({ name, priority: 1 }, () => null)(); };
  const sync = () => {
    let changed = false;
    for (const entry of slots.entries(name)) {
      if (entry.component === HarnessPermission || wrapped.has(entry)) continue;
      const Original = entry.component as ComponentType<{ sessionId?: string }>;
      const Wrapper = (props: { sessionId?: string }) => props.sessionId && isTeammate(props.sessionId)
        ? <fieldset disabled className="hp-fieldset" title={title()}><Original {...props} /></fieldset> : <Original {...props} />;
      wrapped.set(entry, { original: Original, wrapper: Wrapper });
      entry.component = Wrapper;
      changed = true;
    }
    if (changed) refresh();
  };
  const stop = slots.subscribe(name, sync);
  sync();
  return () => {
    stop();
    for (const [entry, { original, wrapper }] of wrapped) if (entry.component === wrapper) entry.component = original;
    refresh();
  };
}

export function wrapTurnTailRenderers(
  slots: Pick<Context['slots'], 'entries' | 'subscribe' | 'register'>,
  onFork: (request: ForkDialogRequest) => void,
) {
  const wrapped = new Map<{ component: unknown }, { original: unknown; wrapper: unknown }>();
  const refresh = () => {
    if (slots.entries('conversation.chat.node').length) slots.register({ name: 'conversation.chat.node', key: 'turn-tail', priority: -100 }, () => null)();
  };
  const sync = () => {
    let changed = false;
    for (const entry of slots.entries('conversation.chat.node')) {
      if (entry.options.key !== 'turn-tail' || wrapped.has(entry)) continue;
      const Original = entry.component as ComponentType<ChatNodeViewProps<'turn-tail'>>;
      const Wrapper = (props: ChatNodeViewProps<'turn-tail'>) => (
        <Original {...props} forkAt={(seq: number) => onFork({ sessionId: props.sessionId, atSeq: seq, fallbackForkAt: props.forkAt })} />
      );
      wrapped.set(entry, { original: Original, wrapper: Wrapper });
      entry.component = Wrapper;
      changed = true;
    }
    if (changed) refresh();
  };
  const stop = slots.subscribe('conversation.chat.node', sync);
  sync();
  return () => {
    stop();
    for (const [entry, { original, wrapper }] of wrapped) if (entry.component === wrapper) entry.component = original;
    refresh();
  };
}

export function wrapUserRenderers(slots: Pick<Context['slots'], 'entries' | 'subscribe' | 'register'>, api: EditInjected) {
  const wrapped = new Map<{ component: unknown }, { original: unknown; wrapper: unknown }>();
  const refresh = () => {
    if (slots.entries('conversation.chat.node').length) slots.register({ name: 'conversation.chat.node', key: 'user', priority: -100 }, () => null)();
  };
  const sync = () => {
    let changed = false;
    for (const entry of slots.entries('conversation.chat.node')) {
      if (entry.options.key !== 'user' || wrapped.has(entry)) continue;
      const Original = entry.component as ComponentType<ChatNodeViewProps<'user'>>;
      const host = () => Original;
      const Wrapper = (props: ChatNodeViewProps<'user'>) => <EditableUserMessage {...props} {...api} host={host} />;
      wrapped.set(entry, { original: Original, wrapper: Wrapper });
      entry.component = Wrapper;
      changed = true;
    }
    // Publish a slot revision so already mounted bubbles receive the decorated component.
    if (changed) refresh();
  };
  const stop = slots.subscribe('conversation.chat.node', sync);
  sync();
  return () => {
    stop();
    for (const [entry, { original, wrapper }] of wrapped) if (entry.component === wrapper) entry.component = original;
    refresh();
  };
}
function DiffLines({ diff }: { diff: string }) {
  return <div className="hp-rewind-diff">{diff.split('\n').map((line, i) => {
    const cls = line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') ? 'hp-diff-head'
      : line.startsWith('@@') ? 'hp-diff-hunk'
      : line.startsWith('+') ? 'hp-diff-add'
      : line.startsWith('-') ? 'hp-diff-del' : '';
    return <div key={i} className={`hp-diff-line ${cls}`}>{line || ' '}</div>;
  })}</div>;
}

export function EditableUserMessage(props: ChatNodeViewProps<'user'> & InjectFace<EditInjected>) {
  const { sessionId, useSessions, node, read, cached, edit, previewRewind, rewindDiff, confirmRewind, restoreDraft, subscribe, host, ht } = props;
  const Host = host();
  const running = !!useSessions(s => s.byId[sessionId]?.running);
  const [state, setState] = useState<State | undefined>(() => cached?.(sessionId));
  const [draft, setDraft] = useState<string>();
  const [editRestoreFiles, setEditRestoreFiles] = useState(false);
  const [keptIndices, setKeptIndices] = useState<number[]>([]);
  const [addedImages, setAddedImages] = useState<Array<{ id: string; name: string; mimeType: string; base64Data: string; previewUrl: string }>>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [rewindOpen, setRewindOpen] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [preview, setPreview] = useState<RewindPreview>();
  const [mode, setMode] = useState<RewindMode>('both');
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffData, setDiffData] = useState<RewindDiff>();
  const [reload, setReload] = useState(0);
  const requestId = useRef('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewReq = useRef(0);
  useEffect(() => subscribe?.(() => {
    const next = cached?.(sessionId);
    if (next) setState(next); else setReload(n => n + 1);
  }), [subscribe, cached, sessionId]);
  useEffect(() => {
    let live = true;
    void read(sessionId).then(next => { if (live) setState(next); }, () => {});
    return () => { live = false; };
  }, [sessionId, running, reload, read]);
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (draft === undefined || !el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(260, Math.max(54, el.scrollHeight))}px`;
  }, [draft]);
  const content = node.data.content;
  const text = content.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
  const originalAttachments = content.filter(part => part.type !== 'text');
  const addImageFiles = async (files: Iterable<File>) => {
    const picked = [...files].filter(file => file.type.startsWith('image/'));
    if (!picked.length) return;
    const loaded = await Promise.all(picked.map(file => new Promise<{ id: string; name: string; mimeType: string; base64Data: string; previewUrl: string } | null>(resolve => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        if (comma < 0) { resolve(null); return; }
        resolve({ id: crypto.randomUUID(), name: file.name || 'image', mimeType: file.type || 'image/png', base64Data: result.slice(comma + 1), previewUrl: result });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    })));
    const valid = loaded.filter((item): item is NonNullable<typeof item> => item !== null);
    if (valid.length) setAddedImages(prev => [...prev, ...valid].slice(0, 8));
  };
  const openEditor = () => {
    requestId.current = crypto.randomUUID();
    setError('');
    setRewindOpen(false);
    setEditRestoreFiles(false);
    setKeptIndices(originalAttachments.map((_, i) => i));
    setAddedImages([]);
    setDraft(text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };
  const closeRewind = () => {
    previewReq.current++;
    setRewindOpen(false);
    setEditRestoreFiles(false);
    setLoadingPreview(false);
    setPreview(undefined);
    setDiffOpen(false);
    setDiffData(undefined);
    setError('');
  };
  const closeEditor = () => {
    closeRewind();
    setDraft(undefined);
    setAddedImages([]);
  };
  const hasAttachments = keptIndices.length > 0 || addedImages.length > 0;
  const turn = node.location.kind === 'turn' || node.location.kind === 'step' ? node.location.turn.turn : undefined;
  const editable = !running && !!state && !state.recoveryRequired && !state.rewindRecoveryToken && turn !== undefined && state.editableTurns.includes(turn);
  const rewindable = editable && state.rewindableTurns?.includes(turn!);
  async function toggleRewindPanel() {
    if (busy || turn === undefined) return;
    if (rewindOpen) { closeRewind(); return; }
    const id = ++previewReq.current;
    setError('');
    setRewindOpen(true);
    setLoadingPreview(true);
    setPreview(undefined);
    setDiffOpen(false);
    setDiffData(undefined);
    try {
      const next = await previewRewind(sessionId, turn);
      if (previewReq.current !== id) return;
      setPreview(next);
      const canFiles = next.canRestoreFiles !== false && !next.conflicts.length;
      setEditRestoreFiles(canFiles);
      setMode(canFiles ? 'both' : 'conversation');
      if (next.diff) setDiffData({ diff: next.diff, truncated: next.truncated });
    } catch (cause) {
      if (previewReq.current !== id) return;
      setRewindOpen(false);
      setEditRestoreFiles(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (previewReq.current === id) setLoadingPreview(false);
    }
  }
  async function toggleDiff() {
    if (!preview || diffLoading) return;
    if (diffOpen) { setDiffOpen(false); return; }
    setDiffOpen(true);
    if (diffData) return;
    if (preview.diff) { setDiffData({ diff: preview.diff, truncated: preview.truncated }); return; }
    if (!rewindDiff) return;
    setDiffLoading(true);
    try { setDiffData(await rewindDiff(sessionId, preview.token)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setDiffLoading(false); }
  }
  async function restore() {
    if (!preview || busy) return;
    const needsFiles = mode === 'both' || mode === 'files';
    if (needsFiles && (preview.canRestoreFiles === false || preview.conflicts.length)) return;
    setBusy(true); setError('');
    try {
      const next = await confirmRewind(sessionId, preview.token, mode);
      setState(next);
      closeEditor();
      if ((mode === 'both' || mode === 'conversation') && text.trim()) restoreDraft?.(sessionId, text);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (draft === undefined || busy || (!draft.trim() && !hasAttachments)) return;
    setBusy(true); setError('');
    const options: EditOptions = {};
    const willRestoreFiles = editRestoreFiles && rewindable && (!preview || (preview.canRestoreFiles !== false && !preview.conflicts.length));
    if (willRestoreFiles) options.restoreFiles = true;
    if (originalAttachments.length && keptIndices.length !== originalAttachments.length) options.keepAttachmentIndices = keptIndices;
    if (addedImages.length) options.images = addedImages.map(({ mimeType, base64Data }) => ({ mimeType, base64Data }));
    try { setState(await edit(sessionId, node.data.seq, draft, requestId.current, Object.keys(options).length ? options : undefined)); closeEditor(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  const stats = preview?.stats?.length ? preview.stats : (preview?.paths ?? []).map(path => ({ path, added: 0, removed: 0, binary: false, status: 'M' as const }));
  const totalAdded = stats.reduce((sum, item) => sum + item.added, 0);
  const totalRemoved = stats.reduce((sum, item) => sum + item.removed, 0);
  const canFiles = !!preview && preview.canRestoreFiles !== false && !preview.conflicts.length;
  const canFilesOnly = canFiles && stats.length > 0;
  const needsFiles = mode === 'both' || mode === 'files';
  const confirmLabel = mode === 'both' ? ht('rewindModeBoth') : mode === 'files' ? ht('rewindModeFiles') : ht('rewindModeConversation');
  if (draft !== undefined) {
    const restoreActive = rewindOpen && (editRestoreFiles || loadingPreview);
    const restoreTitle = restoreActive ? ht('editRestoreFilesOn') : rewindable ? ht('editRestoreFilesOff') : ht('editRestoreFilesNone');
    return <div className="hp-edit">
      <div className="hp-edit-card">
        <textarea ref={textareaRef} autoFocus value={draft} disabled={busy} aria-label={ht('edit')} rows={2}
          onChange={event => setDraft(event.target.value)}
          onPaste={event => {
            const files = event.clipboardData?.files;
            if (files?.length) void addImageFiles(files);
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' && !busy) closeEditor();
            else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); }
          }} />
        {hasAttachments && <div className="hp-edit-chips">
          {keptIndices.map(index => {
            const part = originalAttachments[index] as { name?: string; fileName?: string; attachment?: { name?: string } } | undefined;
            const label = part?.name || part?.fileName || part?.attachment?.name || ht('editAttachmentItem', { index: String(index + 1) });
            return <span key={`orig-${index}`} className="hp-edit-chip">
              <span className="hp-edit-chip-name" title={label}>{label}</span>
              <button type="button" disabled={busy} aria-label={ht('editRemoveAttachment')} onClick={() => setKeptIndices(prev => prev.filter(i => i !== index))}>×</button>
            </span>;
          })}
          {addedImages.map(img => <span key={img.id} className="hp-edit-chip">
            <img src={img.previewUrl} alt="" />
            <span className="hp-edit-chip-name" title={img.name}>{img.name}</span>
            <button type="button" disabled={busy} aria-label={ht('editRemoveAttachment')} onClick={() => setAddedImages(prev => prev.filter(item => item.id !== img.id))}>×</button>
          </span>)}
        </div>}
        <div className="hp-edit-footer">
          <input ref={fileInputRef} type="file" accept="image/*" multiple hidden onChange={event => { if (event.target.files) void addImageFiles(event.target.files); event.target.value = ''; }} />
          <span className="hp-tip-wrap">
            <button type="button" className="hp-edit-icon" disabled={busy || addedImages.length >= 8} aria-label={ht('editAddImage')} onClick={() => fileInputRef.current?.click()}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M8 3.2v9.6M3.2 8h9.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>
            </button>
            <span className="hp-tip hp-tip-left" role="tooltip">{ht('editAddImage')}</span>
          </span>
          <div className="hp-edit-tools">
            <span className="hp-tip-wrap">
              <button type="button" className="hp-edit-icon" disabled={busy} aria-label={ht('editCancel')} onClick={closeEditor}>
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>
              </button>
              <span className="hp-tip" role="tooltip"><span>{ht('editCancel')}</span><kbd>Esc</kbd></span>
            </span>
            <span className="hp-tip-wrap">
              <button type="button" className="hp-edit-restore" disabled={busy} aria-label={ht('editRestoreFiles')} aria-pressed={restoreActive} onClick={() => void toggleRewindPanel()}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <path d="M5 2.5h4.5L12.5 5.5v7.5a1 1 0 01-1 1H9.8M9.5 2.5v3h3" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
                  <circle cx="5.5" cy="11" r="3" stroke="currentColor" strokeWidth="1.25"/>
                  <path d="M5.5 9.7V11l1 .7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
              <span className="hp-tip hp-tip-right" role="tooltip">{restoreTitle}</span>
            </span>
            <span className="hp-tip-wrap">
              <button type="button" className="hp-edit-submit" disabled={busy || (!draft.trim() && !hasAttachments)} aria-label={ht('editSend')} onClick={() => void submit()}>
                {busy ? <span className="hp-spinner" aria-hidden /> : <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden><path d="M8 12.5V3.5M4.2 7.2L8 3.4l3.8 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>}
              </button>
              <span className="hp-tip hp-tip-right" role="tooltip"><span>{busy ? ht(editRestoreFiles && rewindable ? 'editSendingFiles' : 'editSending') : ht('editSend')}</span>{!busy && <kbd>Enter</kbd>}</span>
            </span>
          </div>
        </div>
      </div>
      {rewindOpen && <section className="hp-rewind" role="region" aria-label={ht('rewindTitle')} aria-busy={loadingPreview || busy} style={{ width: '100%', marginTop: 4 }} onKeyDown={event => { if (event.key === 'Escape' && !busy) closeRewind(); }}>
        <div className="hp-rewind-head">
          <strong>{ht('rewindTitle')}</strong>
          <button type="button" className="hp-rewind-close" disabled={busy} aria-label={ht('editCancel')} onClick={closeRewind}>×</button>
        </div>
        {loadingPreview ? <div className="hp-rewind-loading" role="status"><span className="hp-spinner" aria-hidden /><span>{ht('rewindLoading')}</span></div> : preview && <>
          <div className="hp-rewind-modes" role="radiogroup" aria-label={ht('rewindTitle')}>
            <button type="button" role="radio" className="hp-rewind-mode" aria-checked={mode === 'both'} disabled={busy || !canFiles} onClick={() => { setMode('both'); setEditRestoreFiles(true); }}>
              <span className="hp-rewind-radio" aria-hidden />
              <span className="hp-rewind-mode-body">
                <span className="hp-rewind-mode-title">{ht('rewindModeBoth')}</span>
                <span className="hp-rewind-mode-desc">{preview.canRestoreFiles === false && preview.filesUnavailableReason ? preview.filesUnavailableReason : ht('rewindModeBothDesc')}</span>
              </span>
            </button>
            <button type="button" role="radio" className="hp-rewind-mode" aria-checked={mode === 'conversation'} disabled={busy} onClick={() => { setMode('conversation'); setEditRestoreFiles(false); }}>
              <span className="hp-rewind-radio" aria-hidden />
              <span className="hp-rewind-mode-body">
                <span className="hp-rewind-mode-title">{ht('rewindModeConversation')}</span>
                <span className="hp-rewind-mode-desc">{ht('rewindModeConversationDesc')}</span>
              </span>
            </button>
            <button type="button" role="radio" className="hp-rewind-mode" aria-checked={mode === 'files'} disabled={busy || !canFilesOnly} onClick={() => { setMode('files'); setEditRestoreFiles(true); }}>
              <span className="hp-rewind-radio" aria-hidden />
              <span className="hp-rewind-mode-body">
                <span className="hp-rewind-mode-title">{ht('rewindModeFiles')}</span>
                <span className="hp-rewind-mode-desc">{!stats.length && canFiles ? ht('rewindEmpty') : ht('rewindModeFilesDesc')}</span>
              </span>
            </button>
          </div>
          {preview.conflicts.length > 0 && <div className="hp-rewind-conflict" role="alert">
            <div>{ht('rewindConflicts')}</div>
            <ul>{preview.conflicts.map(path => <li key={path}>{path}</li>)}</ul>
          </div>}
          {needsFiles && canFiles && <div className="hp-rewind-files">
            <div className="hp-rewind-files-head">
              <span>{stats.length ? ht('rewindFilesCount', { count: String(stats.length) }) : ht('rewindEmpty')}</span>
              {stats.length > 0 && (totalAdded > 0 || totalRemoved > 0) && <span className="hp-rewind-stat">
                {totalAdded > 0 && <span className="hp-stat-add">+{totalAdded}</span>}
                {totalRemoved > 0 && <span className="hp-stat-del">-{totalRemoved}</span>}
              </span>}
            </div>
            {stats.length > 0 && <ul className="hp-rewind-files-list">{stats.map(item => <li key={item.path} className="hp-rewind-file">
              <span className="hp-rewind-file-left">
                <span className={`hp-rewind-badge hp-rewind-badge-${item.status}`}>{item.status}</span>
                <span className="hp-rewind-path" title={item.path}>{item.path}</span>
              </span>
              <span className="hp-rewind-stat">
                {item.binary ? <span className="hp-stat-bin">{ht('rewindBinary')}</span> : <>
                  {item.added > 0 && <span className="hp-stat-add">+{item.added}</span>}
                  {item.removed > 0 && <span className="hp-stat-del">-{item.removed}</span>}
                </>}
              </span>
            </li>)}</ul>}
            {stats.length > 0 && (rewindDiff || preview.diff) && <>
              <button type="button" className="hp-rewind-diff-toggle" disabled={diffLoading} onClick={() => void toggleDiff()}>
                {diffLoading && <span className="hp-spinner" aria-hidden />}
                {diffLoading ? ht('rewindDiffLoading') : diffOpen ? ht('rewindDiffHide') : ht('rewindDiff')}
              </button>
              {diffOpen && diffData?.diff && <DiffLines diff={diffData.diff} />}
              {diffOpen && diffData?.truncated && <p className="hp-rewind-hint" role="status">{ht('rewindTruncated')}</p>}
            </>}
          </div>}
          <div className="hp-rewind-foot">
            <span className="hp-rewind-hint">{(mode === 'both' || mode === 'conversation') && text.trim() ? ht('rewindDraftHint') : needsFiles ? ht('rewindKeepLater') : ''}</span>
            <div className="hp-edit-bar">
              <button type="button" disabled={busy} onClick={closeRewind}>{ht('editCancel')}</button>
              <button type="button" className="hp-edit-send" disabled={busy || running || (needsFiles && !canFiles) || (mode === 'files' && !canFilesOnly)} onClick={() => void restore()}>
                {busy && <span className="hp-spinner" aria-hidden />}
                {busy ? ht('rewindApplying') : confirmLabel}
              </button>
            </div>
          </div>
        </>}
      </section>}
      {error && <p className="hp-edit-error" role="alert">{error}</p>}
    </div>;
  }
  return <div className={editable ? 'hp-user hp-user-editable' : 'hp-user'}>
    {Host && <Host {...props} />}
    {editable && <div className="hp-user-actions">
      <button type="button" className="hp-edit-action" disabled={busy} aria-label={ht('edit')} title={ht('edit')} onClick={openEditor}><Pencil /></button>
    </div>}
    {error && <p className="hp-edit-error" role="alert">{error}</p>}
  </div>;
}

// ---- sidebar marks: CSS draws logos in idle leading slots and over running status dots ----
// Brand marks: DeepSeek whale from dsh-client-ui-primitives FishLogo; OpenAI and Claude from Simple Icons (CC0); Antigravity from antigravity.google/press.
const FISH_LOGO_PATH = 'M22.9168 1.43018C22.6713 1.31018 22.5658 1.53918 22.4223 1.65519C22.3733 1.69269 22.3318 1.74169 22.2903 1.78669C21.9317 2.1697 21.5127 2.42121 20.9657 2.39121C20.1657 2.34621 19.4827 2.59771 18.8787 3.20973C18.7502 2.45521 18.3236 2.0047 17.6746 1.71569C17.3351 1.56568 16.9916 1.41518 16.7536 1.08867C16.5876 0.856163 16.5421 0.597155 16.4591 0.341647C16.4061 0.187643 16.3536 0.0301382 16.1761 0.00363739C15.9836 -0.0263635 15.9081 0.135141 15.8326 0.270145C15.5306 0.822162 15.4136 1.43018 15.4251 2.0462C15.4516 3.43174 16.0366 4.53527 17.1991 5.3203C17.3311 5.4103 17.3651 5.5003 17.3236 5.63181C17.2441 5.90231 17.1501 6.16482 17.0671 6.43533C17.0141 6.60784 16.9351 6.64584 16.7501 6.57033C16.1121 6.30383 15.5611 5.90931 15.074 5.4328C14.2475 4.63328 13.5 3.75075 12.568 3.05973C12.349 2.89822 12.13 2.74822 11.9034 2.60522C10.9524 1.68169 12.028 0.923165 12.277 0.833162C12.5375 0.739159 12.3675 0.41615 11.5259 0.42015C10.6844 0.42365 9.91439 0.705658 8.93286 1.08117C8.78935 1.13767 8.63835 1.17867 8.48384 1.21267C7.59332 1.04367 6.66829 1.00617 5.70226 1.11517C3.88321 1.31768 2.43016 2.1777 1.36213 3.64575C0.0790928 5.4103 -0.222916 7.41536 0.146595 9.50642C0.535106 11.7105 1.66014 13.535 3.38869 14.9616C5.18125 16.4406 7.24581 17.1657 9.60138 17.0266C11.0319 16.9441 12.6245 16.7526 14.421 15.2321C14.874 15.4576 15.3496 15.5476 16.1381 15.6151C16.7456 15.6716 17.3306 15.5851 17.7836 15.4911C18.4931 15.3411 18.4441 14.6841 18.1876 14.5636C16.1081 13.595 16.5646 13.9891 16.1496 13.67C17.2061 12.42 18.8202 10.1979 19.3182 7.17235C19.3672 6.83834 19.4297 6.36783 19.4222 6.09732C19.4182 5.93231 19.4562 5.86831 19.6447 5.84931C20.1657 5.78931 20.6712 5.64681 21.1357 5.3913C22.4833 4.65528 23.0268 3.44624 23.1548 1.9972C23.1738 1.77569 23.1508 1.54668 22.9168 1.43018ZM11.1749 14.4736C9.15936 12.889 8.18184 12.3675 7.77832 12.39C7.40081 12.4125 7.46881 12.8445 7.55182 13.126C7.63882 13.404 7.75182 13.5955 7.91033 13.8396C8.01983 14.0011 8.09533 14.2411 7.80083 14.4216C7.15181 14.8231 6.02327 14.2866 5.97027 14.2601C4.65673 13.4865 3.5587 12.4655 2.78467 11.069C2.03715 9.72493 1.60314 8.28289 1.53164 6.74384C1.51264 6.37233 1.62214 6.24082 1.99215 6.17332C2.47916 6.08332 2.98118 6.06432 3.46769 6.13582C5.52476 6.43633 7.27581 7.35586 8.74385 8.8129C9.58188 9.64243 10.2159 10.634 10.8689 11.6025C11.5634 12.631 12.3105 13.611 13.262 14.4146C13.598 14.6961 13.866 14.9101 14.1225 15.0681C13.349 15.1546 12.058 15.1731 11.1749 14.4746L11.1749 14.4736ZM12.141 8.25988C12.141 8.09488 12.273 7.96338 12.439 7.96338C12.4765 7.96338 12.5105 7.97088 12.541 7.98188C12.5825 7.99688 12.6205 8.01938 12.6505 8.05338C12.7035 8.10588 12.7335 8.18088 12.7335 8.25988C12.7335 8.42489 12.6015 8.55639 12.4355 8.55639C12.2695 8.55639 12.141 8.42489 12.141 8.25988ZM15.1415 9.79893C14.949 9.87793 14.7565 9.94544 14.5715 9.95294C14.2845 9.96794 13.9715 9.85143 13.8015 9.70893C13.5375 9.48742 13.3485 9.36342 13.2695 8.97691C13.2355 8.8119 13.2545 8.55639 13.2845 8.40989C13.3525 8.09438 13.277 7.89187 13.0545 7.70787C12.8735 7.55786 12.643 7.51636 12.39 7.51636C12.2955 7.51636 12.209 7.47486 12.1445 7.44136C12.039 7.38886 11.9519 7.25735 12.035 7.09585C12.0615 7.04335 12.19 6.91584 12.22 6.89334C12.5635 6.69784 12.9595 6.76184 13.326 6.90834C13.6655 7.04735 13.9225 7.30236 14.292 7.66287C14.6695 8.09838 14.7375 8.21838 14.9525 8.54539C15.1225 8.8009 15.277 9.06341 15.3831 9.36392C15.4471 9.55142 15.3641 9.70493 15.1415 9.79893Z';
const OPENAI_PATH = 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z';
const CLAUDE_PATH = 'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z';
const ANTIGRAVITY_PATH = 'M175.277 181.636C185.19 189.071 200.06 184.115 186.429 170.484C145.536 130.83 154.211 21.7824 103.404 21.7824C52.598 21.7824 61.2722 130.83 20.3793 170.484C5.50921 185.354 21.6185 189.071 31.532 181.636C69.9465 155.614 67.4681 109.764 103.404 109.764C139.34 109.764 136.862 155.614 175.277 181.636Z';
const ANTIGRAVITY_MARK = 'radial-gradient(62% 62% at 24% 16%,#FBBC04 0%,transparent 70%),radial-gradient(64% 64% at 86% 24%,#FC413D 0%,transparent 72%),radial-gradient(68% 68% at 8% 48%,#00B95C 0%,transparent 74%),#3186FF';
const svg = (viewBox: string, path: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path d="${path}"/></svg>`)}")`;
const logos: Record<HarnessMeta['kind'], { mask: string; color: string; mark?: string }> = {
  dsh: { color: '#4D6BFE', mask: svg('0 0 23.16 17.04', FISH_LOGO_PATH) },
  codex: { color: '#10A37F', mask: svg('0 0 24 24', OPENAI_PATH) },
  antigravity: { color: '#4285F4', mask: svg('14 21 178.5 165', ANTIGRAVITY_PATH), mark: ANTIGRAVITY_MARK },
  // A plain π: crossbar with two legs.
  pi: { color: '#8B5CF6', mask: svg('0 0 24 24', 'M3 4h18v3.2h-3.6V20h-3.4V7.2h-4V20H6.6V7.2H3z') },
  devin: { color: '#2499CB', mask: svg('0 0 24 24', 'M3 2h8a10 10 0 0 1 0 20H3V2zm5 5v10h3a5 5 0 0 0 0-10H8z') },
  workbuddy: { color: '#2878EF', mask: svg('0 0 24 24', 'M1 5h4l3 10 2-8h4l2 8 3-10h4l-5 15h-4l-2-7-2 7H6z') },
  opencode: { color: '#8C7C70', mask: svg('0 0 24 24', 'M5 3h14v18H5zm4 4v10h6V7z') },
  'claude-code': { color: '#D97757', mask: svg('0 0 24 24', CLAUDE_PATH) },
};
const delegatedMask = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><mask id="m"><circle cx="5" cy="5" r="5" fill="#fff"/><path d="M3 3l4 4M7 4v3H4" stroke="#000" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></mask><circle cx="5" cy="5" r="5" mask="url(#m)"/></svg>')}")`;
// DSH 0.3 leaves an empty slot item when the schedule plugin has no mark to render.
const emptyStatusCell = '>span:first-child:is(:empty,:has(> [data-slot="sidebar.session.row.leading"]))'
  + ':not(:has(> [data-slot] > :not([data-slot-item]:empty)))';
// Desktop expanded sidebar root (skipping collapsed rail and dsh-remote-control's phone drawer, which styles its own header).
const sidebarRoot = 'html:not(:has(style[data-dsh-remote-control-drawer-selection])) [class*="_sidebarCol"] [class*="_root"]:has(>[class*="_logoRow"]):not([class*="_collapsed"])';
const COMMON_MARK_STYLES =
  // The selected tint breathes around its static level.
  `\n[role="treeitem"][aria-selected="true"][data-hp-harness]{animation:hp-row-breathe 2.4s ease-in-out infinite}`
  + `\n@keyframes hp-row-breathe{0%,100%{background:color-mix(in srgb,var(--hp-tint) 14%,transparent)}50%{background:color-mix(in srgb,var(--hp-tint) 36%,transparent)}}`
  // A running row already breathes through its logo, so the selected row drops its background.
  + `\n[role="treeitem"][aria-selected="true"][data-hp-harness][data-hp-running]{background:transparent;animation:none}`
  // A running turn replaces the host's status dots with its breathing brand mark; an idle live Harness stays static.
  + `\n[data-hp-running]>span:first-child>*{display:none}`
  + `\n[data-hp-running]>span:first-child::before{animation:hp-logo-breathe 1.4s ease-in-out infinite}`
  + `\n:is([data-hp-harness="opencode"],[data-hp-harness="workbuddy"])[data-hp-running]>span:first-child::before{--hp-running-mark-color:var(--dsw-alias-state-business-primary);--hp-logo-min-opacity:1}`
  + `\n@keyframes hp-logo-breathe{0%,100%{opacity:var(--hp-logo-min-opacity,.55);transform:scale(.9)}50%{opacity:1;transform:scale(1.06)}}`
  + `\n@media (prefers-reduced-motion:reduce){[data-hp-running]>span:first-child::before,[role="treeitem"][aria-selected="true"][data-hp-harness]{animation:none}}`
  // Collapse-all button in the Workspace header: the host's action cluster fits two buttons, so it widens while it holds
  // ours (not while search hides it); the rail has no project rows.
  + `\n[class*="_headerActions"]:has(>[data-hp-collapse-all]):not([class*="_headerActionsHidden"]){max-width:100px}`
  + `\n[class*="_rail"] [data-hp-collapse-all]{display:none}[data-hp-collapse-all]:disabled{opacity:.4;cursor:default}`
  // Delegated sessions: a solid badge with a cut-out arrow on the logo's bottom-right corner, in the logo's state color.
  + `\n[data-hp-delegated]${emptyStatusCell}{position:relative}[data-hp-delegated]${emptyStatusCell}::after{content:"";position:absolute;right:-2px;bottom:0;width:9px;height:9px;background:#4D6BFE;-webkit-mask:${delegatedMask} center/contain no-repeat;mask:${delegatedMask} center/contain no-repeat}`
  // Closed sessions (no live Harness process, or an unloaded DSH agent) show the logo and badge in gray.
  + `\n[data-hp-closed]${emptyStatusCell}::before,[data-hp-closed]${emptyStatusCell}::after{background:var(--dsw-alias-label-tertiary)}`;
const SIDEBAR_AGENT_BOARD_STYLES =
  // Collapsed sidebar hides body sections (Agent board, panel launchers, workspaces, footer), keeping the reopen toggle and New Session control.
  `\n[class*="_sidebarCol"] [class*="_root"]:has(>[class*="_logoRow"])[class*="_collapsed"] :is([data-hp-agents],[class*="_panelList"],[class*="_regionArea"],[class*="_footArea"]){display:none !important}`
  // Place panel launchers as a horizontal icon bar between New Session and the Agent board without reparenting React nodes.
  + `\n${sidebarRoot}>[class*="_scrollRegion"],${sidebarRoot}>[class*="_scrollRegion"]>[class*="_scrollArea"]{display:contents;container-type:normal}`
  + `\n${sidebarRoot} [class*="_scrollArea"]::before,${sidebarRoot} [class*="_scrollArea"]::after,${sidebarRoot}>[class*="_scrollRegion"]>[class*="_scrollFade"]{display:none}`
  + `\n${sidebarRoot} [class*="_panelList"]{order:1;flex:none;display:flex;flex-direction:row;align-items:center;gap:4px;margin:4px 0;padding:0;overflow-x:auto;scrollbar-width:none}`
  + `\n${sidebarRoot} [class*="_panelList"]::-webkit-scrollbar{display:none}`
  + `\n${sidebarRoot} [class*="_panelList"]>*{flex:1 1 0;min-width:32px;display:flex}`
  + `\n${sidebarRoot} [class*="_panelList"] [class*="_panelEntry"]{border-inline:0;border-radius:var(--dsw-radius-md);background-clip:border-box}`
  + `\n${sidebarRoot} [class*="_panelList"] [class*="_panelEntry"]>*:first-child,${sidebarRoot} [class*="_panelList"] [class*="_moreAnchor"]>*{flex:1;min-width:0;display:flex}`
  + `\n${sidebarRoot} [class*="_panelList"] [class*="_moreAnchor"]{flex-direction:row}`
  + `\n${sidebarRoot} [class*="_panelList"] button[class*="_panelRow"]{width:100%;height:36px;min-height:36px;padding:0;margin:0;border-inline:0;border-radius:var(--dsw-radius-md);background-clip:border-box;justify-content:center;gap:4px}`
  + `\n${sidebarRoot} [class*="_panelList"] [class*="_panelTrailing"]{display:contents;opacity:1}`
  + `\n${sidebarRoot} [class*="_panelList"] [class*="_panelGlyph"] svg{width:18px;height:18px}`
  + `\n${sidebarRoot} [class*="_panelList"] [class*="_panelTitle"],${sidebarRoot} [class*="_panelList"] [class*="_panelUnpin"]{display:none}`
  + `\n${sidebarRoot}>[data-hp-agents]{order:2}`
  + `\n${sidebarRoot} [class*="_regionArea"]{order:3;flex:1 1 0;min-height:0}`
  + `\n${sidebarRoot} [class*="_regionArea"] [class*="_root"]:has(>[class*="_sectionHeader"]){flex:1 1 auto;min-height:0;height:auto;max-height:none}`
  + `\n${sidebarRoot}>[class*="_footArea"]{order:4}`;
function buildMarkStyles(catalog: readonly HarnessMeta[] = BUILTIN_HARNESS_META, sidebarAgentBoard = false): string {
  const merged = new Map<string, HarnessMeta>(BUILTIN_HARNESS_META.map(item => [item.id, item]));
  for (const item of catalog) merged.set(item.id, item);
  const perHarness = [...merged.values()].flatMap(item => {
    if (!HARNESS_SELECTION_PATTERN.test(item.id)) return [];
    const base = logos[item.kind];
    if (!base) return [];
    const color = base.color;
    const markColor = (item.id === 'opencode' || item.id === 'workbuddy') ? `var(--hp-running-mark-color,${color})` : (base.mark ?? color);
    return [
      `[data-hp-harness="${item.id}"]${emptyStatusCell}::before,[data-hp-harness="${item.id}"]:not([data-hp-closed])>span:first-child::before{content:"";width:14px;height:14px;background:${markColor};-webkit-mask:${base.mask} center/contain no-repeat;mask:${base.mask} center/contain no-repeat}`
      // The host paints the selected row with its hover gray; tint it with the session's Harness color instead.
      + `\n[role="treeitem"][aria-selected="true"][data-hp-harness="${item.id}"]{--hp-tint:${color};background:${color}3D}`,
    ];
  }).join('\n');
  return perHarness + COMMON_MARK_STYLES + (sidebarAgentBoard ? SIDEBAR_AGENT_BOARD_STYLES : '');
}
const markStyles = buildMarkStyles();
/**
 * Mirror each panel launcher's accessible label to `title` while the expanded icon bar hides its text
 * (the host disables its own Tooltip while wide), and remove it when the Agent board is off, in the collapsed rail or phone drawer.
 */
// ponytail: the host disables Tooltip when wide and exposes no icon-only panel-bar option; remove if DSH adds one.
function syncPanelTooltips(enabled = currentSidebarAgentBoard()): void {
  const drawer = document.querySelectorAll('style[data-dsh-remote-control-drawer-selection]').length > 0;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[class*="_sidebarCol"] [class*="_root"]:has(>[class*="_logoRow"]) [class*="_panelList"] button[class*="_panelRow"]')) {
    const collapsed = button.closest('[class*="_collapsed"]') !== null;
    if (enabled && !drawer && !collapsed) {
      const label = button.getAttribute('aria-label');
      if (label) {
        if (button.title !== label) button.title = label;
        button.dataset.hpPanelTip = '';
      }
    } else if ('hpPanelTip' in button.dataset) {
      button.removeAttribute('title');
      delete button.dataset.hpPanelTip;
    }
  }
}
/**
 * Put a "collapse all projects" button first in the Workspace header's action cluster, and keep it disabled while no
 * project is expanded. Idempotent: every sidebar paint calls it. Self-contained so tests can run it in a page.
 */
// ponytail: the host exposes no header-action slot or expansion API, so this finds the cluster by its CSS-module local
// name and clicks expanded project headers (each click only toggles); use a host slot/API if DSH adds one.
function mountCollapseAll(label: string): void {
  const expanded = '[role="treeitem"][data-row-key^="workspace:"][aria-expanded="true"]';
  const cluster = [...document.querySelectorAll<HTMLElement>('[class*="_headerActions"]')]
    .find(element => [...element.classList].some(name => name.endsWith('_headerActions')));
  if (!cluster) return;
  let button = cluster.querySelector<HTMLButtonElement>(':scope > [data-hp-collapse-all]');
  if (!button) {
    const template = cluster.querySelector('button');
    if (!template) return;
    button = document.createElement('button');
    button.type = 'button';
    button.className = template.className;
    button.dataset.hpCollapseAll = '';
    button.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 20 5-5 5 5"/><path d="m7 4 5 5 5-5"/></svg>';
    // Collected first: hidden projects (nested, or tucked by dsh-git-sidebar) keep their own expansion and fold too.
    button.addEventListener('click', () => { for (const header of [...document.querySelectorAll<HTMLElement>(expanded)].reverse()) header.click(); });
    cluster.prepend(button);
  }
  if (button.getAttribute('aria-label') !== label) { button.setAttribute('aria-label', label); button.title = label; }
  const disabled = !document.querySelector(expanded);
  if (button.disabled !== disabled) button.disabled = disabled;
}

/** Session id from the row's React props (the host's SessionNodeItem receives `node`); undefined for non-session rows. */
// ponytail: reads React internals to mark rows even when status dots replace the leading slot; use row metadata if DSH exposes it.
function rowSessionId(row: Element): string | undefined {
  const key = Object.keys(row).find(name => name.startsWith('__reactFiber$'));
  let fiber = key ? (row as unknown as Record<string, { return?: unknown; memoizedProps?: { node?: { id?: unknown } } }>)[key] : undefined;
  for (let depth = 0; fiber && depth < 20; depth++, fiber = fiber.return as typeof fiber) {
    const id = fiber.memoizedProps?.node?.id;
    if (typeof id === 'string') return id;
  }
  return undefined;
}

type LimitState = { at: number; scheduled: boolean } | null;
type SessionActions = {
  workflow(input: FlowInput): Promise<Flow[]>;
  reports(id: string): Promise<Report[]>;
  review(id: string, action: ReviewAction, task?: string): Promise<Reviewer[]>;
  handoff(id: string): Promise<[Handoff, State]>;
  transfer(id: string, harness: string, text: string, seq: number): Promise<void>;
  notifyOverlap(id: string, warning: Overlap): Promise<null>;
  overlaps(id: string): Promise<Overlap[]>;
  parent(id: string): Promise<string | undefined>;
  limit(id: string, action: 'read' | 'schedule' | 'cancel'): Promise<LimitState>;
  quote(id: string, text: string): Promise<void>;
};
export function SessionTools({ sessionId, workflow, reports, review, handoff, transfer, overlaps, notifyOverlap, parent, limit, quote, t }: Pick<PropsRuntime<'conversation.session.header.actions'>, 'sessionId'> & PropsLocale<'harness'> & SessionActions) {
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState<string>();
  const [resume, setResume] = useState<LimitState>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [image, setImage] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [picking, setPicking] = useState(false);
  const [flows, setFlows] = useState<Flow[]>([]);
  const [flowName, setFlowName] = useState('');
  const [steps, setSteps] = useState('');
  const [trigger, setTrigger] = useState<Flow['trigger']>('manual');
  const [time, setTime] = useState('09:00');
  function changeFlow(action: FlowInput['action'], id?: string) {
    if (action === 'remove' && !window.confirm(t('flow_confirmRemove'))) return;
    void act(async () => {
      const template = action === 'add' ? {
        name: flowName, trigger, time,
        steps: steps.split('\n').map(line => line.trim()).filter(Boolean).map(line => ({ text: line.replace(/^\?/, '').trim(), approval: line.startsWith('?') })),
      } : undefined;
      const result = await workflow({ sessionId, action, ...(id ? { id } : {}), ...(template ? { template } : {}) });
      setFlows(result);
      if (template) { setSteps(''); setFlowName(''); setTrigger('manual'); }
    });
  }
  const [history, setHistory] = useState<Report[]>();
  const [model, setModel] = useState('');
  const [peers, setPeers] = useState<Reviewer[]>([]);
  const [preview, setPreview] = useState<[Handoff, State]>();
  const key = (row: Report) => row.harness + ' · ' + row.model;
  const filtered = history?.filter(row => !model || key(row) === model);
  function status(value: string) {
    return t(value === 'failed' ? 'reportFailed' : value === 'running' ? 'reportRunning' : value === 'cancelled' ? 'reportStop' : 'reportOK');
  }
  function checks(row: Report) {
    const results = row.checks.map(c => c.name + ' · ' +
      (c.code === null ? t('reportUnknown') : c.code === 0 ? t('checkPassed') : t('reportFailed') + ' (' + c.code + ')'));
    return t('testsLabel') + ' · ' + (results.join(', ') || t('reportUnknown'));
  }
  function fileLine(f: NonNullable<Report['files']>[number]) {
    return f.path + ' ' + (f.binary ? '—' : '+' + f.added + ' −' + f.removed);
  }
  const [conflicts, setConflicts] = useState<Overlap[]>([]);
  const [target, setTarget] = useState('');
  const selected = useRef('');
  const [source, setSource] = useState('');
  const excerpt = source.trim() ? '[' + source.trim() + ']\n' + text : text;
  useEffect(() => {
    setSource('');
    setBusy(false); setPicking(false); setPreview(undefined); setPeers([]); setHistory(undefined);
    setFlows([]); setFlowName(''); setSteps(''); setTrigger('manual');
    setOpen(false); setText(''); setImage(undefined); setResume(null); setOrigin(undefined); selected.current = '';
  }, [sessionId]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setPreview(undefined); setTarget(''); setConflicts([]); setModel(''); setPeers([]); setHistory(undefined);
    void overlaps(sessionId).then(rows => { if (active) setConflicts(rows); }, e => { if (active) setError(String(e)); });
    void Promise.all([parent(sessionId), limit(sessionId, 'read')]).then(([id, state]) => {
      if (active) { setOrigin(id); setResume(state); }
    }, cause => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [sessionId, open]);
  async function act(work: () => Promise<void>) {
    if (busy) return;
    setError(''); setBusy(true);
    try { await work(); } catch (cause) { setError(String(cause)); } finally { setBusy(false); }
  }
  function insert(id: string) {
    void act(async () => {
      await quote(id, excerpt);
      setSource('');
      setText(''); setOpen(false);
    });
  }
  return <>
    <button type="button" aria-expanded={open} className="hp-dispatch-pill"
      onPointerDown={() => {
        const selection = window.getSelection();
        selected.current = selection?.toString() ?? '';
        if (!selection?.rangeCount || !selected.current.trim()) return;
        const node = selection.getRangeAt(0).commonAncestorContainer;
        const el = node instanceof Element ? node : node.parentElement;
        const turn = el?.closest('[data-chat-turn]')?.getAttribute('data-chat-turn');
        const tool = el?.closest('[data-tool]')?.getAttribute('data-tool');
        const file = el?.closest('[data-files-path]')?.getAttribute('data-files-path');
        const info = [turn && t('reportTurn', { n: turn }), tool, file].filter(Boolean).join(' · ');
        if (info) selected.current = '[' + info + ']\n' + selected.current;
      }}
      onClick={() => {
        if (selected.current.trim()) { const quote = selected.current; setText(previous => [previous, quote].filter(Boolean).join('\n\n')); setSource(''); }
        selected.current = ''; setError(''); setOpen(true);
      }}>{t('toolsMenu')}</button>
    {open && createPortal(<div className="hp-dispatch-backdrop" style={picking ? {visibility: 'hidden'} : undefined} onKeyDown={e => { if (!busy && e.key === 'Escape') setOpen(false); }}>
      <div className="hp-dispatch-modal hp-session-tools" style={{ overflowY: 'auto', maxHeight: '85dvh', overflowWrap: 'anywhere' }} role="dialog" aria-modal="true" aria-label={t('toolsMenu')}>
        <div className="hp-dispatch-head"><strong>{t('toolsMenu')}</strong>
          <button type="button" className="hp-rewind-close" aria-label={t('editCancel')} disabled={busy} onClick={() => setOpen(false)}>×</button></div>
        {resume && <div className="hp-dispatch-section">
          <span>{t('resetTime')} · <time style={{whiteSpace: 'nowrap'}}>{new Date(resume.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short', hour12: false })}</time></span>
          <button type="button" className="hp-dispatch-pill" disabled={busy} onClick={() => void act(async () => {
            setResume(await limit(sessionId, resume.scheduled ? 'cancel' : 'schedule'));
          })}>{t(resume.scheduled ? 'cancelResume' : 'resumeOnce')}</button>
        </div>}
        <input value={source} aria-label={t('excerptSource')} placeholder={t('excerptSource')} onChange={e => setSource(e.target.value)} />
        <textarea autoFocus rows={3} value={text} style={{ width: '100%', boxSizing: 'border-box', fontSize: 16, color: 'inherit', background: 'transparent' }}
          aria-label={t('quoteSelection')} placeholder={t('quoteHint')} onChange={e => setText(e.target.value)} />
        <div className="hp-edit-bar">
          <button type="button" disabled={busy} onClick={() => void act(async () => {
            setPicking(true);
            try {
              const item = await pickElement();
              if (item) {
                setText(previous => [previous, item.text].filter(Boolean).join('\n'));
                setImage(item.image); setCopied(false);
                if (item.restricted) setError(t('restrictedPage'));
              }
            } finally { setPicking(false); }
          })}>{t('pickElement')}</button>
          <button type="button" disabled={busy || !text.trim()} onClick={() => insert(sessionId)}>{t('quoteSelection')}</button>
          {origin && <button type="button" disabled={busy || !text.trim()} onClick={() => insert(origin)}>{t('quoteParent')}</button>}
        </div>
        {image && <button type="button" onClick={() => void act(async () => {
          const blob = await (await fetch(image)).blob();
          await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
          setCopied(true);
        })}><img alt="" src={image} style={{ maxWidth: '100%', maxHeight: 160 }} />{t(copied ? 'clipCopied' : 'copyClip')}</button>}
        {conflicts.map((conflict, index) => <div className="hp-dispatch-section" key={index}>
          <strong>{t('overlap')}</strong>{conflict.tasks} · {conflict.paths.join(', ')}
          <button type="button" className="hp-dispatch-pill" disabled={busy} onClick={() => void act(async () => {
            await quote(sessionId, t('overlap') + ' · ' + conflict.tasks + '\n' + conflict.paths.join('\n'));
            setOpen(false);
          })}>{t('notifyTeam')}</button>
          {conflict.owner && <button type="button" className="hp-dispatch-pill" disabled={busy} onClick={() => void act(async () => {
            await notifyOverlap(sessionId, conflict);
            setConflicts(rows => rows.filter(row => row !== conflict));
          })}>{t('notifyOwner', { name: conflict.owner })}</button>}
        </div>)}
        {!origin && <div className="hp-dispatch-section">
          {!preview ? <button type="button" className="hp-dispatch-pill" disabled={busy} onClick={() => void act(async () => {
            const data = await handoff(sessionId);
            setPreview(data); if (!text) setText(data[0].text);
          })}>{t('transfer')}</button> : <>
            <span className="hp-rewind-hint">{t('transferHint')}</span>
            <div className="hp-edit-bar">
              <button type="button" onClick={() => setText(preview[0].text)}>{t('forkDialogScopeAll')}</button>
              <button type="button" onClick={() => setText(t('taskTemplate') + text)}>{t('summary')}</button>
              <button type="button" onClick={() => setText(preview[0].last)}>{t('forkDialogScopeTurn')}</button>
            </div>
            <div className="hp-dispatch-harnesses">{(preview[1].availableHarnesses ?? []).filter(id => id !== 'dsh' && id !== preview[1].harness).map(id =>
              <button key={id} type="button" className="hp-dispatch-pill" aria-pressed={target === id} onClick={() => setTarget(id)}>{id}</button>)}</div>
            {excerpt.length > 100000 && <span role="alert">{t('tooLong', { n: excerpt.length, max: 100000 })}</span>}
            <button type="button" className="hp-edit-send" disabled={busy || !target || !text.trim() || excerpt.length > 100000} onClick={() => void act(async () => {
              await transfer(sessionId, target, excerpt, preview[0].seq); setSource(''); setOpen(false); setText('');
            })}>{t('transferNow')}</button>
          </>}
        </div>}
        {!origin && <details className="hp-dispatch-section" onToggle={e => {
          if (e.currentTarget.open) void act(async () => setPeers(await review(sessionId, 'read')));
        }}>
          <summary>{t('reviewTitle')}</summary>
          <p className="hp-rewind-hint">{t('reviewHint')}</p>
          <div className="hp-edit-bar">
            <button type="button" disabled={busy || !text.trim() || excerpt.length > 12000 || peers.some(p => p.status === 'running')} onClick={() => void act(async () => setPeers(await review(sessionId, 'start', excerpt)))}>{t('reviewStart')}</button>
            <button type="button" disabled={busy} onClick={() => void act(async () => setPeers(await review(sessionId, 'read')))}>{t('reviewRefresh')}</button>
          </div>
          {excerpt.length > 12000 && <span role="alert">{t('tooLong', { n: excerpt.length, max: 12000 })}</span>}
          {peers.map(p => <details key={p.id}><summary>{p.name} · {status(p.status)}</summary>
            <p style={{ whiteSpace: 'pre-wrap' }}>{p.answer}</p>
            <button type="button" disabled={!p.answer} onClick={() => setText(p.answer)}>{t('quoteSelection')}</button>
          </details>)}
          {peers.length === 2 && <button type="button" className="hp-dispatch-pill" disabled={busy || peers.some(p => p.status !== 'completed')} onClick={() => void act(async () => setPeers(await review(sessionId, 'summarize')))}>{t('reviewSum')}</button>}
        </details>}
        <details className="hp-dispatch-section" onToggle={e => {
          if (e.currentTarget.open) void act(async () => setHistory(await reports(sessionId)));
        }}>
          <summary>{t('reportTitle')}</summary>
          {!history?.length ? <p>{t('reportNone')}</p> : <>
            <select value={model} aria-label={t('allModels')} onChange={e => setModel(e.target.value)}>
              <option value="">{t('allModels')}</option>
              {[...new Set(history.map(key))].map(id => <option key={id}>{id}</option>)}
            </select>
            <span> · {filtered?.some(r => r.tokens != null) ? filtered.reduce((n, r) => n + (r.tokens ?? 0), 0).toLocaleString() : '—'} tokens</span>
            {filtered?.slice().reverse().map((row, i) => <details key={row.started} open={i === 0}>
              <summary>{t('reportTurn', { n: row.turn })} · {key(row)} · {row.thinking ?? '—'}</summary>
              {new Date(row.started).toLocaleString()} · {status(row.status)} · {Math.round((row.ended - row.started) / 1000)}s · {row.tokens ?? '—'} tokens · {t('cacheHits')} {row.cached ?? '—'}
              <p>{checks(row)}</p>
              <div>{t('reportFiles')} · {row.files?.length ?? t('reportUnknown')}</div>
              {row.files?.map(f => <div key={f.path}>{fileLine(f)}</div>)}
              <button type="button" className="hp-dispatch-pill" disabled={busy} onClick={() => void act(async () => {
                const report = [t('reportTurn', { n: row.turn }) + ' · ' + key(row) + ' · ' + status(row.status),
                  checks(row), t('reportFiles') + ' · ' + (row.files?.length ?? t('reportUnknown')), ...(row.files ?? []).map(fileLine)];
                await quote(sessionId, report.join('\n'));
                setOpen(false);
              })}>{t('quoteReport')}</button>
            </details>)}
          </>}
        </details>
        {!origin && <details className="hp-tools-flow" onToggle={e => { if (e.currentTarget.open) changeFlow('list'); }}>
          <summary>{t('flow_flows')}</summary>
          <p className="hp-rewind-hint">{t('flow_flowWarning')}</p>
          <div className="hp-dispatch-section">
            <input placeholder={t('flow_flowName')} aria-label={t('flow_flowName')} value={flowName} onChange={e => setFlowName(e.target.value)} />
            <textarea rows={3} value={steps} placeholder={t('flow_flowSteps')} aria-label={t('flow_flowSteps')} onChange={e => setSteps(e.target.value)} />
            <select aria-label={t('flow_flows')} value={trigger} onChange={e => setTrigger(e.target.value as Flow['trigger'])}>
              {(['manual','daily','completed','testFailed'] as const).map(item => <option key={item} value={item}>{t(`flow_${item}`)}</option>)}
            </select>
            {trigger === 'daily' && <input type="time" value={time} onChange={e => setTime(e.target.value)} aria-label={t('flow_daily')} />}
            <div className="hp-edit-bar">
              <button type="button" disabled={busy || !steps.trim() || !flowName.trim()} onClick={() => changeFlow('add')}>{t('flow_flowSave')}</button>
              <button type="button" disabled={busy} onClick={() => changeFlow('list')}>{t('flow_flowRefresh')}</button>
            </div>
            {flows.map(row => <div key={row.id}>
              <strong>{row.name}</strong> · {t(`flow_${row.trigger}`)} {row.trigger === 'daily' ? row.time : ''} · {t(`flow_${row.status}`)}
              <p>{row.step + 1}/{row.steps.length} · {row.steps[row.step]?.text}</p>
              {row.error && <div role="alert">{row.error}</div>}
              <div className="hp-edit-bar">
                <button type="button" disabled={busy || !!steps.trim() || !!flowName.trim()} onClick={() => {
                  setFlowName(row.name);
                  setSteps(row.steps.map(step => (step.approval ? '?' : '') + step.text).join('\n'));
                  setTrigger('manual');
                }}>{t('reuseSteps')}</button>
                {(['ready','done'] as string[]).includes(row.status) && <button disabled={busy} onClick={() => changeFlow('run', row.id)}>{t('flow_run')}</button>}
                {row.status === 'approval' && <button disabled={busy} onClick={() => changeFlow('approve', row.id)}>{t('flow_approve')}</button>}
                {row.status === 'failed' && <button disabled={busy} onClick={() => changeFlow('resume', row.id)}>{t('flow_retryStep')}</button>}
                <button disabled={busy} onClick={() => changeFlow(row.status === 'paused' ? 'resume' : 'pause', row.id)}>{t(row.status === 'paused' ? 'flow_resume' : 'flow_pause')}</button>
                {row.status !== 'running' && <button disabled={busy} onClick={() => changeFlow('remove', row.id)}>{t('flow_removeFlow')}</button>}
              </div>
            </div>)}
          </div>
        </details>}
        {error && <div role="alert" className="hp-edit-error">{error}</div>}
      </div>
    </div>, document.body)}
  </>;
}

function WorkingDirectoryAction({ sessionId, useSessions, loadDirectory, t }: Pick<PropsRuntime<'conversation.session.header.actions'>, 'sessionId' | 'useSessions'> & PropsLocale<'harness'> & {
  loadDirectory: (id: string) => Promise<string | undefined>;
}) {
  const { MenuSurface, useDismissOnOutsidePointer } = require('@deepseek-ai/dsh-client-ui-primitives') as typeof import('@deepseek-ai/dsh-client-ui-primitives');
  const Surface = MenuSurface ?? 'div';
  const anchorName = `--hp-directory-${useId().replaceAll(':', '')}`;
  const anchor = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [resolved, setResolved] = useState<{ id: string; cwd?: string }>();
  useDismissOnOutsidePointer(anchor, open, setOpen, panel);
  const summaryCwd = useSessions(state => {
    const summary = state.byId[sessionId], values = summary?.projectionValues;
    return values && 'workingDirectory' in values && typeof values.workingDirectory === 'string' ? values.workingDirectory : summary?.cwd;
  });
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setResolved(undefined);
    void loadDirectory(sessionId).then(cwd => { if (active) setResolved({ id: sessionId, cwd }); }, () => {});
    return () => { active = false; };
  }, [sessionId, open, loadDirectory, summaryCwd]);
  const cwd = (resolved?.id === sessionId ? resolved.cwd : undefined) ?? summaryCwd;
  return <div data-hp-directory-action>
    <button ref={anchor} type="button" className="hp-directory-trigger" style={{ anchorName }} aria-label={t('workingDirectory')} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(value => !value)}><FolderIcon /><span className="hp-directory-label">{t('workingDirectory')}</span></button>
    {open && createPortal(<Surface ref={panel} className="hp-panel hp-directory-panel" role="dialog" aria-label={t('workingDirectory')} data-hp-menu-surface={typeof MenuSurface === 'undefined' ? undefined : ''}
      style={{ positionAnchor: anchorName }}>
      <div className="hp-panel-head">{t('workingDirectory')}</div>
      <div className="hp-directory-path">{cwd || t('noWorkingDirectory')}</div>
    </Surface>, document.body)}
  </div>;
}

export async function apply(ctx: Context): Promise<void> {
  const unmount = await ctx.remote.$mount(contribution);
  ctx.effect(() => unmount, 'harness: Remote client');
  ctx.effect(() => ctx.locale.register('harness',{zh,en}), 'harness: locale');
  ctx.effect(() => {
    const style=document.createElement('style');
    style.setAttribute('data-plugin', 'dsh-harness-provider');
    style.textContent=styles+subagentCleanupStyles;
    document.head.append(style);return ()=>style.remove();
  }, 'harness: selector styles');
  ctx.effect(() => {
    const style=document.createElement('style');
    style.setAttribute('data-plugin', 'dsh-harness-provider');
    const syncStyle = () => { style.textContent = buildMarkStyles(currentHarnessCatalog(), currentSidebarAgentBoard()); };
    syncStyle();
    const stopCatalog = subscribeHarnessCatalog(syncStyle);
    const stopBoard = subscribeSidebarAgentBoard(syncStyle);
    document.head.append(style);return ()=>{stopCatalog();stopBoard();style.remove();};
  }, 'harness: sidebar mark styles');
  // Harness per session for the composer menus; the selector reports every switch, a failed read is retried next time.
  const harnesses = new Map<string, Promise<State['harness']>>();
  const harnessOf = (remote: Api, sessionId: string) => {
    let harness = harnesses.get(sessionId);
    if (!harness) {
      harnesses.set(sessionId, harness = value(remote.state({ sessionId })).then(state => state.harness));
      harness.catch(() => { if (harnesses.get(sessionId) === harness) harnesses.delete(sessionId); });
    }
    return harness;
  };
  // The host's Agent Team remote exists only where its Team plugin is mounted.
  type AgentTeams = { setEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; error?: { message: string } }> };
  let teams: AgentTeams | undefined;
  ctx.inject(['remote.agentTeams'] as never, scope => {
    teams = (scope.remote as unknown as { agentTeams: AgentTeams }).agentTeams;
    scope.effect(() => () => { teams = undefined; });
  });
  ctx.inject(['sessions', 'remote.harness'], scope => {
    refreshAvailable(scope.remote.harness);
    let nativeSeats: Array<()=>void> = [];
    const known = new Map<string,State['harness']>();
    const knownVersion = new Map<string, number>();
    // Harness, delegation and running state per session id for sidebar marks; visible rows are re-read on an interval and when the session list changes.
    const fetched = new Set<string>(), delegated = new Set<string>(), running = new Set<string>();
    let frame = 0, loading = false;
    const ht = ctx.locale.bind('harness');
    function paint() {
      frame = 0;
      mountCollapseAll(ht('collapseAllProjects'));
      syncPanelTooltips();
      const {byId}=scope.sessions.list.getSnapshot();
      const missing: string[] = [];
      for (const row of document.querySelectorAll<HTMLElement>('[role="treeitem"]')) {
        const id=rowSessionId(row);
        if (!id) continue;
        const summary=byId[id as keyof typeof byId];
        if (!summary) continue;
        const harness=known.get(id);
        if (harness && row.dataset.hpHarness !== harness) row.dataset.hpHarness=harness;
        if (delegated.has(id) && row.dataset.hpDelegated === undefined) row.dataset.hpDelegated='';
        if (summary.running === (row.dataset.hpRunning === undefined)) { if (summary.running) row.dataset.hpRunning=''; else delete row.dataset.hpRunning; }
        const closed = !summary.running && !running.has(id);
        if (harness && closed !== (row.dataset.hpClosed !== undefined)) { if (closed) row.dataset.hpClosed=''; else delete row.dataset.hpClosed; }
        if (!fetched.has(id)) missing.push(id);
      }
      if (!missing.length || loading) return;
      loading=true;
      const versions = new Map(missing.map(id => [id, knownVersion.get(id) ?? 0]));
      void value(scope.remote.harness.harnesses({sessionIds:missing})).then(result => {
        for (const [id,mark] of Object.entries(result)) {
          if ((knownVersion.get(id) ?? 0) !== versions.get(id)) continue;
          fetched.add(id); if (mark.delegated) delegated.add(id);
          if (mark.running) running.add(id); else running.delete(id);
          known.set(id,mark.harness);
        }
      }, () => {}).finally(() => { loading=false; schedule(); });
    }
    const schedule = () => { if (!frame) frame=requestAnimationFrame(paint); };
    const listeners = new Set<() => void>();
    const reads = new Map<string, Promise<State>>();
    const hiddenStyle = document.createElement('style');
    hiddenStyle.setAttribute('data-plugin', 'dsh-harness-provider-edits');
    let activeSession: string | undefined;
    const hiddenTurns = new Set<number>();
    function paintEditedTurns(id: string, state: State) {
      if (id !== activeSession) return;
      for (const turn of state.supersededTurns) hiddenTurns.add(turn);
      hiddenStyle.textContent = [...hiddenTurns].map(turn => `[data-chat-flow] > [data-chat-turn="${turn}"],[data-chat-flow] > [data-slot="conversation.chat.flow"] > [data-chat-turn="${turn}"]{display:none!important}`).join('\n');
    }
    scope.effect(() => scope.slots.inject('conversation.session.header.actions', () => scope.slots.register({
      name: 'conversation.session.header.actions', id: 'harness-session-tools', locale: 'harness',
      inject: (): SessionActions => ({
        workflow: input => value(scope.remote.harness.workflow(input)),
        reports: sessionId => value(scope.remote.harness.reports({ sessionId })),
        review: (sessionId, action, task) => value(scope.remote.harness.peerReview({sessionId, action, ...(task ? { task } : {})})),
        notifyOverlap: (sessionId, warning) => value(scope.remote.harness.notifyOverlap({sessionId, warning})),
        overlaps: sessionId => value(scope.remote.harness.overlaps({ sessionId })),
        handoff: sessionId => Promise.all([value(scope.remote.harness.handoff({ sessionId })), value(scope.remote.harness.state({ sessionId }))]),
        transfer: async (sessionId, harness, text, seq) => {
          const next = await value(scope.remote.harness.select({ sessionId, harness, handoff: { text, seq } }));
          (ctx.get('commandUi') as { directory?: { resetSession?: (id: string) => void } } | undefined)?.directory?.resetSession?.(sessionId);
          paintEditedTurns(sessionId, next);
          for (const listener of listeners) listener();
        },
        parent: async id => (await value(scope.remote.harness.harnesses({ sessionIds: [id] })))[id]?.sideParent,
        limit: (sessionId, action) => value(scope.remote.harness.continuation({sessionId, action})),
        quote: async (id, text) => {
          const target = id as SessionId;
          const workspace = ctx.get('uiWorkspace') as UiWorkspace;
          const conversation = scope.get('conversation');
          if (!conversation || !workspace) throw new Error('当前窗口不支持插入引用');
          workspace.openSession(target);
          for (let attempt = 0; attempt < 40; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            const binding = scope.sessions.binding(target);
            if (binding && conversation.input.for(binding.ctx).insertQuote(text)) return;
          }
          throw new Error('无法插入引用，请检查目标草稿');
        },
      }),
    }, props => <SessionTools key={props.sessionId} {...props} />)), 'harness: session tools');
    // The host's per-session model directory is the one shared, durable view of "which provider this session is on":
    // both the /model popup and the composer seat write it, so the quota chip follows a switch without waiting a poll.
    // Handles are cached per session so React keeps one subscription across renders; a missing service (older host)
    // returns null and leaves the interval as the only refresh.
    const providers = new Map<string, ModelProvider>();
    const modelProvider: Injected['modelProvider'] = id => {
      const cached = providers.get(id);
      if (cached) return cached;
      const directories = scope.get('modelDirectories');
      if (!directories) return null;
      let handle: ModelProvider;
      try {
        const { store } = directories.directoryFor(id as never);
        handle = { get: () => store.getSnapshot().current?.provider ?? null, model: () => store.getSnapshot().current?.model ?? null, subscribe: onChange => store.subscribe(onChange) };
      } catch { return null; }
      providers.set(id, handle);
      return handle;
    };
    // `/plan` switches permission or collaboration mode, and `/clear` resets native context and usage; the seats re-read at once.
    scope.on('command/executed', (_sessionId, name) => { if (name === 'plan' || name === 'clear') for (const listener of listeners) listener(); });
    const api: Injected = {
      setTeamMode:async (sessionId,enabled)=>{
        if (!teams) return 'agentTeams unavailable';
        const response=await teams.setEnabled(sessionId,enabled);
        return response.ok ? null : response.error?.message ?? '';
      },
      recover:(sessionId,action)=>value(scope.remote.harness.recover({sessionId,action})),
      confirmRewind:(sessionId,token)=>value(scope.remote.harness.confirmRewind({sessionId,token})),
      secretStatus:id=>value(scope.remote.harness.secretStatus({sessionId:id})),
      answerSecret:(sessionId,id,answers,cancelled)=>value(scope.remote.harness.answerSecret({sessionId,id,answers,cancelled})),
      read:async id=>{ const next = await retryTransient(() => scope.remote.harness.state({sessionId:id})); paintEditedTurns(id, next); return next; },
      select:async (id,harness)=>{ const next = await value(scope.remote.harness.select({sessionId:id,harness})); (ctx.get('commandUi') as { directory?: { resetSession?: (sessionId: string) => void } } | undefined)?.directory?.resetSession?.(id); paintEditedTurns(id, next); return next; },
      models:id=>retryTransient(() => scope.remote.harness.models({sessionId:id})),
      loginWorkbuddy:async id=>{ await value(scope.remote.harness.loginWorkbuddy({sessionId:id})); for (const listener of listeners) listener(); },
      selectModel:async(id,model)=>{ const next = await value(scope.remote.harness.selectModel({sessionId:id,model})); for (const listener of listeners) listener(); return next; },
      selectThinking:(id,thinking)=>value(scope.remote.harness.selectThinking({sessionId:id,thinking})),
      selectPermission:(id,permission)=>value(scope.remote.harness.selectPermission({sessionId:id,permission})),
      selectConfig:(id,configId,value_)=>value(scope.remote.harness.selectConfig({sessionId:id,configId,value:value_})),
      projects:async id=>{
        const [state,list]=await Promise.all([value(scope.remote.harness.state({sessionId:id})),value(scope.remote.harness.workspaces({sessionId:id}))]);
        return linkable(state.linked,list,state.linkedPaths);
      },
      linkProjects:(id,workspaceIds,paths)=>value(scope.remote.harness.linkProjects({sessionId:id,workspaceIds,paths})),
      directories:(id,path)=>value(scope.remote.harness.directories({sessionId:id,...(path?{path}:{})})),
      usage:id=>value(scope.remote.harness.usage({sessionId:id})),
      quota:id=>value(scope.remote.harness.quota({sessionId:id})),
      subscribeQuota:(id, listener)=>{
        const stream = scope.remote.$stream({ name: 'harness quota',
          open: signal => scope.remote.harness.watchQuota({ sessionId: id }, signal),
          ended: () => new Error('额度订阅已结束') });
        void (async () => { for await (const item of stream) { item.accept(); listener(); } })().catch(() => {});
        return () => { void stream.dispose(); };
      },
      viewing:id=>value(scope.remote.harness.viewing({sessionId:id})),
      modelProvider,
      changed:(id,harness)=>{
        knownVersion.set(id, (knownVersion.get(id) ?? 0) + 1);
        known.set(id,harness);
        harnesses.set(id,Promise.resolve(harness));
        reads.delete(id);
        fetched.delete(id);
        if (harness === 'dsh') { running.delete(id); setLinkPanel(id, false); }
        syncModel();
        schedule();
        for (const listener of listeners) listener();
      },
      subscribe:listener=>{listeners.add(listener);return ()=>{listeners.delete(listener);};},
    };
    const stateCache = new Map<string, State>();
    const notifyState = (id: string, next: State) => {
      stateCache.set(id, next);
      paintEditedTurns(id, next);
      for (const listener of listeners) listener();
      return next;
    };
    const editApi: EditInjected = {
      cached: id => stateCache.get(id),
      read: id => {
        let read = reads.get(id);
        if (!read) {
          reads.set(id, read = api.read(id).then(next => { stateCache.set(id, next); return next; }));
          read.finally(() => reads.delete(id)).catch(() => {});
        }
        return read;
      },
      edit: (sessionId, seq, text, requestId, options) => value(scope.remote.harness.edit({
        sessionId, seq, text, requestId,
        ...(options?.restoreFiles ? { restoreFiles: true } : {}),
        ...(options?.keepAttachmentIndices ? { keepAttachmentIndices: options.keepAttachmentIndices } : {}),
        ...(options?.images?.length ? { images: options.images } : {}),
      })).then(state => notifyState(sessionId, state)),
      previewRewind: (sessionId, turn) => value(scope.remote.harness.previewRewind({ sessionId, turn })),
      rewindDiff: (sessionId, token) => value(scope.remote.harness.rewindDiff({ sessionId, token })),
      confirmRewind: (sessionId, token, mode) => value(scope.remote.harness.confirmRewind({ sessionId, token, ...(mode ? { mode } : {}) }))
        .then(state => notifyState(sessionId, state)),
      restoreDraft: (sessionId, text) => {
        if (!text.trim()) return;
        try {
          const conv = scope.get('conversation' as never) as {
            input?: {
              requestDraftInitialization?: (binding: unknown, opts: { prompt: string; whenDraftExists: 'keep' }) => unknown;
              for?: (actx: unknown) => { focus?: () => void };
            };
          } | undefined;
          const binding = (scope.sessions as unknown as { binding?: (id: string) => { ctx: unknown } | undefined }).binding?.(sessionId);
          if (!conv?.input || !binding) return;
          conv.input.requestDraftInitialization?.(binding, { prompt: text, whenDraftExists: 'keep' });
          conv.input.for?.(binding.ctx)?.focus?.();
        } catch { /* Best-effort: older host builds may not expose draft initialization. */ }
      },
      subscribe: api.subscribe,
      host: () => scope.slots.entries('conversation.chat.node').filter(entry => entry.options.key === 'user' && entry.component !== EditableUserMessage)
        .sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0))[0]?.component as ComponentType<ChatNodeViewProps<'user'>> | undefined,
      ht: ctx.locale.bind('harness'),
    };
    function syncModel() {
      const {byId}=scope.sessions.list.getSnapshot();
      // The open session is the one the main view retains (the snapshot has no `current` since DSH 0.1.6).
      const current=Object.values(byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id;
      if (current !== activeSession) {
        activeSession = current;
        hiddenTurns.clear();
        hiddenStyle.textContent = '';
      }
      for (const id of known.keys()) if (!(id in byId)) known.delete(id);
      for (const id of fetched) if (known.get(id) === 'dsh' && id !== current) fetched.delete(id);
      schedule();
      const external=current !== undefined && known.get(current) !== undefined && known.get(current) !== 'dsh';
      if (external && !nativeSeats.length) {
        nativeSeats = [scope.slots.register({ name: 'conversation.input.plan', priority: -100 }, () => null)];
        nativeSeats.push(scope.slots.register({ name: 'conversation.input.permission', priority: -100, locale: 'harness', inject: () => api }, HarnessPermission));
        nativeSeats.push(scope.slots.register({ name: 'conversation.input.model', priority: -100, locale: 'harness', inject: () => api }, HarnessModel));
        // After the host's session stats (order 0), where the host draws a DSH session's context reading.
        nativeSeats.push(scope.slots.register({ name: 'conversation.composer.dock', id: 'harness-context', order: 100, locale: 'harness', inject: () => api }, HarnessContext));
        nativeSeats.push(scope.slots.register({ name: 'settings.onboarding', id: 'deepseek-official', priority: -100 }, ExternalOnboarding));
        nativeSeats.push(scope.slots.inject('conversation.chat.node', () => wrapUserRenderers(scope.slots, editApi)));
      }
      if (!external && nativeSeats.length) { for (const dispose of nativeSeats) dispose(); nativeSeats = []; }
    }
    scope.effect(()=>{
      document.head.append(hiddenStyle);
      const stop=scope.sessions.list.subscribe(syncModel);
      syncModel();
      return ()=>{stop();hiddenStyle.remove();for (const dispose of nativeSeats) dispose();};
    },'harness: native model seat');
    const sessions = scope.sessions, teammateText = ctx.locale.bind('harness'); // Captured now: a render cannot read `ctx`.
    scope.effect(() => disableTeammatePermission(scope.slots, id => sessions.subagentAddress(id as SessionId) !== undefined, () => teammateText('teammatePermission')),
      'harness: teammate permission');
    scope.effect(()=>{
      const observer=new MutationObserver(schedule);
      observer.observe(document.body,{childList:true,subtree:true});
      const stopBoard = subscribeSidebarAgentBoard(schedule);
      schedule();
      // Processes start with a turn and are reclaimed when idle, so every visible row is re-read periodically.
      // ponytail: polls all visible rows every 5s; push process start/exit events if the sidebar grows large.
      const refresh=setInterval(()=>{fetched.clear();schedule();},5_000);
      return ()=>{observer.disconnect();stopBoard();clearInterval(refresh);cancelAnimationFrame(frame);frame=0;for (const button of document.querySelectorAll('[data-hp-collapse-all]')) button.remove();for (const button of document.querySelectorAll<HTMLElement>('[data-hp-panel-tip]')) { button.removeAttribute('title'); delete button.dataset.hpPanelTip; }for (const row of document.querySelectorAll<HTMLElement>('[data-hp-harness],[data-hp-delegated],[data-hp-running],[data-hp-closed]')) { delete row.dataset.hpHarness; delete row.dataset.hpDelegated; delete row.dataset.hpRunning; delete row.dataset.hpClosed; }};
    },'harness: sidebar marks');
    const nativeQuotaReads = new Map<string, { at: number; value: Promise<Quota> }>();
    const readNativeQuota = (sessionId: string, provider: string) => {
      const key = `${sessionId}\0${provider}`;
      const cached = nativeQuotaReads.get(key);
      if (cached && Date.now() - cached.at < 60_000) return cached.value;
      const result = value(scope.remote.harness.quota({ sessionId, provider }));
      nativeQuotaReads.set(key, { at: Date.now(), value: result });
      return result;
    };
    scope.slots.inject('conversation.input.model.label', () => scope.slots.register({
      name: 'conversation.input.model.label', locale: 'harness',
      inject: () => ({ readQuota: readNativeQuota, resolveText: (text: NonNullable<PropsRuntime<'conversation.input.model.label'>['model']['badge']>['text']) => ctx.locale.resolveText(text) }),
    }, NativeModelLabel));
    scope.slots.inject('conversation.input.left',()=>scope.slots.register({
      name:'conversation.input.left',id:'harness-selector',order:-100,locale:'harness',inject:()=>api,
    },HarnessSelect));
    scope.slots.inject('conversation.input.overlay',()=>scope.slots.register({
      name:'conversation.input.overlay',id:'harness-linked-projects',order:10,locale:'harness',inject:()=>api,
    },LinkedProjectsPanel));
  });
  // `/` in a Harness session keeps the DSH rows a Harness carries out: attaching files, and goal / plan / compact / clear, which the
  // server runs on the Harness. The rest act on DSH's agent (the server already hides its commands); a typed `/model`
  // reaches the Harness as a prompt instead of DSH's model picker.
  ctx.inject(['commandUi', 'remote.harness', 'remote.commands'], scope => {
    type Source = {
      candidates(session: ClientSessionContext, request: { query: string; position?: string }, ...rest: unknown[]): Promise<readonly InputTriggerCandidate[]>;
      dispatch(pick: InputTriggerPick): PickOutcome;
      matchSpace(session: ClientSessionContext, token: string): PickOutcome;
      matchEnter(session: ClientSessionContext, line: string, signal?: AbortSignal, envelope?: SubmitEnvelope): Promise<PickOutcome>;
    };
    const runtime = scope.commandUi as unknown as Source;
    const t = ctx.locale.bind('harness');
    const external = async (sessionId: string) => (await harnessOf(scope.remote.harness, sessionId).catch(() => 'dsh')) !== 'dsh';
    const candidates = runtime.candidates.bind(runtime), dispatch = runtime.dispatch.bind(runtime);
    const matchSpace = runtime.matchSpace.bind(runtime), matchEnter = runtime.matchEnter.bind(runtime);
    const kept = new Set(['file', 'link', 'goal', 'plan', 'compact', 'clear']);
    // `+` menu → Add: opens the linked-projects panel, with a keyboard the `+` tap raised put away again.
    const typing = trackTyping();
    scope.effect(() => typing.stop, 'harness: who raised the keyboard');
    scope.effect(() => scope.commandUi.register({
      name: 'link', label: () => t('linked'), description: () => t('linkedHint'), icon: LinkIcon, available: () => true,
      ui: { kind: 'action', run: session => { typing.putAway(); setLinkPanel(session.sessionId, true); } },
    }), 'harness: linked projects command');
    const replacements: Source = {
      candidates: async (session, request, ...rest) => {
        const original = await candidates(session, request, ...rest);
        // Linking and `/clear` only apply to external Harness sessions; DSH native hides both.
        const unplaced = await external(session.sessionId) ? original.filter(row => kept.has(row.name)).map(row => row.name === 'clear'
          ? { ...row, label: t('clear'), description: t('clearDescription'), icon: ClearIcon, section: t('commands') } : row) : original.filter(row => row.name !== 'link' && row.name !== 'clear');
        const link = unplaced.find(row => row.name === 'link'), others = unplaced.filter(row => row !== link), file = others.findIndex(row => row.name === 'file');
        return link && file >= 0 ? [...others.slice(0, file + 1), { ...link, section: others[file]!.section }, ...others.slice(file + 1)] : unplaced;
      },
      dispatch: pick => dispatch(pick),
      matchSpace: (session, token) => matchSpace(session, token),
      matchEnter: async (session, line, ...rest) => {
        const trimmed = line.trim();
        if (/^\/model(\s|$)/.test(trimmed) && await external(session.sessionId)) return undefined;
        if (/^\/clear(\s|$)/.test(trimmed) && !await external(session.sessionId)) return undefined;
        return matchEnter(session, line, ...rest);
      },
    };
    const descriptors = Object.getOwnPropertyDescriptors(runtime);
    scope.effect(() => {
      Object.assign(runtime, replacements);
      return () => {
        // Cordis wraps method reads in a fresh Proxy; compare the stored function so reconnects discard the old scope.
        for (const key of ['candidates', 'dispatch', 'matchSpace', 'matchEnter'] as const) {
          if (Object.getOwnPropertyDescriptor(runtime, key)?.value !== replacements[key]) continue;
          if (descriptors[key]) Object.defineProperty(runtime, key, descriptors[key]); else Reflect.deleteProperty(runtime, key);
        }
      };
    }, 'harness: DSH slash commands');
  });
  // `@` menu: the session Harness's installed plugins after the files. A pick inserts a chip whose prompt text is the Harness's
  // own plugin mention; the server returns nothing for DSH sessions and Harnesses without plugins.
  ctx.inject(['inputTriggers', 'remote.harness'], scope => {
    const t = ctx.locale.bind('harness');
    scope.effect(() => scope.inputTriggers.registerSource({
      trigger: '@', name: 'harness-plugin', order: 10, showGroupTitle: false,
      async candidates(session, { query, quoted, signal }) {
        if (quoted) return [];
        const plugins = await value(scope.remote.harness.plugins({ sessionId: session.sessionId }));
        if (signal.aborted) return [];
        const needle = query.toLowerCase();
        return plugins.filter(plugin => !needle || plugin.name.toLowerCase().includes(needle) || plugin.displayName.toLowerCase().includes(needle))
          .map(plugin => ({ name: plugin.displayName, ...(plugin.description ? { description: plugin.description } : {}), icon: PluginIcon, section: t('plugins'), value: JSON.stringify(plugin) }));
      },
      onPick({ candidate }) {
        const plugin = JSON.parse(candidate.value!) as Plugin;
        return { insert: { source: 'harness-plugin', ref: plugin.mention, label: plugin.displayName, clipboardText: plugin.mention } };
      },
      codec: { clipboardText: ref => ref, serialize: ref => Promise.resolve(ref) },
    }), 'harness: plugin mentions');
  });
  const availableHarnessesOf = (harness?: Api) => async () => typeof harness?.availableHarnesses === 'function'
    ? value(harness.availableHarnesses({})) : [...ALL_HARNESSES];
  const harnessCatalogOf = (harness?: Api) => async () => typeof harness?.harnessCatalog === 'function'
    ? value(harness.harnessCatalog({})) : [...BUILTIN_HARNESS_META];
  // An older server has no dispatch read; the picks then offer only the last pick.
  const dispatchModelsOf = (harness?: Api) => {
    const read = harness?.dispatchModels?.bind(harness);
    return read ? (target: State['harness']) => value(read({ harness: target })) : undefined;
  };
  // The Settings nav row, after Agent presets; present only while the Host serves this plugin's configuration.
  ctx.inject(['slots', 'configForms', 'remote.harness'], scope => {
    const t = ctx.locale.bind('harness'), form = scope.configForms.get<Settings>(SETTINGS_ENTRY);
    if (processLocalForm(form)) return;
    const syncBoard = () => {
      const snap = form.getSnapshot();
      if (snap.status === 'ready') setSidebarAgentBoardEnabled(snap.value?.sidebarAgentBoard === true);
    };
    scope.effect(() => {
      syncBoard();
      const stop = form.subscribe(syncBoard);
      return () => { stop(); setSidebarAgentBoardEnabled(false); };
    }, 'harness: sidebar agent board preference');
    const loadAvailableHarnesses = availableHarnessesOf(scope.remote?.harness);
    const loadHarnessCatalog = harnessCatalogOf(scope.remote?.harness), loadDispatchModels = dispatchModelsOf(scope.remote?.harness);
    scope.effect(() => scope.configForms.whileServed([SETTINGS_ENTRY], () => scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section', id: 'harness', order: 25, label: () => t('settingsNav'), locale: 'harness',
      inject: () => ({ hooks: { harnessSettings: form }, form, loadAvailableHarnesses, loadHarnessCatalog, loadDispatchModels }),
    }, HarnessSettingsSection))), 'harness: settings page');
  });
  // A legacy remote browser (before the Host persisted browser preferences) gets a process-local Host form that never
  // loads; the same page then reads and writes this plugin's namespace through the Harness RPC, and the row follows
  // whether the Host serves it.
  ctx.inject(['slots', 'configForms', 'remote.harness'], scope => {
    if (!processLocalForm(scope.configForms.get<Settings>(SETTINGS_ENTRY))) return;
    const t = ctx.locale.bind('harness'), form = remoteSettingsForm(scope.remote.harness);
    const loadAvailableHarnesses = availableHarnessesOf(scope.remote.harness);
    const loadHarnessCatalog = harnessCatalogOf(scope.remote.harness), loadDispatchModels = dispatchModelsOf(scope.remote.harness);
    const reload = () => { void form.load().catch(() => {}); };
    scope.effect(() => {
      let off: (() => void) | undefined;
      const sync = () => {
        const snap = form.getSnapshot();
        const ready = snap.status === 'ready';
        if (ready) setSidebarAgentBoardEnabled(snap.value?.sidebarAgentBoard === true);
        if (ready && !off) off = scope.slots.inject('settings.section', () => scope.slots.register({
          name: 'settings.section', id: 'harness', order: 25, label: () => t('settingsNav'), locale: 'harness',
          inject: () => ({ hooks: { harnessSettings: form }, form, loadAvailableHarnesses, loadHarnessCatalog, loadDispatchModels }),
        }, HarnessSettingsSection));
        else if (!ready && off) { off(); off = undefined; }
      };
      const disposers = [form.subscribe(sync), scope.remote.$on('settings/document-updated', ns => { if (ns === SETTINGS_ENTRY) reload(); }),
        scope.on('connection/reset', reload)];
      reload();
      return () => { for (const dispose of disposers) dispose(); off?.(); setSidebarAgentBoardEnabled(false); };
    }, 'harness: remote settings page');
  });
  // The sidebar's Agent card. The host row menu's own operations (ui-workspace) and the Session Controller rename are
  // read at call time, so a build without them still shows the card and only that action fails.
  ctx.inject(['slots', 'remote.harness'], scope => {
    scope.effect(() => scope.slots.inject('conversation.session.header.actions', () => scope.slots.register({
      name: 'conversation.session.header.actions', id: 'harness-working-directory', locale: 'harness',
      inject: () => ({ loadDirectory: async (sessionId: string) => (await value(scope.remote.harness.harnesses({ sessionIds: [sessionId] })))[sessionId]?.cwd }),
    }, WorkingDirectoryAction)), 'harness: working directory action');
    const workspace = (): UiWorkspace => {
      const service = ctx.get('uiWorkspace') as UiWorkspace | undefined;
      if (service === undefined) throw new Error('uiWorkspace is not mounted');
      return service;
    };
    scope.effect(() => {
      let off: (() => void) | undefined;
      const sync = () => {
        const enabled = currentSidebarAgentBoard();
        if (enabled && !off) {
          off = scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'harness-agents', locale: 'harness',
            inject: (): AgentBoardInjected => ({
              loadTeam: sessionId => value(scope.remote.harness.boardMembers({ sessionId })),
              loadCompletions: sessionIds => retryTransient(() => scope.remote.harness.completions({ sessionIds })),
              openSession: sessionId => { (ctx.get('uiWorkspace') as UiWorkspace | undefined)?.openSession(sessionId); },
              pinSession: sessionId => workspace().pinSession(sessionId),
              unpinSession: sessionId => workspace().unpinSession(sessionId),
              archiveSession: (sessionId, options) => workspace().archiveSession(sessionId, options),
              forkSession: sessionId => workspace().forkSession(sessionId),
              renameSession: async (sessionId, title) => {
                const sessions = ctx.get('sessions') as RenamingSessions | undefined;
                if (sessions === undefined) throw new Error('sessions is not mounted');
                const result = await sessions.using(sessionId, { source: 'workspaceOperation' }, reference => reference.binding.session.rename(title));
                if (!result.ok) throw new Error(result.error.message);
              },
              harnesses: sessionIds => value(scope.remote.harness.harnesses({ sessionIds })),
            }),
          }, AgentBoard));
        } else if (!enabled && off) {
          off();
          off = undefined;
        }
      };
      sync();
      const stop = subscribeSidebarAgentBoard(sync);
      return () => { stop(); off?.(); };
    }, 'harness: agent board');
    // Delete one subagent or clear all from the host's catalog dropdown; its footer slot only exists on hosts that render it.
    const cleanup: SubagentCleanupInjected = {
      load: sessionId => value(scope.remote.harness.subagentCleanup({ sessionId })),
      remove: request => value(scope.remote.harness.removeSubagents(request)),
    };
    scope.effect(() => scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'harness-subagent-cleanup', locale: 'harness',
      inject: () => cleanup }, SubagentCleanup as never)), 'harness: subagent cleanup');
    const dispatchConfirm: DispatchConfirmInjected = {
      subscribe: listener => {
        if (!scope.remote.harness.watchDispatch) return () => {};
        const stream = scope.remote.$stream({
          name: 'harness dispatch confirm',
          open: signal => scope.remote.harness.watchDispatch!({}, signal),
          ended: () => new Error('派发确认订阅已结束'),
        });
        void (async () => { for await (const item of stream) { item.accept(); listener(item.value as PendingDispatch); } })().catch(() => {});
        return () => { void stream.dispose(); };
      },
      loadModels: harness => value(scope.remote.harness.dispatchModels!({ harness })),
      answer: payload => value(scope.remote.harness.answerDispatch!(payload)),
    };
    scope.effect(() => scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'harness-dispatch-confirm', locale: 'harness',
      inject: () => dispatchConfirm }, DispatchConfirmOverlay as never)), 'harness: dispatch confirm');
    const forkListeners = new Set<(request: ForkDialogRequest | null) => void>();
    let currentForkRequest: ForkDialogRequest | null = null;
    const publishForkRequest = (next: ForkDialogRequest | null) => {
      currentForkRequest = next;
      for (const listener of forkListeners) listener(next);
    };
    const forkDialog: ForkDialogInjected = {
      subscribe: listener => {
        forkListeners.add(listener);
        if (currentForkRequest) listener(currentForkRequest);
        return () => { forkListeners.delete(listener); };
      },
      close: () => publishForkRequest(null),
      loadState: sessionId => value(scope.remote.harness.state({ sessionId })),
      loadWorkspaces: sessionId => value(scope.remote.harness.workspaces({ sessionId, includeWorktrees: true })),
      fork: request => value(scope.remote.harness.fork!(request)),
      openSession: sessionId => { (ctx.get('uiWorkspace') as UiWorkspace | undefined)?.openSession(sessionId as SessionId); },
    };
    scope.effect(() => scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'harness-fork-dialog', locale: 'harness',
      inject: () => forkDialog }, ForkDialogOverlay as never)), 'harness: fork dialog');
    scope.effect(() => scope.slots.inject('conversation.chat.node', () => wrapTurnTailRenderers(scope.slots, publishForkRequest)), 'harness: turn-tail fork');
    const footer = 'conversation.session.header.actions.subagent.footer' as 'shell.overlay';
    scope.effect(() => scope.slots.inject(footer, () => scope.slots.register({ name: footer, id: 'harness-subagent-cleanup', locale: 'harness',
      inject: () => cleanup }, SubagentCleanupFooter as never)), 'harness: subagent cleanup footer');
  });
  // Optional: a DSH build without the right sidebar simply has no subagents tab.
  ctx.inject(['sidebarRightTabs', 'remote.harness'], scope => {
    const id = 'dsh-harness-provider/subagents', t = ctx.locale.bind('harness');
    const face = (sessionId: string) => ({ sessionId, load: () => value(scope.remote.harness.subagents({ sessionId })) });
    scope.effect(() => scope.sidebarRightTabs.register({ id, kind: 'harness-subagents', title: () => t('subagents'),
      guide: [{ id: 'open', order: 40, title: () => t('subagents'), description: () => t('subagentsDescription') }] }), 'harness: subagents tab type');
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({ name: 'sidebar.right.pane.tab', key: id, locale: 'harness',
      inject: face }, SubagentsTab)), 'harness: subagents tab');
    // The chip carries the same list, so "is one still running?" answers without opening the panel.
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({ name: 'sidebar.right.pane.tab.title', key: id, locale: 'harness',
      inject: face }, SubagentsTitle)), 'harness: subagents chip');
  });
  // Unsent composer images are not persisted: the host keeps them only while the session scope lives. Hold the
  // sessions whose draft still has attachments so switching to another session does not discard them. Purely
  // state-driven (never "which session is current"): attachments appear and leave without a list notification,
  // so a low-frequency read backs the subscriptions. An archived session is never held; its draft ends with it,
  // and without the workspace service the plugin cannot tell, so it keeps the host's behaviour instead.
  const archiveList = () => typeof ctx.get === 'function' ? ctx.get('workspaces') as WorkspaceArchiveList | undefined : undefined;
  ctx.inject(['sessions', 'conversation'], scope => {
    // Test doubles hand in partial scopes; a scope without these three faces keeps the host's behaviour.
    if (typeof scope.sessions?.retain !== 'function' || typeof scope.sessions?.binding !== 'function'
      || typeof scope.conversation?.input?.for !== 'function') return;
    const held = new Map<SessionId, SessionReference>();
    const archivedSessions = (): ReadonlySet<SessionId> => new Set<SessionId>(archiveList()?.list.getSnapshot().archivedSessionIds ?? []);
    let disposed = false, syncing = false;
    const sync = () => {
      // Retaining and releasing both republish the session list, which re-enters here: one pass at a time.
      if (disposed || syncing) return;
      syncing = true;
      try {
        const archived = archivedSessions();
        for (const { id } of Object.values(scope.sessions.list.getSnapshot().byId)) {
          const binding = scope.sessions.binding(id);
          const attachments = binding === undefined ? [] : scope.conversation.input.for(binding.ctx).state.getSnapshot().attachmentIds;
          const reference = held.get(id);
          if (attachments.length === 0 || archived.has(id)) {
            if (reference) { held.delete(id); reference.release(); }
          } else if (reference === undefined) {
            const acquired = scope.sessions.retain(id, { source: 'harnessDraftAttachments' });
            if (disposed) acquired.release(); else held.set(id, acquired);
          }
        }
      } finally { syncing = false; }
    };
    scope.effect(() => scope.sessions.list.subscribe(sync), 'harness: draft attachment sessions (list)');
    const archiveSource = archiveList()?.list;
    // Without the workspace service there is no archive notification; the read below then answers "none archived".
    if (archiveSource !== undefined) scope.effect(() => archiveSource.subscribe(sync), 'harness: draft attachment sessions (archive)');
    scope.effect(() => { const timer = setInterval(sync, 1000); return () => clearInterval(timer); }, 'harness: draft attachment sessions (poll)');
    scope.effect(() => () => { disposed = true; for (const reference of held.values()) reference.release(); held.clear(); }, 'harness: draft attachment references');
    sync();
  });
  // Persisted history written before server-side rewriting may still hold `file://` links; open them in the right sidebar.
  ctx.inject(['sessions', 'sidebarRight'], scope => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function'
      || typeof scope.sidebarRight?.openResource !== 'function' || typeof scope.sessions?.list?.getSnapshot !== 'function') return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as { closest?: (selector: string) => unknown } | null;
      if (!target || typeof target.closest !== 'function') return;
      const anchor = target.closest('a[href]') as { tagName?: string; getAttribute?: (name: string) => string | null; closest?: (selector: string) => unknown } | null;
      if (!anchor || anchor.tagName?.toUpperCase() !== 'A' || typeof anchor.getAttribute !== 'function'
        || typeof anchor.closest !== 'function' || !anchor.closest('[data-chat-flow]')) return;
      const raw = anchor.getAttribute('href');
      if (!raw || !/^file:/i.test(raw)) return;
      const file = parseLocalFileUrl(raw);
      if (!file) return;
      const { byId } = scope.sessions.list.getSnapshot();
      const current = Object.values(byId).find(session => (session.retainedBy.mainView ?? 0) > 0);
      if (!current) return;
      event.preventDefault();
      const url = sessionFileResource(current.id, current.cwd, file.path);
      const sidebar = scope.sidebarRight as { openResource(address: string, options?: { params?: { line?: number } }): void };
      if (file.line === undefined) sidebar.openResource(url);
      else sidebar.openResource(url, { params: { line: file.line } });
    };
    scope.effect(() => {
      document.addEventListener('click', onClick);
      return () => { document.removeEventListener('click', onClick); };
    }, 'harness: persisted file:// link preview');
  });
}
