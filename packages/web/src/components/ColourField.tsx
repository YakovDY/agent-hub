import { PALETTE } from "@agent-hub/contract";
import { type CSSProperties, type KeyboardEvent, useState } from "react";
import { HexColorPicker } from "react-colorful";
import { clampChannel, hexToRgb, isHexColor, parseChannel, withChannel } from "../colour.ts";
import { type PlainKey, t } from "../i18n/uk.ts";

export function swatchStyle(color: string): CSSProperties {
  return { "--swatch": color } as CSSProperties;
}

const CHANNELS = [
  { short: "projects.red", name: "projects.redName" },
  { short: "projects.green", name: "projects.greenName" },
  { short: "projects.blue", name: "projects.blueName" },
] as const satisfies readonly { short: PlainKey; name: PlainKey }[];

/** What is being typed in one field; it gives way once the colour changes from elsewhere. */
type Draft = { field: "hex" | number; text: string; colour: string };

/** The picker, the HEX field and the R, G, B fields: three views of one valid colour. */
function CustomColour({
  colour,
  onChange,
  onCommit,
}: {
  colour: string;
  onChange: (colour: string) => void;
  /** Saves at once (the edit of a project); without it the form around takes the colour. */
  onCommit: ((colour: string) => void) | undefined;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const typed = draft !== null && draft.colour === colour ? draft : null;
  const hex = typed?.field === "hex" ? typed.text : colour;
  const rgb = hexToRgb(colour) ?? [0, 0, 0];

  function type(field: Draft["field"], text: string, next: string | null) {
    setDraft({ field, text, colour: next ?? colour });
    if (next !== null && next !== colour) onChange(next);
  }

  /** A field is left: an out-of-range number is clamped, anything else is dropped. */
  function settle(index: number) {
    if (typed?.field === index && parseChannel(typed.text) === null) {
      const value = clampChannel(typed.text);
      if (value !== null) onChange(withChannel(colour, index, value));
    }
    setDraft(null);
  }

  /** Enter never submits the form around the panel. */
  function enter(event: KeyboardEvent, action: () => void) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    action();
  }

  function commit() {
    if (isHexColor(hex)) onCommit?.(hex.toUpperCase());
  }

  return (
    <div className="advanced-colour">
      <HexColorPicker color={colour} onChange={(next) => onChange(next.toUpperCase())} />
      <div className="inline">
        <input
          aria-label={t("projects.hexColour")}
          name="hex"
          value={hex}
          onChange={(e) => {
            const text = e.target.value;
            type("hex", text, isHexColor(text) ? text.toUpperCase() : null);
          }}
          onBlur={() => {
            if (isHexColor(hex)) setDraft(null);
          }}
          onKeyDown={(e) => enter(e, commit)}
          spellCheck={false}
          autoComplete="off"
        />
        {onCommit && (
          <button type="button" disabled={!isHexColor(hex)} onClick={commit}>
            {t("projects.setColour")}
          </button>
        )}
      </div>
      <div className="rgb">
        {CHANNELS.map((channel, index) => (
          <label key={channel.short}>
            <span aria-hidden="true">{t(channel.short)}</span>
            <input
              aria-label={t(channel.name)}
              name={`rgb-${index}`}
              inputMode="numeric"
              value={typed?.field === index ? typed.text : String(rgb[index])}
              onChange={(e) => {
                const text = e.target.value;
                const value = parseChannel(text);
                type(index, text, value === null ? null : withChannel(colour, index, value));
              }}
              onBlur={() => settle(index)}
              onKeyDown={(e) =>
                enter(e, () => {
                  if (typed?.field === index && parseChannel(typed.text) === null) settle(index);
                  else commit();
                })
              }
              autoComplete="off"
            />
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * The project colour of both project forms: the palette, the multicoloured swatch that opens
 * the custom choice (FB-71, FB-114) and, under them, that choice.
 */
export function ColourField({
  value,
  colour,
  open,
  onToggle,
  onPick,
  onChange,
  onCommit,
  allowAuto,
  label,
}: {
  /** The chosen colour; null is `auto` (the core picks, registration only). */
  value: string | null;
  /** The valid colour the custom choice shows. */
  colour: string;
  open: boolean;
  onToggle: () => void;
  /** A palette swatch or `auto`. */
  onPick: (color: string | null) => void;
  /** A colour from the picker or a field, upper-case `#RRGGBB`. */
  onChange: (colour: string) => void;
  onCommit?: (colour: string) => void;
  allowAuto: boolean;
  label: string;
}) {
  const custom = value !== null && !(PALETTE as readonly string[]).includes(value);
  return (
    <>
      <fieldset className="palette">
        <legend className="visually-hidden">{label}</legend>
        {allowAuto && (
          <button
            type="button"
            aria-pressed={value === null}
            className="swatch auto"
            onClick={() => onPick(null)}
          >
            {t("projects.auto")}
          </button>
        )}
        {PALETTE.map((color) => (
          <button
            key={color}
            type="button"
            aria-pressed={value === color}
            aria-label={color}
            title={color}
            className="swatch"
            style={swatchStyle(color)}
            onClick={() => onPick(color)}
          />
        ))}
        <button
          type="button"
          aria-pressed={custom}
          aria-expanded={open}
          aria-label={t("projects.advancedColour")}
          title={t("projects.advancedColour")}
          className="swatch custom"
          onClick={onToggle}
        />
      </fieldset>
      {open && <CustomColour colour={colour} onChange={onChange} onCommit={onCommit} />}
    </>
  );
}
