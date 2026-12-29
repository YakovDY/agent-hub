/**
 * FB-83 R6: another computer that takes no files: its hub is too old, it is away, or its agent
 * takes none. A paste or a drop says so in a line instead of doing nothing (a dropped file would
 * even replace the page); with an old hub the attach button is there and says so too.
 */
import { CORE_BYTES_FEATURE, type ProviderMachine } from "@agent-hub/contract";
import { type ClipboardEvent, type DragEvent, useState } from "react";
import { t } from "../i18n/uk.ts";
import { dragHasFiles, pastedFiles } from "./attachments-model.ts";

/** Why no file can go to that computer. */
export function noFilesText(machine: ProviderMachine): string {
  const name = machine.label || t("machines.unnamed");
  if (machine.link !== "online") return t("files.far.away", { name });
  return machine.features?.includes(CORE_BYTES_FEATURE)
    ? t("files.far.noAgent", { name })
    : t("files.far.old", { name });
}

/** The hub there is linked but predates files: the one case that keeps a (dead) attach button. */
export function tooOldForFiles(machine: ProviderMachine | null | undefined): boolean {
  return (
    machine != null && machine.link === "online" && !machine.features?.includes(CORE_BYTES_FEATURE)
  );
}

export function useNoFiles(
  machine: ProviderMachine | null | undefined,
  /** FB-131: told each refusal's words, for a caller that draws them elsewhere. */
  onRefused?: (notice: string) => void,
): {
  handlers: {
    onPaste?: (event: ClipboardEvent) => void;
    onDragOver?: (event: DragEvent) => void;
    onDrop?: (event: DragEvent) => void;
  };
  notice: string | null;
  /** The user asked to attach: say why not. */
  refuse: () => void;
} {
  const [refused, setRefused] = useState(false);
  const refuse = () => {
    setRefused(true);
    if (machine) onRefused?.(noFilesText(machine));
  };
  if (!machine) return { handlers: {}, notice: null, refuse };
  return {
    notice: refused ? noFilesText(machine) : null,
    refuse,
    handlers: {
      onPaste(event) {
        const files = pastedFiles(
          [...event.clipboardData.files],
          event.clipboardData.getData("text/plain"),
        );
        if (files.length === 0) return;
        event.preventDefault();
        refuse();
      },
      onDragOver(event) {
        if (dragHasFiles(event.dataTransfer?.types)) event.preventDefault();
      },
      onDrop(event) {
        if (!dragHasFiles(event.dataTransfer?.types)) return;
        event.preventDefault();
        refuse();
      },
    },
  };
}
