/**
 * Tabs of one browser tell each other when access may have changed. The message carries nothing:
 * every tab that hears it asks the database itself.
 */
const CHANNEL = "cloudledger.access";

export function askOtherTabs(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage("check");
  channel.close();
}

export function onAskedByOtherTab(listener: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = listener;
  return () => channel.close();
}
