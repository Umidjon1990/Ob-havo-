"""Har bir mavzu uchun: audio yig'ish, tekshirish, kartochkalar, video, article.
python3 build_all.py links.json 22 23 ...  (links.json: {"img": {"22-cover": url}, "aud": {"22-ar-w0": url}})"""
import json, sys, subprocess, pathlib, re, difflib
from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).parent
HAR = re.compile("[ً-ْٰـ]")

def sh(*a):
    subprocess.run(a, check=True)

def dur(p):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)], capture_output=True, text=True).stdout)

BASE = "https://web-production-d1f0.up.railway.app/api/media/assets/"
def fetch(url, dest):
    url = url if url.startswith("http") else BASE + url
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1000:
        return
    sh("curl", "-s", "-m", "90", "--retry", "2", "-o", str(dest), url)

def concat(clips, out, gap=0.55, lead=0.0):
    """Kliplarni orasida sukut bilan birlashtiradi, segmentlar ro'yxatini qaytaradi."""
    segs, t = [], lead
    inputs, filt = [], []
    for i, c in enumerate(clips):
        d = dur(c)
        inputs += ["-i", str(c)]
        filt.append(f"[{i}:a]aresample=44100,aformat=channel_layouts=mono,apad=pad_dur={gap}[a{i}]")
        segs.append([round(t, 3), round(t + d, 3)])
        t += d + gap
    filt.append("".join(f"[a{i}]" for i in range(len(clips))) + f"concat=n={len(clips)}:v=0:a=1[o]")
    sh("ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(filt), "-map", "[o]", "-ar", "44100", "-b:a", "128k", str(out))
    return segs

def framed(src, dst):
    im = Image.open(src).convert("RGBA").resize((1200, 800))
    m = Image.new("L", im.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, 1199, 799), radius=60, fill=255)
    im.putalpha(m)
    im.save(dst)

def main():
    nums = [int(x) for x in sys.argv[2:]]
    links = {"img": {}, "aud": {}}
    for n in nums:
        l = json.load(open(ROOT / f"links/{n}.json")); links["img"].update(l["img"]); links["aud"].update(l["aud"])
    model = None
    report = {}
    for n in nums:
        d = json.load(open(ROOT / f"content/farq{n}.json"))
        w = ROOT / f"work/{n}"
        (w / "img").mkdir(parents=True, exist_ok=True)
        (w / "aud").mkdir(parents=True, exist_ok=True)
        (w / "layers").mkdir(parents=True, exist_ok=True)
        keys = ["cover"] + [x["key"] for x in d["words"]]
        for k in keys:
            fetch(links["img"][f"{n}-{k}"], w / "img" / f"{k}.png")
        names = [f"ar-w{i}" for i in range(4)] + [f"ar-e{i}" for i in range(4)] + [f"uz-{i}" for i in range(6)]
        for k in names:
            fetch(links["aud"][f"{n}-{k}"], w / "aud" / f"{k}.mp3")
        ar = [w / "aud" / f"ar-{k}{i}.mp3" for i in range(4) for k in ("w", "e")]
        uz = [w / "aud" / f"uz-{i}.mp3" for i in range(6)]
        seg = {"ar": concat(ar, w / "ar.mp3"), "uz": concat(uz, w / "uz.mp3")}
        json.dump(seg, open(w / "segments.json", "w"))
        for k in keys:
            framed(w / "img" / f"{k}.png", w / "layers" / f"{k}_fg.png")
        sh("python3", str(ROOT / "cards.py"), str(ROOT / f"content/farq{n}.json"), str(w / "img"), str(w / "cards"))
        for i in range(6):
            Image.open(w / "cards" / f"card{i}.png").convert("RGB").save(w / "cards" / f"card{i}.jpg", quality=92)
        sh("python3", str(ROOT / "video2.py"), str(ROOT / f"content/farq{n}.json"), str(w / "layers"), str(w), str(w / "segments.json"), str(w / "video.mp4"))
        print("tayyor", n, flush=True)
    json.dump(report, open(ROOT / f"work/asr_{nums[0]}.json", "w"), ensure_ascii=False, indent=1)

if __name__ == "__main__":
    main()
