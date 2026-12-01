use super::kvm_wire::{accumulate_steps, opposite_edge, KvmEdgeTarget, PointerSample};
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
    /// Cursor units per logical point (one 96-DPI pixel / one macOS point) × 1000.
    /// macOS reports 1000; Windows (physical pixels) reports its DPI scale, e.g. 1500 at 150%.
    /// 0 means unknown and is treated as 1000.
    #[serde(default)]
    pub scale_milli: u32,
}
impl Screen {
    pub const fn new(width: i32, height: i32, corners: Vec<KvmCorner>) -> Self {
        Self {
            width,
            height,
            corners,
            displays: Vec::new(),
            scale_milli: 0,
        }
    }
    /// Cursor units per logical point.
    pub fn units_per_point(&self) -> f64 {
        if (100..=16_000).contains(&self.scale_milli) {
            f64::from(self.scale_milli) / 1000.0
        } else {
            1.0
        }
    }
    /// Same desktop geometry, ignoring corner protection preferences.
    pub fn same_geometry(&self, other: &Self) -> bool {
        self.width == other.width
            && self.height == other.height
            && self.displays == other.displays
            && self.scale_milli == other.scale_milli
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
        (0..self.width).contains(&p.x)
            && (0..self.height).contains(&p.y)
            && (self.displays.is_empty() || self.displays.iter().any(|r| r.contains(p)))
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
    carry: (f64, f64),
}

/// Optional dwell at the edge before the pointer may cross. 0 disables the resistance.
pub const KVM_EDGE_DWELL_MS: i64 = 0;

/// Tracks how long the pointer has been pushing against a crossable edge.
#[derive(Debug, Default)]
pub struct EdgeDwell {
    since: Option<i64>,
}
impl EdgeDwell {
    /// `pressing` is whether this event would cross. Returns whether the crossing may happen.
    pub fn admit(&mut self, now_ms: i64, pressing: bool, dwell_ms: i64) -> bool {
        if !pressing {
            self.since = None;
            return false;
        }
        if dwell_ms <= 0 {
            return true;
        }
        let since = *self.since.get_or_insert(now_ms);
        if now_ms.saturating_sub(since) >= dwell_ms {
            self.since = None;
            true
        } else {
            false
        }
    }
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

// Scales a non-zero crossing overshoot from `source` units to `destination` units so
// high-DPI to low-DPI returns never round down to 0 and stall on the outer pixel.
fn scale_overshoot(raw: i32, source: &Screen, destination: &Screen) -> i32 {
    if raw == 0 {
        return 0;
    }
    let ratio = destination.units_per_point() / source.units_per_point();
    #[allow(clippy::cast_possible_truncation)]
    let scaled = (f64::from(raw) * ratio)
        .round()
        .clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32;
    if scaled == 0 {
        raw.signum()
    } else {
        scaled
    }
}

// Map the intersection, then spend the remainder of this same movement on the other screen.
fn cross_seam(
    edge: KvmEdgeSide,
    source: &Screen,
    destination: &Screen,
    offset: i16,
    start: Point,
    end: Point,
) -> Option<(Point, Point)> {
    let (source_max, source_span) = spans(edge, source);
    let (dest_max, dest_span) = spans(edge, destination);
    let (seam, other_seam) = if positive(edge) {
        (source_max, 0)
    } else {
        (0, dest_max)
    };
    let (from, from_along) = axes(edge, start);
    let (to, to_along) = axes(edge, end);
    let across = i64::from(to) - i64::from(from);
    let along = if across == 0 {
        to_along
    } else {
        let travel = i64::from(to_along) - i64::from(from_along);
        i32::try_from(i64::from(from_along) + travel * i64::from(seam - from) / across).ok()?
    }
    .clamp(0, source_span);
    let crossing = from_axes(edge, seam, along);
    if !source.contains(crossing) || source.protected(crossing) {
        return None;
    }
    let mapped = map_along(along, source_span, dest_span, offset)?;
    if !destination.contains(from_axes(edge, other_seam, mapped)) {
        return None;
    }
    let landing = from_axes(
        edge,
        other_seam.saturating_add(scale_overshoot(
            to.saturating_sub(seam),
            source,
            destination,
        )),
        mapped.saturating_add(scale_overshoot(
            to_along.saturating_sub(along),
            source,
            destination,
        )),
    );
    Some((crossing, destination.clamp(landing)))
}

impl Capture {
    pub fn enter(
        local: &Screen,
        target: &KvmEdgeTarget,
        at: Point,
        delta: Point,
        previous: Option<Point>,
    ) -> Option<Self> {
        let remote = &target.screen;
        if !local.valid() || !remote.valid() || !(-500..=500).contains(&target.offset) {
            return None;
        }
        let edge = target.edge;
        let (normal, along) = axes(edge, at);
        let (movement, tangent) = axes(edge, delta);
        let (limit, span) = spans(edge, local);
        // The OS may clip the reported endpoint at the edge but still supply the full delta.
        // Its absolute endpoint already includes the motion spent reaching the edge.
        let outward = positive(edge);
        if (outward && (normal < limit - 1 || movement <= 0))
            || (!outward && (normal > 1 || movement >= 0))
            || !local.contains(from_axes(edge, normal.clamp(0, limit), along))
        {
            return None;
        }
        let seam = if outward { limit } else { 0 };
        let previous = previous.filter(|p| {
            let last_along = axes(edge, *p).1;
            // A cursor warp can change the absolute position without a preceding mouse event.
            local.contains(*p)
                && (along == last_along || (along - last_along).signum() == tangent.signum())
        });
        let projected = previous.map_or(normal, |p| axes(edge, p).0.saturating_add(movement));
        let end = if outward {
            normal.max(projected)
        } else {
            normal.min(projected)
        };
        if (outward && end < seam) || (!outward && end > seam) {
            return None;
        }
        let start = previous.unwrap_or_else(|| from_axes(edge, seam, along));
        let projected_along = axes(edge, start).1.saturating_add(tangent);
        let end_along = match along {
            0 if previous.is_some() && tangent < 0 => projected_along.min(along),
            n if previous.is_some() && n == span && tangent > 0 => projected_along.max(along),
            _ => along,
        };
        let (entry, point) = cross_seam(
            edge,
            local,
            remote,
            target.offset,
            start,
            from_axes(edge, end, end_along),
        )?;
        Some(Self {
            entry,
            held_buttons: 0,
            carry: (0.0, 0.0),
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
        // Corner preferences may change on either side without moving any edge.
        self.local.same_geometry(local)
            && targets.iter().any(|t| {
                t.node_id == self.target
                    && t.edge == self.edge
                    && t.offset == self.offset
                    && t.screen.same_geometry(&self.remote)
            })
    }
    /// Moves by a native delta in local cursor units, converted to the remote's units through
    /// both screens' logical scale. Sub-unit remainders carry over to the next event.
    pub fn advance_precise(&mut self, dx: f64, dy: f64) -> Option<Motion> {
        let ratio = self.remote.units_per_point() / self.local.units_per_point();
        let step = Point::new(
            accumulate_steps(&mut self.carry.0, dx * ratio),
            accumulate_steps(&mut self.carry.1, dy * ratio),
        );
        (step != Point::default()).then(|| self.advance(step))
    }
    pub fn advance(&mut self, delta: Point) -> Motion {
        let old = self.sample.point;
        let next = Point::new(old.x.saturating_add(delta.x), old.y.saturating_add(delta.y));
        if let Some(local) = self.return_point(old, next) {
            return Motion::Local(local);
        }
        self.sample.seq = self.sample.seq.wrapping_add(1);
        self.sample.point = self.remote.clamp(next);
        Motion::Remote(self.sample)
    }

    fn return_point(&self, old: Point, next: Point) -> Option<Point> {
        let near = positive(self.edge);
        let (x, _) = axes(self.edge, next);
        let (remote_max, _) = spans(self.edge, &self.remote);
        let boundary = if near { 0 } else { remote_max };
        if self.held_buttons != 0 || (if near { x >= boundary } else { x <= boundary }) {
            return None;
        }
        cross_seam(
            opposite_edge(self.edge),
            &self.remote,
            &self.local,
            -self.offset,
            old,
            next,
        )
        .map(|(_, landing)| landing)
    }
}
