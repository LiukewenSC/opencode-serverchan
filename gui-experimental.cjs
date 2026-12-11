"use strict"

// GUI part of opencode-serverchan (desktop only).
//
// The window setup adds a "toggle notifications" item to the session
// location menu; its main-process half reads and flips `enabled` in
// serverchan.json (the same file the server plugin reads on every turn),
// preserving every other field including the SendKey.
//
// The host provides these modules to the bundle at runtime.
const { createComponent } = require("solid-js/web")
const { Ipc, Plugin, Slot } = require("@opencode/plugin/gui")
const { Schema } = require("effect")

const MENU_TOGGLE = "menu.toggle"
const TOAST_ENABLED = "toast.enabled"
const TOAST_DISABLED = "toast.disabled"
const TOAST_FAILED = "toast.failed"

const Config = Ipc.define({
  id: "@liukewen/opencode-serverchan.config",
  methods: {
    enabled: { output: Schema.Boolean },
    setEnabled: { input: Schema.Boolean, output: Schema.Boolean },
  },
})

// The server plugin resolves the same path (see configPath in src/core.ts).
// Node requires stay inside the main-side helpers: only the main process
// calls them, and a window bundle should not assume Node modules.
function configPath() {
  const { homedir } = require("node:os")
  const { join } = require("node:path")
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  return join(base, "opencode", "serverchan.json")
}

function readConfigObject() {
  const { readFileSync } = require("node:fs")
  let raw
  try {
    raw = readFileSync(configPath(), "utf8")
  } catch {
    return {}
  }
  // Windows editors sometimes add a UTF-8 BOM; JSON.parse rejects it.
  const parsed = JSON.parse(raw.replace(/^\uFEFF/u, ""))
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("serverchan.json must contain a JSON object")
  }
  return parsed
}

function writeEnabled(enabled) {
  const { mkdirSync, writeFileSync } = require("node:fs")
  const { dirname } = require("node:path")
  // Read first: a malformed file throws here instead of being overwritten,
  // and every other field (sendkey included) survives the toggle.
  const config = readConfigObject()
  config.enabled = enabled
  const file = configPath()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(config, null, 2) + "\n", "utf8")
  return enabled
}

const definition = Plugin.define({
  i18n: {
    en: {
      [MENU_TOGGLE]: "Toggle ServerChan notifications",
      [TOAST_ENABLED]: "ServerChan notifications on",
      [TOAST_DISABLED]: "ServerChan notifications off",
      [TOAST_FAILED]: "Could not update ServerChan config",
    },
    zh: {
      [MENU_TOGGLE]: "切换 Server酱 通知",
      [TOAST_ENABLED]: "已开启 Server酱 通知",
      [TOAST_DISABLED]: "已关闭 Server酱 通知",
      [TOAST_FAILED]: "更新 Server酱 配置失败",
    },
    "zh-CN": {
      [MENU_TOGGLE]: "切换 Server酱 通知",
      [TOAST_ENABLED]: "已开启 Server酱 通知",
      [TOAST_DISABLED]: "已关闭 Server酱 通知",
      [TOAST_FAILED]: "更新 Server酱 配置失败",
    },
  },
  main(ctx) {
    ctx.provide(Config, {
      enabled: () => readConfigObject().enabled !== false,
      setEnabled: (enabled) => writeEnabled(enabled),
    })
  },
  setup(ctx) {
    const desktop = ctx.desktop
    if (!desktop) return

    const toggle = async () => {
      try {
        const current = await ctx.main(Config).enabled()
        const next = await ctx.main(Config).setEnabled(!current)
        ctx.toast.show({ title: ctx.t(next ? TOAST_ENABLED : TOAST_DISABLED) })
      } catch (error) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t(TOAST_FAILED),
          description: error instanceof Error ? error.message : String(error),
        })
      }
    }

    ctx.add(Slot, {
      at: "session.location.path.menu",
      render: () =>
        createComponent(ctx.ui.MenuItem, {
          label: ctx.t(MENU_TOGGLE),
          icon: "vscode",
          onSelect: () => void toggle(),
        }),
    })
  },
})

exports.default = definition
