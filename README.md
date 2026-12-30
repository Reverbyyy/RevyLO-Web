# RevyLO-Web

Landing page for REVERB — a single-window Counter-Strike 2 loader.

Static site, no build step. Serve the folder root:

```bash
python -m http.server 8123
# http://127.0.0.1:8123/index.html
```

- `index.html` — whole page, inline CSS/JS (tear-paper WebGL hero, logo marquee, features, pricing, footer)
- `assets/fonts` — Anton, Manrope variable, Stratum2 Mono
- `assets/media` — torn-paper art, generated posters, partner marks and badges
- `assets/Icon.ico` — REVERB tab icon (same icon the WPF loader ships with)

Download buttons point at the latest GitHub release asset:

```
https://github.com/Reverbyyy/RevyLO-Web/releases/latest/download/ReverbLoader.exe
```
