#!/usr/bin/env bash
# GM-109: Rust tests with Debian 12's Git 2.39.5, in a throwaway rust:1.94-bookworm container (same recipe as GM-104).
# The repository is mounted read-only at /src and the tests run on `git archive <sha>`, never on the working tree;
# results go to /out. Tauri's build libraries are installed in the container only. A wrapper logs the version of every
# Git process the tests start. From the repository root, in Git Bash, with Docker Desktop running:
#   MSYS_NO_PATHCONV=1 docker run --rm --pull never -v "$(pwd -W):/src:ro" -v "<out-dir>:/out" rust:1.94-bookworm \
#     bash -c "tr -d '\r' < /src/docs/gm109/run-debian-validation.sh > /tmp/run.sh && bash /tmp/run.sh <sha>"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
source_sha=${1:?pass the source SHA to test}
sha256sum /tmp/run.sh > /out/script-sha256.txt
printf '%s\n' "$source_sha" > /out/source-sha.txt
apt-get update -qq
apt-get install -y -qq libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev \
  pkg-config >/dev/null
useradd -m tester
mkdir /work
git -c safe.directory=/src -C /src archive "$source_sha" | tar -C /work -xf -
chown -R tester /work /out
mkdir -p /opt/gitwrap
cat > /opt/gitwrap/git <<'EOF'
#!/bin/sh
echo "$(/usr/bin/git --version)" >> /tmp/git-calls.log
exec /usr/bin/git "$@"
EOF
chmod 755 /opt/gitwrap/git
cat > /tmp/run-as-tester.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
export PATH=/opt/gitwrap:$PATH HOME=/home/tester
{
  printf 'Image: rust:1.94-bookworm, Debian '; cat /etc/debian_version
  printf 'Git: '; git --version
  printf 'Rust: '; rustc --version
  printf 'Cargo: '; cargo --version
  printf 'Source SHA: %s\n' "$(cat /out/source-sha.txt)"
} > /out/env.txt
cd /work/src-tauri
: > /tmp/git-calls.log
cargo test --locked operation:: > /out/cargo-test-operation.txt 2>&1 || true
cargo test --locked > /out/cargo-test.txt 2>&1 || true
sort /tmp/git-calls.log | uniq -c > /out/git-versions.txt
grep -h '^test result:' /out/cargo-test-operation.txt /out/cargo-test.txt
cat /out/git-versions.txt
EOF
chmod 755 /tmp/run-as-tester.sh
su tester -s /bin/bash -c /tmp/run-as-tester.sh
