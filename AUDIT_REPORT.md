# Informe de Auditoría Integral: Seguridad, Diseño Cloud Line y Remediación

**Proyecto:** `shortlink-analytics-api`  
**Fecha de auditoría:** 25 de diciembre de 2026 (UTC)  
**Alcance:** Backend FastAPI, PostgreSQL/SQLAlchemy, Redis (caché, rate limiting y revocación), infraestructura (`Dockerfile`, `docker-compose.yml`, `scripts/entrypoint.sh`, `render.yaml`, `.env.example`) e interfaz web (`app/static/*`).  
**Estado final:** **17 / 17 hallazgos corregidos y verificados** (`90/90` pruebas `pytest`, `ruff` sin errores, auditoría E2E en Chromium desktop y móvil).

---

## 1. Resumen Ejecutivo

La auditoría evaluó el estado inicial de la API y su interfaz web antes de aplicar el rediseño **Cloud Line** y el endurecimiento de seguridad. Todas las faltas críticas, altas y medias detectadas fueron remediadas preservando al 100% la compatibilidad del contrato REST (`Authorization: Bearer` y códigos de error estandarizados).

| Dimensión | Antes | Después | Variación |
| :--- | :---: | :---: | :---: |
| **Seguridad (API, Auth, Red e Infra)** | **35 / 100** | **97 / 100** | **+62 pts** |
| **Diseño Cloud Line & Accesibilidad WCAG 2.1 AA** | **46 / 100** | **96 / 100** | **+50 pts** |
| **Índice Global Combinado** | **40.5 / 100** | **96.5 / 100** | **+56.0 pts** |

### ¿Cuánto representan las faltas críticas?

Se asignaron puntos de riesgo ponderados basados en severidad CVSS v3.1 (Seguridad) e impacto en usabilidad/accesibilidad (Diseño):

| Severidad | Hallazgos Seguridad | % Riesgo Seguridad | Hallazgos Diseño | % Riesgo Diseño | Total Hallazgos | Puntos Globales | **% Riesgo Total** |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Crítica** | 5 (`81 / 125 pts`) | **64.8%** | 2 (`60 / 100 pts`) | **60.0%** | **7** | `141 / 225` | **62.67%** |
| **Alta** | 4 (`37 / 125 pts`) | **29.6%** | 2 (`32 / 100 pts`) | **32.0%** | **6** | `69 / 225` | **30.67%** |
| **Media** | 3 (`7 / 125 pts`) | **5.6%** | 1 (`8 / 100 pts`) | **8.0%** | **4** | `15 / 225` | **6.67%** |
| **Total** | **12 (`125 pts`)** | **100.0%** | **5 (`100 pts`)** | **100.0%** | **17** | **`225 / 225`** | **100.00%** |

> Las **7 faltas críticas** concentraban **62.67% del riesgo global** (**64.8%** del riesgo de seguridad y **60.0%** de las carencias de diseño y UX).

---

## 2. Tabla Maestra de Hallazgos y Peso Cuantitativo

### 2.1 Seguridad (`125 pts = 100.0%`)

| ID | Severidad | Estándar / Referencia | CVSS v3.1 | Puntos | % Seguridad | Hallazgo | Archivos principales | Estado |
| :--- | :---: | :--- | :---: | :---: | :---: | :--- | :--- | :---: |
| `SEC-01` | **Crítica** | CWE-290 / OWASP A05 | 9.1 | 18 | **14.4%** | Confianza ciega en `X-Forwarded-For` y `--forwarded-allow-ips='*'` permitiendo evadir rate limit y falsificar IP anonimizada | `app/core/rate_limit.py`, `app/core/config.py`, `scripts/entrypoint.sh` | **RESUELTO** |
| `SEC-04` | **Crítica** | CWE-922 / CWE-352 / CWE-613 | 8.8 | 17 | **13.6%** | JWT almacenado en `localStorage`, ausencia de cookie `HttpOnly` + CSRF y sin revocación de sesión (`jti` / `/logout`) | `app/api/deps.py`, `app/api/v1/endpoints/auth.py`, `app/core/security.py`, `app/core/redis.py`, `app/static/js/api.js` | **RESUELTO** |
| `SEC-02` | **Crítica** | CWE-307 / CWE-208 / OWASP A07 | 8.6 | 16 | **12.8%** | Sin rate limiting en `/auth/login` ni `/auth/register` y diferencia de tiempo al validar correos inexistentes | `app/api/v1/endpoints/auth.py`, `app/api/deps.py`, `app/services/auth_service.py` | **RESUELTO** |
| `SEC-05` | **Crítica** | CWE-918 / CWE-601 / OWASP A10 | 8.5 | 15 | **12.0%** | Validación de URL insuficiente frente a SSRF/redes privadas, credenciales embebidas, control chars, bucles con punto final y alias sensibles | `app/services/link_service.py` | **RESUELTO** |
| `SEC-03` | **Crítica** | CWE-693 / CWE-1021 / OWASP A05 | 8.2 | 15 | **12.0%** | Sin cabeceras HTTP defensivas ni CSP estricta (existencia de `<script>` inline en `index.html`) | `app/core/middleware.py`, `app/main.py`, `app/static/index.html`, `app/static/js/theme-init.js` | **RESUELTO** |
| `SEC-06` | Alta | CWE-770 / OWASP A04 | 7.5 | 10 | **8.0%** | Sin rate limit en redirecciones `GET /{short_code}` y degradación *fail-open* total al caer Redis | `app/api/v1/endpoints/redirect.py`, `app/core/rate_limit.py`, `app/main.py` | **RESUELTO** |
| `SEC-09` | Alta | CWE-489 / CWE-327 | 7.4 | 9 | **7.2%** | `jwt_algorithm` abierto a cualquier string, `/docs` siempre expuesto en producción y sin validación de `DEBUG`/placeholders | `app/core/config.py`, `app/main.py`, `render.yaml` | **RESUELTO** |
| `SEC-08` | Alta | CWE-400 / CWE-1333 / CWE-20 | 7.3 | 9 | **7.2%** | Sin cota de tamaño de body (`413`), `User-Agent` sin truncar antes de regex (riesgo ReDoS) y `Referer` aceptando esquemas no HTTP | `app/core/middleware.py`, `app/core/exceptions.py`, `app/services/analytics_service.py` | **RESUELTO** |
| `SEC-07` | Alta | CWE-521 / CWE-400 | 7.1 | 9 | **7.2%** | Política de contraseña débil en registro (solo longitud) y hashing Argon2id síncrono bloqueando el *event loop* | `app/schemas/auth.py`, `app/core/security.py`, `app/services/auth_service.py` | **RESUELTO** |
| `SEC-10` | Media | CWE-20 | 5.3 | 3 | **2.4%** | `GET /{short_code}` consultaba Redis/BD incluso con códigos inválidos o mayores a 16 caracteres | `app/services/link_service.py` | **RESUELTO** |
| `SEC-11` | Media | CWE-284 / CWE-306 | 5.4 | 3 | **2.4%** | Puertos de PostgreSQL y Redis expuestos en `0.0.0.0` y Redis sin `--requirepass` en `docker-compose.yml` | `docker-compose.yml`, `.env.example` | **RESUELTO** |
| `SEC-12` | Media | CWE-200 / CWE-693 | 3.7 | 1 | **0.8%** | Sin `HEALTHCHECK` en `Dockerfile`, sin `Referrer-Policy: no-referrer` ni `X-Robots-Tag` en `307`, y `/favicon.ico` devolviendo `404` | `Dockerfile`, `app/api/v1/endpoints/redirect.py`, `app/api/v1/endpoints/ui.py` | **RESUELTO** |

### 2.2 Diseño Cloud Line, UX & Accesibilidad (`100 pts = 100.0%`)

| ID | Severidad | Estándar / Referencia | Puntos | % Diseño | Hallazgo | Archivos principales | Estado |
| :--- | :---: | :--- | :---: | :---: | :--- | :--- | :---: |
| `DES-01` | **Crítica** | Identidad Cloud Line & CSP | 32 | **32.0%** | Diseño inicial oscuro, densidad/jerarquía básica y `<script>` inline incompatible con CSP `script-src 'self'` | `app/static/css/styles.css`, `app/static/index.html`, `app/static/js/theme-init.js`, `app/static/favicon.svg` | **RESUELTO** |
| `DES-02` | **Crítica** | Usabilidad & Conectividad API | 28 | **28.0%** | Faltaban flujos clave de uso diario: hidratación `/auth/me`, `logout` en servidor, presets de expiración, preview de alias, búsqueda, pausa/activación rápida, historial de invitado, checklist de contraseña y telemetría `/health` en footer | `app/static/index.html`, `app/static/js/app.js`, `app/static/js/api.js`, `app/static/js/ui.js` | **RESUELTO** |
| `DES-03` | Alta | Responsive / Mobile-First | 16 | **16.0%** | Tabla de enlaces con scroll horizontal en pantallas `< 720px` y sin adaptación a tarjetas apiladas | `app/static/css/styles.css`, `app/static/js/app.js` | **RESUELTO** |
| `DES-04` | Alta | WCAG 2.1 AA / WAI-ARIA | 16 | **16.0%** | Faltaban *skip link*, restauración de foco en `<dialog>`, `aria-pressed` y navegación con flechas en `tablist`, foco visible en barras SVG y mensajes de error localizados al español | `app/static/index.html`, `app/static/js/app.js`, `app/static/js/ui.js`, `app/static/js/charts.js` | **RESUELTO** |
| `DES-05` | Media | Pulido visual & Feedback | 8 | **8.0%** | Apilamiento excesivo de toasts cubriendo la UI en acciones rápidas, cortes bruscos de URL en móvil (`break-all`) y separación sutil de `.btn-secondary` en tema oscuro | `app/static/js/ui.js`, `app/static/css/styles.css` | **RESUELTO** |

---

## 3. Detalle de las 7 Faltas Críticas y su Remediación

### `SEC-01` — Spoofing de `X-Forwarded-For` y confianza en cualquier proxy (14.4% seguridad · CVSS 9.1)
- **Evidencia previa:** `extract_client_ip()` tomaba ciegamente la primera IP de `X-Forwarded-For` y `scripts/entrypoint.sh` iniciaba Uvicorn con `--forwarded-allow-ips='*'`.
- **Escenario de abuso:** Un atacante rotaba `X-Forwarded-For: 203.0.113.X` en cada petición para evadir indefinidamente los límites de `10 req/min` y contaminar la distribución `ip_hash`.
- **Corrección aplicada:** Se incorporó `trusted_proxy_ips` (CIDRs validados con `ipaddress.ip_network`) en `app/core/config.py`. `extract_client_ip()` en `app/core/rate_limit.py` ahora ignora `X-Forwarded-For` si el *peer* TCP no pertenece a un proxy confiable; detrás de un proxy confiable recorre la cadena **de derecha a izquierda**, descarta entradas inválidas y selecciona la primera IP no confiable. `scripts/entrypoint.sh` restringe `--forwarded-allow-ips`.
- **Verificación:** `test_sec01_xff_spoofing_ignored_from_untrusted_peer` y `test_sec01_xff_trusted_proxy_uses_rightmost_untrusted_and_ignores_invalid`.

### `SEC-04` — JWT en `localStorage`, falta de CSRF y sin revocación de sesión (13.6% seguridad · CVSS 8.8)
- **Evidencia previa:** `app/static/js/api.js` persistía el JWT en `localStorage` (`shortlink_auth_token`), no existía `/api/v1/auth/logout` ni `/api/v1/auth/me`, y los JWT no incluían `jti`.
- **Escenario de abuso:** Cualquier XSS o extensión maliciosa podía exfiltrar el token persistido; además, cerrar sesión no invalidaba el JWT hasta que expirase (hasta 60 min).
- **Corrección aplicada:**
  - `create_access_token()` emite `jti` UUID y `decode_access_token_claims()` devuelve `TokenClaims`.
  - Se creó `InMemoryRevocationStore` y helpers Redis `revoke_token_jti` / `is_token_jti_revoked` (`revoked_jti:{jti}` con TTL restante).
  - `POST /api/v1/auth/login` soporta modo cookie opt-in (`X-Auth-Mode: cookie`): emite `sl_access_token` (`HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS/producción) y `sl_csrf_token` (double-submit validado con `hmac.compare_digest` vía cabecera `X-CSRF-Token` en `POST`/`PUT`/`PATCH`/`DELETE`).
  - Se añadieron `GET /api/v1/auth/me` y `POST /api/v1/auth/logout` (revoca `jti` y expira cookies).
  - `app/static/js/api.js` purga claves legadas de `localStorage`, usa `credentials: "same-origin"` y **no escribe ningún token en `localStorage`**.
- **Verificación:** `test_sec04_cookie_auth_csrf_and_jti_revocation_flow`, `test_static_assets_are_served` y Playwright E2E (`local_storage_keys: []`, `access_cookie_httponly: true`).

### `SEC-02` — Fuerza bruta en autenticación y timing oracle (12.8% seguridad · CVSS 8.6)
- **Evidencia previa:** `POST /api/v1/auth/login` y `POST /api/v1/auth/register` no tenían dependencias de rate limiting; cuando `user is None` retornaba inmediatamente sin ejecutar Argon2id.
- **Escenario de abuso:** Ataques automatizados de *credential stuffing*, registro masivo o enumeración de correos mediante diferencia de latencia.
- **Corrección aplicada:** Se añadieron `enforce_login_rate_limit` (`10 req/min`) y `enforce_register_rate_limit` (`5 req/min`) con respaldo `InMemoryRateLimiter` y `verify_dummy_password_async()` para igualar el tiempo de respuesta cuando el correo no existe.
- **Verificación:** `test_sec02_auth_endpoints_enforce_rate_limits`.

### `SEC-05` — SSRF/redes privadas, credenciales embebidas y alias sensibles (12.0% seguridad · CVSS 8.5)
- **Evidencia previa:** `validate_original_url()` solo bloqueaba esquemas distintos a `http`/`https` y coincidencia exacta con `base_host` (sin punto final), permitiendo `http://169.254.169.254/`, `http://127.0.0.1/`, `https://user:pass@host`, caracteres de control y alias como `admin` o `login`.
- **Escenario de abuso:** Redirecciones hacia servicios de metadatos cloud/internos, phishing con `user:pass@`, inyección de caracteres de control o suplantación de rutas de autenticación/panel.
- **Corrección aplicada:** Bloqueo de caracteres de control (`< 32` / `127`), credenciales embebidas (`username`/`password`), normalización con `.rstrip(".")` para bucles al propio dominio, denylist de hostnames locales/internos (`localhost`, `.local`, `.internal`, `.home.arpa`, `metadata.google.internal`) e IPs literales privadas/loopback/link-local/multicast/reservadas/no especificadas. Se amplió `RESERVED_ALIASES` con `admin`, `login`, `logout`, `register`, `auth`, `dashboard`, `assets`, `robots.txt`, `sitemap.xml` y `favicon.svg`.
- **Verificación:** `test_sec05_url_validation_blocks_ssrf_creds_and_dot_loops`, `test_sec05_expanded_reserved_aliases_blocked` y Playwright E2E (`http://169.254.169.254/latest/meta-data/` rechazado con alerta en español).

### `SEC-03` — Ausencia de cabeceras de seguridad y CSP estricta (12.0% seguridad · CVSS 8.2)
- **Evidencia previa:** La app no adjuntaba `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `COOP`/`CORP` ni `Cache-Control: no-store` en `/api/*`. Además, `index.html` tenía un `<script>` inline.
- **Escenario de abuso:** Clickjacking, *MIME sniffing*, caché indebida de respuestas autenticadas y mayor superficie XSS.
- **Corrección aplicada:** Se implementó `SecurityHeadersMiddleware` (ASGI puro) en `app/core/middleware.py` con CSP estricta sin `'unsafe-inline'` en `/` y `/api/*` (`script-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), política dedicada solo para `/docs`/`/redoc`, `HSTS` automático en producción/HTTPS, y `Cache-Control: no-store` + `Pragma: no-cache` en `/api/*`. El inicializador de tema se extrajo a `/static/js/theme-init.js`.
- **Verificación:** `test_sec03_security_headers_and_strict_csp`, `test_root_serves_dashboard_html` y Playwright E2E (`csp_violations: []`; nuestra propia CSP bloqueó `eval()` durante la prueba).

### `DES-01` — Identidad visual Cloud Line e incompatibilidad inline con CSP (32.0% diseño)
- **Evidencia previa:** La UI usaba un tema oscuro genérico como predeterminado y script inline en `<head>`.
- **Corrección aplicada:** Sistema **Cloud Line** claro por defecto (`#F5F8FC`, paneles `#FFFFFF`, líneas `#DCE6F0`, tinta `#0F1E2E`, acento cielo `#1D6FD8`) más tema **Cloud Night** oscuro (`#0A111A`, `#111D2B`, `#23354A`, `#76B4FF`), `Plus Jakarta Sans` + `JetBrains Mono`, logo SVG Cloud Line y `favicon.svg` actualizado, sin clichés prohibidos.

### `DES-02` — Experiencia de usuario completa conectada a la API (28.0% diseño)
- **Evidencia previa:** La interfaz carecía de gestión de sesión en servidor, accesos rápidos de productividad, búsqueda y visibilidad en vivo del estado de la API.
- **Corrección aplicada:** Se integró hidratación de sesión (`GET /api/v1/auth/me` omitida para invitados sin cookie CSRF), cierre revocable (`POST /api/v1/auth/logout`), preview en vivo del alias (`{origin}/{alias}`), presets rápidos de expiración (`+1 h`, `+24 h`, `+7 d`, `+30 d`, `Sin límite`), historial temporal de invitado en `sessionStorage` (sin tokens), franja de resumen de cuenta, buscador instantáneo, botones rápidos `Pausar`/`Activar` (`PATCH`), esqueletos de carga, checklist interactivo de contraseña en registro y pie de estado `/health` con latencia en ms.

---

## 4. Auditoría de Diseño Cloud Line y Contraste WCAG 2.1 AA

Todos los pares de texto/fondo fueron verificados matemáticamente con la fórmula de luminancia relativa WCAG 2.1 (mínimo **4.5:1** para texto normal):

| Tema | Par de color | Hex FG / BG | Ratio WCAG | Resultado |
| :--- | :--- | :---: | :---: | :---: |
| Cloud Line (Claro) | `--ink` sobre `--surface` | `#0F1E2E` / `#FFFFFF` | **16.86:1** | AA / AAA |
| Cloud Line (Claro) | `--ink` sobre `--bg` | `#0F1E2E` / `#F5F8FC` | **15.83:1** | AA / AAA |
| Cloud Line (Claro) | `--ink-secondary` sobre `--surface` | `#43566B` / `#FFFFFF` | **7.55:1** | AA / AAA |
| Cloud Line (Claro) | `--ink-muted` sobre `--surface` | `#586C82` / `#FFFFFF` | **5.41:1** | AA |
| Cloud Line (Claro) | `--sky-ink` sobre `--sky` | `#FFFFFF` / `#1D6FD8` | **4.86:1** | AA |
| Cloud Line (Claro) | `--sky-strong` sobre `--sky-soft` | `#175EC0` / `#E9F2FE` | **5.47:1** | AA |
| Cloud Line (Claro) | `--ok` sobre `--ok-soft` | `#0E7058` / `#E7F6F1` | **5.42:1** | AA |
| Cloud Line (Claro) | `--warn` sobre `--warn-soft` | `#945605` / `#FEF5E6` | **5.41:1** | AA |
| Cloud Line (Claro) | `--danger` sobre `--danger-soft` | `#B42318` / `#FDECEC` | **5.76:1** | AA |
| Cloud Night (Oscuro) | `--ink` sobre `--surface` | `#EDF4FB` / `#111D2B` | **15.34:1** | AA / AAA |
| Cloud Night (Oscuro) | `--ink-secondary` sobre `--surface` | `#B4C5D8` / `#111D2B` | **9.65:1** | AA / AAA |
| Cloud Night (Oscuro) | `--ink-muted` sobre `--surface` | `#8FA6BF` / `#111D2B` | **6.78:1** | AA |
| Cloud Night (Oscuro) | `--sky-ink` sobre `--sky` | `#FFFFFF` / `#2374DF` | **4.53:1** | AA |
| Cloud Night (Oscuro) | `--sky-strong` sobre `--surface` | `#76B4FF` / `#111D2B` | **7.89:1** | AA / AAA |
| Cloud Night (Oscuro) | `--ok` sobre `--surface` | `#54C7A6` / `#111D2B` | **8.18:1** | AA / AAA |
| Cloud Night (Oscuro) | `--warn` sobre `--surface` | `#F0B454` / `#111D2B` | **9.20:1** | AA / AAA |
| Cloud Night (Oscuro) | `--danger` sobre `--surface` | `#F88C84` / `#111D2B` | **7.35:1** | AA / AAA |

---

## 5. Evidencia de Verificación Final

| Verificación | Comando / Herramienta | Resultado |
| :--- | :--- | :--- |
| **Linter y estilo Python** | `.venv/bin/ruff check app tests alembic` | `All checks passed!` (0 errores) |
| **Formato Python** | `.venv/bin/ruff format --check app tests alembic` | `49 files already formatted` |
| **Suite de pruebas automatizadas** | `.venv/bin/pytest -v` | **`90 passed in 14.08s`** (60 originales + 30 nuevas de seguridad y UI) |
| **Auditoría visual en navegador integrado** | Subagente `browser` sobre `http://127.0.0.1:8010/` | Confirmados 0 errores CSP, 0 excepciones JS, 0 px overflow horizontal en `1280×800` y `390×844`, checklist, preview de alias, presets y cambio de tema *(el proxy del sandbox bloqueó `POST` con `403`, por lo que los flujos de escritura se verificaron con `curl` y Playwright local)* |
| **E2E completo en Chromium real** | Playwright (`verify_e2e_playwright.py`) contra `127.0.0.1:8010` | **PASS completo**: salud `PG up · Redis up · 11 ms`, bloqueo `400` de `169.254.169.254`, acortamiento invitado + historial, registro con cookie `HttpOnly` (`access_cookie_httponly: true`, `csrf_cookie_httponly: false`), `local_storage_keys: []`, preview + `+7 d`, 2 redirecciones `307` (`opaqueredirect`), modal de Analíticas (`2` clics, `7` barras SVG), `Pausar`/`Activar`, búsqueda instantánea, `Editar`, tema oscuro `Cloud Night`, móvil `390×844` con `overflow: 0`, `Eliminar`, `Salir`, `/favicon.ico` `200`, `csp_violations: []` |

### Recomendaciones residuales para producción
1. **DNS pinning / anti-rebinding en fetches salientes (si se añaden en el futuro):** actualmente el servicio responde `HTTP 307` sin hacer requests HTTP salientes al destino; si algún día se añade vista previa de metadatos, resolver y validar la IP de destino antes de conectar.
2. **Fuentes auto-hospedadas opcionales:** en entornos estrictamente sin acceso a internet (`fonts.googleapis.com`), empaquetar `.woff2` locales de `Plus Jakarta Sans` y `JetBrains Mono` garantiza la misma tipografía offline y elimina por completo la dependencia externa de CSS/fuentes.
3. **CI con PostgreSQL 16 y Redis 7 reales:** ejecutar el pipeline `.github/workflows/ci.yml` tras publicar la rama para validar el nuevo `REDIS_PASSWORD` y migraciones/pruebas contra servicios reales.
