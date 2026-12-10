import * as ImagePicker from "expo-image-picker";
import { useState } from "react";
import { Image, View } from "react-native";
import { useTheme } from "../context/ThemeContext";
import { api, errorMessage } from "../lib/api";
import { pesos } from "../lib/planLimit";
import type { OwnerPayment, PaymentChannel, SubscriptionSummary } from "../lib/types";
import { font, radius, space, typeScale } from "../theme/tokens";
import { DateField } from "./DateField";
import { SubpageCard } from "./SubpageKit";
import { Button, Callout, ErrorNote, Field, SegmentedControl, T } from "./ui";

const CHANNEL_LABEL: Record<PaymentChannel, string> = { GOTYME: "GoTyme", MAYA: "Maya" };
const PROOF_MAX_BYTES = 5 * 1024 * 1024;
const PROOF_TYPES = ["image/jpeg", "image/png", "image/webp"];

function manilaToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
}

function longDate(iso: string) {
  return new Date(iso.length === 10 ? `${iso}T00:00:00+08:00` : iso).toLocaleDateString("en-PH", {
    timeZone: "Asia/Manila",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function describe(payment: OwnerPayment) {
  return `${pesos(payment.amountCentavos)} by ${CHANNEL_LABEL[payment.channel]}, reference ${payment.reference}, paid ${longDate(payment.paidOn)}`;
}

/** Same flow and wording as web/src/components/PlusPayment.tsx. An administrator approves each payment by hand. */
export function PlusPayment({ summary, onSent }: { summary: SubscriptionSummary; onSent: () => void }) {
  const t = useTheme();
  const accounts = summary.paymentAccounts;
  const channels = (Object.keys(accounts) as PaymentChannel[]).filter((channel) => accounts[channel] !== null);
  const latest = summary.payments[0] ?? null;
  const price = summary.catalogue.plus.priceCentavos;

  const [channel, setChannel] = useState<PaymentChannel>(channels[0] ?? "GOTYME");
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState(String(price / 100));
  const [paidOn, setPaidOn] = useState(manilaToday());
  const [proof, setProof] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [errors, setErrors] = useState<{ reference?: string; amount?: string; proof?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function pickProof() {
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.9 });
    const asset = res.canceled ? null : res.assets[0];
    if (!asset) return;
    if (asset.fileSize && asset.fileSize > PROOF_MAX_BYTES) {
      setErrors((prev) => ({ ...prev, proof: "That image is over 5MB. Choose a smaller screenshot." }));
      return;
    }
    if (asset.mimeType && !PROOF_TYPES.includes(asset.mimeType)) {
      setErrors((prev) => ({ ...prev, proof: "Choose a JPEG, PNG or WebP screenshot." }));
      return;
    }
    setErrors((prev) => ({ ...prev, proof: undefined }));
    setProof(asset);
  }

  async function submit() {
    if (busy) return;
    const next = {
      reference: reference.trim().length < 6 ? "Enter the reference number from your receipt." : undefined,
      amount: !(Number(amount) > 0) ? "Enter the amount you sent." : undefined,
      proof: proof ? undefined : "Attach the screenshot of your payment.",
    };
    setErrors(next);
    if (next.reference || next.amount || next.proof) return;
    const form = new FormData();
    form.append("channel", channel);
    form.append("reference", reference.trim());
    form.append("amount", Number(amount).toFixed(2));
    form.append("paidOn", paidOn);
    // React Native's FormData takes {uri,name,type}; there is no File here.
    form.append("proof", { uri: proof!.uri, name: proof!.fileName ?? "payment.jpg", type: proof!.mimeType ?? "image/jpeg" } as any);
    setBusy(true);
    try {
      await api.upload("/subscription/payments", form);
      setReference("");
      setProof(null);
      onSent();
    } catch (err) {
      setErrors({ form: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  const statusBox = latest ? (
    <View style={{ gap: space.xs, padding: space.md, borderRadius: radius.md, backgroundColor: t.surfaceMuted }}>
      <T style={{ fontFamily: font.sansSemibold, color: latest.status === "REJECTED" ? t.statusText.critical : t.textPrimary }}>
        {latest.status === "PENDING" ? "Waiting for review" : latest.status === "REJECTED" ? "Not approved" : "Approved"}
      </T>
      <T style={{ color: t.textSecondary }}>
        {latest.status === "PENDING"
          ? `${describe(latest)}. An administrator checks it against your screenshot, and Plus starts when they approve it.`
          : `${describe(latest)}.`}
      </T>
      {latest.status === "REJECTED" && latest.rejectReason ? <T style={{ color: t.textPrimary }}>{`Reason: ${latest.rejectReason}`}</T> : null}
      {latest.status === "REJECTED" ? <T style={{ color: t.textSecondary }}>If you did pay, send it again below with the details from your receipt.</T> : null}
    </View>
  ) : null;

  return (
    <SubpageCard title={summary.plan === "PLUS" ? "Renew Plus" : "Pay for Plus"}>
      <View style={{ gap: space.md }}>
        {statusBox}
        {latest?.status === "PENDING" ? null : channels.length === 0 ? (
          <Callout tone="warn">Payment accounts aren't set up yet, so Plus can't be paid for right now.</Callout>
        ) : (
          <>
            <T style={{ color: t.textSecondary }}>
              {`Send ${pesos(price)} to one of these accounts, then tell us about the payment below. Plus runs ${summary.catalogue.plus.periodDays} days from approval, or from the end of your current Plus if it is still running.`}
            </T>
            {channels.map((key) => (
              <View key={key} style={{ padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: t.border }}>
                <T style={{ fontFamily: font.sansSemibold, color: t.textPrimary }}>{CHANNEL_LABEL[key]}</T>
                <T style={{ color: t.textSecondary }}>{accounts[key]!.name}</T>
                <T selectable style={{ fontFamily: font.mono, color: t.textPrimary }}>{accounts[key]!.number}</T>
                {summary.paymentQr[key] ? (
                  <>
                    <Image
                      accessible
                      source={{ uri: summary.paymentQr[key]! }}
                      accessibilityLabel={`${CHANNEL_LABEL[key]} QR code for ${accounts[key]!.name}`}
                      style={{ width: 160, height: 160, marginTop: space.sm, borderRadius: radius.sm, backgroundColor: "#ffffff" }}
                      resizeMode="contain"
                    />
                    <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>Screenshot it, then open the screenshot from your banking app's QR scanner.</T>
                  </>
                ) : null}
              </View>
            ))}
            <T style={{ color: t.textSecondary }}>Send from GCash, Maya or any bank app through InstaPay.</T>
            {channels.length > 1 ? (
              <SegmentedControl
                accessibilityLabel="Sent to"
                options={channels.map((key) => ({ label: CHANNEL_LABEL[key], value: key }))}
                value={channel}
                onChange={setChannel}
              />
            ) : null}
            <Field
              label="Reference number"
              value={reference}
              onChangeText={setReference}
              hint="As shown on your transfer receipt."
              error={errors.reference}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={40}
              editable={!busy}
            />
            <Field label="Amount sent" value={amount} onChangeText={setAmount} error={errors.amount} keyboardType="decimal-pad" editable={!busy} />
            <DateField label="Date paid" value={paidOn} onChange={setPaidOn} disabled={busy} />
            <View style={{ gap: space.xs }}>
              <T style={{ fontFamily: font.sansSemibold, color: t.textPrimary }}>Screenshot of the payment</T>
              <T style={{ fontSize: typeScale.bodySm, color: t.textMuted }}>
                Only FinSight's administrators see it. It is deleted a year after they decide.
              </T>
              <Button variant="secondary" title={proof ? "Choose a different screenshot" : "Choose the screenshot"} onPress={() => void pickProof()} disabled={busy} />
              {proof ? <T style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>{proof.fileName ?? "Screenshot chosen"}</T> : null}
              {errors.proof ? <ErrorNote>{errors.proof}</ErrorNote> : null}
            </View>
            {errors.form ? <ErrorNote>{errors.form}</ErrorNote> : null}
            <Button title={busy ? "Sending…" : "Send for review"} onPress={() => void submit()} disabled={busy} loading={busy} />
          </>
        )}
        {summary.payments.length > 1 ? (
          <View style={{ gap: space.xs }}>
            <T style={{ fontFamily: font.sansSemibold, color: t.textMuted }}>Earlier payments</T>
            {summary.payments.slice(1).map((payment) => (
              <T key={payment.id} style={{ fontSize: typeScale.bodySm, color: t.textSecondary }}>
                {`${longDate(payment.paidOn)} · ${CHANNEL_LABEL[payment.channel]} · ${pesos(payment.amountCentavos)} · ${payment.status === "APPROVED" ? "Approved" : payment.status === "REJECTED" ? "Not approved" : "Waiting"}`}
              </T>
            ))}
          </View>
        ) : null}
      </View>
    </SubpageCard>
  );
}
