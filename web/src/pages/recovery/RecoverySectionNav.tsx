import {
  CircleGauge,
  History,
  ListChecks,
  Target,
} from "lucide-react";
import { SectionNav, type SectionNavItem } from "../../components/SectionNav";

export function RecoverySectionNav({
  showCheckpoints,
  showDailyPlan,
}: {
  showCheckpoints: boolean;
  showDailyPlan: boolean;
}) {
  const items: SectionNavItem[] = [
    { href: "#recovery-overview", label: "Overview", icon: CircleGauge },
    ...(showDailyPlan
      ? [
          {
            href: "#remaining-recovery-target",
            label: "Daily plan",
            icon: Target,
          },
        ]
      : []),
    ...(showCheckpoints
      ? [
          {
            href: "#recovery-checkpoints",
            label: "Checkpoints",
            icon: ListChecks,
          },
        ]
      : []),
    { href: "#daily-coverage", label: "Daily history", icon: History },
  ];

  return <SectionNav ariaLabel="Recovery target sections" items={items} />;
}
