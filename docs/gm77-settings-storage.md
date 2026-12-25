# GM-77: GitMiro Rust settings storage (T5.1.1)

Task GM-77 (US5.1 / GM-38). Builds on the GM-44 audit ([gm44-customizations-provenance.md](gm44-customizations-provenance.md),
section 4), which is not repeated here. Code: `src-tauri/src/settings.rs`, commands in `src-tauri/src/lib.rs`.

## Where each application keeps its data

| Data | GitMiro Rust (Tauri 2.12, identifier `com.isipharm.gitmiro`) | Kotlin GitMiro (GM-44, read from code) | Gitnuro |
|---|---|---|---|
| Settings | `app_config_dir()/settings.json`: Windows `%APPDATA%\com.isipharm.gitmiro`, macOS `~/Library/Application Support/com.isipharm.gitmiro`, Linux `~/.config/com.isipharm.gitmiro` | `%USERPROFILE%\gitmiro\user_prefs.preferences_pb` (DataStore protobuf) | `gitnuro` folders |
| Recent repositories | WebView `localStorage["gitmiro.recentRepositories"]`, in the WebView data folder (Windows and Linux: `app_local_data_dir()`, `%LOCALAPPDATA%\com.isipharm.gitmiro`; macOS: WKWebView default store) | `java.util.prefs` node `gitmiroConfig` (Windows registry) | idem with `gitnuro` names |
| Logs (issue #71) | `app_log_dir()/gitmiro.log`: Windows `%LOCALAPPDATA%\com.isipharm.gitmiro\logs`, macOS `~/Library/Logs/com.isipharm.gitmiro`, Linux `~/.local/share/com.isipharm.gitmiro/logs` | `%LOCALAPPDATA%\gitmiro\logs\gitmiro.log` | `gitnuro.log` |
| Temporary files | none | `%APPDATA%\gitmiro\tmp` | `gitnuro\tmp` |

Paths are resolved by `tauri::path::PathResolver` (`app_config_dir` joins `dirs::config_dir()`, the Roaming known
folder on Windows, with the identifier; checked in the `tauri-2.12.5` and `dirs-7.0.0` sources). The settings file is in
another folder tree than the WebView data on Windows and Linux, and no folder named `gitmiro` or `gitnuro` is ever
resolved, so Rust settings cannot collide with Kotlin GitMiro, Gitnuro or the recent repositories.

Not created (YAGNI, no consumer today): temporary folder, cache.

## Format

GM-79 moved the file to version 2 (`theme` gains `dark_blue` and `custom`, new `custom_theme`) and migrates version 1
on load: see [gm79-themes.md](gm79-themes.md#settings-version-2-and-migration). Issue #70 moved it to
[version 3](#version-3-issue-70), which also changed how a file is read. Version 1, as GM-77 wrote it:

```json
{
  "theme": "system",
  "version": 1
}
```

Keys are written in alphabetical order (`serde_json` map); readers must not depend on the order.

- `theme`: `system` (default), `light`, `dark`. No setting is added without a consumer.
- No secret is ever stored: there is no field for a password or a token.
- The page must send every field, and no unknown one (`deny_unknown_fields`).
- Versioning rule: any change to the fields or to the values of a field bumps `version`: an older GitMiro then leaves the
  file alone.

## Behavior

| Situation | Load | Save |
|---|---|---|
| No file (first launch) | defaults, no notice, nothing created | creates the folder and the file |
| Valid file | its settings | replaces it |
| Older version | its settings, the defaults for those it lacks | replaces it |
| Unknown value or field | the default for this one only + notice that names it | renames it to `settings.invalid-<unix seconds>.json`, then writes |
| Corrupt, truncated, no version | defaults + notice | the same |
| Version newer than this build | defaults + notice | refused, file untouched (a downgrade must not erase a newer profile) |
| Unreadable (denied, or not a file) | defaults + notice | refused, nothing touched |
| Folder cannot be created or written | (as above) | error naming the path and the I/O error kind |

- Loading never writes.
- Saving writes `settings.json.<process id>.tmp`, flushes it (`sync_all`) and renames it over `settings.json`: an
  interrupted save leaves the previous file intact; a leftover `.tmp` is ignored by load (the next save of the same
  process replaces it; one left by a crashed process stays); a failed write removes the `.tmp` and keeps the old file.
  The temporary file is per process (GM-78 code review), so two processes never write into the same one.
- Notices and errors name the path, a setting, a line/column or an I/O error kind, never the file content.
- Saves are serialized inside the process. Two GitMiro processes saving at the same instant can lose one save, but
  never leave a truncated `settings.json` (marked `ponytail:` in the code).

IPC (`tauri::generate_handler!`): `load_settings() -> { settings, notice, region }` and `save_settings(settings)`, where
`settings` is the whole typed object; the page cannot choose a path.

A debug build keeps the file in the folder named by `GITMIRO_DATA_DIR` when it is set: the end-to-end tests never touch the
settings of the user. A release does not read this variable.

Nothing logs settings: the log only has the version of GitMiro and the Git operations that failed.

## Version 3 (issue #70)

The settings of `src/SettingsDialog.tsx`, with the names and the defaults of the Kotlin GitMiro when they mean the same
thing:

| Field | Values | Default | What follows it |
|---|---|---|---|
| `theme`, `custom_theme` | as in version 2 | `system`, `null` | `src/theme.ts` |
| `scale_ui` | 75 to 300, by 25 | 100 | the zoom of the WebView, set by Rust before the page is drawn |
| `lines_height` | `spaced`, `compact` | `spaced` | the rows of the lists |
| `avatar_provider` | `gravatar`, `none` | `gravatar` | `src/Avatar.tsx` |
| `swap_status_panes` | boolean | false | the unstaged changes come first |
| `merge_tracked_branches_in_log` | boolean | true | the labels of the history |
| `date_format_use_default` | boolean | true | the format of the system, not the next two (`src/dates.ts`) |
| `date_format_custom_format` | a Java date pattern, with the letters `d`, `M`, `y` and `E` | `dd MMM yyyy` | |
| `date_format_is_24h` | boolean | true | |
| `date_format_use_relative` | boolean | true | Today and Yesterday |
| `clone_default_directory` | a folder, or empty | empty | the Clone dialog |
| `fast_forward_merge` | boolean | true | what the dialog of a merge proposes first |
| `auto_stash_on_merge` | boolean | true | the same for a merge, a rebase and a pull |
| `pull_with_rebase` | boolean | false | the same for a pull |
| `push_mode` | `normal`, `force_with_lease` | `normal` | the same for a push, once the branch is on the remote |
| `use_proxy` | boolean | false | `src-tauri/src/network.rs` |
| `proxy_type` | `http`, `socks` | `http` | |
| `proxy_host_name`, `proxy_port_number` | a host, 1 to 65535 | empty, 80 | |
| `proxy_use_auth`, `proxy_host_user` | boolean, a user name | false, empty | |
| `verify_ssl` | boolean | true | `http.sslVerify=false` when it is off |
| `cache_credentials_in_memory` | boolean | true | `src-tauri/src/credentials.rs` |
| `terminal_path` | a whole path, or a program of the `PATH` | empty: the one of the system | `src-tauri/src/terminal.rs` |

- Each field is read alone, over the defaults: a value edited by hand that cannot be used costs this value only. Versions 1 and
  2 have fewer fields, which mean the same: there is nothing to migrate.
- The password of the proxy is not stored, where the Kotlin GitMiro writes it in clear: Git asks its credential helper for it,
  so GitMiro asks the user, and remembers it like the others, in memory only (issue #67).
- The proxy and the verification go to Git with each command that may reach a server, as `GIT_CONFIG_*` variables: nothing is
  written in the configuration of the user, and what it says of one server or one remote still wins. They hold for the
  remotes over HTTP and HTTPS, their submodules and Git LFS, not for SSH. Git LFS never asks for the password of a proxy (tried
  with 3.8.1): through one that needs a password, it only goes with a `http.<url>.proxy` of the user that holds it.

## Import of Kotlin GitMiro preferences: not implemented (blocked)

GM-77 allows an import only from a verified sample. None is available:

- No Kotlin GitMiro profile on the development machine: `%USERPROFILE%\gitmiro`, `%APPDATA%\gitmiro`,
  `%LOCALAPPDATA%\gitmiro` and a `gitmiro` node under `HKCU\Software\JavaSoft\Prefs` do not exist (checked on
  2026-12-11).
- The DataStore protobuf layout was not checked against a real `user_prefs.preferences_pb`, and the `java.util.prefs`
  registry encoding of the recent repositories is not verified (GM-44 limits).
- No Rust protobuf reader is in the dependency tree.

Missing to unblock: one real `user_prefs.preferences_pb` (and a registry export of `gitmiroConfig` if recents are
wanted) from a Kotlin GitMiro install, with the secrets removed or the proxy disabled, plus the owner's choice of the
keys to import.

Proposed contract for the future import (not built):

- Trigger: an explicit "Import Kotlin GitMiro settings" action, never at startup.
- Source: `%USERPROFILE%\gitmiro\user_prefs.preferences_pb` opened read-only; never written, moved or locked longer
  than the read. Gitnuro files are never read.
- Keys (Kotlin `DataStoreAppSettingsRepository.kt` at `17ebdde5`): only keys that have a Rust setting at import time.
  Since GM-79 that is `theme` (`light`, `dark`, `dark_blue`, `custom`, same names) and `custom_theme` (the raw Kotlin
  JSON, imported only if it passes the GM-79 validation). Never imported: `proxy_host_password`, `proxy_host_user`, and any other credential or proxy
  key.
- Target: the import computes the new settings, then saves them with `save_settings` rules (atomic, never over a newer
  or unreadable file). Before replacing an existing `settings.json`, it copies it to
  `settings.before-import-<unix seconds>.json`.
- Idempotent: importing twice gives the same `settings.json`; a failure before the rename leaves the old file.
- Recent repositories: only after the registry encoding is verified; merged into the WebView list without removing
  existing entries.
