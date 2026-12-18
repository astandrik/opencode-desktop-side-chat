const ui = require("@opencode/ui")

async function askField(Dialog, field, title) {
    const body = [title, field.description].filter(Boolean).join("\n")
    const label = field.title || field.key
    const options = (field.options || []).map(o => ({ value: o.value, label: o.label, description: o.description || "" }))
    if (field.type === "boolean") {
        const answer = await Dialog.SelectAsync({ title: label, body, options: [
            { value: "yes", label: "Yes" }, { value: "no", label: "No" },
        ] })
        return answer == null ? null : answer === "yes"
    }
    if (field.type === "multiselect") {
        const choices = new Set(field.default || [])
        while (true) {
            const list = options.map((o, i) => ({ ...o, label: (choices.has(o.value) ? "✓ " : "") + o.label, value: String(i) }))
            if (field.custom) list.push({ value: "other", label: "Add custom answer…", description: "" })
            list.push({ value: "done", label: `Done (${choices.size})`, description: "" })
            const id = await Dialog.SelectAsync({ title: label, body, options: list })
            if (id == null) return null
            if (id === "done") return [...choices]
            const value = id === "other" ? await Dialog.PromptAsync({ title: label }) : options[Number(id)]?.value
            if (!value) continue
            if (choices.has(value)) choices.delete(value)
            else choices.add(value)
        }
    }
    if (options.length) {
        const list = options.map((o, i) => ({ ...o, value: String(i) }))
        if (field.custom) list.push({ value: "other", label: "Type an answer…", description: "" })
        const selected = await Dialog.SelectAsync({ title: label, body, options: list })
        if (selected == null) return null
        if (selected !== "other") return options[Number(selected)]?.value
    }
    const raw = await Dialog.PromptAsync({
        title: label, body, placeholder: field.placeholder, initial: field.default == null ? "" : String(field.default),
    })
    if (raw == null) return null
    if (field.type === "integer" || field.type === "number") {
        const n = Number(raw)
        if (!raw.trim() || !Number.isFinite(n) || (field.type === "integer" && !Number.isInteger(n))) throw new Error("Enter a valid number.")
        return n
    }
    return raw
}

function requests(ctx, env) {
    const Dialog = ctx.GetService("Dialog")
    const Tabs = ctx.GetService("Tabs")
    const { visible, perform, reload } = env
    const open = (state, id) => Tabs.Open({ server: state.server, sessionId: id, focus: true })

    // The host's standard confirmation body does not scroll. A long rule list
    // must not push the confirmation buttons outside the window.
    let review = null
    function finishReview(accepted) {
        const pending = review
        review = null
        pending?.resolve(accepted)
    }
    ctx.AddDialog({
        id: "settings-review", title: "Apply main chat settings?", size: "normal",
        onDismiss: () => finishReview(false),
        render: view => {
            if (!review) return null
            function decide(accepted) {
                finishReview(accepted)
                Dialog.Close()
            }
            return ui.col({ w: "full", pad: 16, gap: 14 }, [
                ui.text("Apply main chat settings?", { size: 15, weight: "semibold" }),
                ui.col({ w: "full", maxH: 280, scrollY: true }, [
                    ui.text(review.body, { w: "full", size: 13, lineHeight: 20, wrap: true, selectable: true }),
                ]),
                ui.row({ w: "full", justify: "end", gap: 8 }, [
                    ui.button({ key: "cancel-settings", text: "Cancel", variant: "ghost", onPress: view.Handler(() => decide(false)) }),
                    ui.button({ key: "apply-settings", text: "Apply to side chat", variant: "primary", onPress: view.Handler(() => decide(true)) }),
                ]),
            ])
        },
    })
    function confirmSettings(body) {
        if (review || Dialog.AnyOpen()) return Promise.resolve(false)
        return new Promise(resolve => {
            review = { body, resolve }
            Dialog.Open("settings-review")
        })
    }

    function decide(state, request, decision) {
        return perform(state, async api => {
            if (decision === "once") {
                const yes = await Dialog.ConfirmAsync({
                    title: `Allow ${request.action} once?`,
                    body: [request.message, ...request.resources].filter(Boolean).join("\n"),
                    confirmLabel: "Allow once", cancelLabel: "Cancel",
                })
                if (!yes || !visible(state)) return
            }
            const path = await api.target(request.sessionID)
            await api.request("POST", `${path}/permission/${api.encode(request.id)}/reply`, { decision })
            await reload(state, api)
        })
    }

    function respond(state, form, skip) {
        if (!skip && form.fields.some(field => field.type === "external" || field.hidden || field.when?.length)) {
            return open(state, form.sessionID)
        }
        return perform(state, async api => {
            const answers = []
            if (!skip) {
                for (const field of form.fields) {
                    if (!visible(state)) return
                    const value = await askField(Dialog, field, form.title)
                    if (value == null) return
                    if (value !== "" || field.required) answers.push([field.key, value])
                }
            }
            if (!visible(state)) return
            const path = await api.target(form.sessionID)
            const url = `${path}/form/${api.encode(form.id)}`
            if (skip) await api.request("DELETE", url)
            else await api.request("POST", url + "/reply", { answer: Object.fromEntries(answers) })
            await reload(state, api)
        })
    }

    function follow(state, worker) {
        return perform(state, async api => {
            const text = await Dialog.PromptAsync({ title: "Message worker", body: worker.title || worker.id, confirmLabel: "Send to worker" })
            if (!text?.trim() || !visible(state)) return
            if (/^(?:!|\/[\w-]+(?:\s|$))/.test(text.trim())) throw new Error("Direct shell and slash commands are disabled.")
            const path = await api.target(worker.id)
            await api.request("POST", path + "/prompt", { text })
            await reload(state, api)
        })
    }

    function render(view, state, actions) {
        const nodes = []
        const action = (text, fn) => ui.button({ key: text, text, size: "small", disabled: state.saving,
            onPress: view.Handler(() => actions.run(fn)) })
        const owner = id => state.workers.find(w => w.id === id)?.title || "Side chat"
        function card(key, title, info, controls) {
            nodes.push(ui.col({ key, w: "full", pad: 9, gap: 5, radius: 10, fill: "surface-1" }, [
                ui.text(title, { size: 13, weight: "medium", wrap: true }),
                !!info && ui.text(info, { size: 12, color: "text-weak", wrap: true, selectable: true }),
                ui.row({ gap: 5, wrap: true }, controls),
            ]))
        }
        for (const r of state.permissions) {
            card(r.id, `${owner(r.sessionID)} · ${r.action}`, [r.message, ...r.resources].filter(Boolean).join("\n"), [
                !state.difference && action("Reject", () => decide(state, r, "reject")),
                !state.difference && action("Allow once", () => decide(state, r, "once")),
                action("Open", () => open(state, r.sessionID)),
            ])
        }
        for (const form of state.forms) {
            card(form.id, `${owner(form.sessionID)} · ${form.title}`, form.fields.map(f => f.title).join(" · "), [
                !state.difference && action("Answer", () => respond(state, form, false)),
                !state.difference && action("Skip", () => respond(state, form, true)),
                action("Open form", () => open(state, form.sessionID)),
            ])
        }
        if (state.workers.length && !state.difference) {
            const count = state.workers.filter(w => w.running).length
            nodes.push(action(`${state.showWorkers ? "▾" : "▸"} Workers (${state.workers.length}) · ${count} running`, () => {
                state.showWorkers = !state.showWorkers
                env.refresh()
            }))
            if (state.showWorkers) for (const w of state.workers) {
                const status = w.running ? "Running" : w.outcome || "Idle"
                card(w.id, w.title || w.id, `${w.agent || "Worker"} · ${status} · $${(w.cost || 0).toFixed(3)}`, [
                    action("Open", () => open(state, w.id)), action("Follow up", () => follow(state, w)),
                    w.running && action("Stop worker", () => actions.stop(w.id)),
                ])
            }
        }
        if (!nodes.length) return null
        return ui.col({ key: "attention", w: "full", gap: 6, maxH: state.showWorkers ? 304 : 210, scrollY: true }, nodes)
    }
    return { render, confirmSettings }
}

module.exports = { requests, askField }
