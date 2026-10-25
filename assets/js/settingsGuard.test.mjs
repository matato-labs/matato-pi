import {test} from "node:test"
import assert from "node:assert/strict"
import {settingsGuard} from "./settingsGuard.js"

test("settings guard warns before losing edits and removes listeners on teardown", () => {
  const browser = new EventTarget()
  browser.location = {origin: "http://localhost:4000"}
  browser.confirm = () => false
  globalThis.window = browser
  const hook = {el: new EventTarget()}
  settingsGuard.mounted.call(hook)

  hook.el.dispatchEvent(new Event("input"))
  const unload = new Event("beforeunload", {cancelable: true})
  browser.dispatchEvent(unload)
  assert.equal(unload.defaultPrevented, true)

  let prevented = false
  hook.onNavigate({
    target: {closest: () => ({origin: browser.location.origin})},
    preventDefault: () => { prevented = true },
    stopImmediatePropagation: () => {},
  })
  assert.equal(prevented, true)
  assert.equal(hook.dirty, true)

  browser.confirm = () => true
  hook.onNavigate({target: {closest: () => ({origin: browser.location.origin})}})
  assert.equal(hook.dirty, false)

  hook.el.dispatchEvent(new Event("input"))
  hook.el.dispatchEvent(new Event("submit"))
  assert.equal(hook.dirty, false)
  hook.el.dataset = {unsaved: "true"}
  settingsGuard.updated.call(hook)
  assert.equal(hook.dirty, true)
  hook.el.dispatchEvent(new Event("submit"))
  hook.el.dataset.unsaved = "false"
  settingsGuard.updated.call(hook)
  assert.equal(hook.dirty, false)
  settingsGuard.destroyed.call(hook)
  hook.el.dispatchEvent(new Event("input"))
  assert.equal(hook.dirty, false)
  delete globalThis.window
})
