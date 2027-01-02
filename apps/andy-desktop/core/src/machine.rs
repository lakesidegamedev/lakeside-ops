//! What lent work may use of this computer, and whether Andy opens with Windows.
//!
//! Work may run while the owner is here, or playing, as long as there is room.
//! It then keeps to a quarter of the processor, at the end a game uses least.
//! Windows enforces the limits itself: everything a job starts sits in one job object, so a build cannot go over
//! them however many programs it opens, and nothing of it outlives Andy.
use serde_json::{json, Value};

const GB: u64 = 1024 * 1024 * 1024;

/// How much of the processor and memory lent work may have. The owner picks one of three for an empty chair.
/// `aside` keeps it on the last cores, away from what the owner is doing.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Limits { pub cpu: f64, pub ram: u64, pub aside: bool }

impl Limits {
    pub fn of(choice: &Value, ram: u64) -> Self {
        let (cpu, most, part) = match choice.as_str() { Some("light") => (0.25, 10, 0.25), Some("most") => (0.75, 32, 0.5), _ => (0.5, 16, 0.35) };
        Self { cpu, ram: ((ram as f64 * part) as u64).min(most * GB).max(4 * GB), aside: false }
    }
    /// The same, for somebody who is at the keyboard or playing.
    pub fn shared(self) -> Self { Self { cpu: self.cpu.min(0.25), aside: true, ..self } }
    /// Which of the processor's threads it may run on, one bit each. Everything when nobody is here.
    pub fn threads(&self, cores: usize) -> usize {
        let cores = cores.clamp(1, usize::BITS as usize);
        let all = usize::MAX >> (usize::BITS as usize - cores);
        if !self.aside { return all; }
        let mine = ((cores as f64 * self.cpu) as usize).clamp(1, cores);
        all & !((1usize << (cores - mine)) - 1)
    }
    /// Programs that would otherwise start one helper for every core are told how many they have.
    pub fn told(&self, cores: usize) -> Vec<(&'static str, String)> {
        let cores = ((cores as f64 * self.cpu) as usize).max(1);
        let helpers = (cores / 2).clamp(1, (self.ram / (2 * GB)) as usize).to_string();
        vec![
            ("GOMAXPROCS", cores.to_string()), ("CARGO_BUILD_JOBS", cores.to_string()), ("VITEST_MAX_WORKERS", helpers.clone()),
            ("VITEST_MAX_FORKS", helpers.clone()), ("VITEST_MAX_THREADS", helpers), ("TYPECHECK_CONCURRENCY", if self.ram >= 14 * GB { "2" } else { "1" }.into()),
        ]
    }
    pub fn state(choice: &Value) -> Value { json!(choice.as_str().filter(|c| matches!(*c, "light" | "most")).unwrap_or("half")) }
}

#[cfg(windows)]
mod system {
    use super::Limits;
    use std::{ffi::c_void, sync::OnceLock};
    use windows::{core::{w, PCWSTR}, Win32::{
        Foundation::HANDLE,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectCpuRateControlInformation, JobObjectExtendedLimitInformation, SetInformationJobObject,
                JOBOBJECT_CPU_RATE_CONTROL_INFORMATION, JOBOBJECT_CPU_RATE_CONTROL_INFORMATION_0, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_CPU_RATE_CONTROL_ENABLE,
                JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP, JOB_OBJECT_LIMIT_AFFINITY, JOB_OBJECT_LIMIT_JOB_MEMORY, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_PRIORITY_CLASS,
            },
            Registry::{RegDeleteKeyValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ},
            Threading::IDLE_PRIORITY_CLASS,
        },
        UI::Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN},
    }};

    struct Fence(HANDLE);
    // A handle is a number that any thread may use.
    unsafe impl Send for Fence {}
    unsafe impl Sync for Fence {}
    static FENCE: OnceLock<Option<Fence>> = OnceLock::new();

    fn fence() -> Option<HANDLE> { FENCE.get_or_init(|| unsafe { CreateJobObjectW(None, PCWSTR::null()).ok().map(Fence) }).as_ref().map(|f| f.0) }

    /// Puts a fresh process inside the limits. False when Windows would not, and then it must not run.
    pub fn hold(process: *mut c_void, limits: Limits) -> bool {
        limit(limits) && fence().is_some_and(|fence| unsafe { AssignProcessToJobObject(fence, HANDLE(process)) }.is_ok())
    }

    /// Takes hold at once, also for what already runs.
    pub fn limit(limits: Limits) -> bool {
        let Some(fence) = fence() else { return false };
        let mut room = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        room.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_AFFINITY | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PRIORITY_CLASS;
        room.BasicLimitInformation.PriorityClass = IDLE_PRIORITY_CLASS.0;
        room.BasicLimitInformation.Affinity = limits.threads(std::thread::available_parallelism().map_or(1, usize::from));
        room.JobMemoryLimit = limits.ram as usize;
        // In hundredths of a percent of the whole processor.
        let pace = JOBOBJECT_CPU_RATE_CONTROL_INFORMATION {
            ControlFlags: JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP,
            Anonymous: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION_0 { CpuRate: (limits.cpu * 10_000.0) as u32 },
        };
        unsafe {
            SetInformationJobObject(fence, JobObjectExtendedLimitInformation, (&raw const room).cast(), size_of_val(&room) as u32).is_ok()
                && SetInformationJobObject(fence, JobObjectCpuRateControlInformation, (&raw const pace).cast(), size_of_val(&pace) as u32).is_ok()
        }
    }

    /// A game or a film fills the screen. A game played with a controller shows here, and not at the keyboard.
    pub fn full_screen() -> bool {
        unsafe { SHQueryUserNotificationState() }.is_ok_and(|state| [QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_PRESENTATION_MODE].contains(&state))
    }

    const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    pub fn open_at_start(on: bool) {
        unsafe {
            if !on { let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN, w!("Andy")); return; }
            let Ok(program) = std::env::current_exe() else { return };
            let line: Vec<u16> = format!("\"{}\" --quiet", program.display()).encode_utf16().chain([0]).collect();
            let _ = RegSetKeyValueW(HKEY_CURRENT_USER, RUN, w!("Andy"), REG_SZ.0, Some(line.as_ptr().cast()), (line.len() * 2) as u32);
        }
    }
}

#[cfg(not(windows))]
mod system {
    pub fn limit(_: super::Limits) -> bool { true }
    pub fn full_screen() -> bool { false }
    pub fn open_at_start(_: bool) {}
}

pub use system::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_sets_what_builds_may_have() {
        let half = Limits::of(&Value::Null, 64 * GB);
        assert_eq!(half, Limits { cpu: 0.5, ram: 16 * GB, aside: false });
        assert_eq!(Limits::of(&json!("light"), 64 * GB), Limits { cpu: 0.25, ram: 10 * GB, aside: false });
        // Somebody is here: a quarter at most, on the last six of 24 threads.
        assert_eq!((half.shared().cpu, half.shared().threads(24)), (0.25, 0xFC_0000));
        assert_eq!((half.threads(24), half.threads(64), half.shared().threads(1)), (0xFF_FFFF, usize::MAX, 1));
        assert_eq!(Limits::of(&json!("half"), 32 * GB).ram / GB, 11);
        let told = half.told(24);
        assert!(told.contains(&("GOMAXPROCS", "12".into())) && told.contains(&("VITEST_MAX_WORKERS", "6".into())), "{told:?}");
        assert_eq!(Limits::state(&json!("everything")), "half");
    }
}
