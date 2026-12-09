// ServerChan notification core: config, SendKey routing, message shaping, and the HTTP call.
// Kept free of OpenCode imports so it can be tested on its own with Node/Bun.

import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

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
}

export interface SessionLike {
  title?: string
  agent?: string
  parentID?: string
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
  let response: Response
  try {
    response = await fetch(route.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ title, desp }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new Error(redact(errorMessage(error), sendKey))
  }

  const text = await response.text().catch(() => "")
  let json: any
  try {
    json = JSON.parse(text)
  } catch {
    // Keep undefined; a non-JSON response is an error below.
  }

  const code = json?.code ?? json?.errno
  // Max's /v1/send returns { pushid, message_id }; SCT/SC3 return code === 0.
  const accepted =
    response.ok &&
    (String(code) === "0" || json?.pushid !== undefined || json?.message_id !== undefined)

  if (!accepted) {
    const reason = describeFailure(json, text, response)
    const retryAfter = response.headers.get("retry-after")
    const suffix = retryAfter ? ` (retry after ${retryAfter}s)` : ""
    throw new Error(redact(`ServerChan rejected: ${reason}${suffix}`, sendKey))
  }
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

function describeFailure(json: any, text: string, response: Response): string {
  if (json && typeof json === "object") {
    if (typeof json.message === "string" && json.message) return json.message
    if (typeof json.error === "string" && json.error) return json.error
    if (json.error && typeof json.error === "object") return JSON.stringify(json.error).slice(0, 200)
    if (json.code !== undefined) return String(json.code)
  }
  return text.slice(0, 200) || `HTTP ${response.status}`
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
