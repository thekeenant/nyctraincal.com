//! Turns the MTA's alert markup into plain calendar text.

/// Replaces the MTA's `[A]`-style line and icon tokens with emoji, drops HTML
/// tags and invisible characters, and trims blank lines.
pub(crate) fn process_text(text: &str) -> String {
    text
        // Train bullet emojis (MTA uses [A], [1], etc. notation)
        .replace("[1]", "🔴 1")
        .replace("[2]", "🔴 2")
        .replace("[3]", "🔴 3")
        .replace("[4]", "🟢 4")
        .replace("[5]", "🟢 5")
        .replace("[6X]", "🟢 6X")
        .replace("[6]", "🟢 6")
        .replace("[7X]", "🟣 7X")
        .replace("[7]", "🟣 7")
        .replace("[A]", "🔵 A")
        .replace("[C]", "🔵 C")
        .replace("[E]", "🔵 E")
        .replace("[B]", "🟠 B")
        .replace("[D]", "🟠 D")
        .replace("[FX]", "🟠 FX")
        .replace("[F]", "🟠 F")
        .replace("[M]", "🟠 M")
        .replace("[N]", "🟡 N")
        .replace("[Q]", "🟡 Q")
        .replace("[R]", "🟡 R")
        .replace("[W]", "🟡 W")
        .replace("[J]", "🟤 J")
        .replace("[Z]", "🟤 Z")
        .replace("[G]", "🍏 G")
        .replace("[L]", "🩶 L")
        .replace("[S]", "⚫ S")
        // Service icons
        .replace("[shuttle bus icon]", "🚌")
        .replace("[accessibility icon]", "♿")
        .replace("[elevator icon]", "🛗")
        .replace("[escalator icon]", "🚶")
        .replace("[stairs icon]", "🪜")
        .replace("[train icon]", "🚇")
        .replace("[bus icon]", "🚌")
        .replace("[ferry icon]", "⛴️")
        .replace("[bicycle icon]", "🚲")
        .replace("[parking icon]", "🅿️")
        .replace("[warning icon]", "⚠️")
        .replace("[alert icon]", "🚨")
        .replace("[construction icon]", "🚧")
        .replace("[detour icon]", "↪️")
        .replace(['\u{200C}', '\u{200B}', '\u{200D}', '\u{FEFF}'], "")
        .replace("<b>", "")
        .replace("</b>", "")
        .replace("<p>", "")
        .replace("</p>", "\n")
        .replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("<ul>", "\n")
        .replace("</ul>", "\n")
        .replace("<li>", "• ")
        .replace("</li>", "\n")
        .replace("<strong>", "")
        .replace("</strong>", "")
        .split('\n')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use googletest::prelude::*;

    use super::*;

    #[gtest]
    fn test_process_text_icons() {
        expect_that!(process_text("[shuttle bus icon]"), eq("🚌"));
        expect_that!(process_text("[accessibility icon]"), eq("♿"));
        expect_that!(
            process_text("Take [shuttle bus icon] to station [accessibility icon]"),
            eq("Take 🚌 to station ♿")
        );
    }

    #[gtest]
    fn test_process_text_train_bullets() {
        expect_that!(process_text("[1]"), eq("🔴 1"));
        expect_that!(process_text("[2]"), eq("🔴 2"));
        expect_that!(process_text("[3]"), eq("🔴 3"));
        expect_that!(process_text("[4]"), eq("🟢 4"));
        expect_that!(process_text("[5]"), eq("🟢 5"));
        expect_that!(process_text("[6]"), eq("🟢 6"));
        expect_that!(process_text("[7]"), eq("🟣 7"));
        expect_that!(process_text("[A]"), eq("🔵 A"));
        expect_that!(process_text("[C]"), eq("🔵 C"));
        expect_that!(process_text("[E]"), eq("🔵 E"));
        expect_that!(process_text("[B]"), eq("🟠 B"));
        expect_that!(process_text("[D]"), eq("🟠 D"));
        expect_that!(process_text("[F]"), eq("🟠 F"));
        expect_that!(process_text("[M]"), eq("🟠 M"));
        expect_that!(process_text("[N]"), eq("🟡 N"));
        expect_that!(process_text("[Q]"), eq("🟡 Q"));
        expect_that!(process_text("[R]"), eq("🟡 R"));
        expect_that!(process_text("[W]"), eq("🟡 W"));
        expect_that!(process_text("[J]"), eq("🟤 J"));
        expect_that!(process_text("[Z]"), eq("🟤 Z"));
        expect_that!(process_text("[G]"), eq("🍏 G"));
        expect_that!(process_text("[L]"), eq("🩶 L"));
        expect_that!(process_text("[S]"), eq("⚫ S"));
        expect_that!(
            process_text("No [3] between Crown Hts-Utica Av and New Lots Av"),
            eq("No 🔴 3 between Crown Hts-Utica Av and New Lots Av")
        );
        expect_that!(
            process_text("[A] [C] [E] suspended"),
            eq("🔵 A 🔵 C 🔵 E suspended")
        );
    }
}
