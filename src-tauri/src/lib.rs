//! Hive 2 for Linux desktops. See `docs/` and DECISIONS.md.

pub mod attachments;
pub mod commands;
pub mod core;
pub mod desktop;
pub mod error;
pub mod hosting;
pub mod keystore;
#[cfg(target_os = "android")]
pub mod keystore_android;
pub mod publisher;
pub mod routines;
pub mod signing;
pub mod state;
pub mod video;

use std::sync::Arc;
use tauri::Manager;

pub fn build_core() -> Arc<core::Core> {
    let paths = state::Paths::discover();
    Arc::new(core::Core::new(
        state::LocalState::load(&paths),
        keystore::Vault::system(),
    ))
}

/// `hive-linux import-key`: read the nsec from the terminal (no echo) so it
/// never passes through the webview. Validates against the server's owner.
pub fn cli_import_key() -> i32 {
    let core = build_core();
    if core.server_url().is_empty() {
        eprintln!(
            "Set the server address in the app's Settings first (or write it to the config file)."
        );
        return 2;
    }
    let runtime = tokio::runtime::Runtime::new().expect("runtime");
    let nsec = match rpassword::prompt_password("nsec (input hidden): ") {
        Ok(v) => zeroize::Zeroizing::new(v),
        Err(e) => {
            eprintln!("Could not read the key: {e}");
            return 1;
        }
    };
    match runtime.block_on(core.signing_save(nsec)) {
        Ok(status) => {
            println!(
                "Signing identity saved to the Secret Service for {}.",
                status.pubkey.unwrap_or_default()
            );
            0
        }
        Err(e) => {
            eprintln!("{}", e.message);
            1
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let core = build_core();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(core.clone())
        .register_asynchronous_uri_scheme_protocol(
            video::SCHEME,
            move |_ctx, request, responder| {
                let core = core.clone();
                tauri::async_runtime::spawn(async move {
                    responder.respond(video::respond(&core, request).await);
                });
            },
        )
        .setup(|app| {
            let core = app.state::<Arc<core::Core>>().inner().clone();
            app.manage(video::start(core)?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::setup_status,
            commands::server_review,
            commands::server_trust_replacement,
            commands::setup_generate,
            commands::setup_import,
            commands::setup_recovery,
            commands::setup_claim,
            commands::setup_pair_owner,
            commands::hosted_request,
            commands::hosted_authorize,
            commands::hosted_add_to_project,
            commands::config_get,
            commands::config_set_server,
            commands::api_triage,
            commands::api_jobs,
            commands::job_enabled,
            commands::api_routines,
            commands::routine_save,
            commands::routine_delete,
            commands::routine_from_card,
            commands::api_thread,
            commands::api_search,
            commands::api_usage,
            commands::api_agent_tiles,
            commands::api_working,
            commands::api_changes,
            commands::api_gx10,
            commands::api_version,
            commands::api_chat_config,
            commands::api_canvas,
            commands::api_reactions,
            commands::api_people,
            commands::agent_restart,
            commands::reaction_add,
            commands::dm_open,
            commands::member_change,
            commands::api_members,
            commands::api_agents,
            commands::api_media,
            commands::media_save,
            commands::drive_video,
            commands::drive_poster,
            commands::triage_action,
            commands::device_status,
            commands::pairing_start,
            commands::pairing_poll,
            commands::unpair_local,
            commands::inbox_cache_key,
            commands::devices_preview,
            commands::devices_list,
            commands::devices_approve,
            commands::devices_set_desktop,
            commands::devices_set_displays,
            commands::devices_revoke,
            commands::displays_list,
            commands::displays_act,
            commands::displays_manage,
            commands::desktop_status,
            commands::desktop_frame,
            commands::desktop_stop,
            commands::desktop_resume,
            commands::desktop_secure_control,
            commands::signing_status,
            commands::signing_save,
            commands::signing_remove,
            commands::attachment_check_identity,
            commands::attachment_upload,
            commands::attachment_remove,
            commands::draft_get,
            commands::draft_save,
            commands::draft_clear_pending,
            commands::pending_answers,
            commands::send_message,
            commands::project_draft_get,
            commands::project_draft_update,
            commands::project_draft_discard,
            commands::project_create,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hive 2");
}
