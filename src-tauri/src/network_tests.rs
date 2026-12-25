use super::*;
use std::num::NonZeroU16;

/// The settings of a proxy, in use for this test alone.
pub(crate) fn proxied(kind: ProxyType, host: &str, port: u16, login: Option<&str>) -> Settings {
    let settings = Settings {
        use_proxy: true,
        proxy_type: kind,
        proxy_host_name: host.to_owned(),
        proxy_port_number: NonZeroU16::new(port).unwrap(),
        proxy_use_auth: login.is_some(),
        proxy_host_user: login.unwrap_or_default().to_owned(),
        ..Settings::default()
    };
    settings::tests::CURRENT.set(Some(settings.clone()));
    settings
}

/// `http.proxy`, as Git reads it with this configuration.
#[test]
fn git_gets_the_proxy_of_the_settings() {
    for (kind, host, login, address, value) in [
        (
            ProxyType::Http,
            "proxy",
            None,
            "http://proxy:80",
            "http://proxy:80",
        ),
        (
            ProxyType::Socks,
            "192.0.2.7",
            None,
            "socks5h://192.0.2.7:80",
            "socks5h://192.0.2.7:80",
        ),
        (
            ProxyType::Http,
            "[2001:db8::7]",
            Some("me"),
            "http://[2001:db8::7]:80",
            "http://me@[2001:db8::7]:80",
        ),
        // Nothing of a login can change where the proxy is.
        (
            ProxyType::Http,
            "proxy",
            Some("CORP\\me@evil:x/é"),
            "http://proxy:80",
            "http://CORP%5Cme%40evil%3Ax%2F%C3%A9@proxy:80",
        ),
        // Without a login, both are asked for.
        (
            ProxyType::Http,
            "proxy",
            Some(""),
            "http://proxy:80",
            "http://@proxy:80",
        ),
        // Not an `o`: a name that only looks like another one shows.
        (
            ProxyType::Http,
            "pr\u{43e}xy.example",
            None,
            "http://xn--prxy-65d.example:80",
            "http://xn--prxy-65d.example:80",
        ),
    ] {
        let settings = proxied(kind, host, 80, login);
        assert_eq!(
            proxy(&settings),
            Some((address.to_owned(), value.to_owned())),
            "{host}"
        );
        let mut command = crate::git_command();
        apply(&mut command);
        let read = command
            .args(["config", "--get-regexp", "^http.(proxy|sslverify)$"])
            .output()
            .unwrap();
        assert!(
            crate::stdout_text(&read)
                .lines()
                .any(|line| line == format!("http.proxy {value}")),
            "{}",
            crate::stdout_text(&read)
        );
    }
}

/// Without a proxy, and with the servers verified, Git is as the user configured it.
#[test]
fn nothing_is_added_when_the_settings_ask_for_nothing() {
    let unused = Settings {
        use_proxy: false,
        ..proxied(ProxyType::Http, "proxy", 80, None)
    };
    assert_eq!(proxy(&unused), None);
    for (settings, added) in [
        (Settings::default(), 0),
        (unused, 0),
        (
            Settings {
                verify_ssl: false,
                ..Settings::default()
            },
            4,
        ),
    ] {
        settings::tests::CURRENT.set(Some(settings));
        let mut command = Command::new("git");
        apply(&mut command);
        assert_eq!(command.get_envs().count(), added);
    }
}
