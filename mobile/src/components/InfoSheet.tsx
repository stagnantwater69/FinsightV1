import type { ReactNode } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CONTENT_WIDTH, ContentScrollView } from "./ContentScrollView";
import { TAP_FLOOR } from "./touchTarget";
import { T } from "./ui";
import { useTheme } from "../context/ThemeContext";
import { useReducedMotion } from "../lib/useReducedMotion";
import { radius, space } from "../theme/tokens";

/**
 * What every ⓘ opens: a popup centred on the screen, same as the web (i).
 * It closes on the ×, a tap outside it, or the back button.
 */
export function InfoSheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  return (
    <Modal visible={visible} transparent animationType={reducedMotion ? "none" : "fade"} statusBarTranslucent onRequestClose={onClose}>
      <View
        style={{
          flex: 1,
          backgroundColor: t.scrim,
          justifyContent: "center",
          paddingTop: insets.top + space.lg,
          paddingBottom: insets.bottom + space.lg,
          paddingHorizontal: space.lg,
        }}
      >
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={StyleSheet.absoluteFill} />
        <ContentScrollView
          accessibilityViewIsModal
          // VoiceOver can't reach the backdrop behind a modal view; its escape gesture closes instead.
          onAccessibilityEscape={onClose}
          onStartShouldSetResponder={() => true}
          style={{ flexGrow: 0, flexShrink: 1, width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center", backgroundColor: t.surfaceRaised, borderRadius: radius.xl }}
          contentContainerStyle={{ padding: space.lg, gap: space.md }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <T variant="title" accessibilityRole="header" style={{ flex: 1 }}>{title}</T>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={`Close ${title}`}
              hitSlop={8}
              style={({ pressed }) => ({ minHeight: TAP_FLOOR, minWidth: TAP_FLOOR, marginVertical: -space.sm, marginRight: -space.sm, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
            >
              <Ionicons name="close" size={22} color={t.textMuted} />
            </Pressable>
          </View>
          <View style={{ gap: space.md }}>{children}</View>
        </ContentScrollView>
      </View>
    </Modal>
  );
}
