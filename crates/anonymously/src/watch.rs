//! Reads what an agent prints to tell whether it is working, quiet, or asking.

use std::time::{Duration, Instant};

/// Printing nothing for this long counts as having stopped.
const SETTLE: Duration = Duration::from_millis(1600);
/// How long an agent with work to do may be silent before it counts as done.
const LONG_SILENCE: Duration = Duration::from_secs(10);
/// Output right after a key press or resize is an echo, not work.
const ECHO: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mood {
    Working,
    Quiet,
    Asking,
}

pub struct Watch {
    born: Instant,
    /// The last time it printed anything, echoes included.
    heard: Option<Instant>,
    last_output: Option<Instant>,
    last_touch: Option<Instant>,
    /// Recent printed text without escape sequences.
    tail: String,
    text: Text,
    rang: bool,
    /// The agent itself says it waits. Its prompt may be animated, so this
    /// counts even while it prints.
    waits: bool,
    /// When the user last answered something.
    replied: Option<Instant>,
    /// Its questions are known to come with a menu, so a sentence that merely
    /// sounds like one does not stop it.
    plain: bool,
    /// It was given something to do at this time and has not said it is done.
    owed: Option<Instant>,
    /// That came from this app, and the agent has not confirmed it yet.
    given: bool,
    pub bytes: usize,
    mood: Mood,
}

impl Default for Watch {
    fn default() -> Self {
        Watch { born: Instant::now(), heard: None, last_output: None, last_touch: None, tail: String::new(), text: Text::default(), rang: false, waits: false, replied: None, plain: false, owed: None, given: false, bytes: 0, mood: Mood::Quiet }
    }
}

impl Watch {
    pub fn of(agent: &str) -> Self {
        Watch { plain: matches!(agent, "claude" | "codex"), ..Watch::default() }
    }

    pub fn output(&mut self, data: &[u8], now: Instant) {
        let (text, rang) = self.text.feed(data);
        self.rang |= rang;
        self.heard = Some(now);
        self.tail.push_str(&text);
        if self.tail.len() > 6000 {
            let mut cut = self.tail.len() - 3000;
            while !self.tail.is_char_boundary(cut) {
                cut += 1;
            }
            self.tail.drain(..cut);
        }
        if self.last_touch.is_some_and(|t| now.duration_since(t) < ECHO) {
            return;
        }
        self.bytes += data.len();
        self.last_output = Some(now);
    }

    /// Has it finished starting? What is typed before that gets lost.
    pub fn ready(&self, now: Instant) -> bool {
        match self.heard {
            Some(t) => now.duration_since(t) >= SETTLE,
            None => now.duration_since(self.born) > Duration::from_secs(15),
        }
    }

    /// Can it take a message, even in the middle of something? Not while it is
    /// still starting.
    pub fn settled(&self, now: Instant) -> bool {
        self.ready(now) || now.duration_since(self.born) > Duration::from_secs(4)
    }

    /// The user typed or resized.
    pub fn touch(&mut self, now: Instant) {
        self.last_touch = Some(now);
    }

    /// The user answered, so an earlier question no longer counts.
    pub fn answered(&mut self, now: Instant) {
        self.replied = Some(now);
        self.rang = false;
        self.waits = false;
        self.tail.clear();
    }

    /// The agent reported that it waits for an answer, or got one. Reports
    /// are read a little late, so one from before your answer no longer counts.
    pub fn reported(&mut self, waits: bool, when: Instant) -> bool {
        let old = waits && self.replied.is_some_and(|r| r >= when);
        if !old {
            self.waits = waits;
        }
        !old
    }

    /// It was given work. Until it starts printing it looks idle, but is not.
    pub fn expect(&mut self, now: Instant) {
        self.owed = Some(now);
        self.given = true;
    }

    /// Whether the message an agent just took in came from this app. Once for each.
    pub fn given(&mut self) -> bool {
        std::mem::take(&mut self.given)
    }

    /// The agent reported the end of its turn.
    pub fn finished(&mut self) {
        self.owed = None;
    }

    /// Has it yet to finish what it was given? An agent that does not report
    /// the end is taken to be done after a longer silence.
    pub fn owes(&self, now: Instant) -> bool {
        let quiet_since = self.owed.map(|t| self.last_output.map_or(t, |o| o.max(t)));
        quiet_since.is_some_and(|t| now.saturating_duration_since(t) < LONG_SILENCE)
    }

    /// Would text typed now, with Enter, answer a question? This does not wait
    /// for the output to settle, because the question may have just appeared.
    pub fn blocked(&self) -> bool {
        self.waits || self.questions()
    }

    /// The same, but only for what is certainly a menu or prompt.
    pub fn prompts(&self) -> bool {
        self.waits || asks(&self.tail, true)
    }

    fn questions(&self) -> bool {
        (self.rang && !self.plain) || asks(&self.tail, self.plain)
    }

    pub fn mood(&mut self, now: Instant) -> Mood {
        let busy = self.last_output.is_some_and(|t| now.duration_since(t) < SETTLE);
        self.mood = if self.waits {
            Mood::Asking
        } else if busy {
            Mood::Working
        } else if self.questions() {
            Mood::Asking
        } else {
            Mood::Quiet
        };
        self.mood
    }
}

/// Does the end of this text look like a question that blocks the agent?
/// `menu` leaves out phrases that also end an ordinary reply.
fn asks(tail: &str, menu: bool) -> bool {
    let mut start = tail.len().saturating_sub(700);
    while !tail.is_char_boundary(start) {
        start += 1;
    }
    // Cursor movement can swallow spaces, so compare without them.
    let end: String = tail[start..].chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase();
    let has = |signs: &[&str]| signs.iter().any(|sign| end.contains(sign));
    has(&[
        "(y/n)",
        "[y/n]",
        "❯1.yes",
        "›1.yes",
        "allowcommand?",
        "allowexecution",
        "entertocontinue",
        "entertoconfirm",
        "esctocancel",
        "allowonce",
        "permissionrequired",
    ]) || (!menu && has(&["doyouwantto", "wouldyouliketo"]))
}

/// Strips terminal escape sequences from a stream that can split anywhere.
#[derive(Default)]
pub struct Text {
    state: State,
    partial: Vec<u8>,
}

#[derive(Default, PartialEq, Clone, Copy)]
enum State {
    #[default]
    Plain,
    Escape,
    Csi,
    /// OSC and other strings; `true` once ESC was seen inside.
    Str(bool),
    Skip,
}

impl Text {
    /// Returns the plain text and whether the terminal bell rang.
    pub fn feed(&mut self, data: &[u8]) -> (String, bool) {
        let mut out = std::mem::take(&mut self.partial);
        let mut rang = false;
        for &b in data {
            self.state = match (self.state, b) {
                (State::Plain, 0x1b) => State::Escape,
                (State::Plain, 0x07) => {
                    rang = true;
                    State::Plain
                }
                (State::Plain, b'\n') => {
                    out.push(b);
                    State::Plain
                }
                (State::Plain, 0..=0x1f | 0x7f) => State::Plain,
                (State::Plain, _) => {
                    out.push(b);
                    State::Plain
                }
                (State::Escape, b'[') => State::Csi,
                (State::Escape, b']' | b'P' | b'_' | b'^' | b'X') => State::Str(false),
                (State::Escape, b'(' | b')' | b'#') => State::Skip,
                (State::Escape | State::Skip, _) => State::Plain,
                (State::Csi, 0x40..=0x7e) => {
                    // Cursor moves often stand in for spaces and line breaks.
                    if b != b'm' {
                        out.push(b' ');
                    }
                    State::Plain
                }
                (State::Csi, _) => State::Csi,
                (State::Str(_), 0x07) | (State::Str(true), _) => State::Plain,
                (State::Str(false), 0x1b) => State::Str(true),
                (State::Str(false), _) => State::Str(false),
            };
        }
        // Hold back a character that was cut in half.
        let keep = match std::str::from_utf8(&out) {
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            _ => out.len(),
        };
        self.partial = out.split_off(keep);
        (String::from_utf8_lossy(&out).into_owned(), rang)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_sequences_split_across_reads() {
        let mut t = Text::default();
        let mut all = String::new();
        for part in [&b"a\x1b[3"[..], b"1mred\x1b]0;ti", b"tle\x07b\xe2\x9d", b"\xaf c"] {
            let (text, rang) = t.feed(part);
            assert!(!rang, "the bell that ends a title is not a bell");
            all.push_str(&text);
        }
        assert_eq!(all, "aredb❯ c");
    }

    #[test]
    fn mood_follows_output_then_question() {
        let t0 = Instant::now();
        let at = |ms| t0 + Duration::from_millis(ms);
        let mut w = Watch::default();
        assert_eq!(w.mood(at(0)), Mood::Quiet);
        w.output(b"editing files\n", at(10));
        assert_eq!(w.mood(at(100)), Mood::Working);
        assert_eq!(w.mood(at(3000)), Mood::Quiet);
        w.output(b"Do you\x1b[1Cwant to proceed?\r\n \xe2\x9d\xaf 1. Yes", at(4000));
        assert_eq!(w.mood(at(4100)), Mood::Working);
        assert_eq!(w.mood(at(6000)), Mood::Asking);
        w.answered(at(6050));
        assert_eq!(w.mood(at(6100)), Mood::Quiet);
    }

    #[test]
    fn a_polite_reply_is_not_a_question_that_blocks() {
        let t0 = Instant::now();
        let later = t0 + Duration::from_secs(3);
        let polite = b"All done. Would you like to see the report?\n\xe2\x9d\xaf ";
        let mut w = Watch::of("claude");
        w.output(polite, t0);
        assert_eq!(w.mood(later), Mood::Quiet);
        assert!(!w.blocked());
        w.output(b"Do you want to proceed? \xe2\x9d\xaf 1. Yes", t0);
        assert!(w.blocked(), "even before the output settles");
        assert_eq!(w.mood(later), Mood::Asking);
        // An agent we know less about is not typed at, but can be told to go on.
        let mut other = Watch::of("aider");
        other.output(polite, t0);
        assert!(other.blocked() && !other.prompts());
    }

    #[test]
    fn work_that_has_not_started_printing_is_still_owed() {
        let t0 = Instant::now();
        let at = |s| t0 + Duration::from_secs(s);
        let mut w = Watch::default();
        assert!(!w.owes(at(0)));
        w.expect(at(0));
        assert!(w.owes(at(5)));
        w.output(b"working", at(8));
        assert!(w.owes(at(15)));
        assert!(!w.owes(at(19)));
        w.expect(at(20));
        w.finished();
        assert!(!w.owes(at(20)));
    }

    #[test]
    fn typing_echo_is_not_work() {
        let t0 = Instant::now();
        let mut w = Watch::default();
        w.touch(t0);
        w.output(b"x", t0 + Duration::from_millis(20));
        assert_eq!(w.mood(t0 + Duration::from_millis(30)), Mood::Quiet);
        assert_eq!(w.bytes, 0);
    }

    #[test]
    fn an_animated_prompt_still_asks() {
        let start = Instant::now();
        let mut w = Watch::default();
        w.reported(true, start);
        w.output(b"* blink", start);
        assert_eq!(w.mood(start), Mood::Asking);
        w.answered(start + Duration::from_secs(1));
        assert_eq!(w.mood(start), Mood::Working);
    }

    #[test]
    fn a_question_reported_after_its_answer_is_old_news() {
        let t0 = Instant::now();
        let at = |ms| t0 + Duration::from_millis(ms);
        let mut w = Watch::default();
        w.answered(at(500));
        assert!(!w.reported(true, at(100)));
        assert_eq!(w.mood(at(1000)), Mood::Quiet);
        assert!(w.reported(true, at(900)), "the next one counts");
        assert_eq!(w.mood(at(1000)), Mood::Asking);
    }
}
