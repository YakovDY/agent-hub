# FB-96 and FB-97 plan: the project's path and a folder browser (2026-12-21)

## Contract (additive)

- `Snapshot.core.os`: `macos`, `windows`, `linux` or `wsl`, optional (an old core sends none). `wsl` through the platform package's existing WSL test.
- `GET /api/v1/folders?path=<absolute>[&hidden=1]`, read auth as the other read routes (any paired device, the phone too: the user's decision 2026-12-21). Without `path`: the home folder. On Windows the empty string `path=` is the list of drives.
- `FolderListing`: `path` (real path; `""` for the drives), `crumbs: [{name, path}]` from the filesystem root (Windows: from the drives) to `path`, `parent` (null at the top), `status` of the folder itself, `folders: [{name, path, status, projectName?}]`, `truncated`.
- `status`: `ok`, `project` (already registered), `home`, `root`, `inside_project`, `contains_project`. Same rules as registration (`resolveProjectRoot`, `rootConflict`), one source of truth.
- Errors: `path_not_found` 404, `path_not_directory` 409 (as registration maps them), new `path_not_readable` 403 (macOS privacy, permissions), `bad_request` for a relative path.

## Core rules

1. Folders only: a directory entry, or a link whose target is a directory; the link is shown by its name, its `path` is the real path. Files are never sent nor counted. Unreadable entries are skipped.
2. Hidden: a name that starts with a dot (every OS); shown only with `hidden=1`.
3. Sorted by name (natural, case-insensitive), at most 500, else `truncated`.
4. Async file calls only, run in a short-lived child process (`folders-run.ts`, started by `folders-child.ts`): a file call that never returns (a macOS permission question, a dead network drive) keeps a libuv thread of the process that made it for good, and four of them would block all async file work of the core. The core sends the request as JSON on stdin (no path in the arguments; the environment holds only `UV_THREADPOOL_SIZE=32`), takes the JSON result from stdout, and kills the child (SIGKILL) as soon as the result is complete or after 5 s without waiting for its exit; at most 2 children at a time, a third request waits for a slot within the same 5 s. A listing that gives up, or a path whose real path is not a drive path on Windows (a mapped network drive), answers `path_not_readable`. A link that does not answer in 1 s is skipped. Children are killed at core shutdown.
5. Windows drives (a path starting with two separators is `bad_request`; a drive whose real path is a network path is left out): letters whose root exists, asked in parallel, each at most 1 s.
6. Nothing is logged but the result code and the count; no path. Nothing is cached or stored.
7. The status of an entry needs no extra file call beyond the link's real path.

## Web

- **FB-96, form.** The placeholder fits `core.os` (macOS `~/Projects/my-project`, Linux and WSL `~/projects/my-project`, Windows `C:\Projects\my-project`; without `os` today's). A line under the field says which form the hub takes. Before sending, a pure function looks at the text and the OS and gives a reason in words and, where possible, the right path as a one-press suggestion:
  - core `wsl` (and `linux` for the first): `\\wsl$\<distro>\…`, `\\wsl.localhost\<distro>\…` (also with `/`) → `/…`; `\home\…` or `home\…` → `/home/…`; `C:\…` → `/mnt/c/…` with a note that work there is slower;
  - core `windows`: `/…` or a WSL path → this hub runs on Windows, a folder in WSL needs the hub inside WSL; other `\\server\…` → network paths are not taken, use a drive letter;
  - core `macos`: a Windows path → says so;
  - any OS: a relative path or an empty one → says a full path is needed. Quotes and spaces around the path (copied as path) are removed.
  Nothing with a wrong form is sent, so `bad_request` is not reached; if the core still answers it, the text names the path as the reason.
- **FB-97, browser.** A button "Вибрати теку" beside the field opens the view in the form (desktop and phone, no modal library): crumbs, "one level up", the list, a switch for hidden folders, "Вибрати цю теку". Choosing writes the path into the field; registration stays the user's next press. A folder that cannot be a project says why and can still be opened. A project's folder shows the project's name. Opens at the typed path when it is a readable folder, else at home. Loading, empty, unreadable and truncated states have words. Keyboard: Tab and Enter work, Escape closes and returns the focus to the button. An old core without the route (404): the button says it needs an update of the hub.

## Tests

Unit: the path function per OS; listing with a fake file system (links, files, hidden, 500+, timeout, drives, statuses); the route's auth; no path in the log. Web: form and view. No real-`claude` e2e: nothing of Claude changes.
