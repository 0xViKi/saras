//! Read Mermaid from stdin, write SVG to stdout:
//! `cargo run -p saras-diagram --example to_svg < diagram.mmd > out.svg`
use std::io::Read;

fn main() {
    let mut src = String::new();
    std::io::stdin()
        .read_to_string(&mut src)
        .expect("read stdin");
    match saras_diagram::render(&src) {
        Ok(d) => print!(
            "{}",
            saras_diagram::to_svg(&d, &saras_diagram::Theme::LIGHT)
        ),
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(1);
        }
    }
}
