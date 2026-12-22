#!/usr/bin/env bash
# GM-108 (T5.2.1): probes for Git operations in progress (merge, rebase, cherry-pick, revert, am, bisect) and their
# Continue / Skip / Abort commands. Read-only towards everything outside <work-dir>: every repository is created there,
# HOME, XDG_CONFIG_HOME and the global config point there, the system config is ignored, inherited GIT_* variables are
# removed, the identity is fictitious, hooks, editors and the GPG program are test scripts, and there is no remote.
#
# Usage: bash probe-ops.sh <new-or-empty-work-dir> [comma-separated probe ids]
# Output: <work-dir>/out/results.tsv (one row per probe) and <work-dir>/out/probes/<id>/ (snapshots before/after,
# command, stdout, stderr, logs). The work directory paths are replaced by <W> in the outputs.
#
# Verdicts: PASS (invariants hold), EXPECTED_REFUSAL (Git refused as expected and the invariants hold),
# UNEXPECTED (an invariant failed, or the fixture did not reach its precondition), NA (not applicable to this Git).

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
export GIT_AUTHOR_NAME="GM108 Probe" GIT_AUTHOR_EMAIL="probe@example.invalid"
export GIT_COMMITTER_NAME="GM108 Probe" GIT_COMMITTER_EMAIL="probe@example.invalid"
export GIT_AUTHOR_DATE="2026-01-02T00:00:00Z" GIT_COMMITTER_DATE="2026-01-02T00:00:00Z"
: > "$GIT_CONFIG_GLOBAL"
git config --global init.defaultBranch main
git config --global core.autocrlf false
git config --global advice.detachedHead false

# ---------- test programs ----------
cat > "$W/bin/editor-ok" <<'EOF'
#!/bin/sh
echo "editor-ok $(basename "$1")" >> "$GM108_LOG/editor.log"
exit 0
EOF
cat > "$W/bin/editor-fail" <<'EOF'
#!/bin/sh
echo "editor-fail $(basename "$1")" >> "$GM108_LOG/editor.log"
exit 1
EOF
cat > "$W/bin/gpg-ok" <<'EOF'
#!/bin/sh
echo "gpg-ok $*" >> "$GM108_LOG/gpg.log"
cat > /dev/null
echo "[GNUPG:] BEGIN_SIGNING" >&2
echo "[GNUPG:] SIG_CREATED D 1 8 00 0 GM108FAKE" >&2
printf -- '-----BEGIN PGP SIGNATURE-----\n\nR00xMDggZmFrZQ==\n-----END PGP SIGNATURE-----\n'
EOF
cat > "$W/bin/gpg-fail" <<'EOF'
#!/bin/sh
echo "gpg-fail $*" >> "$GM108_LOG/gpg.log"
cat > /dev/null
echo "gpg: signing failed: No secret key (GM-108 fake)" >&2
exit 2
EOF
cat > "$W/hooks/_hook" <<'EOF'
#!/bin/sh
n=$(basename "$0")
echo "$n" >> "$GM108_LOG/hooks.log"
case " $HOOK_SLEEP " in *" $n "*) sleep 20; echo "$n-slept" >> "$GM108_LOG/hooks.log";; esac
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

# Proposed detection rule (section 5 of docs/gm108-operation-audit.md). Prints:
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
  : > "$GM108_LOG/hooks.log"; : > "$GM108_LOG/editor.log"; : > "$GM108_LOG/gpg.log"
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
  ed=$(wc -l < "$GM108_LOG/editor.log" 2>/dev/null | tr -d ' ')
  hk=$(sort -u "$GM108_LOG/hooks.log" 2>/dev/null | tr '\n' ',' | sed 's/,$//')
  gpg=$(wc -l < "$GM108_LOG/gpg.log" 2>/dev/null | tr -d ' ')
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$ID" "$CAT" "$v" "${EXIT}" "$DB" "$DA" "$changed" \
    "${ed:-0}" "${hk:--}" "${gpg:-0}" "$TITLE" "${FAILS#; }" "${NOTES#; }" >> "$OUT/results.tsv"
  printf '%-6s %-17s %s\n' "$ID" "$v" "$TITLE"
}

probe() { # probe <id> <category> <title> <function>
  ID=$1; CAT=$2; TITLE=$3
  if [ -n "$FILTER" ]; then case ",$FILTER," in *",$ID,"*) ;; *) return ;; esac; fi
  PD=$OUT/probes/$ID; mkdir -p "$PD/log"
  export GM108_LOG=$PD/log
  : > "$GM108_LOG/hooks.log"; : > "$GM108_LOG/editor.log"; : > "$GM108_LOG/gpg.log"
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
  : > "$GM108_LOG/hooks.log"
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
sign_ok() { q git config commit.gpgSign true; q git config user.signingKey GM108FAKE; q git config gpg.program "$NW/bin/gpg-ok"; }
sign_fail() { q git config commit.gpgSign true; q git config user.signingKey GM108FAKE; q git config gpg.program "$NW/bin/gpg-fail"; }

# =====================================================================================================================
# 1. Detection matrix
# =====================================================================================================================
d01() { fx; look; x_detect none; }
d02() { fx; put b.txt 'b2\n'; q git add b.txt; look; x_detect none; }
d03() { fx; put b.txt 'b2\n'; look; x_detect none; }
d04() { fx; put n.txt 'n\n'; look; x_detect none; }
d05() { fx; put debug.log 'ignored\n'; look; x_detect none
  git status --porcelain=v2 --ignored | grep -q '^! debug.log' || fail "ignored file not reported"; }
d06() { fx; q git switch -q --detach main~1; look; x_detect none; [ -z "$(git symbolic-ref -q HEAD)" ] || fail "HEAD attached"; }
d07() { q git init -q -b main .; put a.txt 'a\n'; q git add a.txt; look; x_detect none
  git rev-parse -q --verify HEAD >/dev/null && fail "HEAD born"; }
d08() { fx; put a.txt 'l1\nl2\nstash3\nl4\nl5\n'; q git stash; put a.txt 'l1\nl2\nother3\nl4\nl5\n'; cm -am other
  q git stash pop; look; x_detect conflicts-only; x_unmerged 1; x_stash 1; }
d09() { fx; q git merge --squash topic; look; x_detect conflicts-only; x_marker absent MERGE_HEAD; x_marker present SQUASH_MSG; }
m01() { start_merge; look; x_detect merge; x_unmerged 1; }
m02() { fx; q git merge --no-commit --no-ff side; pre merge; look; x_detect merge; x_unmerged 0; x_marker present MERGE_MODE; }
m03() { start_merge; resolve; look; x_detect merge; x_unmerged 1; }
m04() { start_merge; resolve add; look; x_detect merge; x_unmerged 0; }
m05() { start_merge; look; head -n 1 "$(gp MERGE_MSG)" | grep -q "^Merge branch 'topic'" || fail "MERGE_MSG first line"
  grep -q 'Conflicts:' "$(gp MERGE_MSG)" || fail "no Conflicts section in MERGE_MSG"; }
m06() { fx; put b.txt 'b-pre\n'; q git merge --autostash topic; pre merge; look; x_detect merge
  x_marker present MERGE_AUTOSTASH; x_file b.txt 'b1\n'; }
r01() { start_rebase_m; look; x_detect rebase-m; x_unmerged 1; detect | grep -q 'prog=2/3' || fail "progress not 2/3"; }
r02() { start_rebase_a; look; x_detect rebase-a; x_unmerged 1; detect | grep -q 'prog=2/3' || fail "progress not 2/3"; }
r03() { start_edit_stop; look; x_detect rebase-m; x_unmerged 0; x_marker present REBASE_HEAD; detect | grep -q stop=edit || fail "not stop=edit"; }
r04() { fx; q git switch -q topic
  q env GIT_SEQUENCE_EDITOR="sed -i -e 1s/^pick/reword/" GIT_EDITOR="$ED_FAIL" git rebase -i side
  pre 'rebase-m|none'; look; x_detect rebase-m; }
# side gets x.txt plus v.txt in one commit: T1 (add x) becomes empty on side without being a clean cherry-pick.
empty_fx() { fx; q git switch -q side; put x.txt 'x\n'; put v.txt 'v\n'; q git add x.txt v.txt; cm -m "side: add x and v"
  q git switch -q topic; ORIG=$(oid HEAD); }
r05() { empty_fx; act git rebase side; x_exit0; x_detect none; note "commits kept side..topic=$(git rev-list --count side..topic)"; }
r06() { empty_fx; q git rebase --empty=ask side; pre rebase-m; look; x_unmerged 0; x_marker present CHERRY_PICK_HEAD
  detect | grep -q stop=uncommitted || fail "not stop=uncommitted"; }
r07() { fx; q git switch -q topic; q env GIT_SEQUENCE_EDITOR=: git rebase -i main; pre rebase-m; look; x_unmerged 1
  detect | grep -q 'prog=2/3' || fail "progress not 2/3"; }
r08() { fx; q git switch -q topic; put b.txt 'b-pre\n'; q git rebase --autostash main; pre rebase-m; look
  x_marker present rebase-merge/autostash; x_file b.txt 'b1\n'; }
r09() { fx; q git branch part1 topic~2; q git switch -q topic; q git rebase --update-refs main; pre rebase-m; look
  x_marker present rebase-merge/update-refs; note "label=$(detect | cut -d' ' -f1)"; }
c01() { start_pick; look; x_detect cherry-pick; x_unmerged 1; note "$(detect | cut -d' ' -f4)"; }
c02() { fx; q git cherry-pick topic~2..topic; pre cherry-pick; look; x_unmerged 1; note "$(detect | cut -d' ' -f4)"; }
c03() { start_pick_seq; look; x_unmerged 1; x_count "$ORIG..HEAD" 1; note "$(detect | cut -d' ' -f4)"; }
c04() { fx; q git cherry-pick main~2; look; x_detect 'cherry-pick|none'; x_unmerged 0; note "empty pick: $(detect | cut -d' ' -f1)"; }
c05() { start_pick_seq; resolve add; q git commit --no-edit; pre cherry-pick-stopped; look; x_detect cherry-pick-stopped
  x_marker absent CHERRY_PICK_HEAD; }
c06() { fx; q git cherry-pick -n topic~1; look; x_unmerged 1; note "pick -n: $(detect | cut -d' ' -f1)"; }
v01() { start_revert; look; x_detect revert; x_unmerged 1; note "$(detect | cut -d' ' -f4)"; }
v02() { fx; q git revert --no-edit main~3 main~2; pre revert; look; x_unmerged 1; note "$(detect | cut -d' ' -f4)"; }
v03() { start_revert_seq; look; x_unmerged 1; x_count "$ORIG..HEAD" 1; note "$(detect | cut -d' ' -f4)"; }
v04() { fx; q git revert --no-edit main; q git revert --no-edit main~1; look; x_detect none; x_unmerged 0; }
v05() { start_revert_seq; resolve add; q git commit --no-edit; pre revert-stopped; look; x_detect revert-stopped; }
v06() { fx; q git revert -n main~3; look; x_unmerged 1; note "revert -n: $(detect | cut -d' ' -f1)"; }
o01() { fx; git format-patch -1 topic~1 --stdout > ../o01.mbox 2>> "$PD/setup.log"; q git am -3 ../o01.mbox; look; x_detect am; x_unmerged 1; }
o02() { fx; q git bisect start main main~4; look; x_detect bisect; }
o03() { start_merge; q git worktree add -q "$W/r/o03-wt" topic; look; x_detect merge
  (cd "$W/r/o03-wt" && [ "$(detect | cut -d' ' -f1)" = none ]) || fail "linked worktree not none"
  snap linked "$W/r/o03-wt"; [ -f "$W/r/o03-wt/.git" ] || fail "linked .git is not a file"; }
o04() { start_merge; q git worktree add -q "$W/r/o04-wt1" topic; q git worktree add -q --detach "$W/r/o04-wt2" main~1
  (cd "$W/r/o04-wt1" && q git rebase main); look; x_detect merge
  (cd "$W/r/o04-wt1" && [ "$(detect | cut -d' ' -f1)" = rebase-m ]) || fail "wt1 not rebase-m"
  (cd "$W/r/o04-wt2" && [ "$(detect | cut -d' ' -f1)" = none ]) || fail "wt2 not none"
  snap wt1 "$W/r/o04-wt1"; snap wt2 "$W/r/o04-wt2"
  (cd "$W/r/o04-wt1" && gp rebase-merge) | grep -q 'worktrees/o04-wt1/rebase-merge$' || fail "wt1 git-path not per-worktree"; }
o05() { start_merge; : > "$(gp index.lock)"; look; x_detect merge; x_marker present index.lock; rm -f "$(gp index.lock)"; }
o06() { start_merge; git rev-parse topic~1 > "$(gp CHERRY_PICK_HEAD)"; look; x_detect ambiguous; }
o07() { fx; git rev-parse main > "$(gp REBASE_HEAD)"; look; x_detect none; }
o08() { start_rebase_m; rm "$(gp rebase-merge)/head-name"; look; x_detect unknown; }
o09() { start_merge; echo "not-an-oid" > "$(gp MERGE_HEAD)"; look; x_detect unknown; }
o10() { start_pick_seq; resolve add; q git commit --no-edit; put "$(gp sequencer)/todo" 'garbage\n'; look; x_detect unknown; }
o11() { fx; q git switch -q -c r main~4; put a.txt 'r1\nl2\nl3\nl4\nl5\n'; cm -am "r: a1"
  q git switch -q -c f main~4; put a.txt 'f1\nl2\nl3\nl4\nl5\n'; cm -am "f: a1"
  q git switch -q r; q git merge --no-ff f; put a.txt 'rf1\nl2\nl3\nl4\nl5\n'; q git add a.txt; cm --no-edit
  q git rebase -r main; look; note "rebase -r merge conflict: $(detect)"; x_detect 'rebase-m\+merge'; }
o12() { start_edit_stop; q git cherry-pick main~1; look; x_detect ambiguous; note "$(detect)"; }
o13() { start_edit_stop; put a.txt 'l1\nl2\nedit3\nl4\nl5\n'; cm -am "edit stop: a3"; q git merge main; look; x_detect ambiguous; x_unmerged 1; }
o14() { start_merge  # an observation token must cover the content of conflicted files: status alone does not change
  local s1 s2 h1 h2; s1=$(git status --porcelain=v2); h1=$(git hash-object a.txt)
  put a.txt 'edited while conflicted\n'; s2=$(git status --porcelain=v2); h2=$(git hash-object a.txt); look
  [ "$s1" = "$s2" ] || fail "status changed"; [ "$h1" != "$h2" ] || fail "content hash unchanged"
  note "status identical, worktree content changed"; }
o15() { start_rebase_m; local t1 t2; t1=$(detect)$(cat "$(gp REBASE_HEAD)"); q git rebase --skip
  t2=$(detect)$(cat "$(gp REBASE_HEAD)" 2>/dev/null); look; [ "$t1" != "$t2" ] || fail "external skip not visible"
  note "before: ${t1%%markers*} after: ${t2%%markers*}"; }

# =====================================================================================================================
# 2. Merge actions (Continue / Abort; no Skip)
# =====================================================================================================================
am01() { start_merge; resolve add; act git merge --continue; x_exit0; x_detect none; x_parents 2; x_marker absent MERGE_MSG; }
am02() { start_merge; act git merge --continue; x_exitnz; x_same; }
am03() { start_merge; resolve add; act GIT_EDITOR="$ED_FAIL" git merge --continue; x_exitnz; x_detect merge; x_head "$ORIG"; x_unmerged 0; }
am04() { start_merge; resolve add; act HOOK_FAIL=pre-commit git merge --continue; x_exitnz; x_detect merge; x_head "$ORIG"; x_unmerged 0; }
am05() { start_merge; resolve add; act HOOK_FAIL=commit-msg git merge --continue; x_exitnz; x_detect merge; x_head "$ORIG"; }
am06() { start_merge; resolve add; sign_fail; act git merge --continue; x_exitnz; x_detect merge; x_head "$ORIG"; x_unmerged 0; }
am07() { start_merge; resolve add; sign_ok; act git merge --continue; x_exit0; x_detect none; x_signed; }
am08() { fx; q git merge --no-commit --no-ff side; pre merge; act git merge --continue; x_exit0; x_detect none; x_parents 2; }
am09() { start_merge; resolve add; act git merge --continue --no-edit; x_unchanged_if_failed; note "merge --continue --no-edit exit=$EXIT"; }
am10() { start_merge; resolve add; local m; m=$(head -n 1 "$(gp MERGE_MSG)"); act git commit --no-edit; x_exit0; x_detect none
  [ "$(git log -1 --format=%s)" = "$m" ] || fail "message differs from MERGE_MSG"; x_parents 2; }
am11() { start_merge; act git merge --skip; x_exitnz; x_same; }
am20() { start_merge; act git merge --abort; x_exit0; x_detect none; x_head "$ORIG"; x_file a.txt "$AM"; }
am21() { fx; put b.txt 'b-pre\n'; ORIG=$(oid HEAD); q git merge topic; pre merge; act git merge --abort; x_exit0; x_detect none
  keep b.txt 'b-pre\n'; x_file b.txt 'b-pre\n'; }
am22() { start_merge; put b.txt 'b-dur\n'; act git merge --abort; x_exit0; x_detect none; keep b.txt 'b-dur\n'; x_file b.txt 'b-dur\n'; }
am23() { start_merge; put b.txt 'b-stg\n'; q git add b.txt; act git merge --abort; x_exit0; x_detect none; keep b.txt 'b-stg\n'
  x_file b.txt 'b1\n'; }
am24() { start_merge; put b.txt 'b-stg\n'; q git add b.txt; put b.txt 'b-wt\n'; act git merge --abort; x_exitnz; x_same; }
am25() { start_merge; put n.txt 'n\n'; act git merge --abort; x_exit0; keep n.txt 'n\n'; x_file n.txt 'n\n'; }
am26() { start_merge; resolve; act git merge --abort; x_exit0; keep a.txt "$AR"; x_file a.txt "$AM"; }
am27() { start_merge; resolve add; act git merge --abort; x_exit0; x_detect none; x_head "$ORIG"; x_file a.txt "$AM"; }
am28() { fx; put b.txt 'b-pre\n'; ORIG=$(oid HEAD); q git merge --autostash topic; pre merge; act git merge --abort; x_exit0
  x_detect none; keep b.txt 'b-pre\n'; x_file b.txt 'b-pre\n'; x_stash 0; }
am29() { fx; put a.txt 'l1\nl2\ndirty3\nl4\nl5\n'; q git merge --autostash topic; pre merge; resolve add
  act git merge --continue; x_parents 2; x_stash 1; git stash show -p stash@{0} | grep -q '^+dirty3' || fail "autostash lost"
  note "exit=$EXIT after=$(detect | cut -d' ' -f1-2)"; }
am30() { start_merge; : > "$(gp index.lock)"; act git merge --abort; x_exitnz; x_same; rm -f "$(gp index.lock)"; }
am31() { start_merge; : > "$(gp index.lock)"; resolve; act git merge --continue; x_exitnz; x_same; rm -f "$(gp index.lock)"; }
am32() { start_merge; q git worktree add -q "$W/r/am32-wt" topic; (cd "$W/r/am32-wt" && q git rebase main)
  act git merge --abort; x_exit0; x_detect none
  (cd "$W/r/am32-wt" && [ "$(detect | cut -d' ' -f1)" = rebase-m ]) || fail "linked worktree operation changed"; }
am33() { start_merge; put n.txt 'n\n'; act git -c submodule.recurse=false merge --abort; x_exit0; x_detect none; }
am34() { start_merge; act git merge --abort --no-overwrite-ignore; x_unchanged_if_failed; note "exit=$EXIT"; }

# =====================================================================================================================
# 3. Rebase actions (merge backend, apply backend, interactive stops)
# =====================================================================================================================
ar01() { start_rebase_m; resolve add; act git rebase --continue; x_exit0; x_detect none; x_branch refs/heads/topic; x_count main..topic 3; }
ar02() { start_rebase_m; act git rebase --continue; x_exitnz; x_same; }
ar03() { start_rebase_m; put a.txt "$AM"; q git add a.txt; act git rebase --continue; x_unchanged_if_failed
  note "resolution=HEAD exit=$EXIT after=$(detect | cut -d' ' -f1) main..topic=$(git rev-list --count main..topic)"; }
ar04() { start_rebase_m; resolve add; act GIT_EDITOR="$ED_FAIL" git rebase --continue
  [ "$EXIT" != 0 ] && { x_detect rebase-m; note "editor failure stops the rebase"; }; note "exit=$EXIT"; }
ar05() { start_rebase_m; resolve add; act HOOK_FAIL=pre-commit git rebase --continue
  [ "$EXIT" != 0 ] && x_detect 'rebase-m'; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; }
ar06() { start_rebase_m; resolve add; sign_fail; act git rebase --continue; x_exit0; x_detect none
  git cat-file commit HEAD | grep -q '^gpgsig' && fail "signed"; note "signing configured after launch: not applied"; }
ar07() { fx; sign_ok; q git switch -q topic; q git rebase main; pre rebase-m; resolve add; act git rebase --continue; x_exit0
  x_detect none; x_signed; }
ar08() { fx; sign_ok; q git switch -q topic; q git rebase main; pre rebase-m; resolve add; sign_fail; act git rebase --continue
  x_exitnz; x_detect rebase-m; note "signing at launch, failing program at continue: after=$(detect | cut -d' ' -f1-5)"; }
ar09() { fx; sign_fail; q git switch -q topic; ORIG=$(oid HEAD); act git rebase main; x_exitnz
  note "signing fails from the first pick: exit=$EXIT after=$(detect | cut -d' ' -f1-5) HEAD=$(git rev-parse --short HEAD)"; }
ar10() { start_rebase_m; act git rebase --skip; x_exit0; x_detect none; x_count main..topic 2; }
ar11() { start_rebase_m; put b.txt 'b-dur\n'; act git rebase --skip; note "exit=$EXIT"; keep b.txt 'b-dur\n'; }
ar12() { start_rebase_m; put b.txt 'b-stg\n'; q git add b.txt; act git rebase --skip; note "exit=$EXIT"; keep b.txt 'b-stg\n'; }
ar13() { start_rebase_m; put n.txt 'n\n'; act git rebase --skip; x_exit0; keep n.txt 'n\n'; x_file n.txt 'n\n'; }
ar20() { start_rebase_m; act git rebase --abort; x_exit0; x_detect none; x_branch refs/heads/topic; x_head "$ORIG"; }
ar21() { start_rebase_m; put b.txt 'b-dur\n'; act git rebase --abort; x_exit0; x_head "$ORIG"; keep b.txt 'b-dur\n'; }
ar22() { start_rebase_m; put b.txt 'b-stg\n'; q git add b.txt; act git rebase --abort; x_exit0; x_head "$ORIG"; keep b.txt 'b-stg\n'; }
ar23() { start_rebase_m; put n.txt 'n\n'; act git rebase --abort; x_exit0; keep n.txt 'n\n'; x_file n.txt 'n\n'; }
ar24() { start_rebase_m; resolve; act git rebase --abort; x_exit0; x_head "$ORIG"; keep a.txt "$AR"; x_file a.txt "$AT"; }
ar25() { fx; q git switch -q topic; ORIG=$(oid HEAD); put b.txt 'b-pre\n'; q git rebase --autostash main; pre rebase-m
  act git rebase --abort; x_exit0; x_detect none; x_head "$ORIG"; keep b.txt 'b-pre\n'; x_file b.txt 'b-pre\n'; x_stash 0; }
ar26() { fx; q git switch -q topic; put a.txt 'l1\nl2\ndirty3\nl4\nl5\n'; q git rebase --autostash main; pre rebase-m
  resolve add; act git rebase --continue; x_stash 1; git stash show -p stash@{0} | grep -q '^+dirty3' || fail "autostash lost"
  note "exit=$EXIT after=$(detect | cut -d' ' -f1-2)"; }
ar27() { fx; q git branch part1 topic~2; P1=$(oid part1); q git switch -q topic; ORIG=$(oid HEAD); q git rebase --update-refs main
  pre rebase-m; act git rebase --abort; x_exit0; x_head "$ORIG"; x_ref part1 "$P1"; }
ar28() { fx; q git branch part1 topic~2; P1=$(oid part1); q git switch -q topic; q git rebase --update-refs main
  pre rebase-m; resolve add; act git rebase --continue; x_exit0; x_detect none
  [ "$(oid part1)" != "$P1" ] || fail "part1 not moved"; [ "$(oid part1)" = "$(oid topic~2)" ] || fail "part1 not on rewritten T1"; }
ar29() { start_edit_stop; act git rebase --continue; x_exit0; x_detect none; x_count side..topic 3; }
ar30() { start_edit_stop; act git rebase --skip; x_exit0; x_detect none; note "edit stop skipped: side..topic=$(git rev-list --count side..topic)"; }
ar31() { fx; q git switch -q topic; q env GIT_SEQUENCE_EDITOR="sed -i -e 1s/^pick/reword/" GIT_EDITOR="$ED_FAIL" git rebase -i side
  pre rebase-m; act git rebase --continue; x_exit0; x_detect none; x_count side..topic 3; }
ar32() { start_rebase_m; resolve add; put y.txt 'mine\n'; act git rebase --continue; x_exitnz; x_detect rebase-m
  keep y.txt 'mine\n'; x_file y.txt 'mine\n'; note "after=$(detect | cut -d' ' -f1-3)"; }
ar33() { start_rebase_m; resolve add; mkdir -p "$(dirname "$(gp info/exclude)")"; echo y.txt >> "$(gp info/exclude)"; put y.txt 'mine-ignored\n'
  act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; keep y.txt 'mine-ignored\n'; }
ar34() { start_rebase_m; resolve add; act git rebase --continue --no-autostash; x_unchanged_if_failed; note "exit=$EXIT"; }
ar35() { start_rebase_m; resolve add; act git rebase --continue --no-update-refs; x_unchanged_if_failed; note "exit=$EXIT"; }
ar36() { start_rebase_m; resolve add; act git rebase --continue --no-autosquash; x_unchanged_if_failed; note "exit=$EXIT"; }
ar37() { start_rebase_m; : > "$(gp index.lock)"; act git rebase --abort; note "exit=$EXIT changed=$(cmp -s "$PD/before.txt" "$PD/after.txt" && echo no || echo yes) HEAD=$(git rev-parse --short HEAD) after=$(detect | cut -d' ' -f1)"
  x_unchanged_if_failed; rm -f "$(gp index.lock)"; }
ar38() { start_rebase_m; : > "$(gp index.lock)"; act git rebase --skip; x_unchanged_if_failed; note "exit=$EXIT"; rm -f "$(gp index.lock)"; }
ar39() { empty_fx; q git rebase --empty=ask side; pre rebase-m; act git rebase --continue
  note "empty-ask continue exit=$EXIT after=$(detect | cut -d' ' -f1) side..topic=$(git rev-list --count side..topic)"; x_unchanged_if_failed; }
ar40() { empty_fx; q git rebase --empty=ask side; pre rebase-m; act git rebase --skip; x_exit0; x_detect none
  note "side..topic=$(git rev-list --count side..topic)"; }
ar41() { start_rebase_m; resolve add; act HOOK_FAIL=commit-msg git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"
  [ "$EXIT" != 0 ] && x_detect rebase-m; }
aa01() { start_rebase_a; resolve add; act git rebase --continue; x_exit0; x_detect none; x_count main..topic 3; }
aa02() { start_rebase_a; put a.txt "$AM"; q git add a.txt; act git rebase --continue; x_exitnz; x_same; }
aa03() { start_rebase_a; act git rebase --skip; x_exit0; x_detect none; x_count main..topic 2; }
aa04() { start_rebase_a; put b.txt 'b-dur\n'; act git rebase --abort; x_exit0; x_head "$ORIG"; keep b.txt 'b-dur\n'; }
aa05() { start_rebase_a; put b.txt 'b-dur\n'; act git rebase --skip; note "exit=$EXIT"; keep b.txt 'b-dur\n'; }
aa06() { start_rebase_a; resolve add; act HOOK_FAIL=pre-commit git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1)"; }
aa07() { start_rebase_a; resolve add; put y.txt 'mine\n'; act git rebase --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1-3)"
  keep y.txt 'mine\n'; x_file y.txt 'mine\n'; }

# =====================================================================================================================
# 4. Cherry-pick actions
# =====================================================================================================================
ac01() { start_pick; resolve add; act git cherry-pick --continue; x_exit0; x_detect none; x_ref HEAD~1 "$ORIG"; }
ac02() { start_pick; act git cherry-pick --continue; x_exitnz; x_same; }
ac03() { start_pick; put a.txt "$AM"; q git add a.txt; act git cherry-pick --continue; x_unchanged_if_failed
  note "resolution=HEAD exit=$EXIT after=$(detect | cut -d' ' -f1)"; }
ac04() { start_pick; act git cherry-pick --skip; x_exit0; x_detect none; x_head "$ORIG"; x_file a.txt "$AM"; }
ac05() { start_pick; act git cherry-pick --abort; x_exit0; x_detect none; x_head "$ORIG"; x_file a.txt "$AM"; }
ac06() { fx; put b.txt 'b-pre\n'; ORIG=$(oid HEAD); q git cherry-pick topic~1; pre cherry-pick; act git cherry-pick --abort
  x_exit0; x_detect none; keep b.txt 'b-pre\n'; }
ac07() { start_pick; put b.txt 'b-dur\n'; act git cherry-pick --abort; x_exit0; keep b.txt 'b-dur\n'; }
ac08() { start_pick; put b.txt 'b-stg\n'; q git add b.txt; act git cherry-pick --abort; x_exit0; keep b.txt 'b-stg\n'; }
ac09() { start_pick; put n.txt 'n\n'; act git cherry-pick --abort; x_exit0; keep n.txt 'n\n'; x_file n.txt 'n\n'; }
ac10() { start_pick; resolve; act git cherry-pick --abort; x_exit0; keep a.txt "$AR"; x_file a.txt "$AM"; }
ac11() { start_pick; put b.txt 'b-dur\n'; act git cherry-pick --skip; x_exit0; keep b.txt 'b-dur\n'; }
ac12() { start_pick; put b.txt 'b-stg\n'; q git add b.txt; act git cherry-pick --skip; x_exit0; keep b.txt 'b-stg\n'; }
ac13() { start_pick; resolve add; act GIT_EDITOR="$ED_FAIL" git cherry-pick --continue
  if [ "$EXIT" = 0 ]; then x_detect none; else x_detect cherry-pick; x_head "$ORIG"; fi; note "exit=$EXIT editor not required without a terminal"; }
ac14() { start_pick; resolve add; act HOOK_FAIL=pre-commit git cherry-pick --continue; x_exitnz; x_detect cherry-pick; x_head "$ORIG"; }
ac15() { start_pick; resolve add; sign_fail; act git cherry-pick --continue; x_exitnz; x_detect cherry-pick; x_head "$ORIG"; }
ac16() { start_pick; resolve add; act HOOK_FAIL=commit-msg git cherry-pick --continue; x_exitnz; x_detect cherry-pick; x_head "$ORIG"; }
ac20() { start_pick_seq; resolve add; act git cherry-pick --continue; x_exit0; x_detect none; x_count "$ORIG..HEAD" 3; }
ac21() { start_pick_seq; act git cherry-pick --skip; x_exit0; x_detect none; x_count "$ORIG..HEAD" 2; }
ac22() { start_pick_seq; act git cherry-pick --abort; x_exit0; x_detect none; x_head "$ORIG"; }
ac23() { start_pick_seq; put b.txt 'b-dur\n'; act git cherry-pick --abort; x_exit0; x_head "$ORIG"; keep b.txt 'b-dur\n'; }
ac24() { start_pick_seq; resolve add; q git commit --no-edit; pre cherry-pick-stopped; act git cherry-pick --continue; x_exit0
  x_detect none; x_count "$ORIG..HEAD" 3; }
ac25() { start_pick_seq; resolve add; q git commit --no-edit; pre cherry-pick-stopped; MAN=$(oid HEAD); act git cherry-pick --abort
  x_exit0; x_detect none; x_head "$MAN"; grep -q 'moved HEAD' "$PD/stderr.txt" || fail "no moved-HEAD warning"
  note "abort exits 0 without rewinding: HEAD stays on the manual commit"; }
ac26() { fx; ORIG=$(oid HEAD); q git cherry-pick main~2; pre cherry-pick; act git cherry-pick --continue; x_unchanged_if_failed
  note "empty pick continue exit=$EXIT after=$(detect | cut -d' ' -f1)"; }
ac27() { fx; ORIG=$(oid HEAD); q git cherry-pick main~2; pre cherry-pick; act git cherry-pick --skip; x_exit0; x_detect none; x_head "$ORIG"; }
ac28() { fx; ORIG=$(oid HEAD); q git cherry-pick -n topic~1; act git cherry-pick --abort; x_unchanged_if_failed
  note "pick -n abort exit=$EXIT after=$(detect | cut -d' ' -f1)"; }
ac29() { start_pick; resolve add; act git cherry-pick --continue --no-rerere-autoupdate; x_unchanged_if_failed; note "exit=$EXIT"; }
ac30() { start_pick_seq; resolve add; put y.txt 'mine\n'; act git cherry-pick --continue; note "exit=$EXIT after=$(detect | cut -d' ' -f1-4)"
  keep y.txt 'mine\n'; x_file y.txt 'mine\n'; }
ac31() { start_pick_seq; : > "$(gp index.lock)"; act git cherry-pick --abort; x_unchanged_if_failed; note "exit=$EXIT"; rm -f "$(gp index.lock)"; }
ac32() { start_pick; resolve add; sign_ok; act git cherry-pick --continue; x_exit0; x_detect none; x_signed; }

# =====================================================================================================================
# 5. Revert actions
# =====================================================================================================================
av01() { start_revert; resolve add; act git revert --continue; x_exit0; x_detect none; x_ref HEAD~1 "$ORIG"; }
av02() { start_revert; act git revert --skip; x_exit0; x_detect none; x_head "$ORIG"; }
av03() { start_revert; act git revert --abort; x_exit0; x_detect none; x_head "$ORIG"; x_file a.txt "$AM"; }
av04() { start_revert; put b.txt 'b-dur\n'; act git revert --abort; x_exit0; keep b.txt 'b-dur\n'; }
av05() { start_revert; put b.txt 'b-stg\n'; q git add b.txt; act git revert --abort; x_exit0; keep b.txt 'b-stg\n'; }
av06() { start_revert_seq; act git revert --abort; x_exit0; x_detect none; x_head "$ORIG"; }
av07() { start_revert_seq; act git revert --skip; x_exit0; x_detect none; x_count "$ORIG..HEAD" 2; }
av08() { start_revert; resolve add; act HOOK_FAIL=pre-commit git revert --continue; x_exitnz; x_detect revert; x_head "$ORIG"; }
av09() { fx; q git revert --no-edit main; ORIG=$(oid HEAD); act git revert --no-edit main~1; x_exitnz; x_detect none; x_head "$ORIG"
  x_marker present MERGE_MSG; note "refused, no REVERT_HEAD, MERGE_MSG left behind"; }
av10() { start_revert; resolve add; act GIT_EDITOR="$ED_FAIL" git revert --continue
  if [ "$EXIT" = 0 ]; then x_detect none; else x_detect revert; x_head "$ORIG"; fi; note "exit=$EXIT"; }
av11() { start_revert; resolve add; sign_fail; act git revert --continue; x_exitnz; x_detect revert; x_head "$ORIG"; }
av12() { start_revert_seq; resolve add; act git revert --continue; x_exit0; x_detect none; x_count "$ORIG..HEAD" 3; }

# =====================================================================================================================
# 6. Configuration and non-interactive execution
# =====================================================================================================================
e01() { start_merge; resolve add; q git config core.editor "$ED_FAIL"; act git merge --continue; x_exit0; x_detect none
  grep -q editor-ok "$GM108_LOG/editor.log" || fail "GIT_EDITOR not used"; }
e02() { start_merge; resolve add; q git config core.editor "$NW/bin/editor-ok"; act env -u GIT_EDITOR git merge --continue; x_exit0
  grep -q editor-ok "$GM108_LOG/editor.log" || fail "core.editor not used"; }
e03() { start_merge; resolve add; TMO=15 KSIG=KILL act env -u GIT_EDITOR TERM=dumb git merge --continue
  note "no editor, TERM=dumb: exit=$EXIT after=$(detect | cut -d' ' -f1) err=$(head -n 1 "$PD/stderr.txt" | head -c 80)"
  x_unchanged_if_failed; }
e03b() { start_merge; resolve add; TMO=15 KSIG=KILL act env -u GIT_EDITOR TERM=xterm git merge --continue
  note "no editor, TERM=xterm, no tty: exit=$EXIT after=$(detect | cut -d' ' -f1) err=$(head -n 1 "$PD/stderr.txt" | head -c 80)"; }
e04() { start_merge; resolve add; act GIT_EDITOR=: git merge --continue; x_exit0; x_detect none; x_parents 2; }
e05() { fx; q git config rerere.enabled true; q git config rerere.autoUpdate true; q git merge topic; resolve add; cm --no-edit
  q git reset -q --hard HEAD~1; act git merge topic; note "rerere autoUpdate=true: exit=$EXIT"
  x_detect merge; x_file a.txt "$AR"; x_unmerged 0; }
e06() { fx; q git config rerere.enabled true; q git config rerere.autoUpdate true; q git merge topic; resolve add; cm --no-edit
  q git reset -q --hard HEAD~1; act git -c rerere.autoUpdate=false merge topic; x_detect merge; x_file a.txt "$AR"; x_unmerged 1; }
e07() { fx; q git config merge.verifySignatures true; act git merge side; x_exitnz; x_same; }
e08() { fx; q git merge --no-commit --no-ff side; pre merge; q git config merge.verifySignatures true; act git merge --continue
  x_exit0; x_detect none; note "verifySignatures checked at launch only"; }
e09() { fx; q git config rebase.autoStash true; q git switch -q topic; put b.txt 'b-pre\n'; act git rebase main
  note "rebase.autoStash=true: exit=$EXIT autostash=$([ -e "$(gp rebase-merge/autostash)" ] && echo yes || echo no)"; }
e10() { fx; q git config rebase.autoStash true; q git switch -q topic; put b.txt 'b-pre\n'; act git rebase --no-autostash main
  x_exitnz; x_same; }
e11() { fx; q git config rebase.updateRefs true; q git branch part1 topic~2; q git switch -q topic; act git rebase main
  note "updateRefs=true: update-refs=$([ -e "$(gp rebase-merge/update-refs)" ] && echo yes || echo no)"; }
e12() { fx; q git config rebase.updateRefs true; q git branch part1 topic~2; q git switch -q topic; act git rebase --no-update-refs main
  x_marker absent rebase-merge/update-refs; }
sq_fx() { fx; q git switch -q topic; put x.txt 'x2\n'; cm -am "fixup! topic: add x"; q git config rebase.autoSquash true; }
e13() { sq_fx; act git rebase side; x_exit0; note "autoSquash=true non-interactive: side..topic=$(git rev-list --count side..topic)"; }
e14() { sq_fx; act GIT_SEQUENCE_EDITOR=: git rebase -i side; x_exit0; note "autoSquash=true -i: side..topic=$(git rev-list --count side..topic)"; }
e15() { sq_fx; act GIT_SEQUENCE_EDITOR=: git rebase -i --no-autosquash side; x_exit0; x_count side..topic 4; }
e16() { fx; q git switch -q side; put s.log 'theirs\n'; q git add -f s.log; cm -m "side: add s.log"
  q git switch -q main; put s.log 'mine-ignored\n'; act git merge --no-edit side; note "merge default exit=$EXIT"; keep s.log 'mine-ignored\n'; }
e17() { fx; q git switch -q side; put s.log 'theirs\n'; q git add -f s.log; cm -m "side: add s.log"
  q git switch -q main; put s.log 'mine-ignored\n'; act git merge --no-edit --no-overwrite-ignore side
  x_unchanged_if_failed; note "exit=$EXIT"; keep s.log 'mine-ignored\n'; }
e18() { start_merge; act git merge --abort; x_exit0; x_nofile "$(gp MERGE_AUTOSTASH)"; note "post-merge/post-checkout hooks: see hooks column"; }

# =====================================================================================================================
# 7. Timeouts and interruption (D15)
# =====================================================================================================================
wait_hook() { local i=0; while [ $i -lt 30 ] && ! grep -q "$1-slept" "$GM108_LOG/hooks.log"; do sleep 1; i=$((i + 1)); done; }
t01() { start_merge; resolve add; HOOK_SLEEP=pre-commit TMO=3 KSIG=KILL act env HOOK_SLEEP=pre-commit git merge --continue
  note "killed: exit=$EXIT lock=$([ -e "$(gp index.lock)" ] && echo yes || echo no) after=$(detect | cut -d' ' -f1)"
  wait_hook pre-commit; note "after hook end: lock=$([ -e "$(gp index.lock)" ] && echo yes || echo no) HEAD=$(git rev-parse --short HEAD)"
  x_head "$ORIG"; rm -f "$(gp index.lock)"; }
t02() { start_merge; resolve add; TMO=3 KSIG=TERM act env HOOK_SLEEP=pre-commit git merge --continue
  note "TERM: exit=$EXIT lock=$([ -e "$(gp index.lock)" ] && echo yes || echo no) after=$(detect | cut -d' ' -f1)"
  wait_hook pre-commit; note "after hook end: lock=$([ -e "$(gp index.lock)" ] && echo yes || echo no) HEAD=$(git rev-parse --short HEAD)"
  x_head "$ORIG"; rm -f "$(gp index.lock)"; }
t03() { start_rebase_m; resolve add; TMO=3 KSIG=KILL act env HOOK_SLEEP=commit-msg git rebase --continue
  note "killed in commit-msg: exit=$EXIT after=$(detect | cut -d' ' -f1-3) lock=$([ -e "$(gp index.lock)" ] && echo yes || echo no)"
  wait_hook commit-msg; rm -f "$(gp index.lock)"; }

# =====================================================================================================================
echo "# GM-108 probes - $(git version) - $(uname -s) - $(date -u +%Y-%m-%dT%H:%M:%SZ)"
printf 'id\tcategory\tverdict\texit\tdetect_before\tdetect_after\tchanged\teditor_calls\thooks\tgpg_calls\ttitle\tfailures\tnotes\n' > "$OUT/results.tsv"
P() { probe "$@"; }
P d01 detect "clean repository" d01
P d02 detect "index modified" d02
P d03 detect "worktree modified" d03
P d04 detect "untracked file" d04
P d05 detect "ignored file" d05
P d06 detect "detached HEAD" d06
P d07 detect "unborn branch" d07
P d08 detect "conflicts without operation (stash pop)" d08
P d09 detect "conflicts without operation (merge --squash)" d09
P m01 detect "merge conflict" m01
P m02 detect "merge --no-commit" m02
P m03 detect "merge conflict resolved, not staged" m03
P m04 detect "merge conflict resolved and staged" m04
P m05 detect "MERGE_MSG content" m05
P m06 detect "merge --autostash in conflict" m06
P r01 detect "rebase merge backend conflict" r01
P r02 detect "rebase apply backend conflict" r02
P r03 detect "rebase -i stopped for edit" r03
P r04 detect "rebase -i reword, editor fails" r04
P r05 detect "rebase, commit becomes empty (default)" r05
P r06 detect "rebase --empty=ask stop" r06
P r07 detect "rebase -i started outside, conflict" r07
P r08 detect "rebase --autostash in conflict" r08
P r09 detect "rebase --update-refs in conflict" r09
P c01 detect "cherry-pick single conflict" c01
P c02 detect "cherry-pick sequence, conflict on first" c02
P c03 detect "cherry-pick sequence, conflict in middle" c03
P c04 detect "cherry-pick of an already applied commit" c04
P c05 detect "cherry-pick sequence after manual commit" c05
P c06 detect "cherry-pick --no-commit conflict" c06
P v01 detect "revert single conflict" v01
P v02 detect "revert sequence, conflict on first" v02
P v03 detect "revert sequence, conflict in middle" v03
P v04 detect "revert of an already reverted commit" v04
P v05 detect "revert sequence after manual commit" v05
P v06 detect "revert --no-commit conflict" v06
P o01 detect "git am -3 conflict" o01
P o02 detect "git bisect" o02
P o03 detect "linked worktree, merge in main worktree" o03
P o04 detect "three worktrees in different states" o04
P o05 detect "index.lock during a merge" o05
P o06 detect "contradictory: MERGE_HEAD + CHERRY_PICK_HEAD" o06
P o07 detect "stale REBASE_HEAD alone" o07
P o08 detect "incomplete rebase-merge directory" o08
P o09 detect "MERGE_HEAD not an object id" o09
P o10 detect "sequencer with unreadable todo" o10
P o11 detect "rebase -r stopped on a merge conflict" o11
P o12 detect "cherry-pick conflict inside a rebase edit stop" o12
P o13 detect "merge conflict inside a rebase edit stop" o13
P o14 detect "conflicted file edited: status unchanged" o14
P o15 detect "external rebase --skip between two reads" o15
P am01 merge "continue, resolved and staged" am01
P am02 merge "continue, unresolved" am02
P am03 merge "continue, editor fails" am03
P am04 merge "continue, pre-commit hook fails" am04
P am05 merge "continue, commit-msg hook fails" am05
P am06 merge "continue, signing fails" am06
P am07 merge "continue, signing succeeds" am07
P am08 merge "continue after --no-commit" am08
P am09 merge "continue --no-edit accepted?" am09
P am10 merge "conclude with commit --no-edit" am10
P am11 merge "merge --skip does not exist" am11
P am20 merge "abort" am20
P am21 risk "abort, unstaged change present before merge" am21
P am22 risk "abort, unstaged change made during merge" am22
P am23 risk "abort, staged change made during merge" am23
P am24 risk "abort, staged then modified change" am24
P am25 risk "abort, untracked file made during merge" am25
P am26 risk "abort, manual resolution not staged" am26
P am27 merge "abort, resolution staged" am27
P am28 risk "abort with autostash" am28
P am29 risk "continue, autostash restore conflicts" am29
P am30 merge "abort with index.lock" am30
P am31 merge "continue with index.lock" am31
P am32 merge "abort leaves another worktree alone" am32
P am33 config "abort with -c submodule.recurse=false" am33
P am34 config "abort --no-overwrite-ignore accepted?" am34
P ar01 rebase "continue, resolved and staged" ar01
P ar02 rebase "continue, unresolved" ar02
P ar03 rebase "continue, resolution equals HEAD" ar03
P ar04 rebase "continue, editor fails" ar04
P ar05 rebase "continue, pre-commit hook fails" ar05
P ar06 rebase "continue, signing configured after launch" ar06
P ar07 rebase "continue, signing configured at launch" ar07
P ar08 rebase "continue, signing at launch, program fails later" ar08
P ar09 rebase "launch with failing signing program" ar09
P ar10 rebase "skip" ar10
P ar11 risk "skip, unstaged change made during stop" ar11
P ar12 risk "skip, staged change made during stop" ar12
P ar13 risk "skip, untracked file made during stop" ar13
P ar20 rebase "abort" ar20
P ar21 risk "abort, unstaged change made during stop" ar21
P ar22 risk "abort, staged change made during stop" ar22
P ar23 risk "abort, untracked file made during stop" ar23
P ar24 risk "abort, manual resolution not staged" ar24
P ar25 risk "abort with autostash" ar25
P ar26 risk "continue, autostash restore conflicts" ar26
P ar27 rebase "abort with --update-refs" ar27
P ar28 rebase "continue with --update-refs" ar28
P ar29 rebase "continue from edit stop" ar29
P ar30 rebase "skip from edit stop" ar30
P ar31 rebase "continue after reword editor failure" ar31
P ar32 risk "continue, untracked file collides with next pick" ar32
P ar33 risk "continue, ignored file collides with next pick" ar33
P ar34 config "continue --no-autostash accepted?" ar34
P ar35 config "continue --no-update-refs accepted?" ar35
P ar36 config "continue --no-autosquash accepted?" ar36
P ar37 rebase "abort with index.lock" ar37
P ar38 rebase "skip with index.lock" ar38
P ar39 rebase "continue at --empty=ask stop" ar39
P ar40 rebase "skip at --empty=ask stop" ar40
P ar41 rebase "continue, commit-msg hook fails" ar41
P aa01 rebase-apply "continue, resolved and staged" aa01
P aa02 rebase-apply "continue, resolution equals HEAD" aa02
P aa03 rebase-apply "skip" aa03
P aa04 risk "apply abort, unstaged change made during stop" aa04
P aa05 risk "apply skip, unstaged change made during stop" aa05
P aa06 rebase-apply "continue, pre-commit hook fails" aa06
P aa07 risk "apply continue, untracked file collides" aa07
P ac01 cherry-pick "continue, resolved and staged" ac01
P ac02 cherry-pick "continue, unresolved" ac02
P ac03 cherry-pick "continue, resolution equals HEAD" ac03
P ac04 cherry-pick "skip" ac04
P ac05 cherry-pick "abort" ac05
P ac06 risk "abort, unstaged change present before pick" ac06
P ac07 risk "abort, unstaged change made during pick" ac07
P ac08 risk "abort, staged change made during pick" ac08
P ac09 risk "abort, untracked file made during pick" ac09
P ac10 risk "abort, manual resolution not staged" ac10
P ac11 risk "skip, unstaged change made during pick" ac11
P ac12 risk "skip, staged change made during pick" ac12
P ac13 cherry-pick "continue, editor fails" ac13
P ac14 cherry-pick "continue, pre-commit hook fails" ac14
P ac15 cherry-pick "continue, signing fails" ac15
P ac16 cherry-pick "continue, commit-msg hook fails" ac16
P ac20 cherry-pick "sequence continue" ac20
P ac21 cherry-pick "sequence skip" ac21
P ac22 cherry-pick "sequence abort" ac22
P ac23 risk "sequence abort, unstaged change made during pick" ac23
P ac24 cherry-pick "sequence continue after manual commit" ac24
P ac25 risk "sequence abort after manual commit" ac25
P ac26 cherry-pick "empty pick continue" ac26
P ac27 cherry-pick "empty pick skip" ac27
P ac28 cherry-pick "abort after --no-commit conflict" ac28
P ac29 config "continue --no-rerere-autoupdate accepted?" ac29
P ac30 risk "sequence continue, untracked file collides" ac30
P ac31 cherry-pick "sequence abort with index.lock" ac31
P ac32 cherry-pick "continue, signing succeeds" ac32
P av01 revert "continue" av01
P av02 revert "skip" av02
P av03 revert "abort" av03
P av04 risk "abort, unstaged change made during revert" av04
P av05 risk "abort, staged change made during revert" av05
P av06 revert "sequence abort" av06
P av07 revert "sequence skip" av07
P av08 revert "continue, pre-commit hook fails" av08
P av09 revert "revert of an already reverted commit stops nothing" av09
P av10 revert "continue, editor fails" av10
P av11 revert "continue, signing fails" av11
P av12 revert "sequence continue" av12
P e01 config "GIT_EDITOR overrides core.editor" e01
P e02 config "core.editor used without GIT_EDITOR" e02
P e03 config "no editor configured, TERM=dumb" e03
P e03b config "no editor configured, TERM=xterm, no tty" e03b
P e04 config "GIT_EDITOR=: keeps MERGE_MSG" e04
P e05 config "rerere.autoUpdate=true stages a replayed resolution" e05
P e06 config "-c rerere.autoUpdate=false keeps the conflict" e06
P e07 config "merge.verifySignatures refuses at launch" e07
P e08 config "merge.verifySignatures ignored by continue" e08
P e09 config "rebase.autoStash=true at launch" e09
P e10 config "--no-autostash overrides rebase.autoStash" e10
P e11 config "rebase.updateRefs=true at launch" e11
P e12 config "--no-update-refs overrides rebase.updateRefs" e12
P e13 config "rebase.autoSquash=true, non-interactive" e13
P e14 config "rebase.autoSquash=true, interactive" e14
P e15 config "--no-autosquash overrides rebase.autoSquash" e15
P e16 risk "merge overwrites an ignored file by default" e16
P e17 risk "merge --no-overwrite-ignore and an ignored file" e17
P e18 config "hooks run by merge --abort" e18
P t01 timeout "merge --continue killed during pre-commit" t01
P t02 timeout "merge --continue terminated during pre-commit" t02
P t03 timeout "rebase --continue killed during commit-msg" t03

# ---------- anonymize and summarize ----------
WM=$W; command -v cygpath >/dev/null && WM=$(cygpath -m "$W")
WW=$W; command -v cygpath >/dev/null && WW=$(cygpath -w "$W")
find "$OUT" -type f | while read -r f; do
  sed -i -e "s#$WM#<W>#g" -e "s#$W#<W>#g" -e "s#$(printf '%s' "$WW" | sed 's/\\/\\\\/g')#<W>#g" "$f"
  u=$(id -un 2>/dev/null); [ ${#u} -ge 4 ] && sed -i "s#$u#<user>#g" "$f"
done
echo "# totals"
cut -f3 "$OUT/results.tsv" | tail -n +2 | sort | uniq -c
