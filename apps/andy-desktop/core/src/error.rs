use serde::Serialize;

/// What went wrong, in words the owner can read. Never carries a key or token.
#[derive(Debug, Clone, Serialize)]
pub struct Error {
    pub status: u16,
    pub code: String,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(status: u16, code: &str, message: impl Into<String>) -> Self {
        Self { status, code: code.into(), message: message.into() }
    }
    pub fn refused(message: impl Into<String>) -> Self {
        Self::new(400, "invalid_request", message)
    }
    pub fn network() -> Self {
        Self::new(0, "network", "Could not reach Andy. Check your connection and try again.")
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}
