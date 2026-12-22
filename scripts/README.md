# Scripts

Tools for developing and releasing the hub. A user of the hub needs none of them except the installers.

| Folder or file | What it does                                                                         | Run it                                      |
| -------------- | ------------------------------------------------------------------------------------ | ------------------------------------------- |
| `dev.ts`       | a development hub with live reload                                                   | `npm run dev`                               |
| `install/`     | `install.sh` and `install.ps1`, which users download                                 | see [the main README](../README.md#install) |
| `release/`     | builds, signs, checks and publishes a release                                        | `npm run release:build` and others          |
| `agent-drift/` | shows what changed in a new version of Claude Code                                   | `npm run agent:drift`                       |
| `guard/`       | wakes sessions after a usage limit and stops long unattended runs on your conditions | `node scripts/guard/guard.mjs --help`       |
| `linux-ci/`    | the Linux checks in Docker, on a Mac                                                 | `scripts/linux-ci/run.sh my-label`          |
| `bench/`       | single measurements                                                                  | see the comment in the file                 |

To make an unsigned bundle for yourself, from a clean checkout:

```sh
npm run release:build -- --no-sign --out /tmp/agent-hub-release
sh scripts/install/install.sh --from /tmp/agent-hub-release
```

The second command installs it as your hub. It prints that the build is not signed.

A bundle never holds the Agent SDK: the build leaves it out and pins its version and SHA-512 in `bundle.json`, and `release:publish` refuses an archive that holds it. The one file, `claude-agent-sdk-<version>.tgz`, comes from the npm registry during setup, unless it lies in the `--from` folder. So `smoke.mjs` needs a network.

## Test

```sh
npx vitest run scripts/install scripts/release scripts/agent-drift scripts/guard
```

The slow tests are off unless a variable switches them on.

## Do not break

- **Signing keys never enter the repository.** They live outside of it, on the computer that makes releases.
- `install.sh` must run in plain `sh` with `curl` or `wget`, and `install.ps1` in Windows PowerShell 5.1. They change nothing before the download is checked.
- The installers and the release scripts share file names and the form of `manifest.json`. Change both sides together.
- `guard/` uses only what comes with Node.js, so it works when the hub does not build.
