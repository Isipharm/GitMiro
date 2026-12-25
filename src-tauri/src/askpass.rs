//! Issue #67: GitMiro's own executable, when Git, OpenSSH or a signature starts it for a command of the app (`credentials.rs`).
//! It opens no window: it asks the running app, and prints the answer for the program that waits for it.

use crate::credentials::{ADDRESS, Answer, PROGRAM, Question};
use std::{
    env,
    ffi::{OsStr, OsString},
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpStream},
    process::{Command, Output, Stdio},
    thread,
};

/// For the askpass that ssh-keygen starts: the key it signs with, and whether the last passphrase was wrong.
const SIGNING_KEY: &str = "GITMIRO_SIGNING_KEY";
const ASKED_AGAIN: &str = "GITMIRO_ASKED_AGAIN";
pub(crate) const CANCELLED: &str = "Cancelled: no passphrase was given";
/// What Git gives back when it asks again.
const ASKED: &str = "state[]=gitmiro:asked";

/// Does what this process was started for, and returns its exit code. `None`: it is the app that starts.
pub(crate) fn run() -> Option<i32> {
    env::var_os(ADDRESS)?;
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    Some(match &*args.first()?.to_string_lossy() {
        "credential" => credential(args.last().is_some_and(|operation| operation == "erase")),
        option if option.starts_with('-') => sign(&args),
        // In several pieces when it starts with `'`: the SSH of Windows does not quote it then.
        _ => ssh(&args.join(OsStr::new(" ")).to_string_lossy()),
    })
}

/// Asks the app, and waits for the user. `None`: they cancelled, or the app is gone.
fn ask(question: &Question) -> Option<Answer> {
    let address = env::var(ADDRESS).ok()?;
    let (port, token) = address.split_once(':')?;
    let port = port.parse().ok()?;
    let line = format!("{token}{}\n", serde_json::to_string(question).ok()?);
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).ok()?;
    stream.write_all(line.as_bytes()).ok()?;
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).ok()?;
    serde_json::from_slice::<Option<Answer>>(&answer).ok()?
}

/// The last value the user gave to a setting: this program is the one that GitMiro gives.
fn setting(pattern: &str) -> Option<String> {
    let own = env::var(PROGRAM).ok()?;
    let listed = crate::git_command()
        .args(["config", "-z", "--type=path", "--get-regexp", pattern])
        .output()
        .ok()?;
    let listed = String::from_utf8(listed.stdout).ok()?;
    let values = listed.split_terminator('\0').rev();
    let mut values = values.filter_map(|entry| Some(entry.split_once('\n')?.1));
    let value = values.find(|value| *value != own)?;
    Some(value.to_owned()).filter(|value| !value.is_empty())
}

/// A credential helper of Git, called when those of the user had nothing, and when a password was `refused`.
fn credential(refused: bool) -> i32 {
    let mut asked = String::new();
    if io::stdin().read_to_string(&mut asked).is_err() {
        return 0;
    }
    let value = |name: &str| {
        let mut lines = asked.lines();
        lines
            .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
            .filter(|value| !value.is_empty())
    };
    let mut url = format!(
        "{}://{}",
        value("protocol").unwrap_or_default(),
        value("host").unwrap_or_default()
    );
    if let Some(path) = value("path") {
        url = format!("{url}/{path}");
    }
    if refused {
        ask(&Question::Refused { url });
        return 0;
    }
    // Silent, it leaves the question to the askpass that the user has set for Git, whose turn comes next.
    if env::var_os("GIT_ASKPASS").is_some_and(|own| !own.is_empty())
        || setting(r"^core\.askpass$").is_some()
    {
        return 0;
    }
    let has = |line| asked.lines().any(|asked| asked == line);
    let again = has(ASKED);
    let question = Question::Http {
        url,
        username: value("username").map(str::to_owned),
        again,
    };
    let Some(answer) = ask(&question) else {
        println!("quit=1"); // or Git would go on and ask elsewhere
        return 0;
    };
    // Git gives up on the first password that is refused, unless its helper has more to say (Git 2.46 or later): it then asks
    // again within the same command. Once only: it makes three requests at most, the first without a password.
    if !again && has("capability[]=state") {
        println!("capability[]=state\n{ASKED}\ncontinue=1");
    }
    if let Some(username) = answer.username {
        println!("username={username}");
    }
    println!("password={}", answer.secret);
    0
}

/// The askpass of OpenSSH.
fn ssh(question: &str) -> i32 {
    // Only a notice, such as a security key to touch.
    if env::var_os("SSH_ASKPASS_PROMPT").is_some_and(|kind| kind == "none") {
        return 0;
    }
    let question = match env::var(SIGNING_KEY) {
        Ok(key) if question.starts_with("Enter passphrase") => Question::Sign {
            key,
            again: env::var_os(ASKED_AGAIN).is_some(),
        },
        _ => Question::Ssh {
            text: question.to_owned(),
            asker: asker(),
        },
    };
    if let Some(answer) = ask(&question) {
        println!("{}", answer.secret);
        0
    } else {
        eprintln!("{CANCELLED}");
        1
    }
}

/// The OpenSSH that asks.
#[cfg(unix)]
fn asker() -> u32 {
    std::os::unix::process::parent_id()
}

/// The OpenSSH that asks. That of Git for Windows starts its askpass from a copy of itself, another one each time.
#[cfg(windows)]
fn asker() -> u32 {
    use windows_sys::Win32::{Foundation::CloseHandle, System::Diagnostics::ToolHelp::*};
    let mut running = std::collections::HashMap::new();
    // SAFETY: plain data, whose size is given; the snapshot is only used here.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        let mut process: PROCESSENTRY32W = std::mem::zeroed();
        process.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Process32FirstW(snapshot, &mut process);
        while found != 0 {
            let name = process.szExeFile.split(|c| *c == 0).next();
            let name = name.unwrap_or_default().to_vec();
            running.insert(process.th32ProcessID, (process.th32ParentProcessID, name));
            found = Process32NextW(snapshot, &mut process);
        }
        CloseHandle(snapshot);
    }
    let above = |id: &u32| running.get(id).map(|(parent, _)| *parent);
    let name = |id: &u32| running.get(id).map(|(_, name)| name);
    let asker = above(&std::process::id()).unwrap_or(0);
    // At most this many: the identifier of a process that ended may be that of a later one.
    let copies = std::iter::successors(Some(asker), above).take(8);
    let same = copies.take_while(|id| name(id) == name(&asker));
    same.last().unwrap_or(asker)
}

/// In place of the user's gpg or ssh-keygen, which it runs: Git takes this one for them.
fn sign(args: &[OsString]) -> i32 {
    let ssh = args[0] == "-Y";
    let (pattern, usual) = if ssh {
        (r"^gpg\.ssh\.program$", "ssh-keygen")
    } else {
        (r"^gpg\.(openpgp\.)?program$", "gpg")
    };
    let program = setting(pattern).unwrap_or_else(|| usual.to_owned());
    let mut input = Vec::new();
    let _ = io::stdin().read_to_end(&mut input);
    let done = if ssh && args[1] == "sign" {
        sign_with_ssh(&program, args, &input)
    } else if args.iter().any(|arg| arg == "-bsau") {
        sign_with_gpg(&program, args, &input)
    } else {
        start(&program, &[], args, &[], &input) // it verifies a signature
    };
    match done {
        Ok(done) => {
            let _ = io::stdout().write_all(&done.stdout);
            let _ = io::stderr().write_all(&done.stderr);
            done.status.code().unwrap_or(1)
        }
        Err(error) => {
            eprintln!("Could not run {program}: {error}");
            1
        }
    }
}

/// Runs the user's program to its end, hidden.
fn start(
    program: &str,
    options: &[&str],
    args: &[OsString],
    variables: &[(&str, &OsString)],
    input: &[u8],
) -> io::Result<Output> {
    let run = |mut command: Command| {
        command
            .args(options)
            .args(args)
            .envs(variables.iter().copied())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
        let mut child = command.spawn()?;
        let mut stdin = child.stdin.take().expect("piped stdin");
        let input = input.to_vec();
        thread::spawn(move || {
            let _ = stdin.write_all(&input); // it may end without reading everything
        });
        child.wait_with_output()
    };
    let done = run(Command::new(program));
    // A script: Git finds in its first line what runs it, Windows does not.
    if cfg!(windows) && done.is_err() {
        let mut shell = Command::new("sh");
        shell.args(["-c", "exec \"$0\" \"$@\"", program]);
        return run(shell);
    }
    done
}

/// Why gpg could not sign, from its status lines: who failed and the reason, as libgpg-error numbers them.
fn failure(done: &Output) -> Option<(u32, u32)> {
    let text = String::from_utf8_lossy(&done.stderr);
    let number: u32 = text.lines().find_map(|line| {
        let number = line.strip_prefix("[GNUPG:] FAILURE sign ")?;
        number.trim().parse().ok()
    })?;
    Some((number >> 24 & 0x7f, number & 0xffff))
}

const PINENTRY: u32 = 5;
const BAD_PASSPHRASE: u32 = 11;
const TIMEOUT: u32 = 62;
const NO_PIN_ENTRY: u32 = 85;
const BAD_PIN: u32 = 87;
const CANCELED: u32 = 99;
const FULLY_CANCELED: u32 = 198;

/// gpg-agent asks for a passphrase through a pinentry, a program of its own. On Linux and macOS it comes first: it may be a
/// window of the desktop, with its keyring; without a terminal the others fail. On Windows it is always a window with nothing to
/// remember, opened by a process that outlives Git: a command that is stopped would leave it there. The agent keeps the
/// passphrase, as long as the user has told it to.
fn sign_with_gpg(program: &str, args: &[OsString], input: &[u8]) -> io::Result<Output> {
    let silent: &[&str] = if cfg!(windows) {
        &["--pinentry-mode", "error"]
    } else {
        &[]
    };
    let mut done = start(program, silent, args, &[], input)?;
    let mut again = false;
    while match failure(&done) {
        Some((_, reason)) if again => matches!(reason, BAD_PASSPHRASE | BAD_PIN),
        Some((_, NO_PIN_ENTRY)) => true,
        Some((PINENTRY, reason)) => {
            !matches!(reason, BAD_PASSPHRASE | TIMEOUT | CANCELED | FULLY_CANCELED)
        }
        _ => false,
    } {
        let key = args[args.len() - 1].to_string_lossy().into_owned();
        let Some(answer) = ask(&Question::Sign { key, again }) else {
            done.stdout.clear();
            done.stderr = format!("{CANCELLED}\n").into_bytes();
            return Ok(done);
        };
        // The passphrase is the first line of its input, before what it signs.
        let input = [answer.secret.as_bytes(), b"\n", input].concat();
        let given = [
            "--batch",
            "--pinentry-mode",
            "loopback",
            "--passphrase-fd",
            "0",
        ];
        done = start(program, &given, args, &[], &input)?;
        again = true;
    }
    // A program that does not take these options, an agent that does not allow them: as Git would have done.
    if !done.status.success() && (again || !silent.is_empty()) {
        return start(program, &[], args, &[], input);
    }
    Ok(done)
}

/// ssh-keygen asks once, and only then says that the passphrase was wrong: three tries, as when it connects.
fn sign_with_ssh(program: &str, args: &[OsString], input: &[u8]) -> io::Result<Output> {
    let key = args
        .iter()
        .skip_while(|arg| *arg != "-f")
        .nth(1)
        .cloned()
        .unwrap_or_default();
    let again = OsString::from("1");
    let says = |done: &Output, text| String::from_utf8_lossy(&done.stderr).contains(text);
    let mut done = start(program, &[], args, &[(SIGNING_KEY, &key)], input)?;
    for _ in 0..2 {
        if says(&done, CANCELLED) || !says(&done, "incorrect passphrase") {
            break;
        }
        let variables = [(SIGNING_KEY, &key), (ASKED_AGAIN, &again)];
        done = start(program, &[], args, &variables, input)?;
    }
    if says(&done, CANCELLED) {
        done.stderr = format!("{CANCELLED}\n").into_bytes();
    }
    Ok(done)
}
