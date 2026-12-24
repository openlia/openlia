# syntax=docker/dockerfile:1.7

ARG WORKSPACE_UI_BASE_IMAGE=debian
ARG WORKSPACE_UI_BASE_TAG=13.4-slim
ARG WORKSPACE_UI_BASE_DIGEST=sha256:109e2c65005bf160609e4ba6acf7783752f8502ad218e298253428690b9eaa4b

FROM ${WORKSPACE_UI_BASE_IMAGE}:${WORKSPACE_UI_BASE_TAG}@${WORKSPACE_UI_BASE_DIGEST} AS remind-builder
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev make python3 \
    && rm -rf /var/lib/apt/lists/*
COPY release/manifest.json /build/release/manifest.json
COPY docker/install-remind.py /build/docker/install-remind.py
RUN version="$(python3 -c 'import json; print(json.load(open("/build/release/manifest.json"))["remind"]["version"])')" \
    && python3 /build/docker/install-remind.py --prefix "/usr/local/lib/openlia/remind/${version}" \
    && ln -s "${version}" /usr/local/lib/openlia/remind/current

FROM ${WORKSPACE_UI_BASE_IMAGE}:${WORKSPACE_UI_BASE_TAG}@${WORKSPACE_UI_BASE_DIGEST}

ARG TARGETARCH
ARG BUN_VERSION=1.2.22
ARG BUN_LINUX_X64_SHA256=4c446af1a01d7b40e1e11baebc352f9b2bfd12887e51b97dd3b59879cee2743a
ARG BUN_LINUX_ARM64_SHA256=a97c687fb5e54de4e2fb0869a7ac9a2d9c3af75ac182e2b68138c1dd8f98131b
ARG SCHEMATTER_VERSION=0.2.0
ARG SCHEMATTER_LINUX_X86_64_SHA256=8e0c56ae67d670bffbcc9ec7c1b159ee108a86d2da2de420715c6cf78bba25d7
ARG SCHEMATTER_LINUX_ARM64_SHA256=fbb1f0547b201b3efb97f007b1c2f16273b33da828c3fa03380ad13aec479278

USER root
RUN apt-get -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o Acquire::Retries=3 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o Acquire::Retries=3 install -y --no-install-recommends ca-certificates curl unzip tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && set -eu; \
    case "${TARGETARCH:-amd64}" in \
        amd64) \
            bun_arch='x64'; \
            bun_sha="${BUN_LINUX_X64_SHA256}"; \
            schematter_target='x86_64-unknown-linux-gnu'; \
            schematter_sha="${SCHEMATTER_LINUX_X86_64_SHA256}"; \
            ;; \
        arm64) \
            bun_arch='aarch64'; \
            bun_sha="${BUN_LINUX_ARM64_SHA256}"; \
            schematter_target='aarch64-unknown-linux-gnu'; \
            schematter_sha="${SCHEMATTER_LINUX_ARM64_SHA256}"; \
            ;; \
        *) echo "unsupported TARGETARCH=${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    archive="/tmp/bun-linux-${bun_arch}.zip"; \
    schematter_archive="/tmp/schematter-${schematter_target}.tar.gz"; \
    curl --fail --silent --show-error --location --retry 3 --output "${archive}" "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-${bun_arch}.zip"; \
    printf '%s  %s\n' "${bun_sha}" "${archive}" | sha256sum -c -; \
    unzip -q "${archive}" -d /tmp/bun; \
    install -m 0755 "/tmp/bun/bun-linux-${bun_arch}/bun" /usr/local/bin/bun; \
    curl --fail --silent --show-error --location --retry 3 --output "${schematter_archive}" "https://github.com/iwe-org/schematter/releases/download/schematter-v${SCHEMATTER_VERSION}/schematter-v${SCHEMATTER_VERSION}-${schematter_target}.tar.gz"; \
    printf '%s  %s\n' "${schematter_sha}" "${schematter_archive}" | sha256sum -c -; \
    mkdir -p /tmp/schematter; \
    tar -xzf "${schematter_archive}" -C /tmp/schematter; \
    install -m 0755 /tmp/schematter/schematter /usr/local/bin/schematter; \
    rm -rf /tmp/bun /tmp/schematter "${archive}" "${schematter_archive}"; \
    groupadd --gid 10000 openlia \
    && useradd --system --uid 10000 --gid 10000 --home-dir /nonexistent --shell /usr/sbin/nologin openlia

COPY --from=remind-builder /usr/local/lib/openlia/remind/ /usr/local/lib/openlia/remind/
RUN ln -sf /usr/local/lib/openlia/remind/current/bin/remind /usr/local/bin/remind
COPY packages/workspace-ui/dist/ /opt/openlia/workspace-ui/
RUN printf '#!/bin/sh\nexec /usr/local/bin/bun /opt/openlia/workspace-ui/openlia-schema.js "$@"\n' > /usr/local/bin/openlia-schema \
    && chmod 0755 /usr/local/bin/openlia-schema
COPY release/manifest.json /opt/openlia/runtime-release.json
ARG OPENLIA_RELEASE_SHA256
RUN if [ -n "${OPENLIA_RELEASE_SHA256:-}" ]; then printf '%s\n' "${OPENLIA_RELEASE_SHA256}" > /opt/openlia/release.sha256; fi \
    && find /opt/openlia/workspace-ui -type d -exec chmod 0755 {} + \
    && find /opt/openlia -type f -exec chmod 0644 {} + \
    && chmod 0755 /opt/openlia /opt/openlia/workspace-ui

USER openlia
