// Green Lane: confirmations tied to a line follow that line when lines move.
// Some of a broker's confirmations are kept by line number: "pref4" claims the CARICOM certificate for line 5,
// "wt2" confirms line 3's weight, and so on. When lines move (a batch drop taken back out, documents merged), each
// confirmation must move with its line, or a duty-free claim lands on a different line (found by fuzzing real
// entries, Dec 2026). Confirmations whose line is gone are dropped, so the broker is asked again.
// Shared by the page (window.LineAcks) and the tests (require). No network, no storage.
(function (root) {
  // check ids that carry a line index (greenlane-core.js): the index, then for 'alt' a suffix
  const RE = /^(pref|mdc|wt|veh|ccl|lref|lpartial|mixed|origin|ttorigin)(\d+)$|^(alt)(\d+)(_.*)$/;
  // from[newIndex] = the line's old index (undefined for a new line)
  function remap(acks, from) {
    const out = {};
    for (const [id, v] of Object.entries(acks || {})) {
      const m = RE.exec(id);
      if (!m) { out[id] = v; continue; }
      const pre = m[1] || m[3], old = +(m[2] || m[4]), suf = m[5] || '', ni = from.indexOf(old);
      if (ni >= 0) out[pre + ni + suf] = v;
    }
    return out;
  }
  const api = { remap, RE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LineAcks = api;
})(typeof window !== 'undefined' ? window : this);
