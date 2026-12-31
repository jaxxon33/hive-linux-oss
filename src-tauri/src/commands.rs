//! Tauri commands: the whole surface the webview can call. The webview never
//! gets keys, tokens or auth headers; it asks, and Rust returns results.

use crate::core::{AppInfo, Core, ProjectOutcome, SendOutcome, SigningStatus};
use crate::error::Result;
use crate::state::{Draft, ProjectDraft};
use serde_json::Value;
use std::sync::Arc;
use tauri::{ipc::Response, State};
use zeroize::Zeroizing;

type Ctx<'a> = State<'a, Arc<Core>>;

#[tauri::command]
pub fn app_info(core: Ctx) -> AppInfo {
    core.app_info()
}

#[tauri::command]
pub fn config_get(core: Ctx) -> String {
    core.server_url()
}

#[tauri::command]
pub async fn config_set_server(core: Ctx<'_>, url: String) -> Result<String> {
    let _connection = core.connection_gate.write().await;
    core.connect_server(&url).await
}

#[tauri::command]
pub async fn server_review(core: Ctx<'_>, url: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.review_server(&url).await
}
#[tauri::command]
pub async fn server_trust_replacement(core: Ctx<'_>, url: String, expected: Value) -> Result<()> {
    let _connection = core.connection_gate.write().await;
    core.trust_replacement(&url, expected).await
}

// ---- reads ----

#[tauri::command]
pub async fn api_triage(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.triage().await
}

#[tauri::command]
pub async fn api_thread(core: Ctx<'_>, root: String, focus: Option<String>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.thread(&root, focus.as_deref()).await
}

#[tauri::command]
pub async fn api_search(core: Ctx<'_>, query: String, root: Option<String>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.search(&query, root.as_deref()).await
}

#[tauri::command]
pub async fn api_changes(core: Ctx<'_>, cursor: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.changes(&cursor).await
}

#[tauri::command]
pub async fn api_working(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.working().await
}

#[tauri::command]
pub async fn api_usage(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.usage().await
}

#[tauri::command]
pub async fn api_agent_tiles(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.agent_tiles().await
}

#[tauri::command]
pub async fn api_gx10(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.gx10().await
}

#[tauri::command]
pub async fn api_version(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.version().await
}

#[tauri::command]
pub async fn api_chat_config(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    serde_json::to_value(core.chat_config().await?)
        .map_err(|_| crate::error::AppError::unexpected_response())
}

#[tauri::command]
pub async fn api_members(core: Ctx<'_>, channel_id: String) -> Result<Vec<Value>> {
    let _connection = core.connection_gate.read().await;
    core.members(&channel_id).await
}

#[tauri::command]
pub async fn api_agents(core: Ctx<'_>) -> Result<Vec<Value>> {
    let _connection = core.connection_gate.read().await;
    core.agents().await
}

#[tauri::command]
pub async fn api_media(core: Ctx<'_>, root: String, url: String, thumb: bool) -> Result<Response> {
    let _connection = core.connection_gate.read().await;
    Ok(Response::new(core.media(&root, &url, thumb).await?))
}

#[tauri::command]
pub async fn drive_video(
    core: Ctx<'_>,
    player: State<'_, crate::video::Player>,
    root: String,
    url: String,
) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    let mut video = core.drive_video(&root, &url).await?;
    let src = video["ticket"].as_str().map(|ticket| player.src(ticket));
    if let Some(fields) = video.as_object_mut() {
        fields.remove("ticket");
        fields.insert("src".into(), src.into());
    }
    Ok(video)
}

#[tauri::command]
pub async fn drive_poster(core: Ctx<'_>, root: String, url: String) -> Result<Response> {
    let _connection = core.connection_gate.read().await;
    Ok(Response::new(core.drive_poster(&root, &url).await?))
}

#[tauri::command]
pub async fn media_save(core: Ctx<'_>, root: String, url: String) -> Result<String> {
    let _connection = core.connection_gate.read().await;
    core.media_save(&root, &url).await
}

// ---- triage actions ----

#[tauri::command]
pub async fn triage_action(core: Ctx<'_>, body: Value) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.triage_action(body).await
}

// ---- device pairing (this device) ----

#[tauri::command]
pub async fn device_status(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.device_status().await
}

#[tauri::command]
pub async fn pairing_start(core: Ctx<'_>, label: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.pairing_start(&label).await
}

#[tauri::command]
pub async fn pairing_poll(core: Ctx<'_>, device_code: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.pairing_poll(&device_code).await
}

/// Opaque key for the saved inbox; None means save nothing (see `Core::inbox_cache_key`).
#[tauri::command]
pub async fn inbox_cache_key(core: Ctx<'_>) -> Result<Option<String>> {
    Ok(core.inbox_cache_key().await)
}

#[tauri::command]
pub async fn unpair_local(core: Ctx<'_>) -> Result<()> {
    let _connection = core.connection_gate.read().await;
    core.unpair_local().await
}

// ---- owner device management ----

#[tauri::command]
pub async fn devices_preview(core: Ctx<'_>, code: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.devices_preview(&code).await
}

#[tauri::command]
pub async fn devices_list(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.devices_list().await
}

#[tauri::command]
pub async fn devices_approve(
    core: Ctx<'_>,
    code: String,
    scope: String,
    desktop_view: bool,
    desktop_stop: bool,
) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.devices_approve(&code, &scope, desktop_view, desktop_stop)
        .await
}

#[tauri::command]
pub async fn devices_set_desktop(
    core: Ctx<'_>,
    id: String,
    desktop_view: bool,
    desktop_stop: bool,
) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.devices_set_desktop(&id, desktop_view, desktop_stop)
        .await
}

#[tauri::command]
pub async fn devices_set_displays(core: Ctx<'_>, id: String, allowed: bool) -> Result<()> {
    let _connection = core.connection_gate.read().await;
    core.devices_set_displays(&id, allowed).await
}

#[tauri::command]
pub async fn displays_list(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.displays_list().await
}

#[tauri::command]
pub async fn displays_act(core: Ctx<'_>, id: String, action: String, body: Value) -> Result<()> {
    let _connection = core.connection_gate.read().await;
    core.displays_act(&id, &action, &body).await
}

#[tauri::command]
pub async fn displays_manage(
    core: Ctx<'_>,
    id: Option<String>,
    action: String,
    body: Value,
) -> Result<()> {
    let _connection = core.connection_gate.read().await;
    core.displays_manage(id.as_deref(), &action, &body).await
}

#[tauri::command]
pub async fn desktop_status(core: Ctx<'_>) -> Result<crate::desktop::DesktopHttp> {
    let _connection = core.connection_gate.read().await;
    core.desktop_status().await
}

#[tauri::command]
pub async fn desktop_frame(core: Ctx<'_>) -> Result<crate::desktop::DesktopFrame> {
    let _connection = core.connection_gate.read().await;
    core.desktop_frame().await
}

#[tauri::command]
pub async fn desktop_stop(core: Ctx<'_>) -> Result<crate::desktop::DesktopHttp> {
    let _connection = core.connection_gate.read().await;
    core.desktop_stop().await
}

#[tauri::command]
pub async fn desktop_secure_control(core: Ctx<'_>) -> Result<String> {
    let _connection = core.connection_gate.read().await;
    core.desktop_secure_control().await
}

#[tauri::command]
pub async fn desktop_resume(
    core: Ctx<'_>,
    epoch: String,
    gen: u64,
) -> Result<crate::desktop::DesktopHttp> {
    let _connection = core.connection_gate.read().await;
    core.desktop_resume(&epoch, gen).await
}

#[tauri::command]
pub async fn devices_revoke(core: Ctx<'_>, id: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.devices_revoke(&id).await
}

// ---- signing identity ----

#[tauri::command]
pub fn signing_status(core: Ctx) -> SigningStatus {
    core.signing_status()
}

/// The one place an nsec enters the process from the UI: typed once, validated
/// against the server's owner, stored in the Secret Service, zeroized.
#[tauri::command]
pub async fn signing_save(core: Ctx<'_>, nsec: String) -> Result<SigningStatus> {
    let _connection = core.connection_gate.read().await;
    core.signing_save(Zeroizing::new(nsec)).await
}

#[tauri::command]
pub async fn signing_remove(core: Ctx<'_>) -> Result<SigningStatus> {
    let _connection = core.connection_gate.read().await;
    core.signing_remove().await
}

// ---- drafts, replies, new thread ----

#[tauri::command]
pub fn draft_get(core: Ctx, channel_id: String, root_id: Option<String>) -> Draft {
    core.draft_get(&channel_id, root_id.as_deref())
}

#[tauri::command]
pub fn draft_save(
    core: Ctx,
    channel_id: String,
    root_id: Option<String>,
    text: String,
    recipients: Vec<String>,
) -> Result<()> {
    core.draft_save(&channel_id, root_id.as_deref(), text, recipients)
}

#[tauri::command]
pub fn draft_clear_pending(
    core: Ctx,
    channel_id: String,
    root_id: Option<String>,
) -> Result<Draft> {
    core.draft_clear_pending(&channel_id, root_id.as_deref())
}

#[tauri::command]
pub fn pending_answers(
    core: Ctx,
    channel_id: String,
    root_id: String,
) -> std::collections::BTreeMap<String, String> {
    core.pending_answers(&channel_id, &root_id)
}

#[tauri::command]
pub async fn send_message(
    core: Ctx<'_>,
    channel_id: String,
    root_id: Option<String>,
    content: String,
    recipients: Vec<String>,
    request_id: Option<String>,
) -> Result<SendOutcome> {
    let _connection = core.connection_gate.read().await;
    core.send_message(
        &channel_id,
        root_id.as_deref(),
        &content,
        &recipients,
        request_id.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn attachment_check_identity(core: Ctx<'_>) -> Result<()> {
    let _connection = core.connection_gate.read().await;
    core.attachment_check_identity().await
}

#[tauri::command]
pub async fn attachment_upload(
    core: Ctx<'_>,
    channel_id: String,
    root_id: Option<String>,
    name: String,
    bytes: Vec<u8>,
) -> Result<Draft> {
    let _connection = core.connection_gate.read().await;
    core.attachment_upload(&channel_id, root_id.as_deref(), name, bytes)
        .await
}

#[tauri::command]
pub fn attachment_remove(
    core: Ctx,
    channel_id: String,
    root_id: Option<String>,
    index: usize,
) -> Result<Draft> {
    core.attachment_remove(&channel_id, root_id.as_deref(), index)
}

// ---- new project ----

#[tauri::command]
pub fn project_draft_get(core: Ctx) -> Result<ProjectDraft> {
    core.project_draft_get()
}

#[tauri::command]
pub fn project_draft_update(
    core: Ctx,
    name: String,
    about: String,
    visibility: String,
    selected: Vec<String>,
) -> Result<ProjectDraft> {
    core.project_draft_update(name, about, visibility, selected)
}

#[tauri::command]
pub fn project_draft_discard(core: Ctx) -> Result<()> {
    core.project_draft_discard()
}

#[tauri::command]
pub async fn project_create(core: Ctx<'_>) -> Result<ProjectOutcome> {
    let _connection = core.connection_gate.read().await;
    core.project_create().await
}

#[tauri::command]
pub async fn api_jobs(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.jobs().await
}

#[tauri::command]
pub async fn api_routines(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.routines().await
}

#[tauri::command]
pub async fn routine_save(core: Ctx<'_>, draft: crate::routines::RoutineDraft) -> Result<()> {
    let _connection = core.connection_gate.read().await;
    core.routine_save(draft).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn routine_from_card(
    core: Ctx<'_>,
    expected_server: String,
    draft: crate::routines::RoutineDraft,
    channel_id: String,
    root_id: Option<String>,
    content: String,
    recipients: Vec<String>,
    request_id: String,
) -> Result<SendOutcome> {
    // Held for the lookup, the write and the reply: a server switch waits.
    let _connection = core.connection_gate.read().await;
    core.routine_from_card(
        &expected_server,
        draft,
        &channel_id,
        root_id.as_deref(),
        &content,
        &recipients,
        &request_id,
    )
    .await
}

#[tauri::command]
pub async fn routine_delete(core: Ctx<'_>, id: String) -> Result<()> {
    let _connection = core.connection_gate.read().await;
    core.routine_delete(&id).await
}

#[tauri::command]
pub async fn job_enabled(core: Ctx<'_>, id: String, enabled: bool) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.job_enabled(&id, enabled).await
}

#[tauri::command]
pub async fn api_canvas(core: Ctx<'_>, channel_id: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.canvas(&channel_id).await
}
#[tauri::command]
pub async fn api_reactions(core: Ctx<'_>, root: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.reactions(&root).await
}
#[tauri::command]
pub async fn api_people(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.people().await
}
#[tauri::command]
pub async fn agent_restart(core: Ctx<'_>, name: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.agent_restart(&name).await
}
#[tauri::command]
pub async fn reaction_add(
    core: Ctx<'_>,
    root: String,
    event_id: String,
    author: String,
    emoji: String,
) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.react(&root, &event_id, &author, &emoji).await
}
#[tauri::command]
pub async fn dm_open(core: Ctx<'_>, participants: Vec<String>) -> Result<String> {
    let _connection = core.connection_gate.read().await;
    core.dm_open(&participants).await
}
#[tauri::command]
pub async fn member_change(
    core: Ctx<'_>,
    channel_id: String,
    pubkey: String,
    add: bool,
) -> Result<Vec<Value>> {
    let _connection = core.connection_gate.read().await;
    core.member_change(&channel_id, &pubkey, add).await
}

#[tauri::command]
pub async fn setup_status(core: Ctx<'_>) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.setup_status().await
}

#[tauri::command]
pub async fn setup_generate(core: Ctx<'_>) -> Result<SigningStatus> {
    let _connection = core.connection_gate.read().await;
    core.setup_generate().await
}

#[tauri::command]
pub async fn setup_recovery(core: Ctx<'_>) -> Result<String> {
    let _connection = core.connection_gate.read().await;
    core.setup_recovery().await
}

#[tauri::command]
pub async fn setup_claim(core: Ctx<'_>, code: String, label: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.setup_claim(&code, &label).await
}

#[tauri::command]
pub async fn setup_pair_owner(core: Ctx<'_>, label: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.setup_pair_owner(&label).await
}

#[tauri::command]
pub async fn hosted_request(
    core: Ctx<'_>,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.hosted_request(&method, &path, body).await
}

#[tauri::command]
pub async fn hosted_authorize(core: Ctx<'_>, id: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.hosted_authorize(&id).await
}

#[tauri::command]
pub async fn hosted_add_to_project(core: Ctx<'_>, id: String, channel: String) -> Result<Value> {
    let _connection = core.connection_gate.read().await;
    core.hosted_add_to_project(&id, &channel).await
}

#[tauri::command]
pub async fn setup_import(core: Ctx<'_>, nsec: String) -> Result<SigningStatus> {
    let _connection = core.connection_gate.read().await;
    core.setup_import(Zeroizing::new(nsec)).await
}
