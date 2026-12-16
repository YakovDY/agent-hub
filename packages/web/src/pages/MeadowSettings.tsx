import { useState } from "react";
import { SettingsCard } from "../components/SettingsCard.tsx";
import { type PlainKey, t } from "../i18n/uk.ts";
import {
  clampValue,
  SETTING_FIELDS,
  SETTING_KEYS,
  type SettingKey,
} from "../meadow-settings/schema.ts";
import {
  meadowSettings,
  type PersistentSettingsStore,
  useMeadowSettings,
  useSettingsSaveError,
} from "../meadow-settings/store.ts";

const LABEL = {
  slimeScale: "meadowSettings.slimeScale",
  subagentScale: "meadowSettings.subagentScale",
  moveSpeed: "meadowSettings.moveSpeed",
  subagentSpeedFactor: "meadowSettings.subagentSpeedFactor",
  subagentRadius: "meadowSettings.subagentRadius",
  gatherSpeedFactor: "meadowSettings.gatherSpeedFactor",
  gatherMaxWalk: "meadowSettings.gatherMaxWalk",
  animSpeed: "meadowSettings.animSpeed",
  holdMs: "meadowSettings.holdMs",
  liftHeight: "meadowSettings.liftHeight",
  translucency: "meadowSettings.translucency",
  sidebarWidth: "meadowSettings.sidebarWidth",
  sidebarSide: "meadowSettings.sidebarSide",
  meadowOn: "meadowSettings.meadowOn",
} as const satisfies Record<SettingKey, PlainKey>;

/** The number a field's text stands for, or null when it is empty or not a number. */
export function parseField(text: string): number | null {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Typing: a number inside the bounds applies at once; anything else waits for the field to be
 * left. Returns the value to apply, or null for "leave the setting as it is".
 */
export function typedValue(key: SettingKey, text: string): number | null {
  const n = parseField(text);
  if (n === null) return null;
  const f = SETTING_FIELDS[key];
  return n >= f.min && n <= f.max ? n : null;
}

/**
 * Leaving the field (blur or Enter): empty or not a number gives the last applied value, a
 * number outside the bounds the nearest bound. Returns the value to apply.
 */
export function committedValue(key: SettingKey, text: string, last: number): number {
  const n = parseField(text);
  return n === null ? last : clampValue(key, n);
}

function Field({ name, store }: { name: SettingKey; store: PersistentSettingsStore }) {
  const value = useMeadowSettings(store)[name];
  const f = SETTING_FIELDS[name];
  const [draft, setDraft] = useState<string | null>(null);
  const id = `meadow-setting-${name}`;
  const commit = (text: string) => {
    const next = committedValue(name, text, store.get()[name]);
    store.set({ [name]: next });
    setDraft(null);
  };
  return (
    <>
      <label htmlFor={id}>{t(LABEL[name])}</label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        min={f.min}
        max={f.max}
        step={f.step}
        value={draft ?? String(value)}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          const n = typedValue(name, text);
          if (n !== null) store.set({ [name]: n });
        }}
        onBlur={(event) => commit(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(event.currentTarget.value);
        }}
      />
    </>
  );
}

/** The "Галявина" section of the Settings page (R10; AD-94): one number field per setting. */
export function MeadowSettings({ store = meadowSettings }: { store?: PersistentSettingsStore }) {
  const saveFailed = useSettingsSaveError(store);
  return (
    <SettingsCard
      title={t("meadowSettings.heading")}
      foot={
        <button type="button" onClick={() => store.reset()}>
          {t("meadowSettings.reset")}
        </button>
      }
    >
      <div className="meadow-settings">
        {SETTING_KEYS.filter((name) => name !== "sidebarSide" && name !== "meadowOn").map(
          (name) => (
            <Field key={name} name={name} store={store} />
          ),
        )}
      </div>
      {saveFailed && (
        <p className="muted" role="status">
          {t("meadowSettings.saveFailed")}
        </p>
      )}
    </SettingsCard>
  );
}
