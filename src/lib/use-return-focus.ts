import { useRef } from "react";

/**
 * Gives keyboard focus back to whatever opened a dialog. Radix only does this for its own
 * trigger element; most dialogs here are opened from state, which left the focus at the top of
 * the page after closing.
 */
export function useReturnFocus({
  onOpenAutoFocus,
  onCloseAutoFocus,
}: {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement;
      // A menu item is gone when the dialog closes; the button of its menu is still there.
      const menu = active?.closest("[role=menu]");
      const from = menu
        ? document.getElementById(menu.getAttribute("aria-labelledby") ?? "")
        : active;
      opener.current = from instanceof HTMLElement && from !== document.body ? from : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event: Event) {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented || !opener.current?.isConnected) return;
      event.preventDefault();
      opener.current.focus();
    },
  };
}
