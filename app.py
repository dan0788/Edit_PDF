"""Servidor web FastAPI para PDF Text Studio — Editor visual de textos en PDF."""

from __future__ import annotations

import argparse
import atexit
import json
import re
import shutil
import tempfile
import threading
import time
import urllib.parse
import uuid
import webbrowser
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from pdf_engine import (
    apply_edits_to_pdf_bytes,
    export_as_json,
    export_as_txt,
    extract_document,
    render_bytes_page_png,
    render_page_png,
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
TEMP_ROOT = Path(tempfile.mkdtemp(prefix="pdf_text_studio_"))

# Almacenamiento en memoria de sesiones activas: doc_id -> info
SESSIONS: dict[str, dict[str, Any]] = {}
SESSIONS_LOCK = threading.Lock()
MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024  # 100 MB


def _cleanup_temp_root() -> None:
    shutil.rmtree(TEMP_ROOT, ignore_errors=True)


atexit.register(_cleanup_temp_root)

app = FastAPI(title="PDF Text Studio", version="1.0.0")


class ExportPayload(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)
    dpi: int = Field(default=150, ge=72, le=300)


class ReextractPayload(BaseModel):
    granularity: str = Field(default="line")


def _safe_filename(name: str) -> str:
    clean = Path(name or "documento.pdf").name
    clean = re.sub(r'[\\/:*?"<>|\r\n]+', "_", clean).strip()
    return clean or "documento.pdf"


def _content_disposition(filename: str) -> str:
    ascii_fallback = filename.encode("ascii", "ignore").decode("ascii") or "documento_editado"
    ascii_fallback = re.sub(r'["\\]', "_", ascii_fallback)
    utf8_quoted = urllib.parse.quote(filename, safe="")
    return f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{utf8_quoted}'


def _get_session(doc_id: str) -> dict[str, Any]:
    with SESSIONS_LOCK:
        session = SESSIONS.get(doc_id)
    if not session:
        raise HTTPException(status_code=404, detail="Documento no encontrado o sesión expirada.")
    pdf_path = Path(session["path"])
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="El archivo PDF temporal ya no está disponible.")
    session["last_access"] = time.time()
    return session


@app.get("/")
async def index() -> FileResponse:
    index_path = STATIC_DIR / "index.html"
    if not index_path.is_file():
        raise HTTPException(status_code=500, detail="Interfaz no encontrada.")
    return FileResponse(str(index_path))


@app.get("/api/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/upload")
async def upload_pdf(
    file: UploadFile = File(...),
    granularity: str = Form("line"),
) -> dict[str, Any]:
    filename = _safe_filename(file.filename or "documento.pdf")
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Solo se admiten archivos con extensión .pdf.")

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="El archivo está vacío.")
    if len(data) > MAX_FILE_SIZE_BYTES:
        raise HTTPException(status_code=413, detail="El archivo supera el límite máximo de 100 MB.")
    if not data.lstrip()[:5].startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="El archivo no parece ser un PDF válido.")

    doc_id = uuid.uuid4().hex
    pdf_path = TEMP_ROOT / f"{doc_id}.pdf"
    pdf_path.write_bytes(data)

    try:
        extracted = extract_document(pdf_path, granularity=granularity)
    except Exception as exc:
        pdf_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"No se pudo leer el PDF: {exc}") from exc

    with SESSIONS_LOCK:
        SESSIONS[doc_id] = {
            "id": doc_id,
            "filename": filename,
            "path": str(pdf_path),
            "page_count": extracted["page_count"],
            "created_at": time.time(),
            "last_access": time.time(),
        }

    return {
        "doc_id": doc_id,
        "filename": filename,
        **extracted,
    }


@app.post("/api/documents/{doc_id}/reextract")
async def reextract_pdf(doc_id: str, payload: ReextractPayload) -> dict[str, Any]:
    session = _get_session(doc_id)
    try:
        extracted = extract_document(session["path"], granularity=payload.granularity)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Error al analizar el PDF: {exc}") from exc
    return {
        "doc_id": doc_id,
        "filename": session["filename"],
        **extracted,
    }


@app.get("/api/documents/{doc_id}/pages/{page_idx}/image")
async def get_page_image(
    doc_id: str,
    page_idx: int,
    dpi: int = Query(default=150, ge=72, le=300),
) -> Response:
    session = _get_session(doc_id)
    try:
        png_bytes = render_page_png(session["path"], page_idx, dpi=dpi)
    except IndexError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"No se pudo renderizar la página: {exc}") from exc

    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=300"},
    )


@app.post("/api/documents/{doc_id}/pages/{page_idx}/preview")
async def preview_edited_page(doc_id: str, page_idx: int, payload: ExportPayload) -> Response:
    session = _get_session(doc_id)
    try:
        # Solo aplicar ediciones de la página solicitada para que la vista previa sea instantánea
        page_items = [it for it in payload.items if int(it.get("page", -1)) == page_idx]
        pdf_bytes = apply_edits_to_pdf_bytes(session["path"], page_items)
        png_bytes = render_bytes_page_png(pdf_bytes, page_idx, dpi=payload.dpi)
    except IndexError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Error generando vista previa: {exc}") from exc

    return Response(content=png_bytes, media_type="image/png", headers={"Cache-Control": "no-store"})


@app.post("/api/documents/{doc_id}/export/pdf")
async def export_pdf(doc_id: str, payload: ExportPayload) -> Response:
    session = _get_session(doc_id)
    try:
        pdf_bytes = apply_edits_to_pdf_bytes(session["path"], payload.items)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Error al exportar el PDF: {exc}") from exc

    stem = Path(session["filename"]).stem
    out_name = f"{stem}_editado.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": _content_disposition(out_name)},
    )


@app.post("/api/documents/{doc_id}/export/txt")
async def export_txt(doc_id: str, payload: ExportPayload) -> Response:
    session = _get_session(doc_id)
    txt = export_as_txt(payload.items, session["page_count"])
    stem = Path(session["filename"]).stem
    out_name = f"{stem}_textos.txt"
    return Response(
        content=txt.encode("utf-8"),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": _content_disposition(out_name)},
    )


@app.post("/api/documents/{doc_id}/export/json")
async def export_json(doc_id: str, payload: ExportPayload) -> Response:
    session = _get_session(doc_id)
    data = export_as_json(session["filename"], session["page_count"], payload.items)
    stem = Path(session["filename"]).stem
    out_name = f"{stem}_textos.json"
    body = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
    return Response(
        content=body,
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": _content_disposition(out_name)},
    )


@app.delete("/api/documents/{doc_id}")
async def delete_document(doc_id: str) -> dict[str, bool]:
    with SESSIONS_LOCK:
        session = SESSIONS.pop(doc_id, None)
    if session:
        Path(session["path"]).unlink(missing_ok=True)
    return {"deleted": True}


if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static_legacy")
    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static_root")


def main() -> None:
    parser = argparse.ArgumentParser(description="PDF Text Studio — Editor visual de textos en PDF")
    parser.add_argument("--host", default="127.0.0.1", help="Dirección de escucha (por defecto 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Puerto HTTP (por defecto 8000)")
    parser.add_argument("--no-browser", action="store_true", help="No abrir automáticamente el navegador")
    args = parser.parse_args()

    url = f"http://{args.host}:{args.port}"
    if not args.no_browser:
        threading.Timer(1.2, lambda: webbrowser.open(url)).start()

    import uvicorn

    print(f"\n  PDF Text Studio listo en: {url}\n  Pulsa Ctrl+C para detener el servidor.\n")
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
