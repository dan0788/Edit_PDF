"""Motor de extracción, renderizado, edición y exportación de texto en PDF con PyMuPDF."""

from __future__ import annotations

import math
import os
import statistics
from pathlib import Path
from typing import Any

import pymupdf as fitz  # PyMuPDF


# Mapeo de fuentes TrueType del sistema (Windows / Linux) con soporte completo UTF-8 (acentos, ñ, €, etc.)
_FONT_CANDIDATES: dict[tuple[str, bool, bool], list[str]] = {
    ("sans", False, False): [
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\calibri.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ],
    ("sans", True, False): [
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\calibrib.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ],
    ("sans", False, True): [
        r"C:\Windows\Fonts\segoeuii.ttf",
        r"C:\Windows\Fonts\ariali.ttf",
        r"C:\Windows\Fonts\calibrii.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf",
    ],
    ("sans", True, True): [
        r"C:\Windows\Fonts\segoeuiz.ttf",
        r"C:\Windows\Fonts\arialbi.ttf",
        r"C:\Windows\Fonts\calibriz.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-BoldOblique.ttf",
    ],
    ("serif", False, False): [
        r"C:\Windows\Fonts\times.ttf",
        r"C:\Windows\Fonts\georgia.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    ],
    ("serif", True, False): [
        r"C:\Windows\Fonts\timesbd.ttf",
        r"C:\Windows\Fonts\georgiab.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    ],
    ("serif", False, True): [
        r"C:\Windows\Fonts\timesi.ttf",
        r"C:\Windows\Fonts\georgiai.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf",
    ],
    ("serif", True, True): [
        r"C:\Windows\Fonts\timesbi.ttf",
        r"C:\Windows\Fonts\georgiaz.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-BoldItalic.ttf",
    ],
    ("mono", False, False): [
        r"C:\Windows\Fonts\cour.ttf",
        r"C:\Windows\Fonts\consola.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    ],
    ("mono", True, False): [
        r"C:\Windows\Fonts\courbd.ttf",
        r"C:\Windows\Fonts\consolab.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    ],
    ("mono", False, True): [
        r"C:\Windows\Fonts\couri.ttf",
        r"C:\Windows\Fonts\consolai.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Oblique.ttf",
    ],
    ("mono", True, True): [
        r"C:\Windows\Fonts\courbi.ttf",
        r"C:\Windows\Fonts\consolaz.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-BoldOblique.ttf",
    ],
}

_BASE14_FALLBACK: dict[tuple[str, bool, bool], str] = {
    ("sans", False, False): "helv",
    ("sans", True, False): "hebo",
    ("sans", False, True): "heit",
    ("sans", True, True): "hebi",
    ("serif", False, False): "tiro",
    ("serif", True, False): "tibo",
    ("serif", False, True): "tiit",
    ("serif", True, True): "tibi",
    ("mono", False, False): "cour",
    ("mono", True, False): "cobo",
    ("mono", False, True): "coit",
    ("mono", True, True): "cobi",
}

_ALIGN_MAP: dict[str, int] = {
    "left": fitz.TEXT_ALIGN_LEFT,
    "center": fitz.TEXT_ALIGN_CENTER,
    "right": fitz.TEXT_ALIGN_RIGHT,
    "justify": fitz.TEXT_ALIGN_JUSTIFY,
}

_FONT_CACHE: dict[tuple[str, bool, bool], tuple[str, str | None]] = {}


def resolve_font(family: str, bold: bool, italic: bool) -> tuple[str, str | None]:
    """Devuelve (fontname, fontfile_or_None) para el estilo solicitado."""
    fam = family if family in ("sans", "serif", "mono") else "sans"
    key = (fam, bool(bold), bool(italic))
    if key in _FONT_CACHE:
        return _FONT_CACHE[key]

    for candidate in _FONT_CANDIDATES.get(key, []):
        if os.path.isfile(candidate):
            tag = f"f_{fam}_{int(bold)}{int(italic)}"
            _FONT_CACHE[key] = (tag, candidate)
            return tag, candidate

    # Respaldo a fuente Base-14 incorporada en PDF
    fallback = _BASE14_FALLBACK[key]
    _FONT_CACHE[key] = (fallback, None)
    return fallback, None


def detect_font_family(font_name: str, flags: int = 0) -> str:
    """Detecta la familia tipográfica aproximada (sans, serif, mono) a partir del nombre y flags."""
    low = (font_name or "").lower()
    if (flags & 8) or any(k in low for k in ("mono", "cour", "consol", "code", "menlo", "fira")):
        return "mono"
    if (flags & 4) or any(k in low for k in ("times", "serif", "georgia", "garamond", "cambria", "palatino", "book", "minion", "tiro")):
        return "serif"
    return "sans"


def detect_bold_italic(font_name: str, flags: int = 0) -> tuple[bool, bool]:
    """Detecta negrita y cursiva a partir de flags de PyMuPDF y nombre de fuente."""
    low = (font_name or "").lower()
    bold = bool(flags & 16) or any(k in low for k in ("bold", "black", "heavy", "demi", "semibold", "extrabold", "medi", "hebo", "tibo", "cobo"))
    italic = bool(flags & 2) or any(k in low for k in ("italic", "oblique", "slant", "heit", "tiit", "coit", "hebi", "tibi", "cobi"))
    return bold, italic


def srgb_int_to_hex(color_int: int) -> str:
    """Convierte entero sRGB de PyMuPDF a cadena hexadecimal #rrggbb."""
    r = (color_int >> 16) & 0xFF
    g = (color_int >> 8) & 0xFF
    b = color_int & 0xFF
    return f"#{r:02x}{g:02x}{b:02x}"


def hex_to_rgb_float(hex_color: str) -> tuple[float, float, float]:
    """Convierte #rrggbb a tupla (r, g, b) en rango 0.0 - 1.0."""
    s = (hex_color or "#000000").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    if len(s) != 6:
        return (0.0, 0.0, 0.0)
    try:
        return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)
    except ValueError:
        return (0.0, 0.0, 0.0)


def _direction_to_rotation(direction: tuple[float, float]) -> int:
    """Convierte el vector dirección de una línea PDF al ángulo de rotación discreto (0, 90, 180, 270)."""
    dx, dy = direction
    angle = math.degrees(math.atan2(-dy, dx))
    snapped = int(round(angle / 90.0) * 90) % 360
    return snapped


def _sample_background_color(pix: fitz.Pixmap, bbox: list[float], page_width: float, page_height: float) -> str:
    """Muestrea el color de fondo alrededor del borde exterior de una caja de texto."""
    if pix.width <= 2 or pix.height <= 2 or page_width <= 0 or page_height <= 0:
        return "#ffffff"

    sx = pix.width / page_width
    sy = pix.height / page_height

    x0 = max(0, min(pix.width - 1, int(bbox[0] * sx)))
    y0 = max(0, min(pix.height - 1, int(bbox[1] * sy)))
    x1 = max(0, min(pix.width - 1, int(bbox[2] * sx)))
    y1 = max(0, min(pix.height - 1, int(bbox[3] * sy)))

    pad = 2
    samples_r: list[int] = []
    samples_g: list[int] = []
    samples_b: list[int] = []

    top_y = max(0, y0 - pad)
    bot_y = min(pix.height - 1, y1 + pad)
    left_x = max(0, x0 - pad)
    right_x = min(pix.width - 1, x1 + pad)

    step_x = max(1, (x1 - x0) // 6)
    coords: list[tuple[int, int]] = []
    for px in range(x0, x1 + 1, step_x):
        coords.append((px, top_y))
        coords.append((px, bot_y))
    coords.append((left_x, (y0 + y1) // 2))
    coords.append((right_x, (y0 + y1) // 2))

    for px, py in coords:
        try:
            rgb = pix.pixel(px, py)
            samples_r.append(rgb[0])
            samples_g.append(rgb[1])
            samples_b.append(rgb[2])
        except Exception:
            continue

    if not samples_r:
        return "#ffffff"

    r = int(statistics.median(samples_r))
    g = int(statistics.median(samples_g))
    b = int(statistics.median(samples_b))
    return f"#{r:02x}{g:02x}{b:02x}"


def _build_item_from_spans(
    spans: list[dict[str, Any]],
    page_idx: int,
    item_idx: int,
    direction: tuple[float, float],
    pix: fitz.Pixmap,
    page_width: float,
    page_height: float,
    text_override: str | None = None,
    is_multiline: bool = False,
) -> dict[str, Any] | None:
    """Construye un diccionario normalizado de elemento de texto a partir de uno o varios spans."""
    non_empty = [s for s in spans if s.get("text", "")]
    if not non_empty:
        return None

    full_text = text_override if text_override is not None else "".join(s["text"] for s in non_empty)
    full_text = full_text.replace("\xa0", " ")
    if not full_text.strip():
        return None

    # Elegir span dominante por cantidad de caracteres visibles
    dominant = max(non_empty, key=lambda s: len(s.get("text", "").strip()))

    x0 = min(s["bbox"][0] for s in non_empty)
    y0 = min(s["bbox"][1] for s in non_empty)
    x1 = max(s["bbox"][2] for s in non_empty)
    y1 = max(s["bbox"][3] for s in non_empty)
    bbox = [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]

    first_origin = non_empty[0].get("origin", (x0, y1))
    origin = [round(float(first_origin[0]), 2), round(float(first_origin[1]), 2)]

    font_name = str(dominant.get("font", "Helvetica"))
    flags = int(dominant.get("flags", 0))
    font_size = round(float(dominant.get("size", 11.0)), 1)
    color_hex = srgb_int_to_hex(int(dominant.get("color", 0)))
    bold, italic = detect_bold_italic(font_name, flags)
    font_family = detect_font_family(font_name, flags)
    bg_color = _sample_background_color(pix, bbox, page_width, page_height)
    rotation = _direction_to_rotation(direction)

    return {
        "id": f"p{page_idx}_i{item_idx}",
        "page": page_idx,
        "text": full_text,
        "original_text": full_text,
        "bbox": bbox,
        "original_bbox": list(bbox),
        "origin": origin,
        "font": font_name,
        "font_family": font_family,
        "font_size": font_size,
        "color": color_hex,
        "bold": bold,
        "italic": italic,
        "align": "left",
        "bg_color": bg_color,
        "bg_mode": "transparent",
        "rotation": rotation,
        "is_multiline": is_multiline,
        "is_new": False,
        "deleted": False,
        "modified": False,
    }


def extract_document(pdf_path: str | Path, granularity: str = "line") -> dict[str, Any]:
    """Extrae metadatos, páginas y todos los textos del PDF con su posición y estilo.

    Args:
        pdf_path: Ruta al archivo PDF.
        granularity: 'line' (por línea, recomendado), 'block' (por párrafo) o 'span' (por fragmento).
    """
    mode = granularity if granularity in ("line", "block", "span") else "line"
    doc = fitz.open(str(pdf_path))
    try:
        pages_data: list[dict[str, Any]] = []
        total_items = 0

        for page_idx, page in enumerate(doc):
            rect = page.rect
            pw = round(float(rect.width), 2)
            ph = round(float(rect.height), 2)

            # Pixmap ligero para muestrear color de fondo alrededor de cada texto
            pix = page.get_pixmap(dpi=72, alpha=False)
            text_dict = page.get_text("dict", flags=fitz.TEXTFLAGS_TEXT)

            items: list[dict[str, Any]] = []
            item_idx = 0

            for block in text_dict.get("blocks", []):
                if block.get("type") != 0:  # Solo bloques de texto
                    continue

                lines = block.get("lines", [])
                if not lines:
                    continue

                if mode == "block":
                    all_spans: list[dict[str, Any]] = []
                    line_texts: list[str] = []
                    for ln in lines:
                        ln_spans = [s for s in ln.get("spans", []) if s.get("text", "")]
                        if ln_spans:
                            all_spans.extend(ln_spans)
                            line_texts.append("".join(s["text"] for s in ln_spans))
                    combined = "\n".join(line_texts).strip()
                    if all_spans and combined:
                        first_dir = tuple(lines[0].get("dir", (1.0, 0.0)))
                        item = _build_item_from_spans(
                            all_spans,
                            page_idx,
                            item_idx,
                            first_dir,
                            pix,
                            pw,
                            ph,
                            text_override=combined,
                            is_multiline=len(line_texts) > 1,
                        )
                        if item:
                            items.append(item)
                            item_idx += 1

                elif mode == "span":
                    for ln in lines:
                        direction = tuple(ln.get("dir", (1.0, 0.0)))
                        for span in ln.get("spans", []):
                            if not span.get("text", "").strip():
                                continue
                            item = _build_item_from_spans(
                                [span], page_idx, item_idx, direction, pix, pw, ph
                            )
                            if item:
                                items.append(item)
                                item_idx += 1

                else:  # mode == "line" (agrupación inteligente por línea con división en huecos grandes de columnas)
                    for ln in lines:
                        direction = tuple(ln.get("dir", (1.0, 0.0)))
                        raw_spans = [s for s in ln.get("spans", []) if s.get("text", "")]
                        if not raw_spans:
                            continue

                        # Dividir en grupos si hay un hueco horizontal grande (ej. tablas o columnas)
                        groups: list[list[dict[str, Any]]] = []
                        current_group: list[dict[str, Any]] = []

                        for span in raw_spans:
                            if not current_group:
                                if span["text"].strip():
                                    current_group.append(span)
                                continue

                            prev = current_group[-1]
                            gap_threshold = max(float(prev.get("size", 10.0)) * 2.0, 20.0)
                            # Solo medir hueco horizontal si la línea es horizontal
                            is_horizontal = abs(direction[0]) >= abs(direction[1])
                            gap = (span["bbox"][0] - prev["bbox"][2]) if is_horizontal else 0.0

                            if gap > gap_threshold and span["text"].strip():
                                groups.append(current_group)
                                current_group = [span]
                            else:
                                current_group.append(span)

                        if current_group:
                            groups.append(current_group)

                        for grp in groups:
                            # Limpiar espacios de cola extremos preservando espacios internos
                            item = _build_item_from_spans(
                                grp, page_idx, item_idx, direction, pix, pw, ph
                            )
                            if item:
                                items.append(item)
                                item_idx += 1

            # Ordenar visualmente de arriba a abajo, izquierda a derecha
            items.sort(key=lambda it: (round(it["bbox"][1] / 4.0), it["bbox"][0]))
            for idx, it in enumerate(items):
                it["id"] = f"p{page_idx}_i{idx}"

            total_items += len(items)
            pages_data.append(
                {
                    "page": page_idx,
                    "width": pw,
                    "height": ph,
                    "items": items,
                    "has_text": len(items) > 0,
                }
            )

        return {
            "page_count": len(doc),
            "granularity": mode,
            "total_items": total_items,
            "metadata": {
                "title": doc.metadata.get("title") or "",
                "author": doc.metadata.get("author") or "",
            },
            "pages": pages_data,
        }
    finally:
        doc.close()


def render_page_png(pdf_path: str | Path, page_idx: int, dpi: int = 150) -> bytes:
    """Renderiza una página de un archivo PDF a imagen PNG."""
    doc = fitz.open(str(pdf_path))
    try:
        if page_idx < 0 or page_idx >= len(doc):
            raise IndexError(f"Página {page_idx} fuera de rango (0..{len(doc) - 1})")
        page = doc[page_idx]
        pix = page.get_pixmap(dpi=dpi, alpha=False)
        return pix.tobytes("png")
    finally:
        doc.close()


def render_bytes_page_png(pdf_bytes: bytes, page_idx: int, dpi: int = 150) -> bytes:
    """Renderiza una página a PNG desde un PDF en memoria (útil para vista previa real)."""
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        if page_idx < 0 or page_idx >= len(doc):
            raise IndexError(f"Página {page_idx} fuera de rango")
        page = doc[page_idx]
        pix = page.get_pixmap(dpi=dpi, alpha=False)
        return pix.tobytes("png")
    finally:
        doc.close()


def _measure_text_width(text: str, font_size: float, fontname: str, fontfile: str | None) -> float:
    """Calcula el ancho en puntos de una línea de texto."""
    try:
        if fontfile:
            font_obj = fitz.Font(fontfile=fontfile)
            return float(font_obj.text_length(text, fontsize=font_size))
        return float(fitz.get_text_length(text, fontname=fontname, fontsize=font_size))
    except Exception:
        return len(text) * font_size * 0.55


def _insert_text_smart(
    page: fitz.Page,
    item: dict[str, Any],
    registered_fonts: set[str],
) -> None:
    """Inserta texto editado o nuevo en la página respetando estilo, UTF-8 y evitando recortes."""
    text = str(item.get("text", ""))
    if not text.strip():
        return

    family = str(item.get("font_family", "sans"))
    bold = bool(item.get("bold", False))
    italic = bool(item.get("italic", False))
    font_size = max(4.0, min(144.0, float(item.get("font_size", 11.0))))
    color = hex_to_rgb_float(str(item.get("color", "#000000")))
    align_key = str(item.get("align", "left"))
    align = _ALIGN_MAP.get(align_key, fitz.TEXT_ALIGN_LEFT)
    rotation = int(item.get("rotation", 0)) % 360
    if rotation not in (0, 90, 180, 270):
        rotation = 0

    fontname, fontfile = resolve_font(family, bold, italic)
    if fontfile and fontname not in registered_fonts:
        page.insert_font(fontname=fontname, fontfile=fontfile)
        registered_fonts.add(fontname)

    bbox = item.get("bbox", [50.0, 50.0, 250.0, 70.0])
    x0, y0, x1, y1 = [float(v) for v in bbox]
    page_w = float(page.rect.width)
    page_h = float(page.rect.height)

    is_multiline = "\n" in text
    available_right = max(x1, page_w - 16.0)
    text_width = _measure_text_width(text, font_size, fontname, fontfile) if not is_multiline else 0.0

    # Caso 1: Texto horizontal de una sola línea alineado a la izquierda -> inserción precisa en línea base
    if (
        not is_multiline
        and align_key == "left"
        and rotation == 0
        and (x0 + text_width) <= available_right
    ):
        origin = item.get("origin")
        orig_bbox = item.get("original_bbox")
        if origin and orig_bbox and abs(y0 - float(orig_bbox[1])) < 0.5 and abs(y1 - float(orig_bbox[3])) < 0.5:
            baseline_y = float(origin[1])
        else:
            baseline_y = y0 + font_size * 0.85
            if y1 > y0:
                baseline_y = min(baseline_y, y1 - max(1.0, (y1 - y0) * 0.12))

        page.insert_text(
            fitz.Point(x0, baseline_y),
            text,
            fontname=fontname,
            fontsize=font_size,
            color=color,
            rotate=rotation,
        )
        return

    # Caso 2: Texto multilínea, centrado/derecha, rotado o muy largo -> insert_textbox con ajuste inteligente
    box_w = max(x1 - x0, 24.0)
    if not is_multiline and align_key == "left":
        box_w = max(box_w, min(text_width + 6.0, max(24.0, page_w - x0 - 14.0)))

    num_lines = max(1, text.count("\n") + 1)
    min_h = max(y1 - y0, font_size * 1.45 * num_lines)
    rect = fitz.Rect(
        max(4.0, x0),
        max(4.0, y0 - 1.0),
        min(page_w - 4.0, x0 + box_w + 2.0),
        min(page_h - 4.0, y0 + min_h + 4.0),
    )

    # Si no cabe en el rectángulo inicial, expandir suavemente o reducir ligeramente el tamaño para evitar pérdida de texto
    curr_size = font_size
    for attempt in range(10):
        rc = page.insert_textbox(
            rect,
            text,
            fontname=fontname,
            fontsize=curr_size,
            color=color,
            align=align,
            rotate=rotation,
        )
        if rc >= 0:
            return

        # Primero intentamos ampliar un poco el alto del cuadro si hay espacio en la página
        if attempt < 4 and rect.y1 + curr_size * 1.3 <= page_h - 6.0:
            rect = fitz.Rect(rect.x0, rect.y0, rect.x1, rect.y1 + curr_size * 1.35)
        else:
            curr_size = max(5.0, round(curr_size * 0.9, 1))

    # Último recurso: insertar en la línea base para garantizar que el texto nunca se pierda
    page.insert_text(
        fitz.Point(rect.x0, rect.y0 + curr_size * 0.85),
        text.replace("\n", " "),
        fontname=fontname,
        fontsize=curr_size,
        color=color,
        rotate=rotation,
    )


def apply_edits_to_pdf_bytes(pdf_path: str | Path, items: list[dict[str, Any]]) -> bytes:
    """Aplica todas las ediciones, eliminaciones y nuevos textos al PDF y devuelve los bytes resultantes."""
    doc = fitz.open(str(pdf_path))
    try:
        # Agrupar elementos relevantes por página
        by_page: dict[int, list[dict[str, Any]]] = {}
        for item in items:
            is_new = bool(item.get("is_new", False))
            deleted = bool(item.get("deleted", False))
            modified = bool(item.get("modified", False))

            if not (is_new or deleted or modified):
                continue

            page_idx = int(item.get("page", 0))
            if 0 <= page_idx < len(doc):
                by_page.setdefault(page_idx, []).append(item)

        redact_img_none = getattr(fitz, "PDF_REDACT_IMAGE_NONE", 0)
        redact_art_none = getattr(fitz, "PDF_REDACT_LINE_ART_NONE", 0)

        for page_idx, page_items in by_page.items():
            page = doc[page_idx]
            has_redactions = False

            # Fase 1: Eliminar texto original de los elementos modificados o borrados
            for item in page_items:
                if item.get("is_new"):
                    continue
                orig_bbox = item.get("original_bbox") or item.get("bbox")
                if not orig_bbox or len(orig_bbox) != 4:
                    continue

                # Pequeño margen vertical sutil para eliminar completamente descendentes/ascendentes sin invadir otras líneas
                x0, y0, x1, y1 = [float(v) for v in orig_bbox]
                rect = fitz.Rect(x0 - 0.6, y0 - 0.4, x1 + 0.6, y1 + 0.4)

                bg_mode = str(item.get("bg_mode", "transparent"))
                if bg_mode == "solid":
                    fill_arg: Any = hex_to_rgb_float(str(item.get("bg_color", "#ffffff")))
                else:
                    # fill=False borra los glifos del PDF sin tapar fondos, imágenes ni líneas de tablas
                    fill_arg = False

                page.add_redact_annot(rect, fill=fill_arg)
                has_redactions = True

            if has_redactions:
                try:
                    page.apply_redactions(images=redact_img_none, graphics=redact_art_none)
                except TypeError:
                    page.apply_redactions(images=redact_img_none)

            # Fase 2: Insertar texto nuevo o editado
            registered_fonts: set[str] = set()
            for item in page_items:
                if item.get("deleted"):
                    continue
                _insert_text_smart(page, item, registered_fonts)

        # Subconjuntar fuentes TrueType incrustadas para que el archivo exportado sea ligero
        try:
            doc.subset_fonts()
        except Exception:
            pass

        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def export_as_txt(items: list[dict[str, Any]], page_count: int) -> str:
    """Exporta todo el texto (incluyendo ediciones y nuevos textos) en formato texto plano."""
    by_page: dict[int, list[dict[str, Any]]] = {p: [] for p in range(page_count)}
    for item in items:
        if item.get("deleted"):
            continue
        p = int(item.get("page", 0))
        by_page.setdefault(p, []).append(item)

    sections: list[str] = []
    for p in range(page_count):
        page_items = sorted(
            by_page.get(p, []),
            key=lambda it: (round(float(it.get("bbox", [0, 0, 0, 0])[1]) / 4.0), float(it.get("bbox", [0, 0, 0, 0])[0])),
        )
        lines = [str(it.get("text", "")).strip() for it in page_items if str(it.get("text", "")).strip()]
        header = f"=== Página {p + 1} ==="
        body = "\n".join(lines) if lines else "(Sin texto)"
        sections.append(f"{header}\n{body}")

    return "\n\n".join(sections) + "\n"


def export_as_json(
    filename: str,
    page_count: int,
    items: list[dict[str, Any]],
) -> dict[str, Any]:
    """Exporta la estructura completa de textos editados y metadatos en JSON."""
    pages: list[dict[str, Any]] = []
    for p in range(page_count):
        page_items = [it for it in items if int(it.get("page", 0)) == p and not it.get("deleted")]
        page_items.sort(
            key=lambda it: (round(float(it.get("bbox", [0, 0, 0, 0])[1]) / 4.0), float(it.get("bbox", [0, 0, 0, 0])[0]))
        )
        pages.append(
            {
                "page": p + 1,
                "texts": [
                    {
                        "id": it.get("id"),
                        "text": it.get("text"),
                        "original_text": it.get("original_text", ""),
                        "modified": bool(it.get("modified", False)),
                        "is_new": bool(it.get("is_new", False)),
                        "bbox": it.get("bbox"),
                        "font_family": it.get("font_family"),
                        "font_size": it.get("font_size"),
                        "color": it.get("color"),
                        "bold": bool(it.get("bold", False)),
                        "italic": bool(it.get("italic", False)),
                    }
                    for it in page_items
                ],
            }
        )

    return {
        "source_file": filename,
        "page_count": page_count,
        "pages": pages,
    }
