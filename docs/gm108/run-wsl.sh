#!/usr/bin/env bash
# GM-108: run probe-ops.sh with the WSL Ubuntu Git (2.43). The script is copied to the Linux file system first (line
# endings stripped, read-only copy) and its SHA-256 recorded. From the repository root, in Git Bash:
#   bash docs/gm108/run-wsl.sh <out-dir>
# The temporary directory /tmp/gm108-<pid> inside WSL is removed at the end.
set -eu
OUTDIR=$(cd "${1:?usage: run-wsl.sh <out-dir>}" && pwd)
SRC=$(cd "$(dirname "$0")" && pwd)
WSRC=$(wsl -d Ubuntu -- wslpath -a "$(cygpath -m "$SRC")" | tr -d '\r')
WOUT=$(wsl -d Ubuntu -- wslpath -a "$(cygpath -m "$OUTDIR")" | tr -d '\r')
MSYS_NO_PATHCONV=1 wsl -d Ubuntu --exec bash -c '
set -eu
T=/tmp/gm108-$$; mkdir -p $T
tr -d "\r" < "$1/probe-ops.sh" > $T/probe-ops.sh; chmod 444 $T/probe-ops.sh
{ cat /etc/os-release | grep PRETTY_NAME; git --version; sha256sum $T/probe-ops.sh; uname -srm; } > "$2/env.txt"
bash $T/probe-ops.sh $T/w > "$2/console.txt" 2>&1 || true
cp $T/w/out/results.tsv "$2/"; tar -C $T/w/out -cf "$2/probes.tar" probes
rm -rf $T
' _ "$WSRC" "$WOUT"
