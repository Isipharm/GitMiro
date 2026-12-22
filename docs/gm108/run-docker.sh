#!/usr/bin/env bash
# GM-108: run probe-ops.sh with Debian 12's Git 2.39.5 in a throwaway container, without network, as a non-root user.
# The script is copied into the container before it runs (a bind-mounted script edited during the run would be read at
# a stale offset), and its SHA-256 is recorded next to the results. From the repository root, in Git Bash, with Docker
# Desktop running and the image rust:1.94-bookworm present locally (nothing is pulled: --pull never):
#   bash docs/gm108/run-docker.sh <out-dir>
set -eu
OUTDIR=$(cd "${1:?usage: run-docker.sh <out-dir>}" && pwd -W)
SRC=$(cd "$(dirname "$0")" && pwd -W)
MSYS_NO_PATHCONV=1 docker run --rm --pull never --network none \
  -v "$SRC:/src:ro" -v "$OUTDIR:/out" rust:1.94-bookworm bash -c '
set -eu
useradd -m gm108probe
mkdir /p && tr -d "\r" < /src/probe-ops.sh > /p/probe-ops.sh && chmod 555 /p /p/probe-ops.sh
{ echo "image: rust:1.94-bookworm"; cat /etc/debian_version; git --version; sha256sum /p/probe-ops.sh; uname -srm; } > /out/env.txt
su gm108probe -s /bin/bash -c "mkdir -p /tmp/gm108 && bash /p/probe-ops.sh /tmp/gm108/w > /tmp/gm108/console.txt 2>&1; \
  cp /tmp/gm108/console.txt /tmp/gm108/w/out/results.tsv /tmp/; tar -C /tmp/gm108/w/out -cf /tmp/probes.tar probes"
cp /tmp/console.txt /tmp/results.tsv /tmp/probes.tar /out/
'
