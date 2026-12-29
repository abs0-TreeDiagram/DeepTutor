"use client";

import { useTranslation } from "react-i18next";
import { MessagesSquare, UserRound } from "lucide-react";
import PartnerAvatar from "@/components/partners/PartnerAvatar";
import type { PartnerInfo } from "@/lib/partners-api";
import { DITO_VOICE, NO_VOICE, PARTNER_VOICE, companionPartner, useCompanion } from "@/hooks/useCompanion";
import { usePartnerRoster } from "@/hooks/usePartnerRoster";
import { TrayOption, TraySection } from "./ComposerTrayMenu";

function useOptions(inherited: string, partners: PartnerInfo[]) {
  const { t } = useTranslation();
  const account = companionPartner(inherited, partners)?.name ||
    (inherited === DITO_VOICE ? "Dito" : t("companion.none"));
  const options: { id: string; title: string; partner?: PartnerInfo }[] = [
    { id: "", title: t("companion.follow", { name: account }) },
    { id: NO_VOICE, title: t("companion.none") },
    { id: DITO_VOICE, title: "Dito" },
    ...partners.map(partner => ({ id: PARTNER_VOICE + partner.partner_id, title: partner.name, partner })),
  ];
  return options;
}

/** Compact control for course surfaces that have no ordinary composer tray. */
export function CourseCompanionSelect({ value, onChange, disabled }: {
  value: string;
  onChange: (selection: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const { partners } = usePartnerRoster();
  const inherited = useCompanion();
  const options = useOptions(inherited, partners);
  return (
    <select
      aria-label={t("companion.session")}
      disabled={disabled}
      value={value}
      onChange={event => onChange(event.target.value)}
      className="max-w-52 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 py-1.5 text-xs"
    >
      {value && !options.some(option => option.id === value) &&
        <option value={value} disabled>{t("companion.none")}</option>}
      {options.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
    </select>
  );
}

export function CompanionChoices({
  selected, inherited, partners, onChoose, query = "",
}: {
  selected?: string;
  inherited: string;
  partners: PartnerInfo[];
  onChoose: (selection: string) => void;
  query?: string;
}) {
  const { t } = useTranslation();
  const options = useOptions(inherited, partners);
  const rows = options.filter(item => !query || [item.title, item.partner?.description]
    .join(" ").toLocaleLowerCase().includes(query));
  if (!rows.length) return null;
  return (
    <TraySection title={t("companion.session")} hint={t("companion.sessionHint")}>
      {rows.map(({ id, title, partner }) => (
        <TrayOption
          key={id}
          selected={selected === id}
          onSelect={() => onChoose(id)}
          leading={partner
            ? <PartnerAvatar name={partner.name} emoji={partner.emoji} color={partner.color} image={partner.avatar} size={22} />
            : id === DITO_VOICE ? <MessagesSquare size={15} /> : <UserRound size={15} />}
          title={title}
          meta={partner?.description || undefined}
        />
      ))}
    </TraySection>
  );
}
