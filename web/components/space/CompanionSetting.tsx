"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { UserRound } from "lucide-react";
import PartnerAvatar from "@/components/partners/PartnerAvatar";
import { usePartnerRoster, refreshPartnerRoster } from "@/hooks/usePartnerRoster";
import {
  DITO_VOICE, PARTNER_VOICE, companionDetails, companionPartner, saveCompanion,
  type CompanionSetting,
} from "@/hooks/useCompanion";

export function CompanionSettingCard() {
  const { t } = useTranslation();
  const { partners, error: rosterError } = usePartnerRoster();
  const [saved, setSaved] = useState<CompanionSetting | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const selection = saved?.selection || "";
  const partner = companionPartner(selection, partners);
  const dirty = draft !== saved?.agreement;

  useEffect(() => {
    let active = true;
    void refreshPartnerRoster(true);
    void companionDetails().then(setting => {
      if (active) {
        setSaved(setting);
        setDraft(setting.agreement);
      }
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, []);

  async function save(next: string, agreement?: string) {
    if (busy || (next !== selection && dirty && !confirm(t("companion.discard")))) return;
    setBusy(true);
    setError(false);
    try {
      const result = await saveCompanion(next, agreement);
      setSaved(result);
      setDraft(result.agreement);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
      <div className="flex flex-wrap items-center gap-3">
        {partner ? (
          <PartnerAvatar name={partner.name} emoji={partner.emoji} color={partner.color} image={partner.avatar} size={36} />
        ) : <UserRound size={23} aria-hidden />}
        <div className="min-w-48 flex-1">
          <h2 className="text-sm font-semibold">{t("companion.title")}</h2>
          <p className="mt-1 text-xs leading-relaxed text-[var(--muted-foreground)]">{t("companion.description")}</p>
        </div>
        <select
          aria-label={t("companion.title")}
          className="max-w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm"
          value={selection}
          disabled={!saved || busy}
          onChange={event => void save(event.target.value)}
        >
          <option value="">{t("companion.none")}</option>
          <option value={DITO_VOICE}>{t("Dito")}</option>
          {partners.map(item => (
            <option key={item.partner_id} value={PARTNER_VOICE + item.partner_id}>{item.name}</option>
          ))}
        </select>
        <Link className="text-sm underline underline-offset-4" href="/partners/new">{t("New partner")}</Link>
      </div>
      {selection && (
        <div className="mt-4 space-y-2 border-t border-[var(--border)] pt-3">
          {partner?.description && <p className="text-sm">{partner.description}</p>}
          {partner?.can_manage === false && <p className="text-xs">{t("companion.shared")}</p>}
          <label className="block text-xs text-[var(--muted-foreground)]">
            {t("companion.agreement", { name: partner?.name || "Dito" })}
            <textarea
              className="mt-2 block w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)]"
              disabled={busy}
              maxLength={1500}
              rows={2}
              value={draft}
              onChange={event => setDraft(event.target.value)}
            />
          </label>
          <div className="flex items-center justify-end gap-4 text-sm">
            {partner && partner.can_manage !== false && (
              <Link className="underline underline-offset-4" href={"/partners/" + encodeURIComponent(partner.partner_id) + "?tab=configure"}>
                {t("companion.edit")}
              </Link>
            )}
            <button type="button" className="rounded-lg bg-[var(--foreground)] px-3 py-1.5 text-[var(--background)] disabled:opacity-50"
              disabled={busy || !dirty} onClick={() => void save(selection, draft)}>{t("Save")}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-500">{t("companion.error")}</p>}
      {rosterError && <p role="alert" className="mt-2 text-sm">{t("Could not load partners")}</p>}
    </section>
  );
}
