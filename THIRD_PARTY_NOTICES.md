# Third-party components

Anchor PDF bundles the following components. Their full licence texts are in [licenses/](licenses).

| Component | Version | Used for | Licence | Copyright |
| --- | --- | --- | --- | --- |
| [MuPDF](https://mupdf.com) (WebAssembly build, npm `mupdf`) | 1.28.6 | Rendering, editing, redaction, forms, encryption, saving | AGPL-3.0-or-later | © 2004–2026 Artifex Software, Inc. |
| [Tesseract.js](https://github.com/naptha/tesseract.js) | 7.0.0 | OCR in the browser | Apache-2.0 | © Project Naptha and contributors |
| [Tesseract.js-core](https://github.com/naptha/tesseract.js-core) | 7.0.0 | Tesseract OCR engine compiled to WebAssembly | Apache-2.0 | © Google and the Tesseract contributors; Project Naptha |
| Tesseract language data (tessdata_best, via npm `@tesseract.js-data/*`) | 4.0.0_best_int | English, Dutch, French, German, Turkish and Romanian models | Apache-2.0 (data); MIT (npm packaging) | © Google and the Tesseract contributors |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.3 | Zip files | MIT | © Arjun Barrett |
| [Typst](https://typst.app) (the compiler and its PDF export, built to WebAssembly from [typst-engine/](typst-engine)) | 0.15.1 | E-invoices and Write a document as PDF (PDF/UA-1, PDF/A-3b, PDF/A-2a) | Apache-2.0 | © Typst GmbH and the Typst contributors |
| The Rust crates compiled into that engine (285, each with its licence texts in [licenses/typst-engine-THIRD-PARTY.txt](licenses/typst-engine-THIRD-PARTY.txt)) | see that file | Text layout, fonts, images, PDF writing (krilla), Unicode data | MIT, Apache-2.0, BSD-2/3-Clause, Zlib, Unicode-3.0 and other permissive licences | their authors |
| [Liberation Fonts](https://github.com/liberationfonts/liberation-fonts) | 2.1.5 | Sans, Serif and Mono text you add | SIL OFL 1.1 | © 2012 Red Hat, Inc.; digitized data © 2010 Google Corporation |
| [Dancing Script](https://github.com/googlefonts/DancingScript) | Google Fonts (npm `@expo-google-fonts/dancing-script` 0.4.2) | Typed signatures | SIL OFL 1.1 | © 2016 The Dancing Script Project Authors |
| [Great Vibes](https://github.com/googlefonts/great-vibes) | Google Fonts (npm `@expo-google-fonts/great-vibes` 0.4.1) | Typed signatures | SIL OFL 1.1 | © 2015 The Great Vibes Pro Project Authors |
| [Carlito](https://github.com/googlefonts/carlito) | 20230309 (Debian `fonts-crosextra-carlito`) | The text of e-invoice PDFs, and the sans serif font in Write a document | SIL OFL 1.1 | © 2010–2013 tyPoland Łukasz Dziedzic |
| [Caladea](https://github.com/huertatipografica/Caladea) | 20130214 (Debian `fonts-crosextra-caladea`) | The serif font in Write a document | Apache-2.0 ([licenses/Caladea-Apache-2.0.txt](licenses/Caladea-Apache-2.0.txt)) | © 2012 Huerta Tipográfica |
| [Caveat](https://github.com/googlefonts/caveat) | Google Fonts (npm `@expo-google-fonts/caveat` 0.4.2) | Handwriting text and typed signatures | SIL OFL 1.1 | © 2014 The Caveat Project Authors |

The fonts are embedded unchanged in PDFs you create (subset to the characters used), which the SIL Open Font License allows; the licence does not apply to documents made with the fonts.
