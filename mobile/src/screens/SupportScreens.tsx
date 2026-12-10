import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ContentScrollView } from "../components/ContentScrollView";
import { Button, ErrorNote, Field, Screen, SegmentedControl, T } from "../components/ui";
import { SubpageCard, SubpageHeader } from "../components/SubpageKit";
import { useTheme } from "../context/ThemeContext";
import { api, errorMessage } from "../lib/api";
import { SUPPORT_CATEGORY_LABEL, SUPPORT_MAX_LENGTH, formatSupportTime } from "../lib/support";
import type { SupportCategory, SupportTicketDetail, SupportTicketSummary } from "../lib/types";
import type { MoreScreenProps } from "../navigation/types";
import { font, radius, space, typeScale } from "../theme/tokens";

const CATEGORIES = (Object.keys(SUPPORT_CATEGORY_LABEL) as SupportCategory[]).map((value) => ({ value, label: SUPPORT_CATEGORY_LABEL[value] }));

function Page({ title, onBack, children }: { title: string; onBack: () => void; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Screen>
      <SubpageHeader title={title} onBack={onBack} />
      <ContentScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: space.lg, paddingTop: space.xs, paddingBottom: Math.max(insets.bottom, space.lg) + space.lg, gap: space.md }}
      >
        {children}
      </ContentScrollView>
    </Screen>
  );
}

/** Same content as web/src/pages/Support.tsx: new request, then the owner's requests. */
export function SupportScreen({ navigation }: MoreScreenProps<"Support">) {
  const t = useTheme();
  const [tickets, setTickets] = useState<SupportTicketSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState<SupportCategory>("OTHER");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ subject?: string; body?: string; form?: string }>({});

  // Refreshed whenever the screen comes back into view, so a new reply shows without a restart.
  useFocusEffect(
    useCallback(() => {
      let live = true;
      api.get<{ tickets: SupportTicketSummary[] }>("/support/tickets").then(
        (data) => live && setTickets(data.tickets),
        (err: unknown) => live && setError(errorMessage(err)),
      );
      return () => {
        live = false;
      };
    }, []),
  );

  async function send() {
    if (busy) return;
    const next = { subject: subject.trim() ? undefined : "Add a short subject.", body: body.trim() ? undefined : "Describe the problem." };
    setErrors(next);
    if (next.subject || next.body) return;
    setBusy(true);
    try {
      const ticket = await api.post<SupportTicketDetail>("/support/tickets", { subject: subject.trim(), category, body: body.trim() });
      setSubject("");
      setBody("");
      navigation.navigate("SupportTicket", { id: ticket.id });
    } catch (err) {
      setErrors({ form: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="Report a problem" onBack={navigation.goBack}>
      <T style={{ color: t.textSecondary }}>Tell us what went wrong. FinSight's team replies here.</T>
      <SubpageCard title="New request" style={{ gap: space.md }}>
        <Field label="Subject" value={subject} onChangeText={setSubject} error={errors.subject} maxLength={120} editable={!busy} />
        <T style={{ fontFamily: font.sansSemibold, color: t.textPrimary }}>About</T>
        <SegmentedControl accessibilityLabel="About" options={CATEGORIES} value={category} onChange={setCategory} stacked />
        <Field
          label="What happened?"
          hint="Say whether you were on the Android app or the website. Don't include passwords or card numbers."
          value={body}
          onChangeText={setBody}
          error={errors.body}
          multiline
          numberOfLines={5}
          textAlignVertical="top"
          maxLength={SUPPORT_MAX_LENGTH}
          editable={!busy}
        />
        {errors.form ? <ErrorNote>{errors.form}</ErrorNote> : null}
        <Button title={busy ? "Sending…" : "Send to support"} variant="primary" onPress={send} disabled={busy} />
      </SubpageCard>
      <SubpageCard title="Your requests">
        {error ? (
          <ErrorNote>{error}</ErrorNote>
        ) : tickets === null ? (
          <ActivityIndicator color={t.brandText} accessibilityLabel="Loading your requests" />
        ) : tickets.length === 0 ? (
          <T style={{ color: t.textMuted }}>None yet.</T>
        ) : (
          tickets.map((ticket, index) => (
            <Pressable
              key={ticket.id}
              accessibilityRole="button"
              accessibilityLabel={`${ticket.subject}, ${ticket.status === "RESOLVED" ? "resolved" : "open"}${ticket.unread ? `, ${ticket.unread} new` : ""}`}
              onPress={() => navigation.navigate("SupportTicket", { id: ticket.id })}
              style={{ minHeight: 48, paddingVertical: space.sm, borderTopWidth: index ? 1 : 0, borderTopColor: t.border, flexDirection: "row", alignItems: "center", gap: space.md }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <T numberOfLines={1} style={{ fontFamily: font.sansSemibold, color: t.textPrimary }}>{ticket.subject}</T>
                <T style={{ fontSize: typeScale.bodySm, color: t.textMuted }}>
                  {`${ticket.status === "RESOLVED" ? "Resolved" : "Open"} · ${formatSupportTime(ticket.lastMessageAt)}`}
                </T>
              </View>
              {ticket.unread > 0 ? (
                <View style={{ backgroundColor: t.brandText, borderRadius: radius.full, paddingHorizontal: space.sm, paddingVertical: 2 }}>
                  <T style={{ color: t.surface, fontSize: typeScale.caption, fontFamily: font.sansSemibold }}>{`${ticket.unread} new`}</T>
                </View>
              ) : null}
            </Pressable>
          ))
        )}
      </SubpageCard>
    </Page>
  );
}

export function SupportTicketScreen({ navigation, route }: MoreScreenProps<"SupportTicket">) {
  const t = useTheme();
  const { id } = route.params;
  const [ticket, setTicket] = useState<SupportTicketDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const show = useCallback((next: SupportTicketDetail) => {
    setTicket(next);
    const last = next.messages.at(-1);
    // Only replies up to what is on screen count as read.
    if (last) void api.post(`/support/tickets/${next.id}/read`, { upTo: last.id }).catch(() => undefined);
  }, []);

  useEffect(() => {
    api.get<SupportTicketDetail>(`/support/tickets/${id}`).then(show, (err: unknown) => setError(errorMessage(err)));
  }, [id, show]);

  async function send() {
    if (busy) return;
    if (!reply.trim()) {
      setReplyError("Write a message.");
      return;
    }
    setBusy(true);
    setReplyError(null);
    try {
      show(await api.post<SupportTicketDetail>(`/support/tickets/${id}/messages`, { body: reply.trim() }));
      setReply("");
    } catch (err) {
      setReplyError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={ticket?.subject ?? "Request"} onBack={navigation.goBack}>
      {error ? (
        <ErrorNote>{error}</ErrorNote>
      ) : !ticket ? (
        <ActivityIndicator color={t.brandText} accessibilityLabel="Loading the request" />
      ) : (
        <>
          <T style={{ color: t.textSecondary }}>
            {`${SUPPORT_CATEGORY_LABEL[ticket.category]} · ${ticket.status === "RESOLVED" ? "Resolved. Reply to open it again." : "Open"}`}
          </T>
          {ticket.messages.map((message) => (
            <View
              key={message.id}
              style={{
                alignSelf: message.fromAdmin ? "flex-start" : "flex-end",
                maxWidth: "88%",
                borderRadius: radius.lg,
                padding: space.md,
                backgroundColor: message.fromAdmin ? t.surface : t.surfaceMuted,
                borderWidth: message.fromAdmin ? 1 : 0,
                borderColor: t.border,
                gap: space.xs,
              }}
            >
              <T style={{ fontSize: typeScale.caption, color: t.textMuted }}>
                {`${message.fromAdmin ? "FinSight support" : "You"} · ${formatSupportTime(message.createdAt)}`}
              </T>
              <T selectable style={{ color: t.textPrimary }}>{message.body}</T>
            </View>
          ))}
          <Field
            label="Your reply"
            value={reply}
            onChangeText={setReply}
            error={replyError}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
            maxLength={SUPPORT_MAX_LENGTH}
            editable={!busy}
          />
          <Button title={busy ? "Sending…" : "Send"} variant="primary" onPress={send} disabled={busy} />
        </>
      )}
    </Page>
  );
}
