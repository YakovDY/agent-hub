# Security

agent-hub can read your agent sessions, start agents and approve their commands. A hole in it is serious, so reports are very welcome.

## Report a problem

Please **do not open a public issue** for a security problem. Use GitHub's private reporting: the **Security** tab of this repository, then **Report a vulnerability**. If the button is not there, open an issue that only asks for a private contact, without any details.

Helpful to include: the version (`agent-hub status`), the system, the steps, and what an attacker gains. Use invented data. Do not send real session texts, tokens or your database.

This is a small project without a security team or a reward program. No answer time is promised. Only the latest version gets fixes.

## What the hub protects

| Threat | Protection |
|---|---|
| Someone in your network | the hub listens only on this computer: `127.0.0.1` and `[::1]` |
| A web page open in your browser | requests with an unknown `Host` are refused; every request needs a device token; a strict content policy lets the client load code only from the hub |
| Another user of this computer and the agent's hooks | the hook script reaches the hub over a socket that only you can open (on Windows the hub first proves itself), and never through a proxy |
| A stranger with a pairing code | a code works once, for 5 minutes, and stops after 5 wrong tries |
| A stolen token | tokens last 12 hours, live in memory, and are stored on the hub only as a hash; the device's key stays in its browser |
| A lost device | revoke it in the settings; going back to an older version keeps it revoked |
| A changed update | updates are signed, and the hub checks the signature and the checksum |
| New code running without your knowledge | a downloaded version waits for your click; installing by itself is a switch that is off until you turn it on, only a paired person's device can change it, and a version that changes something outside the hub still waits for the click |

## What it does not protect against

- **Other users on this computer while the hub is stopped.** Its port is then free, and another account could serve a page at the hub's address, which your browser would take for the hub; `agent-hub doctor` also warns when another program holds that port on `[::1]` while the hub runs.
- **Programs that run as your user.** They can read the hub's files, as they can read your agent's own files.
- **A paired device in the wrong hands.** A device paired by a person may do everything you can do in the hub.
- **Plugins.** They run with your rights and without a sandbox. Connect only code you have read.
- **The agent itself.** The hub shows its requests and passes your answers on. It does not judge whether a command is safe.
- **The first download.** The install script checks a checksum from the same release. It protects against a damaged file, not against a release made by an attacker. Later updates check a signature.

## Rights of another hub

When you link two of your computers, the other hub gets a smaller role. It may read sessions, conversations, history and usage, answer requests, launch, continue, write to and stop sessions, open files a session it may see mentions or shares, and send files along with a message. It may not browse folders, add or remove projects, manage devices, or update the hub. The list is one file: [`packages/core/src/api/access.ts`](packages/core/src/api/access.ts). What is not named there is refused.

You can give a linked hub two more rights. It gets none of them unless you allow it, and you can take each one back.

- `projects`: browse folder names and add projects.
- `gateway`: **treat it as full access.** The linked hub may ask which computers yours is linked to, reach them through yours, and open your hub's page without a code. To do that it can make itself a person's device on your hub, which may do everything you can do. Devices made this way carry that hub's name in your list of devices. They stay until you revoke them, also after you take the right or the link back.

**A computer in the middle sees what it carries.** When you reach a computer through another one, the encrypted connection ends at the one in the middle, so that hub can read what passes, sign-in tokens and pairing codes included. Use as a road only a computer of your own.

**Links are one-way.** The hub you added cannot reach back: it holds no key of the hub that added it.

## What leaves your computer

| What | To whom | When |
|---|---|---|
| the agent's own traffic | the agent's vendor | always, also without the hub |
| "a notification was sent", without session text | the push service of your browser's maker | if you switch notifications on |
| a question for the latest version | GitHub | once a day, can be switched off |
| your traffic between your devices | through your private network, encrypted | if you set up remote access |

There are no statistics and no crash reports.

On your computer, the hub's database holds the list of projects and sessions with their titles, states and times. It does not hold conversations. The text of a permission request is kept only while the request is open. Files you attach are kept for up to 12 hours.

## Please never

- publish the hub with Tailscale Funnel, a public tunnel or an open port;
- share a pairing code or link;
- attach `~/.agent-hub` to an issue.
