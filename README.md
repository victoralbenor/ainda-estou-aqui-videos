# Ainda Estou Aqui Videos

Browser-based screen sharing for a small group (2 to 5 friends), tuned for games. Video goes directly between browsers (WebRTC, peer-to-peer), so there is no account, no chat, and no voice call. Settings aim for smooth 60 fps, high bitrate, hardware H.264 encoding, and low-latency playback.

**Access control:** the secret room link (`/r/<id>`) is the only lock. Anyone with the link can join, so share it only with your friends and do not post it publicly.

## Using it

1. Open the site and click **Create room**.
2. Copy the link and send it to your friends.
3. Click **Share screen**.
4. Friends see that you are live and click **Assistir** (Watch) to start receiving the video. Nothing is sent to anyone who doesn't click.

Use **Chrome or Edge**. Firefox cannot share system audio.

**To share game audio on Windows:** when the picker opens, choose **Entire screen** and tick **Share system audio**. You can also pick a browser tab and tick **Share tab audio**. Window capture has no audio.

**Mobile devices can only watch**, not share.

**Tip:** run games in *borderless windowed* mode. Exclusive fullscreen can capture as black or stutter.

## Who can watch

While you are live, your own tile shows how many people are watching and their names. Under **Sua transmissão** in the sidebar you can:

- **Expulsar** (kick): stop sending to someone, for example if they are away. They can click **Assistir** again whenever they want.
- **Bloquear** (block): kick someone and keep them out until you click **Desbloquear**.
- Change **Quem pode assistir** to **Só quem eu permitir** (only people I allow). Nobody can watch until you click **Permitir**, including people already watching. Friends can ask to watch, and the stream starts for them once you allow it.

The mode and lists are saved in your browser. There are no accounts, so people are identified **by name**: someone who changes their name gets around a block.

## Windows app

Want to share only one app's audio, such as just the game? Download the Windows app:

**[Download the Windows app](https://github.com/victoralbenor/ainda-estou-aqui-videos/releases/latest/download/AindaEstouAqui-Setup.exe)**

It works like the website, but lets you share audio from a single app instead of the whole system. It requires Windows 10 version 2004 or newer.

The app is not code-signed, so Windows SmartScreen may show a warning. Click **More info** (Mais informações), then **Run anyway** (Executar assim mesmo).

## Quality and bandwidth

The sharer uploads one stream per viewer, so the upload needed is about:

> bitrate x viewers, for example 12 Mbps x 3 viewers = 36 Mbps

The selected resolution is a maximum. When the connection or the encoder can't keep up, **Priorizar** (Prioritize) decides what gives way:

- **Fluidez** (default): keeps fps, lowers resolution. Best for fast games.
- **Equilibrado:** lowers a bit of both.
- **Nitidez:** keeps resolution, lowers fps. Best for text and slow games.

If the stream stutters, lower the quality preset. Each viewer's tile shows fps, bitrate, round-trip time (RTT), and whether the connection is **direct** or **relay** (relay means traffic goes through a TURN server).

When quality is reduced, a notice on the tile tells both the streamer and the viewer why. Open **Diagnóstico** in the sidebar for details per connection. **Copiar diagnóstico** copies the last few minutes of statistics so you can send them to someone. The report has no names, IP addresses, or room link, and the app never uploads it.

## Run it locally

1. Install Node.js 20 or newer.
2. In this folder, run:
   ```
   npm install
   npm start
   ```
3. Open http://localhost:3000

Screen capture works on localhost without HTTPS.

## Deploy on Render (free)

1. Push this folder to a GitHub repository.
2. In Render, choose **New > Blueprint** and select the repository. Render reads `render.yaml` automatically.
3. Wait for the deploy to finish, then open the service URL.

Notes:
- The free tier sleeps after about 15 minutes of inactivity. The first visit after that takes about 30 to 60 seconds to wake up.
- **Alternative:** Fly.io. Run `fly launch` in the folder; it detects Node. Use internal port 3000, or set the `PORT` environment variable.

## TURN servers (optional)

Only needed if a friend sees a black tile or never connects. This usually happens on strict networks, mobile data, or corporate Wi-Fi.

1. Get free TURN credentials, for example from Metered.ca (free "Open Relay" tier) or Cloudflare Calls TURN.
2. In the Render dashboard, open the service's **Environment** settings and set:
   - `TURN_URLS`: comma-separated list, for example `turn:host:3478,turns:host:443?transport=tcp`
   - `TURN_USERNAME`
   - `TURN_CREDENTIAL`
3. Redeploy or restart the service.

Relayed traffic adds latency and counts against your TURN provider's quota.

## Limits

- The design is a **mesh**: every viewer connects directly to the sharer. This works well for up to about 5 people.
- Larger groups need a media server (an SFU), which this project does not include.
