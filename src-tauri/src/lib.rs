mod storage;
mod dbf;
mod price_updates;
mod psd;
mod offers;
mod scantech;
mod conductor;
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(storage::Access::default())
        .manage(dbf::DbfAccess::default())
        .manage(price_updates::PriceUpdates::default())
        .manage(psd::PsdAccess::default())
        .manage(offers::ExcelAccess::default())
        .setup(|app| {
            if let (Some(icon), Some(window)) = (
                app.default_window_icon().cloned(),
                tauri::Manager::get_webview_window(app, "main"),
            ) {
                let _ = window.set_icon(icon);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            storage::files,
            dbf::choose_dbf,
            dbf::read_dbf,
            psd::choose_psd,
            psd::read_psd,
            psd::read_psd_path,
            offers::choose_excel,
            offers::read_excel,
            offers::offer_campaigns,
            scantech::detect_photoshop,
            scantech::choose_scantech_psd_folder,
            scantech::choose_scantech_export_folder,
            scantech::scan_scantech_psd_folder,
            scantech::scantech_campaigns,
            scantech::write_scantech_psd,
            scantech::export_scantech_psds,
            scantech::open_in_photoshop,
            scantech::resolve_unique_export_subfolder,
            scantech::open_folder_in_explorer,
            price_updates::prepare_price_updates,
            price_updates::prepare_price_restore,
            price_updates::commit_price_updates,
            price_updates::list_price_history,
            price_updates::discard_price_plan,
            conductor::choose_conductor_files,
            conductor::choose_conductor_folder,
            conductor::scan_conductor_folder,
            conductor::read_conductor_cartaz,
            conductor::read_conductor_psd
        ])
        .run(tauri::generate_context!())
        .expect("Erro ao iniciar Skalee Cartazes A5");
}
