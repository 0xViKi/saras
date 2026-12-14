//! Exports (diagram SVG, PNG and PDF): a save dialog with a file-type
//! filter, and binary writes to the path the user chose there.
//!
//! The bytes travel as the raw IPC body (not JSON), with the target path
//! in a header, so a large PNG costs one copy.

use super::blocking;
use crate::error::CmdResult;
use crate::state::AppState;
use saras_core::CoreError;
use std::path::PathBuf;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

/// Largest export accepted.
const MAX_EXPORT: usize = 256 * 1024 * 1024;

/// Ask where to save an export. The chosen path is granted.
#[tauri::command]
pub async fn export_dialog(
    app: AppHandle,
    suggested_name: String,
    directory: Option<String>,
    filter_name: String,
    extensions: Vec<String>,
) -> CmdResult<Option<String>> {
    let exts: Vec<&str> = extensions
        .iter()
        .map(String::as_str)
        .filter(|e| !e.is_empty() && e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .collect();
    let mut dialog = app.dialog().file().set_title("Export");
    if !exts.is_empty() {
        dialog = dialog.add_filter(filter_name, &exts);
    }
    if !suggested_name.is_empty() && suggested_name.len() < 256 {
        dialog = dialog.set_file_name(suggested_name);
    }
    if let Some(dir) = directory
        .map(PathBuf::from)
        .filter(|d| d.is_absolute() && d.is_dir())
    {
        dialog = dialog.set_directory(dir);
    }
    let Some(fp) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| CoreError::InvalidPath(e.to_string()))?;
    let granted = app.state::<AppState>().grant_file(&path)?;
    Ok(Some(granted.to_string_lossy().into_owned()))
}

fn header(req: &Request<'_>, name: &str) -> CmdResult<String> {
    let v = req
        .headers()
        .get(name)
        .ok_or_else(|| CoreError::InvalidInput(format!("missing {name}")))?
        .to_str()
        .map_err(|_| CoreError::InvalidInput(format!("bad {name}")))?;
    Ok(percent_decode(v)?)
}

fn percent_decode(s: &str) -> Result<String, CoreError> {
    let bad = || CoreError::InvalidInput("bad percent-encoding".into());
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3).ok_or_else(bad)?;
            let hex = std::str::from_utf8(hex).map_err(|_| bad())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| bad())?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| CoreError::InvalidInput("the path is not UTF-8".into()))
}

fn body(req: &Request<'_>) -> CmdResult<Vec<u8>> {
    match req.body() {
        InvokeBody::Raw(b) if b.len() <= MAX_EXPORT => Ok(b.clone()),
        InvokeBody::Raw(_) => {
            Err(CoreError::InvalidInput("the export is larger than 256 MB".into()).into())
        }
        InvokeBody::Json(_) => Err(CoreError::InvalidInput("expected binary data".into()).into()),
    }
}

/// Write the raw body to `x-saras-path` (a granted path), atomically.
#[tauri::command]
pub async fn write_binary_file(app: AppHandle, request: Request<'_>) -> CmdResult<()> {
    let path = app
        .state::<AppState>()
        .resolve(&header(&request, "x-saras-path")?)?;
    let bytes = body(&request)?;
    blocking(move || {
        saras_file_service::atomic::write_atomic(&path, &bytes)?;
        Ok(())
    })
    .await
}

/// Wrap the PNG body in a one-page PDF of `x-saras-width` × `x-saras-height`
/// points and write it to `x-saras-path`.
#[tauri::command]
pub async fn export_pdf(app: AppHandle, request: Request<'_>) -> CmdResult<()> {
    let path = app
        .state::<AppState>()
        .resolve(&header(&request, "x-saras-path")?)?;
    let num = |n: &str| -> CmdResult<f32> {
        header(&request, n)?
            .parse::<f32>()
            .map_err(|_| CoreError::InvalidInput(format!("bad {n}")).into())
    };
    let (w, h) = (num("x-saras-width")?, num("x-saras-height")?);
    let title = header(&request, "x-saras-title").unwrap_or_default();
    let png = body(&request)?;
    blocking(move || {
        let pdf = saras_tools::pdf::png_to_pdf(&png, w, h, &title)
            .map_err(|e| CoreError::InvalidInput(e.0))?;
        saras_file_service::atomic::write_atomic(&path, &pdf)?;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn decodes_paths() {
        assert_eq!(
            percent_decode("/tmp/a%20b/%C3%A9.png").unwrap(),
            "/tmp/a b/é.png"
        );
        assert_eq!(percent_decode("C%3A%5Cx").unwrap(), "C:\\x");
        assert!(percent_decode("%zz").is_err());
        assert!(percent_decode("%C3").is_err());
    }
}
