#!/bin/sh
# Run a command without the Claude Code variables inherited from the session that
# launched the spike, approximating a hub started outside Claude Code (e.g. launchd).
exec env -u CLAUDECODE -u CLAUDE_CODE_ARTIFACT -u CLAUDE_CODE_CHILD_NOTES_DIR -u CLAUDE_CODE_CHILD_SESSION \
  -u CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_EXECPATH \
  -u CLAUDE_CODE_MESSAGING_SOCKET -u CLAUDE_CODE_MESSAGING_TOKEN -u CLAUDE_CODE_SESSION_ATTENDED \
  -u CLAUDE_CODE_SESSION_ID -u CLAUDE_EFFORT -u CLAUDE_PID "$@"
