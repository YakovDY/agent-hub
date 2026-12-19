# FB-82 X11: a throwaway Linux run of the CI steps on a copy of the repository (git archive of HEAD).
# Targets: built (install, build, typecheck, biome, contract:check), test (adds systemd for
# systemd-analyze, then npm test and the e2e files that need no real claude). No host mounts.
FROM node:26-bookworm AS built
RUN mkdir -p /home/node/hub && chown node:node /home/node/hub
USER node
WORKDIR /home/node/hub
COPY --chown=node:node src/ ./
RUN git init -q . && git config user.email ci@example.invalid && git config user.name ci && git add -A && git commit -qm base
RUN npm ci
RUN npm run build
RUN npm run typecheck
RUN npx biome check .
RUN npm run contract:check

FROM built AS test
USER root
# systemd-analyze (no daemon is started): the unit file of X9 is verified by systemd itself.
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends systemd && rm -rf /var/lib/apt/lists/*
USER node
ENV VITEST_MAX_WORKERS=5
# A new value per run: the test layers are never taken from the cache.
ARG RUN=0
RUN echo "run $RUN" && npm test
RUN AGENT_HUB_E2E=1 npx vitest run e2e/src/providers.e2e.test.ts
