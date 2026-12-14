use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    io::Read,
    path::{Path, PathBuf},
};

const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;

/// Workspace files, this provider session's image directory, and screenshots
/// the agent wrote under a temp directory (`/tmp`, `/private/tmp`, or the process temp dir).
pub fn resolve(
    workspace: &Path,
    session_images: Option<&Path>,
    source: &str,
) -> Result<PathBuf, String> {
    if let Some(path) = resolve_in_conversation(workspace, session_images, source)
        .filter(|path| path.is_file())
    {
        return Ok(path);
    }
    if let Some(path) = resolve_temp_file(source) {
        return Ok(path);
    }
    Err("Image is missing or outside this conversation".into())
}

/// Resolve a file or directory strictly within the workspace or this session's artifact directory.
pub fn resolve_in_conversation(
    workspace: &Path,
    session_images: Option<&Path>,
    source: &str,
) -> Option<PathBuf> {
    let requested = Path::new(source);
    let workspace = workspace.canonicalize().ok()?;
    if let Ok(path) = workspace.join(requested).canonicalize() {
        if path.starts_with(&workspace) {
            return Some(path);
        }
    }
    session_images.and_then(|images| resolve_session_image(images, &workspace, requested))
}

/// Resolve an absolute file under the OS temporary directories.
pub fn resolve_temp_file(source: &str) -> Option<PathBuf> {
    let requested = Path::new(source);
    // Agents capture screenshots to /tmp instead of the project. Canonicalize
    // first so a temp symlink cannot point at a file outside that directory.
    if requested.is_absolute() {
        if let Ok(path) = requested.canonicalize() {
            if path.is_file() && temporary_roots().iter().any(|root| path.starts_with(root)) {
                return Some(path);
            }
        }
    }
    None
}

fn resolve_session_image(
    images: &Path,
    workspace: &Path,
    requested: &Path,
) -> Option<PathBuf> {
    // Do not follow a provider's images-directory symlink outside its session.
    if std::fs::symlink_metadata(images)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(true)
    {
        return None;
    }
    // Relative provider references are explicitly namespaced as images/,
    // or may traverse from workspace to this session's artifact directory.
    let relative = requested.strip_prefix("images").ok();
    let candidate = if requested.is_absolute() {
        requested.to_path_buf()
    } else if let Some(relative) = relative {
        images.join(relative)
    } else {
        workspace.join(requested)
    };
    let root = images.canonicalize().ok()?;
    let path = candidate.canonicalize().ok()?;
    path.starts_with(&root).then_some(path)
}

fn temporary_roots() -> Vec<PathBuf> {
    let mut candidates = vec![std::env::temp_dir()];
    #[cfg(unix)]
    {
        candidates.push(PathBuf::from("/tmp"));
        candidates.push(PathBuf::from("/private/tmp"));
    }
    let mut roots = Vec::new();
    for candidate in candidates {
        if let Ok(root) = candidate.canonicalize() {
            if root.is_dir() && !roots.iter().any(|existing| existing == &root) {
                roots.push(root);
            }
        }
    }
    roots
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

/// Check file header bytes to verify a file is one of Harbor's supported raster image formats.
pub fn is_supported_image(path: &Path) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mut header = Vec::with_capacity(12);
    file.take(12).read_to_end(&mut header).is_ok() && image_mime(&header).is_some()
}

pub fn read(path: &Path) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("Image preview is limited to 10 MiB".into());
    }
    let mime = image_mime(&bytes).ok_or("Unsupported image format")?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loads_workspace_and_session_images_without_path_escapes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let workspace = root.join("workspace");
        let images = root.join("session/images");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&images).unwrap();
        std::fs::write(workspace.join("local.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(images.join("shot.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(root.join("secret.png"), b"secret").unwrap();
        assert_eq!(
            resolve(&workspace, Some(&images), "images/shot.png").unwrap(),
            images.join("shot.png")
        );
        // Image resolution must reject directories even though conversation path lookup allows them.
        assert!(resolve(&workspace, Some(&images), "images").is_err());
        assert_eq!(
            resolve_in_conversation(&workspace, Some(&images), images.to_str().unwrap()),
            Some(images.clone())
        );
        assert!(read(&resolve(&workspace, None, "local.png").unwrap())
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(resolve(&workspace, Some(&images), "images/../../secret.png").is_err());
        assert!(resolve(&workspace, None, "../secret.png").is_err());
        assert!(read(&root.join("secret.png")).is_err());
        let outside_dir = std::env::current_dir()
            .unwrap()
            .join(format!(".harbor-image-test-{}", std::process::id()));
        std::fs::create_dir_all(&outside_dir).unwrap();
        let outside = outside_dir.join("shot.png");
        std::fs::write(&outside, b"\x89PNG\r\n\x1a\n").unwrap();
        assert!(
            !temporary_roots()
                .iter()
                .any(|root| outside.canonicalize().unwrap().starts_with(root)),
            "negative fixture must live outside temp directories"
        );
        assert!(resolve(&workspace, Some(&images), outside.to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("secret.png"), images.join("escape.png")).unwrap();
            assert!(resolve(&workspace, Some(&images), "images/escape.png").is_err());
            let shot = std::env::temp_dir().join(format!(
                "harbor-message-image-{}-{}.png",
                std::process::id(),
                uuid_suffix()
            ));
            std::fs::write(&shot, b"\x89PNG\r\n\x1a\n").unwrap();
            assert_eq!(
                resolve(&workspace, None, shot.to_str().unwrap()).unwrap(),
                shot.canonicalize().unwrap()
            );
            let link = std::env::temp_dir().join(format!(
                "harbor-message-image-link-{}-{}",
                std::process::id(),
                uuid_suffix()
            ));
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(resolve(&workspace, None, link.to_str().unwrap()).is_err());
            std::fs::remove_file(&shot).ok();
            std::fs::remove_file(&link).ok();
            let tmp_shot = PathBuf::from(format!(
                "/tmp/harbor-message-image-{}-{}.png",
                std::process::id(),
                uuid_suffix()
            ));
            if std::fs::write(&tmp_shot, b"\x89PNG\r\n\x1a\n").is_ok() {
                assert_eq!(
                    resolve(&workspace, None, tmp_shot.to_str().unwrap()).unwrap(),
                    tmp_shot.canonicalize().unwrap()
                );
                assert!(read(&tmp_shot).unwrap().starts_with("data:image/png;base64,"));
                std::fs::remove_file(&tmp_shot).ok();
            }
        }
        std::fs::remove_dir_all(&outside_dir).ok();
    }

    fn uuid_suffix() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    }
}
