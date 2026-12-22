"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

interface ReadingPosition {
  index: number;
  offset: number;
  top: number;
  width: number;
  restoredTop?: number;
}

const ROW = "[data-followup-message]";

/**
 * A closed viewer slides off screen in 300ms. Once it is out of sight, drop
 * the expensive Markdown subtree. Keep only numbers for scroll restoration:
 * a retained DOM element would keep the old formula tree alive.
 */
export function useFollowupTranscript(open: boolean) {
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const saved = useRef<ReadingPosition | null>(null);
  const [released, setReleased] = useState(!open);
  if (open && released) setReleased(false);

  useEffect(() => {
    if (open || released) return;
    const timer = window.setTimeout(() => {
      const el = scroller.current;
      if (el && !follow.current) {
        const top = el.getBoundingClientRect().top;
        const rows = Array.from(el.querySelectorAll(ROW));
        const index = rows.findIndex((row) => row.getBoundingClientRect().bottom > top);
        saved.current = {
          index,
          top: el.scrollTop,
          width: el.clientWidth,
          offset: index < 0 ? 0 : rows[index].getBoundingClientRect().top - top,
        };
      }
      setReleased(true);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [open, released]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || released) return;
    // Markdown, fonts and math can finish loading after the initial render.
    // Reapply the position as they settle, until the learner scrolls away.
    const restore = () => {
      const position = saved.current;
      if (follow.current) {
        el.scrollTop = el.scrollHeight;
      } else if (position) {
        // Before the math is typeset, raw Markdown can be several screens
        // taller than the final text. Prefer the exact offset at the same
        // width. Recompute from the message only if lines have reflowed.
        const row = position.width === el.clientWidth
          ? undefined
          : el.querySelectorAll(ROW)[position.index];
        el.scrollTop = row
          ? el.scrollTop + row.getBoundingClientRect().top -
            el.getBoundingClientRect().top - position.offset
          : position.top;
        position.restoredTop = el.scrollTop;
      }
    };
    restore();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(restore);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [released]);

  const handleScroll = useCallback(() => {
    const el = scroller.current;
    if (!el || released) return;
    const restored = saved.current?.restoredTop;
    // A shorter layout can clamp scrollTop before ResizeObserver fires.
    // Do not mistake that event for the learner scrolling to the end.
    if (restored !== undefined &&
        Math.min(restored, Math.max(0, el.scrollHeight - el.clientHeight)) === el.scrollTop) return;
    saved.current = null;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, [released]);

  return { scroller, handleScroll, released };
}
