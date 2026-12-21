use std::time::Duration;

use reqwest::header::CONTENT_TYPE;
use url::Url;

use crate::error::AppError;

const MAX_HTML_BYTES: usize = 128 * 1024;
const MAX_ICON_BYTES: usize = 256 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn detect_image_mime(bytes: &[u8], content_type: Option<&str>) -> Option<&'static str> {
    if bytes.is_empty() {
        return None;
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00])
        || bytes.starts_with(&[0x00, 0x00, 0x02, 0x00])
    {
        return Some("image/x-icon");
    }

    let head = std::str::from_utf8(&bytes[..bytes.len().min(512)])
        .unwrap_or("")
        .trim_start()
        .to_ascii_lowercase();
    if head.starts_with("<svg") || (head.starts_with("<?xml") && head.contains("<svg")) {
        return Some("image/svg+xml");
    }

    if let Some(ct) = content_type {
        let lower = ct.to_ascii_lowercase();
        let mime = lower.split(';').next().unwrap_or("").trim();
        return match mime {
            "image/png" => Some("image/png"),
            "image/jpeg" | "image/jpg" => Some("image/jpeg"),
            "image/gif" => Some("image/gif"),
            "image/webp" => Some("image/webp"),
            "image/svg+xml" => Some("image/svg+xml"),
            "image/x-icon" | "image/vnd.microsoft.icon" => Some("image/x-icon"),
            _ => None,
        };
    }

    None
}

fn extract_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let bytes = tag.as_bytes();
    let mut search_from = 0;

    while let Some(pos) = lower[search_from..].find(attr_name) {
        let start = search_from + pos;
        let before_ok = start == 0
            || bytes[start - 1].is_ascii_whitespace()
            || bytes[start - 1] == b'<';
        let after = start + attr_name.len();
        search_from = after;
        if !before_ok {
            continue;
        }
        let mut idx = after;
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx >= bytes.len() || bytes[idx] != b'=' {
            continue;
        }
        idx += 1;
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx >= bytes.len() {
            return None;
        }
        let quote = bytes[idx];
        if quote == b'"' || quote == b'\'' {
            let val_start = idx + 1;
            let rest = &tag[val_start..];
            let end = rest.find(quote as char)?;
            return Some(rest[..end].trim().to_string());
        } else {
            let rest = &tag[idx..];
            let end = rest
                .find(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
                .unwrap_or(rest.len());
            return Some(rest[..end].trim().to_string());
        }
    }
    None
}

pub fn extract_icon_links(html: &str, base_url: &Url) -> Vec<Url> {
    let lower = html.to_ascii_lowercase();
    let mut primary = Vec::new();
    let mut touch = Vec::new();
    let mut cursor = 0;

    while let Some(rel_pos) = lower[cursor..].find("<link") {
        let start = cursor + rel_pos;
        let after_name = start + 5;
        let valid_boundary = lower
            .as_bytes()
            .get(after_name)
            .is_some_and(|b| b.is_ascii_whitespace());
        if !valid_boundary {
            cursor = after_name;
            continue;
        }
        let Some(end_rel) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        cursor = start + end_rel + 1;

        let Some(rel) = extract_attr(tag, "rel") else {
            continue;
        };
        let rel_lower = rel.to_ascii_lowercase();
        let is_touch = rel_lower.contains("apple-touch-icon");
        let is_icon = rel_lower.split_whitespace().any(|tok| tok == "icon");
        if !is_icon && !is_touch {
            continue;
        }

        let Some(href) = extract_attr(tag, "href").filter(|h| !h.is_empty()) else {
            continue;
        };
        let Ok(resolved) = base_url.join(&href) else {
            continue;
        };
        if !matches!(resolved.scheme(), "http" | "https") {
            continue;
        }

        if is_icon {
            if !primary.contains(&resolved) {
                primary.push(resolved);
            }
        } else if !touch.contains(&resolved) {
            touch.push(resolved);
        }
    }

    for url in touch {
        if !primary.contains(&url) {
            primary.push(url);
        }
    }
    primary
}

pub async fn fetch_favicon_data_uri(page_url: &str) -> Result<String, AppError> {
    let parsed = Url::parse(page_url.trim()).map_err(|_| {
        AppError::InvalidInput("Enter a valid URL starting with https:// or http://".to_string())
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(
            "Enter a valid URL starting with https:// or http://".to_string(),
        ));
    }

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent("Bookmarks/0.1")
        .build()
        .map_err(|e| AppError::InvalidInput(format!("HTTP client error: {e}")))?;

    let mut candidates = Vec::new();
    let mut final_url = parsed.clone();

    if let Ok(resp) = client.get(parsed.clone()).send().await
        && resp.status().is_success()
    {
        final_url = resp.url().clone();
        if let Ok(bytes) = resp.bytes().await {
            let slice = &bytes[..bytes.len().min(MAX_HTML_BYTES)];
            if let Ok(html) = std::str::from_utf8(slice) {
                candidates = extract_icon_links(html, &final_url);
            }
        }
    }

    if let Ok(fallback) = final_url.join("/favicon.ico")
        && !candidates.contains(&fallback)
    {
        candidates.push(fallback);
    }

    for candidate in candidates {
        let Ok(resp) = client.get(candidate).send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let ct = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let Ok(bytes) = resp.bytes().await else {
            continue;
        };
        if bytes.is_empty() || bytes.len() > MAX_ICON_BYTES {
            continue;
        }
        if let Some(mime) = detect_image_mime(&bytes, ct.as_deref()) {
            return Ok(format!("data:{mime};base64,{}", base64_encode(&bytes)));
        }
    }

    Err(AppError::InvalidInput(
        "No favicon found for this site.".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_and_prioritizes_icon_links() {
        let base = Url::parse("https://example.com/docs/intro").unwrap();
        let html = r#"
            <html><head>
              <link rel="stylesheet" href="/style.css">
              <link rel="apple-touch-icon" href="/apple.png">
              <link rel="shortcut icon" href='/favicon.png?v=2'>
              <link REL="icon" HREF="https://cdn.example.com/icon.svg" type="image/svg+xml">
            </head></html>
        "#;
        let links = extract_icon_links(html, &base);
        assert_eq!(
            links,
            vec![
                Url::parse("https://example.com/favicon.png?v=2").unwrap(),
                Url::parse("https://cdn.example.com/icon.svg").unwrap(),
                Url::parse("https://example.com/apple.png").unwrap(),
            ]
        );
    }

    #[test]
    fn detects_image_mime_and_rejects_html() {
        assert_eq!(
            detect_image_mime(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A], None),
            Some("image/png")
        );
        assert_eq!(
            detect_image_mime(&[0x00, 0x00, 0x01, 0x00, 0x01], None),
            Some("image/x-icon")
        );
        assert_eq!(
            detect_image_mime(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>", None),
            Some("image/svg+xml")
        );
        assert_eq!(
            detect_image_mime(b"<!doctype html><html>404</html>", Some("text/html")),
            None
        );
        assert_eq!(detect_image_mime(b"", Some("image/png")), None);
    }
}
