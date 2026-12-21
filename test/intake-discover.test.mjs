import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoverCareers } from '../intake/discover.mjs';
const recognize = url => url.startsWith('https://boards.example/') ? url : null;
const empty = { board: null, careers: null };
const html = body => ({ status: 200, mime: 'text/html', body });
const robots = body => ({ status: 200, mime: 'text/plain', body });
function fixture(pages, rules = '') {
  const calls = [];
  const request = async url => { calls.push(url); return url.endsWith('/robots.txt') ? robots(rules) : pages[url] || { status: 404 }; };
  return { calls, request };
}
test('finds links without accessing provider or sending query secrets', async () => {
  const f = fixture({ 'https://company.example/': html('<a href="/careers?token=secret">Careers</a><a href="https://boards.example/acme">Apply</a>') });
  const result = await discoverCareers('https://company.example/?token=secret', { recognize, request: f.request });
  assert.deepEqual(result, { board: 'https://boards.example/acme', careers: 'https://company.example/careers' });
  assert.deepEqual(f.calls, ['https://company.example/robots.txt', 'https://company.example/']);
});
test('follows exactly one observed same-origin careers link', async () => {
  const f = fixture({ 'https://company.example/': html('<a href="/careers">Careers</a>'), 'https://company.example/careers': html('<a href="https://boards.example/acme">Open roles</a>') });
  assert.deepEqual(await discoverCareers('https://company.example/', { recognize, request: f.request }), { board: 'https://boards.example/acme', careers: 'https://company.example/careers' });
  assert.equal(f.calls.length, 3);
});
test('ambiguity, external careers and scripts do not cause extra requests', async () => {
  const f = fixture({ 'https://company.example/': html('<a href="/jobs">Jobs</a><a href="/careers">Careers</a><a href="https://other.example/careers">Careers</a><script>"<a href=\"https://boards.example/fake\">"</script>') });
  assert.deepEqual(await discoverCareers('https://company.example/', { recognize, request: f.request }), empty);
  assert.equal(f.calls.length, 2);
});
test('robots blocks root or second page, including wildcard and end anchor', async () => {
  let f = fixture({}, 'User-agent: *\nDisallow: /');
  assert.deepEqual(await discoverCareers('https://company.example/', { recognize, request: f.request }), empty);
  assert.equal(f.calls.length, 1);
  f = fixture({ 'https://company.example/': html('<a href="/careers">Careers</a>') }, 'User-agent: *\nDisallow: /*eer*$');
  assert.deepEqual(await discoverCareers('https://company.example/', { recognize, request: f.request }), { board: null, careers: 'https://company.example/careers' });
  assert.equal(f.calls.length, 2);
});
test('rejects unsafe inputs, redirects, wrong MIME and oversized responses', async () => {
  for (const url of ['http://company.example/', 'https://127.0.0.1/', 'https://u:p@company.example/', 'https://company.example:444/', 'https://foo.local/', 'https://localhost/']) {
    assert.deepEqual(await discoverCareers(url, { recognize, request: () => { throw Error('unexpected'); } }), empty);
  }
  for (const response of [{ status: 302 }, { status: 200, mime: 'text/html', body: '' }, robots('x'.repeat(512 * 1024 + 1))]) {
    assert.deepEqual(await discoverCareers('https://company.example/', { recognize, request: async () => response }), empty);
  }
});
test('honors cancellation even with a non-cooperative request', async () => {
  const controller = new AbortController();
  const pending = discoverCareers('https://company.example/', { recognize, signal: controller.signal, request: () => new Promise(() => {}) });
  controller.abort();
  assert.deepEqual(await pending, empty);
});

test('finds an application behind an employer job detail without crawling the full board', async () => {
  const f = fixture({
    'https://company.example/': html('<a href="/careers">Jobs</a>'),
    'https://company.example/careers': html('<a href="/careers/engineer">Engineer</a><a href="/careers/designer">Design</a><a href="https://other.example/careers/developer">External</a>'),
    'https://company.example/careers/engineer': html('<a href="https://boards.example/acme">Apply</a>'),
    'https://company.example/careers/designer': html('<a href="https://boards.example/acme">Apply</a>')
  });
  const result = await discoverCareers('https://company.example/', { recognize, request: f.request });
  assert.equal(result.board, 'https://boards.example/acme');
  assert.equal(f.calls.length, 4);
  assert.match(f.calls.at(-1), /^https:\/\/company\.example\/careers\/(engineer|designer)$/);
});
test('a job detail never bypasses the website robots rules', async () => {
  const f = fixture({
    'https://company.example/careers': html('<a href="/careers/engineer">Engineer</a>'),
    'https://company.example/careers/engineer': html('<a href="https://boards.example/acme">Apply</a>')
  }, 'User-agent: *\nDisallow: /careers/*');
  assert.equal((await discoverCareers('https://company.example/careers', { recognize, request: f.request })).board, null);
  assert.equal(f.calls.length, 2);
});

test('obeys separate robots policies through canonical and localized website redirects', async () => {
  const calls = [];
  const pages = new Map([
    ['https://company.example/robots.txt', {status:301,location:'https://www.company.example/robots.txt'}],
    ['https://www.company.example/robots.txt', robots('User-agent: Other\nDisallow: /')],
    ['https://company.example/', {status:308,location:'https://www.company.example/en/?source=campaign'}],
    ['https://www.company.example/en/', html('<a href="https://careers.company.example/">Jobs</a>')],
    ['https://careers.company.example/robots.txt', robots('User-agent: *\nDisallow: /account')],
    ['https://careers.company.example/', {status:302,location:'https://boards.example/company?foo=abc'}]
  ]);
  const request = async url => { calls.push(url); return pages.get(url); };
  const discover = () => discoverCareers('https://company.example/', {recognize,request});
  assert.deepEqual(await discover(),{board:'https://boards.example/company',careers:'https://careers.company.example/'});
  assert.deepEqual(calls, Array.from(pages.keys()));
  calls.length=0;
  pages.set('https://careers.company.example/robots.txt', robots('User-agent: CareerOpsDiscovery\nDisallow: /'));
  assert.equal((await discover()).board,null);
  assert.equal(calls.at(-1),'https://careers.company.example/robots.txt');
});

test('translation variants and marketing mentions do not obscure a real careers page',async()=>{
  const f=fixture({
    'https://company.example/':html('<a href="/blog/jobs">Find jobs in the cloud</a><a href="/en-US/careers/">Open positions</a><a href="/careers">Jobs</a>'),
    'https://company.example/careers':html('<iframe src="https://boards.example/company?tracker=site"></iframe>')
  });
  const result=await discoverCareers('https://company.example/',{recognize,request:f.request});
  assert.equal(result.board,'https://boards.example/company');
  assert.equal(f.calls[2],'https://company.example/careers');
});

test('only canonical ATS widget and structured posting URLs are evidence, not script or URL text',async()=>{
  const gh='https://job-boards.greenhouse.io/acme',ashby='https://jobs.ashbyhq.com/Acme';
  const recognized=url=>[gh,ashby].includes(url)?url:null;
  for(const [markup,expected] of [
    ['<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme&amp;utm_id=private"></script>',gh],
    ['<script src="https://jobs.ashbyhq.com/Acme/embed"></script>',ashby],
    ['<script type="application/ld+json">{"@graph":[{"@type":"JobPosting","url":"https://jobs.ashbyhq.com/Acme/abc"}]}</script>',ashby],
    ['<script type="application/ld+json">{"@type":"Organization","url":"https://jobs.ashbyhq.com/Acme"}</script>',null],
    ['<script>window.careers="https://jobs.ashbyhq.com/Acme"</script>',null],
    ['<iframe src="https://outside.example/go?url=https://jobs.ashbyhq.com/Acme"></iframe>',null],
    ['<iframe src="https://jobs.ashbyhq.com/Acme"></iframe><a href="https://boards.greenhouse.io/acme">Other</a>',null]
  ]){
    const f=fixture({'https://company.example/':html(markup)});
    let reason;
    const result=await discoverCareers('https://company.example/',{recognize:recognized,request:f.request,onHold:r=>{reason=r}});
    assert.equal(result.board,expected);
    assert.deepEqual(f.calls,['https://company.example/robots.txt','https://company.example/']);
    if(markup.includes('Other'))assert.equal(reason,'ambiguous');
  }
});

test('unrelated hosts, parent sites, suspicious paths and loops stop before a second page',async()=>{
  for(const location of ['https://outside.example/careers','https://company.example.attacker.example/jobs',
    'https://marketing.company.example/','https://company.example:4000/','http://company.example/',
    'https://127.0.0.1/','https://careers.company.example/login','https://company.example/api/jobs',
    'https://foo:bar@www.company.example/','https://company.example/','#anchor']){
    const f=fixture({'https://company.example/':{status:302,location}});
    const result=await discoverCareers('https://company.example/',{recognize,request:f.request});
    assert.equal(result.board,null);
    assert.equal(f.calls.length,2,location);
  }
  const f=fixture({'https://one.company.example/':{status:302,location:'https://company.example/'}});
  await discoverCareers('https://one.company.example/',{recognize,request:f.request});
  assert.equal(f.calls.length,2);
});

test('public DNS excludes special IPv4 ranges without rejecting the entire 192.0 network',async()=>{
  const {publicIP}=await import('../intake/discover.mjs');
  for(const ip of ['127.0.0.1','10.1.1.1','169.254.169.254','192.0.0.4','192.0.2.77','192.168.0.1','::1','not-an-ip','100.95.0.1','203.0.113.1'])
    assert.equal(publicIP(ip),false,ip);
  assert.equal(publicIP('192.0.78.12'),true);
});

test('robots selection uses the reader token on each site and honours restrictions and delays', async()=>{
  const {readerDelay}=await import('../intake/robots.mjs');
  const group='User-agent: *\nDisallow: /\nUser-agent: CareerOpsDiscovery\nAllow: /\nCrawl-delay: 0.1\nUser-agent: careeropsdiscovery\nDisallow: /restricted';
  assert.equal(readerDelay(group,'/careers','careeropsdiscovery'),100);
  assert.equal(readerDelay(group,'/restricted','careeropsdiscovery'),null);
  assert.equal(readerDelay(group,'/careers','career-ops-map'),null);
  assert.equal(readerDelay('User-agent: *\nContent-Signal: search=no','/','careeropsdiscovery'),null);
  assert.equal(readerDelay('User-agent: *\nCrawl-delay: 9','/','careeropsdiscovery'),null);
});

test('only an unambiguous board can carry homepage metadata, never a posting or form page', async()=>{
  const header='<title>Example</title><meta name="description" content="Example develops software for ocean research.">'+
    '<meta property="og:site_name" content="Example"><meta name="account" content="private">'
  const lead='<a href="https://boards.example/example">Jobs</a><a href="https://www.linkedin.com/company/example/">Company</a>'
  const site='https://company.example/'
  const pages=fixture({[site]:html(header+lead),[site+'careers']:html(header+lead),
    [site+'en']:html(header+lead+'<a href="https://boards.example/other">Other</a>')})
  const homes=[]
  const inspect=url=>discoverCareers(url,{recognize,request:pages.request,onHome:h=>homes.push(h)})
  assert.ok((await inspect(site)).board)
  assert.deepEqual(homes,[{domain:'company.example',title:'Example',description:'Example develops software for ocean research.',
    'og:site_name':'Example',socials:['https://www.linkedin.com/company/example/']}])
  assert.ok((await inspect(site+'careers')).board)
  assert.equal((await inspect(site+'en')).board,null)
  assert.equal(homes.length,1)
  assert.equal(pages.calls.length,6)
})

test('compressed websites keep separate wire, decompression and markup limits',async()=>{
  const {gzipSync}=await import('node:zlib')
  const {decodePage}=await import('../intake/discover.mjs')
  const page='<html><style>/*'+'x'.repeat(1_200_000)+'*/</style><a href="https://boards.example/team">Careers</a></html>'
  const bytes=gzipSync(page)
  const decoded=await decodePage(bytes,'gzip','text/html')
  assert.equal(decoded,page)
  const fixtureFor=s=>fixture({'https://company.example/':html(s)})
  const found=await discoverCareers('https://company.example/',{recognize,request:fixtureFor(decoded).request})
  assert.equal(found.board,'https://boards.example/team')
  await assert.rejects(decodePage(bytes,'gzip','text/plain'))
  await assert.rejects(decodePage(gzipSync('x'.repeat(2*1024*1024+1)),'gzip','text/html'))
  await assert.rejects(decodePage(bytes.subarray(0,bytes.length-6),'gzip','text/html'))
  await assert.rejects(decodePage(bytes,'unknown','text/html'))
  await assert.rejects(decodePage(Buffer.from(page),'identity','text/html'))
  const complex=fixtureFor('<a href="https://boards.example/team">Jobs</a>'+'<br>'.repeat(32001))
  assert.equal((await discoverCareers('https://company.example/',{recognize,request:complex.request})).board,null)
})

test('an employer homepage borrows unused transfer capacity but the total never increases',async()=>{
  const domain='https://company.example/'
  const pages={
    [domain]:{...html('<a href="/careers">Jobs</a>'),transferred:890000},
    [domain+'careers']:{...html('<a href="https://boards.example/team">Open</a>'),transferred:95000}
  }
  const opts={recognize,...fixture(pages)}
  assert.equal((await discoverCareers(domain,opts)).board,'https://boards.example/team')
  pages[domain+'careers'].transferred=900000
  assert.equal((await discoverCareers(domain,opts)).board,null)
})
