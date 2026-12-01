# Product context

## Goal

Build or adopt a hub application that manages and monitors the AI coding agents (Claude Code sessions and their subagents) running in the user's projects on this Mac.

## Problem

- The user drives development with Claude Code in many separate client projects, mostly through the PhpStorm plugin "Claude Code with GUI".
- Following several sessions at once from the IDE is hard; subagents spawned by a main session are the hardest to follow.
- Subagents frequently hang, sleep or get stuck, and the user loses time waiting for answers that never come.
- Each agent must work strictly inside its own project's context, must not leave its boundaries, and must not see other agents' context. Launching agents from Claude Desktop does not fit: agents there often ignore the project's rules and context.

## Desired result

- The hub automatically discovers working agents. The user registers project directories in the hub; any agent started in a registered directory is picked up without manual steps.
- It shows each session's and subagent's activity and lets the user interact and chat with them.
- It launches a new agent in the context of a chosen project.
- It highlights agents that need the user's attention.
- It makes all working sessions available on other devices (another PC, a mobile app) from anywhere, so the user can step away from the PC and stay in control, through a private tunnel only (see [decisions.md](decisions.md)).
- Later, a playful visual interface: a 2D meadow where agents are slimes coloured by project.

## Approach

Research first: adopt existing tools where they fit, build only the gaps. Sensitive client data flows through these sessions, so data handling constraints override convenience.
