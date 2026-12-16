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
- Select jobs in different cities, review them on the map or in a list and copy the original links for career-ops. The selection stays in this browser and never becomes part of a shared map URL.

- **Get career-ops** opens installation instructions and a preview of the web app. Switching tabs keeps the same jobs on screen. Example scores illustrate the interface. Only the original links and review instructions are copied.

The demo uses reserved example domains. The jobs and employer links are examples. Company submissions are disabled in the demo. Optional production media, contributor portraits, employer artwork, commercial data and private reports are excluded from this repository.

## Find your way through the code

| Area | Entry points |
| --- | --- |
| Story and globe | [Chapters](public/story.js), [globe](public/earth.js), [camera](experiments/story/flights.js), [mobile navigation](experiments/story/navigation.js) |
| Search box | [Suggestions and intent](experiments/entities/model.js), [controls](experiments/entities/search.js), [requests](public/data.js) |
| Results and ranking | [Catalog](catalog.mjs), [candidate sets](search-results.mjs), [ranking](search-ranking.mjs), [location filters](search-geography.mjs) |
| Comparing jobs | [Browser storage](public/selection-store.js), [review](public/shortlist.js), [selection map](public/selection-map.js) |
| Getting started | [Install and waitlist dialog](experiments/story/setup.js), [dialog styles](experiments/story/setup.css) |
| Employer contributions | [Submit a public link](public/intake.js), [receipt tests](test/intake.test.mjs) |
| Public pages | [Sharing, social images and structured data](sharing.mjs), [profiles and sitemap](companies.mjs) |
| Local fixtures | [Disposable environment](demo.mjs), [catalog generator](test/demo-catalog.mjs), [small search fixture](test/catalog-fixture.mjs) |
| HTTP and deployment | [Handler](server.mjs), [search workers](search-service.mjs), [bundle builder](map-bundle.mjs), [same-origin container](deploy/origin/README.md) |
| Optional search counts | [Categories](search-demand.mjs), [encryption](map-insights.mjs), [offline reader](usage-report.mjs), [operator guide in Spanish](MEDICION-MAPA.md) |

## Check a change

```sh
npm test
```

The default suite uses synthetic inputs and runs mobile and desktop checks in a simulated browser with Canvas. It also checks the HTTP handler, shared images, search ranking, map filters, shortlist storage and optional demand counters. See [Contributing](CONTRIBUTING.md) for targeted tests, manual browser checks and the boundary between the demo and an operator deployment.

## Employer suggestions

On the hosted map, visitors can submit a public company website, careers page or job link. The map shows the cleaned address before sending it. The host owns `POST /api/v1/companies` and stores suggestions separately from the public catalog. A saved suggestion is pending review. It does not publish an employer or a job. An unrecognized board can still be a useful lead. Only show a receipt after the registry confirms storage. The standalone demo never forwards a submission.

## Privacy and data

Selection and saved-search preferences use browser storage. A share link exposes the filters you choose to share. Dynamic searches and place suggestions use a form POST. The server needs search filters to serve the request.

Weekly demand summaries are disabled by default. If configured, the server counts recognized catalog categories in groups of five, separately for searches with and without results. These summaries omit typed queries, IP addresses, visitor IDs and selected jobs. The browser offers an exclusion setting and the server honors DNT and GPC. The offline reader and its synthetic example are public code. Actual reports and decryption keys remain with the operator.

## License and credits

The original code is provided under the [MIT license](LICENSE). See [third-party credits](THIRD_PARTY.md) for map data, fonts, flags and icons. A source checkout contains no production job database or license to redistribute employer artwork.
