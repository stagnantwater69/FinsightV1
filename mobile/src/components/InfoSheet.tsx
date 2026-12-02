import type { ReactNode } from "react";
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CONTENT_WIDTH, ContentScrollView } from "./ContentScrollView";
import { RisingSheet } from "./RisingSheet";
import { T } from "./ui";
import { useTheme } from "../context/ThemeContext";
import { useReducedMotion } from "../lib/useReducedMotion";
import { radius, space } from "../theme/tokens";

/**
 * What every ⓘ opens: a sheet rising from the bottom, at least a quarter of
 * the screen tall, so an explanation never pushes the card's figures around.
 * No close button: tapping outside the sheet or the back button closes it.
 */
export function InfoSheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  return (
    <Modal visible={visible} transparent animationType={reducedMotion ? "none" : "fade"} statusBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: t.scrim, justifyContent: "flex-end", paddingTop: insets.top + space.md }}>
        <RisingSheet>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={StyleSheet.absoluteFill} />
          <ContentScrollView
            accessibilityViewIsModal
            // VoiceOver can't reach the backdrop behind a modal view; its escape gesture closes instead.
            onAccessibilityEscape={onClose}
            onStartShouldSetResponder={() => true}
            style={{ maxHeight: "90%", flexGrow: 0, width: "100%", maxWidth: CONTENT_WIDTH, alignSelf: "center", backgroundColor: t.surfaceRaised, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl }}
            contentContainerStyle={{
              minHeight: Math.round(height * 0.25),
              backgroundColor: t.surfaceRaised,
              paddingTop: space.md,
              paddingHorizontal: space.lg,
              paddingBottom: insets.bottom + space.lg,
              gap: space.md,
            }}
          >
            <View style={{ alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: t.borderStrong }} />
            <T variant="title" accessibilityRole="header">{title}</T>
            <View style={{ flexGrow: 1, gap: space.md }}>{children}</View>
          </ContentScrollView>
        </RisingSheet>
      </View>
    </Modal>
  );
}
