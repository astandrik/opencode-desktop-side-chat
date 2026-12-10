import type { ModelRef, OpenCodeClient, SessionInfo } from "@opencode/client"
import { fallbackLocalTitle } from "./titles.ts"

export async function prepareSideSession(
  api: Pick<OpenCodeClient["session"], "get" | "create">,
  input: { parentID: string; chatID: string } & ({ existingID: string } | { model: ModelRef; firstQuestion: string }),
  signal: AbortSignal,
): Promise<SessionInfo> {
  const parent = await api.get({ sessionID: input.parentID }, { signal })
  if (!parent.agent) throw new Error("Select an agent and send a message in the main chat first.")
  if (!("existingID" in input)) {
    // An explicit title prevents the host's automatic first-turn title model from running, too.
    return api.create({
      location: parent.location, model: input.model, agent: parent.agent, permissions: parent.permissions,
      title: fallbackLocalTitle(input.firstQuestion) ?? "Side chat",
      metadata: { desktopSideChatParent: parent.id, desktopSideChatID: input.chatID },
    }, { signal })
  }
  const side = await api.get({ sessionID: input.existingID }, { signal })
  if (side.parentID || side.fork || side.metadata?.desktopSideChatParent !== parent.id ||
      side.metadata?.desktopSideChatID !== input.chatID || side.projectID !== parent.projectID ||
      side.location.directory !== parent.location.directory) {
    throw new Error("This session no longer belongs to this main chat and tab. Start a new side chat.")
  }
  const rules = side.permissions ?? []
  const parentRules = parent.permissions ?? []
  if (side.agent !== parent.agent || rules.length !== parentRules.length ||
      !rules.every((rule, i) => rule.action === parentRules[i].action &&
        rule.resource === parentRules[i].resource && rule.effect === parentRules[i].effect)) {
    throw new Error("The agent or permissions differ from the main chat. Start a new side chat to use its current settings.")
  }
  return side
}
