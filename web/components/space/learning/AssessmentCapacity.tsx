import { useTranslation } from "react-i18next";

import type { MapKnowledgePoint } from "@/lib/learning-api";

type Point = Pick<MapKnowledgePoint, "type" | "assessment_capacity" | "project">;

function capacity(point: Point) {
  if (point.project) return null;
  return point.type === "memory" || point.type === "procedure"
    ? point.assessment_capacity
    : null;
}

export function QuestionCount({ point }: { point: Point }) {
  const { t } = useTranslation();
  const count = capacity(point);
  if (count == null) return null;
  return (
    <span
      title={t("mastery.minimumAttempts")}
      className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-[var(--muted-foreground)]"
    >
      {t("mastery.questionCount", { count })}
    </span>
  );
}

export function ModuleEstimate({ points }: { points: Point[] }) {
  const { t } = useTranslation();
  const main = points.filter((point) => !point.project);
  const known = main.map(capacity).filter((n) => n != null);
  if (!known.length) return null;
  const count = known.reduce((sum, n) => sum + n, 0);
  const questions = t("mastery.questionCount", { count });
  return (
    <span className="text-[11px] font-normal tabular-nums text-[var(--muted-foreground)]">
      {known.length === main.length
        ? t("mastery.questionEstimate", { questions })
        : t("mastery.questionSubtotal", { questions })}
    </span>
  );
}
