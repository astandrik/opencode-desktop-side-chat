const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const context = require("./context")
const { client } = require("./api")
const { composer, payload } = require("./composer")
const { requests } = require("./requests")
const { timeline, buildRows, usage } = require("./timeline")

module.exports = plugin.defineWindow(ctx => {
    const Server = ctx.GetService("Server")
    const Sessions = ctx.GetService("Sessions")
    const Layout = ctx.GetService("Layout")
    const Dialog = ctx.GetService("Dialog")
    const Toast = ctx.GetService("Toast")
    const Composer = ctx.GetService("Composer")
    const Models = ctx.GetService("Models")
    const Tabs = ctx.GetService("Tabs")
    const System = ctx.GetService("System")
    const I18n = ctx.GetService("I18n")
    const Store = ctx.GetService("Store")
    const threads = Store.SessionValue("threads", { selected: "", chats: [] })
    const settings = Store.Value("preferences", { servers: {} })
    const changed = ctx.CreateSignal()
    const refresh = () => changed.Fire()
    const states = new Map()
    const parents = new Map()
    let active = null
    let focused = true

    const prefs = state => settings.Get().servers[state.server] || {}
    function changePrefs(state, patch) {
        const servers = settings.Get().servers
        settings.Set({ servers: { ...servers, [state.server]: { ...prefs(state), ...patch } } })
        refresh()
    }
    const keyOf = (server, id, key) => `${server}\n${id}\n${key}`
    function current(state) {
        const s = Sessions.Routed()
        return state && s && s.id === state.parent && s.serverId === state.server &&
            s.directory === state.directory && states.get(state.key) === state
    }
    function visible(state) {
        return current(state) && state === active && Layout.PanelState(state.chat.key, state.parent) === "visible"
    }
    function save(state) {
        if (!current(state)) return
        const saved = threads.Get(state.parent)
        const chats = saved.chats.filter(c => c.key !== state.chat.key)
        threads.Set(state.parent, { selected: state === active ? state.chat.key : saved.selected, chats: [state.chat, ...chats] })
        refresh()
    }
    const apiFor = state => client(Server, state, current)
    const draft = composer(ctx, { visible, save, refresh, apiFor, prefs, changePrefs })
    const controls = requests(ctx, { visible, perform, reload, refresh })

    function report(state, error) {
        if (current(state)) {
            if (error?.name === "SideChatSettingsChanged") {
                state.difference = error.message
                state.error = ""
                schedule(state)
            } else state.error = error?.message || "Side chat unavailable."
            refresh()
        }
    }

    async function perform(state, job) {
        if (!current(state) || state.saving) return
        state.saving = true
        state.error = ""
        state.readVersion++
        refresh()
        try {
            await job(apiFor(state))
        } catch (e) {
            report(state, e)
        } finally {
            state.saving = false
            refresh()
        }
    }

    function setMessages(state, messages) {
        state.messages = messages
        state.rows = buildRows(messages)
        state.timelineVersion++
        refresh()
    }

    async function recent(state, api, version) {
        const page = await api.page(api.path(state.chat.id) + "/message", "", 60)
        if (version !== state.readVersion) return
        const latest = page.items.reverse()
        const boundary = latest.length ? state.messages.findIndex(m => m.id === latest[0].id) : -1
        if (boundary < 0 || !page.next) state.older = page.next
        const before = boundary > 0 && page.next ? state.messages.slice(0, boundary) : []
        setMessages(state, before.concat(latest))
        if (state.pendingUpdate && latest.some(m => m.id === state.pendingUpdate)) state.pendingUpdate = ""
    }

    function earlier(state) {
        return perform(state, async api => {
            await api.linked()
            const page = await api.page(api.path(state.chat.id) + "/message", state.older, 60)
            const seen = new Set(state.messages.map(m => m.id))
            state.older = page.next
            setMessages(state, page.items.reverse().filter(m => !seen.has(m.id)).concat(state.messages))
        })
    }

    async function reload(state, api) {
        if (!state.chat.id) return
        const version = ++state.readVersion
        const { side, difference } = await api.linked()
        if (version !== state.readVersion) return
        state.difference = difference
        if (difference) {
            state.propose = false
            state.proposal = ""
            state.suggestVersion++
        }
        refresh()
        const [workers, live] = await Promise.all([
            api.descendants(side.id), api.access().catch(() => null),
        ])
        const ids = [side.id, ...workers.map(w => w.id)]
        const [busy, needs] = await Promise.all([
            api.request("GET", "/api/session/active"), api.pending(ids),
            recent(state, api, version),
        ])
        if (version !== state.readVersion) return
        state.side = side
        state.access = live
        state.workers = workers.map(w => ({ ...w, running: Boolean(busy[w.id]) }))
        state.permissions = needs.permissions
        state.forms = needs.forms
        state.running = new Set(ids.filter(id => busy[id]))
        state.busy = state.running.size > 0
        state.error = ""
        for (const id of ids) parents.set(`${state.server}:${id}`, state)
        refresh()
        if (!difference && state.propose && !state.busy && !state.permissions.length && !state.forms.length && visible(state)) {
            state.propose = false
            if (prefs(state).followups) task.spawn(() => draft.suggest(state, false).catch(e => report(state, e)))
        }
    }

    // Stream events coalesce into one read of the visible transcript. Refresh the
    // worker tree, access grants and requests only at lifecycle boundaries.
    function schedule(state, full = true) {
        if (!state.chat.id || !visible(state)) return
        state.fullRead ||= full
        if (state.scheduled) return
        state.scheduled = true
        task.delay(full ? 0.12 : 0.55, async () => {
            state.scheduled = false
            if (!visible(state)) return
            if (state.saving || state.reading) return schedule(state, state.fullRead)
            state.reading = true
            const all = state.fullRead
            state.fullRead = false
            try {
                if (all) await reload(state, apiFor(state))
                else await recent(state, apiFor(state), ++state.readVersion)
            } catch (e) {
                report(state, e)
            } finally {
                state.reading = false
            }
        })
    }

    function createState(s, chat) {
        const key = keyOf(s.serverId, s.id, chat.key)
        const editor = ctx.CreateEditor(chat.draft || "")
        // Editors survive a hot reload by creation order, while threads are keyed by identity.
        if (editor.Text() !== (chat.draft || "")) editor.SetText(chat.draft || "")
        const state = {
            key, parent: s.id, server: s.serverId, directory: s.directory, editor,
            chat: { ...chat, draft: chat.draft || "", items: [...(chat.items || [])] },
            messages: [], rows: [], workers: [], permissions: [], forms: [], expanded: new Set(), running: new Set(),
            choices: [], index: 0, searchVersion: 0, suggestVersion: 0, readVersion: 0, timelineVersion: 0,
            busy: false, saving: false, unread: false, error: "", difference: "", access: null, visit: 0,
        }
        states.set(key, state)
        if (chat.id) parents.set(`${s.serverId}:${chat.id}`, state)
        editor.Changed.Connect(text => {
            if (!current(state) || text !== editor.Text()) return
            state.chat.draft = text
            state.proposal = ""
            state.suggestVersion++
            draft.search(state, text)
            save(state)
        })
        editor.KeyPressed.Connect(name => {
            if (!visible(state)) return
            if (state.proposal && !editor.Text()) {
                if (name === "ArrowUp") draft.acceptProposal(state)
                if (name === "Escape") { state.proposal = ""; refresh() }
                return
            }
            if (!state.choices.length) return
            const n = Math.min(5, state.choices.length)
            if (name === "Escape") state.choices = []
            else state.index = (state.index + (name === "ArrowUp" ? n - 1 : 1)) % n
            refresh()
        })
        editor.FocusChanged.Connect(refresh)
        editor.Submitted.Connect(() => {
            if (!visible(state)) return
            if (state.choices.length) draft.accept(state, state.choices[state.index], editor.Text())
            else task.spawn(() => send(state))
        })
        return state
    }

    function activate(s, chat, focus) {
        if (!s || !chat) return
        const key = keyOf(s.serverId, s.id, chat.key)
        let state = states.get(key)
        if (!state || state.directory !== s.directory) state = createState(s, chat)
        if (active !== state) state.visit++
        active = state
        state.unread = false
        save(state)
        task.defer(() => {
            if (!visible(state)) return
            if (focus) state.editor.Focus()
            schedule(state)
        })
        return state
    }
    function open(fresh, existing = null) {
        const s = Sessions.Routed()
        if (!s?.id) return
        const saved = threads.Get(s.id)
        const chat = existing || (!fresh && saved.chats.find(c => c.key === saved.selected)) ||
            { key: System.RandomId(), title: "New side chat", draft: "" }
        const state = activate(s, chat, true)
        Layout.OpenPanel("main", { sessionId: s.id, instance: chat.key })
        return state
    }

    async function chooseChat(state) {
        const choices = [...threads.Get(state.parent).chats]
        const api = apiFor(state)
        let cursor = ""
        // Recover archived conversations on demand; keep the server association and original tab id.
        do {
            if (Server.IsLive()) {
                const page = await api.page(`/api/session?archived=true&directory=${api.encode(state.directory)}`, cursor)
                cursor = page.next
                for (const side of page.items) {
                    if (side.metadata?.desktopSideChatParent !== state.parent || !side.metadata.desktopSideChatID ||
                        side.location?.directory !== state.directory || side.parentID || side.fork ||
                        choices.some(c => c.id === side.id || c.key === side.metadata.desktopSideChatID)) continue
                    choices.push({ key: side.metadata.desktopSideChatID, id: side.id, title: side.title || "Side chat", ready: true })
                }
            }
            if (!visible(state)) return
            const options = choices.map(c => {
                const cache = states.get(keyOf(state.server, state.parent, c.key))
                const status = cache?.busy ? "Working" : cache?.unread ? "Unread" : ""
                return { value: c.key, label: c.title, description: status || (c.id ? "Conversation" : "Draft") }
            })
            if (cursor) options.push({ value: "!more", label: "Load older chats…", description: "" })
            const selected = await Dialog.SelectAsync({ title: "Side chats", value: state.chat.key, options })
            if (!visible(state) || !selected) return
            if (selected === "!more") continue
            const chat = choices.find(c => c.key === selected)
            if (chat) open(false, chat)
            return
        } while (cursor)
    }

    async function prepare(state, api, model, text) {
        const chat = state.chat
        const { main, side } = await api.verify()
        if (!side) {
            const title = text.replace(/```[\s\S]*?```/g, "").replace(/^>.*$/gm, "").replace(/\s+/g, " ").trim().slice(0, 60) || "Side chat"
            const created = await api.request("POST", "/api/session", {
                location: main.location, model, agent: main.agent, permissions: main.permissions || [],
                title, metadata: { desktopSideChatParent: main.id, desktopSideChatID: chat.key },
            })
            context.checkLink(main, created, chat.key)
            chat.id = created.id
            chat.title = title
            chat.model = model
            state.side = created
            parents.set(`${state.server}:${chat.id}`, state)
            save(state)
        }
        const path = api.path(chat.id)
        const needsSetup = !chat.ready
        if (needsSetup) {
            await api.request("PATCH", path, { archived: true })
            const snapshot = await context.overview(api, main, null)
            await api.request("PUT", `/api/experimental/session/${api.encode(chat.id)}/instructions/entries/desktop-side-chat-context`,
                { value: snapshot.context })
            chat.cursor = snapshot.cursor
            chat.ready = true
            state.access = false
            save(state)
        }
        const switchModel = side && (side.model?.id !== model.id || side.model?.providerID !== model.providerID ||
            side.model?.variant !== model.variant)
        if (switchModel) await api.request("POST", path + "/model", { model })
        if (needsSetup || switchModel) await api.verify()
        return path
    }

    async function send(state) {
        if (!visible(state) || state.busy || state.saving || state.difference) return
        const { editor, chat } = state
        const text = editor.Text()
        const items = [...chat.items]
        if (!text.trim() && !items.length) return
        if (text.trim() === "/suggest-next") {
            editor.SetText("")
            return draft.suggest(state, true).catch(e => report(state, e))
        }
        if (/^(?:!|\/[\w-]+(?:\s|$))/.test(text.trim())) {
            Toast.Error("Side Chat", "Direct shell and slash commands are disabled here.")
            return
        }
        return perform(state, async api => {
            const model = draft.model(state)
            if (!model?.id || !model.providerID) throw new Error("Select a model first.")
            const input = payload(text, items, state.directory, api.encode)
            const path = await prepare(state, api, model, input.text)
            const queued = await api.request("POST", path + "/prompt", input)
            state.busy = true
            state.proposal = ""
            state.suggestVersion++
            state.rows.push({ id: queued?.id || System.RandomId(), msg: { type: "user", files: input.files },
                text: input.text, parts: [], stats: [] })
            state.timelineVersion++
            if (text === editor.Text()) {
                chat.draft = ""
                editor.SetText("")
            }
            chat.items = chat.items.filter(i => !items.includes(i))
            draft.remember(state, model)
            save(state)
            schedule(state)
            await api.request("PATCH", path, { archived: true })
        })
    }

    function update(state) {
        return perform(state, async api => {
            const { main } = await api.verify()
            const { cursor, context: delta, reset } = await context.overview(api, main, state.chat.cursor)
            if (!delta.main.length && !reset) return Toast.Info("Already up to date")
            await api.verify()
            const queued = await api.request("POST", api.path(state.chat.id) + "/synthetic", {
                text: `Main chat update:\n${JSON.stringify(delta)}`, description: "Main chat context updated",
                metadata: { desktopSideChatUpdate: true }, resume: false,
            })
            state.pendingUpdate = queued?.id
            state.chat.cursor = cursor
            save(state)
            Toast.Success("Main chat context updated")
        })
    }
    function share(state) {
        return perform(state, async api => {
            await api.linked()
            const text = context.share(await api.history(state.chat.id))
            if (!visible(state) || !text || !Composer.Quotable()) throw new Error("Cannot insert into the main draft.")
            Composer.InsertText((Composer.Text() ? "\n\n" : "") + text + "\n\n")
            Composer.Focus()
        })
    }
    function toggleAccess(state) {
        return perform(state, async api => {
            const enabled = await api.access()
            if (!enabled) {
                await api.verify()
                const yes = await Dialog.ConfirmAsync({
                    title: "Allow live history for this side chat?",
                    body: "This side agent can read full messages, tool arguments and results in the main chat and its subagents. Revoking stops further reads. Previously shared text stays in the chat.",
                    confirmLabel: "Allow live history", cancelLabel: "Cancel",
                })
                if (!yes || !visible(state)) return
                await api.verify()
            }
            state.access = await api.access(!enabled)
        })
    }

    function matchMain(state) {
        return perform(state, async api => {
            const visit = state.visit
            const here = () => visible(state) && state.visit === visit
            let result
            try {
                result = await api.matchMain(controls.confirmSettings, here)
            } catch (error) {
                if (!here()) return
                await reload(state, api)
                throw error
            }
            if (!here() || result === "cancelled") return
            await reload(state, api)
            if (here() && !state.difference) Toast.Success("Side chat ready", "Your draft has not been sent.")
        })
    }

    function onEvent(event) {
        const data = event.data?.data || event.data
        if (!data) return
        const id = data.sessionID || data.form?.sessionID
        const server = event.serverId || Sessions.Routed()?.serverId
        if (event.type === "session.agent.selected" || event.type === "session.permissions") {
            if (active?.server === server && id && (id === active.parent || id === active.chat.id)) schedule(active)
            return
        }
        const owner = event.type === "session.created" ? data.parentID : id
        const state = parents.get(`${server}:${owner}`)
        if (!state) return
        if (event.type === "session.created" && id) parents.set(`${server}:${id}`, state)
        if (event.type.startsWith("session.text.") || event.type === "session.tool.called" || event.type === "session.step.ended") {
            if (id === state.chat.id) schedule(state, false)
            return
        }
        if (event.type === "session.execution.started") {
            state.running.add(id)
            state.busy = true
            state.proposal = ""
            state.suggestVersion++
        }
        if (event.type === "session.execution.succeeded" || event.type === "session.execution.interrupted" ||
            event.type === "session.execution.failed") {
            state.running.delete(id)
            state.busy = state.running.size > 0
            if (id === state.chat.id) {
                state.propose = event.type === "session.execution.succeeded"
            }
            if (!focused || !visible(state)) state.unread = true
        }
        if (event.type === "permission.asked" || event.type === "form.created") {
            state.unread = true
            Toast.Info("Side Chat needs input", "Open the side chat to review the request.")
        }
        refresh()
        schedule(state)
    }
    for (const name of ["session.text.", "session.execution.", "session.step.ended", "session.tool.called",
        "session.created", "session.agent.selected", "session.permissions", "permission.asked", "permission.replied",
        "form.created", "form.replied", "form.cancelled"]) {
        Server.OnEvent(name, { server: "*" }).Connect(onEvent)
    }
    Sessions.RoutedChanged.Connect(() => {
        if (!current(active)) active = null
        refresh()
    })
    Server.Connected.Connect(() => { if (visible(active)) schedule(active) })
    ctx.FocusChanged.Connect(value => {
        focused = value
        if (focused && visible(active)) {
            active.unread = false
            schedule(active)
            refresh()
        }
    })

    function ask(text) {
        if (!text?.trim()) return
        const state = open(true)
        if (state) task.defer(() => draft.quote(state, text).catch(e => report(state, e)))
    }
    ctx.AddCommand({
        id: "open", title: "Open side chat", section: "session", requiresSession: true,
        slash: { name: "sidechat" }, run: () => { open(false) },
    })
    ctx.AddCommand({
        id: "new", title: "New side chat", section: "session", requiresSession: true,
        slash: { name: "sidechat-new" }, run: () => { open(true) },
    })
    ctx.AddCommand({
        id: "ask", title: "Ask in Side Chat", section: "session", requiresSession: true, bind: "mod+alt+s",
        run: async () => {
            const session = Sessions.Routed()
            if (!session?.id) return
            const turns = ctx.GetService("Timeline").Turns(session.id).filter(t => t.text).reverse()
            const value = await Dialog.SelectAsync({ title: "Quote a message", options: turns.map((t, i) => ({
                value: String(i), label: t.text.replace(/\s+/g, " ").slice(0, 42), description: t.role,
            })) })
            if (value != null && Sessions.Routed()?.id === session.id && Sessions.Routed()?.serverId === session.serverId) {
                ask(turns[Number(value)]?.text)
            }
        },
    })
    ctx.AddMenuItem({ id: "new", menu: "session.panel", title: "New side chat", icon: "comment", run: () => { open(true) } })
    ctx.AddMenuItem({
        id: "ask", menu: "session.message", title: "Ask in Side Chat",
        when: (_, message) => Boolean(message?.text && message.sessionId === Sessions.Routed()?.id),
        run: (_, message) => { if (message?.sessionId === Sessions.Routed()?.id) ask(message?.text) },
    })

    ctx.AddSlot({
        id: "status", at: "session.header",
        render: (view, props) => {
            const s = Sessions.Routed()
            if (!s || s.id !== props.sessionId) return null
            const parent = parents.get(`${s.serverId}:${s.id}`)
            if (parent) return ui.button({ text: "Back to Side Chat", size: "small", variant: "ghost",
                onPress: view.Handler(() => {
                    Tabs.Open({ server: s.serverId, sessionId: parent.parent, focus: true })
                    task.defer(() => { if (current(parent)) open(false, parent.chat) })
                }) })
            let cost = 0, busy = 0, unread = 0, count = 0
            for (const state of states.values()) {
                if (state.parent !== s.id || state.server !== s.serverId) continue
                count++
                if (state.busy) busy++
                if (state.unread) unread++
                cost += (state.side?.cost || 0) + state.workers.reduce((sum, w) => sum + (w.cost || 0), 0)
            }
            if (!count) return null
            const label = [busy ? `${busy} working` : "Side Chat", unread && `● ${unread}`, cost > 0 && `+$${cost.toFixed(2)}`].filter(Boolean).join(" · ")
            return ui.button({ text: label, size: "small", variant: "ghost",
                help: `Main + loaded side chats: $${((s.cost || 0) + cost).toFixed(4)}`, onPress: view.Handler(() => { open(false) }) })
        },
    })

    function panel(view, props) {
        const s = Sessions.Routed()
        if (!s || props.sessionId !== s.id) return null
        const state = states.get(keyOf(s.serverId, s.id, props.instance))
        if (!state || props.active && active !== state) {
            if (props.active) task.defer(() => focus(props))
            return ui.button({ text: "Open side chat", onPress: view.Handler(() => { open(false) }) })
        }
        // The native field also changes on blur and selection. Reusing the focused
        // frame here would take the keyboard back from the main composer.
        return view.Memo(`panel-${state.key}`, `${changed.Version()}:${state.editor.Version()}:${props.width}`, () => {
            const chat = state.chat
            const locked = state.saving
            const busy = state.busy || locked
            const different = Boolean(state.difference)
            const pending = state.permissions.length || state.forms.length
            const info = usage(state, Models, I18n)
            function run(fn) {
                if (!visible(state)) return
                task.spawn(async () => {
                    try { await fn() } catch (e) { report(state, e) }
                })
            }
            const actions = {
                run, send: () => send(state),
                stop: (id = chat.id) => perform(state, async api => { await api.stop(id); await reload(state, api) }),
            }
            function action(text, fn, disabled = false, help = "") {
                return ui.button({ key: text, text, size: "small", variant: "ghost", help,
                    disabled: disabled || locked, onPress: view.Handler(() => run(fn)) })
            }
            return ui.col({ key: "main", w: "full", h: "full", pad: 12, gap: 8 }, [
                ui.row({ key: "head", w: "full", align: "center", gap: 3, wrap: true }, [
                    action("Chats", () => chooseChat(state)), action("+ New", () => { open(true) }),
                    !!info.label && action(info.label, () => Dialog.AlertAsync({ title: "Side chat usage", body: info.body }), false, info.body),
                    ui.spacer(),
                    !!chat.id && action("Open chat", () => Tabs.Open({ server: state.server, sessionId: chat.id, focus: true })),
                ]),
                !!chat.id && ui.row({ key: "actions", w: "full", gap: 2, wrap: true }, [
                    action("Update from main", () => update(state), busy || different),
                    action("Share draft", () => share(state), busy, "Insert into the main draft without sending"),
                    action(state.access ? "Revoke live history" : "Allow live history", () => toggleAccess(state), (state.busy || different) && !state.access),
                ]),
                ui.divider({ key: "divider" }),
                view.Memo(`history-${state.key}`, `${state.timelineVersion}:${state.pendingUpdate}:${state.saving}:${state.busy}:${props.width}`,
                    () => timeline(ctx, view, state, () => { state.timelineVersion++; refresh() },
                        text => run(() => draft.quote(state, text)), () => run(() => earlier(state)))),
                controls.render(view, state, actions),
                different && ui.col({ key: "settings-changed", w: "full", gap: 7, pad: 10, radius: 8, fill: "surface-1" }, [
                    ui.text(state.difference, { size: 13, weight: "medium", wrap: true }),
                    ui.text(state.access ? "Revoke live history before changing settings." :
                        state.busy || pending ? "Open the pending requests or stop the run first." :
                        "Review the main chat settings to continue here. Your draft will be kept.",
                    { size: 12, color: "text-weak", wrap: true }),
                    ui.row({ gap: 6, wrap: true }, [
                        ui.button({ key: "sync-settings", text: "Review settings", size: "small", variant: "primary",
                            disabled: Boolean(busy || pending || state.access), onPress: view.Handler(() => run(() => matchMain(state))) }),
                        action("Recheck", () => schedule(state)),
                    ]),
                ]),
                !!state.error && ui.row({ key: "error", w: "full", align: "center" }, [
                    ui.text(state.error, { grow: 1, shrink: true, color: "status-danger", wrap: true, size: 12 }),
                    !!chat.id && action("Retry", () => schedule(state)),
                ]),
                !!chat.id && !different && ui.row({ key: "followups", gap: 6, align: "center" }, [
                    action("Suggest next", () => draft.suggest(state, true), busy || !!state.suggesting || !!state.editor.Text()),
                    ui.text("Auto", { size: 11, color: "text-weak" }),
                    ui.switch({ key: "auto-side", checked: !!prefs(state).followups, label: "Suggest after replies in side chats",
                        help: "Extra model request after replies in the visible side chat",
                        onChange: view.Handler(e => changePrefs(state, { followups: e.checked === true })) }),
                ]),
                draft.render(view, state, actions),
            ])
        })
    }

    function focus(props) {
        const s = Sessions.Routed()
        if (!s || s.id !== props.sessionId) return
        const saved = threads.Get(s.id)
        const chat = saved.chats.find(c => c.key === props.instance)
        if (chat) activate(s, chat, !props.restored)
    }
    ctx.AddPanel({
        id: "main", title: "Side Chat", icon: "comment", width: 460, launcher: false,
        list: (id, openTabs) => {
            const saved = threads.Get(id)
            const server = Sessions.Routed()?.serverId
            return openTabs.flatMap(key => {
                const chat = saved.chats.find(c => c.key === key)
                if (!chat) return []
                const state = states.get(keyOf(server, id, key))
                const prefix = state?.busy ? "◌ " : state?.unread ? "● " : ""
                return [{ instance: key, title: prefix + chat.title, icon: "comment" }]
            })
        },
        onFocus: focus,
        onClose: props => {
            const state = states.get(keyOf(Sessions.Routed()?.serverId, props.sessionId, props.instance))
            if (!state) return
            if (state === active) active = null
            state.editor.Blur()
            state.readVersion++
            state.searchVersion++
            state.suggestVersion++
            state.choices = []
            state.proposal = ""
            state.error = ""
            state.older = ""
            state.forms = []
            state.permissions = []
            state.expanded.clear()
            setMessages(state, [])
        },
        render: panel,
    })
})
