# 模型历史回放、网关与压缩修复移植

第二批把 10 条上游修复选择性移植到 Desktop SDK `97d436f352`，叠加在[首批 20 条模型请求、缓存与供应商修复](2026-11-30-model-request-cache-providers.md)之上。两批都不升级 SDK 包版本，也不改 SSH 远程发布固定值。

例如，在另一台机器恢复 Codex 长会话时，如果旧截图文件未同步，下一次压缩会用一行文字代替缺失图片，并删除历史条目里仅服务端输出允许的 `created_by`，避免后续每轮持续报 400。仍可访问的图片和保留的推理状态继续发送，原会话日志不被改写。

## 1. 已移植的 10 条

| 修复组 | 上游提交 | Desktop 行为 |
| --- | --- | --- |
| Responses 输出元数据（1） | [`ae6ed41573`](https://github.com/can1357/oh-my-pi/commit/ae6ed41573) | 普通 Responses、Codex 聊天和 V1/V2 压缩回放丢弃 `created_by`，包括 shell 输出条目中值为 `null` 的字段。工具参数里的同名 JSON 字段保留。 |
| 缺失历史图片（3） | [`8222377c47`](https://github.com/can1357/oh-my-pi/commit/8222377c47) · [`fb80ddbb5c`](https://github.com/can1357/oh-my-pi/commit/fb80ddbb5c) · [`d6a454a483`](https://github.com/can1357/oh-my-pi/commit/d6a454a483) | 裸图片引用或包在 data URL 内的本地 `blob:sha256:` 引用无法还原时，改发文本占位。覆盖 OpenAI 和 Cursor 的消息编码，以及 Responses V1/V2 压缩和 V2 保留历史。仍可通过 URL 或供应商文件 ID 获取的图片保持可用。 |
| 原生网关请求与路由（2） | [`6c8b5429ad`](https://github.com/can1357/oh-my-pi/commit/6c8b5429ad) · [`5b2a20ee22`](https://github.com/can1357/oh-my-pi/commit/5b2a20ee22) | `pi-native` 网关只收到工具协议字段和受支持的请求选项，工具运行实例和宿主状态留在本地。扩展用 `registerProvider({ models, transport })` 登记的固定模型会继承网关路由，也能在模型目录刷新后继续走同一路由。 |
| 压缩动态认证（2） | [`a8095a897a`](https://github.com/can1357/oh-my-pi/commit/a8095a897a) · [`fd67882a45`](https://github.com/can1357/oh-my-pi/commit/fd67882a45) | Responses V1/V2 和 Chat Completions 压缩按请求解析模型头。通用压缩的正文可由会话扩展的 `before_provider_request` 修改；非 Chat Completions 的独立摘要服务不接收模型认证头。Codex 原生传输仍负责自己的 OAuth bearer。 |
| 长会话上下文（2） | [`5c0c59ec16`](https://github.com/can1357/oh-my-pi/commit/5c0c59ec16) · [`586294f160`](https://github.com/can1357/oh-my-pi/commit/586294f160) | Cursor 的上下文统计、输出预算和压缩不再重复计入供应商本轮已计入上下文用量的工具结果，普通工具结果仍计入。下一次本地或 Anthropic 压缩会覆盖上次保留的所有消息，即使保留段开始于较旧的 `/clear` 之前。 |

## 2. 适配边界

- **传输**：保留 Desktop 的 Node HTTP／WebSocket、显式代理、网关路径前缀及认证优先级；未引入上游的非便携运行时 API。
- **历史**：只在发送或生成下一次压缩的保留历史时清理。仍可恢复的旧图片附件、加密推理状态、工具调用与结果配对不因本批移植而丢弃。较新的 `/clear` 仍会丢弃旧摘要。
- **范围**：未启用 Anthropic Message Threads；未合入可选的模型发现、配额或服务等级改动。没有变更模型目录、SDK 包版本或远程发布清单。

## 3. 验证与生效

| 检查 | 结果 |
| --- | --- |
| SDK 目标回归 | 16 个测试文件，506 项通过。覆盖历史回放、附件、网关请求和注册路由、动态认证头、Cursor 上下文统计及 `/clear`。 |
| 类型与 Desktop 集成 | SDK 的 AI、Agent、Coding Agent 三个包类型检查通过；Desktop 本地网关桥接 3 项通过。 |
| 打包 Node SDK | macOS arm64 构建 `desktop/core` 开发包；用纯 Node 和本地 HTTP/SSE 端点验证 Responses V2 回放及动态认证、原生网关字段投影及流式回包。未请求真实供应商。 |

Desktop 在本地固定到 `97d436f352`。共享变更时，先把 SDK 提交推到其独立仓库，再推 Desktop 固定提交。SSH 远程仍使用 `sdk-v18.14.0-desktop-core.3`；远程生效需发布并验证新的 SDK 资产、更新固定值、重建 remote backend 并重启相应会话。
