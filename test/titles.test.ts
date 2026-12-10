import assert from "node:assert/strict"
import { test } from "node:test"
import type { SessionMessageAssistant, SessionMessageShell, SessionMessageUser } from "@opencode/client"
import { deriveLocalTitle, fallbackLocalTitle, firstNamingPrompt, isPlaceholderTitle, resolveSideChatTitle } from "../src/titles.ts"

const time = { created: 1 }
const assistant: SessionMessageAssistant = {
  type: "assistant", id: "a", time, agent: "build", model: { providerID: "test", id: "model" },
  content: [{ type: "text", text: "Assistant response" }],
}
const user: SessionMessageUser = { type: "user", id: "u", time, text: "  Fix the quote toolbar.  " }
const shell: SessionMessageShell = { type: "shell", id: "s", time, shellID: "shell", command: "echo hi", status: "exited" }
const nativeDefault = "New session - 2026-11-23T15:01:37.138Z"

test("recognizes default, legacy and native timestamped placeholders, but not real titles", () => {
  for (const title of [undefined, "", " \n ", "Side chat 1", " Side chat 2 · Main title ", "New session", nativeDefault, "Untitled", "Session"]) {
    assert.equal(isPlaceholderTitle(title), true, title)
  }
  for (const title of ["Fix quote toolbar", "Untitled film notes", "Side chat improvements", "New session - requirements"]) {
    assert.equal(isPlaceholderTitle(title), false, title)
  }
})

test("prefers a real server title, then a saved catalog title, then the placeholder or fallback", () => {
  const fallback = "Side chat"
  assert.equal(resolveSideChatTitle({ sessionTitle: " Fix unread badge ", catalogTitle: "Fix quote toolbar", fallback }), "Fix unread badge")
  assert.equal(resolveSideChatTitle({ sessionTitle: nativeDefault, catalogTitle: " Fix quote toolbar ", fallback }), "Fix quote toolbar")
  assert.equal(resolveSideChatTitle({ sessionTitle: "New session", catalogTitle: " Side chat 2 ", fallback }), "Side chat 2")
  assert.equal(resolveSideChatTitle({ sessionTitle: "Untitled", catalogTitle: " ", fallback }), fallback)
  assert.equal(resolveSideChatTitle({ fallback }), fallback)
})

test("uses the first substantive user or shell message in order, with legacy questions first", () => {
  const blank = { ...user, id: "blank", text: " \t " }
  assert.equal(firstNamingPrompt([assistant, blank, user, shell]), "Fix the quote toolbar.")
  assert.equal(firstNamingPrompt([assistant, blank, shell, user]), "$ echo hi")
  assert.equal(firstNamingPrompt([user, shell], [{ question: "  Original question  ", answer: "Original response" }]), "Original question")
  assert.equal(firstNamingPrompt([user], [{ question: " ", answer: "Original response" }]), "Fix the quote toolbar.")
  assert.equal(firstNamingPrompt([assistant, blank]), undefined)
  assert.equal(firstNamingPrompt([]), undefined)
})

test("derives shell titles locally, normalizing whitespace and bounding long commands", () => {
  assert.equal(deriveLocalTitle("  $ printf   'hi'  \n"), "$ printf 'hi'")
  const command = "$ find ./src -type f -name '*.ts' -not -path '*/node_modules/*' -print"
  const title = deriveLocalTitle(command)!
  assert.ok(title.length <= 60 && title.endsWith("…"))
  assert.ok(command.startsWith(`${title.slice(0, -1)} `))
  assert.equal(deriveLocalTitle(`$ ${"x".repeat(80)}`), `$ ${"x".repeat(57)}…`)
})

test("derives clean titles from concise requests and the question following a quoted selection or fenced code", () => {
  assert.equal(deriveLocalTitle('### - "Fix  unread state.";'), "Fix unread state")
  assert.equal(deriveLocalTitle("Fix the\nunread indicator."), "Fix the unread indicator")
  assert.equal(deriveLocalTitle("> Existing text.\n> More quoted context.\n\n---\n\nWhy does this fail?"), "Why does this fail?")
  assert.equal(deriveLocalTitle("```js\nreturn null\n```\nWhy does this return null?"), "Why does this return null?")
})

test("defers ambiguous, code-only, long, and multi-sentence prompts to the local fallback", () => {
  for (const source of ["", "Hi", "## Untitled.", "> A quoted selection", "```js\nreturn null\n```",
    "Example:\n```\nreturn null\n```", "x".repeat(61), "Review https://example.com", '{"title":"Fix it"}',
    "[1, 2, 3]", "TypeError: Unexpected input", "Error:", "at readConfig (input.js:1:1)",
    "Fix this issue. Include a regression test."]) {
    assert.equal(deriveLocalTitle(source), undefined, source)
  }
})

test("falls back to cleaned prompt text or a quoted selection, truncating at a word boundary", () => {
  const long = "Investigate why the side chat unread indicator misses background completions"
  assert.equal(fallbackLocalTitle(`> Ignore this quoted selection\n\n### ${long}`), "Investigate why the side chat unread indicator misses…")
  assert.equal(fallbackLocalTitle("> > \"A quoted selection.\""), "A quoted selection")
  assert.equal(fallbackLocalTitle("```js\nconst example = 1\n```\n\n- Explain the long example:"), "Explain the long example")
  assert.equal(fallbackLocalTitle("x".repeat(80)), `${"x".repeat(55)}…`)
  assert.equal(fallbackLocalTitle("> Side chat 2."), undefined)
  assert.equal(fallbackLocalTitle("```\ncode only\n```"), undefined)
})
