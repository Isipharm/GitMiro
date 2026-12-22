#!/usr/bin/env bash
# GM-110: run probe-actions.sh with the WSL Ubuntu Git (2.43). The script is copied to the Linux file system first (line
# endings stripped, read-only copy) and its SHA-256 recorded. From the repository root, in Git Bash:
#   bash docs/gm110/run-wsl.sh <out-dir>
# The temporary directory /tmp/gm110-<pid> inside WSL is removed at the end.
set -eu
OUTDIR=$(cd "${1:?usage: run-wsl.sh <out-dir>}" && pwd)
SRC=$(cd "$(dirname "$0")" && pwd)
WSRC=$(wsl -d Ubuntu -- wslpath -a "$(cygpath -m "$SRC")" | tr -d '\r')
WOUT=$(wsl -d Ubuntu -- wslpath -a "$(cygpath -m "$OUTDIR")" | tr -d '\r')
MSYS_NO_PATHCONV=1 wsl -d Ubuntu --exec bash -c '
set -eu
T=/tmp/gm110-$$; mkdir -p $T
tr -d "\r" < "$1/probe-actions.sh" > $T/probe-actions.sh; chmod 444 $T/probe-actions.sh
{ cat /etc/os-release | grep PRETTY_NAME; git --version; sha256sum $T/probe-actions.sh; uname -srm; } > "$2/env.txt"
bash $T/probe-actions.sh $T/w > "$2/console.txt" 2>&1 || true
cp $T/w/out/results.tsv "$2/"; tar -C $T/w/out -cf "$2/probes.tar" probes
rm -rf $T
' _ "$WSRC" "$WOUT"
