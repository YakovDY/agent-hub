/**
 * FB-121: puts the focus into the composer of the chat that is about to open. The panel is a lazy
 * chunk, so the box is looked for frame by frame for a few seconds; only the composer that
 * continues a session is taken, never the one of the chat shown before.
 */
import { t } from "../i18n/uk.ts";

export function focusComposer(path: string, frames = 180): void {
  requestAnimationFrame(() => {
    if (window.location.pathname !== path) return;
    const box = document.querySelector<HTMLTextAreaElement>(
      `form[aria-label="${t("composer.continueForm")}"] textarea`,
    );
    if (box !== null) box.focus();
    else if (frames > 1) focusComposer(path, frames - 1);
  });
}
