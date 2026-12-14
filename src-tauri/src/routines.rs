//! Routines: scheduled Buzz workflows (kind 30620) that post one message into
//! a project. The webview proposes a draft; this module re-checks every field
//! and writes the only recipe shape Hive signs, so the webview cannot get the
//! owner key to sign an arbitrary workflow.

use crate::error::{AppError, Result};
use serde::Deserialize;

pub const KIND_WORKFLOW: u16 = 30620;
const MARKER: &str = "hive-routine v1 ";
const DAYS: [&str; 7] = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutineDraft {
    pub id: String,
    pub channel_id: String,
    pub revision: Option<String>,
    pub name: String,
    pub text: String,
    pub description: String,
    pub cron: Option<String>,
    pub interval: Option<String>,
    pub enabled: bool,
}

fn bad(message: &str) -> AppError {
    AppError::invalid(message.to_string())
}

pub(crate) fn uuid(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok_and(|u| u.hyphenated().to_string() == value)
}

fn hex64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `M H * * *` or `M H * * MON,WED` (day names: the relay counts numeric
/// days from 1 = Sunday).
fn valid_cron(cron: &str) -> bool {
    let f: Vec<&str> = cron.split(' ').collect();
    if f.len() != 5 || f[2] != "*" || f[3] != "*" {
        return false;
    }
    let number = |s: &str, max: u32| {
        s.len() <= 2
            && s.parse::<u32>().is_ok_and(|n| n < max)
            && s == s.parse::<u32>().unwrap_or(99).to_string()
    };
    let days = f[4] == "*" || {
        let picked: Vec<&str> = f[4].split(',').collect();
        let mut seen = std::collections::HashSet::new();
        picked.iter().all(|d| DAYS.contains(d) && seen.insert(*d))
    };
    number(f[0], 60) && number(f[1], 24) && days
}

fn valid_interval(interval: &str) -> bool {
    interval
        .strip_suffix('h')
        .and_then(|n| {
            n.parse::<u32>()
                .ok()
                .filter(|n| n.to_string() + "h" == interval)
        })
        .is_some_and(|n| (1..=24).contains(&n))
}

fn single_line(value: &str) -> bool {
    !value.chars().any(char::is_control)
}

/// A YAML double-quoted scalar (JSON string escapes are valid YAML).
fn quoted(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".into())
}

/// Validated `(tags, yaml)` for a kind 30620 definition.
pub fn definition(draft: &RoutineDraft) -> Result<(Vec<Vec<String>>, String)> {
    if !uuid(&draft.id) || !uuid(&draft.channel_id) {
        return Err(bad("Invalid routine or project id."));
    }
    if draft.revision.as_deref().is_some_and(|r| !hex64(r)) {
        return Err(bad("Invalid routine revision. Refresh and try again."));
    }
    let name = draft.name.trim();
    if name.is_empty() || name.chars().count() > 100 || !single_line(name) {
        return Err(bad("Give the routine a name of up to 100 characters."));
    }
    let text = draft.text.trim();
    if !text.starts_with('@')
        || text.chars().count() > 4100
        || text.chars().any(|c| c.is_control() && c != '\n')
    {
        return Err(bad(
            "The routine must ask an agent (@Name) to do something, in up to 4,000 characters.",
        ));
    }
    if !draft.description.starts_with(MARKER)
        || draft.description.len() > 300
        || !single_line(&draft.description)
    {
        return Err(bad("Invalid routine schedule."));
    }
    let trigger = match (&draft.cron, &draft.interval) {
        (Some(cron), None) if valid_cron(cron) => format!("  cron: {}", quoted(cron)),
        (None, Some(interval)) if valid_interval(interval) => {
            format!("  interval: {}", quoted(interval))
        }
        _ => return Err(bad("Invalid routine schedule.")),
    };
    let yaml = [
        format!("name: {}", quoted(name)),
        format!("description: {}", quoted(&draft.description)),
        format!("enabled: {}", draft.enabled),
        "trigger:".into(),
        "  on: schedule".into(),
        trigger,
        "steps:".into(),
        format!("  - id: {}", step_id(&draft.description)),
        "    action: send_message".into(),
        format!("    text: {}", quoted(text)),
    ]
    .join("\n")
        + "\n";
    let mut tags = vec![
        vec!["d".to_string(), draft.id.clone()],
        vec!["h".to_string(), draft.channel_id.clone()],
    ];
    if let Some(revision) = &draft.revision {
        tags.push(vec!["expected-revision".into(), revision.clone()]);
    }
    Ok((tags, yaml))
}

/// The step id names the agent from the description's `agent=<hex>`
/// (`ask_` + its first 60 hex; the relay caps step ids at 64 chars). The relay
/// copies the executed step id into each run, so hive-api knows which agent
/// that run was sent to, even after the routine is edited.
fn step_id(description: &str) -> String {
    description
        .split(' ')
        .find_map(|part| part.strip_prefix("agent="))
        .filter(|hex| hex64(hex))
        .map_or_else(|| "ask".to_string(), |hex| format!("ask_{}", &hex[..60]))
}

/// Tags for the kind 5 deletion of the owner's routine `id`.
pub fn deletion(owner: &str, id: &str) -> Result<Vec<Vec<String>>> {
    if !uuid(id) || !hex64(owner) {
        return Err(bad("Invalid routine id."));
    }
    Ok(vec![vec![
        "a".into(),
        format!("{KIND_WORKFLOW}:{owner}:{id}"),
    ]])
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "6227e142-2c01-444e-a186-bca47faf27c5";
    const CHANNEL: &str = "72b2fcb1-94d6-469b-8915-395255b50b4a";

    fn draft() -> RoutineDraft {
        RoutineDraft {
            id: ID.into(),
            channel_id: CHANNEL.into(),
            revision: None,
            name: "Prices: daily".into(),
            text: "@Sol Check \"prices\"\nthen report".into(),
            description: "hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON"
                .into(),
            cron: Some("0 20 * * SUN".into()),
            interval: None,
            enabled: false,
        }
    }

    #[test]
    fn step_id_names_the_agent() {
        let mut d = draft();
        let agent = "c".repeat(64);
        d.description = format!("{} agent={agent}", d.description);
        let (_, yaml) = definition(&d).unwrap();
        assert!(yaml.contains(&format!("  - id: ask_{}\n", "c".repeat(60))));
        assert_eq!(step_id(&d.description).len(), 64);
        assert_eq!(
            step_id("hive-routine v1 repeat=hours every=2 agent=nope"),
            "ask"
        );
    }

    #[test]
    fn writes_the_single_hive_recipe() {
        let (tags, yaml) = definition(&draft()).unwrap();
        assert_eq!(
            tags,
            vec![
                vec!["d".to_string(), ID.into()],
                vec!["h".to_string(), CHANNEL.into()]
            ]
        );
        assert_eq!(
            yaml,
            "name: \"Prices: daily\"\ndescription: \"hive-routine v1 repeat=days tz=Australia/Melbourne at=07:00 days=MON\"\n\
             enabled: false\ntrigger:\n  on: schedule\n  cron: \"0 20 * * SUN\"\nsteps:\n  - id: ask\n    action: send_message\n\
             \x20   text: \"@Sol Check \\\"prices\\\"\\nthen report\"\n"
        );
        let mut update = draft();
        update.revision = Some("a".repeat(64));
        assert_eq!(
            definition(&update).unwrap().0[2],
            vec!["expected-revision".to_string(), "a".repeat(64)]
        );
        let mut hours = draft();
        hours.cron = None;
        hours.interval = Some("6h".into());
        assert!(definition(&hours)
            .unwrap()
            .1
            .contains("  interval: \"6h\"\n"));
    }

    #[test]
    fn refuses_anything_else() {
        type Change = Box<dyn Fn(&mut RoutineDraft)>;
        let cases: Vec<Change> = vec![
            Box::new(|d| d.id = "not-a-uuid".into()),
            Box::new(|d| d.channel_id = CHANNEL.to_uppercase()),
            Box::new(|d| d.revision = Some("xyz".into())),
            Box::new(|d| d.name = "  ".into()),
            Box::new(|d| d.name = "a\nsteps:".into()),
            Box::new(|d| d.text = "no mention".into()),
            Box::new(|d| d.description = "Alert".into()),
            Box::new(|d| d.description = "hive-routine v1 x\ny".into()),
            Box::new(|d| d.cron = Some("*/5 * * * *".into())),
            Box::new(|d| d.cron = Some("0 9 * * 1-5".into())),
            Box::new(|d| d.cron = Some("0 9 * * MON,MON".into())),
            Box::new(|d| d.cron = Some("00 9 * * *".into())),
            Box::new(|d| d.interval = Some("6h".into())),
            Box::new(|d| {
                d.cron = None;
                d.interval = Some("15m".into())
            }),
            Box::new(|d| {
                d.cron = None;
                d.interval = Some("25h".into())
            }),
            Box::new(|d| d.cron = None),
        ];
        for (i, change) in cases.iter().enumerate() {
            let mut d = draft();
            change(&mut d);
            assert!(definition(&d).is_err(), "case {i} should be refused");
        }
    }

    #[test]
    fn deletion_addresses_the_owners_definition() {
        let owner = "b".repeat(64);
        assert_eq!(
            deletion(&owner, ID).unwrap(),
            vec![vec!["a".to_string(), format!("30620:{owner}:{ID}")]]
        );
        assert!(deletion("bad", ID).is_err());
        assert!(deletion(&owner, "x").is_err());
    }
}
