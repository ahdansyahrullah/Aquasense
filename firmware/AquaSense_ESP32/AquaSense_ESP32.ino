/*
  AquaSense - Firmware ESP32  v2.1  (sesuai dashboard AquaSense v2)
  Sensor : Turbidity (analog), TDS (analog), DS18B20 (OneWire)
  Output : HTTP server, endpoint GET /data -> JSON untuk dashboard AquaSense

  Library (Arduino IDE > Library Manager):
    - OneWire            (Paul Stoffregen)
    - DallasTemperature  (Miles Burton)
    (WiFi, WebServer, ESPmDNS, Preferences sudah bawaan paket esp32)
  Board : "ESP32 Dev Module" (Boards Manager: esp32 by Espressif)

  WIRING
    DS18B20  : VCC->3V3, GND->GND, DATA->GPIO4, resistor 4.7k antara DATA dan 3V3
    TDS      : VCC->3V3, GND->GND, AOUT->GPIO35
    Turbidity: VCC->5V (pin VIN), GND->GND, output analog -> PEMBAGI TEGANGAN -> GPIO34
               Output modul turbidity bisa sampai 4.5V, sedangkan ADC ESP32 maksimal 3.3V.
               Pembagi: output -> R1 10k -> titik tengah (ke GPIO34) -> R2 10k -> GND
               (rasio 2.0, sesuai TURB_DIVIDER_RATIO di bawah)
    Semua GND harus disatukan.

  ENDPOINT
    GET /data                     -> JSON pembacaan (dipakai dashboard)
    GET /kalibrasi                -> halaman status & petunjuk kalibrasi
    GET /kalibrasi/jernih         -> simpan tegangan saat ini sebagai 0 NTU (sensor di air jernih)
    GET /kalibrasi/tds?ppm=707    -> hitung faktor TDS dari larutan standar
    GET /kalibrasi/reset          -> kembalikan kalibrasi ke default
  Nilai kalibrasi disimpan di memori flash (Preferences), jadi tidak perlu upload ulang.
*/

#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <OneWire.h>
#include <DallasTemperature.h>

// ================== KONFIGURASI ==================
const char* WIFI_SSID     = "iPhone";
const char* WIFI_PASSWORD = "12345678";
const char* HOSTNAME      = "aquasense";     // -> http://aquasense.local/data (jika jaringan mendukung mDNS)
#define FIRMWARE_VERSION  "2.1.0"

#define PIN_TURBIDITY 34
#define PIN_TDS       35
#define PIN_DS18B20   4

// Pembagi tegangan turbidity (R1=R2=10k -> 2.0). Isi 1.0 jika tidak memakai pembagi
// (hanya aman jika output sensor tidak pernah melebihi 3.3V).
const float TURB_DIVIDER_RATIO = 2.0;

// ---- Default kalibrasi (bisa diubah lewat /kalibrasi tanpa upload ulang) ----
// TDS: faktor pengali hasil rumus (cocokkan dengan TDS meter / larutan standar)
const float DEFAULT_TDS_FACTOR = 1.0;

// Turbidity: metode linear 2 titik (tegangan SISI SENSOR, sudah dikali rasio pembagi)
//   TURB_V_CLEAR : tegangan saat sensor di air jernih / aquades  -> 0 NTU
//   TURB_V_REF   : tegangan pada larutan keruh acuan bernilai TURB_NTU_REF
// Default diambil dari kurva pabrikan (4.2V = 0 NTU, 3.0V ~ 2790 NTU).
// Lakukan /kalibrasi/jernih agar titik 0 NTU sesuai sensor & catu daya Anda.
const float DEFAULT_TURB_V_CLEAR = 4.20;
const float TURB_V_REF           = 3.00;
const float TURB_NTU_REF         = 2790.0;
const float TURB_DEADBAND_V      = 0.02;   // selisih tegangan sekecil ini dianggap 0 NTU (redam noise)

const int  SAMPLE_COUNT = 30;              // jumlah sampel ADC untuk median
const unsigned long READ_INTERVAL_MS = 1000;
const float EMA_ALPHA = 0.35;              // penghalusan (0..1), makin kecil makin halus
// =================================================

OneWire oneWire(PIN_DS18B20);
DallasTemperature ds18b20(&oneWire);
WebServer server(80);
Preferences prefs;

float tdsFactor   = DEFAULT_TDS_FACTOR;
float turbVClear  = DEFAULT_TURB_V_CLEAR;

float g_tds = 0, g_turbidity = 0, g_temperature = 25.0;
bool  g_tempOk = false;
float g_tdsV = 0, g_turbV = 0;        // tegangan di pin (V)
float g_turbSensorV = 0;              // tegangan sisi sensor (V) = pin x rasio, sudah dihaluskan
float g_tdsRaw = 0;                   // TDS sebelum faktor kalibrasi
bool  g_firstRead = true;
unsigned long lastRead = 0;

// Median dari banyak sampel, hasil dalam volt (analogReadMilliVolts memakai kalibrasi bawaan ESP32)
float readVoltageMedian(int pin) {
  int buf[SAMPLE_COUNT];
  for (int i = 0; i < SAMPLE_COUNT; i++) {
    buf[i] = analogReadMilliVolts(pin);
    delay(2);
  }
  for (int i = 0; i < SAMPLE_COUNT - 1; i++)
    for (int j = 0; j < SAMPLE_COUNT - 1 - i; j++)
      if (buf[j] > buf[j + 1]) { int t = buf[j]; buf[j] = buf[j + 1]; buf[j + 1] = t; }
  return buf[SAMPLE_COUNT / 2] / 1000.0f;
}

// DS18B20 dibaca NON-BLOCKING: ambil hasil konversi sebelumnya, lalu minta konversi baru.
// Server tetap responsif (tidak menunggu ~190 ms tiap pembacaan).
void readTemperature() {
  float t = ds18b20.getTempCByIndex(0);
  if (t == DEVICE_DISCONNECTED_C || t < -50 || t > 125 || t == 85.0) {
    // 85.0 = nilai awal register setelah reset/daya kurang, bukan suhu sebenarnya
    g_tempOk = false;
    ds18b20.begin();               // cari ulang sensor bila kabel sempat longgar
    ds18b20.setResolution(10);
    ds18b20.setWaitForConversion(false);
  } else {
    g_tempOk = true;
    g_temperature = t;
  }
  ds18b20.requestTemperatures();   // hasilnya dibaca pada siklus berikutnya
}

// TDS (ppm) dengan kompensasi suhu, rumus umum sensor TDS analog (DFRobot)
float calcTDSRaw(float voltage, float tempC) {
  float compCoef = 1.0 + 0.02 * (tempC - 25.0);
  float v = voltage / compCoef;
  float tds = (133.42 * v * v * v - 255.86 * v * v + 857.39 * v) * 0.5;
  return tds < 0 ? 0 : tds;
}

// Turbidity (NTU) linear 2 titik. Kurva bawaan pabrikan sangat curam di dekat air jernih
// (selisih 0.01 V bisa = puluhan NTU), sehingga titik 0 NTU harus dikalibrasi.
float calcTurbidity(float sensorV) {
  float diff = turbVClear - sensorV;
  if (diff <= TURB_DEADBAND_V) return 0.0;          // lebih jernih / sama dengan acuan
  float span = turbVClear - TURB_V_REF;
  if (span < 0.1) span = 0.1;
  float ntu = (diff - TURB_DEADBAND_V) / span * TURB_NTU_REF;
  return ntu < 0 ? 0 : ntu;
}

void updateSensors() {
  readTemperature();
  g_tdsV  = readVoltageMedian(PIN_TDS);
  g_turbV = readVoltageMedian(PIN_TURBIDITY);

  float sensorV = g_turbV * TURB_DIVIDER_RATIO;     // kembalikan ke tegangan asli sensor
  g_turbSensorV = g_firstRead ? sensorV : (EMA_ALPHA * sensorV + (1 - EMA_ALPHA) * g_turbSensorV);
  g_firstRead = false;

  g_tdsRaw    = calcTDSRaw(g_tdsV, g_tempOk ? g_temperature : 25.0);
  g_tds       = g_tdsRaw * tdsFactor;
  g_turbidity = calcTurbidity(g_turbSensorV);
}

void addCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "*");
  // Diperlukan Chrome bila dashboard (localhost) mengakses IP jaringan lokal
  server.sendHeader("Access-Control-Allow-Private-Network", "true");
  server.sendHeader("Cache-Control", "no-store");
}

// Format JSON sesuai dashboard AquaSense v2 (js/sensor.js)
void handleData() {
  addCorsHeaders();

  // Pesan gangguan perangkat -> dashboard menampilkan "Sensor Bermasalah"
  String errors = "";
  auto addErr = [&](const char* msg) {
    if (errors.length()) errors += ",";
    errors += "\""; errors += msg; errors += "\"";
  };
  if (g_turbV > 3.05) addErr("Tegangan turbidity di pin melebihi jangkauan ADC, periksa pembagi tegangan");
  if (g_tdsV  > 3.00) addErr("Tegangan TDS di luar jangkauan, periksa wiring sensor TDS");

  char temp[12];
  if (g_tempOk) dtostrf(g_temperature, 0, 2, temp);
  else strcpy(temp, "null");                 // null -> dashboard: "DS18B20 tidak terbaca"

  char json[512];
  snprintf(json, sizeof(json),
           "{\"device\":\"ESP32 AquaSense\",\"firmware\":\"%s\","
           "\"tds\":%.0f,\"turbidity\":%.2f,\"temperature\":%s,\"temp_ok\":%s,"
           "\"tds_voltage\":%.3f,\"turbidity_voltage\":%.3f,"
           "\"rssi\":%d,\"uptime\":%lu,\"ip\":\"%s\",\"errors\":[%s]}",
           FIRMWARE_VERSION, g_tds, g_turbidity, temp, g_tempOk ? "true" : "false",
           g_tdsV, g_turbSensorV,
           (int)WiFi.RSSI(), millis() / 1000UL, WiFi.localIP().toString().c_str(), errors.c_str());
  server.send(200, "application/json", json);
}

void handleOptions() {
  addCorsHeaders();
  server.send(204);
}

void handleRoot() {
  addCorsHeaders();
  String s = "AquaSense ESP32 aktif (firmware " FIRMWARE_VERSION ")\n";
  s += "Data       : http://" + WiFi.localIP().toString() + "/data\n";
  s += "Kalibrasi  : http://" + WiFi.localIP().toString() + "/kalibrasi\n";
  server.send(200, "text/plain", s);
}

// ---------- Kalibrasi lewat browser ----------
void saveCalibration() {
  prefs.putFloat("tdsFactor", tdsFactor);
  prefs.putFloat("turbVClear", turbVClear);
}

void handleCalInfo() {
  addCorsHeaders();
  String ip = WiFi.localIP().toString();
  String s = "<!doctype html><meta name=viewport content='width=device-width'><title>Kalibrasi AquaSense</title>";
  s += "<body style='font-family:sans-serif;max-width:560px;margin:20px auto;padding:0 14px;line-height:1.5'>";
  s += "<h2>Kalibrasi AquaSense</h2>";
  s += "<p><b>Pembacaan sekarang</b><br>TDS: " + String(g_tds, 0) + " ppm (mentah " + String(g_tdsRaw, 0) + ", " + String(g_tdsV, 3) + " V)<br>";
  s += "Turbidity: " + String(g_turbidity, 2) + " NTU (sensor " + String(g_turbSensorV, 3) + " V)<br>";
  String suhu = g_tempOk ? String(g_temperature, 2) : String("tidak terbaca");
  if (g_tempOk) suhu += " &deg;C";
  s += "Suhu: " + suhu + "</p>";
  s += "<p><b>Nilai kalibrasi</b><br>Faktor TDS: " + String(tdsFactor, 3) + "<br>Tegangan air jernih (0 NTU): " + String(turbVClear, 3) + " V</p>";
  s += "<h3>1. Turbidity (titik 0 NTU)</h3><p>Celupkan sensor turbidity ke air jernih/aquades, tunggu 1 menit, lalu buka:<br>";
  s += "<a href='/kalibrasi/jernih'>http://" + ip + "/kalibrasi/jernih</a></p>";
  s += "<h3>2. TDS</h3><p>Celupkan probe TDS ke larutan standar (mis. 707 ppm) atau air yang sudah diukur TDS meter, lalu buka:<br>";
  s += "<code>http://" + ip + "/kalibrasi/tds?ppm=707</code> (ganti 707 dengan nilai acuan)</p>";
  s += "<p><a href='/kalibrasi/reset'>Reset ke default</a> &middot; <a href='/kalibrasi'>Muat ulang</a></p></body>";
  server.send(200, "text/html", s);
}

void handleCalClear() {
  addCorsHeaders();
  if (g_turbSensorV < 2.0) {
    server.send(400, "text/plain", "Gagal: tegangan " + String(g_turbSensorV, 3) + " V terlalu rendah untuk air jernih. Periksa sensor/pembagi tegangan.");
    return;
  }
  turbVClear = g_turbSensorV;
  saveCalibration();
  server.send(200, "text/plain", "OK. Tegangan air jernih disimpan: " + String(turbVClear, 3) + " V (= 0 NTU)");
}

void handleCalTds() {
  addCorsHeaders();
  float ppm = server.arg("ppm").toFloat();
  if (ppm <= 0 || g_tdsRaw < 5) {
    server.send(400, "text/plain", "Gagal: isi ?ppm=nilai_acuan dan pastikan probe TDS tercelup (TDS mentah sekarang " + String(g_tdsRaw, 0) + ").");
    return;
  }
  tdsFactor = ppm / g_tdsRaw;
  saveCalibration();
  server.send(200, "text/plain", "OK. Faktor TDS baru: " + String(tdsFactor, 3) + " (mentah " + String(g_tdsRaw, 0) + " -> " + String(ppm, 0) + " ppm)");
}

void handleCalReset() {
  addCorsHeaders();
  tdsFactor = DEFAULT_TDS_FACTOR;
  turbVClear = DEFAULT_TURB_V_CLEAR;
  saveCalibration();
  server.send(200, "text/plain", "Kalibrasi dikembalikan ke default.");
}

// ---------- WiFi ----------
const char* wifiReason(wl_status_t s) {
  switch (s) {
    case WL_NO_SSID_AVAIL:   return "SSID tidak ditemukan: nama salah / WiFi 5GHz / sinyal jauh";
    case WL_CONNECT_FAILED:  return "password salah";
    case WL_CONNECTION_LOST: return "koneksi terputus";
    case WL_DISCONNECTED:    return "terputus / belum terhubung";
    default:                 return "sedang mencoba";
  }
}

void printEndpoints() {
  Serial.print("IP ESP32 : ");
  Serial.println(WiFi.localIP());
  Serial.print("Endpoint : http://");
  Serial.print(WiFi.localIP());
  Serial.println("/data   <- isi di Dashboard > Pengaturan > ESP32 / API");
  Serial.print("Kalibrasi: http://");
  Serial.print(WiFi.localIP());
  Serial.println("/kalibrasi");
}

void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(HOSTNAME);
  WiFi.setAutoReconnect(false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Menghubungkan WiFi");
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
    delay(500);
    Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWiFi terhubung");
    printEndpoints();
  } else {
    Serial.printf("\nGagal terhubung: %s\n", wifiReason(WiFi.status()));
    Serial.println("Cek SSID/password (huruf besar-kecil berpengaruh) dan pastikan WiFi 2.4 GHz.");
    Serial.println("Hotspot iPhone: aktifkan 'Maximize Compatibility' agar memakai 2.4 GHz.");
  }
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_TDS, ADC_11db);
  analogSetPinAttenuation(PIN_TURBIDITY, ADC_11db);

  prefs.begin("aquasense", false);
  tdsFactor  = prefs.getFloat("tdsFactor", DEFAULT_TDS_FACTOR);
  turbVClear = prefs.getFloat("turbVClear", DEFAULT_TURB_V_CLEAR);

  ds18b20.begin();
  ds18b20.setResolution(10);
  ds18b20.setWaitForConversion(true);
  ds18b20.requestTemperatures();          // pembacaan pertama (menunggu)
  ds18b20.setWaitForConversion(false);    // selanjutnya non-blocking

  connectWiFi();
  if (WiFi.status() == WL_CONNECTED && MDNS.begin(HOSTNAME)) {
    MDNS.addService("http", "tcp", 80);
    Serial.printf("mDNS     : http://%s.local/data\n", HOSTNAME);
  }

  server.on("/", HTTP_GET, handleRoot);
  server.on("/data", HTTP_GET, handleData);
  server.on("/data", HTTP_OPTIONS, handleOptions);
  server.on("/kalibrasi", HTTP_GET, handleCalInfo);
  server.on("/kalibrasi/jernih", HTTP_GET, handleCalClear);
  server.on("/kalibrasi/tds", HTTP_GET, handleCalTds);
  server.on("/kalibrasi/reset", HTTP_GET, handleCalReset);
  server.onNotFound([]() { addCorsHeaders(); server.send(404, "text/plain", "Not found"); });
  server.begin();

  updateSensors();
}

void loop() {
  static unsigned long lastWifiTry = 0;
  static bool wasConnected = WiFi.status() == WL_CONNECTED;
  bool connected = WiFi.status() == WL_CONNECTED;
  if (!connected && millis() - lastWifiTry > 15000) {
    lastWifiTry = millis();
    Serial.printf("WiFi belum terhubung (%s), mencoba lagi...\n", wifiReason(WiFi.status()));
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
  if (connected && !wasConnected) {         // baru tersambung kembali: IP bisa berubah
    Serial.println("WiFi tersambung kembali");
    printEndpoints();
    MDNS.end();
    if (MDNS.begin(HOSTNAME)) MDNS.addService("http", "tcp", 80);
  }
  wasConnected = connected;

  server.handleClient();

  if (millis() - lastRead >= READ_INTERVAL_MS) {
    lastRead = millis();
    updateSensors();
    Serial.printf("TDS: %.0f ppm (%.2fV) | Turbidity: %.2f NTU (%.3fV sensor, acuan jernih %.3fV) | Suhu: %.1f C%s\n",
                  g_tds, g_tdsV, g_turbidity, g_turbSensorV, turbVClear, g_temperature,
                  g_tempOk ? "" : " (DS18B20 tidak terbaca)");
  }
}
