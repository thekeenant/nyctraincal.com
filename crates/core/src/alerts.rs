//! GTFS-Realtime alerts to calendar events.

use chrono::{DateTime, TimeZone, Utc};
use itertools::Itertools;
use serde::Serialize;

use crate::proto::gtfs_realtime::translated_string::Translation as ProtoTranslation;
use crate::proto::gtfs_realtime::{FeedEntity, FeedMessage};
use crate::proto::gtfs_realtime_service_status;
use crate::text::process_text;

/// One event per active period of each alert. `now` stands in when the feed
/// header has no timestamp.
pub(crate) fn events_from_feed(feed: &FeedMessage, now: DateTime<Utc>) -> Vec<CalendarEvent> {
    let default_time = feed
        .header
        .as_ref()
        .and_then(|h| timestamp(h.timestamp()))
        .unwrap_or(now);

    feed.entity
        .iter()
        .flat_map(|e| proto_entity_to_events(e, default_time))
        .collect()
}

fn proto_entity_to_events(entity: &FeedEntity, default_time: DateTime<Utc>) -> Vec<CalendarEvent> {
    let Some(alert) = entity.alert.as_ref() else {
        return vec![];
    };

    let routes: Vec<String> = alert
        .informed_entity
        .iter()
        .filter_map(|e| e.route_id.clone())
        .unique()
        .collect();

    let route_str = if routes.is_empty() {
        String::from("MTA")
    } else {
        routes.join(", ")
    };

    let alert_type_str = gtfs_realtime_service_status::exts::mercury_alert
        .get(alert)
        .and_then(|mercury| mercury.alert_type.clone())
        .unwrap_or_else(|| "Alert".to_string());

    let summary = format!("{route_str}: {alert_type_str}");

    let mut description = String::new();

    if let Some(header_text) = find_proto_plain_text(&alert.header_text.translation) {
        description.push_str(&process_text(header_text));
    }

    if let Some(desc) = alert.description_text.as_ref()
        && let Some(desc_text) = find_proto_plain_text(&desc.translation)
    {
        if !description.is_empty() {
            description.push_str("\n\n");
        }
        description.push_str(&process_text(desc_text));
    }

    let (created_at, updated_at) = gtfs_realtime_service_status::exts::mercury_alert
        .get(alert)
        .and_then(|mercury| {
            let created = timestamp(mercury.created_at())?;
            let updated = timestamp(mercury.updated_at())?;
            Some((created, updated))
        })
        .unwrap_or((default_time, default_time));

    let active_periods = &alert.active_period;
    if active_periods.is_empty() {
        return vec![CalendarEvent {
            uid: format!("mta-alert-{}", entity.id()),
            summary: summary.clone(),
            description: description.clone(),
            start: default_time,
            end: None,
            created_at,
            updated_at,
            mta_alert_id: entity.id().to_string(),
            routes: routes.clone(),
            alert_type: alert_type_str.clone(),
        }];
    }

    active_periods
        .iter()
        .enumerate()
        .filter_map(|(idx, period)| {
            let start = timestamp(period.start())?;
            let end = if period.has_end() {
                timestamp(period.end())
            } else {
                None
            };

            let uid = if active_periods.len() > 1 {
                format!("mta-alert-{}-{}", entity.id(), idx)
            } else {
                format!("mta-alert-{}", entity.id())
            };

            Some(CalendarEvent {
                uid,
                summary: summary.clone(),
                description: description.clone(),
                start,
                end,
                created_at,
                updated_at,
                mta_alert_id: entity.id().to_string(),
                routes: routes.clone(),
                alert_type: alert_type_str.clone(),
            })
        })
        .collect()
}

fn find_proto_plain_text(translations: &[ProtoTranslation]) -> Option<&str> {
    translations
        .iter()
        .find(|t| t.language.as_deref() == Some("en"))
        .and_then(|t| t.text.as_deref())
        .or_else(|| {
            translations
                .iter()
                .find(|t| t.language.as_ref().is_some_and(|s| !s.contains("html")))
                .and_then(|t| t.text.as_deref())
        })
        .or_else(|| translations.first().and_then(|t| t.text.as_deref()))
}

/// One calendar event: an alert during one of its active periods.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CalendarEvent {
    pub uid: String,
    pub summary: String,
    pub description: String,
    pub start: DateTime<Utc>,
    pub end: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub mta_alert_id: String,
    pub routes: Vec<String>,
    pub alert_type: String,
}

/// GTFS-Realtime times are POSIX seconds in a u64.
fn timestamp(seconds: u64) -> Option<DateTime<Utc>> {
    let seconds = i64::try_from(seconds).ok()?;
    Utc.timestamp_opt(seconds, 0).single()
}

impl CalendarEvent {
    /// When the event ends; one hour after the start if the alert gives no end.
    pub fn end_or_default(&self) -> DateTime<Utc> {
        self.end.unwrap_or(self.start + chrono::Duration::hours(1))
    }
}
