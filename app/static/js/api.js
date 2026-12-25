const LEGACY_STORAGE_KEYS = ["shortlink_auth_token", "shortlink_auth_email"];
const CSRF_COOKIE_NAME = "sl_csrf_token";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function readCookie(name) {
  if (!document.cookie) {
    return null;
  }
  const prefix = `${name}=`;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch (_err) {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

export class ApiError extends Error {
  constructor({ status, code, message, details = null, retryAfter = null }) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

export class ApiClient {
  constructor({ onUnauthorized = null } = {}) {
    this.onUnauthorized = onUnauthorized;
    this.user = null;
    this.purgeLegacyStorage();
  }

  purgeLegacyStorage() {
    try {
      for (const key of LEGACY_STORAGE_KEYS) {
        window.localStorage.removeItem(key);
      }
    } catch (_err) {
      // Ignore storage access errors in restricted browsing modes.
    }
  }

  get email() {
    return this.user?.email || "";
  }

  isAuthenticated() {
    return Boolean(this.user && this.user.id);
  }

  async request(
    path,
    {
      method = "GET",
      body = undefined,
      extraHeaders = {},
      notifyUnauthorized = true,
    } = {},
  ) {
    const upperMethod = method.toUpperCase();
    const headers = { ...extraHeaders };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (MUTATING_METHODS.has(upperMethod)) {
      const csrfToken = readCookie(CSRF_COOKIE_NAME);
      if (csrfToken) {
        headers["X-CSRF-Token"] = csrfToken;
      }
    }

    const response = await fetch(path, {
      method: upperMethod,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      cache: "no-store",
    });

    if (response.status === 204) {
      return null;
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch (_err) {
      payload = null;
    }

    if (!response.ok) {
      const retryHeader = response.headers.get("Retry-After");
      const retryAfter = retryHeader ? Number.parseInt(retryHeader, 10) : null;
      const errObj = payload && payload.error ? payload.error : null;

      if (response.status === 401 && notifyUnauthorized && this.isAuthenticated()) {
        this.user = null;
        if (typeof this.onUnauthorized === "function") {
          this.onUnauthorized();
        }
      }

      throw new ApiError({
        status: response.status,
        code: errObj?.code || `HTTP_${response.status}`,
        message: errObj?.message || "La solicitud no pudo completarse.",
        details: errObj?.details || null,
        retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
      });
    }

    return payload;
  }

  async getHealth() {
    const startedAt = performance.now();
    const response = await fetch("/health", {
      credentials: "same-origin",
      cache: "no-store",
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    let payload = null;
    try {
      payload = await response.json();
    } catch (_err) {
      payload = null;
    }

    return {
      ok: response.ok,
      status: response.status,
      latencyMs,
      data: payload,
    };
  }

  async checkSession() {
    if (!readCookie(CSRF_COOKIE_NAME)) {
      this.user = null;
      return null;
    }
    try {
      const profile = await this.request("/api/v1/auth/me", {
        method: "GET",
        notifyUnauthorized: false,
      });
      this.user = profile;
      return profile;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        this.user = null;
        return null;
      }
      this.user = null;
      return null;
    }
  }

  async register(email, password) {
    return this.request("/api/v1/auth/register", {
      method: "POST",
      body: { email, password },
      notifyUnauthorized: false,
    });
  }

  async login(email, password) {
    await this.request("/api/v1/auth/login", {
      method: "POST",
      body: { email, password },
      extraHeaders: { "X-Auth-Mode": "cookie" },
      notifyUnauthorized: false,
    });
    const profile = await this.request("/api/v1/auth/me", {
      method: "GET",
      notifyUnauthorized: false,
    });
    this.user = profile;
    return profile;
  }

  async logout() {
    try {
      await this.request("/api/v1/auth/logout", {
        method: "POST",
        notifyUnauthorized: false,
      });
    } finally {
      this.user = null;
    }
  }

  async createLink(payload) {
    return this.request("/api/v1/links", {
      method: "POST",
      body: payload,
    });
  }

  async listLinks({ page = 1, pageSize = 10, isActive = null } = {}) {
    const params = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
    });
    if (isActive !== null) {
      params.set("is_active", String(isActive));
    }
    return this.request(`/api/v1/links?${params.toString()}`, {
      method: "GET",
    });
  }

  async updateLink(shortCode, payload) {
    return this.request(`/api/v1/links/${encodeURIComponent(shortCode)}`, {
      method: "PATCH",
      body: payload,
    });
  }

  async deleteLink(shortCode) {
    return this.request(`/api/v1/links/${encodeURIComponent(shortCode)}`, {
      method: "DELETE",
    });
  }

  async getLinkStats(shortCode, days = 7) {
    return this.request(
      `/api/v1/links/${encodeURIComponent(shortCode)}/stats?days=${encodeURIComponent(String(days))}`,
      {
        method: "GET",
      },
    );
  }
}
