//! The only requests the window may ask for. Pairing, uploads, speech,
//! approvals and event streams each have their own checked path.
const ROUTES: &[(&str, &str)] = &[
    ("GET", "/app/v1/me"),
    ("GET", "/app/v1/threads"),
    ("POST", "/app/v1/threads"),
    ("PUT", "/app/v1/threads/order"),
    ("GET", "/app/v1/threads/:id"),
    ("PATCH", "/app/v1/threads/:id"),
    ("GET", "/app/v1/threads/:id/people"),
    ("PUT", "/app/v1/threads/:id/people/:id"),
    ("DELETE", "/app/v1/threads/:id/people/:id"),
    ("POST", "/app/v1/threads/:id/fork"),
    ("POST", "/app/v1/threads/:id/cards"),
    ("POST", "/app/v1/threads/:id/commands"),
    ("GET", "/app/v1/threads/:id/messages"),
    ("POST", "/app/v1/threads/:id/messages"),
    ("GET", "/app/v1/commands"),
    ("GET", "/app/v1/models"),
    ("GET", "/app/v1/usage"),
    ("GET", "/app/v1/search"),
    ("GET", "/app/v1/watches"),
    ("GET", "/app/v1/desk"),
    ("POST", "/app/v1/desk"),
    ("GET", "/app/v1/runs"),
    ("GET", "/app/v1/runs/:id"),
    ("POST", "/app/v1/runs/:id/stop"),
    ("POST", "/app/v1/runs/:id/steer"),
    ("GET", "/app/v1/alerts"),
    ("POST", "/app/v1/alerts/dismiss"),
    ("POST", "/app/v1/alerts/:id/dismiss"),
    ("GET", "/app/v1/widgets"),
    ("PUT", "/app/v1/widgets/order"),
    ("PATCH", "/app/v1/widgets/:id"),
    ("POST", "/app/v1/widgets/:id/refresh"),
    ("DELETE", "/app/v1/widgets/:id"),
    ("POST", "/app/v1/player-messages"),
    ("GET", "/app/v1/board"),
    ("PUT", "/app/v1/board/decisions/:id/people"),
    ("POST", "/app/v1/board/threads"),
    ("GET", "/app/v1/board/threads/:id"),
    ("DELETE", "/app/v1/board/threads/:id"),
    ("POST", "/app/v1/board/threads/:id/posts"),
    ("PUT", "/app/v1/board/threads/:id/people"),
];

pub fn plain_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn allowed(method: &str, path: &str) -> bool {
    ROUTES.iter().any(|(verb, shape)| {
        *verb == method
            && shape.split('/').count() == path.split('/').count()
            && shape.split('/').zip(path.split('/')).all(|(want, got)| want == got || (want == ":id" && plain_id(got)))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_requests_pass() {
        assert!(allowed("GET", "/app/v1/threads/thr_1/messages"));
        assert!(allowed("PUT", "/app/v1/widgets/order"));
        assert!(allowed("POST", "/app/v1/board/threads/brd_1/posts"));
        assert!(allowed("PUT", "/app/v1/threads/thr_1/people/usr_1"));
        assert!(allowed("DELETE", "/app/v1/threads/thr_1/people/owner"));
        assert!(allowed("GET", "/app/v1/usage"));
        assert!(allowed("GET", "/app/v1/search"));
        for (method, path) in [
            ("DELETE", "/app/v1/threads/thr_1"),
            ("GET", "/app/v1/threads/../me"),
            ("GET", "/app/v1/threads/a%2Fb"),
            ("GET", "/app/v1/threads/a?x=1"),
            ("POST", "/app/v1/approvals/a/respond"),
            ("POST", "/app/v1/auth/rotate"),
            ("POST", "/app/v1/internal/alerts"),
            ("GET", "/app/v1/threads//messages"),
        ] {
            assert!(!allowed(method, path), "{method} {path}");
        }
    }
}
