# 旧 Antigravity 直连退役与 Google 独立修复

本批先关停旧 `google-antigravity` 直连，再合入 Vertex 和 Gemini 的运行修复。Gemini CLI 登录和 `.gemini` 项目配置继续可用；本地 App 可以使用新 SDK，SSH 远程仍按原来的发布固定运行。

例如，旧会话恢复出 `google-antigravity/gemini-4-argon` 时，新 SDK 不会拿旧令牌发请求。用户可改选 `google-gemini-cli` 下自己账号可用的模型，或用 `GEMINI_API_KEY` 走 `google`，或使用 Vertex 项目的 `google-vertex`。同一项目的 `GEMINI.md` 和 MCP 服务器配置照常发现。

## 1. 旧直连退役

| 入口 | 新 SDK 的行为 |
| --- | --- |
| 登录、模型目录和发现 | 旧供应商不再可登录。内置目录撤下 22 条旧模型；旧目录缓存、自定义供应商注册和角色配置不能恢复该入口。 |
| 请求和凭据 | 聊天、网页搜索、图片、代理网关请求在取凭据或发网络请求前拒绝旧供应商。停止自动刷新、轮换和额度查询。历史凭据保留，仍可主动清理；不会转给 Gemini CLI。 |
| Gemini CLI | 保留独立 OAuth 身份。模型发现走 Cloud Code Assist 自己的额度列表并沿用内置目录兜底；图片请求走所选 Gemini CLI 模型，不再探测旧 Antigravity 端点。 |
| `.gemini` | 保留项目指令 `GEMINI.md` 与 MCP 配置发现。这是项目文件读取路径，与模型认证无关。 |

退役参考上游 [`8895c0fa32`](https://github.com/can1357/oh-my-pi/commit/8895c0fa32) 和 [`9a37046d3a`](https://github.com/can1357/oh-my-pi/commit/9a37046d3a) 的请求前拦截，并选择性采用 [`8203466db6`](https://github.com/can1357/oh-my-pi/commit/8203466db6) 的直连移除思路。后者同时删除 Gemini CLI 传输，没有整条照搬。

## 2. Vertex 和 Gemini

| 修复 | 用户可观察的变化 | 上游 |
| --- | --- | --- |
| Vertex API key 项目路由 | 有项目时走项目和区域路径；没项目时保留 Express `v1`。显式传入区域后，遇到 404 不自动切到 `global`。 | [`eb719fabfb`](https://github.com/can1357/oh-my-pi/commit/eb719fabfb) |
| Gemini 4 长输出 | Argon、Carbon、Hydrogen 在官方 Gemini API 与项目级 Vertex 支持最多 262,144 输出 token。服务端发回续写凭据时接到同一轮回复；计费加总各段，当前上下文大小采用最后一段。临时失败从该续写凭据重试，不重播已收到的文本。Vertex Express 仍按 65,536 的单段上限发送。 | [`1aa73b27a5`](https://github.com/can1357/oh-my-pi/commit/1aa73b27a5)、[`913ec7ac9f`](https://github.com/can1357/oh-my-pi/commit/913ec7ac9f)（官方 Vertex 部分）、[`cc2a94db1c`](https://github.com/can1357/oh-my-pi/commit/cc2a94db1c)、[`29770be7f6`](https://github.com/can1357/oh-my-pi/commit/29770be7f6)、[`f9f7f2646f`](https://github.com/can1357/oh-my-pi/commit/f9f7f2646f) |
| Gemini 4 工具回放 | 兼容协议中，紧跟工具结果的排队用户文本随工具结果发送，避免再次调用已有结果的工具。磁盘上的会话历史不变；原生 Google 协议不做这种折叠。 | [`ec588c2710`](https://github.com/can1357/oh-my-pi/commit/ec588c2710)、[`8afe30a38c`](https://github.com/can1357/oh-my-pi/commit/8afe30a38c) |
| 工具调用提醒 | Gemini 只收到一次打断提醒；实际调用工具或收到新用户提示后，才允许下次提醒。 | [`94421d388e`](https://github.com/can1357/oh-my-pi/commit/94421d388e) |
| Gemini 网页搜索证书 | 搜索请求和引用重定向共用 Desktop 的 Node 网络适配，支持额外受信 CA；调用方传入的 `fetch` 继续管理自己的 TLS。 | [`a15c0b4f68`](https://github.com/can1357/oh-my-pi/commit/a15c0b4f68) |

## 3. 未合入与生效范围

- **官方 `agy`**：本批未加入 `antigravity-cli`。后续 Desktop 另以[独立 ACP 会话](../features/conversations.md#antigravity-conversations)接入官方 CLI，不使用上游模型供应商的 OAuth 凭据导出和刷新流程。
- **保留两条独立能力**：未合入删除 Gemini CLI OAuth 的 [`39c050d4ad`](https://github.com/can1357/oh-my-pi/commit/39c050d4ad)，也未合入删除 `.gemini` 配置发现的 [`837854410a`](https://github.com/can1357/oh-my-pi/commit/837854410a)。`/login google` 交互式 API key 安装和 Gemini Interactions 是独立新入口，本批未加入；现有 `GEMINI_API_KEY` 不变。
- **不重复移植额度修复**：`quotaResetDelay` 结构化额度重置已在 [上一批](2026-11-30-model-quota-cache-discovery.md) 合入 SDK 源码。本次未改 `sdk/node-release.json`。SSH 固定的 `sdk-v18.14.0-desktop-core.3` 含 Cursor Carbon 定价，不含上游 `18.22.2` 目录同步、该 Google 额度修复或本批变更。

## 4. 验证

SDK 定向回归 1,108 项通过、236 项跳过、0 项失败，覆盖旧凭据、旧目录缓存、Gemini CLI、`.gemini` 配置发现、工具回放、流续传、区域及搜索路径。四个 SDK 包类型检查通过。macOS arm64 Desktop Node SDK 产物以本地模拟响应验证了旧供应商零请求拒绝、Gemini 两段流合为一轮，以及 Vertex 项目和 Express 两条实际请求 URL。没有调用真实 Google 账号。

**macOS App 验收**：工作区的同版本原生插件曾抢先于 App 自带插件加载，导致首次签名包无法列出模型。SDK `cb5bf95be9` 将 Desktop 包锁定到随附的原生插件；重打的 macOS arm64 `0.7.5` 通过签名验证、真实界面启动和模型列表、CLI、终端、插件安装/启用验收。用 App 内置 Node 又验证了旧直连零请求拒绝、Gemini 两段流与 Vertex 两条路由。DMG 和 ZIP 完整性均通过；本地签名，未做 Apple 公证。
