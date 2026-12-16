# Testing the map in browsers

Use a local server with the demo catalog. The optional matrix runs separately
from npm test so that contributors can change the data layer without installing
browser binaries. In a development checkout with Node 26 or newer, run

```sh
npm ci
npm install --no-save --package-lock=false playwright-core@1.66.0
node node_modules/playwright-core/cli.js install chromium firefox webkit
npm run demo -- --port 3211
```

With the demo still running, open a second terminal in the same folder and run

```sh
node experiments/performance/browser-matrix.mjs 3211
node experiments/performance/first-visit.mjs 3211
```

The first-visit test holds the map bundle on the browser side so that the
timing is reproducible even over loopback. It checks an early double Enter
with Spanish role and city text, an edit that cancels a queued search, a
suggested role, the filters button, rotation, and a failed bundle download.
A passing test proves that those interactions survived the delay. It does
not measure real connection speed or device frame rate.

To collect screenshots or use a local Chrome install, set the relevant variables.
For example, the following command runs the Chrome checks with screenshots.

```sh
MAP_SCREENSHOTS=.qa/browser-matrix MAP_ENGINES=chromium MAP_CHROME_CHANNEL=chrome node experiments/performance/browser-matrix.mjs 3211
```

The runner connects to the loopback address, creates a fresh browser context
for each case, and exits with a failure if any case fails. Keep screenshots
from private catalogs out of pull requests. The checks measure the content
box against the visible viewport, including both offsets and enough room for
the input. They also check that the close control, suggestions, and submit
button remain usable after the viewport changes.

## How to interpret the results

- The [Playwright engines](https://playwright.dev/docs/browsers) exercise
  Chromium, Firefox, and WebKit. Desktop Firefox runs the touch and viewport
  tests without mobile meta viewport emulation. WebKit runs a browser build
  maintained for automation. Confirm findings on Safari before making
  claims about a specific iPhone or iPad.
- [Device emulation](https://playwright.dev/docs/emulation) uses CSS pixel
  sizes, touch, and device scale. The matrix includes 320–430 pixel phones,
  landscape, tablets, and desktop. Browser zoom, OS font size and toolbar
  height can change the dimensions reported on one physical model.
- The translation fixture expands common labels locally. It exercises inline
  wrappers and longer Spanish text without sending a page to a provider.
- In chapter three, a click or tap must focus the searchable country field.
  Keyboard navigation changes the suggested country. Only a click, tap
  or Enter should move the map. The tests exercise Spanish input, dismissal,
  empty results, arrow navigation and a second destination.
- The keyboard test replays viewport changes, including horizontal and
  vertical offsets, on an isolated page. Chromium also pans a zoomed page
  through its native compositor. A 464 pixel layout at 125% zoom leaves
  roughly 371 pixels visible. A rightward pan exposed the original bug.
  See [Chrome's viewport model](https://developer.chrome.com/blog/viewport-resize-behavior/).
- For a physical check, open the translated map on Chrome for Android 16,
  tap the hero input, type a few letters, then dismiss the keyboard. Check
  the first letters, icons, close control and footer after rotating and
  zooming. Repeat in Safari with the toolbar expanded and collapsed. On
  real devices, also check momentum scrolling and the last story links.
  [Chrome Device Mode](https://developer.chrome.com/docs/devtools/device-mode/)
  documents where simulation ends. Use a real device for frame timing.
