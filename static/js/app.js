const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));
const fmt = (v, d = 2) => (v == null || v === '' || !Number.isFinite(Number(v)))
  ? '—'
  : Number(v).toLocaleString(undefined, { maximumFractionDigits: d });
const mins = v => (v == null || v === '') ? '—' : fmt(Number(v) / 60) + ' min';

let beforeMap = null;
let beforeSampleLayer = null;
let beforeFocusLayer = null;
let afterMap = null;
let afterLayer = null;
let overviewChart = null;
let sensitivityChart = null;
let currentAfter = null;
let currentAfterTrip = null;
let currentGraphData = null;
let currentGraphEdges = [];
let selectedEdgeIdx = null;
let networkView = 'graph';
let networkMap = null;
let networkMapLayer = null;
let validationCache = null;
let activeTripId = null;
let lastBeforeLoaded = null;
let lastGraphLoaded = null;
let lastAfterLoaded = null;

function setActiveTrip(id) {
  const clean = String(id ?? '').trim();
  if (!clean) return;
  activeTripId = clean;
  renderActiveTripBar();
}

function renderActiveTripBar() {
  const bar = $('activeTripBar');
  if (!bar) return;
  if (!activeTripId) {
    bar.innerHTML = `<span class="trip-bar-label">ACTIVE TRIP: <b>None</b></span><button class="pill-btn" onclick="trySampleTrip()" title="Load a random connected &amp; matched trip">Sample Trip</button>`;
    return;
  }
  const activePage = document.querySelector('.page.active')?.id || 'overview';
  bar.innerHTML =
    `<span class="trip-bar-label">TRIP: <b>${esc(activeTripId)}</b></span>` +
    `<button class="pill-btn ${activePage === 'before' ? 'active' : ''}" onclick="openInStage('before', activeTripId)">01 Before</button>` +
    `<button class="pill-btn ${activePage === 'network' ? 'active' : ''}" onclick="openInStage('network', activeTripId)">02 Network</button>` +
    `<button class="pill-btn ${activePage === 'after' ? 'active' : ''}" onclick="openInStage('after', activeTripId)">03 After</button>` +
    `<button class="pill-btn" onclick="trySampleTrip()" title="Pick another random connected &amp; matched trip">New Sample</button>`;
}

async function trySampleTrip() {
  try {
    const q = activeTripId ? ('?exclude=' + encodeURIComponent(activeTripId)) : '';
    const r = await fetch('/api/sample-trip' + q);
    const j = await r.json();
    if (!r.ok || !j.trip_id) return;
    const cur = document.querySelector('.page.active')?.id;
    const target = (cur === 'before' || cur === 'network' || cur === 'after') ? cur : 'before';
    openInStage(target, j.trip_id);
  } catch (e) {
    console.error(e);
  }
}

function openInStage(page, tripId) {
  if (tripId) setActiveTrip(tripId);
  if (page === 'before' && tripId) $('tripSearch').value = tripId;
  if (page === 'network' && tripId) $('graphTrip').value = tripId;
  if (page === 'after' && tripId) $('afterTripSearch').value = tripId;
  nav(page);
}

function metric(a, b) {
  return `<div class="metric"><span>${esc(a)}</span><b>${esc(b ?? '—')}</b></div>`;
}

function nav(id) {
  document.querySelectorAll('.page').forEach(x => x.classList.toggle('active', x.id === id));
  document.querySelectorAll('.nav button').forEach(x => x.classList.toggle('active', x.dataset.page === id));
  $('crumb').textContent = id.toUpperCase();
  renderActiveTripBar();

  if (id === 'before') {
    initBefore().then(() => {
      if (activeTripId && $('tripSearch').value.trim() !== activeTripId) {
        $('tripSearch').value = activeTripId;
      }
      const wanted = $('tripSearch').value.trim();
      if (wanted && lastBeforeLoaded !== wanted) {
        findTrip();
      }
    });
  }
  if (id === 'network') {
    if (activeTripId && $('graphTrip').value.trim() !== activeTripId) {
      $('graphTrip').value = activeTripId;
    }
    const wanted = $('graphTrip').value.trim();
    if (!wanted || lastGraphLoaded !== wanted) {
      loadGraph();
    } else if (networkView === 'map' && networkMap) {
      setTimeout(() => networkMap.invalidateSize(), 100);
    }
  }
  if (id === 'after') {
    if (activeTripId && $('afterTripSearch').value.trim() !== activeTripId) {
      $('afterTripSearch').value = activeTripId;
    }
    const wanted = $('afterTripSearch').value.trim();
    if (wanted && lastAfterLoaded !== wanted) {
      findAfterTrip();
    } else if (afterMap) {
      setTimeout(() => afterMap.invalidateSize(), 100);
    }
  }
  if (id === 'validation') loadValidation();
}

document.querySelectorAll('.nav button').forEach(b => {
  b.onclick = () => nav(b.dataset.page);
});
$('tripSearch').addEventListener('keydown', e => {
  if (e.key === 'Enter') findTrip();
});
$('graphTrip').addEventListener('keydown', e => {
  if (e.key === 'Enter') loadGraph();
});
$('afterTripSearch').addEventListener('keydown', e => {
  if (e.key === 'Enter') findAfterTrip();
});

function mapNew(id) {
  if (typeof L === 'undefined') return null;
  const m = L.map(id).setView([40.735, -73.985], 12);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap'
  }).addTo(m);
  return m;
}

function valid(lat, lon) {
  return lat != null && lon != null &&
    String(lat).trim() !== '' && String(lon).trim() !== '' &&
    Number.isFinite(+lat) && Number.isFinite(+lon) &&
    Math.abs(+lat) <= 90 && Math.abs(+lon) <= 180;
}

function coords(t) {
  return [
    [+t.origin_latitude, +t.origin_longitude],
    [+t.destination_latitude, +t.destination_longitude]
  ];
}

function plotTrip(target, t, opts = {}) {
  if (!t) return false;
  const o = [t.origin_latitude, t.origin_longitude];
  const d = [t.destination_latitude, t.destination_longitude];
  if (!valid(...o) || !valid(...d)) return false;

  const oPt = [+o[0], +o[1]];
  const dPt = [+d[0], +d[1]];
  const pickupColor = opts.pickupColor || opts.color || '#F5C400';
  const dropoffColor = opts.dropoffColor ?? '#ffffff';
  const lineColor = opts.lineColor || opts.color || '#F5C400';
  const radius = opts.radius ?? 5;
  const dropoffRadius = opts.dropoffRadius ?? radius;
  const weight = opts.weight ?? 2;
  const opacity = opts.opacity ?? 0.8;
  const hasStroke = opts.stroke !== false;
  const fillOpacity = opts.fillOpacity ?? 1;
  const prefix = opts.prefix ? opts.prefix + ' · ' : '';

  const poly = L.polyline([oPt, dPt], {
    color: lineColor,
    weight,
    opacity,
    dashArray: opts.dashArray ?? null
  }).addTo(target);

  const pMarker = L.circleMarker(oPt, {
    radius,
    stroke: hasStroke,
    color: opts.strokeColor || '#171717',
    weight: hasStroke ? (opts.strokeWeight ?? 1.5) : 0,
    fillColor: pickupColor,
    fillOpacity
  }).addTo(target).bindPopup(esc(prefix + 'Pickup · ' + t.trip_id));

  const dMarker = L.circleMarker(dPt, {
    radius: dropoffRadius,
    stroke: opts.dropoffStroke !== false && (hasStroke || Boolean(opts.dropoffStroke)),
    color: opts.dropoffStroke || '#171717',
    weight: opts.dropoffStrokeWeight ?? (hasStroke ? 2 : 0),
    fillColor: dropoffColor,
    fillOpacity: opts.dropoffFillOpacity ?? fillOpacity
  }).addTo(target).bindPopup(esc(prefix + 'Drop-off · ' + t.trip_id));

  if (typeof opts.onClick === 'function') {
    [pMarker, dMarker, poly].forEach(layer => layer.on('click', () => opts.onClick(t)));
  }

  if (opts.openPopup) pMarker.openPopup();
  return true;
}

async function initBefore() {
  if (beforeMap) {
    setTimeout(() => beforeMap.invalidateSize(), 100);
    return;
  }
  beforeMap = mapNew('beforeMap');
  if (!beforeMap) {
    $('tripDetails').textContent = 'Map library unavailable (check internet connection).';
    return;
  }
  beforeSampleLayer = L.layerGroup().addTo(beforeMap);
  beforeFocusLayer = L.layerGroup().addTo(beforeMap);
  fetch('/api/trips?limit=500')
    .then(r => r.json())
    .then(j => {
      (j.trips || []).forEach(t => plotTrip(beforeSampleLayer, t, {
        radius: 4.5,
        dropoffRadius: 4,
        stroke: false,
        fillOpacity: 0.72,
        pickupColor: '#e5a800',
        dropoffColor: '#e07a38',
        lineColor: '#c9a635',
        weight: 1.4,
        opacity: 0.3,
        onClick: trip => {
          $('tripSearch').value = trip.trip_id;
          findTrip();
        }
      }));
    })
    .catch(e => console.error(e));
}

async function findTrip() {
  const id = $('tripSearch').value.trim();
  if (!id) return;
  try {
    const r = await fetch('/api/trip/' + encodeURIComponent(id));
    const t = await r.json();
    if (!r.ok) {
      lastBeforeLoaded = null;
      if (beforeFocusLayer) beforeFocusLayer.clearLayers();
      $('tripDetails').textContent = t.error || 'Trip not found';
      return;
    }
    lastBeforeLoaded = t.trip_id;
    setActiveTrip(t.trip_id);
    if (!beforeMap) await initBefore();
    if (beforeFocusLayer) {
      beforeFocusLayer.clearLayers();
      const plotted = plotTrip(beforeFocusLayer, t, {
        radius: 7.5,
        dropoffRadius: 7,
        weight: 3,
        opacity: 0.9,
        strokeWeight: 1.8,
        dropoffColor: '#ffffff',
        dropoffStroke: '#171717',
        dropoffStrokeWeight: 2.5,
        lineColor: '#e5a800'
      });
      if (plotted) {
        const [o, d] = coords(t);
        beforeMap.fitBounds([o, d], {
          padding: [45, 45],
          maxZoom: 15
        });
      }
    }
    $('tripDetails').innerHTML = `<div class="metrics">${metric('Trip ID', t.trip_id)}${metric('Passengers', fmt(t.passenger_count, 0))}${metric('Solo duration', fmt(t.solo_duration) + ' min')}${metric('Pickup time', t.pickup_time || '—')}${metric('Origin node', t.origin_node)}${metric('Destination node', t.destination_node)}</div>`;
  } catch (e) {
    lastBeforeLoaded = null;
    if (beforeFocusLayer) beforeFocusLayer.clearLayers();
    $('tripDetails').textContent = 'Could not load trip: ' + e.message;
  }
}

function setNetworkView(mode) {
  networkView = mode === 'map' ? 'map' : 'graph';
  const isMap = networkView === 'map';
  $('btnNetGraph').classList.toggle('active', !isMap);
  $('btnNetMap').classList.toggle('active', isMap);
  $('networkGraphWrap').style.display = isMap ? 'none' : 'block';
  $('networkMap').style.display = isMap ? 'block' : 'none';
  $('networkLegend').innerHTML = isMap
    ? '<span><i class="dot y"></i>Selected</span><span><i class="dot b"></i>Highlighted</span><span><i class="dot o"></i>Others</span><span><i class="dot ring"></i>Drop-off</span>'
    : '<span><i class="dot y"></i>Selected</span><span><i class="dot o"></i>Candidates</span><span>★ Max-Weight winner · Drag/scroll to pan &amp; zoom</span>';

  if (isMap) {
    if (!networkMap) {
      networkMap = mapNew('networkMap');
      if (networkMap) networkMapLayer = L.layerGroup().addTo(networkMap);
    }
    renderNetworkMap();
    if (networkMap) setTimeout(() => networkMap.invalidateSize(), 100);
  }
}

const NET_BASE_VB = { x: 0, y: 0, w: 700, h: 360 };
let netVb = { ...NET_BASE_VB };

function applyNetViewBox() {
  const svg = $('networkSvg');
  if (!svg) return;
  svg.setAttribute('viewBox', `${netVb.x.toFixed(2)} ${netVb.y.toFixed(2)} ${netVb.w.toFixed(2)} ${netVb.h.toFixed(2)}`);
}

function zoomNetwork(factor, rx = 0.5, ry = 0.5) {
  const newW = Math.min(1400, Math.max(140, netVb.w * factor));
  const newH = newW * (NET_BASE_VB.h / NET_BASE_VB.w);
  const ax = netVb.x + rx * netVb.w;
  const ay = netVb.y + ry * netVb.h;
  netVb.x = ax - rx * newW;
  netVb.y = ay - ry * newH;
  netVb.w = newW;
  netVb.h = newH;
  applyNetViewBox();
}

function resetNetworkView() {
  netVb = { ...NET_BASE_VB };
  applyNetViewBox();
}

(function initNetworkPanZoom() {
  const svg = $('networkSvg');
  if (!svg) return;
  let dragging = false;
  let didDrag = false;
  let suppressClick = false;
  let startX = 0;
  let startY = 0;
  let startVb = null;

  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    dragging = true;
    didDrag = false;
    startX = e.clientX;
    startY = e.clientY;
    startVb = { ...netVb };
    svg.classList.add('panning');
  });

  window.addEventListener('pointermove', e => {
    if (!dragging || !startVb) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!didDrag && Math.hypot(dx, dy) > 4) didDrag = true;
    if (!didDrag) return;
    netVb.x = startVb.x - dx * (startVb.w / rect.width);
    netVb.y = startVb.y - dy * (startVb.h / rect.height);
    applyNetViewBox();
  });

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    svg.classList.remove('panning');
    if (didDrag) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    }
  }
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  svg.addEventListener('click', e => {
    if (suppressClick) {
      e.stopPropagation();
      e.preventDefault();
      suppressClick = false;
    }
  }, true);

  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const rx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const ry = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const factor = e.deltaY < 0 ? 0.85 : 1.18;
    zoomNetwork(factor, rx, ry);
  }, { passive: false });
})();

function renderNetworkMap() {
  if (!networkMap || !networkMapLayer) return;
  networkMapLayer.clearLayers();
  if (!currentGraphData || !(currentGraphData.nodes || []).length) return;

  const nodes = currentGraphData.nodes || [];
  const nodeMap = {};
  nodes.forEach(n => { nodeMap[n.id] = n; });
  const centerNode = nodes.find(n => n.selected) || nodes[0];
  const selectedEdge = selectedEdgeIdx != null ? currentGraphEdges[selectedEdgeIdx] : null;
  const highlightedPartnerId = selectedEdge
    ? (selectedEdge.source === centerNode.id ? selectedEdge.target : selectedEdge.source)
    : null;

  const pts = [];
  // Other candidate routes (ultra-light orange, borderless dots)
  nodes.forEach(n => {
    if (n.selected || n.id === highlightedPartnerId) return;
    const edgeIdx = currentGraphEdges.findIndex(e => e.source === n.id || e.target === n.id);
    const ok = plotTrip(networkMapLayer, { ...n, trip_id: n.id }, {
      prefix: n.matched ? '★ Candidate' : 'Candidate',
      pickupColor: '#F47721',
      dropoffColor: '#F47721',
      stroke: false,
      fillOpacity: 0.65,
      lineColor: '#F47721',
      radius: 4.5,
      dropoffRadius: 4,
      weight: 1.5,
      opacity: 0.3,
      onClick: edgeIdx >= 0 ? () => selectEdge(edgeIdx) : null
    });
    if (ok) pts.push(...coords(n));
  });

  // Selected candidate route in crisp blue
  if (highlightedPartnerId && nodeMap[highlightedPartnerId]) {
    const pNode = nodeMap[highlightedPartnerId];
    const ok = plotTrip(networkMapLayer, { ...pNode, trip_id: pNode.id }, {
      prefix: pNode.matched ? '★ Matched Candidate' : 'Selected Candidate',
      pickupColor: '#2563EB',
      dropoffColor: '#ffffff',
      dropoffStroke: '#2563EB',
      dropoffStrokeWeight: 2.5,
      strokeColor: '#171717',
      strokeWeight: 1.6,
      lineColor: '#2563EB',
      radius: 6.5,
      dropoffRadius: 6,
      weight: 2.8,
      opacity: 0.85
    });
    if (ok) {
      pts.push(...coords(pNode));
      if (valid(centerNode.origin_latitude, centerNode.origin_longitude) &&
          valid(pNode.origin_latitude, pNode.origin_longitude)) {
        L.polyline(
          [[+centerNode.origin_latitude, +centerNode.origin_longitude],
           [+pNode.origin_latitude, +pNode.origin_longitude]],
          { color: '#171717', weight: 1.5, opacity: 0.5, dashArray: '3 4' }
        ).addTo(networkMapLayer).bindPopup(esc(`Pickup distance: ${fmt(selectedEdge.distance, 0)} m`));
      }
    }
  }

  // Focused center trip on top in crisp yellow
  if (centerNode) {
    const ok = plotTrip(networkMapLayer, { ...centerNode, trip_id: centerNode.id }, {
      prefix: 'Focused Trip',
      pickupColor: '#F5C400',
      dropoffColor: '#ffffff',
      dropoffStroke: '#171717',
      dropoffStrokeWeight: 2.5,
      strokeColor: '#171717',
      strokeWeight: 1.8,
      lineColor: '#e5a800',
      radius: 7.5,
      dropoffRadius: 7,
      weight: 3,
      opacity: 0.9
    });
    if (ok) pts.push(...coords(centerNode));
  }

  if (pts.length) {
    networkMap.fitBounds(pts, { padding: [35, 35], maxZoom: 15 });
  }
}

function drawNetwork(j) {
  const svg = $('networkSvg');
  svg.innerHTML = '';
  const allNodes = j.nodes || [];
  const allEdges = j.edges || [];
  if (!allNodes.length) {
    const msg = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    msg.setAttribute('x', '350');
    msg.setAttribute('y', '180');
    msg.setAttribute('text-anchor', 'middle');
    msg.setAttribute('fill', '#888');
    msg.textContent = 'No graph data available';
    svg.appendChild(msg);
    return 0;
  }

  const MAX_DIAGRAM_NODES = 25;
  const ns = allNodes.slice(0, MAX_DIAGRAM_NODES);
  const visibleIds = new Set(ns.map(n => n.id));
  const es = allEdges.filter(e => visibleIds.has(e.source) && visibleIds.has(e.target));
  const pos = {};
  const cx = 350;
  const cy = 180;
  const rad = Math.max(95, Math.min(140, 50 + ns.length * 4.5));
  const startAngle = ns.length <= 3 ? 0 : -Math.PI / 2;

  ns.forEach((n, i) => {
    if (i === 0 && ns.length > 1) {
      pos[n.id] = [cx, cy];
      return;
    }
    const ringCount = ns.length > 1 ? ns.length - 1 : 1;
    const idx = ns.length > 1 ? i - 1 : 0;
    const a = 2 * Math.PI * idx / ringCount + startAngle;
    pos[n.id] = [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  });

  const weights = es.map(e => Number(e.weight)).filter(Number.isFinite);
  const minW = weights.length ? Math.min(...weights) : 0;
  const maxW = weights.length ? Math.max(...weights) : 1;
  const selectedEdge = selectedEdgeIdx != null ? currentGraphEdges[selectedEdgeIdx] : null;

  es.forEach(e => {
    const a = pos[e.source];
    const b = pos[e.target];
    if (!a || !b) return;
    const isSelected = selectedEdge && e.source === selectedEdge.source && e.target === selectedEdge.target;
    const norm = maxW > minW && Number.isFinite(Number(e.weight))
      ? (Number(e.weight) - minW) / (maxW - minW)
      : 0.5;
    const strokeW = isSelected ? 3.2 : (1.2 + norm * 1.8);
    const strokeCol = isSelected ? '#2563EB' : (e.matched ? '#d9a400' : '#d6d3ca');

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', a[0]);
    line.setAttribute('y1', a[1]);
    line.setAttribute('x2', b[0]);
    line.setAttribute('y2', b[1]);
    line.setAttribute('stroke', strokeCol);
    line.setAttribute('stroke-width', strokeW.toFixed(2));
    if (e.matched && !isSelected) line.setAttribute('stroke-dasharray', '5 3');
    svg.appendChild(line);
  });

  ns.forEach(n => {
    const [x, y] = pos[n.id];
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    if (!n.selected) {
      g.style.cursor = 'pointer';
      g.addEventListener('click', () => {
        $('graphTrip').value = n.id;
        loadGraph();
      });
    }
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', x);
    c.setAttribute('cy', y);
    c.setAttribute('r', n.selected ? '11' : (n.matched ? '9' : '7.5'));
    c.setAttribute('fill', n.selected ? '#F5C400' : '#F47721');
    c.setAttribute('stroke', n.matched ? '#F5C400' : '#171717');
    c.setAttribute('stroke-width', n.matched ? '2.5' : '1.2');
    const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    txt.setAttribute('x', x);
    txt.setAttribute('y', y + 21);
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('font-size', '8.5');
    txt.setAttribute('fill', n.matched ? '#171717' : '#555');
    txt.textContent = (n.matched ? '★ ' : '') + String(n.id).slice(0, 10);
    g.appendChild(c);
    g.appendChild(txt);
    svg.appendChild(g);
  });

  return Math.max(0, allNodes.length - ns.length);
}

function selectEdge(idx) {
  const e = currentGraphEdges[idx];
  if (!e) return;
  selectedEdgeIdx = idx;
  $('edgeTable').querySelectorAll('tr.selected').forEach(r => r.classList.remove('selected'));
  const tr = $('edgeTable').querySelector(`tr[data-edge-idx="${idx}"]`);
  if (tr) tr.classList.add('selected');

  edgeInfo(e);
  if (currentGraphData) drawNetwork(currentGraphData);
  if (networkView === 'map') renderNetworkMap();
}

async function loadGraph() {
  const id = $('graphTrip').value.trim();
  if (!id) {
    $('graphNote').textContent = 'Please enter a Trip ID.';
    return;
  }
  $('graphTrip').value = id;
  try {
    const r = await fetch('/api/graph/' + encodeURIComponent(id));
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Graph request failed');
    const isNewTrip = id !== lastGraphLoaded;
    lastGraphLoaded = id;
    currentGraphData = j;
    currentGraphEdges = j.edges || [];
    selectedEdgeIdx = null;
    if (isNewTrip) resetNetworkView();
    setActiveTrip(id);

    const hiddenNeighbors = drawNetwork(j);
    let note = j.note || '';
    if (j.matched_partner) {
      note += ` Max-Weight partner: ★ ${j.matched_partner}.`;
    }
    if (hiddenNeighbors > 0) {
      note += ` (Diagram shows 24 of ${(j.nodes || []).length - 1} partner trips; all ${j.connection_count} edges appear in the table.)`;
    }
    $('graphNote').textContent = note;

    $('edgeTable').innerHTML = currentGraphEdges.map((e, idx) => {
      const starI = j.matched_partner && e.source === j.matched_partner ? '<span class="win-tag">★</span>' : '';
      const starJ = j.matched_partner && e.target === j.matched_partner ? '<span class="win-tag">★</span>' : '';
      return `<tr class="click" data-edge-idx="${idx}"><td>${esc(e.source)}${starI}</td><td>${esc(e.target)}${starJ}</td><td>${fmt(e.gap)}</td><td>${fmt(e.distance)}</td><td>${fmt(e.drive)}</td><td>${fmt(e.di)}</td><td>${fmt(e.dj)}</td><td>${fmt(e.weight, 3)}</td></tr>`;
    }).join('');

    if (currentGraphEdges.length) {
      const winIdx = currentGraphEdges.findIndex(e => e.matched);
      selectEdge(winIdx >= 0 ? winIdx : 0);
    } else {
      $('edgeSummary').style.display = 'none';
      $('edgeDetails').innerHTML = '<div class="note">This trip has no feasible direct connections.</div>';
      if (networkView === 'map') renderNetworkMap();
    }
  } catch (e) {
    lastGraphLoaded = null;
    currentGraphData = null;
    currentGraphEdges = [];
    selectedEdgeIdx = null;
    resetNetworkView();
    drawNetwork({ nodes: [], edges: [] });
    if (networkMapLayer) networkMapLayer.clearLayers();
    $('edgeTable').innerHTML = '';
    $('edgeSummary').style.display = 'none';
    $('edgeDetails').innerHTML = '<div class="note">No connection selected.</div>';
    $('graphNote').textContent = 'Error: ' + e.message;
  }
}

$('edgeTable').addEventListener('click', ev => {
  const tr = ev.target.closest('tr[data-edge-idx]');
  if (!tr) return;
  selectEdge(Number(tr.dataset.edgeIdx));
});

function edgeInfo(e) {
  const gapMin = e.gap == null ? '—' : fmt(Number(e.gap) / 60, 1) + ' min';
  const distTxt = e.distance == null ? '—' : fmt(e.distance, 0) + ' m';
  const savePct = Number(e.saving) * 100;
  const saveTxt = e.saving == null ? '—' : fmt(savePct, savePct > 0 && savePct < 0.1 ? 2 : 1) + '%';
  const maxDelaySec = Math.max(Number(e.di) || 0, Number(e.dj) || 0);
  const maxDelayTxt = fmt(maxDelaySec / 60, 1) + ' min';
  const winTxt = e.matched ? ' · ★ Matched in Max-Weight' : '';

  $('edgeSummary').style.display = 'block';
  $('edgeSummary').textContent =
    `${gapMin} apart · ${distTxt} pickup distance · saves ${saveTxt} vehicle time (max ${maxDelayTxt} delay)${winTxt}`;

  $('edgeDetails').innerHTML =
    metric('Trip i', e.source) +
    metric('Trip j', e.target) +
    metric('Pickup gap', fmt(e.gap) + ' sec') +
    metric('Origin distance', fmt(e.distance) + ' m') +
    metric('Shared drive', mins(e.drive)) +
    metric('Edge weight', fmt(e.weight, 4)) +
    metric('Saving ratio', e.saving == null ? '—' : fmt(Number(e.saving) * 100) + '%') +
    metric('Passenger delays', mins(e.di) + ' / ' + mins(e.dj));
}

async function findAfterTrip() {
  const id = $('afterTripSearch').value.trim();
  if (!id) return;
  $('afterStatus').textContent = 'Searching matching results for ' + id + '...';
  try {
    const r = await fetch('/api/matching/' + encodeURIComponent(id));
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Trip not found');
    lastAfterLoaded = id;
    currentAfterTrip = id;
    currentAfter = j;
    setActiveTrip(id);
    showAfterAlgorithm();
  } catch (e) {
    lastAfterLoaded = null;
    currentAfter = null;
    currentAfterTrip = null;
    $('afterStatus').textContent = 'Error: ' + e.message;
    $('afterCompareChips').style.display = 'none';
    $('afterCompareChips').innerHTML = '';
    $('pairMetrics').innerHTML = '';
    $('pairTrips').innerHTML = '';
    if (afterLayer) afterLayer.clearLayers();
  }
}

function renderAfterCompareChips() {
  const box = $('afterCompareChips');
  if (!box || !currentAfter) return;
  const activeAlgo = $('afterAlgo').value;
  const algos = ['Maximum Weight', 'Maximum Cardinality', 'Cardinality Then Weight'];
  box.style.display = 'flex';
  box.innerHTML = algos.map(algo => {
    const pair = currentAfter.results?.[algo];
    const activeCls = algo === activeAlgo ? ' active' : '';
    const stateHtml = pair
      ? `<span class="chip-state ok">→ ${esc(pair.partner_trip_id)}</span>`
      : `<span class="chip-state none">Unmatched</span>`;
    return `<button class="algo-chip${activeCls}" data-algo="${esc(algo)}"><b>${esc(algo)}</b>${stateHtml}</button>`;
  }).join('');
}

$('afterCompareChips').addEventListener('click', ev => {
  const btn = ev.target.closest('button[data-algo]');
  if (!btn) return;
  $('afterAlgo').value = btn.dataset.algo;
  showAfterAlgorithm();
});

function showAfterAlgorithm() {
  if (!currentAfter) return;
  renderAfterCompareChips();
  const name = $('afterAlgo').value;
  const pair = currentAfter.results?.[name];
  if (!pair) {
    $('afterStatus').innerHTML = `<b>${esc(name)}:</b> Trip ${esc(currentAfterTrip)} was not matched by this algorithm.`;
    $('pairMetrics').innerHTML = '';
    $('pairTrips').innerHTML = '';
    if (afterLayer) afterLayer.clearLayers();
    return;
  }
  $('afterStatus').innerHTML = `<b>${esc(name)}:</b> Trip ${esc(currentAfterTrip)} is matched with <b>${esc(pair.partner_trip_id)}</b>.`;
  $('pairMetrics').innerHTML =
    metric('Combined solo time', mins(pair.Solo_Time_Combined_Sec)) +
    metric('Shared drive time', mins(pair.Shared_Drive_Time_Sec)) +
    metric('Vehicle time saved', mins(pair.Vehicle_Time_Saved_Sec)) +
    metric('Saving ratio', pair.Saving_Ratio == null ? '—' : fmt(Number(pair.Saving_Ratio) * 100) + '%') +
    metric('Passenger i delay', mins(pair.Delay_i_Sec)) +
    metric('Passenger j delay', mins(pair.Delay_j_Sec)) +
    metric('Mean delay', pair.Mean_Passenger_Delay_Min == null ? '—' : fmt(pair.Mean_Passenger_Delay_Min) + ' min') +
    metric('Edge weight', fmt(pair.Edge_Weight, 4));

  const tripEntries = [
    { label: 'i', data: pair.trip_i, color: '#F5C400' },
    { label: 'j', data: pair.trip_j, color: '#2563EB' }
  ].filter(x => x.data);

  $('pairTrips').innerHTML = tripEntries.map(x =>
    `<div class="note"><b>Trip ${x.label} · ${esc(x.data.trip_id)}</b><br>Passengers: ${fmt(x.data.passenger_count, 0)} · Solo duration: ${fmt(x.data.solo_duration)} min<br>Pickup: ${esc(x.data.pickup_time || '—')}</div>`
  ).join('');

  if (!afterMap) {
    afterMap = mapNew('afterMap');
    if (afterMap) afterLayer = L.layerGroup().addTo(afterMap);
  }
  if (!afterMap || !afterLayer) return;
  afterLayer.clearLayers();
  const pts = [];
  tripEntries.forEach(x => {
    const ok = plotTrip(afterLayer, x.data, {
      prefix: 'Trip ' + x.label,
      pickupColor: x.color,
      dropoffColor: '#ffffff',
      dropoffStroke: x.color,
      dropoffStrokeWeight: 2.5,
      strokeColor: '#171717',
      strokeWeight: 1.8,
      lineColor: x.color === '#F5C400' ? '#e5a800' : x.color,
      radius: 7.5,
      dropoffRadius: 7,
      weight: 3,
      opacity: 0.85
    });
    if (ok) pts.push(...coords(x.data));
  });
  if (pts.length) afterMap.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
  setTimeout(() => afterMap.invalidateSize(), 100);
}

async function init() {
  try {
    const j = await (await fetch('/api/overview')).json();
    const g = j.graph || {};
    const st = $('dataStatus');
    if (!j.data_ready) {
      st.textContent = '● DATA NOT FOUND';
      st.classList.add('warn');
      $('overviewNote').textContent = `Data CSV files were not found in "${j.base_dir}". Place the CSV files in the "data" folder (with output CSVs in "data/outputs") or set the POOLNYC_DATA_DIR environment variable.`;
    } else {
      st.textContent = '● DATA CONNECTED';
      st.classList.remove('warn');
    }
    $('kTrips').textContent = fmt(j.trip_rows, 0);
    $('kNodes').textContent = fmt(g.Total_Nodes, 0);
    $('kEdges').textContent = fmt(g.Total_Edges ?? j.edge_rows, 0);
    const rs = j.algorithms || [];
    const mw = rs.find(x => x.Algorithm === 'Maximum Weight');
    $('kSave').textContent = mw ? fmt(mw.Vehicle_Time_Saved_Hours) + ' h' : '—';

    const degRange = (g.Minimum_Degree != null && g.Maximum_Degree != null)
      ? `${fmt(g.Minimum_Degree, 0)} / ${fmt(g.Maximum_Degree, 0)}`
      : '—';
    $('graphMetrics').innerHTML =
      metric('Graph density', g.Graph_Density == null ? '—' : Number(g.Graph_Density).toExponential(2)) +
      metric('Average / Median degree', `${fmt(g.Average_Degree, 3)} / ${fmt(g.Median_Degree, 0)}`) +
      metric('Degree range (min / max)', degRange) +
      metric('Hub nodes (deg ≥ 5)', fmt(g.Nodes_Degree_At_Least_5, 0)) +
      metric('Connected components', fmt(g.Connected_Components, 0)) +
      metric('Largest component', fmt(g.Largest_Component_Nodes, 0));

    $('overviewAlgoBody').innerHTML = rs.map(r => `
      <tr>
        <td><b>${esc(r.Algorithm)}</b></td>
        <td>${fmt(r.Selected_Pairs, 0)}</td>
        <td>${fmt(r.Matched_Trips, 0)}</td>
        <td>${fmt(r.Trip_Coverage_Percent, 2)}%</td>
        <td>${fmt(r.Total_Solo_Time_Hours, 1)}</td>
        <td>${fmt(r.Total_Shared_Time_Hours, 1)}</td>
        <td>${fmt(r.Vehicle_Time_Saved_Hours, 1)}</td>
        <td>${fmt(r.Overall_Time_Saving_Percent, 2)}%</td>
        <td>${fmt(r.Mean_Passenger_Delay_Min, 2)}</td>
      </tr>
    `).join('');

    if (overviewChart) overviewChart.destroy();
    if (typeof Chart !== 'undefined') {
      overviewChart = new Chart($('overviewChart'), {
        type: 'bar',
        data: {
          labels: rs.map(x => x.Algorithm),
          datasets: [{
            data: rs.map(x => +x.Overall_Time_Saving_Percent || 0),
            backgroundColor: ['#F5C400', '#F47721', '#333'],
            borderRadius: 7
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: true, ticks: { callback: v => v + '%' } } }
        }
      });
    }
  } catch (e) {
    console.error(e);
    $('overviewNote').textContent = 'Could not load overview data: ' + e.message;
  }
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

async function loadValidation() {
  try {
    const j = await (await fetch('/api/validation')).json();
    validationCache = j;
    const rs = j.validation || [];
    const sens = j.sensitivity || {};
    const files = j.files || [];

    const errSum = rs.reduce((acc, r) => (
      acc +
      (+r.Repeated_Endpoints || 0) +
      (+r.Duplicate_Pairs || 0) +
      (+r.Self_Loops || 0) +
      (+r.Missing_Graph_Nodes || 0) +
      (+r.Missing_Graph_Edges || 0) +
      (+r.Missing_Evaluation || 0) +
      (+r.Missing_Solo_Times || 0)
    ), 0);
    const minComp = rs.length ? Math.min(...rs.map(r => +r.Delay_Compliance_Percent || 0)) : null;
    const maxCov = rs.length ? Math.max(...rs.map(r => +r.Trip_Coverage_Percent || 0)) : null;

    $('vErrors').textContent = rs.length ? fmt(errSum, 0) : '—';
    $('vCompliance').textContent = minComp == null ? '—' : fmt(minComp, 1) + '%';
    $('vCoverage').textContent = maxCov == null ? '—' : fmt(maxCov, 2) + '%';
    $('vEdges').textContent = fmt(sens.total_edges, 0);

    $('valChecksBody').innerHTML = rs.map(r => `
      <tr>
        <td><b>${esc(r.Algorithm)}</b></td>
        <td>${fmt(r.Repeated_Endpoints, 0)}</td>
        <td>${fmt(r.Duplicate_Pairs, 0)}</td>
        <td>${fmt(r.Self_Loops, 0)}</td>
        <td>${fmt(r.Missing_Graph_Nodes, 0)}</td>
        <td>${fmt(r.Missing_Graph_Edges, 0)}</td>
        <td>${fmt(r.Missing_Evaluation, 0)}</td>
        <td><span class="badge-ok">${fmt(r.Delay_Compliance_Percent, 1)}%</span></td>
      </tr>
    `).join('') || '<tr><td colspan="8">Validation CSV not available.</td></tr>';

    const orders = sens.order_counts || [];
    $('orderMetrics').innerHTML = orders.length
      ? orders.map(o => metric(o.order, `${fmt(o.edges, 0)} (${fmt(o.percent, 1)}%)`)).join('')
      : '<div class="note">Stop-order breakdown unavailable.</div>';

    const dCuts = sens.delay_cutoffs || [];
    const gCuts = sens.gap_cutoffs || [];
    if (typeof Chart !== 'undefined') {
      if (sensitivityChart) sensitivityChart.destroy();
      sensitivityChart = new Chart($('sensitivityChart'), {
        type: 'line',
        data: {
          labels: dCuts.map(x => `≤ ${x.threshold}s`),
          datasets: [
            {
              label: 'Max Passenger Delay Cutoff (%)',
              data: dCuts.map(x => x.percent),
              borderColor: '#F47721',
              backgroundColor: 'rgba(244,119,33,.15)',
              tension: 0.25,
              fill: true
            },
            {
              label: 'Pickup Gap Cutoff (%)',
              data: gCuts.map(x => x.percent),
              borderColor: '#171717',
              backgroundColor: 'rgba(23,23,23,.08)',
              tension: 0.25,
              fill: false
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: { y: { beginAtZero: true, max: 100, ticks: { callback: v => v + '%' } } }
        }
      });
    }

    const availCount = files.filter(f => f.available).length;
    $('reportsNote').textContent = `Active data directory: ${j.base_dir} · ${availCount} of ${files.length} dataset files ready for download.`;
    $('downloadCards').innerHTML = files.map(f => `
      <div class="card">
        <div class="card-top">
          <span class="tag">${esc(f.category)}</span>
          <span class="${f.available ? 'badge-ok' : 'badge-warn'}">${f.available ? 'READY' : 'MISSING'}</span>
        </div>
        <h4>${esc(f.label)}</h4>
        <p>${esc(f.filename)}</p>
        <div class="card-foot">
          <span>${f.available ? formatBytes(f.size_bytes) : 'Unavailable'}</span>
          ${f.available
            ? `<a class="btn sm" href="${esc(f.download_url)}">Download CSV</a>`
            : '<span style="color:#aaa">Not found</span>'}
        </div>
      </div>
    `).join('');
  } catch (e) {
    console.error(e);
  }
}

function downloadJsonSummary() {
  if (!validationCache) return;
  const blob = new Blob([JSON.stringify(validationCache, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'poolnyc_research_summary.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

init();
