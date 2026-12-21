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

Read [the architecture and release checklist](ARCHITECTURE.md) before changing employer intake, identity matching, search dates or catalog publication. It shows where the Map and MCP read the same cards, how to verify both readers and when to retain an earlier edition.

| Area | Entry points |
| --- | --- |
| Story and globe | [Chapters](public/story.js), [globe](public/earth.js), [camera](experiments/story/flights.js), [mobile navigation](experiments/story/navigation.js) |
| Search box | [Suggestions and intent](experiments/entities/model.js), [controls](experiments/entities/search.js), [requests](public/data.js) |
| Results and ranking | [Catalog](catalog.mjs), [candidate sets](search-results.mjs), [ranking](search-ranking.mjs), [location filters](search-geography.mjs) |
| Project stars | [Server-side count from career-ops.org](project-stars.mjs), [header and closing credits](experiments/story/recognition.js) |
| Map detail and travel | [City controls](experiments/story/vicinity.js), [roads](experiments/terrain/travel.js), [map worker](experiments/terrain/paint.js), [offline preparation](experiments/terrain/BUILD.md) |
| Comparing jobs | [Browser storage](public/selection-store.js), [review](public/shortlist.js), [selection map](public/selection-map.js) |
| Getting started | [Install and waitlist dialog](experiments/story/setup.js), [dialog styles](experiments/story/setup.css) |
| Employer contributions | [Check a link](intake/lookup.mjs), [submit a public link](public/intake.js), [search tests](test/intake-search.test.mjs), [receipt tests](test/intake.test.mjs), [private publisher](intake/README.md) |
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

On the hosted map, visitors can submit a public company website, careers page or job link. The map shows the cleaned address before sending it. The host owns `POST /api/v1/companies` and stores suggestions separately from the public catalog. The host confirms receipt as soon as the link is stored. For eligible boards the form follows the checks and links to the employer once its jobs are searchable. Other links remain available for review. The standalone demo never forwards a submission.

[Follow an employer through the hosted system](ARCHITECTURE.md#following-an-employer-on-the-hosted-map) to see how a new posting becomes searchable on Map and how the official MCP picks up admitted sources.

Operators with a closed catalog can [run a shared private map](intake/README.md). Paste a public link into the main search box, the second scene or the explorer to [check the existing catalog](intake/README.md#check-a-link-in-search). The map can open an exact posting, show an employer's other jobs or offer to review the cleaned link. **Find and add jobs** is the explicit step that sends a suggestion to the publisher.

The private publisher can try [12 supported job board systems](intake/README.md#what-qualifies-for-an-automatic-addition). It checks each employer and its complete listing before adding jobs. A blocked or unsupported board stays in the same inbox as an ordinary company link. After an exact search succeeds, other visitors on that instance can find the employer and open its shareable profile. The [private queue](intake/README.md#review-a-saved-website) retains unresolved links. [Company branding](intake/README.md#company-profiles-and-brand-kits) uses one resolver across all 12 systems. It reuses verified kits, can request a full profile from Logo.dev and fills missing images from verified employer artwork. Paid requests are disabled by default. The publisher prepares a local MCP index, registry candidates and references for later text processing. These files stay with the operator until the relevant service accepts them.

Operators can also [distribute approved listings to multiple Map replicas](intake/SHARED.md). The optional private publisher imports saved links in bounded batches and signs a cumulative supplement for the matching public catalog. In that mode **Check for jobs** can show the published employer and its jobs after a single suggestion. Another visitor can find those jobs through ordinary search. Operators can [refresh one admitted employer](intake/SHARED.md#refresh-one-admitted-employer), review closures and keep old links tied to the correct postings. A separate reconciliation step checks each source against the next closed catalog. The standard demo and sites with this feature disabled keep their existing behavior.

## Privacy and data

Your shortlist, saved searches and followed companies live in this browser. Sharing a search exposes the filters you include in the link. To return results and place suggestions, the server processes your filters in a POST request.

Hosts can enable weekly search counts. They are off by default in a new installation. For eligible searches the [classifier](search-demand.mjs) recognizes categories such as a role or an employer. The [counter](map-insights.mjs) saves each category separately, in batches of five searches per week, with separate totals for searches with and without results. These counts exclude the text you typed, IP addresses, visitor IDs, precise coordinates and shortlisted jobs. You can [exclude your searches](public/usage.js) under **Search privacy and this device**. The server also honors Do Not Track and Global Privacy Control.

### Company links and receipts

The [link parser](public/intake.js) keeps recognized web addresses out of keyword previews, search history and shared search filters. On a private map with the publisher enabled, pasting a link or confirming a typed address sends the website origin or the recognized board and optional public job ID to the same map server. Checking a link creates no submission. Choosing to submit stores the cleaned public link in a separate inbox. Up to four receipts stay in this browser for 30 days after the last check. Clear them in **Add a company**.

Operators can enable [aggregate contribution counts](intake/README.md#measure-contributions). They default to off. These totals count actions such as opening a community job and exclude links, text, company names, job IDs, receipts and visitor identifiers. The same exclusion setting and browser signals apply. The private operator report runs from the command line.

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
