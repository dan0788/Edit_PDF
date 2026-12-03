# PDF Text Studio — Editor de Textos PDF

Aplicación web visual para abrir archivos PDF, detectar automáticamente todos los textos contenidos en cada página, editarlos directamente y exportar el documento actualizado.

Funciona en **dos modos automáticos**:
1. **Modo Navegador / Cloudflare Pages** (100% en el navegador con **PDF.js** + **pdf-lib**): sin servidor y 100% privado, tus archivos nunca salen de tu dispositivo.
2. **Modo Local con Python** (**FastAPI** + **PyMuPDF**): motor avanzado de redacción transparente y fuentes TrueType del sistema.

## Funcionalidades

- **Detección automática de textos**: identifica todos los textos con su posición exacta, tamaño, color, negrita/cursiva y color de fondo, con tres modos de agrupación (`Por líneas`, `Por párrafos` y `Por fragmentos`).
- **Edición visual interactiva**: haz clic sobre cualquier recuadro de texto en la página o búscalo en el panel lateral para modificar su contenido, tipografía, tamaño, color, alineación, posición o eliminarlo.
- **Añadir nuevos textos**: inserta nuevos cuadros de texto y arrástralos sobre la página.
- **Buscar y reemplazar**: reemplaza texto en la página actual o en todo el documento de una sola vez.
- **Deshacer / Rehacer** (`Ctrl+Z` / `Ctrl+Y`) y **Vista previa PDF** antes de descargar.
- **Exportación múltiple**:
  - **PDF editado** (`.pdf`) con soporte completo de caracteres en español (`á, é, í, ó, ú, ñ, ¿, ¡, €`).
  - **Texto plano** (`.txt`) organizado por páginas.
  - **JSON estructurado** (`.json`) con textos originales, editados y coordenadas.

## Cómo ejecutar en local

### Opción rápida (Windows)
Haz doble clic en **`iniciar.bat`**. Se abrirá automáticamente tu navegador en `http://127.0.0.1:8000`.

### Desde la terminal
```powershell
.\.venv\Scripts\python.exe app.py
```

## Despliegue en Cloudflare Pages

El directorio estático listo para Cloudflare Pages es `static/` (configurado en `wrangler.toml`):

```powershell
npx wrangler pages deploy static --project-name pdfstudio-web
```

## Ejecutar pruebas
```powershell
.\.venv\Scripts\python.exe -m pytest -v
```
