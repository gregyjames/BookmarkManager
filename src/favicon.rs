use std::io::Cursor;
use std::sync::OnceLock;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use reqwest::header::CONTENT_TYPE;
use serde::Serialize;
use url::Url;

use crate::error::AppError;

const MAX_HTML_BYTES: usize = 128 * 1024;
const MAX_ICON_BYTES: usize = 256 * 1024;
const MAX_ICON_DIM: u32 = 64;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);

static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn http_client() -> &'static reqwest::Client {
    HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .user_agent("Evermark/1.5")
            .build()
            .expect("failed to build HTTP client")
    })
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMetadata {
    pub title: Option<String>,
    pub description: Option<String>,
    pub icon_uri: Option<String>,
    pub cover_uri: Option<String>,
}

pub fn base64_encode(input: &[u8]) -> String {
    BASE64.encode(input)
}

pub fn format_data_uri(mime: &str, data: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64_encode(data))
}

pub fn is_allowed_image_mime(mime: &str) -> bool {
    matches!(
        mime.trim().to_ascii_lowercase().as_str(),
        "image/png"
            | "image/jpeg"
            | "image/jpg"
            | "image/gif"
            | "image/webp"
            | "image/x-icon"
            | "image/vnd.microsoft.icon"
            | "image/bmp"
            | "image/avif"
    )
}

pub fn parse_data_uri(uri: &str) -> Option<(String, Vec<u8>)> {
    let rest = uri.trim().strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next().unwrap_or("").trim().to_ascii_lowercase();
    if !is_allowed_image_mime(&mime) {
        return None;
    }
    let is_base64 = parts.any(|p| p.trim().eq_ignore_ascii_case("base64"));
    if !is_base64 {
        return None;
    }
    let cleaned: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
    let decoded = BASE64.decode(cleaned.as_bytes()).ok()?;
    Some((mime, decoded))
}

fn downscale_rgba(rgba: &[u8], src_w: u32, src_h: u32, max_dim: u32) -> (u32, u32, Vec<u8>) {
    if src_w == 0 || src_h == 0 || (src_w <= max_dim && src_h <= max_dim) {
        return (src_w, src_h, rgba.to_vec());
    }
    let (dst_w, dst_h) = if src_w >= src_h {
        let h = ((src_h as f64) * (max_dim as f64) / (src_w as f64))
            .round()
            .max(1.0) as u32;
        (max_dim, h)
    } else {
        let w = ((src_w as f64) * (max_dim as f64) / (src_h as f64))
            .round()
            .max(1.0) as u32;
        (w, max_dim)
    };

    let mut out = vec![0u8; (dst_w * dst_h * 4) as usize];
    for dy in 0..dst_h {
        let y0 = (dy as u64 * src_h as u64 / dst_h as u64) as u32;
        let y1 = (((dy + 1) as u64 * src_h as u64) / dst_h as u64)
            .max(y0 as u64 + 1)
            .min(src_h as u64) as u32;
        for dx in 0..dst_w {
            let x0 = (dx as u64 * src_w as u64 / dst_w as u64) as u32;
            let x1 = (((dx + 1) as u64 * src_w as u64) / dst_w as u64)
                .max(x0 as u64 + 1)
                .min(src_w as u64) as u32;

            let mut acc = [0u64; 4];
            let mut count = 0u64;
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let idx = ((sy * src_w + sx) * 4) as usize;
                    if idx + 3 < rgba.len() {
                        acc[0] += rgba[idx] as u64;
                        acc[1] += rgba[idx + 1] as u64;
                        acc[2] += rgba[idx + 2] as u64;
                        acc[3] += rgba[idx + 3] as u64;
                        count += 1;
                    }
                }
            }
            if let Some(r) = acc[0].checked_div(count) {
                let dst_idx = ((dy * dst_w + dx) * 4) as usize;
                out[dst_idx] = r as u8;
                out[dst_idx + 1] = (acc[1] / count) as u8;
                out[dst_idx + 2] = (acc[2] / count) as u8;
                out[dst_idx + 3] = (acc[3] / count) as u8;
            }
        }
    }
    (dst_w, dst_h, out)
}

fn encode_rgba_png(rgba: &[u8], w: u32, h: u32) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, w, h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::High);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(out)
}

fn decode_png_to_rgba(bytes: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0u8; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut buf).ok()?;
    let raw = &buf[..info.buffer_size()];
    let rgba = match info.color_type {
        png::ColorType::Rgba => raw.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((raw.len() / 3) * 4);
            for chunk in raw.as_chunks::<3>().0 {
                out.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity(raw.len() * 4);
            for &g in raw {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((raw.len() / 2) * 4);
            for chunk in raw.as_chunks::<2>().0 {
                out.extend_from_slice(&[chunk[0], chunk[0], chunk[0], chunk[1]]);
            }
            out
        }
        png::ColorType::Indexed => return None,
    };
    Some((info.width, info.height, rgba))
}

pub fn optimize_icon_bytes(bytes: &[u8], mime: &str) -> (String, Vec<u8>) {
    match mime {
        "image/x-icon" | "image/vnd.microsoft.icon" => {
            let Ok(icon_dir) = ico::IconDir::read(Cursor::new(bytes)) else {
                return (mime.to_string(), bytes.to_vec());
            };
            let entries = icon_dir.entries();
            if entries.is_empty() {
                return (mime.to_string(), bytes.to_vec());
            }
            // Prefer smallest entry >= MAX_ICON_DIM; otherwise pick the largest available.
            let chosen = entries
                .iter()
                .filter(|e| e.width() >= MAX_ICON_DIM && e.height() >= MAX_ICON_DIM)
                .min_by_key(|e| e.width().max(e.height()))
                .or_else(|| entries.iter().max_by_key(|e| e.width().max(e.height())));
            let Some(entry) = chosen else {
                return (mime.to_string(), bytes.to_vec());
            };
            let Ok(img) = entry.decode() else {
                return (mime.to_string(), bytes.to_vec());
            };
            let (w, h, rgba) =
                downscale_rgba(img.rgba_data(), img.width(), img.height(), MAX_ICON_DIM);
            if let Some(png_bytes) = encode_rgba_png(&rgba, w, h) {
                return ("image/png".to_string(), png_bytes);
            }
            (mime.to_string(), bytes.to_vec())
        }
        "image/png" => {
            let Some((src_w, src_h, rgba)) = decode_png_to_rgba(bytes) else {
                return (mime.to_string(), bytes.to_vec());
            };
            if src_w > MAX_ICON_DIM || src_h > MAX_ICON_DIM {
                let (w, h, scaled) = downscale_rgba(&rgba, src_w, src_h, MAX_ICON_DIM);
                if let Some(png_bytes) = encode_rgba_png(&scaled, w, h) {
                    return ("image/png".to_string(), png_bytes);
                }
            }
            (mime.to_string(), bytes.to_vec())
        }
        _ => (mime.to_string(), bytes.to_vec()),
    }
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
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) || bytes.starts_with(&[0x00, 0x00, 0x02, 0x00])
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
        let before_ok =
            start == 0 || bytes[start - 1].is_ascii_whitespace() || bytes[start - 1] == b'<';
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

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after_amp = &rest[amp + 1..];
        if let Some(semi) = after_amp.find(';') {
            let entity = &after_amp[..semi];
            let decoded = match entity {
                "amp" => Some("&".to_string()),
                "lt" => Some("<".to_string()),
                "gt" => Some(">".to_string()),
                "quot" => Some("\"".to_string()),
                "apos" | "#39" => Some("'".to_string()),
                "nbsp" => Some(" ".to_string()),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string())
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(s) = decoded {
                out.push_str(&s);
                rest = &after_amp[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after_amp;
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn extract_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0;
    while let Some(rel_pos) = lower[cursor..].find("<title") {
        let start = cursor + rel_pos;
        let after_name = start + 6;
        let valid_boundary = lower
            .as_bytes()
            .get(after_name)
            .is_some_and(|b| *b == b'>' || b.is_ascii_whitespace());
        if !valid_boundary {
            cursor = after_name;
            continue;
        }
        let Some(open_end_rel) = html[start..].find('>') else {
            break;
        };
        let content_start = start + open_end_rel + 1;
        let Some(close_rel) = lower[content_start..].find("</title>") else {
            break;
        };
        let raw = &html[content_start..content_start + close_rel];
        let cleaned = decode_html_entities(raw);
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
        cursor = content_start + close_rel + 8;
    }

    let mut fallback = None;
    let mut cursor = 0;
    while let Some(rel_pos) = lower[cursor..].find("<meta") {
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

        let prop = extract_attr(tag, "property").map(|s| s.to_ascii_lowercase());
        let name = extract_attr(tag, "name").map(|s| s.to_ascii_lowercase());
        let is_og = matches!(prop.as_deref(), Some("og:title"));
        let is_twitter = matches!(name.as_deref(), Some("twitter:title"));
        if !is_og && !is_twitter {
            continue;
        }
        let Some(content) = extract_attr(tag, "content") else {
            continue;
        };
        let cleaned = decode_html_entities(&content);
        if cleaned.is_empty() {
            continue;
        }
        if is_og {
            return Some(cleaned);
        }
        if fallback.is_none() {
            fallback = Some(cleaned);
        }
    }

    fallback
}

pub fn extract_description(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut meta_desc = None;
    let mut twitter_desc = None;
    let mut cursor = 0;

    while let Some(rel_pos) = lower[cursor..].find("<meta") {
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

        let prop = extract_attr(tag, "property").map(|s| s.to_ascii_lowercase());
        let name = extract_attr(tag, "name").map(|s| s.to_ascii_lowercase());
        let is_og = matches!(prop.as_deref(), Some("og:description"));
        let is_desc = matches!(name.as_deref(), Some("description"));
        let is_twitter = matches!(name.as_deref(), Some("twitter:description"));
        if !is_og && !is_desc && !is_twitter {
            continue;
        }
        let Some(content) = extract_attr(tag, "content") else {
            continue;
        };
        let cleaned = decode_html_entities(&content);
        if cleaned.is_empty() {
            continue;
        }
        if is_og {
            return Some(cleaned);
        }
        if is_desc && meta_desc.is_none() {
            meta_desc = Some(cleaned);
        } else if is_twitter && twitter_desc.is_none() {
            twitter_desc = Some(cleaned);
        }
    }

    meta_desc.or(twitter_desc)
}

async fn fetch_first_valid_icon(client: &reqwest::Client, candidates: &[Url]) -> Option<String> {
    for candidate in candidates {
        let Ok(resp) = client.get(candidate.clone()).send().await else {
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
            return Some(format!("data:{mime};base64,{}", base64_encode(&bytes)));
        }
    }
    None
}

pub async fn fetch_page_metadata(
    page_url: &str,
    fetch_icon: bool,
    fetch_cover: bool,
) -> Result<PageMetadata, AppError> {
    let parsed = Url::parse(page_url.trim()).map_err(|_| {
        AppError::InvalidInput("Enter a valid URL starting with https:// or http://".to_string())
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(
            "Enter a valid URL starting with https:// or http://".to_string(),
        ));
    }

    let yt_cover = if fetch_cover {
        youtube_thumbnail_url(&parsed)
    } else {
        None
    };

    let client = http_client();
    let mut final_url = parsed.clone();
    let mut candidates = Vec::new();
    let mut title = None;
    let mut description = None;
    let mut cover_uri = yt_cover;

    if let Ok(resp) = client.get(parsed.clone()).send().await
        && resp.status().is_success()
    {
        final_url = resp.url().clone();
        if let Ok(bytes) = resp.bytes().await {
            let slice = &bytes[..bytes.len().min(MAX_HTML_BYTES)];
            let html = String::from_utf8_lossy(slice);
            title = extract_title(&html);
            description = extract_description(&html);
            if fetch_cover && cover_uri.is_none() {
                cover_uri = extract_og_image(&html, &final_url).map(Into::into);
            }
            if fetch_icon {
                candidates = extract_icon_links(&html, &final_url);
            }
        }
    }

    let icon_uri = if fetch_icon {
        if let Ok(fallback) = final_url.join("/favicon.ico")
            && !candidates.contains(&fallback)
        {
            candidates.push(fallback);
        }
        fetch_first_valid_icon(client, &candidates).await
    } else {
        None
    };

    Ok(PageMetadata {
        title,
        description,
        icon_uri,
        cover_uri,
    })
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

    let client = http_client();
    let mut candidates = Vec::new();
    let mut final_url = parsed.clone();

    if let Ok(resp) = client.get(parsed.clone()).send().await
        && resp.status().is_success()
    {
        final_url = resp.url().clone();
        if let Ok(bytes) = resp.bytes().await {
            let slice = &bytes[..bytes.len().min(MAX_HTML_BYTES)];
            let html = String::from_utf8_lossy(slice);
            candidates = extract_icon_links(&html, &final_url);
        }
    }

    if let Ok(fallback) = final_url.join("/favicon.ico")
        && !candidates.contains(&fallback)
    {
        candidates.push(fallback);
    }

    fetch_first_valid_icon(client, &candidates)
        .await
        .ok_or_else(|| AppError::InvalidInput("No favicon found for this site.".to_string()))
}

pub fn youtube_thumbnail_url(url: &Url) -> Option<String> {
    let host = url.host_str()?.to_ascii_lowercase();
    let video_id = if host == "youtu.be" {
        url.path_segments()?
            .next()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        let path = url.path();
        if path == "/watch" {
            url.query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())
                .filter(|s| !s.is_empty())
        } else {
            let mut segs = url.path_segments()?;
            match (segs.next(), segs.next()) {
                (Some("shorts" | "embed" | "live"), Some(id)) if !id.is_empty() => {
                    return Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));
                }
                _ => None,
            }
        }
    } else {
        None
    };

    if let Some(id) = video_id {
        return Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"));
    }
    None
}

pub fn extract_og_image(html: &str, base_url: &Url) -> Option<Url> {
    let lower = html.to_ascii_lowercase();
    let mut fallback = None;
    let mut cursor = 0;

    while let Some(rel_pos) = lower[cursor..].find("<meta") {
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

        let prop = extract_attr(tag, "property").map(|s| s.to_ascii_lowercase());
        let name = extract_attr(tag, "name").map(|s| s.to_ascii_lowercase());
        let is_og = matches!(prop.as_deref(), Some("og:image" | "og:image:secure_url"));
        let is_twitter = matches!(name.as_deref(), Some("twitter:image" | "twitter:image:src"));
        if !is_og && !is_twitter {
            continue;
        }

        let Some(content) = extract_attr(tag, "content").filter(|c| !c.is_empty()) else {
            continue;
        };
        let Ok(resolved) = base_url.join(&content) else {
            continue;
        };
        if !matches!(resolved.scheme(), "http" | "https") {
            continue;
        }
        if is_og {
            return Some(resolved);
        }
        if fallback.is_none() {
            fallback = Some(resolved);
        }
    }

    fallback
}

pub async fn fetch_cover_uri(page_url: &str) -> Result<String, AppError> {
    let parsed = Url::parse(page_url.trim()).map_err(|_| {
        AppError::InvalidInput("Enter a valid URL starting with https:// or http://".to_string())
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::InvalidInput(
            "Enter a valid URL starting with https:// or http://".to_string(),
        ));
    }

    if let Some(yt) = youtube_thumbnail_url(&parsed) {
        return Ok(yt);
    }

    let client = http_client();

    let resp = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| AppError::InvalidInput(format!("Could not load page: {e}")))?;
    if !resp.status().is_success() {
        return Err(AppError::InvalidInput(
            "No cover image found for this link.".to_string(),
        ));
    }
    let final_url = resp.url().clone();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| AppError::InvalidInput(format!("Could not read page: {e}")))?;
    let slice = &bytes[..bytes.len().min(MAX_HTML_BYTES)];
    let html = String::from_utf8_lossy(slice);

    extract_og_image(&html, &final_url)
        .map(|u| u.into())
        .ok_or_else(|| AppError::InvalidInput("No cover image found for this link.".to_string()))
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

    #[test]
    fn resolves_youtube_thumbnail_urls() {
        assert_eq!(
            youtube_thumbnail_url(
                &Url::parse("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap()
            ),
            Some("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtu.be/abc123XYZ").unwrap()),
            Some("https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://youtube.com/shorts/short99").unwrap()),
            Some("https://i.ytimg.com/vi/short99/hqdefault.jpg".to_string())
        );
        assert_eq!(
            youtube_thumbnail_url(&Url::parse("https://example.com/watch?v=1").unwrap()),
            None
        );
    }

    #[test]
    fn extracts_og_and_twitter_images() {
        let base = Url::parse("https://vimeo.com/12345").unwrap();
        let html = r#"
            <head>
              <meta name="twitter:image" content="/tw.jpg">
              <meta property="og:image" content="https://cdn.vimeo.com/cover.jpg">
            </head>
        "#;
        assert_eq!(
            extract_og_image(html, &base),
            Some(Url::parse("https://cdn.vimeo.com/cover.jpg").unwrap())
        );
    }

    #[test]
    fn extracts_title_with_entity_decoding_and_og_fallback() {
        let html = r#"
            <head>
              <TITLE>
                Cats &amp; Dogs &#8212; A   Guide&#39;s &quot;Best&quot;
              </TITLE>
              <meta property="og:title" content="Ignored OG">
            </head>
        "#;
        assert_eq!(
            extract_title(html),
            Some("Cats & Dogs — A Guide's \"Best\"".to_string())
        );

        let fallback_html = r#"
            <head>
              <title>   </title>
              <meta name="twitter:title" content="Twitter Title">
              <meta property="og:title" content="OG &amp; Title">
            </head>
        "#;
        assert_eq!(extract_title(fallback_html), Some("OG & Title".to_string()));
    }

    #[test]
    fn extracts_description_with_priority_and_entities() {
        let html = r#"
            <head>
              <meta name="twitter:description" content="Twitter desc">
              <meta name="description" content="Meta &amp; desc">
              <meta property="og:description" content="OG &quot;desc&quot;">
            </head>
        "#;
        assert_eq!(extract_description(html), Some("OG \"desc\"".to_string()));

        let no_og = r#"
            <head>
              <meta name="twitter:description" content="Twitter desc">
              <meta name="description" content="Meta &amp; desc">
            </head>
        "#;
        assert_eq!(extract_description(no_og), Some("Meta & desc".to_string()));
    }

    #[test]
    fn parse_and_format_data_uri_roundtrip() {
        let bytes = b"\x89PNG\r\n\x1a\nhello";
        let uri = format_data_uri("image/png", bytes);
        let (mime, decoded) = parse_data_uri(&uri).unwrap();
        assert_eq!(mime, "image/png");
        assert_eq!(decoded, bytes);
        assert!(parse_data_uri("https://example.com/icon.png").is_none());
        assert!(parse_data_uri("data:image/svg+xml,<svg></svg>").is_none());
        assert!(parse_data_uri("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").is_none());
        assert!(parse_data_uri("data:text/html;base64,PHNjcmlwdD4=").is_none());
        assert!(parse_data_uri("data:image/png\r\nX-Injected:1;base64,iVBORw0KGgo=").is_none());
        assert!(is_allowed_image_mime("image/x-icon"));
        assert!(!is_allowed_image_mime("image/svg+xml"));
        assert!(!is_allowed_image_mime("text/html"));
    }

    #[test]
    fn optimize_icon_bytes_downscales_large_png() {
        let rgba = vec![120u8; 128 * 128 * 4];
        let large_png = encode_rgba_png(&rgba, 128, 128).unwrap();
        let (mime, opt) = optimize_icon_bytes(&large_png, "image/png");
        assert_eq!(mime, "image/png");
        let (w, h, _) = decode_png_to_rgba(&opt).unwrap();
        assert_eq!((w, h), (64, 64));
    }

    #[test]
    fn optimize_icon_bytes_extracts_and_resizes_ico() {
        let mut icon_dir = ico::IconDir::new(ico::ResourceType::Icon);
        let img16 = ico::IconImage::from_rgba_data(16, 16, vec![10u8; 16 * 16 * 4]);
        let img128 = ico::IconImage::from_rgba_data(128, 128, vec![200u8; 128 * 128 * 4]);
        icon_dir.add_entry(ico::IconDirEntry::encode(&img16).unwrap());
        icon_dir.add_entry(ico::IconDirEntry::encode(&img128).unwrap());
        let mut buf = Vec::new();
        icon_dir.write(&mut buf).unwrap();

        let (mime, opt) = optimize_icon_bytes(&buf, "image/x-icon");
        assert_eq!(mime, "image/png");
        let (w, h, _) = decode_png_to_rgba(&opt).unwrap();
        assert_eq!((w, h), (64, 64));
    }
}
