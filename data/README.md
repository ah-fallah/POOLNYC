# پوشه داده‌های پروژه (POOLNYC)

فایل‌های CSV پروژه در این مسیر قرار می‌گیرند:

- `data/taxi_trips_mapped.csv` (یا `data/taxi_trips_routed.csv`)
- `data/outputs/shareability_graph_edges.csv`
- `data/outputs/final_detail_maximum_weight.csv`
- `data/outputs/final_detail_maximum_cardinality.csv`
- `data/outputs/final_detail_cardinality_then_weight.csv`
- `data/outputs/final_algorithm_validation.csv`
- `data/outputs/final_graph_structure_summary.csv`

فایل‌های CSV به‌دلیل حجم بالا در Git قرار نمی‌گیرند. فایل‌های داده را مستقیماً در این مسیر و زیرپوشه `outputs/` کپی کنید، یا متغیر محیطی `POOLNYC_DATA_DIR` را به مسیر داده‌های خود تنظیم کنید.
