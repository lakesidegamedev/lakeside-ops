//! Server-sent events and line streams, fed in whatever pieces arrive.

#[derive(Debug, PartialEq)]
pub struct Event {
    pub name: String,
    pub data: String,
    pub id: String,
}

/// Splits bytes into whole lines, so a character cut in half between two
/// packets is never misread.
#[derive(Default)]
pub struct Lines {
    held: Vec<u8>,
}

pub const LIMIT: usize = 4 * 1024 * 1024;

impl Lines {
    pub fn feed(&mut self, bytes: &[u8]) -> Result<Vec<String>, ()> {
        self.held.extend_from_slice(bytes);
        let mut out = Vec::new();
        let mut from = 0;
        while let Some(step) = self.held[from..].iter().position(|b| *b == b'\n') {
            let mut line = &self.held[from..from + step];
            if line.last() == Some(&b'\r') {
                line = &line[..line.len() - 1];
            }
            out.push(String::from_utf8_lossy(line).into_owned());
            from += step + 1;
        }
        self.held.drain(..from);
        if self.held.len() > LIMIT { Err(()) } else { Ok(out) }
    }
    pub fn rest(&mut self) -> String {
        String::from_utf8_lossy(&std::mem::take(&mut self.held)).into_owned()
    }
}

#[derive(Default)]
pub struct Parser {
    lines: Lines,
    name: String,
    data: Vec<String>,
    id: String,
}

impl Parser {
    pub fn feed(&mut self, bytes: &[u8]) -> Result<Vec<Event>, ()> {
        let mut out = Vec::new();
        for line in self.lines.feed(bytes)? {
            if line.is_empty() {
                if !self.data.is_empty() {
                    let name = if self.name.is_empty() { "message".into() } else { std::mem::take(&mut self.name) };
                    out.push(Event { name, data: self.data.join("\n"), id: std::mem::take(&mut self.id) });
                }
                self.name.clear();
                self.data.clear();
                self.id.clear();
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            let (field, value) = line.split_once(':').unwrap_or((line.as_str(), ""));
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "event" => self.name = value.into(),
                "data" => self.data.push(value.into()),
                "id" => self.id = value.into(),
                _ => {}
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn survives_any_split() {
        let text = "id: 7\r\nevent: message.delta\r\ndata: {\"delta\":\"caf\u{e9} \u{1f30a}\"}\r\n\r\n: keepalive\n\nevent: done\ndata: {}\n\n";
        for size in 1..12 {
            let mut parser = Parser::default();
            let mut events = Vec::new();
            for piece in text.as_bytes().chunks(size) {
                events.extend(parser.feed(piece).unwrap());
            }
            assert_eq!(events.len(), 2, "pieces of {size}");
            assert_eq!(events[0], Event { name: "message.delta".into(), data: "{\"delta\":\"caf\u{e9} \u{1f30a}\"}".into(), id: "7".into() });
            assert_eq!(events[1].name, "done");
        }
    }
}
