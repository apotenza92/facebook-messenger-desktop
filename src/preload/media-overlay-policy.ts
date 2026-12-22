import { type MessagesViewportMode } from "./messages-viewport-policy";

export type MediaOverlaySignals = {
  path: string;
  modeFromPath: MessagesViewportMode;
  threadSubtabRoute: boolean;
  hasDismissAction: boolean;
  dismissCount: number;
  hasDownloadAction: boolean;
  downloadCount: number;
  hasDialogDownloadAction: boolean;
  hasShareAction: boolean;
  shareCount: number;
  hasNavigationAction: boolean;
  navigationCount: number;
  hasLargeMedia: boolean;
};

export function evaluateMediaOverlayVisible(
  signals: MediaOverlaySignals,
): boolean {
  if (signals.modeFromPath === "media") {
    return true;
  }

  if (signals.threadSubtabRoute || !signals.hasDismissAction) {
    return false;
  }

  // A real navigation-only viewer exposes both edge controls. One generic
  // Previous/Back match can also appear beside large inline media in a chat.
  return (
    (signals.hasDismissAction &&
      signals.hasNavigationAction &&
      signals.navigationCount >= 2 &&
      signals.hasLargeMedia) ||
    // Inline attachments can supply several Save/Download matches beside a
    // generic Back button. Look for a viewer toolbar or dialog as well.
    (signals.hasDownloadAction &&
      signals.hasLargeMedia &&
      (signals.hasShareAction || signals.hasDialogDownloadAction))
  );
}
