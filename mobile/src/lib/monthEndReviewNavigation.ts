import { openInTab } from "../navigation/openInTab";
type MonthEndReviewNavigation = {
  navigate(name: string, params?: object): void;
  getState(): { index: number };
  goBack(): void;
  popToTop(): void;
  reset(state: { index: number; routes: Array<{ name: string }> }): void;
  setParams(params: { from: undefined }): void;
};

export function openMonthEndReviewFromRecovery(navigation: Pick<MonthEndReviewNavigation, "navigate">) {
  openInTab(navigation, "More", "MonthEndReview", { from: "RecoveryTarget" });
}

export function returnFromMonthEndReview(navigation: MonthEndReviewNavigation, from?: string) {
  navigation.setParams({ from: undefined });
  if (from === "RecoveryTarget") {
    if (navigation.getState().index > 0) navigation.popToTop();
    else navigation.reset({ index: 0, routes: [{ name: "MoreHome" }] });
    openInTab(navigation, "Insights", "RecoveryTarget");
  } else if (navigation.getState().index > 0) navigation.goBack();
  else navigation.reset({ index: 0, routes: [{ name: "MoreHome" }] });
}
