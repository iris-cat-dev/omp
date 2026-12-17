# 已合入的上游变更记录

本文件按时间倒序记录从 [`can1357/oh-my-pi`](https://github.com/can1357/oh-my-pi) 选择性合入到 `iris-cat-dev/omp-sdk` 与 `omp-desktop` 的变更。迁移前须遵守 [必须保留的 fork 合同](README.md#必须保留的-fork-合同)。

## 2026-12-17 — Codex 持续思考档位

- **上游提交**：[`b4245732f1`](https://github.com/can1357/oh-my-pi/commit/b4245732f107cfab124e540ab7d5ec4a6a426988)；选择性吸收 [`a777637d16`](https://github.com/can1357/oh-my-pi/commit/a777637d16)、[`9f9e9ab1d5`](https://github.com/can1357/oh-my-pi/commit/9f9e9ab1d5) 和 [`e171794bbe`](https://github.com/can1357/oh-my-pi/commit/e171794bbefafb11fc0fcdf2babd866959fadf1d) 的副请求前缀与分支修复。
- **SDK 提交**：`a8f1cc5855`。
- **SDK 与 Desktop 范围**：Codex Astra 系列的显式 `persistent` 档位、`disabled` 传输映射、可续期的任务截止时间和 RPC 模型能力查询。Desktop 按模型能力显示「持续」，移除 Goal 面板与工作流；旧会话按 Standard 打开，不自动启用持续思考。
- **保留边界**：保留原生 Goal 日志与独立 CLI 的 Goal 能力，保留 Node SDK 传输和已有的 Codex V2 回放；不把 Persistent 作为自动档位，不整包覆盖上游。

## 2026-12-15 — Google AI Ultra 订阅登录、Interactions 传输与搜索/图片预算

- **上游提交**：
  - 主提交：[`28d999a1b096`](https://github.com/can1357/oh-my-pi/commit/28d999a1b096beb5f5790340038ef2549b40b13c)（`feat(ai): added Google AI Ultra plan sign-in with DPoP-bound OAuth credentials`），及所需前置基础设施（`81472a22dc`、`80b772a5b1`、`b9dc25eeca`、`3c7c414788`、`2a834009b6`、`47f579a73a`、`716431d06e`、`833cf7d9ee`、`611ab7a8a2`、`feb4dc3ca1` 的相关切片）。
  - 搜索接入：[`ac4d15ae2c2f`](https://github.com/can1357/oh-my-pi/commit/ac4d15ae2c2f045da81a76618ae9f8af41be98de) 的 `google-ai-ultra` 切片（`google_search` grounding 经 `interactions:createPerUserQuota`，复用 `isRetryableInteractionResponse` / `interactionRefusal` 与 UTF-8 字节偏移引用解析）。
  - 图片预算与分词：[`63830ac5773c`](https://github.com/can1357/oh-my-pi/commit/63830ac5773c6210852d6e80243eb870879734c6)（PR [#22388](https://github.com/can1357/oh-my-pi/pull/22388)），为官方 `google-interactions` 端点设置 200 张图片计数上限、120 MB 内联图片字节上限与实测 1,089 token/图 计费率。
- **SDK 提交**：`87b2e3c80a`；Desktop 同批固定子模块引用。
- **SDK 与 Desktop 范围**：
  - `omp-sdk` 新增 `google-interactions` API、`dpop.ts`、`google-ai-ultra` DPoP OAuth（含 re-consent 持久化、7 天 grant、`window-ms 300000` 提前刷新与 `sign-out` 吊销）、`google-ai-ultra` 用量查询与排程策略、4 个捆绑模型（Gemini 4 Hydrogen / Neon / Carbon、Gemini 3.5 Flash-Lite，沿用 `google` 挂牌价）、`web_search` 接地搜索以及 `packages/ai/LICENSE` 中的 Fork 声明。
  - Desktop 同步更新 `OMP_BROWSER_LOGIN_PROVIDERS`、`BRANDS.google` 分组、内置目录投影 `omp-provider-model-index.json` 与功能文档。
- **Fork 适配与保留边界**：
  - `google-ai-ultra-consent.ts` 改用 `node:fs/promises` 替代 `Bun.file`/`Bun.write`，保持 Node.js 24+ 可移植性；`signOut` 钩子经 `withProxyProvider` 接入每供应商代理策略；`gemini.ts` 搜索继续保留 `portableFetch` 与既有 `google-gemini-cli` 路径。
  - 未合入 `ac4d15ae2c2f` 中未移植的 `antigravity-cli` 生图通道与无关的 Nano Banana 3 默认生图模型切换；未更改 `auth/google.kdl` 的纯 API key 合同；未更改远程 SDK 发布固定；Desktop 独立 Usage 面板仍沿用自有 fetcher 列表。
  - 不保留上游专用 OAuth 客户端。AI Ultra 登录与刷新需要在 OMP 宿主配置获批的 fork 自有客户端：`OMP_GOOGLE_AI_ULTRA_CLIENT_ID` 和 `OMP_GOOGLE_AI_ULTRA_CLIENT_SECRET`。真实 Google 授权未验证；Desktop Node SDK 已离线验证缺少配置时不打开授权页，以及使用测试客户端时生成 PKCE 授权链接并正确处理本地取消回调。

## 2026-12-12 — Astra 6.3、Codex 回放与 Gemini/Vertex 恢复

- **SDK 提交**：[`b83542b`](https://github.com/iris-cat-dev/omp-sdk/commit/b83542b)；Desktop 同批更新 submodule 固定引用和内置模型目录投影。
- **目录**：移植 [Astra 6.3](https://github.com/can1357/oh-my-pi/commit/94bc2f29) 和 [Vertex MaaS](https://github.com/can1357/oh-my-pi/commit/ebe28559)。Codex 仍按账号发现，保留默认 272K 窗口，扩展输入上限为 922K；Fast 2×，不新增 Ultrafast。OpenAI API 内置 Astra 6.3 的独立费率，超过 272K 输入按长上下文费率计价。Vertex 仅以去掉 `-maas` 后的 ID 查元数据和评分，不改请求 ID。
- **Codex / Responses**：移植 [原生历史状态](https://github.com/can1357/oh-my-pi/commit/78bcabad)（含 `e2eea531`）、[压缩落盘](https://github.com/can1357/oh-my-pi/commit/4e1b8997)（含 `3d58936b`）、[V2 请求与档位历史](https://github.com/can1357/oh-my-pi/commit/6bf48bdc)（含 `961e26b4`、`fb931fff`、`5d60037a`、`d74d0402`、`c36aff7a`、`bba05a3b`）、[OAuth 1457](https://github.com/can1357/oh-my-pi/commit/f18aaee5)（含 SSH 单端口约束 `15c2472d`）及 [TTL 分桶统计](https://github.com/can1357/oh-my-pi/commit/ce66d113)（含 `c41cbf78`、`c421ddc0`、`89c1a20e`）。
- **Gemini / Vertex**：移植 [瞬时错误分类](https://github.com/can1357/oh-my-pi/commit/eeab1c40) 和 [原始上下文重放](https://github.com/can1357/oh-my-pi/commit/0f8596be)（含 `7defcbd2`）。已开始输出的流不从头重放；续传仍走原有限额。未移植 Google Interactions 的单模型日限额或流静默超时。
- **反重力**：未移植上游 `AgyHost` 的 [并行 MCP](https://github.com/can1357/oh-my-pi/commit/dde2f597) 和 [超长结果](https://github.com/can1357/oh-my-pi/commit/3b1160f5) 补丁。Desktop 的 Team MCP 桥在 Windows 实际命名管道上同时处理了兄弟调用，并完整返回 14,759 字节；未验证官方 `agy` 进程内的结果转存。
- **保留边界**：不启用 Persistent Thinking、Ultrafast 自动降档或新增账号的第二套刷新策略；不改远程 SDK 发布固定。既有目录缓存按兼容规则指纹校验，升级后的旧指纹缓存不会作为新规则快照使用，订阅目录需先联网刷新。

## 2026-11-30 — 旧 Antigravity 直连退役与 Google 独立修复

- **SDK 提交**：先退役旧直连（`999563d84d`），再合入 Vertex 与 Gemini 独立修复（`86fda6a15e`）。
- **覆盖范围**：封锁旧身份的登录、目录、凭据和请求；修复 Vertex API key 项目路径、Gemini 4 长输出与工具回放、工具调用重复打断和网页搜索 CA。见[本批移植记录](2026-11-30-antigravity-retirement-google-gemini.md)。
- **保留边界**：保留已有凭据、独立 Gemini CLI OAuth 和 `.gemini` 配置发现；官方 `agy` 另评估，SSH 仍固定 `sdk-v18.14.0-desktop-core.3`。

## 2026-11-30 — 模型额度、缓存与目录兼容

- **SDK 提交**：`e86de6ad73`（`fix(sdk): port upstream model and provider reliability fixes`）。本记录与 Desktop 固定引用一同提交。
- **覆盖范围**：35 条上游提交，涵盖跨账号额度恢复、Auto-learn 缓存前缀、上下文压缩与保温、供应商工具回放、模型发现和 Codex 响应通知。逐条清单、排除理由和验证见[本批移植记录](2026-11-30-model-quota-cache-discovery.md)。
- **保留边界**：不重复移植 GPT-6.2 第 3 次请求的推理前缀；保留 Node 代理与 TLS 传输、内置模型目录及 SSH 远程 `core.3` 发布固定。

## 2026-11-30 — 模型历史回放、网关与压缩

- **SDK 提交**：`97d436f352`（`fix(sdk): port upstream replay, gateway, and compaction fixes`）。本记录与 Desktop 固定引用一同提交。
- **覆盖范围**：10 条上游修复，覆盖 Responses 回放与缺图、原生网关请求和固定模型路由、压缩动态认证头、Cursor 上下文用量及 `/clear` 边界。逐条提交、验证及生效步骤见[第二批移植记录](2026-11-30-model-replay-gateway-compaction.md)。
- **保留边界**：不改变 Desktop 的 Node 传输、代理和会话日志合同；远程 `core.3` 发布固定不变。

## 2026-11-30 — 模型请求、缓存与供应商可靠性

- **SDK 提交**：`ad116beff4`（`fix(sdk): port model request, cache, and provider reliability fixes`）。
- **覆盖范围**：20 条上游修复，涉及 Codex 请求前缀和会话路由、OpenAI 显式缓存、Anthropic 流式恢复、目录缓存、切模／重试和 OAuth。逐条提交、验证及生效步骤见 [本批移植记录](2026-11-30-model-request-cache-providers.md)。
- **保留边界**：不重复移植 `instructions` 缓存，不启用 Anthropic Message Threads；因此两条仅修补该协议续接的提交未合入。远程 `core.3` 发布固定不变。

## 2026-11-22 — Codex / GPT-6.2 `instructions` Prompt Caching 与客户端版本动态解析

- **上游提交**：
  - [`dd75fddf6a`](https://github.com/can1357/oh-my-pi/commit/dd75fddf6a34f9bebf005db72ea9e00579af66ed)（Codex base instructions 迁至前置 `developer` 项 `model.base_instructions`）
  - [`f54745ac23`](https://github.com/can1357/oh-my-pi/commit/f54745ac235b89ce2775616a7f44275bbdf7b300)（运行时从 npm `@openai/codex/latest` 解析 Codex 客户端版本）
  - [`88fc862ac4`](https://github.com/can1357/oh-my-pi/commit/88fc862ac496ee9158e48ed0dbd4e99c782ff634)（Codex 客户端版本缓存迁至 XDG cache）
  - [`acdfffa248d`](https://github.com/can1357/oh-my-pi/commit/acdfffa248d1cdb5e0a05173e44e441103a37daf) 的 `uncached-instructions` 切片（GPT-6.2+ 在所有 Responses 宿主含代理上将系统提示词作为前置 `developer` 项发送）
- **SDK 提交**：`7fd52c879f`（`fix(ai,catalog,agent,utils): port GPT-6.2/Codex instructions caching and dynamic client version`；目录投影 `omp-provider-model-index.json` 零差异）
- **Fork 适配与改进**：
  - 在 `@oh-my-pi/pi-utils` 中补齐可移植 `runtime.randomUUIDv5`（Node.js `node:crypto` SHA-1 + Bun 代理），`codex-version.ts` 使用 `runtime.write` 与递归建目录，避免在 `packages/*/src/` 引入原始 `Bun.*` API。
  - 将 `buildCompactionV2Request` 中的 `moveCodexInstructionsToInput` 限定于 Codex（`isCodexResponses`），防止向非 Codex OpenAI Responses / Azure / Bedrock Mantle 压缩请求泄漏 `internal_chat_message_metadata_passthrough`。
  - `classes/openai.kdl` 采用 `revision ">=6.2 <10"` 兼顾未来 GPT-6.3+ 并排除 `gpt-52-codex` 等无分隔符 ID。
- **未合入 / 保留边界**：保留 `CODEX_CLIENT_VERSION = "0.169.1"`、SDK 包版本 `18.14.0`、Node 传输/代理实现、Claude/Gemini 指纹，不合入 `acdfffa248d` 的 MCP daemon 重写及延后项（`0da37d35a1`、`6c57f9091e`、`ad383b54c7`）。详见 [Codex / GPT-6.2 Prompt Caching 移植与验证分析](2026-11-22-codex-gpt-6-2-instructions-caching.md)。

## 2026-11-18 — 上游 18.22.2 模型目录与兼容规则同步

- **上游参考**：[`b96a1ed7a4`](https://github.com/can1357/oh-my-pi/commit/b96a1ed7a4)（`18.22.2`）
- **SDK 提交**：`1972a51905`（`feat(catalog): sync upstream 18.22.2 model catalog`）
- **Desktop 固定提交**：`499af2e9`（`build(sdk): pin synced model catalog`）
- **同步范围**：
  - 同步兼容的模型目录数据与 provider 规则，包含 Gemini 4 Hydrogen / Carbon、Claude Fable / Mythos 5.2、GPT-6.2 Astra / Sol、Kimi K3.1 Pro 与 Muse Ember。
  - 修正 Cursor 发现、上下文窗口、费率及按账号隔离的缓存失效；在支持 Long Decode 前保留 Google 单次响应输出上限。
- **未合入 / 保留边界**：保留 Desktop 本地 runner、SDK 包版本（`18.14.0`）与已退役 provider 排除策略；本次同步不包含新的 ACP 与 decision transport。详细包级记录见 [`omp-sdk/packages/catalog/CHANGELOG.md`](../../omp-sdk/packages/catalog/CHANGELOG.md)。

## 2026-11-17 — Shell 引擎替换与执行 Trace

- **上游提交**：
  - [`488cafa0e0d0`](https://github.com/can1357/oh-my-pi/commit/488cafa0e0d0)（Shell 执行 trace）
  - [`44711a78c1be`](https://github.com/can1357/oh-my-pi/commit/44711a78c1be)（自研 Bash 5.3 引擎替换 Brush）
  - 截至 [`1bdbf6d242d9`](https://github.com/can1357/oh-my-pi/commit/1bdbf6d242d9) 的 trace 与编码修复
- **SDK 提交**：`f75eada1bd`（`feat(shell): add native execution traces`）
- **Desktop 集成提交**：`e7397865`（`feat(tools): show shell execution and compiler progress`）
- **包含于发布**：`sdk-v18.14.0-desktop-core.3`
- **未合入 / 保留边界**：替换 Brush，同时保留 Node SDK、`desktop/core` 功能裁剪、PTY/外部 shell 路由、artifact 捕获以及 fork 的 owned Stop 与 Git 守卫合同；不引入上游 CLI 更新器、TUI 行移动或 TTY writer 优化。前置分析见 [2026-11-08 上游迁移分析](2026-11-08-oh-my-pi-18.18.md#shell-迁移的优势与代价)。

## 2026-11-17 — Cursor 目录、协议与运行时修复

- **SDK 提交**：`cfaae98752`（`fix(cursor): port upstream catalog and runtime fixes`）
- **Desktop 集成提交**：`182ae0e6`（`fix(sdk): integrate upstream Cursor fixes`）
- **包含于发布**：`sdk-v18.14.0-desktop-core.3`
- **合入的上游提交**：
  - 模型发现与缓存 v6：[`b4e0bf241166`](https://github.com/can1357/oh-my-pi/commit/b4e0bf241166)（[#18248](https://github.com/can1357/oh-my-pi/pull/18248)）；隐藏 / Cmd-K 专用模型过滤：[`51adeafb7f24`](https://github.com/can1357/oh-my-pi/commit/51adeafb7f24)。
  - Hook 注入上下文与服务端历史回放：[`d47018947a77`](https://github.com/can1357/oh-my-pi/commit/d47018947a77)（[#19156](https://github.com/can1357/oh-my-pi/pull/19156)）。
  - TLS reset 与 RunSSE 回退：[`8215aa30af09`](https://github.com/can1357/oh-my-pi/commit/8215aa30af09)、[`b202a2f096c5`](https://github.com/can1357/oh-my-pi/commit/b202a2f096c5)、[`a295dae85344`](https://github.com/can1357/oh-my-pi/commit/a295dae85344)（[#17985](https://github.com/can1357/oh-my-pi/pull/17985)）；ClientHello fixture 修正：[`526f30567435`](https://github.com/can1357/oh-my-pi/commit/526f30567435)。
  - Native/MCP 工具排序：[`0a1390308492`](https://github.com/can1357/oh-my-pi/commit/0a1390308492)（[#18434](https://github.com/can1357/oh-my-pi/pull/18434)）、[`8b8611eb8e20`](https://github.com/can1357/oh-my-pi/commit/8b8611eb8e20)、[`b1fba1dc937b`](https://github.com/can1357/oh-my-pi/commit/b1fba1dc937b)（[#18502](https://github.com/can1357/oh-my-pi/pull/18502)）；共享并发判定：[`ad77cd087769`](https://github.com/can1357/oh-my-pi/commit/ad77cd087769)。
  - Gemini 4 Carbon 分期定价：[`0de8205510f1`](https://github.com/can1357/oh-my-pi/commit/0de8205510f1)（[#18734](https://github.com/can1357/oh-my-pi/pull/18734)）。
- **保留边界**：保留 fork 的 Node 传输、CONNECT 代理策略、`runtime.hash` 与按账号隔离的缓存。

## 发布与生效约定

- Desktop 的 GitHub Actions 从当前固定的 `omp-sdk` submodule 提交构建 SSH 运行包，与 Desktop 安装包发到同一个 Release。上文记录的独立 SDK 标签保留为当时的发布记录。
- 新版对已有 SSH 主机生效需要执行 **通过 SSH 更新**。随后重建已加载的 SDK 会话；发布不会重启现有会话宿主。
- 更新模型目录后，需要在仓库根目录运行 `node packages/app/scripts/project-omp-provider-catalog.mjs`，将重新生成的 `omp-provider-model-index.json` 一并提交。
- submodule 同步命令与提交顺序见 [打包指南 — 同步源码与 submodule](../packaging.md#2-synchronize-source-without-discarding-local-changes) 与 [开发与验证指南](../development.md#start-development)。
