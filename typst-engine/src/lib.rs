// SPDX-License-Identifier: AGPL-3.0-or-later
//! Typst for Anchor PDF: Typst markup in, a PDF out, entirely in the browser.
//!
//! The app hands over the fonts and any files the document needs (pictures, an XML invoice to attach),
//! then asks for a PDF with the standards it wants: "ua-1" for an accessible PDF (PDF/UA-1),
//! "a-3b" for an archive copy that may carry the original file inside (PDF/A-3b), or none.
//! Typst writes tagged PDF by default, so even a plain PDF has a baseline of accessibility.
//! Nothing here reaches the network: there is no package registry and no file system.

use std::collections::HashMap;

use typst::diag::{FileError, FileResult, SourceDiagnostic};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World, WorldExt};
use typst_layout::PagedDocument;
use typst_pdf::{PdfOptions, PdfStandard, PdfStandards, Timestamp};
use wasm_bindgen::prelude::*;

fn file_id(path: &str) -> Result<FileId, String> {
    let vpath = VirtualPath::new(path).map_err(|e| format!("bad path {path}: {e:?}"))?;
    Ok(FileId::new(RootedPath::new(VirtualRoot::Project, vpath)))
}

struct AnchorWorld<'a> {
    library: &'a LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: &'a [Font],
    main: FileId,
    source: Source,
    files: &'a HashMap<FileId, Bytes>,
    today: Option<Datetime>,
}

impl World for AnchorWorld<'_> {
    fn library(&self) -> &LazyHash<Library> {
        self.library
    }
    fn book(&self) -> &LazyHash<FontBook> {
        &self.book
    }
    fn main(&self) -> FileId {
        self.main
    }
    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main {
            Ok(self.source.clone())
        } else {
            Err(FileError::NotFound(id.vpath().get_with_slash().into()))
        }
    }
    fn file(&self, id: FileId) -> FileResult<Bytes> {
        self.files.get(&id).cloned().ok_or_else(|| FileError::NotFound(id.vpath().get_with_slash().into()))
    }
    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }
    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        self.today
    }
}

/// One engine per page load: fonts are added once, files per document.
#[wasm_bindgen]
pub struct Engine {
    library: LazyHash<Library>,
    fonts: Vec<Font>,
    files: HashMap<FileId, Bytes>,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Engine {
        Engine { library: LazyHash::new(Library::default()), fonts: Vec::new(), files: HashMap::new() }
    }

    /// Adds a font file (TTF, OTF or a collection) and returns how many faces it held.
    pub fn add_font(&mut self, data: Vec<u8>) -> usize {
        let before = self.fonts.len();
        self.fonts.extend(Font::iter(Bytes::new(data)));
        self.fonts.len() - before
    }

    /// The font families the engine knows, for the writer's font menu.
    pub fn families(&self) -> Vec<String> {
        let mut out: Vec<String> = self.fonts.iter().map(|f| f.info().family.to_string()).collect();
        out.sort();
        out.dedup();
        out
    }

    /// Makes a file available to the document under a path such as "/photo.png" or "/invoice.xml".
    pub fn add_file(&mut self, path: String, data: Vec<u8>) -> Result<(), String> {
        self.files.insert(file_id(&path)?, Bytes::new(data));
        Ok(())
    }

    pub fn clear_files(&mut self) {
        self.files.clear();
    }

    /// Compiles Typst markup to a PDF.
    /// `standards`: comma-separated, such as "ua-1", "a-3b" or "" for none.
    /// `date`: today's date as "YYYY-MM-DD", for `datetime.today()` and the PDF's creation date.
    /// Errors come back as plain text, one problem per line, with the line number in the markup.
    pub fn pdf(&self, source: String, standards: String, date: String) -> Result<Vec<u8>, String> {
        let main = file_id("/main.typ")?;
        let today = parse_date(&date);
        let source = Source::new(main, source);
        let world = AnchorWorld {
            library: &self.library,
            book: LazyHash::new(FontBook::from_fonts(&self.fonts)),
            fonts: &self.fonts,
            main,
            source: source.clone(),
            files: &self.files,
            today,
        };
        let document = typst::compile::<PagedDocument>(&world).output.map_err(|d| explain(&world, &source, d.iter()))?;
        let mut list = Vec::new();
        for s in standards.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            list.push(match s {
                "ua-1" => PdfStandard::Ua_1,
                "a-2b" => PdfStandard::A_2b,
                "a-2a" => PdfStandard::A_2a,
                "a-3b" => PdfStandard::A_3b,
                "a-3a" => PdfStandard::A_3a,
                "a-4" => PdfStandard::A_4,
                "a-4f" => PdfStandard::A_4f,
                other => return Err(format!("unknown PDF standard {other}")),
            });
        }
        let standards = PdfStandards::new(&list).map_err(|e| format!("{e:?}"))?;
        let options = PdfOptions {
            standards,
            timestamp: today.map(Timestamp::new_utc),
            ..PdfOptions::default()
        };
        typst_pdf::pdf(&document, &options).map_err(|d| explain(&world, &source, d.iter()))
    }
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

fn parse_date(s: &str) -> Option<Datetime> {
    let mut it = s.split('-').map(|p| p.parse::<i32>().ok());
    let (y, m, d) = (it.next()??, it.next()??, it.next()??);
    Datetime::from_ymd(y, u8::try_from(m).ok()?, u8::try_from(d).ok()?)
}

fn explain<'a>(world: &dyn World, source: &Source, diags: impl Iterator<Item = &'a SourceDiagnostic>) -> String {
    diags
        .map(|d| {
            let line = world
                .range(d.span)
                .filter(|r| r.start <= source.text().len())
                .map(|r| source.text()[..r.start].matches('\n').count() + 1)
                .map(|l| format!("line {l}: "))
                .unwrap_or_default();
            let hints: Vec<String> = d.hints.iter().map(|h| format!(" (hint: {})", h.v)).collect();
            format!("{line}{}{}", d.message, hints.join(""))
        })
        .collect::<Vec<_>>()
        .join("\n")
}
