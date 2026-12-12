(function () {
  "use strict";
  // El panel ya convirtio el PDF en imagenes, asi que la tele solo las acomoda
  // una debajo de otra y se mueve entre ellas.
  var button = document.getElementById("predica-btn");
  var selection = document.getElementById("view-selection");
  var view = document.getElementById("view-predica");
  var scroller = document.getElementById("predica-scroll");
  var hint = document.getElementById("predica-hint");
  var controls = document.getElementById("predica-controls");

  var CHECK_EVERY = 60000;
  var RESUME_WITHIN = 6 * 60 * 60 * 1000;
  var STORAGE_KEY = "predica-posicion";
  var MODES = [
    { zoom: 1, label: "Ancho completo" },
    { zoom: 1.25, label: "Letra más grande" },
    { fit: true, label: "Página completa" },
  ];

  var current = null; // predica publicada, segun /api/predica
  var shown = null; // predica que esta en pantalla
  var pages = []; // { el, sheet, w, h, url, img }
  var mode = 0;
  var target = 0; // a donde va el scroll; con flechas seguidas se adelanta a la animacion
  var byHand = false; // el scroll lo esta moviendo un dedo o la rueda
  var isOpen = false;
  var loadRun = 0;
  var hintTimer, controlsTimer, saveTimer;

  // ---------- Boton en la pantalla de alabanzas ----------

  function check() {
    return fetch("/api/predica", { cache: "no-store" })
      .then(function (res) { return res.ok ? res.json() : Promise.reject(); })
      .then(function (data) {
        current = data.predica;
        if (!current && document.activeElement === button) document.getElementById("shuffle-btn").focus();
        button.hidden = !current;
      })
      .catch(function () { /* sin internet se queda como estaba */ });
  }

  function checkIfSelecting() {
    if (!document.hidden && selection.classList.contains("active")) check();
  }
  setInterval(checkIfSelecting, CHECK_EVERY);
  document.addEventListener("visibilitychange", checkIfSelecting);
  document.addEventListener("app:viewchange", function (event) {
    if (event.detail === "selection") check();
  });

  // ---------- Abrir y cerrar ----------

  button.addEventListener("click", function () {
    if (!current || isOpen) return;
    isOpen = true;
    window.showAppView("predica");
    // Con esta entrada en el historial, "Atras" del control cierra la predica
    // en vez de salirse del sitio.
    history.pushState({ predica: true }, "");
    var full = view.requestFullscreen || view.webkitRequestFullscreen;
    if (full) {
      var request = full.call(view);
      if (request && request.catch) request.catch(function () {});
    }
    if (!shown || shown.id !== current.id) build(current);
    layout();
    restore();
    scroller.focus({ preventScroll: true });
    loadAll();
    keepAwake();
    showHint("↑ ↓ mover   ·   ← → página   ·   Centro: tamaño   ·   Atrás: salir", 6000);
  });

  function close() {
    if (!isOpen) return;
    save();
    isOpen = false;
    loadRun += 1;
    releaseAwake();
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
    window.showAppView("selection");
    button.focus();
  }

  function leave() {
    if (history.state && history.state.predica) history.back();
    else close();
  }
  window.addEventListener("popstate", close);

  // ---------- Paginas ----------

  function build(predica) {
    pages.forEach(function (page) { if (page.url) URL.revokeObjectURL(page.url); });
    shown = predica;
    mode = 0;
    scroller.textContent = "";
    pages = predica.paginas.map(function (size, index) {
      var el = document.createElement("div");
      var sheet = document.createElement("div");
      el.className = "predica-page";
      sheet.className = "predica-sheet";
      sheet.setAttribute("role", "img");
      sheet.setAttribute("aria-label", "Página " + (index + 1));
      el.appendChild(sheet);
      scroller.appendChild(el);
      return { el: el, sheet: sheet, w: size[0], h: size[1], url: null, img: null };
    });
  }

  function layout() {
    var W = scroller.clientWidth;
    var H = scroller.clientHeight;
    pages.forEach(function (page) {
      var whole = Math.min(W / page.w, H / page.h);
      // Las diapositivas horizontales siempre se ven enteras; las hojas
      // verticales usan todo el ancho para que la letra se lea de lejos.
      var landscape = page.w > page.h;
      var scale = landscape || MODES[mode].fit ? whole : (W / page.w) * MODES[mode].zoom;
      page.sheet.style.width = Math.round(page.w * scale) + "px";
      page.sheet.style.height = Math.round(page.h * scale) + "px";
      page.el.style.height = Math.max(H, Math.round(page.h * scale)) + "px";
    });
  }

  function pageAt(y) {
    for (var i = pages.length - 1; i > 0; i--) {
      if (pages[i].el.offsetTop <= y + 2) return i;
    }
    return 0;
  }

  // Descarga todo el documento en orden, empezando por la pagina visible. Se
  // guarda en memoria para que la predica siga aunque se caiga el internet.
  function loadAll() {
    var run = ++loadRun;
    var predica = shown;
    var failures = 0;
    function next() {
      if (run !== loadRun) return;
      var start = pageAt(target);
      var index = -1;
      for (var i = 0; i < pages.length && index === -1; i++) {
        var candidate = (start + i) % pages.length;
        if (!pages[candidate].url) index = candidate;
      }
      if (index === -1) return;
      fetch("/api/predica/" + predica.id + "/" + (index + 1) + ".jpg")
        .then(function (res) {
          if (res.status === 404) throw new Error("reemplazada");
          if (!res.ok) throw new Error("red");
          return res.blob();
        })
        .then(function (blob) {
          if (predica !== shown) return;
          failures = 0;
          pages[index].url = URL.createObjectURL(blob);
          paint();
          next();
        })
        .catch(function (error) {
          if (run !== loadRun) return;
          if (error.message === "reemplazada") {
            showHint("El pastor cambió la prédica. Sal y vuelve a entrar para ver la nueva.", 10000);
            return;
          }
          failures += 1;
          if (failures === 2) showHint("Sin conexión. Sigo intentando cargar las páginas que faltan.", 6000);
          setTimeout(next, Math.min(1000 * failures, 10000));
        });
    }
    next();
  }

  // Solo las paginas cercanas se dibujan: una Fire TV no aguanta tener todo el
  // PDF descomprimido en memoria.
  function paint() {
    var here = pageAt(target);
    pages.forEach(function (page, index) {
      var near = Math.abs(index - here) <= 2;
      if (near && page.url && !page.img) {
        page.img = new Image();
        page.img.alt = "";
        page.img.decoding = "async";
        page.img.src = page.url;
        page.sheet.appendChild(page.img);
      } else if (!near && page.img) {
        page.img.remove();
        page.img = null;
      }
    });
  }

  // ---------- Movimiento ----------

  function goTo(y, instant) {
    byHand = false;
    target = Math.max(0, Math.min(Math.round(y), scroller.scrollHeight - scroller.clientHeight));
    var still = instant || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({ top: target, behavior: still ? "auto" : "smooth" });
    paint();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
  }

  // Avanza media pantalla para que siempre quede a la vista lo que se estaba
  // leyendo, y se detiene justo en el final y el inicio de cada pagina.
  function step(direction) {
    var H = scroller.clientHeight;
    var index = pageAt(target);
    var top = pages[index].el.offsetTop;
    var last = top + pages[index].el.offsetHeight - H;
    if (direction > 0) {
      if (target < last - 4) return goTo(Math.min(target + H / 2, last));
      if (index === pages.length - 1) return showHint("Fin de la prédica", 1800);
      return turn(1);
    }
    if (target > top + 4) return goTo(Math.max(target - H / 2, top));
    if (index > 0) goTo(top - H);
  }

  function turn(direction) {
    var index = pageAt(target);
    // A media pagina, "anterior" regresa primero al inicio de esa misma pagina
    var next = direction < 0 && target > pages[index].el.offsetTop + 4 ? index : index + direction;
    if (next < 0 || next >= pages.length) return;
    goTo(pages[next].el.offsetTop, true);
    showHint("Página " + (next + 1) + " de " + pages.length, 1200);
  }

  function position() {
    var index = pageAt(target);
    var el = pages[index].el;
    return { page: index, part: (target - el.offsetTop) / el.offsetHeight };
  }

  function goToPosition(place) {
    var el = pages[Math.min(place.page, pages.length - 1)].el;
    goTo(el.offsetTop + Math.min(place.part * el.offsetHeight, el.offsetHeight - scroller.clientHeight), true);
  }

  function changeSize() {
    var place = position();
    mode = (mode + 1) % MODES.length;
    layout();
    goToPosition(place);
    showHint(MODES[mode].label, 1500);
  }

  // ---------- Recordar donde iba ----------

  function save() {
    if (!isOpen || !pages.length) return;
    var place = position();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        id: shown.id, page: place.page, part: place.part, mode: mode, at: Date.now(),
      }));
    } catch (e) { /* sin almacenamiento empieza desde el inicio */ }
  }

  function restore() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch (e) { /* igual */ }
    if (saved && saved.id === shown.id && Date.now() - saved.at < RESUME_WITHIN) {
      mode = MODES[saved.mode] ? saved.mode : 0;
      layout();
      goToPosition(saved);
    } else {
      goTo(0, true);
    }
  }

  // ---------- Control remoto, teclado, dedo y cursor ----------

  var KEYS = {
    ArrowDown: function () { step(1); },
    ArrowUp: function () { step(-1); },
    PageDown: function () { step(1); },
    PageUp: function () { step(-1); },
    " ": function () { step(1); },
    ArrowRight: function () { turn(1); },
    ArrowLeft: function () { turn(-1); },
    Enter: changeSize,
    Escape: leave,
    Backspace: leave,
    GoBack: leave,
  };

  // En captura y antes que la navegacion de app.js, que moveria el foco.
  window.addEventListener("keydown", function (event) {
    if (!isOpen || !KEYS[event.key] || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat && (event.key === "Enter" || KEYS[event.key] === leave)) return;
    KEYS[event.key]();
  }, true);

  function showHint(text, duration) {
    hint.textContent = text;
    hint.classList.add("visible");
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { hint.classList.remove("visible"); }, duration);
  }

  function showControls() {
    controls.classList.add("visible");
    clearTimeout(controlsTimer);
    controlsTimer = setTimeout(function () { controls.classList.remove("visible"); }, 4000);
  }
  ["pointermove", "pointerdown"].forEach(function (type) {
    view.addEventListener(type, showControls, { passive: true });
  });

  [["predica-close", leave], ["predica-zoom", changeSize],
    ["predica-up", function () { step(-1); }], ["predica-down", function () { step(1); }]].forEach(function (pair) {
    document.getElementById(pair[0]).addEventListener("click", function () {
      pair[1]();
      if (isOpen) scroller.focus({ preventScroll: true });
    });
  });

  // Si lo mueven con el dedo o la rueda, las flechas siguen desde ahi.
  ["wheel", "touchmove"].forEach(function (type) {
    scroller.addEventListener(type, function () { byHand = true; }, { passive: true });
  });
  scroller.addEventListener("scroll", function () {
    if (!byHand || !isOpen) return;
    target = scroller.scrollTop;
    paint();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
  }, { passive: true });

  // Entrar a pantalla completa cambia el tamano: se reacomoda sin perder el lugar.
  window.addEventListener("resize", function () {
    if (!isOpen) return;
    var place = position();
    layout();
    goToPosition(place);
  });

  // ---------- Que la tele no se duerma durante la predica ----------

  var wakeLock = null;
  function keepAwake() {
    if (!navigator.wakeLock || !isOpen || document.hidden) return;
    navigator.wakeLock.request("screen").then(function (lock) {
      if (!isOpen) return lock.release();
      wakeLock = lock;
    }).catch(function () { /* depende entonces del ajuste de la tele */ });
  }
  function releaseAwake() {
    if (wakeLock) wakeLock.release().catch(function () {});
    wakeLock = null;
  }
  document.addEventListener("visibilitychange", keepAwake);

  // Si recargaron con la predica abierta, se limpia esa entrada del historial.
  if (history.state && history.state.predica) history.replaceState(null, "");
  check();
})();
