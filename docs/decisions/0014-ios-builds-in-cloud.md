# 0014: iOS builds on cloud CI; unsigned IPA, sideloaded with a free Apple ID
Status: accepted, amended 2026-12-03 after spike S5 · Date: 2026-12-03

## Context
iOS apps need Xcode on macOS. The user has a Mac but prefers cloud builds. The AI agent works on Linux and needs to build and test without the user. Free Apple IDs give 7-day app installs.

## Decision
- Build and test with **GitHub Actions macOS runners** (primary) or **Xcode Cloud** (backup).
  - GitHub: standard GitHub-hosted runners, macOS included, are **free with no minute cap in public repositories**. Larger macOS runners (12-core, M2 Pro) are billed even on public repos, so don't use them. **The repo must be public from day one**: in a private repo the free allowance is about $12/month on the Free plan, which is only about 190 minutes of macOS (macOS costs about 10× Linux, $0.062/min).
  - Xcode Cloud: **25 compute hours/month included** with the Apple Developer Program ($99/yr); more costs $49.99/month for 100 h. One licensing wiki shows ambiguous wording about this changing; re-check the agreement when we sign up.
- Run XCUITest in the iPad simulator, and upload screenshots and recordings as artifacts.
- Distribute through TestFlight.
- Requires an Apple Developer account ($99/yr).

## Amendment (2026-12-03, spike S5: PASS)
The user has **no paid Apple Developer account** and won't install Xcode. So:
- **CI builds an unsigned `.ipa`** (`CODE_SIGNING_ALLOWED=NO`).
- **You sideload it with Sideloadly on the Mac,** using a free Apple ID. AltStore Classic is the fallback. Steps: [apps/ipad/INSTALL.md](../../apps/ipad/INSTALL.md).
- **Caveats:**
  - Developer Mode must be on.
  - Free-ID signatures expire after **7 days** (Sideloadly can auto-refresh over Wi-Fi).
  - At most 3 sideloaded apps, and 10 new App IDs per week, so the bundle id stays fixed (`dev.learnhub.app`).
  - No iCloud, push or App Groups entitlements.
- **TestFlight and Xcode Cloud both need the paid account.** They are the upgrade path, not the current plan.
- **Measured on standard `macos-15` runners:**
  - Xcode 26.3, iPad simulator on iOS 26.2.
  - IPA job about 40 s.
  - Test job 6–10 min, mostly simulator boot and a cold build.
  - Runs queue when several macOS workflows run at once, so CI uses `concurrency` groups.
- Green runs: [47165465637](https://github.com/galthran-wq/learnhub/actions/runs/47165465637).

## Alternatives considered
- **Building on the user's Mac:** works, but needs the user present (or SSH access).
- **Codemagic:** a paid alternative.

## Consequences
- The agent can verify correctness: stroke placement while scrolling and zooming, save and reload, AI navigation.
- **Only the user can judge real Pencil feel** on the device.

## Evidence
- [Bitrise: GitHub Actions runners 2026](https://bitrise.io/blog/post/best-github-actions-runners-in-2026-and-hidden-pricing-traps-to-avoid) · [GitHub Actions billing explained (trimci)](https://trimci.com/learn/github-actions-billing-explained/) · [cicdpipelinecost](https://cicdpipelinecost.com/github-actions-pricing): third-party summaries of GitHub's billing docs, checked 2026-12-03
- [Xcode Cloud overview (Apple)](https://developer.apple.com/xcode-cloud/) · [Xcode Cloud pricing (macyou)](https://macyou.co/blog/xcode-cloud-pricing)
- [ipad-platform-and-ink](../research/2026-12-03-ipad-platform-and-ink.md)
- Discussion on 2026-12-03.

## Revisit when
- Apple breaks free-account sideloading tools, or more than 3 apps or a longer validity is needed: buy the paid account and switch to TestFlight.
- The repo has to be private.
- CI minutes or queue times become a bottleneck.
