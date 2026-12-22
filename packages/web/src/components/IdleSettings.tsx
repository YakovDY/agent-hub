import { DEFAULT_SLEEP_SWEEP_MS, type Project, type Session } from "@agent-hub/contract";
import { type FormEvent, useState } from "react";
import { type PlainKey, t } from "../i18n/uk.ts";
import {
  checkFolder,
  countHidden,
  type DurationParts,
  msOfParts,
  partsOf,
  readCount,
  SWEEP_CHOICE_LABEL,
  SWEEP_PRESETS,
  type SweepChoice,
  sweepChoiceOf,
} from "../state/idle-settings.ts";
import { RadioGroup } from "./AppearanceSettings.tsx";
import { Toggle } from "./Toggle.tsx";

/** What a project's idle settings can change in one `projects.update`. */
export interface IdleChange {
  ignoredFolders?: string[];
  sleepSweepMs?: number | null;
  groupAsleep?: boolean;
}

const CHOICES = ["2h", "12h", "24h", "never", "custom"] as const satisfies readonly SweepChoice[];

const FOLDER_ERROR = {
  empty: "idle.folders.error.empty",
  absolute: "idle.folders.error.absolute",
  parent: "idle.folders.error.parent",
  duplicate: "idle.folders.error.duplicate",
  tooLong: "idle.folders.error.tooLong",
  limit: "idle.folders.error.limit",
} as const satisfies Record<string, PlainKey>;

/** (a) the ignored subfolders: a list with remove buttons and one input to add. */
function IgnoredFolders({
  folders,
  projectId,
  sessions,
  onChange,
}: {
  folders: readonly string[];
  projectId: string;
  sessions: readonly Session[];
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<PlainKey | null>(null);

  function add(event: FormEvent) {
    event.preventDefault();
    const check = checkFolder(text, folders);
    if (!check.ok) {
      setProblem(FOLDER_ERROR[check.reason]);
      return;
    }
    setProblem(null);
    setText("");
    onChange([...folders, check.folder]);
  }

  const draft = checkFolder(text, folders);
  const hidden = draft.ok ? countHidden(sessions, projectId, [draft.folder]) : null;

  return (
    <div className="idle-block">
      <h4>{t("idle.folders.heading")}</h4>
      <p className="muted small">{t("idle.folders.hint")}</p>
      {folders.length === 0 ? (
        <p className="muted small">{t("idle.folders.none")}</p>
      ) : (
        <ul className="idle-folders">
          {folders.map((folder) => (
            <li key={folder}>
              <code>{folder}</code>
              <button
                type="button"
                aria-label={t("idle.folders.remove", { folder })}
                onClick={() => onChange(folders.filter((f) => f !== folder))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="inline" onSubmit={add}>
        <input
          name="ignored-folder"
          aria-label={t("idle.folders.input")}
          placeholder={t("idle.folders.input")}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setProblem(null);
          }}
          aria-invalid={problem !== null}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit">{t("idle.folders.add")}</button>
      </form>
      <p className="muted small">{t("idle.folders.patternHint")}</p>
      {hidden !== null && (
        <p className="muted small" data-testid="ignored-would-hide">
          {t("idle.folders.wouldHide", { n: hidden })}
        </p>
      )}
      {problem !== null && (
        <p className="error small" role="alert">
          {t(problem)}
        </p>
      )}
    </div>
  );
}

/** The days / hours / minutes inputs of the custom duration; they save on blur or Enter. */
export function CustomDuration({ ms, onCommit }: { ms: number; onCommit: (ms: number) => void }) {
  const initial = partsOf(ms);
  const [parts, setParts] = useState<Record<keyof DurationParts, string>>({
    days: String(initial.days),
    hours: String(initial.hours),
    minutes: String(initial.minutes),
  });

  function commit(event?: FormEvent) {
    event?.preventDefault();
    const clamped = msOfParts({
      days: readCount(parts.days),
      hours: readCount(parts.hours),
      minutes: readCount(parts.minutes),
    });
    const next = partsOf(clamped);
    setParts({
      days: String(next.days),
      hours: String(next.hours),
      minutes: String(next.minutes),
    });
    if (clamped !== ms) onCommit(clamped);
  }

  const field = (key: keyof DurationParts, label: PlainKey, max: number) => (
    <label className="idle-count">
      <input
        type="number"
        name={`sweep-${key}`}
        inputMode="numeric"
        min={0}
        max={max}
        value={parts[key]}
        onChange={(e) => setParts({ ...parts, [key]: e.target.value })}
        onBlur={() => commit()}
      />
      <span>{t(label)}</span>
    </label>
  );

  return (
    <form className="idle-custom" onSubmit={commit} aria-label={t("idle.sweep.customLabel")}>
      {field("days", "idle.sweep.days", 365)}
      {field("hours", "idle.sweep.hours", 23)}
      {field("minutes", "idle.sweep.minutes", 59)}
      <span className="muted small">{t("idle.sweep.range")}</span>
    </form>
  );
}

/** (b) "Прибирати сплячі через": presets, never, or a custom duration. */
export function SweepChoiceControl({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (ms: number | null) => void;
}) {
  const stored = sweepChoiceOf(value);
  // Picking "Власний час" opens the inputs at once; nothing is saved until a number changes.
  const [pickedCustom, setPickedCustom] = useState(false);
  const shown: SweepChoice = pickedCustom ? "custom" : stored;

  function choose(next: SweepChoice) {
    setPickedCustom(next === "custom");
    if (next === "never") onChange(null);
    else if (next !== "custom") {
      const preset = SWEEP_PRESETS.find((p) => p.id === next);
      if (preset) onChange(preset.ms);
    }
  }

  return (
    <div className="idle-block">
      <h4>{t("idle.sweep.heading")}</h4>
      <p className="muted small">{t("idle.sweep.hint")}</p>
      <RadioGroup
        label={t("idle.sweep.heading")}
        values={CHOICES}
        value={shown}
        className="seg"
        onChange={choose}
        render={(choice) => t(SWEEP_CHOICE_LABEL[choice])}
      />
      {shown === "custom" && (
        <CustomDuration
          key={value ?? "none"}
          ms={value ?? DEFAULT_SLEEP_SWEEP_MS}
          onCommit={(ms) => onChange(ms)}
        />
      )}
    </div>
  );
}

/**
 * FB-50: the "Ігнорування та сон" area of a project row: ignored subfolders, the auto-sweep time
 * for asleep sessions and the grouping switch. A native `<details>`, so it opens with Enter and
 * Space; every change is one `projects.update` through `onChange`.
 */
export function IdleSettings({
  project,
  sessions = [],
  onChange,
  foldersOwner,
}: {
  /** FB-83: the computer that owns the project: its ignored folders are shown, not changed. */
  foldersOwner?: string | undefined;
  project: Project;
  sessions?: readonly Session[];
  onChange: (change: IdleChange) => void;
}) {
  return (
    <details className="idle-settings">
      <summary>{t("idle.summary")}</summary>
      <div className="idle-body">
        {foldersOwner === undefined ? (
          <IgnoredFolders
            folders={project.ignoredFolders}
            projectId={project.projectId}
            sessions={sessions}
            onChange={(ignoredFolders) => onChange({ ignoredFolders })}
          />
        ) : (
          <div className="idle-block">
            <h4>{t("idle.folders.heading")}</h4>
            <p className="muted small">{t("machines.project.folders", { name: foldersOwner })}</p>
            {project.ignoredFolders.length > 0 && (
              <ul className="idle-folders">
                {project.ignoredFolders.map((folder) => (
                  <li key={folder}>
                    <code>{folder}</code>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <SweepChoiceControl
          value={project.sleepSweepMs}
          onChange={(sleepSweepMs) => onChange({ sleepSweepMs })}
        />
        <div className="idle-block">
          <Toggle
            checked={project.groupAsleep}
            onChange={(groupAsleep) => onChange({ groupAsleep })}
            label={t("idle.group")}
          />
        </div>
      </div>
    </details>
  );
}
