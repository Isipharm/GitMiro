#!/usr/bin/env bash
# GM-110: run probe-actions.sh with Debian 12's Git 2.39.5 in a throwaway container, without network, as a non-root user.
# The script is copied into the container before it runs (a bind-mounted script edited during the run would be read at
# a stale offset), and its SHA-256 is recorded next to the results. From the repository root, in Git Bash, with Docker
# Desktop running and the image rust:1.94-bookworm present locally (nothing is pulled: --pull never):
#   bash docs/gm110/run-docker.sh <out-dir>
set -eu
OUTDIR=$(cd "${1:?usage: run-docker.sh <out-dir>}" && pwd -W)
SRC=$(cd "$(dirname "$0")" && pwd -W)
MSYS_NO_PATHCONV=1 docker run --rm --pull never --network none \
  -v "$SRC:/src:ro" -v "$OUTDIR:/out" rust:1.94-bookworm bash -c '
set -eu
useradd -m gm110probe
mkdir /p && tr -d "\r" < /src/probe-actions.sh > /p/probe-actions.sh && chmod 555 /p /p/probe-actions.sh
{ echo "image: rust:1.94-bookworm"; cat /etc/debian_version; git --version; sha256sum /p/probe-actions.sh; uname -srm; } > /out/env.txt
su gm110probe -s /bin/bash -c "mkdir -p /tmp/gm110 && bash /p/probe-actions.sh /tmp/gm110/w > /tmp/gm110/console.txt 2>&1; \
  cp /tmp/gm110/console.txt /tmp/gm110/w/out/results.tsv /tmp/; tar -C /tmp/gm110/w/out -cf /tmp/probes.tar probes"
cp /tmp/console.txt /tmp/results.tsv /tmp/probes.tar /out/
'
