/**
 * Copies text to the phone's clipboard. False when that fails.
 *
 * Imported on use, not at the top of a file: an app built before
 * expo-clipboard was added has no native module, and a top-level import would
 * throw when the chat opens rather than when Copy is pressed.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    const Clipboard = await import("expo-clipboard");
    return await Clipboard.setStringAsync(text);
  } catch {
    return false;
  }
}

/** A reply as plain text: the bold markers Fin writes are for the screen, not for pasting. */
export function plainReply(markdown: string): string {
  return markdown.replace(/\*\*/g, "");
}

/** "29 Sep 2026, 21:26" in the phone's own time zone. */
export function messageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getDate()} ${month} ${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
