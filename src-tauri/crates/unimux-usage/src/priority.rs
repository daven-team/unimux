//! Lowers the scheduling priority of the calling thread, for the ledger's background work (the worker and the
//! transcript scan threads), so a large backfill never competes with the UI.

/// Windows: `THREAD_PRIORITY_BELOW_NORMAL`; macOS: the utility QoS class; elsewhere nothing to do.
pub fn lower_current_thread_priority() -> Result<(), String> {
    imp::lower()
}

#[cfg(windows)]
mod imp {
    use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};

    pub fn lower() -> Result<(), String> {
        // SAFETY: `GetCurrentThread` returns a pseudo handle that is always valid for the calling thread and needs no
        // closing; no memory is passed.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) }.map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "macos")]
mod imp {
    pub fn lower() -> Result<(), String> {
        // SAFETY: changes the QoS class of the calling thread only; no memory is passed.
        let rc = unsafe { libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0) };
        if rc == 0 { Ok(()) } else { Err(format!("pthread_set_qos_class_self_np failed with {rc}")) }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    pub fn lower() -> Result<(), String> {
        Ok(())
    }
}
