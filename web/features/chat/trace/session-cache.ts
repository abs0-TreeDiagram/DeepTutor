import type { MessageItem } from "@/features/chat/ChatStateAdapter";

// Budget only reloadable, inactive sessions. These are estimates, not a
// browser heap limit. Messages and event lists are immutable in the reducer.
const MAX_INACTIVE = 4;
const MAX_INACTIVE_BYTES = 8 * 1024 * 1024;
const sizes = new WeakMap<MessageItem, number>();

function estimateBytes(message: MessageItem) {
  const known = sizes.get(message);
  if (known !== undefined) return known;
  let size = 512 + message.content.length * 2;
  if (message.rawContent && message.rawContent !== message.content)
    size += message.rawContent.length * 2;
  for (const attachment of message.attachments ?? []) {
    size += (attachment.base64?.length ?? 0) + (attachment.extracted_text?.length ?? 0) * 2;
  }
  for (const event of message.events ?? []) {
    size += 512 + (event.content?.length ?? 0) * 2;
    // Tool results can carry entire documents or figures in metadata.
    if (event.type === "tool_result" || event.type === "result") {
      size += (JSON.stringify(event.metadata)?.length ?? 0) * 2;
    }
    if (size > MAX_INACTIVE_BYTES) break;
  }
  sizes.set(message, size);
  return size;
}

type Entry = {
  messages: MessageItem[];
  status: string;
  isStreaming: boolean;
  activeTurnId: string | null;
  updatedAt: number;
  sessionId: string | null;
  queuedMessages?: unknown[];
};

export function trimSessions<T extends Entry>(sessions: Record<string, T>, keep: string | null) {
  const inactive = Object.keys(sessions).filter(key => {
    const s = sessions[key];
    return key !== keep && !s.activeTurnId && s.status !== "running" &&
      !s.isStreaming && !s.queuedMessages?.length &&
      (s.sessionId || !s.messages.length) && !s.messages.some(m => m.failedSubmission);
  }).sort((a, b) => sessions[b].updatedAt - sessions[a].updatedAt);
  let count = 0;
  let remaining = MAX_INACTIVE_BYTES;
  let next = sessions;
  for (const key of inactive) {
    let bytes = 0;
    if (count < MAX_INACTIVE) {
      for (const message of sessions[key].messages) {
        bytes += estimateBytes(message);
        if (bytes > remaining) break;
      }
      if (bytes <= remaining) {
        count++;
        remaining -= bytes;
        continue;
      }
    }
    if (next === sessions) next = { ...sessions };
    delete next[key];
  }
  return next;
}
