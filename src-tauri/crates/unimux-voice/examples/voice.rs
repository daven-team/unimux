//! `unimux-voice` without the app package around it, so that its link to the library is tried in a minute.

fn main() {
    unimux_voice::engine::main()
}
