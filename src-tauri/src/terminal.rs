//! Issue #70: opens a terminal in the folder of the open repository: the one of the settings, else the one that the Kotlin
//! GitMiro opens on this system. No shell reads anything on the way, and no program is looked for in the repository, which may
//! come from anyone.

use std::{
    io,
    path::{Path, PathBuf},
};

/// The first of these that is installed, when the settings name none.
#[cfg(windows)]
const USUAL: [&str; 1] = ["powershell"];
#[cfg(target_os = "macos")]
const USUAL: [&str; 1] = ["Terminal"];
#[cfg(all(unix, not(target_os = "macos")))]
const USUAL: [&str; 5] = [
    "gnome-terminal",
    "konsole",
    "xfce4-terminal",
    "mate-terminal",
    "qterminal",
];

pub(crate) fn open(chosen: &str, folder: &Path) -> Result<(), String> {
    let chosen = chosen.trim();
    let program = if chosen.is_empty() {
        USUAL.iter().find_map(|name| find(name))
    } else {
        find(chosen)
    };
    let Some(program) = program else {
        return Err(if chosen.is_empty() {
            "No terminal was found: choose one in the settings".to_owned()
        } else {
            format!("'{chosen}' was not found: choose another terminal in the settings")
        });
    };
    start(&program, folder)
        .map_err(|error| format!("Could not start {}: {error}", program.display()))
}

/// A program: its whole path, or its name in a folder of `PATH`. Any other path would start from a folder that the user does
/// not see, maybe that of the repository.
#[cfg(not(target_os = "macos"))]
fn find(program: &str) -> Option<PathBuf> {
    // Not what it leads to: the `wt.exe` of Windows Terminal is an alias that only Windows can follow.
    let exists = |file: &PathBuf| file.symlink_metadata().is_ok_and(|item| !item.is_dir());
    let path = Path::new(program);
    if path.is_absolute() {
        return Some(path.to_owned()).filter(exists);
    }
    if path.components().count() != 1 {
        return None;
    }
    // As a command prompt finds it: `code` may be a script for another shell, next to `code.cmd`.
    let kinds: &[_] = if cfg!(windows) && path.extension().is_none() {
        &[".exe", ".cmd", ".bat"]
    } else {
        &[""]
    };
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|folder| folder.is_absolute())
        .flat_map(|folder| {
            kinds
                .iter()
                .map(move |kind| folder.join(format!("{program}{kind}")))
        })
        .find(exists)
}

/// `open` looks for the application, by its name or its path.
#[cfg(target_os = "macos")]
fn find(application: &str) -> Option<PathBuf> {
    Some(application.into())
}

/// In a console of its own if it needs one. Not with the standard library: it would give the program the input and the output
/// of GitMiro, when it has some, in place of those of this console.
#[cfg(windows)]
fn start(program: &Path, folder: &Path) -> io::Result<()> {
    use std::{ffi::OsString, os::windows::ffi::OsStrExt, ptr::null};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            CREATE_NEW_CONSOLE, CreateProcessW, PROCESS_INFORMATION, STARTF_USESHOWWINDOW,
            STARTUPINFOW,
        },
    };
    let mut line = OsString::from("\"");
    line.push(program); // it exists: no `"` in it
    line.push("\"");
    // Windows Terminal opens in the folder of its profile unless it is told otherwise.
    if program
        .file_stem()
        .is_some_and(|name| name.eq_ignore_ascii_case("wt"))
    {
        line.push(" -d .");
    }
    let wide = |text: &std::ffi::OsStr| text.encode_wide().chain([0]).collect::<Vec<u16>>();
    let (program, mut line, mut folder) = (
        wide(program.as_os_str()),
        wide(&line),
        wide(folder.as_os_str()),
    );
    // Git writes them the other way, and a prompt shows its folder.
    for unit in folder.iter_mut().filter(|unit| **unit == u16::from(b'/')) {
        *unit = u16::from(b'\\');
    }
    // SAFETY: plain data, whose size is given; the texts end with a zero and live until the call returns.
    unsafe {
        let mut startup: STARTUPINFOW = std::mem::zeroed();
        startup.cb = size_of::<STARTUPINFOW>() as u32;
        if cfg!(test) {
            startup.dwFlags = STARTF_USESHOWWINDOW; // hidden, as `wShowWindow` is zero
        }
        let mut process: PROCESS_INFORMATION = std::mem::zeroed();
        let started = CreateProcessW(
            program.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            0, // it inherits no handle
            CREATE_NEW_CONSOLE,
            null(),
            folder.as_ptr(),
            &startup,
            &mut process,
        );
        if started == 0 {
            return Err(io::Error::last_os_error());
        }
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
    Ok(())
}

#[cfg(unix)]
fn start(program: &Path, folder: &Path) -> io::Result<()> {
    let mut command = if cfg!(target_os = "macos") {
        let mut command = std::process::Command::new("/usr/bin/open");
        command.arg("-a").arg(program).arg(folder);
        command
    } else {
        std::process::Command::new(program)
    };
    if crate::reveal::launch(command.current_dir(folder))? {
        Ok(())
    } else {
        Err(io::Error::other("it stopped at once"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dirs::TempDir;
    use std::{
        fs,
        time::{Duration, Instant},
    };

    /// A program that says, in files next to it, where it was started and whether its input is a console: `timeout` refuses
    /// any other.
    #[test]
    fn it_starts_in_the_folder_with_a_console_of_its_own() {
        let root = TempDir::new("gh70-terminal");
        let folder = root.0.join("dépôt & co");
        fs::create_dir(&folder).unwrap();
        let (name, script) = if cfg!(windows) {
            (
                "a terminal.cmd",
                "@\"%SystemRoot%\\System32\\timeout.exe\" /t 0 >nul 2>&1 && echo console>\"%~dp0input\"\r\n@cd>\"%~dp0where\"\r\n@ren \"%~dp0where\" done\r\n",
            )
        } else {
            (
                "a terminal",
                "#!/bin/sh\npwd > \"${0%/*}/where\"\nmv \"${0%/*}/where\" \"${0%/*}/done\"\n",
            )
        };
        let program = root.0.join(name);
        fs::write(&program, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        }
        if cfg!(target_os = "macos") {
            return; // `open` only starts applications
        }

        // As Git writes it.
        let shown = PathBuf::from(folder.to_str().unwrap().replace('\\', "/"));
        open(program.to_str().unwrap(), &shown).unwrap();
        let done = root.0.join("done");
        let end = Instant::now() + Duration::from_secs(60);
        while !done.exists() {
            assert!(Instant::now() < end, "it never started");
            std::thread::sleep(Duration::from_millis(20));
        }
        // The console of the test writes `é` in its own code page.
        let written = fs::read(&done).unwrap();
        let written = String::from_utf8_lossy(&written);
        let written = written.trim_end();
        assert!(
            written.ends_with("t & co") && !written.contains('/') == cfg!(windows),
            "{written}"
        );
        assert_eq!(root.0.join("input").exists(), cfg!(windows));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn only_a_whole_path_or_a_name_on_the_path_is_a_program() {
        let git = find("git").unwrap();
        assert!(git.is_absolute() && git.is_file(), "{}", git.display());
        assert_eq!(find(git.to_str().unwrap()), Some(git));
        if cfg!(windows) {
            let name = |program| find(program)?.file_name()?.to_str().map(str::to_owned);
            assert_eq!(name("git.exe").as_deref(), Some("git.exe"));
            // Next to a script of the same name without `.cmd`.
            assert!(name("npm").is_none_or(|npm| npm == "npm.cmd"));
        }
        assert!(USUAL.iter().any(|name| find(name).is_some()) || cfg!(unix));

        let root = TempDir::new("gh70-program");
        fs::write(root.0.join("planted.exe"), "").unwrap();
        for refused in [
            "planted",
            "planted.exe",
            "./planted.exe",
            "a/planted",
            "..",
            ".",
        ] {
            assert_eq!(find(refused), None, "{refused}");
            let error = open(refused, &root.0).unwrap_err();
            assert_eq!(
                error,
                format!("'{refused}' was not found: choose another terminal in the settings")
            );
        }
        assert_eq!(find(root.0.to_str().unwrap()), None, "a folder");
    }
}
