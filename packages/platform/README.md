# @agent-hub/platform

Everything that differs between macOS, Windows, Linux and WSL: folders, file rights, processes, sockets and pipes, startup services, sleep and wake, finding Tailscale, downloading and unpacking updates.

`src/index.ts` exports most of it. Some parts have their own import, such as `@agent-hub/platform/fs` and `@agent-hub/platform/ipc`; the list is in `package.json`.

Most functions take the system as an argument, so a test on a Mac can check what happens on Windows.

```sh
npx vitest run --project @agent-hub/platform
```

## Do not break

- `runtimeNode` of a bundle (`<install root>/runtime/agent-hub`) never changes: macOS ties the user's privacy permissions to that path.
- It imports only what comes with Node.js. `src/boundary.test.ts` checks it.
- If you need `process.platform` in another package, the code probably belongs here.
- Secret files are readable only by the user, on every system.
- `src/release-keys.ts` holds the public keys that updates are checked with. A wrong change stops all future updates.
- Test a change for every system it touches, not only for yours.
