"""Tayyor mavzularni drop-shoxga joylash: kartochkalar, video, audio va article shabloni."""
import json, sys, shutil, pathlib, subprocess
sys.path.insert(0, '.')
from article import build
D = pathlib.Path('/tmp/dropgit')
titles = {n: json.load(open(f'content/farq{n}.json'))['title'] for n in range(21, 33)}
for n in map(int, sys.argv[1:]):
    w = pathlib.Path(f'work/{n}')
    for i in range(6): shutil.copy(w/'cards'/f'card{i}.jpg', D/f'sf{n}-card{i}.jpg')
    shutil.copy(w/'video.mp4', D/f'sf{n}.mp4')
    shutil.copy(w/'ar.mp3', D/f'sf{n}-ar.mp3')
    d = json.load(open(f'content/farq{n}.json'))
    a = {"cards": [f"__C{i}__" for i in range(6)], "video": "__V__", "audio": "__A__"}
    html = build(d, a, f"№{n-1} — {titles[n-1]}", "__PREV__")
    (D/f'sf{n}.html').write_text(html)
subprocess.run(['git','-C',str(D),'add','.'],check=True)
subprocess.run(['git','-C',str(D),'-c','user.email=bot@local','-c','user.name=bot','commit','-qm','stage '+' '.join(sys.argv[1:])],check=True)
subprocess.run(['git','-C',str(D),'push','-q','origin','media-drop'],check=True)
print(subprocess.run(['git','-C',str(D),'rev-parse','HEAD'],capture_output=True,text=True).stdout.strip())
