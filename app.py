import math
import os
import random
from functools import lru_cache
from pathlib import Path

import pandas as pd
from flask import Flask, abort, jsonify, render_template, request, send_file

PROJECT_ROOT = Path(__file__).resolve().parent

DATA_MARKERS = (
    "taxi_trips_mapped.csv",
    "taxi_trips_routed.csv",
    os.path.join("outputs", "shareability_graph_edges.csv"),
    os.path.join("outputs", "final_algorithm_validation.csv"),
    os.path.join("outputs", "final_graph_structure_summary.csv"),
)

TRIP_COLS = [
    "trip_id", "origin_longitude", "origin_latitude",
    "destination_longitude", "destination_latitude",
    "pickup_time", "dropoff_time", "passenger_count",
    "solo_duration", "origin_node", "destination_node",
]
EDGE_COLS = [
    "trip_id_i", "trip_id_j", "pickup_gap_sec", "origin_distance_m",
    "combined_passengers", "best_order", "best_shared_drive_sec",
    "best_delay_i_sec", "best_delay_j_sec", "best_saving_ratio",
    "best_weight", "pair_feasible",
]
DETAIL_COLS = [
    "trip_id_i", "trip_id_j", "pair_key", "Evaluation_Found",
    "Solo_Time_Combined_Sec", "Shared_Drive_Time_Sec",
    "Vehicle_Time_Saved_Sec", "Delay_i_Sec", "Delay_j_Sec",
    "Mean_Passenger_Delay_Min", "Saving_Ratio", "Edge_Weight",
    "Delay_Compliant",
]

app = Flask(
    __name__,
    template_folder=str(PROJECT_ROOT / "templates"),
    static_folder=str(PROJECT_ROOT / "static"),
)


def resolve_base_dir():
    """Resolve the data directory from env, local data dir, or project root."""
    env_dir = os.environ.get("POOLNYC_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()

    for candidate in (PROJECT_ROOT / "data", PROJECT_ROOT):
        if any((candidate / marker).exists() for marker in DATA_MARKERS):
            return candidate
    return PROJECT_ROOT / "data"


BASE = resolve_base_dir()
OUT = BASE / "outputs"
TRIP_PATH = None
EDGE_PATH = OUT / "shareability_graph_edges.csv"
DETAIL_PATHS = {}
VALIDATION = OUT / "final_algorithm_validation.csv"
GRAPH_SUMMARY = OUT / "final_graph_structure_summary.csv"


def clear_caches():
    """Clear all cached CSV DataFrames and lookup indexes."""
    for fn in (
        trips, edges, details, validation, graph_summary,
        trip_index, sensitivity_summary, sample_connected_trip_ids,
    ):
        fn.cache_clear()


def configure_paths(base_dir=None):
    """Configure active data paths and reset cached datasets."""
    global BASE, OUT, TRIP_PATH, EDGE_PATH, DETAIL_PATHS, VALIDATION, GRAPH_SUMMARY
    BASE = Path(base_dir).expanduser() if base_dir is not None else resolve_base_dir()
    OUT = BASE / "outputs"
    TRIP_PATH = next(
        (p for p in (BASE / "taxi_trips_mapped.csv", BASE / "taxi_trips_routed.csv") if p.exists()),
        None,
    )
    EDGE_PATH = OUT / "shareability_graph_edges.csv"
    DETAIL_PATHS = {
        "Maximum Weight": OUT / "final_detail_maximum_weight.csv",
        "Maximum Cardinality": OUT / "final_detail_maximum_cardinality.csv",
        "Cardinality Then Weight": OUT / "final_detail_cardinality_then_weight.csv",
    }
    VALIDATION = OUT / "final_algorithm_validation.csv"
    GRAPH_SUMMARY = OUT / "final_graph_structure_summary.csv"
    clear_caches()


def read_csv(path, cols=None):
    """Safely read a CSV file, filtering to known columns when provided."""
    if not path or not path.exists():
        return pd.DataFrame()
    try:
        if cols is not None:
            col_set = set(cols)
            return pd.read_csv(path, usecols=lambda c: c in col_set, low_memory=False)
        return pd.read_csv(path, low_memory=False)
    except Exception:
        return pd.DataFrame()


@lru_cache(1)
def trips():
    d = read_csv(TRIP_PATH, TRIP_COLS)
    if "trip_id" in d.columns:
        d = d.dropna(subset=["trip_id"]).copy()
        d["trip_id"] = d["trip_id"].astype(str).str.strip()
        d = d[d["trip_id"] != ""].drop_duplicates("trip_id")
    for c in (
        "origin_longitude", "origin_latitude", "destination_longitude",
        "destination_latitude", "passenger_count", "solo_duration",
    ):
        if c in d.columns:
            d[c] = pd.to_numeric(d[c], errors="coerce")
    return d


@lru_cache(1)
def edges():
    d = read_csv(EDGE_PATH, EDGE_COLS)
    for c in (
        "pickup_gap_sec", "origin_distance_m", "combined_passengers",
        "best_shared_drive_sec", "best_delay_i_sec", "best_delay_j_sec",
        "best_saving_ratio", "best_weight",
    ):
        if c in d.columns:
            d[c] = pd.to_numeric(d[c], errors="coerce")
    for c in ("trip_id_i", "trip_id_j"):
        if c in d.columns:
            d = d.dropna(subset=[c]).copy()
            d[c] = d[c].astype(str).str.strip()
    return d


@lru_cache(3)
def details(name):
    d = read_csv(DETAIL_PATHS.get(name), DETAIL_COLS)
    for c in (
        "Solo_Time_Combined_Sec", "Shared_Drive_Time_Sec",
        "Vehicle_Time_Saved_Sec", "Delay_i_Sec", "Delay_j_Sec",
        "Mean_Passenger_Delay_Min", "Saving_Ratio", "Edge_Weight",
    ):
        if c in d.columns:
            d[c] = pd.to_numeric(d[c], errors="coerce")
    for c in ("trip_id_i", "trip_id_j"):
        if c in d.columns:
            d = d.dropna(subset=[c]).copy()
            d[c] = d[c].astype(str).str.strip()
    return d


@lru_cache(1)
def validation():
    return read_csv(VALIDATION)


@lru_cache(1)
def graph_summary():
    return read_csv(GRAPH_SUMMARY)


def native(v):
    """Convert numpy/pandas scalars and non-finite floats into JSON-safe Python values."""
    try:
        if v is None or pd.isna(v):
            return None
    except (TypeError, ValueError):
        pass
    val = v.item() if hasattr(v, "item") else v
    if isinstance(val, float) and not math.isfinite(val):
        return None
    return val


def deep_native(obj):
    if isinstance(obj, dict):
        return {k: deep_native(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [deep_native(v) for v in obj]
    return native(obj)


def safe_num(v):
    try:
        if v is None or isinstance(v, bool):
            return None
        x = float(v)
        if not math.isfinite(x):
            return None
        if x != 0.0 and abs(x) < 1e-3:
            return float(f"{x:.6g}")
        return round(x, 4)
    except (TypeError, ValueError):
        return None


def records(d, limit=500):
    if d.empty:
        return []
    return [deep_native(x) for x in d.head(limit).to_dict("records")]


@lru_cache(1)
def trip_index():
    """Build an O(1) pandas hash index over trip_id without copying millions of dicts."""
    d = trips()
    if d.empty or "trip_id" not in d.columns:
        return pd.DataFrame()
    return d.set_index("trip_id", drop=False)


def trip_lookup(tid):
    idx_df = trip_index()
    if idx_df.empty:
        return None
    key = str(tid).strip()
    if key not in idx_df.index:
        return None
    found = idx_df.loc[key]
    if isinstance(found, pd.DataFrame):
        found = found.iloc[0]
    return deep_native(found.to_dict())


def pair_lookup(tid, algorithm):
    d = details(algorithm)
    if d.empty or not {"trip_id_i", "trip_id_j"}.issubset(d.columns):
        return None
    tid = str(tid).strip()
    found = d[(d["trip_id_i"] == tid) | (d["trip_id_j"] == tid)]
    if found.empty:
        return None
    row = found.iloc[0].to_dict()
    partner = row["trip_id_j"] if row["trip_id_i"] == tid else row["trip_id_i"]
    row["selected_trip_id"] = tid
    row["partner_trip_id"] = partner
    row["trip_i"] = trip_lookup(row["trip_id_i"])
    row["trip_j"] = trip_lookup(row["trip_id_j"])
    return deep_native(row)


@lru_cache(1)
def sensitivity_summary():
    """Compute edge retention sensitivity and stop-order breakdown from edges()."""
    d = edges()
    if d.empty:
        return {
            "total_edges": 0,
            "delay_cutoffs": [],
            "gap_cutoffs": [],
            "distance_cutoffs": [],
            "order_counts": [],
        }

    total = len(d)
    delay_cutoffs = []
    if {"best_delay_i_sec", "best_delay_j_sec"}.issubset(d.columns):
        max_delay = d[["best_delay_i_sec", "best_delay_j_sec"]].max(axis=1)
        for sec in (60, 120, 180, 240, 300):
            cnt = int((max_delay <= sec).sum())
            delay_cutoffs.append({
                "threshold": sec,
                "edges": cnt,
                "percent": round((cnt / total) * 100.0, 2),
            })

    gap_cutoffs = []
    if "pickup_gap_sec" in d.columns:
        for sec in (60, 120, 180, 240, 300):
            cnt = int((d["pickup_gap_sec"] <= sec).sum())
            gap_cutoffs.append({
                "threshold": sec,
                "edges": cnt,
                "percent": round((cnt / total) * 100.0, 2),
            })

    distance_cutoffs = []
    if "origin_distance_m" in d.columns:
        for dist in (250, 500, 750, 1000, 1500):
            cnt = int((d["origin_distance_m"] <= dist).sum())
            distance_cutoffs.append({
                "threshold": dist,
                "edges": cnt,
                "percent": round((cnt / total) * 100.0, 2),
            })

    order_counts = []
    if "best_order" in d.columns:
        vc = d["best_order"].dropna().astype(str).value_counts().head(8)
        order_counts = [
            {"order": k, "edges": int(v), "percent": round((int(v) / total) * 100.0, 2)}
            for k, v in vc.items()
        ]

    return {
        "total_edges": total,
        "delay_cutoffs": delay_cutoffs,
        "gap_cutoffs": gap_cutoffs,
        "distance_cutoffs": distance_cutoffs,
        "order_counts": order_counts,
    }


@lru_cache(1)
def sample_connected_trip_ids():
    """Collect up to 200 valid trip IDs with shareability connections (preferring >=2 edges & matched)."""
    e = edges()
    idx_df = trip_index()
    if e.empty or not {"trip_id_i", "trip_id_j"}.issubset(e.columns):
        return []

    vc = pd.concat([e["trip_id_i"], e["trip_id_j"]]).value_counts()
    if vc.empty:
        return []

    hubs = list(vc[vc >= 2].index)
    pool = hubs if hubs else list(vc.index)

    mw = details("Maximum Weight")
    if not mw.empty and {"trip_id_i", "trip_id_j"}.issubset(mw.columns):
        mw_ids = set(mw["trip_id_i"]).union(set(mw["trip_id_j"]))
        matched_pool = [tid for tid in pool[:2000] if tid in mw_ids]
        if matched_pool:
            pool = matched_pool

    chosen = []
    for tid in pool[:1000]:
        if idx_df.empty or tid in idx_df.index:
            chosen.append(tid)
            if len(chosen) >= 200:
                break
    return chosen


configure_paths()


@app.get("/health")
def health():
    return jsonify(
        status="ok",
        project=str(BASE),
        trips=bool(TRIP_PATH and TRIP_PATH.exists()),
        edges=EDGE_PATH.exists(),
        validation=VALIDATION.exists(),
    )


@app.get("/api/overview")
def overview():
    g = graph_summary()
    graph_raw = g.iloc[0].to_dict() if not g.empty else {}
    graph = {}
    for k, v in graph_raw.items():
        num = safe_num(v)
        graph[k] = num if num is not None else native(v)
    return jsonify(
        data_ready=bool(TRIP_PATH and TRIP_PATH.exists()),
        base_dir=str(BASE),
        trip_rows=len(trips()),
        edge_rows=len(edges()),
        graph=graph,
        algorithms=records(validation(), 20),
    )


@app.get("/api/trips")
def trip_sample():
    d = trips()
    if d.empty:
        return jsonify(trips=[], error="Mapped trip CSV not found")
    try:
        n = min(max(int(request.args.get("limit", 250)), 1), 1000)
    except ValueError:
        n = 250
    sample = d.sample(n=min(n, len(d)), random_state=17) if len(d) > n else d
    return jsonify(trips=records(sample, n))


@app.get("/api/sample-trip")
def sample_trip_id():
    exclude = request.args.get("exclude", "").strip()
    pool = sample_connected_trip_ids()
    if pool:
        cands = [tid for tid in pool if tid != exclude] or pool
        return jsonify(trip_id=random.choice(cands))
    d = trips()
    if d.empty or "trip_id" not in d.columns:
        return jsonify(error="No trips available"), 404
    sub = d[d["trip_id"] != exclude] if exclude else d
    pick_df = sub if not sub.empty else d
    return jsonify(trip_id=str(pick_df.sample(n=1).iloc[0]["trip_id"]))


@app.get("/api/trip/<path:tid>")
def trip_one(tid):
    t = trip_lookup(tid)
    if t is None:
        return jsonify(error="Trip ID not found"), 404
    return jsonify(t)


def matched_partner_id(tid, algorithm="Maximum Weight"):
    d = details(algorithm)
    if d.empty or not {"trip_id_i", "trip_id_j"}.issubset(d.columns):
        return None
    found = d[(d["trip_id_i"] == tid) | (d["trip_id_j"] == tid)]
    if found.empty:
        return None
    r = found.iloc[0]
    return r["trip_id_j"] if r["trip_id_i"] == tid else r["trip_id_i"]


@app.get("/api/graph/<path:tid>")
def graph_local(tid):
    tid = str(tid).strip()
    d = edges()
    idx_df = trip_index()
    t = trip_lookup(tid)

    if d.empty or not {"trip_id_i", "trip_id_j"}.issubset(d.columns):
        return jsonify(
            nodes=[],
            edges=[],
            connection_count=0,
            matched_partner=None,
            note="Shareability edge file unavailable.",
        )

    sub = d[(d["trip_id_i"] == tid) | (d["trip_id_j"] == tid)].copy()

    if sub.empty:
        if not idx_df.empty and t is None:
            return jsonify(
                error="Trip ID not found",
                nodes=[],
                edges=[],
                connection_count=0,
                matched_partner=None,
                note="Trip ID not found.",
            ), 404
        nodes = [{
            "id": tid,
            "selected": True,
            "matched": False,
            "passengers": safe_num((t or {}).get("passenger_count")),
            "origin_latitude": native((t or {}).get("origin_latitude")),
            "origin_longitude": native((t or {}).get("origin_longitude")),
            "destination_latitude": native((t or {}).get("destination_latitude")),
            "destination_longitude": native((t or {}).get("destination_longitude")),
            "solo_duration": safe_num((t or {}).get("solo_duration")),
            "pickup_time": native((t or {}).get("pickup_time")),
        }]
        return jsonify(
            nodes=nodes,
            edges=[],
            connection_count=0,
            matched_partner=None,
            note="This trip has no feasible shareability connections.",
        )

    if "best_weight" in sub.columns:
        sub = sub.sort_values("best_weight", ascending=False, na_position="last")

    ordered_neighbors = []
    seen = {tid}
    for i_id, j_id in zip(sub["trip_id_i"], sub["trip_id_j"]):
        for candidate in (i_id, j_id):
            if candidate not in seen:
                seen.add(candidate)
                ordered_neighbors.append(candidate)
    node_ids = [tid] + ordered_neighbors
    matched_partner = matched_partner_id(tid, "Maximum Weight")

    nodes = []
    for x in node_ids:
        td = trip_lookup(x) or {}
        nodes.append({
            "id": x,
            "selected": x == tid,
            "matched": bool(matched_partner and x == matched_partner),
            "passengers": safe_num(td.get("passenger_count")),
            "origin_latitude": native(td.get("origin_latitude")),
            "origin_longitude": native(td.get("origin_longitude")),
            "destination_latitude": native(td.get("destination_latitude")),
            "destination_longitude": native(td.get("destination_longitude")),
            "solo_duration": safe_num(td.get("solo_duration")),
            "pickup_time": native(td.get("pickup_time")),
        })

    graph_edges = []
    for _, r in sub.iterrows():
        pair_set = {r["trip_id_i"], r["trip_id_j"]}
        graph_edges.append({
            "source": r["trip_id_i"],
            "target": r["trip_id_j"],
            "matched": bool(matched_partner and pair_set == {tid, matched_partner}),
            "weight": safe_num(r.get("best_weight")),
            "saving": safe_num(r.get("best_saving_ratio")),
            "di": safe_num(r.get("best_delay_i_sec")),
            "dj": safe_num(r.get("best_delay_j_sec")),
            "gap": safe_num(r.get("pickup_gap_sec")),
            "distance": safe_num(r.get("origin_distance_m")),
            "drive": safe_num(r.get("best_shared_drive_sec")),
        })

    return jsonify(
        nodes=nodes,
        edges=graph_edges,
        connection_count=len(graph_edges),
        matched_partner=matched_partner,
        note="Direct feasible connections of selected trip.",
    )


@app.get("/api/matching/<path:tid>")
def matching_for_trip(tid):
    tid = str(tid).strip()
    trip = trip_lookup(tid)
    if trip is None:
        return jsonify(error="Trip ID not found"), 404

    result = {algorithm: pair_lookup(tid, algorithm) for algorithm in DETAIL_PATHS}
    return jsonify(trip=trip, results=result)


@app.get("/api/validation")
def validation_data():
    return jsonify(
        base_dir=str(BASE),
        validation=records(validation(), 20),
        sensitivity=sensitivity_summary(),
        files=report_catalog(),
        trip_rows=len(trips()),
        edge_rows=len(edges()),
    )


def report_catalog():
    specs = [
        ("mapped_trips", "Mapped Taxi Trips", "Input Dataset", TRIP_PATH),
        ("graph_edges", "Shareability Graph Edges", "Network Graph", EDGE_PATH),
        ("maximum_weight", "Maximum Weight Matching Pairs", "Algorithm Output", DETAIL_PATHS["Maximum Weight"]),
        ("maximum_cardinality", "Maximum Cardinality Matching Pairs", "Algorithm Output", DETAIL_PATHS["Maximum Cardinality"]),
        ("cardinality_then_weight", "Cardinality Then Weight Matching Pairs", "Algorithm Output", DETAIL_PATHS["Cardinality Then Weight"]),
        ("validation", "Algorithm Validation Summary", "Validation Report", VALIDATION),
        ("graph_summary", "Graph Structure Summary", "Network Summary", GRAPH_SUMMARY),
    ]
    items = []
    for key, label, category, path in specs:
        exists = bool(path and path.exists())
        items.append({
            "key": key,
            "label": label,
            "category": category,
            "filename": path.name if path else "—",
            "available": exists,
            "size_bytes": path.stat().st_size if exists else 0,
            "download_url": f"/download/{key}" if exists else None,
        })
    return items


@app.get("/download/<name>")
def download(name):
    files = {
        "mapped_trips": TRIP_PATH,
        "graph_edges": EDGE_PATH,
        "maximum_weight": DETAIL_PATHS["Maximum Weight"],
        "maximum_cardinality": DETAIL_PATHS["Maximum Cardinality"],
        "cardinality_then_weight": DETAIL_PATHS["Cardinality Then Weight"],
        "validation": VALIDATION,
        "graph_summary": GRAPH_SUMMARY,
    }
    path = files.get(name)
    if not path or not path.exists():
        abort(404)
    return send_file(path, as_attachment=True, download_name=path.name)


@app.get("/")
def home():
    return render_template("index.html")


def run_server():
    """Start the local Flask development server."""
    host = os.environ.get("POOLNYC_HOST", "127.0.0.1")
    port = int(os.environ.get("POOLNYC_PORT", "5000"))
    debug = os.environ.get("POOLNYC_DEBUG", "").lower() in ("1", "true", "yes")
    print("=" * 58)
    print("POOLNYC TAXI POOLING DASHBOARD")
    print("Data Dir:", BASE)
    print("Trips:", TRIP_PATH)
    print("Edges:", EDGE_PATH.exists())
    print("Validation:", VALIDATION.exists())
    print(f"URL: http://{host}:{port}")
    print("=" * 58)
    app.run(host=host, port=port, debug=debug)


if __name__ == "__main__":
    run_server()
