# Side Chat for OpenCode Desktop

Ask follow-up questions in a panel beside your main conversation. The side chat starts with an excerpt of the conversation so far and keeps its own history. Its answers do not enter the main chat unless you share them.

This is an unofficial derivative of [ben-petlach's Desktop Side Chat](https://github.com/ben-petlach/opencode-plugins/tree/a74d1f087cae3402482b94bbbec0bb70c188503a/desktop/opencode-desktop-side-chat). It changes how side chats inherit permissions and how they access tool output. Tested with **OpenCode Desktop 2.5.0 on macOS**. The panel is a Desktop feature; this package does not add a TUI command.

## Install

```sh
opencode plugin add 'github:astandrik/opencode-desktop-side-chat#v0.2.16-local.2'
```

This installs the prebuilt server and Desktop entrypoints from `dist/` at the named tag. For an immutable pin, replace the tag with the full commit SHA. If you already use a local copy or the upstream plugin, keep only one configured: both use the same plugin ID.

`v0.2.16-local.2` is the first tag with the GitHub installation fix. Its plugin bundles are identical to `v0.2.16-local.1`.

## Use

- In an existing conversation, type **`/sidechat`** to open its side panel. Use **`/sidechat-new`** to start another side conversation.
- **Update from main** brings in new conversation context. **Share with agent** puts the side conversation in the main composer's draft for you to review and send.
- A new side chat uses the main session's agent and ordered permission rules. If the agent or session rules later differ, sending is blocked; use `/sidechat-new` to start with the current settings. The panel does not run direct `!` shell commands or dispatch host slash commands.
- Titles are derived locally. The separate Follow-ups plugin integration is off by default.

### What the side model can see

The initial excerpt and **Update from main** include conversation text, attachment names, and tool names and status. They omit raw tool arguments, results, errors, and shell commands and output. Text that you or an agent put in an ordinary chat message is still part of the conversation.

For a question that needs raw details, click **Allow live history** after the side session has started. This lets that side session inspect retained messages and tool records in the linked main session and its subagents, including activity after the initial excerpt. History search is case-insensitive literal text, limited to 512 characters.

**Revoke live history** stops subsequent reads; it does not erase data already shared with the side chat. Grants do not transfer to forks or workers and expire when the server plugin reloads.

## Build and test

From a checkout, with Node.js 24:

```sh
npm ci --legacy-peer-deps --ignore-scripts
npm run check
node --conditions=browser --test test/*.test.ts
npm run bundle
```

## License and credits

[MIT license](LICENSE). The upstream plugin adapts parts of OpenCode and bundles fuzzysort. Their notices are preserved in [NOTICE](NOTICE).
