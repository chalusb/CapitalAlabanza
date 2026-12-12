// Panel del pastor. El PDF se convierte en imagenes aqui, en el celular, para
// que el navegador de la Fire TV no tenga que abrirlo.
const $ = (id) => document.getElementById(id);

const PAGE_WIDTH = 1920; // ancho de la tele en Full HD
const MAX_AREA = 16000000; // Safari en iPhone no dibuja canvas mas grandes
const MAX_PAGES = 200;
const QUALITY = 0.85;

let pages = []; // { blob, url, w, h }
let pdfjs;

class PanelError extends Error {}

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch("/api/" + path, options);
  } catch {
    throw new PanelError("No hay conexión. Revisa el internet e intenta otra vez.");
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  const error = new PanelError(data.error || "No se pudo completar. Intenta otra vez.");
  error.status = response.status;
  throw error;
}

const sendJson = (method, data) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});

function say(text, good = false) {
  $("message").textContent = text;
  $("message").classList.toggle("good", good);
}

function report(error) {
  if (error.status === 401) return showLogin("Tu sesión terminó. Escribe la clave otra vez.");
  console.error(error);
  say(error instanceof PanelError ? error.message : "Algo falló. Intenta otra vez.");
}

// Pasos del panel: "choose" | "progress" | "preview"
function showStep(step) {
  $("choose").hidden = step !== "choose";
  $("progress").hidden = step !== "progress";
  $("preview").hidden = step !== "preview";
  $("now").hidden = step !== "choose";
  $("logout").hidden = step === "progress";
}

function progress(text, value) {
  $("progress-text").textContent = text;
  $("progress-bar").value = value;
}

// ---------- Entrar ----------

function showLogin(text = "") {
  $("panel-loading").hidden = true;
  $("panel").hidden = true;
  $("login").hidden = false;
  $("login-message").textContent = text;
  $("pin").value = "";
  $("pin").focus();
}

async function showPanel() {
  $("panel-loading").hidden = true;
  $("login").hidden = true;
  $("panel").hidden = false;
  showStep(pages.length ? "preview" : "choose");
  await refreshNow().catch(report);
}

let entering = false;
$("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (entering) return;
  entering = true;
  $("login-message").textContent = "";
  try {
    await api("panel/entrar", sendJson("POST", { pin: $("pin").value }));
    say("");
    await showPanel();
  } catch (error) {
    showLogin(error.message);
  } finally {
    entering = false;
  }
});

$("pin").addEventListener("input", () => {
  $("pin").value = $("pin").value.replace(/\D/g, "");
  if ($("pin").value.length === 4) $("login").requestSubmit();
});

$("logout").addEventListener("click", async () => {
  try {
    await api("panel/salir", { method: "POST" });
    clearPages();
    showLogin();
  } catch (error) {
    report(error);
  }
});

// ---------- Predica publicada ----------

async function refreshNow() {
  const { predica } = await api("predica", { cache: "no-store" });
  $("now-empty").hidden = !!predica;
  $("now-card").hidden = !predica;
  $("confirm-remove").hidden = true;
  $("file-text").textContent = predica ? "Cambiar por otro PDF" : "Elegir PDF";
  if (!predica) return;
  const count = predica.paginas.length;
  const date = new Date(predica.fecha).toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" });
  $("now-name").textContent = predica.titulo;
  $("now-detail").textContent = `${count} ${count === 1 ? "página" : "páginas"}. Subida el ${date}.`;
  $("now-cover").src = `/api/predica/${predica.id}/1.jpg`;
}

$("remove").addEventListener("click", () => {
  $("confirm-remove").hidden = false;
  $("remove-no").focus();
});
$("remove-no").addEventListener("click", () => {
  $("confirm-remove").hidden = true;
  $("remove").focus();
});
$("remove-yes").addEventListener("click", async () => {
  $("remove-yes").disabled = true;
  try {
    await api("panel/predica", { method: "DELETE" });
    await refreshNow();
    say("Listo, la prédica ya no está en la tele.", true);
  } catch (error) {
    report(error);
  } finally {
    $("remove-yes").disabled = false;
  }
});

// ---------- Convertir el PDF ----------

function clearPages() {
  pages.forEach((page) => URL.revokeObjectURL(page.url));
  pages = [];
  $("preview-screen").textContent = "";
}

async function openPdf(file) {
  const base = new URL("../vendor/pdfjs/", import.meta.url).href;
  if (!pdfjs) {
    try {
      pdfjs = await import(base + "pdf.min.mjs");
    } catch {
      throw new PanelError("No se pudo preparar el lector de PDF. Revisa el internet y recarga la página.");
    }
    pdfjs.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  }
  try {
    return await pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      cMapUrl: base + "cmaps/",
      standardFontDataUrl: base + "standard_fonts/",
      wasmUrl: base + "wasm/",
      iccUrl: base + "iccs/",
    }).promise;
  } catch (error) {
    if (error.name === "PasswordException") throw new PanelError("Ese PDF tiene contraseña. Guárdalo sin contraseña y vuelve a elegirlo.");
    throw new PanelError("No se pudo abrir ese archivo. Revisa que sea un PDF y vuelve a elegirlo.");
  }
}

async function renderPage(pdf, number) {
  const page = await pdf.getPage(number);
  const size = page.getViewport({ scale: 1 });
  let scale = PAGE_WIDTH / size.width;
  scale = Math.min(scale, Math.sqrt(MAX_AREA / (size.width * size.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await page.render({ canvas, viewport, background: "#ffffff" }).promise;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
  const result = { blob, w: canvas.width, h: canvas.height };
  page.cleanup();
  canvas.width = canvas.height = 0; // libera la memoria del celular de inmediato
  if (!blob) throw new PanelError("El celular se quedó sin memoria. Cierra otras apps e intenta otra vez.");
  result.url = URL.createObjectURL(blob);
  return result;
}

$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  $("file").value = "";
  if (!file) return;
  say("");
  if (/\.(docx?|pptx?|pages|odt)$/i.test(file.name)) {
    say("Ese archivo no es PDF. Ábrelo, expórtalo como PDF y vuelve a elegirlo.");
    return;
  }
  clearPages();
  showStep("progress");
  progress("Abriendo el PDF…", 0);
  let pdf;
  try {
    pdf = await openPdf(file);
    if (pdf.numPages > MAX_PAGES) throw new PanelError(`El PDF tiene ${pdf.numPages} páginas y el máximo es ${MAX_PAGES}. Divídelo y sube la parte que vas a usar.`);
    for (let n = 1; n <= pdf.numPages; n++) {
      progress(`Preparando página ${n} de ${pdf.numPages}`, (n - 1) / pdf.numPages);
      pages.push(await renderPage(pdf, n));
    }
    showPreview(file.name);
  } catch (error) {
    clearPages();
    showStep("choose");
    report(error);
  } finally {
    if (pdf) pdf.destroy();
  }
});

function showPreview(fileName) {
  pages.forEach((page, index) => {
    const img = new Image();
    img.loading = "lazy";
    img.width = page.w;
    img.height = page.h;
    img.alt = "Página " + (index + 1);
    img.className = page.w > page.h ? "landscape" : "";
    img.src = page.url;
    $("preview-screen").appendChild(img);
  });
  const size = pages.reduce((sum, page) => sum + page.blob.size, 0) / 1048576;
  $("preview-detail").textContent = `${pages.length} ${pages.length === 1 ? "página" : "páginas"}, ${size.toFixed(1)} MB. Desliza para revisarlas.`;
  $("title").value = fileName.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim();
  showStep("preview");
  $("preview-screen").scrollTop = 0;
}

$("cancel").addEventListener("click", () => {
  clearPages();
  say("");
  showStep("choose");
});

// ---------- Subir ----------

async function uploadPage(id, index) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await api(`panel/pagina?id=${id}&n=${index + 1}`, {
        method: "PUT",
        headers: { "Content-Type": "image/jpeg" },
        body: pages[index].blob,
      });
    } catch (error) {
      const temporary = !error.status || error.status >= 500;
      if (!temporary || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
    }
  }
}

$("publish").addEventListener("click", async () => {
  say("");
  showStep("progress");
  progress("Subiendo…", 0);
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const total = pages.length;
  let next = 0;
  let done = 0;
  let stopped = false;
  const worker = async () => {
    while (next < total && !stopped) {
      try {
        await uploadPage(id, next++);
      } catch (error) {
        stopped = true;
        throw error;
      }
      done += 1;
      progress(`Subiendo página ${done} de ${total}`, done / total);
    }
  };
  try {
    await Promise.all([worker(), worker(), worker()]);
    await api("panel/publicar", sendJson("POST", {
      id,
      titulo: $("title").value,
      paginas: pages.map((page) => [page.w, page.h]),
    }));
    clearPages();
    showStep("choose");
    await refreshNow();
    say("Listo. En la tele ya aparece el botón “Ir a la prédica” (puede tardar hasta un minuto).", true);
  } catch (error) {
    // Se conserva la vista previa para reintentar sin volver a convertir.
    showStep(pages.length ? "preview" : "choose");
    report(error);
  }
});

window.addEventListener("beforeunload", (event) => {
  if (!$("progress").hidden) event.preventDefault();
});

api("panel/sesion").then(showPanel, (error) => showLogin(error.status === 401 ? "" : error.message));
