# Build on the development computer with NODE_BASE set to a verified official
# docker.io/library/node:24-bookworm-slim@sha256:<digest> reference.
ARG NODE_BASE
FROM ${NODE_BASE}

ARG TARGETARCH
LABEL org.opencontainers.image.title="Harmony AI CLI runtime" \
      org.opencontainers.image.description="Unprivileged Debian runtime for mounted, managed Agent CLIs" \
      org.opencontainers.image.base.name="docker.io/library/node:24-bookworm-slim" \
      io.harmony.role="ai-runtime"

# The helper supplies a separately managed Node binary and CLI under read-only
# mounts. Keep the OS loader, /usr/bin/env, shell, certificates and git present
# so a CLI can start without depending on the build/signing image.
RUN set -eu; \
    case "$TARGETARCH" in amd64|arm64) ;; *) echo 'Unsupported target architecture' >&2; exit 1 ;; esac; \
    apt-get update; \
    apt-get install -y --no-install-recommends bash ca-certificates coreutils git; \
    rm -rf /var/lib/apt/lists/*; \
    test -x /usr/bin/env; \
    test -x /bin/sh; \
    test -x /bin/bash; \
    command -v git >/dev/null; \
    node --version | grep -Eq '^v24\.'; \
    mkdir -p /home/ai /work; \
    chmod 0755 /home/ai /work

WORKDIR /work
USER node
CMD ["node", "--version"]
