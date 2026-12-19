//! The static site in `web/`, embedded into the binary at build time.
//!
//! Release builds carry every file that existed in `web/` when they were
//! compiled. Debug builds read `web/` from disk, so edits show up without a
//! rebuild.

use std::borrow::Cow;

use nyctraincal_core::pages::{self, Page};
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../../web/"]
struct Web;

/// One file from `web/`.
pub(crate) struct Asset {
    pub(crate) body: Cow<'static, [u8]>,
    pub(crate) content_type: String,
    /// A strong entity tag from the file's SHA-256, quoted for the header.
    /// Pages have none: what they say changes with the files they link to.
    pub(crate) etag: Option<String>,
}

impl Asset {
    pub(crate) fn is_html(&self) -> bool {
        self.content_type.starts_with("text/html")
    }
}

const HEX: &[u8; 16] = b"0123456789abcdef";

/// The file at `path` (relative to `web/`, no leading slash), if there is one.
/// A page has each of its links to the site's own files that ends in `?v=`
/// stamped with that file's fingerprint, so a browser holding an old copy
/// of a script or style asks for the new one as soon as it changes.
pub(crate) fn get(path: &str) -> Option<Asset> {
    let file = Web::get(path)?;
    let content_type = content_type(file.metadata.mimetype());
    if content_type.starts_with("text/html") {
        let page = String::from_utf8_lossy(&file.data);
        return Some(Asset {
            body: Cow::Owned(stamp(&page).into_bytes()),
            content_type,
            etag: None,
        });
    }
    Some(Asset {
        content_type,
        etag: Some(format!("\"{}\"", fingerprint(&file.metadata.sha256_hash()))),
        body: file.data,
    })
}

/// A page of the site: its file from `web/` with the page's own head
/// written in and its links stamped, as [`get`] stamps them.
pub(crate) fn page(page: Page) -> Option<Asset> {
    let file = Web::get(page.file())?;
    let html = pages::render(&String::from_utf8_lossy(&file.data), page);
    Some(Asset {
        body: Cow::Owned(stamp(&html).into_bytes()),
        content_type: content_type(file.metadata.mimetype()),
        etag: None,
    })
}

/// The first 16 bytes of a hash, in hex.
fn fingerprint(hash: &[u8; 32]) -> String {
    hash[..16].iter().fold(String::new(), |mut hex, byte| {
        hex.push(char::from(HEX[usize::from(byte >> 4)]));
        hex.push(char::from(HEX[usize::from(byte & 0xf)]));
        hex
    })
}

/// Rewrites every `"/path?v=anything"` in a page to carry the fingerprint
/// of `path`; a link to a file that is not there keeps what it had.
fn stamp(page: &str) -> String {
    let mut out = String::with_capacity(page.len());
    let mut rest = page;
    while let Some(at) = rest.find("?v=") {
        let (before, after) = rest.split_at(at);
        let start = before.rfind('"').map_or(0, |quote| quote + 1);
        let end = after.find('"').unwrap_or(after.len());
        out.push_str(before);
        match before[start..].strip_prefix('/').and_then(Web::get) {
            Some(file) => {
                out.push_str("?v=");
                out.push_str(&fingerprint(&file.metadata.sha256_hash()));
            }
            None => out.push_str(&after[..end]),
        }
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

/// Text types get an explicit charset so browsers never have to guess.
fn content_type(mime: &str) -> String {
    let is_text = mime.starts_with("text/")
        || mime == "application/javascript"
        || mime == "application/json"
        || mime == "image/svg+xml";
    if is_text {
        format!("{mime}; charset=utf-8")
    } else {
        mime.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn index_html_is_embedded_as_html() {
        let index = get("index.html").expect("web/index.html exists");
        expect_that!(index.content_type, eq("text/html; charset=utf-8"));
        expect_true!(index.is_html());
    }

    #[gtest]
    fn tags_each_file_by_its_content() {
        let app = get("app.css").expect("web/app.css exists");
        let live = get("live.css").expect("web/live.css exists");
        expect_that!(app.etag.as_deref().map(str::len), some(eq(34)));
        expect_that!(app.etag, not(eq(&live.etag)));
    }

    #[gtest]
    fn stamps_a_page_s_links_with_each_file_s_fingerprint() {
        let css = Web::get("app.css").expect("web/app.css exists");
        let print = fingerprint(&css.metadata.sha256_hash());
        expect_that!(
            stamp(r#"<link href="/app.css?v=old"><a href="/nope.css?v=1">"#),
            eq(&format!(
                r#"<link href="/app.css?v={print}"><a href="/nope.css?v=1">"#
            ))
        );
        let page = get("live.html").expect("web/live.html exists");
        let page = String::from_utf8_lossy(&page.body).into_owned();
        // Each committed file it links to carries its own fingerprint. The
        // live map's built script is checked only where it was built: CI's
        // Rust job serves web/ without web/build/.
        expect_that!(page, contains_substring(format!("/app.css?v={print}")));
        let live_css = Web::get("live.css").expect("web/live.css exists");
        let live_print = fingerprint(&live_css.metadata.sha256_hash());
        expect_that!(
            page,
            contains_substring(format!("/live.css?v={live_print}"))
        );
    }

    #[gtest]
    fn a_line_page_carries_its_own_head_and_stamped_links() {
        let page = page(Page::Line(nyctraincal_core::Line::Q)).expect("web/index.html exists");
        let html = String::from_utf8_lossy(&page.body).into_owned();
        expect_that!(
            html,
            contains_substring("<title>Q train service alerts calendar | NYC Train Cal</title>")
        );
        expect_that!(
            html,
            contains_substring(
                "<link rel=\"canonical\" href=\"https://nyctraincal.com/trains/Q\">"
            )
        );
        expect_that!(html.contains("/app.css?v=\""), eq(false));
        expect_true!(page.is_html());
    }

    #[gtest]
    fn missing_files_are_none() {
        expect_true!(get("no-such-file.txt").is_none());
    }

    #[gtest]
    fn adds_a_charset_to_text_types_only() {
        expect_that!(content_type("text/css"), eq("text/css; charset=utf-8"));
        expect_that!(content_type("image/png"), eq("image/png"));
    }
}
