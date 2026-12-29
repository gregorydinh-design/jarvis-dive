# Voix hors ligne

Fichiers tiers, non modifiés, issus de [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr) (révision `c2e03f2`, 29 décembre 2026), licence Apache 2.0 (`LICENSE-tinyasr.txt`) :

- `tinyasr.wasm` : moteur de reconnaissance (WebAssembly SIMD, un seul fil).
- `fr-de.tzf.gz` : modèle français / allemand. Entraîné surtout sur YODAS v3 (ESPnet, CC BY 3.0).
- `silero_vad.onnx.gz` : détection de parole [Silero VAD](https://github.com/snakers4/silero-vad) (MIT).

Pour mettre à jour un fichier, changer aussi sa taille et son empreinte dans `assistant/voice.js`, ainsi que `VOICE_CACHE`.
