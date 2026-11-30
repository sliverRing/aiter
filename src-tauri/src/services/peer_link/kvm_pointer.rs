use super::kvm_wire::{KvmEdgeTarget, PointerSample};
use crate::contracts::{KvmCorner, KvmEdgeSide};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}
impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct DisplayRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}
impl DisplayRect {
    fn contains(self, p: Point) -> bool {
        (self.left..self.right).contains(&p.x) && (self.top..self.bottom).contains(&p.y)
    }
}
/// All positions are relative to the upper-left of the OS virtual desktop, in its cursor units.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Screen {
    pub width: i32,
    pub height: i32,
    pub corners: Vec<KvmCorner>,
    pub displays: Vec<DisplayRect>,
}
impl Screen {
    pub const fn new(width: i32, height: i32, corners: Vec<KvmCorner>) -> Self {
        Self {
            width,
            height,
            corners,
            displays: Vec::new(),
        }
    }
    pub fn valid(&self) -> bool {
        (2..=131_072).contains(&self.width)
            && (2..=131_072).contains(&self.height)
            && self.corners.len() <= 4
            && self.displays.len() <= 32
            && self.displays.iter().all(|r| {
                r.left >= 0
                    && r.top >= 0
                    && r.right > r.left
                    && r.bottom > r.top
                    && r.right <= self.width
                    && r.bottom <= self.height
            })
    }
    pub fn clamp(&self, point: Point) -> Point {
        let bounded = Point::new(
            point.x.clamp(0, self.width - 1),
            point.y.clamp(0, self.height - 1),
        );
        if self.contains(bounded) {
            return bounded;
        }
        self.displays
            .iter()
            .map(|r| {
                Point::new(
                    bounded.x.clamp(r.left, r.right - 1),
                    bounded.y.clamp(r.top, r.bottom - 1),
                )
            })
            .min_by_key(|p| i64::from(p.x - bounded.x).pow(2) + i64::from(p.y - bounded.y).pow(2))
            .unwrap_or(bounded)
    }
    fn contains(&self, p: Point) -> bool {
        self.displays.is_empty() || self.displays.iter().any(|r| r.contains(p))
    }
    fn protected(&self, p: Point) -> bool {
        self.corners.iter().any(|corner| match corner {
            KvmCorner::TopLeft => p.x < 48 && p.y < 48,
            KvmCorner::TopRight => p.x >= self.width - 48 && p.y < 48,
            KvmCorner::BottomLeft => p.x < 48 && p.y >= self.height - 48,
            KvmCorner::BottomRight => p.x >= self.width - 48 && p.y >= self.height - 48,
        })
    }
}

#[derive(Debug)]
pub enum Motion {
    Remote(PointerSample),
    Local(Point),
}

#[derive(Debug)]
pub struct Capture {
    pub target: String,
    edge: KvmEdgeSide,
    local: Screen,
    remote: Screen,
    offset: i16,
    sample: PointerSample,
    pub entry: Point,
    held_buttons: u8,
}

fn axes(edge: KvmEdgeSide, p: Point) -> (i32, i32) {
    match edge {
        KvmEdgeSide::Left | KvmEdgeSide::Right => (p.x, p.y),
        KvmEdgeSide::Top | KvmEdgeSide::Bottom => (p.y, p.x),
    }
}
fn from_axes(edge: KvmEdgeSide, across: i32, along: i32) -> Point {
    match edge {
        KvmEdgeSide::Left | KvmEdgeSide::Right => Point::new(across, along),
        KvmEdgeSide::Top | KvmEdgeSide::Bottom => Point::new(along, across),
    }
}
fn spans(edge: KvmEdgeSide, s: &Screen) -> (i32, i32) {
    axes(edge, Point::new(s.width - 1, s.height - 1))
}
fn positive(edge: KvmEdgeSide) -> bool {
    matches!(edge, KvmEdgeSide::Right | KvmEdgeSide::Bottom)
}

// Offset is a fraction of an edge, shared with opposite sign by the two computers.
// A point outside the overlap has no neighbour. Clamping it would teleport to a corner.
fn map_along(value: i32, from: i32, to: i32, offset: i16) -> Option<i32> {
    let numerator = i64::from(value) * 1000 - i64::from(offset) * i64::from(from);
    let divisor = i64::from(from) * 1000;
    if !(0..=divisor).contains(&numerator) {
        return None;
    }
    i32::try_from((numerator * i64::from(to) + divisor / 2) / divisor).ok()
}

impl Capture {
    pub fn enter(local: &Screen, target: &KvmEdgeTarget, at: Point, delta: Point) -> Option<Self> {
        let remote = &target.screen;
        if !local.valid()
            || !remote.valid()
            || !(-500..=500).contains(&target.offset)
            || !local.contains(at)
        {
            return None;
        }
        let at = local.clamp(at);
        let edge = target.edge;
        let (along_axis, along) = axes(edge, at);
        let (movement, _) = axes(edge, delta);
        let (local_max, local_along) = spans(edge, local);
        let (remote_max, remote_along) = spans(edge, remote);
        let positive = positive(edge);
        if local.protected(at)
            || !(if positive {
                along_axis >= local_max - 1 && movement > 0
            } else {
                along_axis <= 1 && movement < 0
            })
        {
            return None;
        }
        let point = from_axes(
            edge,
            if positive { 0 } else { remote_max },
            map_along(along, local_along, remote_along, target.offset)?,
        );
        if !remote.contains(point) {
            return None;
        }
        Some(Self {
            entry: at,
            held_buttons: 0,
            target: target.node_id.clone(),
            edge,
            local: local.clone(),
            remote: remote.clone(),
            offset: target.offset,
            sample: PointerSample {
                capture: uuid::Uuid::new_v4().as_u64_pair().0,
                seq: 0,
                point,
            },
        })
    }
    pub fn button(&mut self, button: u8, down: bool) {
        let mask = 1u8.checked_shl(u32::from(button)).unwrap_or(0);
        if down {
            self.held_buttons |= mask;
        } else {
            self.held_buttons &= !mask;
        }
    }
    pub const fn sample(&self) -> PointerSample {
        self.sample
    }
    pub fn still_configured(&self, targets: &[KvmEdgeTarget], local: &Screen) -> bool {
        self.local == *local
            && targets.iter().any(|t| {
                t.node_id == self.target
                    && t.edge == self.edge
                    && t.offset == self.offset
                    && t.screen == self.remote
            })
    }
    pub fn advance(&mut self, delta: Point) -> Motion {
        let old = self.sample.point;
        let next = Point::new(old.x.saturating_add(delta.x), old.y.saturating_add(delta.y));
        if let Some(local) = self.return_point(old, next, delta) {
            return Motion::Local(local);
        }
        self.sample.seq = self.sample.seq.wrapping_add(1);
        self.sample.point = self.remote.clamp(next);
        Motion::Remote(self.sample)
    }

    fn return_point(&self, old: Point, next: Point, delta: Point) -> Option<Point> {
        let near = positive(self.edge);
        let (pos, along) = axes(self.edge, old);
        let (x, _) = axes(self.edge, next);
        let (dx, dy) = axes(self.edge, delta);
        let (remote_max, remote_along) = spans(self.edge, &self.remote);
        let boundary = if near { 0 } else { remote_max };
        if self.held_buttons != 0 || (if near { x >= boundary } else { x <= boundary }) {
            return None;
        }
        // Intersect the physical motion with the seam before applying its remainder on the source.
        let distance = i64::from(boundary - pos);
        let at = along
            .saturating_add(i32::try_from(i64::from(dy) * distance / i64::from(dx)).ok()?)
            .clamp(0, remote_along);
        let crossing = from_axes(self.edge, boundary, at);
        if !self.remote.contains(crossing) || self.remote.protected(crossing) {
            return None;
        }
        let (local_max, local_along) = spans(self.edge, &self.local);
        let mapped = map_along(at, remote_along, local_along, -self.offset)?;
        let local_boundary = if near { local_max } else { 0 };
        if !self
            .local
            .contains(from_axes(self.edge, local_boundary, mapped))
        {
            return None;
        }
        let overshoot = x.saturating_sub(boundary);
        let final_along = mapped.saturating_add(along.saturating_add(dy).saturating_sub(at));
        Some(self.local.clamp(from_axes(
            self.edge,
            local_boundary.saturating_add(overshoot),
            final_along,
        )))
    }
}
