import { defineConfig } from "vitest/config";

// One Vitest project per workspace (AD-24). Skeleton packages have no tests yet.
// e2e tests are tagged and skipped unless AGENT_HUB_E2E=1 (story 1.11).
export default defineConfig({
  test: {
    projects: [
      "packages/*",
      "e2e",
      // The folders only: `examples/README.md` is not a project.
      "examples/*",
      "!examples/*.md",
      "scripts/agent-drift",
      "scripts/guard",
      "scripts/release",
      "scripts/install",
    ],
    passWithNoTests: true,
  },
});
