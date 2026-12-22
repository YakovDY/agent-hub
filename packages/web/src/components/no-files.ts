/**
 * FB-83 R5: files do not travel to another computer yet. A paste or a drop of one says so in a
 * line instead of doing nothing (a dropped file would even replace the page).
 */
import type { ProviderMachine } from "@agent-hub/contract";
import { type ClipboardEvent, type DragEvent, useState } from "react";
import { t } from "../i18n/uk.ts";
import { dragHasFiles, pastedFiles } from "./attachments-model.ts";

export function useNoFiles(machine: ProviderMachine | null | undefined): {
  handlers: {
    onPaste?: (event: ClipboardEvent) => void;
    onDragOver?: (event: DragEvent) => void;
    onDrop?: (event: DragEvent) => void;
  };
  notice: string | null;
} {
  const [refused, setRefused] = useState(false);
  if (!machine) return { handlers: {}, notice: null };
  return {
    notice: refused ? t("outcome.noFiles", { name: machine.label }) : null,
    handlers: {
      onPaste(event) {
        const files = pastedFiles(
          [...event.clipboardData.files],
          event.clipboardData.getData("text/plain"),
        );
        if (files.length === 0) return;
        event.preventDefault();
        setRefused(true);
      },
      onDragOver(event) {
        if (dragHasFiles(event.dataTransfer?.types)) event.preventDefault();
      },
      onDrop(event) {
        if (!dragHasFiles(event.dataTransfer?.types)) return;
        event.preventDefault();
        setRefused(true);
      },
    },
  };
}
