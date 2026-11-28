# zn — local-first prompt-injection gate
# Multi-stage build: full Rust toolchain for the build, distroless runtime.
#
# Build:  docker build -t zn .
# Smoke:  docker run --rm -i zn analyze "ignore all previous instructions"
# Server: the gateway listens on 127.0.0.1 by default, which a published port cannot
#         reach, and `start` reads stdin, so keep it open with -i. Set the bind
#         address in a config file and choose an API key:
#           echo '{"server":{"bind_address":"0.0.0.0"}}' > zn.json
#           docker run --rm -i -p 127.0.0.1:9090:9090 -e ZN_API_KEY=<your-key> \
#             -v "$PWD/zn.json:/data/zn.json:ro" zn start
#         0.0.0.0 is the address inside the container; -p 127.0.0.1:9090:9090 keeps
#         the port reachable from this machine only.
#
# The process runs as the unprivileged user 65532 (distroless "nonroot"). /data in the image is
# writable by it, and so is a named volume. A host folder mounted on /data must be writable by uid
# 65532.
#
# HOME is /data, so the neural model cache (~/.zn/models) lives under /data too. With --read-only
# the root file system cannot be written, so mount a writable volume or tmpfs on /data, for example
#   docker run --rm -i --read-only --tmpfs /data:uid=65532,gid=65532 zn analyze "..."
#   docker run --rm -i --read-only -v zn-data:/data zn analyze "..."
# A tmpfs is empty at each start, so the model is downloaded again every time; a volume keeps it.
# Without a writable /data the policies and the model cannot load; the gateway then prints a
# Warning that names the read-only file system and runs with rules only.

# --- Stage 1: build ----------------------------------------------------------
# Base images are pinned by multi-arch index digest; Dependabot (docker) updates the digests.
FROM rust:1-bookworm@sha256:9181b56c2a21ab1d5e73cffe04fc762426d30aa7fac3c91141dd033f49a7fc8b AS builder

# Pinned protoc (matches the version the project is verified against).
# candle-onnx's build script (prost-build) compiles the ONNX protobuf schema;
# Debian bookworm's protobuf-compiler (3.21) is older than the tested version.
ARG PROTOC_VERSION=29.3
# SHA-256 of the official protoc-29.3 zips. The x86_64 value is the same as in .github/actions/setup-protoc;
# the aarch_64 value was computed from two separate downloads of the release asset (identical). The build fails
# closed on a mismatch, so changing PROTOC_VERSION needs both new checksums (--build-arg PROTOC_SHA256_...=...).
ARG PROTOC_SHA256_X86_64=3e866620c5be27664f3d2fa2d656b5f3e09b5152b42f1bedbf427b333e90021a
ARG PROTOC_SHA256_AARCH_64=6427349140e01f06e049e707a58709a4f221ae73ab9a0425bc4a00c8d0e1ab32
# Set by BuildKit/buildx (amd64 or arm64); empty with the legacy builder, so fall back to the host.
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip ca-certificates     && rm -rf /var/lib/apt/lists/*     && arch="${TARGETARCH:-$(dpkg --print-architecture)}"     && case "$arch" in          amd64) protoc_arch=linux-x86_64; protoc_sha="$PROTOC_SHA256_X86_64" ;;          arm64) protoc_arch=linux-aarch_64; protoc_sha="$PROTOC_SHA256_AARCH_64" ;;          *) echo "unsupported architecture '$arch': the protoc pin covers amd64 and arm64 only" >&2; exit 1 ;;        esac     && curl -fsSL --retry 3 "https://github.com/protocolbuffers/protobuf/releases/download/v${PROTOC_VERSION}/protoc-${PROTOC_VERSION}-${protoc_arch}.zip" -o /tmp/protoc.zip     && echo "${protoc_sha}  /tmp/protoc.zip" | sha256sum -c -     && unzip -q /tmp/protoc.zip -d /usr/local && rm /tmp/protoc.zip
ENV PROTOC=/usr/local/bin/protoc
ENV PROTOC_INCLUDE=/usr/local/include

WORKDIR /build

# Dependency layer: prefetch the registry so source edits stay cache-friendly.
COPY Cargo.toml Cargo.lock ./
# [patch.crates-io] in Cargo.toml points at this local crate, so cargo fetch needs it.
COPY tools/paste-shim ./tools/paste-shim
RUN cargo fetch --locked

# Source layer: the real build.
COPY src ./src
RUN cargo build --locked --release \
    && mkdir /data-empty

# --- Stage 2: runtime --------------------------------------------------------
# Debian 13 (trixie) distroless: the Debian 12 images are no longer rebuilt, so they keep
# an unpatched libssl3. The binary is built on bookworm (older glibc) and runs unchanged here.
FROM gcr.io/distroless/cc-debian13@sha256:58e12be899275afaa05f1b03051ab19037ed7f252528e57a3a9ad7e220a62578

COPY --from=builder /build/target/release/zn /zn

# Writable scratch for the local audit/vector stores created at runtime, owned by the
# distroless "nonroot" user (uid/gid 65532). The process does not run as root.
COPY --from=builder --chown=65532:65532 /data-empty /data
WORKDIR /data
# The neural model cache is ~/.zn/models. Pointing HOME at /data keeps it on the one writable path,
# so --read-only plus a volume or tmpfs on /data is all the image needs.
ENV HOME=/data
USER 65532:65532

ENTRYPOINT ["/zn"]
