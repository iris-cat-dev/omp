# 模型请求、缓存与供应商修复移植

本批从 [oh-my-pi](https://github.com/can1357/oh-my-pi) 选取 22 条上游修复。Desktop SDK 源码移植其中 20 条；另外 2 条只适用于当前没有启用的 Anthropic Message Threads 传输。本批保留 Desktop 的 Node 传输、显式代理、账号隔离和会话恢复合同，不升级 SDK 包版本。

例如，用户在一条 Responses 回复还在输出时切换模型：下一请求使用新连接；旧请求保留自己的连接，即使遇到空响应重试也不会把旧连接重新注册给新模型；运行结束后才关闭旧连接。

## 1. 已移植的 20 条

| 修复组 | 上游提交 | Desktop 行为 |
| --- | --- | --- |
| Codex / GPT-6.2 请求（3） | [`0da37d35a1`](https://github.com/can1357/oh-my-pi/commit/0da37d35a1) · [`ad383b54c7`](https://github.com/can1357/oh-my-pi/commit/ad383b54c7) · [`8cd55d65a8`](https://github.com/can1357/oh-my-pi/commit/8cd55d65a8) | GPT-6.2+ 的 OpenAI、Codex 和 Azure Responses 在裁剪历史时保留推理所需的前缀。Codex 对外发送 `session-id`，网关对内仍兼容旧头；两种 WebSocket 元数据事件都能传递续轮路由状态。 |
| OpenAI 显式缓存（2） | [`33fbb09af5`](https://github.com/can1357/oh-my-pi/commit/33fbb09af5) · [`b1a6d2767f`](https://github.com/can1357/oh-my-pi/commit/b1a6d2767f) | 显式模式固定标记前置指令、每条用户消息和每组工具输出的边界。普通函数与自由格式工具共用同一个输出批次。 |
| Anthropic 请求与恢复（4） | [`97b34e7ae2`](https://github.com/can1357/oh-my-pi/commit/97b34e7ae2) · [`d22957a811`](https://github.com/can1357/oh-my-pi/commit/d22957a811) · [`d2805dfaee`](https://github.com/can1357/oh-my-pi/commit/d2805dfaee) · [`d143dae5a0`](https://github.com/can1357/oh-my-pi/commit/d143dae5a0) | 首次请求及恢复会话后保留尚未启用的已声明工具。流内限流和过载能保留 HTTP 状态语义；签名内容校验失败后不触发换号、换模型或压缩。 |
| 模型目录缓存（3） | [`d619c7c3ec`](https://github.com/can1357/oh-my-pi/commit/d619c7c3ec) · [`81a83fc2e2`](https://github.com/can1357/oh-my-pi/commit/81a83fc2e2) · [`143333678e`](https://github.com/can1357/oh-my-pi/commit/143333678e) | 取消的刷新不会覆盖目录；较新的写入取消时，较早有效写入仍可落盘。官方 Codex 更换缓存命名空间，自定义网关不变。Cursor 瞬时失败可回读当前账号的完整模型列表，切账号不保留上个账号的列表。 |
| 取消、重试与切模（4） | [`7c6642a39d`](https://github.com/can1357/oh-my-pi/commit/7c6642a39d) · [`5215b2389e`](https://github.com/can1357/oh-my-pi/commit/5215b2389e) · [`40f629b2e9`](https://github.com/can1357/oh-my-pi/commit/40f629b2e9) · [`7b5eebe584`](https://github.com/can1357/oh-my-pi/commit/7b5eebe584) | 只有实际用尽 HTTP 重试预算才阻止会话层再次发同模型；HTTP 200 流内错误仍按原策略恢复。切模型只回收本次切换淘汰的连接；发送前取消时不调用底层 fetch。 |
| OAuth 与账号锁定（4） | [`f6e1fbe1c7`](https://github.com/can1357/oh-my-pi/commit/f6e1fbe1c7) · [`797b4fd3de`](https://github.com/can1357/oh-my-pi/commit/797b4fd3de) · [`c2dd6bcf77`](https://github.com/can1357/oh-my-pi/commit/c2dd6bcf77) · [`b81eb3029c`](https://github.com/can1357/oh-my-pi/commit/b81eb3029c) | 取消刷新不写共享封锁。认证代理刷新后先保留账号的完整路由信息，再生成发送凭据。成功时仅清除刷新失败退避；正在进行的自动选择不覆盖较新的手动锁定。 |

### 与上一批 GPT-6.2 缓存修复的区别

[上一批](2026-11-22-codex-gpt-6-2-instructions-caching.md)已经把系统指令从顶层 `instructions` 移到前置 `developer` 输入项，使指令进入提示词缓存。本批的 `thinking-prefix-binding` 控制会话维护是否改写之前已发送的工具结果：前缀一旦改动，服务端可能丢弃依赖此前缀的推理项。现有前缀保护机制不变，只给 GPT-6.2+ 的 Responses 模型开启规则；内置目录仅更新 `openai/gpt-6.2-astra` 和 `openai/gpt-6.2-sol`。Desktop 登录前的模型索引没有数据差异。

嵌入 SDK 的调用方若显式设置过 `promptCache.breakpoint: "latest-stable-message"`，改为 `"message-boundaries"` 或省略该字段。`"none"` 仍禁止 SDK 自动添加标记。不开启显式模式时，请求形态不变。

## 2. 两条不适用于当前传输

[`871d5bd40c`](https://github.com/can1357/oh-my-pi/commit/871d5bd40c) 和 [`c28b915d79`](https://github.com/can1357/oh-my-pi/commit/c28b915d79) 修补的是官方 Anthropic Message Threads 协议：续接过期或拒绝时，改走创建线程的请求，并在新旧历史交界处保留缓存断点。当前 SDK 没有线程创建／续接请求、会话锚点或该协议的目录能力标记，因此没有移植这两条，也没有启用新的协议。

如果启用 Message Threads，评审应包含协议实现 [`594670d6b0`](https://github.com/can1357/oh-my-pi/commit/594670d6b0)、续接缓存断点 [`088897929c`](https://github.com/can1357/oh-my-pi/commit/088897929c)、链长限制 [`7181c654a6`](https://github.com/can1357/oh-my-pi/commit/7181c654a6)、压缩回放绕过线程 [`04041d110f`](https://github.com/can1357/oh-my-pi/commit/04041d110f) 和以上两条修复。启用前需经过直接 Anthropic、代理、长工具输出及会话恢复路径验证。

## 3. 验证与生效

- **回归**：四个 TypeScript 包的类型检查通过；846 项目标测试通过，覆盖 Codex 续轮路由、显式缓存、签名错误、切模、OAuth、目录写入竞态及账号隔离。另两项（LiteLLM 冷目录 pending 状态、服务等级发现不返列表时的覆盖）在未修改的 `9d77cada13` 上单独复现，未作为本批变更处理。
- **Node SDK**：在 macOS arm64 构建 `desktop/core` 开发包，用纯 Node、本地响应夹具检查 GPT-6.2 策略、显式缓存请求与流输出、HTTP 503 重试预算、流内错误重试和发送前取消。未调用真实供应商，也未重新测量线上缓存命中率。
- **远程预编译包**：`sdk-v18.14.0-desktop-core.3` 未改，仍不包含本批代码。发布并验证新的 SDK 资产后，才能更新远程发布清单、重建 remote backend 并重启对应 SDK 会话。

后续 10 条 Responses 回放、网关与压缩修复另见[第二批移植记录](2026-11-30-model-replay-gateway-compaction.md)。
