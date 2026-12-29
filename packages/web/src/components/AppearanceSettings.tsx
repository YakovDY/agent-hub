import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { t } from "../i18n/uk.ts";
import { meadowOnOf } from "../meadow-settings/sidebar.ts";
import { type PersistentSettingsStore, useMeadowSettings } from "../meadow-settings/store.ts";
import {
  applyTheme,
  MODES,
  type Mode,
  readThemeChoice,
  THEME_IDS,
  type ThemeChoice,
  type ThemeId,
  writeThemeChoice,
} from "../theme/theme.ts";
import { SettingsCard } from "./SettingsCard.tsx";

const THEME_LABEL = {
  clear: "theme.clear",
  contrast: "theme.contrast",
  warm: "theme.warm",
} as const satisfies Record<ThemeId, "theme.clear" | "theme.contrast" | "theme.warm">;

const MODE_LABEL = {
  system: "theme.mode.system",
  light: "theme.mode.light",
  dark: "theme.mode.dark",
} as const satisfies Record<Mode, "theme.mode.system" | "theme.mode.light" | "theme.mode.dark">;

/** The index a key moves a radio group to: arrows wrap, Home and End jump; null for other keys. */
export function radioKey(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (current + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** One half of a theme card's preview: the theme class re-scopes the tokens, so no extra CSS. */
function PreviewHalf({ theme, mode }: { theme: ThemeId; mode: "light" | "dark" }) {
  return (
    <span className={`tc-half theme-${theme} mode-${mode}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/**
 * A WAI-ARIA radio group of buttons: one tab stop on the checked one, arrows move and choose.
 * `render` draws the content of option `value`.
 */
export function RadioGroup<V extends string>({
  label,
  values,
  value,
  onChange,
  className,
  optionClass,
  render,
}: {
  label: string;
  values: readonly V[];
  value: V;
  onChange: (next: V) => void;
  className: string;
  optionClass?: string;
  render: (value: V) => ReactNode;
}) {
  const nodes = useRef<Array<HTMLButtonElement | null>>([]);
  function onKeyDown(event: KeyboardEvent, index: number) {
    const target = radioKey(event.key, index, values.length);
    if (target === null) return;
    event.preventDefault();
    const next = values[target];
    if (next === undefined) return;
    onChange(next);
    nodes.current[target]?.focus();
  }
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {values.map((option, index) => (
        // biome-ignore lint/a11y/useSemanticElements: a button with the WAI-ARIA radio pattern
        <button
          key={option}
          ref={(node) => {
            nodes.current[index] = node;
          }}
          type="button"
          role="radio"
          aria-checked={option === value}
          tabIndex={option === value ? 0 : -1}
          className={optionClass}
          data-value={option}
          onClick={() => onChange(option)}
          onKeyDown={(event) => onKeyDown(event, index)}
        >
          {render(option)}
        </button>
      ))}
    </div>
  );
}

const SIDES = ["left", "right"] as const;

/** FB-39: the sidebar side, a segmented control over the 0 / 1 setting `sidebarSide`. */
function SidebarSideRow({ store }: { store: PersistentSettingsStore }) {
  const side = useMeadowSettings(store).sidebarSide === 1 ? "right" : "left";
  return (
    <div className="form-row">
      <span className="form-row-label">{t("meadowSettings.sidebarSide")}</span>
      <RadioGroup
        label={t("meadowSettings.sidebarSide")}
        values={SIDES}
        value={side}
        className="seg"
        onChange={(next) => store.set({ sidebarSide: next === "right" ? 1 : 0 })}
        render={(value) => t(`meadowSettings.sidebarSide.${value}`)}
      />
    </div>
  );
}

const ON_OFF = ["on", "off"] as const;

/** FB-46: the meadow on or off on this device, a segmented control over the 1 / 0 setting `meadowOn`. */
function MeadowOnRow({ store }: { store: PersistentSettingsStore }) {
  const on = meadowOnOf(useMeadowSettings(store)) ? "on" : "off";
  return (
    <div className="form-row">
      <span className="form-row-label">{t("meadowSettings.meadowOn")}</span>
      <RadioGroup
        label={t("meadowSettings.meadowOn")}
        values={ON_OFF}
        value={on}
        className="seg"
        onChange={(next) => store.set({ meadowOn: next === "on" ? 1 : 0 })}
        render={(value) => t(`meadowSettings.meadowOn.${value}`)}
      />
    </div>
  );
}

/**
 * The "Вигляд" card (FB-43): the interface theme and the colour mode of this device. A change
 * applies at once and is stored in `localStorage`; nothing goes to the core.
 */
export function AppearanceSettings({
  initial,
  sidebarStore,
}: {
  initial?: ThemeChoice;
  /** Desktop settings pass the store to show the sidebar side choice (FB-39); the phone omits it. */
  sidebarStore?: PersistentSettingsStore;
}) {
  const [choice, setChoice] = useState<ThemeChoice>(() => initial ?? readThemeChoice());

  function change(next: ThemeChoice) {
    setChoice(next);
    writeThemeChoice(next);
    applyTheme(next);
  }

  return (
    <SettingsCard title={t("settings.appearance")} note={t("settings.appearanceNote")}>
      <RadioGroup
        label={t("theme.label")}
        values={THEME_IDS}
        value={choice.theme}
        className="theme-picker"
        optionClass="theme-card"
        onChange={(theme) => change({ ...choice, theme })}
        render={(theme) => (
          <>
            <span className="tc-preview">
              <PreviewHalf theme={theme} mode="light" />
              <PreviewHalf theme={theme} mode="dark" />
            </span>
            <span className="tc-name">{t(THEME_LABEL[theme])}</span>
          </>
        )}
      />
      <div className="form-row">
        <span className="form-row-label">{t("theme.mode")}</span>
        <RadioGroup
          label={t("theme.mode")}
          values={MODES}
          value={choice.mode}
          className="seg"
          onChange={(mode) => change({ ...choice, mode })}
          render={(mode) => t(MODE_LABEL[mode])}
        />
      </div>
      {sidebarStore && <MeadowOnRow store={sidebarStore} />}
      {sidebarStore && <SidebarSideRow store={sidebarStore} />}
      <p className="muted small spell-hint">{t("settings.spellHint")}</p>
    </SettingsCard>
  );
}
