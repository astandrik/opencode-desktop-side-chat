const ui = require("@opencode/ui")

function tokenCount(t) {
    return t ? t.input + t.output + t.reasoning + t.cache.read + t.cache.write : 0
}

function tokenDetails(t) {
    if (!t) return []
    return [`Input: ${t.input} · Output: ${t.output} · Reasoning: ${t.reasoning}`,
        `Cache: ${t.cache.read} read · ${t.cache.write} written`]
}

function usage(state, Models, I18n) {
    const last = [...state.messages].reverse().find(m => m.type === "assistant" && m.tokens && m.model)
    const own = state.side?.cost || 0
    const workers = state.workers.reduce((sum, w) => sum + (w.cost || 0), 0)
    const total = own + workers
    const parts = []
    const details = []
    if (last) {
        const n = tokenCount(last.tokens)
        const limit = Models.Get(last.model.providerID, last.model.id)?.contextLimit
        const ratio = limit ? `${Math.round(100 * n / limit)}%` : ""
        parts.push(ratio || `${I18n.Number(n)} tokens`)
        details.push(`Context: ${I18n.Number(n)}${limit ? ` / ${I18n.Number(limit)} · ${ratio}` : ""}`,
            ...tokenDetails(last.tokens))
    }
    if (state.side?.tokens) details.push(`Cumulative: ${I18n.Number(tokenCount(state.side.tokens))} tokens`)
    if (total || state.side?.cost === 0) {
        parts.push(`$${total.toFixed(2)}`)
        details.push(`Side chat: $${own.toFixed(4)} · Workers: $${workers.toFixed(4)}`)
    }
    return { label: parts.join(" · "), body: details.join("\n"), total }
}

function buildRows(messages) {
    const rows = []
    let start = 0, duration = 0, output = 0, measured = true
    const legacy = !messages.some(m => m.type === "idle")
    for (const msg of messages) {
        const time = msg.time || {}
        if (msg.type === "idle" || (msg.type === "user" && legacy)) {
            start = duration = output = 0
            measured = true
        }
        if (msg.type === "synthetic" && msg.metadata?.desktopSideChatUpdate) {
            rows.push({ id: msg.id, divider: "Main chat context updated", time: time.created })
        }
        if (msg.type === "compaction" && msg.status === "completed") {
            rows.push({ id: msg.id, divider: "Context compacted", time: time.created })
        }
        if (msg.type === "user") {
            start ||= time.created
            rows.push({ id: msg.id, msg, text: msg.text, parts: [], stats: [] })
        }
        if (msg.type !== "assistant") continue
        const stats = []
        const streamed = time.streamed - (time.firstToken ?? time.created)
        if (!(streamed >= 0)) measured = false
        else duration += streamed
        output += (msg.tokens?.output || 0) + (msg.tokens?.reasoning || 0)
        if (time.completed && start) stats.push(`${(Math.max(0, time.completed - start) / 1000).toFixed(1)} s`)
        if (measured && duration && output) stats.push(`${(1000 * output / duration).toFixed(1)} tok/s`)
        const text = msg.content.filter(p => p.type === "text").map(p => p.text).join("\n\n")
        const parts = msg.content.filter(p => p.type === "tool" || (p.type === "reasoning" && p.text))
        if (!text && !parts.length && !msg.error) continue
        rows.push({ id: msg.id, msg, text, parts, stats })
    }
    return rows
}

function detailText(msg, stats, I18n) {
    const info = [msg.type === "user" ? "You" : msg.agent || "Assistant"]
    if (msg.time?.created) info.push(I18n.Date(msg.time.created, "dateTime"))
    if (msg.model) info.push(`${msg.model.providerID}/${msg.model.id}`, `Effort: ${msg.model.variant || "Default"}`)
    info.push(...stats, ...tokenDetails(msg.tokens))
    if (msg.cost != null) info.push(`Cost: $${msg.cost.toFixed(5)}`)
    if (msg.files?.length) info.push(`Attachments: ${msg.files.map(f => f.name || f.mime).join(", ")}`)
    return info.join("\n")
}

function partText(part) {
    if (part.type === "reasoning") return part.text
    const s = part.state
    const result = (s.content || []).map(p => p.type === "text" ? p.text : `[${p.name || p.mime || p.type}]`).join("\n")
    return [
        `Input\n${JSON.stringify(s.input || {}, null, 2)}`,
        result && `Output\n${result}`,
        s.error?.message && `Error\n${s.error.message}`,
    ].filter(Boolean).join("\n\n").replace(/(?:data|blob):[^\s"'<>]+/gi, "[attachment]")
}

function timeline(ctx, view, state, refresh, quote, earlier) {
    const System = ctx.GetService("System")
    const Dialog = ctx.GetService("Dialog")
    const I18n = ctx.GetService("I18n")
    function button(text, fn, key, props = {}) {
        return ui.button({ key, text, size: "small", variant: "ghost", onPress: view.Handler(fn), ...props })
    }
    function toggle(key) {
        if (state.expanded.has(key)) state.expanded.delete(key)
        else state.expanded.add(key)
        refresh()
    }
    function execution(row) {
        const open = state.expanded.has(row.id)
        const tools = row.parts.filter(p => p.type === "tool")
        const label = tools.length ? `${tools.length} tool ${tools.length === 1 ? "call" : "calls"} · ${tools[tools.length-1].name}` : "Thinking"
        const nodes = [button(`${open ? "▾" : "▸"} ${label}`, () => toggle(row.id), "toggle")]
        if (open) row.parts.forEach((part, i) => {
            const key = row.id + ":" + i
            const expanded = state.expanded.has(key)
            const name = part.type === "tool" ? `${part.name} · ${part.state.status}` : "Thinking"
            nodes.push(button(`${expanded ? "▾" : "▸"} ${name}`, () => toggle(key), key))
            if (expanded) {
                const text = partText(part)
                const limit = state.expanded.has(key + ":full") ? text.length : 6000
                nodes.push(ui.text(text.slice(0, limit), {
                    key: key + ":body", w: "full", wrap: true, selectable: true, mono: true, size: 12, color: "text-weak",
                }))
                if (text.length > limit) nodes.push(button("Show all", () => toggle(key + ":full"), key + ":more"))
            }
        })
        return ui.col({ key: "execution", w: "full", gap: 4, align: "start" }, nodes)
    }
    function render(row) {
        if (row.divider) return ui.text(`${row.divider}${row.time ? " · " + I18n.Date(row.time, "time") : ""}`,
            { key: row.id, color: "text-weak", size: 11, py: 6 })
        const { msg, text, stats } = row
        const user = msg.type === "user"
        const contents = []
        if (row.parts.length) contents.push(execution(row))
        for (const [i, file] of (msg.files || []).entries()) {
            if (file.data && /^image\/(png|jpeg|gif|webp)$/.test(file.mime)) {
                contents.push(ui.image({ key: `image-${i}`, src: `data:${file.mime};base64,${file.data}`, w: 160, h: 96, fit: "contain", radius: 8 }))
            }
            contents.push(ui.text(file.name || file.mime || "Attachment", { key: `file-${i}`, color: "text-weak", size: 12, truncate: true }))
        }
        if (text) contents.push(user ? ui.col({ key: "body", pad: 10, radius: 12, fill: "surface-1", w: "full" },
            [ui.text(text, { wrap: true, selectable: true, size: 13 })])
            : ui.markdown({ key: "body", source: text, w: "full", selectable: true, size: 13, streaming: !msg.time?.completed }))
        if (msg.error) contents.push(ui.text(msg.error.message || "The response failed.", { key: "error", color: "status-danger", wrap: true }))
        contents.push(ui.row({ key: "actions", w: "full", align: "center", gap: 3, wrap: true }, [
            ui.text(user ? "You" : stats.join(" · ") || msg.agent || "Assistant", { size: 11, color: "text-weak", grow: 1 }),
            !!text && button("Copy", () => { System.CopyText(text); ctx.GetService("Toast").Success("Copied") }, "copy"),
            !!text && button("Quote", () => quote(text), "quote"),
            button("Details", () => Dialog.AlertAsync({ title: "Message details", body: detailText(msg, stats, I18n) }), "details"),
        ]))
        return ui.col({ key: row.id, gap: 4, w: "full" }, contents)
    }
    const nodes = []
    if (state.older) nodes.push(button("Load earlier messages", earlier, "earlier", { disabled: state.saving }))
    if (!state.rows.length && !state.saving) nodes.push(ui.text("The first question includes a short excerpt of the main conversation. Share draft inserts the transcript for review.",
        { key: "intro", color: "text-weak", size: 13, wrap: true }))
    for (const row of state.rows) nodes.push(render(row))
    if (state.pendingUpdate) nodes.push(ui.text("Main chat update queued", { key: "update", color: "text-weak", size: 11 }))
    if (state.busy) nodes.push(ui.text("Working…", { key: "busy", color: "text-weak", size: 12 }))
    return ui.col({ key: `transcript-${state.chat.key}`, grow: 1, shrink: true, w: "full", scrollY: true,
        stickBottom: true, gap: 14, px: 4 }, nodes)
}

module.exports = { usage, buildRows, timeline, detailText, partText }
