# Web Streaming (Local & Tailscale)

Layanan screen sharing lokal berbasis Node.js (`express` + `ws`) dan WebRTC (1 Sharer ke banyak Client).

## Fitur

- **Halaman Awal:** Latar belakang solid `#000000` dengan tombol outlined putih untuk memilih peran **Sharer** atau **Client**.
- **Client Mode:** Menampilkan `NO SIGNAL` saat belum ada stream, dan otomatis menyesuaikan rasio video dengan *black bar padding* (`object-fit: contain`).
- **Sharer Mode:** Memanggil `getDisplayMedia()` bawaan browser untuk membagikan seluruh layar, window, atau tab beserta audio (sesuai dukungan browser/OS).
- **Multi-Client & Takeover:** Mendukung banyak client sekaligus. Jika perangkat lain mencoba menjadi sharer saat sudah ada sharer aktif, muncul pilihan untuk kembali ke menu atau mengambil alih stream (dengan verifikasi password). Sharer lama otomatis terputus dan mendapat notifikasi `"Stream anda telah diambil alih oleh perangkat lain"`.
- **Konfigurasi `.env` & Multi-Instance:** `PORT`, `HOST`, dan `SHARE_PASSWORD` diatur melalui `.env`. Bisa menjalankan beberapa instance di port berbeda untuk beberapa layar terpisah.

## Instalasi & Menjalankan

1. Install dependency:
   ```bash
   npm install
   ```

2. Ubah konfigurasi di `.env`:
   ```env
   PORT=3000
   HOST=0.0.0.0
   SHARE_PASSWORD=ganti_password_ini
   ```

3. Jalankan server:
   ```bash
   npm start
   ```

## Menjalankan Beberapa Instance (Multi-Layar)

Kamu bisa menjalankan beberapa server sekaligus di port yang berbeda:

```bash
# Cara 1: Override PORT langsung
PORT=3001 npm start
PORT=3002 npm start

# Cara 2: Pakai file .env terpisah per instance
ENV_FILE=.env.layar2 npm start
```

## Catatan Audio & Browser (`getDisplayMedia`)

- Gunakan **Chrome / Edge** untuk dukungan audio terbaik:
  - **Windows / ChromeOS:** Mendukung tab audio dan system audio saat share *Entire Screen*.
  - **macOS 14.2+ (Chrome 141+):** Mendukung tab, window, dan system audio (pastikan izin *Screen & System Audio Recording* aktif di System Settings).
  - **Linux:** Umumnya hanya mendukung audio saat share **Tab** di Chrome/Chromium.
  - **Firefox:** Hanya mengirim video tanpa audio pada `getDisplayMedia()`.
- Untuk akses remote selain `localhost`, browser mewajibkan *Secure Context* (misal lewat `socat`/SSH port-forward ke `localhost` atau HTTPS via `tailscale serve`).
