#!/usr/bin/env python3
"""Adds verified Spanish Wikipedia titles to public/data/sky.json (field "w").

A title is accepted only if its Wikidata item really is that object: Hipparcos number for stars,
Messier code for deep-sky objects, instance of constellation (Q8928) for constellations.
Usage: python3 scripts/wiki_titles.py
"""
import json, os, time, urllib.parse, urllib.request

UA = {'User-Agent': 'AboveUs-catalog-build/1.0 (https://aboveus.aminox.dev)'}
SKY = os.path.join(os.path.dirname(__file__), '..', 'public', 'data', 'sky.json')

def get(url, params):
    for attempt in range(4):
        try:
            req = urllib.request.Request(url + '?' + urllib.parse.urlencode(params), headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:
            time.sleep(2 + attempt * 3); err = e
    raise err

def resolve(titles):
    """title -> (final title, qid) for existing, non-disambiguation pages."""
    out = {}
    titles = list(dict.fromkeys(t for t in titles if t))
    for i in range(0, len(titles), 50):
        chunk = titles[i:i + 50]
        j = get('https://es.wikipedia.org/w/api.php', {'action': 'query', 'format': 'json', 'formatversion': 2, 'redirects': 1,
                 'prop': 'pageprops', 'ppprop': 'wikibase_item|disambiguation', 'titles': '|'.join(chunk)})
        q = j['query']
        norm = {n['from']: n['to'] for n in q.get('normalized', [])}
        red = {r['from']: r['to'] for r in q.get('redirects', [])}
        pages = {p['title']: p for p in q.get('pages', [])}
        for t in chunk:
            f = red.get(norm.get(t, t), norm.get(t, t))
            p = pages.get(f)
            if p and not p.get('missing') and 'pageprops' in p and 'disambiguation' not in p['pageprops'] and p['pageprops'].get('wikibase_item'):
                out[t] = (f, p['pageprops']['wikibase_item'])
        time.sleep(0.3)
    return out

def claims(qids, props):
    out = {}
    qids = list(dict.fromkeys(qids))
    for i in range(0, len(qids), 50):
        j = get('https://www.wikidata.org/w/api.php', {'action': 'wbgetentities', 'format': 'json', 'ids': '|'.join(qids[i:i + 50]), 'props': 'claims'})
        for q, e in j.get('entities', {}).items():
            vals = {}
            for pr in props:
                vs = []
                for c in e.get('claims', {}).get(pr, []):
                    dv = c['mainsnak'].get('datavalue', {}).get('value')
                    vs.append(dv['id'] if isinstance(dv, dict) and 'id' in dv else dv)
                vals[pr] = vs
            out[q] = vals
        time.sleep(0.3)
    return out

def norm_code(s):
    return str(s).replace(' ', '').replace('\u2009', '').upper()

sky = json.load(open(SKY, encoding='utf-8'))

# Stars with a proper name
cand = {}
for hip, n in sky['names'].items():
    if not (n.get('n') or n.get('es')): continue
    names = [n.get('es'), n.get('n')]
    cand[hip] = [x for nm in names if nm for x in (nm, f'{nm} (estrella)')]
# Deep sky
for d in sky['dso']:
    num = d['id'][1:]
    cand[d['id']] = [f'Messier {num}', f'M{num}', d.get('n'), d.get('en'), d.get('ngc')]
# Constellations
for c in sky['const']:
    extra = {'Cnc': ['Cáncer (constelación)'], 'Ret': ['Reticulum', 'Retículo (constelación)']}.get(c['id'], [])
    cand['C:' + c['id']] = extra + [f"{c['es']} (constelación)", c['es'], f"{c['la']} (constelación)", c['la']]

res = resolve([t for ts in cand.values() for t in ts])
cl = claims([q for _, q in res.values()], ['P528', 'P31', 'P6257', 'P6258'])

# star, binary star, double star, multiple star, star system, variable star types commonly used
STAR_TYPES = {'Q523', 'Q50053', 'Q13890', 'Q878367', 'Q1153690', 'Q66619666', 'Q6243', 'Q5871', 'Q1062083', 'Q101600', 'Q1931185',
              'Q3863', 'Q5898', 'Q2247863', 'Q72803622', 'Q1457376', 'Q1332364', 'Q2088753', 'Q2154519', 'Q24452', 'Q83373'}
stars_by_hip = {st[4]: st for st in sky['stars']}

def qty(v):
    try: return float(v['amount']) if isinstance(v, dict) else None
    except (KeyError, ValueError, TypeError): return None

def near(c, st, tol=0.5):
    # The item has celestial coordinates within tol degrees of the star.
    if not st: return False
    ras = [qty(v) for v in c.get('P6257', [])]; des = [qty(v) for v in c.get('P6258', [])]
    for ra in ras:
        for de in des:
            if ra is None or de is None: continue
            dra = ((ra - st[0] + 540) % 360 - 180) * __import__('math').cos(__import__('math').radians(st[1]))
            if (dra ** 2 + (de - st[1]) ** 2) ** 0.5 < tol: return True
    return False

ok = {'star': 0, 'dso': 0, 'const': 0}
for hip, n in sky['names'].items():
    for t in cand.get(hip, []):
        r = res.get(t)
        if not r: continue
        c = cl.get(r[1], {})
        hip_ok = f'HIP{hip}' in {norm_code(v) for v in c.get('P528', []) if isinstance(v, str)}
        # Some articles describe the whole system (Sirius) while the HIP number sits on a component item.
        star_ok = near(c, stars_by_hip.get(int(hip)))
        if hip_ok or star_ok:
            n['w'] = r[0]; ok['star'] += 1; break
for d in sky['dso']:
    num = d['id'][1:]
    for t in cand[d['id']]:
        r = res.get(t)
        codes = {norm_code(v) for v in cl.get(r[1], {}).get('P528', []) if isinstance(v, str)} if r else set()
        if r and (f'M{num}' in codes or f'MESSIER{num}' in codes):
            d['w'] = r[0]; ok['dso'] += 1; break
for c in sky['const']:
    for t in cand['C:' + c['id']]:
        r = res.get(t)
        if r and (t.endswith('(constelación)') or 'Q8928' in cl.get(r[1], {}).get('P31', [])):
            c['w'] = r[0]; ok['const'] += 1; break

json.dump(sky, open(SKY, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('verified titles:', ok, 'of', sum(1 for n in sky['names'].values() if n.get('n') or n.get('es')), 'named stars,', len(sky['dso']), 'dso,', len(sky['const']), 'constellations')
