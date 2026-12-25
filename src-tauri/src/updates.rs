//! Issue #72: a newer GitMiro. `latest.json` names the last release, for this app as for the Kotlin one: GitHub accepts too few
//! requests to be asked every few minutes. What changed and the installer are on GitHub.
//!
//! `curl` makes the requests: Windows and macOS come with it, and it checks the servers with the certificates of the system.

use crate::{Collect, Stop, collect_output, network, reveal, settings, succeeded};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

const LATEST: &str =
    "https://leodevresources.blob.core.windows.net/public-ressources/GitMiro/latest.json";
const NOTES: &str = "https://api.github.com/repos/Isipharm/GitMiro/releases?per_page=30";
const RELEASES: &str = "https://github.com/Isipharm/GitMiro/releases";

/// The version of the last release, when it is newer than the one that runs.
pub(crate) fn check() -> Result<Option<String>, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Latest {
        app_version: String,
    }
    let latest = address(LATEST).map(|address| read::<Latest>(&address));
    let latest = latest.transpose()?.map(|latest| latest.app_version);
    Ok(latest.filter(|version| is_newer(version)))
}

/// A release as GitHub gives it: `body` says what changed, in Markdown.
#[derive(Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Release {
    tag_name: String,
    body: Option<String>,
    #[serde(skip_serializing)]
    draft: bool,
    #[serde(skip_serializing)]
    prerelease: bool,
}

/// The releases since this one, the last one first.
pub(crate) fn changes() -> Result<Vec<Release>, String> {
    let mut releases: Vec<Release> = match address(NOTES) {
        Some(address) => read(&address)?,
        None => Vec::new(),
    };
    releases.retain(|release| {
        let newer = release.tag_name.strip_prefix('v').is_some_and(is_newer);
        newer && !release.draft && !release.prerelease
    });
    Ok(releases)
}

/// Shows the page of this release in the browser.
pub(crate) fn show(version: &str) -> Result<(), String> {
    numbers(version).ok_or("This is not a version of GitMiro")?;
    let browser = if cfg!(windows) {
        "explorer.exe"
    } else if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    };
    let page = format!("{RELEASES}/tag/v{version}");
    match reveal::launch(Command::new(browser).arg(&page)) {
        Ok(true) => Ok(()),
        _ => Err(format!("Could not open {page}")),
    }
}

/// Downloads the installer of this version and starts it. It shows how far it is, and starts GitMiro again once it has replaced
/// it. The caller closes GitMiro, unless it `is_busy`: then nothing starts.
#[cfg(windows)]
pub(crate) fn install(version: &str, is_busy: &dyn Fn() -> bool) -> Result<(), String> {
    const BUSY: &str =
        "GitMiro is still working on a repository: install the update once it is done";
    if !is_newer(version) {
        return Err("This version is not newer than the one that runs".to_owned());
    }
    if is_busy() {
        return Err(BUSY.to_owned());
    }
    let name = format!("GitMiro_Windows_Installer_{version}.exe");
    let installer = address(&format!("{RELEASES}/download/v{version}/{name}"))
        .ok_or("A version made by a developer is not updated")?;
    // A new folder: nothing that is there already is started, nor loaded by the installer.
    let folder = std::env::temp_dir().join(format!("gitmiro-update-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&folder)
        .map_err(|error| format!("Could not create {}: {error}", folder.display()))?;
    let file = folder.join(name);
    curl(&installer, &file)
        .and_then(|_| {
            if is_busy() {
                return Err(BUSY.to_owned()); // since the download started
            }
            let mut start = Command::new(&file);
            start.args(["/SILENT", "/SP-"]).current_dir(&folder);
            start
                .spawn()
                .map_err(|error| format!("Could not start the installer: {error}"))
        })
        .map(drop)
        .inspect_err(|_| {
            let _ = fs::remove_dir_all(&folder);
        })
}

/// `1.2.3`, and nothing else: it goes into addresses and into the name of a file.
fn numbers(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.split('.').map(|part| part.parse().ok());
    let numbers = [parts.next()??, parts.next()??, parts.next()??];
    let [major, minor, patch] = numbers;
    (format!("{major}.{minor}.{patch}") == version).then_some(numbers)
}

fn is_newer(version: &str) -> bool {
    numbers(version) > numbers(env!("CARGO_PKG_VERSION"))
}

/// Where to ask for `url`. The end-to-end tests have a server of their own, which a release does not read, and nothing replaces
/// a version made by a developer.
fn address(url: &str) -> Option<String> {
    #[cfg(debug_assertions)]
    {
        let server = std::env::var("GITMIRO_UPDATE_SERVER").ok()?;
        let path = url.split_once("://")?.1.split_once('/')?.1;
        Some(format!("{server}/{path}"))
    }
    #[cfg(not(debug_assertions))]
    Some(url.to_owned())
}

fn read<T: DeserializeOwned>(address: &str) -> Result<T, String> {
    let answer = curl(address, Path::new("-"))?;
    serde_json::from_slice(&answer).map_err(|_| format!("{address} did not answer as expected"))
}

/// What is at `address`, written to `output`; `-`: returned.
fn curl(address: &str, output: &Path) -> Result<Vec<u8>, String> {
    // Not one that is found elsewhere first.
    #[cfg(windows)]
    let program = Path::new(&std::env::var_os("SystemRoot").unwrap_or_else(|| "C:/Windows".into()))
        .join("System32")
        .join("curl.exe");
    #[cfg(not(windows))]
    let program = "curl";
    let mut command = Command::new(program);
    // No configuration of the user, which could turn the checks off. It stops when nothing comes for 30 seconds.
    command.args([
        "--disable",
        "--silent",
        "--show-error",
        "--fail",
        "--location",
    ]);
    command.args([
        "--connect-timeout",
        "20",
        "--speed-limit",
        "1",
        "--speed-time",
        "30",
    ]);
    command.args([
        "--proto",
        if cfg!(debug_assertions) {
            "=http,https"
        } else {
            "=https"
        },
    ]);
    // Networks that look inside HTTPS often block the lists of revoked certificates.
    command.arg("--ssl-revoke-best-effort");
    // ponytail: a proxy that wants a password refuses; the page of the release is still one click away.
    if let Some((proxy, _)) = network::proxy(&settings::current()) {
        command.args(["--proxy", &proxy]);
    }
    command.arg("--output").arg(output).arg(address);
    command.stdin(Stdio::null());
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    let options = Collect {
        stop: Stop::After(Duration::from_secs(15 * 60)),
        ..Collect::default()
    };
    let started = command.spawn();
    let mut child = started.map_err(|error| format!("Could not start curl: {error}"))?;
    let output = collect_output(&mut child, options).and_then(succeeded)?;
    Ok(output.stdout)
}

#[cfg(test)]
mod tests {
    use super::{is_newer, numbers};

    #[test]
    fn only_a_newer_version_is_offered() {
        assert_eq!(numbers("3.10.2"), Some([3, 10, 2]));
        for other in [
            "",
            "3",
            "3.0",
            "3.0.0.1",
            "3.0.x",
            "+3.0.0",
            "03.0.0",
            "3.0.0-1",
            " 3.0.0",
            "3.0.0/../4.0.0",
            "3.0.99999999999",
        ] {
            assert_eq!(numbers(other), None, "{other}");
            assert!(!is_newer(other), "{other}");
        }
        let running = env!("CARGO_PKG_VERSION");
        let [major, minor, patch] = numbers(running).unwrap();
        // More than the last one of the Kotlin app, which would replace this one.
        assert!([major, minor, patch] > [2, 0, 5]);
        assert!(!is_newer(running) && !is_newer("2.0.5"));
        assert!(is_newer(&format!("{major}.{minor}.{}", patch + 1)));
        assert!(is_newer(&format!("{major}.{}.0", minor + 10)));
    }
}
