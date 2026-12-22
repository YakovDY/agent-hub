# FB-82 X10: doctor and remote access per OS (plan notes, 2026-12-19)

Scope and decisions are in `docs/decisions.md` (2026-12-19). This file adds to the Windows check list of `plan-fb-82-x9-service.md`: run these after X8, X9 and X10 are merged, as a standard user in PowerShell, from the checkout (`cd $HOME\Projects\agent-hub`; change the folder if it differs).

## Added to the Windows check list

11. **Access list set by the installer.** After `node packages\cli\bin\agent-hub.mjs install --yes`: `icacls $HOME\.agent-hub` prints three entries, with `(OI)(CI)(F)` and no `(I)` (inherited) flags: your account, `NT AUTHORITY\SYSTEM`, `BUILTIN\Administrators`. `icacls $HOME\.agent-hub\host.token` prints the same three with `(F)`. Anything else (Users, Everyone, Authenticated Users) is a bug: send the text.
12. **Doctor sees it.** `node packages\cli\bin\agent-hub.mjs doctor` shows `PASS install.acl  State dir and secret files are private to the user` and `PASS remote.listen` ("N listener(s), all on loopback"). No `WARN` about "partial proof".
13. **Doctor catches a loose list.** `icacls $HOME\.agent-hub\config.json /grant "*S-1-5-32-545:R"` (Users read), then `doctor`: `FAIL install.acl` names `config.json` is open to Users. `agent-hub install --yes` sets it right again; doctor passes.
14. **Only the core's own listeners count.** In another window: `node -e "require('net').createServer().listen(47999,'0.0.0.0'); setInterval(()=>{},1e6)"`. Then `doctor`: `remote.listen` still passes (it reads only the core's pid). To see it fail you need the core itself on a wide address, which the code never does; the unit tests cover that row.
15. **Language.** On a PC with a non-English display language (or `chcp 1251`), steps 11 to 13 give the same results (the check reads SDDL and `netstat` columns, not words).
16. **Cyrillic and spaces.** With a user profile such as `C:\Users\Тарас Test`, steps 11 and 12 pass, and `install` does not stop at "access list".
17. **Tailscale.** With Tailscale installed from the MSI, `doctor` shows `remote.tailscale` not `skip` (found on PATH or in `C:\Program Files\Tailscale`). With it removed from PATH the folder default still finds it.
18. **An unwritable list stops the installer, not the core, and leaves the old list.** `icacls $HOME\.agent-hub /deny "$env:USERNAME:(WDAC)"` (deny change-permissions), then `install --yes` prints `failed at access list` naming the folder; the running core keeps answering `http://localhost:47800/api/meta`, and `icacls $HOME\.agent-hub` still shows the same three entries as in step 11 (never a wider list). Undo: `icacls $HOME\.agent-hub /remove:d "$env:USERNAME"`.
18a. **Foreign owner.** As an administrator, `icacls $HOME\.agent-hub\config.json /setowner "BUILTIN\Users"`; then `doctor` shows `FAIL install.acl ... owner Users`, and `install --yes` stops with "the object is owner ...". Undo: `icacls ... /setowner $env:USERNAME`.
18b. **PowerShell 7 parent.** Run steps 11 and 12 from `pwsh` (PowerShell 7): `install.acl` still passes (the check removes `PSModulePath` for its child).
18c. **A new secret is private from its first byte.** Delete `$HOME\.agent-hub\hook.token`, `install --yes`, and check `icacls $HOME\.agent-hub\hook.token` shows the same three entries. With the folder's list deliberately wide (`icacls $HOME\.agent-hub /grant "Users:(OI)(CI)R"`, then `doctor` fails), start the core with `host.token` deleted: it creates a private file (three entries) or refuses to start with "could not make ... private".
19. **`claude mcp`.** `claude mcp get agent-hub` after install shows the node and `mcp-share` paths; `agent-hub uninstall --yes` removes it. If `claude` is the npm `.cmd` shim, install says to set `claudeBin` to `claude.exe` or resolves the shim's `.exe` itself.

## WSL

20. Tailscale on the Windows host, core in the distro: `doctor` in the distro shows `remote.tailscale` found (`tailscale.exe`), its hints say `tailscale.exe serve --bg ...`; after running that command in PowerShell, `https://<name>.<tailnet>.ts.net:47843` from the phone reaches the hub (this proves WSL2 localhost forwarding).
21. Tailscale inside the distro: `sudo tailscale set --operator=$USER` once, then `tailscale serve --bg --https=47843 http://127.0.0.1:47800` works without sudo; `doctor` passes.

## Unproven until a PC runs the list

`SetSecurityDescriptorSddlForm` + `SetAccessControl` of a protected `D:P(...)` list on a profile folder with Cyrillic letters (powershell.exe 5.1 assumed; `DirectoryInfo.SetAccessControl` is an instance method there); the SDDL `GetSecurityDescriptorSddlForm('Owner,Access')` prints (`O:..G:..D:PAI(...)` form assumed); whether the owner of a file created by a standard user is that user (not Administrators); `whoami /user /fo csv /nh` in a non-English Windows; `netstat -ano` rows with a localised state word (assumed from the format); PowerShell startup time inside the core's start (about 0.3 s per check, only when the state dir looks open); WSL2 localhost forwarding for `tailscale serve`.
