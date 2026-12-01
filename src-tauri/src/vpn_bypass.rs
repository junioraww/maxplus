pub fn is_vpn_detected() -> bool {
    #[cfg(target_os = "android")]
    {
        jni_call_check_vpn().unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

pub fn apply_physical_network_route() -> bool {
    #[cfg(target_os = "android")]
    {
        jni_call_route_physical().unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

pub fn reset_physical_network_route() -> bool {
    #[cfg(target_os = "android")]
    {
        jni_call_detach_route().unwrap_or(true)
    }
    #[cfg(not(target_os = "android"))]
    {
        true
    }
}

#[cfg(target_os = "android")]
fn call_main_activity_bool(method: &jni::strings::JNIStr) -> Option<bool> {
    let vm = crate::notifications::GLOBAL_JVM.get()?;
    vm.attach_current_thread(|env| -> Result<bool, jni::errors::Error> {
        let res = if let Some(global_cls) = crate::notifications::GLOBAL_MAIN_ACTIVITY_CLASS.get() {
            env.call_static_method(global_cls, method, jni::jni_sig!("()Z"), &[])?
                .z()?
        } else {
            let main_class = env.find_class(jni::jni_str!("me/junioraww/max/MainActivity"))?;
            env.call_static_method(main_class, method, jni::jni_sig!("()Z"), &[])?
                .z()?
        };
        Ok(res)
    })
    .ok()
}

#[cfg(target_os = "android")]
fn jni_call_check_vpn() -> Option<bool> {
    call_main_activity_bool(jni::jni_str!("checkVpnTunnelState"))
}

#[cfg(target_os = "android")]
fn jni_call_route_physical() -> Option<bool> {
    call_main_activity_bool(jni::jni_str!("routeProcessDirectPhysicalNetwork"))
}

#[cfg(target_os = "android")]
fn jni_call_detach_route() -> Option<bool> {
    call_main_activity_bool(jni::jni_str!("detachProcessNetworkRoute"))
}
