//! `/analytics.js`: loads Google Analytics when the `GTAG_ID` var is set.

/// The script for `gtag_id`, or an empty script when the id is unset or
/// holds anything but `[A-Za-z0-9_-]`, so a bad var cannot inject code.
pub(crate) fn script(gtag_id: &str) -> String {
    let valid = !gtag_id.is_empty()
        && gtag_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid {
        return String::new();
    }
    format!(
        r"(function () {{
  var script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtag/js?id={gtag_id}';
  document.head.appendChild(script);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () {{ window.dataLayer.push(arguments); }};
  window.gtag('js', new Date());
  window.gtag('config', '{gtag_id}');
}})();
"
    )
}
