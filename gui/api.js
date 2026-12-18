const { checkLink, inspectLink, settingsOf } = require("./context")

function settingsReview(before, after) {
    const lines = ["Only this side chat will change. Its history and draft stay here. Nothing will be sent."]
    if (before.agent !== after.agent) {
        lines.push(`Agent: ${before.agent || "default"} → ${after.agent}. The new agent's own permissions will apply.`)
    }
    const describe = rule => rule ? `${rule.effect} ${JSON.stringify(rule.action)} on ${JSON.stringify(rule.resource)}` : "no rule"
    const changes = []
    for (let i = 0; i < Math.max(before.permissions.length, after.permissions.length); i++) {
        const a = before.permissions[i], b = after.permissions[i]
        if (JSON.stringify(a) !== JSON.stringify(b)) changes.push(`${i + 1}. ${describe(a)} → ${describe(b)}`)
    }
    if (changes.length) lines.push("Side chat permissions (current → proposed, in order):\n" + changes.join("\n"))
    return lines.join("\n\n")
}

// Each operation stays on the server, directory and parent where it started.
function client(Server, state, current) {
    const encode = text => Server.EncodeUri(text)
    const path = id => `/api/session/${encode(id)}`
    const options = { server: state.server, directory: state.directory, timeout: 45 }
    function guard() {
        if (!current(state) || !Server.IsLive() || !Server.CanWrite()) throw new Error("Chat unavailable.")
    }
    async function send(method, url, body = null) {
        guard()
        const res = await Server.RequestAsync(method, url, body, options)
        guard()
        if (!res.ok) {
            const route = url.split("?")[0].replace(/\/(ses_|msg_|per_|frm_)[^/]+/g, "/:id")
            const code = res.json?._tag
            const detail = typeof code === "string" && /^[A-Za-z.]{1,60}$/.test(code) ? ` · ${code}` : ""
            throw new Error(`OpenCode ${method} ${route}: ${res.status || "offline"}${detail}`)
        }
        return res.json
    }
    async function request(method, url, body = null) {
        return (await send(method, url, body))?.data
    }
    async function page(base, cursor = "", limit = 100) {
        const separator = base.includes("?") ? "&" : "?"
        const query = cursor ? `cursor=${encode(cursor)}` : "order=desc"
        const result = await send("GET", `${base}${separator}limit=${limit}&${query}`)
        if (!Array.isArray(result?.data)) throw new Error("Invalid page from OpenCode.")
        const next = result.cursor?.next || ""
        if (next && next === cursor) throw new Error("OpenCode returned a repeated cursor.")
        return { items: result.data, next }
    }
    async function all(base) {
        const items = []
        let next = ""
        do {
            const result = await page(base, next)
            items.push(...result.items)
            next = result.next
        } while (next)
        return items
    }
    async function pair() {
        const main = await request("GET", path(state.parent))
        if (!main?.agent || main.id !== state.parent || main.location?.directory !== state.directory ||
            main.metadata?.desktopSideChatParent) throw new Error("Open a main chat with an active agent first.")
        let side
        if (state.chat.id) {
            side = await request("GET", path(state.chat.id))
            if (side?.id !== state.chat.id) throw new Error("Side chat unavailable.")
        }
        return { main, side }
    }
    // Reading the user's transcript requires the exact link. Running the agent also
    // requires matching session settings, including the order of the rules.
    async function linked() {
        const { main, side } = await pair()
        if (!side) throw new Error("No linked conversation.")
        return { main, side, difference: inspectLink(main, side, state.chat.key) }
    }
    async function verify() {
        const { main, side } = await pair()
        if (side) checkLink(main, side, state.chat.key)
        return { main, side }
    }
    async function access(enabled = undefined) {
        guard()
        const input = { sessionID: state.chat.id, parentID: state.parent }
        if (enabled !== undefined) input.enabled = enabled
        const result = await Server.RpcAsync("opencode-desktop-side-chat", enabled === undefined ? "get" : "set", input, options)
        guard()
        const output = result.json?.output || result.json?.data?.output
        if (!result.ok || typeof output?.enabled !== "boolean") throw new Error("Live history controls are unavailable.")
        return output.enabled
    }
    async function descendants(root) {
        const seen = new Set([root])
        const children = []
        for (const id of seen) {
            const list = await all(`/api/session?parentID=${encode(id)}`)
            for (const child of list) {
                if (!child.id || seen.has(child.id) || child.parentID !== id || child.fork ||
                    child.id === state.parent || child.id === state.chat.id) continue
                seen.add(child.id)
                children.push(child)
            }
        }
        return children
    }
    async function pending(ids) {
        const permissions = [], forms = []
        for (const id of ids) {
            const base = path(id)
            const [p, f] = await Promise.all([request("GET", base + "/permission"), request("GET", base + "/form")])
            permissions.push(...p.filter(r => r.sessionID === id))
            forms.push(...f.filter(r => r.sessionID === id))
        }
        return { permissions, forms }
    }

    async function matchMain(confirm, visible) {
        const { main, side, difference } = await linked()
        if (!difference) return "unchanged"
        const before = settingsOf(side)
        const after = settingsOf(main)
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
        const assertVisible = () => {
            if (!visible()) throw new Error("The side tab changed. Review the settings again.")
        }
        assertVisible()
        if (!await confirm(settingsReview(before, after))) return "cancelled"

        async function recheck(expected) {
            assertVisible()
            const latest = await linked()
            if (latest.side.id !== side.id || latest.main.id !== main.id ||
                !same(settingsOf(latest.main), after) || !same(settingsOf(latest.side), expected)) {
                throw new Error("Settings changed during review. Check them again.")
            }
            assertVisible()
        }
        const target = path(side.id)
        async function beforeWrite(expected) {
            assertVisible()
            const workers = await descendants(side.id)
            const ids = [side.id, ...workers.map(w => w.id)]
            const [live, busy, inbox, needs] = await Promise.all([
                access(), request("GET", "/api/session/active"), request("GET", target + "/inbox"), pending(ids),
            ])
            if (live) throw new Error("Revoke live history before applying new settings.")
            if (ids.some(id => busy[id]) || needs.permissions.length || needs.forms.length ||
                inbox.some(i => i.type !== "synthetic" || !i.payload?.metadata?.desktopSideChatUpdate)) {
                throw new Error("Finish or stop the side chat and resolve pending requests before applying settings.")
            }
            await recheck(expected)
        }

        // The two OpenCode endpoints are independent. If the second fails, keep
        // sending blocked and let the next review show only the remaining change.
        if (before.agent !== after.agent) {
            await beforeWrite(before)
            assertVisible()
            await request("POST", target + "/agent", { agent: after.agent })
        }
        if (!same(before.permissions, after.permissions)) {
            await beforeWrite({ ...before, agent: after.agent })
            assertVisible()
            await request("PATCH", target, { permissions: after.permissions })
        }
        await recheck(after)
        return "updated"
    }

    // Workers never get a grant to read the main history. A worker action must follow
    // an actual parent chain back to this tab, even if a stale card is still visible.
    async function checkedTarget(id, { side }) {
        if (!side || !id) throw new Error("No linked conversation.")
        let currentID = id
        const seen = new Set()
        while (currentID !== side.id) {
            if (!currentID || currentID === state.parent || seen.has(currentID)) throw new Error("Worker is no longer linked.")
            seen.add(currentID)
            const worker = await request("GET", path(currentID))
            if (worker?.id !== currentID || worker.fork) throw new Error("Invalid worker.")
            currentID = worker.parentID
        }
        return path(id)
    }
    async function target(id) {
        return checkedTarget(id, await verify())
    }
    async function stop(id) {
        await checkedTarget(id, await linked())
        const interrupt = key => request("POST", `${path(key)}/interrupt?resume=false`)
        await interrupt(id)
        const keys = (await descendants(id)).map(w => w.id)
        for (const key of keys) await interrupt(key)
        // A child finishing can wake the parent. Drain the leaves first, then the root.
        for (const key of [...keys.reverse(), id]) {
            await interrupt(key)
            await request("POST", `/api/experimental/session/${encode(key)}/wait`)
        }
        const active = await request("GET", "/api/session/active")
        if ([id, ...keys].some(key => active?.[key])) throw new Error("Still stopping. Open the chat to check active workers.")
    }
    return {
        request, encode, path, page, all, verify, linked, matchMain, target, access, descendants, pending, stop,
        messages: id => request("GET", `${path(id)}/context`),
        history: async id => (await all(`${path(id)}/message`)).reverse(),
    }
}

module.exports = { client }
