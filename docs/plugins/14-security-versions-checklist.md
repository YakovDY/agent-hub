# 14. Security, versions and the final check list

[Contents](README.md) | Back: [Debugging](13-debugging.md)

## Security

**A plugin runs with all rights of the user.** It is in a separate thread so that a crash does not take the hub down. That is not a sandbox: a plugin can read every file you can read. Naming it in `config.json` is the consent.

For you as an author this means:

- Use few dependencies, or none. Each one gets the same rights.
- Send nothing to servers of your own. No statistics, no crash reports. The agent talks to its vendor; the plugin has no reason to talk to anyone else.
- Do not write prompts, answers, file contents or keys to logs, to `storage` or into error messages.
- Do not ask for a key in `providerOptions` when the agent has its own sign-in. Use the agent's sign-in.
- If you open a local server or socket, bind it to `127.0.0.1` or to a file only the user can read, and require a secret. Other programs and web pages can reach local ports.
- Pass user text as a list of arguments or through standard input, never inside a shell command.
- Never turn an error into "allow".

For you as a user: read a plugin before you connect it.

## Versions

Three versions matter:

1. **Your plugin's**: `manifest.version`. Shown in `agent-hub status`. Raise it with every release.
2. **The protocol's**: `manifest.api`. Write `2`. If you support several, write `{ min: 2, max: 3 }`. A hub that does not know your version switches the plugin off with `api_unsupported` and touches nothing.
3. **Your agent's**: `manifest.agent.supported`, for example `">=1.4.0"`. It is a note for people. Check the real version yourself, for example in `launch.describe`.

Within version 2 the protocol grows only by adding optional things. Two habits keep a plugin working:

- Ignore fields and values you do not know. Do not fail on them.
- An operation you did not write answers "unknown" by itself, and the hub treats that as "cannot do this".

Agents change too, and often without a warning. Keep the code that understands the agent's output in one place, and make it skip what it does not know.

## Final check list

**It works**

- [ ] After a hub restart all sessions come back by themselves.
- [ ] After sleep and wake the states are right.
- [ ] Every declared capability works; everything else is not declared.
- [ ] `steer` changes together with the state.
- [ ] Item ids are the same in two reads of the same conversation.
- [ ] A long conversation opens quickly.
- [ ] A broken line from the agent does not crash the plugin.
- [ ] `stop` closes connections, timers and child processes.

**It is safe**

- [ ] A request key is never used twice.
- [ ] A late or unknown answer returns `gone` and runs nothing.
- [ ] A lost connection never means "allow".
- [ ] The full command is visible in the request.
- [ ] No private text in logs, storage and errors; the debug file is gone.
- [ ] No connection to anyone but the agent.

**It can be shared**

- [ ] Type check and tests pass, against a fake agent.
- [ ] Options are checked, and a wrong one gives `start_failed`.
- [ ] Every text code has an English text.
- [ ] The README says which agent versions it was tested with, on which systems, and what it cannot do.
- [ ] It has a licence.

Done? Tell others: open an issue in the agent-hub repository with a link to your plugin.
