# Anchor PDF

**Free PDF tools that never upload your files.** Edit, sign, merge, organize, compress, redact, fill forms, read scans (OCR) and convert PDFs, entirely in your browser. There is no server: the app is a set of static files, and your documents are opened, changed and saved on your own device.

> "Anchor PDF" is a working name. See [Name](#name) below.

![The editor with text, a signature, a redaction, page numbers and a watermark](docs/screenshot-editor.png)

## What it does

Anchor PDF is a PDF viewer first: open a file and every tool works on the page in front of you. Tool settings open in a panel beside the page instead of covering it. The tools sit in the bar on the left, grouped under plain headings (Edit, Comment, Sign, Protect, Pages, Convert). The bar starts wide, with the names beside the icons; the button at the bottom switches to compact (names under the icons), and the choice is remembered. Windows narrower than 1100 pixels always get the compact bar, so the page keeps its room. The sun or moon button at the top switches between a light and a dark theme; until you pick one, the app follows your device. **Appearance** (the palette button next to it, or the ⋯ menu) also has nine colour presets (the hues of the GNOME desktop, each checked for contrast in light and dark), **high contrast** (text at 7 to 1 or more, solid borders and a thicker focus ring; *Automatic* follows the device's "Increase contrast", and Windows contrast themes are always followed), dark pages for night reading, where photos keep their colours (also the page button next to the theme button), and a **text size** for the interface from 90% to 150% (menus, tool bar, panels and dialogs; the PDF page keeps its own zoom, so the page and what you place on it stay exact). The interface speaks English, Dutch, French, German, Turkish, Romanian, Spanish, Italian, Polish and Portuguese (Portugal); it follows your device's language, and *Appearance* (the palette button) lets you choose another. Where the usual PDF word is unclear, the clearer one is used (Redact is *Weglakken* in Dutch, not *redigeren*), and searching for the familiar word still finds the tool. **Search tools** in the top bar (or Ctrl+K) finds any tool or action by name, also in the words other apps use ("combine", "unlock", "shrink"), goes to a page number, or searches the document's text.

| | |
| --- | --- |
| **Read** | Several files open at once in tabs (Ctrl+Tab), recent files on the start screen, page thumbnails, **bookmarks** you add (Ctrl+B), rename, move, delete and search, or make from the document's headings or one per combined file (saved in the file, and the files' own follow their pages through merging and reordering), clickable links, find, fit width or whole page, two pages side by side (with the first page alone as a cover, like a printed book), one page at a time, the pages last to first, **read mode** (Ctrl+H: only the pages, every bar out of the way, Esc brings them back), full screen reading, print with your edits, document properties with a word count. **Text view** shows the words of the pages rewrapped to the window, in a size you choose, for a small screen or tired eyes. **Read aloud** reads the pages sentence by sentence with the voices installed on your device (online voices are not used, so the words stay on the computer). **Rulers** in centimetres or inches, with guides you drag from them onto every page, and a **loupe** that magnifies the page under the pointer. **Page transitions** (fade, wipe, push, blinds and more, and pages that turn by themselves) play in full screen reading and are saved in the file, so other PDF apps show them too. A **Favourites** tab holds the buttons you pick (right-click any button) |
| **Edit** | Add text (any Latin script: Ş, ğ, ı, ș, ț, é, ß…), change a line of the document's own text, white-out (it removes what it covers, not just paints over it), shapes (also polygons), freehand drawing, pictures. **Links** to a web address, an e-mail address or a page, drawn over words or pictures, or made from every address written in the text. **SnapShot** copies part of a page as a picture; Ctrl+V pastes a copied picture or text onto the page, and Ctrl+C / Ctrl+V copy what you added to another page. Colours come from quick swatches or a palette of 50 named colours (arrow keys work), with your recent colours and the system colour picker |
| **Sign** | Draw, type or upload a signature, place and resize it; optionally remember it on this device |
| **Sign with eID** | A digital signature with a European eID card: PAdES (ETSI.CAdES.detached) with signing-certificate-v2, over the whole file, with an optional visible box. Uses [Web eID](https://web-eid.eu) (free, open source) and, for cards that need it, the card issuer's own eID software; the PDF never leaves the device |
| **Check signatures** | A signed PDF says who signed it. **Signatures** (the button on that notice, or the ⋯ menu) checks each digital signature on your device: whether the file changed after it, and whether it matches the signer's certificate (RSA, RSA-PSS and EC keys; PAdES and the older Adobe format). It shows the certificate's holder, organisation, issuer, validity, serial number and SHA-256 fingerprint, and saves the certificate as a .cer file to open in Windows. It does not check whether the certificate is trusted or revoked: that needs the issuer's servers |
| **E-invoices made readable** | More and more companies send each other structured e-invoices (UBL, through the Peppol network) instead of PDFs. Open the .xml file (or **E-invoice to PDF** on the start screen, in the ⋯ menu or in search) and Anchor PDF makes a normal invoice of it, in your language: who sends it to whom, every line, VAT per rate, the totals, how to pay (IBAN, BIC and the structured communication, checked with its modulo 97). The PDF is tagged for screen readers (PDF/UA-1) and fit for the archive (PDF/A-3b), and carries the original XML inside, byte for byte. Files the supplier put inside the e-invoice, often its own PDF, open in a tab. UBL invoices and credit notes (Peppol BIS Billing 3.0) are read; CII (Factur-X, ZUGFeRD, XRechnung) not yet. The engine that makes the PDF ([Typst](https://typst.app), built to WebAssembly) loads the first time you use it, about 10 MB, and works offline after that |
| **Write a document** | A simple editor for a letter, a report or notes (**Write a document** in the left bar under Create, on the start screen, in the ⋯ menu or in search), laid out like Word: the title and Make the PDF in the title bar, and a ribbon with New, Font, Paragraph, Styles, Insert, Page and Document. Headings, bold, italic, underline, lists, quotes, links, tables whose first row is the header, pictures and page breaks, plus a letter template with today's date. **Make the PDF** gives a tagged PDF that screen readers can follow (PDF/UA-1): it carries the title and the language you set, headings never skip a level, and every picture has a description or is marked as decoration. Tick **Also fit for archiving** to make it PDF/A-2a as well. A4 or US Letter, page numbers as 1/10, Carlito (sans serif) or Caladea (serif) from 10 to 14 pt. Text pasted from Word, Google Docs or a web page keeps its headings, bold, italic, links, lists and tables, and loses the rest. The draft stays on your device as you type, and **Edit the text** on the finished PDF brings it back. It uses the same Typst engine as the e-invoices |
| **Review** | Highlight, underline, strike out, squiggly line, *Replace text* and *Insert text* marks, sticky notes, text boxes and callouts, all saved as real PDF comments that other apps can read and edit. The **Comments** panel lists every comment, also the ones the file already had (with replies), page by page: jump to one, change its words, delete it (Ctrl+Z brings it back), hide them all while reading, or make a summary of them as a new PDF. *Highlight all* in Find marks every match. Comments and links stay in the file when you reorder, delete or merge pages. Give each comment a review status (Accepted, Rejected, Cancelled, Completed) that other PDF apps show too. Work with others without a server: export the comments as an XFDF or FDF file (or send them by e-mail), and import comments files, or a reviewer's copy of the PDF, into yours; what is already there is not added twice |
| **Redact** | Draw boxes or select text, or *find every match of a word* and redact them all. The boxes show solid black, like the result; select one to see what is under it. The text and pictures under the boxes are removed from the file, not just covered |
| **Forms** | Fill text fields, checkboxes, radio buttons and lists; optionally lock the form when saving. Make your own fillable form too: text fields, check boxes, radio buttons, dropdown lists, date fields and signature fields, each with a name, a description for screen readers, required or read only, and its own options (several lines, a character limit, choices, a date format). *Try the form* opens the result in a new tab to fill in. *Find fields* makes a flat form fillable in one click: it finds the answer lines, rows of underscores, empty boxes and table cells and the check boxes, also in a scan, and names each field after its label. Form data goes in and out as XFDF, FDF or CSV, and *Collect answers* puts the answers of many filled-in forms in one spreadsheet |
| **Pages** | Rotate, delete and drag pages right in the thumbnail bar (right-click for more); merge PDFs and images, insert blank pages, replace pages with pages of another file, extract pages, split into several files; **page size**: A4, US Letter or your own size, the content shrunk or enlarged to fit or kept at its size and centred, with comments, links and form fields moved along; start a new blank PDF |
| **Save** | In Edge and Chrome, Save writes straight back into the PDF you opened (Ctrl+S), like a desktop app; Save as and Download a copy are always there. Other browsers download the result. **Send by e-mail** (the envelope next to Print) hands the PDF, with your changes, to the share menu of Windows, macOS or your phone (Outlook, Mail, Gmail…); where the browser has no share menu, it downloads the PDF and opens a new e-mail to attach it to |
| **Privacy** | Three tools of their own, plus *Check before you send* on the start screen. **Hidden text** finds text that a black or white box only covers; **Hidden info** shows author and program details, earlier versions, GPS in photos and more; **Personal data** finds account and ID numbers. Together they show what a PDF gives away besides what you see: text that a black or white box only covers (removed for real, the page keeps its look, and new text typed over such a box is written again), author and program details, earlier versions kept inside the file, names on comments, attachments, scripts, camera and GPS details in photos (per photo: the page, camera, date taken, GPS position, software, author and editing history), private program data and old thumbnails. Finds bank account numbers (IBAN), national register numbers, company and card numbers, e-mail addresses and phone numbers, checking their check digits, so you can black them out. Saves a clean copy, under a size limit if you want, and checks that copy again |
| **Document** | Page numbers, or a header and footer with words in any of six places and the page number, number of pages, date, file name and a Bates number (ACME000001); page labels (i, ii, iii for the front pages, then 1, 2, 3) that PDF readers show in their page box; watermarks, and a background (a colour or a picture behind the text, on every page or one); files attached inside the PDF (add them, save them, take them out; they stay when files are merged); password protection (AES-256), also on many files at once, and removing a password you know; limits on printing, copying and changes for others, with an honest note that some tools ignore them |
| **Compress** | Clean-up only, recommended (photos at most 2000 px), strongest (1400 px), or the gentlest level that fits under a size limit (2, 5, 10 or 20 MB); shows before and after sizes |
| **OCR** | Reads scanned pages and photos of paper in English, Dutch, French, German, Turkish and Romanian and adds an invisible text layer, so you can search and copy the words. A banner offers it when a PDF turns out to be a scan. Afterwards **Edit text** also works on the photographed lines: the old line is painted over in the paper's own colour |
| **Convert** | PDF to Word (.docx), Excel (.xlsx: tables rebuilt into rows and columns, amounts as numbers and dates as dates), PowerPoint (.pptx: one slide per page with editable text), PNG, JPG or text; every picture in a PDF as a file (photos keep their original JPEG bytes); images (JPG, PNG, WebP, TIFF…), text files, XPS and EPUB to PDF; a PDF from a copied picture or text (Convert › From clipboard) |
| **Compare** | Two versions side by side, every changed, added or removed word marked, with a list to step through (F3). Compares any two open tabs or a file |
| **Everywhere** | Works on Windows, Mac, Linux, Android and iPhone browsers; installs as an app and works offline |

Undo and redo cover everything you add, page changes and rotations. Large files are fine: a 300-page document opens in under a second and only the pages near the screen are kept in memory.

### Honest limits

- **Edit text** changes one line at a time. When the PDF carries the line's font (TrueType, as Word, LibreOffice and browsers write) and that font has every letter you type, the line is saved in the document's own font. Otherwise it uses the closest of the app's open fonts: twins with the same letter widths for Arial, Times New Roman, Courier New, Calibri, Cambria, Georgia, Segoe UI, Verdana, Palatino, Bookman, Century Schoolbook, Century Gothic and Garamond, plus Roboto, Open Sans, Lato, Inter and Montserrat, each with bold and italic; for other fonts, the one whose letters are as wide. Paragraphs do not reflow.
- **PDF to Word** keeps text, bold and italic, sizes, colours and pictures, but simplifies layouts such as columns and tables.
- **OCR** works well on straight, clean scans of printed text. Handwriting is usually not recognised.
- **Signatures** are pictures of a signature, which is what most everyday documents need. They are not qualified electronic signatures under eIDAS; for that, use **Sign with eID**.
- **Screen readers** can use the menus, tools and panels, but not yet read the text of the pages inside the viewer, because pages are drawn as pictures. Accessible PDFs (PDF/UA) are not checked, and what you add to a page is not tagged, so a PDF/UA file is no longer PDF/UA after editing.
- **Checking signatures** tells you whether the file changed and whether the signature matches its certificate. It does not check whether the certificate is trusted or revoked.

## Problems, questions and ideas

Use **Report a problem** or **Ask a question or suggest an idea** in the app's ⋯ menu: they open a ready-made form in this repository's [Issues](https://github.com/anchor-pdf/anchor-pdf/issues), with the app version, browser and system filled in. Nothing from your PDF is sent. Please don't attach PDFs with private information. No GitHub account? E-mail [support@fairdocks.com](mailto:support@fairdocks.com). Security problems: see [SECURITY.md](SECURITY.md).

## Privacy, and how to check it

- Every file is processed by WebAssembly code running in your own browser tab. Nothing is uploaded, because the app has no backend to upload to.
- The page carries a strict [Content Security Policy](index.html): it may only load its own files and **may not connect to any other server** (`connect-src 'self'`). Even a bug, or a malicious change to the code, could not send your files elsewhere without changing that policy, which anyone can see in the source.
- The background worker that reads PDFs is not covered by the page's policy, so it checks every address itself and only loads the app's own files.
- No accounts, cookies, analytics or ads. See [PRIVACY.md](PRIVACY.md).
- **A live check inside the app.** *See it for yourself* on the start screen, or *Files stay on this device* in the status bar, opens a panel that counts every file the app has loaded from its own address, every connection to anywhere else (zero) and every attempt the browser blocked. It updates while it is open, and it names the exact build (commit) you are running, with a link to that version's code.

To verify: open your browser's developer tools (F12, or Ctrl+Shift+I; the ⋯ menu's *Developer tools* entry reminds you, since no page may open them itself), go to the **Network** tab, then open, edit and save a PDF. Apart from the app's own files (and the OCR language files the first time you use OCR), nothing is loaded and nothing is sent.

## Use it

- **Online:** [anchor.fairdocks.com](https://anchor.fairdocks.com), the GitHub Pages site of this repository (see *Deploy* below).
- **As an app:** open the site in Edge or Chrome and choose *Install* in the address bar or menu. It then opens in its own window and works offline.
- **As your PDF viewer on Windows:** in Edge or Chrome, choose ⋯ › *Use it as your PDF viewer* › **Make Anchor PDF my PDF app**. It installs the app if needed and opens Windows' own *Default apps* page, where you type *.pdf*, click the app shown and pick Anchor PDF. Windows lets only you choose a default app (since 2024 it even blocks scripts from changing the PDF setting), so those last clicks are yours. The installed app also offers this once when it first opens. By hand: right-click a PDF in File Explorer, choose *Open with* › *Choose another app* › *Anchor PDF* and tick *Always*. A double-click then opens PDFs in Anchor PDF, and Ctrl+S saves back into the same file. Firefox can pin web apps to the taskbar but cannot make them open files, so use Edge for this.
- **On your own computer:** see *Run locally*.

## Run locally

There is no build step. You only need a web server that sends the right file types (opening `index.html` directly from disk does not work, because browsers block modules and WebAssembly on `file://`).

```sh
npm start            # serves the app at http://localhost:8080 (Node 18 or newer, no install needed)
```

Any static web server works too, as long as `.wasm` files are served as `application/wasm`.

## Deploy

The whole app is static files, so any static host works: GitHub Pages, Cloudflare Pages, Netlify, or your own web space.

**GitHub Pages:** in the repository go to *Settings → Pages* and set *Source* to **GitHub Actions**. The workflow in [.github/workflows/pages.yml](.github/workflows/pages.yml) publishes every push to `main`.

**Microsoft Store:** the app is a Progressive Web App, so [PWABuilder](https://www.pwabuilder.com) can package the published site for the Store.

## For IT departments

Anchor PDF needs no server software and no installer: it is a folder of static files, and every document stays on the PC that opens it.

1. **Host your own copy.** Download `anchor-pdf-v….zip` from [Releases](https://github.com/anchor-pdf/anchor-pdf/releases), check it against the `.sha256` file next to it, and unzip it into a folder of any web server on your network (IIS, nginx, Apache). Serve it over HTTPS, `.wasm` as `application/wasm`, and the `.gz` OCR language files as plain files (no `Content-Encoding`: the app unpacks them itself). For IIS, the included `web.config` sets the file types. The security policy is part of `index.html`, so your copy also refuses connections to any other server. It works on networks without internet access, OCR included.
2. **Put it on every PC.** The Edge and Chrome policy *WebAppInstallForceList* (Intune settings catalog or group policy) installs it silently for every user. Example value:
   ```json
   [{ "url": "https://intranet.example.org/anchor-pdf/", "default_launch_container": "window", "create_desktop_shortcut": true }]
   ```
3. **Update** by replacing the folder with the next release. Running copies switch to the new version the next time they start.
4. **Check what it does:** the live check in the app (*Files stay on this device*), the exact build and its source code in *About*, and your browser's Network tab.
5. **Accessibility:** every release is checked with axe-core against WCAG 2.2 levels A and AA on 42 screens in light and dark mode, and again with high contrast (`tests/a11y.py`); every accent colour pair is computed from the style sheet (4.5 to 1 for text, 7 to 1 in high contrast). Automated checks find many problems but not all, so a review with keyboard-only and screen-reader users is still on the list. Screen readers can use the menus, tools and panels, but cannot yet read the text of the pages in the viewer, and PDF/UA tags are not added to what you place on a page.
6. **Updates are small:** the PDF engine (about 5 MB) and the fonts are kept between versions, so a new version downloads only the app itself, a few hundred kilobytes.

Not tested yet: making Anchor PDF the default PDF app for all users through policy. For now each user picks it once with *Open with › Always*.

## How it is built

```
index.html           page skeleton and the Content Security Policy
sw.js                offline cache of the app's own files
src/main.js          app shell: opening files, tools, views, find, menus
src/viewer.js        page rendering, everything you add on top, all pointer tools, forms
src/viewtools.js     Text view, rulers and guides, the loupe, read aloud, page transitions
src/doctools.js      background, attachments, limits on editing, a password on many files, pictures as files, replace pages
src/bookmarks.js     the bookmarks in the sidebar: add, rename, move, delete, search, from the headings, one per file
src/links.js         what a drawn link points at, and links made from the addresses in the text
src/pagesize.js      page size: A4, Letter or your own, with everything on the page moved along
src/clipboard.js     SnapShot, copy and paste on the page, a PDF from the clipboard
src/organize.js      page overview: thumbnails, drag to reorder, rotate, delete, extract
src/dialogs.js       download, signature, page numbers, watermark, password, compress, convert, split
src/ocr.js           OCR with Tesseract (runs in its own worker)
src/compare.js       Compare two PDFs: side-by-side view and the list of differences
src/diff.js          word-by-word differences (Myers' algorithm, as in git diff)
src/xlsx.js          PDF to Excel: rows and columns from word positions, numbers and dates
src/pptx.js          PDF to PowerPoint: editable text over a picture of each page
src/recent.js        recent files (file references in the browser's own storage)
src/rating.js        the question about a rating in the Microsoft Store (after real use; Windows only)
src/esign.js         signing with an eID card: the panel and the messages to Web eID
src/pades.js         the PAdES signature: byte range, signed attributes, CMS
src/asn1.js          DER helpers to read certificates and write CMS
src/export.js        turns on-screen edits into engine instructions
src/worker.js        the PDF worker: owns MuPDF and every open document
src/engine.js        all PDF reading and writing (also runs in Node for the tests)
src/docx.js          the Word writer
src/fonts.js         fonts for added text, identical on screen and in the file
src/einvoice.js      e-invoices: reads UBL (Peppol), lays out the invoice for Typst
src/typst.js         loads the Typst engine when a feature needs it
src/writer.js        Write a document: the editor, pasting, and the layout for Typst
typst-engine/        the Typst engine's source (Rust): Typst markup in, PDF out (PDF/UA, PDF/A)
vendor/              MuPDF (WebAssembly), Tesseract.js and its language data, fflate, the Typst engine with Carlito and Caladea
fonts/               Liberation Sans/Serif/Mono, Dancing Script, Great Vibes, Caveat
```

Some design choices:

- **MuPDF does the PDF work.** It renders pages, finds and selects text, fills forms, applies true redactions (`applyRedactions` removes text, image pixels and covered vector graphics), encrypts, rewrites images and writes the file. It runs in a Web Worker, so the page never freezes.
- **What you add stays editable until you save.** Text boxes, pictures, shapes and drawings are kept as objects in page coordinates (points, origin top-left). When you download, the engine writes them into each page as one Form XObject, wrapped so it cannot disturb the original drawing state. Text is embedded with a Type 0 font (Identity-H with a ToUnicode map), so every character is real, searchable text, and fonts are subset to the characters used.
- **What you see is what you get.** The same font files are used on screen and in the PDF, with kerning and ligatures off on both sides, and the baseline is measured in the browser.
- **Rotating a page keeps your edits in place.** Objects are transformed with the page, and text and pictures get a rotation angle.

## Tests

```sh
npm test                                  # engine tests in Node (no browser needed)
python3 tests/smoke.py                    # editing, organizing and saving in Chrome
python3 tests/tools.py                    # forms, password, compress, convert, split, OCR, phone and dark mode
python3 tests/esign.py                    # eID signing with a stand-in for Web eID; pyHanko validates the result
python3 tests/interactions.py             # styles, moving, resizing, undo, comments, find and redact, 300 pages
python3 tests/formfields.py               # making a form: every kind of field, names, properties, undo, Try the form, read back with pdfium
python3 tests/headerfooter.py             # header & footer, Bates numbering, page labels, page numbers in Dutch
python3 tests/comments.py                 # comment tools: kinds of marks, text boxes, callouts, cloud, the Comments panel with the file's own comments, summary, a new page order
python3 tests/review.py                   # comments in and out (XFDF, FDF, a reviewer's copy), review status, form data in and out, collect answers, find fields (flat form and scan)
python3 tests/viewer.py                   # bookmarks, links, two pages, full screen, sidebar page tools, print, open, drop, save into the file
python3 tests/doctools.py                 # background, attachments (also through a merge), limits on editing and a password to open read back with pikepdf, a password on many files, pictures as files, replace pages, a blank PDF
python3 tests/navtools.py                 # bookmarks (added, renamed, moved, deleted, searched, from the headings, one per file, after Reverse), links (drawn, from addresses), page size, SnapShot and paste, PDF from the clipboard, polygons; saved files read back with PyMuPDF
python3 tests/rating.py                   # the rating question: after a save on the third day of use, Store version and Windows browsers, Not now (a week), No thanks (two weeks), never after Rate it, not in read mode or outside Windows
python3 tests/readmode.py                 # read mode (Ctrl+H) gives the pages the whole window, the hint bar only for tools with choices, regular labels, full screen reading in every layout
python3 tests/viewtools.py                # one page at a time, cover page, reverse view, Text view, rulers and guides, loupe, word count, read aloud (device voices only), page transitions read back with pikepdf, Favourites
python3 tests/signatures.py               # Signatures panel on pyHanko-signed PDFs: RSA, EC, RSA-PSS, a changed file, a damaged signature
python3 tests/menus.py                    # the ⋯ menu, recent files, colour palette, Send by e-mail, Developer tools, search, Make Anchor PDF my PDF app, text size
python3 tests/i18n.py                     # every interface language: names fit the tool bar, no unfilled {placeholders}, panels open, Write a document translated and not cut off
TEXT_SIZE=1.5 python3 tests/i18n.py       # the same at the largest interface text size: the tool bar may scroll, but no name is cut off
python3 tests/offline.py                  # offline copy: each file downloaded once, an update keeps the 5 MB engine, works with no network
python3 tests/a11y.py                     # accessibility with axe-core (WCAG 2.2 A and AA) on 42 screens (menu, palette, Signatures panel, an e-invoice and Write a document included), light and dark, plus the contrast of every accent colour; needs `npm install`
CONTRAST=more python3 tests/a11y.py       # the same with Appearance > Contrast > High
python3 tests/einvoice.py                 # e-invoices: amounts, VAT, payment, PDF/A-3b and PDF/UA-1, the XML inside, credit notes, offline, Dutch
python3 tests/writer.py                   # Write a document: styles, lists, a table, a described picture, a link, page breaks, pasting from Word and Google Docs, PDF/UA-1 tags, PDF/A-2a, the draft, the letter, a phone
BROWSER=firefox python3 tests/viewer.py   # any browser test also runs in Firefox
CSP=1 python3 tests/smoke.py              # with the page's strict security policy enforced
```

The browser tests use Playwright for Python with Chrome (or Firefox with `BROWSER=firefox`), serve the app at `http://127.0.0.1:8765/` (run `PORT=8765 npm start` first) and check the downloaded and printed PDFs with a different engine (pdfium) to make sure the files are right, not just the screen.

## Updating the bundled libraries

The files in `vendor/` and `fonts/` are copied from npm packages, so they can be checked and updated:

```sh
npm install
npm run vendor     # copies MuPDF, Tesseract.js, language data, fflate and fonts into place
```

Keep MuPDF up to date: PDF files can be crafted to attack PDF software, and new MuPDF releases fix such problems.

## Licence

Anchor PDF is free software under the **GNU Affero General Public License v3.0 or later** ([LICENSE](LICENSE)). You may use it for any purpose, study it, share it and change it. If you run a changed version for other people, for example on a website, you must offer them its source code under the same licence. The AGPL is required by MuPDF, which is also AGPL-licensed.

Bundled components and their licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); the full licence texts are in [licenses/](licenses).

## Name

**Anchor PDF**: a safe harbour for your documents. Your files stay anchored on your own device, because there is no server to send them to. Free PDF editor. No upload. No catch.

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). For security problems, see [SECURITY.md](SECURITY.md).

**Translations.** Each language is one file in [src/locales](src/locales): the English text is the key and the translation its value. Plural texts are keyed `"one|other"` and hold the forms the language needs (`one`, `few`, `many`, `other`). A `"short:…"` entry gives a shorter tool name for the narrow tool bar. Anything missing simply shows in English. If you are a native speaker and something reads wrong, a pull request or an issue is very welcome; `python3 tests/i18n.py` checks that every language still fits the screen.
