//! Exercise native setup and messaging against an explicitly selected disposable server.
//! The claim is read from a mode-0600 file, never passed on the command line.
use hive_linux_lib::{
    core::Core,
    keystore::{MemoryStore, Vault},
    state::{LocalState, Paths},
};
use serde_json::json;
use std::sync::Arc;
use zeroize::Zeroizing;

async fn wait_state(c: &Core, id: &str, desired: &str) -> Result<(), Box<dyn std::error::Error>> {
    for _ in 0..60 {
        let agent = c
            .hosted_request("GET", &format!("agents/{id}"), None)
            .await?;
        if agent["state"] == desired {
            return Ok(());
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    Err(format!("Worker did not reach {desired}").into())
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let server = std::env::var("HIVE_GATE3_SERVER_URL")?;
    let provider_url = std::env::var("HIVE_GATE3_PROVIDER_URL")?;
    let model = std::env::var("HIVE_GATE3_MODEL")?;
    let path = std::env::var("HIVE_GATE3_CLAIM_FILE")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if std::fs::metadata(&path)?.permissions().mode() & 0o077 != 0 {
            return Err("Claim file must be private (mode 0600)".into());
        }
    }
    let claim = Zeroizing::new(std::fs::read_to_string(path)?);
    let dir = tempfile::tempdir()?;
    let c = Core::new(
        LocalState::load(&Paths {
            config_dir: dir.path().join("config"),
            data_dir: dir.path().join("data"),
        }),
        Vault::new(Arc::new(MemoryStore::default())),
    );
    c.connect_server(&server).await?;
    if c.setup_status().await?["claimed"] != false {
        return Err("Test server must be fresh and unclaimed".into());
    }
    let identity = c.setup_generate().await?;
    if identity.pubkey != c.setup_generate().await?.pubkey {
        return Err("Setup identity changed on retry".into());
    }
    // Keep the same native Core and saved test identity throughout restart.
    let mut connected = false;
    for _ in 0..12 {
        match c.setup_claim(&claim, "Acceptance test").await {
            Ok(_) => {
                connected = true;
                break;
            }
            Err(e) if matches!(e.kind, "setup_pending" | "network" | "setup_http") => {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
            Err(e) => return Err(e.into()),
        }
    }
    if !connected {
        return Err(
            "Claim restart did not finish; test identity retained until this run exits".into(),
        );
    }
    drop(claim);
    println!("PASS first-owner claim and self-pair using native Core");
    let provider = format!("g3-{}", uuid::Uuid::new_v4().simple());
    let create_provider =
        json!({"kind":"openai-compatible","baseUrl":provider_url,"createOnly":true});
    c.hosted_request(
        "PUT",
        &format!("providers/{provider}"),
        Some(create_provider.clone()),
    )
    .await?;
    if c.hosted_request(
        "PUT",
        &format!("providers/{provider}"),
        Some(create_provider),
    )
    .await
    .is_ok()
    {
        return Err("Provider createOnly overwrote an existing connection".into());
    }
    let intent = json!({"requestId":uuid::Uuid::new_v4().to_string(),"name":"Gate3Helper","instructions":"Reply briefly. When asked for HIVE-GATE3-OK, include that exact text.","providerId":provider,"model":model});
    let agent = c
        .hosted_request("POST", "agents", Some(intent.clone()))
        .await?;
    let replay = c.hosted_request("POST", "agents", Some(intent)).await?;
    if agent["id"] != replay["id"] || replay["replayed"] != true {
        return Err("Agent create retry did not replay the same reservation".into());
    }
    let id = agent["id"].as_str().ok_or("Missing agent id")?.to_string();
    let public = agent["pubkey"]
        .as_str()
        .ok_or("Missing agent public key")?
        .to_string();
    let result: Result<(),Box<dyn std::error::Error>>=async {
        c.hosted_authorize(&id).await?;
        wait_state(&c,&id,"running").await?;
        println!("PASS create-only provider and idempotent agent creation/authorization");
        c.project_draft_update("Gate 3 native client acceptance".into(),"Disposable acceptance data".into(),"private".into(),vec![])?;
        let project=c.project_create().await?;
        c.hosted_add_to_project(&id,&project.channel_id).await?;
        let roster=c.members(&project.channel_id).await?;
        if !roster.iter().any(|m|m["pubkey"]==public && m["role"]=="bot") { return Err("Agent membership is not bot".into()); }
        let sent=c.send_message(&project.channel_id,None,"@Gate3Helper Please reply with HIVE-GATE3-OK.",std::slice::from_ref(&public), None).await?;
        let mut replied=false;
        for _ in 0..90 {
            let page=c.thread(&sent.event_id,None).await?;
            if page["events"].as_array().is_some_and(|events|events.iter().any(|e|e["pubkey"]==public && e["content"].as_str().is_some_and(|text|text.contains("HIVE-GATE3-OK")))) { replied=true; break; }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        if !replied { return Err("No matching real agent reply within 90 seconds".into()); }
        println!("PASS native project create, bot membership, signed message and real provider reply");
        c.hosted_request("POST",&format!("agents/{id}/stop"),Some(json!({}))).await?;
        wait_state(&c,&id,"stopped").await?;
        c.hosted_request("POST",&format!("agents/{id}/start"),Some(json!({}))).await?;
        wait_state(&c,&id,"running").await?;
        println!("PASS stop and start lifecycle");
        println!("Evidence {}",json!({"server":server,"owner":identity.pubkey,"agentId":id,"agentPubkey":public,"channelId":project.channel_id,"requestEvent":sent.event_id}));
        Ok(())
    }.await;
    let cleanup = c
        .hosted_request("POST", &format!("agents/{id}/stop"), Some(json!({})))
        .await;
    result?;
    cleanup?;
    println!(
        "PASS acceptance; disposable worker left stopped (MemoryStore, no OS keyring/UI claim)"
    );
    Ok(())
}
