<h1 align="center">
  FocusTube
</h1>
<p align="center">
  <img src="https://img.shields.io/github/stars/Naanthaa-Antha-Paiyan/focus-tube?style=flat-square&logo=github" alt="GitHub Stars">
  <img src="https://img.shields.io/github/v/release/Naanthaa-Antha-Paiyan/focus-tube?style=flat-square" alt="Latest Release">
  <img src="https://img.shields.io/badge/LG-webOS-000000?logo=webos&logoColor=white&style=flat-square" alt="webOS">
  <img src="https://img.shields.io/badge/Based%20on-webosbrew%2Fyoutube--webos-red?style=flat-square" alt="Based on webosbrew/youtube-webos">
</p>

<p align="center">
  Anti-doomscroll, ad-free YouTube app for LG webOS TV — forked from <a href="https://github.com/webosbrew/youtube-webos">webosbrew/youtube-webos</a>.
</p>

![Configuration Screen](./screenshots/1_sm.jpg?raw=true)
![Segment Skipped](./screenshots/2_sm.jpg?raw=true)

---

## What's Added in FocusTube

Built on top of **YouTube Ad-Free (`webosbrew/youtube-webos`)**, FocusTube keeps intentional viewing while removing Shorts doomscrolling traps and improving TV navigation:

- **Play Shorts in the Long-Form Watch Player** — opens Shorts inside the regular video player with full progress/seek bar, standard Left/Right D-pad seeking, no Down-to-scroll-next behavior, and no auto-looping at the end.
- **Hide Shorts from Side Navigation** — removes the Shorts tab from the left sidebar (and disables launch-to-Shorts), while keeping Shorts discoverable via Home and Search.
- **Shorts Metadata Details** — displays channel name, view count, upload date, and video duration on Shorts tiles while browsing (persistent across thumbnail focus changes) as well as during playback.
- **Side-by-Side Squeezeback Comments** — shrinks 16:9 videos cleanly to the left with rounded corners when opening comments instead of covering the video; keeps vertical Shorts-format videos full height and centered in the remaining space left of the comments panel.
- **End Screen Comments & Channel Buttons** — adds **Comments** (with comment count) and **Channel** buttons right next to Replay on the video end screen so you don't need to replay a video just to read comments or visit the creator's channel.
- **Shorts Scroll Lock & Remote Fallback** — locks Shorts reel navigation (`lockShortsScroll`) when using the Shorts player and maps Up/Down to seek backward/forward inside the Short.

## Upstream Features (from `webosbrew/youtube-webos`)

- Ad Blocking
- [SponsorBlock](https://sponsor.ajay.app/) Integration
- [Autostart Support](#autostart)
- Force Highest Video Quality
- Audio-Only Mode (🟦 Blue button on remote)
- Full Animation Support
- Shorts Removal (optional full removal from subscriptions)
- Higher-Quality Thumbnails
- On-Screen Clock Overlay
- YouTube Logo Removal
- Remove end screens
- Bypass account selector screen

> [!NOTE]
> Press the 🟩 **Green** button on your remote to access the configuration screen and toggle any FocusTube or upstream feature.

---

## Requirements

- Uninstall the official YouTube app before installing this one.

---

## Installation

You can install the app using one of the following methods:

- **[Device Manager](https://github.com/webosbrew/dev-manager-desktop):**
  Use a pre-built `.ipk` file from the [Releases](https://github.com/Naanthaa-Antha-Paiyan/focus-tube/releases) page (or build from source below).
- **Command Line (webOS CLI):** Configure the tools [below](#development-setup).

---

## Credits

This project is a fork of [**webosbrew/youtube-webos**](https://github.com/webosbrew/youtube-webos), which provides the ad-free YouTube webOS wrapper, SponsorBlock integration, and core patches (`GPL-3.0-only`).

---

## Autostart

To enable autostart, run the following command needs to be executed on the TV via **SSH** or **Telnet**:

```sh
luna-send-pub -n 1 'luna://com.webos.service.eim/addDevice' '{"appId":"youtube.leanback.v4","pigImage":"","mvpdIcon":""}'
```

This allows the app to show up as an input source and launch automatically if it was the last used app. It will remain active in the background for faster startup (minor increase in idle memory usage).

To disable autostart:

```sh
luna-send-pub -n 1 'luna://com.webos.service.eim/deleteDevice' '{"appId":"youtube.leanback.v4"}'
```

---

## Development Setup

### Pre-requisites

- The latest **Node.js** LTS release. Refer to `devEngines` in [`package.json`](package.json) for the minimum version.
- **pnpm**. If you already have `Node.js`, you can have it automatically setup by running `corepack enable`.
- **git**

### Setup

1. Clone the repository.

   ```sh
   git clone https://github.com/Naanthaa-Antha-Paiyan/focus-tube.git
   cd focus-tube
   ```

2. Install dependencies.

   ```sh
   pnpm install
   ```

### Building an IPK

```sh
pnpm run build:dev
pnpm run package
```

The `.ipk` file will be generated in the project root directory. You can stop here if you're fine with installing the IPK via [the webOS Dev Manager app](https://github.com/webosbrew/dev-manager-desktop). Alternatively, continue below if you want to make it so you can install the IPK on your TV with one command.

### On the TV

> [!IMPORTANT]
> If your TV is rooted, follow [the alternative setup section](#alternate-setup-rooted-tv) instead and then skip to [installing to the TV](#installing-to-the-tv)

1. Create an [LG Developer account](https://webostv.developer.lge.com/login)
2. Install the [**Developer Mode** app](https://in.lgappstv.com/main/tvapp/detail?appId=232503) from the LG Content Store
3. Navigate to the app, Log-in in with LG Developer Credentials and enable:
   - Developer Mode
   - Key Server

### Add the TV to the CLI

```sh
pnpm exec ares-setup-device
```

Follow the prompts:

1. Add device
2. Enter IP from the Developer Mode app
3. Use default values unless needed
4. Enter 6-digit passphrase shown on the TV screen

Verify:

```sh
pnpm exec ares-setup-device --list
```

Sample output:

```log
name            deviceinfo                     connection  profile    passphrase
--------------  -----------------------------  ----------  -------    ----------
mytv (default)  prisoner@192.168.137.102:9922  ssh         tv         EF32E8
```

---

## Installing to the TV

```sh
pnpm run deploy # Installs to the default device selected via `ares-setup-device`.
```

## Debugging

webOS supports the standard Chrome Devtools Protocol which allows you to inspect the app.

```sh
ares-inspect -d <device_name> --app youtube.leanback.v4
```

Or if you've set your TV as the default device:

```sh
pnpm run inspect
```

---

## Alternate Setup (Rooted TV)

1. Enable SSH via Homebrew Channel
2. Generate SSH key:

   ```sh
   ssh-keygen -t rsa
   ```

3. Copy `id_rsa` to `~/.ssh` (Windows: `%USERPROFILE%\.ssh`)
4. Append `id_rsa.pub` to `/home/root/.ssh/authorized_keys` on the TV
5. Set up device:

   ```sh
   ares-setup-device -a webos \
     -i "username=root" \
     -i "privatekey=id_rsa" \
     -i "passphrase=SSH_KEY_PASSPHRASE" \
     -i "host=TV_IP" \
     -i "port=22"
   ```

---

## Quick Commands

### Build, Install, and Launch

```sh
pnpm run build:dev && pnpm run package && pnpm run deploy && pnpm run launch
```

To launch a specific video directly:

```sh
pnpm run launch -- -p '{"contentTarget":"v=F8PGWLvn1mQ"}'
```
