# Privacy

Anchor PDF is built so that your documents never leave your device.

## What happens to your files

- Files you open are read by the web page in your browser, processed by code running in your browser (MuPDF and Tesseract compiled to WebAssembly), and saved back to your device when you download.
- They are never uploaded. The app has no server-side part: it is a set of static files.
- The page's Content Security Policy only allows it to load its own files and blocks connections to any other server (`connect-src 'self'`).

## Signing with an eID card

When you sign with your eID, the page talks to the Web eID browser extension on your own computer (by messages inside the page, not over the network). It sends Web eID a hash of what is signed (a fingerprint of 32 to 64 bytes, from which the document cannot be read back) and receives your signing certificate and the signature. You type your PIN in a separate PIN window (for Belgian cards, the Belgian eID software's), never in the page. The certificate, with your name, is placed in the signed PDF, as in every digital signature. Nothing else is sent anywhere.

## What is stored in your browser

- **App files:** the installed app keeps its own program files, fonts and, after first use, the OCR language files in the browser cache, so it works offline. These are the app's files, never yours.
- **Signatures:** only if you tick *Remember this signature on this device*. They are kept in your browser's local storage, on that device only, and you can delete them in the signature window.
- **Recent files** (Edge and Chrome only): a list of the last 12 files you opened, so you can open them again with one click. For each it keeps a reference to the file on your disk (not a copy of it), its name, page count and a small picture of the first page, in your browser's storage on that device. *Clear the list* on the start screen removes it, and *Turn off* (or the menu item *Keep a list of recent files*) stops it. Other browsers cannot reopen a file by themselves, so they keep no list.
- **Rating question** (Windows only): the dates of the last days you used the app with a document (at most 10), how often you saved, and your answer to *Do you like Anchor PDF?*, so the question comes only after real use and at most once a week. They stay in your browser's local storage on that device; nothing is sent. *Rate it* or *Open the Store page* opens the Microsoft Store, where Microsoft's privacy statement applies.
- Nothing else: no cookies, no tracking, no analytics, no advertising, no accounts.

## The website host

Whoever hosts the site (for example GitHub Pages) receives the normal request for the page and its files when you open it, like any website, and may keep technical logs such as IP addresses under its own privacy policy. Your PDFs are not part of those requests.

## Questions

Questions about privacy, or about anything in this policy: e-mail [support@fairdocks.com](mailto:support@fairdocks.com).

## Changes

Because the code is open source (AGPL-3.0), anyone can check these statements against the code. Changes to this policy are part of the project history.
