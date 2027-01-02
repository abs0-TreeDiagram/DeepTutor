"use client";

import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOutsideClick } from "@/hooks/use-outside-click";
import {
  masteryQuizSettings,
  type MasteryQuizSettings,
} from "@/lib/learning-api";
import { notify } from "@/lib/notifications";
import Tooltip from "@/shared/ui/Tooltip";

export function QuizSettingsMenu({ pathId }: { pathId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<MasteryQuizSettings>();
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const panel = useId();
  useOutsideClick(root, open, () => setOpen(false));

  async function sync(update?: MasteryQuizSettings) {
    if (busy) return;
    setBusy(true);
    try {
      setSettings(await masteryQuizSettings(pathId, update));
    } catch {
      if (!update) setSettings(undefined);
      notify(t("Could not load or save quiz preferences."), { tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  const label = t("Question preferences");
  const options = [
    ["easy", t("Easy")], ["medium", t("Medium")], ["hard", t("Hard")],
  ] as const;
  return (
    <div
      className="relative"
      ref={root}
      onKeyDown={event => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <Tooltip label={label} side="top" suppressed={open}>
        <button
          type="button"
          ref={trigger}
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? panel : undefined}
          className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[13px] text-[var(--muted-foreground)] hover:bg-[var(--muted)]/50 aria-expanded:bg-[var(--muted)]"
          onClick={() => {
            if (!open) void sync();
            setOpen(!open);
          }}
        >
          <SlidersHorizontal size={15} />
          <span className="hidden xl:inline">{label}</span>
          <ChevronDown size={13} className={open ? "rotate-180" : ""} />
        </button>
      </Tooltip>
      {open && (
        <div
          id={panel}
          role="region"
          aria-label={label}
          aria-busy={busy}
          className="dt-popup-up absolute bottom-full -left-12 z-50 mb-2 max-h-[60dvh] w-[min(292px,calc(100vw-100px))] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--popover)] p-4 text-sm text-[var(--foreground)] shadow-lg"
        >
          {!settings ? (
            busy ? t("Loading…") : <button type="button" onClick={() => void sync()}>{t("Retry")}</button>
          ) : (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={settings.strict}
                disabled={busy}
                onClick={() => void sync({ ...settings, strict: !settings.strict })}
                className="flex w-full items-center justify-between gap-3 text-left font-medium"
              >
                {t("Strict quiz verification")}
                <span aria-hidden className={`flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 ${settings.strict ? "justify-end bg-[var(--primary)]" : "bg-[var(--muted-foreground)]/50"}`}>
                  <span className="h-4 w-4 rounded-full bg-white shadow-sm" />
                </span>
              </button>
              <p className="mt-1.5 whitespace-normal text-xs leading-relaxed text-[var(--muted-foreground)]">
                {t("All questions are solved independently. Strict mode also checks course sources.")}
              </p>
              <div className="mt-3 border-t border-[var(--border)] pt-3 font-medium">
                {t("Preferred difficulty")}
              </div>
              <div role="group" aria-label={t("Preferred difficulty")} className="mt-2 flex rounded-lg bg-[var(--muted)] p-1">
                {options.map(([value, name]) => (
                  <button
                    key={value}
                    type="button"
                    disabled={busy}
                    aria-pressed={settings.difficulty === value}
                    className="min-w-0 flex-1 rounded-md py-1 text-[13px] aria-pressed:bg-[var(--popover)] aria-pressed:text-[var(--primary)] aria-pressed:shadow-sm"
                    onClick={() => void sync({
                      ...settings,
                      difficulty: settings.difficulty === value ? null : value,
                    })}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <p className="mt-2 whitespace-normal text-xs leading-relaxed text-[var(--muted-foreground)]">
                {settings.difficulty
                  ? t("The tutor can adapt. Select the same level again to clear your preference.")
                  : t("The tutor chooses the difficulty.")}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
