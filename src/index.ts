// ServerChan notifications for OpenCode V2.
//
// Loaded from ~/.config/opencode/plugins/serverchan/index.ts.
// Configure with ~/.config/opencode/serverchan.json; SERVERCHAN_SENDKEY overrides the file.
//
// On a finished turn it pushes the session title, the latest user request, and the assistant's
// final text. SendKey, request, and reply are never logged; errors are redacted.

import { basename } from "node:path"

import { Plugin } from "@opencode/plugin"

import {
  buildNotification,
  buildTags,
  errorMessage,
  extractLastTexts,
  readConfig,
  resolveSendKey,
  sendServerChan,
  type Config,
} from "./core.ts"

const MACHINE = Symbol.for("serverchan.machine")

interface Machine {
  /** sessionID -> ms of the last push, shared by every loaded instance. */
  readonly sent: Map<string, number>
  warned: boolean
}

const machine: Machine = ((globalThis as any)[MACHINE] ??= { sent: new Map(), warned: false })

function warn(message: string): void {
  if (machine.warned) return
  machine.warned = true
  console.error(`[serverchan] ${message}`)
}

function quietMs(config: Config): number {
  const seconds = Number(config.quietSeconds ?? 30)
  return (Number.isFinite(seconds) ? Math.max(0, seconds) : 30) * 1000
}

export default Plugin.define({
  id: "@liukewen/opencode-serverchan",
  async setup(context: any) {
    // One line at startup makes a failed plugin load visible in the server log.
    console.log("[serverchan] loaded")

    const projectDir = String(context.location?.project?.directory ?? context.location?.directory ?? "")
    const project = projectDir ? basename(projectDir) : undefined

    const hook = await context.session.hook("experimental.idle", async (input: any) => {
      try {
        const sessionID = String(input?.sessionID ?? "")
        if (!sessionID) return

        // A shell or subagent still running in this session will wake it and run this hook again.
        const background = Array.isArray(input?.background) ? input.background : []
        if (background.some((job: any) => String(job?.sessionID ?? "") === sessionID)) return

        let config: Config | undefined
        try {
          config = await readConfig()
        } catch (error) {
          warn(`config: ${errorMessage(error)}`)
          return
        }
        if (!config || config.enabled === false) return

        const sendkey = resolveSendKey(config)
        if (!sendkey) return

        const session = await context.session.get({ sessionID }).catch(() => undefined)
        if (!session || session.parentID) return

        const lastSent = machine.sent.get(sessionID) ?? 0
        const now = Date.now()
        if (now - lastSent < quietMs(config)) return

        const messages = await context.session.context({ sessionID }).catch(() => [])
        const { request, reply } = extractLastTexts(messages)
        const payload = buildNotification(config, { title: session.title, agent: session.agent }, request, reply)

        const tags = buildTags(config, { title: session.title, agent: session.agent, project })

        // Claim before the await so two OpenCode windows cannot push the same turn twice.
        machine.sent.set(sessionID, now)
        try {
          await sendServerChan(sendkey, payload.title, payload.desp, { tags })
        } catch (error) {
          // A failed delivery must not silence the session's next real turn.
          machine.sent.delete(sessionID)
          console.error(`[serverchan] ${errorMessage(error)}`)
        }
      } catch (error) {
        // Never break the agent because a notification failed.
        console.error(`[serverchan] ${errorMessage(error)}`)
      }
    })

    return async () => {
      await hook.dispose()
    }
  },
})
