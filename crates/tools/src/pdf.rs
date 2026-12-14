//! A one-page PDF from a PNG image, used to export diagrams as PDF. The
//! image keeps its alpha channel (as a soft mask), so transparent diagram
//! backgrounds stay transparent.

use miniz_oxide::deflate::compress_to_vec_zlib;
use pdf_writer::{Content, Filter, Finish, Name, Pdf, Rect, Ref, TextStr};
use std::io::Cursor;

/// Largest image accepted, in pixels (about 16k × 16k).
pub const MAX_PIXELS: u64 = 268_435_456;

#[derive(Debug)]
pub struct PdfError(pub String);

impl std::fmt::Display for PdfError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for PdfError {}

/// Build a PDF whose single page is `width_pt` × `height_pt` points and is
/// filled by the PNG image. `title` goes in the document information.
pub fn png_to_pdf(
    png_bytes: &[u8],
    width_pt: f32,
    height_pt: f32,
    title: &str,
) -> Result<Vec<u8>, PdfError> {
    if !(width_pt.is_finite() && height_pt.is_finite())
        || width_pt < 1.0
        || height_pt < 1.0
        || width_pt > 14_400.0
        || height_pt > 14_400.0
    {
        return Err(PdfError(
            "the page size must be between 1 and 14,400 points".into(),
        ));
    }
    let mut decoder = png::Decoder::new(Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder
        .read_info()
        .map_err(|e| PdfError(format!("not a valid PNG image: {e}")))?;
    let (w, h) = (reader.info().width, reader.info().height);
    if u64::from(w) * u64::from(h) > MAX_PIXELS || w == 0 || h == 0 {
        return Err(PdfError("the image is empty or too large".into()));
    }
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| PdfError("the image is too large".into()))?;
    let mut buf = vec![0u8; size];
    let frame = reader
        .next_frame(&mut buf)
        .map_err(|e| PdfError(format!("could not decode the PNG image: {e}")))?;
    let buf = &buf[..frame.buffer_size()];
    let (rgb, alpha) = split_channels(buf, frame.color_type)?;

    let catalog = Ref::new(1);
    let pages = Ref::new(2);
    let page = Ref::new(3);
    let image = Ref::new(4);
    let mask = Ref::new(5);
    let content = Ref::new(6);
    let info = Ref::new(7);
    let mut pdf = Pdf::new();
    pdf.catalog(catalog).pages(pages);
    pdf.pages(pages).kids([page]).count(1);
    let mut p = pdf.page(page);
    p.parent(pages)
        .media_box(Rect::new(0.0, 0.0, width_pt, height_pt))
        .contents(content);
    p.resources().x_objects().pair(Name(b"Im1"), image);
    p.finish();

    let rgb_z = compress_to_vec_zlib(&rgb, 6);
    let mut img = pdf.image_xobject(image, &rgb_z);
    img.width(w as i32).height(h as i32).bits_per_component(8);
    img.filter(Filter::FlateDecode);
    img.color_space().device_rgb();
    if alpha.is_some() {
        img.s_mask(mask);
    }
    img.interpolate(true);
    img.finish();
    if let Some(a) = alpha {
        let a_z = compress_to_vec_zlib(&a, 6);
        let mut m = pdf.image_xobject(mask, &a_z);
        m.width(w as i32).height(h as i32).bits_per_component(8);
        m.filter(Filter::FlateDecode);
        m.color_space().device_gray();
        m.finish();
    }
    let mut c = Content::new();
    c.save_state();
    c.transform([width_pt, 0.0, 0.0, height_pt, 0.0, 0.0]);
    c.x_object(Name(b"Im1"));
    c.restore_state();
    let c = c.finish();
    pdf.stream(content, &c);
    pdf.document_info(info)
        .title(TextStr(title))
        .producer(TextStr("Saras"));
    Ok(pdf.finish())
}

fn split_channels(buf: &[u8], ct: png::ColorType) -> Result<(Vec<u8>, Option<Vec<u8>>), PdfError> {
    use png::ColorType::*;
    let px = match ct {
        Rgba => 4,
        Rgb => 3,
        GrayscaleAlpha => 2,
        Grayscale => 1,
        Indexed => return Err(PdfError("unexpected indexed PNG after expansion".into())),
    };
    let n = buf.len() / px;
    let mut rgb = Vec::with_capacity(n * 3);
    let mut alpha = matches!(ct, Rgba | GrayscaleAlpha).then(|| Vec::with_capacity(n));
    for p in buf.chunks_exact(px) {
        match ct {
            Rgba | Rgb => rgb.extend_from_slice(&p[..3]),
            _ => rgb.extend_from_slice(&[p[0], p[0], p[0]]),
        }
        if let Some(a) = alpha.as_mut() {
            a.push(p[px - 1]);
        }
    }
    // A fully opaque image needs no mask.
    if alpha.as_ref().is_some_and(|a| a.iter().all(|&v| v == 255)) {
        alpha = None;
    }
    Ok((rgb, alpha))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32, color: png::ColorType, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut e = png::Encoder::new(&mut out, w, h);
            e.set_color(color);
            e.set_depth(png::BitDepth::Eight);
            let mut wr = e.write_header().unwrap();
            wr.write_image_data(data).unwrap();
        }
        out
    }

    #[test]
    fn rgba_with_transparency_gets_a_soft_mask() {
        let data: Vec<u8> = (0..4)
            .flat_map(|i| [255, 0, 0, if i == 0 { 0 } else { 255 }])
            .collect();
        let pdf = png_to_pdf(
            &png(2, 2, png::ColorType::Rgba, &data),
            144.0,
            72.0,
            "Diagram",
        )
        .unwrap();
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.starts_with("%PDF-"));
        assert!(s.contains("/MediaBox [0 0 144 72]"));
        assert!(s.contains("/SMask"));
        assert!(s.contains("/Title (Diagram)"));
        assert!(s.trim_end().ends_with("%%EOF"));
    }

    #[test]
    fn opaque_rgb_has_no_mask() {
        let pdf = png_to_pdf(&png(1, 1, png::ColorType::Rgb, &[1, 2, 3]), 10.0, 10.0, "x").unwrap();
        assert!(!String::from_utf8_lossy(&pdf).contains("/SMask"));
    }

    #[test]
    fn rejects_bad_input() {
        assert!(png_to_pdf(b"not a png", 10.0, 10.0, "x").is_err());
        let ok = png(1, 1, png::ColorType::Rgb, &[1, 2, 3]);
        assert!(png_to_pdf(&ok, 0.0, 10.0, "x").is_err());
        assert!(png_to_pdf(&ok, f32::NAN, 10.0, "x").is_err());
    }
}
