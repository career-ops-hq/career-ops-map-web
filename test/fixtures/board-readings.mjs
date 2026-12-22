// Entirely invented board responses; unknown addresses always fail closed.
const response = (body, type = 'application/json') => ({ status: 200, headers: { 'content-type': type }, body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) });
const fixture = (board, name, answers) => ({ board, name, respond(url, init = {}) {
  if (!Object.hasOwn(answers, url)) throw new Error(`Unexpected fixture URL: ${url}`);
  const method = init.method ?? 'GET';
  const expected = url === 'https://join.com/candidate-api/graphql' ? 'POST' : 'GET';
  if (method !== expected) throw new Error(`Unexpected fixture method: ${method} ${url}`);
  if (expected === 'POST') {
    const request = JSON.parse(init.body);
    if (request.operationName !== 'PublicJobsList' || request.variables?.input?.companyId !== 4242 || request.variables.input.paginationPage?.page !== 1) throw new Error('Unexpected JOIN query');
  }
  return response(answers[url], url.endsWith('/robots.txt') ? 'text/plain' : typeof answers[url] === 'string' ? 'text/html' : 'application/json');
} });
const sr = { id: '744000000000001', name: 'Software Engineer', ref: 'https://api.smartrecruiters.com/v1/companies/ExampleTenant/postings/744000000000001', company: { name: 'Example Observatory Ltd' }, location: { city: 'Madrid', country: 'es', fullLocation: 'Madrid, Spain' }, releasedDate: '2026-11-10T09:00:00.000Z' };
const srBody = { offset: 0, limit: 100, totalFound: 1, content: [sr] };
const wkBody = { name: 'Example Observatory Ltd', jobs: [{ title: 'Software Engineer', shortcode: 'ABC123', url: 'https://apply.workable.com/example-tenant/j/ABC123/', city: 'Madrid', country: 'Spain' }] };
const company = 'Example Observatory Ltd';
const personJob = { id: '101', name: 'Software Engineer', available_languages: ['de'], main_office: 'Madrid', additional_offices: [], created_at: '2026-11-01T10:00:00+01:00', current_locale: 'de' };
const personPayload = `0:["$","div",null,{"jobs":${JSON.stringify([personJob])}}]`;
const personPage = `<!doctype html><html><head><title>Jobs at ${company}</title></head><body><a href="/job/101">Software Engineer</a><script>self.__next_f.push(${JSON.stringify([1, personPayload])})</script></body></html>`;
const joinPage = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { pageData: { company: { id: 4242, name: company }, jobs: { pagination: { total: 1 } } } } } })}</script></html>`;
const jazzPage = `<!doctype html><html><head><title>${company} - Career Page</title></head><body class="resumator-jobboard-home jobboard job- dept-"><main><div class="job-board-list-wrapper"><div class="container"><div class="row job-board-list"><div class="col col-xs-7 jobs-list"><h2 class="page-title page-title-open">Current Openings</h2><ul class="list-group"><li class="list-group-item"><h3 class="list-group-item-heading"><a href="/apply/AbCdE00001/Software-Engineer">Software Engineer</a></h3><ul class="list-inline list-group-item-text"><li><i class="fa fa-map-marker"></i> Madrid, Spain</li></ul></li></ul></div></div></div></div></main></body></html>`;
const teamFeed = `<?xml version="1.0"?><rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel><title>${company}</title><link>https://example-tenant.teamtailor.com/jobs</link><item><title>Software Engineer</title><link>https://example-tenant.teamtailor.com/jobs/8600001-software-engineer</link><guid>9984386d-524e-4c1f-b8b6-000000000001</guid><pubDate>Mon, 09 Nov 2026 14:02:21 +0000</pubDate><tt:locations><tt:location><tt:city>Madrid</tt:city><tt:country>Spain</tt:country></tt:location></tt:locations></item></channel></rss>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>job_A</id><title>Software Engineer</title><link href="https://example-tenant.homerun.co/software-engineer"/><author><name>${company}</name></author><location><name>Madrid</name></location></entry></feed>`;
export const readings = {
  breezy: fixture('https://example-tenant.breezy.hr', company, {
    'https://example-tenant.breezy.hr/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://example-tenant.breezy.hr/json': [{ id: 'a1b2c3d4e501', friendly_id: 'a1b2c3d4e501-software-engineer', name: 'Software Engineer', url: 'https://example-tenant.breezy.hr/p/a1b2c3d4e501-software-engineer', published_date: '2026-11-01T10:00:00.000Z', location: { name: 'Madrid', country: { name: 'Spain', id: 'ES' }, is_remote: false, primary: true }, company: { name: company, friendly_id: 'example-tenant' }, locations: [] }],
  }),
  personio: fixture('https://example-tenant.jobs.personio.de', company, {
    'https://example-tenant.jobs.personio.de/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://example-tenant.jobs.personio.de/': personPage,
  }),
  teamtailor: fixture('https://example-tenant.teamtailor.com', company, {
    'https://example-tenant.teamtailor.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://example-tenant.teamtailor.com/jobs.rss': teamFeed,
  }),
  jazzhr: fixture('https://example-tenant.applytojob.com/apply', company, {
    'https://example-tenant.applytojob.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://example-tenant.applytojob.com/apply': jazzPage,
  }),
  join: fixture('https://join.com/companies/example-tenant', company, {
    'https://join.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://join.com/companies/example-tenant': joinPage,
    'https://join.com/candidate-api/graphql': { data: { publicJobs: { items: [{ id: 9001, title: 'Software Engineer', createdAt: '2026-11-01T10:00:00.000Z', city: { cityName: 'Madrid', countryName: 'Spain' }, country: { name: 'Spain' } }], pageInfo: { pageCount: 1 } } } },
  }),
  taleez: fixture('https://example-tenant.taleez.com', company, {
    'https://example-tenant.taleez.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://example-tenant.taleez.com/api/careez': { name: company, jobs: [{ id: 17, label: 'Software Engineer', slug: 'software-engineer', location: { city: 'Madrid', country: 'ES' } }] },
  }),
  homerun: fixture('https://example-tenant.homerun.co', company, {
    'https://feed.homerun.co/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://feed.homerun.co/example-tenant': atom,
  }),
  pinpoint: fixture('https://example-tenant.pinpointhq.com', 'Example Observatory Ltd', {
    'https://example-tenant.pinpointhq.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://example-tenant.pinpointhq.com/postings.json': { data: [{ id: '123', title: 'Software Engineer', url: 'https://example-tenant.pinpointhq.com/en/postings/123', location: { name: 'Madrid' } }] },
    'https://example-tenant.pinpointhq.com': '<title>Jobs at Example Observatory Ltd | Example Observatory Ltd Careers</title>',
  }),
  recruitee: fixture('https://example-tenant.recruitee.com', 'Example Observatory Ltd', {
    'https://example-tenant.recruitee.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://example-tenant.recruitee.com/api/offers/': { offers: [{ id: 2796207, title: 'Software Engineer', careers_url: 'https://example-tenant.recruitee.com/o/engineer-2796207', location: 'Madrid, Spain', company_name: 'Example Observatory Ltd', published_at: '2026-11-10 09:00:00 UTC' }] },
    'https://example-tenant.recruitee.com': '<title>Example Observatory Ltd</title>',
  }),
  smartrecruiters: fixture('https://careers.smartrecruiters.com/ExampleTenant', 'Example Observatory Ltd', {
    'https://api.smartrecruiters.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://api.smartrecruiters.com/v1/companies/ExampleTenant/postings': srBody,
    'https://api.smartrecruiters.com/v1/companies/ExampleTenant/postings?limit=100&offset=0&status=PUBLIC': srBody,
  }),
  workable: fixture('https://apply.workable.com/example-tenant', 'Example Observatory Ltd', {
    'https://apply.workable.com/robots.txt': 'User-agent: *\nAllow: /\n',
    'https://apply.workable.com/api/v1/widget/accounts/example-tenant': wkBody,
    'https://apply.workable.com/api/v1/widget/accounts/example-tenant?details=true': wkBody,
  }),
};
