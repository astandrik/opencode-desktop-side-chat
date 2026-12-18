# Side Chat for OpenCode Desktop

Ask follow-up questions in a panel beside your main conversation. The side chat starts with an excerpt of the conversation so far and keeps its own history. Its answers do not enter the main chat unless you share them.

This is an unofficial derivative of [ben-petlach's Desktop Side Chat](https://github.com/ben-petlach/opencode-plugins/tree/a74d1f087cae3402482b94bbbec0bb70c188503a/desktop/opencode-desktop-side-chat). Version 1.1.2 targets **OpenCode Desktop 2.6.1** on macOS and the [experimental GUI API](https://opencode.ai/docs/build/plugins/gui/) (contract 1.21). The panel is a Desktop feature.

## Install

```sh
opencode plugin add 'github:astandrik/opencode-desktop-side-chat#v1.1.2'
```

This tag includes the server (`dist/server.js`) and the native Desktop panel (`gui/plugin.toml`). No build is required. In **Settings → Extensions → Plugins**, enable **Side Chat · Desktop**. The panel uses `server-write` to create and update sessions, apply reviewed side chat settings, submit messages and relay your permission decisions to OpenCode.

**Upgrading:** replace the existing Side Chat entry in your global `opencode.json(c)` with the GitHub reference above. Keep one server and one GUI. Remove a separate `side-chat-desktop` GUI entry if you used a local port. Older Electron builds can use [v0.2.16-local.2](https://github.com/astandrik/opencode-desktop-side-chat/tree/v0.2.16-local.2). The native GUI keeps its own drafts. **Chats** can recover previously linked conversations from the server archive in the same directory.

## Use

- In an existing conversation, type **`/sidechat`** to open its side panel. Use **`/sidechat-new`** to start another side conversation.
- **Update from main** queues new context without starting a turn. **Share draft** inserts the side conversation's text and attachment names into the main draft for review. It does not send it.
- **Ask in Side Chat** in a message menu opens an editable quote. `⌘⌥S` on macOS opens a message picker. Use **Quote** in the panel to quote a side reply and add a comment.
- Use `@` for files, agents, skills, references and chats. On a local server, use **+** for files and images. Each tab has its own draft and model selection. Use the star to mark favorites and the effort control to select a variant.
- Open **Details** for message statistics. Click the context and cost summary for cache and worker usage. **Workers** lets you follow up or stop a worker. **Stop** interrupts the current side chat and its descendants.
- **Allow once** and **Reject** apply to the displayed request. Simple forms can be answered in the panel. **Open chat** opens the full session for other prompts.
- A new side chat inherits the main session's agent and ordered permission rules. The panel does not run direct `!` shell commands or dispatch host slash commands.
- Titles are derived locally. **Suggest next** or `/suggest-next` in the panel sends up to eight recent text entries to the side model in a separate request. Automatic follow-ups default to off. Click the suggestion or press ↑ in an empty side draft to insert it.

### Reopening a chat after settings change

If the main and side sessions now have different agents or permission rules, you can still read earlier messages, copy text and edit your draft. Sending, context updates and new live-history grants stay paused.

1. Finish or stop outstanding side work. Use **Open** or **Open form** on a pending request to resolve it in its own session. Revoke live history if enabled.
2. Select **Review settings**. Check the proposed agent and any changes to the ordered session rules. A different agent can have different permissions.
3. Choose **Apply to side chat** to update this conversation in place. The main conversation is unchanged. Review your draft and send it separately.

**Cancel** keeps the existing settings. If they already match, **Recheck** refreshes the panel. OpenCode applies an agent change and a rules change in separate requests. If only one succeeds, review the remaining difference before continuing. A different parent, project, folder, fork or tab cannot be relinked this way.

### What the side model can see

The initial excerpt and **Update from main** include conversation text, attachment names, and tool names and status. They omit raw tool arguments, results, errors, and shell commands and output. Text that you or an agent put in an ordinary chat message is still part of the conversation.

For a question that needs raw details, click **Allow live history** after the side session has started. This lets that side session inspect retained messages and tool records in the linked main session and its subagents, including activity after the initial excerpt. History search is case-insensitive literal text, limited to 512 characters.

**Revoke live history** stops subsequent reads; it does not erase data already shared with the side chat. Grants do not transfer to forks or workers and expire when the server plugin reloads.

## Build and test

From a checkout, with Node.js 24:

```sh
npm ci --legacy-peer-deps --ignore-scripts
npm run check
npm test
npm run bundle
```

The GUI loads plain CommonJS modules from `gui/`. `npm run bundle` rebuilds the server. The old Electron sources and tests remain for reference; the installable package ships the native GUI. The Node tests cover link and permission checks, context filtering, pagination, worker interruption and the server. To exercise focus and tab restoration in Desktop, switch between the main field and a side draft, then close and reopen the side tab from **Chats**.

## License and credits

[MIT license](LICENSE). The upstream plugin adapts parts of OpenCode and bundles fuzzysort. Their notices are preserved in [NOTICE](NOTICE).
