//! The site's pages as search engines and link previews see them: each
//! page's title, description, canonical URL, share card and structured data,
//! and the sitemap that lists them.
//!
//! The calendar page is one HTML file for every line, so the edges write
//! each line's own head into it when they serve it ([`render`]). Both edges
//! use this module, so the server and the Worker say the same thing.

use serde_json::{Value, json};

use crate::Line;

/// Where the site lives. Canonical URLs, share images and the sitemap are
/// absolute, as Open Graph and the sitemap protocol require.
pub const SITE_URL: &str = "https://nyctraincal.com";
const SITE_NAME: &str = "NYC Train Cal";
const SITE_SHORT_NAME: &str = "Train Cal";

/// The comments around the part of a page's `<head>` that [`render`]
/// replaces. The files in `web/` hold their own page's block between them,
/// so they also read right when served as is.
pub const HEAD_START: &str = "<!-- page head -->";
pub const HEAD_END: &str = "<!-- /page head -->";

/// Share images are 1200 by 630, the size Open Graph previews crop to.
const SHARE_IMAGE_WIDTH: u32 = 1200;
const SHARE_IMAGE_HEIGHT: u32 = 630;

/// A page of the site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Page {
    /// The calendar page with no line picked, at `/`.
    Home,
    /// The calendar page for one line, at `/trains/{line}`.
    Line(Line),
    /// The live train map, at `/live`.
    Live,
}

/// A share image in `web/`: a screenshot of the live map with a card on top
/// (docs/DECISIONS.md says how they were made).
struct ShareImage {
    path: &'static str,
    alt: &'static str,
}

const CALENDAR_IMAGE: ShareImage = ShareImage {
    path: "/share-calendar.jpg",
    alt: "NYC subway alerts, in your calendar, over a hand-drawn subway map, with every \
          line's bullet",
};
const LIVE_IMAGE: ShareImage = ShareImage {
    path: "/share-live.jpg",
    alt: "Live NYC subway map: hand-drawn subway lines with live trains on them",
};

impl Page {
    /// Every page, in the order the sitemap lists them.
    pub fn all() -> impl Iterator<Item = Page> {
        std::iter::once(Page::Home)
            .chain(Line::ALL.into_iter().map(Page::Line))
            .chain(std::iter::once(Page::Live))
    }

    /// The file in `web/` that is this page's HTML.
    pub const fn file(self) -> &'static str {
        match self {
            Page::Home | Page::Line(_) => "index.html",
            Page::Live => "live.html",
        }
    }

    /// The page's canonical path: `/`, `/trains/A`, `/live`.
    pub fn path(self) -> String {
        match self {
            Page::Home => "/".to_owned(),
            Page::Line(line) => format!("/trains/{line}"),
            Page::Live => "/live".to_owned(),
        }
    }

    /// What the page is, without the site's name: the share card's title.
    fn heading(self) -> String {
        match self {
            Page::Home => "NYC subway service alerts in your calendar".to_owned(),
            Page::Line(line) => format!("{} service alerts calendar", rider_name(line)),
            Page::Live => "Live NYC subway map".to_owned(),
        }
    }

    /// The `<title>`: the heading, then the site's name, as Google's title
    /// guidance suggests.
    fn title(self) -> String {
        format!("{} | {SITE_NAME}", self.heading())
    }

    fn description(self) -> String {
        match self {
            Page::Home => "Get MTA service alerts for any NYC subway line in Google Calendar, \
                Apple Calendar or Outlook: delays, planned work and service changes, \
                updated on their own. Free."
                .to_owned(),
            Page::Line(line) => format!(
                "{} delays, planned work and service changes from the MTA, in Google \
                 Calendar, Apple Calendar or Outlook. Subscribe once and new alerts show up \
                 on their own.",
                rider_name(line)
            ),
            Page::Live => "A hand-drawn live map of every NYC subway train running now, \
                placed from MTA arrival times. Find your stop and see its next trains."
                .to_owned(),
        }
    }

    const fn image(self) -> ShareImage {
        match self {
            Page::Home | Page::Line(_) => CALENDAR_IMAGE,
            Page::Live => LIVE_IMAGE,
        }
    }

    /// Schema.org data for the page: the site's name and what it does on
    /// the home page, a breadcrumb trail on the others.
    fn structured_data(self) -> Value {
        let home = format!("{SITE_URL}/");
        match self {
            Page::Home => json!({
                "@context": "https://schema.org",
                "@graph": [
                    {
                        "@type": "WebSite",
                        "name": SITE_NAME,
                        "alternateName": SITE_SHORT_NAME,
                        "url": home,
                    },
                    {
                        "@type": "WebApplication",
                        "name": SITE_NAME,
                        "url": home,
                        "description": self.description(),
                        "applicationCategory": "TravelApplication",
                        "operatingSystem": "Any",
                        "isAccessibleForFree": true,
                        "offers": { "@type": "Offer", "price": "0", "priceCurrency": "USD" },
                    },
                ],
            }),
            Page::Line(_) | Page::Live => json!({
                "@context": "https://schema.org",
                "@type": "BreadcrumbList",
                "itemListElement": [
                    { "@type": "ListItem", "position": 1, "name": SITE_NAME, "item": home },
                    {
                        "@type": "ListItem",
                        "position": 2,
                        "name": self.heading(),
                        "item": format!("{SITE_URL}{}", self.path()),
                    },
                ],
            }),
        }
    }

    /// The tags [`render`] writes between [`HEAD_START`] and [`HEAD_END`].
    pub fn head(self) -> String {
        let title = escape(&self.title());
        let heading = escape(&self.heading());
        let description = escape(&self.description());
        let url = format!("{SITE_URL}{}", self.path());
        let image = self.image();
        let image_url = format!("{SITE_URL}{}", image.path);
        let image_alt = escape(image.alt);
        // `</` cannot appear in this JSON (no value holds one), so it cannot
        // end the script element early.
        let data = self.structured_data();
        format!(
            "{HEAD_START}
  <title>{title}</title>
  <meta name=\"description\" content=\"{description}\">
  <link rel=\"canonical\" href=\"{url}\">
  <meta property=\"og:type\" content=\"website\">
  <meta property=\"og:site_name\" content=\"{SITE_NAME}\">
  <meta property=\"og:title\" content=\"{heading}\">
  <meta property=\"og:description\" content=\"{description}\">
  <meta property=\"og:url\" content=\"{url}\">
  <meta property=\"og:image\" content=\"{image_url}\">
  <meta property=\"og:image:width\" content=\"{SHARE_IMAGE_WIDTH}\">
  <meta property=\"og:image:height\" content=\"{SHARE_IMAGE_HEIGHT}\">
  <meta property=\"og:image:alt\" content=\"{image_alt}\">
  <meta name=\"twitter:card\" content=\"summary_large_image\">
  <script type=\"application/ld+json\">{data}</script>
  {HEAD_END}"
        )
    }
}

/// What riders call a line: "A train", "S shuttle".
fn rider_name(line: Line) -> String {
    match line {
        Line::S => "S shuttle".to_owned(),
        Line::StatenIsland => "Staten Island Railway".to_owned(),
        _ => format!("{line} train"),
    }
}

/// `html` with the block between [`HEAD_START`] and [`HEAD_END`] replaced by
/// `page`'s head. A page without the markers is returned as it is.
pub fn render(html: &str, page: Page) -> String {
    let Some(start) = html.find(HEAD_START) else {
        return html.to_owned();
    };
    let Some(end) = html[start..]
        .find(HEAD_END)
        .map(|at| start + at + HEAD_END.len())
    else {
        return html.to_owned();
    };
    format!("{}{}{}", &html[..start], page.head(), &html[end..])
}

/// The sitemap: every page's canonical URL. No `lastmod`, `changefreq` or
/// `priority`: Google ignores the last two, and the pages change with the
/// feed, so there is no honest last-modified date to give.
pub fn sitemap() -> String {
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n",
    );
    for page in Page::all() {
        xml.push_str("  <url><loc>");
        xml.push_str(SITE_URL);
        xml.push_str(&page.path());
        xml.push_str("</loc></url>\n");
    }
    xml.push_str("</urlset>\n");
    xml
}

/// Escapes text for an HTML attribute or element.
fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn each_line_has_its_own_title_description_and_canonical() {
        let head = Page::Line(Line::A).head();
        expect_that!(
            head,
            contains_substring("<title>A train service alerts calendar | NYC Train Cal</title>")
        );
        expect_that!(
            head,
            contains_substring("<meta name=\"description\" content=\"A train delays, planned work")
        );
        expect_that!(
            head,
            contains_substring(
                "<link rel=\"canonical\" href=\"https://nyctraincal.com/trains/A\">"
            )
        );
        expect_that!(
            head,
            contains_substring(
                "<meta property=\"og:url\" content=\"https://nyctraincal.com/trains/A\">"
            )
        );
        expect_that!(
            Page::Line(Line::StatenIsland).head(),
            contains_substring("<title>Staten Island Railway service alerts calendar")
        );
        expect_that!(
            Page::Line(Line::Seven).head(),
            contains_substring("https://nyctraincal.com/trains/7\">")
        );
    }

    #[gtest]
    fn titles_are_unique() {
        let mut titles: Vec<_> = Page::all().map(Page::title).collect();
        let count = titles.len();
        titles.sort();
        titles.dedup();
        expect_that!(titles.len(), eq(count));
        expect_that!(count, eq(Line::ALL.len() + 2));
    }

    #[gtest]
    fn every_page_has_a_large_share_card() {
        for page in Page::all() {
            let head = page.head();
            expect_that!(
                head,
                contains_substring("og:image\" content=\"https://nyctraincal.com/share-")
            );
            expect_that!(
                head,
                contains_substring("og:image:width\" content=\"1200\"")
            );
            expect_that!(
                head,
                contains_substring("twitter:card\" content=\"summary_large_image\"")
            );
        }
    }

    #[gtest]
    fn structured_data_names_the_site_on_the_home_page() {
        let data = Page::Home.structured_data();
        expect_that!(data["@graph"][0]["@type"], eq(&json!("WebSite")));
        expect_that!(
            data["@graph"][0]["url"],
            eq(&json!("https://nyctraincal.com/"))
        );
        let crumbs = Page::Line(Line::G).structured_data();
        expect_that!(
            crumbs["itemListElement"][1]["item"],
            eq(&json!("https://nyctraincal.com/trains/G"))
        );
    }

    #[gtest]
    fn render_replaces_only_the_marked_block() {
        let html = format!("<head>\n  {HEAD_START}<title>Old</title>{HEAD_END}\n  <link>\n</head>");
        let rendered = render(&html, Page::Live);
        expect_that!(
            rendered,
            starts_with("<head>\n  <!-- page head -->\n  <title>Live NYC")
        );
        expect_that!(
            rendered,
            ends_with("<!-- /page head -->\n  <link>\n</head>")
        );
        expect_that!(rendered, not(contains_substring("Old")));
        expect_that!(render("<head></head>", Page::Live), eq("<head></head>"));
    }

    #[gtest]
    fn sitemap_lists_home_every_line_and_live() {
        let xml = sitemap();
        expect_that!(
            xml,
            starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset")
        );
        expect_that!(
            xml,
            contains_substring("<loc>https://nyctraincal.com/</loc>")
        );
        expect_that!(
            xml,
            contains_substring("<loc>https://nyctraincal.com/trains/SI</loc>")
        );
        expect_that!(
            xml,
            contains_substring("<loc>https://nyctraincal.com/live</loc>")
        );
        expect_that!(xml.matches("<url>").count(), eq(Line::ALL.len() + 2));
    }

    #[gtest]
    fn escapes_attribute_text() {
        expect_that!(
            escape("a \"b\" & <c>"),
            eq("a &quot;b&quot; &amp; &lt;c&gt;")
        );
    }
}
