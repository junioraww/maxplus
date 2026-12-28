pub mod bg_ipc;
pub mod camouflage;
pub mod proxy_manager;
pub mod vpn_bypass;
mod proxy_auth;
mod commands;
mod crypto;
pub mod daemon;
mod files;
pub mod media_remux;
mod media_validator;
pub mod notifications;
pub mod plugin_bg;
pub mod screen_capture;
pub mod session;
mod share;
pub mod ssl;
mod state;
mod stores;
mod video;
mod webapp_proxy;
mod webrtc_engine;
#[cfg(target_os = "windows")]
mod windows_webview;


use state::AppState;
use std::sync::Arc;
use tauri::Manager;
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{PermissionKind, PermissionResponse},
    WindowEvent,
};

#[derive(Default)]
struct CamouflageBootPlugin {
    script: Option<String>,
    app_label: Option<String>,
    icon_rgba: Option<(Vec<u8>, u32, u32)>,
}

impl<R: tauri::Runtime> tauri::plugin::Plugin<R> for CamouflageBootPlugin {
    fn name(&self) -> &'static str {
        "camouflage-boot"
    }

    fn initialize(
        &mut self,
        app: &tauri::AppHandle<R>,
        _config: serde_json::Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        if let Ok(app_dir) = app.path().app_data_dir() {
            let mut script = String::new();
            let root = stores::resolve_app_root(&app_dir.to_string_lossy());
            let global_settings = stores::generic::load_global_settings_root(&root);
            if let Some(theme_val) = global_settings.get("theme") {
                let theme_id = theme_val
                    .as_str()
                    .or_else(|| theme_val.get("mode").and_then(|v| v.as_str()))
                    .or_else(|| theme_val.get("themeId").and_then(|v| v.as_str()))
                    .or_else(|| theme_val.get("id").and_then(|v| v.as_str()));
                if let Some(tid) = theme_id {
                    let escaped_tid = serde_json::to_string(tid).unwrap_or_else(|_| "\"dark\"".to_string());
                    script.push_str(&format!("window.__MAXPLUS_THEME__ = {};\n", escaped_tid));
                }
            }

            let camo_file = app_dir.join("data").join("common").join("camouflage");
            if let Some(camo_val) = stores::storage::Storage::new(None).load(&camo_file) {
                if camo_val.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                    let label = camo_val
                        .get("appLabel")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Калькулятор")
                        .to_string();
                    self.app_label = Some(label);
                    let json_str = serde_json::to_string(&camo_val).unwrap_or_else(|_| "{}".to_string());
                    let css_json = serde_json::to_string(camouflage::CAMOUFLAGE_CSS).unwrap_or_else(|_| "\"\"".to_string());
                    script.push_str(&format!(
                        "window.__CAMOUFLAGE_BOOT__ = true;\nwindow.__CAMOUFLAGE_DATA__ = {};\nwindow.__CAMOUFLAGE_CSS__ = {};\n",
                        json_str,
                        css_json
                    ));
                    if let Some(shell_html) = camouflage::load_cached_shell(&app_dir) {
                        let escaped = serde_json::to_string(&shell_html).unwrap_or_else(|_| "\"\"".to_string());
                        script.push_str(&format!("window.__CAMOUFLAGE_HTML__ = {};\n", escaped));
                    }

                    self.icon_rgba = camouflage::load_cached_icon(&app_dir);
                }
            }

            if !script.is_empty() {
                self.script = Some(script);
            }
        }
        Ok(())
    }

    fn initialization_script(&self) -> Option<String> {
        self.script.clone()
    }

    fn window_created(&mut self, window: tauri::window::Window<R>) {
        if let Some(title) = &self.app_label {
            let _ = window.set_title(title);
        }
        #[cfg(desktop)]
        if let Some((rgba, w, h)) = &self.icon_rgba {
            let img = tauri::image::Image::new(rgba.as_slice(), *w, *h);
            let _ = window.set_icon(img);
        }
        #[cfg(not(desktop))]
        let _ = window;
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    rumax::ensure_tls_provider();
    ssl::init_ssl_certificates();
    video::start_video_proxy();
    webapp_proxy::start_webapp_proxy();

    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        if args.len() > 1 {
            share::enqueue_desktop_paths(Some(app), args.into_iter().skip(1).collect(), "single-instance");
        }
        let _ = app.get_webview_window("main").map(|w| {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
        });
    }));

    let builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_biometry::init())
        .plugin(tauri_plugin_addressbook::init())
        .plugin(tauri_plugin_gallery::init())
        .plugin(tauri_plugin_media_player::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(CamouflageBootPlugin::default());

    #[cfg(target_os = "ios")]
    let builder = builder
        .plugin(tauri_plugin_safe_area_insets_css::init())
        .plugin(tauri_plugin_ios_webview_insets::init());

    #[cfg(any(target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_android_fs::init());

    #[cfg(desktop)]
    let builder = builder
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => {
                PermissionResponse::Allow
            }
            _ => PermissionResponse::Default,
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::Focused(focused) => {
                    crate::daemon::set_app_foreground(*focused);
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let close_to_tray = false;
                    if close_to_tray {
                        window.hide().ok();
                        api.prevent_close();
                    } else {
                        crate::stores::storage::flush_pending_writes();
                        window.app_handle().exit(0);
                    }
                }
                _ => {}
            }
        });

    let builder = builder
        .setup(|app| {
            #[cfg(any(windows, target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }
            app.manage(AppState {
                crypto: Arc::new(
                    std::sync::RwLock::new(None::<state::CryptoSession>)
                ),
            });

            let handle = app.handle().clone();
            #[cfg(target_os = "android")]
            if let (Ok(data_dir), Ok(app_dir)) = (handle.path().data_dir(), handle.path().app_data_dir()) {
                notifications::android_log(
                    4,
                    "MaxPlus",
                    &format!("UI data_dir={} app_data_dir={}", data_dir.display(), app_dir.display()),
                );
                let _ = std::fs::write(
                    data_dir.join(".maxplus_root"),
                    app_dir.to_string_lossy().as_bytes(),
                );
            }
            bg_ipc::set_ui_app_handle(handle.clone());
            session::manager().set_app_handle(handle.clone());
            notifications::set_app_handle(handle.clone());
            webapp_proxy::set_app_handle(handle.clone());
            video::set_app_handle(handle.clone());
            proxy_manager::load_initial_settings(&handle);
            daemon::init_background_notifications_state(&handle);

            #[cfg(desktop)]
            {
                let show_item = MenuItem::with_id(app, "tray_show", "Показать Max+", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "tray_quit", "Выход", true, None::<&str>)?;
                let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;

                let mut tray_builder = TrayIconBuilder::new()
                    .menu(&tray_menu)
                    .show_menu_on_left_click(false)
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            if let Some(w) = tray.app_handle().get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.unminimize();
                                let _ = w.set_focus();
                            }
                        }
                    })
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "tray_show" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.unminimize();
                                let _ = w.set_focus();
                            }
                        }
                        "tray_quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    });

                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }
                let _tray = tray_builder.build(app)?;
            }

            let p_cfg = proxy_auth::get_proxy_config();
            if let Some(w) = app.get_webview_window("main") {
                let script = format!(
                    "window.__MAXPLUS_PROXY__ = {{ videoPort: {}, videoToken: '{}', webappPort: {}, webappToken: '{}' }};",
                    p_cfg.video_port, p_cfg.video_token, p_cfg.webapp_port, p_cfg.webapp_token
                );
                let _ = w.eval(&script);
            }

            #[cfg(target_os = "linux")]
            {
                use webkit2gtk::{SettingsExt, WebViewExt};
                for (_name, w) in app.webview_windows() {
                    let _ = w.with_webview(|webview| {
                        if let Some(settings) = webview.inner().settings() {
                            settings.set_enable_webrtc(true);
                            settings.set_enable_media_stream(true);
                            settings.set_enable_media(true);
                            settings.set_enable_mediasource(true);
                            settings.set_media_playback_requires_user_gesture(false);
                            settings.set_media_playback_allows_inline(true);
                        }
                    });
                }
            }

            #[cfg(desktop)]
            {
                let args: Vec<String> = std::env::args().skip(1).collect();
                if !args.is_empty() {
                    share::enqueue_desktop_paths(Some(app.handle()), args, "cli");
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::generate_device,
            commands::get_system_insets,
            commands::set_screen_brightness,
            commands::ext_api_request,
            commands::get_system_trace_info,
            commands::get_video_secret,
            commands::get_proxy_config,
            commands::init,
            commands::start_auth,
            commands::resend_auth,
            commands::check_code,
            commands::check_password,
            commands::two_factor,
            commands::register,
            commands::register_full,
            commands::check_call_status,
            commands::auth_by_track,
            commands::attach_ui_session,
            commands::detach_ui_session,
            commands::refresh_background_sessions,
            commands::register_plugin_opcode_hooks,
            commands::resolve_opcode_hook,
            commands::reload_background_plugins,
            commands::call_opcode,
            commands::logout,
            commands::disconnect_account,
            commands::disconnect,
            commands::send_message,
            commands::add_reaction,
            commands::remove_reaction,
            commands::pin_message,
            commands::get_pinned_message_states,
            commands::get_pinned_messages,
            commands::update_pinned_messages,
            commands::delete_message,
            commands::delete_messages,
            commands::edit_message,
            commands::get_detailed_reactions,
            commands::set_token,
            commands::fetch_contacts,
            commands::fetch_presence,
            commands::fetch_history,
            commands::get_chats_list,
            commands::get_by_phone,
            commands::add_contact,
            commands::import_phonebook_contacts,
            commands::remove_contact,
            commands::get_contact_photos,
            commands::remove_contact_photo,
            commands::get_video_by_id,
            commands::get_file_by_id,
            commands::request_transcription,
            commands::get_complaint_reasons,
            commands::send_complaint,
            commands::read_message,
            commands::search_public,
            commands::search_msg,
            commands::search_chat_messages,
            commands::get_chats,
            commands::get_chat_media,
            commands::get_sessions,
            commands::close_all_sessions,
            commands::get_photo_upload,
            commands::get_video_upload,
            commands::get_file_upload,
            commands::get_audio_upload,
            commands::get_video_note_upload,
            commands::get_story_photo_upload,
            commands::get_story_video_upload,
            commands::get_stories_feed,
            commands::get_stories_list_by_owners,
            commands::get_stories_by_owners,
            commands::get_stories_by_id,
            commands::get_stories_history,
            commands::get_story_stats,
            commands::get_story_detailed_stats,
            commands::react_story,
            commands::mark_story_read,
            commands::send_story,
            commands::edit_story,
            commands::delete_stories,
            commands::update_profile,
            commands::set_profile_photo,
            commands::create_group,
            commands::create_channel,
            commands::delete_chat,
            commands::resolve_channel_by_name,
            commands::join_channel,
            commands::leave_channel,
            commands::set_channel_access,
            commands::revoke_channel_invite_link,
            commands::set_channel_comments,
            commands::set_channel_options,
            commands::transfer_channel_ownership,
            commands::grant_channel_admin,
            commands::revoke_channel_admin,
            commands::leave_group,
            commands::change_group_profile,
            commands::set_chat_photo,
            commands::refresh_invite_link,
            commands::fetch_group_members,
            commands::search_group_members,
            commands::add_group_members,
            commands::kick_group_member,
            commands::grant_group_admin,
            commands::revoke_group_admin,
            commands::set_group_options,
            commands::fetch_join_requests,
            commands::confirm_join_requests,
            commands::decline_join_requests,
            commands::purge_chat_history,
            commands::get_calls,
            commands::sync_contacts,
            commands::call,
            commands::set_chats_for_telemetry,
            commands::send_button_callback,
            commands::send_bot_start,
            commands::get_bot_info,
            commands::get_chat_bot_commands,
            commands::suspend_bot,
            commands::set_chat_mute,
            commands::update_user_settings,
            commands::get_user_settings,
            commands::get_blacklist,
            commands::add_to_blacklist,
            commands::remove_from_blacklist,
            commands::set_contact_stories_hidden,
            commands::get_folders,
            commands::get_folder_by_id,
            commands::update_folder,
            commands::reorder_folders,
            commands::delete_folders,
            commands::get_sticker_sections,
            commands::get_favorite_stickers,
            commands::get_animoji_sets,
            commands::get_reactions,
            commands::get_assets_section,
            commands::get_assets_by_ids,
            commands::add_favorite_sticker_set,
            commands::remove_favorite_sticker_set,
            commands::move_asset,
            commands::resolve_link,
            commands::send_sticker_message,
            commands::open_web_app,
            commands::share_phone_with_bot,
            commands::submit_external_callback,
            commands::vote_poll,
            commands::get_poll_updates,
            commands::get_poll_voters,
            commands::set_presence,
            files::download,
            files::upload,
            files::pick,
            files::read_file,
            files::write_file_string,
            files::write_file_bytes,
            files::append_file_bytes,
            files::finalize_call_recording,
            files::save_trace_zip,
            files::save_trace_archive,
            files::save_temp_media,
            files::prepare_video_for_preview,
            files::crop_video_note,
            files::bake_video_edits,
            files::cache_url,
            files::fetch_url_text,
            files::fetch_url_bytes,
            files::download_to_path,
            files::check_media_permission,
            files::check_media_permission_state,
            files::request_media_permission,
            files::request_media_permission_state,
            files::open_media_settings,
            files::get_recent_media,
            files::get_media_albums,
            files::resolve_media_file,
            share::consume_pending_share,
            share::clear_shared_intake_cache,
            media_validator::validate_media_batch,
            media_validator::sanitize_mp4_edit_list,
            media_validator::calculate_ogg_crc,
            stores::accounts::accounts_get,
            stores::accounts::accounts_add,
            stores::accounts::account_get,
            stores::accounts::account_delete,
            stores::accounts::account_contact,
            stores::accounts::current_get,
            stores::accounts::current_set,
            stores::accounts::current_account_meta,
            stores::accounts::set_encryption,
            stores::accounts::set_hardware_encryption,
            stores::accounts::generate_hardware_key,
            stores::accounts::decrypt_account_hardware,
            stores::accounts::get_database_files_count,
            stores::accounts::decrypt_account,
            stores::accounts::account_update_token,
            stores::accounts::account_set_meta,
            stores::accounts::account_set_preview,
            stores::accounts::lock_crypto_session,
            stores::chats::get_contact,
            stores::chats::set_contact,
            stores::chats::get_contacts,
            stores::chats::save_chats,
            stores::chats::load_chats,
            stores::chats::get_chat_settings,
            stores::chats::set_chat_settings,
            stores::messages::load_messages,
            stores::messages::update_messages,
            stores::messages::mark_message_deleted,
            stores::messages::remove_message_from_storage,
            stores::messages::clear_local_messages,
            stores::cache::get_cached_file,
            stores::cache::set_cached_file,
            stores::cache::delete_chat_cache,
            stores::cache::delete_safe_avatars_cache,
            stores::generic::common_store_load,
            stores::generic::common_store_save,
            stores::generic::chat_wallpaper_save_image,
            stores::generic::chat_wallpaper_delete_file,
            stores::generic::chat_wallpaper_read_base64,
            stores::generic::chat_wallpaper_motion_start,
            stores::generic::chat_wallpaper_motion_stop,
            stores::generic::webapp_storage_save_key,
            stores::generic::webapp_storage_get_key,
            stores::generic::webapp_storage_clear,
            stores::generic::webapp_storage_get_keys,
            stores::generic::webapp_biometry_get,
            stores::generic::webapp_biometry_set,
            stores::generic::plugin_storage_set,
            stores::generic::plugin_storage_get,
            stores::generic::plugin_storage_get_all,
            stores::generic::plugin_storage_clear,
            stores::generic::plugin_account_storage_set,
            stores::generic::plugin_account_storage_get,
            stores::generic::plugin_account_storage_get_all,
            stores::generic::plugin_account_storage_clear,
            stores::generic::plugin_vault_set,
            stores::generic::plugin_vault_get,
            stores::generic::plugin_vault_list_keys,
            stores::generic::plugin_vault_clear,
            notifications::show_notification,
            notifications::cancel_notification,
            notifications::reset_privacy_notifications,
            notifications::update_call_notification_config,
            notifications::cancel_call_notification,
            notifications::reject_call,
            notifications::show_ongoing_call_notification,
            notifications::cancel_ongoing_call_notification,
            notifications::is_standalone_mode,
            notifications::get_push_token,
            notifications::check_pending_open_chat,
            notifications::check_pending_call_action,
            notifications::set_app_locked,
            notifications::reset_locked_notification_counter,
            webapp_proxy::set_webapp_filter_rules,
            webapp_proxy::get_webapp_filter_rules,
            webapp_proxy::get_webapp_ram_logs,
            webapp_proxy::clear_webapp_ram_logs,
            crypto::commands::batch_decrypt_messages,
            crypto::commands::batch_decrypt_bytes,
            crypto::commands::pack_message_bytes,
            crypto::commands::encrypt_message,
            crypto::commands::init_e2e_handshake,
            crypto::commands::accept_e2e_handshake,
            crypto::commands::process_e2e_accept,
            crypto::commands::disable_e2e_session,
            crypto::commands::verify_e2e_handshake_packet,
            crypto::commands::get_chat_encryption_info,
            crypto::commands::get_call_encryption_fingerprint,
            crypto::commands::get_dictionary_summary,
            crypto::commands::set_dictionary_url,
            crypto::commands::encrypt_media_file,
            crypto::commands::decrypt_media_file,
            crypto::commands::cache_encrypted_media,
            crypto::commands::register_media_cache,
            crypto::commands::generate_call_pq_keypair,
            crypto::commands::encapsulate_call_pq,
            crypto::commands::decapsulate_call_pq,
            proxy_manager::fetch_proxy_config,
            proxy_manager::update_proxy_config,
            proxy_manager::ping_proxy_endpoint,
            proxy_manager::query_vpn_condition,
            proxy_manager::switch_vpn_bypass,
            daemon::get_background_notifications_enabled,
            daemon::set_background_notifications_enabled,
            commands::exit_app,
            commands::proxy_http_request,
            commands::parse_mxp,
            commands::begin_call,
            commands::begin_group_call,
            commands::set_camouflage_icon,
            commands::restore_camouflage_icon,
            commands::save_camouflage_shell,
            commands::open_conference,
            commands::enter_call_by_link,
            commands::make_call_invite_link,
            commands::erase_call_records,
            commands::decode_call_push,
            screen_capture::start_android_screen_capture,
            screen_capture::stop_android_screen_capture,
            webrtc_engine::commands::webrtc_create,
            webrtc_engine::commands::webrtc_create_offer,
            webrtc_engine::commands::webrtc_create_answer,
            webrtc_engine::commands::webrtc_set_local_description,
            webrtc_engine::commands::webrtc_set_remote_description,
            webrtc_engine::commands::webrtc_add_ice_candidate,
            webrtc_engine::commands::webrtc_set_camera_enabled,
            webrtc_engine::commands::webrtc_set_mic_muted,
            webrtc_engine::commands::webrtc_listen_video,
            webrtc_engine::commands::webrtc_listen_audio,
            webrtc_engine::commands::webrtc_set_use_stubs,
            webrtc_engine::commands::webrtc_listen_candidates,
            webrtc_engine::commands::webrtc_listen_state,
            webrtc_engine::commands::webrtc_create_data_channel,
            webrtc_engine::commands::webrtc_send_data_channel,
            webrtc_engine::commands::webrtc_listen_data_channel,
            webrtc_engine::commands::webrtc_close,
            webrtc_engine::commands::webrtc_set_encryption_keys,
            webrtc_engine::call_ws::call_ws_connect,
            webrtc_engine::call_ws::call_ws_send,
            webrtc_engine::call_ws::call_ws_close,
            webrtc_engine::turn_relay::turn_relay_start,
            webrtc_engine::turn_relay::turn_relay_stop,
        ]);

    match builder.build(tauri::generate_context!()) {
        Ok(app) => {
            app.run(|app_handle, event| {
                #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
                if let tauri::RunEvent::Opened { urls } = &event {
                    let file_urls: Vec<String> = urls
                        .iter()
                        .filter(|u| u.scheme() == "file")
                        .map(|u| u.to_string())
                        .collect();
                    if !file_urls.is_empty() {
                        share::enqueue_desktop_paths(Some(app_handle), file_urls, "opened");
                    }
                }
                #[cfg(target_os = "android")]
                if let tauri::RunEvent::Exit = event {
                    crate::stores::storage::flush_pending_writes();
                    std::process::exit(0);
                }
                #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
                let _ = (app_handle, event);
            });
        }
        Err(err) => {
            #[cfg(target_os = "windows")]
            windows_webview::handle_startup_error(&err);
            #[cfg(not(target_os = "windows"))]
            panic!("error while running tauri application: {err}");
        }
    }
}
