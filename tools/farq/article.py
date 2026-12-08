"""Telegram Article HTML: python3 article.py content.json assets.json prev_label prev_url > article.html"""
import json, sys, html

e = html.escape
RTL = 'dir="rtl" align="right" style="direction:rtl;unicode-bidi:isolate;text-align:right;"'

def ar(text, tag="div"):
    return f"<{tag} {RTL}>⁧{e(text)}⁩</{tag}>"

def build(d, a, prev_label, prev_url):
    out = []
    out.append(f'<h1 dir="ltr">🔎 {e(d["title"])}</h1>')
    out.append(f'<h2 dir="ltr">So‘z farqlari · №{d["num"]}</h2>')
    out.append(f'<p dir="ltr">{e(d["hook"])}</p>')
    out.append("<tg-slideshow>" + "".join(f'<img src="{{{{asset:{x}}}}}"/>' for x in a["cards"]) + "</tg-slideshow>")
    out.append('<h2 dir="ltr">📋 Farqi bir jadvalda</h2>')
    rows = "".join(
        f'<tr><td>{ar(w["ar"])}</td><td><p dir="ltr"><b>{e(w["uz"])}</b> — {e(w["nuance"])}</p></td></tr>' for w in d["words"]
    )
    out.append(f'<table bordered striped><tr><th dir="ltr">Arabcha</th><th dir="ltr">Ma’no va qachon ishlatiladi</th></tr>{rows}</table>')
    out.append(f'<p dir="ltr"><b>Qoida:</b> {e(d.get("rule", ""))}</p>')
    out.append('<h2 dir="ltr">🎧 Talaffuzni tinglang</h2>')
    out.append(f'<audio src="{{{{asset:{a["audio"]}}}}}"></audio>')
    out.append('<p dir="ltr">So‘zlar va misollar arab tilida, ketma-ket.</p>')
    out.append('<h2 dir="ltr">💡 Misollar</h2>')
    for w in d["words"]:
        out.append(ar(w["exAr"]))
        out.append(f'<p dir="ltr"><i>{e(w["exUz"])}</i></p>')
    out.append('<h2 dir="ltr">🎬 Video dars</h2>')
    out.append(f'<video src="{{{{asset:{a["video"]}}}}}"></video>')
    out.append('<h2 dir="ltr">⚠️ Adashtirmang</h2>')
    for m in d["mistakes"]:
        out.append(f'<p dir="ltr">❌</p>{ar(m["wrong"])}<p dir="ltr">✅</p>{ar(m["right"])}<p dir="ltr"><i>{e(m["why"])}</i></p>')
    out.append('<h2 dir="ltr">🧠 O‘zingizni sinang</h2>')
    letters = "ABCD"
    for i, q in enumerate(d["quiz"], 1):
        out.append(f'<h3 dir="ltr">{i}. {e(q["q"])}</h3>')
        out.append(ar(q["ar"]))
        out.append("".join(f'<p dir="ltr">{letters[k]}) <span {RTL}>⁧{e(o)}⁩</span></p>' for k, o in enumerate(q["options"])))
        ans = q["options"][q["answer"]]
        out.append(f'<details><summary dir="ltr">{i}-savol javobi</summary><p dir="ltr"><b>{letters[q["answer"]]})</b></p>{ar(ans)}<p dir="ltr">{e(q["why"])}</p></details>')
    out.append('<h2 dir="ltr">📚 Mundarija</h2>')
    out.append(f'<p dir="ltr">⬅️ Oldingi dars: <a href="{e(prev_url)}">{e(prev_label)}</a></p>')
    out.append('<p dir="ltr">#soz_farqlari #arab_tili #lugat</p>')
    out.append('<p dir="ltr"><b>Zamonaviy ta’lim. Tuzuvchi: U. Abdurayimov.</b></p>')
    return "\n".join(out)

if __name__ == "__main__":
    d = json.load(open(sys.argv[1]))
    a = json.load(open(sys.argv[2]))
    print(build(d, a, sys.argv[3], sys.argv[4]))
