fn main() {
    // Stamp the build with the source commit (shown on Home next to the backend version).
    let commit = std::env::var("HIVE_BUILD_COMMIT")
        .ok()
        .filter(|c| !c.is_empty())
        .or_else(|| {
            std::process::Command::new("git")
                .args(["rev-parse", "--short=9", "HEAD"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        });
    println!(
        "cargo:rustc-env=HIVE_BUILD_COMMIT={}",
        commit.unwrap_or_else(|| "dev".into())
    );
    println!("cargo:rerun-if-env-changed=HIVE_BUILD_COMMIT");
    println!("cargo:rerun-if-changed=../.git/HEAD");
    tauri_build::build()
}
