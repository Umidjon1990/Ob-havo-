import json, subprocess, pathlib, sys
d=json.load(open(sys.argv[1]))
for n,v in d.items():
    for kind in ('img','aud'):
        for k,u in v[kind].items():
            if '|' in u:
                i,e,s=u.split('|'); u=f'{i}/public?expires={e}&sig={s}'
            name=k.split('-',1)[1]+('.png' if kind=='img' else '.mp3')
            dest=pathlib.Path(f'work/{n}/{kind}/{name}'); dest.parent.mkdir(parents=True,exist_ok=True)
            if dest.exists() and dest.stat().st_size>1000: continue
            subprocess.run(['curl','-s','-m','90','-o',str(dest),'https://web-production-d1f0.up.railway.app/api/media/assets/'+u],check=True)
    json.dump({'img':{k:'local' for k in v['img']},'aud':{k:'local' for k in v['aud']}},open(f'links/{n}.json','w'))
print('ok')
