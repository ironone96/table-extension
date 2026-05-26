// MAIN world — перехватывает и fetch и XHR (axios), шлёт данные в content script

(function () {
  const LIST_API = "/api/v1/declaration/declarations";

  function dispatch(url, headers) {
    window.dispatchEvent(new CustomEvent("keden-api-call", {
      detail: { url, headers },
    }));
  }

  // ── fetch ──────────────────────────────────────────────────────────────────
  const _origFetch = window.fetch.bind(window);
  window.fetch = function (...args) {
    const url = typeof args[0] === "string" ? args[0] : (args[0]?.url ?? "");
    const init = args[1] ?? (typeof args[0] === "object" ? args[0] : {});
    if (url.includes(LIST_API) && !url.includes("actual-declaration-by-id")) {
      const hdrs = init.headers;
      let h = {};
      if (hdrs instanceof Headers) h = Object.fromEntries(hdrs.entries());
      else if (hdrs) h = { ...hdrs };
      dispatch(url, h);
    }
    return _origFetch(...args);
  };

  // ── XHR (axios) ────────────────────────────────────────────────────────────
  const _open   = XMLHttpRequest.prototype.open;
  const _setHdr = XMLHttpRequest.prototype.setRequestHeader;
  const _send   = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this._kedenUrl = url;
    this._kedenHeaders = {};
    return _open.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this._kedenHeaders) this._kedenHeaders[name] = value;
    return _setHdr.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    const url = this._kedenUrl ?? "";
    if (url.includes(LIST_API) && !url.includes("actual-declaration-by-id")) {
      dispatch(url, this._kedenHeaders ?? {});
    }
    return _send.call(this, ...args);
  };
})();
