//! GitMiro settings (GM-77): one versioned JSON file, `settings.json`, in the Tauri app config directory
//! (`%APPDATA%\com.isipharm.gitmiro` on Windows). It is separate from the WebView data (`%LOCALAPPDATA%\...`, where
//! the recent repositories live) and from the folders of the Kotlin GitMiro (`gitmiro`), only read (`kotlin_app.rs`), and
//! of Gitnuro, never touched. See `docs/gm77-settings-storage.md`.
//!
//! Rules: loading never writes; a missing file means the settings of the Kotlin GitMiro, else the defaults (issue #72); a
//! file that cannot be read or that a newer GitMiro
//! wrote is never replaced; a file with something invalid is kept under another name before the first save replaces it;
//! a save writes a temporary file and renames it over the old one, so an interrupted save leaves the old file intact.
//! Any change to `Settings` (a field, or a value of a field) must bump `CURRENT_VERSION`: an older GitMiro then leaves
//! the file alone. An older file needs no migration as long as its fields keep their meaning: each one is read alone,
//! over the defaults (`read_fields`).

use serde::{Deserialize, Deserializer, Serialize, de::Error as _};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    num::NonZeroU16,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

/// Version 2 (GM-79): Dark Blue and Custom themes, and the custom theme itself. Version 3 (issue #70): all but the theme.
/// Version 4 (issue #130): `push_with_lease` in place of `push_mode`, what the window of a push proposed first.
const CURRENT_VERSION: u64 = 4;
const FILE_NAME: &str = "settings.json";
/// Longer than any path that Git can open.
const MAX_TEXT_BYTES: usize = 4096;
/// Kotlin GitMiro has no limit; 32 lane colors is far more than a log shows side by side. Same limit in `src/theme.ts`.
const MAX_GRAPH_COLORS: usize = 32;

/// One temporary file per process, so a second GitMiro process cannot truncate it while this one renames it.
// ponytail: a crash leaves `settings.json.<pid>.tmp` behind (ignored by load); a sweep of stale ones if they pile up.
fn temp_file_name() -> String {
    format!("{FILE_NAME}.{}.tmp", std::process::id())
}

/// Serializes saves within this process (they share the temporary file).
// ponytail: no lock across processes; two GitMiro windows saving at the same instant can lose one save, never
// corrupt the file.
static SAVE_LOCK: Mutex<()> = Mutex::new(());

/// Color theme. `System` follows the OS; the others are the Kotlin GitMiro themes (`dark_blue` and `custom` are the
/// values Kotlin's `ThemeMapper` persists).
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Theme {
    #[default]
    System,
    Light,
    Dark,
    DarkBlue,
    Custom,
}

/// A Kotlin GitMiro theme color: exactly 8 hexadecimal digits `AARRGGBB`, as Kotlin writes them (`%08X`). Kotlin
/// reads a shorter value as transparent and keeps the last 8 digits of a longer one; both are refused as ambiguous.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub(crate) struct Color(String);

impl<'de> Deserialize<'de> for Color {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        if value.len() == 8 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            Ok(Self(value.to_ascii_uppercase()))
        } else {
            // Never echoes the value: the file may have been edited by hand.
            Err(D::Error::custom(
                "a theme color must be 8 hexadecimal digits AARRGGBB",
            ))
        }
    }
}

fn graph_colors<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<Color>>, D::Error> {
    let colors = Option::<Vec<Color>>::deserialize(deserializer)?;
    if colors
        .as_ref()
        .is_some_and(|colors| colors.len() > MAX_GRAPH_COLORS)
    {
        return Err(D::Error::custom(format!(
            "graphColors has more than {MAX_GRAPH_COLORS} colors"
        )));
    }
    Ok(colors)
}

/// The Kotlin GitMiro custom theme (`ColorsScheme.kt`), with its key names, so the same JSON works in both apps. The
/// page validates the pasted text with readable messages (`src/theme.ts`); this type checks it again at the trust
/// boundary (IPC and file). Unknown keys are refused, where Kotlin ignores them.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CustomTheme {
    primary: Color,
    primary_variant: Color,
    on_primary: Color,
    secondary: Color,
    on_secondary: Color,
    on_background: Color,
    on_background_secondary: Color,
    error: Color,
    on_error: Color,
    background: Color,
    background_selected: Color,
    surface: Color,
    secondary_surface: Color,
    tertiary_surface: Color,
    add_file: Color,
    deleted_file: Color,
    modified_file: Color,
    conflicting_file: Color,
    dialog_overlay: Color,
    normal_scrollbar: Color,
    hover_scrollbar: Color,
    diff_line_added: Color,
    diff_content_added: Color,
    diff_line_removed: Color,
    diff_content_removed: Color,
    diff_keyword: Color,
    diff_annotation: Color,
    diff_comment: Color,
    is_light: bool,
    /// Optional, as in Kotlin; absent or empty means the default graph colors.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "graph_colors"
    )]
    graph_colors: Option<Vec<Color>>,
}

/// The space around the rows of the lists.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LinesHeight {
    Spaced,
    Compact,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AvatarProvider {
    Gravatar,
    None,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProxyType {
    Http,
    Socks,
}

/// Text for one line: a path, a name, a format.
fn line<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let text = String::deserialize(deserializer)?;
    if text.len() > MAX_TEXT_BYTES || text.chars().any(char::is_control) {
        return Err(D::Error::custom("a text is too long or not on one line"));
    }
    Ok(text)
}

/// A host name or an address, without anything else of a URL.
fn host<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let host = line(deserializer)?;
    let plain = |c: char| c.is_alphanumeric() || "-._:[]".contains(c);
    if host.is_empty()
        || host.chars().all(plain) && tauri::Url::parse(&format!("http://{host}:1")).is_ok()
    {
        return Ok(host);
    }
    Err(D::Error::custom("the host name of the proxy is not valid"))
}

/// In percent, as the page offers it.
fn scale<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u16, D::Error> {
    let scale = u16::deserialize(deserializer)?;
    if (75..=300).contains(&scale) && scale % 25 == 0 {
        return Ok(scale);
    }
    Err(D::Error::custom("the scale must be 75 to 300, by 25"))
}

/// Every field is required: the page must send the whole set (no partial update). A file may lack some (`read_fields`).
/// Named as in the Kotlin GitMiro when they mean the same thing. No secret: the password of the proxy is asked for when
/// Git needs it (`credentials.rs`).
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Settings {
    pub(crate) theme: Theme,
    /// The last saved custom theme, `null` until one is saved. Kept when another theme is chosen, so Custom can be
    /// picked again. `Option::deserialize` makes the key required (serde would default a missing `Option` to `None`).
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) custom_theme: Option<Box<CustomTheme>>, // boxed: 28 colors would make every `Settings` large
    #[serde(deserialize_with = "scale")]
    pub(crate) scale_ui: u16,
    pub(crate) lines_height: LinesHeight,
    pub(crate) avatar_provider: AvatarProvider,
    /// The unstaged changes come first.
    pub(crate) swap_status_panes: bool,
    /// One label in the history for a branch and the remote one that it follows, on the same commit.
    pub(crate) merge_tracked_branches_in_log: bool,
    /// The system decides, not the three that follow.
    pub(crate) date_format_use_default: bool,
    /// A Java date pattern: the page reads it (`src/dates.ts`).
    #[serde(deserialize_with = "line")]
    pub(crate) date_format_custom_format: String,
    pub(crate) date_format_is_24h: bool,
    /// Today and Yesterday.
    pub(crate) date_format_use_relative: bool,
    /// Where the clone dialog starts; empty for nowhere.
    #[serde(deserialize_with = "line")]
    pub(crate) clone_default_directory: String,
    // How a merge, a pull and a force push are done.
    pub(crate) fast_forward_merge: bool,
    pub(crate) auto_stash_on_merge: bool,
    pub(crate) pull_with_rebase: bool,
    pub(crate) push_with_lease: bool,
    /// `false`: the configuration of Git decides.
    pub(crate) use_proxy: bool,
    pub(crate) proxy_type: ProxyType,
    #[serde(deserialize_with = "host")]
    pub(crate) proxy_host_name: String,
    pub(crate) proxy_port_number: NonZeroU16,
    pub(crate) proxy_use_auth: bool,
    #[serde(deserialize_with = "line")]
    pub(crate) proxy_host_user: String,
    /// `true`: the configuration of Git decides, which verifies unless it says otherwise.
    pub(crate) verify_ssl: bool,
    pub(crate) cache_credentials_in_memory: bool,
    /// A path or the name of a program; empty for the terminal of the system.
    #[serde(deserialize_with = "line")]
    pub(crate) terminal_path: String,
}

/// Those of the Kotlin GitMiro (`SettingsDefaults.kt`, `DataStoreAppSettingsRepository.kt`).
impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: Theme::System,
            custom_theme: None,
            scale_ui: 100,
            lines_height: LinesHeight::Spaced,
            avatar_provider: AvatarProvider::Gravatar,
            swap_status_panes: false,
            merge_tracked_branches_in_log: true,
            date_format_use_default: true,
            date_format_custom_format: "dd MMM yyyy".to_owned(),
            date_format_is_24h: true,
            date_format_use_relative: true,
            clone_default_directory: String::new(),
            fast_forward_merge: true,
            auto_stash_on_merge: true,
            pull_with_rebase: false,
            push_with_lease: true,
            use_proxy: false,
            proxy_type: ProxyType::Http,
            proxy_host_name: String::new(),
            proxy_port_number: const { NonZeroU16::new(80).unwrap() },
            proxy_use_auth: false,
            proxy_host_user: String::new(),
            verify_ssl: true,
            cache_credentials_in_memory: true,
            terminal_path: String::new(),
        }
    }
}

impl Settings {
    /// What no field can tell alone.
    fn check(&self) -> Result<(), &'static str> {
        if self.theme == Theme::Custom && self.custom_theme.is_none() {
            return Err("the custom theme is selected but missing");
        }
        if self.use_proxy && self.proxy_host_name.is_empty() {
            return Err("the proxy has no host name");
        }
        Ok(())
    }
}

/// The settings in use, for the commands of the backend: `None` until they are loaded.
static CURRENT: Mutex<Option<Settings>> = Mutex::new(None);

pub(crate) fn current() -> Settings {
    #[cfg(not(test))]
    let settings = CURRENT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone();
    // Each test has its own: they run at the same time.
    #[cfg(test)]
    let settings = tests::CURRENT.with_borrow(Clone::clone);
    settings.unwrap_or_default()
}

pub(crate) fn set_current(settings: Settings) {
    *CURRENT.lock().unwrap_or_else(PoisonError::into_inner) = Some(settings);
}

#[derive(Debug, Serialize)]
pub(crate) struct LoadedSettings {
    pub(crate) settings: Settings,
    /// Why the defaults are shown instead of the saved settings, for the page to tell the user.
    pub(crate) notice: Option<String>,
    /// The language and region whose formats Windows uses, which may not be those of its windows; elsewhere, the WebView knows.
    region: Option<String>,
}

impl LoadedSettings {
    fn new(settings: Settings, notice: Option<String>) -> Self {
        Self {
            settings,
            notice,
            region: region(),
        }
    }

    pub(crate) fn defaults(reason: String) -> Self {
        let notice = format!("{reason}. Default settings are used and will not be saved.");
        Self::new(Settings::default(), Some(notice))
    }
}

#[cfg(windows)]
fn region() -> Option<String> {
    use windows_sys::Win32::Globalization::GetUserDefaultLocaleName;
    let mut name = [0; 85]; // LOCALE_NAME_MAX_LENGTH
    // SAFETY: the size is that of the text, which is only read when the call succeeds: its length then, with the final zero.
    let length = unsafe { GetUserDefaultLocaleName(name.as_mut_ptr(), name.len() as i32) };
    let name =
        String::from_utf16(name.get(..usize::try_from(length).ok()?.checked_sub(1)?)?).ok()?;
    // What follows is a way to sort: `es-ES_tradnl`.
    name.split('_').next().map(str::to_owned)
}

#[cfg(not(windows))]
fn region() -> Option<String> {
    None
}

enum Stored {
    Missing,
    Valid(Settings),
    /// All or some of it cannot be used: what can be, and why. Safe to keep aside and replace.
    Invalid(Settings, String),
    /// Written by a newer GitMiro, or unreadable: never replaced.
    Locked(String),
}

/// What can be used of a file, over the defaults, and the names of what cannot: a value edited by hand costs this value
/// only. In the order of the names: `theme` comes after the `custom_theme` it needs, `use_proxy` after its host.
fn read_fields(file: BTreeMap<String, Value>) -> (Settings, Vec<String>) {
    let mut settings = Settings::default();
    let mut refused = Vec::new();
    for (name, value) in file {
        let mut tried = serde_json::to_value(&settings).expect("settings are plain data");
        let known = tried.get(&name).is_some();
        tried[&name] = value;
        match serde_json::from_value::<Settings>(tried) {
            Ok(read) if read.check().is_ok() => settings = read,
            _ if known => refused.push(name),
            _ => refused.push("[unknown name]".to_owned()), // the file could hold anything
        }
    }
    (settings, refused)
}

fn read_stored(path: &Path) -> Stored {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Stored::Missing,
        Err(error) => {
            return Stored::Locked(format!(
                "Could not read {}: {}",
                path.display(),
                error.kind()
            ));
        }
    };
    let file = path.display();
    let mut fields: BTreeMap<String, Value> = match serde_json::from_slice(&bytes) {
        Ok(fields) => fields,
        // Messages name a position or a setting, never the content: a hand-edited file could hold anything.
        Err(error) => {
            return Stored::Invalid(
                Settings::default(),
                format!(
                    "{file} is not valid (line {}, column {})",
                    error.line(),
                    error.column()
                ),
            );
        }
    };
    match fields
        .remove("version")
        .and_then(|version| version.as_u64())
    {
        Some(1..=CURRENT_VERSION) => (),
        Some(version) if version > CURRENT_VERSION => {
            return Stored::Locked(format!(
                "{file} was written by a newer GitMiro (settings version {version})"
            ));
        }
        _ => {
            return Stored::Invalid(
                Settings::default(),
                format!("{file} has no supported settings version"),
            );
        }
    }
    fields.remove("push_mode");
    let (settings, refused) = read_fields(fields);
    if refused.is_empty() {
        Stored::Valid(settings)
    } else {
        let refused = refused.join(", ");
        Stored::Invalid(
            settings,
            format!("{file} has settings that GitMiro cannot use: {refused}"),
        )
    }
}

pub(crate) fn load(dir: &Path) -> LoadedSettings {
    match read_stored(&dir.join(FILE_NAME)) {
        Stored::Missing => {
            let (settings, refused) = read_fields(before());
            let refused = refused.join(", ");
            let notice =
                format!("The previous GitMiro has settings that this one cannot use: {refused}");
            LoadedSettings::new(settings, (!refused.is_empty()).then_some(notice))
        }
        Stored::Valid(settings) => LoadedSettings::new(settings, None),
        Stored::Invalid(settings, reason) => LoadedSettings::new(
            settings,
            Some(format!(
                "{reason}. The defaults are used instead; the file is kept under another name on the next save."
            )),
        ),
        Stored::Locked(reason) => LoadedSettings::defaults(reason),
    }
}

/// The settings of the Kotlin GitMiro that this one has too.
fn before() -> BTreeMap<String, Value> {
    #[cfg(windows)]
    let mut settings = crate::kotlin_app::settings();
    #[cfg(not(windows))]
    let mut settings = BTreeMap::new();
    let known = serde_json::to_value(Settings::default()).expect("settings are plain data");
    settings.retain(|name: &String, _| known.get(name).is_some());
    settings
}

pub(crate) fn save(dir: &Path, settings: &Settings) -> Result<(), String> {
    settings
        .check()
        .map_err(|reason| format!("{reason}; settings were not saved"))?;
    let _guard = SAVE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let path = dir.join(FILE_NAME);
    match read_stored(&path) {
        Stored::Locked(reason) => return Err(format!("{reason}; settings were not saved")),
        Stored::Invalid(..) => keep_aside(&path)?,
        Stored::Missing | Stored::Valid(_) => {}
    }
    let mut value = serde_json::to_value(settings).map_err(|error| error.to_string())?;
    value["version"] = CURRENT_VERSION.into();
    let mut bytes = serde_json::to_vec_pretty(&value).map_err(|error| error.to_string())?;
    bytes.push(b'\n');

    let failed = |error: io::Error| {
        format!(
            "Could not save settings to {}: {}",
            path.display(),
            error.kind()
        )
    };
    fs::create_dir_all(dir).map_err(failed)?;
    let temp = dir.join(temp_file_name());
    let written = (|| {
        let mut file = fs::File::create(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, &path) // replaces the old file in one step on the same volume
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written.map_err(failed)
}

/// Renames an invalid settings file to `settings.invalid-<unix seconds>.json` so a save does not destroy it.
fn keep_aside(path: &Path) -> Result<(), String> {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    let mut kept: PathBuf = path.with_file_name(format!("settings.invalid-{seconds}.json"));
    let mut suffix = 1;
    while kept.exists() {
        kept = path.with_file_name(format!("settings.invalid-{seconds}-{suffix}.json"));
        suffix += 1;
    }
    fs::rename(path, &kept).map_err(|error| {
        format!(
            "Could not keep the invalid {} aside: {}; settings were not saved",
            path.display(),
            error.kind()
        )
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::{
        CURRENT_VERSION, CustomTheme, FILE_NAME, LinesHeight, ProxyType, Settings, Theme, load,
        save, temp_file_name,
    };
    use crate::test_dirs::TempDir;
    use serde_json::{Value, json};
    use std::{cell::RefCell, fs};

    thread_local! {
        /// The settings that the commands of this test use.
        pub(crate) static CURRENT: RefCell<Option<Settings>> = const { RefCell::new(None) };
    }

    fn dark() -> Settings {
        Settings {
            theme: Theme::Dark,
            ..Settings::default()
        }
    }

    /// The default settings, as the page gets them, with this one changed.
    fn page_with(name: &str, value: Value) -> Value {
        let mut settings = serde_json::to_value(Settings::default()).unwrap();
        settings[name] = value;
        settings
    }

    /// The example of the Kotlin GitMiro README at v1.0.8 (`55969783`), with its 9-digit `onPrimary` typo fixed.
    fn kotlin_readme_theme() -> Value {
        json!({
            "primary": "FF456b00", "primaryVariant": "FF456b00", "onPrimary": "FFFFFFFF", "secondary": "FF9c27b0",
            "onBackground": "FF141f00", "onBackgroundSecondary": "FF595858", "error": "FFc93838", "onError": "FFFFFFFF",
            "background": "FFe7f2d3", "backgroundSelected": "C0cee1f2", "surface": "FFc5f078",
            "secondarySurface": "FFedeef2", "tertiarySurface": "FFF4F6FA", "addFile": "FF32A852",
            "deletedFile": "FFc93838", "modifiedFile": "FF0070D8", "conflictingFile": "FFFFB638",
            "dialogOverlay": "AA000000", "normalScrollbar": "FFCCCCCC", "hoverScrollbar": "FF0070D8",
            "diffLineAdded": "FF0070D8", "diffLineRemoved": "FF0070D8", "onSecondary": "FF000000",
            "diffContentAdded": "FF000000", "diffContentRemoved": "FF000000", "diffKeyword": "FF000000",
            "diffAnnotation": "FF000000", "diffComment": "FF000000", "isLight": true,
            "graphColors": ["FF42A5F5", "FFEF5350", "FF78909C", "FFFF7043", "FF66BB6A", "FFEC407A"]
        })
    }

    fn custom() -> Settings {
        Settings {
            theme: Theme::Custom,
            custom_theme: Some(serde_json::from_value(kotlin_readme_theme()).unwrap()),
            ..Settings::default()
        }
    }

    fn theme_with(key: &str, value: Value) -> Value {
        let mut theme = kotlin_readme_theme();
        theme[key] = value;
        theme
    }

    fn file_names(dir: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn first_launch_gives_defaults_and_writes_nothing() {
        let root = TempDir::new("settings-first");
        let dir = root.0.join("com.isipharm.gitmiro");
        let loaded = load(&dir);
        assert_eq!(loaded.settings, Settings::default());
        assert_eq!(loaded.settings.theme, Theme::System);
        assert!(loaded.notice.is_none());
        assert!(!dir.exists(), "loading must not create the folder");
        // Such as `fr-FR`.
        let region = loaded.region.unwrap_or_default();
        assert_eq!(cfg!(windows), region.len() >= 2, "{region}");
        assert!(!region.contains(['_', '\0']), "{region:?}");
    }

    #[test]
    fn saved_settings_survive_a_restart() {
        let root = TempDir::new("settings-restart");
        let dir = root.0.join("config");
        save(&dir, &dark()).unwrap();
        // A restart is a fresh load from disk: nothing is cached in memory.
        let loaded = load(&dir);
        assert_eq!(loaded.settings, dark());
        assert!(loaded.notice.is_none());
        let text = fs::read_to_string(dir.join(FILE_NAME)).unwrap();
        let json: serde_json::Value = serde_json::from_str(&text).unwrap();
        // The defaults of the Kotlin GitMiro, under its names.
        assert_eq!(
            json,
            json!({
                "version": 4, "theme": "dark", "custom_theme": null, "scale_ui": 100, "lines_height": "spaced",
                "avatar_provider": "gravatar", "swap_status_panes": false, "merge_tracked_branches_in_log": true,
                "date_format_use_default": true, "date_format_custom_format": "dd MMM yyyy",
                "date_format_is_24h": true, "date_format_use_relative": true, "clone_default_directory": "",
                "fast_forward_merge": true, "auto_stash_on_merge": true, "pull_with_rebase": false,
                "push_with_lease": true, "use_proxy": false, "proxy_type": "http", "proxy_host_name": "",
                "proxy_port_number": 80, "proxy_use_auth": false, "proxy_host_user": "", "verify_ssl": true,
                "cache_credentials_in_memory": true, "terminal_path": ""
            })
        );
        assert_eq!(file_names(&dir), [FILE_NAME], "no temporary file left");
    }

    #[test]
    fn a_corrupt_or_truncated_file_gives_defaults_and_is_kept_on_save() {
        for content in [
            "{\"version\":1,\"theme\":\"da",
            "not json hunter2",
            "",
            "{\"version\":1,\"theme\":\"hunter2\"}",
            "{\"version\":2,\"theme\":\"custom\",\"custom_theme\":null}",
            "{\"version\":3,\"hunter2\":true}",
            "{\"theme\":\"dark\"}",
            "{\"version\":0,\"theme\":\"dark\"}",
            "[1]",
        ] {
            let root = TempDir::new("settings-corrupt");
            let dir = &root.0;
            fs::write(dir.join(FILE_NAME), content).unwrap();

            let loaded = load(dir);
            assert_eq!(loaded.settings, Settings::default(), "{content}");
            let notice = loaded.notice.expect(content);
            assert!(
                !notice.contains("hunter2"),
                "notice echoes the file: {notice}"
            );
            assert_eq!(
                fs::read_to_string(dir.join(FILE_NAME)).unwrap(),
                content,
                "loading must not touch the file"
            );

            save(dir, &dark()).unwrap();
            assert_eq!(load(dir).settings, dark());
            let kept: Vec<String> = file_names(dir)
                .into_iter()
                .filter(|name| name.starts_with("settings.invalid-"))
                .collect();
            assert_eq!(kept.len(), 1, "{content}");
            assert_eq!(fs::read_to_string(dir.join(&kept[0])).unwrap(), content);
        }
    }

    /// A value edited by hand, or missing, costs this value only; the file is kept all the same.
    #[test]
    fn what_cannot_be_used_takes_its_default_alone() {
        let root = TempDir::new("settings-partly");
        let dir = &root.0;
        let content = json!({
            "version": 3, "theme": "dark", "custom_theme": { "primary": "hunter2" }, "scale_ui": 110,
            "lines_height": "compact", "proxy_host_name": "hunter2/", "use_proxy": true, "proxy_type": "socks",
            "proxy_port_number": 0, "proxy_host_password": "hunter2", "pull_with_rebase": "yes", "push_with_lease": false
        })
        .to_string();
        fs::write(dir.join(FILE_NAME), &content).unwrap();

        let loaded = load(dir);
        let expected = Settings {
            lines_height: LinesHeight::Compact,
            proxy_type: ProxyType::Socks,
            push_with_lease: false,
            ..dark()
        };
        assert_eq!(loaded.settings, expected);
        let notice = loaded.notice.unwrap();
        let refused = "cannot use: custom_theme, proxy_host_name, [unknown name], proxy_port_number, \
                       pull_with_rebase, scale_ui, use_proxy. The defaults are used";
        assert!(notice.contains(refused), "{notice}");

        save(dir, &loaded.settings).unwrap();
        assert!(load(dir).notice.is_none());
        assert_eq!(load(dir).settings, expected);
        let kept = file_names(dir);
        assert_eq!(kept.len(), 2, "{kept:?}");
        assert_eq!(fs::read_to_string(dir.join(&kept[0])).unwrap(), content);
    }

    #[test]
    fn a_file_from_a_newer_version_is_never_replaced() {
        let root = TempDir::new("settings-newer");
        let dir = &root.0;
        let newer = "{\"version\":5,\"theme\":\"solarized\",\"font\":\"mono\"}";
        fs::write(dir.join(FILE_NAME), newer).unwrap();

        let loaded = load(dir);
        assert_eq!(loaded.settings, Settings::default());
        assert!(loaded.notice.unwrap().contains("newer GitMiro"));
        let error = save(dir, &dark()).unwrap_err();
        assert!(error.contains("not saved"), "{error}");
        assert_eq!(fs::read_to_string(dir.join(FILE_NAME)).unwrap(), newer);
        assert_eq!(file_names(dir), [FILE_NAME]);
    }

    #[test]
    fn an_interrupted_save_leaves_the_previous_settings() {
        let root = TempDir::new("settings-interrupted");
        let dir = &root.0;
        save(dir, &dark()).unwrap();
        // A crash between writing the temporary file and renaming it leaves this behind.
        fs::write(dir.join(temp_file_name()), "{\"version\":1,\"th").unwrap();
        assert_eq!(load(dir).settings, dark());
        assert!(load(dir).notice.is_none());

        let light = Settings {
            theme: Theme::Light,
            ..Settings::default()
        };
        save(dir, &light).unwrap();
        assert_eq!(load(dir).settings, light);
        assert_eq!(file_names(dir), [FILE_NAME]);
    }

    #[test]
    fn a_failed_write_keeps_the_old_file() {
        let root = TempDir::new("settings-failed-write");
        let dir = &root.0;
        save(dir, &dark()).unwrap();
        let before = fs::read(dir.join(FILE_NAME)).unwrap();
        // The temporary file cannot be created: same outcome as a full disk or a denied write.
        fs::create_dir(dir.join(temp_file_name())).unwrap();

        let error = save(dir, &Settings::default()).unwrap_err();
        assert!(error.starts_with("Could not save settings"), "{error}");
        assert_eq!(fs::read(dir.join(FILE_NAME)).unwrap(), before);
        assert_eq!(load(dir).settings, dark());
    }

    #[test]
    fn an_unreadable_file_is_reported_and_never_replaced() {
        let root = TempDir::new("settings-unreadable");
        let dir = &root.0;
        // Reading a directory fails with an error other than NotFound, like a denied read.
        fs::create_dir(dir.join(FILE_NAME)).unwrap();
        fs::write(dir.join(FILE_NAME).join("inside"), "x").unwrap();

        let loaded = load(dir);
        assert_eq!(loaded.settings, Settings::default());
        assert!(loaded.notice.unwrap().starts_with("Could not read"));
        assert!(save(dir, &dark()).is_err());
        assert!(dir.join(FILE_NAME).join("inside").exists());
    }

    #[test]
    fn an_unwritable_config_folder_is_reported() {
        let root = TempDir::new("settings-no-folder");
        // The config folder path is taken by a file, so it cannot be created.
        let dir = root.0.join("com.isipharm.gitmiro");
        fs::write(&dir, "not a folder").unwrap();
        let error = save(&dir, &dark()).unwrap_err();
        // Windows fails creating the folder ("Could not save"), Unix already reading through the file ("Could not
        // read", not a directory); both name the path.
        assert!(error.contains(&*dir.to_string_lossy()), "{error}");
        assert_eq!(fs::read_to_string(&dir).unwrap(), "not a folder");
    }

    #[test]
    fn kotlin_and_gitnuro_folders_are_left_alone() {
        // Fake profile with the Kotlin GitMiro and Gitnuro folders next to the Rust one.
        let root = TempDir::new("settings-isolation");
        let kotlin = root.0.join("gitmiro");
        let gitnuro = root.0.join("gitnuro");
        for (folder, name) in [
            (&kotlin, "user_prefs.preferences_pb"),
            (&gitnuro, "user_prefs.preferences_pb"),
        ] {
            fs::create_dir(folder).unwrap();
            fs::write(folder.join(name), b"\x0a\x05theme").unwrap();
        }
        let dir = root.0.join("com.isipharm.gitmiro");
        save(&dir, &dark()).unwrap();
        assert_eq!(load(&dir).settings, dark());

        for folder in [&kotlin, &gitnuro] {
            assert_eq!(file_names(folder), ["user_prefs.preferences_pb"]);
            assert_eq!(
                fs::read(folder.join("user_prefs.preferences_pb")).unwrap(),
                b"\x0a\x05theme"
            );
        }
        assert_eq!(file_names(&dir), [FILE_NAME]);
    }

    #[test]
    fn the_page_must_send_a_complete_known_settings_object() {
        for (name, value) in [
            ("theme", json!("light")),
            ("scale_ui", json!(75)),
            ("scale_ui", json!(300)),
            ("date_format_custom_format", json!("d MMMM 'de' yyyy")),
            ("clone_default_directory", json!("D:\\dépôts & co")),
            ("proxy_host_name", json!("proxy-1.example.com")),
            ("proxy_host_name", json!("192.0.2.7")),
            ("proxy_host_name", json!("[2001:db8::7]")),
            ("proxy_port_number", json!(65535)),
        ] {
            let page = page_with(name, value);
            let settings: Settings = serde_json::from_value(page.clone()).unwrap();
            assert_eq!(serde_json::to_value(settings).unwrap(), page);
        }
        for (name, value) in [
            ("theme", json!("solarized")),
            ("proxy_host_password", json!("x")),
            ("scale_ui", json!(50)),
            ("scale_ui", json!(110)),
            ("scale_ui", json!(325)),
            ("date_format_custom_format", json!("dd\nMM")),
            ("terminal_path", json!("C:\\a\0b")),
            ("terminal_path", json!("x".repeat(4097))),
            ("proxy_host_name", json!("http://proxy")),
            ("proxy_host_name", json!("proxy:3128")),
            ("proxy_host_name", json!("me:secret@proxy")),
            ("proxy_host_name", json!("proxy/path")),
            ("proxy_host_name", json!("proxy name")),
            ("proxy_host_name", json!("2001:db8::7")),
            ("proxy_port_number", json!(0)),
            ("proxy_port_number", json!(65536)),
            ("proxy_type", json!("ftp")),
        ] {
            let page = page_with(name, value);
            assert!(
                serde_json::from_value::<Settings>(page.clone()).is_err(),
                "{name}: {}",
                page[name]
            );
        }
        for name in ["theme", "custom_theme", "terminal_path"] {
            let mut page = page_with(name, Value::Null);
            page.as_object_mut().unwrap().remove(name);
            assert!(serde_json::from_value::<Settings>(page).is_err(), "{name}");
        }
    }

    #[test]
    fn an_older_file_keeps_its_theme_and_is_migrated_on_the_next_save() {
        for (version, name, theme) in [
            ("1", "system", Theme::System),
            ("1", "light", Theme::Light),
            ("1", "dark", Theme::Dark),
            ("2", "dark_blue", Theme::DarkBlue),
            ("3,\n  \"push_mode\": \"normal\"", "light", Theme::Light),
        ] {
            let root = TempDir::new("settings-older");
            let dir = &root.0;
            let content = format!("{{\n  \"theme\": \"{name}\",\n  \"version\": {version}\n}}\n");
            fs::write(dir.join(FILE_NAME), &content).unwrap();

            let expected = Settings {
                theme,
                ..Settings::default()
            };
            for _ in 0..2 {
                let loaded = load(dir);
                assert_eq!(loaded.settings, expected, "{name}");
                assert!(loaded.notice.is_none(), "{name}");
            }
            assert_eq!(
                fs::read_to_string(dir.join(FILE_NAME)).unwrap(),
                content,
                "loading must not migrate the file"
            );

            // Saving what was loaded writes the version of today, and a second save gives the same bytes (idempotent).
            save(dir, &load(dir).settings).unwrap();
            let migrated = fs::read(dir.join(FILE_NAME)).unwrap();
            let json: Value = serde_json::from_slice(&migrated).unwrap();
            assert_eq!(
                [&json["version"], &json["theme"]],
                [&json!(CURRENT_VERSION), &json!(name)]
            );
            save(dir, &load(dir).settings).unwrap();
            assert_eq!(fs::read(dir.join(FILE_NAME)).unwrap(), migrated);
            assert_eq!(load(dir).settings, expected);
            assert_eq!(
                file_names(dir),
                [FILE_NAME],
                "a valid older file is not kept aside as invalid"
            );
        }
    }

    #[test]
    fn a_custom_theme_survives_a_restart_with_the_kotlin_keys() {
        let root = TempDir::new("settings-custom");
        let dir = &root.0;
        save(dir, &custom()).unwrap();
        assert_eq!(load(dir).settings, custom());
        let json: Value = serde_json::from_slice(&fs::read(dir.join(FILE_NAME)).unwrap()).unwrap();
        assert_eq!(json["theme"], "custom");
        // The Kotlin key names are kept, so the saved theme can be pasted back into Kotlin GitMiro.
        assert_eq!(json["custom_theme"]["onBackgroundSecondary"], "FF595858");
        assert_eq!(json["custom_theme"]["isLight"], true);
        assert_eq!(json["custom_theme"]["graphColors"][0], "FF42A5F5");
        assert_eq!(
            json["custom_theme"]["primary"], "FF456B00",
            "uppercase, as Kotlin writes"
        );

        // Choosing another theme keeps the custom one for later.
        let dark_blue = Settings {
            theme: Theme::DarkBlue,
            ..custom()
        };
        save(dir, &dark_blue).unwrap();
        assert_eq!(load(dir).settings, dark_blue);
    }

    #[test]
    fn a_custom_theme_without_its_colors_or_a_proxy_without_its_host_is_never_saved() {
        let root = TempDir::new("settings-incomplete");
        let dir = &root.0;
        save(dir, &custom()).unwrap();
        let before = fs::read(dir.join(FILE_NAME)).unwrap();
        for incomplete in [
            Settings {
                theme: Theme::Custom,
                ..Settings::default()
            },
            Settings {
                use_proxy: true,
                ..Settings::default()
            },
        ] {
            let error = save(dir, &incomplete).unwrap_err();
            assert!(error.contains("not saved"), "{error}");
            assert_eq!(fs::read(dir.join(FILE_NAME)).unwrap(), before);
        }
    }

    #[test]
    fn a_custom_theme_must_match_the_kotlin_format_exactly() {
        assert!(serde_json::from_value::<CustomTheme>(kotlin_readme_theme()).is_ok());
        let mut no_graph = kotlin_readme_theme();
        no_graph.as_object_mut().unwrap().remove("graphColors");
        assert!(serde_json::from_value::<CustomTheme>(no_graph).is_ok());
        assert!(
            serde_json::from_value::<CustomTheme>(theme_with("graphColors", json!([]))).is_ok()
        );
        let mut missing = kotlin_readme_theme();
        missing.as_object_mut().unwrap().remove("diffComment");

        for rejected in [
            missing,
            theme_with("onPrimary", json!("FFFFFFFFF")), // the v1.0.8 README typo: 9 digits
            theme_with("primary", json!("456b00")), // no alpha: Kotlin would make it transparent
            theme_with("primary", json!("#FF456b00")),
            theme_with("primary", json!("FF45 6b0")),
            theme_with("primary", json!("FF456b0g")),
            theme_with("primary", json!(4278217472_u64)),
            theme_with("primary", json!("url(x);}")),
            theme_with("isLight", json!("true")),
            theme_with("graphColors", json!(["FF42A5F5", "red"])),
            theme_with("graphColors", json!("FF42A5F5")),
            theme_with("graphColors", json!(vec!["FF42A5F5"; 33])),
            theme_with("background-image", json!("url(https://example.com/x)")),
            theme_with("--ink", json!("FF000000")),
        ] {
            assert!(
                serde_json::from_value::<CustomTheme>(rejected.clone()).is_err(),
                "{rejected}"
            );
        }
        assert!(
            serde_json::from_value::<CustomTheme>(theme_with(
                "graphColors",
                json!(vec!["FF42A5F5"; 32])
            ))
            .is_ok()
        );
    }
}
