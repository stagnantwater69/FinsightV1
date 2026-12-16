import { InsightsTabs } from "../components/AppShell";
import { PageHead } from "../components/ui";

// Left blank on purpose (2026-12-17): the Recovery Target content is being redesigned.
export function RecoveryTargetPage() {
  return (
    <div>
      <InsightsTabs />
      <PageHead title="Recovery target" />
    </div>
  );
}
