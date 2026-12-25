import { ApiClient, ApiError } from "./api.js";
import { renderBreakdownBars, renderDailyClicksChart } from "./charts.js";
import {
  bindDialogBackdropClose,
  copyToClipboard,
  evaluatePasswordRules,
  formatApiError,
  formatDateTime,
  formatRelativePresetToLocal,
  fromDatetimeLocalToUtcIso,
  isExpired,
  isLikelyPrivateHost,
  sanitizeHttpUrl,
  setAlertMessage,
  showToast,
  toDatetimeLocalValue,
} from "./ui.js";

const THEME_STORAGE_KEY = "shortlink_theme";
const GUEST_HISTORY_KEY = "shortlink_guest_history";
const PAGE_SIZE = 10;
const MAX_GUEST_HISTORY = 5;

const state = {
  filter: "all",
  searchQuery: "",
  page: 1,
  total: 0,
  totalPages: 0,
  links: [],
  authMode: "login",
  editingShortCode: null,
  deletingShortCode: null,
  statsShortCode: null,
  statsDays: 7,
  rateLimitTimerId: null,
  lastFocusedElement: null,
};

const api = new ApiClient({
  onUnauthorized: () => {
    renderAuthState();
    showToast("Tu sesión expiró. Inicia sesión nuevamente.", "warn");
  },
});

const dom = {
  themeToggle: document.getElementById("theme-toggle"),
  healthBtn: document.getElementById("health-btn"),
  healthDot: document.getElementById("health-dot"),
  healthLabel: document.getElementById("health-label"),
  footerPgStatus: document.getElementById("footer-pg-status"),
  footerRedisStatus: document.getElementById("footer-redis-status"),
  footerLatency: document.getElementById("footer-latency"),
  authGuestActions: document.getElementById("auth-guest-actions"),
  authUserActions: document.getElementById("auth-user-actions"),
  authUserEmail: document.getElementById("auth-user-email"),
  openLoginBtn: document.getElementById("open-login-btn"),
  openRegisterBtn: document.getElementById("open-register-btn"),
  guestLoginBtn: document.getElementById("guest-login-btn"),
  guestRegisterBtn: document.getElementById("guest-register-btn"),
  logoutBtn: document.getElementById("logout-btn"),
  rateLimitTier: document.getElementById("rate-limit-tier"),
  rateLimitBanner: document.getElementById("rate-limit-banner"),
  rateLimitBannerText: document.getElementById("rate-limit-banner-text"),
  aliasPreviewPill: document.getElementById("alias-preview-pill"),
  shortenForm: document.getElementById("shorten-form"),
  originalUrlInput: document.getElementById("original-url-input"),
  urlInlineHint: document.getElementById("url-inline-hint"),
  customAliasInput: document.getElementById("custom-alias-input"),
  aliasInlineHint: document.getElementById("alias-inline-hint"),
  expiresAtInput: document.getElementById("expires-at-input"),
  shortenError: document.getElementById("shorten-error"),
  shortenSubmitBtn: document.getElementById("shorten-submit-btn"),
  shortenResult: document.getElementById("shorten-result"),
  resultShortUrl: document.getElementById("result-short-url"),
  resultCopyBtn: document.getElementById("result-copy-btn"),
  resultOpenBtn: document.getElementById("result-open-btn"),
  resultStatsBtn: document.getElementById("result-stats-btn"),
  guestHistorySection: document.getElementById("guest-history-section"),
  guestHistoryList: document.getElementById("guest-history-list"),
  clearGuestHistoryBtn: document.getElementById("clear-guest-history-btn"),
  linksTotalBadge: document.getElementById("links-total-badge"),
  linksToolbar: document.getElementById("links-toolbar"),
  linksSearchInput: document.getElementById("links-search-input"),
  linksGuestState: document.getElementById("links-guest-state"),
  linksAuthState: document.getElementById("links-auth-state"),
  summaryTotal: document.getElementById("summary-total"),
  summaryActive: document.getElementById("summary-active"),
  summaryInactive: document.getElementById("summary-inactive"),
  linksLoading: document.getElementById("links-loading"),
  linksEmptyState: document.getElementById("links-empty-state"),
  linksEmptyTitle: document.getElementById("links-empty-title"),
  linksEmptyDesc: document.getElementById("links-empty-desc"),
  linksTableWrap: document.getElementById("links-table-wrap"),
  linksTbody: document.getElementById("links-tbody"),
  refreshLinksBtn: document.getElementById("refresh-links-btn"),
  paginationBar: document.getElementById("pagination-bar"),
  paginationInfo: document.getElementById("pagination-info"),
  prevPageBtn: document.getElementById("prev-page-btn"),
  nextPageBtn: document.getElementById("next-page-btn"),
  authDialog: document.getElementById("auth-dialog"),
  authTabLogin: document.getElementById("auth-tab-login"),
  authTabRegister: document.getElementById("auth-tab-register"),
  authForm: document.getElementById("auth-form"),
  authEmailInput: document.getElementById("auth-email-input"),
  authPasswordInput: document.getElementById("auth-password-input"),
  togglePasswordBtn: document.getElementById("toggle-password-btn"),
  passwordRules: document.getElementById("password-rules"),
  ruleLength: document.getElementById("rule-length"),
  ruleUpper: document.getElementById("rule-upper"),
  ruleLower: document.getElementById("rule-lower"),
  ruleDigit: document.getElementById("rule-digit"),
  authError: document.getElementById("auth-error"),
  authSubmitBtn: document.getElementById("auth-submit-btn"),
  editDialog: document.getElementById("edit-dialog"),
  editDialogCode: document.getElementById("edit-dialog-code"),
  editForm: document.getElementById("edit-form"),
  editUrlInput: document.getElementById("edit-url-input"),
  editActiveInput: document.getElementById("edit-active-input"),
  editExpiresInput: document.getElementById("edit-expires-input"),
  editClearExpiresInput: document.getElementById("edit-clear-expires-input"),
  editError: document.getElementById("edit-error"),
  editSubmitBtn: document.getElementById("edit-submit-btn"),
  deleteDialog: document.getElementById("delete-dialog"),
  deleteTargetCode: document.getElementById("delete-target-code"),
  deleteError: document.getElementById("delete-error"),
  confirmDeleteBtn: document.getElementById("confirm-delete-btn"),
  statsDialog: document.getElementById("stats-dialog"),
  statsSubtitle: document.getElementById("stats-subtitle"),
  statsError: document.getElementById("stats-error"),
  refreshStatsBtn: document.getElementById("refresh-stats-btn"),
  kpiTotalClicks: document.getElementById("kpi-total-clicks"),
  kpiWindowClicks: document.getElementById("kpi-window-clicks"),
  kpiTopBrowser: document.getElementById("kpi-top-browser"),
  kpiTopReferer: document.getElementById("kpi-top-referer"),
  statsPeriodLabel: document.getElementById("stats-period-label"),
  statsDailyChart: document.getElementById("stats-daily-chart"),
  statsBrowsers: document.getElementById("stats-browsers"),
  statsOs: document.getElementById("stats-os"),
  statsDevices: document.getElementById("stats-devices"),
  statsReferers: document.getElementById("stats-referers"),
};

function openModal(dialog) {
  state.lastFocusedElement =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!dialog.open) {
    dialog.showModal();
  }
}

function bindDialogFocusRestore(dialog) {
  dialog.addEventListener("close", () => {
    const target = state.lastFocusedElement;
    state.lastFocusedElement = null;
    if (target && target.isConnected) {
      target.focus();
    }
  });
}

function updateThemeToggleLabel() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  dom.themeToggle.textContent = current === "dark" ? "Tema: Oscuro" : "Tema: Claro";
  dom.themeToggle.setAttribute(
    "aria-label",
    current === "dark" ? "Cambiar a tema claro Cloud Line" : "Cambiar a tema oscuro Cloud Night",
  );
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch (_err) {
    // Ignore storage failures.
  }
  updateThemeToggleLabel();
}

function readGuestHistory() {
  try {
    const raw = window.sessionStorage.getItem(GUEST_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_err) {
    return [];
  }
}

function saveGuestHistory(items) {
  try {
    window.sessionStorage.setItem(GUEST_HISTORY_KEY, JSON.stringify(items.slice(0, MAX_GUEST_HISTORY)));
  } catch (_err) {
    // Ignore storage errors.
  }
}

function pushGuestHistoryItem(created) {
  const existing = readGuestHistory().filter((item) => item.short_code !== created.short_code);
  existing.unshift({
    short_code: created.short_code,
    short_url: created.short_url,
    original_url: created.original_url,
    created_at: created.created_at,
  });
  saveGuestHistory(existing);
  renderGuestHistory();
}

function renderGuestHistory() {
  if (api.isAuthenticated()) {
    dom.guestHistorySection.hidden = true;
    return;
  }
  const items = readGuestHistory();
  dom.guestHistoryList.replaceChildren();
  if (items.length === 0) {
    dom.guestHistorySection.hidden = true;
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "guest-history-row";

    const meta = document.createElement("div");
    meta.className = "guest-history-meta";

    const linkEl = document.createElement("a");
    linkEl.className = "code-link mono";
    linkEl.href = `/${encodeURIComponent(item.short_code)}`;
    linkEl.target = "_blank";
    linkEl.rel = "noopener noreferrer";
    linkEl.textContent = `/${item.short_code}`;

    const dest = document.createElement("span");
    dest.className = "guest-history-dest";
    dest.textContent = item.original_url;
    dest.title = item.original_url;

    meta.append(linkEl, dest);

    const actions = document.createElement("div");
    actions.className = "row-actions";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn btn-ghost btn-sm";
    copyBtn.textContent = "Copiar";
    copyBtn.setAttribute("aria-label", `Copiar enlace corto ${item.short_code}`);
    copyBtn.addEventListener("click", async () => {
      const ok = await copyToClipboard(`${window.location.origin}/${item.short_code}`);
      showToast(ok ? "Enlace copiado al portapapeles." : "No se pudo copiar.", ok ? "ok" : "warn");
    });

    const openBtn = document.createElement("a");
    openBtn.className = "btn btn-secondary btn-sm";
    openBtn.href = `/${encodeURIComponent(item.short_code)}`;
    openBtn.target = "_blank";
    openBtn.rel = "noopener noreferrer";
    openBtn.textContent = "Abrir 307";

    actions.append(copyBtn, openBtn);
    row.append(meta, actions);
    dom.guestHistoryList.appendChild(row);
  }
  dom.guestHistorySection.hidden = false;
}

async function refreshHealth() {
  dom.healthDot.className = "status-dot status-dot-muted";
  dom.healthLabel.textContent = "Verificando API...";
  dom.footerPgStatus.className = "status-footer-val mono";
  dom.footerRedisStatus.className = "status-footer-val mono";

  try {
    const health = await api.getHealth();
    const services = health.data?.services;
    if (!services && !health.ok) {
      dom.healthDot.className = "status-dot status-dot-error";
      dom.healthLabel.textContent = `Error HTTP ${health.status}`;
      dom.footerPgStatus.textContent = "—";
      dom.footerRedisStatus.textContent = "—";
      dom.footerLatency.textContent = `${health.latencyMs} ms`;
      return;
    }

    const pg = services?.postgres || "down";
    const redis = services?.redis || "down";

    dom.footerPgStatus.textContent = pg;
    dom.footerPgStatus.classList.add(pg === "up" ? "is-ok" : "is-error");
    dom.footerRedisStatus.textContent = redis;
    dom.footerRedisStatus.classList.add(redis === "up" ? "is-ok" : "is-warn");
    dom.footerLatency.textContent = `${health.latencyMs} ms`;

    if (health.ok && pg === "up" && redis === "up") {
      dom.healthDot.className = "status-dot status-dot-ok";
      dom.healthLabel.textContent = `PG up · Redis up · ${health.latencyMs} ms`;
    } else {
      dom.healthDot.className = "status-dot status-dot-warn";
      dom.healthLabel.textContent = `Degradado · PG ${pg} / Redis ${redis}`;
    }
  } catch (_err) {
    dom.healthDot.className = "status-dot status-dot-error";
    dom.healthLabel.textContent = "API sin respuesta";
    dom.footerPgStatus.textContent = "offline";
    dom.footerPgStatus.classList.add("is-error");
    dom.footerRedisStatus.textContent = "offline";
    dom.footerRedisStatus.classList.add("is-error");
    dom.footerLatency.textContent = "—";
  }
}

function startRateLimitCountdown(seconds) {
  if (state.rateLimitTimerId !== null) {
    window.clearInterval(state.rateLimitTimerId);
    state.rateLimitTimerId = null;
  }

  let remaining = Math.max(1, Number(seconds) || 60);
  const updateBanner = () => {
    dom.rateLimitBannerText.textContent = `Límite de solicitudes alcanzado (HTTP 429). Podrás crear otro enlace en ${remaining}s.`;
    dom.rateLimitBanner.hidden = false;
  };

  updateBanner();
  state.rateLimitTimerId = window.setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      window.clearInterval(state.rateLimitTimerId);
      state.rateLimitTimerId = null;
      dom.rateLimitBanner.hidden = true;
      return;
    }
    updateBanner();
  }, 1000);
}

function updateShortenerHints() {
  const rawUrl = dom.originalUrlInput.value.trim();
  if (!rawUrl) {
    dom.urlInlineHint.textContent = "Solo se permiten esquemas http:// y https:// hacia hosts públicos.";
    dom.urlInlineHint.className = "field-hint";
  } else if (!sanitizeHttpUrl(rawUrl)) {
    dom.urlInlineHint.textContent = "Incluye una URL válida iniciando con http:// o https://.";
    dom.urlInlineHint.className = "field-hint is-error";
  } else if (isLikelyPrivateHost(rawUrl)) {
    dom.urlInlineHint.textContent = "Bloqueado por seguridad: no se permiten hosts locales ni redes privadas.";
    dom.urlInlineHint.className = "field-hint is-error";
  } else {
    dom.urlInlineHint.textContent = "Formato de URL correcto.";
    dom.urlInlineHint.className = "field-hint is-ok";
  }

  const alias = dom.customAliasInput.value.trim();
  if (!alias) {
    dom.aliasPreviewPill.hidden = true;
    dom.aliasInlineHint.textContent = "Letras, números, guion y guion bajo.";
    dom.aliasInlineHint.className = "field-hint";
  } else if (!/^[A-Za-z0-9_-]{3,16}$/.test(alias)) {
    dom.aliasPreviewPill.hidden = true;
    dom.aliasInlineHint.textContent = "Usa entre 3 y 16 caracteres [A-Za-z0-9_-].";
    dom.aliasInlineHint.className = "field-hint is-error";
  } else {
    dom.aliasPreviewPill.textContent = `${window.location.origin}/${alias}`;
    dom.aliasPreviewPill.hidden = false;
    dom.aliasInlineHint.textContent = `Alias disponible para validar (${alias.length}/16).`;
    dom.aliasInlineHint.className = "field-hint is-ok";
  }
}

function updatePasswordChecklist() {
  if (state.authMode !== "register") {
    dom.passwordRules.hidden = true;
    return;
  }
  dom.passwordRules.hidden = false;
  const rules = evaluatePasswordRules(dom.authPasswordInput.value);
  dom.ruleLength.classList.toggle("is-met", rules.length);
  dom.ruleUpper.classList.toggle("is-met", rules.upper);
  dom.ruleLower.classList.toggle("is-met", rules.lower);
  dom.ruleDigit.classList.toggle("is-met", rules.digit);
}

function renderAuthState() {
  const authed = api.isAuthenticated();
  dom.authGuestActions.hidden = authed;
  dom.authUserActions.hidden = !authed;
  dom.authUserEmail.textContent = authed ? api.email : "";
  dom.rateLimitTier.textContent = authed
    ? "Autenticado · 30 req/min"
    : "Anónimo · 10 req/min";

  dom.linksGuestState.hidden = authed;
  dom.linksAuthState.hidden = !authed;
  dom.linksToolbar.hidden = !authed;

  if (!authed) {
    state.links = [];
    state.total = 0;
    state.totalPages = 0;
    state.searchQuery = "";
    dom.linksSearchInput.value = "";
    dom.linksTotalBadge.textContent = "0";
    dom.summaryTotal.textContent = "0";
    dom.summaryActive.textContent = "0";
    dom.summaryInactive.textContent = "0";
    dom.shortenResult.hidden = true;
    dom.resultStatsBtn.hidden = true;
    renderGuestHistory();
  } else {
    dom.guestHistorySection.hidden = true;
    void loadLinks();
  }
}

function openAuthDialog(mode = "login") {
  setAuthMode(mode);
  setAlertMessage(dom.authError, "");
  dom.authForm.reset();
  dom.authPasswordInput.type = "password";
  dom.togglePasswordBtn.textContent = "Ver";
  dom.togglePasswordBtn.setAttribute("aria-pressed", "false");
  updatePasswordChecklist();
  openModal(dom.authDialog);
  dom.authEmailInput.focus();
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isLogin = mode === "login";
  dom.authTabLogin.classList.toggle("is-active", isLogin);
  dom.authTabRegister.classList.toggle("is-active", !isLogin);
  dom.authTabLogin.setAttribute("aria-selected", String(isLogin));
  dom.authTabRegister.setAttribute("aria-selected", String(!isLogin));
  dom.authTabLogin.tabIndex = isLogin ? 0 : -1;
  dom.authTabRegister.tabIndex = isLogin ? -1 : 0;
  dom.authForm.setAttribute("aria-labelledby", isLogin ? "auth-tab-login" : "auth-tab-register");
  dom.authPasswordInput.autocomplete = isLogin ? "current-password" : "new-password";
  dom.authPasswordInput.placeholder = isLogin ? "Ingresa tu contraseña" : "Mínimo 8 caracteres";
  dom.authSubmitBtn.textContent = isLogin ? "Iniciar sesión" : "Crear cuenta";
  setAlertMessage(dom.authError, "");
  updatePasswordChecklist();
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  setAlertMessage(dom.authError, "");

  const email = dom.authEmailInput.value.trim();
  const password = dom.authPasswordInput.value;
  if (!email || !password) {
    setAlertMessage(dom.authError, "Completa tu correo y contraseña.");
    return;
  }

  dom.authSubmitBtn.disabled = true;
  try {
    if (state.authMode === "register") {
      const rules = evaluatePasswordRules(password);
      if (!rules.length || !rules.upper || !rules.lower || !rules.digit) {
        setAlertMessage(
          dom.authError,
          "La contraseña debe tener al menos 8 caracteres, mayúscula, minúscula y número.",
        );
        return;
      }
      await api.register(email, password);
      await api.login(email, password);
      showToast("Cuenta creada y sesión iniciada de forma segura.", "ok");
    } else {
      await api.login(email, password);
      showToast("Sesión iniciada correctamente.", "ok");
    }
    dom.authDialog.close();
    renderAuthState();
  } catch (err) {
    setAlertMessage(dom.authError, formatApiError(err));
  } finally {
    dom.authSubmitBtn.disabled = false;
  }
}

async function handleShortenSubmit(event) {
  event.preventDefault();
  setAlertMessage(dom.shortenError, "");

  const originalUrl = dom.originalUrlInput.value.trim();
  const customAlias = dom.customAliasInput.value.trim();
  const expiresLocal = dom.expiresAtInput.value;

  if (!originalUrl || !sanitizeHttpUrl(originalUrl)) {
    setAlertMessage(dom.shortenError, "Ingresa una URL válida que inicie con http:// o https://.");
    dom.originalUrlInput.focus();
    return;
  }

  const payload = { original_url: originalUrl };
  if (customAlias) {
    payload.custom_alias = customAlias;
  }
  if (expiresLocal) {
    try {
      payload.expires_at = fromDatetimeLocalToUtcIso(expiresLocal);
    } catch (err) {
      setAlertMessage(dom.shortenError, formatApiError(err));
      return;
    }
  }

  dom.shortenSubmitBtn.disabled = true;
  try {
    const created = await api.createLink(payload);
    const localRedirectPath = `/${encodeURIComponent(created.short_code)}`;
    const displayShortUrl = `${window.location.origin}${localRedirectPath}`;

    dom.resultShortUrl.textContent = displayShortUrl;
    dom.resultShortUrl.href = localRedirectPath;
    dom.resultOpenBtn.href = localRedirectPath;
    dom.resultCopyBtn.dataset.url = displayShortUrl;
    dom.resultCopyBtn.textContent = "Copiar";
    dom.resultStatsBtn.dataset.code = created.short_code;
    dom.resultStatsBtn.hidden = !api.isAuthenticated();
    dom.shortenResult.hidden = false;

    dom.shortenForm.reset();
    updateShortenerHints();
    showToast(`Enlace /${created.short_code} creado correctamente.`, "ok");

    if (api.isAuthenticated()) {
      state.page = 1;
      await loadLinks();
    } else {
      pushGuestHistoryItem({
        ...created,
        short_url: displayShortUrl,
      });
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 429 && err.retryAfter) {
      startRateLimitCountdown(err.retryAfter);
    }
    setAlertMessage(dom.shortenError, formatApiError(err));
  } finally {
    dom.shortenSubmitBtn.disabled = false;
  }
}

async function handleQuickToggleLink(link, buttonEl) {
  const nextActive = !link.is_active;
  buttonEl.disabled = true;
  try {
    await api.updateLink(link.short_code, { is_active: nextActive });
    showToast(
      nextActive
        ? `Enlace /${link.short_code} reactivado.`
        : `Enlace /${link.short_code} pausado e invalidado en Redis.`,
      "ok",
    );
    await loadLinks();
  } catch (err) {
    showToast(formatApiError(err), "error");
    buttonEl.disabled = false;
  }
}

function buildLinkRow(link) {
  const tr = document.createElement("tr");

  const codeTd = document.createElement("td");
  codeTd.setAttribute("data-label", "Código");
  const codeLink = document.createElement("a");
  codeLink.className = "code-link mono";
  codeLink.href = `/${encodeURIComponent(link.short_code)}`;
  codeLink.target = "_blank";
  codeLink.rel = "noopener noreferrer";
  codeLink.textContent = `/${link.short_code}`;
  codeTd.appendChild(codeLink);

  const destTd = document.createElement("td");
  destTd.className = "dest-cell";
  destTd.setAttribute("data-label", "Destino");
  const destSpan = document.createElement("span");
  destSpan.className = "dest-url";
  destSpan.textContent = link.original_url;
  destSpan.title = link.original_url;
  destTd.appendChild(destSpan);

  const statusTd = document.createElement("td");
  statusTd.setAttribute("data-label", "Estado");
  const statusBadge = document.createElement("span");
  if (!link.is_active) {
    statusBadge.className = "badge badge-muted";
    statusBadge.textContent = "Pausado";
  } else if (isExpired(link.expires_at)) {
    statusBadge.className = "badge badge-warn";
    statusBadge.textContent = "Expirado";
  } else {
    statusBadge.className = "badge badge-ok";
    statusBadge.textContent = "Activo";
  }
  statusTd.appendChild(statusBadge);

  const expTd = document.createElement("td");
  expTd.className = "mono";
  expTd.setAttribute("data-label", "Expiración");
  expTd.textContent = formatDateTime(link.expires_at);

  const actionsTd = document.createElement("td");
  actionsTd.className = "col-actions";
  actionsTd.setAttribute("data-label", "Acciones");
  const actionsWrap = document.createElement("div");
  actionsWrap.className = "row-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "btn btn-ghost btn-sm";
  copyBtn.textContent = "Copiar";
  copyBtn.setAttribute("aria-label", `Copiar enlace ${link.short_code}`);
  copyBtn.addEventListener("click", async () => {
    const fullUrl = `${window.location.origin}/${encodeURIComponent(link.short_code)}`;
    const ok = await copyToClipboard(fullUrl);
    if (ok) {
      copyBtn.textContent = "Copiado ✓";
      window.setTimeout(() => {
        copyBtn.textContent = "Copiar";
      }, 1500);
    }
    showToast(ok ? "URL copiada al portapapeles." : "No se pudo copiar.", ok ? "ok" : "warn");
  });

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "btn btn-ghost btn-sm";
  toggleBtn.textContent = link.is_active ? "Pausar" : "Activar";
  toggleBtn.setAttribute(
    "aria-label",
    link.is_active ? `Pausar enlace ${link.short_code}` : `Activar enlace ${link.short_code}`,
  );
  toggleBtn.addEventListener("click", () => {
    void handleQuickToggleLink(link, toggleBtn);
  });

  const statsBtn = document.createElement("button");
  statsBtn.type = "button";
  statsBtn.className = "btn btn-secondary btn-sm";
  statsBtn.textContent = "Analíticas";
  statsBtn.setAttribute("aria-label", `Ver analíticas de ${link.short_code}`);
  statsBtn.addEventListener("click", () => {
    void openStatsDialog(link.short_code);
  });

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "btn btn-ghost btn-sm";
  editBtn.textContent = "Editar";
  editBtn.setAttribute("aria-label", `Editar enlace ${link.short_code}`);
  editBtn.addEventListener("click", () => {
    openEditDialog(link);
  });

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "btn btn-danger-ghost btn-sm";
  deleteBtn.textContent = "Eliminar";
  deleteBtn.setAttribute("aria-label", `Eliminar enlace ${link.short_code}`);
  deleteBtn.addEventListener("click", () => {
    openDeleteDialog(link.short_code);
  });

  actionsWrap.append(copyBtn, toggleBtn, statsBtn, editBtn, deleteBtn);
  actionsTd.appendChild(actionsWrap);

  tr.append(codeTd, destTd, statusTd, expTd, actionsTd);
  return tr;
}

function renderFilteredLinks() {
  const query = state.searchQuery.trim().toLowerCase();
  const visibleLinks = query
    ? state.links.filter(
        (link) =>
          link.short_code.toLowerCase().includes(query) ||
          link.original_url.toLowerCase().includes(query),
      )
    : state.links;

  let activeCount = 0;
  let inactiveOrExpiredCount = 0;
  for (const link of state.links) {
    if (link.is_active && !isExpired(link.expires_at)) {
      activeCount += 1;
    } else {
      inactiveOrExpiredCount += 1;
    }
  }
  dom.summaryTotal.textContent = String(state.total);
  dom.summaryActive.textContent = String(activeCount);
  dom.summaryInactive.textContent = String(inactiveOrExpiredCount);

  dom.linksTbody.replaceChildren();
  if (visibleLinks.length === 0) {
    dom.linksTableWrap.hidden = true;
    dom.paginationBar.hidden = !query ? true : state.links.length === 0;
    dom.linksEmptyTitle.textContent = query
      ? "Sin coincidencias en esta página"
      : "No hay enlaces en esta vista";
    dom.linksEmptyDesc.textContent = query
      ? `No se encontraron enlaces que coincidan con "${state.searchQuery.trim()}".`
      : "Crea un enlace arriba o cambia el filtro de estado.";
    dom.linksEmptyState.hidden = false;
    return;
  }

  dom.linksEmptyState.hidden = true;
  for (const link of visibleLinks) {
    dom.linksTbody.appendChild(buildLinkRow(link));
  }
  dom.linksTableWrap.hidden = false;
  dom.paginationInfo.textContent = query
    ? `Mostrando ${visibleLinks.length} de ${state.links.length} en página ${state.page} · ${state.total} en total`
    : `Página ${state.page} de ${Math.max(1, state.totalPages)} · ${state.total} en total`;
  dom.prevPageBtn.disabled = state.page <= 1;
  dom.nextPageBtn.disabled = state.page >= state.totalPages;
  dom.paginationBar.hidden = false;
}

async function loadLinks() {
  if (!api.isAuthenticated()) {
    return;
  }

  dom.linksLoading.hidden = false;
  dom.linksEmptyState.hidden = true;
  dom.linksTableWrap.hidden = true;
  dom.paginationBar.hidden = true;

  const isActive =
    state.filter === "active" ? true : state.filter === "inactive" ? false : null;

  try {
    const data = await api.listLinks({
      page: state.page,
      pageSize: PAGE_SIZE,
      isActive,
    });
    state.links = data.items || [];
    state.total = Number(data.total ?? 0);
    state.totalPages = Number(data.total_pages ?? 0);
    state.page = Number(data.page ?? state.page);
    dom.linksTotalBadge.textContent = String(state.total);
    renderFilteredLinks();
  } catch (err) {
    if (api.isAuthenticated()) {
      showToast(formatApiError(err), "error");
    }
  } finally {
    dom.linksLoading.hidden = true;
  }
}

function openEditDialog(link) {
  state.editingShortCode = link.short_code;
  dom.editDialogCode.textContent = `/${link.short_code}`;
  dom.editUrlInput.value = link.original_url;
  dom.editActiveInput.checked = Boolean(link.is_active);
  dom.editExpiresInput.value = toDatetimeLocalValue(link.expires_at);
  dom.editClearExpiresInput.checked = !link.expires_at;
  dom.editExpiresInput.disabled = dom.editClearExpiresInput.checked;
  setAlertMessage(dom.editError, "");
  openModal(dom.editDialog);
  dom.editUrlInput.focus();
}

async function handleEditSubmit(event) {
  event.preventDefault();
  if (!state.editingShortCode) {
    return;
  }
  setAlertMessage(dom.editError, "");

  const originalUrl = dom.editUrlInput.value.trim();
  if (!originalUrl || !sanitizeHttpUrl(originalUrl)) {
    setAlertMessage(dom.editError, "Ingresa una URL válida con esquema http:// o https://.");
    return;
  }

  const payload = {
    original_url: originalUrl,
    is_active: dom.editActiveInput.checked,
  };

  if (dom.editClearExpiresInput.checked) {
    payload.expires_at = null;
  } else if (dom.editExpiresInput.value) {
    try {
      payload.expires_at = fromDatetimeLocalToUtcIso(dom.editExpiresInput.value);
    } catch (err) {
      setAlertMessage(dom.editError, formatApiError(err));
      return;
    }
  }

  dom.editSubmitBtn.disabled = true;
  try {
    await api.updateLink(state.editingShortCode, payload);
    dom.editDialog.close();
    showToast(`Enlace /${state.editingShortCode} actualizado e invalidado en Redis.`, "ok");
    await loadLinks();
  } catch (err) {
    setAlertMessage(dom.editError, formatApiError(err));
  } finally {
    dom.editSubmitBtn.disabled = false;
  }
}

function openDeleteDialog(shortCode) {
  state.deletingShortCode = shortCode;
  dom.deleteTargetCode.textContent = `/${shortCode}`;
  setAlertMessage(dom.deleteError, "");
  openModal(dom.deleteDialog);
  dom.confirmDeleteBtn.focus();
}

async function handleConfirmDelete() {
  if (!state.deletingShortCode) {
    return;
  }
  setAlertMessage(dom.deleteError, "");
  dom.confirmDeleteBtn.disabled = true;

  try {
    const code = state.deletingShortCode;
    await api.deleteLink(code);
    dom.deleteDialog.close();
    if (dom.resultStatsBtn.dataset.code === code) {
      dom.shortenResult.hidden = true;
    }
    showToast(`Enlace /${code} eliminado.`, "ok");
    if (state.links.length === 1 && state.page > 1) {
      state.page -= 1;
    }
    await loadLinks();
  } catch (err) {
    setAlertMessage(dom.deleteError, formatApiError(err));
  } finally {
    dom.confirmDeleteBtn.disabled = false;
  }
}

function clearStatsDisplay() {
  dom.kpiTotalClicks.textContent = "—";
  dom.kpiWindowClicks.textContent = "—";
  dom.kpiTopBrowser.textContent = "—";
  dom.kpiTopReferer.textContent = "—";
  const loadingMsg = document.createElement("p");
  loadingMsg.className = "chart-empty";
  loadingMsg.textContent = "Cargando telemetría...";
  dom.statsDailyChart.replaceChildren(loadingMsg);
  dom.statsBrowsers.replaceChildren();
  dom.statsOs.replaceChildren();
  dom.statsDevices.replaceChildren();
  dom.statsReferers.replaceChildren();
}

async function openStatsDialog(shortCode) {
  state.statsShortCode = shortCode;
  dom.statsSubtitle.textContent = `/${shortCode}`;
  clearStatsDisplay();
  openModal(dom.statsDialog);
  await loadStats();
}

async function loadStats() {
  if (!state.statsShortCode) {
    return;
  }
  setAlertMessage(dom.statsError, "");
  dom.statsPeriodLabel.textContent = `Últimos ${state.statsDays} días`;
  dom.refreshStatsBtn.disabled = true;

  try {
    const stats = await api.getLinkStats(state.statsShortCode, state.statsDays);
    dom.statsSubtitle.textContent = `/${stats.short_code} -> ${stats.original_url}`;
    const windowClicks = (stats.clicks_by_day || []).reduce(
      (sum, item) => sum + item.clicks,
      0,
    );

    dom.kpiTotalClicks.textContent = String(stats.total_clicks);
    dom.kpiWindowClicks.textContent = String(windowClicks);
    dom.kpiTopBrowser.textContent = stats.top_browsers?.[0]?.label || "—";
    dom.kpiTopReferer.textContent = stats.top_referers?.[0]?.label || "—";

    renderDailyClicksChart(dom.statsDailyChart, stats.clicks_by_day, state.statsDays);
    renderBreakdownBars(dom.statsBrowsers, stats.top_browsers);
    renderBreakdownBars(dom.statsOs, stats.top_os);
    renderBreakdownBars(dom.statsDevices, stats.top_devices);
    renderBreakdownBars(dom.statsReferers, stats.top_referers);
  } catch (err) {
    dom.statsDailyChart.replaceChildren();
    setAlertMessage(dom.statsError, formatApiError(err));
  } finally {
    dom.refreshStatsBtn.disabled = false;
  }
}

function bindEvents() {
  updateThemeToggleLabel();
  dom.themeToggle.addEventListener("click", toggleTheme);
  dom.healthBtn.addEventListener("click", () => {
    void refreshHealth();
  });

  dom.openLoginBtn.addEventListener("click", () => openAuthDialog("login"));
  dom.openRegisterBtn.addEventListener("click", () => openAuthDialog("register"));
  dom.guestLoginBtn.addEventListener("click", () => openAuthDialog("login"));
  dom.guestRegisterBtn.addEventListener("click", () => openAuthDialog("register"));
  dom.logoutBtn.addEventListener("click", async () => {
    dom.logoutBtn.disabled = true;
    try {
      await api.logout();
      renderAuthState();
      showToast("Sesión cerrada y token revocado.", "ok");
    } finally {
      dom.logoutBtn.disabled = false;
    }
  });

  dom.authTabLogin.addEventListener("click", () => setAuthMode("login"));
  dom.authTabRegister.addEventListener("click", () => setAuthMode("register"));
  for (const tab of [dom.authTabLogin, dom.authTabRegister]) {
    tab.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const nextTab = tab === dom.authTabLogin ? dom.authTabRegister : dom.authTabLogin;
        setAuthMode(nextTab.dataset.authMode || "login");
        nextTab.focus();
      }
    });
  }

  dom.togglePasswordBtn.addEventListener("click", () => {
    const showing = dom.authPasswordInput.type === "text";
    dom.authPasswordInput.type = showing ? "password" : "text";
    dom.togglePasswordBtn.textContent = showing ? "Ver" : "Ocultar";
    dom.togglePasswordBtn.setAttribute("aria-pressed", String(!showing));
    dom.togglePasswordBtn.setAttribute(
      "aria-label",
      showing ? "Mostrar contraseña" : "Ocultar contraseña",
    );
  });

  dom.authPasswordInput.addEventListener("input", updatePasswordChecklist);
  dom.authForm.addEventListener("submit", (event) => {
    void handleAuthSubmit(event);
  });

  dom.originalUrlInput.addEventListener("input", updateShortenerHints);
  dom.customAliasInput.addEventListener("input", updateShortenerHints);
  dom.shortenForm.addEventListener("submit", (event) => {
    void handleShortenSubmit(event);
  });

  for (const chip of document.querySelectorAll("[data-expiry-preset]")) {
    chip.addEventListener("click", () => {
      const val = chip.dataset.expiryPreset;
      if (val === "clear") {
        dom.expiresAtInput.value = "";
      } else {
        dom.expiresAtInput.value = formatRelativePresetToLocal(Number(val));
      }
    });
  }

  for (const chip of document.querySelectorAll("[data-edit-expiry-preset]")) {
    chip.addEventListener("click", () => {
      dom.editClearExpiresInput.checked = false;
      dom.editExpiresInput.disabled = false;
      dom.editExpiresInput.value = formatRelativePresetToLocal(Number(chip.dataset.editExpiryPreset));
    });
  }

  dom.clearGuestHistoryBtn.addEventListener("click", () => {
    saveGuestHistory([]);
    renderGuestHistory();
    showToast("Historial de sesión limpiado.");
  });

  dom.resultCopyBtn.addEventListener("click", async () => {
    const url = dom.resultCopyBtn.dataset.url || dom.resultShortUrl.textContent;
    if (!url) {
      return;
    }
    const ok = await copyToClipboard(url);
    if (ok) {
      dom.resultCopyBtn.textContent = "Copiado ✓";
      window.setTimeout(() => {
        dom.resultCopyBtn.textContent = "Copiar";
      }, 1500);
    }
    showToast(ok ? "URL copiada al portapapeles." : "No se pudo copiar.", ok ? "ok" : "warn");
  });

  dom.resultStatsBtn.addEventListener("click", () => {
    const code = dom.resultStatsBtn.dataset.code;
    if (code) {
      void openStatsDialog(code);
    }
  });

  dom.linksSearchInput.addEventListener("input", () => {
    state.searchQuery = dom.linksSearchInput.value;
    renderFilteredLinks();
  });

  for (const filterBtn of document.querySelectorAll("[data-filter]")) {
    filterBtn.addEventListener("click", () => {
      state.filter = filterBtn.dataset.filter || "all";
      state.page = 1;
      for (const btn of document.querySelectorAll("[data-filter]")) {
        const active = btn === filterBtn;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      }
      void loadLinks();
    });
  }

  dom.refreshLinksBtn.addEventListener("click", () => {
    void loadLinks();
  });
  dom.prevPageBtn.addEventListener("click", () => {
    if (state.page > 1) {
      state.page -= 1;
      void loadLinks();
    }
  });
  dom.nextPageBtn.addEventListener("click", () => {
    if (state.page < state.totalPages) {
      state.page += 1;
      void loadLinks();
    }
  });

  dom.editClearExpiresInput.addEventListener("change", () => {
    const cleared = dom.editClearExpiresInput.checked;
    dom.editExpiresInput.disabled = cleared;
    if (cleared) {
      dom.editExpiresInput.value = "";
    }
  });
  dom.editForm.addEventListener("submit", (event) => {
    void handleEditSubmit(event);
  });

  dom.confirmDeleteBtn.addEventListener("click", () => {
    void handleConfirmDelete();
  });

  for (const daysBtn of document.querySelectorAll("[data-stats-days]")) {
    daysBtn.addEventListener("click", () => {
      const nextDays = Number.parseInt(daysBtn.dataset.statsDays || "7", 10);
      state.statsDays = nextDays === 30 ? 30 : 7;
      for (const btn of document.querySelectorAll("[data-stats-days]")) {
        const active = btn === daysBtn;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      }
      void loadStats();
    });
  }
  dom.refreshStatsBtn.addEventListener("click", () => {
    void loadStats();
  });

  for (const closeBtn of document.querySelectorAll("[data-close-dialog]")) {
    closeBtn.addEventListener("click", () => {
      const targetId = closeBtn.dataset.closeDialog;
      const dialog = targetId ? document.getElementById(targetId) : null;
      if (dialog instanceof HTMLDialogElement) {
        dialog.close();
      }
    });
  }

  for (const dialog of [dom.authDialog, dom.editDialog, dom.deleteDialog, dom.statsDialog]) {
    bindDialogBackdropClose(dialog);
    bindDialogFocusRestore(dialog);
  }
}

async function bootstrap() {
  bindEvents();
  updateShortenerHints();
  await Promise.all([api.checkSession(), refreshHealth()]);
  renderAuthState();
}

void bootstrap();
