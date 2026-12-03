/* Motor PDF 100% en el navegador (PDF.js + pdf-lib) para Cloudflare Pages y uso sin servidor. */
(() => {
  "use strict";

  const state = {
    originalBytes: null,
    filename: "",
    pdfDocJs: null,
    pageCount: 0,
    renderCache: new Map(),
  };

  function ensureWorker() {
    if (window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "./vendor/pdf.worker.min.js";
    }
  }

  function rgbToHex(r, g, b) {
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return (
      "#" +
      [clamp(r), clamp(g), clamp(b)]
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("")
    );
  }

  function hexToRgbFloat(hex) {
    let s = String(hex || "#000000").trim().replace(/^#/, "");
    if (s.length === 3) s = s.split("").map((c) => c + c).join("");
    if (s.length !== 6) return { r: 0, g: 0, b: 0 };
    const n = parseInt(s, 16);
    if (Number.isNaN(n)) return { r: 0, g: 0, b: 0 };
    return {
      r: ((n >> 16) & 255) / 255,
      g: ((n >> 8) & 255) / 255,
      b: (n & 255) / 255,
    };
  }

  function median(values) {
    if (!values.length) return 255;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }

  function detectFontInfo(fontName, styleObj) {
    const raw = `${fontName || ""} ${(styleObj && styleObj.fontFamily) || ""}`.toLowerCase();
    let font_family = "sans";
    if (/mono|cour|consol|code|menlo|fira/.test(raw)) {
      font_family = "mono";
    } else if (/times|serif|georgia|garamond|cambria|palatino|minion/.test(raw) && !/sans-serif/.test(raw)) {
      font_family = "serif";
    }
    const bold = /bold|black|heavy|demi|semibold|extrabold|medi|hebo|tibo|cobo/.test(raw);
    const italic = /italic|oblique|slant|heit|tiit|coit|hebi|tibi|cobi/.test(raw);
    return { font_family, bold, italic };
  }

  function sampleColorsFromCanvas(ctx, cw, ch, bbox, pageW, pageH) {
    try {
      const sx = cw / pageW;
      const sy = ch / pageH;
      const x0 = Math.max(0, Math.min(cw - 1, Math.floor(bbox[0] * sx)));
      const y0 = Math.max(0, Math.min(ch - 1, Math.floor(bbox[1] * sy)));
      const x1 = Math.max(0, Math.min(cw - 1, Math.ceil(bbox[2] * sx)));
      const y1 = Math.max(0, Math.min(ch - 1, Math.ceil(bbox[3] * sy)));

      const pad = 2;
      const rx0 = Math.max(0, x0 - pad);
      const ry0 = Math.max(0, y0 - pad);
      const rw = Math.max(1, Math.min(cw - rx0, x1 - rx0 + pad + 1));
      const rh = Math.max(1, Math.min(ch - ry0, y1 - ry0 + pad + 1));

      const img = ctx.getImageData(rx0, ry0, rw, rh).data;
      const getPx = (lx, ly) => {
        const idx = (ly * rw + lx) * 4;
        return [img[idx], img[idx + 1], img[idx + 2]];
      };

      const bgR = [];
      const bgG = [];
      const bgB = [];
      const stepX = Math.max(1, Math.floor(rw / 8));
      for (let lx = 0; lx < rw; lx += stepX) {
        const top = getPx(lx, 0);
        const bot = getPx(lx, rh - 1);
        bgR.push(top[0], bot[0]);
        bgG.push(top[1], bot[1]);
        bgB.push(top[2], bot[2]);
      }
      const midY = Math.floor(rh / 2);
      const left = getPx(0, midY);
      const right = getPx(rw - 1, midY);
      bgR.push(left[0], right[0]);
      bgG.push(left[1], right[1]);
      bgB.push(left[2], right[2]);

      const mBgR = median(bgR);
      const mBgG = median(bgG);
      const mBgB = median(bgB);
      const bgColor = rgbToHex(mBgR, mBgG, mBgB);

      // Muestrear el color de tinta con mayor contraste respecto al fondo dentro del recuadro
      const fgSamples = [];
      const innerStepX = Math.max(1, Math.floor(rw / 24));
      const innerStepY = Math.max(1, Math.floor(rh / 10));
      for (let ly = 1; ly < rh - 1; ly += innerStepY) {
        for (let lx = 1; lx < rw - 1; lx += innerStepX) {
          const [r, g, b] = getPx(lx, ly);
          const dist = Math.abs(r - mBgR) + Math.abs(g - mBgG) + Math.abs(b - mBgB);
          if (dist > 85) {
            fgSamples.push({ r, g, b, dist });
          }
        }
      }

      let fgColor = (mBgR * 0.299 + mBgG * 0.587 + mBgB * 0.114) < 120 ? "#ffffff" : "#000000";
      if (fgSamples.length >= 2) {
        fgSamples.sort((a, b) => b.dist - a.dist);
        const topSlice = fgSamples.slice(0, Math.max(2, Math.ceil(fgSamples.length * 0.35)));
        fgColor = rgbToHex(
          median(topSlice.map((p) => p.r)),
          median(topSlice.map((p) => p.g)),
          median(topSlice.map((p) => p.b))
        );
      }

      return { bgColor, fgColor };
    } catch (_) {
      return { bgColor: "#ffffff", fgColor: "#000000" };
    }
  }

  function buildItemFromSpans(spans, pageIdx, itemIdx, ctx, cw, ch, pw, ph, textOverride = null, isMultiline = false) {
    const valid = spans.filter((s) => s.text && s.text.length > 0);
    if (!valid.length) return null;

    let fullText = textOverride;
    if (fullText === null) {
      fullText = "";
      for (let i = 0; i < valid.length; i++) {
        const cur = valid[i];
        if (i > 0) {
          const prev = valid[i - 1];
          const gap = cur.x0 - prev.x1;
          const needsSpace =
            gap > Math.max(1.5, prev.fontSize * 0.16) &&
            !fullText.endsWith(" ") &&
            !cur.text.startsWith(" ");
          if (needsSpace) fullText += " ";
        }
        fullText += cur.text;
      }
    }
    fullText = fullText.replace(/\u00a0/g, " ");
    if (!fullText.trim()) return null;

    const dominant = valid.reduce((best, cur) =>
      cur.text.trim().length > best.text.trim().length ? cur : best
    );

    const x0 = Math.min(...valid.map((s) => s.x0));
    const y0 = Math.min(...valid.map((s) => s.y0));
    const x1 = Math.max(...valid.map((s) => s.x1));
    const y1 = Math.max(...valid.map((s) => s.y1));
    const bbox = [
      Math.round(x0 * 100) / 100,
      Math.round(y0 * 100) / 100,
      Math.round(x1 * 100) / 100,
      Math.round(y1 * 100) / 100,
    ];

    const origin = [
      Math.round(valid[0].x0 * 100) / 100,
      Math.round(valid[0].baselineY * 100) / 100,
    ];

    const { bgColor, fgColor } = sampleColorsFromCanvas(ctx, cw, ch, bbox, pw, ph);

    return {
      id: `p${pageIdx}_i${itemIdx}`,
      page: pageIdx,
      text: fullText,
      original_text: fullText,
      bbox,
      original_bbox: [...bbox],
      origin,
      font: dominant.fontName || "Helvetica",
      font_family: dominant.font_family,
      font_size: Math.round(dominant.fontSize * 10) / 10,
      color: fgColor,
      bold: dominant.bold,
      italic: dominant.italic,
      align: "left",
      bg_color: bgColor,
      bg_mode: "solid",
      rotation: 0,
      is_multiline: isMultiline,
      is_new: false,
      deleted: false,
      modified: false,
    };
  }

  function groupSpansIntoLines(rawSpans) {
    const sorted = [...rawSpans].sort((a, b) => {
      if (Math.abs(a.baselineY - b.baselineY) <= Math.max(3, Math.min(a.fontSize, b.fontSize) * 0.4)) {
        return a.x0 - b.x0;
      }
      return a.baselineY - b.baselineY;
    });

    const lines = [];
    for (const span of sorted) {
      let placed = false;
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        const ref = line[line.length - 1];
        const sameBaseline = Math.abs(span.baselineY - ref.baselineY) <= Math.max(3.5, Math.min(span.fontSize, ref.fontSize) * 0.45);
        if (!sameBaseline) continue;

        const gapThreshold = Math.max(ref.fontSize * 2.1, 22);
        const gap = span.x0 - ref.x1;
        if (gap >= -ref.fontSize * 0.6 && gap <= gapThreshold) {
          line.push(span);
          placed = true;
          break;
        }
      }
      if (!placed) {
        lines.push([span]);
      }
    }

    lines.forEach((ln) => ln.sort((a, b) => a.x0 - b.x0));
    return lines;
  }

  async function extractDocument(granularity = "line") {
    const mode = ["line", "block", "span"].includes(granularity) ? granularity : "line";
    const pagesData = [];
    let totalItems = 0;

    for (let pageIdx = 0; pageIdx < state.pageCount; pageIdx++) {
      const page = await state.pdfDocJs.getPage(pageIdx + 1);
      const viewport = page.getViewport({ scale: 1.0 });
      const pw = Math.round(viewport.width * 100) / 100;
      const ph = Math.round(viewport.height * 100) / 100;

      // Renderizar a 1x en canvas auxiliar para muestrear color de fondo y tinta
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      await page.render({ canvasContext: ctx, viewport }).promise;

      const textContent = await page.getTextContent({ includeMarkedContent: false });
      const styles = textContent.styles || {};

      const rawSpans = [];
      for (const raw of textContent.items || []) {
        if (!raw || typeof raw.str !== "string" || !raw.str.trim()) continue;
        const tx = window.pdfjsLib.Util.transform(viewport.transform, raw.transform);
        const fontSize = Math.max(
          5,
          Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || raw.height || 11
        );
        const x0 = tx[4];
        const baselineY = tx[5];
        const width = Math.max(raw.width || raw.str.length * fontSize * 0.52, 4);
        const y0 = baselineY - fontSize * 0.85;
        const y1 = baselineY + fontSize * 0.25;
        const info = detectFontInfo(raw.fontName, styles[raw.fontName]);

        rawSpans.push({
          text: raw.str,
          x0,
          y0,
          x1: x0 + width,
          y1,
          baselineY,
          fontSize,
          fontName: raw.fontName || "Helvetica",
          ...info,
        });
      }

      const items = [];
      let itemIdx = 0;

      if (mode === "span") {
        for (const sp of rawSpans) {
          const it = buildItemFromSpans([sp], pageIdx, itemIdx, ctx, canvas.width, canvas.height, pw, ph);
          if (it) {
            items.push(it);
            itemIdx++;
          }
        }
      } else if (mode === "line") {
        const lines = groupSpansIntoLines(rawSpans);
        for (const ln of lines) {
          const it = buildItemFromSpans(ln, pageIdx, itemIdx, ctx, canvas.width, canvas.height, pw, ph);
          if (it) {
            items.push(it);
            itemIdx++;
          }
        }
      } else {
        // mode === "block": agrupar líneas cercanas verticalmente con alineación similar
        const lines = groupSpansIntoLines(rawSpans);
        const lineObjs = lines
          .map((ln) => {
            const x0 = Math.min(...ln.map((s) => s.x0));
            const y0 = Math.min(...ln.map((s) => s.y0));
            const x1 = Math.max(...ln.map((s) => s.x1));
            const y1 = Math.max(...ln.map((s) => s.y1));
            const fontSize = ln[0].fontSize;
            let text = "";
            ln.forEach((s, idx) => {
              if (idx > 0 && s.x0 - ln[idx - 1].x1 > Math.max(1.5, ln[idx - 1].fontSize * 0.16) && !text.endsWith(" ") && !s.text.startsWith(" ")) {
                text += " ";
              }
              text += s.text;
            });
            return { spans: ln, x0, y0, x1, y1, fontSize, text };
          })
          .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

        const blocks = [];
        for (const lo of lineObjs) {
          const prevBlock = blocks[blocks.length - 1];
          if (prevBlock) {
            const lastLine = prevBlock[prevBlock.length - 1];
            const vGap = lo.y0 - lastLine.y1;
            const sameCol = Math.abs(lo.x0 - lastLine.x0) <= 36;
            const similarSize = Math.abs(lo.fontSize - lastLine.fontSize) <= Math.max(2.5, lastLine.fontSize * 0.25);
            if (sameCol && similarSize && vGap >= -4 && vGap <= lastLine.fontSize * 1.45) {
              prevBlock.push(lo);
              continue;
            }
          }
          blocks.push([lo]);
        }

        for (const blk of blocks) {
          const allSpans = blk.flatMap((l) => l.spans);
          const combined = blk.map((l) => l.text.trimEnd()).join("\n");
          const it = buildItemFromSpans(
            allSpans,
            pageIdx,
            itemIdx,
            ctx,
            canvas.width,
            canvas.height,
            pw,
            ph,
            combined,
            blk.length > 1
          );
          if (it) {
            items.push(it);
            itemIdx++;
          }
        }
      }

      items.sort((a, b) => Math.round(a.bbox[1] / 4) - Math.round(b.bbox[1] / 4) || a.bbox[0] - b.bbox[0]);
      items.forEach((it, idx) => {
        it.id = `p${pageIdx}_i${idx}`;
      });

      totalItems += items.length;
      pagesData.push({
        page: pageIdx,
        width: pw,
        height: ph,
        items,
        has_text: items.length > 0,
      });
    }

    return {
      doc_id: `local_${Date.now()}`,
      filename: state.filename,
      page_count: state.pageCount,
      granularity: mode,
      total_items: totalItems,
      pages: pagesData,
    };
  }

  async function loadPdfFile(file, granularity = "line") {
    ensureWorker();
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);

    if (bytes.length < 5) {
      throw new Error("El archivo está vacío o no es un PDF válido.");
    }

    const header = new TextDecoder("ascii").decode(bytes.slice(0, 16)).trimStart();
    if (!header.startsWith("%PDF-")) {
      throw new Error("El archivo no parece ser un PDF válido.");
    }

    if (state.pdfDocJs) {
      try {
        await state.pdfDocJs.destroy();
      } catch (_) {}
    }

    state.originalBytes = bytes;
    state.filename = file.name || "documento.pdf";
    state.renderCache.clear();

    const loadingTask = window.pdfjsLib.getDocument({ data: bytes.slice() });
    state.pdfDocJs = await loadingTask.promise;
    state.pageCount = state.pdfDocJs.numPages;

    return await extractDocument(granularity);
  }

  async function renderPageDataUrl(pageIdx, dpi = 150) {
    const key = `${pageIdx}_${dpi}`;
    if (state.renderCache.has(key)) {
      return state.renderCache.get(key);
    }
    const page = await state.pdfDocJs.getPage(pageIdx + 1);
    const viewport = page.getViewport({ scale: dpi / 72 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext("2d");
    await page.render({ canvasContext: ctx, viewport }).promise;
    const url = canvas.toDataURL("image/png");
    state.renderCache.set(key, url);
    return url;
  }

  // Caracteres WinAnsi soportados por StandardFonts de pdf-lib (incluye español completo y €)
  const WINANSI_EXTRAS = new Set([
    0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030,
    0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022,
    0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
  ]);

  function sanitizeWinAnsi(text) {
    let out = "";
    for (const ch of String(text || "")) {
      const code = ch.charCodeAt(0);
      if (ch === "\n" || ch === "\t" || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WINANSI_EXTRAS.has(code)) {
        out += ch;
      } else {
        out += " ";
      }
    }
    return out;
  }

  function getStandardFontKey(family, bold, italic) {
    const sf = window.PDFLib.StandardFonts;
    if (family === "serif") {
      if (bold && italic) return sf.TimesRomanBoldItalic;
      if (bold) return sf.TimesRomanBold;
      if (italic) return sf.TimesRomanItalic;
      return sf.TimesRoman;
    }
    if (family === "mono") {
      if (bold && italic) return sf.CourierBoldOblique;
      if (bold) return sf.CourierBold;
      if (italic) return sf.CourierOblique;
      return sf.Courier;
    }
    if (bold && italic) return sf.HelveticaBoldOblique;
    if (bold) return sf.HelveticaBold;
    if (italic) return sf.HelveticaOblique;
    return sf.Helvetica;
  }

  function wrapLines(text, font, fontSize, maxWidth) {
    const rawLines = text.split(/\r?\n/);
    const result = [];
    for (const rawLine of rawLines) {
      if (!rawLine) {
        result.push("");
        continue;
      }
      if (font.widthOfTextAtSize(rawLine, fontSize) <= maxWidth) {
        result.push(rawLine);
        continue;
      }
      const words = rawLine.split(" ");
      let current = "";
      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth || !current) {
          current = candidate;
        } else {
          result.push(current);
          current = word;
        }
      }
      if (current) result.push(current);
    }
    return result;
  }

  async function buildEditedPdfBytes(items, onlyPageIdx = null) {
    const { PDFDocument, rgb } = window.PDFLib;
    const pdfDoc = await PDFDocument.load(state.originalBytes.slice());
    const fontCache = new Map();

    async function getFont(family, bold, italic) {
      const key = getStandardFontKey(family, bold, italic);
      if (!fontCache.has(key)) {
        fontCache.set(key, await pdfDoc.embedFont(key));
      }
      return fontCache.get(key);
    }

    const relevant = items.filter((it) => {
      if (!(it.modified || it.deleted || it.is_new)) return false;
      if (onlyPageIdx !== null && it.page !== onlyPageIdx) return false;
      return it.page >= 0 && it.page < pdfDoc.getPageCount();
    });

    // Fase 1: cubrir textos originales modificados o eliminados
    for (const item of relevant) {
      if (item.is_new) continue;
      const page = pdfDoc.getPage(item.page);
      const { height: ph } = page.getSize();
      const ob = item.original_bbox || item.bbox;
      if (!ob || ob.length !== 4) continue;

      const [ox0, oy0, ox1, oy1] = ob.map(Number);
      const bg = hexToRgbFloat(item.bg_color || "#ffffff");
      page.drawRectangle({
        x: Math.max(0, ox0 - 1.0),
        y: Math.max(0, ph - oy1 - 1.0),
        width: Math.max(2, ox1 - ox0 + 2.0),
        height: Math.max(2, oy1 - oy0 + 2.0),
        color: rgb(bg.r, bg.g, bg.b),
      });
    }

    // Fase 2: dibujar textos editados o nuevos
    for (const item of relevant) {
      if (item.deleted) continue;
      const cleanText = sanitizeWinAnsi(item.text);
      if (!cleanText.trim()) continue;

      const page = pdfDoc.getPage(item.page);
      const { width: pw, height: ph } = page.getSize();
      const font = await getFont(item.font_family || "sans", Boolean(item.bold), Boolean(item.italic));
      const fontSize = Math.max(4, Math.min(144, Number(item.font_size) || 11));
      const col = hexToRgbFloat(item.color || "#000000");

      const [x0, y0, x1, y1] = (item.bbox || [50, 50, 250, 70]).map(Number);
      const align = item.align || "left";
      const boxW = Math.max(24, x1 - x0);
      const maxSingleLineW = align === "left" ? Math.max(boxW, pw - x0 - 14) : boxW;

      const isMultiline = cleanText.includes("\n");
      const lines = isMultiline
        ? wrapLines(cleanText, font, fontSize, Math.max(boxW, 40))
        : wrapLines(cleanText, font, fontSize, maxSingleLineW);

      const useOrigBaseline =
        !isMultiline &&
        lines.length === 1 &&
        item.origin &&
        item.original_bbox &&
        Math.abs(y0 - item.original_bbox[1]) < 0.5 &&
        Math.abs(y1 - item.original_bbox[3]) < 0.5;

      const firstBaselineY = useOrigBaseline
        ? ph - Number(item.origin[1])
        : ph - (y0 + fontSize * 0.85);

      const lineHeight = fontSize * 1.24;

      lines.forEach((line, idx) => {
        if (!line) return;
        const lineW = font.widthOfTextAtSize(line, fontSize);
        let drawX = x0;
        if (align === "center") {
          drawX = x0 + Math.max(0, (boxW - lineW) / 2);
        } else if (align === "right") {
          drawX = x0 + Math.max(0, boxW - lineW);
        }
        const drawY = firstBaselineY - idx * lineHeight;
        page.drawText(line, {
          x: Math.max(4, drawX),
          y: Math.max(4, drawY),
          size: fontSize,
          font,
          color: rgb(col.r, col.g, col.b),
        });
      });
    }

    return await pdfDoc.save();
  }

  async function renderEditedPageDataUrl(pageIdx, items, dpi = 150) {
    ensureWorker();
    const editedBytes = await buildEditedPdfBytes(items, pageIdx);
    const tempDoc = await window.pdfjsLib.getDocument({ data: editedBytes.slice() }).promise;
    try {
      const page = await tempDoc.getPage(pageIdx + 1);
      const viewport = page.getViewport({ scale: dpi / 72 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d");
      await page.render({ canvasContext: ctx, viewport }).promise;
      return canvas.toDataURL("image/png");
    } finally {
      await tempDoc.destroy();
    }
  }

  function exportTxt(items, pageCount) {
    const sections = [];
    for (let p = 0; p < pageCount; p++) {
      const pageItems = items
        .filter((it) => it.page === p && !it.deleted)
        .sort((a, b) => Math.round(a.bbox[1] / 4) - Math.round(b.bbox[1] / 4) || a.bbox[0] - b.bbox[0]);
      const lines = pageItems.map((it) => String(it.text || "").trim()).filter(Boolean);
      sections.push(`=== Página ${p + 1} ===\n${lines.length ? lines.join("\n") : "(Sin texto)"}`);
    }
    return sections.join("\n\n") + "\n";
  }

  function exportJson(filename, pageCount, items) {
    const pages = [];
    for (let p = 0; p < pageCount; p++) {
      const pageItems = items
        .filter((it) => it.page === p && !it.deleted)
        .sort((a, b) => Math.round(a.bbox[1] / 4) - Math.round(b.bbox[1] / 4) || a.bbox[0] - b.bbox[0]);
      pages.push({
        page: p + 1,
        texts: pageItems.map((it) => ({
          id: it.id,
          text: it.text,
          original_text: it.original_text || "",
          modified: Boolean(it.modified),
          is_new: Boolean(it.is_new),
          bbox: it.bbox,
          font_family: it.font_family,
          font_size: it.font_size,
          color: it.color,
          bold: Boolean(it.bold),
          italic: Boolean(it.italic),
        })),
      });
    }
    return {
      source_file: filename,
      page_count: pageCount,
      pages,
    };
  }

  window.PDFClientEngine = {
    loadPdfFile,
    extractDocument,
    renderPageDataUrl,
    renderEditedPageDataUrl,
    buildEditedPdfBytes,
    exportTxt,
    exportJson,
  };
})();
