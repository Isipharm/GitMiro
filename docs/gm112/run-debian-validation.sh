#!/usr/bin/env bash
# GM-112: the full Rust suite with Debian 12's Git 2.39.5, in a throwaway rust:1.94-bookworm container (recipe of GM-110). The
# repository is mounted read-only and the tests run on `git archive <sha>`. This script is copied inside the container before
# it runs, with its SHA-256 recorded; dependencies are installed in the container only. A wrapper logs the version of every
# Git process the tests start. From the repository root, in Git Bash, with Docker Desktop running:
#   MSYS_NO_PATHCONV=1 docker run --rm --pull never -v "$(pwd -W):/src:ro" -v "<out-dir>:/out" rust:1.94-bookworm \
#     bash -c "tr -d '\r' < /src/docs/gm112/run-debian-validation.sh > /tmp/run.sh && bash /tmp/run.sh <sha>"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
sha=${1:?pass the source SHA to test}
sha256sum /tmp/run.sh > /out/script-sha256.txt
apt-get update -qq
apt-get install -y -qq libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev pkg-config >/dev/null
useradd -m tester
mkdir /work
git -c safe.directory=/src -C /src archive "$sha" | tar -C /work -xf -
tree=$(git -c safe.directory=/src -C /src rev-parse "$sha:src-tauri")
chown -R tester /work /out
mkdir -p /opt/gitwrap
printf '#!/bin/sh\necho "$(/usr/bin/git --version)" >> /tmp/git-calls.log\nexec /usr/bin/git "$@"\n' > /opt/gitwrap/git
chmod 755 /opt/gitwrap/git
cat > /tmp/run-as-tester.sh <<EOS
export PATH=/opt/gitwrap:\$PATH HOME=/home/tester
{ printf 'Image: rust:1.94-bookworm, Debian '; cat /etc/debian_version; printf 'Git: '; git --version; rustc --version; cargo --version
  echo "Source SHA: $sha"; echo "src-tauri tree: $tree"; } > /out/env.txt
cd /work/src-tauri
: > /tmp/git-calls.log
code=0; cargo test --locked > /out/cargo-test.txt 2>&1 || code=\$?
echo "cargo-test \$code" > /out/exit-codes.txt
sort /tmp/git-calls.log | uniq -c > /out/git-versions.txt
EOS
su tester -s /bin/bash -c "bash /tmp/run-as-tester.sh"
cat /out/env.txt /out/exit-codes.txt /out/git-versions.txt; grep '^test result:' /out/cargo-test.txt
