## Counters

| Verdict | 2.39.5 | 2.43 | 2.51 |
| --- | ---: | ---: | ---: |
| PASS | 146 | 146 | 146 |
| UNEXPECTED | 0 | 0 | 0 |
| EXPECTED_REFUSAL | 36 | 36 | 36 |
| NA | 0 | 0 | 0 |
| total | 182 | 182 | 182 |

## Probes whose observations differ between versions

### o11 - rebase -r stopped on a merge conflict

verdict | exit | detect after | changed | editor | hooks | notes
- 2.39.5: PASS ; - ; rebase-m+merge ; - ; 0 ; commit-msg,post-checkout,post-commit,pre-commit,pre-rebase,prepare-commit-msg ; rebase -r merge conflict: rebase-m+merge unmerged=1 prog=7/9 seq= stop=conflict bisect=0 markers=[rebase-merge MERGE_HEAD]
- 2.43: PASS ; - ; rebase-m+merge ; - ; 0 ; commit-msg,post-checkout,post-commit,pre-commit,pre-rebase,prepare-commit-msg ; rebase -r merge conflict: rebase-m+merge unmerged=1 prog=7/7 seq= stop=conflict bisect=0 markers=[rebase-merge MERGE_HEAD]
- 2.51: PASS ; - ; rebase-m+merge ; - ; 0 ; commit-msg,post-checkout,post-commit,pre-commit,pre-rebase,prepare-commit-msg ; rebase -r merge conflict: rebase-m+merge unmerged=1 prog=7/7 seq= stop=conflict bisect=0 markers=[rebase-merge MERGE_HEAD]

### e03b - no editor configured, TERM=xterm, no tty

verdict | exit | detect after | changed | editor | hooks | notes
- 2.39.5: PASS ; 1 ; merge ; no ; 0 ; pre-commit,prepare-commit-msg ; no editor, TERM=xterm, no tty: exit=1 after=merge err=error: cannot run editor: No such file or directory
- 2.43: PASS ; 1 ; merge ; no ; 0 ; pre-commit,prepare-commit-msg ; no editor, TERM=xterm, no tty: exit=1 after=merge err=Standard input is not a terminal
- 2.51: PASS ; 1 ; merge ; no ; 0 ; pre-commit,prepare-commit-msg ; no editor, TERM=xterm, no tty: exit=1 after=merge err=Vim: Warning: Output is not to a terminal

### t02 - merge --continue terminated during pre-commit

verdict | exit | detect after | changed | editor | hooks | notes
- 2.39.5: PASS ; 124 ; merge ; no ; 0 ; pre-commit ; TERM: exit=124 lock=no after=merge; after hook end: lock=no HEAD=9748e97
- 2.43: PASS ; 124 ; merge ; no ; 0 ; pre-commit ; TERM: exit=124 lock=no after=merge; after hook end: lock=no HEAD=9748e97
- 2.51: PASS ; 124 ; merge ; no ; 0 ; pre-commit,prepare-commit-msg ; TERM: exit=124 lock=no after=merge; after hook end: lock=no HEAD=9748e97
