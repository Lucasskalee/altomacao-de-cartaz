use std::{collections::HashSet, fs, path::PathBuf, sync::Mutex};
use tauri::ipc::Response;

#[derive(Default)]
pub struct PsdAccess(Mutex<HashSet<PathBuf>>);

fn error(value: impl std::fmt::Display) -> String { format!("Não foi possível ler o PSD: {value}") }
pub(crate) fn validate_path(path: &std::path::Path) -> Result<(), String> {
    if path.extension().and_then(|value| value.to_str()).map(|value| value.eq_ignore_ascii_case("psd")) != Some(true) { return Err("Selecione um arquivo .psd.".into()); }
    let size = fs::metadata(path).map_err(error)?.len();
    if size < 26 || size > 120 * 1024 * 1024 { return Err("O PSD deve ter entre 26 bytes e 120 MB.".into()); }
    Ok(())
}

#[tauri::command]
pub async fn choose_psd(
    access: tauri::State<'_, PsdAccess>,
    storage_access: tauri::State<'_, crate::storage::Access>,
) -> Result<Option<String>, String> {
    let chosen = rfd::AsyncFileDialog::new().add_filter("Arte do Photoshop", &["psd"]).pick_file().await;
    let Some(file) = chosen else { return Ok(None); };
    let path = file.path().canonicalize().map_err(error)?;
    validate_path(&path)?;
    access.0.lock().map_err(error)?.insert(path.clone());
    let _ = storage_access.authorize_document_family(&path);
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn read_psd(access: tauri::State<'_, PsdAccess>, path: String) -> Result<Response, String> {
    let path = PathBuf::from(path).canonicalize().map_err(error)?;
    let selected = access.0.lock().map_err(error)?.clone();
    if !selected.contains(&path) { return Err("Selecione o PSD pelo diálogo nativo antes de importá-lo.".into()); }
    validate_path(&path)?;
    let bytes = fs::read(&path).map_err(error)?;
    if bytes.get(0..4) != Some(b"8BPS") { return Err("Arquivo inválido: assinatura PSD não encontrada.".into()); }
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn read_psd_path(
    access: tauri::State<'_, PsdAccess>,
    storage_access: tauri::State<'_, crate::storage::Access>,
    path: String,
) -> Result<Response, String> {
    let path = PathBuf::from(path).canonicalize().map_err(error)?;
    validate_path(&path)?;
    let bytes = fs::read(&path).map_err(error)?;
    if bytes.get(0..4) != Some(b"8BPS") { return Err("Arquivo inválido: assinatura PSD não encontrada.".into()); }
    access.0.lock().map_err(error)?.insert(path.clone());
    let _ = storage_access.authorize_document_family(&path);
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_wrong_extension_and_large_files() {
        let dir = tempfile::tempdir().unwrap();
        let wrong = dir.path().join("arte.txt"); fs::write(&wrong, vec![0u8; 26]).unwrap();
        assert!(validate_path(&wrong).is_err());
        let tiny = dir.path().join("arte.psd"); fs::write(&tiny, b"8BPS").unwrap();
        assert!(validate_path(&tiny).is_err());
    }
}
