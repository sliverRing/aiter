//! Windows session notifications are hints. Only the GUI desktop can attest readiness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Desktop {
    Ready,
    Suspended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transition {
    Keep,
    Suspend,
    Reinstall,
}

impl Desktop {
    pub fn observe(self, has_input: bool) -> Transition {
        match (self, has_input) {
            (Self::Ready, false) => Transition::Suspend,
            (Self::Suspended, true) => Transition::Reinstall,
            _ => Transition::Keep,
        }
    }

    pub fn can_receive(self, blocked: bool) -> bool {
        self == Self::Ready && !blocked
    }
}

/// Only successful down events create release obligations. A desktop transition
/// can interrupt a batch of releases, so retire each successful event separately.
#[derive(Default)]
pub struct HeldInputs {
    pub buttons: u8,
    pub hids: std::collections::HashSet<u16>,
}

impl HeldInputs {
    pub fn is_empty(&self) -> bool {
        self.buttons == 0 && self.hids.is_empty()
    }

    pub fn release(
        &mut self,
        desktop: Desktop,
        blocked: bool,
        mut button_up: impl FnMut(u8) -> bool,
        mut key_up: impl FnMut(u16) -> bool,
    ) -> bool {
        if !desktop.can_receive(blocked) {
            return false;
        }
        for button in 0..5 {
            let bit = 1 << button;
            if self.buttons & bit != 0 && button_up(button) {
                self.buttons &= !bit;
            }
        }
        self.hids.retain(|hid| !key_up(*hid));
        self.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        Desktop::{Ready, Suspended},
        Transition::{Keep, Reinstall, Suspend},
    };

    #[test]
    fn desktop_switch_without_session_notifications_requires_reinstall() {
        assert_eq!(Ready.observe(true), Keep);
        assert_eq!(Ready.observe(false), Suspend);
        assert_eq!(Suspended.observe(false), Keep);
        assert!(!Suspended.can_receive(false));
        assert_eq!(Suspended.observe(true), Reinstall);
        assert!(Ready.can_receive(false));
    }

    #[test]
    fn unlock_before_desktop_and_elevated_focus_do_not_grant_control() {
        assert_eq!(Suspended.observe(false), Keep);
        assert_eq!(Suspended.observe(true), Reinstall);
        assert!(!Ready.can_receive(true));
        assert!(Ready.can_receive(false));
    }

    #[test]
    fn interrupted_release_retries_only_unconfirmed_inputs_on_the_ordinary_desktop() {
        let mut held = super::HeldInputs {
            buttons: 0b1_0001,
            hids: [0xe1, 0x04].into(),
        };
        let mut posted = Vec::new();
        for (desktop, blocked) in [(Suspended, false), (Ready, true)] {
            assert!(!held.release(desktop, blocked, |_| true, |_| true));
            assert_eq!(held.buttons, 0b1_0001);
            assert_eq!(held.hids.len(), 2);
        }
        assert!(!held.release(Ready, false, |b| b == 0, |k| k == 0x04));
        assert_eq!(held.buttons, 0b1_0000);
        assert_eq!(held.hids, [0xe1].into());
        let mut buttons = Vec::new();
        for _ in 0..2 {
            assert!(held.release(
                Ready,
                false,
                |b| {
                    buttons.push(b);
                    true
                },
                |k| {
                    posted.push(k);
                    true
                }
            ));
        }
        assert_eq!(buttons, [4]);
        assert_eq!(posted, [0xe1]);
    }
}
