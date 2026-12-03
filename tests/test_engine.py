"""Pruebas integrales del motor PDF y de la API FastAPI."""

from __future__ import annotations

import json
from pathlib import Path

import pymupdf as fitz
from fastapi.testclient import TestClient

from app import app
from pdf_engine import apply_edits_to_pdf_bytes, export_as_json, export_as_txt, extract_document


def _create_sample_pdf(path: Path) -> Path:
    """Genera un PDF multipágina de prueba con fondo de color, columnas y texto en español."""
    doc = fitz.open()

    # Página 1
    p1 = doc.new_page(width=595, height=842)
    # Encabezado con rectángulo de color azul oscuro
    p1.draw_rect(fitz.Rect(40, 35, 555, 85), color=(0.1, 0.2, 0.4), fill=(0.1, 0.2, 0.4))
    p1.insert_text(fitz.Point(55, 67), "Informe Anual 2025", fontsize=20, fontname="hebo", color=(1, 1, 1))

    # Dos columnas en la misma altura (debe separarse en modo 'line')
    p1.insert_text(fitz.Point(55, 130), "Cliente: Empresa Alpha", fontsize=12, fontname="helv", color=(0, 0, 0))
    p1.insert_text(fitz.Point(360, 130), "Total: 1500 EUR", fontsize=12, fontname="hebo", color=(0.1, 0.4, 0.1))

    # Párrafo normal y texto a eliminar
    p1.insert_text(fitz.Point(55, 180), "Estado del documento: Borrador inicial", fontsize=11, fontname="helv", color=(0.2, 0.2, 0.2))
    p1.insert_text(fitz.Point(55, 210), "Texto temporal para borrar", fontsize=11, fontname="heit", color=(0.5, 0, 0))

    # Página 2
    p2 = doc.new_page(width=595, height=842)
    p2.insert_text(fitz.Point(55, 70), "Segunda pagina de resumen", fontsize=16, fontname="tiro", color=(0, 0, 0))
    p2.insert_text(fitz.Point(55, 110), "Notas finales sin cambios.", fontsize=11, fontname="helv", color=(0, 0, 0))

    doc.save(str(path))
    doc.close()
    return path


def test_extract_edit_and_export_engine(tmp_path: Path) -> None:
    pdf_path = _create_sample_pdf(tmp_path / "muestra.pdf")

    # 1. Extraer en modo línea
    extracted = extract_document(pdf_path, granularity="line")
    assert extracted["page_count"] == 2
    p1_items = extracted["pages"][0]["items"]
    p1_texts = [it["text"] for it in p1_items]

    assert any("Informe Anual 2025" in t for t in p1_texts)
    assert any("Cliente: Empresa Alpha" in t for t in p1_texts)
    assert any("Total: 1500 EUR" in t for t in p1_texts)
    assert any("Texto temporal para borrar" in t for t in p1_texts)

    # Verificar que las dos columnas en y=130 se detectaron como elementos distintos
    client_item = next(it for it in p1_items if "Cliente:" in it["text"])
    total_item = next(it for it in p1_items if "Total:" in it["text"])
    assert client_item["id"] != total_item["id"]
    assert total_item["bold"] is True

    # 2. Preparar ediciones: editar con acentos/ñ, eliminar un texto y añadir uno nuevo
    all_items = [it for p in extracted["pages"] for it in p["items"]]

    title_item = next(it for it in all_items if "Informe Anual 2025" in it["text"])
    title_item["text"] = "Informe España 2026 — Edición Final"
    title_item["modified"] = True

    delete_item = next(it for it in all_items if "Texto temporal para borrar" in it["text"])
    delete_item["deleted"] = True
    delete_item["modified"] = True

    all_items.append(
        {
            "id": "new_1",
            "page": 1,
            "text": "Aprobado por Dirección Técnica",
            "original_text": "",
            "bbox": [55, 150, 320, 175],
            "original_bbox": [55, 150, 320, 175],
            "font_family": "sans",
            "font_size": 12,
            "color": "#003366",
            "bold": True,
            "italic": False,
            "align": "left",
            "bg_mode": "transparent",
            "bg_color": "#ffffff",
            "is_new": True,
            "deleted": False,
            "modified": True,
        }
    )

    # 3. Exportar PDF y verificar contenido real reabriendo con PyMuPDF
    out_bytes = apply_edits_to_pdf_bytes(pdf_path, all_items)
    assert out_bytes.startswith(b"%PDF-")

    out_doc = fitz.open(stream=out_bytes, filetype="pdf")
    try:
        assert len(out_doc) == 2
        p1_out = out_doc[0].get_text("text")
        p2_out = out_doc[1].get_text("text")

        assert "Informe España 2026" in p1_out
        assert "Informe Anual 2025" not in p1_out
        assert "Texto temporal para borrar" not in p1_out
        assert "Cliente: Empresa Alpha" in p1_out  # Texto intacto conservado

        assert "Aprobado por Dirección Técnica" in p2_out
        assert "Notas finales sin cambios." in p2_out
    finally:
        out_doc.close()

    # 4. Verificar exportación TXT y JSON
    txt = export_as_txt(all_items, extracted["page_count"])
    assert "Informe España 2026" in txt
    assert "Texto temporal para borrar" not in txt
    assert "Aprobado por Dirección Técnica" in txt

    json_data = export_as_json("muestra.pdf", extracted["page_count"], all_items)
    assert json_data["page_count"] == 2
    assert len(json_data["pages"]) == 2


def test_api_end_to_end(tmp_path: Path) -> None:
    pdf_path = _create_sample_pdf(tmp_path / "contrato_prueba.pdf")
    client = TestClient(app)

    assert client.get("/api/health").status_code == 200
    assert client.get("/").status_code == 200

    # Subir PDF
    with pdf_path.open("rb") as f:
        res = client.post(
            "/api/upload",
            files={"file": ("contrato_prueba.pdf", f, "application/pdf")},
            data={"granularity": "line"},
        )
    assert res.status_code == 200
    payload = res.json()
    doc_id = payload["doc_id"]
    assert payload["page_count"] == 2
    assert payload["total_items"] >= 6

    # Renderizar imagen de página original
    img_res = client.get(f"/api/documents/{doc_id}/pages/0/image?dpi=100")
    assert img_res.status_code == 200
    assert img_res.headers["content-type"] == "image/png"
    assert img_res.content.startswith(b"\x89PNG")

    # Re-extraer en modo bloque
    re_res = client.post(f"/api/documents/{doc_id}/reextract", json={"granularity": "block"})
    assert re_res.status_code == 200
    assert re_res.json()["granularity"] == "block"

    # Editar un texto y generar vista previa real + exportar PDF/TXT/JSON
    items = [it for p in payload["pages"] for it in p["items"]]
    target = next(it for it in items if "Borrador inicial" in it["text"])
    target["text"] = "Estado del documento: Versión definitiva"
    target["modified"] = True

    prev_res = client.post(f"/api/documents/{doc_id}/pages/0/preview", json={"items": items, "dpi": 100})
    assert prev_res.status_code == 200
    assert prev_res.content.startswith(b"\x89PNG")

    pdf_res = client.post(f"/api/documents/{doc_id}/export/pdf", json={"items": items})
    assert pdf_res.status_code == 200
    assert pdf_res.headers["content-type"] == "application/pdf"
    exported_doc = fitz.open(stream=pdf_res.content, filetype="pdf")
    try:
        assert "Versión definitiva" in exported_doc[0].get_text("text")
        assert "Borrador inicial" not in exported_doc[0].get_text("text")
    finally:
        exported_doc.close()

    txt_res = client.post(f"/api/documents/{doc_id}/export/txt", json={"items": items})
    assert txt_res.status_code == 200
    assert "Versión definitiva" in txt_res.text

    json_res = client.post(f"/api/documents/{doc_id}/export/json", json={"items": items})
    assert json_res.status_code == 200
    parsed = json.loads(json_res.text)
    assert parsed["source_file"] == "contrato_prueba.pdf"

    # Limpieza de sesión
    del_res = client.delete(f"/api/documents/{doc_id}")
    assert del_res.status_code == 200
