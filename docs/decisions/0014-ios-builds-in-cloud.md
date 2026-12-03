# 0014: iOS builds on cloud CI, distributed via TestFlight
Status: accepted · Date: 2026-12-03

## Context
iOS apps need Xcode on macOS. The user has a Mac but prefers cloud builds. The AI agent works on Linux and needs to build and test without the user. Free Apple IDs give 7-day app installs.

## Decision
- Build and test with **GitHub Actions macOS runners** (primary) or **Xcode Cloud** (backup).
  - GitHub: standard GitHub-hosted runners, macOS included, are **free with no minute cap in public repositories**. Larger macOS runners (12-core, M2 Pro) are billed even on public repos, so don't use them. **The repo must be public from day one**: in a private repo the free allowance is about $12/month on the Free plan, which is only about 190 minutes of macOS (macOS costs about 10× Linux, $0.062/min).
  - Xcode Cloud: **25 compute hours/month included** with the Apple Developer Program ($99/yr); more costs $49.99/month for 100 h. One licensing wiki shows ambiguous wording about this changing; re-check the agreement when we sign up.
- Run XCUITest in the iPad simulator, and upload screenshots and recordings as artifacts.
- Distribute through TestFlight.
- Requires an Apple Developer account ($99/yr).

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
- The repo has to be private.
- CI minutes or queue times become a bottleneck.
