// The only fetcher for user-submitted employer websites. Never follow
// redirects in the HTTP client. Each hop must pass the same URL, robots,
// address and response budgets. Discovery does not download job listings.
import https from 'node:https';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {readerDelay} from './robots.mjs';
import address from '../public/intake.js';
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { parse } from 'parse5';

// Three pages used to have separate 512 KiB allowances. Share the same
// transfer budget so an asset-heavy homepage can borrow capacity from
// its careers pages. Robots policies retain their separate 512 KiB cap.
const MAX = 512 * 1024;
const PAGE_BUDGET = 3 * MAX;
const MAX_HTML = 2 * 1024 * 1024;
const wireLimit = mime => mime === 'text/html' ? 2 * MAX : MAX;
const unzip = promisify(gunzip);
export async function decodePage(bytes, encoding, mime) {
  if (bytes.length > wireLimit(mime)) throw new Error('Transfer too large');
  const limit = mime === 'text/html' ? MAX_HTML : MAX;
  if (encoding === 'identity') return bytes.toString('utf8');
  if (encoding !== 'gzip') throw new Error('Unsupported compression');
  return (await unzip(bytes, {maxOutputLength:limit})).toString('utf8');
}
const MAX_URL = 2048;
const REDIRECT = new Set([301,302,303,307,308]);

function clean(value) {
  try {
    if (typeof value !== 'string' || value.length > MAX_URL) return null;
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || isIP(u.hostname) ||
      !u.hostname.includes('.') || u.hostname.endsWith('.') ||
      /(?:^|\.)(?:localhost|localdomain|local|internal|lan|home|home\.arpa|invalid|onion)$/i.test(u.hostname)) return null;
    u.hash = ''; u.search = '';
    return u;
  } catch { return null; }
}
// IANA's protocol assignments and TEST-NET-1 occupy two /24 ranges.
// Do not reject unrelated company sites elsewhere in the same /16.
export function publicIP(ip) {
  if (isIP(ip) !== 4) return false;
  const [a,b,c] = ip.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}
async function network(url, { signal, remaining = PAGE_BUDGET } = {}) {
  const u = clean(url);
  if (!u || signal?.aborted) throw new Error('Invalid or cancelled request');
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  const cancel = () => resolver.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  let addresses;
  try { addresses = await resolver.resolve4(u.hostname); }
  finally { signal?.removeEventListener('abort', cancel); }
  if (signal?.aborted || !addresses.length || addresses.some(ip => !publicIP(ip))) throw new Error('Non-public address');
  return new Promise((resolve, reject) => {
    const req = https.get(u, {
      signal, timeout: 5000, agent: false, family: 4, autoSelectFamily: false,
      headers: { 'User-Agent': 'CareerOpsDiscovery/1.0', Accept: 'text/html,text/plain;q=0.9', 'Accept-Encoding': 'gzip, identity' },
      lookup: (_host, _opts, cb) => cb(null, addresses[0], 4)
    }, res => {
      if (REDIRECT.has(res.statusCode)) {
        resolve({status:res.statusCode, location:res.headers.location});
        res.destroy();
        return;
      }
      const mime = String(res.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
      const encoding = String(res.headers['content-encoding'] || 'identity').toLowerCase();
      const limit = u.pathname === '/robots.txt' ? MAX : Math.min(wireLimit(mime),remaining);
      if (!['identity','gzip'].includes(encoding) || Number(res.headers['content-length']) > limit) {
        res.destroy(); reject(new Error('Invalid response')); return;
      }
      let size = 0; const chunks = [];
      res.on('data', chunk => { size += chunk.length; if (size > limit) req.destroy(new Error('Response too large')); else chunks.push(chunk); });
      res.on('end', () => {
        if (size > limit || !res.complete || signal?.aborted) return reject(new Error('Incomplete response'));
        decodePage(Buffer.concat(chunks),encoding,mime)
          .then(body => resolve({ status: res.statusCode, mime, body, transferred:size }), reject);
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
  });
}
function validResponse(response, mime) {
  return response?.status === 200 && response.mime === mime && typeof response.body === 'string' &&
    Buffer.byteLength(response.body) <= (mime === 'text/html' ? MAX_HTML : MAX);
}

const hiringHost = /^(?:careers?|jobs?|talent|join|hiring|empleo|trabaja|karriere|recrutement)$/;
const hiringWords = /\b(?:careers?|jobs?|join (?:us|our team)|work (?:with|at) us|work here|open (?:roles|positions)|view openings|employment|job openings|talent|vacancies|empleos?|trabaja|vacantes|unete|ofertas de trabajo|carriere[s]?|recrutement|stellenangebote|karriere|lavora|posizioni aperte|trabalhe|vagas|werken bij)\b/i;
const hiringPath = /\/(?:careers?|jobs?|open-roles|open-positions|employment|join-us|work-with-us|empleos?|vacantes|trabaja-con-nosotros|lavora-con-noi|karriere|carrieres|recrutement|vagas)\/?$/i;
const words = s => s.normalize('NFD').replace(/\p{M}/gu,'').replace(/[-_/]+/g,' ');

// Never climb to the parent of a submitted hostname. Only accept its
// canonical www variant and one explicit recruiting subdomain under it.
function siteScope(start) {
  const base = start.hostname.replace(/^www\./,'');
  return u => {
    const host = u.hostname;
    if (host === base || host === 'www.'+base) return 'site';
    if (host.endsWith('.'+base) && hiringHost.test(host.slice(0,-base.length-1))) return 'hiring';
    return null;
  };
}

// An explicit careers route outranks copy mentioning jobs elsewhere on a
// site. Collapse translation variants of the same route, never different
// boards. Keep only real observed links, not a guessed /careers request.
function hiringLinks() {
  const best = new Map();
  let score = 0;
  return {
    add(u, role, text) {
      const path = u.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?\//i,'/').replace(/\/$/,'');
      // Treat the company’s hiring section as stronger evidence than
      // e.g. /blog/jobs or an article that mentions open positions.
      const explicit = role === 'hiring' || hiringPath.test(path);
      const primary = role === 'hiring' ? !path : explicit && path.indexOf('/',1) < 0;
      const label = words(text).trim();
      const rank = primary ? 4 : explicit ? 3 : label.length <= 60 && hiringWords.test(label) ? 2 :
        hiringWords.test(words(path)) ? 1 : 0;
      if (!rank || rank < score) return;
      if (rank > score) { best.clear(); score = rank; }
      const key = u.hostname.replace(/^www\./,'')+path;
      if (!best.has(key) || best.get(key).length > u.href.length) best.set(key,u.href);
    },
    get size() { return best.size; },
    get single() { return best.size === 1 ? best.values().next().value : null; }
  };
}

function target(value, base, recognize) {
  if (!value || typeof value !== 'string' || value.length > MAX_URL || /[\x00-\x1f\\]/.test(value)) return null;
  let raw;
  try { raw = new URL(value, base); } catch { return null; }
  const u = clean(raw.href);
  if (!u) return null;
  // Canonicalize a known embed before dropping its public tenant token.
  // boardAddress strips tracking, path credentials, fragments and all
  // other query fields. Never send a query string to a website or parser.
  const safe = address.boardAddress(raw.href);
  if (!safe) return null;
  let board, path;
  try { board = clean(recognize(safe)); path = decodeURIComponent(u.pathname); } catch { return null; }
  if (board) return {u, board:board.href};
  // A relative redirect may point at an account route. Only follow
  // normal public pages and never forms, assets, private links or APIs.
  if (safe !== u.href || /\/(?:api|admin|apply|login|oauth|account|session|logout|register|invite|reset|auth|token|password|unsubscribe)(?:\/|$)|\.(?:zip|png|jpg|gif|webp|pdf|js|css|xml|json|txt|svg)\/?$/i.test(path)) return null;
  return {u};
}

// Read actual links, embedded board addresses and structured job postings.
// Script bodies are inert. Only bounded JSON-LD JobPosting.url is evidence.
function links(html, base, home) {
  // Bound DOM construction for compressible, tag-heavy input. Reading
  // a truncated document could silently hide a conflicting second board.
  let tags = 0;
  for (let i=html.indexOf('<'); i!==-1; i=html.indexOf('<',i+1)) if (++tags>32000) return null;
  const stack = [parse(html)], found = [];
  let budget = 1536;
  while (stack.length) {
    const node = stack.pop();
    const tag = node.tagName;
    if (['template','style','noscript'].includes(tag)) continue;
    // A verified employer may supply a brief public introduction on its
    // homepage. Ignore application pages, scripts and arbitrary body copy.
    if (home && node.parentNode?.tagName === 'head') {
      if (tag === 'title') home.title = node.childNodes[0]?.value?.slice(0,200);
      if (tag === 'meta') {
        const attr = name => node.attrs?.find(a => a.name === name)?.value;
        const key = (attr('property') || attr('name'))?.toLowerCase();
        if (['description','og:description','og:site_name','og:title'].includes(key)) {
          const content = attr('content');
          if (content && content.length <= 800) home[key] = content;
        }
      }
    }
    if (tag === 'a' || tag === 'iframe' || tag === 'script') {
      if (--budget < 0) return null;
      const attr = name => node.attrs?.find(a => a.name === name)?.value;
      const value = attr(tag === 'a' ? 'href' : 'src');
      if (tag === 'a' && value) {
        const texts = [attr('title'), attr('aria-label')], children = [...node.childNodes];
        while (children.length) {
          const child = children.pop();
          if (['script','template','style'].includes(child.tagName)) continue;
          if (child.value) texts.push(child.value);
          if (child.childNodes) for (const next of child.childNodes) children.push(next);
        }
        found.push({value, text:texts.join(' ')});
      } else if (tag === 'iframe' && value) {
        found.push({value, embed:true});
      } else if (tag === 'script') {
        // Use the address only for known board widgets. Do not fetch a script.
        if (value) {
          try {
            const u = new URL(value,base);
            if (/^(?:job-)?boards\.(?:eu\.)?greenhouse\.io$/.test(u.hostname) && /^\/embed\/job_board\/js\/?$/.test(u.pathname) ||
                u.hostname === 'jobs.ashbyhq.com' && /^\/[\w.-]+\/embed\/?$/.test(u.pathname))
              found.push({value,embed:true});
          } catch {}
        } else if (attr('type')?.toLowerCase() === 'application/ld+json') {
          try {
            const json = JSON.parse(node.childNodes[0]?.value);
            const items = Array.isArray(json) ? json : Array.isArray(json?.['@graph']) ? json['@graph'] : [json];
            for (const item of items) if (item?.['@type'] === 'JobPosting' && typeof item.url === 'string') {
              if (--budget < 0) return null;
              found.push({value:item.url,embed:true});
            }
          } catch {}
        }
      }
      if (tag !== 'a') continue;
    }
    for (let i=(node.childNodes?.length||0)-1; i>=0; i--) stack.push(node.childNodes[i]);
  }
  return found;
}

// Called once for an unknown website, never while the visitor is typing.
// One homepage, one observed hiring page and at most one role detail.
// onHold carries operator diagnostics separately from the public receipt.
export async function discoverCareers(url, { recognize, signal, request = network, onHold, onHome } = {}) {
  const boards = new Set(), careers = hiringLinks(), visited = new Set(), policies = new Map();
  let requests = 0, redirects = 0, remaining = PAGE_BUDGET, reason = 'no-board', home;
  const finish = () => {
    const board = boards.size === 1 ? [...boards][0] : null;
    if (!board) onHold?.(boards.size > 1 || careers.size > 1 ? 'ambiguous' : reason);
    // No information about an unrelated or ambiguous site leaves this reader.
    if (board && home) onHome(home);
    return {board,careers:careers.single};
  };
  if (typeof recognize !== 'function') return finish();
  const entry = target(url, undefined, recognize);
  if (!entry || entry.board) return finish();
  const start = entry.u, scope = siteScope(start);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort(); else signal?.addEventListener('abort', abort, { once: true });
  const control = controller.signal;
  const get = target => new Promise((resolve, reject) => {
    if (control.aborted || ++requests > 10) { reject(new Error('Discovery budget')); return; }
    const onAbort = () => reject(new Error('Aborted'));
    control.addEventListener('abort', onAbort, { once:true });
    Promise.resolve().then(() => request(target, {signal:control,remaining})).then(resolve,reject)
      .finally(() => control.removeEventListener('abort',onAbort));
  });

  async function policyFor(origin) {
    // Respect canonical host redirects of robots.txt without ever treating
    // them as links to an ATS. Other sites and arbitrary paths are off limits.
    let current = new URL('/robots.txt',origin);
    const hops = [];
    while (!policies.has(current.origin)) {
      if (hops.length >= 5 || hops.includes(current.origin)) return null;
      hops.push(current.origin);
      const response = await get(current.href);
      if (REDIRECT.has(response?.status)) {
        const to = response.location && clean(new URL(response.location,current).href);
        if (!to || to.pathname !== '/robots.txt' || scope(to) !== scope(current) || !scope(to)) return null;
        current = to;
        continue;
      }
      if (![404,410].includes(response?.status) && !validResponse(response,'text/plain')) return null;
      policies.set(current.origin,{rules:response.status === 200 ? response.body : '', last:0});
    }
    const policy = policies.get(current.origin);
    for (const host of hops) policies.set(host,policy);
    return policy;
  }

  async function read(startPage) {
    let page = startPage;
    while (!visited.has(page.href) && scope(page)) {
      visited.add(page.href);
      const policy = await policyFor(page.origin);
      const delay = policy && readerDelay(policy.rules,page.pathname,'careeropsdiscovery');
      if (delay == null) { reason='blocked'; return null; }
      if (delay) await wait(Math.max(0,(policy.last||Date.now())+delay-Date.now()),undefined,{signal:control});
      if (remaining<=0) { reason='limit'; return null; }
      const response = await get(page.href);
      remaining -= response?.transferred ?? Buffer.byteLength(response?.body || '');
      if (remaining<0) { reason='limit'; return null; }
      policy.last = Date.now();
      if (REDIRECT.has(response?.status)) {
        if (++redirects > 4) break;
        const to = target(response.location,page,recognize);
        if (!to) break;
        if (to.board) { boards.add(to.board); return null; }
        if (!scope(to.u)) break;
        page = to.u;
        continue;
      }
      if (!validResponse(response,'text/html')) break;
      return {page,html:response.body};
    }
    reason='unavailable';
    return null;
  }

  try {
    let page = start;
    for (let depth=0; depth<3; depth++) {
      const current = await read(page);
      if (!current) break;
      const {html,page:base} = current;
      const hiring = scope(base) === 'hiring' || hiringPath.test(base.pathname);
      if (hiring && depth === 0) careers.add(base,scope(base),'');
      const atHome = onHome && !depth && scope(base) === 'site' && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i.test(base.pathname);
      if (atHome) home = {domain:base.hostname.replace(/^www\./,'')};
      const items = links(html,base,atHome ? home : null);
      if (!items) { reason='limit'; break; }
      if (atHome) home.socials = items.filter(item => !item.embed && /^https:\/\/(?:www\.)?linkedin\.com\/company\//i.test(item.value))
        .slice(0,3).map(item=>item.value);
      const prefix = base.pathname.replace(/\/$/,'')+'/';
      const detail = new Set();
      for (const item of items) {
        const dest = target(item.value,base,recognize);
        if (!dest) continue;
        if (dest.board) { boards.add(dest.board); continue; }
        const {u} = dest;
        const role = scope(u);
        if (item.embed || !role || visited.has(u.href)) continue;
        if (hiring && u.origin === base.origin && u.pathname.startsWith(prefix) &&
            /^[a-z0-9][a-z0-9-]{1,90}\/?$/i.test(u.pathname.slice(prefix.length)) &&
            !/^(?:login|reset|join|unsubscribe|apply|auth|token)\/?$/i.test(u.pathname.slice(prefix.length)) &&
            (hiringPath.test(base.pathname) || hiringWords.test(words(u.pathname+' '+item.text)))) detail.add(u.href);
        if (depth === 0 && !hiring) careers.add(u,role,item.text);
      }
      if (boards.size || careers.size > 1) break;
      if (depth === 0 && !hiring && careers.size === 1) page = new URL(careers.single);
      else if (detail.size && depth < 2) {
        // Only one detail, even if the submitted address was the careers page.
        page = new URL(detail.values().next().value);
        depth = 1;
      } else break;
    }
  } catch { reason='unavailable'; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort',abort); }
  return finish();
}
