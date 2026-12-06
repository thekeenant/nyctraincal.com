//! The subway lines a calendar can be made for.

use std::fmt;
use std::str::FromStr;

use serde::Serialize;

/// A subway line with its own calendar. Parse user input with [`Line::from_str`],
/// which accepts any case and an optional `.ics` suffix.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
pub enum Line {
    A,
    C,
    E,
    B,
    D,
    F,
    M,
    G,
    J,
    Z,
    L,
    N,
    Q,
    R,
    W,
    #[serde(rename = "1")]
    One,
    #[serde(rename = "2")]
    Two,
    #[serde(rename = "3")]
    Three,
    #[serde(rename = "4")]
    Four,
    #[serde(rename = "5")]
    Five,
    #[serde(rename = "6")]
    Six,
    #[serde(rename = "7")]
    Seven,
    /// The 42 St, Franklin Av and Rockaway Park shuttles.
    S,
    /// Staten Island Railway.
    #[serde(rename = "SI")]
    StatenIsland,
}

impl Line {
    /// Every line, in the order the site shows them.
    pub const ALL: [Line; 24] = [
        Line::A,
        Line::C,
        Line::E,
        Line::B,
        Line::D,
        Line::F,
        Line::M,
        Line::G,
        Line::J,
        Line::Z,
        Line::L,
        Line::N,
        Line::Q,
        Line::R,
        Line::W,
        Line::One,
        Line::Two,
        Line::Three,
        Line::Four,
        Line::Five,
        Line::Six,
        Line::Seven,
        Line::S,
        Line::StatenIsland,
    ];

    /// The name riders and the MTA's route ids use: `A`, `7`, `SI`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Line::A => "A",
            Line::C => "C",
            Line::E => "E",
            Line::B => "B",
            Line::D => "D",
            Line::F => "F",
            Line::M => "M",
            Line::G => "G",
            Line::J => "J",
            Line::Z => "Z",
            Line::L => "L",
            Line::N => "N",
            Line::Q => "Q",
            Line::R => "R",
            Line::W => "W",
            Line::One => "1",
            Line::Two => "2",
            Line::Three => "3",
            Line::Four => "4",
            Line::Five => "5",
            Line::Six => "6",
            Line::Seven => "7",
            Line::S => "S",
            Line::StatenIsland => "SI",
        }
    }

    /// Whether an MTA route id (from an alert's informed entities) is this line.
    pub fn matches_route(self, route_id: &str) -> bool {
        route_id.eq_ignore_ascii_case(self.as_str())
    }
}

impl fmt::Display for Line {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Input that is not one of the lines in [`Line::ALL`].
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("unknown subway line: {0:?}")]
pub struct UnknownLine(pub String);

impl FromStr for Line {
    type Err = UnknownLine;

    fn from_str(input: &str) -> Result<Self, Self::Err> {
        let name = input.strip_suffix(".ics").unwrap_or(input);
        Line::ALL
            .into_iter()
            .find(|line| line.as_str().eq_ignore_ascii_case(name))
            .ok_or_else(|| UnknownLine(input.to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn parses_any_case_with_or_without_ics_suffix() {
        expect_that!("A".parse::<Line>(), ok(eq(&Line::A)));
        expect_that!("si".parse::<Line>(), ok(eq(&Line::StatenIsland)));
        expect_that!("7.ics".parse::<Line>(), ok(eq(&Line::Seven)));
    }

    #[gtest]
    fn rejects_unknown_lines() {
        expect_that!("X".parse::<Line>(), err(anything()));
        expect_that!("".parse::<Line>(), err(anything()));
        expect_that!("../etc".parse::<Line>(), err(anything()));
    }

    #[gtest]
    fn round_trips_every_line() {
        for line in Line::ALL {
            expect_that!(line.as_str().parse::<Line>(), ok(eq(&line)));
        }
    }
}
