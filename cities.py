"""Offline GeoNames match against location fields, within known countries only."""
from pathlib import Path
import collections, csv, functools, json, os, re, sqlite3, unicodedata, zipfile

root=Path(__file__).resolve().parent
os.chdir(root)
geo=root/'data/geo'
def norm(s):
    s=unicodedata.normalize("NFKD",s.casefold())
    # ASCII addresses joined by middle dots need no per-character scan for
    # combining marks during a full reload. Keep the separators for parsing.
    s=s.replace('.','').replace("'","").replace('’','')
    if not s.isascii() and not s.replace('·','').isascii():
        s=''.join(i for i in s if not unicodedata.combining(i))
    return ' '.join(s.split())

# Normalize once for matching. Retain the original spellings and coordinates for
# labels and projection.
countries={}
for row in list(csv.reader(open("data/countries.csv")))[1:]:
    countries[norm(row[-1])]=row[0]
countries.update({'us':'US','usa':'US','united states':'US','united states of america':'US','uk':'GB','gb':'GB','gbr':'GB',
 'england':'GB','great britain':'GB','united kingdom':'GB','espana':'ES','esp':'ES','brasil':'BR',
 'deutschland':'DE','ind':'IN','jpn':'JP','can':'CA','singapore':'SG','hong kong':'HK',
 'hong kong sar china':'HK','italia':'IT','mexico':'MX','france':'FR'})
regions={}
for row in csv.reader(open(geo/'regions.txt'),delimiter='\t'):
    cc,_,reg=row[0].partition('.')
    for s in row[1:3]:regions[cc,norm(s)]=reg
    if cc=='US':
        regions[cc,reg.lower()]=reg
        # A combined suffix such as "MA USA" supplies both qualifiers.
        for country in ('us','usa','united states','united states of america'):
            suffix=reg.lower()+' '+country
            regions[cc,suffix]=reg
            countries[suffix]=cc
regions.update({('CA',k):regions.get(('CA',v)) for k,v in {'on':'ontario','qc':'quebec','bc':'british columbia','ab':'alberta','ns':'nova scotia','mb':'manitoba'}.items()})
# A word can name both a country and a state. Keep both readings until the
# individual address and the card's permitted countries are known.
states={word:(cc,area,countries.get(word) or (area if word==area.lower() else None))
        for (cc,word),area in regions.items()
        if cc in ('US','CA') and area}
# "Georgia" after a town can still be a state. Only unambiguous country
# labels close an address before a subsequent standalone country.
country_labels={word:cc for word,cc in countries.items() if word not in states or states[word][0]==cc}

cities={}
# Keep every candidate for each country and spelling. Collapsing this to a single ID
# would silently relocate offers in towns with the same name.
names=collections.defaultdict(set)
aliases={'US':{'new york':'New York City','nyc':'New York City','washington dc':'Washington','sf':'San Francisco'},
 'DE':{'München':'Munich','Köln':'Koeln','Frankfurt':'Frankfurt am Main'},
 'IN':{'Bangalore':'Bengaluru','Gurgaon':'Gurugram','Bombay':'Mumbai','Calcutta':'Kolkata'},
 'ES':{'Seville':'Sevilla','Palma de Mallorca':'Palma','La Coruña':'A Coruña','Coruña':'A Coruña','Donostia':'San Sebastián','Donostia-San Sebastián':'San Sebastián','Saragossa':'Zaragoza'},
 'IT':{'Milano':'Milan','Roma':'Rome','Torino':'Turin','Firenze':'Florence'},
 'PT':{'Lisboa':'Lisbon'},'MX':{'Ciudad de México':'Mexico City','CDMX':'Mexico City'},
 'GB':{'Greater London':'London'},'BE':{'Bruxelles':'Brussels'},'PL':{'Warszawa':'Warsaw'},
 'AT':{'Wien':'Vienna'},'JP':{'東京':'Tokyo','東京都':'Tokyo'},'CN':{'上海':'Shanghai','北京':'Beijing'},
 'NL':{'Den Haag':'The Hague'}}
for raw in zipfile.ZipFile(geo/'cities1000.zip').open('cities1000.txt'):
    row=raw.decode().split('\t')
    key,name,alt,_,lat,lon,_,typ,cc,_,area=row[:11]
    if typ in ('PPLX','PPLH','PPLQ','PPLW'):continue
    cities[key]=(cc,name,area,round(float(lat),5),round(float(lon),5))
    for n in {norm(name),norm(alt)}:names[cc,n].add(key)
for cc,table in aliases.items():
    for alias,original in table.items():
        name=norm(alias)
        if not names[cc,name]: names[cc,name].update(names[cc,norm(original)])
# GeoNames uses Nuremberg in both indexed fields. Pool just the attested
# spellings so a different headword or a collision cannot depend on load order.
spellings={('DE',norm(s)) for s in ('Nürnberg','Nuernberg','Nuremberg')}
centres=set().union(*(names[key] for key in spellings))
for key in spellings:names[key].update(centres)
# Never treat a generic location or a state in a US address as a town.
skip=set('remote worldwide hybrid onsite home office global multiple other unknown usa uk europe emea asia americas demo flexible nationwide west east north south central district international'.split())
skip.update(('deutschlandweit','west coast'))
remote_label=re.compile(r'(?:^|[,():]| [-–—/&+] )\s*(?:or )?(?:fully\s+|100\s*%\s*)?remot[aeo](?:\s|[,():]|$)')
remote_option=re.compile(r', ?or remote(?: within ([^,]+))?$')
# Only a complete, leading workplace label can precede the first address
# component. Remote eligibility and generic words like "office" are not labels
# for a physical workplace.
workplace=re.compile(r'(?:\(\s*)?(?:hibrid[oa]|hybride?|ibrid[oa]|presencial|on[ \u2010-]?site|sur site|vor ort)'
                     r'(?:\s*[,():]|\s+[-–—/&+](?=\s))+\s*')
separators=re.compile(r'([·;|•]| [&+/] )')
chunks=re.compile(r'[·;|•]')
joiner=re.compile(r' [&+/] ')
components=re.compile(r',| [-–—] |[()]')
state_separator=re.compile(r' [-–—] ')
state_prefix=re.compile(r'[a-z]{2} [-–—] ')
town_prefix=re.compile(r'^(?:usa|esp|deu|gbr|ind|fra|hybrid|on-site)\s+')
postal_suffix=re.compile(r'\s+\d{4,6}(?:-\d{4})?$')
city_countries={'SG','HK','LU','MC','GI','SM','AD','KW','PA'}

def attach_countries(text):
    # A standalone country labels just its left neighbour. A city such as
    # Singapore can be an independent workplace on either side of the dot.
    parts=separators.split(text)
    for i in range(1,len(parts),2):
        if parts[i]!='·':continue
        country=countries.get(parts[i+1].strip())
        if not country or country in city_countries:continue
        left=parts[i-1].strip()
        if marker:=workplace.match(left):left=left[marker.end():]
        if left.rsplit(',',1)[-1].strip() not in country_labels:parts[i]=', '
    return ''.join(parts)

def listed_offices(chunk,alternative):
    # Require the entire list to have a consistent structure. In particular,
    # a comma in a street address is not evidence for a second workplace.
    start=0
    while marker:=workplace.match(chunk,start):start=marker.end()
    fields=[part.strip() for part in chunk[start:].split(',')]
    if alternative:
        eligible=alternative[1].split(' or ') if alternative[1] else ()
        if any(c not in country_labels for c in eligible):return
        if len(fields)==2 and (cc:=country_labels.get(fields[1])):
            # A country or subdivision may itself have a namesake in the
            # index. Combined state labels like "CA USA" are not countries.
            town,country=fields
            if country in states or any(c in states for c in eligible):return
            if town in countries or (cc,town) in regions:return
            # Generic address cleanup must not change the validated town.
            if town_word(town)!=town or len(candidate_ids(cc,town,()))!=1:return
            return cc,[fields]
    elif ' & ' in chunk and country_labels.get(fields[-1])=='ES':
        country=fields.pop()
        if fields and not fields[-1]:fields.pop()
        if len(fields)<3:return
        last=fields.pop().split(' & ')
        if len(last)!=2:return
        towns=fields+last
        # A capital such as Madrid can be a subdivision in an ordinary
        # address. Only promote it here among independently named towns.
        for town in towns:
            pool=candidate_ids('ES',town,())
            if len(pool)!=1:return
            if ('ES',town) in regions and not matches_subdivision(next(iter(pool)),town,()):return
        return 'ES',[(town,country) for town in towns]

    if state_separator.search(fields[0]):
        pairs=[state_separator.split(part) for part in fields]
        if any(len(pair)!=2 for pair in pairs):return
    elif len(fields)%2==0:
        pairs=list(zip(fields[::2],fields[1::2]))
    else:return
    if len(pairs)<2 and not alternative:return
    for town,code in pairs:
        if len(code)!=2 or ('US',code) not in regions:return
        # Require a stable spelling for new bare options. Keep established
        # city/state lists with a "within" clause on their existing path.
        if alternative and not alternative[1] and town_word(town)!=town:return
        if len(candidate_ids('US',town,[code]))!=1:return
    return 'US',pairs

def addresses(location,valid):
    text=norm(location)
    if '·' in text:text=attach_countries(text)
    for chunk in chunks.split(text):
        chunk=chunk.strip()
        # The remote choice never supplies a country for the physical site.
        # Require a complete town/country address or verified US state pairs.
        alternative=None
        if 'remot' in chunk:
            alternative=remote_option.search(chunk)
            if alternative:chunk=chunk[:alternative.start()]
            if remote_label.search(chunk):continue
        if alternative or (',' in chunk and (chunk.count(',')>=3 or state_separator.search(chunk))):
            offices=listed_offices(chunk,alternative)
            if offices:
                cc,pairs=offices
                if cc in valid:
                    for pair in pairs:yield '',pair,False
                continue
            if alternative:continue
        pos=0
        while pos<len(chunk):
            start=pos
            while marker:=workplace.match(chunk,start):
                start=marker.end()
            # "Hybrid /" is a label. A later slash starts a new address with
            # its own country and state, just like an ampersand or plus sign.
            sep=joiner.search(chunk,start)
            site=chunk[start:sep.start() if sep else None]
            bits=[x.strip() for x in components.split(site) if x.strip()]
            if bits:
                prefix=len(bits)>1 and state_prefix.match(site) and ('US',bits[0]) in regions
                yield chunk[pos:start].rstrip(),bits,prefix
            if not sep:break
            pos=sep.end()

def town_word(word):
    if ' ' not in word:return word
    return postal_suffix.sub('',town_prefix.sub('',word))

def address_countries(bits,valid):
    country=None
    for i,word in enumerate(bits):
        if code:=(country_labels if i else countries).get(word):
            if code not in valid or (country and country!=code):return ()
            country=code
    allowed={country} if country else valid
    if len(bits)==1:return allowed
    seen={}
    for word in bits[1:]:
        if not (state:=states.get(word)):continue
        cc,area,other=state
        # Intersect the readings of each qualifier. In "Toronto, ON, CA"
        # the province leaves only the country reading of CA.
        if other in allowed:
            allowed=allowed & {cc,other}
        elif cc in allowed:
            allowed={cc}
        elif not country or len(word)!=2 or country in ('US','CA'):
            return ()
        elif cc in valid:
            # Short codes recur worldwide. Only a competing town in an
            # admitted country can contradict the label (London, OH, UK).
            pool=names.get((cc,town_word(bits[0])))
            if pool and any(cities[k][2]==area for k in pool):return ()
        # Reject conflicting states before a later street name can match.
        if cc in allowed and seen.setdefault(cc,area)!=area:return ()
    return allowed

def matches_subdivision(key,word,parts):
    # A label alone cannot turn a state into a distant namesake. US and
    # Canadian city/state names need a separate qualifier, as in Washington, DC.
    cc,_,area,_,_=cities[key]
    if cc in ('US','CA'):return any(regions.get((cc,s))==area for s in parts)
    return regions.get((cc,word))==area

# Keep ambiguous pools until all allowed countries have been considered.
# Otherwise two German towns called Essen can incorrectly select one in Belgium.
def candidate_ids(cc,word,parts):
    if len(word)<3 or word in skip or (word in countries and cc not in city_countries):return ()
    if cc=='US' and (cc,word) in regions and word not in ('new york','oklahoma city','washington'):return ()
    pool=names.get((cc,word))
    if not pool:return ()
    if cc in ('US','CA','GB'):
        areas={area for s in parts if (area:=regions.get((cc,s)))}
        if len(areas)>1:return ()
        if areas:pool=[i for i in pool if cities[i][2] in areas]
    elif cc=='DE' and len(pool)>1:
        # A single explicit state can distinguish homonyms. A second
        # workplace in a list is never evidence for the first one's state.
        areas={regions[cc,s] for s in parts if (cc,s) in regions}
        if len(areas)==1:
            matches=[i for i in pool if cities[i][2] in areas]
            if matches:return matches
    return pool

# Large employers repeat the same location across thousands of postings. Include the
# allowed countries in the key to isolate identical place names.
@functools.lru_cache(maxsize=240000)
def locate(location,geo):
    if not geo:return ()
    valid=set(geo.split())
    found=set()
    for label,bits,prefix in addresses(location,valid):
        # Accept the established SAR label, or a two-part label in either
        # order when both codes are present on the card. Resolve only in HK.
        if bits[0].startswith('hong kong') and country_labels.get(' '.join(bits))=='HK':
            bits=['hong kong']
        elif len(bits)==2 and 'HK' in valid and 'CN' in valid and {country_labels.get(b) for b in bits}=={'CN','HK'}:
            bits=['hong kong']
        scope=valid
        if prefix:
            # A leading state code can itself be a permitted country code.
            scope=valid & {'US',bits[0].upper()}
            if not scope:continue
            bits[0],bits[1]=bits[1],bits[0]
        allowed=address_countries(bits,scope)
        if not allowed:continue
        # Count a repeated label once in the existing long-address heuristic.
        # A slash in "Hybrid / Getafe, Madrid" does not list a second city.
        fields=len(bits)+bool(label)
        multi=label.endswith(('/','&','+'))
        fallback=None
        # "OH - Columbus - Sawmill - Dublin" describes one site. Keep all
        # qualifiers for validation but only try the first town as a centre.
        for i,b in enumerate(bits[:1] if prefix else bits):
            if b in skip:continue
            # A subdivision, ZIP, or street after a city is not a second city.
            subdivision=(i or label) and any((cc,b) in regions for cc in allowed)
            if i and subdivision:continue
            b=town_word(b)
            candidates={key for cc in allowed for key in candidate_ids(cc,b,bits[i+1:])}
            if len(candidates)==1:
                key=next(iter(candidates))
                if subdivision and not matches_subdivision(key,b,bits[1:]):continue
                # Never replace an independently matched town with a recovered
                # subdivision or colon-prefixed name in the same address.
                if subdivision or (not i and label.endswith(':')):
                    fallback=key
                    continue
                fallback=None
                found.add(key)
                if not multi and (fields<4 or any(cc in ('US','CA','JP','BR','IN','GB','FR') for cc in allowed)):break
        if fallback:found.add(fallback)
    return tuple(sorted(found))

# Read one frozen catalog. Every link joins a GeoNames city ID to a card rowid from
# this exact edition.
if __name__=='__main__':
    source=sqlite3.connect('file:data/catalog.sqlite?mode=ro',uri=True)
    target=Path(f'data/cities-{os.getpid()}.sqlite')
    db=sqlite3.connect(target)
    db.executescript('''pragma journal_mode=memory; pragma temp_store=memory;
        create table places(id integer primary key,country text,name text,region text,lat real,lon real);
        create table links(card integer,city integer,primary key(card,city)) without rowid;
        create table info(built text);''')
    db.execute('insert into info values (?)',(json.loads(source.execute('select json from metadata').fetchone()[0])['built'],))
    acc=[]; used=set(); placed=0
    for card,location,codes in source.execute("select card.rowid,location,geo from card join facts on card.rowid=facts.rowid where geo!=''"):
        ids=locate(location,codes)
        if ids:
            placed+=1
            used.update(ids)
            acc.extend((card,int(i)) for i in ids)
        # Flush in batches to bound Python allocation during a full catalog rebuild.
        if len(acc)>15000:
            db.executemany("insert into links values(?,?)",acc);acc.clear()
    db.executemany("insert into links values(?,?)",acc)
    # GeoNames IDs enter the set as strings. A process-specific hash seed
    # would change SQLite page layout, and thus the digest, on every replay.
    db.executemany("insert into places values(?,?,?,?,?,?)",((int(i),*cities[i]) for i in sorted(used,key=int)))
    # Build the reverse lookup once after the bulk insert. The primary key already
    # covers the card to city direction.
    db.execute("create index by_city on links(city,card)")
    db.execute("create index by_country on places(country)")
    db.commit()
    print(placed,'cards,',len(used),'cities',flush=True)
    for cc in ['ES','US','FR','GB','IN','DE','BR','CA','JP']:
        print(cc,db.execute("select name,region,count(*) n from places join links on places.id=links.city where country=? group by places.id order by n desc limit 9",(cc,)).fetchall())
    db.close()
    target.replace('data/cities.sqlite')
