import { defineProject } from "vitest/config";

// The release tests never read the real signing keys: their home is a folder that does not exist.
export default defineProject({
  test: {
    name: "release",
    env: { AGENT_HUB_RELEASE_HOME: "/nonexistent/agent-hub-release-tests" },
  },
});
