"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch, apiUrl, asJsonOrThrow } from "@/lib/api";
import { invalidateClientCache, withClientCache } from "@/lib/client-cache";
import type { PartnerInfo } from "@/lib/partners-api";
import { usePartnerRoster } from "@/hooks/usePartnerRoster";

export const PARTNER_VOICE = "@partner:";
export const DITO_VOICE = "@dito";
export const NO_VOICE = "@none";
const endpoint = "/api/personas/companion/default";
const changed = "deeptutor:companion-changed";

export interface CompanionSetting {
  selection: string;
  agreement: string;
}

/** Private style agreements are only returned when the user edits the setting. */
export async function companionDetails(): Promise<CompanionSetting> {
  return asJsonOrThrow(await apiFetch(apiUrl(endpoint + "?details=true"), { cache: "no-store" }));
}

export async function saveCompanion(selection: string, agreement?: string): Promise<CompanionSetting> {
  const result = await asJsonOrThrow(await apiFetch(apiUrl(endpoint), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ selection, agreement }),
  }));
  invalidateClientCache(changed);
  window.dispatchEvent(new Event(changed));
  return result;
}

export function useCompanion(enabled = true) {
  const [selection, setSelection] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let version = 0;
    const read = () => {
      const current = ++version;
      void withClientCache(changed, async () => {
        const data = await asJsonOrThrow(await apiFetch(apiUrl(endpoint), { cache: "no-store" }));
        return typeof data?.selection === "string" ? data.selection : "";
      }, { ttlMs: 5000 }).then(choice => {
        if (version === current) setSelection(choice);
      }).catch(() => undefined);
    };
    read();
    window.addEventListener(changed, read);
    window.addEventListener("focus", read);
    return () => {
      version++;
      window.removeEventListener(changed, read);
      window.removeEventListener("focus", read);
    };
  }, [enabled]);
  return enabled ? selection : "";
}

export function companionPartner(selection: string, partners: PartnerInfo[]) {
  return partners.find(p => selection === PARTNER_VOICE + p.partner_id);
}

export function sideName(selection: string, partners: PartnerInfo[]) {
  return selection === NO_VOICE ? "DeepTutor" : companionPartner(selection, partners)?.name || "Dito";
}

export function useSideCompanion(override?: string, enabled = true) {
  const { t } = useTranslation();
  const fallback = useCompanion(enabled && !override);
  const selection = override || fallback;
  const { partners } = usePartnerRoster(enabled && selection.startsWith(PARTNER_VOICE));
  const partner = companionPartner(selection, partners);
  const name = sideName(selection, partners);
  return { name, partner, ask: name === "Dito" ? t("Ask Dito") : t("companion.ask", { name }) };
}
