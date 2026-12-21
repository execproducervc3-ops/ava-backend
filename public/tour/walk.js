// Small geometry helpers for the tour page's "walk along the street" logic. Works in the browser and in Node (tests).
(function (root) {
  const R = 6371000, rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
  const norm = (a) => ((a % 360) + 360) % 360;
  function distance(a, b) {
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function bearing(a, b) {
    const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
    return norm(deg(Math.atan2(y, x)));
  }
  function angleDiff(a, b) { const d = Math.abs(norm(a) - norm(b)); return d > 180 ? 360 - d : d; }
  // The street link that leads most directly towards the target, skipping panoramas already visited. null if none is close enough to the right way.
  function pickLink(links, targetBearing, visited, maxTurn) {
    let best = null, bestDiff = 1e9;
    for (const l of links || []) {
      if (!l || l.pano == null || (visited && visited.has(l.pano))) continue;
      const d = angleDiff(l.heading, targetBearing);
      if (d < bestDiff) { best = l; bestDiff = d; }
    }
    return best && bestDiff <= (maxTurn == null ? 110 : maxTurn) ? best : null;
  }
  // How long to stay at a stop: time to read its story, between 6 and 20 seconds.
  function dwellMs(story) { return Math.min(20000, Math.max(6000, 4000 + String(story || '').length * 45)); }
  // Facing on arrival: the stop's own heading, else towards the next stop, else towards where we came from.
  function arrivalHeading(stops, i) {
    const s = stops[i];
    if (s.heading != null && !isNaN(s.heading)) return norm(Number(s.heading));
    if (stops[i + 1]) return bearing(s, stops[i + 1]);
    if (stops[i - 1]) return bearing(stops[i - 1], s);
    return 0;
  }
  const api = { distance, bearing, angleDiff, pickLink, dwellMs, arrivalHeading, norm };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TourWalk = api;
})(typeof window !== 'undefined' ? window : this);
