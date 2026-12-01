# Security

## Reporting a problem

Please report security problems privately, through GitHub's **Report a vulnerability** button in the *Security* tab of this repository, rather than in a public issue. Without a GitHub account, e-mail [support@fairdocks.com](mailto:support@fairdocks.com) instead. Include the steps or a file that shows the problem. You will get an answer as soon as possible, and credit if you want it.

## How the app protects you

- All PDF processing happens inside the browser's WebAssembly sandbox, in a Web Worker.
- A strict Content Security Policy blocks inline scripts, `eval`, plug-ins and every network connection to other servers.
- Redaction uses MuPDF's redaction, which removes text, image pixels and covered line art from the page content instead of drawing a box on top.
- Passwords are applied with AES-256 encryption.
- Digital signatures with an eID card follow PAdES baseline B-B (ETSI EN 319 142): the CMS signature covers every byte of the file except itself, carries the signing-certificate-v2 attribute and no signing-time attribute (the time is in the signature's /M entry). The page never sees the private key or the PIN: the card signs a hash, and the PIN is typed in a separate window (for Belgian cards, Web eID reaches the card through the official Belgian eID software's PKCS#11 module, which shows its own PIN dialog). Responses are accepted only from the page's own window and origin, as in Web eID's own library. `tests/esign.py` checks every signature with pyHanko, an independent validator.

## Keeping dependencies current

PDF files can be crafted to attack PDF software, so the bundled MuPDF must be kept up to date. `npm run vendor` refreshes `vendor/` from the versions pinned in `package.json`; check MuPDF's release notes for security fixes when updating.
