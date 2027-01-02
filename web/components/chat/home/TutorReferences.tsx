"use client";

import dynamic from "next/dynamic";
import { BookOpen, ExternalLink, Globe2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { StreamEvent } from "@/features/chat/model/protocol";
import { apiUrl } from "@/lib/api";

const Pages = dynamic(
  () => import("./MasterySourcePresentation").then(module => module.MasterySourcePages),
  { ssr: false },
);

type Reference = {
  title: string;
  url: string;
  kind: "web" | "document";
  page?: number;
  number?: number;
  preview?: string;
};

function location(value: unknown): Reference | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const { title, url, kind, preview_url: preview } = raw;
  if (typeof title !== "string" || !title || typeof url !== "string" || !url || /[\\\s]/.test(url)) return null;
  const number = typeof raw.number === "number" && Number.isSafeInteger(raw.number) && raw.number > 0 ? raw.number : undefined;
  try {
    if (kind === "web") {
      const link = new URL(url);
      if (!["http:", "https:"].includes(link.protocol) || !link.hostname || link.username || link.password) return null;
      return { kind, title, url, number };
    }
    if (kind !== "document") return null;
    const link = new URL(url, "https://local.invalid");
    const match = /^\/api\/knowledge-bases\/([A-Za-z0-9_%.-]+)\/files\/(.+)$/.exec(link.pathname);
    if (!match || link.pathname + link.hash !== url || (link.hash && !/^#page=[1-9]\d*$/.test(link.hash))) return null;
    if (decodeURIComponent(link.pathname).split("/").some(part => part === "." || part === ".." || part.includes("\\"))) return null;
    const page = typeof raw.page === "number" && Number.isSafeInteger(raw.page) && raw.page > 0 ? raw.page : undefined;
    if (preview !== undefined && (typeof preview !== "string" || !preview.startsWith("/api/knowledge-bases/" + match[1] + "/source-page?"))) return null;
    return { kind, title, url, number, page, preview: typeof preview === "string" ? preview : undefined };
  } catch {
    return null;
  }
}

/** Only the server's explicit citation receipts belong below a reply. */
export default function TutorReferences({ events, citations }: { events?: StreamEvent[]; citations?: unknown[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const sources = new Map<string, Reference>();
  function collect(raw: unknown) {
    const item = location(raw);
    if (item) sources.set(item.url, item);
  }
  for (const row of citations ?? []) collect(row);
  for (const event of events ?? []) {
    if (event.type !== "sources" || !Array.isArray(event.metadata.sources)) continue;
    for (const row of event.metadata.sources) {
      if (row?.type === "tutor_citation") collect(row);
    }
  }
  if (!sources.size) return null;
  const current = open ? sources.get(open) : undefined;
  const style = "inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border)] px-2 py-1 text-left hover:bg-[var(--muted)] hover:text-[var(--foreground)]";
  return <div className="mt-3 text-xs text-[var(--muted-foreground)]" role="group" aria-label={t("Sources")}>
    <div className="flex flex-wrap items-center gap-1.5">
      {Array.from(sources.values(), item => {
        const Icon = item.kind === "web" ? Globe2 : BookOpen;
        const label = <>
          <Icon size={13} className="shrink-0" />
          {item.number && <span>〔{item.number}〕</span>}
          <span className="max-w-64 truncate">{item.title}</span>
          {item.page && <span className="whitespace-nowrap">· PDF {item.page}</span>}
        </>;
        return item.preview
          ? <button type="button" className={style} title={item.title} key={item.url}
              aria-expanded={current?.url === item.url} onClick={() => setOpen(open === item.url ? null : item.url)}>
              {label}
            </button>
          : <a className={style} key={item.url} title={item.title} rel="noopener noreferrer" target="_blank"
              href={item.kind === "web" ? item.url : apiUrl(item.url)}>
              {label}<ExternalLink size={11} className="shrink-0" />
            </a>;
      })}
    </div>
    {current?.preview && <Pages pages={[{ title: current.title, preview_url: current.preview }]} />}
  </div>;
}
