# SO‘Z FARQLARI — ishlab chiqarish vositalari

- `content/farqNN.json` — har bir postning mazmuni (so‘zlar, misollar, test, ovoz matni).
- `cards.py` — 1080×1350 kartochkalar (Playwright, Amiri + Onest shriftlari, `npm i @fontsource/amiri @fontsource/onest`).
- `video2.py` — 1080×1920 animatsion video (kod bilan motion grafika, ovoz + sintez musiqa).
- `article.py` — Telegram Article HTML (`{{prev:POST_ID|zaxira}}` oldingi dars havolasi).
- `build_all.py` — audio yig‘ish, kartochka va video.
- `asr.py` — arabcha talaffuzni Whisper bilan tekshirish.

Rasmlar: `/api/media/images/edit` (gpt-image-2, qahramon namunasi bilan). Ovoz: `/api/media/audio/generate` (Umidjon — o‘zbekcha, Sultan — arabcha).
