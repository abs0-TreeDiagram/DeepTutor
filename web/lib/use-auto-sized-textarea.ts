/**
 * Auto-grow a textarea so it fits its content from a single
 * line up to a fixed maximum, after which it scrolls. Sharing one hook
 * across composers keeps their sizing behavior identical — divergent
 * imperative implementations have previously caused subtle keystroke
 * bugs (e.g. height not shrinking after Backspace on a Shift+Enter
 * line).
 *
 * When native sizing is unavailable, measure an out-of-flow textarea.
 * Even a temporary shrink can clamp a sibling chat's scrollTop; restoring
 * the field's height does not restore that position, so the next streamed
 * update pulls the messages back down and makes them jitter while typing.
 */

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

const MEASUREMENT_STYLES = [
  "box-sizing", "width", "font-family", "font-size", "font-weight",
  "font-style", "font-stretch", "font-variant", "font-feature-settings",
  "font-variation-settings", "line-height", "letter-spacing", "word-spacing",
  "text-indent", "text-transform", "text-align", "direction", "tab-size",
  "white-space", "word-break", "overflow-wrap",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-width", "border-right-width", "border-bottom-width",
  "border-left-width", "border-style",
] as const;

function measureContentHeight(
  el: HTMLTextAreaElement,
  mirrorRef: { current: HTMLTextAreaElement | null },
): number {
  const doc = el.ownerDocument;
  const computed = doc.defaultView!.getComputedStyle(el);
  let mirror = mirrorRef.current;
  if (!mirror || mirror.ownerDocument !== doc || !mirror.isConnected) {
    mirror?.remove();
    mirror = doc.createElement("textarea");
    mirror.tabIndex = -1;
    mirror.setAttribute("aria-hidden", "true");
    Object.assign(mirror.style, {
      position: "fixed", left: "-10000px", top: "0", visibility: "hidden",
      height: "auto", minHeight: "0", maxHeight: "none",
      minWidth: "0", maxWidth: "none", overflow: "hidden",
      transition: "none", pointerEvents: "none",
    });
    mirrorRef.current = mirror;
  }
  mirror.rows = el.rows;
  mirror.wrap = el.wrap;
  mirror.value = el.value;
  for (const property of MEASUREMENT_STYLES) {
    const value = computed.getPropertyValue(property);
    if (mirror.style.getPropertyValue(property) !== value) {
      mirror.style.setProperty(property, value);
    }
  }
  // No placeholder: wrapped hint text must not grow an empty composer.
  // Copy computed styles because a body-level mirror has different ancestors.
  // Reuse one out-of-flow mirror: adding/removing a body child on each key
  // invalidates styles across long tutoring transcripts.
  if (!mirror.isConnected) doc.body.appendChild(mirror);
  return mirror.scrollHeight;
}

export interface AutoSizedTextareaOptions {
  /** Minimum height in pixels (clamps ``scrollHeight`` from below). */
  min?: number;
  /** Maximum height in pixels; beyond this the textarea scrolls. */
  max?: number;
  /** Let the browser wrap and grow the field without measuring each edit. */
  preferNative?: boolean;
}

export function useAutoSizedTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  { min = 0, max = Number.POSITIVE_INFINITY, preferNative = false }: AutoSizedTextareaOptions = {},
): void {
  const mirrorRef = useRef<HTMLTextAreaElement | null>(null);
  const native = preferNative && min > 0 && typeof CSS !== "undefined"
    && CSS.supports?.("field-sizing", "content");
  // Native sizing includes the placeholder. Clamp an empty field so a long
  // prompt cannot expand it. All other edits are handled by the browser.
  const sizeKey = native ? Boolean(value) : value;
  const resize = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (native) {
      el.style.setProperty("field-sizing", "content");
      el.style.minHeight = `${min}px`;
      el.style.maxHeight = Number.isFinite(max) ? `${max}px` : "none";
      el.style.height = el.value ? "auto" : `${min}px`;
      el.style.overflowY = el.value ? "auto" : "hidden";
      return;
    }
    const natural = measureContentHeight(el, mirrorRef);
    const bounded = Math.min(Math.max(natural, min), max);
    el.style.height = `${bounded}px`;
    el.style.overflowY = natural > max ? "auto" : "hidden";
  }, [ref, min, max, native]);

  useLayoutEffect(resize, [resize, sizeKey]);

  useLayoutEffect(() => () => {
    mirrorRef.current?.remove();
    mirrorRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (native) {
      return () => {
        el.style.removeProperty("field-sizing");
        el.style.minHeight = "";
        el.style.maxHeight = "";
      };
    }
    if (typeof ResizeObserver === "undefined") return;
    let previousWidth: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const width = entry.contentRect.width;
      // Ignore height notifications caused by our own measurement, but keep
      // track of hidden panels so reopening at the same width remeasures.
      if (width === previousWidth) return;
      previousWidth = width;
      if (width > 0) resize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, resize, native]);
}
