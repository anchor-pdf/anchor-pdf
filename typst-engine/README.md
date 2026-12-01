# Typst engine for Anchor PDF

[Typst](https://typst.app) compiled to WebAssembly: Typst markup in, a PDF out, entirely in the browser.
Anchor PDF uses it to turn e-invoices into a readable PDF; the writer that makes accessible PDFs will use it too.

- `Engine.add_font(bytes)` adds a font (TTF, OTF or a collection); `Engine.families()` lists them.
- `Engine.add_file(path, bytes)` makes a file available to the document (`json("/invoice.json")`, `pdf.attach(...)`, pictures).
- `Engine.pdf(source, standards, date)` returns the PDF. `standards` is comma-separated: `ua-1` (PDF/UA-1),
  `a-2b`, `a-2a`, `a-3b`, `a-3a`, `a-4`, `a-4f`, or empty. Typst writes tagged PDF in every case.
  Problems come back as text, one per line, with the line number in the markup.

Nothing in it reaches the network: there is no package registry and no file system.

## Build

```
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cargo build --release --target wasm32-unknown-unknown          # about 10 minutes on 2 cores
wasm-bindgen --target web --no-typescript --out-dir ../vendor/typst/v1 --out-name anchor_typst \
  target/wasm32-unknown-unknown/release/anchor_typst.wasm
```

When the engine changes, build into a new folder (`v2`) and point `src/typst.js` at it: the service worker keeps
files under `vendor/` by their address, so a changed file needs a new address.

The licences of the Rust crates inside the build are collected in `../licenses/typst-engine-THIRD-PARTY.txt`.
