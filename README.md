# Botonera

Soundboard de audios. Web estática, sin dependencias.

## Local
    node server.js        # o: npm start
Abrir http://localhost:8000. Los audios nuevos en `sounds/` aparecen al recargar la página.

## Cargar audios
Copiá mp3/wav/ogg/m4a/flac a `sounds/`. Cada subcarpeta es una pestaña (ej. `sounds/memes/`, `sounds/musica/`).
También podés arrastrar audios a la ventana (quedan guardados solo en ese navegador).

## Uso
- Click o tecla (1-0, Q-P, A-L, Z-M) para reproducir. Espacio para parar todo. `/` para buscar.
- Click derecho o ✎ Editar + ⚙: nombre, color, tecla, volumen, loop, favorito.

## Deploy (estático)
    node build-manifest.js   # genera sounds.json
Subir la carpeta a Netlify, Vercel, GitHub Pages o Cloudflare Pages (no hace falta server.js).
