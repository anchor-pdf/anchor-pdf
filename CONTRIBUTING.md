# Contributing

Thank you for helping. A few things make reviews quick:

- **No build step.** The app is plain JavaScript modules, HTML and CSS. Run `npm start` and open http://localhost:8080.
- **Keep the promise.** Nothing may send user files anywhere. Do not add analytics, remote fonts, CDNs or network calls; the Content Security Policy in `index.html` would block them anyway.
- **PDF logic goes in `src/engine.js`** and gets a test in `tests/engine.test.mjs` (`npm test`). The interface lives in the other files in `src/`.
- **Check the file, not just the screen.** The browser tests in `tests/` download the result and read it back with a different PDF engine.
- **Translations are very welcome.** The interface is English for now; a translation layer is on the roadmap.
- **Licence.** Contributions are accepted under the project's licence, the AGPL-3.0-or-later.

Please describe what you changed and how you tested it in the pull request.
