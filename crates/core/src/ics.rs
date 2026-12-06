//! Writes iCalendar (RFC 5545) files.

use std::fmt::Write as _;

use chrono::{DateTime, Utc};

use crate::alerts::CalendarEvent;
use crate::line::Line;

/// A VCALENDAR with one VEVENT per event. `line` names the calendar; `None`
/// is the all-lines calendar.
pub(crate) fn calendar<'a>(
    events: impl Iterator<Item = &'a CalendarEvent>,
    line: Option<Line>,
) -> String {
    let (name, description) = match line {
        Some(line) => (
            format!("MTA {line} Train Alerts"),
            format!("Real-time alerts and planned service changes for MTA {line} train"),
        ),
        None => (
            "MTA Subway Alerts".to_owned(),
            "Real-time alerts and planned service changes for MTA Subway".to_owned(),
        ),
    };

    let mut ics = String::new();
    ics.push_str("BEGIN:VCALENDAR\r\n");
    ics.push_str("VERSION:2.0\r\n");
    ics.push_str("PRODID:-//NYC TRAIN CAL//MTA Subway Alerts//EN\r\n");
    ics.push_str("CALSCALE:GREGORIAN\r\n");
    ics.push_str("METHOD:PUBLISH\r\n");
    let _ = write!(ics, "X-WR-CALNAME:{name}\r\n");
    ics.push_str("X-WR-TIMEZONE:America/New_York\r\n");
    let _ = write!(ics, "X-WR-CALDESC:{description}\r\n");
    for event in events {
        ics.push_str(&generate_event(event));
    }
    ics.push_str("END:VCALENDAR\r\n");
    ics
}

fn generate_event(event: &CalendarEvent) -> String {
    let mut vevent = String::new();

    vevent.push_str("BEGIN:VEVENT\r\n");

    vevent.push_str(&fold_line(&format!("UID:{}@nyctraincal", event.uid)));
    vevent.push_str("\r\n");

    let created = format_datetime(&event.created_at);
    let updated = format_datetime(&event.updated_at);
    vevent.push_str(&fold_line(&format!("CREATED:{created}")));
    vevent.push_str("\r\n");
    vevent.push_str(&fold_line(&format!("LAST-MODIFIED:{updated}")));
    vevent.push_str("\r\n");
    vevent.push_str(&fold_line(&format!("DTSTAMP:{updated}")));
    vevent.push_str("\r\n");

    let start = format_datetime(&event.start);
    vevent.push_str(&fold_line(&format!("DTSTART:{start}")));
    vevent.push_str("\r\n");

    if let Some(end) = &event.end {
        let end_str = format_datetime(end);
        vevent.push_str(&fold_line(&format!("DTEND:{end_str}")));
        vevent.push_str("\r\n");
    } else {
        let end = event.start + chrono::Duration::hours(1);
        let end_str = format_datetime(&end);
        vevent.push_str(&fold_line(&format!("DTEND:{end_str}")));
        vevent.push_str("\r\n");
    }

    vevent.push_str(&fold_line(&format!(
        "SUMMARY:{}",
        escape_text(&event.summary)
    )));
    vevent.push_str("\r\n");

    if !event.description.is_empty() {
        vevent.push_str(&fold_line(&format!(
            "DESCRIPTION:Subscribed via https://nyctraincal.com\\n\\n{}",
            escape_text(&event.description)
        )));
        vevent.push_str("\r\n");
    }

    vevent.push_str(&fold_line(&format!(
        "CATEGORIES:{}",
        escape_text(&event.alert_type)
    )));
    vevent.push_str("\r\n");

    vevent.push_str(&fold_line(&format!(
        "X-MTA-ALERT-ID:{}",
        event.mta_alert_id
    )));
    vevent.push_str("\r\n");

    vevent.push_str("END:VEVENT\r\n");

    vevent
}

fn format_datetime(dt: &DateTime<Utc>) -> String {
    dt.format("%Y%m%dT%H%M%SZ").to_string()
}

fn escape_text(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace('\n', "\\n")
        .replace('\r', "")
        .replace(',', "\\,")
        .replace(';', "\\;")
}

fn fold_line(line: &str) -> String {
    const MAX_LEN: usize = 75;

    if line.len() <= MAX_LEN {
        return line.to_string();
    }

    let mut result = String::new();
    let mut pos = 0;

    while pos < line.len() {
        let chunk_len = if pos == 0 { MAX_LEN } else { MAX_LEN - 1 };
        let end = (pos + chunk_len).min(line.len());

        let mut end = end;
        while end > pos && !line.is_char_boundary(end) {
            end -= 1;
        }

        if pos > 0 {
            result.push_str("\r\n ");
        }
        result.push_str(&line[pos..end]);
        pos = end;
    }

    result
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn formats_utc_datetimes() {
        let dt = Utc.with_ymd_and_hms(2025, 12, 15, 10, 30, 0).unwrap();
        expect_that!(format_datetime(&dt), eq("20251215T103000Z"));
    }

    #[gtest]
    fn escapes_text_values() {
        expect_that!(escape_text("Hello, World!"), eq("Hello\\, World!"));
        expect_that!(escape_text("Line 1\nLine 2"), eq("Line 1\\nLine 2"));
        expect_that!(escape_text("Semi;colon"), eq("Semi\\;colon"));
    }

    #[gtest]
    fn folds_long_lines_at_75_octets() {
        let short = "SUMMARY:Short";
        expect_that!(fold_line(short), eq(short));

        let long = "DESCRIPTION:This is a very long description that exceeds seventy-five characters and should be folded";
        let folded = fold_line(long);
        for part in folded.split("\r\n") {
            expect_that!(part.len(), le(75));
        }
        expect_that!(folded.replace("\r\n ", ""), eq(long));
    }

    #[gtest]
    fn writes_a_named_calendar_with_one_event() {
        let event = CalendarEvent {
            uid: "test-event-1".to_owned(),
            summary: "Test Event".to_owned(),
            description: "Test Description".to_owned(),
            start: Utc.with_ymd_and_hms(2025, 12, 15, 10, 0, 0).unwrap(),
            end: Some(Utc.with_ymd_and_hms(2025, 12, 15, 11, 0, 0).unwrap()),
            created_at: Utc.with_ymd_and_hms(2025, 12, 14, 9, 0, 0).unwrap(),
            updated_at: Utc.with_ymd_and_hms(2025, 12, 15, 8, 0, 0).unwrap(),
            mta_alert_id: "123".to_owned(),
            routes: vec!["L".to_owned()],
            alert_type: "Delays".to_owned(),
        };

        let ics = calendar(std::iter::once(&event), Some(Line::L));

        expect_that!(ics, starts_with("BEGIN:VCALENDAR\r\n"));
        expect_that!(ics, ends_with("END:VCALENDAR\r\n"));
        expect_that!(ics, contains_substring("X-WR-CALNAME:MTA L Train Alerts"));
        expect_that!(ics, contains_substring("SUMMARY:Test Event"));
        expect_that!(ics, contains_substring("UID:test-event-1@nyctraincal"));
    }
}
