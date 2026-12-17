const { checkLink } = require("./context")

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
    async function verify() {
        const main = await request("GET", path(state.parent))
        if (!main?.agent || main.id !== state.parent || main.location?.directory !== state.directory ||
            main.metadata?.desktopSideChatParent) throw new Error("Open a main chat with an active agent first.")
        let side
        if (state.chat.id) {
            side = await request("GET", path(state.chat.id))
            if (side?.id !== state.chat.id) throw new Error("Side chat unavailable.")
            checkLink(main, side, state.chat.key)
        }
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
    // Workers never get a grant to read the main history. A worker action must follow
    // an actual parent chain back to this tab, even if a stale card is still visible.
    async function target(id) {
        const { side } = await verify()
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
    async function stop(id) {
        await target(id)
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
        request, encode, path, page, all, verify, target, access, descendants, stop,
        messages: id => request("GET", `${path(id)}/context`),
        history: async id => (await all(`${path(id)}/message`)).reverse(),
    }
}

module.exports = { client }
