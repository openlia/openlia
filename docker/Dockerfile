# syntax=docker/dockerfile:1.7

ARG HERMES_IMAGE=nousresearch/hermes-agent
ARG HERMES_TAG=v2026.9.14
ARG HERMES_DIGEST=sha256:99641e57ec762c59e54cb44aa6746b7fc68c18b3c5ddb088af54234c613d9294
ARG BUN_VERSION=1.2.22
ARG BUN_LINUX_X64_SHA256=4c446af1a01d7b40e1e11baebc352f9b2bfd12887e51b97dd3b59879cee2743a
ARG BUN_LINUX_ARM64_SHA256=a97c687fb5e54de4e2fb0869a7ac9a2d9c3af75ac182e2b68138c1dd8f98131b
ARG SCHEMATTER_VERSION=0.2.0
ARG SCHEMATTER_LINUX_X86_64_SHA256=8e0c56ae67d670bffbcc9ec7c1b159ee108a86d2da2de420715c6cf78bba25d7
ARG SCHEMATTER_LINUX_ARM64_SHA256=fbb1f0547b201b3efb97f007b1c2f16273b33da828c3fa03380ad13aec479278

FROM ${HERMES_IMAGE}:${HERMES_TAG}@${HERMES_DIGEST} AS remind-builder
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev make python3 \
    && rm -rf /var/lib/apt/lists/*
COPY release/manifest.json /build/release/manifest.json
COPY docker/install-remind.py /build/docker/install-remind.py
RUN version="$(python3 -c 'import json; print(json.load(open("/build/release/manifest.json"))["remind"]["version"])')" \
    && python3 /build/docker/install-remind.py --prefix "/usr/local/lib/openlia/remind/${version}" \
    && ln -s "${version}" /usr/local/lib/openlia/remind/current

FROM ${HERMES_IMAGE}:${HERMES_TAG}@${HERMES_DIGEST}

ARG TARGETARCH
ARG BUN_VERSION
ARG BUN_LINUX_X64_SHA256
ARG BUN_LINUX_ARM64_SHA256
ARG SCHEMATTER_VERSION
ARG SCHEMATTER_LINUX_X86_64_SHA256
ARG SCHEMATTER_LINUX_ARM64_SHA256
ARG UV_VERSION=0.8.14
ARG UV_ARM64_SHA256=69616218470b2ad053617efb9e7027b1518ea38918d933c2791e113d99cec507
ARG UV_AMD64_SHA256=954add045f29f93191523175e4aea066996840e86c1b6339dee25f48b15b5ddb
ARG DEBIAN_SNAPSHOT=20260801T000000Z

USER root

# The upstream image owns the entrypoint and s6 tree. Only add immutable
# command-line runtimes, timezone data, and the OpenLia secret helper here.
RUN sed -i \
        -e "s|URIs: http://deb.debian.org/debian$|URIs: http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}|" \
        -e "s|URIs: http://deb.debian.org/debian-security$|URIs: http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}|" \
        /etc/apt/sources.list.d/debian.sources \
    && apt-get \
        -o Acquire::Check-Valid-Until=false \
        -o Acquire::Retries=3 \
        -o Acquire::Queue-Mode=host \
        -o Acquire::http::Timeout=30 \
        -o Acquire::http::Pipeline-Depth=0 \
        -o Acquire::https::Timeout=30 \
        -o Acquire::https::Pipeline-Depth=0 \
        update \
    && DEBIAN_FRONTEND=noninteractive apt-get \
        -o Acquire::Retries=3 \
        -o Acquire::Queue-Mode=host \
        -o Acquire::http::Timeout=30 \
        -o Acquire::http::Pipeline-Depth=0 \
        -o Acquire::https::Timeout=30 \
        -o Acquire::https::Pipeline-Depth=0 \
        install -y --no-install-recommends ca-certificates curl git python3-yaml tzdata unzip xz-utils \
    && rm -rf /var/lib/apt/lists/* \
    && set -eu; \
    case "${TARGETARCH:-amd64}" in \
        amd64) \
            bun_arch='x64'; \
            bun_sha="${BUN_LINUX_X64_SHA256}"; \
            schematter_target='x86_64-unknown-linux-gnu'; \
            schematter_sha="${SCHEMATTER_LINUX_X86_64_SHA256}"; \
            uv_target='x86_64-unknown-linux-gnu'; \
            uv_sha="${UV_AMD64_SHA256}"; \
            ;; \
        arm64) \
            bun_arch='aarch64'; \
            bun_sha="${BUN_LINUX_ARM64_SHA256}"; \
            schematter_target='aarch64-unknown-linux-gnu'; \
            schematter_sha="${SCHEMATTER_LINUX_ARM64_SHA256}"; \
            uv_target='aarch64-unknown-linux-gnu'; \
            uv_sha="${UV_ARM64_SHA256}"; \
            ;; \
        *) echo "unsupported TARGETARCH=${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    bun_archive="/tmp/bun-linux-${bun_arch}.zip"; \
    schematter_archive="/tmp/schematter-${schematter_target}.tar.gz"; \
    uv_archive="/tmp/uv-${uv_target}.tar.gz"; \
    curl --fail --silent --show-error --location --retry 3 \
        --output "${bun_archive}" \
        "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-${bun_arch}.zip"; \
    printf '%s  %s\n' "${bun_sha}" "${bun_archive}" | sha256sum -c -; \
    mkdir -p /tmp/bun; \
    unzip -q "${bun_archive}" -d /tmp/bun; \
    install -m 0755 "/tmp/bun/bun-linux-${bun_arch}/bun" /usr/local/bin/bun; \
    ln -sf /usr/local/bin/bun /usr/local/bin/bunx; \
    curl --fail --silent --show-error --location --retry 3 \
        --output "${schematter_archive}" \
        "https://github.com/iwe-org/schematter/releases/download/schematter-v${SCHEMATTER_VERSION}/schematter-v${SCHEMATTER_VERSION}-${schematter_target}.tar.gz"; \
    printf '%s  %s\n' "${schematter_sha}" "${schematter_archive}" | sha256sum -c -; \
    mkdir -p /tmp/schematter; \
    tar -xzf "${schematter_archive}" -C /tmp/schematter; \
    install -m 0755 /tmp/schematter/schematter /usr/local/bin/schematter; \
    curl --fail --silent --show-error --location --retry 3 \
        --output "${uv_archive}" \
        "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${uv_target}.tar.gz"; \
    printf '%s  %s\n' "${uv_sha}" "${uv_archive}" | sha256sum -c -; \
    mkdir -p /tmp/uv; \
    tar -xzf "${uv_archive}" -C /tmp/uv; \
    install -m 0755 "/tmp/uv/uv-${uv_target}/uv" /usr/local/bin/uv; \
    install -m 0755 "/tmp/uv/uv-${uv_target}/uvx" /usr/local/bin/uvx; \
    rm -rf /tmp/bun /tmp/schematter /tmp/uv "${bun_archive}" "${schematter_archive}" "${uv_archive}"

COPY --from=remind-builder /usr/local/lib/openlia/remind/ /usr/local/lib/openlia/remind/
RUN ln -sf /usr/local/lib/openlia/remind/current/bin/remind /usr/local/bin/remind
COPY --chmod=0644 packages/workspace-ui/dist/openui-authoring.js /usr/local/lib/openlia/openui-authoring.js
RUN printf '#!/bin/sh\nexec /usr/local/bin/bun /usr/local/lib/openlia/openui-authoring.js "$@"\n' > /usr/local/bin/openlia-openui \
    && chmod 0755 /usr/local/bin/openlia-openui
COPY --chmod=0644 packages/workspace-ui/dist/openlia-schema.js /usr/local/lib/openlia/openlia-schema.js
RUN printf '#!/bin/sh\nexec /usr/local/bin/bun /usr/local/lib/openlia/openlia-schema.js "$@"\n' > /usr/local/bin/openlia-schema \
    && chmod 0755 /usr/local/bin/openlia-schema
COPY --chmod=0755 docker/secret-source.sh /usr/local/bin/openlia-secret-source
COPY --chmod=0644 docker/openlia_link_rewriter.py /tmp/openlia_link_rewriter.py
COPY --chmod=0644 docker/openlia_link_rewriter.pth /tmp/openlia_link_rewriter.pth
COPY --chmod=0644 docker/openlia_dashboard_auth.py /tmp/openlia_dashboard_auth.py
COPY --chmod=0644 docker/openlia_dashboard_auth.pth /tmp/openlia_dashboard_auth.pth
COPY --chmod=0644 docker/openlia_schema_hook.py /tmp/openlia_schema_hook.py
COPY --chmod=0644 docker/openlia_schema_hook.pth /tmp/openlia_schema_hook.pth
RUN /opt/hermes/.venv/bin/python - <<'PY'
import pathlib
import shutil
import site

target = pathlib.Path(site.getsitepackages()[0])
target.mkdir(parents=True, exist_ok=True)
for name in (
    "openlia_link_rewriter.py",
    "openlia_link_rewriter.pth",
    "openlia_dashboard_auth.py",
    "openlia_dashboard_auth.pth",
    "openlia_schema_hook.py",
    "openlia_schema_hook.pth",
):
    src = pathlib.Path("/tmp") / name
    dst = target / name
    shutil.copy2(src, dst)
    dst.chmod(0o644)
    src.unlink()
PY

# Keep the upstream default USER and ENTRYPOINT unchanged. s6 must start as
# root so the upstream volume setup can drop supervised processes to hermes.
ENV HERMES_HOME=/opt/data \
    OPENLIA_DATA_ROOT=/opt/data \
    OPENLIA_WORKSPACE_ROOT=/opt/data/workspace \
    HERMES_TIMEZONE="Asia/Ho_Chi_Minh" \
    TZ="Asia/Ho_Chi_Minh" \
    PATH="/usr/local/bin:/opt/hermes/bin:/opt/hermes/.venv/bin:${PATH}"
