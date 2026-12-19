//! The pages in `web/` carry their own head block, so they read right when
//! served as is (a local file, a static host). This keeps those copies
//! equal to what `pages::render` writes. After changing a page's head in
//! `pages.rs`: `UPDATE_GOLDENS=1 cargo test -p nyctraincal-core`, then read
//! the diff.

use std::path::PathBuf;

use googletest::prelude::*;
use nyctraincal_core::pages::{self, Page};

fn web(file: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../web")
        .join(file)
}

#[gtest]
fn each_page_file_holds_its_own_head() -> Result<()> {
    for page in [Page::Home, Page::Live] {
        let path = web(page.file());
        let html = std::fs::read_to_string(&path)?;
        let rendered = pages::render(&html, page);
        if std::env::var_os("UPDATE_GOLDENS").is_some() {
            std::fs::write(&path, &rendered)?;
            continue;
        }
        expect_that!(
            html,
            contains_substring(pages::HEAD_START),
            "{}",
            page.file()
        );
        expect_that!(
            html,
            eq(&rendered),
            "{} is out of date; run UPDATE_GOLDENS=1 cargo test -p nyctraincal-core",
            page.file()
        );
    }
    Ok(())
}

/// `app.js` sets the title itself when the reader picks a line, so its
/// titles must match the ones the edges write.
#[gtest]
fn the_calendar_page_script_uses_the_same_titles() -> Result<()> {
    let script = std::fs::read_to_string(web("app.js"))?;
    let head = Page::Home.head();
    let home_title = head
        .split("<title>")
        .nth(1)
        .and_then(|rest| rest.split("</title>").next())
        .unwrap_or_default();
    expect_that!(
        script,
        contains_substring(format!("homeTitle: '{home_title}'"))
    );
    expect_that!(
        script,
        contains_substring("' service alerts calendar | NYC Train Cal'")
    );
    Ok(())
}
