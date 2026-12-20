#!/usr/bin/env python3
"""Build public/data/sky.json from the d3-celestial data (BSD-3-Clause, (c) Olaf Frohn).

Usage: python3 scripts/build_catalog.py <dir with stars.6.json, starnames.json,
constellations.json, constellations.lines.json, messier.json>
Download from https://github.com/ofrohn/d3-celestial/tree/master/data
"""
import json, sys, os

src = sys.argv[1] if len(sys.argv) > 1 else 'celestial'
out = os.path.join(os.path.dirname(__file__), '..', 'public', 'data', 'sky.json')

def load(n):
    with open(os.path.join(src, n), encoding='utf-8') as f:
        return json.load(f)

def ra(lon):
    return round((lon + 360) % 360, 4)

def clean(s):
    return (s or '').replace('\u2009', ' ').replace('\u200e', '').replace('\u2005', ' ').strip()

stars_in = load('stars.6.json')['features']
names_in = load('starnames.json')
const_in = load('constellations.json')['features']
lines_in = load('constellations.lines.json')['features']
messier_in = load('messier.json')['features']

stars = []
names = {}
for f in stars_in:
    hip = f['id']
    lon, lat = f['geometry']['coordinates']
    mag = f['properties']['mag']
    try:
        bv = round(float(f['properties'].get('bv') or 0.6), 2)
    except ValueError:
        bv = 0.6
    stars.append([ra(lon), round(lat, 4), round(mag, 2), bv, hip])
    n = names_in.get(str(hip))
    if n and (n.get('name') or n.get('bayer') or n.get('flam')):
        e = {'c': n.get('c', '')}
        if n.get('name'): e['n'] = clean(n['name'])
        if n.get('es') and clean(n['es']) != e.get('n'): e['es'] = clean(n['es'])
        if n.get('bayer'): e['b'] = n['bayer']
        if n.get('flam'): e['f'] = n['flam']
        if n.get('hd'): e['hd'] = clean(n['hd'])
        names[str(hip)] = e
stars.sort(key=lambda s: s[2])

lines = {f['id']: [[[ra(p[0]), round(p[1], 4)] for p in seg] for seg in f['geometry']['coordinates']] for f in lines_in}
consts = []
for f in const_in:
    p = f['properties']
    lon, lat = f['geometry']['coordinates']
    consts.append({'id': f['id'], 'es': clean(p.get('es') or p['name']), 'la': p['name'], 'gen': p.get('gen', ''),
                   'rank': int(p.get('rank', 3)), 'c': [ra(lon), round(lat, 3)], 'l': lines.get(f['id'], [])})

ES = {'Crab Nebula': 'Nebulosa del Cangrejo', 'Andromeda': 'Galaxia de Andrómeda', 'Orion Nebula': 'Nebulosa de Orión',
      'Pleiades': 'Pléyades', 'Ring Nebula': 'Nebulosa del Anillo', 'Dumbbell Nebula': 'Nebulosa Dumbbell',
      'Whirlpool Galaxy': 'Galaxia del Remolino', 'Lagoon Nebula': 'Nebulosa de la Laguna', 'Trifid Nebula': 'Nebulosa Trífida',
      'Eagle Nebula': 'Nebulosa del Águila', 'Omega Nebula': 'Nebulosa Omega', 'Beehive Cluster': 'Cúmulo del Pesebre',
      'Triangulum Galaxy': 'Galaxia del Triángulo', 'Sombrero Galaxy': 'Galaxia del Sombrero', 'Pinwheel Galaxy': 'Galaxia del Molinete',
      "Bode's Galaxy": 'Galaxia de Bode', 'Cigar Galaxy': 'Galaxia del Cigarro', 'Owl Nebula': 'Nebulosa del Búho',
      'Great Globular Cluster in Hercules': 'Gran Cúmulo de Hércules', 'Wild Duck Cluster': 'Cúmulo del Pato Salvaje',
      'Butterfly Cluster': 'Cúmulo de la Mariposa', "Ptolemy's Cluster": 'Cúmulo de Ptolomeo', 'Black Eye Galaxy': 'Galaxia del Ojo Negro',
      'Sunflower Galaxy': 'Galaxia del Girasol', 'Little Dumbbell Nebula': 'Pequeña Dumbbell'}
TYPES = {'gg': 'galaxia', 's': 'galaxia espiral', 'sd': 'galaxia espiral', 'sb': 'galaxia espiral barrada', 'e': 'galaxia elíptica',
         'i': 'galaxia irregular', 'l': 'galaxia lenticular', 'oc': 'cúmulo abierto', 'gc': 'cúmulo globular', 'pn': 'nebulosa planetaria',
         'en': 'nebulosa de emisión', 'rn': 'nebulosa de reflexión', 'bn': 'nebulosa', 'snr': 'resto de supernova',
         'dn': 'nebulosa oscura', 'sfr': 'región de formación estelar', 'pos': 'asterismo', 'ds': 'estrella doble', 'ast': 'asterismo'}
# Common Spanish names for those the source only has in English (by Messier id).
ES_BY_ID = {'M7': 'Cúmulo de Ptolomeo', 'M13': 'Gran Cúmulo de Hércules', 'M24': 'Nube estelar de Sagitario',
            'M33': 'Galaxia del Triángulo', 'M44': 'Cúmulo del Pesebre', 'M51': 'Galaxia del Remolino', 'M64': 'Galaxia del Ojo Negro',
            'M73': None, 'M77': 'Cetus A', 'M81': 'Galaxia de Bode', 'M83': 'Molinillo Austral', 'M87': 'Virgo A',
            'M94': 'Galaxia del Ojo de Gato', 'M101': 'Galaxia del Molinete', 'M102': 'Galaxia del Huso', 'M104': 'Galaxia del Sombrero'}
dsos = []
for f in messier_in:
    p = f['properties']
    lon, lat = f['geometry']['coordinates']
    alt = clean(p.get('alt'))
    name = ES_BY_ID[p['name']] if p['name'] in ES_BY_ID else ES.get(alt, alt)
    dsos.append({'id': p['name'], 'ngc': clean(p.get('desig')), 'n': name, 'en': alt,
                 't': TYPES.get(p.get('type'), p.get('type')), 'm': p.get('mag'), 'd': p.get('dim'),
                 'ra': ra(lon), 'de': round(lat, 4)})

data = {'source': 'd3-celestial (BSD-3-Clause, Olaf Frohn): Hipparcos/Yale BSC, IAU',
        'stars': stars, 'names': names, 'const': consts, 'dso': dsos}
with open(out, 'w', encoding='utf-8') as f:
    json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
print(out, os.path.getsize(out), 'bytes;', len(stars), 'stars,', len(names), 'names,', len(consts), 'const,', len(dsos), 'dso')
