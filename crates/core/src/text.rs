use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Text encodings Saras can read and write losslessly.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum TextEncoding {
    Utf8,
    Utf16le,
    Utf16be,
    /// Windows-1252, the usual legacy encoding for Western text. ISO-8859-1
    /// files are read as windows-1252, as the WHATWG Encoding Standard does.
    Windows1252,
    ShiftJis,
    EucJp,
    Gbk,
    Big5,
    EucKr,
    Windows1251,
    Koi8R,
}

impl TextEncoding {
    pub const ALL: [TextEncoding; 11] = [
        Self::Utf8,
        Self::Utf16le,
        Self::Utf16be,
        Self::Windows1252,
        Self::ShiftJis,
        Self::EucJp,
        Self::Gbk,
        Self::Big5,
        Self::EucKr,
        Self::Windows1251,
        Self::Koi8R,
    ];

    /// Human-readable label shown in the status bar.
    pub fn label(self) -> &'static str {
        match self {
            Self::Utf8 => "UTF-8",
            Self::Utf16le => "UTF-16 LE",
            Self::Utf16be => "UTF-16 BE",
            Self::Windows1252 => "Windows-1252",
            Self::ShiftJis => "Shift_JIS",
            Self::EucJp => "EUC-JP",
            Self::Gbk => "GBK",
            Self::Big5 => "Big5",
            Self::EucKr => "EUC-KR",
            Self::Windows1251 => "Windows-1251",
            Self::Koi8R => "KOI8-R",
        }
    }
}

/// Line terminator style of a document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum LineEnding {
    Lf,
    Crlf,
    Cr,
}

impl LineEnding {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::Crlf => "\r\n",
            Self::Cr => "\r",
        }
    }

    /// Platform default for new documents.
    pub fn native() -> Self {
        if cfg!(windows) {
            Self::Crlf
        } else {
            Self::Lf
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodings_serialize_kebab_case() {
        assert_eq!(
            serde_json::to_string(&TextEncoding::Utf16le).unwrap(),
            "\"utf16le\""
        );
        assert_eq!(
            serde_json::to_string(&TextEncoding::ShiftJis).unwrap(),
            "\"shift-jis\""
        );
        assert_eq!(
            serde_json::to_string(&LineEnding::Crlf).unwrap(),
            "\"crlf\""
        );
    }
}
