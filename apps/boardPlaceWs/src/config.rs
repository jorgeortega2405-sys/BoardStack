use std::env;

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub db_host: String,
    pub db_name: String,
    pub db_password: String,
    pub db_port: u16,
    pub db_user: String,
    pub host: String,
    pub port: u16,
    pub redis_host: String,
    pub redis_password: String,
    pub redis_port: u16,
    pub session_secret: String,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let port = env::var("PLACE_WS_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .filter(|&p| p > 0)
            .unwrap_or(3003);

        let host = env::var("HOST")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "0.0.0.0".to_string());

        let db_host = env::var("DB_HOST").unwrap_or_default();
        let db_port = env::var("DB_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(3306);
        let db_user = env::var("DB_USER").unwrap_or_default();
        let db_password = env::var("DB_PASSWORD").unwrap_or_default();
        let db_name = env::var("APP_DB_NAME")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .or_else(|| env::var("APP_ONE_DB_NAME").ok().filter(|v| !v.trim().is_empty()))
            .unwrap_or_default();

        let redis_host = env::var("REDIS_HOST").unwrap_or_default();
        let redis_port = env::var("REDIS_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(6379);
        let redis_password = env::var("REDIS_PASSWORD").unwrap_or_default();
        let session_secret = env::var("SESSION_SECRET").unwrap_or_default();

        Self {
            db_host,
            db_name,
            db_password,
            db_port,
            db_user,
            host,
            port,
            redis_host,
            redis_password,
            redis_port,
            session_secret,
        }
    }

    pub fn redis_url(&self) -> String {
        if self.redis_password.trim().is_empty() {
            format!("redis://{}:{}", self.redis_host, self.redis_port)
        } else {
            format!(
                "redis://:{}@{}:{}",
                self.redis_password, self.redis_host, self.redis_port
            )
        }
    }
}
