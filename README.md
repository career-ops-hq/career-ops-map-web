# career-ops Map

[Explore the map](https://career-ops.org/map) · [Get career-ops](https://github.com/career-ops-hq/career-ops) · [Contribute](CONTRIBUTING.md)

See where employers are hiring, narrow a search to a city or a commute radius, and bring a selection of original job links into career-ops for evaluation.

## Run locally

Use Node.js 26 and npm. The demo builds a disposable SQLite catalog with **8,832 fictional jobs at 17 fictional employers** in real cities. It runs the search engine, map, company profiles and story locally. You can try it without a private catalog, API key, account or deployment.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run demo
```

Open [localhost on port 3211](http://127.0.0.1:3211/map). To use another port, run `npm run demo -- --port 3271`. Stop with Ctrl+C. Restart after editing source files to rebuild the demo.

### Try a search

- Type **Santander** and compare the company and city suggestions. You can combine filters or use a job title as free text.
- Search for **Data engineer** in Madrid. Extend the radius to 25, 50 and 100 km. The map shows how many additional postings each radius brings into scope.
- Try **ingeniero de datos en Madrid** and press Enter straight away. The search box can separate the job title from the city. Check the active filters, choose a suggested place if several match, or keep the original words. A **Related title** label means that the words appear separately in the title.
- Try another role. **New search** starts with a clean set of filters. Choose **Refine** to keep Madrid and edit the role. Switching between the two keeps your drafts until you submit or close the search box. Choose **Save** to keep a search in this browser.
- Open a job and choose **Shortlist**. The same button becomes **View list** and shows the number of saved jobs. Use **Review** to compare locations or **Copy for career-ops** in the results to copy the same links and instructions directly. The selection stays in this browser and never becomes part of a shared map URL.
- Choose **Evaluate with career-ops** to review the instructions for a single job. These include the posting, search context and any questions to check, such as whether the employer can hire in your country. Copying leaves the decision to run the evaluation to you.
- **Get career-ops** opens installation instructions and a preview of the web app. The selected job or shortlist stays available during setup. Example scores illustrate the interface.

The demo uses reserved example domains. The jobs and employer links are examples. Company submissions are disabled in the demo. Optional production media, contributor portraits, employer artwork, commercial data and private reports are excluded from this repository.

### Move around the map

Drag a country or zoom in. City names follow their points while you move, then new names fill the available space. Where space permits, outlying territories stay in separate frames until you open a city or leave the country. For example, Spain shows the Balearic Islands on the main map and keeps the Canary Islands, Ceuta and Melilla in separate frames. A dim outline means there are no mapped cities with matching jobs there.

The [globe](public/earth.js) and [country map](public/cities.js) use frame timing to adjust the amount of detail during movement. The map can simplify coastlines and group small lights while you drag. Search results and the locations you can select stay the same. See the [browser tests](experiments/performance/BROWSER-TESTS.md) for ways to reproduce these gestures and check for label jumps.

With an [atlas](deploy/origin/ATLAS.md) installed, open a city to see nearby towns, example jobs and local features. **Distance** filters by kilometres between town centres. Where a road table is available, **Drive time** estimates which towns you could reach by car in 30, 45 or 60 minutes. These examples exclude live traffic, parking and ferries. Check the actual office and journey before making a decision. A job listed in several towns counts once.

## Find your way through the code

| Area | Entry points |
| --- | --- |
| Story and globe | [Chapters](public/story.js), [globe](public/earth.js), [camera](experiments/story/flights.js), [mobile navigation](experiments/story/navigation.js) |
| Search box | [Suggestions and intent](experiments/entities/model.js), [controls](experiments/entities/search.js), [requests](public/data.js) |
| Results and ranking | [Catalog](catalog.mjs), [candidate sets](search-results.mjs), [ranking](search-ranking.mjs), [location filters](search-geography.mjs) |
| Project stars | [Server-side count from career-ops.org](project-stars.mjs), [header and closing credits](experiments/story/recognition.js) |
| Map detail and travel | [City controls](experiments/story/vicinity.js), [roads](experiments/terrain/travel.js), [map worker](experiments/terrain/paint.js), [offline preparation](experiments/terrain/BUILD.md) |
| Comparing jobs | [Browser storage](public/selection-store.js), [review](public/shortlist.js), [selection map](public/selection-map.js) |
| Getting started | [Install and waitlist dialog](experiments/story/setup.js), [dialog styles](experiments/story/setup.css) |
| Employer contributions | [Submit a public link](public/intake.js), [receipt tests](test/intake.test.mjs) |
| Public pages | [Sharing, social images and structured data](sharing.mjs), [profiles and sitemap](companies.mjs) |
| Local fixtures | [Disposable environment](demo.mjs), [catalog generator](test/demo-catalog.mjs), [small search fixture](test/catalog-fixture.mjs) |
| HTTP and deployment | [Handler](server.mjs), [search workers](search-service.mjs), [bundle builder](map-bundle.mjs), [same-origin container](deploy/origin/README.md) |
| Optional search counts | [Categories](search-demand.mjs), [encryption](map-insights.mjs), [offline reader](usage-report.mjs), [operator guide in Spanish](MEDICION-MAPA.md) |
| Map visits | [Page view and privacy controls](public/usage.js), [tests for URL redaction and opt-outs](test/pageviews.test.mjs) |

## Check a change

```sh
npm test
```

The default suite uses synthetic inputs and runs mobile and desktop checks in a simulated browser with Canvas. It also checks the HTTP handler, shared images, search ranking, map filters, shortlist storage and optional demand counters. See [Contributing](CONTRIBUTING.md) for targeted tests, manual browser checks and the boundary between the demo and an operator deployment.

## Employer suggestions

On the hosted map, visitors can submit a public company website, careers page or job link. The map shows the cleaned address before sending it. The host owns `POST /api/v1/companies` and stores suggestions separately from the public catalog. A saved suggestion is pending review. It does not publish an employer or a job. An unrecognized board can still be a useful lead. Only show a receipt after the registry confirms storage. The standalone demo never forwards a submission.

## Privacy and data

Your shortlist, saved searches and followed companies live in this browser. Sharing a search exposes the filters you include in the link. To return results and place suggestions, the server processes your filters in a POST request.

Hosts can enable weekly search counts. They are off by default in a new installation. For eligible searches the [classifier](search-demand.mjs) recognizes categories such as a role or an employer. The [counter](map-insights.mjs) saves each category separately, in batches of five searches per week, with separate totals for searches with and without results. These counts exclude the text you typed, IP addresses, visitor IDs, precise coordinates and shortlisted jobs. You can [exclude your searches](public/usage.js) under **Search privacy and this device**. The server also honors Do Not Track and Global Privacy Control.

### Detailed maps and driving times

On a deployment with an atlas, the browser requests small, versioned files for the area you explore. The [archive reader](experiments/terrain/archive.js) omits cookies, search text and referrer. The static host (Cloudflare Pages for this release) receives normal connection metadata, including your IP address. File identifiers can reveal the area or town you viewed. These requests are separate from the optional search counts. The application looks up travel times in its own local table. Exploring a city makes no request to a directions service.

### Map visits

On `https://career-ops.org`, the [map](public/usage.js) uses Vercel Web Analytics to estimate daily visitors. Opening the map or a shared search sends at most one page view for `/map` when the tab becomes visible. The URL sent to Analytics omits the original path, query and fragment. The company directory and company profiles are excluded. Changing a filter, opening a job or copying a shortlist sends no Analytics event.

The map checks your exclusion setting, Do Not Track and Global Privacy Control before loading Analytics. The [server](server.mjs) also checks the HTTP headers, so a signal can reach the map even when JavaScript cannot see it. If the map cannot confirm that visits are allowed, it skips the page view. Local demos, previews and other hosts never load this script.

[Vercel](https://vercel.com/docs/analytics/privacy-policy) processes request metadata to estimate visitors, including the browser, device and approximate country. A referring site may also be visible. Vercel discards the visitor session after 24 hours. The map sets no analytics cookies and keeps weekly search counts separate.

### What people look for and where employers are hiring

We plan to publish findings from these counts alongside trends in public job postings. For example, we could show which roles people often search for and where the map needs better coverage. A search without results can point to a gap in our catalog. Five searches can come from one person, and an open posting does not tell us who got hired.

We’ll share aggregate findings with the community. The underlying reports and decryption keys stay private. You can inspect [how the counts work](MEDICION-MAPA.md) and try the [offline reader](usage-report.mjs) with synthetic data.

## License and credits

The original code is provided under the [MIT license](LICENSE). See [third-party credits](THIRD_PARTY.md) for map data, fonts, flags and icons. A source checkout contains no production job database or license to redistribute employer artwork.
