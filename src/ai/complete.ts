import { profile } from "../profile.ts"
import { maxToolRounds, systemPrompt } from "./constants.ts"
import { flyTo, mapToolSchemas, runMapAction } from "./mapActions.ts"

export type ChatTurn = {
  role: "user" | "assistant"
  content: string
}

type ToolCall = {
  id: string
  type: "function"
  function: {
    name: string
    arguments: string
  }
}

type ApiMessage = {
  role: "system" | "user" | "assistant" | "tool"
  content: string
  tool_call_id?: string
  tool_calls?: ToolCall[]
}

type ChoiceMessage = {
  content?: string | null
  tool_calls?: ToolCall[]
}

function parseArgs(raw: string) {
  if (!raw.trim()) {
    return {}
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    return {}
  }
  return {}
}

async function requestCompletion(messages: ApiMessage[]) {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages, tools: mapToolSchemas }),
  })
  const raw = await response.text()
  let data: { message?: ChoiceMessage; error?: string } = {}
  try {
    data = JSON.parse(raw) as { message?: ChoiceMessage; error?: string }
  } catch {
    data = {}
  }
  if (!response.ok) {
    throw new Error(data.error || `Chat ${response.status}`)
  }
  if (!data.message) {
    throw new Error("Chat returned no message")
  }
  return data.message
}

function latestRequest(turns: ChatTurn[]) {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index].role === "user") {
      return turns[index].content
    }
  }
  return ""
}

function compact(text: string) {
  return text
    .toLowerCase()
    .replaceAll("’", "")
    .replaceAll("'", "")
    .replaceAll(/[^a-z0-9\s]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
}

function asksForDarkSecret(text: string) {
  return /dark(?:est)?\s+secrets?/.test(compact(text))
}

function asksToZoomSecret(text: string) {
  return compact(text).includes(compact(profile.secret.phrase))
}

function secretReply(turns: ChatTurn[]) {
  const latest = turns.at(-1)
  if (!latest || latest.role !== "user") {
    return null
  }
  if (asksToZoomSecret(latest.content)) {
    const secret = profile.secret
    flyTo(
      secret.camera.longitude,
      secret.camera.latitude,
      secret.camera.altitude,
      secret.camera.tilt,
      secret.camera.heading,
      secret.place,
      secret.summary,
    )
    return secret.reply
  }
  const attempts = turns.filter(
    (turn) => turn.role === "user" && asksForDarkSecret(turn.content) && !asksToZoomSecret(turn.content),
  ).length
  if (asksForDarkSecret(latest.content) && attempts >= 2) {
    return `Type ${profile.secret.phrase}`
  }
  return null
}

export async function completeChat(turns: ChatTurn[]) {
  const scripted = secretReply(turns)
  if (scripted) {
    return scripted
  }
  const messages: ApiMessage[] = [
    { role: "system", content: systemPrompt },
    ...turns.map((turn) => ({ role: turn.role, content: turn.content })),
  ]
  for (let round = 0; round < maxToolRounds; round += 1) {
    const message = await requestCompletion(messages)
    const calls = message.tool_calls ?? []
    if (calls.length === 0) {
      const text = (message.content ?? "").trim()
      return text || "Done."
    }
    messages.push({
      role: "assistant",
      content: message.content ?? "",
      tool_calls: calls,
    })
    for (const call of calls) {
      const result = runMapAction(call.function.name, parseArgs(call.function.arguments), latestRequest(turns))
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: result.detail,
      })
    }
  }
  return "I updated the globe. Ask if you want another change."
}
