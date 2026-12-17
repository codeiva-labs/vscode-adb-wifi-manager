# ADB Wi-Fi Manager

Native VS Code GUI to connect, pair, QR-pair, and restart ADB over Wi-Fi.

## Features

- **Wireless devices sidebar** — lists every Wi-Fi-connected device with its status (connected / offline / disconnected).
- **Connect IP:Port** — connect to a device by entering its `IP:Port`.
- **Pair with Pairing Code** — two-step pairing (`adb pair`).
- **Pair with QR Code** — shows a QR code; pair automatically once the device's pairing service is discovered over mDNS.
- **Restart ADB Server** — cleanly restart the ADB server.
- Inline `Connect` / `Disconnect` / `Remove from Saved` actions on each device row; connected devices are remembered automatically.

## Requirements

- Android SDK `platform-tools` (`adb`). The path is configured via the `adbWifi.adbPath` setting.

## Extension Settings

- `adbWifi.adbPath` — full path to the `adb` executable. Defaults to `~/Library/Android/sdk/platform-tools/adb` on macOS, otherwise falls back to `adb` on `PATH`.