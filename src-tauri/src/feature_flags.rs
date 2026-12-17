use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
use ts_rs::TS;

pub const FILE_NAME: &str = "feature-flags.yaml";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct FeatureFlags {
    pub chat_sidebar_enabled: bool,
    pub sidebar_pull_request_icons_enabled: bool,
    pub projects_enabled: bool,
}

impl FeatureFlags {
    pub fn default_for_build() -> Self {
        let development = cfg!(debug_assertions);
        Self {
            chat_sidebar_enabled: true,
            sidebar_pull_request_icons_enabled: development,
            projects_enabled: development,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct FeatureFlagsState {
    pub flags: FeatureFlags,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

pub fn file_path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE_NAME)
}

pub fn format_yaml(flags: &FeatureFlags) -> String {
    format!(
        "# Harbor feature flags\n\
         # Edit values here or in Harbor Settings, then save and apply.\n\
         chatSidebarEnabled: {}\n\
         sidebarPullRequestIconsEnabled: {}\n\
         projectsEnabled: {}\n",
        flags.chat_sidebar_enabled,
        flags.sidebar_pull_request_icons_enabled,
        flags.projects_enabled,
    )
}

fn strip_comment(line: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut prev_space = true;
    for (index, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            prev_space = false;
            continue;
        }
        if in_double && ch == '\\' {
            escaped = true;
            prev_space = false;
            continue;
        }
        if !in_double && ch == '\'' {
            in_single = !in_single;
            prev_space = false;
            continue;
        }
        if !in_single && ch == '"' {
            in_double = !in_double;
            prev_space = false;
            continue;
        }
        if !in_single && !in_double && ch == '#' && prev_space {
            return &line[..index];
        }
        prev_space = ch.is_whitespace();
    }
    line
}

fn unquote(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    }
}

fn parse_bool(key: &str, raw: &str, line_no: usize) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(format!(
            "Invalid boolean for `{key}` on line {line_no} of {FILE_NAME}: expected true or false"
        )),
    }
}

pub fn parse_yaml(content: &str, defaults: FeatureFlags) -> Result<FeatureFlags, String> {
    let mut flags = defaults;
    let body = content.strip_prefix('\u{feff}').unwrap_or(content);
    for (idx, raw_line) in body.lines().enumerate() {
        let line_no = idx + 1;
        let line = strip_comment(raw_line).trim();
        if line.is_empty() || line == "---" || line == "..." {
            continue;
        }
        let Some((raw_key, raw_value)) = line.split_once(':') else {
            return Err(format!(
                "Invalid YAML syntax on line {line_no} of {FILE_NAME}: expected `key: value`"
            ));
        };
        let key = unquote(raw_key).trim();
        if key.is_empty() {
            return Err(format!(
                "Missing key on line {line_no} of {FILE_NAME}"
            ));
        }
        let value = raw_value.trim();
        if value.is_empty()
            && matches!(key, "flags" | "featureFlags" | "feature_flags")
        {
            continue;
        }
        match key {
            "chatSidebarEnabled" | "chat_sidebar_enabled" => {
                flags.chat_sidebar_enabled = parse_bool(key, value, line_no)?;
            }
            "sidebarPullRequestIconsEnabled" | "sidebar_pull_request_icons_enabled" => {
                flags.sidebar_pull_request_icons_enabled = parse_bool(key, value, line_no)?;
            }
            "projectsEnabled" | "projects_enabled" => {
                flags.projects_enabled = parse_bool(key, value, line_no)?;
            }
            _ => {}
        }
    }
    Ok(flags)
}

fn ensure_not_symlink(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            Err(format!("{FILE_NAME} cannot be a symlink"))
        }
        Ok(_) => Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("Could not inspect {FILE_NAME}: {err}")),
    }
}

pub fn load(data_dir: &Path) -> FeatureFlagsState {
    let path = file_path(data_dir);
    let path_str = path.to_string_lossy().into_owned();
    let defaults = FeatureFlags::default_for_build();
    if let Err(error) = ensure_not_symlink(&path) {
        return FeatureFlagsState {
            flags: defaults,
            path: path_str,
            error: Some(error),
        };
    }
    match fs::read_to_string(&path) {
        Ok(content) => match parse_yaml(&content, defaults.clone()) {
            Ok(flags) => FeatureFlagsState {
                flags,
                path: path_str,
                error: None,
            },
            Err(error) => FeatureFlagsState {
                flags: defaults,
                path: path_str,
                error: Some(error),
            },
        },
        Err(err) if err.kind() == ErrorKind::NotFound => match save(data_dir, defaults.clone()) {
            Ok(state) => state,
            Err(error) => FeatureFlagsState {
                flags: defaults,
                path: path_str,
                error: Some(error),
            },
        },
        Err(err) => FeatureFlagsState {
            flags: defaults,
            path: path_str,
            error: Some(format!("Could not read {FILE_NAME}: {err}")),
        },
    }
}

pub fn save(data_dir: &Path, flags: FeatureFlags) -> Result<FeatureFlagsState, String> {
    fs::create_dir_all(data_dir)
        .map_err(|err| format!("Could not create Harbor data directory: {err}"))?;
    let path = file_path(data_dir);
    ensure_not_symlink(&path)?;
    let yaml = format_yaml(&flags);
    let tmp = data_dir.join(format!(".{FILE_NAME}.{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp, yaml).map_err(|err| format!("Could not write {FILE_NAME}: {err}"))?;
    if let Err(err) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Could not save {FILE_NAME}: {err}"));
    }
    Ok(FeatureFlagsState {
        flags,
        path: path.to_string_lossy().into_owned(),
        error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_seeds_default_yaml_file_when_missing() {
        let dir = tempfile::tempdir().unwrap();
        let state = load(dir.path());
        assert_eq!(state.error, None);
        assert_eq!(state.flags, FeatureFlags::default_for_build());
        let saved = fs::read_to_string(file_path(dir.path())).unwrap();
        assert!(saved.contains("chatSidebarEnabled:"));
        assert!(saved.contains("sidebarPullRequestIconsEnabled:"));
        assert!(saved.contains("projectsEnabled:"));
        assert_eq!(
            parse_yaml(&saved, FeatureFlags::default_for_build()).unwrap(),
            state.flags
        );
    }

    #[test]
    fn save_and_load_round_trip_yaml_values() {
        let dir = tempfile::tempdir().unwrap();
        let edited = FeatureFlags {
            chat_sidebar_enabled: false,
            sidebar_pull_request_icons_enabled: true,
            projects_enabled: false,
        };
        let saved = save(dir.path(), edited.clone()).unwrap();
        assert_eq!(saved.flags, edited);
        assert_eq!(saved.error, None);
        let reloaded = load(dir.path());
        assert_eq!(reloaded.flags, edited);
        assert_eq!(reloaded.error, None);
    }

    #[test]
    fn parses_snake_case_comments_partial_files_and_flags_section() {
        let defaults = FeatureFlags {
            chat_sidebar_enabled: true,
            sidebar_pull_request_icons_enabled: true,
            projects_enabled: true,
        };
        let yaml = "\
---
# Custom overrides
flags:
  chat_sidebar_enabled: false # inline comment
  projectsEnabled: FALSE
  unknownFutureFlag: something
...
";
        let parsed = parse_yaml(yaml, defaults).unwrap();
        assert_eq!(
            parsed,
            FeatureFlags {
                chat_sidebar_enabled: false,
                sidebar_pull_request_icons_enabled: true,
                projects_enabled: false,
            }
        );
    }

    #[test]
    fn invalid_yaml_reports_error_and_falls_back_to_defaults() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(file_path(dir.path()), "projectsEnabled: maybe\n").unwrap();
        let state = load(dir.path());
        assert_eq!(state.flags, FeatureFlags::default_for_build());
        assert!(
            state
                .error
                .as_deref()
                .unwrap_or("")
                .contains("Invalid boolean for `projectsEnabled` on line 1")
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_feature_flags_file() {
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside.yaml");
        fs::write(&outside, "projectsEnabled: false\n").unwrap();
        std::os::unix::fs::symlink(&outside, file_path(dir.path())).unwrap();
        let loaded = load(dir.path());
        assert!(loaded.error.as_deref().unwrap_or("").contains("symlink"));
        let err = save(dir.path(), FeatureFlags::default_for_build()).unwrap_err();
        assert!(err.contains("symlink"));
    }
}
