//! Issue #72: what the Kotlin GitMiro (2.0.5 and before) kept on this computer, so that this one goes on with it: its settings,
//! as long as none are saved here, then its repositories and its views, at the first start of the page. Nothing of it is
//! changed: it can start again as it was. Windows only, as its releases.
//!
//! Its settings are a file of the DataStore library: a protobuf `map<string, Value>`. Its repositories are among the
//! preferences of Java, in the registry.

use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

const RECENT: &str = "last/Opened/Repositories/List";

/// Its settings, under its names. Those that this app has too mean the same (`settings.rs`), but for the scale: there, it was
/// that of the screen and of the user at once. It is a decimal number, which is not read.
pub(crate) fn settings() -> BTreeMap<String, Value> {
    let mut settings = file()
        .and_then(|file| std::fs::read(file).ok())
        .and_then(|bytes| entries(&bytes))
        .unwrap_or_default();
    settings.retain(|name, _| name != "proxy_host_password"); // Git asks for it when it needs it
    for (name, value) in &mut settings {
        match (name.as_str(), &value) {
            ("custom_theme", Value::String(theme)) => {
                *value = serde_json::from_str(theme).unwrap_or_default();
            }
            ("proxy_type", _) => *value = if *value == 2 { "socks" } else { "http" }.into(),
            _ => (),
        }
    }
    // The default of its theme, which it does not write, is not the one of this app.
    if !settings.is_empty() || preference(RECENT).is_some() {
        let theme = settings.entry("theme".to_owned());
        theme.or_insert("dark".into());
    }
    settings
}

/// What the page keeps itself, in the storage of the WebView, under the names and in the forms it uses there.
pub(crate) fn page_storage() -> BTreeMap<&'static str, String> {
    let settings = settings();
    let is = |name: &str, value: Value| settings.get(name) == Some(&value);
    let selected = preference("latest/Repository/Tab/Selected");
    let selected = selected.and_then(|index| index.parse::<usize>().ok());
    [
        (
            "gitmiro.diffLayout",
            json!({
                "split": is("diff_text_view", "split".into()),
                "whole": is("diff_display_full_file", true.into()),
            }),
        ),
        (
            "gitmiro.changedFilesAsTree",
            is("show_changes_as_tree", true.into()).into(),
        ),
        ("gitmiro.recentRepositories", repositories(RECENT).into()),
        (
            "gitmiro.tabs",
            json!({
                "paths": repositories("latest/Repositories/Tabs/Opened"),
                "selected": selected.unwrap_or_default(),
            }),
        ),
    ]
    .map(|(name, value)| (name, value.to_string()))
    .into()
}

fn file() -> Option<PathBuf> {
    if cfg!(test) {
        return None; // that of the user
    }
    #[cfg(debug_assertions)]
    if let Some(data) = std::env::var_os("GITMIRO_DATA_DIR") {
        return Some(PathBuf::from(data).join("kotlin.preferences_pb"));
    }
    let home = PathBuf::from(std::env::var_os("USERPROFILE")?);
    Some(home.join("gitmiro").join("user_prefs.preferences_pb"))
}

/// The names and the values of a `PreferenceMap`, but for the numbers with decimals. `None`: it is none, or it is cut.
fn entries(bytes: &[u8]) -> Option<BTreeMap<String, Value>> {
    let mut entries = BTreeMap::new();
    for (_, entry) in fields(bytes)? {
        let [(1, Field::Bytes(name)), (2, Field::Bytes(value))] = fields(entry.bytes()?)?[..]
        else {
            return None;
        };
        let value = match fields(value)?[..] {
            [(1, Field::Number(number))] => (number != 0).into(),
            [(3, Field::Number(number))] => number.into(),
            [(5, Field::Bytes(text))] => str::from_utf8(text).ok()?.into(),
            _ => continue,
        };
        entries.insert(str::from_utf8(name).ok()?.to_owned(), value);
    }
    Some(entries)
}

#[derive(Clone, Copy)]
enum Field<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}

impl<'a> Field<'a> {
    fn bytes(self) -> Option<&'a [u8]> {
        match self {
            Self::Bytes(bytes) => Some(bytes),
            Self::Number(_) => None,
        }
    }
}

/// The fields of a protobuf message, each with its number.
fn fields(mut message: &[u8]) -> Option<Vec<(u64, Field<'_>)>> {
    let mut fields = Vec::new();
    while !message.is_empty() {
        let tag = number(&mut message)?;
        let size = match tag & 7 {
            0 => {
                fields.push((tag >> 3, Field::Number(number(&mut message)?)));
                continue;
            }
            1 => 8,
            2 => usize::try_from(number(&mut message)?).ok()?,
            5 => 4,
            _ => return None,
        };
        let (bytes, rest) = message.split_at_checked(size)?;
        fields.push((tag >> 3, Field::Bytes(bytes)));
        message = rest;
    }
    Some(fields)
}

/// A number in groups of 7 bits, the lowest first; the last one lacks the high bit.
fn number(message: &mut &[u8]) -> Option<u64> {
    let mut number = 0;
    for shift in (0..64).step_by(7) {
        let (byte, rest) = message.split_first()?;
        *message = rest;
        number |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(number);
        }
    }
    None
}

/// The paths of a list of repositories.
fn repositories(name: &str) -> Vec<String> {
    let list = preference(name).unwrap_or_default();
    let paths: Vec<Option<String>> = serde_json::from_str(&list).unwrap_or_default();
    paths.iter().flatten().map(|path| work_tree(path)).collect()
}

/// The folder of a repository, as Git writes it. A tab may name its Git folder; that of a linked worktree says where this one is.
fn work_tree(path: &str) -> String {
    let mut path = path.replace('\\', "/");
    if path.contains("/.git/worktrees/")
        && let Ok(git_file) = std::fs::read_to_string(format!("{path}/gitdir"))
    {
        let git_file = Path::new(&path).join(git_file.trim()); // it may be relative
        path = git_file.to_string_lossy().replace('\\', "/");
    }
    path.strip_suffix("/.git").unwrap_or(&path).to_owned()
}

/// A preference that the Kotlin GitMiro gave to Java, by the name that it has in the registry.
fn preference(name: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW};
    if cfg!(test) {
        return None; // those of the user
    }
    let key = r"Software\JavaSoft\Prefs\gitmiro/Config".to_owned();
    // The end-to-end tests have their own: nothing of the user. A release does not read it.
    #[cfg(debug_assertions)]
    let key = match std::env::var_os("GITMIRO_DATA_DIR") {
        Some(_) => std::env::var("GITMIRO_KOTLIN_KEY").ok()?,
        None => key,
    };
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
    let mut value = vec![0_u16; 0x10000]; // Java writes 8,192 characters at most, some of them as 6
    let mut size = size_of_val(&value[..]) as u32; // in bytes, with the final zero
    // SAFETY: the two names end with a zero, and `size` is that of `value`.
    let error = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            wide(&key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            value.as_mut_ptr().cast(),
            &mut size,
        )
    };
    let length = (size as usize / 2).checked_sub(1)?;
    (error == 0).then(|| decoded(&String::from_utf16_lossy(&value[..length])))
}

/// The registry does not tell a capital letter: Java writes `/A` for `A`, `//` for `\`, `\` for `/`, and `/u00e9` for `é`.
fn decoded(value: &str) -> String {
    let mut text = Vec::new();
    let mut rest = value.encode_utf16();
    while let Some(unit) = rest.next() {
        text.push(match char::from_u32(unit.into()) {
            Some('\\') => u16::from(b'/'),
            Some('/') => match rest.next().and_then(|unit| char::from_u32(unit.into())) {
                Some('/') => u16::from(b'\\'),
                Some('u') => {
                    let digits: String = char::decode_utf16(rest.by_ref().take(4))
                        .flatten()
                        .collect();
                    u16::from_str_radix(&digits, 16).unwrap_or(0xfffd)
                }
                Some(capital) => capital as u16,
                None => break,
            },
            _ => unit,
        });
    }
    String::from_utf16_lossy(&text)
}

#[cfg(test)]
mod tests {
    use super::{decoded, entries, work_tree};
    use serde_json::json;

    /// A `Value`, as the DataStore library writes it, under its name.
    fn entry(name: &str, value: &[u8]) -> Vec<u8> {
        let part = |field: u8, bytes: &[u8]| {
            let mut size = Vec::new();
            let mut left = bytes.len();
            while left > 0x7f {
                size.push(left as u8 | 0x80);
                left >>= 7;
            }
            size.push(left as u8);
            [&[field << 3 | 2], &size[..], bytes].concat()
        };
        part(1, &[part(1, name.as_bytes()), part(2, value)].concat())
    }

    #[test]
    fn the_settings_of_the_kotlin_app_are_read() {
        let long = "x".repeat(300);
        let text = [&[5 << 3 | 2, 0xac, 0x02], long.as_bytes()].concat();
        let file = [
            entry("theme", b"\x2a\x09dark_blue"),
            entry("verify_ssl", &[1 << 3, 0]),
            entry("use_proxy", &[1 << 3, 1]),
            entry("proxy_port_number", &[3 << 3, 0x90, 0x3f]),
            entry("scale_ui", &[2 << 3 | 5, 0, 0, 0xc0, 0x3f]),
            entry("clone_default_directory", &text),
        ]
        .concat();
        assert_eq!(
            json!(entries(&file).unwrap()),
            json!({
                "theme": "dark_blue", "verify_ssl": false, "use_proxy": true, "proxy_port_number": 8080,
                "clone_default_directory": long,
            })
        );
        // Cut, or another file.
        for bytes in [
            &file[..file.len() - 1],
            b"{\"theme\": \"dark\"}",
            &[0xff; 32],
        ] {
            assert!(entries(bytes).is_none());
        }
    }

    #[test]
    fn a_tab_on_a_git_folder_opens_its_work_tree() {
        assert_eq!(work_tree(r"D:\one"), "D:/one");
        assert_eq!(work_tree(r"D:\one\.git"), "D:/one");
        let folder = std::env::temp_dir().join(format!("gitmiro-kotlin-{}", uuid::Uuid::new_v4()));
        let linked = folder.join(".git").join("worktrees").join("linked");
        std::fs::create_dir_all(&linked).unwrap();
        for git_file in ["D:/one/.claude/worktrees/linked/.git\n", "../linked/.git\n"] {
            std::fs::write(linked.join("gitdir"), git_file).unwrap();
            let found = work_tree(linked.to_str().unwrap());
            assert!(
                found.ends_with(git_file.trim_end_matches("/.git\n")),
                "{found}"
            );
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_preference_of_java_is_decoded() {
        // `["D:\\WS\\Été/uA","\ud83d\ude00"]`
        let written = r#"["/D://///W/S/////u00c9t/u00e9\u/A","/ud83d/ude00"]"#;
        assert_eq!(decoded(written), "[\"D:\\\\WS\\\\Été/uA\",\"😀\"]");
        assert_eq!(decoded("cut/"), "cut");
        assert_eq!(decoded("/u00"), "\0");
    }
}
