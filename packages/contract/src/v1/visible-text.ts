/**
 * Text a person approves is read the way it will run: a character that is not drawn, or that
 * changes the order of what is drawn (controls, format characters such as direction marks and
 * zero-width ones, fillers, stray variation selectors, line and paragraph separators), is shown as a visible escape like `\u202e`.
 * Line breaks, tabs and the joiners, selectors and tags inside an emoji stay. For display only: what goes
 * back to the agent is never this text.
 */
const UNSEEN =
  /(\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{2,6}\u{E007F}|(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F)\u200D(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]|(?<=[0-9#*])\uFE0F(?=\u20E3)|\r\n|\n|\t)|[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/gu;

function escaped(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  const hex = code.toString(16);
  return code > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}

export function visibleText(text: string): string {
  return text.replace(UNSEEN, (char, kept: string | undefined) => kept ?? escaped(char));
}
