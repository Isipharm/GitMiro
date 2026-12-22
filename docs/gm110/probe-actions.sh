#!/usr/bin/env bash
# GM-110 (T5.2.3): complementary probes of Continue / Skip / Abort before their backend is written (arbitrations B1 to
# B7 of docs/gm109-operation-detection.md, section 13). The isolation harness, the fixtures and the helpers are those of
# docs/gm108/probe-ops.sh (GM-108), copied unchanged except for the GM110 names, a second sleeping-hook switch
# (HOOK_SLEEP2: sleep from the second call of a hook) and the native probe folder NPD for GIT_TRACE2_EVENT.
# Read-only towards everything outside <work-dir>: every repository is created there, HOME, XDG_CONFIG_HOME and the
# global config point there, the system config is ignored, inherited GIT_* variables are removed, the identity is
# fictitious, hooks, editors and the GPG program are test scripts, exec instructions only append to a log in the
# probe folder, and there is no remote.
#
# Usage: bash probe-actions.sh <new-or-empty-work-dir> [comma-separated probe ids]
# Output: <work-dir>/out/results.tsv and <work-dir>/out/probes/<id>/ (snapshots before/after, command, outputs, logs).
W=${1:?usage: probe-ops.sh <work-dir> [ids]}
FILTER=${2:-}
mkdir -p "$W" || exit 2
W=$(cd "$W" && pwd)
if [ -n "$(ls -A "$W")" ]; then echo "work dir $W is not empty" >&2; exit 2; fi
OUT=$W/out
mkdir -p "$OUT/probes" "$W/bin" "$W/hooks" "$W/home/.config" "$W/r"
NW=$W; command -v cygpath >/dev/null && NW=$(cygpath -m "$W")   # native form for values Git reads itself

# ---------- isolation ----------
for v in $(env | sed -n 's/^\(GIT_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
unset EDITOR VISUAL GPG_TTY SSH_AUTH_SOCK SSH_ASKPASS GCM_INTERACTIVE PAGER LESS
export HOME=$W/home XDG_CONFIG_HOME=$W/home/.config GNUPGHOME=$W/home/.gnupg-unused
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=$W/home/.gitconfig
export GIT_TERMINAL_PROMPT=0 GIT_PAGER=cat LC_ALL=C LANG=C TZ=UTC
export GIT_AUTHOR_NAME="GM110 Probe" GIT_AUTHOR_EMAIL="probe@example.invalid"
export GIT_COMMITTER_NAME="GM110 Probe" GIT_COMMITTER_EMAIL="probe@example.invalid"
export GIT_AUTHOR_DATE="2026-01-02T00:00:00Z" GIT_COMMITTER_DATE="2026-01-02T00:00:00Z"
: > "$GIT_CONFIG_GLOBAL"
git config --global init.defaultBranch main
git config --global core.autocrlf false
git config --global advice.detachedHead false

# ---------- test programs ----------
cat > "$W/bin/editor-ok" <<'EOF'
#!/bin/sh
echo "editor-ok $(basename "$1")" >> "$GM110_LOG/editor.log"
exit 0
EOF
cat > "$W/bin/editor-fail" <<'EOF'
#!/bin/sh
echo "editor-fail $(basename "$1")" >> "$GM110_LOG/editor.log"
exit 1
EOF
cat > "$W/bin/gpg-ok" <<'EOF'
#!/bin/sh
echo "gpg-ok $*" >> "$GM110_LOG/gpg.log"
cat > /dev/null
echo "[GNUPG:] BEGIN_SIGNING" >&2
echo "[GNUPG:] SIG_CREATED D 1 8 00 0 GM110FAKE" >&2
printf -- '-----BEGIN PGP SIGNATURE-----\n\nR00xMDggZmFrZQ==\n-----END PGP SIGNATURE-----\n'
EOF
cat > "$W/bin/gpg-fail" <<'EOF'
#!/bin/sh
echo "gpg-fail $*" >> "$GM110_LOG/gpg.log"
cat > /dev/null
echo "gpg: signing failed: No secret key (GM-108 fake)" >&2
exit 2
EOF
cat > "$W/hooks/_hook" <<'EOF'
#!/bin/sh
n=$(basename "$0")
echo "$n" >> "$GM110_LOG/hooks.log"
case " $HOOK_SLEEP " in *" $n "*) sleep 20; echo "$n-slept" >> "$GM110_LOG/hooks.log";; esac
case " $HOOK_SLEEP2 " in *" $n "*) [ "$(grep -c "^$n$" "$GM110_LOG/hooks.log")" -ge 2 ] && { sleep 20; echo "$n-slept" >> "$GM110_LOG/hooks.log"; };; esac
case " $HOOK_FAIL " in *" $n "*) echo "hook $n refused (GM-108 probe)" >&2; exit 1;; esac
exit 0
EOF
for h in pre-commit prepare-commit-msg commit-msg post-commit pre-merge-commit post-merge pre-rebase post-rewrite \
  post-checkout pre-applypatch applypatch-msg post-applypatch; do cp "$W/hooks/_hook" "$W/hooks/$h"; done
rm "$W/hooks/_hook"
chmod 755 "$W"/bin/* "$W"/hooks/*
export GIT_EDITOR="$W/bin/editor-ok"
ED_FAIL="$W/bin/editor-fail"

# ---------- helpers ----------
gp() { git rev-parse --path-format=absolute --git-path "$1" 2>/dev/null; }
gps() { local a=() x; for x in "$@"; do a+=(--git-path "$x"); done; git rev-parse --path-format=absolute "${a[@]}" 2>/dev/null; }
MARKERS="MERGE_HEAD MERGE_MSG MERGE_MODE MERGE_AUTOSTASH AUTO_MERGE SQUASH_MSG REBASE_HEAD CHERRY_PICK_HEAD REVERT_HEAD
ORIG_HEAD rebase-merge rebase-apply sequencer BISECT_LOG BISECT_START BISECT_TERMS index.lock HEAD.lock"

# Proposed detection rule (section 5 of docs/gm110-operation-audit.md). Prints:
# <label> unmerged=<n> prog=<n/m> seq=<todo lines> stop=<conflict|edit|uncommitted|other> bisect=<0|1> markers=[...]
# Since Git 2.26 every rebase-merge run writes rebase-merge/interactive, so `git rebase` and `git rebase -i` read the
# same on disk: both are labelled rebase-m.
valid_head() { local o; o=$(head -n 1 "$1" 2>/dev/null); [ -n "$o" ] && git rev-parse -q --verify "$o^{commit}" >/dev/null 2>&1; }
detect() {
  local m="" label prog="" seq="" bis=0 n bad=0 stop rm ra mh ch rh sq bl
  { read -r rm; read -r ra; read -r mh; read -r ch; read -r rh; read -r sq; read -r bl; } < <(gps rebase-merge rebase-apply \
    MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD sequencer BISECT_LOG)
  [ -d "$rm" ] && m="$m rebase-merge"
  [ -d "$ra" ] && m="$m rebase-apply"
  if [ -e "$mh" ]; then m="$m MERGE_HEAD"; valid_head "$mh" || bad=1; fi
  if [ -e "$ch" ]; then m="$m CHERRY_PICK_HEAD"; valid_head "$ch" || bad=1; fi
  if [ -e "$rh" ]; then m="$m REVERT_HEAD"; valid_head "$rh" || bad=1; fi
  [ -d "$sq" ] && m="$m sequencer"
  [ -e "$bl" ] && bis=1
  n=$(git ls-files -u 2>/dev/null | cut -f2 | sort -u | wc -l | tr -d ' ')
  [ -f "$sq/todo" ] && seq=$(grep -cv '^#\|^$' "$sq/todo")
  if [ "$n" -gt 0 ]; then stop=conflict; elif [ -f "$rm/amend" ]; then stop=edit; else stop=other; fi
  # A rebase writes CHERRY_PICK_HEAD itself when a step is applied but not committed (it became empty with
  # --empty=ask, or its commit failed: signing, hook): the marker then names the step the rebase is on (last line of
  # rebase-merge/done). Any other CHERRY_PICK_HEAD inside a rebase is a cherry-pick started by hand: ambiguous.
  if [ -d "$rm" ] && [ -e "$ch" ] && [ "$(head -n 1 "$ch")" = "$(git rev-parse -q --verify "$(grep -v '^#' "$rm/done" 2>/dev/null | tail -n 1 | cut -d' ' -f2)" 2>/dev/null)" ]; then
    m=${m/ CHERRY_PICK_HEAD/}; stop=uncommitted
  fi
  case "$m" in
    *rebase-merge*rebase-apply*) label=ambiguous ;;
    *rebase-merge*CHERRY_PICK_HEAD*|*rebase-merge*REVERT_HEAD*|*rebase-apply*CHERRY_PICK_HEAD*|*rebase-apply*REVERT_HEAD*) label=ambiguous ;;
    *rebase-merge*)
      if [ -f "$rm/head-name" ] && [ -f "$rm/onto" ] && [ -f "$rm/git-rebase-todo" -o -f "$rm/done" ]; then
        label=rebase-m; prog="$(cat "$rm/msgnum" 2>/dev/null)/$(cat "$rm/end" 2>/dev/null)"
        # MERGE_HEAD inside a rebase belongs to it only when the current step is a `merge` command (rebase -r).
        case "$m" in *MERGE_HEAD*)
          if [ "$(grep -v '^#' "$rm/done" 2>/dev/null | tail -n 1 | cut -d' ' -f1)" = merge ]; then label="$label+merge"
          else label=ambiguous; fi ;; esac
      else label=unknown; fi ;;
    *rebase-apply*)
      if [ -f "$ra/applying" ]; then label=am; elif [ -f "$ra/rebasing" ]; then label=rebase-a; else label=unknown; fi
      prog="$(cat "$ra/next" 2>/dev/null)/$(cat "$ra/last" 2>/dev/null)" ;;
    *MERGE_HEAD*CHERRY_PICK_HEAD*|*MERGE_HEAD*REVERT_HEAD*|*CHERRY_PICK_HEAD*REVERT_HEAD*) label=ambiguous ;;
    *MERGE_HEAD*) label=merge ;;
    *CHERRY_PICK_HEAD*) label=cherry-pick ;;
    *REVERT_HEAD*) label=revert ;;
    *sequencer*)
      case "$(grep -v '^#\|^$' "$sq/todo" 2>/dev/null | head -n 1 | cut -d' ' -f1)" in
        pick|p) label=cherry-pick-stopped ;;
        revert) label=revert-stopped ;;
        *) label=unknown ;;
      esac ;;
    *) if [ "$bis" = 1 ]; then label=bisect; elif [ "$n" -gt 0 ]; then label=conflicts-only; else label=none; fi ;;
  esac
  [ "$bad" = 1 ] && label=unknown
  echo "$label unmerged=$n prog=$prog seq=$seq stop=$stop bisect=$bis markers=[${m# }]"
}

snap() { # snap <name> [dir]
  local f=$PD/$1.txt
  ( [ -n "$2" ] && cd "$2"
    echo "## head"; git symbolic-ref -q HEAD || echo "(detached)"; git rev-parse -q --verify HEAD || echo "(unborn)"
    echo "## git-dir"; git rev-parse --path-format=relative --git-dir --git-common-dir 2>&1
    echo "## refs"; git for-each-ref --format='%(objectname) %(refname)'
    echo "## markers"
    paste -d' ' <(printf '%s\n' $MARKERS) <(gps $MARKERS) | while read -r mk p; do
      if [ -d "$p" ]; then
        (cd "$p" && find . -type f | sort | while read -r x; do
          echo "$mk/${x#./}:"; head -n 12 "$x" | sed 's/^/  | /'; done)
      elif [ -e "$p" ]; then echo "$mk:"; head -n 12 "$p" | sed 's/^/  | /'; fi
    done
    echo "## detect"; detect
    echo "## git-status-says"
    git -c color.status=never --no-optional-locks status 2>&1 | grep -E 'You (are|have|had)|currently|in progress|Last command|Next command|interactive rebase|bisect|All conflicts|nothing to commit'
    echo "## index"; git ls-files -s
    echo "## status"; git --no-optional-locks status --porcelain=v2 --untracked-files=all --ignored
    echo "## worktree"
    local files; mapfile -t files < <(find . -name .git -prune -o -type f -print | sort)
    if [ ${#files[@]} -gt 0 ]; then
      paste -d' ' <(printf '%s\n' "${files[@]}") <(git hash-object --no-filters -- "${files[@]}") | while read -r x h; do
        echo "$x $h"; head -n 8 "$x" | sed 's/^/  | /'; done
    fi
    echo "## stash"; git stash list --format='%gd %H %s'
    echo "## reflog"; git reflog -n 6 --format='%H %gs' 2>/dev/null
  ) > "$f" 2>&1
}

q() { "$@" >> "$PD/setup.log" 2>&1; }          # setup step; preconditions check the outcome
N=0
cm() { N=$((N + 1)); local d; d=$(printf '2026-01-01T00:%02d:00Z' "$N")
  GIT_AUTHOR_DATE=$d GIT_COMMITTER_DATE=$d git commit -q "$@" >> "$PD/setup.log" 2>&1; }
put() { printf "$2" > "$1"; }                  # put <file> <printf format>
fail() { FAILS="$FAILS; $*"; }
note() { NOTES="$NOTES; $*"; }
pre() { local d; d=$(detect | cut -d' ' -f1); [[ "$d" =~ ^($1)$ ]] || SETUP_FAIL="${SETUP_FAIL}precondition detect=$d expected $1 "; }
na() { NA="$*"; }

act() { # act [VAR=value ...] command...
  [ -n "$SETUP_FAIL$NA" ] && return
  snap before; DB=$(detect | cut -d' ' -f1)
  : > "$GM110_LOG/hooks.log"; : > "$GM110_LOG/editor.log"; : > "$GM110_LOG/gpg.log"
  local envs=()
  while [[ "$1" == *=* ]]; do envs+=("$1"); shift; done
  printf '%s\n' "${envs[*]} $*" > "$PD/cmd.txt"
  env "${envs[@]}" timeout -s "${KSIG:-TERM}" "${TMO:-60}" "$@" < /dev/null > "$PD/stdout.txt" 2> "$PD/stderr.txt"
  EXIT=$?; ACTED=1
  snap after; DA=$(detect | cut -d' ' -f1)
}
look() { [ -n "$SETUP_FAIL$NA" ] && return; snap state; DB=$(detect | cut -d' ' -f1); DA=$DB; }

x_exit0() { [ "$EXIT" = 0 ] || fail "exit=$EXIT expected 0"; }
x_exitnz() { REFUSAL=1; [ "$EXIT" != 0 ] || fail "exit=0 expected non-zero"; }
x_detect() { local d; d=$(detect | cut -d' ' -f1); [[ "$d" =~ ^($1)$ ]] || fail "detect=$d expected $1"; }
x_same() { cmp -s "$PD/before.txt" "$PD/after.txt" || fail "state changed"; }
x_unchanged_if_failed() { if [ "$EXIT" != 0 ]; then REFUSAL=1; x_same; fi; }
x_head() { [ "$(git rev-parse -q --verify HEAD)" = "$1" ] || fail "HEAD=$(git rev-parse --short HEAD) expected ${1:0:7}"; }
x_ref() { [ "$(git rev-parse -q --verify "$1")" = "$2" ] || fail "$1=$(git rev-parse --short "$1") expected ${2:0:7}"; }
x_branch() { [ "$(git symbolic-ref -q HEAD)" = "$1" ] || fail "HEAD ref=$(git symbolic-ref -q HEAD) expected $1"; }
x_file() { [ -f "$1" ] && [ "$(cat "$1")" = "$(printf "$2")" ] || fail "$1='$(head -c 40 "$1" 2>/dev/null | tr '\n' '|')' expected '$2'"; }
x_nofile() { [ ! -e "$1" ] || fail "$1 exists"; }
x_marker() { if [ "$1" = present ]; then [ -e "$(gp "$2")" ] || fail "$2 absent"; else [ ! -e "$(gp "$2")" ] || fail "$2 present"; fi; }
x_unmerged() { local n; n=$(git ls-files -u | cut -f2 | sort -u | wc -l | tr -d ' '); [ "$n" = "$1" ] || fail "unmerged=$n expected $1"; }
x_stash() { local n; n=$(git stash list | wc -l | tr -d ' '); [ "$n" = "$1" ] || fail "stash=$n expected $1"; }
x_count() { local n; n=$(git rev-list --count "$1"); [ "$n" = "$2" ] || fail "count $1=$n expected $2"; }
x_parents() { local n; n=$(git rev-list --parents -n 1 HEAD | wc -w | tr -d ' '); [ "$((n - 1))" = "$1" ] || fail "parents=$((n - 1)) expected $1"; }
x_signed() { git cat-file commit HEAD | grep -q '^gpgsig' || fail "HEAD not signed"; }
x_staged() { git diff --cached --quiet -- "$1" && fail "$1 not staged"; }
x_notstaged() { git diff --cached --quiet -- "$1" || fail "$1 staged"; }
# Data-loss observation, not a verdict: was <file> still holding <content> after the action?
keep() { if [ ! -e "$1" ]; then note "$1 DELETED"; elif [ "$(cat "$1")" = "$(printf "$2")" ]; then note "$1 kept";
  else note "$1 LOST(now '$(head -n 1 "$1" | head -c 30)')"; fi; }
keep_staged() { if git diff --cached --quiet -- "$1"; then note "$1 index=HEAD"; else note "$1 still staged"; fi; }

finish() {
  local v changed=- ed hk gpg
  if [ -n "$NA" ]; then v=NA; NOTES="$NOTES; $NA"
  elif [ -n "$SETUP_FAIL" ]; then v=UNEXPECTED; FAILS="; $SETUP_FAIL$FAILS"
  elif [ -n "$FAILS" ]; then v=UNEXPECTED
  elif [ "$REFUSAL" = 1 ]; then v=EXPECTED_REFUSAL
  else v=PASS; fi
  if [ "$ACTED" = 1 ]; then cmp -s "$PD/before.txt" "$PD/after.txt" && changed=no || changed=yes; fi
  ed=$(wc -l < "$GM110_LOG/editor.log" 2>/dev/null | tr -d ' ')
  hk=$(sort -u "$GM110_LOG/hooks.log" 2>/dev/null | tr '\n' ',' | sed 's/,$//')
  gpg=$(wc -l < "$GM110_LOG/gpg.log" 2>/dev/null | tr -d ' ')
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$ID" "$CAT" "$v" "${EXIT}" "$DB" "$DA" "$changed" \
    "${ed:-0}" "${hk:--}" "${gpg:-0}" "$TITLE" "${FAILS#; }" "${NOTES#; }" >> "$OUT/results.tsv"
  printf '%-6s %-17s %s\n' "$ID" "$v" "$TITLE"
}

probe() { # probe <id> <category> <title> <function>
  ID=$1; CAT=$2; TITLE=$3
  if [ -n "$FILTER" ]; then case ",$FILTER," in *",$ID,"*) ;; *) return ;; esac; fi
  PD=$OUT/probes/$ID; mkdir -p "$PD/log"
  NPD=$PD; command -v cygpath >/dev/null && NPD=$(cygpath -m "$PD")
  export GM110_LOG=$PD/log
  : > "$GM110_LOG/hooks.log"; : > "$GM110_LOG/editor.log"; : > "$GM110_LOG/gpg.log"
  R=$W/r/$ID; mkdir -p "$R"
  ( cd "$R" || exit 1
    FAILS=""; NOTES=""; SETUP_FAIL=""; NA=""; REFUSAL=0; EXIT=-; ACTED=0; DB=-; DA=-
    "$4"
    finish )
}

ver_ge() { # ver_ge 2.45
  local v; v=$(git version | sed 's/^git version \([0-9]*\.[0-9]*\).*/\1/')
  [ "$(printf '%s\n%s\n' "$1" "$v" | sort -t. -k1,1n -k2,2n | head -n 1)" = "$1" ]; }

# ---------- fixtures ----------
A0='l1\nl2\nl3\nl4\nl5\n'; AM='l1\nl2\nmain3b\nl4\nl5\n'; AT='l1\nl2\ntopic3\nl4\nl5\n'; AR='l1\nl2\nresolved3\nl4\nl5\n'
# main:  C0 base -- M1 a3=main3 -- M2 add z -- M3 a3=main3b -- M4 add w
# topic: C0 -- T1 add x -- T2 a3=topic3 -- T3 add y        side: C0 -- S1 add s
fx() {
  q git init -q -b main .
  put a.txt "$A0"; put b.txt 'b1\n'; put .gitignore '*.log\n'
  q git add -A; cm -m base
  q git switch -q -c topic
  put x.txt 'x\n'; q git add x.txt; cm -m "topic: add x"
  put a.txt "$AT"; cm -am "topic: a3"
  put y.txt 'y\n'; q git add y.txt; cm -m "topic: add y"
  q git switch -q -c side main
  put s.txt 's\n'; q git add s.txt; cm -m "side: add s"
  q git switch -q main
  put a.txt 'l1\nl2\nmain3\nl4\nl5\n'; cm -am "main: a3"
  put z.txt 'z\n'; q git add z.txt; cm -m "main: add z"
  put a.txt "$AM"; cm -am "main: a3b"
  put w.txt 'w\n'; q git add w.txt; cm -m "main: add w"
  q git config core.hooksPath "$NW/hooks"   # after the fixture commits: every later Git command runs the logging hooks
  : > "$GM110_LOG/hooks.log"
}
oid() { git rev-parse -q --verify "$1"; }
start_merge() { fx; ORIG=$(oid HEAD); q git merge topic; pre merge; }
start_rebase_m() { fx; q git switch -q topic; ORIG=$(oid HEAD); q git rebase --merge main; pre rebase-m; }
start_rebase_a() { fx; q git switch -q topic; ORIG=$(oid HEAD); q git rebase --apply main; pre rebase-a; }
start_pick() { fx; ORIG=$(oid HEAD); q git cherry-pick topic~1; pre cherry-pick; }
start_pick_seq() { fx; ORIG=$(oid HEAD); q git cherry-pick main..topic; pre cherry-pick; }   # T1 ok, T2 stops, T3 left
start_revert() { fx; ORIG=$(oid HEAD); q git revert --no-edit main~3; pre revert; }
start_revert_seq() { fx; ORIG=$(oid HEAD); q git revert --no-edit main main~3 main~2; pre revert; } # M4 ok, M1 stops
start_edit_stop() { fx; q git switch -q topic; ORIG=$(oid HEAD)   # onto side: the other steps apply cleanly
  q env GIT_SEQUENCE_EDITOR="sed -i -e 1s/^pick/edit/" git rebase -i side; pre rebase-m; }
resolve() { put a.txt "$AR"; [ "$1" = add ] && q git add a.txt; }
sign_ok() { q git config commit.gpgSign true; q git config user.signingKey GM110FAKE; q git config gpg.program "$NW/bin/gpg-ok"; }
sign_fail() { q git config commit.gpgSign true; q git config user.signingKey GM110FAKE; q git config gpg.program "$NW/bin/gpg-fail"; }

# =====================================================================================================================
# GM-110 helpers
# =====================================================================================================================
wait_hook() { local i=0; while [ $i -lt 30 ] && ! grep -q "$1-slept" "$GM110_LOG/hooks.log"; do sleep 1; i=$((i + 1)); done; }
mk() { local m; for m in $MARKERS; do [ -e "$(gp "$m")" ] && printf '%s ' "$m"; done; }
excl() { mkdir -p "$(dirname "$(gp info/exclude)")"; echo "$1" >> "$(gp info/exclude)"; }
lock() { : > "$(gp index.lock)"; }
unlock() { rm -f "$(gp index.lock)"; }
nexec() { wc -l < "$GM110_LOG/exec.log" 2>/dev/null | tr -d ' '; }
todo1() { grep -v '^#' "$(gp rebase-merge)/git-rebase-todo" 2>/dev/null | grep -v '^$' | head -n 1 | cut -c1-40; }
todoexec() { grep -c '^\(exec\|x\) ' "$(gp rebase-merge)/git-rebase-todo" 2>/dev/null; }
# trace2 summary: hook names started, exit codes of children, signing programs started
t2() { local f=$PD/trace2.json; [ -f "$f" ] || { echo "no-trace"; return; }
  echo "hooks=[$(grep -o '"hook_name":"[^"]*"' "$f" | cut -d'"' -f4 | sort -u | tr '\n' ' ')]" \
    "classes=[$(grep -o '"child_class":"[^"]*"' "$f" | cut -d'"' -f4 | sort -u | tr '\n' ' ')]" \
    "exits=[$(grep -o '"event":"child_exit"[^}]*' "$f" | grep -o '"code":-\?[0-9]*' | cut -d: -f2 | tr '\n' ' ')]" \
    "gpg=[$(grep -c 'gpg-fail\|gpg-ok' "$f")]"; }
revn_staged() { fx; put b.txt 'b-pre\n'; q git add b.txt; ORIG=$(oid HEAD); q git revert -n main~3; pre revert; }
o11fx() { fx; q git switch -q -c r main~4; put a.txt 'r1\nl2\nl3\nl4\nl5\n'; cm -am "r: a1"
  q git switch -q -c f main~4; put a.txt 'f1\nl2\nl3\nl4\nl5\n'; cm -am "f: a1"
  q git switch -q r; q git merge --no-ff f; put a.txt 'rf1\nl2\nl3\nl4\nl5\n'; q git add a.txt; cm --no-edit
  ORIG=$(oid HEAD); q git rebase -r main; pre 'rebase-m\+merge'; }
exec_fx() { fx; q git switch -q topic; ORIG=$(oid HEAD); : > "$GM110_LOG/exec.log"
  q git rebase -x 'echo ran >> "$GM110_LOG/exec.log"' main; pre rebase-m; }

# =====================================================================================================================
# B1: single revert and revert -n
# =====================================================================================================================
g01() { start_revert; look; note "markers=$(mk)"; note "MERGE_MSG1=$(head -n 1 "$(gp MERGE_MSG)")"; }
g02() { fx; ORIG=$(oid HEAD); q git revert -n main~3; look; x_detect revert; note "markers=$(mk)"
  note "MERGE_MSG1=$(head -n 1 "$(gp MERGE_MSG)")"; }
g03() { revn_staged; act git revert --abort; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; x_head "$ORIG"
  keep b.txt 'b-pre\n'; keep_staged b.txt; }
g04() { revn_staged; act git revert --skip; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; x_head "$ORIG"
  keep b.txt 'b-pre\n'; keep_staged b.txt; }
g05() { revn_staged; resolve add; act git revert --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"
  [ "$(oid HEAD)" != "$ORIG" ] && note "COMMIT CREATED files=$(git show --name-only --format= HEAD | tr '\n' ' ')"; }
g06() { fx; put b.txt 'b-pre\n'; q git add b.txt; ORIG=$(oid HEAD); act git revert --no-edit main~3
  note "plain revert over a staged change: exit=$EXIT after=$(detect | cut -d' ' -f1)"; x_unchanged_if_failed; }
g07() { fx; put b.txt 'b-pre\n'; ORIG=$(oid HEAD); q git revert -n main~3; pre revert; act git revert --abort
  note "exit=$EXIT"; keep b.txt 'b-pre\n'; }
g08() { fx; ORIG=$(oid HEAD); q git revert -n main~3; pre revert; act git revert --abort; x_exit0; x_detect none; x_head "$ORIG"
  x_file a.txt "$AM"; }
g09() { fx; ORIG=$(oid HEAD); q git revert -n main~3; pre revert; act git revert --skip; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"
  x_head "$ORIG"; }

# =====================================================================================================================
# B2: --no-commit sequences
# =====================================================================================================================
g10() { fx; ORIG=$(oid HEAD); q git cherry-pick -n main..topic; look; note "markers=$(mk) opts=$(tr '\n' ' ' < "$(gp sequencer)/opts" 2>/dev/null)"
  note "detect=$(detect | cut -d' ' -f1,4)"; }
g11() { fx; ORIG=$(oid HEAD); q git cherry-pick -n main..topic; resolve add; act git cherry-pick --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) HEAD-moved=$([ "$(oid HEAD)" != "$ORIG" ] && echo yes || echo no)"; }
g12() { fx; put b.txt 'b-pre\n'; q git add b.txt; ORIG=$(oid HEAD); q git cherry-pick -n main..topic; act git cherry-pick --abort
  note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; keep b.txt 'b-pre\n'; keep_staged b.txt; x_unchanged_if_failed; }
g13() { fx; ORIG=$(oid HEAD); q git revert -n main main~3 main~2; look; note "markers=$(mk) opts=$(tr '\n' ' ' < "$(gp sequencer)/opts" 2>/dev/null)"
  note "detect=$(detect | cut -d' ' -f1,4)"; }

# =====================================================================================================================
# A12: Skip after a manual commit inside a sequence
# =====================================================================================================================
g15() { start_pick_seq; resolve add; q git commit --no-edit; pre cherry-pick-stopped; MAN=$(oid HEAD); act git cherry-pick --skip
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) ORIG..HEAD=$(git rev-list --count "$ORIG..HEAD") HEAD=man?$([ "$(oid HEAD)" = "$MAN" ] && echo yes || echo no)"; }
g16() { start_revert_seq; resolve add; q git commit --no-edit; pre revert-stopped; MAN=$(oid HEAD); act git revert --skip
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) ORIG..HEAD=$(git rev-list --count "$ORIG..HEAD") HEAD=man?$([ "$(oid HEAD)" = "$MAN" ] && echo yes || echo no)"; }

# =====================================================================================================================
# A13: rebase -r stopped on a merge
# =====================================================================================================================
g20() { o11fx; put a.txt 'res1\nl2\nl3\nl4\nmain5\n'; q git add a.txt; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) parents=$(($(git rev-list --parents -n 1 HEAD | wc -w) - 1))"; }
g21() { o11fx; act git rebase --skip; note "exit=$EXIT after=$(detect | cut -d' ' -f1) parents=$(($(git rev-list --parents -n 1 HEAD | wc -w) - 1))"; }
g22() { o11fx; act git rebase --abort; x_exit0; x_detect none; x_head "$ORIG"; x_branch refs/heads/r; }

# =====================================================================================================================
# B4: apply backend
# =====================================================================================================================
g25() { start_rebase_a; resolve add; excl y.txt; put y.txt 'mine-ignored\n'; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; keep y.txt 'mine-ignored\n'; }
g26() { start_rebase_a; put b.txt 'b-stg\n'; q git add b.txt; act git rebase --abort; x_exit0; x_head "$ORIG"; keep b.txt 'b-stg\n'; }
g27() { fx; sign_ok; q git switch -q topic; q git rebase --apply main; pre rebase-a; resolve add; sign_fail; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"; }
g28() { start_rebase_a; resolve add; act HOOK_FAIL=applypatch-msg git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"; }
g29() { fx; q git switch -q topic; put b.txt 'b-pre\n'; q git rebase --apply --autostash main; pre rebase-a; look
  note "markers=$(mk) autostash=$([ -f "$(gp rebase-apply)/autostash" ] && echo yes || echo no)"; }

# =====================================================================================================================
# B3 / A8: edit stop and HEAD moved
# =====================================================================================================================
g30() { start_edit_stop; put x.txt 'x2\n'; q git commit -aq --amend --no-edit; act git rebase --continue; x_exit0; x_detect none
  note "side..topic=$(git rev-list --count side..topic) T1:x=$(git show topic~2:x.txt)"; }
g31() { start_edit_stop; put e.txt 'e\n'; q git add e.txt; cm -m extra; act git rebase --continue; x_exit0; x_detect none
  note "side..topic=$(git rev-list --count side..topic)"; }
g32() { start_edit_stop; put x.txt 'x-staged\n'; q git add x.txt; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) side..topic=$(git rev-list --count side..topic) T1:x=$(git show topic~2:x.txt 2>/dev/null)"; }
g33() { start_edit_stop; put x.txt 'x2\n'; q git commit -aq --amend --no-edit; put b.txt 'b-stg\n'; q git add b.txt
  act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; x_unchanged_if_failed; keep b.txt 'b-stg\n'; }
g34() { start_edit_stop; put x.txt 'x2\n'; q git commit -aq --amend --no-edit; act git rebase --skip
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) side..topic=$(git rev-list --count side..topic) x=$(git show topic:x.txt 2>/dev/null)"; }
g35() { start_edit_stop; put x.txt 'x2\n'; q git commit -aq --amend --no-edit; act git rebase --abort; x_exit0; x_head "$ORIG"
  x_branch refs/heads/topic; }
g36() { start_edit_stop; put b.txt 'b-dur\n'; act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; keep b.txt 'b-dur\n'; }

# =====================================================================================================================
# Commits that become empty
# =====================================================================================================================
g37() { fx; q git cherry-pick topic~2; ORIG=$(oid HEAD); q git cherry-pick topic~1 topic~2; pre cherry-pick; resolve add
  act git cherry-pick --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1-4) ORIG..HEAD=$(git rev-list --count "$ORIG..HEAD")"; }
g38() { fx; q git switch -q -c base2 main; q git cherry-pick topic; q git switch -q topic; ORIG=$(oid HEAD); q git rebase base2
  pre rebase-m; resolve add; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) base2..topic=$(git rev-list --count base2..topic)"; }

# =====================================================================================================================
# B7: exec instructions
# =====================================================================================================================
g40() { exec_fx; local n0; n0=$(nexec); note "todo-exec=$(todoexec) first=$(todo1)"; resolve add; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) exec-before=$n0 exec-after=$(nexec)"; }
g41() { exec_fx; local n0; n0=$(nexec); act git rebase --abort; x_exit0; x_head "$ORIG"; note "exec-before=$n0 exec-after=$(nexec)"
  [ "$(nexec)" = "$n0" ] || fail "exec ran during abort"; }
g42() { exec_fx; local n0; n0=$(nexec); act git rebase --skip; note "exit=$EXIT after=$(detect | cut -d' ' -f1) exec-before=$n0 exec-after=$(nexec)"; }
g43() { fx; q git switch -q topic; ORIG=$(oid HEAD); : > "$GM110_LOG/exec.log"
  q git rebase --reschedule-failed-exec -x 'echo ran >> "$GM110_LOG/exec.log"; false' main; pre rebase-m
  local n0; n0=$(nexec); note "stop: todo-exec=$(todoexec) first=$(todo1) unmerged=$(git ls-files -u | wc -l | tr -d ' ')"
  act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1) exec-before=$n0 exec-after=$(nexec) first=$(todo1)"; }
g44() { fx; q git switch -q topic; ORIG=$(oid HEAD); : > "$GM110_LOG/exec.log"
  q git -c rebase.rescheduleFailedExec=false rebase -x 'echo ran >> "$GM110_LOG/exec.log"; false' main; pre rebase-m
  local n0; n0=$(nexec); note "stop: todo-exec=$(todoexec) first=$(todo1)"
  act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1) exec-before=$n0 exec-after=$(nexec)"; }

# =====================================================================================================================
# A11: collisions with ignored, untracked files and directories
# =====================================================================================================================
g50() { start_pick_seq; resolve add; excl y.txt; put y.txt 'mine-ignored\n'; act git cherry-pick --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; keep y.txt 'mine-ignored\n'; }
g51() { start_rebase_m; excl y.txt; put y.txt 'mine-ignored\n'; act git rebase --skip; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"
  keep y.txt 'mine-ignored\n'; }
g52() { start_rebase_m; resolve add; mkdir y.txt; put y.txt/inner 'u\n'; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"; keep y.txt/inner 'u\n'; }
g53() { start_rebase_m; resolve add; excl 'y.txt/'; mkdir y.txt; put y.txt/inner 'ign\n'; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"; keep y.txt/inner 'ign\n'; }
g54() { fx; q git switch -q topic; mkdir d; put d/f 'f\n'; q git add d/f; cm -m "topic: add d/f"; ORIG=$(oid HEAD); q git rebase main
  pre rebase-m; resolve add; put d 'mine-file\n'; act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"
  keep d 'mine-file\n'; }
g55() { start_rebase_m; put y.txt 'mine\n'; act git rebase --abort; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; keep y.txt 'mine\n'; }
g56() { start_rebase_m; excl y.txt; put y.txt 'mine-ignored\n'; act git rebase --abort; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"
  keep y.txt 'mine-ignored\n'; }
g57() { fx; q git switch -q topic; mkdir d; put d/f 'f\n'; q git add d/f; cm -m "topic: add d/f"; ORIG=$(oid HEAD); q git rebase main
  pre rebase-m; excl 'd'; put d 'mine-ignored\n'; act git rebase --skip; note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"
  keep d 'mine-ignored\n'; }

# =====================================================================================================================
# Staged and unstaged changes made during the stop
# =====================================================================================================================
g60() { start_rebase_m; resolve add; put b.txt 'b-dur\n'; act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"
  keep b.txt 'b-dur\n'; note "committed b=$(git show topic:b.txt 2>/dev/null)"; }
g61() { start_rebase_m; resolve add; put b.txt 'b-stg\n'; q git add b.txt; act git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; keep b.txt 'b-stg\n'; note "T2 files=$(git show --name-only --format= topic~1 | tr '\n' ' ')"; }
g62() { start_pick_seq; resolve add; put b.txt 'b-dur\n'; act git cherry-pick --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"
  keep b.txt 'b-dur\n'; }
g63() { start_merge; resolve add; put b.txt 'b-dur\n'; act git merge --continue; x_exit0; keep b.txt 'b-dur\n'
  note "committed b=$(git show HEAD:b.txt)"; }

# =====================================================================================================================
# A14: autostash that cannot be restored
# =====================================================================================================================
g65() { fx; q git switch -q topic; ORIG=$(oid HEAD); put n.txt 'n-stashed\n'; q git add n.txt; q git rebase --autostash main
  pre rebase-m; put n.txt 'n-other\n'; act git rebase --abort
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) stash=$(git stash list | wc -l | tr -d ' ')"; x_head "$ORIG"; keep n.txt 'n-other\n'; }
g66() { fx; ORIG=$(oid HEAD); put n.txt 'n-stashed\n'; q git add n.txt; q git merge --autostash topic; pre merge
  put n.txt 'n-other\n'; act git merge --abort
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) stash=$(git stash list | wc -l | tr -d ' ')"; keep n.txt 'n-other\n'; }

# =====================================================================================================================
# index.lock
# =====================================================================================================================
g70() { start_pick; resolve add; lock; act git cherry-pick --continue; x_exitnz; x_same; unlock; }
g71() { start_revert; lock; act git revert --skip; x_exitnz; x_same; unlock; }
g72() { start_rebase_m; resolve add; lock; act git rebase --continue; x_exitnz; x_same; unlock; }

# =====================================================================================================================
# Hooks, signing, and their structured trace (GIT_TRACE2_EVENT)
# =====================================================================================================================
g73() { start_rebase_m; resolve add; act HOOK_FAIL=prepare-commit-msg git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"; }
g74() { start_rebase_m; resolve add; act HOOK_FAIL=post-rewrite git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; }
g75() { start_revert; resolve add; act HOOK_FAIL=commit-msg git revert --continue; x_exitnz; x_detect revert; x_head "$ORIG"; }
g76() { start_merge; resolve add; act HOOK_FAIL=pre-commit GIT_TRACE2_EVENT="$NPD/trace2.json" git merge --continue; x_exitnz
  note "$(t2)"; }
g77() { start_pick; resolve add; sign_fail; act GIT_TRACE2_EVENT="$NPD/trace2.json" git cherry-pick --continue; x_exitnz; note "$(t2)"; }
g78() { fx; sign_ok; q git switch -q topic; q git rebase main; pre rebase-m; resolve add; sign_fail
  act GIT_TRACE2_EVENT="$NPD/trace2.json" git rebase --continue; x_exitnz; note "$(t2)"; }
g79() { start_rebase_m; resolve add; act HOOK_FAIL=prepare-commit-msg GIT_TRACE2_EVENT="$NPD/trace2.json" git rebase --continue
  note "exit=$EXIT $(t2)"; }
g80() { start_pick; resolve add; act GIT_TRACE2_EVENT="$NPD/trace2.json" git cherry-pick --continue; x_exit0; note "$(t2)"; }

# =====================================================================================================================
# Interruptions before and after a partial mutation (SIGKILL, as kill_process_tree)
# =====================================================================================================================
g85() { start_rebase_m; resolve add; TMO=3 KSIG=KILL act HOOK_SLEEP=prepare-commit-msg git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1-3) lock=$([ -e "$(gp index.lock)" ] && echo yes || echo no) HEAD-moved=$([ "$(oid HEAD)" != "$(cat "$(gp rebase-merge)/onto" 2>/dev/null)" ] && echo yes || echo no)"; wait_hook prepare-commit-msg; unlock; }
g86() { start_pick_seq; resolve add; TMO=5 KSIG=KILL act HOOK_SLEEP2=prepare-commit-msg git cherry-pick --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1-4) ORIG..HEAD=$(git rev-list --count "$ORIG..HEAD") lock=$([ -e "$(gp index.lock)" ] && echo yes || echo no)"; wait_hook prepare-commit-msg; unlock; }
g87() { start_rebase_m; resolve add; TMO=3 KSIG=KILL act HOOK_SLEEP=post-rewrite git rebase --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) main..topic=$(git rev-list --count main..topic) branch=$(git symbolic-ref -q HEAD)"; wait_hook post-rewrite; }
g88() { start_merge; resolve add; TMO=3 KSIG=KILL act HOOK_SLEEP=post-commit git merge --continue
  note "exit=$EXIT after=$(detect | cut -d' ' -f1) parents=$(($(git rev-list --parents -n 1 HEAD | wc -w) - 1))"; wait_hook post-commit; }

# =====================================================================================================================
# Run
# =====================================================================================================================
printf 'id\tcategory\tverdict\texit\tdetect_before\tdetect_after\tchanged\teditor_calls\thooks\tgpg_calls\ttitle\tfailures\tnotes\n' > "$OUT/results.tsv"
P() { probe "$@"; }
P g01 b1 "single revert in conflict: markers" g01
P g02 b1 "single revert -n in conflict: markers" g02
P g03 b1 "revert -n over a staged change, abort" g03
P g04 b1 "revert -n over a staged change, skip" g04
P g05 b1 "revert -n over a staged change, continue" g05
P g06 b1 "plain revert over a staged change" g06
P g07 b1 "revert -n over an unstaged change, abort" g07
P g08 b1 "revert -n, clean index, abort" g08
P g09 b1 "revert -n, clean index, skip" g09
P g10 b2 "cherry-pick -n over a range: markers" g10
P g11 b2 "cherry-pick -n over a range, continue" g11
P g12 b2 "cherry-pick -n over a range, staged change, abort" g12
P g13 b2 "revert -n over several commits: markers" g13
P g15 a12 "cherry-pick sequence, manual commit, skip" g15
P g16 a12 "revert sequence, manual commit, skip" g16
P g20 a13 "rebase -r merge stop, continue" g20
P g21 a13 "rebase -r merge stop, skip" g21
P g22 a13 "rebase -r merge stop, abort" g22
P g25 b4 "apply continue, ignored file collides" g25
P g26 b4 "apply abort, staged change" g26
P g27 b4 "apply continue, signing fails" g27
P g28 b4 "apply continue, applypatch-msg fails" g28
P g29 b4 "apply --autostash: markers" g29
P g30 b3 "edit stop, amended, continue" g30
P g31 b3 "edit stop, extra commit, continue" g31
P g32 b3 "edit stop, staged change, continue" g32
P g33 b3 "edit stop, amended plus staged change, continue" g33
P g34 b3 "edit stop, amended, skip" g34
P g35 b3 "edit stop, amended, abort" g35
P g36 b3 "edit stop, unstaged change, continue" g36
P g37 empty "sequence continue, next pick becomes empty" g37
P g38 empty "rebase continue, next step becomes empty" g38
P g40 b7 "exec remaining, continue" g40
P g41 b7 "exec remaining, abort" g41
P g42 b7 "exec remaining, skip" g42
P g43 b7 "failed exec rescheduled, continue" g43
P g44 b7 "failed exec not rescheduled, continue" g44
P g50 a11 "sequence continue, ignored file collides" g50
P g51 a11 "rebase skip, ignored file collides" g51
P g52 a11 "rebase continue, untracked directory where a file comes" g52
P g53 a11 "rebase continue, ignored directory where a file comes" g53
P g54 a11 "rebase continue, untracked file where a directory comes" g54
P g55 a11 "rebase abort, untracked file at a path of orig-head" g55
P g56 a11 "rebase abort, ignored file at a path of orig-head" g56
P g57 a11 "rebase skip, ignored file where a directory comes" g57
P g60 changes "rebase continue, unstaged change" g60
P g61 changes "rebase continue, staged change" g61
P g62 changes "sequence continue, unstaged change" g62
P g63 changes "merge continue, unstaged change" g63
P g65 a14 "rebase autostash, abort cannot restore" g65
P g66 a14 "merge autostash, abort cannot restore" g66
P g70 lock "cherry-pick continue with index.lock" g70
P g71 lock "revert skip with index.lock" g71
P g72 lock "rebase continue with index.lock" g72
P g73 hooks "rebase continue, prepare-commit-msg fails" g73
P g74 hooks "rebase continue, post-rewrite fails" g74
P g75 hooks "revert continue, commit-msg fails" g75
P g76 trace "merge continue, pre-commit fails, trace2" g76
P g77 trace "cherry-pick continue, signing fails, trace2" g77
P g78 trace "rebase continue, signing fails, trace2" g78
P g79 trace "rebase continue, prepare-commit-msg fails, trace2" g79
P g80 trace "cherry-pick continue succeeds, trace2" g80
P g85 interrupt "rebase continue killed in prepare-commit-msg" g85
P g86 interrupt "sequence continue killed in the second prepare-commit-msg" g86
P g87 interrupt "rebase continue killed in post-rewrite" g87
P g88 interrupt "merge continue killed in post-commit" g88

# ---------- anonymize and summarize ----------
WM=$W; command -v cygpath >/dev/null && WM=$(cygpath -m "$W")
WW=$W; command -v cygpath >/dev/null && WW=$(cygpath -w "$W")
find "$OUT" -type f | while read -r f; do
  sed -i -e "s#$WM#<W>#g" -e "s#$W#<W>#g" -e "s#$(printf '%s' "$WW" | sed 's/\\/\\\\/g')#<W>#g" "$f"
  u=$(id -un 2>/dev/null); [ ${#u} -ge 4 ] && sed -i "s#$u#<user>#g" "$f"
done
echo "# totals"
cut -f3 "$OUT/results.tsv" | tail -n +2 | sort | uniq -c
