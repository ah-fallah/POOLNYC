# POOLNYC — داشبورد پژوهشی اشتراک‌گذاری سفر تاکسی

یک اپلیکیشن وب محلی با **Flask** و **Pandas** برای بررسی داده‌های سفر تاکسی، شبکه اشتراک‌پذیری (Shareability Network) و نتایج الگوریتم‌های تطبیق.

## ساختار پروژه

```text
taxi_transportation/
├── app.py                  # برنامه اصلی Flask و اندپوینت‌های API
├── requirements.txt        # وابستگی‌های پایتون
├── templates/
│   └── index.html          # قالب HTML داشبورد (۵ تب)
├── static/
│   ├── css/style.css       # استایل‌های داشبورد
│   └── js/app.js           # منطق فرانت‌اند، نقشه‌ها و نمودارها
├── data/
│   ├── README.md           # راهنمای فایل‌های CSV موردنیاز
│   └── outputs/            # محل قرارگیری فایل‌های خروجی الگوریتم‌ها
└── tests/
    └── test_app.py         # تست‌های خودکار API و صفحات وب
```

## آماده‌سازی داده‌ها

فایل‌های CSV به‌دلیل حجم بالا (حدود ۴۰۰ مگابایت) داخل مخزن Git ذخیره نشده‌اند. پیش از اجرا، فایل‌های داده را در `data/` و `data/outputs/` قرار دهید (جزئیات در `data/README.md`) یا مسیر پوشه داده را با متغیر محیطی `POOLNYC_DATA_DIR` تنظیم کنید:

```powershell
$env:POOLNYC_DATA_DIR = "C:\path\to\your\taxi_pooling_project"
```

## نصب و اجرا (پس از دریافت از GitHub)

۱. ساخت محیط مجازی و نصب وابستگی‌ها (پایتون ۳.۱۰ به بالا):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1   # در لینوکس/مک: source .venv/bin/activate
pip install -r requirements.txt
```

۲. اجرای برنامه:

```powershell
python app.py
```

سپس مرورگر را روی آدرس زیر باز کنید:

`http://127.0.0.1:5000`

### تنظیمات اختیاری با متغیرهای محیطی

- `POOLNYC_DATA_DIR`: مسیر پوشه حاوی فایل‌های CSV
- `POOLNYC_HOST`: آدرس میزبان (پیش‌فرض: `127.0.0.1`)
- `POOLNYC_PORT`: پورت سرور (پیش‌فرض: `5000`)
- `POOLNYC_DEBUG`: مقدار `true` یا `1` برای حالت دیباگ

## اجرای تست‌ها

```powershell
python -m unittest discover -s tests -v
```
