# Installing the learnhub iPad build (free Apple ID, no Xcode)

CI produces an **unsigned** `learnhub-unsigned.ipa`. A sideloading tool on your Mac signs it with your
**free Apple ID** and installs it over USB or Wi-Fi.

**Recommended tool:** **Sideloadly**. It is simplest for one-off IPAs and needs nothing on the iPad.
**Fallback:** **AltStore Classic with AltServer**.

## Limits of a free Apple ID
These are Apple's limits, so they apply to every tool.
- **7-day expiry:** the app stops launching 7 days after signing. Re-install or refresh it; your data is kept if the bundle ID stays the same.
- **3 sideloaded apps per device at once.** With AltStore, AltStore itself takes one of the three.
- **10 App IDs per rolling 7 days.** Every *new* bundle ID uses one, so don't change the bundle ID needlessly. Re-installing `dev.learnhub.app` reuses its ID.
- **Capabilities:** no iCloud, push, App Groups and so on. The app doesn't use any.
- Your Apple ID password goes to Apple through the tool. Consider a secondary Apple ID used only for sideloading.

## One-time setup on the iPad
1. Set a passcode on the iPad. Developer Mode and sideloading need one.
2. **Developer Mode** (required on iPadOS 16 and later):
   - It only appears in Settings after a developer-signed app has been installed or the iPad has been connected to a tool. If you don't see it yet, do step 3 of the Sideloadly steps below first.
   - Settings → Privacy & Security → Developer Mode → On → Restart → confirm "Turn On".

## Get the IPA
- **In a browser:** GitHub → repo → Actions → workflow **ipad** → latest green run → Artifacts → `learnhub-unsigned-ipa`. You get a zip; unzip it to get `learnhub-unsigned.ipa`.
- **From the terminal:** `gh run download <run-id> -n learnhub-unsigned-ipa`
- Artifacts are kept for 90 days.

## Recommended: Sideloadly (macOS)
1. Download Sideloadly for macOS from https://sideloadly.io (only from there). Open the `.dmg`, drag it into Applications and launch it.
   - If macOS asks for permissions or a helper/daemon install, allow it.
2. Connect the iPad with a USB cable, unlock it, and tap **Trust This Computer**.
   - Optional, for Wi-Fi installs later: in Finder, select the iPad and enable "Show this iPad when on Wi-Fi".
3. In Sideloadly:
   1. Pick the iPad in the device dropdown.
   2. Enter your Apple ID.
   3. Drag `learnhub-unsigned.ipa` into the window and click **Start**.
   4. Enter your Apple ID password and the 2FA code when asked.
   5. Leave *Advanced options* at their defaults. Don't change the bundle ID, or each install uses a new App ID.
4. On the iPad: Settings → General → **VPN & Device Management** → under *Developer App*, tap your Apple ID → **Trust**.
5. Enable Developer Mode now if you haven't yet (see above). The iPad restarts. Then launch **learnhub**.
   - You should see the login screen. What to try next: [MVP-DEVICE-CHECKLIST.md](MVP-DEVICE-CHECKLIST.md).

**Updating to a new CI build:** download the new IPA and repeat step 3. It replaces the app in place.

**Before day 7:** re-run step 3 with the same IPA, or enable Sideloadly's auto-refresh. Auto-refresh only works while the Mac is on, Sideloadly's daemon is running, and the iPad is reachable over the same Wi-Fi or USB.

## Fallback: AltStore Classic + AltServer (macOS)
Use this if Sideloadly fails to sign or install, for example after an Apple sign-in change that one tool has patched before the other.

**Requirements:** macOS 11 or later; AltStore Classic 2.x needs iPadOS 17.4 or later.

1. Download AltServer from https://altstore.io, move `AltServer.app` to /Applications and launch it. It runs in the menu bar.
2. Connect the iPad by USB, unlock it, and tap Trust. In Finder, enable "Show this iPad when on Wi-Fi".
3. AltServer menu → **Install AltStore** → choose the iPad → enter your Apple ID.
   - If AltServer asks to install a Mail plug-in, follow its prompt.
4. On the iPad:
   1. Settings → General → VPN & Device Management → trust your Apple ID.
   2. Enable Developer Mode if prompted.
   3. Open AltStore and sign in with the same Apple ID.
5. Install learnhub using either:
   - AirDrop or Files: save `learnhub-unsigned.ipa` to the iPad, then AltStore → **My Apps** → **+** → pick the IPA.
   - Or: AltServer menu (hold ⌥ Option if needed) → **Sideload .ipa…** → choose the iPad and the IPA.
6. AltStore refreshes apps over Wi-Fi in the background while AltServer is running on the same network. You can also open AltStore → My Apps → **Refresh All**.

## Troubleshooting
- **"Unable to verify app" or "untrusted developer":** trust the profile under VPN & Device Management (needs internet).
- **App won't open after a week:** the signature expired. Re-sign or refresh it.
- **"Maximum App ID limit reached":** wait for the 7-day window to roll over, or reuse the same bundle ID.
- **Invalid signature or date errors:** set the date and time on the Mac and the iPad to automatic.
- **"Developer Mode required" on launch:** enable it (see above).
- **Device not detected:** re-plug it, unlock it, tap Trust again, and restart both devices.
- If all free tools break, a paid Apple Developer account ($99/yr) unlocks TestFlight (decision 0014) and 1-year signing.
