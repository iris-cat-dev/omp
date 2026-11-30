# 模型额度、缓存与目录兼容修复

本批在 SDK `97d436f352` 基础上，一次性移植 **35 条上游提交**中仍影响 Desktop 的修复。上游对照点为 [`fbac17db52`](https://github.com/can1357/oh-my-pi/commit/fbac17db52)。例如，同一个 Codex Team 里有两位成员时，自动恢复要同时核对工作区与成员身份；身份不明确就不消耗任何成员的重置额度。

## 1. 纳入范围

| 修复 | 上游提交 | 用户可见行为 |
| --- | --- | --- |
| Codex 额度与身份 | [`4852dd06c9`](https://github.com/can1357/oh-my-pi/commit/4852dd06c9) · [`80e9b90f1f`](https://github.com/can1357/oh-my-pi/commit/80e9b90f1f) · [`98c0a96770`](https://github.com/can1357/oh-my-pi/commit/98c0a96770) | Team 的额度重置按成员归属；只有周额度的账号仍按长窗口排序；只提供 `metered_feature` 的附加额度不混入整个账号的额度。 |
| Claude 共享周额度 | [`1d7ca3539e`](https://github.com/can1357/oh-my-pi/commit/1d7ca3539e) · [`e42193f147`](https://github.com/can1357/oh-my-pi/commit/e42193f147) | Fable 与 Mythos 识别同一模型组的周额度；只有一条额度记录时也能恢复有余额的登录，不改变 Opus 和 Sonnet 的额度范围。 |
| 上下文超限识别 | [`37730522cc`](https://github.com/can1357/oh-my-pi/commit/37730522cc) · [`a88a76b9b7`](https://github.com/can1357/oh-my-pi/commit/a88a76b9b7) · [`a37f01da62`](https://github.com/can1357/oh-my-pi/commit/a37f01da62) | 能从供应商的结构化错误码识别上下文太长；HTTP 429 或 402 上的冲突错误码不触发上下文压缩。 |
| 结构化额度重置 | [`3efa3bab9e`](https://github.com/can1357/oh-my-pi/commit/3efa3bab9e) | Google 若同时返回 `quotaResetDelay: "30m"` 与四舍五入的显示文案，以结构化时间为准。额度窗口按 `retry.maxDelayMs` 决定是否等待；余额不足时先尝试切换，再显示原始错误。 |
| 迟到的额度错误 | [`ea2ddb166f`](https://github.com/can1357/oh-my-pi/commit/ea2ddb166f) · [`6bccfe538d`](https://github.com/can1357/oh-my-pi/commit/6bccfe538d) · [`c17df4834f`](https://github.com/can1357/oh-my-pi/commit/c17df4834f) · [`1558bcdd36`](https://github.com/can1357/oh-my-pi/commit/1558bcdd36) · [`f6dcd3b698`](https://github.com/can1357/oh-my-pi/commit/f6dcd3b698) · [`6c0d8da673`](https://github.com/can1357/oh-my-pi/commit/6c0d8da673) | 配额错误只归给实际失败的模型和凭据。切换到其他额度池（如从 Codex Spark 切到普通 Codex）或更换凭据库后，旧请求不会阻塞新账号，也不会让新模型等待旧额度重置。共享额度池继续共享限制。 |
| 压缩与缓存保温 | [`8c97fd081e`](https://github.com/can1357/oh-my-pi/commit/8c97fd081e) · [`0ccd515e55`](https://github.com/can1357/oh-my-pi/commit/0ccd515e55) · [`21d6b30d93`](https://github.com/can1357/oh-my-pi/commit/21d6b30d93) · [`e2c57a3455`](https://github.com/can1357/oh-my-pi/commit/e2c57a3455) · [`7e274bb8a0`](https://github.com/can1357/oh-my-pi/commit/7e274bb8a0) | 压缩有一路失败时先取消并收尾另一路；长历史按上一段摘要的实际大小分配输入预算。缓存保温在过期前安全窗口之外不发续期请求，以免完整重建缓存。 |
| Chat Completions 工具历史 | [`542d6d086d`](https://github.com/can1357/oh-my-pi/commit/542d6d086d) · [`a15ad5dc81`](https://github.com/can1357/oh-my-pi/commit/a15ad5dc81) | 只有当前请求确实声明了带点号的工具名，才在历史里保留该工具调用与结果。严格端点继续丢弃不合规历史。 |
| Copilot 与 Codex 响应 | [`d969c110b4`](https://github.com/can1357/oh-my-pi/commit/d969c110b4) · [`75192bab63`](https://github.com/can1357/oh-my-pi/commit/75192bab63) | Copilot 的 Claude 请求发送会话头，并保留调用方提供的值。扩展可观察到 Codex 接受的 SSE 响应及 WebSocket 升级；同一连接的升级只通知一次，预热连接也适用。 |
| 网关与 Ollama 模型发现 | [`32086f811b`](https://github.com/can1357/oh-my-pi/commit/32086f811b) · [`dc24ae412c`](https://github.com/can1357/oh-my-pi/commit/dc24ae412c) · [`20a2eccb59`](https://github.com/can1357/oh-my-pi/commit/20a2eccb59) | New API／One API 模型发现读取服务端声明的图片输入和 token 上限。Ollama 明确报告不支持原生工具时改用文本工具模式；旧版未上报能力时沿用原行为。 |
| 模型发现超时与能力刷新 | [`5e22cad2b2`](https://github.com/can1357/oh-my-pi/commit/5e22cad2b2)（取消切片） · [`d53df87ee8`](https://github.com/can1357/oh-my-pi/commit/d53df87ee8) · [`fbd6aa2c6f`](https://github.com/can1357/oh-my-pi/commit/fbd6aa2c6f) | 初次发现超时会结束请求，无需等不可达网关恢复。Vercel 仅在认证返回 401 后尝试公开目录。扩展动态发现的上下文上限在策略重新加载后仍生效。冷启动的 LiteLLM 目录正常等待发现，Codex 服务端未声明的服务等级不再从内置目录补回。 |
| Auto-learn 前缀 | [`0f71b2cfde`](https://github.com/can1357/oh-my-pi/commit/0f71b2cfde) · [`2b0259c04f`](https://github.com/can1357/oh-my-pi/commit/2b0259c04f) · [`8b2f0bf3dd`](https://github.com/can1357/oh-my-pi/commit/8b2f0bf3dd) · [`1742df9501`](https://github.com/can1357/oh-my-pi/commit/1742df9501) | 开启自动学习后，后台请求复用主请求的缓存键、工具声明和上下文转换，继续使用独立的连接及响应历史。普通工具只保留声明，不能执行；Umans 服务端自行执行的网页搜索不声明。 |
| 认证 broker 错误连接 | [`bf3b4f1949`](https://github.com/can1357/oh-my-pi/commit/bf3b4f1949) | broker 返回 HTTP 错误后，下一个请求通知服务器关闭旧连接，让后续请求能重新解析地址。正常连接仍可复用，不自动重发 HTTP 错误。 |

计数只含表中的提交。Codex Team 的早期补丁 `074f59e73b`、`70a13dcecd` 已被最终修复吸收；Claude 周额度使用 `7a36dad1de`、`9586439719`、`0f88ff08d2` 中必要的局部行为，不单独计数。Auto-learn 保留已有的 Responses 回放清理。没有变更内置模型目录或 Desktop 静态模型索引。

## 2. 不纳入的改动

| 类别 | 原因 |
| --- | --- |
| 已修行为 | GPT-6.2 第 3 次请求的推理前缀、Codex `instructions` 缓存和历史回放保留[现有实现](ports.md)。官方 Codex `/models` 兼容回退和更严格的路由筛选也沿用已有实现。 |
| 缺少适用传输 | SDK 未启用 Anthropic Message Threads，也没有 Gemini Interactions 传输（`2a834009b6`）。它们的专项续接与错误格式补丁不适用。 |
| 超出单点移植的功能 | Fast／Ultrafast（`401b81cdc5`）涉及凭据选择、配额和请求协议变更；不覆盖 Desktop 自定义供应商的现有 Ultrafast 支持。 |
| 不修复 Desktop 行为 | Codex 路由字段靠前（`6c57f9091e`）只便于特定网关提前解析，不提升提示词缓存命中率；压缩后的缓存未命中提示修复（`5649620e0e`）仅涉及上游终端 UI。 |

## 3. 验证与生效

| 检查 | 结果 |
| --- | --- |
| SDK 定向回归 | 42 个文件、1697 项通过，涵盖上表中的额度恢复、工具回放、请求缓存与动态目录。 |
| SDK 类型检查 | Utils、Agent、AI、Catalog、Coding Agent 的 `check:types` 全部通过。 |
| Node SDK | `npm run build:omp-sdk:dev` 在 macOS arm64 构建 `desktop/core` 开发产物成功。用打包产物直接请求本机 HTTP/SSE 端点，确认 Codex 响应回调只触发一次、流式正文完整。 |
| Desktop 网关集成 | 未通过。仓库内测试先加载了同版本的旧原生插件，缺少 `nativeCapabilities()`；把本次 SDK 复制到仓库外后，该导出可用，但 3 项网关测试仍在 8 秒限时下超时。未验证真实供应商与 SSH 远程部署。 |

Desktop 源码固定到 SDK `e86de6ad73`。共享变更时先推送 SDK 提交，再推送引用它的 Desktop 提交。SSH 远程仍使用预编译 SDK `sdk-v18.14.0-desktop-core.3`；远程生效需发布并验证新的 SDK 产物、更新固定引用、重建远程后端并重启相应会话。
