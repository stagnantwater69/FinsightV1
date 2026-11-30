import { useContext, type ReactNode } from "react";
import { type ScrollViewProps, useWindowDimensions, View } from "react-native";
import { HeaderHeightContext } from "@react-navigation/elements";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Screen } from "./ui";
import { CONTENT_WIDTH, ContentScrollView } from "./ContentScrollView";
import { barAreaHeight } from "./floatingTabBarLayout";
import { CsvKeyboardFrame } from "../screens/records/importCsv/CsvKeyboardFrame";
import { useCsvFooterPadding } from "../screens/records/importCsv/useCsvFooterPadding";
import { useTheme } from "../context/ThemeContext";
import { space } from "../theme/tokens";

export function FormScreen({ children, safeTop = false, keyboardVerticalOffset, overTabBar = true, footer, ...scrollProps }: ScrollViewProps & {
  children: ReactNode;
  safeTop?: boolean;
  keyboardVerticalOffset?: number;
  /** False only where App.tsx hides the floating tab bar (isFullscreenSubpage); elsewhere the bar covers the form's end. */
  overTabBar?: boolean;
  /**
   * Pinned under the scrolling form and lifted with the keyboard, so the
   * save button stays reachable while typing. A decimal pad on iOS has no
   * return key, which leaves this button as the only way to submit.
   */
  footer?: ReactNode;
}) {
  const t = useTheme();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const footerPadding = useCsvFooterPadding();
  return (
    <Screen safeTop={safeTop}>
      <CsvKeyboardFrame keyboardVerticalOffset={keyboardVerticalOffset ?? headerHeight}>
        <ContentScrollView
          {...scrollProps}
          contentContainerStyle={[
            { padding: space.lg, paddingBottom: footer ? space.lg : space.xxl * 2 + (overTabBar ? barAreaHeight(insets.bottom, fontScale) : 0) },
            scrollProps.contentContainerStyle,
          ]}
        >
          {children}
        </ContentScrollView>
        {footer ? (
          <View style={{ borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.surfaceSunken }}>
            <View style={{ width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center", paddingHorizontal: space.lg, paddingTop: space.sm, paddingBottom: overTabBar ? footerPadding : Math.max(insets.bottom, space.md) }}>
              {footer}
            </View>
          </View>
        ) : null}
      </CsvKeyboardFrame>
    </Screen>
  );
}
