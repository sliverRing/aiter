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

const fn default_scale_milli() -> u32 {
    0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct DisplayRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    /// Per-display cursor units per logical point × 1000 (`0` falls back to `Screen::scale_milli`).
    #[serde(default = "default_scale_milli")]
    pub scale_milli: u32,
}
impl DisplayRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
            scale_milli: 0,
        }
    }
    pub const fn with_scale(
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        scale_milli: u32,
    ) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
            scale_milli,
        }
    }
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
    /// Cursor units per logical point at desktop level.
    pub fn units_per_point(&self) -> f64 {
        if (100..=16_000).contains(&self.scale_milli) {
            f64::from(self.scale_milli) / 1000.0
        } else {
            1.0
        }
    }
    /// Cursor units per logical point for the display holding `p` (falls back to nearest/desktop).
    pub fn units_per_point_at(&self, p: Point) -> f64 {
        let displays = self.effective_displays();
        let chosen = displays.iter().find(|r| r.contains(p)).or_else(|| {
            displays.iter().min_by_key(|r| {
                let cx = p.x.clamp(r.left, (r.right - 1).max(r.left));
                let cy = p.y.clamp(r.top, (r.bottom - 1).max(r.top));
                i64::from(cx - p.x).pow(2) + i64::from(cy - p.y).pow(2)
            })
        });
        if let Some(d) = chosen {
            if (100..=16_000).contains(&d.scale_milli) {
                return f64::from(d.scale_milli) / 1000.0;
            }
        }
        self.units_per_point()
    }
    /// Returns explicit displays or synthesises one display covering the whole virtual desktop.
    fn effective_displays(&self) -> Vec<DisplayRect> {
        if !self.displays.is_empty() {
            return self.displays.clone();
        }
        if self.width > 0 && self.height > 0 {
            vec![DisplayRect::with_scale(
                0,
                0,
                self.width,
                self.height,
                self.scale_milli,
            )]
        } else {
            Vec::new()
        }
    }
    fn exposed_seam(&self, edge: KvmEdgeSide, at: Point) -> Option<i32> {
        let displays = self.effective_displays();
        let d = displays.iter().find(|r| r.contains(at))?;
        let (candidate, probe) = match edge {
            KvmEdgeSide::Left => (d.left, Point::new(d.left - 1, at.y)),
            KvmEdgeSide::Right => (d.right - 1, Point::new(d.right, at.y)),
            KvmEdgeSide::Top => (d.top, Point::new(at.x, d.top - 1)),
            KvmEdgeSide::Bottom => (d.bottom - 1, Point::new(at.x, d.bottom)),
        };
        let covered = displays.iter().any(|other| other.contains(probe));
        (!covered).then_some(candidate)
    }
    fn exposed_seam_along(&self, edge: KvmEdgeSide, along: i32) -> Option<i32> {
        let displays = self.effective_displays();
        let candidates: Vec<i32> = displays
            .iter()
            .filter_map(|d| {
                let sample = match edge {
                    KvmEdgeSide::Left => (d.top..d.bottom)
                        .contains(&along)
                        .then_some(Point::new(d.left, along)),
                    KvmEdgeSide::Right => (d.top..d.bottom)
                        .contains(&along)
                        .then_some(Point::new(d.right - 1, along)),
                    KvmEdgeSide::Top => (d.left..d.right)
                        .contains(&along)
                        .then_some(Point::new(along, d.top)),
                    KvmEdgeSide::Bottom => (d.left..d.right)
                        .contains(&along)
                        .then_some(Point::new(along, d.bottom - 1)),
                }?;
                self.exposed_seam(edge, sample)
            })
            .collect();
        match edge {
            KvmEdgeSide::Right | KvmEdgeSide::Bottom => candidates.into_iter().max(),
            KvmEdgeSide::Left | KvmEdgeSide::Top => candidates.into_iter().min(),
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
    pub fn safe_park_point(&self, near: Point) -> Point {
        let displays = self.effective_displays();
        let chosen = displays
            .iter()
            .find(|r| r.contains(near))
            .copied()
            .or_else(|| {
                displays
                    .iter()
                    .min_by_key(|r| {
                        let cx = near.x.clamp(r.left, (r.right - 1).max(r.left));
                        let cy = near.y.clamp(r.top, (r.bottom - 1).max(r.top));
                        i64::from(cx - near.x).pow(2) + i64::from(cy - near.y).pow(2)
                    })
                    .copied()
            });
        chosen.map_or_else(
            || Point::new(self.width / 2, self.height / 2),
            |r| {
                Point::new(
                    i32::midpoint(r.left, r.right),
                    i32::midpoint(r.top, r.bottom),
                )
            },
        )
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
        if self.corners.is_empty() || !self.contains(p) {
            return false;
        }
        let displays = self.effective_displays();
        displays.iter().any(|d| {
            if !d.contains(p) {
                return false;
            }
            let scale = if (100..=16_000).contains(&d.scale_milli) {
                f64::from(d.scale_milli) / 1000.0
            } else {
                self.units_per_point()
            };
            #[allow(clippy::cast_possible_truncation)]
            let radius = (48.0 * scale).round().clamp(16.0, 256.0) as i32;
            let radius = radius
                .min((d.right - d.left) / 2)
                .min((d.bottom - d.top) / 2);
            if radius <= 0 {
                return false;
            }
            self.corners.iter().any(|corner| match corner {
                KvmCorner::TopLeft => {
                    p.x < d.left + radius
                        && p.y < d.top + radius
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.left - 1, d.top)))
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.left, d.top - 1)))
                }
                KvmCorner::TopRight => {
                    p.x >= d.right - radius
                        && p.y < d.top + radius
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.right, d.top)))
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.right - 1, d.top - 1)))
                }
                KvmCorner::BottomLeft => {
                    p.x < d.left + radius
                        && p.y >= d.bottom - radius
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.left - 1, d.bottom - 1)))
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.left, d.bottom)))
                }
                KvmCorner::BottomRight => {
                    p.x >= d.right - radius
                        && p.y >= d.bottom - radius
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.right, d.bottom - 1)))
                        && !displays
                            .iter()
                            .any(|o| o.contains(Point::new(d.right - 1, d.bottom)))
                }
            })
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
    last_push_ms: Option<i64>,
}
impl EdgeDwell {
    /// `pressing` is whether this event would cross. Returns whether the crossing may happen.
    pub fn admit(&mut self, now_ms: i64, pressing: bool, dwell_ms: i64) -> bool {
        self.admit_at_edge(now_ms, pressing, false, dwell_ms)
    }

    /// Preserves edge dwell progress across minor parallel jitter while the pointer stays at the edge.
    pub fn admit_at_edge(
        &mut self,
        now_ms: i64,
        pressing: bool,
        at_edge: bool,
        dwell_ms: i64,
    ) -> bool {
        if !pressing {
            let keep = at_edge
                && self
                    .last_push_ms
                    .is_some_and(|t| now_ms.saturating_sub(t) <= 250);
            if !keep {
                self.since = None;
                self.last_push_ms = None;
            }
            return false;
        }
        self.last_push_ms = Some(now_ms);
        if dwell_ms <= 0 {
            self.since = None;
            self.last_push_ms = None;
            return true;
        }
        let since = *self.since.get_or_insert(now_ms);
        if now_ms.saturating_sub(since) >= dwell_ms {
            self.since = None;
            self.last_push_ms = None;
            true
        } else {
            false
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct PendingWarp {
    wx: f64,
    wy: f64,
    expires_ms: i64,
}

/// Strips synthetic macOS CoreGraphics mouse-delta spikes caused by `CGWarpMouseCursorPosition`.
#[derive(Debug, Default)]
pub struct WarpDeltaFilter {
    pending: Option<PendingWarp>,
}
impl WarpDeltaFilter {
    pub fn record(&mut self, now_ms: i64, wx: f64, wy: f64) {
        if !wx.is_finite() || !wy.is_finite() || wx.hypot(wy) < 2.0 {
            self.pending = None;
            return;
        }
        self.pending = Some(PendingWarp {
            wx,
            wy,
            expires_ms: now_ms.saturating_add(250),
        });
    }

    pub fn clear(&mut self) {
        self.pending = None;
    }

    pub fn filter(&mut self, now_ms: i64, dx: f64, dy: f64) -> Option<(f64, f64)> {
        if !dx.is_finite() || !dy.is_finite() {
            return None;
        }
        let Some(w) = self.pending else {
            return Some((dx, dy));
        };
        if now_ms > w.expires_ms {
            self.pending = None;
            return Some((dx, dy));
        }
        if dx == 0.0 && dy == 0.0 {
            return None;
        }
        let expected_len = w.wx.hypot(w.wy);
        let delta_len = dx.hypot(dy);
        let dot = dx * w.wx + dy * w.wy;
        let rx = dx - w.wx;
        let ry = dy - w.wy;
        let rem_len = rx.hypot(ry);
        let tol = (expected_len * 0.35).clamp(48.0, 320.0);
        if dot > 0.0 && delta_len >= expected_len * 0.5 && rem_len <= tol {
            self.pending = None;
            if rem_len <= 4.0 {
                return None;
            }
            return Some((rx, ry));
        }
        Some((dx, dy))
    }
}

/// Returns whether `at` sits on an exposed outer edge matching `target.edge`.
pub fn is_touching_target_edge(local: &Screen, target: &KvmEdgeTarget, at: Point) -> bool {
    if !local.valid() || !target.screen.valid() {
        return false;
    }
    let edge = target.edge;
    let (limit, _) = spans(edge, local);
    let (normal, along) = axes(edge, at);
    let clamped_at = from_axes(edge, normal.clamp(0, limit), along);
    local.exposed_seam(edge, clamped_at).is_some_and(|seam| {
        if positive(edge) {
            normal >= seam - 1
        } else {
            normal <= seam + 1
        }
    })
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
fn scale_overshoot(
    raw: i32,
    source: &Screen,
    source_at: Point,
    destination: &Screen,
    dest_at: Point,
) -> i32 {
    if raw == 0 {
        return 0;
    }
    let ratio = destination.units_per_point_at(dest_at) / source.units_per_point_at(source_at);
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
#[allow(clippy::too_many_arguments)]
fn cross_seam(
    edge: KvmEdgeSide,
    source: &Screen,
    destination: &Screen,
    offset: i16,
    start: Point,
    end: Point,
    seam: i32,
    departure_seam: Option<i32>,
) -> Option<(Point, Point)> {
    let (_, source_span) = spans(edge, source);
    let (dest_max, dest_span) = spans(edge, destination);
    let default_other_seam = if positive(edge) { 0 } else { dest_max };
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
    if !source.contains(crossing)
        || source.protected(crossing)
        || source.exposed_seam(edge, crossing) != Some(seam)
    {
        return None;
    }
    let mapped = map_along(along, source_span, dest_span, offset)?;
    let other_seam = if let Some(departure_seam) = departure_seam {
        // Stay on the original edge while it is still exposed at the mapped return position.
        let destination_edge = opposite_edge(edge);
        let preferred = from_axes(edge, departure_seam, mapped);
        if destination.exposed_seam(destination_edge, preferred) == Some(departure_seam) {
            departure_seam
        } else {
            destination.exposed_seam_along(destination_edge, mapped)?
        }
    } else {
        destination
            .contains(from_axes(edge, default_other_seam, mapped))
            .then_some(default_other_seam)?
    };
    let dest_entry = from_axes(edge, other_seam, mapped);
    let landing = from_axes(
        edge,
        other_seam.saturating_add(scale_overshoot(
            to.saturating_sub(seam),
            source,
            crossing,
            destination,
            dest_entry,
        )),
        mapped.saturating_add(scale_overshoot(
            to_along.saturating_sub(along),
            source,
            crossing,
            destination,
            dest_entry,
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
        // The OS may clip the reported endpoint at the edge of any display while still
        // supplying the full delta. Check exposed outer edges of any display, not only the
        // outer desktop bounding box.
        let outward = positive(edge);
        if (outward && movement <= 0) || (!outward && movement >= 0) {
            return None;
        }
        let clamped_at = from_axes(edge, normal.clamp(0, limit), along);
        let seam = local.exposed_seam(edge, clamped_at).or_else(|| {
            let step = if outward { 1 } else { -1 };
            let adj = from_axes(edge, (normal + step).clamp(0, limit), along);
            local.exposed_seam(edge, adj)
        })?;
        if (outward && normal < seam - 1) || (!outward && normal > seam + 1) {
            return None;
        }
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
            seam,
            None,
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
    /// each active display's logical scale. Sub-unit remainders carry over to the next event.
    pub fn advance_precise(&mut self, dx: f64, dy: f64) -> Option<Motion> {
        let ratio = self.remote.units_per_point_at(self.sample.point)
            / self.local.units_per_point_at(self.entry);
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
        if self.held_buttons != 0 {
            return None;
        }
        let near = positive(self.edge);
        let (x, _) = axes(self.edge, next);
        let return_edge = opposite_edge(self.edge);
        let (remote_max, _) = spans(self.edge, &self.remote);
        let default_boundary = if near { 0 } else { remote_max };
        let boundary = if let Some(exposed) = self.remote.exposed_seam(return_edge, old) {
            let crossed_exposed = if near { x < exposed } else { x > exposed };
            if !crossed_exposed {
                return None;
            }
            exposed
        } else {
            let crossed_default = if near {
                x < default_boundary
            } else {
                x > default_boundary
            };
            if !crossed_default {
                return None;
            }
            default_boundary
        };
        cross_seam(
            return_edge,
            &self.remote,
            &self.local,
            -self.offset,
            old,
            next,
            boundary,
            Some(axes(self.edge, self.entry).0),
        )
        .map(|(_, landing)| landing)
    }
}
