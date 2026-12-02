pub const PALETTE_COLORS: [&str; 12] = [
    "#000000",
    "#FFFFFF",
    "#6B7280",
    "#EF4444",
    "#F97316",
    "#FACC15",
    "#22C55E",
    "#06B6D4",
    "#3B82F6",
    "#8B5CF6",
    "#EC4899",
    "#92400E",
];

pub fn normalize_palette_color(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    PALETTE_COLORS
        .iter()
        .copied()
        .find(|&candidate| candidate.eq_ignore_ascii_case(trimmed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_validates_12_colors() {
        assert_eq!(PALETTE_COLORS.len(), 12);
        assert_eq!(normalize_palette_color("  #ef4444 "), Some("#EF4444"));
        assert_eq!(normalize_palette_color("#123456"), None);
    }
}
