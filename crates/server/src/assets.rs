//! The static site in `web/`, embedded into the binary at build time.
//!
//! Release builds carry every file that existed in `web/` when they were
//! compiled. Debug builds read `web/` from disk, so edits show up without a
//! rebuild.

use std::borrow::Cow;

use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "../../web/"]
struct Web;

/// One file from `web/`.
pub(crate) struct Asset {
    pub(crate) body: Cow<'static, [u8]>,
    pub(crate) content_type: String,
}

impl Asset {
    pub(crate) fn is_html(&self) -> bool {
        self.content_type.starts_with("text/html")
    }
}

/// The file at `path` (relative to `web/`, no leading slash), if there is one.
pub(crate) fn get(path: &str) -> Option<Asset> {
    let file = Web::get(path)?;
    Some(Asset {
        content_type: content_type(file.metadata.mimetype()),
        body: file.data,
    })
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
    fn missing_files_are_none() {
        expect_true!(get("no-such-file.txt").is_none());
    }

    #[gtest]
    fn adds_a_charset_to_text_types_only() {
        expect_that!(content_type("text/css"), eq("text/css; charset=utf-8"));
        expect_that!(content_type("image/png"), eq("image/png"));
    }
}
