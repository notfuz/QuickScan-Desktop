<div align="center">

<img src="docs/icon.png" width="128" height="128" alt="QuickScan for Desktop">

# QuickScan for Desktop

**Scan with a webcam and move files between your PC and your phone.**

The Windows companion to QuickScan for Android. No ads, no accounts, no cloud.

[![Latest Release](https://img.shields.io/github/v/release/notfuz/QuickScan-Desktop?style=for-the-badge&color=5B4BE1&label=LATEST%20RELEASE)](../../releases/latest)
[![Build Status](https://img.shields.io/github/actions/workflow/status/notfuz/QuickScan-Desktop/build.yml?style=for-the-badge&label=BUILD)](../../actions/workflows/build.yml)
[![GitHub Downloads](https://img.shields.io/github/downloads/notfuz/QuickScan-Desktop/total?style=for-the-badge&color=2ea44f&label=DOWNLOADS)](../../releases)

<br>

*Turn any webcam into a document scanner, and send files to and from your phone over your own Wi-Fi.*

</div>

---

## Features

| Feature | Description |
|:---|:---|
| **Webcam scanning** | Live page outline, automatic edge detection and perspective correction. Works with any camera Windows can see. |
| **Capture modes** | Single, Batch, ID Cards (front and back on one A4 page) and Extract Text. |
| **Auto capture** | Takes the photo for you once the page holds still. Off by default. |
| **Crop and filters** | Drag the corners, then choose Original, Enhance, Grey or Black and White. Rotate or remove pages. |
| **Import images** | Turn existing photos into scans with the same crop and filter tools. |
| **Text recognition** | Offline OCR in English. View, edit and copy the text of any scan. |
| **Library** | Search by name or text, rename, delete and open the PDF. |
| **Export** | PDF, JPG, PNG, plain text and Word (.docx). |
| **Phone transfer** | Pair once, then send files both ways over your Wi-Fi. |

---

## Phone Transfer

Pair your phone with the QuickScan app for Android, then move files in either direction.

1. On the PC, open **Transfer** and choose **Show pairing code**.
2. On the phone, open QuickScan, go to **More**, then **Computer**, and scan the code. You can also type the address and six digit code shown on the PC.
3. Send files from the phone to the PC, or drop files on the Transfer page to send them to the phone.

| Direction | How it works |
|:---|:---|
| **Phone to PC** | Files land in `Documents\QuickScan\Received`. You get a notification and can open them from the app. |
| **PC to phone** | Files wait in a queue. The phone picks them up while its QuickScan app is open on the Computer screen. |

Both devices must be on the same network. Nothing is sent to the internet.

### Security

- Pairing needs a single-use code that is shown only on the PC and expires after five minutes. Five wrong guesses cancel it.
- Each phone gets its own access token. Remove a phone from the Transfer page to revoke it.
- Traffic on your local network is **not encrypted**. Pair and transfer on a network you trust, not public Wi-Fi.
- Windows Firewall may ask to allow QuickScan the first time. Allow it on private networks only.

---

## Installation

1. Open the [latest release](../../releases/latest).
2. Download `QuickScan-Setup-x.y.z.exe` and run it.
3. Windows SmartScreen may warn about an unknown publisher because the installer is not code signed. Choose **More info**, then **Run anyway**.
4. The installer asks whether to install for **only me** or **anyone using this computer**. Only me needs no administrator permission and installs to `%LOCALAPPDATA%\Programs\QuickScan`. Anyone using this computer asks for administrator permission and installs to `C:\Program Files\QuickScan`. You can pick another folder either way.

**Updates.** QuickScan checks GitHub Releases when it starts and every few hours. New versions download in the background and install when you accept the prompt or close the app.

**Uninstalling.** Use **Settings, Apps, Installed apps, QuickScan, Uninstall**, or run `Uninstall QuickScan.exe` from the install folder. Your scans in the app data folder are kept.

Requires 64-bit Windows 10 or newer. If the camera does not start, open **Settings, Privacy and security, Camera** and allow desktop apps to use it.

---

## Building

Requires Node.js 22.

```
npm ci
npm test
npm start
npm run dist
```

`npm test` checks the scanning maths against simulated photos, the transfer server with a simulated phone, and PDF, Word and text recognition output. The installer is written to `dist`.

---

## Releasing

Releases are built by GitHub Actions on Windows.

1. Update `version` in `package.json`.
2. Push a version tag such as `v1.0.0`.

The installer is published under Releases.

---

## Built With

| Library | Used for |
|:---|:---|
| [Electron](https://www.electronjs.org) | Desktop shell |
| [Tesseract.js](https://github.com/naptha/tesseract.js) | Offline text recognition |
| [pdf-lib](https://pdf-lib.js.org) | PDF creation |
| [JSZip](https://stuk.github.io/jszip/) | Word documents |
| [node-qrcode](https://github.com/soldair/node-qrcode) | Pairing code |

---

## Roadmap

macOS and Linux versions, signatures, folders, page editing and PDF import.

---

## Disclaimer

QuickScan is an independent project and is **not affiliated with, endorsed by, or maintained by any other scanner app or company**. Windows is a trademark of Microsoft Corporation.

---

<div align="center">

**QuickScan for Desktop**

*Scan fast. Keep it private.*

<br>

[**Download Latest Release**](https://github.com/notfuz/QuickScan-Desktop/releases) · [**Report an Issue**](https://github.com/notfuz/QuickScan-Desktop/issues) · [**QuickScan for Android**](https://github.com/notfuz/QuickScan)

<sub>Developed and maintained by <a href="https://github.com/notfuz">notfuz</a></sub>

</div>
