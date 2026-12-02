// Prevents an extra console window on Windows in release; harmless on Linux.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some("import-key") {
        std::process::exit(hive_linux_lib::cli_import_key());
    }
    // WebKitGTK's DMABUF renderer is flaky on some Wayland/NVIDIA setups. Users
    // can opt out of the workaround with HIVE_KEEP_DMABUF=1.
    if std::env::var_os("HIVE_KEEP_DMABUF").is_none()
        && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
    {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    hive_linux_lib::run()
}
