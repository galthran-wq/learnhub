# S9 voice on the iPad: device checklist

About 25 minutes. Install the `learnhub-unsigned-ipa` artifact with Sideloadly ([INSTALL.md](INSTALL.md)), set the server to `https://voice.learnhub.5.9.39.154.sslip.io` (the S9 preview: same password and code as the main app, its own projects; the `S9 voice spike` project has Think Python) and log in, open a project with a book and open the chat panel.

Voice config tried (ask the server operator; they switch `voice.yaml`): [ ] cascade  [ ] Phonic  [ ] other: ______

## 1. Start a call
- [ ] Open an **existing chat** and start a call from it. The iOS microphone prompt appears **once** (the first call only). Allow it.
- [ ] The tutor's first reply shows it knows the earlier chat (it continues that chat; the transcript lands in the same chat).
- [ ] Second call: no prompt.

Notes:

## 2. Speaker on, 10 minutes (S9 test 10)
No headphones, iPad speaker at a normal volume, talk for 10 minutes.
- [ ] No self-interruptions: the tutor never stops or answers itself because it heard its own voice.
- [ ] The mic level stays stable: it still hears you normally at minute 10, also when you speak quietly.
- [ ] Route change: plug headphones in mid-sentence, then pull them out. Audio moves to them and back to the speaker; the call goes on and the tutor still hears you.
- [ ] Bluetooth (if you have a headset or AirPods): connect and disconnect during the call. Same as above.

Notes (minute at which anything went wrong):

## 3. The reader during a call
- [ ] Ask about a passage: the tutor navigates, highlights and draws in the **native reader** while it speaks.
- [ ] How far ahead of or behind the spoken sentence do the highlights land? ______

## 4. Background
- [ ] Switch to another app during a call: the mic stops (expected; WKWebView can't record in the background). Coming back: note whether the call recovers or has to be restarted.

Notes:

## 5. How it feels
For each config you tried:

| | cascade | Phonic |
|---|---|---|
| Latency (end of your sentence → first word): fine / slow / too slow | | |
| Turn-taking: cuts you off in pauses? waits too long? | | |
| Voice quality | | |
| Interrupting it mid-sentence: stops quickly, picks up what you said? | | |
| Overall: would you study with it? | | |

Anything else, with a screenshot or screen recording if something looked wrong:
