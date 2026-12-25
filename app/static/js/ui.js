import { ApiError } from "./api.js";

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("es-ES", {
  dateStyle: "short",
  timeStyle: "short",
});

const ERROR_MESSAGES_ES = {
  INVALID_CREDENTIALS: "Correo o contraseña incorrectos.",
  EMAIL_ALREADY_REGISTERED: "Ya existe una cuenta registrada con este correo.",
  ALIAS_ALREADY_EXISTS: "Ese alias personalizado ya está en uso. Prueba con otro.",
  RESERVED_ALIAS: "Ese alias está reservado por la plataforma y no puede usarse.",
  PRIVATE_URL_NOT_ALLOWED: "Por seguridad no se permiten URLs dirigidas a localhost o redes privadas.",
  REDIRECT_LOOP_NOT_ALLOWED: "La URL de destino no puede apuntar a este mismo dominio.",
  INVALID_URL_SCHEME: "Solo se permiten enlaces con esquema http:// o https://.",
  INVALID_URL: "La URL ingresada no es válida o contiene caracteres no permitidos.",
  INVALID_EXPIRATION: "La fecha de expiración debe ser posterior al momento actual.",
  RATE_LIMIT_EXCEEDED: "Has alcanzado el límite de solicitudes. Espera unos segundos e intenta de nuevo.",
  TOKEN_REVOKED: "Tu sesión fue cerrada o revocada. Inicia sesión nuevamente.",
  TOKEN_EXPIRED: "Tu sesión expiró. Inicia sesión nuevamente.",
  CSRF_VALIDATION_FAILED: "Validación de seguridad CSRF fallida. Recarga la página e inténtalo otra vez.",
  PAYLOAD_TOO_LARGE: "La solicitud excede el tamaño máximo permitido.",
  LINK_NOT_FOUND: "El enlace corto solicitado no existe o ya fue eliminado.",
  LINK_FORBIDDEN: "No tienes permisos para administrar este enlace.",
  LINK_EXPIRED: "Este enlace ha expirado.",
  VALIDATION_ERROR: "Revisa los campos marcados antes de enviar.",
};

export function showToast(message, variant = "info") {
  const region = document.getElementById("toast-region");
  if (!region) {
    return;
  }

  while (region.children.length >= 2) {
    region.firstElementChild?.remove();
  }

  const toast = document.createElement("div");
  const variantClass =
    variant === "error"
      ? "toast-error"
      : variant === "warn"
        ? "toast-warn"
        : variant === "ok"
          ? "toast-ok"
          : "";
  toast.className = `toast ${variantClass}`.trim();
  toast.setAttribute("role", variant === "error" ? "alert" : "status");
  toast.textContent = message;
  region.appendChild(toast);

  window.setTimeout(() => {
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), 220);
  }, 2800);
}

export async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_err) {
      // Fallback below.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();

  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch (_err) {
    copied = false;
  }
  textarea.remove();
  return copied;
}

export function sanitizeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch (_err) {
    return null;
  }
}

export function isLikelyPrivateHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    if (
      host === "localhost" ||
      host === "ip6-localhost" ||
      host === "metadata.google.internal" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.endsWith(".home.arpa")
    ) {
      return true;
    }
    if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host) || /^192\.168\./.test(host)) {
      return true;
    }
    const rfc1918 = host.match(/^172\.(\d{1,3})\./);
    if (rfc1918) {
      const octet = Number.parseInt(rfc1918[1], 10);
      if (octet >= 16 && octet <= 31) {
        return true;
      }
    }
    return false;
  } catch (_err) {
    return false;
  }
}

export function formatDateTime(isoString) {
  if (!isoString) {
    return "Sin límite";
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return DATE_TIME_FORMATTER.format(date);
}

export function isExpired(isoString) {
  if (!isoString) {
    return false;
  }
  const ts = Date.parse(isoString);
  return Number.isFinite(ts) && ts <= Date.now();
}

export function toDatetimeLocalValue(isoString) {
  if (!isoString) {
    return "";
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

export function fromDatetimeLocalToUtcIso(localValue) {
  if (!localValue) {
    return null;
  }
  const parsed = new Date(localValue);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("La fecha de expiración no es válida.");
  }
  return parsed.toISOString();
}

export function formatRelativePresetToLocal(hoursFromNow) {
  const target = new Date(Date.now() + hoursFromNow * 3_600_000);
  target.setSeconds(0, 0);
  return toDatetimeLocalValue(target.toISOString());
}

export function formatApiError(err) {
  if (err instanceof ApiError) {
    const localized = ERROR_MESSAGES_ES[err.code] || err.message;
    if (Array.isArray(err.details) && err.details.length > 0) {
      const detailSummary = err.details
        .map((item) => {
          const cleanField = String(item.field || "").replace(/^body\./, "");
          return cleanField ? `${cleanField}: ${item.message}` : item.message;
        })
        .join(" · ");
      return `${localized} (${detailSummary})`;
    }
    return localized;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return "Ocurrió un error inesperado.";
}

export function setAlertMessage(element, message) {
  if (!element) {
    return;
  }
  if (!message) {
    element.textContent = "";
    element.hidden = true;
    return;
  }
  element.textContent = message;
  element.hidden = false;
}

export function bindDialogBackdropClose(dialog) {
  if (!dialog) {
    return;
  }
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
}

export function evaluatePasswordRules(password) {
  const value = password || "";
  return {
    length: value.length >= 8,
    upper: /[A-Z]/.test(value),
    lower: /[a-z]/.test(value),
    digit: /\d/.test(value),
  };
}
