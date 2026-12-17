#!/usr/bin/env node
// agent-hub CLI launcher: runs the built CLI (packages/cli/dist/main.js) with the node that runs this file.
import { run } from "../dist/main.js";

process.exitCode = await run(process.argv.slice(2));
