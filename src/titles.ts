import type { SessionMessageInfo } from "@opencode/client"
import type { Turn } from "./conversation.ts"

// OpenCode Desktop 2.3.2 stores its default root title with an ISO timestamp.
const defaultSessionTitle = /^New session - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/iu

export function isPlaceholderTitle(title: string | undefined): boolean {
  const text = title?.trim()
  return !text || /^Side chat \d+(?:\s*·.*)?$/iu.test(text) ||
    /^(?:New session|Untitled|Session)$/iu.test(text) || defaultSessionTitle.test(text)
}

export function resolveSideChatTitle(input: { sessionTitle?: string; catalogTitle?: string; fallback: string }): string {
  if (input.sessionTitle && !isPlaceholderTitle(input.sessionTitle)) return input.sessionTitle.trim()
  if (input.catalogTitle && !isPlaceholderTitle(input.catalogTitle)) return input.catalogTitle.trim()
  return input.catalogTitle?.trim() || input.fallback
}

export function firstNamingPrompt(messages: readonly SessionMessageInfo[], legacy: readonly Turn[] = []): string | undefined {
  const question = legacy[0]?.question.trim()
  if (question) return question
  for (const message of messages) {
    if (message.type === "user" && message.text.trim()) return message.text.trim()
    if (message.type === "shell" && message.command.trim()) return `$ ${message.command.trim()}`
  }
}

const fencedCode = /```[\s\S]*?```/gu
const quotePrefix = /^(?:>\s*)+/u

function titleLines(source: string) {
  return source.split(/\r?\n/u).map(line => line.trim()).filter(line => line && !/^(?:-\s*){3,}$/u.test(line))
}

function cleanLocalTitle(source: string) {
  return source.replace(/\s+/gu, " ").trim()
    .replace(/^(?:#+\s*|(?:[-*+•]|\d+[.)])\s+)+/u, "")
    .replace(/[.:;]+$/u, "").trimEnd()
    .replace(/^[`"'“‘]+|[`"'”’]+$/gu, "").trim()
    .replace(/[.:;]+$/u, "").trimEnd()
}

function truncateTitle(title: string, limit: number) {
  const head = title.slice(0, limit + 1)
  const boundary = head.lastIndexOf(" ")
  return title.slice(0, boundary > 0 ? boundary : limit)
}

export function deriveLocalTitle(source: string): string | undefined {
  const trimmed = source.trim()
  if (trimmed.startsWith("$ ")) {
    const command = trimmed.slice(2).trim().replace(/\s+/gu, " ")
    const title = command.length > 58 ? `$ ${truncateTitle(command, 57)}…` : `$ ${command}`
    return isPlaceholderTitle(title) ? undefined : title
  }

  const plain = source.replace(fencedCode, "\n")
  const prompt = titleLines(plain).filter(line => !quotePrefix.test(line)).join(" ")
  const title = cleanLocalTitle(prompt)
  if (plain !== source && !/[?？]$/u.test(title)) return
  if (title.length < 3 || title.length > 60 || isPlaceholderTitle(title)) return
  if (/https?:\/\//iu.test(title) || /^[\[{]/u.test(title) ||
      /\bat\s+\S+\s*\(|Error:/iu.test(prompt) || /[.!?]\s+\S/u.test(title)) return
  return title
}

export function fallbackLocalTitle(source: string): string | undefined {
  const local = deriveLocalTitle(source)
  if (local) return local
  const lines = titleLines(source.replace(fencedCode, "\n"))
  const plain = lines.filter(line => !quotePrefix.test(line))
  let title = cleanLocalTitle((plain.length ? plain : lines.map(line => line.replace(quotePrefix, ""))).join(" "))
  if (title.length > 56) title = `${truncateTitle(title, 55).replace(/[.:;]+$/u, "").trimEnd()}…`
  return isPlaceholderTitle(title) ? undefined : title
}

