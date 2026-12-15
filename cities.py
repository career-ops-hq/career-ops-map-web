"""Offline GeoNames match against location fields, within known countries only."""
from pathlib import Path
import collections, csv, functools, json, os, re, sqlite3, unicodedata, zipfile

root=Path(__file__).resolve().parent
os.chdir(root)
geo=root/'data/geo'
def norm(s):
    s=unicodedata.normalize("NFKD",s.casefold())
    return ' '.join(''.join(i for i in s if not unicodedata.combining(i) and i not in ".'’").split())

# Normalize once for matching. Retain the original spellings and coordinates for
# labels and projection.
countries={}
for row in list(csv.reader(open("data/countries.csv")))[1:]:
    countries[norm(row[-1])]=row[0]
countries.update({'usa':'US','united states of america':'US','uk':'GB','espana':'ES','esp':'ES','brasil':'BR','deutschland':'DE','ind':'IN','jpn':'JP','england':'GB','can':'CA','great britain':'GB','united kingdom':'GB','singapore':'SG','italia':'IT','mexico':'MX','france':'FR'})
regions={}
for row in csv.reader(open(geo/'regions.txt'),delimiter='\t'):
    cc,_,reg=row[0].partition('.')
    for s in row[1:3]:regions[cc,norm(s)]=reg
    if cc=='US':regions[cc,reg.lower()]=reg
regions.update({('CA',k):regions.get(('CA',v)) for k,v in {'on':'ontario','qc':'quebec','bc':'british columbia','ab':'alberta','ns':'nova scotia','mb':'manitoba'}.items()})

cities={}
# Keep every candidate for each country and spelling. Collapsing this to a single ID
# would silently relocate offers in towns with the same name.
names=collections.defaultdict(set)
aliases={'US':{'new york':'New York City','nyc':'New York City','washington dc':'Washington','sf':'San Francisco'},
 'DE':{'München':'Munich','Köln':'Koeln','Frankfurt':'Frankfurt am Main','Nürnberg':'Nuernberg'},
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
# Never treat a generic location or a state in a US address as a town.
skip=set('remote worldwide hybrid onsite home office global multiple other unknown usa uk europe emea asia americas demo flexible nationwide west east north south central district international'.split())
# Within ambiguous countries a region can narrow the pool. Leave unresolved
# locations at country level when more than one city still fits.
def resolve(cc,word,parts):
    if len(word)<3 or word in skip or (word in countries and cc not in ('SG','HK','LU','MC','GI','SM','AD','KW','PA')):return
    if cc=='US' and (cc,word) in regions and word not in ('new york','oklahoma city','washington'):return
    pool=names.get((cc,word))
    if not pool:return
    if cc in ('US','CA','GB'):
        sub=next((regions.get((cc,s)) for s in parts if regions.get((cc,s))),None)
        if sub:pool=[i for i in pool if cities[i][2]==sub]
    if len(pool)==1:return next(iter(pool))

# Large employers repeat the same location across thousands of postings. Include the
# allowed countries in the key to isolate identical place names.
@functools.lru_cache(maxsize=240000)
def locate(location,geo):
    valid=set(geo.split())
    found=set()
    for chunk in re.split('[·;|•]',location):
        bits=[x.strip() for x in re.split(r',|\s+[-–—/&+]\s+|[()]',norm(chunk)) if x.strip()]
        if not bits:continue
        multi=bool(re.search(r'\s[&+/]\s',chunk))
        explicit={countries[b] for b in bits if b in countries and len(b)>2}
        allowed=valid & explicit if explicit else valid
        if not allowed:continue
        for i,b in enumerate(bits):
            if b in skip:continue
            # A subdivision, ZIP, or street after a city is not a second city.
            if i and not multi and any((cc,b) in regions for cc in allowed):continue
            b=re.sub(r'^(?:usa|esp|deu|gbr|ind|fra|remote|hybrid|on-site)\s+','',b)
            b=re.sub(r'\s+\d{4,6}(?:-\d{4})?$','',b)
            candidates={resolve(cc,b,bits[i+1:]) for cc in allowed}
            candidates.discard(None)
            if len(candidates)==1:
                found.update(candidates)
                if not multi and (len(bits)<4 or any(cc in ('US','CA','JP','BR','IN','GB','FR') for cc in allowed)):break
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
    db.executemany("insert into places values(?,?,?,?,?,?)",((int(i),*cities[i]) for i in used))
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
