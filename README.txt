AQUASENSE v2.0 - SMART WATER QUALITY MONITORING (IoT ESP32)
=============================================================

ISI PROJECT
- index.html                      Halaman dashboard (7 menu)
- css/style.css                   Tampilan responsif + mode gelap + gaya cetak laporan
- js/quality.js                   Mesin penilaian kelayakan air (batas, kategori, skor, rekomendasi)
- js/sensor.js                    Sumber data: simulasi (5 skenario) & HTTP ESP32
- js/charts.js                    Grafik canvas tanpa library (bisa offline)
- js/app.js                       Logika dashboard, notifikasi, sampel, riwayat, ekspor
- firmware/AquaSense_ESP32/       Kode Arduino ESP32 v2.1 (TDS, turbidity, DS18B20, kalibrasi via browser)

YANG BARU DI v2.0
- Penilaian kelayakan otomatis: SANGAT LAYAK / LAYAK / MASIH LAYAK / TIDAK LAYAK
- Indeks kelayakan 0-100 dengan gauge, skala kategori, dan chip skor per parameter
- Bar zona kelayakan + penanda posisi nilai di setiap kartu sensor
- Grafik tren dengan zona warna, garis batas baku mutu, tooltip, dan pilihan rentang
- Rekomendasi tindakan otomatis per parameter (mis. filtrasi RO, pengendapan)
- Deteksi kestabilan pembacaan + deteksi sensor bermasalah (DS18B20 -127/85 °C, nilai negatif)
- Pengujian sampel: rata-rata N pembacaan ± simpangan baku, lokasi, kategori, cetak laporan
- Riwayat tersimpan di browser (maks. 2.000), filter per kategori, paginasi, ekspor CSV
- Menu Notifikasi: log perubahan kategori, gangguan sensor, koneksi putus/pulih,
  bunyi peringatan & notifikasi browser
- Batas kelayakan bisa diubah sendiri (menu Pengaturan), default Permenkes 2/2023
- Suhu acuan bisa manual atau dari sensor suhu udara (field air_temperature)
- Uji koneksi ESP32, timeout, latensi, RSSI Wi-Fi, uptime, persentase sukses
- Mode simulasi 5 skenario untuk demo semua kategori tanpa alat
- Mode gelap, tampilan mobile

---------------------------------------------------------------------
BATAS MINIMAL KELAYAKAN AIR (default)
---------------------------------------------------------------------
Acuan baku mutu: Permenkes RI No. 2 Tahun 2023, parameter fisik air minum
dan air untuk keperluan higiene sanitasi:
  TDS        < 300 mg/L
  Kekeruhan  < 3 NTU
  Suhu       suhu udara ± 3 °C

Pembagian tingkat di dalam baku mutu (rancangan sistem ini, bisa diubah):

  Parameter        Sangat Layak   Layak        Masih Layak     Tidak Layak
  TDS (mg/L)       <= 150         150 - 250    250 - < 300     >= 300
  Kekeruhan (NTU)  <= 1           1 - 2        2 - < 3         >= 3
  Selisih suhu     <= 1 °C        1 - 2 °C     2 - 3 °C        > 3 °C

Aturan kategori akhir = PARAMETER TERBURUK.
Contoh: TDS 120 (sangat layak), kekeruhan 2,4 (masih layak), suhu Δ0,5 (sangat layak)
        -> hasil akhir MASIH LAYAK.

Indeks kelayakan (0-100):
  Sangat Layak 85-100 | Layak 70-84 | Masih Layak 55-69 | Tidak Layak 0-54
  Skor per parameter dihitung linear di dalam rentang tiap tingkat, lalu dirata-rata
  berbobot (TDS 40%, kekeruhan 40%, suhu 20%) dan dibatasi pada rentang kategori akhir
  sehingga angka skor selalu konsisten dengan label kategori.

Catatan cakupan: penilaian ini berbasis 3 parameter fisik. Permenkes 2/2023 juga
mensyaratkan parameter mikrobiologi (E. coli, total coliform) dan kimia (pH, nitrat,
nitrit, dll). Untuk klaim "layak minum" secara resmi tetap perlu uji laboratorium.
Bagus dicantumkan di bab batasan masalah laporan.

---------------------------------------------------------------------
CARA MENJALANKAN DASHBOARD
---------------------------------------------------------------------
1. Ekstrak folder aquasense, buka dengan VS Code.
2. Jalankan index.html memakai ekstensi Live Server.
3. Dashboard langsung berjalan dalam mode simulasi.
4. Untuk demo kategori: Pengaturan > Skenario simulasi
   (Air bersih / PDAM / sumur / keruh / dinamis).

---------------------------------------------------------------------
MENGHUBUNGKAN ESP32
---------------------------------------------------------------------
A. Wiring (sesuai firmware/AquaSense_ESP32.ino)
   DS18B20 (waterproof)
     VCC -> 3V3, GND -> GND, DATA -> GPIO4, resistor 4.7 kOhm antara DATA dan 3V3
   Sensor TDS
     VCC -> 3V3, GND -> GND, AOUT -> GPIO35
   Sensor turbidity (modul 5V, output sampai 4.5 V)
     VCC -> 5V (pin VIN), GND -> GND
     Output -> pembagi tegangan -> GPIO34
        Output --[R1 10k]--+--[R2 10k]-- GND
                           |
                         GPIO34          (rasio 2.0 = TURB_DIVIDER_RATIO)
     WAJIB pakai pembagi: pin ESP32 maksimal 3.3 V.
   Semua GND disatukan. GPIO34/35 termasuk ADC1, aman dipakai saat WiFi aktif.

B. Upload firmware
   1. Arduino IDE > Boards Manager: pasang "esp32 by Espressif".
   2. Library Manager: OneWire dan DallasTemperature.
   3. Buka firmware/AquaSense_ESP32/AquaSense_ESP32.ino, isi WIFI_SSID & WIFI_PASSWORD.
      Hotspot iPhone: aktifkan "Maximize Compatibility" (agar 2.4 GHz).
   4. Upload, buka Serial Monitor 115200 -> catat IP (hotspot iPhone biasanya 172.20.10.x).

C. Hubungkan dashboard
   1. Laptop/HP yang membuka dashboard harus tersambung ke WiFi/hotspot yang SAMA.
   2. Pengaturan > Sumber data > ESP32 / API
   3. Isi endpoint, contoh: http://172.20.10.3/data   (lihat Serial Monitor)
   4. Klik "Uji koneksi", lalu "Simpan".

D. Format JSON yang dikirim firmware
   {
     "device":"ESP32 AquaSense", "firmware":"2.1.0",
     "tds": 120,                 ppm (mg/L)
     "turbidity": 0.00,          NTU
     "temperature": 27.50,       °C (null jika DS18B20 tidak terbaca)
     "temp_ok": true,
     "tds_voltage": 0.412,       V di pin TDS
     "turbidity_voltage": 4.150, V sisi sensor (pin x rasio pembagi)
     "rssi": -55, "uptime": 360, "ip": "172.20.10.3",
     "errors": []                pesan gangguan perangkat (mis. tegangan di luar jangkauan)
   }
   Suhu udara acuan tidak dikirim, jadi dashboard memakai suhu acuan manual
   (default 28 °C, ubah di Pengaturan sesuai suhu ruangan saat pengujian).

E. Kalibrasi lewat browser (tanpa upload ulang, tersimpan di flash ESP32)
   Buka http://IP-ESP32/kalibrasi
   1. Turbidity titik 0 NTU (PENTING):
      Celup sensor turbidity ke air jernih/aquades, tunggu ±1 menit, buka
      http://IP-ESP32/kalibrasi/jernih
      Alasannya: tegangan air jernih berbeda tiap sensor & tiap catu daya (VIN dari USB
      sering 4.6-4.8 V, bukan 5 V). Tanpa langkah ini air jernih bisa terbaca ratusan NTU.
   2. TDS:
      Celup probe ke larutan standar (mis. 707 ppm) atau air yang sudah diukur TDS meter,
      buka http://IP-ESP32/kalibrasi/tds?ppm=707   (ganti 707 dengan nilai acuan)
   3. Reset: http://IP-ESP32/kalibrasi/reset

   Catatan turbidity: sensor turbidity analog murah (tipe SEN0189) resolusinya kasar di
   rentang 0-5 NTU. Setelah kalibrasi air jernih, sensor ini andal membedakan air jernih
   vs keruh, tetapi angka 1, 2, 3 NTU tidak sepresisi turbidimeter laboratorium.
   Untuk angka NTU yang akurat, kalibrasi titik kedua dengan larutan standar
   (ubah TURB_V_REF & TURB_NTU_REF di firmware). Cantumkan di batasan penelitian.

F. Kendala umum
   - "Tidak dapat menjangkau ESP32": cek IP, satu WiFi, ESP32 menyala.
   - Dashboard dibuka lewat https:// -> browser memblokir request http:// ke ESP32
     (mixed content). Jalankan dashboard via http:// (Live Server).
   - Suhu "tidak terbaca": kabel data DS18B20 / resistor 4.7 kOhm.
   - Turbidity selalu tinggi di air jernih: lakukan /kalibrasi/jernih.
   - Pesan "tegangan turbidity melebihi jangkauan ADC": pembagi tegangan belum terpasang/salah.

DATA TERSIMPAN
Riwayat, sampel, notifikasi, dan pengaturan disimpan di localStorage browser
(per perangkat/browser). Gunakan tombol Unduh CSV untuk arsip/lampiran laporan.
