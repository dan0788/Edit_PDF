(() => {
  "use strict";

  const state = {
    engineMode: null, // "server" (FastAPI/PyMuPDF) o "browser" (Cloudflare Pages / PDF.js + pdf-lib)
    docId: null,
    filename: "",
    granularity: "line",
    pageCount: 0,
    pagesMeta: [], // [{ page, width, height, has_text }]
    items: [],
    currentPage: 0,
    selectedId: null,
    zoom: 1.0, // escala sobre base DPI (96/72)
    baseScale: 96 / 72,
    showBoxes: true,
    realPreviewMode: false,
    realPreviewObjectUrl: null,
    undoStack: [],
    redoStack: [],
    newCounter: 1,
    activeTab: "inspector",
    typingUndoArmed: true,
  };

  // Referencias DOM
  const $ = (id) => document.getElementById(id);
  const el = {
    fileInput: $("fileInput"),
    openFileBtn: $("openFileBtn"),
    dropzone: $("dropzone"),
    dropzoneBtn: $("dropzoneBtn"),
    emptyState: $("emptyState"),
    editorLayout: $("editorLayout"),
    editorToolbar: $("editorToolbar"),
    exportGroup: $("exportGroup"),
    fileNameBadge: $("fileNameBadge"),

    granularitySelect: $("granularitySelect"),
    prevPageBtn: $("prevPageBtn"),
    nextPageBtn: $("nextPageBtn"),
    pageIndicator: $("pageIndicator"),
    zoomOutBtn: $("zoomOutBtn"),
    zoomInBtn: $("zoomInBtn"),
    zoomFitBtn: $("zoomFitBtn"),
    zoomLabel: $("zoomLabel"),
    addTextBtn: $("addTextBtn"),
    toggleBoxesBtn: $("toggleBoxesBtn"),
    realPreviewBtn: $("realPreviewBtn"),
    undoBtn: $("undoBtn"),
    redoBtn: $("redoBtn"),

    exportPdfBtn: $("exportPdfBtn"),
    exportTxtBtn: $("exportTxtBtn"),
    exportJsonBtn: $("exportJsonBtn"),

    canvasArea: $("canvasArea"),
    previewBanner: $("previewBanner"),
    exitPreviewBtn: $("exitPreviewBtn"),
    noTextBanner: $("noTextBanner"),
    pageStage: $("pageStage"),
    pageImage: $("pageImage"),
    overlayLayer: $("overlayLayer"),

    statDetected: $("statDetected"),
    statModified: $("statModified"),
    tabBtns: Array.from(document.querySelectorAll(".tab-btn")),
    tabPanels: {
      inspector: $("tab-inspector"),
      list: $("tab-list"),
      search: $("tab-search"),
    },

    inspectorEmpty: $("inspectorEmpty"),
    inspectorForm: $("inspectorForm"),
    selectedIdBadge: $("selectedIdBadge"),
    selectedStatusBadge: $("selectedStatusBadge"),
    editTextInput: $("editTextInput"),
    editFontFamily: $("editFontFamily"),
    editFontSize: $("editFontSize"),
    toggleBoldBtn: $("toggleBoldBtn"),
    toggleItalicBtn: $("toggleItalicBtn"),
    editColor: $("editColor"),
    editAlign: $("editAlign"),
    editBgMode: $("editBgMode"),
    editBgColor: $("editBgColor"),
    bgColorHex: $("bgColorHex"),
    bgColorWrapper: $("bgColorWrapper"),
    editPosX: $("editPosX"),
    editPosY: $("editPosY"),
    editWidth: $("editWidth"),
    restoreItemBtn: $("restoreItemBtn"),
    deleteItemBtn: $("deleteItemBtn"),

    listFilterInput: $("listFilterInput"),
    listAllPagesCheck: $("listAllPagesCheck"),
    textListContainer: $("textListContainer"),

    findInput: $("findInput"),
    replaceInput: $("replaceInput"),
    matchCaseCheck: $("matchCaseCheck"),
    replaceAllPagesCheck: $("replaceAllPagesCheck"),
    replaceAllBtn: $("replaceAllBtn"),
    searchStatus: $("searchStatus"),

    toast: $("toast"),
    loadingOverlay: $("loadingOverlay"),
    loadingText: $("loadingText"),
  };

  let toastTimer = null;

  function showToast(msg, isError = false) {
    el.toast.textContent = msg;
    el.toast.classList.toggle("error", isError);
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 3200);
  }

  function setLoading(active, text = "Procesando PDF...") {
    el.loadingText.textContent = text;
    el.loadingOverlay.hidden = !active;
  }

  function cloneItems(items) {
    return JSON.parse(JSON.stringify(items));
  }

  function pushUndoSnapshot() {
    state.undoStack.push(cloneItems(state.items));
    if (state.undoStack.length > 50) {
      state.undoStack.shift();
    }
    state.redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    el.undoBtn.disabled = state.undoStack.length === 0;
    el.redoBtn.disabled = state.redoStack.length === 0;
  }

  function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(cloneItems(state.items));
    state.items = state.undoStack.pop();
    if (state.selectedId && !getSelectedItem()) {
      state.selectedId = null;
    }
    exitRealPreviewIfNeeded();
    updateAllViews();
    updateHistoryButtons();
    showToast("Cambio deshecho");
  }

  function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(cloneItems(state.items));
    state.items = state.redoStack.pop();
    if (state.selectedId && !getSelectedItem()) {
      state.selectedId = null;
    }
    exitRealPreviewIfNeeded();
    updateAllViews();
    updateHistoryButtons();
    showToast("Cambio rehecho");
  }

  function getSelectedItem() {
    return state.items.find((it) => it.id === state.selectedId) || null;
  }

  function getCurrentPageMeta() {
    return state.pagesMeta[state.currentPage] || { width: 595, height: 842, has_text: false };
  }

  function getCssFontFamily(family) {
    if (family === "serif") return '"Times New Roman", Georgia, serif';
    if (family === "mono") return '"Courier New", Consolas, monospace';
    return 'Arial, "Segoe UI", sans-serif';
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    el.tabBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    Object.entries(el.tabPanels).forEach(([key, panel]) => {
      panel.classList.toggle("active", key === tabName);
    });
    if (tabName === "list") {
      renderTextList();
    }
  }

  function loadDocumentResponse(data) {
    state.docId = data.doc_id;
    state.filename = data.filename;
    state.granularity = data.granularity || "line";
    state.pageCount = data.page_count || 0;
    state.pagesMeta = (data.pages || []).map((p) => ({
      page: p.page,
      width: p.width,
      height: p.height,
      has_text: p.has_text,
    }));
    state.items = [];
    (data.pages || []).forEach((p) => {
      (p.items || []).forEach((it) => {
        state.items.push(it);
      });
    });

    state.currentPage = 0;
    state.selectedId = null;
    state.undoStack = [];
    state.redoStack = [];
    state.realPreviewMode = false;
    revokePreviewUrl();

    el.fileNameBadge.textContent = state.filename;
    el.granularitySelect.value = state.granularity;
    el.emptyState.hidden = true;
    el.editorLayout.hidden = false;
    el.editorToolbar.hidden = false;
    el.exportGroup.hidden = false;

    fitZoomToCanvas();
    loadCurrentPageImage();
    updateAllViews();
    updateHistoryButtons();

    showToast(`Cargado: ${data.total_items} textos detectados en ${state.pageCount} página(s).`);
  }

  async function detectEngineMode() {
    if (state.engineMode) return state.engineMode;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 900);
      const res = await fetch("/api/health", { signal: ctrl.signal, cache: "no-store" });
      clearTimeout(timer);
      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json && json.status === "ok") {
          state.engineMode = "server";
          return state.engineMode;
        }
      }
    } catch (_) {
      // Sin backend local: usar motor cliente en navegador
    }
    state.engineMode = "browser";
    return state.engineMode;
  }

  async function uploadPdfFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      showToast("Por favor selecciona un archivo PDF válido (.pdf).", true);
      return;
    }

    setLoading(true, "Analizando textos del PDF...");
    try {
      const mode = await detectEngineMode();
      const granularity = el.granularitySelect.value || "line";
      let data;

      if (mode === "server") {
        const form = new FormData();
        form.append("file", file);
        form.append("granularity", granularity);

        const res = await fetch("/api/upload", { method: "POST", body: form });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || "No se pudo abrir el archivo PDF.");
        }
        data = await res.json();
      } else {
        data = await window.PDFClientEngine.loadPdfFile(file, granularity);
      }

      loadDocumentResponse(data);
    } catch (err) {
      showToast(err.message || "Error al subir el PDF.", true);
    } finally {
      setLoading(false);
    }
  }

  async function reextractDocument(granularity) {
    if (!state.docId) return;
    const changes = countModifiedItems();
    if (changes > 0) {
      const ok = window.confirm(
        `Tienes ${changes} cambio(s) realizados. Cambiar el modo de detección reiniciará las ediciones actuales. ¿Deseas continuar?`
      );
      if (!ok) {
        el.granularitySelect.value = state.granularity;
        return;
      }
    }

    setLoading(true, "Reanalizando textos del PDF...");
    try {
      let data;
      if (state.engineMode === "server") {
        const res = await fetch(`/api/documents/${state.docId}/reextract`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ granularity }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || "Error al cambiar el modo de detección.");
        }
        data = await res.json();
      } else {
        data = await window.PDFClientEngine.extractDocument(granularity);
      }
      loadDocumentResponse(data);
    } catch (err) {
      el.granularitySelect.value = state.granularity;
      showToast(err.message || "Error al reanalizar el PDF.", true);
    } finally {
      setLoading(false);
    }
  }

  function revokePreviewUrl() {
    if (state.realPreviewObjectUrl) {
      URL.revokeObjectURL(state.realPreviewObjectUrl);
      state.realPreviewObjectUrl = null;
    }
  }

  function exitRealPreviewIfNeeded() {
    if (!state.realPreviewMode) return;
    state.realPreviewMode = false;
    revokePreviewUrl();
    el.previewBanner.hidden = true;
    el.realPreviewBtn.classList.remove("active");
    el.overlayLayer.hidden = false;
    loadCurrentPageImage();
  }

  async function loadCurrentPageImage() {
    if (!state.docId) return;
    const meta = getCurrentPageMeta();
    updateStageSize();

    if (state.realPreviewMode) {
      fetchRealPreview();
      return;
    }

    if (state.engineMode === "server") {
      el.pageImage.src = `/api/documents/${state.docId}/pages/${state.currentPage}/image?dpi=150`;
    } else {
      try {
        const pageIdx = state.currentPage;
        const dataUrl = await window.PDFClientEngine.renderPageDataUrl(pageIdx, 150);
        if (state.currentPage === pageIdx && !state.realPreviewMode) {
          el.pageImage.src = dataUrl;
        }
      } catch (err) {
        showToast("No se pudo renderizar la página.", true);
      }
    }
    el.noTextBanner.hidden = meta.has_text || state.items.some((it) => it.page === state.currentPage && !it.deleted);
  }

  async function fetchRealPreview() {
    if (!state.docId) return;
    setLoading(true, "Generando vista previa real del PDF...");
    try {
      if (state.engineMode === "server") {
        const res = await fetch(`/api/documents/${state.docId}/pages/${state.currentPage}/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: state.items, dpi: 150 }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || "No se pudo generar la vista previa.");
        }
        const blob = await res.blob();
        revokePreviewUrl();
        state.realPreviewObjectUrl = URL.createObjectURL(blob);
        el.pageImage.src = state.realPreviewObjectUrl;
      } else {
        const dataUrl = await window.PDFClientEngine.renderEditedPageDataUrl(state.currentPage, state.items, 150);
        revokePreviewUrl();
        el.pageImage.src = dataUrl;
      }

      state.realPreviewMode = true;
      el.previewBanner.hidden = false;
      el.realPreviewBtn.classList.add("active");
      el.overlayLayer.hidden = true;
    } catch (err) {
      showToast(err.message || "Error en vista previa.", true);
    } finally {
      setLoading(false);
    }
  }

  function fitZoomToCanvas() {
    const meta = getCurrentPageMeta();
    const availW = Math.max(320, el.canvasArea.clientWidth - 64);
    const naturalW = meta.width * state.baseScale;
    const fit = Math.min(1.5, Math.max(0.4, availW / naturalW));
    state.zoom = Math.round(fit * 20) / 20;
    updateStageSize();
  }

  function updateStageSize() {
    const meta = getCurrentPageMeta();
    const scale = state.baseScale * state.zoom;
    el.pageStage.style.width = `${Math.round(meta.width * scale)}px`;
    el.pageStage.style.height = `${Math.round(meta.height * scale)}px`;
    el.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
  }

  function countModifiedItems() {
    return state.items.filter((it) => it.modified || it.deleted || it.is_new).length;
  }

  function updateStatsAndPager() {
    const pageItems = state.items.filter((it) => it.page === state.currentPage && !it.deleted);
    const totalChanges = countModifiedItems();
    el.statDetected.textContent = `${pageItems.length} textos en pág. ${state.currentPage + 1} (${state.items.length} total)`;
    el.statModified.textContent = `${totalChanges} cambio${totalChanges === 1 ? "" : "s"}`;

    el.pageIndicator.textContent = `${state.currentPage + 1} / ${Math.max(1, state.pageCount)}`;
    el.prevPageBtn.disabled = state.currentPage <= 0;
    el.nextPageBtn.disabled = state.currentPage >= state.pageCount - 1;
  }

  function renderOverlays() {
    const meta = getCurrentPageMeta();
    const scale = state.baseScale * state.zoom;

    el.overlayLayer.classList.toggle("hide-boxes", !state.showBoxes);
    el.overlayLayer.innerHTML = "";

    const pageItems = state.items.filter((it) => it.page === state.currentPage);

    pageItems.forEach((item) => {
      const [x0, y0, x1, y1] = item.bbox;
      const box = document.createElement("div");
      box.className = "text-box";
      box.dataset.id = item.id;

      if (item.id === state.selectedId) box.classList.add("selected");
      if (item.modified && !item.deleted && !item.is_new) box.classList.add("modified");
      if (item.is_new) box.classList.add("is-new");
      if (item.deleted) box.classList.add("deleted");

      const leftPct = (x0 / meta.width) * 100;
      const topPct = (y0 / meta.height) * 100;
      const widthPct = (Math.max(8, x1 - x0) / meta.width) * 100;
      const heightPct = (Math.max(8, y1 - y0) / meta.height) * 100;

      box.style.left = `${leftPct}%`;
      box.style.top = `${topPct}%`;
      box.style.width = `${widthPct}%`;
      box.style.height = `${heightPct}%`;
      box.title = item.deleted ? "Texto marcado para eliminar" : item.text;

      // Mostrar previsualización visual en el lienzo cuando el texto está editado, añadido o borrado
      if (item.deleted) {
        const prev = document.createElement("div");
        prev.className = "text-box-preview";
        prev.textContent = "Eliminado";
        box.appendChild(prev);
      } else if (item.modified || item.is_new) {
        const prev = document.createElement("div");
        prev.className = "text-box-preview";
        prev.textContent = item.text;
        prev.style.fontFamily = getCssFontFamily(item.font_family);
        prev.style.fontSize = `${Math.max(6, item.font_size * scale)}px`;
        prev.style.color = item.color || "#000000";
        prev.style.fontWeight = item.bold ? "700" : "400";
        prev.style.fontStyle = item.italic ? "italic" : "normal";
        prev.style.textAlign = item.align || "left";
        // Cubrir visualmente el texto original en la previsualización del lienzo
        prev.style.backgroundColor = item.is_new ? "rgba(255,255,255,0.01)" : (item.bg_color || "#ffffff");
        if (!item.text.includes("\n")) {
          prev.style.whiteSpace = "nowrap";
        }
        box.appendChild(prev);
      }

      box.addEventListener("mousedown", (ev) => {
        ev.stopPropagation();
        selectItem(item.id, true);

        // Permitir arrastrar elementos nuevos (o cualquier elemento manteniendo Alt)
        if (item.is_new || ev.altKey) {
          startDraggingBox(ev, item);
        }
      });

      box.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        selectItem(item.id, true);
        el.editTextInput.focus();
        el.editTextInput.select();
      });

      el.overlayLayer.appendChild(box);
    });
  }

  function startDraggingBox(startEvent, item) {
    const startX = startEvent.clientX;
    const startY = startEvent.clientY;
    const origBbox = [...item.bbox];
    const scale = state.baseScale * state.zoom;
    const meta = getCurrentPageMeta();
    let moved = false;

    function onMove(ev) {
      const dxPt = (ev.clientX - startX) / scale;
      const dyPt = (ev.clientY - startY) / scale;
      if (!moved && (Math.abs(dxPt) > 1.5 || Math.abs(dyPt) > 1.5)) {
        pushUndoSnapshot();
        moved = true;
      }
      if (!moved) return;

      const w = origBbox[2] - origBbox[0];
      const h = origBbox[3] - origBbox[1];
      const nx0 = Math.max(4, Math.min(meta.width - w - 4, origBbox[0] + dxPt));
      const ny0 = Math.max(4, Math.min(meta.height - h - 4, origBbox[1] + dyPt));

      item.bbox = [
        Math.round(nx0 * 10) / 10,
        Math.round(ny0 * 10) / 10,
        Math.round((nx0 + w) * 10) / 10,
        Math.round((ny0 + h) * 10) / 10,
      ];
      if (!item.is_new) item.modified = true;

      renderOverlays();
      renderInspector();
    }

    function onUp() {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (moved) {
        updateStatsAndPager();
      }
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function selectItem(id, openInspector = false) {
    state.selectedId = id;
    state.typingUndoArmed = true;

    const item = getSelectedItem();
    if (item && item.page !== state.currentPage) {
      state.currentPage = item.page;
      exitRealPreviewIfNeeded();
      loadCurrentPageImage();
    }

    if (openInspector && state.activeTab !== "inspector") {
      switchTab("inspector");
    }

    renderOverlays();
    renderInspector();
    renderTextList();

    // Desplazar ligeramente hacia el recuadro seleccionado si está fuera de vista
    const boxEl = el.overlayLayer.querySelector(`.text-box[data-id="${CSS.escape(id)}"]`);
    if (boxEl) {
      boxEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
    }
  }

  function renderInspector() {
    const item = getSelectedItem();
    if (!item) {
      el.inspectorEmpty.hidden = false;
      el.inspectorForm.hidden = true;
      return;
    }

    el.inspectorEmpty.hidden = true;
    el.inspectorForm.hidden = false;

    el.selectedIdBadge.textContent = `${item.id} · Pág. ${item.page + 1}`;
    el.selectedStatusBadge.className = "status-badge";
    if (item.deleted) {
      el.selectedStatusBadge.textContent = "Eliminado";
      el.selectedStatusBadge.classList.add("deleted");
    } else if (item.is_new) {
      el.selectedStatusBadge.textContent = "Nuevo";
      el.selectedStatusBadge.classList.add("is-new");
    } else if (item.modified) {
      el.selectedStatusBadge.textContent = "Editado";
      el.selectedStatusBadge.classList.add("modified");
    } else {
      el.selectedStatusBadge.textContent = "Original";
    }

    if (document.activeElement !== el.editTextInput) {
      el.editTextInput.value = item.text;
    }
    el.editFontFamily.value = item.font_family || "sans";
    el.editFontSize.value = item.font_size;
    el.toggleBoldBtn.classList.toggle("active", Boolean(item.bold));
    el.toggleItalicBtn.classList.toggle("active", Boolean(item.italic));
    el.editColor.value = item.color || "#000000";
    el.editAlign.value = item.align || "left";
    el.editBgMode.value = item.bg_mode || "transparent";
    el.editBgColor.value = item.bg_color || "#ffffff";
    el.bgColorHex.textContent = item.bg_color || "#ffffff";
    el.bgColorWrapper.style.opacity = item.bg_mode === "solid" ? "1" : "0.55";

    el.editPosX.value = Math.round(item.bbox[0]);
    el.editPosY.value = Math.round(item.bbox[1]);
    el.editWidth.value = Math.round(item.bbox[2] - item.bbox[0]);

    el.restoreItemBtn.hidden = Boolean(item.is_new);
    el.deleteItemBtn.textContent = item.deleted ? "Recuperar texto" : "Eliminar texto";
  }

  function renderTextList() {
    const query = (el.listFilterInput.value || "").trim().toLowerCase();
    const allPages = el.listAllPagesCheck.checked;

    const filtered = state.items.filter((it) => {
      if (!allPages && it.page !== state.currentPage) return false;
      if (query && !it.text.toLowerCase().includes(query) && !(it.original_text || "").toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });

    el.textListContainer.innerHTML = "";
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "inspector-empty";
      empty.textContent = query ? "No hay textos que coincidan con el filtro." : "No se detectaron textos en esta vista.";
      el.textListContainer.appendChild(empty);
      return;
    }

    filtered.forEach((item) => {
      const row = document.createElement("div");
      row.className = "text-list-item";
      if (item.id === state.selectedId) row.classList.add("selected");
      if (item.modified && !item.deleted && !item.is_new) row.classList.add("modified");
      if (item.is_new) row.classList.add("is-new");
      if (item.deleted) row.classList.add("deleted");

      const textDiv = document.createElement("div");
      textDiv.className = "text-list-preview";
      textDiv.textContent = item.text || "(vacío)";

      const metaDiv = document.createElement("div");
      metaDiv.className = "text-list-meta";
      const statusTxt = item.deleted ? "Eliminado" : item.is_new ? "Nuevo" : item.modified ? "Editado" : "Original";
      metaDiv.innerHTML = `<span>Pág. ${item.page + 1} · ${item.font_size}pt</span><span>${statusTxt}</span>`;

      row.appendChild(textDiv);
      row.appendChild(metaDiv);

      row.addEventListener("click", () => {
        selectItem(item.id, true);
      });

      el.textListContainer.appendChild(row);
    });
  }

  function updateAllViews() {
    updateStageSize();
    updateStatsAndPager();
    renderOverlays();
    renderInspector();
    renderTextList();
  }

  function mutateSelected(mutator, recordUndo = true) {
    const item = getSelectedItem();
    if (!item) return;
    if (recordUndo) {
      pushUndoSnapshot();
    }
    mutator(item);
    if (!item.is_new) {
      item.modified = true;
    }
    exitRealPreviewIfNeeded();
    updateStatsAndPager();
    renderOverlays();
    renderInspector();
    if (state.activeTab === "list") {
      renderTextList();
    }
  }

  function addNewTextBox() {
    if (!state.docId) return;
    exitRealPreviewIfNeeded();
    pushUndoSnapshot();

    const meta = getCurrentPageMeta();
    const id = `new_${state.newCounter++}`;
    const width = Math.min(220, meta.width * 0.45);
    const height = 22;
    const x0 = Math.round((meta.width - width) / 2);
    const y0 = Math.round(Math.min(meta.height - 60, 80 + ((state.newCounter * 24) % 240)));

    const newItem = {
      id,
      page: state.currentPage,
      text: "Nuevo texto",
      original_text: "",
      bbox: [x0, y0, x0 + width, y0 + height],
      original_bbox: [x0, y0, x0 + width, y0 + height],
      origin: [x0, y0 + 14],
      font: "Arial",
      font_family: "sans",
      font_size: 12,
      color: "#000000",
      bold: false,
      italic: false,
      align: "left",
      bg_color: "#ffffff",
      bg_mode: "transparent",
      rotation: 0,
      is_multiline: false,
      is_new: true,
      deleted: false,
      modified: true,
    };

    state.items.push(newItem);
    selectItem(id, true);
    el.editTextInput.focus();
    el.editTextInput.select();
    showToast("Texto nuevo añadido. Puedes arrastrarlo sobre la página.");
  }

  function runFindAndReplace() {
    const needle = el.findInput.value;
    const replacement = el.replaceInput.value;
    if (!needle) {
      el.searchStatus.textContent = "Escribe el texto que deseas buscar.";
      return;
    }

    const matchCase = el.matchCaseCheck.checked;
    const allPages = el.replaceAllPagesCheck.checked;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, matchCase ? "g" : "gi");

    let itemsChanged = 0;
    let totalMatches = 0;

    // Verificar primero si hay coincidencias antes de guardar en Undo
    const targets = state.items.filter((it) => !it.deleted && (allPages || it.page === state.currentPage));
    const hits = targets.filter((it) => {
      regex.lastIndex = 0;
      return regex.test(it.text);
    });

    if (!hits.length) {
      el.searchStatus.textContent = "No se encontraron coincidencias.";
      return;
    }

    pushUndoSnapshot();
    hits.forEach((it) => {
      regex.lastIndex = 0;
      const matches = it.text.match(regex);
      if (matches && matches.length) {
        totalMatches += matches.length;
        itemsChanged += 1;
        it.text = it.text.replace(regex, replacement);
        if (!it.is_new) it.modified = true;
      }
    });

    exitRealPreviewIfNeeded();
    updateAllViews();
    const msg = `Se reemplazaron ${totalMatches} coincidencia(s) en ${itemsChanged} texto(s).`;
    el.searchStatus.textContent = msg;
    showToast(msg);
  }

  function parseFilenameFromDisposition(header, fallback) {
    if (!header) return fallback;
    const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match) {
      try {
        return decodeURIComponent(utf8Match[1]);
      } catch (_) {}
    }
    const asciiMatch = header.match(/filename="([^"]+)"/i);
    if (asciiMatch) return asciiMatch[1];
    return fallback;
  }

  async function exportFile(format) {
    if (!state.docId) return;
    const labels = {
      pdf: "Generando PDF editado...",
      txt: "Exportando texto plano...",
      json: "Exportando JSON...",
    };
    setLoading(true, labels[format] || "Exportando...");

    try {
      const stem = state.filename.replace(/\.pdf$/i, "") || "documento";
      const fallbackName = format === "pdf" ? `${stem}_editado.pdf` : `${stem}_textos.${format}`;
      let blob;
      let downloadName = fallbackName;

      if (state.engineMode === "server") {
        const res = await fetch(`/api/documents/${state.docId}/export/${format}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: state.items }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || "No se pudo exportar el archivo.");
        }

        blob = await res.blob();
        downloadName = parseFilenameFromDisposition(res.headers.get("Content-Disposition"), fallbackName);
      } else if (format === "pdf") {
        const bytes = await window.PDFClientEngine.buildEditedPdfBytes(state.items);
        blob = new Blob([bytes], { type: "application/pdf" });
      } else if (format === "txt") {
        const txt = window.PDFClientEngine.exportTxt(state.items, state.pageCount);
        blob = new Blob([txt], { type: "text/plain;charset=utf-8" });
      } else if (format === "json") {
        const jsonObj = window.PDFClientEngine.exportJson(state.filename, state.pageCount, state.items);
        blob = new Blob([JSON.stringify(jsonObj, null, 2)], { type: "application/json;charset=utf-8" });
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      showToast(`Exportado correctamente: ${downloadName}`);
    } catch (err) {
      showToast(err.message || "Error al exportar.", true);
    } finally {
      setLoading(false);
    }
  }

  // --- Eventos ---

  el.openFileBtn.addEventListener("click", () => el.fileInput.click());
  el.dropzoneBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    el.fileInput.click();
  });
  el.dropzone.addEventListener("click", () => el.fileInput.click());
  el.dropzone.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      el.fileInput.click();
    }
  });

  el.fileInput.addEventListener("change", () => {
    if (el.fileInput.files && el.fileInput.files[0]) {
      uploadPdfFile(el.fileInput.files[0]);
      el.fileInput.value = "";
    }
  });

  // Arrastrar y soltar en dropzone o en toda la ventana
  ["dragenter", "dragover"].forEach((evtName) => {
    window.addEventListener(evtName, (ev) => {
      ev.preventDefault();
      el.dropzone.classList.add("dragover");
    });
  });

  ["dragleave", "drop"].forEach((evtName) => {
    window.addEventListener(evtName, (ev) => {
      ev.preventDefault();
      el.dropzone.classList.remove("dragover");
    });
  });

  window.addEventListener("drop", (ev) => {
    const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (file) {
      uploadPdfFile(file);
    }
  });

  // Barra de herramientas
  el.granularitySelect.addEventListener("change", () => {
    reextractDocument(el.granularitySelect.value);
  });

  el.prevPageBtn.addEventListener("click", () => {
    if (state.currentPage > 0) {
      state.currentPage -= 1;
      state.selectedId = null;
      loadCurrentPageImage();
      updateAllViews();
    }
  });

  el.nextPageBtn.addEventListener("click", () => {
    if (state.currentPage < state.pageCount - 1) {
      state.currentPage += 1;
      state.selectedId = null;
      loadCurrentPageImage();
      updateAllViews();
    }
  });

  el.zoomInBtn.addEventListener("click", () => {
    state.zoom = Math.min(2.5, Math.round((state.zoom + 0.15) * 100) / 100);
    updateStageSize();
    renderOverlays();
  });

  el.zoomOutBtn.addEventListener("click", () => {
    state.zoom = Math.max(0.4, Math.round((state.zoom - 0.15) * 100) / 100);
    updateStageSize();
    renderOverlays();
  });

  el.zoomFitBtn.addEventListener("click", () => {
    fitZoomToCanvas();
    renderOverlays();
  });

  el.addTextBtn.addEventListener("click", addNewTextBox);

  el.toggleBoxesBtn.addEventListener("click", () => {
    state.showBoxes = !state.showBoxes;
    el.toggleBoxesBtn.classList.toggle("active", state.showBoxes);
    el.overlayLayer.classList.toggle("hide-boxes", !state.showBoxes);
  });

  el.realPreviewBtn.addEventListener("click", () => {
    if (state.realPreviewMode) {
      exitRealPreviewIfNeeded();
    } else {
      fetchRealPreview();
    }
  });

  el.exitPreviewBtn.addEventListener("click", exitRealPreviewIfNeeded);
  el.undoBtn.addEventListener("click", undo);
  el.redoBtn.addEventListener("click", redo);

  el.exportPdfBtn.addEventListener("click", () => exportFile("pdf"));
  el.exportTxtBtn.addEventListener("click", () => exportFile("txt"));
  el.exportJsonBtn.addEventListener("click", () => exportFile("json"));

  // Deseleccionar al hacer clic en área vacía de la página
  el.overlayLayer.addEventListener("mousedown", (ev) => {
    if (ev.target === el.overlayLayer) {
      state.selectedId = null;
      renderOverlays();
      renderInspector();
      renderTextList();
    }
  });

  // Pestañas del panel lateral
  el.tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Controles del inspector
  el.editTextInput.addEventListener("input", () => {
    const item = getSelectedItem();
    if (!item) return;
    if (state.typingUndoArmed) {
      pushUndoSnapshot();
      state.typingUndoArmed = false;
    }
    item.text = el.editTextInput.value;
    if (!item.is_new) item.modified = true;
    exitRealPreviewIfNeeded();
    updateStatsAndPager();
    renderOverlays();
    // Actualizar insignia de estado sin sobrescribir el textarea mientras escribe
    el.selectedStatusBadge.textContent = item.is_new ? "Nuevo" : "Editado";
    el.selectedStatusBadge.className = `status-badge ${item.is_new ? "is-new" : "modified"}`;
  });

  el.editTextInput.addEventListener("blur", () => {
    state.typingUndoArmed = true;
  });

  el.editFontFamily.addEventListener("change", () => {
    mutateSelected((it) => {
      it.font_family = el.editFontFamily.value;
    });
  });

  el.editFontSize.addEventListener("change", () => {
    const val = parseFloat(el.editFontSize.value);
    if (!Number.isFinite(val)) return;
    mutateSelected((it) => {
      it.font_size = Math.max(4, Math.min(144, val));
    });
  });

  el.toggleBoldBtn.addEventListener("click", () => {
    mutateSelected((it) => {
      it.bold = !it.bold;
    });
  });

  el.toggleItalicBtn.addEventListener("click", () => {
    mutateSelected((it) => {
      it.italic = !it.italic;
    });
  });

  el.editColor.addEventListener("input", () => {
    mutateSelected((it) => {
      it.color = el.editColor.value;
    }, false);
  });

  el.editColor.addEventListener("mousedown", () => {
    if (getSelectedItem()) pushUndoSnapshot();
  });

  el.editAlign.addEventListener("change", () => {
    mutateSelected((it) => {
      it.align = el.editAlign.value;
    });
  });

  el.editBgMode.addEventListener("change", () => {
    mutateSelected((it) => {
      it.bg_mode = el.editBgMode.value;
    });
  });

  el.editBgColor.addEventListener("input", () => {
    el.bgColorHex.textContent = el.editBgColor.value;
    mutateSelected((it) => {
      it.bg_color = el.editBgColor.value;
      it.bg_mode = "solid";
    }, false);
  });

  el.editBgColor.addEventListener("mousedown", () => {
    if (getSelectedItem()) pushUndoSnapshot();
  });

  function updateBboxFromInputs() {
    const x = parseFloat(el.editPosX.value);
    const y = parseFloat(el.editPosY.value);
    const w = parseFloat(el.editWidth.value);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w)) return;
    mutateSelected((it) => {
      const h = Math.max(10, it.bbox[3] - it.bbox[1]);
      it.bbox = [x, y, x + Math.max(10, w), y + h];
    });
  }

  el.editPosX.addEventListener("change", updateBboxFromInputs);
  el.editPosY.addEventListener("change", updateBboxFromInputs);
  el.editWidth.addEventListener("change", updateBboxFromInputs);

  el.restoreItemBtn.addEventListener("click", () => {
    const item = getSelectedItem();
    if (!item || item.is_new) return;
    pushUndoSnapshot();
    item.text = item.original_text;
    item.bbox = [...item.original_bbox];
    item.deleted = false;
    item.modified = false;
    exitRealPreviewIfNeeded();
    updateAllViews();
    showToast("Texto restaurado al original");
  });

  el.deleteItemBtn.addEventListener("click", () => {
    const item = getSelectedItem();
    if (!item) return;
    pushUndoSnapshot();
    if (item.is_new) {
      state.items = state.items.filter((it) => it.id !== item.id);
      state.selectedId = null;
      showToast("Cuadro de texto eliminado");
    } else {
      item.deleted = !item.deleted;
      if (item.deleted) item.modified = true;
      showToast(item.deleted ? "Texto marcado para eliminar" : "Texto recuperado");
    }
    exitRealPreviewIfNeeded();
    updateAllViews();
  });

  // Lista de textos
  el.listFilterInput.addEventListener("input", renderTextList);
  el.listAllPagesCheck.addEventListener("change", renderTextList);

  // Buscar y reemplazar
  el.replaceAllBtn.addEventListener("click", runFindAndReplace);

  // Atajos de teclado
  window.addEventListener("keydown", (ev) => {
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    const isEditingField = ["INPUT", "TEXTAREA", "SELECT"].includes(tag);

    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z" && !isEditingField) {
      ev.preventDefault();
      if (ev.shiftKey) redo();
      else undo();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "y" && !isEditingField) {
      ev.preventDefault();
      redo();
    } else if (ev.key === "Escape" && state.selectedId) {
      state.selectedId = null;
      renderOverlays();
      renderInspector();
      renderTextList();
    } else if (!isEditingField && state.docId) {
      if (ev.key === "ArrowLeft" && state.currentPage > 0) {
        el.prevPageBtn.click();
      } else if (ev.key === "ArrowRight" && state.currentPage < state.pageCount - 1) {
        el.nextPageBtn.click();
      }
    }
  });
})();
