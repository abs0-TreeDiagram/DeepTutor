import { useSyncExternalStore } from "react";
import { hasModelThinking, parseModelThinkingSegments } from "@/lib/think-segments";
import type { StreamEvent } from "@/features/chat/model/protocol";

// The authenticated display settings own this value. The stream callback
// reads the live value without a React render or storage access per token.
let enabled = false;
const listeners = new Set<() => void>();

export function setThinkingDisplay(next: boolean) {
  if (next === enabled) return;
  enabled = next;
  for (const listener of listeners) listener();
}

/** Some providers put tagged scratch work inline instead of sending events. */
export function visibleModelText(content: string, show: boolean): string {
  if (show || !hasModelThinking(content)) return content;
  return parseModelThinkingSegments(content)
    .filter(part => part.kind === "text")
    .map(part => part.content)
    .join("");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useThinkingDisplay() {
  return useSyncExternalStore(subscribe, () => enabled, () => false);
}

// Called AFTER the transport acknowledges the sequence number. Never suppress
// answer text, cards, tool calls, progress, usage or cancellation messages.
export function shouldSkipThinking(event: StreamEvent): boolean {
  return !enabled && event.type === "thinking";
}

export function filterThinkingEvents(events: StreamEvent[]): StreamEvent[] {
  return !enabled && events.some(shouldSkipThinking)
    ? events.filter(event => !shouldSkipThinking(event))
    : events;
}
