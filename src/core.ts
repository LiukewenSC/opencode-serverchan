// ServerChan notification core: config, SendKey routing, message shaping, and the HTTP call.
// Kept free of OpenCode imports so it can be tested on its own with Node/Bun.

import { readFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"
import { request as httpsRequest } from "node:https"

export interface Config {
  sendkey?: string
  enabled?: boolean
  titlePrefix?: string
  includeRequest?: boolean
  includeReply?: boolean
  maxRequestChars?: number
  maxReplyChars?: number
  maxTitleChars?: number
  quietSeconds?: number
  /** Tags for ServerChan Max/SC3 grouping; entries may use {{agent}}, {{project}}, {{title}}. */
  tags?: string[] | string
}

export interface SessionLike {
  title?: string
  agent?: string
  parentID?: string
  /** Project directory basename, for the {{project}} tag placeholder. */
  project?: string
}

export function configPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const base = env.XDG_CONFIG_HOME || join(home, ".config")
  return join(base, "opencode", "serverchan.json")
}

export async function readConfig(path = configPath()): Promise<Config | undefined> {
  let raw: string
  try {
    raw = await readFile(path, "utf8")
  } catch {
    return undefined
  }

  // Windows editors sometimes add a UTF-8 BOM; JSON.parse rejects it.
  const parsed = JSON.parse(raw.replace(/^\uFEFF/u, ""))
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("serverchan.json must contain a JSON object")
  }
  return parsed as Config
}

export function resolveSendKey(config: Config | undefined, env: NodeJS.ProcessEnv = process.env): string {
  return String(env.SERVERCHAN_SENDKEY || config?.sendkey || "").trim()
}

export type RouteKind = "max" | "sc3" | "turbo"

export interface Route {
  kind: RouteKind
  endpoint: string
  authorization?: string
}

/**
 * Route by SendKey prefix:
 *   scx-<uid>-<token>  -> ServerChan Max   POST https://<uid>.max.ft07.com/v1/send
 *   sctp<uid>t<token>  -> ServerChan 3     POST https://<uid>.push.ft07.com/send/<key>.send
 *   SCT<token>         -> ServerChan Turbo POST https://sctapi.ftqq.com/<key>.send
 * Max uses Bearer auth; the key never goes in the URL. Malformed keys never fall back.
 */
export function routeFor(sendKey: string): Route | undefined {
  const key = sendKey.trim()
  if (!key) return undefined

  if (key.startsWith("scx-")) {
    const match = /^scx-([1-9][0-9]{0,19})-(.+)$/u.exec(key)
    if (!match || /\s/u.test(match[2])) return undefined
    return {
      kind: "max",
      endpoint: `https://${match[1]}.max.ft07.com/v1/send`,
      authorization: `Bearer ${key}`,
    }
  }

  if (key.startsWith("sctp")) {
    const match = /^sctp([0-9]{1,63})t(.+)$/u.exec(key)
    if (!match || /\s/u.test(match[2])) return undefined
    return {
      kind: "sc3",
      endpoint: `https://${match[1]}.push.ft07.com/send/${encodeURIComponent(key)}.send`,
    }
  }

  if (/^SCT[A-Za-z0-9_.~-]+$/u.test(key)) {
    return {
      kind: "turbo",
      endpoint: `https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`,
    }
  }

  return undefined
}

/** The endpoint only, for tests and diagnostics. */
export function endpointFor(sendKey: string): string | undefined {
  return routeFor(sendKey)?.endpoint
}

export function buildNotification(
  config: Config,
  session: SessionLike,
  request: string | undefined,
  reply: string | undefined,
  now = new Date(),
): { title: string; desp: string } {
  const maxTitle = positive(config.maxTitleChars, 60)
  const prefix = typeof config.titlePrefix === "string" ? config.titlePrefix : "✅ "
  const sessionTitle = typeof session.title === "string" ? session.title : ""
  const agent = typeof session.agent === "string" ? session.agent : ""

  const base = oneLine(sessionTitle || firstLine(request) || "OpenCode", maxTitle)
  const title = oneLine(`${prefix}${base}`, maxTitle + prefix.length) || "OpenCode"

  const parts = [`**时间**：${formatTime(now)}`]
  if (agent) parts.push(`**Agent**：${oneLine(agent, 80)}`)

  if (config.includeRequest !== false && request?.trim()) {
    parts.push(`---\n\n**最近的请求**\n\n${clip(request.trim(), positive(config.maxRequestChars, 300))}`)
  }
  if (config.includeReply !== false && reply?.trim()) {
    parts.push(`---\n\n**AI 的回复**\n\n${clip(reply.trim(), positive(config.maxReplyChars, 2000))}`)
  }

  return { title, desp: parts.join("\n\n") }
}

/**
 * Resolve configured tags against this session: {{agent}}, {{project}} and
 * {{title}} are substituted, unknown placeholders stay literal. ServerChan
 * Max keeps at most 10 tags of 32 chars; mirror that here so the payload
 * never carries entries the server would silently drop or merge.
 */
export function buildTags(config: Config, session: SessionLike): string[] | undefined {
  const raw =
    typeof config.tags === "string" ? config.tags.split("|") : Array.isArray(config.tags) ? config.tags : []
  const values: Record<string, string> = {
    agent: oneLine(typeof session.agent === "string" ? session.agent : "", 32),
    project: oneLine(typeof session.project === "string" ? session.project : "", 32),
    title: oneLine(typeof session.title === "string" ? session.title : "", 32),
  }
  const tags: string[] = []
  for (const entry of raw) {
    if (typeof entry !== "string") continue
    const replaced = entry.replace(
      /\{\{\s*(\w+)\s*\}\}/gu,
      (match: string, key: string) => values[key] ?? match,
    )
    const tag = oneLine(replaced, 32)
    if (tag && !tags.includes(tag)) tags.push(tag)
    if (tags.length >= 10) break
  }
  return tags.length > 0 ? tags : undefined
}

/** Pull the newest user request and assistant text from V2 or V1 message shapes. */
export function extractLastTexts(messages: readonly unknown[]): { request?: string; reply?: string } {
  let request: string | undefined
  let reply: string | undefined

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as any
    if (!message) continue

    const role = typeof message.type === "string" ? message.type : message.info?.role
    if (role === "user") {
      if (!request) {
        const text = textOf(message)
        if (text) request = text
      }
    } else if (role === "assistant") {
      if (!reply) {
        const text = textOf(message)
        if (text) reply = text
      }
    }

    if (request && reply) break
  }

  return { request, reply }
}

export interface SendOptions {
  /** Test/self-host override; production calls routeFor(sendKey). */
  endpoint?: string
  /** Test override for the Authorization header. */
  authorization?: string
  timeoutMs?: number
  /** ServerChan Max/SC3 grouping tags; omitted from the body when empty. */
  tags?: string[]
}

export async function sendServerChan(
  sendKey: string,
  title: string,
  desp: string,
  options: SendOptions = {},
): Promise<void> {
  const route = options.endpoint
    ? { endpoint: options.endpoint, authorization: options.authorization }
    : routeFor(sendKey)
  if (!route) {
    throw new Error("Invalid ServerChan SendKey format (expected SCT..., sctp...t..., or scx-...-...)")
  }

  const headers: Record<string, string> = { "Content-Type": "application/json;charset=utf-8" }
  if (route.authorization) headers.Authorization = route.authorization

  const timeoutMs = positive(options.timeoutMs, 8000)
  const body = JSON.stringify({ title, desp, ...(options.tags?.length ? { tags: options.tags } : {}) })
  let result: PostResult
  try {
    result = await fetchPost(route.endpoint, headers, body, timeoutMs)
  } catch (error) {
    // Bun's fetch honors HTTP_PROXY/HTTPS_PROXY; a local proxy that resets the
    // TLS handshake to ft07.com (e.g. Clash) then fails every push while Node
    // fetch (which ignores proxy env vars) works. node:http(s) never uses a
    // proxy from the environment, so retry once directly. Only network
    // failures retry: an HTTP response means the server was reached, and
    // resending could double-push.
    try {
      result = await directPost(route.endpoint, headers, body, timeoutMs)
    } catch (directError) {
      throw new Error(
        redact(`${errorMessage(error)}; direct retry failed: ${errorMessage(directError)}`, sendKey),
      )
    }
  }

  const text = result.text
  let json: any
  try {
    json = JSON.parse(text)
  } catch {
    // Keep undefined; a non-JSON response is an error below.
  }

  const code = json?.code ?? json?.errno
  // Max's /v1/send returns { pushid, message_id }; SCT/SC3 return code === 0.
  const accepted =
    result.ok && (String(code) === "0" || json?.pushid !== undefined || json?.message_id !== undefined)

  if (!accepted) {
    const reason = describeFailure(json, text, result.status)
    const suffix = result.retryAfter ? ` (retry after ${result.retryAfter}s)` : ""
    throw new Error(redact(`ServerChan rejected: ${reason}${suffix}`, sendKey))
  }
}

interface PostResult {
  status: number
  ok: boolean
  text: string
  retryAfter: string | null
}

async function fetchPost(
  endpoint: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<PostResult> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  })
  return {
    status: response.status,
    ok: response.ok,
    text: await response.text().catch(() => ""),
    retryAfter: response.headers.get("retry-after"),
  }
}

/** POST via node:http(s), which never consults proxy environment variables. */
function directPost(
  endpoint: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<PostResult> {
  return new Promise((resolve, reject) => {
    let url: URL
    try {
      url = new URL(endpoint)
    } catch (error) {
      reject(error)
      return
    }
    const requester = url.protocol === "http:" ? httpRequest : httpsRequest
    const req = requester(url, { method: "POST", headers, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
          text: Buffer.concat(chunks).toString("utf8"),
          retryAfter: headerValue(res.headers["retry-after"]),
        }),
      )
      res.on("error", reject)
    })
    req.on("timeout", () => req.destroy(new Error(`timed out after ${timeoutMs}ms`)))
    req.on("error", reject)
    req.end(body)
  })
}

function headerValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

export function redact(message: string, sendKey = ""): string {
  let out = message
  if (sendKey) out = out.split(sendKey).join("<sendkey>")
  out = out
    .replace(/sctp[0-9]{1,63}t[A-Za-z0-9_.~-]+/gu, "<sendkey>")
    .replace(/SCT[A-Za-z0-9_.~-]+/gu, "<sendkey>")
    .replace(/scx-[1-9][0-9]{0,19}-[^\s"'`<>]+/gu, "<sendkey>")
    .replace(/(https?:\/\/)[^\s"'`<>]+/giu, "$1<url>")
  return out
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function describeFailure(json: any, text: string, status: number): string {
  if (json && typeof json === "object") {
    if (typeof json.message === "string" && json.message) return json.message
    if (typeof json.error === "string" && json.error) return json.error
    if (json.error && typeof json.error === "object") return JSON.stringify(json.error).slice(0, 200)
    if (json.code !== undefined) return String(json.code)
  }
  return text.slice(0, 200) || `HTTP ${status}`
}

function textOf(message: any): string {
  if (typeof message.text === "string" && message.type === "user") {
    return message.text.trim()
  }

  const parts = Array.isArray(message.content)
    ? message.content
    : Array.isArray(message.parts)
      ? message.parts
      : []

  return parts
    .filter((part: any) => part?.type === "text" && typeof part.text === "string")
    .map((part: any) => part.text)
    .join("\n")
    .trim()
}

function formatTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function firstLine(text: string | undefined): string {
  if (!text) return ""
  return text.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? ""
}

function oneLine(text: string, max: number): string {
  return text.replace(/\s+/gu, " ").trim().slice(0, max)
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n\n…（已截断，原文共 ${text.length} 字符）`
}

function positive(value: unknown, fallback: number): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}
