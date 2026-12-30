use std::fmt;

#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    Json(serde_json::Error),
    Yaml(serde_yaml::Error),
    Http(reqwest::Error),
    Message(String),
    Api {
        status: u16,
        code: Option<String>,
        message: String,
        request_id: Option<String>,
    },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Io(e) => write!(f, "IO error: {e}"),
            Error::Json(e) => write!(f, "JSON error: {e}"),
            Error::Yaml(e) => write!(f, "YAML error: {e}"),
            Error::Http(e) => write!(f, "HTTP error: {e}"),
            Error::Message(m) => write!(f, "{m}"),
            Error::Api {
                status,
                code,
                message,
                request_id,
            } => {
                write!(f, "Aliyun API error (HTTP {status})")?;
                if let Some(c) = code {
                    write!(f, " [{c}]")?;
                }
                write!(f, ": {message}")?;
                if let Some(rid) = request_id {
                    write!(f, " (RequestId: {rid})")?;
                }
                Ok(())
            }
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e)
    }
}
impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Error::Json(e)
    }
}
impl From<serde_yaml::Error> for Error {
    fn from(e: serde_yaml::Error) -> Self {
        Error::Yaml(e)
    }
}
impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        // 移除 URL，防止查询串中的 AccessKeyId / Signature / SecurityToken 泄露到观测日志与界面报错
        Error::Http(e.without_url())
    }
}
impl Error {
    pub fn msg(s: impl Into<String>) -> Self {
        Error::Message(s.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;
