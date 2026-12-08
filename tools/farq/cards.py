"""FARQ kartochkalari: 1080x1350 PNG/JPG. Foydalanish: python3 cards.py content/farq21.json img_dir out_dir"""
import json, sys, html, base64, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).parent
FS = ROOT / "node_modules/@fontsource"

def font_face(family, path, weight):
    data = base64.b64encode(path.read_bytes()).decode()
    return f"@font-face{{font-family:'{family}';src:url(data:font/woff2;base64,{data}) format('woff2');font-weight:{weight};font-display:block}}"

FONTS = "".join([
    font_face("Amiri", FS / "amiri/files/amiri-arabic-400-normal.woff2", 400),
    font_face("Amiri", FS / "amiri/files/amiri-arabic-700-normal.woff2", 700),
    font_face("Onest", FS / "onest/files/onest-latin-400-normal.woff2", 400),
    font_face("Onest", FS / "onest/files/onest-latin-600-normal.woff2", 600),
    font_face("Onest", FS / "onest/files/onest-latin-800-normal.woff2", 800),
    font_face("Onest", FS / "onest/files/onest-latin-ext-400-normal.woff2", 400),
    font_face("Onest", FS / "onest/files/onest-latin-ext-600-normal.woff2", 600),
    font_face("Onest", FS / "onest/files/onest-latin-ext-800-normal.woff2", 800),
])

CSS = """
:root{--ink:#14213D;--muted:#5B6478;--paper:#FFFCF7;--wash:#F6EFE6;--crimson:#C8102E;--teal:#0E7C7B;--line:#EADFD2}
*{box-sizing:border-box;margin:0;padding:0}
body{width:1080px;height:1350px;background:var(--paper);font-family:Onest,sans-serif;color:var(--ink);overflow:hidden}
.ar{font-family:Amiri,serif;direction:rtl;unicode-bidi:isolate}
.card{position:absolute;inset:0;padding:64px 72px 56px;display:flex;flex-direction:column}
.top{display:flex;justify-content:space-between;align-items:center;font-weight:600;font-size:26px;letter-spacing:.02em}
.series{display:flex;align-items:center;gap:14px}
.series b{background:var(--crimson);color:#fff;border-radius:10px;padding:6px 14px;font-weight:800}
.count{color:var(--muted)}
.foot{margin-top:auto;display:flex;justify-content:space-between;align-items:center;font-size:22px;color:var(--muted);padding-top:22px;border-top:2px solid var(--line)}
.foot b{color:var(--ink)}
.dots{display:flex;gap:8px}.dots i{width:34px;height:6px;border-radius:3px;background:var(--line)}.dots i.on{background:var(--crimson)}
.process{--g:var(--crimson)}.result{--g:var(--teal)}
.tag{display:inline-flex;align-items:center;gap:10px;font-weight:600;font-size:24px;color:var(--g)}
.tag:before{content:"";width:14px;height:14px;border-radius:50%;background:var(--g)}
/* cover */
.cover h1{font-size:76px;line-height:1.02;font-weight:800;letter-spacing:-.02em;margin-top:30px}
.cover .hook{font-size:30px;line-height:1.35;color:var(--muted);margin-top:18px;max-width:900px}
.cover .art{margin-top:28px;flex:1;min-height:300px;border-radius:28px;overflow:hidden;background:var(--wash)}
.cover .art img{width:100%;height:100%;object-fit:cover;object-position:center 40%}
.chips{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:28px}
.chip{border:2.5px solid var(--g);border-radius:20px;padding:10px 22px;display:flex;justify-content:space-between;align-items:center}
.chip .ar{font-size:50px;font-weight:700;color:var(--g);line-height:1.5}
.chip span{font-size:24px;font-weight:600}
/* word */
.word .head{display:flex;justify-content:space-between;align-items:center;margin-top:18px;gap:20px}
.word .big{font-size:104px;font-weight:700;line-height:1.7;color:var(--g);white-space:nowrap}
.word .meaning{font-size:54px;font-weight:800;letter-spacing:-.01em}
.word .tr{font-size:24px;color:var(--muted);margin-top:4px}
.word .nuance{font-size:28px;line-height:1.4;margin-top:14px;color:var(--ink)}
.word .art{margin-top:22px;flex:1;min-height:300px;border-radius:26px;overflow:hidden;background:var(--wash);position:relative}
.word .art img{width:100%;height:100%;object-fit:cover;object-position:center 45%}
.pattern{position:absolute;left:18px;bottom:18px;background:rgba(20,33,61,.86);color:#fff;border-radius:14px;padding:8px 18px;font-size:24px;font-weight:600;display:flex;gap:10px;align-items:center}
.pattern .ar{font-size:34px;line-height:1.3}
.example{margin-top:22px;padding-bottom:20px!important;border-left:8px solid var(--g);background:var(--wash);border-radius:0 20px 20px 0;padding:14px 26px}
.example .ar{font-size:50px;line-height:1.6}
.example .uz{font-size:27px;color:var(--muted)}
/* compare */
.compare h2{font-size:64px;font-weight:800;letter-spacing:-.02em;margin-top:30px}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:22px;margin-top:28px}
.col{border-radius:24px;padding:22px 26px;background:var(--wash);border-top:10px solid var(--g)}
.col h3{font-size:30px;color:var(--g);margin-bottom:6px}
.col .row{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid var(--line);padding:6px 0}
.col .row:last-child{border:0}
.col .ar{font-size:48px;font-weight:700;line-height:1.5}
.col .row span{font-size:25px;font-weight:600;text-align:left;max-width:52%}
.mist{margin-top:28px}
.mist h3{font-size:34px;margin-bottom:12px}
.m{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px;align-items:center}
.m .no,.m .yes{border-radius:16px;padding:6px 18px;font-size:38px;text-align:center;line-height:1.5}
.m .no{background:#FBE7EA;color:#8E0B21;position:relative}.m .no:before{content:'✕';position:absolute;left:16px;top:50%;transform:translateY(-50%);font-family:Onest;font-size:26px;font-weight:800}.m .yes{position:relative}.m .yes:before{content:'✓';position:absolute;left:16px;top:50%;transform:translateY(-50%);font-family:Onest;font-size:28px;font-weight:800}
.m .yes{background:#E1F2F1;color:#075453;font-weight:700}
.m p{grid-column:1/3;font-size:24px;color:var(--muted);margin-top:-4px}
.rule .rr{display:flex;align-items:center;gap:24px}.rule .rr span{font-size:30px}.rule{display:grid;gap:4px;margin-top:18px;background:var(--ink);color:#fff;border-radius:22px;padding:22px 28px;font-size:30px;line-height:1.5;font-weight:600}.rule .ar{font-size:40px;font-weight:700}.rule .p{color:#FF8A9B}.rule .r{color:#7FD8D3}
"""

def dots(i, n):
    return '<div class="dots">' + "".join(f'<i class="{"on" if k == i else ""}"></i>' for k in range(n)) + "</div>"

def img(path):
    p = pathlib.Path(path)
    if not p.exists():
        return ""
    mime = "image/png" if p.suffix == ".png" else "image/jpeg"
    return f'<img src="data:{mime};base64,{base64.b64encode(p.read_bytes()).decode()}">'

def page(inner):
    return f"<!doctype html><html><head><meta charset='utf-8'><style>{FONTS}{CSS}</style></head><body>{inner}</body></html>"

def build(d, imgdir):
    e = html.escape
    n = len(d["words"]) + 2
    top = lambda i: f'<div class="top"><div class="series"><b>SO‘Z FARQLARI</b><span>№{d["num"]}</span></div><div class="count">{i+1}/{n}</div></div>'
    foot = lambda i: f'<div class="foot"><span><b>Zamonaviy ta’lim</b> · @zamonaviymedia</span>{dots(i, n)}</div>'
    pages = []
    chips = "".join(
        f'<div class="chip {w["group"]}"><span>{e(w["uz"])}</span><div class="ar">{e(w["ar"])}</div></div>' for w in d["words"]
    )
    pages.append(page(f'<div class="card cover">{top(0)}<h1>{e(d["title"])}</h1><p class="hook">{e(d["hook"])}</p>'
                      f'<div class="art">{img(f"{imgdir}/cover.png")}</div><div class="chips">{chips}</div>{foot(0)}</div>'))
    for i, w in enumerate(d["words"], start=1):
        pages.append(page(
            f'<div class="card word {w["group"]}">{top(i)}'
            f'<div class="head"><div><div class="tag">{e(d["groups"][w["group"]])}</div><div class="meaning">{e(w["uz"])}</div><div class="tr">[{e(w["translit"])}]</div></div>'
            f'<div class="ar big">{e(w["ar"])}</div></div>'
            f'<p class="nuance">{e(w["nuance"])}</p>'
            f'<div class="art">{img(f"{imgdir}/{w["key"]}.png")}<div class="pattern">Qolip: <span class="ar">{e(w["pattern"].split(" + ", 1)[0])}</span> + {e(w["pattern"].split(" + ", 1)[1])}</div></div>'
            f'<div class="example"><div class="ar">{e(w["exAr"])}</div><div class="uz">{e(w["exUz"])}</div></div>'
            f'{foot(i)}</div>'))
    rows = lambda g: "".join(f'<div class="row"><span>{e(w["uz"])}</span><div class="ar">{e(w["ar"])}</div></div>' for w in d["words"] if w["group"] == g)
    mist = "".join(f'<div class="m"><div class="ar no">{e(m["wrong"])}</div><div class="ar yes">{e(m["right"])}</div><p>{e(m["why"])}</p></div>' for m in d["mistakes"])
    pages.append(page(
        f'<div class="card compare">{top(n-1)}<h2>Qisqacha farqi</h2>'
        f'<div class="cols"><div class="col process"><h3>{e(d["groups"]["process"])}</h3>{rows("process")}</div>'
        f'<div class="col result"><h3>{e(d["groups"]["result"])}</h3>{rows("result")}</div></div>'
        f'<div class="mist"><h3>Adashtirmang</h3>{mist}</div>'
        f'<div class="rule">' + "".join(f'<div class="rr"><div class="ar {c}">{"  ·  ".join(e(w["ar"].split(" ")[0]) for w in d["words"] if w["group"] == g)}</div><span>{e(d["groups"][g])}</span></div>' for g, c in (("process", "p"), ("result", "r"))) + '</div>' + f'{foot(n-1)}</div>'))
    return pages

if __name__ == "__main__":
    d = json.load(open(sys.argv[1]))
    imgdir, out = sys.argv[2], pathlib.Path(sys.argv[3])
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={"width": 1080, "height": 1350})
        for i, h in enumerate(build(d, imgdir)):
            pg.set_content(h)
            pg.evaluate("document.fonts.ready")
            pg.wait_for_timeout(300)
            pg.screenshot(path=str(out / f"card{i}.png"))
        b.close()
    print("ok")
