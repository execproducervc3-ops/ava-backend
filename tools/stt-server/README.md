# Set up AVA's own speech-to-text on the Mac mini

**For Claude on the Mac mini, working with Rohan.** Rohan owns AVA (askvincy.com). AVA's dialect exercise lets invited people send WhatsApp voice notes; AVA needs to turn each one into words. This guide sets up a small speech server on this Mac mini using Whisper (free and open), so the audio stays on Rohan's own machine.

Ground rules while doing this:
- Go step by step and tell Rohan what you are about to install before you install it.
- **Never print the secret token in your replies or save it anywhere except where this guide says.** Rohan will paste it into Netlify himself.
- Do not change anything outside the folder `~/stt` and the programs named below.
- If a step fails, show Rohan the error and stop. Do not try workarounds that open the machine to the internet any other way.

## What gets built
`AVA (Netlify, in the cloud)  →  secure tunnel  →  this Mac mini: speech server on 127.0.0.1:8787  →  ffmpeg + whisper.cpp  →  words back to AVA.`
The server accepts one recording at a time, returns the words, and deletes the audio straight away. Anyone without the token is refused.

## 1. Install the programs
```bash
# Homebrew is assumed. If `brew` is not found, stop and tell Rohan.
brew install whisper-cpp ffmpeg cloudflared
ls "$(brew --prefix)/bin" | grep -i whisper     # expect whisper-cli (note the exact name)
which node || brew install node                  # the server is plain Node, no packages needed
```
If the program is called something other than `whisper-cli`, remember the name: it goes in `WHISPER_BIN` below.

## 2. Download the speech model
`large-v3-turbo` quantised is a good fit for an M1 with 16 GB: accurate and fast.
```bash
mkdir -p ~/stt && cd ~/stt
curl -L -o ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
ls -lh ggml-large-v3-turbo-q5_0.bin              # roughly half a gigabyte
```
If that download is refused or the file is tiny, tell Rohan. A smaller fallback is `ggml-medium-q5_0.bin` from the same page.

## 3. Save the server
Save the code in the last section of this file as `~/stt/server.js`.

## 4. Make the secret token (keep it private)
```bash
cd ~/stt
openssl rand -hex 32 > token.txt && chmod 600 token.txt
```
Do not display it in chat. Rohan will open `~/stt/token.txt` himself when he needs to copy it into Netlify.

## 5. Start the server
```bash
cd ~/stt
STT_TOKEN="$(cat token.txt)" \
WHISPER_MODEL="$HOME/stt/ggml-large-v3-turbo-q5_0.bin" \
WHISPER_BIN=whisper-cli \
node server.js
```
It should print `AVA speech server on http://127.0.0.1:8787`. Leave it running in this terminal for now (step 9 makes it permanent).

## 6. Test it on this machine (new terminal window)
```bash
cd ~/stt
say -v Samantha -o test.aiff "Where you going this afternoon"
curl -s -X POST http://127.0.0.1:8787/transcribe \
  -H "Authorization: Bearer $(cat token.txt)" \
  -H "Content-Type: audio/aiff" --data-binary @test.aiff
```
Expected: `{"text":"Where you going this afternoon"}` or close. Then check that a wrong token is refused:
```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:8787/transcribe -H "Authorization: Bearer nope" --data-binary @test.aiff   # expect 401
```
Also time a real, longer clip. AVA has about 11 seconds to get an answer, so tell Rohan how long a 30-second recording takes (try `say` with a longer sentence). If it takes longer than about 9 seconds, switch to a smaller model and say so.

## 7. Open the tunnel
```bash
cloudflared tunnel --url http://127.0.0.1:8787
```
It prints an address like `https://something-random.trycloudflare.com`. Test it from this machine:
```bash
curl -s https://THE-ADDRESS/health      # expect {"ok":true}
```
Tell Rohan the address (the address is not secret on its own; the token is). **A quick tunnel gets a new address every time it restarts**, which is fine for tonight. A permanent address needs a free Cloudflare account and a named tunnel; offer to set that up later.

## 8. Rohan puts two settings into Netlify (not Claude)
In Netlify for the AVA site: Site configuration, Environment variables:
- `STT_URL` = the tunnel address from step 7 (no path on the end)
- `STT_TOKEN` = the contents of `~/stt/token.txt`

Then redeploy the site. This needs the AVA change in pull request "Dialect: use AVA's own speech server when STT_URL is set" to be merged first. The Dialect admin tab then says "on, using AVA's own server".

## 9. Keep it running (after it works)
Save as `~/Library/LaunchAgents/com.ava.stt.plist`, replacing the two `YOURNAME` paths and the token line with the contents of token.txt (the file is only readable by Rohan, `chmod 600`):
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.ava.stt</string>
  <key>ProgramArguments</key><array><string>/opt/homebrew/bin/node</string><string>/Users/YOURNAME/stt/server.js</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>STT_TOKEN</key><string>PASTE-TOKEN-HERE</string>
    <key>WHISPER_MODEL</key><string>/Users/YOURNAME/stt/ggml-large-v3-turbo-q5_0.bin</string>
    <key>WHISPER_BIN</key><string>/opt/homebrew/bin/whisper-cli</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>/Users/YOURNAME/stt/server.log</string>
</dict></plist>
```
```bash
chmod 600 ~/Library/LaunchAgents/com.ava.stt.plist
launchctl load ~/Library/LaunchAgents/com.ava.stt.plist
```
Also stop the Mac mini from sleeping (System Settings, Energy) so voice notes keep working.

## If something goes wrong
- `401` from AVA's side: the token in Netlify does not match `~/stt/token.txt`.
- Voice notes fail only when the Mac mini is asleep, off or the tunnel is down: AVA tells the person "I couldn't hear that one, please send it again". She does not fall back to any outside service.
- Whisper is told the language is English. Vincentian speech may still come out wrong; that is exactly what the exercise measures.

## The server code
It is `server.js` in this folder.
