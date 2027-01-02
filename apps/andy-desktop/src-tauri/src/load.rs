//! How busy this computer is, asked of the system. Only read while the owner lends it.
use andy_core::worker::{Load, Probe};
use std::{path::PathBuf, sync::{Arc, Mutex}, time::Duration};
use sysinfo::{Disks, System};

/// Seconds since a key or the mouse was last touched.
#[cfg(windows)]
fn idle() -> Option<u64> {
    use windows::Win32::{System::SystemInformation::GetTickCount, UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO}};
    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // Both clocks start over after 49 days, and the difference stays right.
    unsafe { GetLastInputInfo(&mut last).as_bool().then(|| u64::from(GetTickCount().wrapping_sub(last.dwTime)) / 1000) }
}
#[cfg(not(windows))]
fn idle() -> Option<u64> { Some(0) }

/// A game or a render shows here first. Only asked once nobody is at the keyboard, so it never costs a frame.
fn gpu() -> Option<f64> {
    let mut ask = std::process::Command::new("nvidia-smi");
    ask.args(["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"]);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut ask, 0x0800_0000);
    let said = ask.output().ok().filter(|done| done.status.success())?;
    String::from_utf8_lossy(&said.stdout).lines().filter_map(|line| line.trim().parse::<f64>().ok()).reduce(f64::max).map(|percent| percent / 100.0)
}

pub fn probe(home: PathBuf) -> Probe {
    let system = Mutex::new(System::new());
    Arc::new(move || {
        let mut system = system.lock().unwrap();
        system.refresh_cpu_usage();
        std::thread::sleep(Duration::from_millis(250));
        system.refresh_cpu_usage();
        system.refresh_memory();
        let disks = Disks::new_with_refreshed_list();
        // The folder sits on the disk with the longest matching start.
        let disk = disks.iter().filter(|disk| home.starts_with(disk.mount_point())).max_by_key(|disk| disk.mount_point().as_os_str().len());
        let idle = idle();
        Load {
            idle, full_screen: andy_core::machine::full_screen(), cpu: f64::from(system.global_cpu_usage()) / 100.0, gpu: if idle.is_some_and(|s| s > 60) { gpu() } else { None },
            ram: system.total_memory(), ram_free: system.available_memory(), disk_free: disk.map_or(0, |disk| disk.available_space()), cores: system.cpus().len(),
        }
    })
}
