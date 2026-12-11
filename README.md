# opencode-serverchan

npm: [`@liukewen/opencode-serverchan`](https://www.npmjs.com/package/@liukewen/opencode-serverchan)

把 OpenCode 的回合结束通知推到微信，通过 [Server酱](https://sct.ftqq.com) 发送。支持 **Server酱 Max（`scx-`）**、**Server酱³（`sctp`）** 和 **Server酱 Turbo（`SCT`）**，按 SendKey 前缀自动选择接口。

通知不是只有一句“完成了”：它会带上**会话标题、你最近的请求、AI 的最终回复**，所以离开电脑时也能看出是哪个任务、做完了什么。

## 安装

```sh
opencode plugin add @liukewen/opencode-serverchan
```

或者在全局 `~/.config/opencode/opencode.jsonc` 里：

```jsonc
{
  "plugins": ["@liukewen/opencode-serverchan"]
}
```

需要 OpenCode V2。插件使用 `experimental.idle` 钩子，OpenCode 后续版本如果改了这个实验接口，插件可能需要跟着更新。

## 配置

配置文件：

- Windows：`C:\Users\<你>\.config\opencode\serverchan.json`
- macOS / Linux：`~/.config/opencode/serverchan.json`
- 设置了 `XDG_CONFIG_HOME` 时：`$XDG_CONFIG_HOME/opencode/serverchan.json`

```json
{
  "sendkey": "scx-12345-xxxxxxxxxxxxxxxxxxxxxxxx",
  "enabled": true,
  "titlePrefix": "✅ ",
  "includeRequest": true,
  "includeReply": true,
  "maxRequestChars": 300,
  "maxReplyChars": 2000,
  "maxTitleChars": 60,
  "quietSeconds": 30,
  "tags": ["opencode", "{{agent}}", "{{project}}"]
}
```

也可以不写文件，改用环境变量：

```sh
SERVERCHAN_SENDKEY=scx-12345-xxxxxxxxxxxxxxxxxxxxxxxx
```

环境变量优先于配置文件。环境变量需要 OpenCode 服务进程能读到；改完通常要重启 OpenCode 服务。

### SendKey 与接口

| SendKey 前缀 | 平台 | 请求 |
|---|---|---|
| `scx-<uid>-<24位base62>` | Server酱 Max | `POST https://<uid>.max.ft07.com/v1/send`，`Authorization: Bearer <SendKey>` |
| `sctp<uid>t<token>` | Server酱³ | `POST https://<uid>.push.ft07.com/send/<SendKey>.send` |
| `SCT<token>` | Server酱 Turbo | `POST https://sctapi.ftqq.com/<SendKey>.send` |

Server酱 Max 的 Key **区分大小写**，请原样粘贴，不要改大小写。格式不对时插件不会回落到其他接口，只会在日志里报错。

## 推送内容

标题：

```text
✅ 会话标题
```

正文：

```markdown
**时间**：2026-12-09 14:32:05

**Agent**：build

---

**最近的请求**

把登录页的按钮改成蓝色，并补一个 hover 状态

---

**AI 的回复**

已修复：按钮改为蓝色，补了 hover/active 状态。
```

- 只有根会话会推送，子会话（subagent）不单独推。
- 会话还有后台 shell / subagent 在跑时不会提前推；等它们结束、会话真正 idle 时再推。
- 同一会话默认 30 秒内只推一次，避免重复的 idle 事件刷屏。
- 请求和回复默认会截断；可以用 `maxRequestChars` / `maxReplyChars` 调整。

## 配置项

| 配置 | 默认 | 说明 |
|---|---|---|
| `sendkey` | 空 | Server酱 SendKey；空值时插件静默不发送 |
| `enabled` | `true` | 总开关 |
| `titlePrefix` | `"✅ "` | 推送标题前缀 |
| `includeRequest` | `true` | 是否带最近的用户请求 |
| `includeReply` | `true` | 是否带 AI 的最终回复 |
| `maxRequestChars` | `300` | 请求正文最大字符数 |
| `maxReplyChars` | `2000` | 回复正文最大字符数；Max 正文上限 32 KB |
| `maxTitleChars` | `60` | 标题最大字符数；Max 标题上限 100 字 |
| `quietSeconds` | `30` | 同一会话两次推送的最小间隔 |
| `tags` | 无 | 消息分组标签（Max/SC3）；字符串数组或 `|` 分隔字符串，条目里的 `{{agent}}`、`{{project}}`、`{{title}}` 会按当前会话替换，最多 10 个、单个最多 32 字 |

要彻底停掉推送，把 `enabled` 设为 `false`，或在全局 `opencode.json` 的 `plugins` 里加上 `"~@liukewen/opencode-serverchan"`。

## 隐私与限制

- 请求和回复正文会经过 Server酱和微信推送通道。不要推敏感代码或密钥；介意的话把 `includeReply` 或 `includeRequest` 设为 `false`。
- SendKey 等同推送凭证，只保存在本机配置文件或环境变量里。插件不会打印 SendKey，错误日志会做脱敏。
- 不要把 `serverchan.json` 提交到 git。
- Server酱免费额度、限流和正文大小限制以 [Server酱控制台/文档](https://sct.ftqq.com) 为准。免费额度通常很低，频繁推送前请确认套餐。
- 插件只会在回合正常结束并进入 idle 时推送；中断、失败和手动压缩不会推。
- `experimental.idle` 是 OpenCode 的实验接口，未来版本可能改名或改行为。

## 排查

**收不到推送**

1. 确认 `serverchan.json` 里的 `sendkey` 已填，且 `enabled` 不是 `false`。
2. 用 Server酱控制台发送一条测试消息，确认 Key 本身可用。
3. 看 OpenCode 日志里有没有 `[serverchan]` 开头的错误。
4. 检查 SendKey 前缀：Max 是 `scx-`，SC3 是 `sctp`，Turbo 是 `SCT`。

**代理环境下收不到（Clash 等）**

OpenCode 服务端（Bun）的 `fetch` 会遵守 `HTTP_PROXY` / `HTTPS_PROXY`。若本地代理重置了到 `*.ft07.com` 的 TLS 连接（Clash 常见，日志里是 `ECONNRESET`，但桌面端看不到这条日志），推送会全部失败。插件在 `fetch` 网络失败时会自动改用 `node:http(s)` 直连重试一次；也可以把 `ft07.com` 加入 `NO_PROXY` 后重启 OpenCode。

**401 / invalid_key**

Key 格式不对、已删除，或 Max 的 Key 与 `<uid>` 域名不匹配。重新复制完整 Key。

**429 / rate_limited**

触发了 Server酱的频率或当日额度，按返回的 `Retry-After` 等待，或升级套餐。

## 开发

```sh
npm test
npm run pack:check
```

`test/core.test.mjs` 会测试三种 Key 的路由、Max 的 Bearer 鉴权、消息组装、V2/V1 消息提取、成功/错误响应和日志脱敏。

## License

MIT
