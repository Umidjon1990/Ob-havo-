"""FARQ animatsion video (motion grafika, kod bilan). 1080x1920, 30fps.
python3 video2.py content.json layers_dir aud_dir segments.json out.mp4 [--preview SECONDS]"""
import json, sys, html, base64, pathlib, subprocess, shutil, re, math, wave
import numpy as np
from playwright.sync_api import sync_playwright
from cards import FONTS

FPS, W, H = 30, 1080, 1920
HARAKAT = re.compile("[ً-ْٰ]")

def data(p):
    p = pathlib.Path(p)
    mime = "image/png" if p.suffix == ".png" else "image/jpeg"
    return f"data:{mime};base64," + base64.b64encode(p.read_bytes()).decode()

CSS = """
:root{--ink:#14213D;--muted:#5B6478;--wash:#F6EFE6;--crimson:#C8102E;--teal:#0E7C7B;--line:#EADFD2}
*{box-sizing:border-box;margin:0;padding:0}
body{width:1080px;height:1920px;background:#FFFCF7;font-family:Onest,sans-serif;color:var(--ink);overflow:hidden;position:relative}
.ar{font-family:Amiri,serif;direction:rtl;unicode-bidi:isolate}
#grid{position:absolute;inset:-60px;background-image:radial-gradient(#E6D9C8 2.2px,transparent 2.4px);background-size:44px 44px;opacity:.7}
.brand{position:absolute;left:80px;right:80px;top:80px;display:flex;justify-content:space-between;align-items:center;font-size:30px;font-weight:600;z-index:5}
.brand b{background:var(--crimson);color:#fff;border-radius:12px;padding:8px 18px;font-weight:800}
.scene{position:absolute;inset:0;opacity:0}
.process{--g:var(--crimson);--gs:rgba(200,16,46,.10)}.result{--g:var(--teal);--gs:rgba(14,124,123,.11)}
.stage{position:absolute;left:0;right:0;top:160px;height:760px}
.blob{position:absolute;left:50%;top:50%;width:700px;height:700px;margin:-350px 0 0 -350px;border-radius:50%;background:var(--gs)}
.ring{position:absolute;left:50%;top:50%;width:820px;height:820px;margin:-410px 0 0 -410px;border-radius:50%;border:3px dashed var(--g);opacity:.25}
.fg{position:absolute;left:50%;top:60px;width:1000px;margin-left:-500px;transform-origin:50% 90%}
.fg img{width:100%;display:block}
.spark{position:absolute;width:22px;height:22px;border-radius:50%;background:var(--g)}
.wordbox{position:absolute;left:80px;right:80px;top:900px}
.tag{font-size:32px;font-weight:700;color:var(--g);display:flex;align-items:center;gap:12px}
.tag:before{content:"";width:16px;height:16px;border-radius:50%;background:var(--g)}
.big{position:relative;height:250px;margin-top:-6px}
.big .ar{position:absolute;right:0;top:0;font-size:176px;font-weight:700;color:var(--g);line-height:1.4;white-space:nowrap}
.big .under{position:absolute;right:0;bottom:12px;height:10px;border-radius:5px;background:var(--g)}
.mean{font-size:72px;font-weight:800;letter-spacing:-.01em;margin-top:-6px}
.mean span,.nu span{display:inline-block;margin-right:.25em}
.nu{font-size:36px;line-height:1.38;color:var(--muted);margin-top:10px;min-height:150px}
.pill{display:inline-flex;align-items:center;gap:16px;margin-top:6px;background:var(--ink);color:#fff;border-radius:18px;padding:6px 24px;font-size:30px;font-weight:600}
.pill .ar{font-size:44px;line-height:1.5}
.pill i{font-style:normal;color:#9FB0CC}
.ex{position:absolute;left:80px;right:80px;top:1540px;border-left:10px solid var(--g);background:var(--wash);border-radius:0 28px 28px 0;padding:14px 30px 20px}
.ex .ar{font-size:58px;line-height:1.65}
.ex .ar span{display:inline-block;margin-left:.22em;border-radius:12px;padding:0 6px;transition:none}
.ex .uz{font-size:33px;color:var(--muted)}
.wipe{position:absolute;left:-40%;top:-10%;width:180%;height:120%;z-index:20;transform:rotate(-12deg)}
.wipe i{position:absolute;inset:0}
.bar{position:absolute;left:80px;right:80px;bottom:70px;display:flex;gap:12px;z-index:6}
.bar i{flex:1;height:10px;border-radius:5px;background:var(--line);overflow:hidden}
.bar i u{display:block;height:100%;background:var(--crimson);width:0}
/* intro */
.title{position:absolute;left:80px;right:80px;top:190px;font-size:104px;line-height:1.02;font-weight:800;letter-spacing:-.025em}
.title span{display:inline-block;margin-right:.22em}
.hook{position:absolute;left:80px;right:80px;top:430px;font-size:38px;line-height:1.35;color:var(--muted)}
.cstage{position:absolute;left:0;right:0;top:560px;height:760px}
.chips{position:absolute;left:80px;right:80px;top:1340px;display:grid;grid-template-columns:1fr 1fr;gap:20px}
.chip{border:3px solid var(--g);border-radius:26px;padding:6px 26px;display:flex;justify-content:space-between;align-items:center;background:#fff}
.chip .ar{font-size:64px;font-weight:700;color:var(--g);line-height:1.6}
.chip span{font-size:28px;font-weight:700}
.lens{position:absolute;width:190px;height:190px;border-radius:50%;border:14px solid var(--ink);box-shadow:inset 0 0 0 6px #fff,0 10px 30px rgba(20,33,61,.25);background:rgba(255,255,255,.25);z-index:8}
.lens:after{content:"";position:absolute;width:26px;height:120px;background:var(--ink);border-radius:13px;right:-60px;bottom:-110px;transform:rotate(-45deg)}
/* outro */
.otitle{position:absolute;left:80px;top:190px;font-size:92px;font-weight:800;letter-spacing:-.02em}
.flow{position:absolute;left:80px;right:80px;top:360px;display:grid;grid-template-columns:1fr 140px 1fr;align-items:center}
.col{border-radius:30px;padding:20px 26px;background:var(--wash);border-top:12px solid var(--g);text-align:center}
.col h4{font-size:28px;line-height:1.2;margin-bottom:10px;color:var(--g)}
.col .ar{font-size:84px;font-weight:700;color:var(--g);line-height:1.45}
.arrow{height:14px;background:var(--ink);border-radius:7px;position:relative;margin:0 14px}
.arrow:after{content:"";position:absolute;right:-6px;top:-17px;border-left:34px solid var(--ink);border-top:24px solid transparent;border-bottom:24px solid transparent}
.mist{position:absolute;left:80px;right:80px;top:880px}
.mist h3{font-size:46px;margin-bottom:18px}
.m{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:18px}
.m .ar{border-radius:22px;padding:6px 18px;font-size:52px;text-align:center;line-height:1.55}
.m .no{background:#FBE7EA;color:#8E0B21}.m .yes{background:#E1F2F1;color:#075453;font-weight:700}
.cta{position:absolute;left:80px;right:80px;bottom:150px;background:var(--ink);color:#fff;border-radius:30px;padding:34px 40px;font-size:44px;font-weight:700;line-height:1.3}
.cta small{display:block;font-size:30px;font-weight:400;color:#C9D1E0;margin-top:8px}
"""

def words_html(text, cls=""):
    return "".join(f'<span class="{cls}">{html.escape(w)}</span>' for w in text.split())

def build(d, L):
    e = html.escape
    W_ = d["words"]
    out = ['<div id="grid"></div>', f'<div class="brand"><span><b>SO‘Z FARQLARI</b> №{d["num"]}</span><span id="cnt">Zamonaviy ta’lim</span></div>']
    chips = "".join(f'<div class="chip {w["group"]}"><span>{e(w["uz"])}</span><div class="ar">{e(w["ar"])}</div></div>' for w in W_)
    out.append(f'<div class="scene process" id="s0"><div class="title">{words_html(d["title"])}</div><p class="hook">{e(d["hook"])}</p>'
               f'<div class="cstage"><div class="blob"></div><div class="fg" style="width:980px;margin-left:-490px;top:20px"><img src="{data(L + "/cover_fg.png")}"></div></div>'
               f'<div class="chips">{chips}</div><div class="lens"></div></div>')
    for i, w in enumerate(W_, 1):
        base = HARAKAT.sub("", w["ar"])
        exw = w["exAr"].split()
        spans = []
        head = HARAKAT.sub("", w["ar"].split(" ")[0]).replace("ـ", "")
        stem = head[:-1] if head.endswith(("ي", "ى")) and len(head) > 3 else head
        keyk = next((k for k, t in enumerate(exw) if HARAKAT.sub("", t).lstrip("ال").startswith(stem[:3]) or stem[:3] in HARAKAT.sub("", t)), 0)
        preps = {HARAKAT.sub("", x).replace("ـ", "") for x in w["ar"].split(" ")[1:]}
        for k, t in enumerate(exw):
            bare = HARAKAT.sub("", t)
            cls = "verb" if k == keyk else ("prep" if bare in preps or (preps and any(bare.startswith(pp) and len(pp) == 1 for pp in preps)) else "")
            spans.append(f'<span class="{cls}">{e(t)}</span>')
        sparks = "".join(f'<i class="spark" style="left:{x}px;top:{y}px"></i>' for x, y in [(140, 150), (900, 210), (180, 600), (930, 560), (520, 40)])
        verb, obj = w["pattern"].split(" + ", 1)
        out.append(f'<div class="scene {w["group"]}" id="s{i}">'
                   f'<div class="stage"><div class="ring"></div><div class="blob"></div>{sparks}<div class="fg"><img src="{data(L + "/" + w["key"] + "_fg.png")}"></div></div>'
                   f'<div class="wordbox"><div class="tag">{e(d["groups"][w["group"]])}</div>'
                   f'<div class="big"><div class="ar base">{e(base)}</div><div class="ar full">{e(w["ar"])}</div><div class="under"></div></div>'
                   f'<div class="mean">{words_html(w["uz"])}</div><p class="nu">{words_html(w["nuance"])}</p>'
                   f'<div class="pill"><span class="ar">{e(verb)}</span><i>+</i><span>{e(obj)}</span></div></div>'
                   f'<div class="ex"><div class="ar">{"".join(spans)}</div><div class="uz">{e(w["exUz"])}</div></div></div>')
    cols = lambda g, k: f'<div class="col {g}" id="col{k}"><h4>{e(d["groups"][g].split(" — ")[-1])}</h4>' + "".join(
        f'<div class="ar">{e(w["ar"].split(" ")[0])}</div>' for w in W_ if w["group"] == g) + "</div>"
    mist = "".join(f'<div class="m"><div class="ar no">✕ {e(m["wrong"])}</div><div class="ar yes">✓ {e(m["right"])}</div></div>' for m in d["mistakes"])
    out.append(f'<div class="scene" id="s{len(W_)+1}"><div class="otitle">Qisqacha farqi</div>'
               f'<div class="flow">{cols("process", 0)}<div class="arrow"></div>{cols("result", 1)}</div>'
               f'<div class="mist"><h3>Adashtirmang</h3>{mist}</div>'
               f'<div class="cta">Postdagi testni ishlang ✍️<small>Zamonaviy ta’lim · @zamonaviymedia</small></div></div>')
    out.append('<div class="wipe"><i id="w1"></i><i id="w2"></i></div>')
    out.append('<div class="bar">' + "".join("<i><u></u></i>" for _ in W_) + "</div>")
    return f"<!doctype html><html><head><meta charset='utf-8'><style>{FONTS}{CSS}</style></head><body>{''.join(out)}</body></html>"

JS = r"""
const C=(x)=>x<0?0:x>1?1:x, eo=x=>1-Math.pow(1-C(x),3), back=x=>{x=C(x);const c=1.7;return 1+(c+1)*Math.pow(x-1,3)+c*Math.pow(x-1,2)};
const set=(el,o,tr)=>{if(!el)return;el.style.opacity=o;if(tr!==undefined)el.style.transform=tr;};
const stagger=(nodes,t0,dur,step,fn)=>nodes.forEach((n,k)=>fn(n,(T)=>(T-(t0+k*step))/dur));
window.render=(t,tl)=>{
  document.getElementById('grid').style.transform=`translate(${(t*14)%44}px,${(t*9)%44}px)`;
  const S=tl.scenes;
  S.forEach((sc,i)=>{
    const el=document.getElementById('s'+i); const on=t>=sc.start-0.02&&t<=sc.end+0.02;
    el.style.opacity=on?1:0; if(!on) return; const lt=t-sc.start, M=sc.marks;
    if(i===0){
      stagger([...el.querySelectorAll('.title span')],0.15,0.5,0.12,(n,p)=>{const q=p(lt);set(n,C(q*1.5),`translateY(${(1-back(q))*80}px) rotate(${(1-eo(q))*-6}deg)`)});
      const h=el.querySelector('.hook'); set(h,eo((lt-0.9)/0.6),`translateY(${(1-eo((lt-0.9)/0.6))*30}px)`);
      const fg=el.querySelector('.fg'); const q=(lt-0.5)/0.7; set(fg,C(q*2),`scale(${0.6+0.4*back(q)}) translateY(${Math.sin(lt*1.6)*8}px)`);
      set(el.querySelector('.blob'),1,`scale(${0.2+0.8*eo((lt-0.3)/0.8)+Math.sin(lt*2)*0.015})`);
      const chips=[...el.querySelectorAll('.chip')];
      chips.forEach((c,k)=>{const q=(lt-(M.chips+k*0.35))/0.5; set(c,C(q*2),`translateY(${(1-back(q))*120}px) scale(${0.8+0.2*eo(q)})`);});
      // lupa chiplar ustidan o'tadi
      const lens=el.querySelector('.lens'); const lq=(lt-M.chips-0.2)/(sc.end-sc.start-M.chips-0.8);
      if(lq>0&&lq<1.1){const pts=chips.map(c=>{const r=c.getBoundingClientRect();return [r.left+r.width*0.62-95,r.top+r.height/2-95]});
        const f=C(lq)*(pts.length-1), a=Math.floor(Math.min(f,pts.length-1.001)), b=f-a; const ease=b<.5?2*b*b:1-Math.pow(-2*b+2,2)/2;
        const x=pts[a][0]+(pts[a+1][0]-pts[a][0])*ease, y=pts[a][1]+(pts[a+1][1]-pts[a][1])*ease;
        set(lens,C(lq*6)*C((1.1-lq)*6),`translate(${x}px,${y}px)`);
        chips.forEach((c,k)=>{const d=Math.abs(f-k); c.style.boxShadow=d<0.5?`0 0 0 8px ${getComputedStyle(c).getPropertyValue('--gs')}`:'none'})}
      else set(lens,0);
      return;
    }
    if(i===S.length-1){
      set(el.querySelector('.otitle'),eo(lt/0.5),`translateX(${(1-eo(lt/0.5))*-80}px)`);
      set(el.querySelector('#col0'),eo((lt-0.3)/0.5),`translateY(${(1-back((lt-0.3)/0.6))*100}px)`);
      const ar=el.querySelector('.arrow'); ar.style.transformOrigin='left center'; set(ar,C((lt-0.9)*4),`scaleX(${eo((lt-0.9)/0.6)})`);
      set(el.querySelector('#col1'),eo((lt-1.5)/0.5),`translateY(${(1-back((lt-1.5)/0.6))*100}px)`);
      set(el.querySelector('.mist h3'),eo((lt-M.mist)/0.4));
      [...el.querySelectorAll('.m')].forEach((m,k)=>{const q=(lt-M.mist-0.3-k*0.5)/0.45; set(m.children[0],eo(q),`translateX(${(1-eo(q))*-60}px)`); const q2=q-0.6; set(m.children[1],eo(q2),`rotateY(${(1-eo(q2))*90}deg)`);});
      set(el.querySelector('.cta'),eo((lt-M.cta)/0.5),`translateY(${(1-back((lt-M.cta)/0.6))*140}px)`);
      return;
    }
    // so'z sahnasi
    const fg=el.querySelector('.fg'); const q=(lt-0.15)/0.7;
    set(fg,C(q*2),`translateY(${(1-back(q))*220+Math.sin(lt*1.7)*10}px) scale(${0.85+0.15*back(q)}) rotate(${Math.sin(lt*1.1)*1.2}deg)`);
    set(el.querySelector('.blob'),1,`scale(${0.1+0.9*back((lt-0.05)/0.7)+Math.sin(lt*2.2)*0.02})`);
    set(el.querySelector('.ring'),0.25*eo((lt-0.4)/0.6),`rotate(${lt*14}deg) scale(${0.9+0.1*eo((lt-0.4)/0.6)})`);
    [...el.querySelectorAll('.spark')].forEach((s,k)=>{const qq=(lt-0.5-k*0.12)/0.4; set(s,0.55*eo(qq),`translate(${Math.sin(lt*1.3+k)*18}px,${Math.cos(lt*1.1+k*2)*22}px) scale(${back(qq)})`)});
    set(el.querySelector('.tag'),eo((lt-0.4)/0.4),`translateX(${(1-eo((lt-0.4)/0.4))*-50}px)`);
    // arabcha so'z: o'ngdan chapga "yozib" chiqadi, so'ng harakatlar tushadi
    const base=el.querySelector('.big .base'), full=el.querySelector('.big .full'), un=el.querySelector('.big .under');
    const wq=(lt-M.word)/Math.max(0.5,M.wordDur); base.style.opacity=wq>0?1:0; base.style.clipPath=`inset(-20% 0 -20% ${100-100*eo(wq)}%)`;
    const hq=(lt-M.word-M.wordDur*0.7)/0.45; full.style.opacity=C(hq); full.style.transform=`translateY(${(1-eo(hq))*-40}px)`; base.style.visibility=hq>=1?'hidden':'visible';
    un.style.width=(eo((lt-M.word-M.wordDur)/0.5)*full.getBoundingClientRect().width)+'px';
    // o'zbekcha: so'zma-so'z
    stagger([...el.querySelectorAll('.mean span')],M.uz,0.35,0.12,(n,p)=>{const qq=p(lt);set(n,C(qq*2),`translateY(${(1-back(qq))*50}px)`)});
    const nu=[...el.querySelectorAll('.nu span')]; const step=Math.max(0.05,(M.uzDur*0.85)/nu.length);
    stagger(nu,M.uz+0.3,0.25,step,(n,p)=>{const qq=p(lt);set(n,C(qq),`translateY(${(1-eo(qq))*14}px)`)});
    set(el.querySelector('.pill'),eo((lt-M.uz-M.uzDur*0.6)/0.4),`scale(${0.7+0.3*back((lt-M.uz-M.uzDur*0.6)/0.5)})`);
    // misol: pastdan chiqadi, so'zlar ovoz bilan yonadi
    const ex=el.querySelector('.ex'); const eq=(lt-M.ex+0.35)/0.5; set(ex,C(eq*2),`translateY(${(1-back(eq))*200}px)`);
    const sp=[...ex.querySelectorAll('.ar span')]; const tot=sp.reduce((s,n)=>s+n.textContent.length,0); let acc=0;
    sp.forEach(n=>{const s0=M.ex+M.exDur*acc/tot; acc+=n.textContent.length; const s1=M.ex+M.exDur*acc/tot; const g=getComputedStyle(el).getPropertyValue('--g');
      const act=lt>=s0&&lt<s1, done=lt>=s1, key=n.classList.contains('verb')||n.classList.contains('prep');
      n.style.color=(done||act)&&key?g:(act?'#14213D':(done?'#14213D':'#9AA3B5'));
      n.style.background=act?'var(--gs)':'transparent'; n.style.fontWeight=key&&(done||act)?700:400;
      n.style.boxShadow=n.classList.contains('prep')&&done?`0 0 0 4px ${g}`:'none';
      n.style.transform=act?'translateY(-6px)':'none';});
    set(ex.querySelector('.uz'),eo((lt-M.ex-M.exDur)/0.4));
  });
  // sahnalar orasidagi diagonal o'tish
  const w1=document.getElementById('w1'), w2=document.getElementById('w2'); let shown=false;
  for(let i=1;i<S.length;i++){const d=t-S[i].start; if(d>-0.45&&d<0.45){const p=(d+0.45)/0.9; const col=i<S.length-1?(tl.groups[i-1]==='result'?'#0E7C7B':'#C8102E'):'#14213D';
    w1.style.background=col; w2.style.background='#14213D'; w1.style.transform=`translateX(${(-1.2+2.4*eo(p))*100}%)`; w2.style.transform=`translateX(${(-1.35+2.4*eo(p-0.08))*100}%)`; w2.style.opacity=.9; shown=true;}}
  if(!shown){w1.style.transform='translateX(-200%)';w2.style.transform='translateX(-200%)';}
  document.querySelectorAll('.bar u').forEach((u,k)=>{const sc=S[k+1]; u.style.width=(100*C((t-sc.start)/(sc.end-sc.start)))+'%';});
  const cnt=document.getElementById('cnt'); const cur=S.findIndex(s=>t>=s.start&&t<s.end); cnt.textContent=cur>0&&cur<S.length-1?`${cur}/${S.length-2}`:'Zamonaviy ta’lim';
};
"""

# ── Musiqa va effekt tovushlari (sintez, bepul) ──
SR = 44100
def tone(f, dur, amp=0.2):
    t = np.arange(int(SR * dur)) / SR
    return amp * np.sin(2 * np.pi * f * t)

def music(total):
    n = int(SR * total); out = np.zeros(n)
    chords = [[220.0, 277.18, 329.63], [196.0, 246.94, 293.66], [174.61, 220.0, 261.63], [196.0, 246.94, 329.63]]
    bar = 3.2
    for k in range(int(total / bar) + 1):
        s = int(k * bar * SR)
        for f in chords[k % 4]:
            seg = sum(tone(f * m, bar + 1.0, a) for m, a in [(1, .05), (2, .012), (0.5, .03)])
            env = np.minimum(1, np.arange(len(seg)) / (SR * 0.8)) * np.exp(-np.arange(len(seg)) / (SR * 2.6))
            if s >= n: continue
            seg = seg * env; e2 = min(n, s + len(seg)); out[s:e2] += seg[: e2 - s]
        # yengil "pluck" ritm
        for b in range(4):
            ps = s + int(b * bar / 4 * SR)
            f = chords[k % 4][b % 3] * 2
            pl = tone(f, 0.4, 0.035) * np.exp(-np.arange(int(SR * 0.4)) / (SR * 0.07))
            if ps >= n: continue
            e2 = min(n, ps + len(pl)); out[ps:e2] += pl[: e2 - ps]
    fade = np.ones(n); fl = int(SR * 1.5); fade[-fl:] = np.linspace(1, 0, fl); fade[:int(SR*0.8)] = np.linspace(0, 1, int(SR*0.8))
    return out * fade

def whoosh(dur=0.6):
    n = int(SR * dur); noise = np.random.default_rng(1).standard_normal(n)
    env = np.sin(np.linspace(0, np.pi, n)) ** 2
    # oddiy past chastotali filtr (siljuvchi)
    out = np.zeros(n); a = 0.0
    for i in range(n):
        k = 0.02 + 0.25 * (i / n); a += k * (noise[i] - a); out[i] = a
    return out * env * 0.5

def pop():
    t = np.arange(int(SR * 0.12)) / SR
    f = 900 * np.exp(-t * 18) + 300
    return 0.25 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 30)

def write_wav(path, x):
    x = np.clip(x, -1, 1); data16 = (x * 32767).astype(np.int16)
    with wave.open(str(path), "w") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(data16.tobytes())

def main():
    args = sys.argv[1:]
    preview = None
    if "--preview" in args:
        i = args.index("--preview"); preview = float(args[i + 1]); args = args[:i] + args[i + 2:]
    d = json.load(open(args[0])); L = args[1]; auddir = pathlib.Path(args[2]); seg = json.load(open(args[3])); out = pathlib.Path(args[4])
    gap = 0.3; t = 0.6; scenes = []; clips = []; sfx = []
    a, b = seg["uz"][0]; clips.append(("uz", a, b, t))
    s0 = {"start": 0, "marks": {"chips": t + (b - a) * 0.45}}; t += (b - a) + 0.8; s0["end"] = t; scenes.append(s0)
    for i in range(len(d["words"])):
        sc = {"start": t, "marks": {}}; sfx.append(("whoosh", t - 0.35)); t += 0.9
        wa, wb = seg["ar"][2 * i]; sc["marks"].update(word=t - sc["start"], wordDur=wb - wa); clips.append(("ar", wa, wb, t)); sfx.append(("pop", t + (wb - wa) * 0.7)); t += (wb - wa) + gap + 0.2
        ua, ub = seg["uz"][i + 1]; sc["marks"].update(uz=t - sc["start"], uzDur=ub - ua); clips.append(("uz", ua, ub, t)); t += (ub - ua) + gap
        ea, eb = seg["ar"][2 * i + 1]; sc["marks"].update(ex=t - sc["start"], exDur=eb - ea); clips.append(("ar", ea, eb, t)); t += (eb - ea) + 1.0
        sc["end"] = t; scenes.append(sc)
    sc = {"start": t, "marks": {}}; sfx.append(("whoosh", t - 0.35)); t += 0.6
    ua, ub = seg["uz"][len(d["words"]) + 1]
    sc["marks"] = {"mist": 2.4 + (ub - ua) * 0.2, "cta": 0.6 + (ub - ua) * 0.85}
    clips.append(("uz", ua, ub, t)); t += (ub - ua) + 1.8; sc["end"] = t; scenes.append(sc)
    total = t
    tl = {"scenes": scenes, "groups": [w["group"] for w in d["words"]]}

    tmp = out.parent / "v2tmp"; shutil.rmtree(tmp, ignore_errors=True); tmp.mkdir(parents=True)
    write_wav(tmp / "music.wav", music(total))
    fx = np.zeros(int(SR * total) + SR)
    for kind, at in sfx:
        s = whoosh() if kind == "whoosh" else pop(); p = int(max(0, at) * SR); seg_ = fx[p:p + len(s)]; seg_ += s[:len(seg_)]
    write_wav(tmp / "fx.wav", fx[: int(SR * total)])
    inputs, filters = [], []
    for k, (src, a, b, at) in enumerate(clips):
        inputs += ["-i", str(auddir / f"{src}.mp3")]; ms = int(at * 1000)
        filters.append(f"[{k}:a]atrim={a:.3f}:{b+0.08:.3f},asetpts=PTS-STARTPTS,afade=t=in:d=0.03,afade=t=out:st={max(0,b-a+0.03):.3f}:d=0.05,aresample=44100,pan=stereo|c0=c0|c1=c0,adelay={ms}|{ms}[a{k}]")
    n = len(clips)
    inputs += ["-i", str(tmp / "music.wav"), "-i", str(tmp / "fx.wav")]
    filters.append("".join(f"[a{k}]" for k in range(n)) + f"amix=inputs={n}:normalize=0,apad,atrim=0:{total:.3f}[v]")
    filters.append(f"[{n}:a]pan=stereo|c0=c0|c1=c0,volume=0.55[m]")
    filters.append(f"[{n+1}:a]pan=stereo|c0=c0|c1=c0,volume=0.5[f]")
    filters.append("[v]asplit=2[v1][v2]")
    filters.append("[m][v1]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=300[md]")
    filters.append("[v2][md][f]amix=inputs=3:normalize=0,loudnorm=I=-15:TP=-1.5[out]")
    subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(filters), "-map", "[out]", "-ar", "44100", str(tmp / "mix.wav")], check=True)

    end = preview or total
    frames = int(end * FPS)
    with sync_playwright() as p:
        br = p.chromium.launch(); pg = br.new_page(viewport={"width": W, "height": H})
        pg.set_content(build(d, L)); pg.add_script_tag(content=JS); pg.evaluate("document.fonts.ready"); pg.wait_for_timeout(600)
        for f in range(frames):
            pg.evaluate("([t,tl]) => window.render(t, tl)", [f / FPS, tl])
            pg.screenshot(path=str(tmp / f"f{f:05d}.jpg"), type="jpeg", quality=90)
        br.close()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-framerate", str(FPS), "-i", str(tmp / "f%05d.jpg"), "-i", str(tmp / "mix.wav"),
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                    "-c:a", "aac", "-b:a", "160k", "-t", f"{end:.2f}", str(out)], check=True)
    json.dump(tl, open(out.with_suffix(".timeline.json"), "w"))
    print("ok", round(total, 1), "s; rendered", frames, "frames")

if __name__ == "__main__":
    main()
