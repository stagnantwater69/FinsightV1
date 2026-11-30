import { useEffect, useRef, useState } from "react";
import { Animated, AppState, Image, Platform, View } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { T } from "./ui";
import { SkeletonBox } from "./Skeleton";
import { useAuth } from "../context/AuthContext";
import { GREETING_FRAMES } from "../lib/greetingFrames";
import {
  advanceGreetingFrame,
  GREETING_FPS,
  GREETING_PAUSE_FRAME,
  GREETING_REST_FRAME,
  GREETING_WRAP_CROSSFADE_MS,
} from "../lib/greetingPlayback";
import { pickHeadline } from "../lib/homeInsight";
import { useReducedMotion } from "../lib/useReducedMotion";
import { useGreetingPaused } from "../lib/greetingMotion";
import { font, radius, space, typeScale } from "../theme/tokens";
import { useTheme } from "../context/ThemeContext";
import type { DashboardSummary } from "../lib/types";

/**
 * The first thing on Home: who is looking, and what time it is for them.
 *
 * THIS USED TO BE TWO CARDS, then a greeting with a hand-animated still, then
 * a greeting playing assets/animatedgreeting.mp4 through a video component. A
 * greeting (person, not business — see below) sat above "At a glance", a
 * separate card of up to four bullet points; the two were merged so a mascot
 * was never floating above an unrelated card with nothing to do.
 *
 * FIN IS NOW A FRAME SEQUENCE, not a video. The whole point of putting a
 * mascot beside a speech bubble was for Fin to look like it is floating on
 * the card, not sitting in a little white rectangle — and no video codec
 * usable here can do that. Standard H.264 MP4 has no alpha channel at all;
 * the codecs that do (WebM+VP9, HEVC-with-alpha) are not both usable on iOS
 * and Android through Expo's video player. `lib/greetingFrames.ts` explains
 * how the source video became 103 already-transparent PNGs; this component
 * just cycles through them like a hand-drawn flipbook, which is the only
 * technique available here that actually gets rid of the background.
 *
 * FIN'S LINE LIVES HERE, beside the mascot. It spent one revision hung off the
 * header's bell instead, on the reasoning that its second-ranked branch was the
 * unread-alert count and the bell's badge already showed that number. Only half
 * of that turned out to be worth keeping: the message reads as something the
 * mascot is SAYING when it sits next to the mascot, and as a notification to
 * clear when it hangs off an alerts icon — and it is advice, not an alert. The
 * de-duplication survived the move back; homeInsight no longer mentions unread
 * alerts at all, because the badge counts them a thumb's width away.
 *
 * It is NOT DISMISSIBLE, which the bell version was. A fold-away speech bubble
 * reads as a notification to get rid of, which is the opposite of what a
 * greeting is for, and this is one short sentence rather than a list anyone
 * would need out of the way.
 *
 * Greets the PERSON, not the business. Everything else on this screen is scoped
 * to whichever business profile is selected — the header, the figures, the
 * charts — and an owner running two stalls switches between them several times
 * a visit. This line is the one part of the screen that stays theirs
 * regardless, which is what makes it read as a welcome rather than as another
 * label on the data.
 *
 * The headline is COMPOSED, NOT GENERATED — see lib/homeInsight for the full
 * reasoning. It costs nothing, works offline, and cannot say anything the data
 * does not.
 */

/** Visible size of Fin beside the greeting: small enough that the figures lead. */
const MASCOT_BOX = 56;

/**
 * Fin's flipbook: the complete greeting wave, on repeat.
 *
 * WHY THIS IS ITS OWN COMPONENT: advancing a frame is a state change, and a
 * state change re-renders whatever component holds it. Held in GreetingHero,
 * every one of the twelve frames a second would re-render the greeting line,
 * the speech bubble and the card around them, for as long as Home is open —
 * which, since the animation never stops, is the whole session. Holding it
 * here means React only ever re-renders the two images below.
 */
function FinFlipbook({ label }: { label: string }) {
  const reduceMotion = useReducedMotion();
  const paused = useGreetingPaused();
  // Reduced motion keeps its calm centred pose; the Settings pause holds the closing wave.
  const still = reduceMotion || paused;
  const stillFrame = reduceMotion ? GREETING_REST_FRAME : GREETING_PAUSE_FRAME;
  const focused = useIsFocused();
  const t = useTheme();
  const [frame, setFrame] = useState(GREETING_REST_FRAME);
  /*
   * The last frame the image has finished drawing. Android blanks an Image
   * while a new source decodes, and on a fresh open none of the frames are
   * decoded yet, so Fin flickered on every tick of the first loop. The frame
   * last drawn is kept underneath until the new one has loaded.
   */
  const [painted, setPainted] = useState(GREETING_REST_FRAME);
  const [ready, setReady] = useState(false);
  const [active, setActive] = useState(() => AppState.currentState === "active");

  /*
   * A ref rather than state, so it survives the effect re-running: leaving the
   * tab and coming back picks the wave up where it was paused instead of
   * snapping Fin back to the opening frame.
   */
  const position = useRef(GREETING_REST_FRAME);
  const failed = useRef(false);

  // Opacity of the outgoing final frame, laid over the restarted wave for one
  // short blend. Parked at 0 the rest of the time, so the overlay is invisible
  // until there is a seam to hide.
  const wrap = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (still || ready || failed.current) return;
    let cancelled = false;
    // RN web prefetch also decodes; its successful result can be undefined.
    void Promise.all(GREETING_FRAMES.map(async (source) => {
      const uri = Platform.OS === "web" ? source.uri : Image.resolveAssetSource(source)?.uri;
      if (!uri) return false;
      // A release APK bundles frames as drawables named with no scheme. They are
      // already on the device, and Android's prefetch cannot parse that name, so
      // asking it to always failed and froze Fin on the rest pose.
      if (!/^[a-z][a-z0-9+.-]*:/i.test(uri)) return true;
      try {
        return (await Image.prefetch(uri)) !== false;
      } catch {
        return false;
      }
    })).then((loaded) => {
      if (cancelled) return;
      if (loaded.every(Boolean)) setReady(true);
      else failed.current = true;
    });
    return () => { cancelled = true; };
  }, [still, ready]);

  useEffect(() => {
    wrap.stopAnimation();
    wrap.setValue(0);
    if (still || !ready) {
      const hold = still ? stillFrame : GREETING_REST_FRAME;
      position.current = hold;
      setFrame(hold);
      return;
    }
    if (!focused || !active) return;

    let current = position.current;
    setFrame(current);
    const id = setInterval(() => {
      const next = advanceGreetingFrame(current, GREETING_FRAMES.length);
      current = next.frame;
      position.current = current;
      if (next.blend) {
        wrap.stopAnimation();
        wrap.setValue(1);
        Animated.timing(wrap, {
          toValue: 0,
          duration: GREETING_WRAP_CROSSFADE_MS,
          useNativeDriver: Platform.OS !== "web",
        }).start();
      }
      setFrame(current);
    }, 1000 / GREETING_FPS);

    return () => {
      clearInterval(id);
      wrap.stopAnimation();
      wrap.setValue(0);
    };
  }, [focused, active, still, stillFrame, ready, wrap]);

  const holdRestPose = () => {
    failed.current = true;
    setReady(false);
    position.current = GREETING_REST_FRAME;
    setFrame(GREETING_REST_FRAME);
  };

  return (
    <View style={{ width: MASCOT_BOX, height: MASCOT_BOX, flexShrink: 0, borderRadius: 12, overflow: "hidden" }}>
      <View style={{ pointerEvents: "none", position: "absolute", top: 5, right: 5, bottom: 5, left: 5, borderRadius: radius.full, backgroundColor: t.brandSurface }} />
      <Image
        testID="fin-underlay"
        source={GREETING_FRAMES[painted]}
        resizeMode="contain"
        fadeDuration={0}
        accessibilityElementsHidden
        importantForAccessibility="no"
        style={{ position: "absolute", width: "100%", height: "100%", opacity: ready && !still && painted !== frame ? 1 : 0 }}
      />
      <Image
        source={GREETING_FRAMES[frame]}
        onLoad={() => setPainted(frame)}
        style={{ width: "100%", height: "100%" }}
        resizeMode="contain"
        fadeDuration={0}
        onError={holdRestPose}
        // The image carries the mascot's name unconditionally now. It used to
        // be announced only when the speech bubble beside it was absent —
        // otherwise the bubble's own "Fin" label said the name a second time
        // for one line. There is no bubble on this card any more.
        //
        // `accessible` is not decoration here: RN only turns an Image into an
        // accessibility element when it is given `alt`, or told to be one. A
        // label on its own left this name unread on both platforms — the same
        // defect as a role on a plain View, in the one place the mascot is
        // supposed to introduce itself.
        accessible
        accessibilityRole="image"
        accessibilityLabel={label}
      />
      {ready && !still ? <Animated.Image
        source={GREETING_FRAMES[GREETING_FRAMES.length - 1]}
        resizeMode="contain"
        fadeDuration={0}
        onError={holdRestPose}
        // Never announced: it is the same mascot as the image underneath it,
        // on screen for a quarter of a second.
        accessibilityElementsHidden
        importantForAccessibility="no"
        style={{
          position: "absolute",
          width: "100%",
          height: "100%",
          opacity: wrap,
        }}
      /> : null}
    </View>
  );
}

/**
 * Read from the device's own clock, so it matches the wall the owner is
 * standing next to rather than the server's timezone. Deliberately not
 * memoised: Home recomputes this on every focus and refresh, so a screen left
 * open across noon corrects itself the next time it is looked at.
 */
function greetingFor(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

/**
 * `summary` is nullable because this renders before the dashboard figures
 * arrive — the date, the greeting and Fin do not depend on them, so there is no
 * reason to make an owner wait on a network response before being welcomed. The
 * panel simply has nothing in it until `summary` lands.
 */
export function GreetingHero({ summary }: { summary: DashboardSummary | null }) {
  const t = useTheme();
  const { profile } = useAuth();
  const now = new Date();
  const greeting = greetingFor(now.getHours());
  const firstName = profile?.firstName?.trim();
  const headline = summary ? pickHeadline(summary) : null;
  // Amber ink only when Fin's line asks the owner to act; otherwise it stays quiet.
  const ink = headline?.tone === "warn" ? t.statusText.warning : t.textSecondary;

  /*
    One compact row, so the money is the first thing on Home: a small Fin, the
    greeting, and Fin's one line under it. The card, the speech bubble and the
    date line made this the tallest thing above the figures.
  */
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
      <FinFlipbook label="Fin, FinSight's mascot" />

      <View style={{ flex: 1 }}>
        {/*
          The NAME is the bold word, not the whole line. "Good evening" is the
          same three words every day at this hour; the name is the only part
          that is about the person reading it, so it carries the weight. Both
          halves are the display face at title size — only the weight changes,
          which is what keeps it one sentence rather than two labels.
        */}
        <T accessibilityRole="header" variant="title" style={{ fontFamily: font.display }}>
          {greeting}
          {firstName ? (
            <>
              {/*
                `variant="title"` on the nested span too, overriding only the
                weight. Left on the default body variant it would carry body's
                own `lineHeight: 22` into a 20pt display line and shift the
                baseline — nested Text inherits the variant it is given, not the
                one it sits inside.
              */}
              , <T variant="title" style={{ fontFamily: font.displayBold }}>{firstName}</T>
            </>
          ) : null}
          !
        </T>
        {headline ? (
          <T style={{ fontSize: typeScale.label, lineHeight: 19, marginTop: 2, color: ink }}>{headline.text}</T>
        ) : (
          // Holds the line's height while the figures load, so the row does not jump.
          <SkeletonBox width="70%" height={9} borderRadius={4} style={{ marginTop: 7, marginBottom: 3 }} />
        )}
      </View>
    </View>
  );
}
