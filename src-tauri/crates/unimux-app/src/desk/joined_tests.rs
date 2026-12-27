use unimux_platform::screen::{Monitor, Rect};

use super::super::outline::{self, Mask};
use super::super::place::{dock, island};
use super::super::store::DockChoice;
use super::*;

const SCALES: [f64; 5] = [1.0, 1.25, 1.5, 1.75, 2.0];
/// Three pinned faces and the plus.
const HIGH: f64 = 248.0;

fn screen(name: &str, bounds: [f64; 4], work: [f64; 4], scale: f64) -> Monitor {
    let rect = |[x, y, w, h]: [f64; 4]| Rect::new(x, y, w, h);
    Monitor { name: name.into(), bounds: rect(bounds), work_area: rect(work), scale, primary: name == "A" }
}
/// The main screen with its taskbar below, as large in DIP at every scale.
fn main_screen(scale: f64) -> Monitor {
    let area = |height: f64| [0.0, 0.0, 1920.0, height].map(|v| v * scale);
    screen("A", area(1080.0), area(1032.0), scale)
}
fn on(monitor: &Monitor, height: f64, base: f64, choice: &DockChoice) -> Stage {
    fresh(&dock(std::slice::from_ref(monitor), choice, (STAGE, height), base).unwrap(), height, base)
}
/// A panel that opens now.
fn fresh(strip: &Place, height: f64, base: f64) -> Stage {
    stage(strip, height, super::panel(strip, height, base))
}
fn at(offset: f64) -> DockChoice {
    DockChoice { offset, ..DockChoice::default() }
}
/// The panel on the screen, from the top of its free area, in DIP.
fn panel(stage: &Stage) -> (f64, f64) {
    let top = (f64::from(stage.place.y) - stage.place.work.y) / stage.place.scale;
    (top + stage.panel.0, top + stage.panel.1)
}
fn kinds(outline: &Outline) -> Vec<bool> {
    outline.segs.iter().map(|seg| matches!(seg, Seg::Curve(_))).collect()
}
fn finite(outline: &Outline) -> bool {
    !outline.svg().contains("NaN") && !outline.svg().contains("inf")
}

#[test]
fn without_a_chat_the_dock_has_the_shape_it_always_had() {
    for edge in [Edge::Right, Edge::Left] {
        for height in [104.0, HIGH, 488.0] {
            let now = outline((STAGE, height), (0.0, height), None, edge);
            let before = outline::dock((STAGE, height), DOCK, (0.0, height), CORNER, CORNER, edge);
            for scale in SCALES {
                assert_eq!(now.region(scale), before.region(scale), "{edge:?} {height} {scale}");
            }
        }
    }
}

/// Only then the page can draw the way from one to the other.
#[test]
fn open_and_closed_have_the_same_commands() {
    for offset in [0.0, 0.5, 1.0] {
        for height in [104.0, HIGH, 584.0, 700.0] {
            let stage = on(&main_screen(1.0), height, height, &at(offset));
            for edge in [Edge::Right, Edge::Left] {
                let (closed, open) = (stage.outline(false, edge), stage.outline(true, edge));
                assert_eq!(kinds(&closed), kinds(&open));
                assert_eq!((closed.segs.len(), closed.start), (17, open.start));
                assert!(finite(&closed) && finite(&open) && open.open_end);
            }
        }
    }
}

#[test]
fn dock_and_panel_are_one_piece_in_the_window_and_nothing_of_the_desktop_is_taken() {
    let stage = on(&main_screen(1.0), HIGH, HIGH, &at(0.5));
    assert_eq!((stage.strip, stage.panel, stage.height()), ((160.0, 248.0), (4.0, 564.0), 568.0));
    let outline = stage.outline(true, Edge::Right);
    let (region, touched) = (outline.region(1.0), outline.touched(1.0));
    let row = |mask: &outline::Mask, y: i32| {
        mask.rects().iter().filter(|r| r[1] <= y && y < r[3]).map(|r| [r[0], r[2]]).collect::<Vec<_>>()
    };
    // At the height of the dock one piece from the panel to the edge of the screen, above it only the panel.
    assert_eq!(row(&touched, 284), [[4, 440]]);
    assert_eq!(row(&touched, 40), [[4, 384]]);
    for scale in SCALES {
        let (region, touched) = (outline.region(scale), outline.touched(scale));
        assert!(region.count() > touched.count());
        assert_eq!(region.beyond(&touched, 2.0), 0, "{scale}");
    }
    assert!(!region.has(0, 0) && !region.has(420, 60) && !region.has(420, 540), "beside the dock a click reaches the desktop");
}

#[test]
fn at_the_left_edge_it_is_the_mirror() {
    let stage = on(&main_screen(1.0), HIGH, HIGH, &at(0.3));
    let of = |edge| stage.outline(true, edge).region(1.0);
    let (left, right) = (of(Edge::Left), of(Edge::Right));
    assert_eq!(left.count(), right.count());
    assert!(left.has(0, 284) && left.has(430, 284) && !left.has(439, 284));
    assert_eq!((stage.chat(Edge::Left)[0], stage.chat(Edge::Right)[0]), (56.0, 4.0));
}

#[test]
fn the_panel_has_its_middle_where_the_pinned_faces_have_theirs_and_visitors_move_it_nowhere() {
    let monitor = main_screen(1.0);
    let alone = on(&monitor, HIGH, HIGH, &at(0.5));
    let strip = f64::from(alone.place.y) + alone.strip.0;
    assert_eq!(panel(&alone).0 + 280.0, strip + HIGH / 2.0);
    for visitors in [60.0, 108.0, 300.0] {
        let more = on(&monitor, HIGH + visitors, HIGH, &at(0.5));
        assert_eq!(panel(&more).0, panel(&alone).0, "{visitors}");
        assert_eq!(f64::from(more.place.y) + more.strip.0, strip);
    }
}

#[test]
fn near_an_end_of_the_screen_the_panel_stays_on_it() {
    for scale in SCALES {
        let monitor = main_screen(scale);
        for offset in [0.0, 0.05, 0.2, 0.8, 0.95, 1.0] {
            let stage = on(&monitor, HIGH, HIGH, &at(offset));
            let (top, bottom) = panel(&stage);
            assert!(top >= MARGIN - 0.5 && bottom <= 1032.0 - MARGIN + 0.5, "{offset} at {scale}: {top} to {bottom}");
            let place = &stage.place;
            assert!(f64::from(place.y) >= place.work.y && f64::from(place.y + place.height) <= place.work.bottom(), "{offset}");
        }
    }
}

#[test]
fn ends_that_lie_near_each_other_are_one_line() {
    // At the top the dock begins 16 px down, the panel 8.
    let stage = on(&main_screen(1.0), HIGH, HIGH, &at(0.0));
    assert_eq!((stage.strip, stage.panel), ((0.0, 248.0), (16.0, 568.0)));
    let end = on(&main_screen(1.0), HIGH, HIGH, &at(1.0));
    assert_eq!(end.panel.1, end.strip.0 + end.strip.1 - CORNER);
    // A dock as high as the panel.
    let same = on(&main_screen(1.0), 584.0, 584.0, &at(0.5));
    assert_eq!((same.strip, same.panel), ((0.0, 584.0), (16.0, 568.0)));
    // A step that stays has room for both of its curves.
    for offset in 0..=20 {
        let stage = on(&main_screen(1.0), HIGH, HIGH, &at(f64::from(offset) / 20.0));
        let (st, sb) = (stage.strip.0 + CORNER, stage.strip.0 + stage.strip.1 - CORNER);
        for step in [(stage.panel.0 - st).abs(), (stage.panel.1 - sb).abs()] {
            assert!(step == 0.0 || step >= FLUSH, "{offset}: {step}");
        }
    }
}

#[test]
fn a_dock_higher_than_the_panel_has_it_inside() {
    let stage = on(&main_screen(1.0), 776.0, 776.0, &at(0.5));
    assert_eq!((stage.strip.0, stage.panel, stage.height()), (0.0, (108.0, 668.0), 776.0));
    let region = stage.outline(true, Edge::Right).region(1.0);
    assert!(region.has(410, 60) && !region.has(200, 60) && region.has(200, 300) && !region.has(200, 720) && region.has(410, 720));
}

#[test]
fn beside_the_taskbar_and_on_a_second_screen_it_lies_right() {
    let side = screen("A", [0.0, 0.0, 1920.0, 1080.0], [62.0, 0.0, 1858.0, 1080.0], 1.0);
    let left = DockChoice { edge: Edge::Left, ..at(0.5) };
    assert_eq!(on(&side, HIGH, HIGH, &left).place.x, 62);
    let above = screen("A", [0.0, 0.0, 1920.0, 1080.0], [0.0, 48.0, 1920.0, 1032.0], 1.0);
    assert_eq!(inside(&on(&above, HIGH, HIGH, &at(0.0)).place, [4.0, 16.0, 380.0, 552.0]), [1490, 70, 368, 540]);
    let other = screen("B", [-2560.0, -200.0, 2560.0, 1440.0], [-2560.0, -200.0, 2560.0, 1392.0], 1.25);
    let stage = on(&other, HIGH, HIGH, &left);
    assert_eq!((stage.place.x, stage.place.width), (-2560, 550));
    let [x, y, width, height] = inside(&stage.place, stage.chat(Edge::Left));
    assert_eq!([x, width], [-2560 + 70 + 8, 475 - 16]);
    assert!(y >= -190 && y + height <= 1182 && height == 700 - 16);
}

/// The smallest screen: 720 lines at 200 percent.
#[test]
fn on_a_low_screen_the_panel_is_lower() {
    let low = screen("A", [0.0, 0.0, 1280.0, 720.0], [0.0, 0.0, 1280.0, 672.0], 2.0);
    let stage = on(&low, HIGH, HIGH, &at(0.5));
    let (top, bottom) = panel(&stage);
    assert_eq!((bottom - top, panel_height(336.0)), (320.0, 320.0));
    assert!(stage.place.y >= 0 && stage.place.height <= 672);
}

#[test]
fn the_dock_is_not_moved_by_a_part_of_a_pixel() {
    for scale in [1.25, 1.5, 1.75] {
        for offset in 0..=40 {
            let choice = at(f64::from(offset) / 40.0);
            let monitor = main_screen(scale);
            let strip = dock(std::slice::from_ref(&monitor), &choice, (STAGE, HIGH), HIGH).unwrap();
            let stage = fresh(&strip, HIGH, HIGH);
            assert_eq!(f64::from(stage.place.y) + stage.strip.0 * scale, f64::from(strip.y), "{offset} at {scale}");
            assert_eq!(stage.panel.0 % 4.0 + stage.panel.1 % 4.0, 0.0);
        }
    }
}

/// The pixel and all around it belong to the shape.
fn is_within(shape: &Mask, x: i32, y: i32) -> bool {
    (-1..=1).all(|dy| (-1..=1).all(|dx| shape.has(x + dx, y + dy)))
}

/// Its square corners never show beside the round ones of the shape.
#[test]
fn the_window_of_the_chat_lies_inside_the_shape() {
    for scale in SCALES {
        for (offset, high) in [(0.0, HIGH), (0.1, HIGH), (0.5, HIGH), (1.0, HIGH), (0.5, 776.0)] {
            for edge in [Edge::Right, Edge::Left] {
                let stage = on(&main_screen(scale), high, high, &at(offset));
                let whole = stage.outline(true, edge).touched(scale);
                let [x, y, w, h] = inside(&stage.place, stage.chat(edge));
                let (x, y) = (x - stage.place.x, y - stage.place.y);
                for (cx, cy) in [(x, y), (x + w - 1, y), (x, y + h - 1), (x + w - 1, y + h - 1)] {
                    assert!(is_within(&whole, cx, cy), "{offset} {edge:?} at {scale}: {cx},{cy}");
                }
            }
        }
        let place = island(&[main_screen(scale)], (440.0, 576.0)).unwrap();
        let shape = outline::boxed((440.0, 576.0), [20.0, 8.0, 400.0, 560.0], 20.0).touched(scale);
        let [x, y, w, h] = inside(&place, [20.0, 8.0, 400.0, 560.0]);
        let (x, y) = (x - place.x, y - place.y);
        for (cx, cy) in [(x, y), (x + w - 1, y), (x, y + h - 1), (x + w - 1, y + h - 1)] {
            assert!(is_within(&shape, cx, cy), "the island at {scale}: {cx},{cy}");
        }
    }
}
