//! What is made of a piece of speech before it is played: the model gives half a second of silence on both sides of every
//! piece, and every piece as loud as it likes.

use std::time::Duration;

use crate::steer::root_mean_square;

/// Under this it is silence, or under this part of the loudest window.
const SILENCE: f32 = 0.0015;
const SILENCE_PART: f32 = 0.012;
const KEPT_BEFORE: Duration = Duration::from_millis(40);
const KEPT_AFTER: Duration = Duration::from_millis(60);
const FADE: Duration = Duration::from_millis(5);
/// Between two sentences of a piece the model rests for a quarter to a third of a second. Longer is a hole, and is cut to this.
const LONGEST_PAUSE: Duration = Duration::from_millis(400);
/// How loud speech is, and how loud its loudest sample may be.
const LOUDNESS: f32 = 0.12;
const PEAK: f32 = 0.89;
/// From here on a sample is rounded towards [`PEAK`]. Only a hard T or K gets there: it would hold down all of a short piece.
const KNEE: f32 = 0.7;

fn samples(rate: u32, long: Duration) -> usize {
    (rate as f32 * long.as_secs_f32()) as usize
}

/// The loudness of every window of this length.
fn windows(sound: &[f32], long: usize) -> Vec<f32> {
    sound.chunks_exact(long.max(1)).map(root_mean_square).collect()
}

fn loudest(windows: &[f32]) -> f32 {
    windows.iter().fold(0.0, |most, w| most.max(*w))
}

/// The speech with a breath of the silence around it, and without the holes the model makes in the middle now and then. Nothing
/// when all of it is silent.
pub fn trim(sound: &[f32], rate: u32) -> Vec<f32> {
    let long = samples(rate, Duration::from_millis(5)).max(1);
    let windows = windows(sound, long);
    let least = SILENCE.max(loudest(&windows) * SILENCE_PART);
    // From the first to the last loud window of what lies between two holes.
    let mut spoken: Vec<(usize, usize)> = Vec::new();
    for at in windows.iter().enumerate().filter(|(_, w)| **w > least).map(|(at, _)| at) {
        match spoken.last_mut() {
            Some((_, last)) if (at - *last - 1) * long <= samples(rate, LONGEST_PAUSE) => *last = at,
            _ => spoken.push((at, at)),
        }
    }
    let half = samples(rate, LONGEST_PAUSE / 2);
    let mut kept = Vec::with_capacity(sound.len());
    for (i, (first, last)) in spoken.iter().enumerate() {
        let before = if i == 0 { samples(rate, KEPT_BEFORE) } else { half };
        let after = if i + 1 == spoken.len() { samples(rate, KEPT_AFTER) } else { half };
        let from = kept.len();
        kept.extend_from_slice(&sound[(first * long).saturating_sub(before)..((last + 1) * long + after).min(sound.len())]);
        fade(&mut kept[from..], samples(rate, FADE));
    }
    kept
}

/// It would click where it is cut.
fn fade(sound: &mut [f32], long: usize) {
    let long = long.min(sound.len() / 2);
    let end = sound.len();
    for i in 0..long {
        let part = i as f32 / long as f32;
        sound[i] *= part;
        sound[end - 1 - i] *= part;
    }
}

/// Speech as loud as all other speech.
pub fn level(sound: &mut [f32], rate: u32) {
    let windows = windows(sound, samples(rate, Duration::from_millis(20)));
    let least = loudest(&windows) * 0.1;
    let voiced: Vec<f32> = windows.into_iter().filter(|w| *w > least).collect();
    let peak = sound.iter().fold(0f32, |peak, s| peak.max(s.abs()));
    if peak > 0.0 {
        let loud = if voiced.is_empty() { peak } else { root_mean_square(&voiced) };
        let gain = LOUDNESS / loud;
        sound.iter_mut().for_each(|s| *s = rounded(*s * gain));
    }
}

fn rounded(sample: f32) -> f32 {
    let over = sample.abs() - KNEE;
    if over <= 0.0 { sample } else { (KNEE + (PEAK - KNEE) * (over / (PEAK - KNEE)).tanh()).copysign(sample) }
}

/// The silence after a piece, by its last sign.
pub fn rest_after(text: &str) -> Duration {
    let last = text.trim_end().trim_end_matches(['"', '\'', '”', '“', '’', '»', '«', ')', ']', '}']).chars().last();
    Duration::from_millis(match last {
        Some(',') => 100,
        Some(':') => 220,
        Some('.' | '!' | '…') => 260,
        Some('?') => 300,
        _ => 200,
    })
}

/// Adds the silence after `text`.
pub fn rest(sound: &mut Vec<f32>, rate: u32, text: &str) {
    sound.resize(sound.len() + samples(rate, rest_after(text)), 0.0);
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 44_100;

    fn tone(ms: usize, peak: f32) -> Vec<f32> {
        (0..ms * RATE as usize / 1000).map(|i| (i as f32 * 0.05).sin() * peak).collect()
    }

    fn ms(sound: &[f32]) -> usize {
        sound.len() * 1000 / RATE as usize
    }

    #[test]
    fn of_the_silence_around_speech_a_breath_stays() {
        for peak in [0.02, 0.9] {
            let sound = [tone(500, 0.0005), tone(700, peak), tone(200, 0.0), tone(300, peak), tone(450, 0.0005)].concat();
            let kept = trim(&sound, RATE);
            assert!(ms(&kept).abs_diff(40 + 1200 + 60) <= 6, "{} ms at {peak}", ms(&kept));
            assert_eq!((kept[0], kept[kept.len() - 1]), (0.0, 0.0));
        }
        // Speech at the very edge loses nothing, and silence is nothing.
        assert_eq!(trim(&tone(300, 0.5), RATE).len(), tone(300, 0.5).len());
        assert!(trim(&tone(900, 0.001), RATE).is_empty() && trim(&[], RATE).is_empty() && trim(&[0.5], RATE).is_empty());
    }

    #[test]
    fn a_hole_in_the_middle_becomes_a_pause_and_a_pause_stays() {
        let with = |pause: usize| {
            // A faint noise in the middle of it is no speech.
            let hole = [tone(pause / 2, 0.0), tone(20, 0.004), tone(pause - pause / 2 - 20, 0.0)].concat();
            [tone(100, 0.0), tone(600, 0.6), hole, tone(600, 0.6), tone(300, 0.0)].concat()
        };
        let long = |pause: usize| ms(&trim(&with(pause), RATE)).abs_diff(40 + 600 + 600 + 60);
        assert!(long(1100).abs_diff(400) <= 15 && long(700).abs_diff(400) <= 15, "{} {}", long(1100), long(700));
        assert!(long(350).abs_diff(350) <= 15, "{}", long(350));
    }

    #[test]
    fn a_quiet_piece_is_as_loud_as_a_loud_one_and_none_breaks_up() {
        let loud = |mut sound: Vec<f32>| {
            level(&mut sound, RATE);
            (root_mean_square(&sound), loudest(&sound.iter().map(|s| s.abs()).collect::<Vec<_>>()))
        };
        for peak in [0.03, 0.3, 1.6] {
            let (is, _) = loud(tone(800, peak));
            assert!((is - LOUDNESS).abs() < 0.002, "{is} at {peak}");
        }
        // A pause does not make the rest louder.
        let (with_pause, _) = loud([tone(400, 0.3), tone(400, 0.0)].concat());
        assert!((with_pause - LOUDNESS / 2f32.sqrt()).abs() < 0.003, "{with_pause}");
        // A hard sound does not hold down the speech around it.
        let mut hard = tone(800, 0.05);
        hard[5000] = 0.6;
        let (is, peak) = loud(hard);
        assert!((is - LOUDNESS).abs() < 0.01 && (KNEE..=PEAK).contains(&peak), "{is} {peak}");
        assert_eq!(loud(vec![0.0; 100]), (0.0, 0.0));
    }

    #[test]
    fn the_rest_is_that_of_the_last_sign() {
        let of = |text: &str| rest_after(text).as_millis();
        assert_eq!(["tak,", "tak:", "tak.", "tak!", "tak?", "tak", ""].map(of), [100, 220, 260, 260, 300, 200, 200]);
        assert_eq!(["„tak.”", "(tak?)", "tak,\" ", "»tak!«"].map(of), [260, 300, 100, 260]);
    }
}
