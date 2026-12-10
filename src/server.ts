import { Plugin } from "@opencode/plugin"
import type { JsonSchema } from "effect"
import { createInspector, InspectorError } from "./tool-inspector.ts"
import { InspectionAccess } from "./inspection-access.ts"

const names = {
  sessions: "main_chat_list_sessions",
  calls: "main_chat_list_tool_calls",
  call: "main_chat_read_tool_call",
  search: "main_chat_search",
  messages: "main_chat_read_messages",
} as const

const sessionID = { type: "string", minLength: 1, description: "Main chat or native sub-agent session ID." } as const
const offset = { type: "integer", minimum: 0 } as const
const limit = (maximum: number) => ({ type: "integer" as const, minimum: 1, maximum })
const string = { type: "string", minLength: 1 } as const
const boolean = { type: "boolean" } as const
const choice = (...values: string[]) => ({ type: "string" as const, enum: values })
const disabled = { content: "Live main-chat history is not enabled for this side chat." }

export default Plugin.define({
  id: "opencode-desktop-side-chat",
  async setup(ctx) {
    // Grants belong to this exact session and server instance. Forks, workers and reloads do not inherit them.
    const grants = new Map<string, { parentID: string }>()
    async function verifyLink(sessionID: string, parentID: string, signal: AbortSignal) {
      const [side, main] = await Promise.all([sessionID, parentID].map(id => ctx.session.get({ sessionID: id }, { signal })))
      if (side.id === main.id || side.parentID || side.fork || main.metadata?.desktopSideChatParent ||
          side.metadata?.desktopSideChatParent !== main.id || !side.metadata?.desktopSideChatID ||
          side.projectID !== main.projectID || side.location.directory !== main.location.directory) {
        throw new Error("These sessions are not a linked main and side chat in the same project directory.")
      }
    }
    const rpc = await ctx.rpc.register(InspectionAccess, {
      async get({ sessionID, parentID }) { return { enabled: grants.get(sessionID)?.parentID === parentID } },
      async set({ sessionID, parentID, enabled }, { signal }) {
        if (enabled) {
          await verifyLink(sessionID, parentID, signal)
          grants.set(sessionID, { parentID })
        } else {
          grants.delete(sessionID)
        }
        return { enabled }
      },
    })
    const tools = await ctx.tool.transform(editor => {
      function add<Input>(
        name: string, description: string, properties: Record<string, JsonSchema.JsonSchema>,
        select: (inspector: ReturnType<typeof createInspector>) => (input: Input) => Promise<unknown>,
        required: string[] = [],
      ) {
        editor.add({
          name, description, options: { codemode: false },
          input: { type: "object", properties, required, additionalProperties: false },
          async execute(input, context) {
            const signal = context.signal
            signal?.throwIfAborted()
            const grant = grants.get(context.sessionID)
            if (!grant) return disabled
            try {
              await verifyLink(context.sessionID, grant.parentID, signal)
              const inspector = createInspector(ctx.session, grant.parentID, { signal })
              const result = await select(inspector)(input as Input)
              return grants.get(context.sessionID) === grant ? { content: JSON.stringify(result) } : disabled
            } catch (error) {
              if (error instanceof InspectorError) return { content: JSON.stringify({ error: error.message }) }
              throw error
            }
          },
        })
      }

      add(names.sessions,
        "List the linked main chat and its active/archived nested sub-agents. Use session IDs to narrow subsequent live reads.",
        { includeCounts: boolean }, inspector => inspector.listSessions)
      add(names.calls,
        "Browse the live chronological tool-call index with previews. Filter by session, tool name, or status; use a call ID to read the full retained input/output/error.",
        { sessionID, includeSubagents: boolean, toolName: string,
          status: choice("completed", "error", "running", "streaming", "pending"), offset, limit: limit(200) },
        inspector => inspector.listToolCalls)
      add(names.call,
        "Read a call's full retained input, output, or error (inline data excluded). Provide the session ID when known. Use character offset/limit and nextOffset to page without losing the middle.",
        { callID: string, sessionID, section: choice("all", "input", "output", "error"), offset, limit: limit(40_000) },
        inspector => inspector.readToolCall, ["callID"])
      add(names.search,
        "Search live messages and full retained tool inputs, outputs, and errors—not just snapshot previews. For tool hits, pass callID, sessionID, section, and matchOffset as offset to main_chat_read_tool_call.",
        { query: { ...string, maxLength: 512 }, scope: choice("all", "main", "subagents"), sessionID,
          includeMessages: boolean, includeTools: boolean, limit: limit(50) },
        inspector => inspector.searchHistory, ["query"])
      add(names.messages,
        "Read live main-chat or sub-agent messages, including turns after the snapshot. With no offset returns the newest page in chronological order. Keep fromEnd=true when paging back with nextOffset.",
        { sessionID, offset, limit: limit(50), fromEnd: boolean, includeToolSummaries: boolean },
        inspector => inspector.readMessages)
    }).catch(async error => { await rpc.dispose(); throw error })
    try {
      const hook = await ctx.session.hook("context", async event => {
        if (!grants.has(event.sessionID)) for (const name of Object.values(names)) delete event.tools[name]
      })
      return async () => {
        grants.clear()
        await Promise.all([tools.dispose(), hook.dispose(), rpc.dispose()])
      }
    } catch (error) {
      await Promise.all([tools.dispose(), rpc.dispose()])
      throw error
    }
  },
})
