const assert = require("node:assert/strict")
const { test } = require("node:test")
const { client } = require("../gui/api")

const ask = { action: "*", resource: "*", effect: "ask" }
const deny = { action: "edit", resource: "src/*", effect: "deny" }

function fixture() {
    const main = { id: "ses_main", location: { directory: "/demo" }, projectID: "demo",
        agent: "plan", permissions: [ask, deny] }
    const side = { ...main, id: "ses_side", agent: "build", permissions: [ask],
        time: { archived: 123 }, model: { id: "fixture", providerID: "test" },
        metadata: { desktopSideChatParent: main.id, desktopSideChatID: "tab" } }
    const f = { main, side, writes: [], live: false, active: {}, workers: [], inbox: [],
        permissions: [], forms: [], visible: true }
    const state = { parent: main.id, directory: "/demo", server: "local", chat: { key: "tab", id: side.id } }
    const server = {
        IsLive: () => true, CanWrite: () => true, EncodeUri: encodeURIComponent,
        RpcAsync: async (_, action) => {
            assert.equal(action, "get")
            return { ok: true, json: { output: { enabled: f.live } } }
        },
        RequestAsync: async (method, url, body) => {
            const ok = data => ({ ok: true, json: { data: structuredClone(data) } })
            if (method === "GET") {
                if (url === "/api/session/ses_main") return ok(main)
                if (url === "/api/session/ses_side") return ok(side)
                if (url.startsWith("/api/session/ses_side/message?")) return ok([{ id: "msg_prior", text: "Earlier reply" }])
                if (url === "/api/session/active") return ok(f.active)
                if (url.startsWith("/api/session?parentID=")) return ok(f.workers.filter(w => url.includes(`parentID=${w.parentID}&`)))
                if (url.endsWith("/inbox")) return ok(f.inbox)
                if (url.endsWith("/permission")) return ok(f.permissions.filter(r => url.includes(`/${r.sessionID}/`)))
                if (url.endsWith("/form")) return ok(f.forms.filter(r => url.includes(`/${r.sessionID}/`)))
            }
            f.writes.push({ method, url, body })
            if (f.fail === method) return { ok: false, status: 409 }
            if (method === "POST" && url === "/api/session/ses_side/agent") side.agent = body.agent
            else if (method === "PATCH" && url === "/api/session/ses_side") side.permissions = body.permissions
            else assert.fail("Unexpected session write")
            if (f.afterWrite) f.afterWrite()
            return ok(null)
        },
    }
    f.api = client(server, state, () => true)
    f.recover = (confirm = async () => true) => f.api.matchMain(confirm, () => f.visible)
    return f
}

test("reopening a linked chat can read its history while writes and workers stay blocked", async () => {
    const f = fixture()
    const link = await f.api.linked()
    assert.equal(link.side.id, f.side.id)
    assert.match(link.difference, /agent/i)
    assert.match(link.difference, /permission/i)
    assert.deepEqual(await f.api.history(link.side.id), [{ id: "msg_prior", text: "Earlier reply" }])
    await assert.rejects(f.api.verify(), /agent/i)
    await assert.rejects(f.api.target("ses_worker"), /permission/i)
    assert.deepEqual(f.writes, [])
})

test("a confirmed review changes only the side chat, keeping its identity, model and archive", async () => {
    const f = fixture()
    const main = structuredClone(f.main)
    const before = structuredClone(f.side)
    await f.recover(async review => {
        assert.match(review, /build/)
        assert.match(review, /plan/)
        assert.match(review, /edit/)
        assert.match(review, /src\/\*/)
        assert.match(review, /deny/)
        assert.deepEqual(f.writes, [])
        return true
    })
    assert.deepEqual(f.side, { ...before, agent: main.agent, permissions: main.permissions })
    assert.deepEqual(f.main, main)
    assert.equal(f.writes.length, 2)
    await f.api.verify()
    await f.recover(() => assert.fail("already aligned"))
    assert.equal(f.writes.length, 2)
})

test("permission order matters; empty and omitted rules are equivalent", async () => {
    const f = fixture()
    f.side.agent = f.main.agent
    f.side.permissions = [deny, ask]
    await assert.rejects(f.api.verify(), /permission/i)
    await f.recover()
    assert.deepEqual(f.writes, [{ method: "PATCH", url: "/api/session/ses_side", body: { permissions: [ask, deny] } }])
    delete f.main.permissions
    await f.recover()
    assert.deepEqual(f.side.permissions, [])
    await f.api.verify()
})

test("agent changes alone do not replace the permission list", async () => {
    const f = fixture()
    f.side.permissions = f.main.permissions
    await f.recover()
    assert.deepEqual(f.writes, [{ method: "POST", url: "/api/session/ses_side/agent", body: { agent: "plan" } }])
})

test("cancel, tab change, changed review, live history and pending work prevent writes", async () => {
    const cancelled = fixture()
    await cancelled.recover(async () => false)
    assert.deepEqual(cancelled.writes, [])
    for (const change of [
        f => { f.visible = false },
        f => { f.main.agent = "another" },
        f => { f.side.permissions = [] },
        f => { f.side.metadata.desktopSideChatID = "elsewhere" },
        f => { f.live = true },
        f => { f.active.ses_side = { type: "running" } },
        f => { f.workers = [{ id: "ses_w", parentID: f.side.id }]; f.active.ses_w = { type: "running" } },
        f => { f.inbox = [{ type: "user" }] },
        f => { f.permissions = [{ id: "per_waiting", sessionID: f.side.id }] },
        f => { f.forms = [{ id: "form_waiting", sessionID: f.side.id }] },
    ]) {
        const f = fixture()
        await assert.rejects(f.recover(async () => { change(f); return true }))
        assert.deepEqual(f.writes, [])
    }
})

test("a worker request arriving during review blocks applying new settings", async () => {
    const f = fixture()
    f.workers = [{ id: "ses_worker", parentID: f.side.id }]
    await assert.rejects(f.recover(async () => {
        f.forms.push({ id: "form_waiting", sessionID: "ses_worker" })
        return true
    }), /pending requests/)
    assert.deepEqual(f.writes, [])
})

test("a stale or foreign link cannot be used even for read-only recovery", async () => {
    for (const change of [{ parentID: "ses_other" }, { fork: {} }, { metadata: {} },
        { projectID: "other" }, { location: { directory: "/elsewhere" } }]) {
        const f = fixture()
        Object.assign(f.side, change)
        await assert.rejects(f.api.linked(), /linked/)
        await assert.rejects(f.recover(() => assert.fail("invalid link")), /linked/)
        assert.deepEqual(f.writes, [])
    }
})

test("changed settings between writes or a failed second write cannot authorize a send", async () => {
    const f = fixture()
    f.afterWrite = () => { f.main.permissions = [deny] }
    await assert.rejects(f.recover())
    assert.equal(f.writes.length, 1)
    await assert.rejects(f.api.verify())
    const partial = fixture()
    partial.fail = "PATCH"
    await assert.rejects(partial.recover())
    await assert.rejects(partial.api.verify())
    partial.fail = undefined
    await partial.recover()
    await partial.api.verify()
    assert.deepEqual(partial.writes.map(w => w.method), ["POST", "PATCH", "PATCH"])
})
