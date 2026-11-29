# AnyAgent Console — Product Requirements Document (PRD v3: operator console for phone and web)

| | |
|---|---|
| Status | Draft for owner review. Answer OWN-01 and OWN-11 before Phase 0 starts. |
| Date | 2026-11-29 |
| Owner | Guilherme |
| Code baseline | commit 09d68dd on main |
| Follows | [PRD v2 — agent control plane](PRD-v2-agent-control-plane.md), [Requirements 2026-11](REQUIREMENTS-2026-11.md) |
| Related | [Market comparison](MARKET-COMPARISON.md), [Roadmap](ROADMAP.md), [Privacy](PRIVACY.md), [Networking](NETWORKING.md) |

**How to read this document.** Section 1 gives the decision, the verified need and the eleven questions only you can answer (OWN-01..OWN-11). Section 2 shows who uses the Console and the journeys it must support. Section 3 is the iOS-style design. Sections 4 and 5 list the functional requirements. Section 6 is the architecture and the core fixes that come first. Section 7 covers security, privacy, accessibility and testing. Section 8 is the delivery plan, the native-app option, risks and open questions. Appendix A maps every source id to its origin.

## Contents

- [1. Decision and context](#1-decision-and-context)
- [2. Users, journeys and success measures](#2-users-journeys-and-success-measures)
- [3. Experience design](#3-experience-design)
- [4. Functional requirements A: access, fleet, pairing and review](#4-functional-requirements-a-access-fleet-pairing-and-review)
- [5. Functional requirements B: inbox, tasks, notifications, governance, Telegram and CLI](#5-functional-requirements-b-inbox-tasks-notifications-governance-telegram-and-cli)
- [6. Platform, architecture and core fixes](#6-platform-architecture-and-core-fixes)
- [7. Quality attributes](#7-quality-attributes)
- [8. Delivery and Phase 2 native apps](#8-delivery-and-phase-2-native-apps)
- [Appendix A. Reference register](#appendix-a-reference-register)

## 1. Decision and context

### 1.1 In short

> - **Yes to "a mobile and web application, iOS style".** It is AnyAgent Console: one installable Progressive Web App (PWA), served by your own hub, with one code base and one address (DEC-01).
> - **On the phone** it is a Home Screen app that opens on the Inbox. You approve or deny tasks, approve or reject pairings and agent reviews, and read task output. Widening access needs a fresh passkey check (step-up). **On the desk** any modern browser shows three columns for tokens, audit, devices and policy (DEC-02, DEC-12).
> - **It does not** chat, start new tasks, act as a terminal, or approve anything from a notification or the lock screen. Widgets, Live Activities, haptics, Siri and Watch are Phase 2 (gated) (DEC-04, DEC-06).
> - **Order of work:** Phase 0 — Core fixes, Phase 1 — Headless admin, M1 — Read-only console, M2 — Inbox and actions, M3 — Security admin. The total is 38–51 person-weeks for one person (about 9–12 months full time). Phase 0 plus Phase 1 (14–19 person-weeks) is useful on its own. After M1, you choose whether to go on: your decision OWN-08 (continue after M1?) (DEC-05, DEC-39, UC-07).
> - **App Store apps are gated, not first.** For iOS push, a store app needs a push relay: a small server that the AnyAgent project would have to run. A store app cannot use passkeys for your own hub address, because Apple fixes those addresses when the app is built. A full native app specification (the NAT requirements) is ready, so you can still choose native first: your decision OWN-01 (DEC-04).

### 1.2 How to read this document

Pick your row. Ids work as links: search the document for the id.

| Reader | Read | Time (about) |
|---|---|---|
| You, the owner | Sections 1 and 2; 3.2 and the 3.7 wireframes; 8.2 Phase plan; 8.5 native apps | 90 min |
| Designer | 2.5 Journeys; Section 3 | 75 min |
| Engineer | Sections 4 and 5 (features), 6 (platform), 7 (quality) | 3 h |
| Security reviewer | 6.5 Authentication; 7.2 Security; 7.3 Privacy | 45 min |

The Glossary, Traceability and the Reference register close the document. The Glossary repeats this id legend.

| Group | Prefixes |
|---|---|
| Decisions | DEC decision; OWN your decision; ADR architecture decision record; OQ open question |
| Product | GOAL goal; NG non-goal; PRIN principle; ALT alternative; PER persona; JTBD job to be done; JRN journey; MET local metric |
| Experience | SCR screen; DS design system; NAV navigation; CNT strings; ADP platform adaptation; A11Y accessibility |
| Features | ENROLL enrollment; DEV devices; ACCESS remote access; HOME hub status; FLEET workers and agents; PAIR pairing; REVIEW agent review; INBOX approvals; TASK tasks; NOTIF notifications; TOKEN tokens; AUDIT logs; CONF configuration; PANIC pause; TG Telegram; CLI command-line interface |
| Platform | ARCH architecture; CORE core fix; API application programming interface; EVT live events; AUTH sign-in; DATA data model; PUSH push; PKG packaging; MODE access mode; FE frontend; SW service worker; OPS operations; MIG migration |
| Quality and delivery | SEC security; PRIV privacy; PERF performance; REL reliability; COMPAT compatibility; OBS diagnostics; QA testing; DOC documentation; NAT native app requirement; SPK spike; RISK risk |
| Evidence (read-only) | V verified code claim; E evidence; M market; P platform; T threat; S security control; CG critic gap; UC unsupported claim |

### 1.3 Your request and our answer

#### Mobile and web: one Console

DEC-01 answers your request with one responsive PWA, served by the hub on its own listener (UI_PORT 3030, loopback by default, DEC-08). Phones add it to the Home Screen, where it opens full screen. Desktops and iPads use any modern browser, with a sidebar and a list/detail split. It needs no store account, fee or push relay. It has domain limits too: passkeys and push need HTTPS (encrypted web traffic) on a host name, never a bare IP (Internet Protocol) address (UC-02, DEC-09). iOS push from a tailnet-only ts.net address stays unverified until SPK-01. The design targets iOS 26–27, with best effort down to iOS 17.4 (DEC-39).

#### What "iOS style" means

Apple's iOS 26/27 Human Interface Guidelines (HIG) give the structure (DEC-02; P3, P4, P5, M22). The SCR-09 Inbox, SCR-10 Task approval and desktop Inbox wireframes show the look.

It means:

- A floating tab bar with 5 short labels; a number badge on Inbox only.
- Large titles that collapse; grouped inset lists with chevrons.
- Swipe actions, each with a button equivalent. Approve is never a swipe.
- Sheets with detents and a grabber: Cancel leading, main action trailing.
- The system font, with Dynamic Type through `font: -apple-system-body`.
- Light and dark mode; translucency only on navigation chrome, with an opaque fallback.
- Open-license icons in the style of Apple's SF Symbols.
- Detailed approval sheets that follow What You See Is What You Sign (WYSIWYS). The full intent, agent@node and the worker key fingerprint come before any decision (T16, S16).

It does not mean:

- Liquid Glass on content, or copied refraction effects.
- Haptics (Safari has no vibration API; P5).
- One-tap approvals, or approving from the lock screen or a notification.
- Live Activities, widgets, Siri or Watch: Phase 2 (gated).
- Shipping Apple's SF Symbols or SF font files (license unclear).
- Chat bubbles or consumer onboarding (E56).

#### Android

Android gets the same PWA and design (OWN-02); only behavior adapts (system Back, the `system-ui` font, the install prompt). Chrome push goes through Google's Firebase Cloud Messaging (FCM). De-Googled phones, such as GrapheneOS, use ntfy with a deep link into the Console. SPK-01 tests these devices (DEC-03, DEC-24, UC-04).

#### Why native apps are gated

The Apple Push Notification service (APNs) signing key cannot ship to self-hosted hubs (P17). Native passkeys work only for domains fixed at build time (P26). App Review needs a reachable demo backend (P16). Phase 2 — Native apps (gated) opens only if all five gates hold (DEC-04):

1. Real demand for Live Activities, Watch or lock-screen actions, or widgets.
2. You accept, in a new architecture decision record (ADR), a content-free push relay run by the project.
3. A permanent demo hub exists for App Review.
4. You accept US$99 per year, the European Union trader disclosure and yearly SDK (software development kit) migrations (P29).
5. M2 has shipped, and the independent security review is done.

> **If you want native apps first**
> 1. Answer OWN-01 with (a) native first, or (b) PWA and native together.
> 2. Phase 0 and Phase 1 still come first. Gates 2–4 become prerequisites; gates 1 and 5 no longer apply. DEC-01 and DEC-04 change.
> 3. Cost: 14–22 more person-weeks, US$99 per year, a push relay and a demo hub. Push through the relay conflicts with the no-cloud and AIRGAP promises.
> 4. The Console stays either way (DEC-04). The native requirements start at NAT-01.

### 1.4 Why an interface is needed now

The research verdict is "yes, limited". Three gaps are verified in code.

**(a) A hub run as a service has no decision surface without Telegram (V1, V2, V16).** Under systemd, launchd, quickstart.sh and Docker compose, the hub's stdin is at end of file (EOF). Its interactive terminal (the REPL, read-eval-print loop) closes at start and never reopens. The cause is EOF, not a missing terminal. A remote pairing request then hangs silently. The worker gets no answer, and its pair code is already consumed. The hub does not crash. In a foreground terminal, the first Ctrl+C silently kills the REPL, and a second Ctrl+C shuts the hub down. Without BOT_TOKEN, a hub running as a service cannot approve a remote pairing, review an agent, manage tokens or revoke a worker. The only workaround is to stop the service and run the hub in a foreground terminal (V1).

**(b) Model Context Protocol (MCP) and Agent2Agent (A2A) approvals cannot be acted on remotely, and they expire unseen (V3, V4, V5).** The approval mode is stored per chat, and MCP, A2A and the hub REPL share chat 0. So Telegram's /approve never governs MCP or A2A tasks. Mode 'mcp' gates only routed calls. Telegram gets an 'MCP:' notice for every MCP call, not only for approvals. The notice cuts the intent to 80 characters and has no task id or buttons. A2A sends no notice. Pending approvals fail after 5 minutes and on every restart.

**(c) Governance lives in the terminal, and pairing needs a terminal or posts secrets (V14, V9, V12).** Tokens, the MCP audit and events exist only in the REPL. Pending pairings live only in memory, and nothing lists them. With WS_SECRET set, Telegram /pair posts the secret in plain text.

#### What a graphical Console adds, honestly

- Gap (a) needs no graphical interface. Phase 1 closes it with the admin socket and headless command-line interface (CLI) commands (DEC-07, CLI-05..CLI-25).
- Telegram can show full intents and buttons, and Phase 0 adds them (TG-02, TG-04). It cannot provide WebAuthn step-up or end-to-end encryption (UC-01, E35), and tokens must never pass through it (E3).
- So the Console adds three things together: phone decisions with a step-up bound to what you saw, a private surface for operators without Telegram, and desk administration.
- The evidence has limits: synthetic personas (E57) and no real user feedback (UC-06). Your request is the one real demand signal. Cursor's PWA was a vendor-hosted cloud service (M7); the OpenClaw details are medium confidence (M9, UC-10).

### 1.5 Current state

V1–V19 were checked by reading and running code; none was refuted outright. Phase 0 targets only the **Corrected** wording (DEC-40). CORE requirements give the code locations at HEAD 09d68dd.

| ID | Verdict | Corrected statement | Severity | Fixed by |
|---|---|---|---|---|
| V1 | partly | **Corrected:** stdin at EOF closes the REPL; a remote pairing then hangs silently with its code consumed. No crash. | high | CORE-07, CORE-05 |
| V2 | confirmed | **Corrected:** the first Ctrl+C silently kills the REPL; a second Ctrl+C shuts the hub down. | medium | CORE-08 |
| V3 | confirmed | Approval mode is per chat_id; CLI, MCP and A2A share chat 0, so Telegram /approve never governs MCP or A2A. | high | CORE-01, CORE-02, TG-05 |
| V4 | confirmed | Mode 'mcp' gates only routed calls; per-agent MCP tools run without approval. | medium | CORE-01, TG-05 |
| V5 | confirmed | **Corrected:** the 'MCP:' notice goes out for every MCP call, not only approvals, with no buttons. A2A sends none. Approvals fail after 5 min and on restart. | medium | CORE-03, TG-02 |
| V6 | partly | **Corrected:** CLI, MCP and A2A share chat 0, so a running MCP task becomes the CLI's session and receives its typed text. | medium | CORE-09 |
| V7 | confirmed | **Corrected:** `stop` (CLI and Telegram) sends nothing to the process. It deletes the session row and starts the next queued task while the old process keeps running. | high | CORE-10, TG-06 |
| V8 | confirmed | Revoke deletes rows only; the worker's socket stays open and authenticated. | medium | CORE-11 |
| V9 | confirmed | Pending pairings live only in memory; the code is consumed early; nothing lists them. | medium | CORE-05, TG-09 |
| V10 | confirmed | AUTO_APPROVE_LOOPBACK trusts the raw peer address, so same-host proxies and tunnels are auto-approved. | medium | CORE-12 |
| V11 | partly | **Corrected:** WS_SECRET and MCP_TOKEN were not logged in normal operation. Pair codes, new tokens and BOT_TOKEN (network-error edge case) were; 09d68dd fixed these. Agent result text is still mirrored into hub.log. | high | CORE-14, TG-08 |
| V12 | confirmed | A first `pair` also needs WS_SECRET, which Telegram /pair posts in plain text. No public worker address setting exists. | medium | CORE-06, TG-07 |
| V13 | partly | **Corrected:** MCP returns 'Task completed (<agent>@<alias>).', A2A returns an empty COMPLETED task, and MCP/A2A output leaks to the hub's stdout and journal. | high | CORE-18, CORE-09 |
| V14 | confirmed | Tokens, audit and events are REPL-only; README.md:201 claims "full feature parity". | low | DOC-03 |
| V15 | confirmed | add-worker.sh scans for mDNS (multicast Domain Name System), but nothing advertises. | low | NG-10 (out of scope); DOC-11 |
| V16 | confirmed | docker-compose publishes 8080 and 3000 on every interface; the hub gets no stdin or terminal. | medium | CORE-21 |
| V17 | confirmed | Unknown Telegram slash commands become tasks or agent input. | medium | TG-01, TG-14 |
| V18 | partly | **Corrected:** AIRGAP set in hub/.env is ignored, and '127.' host names pass the loopback check. The overstated text is in docs/NETWORKING.md:127-139 and docs/OPERATIONS.md; docs/PRIVACY.md does not mention AIRGAP. | high | CORE-19 |
| V19 | confirmed | setup.sh regenerates secrets and truncates hub/.env; add-worker.sh drops the worker identity. | high | CORE-20 |

For V11, 09d68dd added printSecret(), writeLine() masking and hub.log mode 0600. CORE-14 and TG-08 cover agent output in hub.log and the unset bot.catch (DEC-35).

### 1.6 Goals

Each goal has a local metric (MET) target or a milestone exit criterion. No metric leaves the hub (DEC-31).

| ID | Goal | How we measure it | By | Traces |
|---|---|---|---|---|
| GOAL-01 | **Decide safely from anywhere**, bound to what was shown. | MET-04: median 3 min or less for notified task approvals. MET-09: step-up failures below 2%. M2 exit: replay, stale-hash and race tests pass on every surface. | M2 | DEC-12, DEC-19, S14, S15 |
| GOAL-02 | **One view of all tasks, with output.** | M1 exit: the task list shows cli, telegram, mcp and a2a tasks. A pseudo-terminal (PTY) agent's task shows its 64 KiB output tail on a real iPhone and a desktop browser. | M1 | DEC-22, CORE-16, CORE-18, CG-01 |
| GOAL-03 | **Govern a headless hub.** | Phase 1 exit: with stdin at /dev/null and no BOT_TOKEN, a script on systemd, Docker compose and quickstart approves a remote pairing, approves and denies tasks, rejects a definition, creates and revokes a token, and pauses and resumes, all logged with actor 'cli'. | Phase 1 | DEC-07, V1, V16 |
| GOAL-04 | **Never lose an approval.** | Phase 0 exit: after a restart test, each pending approval is still pending or has expired; none failed with 'Hub restarted'. An unexpired pair code still works. From Phase 1: MET-12 is 0 after every restart. MET-03: expired below 10%, 4 weeks after M2. | Phase 0, Phase 1, M2 | DEC-18, DEC-20, V5, CG-13 |
| GOAL-05 | **Keep the privacy and AIRGAP promises, stated per mode.** | Phase 0 exit: AIRGAP=1 in hub/.env takes effect, and a log scan finds no secrets or agent output. M1 exit: zero third-party origins; docs state that access modes A, B, E and F (on loopback) work with AIRGAP=1, and that C and D need the internet. M2 exit: decrypted push payloads hold no content, and the hub refuses Web Push under AIRGAP=1. | Phase 0, M1, M2 | DEC-10, DEC-34, V18, UC-03 |
| GOAL-06 | **Feel like a well-made iOS Home Screen app.** | Phase 1 exit: you review SPK-07 on a real iPhone, and agreed changes are listed. M1 exit: Web Content Accessibility Guidelines (WCAG) 2.2 AA passes on real iOS 26 and 27 devices. MET-01: 3 or more active days a week for 4 weeks after M1. | Phase 1, M1 | DEC-02, DEC-30, OWN-08 |
| GOAL-07 | **Protect the MCP-bridge roadmap.** | The M1 checkpoint (OWN-08) is a DEC entry. Upkeep stays within about 0.5 person-week per month (DEC-39), checked at each milestone exit. MCP and A2A contract tests pass, except the listed CORE-13 and CORE-18 changes. | M1 checkpoint | DEC-05, DEC-39, E29, CG-10 |

### 1.7 Non-goals

These are out of v1. Any change of scope needs a new ADR (DEC-06).

| ID | Not in v1 | Reason | Guard or way back |
|---|---|---|---|
| NG-01 | Chat, a task composer, terminal input or a live terminal | Not a chat product (E12, E23) | No route writes to an agent's input; a composer needs an ADR (OQ-25). |
| NG-02 | Remote editing of agent definitions, worker names or .env | Settings stay in .env (DEC-38) | Configuration is shown read-only. |
| NG-03 | Viewing or rotating MCP_TOKEN or WS_SECRET | DEC-38 | Shown only as "set" or "not set". |
| NG-04 | Multi-user accounts and roles | One owner (DEC-16) | Reopen if shared operation becomes real. |
| NG-05 | Cost tracking | No data source | — |
| NG-06 | A Telegram Mini App | ALT-10 | — |
| NG-07 | Markdown or HTML (web page markup) rendering of output | Untrusted text stays plain (DEC-27) | — |
| NG-08 | Approving from a notification or the lock screen | Breaks WYSIWYS (T16) | A notification only opens the item (DEC-24). |
| NG-09 | Public internet exposure | Exposed agent panels are common (M10) | Never documented (DEC-10, DEC-33). |
| NG-10 | mDNS hub discovery | Nothing advertises (V15) | The scan is documented as not working. |
| NG-11 | Installer rework beyond DEC-36 | Separate work | CORE-20 covers the merge. |
| NG-12 | Native apps, haptics, Live Activities, widgets, Siri, Watch, any relay run by the project | DEC-04 | Phase 2 (gated). |
| NG-13 | Approvals through MCP elicitation or MCP Apps cards | Confused deputy (DEC-15) | A deep link to SCR-10 is a Could in M2. |

### 1.8 Alternatives considered

The research compared eleven options (CG-16); the spine fixes the rows. Abbreviations: SSH Secure Shell; LAN local area network; OS operating system; CSP Content Security Policy; ASVS L2 Application Security Verification Standard 5.0, Level 2; UI user interface; URL web address. DEC-10 defines the access modes: A loopback, B SSH tunnel, C tailnet, D own domain, E private certificate authority (CA) on a LAN, F container.

| Option | Verdict | Works as a service | WYSIWYS and step-up | AIRGAP | Phone usability | Attack surface | Effort |
|---|---|---|---|---|---|---|---|
| ALT-01 SSH from a phone into the headless CLI | Kept: the fallback and recovery path, from Phase 1. | Yes, once the Phase 1 admin socket exists (V1). | Full text; decide() checks the decision hash. No per-decision step-up. | Yes, on the LAN. | Poor: small terminal, typed ids, no push or badge. | None new; uses existing SSH. | Low: part of Phase 1. |
| ALT-02 Control socket plus `anyagent attach` | The socket carries every headless command (DEC-07); `attach` is a Phase 1 Could. | Yes. | Full text. The OS user is the authority. | Yes. | Only through SSH. | Minimal: a 0600 socket in a 0700 directory. | Low to medium. |
| ALT-03 Telegram-only parity | Secret-free fixes ship in Phases 0–1 (TG-01..TG-17); not enough alone. | Yes, when BOT_TOKEN is set. | Full text and bound buttons; cannot provide WebAuthn step-up or end-to-end encryption. | No. | Good and familiar. | Account takeover gives approvals; Telegram sees all content (E35); tokens must not go there. | Low: about 2 person-weeks in Phases 0–1. |
| ALT-04 Read-only status page (ROADMAP 1.3) | Absorbed into M1, with sign-in. Stopping at M1 stays possible (OWN-08). | Yes. | Not applicable (no actions). | Yes, in modes A, B, E and F (on loopback). | View only; nothing can be decided. | Same listener, auth and CSP baseline as the Console (S1, S2, S12). | Medium: most of M1's security cost. |
| ALT-05 MCP Apps cards or MCP elicitation | Not an approval path (DEC-15); a deep link to SCR-10 is a Could. | Yes. | No: the hub cannot verify what was shown; confused deputy. | Depends on the client vendor's cloud. | Only inside vendor apps during a conversation; no push. | Low for the hub; confused-deputy and prompt-injection risk. | Low to medium; client support unverified (M19). |
| ALT-06 ntfy action links (a signed approval URL) | ntfy alerts link into the Console (DEC-24); approve-by-link is rejected. | Yes. | Only if the link opens the Console; otherwise a bearer token. | Only with a LAN ntfy server; then not instant on iOS (M15). | Good for alerting. | Approval URLs leak through notification services. | Low. |
| ALT-07 Hub-served PWA (AnyAgent Console) | Chosen (DEC-01). | Yes: a separate UI listener, independent of stdin. | Yes: untruncated sheets; WebAuthn step-up bound to the decision hash. | Modes A, B, E and F (on loopback); push off. | Good: Home Screen, iOS style; push when installed (ts.net unverified, SPK-01). | High (T1); contained by loopback default, passkeys, CSP, ASVS L2, review. | High: M1–M3 add 24–32 person-weeks to Phases 0–1 (14–19). |
| ALT-08 Native app (Expo or SwiftUI) | Gated to Phase 2 (DEC-04); fully specified in NAT. | Yes. | Yes, with Secure Enclave keys; lock-screen actions need limits (T16). | The app works on a LAN; push needs internet and a project relay. | Best: lock screen, Watch, Live Activities, widgets, haptics. | Adds a project relay, the store pipeline and a demo hub. | Very high: 14–22 person-weeks, then about 1 per month, US$99 per year. |
| ALT-09 Desktop wrapper (Electron or Tauri) | Rejected: the PWA installs on desktop browsers at no cost. | Yes. | Possible; WebAuthn in embedded webviews varies by OS. | Yes. | None. | Auto-updater, native bridge and code signing. | Medium, plus signing costs. |
| ALT-10 Telegram Mini App | Rejected: Telegram's privacy limits; adds nothing the PWA lacks. | Yes, when BOT_TOKEN is set. | Full views possible; WebAuthn in Telegram's WebView unverified. | No. | Good. | Telegram account and WebView; needs a public HTTPS URL (unverified). | Medium. |
| ALT-11 Do nothing | Rejected: without Telegram, service hubs cannot decide (V1); approvals expire unseen (V5). | No. | No: Telegram cuts intents at 80 characters and diffs at 300. | Not applicable. | Telegram only. | Unchanged; the verified defects stay. | None. |

**Why ALT-07.** It combines phone use, push sent by the hub itself and a step-up bound to what was shown, with no relay and no store. It is not the only possible form, and it carries the highest attack surface. Four other options stay in the plan: ALT-01 as the fallback and recovery path, ALT-02's socket for every headless command, ALT-03's Telegram fixes first, and ALT-06's ntfy for de-Googled phones.

### 1.9 Principles

- **PRIN-01 — Supervise and govern, never execute.** Retry is the only action that runs work again; its step-up counts as the new task's approval (DEC-06, DEC-12).
- **PRIN-02 — The hub is the source of truth; the device is a window.** The Console caches only its static shell, keeps no secrets in the browser and never queues a decision offline (DEC-20, DEC-29).
- **PRIN-03 — What You See Is What You Sign.** Each decision carries a hash of what was shown. The hub refuses it with `409 stale_decision` if the item changed (DEC-19, DEC-27).
- **PRIN-04 — Friction in proportion to risk.** Reading needs session; reducing access adds a confirmation; destructive actions need session+uv; widening access needs step-up; hub-host recovery needs loopback-only (DEC-12).
- **PRIN-05 — Secure by default, and loud when not.** Loopback by default, refusal of unsafe binds, "Preview" labels on remote modes and `anyagent ui doctor` warnings (DEC-08, DEC-33).
- **PRIN-06 — Private by default, with no telemetry.** Content-free notifications, zero third-party origins, local metrics only, and every outside party named in PRIVACY.md (DEC-24, DEC-26, DEC-31).
- **PRIN-07 — Every Console action has a CLI equivalent.** Both call the same application programming interface (API), and each requirement names its CLI-NN command (DEC-07).
- **PRIN-08 — iOS feel, honest about the web.** Follow the HIG structure; never promise what only native apps can do (DEC-02).
- **PRIN-09 — Calm.** The only number badge is the Inbox count. Notifications are opt-in, and nothing is pushed for an item seen in the last 60 s (DEC-24).
- **PRIN-10 — "Applied", not "tapped".** Success shows only after the hub confirms it, with device, surface and time. Otherwise the Console shows Applying…, Changed since you looked, Expired or Failed (try again) (DEC-20).

### 1.10 Key decisions at a glance

The decision log holds all entries, DEC-01..DEC-41, with rationale, alternatives and evidence.

| ID | Decision in one line |
|---|---|
| DEC-01 | One installable PWA served by the hub, for phone and desktop; no native app in v1. |
| DEC-02 | "iOS style" follows the iOS 26/27 HIG structure; glass only on navigation chrome. |
| DEC-03 | Same design on Android; Chrome push through FCM; ntfy for de-Googled phones. |
| DEC-04 | Native apps are Phase 2 (gated) behind five gates. |
| DEC-05 | Fixed order Phase 0 to M3; no Console write action before the Phase 0 Musts; a checkpoint after M1. |
| DEC-06 | Scope guard: supervise and govern, never execute (ADR-0001). |
| DEC-07 | The headless CLI uses the same API over a loopback-only admin socket. |
| DEC-08 | The listener (UI_PORT 3030) binds loopback; off for upgrades, on for new installs. |
| DEC-09 | One canonical origin per hub; its host name is the passkey relying party ID. |
| DEC-10 | Six access modes; AIRGAP support stated per mode; tailscale serve for phones. |
| DEC-11 | Passkey-only sign-in with user verification; no passwords. |
| DEC-12 | Six auth levels: public, enrollment, session, session+uv, step-up and loopback-only. |

### 1.11 Owner decisions

Answer OWN-01 and OWN-11 before Phase 0 starts. Answer the others by the end of Phase 0, whose exit criteria record all eleven.

**OWN-01 — Accept the Console as the answer** · before Phase 0
- **Question:** One hub-served PWA for iPhone, Android and desktop, with native apps gated to Phase 2?
- **Recommendation:** Yes: the iOS-style phone and web experience, with no store account, project relay or yearly SDK migration.
- **Alternatives:** (a) native iOS first, with a project relay; (b) PWA and native together; (c) no graphical interface, only Phase 0, Phase 1 and Telegram parity.
- **Consequence:** (a) and (b) add about 14–22 person-weeks, US$99 per year, a demo hub and a relay that conflicts with the no-cloud and AIRGAP promises; NAT becomes the primary specification. (c) saves about 24–32 person-weeks, but operators without Telegram keep only SSH on the phone.

**OWN-02 — One iOS design everywhere** · by Phase 0 exit
- **Question:** iOS style everywhere, or Material design on Android?
- **Recommendation:** One iOS-derived design; only behavior adapts on Android (DEC-03).
- **Alternatives:** Material on Android; a neutral admin look.
- **Consequence:** Material adds about 2–3 person-weeks and doubles visual testing. A neutral look does not answer your request (OQ-26).

**OWN-03 — Default phone access path** · by Phase 0 exit
- **Question:** Which remote path is the documented phone default?
- **Recommendation:** `tailscale serve` on a *.ts.net name; private-CA LAN for airgapped hubs; Caddy for own domains. Not Cloudflare Tunnel, which decrypts at its edge (DEC-10).
- **Alternatives:** Private CA or own domain as the default; no remote mode until the review.
- **Consequence:** Tailscale becomes a disclosed dependency, and the host name appears in public certificate logs (P24).

**OWN-04 — Approval timeout** · by Phase 0 exit
- **Question:** How long does a pending approval wait?
- **Recommendation:** Per source: 5 min on upgraded hubs, 15 min on new hubs, range 1–240 min. Extend adds the timeout again, up to 24 h. Timeout still denies (DEC-18).
- **Alternatives:** 5 min everywhere; never expire.
- **Consequence:** Phone approvals become realistic; MET-03 shows what still expires.

**OWN-05 — Keep task output** · by Phase 0 exit
- **Question:** Keep a bounded output tail per task, and give it to MCP and A2A callers that get no structured result?
- **Recommendation:** Capture on: 64 KiB, escape codes stripped, purged with the task after 30 days, never in logs or push. Caller fallback (last 4 KiB) as a Should (DEC-22, OQ-13).
- **Alternatives:** Capture off; capture without the fallback.
- **Consequence:** Without capture, terminal agents such as Claude Code show almost no output (V13). With it, output, including printed secrets, stays 30 days; PRIVACY.md says so.

**OWN-06 — Fund the security review** · by Phase 0 exit
- **Question:** How is the independent review funded, and what if it is not?
- **Recommendation:** Apply to a community audit program during M1; get a paid quote by M2. If neither is funded by the end of M3, remote modes stay "Preview" (DEC-33, OQ-09).
- **Alternatives:** Pay now; skip the review (not recommended: T1, M10).
- **Consequence:** This decides whether modes B–E can ever be called Supported.

**OWN-07 — Telegram after enrollment** · by Phase 0 exit
- **Question:** After a Console device is enrolled, may Telegram still trust agents and approve agent reviews and pairings?
- **Recommendation:** Yes by default. At first enrollment, the Console offers once to set CONSOLE_STEP_UP_FOR=trust,review,pairing. Task approve, deny and cancel stay in Telegram (DEC-25).
- **Alternatives:** Turn it on automatically; never offer it.
- **Consequence:** Forcing it breaks Telegram habits. Never offering it leaves one-tap high-privilege approvals without WebAuthn.

**OWN-08 — Continue after M1?** · by Phase 0 exit; applied after M1
- **Question:** What decides whether work continues to M2?
- **Recommendation:** Continue if, for 4 or more weeks after M1, you use the Console on 3 or more days a week (MET-01), or find it more useful than the CLI plus Telegram. Otherwise stop at M1 and record a DEC entry.
- **Alternatives:** Commit to M1–M3 up front; stop after Phase 1.
- **Consequence:** Committing up front risks 13–18 person-weeks on unused features.

**OWN-09 — Listener default** · by Phase 0 exit
- **Question:** Is the Console listener on by default?
- **Recommendation:** Off for upgrades. On, bound to loopback, for new installs from quickstart.sh, `anyagent quickstart` and setup.sh (UI_ENABLED=1, DEC-08).
- **Alternatives:** On for everyone; off for everyone.
- **Consequence:** No new listener appears without consent, and onboarding stays one command.

**OWN-10 — Supply-chain rules scope** · by Phase 0 exit
- **Question:** Do exact pins, `npm ci --ignore-scripts` and a 7-day dependency cooldown cover the whole repository?
- **Recommendation:** Yes: hub, sdk, worker, cli and console; node-pty may get a documented exception (DEC-26).
- **Alternatives:** Hub and Console only.
- **Consequence:** Slightly more update work; one supply-chain posture for every bundle.

**OWN-11 — Approve ADR-0001** · before Phase 0
- **Question:** Do you approve ADR-0001? It supersedes the earlier no-interface decisions and keeps the scope guard.
- **Recommendation:** Yes, with the lines listed below (DEC-06).
- **Alternatives:** Keep the old decisions; build only Phase 0, Phase 1 and Telegram parity.
- **Consequence:** Without it, this product requirements document (PRD) contradicts the project's own documents.

### 1.12 Relationship to earlier decisions and ADR-0001

ADR-0001 (docs/adr/0001-operator-console.md) records the change. The earlier decisions rested on lapsed premises: synthetic personas, a v2.1 revisit that never happened (E18) and a Discord bot never built (E28).

| Earlier decision | Where | ADR-0001 | Now |
|---|---|---|---|
| "Web dashboard / Telegram Mini App" is a non-goal | docs/PRD-v2-agent-control-plane.md:50 | Superseded | The Console (DEC-01); the Mini App stays out (NG-06). |
| "Mobile app — Telegram/Discord is enough" | docs/ROADMAP.md:186 | Superseded | The PWA on the phone; native apps are Phase 2 (gated). |
| "Web UI … a support surface we don't want yet" | docs/RELIABILITY-PLAN.md:173 | Superseded | The Console, behind the security baseline (DEC-33). |
| Telegram Mini App deferred to v2.1 | docs/RESEARCH-requirement-validation.md:209-211 (repeated at :288) | Superseded | The deferral closes as a rejection (ALT-10). |
| "Complex UI — keep management minimal" | docs/ROADMAP.md:187 | Kept as the guard | NG-01..NG-13. |
| "Not a chat with AI product" | docs/PRD-v2-agent-control-plane.md:52 | Kept as the guard | No chat, composer or terminal (NG-01). |
| Web status page with "No auth required" | docs/ROADMAP.md:63-67 (auth line :66) | Replaced | M1, signed in with a passkey (ALT-04). |

The README parity claim (README.md:201, :245) is a documentation fix under V14 (DOC-03), not part of ADR-0001.

### Open questions

See the global list: OQ-01 (iOS push on a tailnet-only origin; GOAL-01), OQ-03 (mode E on phones), OQ-09 (OWN-06), OQ-11 (retention; GOAL-05), OQ-13 (OWN-05), OQ-19 (batch approval), OQ-25 (NG-01) and OQ-26 (OWN-02).

## 2. Users, journeys and success measures

### 2.1 In short

> - The owner's request is the one real demand signal. The five named personas are synthetic (E57); the critic adds two archetypes (CG-03, CG-04).
> - Eight jobs to be done (JTBD-01..JTBD-08) drive the AnyAgent Console. The most important are "decide safely while away" and "know what ran and what it printed".
> - Sixteen journeys (JRN-01..JRN-16) are end-to-end tests at their milestone's exit, with auth levels, requirement ids and failure branches.
> - The headless command-line interface (CLI) stays an equal-rank decision path. Telegram and Model Context Protocol (MCP) clients keep smaller, defined roles.
> - Fourteen local metrics (MET-01..MET-14) measure success. They feed the M1 checkpoint (OWN-08) and never leave the hub (DEC-31).

### 2.2 Evidence quality

1. **The personas are synthetic.** docs/USER-TESTING-personas.md:3-5 introduces five written evaluations dated 2026-04-02, not observed users (E57). They name needs; they do not prove demand. Their shared issue table lists no web or mobile interface (E67). Only Daniel asks for a non-Telegram interface (E66).
2. **The owner's request is the one real demand signal.** PER-01 stands for the owner. The owner's own use after M1 is the main test (OWN-08).
3. **There is no telemetry, and the Console adds none.** Counters on the hub measure success, from Phase 1 (DEC-31).

Other products show that approvals on the go are a common need (M8, M21), and that lost approvals are the top complaint (M4). These signals do not come from AnyAgent users.

### 2.3 Personas

Access modes follow DEC-10: A Loopback, B SSH (Secure Shell) tunnel, C Tailnet, D Own domain, E Private-CA (certificate authority) LAN (local area network), F Container.

| ID | Persona | Basis | Devices | Access mode | Preferred surface |
|---|---|---|---|---|---|
| PER-01 | The owner | Real (the request) | Phone, laptop, home server, virtual private server (VPS) | C on the phone; A or C at the desk | Console |
| PER-02 | Marcus, solo and MCP-first | Synthetic | MacBook Pro, Hetzner VPS | C, or B from the laptop | MCP client; Console for pairing and tokens |
| PER-03 | Priya, large outputs | Synthetic | MacBook Air, phone, 4 shared GPU (graphics processing unit) nodes | C | Telegram to dispatch; Console to read |
| PER-04 | Jake, fleet operations | Synthetic | MacBook, 12 servers, phone | C | Telegram and /metrics; Console for fleet detail |
| PER-05 | Sofia, setup and visible state | Synthetic | iMac, Raspberry Pi, gaming PC, phone | A on the hub host; C on the phone | Telegram daily; Console for setup |
| PER-06 | Daniel, privacy first | Synthetic | ThinkPad, Proxmox home server, VPS; phone not stated | C (already on Tailscale) | Console; no Telegram for sensitive work |
| PER-07 | Linux desk operator | Critic (CG-03) | Linux desktop, Firefox, FIDO2 hardware key | A or B | Console with the key, or headless CLI |
| PER-08 | Airgapped operator | Critic (CG-04) | Hub on an isolated LAN, a desktop, an optional phone | A or B; E after SPK-03 | Headless CLI and a desk Console |

The last column shows what each persona uses the Console for. The notes give needs and what the Console does not do ("Not").

- **PER-01 The owner.** The multi-machine developer and "returning user" of docs/PRD-v2-agent-control-plane.md:58-80, often away with only a phone. "iOS style" suggests an iPhone; this is not confirmed. Not: chat, starting tasks, or editing agent definitions or .env (DEC-06).
- **PER-02 Marcus.** Needs codes that do not expire mid-setup, a one-line worker command and MCP details. He asks for no phone interface (docs/USER-TESTING-personas.md:9-39). Not: a hub on the public internet (DEC-10).
- **PER-03 Priya.** Needs phone dispatch, which Telegram covers (E58, E59), and readable long results (docs/USER-TESTING-personas.md:43-76). Not: dispatch, Markdown, or more than the 64 KiB tail (DEC-06, DEC-22, OQ-14). Her main blockers, a Python software development kit (SDK) and cluster schedulers, are not interface problems.
- **PER-04 Jake.** Needs fleet health, queue depth, and auth-failure and flapping signals. He praises the pinned Telegram status (docs/USER-TESTING-personas.md:80-115; E60, E61). Not: team use, which needs roles (DEC-06).
- **PER-05 Sofia.** Needs visible connection state: her worker retried silently and she "thought it was working" (E62). Telegram suits her once set up (E64). Not: capability editing (E63), photo or voice input, or multicast DNS (Domain Name System) discovery (V15).
- **PER-06 Daniel.** Needs a non-Telegram interface over Tailscale, with no third-party relay or telemetry (E65, E66, E35). He is the strongest case: tokens and audit never touch Telegram (SCR-28, SCR-32). Limits: Tailscale's coordination server is a disclosed dependency (OWN-03), and a synced passkey adds an Apple or Google account (DEC-13). Chrome push on Android goes through Google Firebase Cloud Messaging (FCM); de-Googled phones use ntfy (JRN-15).
- **PER-07 Linux desk operator.** Firefox on Linux has no platform authenticator, and Chrome on Linux syncs passkeys through Google (CG-03). The Console accepts a FIDO2 hardware key in any browser (DEC-14). Not: a password or "trust this LAN". MCP elicitation is not an approval path (DEC-15).
- **PER-08 Airgapped operator.** With AIRGAP=1, modes A, B, E and F on loopback work (CG-04). Web Push and cross-device sign-in do not. ntfy and webhook reach only loopback or a literal private LAN address (DEC-10). Phone: mode E after SPK-03 (OQ-03), or SSH (JRN-09, ALT-01).

### 2.4 Jobs to be done

| ID | When … I want to … so that … | Personas | Journeys | Metrics |
|---|---|---|---|---|
| JTBD-01 | When an item waits and I am away, I want to see exactly what will run and decide with my passkey, so that work continues and nothing runs unseen. | PER-01, PER-03, PER-06 | JRN-02, JRN-03, JRN-14, JRN-15 | MET-03, MET-04, MET-07, MET-09 |
| JTBD-02 | When I come back, I want every task from every source with its output, so that I know what ran without SSH. | PER-01, PER-03, PER-04 | JRN-05, JRN-06 | MET-01, MET-03 |
| JTBD-03 | When I add a machine, I want a working one-line command and a fingerprint check, so that only my machine joins, within minutes. | PER-02, PER-05 | JRN-04, JRN-11 | MET-11, MET-12 |
| JTBD-04 | When an agent definition changes, I want a field diff and a clear decision, so that a changed binary or argument never runs unseen. | PER-01, PER-06 | JRN-03 | MET-05, MET-10 |
| JTBD-05 | When a task runs away or a device is lost, I want one action that really stops it, so that harm stops within seconds. | PER-01, PER-04 | JRN-05, JRN-07 | Panic test at the M2 exit |
| JTBD-06 | When I add a client or a device, I want to see and revoke tokens, devices and sessions, so that only what I allowed can act. | PER-02, PER-06 | JRN-07, JRN-12, JRN-13 | MET-09 |
| JTBD-07 | When I lose a device or move the hub, I want a recovery path that does not depend on the lost thing, so that I am never locked out. | PER-01, PER-08 | JRN-07, JRN-16 | MET-12 |
| JTBD-08 | When I set up an MCP client, I want its web address (URL), a token shown once and a snippet, so that it works the first time. | PER-02 | JRN-11, JRN-12 | None (M3 exit test) |

### 2.5 Journeys

Each journey is a scripted end-to-end test at its milestone's exit, on real devices. It passes when its success state holds and each failure branch shows the stated message, changes nothing else and loses no pending item. JRN-02, JRN-03 and JRN-04 also run once with VoiceOver on an iPhone at the largest text size. JRN-08 also runs once keyboard only. These runs count as A11Y-23 and A11Y-24 evidence (DEC-30). The docs job checks each quoted string against the CNT catalog and the SCR specs.

Steps read "action (auth level, requirement id)" (DEC-12). "Confirm" is the Console's own dialog for session-level actions; session+uv and step-up actions use only SCR-06 (DS-15). "API used" lists the main application programming interface (API) endpoints. "Today" lines describe baseline 09d68dd.

#### JRN-01 — First run on a new phone

PER-01 · M1 (step 6: M2) · Mode C · MET-01, MET-06, MET-09 · S5

Trigger: quickstart set UI_ENABLED=1 (OWN-09). `tailscale serve` runs, and UI_PUBLIC_URL is the ts.net name.

1. On the hub host, `anyagent ui enroll --name iPhone` (loopback-only, ENROLL-01) shows a QR (Quick Response) code and an <enroll-link> for 5 minutes.
2. The camera opens SCR-02 in Safari (enrollment, ENROLL-03). Create passkey with Face ID or the passcode (enrollment, ENROLL-04).
3. SCR-02 and the terminal show the same short authentication string (SAS). The owner types y in the terminal (loopback-only, ENROLL-05).
4. SCR-03 guides Add to Home Screen, then asks the owner to open the icon and sign in once more (public, ENROLL-08).
5. The Home Screen app probably has its own cookies (unverified; OQ-28). The hub then records a second device, and the new-device alert names this expected case (DEV-04).
6. M2: Turn on notifications, Send test, then tap the notification (session, NOTIF-02, NOTIF-11).

Success: within 10 minutes, the Home Screen app is "This device" on SCR-24. SCR-24 lists one or two records for the phone (Safari and Home Screen). The operator log holds the enrollment. In M2, SCR-37 shows "Last confirmed" today.

Failures:
- Link expired, or 5 failed redemptions: "This link has expired. Run anyagent ui enroll again."
- SAS codes differ: the owner types n; SCR-02 says "The hub refused this device. Nothing was saved."
- IP (Internet Protocol) address or plain http: "The Console needs HTTPS on a host name." (SCR-04).
- AIRGAP=1, or SPK-01 fails: SCR-03 points to ntfy or Telegram (OQ-01).

API used: POST /api/v1/enrollments/redeem, POST /api/v1/enrollments/{id}/confirm, POST /api/v1/auth/login, POST /api/v1/push/subscriptions.

#### JRN-02 — Away from the desk: an MCP task needs approval

PER-01 · M2 · Mode C · MET-03, MET-04, MET-07, MET-09 · S14, S16

Trigger: Claude Code calls `anyagent_route`, and the policy for source mcp gates it. The timeout is 15 minutes on new hubs and 5 on upgraded ones (OWN-04).

Today: Telegram gets only the generic "MCP:" notice sent for every MCP call, A2A (Agent-to-Agent) gets nothing, and approvals fail after 5 minutes (V5).

1. The hub stores the approval with its deadline (CORE-03). Claude Code gets a task handle at once, or after 120 s at the maximum timeout (hub/src/mcp.ts:82-83). It may then poll anyagent_task_status (client behavior unverified).
2. The phone shows "1 item needs you" and the badge, with no intent, agent or host (NOTIF-04).
3. The tap opens SCR-07 (session, NOTIF-06). After 15 idle minutes, the owner signs in first (public, ENROLL-08, ENROLL-09).
4. SCR-10 shows what will run, "Source mcp: always" and the short decision hash (INBOX-05). Extend is there (session, INBOX-10).
5. Approve task, then the passkey on SCR-06 (step-up, INBOX-07). After the sign-in in step 3, this is a second Face ID prompt within seconds (MET-09, OQ-58).
6. SCR-06 shows "Applied (by this device at 10:42, started)" (INBOX-11). Telegram's message is edited (TG-19).

Success: the decision applies exactly once; anyagent_task_status then reports `running`. Notified task approvals take a median of 3 minutes or less (MET-04).

Failures:
- Expired: "Expired at 10:40"; anyagent_task_status reports `failed`.
- Decided elsewhere: "Approved by MacBook in Console at 10:42" (INBOX-13).
- Changed since shown: 409 stale_decision; "Changed since you looked" (MET-05).
- Offline: "Offline — reconnect to decide."; nothing is queued (INBOX-12).
- Prompt closed: "Nothing changed. The passkey prompt was closed." Old build: 426 ui_outdated (JRN-16).

API used: GET /api/v1/notifications/{id}, POST /api/v1/tasks/{id}/approve with expectedDecisionHash and an Idempotency-Key.

#### JRN-03 — Quarantine on the go

PER-01, PER-06 · M2 · MET-05, MET-10 · S15, T17

Trigger: worker laptop re-declares claude@laptop with a new argument, and the hub holds it (review.requested).

1. The notification tap opens SCR-12 through SCR-07 (session, NOTIF-06).
2. SCR-12 shows the diff with "− old", "+ new" and "changed" markers, and "Approving resets trust." (REVIEW-02). The new argument turns off the agent's own permission prompts.
3. Reject this definition, then Confirm (session, REVIEW-04). The agent stays hidden, and this hash is not announced again.
4. If the worker looks compromised: Revoke worker (session+uv, FLEET-08). SCR-06 says "Disconnects now. Running tasks fail."

Success: resolved within 1 day (MET-10), with the device named in the operator log.

Failures: a re-declare during review gives 409 stale_decision and the new diff (MET-05). In M1, SCR-12 is read-only; its footer gives `anyagent review reject claude@laptop` (CLI-10).

API used: POST /api/v1/reviews/{agentRef}/reject, POST /api/v1/workers/{nodeId}/revoke.

#### JRN-04 — Pair a remote worker without WS_SECRET

PER-02, PER-05 · M2 (CLI path: Phase 1) · MET-11, MET-12 · DEC-21

Trigger: a new VPS must join. HUB_PUBLIC_WS_URL is set.

Today: when WS_SECRET is set, the gateway refuses any connection without it, pairing included, and Telegram /pair posts the secret (V12). On a headless hub without BOT_TOKEN, a remote request hangs silently with its code consumed (V1, V9).

1. In Fleet, Add worker (SCR-22), then Generate pair code (session+uv, PAIR-01). The code shows once, with a 10-minute countdown.
2. Share `anyagent worker --hub <HUB_PUBLIC_WS_URL> --pair <pair-code>` (PAIR-02) and run it on the VPS. The worker prints its key fingerprint (PAIR-05).
3. Pair-code admission accepts one pairing request without WS_SECRET (CORE-06). SCR-22 shows "Request received" and opens SCR-11 (PAIR-03, PAIR-04).
4. The owner compares fingerprints and taps Approve pairing (step-up, PAIR-07).
5. The worker saves WS_SECRET from pair_result next to NODE_ID and PRIVATE_KEY_HEX, and shows Online on SCR-18.

Success: paired within one code lifetime; MET-11 median 3 minutes or less; WS_SECRET on no surface (PAIR-11).

Failures:
- The worker disconnects first: the request shows Abandoned; the code works until it expires (PAIR-09).
- Fingerprints differ: Reject pairing (session+uv, PAIR-08).
- The hub restarts mid-request: the request ends as Abandoned (CORE-05), but the code stays valid. The worker reconnects with a new request, which has a new fingerprint until PAIR-06 ships.
- HUB_PUBLIC_WS_URL unset: SCR-22 explains how to set it. The 11th code in an hour gets 429.

API used: POST /api/v1/pair-codes, POST /api/v1/pairings/{id}/approve.

#### JRN-05 — Cancel a runaway task

PER-01, PER-04 · M2 (CLI-13: Phase 1) · MET-01 · DEC-23

Trigger: a task has run for 40 minutes, and its output repeats the same lines.

Today: `stop` sends nothing to the process. It deletes the session row and starts the next queued task while the old process keeps running (V6, V7).

1. In Tasks, open the task from the Working group (SCR-15, TASK-03). Its output (SCR-16) shows the loop.
2. Cancel task. The Confirm offers "Keep running" and "Cancel task" (session, TASK-05).
3. SCR-15 shows "Cancelling…" until the worker confirms the exit. Then the task is `cancelled` and the queue advances. For several bad tasks, use Panic (SCR-33).

Success: the process is gone, the state is `cancelled`, and the next task started only after the confirmed exit.

Failures: with no exit confirmation, the node gets no new task; what the Console shows is OQ-29. An ended task returns 409 with its final state.

API used: POST /api/v1/tasks/{id}/cancel.

#### JRN-06 — The morning after

PER-01, PER-03 · M1 (step 4: M2) · MET-01, MET-03 · DEC-22

Trigger: at 08:10 the owner opens the Console after overnight MCP and Telegram tasks.

Today: nothing stores the stock worker's output. MCP returns "Task completed (<agent>@<alias>).", A2A an empty COMPLETED task, and both leak output into the hub's stdout and journal (V13).

1. Tasks groups every source by state (session, TASK-01).
2. A failed task opens SCR-15, whose timeline shows who approved it, where, and when it ran (TASK-03).
3. Its output (SCR-16) shows "Showing the last 64 KiB of 210 KiB" (TASK-04).
4. M2: Retry on claude@laptop (step-up, TASK-06). The step-up is the new task's approval.

Success: the owner knows what ran and printed without SSH. The retry runs once on the same agent@node, linked by retry_of.

Failures: with TASK_OUTPUT_CAPTURE=0, SCR-16 says "Output capture is off on this hub (TASK_OUTPUT_CAPTURE=0)." After 30 days, a task shows "This task was deleted." While the agent is offline, Retry is disabled with the reason.

API used: GET /api/v1/tasks/{id}/output, POST /api/v1/tasks/{id}/retry.

#### JRN-07 — Lost phone

PER-01 · M1 (panic: M2) · No metric · S19, T22

Trigger: the phone is lost. The laptop is enrolled.

1. On the laptop, Sign in with passkey (public, ENROLL-08) and open the phone's SCR-25.
2. Revoke device (step-up, DEV-05). Its sessions, streams and push subscription end, and its device id is blocked.
3. If the passkey may be exposed: Remove passkey on SCR-26 (step-up, DEV-06). A synced passkey stops on every device that syncs it.
4. M2, if harm may be in progress: Confirm panic on SCR-33 (session+uv, PANIC-07).

Success: the phone's stream closes within 1 s (DEV-08); its next request gets 401.

Failures:
- No other device: `anyagent ui devices revoke <id>` (CLI-27) or `anyagent panic` (CLI-22) on the hub host, also over SSH (JRN-09).
- Last usable passkey: "This is the last passkey that can sign in." Recover with `anyagent ui reset` (CLI-29).
- Apple or Google account at risk: remove the synced passkey and enroll a hardware key. New-device sign-ins raise security.alert (DEV-04).

API used: POST /api/v1/devices/{id}/revoke, DELETE /api/v1/passkeys/{id}, POST /api/v1/panic.

#### JRN-08 — Linux desk with Firefox and a security key

PER-07 · M2 (sign-in: M1) · Mode A or B · MET-02, MET-09, MET-14 · DEC-14

Trigger: an approval waits while the operator works at a Linux desktop.

1. Select the item; SCR-10 opens in the detail column.
2. Approve task opens SCR-06 as a centered dialog. Touch the security key and enter its PIN (personal identification number) if set (step-up, INBOX-07).
3. SCR-06 shows Applied. No single key press approves anything.

Failures:
- No hardware key: Firefox on Linux cannot sign in, and there is no password. Use `anyagent approvals approve <id>` on the hub host (loopback-only, CLI-07), Chrome on Linux (passkeys synced through Google) or cross-device sign-in (needs internet).
- Many approvals a day: MET-14 informs batch approval (SCR-13, Could; OQ-19). SPK-02 publishes the authenticator matrix (OQ-04).

API used: POST /api/v1/tasks/{id}/approve.

#### JRN-09 — Decide on the hub host over SSH from a phone

PER-01, PER-08 · Phase 1 · MET-02, MET-04 · DEC-07

Trigger: no Console yet, or the phone cannot reach it. Today the hub's REPL (read-eval-print loop) closes at start under systemd, launchd, quickstart and Docker: stdin is at end of file (EOF) (V1, V16).

1. Open an SSH client on the phone. Log in as the hub's operating system (OS) user.
2. `anyagent approvals list` (CLI-07), or `docker compose exec hub anyagent approvals list` in Docker.
3. `anyagent approvals show <id>` prints the full intent, agent@node, fingerprint and short decision hash.
4. `anyagent approvals approve <id>`, then y (loopback-only).

Success: decided without Telegram or the Console; the operator log records actor 'cli'.

Failures:
- Another OS user: the admin socket refuses. Hub stopped: decisions need a running hub (DEC-07).
- Stale item: the CLI prints 409 and the fresh state.
- Limits: no push and no per-decision step-up; the SSH key unlocks the whole session (ALT-01).

API used: the same routes over the admin socket (DEC-07).

#### JRN-10 — Airgapped hub

PER-08 · M1 (decisions: M2) · Mode B, or E after SPK-03 · MET-01, MET-08 · DEC-10

Trigger: the hub runs with AIRGAP=1 on an isolated LAN. Today AIRGAP=1 set in hub/.env is ignored, and the docs overstate what AIRGAP covers (V18).

A hub has one canonical origin (DEC-09), so the operator picks one setup.

1. **Desk only (mode B):** UI_PUBLIC_URL stays unset, so the origin is http://localhost:3030. Enroll and sign in through `ssh -L 3030:localhost:3030 <user>@<hub>` (ACCESS-05).
2. **Desk and phone (mode E):** the hub serves Transport Layer Security (TLS) on a name such as hub.home.arpa. Every device, the desk included, uses that name and trusts the private CA. Documented only after SPK-03 passes (ACCESS-06, OQ-03).
3. SCR-34 and SCR-42 show the AIRGAP self-test (HOME-02).

Success: Inbox, tasks and decisions work with no internet traffic from the hub.

Failures:
- SCR-37 says "Push is off on this hub (AIRGAP)." (NOTIF-12, OQ-47). The badge updates only while the Console is open; a LAN ntfy server is not instant on iOS (M15).
- The phone does not trust the CA: SCR-04 explains; use JRN-09.

API used: GET /api/v1/diagnostics.

#### JRN-11 — Docker install

PER-02, PER-05 · M1 · Mode F, with C on the host · MET-01 · DEC-28

Trigger: the hub runs with `docker compose up -d`. Today compose publishes 8080 and 3000 on every host interface, and the hub's terminal is out of reach (V16).

1. Set UI_ENABLED=1, UI_CONTAINER_MODE=1 and UI_PUBLIC_URL=https://<host>.<tailnet>.ts.net. Compose publishes 127.0.0.1:3030:3030 (ACCESS-07).
2. On the Docker host, `tailscale serve` proxies to 127.0.0.1:3030 (ACCESS-04).
3. `docker compose exec hub anyagent ui enroll`, then JRN-01 steps 2 to 6.
4. `docker compose exec hub anyagent ui doctor` checks the published port and shows Preview (ACCESS-03).

Success: the phone signs in over the tailnet. Only 8080 is published beyond loopback.

Failures:
- UI_PUBLIC_URL unset, or plain http other than http://localhost:3030: the hub refuses container mode (ACCESS-08).
- Port 3030 published beyond loopback: `ui doctor` fails. LAN MCP clients need MCP_PUBLISH_ADDR after CORE-21.

API used: as in JRN-01.

#### JRN-12 — A scoped token for Cursor

PER-02 · M3 (CLI-16: Phase 1) · No metric · S30

Trigger: Cursor on the work laptop must call only claude@laptop and aider@vps. Today tokens live only in the hub REPL (V14).

1. Connect a client (SCR-35) shows the MCP URL and snippets with a <token> placeholder (session, HOME-04).
2. On MCP tokens (SCR-28), Create token opens SCR-29: label cursor-work, two agents and a plain preview (TOKEN-03).
3. Create token (step-up, TOKEN-04). SCR-30 shows <token> once, with a Cursor snippet (TOKEN-05).
4. Paste the snippet into Cursor. "I saved it" wipes the value.

Success: the plaintext appears once, in a no-store response, and in no log. SCR-28 shows that the Console created it (TOKEN-02).

Failures:
- SCR-30 left early: revoke the token (step-up, TOKEN-06) and create it again.
- UI_REQUIRE_DEVICE_BOUND=admin: a synced passkey is refused; use a hardware key (DEV-09).
- Before M3: `anyagent token create cursor-work --agents claude@laptop,aider@vps` (CLI-16).

API used: POST /api/v1/tokens, DELETE /api/v1/tokens/{label}.

#### JRN-13 — Check the audit after a suspicious call

PER-06 · M3 · No metric · S18

Trigger: Tasks shows an unexpected task with source "MCP · cursor-work". Today the MCP audit view exists only in the hub REPL (V14).

1. Open SCR-32, filtered by token label and the last 24 hours (session, AUDIT-06).
2. SCR-31 shows who created the token, when and where (session, AUDIT-02). Verify chain shows "Chain verified up to entry 1,204" (session, AUDIT-03).
3. Revoke the token (step-up, TOKEN-06).
4. Export the period as JSON (JavaScript Object Notation) Lines (session+uv, AUDIT-04).

Success: within 5 minutes the owner knows who called what with which token, and the token is dead before the next call.

Failures: if the chain does not verify, SCR-31 shows "Chain broken after entry 1,204". Calls older than the M3 backfill stay readable with `anyagent audit` on the hub host (CLI-17).

API used: GET /api/v1/audit/mcp, DELETE /api/v1/tokens/{label}, POST /api/v1/audit/exports.

#### JRN-14 — A Telegram user moves high-risk actions to the Console

PER-01, PER-04 · M2 · MET-13, MET-02 · DEC-25

Trigger: the first sign-in with an M2 or later build, when BOT_TOKEN is set and CONSOLE_STEP_UP_FOR is not. The Console then makes its one-time offer (OWN-07): on SCR-03, or as an SCR-23 row if the device enrolled in M1.

1. The offer explains that trust, review and pairing move to the Console with step-up; task approve, deny and cancel stay in Telegram. It shows the hub/.env line and the restart step, and never edits .env (DEC-38). A dismissal is kept once per hub in hub_state.
2. The owner sets CONSOLE_STEP_UP_FOR=trust,review,pairing and restarts the hub.
3. A pairing request arrives. Telegram shows its fingerprint (TG-09), but Approve answers "Decide in the Console" (TG-18).
4. The owner approves on SCR-11 (step-up, PAIR-07). Telegram's message becomes "Approved by iPhone in Console at 10:42", without buttons (TG-19).

Success: no trust, review or pairing approval happens with one Telegram tap, and no item is decided twice. A dismissed offer does not return.

Failures: without the Console, the hub-host CLI decides (CLI-08). If both surfaces act at once, the first wins and the other shows who decided, where and when. In panic with "refuse Telegram approvals", buttons answer "Hub is in panic mode" (TG-20).

API used: POST /api/v1/pairings/{id}/approve.

#### JRN-15 — De-Googled Android with ntfy

PER-06 · M2 · Mode C · MET-07 · DEC-03

Trigger: GrapheneOS with Vanadium and no Play services. Web Push is assumed not to work.

1. Install the Console through the browser's install prompt. SCR-37 says "Web Push is not available in this browser. Use ntfy." (NOTIF-15).
2. Set NOTIFY_NTFY_URL (and NOTIFY_NTFY_TOKEN if needed) and restart the hub.
3. The ntfy client subscribes through UnifiedPush or its own connection.
4. Test a channel (session, NOTIF-14).
5. A new item sends "1 item needs you" with a /n/<notificationId> link. The tap opens SCR-07, then the item.

Success: with a self-hosted ntfy server, no Google service is in the path. MET-07 median is 2 minutes or less.

Failures:
- A public ntfy server sees the hub's host name, the timing and the generic text; PRIVACY.md says so (NOTIF-13).
- The link opens the browser, not the installed Console: sign in there. SPK-01 tests this (OQ-02).

API used: POST /api/v1/notifiers/{channel}/test.

#### JRN-16 — Hub upgrade during an open approval, then a host move

PER-01, PER-08 · M2 (host-move runbook: M3) · MET-08, MET-12 · DEC-32

**Part A, version skew.** Today a restart fails every pending approval with "Hub restarted" (hub/src/db.ts:623-629) and loses pending pairings (V9).

1. The owner upgrades the hub while SCR-10 is open. The approval keeps its remaining time (CORE-03). An open pairing request ends as Abandoned; its code still works (JRN-04).
2. The stream reconnects. hello carries the new uiBuild, and resync.required makes the Console refetch (EVT-02).
3. Approve on the old build gets 426 ui_outdated. SCR-05 shows "Console updated — reload" and blocks decisions (SW-02).
4. After the reload, the owner approves the fresh state with a new step-up.

Success: no approval or pair code is lost (MET-12 = 0), and the decision applies once.

**Part B, host move** (OPS-04 runbook).

1. Old host: `anyagent backup --out <file> --include-secrets` (CLI-23). Stop the hub.
2. New host, hub stopped: `anyagent restore <file>` (CLI-24) checks the schema version.
3. New host name: `anyagent ui set-origin <https-url>` (loopback-only, ENROLL-14) removes all Console credentials, sessions and push subscriptions, and logs "origin.changed".
4. Re-enroll each device (JRN-01) and turn push on again.
5. Give each worker the new hub address (OQ-31). Node identities survive, so no new pairing is needed.

Failures:
- A backup schema newer than the binary makes restore refuse.
- Without --include-secrets, hub/.env is not restored. If WS_SECRET changes, workers get close code 4401, and the SDK does not retry (V19; sdk/src/worker.ts:317-321). Give each worker the new WS_SECRET, or pair it again (CORE-06). MCP clients need the new MCP_TOKEN; push needs new subscriptions.
- Same canonical origin: passkeys keep working; skip step 3.

API used: POST /api/v1/ui/set-origin over the admin socket.

### 2.6 Which surface for which job

The MCP client is not a surface; it is shown for comparison.

| Job | Console | Headless CLI | Telegram | MCP client |
|---|---|---|---|---|
| JTBD-01 Decide while away | Primary (M2): full detail and step-up | Equal rank on the hub host; from a phone only over SSH | Task approve and deny with full paginated intents (TG-02, TG-04). It cannot provide WebAuthn (Web Authentication) step-up or end-to-end encryption | Not an approval path (DEC-15); a URL-mode link to SCR-10 is a Could (SPK-06) |
| JTBD-02 Know what ran | Primary (M1): all sources, output tail | `anyagent tasks show`, `tasks output` (CLI-13) | Lists from all sources (TG-16); no output tail | Its own tasks only; tail fallback depends on OQ-13 |
| JTBD-03 New machine | Primary (M2): SCR-22, SCR-11 | `anyagent pair`, `pairings approve` (CLI-08, CLI-09) | /pair with command and fingerprint (TG-07, TG-09), unless CONSOLE_STEP_UP_FOR lists pairing | No |
| JTBD-04 Quarantine | Primary (M2): diff and step-up | `anyagent review` (CLI-10) | Paginated diffs, reject (TG-04, TG-12) | No |
| JTBD-05 Stop now | Cancel, pause, panic (M2) | Cancel, pause, panic (CLI-13, CLI-21, CLI-22) | /cancel, /pause (TG-11, TG-17); no panic | `anyagent_task_cancel` for its own tasks |
| JTBD-06 Govern who acts | Primary (M1 view, M3 manage) | Tokens, devices, sessions (CLI-16, CLI-27, CLI-28) | Never: tokens do not pass through Telegram (DEC-25) | No |
| JTBD-07 Recover | Revoke from another device (M1) | Primary: `ui reset`, `ui set-origin`, `restore` | No | No |
| JTBD-08 Wire a client | Primary (M3): token shown once, snippets | `anyagent token create` (CLI-16) | Never | It is the client being wired |

### 2.7 Local success metrics

SCR-41 (session: GET /api/v1/usage) and `anyagent metrics local` (CLI-25) show the metrics. Only `anyagent metrics reset` clears them (loopback-only: POST /api/v1/usage/reset). Counters that hub tables cannot give live in local_metrics_daily, kept 180 days. SCR-41 states: "These numbers never leave your hub."

| ID | Definition | Target | Data from |
|---|---|---|---|
| MET-01 Console active days | Distinct days per week with at least one authenticated Console request or session resume. | Checkpoint signal (OWN-08): at least 3 days per week over 4 weeks after M1. Below 1 day per week suggests stopping at M1. | M1 |
| MET-02 Decisions by surface | Approval, pairing and review decisions per week, split by surface (Console, CLI, Telegram). | Informational: shows whether the Console carries real work after M2. | Phase 1 |
| MET-03 Approval outcomes | Share of approval requests that end approved, denied, expired or `cancelled`, per source, over 30 days. | Expired below 10% four weeks after M2. Phase 1 records the baseline. | Phase 1 |
| MET-04 Time to decision | Median and 90th percentile from approval_requested_at to the decision, per surface and kind (task, pairing, review), and separately for items announced by a notification. | Median of 3 minutes or less for notified task approvals after M2. | Phase 1 (notified: M2) |
| MET-05 Stale-decision refusals | Decisions refused because the decision hash no longer matched. | Informational. Above 0 shows the guard working; investigate spikes (a worker re-declaring during review). | Phase 1 |
| MET-06 Push health | Devices with push on that confirmed a test in the last 14 days, divided by all devices with push on; send failures per week. | 100%. | M2 |
| MET-07 Notification open time | Median time from a push send to opening the linked item. | 2 minutes or less. | M2 |
| MET-08 Stream health | SSE (Server-Sent Events) reconnects per hour of Console use, and the share resumed by Last-Event-ID without resync. | Fewer than 6 reconnects per hour on Wi-Fi; at least 95% resumed. | M1 |
| MET-09 Step-up outcomes | Step-up and UV (user verification) assertions that succeeded, were canceled or failed verification. Cancels on items opened from a notification are also counted separately (JRN-02). | Failures below 2%. A high cancel rate signals approval fatigue; review the policy and OQ-58. | M1 |
| MET-10 Review dwell time | Median time from quarantine to approve or reject. | Under 1 day after M2; Phase 1 records the baseline. | Phase 1 |
| MET-11 Pairing time | Median time from pair code creation to an approved pairing. | 3 minutes or less. | Phase 1 |
| MET-12 Pending items lost on restart | Pending approvals not restored after the last hub restart, plus unexpired pair codes that it made unusable. Open pairing requests end as abandoned by design (DEC-21) and do not count. | 0. | Phase 1 |
| MET-13 Telegram deferrals | Telegram actions refused because of CONSOLE_STEP_UP_FOR. | Informational: shows friction from the setting. | M2 |
| MET-14 Approval volume | Approval requests per day per source and policy mode, and step-ups per day per surface. | Informational: answers CG-03's 'approval volume per mode' and decides whether batch approval (SCR-13) is needed (OQ-19). | Phase 1 (step-ups: M1) |

MET-01, MET-03 and MET-04 answer CG-12's request for counters readable without telemetry.

#### The M1 checkpoint rule (OWN-08)

1. Before M1 ships, local_metrics_daily holds at least 2 weeks of Phase 1 data: a CLI and Telegram baseline for MET-02, MET-03, MET-04 and MET-10.
2. The owner uses M1 for at least 4 weeks.
3. Continue to M2 if MET-01 shows 3 or more active days per week over those weeks. Also continue if the owner judges the Console more useful than the CLI plus Telegram. What MET-01 counts is OQ-30.
4. Otherwise stop at M1. MET-01 below 1 day per week is a strong stop signal. Phase 0 and Phase 1 keep their value (DEC-05).
5. Record the outcome as a new DEC entry (DEC-42 or later) with the MET-01..MET-04 values.

In M1, decisions still happen in the CLI or Telegram, so MET-01 is the main signal. MET-03 shows whether approvals still expire unseen.

#### Decision changers mapped to metrics and spikes

| Verdict decision changer | Detected by | If it fires |
|---|---|---|
| iOS Web Push from a ts.net origin fails | SPK-01 (OQ-01); after M2, MET-06 below 100% on iPhones | ntfy and Telegram become the iOS alert path |
| Little Console use after M1 | MET-01 and the owner's judgment (OWN-08) | Stop at M1; record a DEC entry |
| ASVS (Application Security Verification Standard) L2 or the independent review fails | M1 to M3 exits; OWN-06 | Loopback-only or read-only; modes B to E stay Preview (DEC-33) |
| Real demand for Live Activities, Watch, lock-screen actions or widgets | Issues, the owner's use; MET-04, MET-07 above target | DEC-04 gate review for Phase 2 (gated) |
| Team operation becomes real | Issues only | A new architecture decision record (ADR) for roles |
| Claude Code and Cursor ship reliable MCP Apps or URL-mode elicitation | SPK-06 (OQ-08); MET-02 desk share | URL-mode link (Could, DEC-15) |
| Apple restricts Home Screen installs or their Web Push | SPK-01 per iOS major release (DEC-39); MET-06 drop | Re-evaluate a native shell (DEC-04) |
| The REPL works under systemd or Docker | Answered by V1: it closes when stdin is at EOF | No change |

### 2.8 Open questions

This section depends on OQ-01, OQ-02, OQ-03, OQ-04, OQ-08, OQ-13, OQ-14, OQ-19 and OQ-47. It raises OQ-28 (JRN-01), OQ-29 (JRN-05), OQ-30 (MET-01) and OQ-31 (JRN-16), and adds one question to the global list:

- OQ-58: may a step-up assertion started from SCR-07 also create the session? Or may installed devices default to a longer UI_SESSION_IDLE_MIN within its 5–60 range? Either makes a notified approval one passkey prompt, not two (JRN-02, MET-09).

## 3. Experience design

### 3.1 In short

> - **"iOS style" follows the structure of Apple's iOS 26/27 Human Interface Guidelines (HIG):** a floating tab bar, large titles, grouped inset lists, sheets and Dynamic Type. Glass sits on navigation chrome only. Haptics, lock-screen approvals and widgets are Phase 2 (gated) (DEC-02, DEC-04).
> - **One design, two shapes.** Below 700 CSS pixels (px), AnyAgent Console has five tabs; from 1100 px, three columns. Android gets the same design; only behavior adapts (DEC-03, OWN-02).
> - **Trust is visible.** Untrusted text sits in a labeled provenance frame. Approval sheets are detailed on purpose. State never relies on color alone, and success shows only after the hub confirms it (DEC-20, DEC-27).
> - **All 42 screens have a short spec** that points to the requirements owning their actions. Twelve wireframes show the key screens.
> - **Web Content Accessibility Guidelines (WCAG) 2.2 AA is a Must** at M1, M2 and M3 (DEC-30).

Abbreviations: PWA, Progressive Web App; CSS, Cascading Style Sheets; SVG, Scalable Vector Graphics; MCP, Model Context Protocol; A2A, Agent-to-Agent; SSE, Server-Sent Events; UV, user verification; RP ID, relying party ID; SAS, short authentication string; QR, Quick Response code; CI, continuous integration; SC, success criterion.

### 3.2 What "iOS style" means here

DEC-02 fixes the meaning. The Console copies the HIG's structure, not its pixels (M22).

| Pattern | Do | Do not | Source |
|---|---|---|---|
| Tab bar | 5 short labels; filled icon when selected; number on Inbox only | Hidden tabs; a "More" tab | P3 |
| Titles | Large title that collapses on scroll | Custom hero headers | P3 |
| Lists | Grouped inset lists; chevron means drill-in | Shadowed cards for list data | P3 |
| Row actions | Trailing swipe for Deny task, Reject pairing, Cancel task, Revoke; the same on long press and "…" | Approve, trust or pair by swipe | P3, DEC-02 |
| Sheets | Medium and large detents, grabber, Cancel leading, main action trailing, one at a time | Stacked sheets; edits lost on swipe-down | P3 |
| Long flows | Full screen for enrollment, panic, a token shown once | Multi-step medium sheets | P3 |
| Materials | Translucent chrome with an opaque fallback | Glass on content; refraction | P2 |
| Type | System font; `font: -apple-system-body`; em units | Fixed px text; San Francisco (SF) font files | P4, P5 |
| Icons | Open-license, SF-like, inline SVG | SF Symbols files | P4 |
| Feedback | Inline status and hub receipts | Haptics; vanishing toasts | P5, DEC-20 |
| Approvals | Detailed sheet plus passkey step-up | One-tap approve; approve from a notification | T16, S16 |

iOS 27 reportedly makes glass more opaque by default (P2, medium confidence), so chrome must read well when opaque (DS-03).

**What the web cannot do on iOS.** Phase 2 — Native apps (gated) could add these (DEC-04).

1. Haptics: Safari has no `navigator.vibrate()` (P5).
2. Lock-screen or notification approvals: out of scope everywhere (DEC-06). Native Deny and Open actions are Phase 2 (gated) (P22).
3. Live Activities, widgets, Siri, App Shortcuts and a Watch app. Watch mirroring of web notifications is unverified (OQ-27).
4. Push in a Safari tab: only Home Screen web apps on iOS 16.4 or later get Web Push (P7).
5. Background work and guaranteed storage: updates arrive on resume, and iOS may evict site data (P6, P8, DEC-29).
6. A system install prompt: install is manual from the Share menu (P6).

### 3.3 Design system

Tokens are hand-written CSS custom properties (DEC-26). SPK-07 checks them on a real iPhone in Phase 1.

**DS-01 — Color tokens for light and dark** · Must · M1
The Console must define every color as a token with light and dark values, switched by `prefers-color-scheme`.
- [ ] CI fails when a text token falls below its "Min" contrast against `--bg`, `--surface` or `--fill` in either mode.
- [ ] Under `prefers-contrast: more`, secondary text uses `--label`. Under `forced-colors: active`, controls keep borders.
Traces: DEC-02, DEC-30; P2, CG-09.

| Token | Use | Light | Dark | Min |
|---|---|---|---|---|
| `--bg` | Grouped background | #F2F2F7 | #000000 | — |
| `--surface` | Rows, detail, sheets | #FFFFFF | #1C1C1E (sheets #2C2C2E) | — |
| `--fill` | Provenance frames | #EEEEF3 | #2C2C2E | — |
| `--label` | Primary text | #000000 | #FFFFFF | 13.9:1 |
| `--label-2` | Secondary text, Queued, Cancelled | #636366 | #AEAEB2 | 5.1:1 |
| `--tint` | Links, selection, Working, focus | #0062CC | #409CFF | 4.9:1 |
| `--destructive` | Failed, destructive buttons | #D70015 | #FF6961 | 4.6:1 |
| `--warning` | Needs you, Expiring soon | #A64B00 | #FFB340 | 5.0:1 |
| `--success` | Done, Online | #1E7B34 | #30DB5B | 4.6:1 |
| `--chrome` | Tab bar, navigation bar | rgba(249,249,249,0.92) | rgba(29,29,31,0.92) | 4.6:1 |
| `--diff-added` / `--diff-removed` | Diff rows | #E6F4EA / #FDE7E9 | #12341D / #3B1418 | 13.6:1 |

Filled buttons use white text in light mode and black in dark mode. Text never uses the iOS system blue (#007AFF): it reaches only 4.0:1 on white.

**DS-02 — Task-state vocabulary** · Must · M1
The Console must show each task state as a glyph plus one of six words: Needs you, Working, Queued, Failed, Done, Cancelled.
- [ ] TaskStatus (hub/src/types.ts:117) maps as: `pending_approval` Needs you; `running` Working; `submitted`, `queued`, `routed` Queued; `failed`, `timeout` Failed; `complete` Done; `cancelled` Cancelled. Queued rows name the reason, such as "Hub paused".
- [ ] Glyph shapes differ: exclamation, dots, clock, cross, check, slashed circle.
Traces: DEC-02, DEC-30, SCR-14; M3, CG-09.

Other fixed words: workers Online or Offline; agents Trusted, Normal, Quarantined or Offline; pairings Waiting, Approved, Rejected, Expired or Abandoned; source chips CLI, Telegram, MCP · <token label> or A2A.

**DS-03 — Glass on chrome only** · Must · M1
The Console must use `--chrome` with `backdrop-filter: blur(20px) saturate(180%)` only on the tab bar, scrolled navigation bar, sidebar header, toolbars and sheet headers.
- [ ] Text on chrome keeps 4.5:1 over a pure black or white underlay. This is the guarantee.
- [ ] Chrome is opaque (#F9F9F9 or #1D1D1F) without `backdrop-filter`, under `prefers-contrast: more` or `prefers-reduced-transparency`, and while the SCR-42 switch "Solid bars" is on. That switch is an allowlisted SW-06 preference.
- [ ] SPK-07 records whether iOS Safari exposes `prefers-reduced-transparency` (OQ-32).
Traces: DEC-02, DEC-29, DEC-30; P2, M22.

**DS-04 — Type and Dynamic Type** · Must · M1
The Console must set `font: -apple-system-body` on the root inside `@supports`, with no font size there, and size all text in em. Text uses the `system-ui` stack; ids, hashes and output use the `ui-monospace` stack.
- [ ] Body text is 17 px at the default iOS size and at least 34 px at the largest. Inputs use `font-size: max(1em, 16px)`, so iOS never zooms on focus.
- [ ] Scale: large title 2em bold; title 1.3em; body 1em; subheadline 0.88em; footnote 0.76em.
Traces: DEC-02, DEC-30; P4, P5.

**DS-05 — Spacing, radii and hit areas** · Must · M1
The Console must use a 4 px spacing scale with a 16 px phone gutter and rows at least 44 px tall. Groups have 12 px radii, sheets 24 px; buttons and chips are capsules.
- [ ] A layout test finds no interactive element under 44 × 44 px.
Traces: DEC-30; P3.

**DS-06 — Icons** · Must · M1
The Console must inline one open-license, SF-like icon set as an SVG sprite, chosen in SPK-04 (OQ-07). It ships no SF Symbols or SF fonts.
- [ ] No icon or font loads from another origin. Each tab icon (tray, list-checks, hard-drives, shield-check, gauge) has regular and filled forms.
Traces: DEC-02, DEC-26; P4.

**DS-07 — Motion** · Should · M1
The Console should animate with spring-like `linear()` easing of 350 ms or less, with instant tab switches. Under `prefers-reduced-motion`, movement becomes a 150 ms crossfade and the Working glyph is static.
- [ ] No animation exceeds 350 ms; nothing flashes more than 3 times per second.
Traces: DEC-02, DEC-30; P5.

**DS-08 — Install metadata** · Must · M1
The hub must serve a manifest with name "AnyAgent Console", short_name "AnyAgent", start_url "/inbox", scope "/" and display "standalone". Icons: 192 px and 512 px, a 512 px maskable icon, a 180 px opaque `apple-touch-icon` and a 96 px monochrome notification badge for Android.
- [ ] Each color scheme has a `theme-color`. SPK-07 confirms a legible status bar on iOS 26 and 27.
Traces: DEC-01, DEC-03; P6.

**DS-09 — Safe areas and standalone quirks** · Must · M1
The Console must use `viewport-fit=cover`, pad chrome with `env(safe-area-inset-*)`, size screens in `dvh` and never block pinch zoom.
- [ ] While the on-screen keyboard is open, the tab bar hides and the focused field stays visible.
- [ ] Each iOS point release gets a device check of the tab bar after rotation, keyboard close and resume (DEC-39).
Traces: DEC-02, DEC-39; P6, P14.

### 3.4 Components

Every component renders untrusted text through `textContent` only.

**DS-10 — Floating tab bar** · Must · M1
The Console must show a capsule tab bar on phones, 56 px tall, inset 12 px from the sides and 8 px above the safe area. Above 1.5 times text size the bar grows taller. Labels stay on one line under their icons and never truncate.
- [ ] The bar never hides on scroll. Selecting the active tab returns to its root; selecting it again at the root scrolls to the top.
- [ ] At 320 px and the largest text size, all five labels show in full.
Traces: DEC-02, NAV-01; P3, P14.

**DS-11 — Navigation bar and connection indicator** · Must · M1
The Console must give each screen a large title that collapses after about 52 px of scroll. The trailing edge shows Live, Reconnecting… or Offline as glyph plus word.
- [ ] Reconnecting… shows after 30 s without a heartbeat; Offline after 3 failed reconnects or when the browser is offline. The indicator opens SCR-05.
Traces: DEC-20, SCR-05; M4.

**DS-12 — Grouped inset rows** · Must · M1
The Console must show lists as grouped inset rows: glyph, title, up to two subtitle lines and a trailing value. Only a row that opens a screen has a chevron.
- [ ] No row without a destination shows a chevron.
Traces: DEC-02; P3.

**DS-13 — Swipe actions with menu equivalents** · Must · M2
The Console must reveal at most two trailing swipe actions per row; a full swipe opens the same confirmation as a button. Each action is also in the row's long-press menu, its "…" button and the desktop right-click menu.
- [ ] The "…" button is the accessible equivalent. Rows set `-webkit-touch-callout: none`, so a long press opens this menu.
- [ ] No swipe or menu offers Approve task, Approve and trust, Trust, Approve pairing or Approve this definition.
Traces: DEC-02, DEC-12, SCR-09, SCR-14, SCR-18, SCR-28; T16.

**DS-14 — Sheets** · Must · M1
The Console must build sheets on `<dialog>` with `showModal()`, with medium and large detents and a grabber that is also a "Resize sheet" button. One sheet is open at a time: a sheet that needs SCR-06 swaps its content, and "Review again" swaps it back.
- [ ] Swipe-down, Esc and Cancel close the sheet; unsaved edits first ask "Discard changes?" On desktop, form and confirm sheets are centered dialogs of at most 640 px.
Traces: DEC-02, DEC-30; P3.

**DS-15 — Confirm-and-receipt pattern** · Must · M1
The Console must run every session+uv and step-up action through SCR-06: a summary, the passkey prompt, then the hub's receipt. The summary is the CNT-03 question and consequence, so no separate Confirm opens. For panic, SCR-33 is the summary.
- [ ] The main button repeats the action, such as "Approve task". It fetches the challenge when pressed and silently refetches an expired one.
- [ ] Step-up summaries show the short decision hash, like the CLI's y/N prompt (DEC-19).
- [ ] Receipts: Applying…; Applied (by this device at 10:42, started or queued); Changed since you looked; Expired; Failed (try again); "Nothing changed. The passkey prompt was closed." No success shows before the hub answers. Retries reuse the sheet's Idempotency-Key (DEC-20).
Traces: DEC-12, DEC-19, DEC-20, SCR-06, JRN-02, JRN-07; S14, M4.

**DS-16 — Provenance frame** · Must · M1
The Console must show every string from a worker, an agent or an MCP or A2A client in a provenance frame. The frame is an inset block on `--fill` with a 3 px leading rule and a label (CNT-08).
- [ ] Frames never contain hub tint, hub icons or check glyphs, so a worker named "Verified by AnyAgent" cannot pass as hub text.
- [ ] Rows clip with "…" and the length, such as "(2,431 chars)"; detail views show everything. Approval sheets escape bidi and zero-width characters, such as `<U+202E>`.
Traces: DEC-27, SCR-10, SCR-11, SCR-12; S13, S16, T11, T16.

**DS-17 — Grouped fingerprint** · Must · M1
The Console must show key fingerprints as 16 groups of 4 hex characters in 4 rows, monospace at 1.3em, with Copy.
- [ ] The grouping matches the worker's printed format (DEC-21) character for character.
Traces: DEC-21, SCR-11, SCR-20, JRN-04; S16.

**DS-18 — Time-left ring** · Must · M1
The Console must show time left on pending items as a ring plus text: "12 min left", or "1:45 left" under 2 minutes, in "Expiring soon".
- [ ] The text alone carries the meaning.
Traces: DEC-18, DEC-30, SCR-09, SCR-10.

**DS-19 — Diff view** · Must · M1
The Console must show definition diffs as one block per field with "− old" and "+ new" lines and a "changed" tag. Arguments show one per numbered line; unchanged fields collapse under "N fields unchanged".
- [ ] A grayscale screenshot shows every change; screen readers hear "removed" and "added".
Traces: DEC-27, DEC-30, SCR-12, JRN-03; CG-09.

**DS-20 — Output tail viewer** · Must · M1
The Console must show the output tail as monospace plain text labeled "terminal output, captured by the hub". When cut, it says "Showing the last 64 KiB of 210 KiB" (kibibytes). It offers Copy, Wrap lines, Text size (85 to 200 percent) and Jump to end, with no input and no colors (DEC-22).
- [ ] While the task runs it refreshes at most every 2 s and follows new lines only at the bottom.
Traces: DEC-22, DEC-27, SCR-16; CG-01.

**DS-21 — QR view** · Must · M2
The Console must render QR codes as SVG from the vendored encoder, black on white, at least 200 px wide, with the encoded text below.
- [ ] The SCR-22 code decodes to exactly the shown command and never contains WS_SECRET.
Traces: DEC-21, DEC-26, SCR-22; CG-02, UC-05.

**DS-22 — Empty states** · Must · M1
The Console must give each list an empty state: a glyph, what is missing, one sentence of help and at most one action. Empty tabs stay visible.
- [ ] Every list has a reviewed empty-state string (CNT-09).
Traces: DEC-02; P3.

**DS-23 — Inline status, no toasts** · Must · M1
The Console must show results where they happen (receipt, row status line or banner) and keep them until the next action or navigation.
- [ ] Only "Copied" clears itself, after 2 s, and it is announced.
Traces: DEC-20, DEC-30; M4.

**DS-24 — No HTML sinks** · Must · M1
The Console must not use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` or `dangerouslySetInnerHTML` (DEC-26).
- [ ] Component tests feed each untrusted field a cross-site scripting corpus and find no script run and no new element.
Traces: DEC-26, DEC-27; S13, T11.

**DS-25 — Standard screen states** · Must · M1
The Console must handle these states the same way on every screen; screen specs list only additions.
- [ ] The CI accessibility run covers each state of each screen (A11Y-23).
Traces: DEC-20, DEC-29, SCR-04, SCR-05; S27, CG-13.

| State | Trigger | Presentation |
|---|---|---|
| Loading | Over 300 ms | Static skeleton rows |
| Error | 5xx while Live | "Could not load tasks." plus Try again |
| Offline | Indicator Offline | Data in memory stays, "Last updated 10:41". Decisions disabled: "Offline — reconnect to decide." Nothing is queued |
| Read-only | Action ships later | Footer with the copyable CLI command |
| Conflict | `409 stale_decision` | "Changed since you looked", new state, "Review again" |
| Expired | `410 expired` | "Expired at 10:40"; actions removed |
| Decided elsewhere | `approval.resolved` | "Approved by MacBook in the Console at 10:42" (CNT-11); actions removed |
| Session ended | `401`, `session.revoked` | Clear-Site-Data, then SCR-04 or SCR-01 |
| Outdated | `426 ui_outdated` | "Console updated — reload"; decisions blocked |
| Paused | `423 paused` | "Hub paused" banner |
| Rate limited | `429` | "Too many attempts. Try again in 40 s." |

### 3.5 Navigation and information architecture

**NAV-01 — Phone tabs and badges** · Must · M1
Below 700 px the Console must show five tabs, each with its own stack: Inbox (SCR-09), Tasks (SCR-14), Fleet (SCR-18), Security (SCR-23), Hub (SCR-34).
- [ ] Only Inbox has a number: approvals plus pairings plus reviews, from `inbox.changed`; none at 0, "99+" above 99. Screen readers hear "Inbox, 3 items need you".
- [ ] The icon badge shows that number on iOS and installed desktop browsers. Android launchers may show only a dot or nothing (unverified); SPK-01 checks each platform.
- [ ] Security shows a dot named "Security, new alert" from `security.alert` until SCR-23 opens. Hub shows a dot named "Hub, paused" or "Hub, update ready".
Traces: DEC-02, DEC-24, SCR-09, SCR-23, SCR-34; P3, P7.

**NAV-02 — Desktop three columns** · Must · M1
From 1100 px the Console must show a collapsible sidebar (about 240 px) with the spine's desktop items, a list column (360 to 420 px) and a detail column.
- [ ] SCR-10, SCR-11 and SCR-12 open in the detail column. SCR-06, SCR-13, SCR-17, SCR-22, SCR-27 and SCR-29 are centered dialogs. SCR-01, SCR-02, SCR-04, SCR-07, SCR-30 and SCR-33 fill the window. SCR-31 and SCR-32 are sortable tables.
Traces: DEC-01, DEC-02.

**NAV-03 — Medium widths** · Must · M1
From 700 to 1099 px the Console must show a collapsible sidebar and a list/detail split, and change layout on resize without a reload.
- [ ] Resizing from 1300 px to 380 px and back keeps the open item and scroll position.
Traces: DEC-01.

**NAV-04 — Deep-link paths** · Must · M1
The Console must give every screen a path. These stay stable: /inbox, /inbox/task/<id>, /inbox/pairing/<id>, /inbox/review/<agent@node>, /tasks/<id>, /tasks/<id>/output, /fleet/workers/<nodeId>, /fleet/agents/<agent@node>, /security/devices/<id> and /hub/<item>.
- [ ] Each path works in every layout and survives sign-in. An unknown item opens its tab root with "This item no longer exists."
Traces: DEC-01, SCR-07; JRN-02.

**NAV-05 — Notification links** · Must · M2
The Console must open SCR-07 for the path /n/<notificationId>. If the Console is already open, `notificationclick` focuses that window and sends it the path.
- [ ] A decided item shows its outcome (CNT-11) and no decision buttons.
- [ ] Guarded screens do not navigate: SCR-30, a sheet with unsaved edits, and SCR-06 during a ceremony. They show the banner "1 item needs you." with "Open item". With SCR-30 open, a notification tap leaves the token on screen.
Traces: DEC-20, DEC-24, SCR-07, SCR-30, JRN-02.

**NAV-06 — Back** · Must · M1
The Console must show a back button with the previous title on pushed screens, such as "‹ Tasks". Each pushed screen and sheet adds a history entry, so browser and Android Back close the top sheet first.
- [ ] Back from SCR-30 asks "Leave without saving the token? You cannot see it again."
Traces: DEC-02, DEC-03.

**NAV-07 — State restoration after eviction** · Must · M1
When iOS ends the page in the background, the Console must reopen where the operator was, then fetch fresh data. One allowlisted SW-06 localStorage key holds the tab, one opaque id (task, pairing, device or nodeId) and the source and state filters (DEC-29).
- [ ] After a forced kill, the Console reopens on the same task within 12 hours, otherwise on Inbox. Paths with agent@node, and agent, worker or search filters, restore only the tab root.
- [ ] Sheets, step-up prompts and SCR-30 never come back. Sign-out, revocation and panic clear the key; the SW-06 storage dump finds no name.
Traces: DEC-29; P8, S7, S27.

**NAV-08 — Keyboard shortcuts** · Must · M1
On desktop the Console must support exactly these shortcuts:
- Tab and Shift+Tab, with a 2 px focus ring.
- Arrow keys, or j and k, to move in lists; Enter to open.
- Esc to close the top sheet and return focus.
- g, then i, t, f, s or h, to jump to an area.
- "/" to focus search (Could); "?" to list the shortcuts.
- [ ] No key approves, trusts, pairs or confirms anything. The "?" list can turn single-key shortcuts off.
Traces: DEC-02, DEC-30; T10.

**NAV-09 — Search** · Could · M2
The Console could open SCR-08 from each tab root and with Cmd+K or Ctrl+K (session: GET /api/v1/search; no CLI equivalent, as CLI list commands take filters).
- [ ] The query is echoed only as plain text.
Traces: SCR-08; M3.

### 3.6 Screens

**How to read the specs.** Each spec gives the spine's presentation and milestone; its subheading gives the area. "Shows" names the content, often through the requirement that lists it. "Acts" names the requirements that own each action, with its auth level, endpoint and CLI equivalent. Actions at session+uv and step-up confirm on SCR-06 (DS-15). Session actions on DEC-12's Confirm list ask an in-UI Confirm (CNT-03). "States" adds to DS-25.

#### Onboarding and global

- **SCR-01 Sign in** (full screen; M1). Shows: hub name, canonical URL, RP ID, access mode, Preview label (ACCESS-09). Acts: ENROLL-08. States: ENROLL-15; "New device? Run anyagent ui enroll on the hub host." (CLI-26).
- **SCR-02 Enroll this device** (full screen; M1). Shows five steps: arrival, device name, passkey, SAS check (wireframe), done. Acts: ENROLL-03 to ENROLL-06. States: "This link has expired. Run anyagent ui enroll again, then open the new link."; "The hub refused this device. Nothing was saved."
- **SCR-03 Install and notifications** (large sheet; M1; M2 push). Shows the detected platform's steps: iOS as in the wireframe (P6, medium confidence), Android per ADP-01, desktop per ADP-03. It also says why install matters, who carries each notification (NOTIF-13) and the one-time Telegram offer (OWN-07). Acts: NOTIF-02, NOTIF-11; Skip for now. "Turn on notifications" on the explanation card is the DEC-12 Confirm; the system prompt follows in the same tap. States: ADP-06, NOTIF-12, permission denied.
- **SCR-04 Cannot open the Console here** (full screen; M1). Shows: the problem in one sentence, the canonical URL, "Run anyagent ui doctor on the hub host" (CLI-30) and what still works. Acts: ACCESS-02, ENROLL-15. Messages: "This is not your Console's address."; "The Console needs HTTPS on a host name."; "This browser cannot run the Console."; "Offline — cannot reach your hub."; "Your session ended."
- **SCR-05 Connection and update banner** (banner; M1). Shows one banner, first match wins: "Console updated — reload", "Session ends in 2 min", Offline, "Hub paused". Acts: EVT-02, SW-02, ENROLL-10.
- **SCR-06 Confirm with passkey** (medium sheet; M1; M2 all). Shows: the wireframe (DS-15, CNT-03). Acts: ENROLL-11; Cancel; Review again.
- **SCR-07 Open from notification** (full screen; M2). Shows: the wireframe. Acts: NOTIF-06; Open Inbox. A decided item has no decision buttons (INBOX-15).
- **SCR-08 Search** (overlay; M2, Could). Shows: results by kind, with ids and clipped first lines (NAV-09). States: "No matches."

#### Inbox

- **SCR-09 Inbox** (tab root; M1 view; M2). Shows: the wireframe. Acts: INBOX-09 and PAIR-08 by swipe (M2); INBOX-04 CLI footer (M1); pull to refresh. States: "Nothing needs you." with a notification-setup link while push is off; outcomes stay 10 s (INBOX-13), then focus follows A11Y-07.
- **SCR-10 Task approval** (large sheet; M1 view; M2). Shows: INBOX-05, never truncated. Acts: INBOX-07 to INBOX-10; Copy task id. "Approve and trust claude@laptop" is a plain button above the footer, with the footnote in the wireframe. It never shares a row with Deny task or Approve task and never loses words. States: "Cannot extend: 24 h limit reached".
- **SCR-11 Pairing request** (large sheet; M1 view; M2). Shows: PAIR-04. Acts: PAIR-07, PAIR-08. States: "Abandoned — the worker disconnected at 10:47. The code still works until 10:52." (PAIR-09). The worker's retry is a new request, with the same fingerprint only once PAIR-06 ships.
- **SCR-12 Agent review** (large sheet; M1 view; M2). Shows: REVIEW-02. Acts: REVIEW-03, REVIEW-04, FLEET-08. States: a newer definition gives a conflict and the new diff.
- **SCR-13 Approve selected** (large sheet; M2, Could). Shows: up to 10 tasks from one source, intents expanded, the count and the list hash. Acts: INBOX-14 (OQ-19).

#### Tasks

- **SCR-14 Tasks** (tab root; M1 view; M2). Shows: state groups as in DS-02, laid out like the SCR-09 wireframe, with TASK-02 filters. Acts: TASK-05 by swipe and SCR-17 (M2). States: "No tasks yet. Tasks from the CLI, Telegram, MCP and A2A appear here."; "No tasks match these filters."; "Cancelling…" until the worker confirms the exit (DEC-23).
- **SCR-15 Task detail** (push; M1 view; M2). Shows: TASK-03, ending with the last output lines and "Show output". Acts: TASK-05, TASK-06 (M2); Copy task id. States: "This task was deleted."; Retry disabled, with the reason, while the agent is offline or held.
- **SCR-16 Task output** (push; M1). Shows: the wireframe (DS-20). Acts: TASK-04. States: "Output capture is off on this hub (TASK_OUTPUT_CAPTURE=0)."; "No output yet."
- **SCR-17 Purge history** (medium sheet; M2). Shows: TASK-07. Acts: TASK-08. With no match the button reads "Nothing to delete" and is disabled.

#### Fleet

- **SCR-18 Fleet: Workers** (tab root; M1 view; M2). Shows: Workers and Agents segments, a review banner and worker rows (FLEET-01). Acts: SCR-22 and FLEET-08 by swipe (M2). Empty: "No workers yet." with Add worker, or `anyagent pair` in M1 (CLI-09).
- **SCR-19 Fleet: Agents** (tab segment; M1). Shows: FLEET-04. Empty: "No agents. Workers declare their agents when they connect."
- **SCR-20 Worker detail** (push; M1 view; M2). Shows: FLEET-02, FLEET-06, FLEET-07. Acts: FLEET-08; Copy node id.
- **SCR-21 Agent detail** (push; M1 view; M2; M3). Shows: FLEET-05. Acts: REVIEW-05, REVIEW-06 (M2); REVIEW-08 (M3). While held, Trust is disabled: "Waiting for review".
- **SCR-22 Add worker** (large sheet; M2). Shows: the wireframe. Acts: PAIR-01; New code; Copy; Share; Done. Cancel code (PAIR-03; no CLI yet, OQ-33) is destructive and asks "Cancel this pair code?" with "The worker command stops working." States: how to set HUB_PUBLIC_WS_URL when unset; "Code expired. Generate a new one."; a request replaces the sheet with SCR-11. New code is the extension path for the 10 min limit (A11Y-22).

#### Security

- **SCR-23 Security** (tab root; M1). Shows: this device (label, passkey badge, session expiry); rows to SCR-24, SCR-26, SCR-28, SCR-31 and SCR-32 (M3); security alerts (DEV-04, OQ-34); Panic last, from M2. Acts: Sign out (DEV-07).
- **SCR-24 Devices and sessions** (push; M1). Shows: DEV-02. Acts: DEV-07; SCR-27 (M3).
- **SCR-25 Device detail** (push; M1; M2; M3). Shows: passkey, sessions, push endpoint host only (DEV-03, NOTIF-13). Acts: DEV-05; test (NOTIF-11, M2); rename (DEV-10, M3). For this device, SCR-06 adds "You will be signed out here."
- **SCR-26 Passkeys** (push; M1; M3). Shows: DEV-03, warning that removing a synced passkey affects every device that syncs it. Acts: DEV-06; rename (DEV-10, M3). States: "This is the last passkey that can sign in." with no Remove (recovery: CLI-29).
- **SCR-27 Add a device** (large sheet; M3). Shows: QR code and <enroll-link> for 5 minutes, then the new device's name, user agent and SAS. Acts: ENROLL-12; after expiry, Create enrollment makes a new one.
- **SCR-28 MCP tokens** (push; M1 list; M3). Shows: TOKEN-01, TOKEN-07. Acts: SCR-29 and TOKEN-06 by swipe (M3). Empty: "No scoped tokens. MCP clients use the admin MCP_TOKEN from hub/.env."
- **SCR-29 New token** (large sheet; M3). Shows: TOKEN-03. Acts: TOKEN-04. A duplicate label shows an error under the field; other fields keep their values (A11Y-31).
- **SCR-30 Token created** (full screen; M3). Shows: TOKEN-04, TOKEN-05. Acts: Copy token; Copy snippet; I saved it. NAV-05 and NAV-06 guard it; NAV-07 never restores it.
- **SCR-31 Activity** (push; M1 view; M3). Shows: AUDIT-02. Acts: AUDIT-03, AUDIT-04 (M3). States: "Chain broken after entry 1,204" as Failed.
- **SCR-32 MCP and A2A audit** (push; M3). Shows: AUDIT-06. Acts: AUDIT-04. States: "Intent text is not recorded (AUDIT_LOG_INTENT=0)."
- **SCR-33 Panic** (full screen; M2). Shows: the wireframe. Acts: PANIC-07, with this screen as the SCR-06 summary; PANIC-06. Offline: disabled, with `anyagent panic` shown. Confirm panic is last in focus order.

#### Hub

- **SCR-34 Hub** (tab root; M1 view; M2). Shows: HOME-01, HOME-02, the full ACCESS-09 sentence, workers online of total, rows to SCR-35 to SCR-42. Acts: PANIC-05, with "Also cancel running tasks" off by default; PANIC-06.
- **SCR-35 Connect a client** (push; M1). Shows: HOME-04. Acts: Copy snippet. No CLI command prints these details yet (OQ-33).
- **SCR-36 Approval policy** (push; M1 view; M2; M3). Shows: CONF-03, CONF-04. Acts: REVIEW-06 (M2); CONF-05 after a diff review (M3). States: an edit from another surface gives a conflict.
- **SCR-37 Notifications** (push; M2). Shows: this device's switch and kinds, other channels read-only, the CNT-07 texts. Acts: NOTIF-02, NOTIF-03, NOTIF-11, NOTIF-14. States: ADP-02, ADP-06, NOTIF-12.
- **SCR-38 Operator context** (push; M1 view; M3). Shows: CONF-06. Acts: CONF-07 (M3). Drafts are never stored on the device.
- **SCR-39 Events** (push; M1). Shows: AUDIT-07. New events never move focus (A11Y-07).
- **SCR-40 Configuration** (push; M1). Shows: CONF-01, CONF-02. Acts: Copy as text (no CLI yet, OQ-33).
- **SCR-41 Usage on this hub** (push; M1). Shows: MET-01 to MET-14 for 7 or 30 days, and "These numbers never leave your hub." Loads with session: GET /api/v1/usage. Acts: Switch period; Copy summary (CLI-25). Reset is loopback-only (POST /api/v1/usage/reset; CLI-25).
- **SCR-42 Diagnostics and about** (push; M1). Shows: ACCESS-03 checks, the support label, versions, service worker and standalone state, and "Solid bars" (DS-03). Acts: Run again; Copy report (CLI-30).

### 3.7 Wireframes

Legend: `[!]` Needs you, `[v]` Done, `[P]` pairing request, `[R]` agent review, `(o)` time-left ring, `* Live` connection indicator, `>` opens a screen, `=>` selected row, `(*)` switch on, `( )` switch off, `[ ]` button, `[[ ]]` main action, `|` at a line start a framed block (provenance, output or command), `.` between words `·`. Notes name content left out for space.

SCR-09 Inbox (phone, M2):

```
+------------------------------------+
|                            * Live  |
| Inbox                              |
| [All] Tasks  Pairing  Reviews      |
| Expiring soon                      |
|  [!] claude@laptop  (o) 1:45 left  |
|      "Refactor the auth module..." |
|      (2,431 chars) MCP . cursor    |
| Waiting                            |
|  [P] Pairing: "studio"     8 min   |
|      declared by the worker        |
|  [!] codex@studio   (o) 12 min     |
|      "Run the test suite and..."   |
|      (412 chars) Telegram          |
| Reviews                            |
|  [R] aider@pi  changed          >  |
|([Inbox 4] Tasks Fleet Security Hub)|
+------------------------------------+
```

SCR-10 Task approval (phone, large sheet, M2). Not shown: routing method, definition hash, full fingerprint (INBOX-05).

```
+------------------------------------+
|               ----                 |
| Cancel                             |
| claude@laptop wants to run a task  |
| (o) 12 min left           [Extend] |
| What will run  (2,431 chars)       |
| from MCP client cursor-work        |
| | Refactor the auth module so      |
| | that sessions rotate on login.   |
| | ...            [Jump to end]     |
| Agent definition                   |
|   Binary  claude                   |
|   Args    1 -p                     |
|           2 --output-format text   |
|   Context-aware: yes               |
| Worker  laptop . Online            |
|   Key  3F9A 0C12 77BE 41D0 ...     |
| Gated by  Source mcp: always       |
| Decision  dh1:Qm9vZ2xl...          |
| [Approve and trust claude@laptop]  |
|   Future tasks for claude@laptop,  |
|   from every source, will run      |
|   without asking.                  |
|------------------------------------|
| [Deny task]      [[Approve task]]  |
+------------------------------------+
```

SCR-11 Pairing request (phone, large sheet, M2):

```
+------------------------------------+
|               ----                 |
| Cancel                             |
| Pairing request    (o) 8 min left  |
| declared by the worker             |
| | Name: studio                     |
| | Description: Mac Studio, desk    |
| Key fingerprint             [Copy] |
|     3F9A 0C12 77BE 41D0            |
|     9A2E 55C1 0B7F E3D4            |
|     71C0 2D9B 6A4E F018            |
|     C3B5 8E21 04DA 9F67            |
| Compare with the fingerprint       |
| printed on the new machine.        |
| From 192.0.2.23, redeemed 10:41    |
| Code "desk", made by MacBook       |
|------------------------------------|
| [Reject pairing]                   |
|               [[Approve pairing]]  |
+------------------------------------+
```

SCR-12 Agent review diff (phone, large sheet, M2):

```
+------------------------------------+
|               ----                 |
| Cancel                             |
| aider@pi: changed definition, held |
| declared by worker pi              |
| Args                      changed  |
|        1  --model                  |
|        2  llama3.1:8b              |
|   +    3  --yes-always    added    |
| Description               changed  |
|   -  old  Local coding helper      |
|   +  new  Coding helper, no asking |
| 3 fields unchanged             >   |
| New hash    7b2e19c4...            |
| Worker key  3F9A 0C12 77BE ...     |
| Approving resets trust.            |
| [Revoke worker pi]                 |
|------------------------------------|
| [Reject this definition]           |
|       [[Approve this definition]]  |
+------------------------------------+
```

SCR-16 Task output (phone, push, M1):

```
+------------------------------------+
| < Task                     * Live  |
| Output                             |
| terminal output, captured by the   |
| hub                                |
| Showing the last 64 KiB of 210 KiB |
| | PASS auth.test.ts (31/40)        |
| | PASS session.test.ts (32/40)     |
| | FAIL rotate.test.ts (33/40)      |
| |   expected 200, got 401          |
| [Copy]  [Wrap lines]  [Text size]  |
|                     [Jump to end]  |
+------------------------------------+
```

SCR-22 Add worker (phone, large sheet, M2). Cancel code is destructive and asks first.

```
+------------------------------------+
|               ----                 |
|          Add worker           Done |
| Pair code, shown once              |
|     <pair-code>                    |
| (o) 9:41 left                      |
| Run this on the new machine:       |
| | anyagent worker                  |
| |   --hub <HUB_PUBLIC_WS_URL>      |
| |   --pair <pair-code>             |
| [Copy]  [Share]                    |
| [QR code of the command]           |
| ... Waiting for the worker         |
| The code stays valid until 10:52.  |
| [Cancel code]                      |
+------------------------------------+
```

SCR-02 Enroll this device, step 4 (phone, full screen, M1). The ENROLL requirements set the SAS format.

```
+------------------------------------+
| Cancel                 Step 4 of 5 |
| Check the code                     |
| This device shows:                 |
|             <SAS>                  |
| Check that the hub terminal shows  |
| the same code and type y there.    |
| Waiting for the hub   (o) 4:12     |
| Passkey  Synced passkey            |
| RP ID    hub.tail1234.ts.net       |
+------------------------------------+
```

SCR-03 Install and notifications, iOS in a Safari tab (phone, large sheet, M1):

```
+------------------------------------+
|               ----                 |
| Install the Console                |
| On iPhone, notifications work only |
| when the Console opens from its    |
| Home Screen icon.                  |
| 1. Open the Share menu.            |
| 2. Choose Add to Home Screen.      |
| 3. Keep Open as Web App on.        |
| 4. Open the Console from the icon. |
| Apple carries each notification.   |
| It sees its time and size, not its |
| text.                              |
|                     [Skip for now] |
+------------------------------------+
```

SCR-06 Confirm with passkey, then the receipt (phone, medium sheet, M2):

```
+------------------------------------+
| Cancel                             |
| Approve task 7f3a9c21...           |
| for claude@laptop?                 |
|   Source    MCP . cursor-work      |
|   Decision  dh1:Qm9vZ2xl...        |
| Your passkey will sign this        |
| decision.                          |
| [Review again]   [[Approve task]]  |
+------------------------------------+
| [v] Applied                        |
| Approved by this device at 10:42.  |
| The task started on claude@laptop. |
|                          [[Done]]  |
+------------------------------------+
```

SCR-07 Open from notification, signed out, then already decided (phone, full screen, M2):

```
+------------------------------------+
| AnyAgent Console                   |
| Sign in to open this item.         |
|      [[Sign in with passkey]]      |
+------------------------------------+
| Already decided                    |
| Approved by MacBook in the Console |
| at 10:42.                          |
|                       [Open Inbox] |
+------------------------------------+
```

SCR-33 Panic (phone, full screen, M2). "Cancel 1 running task" shows only while the option is on.

```
+------------------------------------+
| Cancel                             |
| Panic                              |
| This will:                         |
|  - End 2 other sessions and their  |
|    push subscriptions              |
|  - Pause the hub                   |
|  - Cancel 2 queued tasks           |
|  - Cancel 1 running task           |
| (*) Also cancel running tasks      |
| ( ) Refuse Telegram approvals      |
|     until resume                   |
| This will not disconnect workers   |
| or remove passkeys.                |
| To recover on the hub host, run    |
|   anyagent resume                  |
| [[        Confirm panic         ]] |
+------------------------------------+
```

Inbox on desktop, three columns (M2). Not shown: second-level sidebar items (NAV-02).

```
+------------------+-------------------------------+-----------------------------------------------+
| AnyAgent         | Inbox                 * Live  | claude@laptop wants to run a task             |
| => Inbox      4  | [All] Tasks Pairing Reviews   | (o) 1:45 left                       [Extend]  |
|    Tasks         | Expiring soon                 | What will run  (2,431 chars)                  |
|    Fleet         | => [!] claude@laptop (o) 1:45 | from MCP client cursor-work                   |
|    Security      |    "Refactor the auth mod..." | | Refactor the auth module so that sessions   |
|    Hub           | Waiting                       | | rotate on login. ...                        |
|                  |    [P] Pairing: "studio"      | Agent  claude  1 -p  2 --output-format text   |
|                  |    [!] codex@studio (o) 12min | Worker laptop . Online  Key 3F9A 0C12 ...     |
|                  | Reviews                       | Gated by  Source mcp: always                  |
|                  |    [R] aider@pi  changed      | Decision  dh1:Qm9vZ2xl...                     |
|                  |                               | [Approve and trust claude@laptop]             |
|                  |                               |   Future tasks for claude@laptop, from every  |
|                  |                               |   source, will run without asking.            |
|                  |                               |-----------------------------------------------|
|                  |                               | [Deny task]                 [[Approve task]]  |
+------------------+-------------------------------+-----------------------------------------------+
```

### 3.8 Content style

**CNT-01 — Calm, plain voice** · Must · M1
The Console must keep every string short, plain and calm: active voice, at most 20 words per sentence, no exclamation marks.
- [ ] A catalog lint flags longer sentences and any "!".
Traces: DEC-02.

**CNT-02 — Verbs on buttons** · Must · M1
The Console must label buttons with action and object, such as "Approve task", "Reject pairing", "Revoke worker" or "Confirm panic". It never uses "OK", "Yes", "No", "Continue" or "Submit".
- [ ] "Cancel" alone only closes a sheet. Stopping a task is "Cancel task"; its Confirm offers "Keep running" and "Cancel task".
Traces: DEC-12, DEC-23; T10.

**CNT-03 — Confirmations as questions** · Must · M1
The Console must title each Confirm and each SCR-06 summary with a question naming the object, then give the consequence: "Revoke worker laptop?" and "Disconnects now. Running tasks fail." Buttons are "Cancel" and the verb.
- [ ] Each one has a question and a consequence line in the catalog.
Traces: DEC-12, SCR-06, SCR-20.

**CNT-04 — Error messages** · Must · M1
The Console must state each error as what happened, then what to do: "Could not reach your hub. Check that it is running, then try again." Field errors sit under their field.
- [ ] Each problem code (unauthenticated, forbidden, stale_decision, expired, idempotency_mismatch, ui_outdated, confirm_required, rate_limited, paused) has one two-part message.
Traces: DEC-20; M4.

**CNT-05 — Time** · Must · M1
The Console must show relative times ("2 min ago", "in 4 min"), with the absolute local time (YYYY-MM-DD HH:MM:SS, 24-hour) on tap, hover or focus.
- [ ] Every time is a `<time>` element; audit tables show absolute times with the UTC offset.
Traces: DEC-30.

**CNT-06 — Short ids with Copy** · Must · M1
The Console must show long ids short, with Copy for the full value. Task ids show 8 characters plus "…"; decision hashes show "dh1:" plus 8 characters plus "…", as in CLI-07.
- [ ] Copy always copies the full value.
Traces: DEC-19, SCR-10.

**CNT-07 — Notification strings** · Must · M2
The hub must send Web Push and ntfy notifications with exactly these texts under the title "AnyAgent". They carry no intents and no agent, worker, host or token names (DEC-24).
- [ ] A test decrypts each kind and finds only these strings, an opaque id and the count.
Traces: DEC-24, SCR-07, JRN-02; S20.

| Kind | Body |
|---|---|
| Inbox item | "1 item needs you" / "3 items need you" |
| Near expiry | "1 item expires in 2 min" / "2 items expire in 2 min" |
| Fleet alert | "A worker needs attention" |
| Security alert | "New sign-in to your Console" / "Security alert on your hub" |
| Test | "Test notification. Open it to confirm it arrived." |
| Fallback (SW-05) | "AnyAgent: open the Console" |

**CNT-08 — Labels for untrusted text** · Must · M1
The Console must give each provenance frame one of these labels. Names inside labels are untrusted too.
- "declared by worker <name>" or "declared by the worker"
- "from MCP client <token label>", "from A2A client", "from Telegram" or "from the CLI"
- "agent output" or "terminal output, captured by the hub"
- [ ] A component test per screen finds no untrusted field outside a labeled frame.
Traces: DEC-27; S13, T16.

**CNT-09 — One catalog, English only** · Must · M1
The Console must keep all strings in one English catalog with stable keys. Plurals, dates and numbers use `Intl` with a 24-hour cycle.
- [ ] A build check finds no user-facing literal outside the catalog and no sentence joined from fragments.
Traces: DEC-26.

**CNT-10 — Words to avoid** · Should · M1
The Console should avoid the words below in its catalog.
- [ ] A CI lint fails on a listed word that has no allow-list entry.
Traces: DEC-02, DEC-41.

| Avoid | Use instead |
|---|---|
| OK, Submit, Yes, No, Continue, "Are you sure?" | The verb and object; a question naming the object |
| app, dashboard, web UI | the Console ("Home Screen app" only for iOS install) |
| kill, abort | Cancel task |
| secure, safe, verified (as claims) | What was checked: "Chain verified up to entry 1,204" |
| Oops, simply, just, user | Nothing; "you" |
| click, tap | "open", "choose" |

**CNT-11 — Outcome lines** · Must · M1
The Console must write each outcome as "<Outcome> by <device or user> in <surface> at <HH:MM>". It drops "by" when the surface has no device, as in the CLI.
- [ ] Examples: "Approved by MacBook in the Console at 10:42"; "Denied in Telegram at 10:43"; "Approved in the CLI at 10:44"; "Expired at 10:40"; "Failed (try again)".
- [ ] DS-25, INBOX-13 and SCR-07 use one catalog template per outcome.
Traces: DEC-20, SCR-07, SCR-09; M4.

### 3.9 Platform adaptation

**ADP-01 — Android behavior** · Must · M1
On Android the Console must keep the design and adapt only behavior (DEC-03):
- System Back closes the top sheet, then goes back.
- The font is `system-ui`.
- SCR-03 shows an Install button only after `beforeinstallprompt` fires; otherwise it gives the browser's menu steps.
- `theme-color` colors the status bar, and help uses Android wording.
- Lists set `overscroll-behavior-y: contain`, so the browser's pull to refresh never reloads the page.
- [ ] On a Pixel with Chrome, Back closes SCR-10 without leaving the Console. Pull to refresh in a Chrome tab keeps an open sheet.
- [ ] Firefox for Android gets text steps and no Install button.
Traces: DEC-03, DEC-39, OWN-02, SCR-03; P28, CG-08.

**ADP-02 — Android push wording** · Must · M2
The Console must say on SCR-03 and SCR-37 that Chrome push goes through Google Firebase Cloud Messaging (FCM), Firefox through Mozilla, and Samsung Internet through Samsung or Google. It points phones without Google services to ntfy with a deep link (DEC-24).
- [ ] Each browser shows "Tested" or "Untested" from SPK-01 (OQ-02).
Traces: DEC-03, DEC-24, JRN-15; P28, CG-08, UC-04.

**ADP-03 — Desktop behavior** · Must · M1
With a fine pointer, the Console must show hover states, tooltips on icon-only buttons and right-click menus that repeat the "…" menu. It offers the browser's install control where one exists.
- [ ] Everything reachable by hover is reachable by keyboard focus. Tooltips follow A11Y-29.
Traces: DEC-01, NAV-08.

**ADP-04 — iPad** · Should · M1
On iPad the Console should follow NAV-02 and NAV-03 in both orientations, re-lay out during Split View and Stage Manager resizes, and accept desktop shortcuts from a hardware keyboard.
- [ ] Resizing a Split View pane from half to one third keeps the open item. QA-08 should add this check to its iPad smoke run.
Traces: DEC-01, DEC-39.

**ADP-05 — Browser tab versus installed Console** · Must · M1
The Console must detect standalone mode. In a phone browser tab it shows a dismissible one-line install hint linking to SCR-03, at most once per 7 days. SCR-42 shows the mode.
- [ ] The hint never covers content or decision buttons.
- [ ] In an iOS Safari tab, the hint says to keep "Open as Web App" on; otherwise the icon opens a tab without push (P6).
Traces: DEC-01, SCR-03, SCR-42; P6.

**ADP-06 — Push only where it can work** · Must · M2
In an iOS Safari tab, the Console must replace the notification switch with "Add the Console to your Home Screen first, then turn on notifications" (P7). On Android and desktop the switch works in a tab.
- [ ] Permission is asked only after a tap on "Turn on notifications". Until SPK-01 passes, SCR-03 says iOS push from a ts.net address is unverified and offers ntfy (OQ-01).
Traces: DEC-24, SCR-03, SCR-37, JRN-01; P7.

**ADP-07 — Older iOS and missing features** · Should · M1
The Console should detect features, not browsers. Without WebAuthn user verification, `<dialog>` or a streaming `Response.body` (the `ReadableStream` that EVT-02 needs), it shows SCR-04 with the CLI path. Without `backdrop-filter` or `linear()`, it uses opaque chrome and plain easing.
- [ ] Every M1 screen works on iOS 17.4; below that, SCR-04 appears (DEC-39).
Traces: DEC-02, DEC-39, EVT-02; P5, P14.

### 3.10 Accessibility

DEC-30 makes WCAG 2.2 AA a Must at every milestone. Rows cover each DEC-30 rule and the A and AA success criteria (SC) most at risk. Each row reads "The Console must …".

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| A11Y-01 | Follow Dynamic Type (DS-04) and resize text to 200 percent without loss (SC 1.4.4), with pinch zoom on. | Must | M1 | At the largest iOS size, nothing clips on SCR-09, SCR-10, SCR-16. | DEC-30; P5 |
| A11Y-02 | Reflow at 320 CSS px and 200 percent zoom (SC 1.4.10); only output and audit tables scroll both ways. | Must | M1 | No horizontal page scroll at 320 px. | DEC-30 |
| A11Y-03 | Make targets at least 44 × 44 pt, Apple points equal to CSS px (above SC 2.5.8). | Must | M1 | DS-05 layout test. | DEC-30 |
| A11Y-04 | Never let chrome hide the focused element (SC 2.4.11); `scroll-padding` equals chrome height plus safe area. | Must | M1 | Tabbing through SCR-09 at 200 percent text keeps rows visible. | DEC-30, DS-10 |
| A11Y-05 | Give every swipe, sheet drag, long press and pull to refresh a single-pointer alternative without a path (SC 2.5.1, 2.5.7). | Must | M1 | "…" menus and the grabber button work. | DEC-30, DS-13 |
| A11Y-06 | Never rely on color alone for state, diffs or alerts (SC 1.4.1). | Must | M1 | Grayscale review of SCR-09, SCR-12, SCR-14, SCR-42. | DS-02, DS-19; CG-09 |
| A11Y-07 | Announce SSE changes (SC 4.1.3): decision results assertively; list changes as at most one polite summary per 5 s ("2 new items in Inbox"); indicator changes politely. Output tails and time-left rings are never live regions. When a focused row leaves, focus moves to the next row or the list heading. | Must | M1 | VoiceOver says "Applied" after a device revoke; 10 task changes in 5 s give one announcement. | DEC-30, DS-18, DS-20 |
| A11Y-08 | Honor reduced motion. Honor reduced transparency where the browser exposes it, and offer "Solid bars" everywhere (DS-03). | Must | M1 | With reduced motion on, no transform runs. With "Solid bars" on, chrome is opaque. | DS-03, DS-07; P2, OQ-32 |
| A11Y-09 | Warn 2 minutes before session expiry, with "Stay signed in" (SC 2.2.1); document the idle limit as a security exception. | Must | M1 | One passkey assertion extends the session. | DEC-30, DEC-38 |
| A11Y-10 | Let approval timers be extended, up to 24 hours in total (SC 2.2.1). | Must | M2 | Extend on SCR-10 adds the policy timeout. | DEC-18, DEC-30 |
| A11Y-11 | Use no cognitive test in authentication (SC 3.3.8); accept a device or key PIN for UV; allow pasting codes and ids. | Must | M1 | Sign-in works with a passcode only and with a key PIN. | DEC-11; JRN-08 |
| A11Y-12 | Move focus into a sheet on open, keep it inside and through the passkey prompt, and return it to the opener on close; Esc closes (SC 2.4.3, 2.1.2). | Must | M1 | Keyboard test on SCR-03, SCR-06, SCR-10. | DEC-30, DS-14 |
| A11Y-13 | Let single-key shortcuts be turned off, and never fire them in text fields (SC 2.1.4). | Must | M1 | The "?" switch disables j, k, g and "/". | NAV-08 |
| A11Y-14 | Make every action work by keyboard, with a 2 px focus ring at 3:1 (SC 2.1.1, 2.4.7). | Must | M1 | Keyboard-only pass over all M1 screens. | NAV-08 |
| A11Y-15 | Meet 4.5:1 for text and 3:1 for large text, glyphs and borders (SC 1.4.3, 1.4.11). | Must | M1 | DS-01 check passes. | DS-01 |
| A11Y-16 | Give each screen one level-1 heading and a level-2 heading per section; mark tab bar and sidebar as navigation landmarks (SC 1.3.1). | Must | M1 | The VoiceOver rotor lists SCR-09 and SCR-34 sections. | DEC-30 |
| A11Y-17 | Give each control a role, name and state, so TalkBack reads icon-only controls and tab dots by name (SC 4.1.2). | Must | M1 | TalkBack pass on Android Chrome. | DEC-03, NAV-01 |
| A11Y-18 | Start accessible names with the visible label (SC 2.5.3). | Must | M1 | Voice Control "Tap Revoke device" works on SCR-25. | CNT-02 |
| A11Y-19 | Work in portrait and landscape (SC 1.3.4). | Must | M1 | Rotation test on iPhone; portrait and landscape windows in a desktop browser. | DEC-39 |
| A11Y-20 | Read fingerprints, SAS codes and hashes group by group; announce time-left rings only at 2 min, 30 s and expiry. | Must | M1 | VoiceOver test on SCR-11 and SCR-09. | DS-17, DS-18 |
| A11Y-21 | Give field errors in text, linked to the field (SC 3.3.1, 3.3.3). | Must | M1 | The SCR-02 device-name error is read on focus. | CNT-04 |
| A11Y-22 | Ship an accessibility statement with M1, linked from SCR-42: target, tested assistive technology, how to report a problem, and exceptions. Exceptions are two-way scroll in output and each time limit with its security reason: session, enrollment link and SAS (5 min), step-up challenge (2 min), pair code (10 min, from M2). | Must | M1 | Dated at M1 exit. | DEC-12, DEC-30 |
| A11Y-23 | Pass axe-core in CI on every screen state with no serious or critical issue, plus recorded VoiceOver (iOS, macOS), TalkBack and keyboard-only passes. | Must | M1 | Records in the M1 exit. | DEC-30, DEC-33 |
| A11Y-24 | Repeat A11Y-23 for every new M2 sheet and action. | Must | M2 | Records in the M2 exit. | DEC-30 |
| A11Y-25 | Repeat A11Y-23 for every new M3 screen. | Must | M3 | Records in the M3 exit. | DEC-30 |
| A11Y-26 | Set `document.title` on each route change to "<Screen> - AnyAgent Console", with no agent, worker or task names (SC 2.4.2). | Must | M1 | Each NAV-04 path gives its own title. | DEC-29, NAV-04 |
| A11Y-27 | Set `lang="en"` on the root element (SC 3.1.1). | Must | M1 | axe-core finds the language. | CNT-09 |
| A11Y-28 | Keep content working when text spacing is raised (SC 1.4.12). | Must | M1 | A text-spacing override on SCR-09 and SCR-10 clips nothing. | DEC-30 |
| A11Y-29 | Make tooltips dismissible with Esc, hoverable, and persistent until dismissed or left (SC 1.4.13). | Must | M1 | Keyboard and pointer test on ADP-03 tooltips. | ADP-03 |
| A11Y-30 | Put Help and the SCR-42 link in the same relative place on every screen that has them (SC 3.2.6). | Must | M1 | A review of all tab roots finds the same order. | DEC-30 |
| A11Y-31 | Keep entered values after an error, and never ask for the same data twice in one flow (SC 3.3.7). | Must | M1 | After a field error on SCR-02, every field keeps its value. | CNT-04 |
| A11Y-32 | Give every M1 time limit an extension path or a security exception (SC 2.2.1). Step-up follows DS-15, so reading time on SCR-06 is unlimited. SCR-02 says how to restart enrollment, and its countdown is also text. | Must | M1 | After 3 min on SCR-06, one passkey prompt applies the action. | DEC-12, DEC-30, DS-15 |

### 3.11 Open questions

This section depends on OQ-01, OQ-02, OQ-07, OQ-19, OQ-23, OQ-26 and OQ-27. It raised OQ-32 (Safari media queries, edge-swipe back, reopen path), OQ-33 (missing CLI commands) and OQ-34 (an endpoint for security alerts).

## 4. Functional requirements A: access, fleet, pairing and review

### 4.1 In short

> - **Enrollment starts on the hub host.** `anyagent ui enroll` prints a QR (Quick Response) code and a link on the terminal only. The operator compares a short authentication string (SAS) on both screens. From M3, a device can add another with step-up.
> - **Sign-in uses passkeys only**, with user verification (UV). Sessions end after 15 minutes idle or 8 hours. Revocation closes streams within 1 s.
> - **One canonical origin per hub.** `tailscale serve` is the phone path; desktops can use an SSH (Secure Shell) tunnel. Remote modes show "Preview". Unsafe settings stop the hub.
> - **Fleet, pairing and review are visible in M1 — Read-only console.** Most actions come in M2 — Inbox and actions. No surface shows WS_SECRET.
> - **Nearly every action has a headless command-line interface (CLI) path.** The parity table shows the gaps (OQ-33).

In AnyAgent Console (the Console), "Confirm" is a confirmation dialog for session actions, not an auth level. Session+uv and step-up actions confirm only on SCR-06 (DS-15). Worker and agent strings are untrusted text in a provenance frame (DEC-27).

### 4.2 Enrollment and sign-in

Today (baseline 09d68dd) the hub has no browser sign-in. Without authentication, its Hypertext Transfer Protocol (HTTP) server answers only /health, /ready, /metrics and the opt-in Agent Card (V9).

#### Enrollment protocol

1. On the hub host, `anyagent ui enroll --name iPhone` creates the enrollment over the admin socket (ENROLL-01). In Docker, prefix `docker compose exec hub`.
2. The terminal prints the QR code and <enroll-link> through printSecret(), so neither reaches hub.log.
3. The phone camera opens SCR-02, which removes the secret from the address bar.
4. SCR-02 redeems the secret for the relying party ID (RP ID) and options, creates the passkey and gets the SAS (ENROLL-04; formats in AUTH-03).
5. The phone shows the SAS and polls for the result. The terminal shows the device details and SAS and asks y/N (ENROLL-05).
6. y confirms, and the next poll sets the cookies. Any other answer refuses and discards the credential.

```
$ anyagent ui enroll --name iPhone
  [QR code, this terminal only]   <enroll-link>
Single use, valid 4:51. Do not share your screen now.
New device: "iPhone" (typed on the device)
  iOS 26, Safari · from 100.64.0.7 · Synced passkey
  Credential 9F2C 41AA 07D3 5E10 · Code 471 902
Does the device show the same code? (y/N):
```

**ENROLL-01 — Enroll from the hub host** · Must · M1

The CLI must provide `anyagent ui enroll [--name <device>]` (CLI-26; loopback-only: POST /api/v1/enrollments). It prints the QR code and link on the terminal only.

- [ ] hub.log, events.log and logs/operator-audit.log never hold an enrollment secret.
- [ ] With the hub stopped or UI_ENABLED=0, it exits non-zero and names the cause.

Traces: DEC-07, DEC-35; SCR-02; JRN-01, JRN-11; S5, T5.

**ENROLL-02 — Enrollment secret rules** · Must · M1

The hub must make each enrollment secret at least 128 random bits, single use, valid at most 5 minutes and stored as SHA-256. Five failed attempts burn it.

- [ ] A late or second redemption gets 410 expired. The fifth failure emits security.alert (enrollment_failed).
- [ ] The secret travels after '#' in the link and in request bodies, never in a query string.

Traces: DEC-12, DEC-32; SCR-02; S5, S17, T5.

**ENROLL-03 — Arrive and name the device** · Must · M1

SCR-02 must show the canonical origin and RP ID, and prefill an editable device name from --name or the platform, such as "iPhone · Safari".

- [ ] Names have 1–40 characters, without control, bidi or zero-width characters. On a wrong host or insecure context, SCR-04 shows and the secret is never sent.

Traces: DEC-09, DEC-13; SCR-02, SCR-04; JRN-01; CG-06.

**ENROLL-04 — Create the passkey** · Must · M1

The Console must create a discoverable passkey with UV required and attestation 'none' (enrollment: POST /api/v1/enrollments/redeem/options, POST /api/v1/enrollments/redeem).

- [ ] A credential without UV is refused: "Your device did not verify you. Turn on a passcode or use a security key."
- [ ] A FIDO2 (Fast Identity Online) security key over USB (Universal Serial Bus) or NFC (near-field communication) enrolls in every supported browser (OQ-04).

Traces: DEC-11, DEC-14; SCR-02; JRN-08; S4, P26.

**ENROLL-05 — SAS check on the terminal** · Must · M1

The CLI must show the device name as untrusted text, plus platform, source address, credential fingerprint, passkey type and SAS. Only y confirms (loopback-only: POST /api/v1/enrollments/{id}/confirm).

- [ ] Any other answer, Ctrl+C, a closed terminal or the 5-minute limit refuses (loopback-only: POST /api/v1/enrollments/{id}/refuse) and emits security.alert (enrollment_failed). Control and bidi characters print as visible escapes.

Traces: DEC-12, DEC-27; JRN-01; S5, S6, T5.

**ENROLL-06 — Finish on the device** · Must · M1

SCR-02 must show the SAS with "Check that the hub terminal shows the same code and type y there", a countdown and the outcome (enrollment: GET /api/v1/enrollments/redeem/status, polled every 2 s).

- [ ] Only the redeeming browser can poll, and confirmation sets the cookies. On refusal: "The hub refused this device. Nothing was saved. You can delete the unused passkey in your password settings."

Traces: DEC-13; SCR-02, SCR-03; JRN-01.

**ENROLL-07 — Zero-passkey rule** · Must · M1

With no passkey enrolled on a non-loopback bind, the hub must answer only the static shell, GET /api/v1/meta and the enrollment-redeem endpoints. All else gets 401 unauthenticated.

- [ ] SCR-01 then says "No device is enrolled yet. On the hub host, run anyagent ui enroll."

Traces: DEC-08, DEC-12; SCR-01; S1, S5.

**ENROLL-08 — Passkey sign-in** · Must · M1

The Console must sign in with a discoverable passkey and UV, without a user name, and with a new session id each time (public: POST /api/v1/auth/login/options, POST /api/v1/auth/login).

- [ ] An assertion without UV gets 401. A pre-sign-in session id is never valid after it.
- [ ] The 11th options request in a minute from one address gets 429 with Retry-After.

Traces: DEC-11, DEC-12; SCR-01; S4, S7, S17, T6; OQ-06.

**ENROLL-09 — Session timeouts** · Must · M1

The hub must end a session after UI_SESSION_IDLE_MIN idle minutes (default 15, range 5–60) and after UI_SESSION_MAX_HOURS (default 8, range 1–24).

- [ ] Only operator-caused requests count as activity, not the Server-Sent Events (SSE) stream or heartbeats. An out-of-range value stops the hub at startup.

Traces: DEC-12, DEC-38; SCR-01; S7, T6.

**ENROLL-10 — Expiry warning** · Must · M1

On session.expiring, SCR-05 must show "Session ends in 2 min" with "Stay signed in", which signs in again and keeps the screen (public: POST /api/v1/auth/login).

- [ ] The warning is assertive for screen readers. A decision started before re-sign-in needs a new confirmation.

Traces: DEC-20, DEC-30; SCR-05; S7.

**ENROLL-11 — Passkey ceremonies on SCR-06** · Must · M1

The Console must run every session+uv and step-up action through SCR-06. It gets a challenge (session: POST /api/v1/auth/confirm/options), runs the passkey prompt and sends the assertion in the AnyAgent-Confirm header.

- [ ] A replayed assertion, one older than 2 minutes, or one for another target changes nothing.
- [ ] A missing header gets 428 confirm_required. Each step-up rotates the session id.

Traces: DEC-12, DEC-19; SCR-06; S14, S15, T16.

**ENROLL-12 — Add a device from a device** · Must · M3

SCR-27 must create an enrollment (step-up: POST /api/v1/enrollments; CLI-26), watch it (session: GET /api/v1/enrollments/pending), and confirm it (step-up: POST /api/v1/enrollments/{id}/confirm) or refuse it (session: POST /api/v1/enrollments/{id}/refuse).

- [ ] Before the step-up, SCR-27 shows the new device's name, user agent, source address and SAS. The step-up is bound to the credential fingerprint.

Traces: DEC-12, DEC-13; SCR-27; S6, S14, T5.

**ENROLL-13 — Recover with ui reset** · Must · M1

The CLI must provide `anyagent ui reset` (CLI-29; loopback-only: POST /api/v1/ui/reset). It removes every Console passkey, device, session and push subscription.

- [ ] It works with the hub running or stopped, shows counts and asks y/N. Open streams close within 1 s.

Traces: DEC-07, DEC-11, DEC-13; JRN-07; S5, S19.

**ENROLL-14 — Change the origin** · Must · M1

The CLI must provide `anyagent ui set-origin <https-url|loopback>` (CLI-29; loopback-only: POST /api/v1/ui/set-origin). It records the origin in hub_state, removes all Console credentials, sessions and push subscriptions, and logs 'origin.changed'.

- [ ] It refuses plain http other than localhost, and any IP (Internet Protocol) address host.
- [ ] Proposal (OQ-35): a changed UI_PUBLIC_URL with passkeys and no set-origin stops the hub (ACCESS-08).

Traces: DEC-09, DEC-32; SCR-04; JRN-16; CG-06, CG-15; OQ-35.

**ENROLL-15 — Sign-in errors in plain words** · Must · M1

The Console must explain each failure below in one sentence with one next step, and show no hub data. The offline step comes from the Console's own host name, so nothing is stored (DEC-29). Phones also get "Or use SSH from your phone (JRN-09)."

- [ ] Each row is an automated test on Safari, Chrome and Firefox.

Traces: DEC-09, DEC-11, DEC-14, DEC-29; OWN-03; SCR-01, SCR-04; JRN-08, JRN-09; P23, P24, T4.

| Condition | The operator sees | Next step |
|---|---|---|
| Not the canonical host (127.0.0.1) | SCR-04: "This hub's Console is at <canonical URL>." | Open the link |
| Plain http, not localhost | SCR-04: "Passkeys need HTTPS on a host name." | `anyagent ui doctor` |
| No WebAuthn | SCR-04: "This browser cannot use passkeys." | A DEC-39 browser |
| No passkey used (cancel looks the same) | SCR-01: "No passkey was used. New device? Enroll it on the hub host." | Retry or enroll |
| No built-in authenticator (Firefox on Linux) | SCR-01: "Use a security key on this computer." | Key or CLI (DEC-14) |
| Hub unreachable, ts.net origin (mode C) | SCR-04: "Offline — cannot reach your hub." | "Connect Tailscale on this device, then try again." |
| Hub unreachable, other https origin (D, E) | Same | "Join the network your hub is on, then try again." |
| Hub unreachable on localhost (A, B, F) | Same | "Start the hub or your SSH tunnel, then try again." |

### 4.3 Devices, sessions and passkeys

**DEV-01 — Separate records** · Must · M1

The hub must store passkeys, devices and sessions separately. A device gets its id at enrollment or first sign-in, in an HttpOnly __Host-device cookie.

- [ ] One synced passkey used on an iPhone and a Mac gives two devices. Revoking a device keeps its passkey.

Traces: DEC-13; SCR-24, SCR-26; CG-05, S7.

**DEV-02 — Devices and sessions list** · Must · M1

SCR-23 must show this device's label, passkey badge and session expiry (session: GET /api/v1/session). SCR-24 must list each device with label, "This device" marker, platform, passkey badge, last seen and push state. Each device lists its sessions with address, user agent, last active and expiry (session: GET /api/v1/devices, GET /api/v1/sessions; CLI-27).

- [ ] The CLI and SCR-24 show the same records. Labels and user agents render as plain text.

Traces: DEC-13, DEC-27; SCR-23, SCR-24; JRN-07; S7.

**DEV-03 — Passkey badges** · Must · M1

SCR-26 must list passkeys (session: GET /api/v1/passkeys; CLI-28). SCR-25 and SCR-26 show 'Synced passkey' when the backup-eligible (BE) flag is set, else 'Device-bound key'. A local table keyed by AAGUID (Authenticator Attestation Globally Unique Identifier) names the authenticator.

- [ ] No FIDO metadata is fetched; an unknown AAGUID shows "Unknown authenticator".

Traces: DEC-11, DEC-13; SCR-25, SCR-26; CG-05, S21.

**DEV-04 — New-device alert** · Must · M1

On a sign-in from an unknown device, the hub must create the device and emit security.alert (new_device). Every security.alert also writes an operator_audit entry with actor_kind system. SCR-23 lists the 10 newest new_device, rate_limited and enrollment_failed entries (session: GET /api/v1/audit/operator with a kind filter; CLI-17).

- [ ] A new_device row shows label, platform, address and time, with "Not you? Revoke". The SSE payload holds no name or address.
- [ ] A platform match with an existing device adds "If you just added the Console to your Home Screen, this may be you." (OQ-28).
- [ ] The Security tab dot (NAV-01) lives in memory only: security.alert sets it, and opening SCR-23 clears it. A stored "seen" state waits for OQ-34.

Traces: DEC-13, DEC-24, DEC-29; SCR-23; JRN-01, JRN-07; T22; OQ-28, OQ-34.

**DEV-05 — Revoke a device** · Must · M1

SCR-25 must show one device (session: GET /api/v1/devices/{id}) and revoke it (step-up: POST /api/v1/devices/{id}/revoke; CLI-27). This ends its sessions and streams, deletes its push subscription and blocks its device id. SCR-06 adds "This device can sign in again with its passkey. Remove the passkey to stop that." and links to SCR-26.

- [ ] Its next request gets 401 with Clear-Site-Data, and SCR-01 says "This device was revoked."
- [ ] A later sign-in with that passkey and cleared site data creates a new device and a new_device alert.

Traces: DEC-12, DEC-13, DEC-29; SCR-06, SCR-25, SCR-26; JRN-07; S19, T22.

**DEV-06 — Remove a passkey** · Must · M1

SCR-26 must remove a passkey and end every session created with it (step-up: DELETE /api/v1/passkeys/{id}; CLI-28).

- [ ] For a synced passkey, SCR-06 warns that every device that syncs it loses it.
- [ ] The Console refuses to remove the last passkey that can sign in and points to `anyagent ui reset`.

Traces: DEC-12, DEC-13; SCR-26; JRN-07; CG-05, S19.

**DEV-07 — End sessions and sign out** · Must · M1

The Console must end its own session with Confirm (session: POST /api/v1/auth/logout; CLI-27). It must end another device's session (session+uv: DELETE /api/v1/sessions/{id}) and all other sessions (session+uv: POST /api/v1/sessions/end-others).

- [ ] Sign-out sends Clear-Site-Data, so Back shows no hub data. "End all other sessions" leaves only the current one.

Traces: DEC-12, DEC-29; SCR-23, SCR-24; S7, S28.

**DEV-08 — Streams close within 1 s** · Must · M1

The hub must close every affected SSE stream within 1 s of a device revoke, session end, passkey removal, `ui reset`, `ui set-origin` or panic, from any surface.

- [ ] A continuous integration (CI) test revokes from the CLI and the Console and measures 1 s or less, with session.revoked sent first.

Traces: DEC-13, DEC-37; SCR-05; JRN-07; S19.

**DEV-09 — Device-bound policy** · Must · M3

The hub must support UI_REQUIRE_DEVICE_BOUND = off (default), admin or all. With admin, these step-ups need a credential that is not backup-eligible: create or revoke a token, edit the policy or context, add or revoke a device, remove a passkey, and resume. With all, sign-in needs one too.

- [ ] With admin, a synced passkey cannot remove a device-bound passkey, revoke a device or resume. It gets "This action needs a device-bound key, such as a security key."
- [ ] With admin and no device-bound key, `ui doctor` warns; with all, it fails. CLI-27 and CLI-28 still work on the hub host.

Traces: DEC-12, DEC-13, DEC-38; SCR-23; CG-05, RISK-12; OQ-20.

**DEV-10 — Rename devices and passkeys** · Should · M3

The Console should rename a device (session: PATCH /api/v1/devices/{id}) or a passkey (session: PATCH /api/v1/passkeys/{id}) with Confirm. The CLI has no rename yet (OQ-33).

- [ ] Labels follow the ENROLL-03 rules, and each rename is in the operator log.

Traces: DEC-12; SCR-25, SCR-26; OQ-33.

### 4.4 Remote access

Today both listeners bind every interface (V16). docs/NETWORKING.md:30 calls TLS (Transport Layer Security) "Not strictly required on your own LAN" (local area network). Passkeys and push need a secure context, which a phone on a LAN address lacks (P23).

| Mode | Name shown | Phones | With AIRGAP=1 | Label |
|---|---|---|---|---|
| A | This computer | No | Works | None |
| B | SSH tunnel | Not supported | Works over a LAN | Preview (guide only) |
| C | Tailnet | Yes, the default (OWN-03) | No: needs Tailscale and Let's Encrypt | Preview |
| D | Own domain | Over LAN or VPN (virtual private network) | No: certificates need internet | Preview |
| E | Private network, own certificate authority (CA) | Only after SPK-03 | Works | Preview |
| F | Docker | Through C or D on the host | Works on loopback | As the host mode |

Public internet exposure is never documented and is unsupported (DEC-10).

**ACCESS-01 — Modes in product words** · Must · M1

The Console, `ui doctor` and the startup log must name the mode as in the table. UI_CONTAINER_MODE=1 is F, UI_TLS_CERT is E, a .ts.net UI_PUBLIC_URL is C, another https one is D, and none is A.

- [ ] An SSH tunnel looks like A to the hub, so it shows "This computer".

Traces: DEC-10, DEC-33; SCR-34, SCR-42; CG-04, UC-03.

**ACCESS-02 — One canonical origin** · Must · M1

The hub must serve the Console and its application programming interface (API) only on the canonical origin. Other hosts get the static SCR-04 page, with a link and no API.

- [ ] With origin `http://localhost:3030`, 127.0.0.1:3030 shows SCR-04 and /api/v1 returns 403. A proxied loopback request without a session is refused.

Traces: DEC-09; SCR-04; CG-06, S11, T13, V10; OQ-12.

**ACCESS-03 — ui doctor and Diagnostics** · Must · M1

The CLI must provide `anyagent ui doctor` (CLI-30), and SCR-42 must show the same checks (session: GET /api/v1/diagnostics). Each check is pass, warn or fail, with a one-line fix.

- [ ] The checks include AUTO_APPROVE_LOOPBACK and a worker that runs as the hub's operating system (OS) user.
- [ ] It runs with the hub stopped, exits 0, 1 or 2 for pass, warn or fail, and reports no secret.

Traces: DEC-07, DEC-28, DEC-34; SCR-42; JRN-10, JRN-11.

**ACCESS-04 — The tailscale serve recipe** · Must · M1

The docs must make `tailscale serve` the phone default: HTTPS (encrypted HTTP) on `https://<machine>.<tailnet>.ts.net`, proxied to `http://127.0.0.1:<UI_PORT>`. UI_PUBLIC_URL is that name, and TRUSTED_PROXIES follows SPK-05 (OQ-05).

- [ ] They warn that the names enter public Certificate Transparency (CT) logs, suggest a neutral name such as hub-01, and call `tailscale funnel` unsupported.
- [ ] They disclose the coordination server, the free plan's limits and the one-VPN limit on iOS (P24), and do not recommend Cloudflare Tunnel (P25).

Traces: DEC-10, OWN-03; JRN-01; E37, P24, P25, T13.

**ACCESS-05 — SSH tunnel for desktops** · Must · M1

When UI_PUBLIC_URL is unset, the docs must give `ssh -L <UI_PORT>:localhost:<UI_PORT> <user>@<hub>` for desktops, labeled Preview and not for phones.

- [ ] They say the local port must equal UI_PORT, because the origin includes the port.

Traces: DEC-09, DEC-10; JRN-09, JRN-10; ALT-01.

**ACCESS-06 — Private-CA guidance after SPK-03** · Must · M1

The docs must present mode E (UI_TLS_CERT and UI_TLS_KEY on a name such as hub.home.arpa) as supported only after SPK-03 passes. Until then it is "advanced, untested on phones" (OQ-03).

- [ ] `ui doctor` warns 30 days before the certificate expires.

Traces: DEC-10, DEC-33; JRN-10; CG-04, P23.

**ACCESS-07 — Container mode** · Must · M1

The hub must accept UI_CONTAINER_MODE=1 only with UI_PUBLIC_URL `http://localhost:3030` or an https origin from a proxy on the Docker host. The compose file must publish `127.0.0.1:3030:3030` and give the hub network a fixed subnet. A host-side proxy reaches the container from that subnet's gateway, not 127.0.0.1, so the example sets TRUSTED_PROXIES to the gateway.

- [ ] On the Docker host, `ui doctor` fails if 3030 is published beyond loopback. It warns when an https UI_PUBLIC_URL in container mode has no TRUSTED_PROXIES.
- [ ] Through `tailscale serve` on the Docker host, rate limits and the operator log see the client's tailnet address, not the gateway. SPK-05 must cover this case (OQ-05).

Traces: DEC-08, DEC-28; JRN-11; CG-07, V16.

**ACCESS-08 — Startup refusals in plain words** · Must · M1

For each unsafe setting below, the hub must refuse to start with one message that names the problem and the fix, on stderr and in the journal.

- [ ] Each row has a test of exit code and message, and `ui doctor` repeats it while the hub is stopped.

Traces: DEC-08, DEC-09, DEC-38; S1, S2, T4.

| Condition | Message |
|---|---|
| Non-loopback UI_BIND without TLS, TRUSTED_PROXIES or container mode | "The Console cannot listen on <address> without HTTPS. Set TLS or a proxy, or bind 127.0.0.1." |
| UI_PUBLIC_URL is plain http and not localhost | "UI_PUBLIC_URL must use https." |
| UI_PUBLIC_URL host is an IP address | "Passkeys need a host name, not an IP address." |
| Certificate or key unreadable | "Cannot load the Console certificate: <reason>." |
| UI_PUBLIC_URL changed while passkeys exist (proposal, OQ-35) | "The Console origin changed. Run anyagent ui set-origin <url>." |

**ACCESS-09 — Preview label** · Must · M1

Until the independent review, modes C, D and E must show "Preview: remote access has not had an independent security review yet" at startup, on SCR-01, SCR-34 and SCR-42, and in `ui doctor`. The hub cannot detect mode B (ACCESS-01), so the tunnel guide and a `ui doctor` note carry its label. This is the one gap against DEC-33.

- [ ] Modes A and F on loopback show no runtime Preview label.

Traces: DEC-10, DEC-33; OWN-06; SCR-01, SCR-34, SCR-42; M10, T1.

**ACCESS-10 — Never a silent downgrade** · Must · M1

The hub and Console must never fall back to plain http on a non-loopback name, to a password or PIN-only (personal identification number) login, or to trust based on a source address.

- [ ] Tests show that no route accepts a request because it came from 127.0.0.1 or a LAN range.

Traces: DEC-09, DEC-11; S4, S11, T13, V10.

### 4.5 Hub status and connect

Today the only headless status is /health counts and /metrics (V1). AIRGAP=1 in hub/.env is silently ignored (V18).

**HOME-01 — Status card with plain reasons** · Must · M1

SCR-34 must show "Healthy" or the issues below by severity, each with a next step (session: GET /api/v1/status; CLI-05). Below the card are the hub facts, such as whether MCP (Model Context Protocol), A2A (Agent2Agent) and Telegram are on.

- [ ] The card updates within 2 s of an SSE event, and `anyagent status` lists the same issues. Secrets show only as "set" or "not set".

Traces: DEC-20, DEC-38; SCR-34; S30.

| Issue | Next step shown |
|---|---|
| Hub paused | "New tasks wait. Resume in the Console (M2) or with anyagent resume." |
| AIRGAP not in effect | "Run anyagent ui doctor on the hub host." |
| No worker online | "Open Fleet." |
| Console update ready | "Reload." |
| HUB_PUBLIC_WS_URL not set | "Set it in hub/.env, then restart." |
| AUTO_APPROVE_LOOPBACK on | "Remove it after the first pairing (CORE-12)." |

**HOME-02 — AIRGAP indicator** · Must · M1

SCR-34 and SCR-42 must show the AIRGAP self-test as "On, in effect", "Off" or "Set but not in effect". They say that AIRGAP blocks only outbound TCP (Transmission Control Protocol) connections from the hub process, not from workers, child processes, DNS (Domain Name System) lookups or the browser.

- [ ] After CORE-19, AIRGAP=1 in hub/.env shows "On, in effect".

Traces: DEC-10, DEC-34; SCR-34, SCR-42; JRN-10; UC-03, V18.

**HOME-03 — Paused banner** · Must · M1

While the hub is paused, every screen must show "Hub paused" (SCR-05), and SCR-34 must show who paused it and when.

- [ ] In M1 the banner follows GET /api/v1/status on load and resync. From M2, hub.paused and hub.resumed update it within 2 s.

Traces: DEC-37; SCR-05, SCR-34.

**HOME-04 — Connect a client** · Must · M1

SCR-35 must show the MCP web address (URL), how authentication works, client snippets with a <token> placeholder, the A2A Agent Card URL when on, and how to create a token (session: GET /api/v1/connect-info; CLI-16). Snippets cover Claude Code, Cursor and generic clients.

- [ ] No response or snippet holds MCP_TOKEN, a scoped token or WS_SECRET (canary test).
- [ ] With no token, it says the MCP server is off. Today starting it needs a restart (hub/src/index.ts:67-83).

Traces: DEC-06, DEC-38; SCR-35; JRN-12; S30, T3.

**HOME-05 — Derived MCP URL warning** · Should · M1

When MCP_PUBLIC_URL is unset, SCR-35 should label the derived loopback URL "Works only on the hub host" and say how to set MCP_PUBLIC_URL.

- [ ] Every snippet carries the label while the setting is unset.

Traces: DEC-38; SCR-35.

### 4.6 Fleet

Today nodes stores no last-seen time, address or version (hub/src/db.ts:54-62, 85-86). Health events reach only events.log and the hub terminal (hub/src/events.ts:17-32). Revoke leaves the worker's socket open and authenticated (V8).

**FLEET-01 — Workers list** · Must · M1

SCR-18 must list workers with name and alias as untrusted text, online state as glyph plus word, last seen, agent count and current task (session: GET /api/v1/workers; CLI-12).

- [ ] Online workers come first. The empty state shows `anyagent pair` (CLI-09) in M1 and Add worker (SCR-22) in M2.

Traces: DEC-27; SCR-18; JRN-04; S13.

**FLEET-02 — Worker detail** · Must · M1

SCR-20 must show name, alias and description in a provenance frame, node_id, key fingerprint, paired at, last seen, last address, version, agents, queue and health (session: GET /api/v1/workers/{nodeId}; CLI-12).

- [ ] The fingerprint grouping matches SCR-11 and the worker's output. A worker without a version shows "Unknown (older worker)".

Traces: DEC-21, DEC-27; SCR-20; JRN-04; S16.

**FLEET-03 — Record last seen, address and version** · Must · Phase 0

The hub must store key_fingerprint, last_seen_at, last_remote_addr and worker_version on nodes.

- [ ] last_seen_at is written at most once per 60 s per node and at disconnect. Forwarded-for counts only from TRUSTED_PROXIES.

Traces: DEC-21; SCR-20; V8, V9.

**FLEET-04 — Agents list** · Must · M1

SCR-19 must group agents by worker, each with name@alias, capabilities and a chip: trusted, normal, quarantined or offline (session: GET /api/v1/agents; CLI-11).

- [ ] Filters combine. Quarantined agents show here, though MCP, routing, Telegram and the CLI hide them (hub/src/declare.ts:11-13).

Traces: DEC-16; SCR-19; JRN-03.

**FLEET-05 — Agent detail** · Must · M1

SCR-21 must show the description in a provenance frame, capabilities, binary and args, context-aware flag, definition hash, approval and trust history, effective rule and last 10 tasks (session: GET /api/v1/agents/{agentRef}; CLI-11).

- [ ] The rule reads like "Source mcp: routed · this agent: ask" and matches CLI-15.

Traces: DEC-16, DEC-19; SCR-21; JRN-03.

**FLEET-06 — Health events** · Must · M1

SCR-20 must show the last 20 health events from hub_events: authentication failure, heartbeat miss, flapping, offline and online. Fleet lists must mark flapping workers.

- [ ] worker.health updates within 2 s. Flapping stays 3 reconnects in 10 minutes (hub/src/events.ts:61-62).

Traces: DEC-24; SCR-20; V12.

**FLEET-07 — Queue view** · Must · M1

SCR-20 must show the node's running and queued tasks in dispatch order, each with source chip, agent, age and intent clipped to 200 characters, linking to SCR-15.

- [ ] While the hub is paused, queued rows say "Waiting: hub paused".

Traces: DEC-23, DEC-27, DEC-37; SCR-15, SCR-20.

**FLEET-08 — Revoke a worker** · Must · M2

The Console must revoke a worker from SCR-18, SCR-20 and SCR-12 (session+uv: POST /api/v1/workers/{nodeId}/revoke; CLI-12). SCR-06 says "Revoke worker laptop? Disconnects now. Running tasks fail."

- [ ] Within 1 s the socket closes with 4403 'Revoked', the node's tasks end as CORE-11 sets, and worker.revoked reaches every open Console.

Traces: DEC-12; SCR-06, SCR-18, SCR-20; JRN-03; S19, T22, V8.

**FLEET-09 — A revoked worker stops reconnecting** · Should · Phase 0

The SDK (software development kit) should stop reconnecting after close code 4403 and say "This worker was revoked. Pair again with a new code." Today it retries every 5 s after any close except 4401 (sdk/src/worker.ts:312-336).

- [ ] After 4403 the worker makes no more connection attempts.

Traces: DEC-21; V8.

**FLEET-10 — Live updates and stale data** · Must · M1

Fleet screens must update from worker and agent events without a reload, refetch on resync.required, and say when data is not live.

- [ ] A change shows within 2 s. When the stream drops, the list stays with "Not live — last updated 10:42".

Traces: DEC-20, DEC-29; SCR-05, SCR-18, SCR-20.

### 4.7 Pairing

Today a worker cannot pair without WS_SECRET when it is set, and Telegram /pair posts the secret (V12). Requests live only in memory, and the code is deleted before a decision (V9). A headless hub without BOT_TOKEN leaves a remote request hanging silently, its code consumed (V1). AUTO_APPROVE_LOOPBACK trusts the raw peer address (V10). No code computes a key fingerprint. CORE-05, CORE-06 and CORE-12 fix this in Phase 0.

One model holds on every surface. A socket close or a hub restart marks a pending request abandoned (CORE-05). The pair code stays valid until it expires, and the worker's reconnect creates a new request.

**PAIR-01 — Generate a pair code** · Must · M2

SCR-22 must create a pair code (session+uv: POST /api/v1/pair-codes; CLI-09) and show it once, grouped, with a 10-minute countdown and an optional label.

- [ ] The response is no-store, and the hub keeps only its SHA-256. The 11th code in an hour gets 429 with Retry-After.

Traces: DEC-12, DEC-21; SCR-22; JRN-04; CG-02, S17; OQ-21.

**PAIR-02 — A worker command that works** · Must · M2

SCR-22 must show `anyagent worker --hub <HUB_PUBLIC_WS_URL> --pair <pair-code>` with Copy, Share and a QR code. When HUB_PUBLIC_WS_URL is unset, it shows <hub-ws-url> and how to set it.

- [ ] No command, QR code or response contains WS_SECRET (canary test).
- [ ] For ws:// to a non-loopback host, it warns that the secret travels unencrypted and suggests wss://.

Traces: DEC-21; SCR-22; JRN-04; CG-02, UC-05, V12.

**PAIR-03 — Live status and cancel** · Must · M2

SCR-22 must show "Waiting for the worker…", then "Request received", which opens SCR-11. Cancel code uses Confirm (session: DELETE /api/v1/pair-codes/{id}); no CLI command exists yet (OQ-33).

- [ ] pairing.requested opens SCR-11 within 2 s. A canceled code gets "Invalid or expired pairing code".

Traces: DEC-12; SCR-11, SCR-22; JRN-04; MET-11; OQ-33.

**PAIR-04 — The pairing request sheet** · Must · M1

SCR-11 must show the declared name and description labeled "declared by the worker", the key fingerprint in large grouped monospace, the source address (forwarded-for from trusted proxies only), redeemed time, code label and expiry (session: GET /api/v1/pairings/{id}; CLI-08).

- [ ] It says "Compare with the fingerprint printed on the new machine". In M1 the footer gives `anyagent pairings approve <id>`.
- [ ] SCR-11 and CLI-08 show the same fingerprint string as the worker.

Traces: DEC-21, DEC-27; SCR-11; JRN-04; S16, T5, V9.

**PAIR-05 — The worker prints its fingerprint** · Must · Phase 0

The worker must print its key fingerprint, grouped like every hub surface, each time it sends a pairing request.

- [ ] The hub terminal, the TG-09 message and the hub event show the worker's string. PAIR-04 and FLEET-02 check later surfaces.

Traces: DEC-21; S16, T5.

**PAIR-06 — One key across retries** · Must · Phase 0

The SDK must keep one key pair per pairing attempt across reconnects. Today each connection makes a new key (sdk/src/worker.ts:179-182), so every hub restart shows a new fingerprint. That teaches operators to ignore it (S16).

- [ ] After a hub restart, the worker resends the same public key, and the new request shows the same fingerprint.

Traces: DEC-21; JRN-04, JRN-16; S16.

**PAIR-07 — Approve a pairing** · Must · M2

SCR-11 must approve with step-up bound to the request id and key fingerprint (step-up: POST /api/v1/pairings/{id}/approve; CLI-08).

- [ ] The worker shows online on SCR-18 within 2 s. A changed fingerprint returns 409 stale_decision.
- [ ] If the worker left first, no node is created, and the sheet says the code still works until it expires.

Traces: DEC-12, DEC-19, DEC-21; OWN-07; SCR-11; JRN-04; S14, T17, V9.

**PAIR-08 — Reject a pairing** · Must · M2

SCR-11 and the Inbox swipe must reject (session+uv: POST /api/v1/pairings/{id}/reject; CLI-08), with the summary on SCR-06. DEC-12 chose session+uv over S14's step-up because rejecting reduces access (S28).

- [ ] The worker gets "Rejected by admin" and the code is used up. A swipe alone never rejects.

Traces: DEC-12; SCR-06, SCR-09, SCR-11; S14, S28.

**PAIR-09 — Abandoned and expired requests** · Must · M1

The Console must list pending and recent requests (session: GET /api/v1/pairings; CLI-08) with each pairing.resolved outcome: abandoned, expired, approved or rejected. Actor and time follow CNT-11, such as "Rejected by iPhone in the Console at 10:49".

- [ ] An open SCR-11 switches to "Abandoned — the worker disconnected at 10:47. The code still works until 10:52." with actions disabled.
- [ ] A hub restart marks pending requests abandoned and loses or burns no pair code (MET-12). The reconnect yields a new request. A late redemption is OQ-36.

Traces: DEC-21; SCR-09, SCR-11; JRN-04, JRN-16; V1, V9; OQ-36.

**PAIR-10 — Visible loopback auto-approval** · Must · M1

The Console and `ui doctor` must show whether AUTO_APPROVE_LOOPBACK is set and whether CORE-12 turned it off. They mark each node it approved "Auto-approved (loopback)".

- [ ] The docs say that same-host relays to the worker port, such as `ssh -L` or socat, look like loopback.

Traces: DEC-28; SCR-20, SCR-34; T13, V10.

**PAIR-11 — No WS_SECRET on any surface** · Must · Phase 0

The hub must keep WS_SECRET out of every Telegram message, log, hub event and operator-log entry, and later out of every Console response and QR code. It travels only in pair_result on the worker's socket.

- [ ] After the full suite, a canary WS_SECRET appears in no MCP or A2A response, log or Telegram message. PAIR-02 and HOME-04 extend the canary to the Console. Older workers can still pass --secret.

Traces: DEC-21, DEC-25; CG-02, V11, V12; OQ-10.

### 4.8 Agent review and trust

Today a changed definition (five hashed fields) is quarantined until review, under AGENT_REVIEW changes, all or off (hub/src/declare.ts:7-15, 47). The change also ends trust (hub/src/db.ts:428). Approval takes whatever definition is current (hub/src/db.ts:451-458; T17). Trust is set only while approving a task (hub/src/manager.ts:315-316). No code untrusts an agent or rejects one definition.

**REVIEW-01 — Review list** · Must · M1

The Console must list held definitions in the Inbox Reviews filter and the Fleet banner, each with agent@node, reason ("changed: args" or "new"), worker and time held (session: GET /api/v1/reviews; CLI-10).

- [ ] review.requested adds a row and review.resolved removes it within 2 s.

Traces: DEC-27; SCR-09, SCR-18; JRN-03; MET-10.

**REVIEW-02 — Diff with text markers** · Must · M1

SCR-12 must show binary, args, description, capabilities and context-aware with "− old", "+ new" and "changed" markers, plus the definition hash and worker key fingerprint (session: GET /api/v1/reviews/{agentRef}; CLI-10).

- [ ] Values are never truncated or color-only, sit in a frame labeled "declared by worker <alias>", and reload with a banner if the definition changes.

Traces: DEC-19, DEC-27, DEC-30; SCR-12; JRN-03; S16, T17.

**REVIEW-03 — Approve a definition** · Must · M2

SCR-12 must approve with step-up bound to agent@node and definition_hash (step-up: POST /api/v1/reviews/{agentRef}/approve; CLI-10).

- [ ] A re-declare after display returns 409 stale_decision with the new diff (MET-05). The approved agent stays untrusted.

Traces: DEC-12, DEC-19; OWN-07; SCR-12; JRN-03; S15, T17.

**REVIEW-04 — Reject one definition** · Must · M2

SCR-12 must reject the shown definition with Confirm (session: POST /api/v1/reviews/{agentRef}/reject; CLI-10), using the CORE-17 service operation.

- [ ] The agent stays hidden, and the same hash is not announced again. A new hash opens a new review.

Traces: DEC-12; SCR-12; JRN-03.

**REVIEW-05 — Trust agent@node** · Must · M2

SCR-21 must trust with step-up bound to definition_hash (step-up: POST /api/v1/agents/{agentRef}/trust; CLI-11). SCR-06 says that tasks from every source will then run without asking.

- [ ] A changed definition after display returns 409 stale_decision.

Traces: DEC-12, DEC-16, DEC-19; OWN-07; SCR-06, SCR-21; S14, S15.

**REVIEW-06 — Untrust** · Must · M2

SCR-21 and SCR-36 must untrust with Confirm (session: POST /api/v1/agents/{agentRef}/untrust; CLI-11), using the CORE-17 service operation.

- [ ] The next task for that agent@node follows the source policy again.

Traces: DEC-12, DEC-16; SCR-21, SCR-36; S28.

**REVIEW-07 — Trust ends on a definition change** · Must · M1

The hub must keep ending trust when a definition changes. SCR-12 must say "Approving does not restore trust. claude@laptop will ask again until you trust it."

- [ ] Under AGENT_REVIEW=off, a changed definition is approved automatically and still loses trust (hub/src/declare.ts:98-100). SCR-21 says so.

Traces: DEC-16; SCR-12, SCR-21; T17.

**REVIEW-08 — Per-agent 'ask' override** · Must · M3

SCR-21 must set or clear the 'ask' override after a preview such as "Every task for claude@laptop will need approval" (step-up: PUT /api/v1/policy; CLI-15). Which wins over trust is OQ-37.

- [ ] A policy changed since display returns 409 stale_decision.

Traces: DEC-12, DEC-16; SCR-21, SCR-36; S25, T26; OQ-37.

**REVIEW-09 — AGENT_REVIEW shown read-only** · Must · M1

SCR-12, SCR-19 and SCR-36 must explain the AGENT_REVIEW mode and say "Change it in hub/.env, then restart." Today the hub terminal shows it only when nothing waits (hub/src/cli.ts:592-594).

- [ ] With off, they warn "Changed definitions are approved automatically."

Traces: DEC-38; SCR-12, SCR-36.

### 4.9 Parity table

Each requirement names the endpoint. "Today" marks an existing Telegram command or button; a dash means none. Telegram has /status, /workers and /agents today; TG-04 and TG-09 add review and pairing detail. Under TG-18, Telegram refuses pairing, review and trust decisions (OWN-07).

| Action | Requirement | Auth level | CLI | Telegram |
|---|---|---|---|---|
| Enroll on the hub host | ENROLL-01 | loopback-only | CLI-26 | — |
| Add a device from a device | ENROLL-12 | step-up | CLI-26 | — |
| Sign in | ENROLL-08 | public | — | — |
| Sign out | DEV-07 | session, Confirm | CLI-27 | — |
| End other sessions | DEV-07 | session+uv | CLI-27 | — |
| Revoke a device | DEV-05 | step-up | CLI-27 | — |
| Remove a passkey | DEV-06 | step-up | CLI-28 | — |
| Rename a device or passkey | DEV-10 | session, Confirm | — | — |
| Reset access, change origin | ENROLL-13, ENROLL-14 | loopback-only | CLI-29 | — |
| Revoke a worker | FLEET-08 | session+uv | CLI-12 | /revoke today; TG-13 |
| Generate a pair code | PAIR-01 | session+uv | CLI-09 | /pair today; TG-07 |
| Cancel a pair code | PAIR-03 | session, Confirm | — | — |
| Approve a pairing | PAIR-07 | step-up | CLI-08 | Today; TG-03, TG-18 |
| Reject a pairing | PAIR-08 | session+uv | CLI-08 | Today |
| Approve a definition | REVIEW-03 | step-up | CLI-10 | Today; TG-03, TG-18 |
| Reject a definition | REVIEW-04 | session, Confirm | CLI-10 | TG-12 |
| Trust | REVIEW-05 | step-up | CLI-11 | TG-03, TG-18 |
| Untrust | REVIEW-06 | session, Confirm | CLI-11 | TG-12 |
| 'ask' override | REVIEW-08 | step-up | CLI-15 | — |

### 4.10 Open questions

This section depends on OQ-03, OQ-04, OQ-05, OQ-06, OQ-10, OQ-12, OQ-20, OQ-21 and OQ-28. It raised OQ-33, OQ-34, OQ-35, OQ-36 and OQ-37. DEV-04 proposes an answer to OQ-34.

## 5. Functional requirements B: inbox, tasks, notifications, governance, Telegram and CLI

### 5.1 In short

> - **One Inbox for every decision.** Task approvals from every source, pairing requests and agent reviews sit in one list, ordered by time left. M1 shows them read-only, with the command-line interface (CLI) command to use. M2 adds decisions at the DEC-12 auth levels.
> - **One task list with output.** Tasks from every source appear together, with a timeline and the output tail. Cancel waits for a confirmed exit.
> - **Notifications are optional and content-free.** A tap only opens the item.
> - **Governance stays narrow.** Tokens are shown once, audit is searchable, and policy and context edits need step-up. Pause and panic stop work fast.
> - **Telegram and the headless CLI keep pace.** TG-01..TG-21 fix Telegram without taking anything away. CLI-01..CLI-34 give every AnyAgent Console action a hub-host command.

Abbreviations: MCP, Model Context Protocol; A2A, Agent-to-Agent; SSE, Server-Sent Events; PTY, pseudo-terminal; REPL, read-eval-print loop (the hub's interactive terminal); URL, web address; FCM, Firebase Cloud Messaging; VAPID, Voluntary Application Server Identification; HMAC, hash-based message authentication code; JSON, JavaScript Object Notation; CSV, comma-separated values; OS, operating system; SEA, Single Executable Application; LAN, local area network.

"Confirm" is an in-Console dialog, not an auth level. Actions at session+uv and step-up use SCR-06 instead (DS-15). Worker, agent and MCP or A2A client strings are untrusted text in a provenance frame (DEC-27).

### 5.2 Inbox and approvals

Today there is no Inbox. MCP and A2A tasks share chat 0 with the CLI, so Telegram /approve never governs them (V3). Telegram's "MCP:" notice has no buttons, and A2A sends nothing (V5). The REPL `y`, `n` and `trust` pick the newest pending task among the last 5 chat-0 tasks (hub/src/cli.ts:674-720). A pending task fails after 5 minutes or at a restart (V5; hub/src/manager.ts:177-183). CORE-01, CORE-03 and CORE-04 fix this.

**INBOX-01 — One Inbox, three kinds** · Must · M1

The Console must list on SCR-09 every item that waits for the operator (session: GET /api/v1/inbox; CLI-07, CLI-08, CLI-10): task approvals from all four sources, pairing requests and held agent definitions.

- [ ] A held A2A task appears within 2 s of approval.requested. Failed tasks and alerts never appear.

Traces: DEC-18; SCR-09; JRN-02; V3, V5.

**INBOX-02 — Order by time left** · Must · M1

The Console must group items into "Expiring soon" (under 2 min), "Waiting" (earliest deadline first) and "Reviews" (oldest first). Time left comes from the deadline and the hub's serverTime, not the device clock.

- [ ] With the phone clock 5 min wrong, the ring (DS-18) is right to within 2 s.
- [ ] Identical items share one "×N" row (proposal, OQ-54). A tap expands it into N rows with their own rings. It has no swipe; its accessible name is "3 identical requests from claude@laptop".

Traces: DEC-18; SCR-09; S16, T16.

**INBOX-03 — Count and icon badge** · Must · M1

The hub must count approvals, pairings and reviews in GET /api/v1/inbox and inbox.changed. The open Console must set the icon badge to that count (`setAppBadge`, where supported).

- [ ] The tab badge (NAV-01), the icon badge and CLI-05 agree. A count of 0, sign-out or session.revoked clears the badge.

Traces: DEC-24; SCR-09; P7.

**INBOX-04 — Read-only Inbox with CLI hints** · Must · M1

In M1 the Console must show items without decision buttons. Each footer gives the command, such as `anyagent approvals approve <id>`, with "Copy command". With BOT_TOKEN set, "Open Telegram" links to the bot chat, without the hub host name.

- [ ] In M1, decision routes return 404 on the Console listener; only the admin socket has them.

Traces: DEC-05, DEC-07; OWN-08; SCR-09; JRN-09.

**INBOX-05 — The sheet shows what will run** · Must · M1

SCR-10 must show every detail in full (session: GET /api/v1/tasks/{id}; CLI-07 `show`): the intent with its length, the binary and numbered arguments, the context-aware flag, the worker (name, alias, key fingerprint, state), the source and requester, the routing method, the gate reason and the short decision hash.

- [ ] For a context-aware agent the sheet says "The hub adds the operator context and recent task summaries before this text" (hub/src/manager.ts:205-206). Bidi and zero-width characters show as escapes such as `<U+202E>`.

Traces: DEC-19, DEC-27; SCR-10; JRN-02; S16, T16; OQ-38.

**INBOX-06 — The gate reason everywhere** · Must · M1

The hub must give every approval surface the stored gate_reason (CORE-03) in the same words, such as "Source mcp: always" or "claude@laptop: ask".

- [ ] SCR-10, CLI-07 and the TG-02 message show the same string for one task.

Traces: DEC-16; SCR-10; V3, V4; S25.

**INBOX-07 — Approve a task** · Must · M2

SCR-10 must approve with step-up (step-up: POST /api/v1/tasks/{id}/approve; CLI-07). The decision hash covers the task id, intent_sha256, agent@node and node key fingerprint.

- [ ] Any change returns 409 stale_decision; a passed deadline returns 410 expired. The receipt says "started", "queued (position 2)" or "queued: hub paused".

Traces: DEC-12, DEC-19; SCR-06, SCR-10; JRN-02; S14, S15, T17.

**INBOX-08 — Approve and trust** · Must · M2

SCR-10 must offer "Approve and trust claude@laptop" as a separate, secondary button (step-up: POST /api/v1/tasks/{id}/approve with trust=true; CLI-07 `--trust`). Its hash also covers definition_hash.

- [ ] SCR-06 says future tasks from every source skip approval until untrust or a definition change. No swipe, menu, batch or shortcut offers it.

Traces: DEC-12, DEC-16; OWN-07; SCR-10; T16.

**INBOX-09 — Deny a task** · Must · M2

The Console must deny from SCR-10, a swipe or the "…" menu (session with Confirm: POST /api/v1/tasks/{id}/deny; CLI-07 `deny`). Confirm asks "Deny task for claude@laptop?"

- [ ] A swipe alone never denies. The task ends `failed` with "Denied by operator", as today (hub/src/manager.ts:311).

Traces: DEC-12; SCR-09, SCR-10; S28.

**INBOX-10 — Extend the deadline** · Must · M2

SCR-10 must add the source's timeout again (session with Confirm: POST /api/v1/tasks/{id}/extend; CLI-07 `extend`), up to 24 hours after the request.

- [ ] approval.updated moves every open ring within 2 s. At the cap the button reads "Cannot extend: 24 h limit reached".

Traces: DEC-18; OWN-04; SCR-10; A11Y-10.

**INBOX-11 — Receipts follow the hub** · Must · M2

The Console must show "Applied" only after decide() commits (DS-15). After 10 s without an answer it shows "Still applying — checking" and reads the item. It never resends with a new Idempotency-Key.

- [ ] Double-submit and retry-after-timeout tests apply each decision exactly once.

Traces: DEC-20; SCR-06; CG-13, M4.

**INBOX-12 — No decisions offline or on an old build** · Must · M2

The Console must disable decisions while Reconnecting… or Offline ("Offline — reconnect to decide.") and never queue one. After a reconnect it refetches the open item, so the hash is fresh.

- [ ] A decision tried offline is never applied. A 426 ui_outdated blocks decisions until reload.

Traces: DEC-20, DEC-29; SCR-05; JRN-16; CG-13.

**INBOX-13 — Decided elsewhere** · Must · M1

On approval.resolved, pairing.resolved or review.resolved, the Console must replace the actions with the CNT-11 outcome line, such as "Approved in Telegram at 10:42". The row leaves after 10 s.

- [ ] In M1, a CLI-07 or Telegram decision reaches every open Inbox within 2 s.

Traces: DEC-20; SCR-09, SCR-10; JRN-14.

**INBOX-14 — Approve selected** · Could · M2

On desktop the Console could approve up to 10 task approvals from one source with one step-up bound to the list's hash (step-up: POST /api/v1/tasks/approve-batch; CLI-07 approves one at a time).

- [ ] Any change refuses the whole batch. Trust, pairing and review never batch. It is built only if MET-14 shows the need (OQ-19).

Traces: DEC-14; SCR-13; CG-03, T16.

**INBOX-15 — Never approve from a notification** · Must · M2

The hub must make approval impossible from a notification, the lock screen or a link alone. A tap, or a DEC-15 URL-mode elicitation link (Could, after SPK-06), only opens the item.

- [ ] No payload holds an action button. No endpoint approves without a step-up assertion.

Traces: DEC-12, DEC-15, DEC-24; SCR-07; NG-08; T16.

### 5.3 Tasks and output

Today each surface lists only its own chat (V5; hub/src/cli.ts:338-356). No output is kept with the task, and MCP and A2A output leaks to the hub's stdout and journal (V13). REPL `retry` picks the agent by name on any machine and records the source as cli (hub/src/cli.ts:655-661). CORE-09, CORE-10, CORE-16 and CORE-18 fix this.

**TASK-01 — One list for every source** · Must · M1

SCR-14 must list tasks from all four sources (session: GET /api/v1/tasks; CLI-13 `list`). Rows show the state (DS-02), agent@node, the clipped intent with its length, the source, the age and a status line.

- [ ] New tasks appear within 2 s of task.created. The status line is the last output line (up to 120 characters), the error, or the queue reason.

Traces: DEC-22, DEC-27; SCR-14; JRN-06; V5, V13.

**TASK-02 — Groups, filters and paging** · Must · M1

SCR-14 must group tasks by state, with the last 24 hours of Done behind "Show more". It must filter by source, agent, worker and state, search ids and intents, and load 50 rows per page.

- [ ] Filters live in the path (NAV-07). The footer says "Tasks and their output are deleted after 30 days."

Traces: DEC-27; SCR-14; M3.

**TASK-03 — Detail and timeline** · Must · M1

SCR-15 must show the full intent, agent@node, requested_by, the routing method, retry_of links, the result or error, the last 20 output lines and related operator-log entries (session: GET /api/v1/tasks/{id}; CLI-13 `show`).

- [ ] The timeline shows submitted, gated, extended, decided (actor, surface, time), queued (reason), started, cancelled and ended.

Traces: DEC-18, DEC-19; SCR-15; JRN-06; S18.

**TASK-04 — Output tail and its refresh rule** · Must · M1

SCR-16 must show the tail as plain text (DS-20), with "Showing the last 64 KiB of 210 KiB" when cut (session: GET /api/v1/tasks/{id}/output; CLI-13 `output`). While the task runs, it refetches after task.output, at most every 2 s, only while visible, with If-None-Match.

- [ ] One viewer makes at most 30 requests a minute. With capture off it says "Output capture is off on this hub (TASK_OUTPUT_CAPTURE=0)."

Traces: DEC-22; OWN-05; SCR-16; CG-01, V13; OQ-14.

**TASK-05 — Cancel waits for the exit** · Must · M2

The Console must cancel from SCR-15 or a swipe (session with Confirm: POST /api/v1/tasks/{id}/cancel; CLI-13 `cancel`), offering "Keep running" and "Cancel task". A running task shows "Cancelling…" until the worker confirms the exit.

- [ ] With a 5 s exit delay, no queued task starts on that node meanwhile. An ended task returns 409. A missing exit follows OQ-29.

Traces: DEC-23; SCR-14, SCR-15; JRN-05; V7; S28.

**TASK-06 — Retry on the same agent@node** · Must · M2

SCR-15 must retry (step-up: POST /api/v1/tasks/{id}/retry; CLI-13 `retry`) with the same intent, agent@node and source, and with retry_of set. The step-up is the new task's approval.

- [ ] A changed definition or fingerprint returns 409. Retry is disabled, with the reason, while the agent is offline, held or revoked. A chain stops after 3 retries, as today (hub/src/cli.ts:655).

Traces: DEC-12, DEC-16; SCR-15; JRN-06.

**TASK-07 — Purge preview** · Must · M2

SCR-17 must count what a scope would remove: tasks, output tails and MCP or A2A handles that stop resolving (session: GET /api/v1/tasks/purge-preview; CLI-14). Scopes are older than 7 or 30 days, one source, or all.

- [ ] The preview fixes a cutoff time; later tasks are never deleted. With no match, the button reads "Nothing to delete".

Traces: SCR-17; V6.

**TASK-08 — Purge history** · Must · M2

SCR-17 must delete the previewed scope (session+uv: POST /api/v1/tasks/purge; CLI-14). Only terminal tasks and their tails go.

- [ ] The operator log records scope and count. An MCP status call for a purged task returns "not found".

Traces: DEC-12; SCR-17; V6; S18.

**TASK-09 — 30-day retention** · Must · Phase 0

The hub must delete terminal tasks older than 30 days with their task_output rows, in one transaction. Today cleanOldTasks(30) deletes by age alone (hub/src/db.ts:616-618).

- [ ] After the daily sweep, a 31-day-old task and its tail are both gone.

Traces: DEC-22; OWN-05; CG-01.

**TASK-10 — No composer, no terminal input** · Must · M1

The Console must offer no way to start a task or type into an agent. Retry is the only way to run work again.

- [ ] No browser route creates a task except retry, and none writes to a PTY. A composer needs a new architecture decision record (OQ-25).

Traces: DEC-06, DEC-12; SCR-16; NG-01.

### 5.4 Notifications

Today the hub sends no Web Push, ntfy or webhook messages; Telegram gets the "MCP:" notice and quarantine notices (V5, V14). The PUSH requirements define the wire formats.

**NOTIF-01 — Opt-in channels** · Must · M2

The hub must send nothing until a channel is on: Web Push per device, ntfy (NOTIFY_NTFY_URL), the webhook (NOTIFY_WEBHOOK_URL) or Telegram.

- [ ] A new hub contacts no push service (AUDIT_NETWORK=1 log).

Traces: DEC-24; SCR-37; S20.

**NOTIF-02 — Turn Web Push on or off** · Must · M2

SCR-03 and SCR-37 must show this device's subscription (session: GET /api/v1/push/subscriptions) and subscribe it (session with Confirm: GET /api/v1/push/vapid-key, POST /api/v1/push/subscriptions). The "Turn on notifications" card is the Confirm; the same tap opens the system prompt. They also unsubscribe it (session with Confirm: DELETE /api/v1/push/subscriptions/{id}; CLI-33).

- [ ] Each device has one subscription. Device revoke and panic delete it. A denied permission explains how to allow it in system settings. iOS tabs follow ADP-06.

Traces: DEC-12, DEC-24; SCR-03, SCR-37; P7.

**NOTIF-03 — Kinds per device** · Must · M2

SCR-37 must set kinds per device (session: PATCH /api/v1/push/subscriptions/{id}; no CLI command: kinds belong to a browser). Inbox, near expiry and security start on; fleet starts off.

- [ ] A device set to security only gets no push for an approval.

Traces: DEC-24; SCR-37.

**NOTIF-04 — Content-free payloads** · Must · M2

The hub must send each Web Push and ntfy message with only the title "AnyAgent", one CNT-07 body, an opaque notification id and the Inbox count, in under 512 bytes.

- [ ] Canary names, intents and codes appear in no decrypted payload. Telegram approval messages carry full intents by design (TG-02); its channel test is content-free.

Traces: DEC-24; CNT-07; S20, T18; UC-11.

**NOTIF-05 — Badge from push** · Must · M2

The service worker must set the icon badge to each push's count. Every push is shown, because Safari revokes permission after an invisible push (P7), so the badge may lag.

- [ ] Opening the Console fixes the count within 2 s (INBOX-03).

Traces: DEC-24; SCR-09; P7.

**NOTIF-06 — A tap opens the right place** · Must · M2

A tap must open `/n/<notificationId>` (NAV-05). SCR-07 resolves it after sign-in (session: GET /api/v1/notifications/{id}; no CLI equivalent), records the open (session: POST /api/v1/push/receipts) and routes as below. Closing an item returns to SCR-09.

| Notification | Opens |
|---|---|
| Inbox, one item | Its sheet (SCR-10, SCR-11 or SCR-12) over SCR-09 |
| Inbox, several items | SCR-09, newest item highlighted |
| Near expiry | The soonest item, as a sheet over SCR-09 |
| Fleet alert | SCR-20 for one worker, else SCR-18 |
| Security alert | SCR-23 |
| Test | SCR-37, "Last confirmed" updated |

- [ ] Ids are random, at least 128 bits, kept 30 days, and grant nothing alone. An unknown id shows "This item no longer exists." A decided item shows its CNT-11 outcome line, not actions.

Traces: DEC-24; SCR-07; JRN-02; MET-07.

**NOTIF-07 — Presence rule** · Must · M2

The hub must not push an item that the operator saw in the last 60 s. Opening its detail counts (SCR-10, SCR-11, SCR-12, CLI-07 `show`). An Inbox fetch counts only after operator input (pointer, key or touch) on that device in the last 2 min. Telegram does not count. The hub waits up to 5 s before it pushes.

- [ ] A visible desktop Inbox with no input for 5 min does not suppress the phone push.
- [ ] While the operator scrolls SCR-09, a new approval sends no push.

Traces: DEC-24; PRIN-09; SCR-09; JRN-02; M1.

**NOTIF-08 — Collapse bursts** · Must · M2

The hub must send at most one inbox push per device and channel every 30 s. Later items go into the next push's count.

- [ ] 20 approvals within 10 s give at most 2 pushes per device.

Traces: DEC-24; T16.

**NOTIF-09 — Near expiry** · Must · M2

On approval.expiring the hub must send the CNT-07 near-expiry text, such as "1 item expires in 2 min", once per deadline. It sends none when the timeout is 2 min or less.

- [ ] After Extend, only the new deadline gets a notice.

Traces: DEC-18, DEC-24; MET-03.

**NOTIF-10 — Fleet and security alerts** · Must · M2

The hub must send opt-in fleet alerts when a worker is offline for 10 minutes, flaps (hub/src/events.ts:61-62) or fails authentication. It must send security alerts for a new-device sign-in, a rate-limit breach and a failed enrollment.

- [ ] A worker causes at most one fleet alert per hour. A new-device alert goes to the other devices only.

Traces: DEC-13, DEC-24; SCR-23; T22; OQ-42.

**NOTIF-11 — Push health** · Must · M2

SCR-25 and SCR-37 must send a test (session with Confirm: POST /api/v1/push/subscriptions/{id}/test; CLI-32). A tap confirms it (session: POST /api/v1/push/receipts), and each device shows "Last confirmed".

- [ ] Without a tap, nothing shows "Confirmed". After 14 days unconfirmed, SCR-37 warns. A 404 or 410 from the push service removes the subscription.

Traces: DEC-20; SCR-25, SCR-37; CG-13; MET-06.

**NOTIF-12 — AIRGAP refuses push** · Must · M2

Under AIRGAP=1 the hub must refuse Web Push. It must stop at startup when the ntfy or webhook host is not loopback or a literal private address (PUSH-06). It already does this for BOT_TOKEN when AIRGAP is in the environment (hub/src/netlog.ts:71-74; V18).

- [ ] Host names are refused. SCR-37 says "Push is off on this hub (AIRGAP). A ntfy server on your LAN still works."

Traces: DEC-10, DEC-24; SCR-37; JRN-10; S20, S21.

**NOTIF-13 — Who sees the metadata** · Must · M2

PRIVACY.md and SCR-37 must say that Apple, Google (FCM, which Chrome on Android uses) or Mozilla see each push's endpoint, timing and size. They must say that a public ntfy server sees the hub's host name, and that anyone who knows the topic can read and post notices. So the topic must be unguessable or use NOTIFY_NTFY_TOKEN.

- [ ] SCR-25 shows only the endpoint host, such as web.push.apple.com. Android uses the ADP-02 wording. The ntfy guide gives the same topic advice.

Traces: DEC-03, DEC-24; SCR-25; P19, P28, UC-04.

**NOTIF-14 — ntfy and webhook messages** · Must · M2

The hub must send ntfy messages with the CNT-07 text, a click link to `/n/<notificationId>` and no action buttons (ALT-06; PUSH-07). Webhook bodies hold only the PUSH-08 fields, signed with HMAC.

- [ ] SCR-37 shows each channel's last delivery (session: GET /api/v1/notifiers). It tests a channel (session with Confirm: POST /api/v1/notifiers/{channel}/test; CLI-32).

Traces: DEC-24, DEC-35; SCR-37; JRN-15; M15.

**NOTIF-15 — The de-Googled path** · Must · M2

When the browser has no push service, SCR-37 must say "Web Push is not available in this browser. Use ntfy." It links to the ntfy guide (UnifiedPush or ntfy's own connection).

- [ ] The guide warns that a tapped link may open the browser, where the operator signs in again.

Traces: DEC-03, DEC-24; JRN-15; P28, UC-04; OQ-02.

### 5.5 Tokens and MCP client setup

Today scoped tokens exist only in the hub REPL, stored as SHA-256 hashes (V14; hub/src/tokens.ts:13-14). The MCP server starts only if a token exists at startup (hub/src/index.ts:67-84).

**TOKEN-01 — Token list** · Must · M1

SCR-28 must list each token's label, scope, read-only badge, creation time and creator, and last use (session: GET /api/v1/tokens; CLI-16 `list`). It never shows a value or hash.

- [ ] SCR-28 and `anyagent token list` show the same rows.

Traces: DEC-38; SCR-28; S30.

**TOKEN-02 — Record the creator** · Must · Phase 1

The hub must store created_by and created_via (cli or console) for new tokens. It logs each create and revoke by label only.

- [ ] Older tokens show "Unknown (created before this version)".

Traces: DEC-19; SCR-28; S18.

**TOKEN-03 — Define a token first** · Must · M3

SCR-29 must take a label, agents and a read-only switch, then show a plain preview. Labels keep today's rules: 1–32 letters, digits, _ or -; "admin" reserved; no duplicates (hub/src/tokens.ts:34, :53-54).

- [ ] The preview explains that "claude" allows any machine and "claude@laptop" one machine. It says that every token can read the operator context (hub/src/mcp.ts:530-543).

Traces: DEC-12; SCR-29; JRN-12; S30.

**TOKEN-04 — Create, shown once** · Must · M3

SCR-29 must create with step-up bound to label and scope (step-up: POST /api/v1/tokens; CLI-16 `create`). SCR-30 shows the value once, from a no-store response.

- [ ] "I saved it" wipes the value, and SCR-30 is never restored. The value appears in no log, SSE event, audit entry or backup (grep test).

Traces: DEC-12, DEC-19; SCR-30; JRN-12; S30, T25.

**TOKEN-05 — Client snippets** · Must · M3

SCR-30 must build snippets for Claude Code, Cursor and generic clients from the same response and the MCP address (HOME-05).

- [ ] Each snippet connects in a manual test at M3 exit.

Traces: SCR-30, SCR-35; JRN-12.

**TOKEN-06 — Revoke a token** · Must · M3

SCR-28 must revoke a token (step-up: DELETE /api/v1/tokens/{label}; CLI-16 `revoke`).

- [ ] A call with the revoked token gets 401 within 1 s.

Traces: DEC-12; SCR-28; JRN-13; S30.

**TOKEN-07 — The admin token is never shown** · Must · M1

The hub must show MCP_TOKEN only as "set" or "not set". No endpoint returns, accepts or changes it.

- [ ] A canary MCP_TOKEN appears in no response.

Traces: DEC-11, DEC-38; SCR-28; NG-03; S30.

**TOKEN-08 — The MCP server starts without a restart** · Should · Phase 1

The hub should start the MCP listener within 2 s of the first scoped token, and stop it after the last revoke when MCP_TOKEN is unset. Today a restart is needed (hub/src/cli.ts:555).

- [ ] The first new token works on a running hub.

Traces: SCR-35; HOME-04.

### 5.6 Audit and events

Today the REPL `audit` and `events` read only in-memory buffers of 200 calls and 100 events (hub/src/audit.ts:40; hub/src/events.ts:52; V14). REPL changes to tokens, policy, context and history leave no audit entry (hub/src/cli.ts:482-626).

**AUDIT-01 — What the operator log records** · Must · Phase 0

The hub must write one operator_audit entry (CORE-15) for each state change and auth event on every surface. Push receipts, test sends and reads are not logged; exports are.

- [ ] Each action on each surface gives exactly one entry with the right actor, and no intent, result or secret.

Traces: DEC-16; SCR-31; S18, T21.

**AUDIT-02 — Activity view** · Must · M1

SCR-31 must list entries newest first, with actor, action, target, outcome and short hash, filtered by actor and action (session: GET /api/v1/audit/operator; CLI-17 `--operator`).

- [ ] Desktop shows a sortable table with absolute times and their time-zone offset.

Traces: SCR-31; JRN-13; S18.

**AUDIT-03 — Verify the chain** · Must · M3

SCR-31 must verify the hash chain (session: GET /api/v1/audit/operator/verify; CLI-18). It shows "Chain verified up to entry 1,204" or "Chain broken after entry 1,204".

- [ ] One edited row in a database copy fails at that entry.

Traces: SCR-31; JRN-13; S18.

**AUDIT-04 — Export** · Must · M3

SCR-31 and SCR-32 must export a period as JSON Lines or CSV (session+uv: POST /api/v1/audit/exports; CLI-17 `--json`), as a no-store download.

- [ ] CSV cells that start with =, +, - or @ get a leading apostrophe. Each export is logged.

Traces: DEC-12; SCR-31, SCR-32; JRN-13.

**AUDIT-05 — MCP and A2A audit in SQLite** · Must · M3

The hub must write each MCP and A2A call to mcp_audit as well as to audit.log.

- [ ] With 100,000 rows, the first page returns in under 300 ms on a Raspberry Pi 4-class host.

Traces: SCR-32; V14; OQ-11.

**AUDIT-06 — MCP and A2A audit view** · Must · M3

SCR-32 must show the tool, token label, agent@node, outcome, duration, task link and intent hash, with filters (session: GET /api/v1/audit/mcp; CLI-17).

- [ ] Intent text shows only with AUDIT_LOG_INTENT=1 (hub/src/audit.ts:83-84), framed `from MCP client <token label>`. Otherwise it says "Intent text is not recorded (AUDIT_LOG_INTENT=0)."

Traces: DEC-27; SCR-32; JRN-13.

**AUDIT-07 — Events view** · Must · M1

SCR-39 must list hub_events from the last 30 days, filtered by kind and worker and linked to their items (session: GET /api/v1/events; CLI-19).

- [ ] A worker going offline shows within 2 s, without moving focus.

Traces: SCR-39; V2, V14.

**AUDIT-08 — Operator-log retention** · Must · Phase 0

The hub must prune the operator log after the OQ-11 period (proposal: 1 year). It keeps the last removed hash as the chain anchor.

- [ ] The CORE-15 chain check passes after a prune. PRIVACY.md lists each audit period.

Traces: DEC-32; S18; OQ-11.

**AUDIT-09 — Raw logs are never served** · Must · M1

The hub must not serve hub.log, network.log, audit.log or events.log as raw text.

- [ ] No browser route reads those files.

Traces: DEC-27, DEC-35; S23, T25.

**AUDIT-10 — No secrets in audit views** · Must · M1

The hub must keep every token, pair code, enrollment secret, session id, cookie and WS_SECRET out of audit and event responses. Intents appear only as AUDIT-06 allows.

- [ ] Seeded canaries appear in no response or export.

Traces: DEC-35; S18, S23.

### 5.7 Configuration, policy and context

Today every setting comes from the environment or hub/.env at startup. The approval mode is per chat, and its 'mcp' label misleads (V3, V4). REPL and Telegram /context edits leave no audit entry (hub/src/cli.ts:497-516; hub/src/bot.ts:888-925).

**CONF-01 — Effective configuration** · Must · M1

SCR-40 must show each setting with its value and source: environment, hub/.env or default (session: GET /api/v1/config; no CLI command yet, OQ-33). The footer says "Change this in hub/.env and restart the hub."

- [ ] One test setting per source shows the right source.

Traces: DEC-38; SCR-40.

**CONF-02 — Secrets as set or not set** · Must · M1

The hub must show MCP_TOKEN, WS_SECRET, BOT_TOKEN, NOTIFY_NTFY_TOKEN, the webhook and VAPID keys and the UI_TLS_KEY content only as "set" or "not set". NOTIFY_NTFY_URL and NOTIFY_WEBHOOK_URL show scheme and host only ("https, ntfy.sh, topic set"), because their paths can hold secrets.

- [ ] No value, length, prefix or hash appears in any response or copied text. Canary URLs appear in no GET /api/v1/config or GET /api/v1/notifiers response, log, or backup without --include-secrets.

Traces: DEC-38; SCR-40; NG-03; S30.

**CONF-03 — Policy view** · Must · M1

SCR-36 must show each source's mode (Off, Routed tasks only, Always) with one sentence and its timeout, plus overrides, trusted agents, AGENT_REVIEW, CONSOLE_STEP_UP_FOR and the version (session: GET /api/v1/policy; CLI-15 `show`; TG-05).

- [ ] Routed reads "Only tasks the hub routes by capability ask first. Calls to a named agent tool run at once." Every surface uses these words.

Traces: DEC-16; SCR-36; V3, V4; S25, T26.

**CONF-04 — Effect statements** · Must · M1

SCR-36 must list what the policy does now, such as "An MCP call to anyagent_claude_laptop will run without approval."

- [ ] Each cell of the Phase 0 policy test matrix matches its statement.

Traces: DEC-16; SCR-36; V4.

**CONF-05 — Edit the policy** · Must · M3

SCR-36 must save a policy edit after a diff with effect statements (step-up: PUT /api/v1/policy with If-Match; CLI-15 `set`, `override`). Timeouts are 1–240 min. The Console writes 'routed', never 'mcp'. Untrust is REVIEW-06.

- [ ] A change from another surface returns 409 with the new diff.

Traces: DEC-12, DEC-16, DEC-19; OWN-04; SCR-36; T26.

**CONF-06 — Context view** · Must · M1

SCR-38 must show the operator context as untrusted text, with its size and last edit from the operator log (session: GET /api/v1/context; CLI-20 `show`).

- [ ] It warns: "Every context-aware agent receives this text. Every MCP token can read it, read-only tokens included."

Traces: DEC-27; SCR-38; S13, T26.

**CONF-07 — Edit the context** · Should · M3

SCR-38 should save with step-up bound to the SHA-256 of the text shown (step-up: PUT /api/v1/context; CLI-20). SCR-06 shows the diff and "Text here reaches every context-aware agent as instructions."

- [ ] A Telegram /context edit after display returns 409. Drafts never stay on the device.

Traces: DEC-12, DEC-19; SCR-38; T26.

**CONF-08 — Everything else stays in .env** · Must · M1

The Console must change no setting except the approval policy and the operator context (NG-02, NG-03).

- [ ] PUT /api/v1/policy and PUT /api/v1/context are the only setting writes in the route table.

Traces: DEC-06, DEC-38; SCR-40.

### 5.8 Pause, resume and panic

Nothing pauses the hub today; `stop` leaves the process running and starts the next queued task (V7). DEC-37 puts the backend and CLI in Phase 1 and the Console in M2.

**PANIC-01 — Pause** · Must · Phase 1

The hub must stop starting runs while paused (CLI-21 `pause`). New, approved and retried tasks wait as `queued` with 'hub paused'. Running tasks continue unless --cancel-running is given.

- [ ] The pause survives a restart (hub_state). CLI-05 shows "Paused by cli at 10:42".

Traces: DEC-37; SCR-34; S28.

**PANIC-02 — Resume** · Must · Phase 1

The CLI must show the queued count on `anyagent resume` (CLI-21) and ask y/N. The hub then dispatches in order, one task per free node.

- [ ] Three tasks queued for one node run one after another.

Traces: DEC-23, DEC-37; SCR-34.

**PANIC-03 — Panic from the hub host** · Must · Phase 1

On `anyagent panic` (CLI-22), the hub must pause and cancel and kill running and queued tasks, unless --keep-running is given. --no-telegram-approvals refuses Telegram approvals until resume. hub_state records the panic and a telegram_approvals_refused flag.

- [ ] Workers stay connected. Pending approvals stay pending (proposal, OQ-41). One 'panic' entry with counts is logged.
- [ ] After a restart, the hub is still paused and still refuses Telegram approvals.

Traces: DEC-37; SCR-33; JRN-07; S19.

**PANIC-04 — CLI panic ends Console access** · Must · M1

From M1, the hub must also end every Console session and push subscription on CLI-22. Passkeys and devices stay.

- [ ] Streams close within 1 s (DEV-08).

Traces: DEC-13, DEC-37; JRN-07; S19.

**PANIC-05 — Pause in the Console** · Must · M2

SCR-34 must pause the hub (session+uv: POST /api/v1/hub/pause; CLI-21), with "Also cancel running tasks" off by default.

- [ ] Every open Console shows "Hub paused" within 2 s (HOME-03).

Traces: DEC-12, DEC-37; SCR-34.

**PANIC-06 — Resume in the Console** · Must · M2

SCR-33 and SCR-34 must resume with step-up bound to the pause shown (step-up: POST /api/v1/hub/resume; CLI-21).

- [ ] A newer pause or panic returns 409.

Traces: DEC-12, DEC-37; SCR-33, SCR-34; S14.

**PANIC-07 — Panic in the Console** · Must · M2

SCR-33 must run panic (session+uv: POST /api/v1/panic; CLI-22). It ends other sessions and push subscriptions, pauses, kills running and queued tasks (on by default) and can refuse Telegram approvals.

- [ ] Other sessions end within 1 s. Offline, the button is disabled and shows `anyagent panic`. After a restart, the pause and the Telegram refusal remain.

Traces: DEC-12, DEC-37; SCR-33; JRN-07; S19, T22.

### 5.9 Telegram

Telegram stays optional (DEC-25). It can show full intents and buttons, but it cannot provide WebAuthn (Web Authentication) step-up or end-to-end encryption (UC-01). Tokens and WS_SECRET never pass through it.

**No-regression rule (Must, every milestone).** Every command and button that exists today keeps its name and keeps working (hub/src/bot.ts:359-925). Only the rows below change behavior, and the release notes name each change. A Telegram regression suite runs at each milestone exit. The "MCP:" notice for ungated calls stays on for upgraded hubs and off for new hubs (proposal, OQ-39).

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| TG-01 | Unknown slash commands get "Unknown command — send /start". They never create a task or reach a session's input. | Must | Phase 0 | /audit and /foo create no task and write nothing to a PTY. | V17 |
| TG-02 | Pending MCP and A2A approvals send a message with task id, source, token label, agent@node and the full intent (paginated), plus Approve and Deny buttons. | Must | Phase 0 | One message per held task within 2 s, with the stored gate reason (CORE-03), in the TG-04 format. | V3, V5 |
| TG-03 | Every decision button carries a presentation token. Review approval is bound to definition_hash, not to a row id. | Must | Phase 0 | A re-declare before the tap gives "Changed since shown". A forged id changes nothing. | DEC-19; T17 |
| TG-04 | Full intents and review diffs are paginated, not cut at 80 and 300 characters. The bot splits, then escapes each page; wraps untrusted text in `<pre>` with a CNT-08 label; shows bidi and zero-width characters as `<U+XXXX>`; and turns link previews off. | Must | Phase 0 | A 10,000-character intent arrives whole, marked "Part 2 of 3". The QA-05 corpus, built in Phase 0 for this check, passes: Telegram accepts every page, bidi shows escaped and no preview appears. | DEC-27; S16, T16 |
| TG-05 | /approve shows and sets the hub-wide policy per source with honest names ('routed') and the sources it covers. | Must | Phase 0 | Output uses the CORE-01 labels. A change needs a button bound to the policy version. | V3, V4 |
| TG-06 | /stop cancels and kills the running task. | Must | Phase 0 | The task ends `cancelled`; the queue moves after the exit. | V7; DEC-23 |
| TG-07 | /pair prints the worker command with HUB_PUBLIC_WS_URL, never WS_SECRET, and drops YOUR_HUB_IP. | Must | Phase 0 | A canary WS_SECRET appears in no message (PAIR-11). | V12 |
| TG-08 | bot.catch logs only sanitized error descriptions. | Must | Phase 0 | A forced network error writes no BOT_TOKEN to hub.log. | V11 |
| TG-09 | Pairing messages show the worker key fingerprint, source address and redeemed time. | Must | Phase 0 | The fingerprint matches the worker's (PAIR-05). | S16 |
| TG-10 | /approvals lists pending items from every source, with buttons. | Must | Phase 1 | Same items and order as CLI-07 `list`. | V5, V14 |
| TG-11 | `/cancel <task-id>`, and a Cancel button on running tasks from any source. | Must | Phase 1 | A running MCP task ends `cancelled`. Today Cancel works on queued tasks only. | V7, V14 |
| TG-12 | Reject-definition and Untrust buttons in review and agent views. | Must | Phase 1 | A rejected hash is not announced again. | T17 |
| TG-13 | Worker views show node_id and key fingerprint, plus a Revoke button with confirmation. | Must | Phase 1 | /revoke also asks first. The worker's socket closes within 1 s. | V8 |
| TG-14 | setMyCommands registers the real command list; /help aliases /start; /switch appears in the help text. | Should | Phase 1 | The command menu equals the handlers. | V14, V17 |
| TG-15 | The pinned status message ids persist across restarts (hub_state). | Should | Phase 1 | After a restart the bot edits the same message. | DEC-25 |
| TG-16 | /tasks and /history can show all sources (filter); /purge matches the CLI's scoped purge with confirmation. | Must | Phase 1 | `/tasks all` lists MCP tasks. /purge shows a count first. | V5, V6 |
| TG-17 | /pause and /resume, each with a confirmation button. After any panic, /resume is refused. | Must | Phase 1 | After a panic, /resume answers "Resume on the hub host: anyagent resume". After a plain pause, one confirmation resumes the hub, which is weaker than step-up (DEC-37). | DEC-37; S19 |
| TG-18 | CONSOLE_STEP_UP_FOR (for example 'trust,review,pairing'; 'resume' is also accepted): listed actions are refused with "Decide in the Console". | Must | M2 | Task approve, deny and cancel still work. Rejects stay allowed (proposal, OQ-40). MET-13 counts refusals. | OWN-07 |
| TG-19 | An item decided elsewhere gets its message edited with the CNT-11 line, such as "Approved by iPhone in the Console at 10:42", and its buttons removed. | Must | M2 | The edit follows approval.resolved within 2 s. | DEC-20 |
| TG-20 | During panic with "refuse Telegram approvals", approval buttons answer "Hub is in panic mode". | Must | M2 | Deny and Cancel still work. | DEC-37; S28 |
| TG-21 | Optional Console deep link in notices, off by default, because it puts the hub host name into Telegram. | Could | M2 | When off, no message holds the host name. | OQ-24 |

### 5.10 Headless CLI

The headless CLI is an equal-rank decision path on the hub host (DEC-14). CLI-01..CLI-04 change the hub REPL in Phase 0; the rest are thin clients of the admin socket (DEC-07).

#### CLI conventions

These rules apply from CLI-05 on, each a Must in Phase 1 with an automated test. Item 5's no-migration rule holds from Phase 0, when MIG-01 ships, because `anyagent pair` exists today.

1. **Transport.** Commands call the admin socket at loopback-only, as actor 'cli'. Each run sends one Idempotency-Key and reuses it on a retry.
2. **Output.** Text by default; `--json` prints the endpoint's fields. Untrusted strings show control, bidi and zero-width characters as escapes, with terminal color codes stripped.
3. **Exit codes.** 0 done. 1 refused by the hub (409, 410, 404, 423, 429). 2 usage error. 3 hub not running. 4 socket permission denied. 5 the operator answered no. `ui doctor` keeps 0, 1 and 2 (ACCESS-03).
4. **Confirmation.** A write first prints the full content (intent, agent@node, fingerprint, source and gate reason) or the diff. A decision then prints the short hash ("dh1:" plus 8 characters) and asks "(y/N)"; only y confirms. Scripts pass `--yes --expect <decision-hash>` from `show --json`. `--yes` alone is refused for Console step-up actions.
5. **Hub stopped.** Only `pair`, `ui reset`, `ui set-origin`, `backup`, `restore` and `ui doctor` work; others say "The hub is not running." and exit 3. The six open SQLite directly and never migrate it. Today `pair` imports hub/src/db.js, whose import runs schema statements (cli/src/commands/pair.ts:13; hub/src/db.ts:22-190). That import must have no side effects; only hub startup runs MIG-01. On a schema_migrations mismatch, `pair`, `ui reset` and `ui set-origin` exit 3 with "Start the hub once to upgrade the database." (a newer database gets the MIG-01 message). `backup` copies any version and records it; `ui doctor` reports it.
6. **Entry points.** The SEA binary, the source entry (`node hub/dist/tools/anyagent.js`) and the Docker shim (`docker compose exec hub anyagent ...`) behave the same.
7. **Same-user warning.** Every process of the hub's OS user can use the socket, so a worker running as that user could approve its own tasks. `ui doctor` warns; the docs recommend a separate OS user per worker (OQ-18).
8. **Parity rule.** Every Console action names its CLI command. By Phase 1 exit, every REPL or Telegram action has a headless command or a documented reason. Exceptions: batch approval, notification kinds, search and the configuration view (OQ-33).

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| CLI-01 | `anyagent> y\|n\|trust <task-id>` (hub REPL): act on the given id; without one, only if exactly one item is pending. Show the full intent and short hash first. | Must | Phase 0 | With 2 pending, `y` alone lists both and changes nothing. | V3; DEC-19 |
| CLI-02 | `anyagent> stop` (hub REPL): cancel and kill the CLI's own task; the queue moves after a confirmed exit. Never touch MCP or A2A tasks. | Must | Phase 0 | With only an MCP task running, `stop` changes nothing. | V6, V7 |
| CLI-03 | `anyagent> purge [--source <s>\|--all]` (hub REPL): show a count and ask first; CLI tasks only by default. | Must | Phase 0 | MCP and A2A tasks stay. Today all chat-0 rows go (hub/src/cli.ts:619-626). | V6 |
| CLI-04 | Hub REPL Ctrl+C: one clears the line or stops `events watch`; two at an empty prompt shut down gracefully; the REPL starts only on a terminal (TTY). | Must | Phase 0 | With stdin at /dev/null, no REPL starts (CORE-07). | V1, V2 |
| CLI-05 | `anyagent status [--json]`: health, version, workers, pending counts, effective policy, paused state. | Must | Phase 1 | Shows a paused hub and an offline worker. From M1 the issues match HOME-01. | V1 |
| CLI-06 | `anyagent attach`: a REPL over the admin socket. | Could | Phase 1 | Detaching leaves the hub running. | ALT-02 |
| CLI-07 | `anyagent approvals list \| show <id> \| approve <id> [--trust] \| deny <id> \| extend <id>` | Must | Phase 1 | `show` prints the INBOX-05 fields. | DEC-19; JRN-09 |
| CLI-08 | `anyagent pairings list \| show <id> \| approve <id> \| reject <id>` | Must | Phase 1 | `list` matches GET /api/v1/pairings; fingerprints match the workers'. | DEC-21 |
| CLI-09 | `anyagent pair [--label <l>] [--qr] [--json]`: the ready worker command, terminal only; never WS_SECRET; works with the hub stopped. | Must | Phase 1 | The code is absent from hub.log. | V11, V12 |
| CLI-10 | `anyagent review list \| show <agent@node> \| approve <agent@node> \| reject <agent@node>` | Must | Phase 1 | A re-declare after `show` exits 1 with the new diff. | T17 |
| CLI-11 | `anyagent agents list \| show <agent@node> \| trust <agent@node> \| untrust <agent@node>` | Must | Phase 1 | `trust` asks y/N with the hash. | DEC-16 |
| CLI-12 | `anyagent workers list \| show <alias\|node-id> \| revoke <alias\|node-id>` | Must | Phase 1 | Revoke closes the socket within 1 s. | V8 |
| CLI-13 | `anyagent tasks list [--state] [--source] [--agent] \| show <id> \| output <id> \| cancel <id> \| retry <id>` | Must | Phase 1 | `list` matches GET /api/v1/tasks. | V6, V13 |
| CLI-14 | `anyagent purge [--source <s>] [--older-than <days>] [--all] [--yes]` | Must | Phase 1 | Shows a count; terminal tasks only. | V6 |
| CLI-15 | `anyagent policy show \| set <source> <off\|routed\|always> [--timeout <min>] \| override <agent@node> <ask\|none>` | Must | Phase 1 | Shows the diff and effect lines first. | V3, V4 |
| CLI-16 | `anyagent token create <label> [--agents a,b@alias] [--readonly] \| list \| revoke <label>`: plaintext on the terminal only. | Must | Phase 1 | The value is absent from hub.log. | V11, V14 |
| CLI-17 | `anyagent audit [--operator] [-n N] [--since <time>] [--follow] [--json]` | Must | Phase 1 | Reads the full logs, not the memory buffer. | V14 |
| CLI-18 | `anyagent audit verify` | Must | Phase 1 | Exits 1 and names the first bad entry. | S18 |
| CLI-19 | `anyagent events [-n N] [--follow] [--json]`: Ctrl+C stops following cleanly. | Must | Phase 1 | Ctrl+C exits 0. | V2 |
| CLI-20 | `anyagent context show \| set <file> \| append <text> \| clear` | Must | Phase 1 | Writes show the diff and hash first. | T26 |
| CLI-21 | `anyagent pause [--cancel-running] \| resume` | Must | Phase 1 | PANIC-01 and PANIC-02 pass. | DEC-37 |
| CLI-22 | `anyagent panic [--keep-running] [--no-telegram-approvals]`: from M1 it also ends Console sessions and push subscriptions. | Must | Phase 1 | PANIC-03 passes; PANIC-04 from M1. | DEC-37 |
| CLI-23 | `anyagent backup [--out <file>] [--include-secrets]`: secrets only with the flag and a warning. | Should | Phase 1 | A backup of a running hub restores. | DEC-32 |
| CLI-24 | `anyagent restore <file>`: with the hub stopped, after a schema check. | Should | Phase 1 | A newer schema is refused. | DEC-32 |
| CLI-25 | `anyagent metrics local [--days N] \| reset` | Must | Phase 1 | Same numbers as SCR-41 (GET /api/v1/usage). `reset` asks y/N, then calls POST /api/v1/usage/reset (loopback-only). | DEC-31 |
| CLI-26 | `anyagent ui enroll [--name <device>]` | Must | M1 | ENROLL-01 and ENROLL-05 pass. | S5 |
| CLI-27 | `anyagent ui devices list \| revoke <id>` and `anyagent ui sessions list \| revoke <id>\|--all` | Must | M1 | Streams close within 1 s. | S19 |
| CLI-28 | `anyagent ui passkeys list \| remove <id>`, including recovery from the hub host. | Must | M1 | Removing the last passkey needs a second warning. | DEC-13 |
| CLI-29 | `anyagent ui reset` and `anyagent ui set-origin <https-url\|loopback>`: work with the hub stopped; warn that devices must enroll again. | Must | M1 | ENROLL-13 and ENROLL-14 pass. | DEC-09 |
| CLI-30 | `anyagent ui doctor`, including the same-OS-user warning. | Must | M1 | ACCESS-03 passes. | DEC-34 |
| CLI-31 | `anyagent ui url [--qr]` and `anyagent ui assets` | Must | M1 | Hashes equal the release manifest. | DEC-28 |
| CLI-32 | `anyagent notify test [--channel webpush\|ntfy\|webhook\|telegram]` | Must | M2 | The payload meets NOTIF-04. | DEC-24 |
| CLI-33 | `anyagent push list \| revoke <id>` | Must | M2 | Shows endpoint host, kinds, last confirmed. | DEC-24 |
| CLI-34 | `anyagent ui enroll --from-device` (no new command): SCR-27 adds no CLI command; CLI-26 covers adding a device. | Must | M3 | No new enrollment command ships. | ENROLL-12 |

### 5.11 Open questions

This section depends on OQ-02, OQ-08, OQ-11, OQ-14, OQ-18, OQ-19, OQ-24, OQ-25, OQ-29, OQ-33 and OQ-54. It adds OQ-38 (INBOX-05), OQ-39 (the "MCP:" notice), OQ-40 (TG-18), OQ-41 (PANIC-03) and OQ-42 (NOTIF-10).

## 6. Platform, architecture and core fixes

### 6.1 In short

> - **One hub process, three listeners, one local socket.** AnyAgent Console (the Console) gets a loopback listener on port 3030. The headless command-line interface (CLI) uses an admin socket. Both reach one service layer and one decide().
> - **Phase 0 — Core fixes comes first.** CORE-01..CORE-22 fix verified defects, each with a regression test named after its V id.
> - **One management application programming interface (API)** with decision hashes, idempotency keys and a Server-Sent Events (SSE) stream of ids and counts, never content.
> - **Passkeys on one canonical origin**, server-side sessions in __Host- cookies, and step-up bound to the decision hash.
> - **Small and self-contained:** at most 4 browser runtime packages, Web Push on node:crypto, a static-only offline cache and a tested host move.

"Untrusted text" is any string from a worker, an agent, or a Model Context Protocol (MCP) or Agent-to-Agent (A2A) client (DEC-27).

### 6.2 Architecture

```
 UNTRUSTED NETWORKS                  | HUB HOST (trust boundary: the hub's OS user)
                                     |
 Phone, Home Screen Console          |
   --HTTPS--> tailscale serve/Caddy -+--> 127.0.0.1:3030  UI listener (UI_PORT, UI_BIND)
 Desk browser                        |     1 Host allowlist (canonical host only)
   --http://localhost or ssh -L -----+-->  2 client address via TRUSTED_PROXIES
                                     |     3 Fetch Metadata / Origin / X-AnyAgent-Request
                                     |     4 rate limit  5 UI build  6 session
                                     |     7 UV or step-up assertion  8 Idempotency-Key
                                     |     9 handler  10 operator audit (same transaction)
 Hub-host shell: anyagent ... -------+--> data/run/admin.sock (0600, loopback-only)
                                     |            |
                                     |            v
 MCP and A2A clients --HTTP(S)-------+--> :3000 --->+-----------------------------------+
   (bearer tokens; no cookies)       |              | service layer, hub/src/manager.ts |
 Workers --WS or WSS-----------------+--> :8080 --->|  decide()  sweepers  dispatch      |
   (Ed25519 key, or pair code)       |              |  output capture  event fan-out     |
 Telegram Bot API <--HTTPS-----------+--- bot.ts -->+-----------------------------------+
 Push services (Apple, Google,       |                 |              |            |
   Mozilla), ntfy, webhook <--HTTPS--+--- notifiers <--+   data/anyagent.db  data/secrets/
                                     |                   (SQLite)          logs/
```

The hub is one Node.js 22 process. Every surface calls the same service functions, and only decide() applies a decision (DEC-19). Abbreviations: UI (user interface), UV (user verification), OS (operating system), TLS (Transport Layer Security), HTTP(S) (Hypertext Transfer Protocol, Secure), WS and WSS (WebSocket, plain and encrypted), IP (Internet Protocol), URL (web address), RFC (Request for Comments, an internet standard), RP ID (relying party ID), QR (Quick Response) code, SAS (short authentication string), VAPID (Voluntary Application Server Identification).

**ARCH-01 — Separate Console listener** · Must · M1

The hub must serve the Console and /api/v1 only on the UI listener (UI_PORT 3030, UI_BIND 127.0.0.1), which is off unless UI_ENABLED=1 (PKG-06). Ports 8080 and 3000, which bind every interface today (V16; hub/src/mcp.ts:786), never serve it. The UI listener answers MCP_TOKEN, scoped tokens, A2A tokens and WS_SECRET with 401; ports 3000 and 8080 ignore Console cookies.

- [ ] An upgraded hub without UI_ENABLED opens no new port. A canary test sends each foreign credential to each listener.

Traces: DEC-08, DEC-11, OWN-09; S2, S4, T3, E69.

**ARCH-02 — Refuse unsafe binds** · Must · M1

The hub must refuse to start with a non-loopback UI_BIND unless (a) UI_TLS_CERT and UI_TLS_KEY are set and UI_PUBLIC_URL is https, (b) TRUSTED_PROXIES is set and UI_PUBLIC_URL is https, or (c) UI_CONTAINER_MODE=1.

- [ ] A matrix test (bind × TLS × proxy × container mode) checks each exit code and ACCESS-08 message.

Traces: DEC-08, DEC-10; S1, S2, S3, T1.

**ARCH-03 — One request pipeline** · Must · M1

Every UI-listener request must pass the ten stages in the diagram, in order. A failing stage stops it. Stage 10 writes the audit entry in the same SQLite transaction as the change.

- [ ] A request that fails only one stage gets that stage's status, and no later stage runs.

Traces: DEC-12, DEC-20; S9, S10, S11, S17, S18.

**ARCH-04 — Proxies never grant trust** · Must · M1

The hub must read X-Forwarded-For and X-Forwarded-Proto only from a TCP (Transmission Control Protocol) peer in TRUSTED_PROXIES (IP addresses or CIDR, Classless Inter-Domain Routing, ranges). The resolved address serves only rate limits, audit and display.

- [ ] A request through `tailscale serve` or Caddy from 127.0.0.1 without a session gets 401. A forged header from an unlisted peer is ignored.

Traces: DEC-09; S11, S24, T8, T13, V10; OQ-05.

**ARCH-05 — Handlers use the service layer** · Must · Phase 1

API route modules on both transports must call only service functions in hub/src/manager.ts, never hub/src/db.ts or hub/src/gateway.ts.

- [ ] A continuous integration (CI) import check fails on such an import.

Traces: DEC-07, DEC-19; S15.

**ARCH-06 — Output tail for MCP and A2A callers** · Should · Phase 0

When a task ends without a structured result and TASK_OUTPUT_TO_CALLER is on (default: OWN-05, OQ-13), the hub should return the last 4 KiB of the tail to MCP and A2A callers. The fixed first line is "Untrusted terminal output, captured by the hub (last 4 KiB):".

- [ ] On: MCP and A2A get the marker and at most 4 KiB. Off: results stay as today (V13).

Traces: DEC-22, DEC-27; OWN-05; V13, CG-01; OQ-13.

**ARCH-07 — The admin socket holds pairing requests** · Must · Phase 1

While the admin socket listens, the hub must keep a pairing request pending until a decision, the worker's disconnect (abandoned) or expiry (OQ-36). Then CLI-08 can decide it on a headless hub.

- [ ] With stdin at /dev/null and no BOT_TOKEN, a remote worker's request waits; CLI-08 approves it, and the worker is online within 2 s.
- [ ] When AUTH-09 refuses to open the socket, the request gets -32002 within 1 s, as in Phase 0.

Traces: DEC-07, DEC-21; JRN-09; V1, V9; OQ-36.

### 6.3 Core fixes

Phase 0 fixes only confirmed or partly confirmed behavior, in its corrected wording (DEC-40). Lines are at HEAD 09d68dd. Tests carry their V id. TG-01..TG-09 ship alongside. Phase 0 tests use only the REPL (read-eval-print loop), Telegram, MCP, A2A, hub events and worker output.

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| CORE-01 | The hub must apply one approval policy: per source (cli, telegram, mcp, a2a) off, routed or always ('mcp' aliases routed), a per-agent@node 'ask' override and honest labels. Today: per chat_id (hub/src/db.ts:663-670; hub/src/manager.ts:170-174), labeled "MCP tasks need approval" (hub/src/cli.ts:486; hub/src/bot.ts:823). | Must | Phase 0 | `V3-V4 policy matrix` (source × mode × routing × trusted × override) passes. Under routed, anyagent_route waits and anyagent_<name> runs. | DEC-16; V3, V4, S25 |
| CORE-02 | The hub must record numbered migrations in schema_migrations (MIG-01..MIG-07). Today: ALTERs in try/catch (hub/src/db.ts:85-137, :177). | Must | Phase 0 | `V3 migration`: nothing gated before an upgrade runs ungated after it. | DEC-17; CG-14 |
| CORE-03 | The hub must keep approval deadlines in SQLite across restarts, sweep them every 5 s, offer Extend and per-source timeouts, and emit task.pending_approval for every source. Today: a 5-minute memory timer (hub/src/manager.ts:177-183), failure at restart (hub/src/db.ts:623-629), no A2A event (hub/src/a2a.ts:199-202). | Must | Phase 0 | `V5 restart`: an approval keeps its remaining time and expires within 5 s of its deadline. A2A emits the event. | DEC-18; V5, CG-13 |
| CORE-04 | The hub must send task, pairing, review and trust decisions through one decide() with decision hashes (API-04). CLI y, n and trust take a task id; Telegram uses presentation tokens (AUTH-08). Today they pick the newest of the last 5 chat-0 tasks (hub/src/cli.ts:674-720), and review approves the current definition (hub/src/db.ts:451-457). | Must | Phase 0 | `T17 race`: a change between display and decision gives stale_decision on the CLI and Telegram; nothing applies. | DEC-19; V3, S15, T17 |
| CORE-05 | The hub must persist pairing requests. Only a decision or expiry uses up the code. A socket close or hub restart marks the request abandoned, and the code works until it expires. approvePair checks the session first. The REPL, Telegram and hub events show fingerprint and source address. Today: memory only (hub/src/gateway.ts:76), code deleted early (:420-427), kept after close (:320-356), node inserted first (:667-668). | Must | Phase 0 | `V9 pairing`: after a restart, the worker's reconnect makes a new request with the same fingerprint (PAIR-06), and the code pairs. Approving an abandoned request creates no node. | DEC-21; V1, V9, S16 |
| CORE-06 | The hub must admit a connection without x-ws-secret for one `pair` within 10 s. pair_result delivers WS_SECRET, and the worker's SDK (software development kit) saves it. The gateway refuses any upgrade with an Origin header, because workers are not browsers. Add HUB_PUBLIC_WS_URL and rate limits (OQ-21). Today, with WS_SECRET set, such connections get 4401 (hub/src/gateway.ts:271-283), no Origin is checked, and Telegram /pair posts the secret (hub/src/bot.ts:407-419). | Must | Phase 0 | `V12 admission`: a new worker pairs with only HUB_PUBLIC_WS_URL and a code. Other methods close the socket. Any Origin gets 403. | DEC-21, ADR-0002; V12, CG-02, S11, T24 |
| CORE-07 | The hub must start the REPL only when stdin is a terminal (TTY). A live decision surface is the REPL on a TTY, the Telegram bot, or, from Phase 1, the listening admin socket (ARCH-07). Without one, a pairing gets -32002 at once, and its code stays usable. Pairing callbacks and handleMessage get try/catch. Today startCli() always runs (hub/src/index.ts:95), readline closes at end of file (hub/src/cli.ts:61), and rl.question (:125) throws into hub/src/logger.ts:123-126. | Must | Phase 0 | `V1 headless` (stdin=/dev/null, no BOT_TOKEN, no listening socket): -32002 within 1 s, no unhandledRejection, code still valid. | DEC-07; V1 |
| CORE-08 | The hub must make Ctrl+C clear the line or stop `events watch`; two presses at an empty prompt exit gracefully. It handles readline close, and onEvent returns an unsubscribe. Today: only a 'line' listener (hub/src/cli.ts:787); the watch never stops (:421-434; hub/src/events.ts:46-48). | Must | Phase 0 | `V2 ctrl-c` in a pseudo-terminal: one press keeps the REPL; two exit with code 0. | V2 |
| CORE-09 | The hub must key agent sessions by surface and task. The CLI never adopts MCP or A2A tasks or echoes their output. Today all use chat 0 (hub/src/mcp.ts:230; hub/src/a2a.ts:201), and the CLI echoes any output (hub/src/cli.ts:80-85). | Must | Phase 0 | `V6 sessions`: REPL input never reaches an MCP task; its output never reaches stdout. | DEC-23; V6, V13 |
| CORE-10 | The hub must treat `stop` as cancel and kill, and so must call, switch and purge when they end a session. The queue advances after a confirmed exit, and a busy node gets no dispatch; the worker refuses a spawn while busy. Today stop clears the row and dispatches (hub/src/cli.ts:326-336, :285, :623, :638; hub/src/bot.ts:700-713), and the worker replaces activeTerminal (worker/src/run.ts:105-123). | Must | Phase 0 | `V7 stop`: with a task queued, one process runs and the old task is `cancelled`. | DEC-23; V7 |
| CORE-11 | On revoke, the hub must close the socket (4403 'Revoked'), clear pending kills and fail or cancel the node's tasks, then refresh the worker count. Today: rows only (hub/src/manager.ts:344-346); count first (hub/src/gateway.ts:332, :355). | Must | Phase 0 | `V8 revoke`: within 1 s the socket closes and the gauge drops. Later frames change nothing. | V8, S19 |
| CORE-12 | The hub must honor TRUSTED_PROXIES and never auto-approve with proxy headers. It refuses AUTO_APPROVE_LOOPBACK with TRUSTED_PROXIES or a non-loopback UI bind. After the first loopback auto-approval it sets auto_approve_consumed in hub_state and stops; quickstart also removes the line. Fix the comment and README. Today the raw peer decides each time (hub/src/gateway.ts:291, :434-442); the comment (:429-433) and README.md:267 are wrong. | Must | Phase 0 | `V10 proxy`: a proxied pair with X-Forwarded-For waits. A second loopback pair waits with the line still set. Refused combinations exit non-zero. | DEC-08, DEC-28; V10, S24 |
| CORE-13 | The hub must check Host and Origin on the MCP and A2A listener (defaults: OQ-16). MCP_ALLOWED_HOSTS and MCP_ALLOWED_ORIGINS widen them with a warning; HEALTH_LOOPBACK_ONLY limits the health route. Today neither hub/src/mcp.ts nor hub/src/a2a.ts checks them. | Must | Phase 0 | `S11 mcp-host`: a foreign Host or browser Origin gets 403 before authentication; existing clients connect. | DEC-38; S11, S26 |
| CORE-14 | The hub must keep agent result text out of hub.log. bot.catch logs sanitized text. NOTIFY_NTFY_TOKEN and the webhook key join the redaction list. Today hub/src/cli.ts:87-111 logs results, no bot.catch exists, and hub/src/logger.ts:57 lists three names. | Must | Phase 0 | `V11 log-scan`: after the suite, hub.log, events.log and audit.log hold no canary secret or output. | DEC-35; V11, S23 |
| CORE-15 | The hub must write an append-only, hash-chained operator audit log (DATA-04) for CLI and Telegram actions. Today audit.log covers MCP and A2A only (hub/src/audit.ts). | Must | Phase 0 | `S18 chain`: one entry per decision; an edited row fails the check. | S18 |
| CORE-16 | The hub must answer one task query across sources. CLI purge counts, asks, gains --source and --all, and keeps MCP and A2A rows by default. Retry keeps agent@node and source. Today chat-0 queries (hub/src/cli.ts:339, :619-626) purge MCP and A2A history. | Must | Phase 0 | `V6 purge`: the default purge keeps MCP rows. An MCP retry stays source mcp on the same node. | DEC-16; V6; CLI-03 |
| CORE-17 | The hub must offer per-definition reject and untrust as service functions in the CLI and Telegram. Today no caller passes false to setAgentTrusted (hub/src/db.ts:681-682). | Must | Phase 0 | A rejected hash stays hidden without new notices. After untrust, the policy applies. | DEC-19; T17 |
| CORE-18 | The hub must capture PTY (pseudo-terminal) frames into task_output: escape codes stripped, the last TASK_OUTPUT_MAX_BYTES (default 65,536; allowed 4,096 to 1,048,576, else startup stops), flushed every 5 s. bytes_total counts raw PTY bytes. TASK_OUTPUT_CAPTURE=0 turns capture off. MCP and A2A output leaves stdout; ARCH-06 is the caller fallback. Today frames only reach callbacks (hub/src/gateway.ts:301-306); MCP gets a generic text (hub/src/mcp.ts:281), A2A an empty COMPLETED task (hub/src/a2a.ts:126-134). | Must | Phase 0 | `V13 output`: a fixture of 204,800 raw bytes, escape codes included, gives bytes_total 204,800, truncated, and a tail of at most 64 KiB with no escape codes. None reaches hub.log or stdout. | DEC-22; V13, CG-01 |
| CORE-19 | The hub must read AIRGAP flags after dotenv, allow only literal loopback IP addresses, normalize net.connect arguments and self-test at startup. Correct docs/NETWORKING.md:127-139, docs/OPERATIONS.md and hub/src/netlog.ts:76. Today netlog loads first (hub/src/index.ts:2-3) and reads flags at import (hub/src/netlog.ts:23-24); any '127.' host passes (:49-58). | Must | Phase 0 | `V18 airgap`: AIRGAP=1 in hub/.env blocks 192.0.2.1 and '127.attacker.example'; 127.0.0.1 passes and is logged with its port. | DEC-34; V18, S21 |
| CORE-20 | setup.sh and quickstart.sh should merge into hub/.env and rotate secrets only with --rotate-secrets. add-worker.sh keeps NODE_ID and PRIVATE_KEY_HEX. Today setup.sh:153-170 and quickstart.sh:124-125, :139-148 regenerate secrets and truncate the file; add-worker.sh:380-387 rewrites. | Should | Phase 0 | `V19 installers`: re-runs keep every key; workers reconnect without pairing. | DEC-36; V19 |
| CORE-21 | The compose file should publish MCP on "${MCP_PUBLISH_ADDR:-127.0.0.1}:3000:3000" and comment 8080; the release notes explain it. Today: docker-compose.yml:6-8. | Should | Phase 0 | `V16 compose`: `docker compose config` shows 127.0.0.1:3000. | DEC-28; V16 |
| CORE-22 | Every package must use exact pins, `npm ci --ignore-scripts` with documented exceptions (node-pty), a 7-day cooldown and a new-dependency checklist. Today: caret ranges (hub/package.json) and plain `npm ci` (.github/workflows/release.yml:59-62; hub/Dockerfile:6, :17). | Must | Phase 0 | `CG-11 pins`: CI fails on ^ or ~ ranges and on versions younger than 7 days. | DEC-26, OWN-10; CG-11, S22 |

### 6.4 Management API

**API-01 — One API, two transports** · Must · Phase 1

The hub must keep one /api/v1 route table, served on the admin socket from Phase 1 and on the UI listener from each route's milestone. The socket speaks HTTP/1.1 at loopback-only with actor 'cli'. Its writes still need Idempotency-Keys and decision hashes. Its stream needs no ticket (CLI-19). It refuses requests with Origin or Sec-Fetch-Site, so a TCP forwarder cannot pass browser traffic in.

- [ ] A route-table test compares each transport with the endpoint table, per milestone. The Phase 1 exit script runs CLI-05..CLI-25 over the socket.

Traces: DEC-07; S5, V1, V16, UC-08.

**API-02 — Request rules** · Must · M1

The hub must accept only JSON (JavaScript Object Notation) bodies up to 64 KiB. GET never changes state. Writes need X-AnyAgent-Request: 1 and Sec-Fetch-Site: same-origin, or an exact Origin when that header is missing. Responses carry Cache-Control: no-store and AnyAgent-Build, never CORS (cross-origin resource sharing) headers.

- [ ] A form post, a cross-site fetch and a missing custom header each get 403.

Traces: DEC-27; S9, S10, S27.

**API-03 — Idempotency** · Must · Phase 1

Every write must carry an Idempotency-Key, a UUID (universally unique identifier). The hub keeps each result 24 hours per key and actor and replays it with Idempotent-Replay: true. The same key with another body gets 422. For POST /api/v1/tokens, POST /api/v1/pair-codes and POST /api/v1/enrollments, the hub keeps only the status, the object id and "secretWithheld": true. A replay returns that body, and the Console says "Created earlier. The value is not shown again."

- [ ] A double submit, a retry after timeout and ten parallel calls with one key each apply once.
- [ ] After each of the three routes, a canary scan of idempotency_keys and of a backup finds no token, code or link.

Traces: DEC-20, DEC-32; CG-13, M4, S30.

**API-04 — Decision hashes** · Must · Phase 0

decide() must compute 'dh1:' + base64url (no padding) of SHA-256 over the RFC 8785 canonical JSON of the values below, plus "v":1 and "kind". Values are stored strings without Unicode normalization; fingerprints are full lowercase hex. The CLI shows "dh1:" plus 8 characters for reading; scripts pass the full hash with `--expect`. Every DEC-12 step-up action has a kind. The additions to DEC-19 are proposals (OQ-60).

| kind | Values |
|---|---|
| task | taskId, intentSha256, agentRef (name@alias), nodeKeyFp, definitionHash, source, gateReason |
| task_trust | taskHash, trustHash: approve with trust=true (OQ-45) |
| retry | originalTaskId, intentSha256, agentRef, nodeKeyFp, definitionHash, source |
| batch | the item hashes in display order |
| pairing | requestId, keyFingerprint |
| review, trust | agentRef, definitionHash |
| token; token_revoke | label, scope (agents, readonly); label, tokenId |
| policy; context | version, new policy; textSha256 |
| resume | pausedAt, pausedBy |
| device_revoke | deviceId, label |
| passkey_remove | credentialId, backupEligible |
| enrollment_create; enrollment_confirm | deviceName; enrollmentId, credentialFingerprint, sas |

- [ ] By its milestone, each kind has one fixed vector and one step-up auth-matrix case (S14) in hub/test. The hub, CLI and Telegram compute the same hash; the Console adds the vectors in M1.
- [ ] decide() re-reads and applies in one transaction, or returns 409 stale_decision with the current object. Re-declaring the agent under AGENT_REVIEW=off between display and decision gives stale_decision.

Traces: DEC-12, DEC-19; S14, S15, S16, T16, T17; OQ-38, OQ-45, OQ-60.

**API-05 — Errors** · Must · Phase 1

Errors must use RFC 9457 problem details with a stable `code` and no untrusted text or secret. The codes are 400 invalid_request, 401 unauthenticated, 403 forbidden (Host, Origin, Fetch Metadata, AIRGAP or policy), 404 not_found, 409 stale_decision, 410 expired, 422 idempotency_mismatch, 423 paused, 426 ui_outdated, 428 confirm_required (with options) and 429 rate_limited (with Retry-After). 400 and 404 are additions (OQ-44).

- [ ] A schema test checks every error response.

Traces: DEC-20; S27; OQ-44.

**API-06 — Lists and versions** · Must · M1

Lists must clip intents to 200 characters with a truncated flag. Only detail endpoints return full untrusted text, marked "x-untrusted" in the schema. Cursors are opaque; limit is at most 100. The path carries the major version, and v1 changes are additive. GET /api/v1/meta and hello carry apiVersion, hubVersion and uiBuild. An old AnyAgent-UI-Build gets 426, except on GET /api/v1/meta.

- [ ] A 5,000-character intent appears whole only in GET /api/v1/tasks/{id}. An old build gets 426 on every write.

Traces: DEC-20, DEC-27; S13, S16, CG-13.

**API-07 — Audit of writes** · Must · Phase 1

Every state change and auth event must write one operator_audit entry. Of the reads, only exports are audited.

- [ ] Each audited route writes exactly one entry, refusals included.

Traces: DEC-19; S18.

**API-08 — Rate limits** · Must · M1

Limits must apply per address and globally, with backoff. Login and confirm options: 10 per minute. Decisions: 30 per minute per session. Pair codes: 10 per hour. Enrollment secrets burn after 5 failures. A breach emits security.alert (rate_limited). There is no permanent lockout.

- [ ] The 11th login-options call in a minute gets 429 with Retry-After; the CLI still works.

Traces: DEC-12; S17.

#### Endpoint table

Reads (GET) need session unless noted. Writes need an Idempotency-Key and write one audit entry, with three exceptions. POST /api/v1/auth/login/options, POST /api/v1/auth/confirm/options and POST /api/v1/stream/tickets take neither. POST /api/v1/auth/login and POST /api/v1/enrollments/redeem/options take no key. Push and channel tests and receipts are not audited. The milestone is when browsers get a route. Decision, pairing, review, task, worker, token, policy, context, audit, pause and panic routes exist on the socket from Phase 1; loopback-only routes exist only there.

| Area | Endpoints (auth, milestone) |
|---|---|
| Shell and meta | GET /, /assets/<hash>.<ext>, /manifest.webmanifest, /sw.js (public, M1; no data). GET /api/v1/meta (public, M1) |
| Sign-in | POST /api/v1/auth/login/options, POST /api/v1/auth/login (public, M1). POST /api/v1/auth/logout, GET /api/v1/session, POST /api/v1/auth/confirm/options (session, M1) |
| Enrollment and recovery | POST /api/v1/enrollments (loopback-only M1; step-up M3). POST /api/v1/enrollments/redeem/options, POST /api/v1/enrollments/redeem, GET /api/v1/enrollments/redeem/status (enrollment, M1). GET /api/v1/enrollments/pending, POST /api/v1/enrollments/{id}/refuse (loopback-only M1; session M3). POST /api/v1/enrollments/{id}/confirm (loopback-only M1; step-up M3). POST /api/v1/ui/reset, POST /api/v1/ui/set-origin (loopback-only, M1) |
| Devices and sessions | GET /api/v1/devices, GET /api/v1/devices/{id}, GET /api/v1/sessions, GET /api/v1/passkeys (M1). POST /api/v1/devices/{id}/revoke, DELETE /api/v1/passkeys/{id}, never the last (step-up, M1). DELETE /api/v1/sessions/{id} (session for its own, session+uv for another, M1). POST /api/v1/sessions/end-others (session+uv, M1). PATCH /api/v1/devices/{id}, PATCH /api/v1/passkeys/{id} (session, M3) |
| Hub | GET /api/v1/status, GET /api/v1/config, GET /api/v1/connect-info, GET /api/v1/diagnostics, GET /api/v1/usage, GET /api/v1/events, GET /api/v1/inbox (M1). POST /api/v1/usage/reset, POST /api/v1/admin/backup (loopback-only, Phase 1; restore has no route) |
| Stream | POST /api/v1/stream/tickets (session, M1). GET /api/v1/stream?ticket=<ticket> (session plus ticket, M1) |
| Tasks | GET /api/v1/tasks, GET /api/v1/tasks/{id}, GET /api/v1/tasks/{id}/output (M1). GET /api/v1/notifications/{id}, GET /api/v1/search (Could), GET /api/v1/tasks/purge-preview (M2). POST /api/v1/tasks/{id}/approve, POST /api/v1/tasks/approve-batch (Could; 10 at most, one source), POST /api/v1/tasks/{id}/retry (step-up, M2). POST /api/v1/tasks/{id}/deny, POST /api/v1/tasks/{id}/extend (24 h at most), POST /api/v1/tasks/{id}/cancel (session, M2). POST /api/v1/tasks/purge (session+uv, M2) |
| Pairing | GET /api/v1/pairings, GET /api/v1/pairings/{id} (M1). POST /api/v1/pair-codes (session+uv, M2). DELETE /api/v1/pair-codes/{id} (session, M2). POST /api/v1/pairings/{id}/approve (step-up, M2). POST /api/v1/pairings/{id}/reject (session+uv, M2) |
| Workers, agents, reviews | GET /api/v1/workers, GET /api/v1/workers/{nodeId}, GET /api/v1/agents, GET /api/v1/agents/{agentRef}, GET /api/v1/reviews, GET /api/v1/reviews/{agentRef} (M1). POST /api/v1/workers/{nodeId}/revoke (session+uv, M2). POST /api/v1/agents/{agentRef}/trust, POST /api/v1/reviews/{agentRef}/approve (step-up, M2). POST /api/v1/agents/{agentRef}/untrust, POST /api/v1/reviews/{agentRef}/reject (session, M2) |
| Policy and pause | GET /api/v1/policy, GET /api/v1/context (M1). PUT /api/v1/policy, PUT /api/v1/context (step-up, If-Match, M3). POST /api/v1/hub/pause, POST /api/v1/panic (session+uv, M2). POST /api/v1/hub/resume (step-up, M2) |
| Push and channels | GET /api/v1/push/vapid-key, GET /api/v1/push/subscriptions, GET /api/v1/notifiers (M2). POST /api/v1/push/subscriptions, PATCH /api/v1/push/subscriptions/{id}, DELETE /api/v1/push/subscriptions/{id}, POST /api/v1/push/subscriptions/{id}/test, POST /api/v1/push/receipts, POST /api/v1/notifiers/{channel}/test (session, M2) |
| Tokens and audit | GET /api/v1/tokens, GET /api/v1/audit/operator (M1). GET /api/v1/audit/operator/verify, GET /api/v1/audit/mcp (M3). POST /api/v1/tokens, DELETE /api/v1/tokens/{label} (step-up, M3). POST /api/v1/audit/exports (session+uv, M3) |

### 6.5 Authentication

**AUTH-01 — Relying party from the canonical origin** · Must · M1

At startup the hub must take WebAuthn settings from the canonical origin (DEC-09): the RP ID is its host name, the expected origin is the exact origin, and the name is "AnyAgent". hub_state stores the origin.

- [ ] An assertion from another scheme, host or port is refused. GET /api/v1/meta, SCR-42 and `ui doctor` show one RP ID.

Traces: DEC-09, DEC-11; CG-06, S4.

**AUTH-02 — Registration and library** · Must · M1

Registration must use a 32-byte challenge (single use, 2 min, in memory), a resident key, UV required, attestation 'none', ES256, EdDSA or RS256, excludeCredentials and a new 32-byte user handle. The hub stores the backup-eligible (BE) and backup-state (BS) flags and the AAGUID (authenticator model id). It verifies only with @simplewebauthn/server. Version 14.1.0 brings 24 transitive packages, mostly @peculiar/asn1-* parsers and @levischuck/tiny-cbor; CORE-22 pins and the cooldown cover them, and the SBOM (software bill of materials) lists them.

- [ ] A response without UV, with a reused challenge or from another origin is refused and counts as a failure. CI fails when the subtree changes without a checklist entry.

Traces: DEC-11, DEC-13, DEC-26; ENROLL-04; S4, S5, S22.

**AUTH-03 — Short authentication string** · Must · M1

During redeem, the hub must compute the SAS. It is the first 4 bytes of HMAC-SHA-256 (hash-based message authentication code) keyed with the secret, over "anyagent-sas-v1" | enrollment_id | credential_id | SHA-256 of the public key, as an unsigned integer modulo 1,000,000. It shows 6 digits, such as "471 902". The credential fingerprint is the first 16 hex characters of SHA-256 of the public key, in groups of 4. The secret travels only in the bodies of POST /api/v1/enrollments/redeem/options and POST /api/v1/enrollments/redeem.

- [ ] A fixed test vector gives the same SAS on the hub, CLI-26 and SCR-27.

Traces: DEC-12, DEC-13; ENROLL-02, ENROLL-05; S5, S6, T5.

**AUTH-04 — Sign-in** · Must · M1

Sign-in must use a 32-byte challenge, an empty allowCredentials list and UV required. The hub updates sign_count, last_used_at and BS, applies UI_REQUIRE_DEVICE_BOUND and issues a new session id. Without a known __Host-device cookie, it creates a device and emits security.alert (new_device).

- [ ] A non-zero counter that does not increase refuses the sign-in; a counter of 0, common for synced passkeys, is accepted.

Traces: DEC-11, DEC-13; DEV-04; S4, S7, CG-05.

**AUTH-05 — Cookies** · Must · M1

Besides __Host-enroll (AUTH-10), the hub must set two cookies, both Secure, HttpOnly, SameSite=Strict and Path=/, with no Domain. __Host-session holds 256 random bits, stored only as SHA-256, with Max-Age equal to the absolute timeout. __Host-device holds the device id, with Max-Age 400 days. If SPK-05 shows that a supported browser drops Secure cookies on http://localhost (OQ-06), the hub drops the prefix and Secure on all three cookies, only for the origin http://localhost:<UI_PORT>.

- [ ] A header test checks every attribute at sign-in, rotation, logout (Max-Age=0) and revocation. No body, log or audit entry holds a session value.

Traces: DEC-09, DEC-13, DEC-29; OQ-06; S7, S23, P23.

**AUTH-06 — Session lifetime and rotation** · Must · M1

The hub must end a session at its idle or absolute limit (ENROLL-09) and send session.expiring 2 minutes before. It rotates the session id at sign-in and at every step-up. The old id works 10 s more, for GET only, and the open stream moves to the new id.

- [ ] Clock-controlled tests cover idle, absolute and rotation. SSE traffic never extends the idle timer.

Traces: DEC-12, DEC-38; ENROLL-10; S7, T6.

**AUTH-07 — Confirm challenges** · Must · M1

For step-up, POST /api/v1/auth/confirm/options must return 48 bytes: a 16-byte single-use nonce, then the 32 digest bytes of the API-04 decision hash. For session+uv it returns 32 random bytes. The hub keeps {session, level, action, target, hash, expiry of at most 2 min} in memory. The action request carries the assertion in AnyAgent-Confirm. The hub checks UV, the record and the current hash, then deletes the record.

- [ ] A replay, another action or target, an expired record or a changed object changes nothing. A missing header gets 428 with fresh options.

Traces: DEC-12, DEC-19; ENROLL-11; S14, S15, T16.

**AUTH-08 — Presentation tokens** · Must · Phase 0

Each Telegram decision button must carry a presentation id of 96 random bits (16 base64url characters). presentations stores it with the kind, target, full decision hash and an expiry: the item's deadline, at most 24 hours. Each id works once.

- [ ] callback_data stays within 64 bytes. A used, expired or unknown id answers "Please reopen this item".

Traces: DEC-19, DEC-25; TG-03; T16, T17.

**AUTH-09 — Admin socket permissions** · Must · Phase 1

The hub must create <hub data dir>/run/admin.sock, or ADMIN_SOCKET_PATH, under umask 0077: directory 0700, socket 0600, owned by its OS user. It refuses to listen, naming ADMIN_SOCKET_PATH, if the directory is wider or has another owner, or the path exceeds the OS limit (104 bytes on macOS, 108 on Linux). It never falls back to /tmp, and removes a stale socket only after a failed connect.

- [ ] Another OS user gets EACCES. `ui doctor` reports the path length and warns when a worker runs as the hub's user.

Traces: DEC-07, DEC-38; S5, V10; OQ-17, OQ-18.

**AUTH-10 — Enrollment poll binding** · Must · M1

POST /api/v1/enrollments/redeem must set a new 128-bit poll token in an HttpOnly __Host-enroll cookie (Max-Age 300), stored as SHA-256. Only that cookie authorizes GET /api/v1/enrollments/redeem/status. On 'confirmed', the first poll creates the device and session, sets the AUTH-05 cookies and deletes __Host-enroll. On 'refused' or expiry, the hub deletes the pending credential.

- [ ] A second browser that polls with the same secret after confirmation gets 401 and no cookie.

Traces: DEC-12, DEC-13; ENROLL-06; S5, T5, T6.

### 6.6 Real-time events

**EVT-01 — Stream tickets** · Must · M1

POST /api/v1/stream/tickets must return a 128-bit ticket: single use, valid 30 s, bound to the session and device. GET /api/v1/stream needs the cookie, the ticket and Sec-Fetch-Site: same-origin. A same-origin fetch() sends no Origin, so the hub checks Origin only when present. A session may hold 3 streams and the hub 50; a new stream closes the oldest.

- [ ] A reused, expired or foreign ticket gets 401; a cross-site request gets 403. The real Console opens the stream in each QA-04 engine.

Traces: DEC-20; S11, T24.

**EVT-02 — Hello, heartbeat, resume and resync** · Must · M1

The first event must be hello, then heartbeat every 15 s. Ids are '<bootEpoch>-<seq>' (bootEpoch: start time in ms). The hub buffers the last 1,000 events. The Console reads the stream with fetch(), so a reconnect sends Last-Event-ID with a new ticket. A known id replays the gap; otherwise resync.required makes the Console refetch.

- [ ] A restart gives resync.required (epoch_changed). A 10-event gap replays 10 events in order.

Traces: DEC-20; CG-13, M4.

**EVT-03 — M1 events, content-free** · Must · M1

The hub must emit the M1 events below with exactly these fields, never intents, output, names or addresses.

- [ ] A schema test checks every payload; canary names never reach the stream.

Traces: DEC-27; S13, S27.

**EVT-04 — M2 events** · Must · M2

The hub must emit approval.updated, approval.expiring, hub.paused and hub.resumed, under the same rule.

- [ ] approval.expiring arrives 120 s ±5 s before the deadline.

Traces: DEC-18, DEC-37.

**EVT-05 — Authorization and closing** · Must · M1

The hub must re-check the session before each write. It sends session.revoked and closes the stream within 1 s of logout, revocation, expiry, panic, `ui reset` or `ui set-origin` (DEV-08). It closes a stream with more than 256 KiB queued.

- [ ] A slow-consumer test sees the close, then a clean reconnect and resync.

Traces: DEC-13, DEC-37; S19.

| Event | Payload (M2 events marked) |
|---|---|
| hello | apiVersion, hubVersion, uiBuild, bootEpoch, serverTime, lastEventId |
| heartbeat | serverTime |
| resync.required | reason: epoch_changed or gap_too_large |
| inbox.changed | approvals, pairings, reviews, total |
| approval.requested | taskId, source, expiresAt |
| approval.updated, approval.expiring (M2) | taskId, expiresAt |
| approval.resolved | taskId, outcome (approved, denied, expired, cancelled), actorKind (device, cli, telegram, system), actorName, surface, at |
| pairing.requested | requestId, expiresAt |
| pairing.resolved | requestId, outcome (approved, rejected, expired, abandoned), actorKind, at, nodeId? |
| review.requested; review.resolved | agentRef; agentRef, outcome (approved, rejected), actorKind, at |
| task.created; task.updated | taskId, source, state; taskId, state, updatedAt |
| task.output | taskId, bytesTotal, updatedAt; at most once per 2 s per task |
| worker.online, worker.offline | nodeId, at; offline adds reason |
| worker.revoked; worker.health | nodeId, actorKind, at; nodeId, kind (flapping, auth_failed, heartbeat_missed), at |
| agent.changed | agentRef, change (declared, trusted, untrusted, quarantined, approved, rejected, removed) |
| policy.changed | version, actorKind, at |
| hub.paused; hub.resumed (M2) | actorKind, at, cancelRunning; actorKind, at |
| device.changed | deviceId, change (added, revoked, renamed) |
| security.alert | kind (new_device, rate_limited, enrollment_failed), at |
| session.expiring; session.revoked | expiresAt; reason (logout, revoked, expired, panic), then the stream closes |

actorName is a device label, 'cli', 'telegram' or 'system'.

### 6.7 Data model

The database is hub/data/anyagent.db (SQLite). Today it holds nodes, pair_codes, agents, sessions, default_agents, approval_config, tasks and mcp_tokens (V9). Phase 0 changes are additive (MIG-05). vapid.json and webhook.key are files in <data dir>/secrets/ (M2).

| Table | Change | Milestone |
|---|---|---|
| schema_migrations | New: version, name, applied_at | Phase 0 |
| operator_policy | New: scope_kind (source, agent), scope_key, mode (off, routed, always; ask for agents), timeout_s, version, updated_at, updated_by | Phase 0 |
| approval_config | Copied into operator_policy, never written again, dropped later | Phase 0 |
| tasks | Add requested_by, retry_of, intent_sha256, gate_reason, approval_requested_at, approval_expires_at, approval_extended_s, decided_at, decided_by, decision_surface, decision_hash, output_bytes. Index status, created_at, source, (node_id, status) | Phase 0 |
| task_output | New: task_id (deleted with the task), tail, bytes_total, truncated, updated_at | Phase 0 |
| pair_requests | New: request_id, conn_id, code_id, public_key, key_fingerprint, declared_name, declared_description, remote_addr, forwarded_for, status (pending, approved, rejected, expired, abandoned), created_at, expires_at, decided_at, decided_by, node_id | Phase 0 |
| pair_codes | Add code_sha256, label, created_by, status (unused, redeemed, burned), redeemed_at. The code column holds an opaque id, never a code | Phase 0 |
| sessions (agent sessions) | Add surface (cli, telegram, mcp, a2a), owner, task_id and a unique index; chat_id stays | Phase 0 |
| default_agents | Add surface and a unique index; chat_id stays | Phase 0 |
| agents | Add rejected_hash, rejected_at, approved_at, approved_by, trusted_at, trusted_by | Phase 0 |
| nodes | Add key_fingerprint, last_seen_at, last_remote_addr, worker_version | Phase 0 |
| presentations | New: presentation_id, kind, target, decision_hash, surface, created_at, expires_at, used_at | Phase 0 |
| operator_audit | New, append-only: seq, t, actor_kind (cli, telegram, console, system), actor_id, actor_name, session_hash, source_ip, user_agent, action, target, decision_hash, outcome, prev_hash, entry_hash. No intents, results or secrets | Phase 0 |
| hub_state | New key-value table: paused, paused_by, paused_at, auto_approve_consumed, Telegram status ids, policy_version; canonical_origin and uiBuild from M1 | Phase 0 |
| idempotency_keys | New: key, actor, route, request_sha256, status_code, response_json (secrets withheld), created_at | Phase 1 |
| local_metrics_daily | New: day, metric, surface, value | Phase 1 |
| mcp_tokens | Add created_by, created_via (cli or console) | Phase 1 |
| ui_credentials | New: credential_id, public_key, sign_count, aaguid, transports, backup_eligible, backup_state, label, rp_id, created_at, last_used_at, enrolled_via | M1 |
| ui_devices | New: device_id, label, first_credential_id, platform_summary, created_at, last_seen_at, revoked_at | M1 |
| ui_sessions | New: session_sha256, device_id, credential_id, created_at, last_seen_at, idle_expires_at, absolute_expires_at, last_uv_at, ip, user_agent, revoked_at | M1 |
| ui_enrollments | New: enrollment_id, secret_sha256, poll_token_sha256, created_by, created_at, expires_at, failed_attempts, status (open, registered, confirmed, refused, expired), pending_credential, device_name, sas | M1 |
| hub_events | New: persisted hub events; optional backfill from events.log, which continues | M1 |
| push_subscriptions | New: subscription_id, device_id, endpoint, p256dh, auth, kinds, created_at, confirmed_at, last_success_at, last_failure_at, failure_count, disabled_at | M2 |
| push_tests; notifications; notifier_status | New: test_id, subscription_id, sent_at, confirmed_at; notification_id, kind, target_kind, target_id, created_at, channels, opened_at; last result per channel | M2 |
| mcp_audit | New: seq, t, tool, token_label, outcome, duration_ms, task_id, agent, node, intent_hash, indexed on t, token_label, agent and outcome; optional backfill from audit.log, which continues | M3 |

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| DATA-01 | The hub must keep WebAuthn challenges (2 min), stream tickets (30 s) and the SSE buffer (1,000 events) in memory only. | Must | M1 | A database dump and a backup after enrollment hold no challenge or ticket. | DEC-13; S7 |
| DATA-02 | The hub must create mcp_audit with its indexes. | Must | M3 | The first page of a search over 100,000 rows takes under 300 ms on a Raspberry Pi 4-class host. | DEC-31; S18 |
| DATA-03 | An hourly sweeper must apply the retention table, never to pending, queued or running tasks. Pruning operator_audit writes one entry with the count. | Must | Phase 0 | A clock-controlled test per row. A pending task older than 30 days stays. | DEC-22; OQ-11, OQ-43 |
| DATA-04 | operator_audit must chain: entry_hash = SHA-256 of prev_hash, then the RFC 8785 JSON of the other fields. The first entry uses 32 zero bytes; after pruning, the oldest row is the anchor. | Must | Phase 0 | A changed, deleted or reordered row fails verification there. | S18 |
| DATA-05 | anyagent.db must hold no hub credential in plaintext: pair codes, enrollment secrets, poll tokens, sessions and token values are SHA-256 only. Intents, output tails and push subscription keys stay sensitive. | Must | Phase 0 | A canary scan of a database copy, idempotency_keys included, finds no credential. | DEC-32; S23, T25 |

| Data | Kept for | Notes |
|---|---|---|
| Finished tasks and task_output | 30 days after the last update | Today the hub deletes every task 30 days after creation, whatever its state (hub/src/db.ts:616-618; hub/src/index.ts:34, :98). DATA-03 limits this to finished tasks |
| hub_events, notifications, push_tests, decided pair_requests | 30 days | events.log keeps rotating at 5 MB × 3 (hub/src/events.ts:15) |
| idempotency_keys | 24 hours | |
| local_metrics_daily | 180 days | CLI-25 clears it |
| operator_audit | OQ-11 (proposal: 1 year) | logs/operator-audit.log rotates like audit.log |
| mcp_audit | OQ-11 (proposal: 90 days) | audit.log keeps rotating at 10 MB × 5 (hub/src/audit.ts:38) |
| ui_sessions, pair_codes, presentations | Until use, expiry or revocation | |
| ui_enrollments | 24 hours after closing | |
| ui_credentials, ui_devices, push_subscriptions | Until removed or revoked | Revoked device ids stay blocked |
| hub.log | 10 MB × 5 files | hub/src/logger.ts:18-19 |

### 6.8 Migration

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| MIG-01 | The hub must apply numbered migrations at startup, each in one transaction, recorded in schema_migrations. Migration 0001 turns today's ALTERs (hub/src/db.ts:85-137, :177) into an idempotent baseline. A newer database version stops the hub: "This database was written by a newer hub." | Must | Phase 0 | Fresh, baseline and newer-version tests. | DEC-17; CG-14 |
| MIG-02 | Before migrating a non-empty database, the hub must write a VACUUM INTO snapshot to <data dir>/backups/ (mode 0600) and keep the last 3. With less free space than twice the database size, it stops and says why. | Must | Phase 0 | The snapshot opens and matches the old data. | DEC-32; CG-15 |
| MIG-03 | The first Phase 0 migration must map old settings as in the table below. | Must | Phase 0 | MIG-07. | DEC-17; V3, V4 |
| MIG-04 | On the first start after the upgrade, the hub must log the effective policy per source. The CLI, Telegram and the release notes say once that per-agent MCP tools were never gated under 'mcp', and how to change that. | Must | Phase 0 | The notice appears once per surface. | DEC-17; V4 |
| MIG-05 | Rollback window: Phase 0 migrations must only add tables, nullable or defaulted columns and indexes, and copy data. Legacy keys stay: pair_codes.code, sessions.session_id and chat_id, default_agents.chat_id. New code keeps writing chat_id and never writes approval_config. A later release rebuilds these tables and drops legacy ones. Rows written during a rollback are mapped again at the next upgrade. Pair codes created after the upgrade do not work after a rollback (release notes). | Must | Phase 0 | 09d68dd starts on a migrated database with its old behavior. | DEC-17 |
| MIG-06 | Downgrade beyond the window must use a snapshot or a backup; the release notes say later data is lost. | Must | Phase 0 | A restored snapshot runs on the old release. | DEC-32 |
| MIG-07 | Tests must use b854f33 and 09d68dd fixtures: chat 0 on 'mcp', the allowed Telegram chat on 'always', another chat on 'off', a trusted agent, default agents, a pending approval and a live pair code. | Must | Phase 0 | Gating is the same or stricter in every case. The approval keeps its remaining time; the pair code still works. | DEC-17; CG-14 |

| Before (per chat_id) | After Phase 0 |
|---|---|
| Chat 0 mode off, mcp or always (no row means off) | Sources cli, mcp and a2a: off, routed or always |
| The allowed user's Telegram chat mode | Source telegram: that mode |
| Several Telegram chat rows disagree | The most restrictive wins: always, then routed, then off |
| Rows for other chat ids | Ignored and listed once in the upgrade log |
| Mode 'mcp' | 'routed', same behavior; 'mcp' stays an alias with a notice |
| agents.trusted | Unchanged |
| default_agents for chat 0 and the allowed chat | surface cli and telegram |
| sessions | surface set; rows of tasks that no longer run are deleted |
| Fixed 5-minute timeout | 300 s per source on upgraded hubs; 900 s on new hubs (OWN-04) |
| pending_approval tasks | Deadline = last update + 300 s; if already past, 'Approval timed out' |
| Plaintext pair_codes rows | Hashed into code_sha256; code gets an opaque id. Live codes keep working |

### 6.9 Push and notifiers

Web Push follows RFC 8030 (delivery), RFC 8291 (encryption) and RFC 8292 (VAPID). There is no relay (DEC-24).

**PUSH-01 — VAPID keys** · Must · M2

The hub must create one P-256 VAPID key pair on first use in <data dir>/secrets/vapid.json (directory 0700, file 0600), never in the database or .env. hub_state keeps its fingerprint. If the key changes while subscriptions exist, the hub disables them with one warning, and SCR-37 asks each device to turn push on again.

- [ ] GET /api/v1/push/vapid-key returns only the public key. After vapid.json is deleted, old subscriptions are never used.

Traces: DEC-24, DEC-32; S20, CG-15.

**PUSH-02 — Encryption** · Must · M2

The hub must encrypt each payload with RFC 8291 'aes128gcm' on node:crypto only: a new P-256 key and 16-byte salt per message, one record of at most 4,096 bytes, and the RFC 8188 header. The VAPID JSON Web Token (JWT) uses ES256, the push service origin as audience and at most 12 hours of validity, cached per origin. The mode A subject is OQ-46.

- [ ] Unit tests reproduce the RFC 8291 example and its Appendix A intermediate values byte for byte. No npm package is added for push.

Traces: DEC-24, DEC-26; S20, P7, P19; OQ-46.

**PUSH-03 — Payload** · Must · M2

The plaintext must be at most 512 bytes: `{"v":1,"id":"<notification-id>","kind":"inbox|expiring|fleet|security|test","text":"<generic text>","badge":<count>}`. The id has 128 random bits. The text is a fixed CNT-07 string.

- [ ] A fuzz test over every kind finds no intent, agent, worker, host, label or code in the decrypted payload.

Traces: DEC-24; S20, T18.

**PUSH-04 — Time to live, urgency and topic** · Must · M2

The hub must send these headers, which the push service reads in plaintext. The Topic is opaque per subscription: the first 32 characters of base64url(HMAC-SHA-256(subscription auth secret, "anyagent-topic-v1|" + kind)). The TTL (time to live) is fixed per kind, never an item's deadline. A topic replaces an older undelivered message, so an offline phone gets one current count. PRIVACY.md lists Urgency and TTL as visible metadata.

| Kind | TTL, s | Urgency | Topic |
|---|---|---|---|
| inbox | 3,600 | high | opaque |
| expiring | 120 | high | none |
| fleet | 3,600 | normal | opaque |
| security | 86,400 | high | none |
| test | 300 | normal | none |

- [ ] A stub push service records the headers per kind. Two subscriptions get different topics for one kind.

Traces: DEC-24; P7, S20, T18.

**PUSH-05 — Push service responses** · Must · M2

On 201 the hub records last_success_at; on 404 or 410 it deletes the subscription. On 429, 5xx or a 10 s timeout it retries 3 times within the TTL (Retry-After, or 2 s, 10 s, 60 s). Other 4xx answers count as failures; 5 in a row disable the subscription. At most 4 sends run in parallel.

- [ ] A stub returns each status, and the row state matches.

Traces: DEC-24; CG-13.

**PUSH-06 — AIRGAP and network audit** · Must · M2

With AIRGAP=1 the hub must never start the Web Push sender: POST /api/v1/push/subscriptions gets 403, existing rows are disabled with one warning (OQ-47), and GET /api/v1/meta reports push as unavailable. An ntfy or webhook host that is not loopback or a literal private address (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7) stops the hub at startup, like the BOT_TOKEN check (hub/src/netlog.ts:70-74). With AUDIT_NETWORK=1, each send logs host, port, status and size, never the endpoint path.

- [ ] A test per refusal. No endpoint path appears in network.log.

Traces: DEC-10, DEC-24, DEC-34; S20, S21, T19; OQ-47.

**PUSH-07 — ntfy format** · Must · M2

The hub must send only generic text, the opaque id and the canonical origin:

```
POST <NOTIFY_NTFY_URL>                       (full topic URL)
Authorization: Bearer <ntfy-token>           (only when NOTIFY_NTFY_TOKEN is set)
Title: AnyAgent
Priority: 4                                  (3 for fleet and test)
Click: <canonical-origin>/n/<notification-id>
Content-Type: text/plain; charset=utf-8

1 item needs you
```

- [ ] A test server receives exactly this. PRIVACY.md says that the ntfy server sees the hub host name in Click.

Traces: DEC-03, DEC-24; M15, T18.

**PUSH-08 — Webhook format** · Must · M2

The hub must sign each webhook with HMAC-SHA-256. The key is 32 random bytes in <data dir>/secrets/webhook.key, created on first use and read only on the hub host. The hub follows no redirects and retries like PUSH-05.

```
POST <NOTIFY_WEBHOOK_URL>
Content-Type: application/json
AnyAgent-Delivery: <uuid>
AnyAgent-Signature: t=<unix-seconds>,v1=<hex HMAC-SHA256(key, "<t>.<raw body>")>

{"v":1,"id":"<notification-id>","kind":"inbox","text":"1 item needs you","badge":3,
 "at":"2026-11-26T10:42:00Z","url":"<canonical-origin>/n/<notification-id>"}
```

- [ ] A reference receiver accepts the signature and rejects one changed byte or a t older than 300 s.

Traces: DEC-24; S20.

Declarative Web Push (iOS 18.4 and later) stays out until OQ-22 confirms its encryption (UC-11). iOS push from a tailnet-only ts.net origin is unverified until SPK-01.

### 6.10 Packaging

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| PKG-01 | The hub build must compile hub/console/ with esbuild into hub/dist/console/, with content-hashed names and a manifest (path, size, SHA-256). uiBuild is the first 12 hex characters of the manifest's SHA-256. | Must | M1 | Two CI builds of one commit give identical manifests. | DEC-28; S22 |
| PKG-02 | At startup the hub must hash every Console file. A missing or changed file keeps the UI listener closed with one error; the rest of the hub runs. Hashed assets are cached for 1 year; the shell, manifest and sw.js use no-cache. | Must | M1 | One changed byte keeps the listener closed. | DEC-28; S22, T20 |
| PKG-03 | packaging/sea/build.sh must run the PKG-01 build and add one SEA (Single Executable Application) asset "console/<path>" per manifest file next to pty.node (packaging/sea/build.sh:98-117), before the blob step. The hub serves them from memory. Today the script bundles only cli/, and release.yml installs hub/ without building it (.github/workflows/release.yml:60). | Must | M1 | `anyagent ui assets` (CLI-31) prints hashes equal to console-manifest.json; the release check compares them. | DEC-28; CG-07 |
| PKG-04 | release.yml must publish console-manifest.json and a CycloneDX SBOM from `npm sbom` next to each binary's .sha256 (.github/workflows/release.yml:72-74, :101-112). | Must | M1 | A release check verifies every file. | DEC-26, DEC-28; S22 |
| PKG-05 | Container mode: compose must publish "127.0.0.1:3030:3030" and set UI_CONTAINER_MODE=1 and UI_BIND=0.0.0.0. The image exposes 3030. The hub logs that the host publish must stay on loopback. | Must | M1 | A compose test enrolls through `docker compose exec hub anyagent ui enroll`. `ui doctor` on the host fails when 3030 is published beyond loopback. | DEC-28; CG-07, V16 |
| PKG-06 | quickstart.sh, `anyagent quickstart` and setup.sh must write UI_ENABLED=1 only when they create hub/.env, and print the enroll step and the canonical URL. With an existing hub/.env they print the line to add. systemd and launchd need only new lines in hub/.env; the unit already allows writes to hub/data, which holds run/ and secrets/ (packaging/systemd/anyagent-hub.service:25). | Must | M1 | A new install prints `anyagent ui enroll`. Re-running each installer on a 09d68dd install leaves UI_ENABLED unset (QA-09). | DEC-08, DEC-28; OWN-09; V19 |
| PKG-07 | Install-path tests must cover quickstart.sh, `anyagent quickstart`, setup.sh, systemd, launchd, Docker compose and the SEA binary, each with stdin at /dev/null. | Must | M1 | Per path: the shell matches the manifest, and enrollment starts. | DEC-28; V1, V16 |
| PKG-08 | The admin client must be `anyagent` on every install path: the SEA binary, the source entry `node hub/dist/tools/anyagent.js`, and a shim in the hub image, with the socket in /app/data/run. quickstart.sh, setup.sh and packaging/install-service.sh install a PATH wrapper or print the line to add. Today hub/Dockerfile copies only dist, and quickstart.sh:129-131 never builds cli/. | Must | Phase 1 | `docker compose exec hub anyagent status` and, after quickstart.sh, `anyagent status` both work. | DEC-07, DEC-28; JRN-09; V1, V16 |
| PKG-09 | Headless install-path tests must run systemd, Docker compose and quickstart.sh with stdin at /dev/null and no BOT_TOKEN. | Must | Phase 1 | Per path: the hub starts, CLI-05 works over the socket, and CLI-08 approves a remote pairing (ARCH-07). | DEC-07; V1, V16 |
| PKG-10 | release.yml must publish signed build provenance (GitHub artifact attestations) for each SEA binary, console-manifest.json and the SBOM. The release checklist and `anyagent ui assets` name the verify command. | Must | M1 | `gh attestation verify` passes for every release file and fails for a rebuilt one. | DEC-26; S22, T20 |

### 6.11 Access modes and AIRGAP

| Mode | Passkeys | Web Push | Phone | With AIRGAP=1 | Needs internet for | Label |
|---|---|---|---|---|---|---|
| A Loopback | Yes, RP ID localhost | Hub-host browser only, when online | No | Works; push off | Nothing | None |
| B SSH (Secure Shell) tunnel | Yes, RP ID localhost | Desktop only, when online | Not supported | Works over a LAN (local area network) | Nothing | Preview |
| C Tailnet | Yes | Yes; iOS unverified until SPK-01 | Yes, the default (OWN-03) | Does not work | Tailscale control plane, Let's Encrypt, push; name in Certificate Transparency logs | Preview |
| D Own domain | Yes | Yes | Over LAN or VPN (virtual private network) | Does not work | ACME (automatic certificates), push | Preview |
| E Private CA (certificate authority) | Yes, after SPK-03 | Only when online with AIRGAP off | Only after SPK-03 | Works; push off | Nothing | Preview |
| F Container | As the host mode | As the host mode | Through C or D | Works on loopback | As the host mode | As the host mode |

Cross-device ("hybrid") sign-in always needs internet, because it uses vendor tunnel servers. Platform authenticators and FIDO2 (Fast Identity Online) security keys work offline (DEC-10, DEC-14).

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| MODE-01 | The hub must derive the mode (ACCESS-01) and report its capabilities from this matrix in GET /api/v1/meta, SCR-42 and `ui doctor`. | Must | M1 | One test per mode checks the values. | DEC-10; CG-04 |
| MODE-02 | With AIRGAP=1 in modes A, B, E and F, the hub must open no connection beyond loopback and configured private-range notifiers (PUSH-06). The browser loads nothing from another origin. | Must | M1 | In a CI network namespace without egress, enrollment, sign-in and Inbox work. The netlog audit and browser log show no other outbound attempt; a LAN ntfy target is allowed. | DEC-10, DEC-34; S21, UC-03 |
| MODE-03 | Every surface and document must state AIRGAP support per mode, never for all modes. | Must | M1 | A docs lint finds no blanket AIRGAP claim. | DEC-41; UC-03, V18 |

### 6.12 Frontend

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| FE-01 | The Console must use TypeScript, Preact and @preact/signals, hand-written CSS (Cascading Style Sheets) tokens, a hand-written router, an inline SVG (Scalable Vector Graphics) icon sprite from the set chosen in SPK-04, a vendored QR code encoder and esbuild. Konsta UI or Framework7 v9 replace this only under FE-05. | Must | M1 | The shipped runtime package set is {preact, @preact/signals, @preact/signals-core}, plus at most one more. | DEC-26; CG-11 |
| FE-02 | CI must enforce the budget: at most 4 shipped runtime packages, transitive ones included; initial JavaScript at most 120 KB gzip; CSS at most 40 KB gzip; offline shell at most 400 KB; at most 10 direct dev dependencies. | Must | M1 | A breach fails the build. | DEC-26; S22 |
| FE-03 | Every UI-listener response must carry `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types anyagent-sw`. The only policy, anyagent-sw, returns '/sw.js' from createScriptURL and throws for anything else; lint bans other policies (OQ-61). Also: X-Frame-Options DENY, X-Content-Type-Options nosniff, Referrer-Policy no-referrer, Cross-Origin-Opener-Policy and Cross-Origin-Resource-Policy same-origin, Strict-Transport-Security (1 year) on https, and a Permissions-Policy that sets camera, microphone, geolocation, payment, usb, serial, hid, bluetooth and display-capture to () and publickey-credentials-get, publickey-credentials-create, clipboard-write and web-share to (self). | Must | M1 | A header test per route; no inline script or style exists. Under these headers, passkey enrollment, sign-in, step-up, Copy, Share and service worker registration work in every QA-04 engine. | DEC-26; S3, S12 |
| FE-04 | Lint must ban innerHTML, outerHTML, insertAdjacentHTML, document.write, dangerouslySetInnerHTML, eval and new Function in Console sources. End-to-end tests fail on any securitypolicyviolation event. | Must | M1 | A planted sink fails CI. The cross-site scripting (XSS) corpus causes no violation. | DEC-27; S12, S13, T11 |
| FE-05 | SPK-04 must judge each stack on Safari (iOS 26 and 27), Chrome, Edge, Android Chrome and Firefox under the FE-03 headers, with service worker registration and a push subscription. A challenger wins only with zero CSP (Content Security Policy) and Trusted Types violations and no policy beyond anyagent-sw, the FE-02 budget, no runtime CDN (content delivery network) and a saving of at least 2 person-weeks. | Must | Phase 1 | A DEC entry records pass or fail per criterion. | DEC-26; CG-11, P14; OQ-07, OQ-61 |
| FE-06 | Console supply chain: CORE-22 rules and zero third-party origins. Subresource Integrity covers the script and stylesheet tags of the shell HTML. Lazy chunks rely on content-hashed names and the PKG-02 check (OQ-61). | Must | M1 | Every shell script and stylesheet tag has an integrity value, and every chunk is in the manifest. A scan of built assets finds no external URL except SVG namespace names. | DEC-26; S21, S22, T20 |

### 6.13 Service worker and offline

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| SW-01 | The service worker must precache only the manifest files, in the cache console-<uiBuild>. It answers navigations with the cached shell, never caches /api/ or a no-store response, and deletes other console-* caches on activation. The Console registers it through the anyagent-sw policy (FE-03). | Must | M1 | A cache dump after a session holds only manifest files. Registration works under the production headers in every QA-04 engine. | DEC-29; S27, P8 |
| SW-02 | Every API request must carry AnyAgent-UI-Build. When hello or a 426 shows another build, the Console blocks decisions and shows "Console updated — reload". A tap activates the new service worker and reloads. | Must | M1 | An old build sends no decision and reaches the new build in one reload. | DEC-20; CG-13 |
| SW-03 | On logout and revocation the hub must send Clear-Site-Data: "cache", "storage", and the Console clears Cache Storage, Web Storage and IndexedDB itself, because support varies. The device cookie stays, so SCR-01 can say "This device was revoked." | Must | M1 | After logout, Back and an offline launch show no hub data. | DEC-29; S7, S27 |
| SW-04 | When the hub is unreachable at launch, the cached shell must show SCR-04 "Offline — cannot reach your hub". While running, the Console keeps data in memory with "Last updated 10:41", disables decisions, queues nothing, and retries after 1 s, 2 s, 5 s, then every 15 s. | Must | M1 | A network cut during an open approval sheet sends nothing; the reconnect resyncs. | DEC-20, DEC-29; M5 |
| SW-05 | On push, the service worker must always show a notification, tagged with its kind, so a newer one replaces the older. It shows the payload text only if it equals a CNT-07 string of this build, else the CNT-07 fallback "AnyAgent: open the Console". A tap opens /n/<id> (SCR-07); setAppBadge sets the count. A Console opened with an Inbox count of 0 closes shown inbox notifications (getNotifications()). Every push must show a notification, so the hub never pushes only to clear. | Must | M2 | A forged payload text shows the fallback. A second inbox push replaces the first. iOS support for tags and getNotifications() is unverified until SPK-01. | DEC-24; P7, T18 |
| SW-06 | localStorage, sessionStorage and IndexedDB must hold no session, token, intent, output or name; only allowlisted preference keys. | Must | M1 | A storage dump after the end-to-end run holds only allowlisted keys. | DEC-29; S7 |

### 6.14 Backup, restore and host moves

| Data | Location | Default backup | With --include-secrets |
|---|---|---|---|
| Workers, agents, tasks with intents and output tails, policy, operator log, passkey public keys, devices, push subscriptions | data/anyagent.db | Yes, by VACUUM INTO | Yes |
| ui_sessions, ui_enrollments | data/anyagent.db | In the file; deleted on restore | Same |
| Operator context | data/context.md | Yes | Yes |
| WS_SECRET, MCP_TOKEN, BOT_TOKEN, NOTIFY_NTFY_TOKEN and all settings | hub/.env | No | Yes, with a warning |
| VAPID private key, webhook key | data/secrets/ | No | Yes, with a warning |
| hub.log, audit.log, events.log, operator-audit.log | logs/ | No | No |
| Challenges, tickets, SSE buffer | Memory | Never | Never |

Every backup is sensitive. Output tails may hold secrets an agent printed (OWN-05). OPERATIONS.md, PRIVACY.md and the runbook say so. Today docs/OPERATIONS.md:146-159 says the database holds no secrets, but pair_codes keeps live codes in plain text (hub/src/db.ts:64-69). DATA-05 fixes the credential part.

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| OPS-01 | `anyagent backup [--out <file>] [--include-secrets]` (CLI-23; loopback-only POST /api/v1/admin/backup, or SQLite directly when the hub is stopped) should write one archive (mode 0600): snapshot, context.md and a manifest with versions, canonical origin, VAPID fingerprint and a SHA-256 per file. | Should | Phase 1 | The archive verifies. Without the flag it holds no .env or secrets/. | DEC-32; CG-15, T25 |
| OPS-02 | `anyagent restore <file>` (CLI-24) should refuse while the hub runs, verify the hashes and refuse a newer schema. It keeps the old database as anyagent.db.pre-restore-<time in UTC, Coordinated Universal Time>, deletes all ui_sessions and ui_enrollments, and keeps device ids revoked in the old database blocked. It lists passkeys and devices the old database no longer had and asks y/N to keep them (default: remove). The next start writes 'audit.restored' with that list. | Should | Phase 1 | Round-trip and refusal tests. A device revoked after the backup stays blocked after restore (QA-12). | DEC-13, DEC-32; CG-15, S19, T22 |
| OPS-03 | When the restored canonical origin differs from UI_PUBLIC_URL, the hub must refuse to start and name `anyagent ui set-origin` (ACCESS-08; proposal, OQ-35). A different VAPID fingerprint triggers PUSH-01. | Must | M3 | A same-origin restore keeps passkeys; a new origin forces re-enrollment. | DEC-09, DEC-32; CG-06, CG-15; OQ-35 |
| OPS-04 | OPERATIONS.md must hold the runbook below, and CI must run both paths in containers. | Must | M3 | Same-origin and new-origin runs pass. | DEC-32; CG-15 |

Host-move runbook (JRN-16):

1. Old host: `anyagent backup --out <file> --include-secrets`. Stop the hub.
2. Copy the file over a private channel, and delete it afterwards.
3. New host: install the same hub version. With the hub stopped, run `anyagent restore <file>`.
4. Same canonical origin, for example when the tailnet name moves with the machine: start the hub. Passkeys and push keep working; each device signs in again.
5. New origin: run `anyagent ui set-origin <https-url>`, start the hub, enroll each device (CLI-26) and turn push on again.
6. Point each worker at the new HUB_PUBLIC_WS_URL (OQ-31). Node identities survive, so no new pairing is needed.

### 6.15 Open questions

This section depends on OQ-05, OQ-06, OQ-07, OQ-11, OQ-13, OQ-16, OQ-17, OQ-18, OQ-21, OQ-22, OQ-31, OQ-35, OQ-36 and OQ-38. It raised OQ-43 (a configurable retention period, DATA-03), OQ-44 (API-05), OQ-45 (API-04, now proposed as the task_trust kind), OQ-46 (PUSH-02) and OQ-47 (PUSH-06). It adds two questions to the global list:

- OQ-60: record the API-04 kind table as an extension of DEC-19. It adds a kind for every DEC-12 step-up action, adds definitionHash, source and gateReason to 'task', and answers OQ-38 and OQ-45.
- OQ-61: amend DEC-26. Allow one Trusted Types policy, anyagent-sw, for service worker registration (FE-03). Limit Subresource Integrity to the shell's script and stylesheet tags (FE-06).

## 7. Quality attributes

### 7.1 In short

> - **Security gates each release.** Controls S1–S30 map to SEC ids and tests. The baseline is the Application Security Verification Standard (ASVS) 5.0 Level 2. Remote modes stay "Preview" until an independent review (DEC-33).
> - **Privacy:** no telemetry. Each outbound flow names what each party sees.
> - **Performance on a Raspberry Pi 4-class hub:** cold start in 3 s, lists in 200 ms, events within 1 s.
> - **Reliability:** approvals survive restarts, and each decision applies once.

Abbreviations: see the Glossary. "Untrusted text" is any string from a worker, an agent, or a Model Context Protocol (MCP) or Agent2Agent (A2A) client (DEC-27).

### 7.2 Security

Whoever controls AnyAgent Console (the Console) can run code on every paired worker (T1, S29). So a milestone ships only when the ASVS checks for its endpoints pass.

#### S1–S30 traceability

SEC-NN covers SNN through the listed requirements, complete by the listed milestone. Test names carry the S or V id.

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| SEC-01 | A session on every non-public route: ARCH-03, ENROLL-07. | Must | M1 | `S1 route-auth`. | DEC-12; T1 |
| SEC-02 | Own loopback listener: ARCH-01, ARCH-02, PKG-05. | Must | M1 | `S2 bind-matrix`. | DEC-08; M10 |
| SEC-03 | Transport Layer Security (TLS) 1.2 or later (1.3 preferred) when the hub terminates TLS (mode E). HTTP Strict Transport Security (HSTS) on every https origin, even behind an http proxy hop (FE-03, ACCESS-04, PRIV-04). | Must | M1 | `S3 tls`: TLS 1.1 fails; `tailscale serve` sends HSTS. | DEC-10; T14 |
| SEC-04 | Passkeys with user verification (UV) only: AUTH-01, AUTH-02, AUTH-04. | Must | M1 | `S4 credentials`. | DEC-11; T3 |
| SEC-05 | Root of trust on the hub host: ENROLL-01, ENROLL-05, ENROLL-13, AUTH-03, AUTH-09. | Must | M1 | `S5 enroll`. | DEC-07; T5 |
| SEC-06 | Short authentication string (SAS), address and user agent when adding a device (ENROLL-12). No QR (Quick Response) code on public pages. Native part: NAT. | Must | M3 | `S6 add-device`. | DEC-04; T5 |
| SEC-07 | Server-side sessions: AUTH-05, AUTH-06, SW-06, DEV-07. | Must | M1 | `S7 session`. | DEC-13; T6 |
| SEC-08 | Proof-of-possession tokens: NAT. | Must | Phase 2 | Mobile Application Security Verification Standard (MASVS) Level 2. | DEC-04 |
| SEC-09 | Cross-site request forgery (CSRF) defense: API-02, AUTH-05. | Must | M1 | `S9 csrf`. | T7 |
| SEC-10 | No cross-origin resource sharing (CORS): API-02. | Must | M1 | `S10 cors`. | T9 |
| SEC-11 | Host and Origin allowlists, stream tickets: ARCH-04, CORE-13, EVT-01, ACCESS-02. | Must | M1 | `S11 rebinding`. | DEC-09; T8, V10 |
| SEC-12 | Headers: FE-03, FE-04. | Must | M1 | `S12 headers`. | DEC-26; T10 |
| SEC-13 | Untrusted text as text: DS-16, DS-24, FE-04, API-06, CORE-18. | Must | M1 | `S13 xss-fuzz` (QA-05). | DEC-27; T11 |
| SEC-14 | Step-up: AUTH-07, DEV-05, DEV-06 (M1); INBOX-07, INBOX-08, PAIR-07, REVIEW-03, REVIEW-05, TASK-06, PANIC-06 (M2); TOKEN-04, TOKEN-06, ENROLL-12, CONF-05, CONF-07 (M3). | Must | M3 | `S14 auth-matrix`: 428 without AnyAgent-Confirm; replays fail. | DEC-12, DEC-19; T16 |
| SEC-15 | One decide(): API-04, CORE-04, AUTH-08. | Must | M2 | `T17 race` (QA-03). | DEC-19; T17 |
| SEC-16 | Full display, deny on timeout, flood limit: INBOX-05, REVIEW-02, PAIR-04, PAIR-05, TG-04, CORE-03, SEC-32. | Must | M1 | `S16 full-view`: a 5,000-character intent shows whole. | DEC-21; T16 |
| SEC-17 | Rate limits: API-08, ENROLL-02, CORE-06, SEC-32. | Must | M1 | `S17 limits`. | T15; OQ-21 |
| SEC-18 | Operator log: CORE-15, DATA-04, AUDIT-01..AUDIT-04. | Must | M3 | `S18 chain`: an edited row fails CLI-18. | T21 |
| SEC-19 | Immediate revocation; panic with UV: CORE-11, DEV-08, PANIC-07, REL-08. | Must | M2 | REL-08; the panic test. | DEC-37; V8 |
| SEC-20 | Content-free Web Push: NOTIF-04, PUSH-01..PUSH-06. | Must | M2 | The PUSH-02 and PUSH-03 tests. | DEC-24; T18 |
| SEC-21 | No third-party origins; AIRGAP fixed: CORE-19, FE-06, MODE-02, DEV-03. | Must | M1 | `S21 egress`. | DEC-34; V18 |
| SEC-22 | Supply chain: CORE-22, FE-02, FE-06, PKG-01, PKG-04. | Must | M1 | `S22 supply`. | DEC-26; CG-11; OQ-55 |
| SEC-23 | Log hygiene: CORE-14, AUDIT-09, OBS-05. | Must | M1 | `V11 log-scan`: a canary per secret class. | DEC-35; V11 |
| SEC-24 | Proxy trust: CORE-12, ARCH-04, PAIR-10. | Must | M1 | `V10 proxy`. | T13, V10 |
| SEC-25 | One hub-wide policy: CORE-01, CORE-02 (Phase 0), CONF-03. | Must | M1 | `V3-V4 policy matrix`. | DEC-16; T26 |
| SEC-26 | Minimal unauthenticated surface: CORE-13, OBS-04, ARCH-01. | Must | M1 | `S26 health`; the Console listener gives 404 for /.well-known/agent-card.json. | T27 |
| SEC-27 | Device hygiene: API-02, SW-01, SW-03. Native part: NAT. | Must | M1 | `S27 device-data`. | DEC-29; T28 |
| SEC-28 | Deny, cancel, pause and panic without step-up: INBOX-09, TASK-05, PANIC-05, PANIC-07, PAIR-08. | Must | M2 | `S14 auth-matrix`. | DEC-12 |
| SEC-29 | ASVS and review: SEC-31, SEC-33, SEC-34, QA-01..QA-14. | Must | M3 | The SEC-31 map is complete. | DEC-33 |
| SEC-30 | Tokens shown once, MCP_TOKEN never: TOKEN-04, TOKEN-06, TOKEN-07. | Must | M3 | `S30 token`. | DEC-38; T25 |

#### Deviations

- **S2 (DEC-08):** a non-loopback bind may start with no passkey. Then only the shell, GET /api/v1/meta and enrollment redemption answer (ENROLL-07).
- **S6, S8, S27 (DEC-04):** native parts wait for Phase 2 (gated).
- **S7 (AUTH-05):** on http://localhost, cookies may lose the __Host- prefix (OQ-06).
- **S12 (FE-03):** S12 allows the camera on a QR-scan view; FE-03 denies it everywhere.
- **S14 (DEC-12):** rejecting a pairing needs session+uv, not step-up (S28).
- **S17 (OQ-54):** MCP and A2A submission has no rate limit. SEC-32 and the queue limit (hub/src/manager.ts:192) cap the backlog.
- **S19 (DEC-37):** panic ends other sessions but does not block their devices (PANIC-07). A thief who can unlock the phone signs in again until its passkey is removed (DEV-06).
- **S20 (DEC-24):** with AIRGAP=1, push turns off and the hub still starts (PUSH-06; OQ-47).
- **S21 (DEC-10; UC-03):** offline use works only in modes A, B, E and F.
- **S26 (DEC-38):** S26 allows loopback or a token; HEALTH_LOOPBACK_ONLY offers loopback only (OBS-04).

#### ASVS scope, flood limit and threat model

**SEC-31 — ASVS 5.0 Level 2 map** · Must · M1

The threat model (DOC-08) must map each in-scope ASVS requirement to a test or a recorded exception. In scope: chapters 1–8 (5 only for exports and backups) and 11–16. ASVS chapter numbers are not V ids.

- [ ] Each in-scope requirement has a passing test or a DEC risk acceptance. M2 and M3 repeat this for new endpoints.

Traces: DEC-33; S29.

**SEC-32 — Approval flood limit** · Must · Phase 1

The hub must allow at most 20 pending approvals per source and 10 per scoped token (proposal, OQ-54). The next gated task fails at once with "Too many approvals waiting" (security.alert from M1). MCP and A2A clients see this (COMPAT-05). Today the gate (hub/src/manager.ts:167-186) returns before the queue check (:188-195), so nothing caps approvals. No V statement covers this, so it waits for Phase 1 (DEC-40).

- [ ] With 20 MCP approvals pending, the 21st gated call fails at once. The 20 stay decidable in the hub REPL (read-eval-print loop), CLI-07 and Telegram.

Traces: DEC-18, DEC-40; S16, S17, T15; OQ-54.

| New threat | Mitigation | Residual risk |
|---|---|---|
| An Apple or Google account takeover yields a synced passkey (CG-05). | DEV-03, DEV-09, `ui reset`. | Panic cannot stop it (DEC-37). |
| Anyone who reaches port 8080 may send one `pair` message without WS_SECRET. | 128-bit codes, a 10 s limit, rate limits (OQ-21). | WS_SECRET is clear text over ws:// (DEC-21). |
| Any process of the hub's operating system (OS) user can use the admin socket. | Modes 0700 and 0600 (AUTH-09). | No peer check (OQ-18). |
| An agent running as the hub's OS user can approve its own task. | ACCESS-03 warning; separate users (DOC-06). | Only the OS boundary. |
| Cookies ignore ports: in modes A and B, any http://localhost:<port> server, such as an agent's dev server, gets the session cookie. | A Console-only browser profile (DOC-09); a QA-04 case. | Session-level access until the idle timeout. |
| Output returned to callers can carry prompt injection. | A 4 KiB cap and a marker line (ARCH-06; OQ-13). | Phase 0 decision. |

**SEC-33 — Book the independent review** · Must · M2

The project must apply to a community audit program during M1 and hold a paid quote by the M2 exit. The review covers the Console listener and bundle, authentication, decide(), pair-code admission, the admin socket and push.

- [ ] The M2 exit records both, or the OWN-06 fallback, in a DEC entry.

Traces: DEC-33, OWN-06; S29, M10, CG-10; OQ-09.

**SEC-34 — The review sets the labels** · Must · M3

The hub must call a mode Supported only when the review covered it and no high or critical finding is open. Otherwise modes B–E stay Preview (ACCESS-09).

- [ ] GET /api/v1/meta, SCR-42 and `ui doctor` show the same label. Each finding is fixed or risk-accepted in a DEC entry.

Traces: DEC-33; S29, T1.

### 7.3 Privacy and data flows

PRIVACY.md promises "no analytics, telemetry, or external API calls" (docs/PRIVACY.md:5) but does not mention AIRGAP (V18). The Console keeps the promise (DEC-31). All flows below are opt-in; retention follows DATA-03.

| Data | Holds | View and delete |
|---|---|---|
| Tasks, output tails | Intents, results, errors; a 64 KiB output tail that may hold printed secrets | SCR-15, SCR-16; CLI-14; TASK_OUTPUT_CAPTURE=0 |
| Operator log | Actor, device, session hash, address, user agent, action | SCR-31; append-only |
| Devices, sessions | Label, platform, address, user agent | SCR-24; CLI-27 |
| Passkeys | Public key, authenticator model, flags | SCR-26; CLI-28 |
| Push subscriptions | Endpoint, keys | SCR-37; CLI-33 |
| MCP and A2A audit | Tool, token label, outcome, intent hash | SCR-32 |
| Local metrics | Daily counts | SCR-41; CLI-25 |

| Outbound flow | Party | What it sees | With AIRGAP=1 |
|---|---|---|---|
| Web Push (M2) | Apple; Google Firebase Cloud Messaging (FCM), Android Chrome included; Mozilla | Endpoint, timing, size, urgency, the Voluntary Application Server Identification (VAPID) subject; ciphertext only (P19) | Off (PUSH-06) |
| ntfy, webhook (M2) | The chosen server | Generic text, an opaque id, the hub's host name | Loopback or private address only |
| Tailscale (mode C) | Its coordination server | Device and tailnet metadata | Unusable |
| Certificates (modes C, D) | The issuer, then everyone | The host name, in Certificate Transparency (CT) logs for good | Unusable |
| Synced passkeys | Apple or Google | The account joins the login path (DEC-13) | Local sign-in works |
| Hybrid sign-in | The vendor's tunnel service | Connection metadata | Unavailable |
| Telegram (as before) | Telegram | Messages, now with MCP and A2A approvals and full intents (TG-02, TG-04); never MCP tokens or WS_SECRET | The hub refuses to start (hub/src/netlog.ts:70-74) |

PRIVACY.md's AIRGAP truth table is the last column, plus the mode and authenticator matrices (MODE-01, COMPAT-02) from M1. The guard covers only Transmission Control Protocol (TCP) connections from the hub process (DEC-34). AIRGAP=1 in hub/.env is ignored until CORE-19 (V18).

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| PRIV-01 | The hub and the Console must send nothing to the project or to any analytics service. | Must | M1 | A packet capture with notifiers off shows only the canonical origin. | DEC-31; S21 |
| PRIV-02 | PRIVACY.md must publish the existing data-table rows, the DATA-03 periods and the AIRGAP truth table. | Must | Phase 0 | A docs test finds each table with operator or task data. | OQ-11; V18 |
| PRIV-03 | A release that adds a flow or a stored field must update PRIVACY.md. | Must | Phase 0 | A docs test finds each shipped notifier and mode. | DEC-24; S20 |
| PRIV-04 | In modes C and D, NETWORKING.md and `ui doctor` must say that CT logs publish the host name, and suggest a neutral name. | Must | M1 | Only modes C and D print it. | OWN-03; S3, P24 |
| PRIV-05 | PRIVACY.md, CONSOLE.md and the threat model must explain the synced-passkey trust chain and the device-bound option (DEV-09). | Must | M1 | The text names `ui reset`. | DEC-13; CG-05 |
| PRIV-06 | The hub must delete data through the paths in the data table, and all Console data with `ui reset`. | Must | M1 | No rows remain, except blocked device ids (OQ-57). | DEC-31 |

### 7.4 Performance

The reference hub is a Raspberry Pi 4 Model B (4 GB) on the linux-arm64 Single Executable Application (SEA) binary (.github/workflows/release.yml:36-37). The reference phone is the slowest in the QA-14 inventory. The fixture holds 10,000 tasks (2,000 with 64 KiB tails), 20 workers, 100 agents and 50,000 hub events.

Budgets are checked on the reference hub at each milestone exit. Shared continuous integration (CI) runners vary too much for timing gates. CI fails a change only on query counts, bundle sizes, or medians of 5 or more runs against a same-runner baseline.

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| PERF-01 | The Console must draw the Inbox from an initial bundle of at most 120 KB gzip JavaScript and 40 KB gzip style sheets. | Must | M1 | A cold start loads only the shell, the bundle, the icon sprite and application programming interface (API) calls. | DEC-26 |
| PERF-02 | The installed Console must show live Inbox rows within 3 s of a cold start, and within 1 s on return to the foreground. | Must | M1 | Median of 10 runs in mode C on the reference phone. | DEC-01; P8 |
| PERF-03 | List endpoints must answer within 200 ms at the 95th percentile (p95). | Must | M1 | 1,000 requests per list endpoint from 5 clients. | DEC-27 |
| PERF-04 | An event must reach each Server-Sent Events (SSE) stream within 1 s of its commit. | Must | M1 | p95 at 20 events/s with 5 streams. | DEC-20 |
| PERF-05 | With UI_ENABLED=1 and 5 streaming sessions, the hub must use at most 40 MB more memory than with UI_ENABLED=0. | Must | M1 | After 30 min of steady state. | DEC-08 |
| PERF-06 | Output capture must cost at most 5% of one core on the gateway path. | Must | Phase 0 | 1 MiB/s for 120 s, with capture on and off. | DEC-22; V13 |
| PERF-07 | The SCR-32 search and the SCR-31 filter must return a first page within 300 ms over 100,000 rows. | Must | M3 | The DATA-02 query. | DATA-02 |

### 7.5 Reliability

The database row is the truth (DEC-18, DEC-20). Push and Telegram are best effort. The Inbox, the headless command-line interface (CLI, through CLI-07) and the event stream are the guarantee.

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| REL-01 | A pending approval must stay visible on every surface across restarts, until it is decided, expired or canceled. | Must | Phase 0 | `kill -9` at 100 random points: each approval is pending or expired; none failed with "Hub restarted". | DEC-18; V5, M4 |
| REL-02 | The hub must emit task.pending_approval, approval.requested and the enabled notices for every approval, A2A included. | Must | M2 | One notice per enabled channel (NOTIF-07 aside). | DEC-24; V5 |
| REL-03 | A surface must show Applied only after the commit. Other surfaces show who decided, where and when. | Must | M2 | A response lost after the commit shows "Failed (try again)"; the retry replays the receipt. | DEC-20; CG-13 |
| REL-04 | Each write must apply at most once. CLI retries reuse their Idempotency-Key (API-03), keys survive restarts, and presentation ids are single use. | Must | Phase 1 | A retried CLI call and a double-tapped Telegram button apply once. | DEC-19; CG-13 |
| REL-05 | A restart must keep pending approvals, with their remaining time, and queued tasks. Pending pairing requests become `abandoned`; their codes stay valid until expiry, and the reconnecting worker asks again with the same key (PAIR-06). Only running and routed tasks fail. | Must | Phase 0 | `V5 restart` and `V9 pairing` pass; no pair code is lost or burned. | DEC-18, DEC-21; V5, V9 |
| REL-06 | The Console must reconnect with the SW-04 backoff, and at once in the foreground. It resumes with Last-Event-ID or refetches on resync.required. | Must | M1 | After a hub restart, 3 Consoles show Live with correct counts within 20 s. | DEC-20; CG-13 |
| REL-07 | The CLI must refuse writes when GET /api/v1/meta reports another major apiVersion. SW-02 covers the Console. | Must | Phase 1 | An old CLI reads but cannot write. | DEC-20 |
| REL-08 | Revoking a device, session, passkey or worker must close its streams or socket within 1 s. Tokens follow in M3 (TOKEN-06). | Must | M1 | Commit to close takes under 1 s; the next request fails. | JRN-07; S19, V8 |
| REL-09 | Notifier failures must never delay a decision. Sends run after the commit, and notifier_status records them (NOTIF-11). | Must | M2 | Decision time is unchanged with push and Telegram down. | DEC-20, DEC-24 |

| Failure | Hub behavior | Operator sees |
|---|---|---|
| Restart, approval open | Keeps it (REL-01) | The same countdown after Reconnecting |
| Restart, pairing request open | Marks it `abandoned` (REL-05) | A new request on reconnect |
| Crash inside decide() | Commits or rolls back | "Failed (try again)" |
| Network lost during step-up | Sends nothing; the challenge expires in 2 min | Disabled buttons that say why |
| Push service fails | 3 retries; a 404 or 410 deletes the subscription | A SCR-37 warning; the Inbox stays right |
| iOS clears storage | No change | Sign in again (NAV-07; OQ-23) |
| Tailscale down | The phone cannot connect | The CLI on the hub host works (DEC-09) |
| Disk full | Nothing applies | "Failed (try again)"; `ui doctor` fails |

### 7.6 Compatibility

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| COMPAT-01 | The Console must follow the DEC-39 browser policy: iOS 26–27 Home Screen app first, best effort to iOS 17.4 (ADP-07). | Must | M1 | QA-07 and QA-08 pass. | DEC-39; P7 |
| COMPAT-02 | The docs must publish the authenticator matrix below, with SPK-02 results. | Must | M1 | Each cell reads tested or untested. | DEC-14; CG-03; OQ-04 |
| COMPAT-03 | The hub must run on Linux and macOS (x64, arm64) under systemd, launchd, Docker, quickstart, SEA or source. Windows hubs are out of scope (OQ-17). | Must | M1 | PKG-07 passes per SEA target. | DEC-28 |
| COMPAT-04 | Workers and software development kits (SDKs) from 09d68dd must keep working with --secret pairing and the hub's busy-node guard. | Must | Phase 0 | An old worker pairs, runs and cancels next to new ones. | DEC-21, DEC-23; V7 |
| COMPAT-05 | MCP and A2A clients must see only the changes below, each named in its release notes. | Must | Phase 0 | hub/test/mcp-tools.test.ts, mcp-modern.test.ts and a2a.test.ts change only for these. | S11, V13, V16 |

Changes that MCP and A2A clients see:

- CORE-13 (Phase 0): a foreign Host or browser Origin gets 403 (OQ-16).
- CORE-03 (Phase 0): approvals survive restarts; timeouts are 15 min on new hubs, 5 min on upgraded ones (OWN-04).
- CORE-11 (Phase 0): a revoked worker's tasks fail or are canceled at once.
- ARCH-06 (Phase 0, Should): the last 4 KiB of captured output (CORE-18) replaces "Task completed (<agent>@<alias>)." and the empty COMPLETED task (V13; OQ-13).
- CORE-21 (Phase 0, Should): Docker publishes MCP on 127.0.0.1 only.
- SEC-32 (Phase 1): the 21st pending approval from one source fails at once.
- PANIC-01 (Phase 1): while paused, tasks wait as `queued` with 'hub paused'.

| Client | Authenticators | Synced through | With AIRGAP=1 |
|---|---|---|---|
| iPhone, iPad | Face ID, Touch ID, passcode; a Fast Identity Online (FIDO2) key | iCloud Keychain; keys stay device-bound | SPK-02 |
| macOS, Windows | Touch ID, Windows Hello; FIDO2 key | The platform or Google (SPK-02) | SPK-02 |
| Linux Chrome | Google Password Manager; FIDO2 key | Google (OQ-04) | SPK-02 |
| Linux Firefox | FIDO2 key only | None | Works |
| Android | Screen lock; FIDO2 key | Google | SPK-02 |
| Cross-device | A phone over hybrid | The phone | Unavailable |

UV accepts a passcode or a security key's personal identification number (PIN). Biometrics are never required (DEC-12).

### 7.7 Observability

Today /health, /ready and, with ENABLE_METRICS=1, /metrics answer anyone who reaches port 3000, without a token (hub/src/mcp.ts:669-724; metrics at hub/src/metrics.ts:7-13).

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| OBS-01 | The hub must compute MET-01..MET-14 locally and never send them. Reset is loopback-only (POST /api/v1/usage/reset; CLI-25 reset). | Must | Phase 1 | CLI-25 matches a scripted run; no traffic leaves. | DEC-31 |
| OBS-02 | With ENABLE_METRICS=1 the hub must add anyagent_console_logins_total{outcome}, anyagent_console_confirms_total{level,outcome}, anyagent_sse_clients, anyagent_inbox_items{kind} and anyagent_security_events_total{kind}. | Must | M1 | A scripted run gives the expected values. | DEC-12 |
| OBS-03 | With ENABLE_METRICS=1 the hub must add anyagent_decisions_total{kind,surface,outcome}, with outcome "stale" for stale decisions, and anyagent_push_sends_total{channel,outcome}. | Must | M2 | Each decision and push moves one counter. | MET-02, MET-05 |
| OBS-04 | With HEALTH_LOOPBACK_ONLY=1, the hub must answer /health, /ready and /metrics only to a loopback peer without forwarding headers; others get 404. The default 0 keeps today's behavior (proposal, OQ-56). | Must | Phase 0 | `S26 health`: network, proxied and loopback calls. | S26, T27 |
| OBS-05 | Console lines in hub.log must hold method, route template, status, duration, actor kind and request id, never query strings, cookies, bodies or untrusted text. | Must | M1 | The SEC-23 scan includes a <ticket> in a stream path. | DEC-35 |
| OBS-06 | Each security event (new_device, rate_limited, enrollment_failed) must give a security.alert, an operator-log entry, a hub.log line and a counter step. | Must | M1 | Each kind gives all four. | S17, T21 |
| OBS-07 | `ui doctor` and SCR-42 must run the checks below, each with pass, warn or fail and a fix (ACCESS-03). | Must | M1 | A test forces each result. | DEC-34 |
| OBS-08 | SCR-41 must show MET-01..MET-14 for 7 or 30 days (session: GET /api/v1/usage; CLI-25), with no reset. | Must | M1 | SCR-41 and CLI-25 agree. | DEC-31 |

Metric labels never carry names, intents, host names or addresses.

`ui doctor` checks: origin and relying party ID; mode and Preview label; bind, TLS or proxy; certificate expiry; TRUSTED_PROXIES (OQ-05); AUTO_APPROVE_LOOPBACK; HUB_PUBLIC_WS_URL; AIRGAP; admin socket, log and secrets/ file modes; a worker running as the hub's OS user; port 3030 beyond loopback; asset manifest; push health; HEALTH_LOOPBACK_ONLY; free disk; the CT notice.

### 7.8 Testing and quality assurance

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| QA-01 | Unit and integration tests must use node:test (hub/package.json), with a named regression test per V id. | Must | Phase 0 | The Phase 0 exit list passes. | DEC-40 |
| QA-02 | Contract tests must check each transport's routes and schemas against the endpoint table, and the auth-level matrix. | Must | Phase 1 | Each milestone adds its routes. | DEC-12 |
| QA-03 | A race suite must decide one item from three surfaces at once, change it mid-decision, replay a challenge and race the expiry sweep. | Must | M2 | Exactly one decision applies. | S15, T17 |
| QA-04 | Header, CSRF, Origin and Host tests must cover every route, CORS preflight, proxied loopback, and the session cookie reaching http://localhost:<other-port>. | Must | M1 | Each case gives its documented result. | S9, S11 |
| QA-05 | 500 or more cross-site scripting (XSS) payloads must reach every untrusted field in three browser engines: markup, bidi and zero-width characters, terminal escapes, 1 MiB strings, look-alikes. | Must | M1 | No script runs, no Content Security Policy violation, no other origin contacted. | DEC-27; S13 |
| QA-06 | WebAuthn tests must use Chromium's virtual authenticator for registration, sign-in, missing UV, counters, backup flags, step-up binding and replay. | Must | M1 | All pass. | DEC-19; S14 |
| QA-07 | Playwright with axe-core must test every screen in every DS-25 state and empty: light and dark, phone and desktop widths, 320 px with 200% text, forced colors. | Must | M1 | No serious or critical issue (A11Y-23). | DEC-30 |
| QA-08 | The device matrix below must pass at each milestone exit. Smoke rows rerun after an iOS or Android major release, or a point release with reported Web Push, Home Screen app or WebAuthn changes. | Must | M1 | Results are kept with the exit. | DEC-39 |
| QA-09 | Upgrade tests must start each install path from 09d68dd. Port 3030 stays closed while UI_ENABLED is unset; settings and policy stay. | Must | M1 | PKG-07, CORE-20 and MIG-07 pass. | OWN-09; V19 |
| QA-10 | Migrations must run on a 10,000-task fixture of each released schema, b854f33 included. | Must | Phase 0 | Under 60 s each, with a MIG-02 snapshot. | CG-14 |
| QA-11 | Chaos tests must produce each failure-mode row that CI can simulate, a revoke during an open stream and a stalled stream reader. | Must | M2 | Each ends as the table says; no double decision. | DEC-20; M4 |
| QA-12 | The restore test must run OPS-04 in CI and restore the previous release's backup. | Must | M3 | Both origin paths pass. | CG-15 |
| QA-13 | Each release pull request must complete the checklist below. | Must | Phase 0 | Console items start at M1. | DEC-33 |
| QA-14 | The project must record the owner's test devices, OS versions and FIDO2 keys. Rows without a device run in Xcode Simulator, an Android emulator or a virtual machine, never counting for push or passkeys. | Must | Phase 1 | Each QA-08 row names a device or "simulated". | DEC-39 |

| Device | Browser and assistive technology | M1 | M2 | M3 |
|---|---|---|---|---|
| The owner's main iPhone | Safari, Home Screen; VoiceOver; largest Dynamic Type | Full | Full, push (SPK-01) | Full |
| iPhone on the other target iOS and on iOS 17.4; iPad | Safari | Smoke | Smoke | Smoke |
| One Android phone (Pixel) | Chrome, installed; TalkBack | Full | Full, push | Full |
| Samsung phone; Android Firefox; GrapheneOS | Samsung Internet; Firefox; Vanadium with ntfy | Smoke | Push or ntfy if owned (OQ-02) | Smoke |
| The owner's main desktop | Chrome and Firefox, keyboard only; Safari with VoiceOver on a Mac | Full | Full | Full |
| Other desktops: Mac, Windows 11, Linux | Safari with VoiceOver; Edge with forced colors; Firefox with a FIDO2 key | Smoke | Smoke | Smoke |

"Full" follows the milestone exit scenarios. "Smoke" is sign-in, the Inbox and, from M2, one decision.

Release checklist:

1. CI is green, with the log-scan canary (SEC-23) and the dependency budget (FE-02, CORE-22).
2. The manifest, the software bill of materials (SBOM) and the .sha256 files are published. No asset names a third-party origin.
3. The device smoke set passes. At a milestone exit, the performance suite passes too.
4. PRIVACY.md, NETWORKING.md, OPERATIONS.md, CONSOLE.md and the README table match the release.
5. The release notes list changes per surface, new settings, COMPAT-05 items and Preview status.

### 7.9 Documentation

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| DOC-01 | docs/adr/ must hold architecture decision records (ADRs) ADR-0001 (Console scope), ADR-0002 (pairing) and ADR-0003 (approval policy). | Must | Phase 0 | Merged before the release. | DEC-06, OWN-11 |
| DOC-02 | docs/adr/ must hold ADR-0004 (admin socket). | Must | Phase 1 | Merged before the release. | DEC-07 |
| DOC-03 | The README must replace "full feature parity" (README.md:201) with a table of actions per surface. | Must | Phase 0 | A docs lint rejects the phrase. | DEC-25; V14 |
| DOC-04 | NETWORKING.md:127-139 and OPERATIONS.md must state AIRGAP's real scope and carry the truth table. | Must | Phase 0 | No doc claims that AIRGAP covers all traffic. | DEC-34; V18 |
| DOC-05 | NETWORKING.md must gain a TLS setup guide per access mode, with the CT warning, Preview labels and no public exposure. | Must | M1 | It matches ACCESS-04..ACCESS-07. | DEC-10; P25 |
| DOC-06 | OPERATIONS.md must cover headless admin, Docker `exec`, backup, separate OS users for hub and workers, HEALTH_LOOPBACK_ONLY and CLI-25. | Must | Phase 1 | Each command has an example. | DEC-07; JRN-11 |
| DOC-07 | PRIVACY.md must gain sections for flows, stored data, retention, AIRGAP and Telegram. | Must | Phase 0 | The PRIV-02 and PRIV-03 tests pass. | V18 |
| DOC-08 | SECURITY.md and docs/THREAT-MODEL.md (T1–T28, the additions and deviations above, the SEC-31 map) must exist. | Must | M1 | Updated at each milestone exit. | DEC-33 |
| DOC-09 | docs/CONSOLE.md must cover install, enrollment, authenticators, modes, offline use, recovery, the A11Y-22 statement and limits: no chat, no approval from a notification, lock-screen actions only in Phase 2 (gated). For modes A and B it advises a browser profile only for the Console. | Must | M1 | A docs test finds the profile advice. | DEC-06, DEC-10 |
| DOC-10 | The Phase 0 release notes must carry the MIG-04 notice ('mcp' becomes 'routed') and the Phase 0 COMPAT-05 items. They also cover stop as cancel, the end of old pair codes, MCP_PUBLISH_ADDR, scoped-token rotation and deleting old hub.log files. | Must | Phase 0 | Each item names its command. | DEC-17, DEC-35; V4, V11 |
| DOC-11 | The README and add-worker.sh output must say that LAN hub discovery (mDNS) does not work yet, and tell the operator to enter the hub address by hand. | Should | Phase 0 | add-worker.sh prints the notice before its mDNS scan; the README states it in the worker setup steps. | NG-10; V15 |

### 7.10 Open questions

This section depends on OQ-02, OQ-04, OQ-05, OQ-06, OQ-09, OQ-11, OQ-13, OQ-16, OQ-17, OQ-18, OQ-21, OQ-23 and OQ-47. It adds OQ-54 (SEC-32 limits, identical Inbox rows, MCP and A2A submission limits) and OQ-55 (build provenance, SEC-22). It also adds OQ-56 (OBS-04 default) and OQ-57 (blocked device ids, PRIV-06).

## 8. Delivery and Phase 2 native apps

### 8.1 In short

> - **Six phases run in a fixed order** (DEC-05). Build effort for one person is 38–51 person-weeks (DEC-39); the calendar is about 11–14 months full time. Phase 0 plus Phase 1 (14–19 person-weeks) is useful on its own.
> - **Seven spikes (SPK-01..SPK-07)** test the riskiest assumptions before M1. Each result becomes a decision entry, from DEC-42 on. Their timeboxes exceed the DEC-39 allowance (OQ-48).
> - **Native App Store and Google Play apps are Phase 2 — Native apps (gated).** NAT-01..NAT-25 specify them, so the owner can still choose native first (OWN-01).
> - **Reference material follows:** risks, decision changers, open questions, the decision log, architecture decision records (ADR), the glossary and traceability.

### 8.2 Phase plan

Sizes are for one person, in person-weeks (DEC-39). "The Console" is AnyAgent Console, the installable progressive web app (PWA) that the hub serves.

#### Phase 0 — Core fixes

| Field | Content |
|---|---|
| Goal | Correct, safe governance on the hub REPL (read-eval-print loop), Telegram, Model Context Protocol (MCP) and Agent2Agent (A2A), before any Console write action. |
| Scope | CORE-01..CORE-22, MIG-01..MIG-07, TG-01..TG-09, CLI-01..CLI-04, other Phase 0 items; ADR-0001..ADR-0003. |
| Size; depends on | 8–11; OWN-01 answered, ADR-0001 approved (OWN-11). |
| Re-estimate | After CORE-01..CORE-05, compare actual and planned weeks, and answer OQ-48. If late, first move CORE-20 and CORE-21 (Should) to Phase 1 by a DEC entry. Must items and S1–S30 controls stay. |

Exit criteria:

1. Each confirmed or partly confirmed V defect has a regression test named after it; V14 and V15 close by docs.
2. The policy test matrix and a b854f33-era migration test pass.
3. A pending approval survives a restart with its remaining time. A pending pairing request becomes abandoned. Its pair code stays usable until it expires, and the worker's reconnect makes a new request with the same key fingerprint (PAIR-06).
4. Decision-hash race tests pass on the hub REPL and Telegram.
5. A headless hub answers a remote pairing with a clear error and keeps the code usable.
6. A worker pairs with only HUB_PUBLIC_WS_URL and a pair code; hub.log holds no secret, code or agent output.
7. AIRGAP=1 in hub/.env takes effect, and the startup self-test shows it.
8. ADR-0001..ADR-0003 are merged; OWN-01..OWN-11 are recorded.

#### Phase 1 — Headless admin

| Field | Content |
|---|---|
| Goal | Every governance action works from the headless command-line interface (CLI) on a hub run as a service. Telegram reaches secret-free parity. Metrics and spikes start. |
| Scope | ARCH-05, ARCH-07 and the socket items of API and AUTH (ADR-0004); PKG-08, PKG-09; CLI-05..CLI-25; TG-10..TG-17; PANIC-01..PANIC-03; TOKEN-02, TOKEN-08; OPS-01, OPS-02; FE-05; SPK-01..SPK-07. |
| Size; depends on | 6–8 (DEC-39), with about 3.4 in spike timeboxes (OQ-48); Phase 0. |

Exit criteria:

1. On systemd, Docker and quickstart, with stdin at /dev/null and no BOT_TOKEN, a script pairs, decides, rejects a definition, manages a token and pauses. Each action is logged with actor 'cli'.
2. Every hub REPL or Telegram action has a headless command or a documented reason.
3. No other operating system (OS) user can use the admin socket.
4. Each spike result is a DEC entry. DEC-09, DEC-14, DEC-24 and DEC-26 are confirmed or amended.
5. The owner has reviewed SPK-07 on an iPhone and a desktop, and the agreed changes are listed.
6. At least 2 weeks of local metrics exist before M1 ships.

#### M1 — Read-only console

| Field | Content |
|---|---|
| Goal | An installable, iOS-style Console that shows everything. Its only actions reduce access. |
| Scope | ARCH-01..ARCH-04, AUTH-01..AUTH-07, AUTH-10, DEV-01..DEV-08, ENROLL (not 12), ACCESS, HOME, MODE, PKG-01..PKG-07, PKG-10, CLI-26..CLI-31, other M1 items. |
| Size; depends on | 11–14; Phase 1, SPK-01..SPK-05 recorded. |

Exit criteria:

1. Application Security Verification Standard (ASVS) 5.0 Level 2 checks are green.
2. Web Content Accessibility Guidelines (WCAG) 2.2 AA: axe-core is clean, and VoiceOver, TalkBack and keyboard passes are recorded.
3. Real devices pass in modes A and C: installed iOS 26 and 27, Android Chrome, desktop browsers, Linux Firefox with a hardware key.
4. A device revoke closes its Server-Sent Events (SSE) stream within 1 s.
5. The assets use zero third-party origins, and a software bill of materials (SBOM) ships.
6. Install-path tests pass.

#### M2 — Inbox and actions

| Field | Content |
|---|---|
| Goal | Everyday decisions from phone or desk, bound to what was shown, with content-free notifications. |
| Scope | NOTIF, PUSH, TG-18..TG-21, CLI-32, CLI-33, other M2 items; booking the review (OWN-06). |
| Size; depends on | 8–11; M1, SPK-01, and the OWN-08 checkpoint after at least 4 weeks of M1 use, recorded as a DEC entry. |

Exit criteria:

1. Each action needs its DEC-12 auth level. Replay, stale-hash and race tests pass on the Console, CLI and Telegram.
2. Each decision applies exactly once. An offline decision never applies. An old build gets 426.
3. Content-free Web Push works on an installed iPhone (if SPK-01 passed) and Android Chrome. AIRGAP refuses push. ntfy is tested on de-Googled Android or marked untested.
4. Panic ends other sessions within 1 s, removes push subscriptions and kills running tasks.
5. Telegram messages update when an item is decided elsewhere.
6. ASVS L2 and WCAG passes cover the new writes and sheets.

#### M3 — Security admin

| Field | Content |
|---|---|
| Goal | Security admin from the Console, a tested host move, and the review done or Preview kept. |
| Scope | TOKEN-03..TOKEN-06, AUDIT-03..AUDIT-06, CONF-05, CONF-07, REVIEW-08, ENROLL-12, DEV-09, DEV-10, DATA-02, OPS-03, OPS-04, A11Y-25, CLI-34. |
| Size; depends on | 5–7 plus the review's lead time; M2. |

Exit criteria:

1. Token plaintext appears once, in a no-store response, and never in logs.
2. MCP audit search over 100,000 rows returns its first page in under 300 ms on a Raspberry Pi 4-class host.
3. The backup, restore and host-move runbook passes in continuous integration (CI).
4. Every S1–S30 control has a passing test or a risk acceptance.
5. Modes become Supported after the review, or modes B–E stay Preview.

#### Phase 2 — Native apps (gated)

| Field | Content |
|---|---|
| Goal | Lock-screen, Watch and Live Activity features on the same application programming interface (API), only if all DEC-04 gates hold. |
| Scope | NAT-01..NAT-25. |
| Size; depends on | 14–22, plus about 1 per month and US$99 per year; M2, the review, the relay ADR, a demo hub and demand. |

Exit criteria:

1. The gate decision is an ADR.
2. If Phase 2 opens: the relay is reviewed and cannot block or forge a decision; Mobile Application Security Verification Standard (MASVS) L2 is green; the demo hub is live; both stores approve.

#### Timeline for one person

Full time, upper sizes, no holidays. From M1 on, the bars include upkeep and one iOS major re-run. The checkpoint is the owner's own use, not Console work.

```
Week        1        10        20        30        40        50        60
            +--------+---------+---------+---------+---------+---------+-+
Phase 0     ###########                                                    weeks 1-11
Phase 1                ########                                            weeks 12-19
M1                             ################                            weeks 20-35
Checkpoint                                     ....                        weeks 36-39
M2                                                 ##############          weeks 40-53
M3                                                               ########  weeks 54-61
Upkeep                         ==========================================  weeks 20-61
```

- **Build effort.** 38–51 person-weeks, about 9–12 months of work. DEC-39's months count build effort only.
- **Calendar.** About 11–14 months full time (46–61 weeks), or 23–30 months at half time. It adds the 4-week checkpoint, upkeep from M1 (about 4–5 person-weeks) and one iOS major re-run (two at half time). The review's lead time comes on top.
- **Stop points.** After Phase 1, the minimum useful path (OWN-01 option (c)), or after M1 if the checkpoint fails (OWN-08). M3 may slip without harming M2.
- **Cut first.** 1) Could items: INBOX-14, NAV-09, TG-21, CLI-06, the DEC-15 link. 2) M3 Should items: CONF-07, DEV-10. Other Should moves need a DEC entry. Must items, S1–S30 controls and WCAG are never cut.

### 8.3 Spikes

Spikes run in Phase 1, outside the hub code. Each result is a DEC entry.

**Order.** SPK-04 and SPK-05 run first, because SPK-07 needs their stack and origin. SPK-01..SPK-03 and SPK-06 follow in any order, and SPK-07 runs last. SPK-01 first needs a static test page with a service worker, served over HTTPS (Hypertext Transfer Protocol Secure) on a ts.net name. It sends with a throwaway Voluntary Application Server Identification (VAPID) and RFC 8291 sender outside the repo, such as an existing Web Push library.

| ID | What it tests | Timebox | Pass when | If it fails | Decision |
|---|---|---|---|---|---|
| SPK-01 | Web Push on iPhones with iOS 26 and 27, installed from a tailnet-only *.ts.net origin; Android Chrome, Samsung Internet, Firefox; GrapheneOS with Vanadium plus ntfy. Also OQ-27, OQ-28. | 2 days | 10 of 10 pushes arrive within 60 s on a locked phone; a tap opens the item; the badge works; ntfy opens the page. | ntfy and Telegram alert iOS; a failing Android browser is documented. | DEC-03, DEC-24 |
| SPK-02 | Registration, sign-in and step-up with user verification (UV) on Linux Firefox with a key, Linux Chrome, macOS, Windows Hello, iOS and Android, online and with AIRGAP=1; hybrid. | 2 days | Every row passes all three ceremonies. | That row is unsupported; Linux desks use the hub-host CLI. | DEC-14 |
| SPK-03 | Private certificate authority (CA) on iPhone and Android: trust, install, passkeys on .home.arpa and .internal, push online. | 1 day | All steps work on both phones after a restart. | Mode E stays undocumented for phones. | DEC-10 |
| SPK-04 | Preact versus Konsta UI versus Framework7 v9 under the FE-03 headers on Safari, Chrome and Firefox; package count; icon set. | 3 days | A challenger has zero Content Security Policy (CSP) and Trusted Types violations, fits the budget and saves 2 person-weeks. | The Preact baseline stays. | DEC-26 |
| SPK-05 | `tailscale serve` headers and source address; __Host- cookies on http://localhost in three browsers. | 1 day | Headers are stable across 2 restarts; cookies persist. | The AUTH-05 cookie fallback applies. | DEC-09 |
| SPK-06 | URL-mode elicitation in Claude Code and Cursor. | 0.5 day | Both open the link after consent. | The DEC-15 link stays in the backlog. | DEC-15 |
| SPK-07 | The M1 screens on fixture data, in the SPK-04 stack, reviewed by the owner on a real iPhone and a desktop, with the OQ-32 checks. | 1.5 weeks | The review and agreed changes are recorded. | One revision, then OWN-02 again. | DEC-02 |

**Size conflict (OQ-48).** The timeboxes add up to about 3.4 person-weeks (1.9 for SPK-01..SPK-06, 1.5 for SPK-07), but DEC-39 allows about 2. The rest of Phase 1 would get only 2.6–4.6 for the admin socket, 21 commands, TG-10..TG-17, panic, metrics and backup. Proposal: run SPK-07 at the start of M1, right after SPK-04, so its screens carry into M1. The alternative is Phase 1 at 8–10 and v1 at 40–53. The owner decides at the Phase 0 re-estimate.

### 8.4 Maintenance budget and browser support

From M1, upkeep is about 0.5 person-week per month for device tests, dependency updates and fixes. Each iOS or Safari major release adds about 1 person-week to re-run SPK-01 and the device run (DEC-39). The timeline draws upkeep as its own band. Two months over the allowance trigger a DEC entry and Could cuts (GOAL-07).

| Tier | Platforms | Meaning |
|---|---|---|
| Design target | iOS and iPadOS 26–27, as a Home Screen app | Every device run; defects block release |
| Supported | Last two majors of desktop Safari, Chrome, Edge and Firefox, plus Firefox Extended Support Release (ESR); current Android Chrome, Samsung Internet and Firefox | Tests per milestone |
| Best effort | iOS 17.4 to 18.x; Web Push needs 16.4 and an install | Degrades per ADP-07 |
| Unsupported | Anything else | SCR-04 explains |

### 8.5 Phase 2 — Native apps (gated)

This full specification lets the owner choose differently (OWN-01). The Native Console is the Phase 2 Expo build of the Console.

#### Gates and what native adds

Phase 2 opens only when all five DEC-04 gates hold:

1. Real demand for Live Activities, Watch or lock-screen actions, or widgets.
2. A new ADR accepts a content-free push relay run by the project.
3. A permanent demo hub exists for App Review guideline 2.1.
4. The owner accepts US$99 per year, the European Union (EU) Digital Services Act (DSA) trader disclosure and yearly software development kit (SDK) migrations.
5. M2 has shipped, and the independent review is done.

Native adds lock-screen and Watch actions (P22), Live Activities (P20), widgets (P21), haptics and real system components (P5, P11). Its push needs the Apple Push Notification service (APNs), whose key only the publisher holds, so the project must run a relay (P17). Native passkeys work only for domains fixed at build time (P26). So the Native Console enrolls by QR (Quick Response) code with a device key (S6) and uses proof-of-possession (PoP) tokens (S8).

#### The content-free relay

The relay copies ntfy's poll design (P18, M15):

1. The Native Console registers its APNs or Firebase Cloud Messaging (FCM) token with the relay and gets a random handle and key.
2. It gives the hub only that handle and key.
3. For a new Inbox item, the hub sends the relay the handle, an opaque id and a priority, signed with the key.
4. The relay sends the fixed alert "AnyAgent needs you". The Native Console then fetches the item from the hub.

| Party | Sees | Never sees |
|---|---|---|
| Relay operator (the project) | Handle, push token, the hub's network address, time, volume | Intents, names, counts, codes, the hub's web address |
| Apple or Google | Push token, the project's bundle, time, size | Any hub content |
| Hub | Handle and key | The push token |

#### Lock screen, App Review and costs

```
+------------------------------------+
| ANYAGENT                     10:42 |
| AnyAgent needs you                 |
|------------------------------------|
|   Open                     Deny    |
+------------------------------------+
```

Open comes first, so a Watch Double Tap only opens (P22). App Review needs a reachable demo backend (P16). A Capacitor wrapper of the PWA would risk guideline 4.2 (P12).

| Cost | Amount | Source |
|---|---|---|
| Apple Developer Program | US$99 per year | P29 |
| Google Play | US$25 once; 12 testers for 14 days on new personal accounts | P28 |
| Yearly migration | Xcode 26 and the iOS 26 SDK, required since 2026-04-28 | P29 |
| Relay and demo hub hosting | Not estimated (OQ-51) | — |

**Android.** The PWA stays the Android default: Chrome push goes through Google FCM, and de-Googled phones use ntfy (DEC-03). A native Android build follows an iOS release, from the same code (P28).

#### Requirements

| ID | Requirement | Priority | Milestone | Acceptance | Traces |
|---|---|---|---|---|---|
| NAT-01 | The owner must first record a gate review ADR with evidence per DEC-04 gate. | Must | Phase 2 | One unmet gate keeps Phase 2 closed. | DEC-04; OWN-01 |
| NAT-02 | The Native Console must be one Expo TypeScript code base, iOS 26 or later first. | Must | Phase 2 | No Expo push service in the build. | P10, P11 |
| NAT-03 | The Native Console must cover SCR-09..SCR-21, SCR-24, SCR-25, SCR-33 and SCR-34; security admin stays in the Console. | Must | Phase 2 | Each screen passes its M1 and M2 tests. | DEC-06 |
| NAT-04 | The Native Console must use only /api/v1 routes, decision hashes and Idempotency-Keys. | Must | Phase 2 | The Console's API contract suite passes. | DEC-19, DEC-20; OQ-50 |
| NAT-05 | The Native Console must enroll (enrollment; CLI-26) from a QR code that pins the hub key, with a non-exportable key and a short authentication string (SAS). | Must | Phase 2 | A wrong key or SAS mismatch fails closed. | S6, T5; OQ-49 |
| NAT-06 | The hub must issue PoP tokens valid at most 5 min, bound to the device key. | Must | Phase 2 | A replayed or old token gets 401. | S8, T22 |
| NAT-07 | The Native Console must guard the key with `biometryCurrentSet` or `devicePasscode` access control, never an LAContext boolean. | Must | Phase 2 | A passcode-only phone can decide. | S8; DEC-12, DEC-30 |
| NAT-08 | The Native Console must sign step-ups over the 16-byte nonce plus the decision hash, single use, within 2 min. | Must | Phase 2 | The M2 replay and race tests pass. | DEC-12, DEC-19 |
| NAT-09 | The relay must receive only a handle, an opaque id and a priority, and send fixed text. | Must | Phase 2 | Captured payloads hold no hub content. | DEC-24; P17, P18 |
| NAT-10 | The Native Console must make push opt-in after the who-sees table, and never under AIRGAP=1. | Must | Phase 2 | The table precedes the permission prompt. | S20, T18 |
| NAT-11 | The hub must treat the relay as untrusted; an outage only delays notices. | Must | Phase 2 | With the relay down, every surface still decides. | DEC-20 |
| NAT-12 | The Native Console's notifications must offer only Open and Deny; Deny (session, POST /api/v1/tasks/{id}/deny, CLI-07) fetches the current hash first. | Must | Phase 2 | No notification offers Approve. | P22, S28 |
| NAT-13 | The Native Console must allow approve (step-up, POST /api/v1/tasks/{id}/approve, CLI-07) only in the foreground, after the full sheet. | Must | Phase 2 | No extension or Watch path calls a step-up route. | DEC-12; T16 |
| NAT-14 | The Native Console should show a Live Activity with two counts only, ending within 8 h. | Should | Phase 2 | A lock-screen capture shows counts only. | P20; OQ-53 |
| NAT-15 | The Native Console could offer an Inbox-count widget. | Could | Phase 2 | The widget never decides. | P21 |
| NAT-16 | The Native Console must hide content in the app switcher and cache no API response on disk. | Must | Phase 2 | A locked-device dump shows no hub data. | S27, T28 |
| NAT-17 | The Native Console must pass MASVS L2 and an independent mobile review before release. | Must | Phase 2 | Findings fixed or risk-accepted. | S29 |
| NAT-18 | The project must run a demo hub with echo-only fixture workers, rebuilt every 24 h. | Must | Phase 2 | A reviewer decides a demo item within 10 min. | P16; OQ-52 |
| NAT-19 | The listings must carry privacy labels and the DSA disclosure; the Native Console must offer device removal and no purchases. | Must | Phase 2 | Both stores approve. | P16, P29; OQ-51 |
| NAT-20 | The Native Console should ship on Android after iOS, with FCM through the relay. | Should | Phase 2 | Play approves after the closed test. | DEC-03; P28 |
| NAT-21 | The Native Console should ship foreground-only if the relay ADR is refused. | Should | Phase 2 | That build has no push entitlement. | P17 |
| NAT-22 | The Console must stay fully supported; native adds no governance action that the Console and CLI lack. | Must | Phase 2 | The README parity table lists every native action. | DEC-01, DEC-25 |
| NAT-23 | The Native Console must use system components: the system tab bar, which renders Liquid Glass, system sheets, SF Symbols once the gate ADR confirms the license, and haptics on Applied and Failed receipts. It keeps the SCR ids, CNT strings and DS-02 state words. | Must | Phase 2 | A review per SCR spec finds no custom tab bar and no string outside the catalog. | DEC-02, DEC-20; P4, P5, P11 |
| NAT-24 | The Native Console must meet WCAG 2.2 AA where it applies natively: VoiceOver, TalkBack, Dynamic Type at every size, Reduce Motion, Reduce Transparency and 44 × 44 pt targets. The gate ADR maps each A11Y id to a native check. | Must | Phase 2 | Recorded screen-reader and largest-text passes cover every NAT-03 screen. | DEC-30; P5, CG-09 |
| NAT-25 | The Native Console should take every notification and lock-screen string from the CNT catalog; the relay text and Live Activity counts join CNT-07. | Should | Phase 2 | A lint finds no native string outside the catalog. | DEC-24; CNT-07, CNT-09 |

#### Size and choosing native first

The first release takes 14–22 person-weeks. An indicative split: relay 2–3, keys 3–5, screens 3–5, notifications 2–3, Live Activity 2–3, MASVS 1–2, stores 1. Upkeep is about 1 person-week per month.

If OWN-01 is answered (a) or (b), NAT becomes the primary specification, and DEC-01 and DEC-04 change. Phase 0 and Phase 1 still come first, and gates 2–4 become prerequisites. Push then conflicts with the no-cloud and AIRGAP promises.

### 8.6 Risk register

L is likelihood and I is impact.

| ID | Risk | L | I | Mitigation | Response |
|---|---|---|---|---|---|
| RISK-01 | A Console compromise runs code on every worker (T1, T11, M10). | Low | High | DEC-08, DEC-12, DEC-26, DEC-27, DEC-33 | Fix release; panic |
| RISK-02 | Capacity: one main committer stalls the MCP-bridge roadmap; sizes have no velocity basis (CG-10). | High | High | DEC-05; Phase 0 re-estimates; OWN-08; the cut order | Stop after Phase 1 or M1 |
| RISK-03 | Plain-text web access on a local address breaks passkeys (P23, T4); phones depend on Tailscale's service and terms (P24). | High | Medium | Mode A; `anyagent ui doctor`; modes D, E | Hub-host CLI |
| RISK-04 | iOS limits and point-release regressions (P7, P8, P9, P14). | Medium | Medium | DEC-20, DEC-29; upkeep; ntfy | Hotfix; re-run SPK-01 |
| RISK-05 | Approvals mis-gated or lost (V3, V5, T17); Telegram trusts in one tap from an 80-character preview (hub/src/bot.ts:90, :96). | Medium | High | CORE-01..CORE-04; DEC-19; OWN-07 | Regression test per incident |
| RISK-06 | Upgrades change behavior: migration, `stop` (V7), Telegram, and Docker MCP on 127.0.0.1 (V16; docker-compose.yml:6-8). | Medium | Medium | DEC-17; notices; MCP_PUBLISH_ADDR | Patch release |
| RISK-07 | Scope creep toward chat (E12, E29). | Medium | Medium | ADR-0001; NG-01; OQ-25 | Write an ADR or decline |
| RISK-08 | Frontend supply-chain compromise (T20). | Medium | High | DEC-26; CORE-22 | Pin back |
| RISK-09 | Push metadata, Certificate Transparency (CT) host names, AIRGAP over-claims (T18, T19, V18). | Medium | Medium | DEC-24, DEC-34; PRIVACY.md | Fix docs |
| RISK-10 | Demand stays unproven; personas are synthetic (E57). | Medium | Medium | DEC-31; OWN-08 | Stop at M1 |
| RISK-11 | The review is not funded (OWN-06). | Medium | High | DEC-33 routes | Preview for good |
| RISK-12 | An Apple or Google account takeover yields a synced passkey (CG-05). | Low | High | DEC-13 alerts; UI_REQUIRE_DEVICE_BOUND | Panic; `ui reset` |
| RISK-13 | Pre-auth pair admission abuse on port 8080 (DEC-21). | Medium | Medium | 128-bit codes; rate limits (OQ-21) | Tighten limits |
| RISK-14 | Output tails keep secrets 30 days; the fallback can carry prompt injection (DEC-22). | High | Medium | TASK_OUTPUT_CAPTURE; OWN-05 | Fallback off |
| RISK-15 | Agents running as the hub's OS user can use the admin socket (DEC-07). | Medium | High | Dedicated hub user; `ui doctor` warning | OQ-18 |
| RISK-16 | A spike fails and changes M1 or M2 scope. | Medium | Medium | Planned fallbacks | DEC-42 onward |

### 8.7 Decision changers

Each outcome is recorded as a DEC entry.

| Decision changer (verdict) | Detected by | Effect |
|---|---|---|
| iOS push from ts.net fails | SPK-01; MET-06 | ntfy and Telegram alert iOS |
| Little Console use after M1 | MET-01; OWN-08 | Stop at M1 |
| ASVS L2 or the review fails | Exit criteria; OWN-06 | Loopback-only or read-only |
| Demand for lock-screen features | Issues; MET-04, MET-07 | NAT-01 gate review |
| Team operation becomes real | Issues | An ADR for roles |
| Reliable in-client approval cards | SPK-06; MET-02 | The DEC-15 link |
| Apple restricts Home Screen push | SPK-01 re-runs; MET-06 | Re-evaluate native (DEC-04) |
| The REPL works as a service | V1 | No change |

### 8.8 Out of scope

NG-01..NG-13 are the scope guard (DEC-06); a change needs a new ADR. They cover execution and chat (NG-01, NG-07), remote configuration and secrets (NG-02, NG-03), roles and cost (NG-04, NG-05) and other approval paths (NG-06, NG-13). They also cover exposure and discovery (NG-09, NG-10, NG-11). Approval from a notification stays out everywhere (NG-08). Native features wait for Phase 2 (gated) (NG-12).

The rest of this section is reference material for lookup.

### 8.9 Open questions (global list)

OQ-01..OQ-27 were set with the plan. The other sections added OQ-28..OQ-47 and OQ-54..OQ-61, and this section adds OQ-48..OQ-53. OQ-59 is not assigned. "Proposal" marks a draft answer that a requirement already uses.

| ID | Question | Answered by |
|---|---|---|
| OQ-01 | iOS Web Push from a tailnet-only *.ts.net origin? | SPK-01 |
| OQ-02 | Push on Samsung Internet and Firefox for Android; ntfy on GrapheneOS? | SPK-01 |
| OQ-03 | Private CA on phones: install, passkeys, push? | SPK-03 |
| OQ-04 | Which authenticators work, online and with AIRGAP=1? | SPK-02 |
| OQ-05 | `tailscale serve` headers; TRUSTED_PROXIES default? | SPK-05 |
| OQ-06 | __Host- cookies on http://localhost? | SPK-05 |
| OQ-07 | Which UI stack and icon set pass CSP within budget? | SPK-04 |
| OQ-08 | URL-mode elicitation deep links to SCR-10? | SPK-06 |
| OQ-09 | How is the independent review funded? | OWN-06, by M2 exit |
| OQ-10 | Retire WS_SECRET after pair-code admission? | ADR, before M2 |
| OQ-11 | Retention of the operator log, MCP audit and hub_events? | Owner, Phase 0 |
| OQ-12 | A second origin later? | Owner, v1.x |
| OQ-13 | MCP and A2A fall back to the output tail by default? | OWN-05, Phase 0 |
| OQ-14 | Is 64 KiB useful for full-screen terminal agents? | After M1 |
| OQ-15 | Operator-context history per source? | Phase 0 |
| OQ-16 | Default MCP Host allowlist? | CORE-13, Phase 0 |
| OQ-17 | Windows hubs for the admin socket? | Owner, Phase 1 |
| OQ-18 | Peer credentials on the admin socket? | Phase 1 |
| OQ-19 | Is batch approval wanted? | MET-14, after M1 |
| OQ-20 | UI_REQUIRE_DEVICE_BOUND=admin by default? | Owner, M3 |
| OQ-21 | Rate limits for pre-auth pair admission? | Phase 0 |
| OQ-22 | Declarative Web Push once its encryption is confirmed? | After M2 |
| OQ-23 | Does storage eviction hit the cache or cookies? | M1 device tests |
| OQ-24 | A Console deep link in Telegram notices? | Owner, M2 |
| OQ-25 | A "Run task" composer in v1.x? | ADR (DEC-06) |
| OQ-26 | A Material theme for Android? | OWN-02, after M2 |
| OQ-27 | Do web notifications mirror to Apple Watch? | SPK-01 |
| OQ-28 | Does a Home Screen install share cookies with Safari? If not, how is the second device record handled (JRN-01)? | SPK-01 or SPK-07, before M1 |
| OQ-29 | What shows, and when does the queue advance, if a cancel is never confirmed (JRN-05)? | Phase 0 |
| OQ-30 | Should MET-01 count only user actions, not SSE or background fetches? | Owner, before the Phase 1 baseline |
| OQ-31 | How do workers get a new hub address after a move (JRN-16)? | M3 |
| OQ-32 | Reduce Transparency, edge-swipe back and the reopen path in Safari (DS-03, NAV-06, NAV-07)? | SPK-07 |
| OQ-33 | CLI commands for pair-code cancel, renames, configuration and connect info? | Owner, Phase 1 |
| OQ-34 | Which endpoint lists security alerts for SCR-23? DEV-04 proposes one. | M1 |
| OQ-35 | Should `ui set-origin` write UI_PUBLIC_URL? Proposal: a changed value stops the hub (ENROLL-14, OPS-03). | Owner, M1 |
| OQ-36 | Pairing request life after a late redemption (PAIR-09)? | Phase 0 |
| OQ-37 | Trust versus 'ask': which wins (REVIEW-05)? | Owner, Phase 0 |
| OQ-38 | Should the task hash cover operator context and task summaries (INBOX-05)? | Phase 0, with OQ-60 |
| OQ-39 | Keep the Telegram "MCP:" notice for calls with no approval? Proposal: on for upgraded hubs only. | Owner, Phase 0 |
| OQ-40 | May Telegram still reject under CONSOLE_STEP_UP_FOR (TG-18)? Proposal: yes. | Owner, M2 |
| OQ-41 | Does panic deny pending approvals? Proposal: no (PANIC-03). | Owner, Phase 1 |
| OQ-42 | A setting for the fleet offline threshold (NOTIF-10)? | Owner, M2 |
| OQ-43 | Configurable task and output retention (DATA-03)? | Owner, Phase 0 |
| OQ-44 | Confirm error codes 400 and 404 (API-05)? | Phase 1 |
| OQ-45 | Approve-and-trust binds both hashes (API-04)? | Phase 0, with OQ-60 |
| OQ-46 | The VAPID subject in mode A (PUSH-02)? | M2 |
| OQ-47 | Under AIRGAP=1, disable push subscriptions or stop the hub (PUSH-06)? | Owner, M2 |
| OQ-48 | Spike timeboxes take about 3.4 of Phase 1's 6–8 person-weeks. Move SPK-07 to M1 (proposal), or grow Phase 1 to 8–10? | Owner, Phase 0 re-estimate |
| OQ-49 | Which hub key does the native QR code pin, when Transport Layer Security (TLS) keys rotate? | NAT-01 ADR |
| OQ-50 | Which v1 routes serve native enrollment, PoP tokens and relay handles? | NAT-01 ADR |
| OQ-51 | Who publishes the native apps, and who runs and pays for the relay and demo hub? | Owner, Phase 2 |
| OQ-52 | How do App Reviewers enroll, given S6 and 5-minute secrets? | NAT-01 ADR |
| OQ-53 | May Live Activity counts pass through the relay? | Relay ADR |
| OQ-54 | SEC-32 flood limits, one Inbox row for identical requests, MCP and A2A submission limits (S17)? | Owner, Phase 1 |
| OQ-55 | Signed build provenance (SEC-22)? PKG-10 proposes yes. | Owner, M1 |
| OQ-56 | HEALTH_LOOPBACK_ONLY=1 on new installs (OBS-04)? | Owner, Phase 0 |
| OQ-57 | Should revoked device records keep only the blocked id after a period (PRIV-06)? | Owner, M1 |
| OQ-58 | One passkey prompt, not two, for a notified approval (JRN-02, MET-09)? | Owner, M2 |
| OQ-60 | Record the API-04 kind table as a DEC-19 extension, answering OQ-38 and OQ-45? | Owner, Phase 0 |
| OQ-61 | Amend DEC-26 for the anyagent-sw Trusted Types policy and narrower Subresource Integrity (FE-03, FE-06)? | Owner, after SPK-04 |

### 8.10 Decision log

New entries start at DEC-42 in recording order: the OQ-48 answer, spike results, the checkpoint, moved Should items, the review and the Phase 2 gate.

| ID | Decision | Not chosen | Evidence |
|---|---|---|---|
| DEC-01 | **Product form:** one hub-served installable PWA | Native first; Telegram only | P19, P26, CG-16 |
| DEC-02 | **iOS style:** iOS 26/27 structure; glass on navigation only | Material | P3, P14 |
| DEC-03 | **Android:** same PWA; FCM or ntfy | Material; native | P28, UC-04 |
| DEC-04 | **Native apps:** gated Phase 2; Expo first | Native first | P17, P26 |
| DEC-05 | **Sequencing:** Phase 0 to M3; checkpoint after M1 | Console first | V1, CG-10 |
| DEC-06 | **Scope guard:** supervise, never execute (ADR-0001) | Composer | E12, E29 |
| DEC-07 | **Headless transport:** same API on a Unix socket (ADR-0004) | TCP admin port | V1, UC-08 |
| DEC-08 | **Listener:** UI_PORT 3030 on loopback | MCP_PORT | S1, S2 |
| DEC-09 | **Origin:** one canonical origin and relying party (RP) ID | Two RP IDs | CG-06, T8 |
| DEC-10 | **Access modes:** A–F; AIRGAP stated per mode | AIRGAP everywhere | CG-04, UC-03 |
| DEC-11 | **Credentials:** passkeys only | Passwords | S4, T2 |
| DEC-12 | **Auth levels:** six levels | Step-up everywhere | S14, S28 |
| DEC-13 | **Device model:** passkey, device and session apart | Device = credential | CG-05, T22 |
| DEC-14 | **Desk and Linux:** hardware keys; hub-host CLI | Passwords | CG-03, S14 |
| DEC-15 | **Elicitation:** not an approval path | Form-mode approval | M18, M19 |
| DEC-16 | **Policy:** hub-wide mode per source | Per-chat modes | V3, V4 |
| DEC-17 | **Migration:** behavior-preserving, with rollback | Reset | CG-14 |
| DEC-18 | **Approval lifecycle:** persisted deadlines | In-memory timers | V5, CG-13 |
| DEC-19 | **Decision integrity:** one decide(); dh1 hashes | Per-surface checks | S15, T17 |
| DEC-20 | **Reliability:** idempotent, explicit, never offline | Optimistic UI | CG-13, M4 |
| DEC-21 | **Pairing:** pair-code admission (ADR-0002) | Show WS_SECRET | CG-02, V12 |
| DEC-22 | **Output:** 64 KiB tail | Metadata only | CG-01, V13 |
| DEC-23 | **Stop:** cancel plus kill | Keep detach | V6, V7 |
| DEC-24 | **Notifications:** content-free, no relay | Rich payloads | S20, T18 |
| DEC-25 | **Telegram:** optional; secret-free parity | Telegram primary | V17, UC-06 |
| DEC-26 | **Frontend:** Preact; 4 packages; strict CSP | Konsta UI | CG-11, S22 |
| DEC-27 | **Untrusted text:** textContent only | Sanitized Markdown | S13, T11 |
| DEC-28 | **Packaging:** hashed assets; container mode | Source only | CG-07, V16 |
| DEC-29 | **Offline:** cache the shell only | Data cache | S27, P8 |
| DEC-30 | **Accessibility:** WCAG 2.2 AA is a Must | Best effort | CG-09 |
| DEC-31 | **Metrics:** local-only MET counters | Telemetry | CG-12, UC-09 |
| DEC-32 | **Backup:** no plaintext secrets in the database | Manual copy | CG-15 |
| DEC-33 | **Assurance:** ASVS L2 and a review | Self-review | S29, M10 |
| DEC-34 | **AIRGAP:** flags load after dotenv; self-test | Docs only | V18 |
| DEC-35 | **Logs:** no agent output in hub.log | Redaction only | V11, S23 |
| DEC-36 | **Installers:** merge .env (Should) | Track elsewhere | V19 |
| DEC-37 | **Panic:** end sessions, pause, kill | No kill | S19, S28 |
| DEC-38 | **Settings:** stay in .env | Hot reload | S30 |
| DEC-39 | **Sizing:** 38–51 person-weeks; upkeep; browser policy | No estimates | CG-10, UC-07 |
| DEC-40 | **Phase 0 scope:** verified V items only | Unverified claims | V1, V13 |
| DEC-41 | **Claims:** qualify UC-01..UC-11 | None | E57 |

| ADR | File | Records | When |
|---|---|---|---|
| ADR-0001 | docs/adr/0001-operator-console.md | The operator console (DEC-01, DEC-06, OWN-11) | Phase 0 |
| ADR-0002 | docs/adr/0002-pair-code-admission.md | Pair-code admission and WS_SECRET hand-off (DEC-21) | Phase 0 |
| ADR-0003 | docs/adr/0003-approval-policy.md | The hub-wide approval policy (DEC-16, DEC-17) | Phase 0 |
| ADR-0004 | docs/adr/0004-admin-socket.md | The admin socket (DEC-07) | Phase 1 |

Later ADRs take the next number, for example the Phase 2 gate (NAT-01) and WS_SECRET retirement (OQ-10).

### 8.11 Glossary

- **Access mode.** How the Console is reached: modes A–F (DEC-10).
- **Admin socket.** The Unix socket that serves the API to the headless CLI.
- **aes128gcm.** The RFC 8291 encryption of every Web Push payload.
- **Agent.** A program a worker runs, such as Claude Code.
- **Agent review (quarantine).** The hold on a changed definition until a decision.
- **agent@node.** An agent on one machine, such as claude@laptop.
- **AIRGAP.** Best-effort refusal of the hub process's outbound connections.
- **AnyAgent Console (the Console).** The installable PWA that the hub serves.
- **APNs (Apple Push Notification service).** Apple's native push. Only the publisher's key can send (P17).
- **Approval flood limit.** The cap on pending approvals per source and token (SEC-32).
- **Approval policy.** The hub-wide mode per source, 'ask' overrides and trust.
- **aria-live.** An HTML attribute that makes screen readers announce changes.
- **Asset manifest.** The Console files with size and SHA-256; the hub serves only these (PKG-01).
- **ASVS / MASVS / WCAG.** OWASP web and mobile security standards; accessibility guidelines.
- **Auth level.** public, enrollment, session, session+uv, step-up or loopback-only.
- **axe-core.** An accessibility test engine that runs in CI.
- **Bidi characters.** Unicode controls that change text direction and can hide content.
- **Build id.** The Console release id; a mismatch blocks decisions until reload.
- **Canonical origin.** The one web address where the Console and passkeys work.
- **Certificate Transparency (CT) log.** A public list of issued TLS certificates. It reveals host names.
- **Chain anchor.** The hash of the last pruned operator-log entry, so the chain still verifies.
- **Chaos test.** A deliberate failure that checks no decision is lost or applied twice.
- **Clear-Site-Data.** A header that deletes the Console's cache and storage (SW-03).
- **Cold and warm start.** Opening the installed Console from its icon (3 s) or from the background (1 s).
- **Container mode.** UI_CONTAINER_MODE=1; published on host loopback only.
- **Content-free push.** Generic text, an opaque id and a count only.
- **Content-free relay.** The Phase 2 (gated) project service that sends fixed-text APNs or FCM wake-ups.
- **CSP and Trusted Types.** Browser rules against injected code.
- **Decision changer.** A verdict event that would change a decision; a metric or spike detects it.
- **Decision hash.** 'dh1:' SHA-256 of what was shown.
- **Decision receipt.** The hub's answer to a decision: Applying…, Applied, Changed since you looked, Expired or Failed.
- **Demo hub.** A project hub with echo-only fixture workers, for App Review.
- **Device.** One browser profile or Home Screen install.
- **Device-bound key.** A credential that never leaves one authenticator.
- **DSA (Digital Services Act).** The EU law that makes store publishers show trader contact details (P29).
- **Dynamic Type.** The iOS text-size setting.
- **Effective configuration.** The settings the hub runs with, each with its source. Secrets show only as set or not set.
- **Enrollment.** Adding a device by link or QR code, passkey and SAS.
- **EOF (end of file).** stdin with nothing to read. Services start the hub this way, so the REPL closes (V1).
- **ESR (Extended Support Release).** Firefox's long-term channel.
- **FCM (Firebase Cloud Messaging).** Google's push service. Chrome Web Push on Android uses it.
- **Fetch Metadata (Sec-Fetch-Site).** A browser header that marks same-site requests. The hub refuses other writes.
- **FIDO2.** The passkey standard: WebAuthn plus the authenticator protocol (CTAP).
- **Fuzz corpus.** Fixed hostile inputs fed into every untrusted field.
- **Gate reason.** The policy rule that held a task, such as 'Source mcp: always'.
- **Gates (Phase 2).** The five DEC-04 conditions for opening Phase 2.
- **Grabber.** The short bar that shows a sheet can be dragged.
- **Grouped inset list.** The iOS list style with rounded groups.
- **Haptics.** Short vibrations that confirm an action. Native only, Phase 2 (gated) (P5).
- **Headless CLI.** `anyagent` commands over the admin socket.
- **HIG (Human Interface Guidelines).** Apple's design rules. "iOS style" follows them.
- **Home Screen web app.** A site that opens full screen from the Home Screen.
- **Hub.** The central process that serves MCP, A2A and the Console.
- **Idempotency key.** A per-write id, so a retry applies once.
- **Inbox.** The tab of items waiting for the operator.
- **Job to be done (JTBD).** "When ..., I want to ..., so that ...".
- **Journey (JRN).** A step-by-step path, tested end to end at its milestone.
- **Key fingerprint.** Grouped SHA-256 of a worker's public key.
- **Liquid Glass.** Apple's translucent material, on navigation only.
- **Live Activity.** A native lock-screen view of ongoing work; Phase 2 (gated), counts only.
- **Local metrics.** MET-01..MET-14, kept only on the hub.
- **M1 checkpoint.** The owner's go or stop after at least 4 weeks of M1 use (OWN-08); a DEC entry.
- **Must / Should / Could.** Required; planned; only if time allows.
- **Native Console.** The Phase 2 (gated) Expo build (NAT).
- **Navigation chrome.** The tab bar, navigation bar, sidebar header and toolbars.
- **Node.** A paired worker: node_id plus an Ed25519 key.
- **Notification id.** A random opaque id of at least 128 bits. Alone it grants nothing.
- **Notifier.** Web Push, ntfy, webhook or Telegram.
- **ntfy / UnifiedPush.** Self-hostable notifications; Google-free Android push.
- **Operator context.** The context.md text added before each context-aware agent's task.
- **Operator log.** The hash-chained record of operator actions.
- **Output tail.** The last 64 KiB of task output, kept 30 days.
- **p95 (95th percentile).** The value that 95 of 100 measurements stay at or below.
- **Pair code.** A single-use 128-bit code, valid 10 minutes.
- **Pair-code admission.** Entry without WS_SECRET for one pairing request.
- **Pairing request.** A worker's request to join.
- **Panic.** Ends other sessions, pauses the hub and, by default, kills tasks.
- **Passkey.** The WebAuthn credential used to sign in.
- **Pause.** A hub state in which no new runs start.
- **Persona (PER).** A described operator type. PER-01 is the owner; the others are synthetic or critic archetypes (E57).
- **Person-week.** One person working full time for one week.
- **Pre-migration snapshot.** A VACUUM INTO copy of the database made before migrations (MIG-02).
- **Presence rule.** No push for an item that a surface showed in the last 60 s.
- **Presentation token.** A Telegram button id tied to a stored decision hash.
- **Preview.** The label on remote modes before the review.
- **Private-CA LAN mode.** Mode E: TLS from the operator's own CA.
- **Proof of possession (PoP).** A token usable only with a fresh device-key signature.
- **Provenance frame.** The labeled block around untrusted text.
- **Push health (Last confirmed).** Delivery proven by a confirmed test; a warning after 14 days.
- **PWA (Progressive Web App).** An installable web app.
- **Reference hub.** The performance test machine: a Raspberry Pi 4 Model B (4 GB) with 10,000 tasks.
- **Release checklist.** What each release pull request completes (QA-13).
- **Relying party ID (RP ID).** The domain a passkey belongs to.
- **REPL (hub REPL).** The hub's `anyagent>` terminal. It needs an open stdin.
- **Request pipeline.** The ten ordered checks on every Console request (ARCH-03).
- **RFC 8785 canonical JSON (JCS).** Fixed JSON bytes for decision hashes and the log chain.
- **Rollback window.** One release in which the previous hub still runs on a migrated database (MIG-05).
- **Rotor.** The VoiceOver control that moves by headings, links and similar.
- **Routed mode.** Gates only capability-routed tasks (formerly 'mcp').
- **Safe area.** The screen area clear of the notch, Dynamic Island and Home indicator.
- **SAS (short authentication string).** A code both enrollment sides show.
- **SBOM (software bill of materials).** A machine-readable list of every package in a release.
- **Scope guard.** NG-01..NG-13 plus ROADMAP:187 and PRD-v2:52; a change needs a new ADR (DEC-06).
- **SEA (Single Executable Application).** The one-file `anyagent` binary.
- **Session.** A signed-in context on one device.
- **Share sheet.** The iOS sharing panel; it holds "Add to Home Screen".
- **Sheet and detent.** A rising panel and its resting heights.
- **Source.** cli, telegram, mcp or a2a.
- **Spike.** A timeboxed experiment before building.
- **SSE and stream ticket.** The live event stream and its 30-second ticket.
- **Standalone mode.** An installed site shown without browser bars.
- **Step-up.** A single-use assertion bound to the decision hash, valid 2 minutes.
- **Surface.** Hub REPL, headless CLI, Telegram or Console.
- **Synced passkey.** A passkey copied by Apple or Google.
- **tailscale serve.** Publishes a local port on the machine's *.ts.net name.
- **TalkBack.** The Android screen reader.
- **Trust (agent).** Skips approval for one agent@node until its definition changes.
- **User verification (UV).** A biometric or passcode check, not bound to a decision.
- **VAPID.** The hub's push identity key pair.
- **Virtual authenticator.** Chromium's software passkey for automated tests.
- **VoiceOver.** The Apple screen reader.
- **Web Push.** The browser push standard.
- **WebAuthn.** The browser API for passkeys and security keys.
- **Worker.** A process that connects to the hub and runs agents.
- **WYSIWYS (What You See Is What You Sign).** Approve exactly what was shown.

**Abbreviations.** A2A: Agent2Agent. ADR: architecture decision record. API: application programming interface. CA: certificate authority. CI: continuous integration. CLI: command-line interface. CORS: Cross-Origin Resource Sharing. CSRF: cross-site request forgery. CSS: Cascading Style Sheets. CTAP: Client to Authenticator Protocol. EU: European Union. HIG: Human Interface Guidelines. HMAC: hash-based message authentication code. HSTS: HTTP Strict Transport Security. HTML: HyperText Markup Language. HTTP(S): Hypertext Transfer Protocol (Secure). IP: Internet Protocol. JSON: JavaScript Object Notation. JWT: JSON Web Token. LAN: local area network. MCP: Model Context Protocol. OS: operating system. OWASP: Open Worldwide Application Security Project. PTY: pseudo-terminal. QR: Quick Response. RFC: Request for Comments, an internet standard. SDK: software development kit. SSH: Secure Shell. TCP: Transmission Control Protocol. TLS: Transport Layer Security. TTY: terminal device. UI: user interface. URL: Uniform Resource Locator, a web address. XSS: cross-site scripting. Other acronyms have their own entry.

### 8.12 Traceability

#### Critic gaps and unsupported claims

**Critic gaps.** CG-01: DEC-22, OWN-05; CORE-18, TASK-04. CG-02: DEC-21; CORE-06, PAIR-02. CG-03: DEC-14, DEC-15; SPK-02, MET-14. CG-04: DEC-10; SPK-03, MODE-01. CG-05: DEC-13; DEV-06, DEV-09. CG-06: DEC-09; ACCESS-02. CG-07: DEC-28; PKG-03. CG-08: DEC-03; SPK-01, ADP-02. CG-09: DEC-30; A11Y-01..A11Y-32, NAT-24. CG-10: DEC-39; the phase plan. CG-11: DEC-26; SPK-04, FE-05. CG-12: DEC-31, OWN-08; MET-01..MET-14. CG-13: DEC-18, DEC-20; CORE-03, INBOX-11. CG-14: DEC-17; MIG-01..MIG-07. CG-15: DEC-32; OPS-01..OPS-04. CG-16: ALT-01..ALT-11; DEC-07.

**Unsupported claims.** UC-01 (DEC-25): Telegram cannot provide WebAuthn step-up or end-to-end encryption. UC-02 (DEC-01): the PWA has domain limits too. UC-03 (DEC-10): AIRGAP is stated per mode. UC-04 (DEC-03): Chrome push goes through Google FCM; de-Googled phones use ntfy. UC-05 (DEC-21): pair-code admission. UC-06 (DEC-41): personas are synthetic (E57). UC-07 (DEC-39): no cost claim without sizes. UC-08 (DEC-07): compared with ALT-01 and ALT-02. UC-09 (DEC-31): the checkpoint uses MET-01. UC-10 (DEC-41): loose precedents (M7, M9). UC-11 (DEC-24): Declarative Web Push encryption is unverified (OQ-22).

#### S1–S30, V1–V19 and journeys

The SEC table maps each S control to its SEC id. Native-only controls map here: S6 to NAT-05, S8 to NAT-06 and NAT-07, the native part of S27 to NAT-16, and MASVS (S29) to NAT-17.

V1: CORE-05, CORE-07. V2: CORE-08. V3: CORE-01, TG-05. V4: CORE-01. V5: CORE-03, TG-02. V6: CORE-09. V7: CORE-10, TG-06. V8: CORE-11. V9: CORE-05, TG-09. V10: CORE-12. V11: CORE-14, TG-08. V12: CORE-06, TG-07. V13: CORE-18. V14, V15: DOC. V16: CORE-21. V17: TG-01. V18: CORE-19. V19: CORE-20.

JRN-01: ENROLL-01, DEV-04. JRN-02: INBOX-07, NOTIF-06. JRN-03: REVIEW-03. JRN-04: PAIR-02, CORE-06. JRN-05: TASK-05. JRN-06: TASK-04. JRN-07: DEV-05, PANIC-07. JRN-08: ENROLL-15. JRN-09: CLI-07. JRN-10: MODE-01. JRN-11: ACCESS-07. JRN-12: TOKEN-03. JRN-13: AUDIT-03. JRN-14: TG-18. JRN-15: NOTIF-15. JRN-16: OPS-03.

#### Screens, metrics and milestones

**Screens to endpoints.** Each SCR spec names its endpoints. In reverse, 85 of the 89 /api/v1 endpoints serve a screen. Two reach their screens through requirements, not SCR specs: GET /api/v1/pairings (PAIR-09) and GET /api/v1/reviews (REVIEW-01, for the Inbox and the Fleet banner). The other four are loopback-only and serve the CLI: POST /api/v1/ui/reset and POST /api/v1/ui/set-origin (CLI-29), POST /api/v1/usage/reset (CLI-25) and POST /api/v1/admin/backup (CLI-23).

**Metrics to goals.** GOAL-01: MET-04, MET-09. GOAL-02: M1 exit. GOAL-03: Phase 1 exit, MET-11. GOAL-04: MET-03, MET-12. GOAL-05: exit criteria. GOAL-06: SPK-07, MET-01. GOAL-07: MET-01, MET-02.

**Requirement × milestone matrix.** NAT is all Phase 2. Quality-attribute ids (SEC, PRIV, PERF, REL, COMPAT, OBS, QA, DOC) carry their own milestone.

| Prefix | Phase 0 | Phase 1 | M1 | M2 | M3 |
|---|---|---|---|---|---|
| CORE, MIG | all | | | | |
| CLI | 01–04 | 05–25 | 26–31 | 32–33 | 34 |
| TG | 01–09 | 10–17 | | 18–21 | |
| ARCH, API, AUTH | ARCH 06; API 04; AUTH 08 | ARCH 05, 07; API 01, 03, 05, 07; AUTH 09 | ARCH 01–04; API 02, 06, 08; AUTH 01–07, 10 | | |
| DATA, EVT, PUSH | DATA 03–05 | | DATA 01; EVT 01–03, 05 | EVT 04; PUSH all | DATA 02 |
| PKG, MODE, FE, SW, OPS | | PKG 08–09; FE 05; OPS 01–02 | PKG 01–07, 10; MODE all; FE 01–04, 06; SW 01–04, 06 | SW 05 | OPS 03–04 |
| DS, NAV, CNT, ADP | | | DS but 13, 21; NAV 01–04, 06–08; CNT but 07; ADP 01, 03–05, 07 | DS 13, 21; NAV 05, 09; CNT 07; ADP 02, 06 | |
| A11Y | | | 01–09, 11–23, 26–32 | 10, 24 | 25 |
| ENROLL, DEV, ACCESS, HOME | | | ENROLL but 12; DEV 01–08; ACCESS, HOME all | | ENROLL 12; DEV 09–10 |
| FLEET, PAIR, REVIEW | FLEET 03, 09; PAIR 05, 06, 11 | | FLEET 01, 02, 04–07, 10; PAIR 04, 09, 10; REVIEW 01, 02, 07, 09 | FLEET 08; PAIR 01–03, 07, 08; REVIEW 03–06 | REVIEW 08 |
| INBOX, TASK, NOTIF | TASK 09 | | INBOX 01–06, 13; TASK 01–04, 10 | INBOX 07–12, 14, 15; TASK 05–08; NOTIF all | |
| TOKEN, AUDIT, CONF, PANIC | AUDIT 01, 08 | TOKEN 02, 08; PANIC 01–03 | TOKEN 01, 07; AUDIT 02, 07, 09, 10; CONF 01–04, 06, 08; PANIC 04 | PANIC 05–07 | TOKEN 03–06; AUDIT 03–06; CONF 05, 07 |

#### Link check and references

A docs job in .github/workflows/ci.yml checks docs/PRD-v3-operator-console.md on every change. It fails on an undefined or duplicate id, a requirement without priority or Traces, a missing SCR id or endpoint, a source id without a register row, or a broken link. It also fails on a raw URL, an emoji, an unknown priority word or a British spelling outside code. Before the PRD merges, a script checks every path:line citation against commit 09d68dd.

The Reference register appendix maps every E, M, P, T, S, V, CG and UC id to its source.

### Open questions

This section depends on OQ-01..OQ-10, OQ-17, OQ-18, OQ-21, OQ-22, OQ-25, OQ-27, OQ-28 and OQ-32. It adds OQ-48..OQ-53.

## Appendix A. Reference register

Every source id used in this document, with its origin. The ids come from the research done for this PRD (2026-11-25). Repository evidence cites `path:line` at commit b854f33 unless noted. Web sources were read through search results and, where possible, the page itself; confidence is given for market and platform findings.

### A.1 Verified current behaviour (V1–V19)

Each claim was checked by one or two independent verifiers who tried to refute it, by reading the code and, where possible, by running the hub. "Partly" means the corrected statement below is what holds.

| Id | Verdict | How checked | What holds (short form) |
|---|---|---|---|
| V1 | partly | both | The terminal CLI stops working whenever the hub's stdin is at EOF. That covers the systemd unit (it sets no StandardInput, so systemd uses /dev/null), quickstart.sh (`< /dev/null`), docker-compose (no stdin_open or tty) and launchd (no StandardInPath). In each case the readline interface created at hub/src/cli.ts:61 closes as soon as it starts. |
| V2 | confirmed | both | The claim is true. The hub CLI makes one readline interface on a TTY, at hub/src/cli.ts:61. It registers only a 'line' listener (hub/src/cli.ts:783). There is no rl.on('SIGINT') or rl.on('close') anywhere in hub/src. While readline runs, the TTY is in raw mode with ISIG off, so the first Ctrl+C sends no signal. |
| V3 | confirmed | both | Confirmed. The approval mode is stored per chat_id in approval_config (chat_id INTEGER PRIMARY KEY, mode default 'off'), and a chat with no row reads as 'off' (hub/src/db.ts:155-158, 663-670). The approval gate in startAgentForTask reads the mode for the chatId it is given (hub/src/manager.ts:167-186, read at :170). |
| V4 | confirmed | both | The claim is correct. In approval mode 'mcp', a task is held for approval only when its routing method is something other than 'explicit' or 'default', which leaves 'matched', 'single' and 'user_selected' (hub/src/manager.ts:171-174). An agent marked trusted skips approval even then (manager.ts:175). |
| V5 | confirmed | both | Confirmed, with several additions. 1. Telegram notice for MCP tasks. When an MCP task needs approval, Telegram gets only the generic notice that every MCP call produces, and only when BOT_TOKEN is set. The text is "MCP: <i>{intent cut to 80 UTF-16 units + '...'}</i> → <code>{agent_name}</code>" (hub/src/index.ts:71-78). |
| V6 | partly | both | Partly true. The CLI and MCP tasks do share chat_id 0. A2A tasks share it as well. When an MCP task is dispatched, the hub calls setActiveSession(agent.node_id, 0, ...), which adds a sessions row with chat_id 0. The CLI finds its own session with getActiveSessionByChatId(0), so that running MCP task becomes the CLI's active session. |
| V7 | confirmed | both | Confirmed. The CLI `stop` (hub/src/cli.ts:325-335) and Telegram `/stop` (hub/src/bot.ts:700-713) do only three things: look up the chat's session, call clearActiveSession(nodeId), which only deletes the hub's `sessions` row (hub/src/gateway.ts:158-160), and call processNextQueued(nodeId) (hub/src/manager.ts:235-260). |
| V8 | confirmed | both | Confirmed, with two refinements. revokeWorker (hub/src/manager.ts:344-346) only calls db.revokeNode (hub/src/db.ts:641-646), which deletes the node's agents, session and nodes rows. It does not touch the gateway's in-memory `sessions` and `nodeMap` (hub/src/gateway.ts:74-75), and it does not close the WebSocket. |
| V9 | confirmed | both | The claim is confirmed. Pending worker pairing requests exist only in a module-level Map in the gateway, `pendingPairs = new Map<string, PendingPair>()` (hub/src/gateway.ts:76). The type is annotated "Pending pair state (in-memory)" (hub/src/types.ts:150-157). Each entry is keyed by the live WebSocket connection id. |
| V10 | confirmed | both | AUTO_APPROVE_LOOPBACK decides only from the raw TCP peer address. The hub saves req.socket.remoteAddress for each WebSocket connection (hub/src/gateway.ts:291). The pair handler auto-approves when AUTO_APPROVE_LOOPBACK === '1' and isLoopbackAddr(session.remoteAddress) is true (hub/src/gateway.ts:434-442; isLoopbackAddr is at hub/src/gateway.ts:54-65). |
| V11 | partly | both | The hub logger (hub/src/logger.ts:61-74) wraps console.log/warn/error so that everything printed is also appended to <hub>/logs/hub.log as JSON lines. Non-string arguments are JSON.stringify'd (logger.ts:49). |
| V12 | confirmed | both | All three parts hold. 1. When WS_SECRET is set, the WebSocket gateway checks the `x-ws-secret` request header with a constant-time compare before it creates any session or reads any JSON-RPC message (hub/src/gateway.ts:271-283). A connection with the header missing or wrong is closed with code 4401 'Invalid or missing WS_SECRET'. |
| V13 | partly | both | The core of the claim is true, and I reproduced it with the real built hub and the stock worker. The stock PTY worker never sends a structured 'result'. It forwards PTY bytes as binary WebSocket frames (worker/src/run.ts:117, worker/src/terminal.ts:38-39) and then sends a JSON-RPC 'exit' (run.ts:120). |
| V14 | confirmed | both | Confirmed. Scoped MCP token management (token list/create/revoke), the MCP audit view (audit [n]), the event log view (events / events watch) and the outbound network log view (net, which needs AUDIT_NETWORK=1) exist only in the interactive hub CLI (hub/src/cli.ts:517-565, 567-582, 420-446, 448-463). |
| V15 | confirmed | both | The claim holds. In interactive mode, add-worker.sh (add-worker.sh:70-94) runs a 3-second mDNS browse for the service type _anyagent._tcp, using `dns-sd -B` (line 75) or `avahi-browse -rt` (line 78). Nothing in hub/, cli/, worker/ or sdk/ advertises over mDNS. |
| V16 | confirmed | both | The claim is true. The `hub` service in docker-compose.yml publishes "8080:8080" and "3000:3000" with the short syntax and no host IP (docker-compose.yml:6-8). 8080 is the worker WebSocket gateway (WS_PORT) and 3000 is the MCP HTTP server (MCP_PORT); see .env.hub.example:6,11 and hub/src/index.ts:20,22. |
| V17 | confirmed | both | Confirmed, with one detail added. Any Telegram slash command the bot does not register is treated as ordinary text by the handler at hub/src/bot.ts:1139-1208, which never checks for a leading "/". |
| V18 | partly | both | The core claim holds, but the claim names the wrong docs and misses the worst defects. AIRGAP and AUDIT_NETWORK only cover TCP opened in the hub process. hub/src/netlog.ts:76-126 patches net.Socket.prototype.connect and the http/https.request module properties. |
| V19 | confirmed | both | Confirmed, with some details added. (1) setup.sh never reads an existing hub/.env. It creates a new WS_SECRET and MCP_TOKEN every time it runs (setup.sh:153-154), then rewrites hub/.env with '>' (setup.sh:163-170). The rewrite also puts WS_PORT/MCP_PORT back to 8080/3000 and removes any other lines (for example AUTO_APPROVE_LOOPBACK). |

### A.2 Repository evidence (E1–E69)

| Id | Stance | Claim | Source |
|---|---|---|---|
| E1 | for | README claims CLI and Telegram are equivalent management interfaces. The code contradicts this: token create/list/revoke, audit, events and net exist only in the CLI; bot.ts registers no such commands (bot.ts:359-888). | README.md:201 |
| E2 | for | The Telegram command list omits token, audit, events and net, so a mobile-only operator cannot manage scoped tokens or inspect the MCP audit log. | README.md:245 |
| E3 | neutral | Tokens are deliberately CLI-only so they never pass through Telegram. This argues against Telegram as the token surface, not against a self-hosted UI; but any UI that shows a token must be self-hosted and served over … | README.md:296 |
| E4 | for | The README's own scoped-token example is a read-only 'dashboard' client, which suggests a dashboard-type consumer was anticipated. The same label is used in hub/test/tokens.test.ts:23. | README.md:288 |
| E5 | neutral | Quarantine review is a diff-reading decision that needs a timely notice. Telegram covers it with a pushed diff and an Approve button (code: hub/src/bot.ts:775-808), but has no reject/revoke button inline. | README.md:303 |
| E6 | for | The architecture separates business logic from frontends, so another frontend (web UI) can be added without touching core logic. | README.md:346 |
| E7 | neutral | Core privacy positioning: any UI must work with no cloud, no telemetry, and air-gapped (no CDN assets, no third-party push). | README.md:38 |
| E8 | neutral | Today mobile access means Telegram; the terminal is the full-management surface. | README.md:39 |
| E9 | neutral | Production guidance is to run the hub as a systemd/launchd service. | README.md:167 |
| E10 | for | (code, inferred) The interactive CLI reads process.stdin. The systemd unit sets no StandardInput (so input is null) and docker-compose.yml has no stdin_open or tty. Under the recommended service or Docker setup … | hub/src/cli.ts:61; packaging/systemd/anyagent-hub.service:14; docker-compose.yml:2-11 |
| E11 | against | PRD v2 makes a web dashboard and a Telegram Mini App explicit non-goals, for lack of evidence of need. | docs/PRD-v2-agent-control-plane.md:50 |
| E12 | against | AnyAgent is not a chat-with-AI product. Telegram is for management, not execution, which argues against a chat-style app. | docs/PRD-v2-agent-control-plane.md:52 |
| E13 | for | Goal G3 targets full system management without SSH. After November it is not met for token or audit management on a service-installed hub (see E1, E10). | docs/PRD-v2-agent-control-plane.md:32 |
| E14 | neutral | Goal G5 sets hard privacy constraints on any interface. | docs/PRD-v2-agent-control-plane.md:36 |
| E15 | neutral | A user story requires triggering tasks from a phone (served today by Telegram). | docs/PRD-v2-agent-control-plane.md:68 |
| E16 | neutral | The v2 appendix names Telegram the sole management plane. This was later superseded by CLI management mode (ROADMAP:53-56). | docs/PRD-v2-agent-control-plane.md:344 |
| E17 | for | An open question about surfacing MCP connection info for client setup is still unresolved; a status page or UI could answer it (ROADMAP:65 also lists 'MCP connection info'). | docs/PRD-v2-agent-control-plane.md:298 |
| E18 | neutral | The promised v2.1 revisit of the dashboard/Mini App decision never happened: the v2.1 appendix covers only agent identity. | docs/PRD-v2-agent-control-plane.md:358 |
| E19 | for | Telegram hard rate limits make streaming output impractical. The doc used this to put execution on MCP, but it is also a Telegram limitation that a self-hosted UI would not have. | docs/RESEARCH-requirement-validation.md:64-70 |
| E20 | against | The market is early-adopter only, which argues against a consumer-polish app. | docs/RESEARCH-requirement-validation.md:79 |
| E21 | neutral | Human-in-the-loop approval is what users want, so fast approval from wherever the operator is matters (Telegram does this today). | docs/RESEARCH-requirement-validation.md:77-78 |
| E22 | against | The Telegram Mini App was deferred because nobody asked and the pinned status covers at-a-glance needs. | docs/RESEARCH-requirement-validation.md:211 |
| E23 | against | Do not compete with Claude Code Remote (which has iOS/Android apps) or Manus on remote-agent or chat UX. | docs/RESEARCH-requirement-validation.md:302-303 |
| E24 | neutral | A competitor already ships native mobile apps for remote agent sessions. | docs/RESEARCH-requirement-validation.md:22 |
| E25 | for | Making Telegram optional was meant to multiply the market. Users without Telegram have no mobile or remote management surface at all. | docs/ROADMAP.md:50 |
| E26 | for | A minimal read-only web status page was planned but is unchecked, and no such route exists (code: hub/src/mcp.ts:668-784 has only health, ready, agent-card, metrics, a2a and MCP). The auth line contradicts itself. | docs/ROADMAP.md:63-67 |
| E27 | for | Alternative interfaces were planned (Discord, Slack, VS Code sidebar status); none is built. | docs/ROADMAP.md:140-142 |
| E28 | against | Explicit decision: no mobile app. Note the Discord bot it cites was never built, so 'Telegram/Discord' means Telegram only. | docs/ROADMAP.md:186 |
| E29 | against | Explicit decision: no complex UI; keep management minimal. | docs/ROADMAP.md:187 |
| E30 | neutral | Native TLS is still unbuilt. A browser or mobile client talking to the hub needs HTTPS, today via a reverse proxy or Tailscale. | docs/ROADMAP.md:149-151 |
| E31 | neutral | Multi-user roles (admin, operator, viewer) are unbuilt. Scoped tokens exist but are not tied to users, which limits any team or shared UI. | docs/ROADMAP.md:159-161 |
| E32 | neutral | No cloud hosting. Any app must talk to the user's own hub, with no vendor relay. | docs/ROADMAP.md:185 |
| E33 | against | Explicit decision: no web UI, because CLI plus Telegram covers the personas and a web UI is unwanted support surface. | docs/RELIABILITY-PLAN.md:173 |
| E34 | for | A QR pairing flow aimed at phones was planned, which suggests mobile is part of onboarding. | docs/RELIABILITY-PLAN.md:68 |
| E35 | for | Telegram bot traffic (intents, results, pairing codes, errors) is visible to Telegram. A self-hosted UI would remove this leak path. | docs/PRIVACY.md:19 |
| E36 | for | For sensitive work the current advice is MCP rather than Telegram. There is no private management alternative. | docs/PRIVACY.md:25 |
| E37 | neutral | The recommended remote-access path (Tailscale) uses plain http/ws with no TLS certificates. Inferred: browsers treat plain HTTP on non-localhost origins as insecure, which limits PWA, service-worker and push features … | docs/NETWORKING.md:53 |
| E38 | neutral | The hub HTTP server cannot be mounted under a path prefix, which constrains serving a UI behind a reverse proxy. | docs/NETWORKING.md:79-80 |
| E39 | neutral | Air-gapped mode refuses outbound connections, so a UI cannot depend on external assets or push services. | docs/NETWORKING.md:138 |
| E40 | neutral | /health, /ready and /metrics are unauthenticated on MCP_PORT (confirmed in hub/src/mcp.ts:669-724). A status page would need its own auth decision. | docs/OPERATIONS.md:73 |
| E41 | for | The MCP audit log is viewable only from the CLI or the raw log file. | docs/OPERATIONS.md:111 |
| E42 | neutral | Bearer tokens must not travel in plaintext over the internet. A UI that uses the same tokens inherits the TLS requirement. | docs/SETUP-WITH-AI.md:108-110 |
| E43 | neutral | Editing agents still requires editing worker/.env and restarting. Sofia's 'edit capabilities from Telegram' wish is unmet; with AR-3, any edit would also trigger quarantine. | docs/AGENT-IDENTITY-PLAN.md:197 |
| E44 | neutral | Hostnames leak into responses. A privacy concern for anything displayed or shared. | docs/AGENT-IDENTITY-PLAN.md:195 |
| E45 | for | November added a quarantine flow that blocks agents until the operator acts, so how fast the operator can respond now matters. | docs/REQUIREMENTS-2026-11.md:55 |
| E46 | for | Scoped-token management was specified as CLI-only. | docs/REQUIREMENTS-2026-11.md:72 |
| E47 | neutral | The audit trail is privacy-first (intent hashed by default) and viewable only via the CLI. | docs/REQUIREMENTS-2026-11.md:63-64 |
| E48 | neutral | The November refresh scoped out interface work entirely. It neither revisits nor reaffirms the UI decisions. | docs/REQUIREMENTS-2026-11.md:5 |
| E49 | neutral | The defensible position is now model-agnostic, free and personal, and governance is what makes it trustworthy. | docs/REQUIREMENTS-2026-11.md:19 |
| E50 | neutral | Hosted offering explicitly excluded again in November. | docs/REQUIREMENTS-2026-11.md:143 |
| E51 | for | Personal users now expect governance controls, so controls that are hard to reach weaken the value proposition. | docs/MARKET-COMPARISON.md:16 |
| E52 | for | The updated one-liner makes the safety controls part of the product promise. | docs/MARKET-COMPARISON.md:19 |
| E53 | for | A competitor's weakness is needing terminal presence for approvals. Approving away from the desk is a differentiator. | docs/MARKET-COMPARISON.md:73 |
| E54 | neutral | Managing machines from a phone is framed as an AnyAgent differentiator over enterprise gateways. | docs/MARKET-COMPARISON.md:70 |
| E55 | against | Telegram as management plane is one of the four unique differentiators, which argues against replacing it (complementing is a separate question). | docs/MARKET-COMPARISON.md:196 |
| E56 | against | Non-technical users are explicitly not the target, which argues against a consumer-grade iOS-style app. | docs/MARKET-COMPARISON.md:202 |
| E57 | neutral | The persona evidence is five written evaluations, not observed users. It is weak evidence either way. | docs/USER-TESTING-personas.md:5 |
| E58 | for | Priya wants mobile dispatch. | docs/USER-TESTING-personas.md:49 |
| E59 | against | Priya finds Telegram sufficient for mobile dispatch. | docs/USER-TESTING-personas.md:69 |
| E60 | against | Jake's pinned Telegram status replaces a monitoring panel. | docs/USER-TESTING-personas.md:98 |
| E61 | against | Jake rates Telegram management production-quality. | docs/USER-TESTING-personas.md:108 |
| E62 | for | Sofia could not see that the connection had failed, which supports visible connection state (a setup/status UX need). | docs/USER-TESTING-personas.md:131 |
| E63 | neutral | Sofia wants agent capabilities to be editable from the mobile surface (she names Telegram). | docs/USER-TESTING-personas.md:139 |
| E64 | against | Sofia rates Telegram's mobile UX highly once set up. Her blocker is setup, not management. | docs/USER-TESTING-personas.md:147 |
| E65 | for | Daniel needs a non-Telegram management interface for sensitive work, and notes the PRD made it a non-goal. | docs/USER-TESTING-personas.md:189 |
| E66 | for | Daniel's key-issue list includes an optional non-Telegram interface; it was omitted from the cross-persona frequency table (PERSONAS:206-223). | docs/USER-TESTING-personas.md:202 |
| E67 | against | No persona lists 'no web UI' or 'no mobile app' as an issue in the cross-persona table. The top-5 fixes are distribution, blocking MCP, a Python SDK, error messages and purge. | docs/USER-TESTING-personas.md:206-235 |
| E68 | neutral | Daniel flags the lack of native TLS on the hub, a prerequisite for any remote browser or mobile client. | docs/USER-TESTING-personas.md:179 |
| E69 | neutral | (code) The hub serves plain ws and http with no TLS option and binds on all interfaces (listen with no host). A UI on MCP_PORT would be LAN-exposed over HTTP by default. | hub/src/gateway.ts:268; hub/src/mcp.ts:668; hub/src/mcp.ts:786 |

### A.3 Market findings (M1–M22)

| Id | Topic | Finding | Confidence | Sources |
|---|---|---|---|---|
| M1 | Claude Code Remote Control: architecture, approvals, push … | Remote Control connects claude.ai/code or the Claude iOS/Android app to a Claude Code session running on the user's machine. 'Your local Claude Code session makes outbound HTTPS requests only and never opens inbound ports'. Messages are routed through the … | high | https://code.claude.com/docs/en/remote-control<br>https://code.claude.com/docs/en/mobile |
| M2 | Claude Code surfaces: Code tab, cloud sessions, Projects … | Anthropic ships no separate Claude Code mobile app. Cloud sessions, Projects, Remote Control and Dispatch all live in the Code tab of the Claude app. Projects are described as a conversation that 'coordinates parallel threads of work' so you can 'see which … | high | https://code.claude.com/docs/en/mobile<br>https://code.claude.com/docs/en/remote-control<br>https://code.claude.com/docs/en/channels<br>https://venturebeat.com/orchestration/anthropic-just-shipped-an-openclaw-killer-called-claude-code-channels |
| M3 | Claude Code Agent View: information architecture for many … | 'claude agents' opens one screen for all background sessions, grouped under headers such as Pinned, Ready for review, Needs input, Working and Completed. Row states: Working, Needs input (yellow), Idle, Completed (green), Failed (red), Stopped (grey). Each … | high | https://code.claude.com/docs/en/agent-view<br>https://cobusgreyling.substack.com/p/claude-code-agent-view<br>https://claudeissues.com/issue/65972-feature-make-the-mobile-code-tab-a-native-client-for-agent-view-background-sessi |
| M4 | Demand and pain signals from Claude Code remote/mobile users | Bug and feature reports from 2026 (via the claudeissues.com mirror of the anthropics/claude-code tracker) cluster around a few themes. (1) Approvals made on Android or mobile do not reach the host, which stays 'Waiting'. 'Approve once' does not stick and the … | medium | https://claudeissues.com/issue/59855-remote-control-android-approvals-do-not-unblock-local-claude-code-tui-host-stays<br>https://claudeissues.com/issue/66043-remote-mobile-approve-once-does-not-stick-identical-permission-prompt-re-appears<br>https://claudeissues.com/issue/93985-bug-mobile-regression-approve-control-no-longer-available-from-the-code-tab-sess<br>https://claudeissues.com/issue/28532-remote-control-frequent-disconnections-requiring-page-refresh |
| M5 | OpenAI Codex: app, web and mobile | On May 14, 2026, OpenAI added Codex to the ChatGPT iOS/Android app as a preview on all plans, including Free and Go. Codex for Mac shows a QR code that the phone scans. From the phone users can review outputs, approve commands, answer clarification requests … | medium | https://9to5mac.com/2026/05/14/openai-brings-codex-control-to-chatgpt-for-iphone-and-android/<br>https://www.macrumors.com/2026/05/15/openai-brings-codex-chatgpt-mobile-app/<br>https://9to5mac.com/2026/05/29/chatgpt-for-ios-can-now-start-codex-work-on-windows/<br>https://openai.com/index/work-with-codex-from-anywhere/ |
| M6 | GitHub Copilot coding/cloud agent on GitHub Mobile | GitHub Mobile can assign issues to Copilot or start a session from a prompt. It has an Agents/'Agent sessions' list with a live log and Stop, and Copilot requests review when it finishes, so the PR can be commented on, approved and merged in the app. … | medium | https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-mobile<br>https://github.blog/changelog/2026-04-01-github-mobile-stay-in-flow-with-a-refreshed-copilot-tab-and-native-session-logs<br>https://github.blog/changelog/2026-04-13-remote-control-cli-sessions-on-web-and-mobile-in-public-preview/<br>https://github.blog/changelog/2026-05-18-remote-control-for-copilot-cli-sessions-now-generally-available-on-mobile-web-and-vs-code/ |
| M7 | Cursor: web/PWA first, then a native iOS app with Live … | Cursor launched agents on web and mobile at cursor.com/agents on June 30, 2025. It was installable as a PWA ('Add to Home Screen') with push notifications when agents complete. On June 29, 2026, Cursor shipped a native iOS app (public beta, iOS/iPadOS 26+ … | high | https://cursor.com/blog/agent-web<br>https://docs.cursor.com/background-agent/web-and-mobile<br>https://cursor.com/blog/ios-mobile-app<br>https://cursor.com/docs/cloud-agent/mobile |
| M8 | Third-party ecosystem of remote approval and monitoring … | Many independent products exist only to supervise or approve coding agents from a phone. Happy (MIT, Expo web+mobile client for Claude Code and Codex, claims end-to-end encryption, push when input is needed or on errors). Omnara (YC S25, launched Aug 2025 … | medium | https://github.com/slopus/happy<br>https://apps.apple.com/us/app/6748571505<br>https://apps.apple.com/app/id6748426727<br>https://raw.githubusercontent.com/omnara-ai/omnara/main/README.md |
| M9 | OpenClaw: hub-served Control UI and native companion apps | The OpenClaw Gateway serves a 'Control UI': a Vite + Lit single-page app at http://<host>:18789/ with a configurable base path. It covers chat, sessions with per-session model and verbosity overrides, cron jobs with run history, exec-approval allowlists and … | medium | https://docs.openclaw.ai/web/control-ui<br>https://unpkg.com/openclaw@2026.6.6/docs/web/control-ui.md<br>https://docs.openclaw.ai/platforms/ios<br>https://www.neowin.net/news/openclaw-now-has-native-mobile-apps-on-ios-and-android/ |
| M10 | Security lesson: internet-exposed agent control panels | Security firms counted tens of thousands of OpenClaw (and earlier-name) Control UIs reachable from the internet in early 2026. Censys counted 21,639 on Jan 31, 2026. SecurityScorecard STRIKE reported 28,663 and then more than 40,000. The Register reported … | medium | https://censys.com/?p=3946<br>https://www.infosecurity-magazine.com/news/researchers-40000-exposed-openclaw<br>https://www.theregister.com/2026/02/09/openclaw_instances_exposed_vibe_code/<br>https://hunt.io/blog/cve-2026-25253-openclaw-ai-agent-exposure |
| M11 | Manus: native app plus Telegram channel | Manus has a native iOS app (iOS 17+, also runs on iPad and Apple-silicon Macs). Tasks run in the cloud and the app 'notifies you when the task is complete'. Android availability was invite-gated in early 2026, and later sources list a Play Store rating. Manus … | medium | https://apps.apple.com/us/app/id6740909540<br>https://manus.im/blog/manus-agents-telegram?lid=o1WCORt7dIPc7CLb<br>https://alternativeto.net/news/2026/2/meta-owned-manus-ai-platform-adds-telegram-support-for-running-full-agents-tasks-in-chats<br>https://sourceforge.net/app/manus-ai/android/ |
| M12 | n8n: desktop web editor; approvals via messaging channels … | n8n's human-in-the-loop for AI tools pauses a workflow and sends the review request through a configured channel: Slack, Discord, Telegram, WhatsApp Business Cloud, Gmail, Google Chat, Outlook or n8n Chat. There is no native n8n mobile app. A 'mobile-friendly … | medium | https://docs.n8n.io/advanced-ai/human-in-the-loop-tools<br>https://community.n8n.io/t/double-click-doesnt-work-on-touchscreen-general-touchscreen-optimization-got-created/747?tl=de<br>https://community.n8n.io/t/mobile-view-layout-bug/7902/2.md<br>https://www.producthunt.com/products/nodey-n8n-in-your-pocket |
| M13 | Admin UIs of self-hosted MCP gateways | IBM ContextForge: optional Admin UI at /admin (Jinja2 + HTMX + Alpine.js + Tailwind), with a servers catalog of real and virtual servers, a real-time log viewer with filter, search and export, a JWT in an HTTP-only cookie, separate UI and Admin-API enable … | medium | https://ibm.github.io/mcp-context-forge/latest/overview/ui/<br>https://github.com/IBM/mcp-context-forge<br>https://github.com/obot-platform/obot<br>https://obot.ai/blog/building-a-secure-mcp-platform-with-obot/ |
| M14 | Reference model: Home Assistant companion apps and push … | The Home Assistant companion apps send push through a project-operated relay (Firebase Cloud Messaging forwarding to APNs/FCM). Opting out of Firebase on iOS stops notifications. The relay is capped at 150 notifications per device per 24 hours. 'Local push' … | high | https://developers.home-assistant.io/docs/app_integration_notifications<br>https://developers.home-assistant.io/docs/api/native-app-integration/notifications<br>https://companion.home-assistant.io/docs/notifications/notification-local<br>https://companion.home-assistant.io/docs/notifications/actionable-notifications |
| M15 | Reference model: ntfy (and UnifiedPush) for self-hosted push | A self-hosted ntfy server can deliver instantly to the ntfy iOS app only by forwarding a 'poll request' to an upstream (normally ntfy.sh, which holds the APNs connection). The poll request carries the message ID, and the phone fetches the body from the user's … | medium | https://docs.ntfy.sh/config/<br>https://docs.ntfy.sh/known-issues/<br>https://docs.ntfy.sh/privacy/<br>https://github.com/binwiederhier/ntfy/issues/331 |
| M16 | PWA path on iOS: Web Push, Declarative Web Push, HTTPS via … | iOS/iPadOS 16.4+ supports Web Push only for web apps added to the Home Screen. A Safari tab cannot subscribe, and the permission prompt must follow a user tap. iOS 18.4 added Declarative Web Push, where the message describes the notification and no service … | medium | https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/<br>https://webkit.org/?p=16535<br>https://developer.apple.com/videos/play/wwdc2025/235<br>https://documentation.onesignal.com/docs/web-push-for-ios |
| M17 | Reference patterns: Tailscale, Jellyfin, Immich onboarding … | Tailscale: with device approval on, new devices appear on the Machines page with a 'Needs approval' badge and cannot pass traffic until an admin approves. Pre-approved auth keys skip this. I found no evidence that approvals can be done in the iOS app; that is … | medium | https://tailscale.com/kb/1099/device-approval<br>https://tailscale.com/blog/reimagining-tailscale-for-ios<br>https://jellyfin.org/docs/general/server/quick-connect<br>https://github.com/orgs/jellyfin/discussions/16470 |
| M18 | MCP Apps extension: status and fit for AnyAgent | MCP Apps (SEP-1865, extension id io.modelcontextprotocol/ui) has a stable spec version 2026-01-26 in the modelcontextprotocol/ext-apps repo. A tool references a ui:// resource (MIME text/html;profile=mcp-app) that the host renders in a sandboxed iframe, with … | medium | https://github.com/modelcontextprotocol/ext-apps<br>https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx<br>https://claude.com/docs/connectors/building/mcp-apps/design-guidelines<br>https://community.openai.com/t/bug-chatgpt-mobile-app-fails-to-render-mcp-app-widget-when-the-widget-linked-tool-is-called-after-another-tool-in-the-same-assistant-turn-regression-july-10/1387449 |
| M19 | MCP elicitation as an in-client approval channel | MCP elicitation lets a server ask the user for input mid-call, in form mode or URL mode (added in 2025-11-25). URL mode sends the user to an external page for sensitive interactions, and 'accept' only means the user agreed to open the link. The 2026-07-28 … | low | https://mcp.mintlify.app/specification/2026-07-28/client/elicitation<br>https://workos.com/blog/mcp-2025-11-25-spec-update<br>https://www.devmoment.dev/journal/mcp-elicitation-field-log-2026<br>https://promptsrush.com/blog/mcp-elicitation |
| M20 | Telegram Mini Apps as a low-cost richer interface | Telegram Mini Apps 2.0 (Bot API 9.1, July 2025) added full-screen mode, home-screen shortcuts (addToHomeScreen), geolocation, device motion and custom loading screens. 2026 Bot API releases (9.5, 9.6, 10.1) made only small Mini App changes. | medium | https://www.telegram.org/blog/fullscreen-miniapps-and-more<br>https://core.telegram.org/bots/webapps.md<br>https://www.neowin.net/news/telegram-revamps-mini-apps-with-full-screen-support-home-screen-shortcuts-and-a-lot-more/ |
| M21 | Demand signals: approvals, live progress, diffs, cost | Across sources, four needs recur. (1) Approvals on the go: built into Claude, Codex, Copilot, Cursor and OpenClaw, plus at least 8 third-party approval apps (M8), and the most common complaint is that approvals fail to arrive (M4). (2) Live progress: Agent … | medium | https://code.claude.com/docs/en/agent-view<br>https://cursor.com/docs/cloud-agent/mobile<br>https://apps.apple.com/app/id6757966311<br>https://claudeissues.com/issue/61160-feature-remote-control-mobile-web-ui-add-file-tree-branch-info-and-diff-view |
| M22 | 'iOS style' design baseline in 2026 | Apple's current design language is Liquid Glass (announced June 2025, across iOS/iPadOS/macOS/watchOS/tvOS 26). It uses translucent controls that 'act as a distinct functional layer that sits above apps' and adapts to light and dark. Apple published updated … | low | https://www.apple.com/newsroom/2025/06/apple-introduces-a-delightful-and-elegant-new-software-design/<br>https://www.macrumors.com/2025/06/11/apple-updates-design-resources-ios-26/<br>https://cursor.com/docs/cloud-agent/mobile |

### A.4 Platform findings (P1–P30)

| Id | Topic | Finding | Confidence | Sources |
|---|---|---|---|---|
| P1 | Current iOS version | iOS 27 is the current major release. It became public on 14 Sep 2026, the same day Safari 27 shipped. Search summaries name iOS 27.2.1 (9 Nov 2026) as the newest point release, with 27.3 in developer beta (beta 2 on 16 Nov 2026). iOS 26 still receives … | medium | https://www.macworld.com/article/1659017/ios-versions-list.html<br>https://www.macworld.com/article/2986799/ios-27-new-iphone-features-release-date-beta-compatiblity-apple-intelligence-siri.html<br>https://en.wikipedia.org/wiki/IOS_27<br>https://webkit.org/blog/18325/webkit-features-for-safari-27-0/ |
| P2 | Design language: Liquid Glass | Liquid Glass (introduced with iOS 26 at WWDC25) is still Apple's design language. Per the HIG it is 'a distinct functional layer for controls and navigation elements — like tab bars and sidebars — that floats above the content layer'. The HIG says 'Don't use … | high | https://developer.apple.com/design/human-interface-guidelines/materials.md<br>https://developer.apple.com/videos/play/wwdc2025/323/<br>https://www.tomsguide.com/phones/iphones/ios-27-is-official-all-the-new-upgrades-and-features-announced-at-wwdc-2026<br>https://www.pcquest.com/software/ios-27-liquid-glass-slider-wwdc-2026-12020131 |
| P3 | HIG components that define 'iOS style' | Tab bars (HIG updated 8 Jun 2026): float at the bottom on Liquid Glass and can minimize on scroll. An optional search tab sits at the trailing end. Tabs are for navigation, not actions. Don't hide or disable tabs; explain empty sections instead. Use short … | high | https://developer.apple.com/design/human-interface-guidelines/tab-bars.md<br>https://developer.apple.com/design/human-interface-guidelines/sheets.md<br>https://developer.apple.com/design/human-interface-guidelines/lists-and-tables.md<br>https://developer.apple.com/videos/play/wwdc2025/323/ |
| P4 | SF Symbols and the system font on the web | SF Symbols 8 (WWDC26) has over 7,000 symbols in 9 weights and 3 scales. The HIG points to SF Symbols' terms, which forbid use in app icons, logos or other trademarked use. Developer-forum readings of the license suggest it covers apps on Apple platforms (and … | medium | https://developer.apple.com/wwdc26/guides/design/<br>https://developer.apple.com/design/human-interface-guidelines/sf-symbols.md<br>https://developer.apple.com/forums/thread/837003<br>https://developer.apple.com/forums/thread/757407 |
| P5 | Dynamic Type, haptics and dark mode in a web app | Safari does not scale page text with the iOS Text Size setting unless the page uses the non-standard `font: -apple-system-body` shorthand (usually wrapped in @supports). Setting font-size on the same element breaks the link, and rem units stay at 16px. A CSS … | medium | https://frontendmasters.com/blog/letting-ios-text-size-setting-affect-font-size-on-the-web/<br>https://dev.to/colingourlay/how-to-support-apple-s-dynamic-text-in-your-web-content-with-css-40c0<br>https://bugs.webkit.org/show_bug.cgi?id=260880<br>https://drafts.csswg.org/css-env-1/explainers/env-preferred-text-scale.html |
| P6 | Home Screen web apps (PWA) on iOS 26/27 | Since iOS/iPadOS 26, every site added to the Home Screen opens as a standalone web app by default; the user can switch 'Open as Web App' off. Safari 27 (Sep 2026) added the Service Worker static routing API, a performance feature. Secondary sources report … | medium | https://www.macrumors.com/2025/06/18/safari-changes-on-ios-26/<br>https://heise.de/-10749652<br>https://www.idownloadblog.com/?p=1042117<br>https://webkit.org/blog/18325/webkit-features-for-safari-27-0/ |
| P7 | Web Push on iOS: install requirement and rules | Apple: web push works for 'Home Screen web apps in iOS 16.4 or later'; a Safari tab cannot subscribe. Permission must be requested from a user gesture. 'Safari doesn't support invisible push notifications' — if a push is not shown at once, Safari revokes … | high | https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers<br>https://developer.apple.com/tutorials/data/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers.md<br>https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/<br>https://webkit.org/?p=16535 |
| P8 | PWA background limits and storage eviction | Home Screen web apps get no general background execution: the service worker runs for push handling, and secondary sources say there is no Background Sync. On storage, Safari caps script-writable storage (IndexedDB, localStorage, service-worker registrations) … | medium | https://webkit.org/?p=14403<br>https://bugs.webkit.org/show_bug.cgi?id=237350<br>https://bugs.webkit.org/show_bug.cgi?id=232302<br>https://developer.apple.com/forums/thread/710157 |
| P9 | EU DMA and web apps | In Feb 2024 Apple confirmed iOS 17.4 would stop running Home Screen web apps standalone in the EU, then reversed this on 1 Mar 2024. Web apps continue in the EU but must be built on WebKit. Apple has allowed alternative browser engines in the EU since iOS … | medium | https://www.macrumors.com/2024/02/15/ios-17-4-web-apps-removed-apple/<br>https://www.macrumors.com/2024/03/01/apple-walks-back-decision-to-disable-eu-web-apps/<br>https://techcrunch.com/2024/03/01/apple-reverses-decision-about-blocking-web-apps-on-iphones-in-the-eu/?guccounter=2<br>https://www.macrumors.com/2026/11/23/coalition-of-eu-businesses-challenges-apple/ |
| P10 | Native option: SwiftUI | SwiftUI apps get Liquid Glass tab bars, sheets and toolbars automatically when rebuilt with the current SDK. They also get full access to ActivityKit (Live Activities), WidgetKit, App Intents/App Shortcuts, Notification Service Extensions, actionable … | high | https://developer.apple.com/videos/play/wwdc2025/323/<br>https://developer.apple.com/news/upcoming-requirements/<br>https://www.home-assistant.io/blog/2026/07/07/companion-app-changing-support-for-apple-platforms/ |
| P11 | Cross-platform: React Native / Expo | Expo SDK 58 (15 Oct 2026) ships React Native 0.88, builds against the iOS 27 SDK, and moved Expo Router native tabs out of experimental. Native tabs use the real system tab bar, so they render as Liquid Glass. expo-glass-effect provides a GlassView with … | medium | https://expo.dev/changelog/sdk-58<br>https://expo.dev/changelog/sdk-55<br>https://docs.expo.dev/router/advanced/native-tabs/<br>https://expo.dev/blog/expo-router-v55-more-native-navigation-more-powerful-web |
| P12 | Cross-platform: Capacitor + Ionic (iOS mode) | Capacitor 8 (announced 8 Dec 2025) defaults new iOS projects to Swift Package Manager and needs Node 22+. Ionic's built-in iOS mode does not officially implement iOS 26 Liquid Glass; feature request ionic-framework#30466 is still open. Community themes fill … | medium | https://ionic.io/blog/announcing-capacitor-8<br>https://capawesome.io/docs/blog/updating-to-capacitor-8/<br>https://github.com/ionic-team/ionic-framework/issues/30466<br>https://www.npmjs.com/package/@rdlabo/ionic-theme-ios26 |
| P13 | Cross-platform: Flutter (Cupertino) | Stable Flutter Cupertino has no official Liquid Glass. In June 2025 the Flutter team said it was 'not developing the new Apple'26 UI design features in the Cupertino library right now'. Material and Cupertino are being split into standalone packages … | medium | https://github.com/flutter/flutter/issues/170310<br>https://github.com/flutter/flutter/issues/197365<br>https://liquidglassdesign.com/blog/flutter-liquid-glass-packages<br>https://theflutterk.it.com/blog/flutter-liquid-glass-ios-26-cupertino-guide |
| P14 | Web UI kits that look native on iOS | Framework7 v9's official migration guide says it 'brings all new iOS 26 styles across all components'. A forum report shows a bottom-tab bug in a standalone PWA on iOS 26.1 that persisted in F7 9.0.0 and appeared fixed by iOS 26.2 beta 3. Konsta UI (Tailwind … | medium | https://cdn.framework7.io/docs/migration-from-v8-to-v9.html<br>https://forum.framework7.io/t/kitchen-sink-pwa-ios-26-1-bottom-tabs-issue/24786<br>https://konstaui.com/vue/glass<br>https://tailkits.com/components/konsta-ui/ |
| P15 | App Store precedent: clients for the user's own server | Home Assistant (published under Nabu Casa's developer account since 2020), Jellyfin's Swiftfin (on the App Store since Dec 2022), Nextcloud and Immich all ship free iOS apps that only work against a server the user runs. Immich's listing says 'you will need … | medium | https://apps.apple.com/app/immich/id1613945652<br>https://apps.apple.com/us/app/swiftfin/id1604098728<br>https://jellyfin.org/posts/2022/12/29/swiftfin<br>https://apps.apple.com/us/app/nextcloud/id1125420102 |
| P16 | App Review guideline risks | Guideline 2.1: include demo account info '(and turn on your back-end service!)'; a built-in demo mode is allowed only 'with prior approval by Apple'. A Pi-hole companion app (LAN-only, no public endpoint) was rejected under 2.1 for lack of reviewer access. … | medium | https://developer.apple.com/app-store/review/guidelines/<br>https://developer.apple.com/forums/thread/815919<br>https://expo.dev/articles/shipping-to-the-app-stores/app-store-rejection-reasons<br>https://mjtsai.com/blog/2024/08/21/self-hosted-vpn-app-rejected-due-to-iap |
| P17 | APNs requirements for a self-hosted server | Native push needs a JWT signed with an APNs .p8 key from the app publisher's developer account. Apple: 'this key must remain private to prevent anyone else from generating those tokens'. Keys are team-scoped or topic-scoped; tokens are refreshed every 20–60 … | high | https://developer.apple.com/tutorials/data/documentation/usernotifications/establishing-a-token-based-connection-to-apns.md<br>https://developer.apple.com/tutorials/data/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications.md |
| P18 | Push relay patterns and what leaves the network | Home Assistant: per its docs, push notifications are the only feature that sends message content outside the instance, via Google Firebase Cloud Messaging. They are not end-to-end encrypted per official docs and forum answers. On iOS, opting out of Firebase … | medium | https://companion.home-assistant.io/docs/data-handling/<br>https://companion.home-assistant.io/docs/notifications/notification-details<br>https://developers.home-assistant.io/docs/api/native-app-integration/notifications<br>https://community.home-assistant.io/t/discussion-privacy-of-app-notifications-sent-through-apple-google-servers/983897 |
| P19 | Web Push via Apple's push service: data exposure | With Web Push the hub sends to the endpoint Safari issued (Apple's push service) using its own VAPID key pair, with no Apple account. The payload is encrypted by the sending server, so Apple relays ciphertext plus metadata: endpoint, timing, size, TTL … | high | https://developer.apple.com/tutorials/data/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers.md<br>https://datatracker.ietf.org/doc/html/rfc8030 |
| P20 | Live Activities for task progress | The HIG says Live Activities suit tasks 'that have a defined beginning and end' and 'don't exceed eight hours'. They appear on the Lock Screen, the Dynamic Island, StandBy, the Apple Watch Smart Stack, the Mac menu bar (HIG updated 13 Oct 2026) and CarPlay … | high | https://developer.apple.com/design/human-interface-guidelines/live-activities.md<br>https://developer.apple.com/tutorials/data/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications.md |
| P21 | Widgets and App Intents/Shortcuts | Widgets 'periodically refresh … but don't support continuous, real-time updates'. They can include buttons and toggles that run App Intents without launching the app, and they appear on the Home Screen, Lock Screen, Mac desktop, Watch Smart Stack and other … | high | https://developer.apple.com/design/human-interface-guidelines/widgets.md<br>https://developer.apple.com/design/human-interface-guidelines/app-shortcuts.md |
| P22 | Actionable notifications and Apple Watch approvals | Native actionable notifications show buttons, and text-input actions, that run 'without launching the corresponding app'; the app handles the action in the background. UNNotificationActionOptions.authenticationRequired means 'The action can be performed only … | high | https://developer.apple.com/tutorials/data/documentation/usernotifications/declaring-your-actionable-notification-types.md<br>https://developer.apple.com/tutorials/data/documentation/usernotifications/unnotificationactionoptions.md<br>https://developer.apple.com/design/human-interface-guidelines/live-activities.md |
| P23 | HTTPS / secure-context requirement | Service Workers, the Push API and Web Authentication are restricted to secure contexts. http://localhost counts as secure, but a phone reaching http://192.168.x.x does not. AnyAgent's hub HTTP server is plain node `http` (hub/src/mcp.ts:1, 668, 786), and the … | high | https://developer.mozilla.org/docs/Web/Security/Secure_Contexts/features_restricted_to_secure_contexts<br>https://developer.mozilla.org/en-US/docs/Web/Security/Secure_contexts<br>https://web.dev/articles/when-to-use-local-https.md.txt |
| P24 | Remote access: Tailscale | With MagicDNS and HTTPS enabled, each node gets a Let's Encrypt certificate for machine.tailNNNN.ts.net, and `tailscale serve` provides an HTTPS reverse proxy. Bare hostnames cannot get HTTPS, and certificates created with `tailscale cert` must be renewed by … | high | https://tailscale.com/kb/1153/enabling-https/<br>https://tailscale.com/docs/how-to/set-up-https-certificates<br>https://tailscale.com/kb/1291/ios-vpn-on-demand<br>https://tailscale.com/blog/pricing-v4 |
| P25 | Remote access: Cloudflare Tunnel and WireGuard | Cloudflare Tunnel connects outbound from the server, and Cloudflare documents full WebSocket support on the Free plan. In the standard setup the visitor's TLS terminates at Cloudflare's edge, so Cloudflare handles requests unencrypted. Self-hosters keep TLS … | medium | https://developers.cloudflare.com/cloudflare-one/faq/tunnel/<br>https://developers.cloudflare.com/network/websockets/<br>https://www.ssdnodes.com/learn/is-cloudflare-tunnel-secure<br>https://help.nextcloud.com/t/is-cloudflare-tunnel-safe-privacy-focused/150268 |
| P26 | Passkeys: PWA versus native for arbitrary self-hosted … | A native app can use passkeys only for domains in its Associated Domains entitlement ('webcredentials:<fully qualified domain>'), which is fixed when the app is built. iOS fetches the apple-app-site-association file through Apple's CDN. Bypassing the CDN is … | medium | https://developer.apple.com/tutorials/data/documentation/bundleresources/entitlements/com.apple.developer.associated-domains.md<br>https://developer.apple.com/forums/thread/772217<br>https://auth0.com/docs/get-started/universal-components/ios/components/factors/passkeys |
| P27 | Native networking on the LAN: ATS and Local Network privacy | From iOS 17, App Transport Security no longer allows connections to IP addresses by default. NSAllowsLocalNetworking allows unqualified names, .local names and IP addresses, and specific IPs/CIDR ranges can be added under NSExceptionDomains. Apps that reach … | high | https://developer.apple.com/tutorials/data/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking.md<br>https://developer.apple.com/tutorials/data/documentation/technotes/tn3179-understanding-local-network-privacy.md<br>https://developer.apple.com/forums/thread/761927 |
| P28 | Android parity | Android Chrome delivers web push from a normal browser tab with no install (vendor documentation). Native Android push normally means Google FCM. UnifiedPush, with ntfy as a common distributor, is the Google-free alternative but needs battery-optimisation … | medium | https://help.pushwoosh.com/hc/en-us/articles/31253741121693-Which-browsers-support-web-push-notifications<br>https://documentation.onesignal.com/docs/web-push-for-ios<br>https://f-droid.org/2022/12/18/unifiedpush.html<br>https://support.google.com/googleplay/android-developer/answer/6112435 |
| P29 | Apple cost and maintenance overhead | The Apple Developer Program costs US$99 per membership year; fee waivers exist only for eligible nonprofits, accredited education institutions and government entities. Current upload rules: builds must use Xcode 26+ with the iOS 26 SDK (since 28 Apr 2026) and … | high | https://developer.apple.com/programs/whats-included/<br>https://developer.apple.com/news/upcoming-requirements/<br>https://developer.apple.com/forums/thread/832543 |
| P30 | Synthesis (inference, not a sourced fact) | The web platform now covers the core 'iOS-style control panel' needs: standalone Home Screen app, push (Home Screen install only), badging, passkeys over HTTPS, and Liquid-Glass-like UI kits (Framework7 v9, Konsta UI). It falls short of native in five areas … | medium | https://developer.apple.com/tutorials/data/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers.md<br>https://developer.apple.com/tutorials/data/documentation/usernotifications/establishing-a-token-based-connection-to-apns.md<br>https://cdn.framework7.io/docs/migration-from-v8-to-v9.html<br>https://developer.apple.com/design/human-interface-guidelines/live-activities.md |

### A.5 Threats (T1–T28)

| Id | Severity | Threat | Mitigation |
|---|---|---|---|
| T1 | critical | An unauthenticated or LAN-exposed management interface gives remote code execution on every worker | Require authentication by default on every UI route, read-only views included. Serve the UI on its own listener, bound to 127.0.0.1 by default. Allow a non-loopback bind only with explicit opt-in … |
| T2 | high | Password login is phishable and can be brute-forced | No passwords in v1. Passkeys (WebAuthn, userVerification=required) are the only interactive login, and recovery goes through the CLI on the hub host. If passwords are ever added, they are only an … |
| T3 | high | Reusing MCP bearer tokens (MCP_TOKEN or scoped tokens) as the UI login | The UI never accepts MCP or A2A bearer tokens or WS_SECRET as credentials; UI credentials are a separate class. MCP and A2A endpoints never accept UI cookies or sessions. When the UI creates a token … |
| T4 | high | Passkeys need HTTPS and a domain name, so LAN-IP setups fall back to weak auth | Offer three explicit modes. (a) Loopback only: http://localhost, with relying-party ID 'localhost'. (b) HTTPS on a stable hostname, with that hostname as the relying-party ID: Tailscale MagicDNS plus … |
| T5 | high | Hijacking device enrollment or QR pairing (QRLJacking, device-code-style phishing, enrollment code captured) | Show the enrollment QR only on a trusted display. That means the hub-host terminal, through a command that writes to the DB like cli/src/commands/pair.ts, or an authenticated session after step-up. … |
| T6 | high | Session theft, session fixation, or sessions that live too long | Use opaque server-side sessions: at least 128 random bits, stored hashed. Set the cookie with the __Host- prefix and Secure, HttpOnly, SameSite=Strict and Path=/. Rotate the session ID on login and … |
| T7 | high | Cross-site request forgery (CSRF) on state-changing UI APIs | Use SameSite=Strict cookies. Reject any state-changing request unless Sec-Fetch-Site is same-origin, or, when that header is missing, the Origin header equals the configured UI origin. Accept only … |
| T8 | medium | DNS rebinding and Host-header abuse against hub listeners | Check the Host header against an allowlist and the Origin header against an allowlist on every listener: UI, MCP and A2A. Never grant authentication or skip enrollment because of the source IP or … |
| T9 | high | CORS misconfiguration exposes tasks and results to any website | Serve the UI from the hub's own origin and send no CORS headers on the UI API. Native apps are not browsers and do not need CORS. A CI test asserts that UI routes never return … |
| T10 | medium | Clickjacking on approve or trust buttons | Send CSP frame-ancestors 'none' and X-Frame-Options: DENY on every UI response. Sensitive actions require a WebAuthn step-up. Confirmations need a deliberate second action and never go through on a … |
| T11 | critical | Stored XSS from worker-supplied or agent-produced data shown in the browser | Treat every string from a worker, an MCP client or an agent as untrusted text. Render it only through textContent or the framework's auto-escaping. Ban innerHTML-class sinks with a lint rule and … |
| T12 | high | Rendered content makes the browser send data out (data exfiltration and a broken privacy promise) | Set CSP default-src 'self', img-src 'self' data: and connect-src 'self'. Never load remote images in rendered output and never unfurl links. Send Referrer-Policy: no-referrer. Show outbound URLs as … |
| T13 | high | Internet exposure and trust derived from the source IP or a proxy | Make Tailscale or WireGuard (no public port) the documented default for remote access. Allow public exposure only with passkeys, HSTS, rate limits and an explicit TRUSTED_PROXIES setting. Never … |
| T14 | high | Missing or weak TLS | Require HTTPS for any UI not on loopback, with HSTS and TLS 1.2 or later (1.3 preferred). Support tailscale cert, ACME and operator-supplied certificates as first-class options. The native app pins … |
| T15 | medium | Brute force and resource abuse | Apply per-IP and global rate limits with exponential backoff to authentication, enrollment and approval endpoints. Enrollment secrets carry at least 128 bits and are burned after N failures. Cap … |
| T16 | high | Approval phishing and fatigue on the phone: the operator does not approve exactly what was shown (WYSIWYS) | Apply What-You-See-Is-What-You-Sign. Show the full intent, agent@node, the binary, the complete arguments and diff with changes highlighted, the worker's key fingerprint, the source address and the … |
| T17 | high | Approval race: the operator approves a definition they never saw (time-of-check/time-of-use) | Every approval request carries what was displayed: the definition hash for agent reviews, the worker public-key fingerprint for pairings, and the task id plus intent hash for tasks. The server … |
| T18 | high | Push notification payloads and metadata leak private data | Push is opt-in per device and off by default. Payloads carry no content: something like '1 item needs your attention' plus an opaque id; the app fetches the details over the authenticated channel. … |
| T19 | high | The UI breaks AIRGAP and the 'no outbound calls' privacy promise | The UI bundle loads nothing from third-party origins, enforced by CSP and by a CI check on the built assets. Any push or remote feature fails fast when AIRGAP=1, mirroring the existing BOT_TOKEN … |
| T20 | high | Frontend supply-chain compromise | Keep the frontend minimal: no framework, or one small one. Pin exact versions in a lockfile and install with npm ci --ignore-scripts. Use a dependency cooldown such as pnpm minimumReleaseAge, and … |
| T21 | medium | No accountability for actions taken in the UI | Keep an append-only operator audit log for the UI, the CLI and Telegram. Each entry records the actor (credential or device), session id, source IP, user agent, action, target, decision hash and … |
| T22 | high | Lost or stolen phone | Give each device its own credential, revocable from the CLI or from any other device. Revocation immediately kills that device's sessions, keys and push subscription, and is audited. Every sensitive … |
| T23 | medium | Revocation that does not cut live connections | Revocation terminates in-memory sessions and open streams immediately, for both workers and UI devices, and a test covers it. Long-lived streams re-check the session on every message. |
| T24 | high | Cross-site WebSocket or SSE hijacking of live task output | Check Origin against an allowlist on every UI WebSocket or SSE handshake. Authenticate streams with short-lived, single-use tickets, and keep SameSite=Strict. Never multiplex UI streams onto the … |
| T25 | medium | Secrets written to logs, then exposed through a log viewer or backups | Never print secrets through console.log. Redact tokens, cookies and enrollment codes in every logger. The UI log viewer shows structured events only, never raw hub.log. When the UI must show a … |
| T26 | medium | The approval policy and operator model are inconsistent, so a UI can silently change or miss approval rules | Define one operator identity and explicit hub-wide policies, such as an approval policy per agent@node and per source (MCP, A2A, UI, Telegram), shown the same way in every interface. Editing the … |
| T27 | low | Information leaks from unauthenticated endpoints | Serve no UI data without authentication. Add an option to restrict /health and /metrics to loopback or to a token. The Agent Card stays opt-in and off the UI origin. |
| T28 | medium | Sensitive data left behind on the device | Send Cache-Control: no-store on API responses. The service worker caches static assets only. Clear storage on logout and on revocation. A native app blanks its UI when backgrounded and uses the … |

### A.6 Security requirements from the threat model (S1–S30)

| Id | Requirement |
|---|---|
| S1 | Every UI page and API route requires an authenticated session, read-only views included. The only exceptions are the login and enrollment pages and static assets. This replaces ROADMAP 1.3's 'No auth required' status page (docs/ROADMAP.md:66). |
| S2 | The UI runs on its own listener (for example UI_PORT), separate from MCP port 3000 and worker port 8080, and binds to 127.0.0.1 by default. Binding beyond loopback requires an explicit UI_BIND setting, TLS (or a declared TLS-terminating proxy through TRUSTED_PROXIES plus an https public URL), and … |
| S3 | HTTPS is mandatory for any UI not on loopback: TLS 1.2 or later (1.3 preferred) and HSTS. Setup supports tailscale cert, ACME (HTTP-01 or DNS-01) and operator-supplied certificates, and warns that tailscale cert and ACME publish the hostname in public Certificate Transparency logs. |
| S4 | Interactive login uses passkeys only (WebAuthn, userVerification=required, discoverable credentials allowed). There are no passwords in v1. MCP_TOKEN, scoped MCP tokens, A2A tokens and WS_SECRET are never accepted as UI credentials. The relying-party ID is set once at setup and shown to the … |
| S5 | Root of trust and recovery live on the hub host. The command 'anyagent ui enroll' writes to the DB, following the pattern of cli/src/commands/pair.ts. It prints a QR code and a text code to the terminal only, never through the mirrored console.log (logger.ts:71). The enrollment secret is … |
| S6 | Pairing a phone by QR code (the native app, or deployments without a domain): the app generates a key that cannot be exported (Secure Enclave or Android Keystore). The QR code carries the hub URL, the enrollment secret and the hub's TLS public-key fingerprint, and the app pins that key. The … |
| S7 | Browser sessions are opaque and held on the server: at least 128 bits from a CSPRNG, stored hashed. The cookie is '__Host-' prefixed with Secure, HttpOnly, SameSite=Strict and Path=/. The session id rotates on login and on step-up. Defaults are a 15-minute idle timeout and an 8-hour absolute … |
| S8 | If a native app is built, it authenticates with short-lived access tokens obtained by signing a challenge with its device-bound key (proof of possession), never with a long-lived bearer token. The device key is protected with biometryCurrentSet (or the platform equivalent) through Keychain access … |
| S9 | CSRF protection: SameSite=Strict cookies. Every non-GET request is rejected unless Sec-Fetch-Site is 'same-origin', or, when that header is missing, Origin exactly matches the configured UI origin. Bodies must be application/json and carry a custom request header. GET has no side effects. |
| S10 | The UI API sends no CORS headers. The UI is served from the hub's own origin. A CI test fails if any UI route returns Access-Control-Allow-Origin. |
| S11 | Host-header and Origin allowlists on every hub HTTP listener: UI, MCP and A2A. WebSocket and SSE handshakes check Origin and accept only short-lived, single-use stream tickets. The hub never grants authentication or skips enrollment because of the source IP or loopback. |
| S12 | Security headers on every UI response: CSP default-src 'self'; script-src 'self' plus hashes, with no unsafe-inline or unsafe-eval; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for … |
| S13 | A contract for rendering untrusted data. These fields are untrusted text: agent name, description, capabilities, binary and args, node name and description, pairing-request name and description, intents, results, errors, progress and status labels, TTY output, and operator context. They render only … |
| S14 | Step-up transaction confirmation for: approving or rejecting worker pairings, approving quarantined agent definitions, 'always allow' (trusting) an agent, approving pending tasks, creating or revoking MCP tokens, enrolling or revoking devices, changing the approval or review policy, and editing … |
| S15 | Decision integrity: every approval carries the value that was displayed, which the server re-checks atomically. That is the definition_hash for agent reviews, the worker public-key fingerprint and connection id for pairings, and the task id plus intent hash for tasks. On mismatch the server refuses … |
| S16 | Approval screens show, without truncation (scrolling is fine): the full intent, the exact agent@node, binary and args, and a field-by-field diff with changes highlighted. Pairing screens show the worker's key fingerprint, source address and the time the code was redeemed. The PRD must require the … |
| S17 | Rate limiting: per-IP and global limits with exponential backoff on login, WebAuthn options, enrollment redemption, approval and task-submission endpoints. Enrollment secrets are burned after 5 failed attempts. Threshold breaches emit a security event. There is no permanent lockout of the operator … |
| S18 | An append-only operator audit log (for example logs/operator-audit.log) records every action taken through the UI, CLI or Telegram. Each entry has: time, actor (credential or device id and name, or 'cli' or 'telegram'), session id, source IP, user agent, action, target, decision hash, outcome, and … |
| S19 | Revocation is immediate. Revoking a device or session closes its open streams, deletes its push subscription and takes effect before the next request. Revoking a worker also terminates its live WebSocket. A 'panic' action, which needs only user verification, revokes all other UI devices and pauses … |
| S20 | Push notifications: opt-in per device, off by default. The hub sends Web Push directly, with VAPID keys generated per hub and RFC 8291 payload encryption. There is no relay run by the project. Payloads carry no content: an opaque id and a generic text such as 'An item needs your attention'. … |
| S21 | AIRGAP compatibility: the UI works fully with no Internet. It loads no third-party origins (no CDN, fonts, analytics, crash reporting, avatars, update checks or remote FIDO metadata). A CI check scans the built assets for external URLs. The netlog gaps are fixed, or AIRGAP's documentation is … |
| S22 | Frontend supply chain: a minimal dependency budget, recorded in the PRD (for example at most N runtime packages). Exact pins, lockfile, npm ci --ignore-scripts. A dependency cooldown of at least 7 days for new versions. A review checklist for new dependencies. CI builds with provenance and … |
| S23 | Log hygiene: no secret (MCP token, pair code, enrollment secret, session id, cookie, Authorization header) ever reaches hub.log, audit logs or crash output. Fix the existing CLI paths (cli.ts:215-216, 549) that print through the mirrored console.log. The UI never serves raw hub.log. |
| S24 | Proxy and loopback trust: trust X-Forwarded-For and X-Forwarded-Proto only from addresses listed in TRUSTED_PROXIES. The hub refuses to start with AUTO_APPROVE_LOOPBACK=1 when UI_BIND is not loopback, a public URL is set, or TRUSTED_PROXIES is set. Quickstart removes AUTO_APPROVE_LOOPBACK after the … |
| S25 | A single operator model: v1 has one owner role. Approval and review policy is hub-wide and set per agent@node and per source (MCP, A2A, UI, Telegram), replacing the per-chat_id approval_config. Every interface shows the same effective policy. Any later read-only role is enforced on the server. |
| S26 | Minimal unauthenticated surface: a setting restricts /health, /ready and /metrics to loopback or a token. The A2A Agent Card stays opt-in and is never served on the UI origin. |
| S27 | Data hygiene on devices: Cache-Control: no-store on every API response. The service worker caches only versioned static assets. Logout and revocation clear all client storage. A native app hides content in the app switcher and uses the complete data-protection class. |
| S28 | Safe actions stay easy: cancelling a task, pausing all agents and denying an approval need at most user verification, never a full step-up chain. Approving, trusting and pairing need step-up. |
| S29 | Verification and acceptance: OWASP ASVS 5.0 Level 2 is the acceptance baseline for the web UI, and OWASP MASVS for any native app. Automated tests cover the headers, CSRF, Origin and Host checks, XSS fuzzing, session expiry and revocation, step-up binding and decision-integrity races. An … |
| S30 | Token management in the UI, if included, mirrors the CLI (tokens.ts): plaintext is shown once in a no-store response with a copy button and never kept client-side. Creating or revoking a token requires step-up and is audited. The admin MCP_TOKEN can never be viewed or changed from the UI. |

### A.7 Critic gaps (CG-01–CG-16) and unsupported claims (UC-01–UC-11)

The completeness critic reviewed the research verdict. Each gap and each unsupported claim is resolved in this document by a decision, a requirement or an open question.

| Id | Gap or claim | Why it matters, or what was wrong |
|---|---|---|
| CG-01 | The console has almost no task output to show. The stock PTY worker only sends raw frames (worker/src/run.ts, worker.sendRawOutput). On exit, gateway.ts:577-584 marks the task complete without setting result_summary. … | For most real agents (Claude Code, Codex and aider run through the PTY worker), the unified task list and its detail sheets would show metadata only. The 'Returning User' persona (browse history with results), Priya's … |
| CG-02 | The M2 pairing sheet cannot work as specified. gateway.ts:271-283 rejects every connection, including a first-time pairing, that lacks WS_SECRET. The verdict wants a 'copy-ready worker command carrying the real hub … | Remote pairing without editing files is one of the console's headline features. As written it either leaks WS_SECRET into the UI, which contradicts the verdict's scope, or produces a command that does not work. The fix … |
| CG-03 | Operators who stay at their desk, especially on Linux, were not considered. Login is passkey-only and every approval needs a WebAuthn step-up. The hub host is often a Linux box. Firefox on Linux has no platform … | For these users, per-approval step-up may be impossible without buying a security key, or may quietly add a third-party cloud dependency. That conflicts with the no-third-party and airgap promises. If approvals are … |
| CG-04 | Airgapped operators who want off-host access are not covered. Both documented HTTPS paths need the internet: `tailscale serve` (Tailscale's coordination server, Let's Encrypt, and the free plan is non-commercial only) … | Air-gappability is a stated core promise (README:38, PRD:36, NETWORKING:138) and the privacy persona's key requirement. In practice airgapped users get loopback or an SSH tunnel only, and phones are effectively … |
| CG-05 | Synced passkeys do not fit the device model. iCloud Keychain and Google Password Manager sync passkeys across devices. The verdict's per-device enrolment, device revoke and 'panic revokes other devices' assume … | Revoking 'a lost phone' does not revoke the same synced passkey on the operator's other devices, and anyone who takes over the Apple or Google account gains console access. For the privacy persona this is a new cloud … |
| CG-06 | Multiple origins and relying-party IDs are not resolved. One operator plausibly uses http://localhost on the hub host and https://hub.<tailnet>.ts.net from a phone. Passkeys are bound to one RP ID, the Origin and Host … | Without a decision, users either cannot sign in on one of the two origins, or implementers add a 'trust localhost' shortcut, which is exactly what T8 and T13 warn against. |
| CG-07 | Docker and single-binary packaging are missing. Inside a container, a UI_PORT bound to 127.0.0.1 cannot be reached from the host. docker-compose.yml already publishes 3000 and 8080 on all interfaces, and the rule … | Docker, quickstart and the single binary are the recommended install paths, and they are where the headless-CLI problem bites. A console that only works from a source checkout misses the users it was meant for. |
| CG-08 | Android has not been examined. 'Near-native parity' rests on vendor docs only (P28 is in the unverified list). Chrome Web Push on Android goes through Google's FCM. De-Googled Android (for example GrapheneOS without … | About half of phones run Android. If push silently fails on de-Googled devices, the privacy persona loses alerts. An iOS look on Android can feel foreign, and the verdict's 'iOS style' interpretation is iOS-only. |
| CG-09 | The accessibility requirements are incomplete. The verdict covers Dynamic Type, reduced transparency, VoiceOver and 44pt targets. It sets no conformance target (WCAG 2.2 AA). It does not require keyboard and focus … | Approval sheets that rely on colour-highlighted diffs and timed denials ('time remaining') make WYSIWYS fail for colour-blind and screen-reader users. That is a security property as well as an accessibility one. |
| CG-10 | Nothing is sized, and the maintenance budget is not addressed. The repo has 6,587 lines in hub/src. git shortlog shows 41 commits from one human, 12 from Claude and 10 from the Copilot bot. Phase 0, Phase 1 and M1-M3 … | Capacity is the verdict's own top risk after security, but its mitigation ('phases are independently valuable') does not let the owner judge feasibility or trade-offs against the MCP-bridge roadmap. The 'independent … |
| CG-11 | The candidate UI kits were not checked against the security baseline. Strict CSP with require-trusted-types-for 'script', no unsafe-inline, and a dependency budget whose 'N' is left blank have not been tested against … | If the chosen kit breaks under Trusted Types or blows the dependency budget, the team either weakens the CSP or rewrites the UI by hand. Both are expensive to discover after M1 has started. |
| CG-12 | Success metrics are not defined, and the owner has not signed off on the reinterpretation. The verdict calls the skeptic's demand gate unfalsifiable, yet its own M1 checkpoint ('little or no console use') cannot be … | Without metrics the M1 checkpoint and the decision changers cannot be acted on. If the owner actually wanted an App Store app, the PRD's central decision would be rejected late. |
| CG-13 | The reliability requirements from market evidence did not carry through. M4 lists approvals that never reach the host, 'approve once' loops and silent disconnects, and M5 asks what happens to a pending approval when the … | Unreliable approvals are the most common complaint about competing products (M4). A console whose approvals silently fail is worse than Telegram, which users already trust. |
| CG-14 | Phase 0 has no migration or compatibility plan. Replacing per-chat_id approval_config, default_agents and sessions with a single hub-wide operator identity changes behaviour for existing CLI and Telegram users: today … | Phase 0 ships first and touches every surface. A silent change in approval behaviour is a security regression, for example tasks that used to need approval now running without it. |
| CG-15 | Backup, restore and moving to a new host are not covered. The new state includes passkey public keys, sessions, the per-hub VAPID private key, push subscriptions, enrolment secrets and the hash chain of the operator … | Operators will be locked out after a move or restore, and backups will now contain a signing secret. |
| CG-16 | Alternatives were not evaluated before the verdict called the PWA 'the only form'. It never assessed SSH from a phone (Blink or Termius over Tailscale) into a headless CLI or TUI, which adds no network attack surface … | Some of these could meet the desk and airgap needs at a fraction of the console's security cost. The PRD should show they were weighed, especially since prior project decisions rejected a web UI. |
| UC-01 | Three gaps cannot be closed by Telegram under the project's own privacy and WYSIWYS rules: a phone-actionable approval inbox for MCP/A2A tasks, quarantine review with full diffs, and a non-Telegram surface for … | The verdict contradicts itself here. Its own Telegram plan adds MCP/A2A Approve/Deny buttons, /approvals and full paginated diffs, and its advocateOverreach section admits these are 'allowed and cheap'. WYSIWYS and … |
| UC-02 | A hub-served PWA meets all three without a project-run relay, App Review or passkey-domain limits. / A PWA is the only form that satisfies all of the hard constraints at once. | A PWA still faces domain limits: passkeys need HTTPS on a registrable domain, which typical LAN-IP installs lack (T4, P23). Off-host use under AIRGAP is not possible with the documented HTTPS paths. 'Only form' was … |
| UC-03 | The console is fully usable with AIRGAP=1, though push is then disabled. | That holds only for loopback or an SSH tunnel. tailscale serve and ACME both need the internet, cross-device WebAuthn uses a vendor tunnel, and no airgapped test was done. Phone access while airgapped is effectively … |
| UC-04 | Android: Chrome Web Push gives near-native parity at almost no cost. | This rests on vendor documentation that P28's own unverified list flags. It ignores that push goes through Google's FCM, and it does not check de-Googled Android, Firefox for Android or Samsung Internet. No device was … |
| UC-05 | Console M2 includes a pairing sheet with a copy-ready worker command carrying the real hub URL. | The code makes this impossible as specified. gateway.ts:271-283 requires WS_SECRET before any pairing, the verdict forbids showing WS_SECRET in the UI, and the hub has no public worker URL setting. The feature needs a … |
| UC-06 | Telegram stays because it is a stated differentiator and its users rate it highly (E59-E61). | E59-E61 are synthetic persona evaluations (E57, PERSONAS:3-5), not users. The project has no telemetry and no real user feedback in evidence, so 'users rate it highly' is overstated. |
| UC-07 | Many security requirements are core fixes the skeptic itself puts in Stage 0, so the incremental cost of the UI is much smaller than claimed. | Nothing was sized. Even after removing the Phase 0 items (S5, S11, S15, S18, S19, S23, S24, S25), about 20 UI-specific requirements remain: passkeys, sessions, CSRF, CSP and Trusted Types, the rendering contract, rate … |
| UC-08 | Out-of-process admin commands are the cheapest way to restore management on a hub running as a service. | No cost comparison was made. A local control socket with an `anyagent attach` REPL, or documented Docker stdin_open/tty with `docker attach`, may be cheaper. The underlying failure (CLI dead under systemd or Docker) is … |
| UC-09 | M1 checkpoint: if the console sees little use, stop after M2 (or at M1). | The verdict calls the skeptic's demand gate unfalsifiable, but this checkpoint has the same flaw. In a no-telemetry product, 'console use' cannot be measured without first defining local metrics. |
| UC-10 | Market precedent is the same staged path: OpenClaw served a hub UI before native apps, and Cursor shipped a PWA before a native app. | Cursor's PWA was a vendor-hosted cloud service with vendor push, so it says little about self-hosted PWAs reaching phones over a tailnet. The OpenClaw details are medium confidence and come from search summaries (M9). … |
| UC-11 | Optional push is content-free Web Push using Declarative Web Push payloads, and Apple sees only ciphertext and metadata. | Whether Declarative Web Push payloads use the same RFC 8291 encryption is in the platform research's unverified list. Web Push from a tailnet-only ts.net origin is also unverified (M16), though the verdict does mark … |

