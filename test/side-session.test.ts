import assert from "node:assert/strict"
import { test } from "node:test"
import type { OpenCodeClient, SessionCreateInput, SessionInfo } from "@opencode/client"
import { prepareSideSession } from "../src/side-session.ts"

const signal = new AbortController().signal
const model = { providerID: "work", id: "local" }
const input = { parentID: "main", chatID: "tab", model, firstQuestion: "Where is the retry handled?" }

function fixture(agent: string | undefined = "plan") {
  const permissions = [{ action: "edit", resource: "*", effect: "deny" as const }]
  const main = { id: "main", agent, permissions, projectID: "project", location: { directory: "/project" } } as SessionInfo
  const side = { ...main, id: "side", metadata: { desktopSideChatParent: "main", desktopSideChatID: "tab" } }
  const requests: SessionCreateInput[] = []
  const api = {
    async get({ sessionID }: { sessionID: string }) {
      if (sessionID === "main") return main
      if (sessionID === "side") return side
      throw new Error("Missing session")
    },
    async create(request: SessionCreateInput) { requests.push(request); return side },
  } satisfies Pick<OpenCodeClient["session"], "get" | "create">
  return { api, main, side, requests, permissions }
}

for (const agent of ["plan", "build", "custom-reviewer"]) {
  test(`side chat inherits ${agent} and its ordered session rules`, async () => {
    const { api, permissions, requests } = fixture(agent)
    const result = await prepareSideSession(api, input, signal)
    assert.equal(result.id, "side")
    assert.equal(requests.length, 1)
    assert.equal(requests[0].agent, agent)
    assert.deepEqual(requests[0].permissions, permissions)
    assert.equal(requests[0].title, "Where is the retry handled?")
    assert.equal(requests[0].parentID, undefined, "a side reply must not wake the main agent")
  })
}

test("a long or code-only first question still starts with an explicit local title", async () => {
  const { api, requests } = fixture()
  for (const firstQuestion of ["very long ".repeat(100), "```\nlet a = 1\n```", ""]) {
    await prepareSideSession(api, { ...input, firstQuestion }, signal)
    const title = requests.at(-1)?.title
    assert.ok(title && title.length <= 60 && !title.startsWith("New session -"))
  }
})

test("a resumed side chat cannot silently change agent, drop rules, or use another parent or tab", async () => {
  const { api, main, side, requests } = fixture()
  const resume = () => prepareSideSession(api, { ...input, existingID: "side" }, signal)
  assert.equal((await resume()).id, "side")
  main.agent = "build"
  await assert.rejects(resume, /agent|permissions/i)
  main.agent = side.agent
  main.permissions = [{ action: "shell", resource: "*", effect: "deny" }]
  await assert.rejects(resume, /permissions/i)
  main.permissions = side.permissions
  side.metadata.desktopSideChatParent = "unrelated"
  await assert.rejects(resume, /belong|linked/i)
  side.metadata.desktopSideChatParent = main.id
  side.metadata.desktopSideChatID = "another-tab"
  await assert.rejects(resume, /belong|linked/i)
  assert.deepEqual(requests, [])
})

test("an unknown parent agent blocks creation instead of falling back to Build", async () => {
  const { api, main, requests } = fixture()
  main.agent = undefined
  await assert.rejects(prepareSideSession(api, input, signal), /agent/i)
  assert.deepEqual(requests, [])
})
