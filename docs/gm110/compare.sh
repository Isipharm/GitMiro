#!/usr/bin/env bash
# GM-110: compare the results.tsv of several runs of probe-actions.sh, probe by probe.
# Usage: bash compare.sh <label>=<results.tsv> ...   (prints a Markdown report on stdout)
# Columns compared: verdict, exit code, detection after, state changed, editor calls, hooks, notes. Abbreviated object
# ids are identical across versions because every commit date and identity is fixed.
set -eu
labels=(); files=()
for a in "$@"; do labels+=("${a%%=*}"); files+=("${a#*=}"); done
echo "## Counters"
echo
printf '| Verdict |'; for l in "${labels[@]}"; do printf ' %s |' "$l"; done; echo
printf '| --- |'; for l in "${labels[@]}"; do printf ' ---: |'; done; echo
for v in PASS UNEXPECTED EXPECTED_REFUSAL NA; do
  printf '| %s |' "$v"
  for f in "${files[@]}"; do printf ' %s |' "$(awk -F'\t' -v v="$v" 'NR>1 && $3==v' "$f" | wc -l | tr -d ' ')"; done; echo
done
printf '| total |'; for f in "${files[@]}"; do printf ' %s |' "$(($(wc -l < "$f") - 1))"; done; echo
echo
echo "## Probes whose observations differ between versions"
echo
awk -F'\t' -v n="${#files[@]}" -v labels="${labels[*]}" '
  FNR == 1 { k++; next }
  { key = $3 "|" $4 "|" $6 "|" $7 "|" $8 "|" $9 "|" $13; row[$1, k] = key; title[$1] = $11
    if (!($1 in seen)) { seen[$1] = 1; order[++m] = $1 } }
  END {
    split(labels, L, " "); found = 0
    for (i = 1; i <= m; i++) { id = order[i]; same = 1
      for (j = 2; j <= n; j++) if (row[id, j] != row[id, 1]) same = 0
      if (!same) { if (found) print ""; found = 1; print "### " id " - " title[id]; print ""
        print "verdict | exit | detect after | changed | editor | hooks | notes"
        for (j = 1; j <= n; j++) { s = row[id, j]; gsub(/\|/, " ; ", s); print "- " L[j] ": " s } } }
    if (!found) print "None: every probe gave the same verdict, exit code, detection, editor and hook calls and notes." }' "${files[@]}"
