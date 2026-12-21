# FB-98 rehearsal: Ubuntu with a real systemd, a normal user with a user session, nothing of the hub.
# The bundles, the stub claude and the driver come in at run time (read-only), never at build time.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends systemd systemd-sysv dbus dbus-user-session libatomic1 curl ca-certificates util-linux procps python3 \
  && rm -rf /var/lib/apt/lists/* \
  && (systemctl mask getty.target console-getty.service systemd-logind-nothing 2>/dev/null || true) \
  && useradd --create-home --shell /bin/bash --uid 1500 tester
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
