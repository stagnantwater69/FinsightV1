import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftRight, Bell, ChartNoAxesCombined, Target } from "lucide-react";
import { Button } from "../../components/Button";
import type { BudgetTarget } from "../../lib/types";
import { BudgetPlan } from "./BudgetPlan";
import { BudgetAlerts } from "./BudgetAlerts";
import History from "./BudgetHistory";

const tools = [
  { id: "history", label: "Trend and history", icon: ChartNoAxesCombined },
  { id: "goal", label: "Set a goal", icon: Target },
  { id: "transfer", label: "Move budget", icon: ArrowLeftRight },
  { id: "alerts", label: "Budget alerts", icon: Bell },
] as const;

export type BudgetToolProps = {
  profileId: number;
  data: BudgetTarget;
  replace: (data: BudgetTarget) => void;
  reload: () => Promise<void>;
};

export function BudgetTools(props: BudgetToolProps) {
  const [active, setActive] = useState<(typeof tools)[number]["id"] | null>(null);
  const [saving, setSaving] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const { categories, availability, total } = props.data;
  const canPlan = categories.length > 0 && availability?.status !== "review" && availability?.status !== "unavailable";
  const visible = tools.filter(({ id }) => {
    if (id === "goal") return canPlan;
    if (id === "transfer") return canPlan && categories.length > 1 && total.budget > 0;
    return true;
  });
  const selected = visible.find(tool => tool.id === active)?.id;
  const close = () => setActive(null);

  useLayoutEffect(() => {
    if (!active && !saving) {
      trigger.current?.focus();
      trigger.current = null;
    }
  }, [active, saving]);
  return (
    <div className="mt-4 border-t border-paper-200 pt-2">
      <div className="grid grid-cols-2 gap-1 sm:flex sm:flex-wrap">
        {visible.map(({ id, label, icon: Icon }) => (
          <Button
            key={id} type="button" variant={active === id ? "secondary" : "ghost"} size="sm"
            aria-expanded={active === id} aria-controls="budget-tool"
            onClick={event => {
              trigger.current = event.currentTarget;
              setActive(active === id ? null : id);
            }} disabled={saving}
          >
            <Icon size={16} aria-hidden className="shrink-0" />{label}
          </Button>
        ))}
      </div>
      <div id="budget-tool" hidden={!selected} className="mt-3 border-t border-paper-200 pt-4">
        {selected === "history" ? <History key={props.data.month} profileId={props.profileId} budget={props.data} /> : null}
        {selected === "alerts" ? <BudgetAlerts profileId={props.profileId} setSaving={setSaving} onClose={close} /> : null}
        {selected === "goal" || selected === "transfer" ? (
          <BudgetPlan key={`${selected}-${props.data.total.recommended > 0}`} {...props} transfer={active === "transfer"} setSaving={setSaving} onClose={close} />
        ) : null}
      </div>
    </div>
  );
}
