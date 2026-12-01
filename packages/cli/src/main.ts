/**
 * `agent-hub` CLI. Skeleton: install, uninstall, pair, doctor and status arrive with later
 * E01 stories. Until then every command reports that it is not available and exits 1.
 */
const command = process.argv[2] ?? "(none)";
process.stderr.write(`agent-hub: command "${command}" is not available yet.\n`);
process.exitCode = 1;
