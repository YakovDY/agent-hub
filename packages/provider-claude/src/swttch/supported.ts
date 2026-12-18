/**
 * Swttch (the JetBrains-side session holder) exists on macOS only. Elsewhere the registry is
 * disabled whatever `config.json` says, hosts never announce themselves to it, and doctor
 * prints no Swttch check, version or text (FB-82 X7).
 */
export function swttchSupported(platform: string = process.platform): boolean {
  return platform === "darwin";
}
