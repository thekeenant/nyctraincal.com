//! `/statsz`: the usage counts as a plain page, open to anyone. It shows only
//! totals; no IP or device hash ever reaches it.

use std::fmt::Write as _;

use chrono::{Days, NaiveDate};
use nyctraincal_core::Line;

use crate::usage::{Client, Day, Usage};

/// The days the page covers, today included.
const SHOWN_DAYS: u64 = 30;
/// The days the per-line table sums over, today included.
const LINE_DAYS: u64 = 7;

/// The page for `today`.
pub(crate) fn page(usage: &Usage, today: NaiveDate) -> String {
    let from = today
        .checked_sub_days(Days::new(SHOWN_DAYS - 1))
        .unwrap_or(today);
    let days = usage.days(from, today);
    let week_from = today
        .checked_sub_days(Days::new(LINE_DAYS - 1))
        .unwrap_or(today);
    let week: Vec<&Day> = days
        .iter()
        .filter(|(date, _)| *date >= week_from)
        .map(|(_, day)| day)
        .collect();

    let mut html = String::from(HEAD);
    html.push_str("<h2>Lines, last 7 days</h2>\n<table>\n<tr><th>Line</th><th>Apple devices</th><th>Google</th><th>Outlook devices</th><th>Other devices</th><th>Previews</th></tr>\n");
    for line in Line::ALL {
        let name = line.as_str();
        let busiest = |client| {
            week.iter()
                .filter_map(|day| day.tally(name, client))
                .map(|tally| tally.devices)
                .max()
        };
        let google = week
            .iter()
            .filter_map(|day| day.tally(name, Client::Google))
            .map(|tally| tally.fetches)
            .sum::<u64>();
        let previews = week
            .iter()
            .filter_map(|day| day.tally(name, Client::Preview))
            .map(|tally| tally.fetches)
            .sum::<u64>();
        let apple = busiest(Client::Apple);
        let outlook = busiest(Client::Outlook);
        let other = busiest(Client::OtherCalendar);
        if apple.is_none() && google == 0 && outlook.is_none() && other.is_none() && previews == 0 {
            continue;
        }
        let _ = writeln!(
            html,
            "<tr><td>{name}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{previews}</td></tr>",
            apple.unwrap_or(0),
            if google > 0 { "subscribed" } else { "" },
            outlook.unwrap_or(0),
            other.unwrap_or(0),
        );
    }
    html.push_str("</table>\n<h2>Days</h2>\n<table>\n<tr><th>Day</th><th>Apple devices</th><th>Google lines</th><th>Outlook devices</th><th>Other devices</th><th>Calendar fetches</th><th>Previews</th></tr>\n");
    for (date, day) in days.iter().rev() {
        let devices = |client| {
            day.lines
                .values()
                .filter_map(|clients| clients.get(&client))
                .map(|tally| tally.devices)
                .sum::<u64>()
        };
        let fetches = |clients: &[Client]| {
            day.lines
                .values()
                .flat_map(|by_client| clients.iter().filter_map(|c| by_client.get(c)))
                .map(|tally| tally.fetches)
                .sum::<u64>()
        };
        let google_lines = day
            .lines
            .values()
            .filter(|clients| clients.contains_key(&Client::Google))
            .count();
        let calendars: Vec<Client> = Client::ALL
            .into_iter()
            .filter(|client| *client != Client::Preview)
            .collect();
        let _ = writeln!(
            html,
            "<tr><td>{date}</td><td>{}</td><td>{google_lines}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
            devices(Client::Apple),
            devices(Client::Outlook),
            devices(Client::OtherCalendar),
            fetches(&calendars),
            fetches(&[Client::Preview]),
        );
    }
    html.push_str("</table>\n</body>\n</html>\n");
    html
}

const HEAD: &str = r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>NYC Train Cal usage</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { max-width: 56rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
  table { border-collapse: collapse; width: 100%; margin-bottom: 2rem; }
  th, td { text-align: left; padding: 0.35rem 0.6rem; border-bottom: 1px solid color-mix(in srgb, currentColor 20%, transparent); }
  td { font-variant-numeric: tabular-nums; }
  p { max-width: 42rem; }
</style>
</head>
<body>
<h1>NYC Train Cal usage</h1>
<p>Calendar apps fetch each line's feed on their own schedule. Apple and Outlook count distinct devices per day. Google fetches a feed once for all its users, so it only shows which lines have at least one subscriber. Days are UTC.</p>
"#;

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn shows_each_used_line_and_day() {
        let usage = Usage::default();
        let today: NaiveDate = "2026-12-19".parse().unwrap();
        let ip = "198.51.100.7".parse().unwrap();
        usage.record(
            today,
            Line::E,
            Client::Apple,
            ip,
            "iOS/27.2 dataaccessd/1.0",
        );
        usage.record(
            today,
            Line::G,
            Client::Google,
            ip,
            "Google-Calendar-Importer",
        );
        let html = page(&usage, today);
        expect_that!(
            html,
            contains_substring(
                "<tr><td>E</td><td>1</td><td></td><td>0</td><td>0</td><td>0</td></tr>"
            )
        );
        expect_that!(
            html,
            contains_substring("<tr><td>G</td><td>0</td><td>subscribed</td>")
        );
        expect_that!(html, not(contains_substring("<tr><td>A</td>")));
        expect_that!(
            html,
            contains_substring(
                "<tr><td>2026-12-19</td><td>1</td><td>1</td><td>0</td><td>0</td><td>2</td><td>0</td></tr>"
            )
        );
    }
}
