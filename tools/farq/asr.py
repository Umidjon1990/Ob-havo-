import json, sys, re, difflib, subprocess, wave, numpy as np
from faster_whisper import WhisperModel
HAR = re.compile("[ً-ْٰـ]")
m = WhisperModel("small", device="cpu", compute_type="int8")
clean = lambda s: re.sub(r"[^ء-ي ]", "", s).replace("أ","ا").replace("إ","ا").replace("آ","ا").replace("ة","ه").replace("ى","ي").strip()
for n in sys.argv[1:]:
    d = json.load(open(f"content/farq{n}.json"))
    for i, w in enumerate(d["words"]):
        for kind, text in (("w", w["ar"]), ("e", w["exAr"])):
            src = f"work/{n}/aud/ar-{kind}{i}.mp3"; wav = src[:-4] + ".wav"
            subprocess.run(["ffmpeg","-v","error","-y","-i",src,"-ar","16000","-ac","1",wav],check=True)
            fr = wave.open(wav); a = np.frombuffer(fr.readframes(fr.getnframes()), dtype=np.int16).astype(np.float32)/32768
            got = "".join(s.text for s in m.transcribe(a, language="ar")[0]).strip()
            r = difflib.SequenceMatcher(None, clean(HAR.sub("", text)), clean(got)).ratio()
            print(n, f"{kind}{i}", round(r,2), HAR.sub("", text), "|", got, flush=True)
