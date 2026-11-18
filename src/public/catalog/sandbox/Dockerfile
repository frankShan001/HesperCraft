# Build locally only. Pass a digest-pinned Node 24 image and user-owned official
# Linux command-line tools as named contexts; do not publish this image.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}

# restool runs `locale` via execvp while reporting resource errors. Supply a
# locally verified libc-bin package matching the pinned Debian base image.
COPY --from=system_packages /libc-bin.deb /tmp/libc-bin.deb
RUN test "$(dpkg-deb -f /tmp/libc-bin.deb Package)" = libc-bin \
 && test "$(dpkg-deb -f /tmp/libc-bin.deb Architecture)" = "$(dpkg --print-architecture)" \
 && dpkg -i /tmp/libc-bin.deb \
 && test -x /usr/bin/locale \
 && rm /tmp/libc-bin.deb

COPY --from=linux_sdk / /opt/harmony-sdk/
COPY --from=dependency_cache / /opt/harmony-cache/
COPY build /opt/harmony-sandbox/build

RUN test -f /opt/harmony-sdk/tools/hvigor/bin/hvigorw.js \
 && test -x /opt/harmony-sdk/jbr/bin/java \
 && test -d /opt/harmony-sdk/sdk/default/openharmony \
 && chmod 0555 /opt/harmony-sandbox/build \
 && chmod -R a+rX /opt/harmony-sdk /opt/harmony-cache

ENV HARMONY_TOOL_HOME=/opt/harmony-sdk \
    DEVECO_SDK_HOME=/opt/harmony-sdk/sdk \
    NODE_ENV=production
