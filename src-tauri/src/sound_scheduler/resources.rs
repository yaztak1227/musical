use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct Budget {
    volume: PathBuf,
    measured: Option<Instant>,
    limit: usize,
}

impl Budget {
    pub fn limit(&mut self, db: &Path) -> usize {
        if self.volume != db
            || self
                .measured
                .is_none_or(|at| at.elapsed() >= Duration::from_secs(60))
        {
            self.volume = db.to_owned();
            self.limit = probe(db).unwrap_or(1);
            self.measured = Some(Instant::now());
        }
        self.limit
    }
}

fn workers(on_ac: bool, local_ssd: bool, low_power: bool, cpus: usize, load: f64) -> usize {
    if low_power
        || !on_ac
        || !local_ssd
        || cpus < 4
        || !load.is_finite()
        || load >= cpus as f64 * 0.75
    {
        1
    } else if cpus >= 8 && load < cpus as f64 * 0.5 {
        4
    } else {
        2
    }
}

#[cfg(target_os = "macos")]
fn probe(db: &Path) -> Option<usize> {
    use std::process::Command;
    fn read(cmd: &mut Command) -> Option<String> {
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        String::from_utf8(out.stdout).ok()
    }
    let ac = read(Command::new("/usr/bin/pmset").arg("-g").arg("batt"))?
        .lines()
        .next()?
        .contains("AC Power");
    if !ac {
        return Some(1);
    }
    let settings = read(Command::new("/usr/bin/pmset").arg("-g"))?;
    let low_power = settings.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        if !matches!(words.next(), Some("lowpowermode" | "powermode")) {
            return None;
        }
        Some(words.next()? == "1")
    })?;
    let devices = read(Command::new("/bin/df").arg("-P").arg(db))?;
    let device = devices.lines().nth(1)?.split_whitespace().next()?;
    if !device.starts_with("/dev/disk") {
        return Some(1);
    }
    let details = read(Command::new("/usr/sbin/diskutil").args(["info", "-plist", device]))?;
    let solid = details
        .split_once("<key>SolidState</key>")?
        .1
        .trim_start()
        .starts_with("<true/>");
    let averages = read(Command::new("/usr/sbin/sysctl").args(["-n", "vm.loadavg"]))?;
    let load = averages
        .trim_start_matches('{')
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    Some(workers(
        ac,
        solid,
        low_power,
        std::thread::available_parallelism().ok()?.get(),
        load,
    ))
}

#[cfg(target_os = "windows")]
fn probe(db: &Path) -> Option<usize> {
    use std::{os::windows::process::CommandExt, process::Command};
    let drive = db.to_str()?.trim_start_matches(r"\\?\");
    let letter = drive.chars().next()?;
    if !letter.is_ascii_alphabetic() || !drive[1..].starts_with(':') {
        return Some(1);
    }
    // The drive letter is passed as data. Don't interpolate a user path into a script.
    let out=Command::new("powershell.exe")
        .creation_flags(0x08000000)
        .env("MUSICAL_VOLUME",letter.to_string())
        .args(["-NoProfile","-NonInteractive","-Command",r#"
            $ErrorActionPreference='Stop'
            Add-Type -AssemblyName System.Windows.Forms
            if ([System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -ne 'Online') {exit 1}
            $disk=Get-Partition -DriveLetter $env:MUSICAL_VOLUME | Get-Disk
            if (!$disk -or $disk.BusType -match 'iSCSI|Fibre Channel') {exit 1}
            $physical=Get-PhysicalDisk | Where-Object { $_.DeviceId -eq $disk.Number }
            if ($physical.MediaType -ne 'SSD') {exit 1}
            (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
        "#]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let load = String::from_utf8(out.stdout)
        .ok()?
        .trim()
        .parse::<f64>()
        .ok()?;
    let cpus = std::thread::available_parallelism().ok()?.get();
    Some(workers(true, true, false, cpus, load * cpus as f64 / 100.))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn probe(_: &Path) -> Option<usize> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn load_and_power_cap_concurrency() {
        assert_eq!(workers(true, true, false, 8, 1.), 4);
        assert_eq!(workers(true, true, false, 8, 5.), 2);
        assert_eq!(workers(true, true, false, 8, 7.), 1);
        assert_eq!(workers(true, true, true, 8, 0.), 1);
        assert_eq!(workers(false, true, false, 8, 0.), 1);
        assert_eq!(workers(true, false, false, 8, 0.), 1);
    }
}
