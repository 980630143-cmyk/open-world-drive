#!/usr/bin/env python3
"""Download CC0 assets (Poly Haven) + the three.js example Ferrari model into public/assets."""
import json, os, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'public', 'assets')
os.makedirs(ROOT, exist_ok=True)
_opener = urllib.request.build_opener()
_opener.addheaders = [('User-Agent', 'open-world-drive/1.0 (asset fetch)')]
urllib.request.install_opener(_opener)

def get(url, dest):
    path = os.path.join(ROOT, dest)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return
    print('->', dest)
    urllib.request.urlretrieve(url, path)

def api(slug):
    with urllib.request.urlopen(f'https://api.polyhaven.com/files/{slug}') as r:
        return json.load(r)

TEXTURES = {
    'asphalt': ('asphalt_02', '2k'),
    'grass': ('aerial_grass_rock', '2k'),
    'rock': ('aerial_rocks_02', '1k'),
    'sidewalk': ('concrete_pavement', '1k'),
}
for name, (slug, res) in TEXTURES.items():
    d = api(slug)
    get(d['Diffuse'][res]['jpg']['url'], f'{name}_diff.jpg')
    get(d['nor_gl'][res]['jpg']['url'], f'{name}_nor.jpg')
    rough = d.get('Rough') or d.get('arm')
    get(rough[res]['jpg']['url'], f'{name}_rough.jpg')

d = api('kloofendal_48d_partly_cloudy_puresky')
get(d['hdri']['2k']['hdr']['url'], 'sky.hdr')
get('https://raw.githubusercontent.com/mrdoob/three.js/master/examples/models/gltf/ferrari.glb', 'ferrari.glb')
get('https://raw.githubusercontent.com/mrdoob/three.js/master/examples/models/gltf/ferrari_ao.png', 'ferrari_ao.png')
print('done')
