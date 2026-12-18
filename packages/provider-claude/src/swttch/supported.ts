/**
 * Swttch (the JetBrains-side session holder) exists on macOS only. Elsewhere the registry is
 * disabled whatever `config.json` says, hosts never announce themselves to it, and doctor
 * prints no Swttch check, version or text (FB-82 X7).
 */
export function swttchSupported(platform: string = process.platform): boolean {
  return platform === "darwin";
}

/** The `swttch` config as it applies on this OS: both switches are off where Swttch does not exist. */
export function swttchConfigFor<T extends { enabled: boolean; holder: boolean }>(
  config: T,
  platform: string = process.platform,
): T {
  return swttchSupported(platform) ? config : { ...config, enabled: false, holder: false };
}
