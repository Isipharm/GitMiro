//! Issue #70: the proxy and the SSL verification of the settings, for the commands that may reach a server: all of them go
//! through `credentials::Session::open`. They are added to the configuration of the command, never to that of the user, which
//! still decides the rest: its own proxy when the settings have none, and what it says of one remote or of one URL.
//!
//! `http.proxy` is for HTTP and HTTPS, even when the proxy speaks SOCKS: SSH does not go through it.

use crate::{
    credentials::configure,
    settings::{self, ProxyType, Settings},
};
use std::process::Command;

/// The same for the hook of a push (`push_transport.rs`), which gets the configuration of the user back.
pub(crate) const PROXY: &str = "GITMIRO_PROXY";
pub(crate) const SSL_VERIFY: &str = "GITMIRO_SSL_VERIFY";

/// The proxy of the settings: as Git names it when it asks for its password, then as `http.proxy`, with the login. The
/// password is never there: with `@`, Git knows that it has to ask for one.
pub(crate) fn proxy(settings: &Settings) -> Option<(String, String)> {
    let mut url = tauri::Url::parse(&format!("http://{}", settings.proxy_host_name)).ok()?;
    url.set_username(&settings.proxy_host_user).ok()?; // escaped
    let scheme = match settings.proxy_type {
        ProxyType::Http => "http",
        ProxyType::Socks => "socks5h", // which finds the address of the servers too
    };
    let login = if settings.proxy_use_auth {
        format!("{}@", url.username())
    } else {
        String::new()
    };
    let address = format!("{}:{}", url.host_str()?, settings.proxy_port_number);
    settings.use_proxy.then(|| {
        (
            format!("{scheme}://{address}"),
            format!("{scheme}://{login}{address}"),
        )
    })
}

/// Gives a command, about to start, what the settings say of the network.
pub(crate) fn apply(command: &mut Command) {
    let settings = settings::current();
    if let Some((_, proxy)) = proxy(&settings) {
        configure(command, &[("http.proxy", &proxy)]);
        command.env(PROXY, proxy);
    }
    if !settings.verify_ssl {
        configure(command, &[("http.sslVerify", "false")]);
        command.env(SSL_VERIFY, "false");
    }
}

#[cfg(test)]
#[path = "network_tests.rs"]
pub(crate) mod tests;
