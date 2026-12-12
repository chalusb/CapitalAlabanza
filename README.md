# Alabanzas — Comunidad Capital

Sitio en HTML, CSS y JavaScript para seleccionar alabanzas y consultar la Biblia.

La Biblia RVR1960 se navega con libro, capítulo y versículo. Muestra el capítulo
completo y permite seguir la lectura con el control remoto.

La narración genera audio bajo demanda con Aura 2 en Cloudflare Workers AI,
con la voz Sirio en español de México. Los audios se reproducen sin guardarse permanentemente.
No se requiere Amazon Polly ni una voz instalada en Fire TV.

## Prédica

El pastor entra a `/panel` desde su celular con una clave de 4 dígitos, elige su
PDF y lo manda a la tele. En la pantalla de alabanzas aparece entonces el botón
"Ir a la prédica". Solo se guarda la última: al subir otra, reemplaza a la anterior.

- El PDF se convierte en imágenes en el celular (`js/panel.js` con pdf.js, en
  `vendor/pdfjs`) para que la Fire TV no tenga que abrirlo.
- Las imágenes viven en la carpeta `predica/` del bucket R2 `videosalabanzas`.
- Control remoto: arriba/abajo mueve media pantalla, izquierda/derecha cambia de
  página, centro cambia el tamaño y atrás regresa a las alabanzas.
- La clave es el secreto `PANEL_PIN`. Para ponerla o cambiarla:
  `npx wrangler secret put PANEL_PIN`. Cambiarla cierra las sesiones abiertas.
- Tras 5 claves incorrectas desde la misma red se bloquea la entrada 15 minutos.

Para probar en local, crea `.dev.vars` con `PANEL_PIN=` y 4 dígitos, y corre
`npx wrangler dev`.
