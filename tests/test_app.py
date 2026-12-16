import tempfile
import unittest
from pathlib import Path

import app as pool_app


class PoolAppTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.out = self.base / "outputs"
        self.out.mkdir(parents=True, exist_ok=True)

        (self.base / "taxi_trips_mapped.csv").write_text(
            "trip_id,origin_longitude,origin_latitude,destination_longitude,destination_latitude,"
            "pickup_time,dropoff_time,passenger_count,solo_duration,origin_node,destination_node\n"
            "t1,-73.985,40.735,-73.975,40.745,2026-01-01 08:00:00,2026-01-01 08:10:00,1,10.0,101,102\n"
            "t2,-73.984,40.736,-73.974,40.746,2026-01-01 08:02:00,2026-01-01 08:14:00,2,12.0,103,104\n",
            encoding="utf-8",
        )
        (self.out / "shareability_graph_edges.csv").write_text(
            "trip_id_i,trip_id_j,pickup_gap_sec,origin_distance_m,combined_passengers,best_order,"
            "best_shared_drive_sec,best_delay_i_sec,best_delay_j_sec,best_saving_ratio,best_weight,pair_feasible\n"
            "t1,t2,120,140.5,3,1212,900,30,45,0.25,420.5,True\n",
            encoding="utf-8",
        )
        (self.out / "final_detail_maximum_weight.csv").write_text(
            "trip_id_i,trip_id_j,pair_key,Evaluation_Found,Solo_Time_Combined_Sec,Shared_Drive_Time_Sec,"
            "Vehicle_Time_Saved_Sec,Delay_i_Sec,Delay_j_Sec,Mean_Passenger_Delay_Min,Saving_Ratio,Edge_Weight,Delay_Compliant\n"
            "t1,t2,t1|t2,True,1320,900,420,30,45,0.625,0.318,420.5,True\n",
            encoding="utf-8",
        )
        (self.out / "final_algorithm_validation.csv").write_text(
            "Algorithm,Vehicle_Time_Saved_Hours,Overall_Time_Saving_Percent\n"
            "Maximum Weight,12.5,18.4\n",
            encoding="utf-8",
        )
        (self.out / "final_graph_structure_summary.csv").write_text(
            "Total_Edges,Graph_Density,Connected_Components,Average_Degree,Median_Degree,Largest_Component_Nodes,Isolated_Nodes\n"
            "1,2.988e-06,1,1.0,1,2,0\n",
            encoding="utf-8",
        )

        pool_app.configure_paths(self.base)
        self.client = pool_app.app.test_client()

    def tearDown(self):
        pool_app.configure_paths()
        self.tmp.cleanup()

    def test_home_and_static_assets(self):
        with self.client.get("/") as r:
            self.assertEqual(r.status_code, 200)
            self.assertIn(b"POOL", r.data)
            self.assertNotIn(b"unpkg.com", r.data)
            self.assertNotIn(b"cdn.jsdelivr.net", r.data)
        for path in (
            "/static/css/style.css",
            "/static/js/app.js",
            "/static/vendor/leaflet.css",
            "/static/vendor/leaflet.js",
            "/static/vendor/chart.umd.min.js",
            "/static/vendor/images/layers.png",
        ):
            with self.client.get(path) as asset:
                self.assertEqual(asset.status_code, 200, path)

    def test_overview_and_health(self):
        h = self.client.get("/health").get_json()
        self.assertEqual(h["status"], "ok")
        self.assertTrue(h["trips"])
        self.assertTrue(h["edges"])

        ov = self.client.get("/api/overview").get_json()
        self.assertTrue(ov["data_ready"])
        self.assertEqual(ov["trip_rows"], 2)
        self.assertEqual(ov["edge_rows"], 1)
        self.assertAlmostEqual(ov["graph"]["Graph_Density"], 2.988e-06)

    def test_trip_graph_matching_validation_and_download(self):
        sample = self.client.get("/api/sample-trip").get_json()
        self.assertIn(sample["trip_id"], ("t1", "t2"))
        sample_excl = self.client.get(f"/api/sample-trip?exclude={sample['trip_id']}").get_json()
        self.assertNotEqual(sample_excl["trip_id"], sample["trip_id"])

        self.assertEqual(self.client.get("/api/trip/t1").status_code, 200)
        self.assertEqual(self.client.get("/api/trip/missing").status_code, 404)

        g = self.client.get("/api/graph/t1").get_json()
        self.assertEqual(g["connection_count"], 1)
        self.assertEqual(len(g["nodes"]), 2)
        self.assertEqual(g["matched_partner"], "t2")
        self.assertTrue(g["edges"][0]["matched"])
        self.assertIsNotNone(g["nodes"][0]["origin_latitude"])
        self.assertEqual(self.client.get("/api/graph/missing").status_code, 404)

        m = self.client.get("/api/matching/t1").get_json()
        self.assertEqual(m["results"]["Maximum Weight"]["partner_trip_id"], "t2")
        self.assertIsNone(m["results"]["Maximum Cardinality"])

        val = self.client.get("/api/validation").get_json()
        self.assertEqual(val["sensitivity"]["total_edges"], 1)
        self.assertEqual(len(val["sensitivity"]["delay_cutoffs"]), 5)
        self.assertEqual(len(val["files"]), 7)

        with self.client.get("/download/graph_edges") as dl:
            self.assertEqual(dl.status_code, 200)
        with self.client.get("/download/mapped_trips") as dl_trips:
            self.assertEqual(dl_trips.status_code, 200)
        with self.client.get("/download/unknown") as missing_dl:
            self.assertEqual(missing_dl.status_code, 404)

    def test_missing_data_dir_graceful(self):
        empty_dir = Path(self.tmp.name) / "empty"
        empty_dir.mkdir()
        pool_app.configure_paths(empty_dir)

        ov = self.client.get("/api/overview").get_json()
        self.assertFalse(ov["data_ready"])
        self.assertEqual(ov["trip_rows"], 0)
        self.assertEqual(self.client.get("/api/trips").get_json()["trips"], [])
        self.assertEqual(self.client.get("/api/sample-trip").status_code, 404)


if __name__ == "__main__":
    unittest.main()
