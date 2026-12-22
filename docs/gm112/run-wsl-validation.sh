#!/usr/bin/env bash
# GM-112 WSL checks (Git 2.43) on an isolated `git archive` of <sha>; nothing is installed. The script is piped to bash, so an
# edit of this file during the run has no effect. Every exit code is recorded. From the repository root, in Git Bash:
#   MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu -- bash -c "tr -d '\r' < /mnt/<repo>/docs/gm112/run-wsl-validation.sh | bash -s -- /mnt/<repo> <sha> /mnt/<out>"
set -uo pipefail
source=$1 sha=$2 out=$3
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
mkdir -p "$out"
work=$(mktemp -d /tmp/gm112-wsl.XXXXXX)
trap 'rm -rf -- "$work"' EXIT
git -c safe.directory='*' -C "$source" archive "$sha" | tar -x -C "$work"
{ printf 'Git: '; git --version; printf 'Rust: '; rustc --version; printf 'Cargo: '; cargo --version
  printf 'Source SHA: %s\n' "$sha"; printf 'src-tauri tree: '; git -c safe.directory='*' -C "$source" rev-parse "$sha:src-tauri"; } > "$out/env.txt"
cd "$work/src-tauri" || exit 1
: > "$out/exit-codes.txt"
step() { local name=$1; shift; "$@" > "$out/$name.txt" 2>&1; echo "$name $?" >> "$out/exit-codes.txt"; }
step fmt cargo fmt --check
step clippy cargo clippy --locked --offline --all-targets -- -D warnings
step cargo-test cargo test --locked --offline
sed -i "s#$work#<work>#g" "$out"/*.txt
cat "$out/exit-codes.txt"; grep '^test result:' "$out/cargo-test.txt"
