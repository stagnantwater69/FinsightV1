import type { ReactNode } from "react";
import { Image, Pressable, ScrollView, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, T } from "../../../components/ui";
import { useTheme } from "../../../context/ThemeContext";
import { font, radius, space, typeScale } from "../../../theme/tokens";
import type { CapturedPage } from "./types";

/** The review's opening card: every page that was read, each opening the evidence viewer. */
export function ReviewPhotos({ pages, onInspect, children }: { pages: CapturedPage[]; onInspect: (pageIndex: number) => void; children?: ReactNode }) {
  const { ink, paper } = useTheme();
  return (
    pages.length > 0 ? (
      <Card>
        <T variant="title" style={{ marginBottom: 2 }}>Check the details</T>
        <T variant="caption" style={{ marginBottom: space.md }}>
          {pages.length === 1 ? "Tap the photo to compare it with what FinSight read." : "Tap a page to compare it with what FinSight read."}
        </T>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={{ flexDirection: "row", gap: space.sm }}>
            {pages.map((p, i) => (
              <Pressable
                key={p.key}
                accessibilityRole="button"
                accessibilityLabel={pages.length === 1 ? "Inspect receipt image" : `Inspect receipt page ${i + 1} of ${pages.length}`}
                onPress={() => onInspect(i)}
                style={{
                  // One page gets room to be read at a glance; several stay a strip.
                  width: pages.length === 1 ? 132 : 96,
                  height: pages.length === 1 ? 176 : 128,
                  borderRadius: radius.sm,
                  overflow: "hidden",
                  backgroundColor: paper[100],
                  borderWidth: 1,
                  borderColor: ink[200],
                }}
              >
                {p.uri ? (
                  <Image
                    source={{ uri: p.uri }}
                    style={{ width: "100%", height: "100%" }}
                    resizeMode="cover"
                    accessible={false}
                    accessibilityIgnoresInvertColors
                  />
                ) : (
                  <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: space.xs, padding: space.xs }}>
                    <Ionicons name="receipt-outline" size={24} color={ink[500]} />
                    <T variant="caption" style={{ color: ink[600], textAlign: "center" }}>Open stored image</T>
                  </View>
                )}
                {pages.length > 1 ? (
                  <View
                    style={{
                      position: "absolute",
                      top: 4,
                      left: 4,
                      backgroundColor: "rgba(255,255,255,0.9)",
                      borderRadius: radius.full,
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                    }}
                  >
                    <T style={{ fontSize: typeScale.micro, fontFamily: font.monoMedium, color: ink[700] }}>{i + 1}</T>
                  </View>
                ) : null}
              </Pressable>
            ))}
          </View>
        </ScrollView>
        {children}
      </Card>
    ) : (
      <Card>
        <T variant="title" style={{ marginBottom: 2 }}>Check the details</T>
        <T variant="caption">
          Receipt scanned. Review the details before saving.
        </T>
        {children}
      </Card>
    )
  );
}
