/**
 * FB-72 S1: the model and effort picker. A field-style trigger opens a popover (a bottom sheet
 * on a phone-width screen) with a model radiogroup and an effort radiogroup; a click commits at
 * once and the popover stays open for the second choice. Logic lives in the `-model` module.
 */
import type { EffortLevel, ProjectModels } from "@agent-hub/contract";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/uk.ts";
import { type ChipView, chipAriaName } from "./composer-chip-model.ts";
import {
  applyModel,
  barHeight,
  chosenModel,
  defaultEffortOf,
  effortOptions,
  effortWord,
  filledBars,
  foldModels,
  glyphBarHeight,
  levelsOf,
  opensPicker,
  type PickerValue,
  stepRadio,
  triggerText,
} from "./model-effort-picker-model.ts";
import { type PopoverPlacement, placePopover } from "./popover-place.ts";

const NARROW = "(max-width: 520px)";
/** The popover's width (UX FB-72 §3.3), narrowed to the viewport by `placePopover`. */
const POPOVER_WIDTH = 320;

/**
 * FB-75: the open popover or sheet lives in a top-level layer on `document.body`, so the
 * conversation panel's clipping, its scrolling foot and the composer's container query (which
 * makes the composer the containing block of fixed descendants) cannot cut or misplace it.
 */
export function Layer({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

/** True on a phone-width screen; false while rendering on the server. */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const query = window.matchMedia(NARROW);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => (typeof window !== "undefined" && window.matchMedia?.(NARROW).matches) === true,
    () => false,
  );
}

export interface ModelEffortPickerProps {
  models: ProjectModels;
  value: PickerValue;
  /** Called on every click-commit with the whole new value. */
  onChange: (value: PickerValue) => void;
  /** The field's label. */
  label?: string;
  disabled?: boolean;
  /** Shows the current value without a popover. */
  readOnly?: boolean;
  /** Force the sheet (true) or the popover (false); default follows the screen width. */
  sheet?: boolean;
  /** The rows take no pick for now (a message or a continue is on its way); no spinner. */
  locked?: boolean;
  /** The foot note of the popover. */
  note?: string;
  /** FB-72 S2b: the composer chip (a ghost button) in place of the option field. */
  chip?: {
    view: ChipView;
    /** A switch is in flight: spinner, `aria-busy`, rows disabled. */
    busy: boolean;
    /** The trigger's tooltip. */
    title: string;
    /** Why a read-only chip cannot switch (`aria-description`). */
    reason?: string;
  };
  /** The effort group is read-only: this line takes its place (PhpStorm sessions). */
  effortNote?: string;
  /** The model list is still loading or failed: the popover says so instead of the groups. */
  listState?: "ready" | "loading" | "failed";
  onRetry?: () => void;
  /** The popover was opened (FB-84: the chip asks a failed list again). */
  onOpen?: () => void;
  /** A change of this number opens the popover (the ⌥M shortcut). */
  openRequest?: number;
}

function EffortBars({
  levels,
  effort,
}: {
  levels: readonly EffortLevel[];
  effort: EffortLevel | "";
}) {
  const filled = filledBars(levels, effort);
  return (
    <>
      {levels.map((level, index) => (
        <i
          key={level}
          className={index < filled ? "on" : undefined}
          style={{ height: glyphBarHeight(level) }}
        />
      ))}
    </>
  );
}

export function ModelEffortPicker({
  models,
  value,
  onChange,
  label = t("picker.title"),
  disabled = false,
  readOnly = false,
  sheet,
  note = t("picker.foot"),
  locked: rowsLocked,
  chip,
  effortNote,
  listState = "ready",
  onRetry,
  onOpen,
  openRequest,
}: ModelEffortPickerProps) {
  const narrow = useNarrow();
  const asSheet = sheet ?? narrow;
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [announce, setAnnounce] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<PopoverPlacement | null>(null);
  const modelRows = useRef<Array<HTMLButtonElement | null>>([]);
  const effortRows = useRef<Array<HTMLButtonElement | null>>([]);
  const popId = useId();
  const text = triggerText(models, value);
  const levels = levelsOf(models, value.model);
  const options = effortOptions(levels);
  const defaultModel = models.models.find((m) => m.isDefault);
  const { shown, hidden } = foldModels(models, value.model);
  const rows = [
    {
      value: "",
      name: defaultModel
        ? t("picker.defaultRow", { name: defaultModel.displayName })
        : t("picker.defaultRowBare"),
      description: defaultModel?.description,
    },
    ...shown.map((m) => ({ value: m.value, name: m.displayName, description: m.description })),
    ...(showAll
      ? hidden.map((m) => ({ value: m.value, name: m.displayName, description: m.description }))
      : []),
  ];
  const selectedRow = Math.max(
    0,
    rows.findIndex((r) => r.value === value.model),
  );

  const locked = chip?.busy === true || rowsLocked === true;
  const lastRequest = useRef(openRequest);
  useEffect(() => {
    if (openRequest === lastRequest.current) return;
    lastRequest.current = openRequest;
    if (!readOnly && !disabled) setOpen(true);
  }, [openRequest, readOnly, disabled]);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) onOpen?.();
    wasOpen.current = open;
  }, [open, onOpen]);

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  }

  // Place the popover from the trigger's rectangle before it is painted (hidden until then),
  // and again when the page scrolls or resizes or its own content grows ("Показати інші").
  const preferred = chip ? "up" : "down";
  useLayoutEffect(() => {
    if (!open || asSheet) {
      setPlace(null);
      return;
    }
    const measure = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const pop = layer.current?.firstElementChild;
      if (!anchor || !(pop instanceof HTMLElement)) return;
      setPlace(
        placePopover(
          anchor,
          { width: POPOVER_WIDTH, height: pop.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
          preferred,
        ),
      );
    };
    measure();
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && layer.current?.contains(event.target)) return;
      measure();
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", onScroll, true);
    const pop = layer.current?.firstElementChild;
    const grow =
      typeof ResizeObserver !== "undefined" && pop ? new ResizeObserver(() => measure()) : null;
    if (grow && pop) grow.observe(pop);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll, true);
      grow?.disconnect();
    };
  }, [open, asSheet, preferred]);

  // Focus the selected model row once the popover is open and placed (a hidden row takes none).
  const placed = open && (asSheet || place !== null);
  const selectedAtOpen = useRef(selectedRow);
  selectedAtOpen.current = selectedRow;
  useEffect(() => {
    if (placed) modelRows.current[selectedAtOpen.current]?.focus();
  }, [placed]);

  // A press outside closes it; focus leaving the popover (Tab out) closes it too. The popover
  // is in another DOM subtree (the layer), so "inside" is the trigger's root or the layer.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: Event) => {
      if (!(event.target instanceof Node)) return;
      if (root.current?.contains(event.target) || layer.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("focusin", onDown as unknown as EventListener);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("focusin", onDown as unknown as EventListener);
    };
  }, [open]);

  function pickModel(model: string) {
    const result = applyModel(models, value, model);
    setAnnounce(result.reset ? t("picker.effort.reset") : "");
    onChange(result.value);
  }

  function pickEffort(effort: EffortLevel | "") {
    setAnnounce("");
    onChange({ model: value.model, effort });
  }

  function onRadioKey(
    event: KeyboardEvent,
    index: number,
    refs: Array<HTMLButtonElement | null>,
    count: number,
    axis: "vertical" | "horizontal",
    follow?: (target: number) => void,
  ) {
    const target = stepRadio(event.key, index, count, axis);
    if (target === null) return;
    event.preventDefault();
    refs[target]?.focus();
    follow?.(target);
  }

  function onPopoverKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  }

  const dflt = defaultEffortOf(models, value.model);
  const modelName = chosenModel(models, value.model)?.displayName ?? "";
  const liveLevel = value.effort || dflt;
  const liveLine =
    levels.length === 0
      ? t("picker.effort.none")
      : value.effort !== ""
        ? effortWord(value.effort)
        : liveLevel && levels.includes(liveLevel)
          ? `${effortWord(liveLevel)} — ${t("picker.effort.defaultFor", { model: modelName })}`
          : t("picker.effort.default");

  const accessibleName = t("picker.nameOf", {
    value: [text.primary, text.secondary, readOnly ? t("picker.readOnly") : null]
      .filter(Boolean)
      .join(", "),
  });

  const body = (
    <div
      className="picker-pop"
      role="dialog"
      aria-label={t("picker.title")}
      id={popId}
      onKeyDown={onPopoverKey}
    >
      {listState !== "ready" ? (
        <div className="picker-list-state" aria-live="polite">
          {listState === "loading" ? (
            <>
              <span className="visually-hidden">{t("chip.listLoading")}</span>
              <i className="picker-skeleton" aria-hidden="true" />
              <i className="picker-skeleton" aria-hidden="true" />
              <i className="picker-skeleton" aria-hidden="true" />
            </>
          ) : (
            <>
              <p className="muted">{t("chip.listFailed")}</p>
              {onRetry && (
                <button type="button" className="btn-ghost" onClick={onRetry}>
                  {t("chip.listRetry")}
                </button>
              )}
            </>
          )}
        </div>
      ) : null}
      {listState === "ready" && <h4>{t("picker.model")}</h4>}
      {listState === "ready" && (
        <div role="radiogroup" aria-label={t("picker.model")}>
          {rows.map((row, index) => {
            const checked = row.value === value.model;
            return (
              // biome-ignore lint/a11y/useSemanticElements: a two-line button row with the radio pattern
              <button
                type="button"
                key={row.value || "default"}
                role="radio"
                aria-checked={checked}
                className="picker-row"
                disabled={locked}
                tabIndex={index === selectedRow ? 0 : -1}
                ref={(node) => {
                  modelRows.current[index] = node;
                }}
                onClick={() => pickModel(row.value)}
                onKeyDown={(event) =>
                  onRadioKey(event, index, modelRows.current, rows.length, "vertical")
                }
              >
                <b>{row.name}</b>
                {row.description && <span>{row.description}</span>}
              </button>
            );
          })}
          {hidden.length > 0 && (
            <button
              type="button"
              className="picker-row picker-more"
              aria-expanded={showAll}
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? t("picker.hideOthers") : t("picker.showOthers", { count: hidden.length })}
            </button>
          )}
        </div>
      )}
      {listState === "ready" && <hr />}
      {listState === "ready" && <h4>{t("picker.effort")}</h4>}
      {listState !== "ready" ? null : effortNote !== undefined ? (
        <p className="picker-line muted">{effortNote}</p>
      ) : levels.length === 0 ? (
        <p className="picker-line muted">{t("picker.effort.none")}</p>
      ) : (
        <>
          <div className="picker-effort" role="radiogroup" aria-label={t("picker.effort")}>
            {options.map((option, index) => {
              const checked = option === value.effort;
              return (
                // biome-ignore lint/a11y/useSemanticElements: a bar button with the radio pattern
                <button
                  type="button"
                  key={option || "default"}
                  role="radio"
                  aria-checked={checked}
                  aria-label={option === "" ? t("picker.effort.default") : effortWord(option)}
                  title={option === "" ? undefined : option}
                  disabled={locked}
                  className={
                    option === ""
                      ? "picker-pill"
                      : `picker-bar${index <= filledBars(levels, value.effort) && value.effort !== "" ? " on" : ""}`
                  }
                  tabIndex={checked ? 0 : -1}
                  ref={(node) => {
                    effortRows.current[index] = node;
                  }}
                  onClick={() => pickEffort(option)}
                  onKeyDown={(event) =>
                    onRadioKey(
                      event,
                      index,
                      effortRows.current,
                      options.length,
                      "horizontal",
                      (target) => pickEffort(options[target] ?? ""),
                    )
                  }
                >
                  {option === "" ? (
                    t("picker.effort.default")
                  ) : (
                    <i style={{ height: barHeight(option) }} />
                  )}
                </button>
              );
            })}
          </div>
          <p className="picker-line" aria-live="polite">
            {liveLine}
          </p>
        </>
      )}
      {listState === "ready" && effortNote === undefined && levels.length === 0 && (
        <p className="visually-hidden" aria-live="polite">
          {liveLine}
        </p>
      )}
      {announce && (
        <p className="picker-line muted" aria-live="polite">
          {announce}
        </p>
      )}
      <hr />
      <p className="picker-foot muted">{note}</p>
      {asSheet && (
        <button type="button" className="btn-primary picker-done" onClick={() => close(true)}>
          {t("picker.done")}
        </button>
      )}
    </div>
  );

  const trigger_ = chip ? (
    <button
      type="button"
      ref={trigger}
      className={`chipbtn${chip.view.muted ? "" : " chosen"}${readOnly ? " ro" : ""}`}
      aria-haspopup={readOnly ? undefined : "dialog"}
      aria-expanded={readOnly ? undefined : open}
      aria-controls={open ? popId : undefined}
      aria-label={chipAriaName(chip.view, readOnly)}
      aria-description={readOnly ? chip.reason : undefined}
      aria-busy={chip.busy || undefined}
      title={chip.title}
      disabled={disabled}
      onClick={() => !readOnly && setOpen((v) => !v)}
      onKeyDown={(event) => {
        if (!readOnly && opensPicker(event.key)) {
          event.preventDefault();
          setOpen(true);
        }
      }}
    >
      {chip.busy ? (
        <span className="spinner" aria-hidden="true" />
      ) : chip.view.glyph ? (
        <span className="eg" aria-hidden="true">
          <EffortBars levels={chip.view.glyph.levels} effort={chip.view.glyph.level} />
        </span>
      ) : null}
      <span className="chip-text">
        <span>{chip.view.name}</span>
        {chip.view.effort && <span className="chip-effort"> · {chip.view.effort}</span>}
      </span>
      {!readOnly && (
        <span className="caret" aria-hidden="true">
          ▾
        </span>
      )}
    </button>
  ) : (
    <button
      type="button"
      ref={trigger}
      className={`option-field${readOnly ? " ro" : ""}`}
      aria-haspopup={readOnly ? undefined : "dialog"}
      aria-expanded={readOnly ? undefined : open}
      aria-controls={open ? popId : undefined}
      aria-label={accessibleName}
      disabled={disabled}
      onClick={() => !readOnly && setOpen((v) => !v)}
      onKeyDown={(event) => {
        if (!readOnly && opensPicker(event.key)) {
          event.preventDefault();
          setOpen(true);
        }
      }}
    >
      <span className="option-label">{label}</span>
      <span className="option-value">
        <span className="eg" aria-hidden="true">
          <EffortBars levels={levels} effort={value.effort || dflt || ""} />
        </span>
        {text.primary}
      </span>
      {text.secondary && <span className="option-sub">{text.secondary}</span>}
      {!readOnly && (
        <span className="option-caret" aria-hidden="true">
          ▾
        </span>
      )}
    </button>
  );

  return (
    <div className={chip ? "picker picker-chip" : "picker"} ref={root}>
      {trigger_}
      {open && asSheet && (
        <Layer>
          <div className="picker-scrim" onPointerDown={() => close(false)} aria-hidden="true" />
          <div className="picker-sheet" ref={layer}>
            <div className="picker-handle" />
            {body}
          </div>
        </Layer>
      )}
      {open && !asSheet && (
        <Layer>
          <div
            className={`picker-popover${place?.up ? " picker-popover-up" : ""}`}
            ref={layer}
            style={
              place
                ? {
                    top: place.top,
                    left: place.left,
                    width: place.width,
                    maxHeight: place.maxHeight,
                  }
                : { top: 0, left: 0, width: POPOVER_WIDTH, visibility: "hidden" }
            }
          >
            {body}
          </div>
        </Layer>
      )}
    </div>
  );
}
