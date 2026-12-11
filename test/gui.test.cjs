"use strict"

// Fake-host test for gui-experimental.cjs: loads the bundle with stubbed
// host modules, registers the menu slot, clicks it, and checks that the
// main-process half flips `enabled` in serverchan.json without touching
// the SendKey or any other field.

const assert = require("node:assert")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const bundlePath = path.join(__dirname, "..", "gui-experimental.cjs")
const code = fs.readFileSync(bundlePath, "utf8")

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "serverchan-gui-test-"))
const configDir = path.join(tmp, "opencode")
fs.mkdirSync(configDir, { recursive: true })
const configFile = path.join(configDir, "serverchan.json")
const fixture = { sendkey: "scx-456-test-secret", quietSeconds: 5, titlePrefix: "✅ " }
fs.writeFileSync(configFile, JSON.stringify(fixture, null, 2) + "\n", "utf8")
process.env.XDG_CONFIG_HOME = tmp

let slotItem
let mainImpl
let providedId
const toasts = []

function MenuItem(props) {
  return props
}

const ctx = {
  desktop: { os: "windows" },
  toast: { show: (options) => toasts.push(options) },
  t: (key) =>
    ({
      "menu.toggle": "切换 Server酱 通知",
      "toast.enabled": "已开启 Server酱 通知",
      "toast.disabled": "已关闭 Server酱 通知",
      "toast.failed": "更新 Server酱 配置失败",
    })[key] ?? key,
  ui: { MenuItem },
  add: (token, item) => {
    slotItem = item
  },
  main: (token) => {
    assert.strictEqual(token.id, "@liukewen/opencode-serverchan.config")
    return mainImpl
  },
}

const fakeRequire = (id) => {
  if (id === "solid-js/web") {
    return { createComponent: (component, props) => ({ component, props }) }
  }
  if (id === "@opencode/plugin/gui") {
    return {
      Plugin: { define: (definition) => definition },
      Slot: Symbol("Slot"),
      Ipc: {
        define: (spec) => ({ id: spec.id, spec }),
      },
    }
  }
  if (id === "effect") {
    return { Schema: { Boolean: "boolean", Struct: (fields) => fields, String: "string" } }
  }
  if (id === "node:fs") return fs
  if (id === "node:os") return os
  if (id === "node:path") return path
  throw new Error("unexpected require: " + id)
}

const mod = { exports: {} }
Function("require", "module", "exports", code)(fakeRequire, mod, mod.exports)

const definition = mod.exports.default ?? mod.exports
assert.strictEqual(typeof definition.setup, "function")
assert.strictEqual(typeof definition.main, "function")
assert.strictEqual(definition.i18n["zh-CN"]["menu.toggle"], "切换 Server酱 通知")

definition.main({
  provide: (token, impl) => {
    providedId = token.id
    mainImpl = impl
  },
})
assert.strictEqual(providedId, "@liukewen/opencode-serverchan.config")
assert.strictEqual(typeof mainImpl.enabled, "function")
assert.strictEqual(typeof mainImpl.setEnabled, "function")

// Main half: default is enabled, flipping preserves every other field.
assert.strictEqual(mainImpl.enabled(), true)
assert.strictEqual(mainImpl.setEnabled(false), false)
let onDisk = JSON.parse(fs.readFileSync(configFile, "utf8"))
assert.deepStrictEqual(onDisk, { ...fixture, enabled: false })
assert.strictEqual(mainImpl.enabled(), false)
assert.strictEqual(mainImpl.setEnabled(true), true)
onDisk = JSON.parse(fs.readFileSync(configFile, "utf8"))
assert.deepStrictEqual(onDisk, { ...fixture, enabled: true })

// Missing file: enabled defaults to true and setEnabled creates the file.
const emptyRoot = path.join(tmp, "empty")
process.env.XDG_CONFIG_HOME = emptyRoot
assert.strictEqual(mainImpl.enabled(), true)
assert.strictEqual(mainImpl.setEnabled(false), false)
onDisk = JSON.parse(fs.readFileSync(path.join(emptyRoot, "opencode", "serverchan.json"), "utf8"))
assert.deepStrictEqual(onDisk, { enabled: false })
process.env.XDG_CONFIG_HOME = tmp

// Window half: menu item flips the flag and toasts the result.
definition.setup(ctx)
assert.ok(slotItem, "a slot was registered")
assert.strictEqual(slotItem.at, "session.location.path.menu")

const element = slotItem.render({ session: {}, screen: {}, shown: true })
assert.strictEqual(element.component, MenuItem)
assert.strictEqual(element.props.label, "切换 Server酱 通知")
assert.strictEqual(element.props.icon, "vscode")
assert.strictEqual(typeof element.props.onSelect, "function")

;(async () => {
  try {
    element.props.onSelect()
    await new Promise((resolve) => setTimeout(resolve, 30))
    onDisk = JSON.parse(fs.readFileSync(configFile, "utf8"))
    assert.strictEqual(onDisk.enabled, false)
    assert.strictEqual(onDisk.sendkey, fixture.sendkey)
    assert.strictEqual(toasts.length, 1)
    assert.strictEqual(toasts[0].title, "已关闭 Server酱 通知")

    // A malformed config surfaces an error toast and is left untouched.
    fs.writeFileSync(configFile, "{ not json", "utf8")
    element.props.onSelect()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.strictEqual(toasts.length, 2)
    assert.strictEqual(toasts[1].variant, "error")
    assert.strictEqual(toasts[1].title, "更新 Server酱 配置失败")
    assert.strictEqual(fs.readFileSync(configFile, "utf8"), "{ not json")

    console.log("OK")
    console.log("slot:", slotItem.at)
    console.log("label:", element.props.label)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
