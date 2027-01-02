//! Dictation that stays on this computer: a recorder the system already has,
//! then whisper.cpp. And reading replies aloud with the system's own voice.

use crate::agents::find;
use crate::loom::{home, Loom, Res};
use crate::system::run;
use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Voice {
    recording: Mutex<Option<Child>>,
    speaking: Mutex<Option<Child>>,
}

impl Loom {
    fn recorder(&self) -> Option<(PathBuf, Vec<String>)> {
        let own = |list: &[&str]| list.iter().map(|s| s.to_string()).collect();
        // Whisper wants 16 kHz mono.
        if let Some(p) = find("arecord", &self.path) {
            return Some((p, own(&["-q", "-f", "S16_LE", "-r", "16000", "-c", "1"])));
        }
        if let Some(p) = find("rec", &self.path) {
            return Some((p, own(&["-q", "-r", "16000", "-c", "1", "-b", "16"])));
        }
        let input: &[&str] = if cfg!(target_os = "macos") { &["-f", "avfoundation", "-i", ":0"] } else { &["-f", "pulse", "-i", "default"] };
        let p = find("ffmpeg", &self.path).filter(|_| cfg!(unix))?;
        Some((p, [own(&["-loglevel", "error", "-y"]), own(input), own(&["-ar", "16000", "-ac", "1"])].concat()))
    }

    fn whisper(&self) -> Option<PathBuf> {
        ["whisper-cli", "whisper-cpp"].iter().find_map(|n| find(n, &self.path))
    }

    /// The model you chose, or the first one found in the usual places.
    fn model(&self) -> Option<PathBuf> {
        let chosen = self.lock().settings.get("voiceModel").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from);
        if chosen.is_some() {
            return chosen.filter(|p| p.is_file());
        }
        [self.dir.join("models"), home().join(".cache/whisper.cpp"), home().join("whisper.cpp/models")].iter().find_map(|dir| {
            std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
                let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                name.starts_with("ggml-") && name.ends_with(".bin") && !name.contains("for-tests")
            })
        })
    }

    pub fn voice_state(&self) -> Value {
        json!({
            "recorder": self.recorder().map(|r| r.0), "whisper": self.whisper(), "model": self.model(),
            "speaker": self.speaker().map(|s| s.0), "models": self.dir.join("models"),
        })
    }

    pub fn listen(&self) -> Res<()> {
        self.whisper().ok_or("Dictation needs whisper.cpp: install whisper-cli so it is on your PATH")?;
        self.model().ok_or("Dictation needs a Whisper model. Choose one under Settings, Voice.")?;
        let (program, mut args) = self.recorder().ok_or("Dictation needs a recorder: arecord, sox or ffmpeg")?;
        let mut recording = self.voice.recording.lock().unwrap();
        if let Some(mut old) = recording.take() {
            let _ = old.kill();
            let _ = old.wait();
        }
        args.push(self.dir.join("dictation.wav").to_string_lossy().into_owned());
        let mut child = heddle::helper(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Could not record: {e}"))?;
        std::thread::sleep(Duration::from_millis(250));
        if child.try_wait().ok().flatten().is_some() {
            return Err("Recording stopped at once. Check that a microphone is connected and allowed.".into());
        }
        *recording = Some(child);
        Ok(())
    }

    /// Stop recording. Returns the words, or nothing if cancelled.
    pub fn heard(&self, keep: bool) -> Res<String> {
        let mut child = self.voice.recording.lock().unwrap().take().ok_or("Nothing is being recorded")?;
        let file = self.dir.join("dictation.wav");
        // An interrupt lets the recorder finish the file.
        #[cfg(unix)]
        // SAFETY: signals a child we own and have not reaped yet.
        unsafe {
            libc::kill(child.id() as i32, libc::SIGINT);
        }
        let started = Instant::now();
        while cfg!(unix) && child.try_wait().ok().flatten().is_none() && started.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = child.kill();
        let _ = child.wait();
        let words = if keep {
            let (whisper, model) = (self.whisper().ok_or("whisper-cli is gone")?, self.model().ok_or("The Whisper model is gone")?);
            let (model, wav) = (model.to_string_lossy(), file.to_string_lossy());
            run(&whisper, &["-m", &model, "-f", &wav, "-nt", "-np", "-l", "auto"], &self.dir, &self.path, Duration::from_secs(120))
        } else {
            Ok(String::new())
        };
        let _ = std::fs::remove_file(&file);
        let words = words?.split_whitespace().collect::<Vec<_>>().join(" ");
        Ok(if words == "[BLANK_AUDIO]" { String::new() } else { words })
    }

    fn speaker(&self) -> Option<(PathBuf, Vec<&'static str>)> {
        [("say", vec!["-f", "-"]), ("spd-say", vec!["-e", "-w"]), ("espeak-ng", vec!["--stdin"]), ("espeak", vec!["--stdin"])]
            .into_iter()
            .find_map(|(name, args)| Some((find(name, &self.path)?, args)))
    }

    /// Read text aloud, or stop with empty text.
    pub fn speak(&self, text: &str) -> Res<()> {
        let mut speaking = self.voice.speaking.lock().unwrap();
        if let Some(mut old) = speaking.take() {
            let _ = old.kill();
            let _ = old.wait();
        }
        if text.trim().is_empty() {
            return Ok(());
        }
        let (program, args) = self.speaker().ok_or("There is no speech program here. On Linux, install speech-dispatcher or espeak-ng.")?;
        let mut child = heddle::helper(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Could not speak: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let text = text.to_owned();
            std::thread::spawn(move || stdin.write_all(text.as_bytes()));
        }
        *speaking = Some(child);
        Ok(())
    }
}
