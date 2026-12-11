import http from "node:http"

const core = await import(new URL("../src/core.ts", import.meta.url).href)

let failures = 0
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures += 1
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) console.log("  expected:", expected, "\n  actual:  ", actual)
}

// ServerChan Max uses POST /v1/send with Bearer auth.
const maxRoute = core.routeFor("scx-456-abc-def")
check("max route kind", maxRoute?.kind, "max")
check("max route endpoint", maxRoute?.endpoint, "https://456.max.ft07.com/v1/send")
check("max route auth", maxRoute?.authorization, "Bearer scx-456-abc-def")
check("max endpointFor", core.endpointFor("scx-456-abc-def"), "https://456.max.ft07.com/v1/send")

// SC3 / Turbo keep their legacy endpoints.
check("turbo endpoint", core.endpointFor("SCTabc-123_x"), "https://sctapi.ftqq.com/SCTabc-123_x.send")
check("sc3 endpoint", core.endpointFor("sctp123tabc-def"), "https://123.push.ft07.com/send/sctp123tabc-def.send")
check("bad key", core.endpointFor("hello"), undefined)
check("malformed sc3 does not fall back", core.endpointFor("sctpBadKey"), undefined)
check("malformed max does not fall back", core.endpointFor("scx-0-abc"), undefined)

// Message shaping
const config = {
  titlePrefix: "✅ ",
  includeRequest: true,
  includeReply: true,
  maxRequestChars: 300,
  maxReplyChars: 2000,
  maxTitleChars: 60,
}
const built = core.buildNotification(
  config,
  { title: "修复登录页样式", agent: "build" },
  "把登录页的按钮改成蓝色，并补一个 hover 状态",
  "已修复：按钮改为蓝色，补了 hover/active 状态。\n\n验证：`bun run build` 通过。",
  new Date("2026-12-09T14:32:05"),
)
check("title", built.title, "✅ 修复登录页样式")

// Tags: static entries pass through, placeholders resolve per session.
check("tags static", core.buildTags({ tags: ["opencode", "dev"] }, {}), ["opencode", "dev"])
check(
  "tags dynamic",
  core.buildTags({ tags: ["{{agent}}", "{{project}}", "opencode"] }, { agent: "build", project: "my-proj" }),
  ["build", "my-proj", "opencode"],
)
check("tags pipe string", core.buildTags({ tags: "a|{{agent}}" }, { agent: "plan" }), ["a", "plan"])
check("tags title placeholder", core.buildTags({ tags: ["{{title}}"] }, { title: "修复登录页" }), ["修复登录页"])
check("tags dedupe and empty", core.buildTags({ tags: ["x", "x", "{{agent}}", "", "  "] }, { agent: "x" }), ["x"])
check(
  "tags cap at 10",
  core.buildTags({ tags: Array.from({ length: 12 }, (_, i) => "t" + i) }, {}).length,
  10,
)
check("tags truncate 32", core.buildTags({ tags: ["y".repeat(40)] }, {})[0].length, 32)
check("tags unknown placeholder kept", core.buildTags({ tags: ["{{foo}}"] }, {}), ["{{foo}}"])
check("tags unconfigured", core.buildTags({}, { agent: "build" }), undefined)
check("tags empty after resolve", core.buildTags({ tags: ["{{project}}"] }, {}), undefined)

// V2 messages
check(
  "v2 extraction",
  core.extractLastTexts([
    { type: "user", text: "修一下登录页" },
    { type: "assistant", content: [{ type: "reasoning", text: "思考" }, { type: "text", text: "已修复" }] },
    { type: "user", text: "再加个测试" },
    { type: "assistant", content: [{ type: "tool", name: "bash" }, { type: "text", text: "测试也加好了" }] },
  ]),
  { request: "再加个测试", reply: "测试也加好了" },
)

// V1 messages (defensive)
check(
  "v1 extraction",
  core.extractLastTexts([
    { info: { role: "user" }, parts: [{ type: "text", text: "old request" }] },
    { info: { role: "assistant" }, parts: [{ type: "text", text: "old reply" }] },
  ]),
  { request: "old request", reply: "old reply" },
)

// Local fake ServerChan: Max success has no code, legacy success has code 0.
let lastRequest
const server = http.createServer((req, res) => {
  let body = ""
  req.on("data", (chunk) => (body += chunk))
  req.on("end", () => {
    lastRequest = { url: req.url, headers: req.headers, body: JSON.parse(body) }
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/v1/send") {
      res.end(JSON.stringify({ pushid: "401", message_id: "401" }))
    } else {
      res.end(JSON.stringify({ code: 0, data: { pushid: "legacy" } }))
    }
  })
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const port = server.address().port

// Max response: { pushid, message_id } and no code must count as success.
await core.sendServerChan("scx-456-abc-def", "Max 测试", "正文", {
  endpoint: `http://127.0.0.1:${port}/v1/send`,
  authorization: "Bearer scx-456-abc-def",
  timeoutMs: 3000,
})
check("max auth header", lastRequest.headers.authorization, "Bearer scx-456-abc-def")
check("max body", lastRequest.body, { title: "Max 测试", desp: "正文" })

// Legacy response: code === 0 still counts as success.
await core.sendServerChan("SCTtest", "Turbo 测试", "正文", {
  endpoint: `http://127.0.0.1:${port}/legacy.send`,
  timeoutMs: 3000,
})
check("legacy body", lastRequest.body, { title: "Turbo 测试", desp: "正文" })

// Tags ride along in the JSON body when configured.
await core.sendServerChan("scx-456-abc-def", "打标签", "正文", {
  endpoint: `http://127.0.0.1:${port}/v1/send`,
  authorization: "Bearer scx-456-abc-def",
  tags: ["opencode", "build"],
  timeoutMs: 3000,
})
check("tags in body", lastRequest.body, { title: "打标签", desp: "正文", tags: ["opencode", "build"] })

// Network-layer fetch failure (e.g. Bun fetch honoring a proxy env var that
// resets the TLS handshake) retries once directly via node:http(s), which
// ignores proxy env vars. The fake server above is still reachable directly.
const realFetch = globalThis.fetch
globalThis.fetch = async () => {
  throw new TypeError("fetch failed: ECONNRESET")
}
try {
  await core.sendServerChan("scx-456-abc-def", "直连兜底", "正文", {
    endpoint: `http://127.0.0.1:${port}/v1/send`,
    authorization: "Bearer scx-456-abc-def",
    timeoutMs: 3000,
  })
  check("direct fallback body", lastRequest.body, { title: "直连兜底", desp: "正文" })
  check("direct fallback auth header", lastRequest.headers.authorization, "Bearer scx-456-abc-def")
} catch (error) {
  check("direct fallback body", String(error), "no error")
}

// When the direct retry also fails, the error reports both failures, redacted.
globalThis.fetch = async () => {
  throw new TypeError("fetch failed: https://sctapi.ftqq.com/SCTSECRET.send ECONNRESET")
}
let fallbackError = ""
try {
  await core.sendServerChan("SCTSECRET", "t", "d", {
    endpoint: "http://127.0.0.1:1/x.send",
    timeoutMs: 2000,
  })
} catch (error) {
  fallbackError = String(error)
} finally {
  globalThis.fetch = realFetch
}
check("fallback failure mentions direct retry", fallbackError.includes("direct retry failed"), true)
check("fallback failure redacts key", fallbackError.includes("SCTSECRET"), false)
server.close()

// Error redaction + Retry-After
const badServer = http.createServer((req, res) => {
  req.resume()
  req.on("end", () => {
    res.statusCode = 429
    res.setHeader("Content-Type", "application/json")
    res.setHeader("Retry-After", "30")
    res.end(JSON.stringify({ error: "too_many_requests", scope: "sendkey", message: "bad sctp123tSECRETKEY" }))
  })
})
await new Promise((resolve) => badServer.listen(0, "127.0.0.1", resolve))
const badPort = badServer.address().port
let errorText = ""
try {
  await core.sendServerChan("sctp123tSECRETKEY", "t", "d", {
    endpoint: `http://127.0.0.1:${badPort}/x`,
    timeoutMs: 3000,
  })
} catch (error) {
  errorText = String(error)
}
badServer.close()
check("error redacts key", errorText.includes("SECRETKEY"), false)
check("error has retry-after", errorText.includes("retry after 30s"), true)

if (failures > 0) {
  console.error(`\n${failures} test(s) failed`)
  process.exit(1)
}
console.log("\nAll core tests passed")
